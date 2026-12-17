/**
 * 워드 · 엑셀 · 파워포인트의 차트 · 도형 배치 · 스마트아트를 글로 옮긴다.
 * 차트는 제목과 수치 표로, 도형은 글자 · 위치 · 화살표 연결("접수" → "승인")로 적는다.
 */

const ENTITY = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
const decode = (s) =>
  s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
    if (name) return ENTITY[name] ?? all;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

// ---------------------------------------------------------------- XML 나무
/** 이름공간을 뗀 태그 이름으로 만든 나무: { tag, at: {속성}, kids, text } */
function parseXml(xml) {
  const root = { tag: "", at: {}, kids: [], text: "" };
  const stack = [root];
  const src = xml.replace(/<mc:Fallback[\s\S]*?<\/mc:Fallback>/g, "");
  for (const [, close, name, attrs, self, chars] of src.matchAll(/<(\/?)([\w:]+)((?:\s[^>]*?)?)(\/?)>|([^<]+)/g)) {
    const top = stack[stack.length - 1];
    if (chars !== undefined) top.text += decode(chars);
    else if (close) { if (stack.length > 1) stack.pop(); }
    else {
      const at = {};
      for (const [, k, v] of attrs.matchAll(/([\w:]+)="([^"]*)"/g)) at[k.replace(/^\w+:/, "")] = decode(v);
      const node = { tag: name.replace(/^\w+:/, ""), at, kids: [], text: "" };
      top.kids.push(node);
      if (!self) stack.push(node);
    }
  }
  return root;
}
const all = (n, tag) => n.kids.flatMap((k) => [...(k.tag === tag ? [k] : []), ...all(k, tag)]);
const first = (n, ...tags) => tags.reduce((x, t) => x && (x.kids.find((k) => k.tag === t) || all(x, t)[0]), n);
const textOf = (n) => (n ? all(n, "p").map((p) => all(p, "t").map((t) => t.text).join("")).map((s) => s.trim()).filter(Boolean).join(" / ") : "");

// ---------------------------------------------------------------- 차트
const CHART = { bar: "막대", bar3D: "막대", line: "꺾은선", line3D: "꺾은선", pie: "원형", pie3D: "원형", doughnut: "도넛", area: "영역", area3D: "영역", scatter: "분산형", bubble: "거품형", radar: "방사형", stock: "주식형", surface: "표면형", ofPie: "원형" };

