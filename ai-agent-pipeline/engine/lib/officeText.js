/**
 * 올린 문서를 AI가 읽을 수 있는 형태로 준비한다.
 * - 워드 · 엑셀 · 파워포인트 · 한글: 글자와 표는 텍스트 파일로, 문서 속 그림은 그림 파일로 꺼낸다.
 *   차트는 수치 표로, 도형은 글자 · 위치 · 화살표 연결로 적는다(officeDrawing.js).
 *   차트 · 도형이 있으면 보이는 모양을 확인할 수 있게 PDF도 만든다(Office가 있을 때, officeConvert.js).
 * - 옛 형식(doc · xls · ppt): 이 PC의 Office로 새 형식으로 바꾼 뒤 같은 방법으로 읽는다.
 * - 윈도우 한글 형식(CP949) · UTF-16 텍스트: UTF-8로 바꾼다.
 * - 읽을 수 없는 파일: 올린 사람과 AI에게 이유를 알린다.
 *
 * Claude Code의 읽기 도구는 텍스트 · PDF · 그림만 열 수 있다. 기획 단계에 명령 실행을 허용하는 대신,
 * 여기서 미리 바꿔 원본 경로와 함께 넘긴다. (2026-12-15 첫 실제 실행에서 docx를 읽지 못해 멈춘 뒤 추가)
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { HANDOFF_DIR } = require("./artifacts");
const { chartText, smartArtText, layoutText } = require("./officeDrawing");
const { hasOffice, convert, convertPictures } = require("./officeConvert");
const { hwpText, hwpProblem, isOle } = require("./hwp");

const TEXT_DIR = path.join(HANDOFF_DIR, "uploads_text");
const IMAGE_EXT = [".png", ".jpg", ".jpeg", ".gif", ".webp"]; // AI가 열 수 있는 그림
const PNG_FROM = [".emf", ".wmf", ".bmp", ".dib", ".tif", ".tiff"]; // png로 바꾸면 열 수 있는 그림
const MAX_ENTRY_BYTES = 100 * 1024 * 1024; // 압축을 풀면 비정상적으로 커지는 파일 방지

// ---------------------------------------------------------------- zip
/** 파일 끝의 목록(central directory)을 읽어 { 이름: 내용을 돌려주는 함수 } 로 만든다 */
function openZip(buf) {
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error("올바른 Office 파일이 아닙니다 (암호가 걸렸거나 손상됐을 수 있음)");
  const entries = new Map();
  let p = buf.readUInt32LE(end + 16);
  for (let i = buf.readUInt16LE(end + 10); i > 0; i--) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("압축 목록이 손상됐습니다");
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    entries.set(name, () => {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + size);
      if (method === 0) return data;
      if (method === 8) return zlib.inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES });
      throw new Error("지원하지 않는 압축 방식입니다");
    });
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  const bytes = (name) => (entries.has(name) ? entries.get(name)() : null);
  return { names: [...entries.keys()], bytes, read: (name) => bytes(name)?.toString("utf8") || "" };
}

// ---------------------------------------------------------------- XML
const ENTITY = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
const decode = (s) =>
  s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
    if (name) return ENTITY[name] ?? all;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
const attr = (tag, name) => decode((tag.match(new RegExp(`\\s${name}="([^"]*)"`)) || [])[1] || "");
const byNumber = (a, b) => Number(a.match(/(\d+)\.xml$/)?.[1]) - Number(b.match(/(\d+)\.xml$/)?.[1]);

/** 문서 조각(본문, 슬라이드 등)이 가리키는 다른 파일: 번호(rId) → zip 안의 경로 */
function relations(zip, part) {
  const dir = path.posix.dirname(part);
  const xml = zip.read(`${dir}/_rels/${path.posix.basename(part)}.rels`);
  return new Map([...xml.matchAll(/<Relationship\s[^>]*>/g)].map(([t]) => {
    const target = attr(t, "Target");
    return [attr(t, "Id"), target.startsWith("/") ? target.slice(1) : path.posix.join(dir, target)];
  }));
}

