/**
 * 한글(.hwp, 5.0 이상) 파일에서 글자 · 표 · 그림을 꺼낸다. 한글 프로그램이 없어도 동작한다.
 *
 * 구조: OLE 복합 파일(작은 파일 시스템) 안에 DocInfo · BodyText/Section0… · BinData/… 가 있고,
 * 본문은 "레코드"(종류 · 깊이 · 길이 + 내용)가 이어진 것이며 보통 압축돼 있다.
 */
const zlib = require("zlib");

const MAX_BYTES = 200 * 1024 * 1024; // 압축을 풀면 비정상적으로 커지는 파일 방지
const inflate = (b) => zlib.inflateRawSync(b, { maxOutputLength: MAX_BYTES, finishFlush: zlib.constants.Z_SYNC_FLUSH });

// ---------------------------------------------------------------- OLE 복합 파일
const isOle = (buf) => buf.length > 512 && buf.readUInt32LE(0) === 0xe011cfd0 && buf.readUInt32LE(4) === 0xe11ab1a1;

/** @returns {Map<string, () => Buffer>} "BodyText/Section0" 같은 경로 → 내용 */
function openOle(buf) {
  const END = 0xfffffffa; // 이 값 이상은 "끝 · 빈 칸" 표시
  const size = 1 << buf.readUInt16LE(30);
  const miniSize = 1 << buf.readUInt16LE(32);
  const cutoff = buf.readUInt32LE(56);
  const sector = (n) => buf.subarray((n + 1) * size, (n + 2) * size);
  const numbers = (b) => Array.from({ length: b.length >> 2 }, (_, i) => b.readUInt32LE(i * 4));

  // 섹터 연결표(FAT)가 있는 섹터 번호: 머리말에 109개, 더 있으면 이어진 섹터에
  const fatSectors = numbers(buf.subarray(76, 512));
  const seen = new Set();
  for (let next = buf.readUInt32LE(68); next < END && !seen.has(next); ) {
    seen.add(next);
    const list = numbers(sector(next));
    next = list.pop();
    fatSectors.push(...list);
  }
  const fat = fatSectors.filter((n) => n < END).flatMap((n) => numbers(sector(n)));
  const chain = (start, table, get) => {
    const parts = [];
    for (let n = start; n < END && n < table.length && parts.length <= table.length; n = table[n]) parts.push(get(n));
    return Buffer.concat(parts);
  };

  const dir = chain(buf.readUInt32LE(48), fat, sector);
  const entry = (i) => {
    const e = dir.subarray(i * 128, (i + 1) * 128);
    return {
      name: e.toString("utf16le", 0, Math.max(0, e.readUInt16LE(64) - 2)),
      type: e[66], left: e.readUInt32LE(68), right: e.readUInt32LE(72), child: e.readUInt32LE(76),
      start: e.readUInt32LE(116), length: e.readUInt32LE(120),
    };
  };
  const root = entry(0);
  const miniFat = numbers(chain(buf.readUInt32LE(60), fat, sector));
  const mini = chain(root.start, fat, sector);
  const files = new Map();
  const visited = new Set();
  const stack = [[root.child, ""]];
  while (stack.length) {
    const [i, prefix] = stack.pop();
    if (i >= END || (i + 1) * 128 > dir.length || visited.has(i)) continue;
    visited.add(i);
    const e = entry(i);
    stack.push([e.left, prefix], [e.right, prefix]);
    if (e.type === 1) stack.push([e.child, `${prefix}${e.name}/`]);
    if (e.type === 2) {
      files.set(prefix + e.name, () =>
        (e.length < cutoff ? chain(e.start, miniFat, (n) => mini.subarray(n * miniSize, (n + 1) * miniSize)) : chain(e.start, fat, sector)).subarray(0, e.length));
    }
  }
  return files;
}

// ---------------------------------------------------------------- 레코드
const TAG = { BIN_DATA: 18, PARA_HEADER: 66, PARA_TEXT: 67, CTRL_HEADER: 71, LIST_HEADER: 72, SHAPE: 76, TABLE: 77, PICTURE: 85, EQUATION: 88 };

/** 레코드를 깊이에 따라 나무 구조로 묶는다 */
function recordTree(buf) {
  const root = { tag: 0, level: -1, kids: [] };
  const stack = [root];
  for (let p = 0; p + 4 <= buf.length; ) {
    const head = buf.readUInt32LE(p);
    p += 4;
    let length = head >>> 20;
    if (length === 0xfff) {
      if (p + 4 > buf.length) break;
      length = buf.readUInt32LE(p);
      p += 4;
    }
    const node = { tag: head & 0x3ff, level: (head >>> 10) & 0x3ff, data: buf.subarray(p, p + length), kids: [] };
    p += length;
    while (stack[stack.length - 1].level >= node.level) stack.pop();
    stack[stack.length - 1].kids.push(node);
    stack.push(node);
  }
  return root;
}

/** 문단의 글자. 1~23번 문자 중 일부는 표 · 그림 같은 개체의 자리 표시로, 8글자 폭을 차지한다 */
function paragraphText(data) {
  let out = "";
  for (let i = 0; i + 2 <= data.length; ) {
    const c = data.readUInt16LE(i);
    if (c >= 32) { out += String.fromCharCode(c); i += 2; }
    else if (c === 0 || c === 13 || (c >= 24 && c <= 31)) { if (c === 30 || c === 31) out += " "; i += 2; }
    else if (c === 10) { out += "\n"; i += 2; }
    else { if (c === 9) out += "\t"; i += 16; }
  }
  return out.trim();
}