function chartText(xml) {
  const root = parseXml(xml);
  const plot = first(root, "plotArea");
  const lines = [];
  if (plot) {
    const title = textOf(first(root, "chart")?.kids.find((k) => k.tag === "title"));
    const kinds = plot.kids.filter((k) => /Chart$/.test(k.tag));
    const axes = plot.kids.filter((k) => /Ax$/.test(k.tag)).map((a) => textOf(a.kids.find((k) => k.tag === "title"))).filter(Boolean);
    lines.push(`[차트: ${[...new Set(kinds.map((k) => CHART[k.tag.replace(/Chart$/, "")] || k.tag))].join(" + ")}${title ? ` · 제목 "${title}"` : ""}${axes.length ? ` · 축 ${axes.map((a) => `"${a}"`).join(", ")}` : ""}]`);
    // 화면에 보이던 값이 차트 안에 저장돼 있다
    const points = (n) => { const out = []; for (const pt of n ? all(n, "pt") : []) out[Number(pt.at.idx)] = first(pt, "v")?.text || ""; return out; };
    const series = kinds.flatMap((k) => k.kids.filter((s) => s.tag === "ser")).map((s, i) => {
      const kid = (t) => s.kids.find((k) => k.tag === t);
      return { name: points(kid("tx"))[0] || first(kid("tx") || s, "v")?.text || `계열 ${i + 1}`, cats: points(kid("cat") || kid("xVal")), vals: points(kid("val") || kid("yVal")) };
    });
    const cats = series.map((s) => s.cats).sort((a, b) => b.length - a.length)[0] || [];
    const count = Math.max(cats.length, ...series.map((s) => s.vals.length), 0);
    const same = series.every((s) => !s.cats.length || s.cats.join("\0") === cats.join("\0"));
    if (same) {
      lines.push(`| 항목 | ${series.map((s) => s.name).join(" | ")} |`);
      for (let i = 0; i < count; i++) lines.push(`| ${cats[i] ?? i + 1} | ${series.map((s) => s.vals[i] ?? "").join(" | ")} |`);
    } else for (const s of series) lines.push(`- ${s.name}: ${s.vals.map((v, i) => `${s.cats[i] ?? i + 1} → ${v}`).join(", ")}`);
  } else {
    // 폭포 · 깔때기 등 새 차트 형식
    lines.push(`[차트${textOf(first(root, "title")) ? `: 제목 "${textOf(first(root, "title"))}"` : ""}]`);
    for (const d of [...all(root, "strDim"), ...all(root, "numDim")]) lines.push(`- ${d.at.type === "cat" ? "항목" : "값"}: ${all(d, "pt").map((p) => p.text).join(", ")}`);
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------- 스마트아트
function smartArtText(xml) {
  const root = parseXml(xml);
  const points = new Map(all(root, "pt").map((p) => [p.at.modelId, p]));
  const kids = new Map();
  for (const c of all(root, "cxn")) {
    if (c.at.type && c.at.type !== "parOf") continue;
    if (!kids.has(c.at.srcId)) kids.set(c.at.srcId, []);
    kids.get(c.at.srcId).push([Number(c.at.srcOrd), c.at.destId]);
  }
  const lines = [];
  const seen = new Set();
  const walk = (id, depth) => {
    if (seen.has(id)) return;
    seen.add(id);
    const t = textOf(points.get(id));
    if (t) lines.push(`${"  ".repeat(depth)}- ${t}`);
    for (const [, next] of (kids.get(id) || []).sort((a, b) => a[0] - b[0])) walk(next, t ? depth + 1 : depth);
  };
  for (const [id, p] of points) if (p.at.type === "doc") walk(id, 0);
  return lines.length ? `[스마트아트: 위에서 아래 순서, 들여쓴 것은 아래 단계]\n${lines.join("\n")}` : "";
}

// ---------------------------------------------------------------- 도형 배치
const SHAPE = { rect: "사각형", roundRect: "둥근 사각형", ellipse: "타원", diamond: "마름모", triangle: "삼각형", flowChartDecision: "판단(마름모)", flowChartProcess: "처리(사각형)", flowChartTerminator: "시작/끝", flowChartDocument: "문서", flowChartInputOutput: "입출력", flowChartMagneticDisk: "저장소", can: "원통(저장소)", cloud: "구름", rightArrow: "오른쪽 화살표", leftArrow: "왼쪽 화살표", upArrow: "위쪽 화살표", downArrow: "아래쪽 화살표", line: "선" };

/** 묶음 안의 좌표를 전체 좌표로 바꾸며 도형을 모은다 */
function collectShapes(node, toPage = (x) => x, out = []) {
  for (const k of node.kids) {
    if (k.tag === "grpSp" || k.tag === "wgp") {
      const x = first(k.kids.find((p) => p.tag === "grpSpPr") || { kids: [] }, "xfrm");
      const part = (t) => x?.kids.find((p) => p.tag === t)?.at || {};
      const [off, ext, chOff, chExt] = [part("off"), part("ext"), part("chOff"), part("chExt")].map((a) => ({ x: Number(a.x || a.cx || 0), y: Number(a.y || a.cy || 0) }));
      const sx = chExt.x ? ext.x / chExt.x : 1;
      const sy = chExt.y ? ext.y / chExt.y : 1;
      collectShapes(k, (b) => toPage({ x: off.x + (b.x - chOff.x) * sx, y: off.y + (b.y - chOff.y) * sy, w: b.w * sx, h: b.h * sy }), out);
      continue;
    }
    if (!["sp", "cxnSp", "wsp", "pic", "graphicFrame"].includes(k.tag)) { collectShapes(k, toPage, out); continue; }
    const x = k.kids.find((p) => p.tag === "xfrm") || first(k.kids.find((p) => p.tag === "spPr") || { kids: [] }, "xfrm");
    const off = x?.kids.find((p) => p.tag === "off")?.at;
    const ext = x?.kids.find((p) => p.tag === "ext")?.at;
    const cNvPr = first(k, "cNvPr");
    const line = first(k.kids.find((p) => p.tag === "spPr") || { kids: [] }, "ln");
    const hasTip = (t) => { const e = line?.kids.find((p) => p.tag === t); return Boolean(e?.at.type && e.at.type !== "none"); };
    const geom = first(k, "prstGeom")?.at.prst || "";
    out.push({
      id: cNvPr?.at.id, name: cNvPr?.at.name || "", tag: k.tag, geom,
      text: textOf(k.kids.find((p) => p.tag === "txBody") || k.kids.find((p) => p.tag === "txbx")),
      placeholder: Boolean(first(k, "nvPr", "ph")),
      box: off && ext ? toPage({ x: Number(off.x), y: Number(off.y), w: Number(ext.cx), h: Number(ext.cy) }) : null,
      flipX: x?.at.flipH === "1", flipY: x?.at.flipV === "1",
      isLine: k.tag === "cxnSp" || geom === "line" || /Connector/.test(geom),
      from: first(k, "stCxn")?.at.id, to: first(k, "endCxn")?.at.id, tipStart: hasTip("headEnd"), tipEnd: hasTip("tailEnd"),
    });
  }
  return out;
}

/**
 * @param {{w: number, h: number}} [page] 있으면 위치를 화면 비율(%)로 적는다
 * @returns {string} 배치를 적을 도형이 없으면 ""
 */
function layoutText(xml, page) {
  const shapes = collectShapes(parseXml(xml));
  const boxes = shapes.filter((s) => !s.isLine);
  if (!shapes.some((s) => s.isLine || ((s.tag === "sp" || s.tag === "wsp") && !s.placeholder))) return "";
  const kind = (s) => (s.tag === "pic" ? "그림" : s.tag === "graphicFrame" ? "표/차트" : s.placeholder ? "글 영역" : SHAPE[s.geom] || s.geom || "도형");
  const label = (s) => (s.text ? `"${s.text}"` : `${kind(s)}(${s.name})`);
  const pct = (v, total) => `${Math.round((v / total) * 100)}%`;
  const lines = [];
  for (const s of [...boxes].sort((a, b) => (a.box?.y ?? 0) - (b.box?.y ?? 0) || (a.box?.x ?? 0) - (b.box?.x ?? 0))) {
    const where = page && s.box ? ` — 왼쪽 ${pct(s.box.x, page.w)}, 위 ${pct(s.box.y, page.h)}, 너비 ${pct(s.box.w, page.w)}, 높이 ${pct(s.box.h, page.h)}` : "";
    lines.push(`- ${kind(s)} ${s.text ? `"${s.text}"` : `(${s.name})`}${where}`);
  }
  // 도형에 붙지 않은 선은 끝점에서 가장 가까운 도형으로 추정한다
  const near = (x, y) => {
    const dist = (b) => Math.hypot(Math.max(b.x - x, 0, x - b.x - b.w), Math.max(b.y - y, 0, y - b.y - b.h));
    const best = boxes.filter((s) => s.box && !s.placeholder).sort((a, b) => dist(a.box) - dist(b.box))[0];
    return best && page && dist(best.box) < page.w * 0.05 ? `${label(best)}(추정)` : "연결 안 됨";
  };
  for (const s of shapes.filter((x) => x.isLine)) {
    const end = (id, right, down) => {
      const hit = shapes.find((x) => x.id === id);
      if (hit) return label(hit);
      return s.box ? near(s.box.x + (right ? s.box.w : 0), s.box.y + (down ? s.box.h : 0)) : "연결 안 됨";
    };
    const a = end(s.from, s.flipX, s.flipY);
    const b = end(s.to, !s.flipX, !s.flipY);
    const arrow = s.tipStart && s.tipEnd ? "↔" : s.tipStart ? "←" : s.tipEnd ? "→" : "—";
    lines.push(`- ${arrow === "—" ? "연결선" : "화살표"}: ${a} ${arrow} ${b}${s.text ? ` (${s.text})` : ""}`);
  }
  return `[도형 배치${page ? " · 위에서 아래 순서" : ""}]\n${lines.join("\n")}`;
}

module.exports = { chartText, smartArtText, layoutText };