/** 문서 속 그림을 나온 순서대로 모은다. 같은 그림(로고 등)은 한 번만 꺼낸다 */
function pictureCollector() {
  const found = new Map(); // 문서 안의 위치 → { name: AI가 열 이름, raw: 꺼낼 때 이름, read }
  return {
    visual: false, // 차트 · 도형이 있어 보이는 모양도 확인해야 하는 문서인지
    files: () => [...found.values()],
    has: (key) => found.has(key),
    /** @returns {string} 본문에서 그림이 있던 자리에 남길 표시 */
    add(key, ext, read) {
      if (![...IMAGE_EXT, ...PNG_FROM].includes(ext)) return `[그림 · 개체: 열 수 없는 형식 ${ext}]`;
      if (!found.has(key)) {
        const n = `그림${found.size + 1}`;
        found.set(key, { name: n + (PNG_FROM.includes(ext) ? ".png" : ext), raw: n + ext, read });
      }
      return `[그림: ${found.get(key).name}]`;
    },
  };
}
const isPicture = (name) => [...IMAGE_EXT, ...PNG_FROM].includes(path.extname(name).toLowerCase());

/** 개체를 가리키는 태그 → 번호가 적힌 속성 */
const OBJECT_ID = { "a:blip": "r:embed", "v:imagedata": "r:id", "hc:img": "binaryItemIDRef", "c:chart": "r:id", "cx:chart": "r:id", "dgm:relIds": "r:dm", "hp:chart": "chartIDRef" };

/**
 * 워드 · 파워포인트 · 한글(hwpx) 공통: 태그를 차례로 읽으며 글자를 모은다. 표의 한 줄은 "| 칸 | 칸 |" 로 적는다.
 * @param {string} ns 본문 태그의 이름공간 ("w" · "a" · "hp")
 * @param {(tag: string, id: string) => string} [object] 그림 · 차트 · 스마트아트 자리에 넣을 글
 */
function flowText(xml, ns, object = () => "") {
  const src = xml.replace(/<mc:Fallback[\s\S]*?<\/mc:Fallback>/g, ""); // 같은 글상자가 두 번 들어 있는 경우
  const lines = [];
  const cells = []; // 지금 읽고 있는 표의 칸 (표 안의 표까지 쌓는다)
  const rows = [];
  let para = "";
  let inText = false;
  let prefix = "";
  const endPara = () => {
    const t = para.trim();
    if (cells.length) {
      if (t) cells[cells.length - 1] += (cells[cells.length - 1] ? " / " : "") + t.replace(/\s*\n\s*/g, " / ");
    } else if (t) lines.push(prefix + t);
    para = "";
    prefix = "";
  };
  for (const m of src.matchAll(/<(\/?)([\w:]+)([^>]*?)(\/?)>|([^<]+)/g)) {
    const [, close, tag, attrs, selfClose, chars] = m;
    if (chars !== undefined) {
      if (inText) para += decode(chars);
    } else if (tag === `${ns}:t`) inText = !close && !selfClose;
    else if (tag === `${ns}:tab` && !close && !/w:val=/.test(attrs)) para += "\t";
    else if (tag === `${ns}:br` && !close) para += "\n";
    else if (OBJECT_ID[tag] && !close) {
      const text = object(tag, attr(attrs, OBJECT_ID[tag]) || attr(attrs, "r:id"));
      if (ns !== "a" && !text.includes("\n")) para += text; // 워드 · 한글의 그림은 문단 안에, 파워포인트의 그림은 문단 밖에 있다
      else if (text) {
        endPara();
        if (cells.length) cells[cells.length - 1] += ` ${text.replace(/\n/g, " ")}`;
        else lines.push(text);
      }
    } else if (tag === "w:pStyle") {
      const level = attr(attrs, "w:val").match(/^(?:Heading|제목)?\s*([1-6])$/i);
      if (level) prefix = `${"#".repeat(Number(level[1]))} `;
    } else if (tag === "w:numPr" && !close && !prefix) prefix = "- ";
    else if (tag === `${ns}:p`) endPara(); // 시작할 때도 부른다: 문단 안에 표 · 글상자가 들어 있으면 앞의 글을 먼저 적는다
    else if (tag === `${ns}:tr`) {
      if (!close) {
        endPara(); // 표 앞의 글이 첫 칸에 붙지 않게
        rows.push([]);
      }
      else {
        const row = `| ${(rows.pop() || []).join(" | ")} |`;
        if (cells.length) cells[cells.length - 1] += ` ${row}`;
        else lines.push(row);
      }
    } else if (tag === `${ns}:tc`) {
      if (!close && !selfClose) cells.push("");
      else if (close) rows[rows.length - 1]?.push(cells.pop() || "");
    }
  }
  return lines.join("\n");
}