/** 표: 칸마다 (열, 행) 위치가 있어 그대로 줄을 맞춘다. 합친 칸은 첫 칸에만 적는다 */
function tableLines(ctrl, picture) {
  const rows = [];
  const captions = [];
  let cell = null;
  for (const k of ctrl.kids) {
    if (k.tag === TAG.LIST_HEADER) {
      cell = null;
      if (k.data.length >= 16 && ctrl.kids.some((x) => x.tag === TAG.TABLE && ctrl.kids.indexOf(x) < ctrl.kids.indexOf(k))) {
        cell = { col: k.data.readUInt16LE(8), row: k.data.readUInt16LE(10), lines: [] };
        (rows[cell.row] ||= []).push(cell);
      }
      for (const x of k.kids) (cell ? cell.lines : captions).push(...nodeLines(x, picture));
    } else if (k.tag === TAG.PARA_HEADER) (cell ? cell.lines : captions).push(...nodeLines(k, picture));
  }
  const body = rows.filter(Boolean).map((cells) => {
    const line = [];
    for (const c of cells) line[c.col] = c.lines.join(" / ").replace(/\s*\n\s*/g, " / ");
    return `| ${Array.from(line, (x) => x || "").join(" | ")} |`;
  });
  return [...captions, ...body];
}

/** 레코드 하나와 그 아래 내용을 줄 목록으로 */
function nodeLines(node, picture) {
  const below = () => node.kids.flatMap((k) => nodeLines(k, picture));
  if (node.tag === TAG.PARA_HEADER) {
    const text = node.kids.filter((k) => k.tag === TAG.PARA_TEXT).map((k) => paragraphText(k.data)).join("");
    return [...(text ? [text] : []), ...below()];
  }
  if (node.tag === TAG.CTRL_HEADER && node.kids.some((k) => k.tag === TAG.TABLE)) return tableLines(node, picture);
  if (node.tag === TAG.PICTURE) {
    const mark = node.data.length >= 73 ? picture(node.data.readUInt16LE(71)) : "";
    return mark ? [mark] : [];
  }
  if (node.tag === TAG.EQUATION && node.data.length > 6) {
    const script = node.data.toString("utf16le", 6, 6 + node.data.readUInt16LE(4) * 2).trim();
    return script ? [`[수식: ${script}]`] : [];
  }
  return below();
}

/** 열기 전에 알 수 있는 문제. 없으면 "" */
function hwpProblem(buf) {
  if (buf.subarray(0, 17).toString("latin1") === "HWP Document File") return "아주 오래된 한글 문서(3.0 이하)입니다. 한글에서 새 hwp · hwpx나 pdf로 저장해 올려 주세요.";
  if (!isOle(buf)) return "한글 문서가 손상됐습니다. 다시 저장해서 올려 주세요.";
  const header = openOle(buf).get("FileHeader")?.();
  if (!header || header.length < 40) return "한글 문서가 손상됐습니다. 다시 저장해서 올려 주세요.";
  const flags = header.readUInt32LE(36);
  if (flags & 2) return "암호가 걸린 문서입니다. 암호를 풀고 다시 올려 주세요.";
  if (flags & 4) return "배포용으로 잠긴 문서입니다. 잠그지 않은 문서나 pdf로 올려 주세요.";
  return "";
}

/** @param {{add: (key: string, ext: string, read: () => Buffer) => string}} pics 그림을 맡기고 본문에 남길 표시를 받는다 */
function hwpText(buf, pics) {
  const problem = hwpProblem(buf);
  if (problem) throw new Error(problem);
  const ole = openOle(buf);
  const packed = Boolean(ole.get("FileHeader")().readUInt32LE(36) & 1);
  const read = (name) => (packed ? inflate(ole.get(name)()) : ole.get(name)());

  // 그림 번호(1부터) → 파일 이름과 압축 여부
  const bins = [];
  const collect = (n) => { if (n.tag === TAG.BIN_DATA) bins.push(n.data); n.kids.forEach(collect); };
  collect(recordTree(read("DocInfo")));
  const picture = (id) => {
    const d = bins[id - 1];
    if (!d || d.length < 6) return "";
    const attr = d.readUInt16LE(0);
    if ((attr & 0xf) !== 1) return "[그림: 문서 밖의 파일이라 포함되지 않음]";
    const ext = d.toString("utf16le", 6, 6 + d.readUInt16LE(4) * 2).toLowerCase();
    const want = `bindata/bin${d.readUInt16LE(2).toString(16).padStart(4, "0")}.`;
    const name = [...ole.keys()].find((k) => k.toLowerCase().startsWith(want));
    if (!name) return "";
    const mode = (attr >> 4) & 3; // 0: 문서 설정을 따름, 1: 압축, 2: 압축 안 함
    return pics.add(name, `.${ext}`, () => (mode === 1 || (mode === 0 && packed) ? inflate(ole.get(name)()) : ole.get(name)()));
  };
  const number = (s) => Number(s.match(/\d+$/)[0]);
  return [...ole.keys()].filter((k) => /^BodyText\/Section\d+$/.test(k)).sort((a, b) => number(a) - number(b))
    .flatMap((k) => nodeLines(recordTree(read(k)), picture)).join("\n");
}

module.exports = { hwpText, hwpProblem, isOle };