function docxText(zip, pics) {
  const parts = [["본문", "word/document.xml"]];
  for (const n of zip.names.filter((x) => /^word\/(header|footer)\d*\.xml$/.test(x))) parts.push([n.includes("header") ? "머리글" : "바닥글", n]);
  parts.push(["각주", "word/footnotes.xml"], ["메모", "word/comments.xml"]);
  return parts
    .map(([label, name]) => [label, withLayout(zip, name, "w", pics)])
    .filter(([, t]) => t.trim())
    .map(([label, t]) => (label === "본문" ? t : `[${label}]\n${t}`))
    .join("\n\n");
}

function partText(zip, name, ns, pics) {
  const rels = relations(zip, name);
  return flowText(zip.read(name), ns, (tag, id) => {
    const target = rels.get(id);
    if (!target || !zip.names.includes(target)) return "";
    if (tag === "a:blip" || tag === "v:imagedata") return pics.add(target, path.extname(target).toLowerCase(), () => zip.bytes(target));
    pics.visual = true;
    return tag === "dgm:relIds" ? smartArtText(zip.read(target)) : chartText(zip.read(target));
  });
}

/** 본문 글 뒤에 도형 배치를 덧붙인다 */
function withLayout(zip, name, ns, pics, page) {
  const layout = layoutText(zip.read(name), page);
  if (layout) pics.visual = true;
  return [partText(zip, name, ns, pics), layout].filter(Boolean).join("\n");
}

/** 한글 hwpx: 그림은 문서 목록(content.hpf)의 번호로 가리킨다 */
function hwpxText(zip, pics) {
  const items = new Map([...zip.read("Contents/content.hpf").matchAll(/<opf:item\s[^>]*>/g)].map(([t]) => [attr(t, "id"), attr(t, "href")]));
  return zip.names
    .filter((n) => /^Contents\/section\d+\.xml$/.test(n))
    .sort(byNumber)
    .map((name) => flowText(zip.read(name), "hp", (tag, id) => {
      if (tag === "hp:chart") { pics.visual = true; return zip.names.includes(id) ? chartText(zip.read(id)) : ""; }
      const target = [items.get(id), `Contents/${items.get(id)}`].find((t) => zip.names.includes(t));
      return target ? pics.add(target, path.extname(target).toLowerCase(), () => zip.bytes(target)) : "";
    }))
    .join("\n");
}

function pptxText(zip, pics) {
  const main = zip.read("ppt/presentation.xml");
  const rels = relations(zip, "ppt/presentation.xml");
  const size = (main.match(/<p:sldSz\s[^>]*>/) || [""])[0];
  const page = { w: Number(attr(size, "cx")) || 12192000, h: Number(attr(size, "cy")) || 6858000 };
  // 파일 번호가 아니라 발표 순서대로 읽는다
  return [...main.matchAll(/<p:sldId\s[^>]*>/g)]
    .map(([t]) => rels.get(attr(t, "r:id")))
    .filter((n) => zip.names.includes(n))
    .map((name, i) => {
      const hidden = /<p:sld\s[^>]*show="0"/.test(zip.read(name)) ? " (숨긴 슬라이드)" : "";
      const note = [...relations(zip, name).values()].find((t) => /notesSlide\d+\.xml$/.test(t));
      const noteText = note ? flowText(zip.read(note), "a") : "";
      return `## 슬라이드 ${i + 1}${hidden}\n${withLayout(zip, name, "a", pics, page)}${noteText ? `\n[발표자 노트]\n${noteText}` : ""}`;
    })
    .join("\n\n");
}

/** 셀 서식이 날짜인 스타일 번호 — 엑셀은 날짜를 숫자(1900년부터의 날수)로 저장한다 */
function dateStyles(stylesXml) {
  const custom = new Map([...stylesXml.matchAll(/<numFmt\s[^>]*>/g)].map(([t]) => [attr(t, "numFmtId"), attr(t, "formatCode")]));
  const xfs = (stylesXml.match(/<cellXfs[\s\S]*?<\/cellXfs>/) || [""])[0];
  const isDate = (id) => (id >= 14 && id <= 22) || /[yd]/i.test((custom.get(String(id)) || "").replace(/"[^"]*"|\[[^\]]*\]|\\./g, ""));
  return [...xfs.matchAll(/<xf\s[^>]*>/g)].map(([t]) => isDate(Number(attr(t, "numFmtId"))));
}

function excelDate(serial, from1904) {
  const iso = new Date(Math.round((serial + (from1904 ? 1462 : 0) - 25569) * 86400) * 1000).toISOString();
  return serial % 1 ? iso.slice(0, 16).replace("T", " ") : iso.slice(0, 10);
}

const columnIndex = (ref) => [...(ref.match(/^[A-Z]+/) || ["A"])[0]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

function xlsxText(zip, pics) {
  const richText = (xml) => [...xml.replace(/<rPh[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => decode(m[1])).join("");
  const shared = [...zip.read("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map((m) => richText(m[1] || ""));
  const isDate = dateStyles(zip.read("xl/styles.xml"));
  const workbook = zip.read("xl/workbook.xml");
  const from1904 = /date1904="(1|true)"/.test(workbook);
  const rels = relations(zip, "xl/workbook.xml");

  return [...workbook.matchAll(/<sheet\s[^>]*>/g)]
    .map(([tag]) => {
      const target = rels.get(attr(tag, "r:id")) || "";
      const xml = zip.read(target);
      // 시트 위에 띄운 그림과 글상자
      const floating = [...relations(zip, target).values()].filter((t) => /\/drawing\d+\.xml$/.test(t)).map((t) => withLayout(zip, t, "a", pics)).filter(Boolean).join("\n");
      const rows = [];
      for (const [, rowAttrs, body] of xml.matchAll(/<row(\s[^>]*[^/])?>([\s\S]*?)<\/row>/g)) {
        const cells = [];
        for (const [, cellAttrs, inner] of body.matchAll(/<c(\s[^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          const type = attr(cellAttrs, "t");
          const raw = decode((inner?.match(/<v[^>]*>([^<]*)<\/v>/) || [])[1] || "");
          let value = raw;
          if (type === "s") value = shared[Number(raw)] ?? "";
          else if (type === "inlineStr") value = richText(inner || "");
          else if (type === "b") value = raw === "1" ? "TRUE" : "FALSE";
          else if ((!type || type === "n") && raw && isDate[Number(attr(cellAttrs, "s"))] && Number.isFinite(Number(raw))) value = excelDate(Number(raw), from1904);
          const at = attr(cellAttrs, "r") ? columnIndex(attr(cellAttrs, "r")) : cells.length;
          cells[at] = value.replace(/\s*\n\s*/g, " / ");
        }
        if (cells.some(Boolean)) rows.push(`${attr(rowAttrs || "", "r") || rows.length + 1}행 | ${Array.from(cells, (c) => c || "").join(" | ")} |`);
      }
      const hidden = /state="(hidden|veryHidden)"/.test(tag) ? " (숨긴 시트)" : "";
      return `## 시트: ${attr(tag, "name")}${hidden}\n${rows.join("\n") || "(비어 있음)"}${floating ? `\n[시트 위의 그림 · 차트 · 도형]\n${floating}` : ""}`;
    })
    .join("\n\n");
}

// ---------------------------------------------------------------- 공개 함수
const ZIP_TYPES = { ".docx": docxText, ".docm": docxText, ".pptx": pptxText, ".pptm": pptxText, ".ppsx": pptxText, ".xlsx": xlsxText, ".xlsm": xlsxText, ".hwpx": hwpxText };
// Office로 새 형식으로 바꿔서 읽는 것
const OLD_TYPES = {
  ".doc": ["word", ".docx"], ".rtf": ["word", ".docx"], ".odt": ["word", ".docx"],
  ".xls": ["excel", ".xlsx"], ".xlsb": ["excel", ".xlsx"], ".ods": ["excel", ".xlsx"],
  ".ppt": ["ppt", ".pptx"], ".pps": ["ppt", ".pptx"], ".odp": ["ppt", ".pptx"],
};
const OFFICE_NAME = { word: "워드", excel: "엑셀", ppt: "파워포인트" };
const appOf = (ext) => (/^\.doc/.test(ext) ? "word" : /^\.xls/.test(ext) ? "excel" : /^\.pp/.test(ext) ? "ppt" : null);

/** @returns {{text: string, pictures: {name: string, raw: string, read: () => Buffer}[], visual: boolean}} */
function extractText(filePath) {
  const buf = fs.readFileSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const pics = pictureCollector();
  if (ext === ".hwp") return { text: hwpText(buf, pics), pictures: pics.files(), visual: pics.visual };
  const zip = openZip(buf);
  let text = ZIP_TYPES[ext](zip, pics);
  // 본문에서 가리키지 않는 그림(배경 · 로고 등)도 빠뜨리지 않는다
  const rest = zip.names.filter((n) => /(^|\/)(media|BinData)\/[^/]+$/.test(n) && isPicture(n) && !pics.has(n));
  if (rest.length) text += `\n\n[본문 밖의 그림: 배경 · 로고 등]\n${rest.map((n) => pics.add(n, path.extname(n).toLowerCase(), () => zip.bytes(n))).join("\n")}`;
  return { text, pictures: pics.files(), visual: pics.visual };
}

/** 텍스트 파일의 내용. UTF-8이면 null(원본 그대로 읽으면 됨), 텍스트가 아니면 예외 */
function decodeText(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder("utf-16le").decode(buf);
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder("utf-16be").decode(buf);
  if (buf.includes(0)) throw new Error("글자로 된 문서가 아닙니다");
  for (const enc of ["utf-8", "euc-kr"]) {
    try {
      const text = new TextDecoder(enc, { fatal: true }).decode(buf);
      return enc === "utf-8" ? null : text;
    } catch {}
  }
  throw new Error("글자를 알아볼 수 없습니다");
}

function findProblem(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  try {
    const buf = fs.readFileSync(filePath);
    if (!buf.length) return "빈 파일입니다.";
    if (ext === ".hwp") return hwpProblem(buf);
    if (OLD_TYPES[ext]) {
      const [app, to] = OLD_TYPES[ext];
      return hasOffice(app) ? "" : `${ext} 파일을 읽으려면 이 PC에 ${OFFICE_NAME[app]}가 필요합니다. ${to.slice(1)}로 저장해서 다시 올려 주세요.`;
    }
    if (ZIP_TYPES[ext]) {
      if (isOle(buf)) return "암호가 걸린 문서입니다. 암호를 풀고 다시 올려 주세요.";
      const zip = openZip(buf);
      if (ext === ".hwpx" && /encryption-data/.test(zip.read("META-INF/manifest.xml"))) return "암호가 걸린 문서입니다. 암호를 풀고 다시 올려 주세요.";
    } else if (ext === ".pdf") {
      if (!buf.subarray(0, 1024).includes("%PDF")) return "PDF 파일이 손상됐습니다. 다시 올려 주세요.";
    } else if (!isPicture(filePath)) decodeText(buf);
    return "";
  } catch (err) {
    return ZIP_TYPES[ext] || ext === ".hwp"
      ? "문서가 손상되어 열 수 없습니다. 다시 저장해서 올려 주세요."
      : `읽을 수 없는 형식입니다(${err.message}). 문서는 pdf · 워드 · 엑셀 · 파워포인트 · 한글 · txt, 그림은 png · jpg로 올려 주세요.`;
  }
}

/** 이 문서를 AI가 읽지 못하면 그 이유와 해결 방법, 읽을 수 있으면 "" (올리는 화면에서 바로 알려 준다) */
const checked = new Map(); // 화면이 자주 물어보므로 파일이 바뀌지 않으면 다시 열지 않는다
function readProblem(filePath) {
  const st = fs.statSync(filePath);
  const key = `${st.size}:${st.mtimeMs}`;
  if (checked.get(filePath)?.key !== key) checked.set(filePath, { key, problem: findProblem(filePath) });
  return checked.get(filePath).problem;
}

/** 문서 하나를 준비하고 목록에 적을 문구를 만든다. 바꾼 파일은 dir에 둔다 */
async function describeFile(p, dir) {
  const base = path.basename(p);
  const ext = path.extname(p).toLowerCase();
  const problem = readProblem(p);
  if (problem) return `- ${p}\n  (${problem} — 내용을 추측하지 말고 questions에 적으세요)`;
  if (ext === ".pdf" || IMAGE_EXT.includes(ext)) return `- ${p}`;

  const at = (name) => path.join(dir, name);
  const picDir = at(`${base}_그림`);
  if (PNG_FROM.includes(ext)) {
    fs.mkdirSync(picDir, { recursive: true });
    fs.copyFileSync(p, path.join(picDir, `그림1${ext}`));
    await convertPictures(picDir);
    if (!fs.existsSync(path.join(picDir, "그림1.png"))) throw new Error("그림을 바꾸지 못했습니다");
    return `- ${p}\n  → 열 수 있는 형식으로 바꾼 이 그림을 보세요: ${path.join(picDir, "그림1.png")}`;
  }
  if (!ZIP_TYPES[ext] && !OLD_TYPES[ext] && ext !== ".hwp") {
    const text = decodeText(fs.readFileSync(p));
    if (text === null) return `- ${p}`;
    fs.writeFileSync(at(`${base}.txt`), text);
    return `- ${p}\n  → 글자가 깨지지 않게 바꾼 이 파일을 읽으세요: ${at(`${base}.txt`)}`;
  }

  let source = p;
  if (OLD_TYPES[ext]) {
    const [app, to] = OLD_TYPES[ext];
    source = at(`${base}${to}`);
    await convert(app, p, source, "open");
  }
  const { text, pictures, visual } = extractText(source);
  if (!text.trim()) throw new Error("글자도 그림도 없습니다");
  fs.writeFileSync(at(`${base}.txt`), text);
  let line = `- ${p}\n  → 원본은 열 수 없으니 글자와 표를 뽑은 이 파일을 읽으세요: ${at(`${base}.txt`)}`;

  if (pictures.length) {
    fs.mkdirSync(picDir, { recursive: true });
    for (const x of pictures) fs.writeFileSync(path.join(picDir, x.raw), x.read());
    if (pictures.some((x) => x.raw !== x.name)) await convertPictures(picDir).catch(() => {});
    const failed = pictures.filter((x) => !fs.existsSync(path.join(picDir, x.name))).map((x) => x.raw);
    // 그림이 많아도 명령줄 길이를 넘지 않게 폴더만 적는다 (이름은 본문에 있다)
    line += `\n  → 문서 속 그림 ${pictures.length}개입니다. 본문의 [그림: 이름] 자리에 있던 것이니 이 폴더에서 모두 열어 보세요: ${picDir}`;
    if (failed.length) line += `\n  (그림 ${failed.length}개는 바꾸지 못해 열 수 없습니다: ${failed.slice(0, 10).join(", ")}. 요구사항과 관계있어 보이면 questions에 적으세요)`;
  }
  const app = appOf(path.extname(source).toLowerCase());
  if (visual && app && hasOffice(app)) {
    const pdf = at(`${base}.pdf`);
    try {
      await convert(app, source, pdf, "pdf");
      line += `\n  → 차트 · 도형이 있는 문서입니다. 보이는 모양(배치 · 색 · 화살표)은 이 PDF에서 확인하세요: ${pdf}`;
    } catch (err) {
      console.error(`[officeText] ${base} PDF 만들기 실패:`, err.message);
    }
  }
  return line;
}

/**
 * 에이전트에게 줄 파일 목록 문구를 만든다. 바꿔야 읽을 수 있는 파일은 바꾼 사본의 경로를 함께 적는다.
 * 읽지 못하는 파일도 이유를 적어 넘긴다 — 조용히 빠지면 요구사항이 누락된다.
 * @returns {Promise<{list: string, paths: string[]}>} paths: 읽기를 허용해야 하는 파일 · 폴더
 */
async function describeFiles(filePaths) {
  fs.rmSync(TEXT_DIR, { recursive: true, force: true }); // 지운 문서의 옛 사본이 남지 않게
  fs.mkdirSync(TEXT_DIR, { recursive: true });
  const lines = [];
  for (const p of filePaths) {
    try {
      lines.push(await describeFile(p, TEXT_DIR));
    } catch (err) {
      console.error(`[officeText] ${path.basename(p)} 변환 실패:`, err.message);
      lines.push(`- ${p}\n  (내용을 뽑지 못했습니다: ${err.message}. 내용을 추측하지 말고 questions에 적으세요)`);
    }
  }
  return { list: lines.join("\n"), paths: [...filePaths, TEXT_DIR] };
}

module.exports = { describeFiles, extractText, readProblem };
