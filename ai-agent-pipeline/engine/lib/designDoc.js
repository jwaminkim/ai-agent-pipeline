/**
 * 설계서의 상세 내용(기능 상세 · 화면 시안 · API · 테이블)을 문서 섹션으로 만든다. reportDocs.js가 쓴다.
 *
 * 화면 시안은 AI가 HTML을 직접 쓰지 않고 "무엇이 어디에 있는지"(screens[].layout)만 답하면 여기서 그린다.
 * → 모양이 일정하고, 값은 모두 이스케이프되어 문서 안에서 스크립트가 실행될 수 없다.
 * 예전 형식(areas · 열 이름만 있는 테이블 등)의 산출물도 그대로 열린다.
 */
function esc(t) {
  return String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
const arr = (v) => (Array.isArray(v) ? v : []);
const keys = (o) => (o && typeof o === "object" && !Array.isArray(o) ? Object.keys(o) : []);
/** AI가 문자열 대신 객체 · 배열로 답해도 읽을 수 있게 */
const text = (v) => (v == null ? "" : Array.isArray(v) ? v.map(text).join(", ") : typeof v === "object" ? keys(v).map((k) => `${k}: ${text(v[k])}`).join(", ") : String(v));
const yesNo = (v) => (v === true ? "필수" : v === false ? "선택" : text(v));

/** 입력 · 응답 · 열 목록: [{name, ...}] · ["name"] · {name: 설명} 을 모두 [{name, ...}]로 */
function fields(v) {
  if (Array.isArray(v)) return v.map((x) => (x && typeof x === "object" ? x : { name: text(x) }));
  return keys(v).map((k) => (v[k] && typeof v[k] === "object" && !Array.isArray(v[k]) ? { name: k, ...v[k] } : { name: k, description: text(v[k]) }));
}

// ---------------------------------------------------------------- 기능
function featureSections(features) {
  const sec = [
    {
      table: {
        head: ["번호", "기능", "하는 일", "쓰는 사람", "요구사항"],
        rows: features.map((f) => [f.id, f.name, text(f.summary), text(f.users), text(f.requirement_ids)]),
      },
    },
  ];
  for (const f of features) {
    sec.push({ h3: `${f.id} ${f.name}` });
    const basics = [
      ["하는 일", text(f.summary)],
      ["쓰는 사람", text(f.users)],
      ["시작 조건", text(f.precondition)],
      ["끝난 뒤 상태", text(f.result)],
      ["관련 화면", text(f.screens)],
      ["관련 API", text(f.apis)],
      ["관련 테이블", text(f.tables)],
    ].filter(([, v]) => v);
    sec.push({ table: { head: ["항목", "내용"], rows: basics } });
    if (arr(f.flow).length) sec.push({ h4: "처리 순서" }, { steps: f.flow.map(text) });
    const inputs = fields(f.inputs);
    if (inputs.length) {
      sec.push({ h4: "입력 항목과 검사 규칙" }, { table: { head: ["항목", "형식", "필수", "검사 규칙", "틀렸을 때 안내"], rows: inputs.map((x) => [x.name, text(x.type), yesNo(x.required), text(x.rule ?? x.description), text(x.error)]) } });
    }
    if (arr(f.rules).length) sec.push({ h4: "업무 규칙" }, { list: f.rules.map(text) });
    if (arr(f.exceptions).length) {
      sec.push({ h4: "예외 상황" }, { table: { head: ["이런 경우", "이렇게 처리"], rows: f.exceptions.map((x) => (typeof x === "string" ? [x, ""] : [text(x.case), text(x.handling)])) } });
    }
    if (arr(f.acceptance).length) sec.push({ h4: "완료 확인 기준" }, { list: f.acceptance.map(text) });
  }
  return sec;
}

// ---------------------------------------------------------------- 화면 시안
const TYPE_NAME = {
  heading: "제목", text: "글", input: "입력칸", password: "비밀번호 입력칸", textarea: "여러 줄 입력칸", select: "선택 목록", date: "날짜", search: "검색칸",
  checkbox: "체크박스", radio: "하나 고르기", button: "버튼", link: "링크", table: "표", list: "목록", cards: "요약 카드", tabs: "탭", image: "이미지", chart: "그래프", alert: "안내문",
};
const POSITIONS = ["header", "sidebar", "main", "aside", "footer", "modal"];

/** 설명이나 동작이 있는 요소에만 번호를 붙인다 (시안의 번호 = 아래 표의 번호) */
const isNumbered = (e) => Boolean(e?.description || e?.action);

function elementHtml(e, no) {
  const badge = no ? `<i class="mk-no">${no}</i>` : "";
  const label = e.label ? `<span class="mk-lb">${esc(e.label)}</span>` : "";
  const value = e.value ? esc(text(e.value)) : `<span class="mk-ph">${esc(text(e.placeholder))}</span>`;
  const options = arr(e.options).map(text);
  let inner;
  switch (e.type) {
    case "heading":
      return `<div class="mk-el full mk-title">${badge}${esc(e.label || e.value)}</div>`;
    case "button":
      return `<div class="mk-el auto">${badge}<span class="mk-btn${e.primary ? " pri" : ""}">${esc(e.label)}</span></div>`;
    case "link":
      return `<div class="mk-el auto">${badge}<span class="mk-link">${esc(e.label)}</span></div>`;
    case "alert":
      return `<div class="mk-el full">${badge}<div class="mk-alert">${esc(e.value || e.label)}</div></div>`;
    case "tabs":
      return `<div class="mk-el full">${badge}<div class="mk-tabs">${options.map((o, i) => `<span class="${o === e.value || (!e.value && i === 0) ? "on" : ""}">${esc(o)}</span>`).join("")}</div></div>`;
    case "checkbox":
    case "radio": {
      const list = options.length ? options : [e.label];
      const chosen = arr(e.value).length ? arr(e.value) : [e.value];
      inner = `<div class="mk-opts">${list.map((o) => `<span><b class="${e.type === "radio" ? "r" : ""}${e.value === true || chosen.includes(o) ? " on" : ""}"></b>${esc(o)}</span>`).join("")}</div>`;
      return `<div class="mk-el ${width(e, "full")}">${badge}${options.length ? label : ""}${inner}</div>`;
    }
    case "table": {
      const cols = arr(e.columns).map(text);
      const rows = arr(e.rows).map((r) => (Array.isArray(r) ? r : cols.map((c) => r?.[c])));
      inner = `<table class="mk-tb"><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(text(c))}</td>`).join("")}</tr>`).join("")}</table>`;
      break;
    }
    case "list":
      inner = `<ul class="mk-ul">${(options.length ? options : arr(e.rows).map(text)).map((o) => `<li>${esc(o)}</li>`).join("")}</ul>`;
      break;
    case "cards":
      inner = `<div class="mk-cards">${arr(e.rows).map((r) => `<div><small>${esc(text(arr(r)[0] ?? r))}</small><b>${esc(text(arr(r)[1]))}</b></div>`).join("")}</div>`;
      break;
    case "chart": {
      const rows = arr(e.rows).filter(Array.isArray);
      const max = Math.max(1, ...rows.map((r) => Number(r[1]) || 0));
      inner = `<div class="mk-chart">${rows.map((r) => `<div><b style="height:${Math.round(((Number(r[1]) || 0) / max) * 70)}px"></b><small>${esc(text(r[0]))}</small></div>`).join("")}</div>`;
      break;
    }
    case "image":
      inner = `<div class="mk-img">${esc(e.value || "이미지")}</div>`;
      break;
    case "text":
      inner = e.value ? `<div>${esc(text(e.value))}</div>` : "";
      break;
    default: {
      // input · password · textarea · select · date · search · 모르는 종류
      const mark = { select: "▾", date: "📅", search: "🔍" }[e.type] || "";
      inner = `<div class="mk-in${e.type === "textarea" ? " ta" : ""}"><span>${e.type === "password" && e.value ? "••••••••" : value}</span><em>${mark}</em></div>`;
    }
  }
  return `<div class="mk-el ${width(e, "full")}">${badge}${label}${inner}</div>`;
}

function width(e, fallback) {
  return ["full", "half", "third", "auto"].includes(e.width) ? e.width : fallback;
}

/** 화면 하나의 시안. layout이 없으면(예전 형식) 영역 상자만 그린다 */
function screenHtml(sc) {
  const layout = arr(sc.layout).filter((a) => arr(a.elements).length);
  if (!layout.length) {
    const areas = arr(sc.areas).map((x) => `<div class="wf-box">${esc(text(x))}</div>`).join("");
    return { html: `<div class="wf"><div class="wf-h">${esc(sc.name)}<span>${esc(text(sc.requirement_ids))}</span></div>${areas}</div>`, items: [] };
  }
  const items = [];
  const at = Object.fromEntries(POSITIONS.map((p) => [p, ""]));
  // 번호가 화면에서 읽는 순서와 같도록 위치 순서대로 그린다
  for (const pos of POSITIONS) {
    for (const area of layout.filter((a) => (POSITIONS.includes(a.position) ? a.position : "main") === pos)) {
      const els = area.elements.map((e) => {
        if (isNumbered(e)) items.push(e);
        return elementHtml(e, isNumbered(e) ? items.length : 0);
      });
      // 영역 이름이 바로 아래 항목 이름과 같으면 두 번 쓰지 않는다
      const showTitle = area.area && pos !== "header" && pos !== "footer" && !area.elements.some((e) => e.label === area.area);
      at[pos] += `<div class="mk-area">${showTitle ? `<div class="mk-at">${esc(area.area)}</div>` : ""}<div class="mk-row">${els.join("")}</div></div>`;
    }
  }
  const mobile = sc.device === "mobile";
  const html =
    `<div class="mk${mobile ? " mobile" : ""}"><div class="mk-bar"><u></u><u></u><u></u><span>${esc(sc.path || sc.name)}</span></div>` +
    (at.header ? `<div class="mk-header">${at.header}</div>` : "") +
    `<div class="mk-body">${at.sidebar ? `<div class="mk-side">${at.sidebar}</div>` : ""}<div class="mk-main">${at.main}</div>${at.aside ? `<div class="mk-side">${at.aside}</div>` : ""}</div>` +
    (at.footer ? `<div class="mk-footer">${at.footer}</div>` : "") +
    (at.modal ? `<div class="mk-modal"><div class="mk-mt">팝업 창</div>${at.modal}</div>` : "") +
    `</div>`;
  return { html, items };
}

function screenSections(list) {
  // 형식에 맞지 않는 빈 값이 섞여도 문서가 열리게 거른다
  const isObj = (x) => x && typeof x === "object";
  const screens = list.filter(isObj).map((s) => ({ ...s, layout: arr(s.layout).filter(isObj).map((a) => ({ ...a, elements: arr(a.elements).filter(isObj) })) }));
  const sec = [
    { p: "실제 화면에 가깝게 그린 시안입니다. 화면 속 값은 예시이고, 색과 세부 모양은 개발하면서 달라질 수 있습니다. 시안의 번호는 바로 아래 표의 번호와 같습니다." },
    {
      table: {
        head: ["화면", "주소 · 위치", "목적", "요구사항"],
        rows: screens.map((s) => [s.name, text(s.path), text(s.purpose), text(s.requirement_ids)]),
      },
    },
  ];
  const moves = screens.flatMap((s) => arr(s.links).map((l) => [s.name, text(l.when ?? l), text(l.to)]));
  if (moves.length) sec.push({ h3: "화면 이동" }, { table: { head: ["이 화면에서", "이렇게 하면", "여기로"], rows: moves } });
  for (const s of screens) {
    const { html, items } = screenHtml(s);
    sec.push({ h3: `화면: ${s.name}` });
    if (s.purpose) sec.push({ p: text(s.purpose) });
    const parts = arr(s.layout).length ? arr(s.layout).map((a) => `${a.area || ""}(${arr(a.elements).map((e) => e.label || text(e.value)).filter(Boolean).join(", ")})`) : arr(s.areas).map(text);
    sec.push({ html, alt: `${s.name} 화면: ${parts.join(" / ")} — 시안 그림은 HTML 문서에서 볼 수 있습니다.` });
    if (items.length) {
      sec.push({ table: { head: ["번호", "항목", "종류", "설명", "누르거나 입력하면"], rows: items.map((e, i) => [String(i + 1), text(e.label || e.value), TYPE_NAME[e.type] || text(e.type), text(e.description), text(e.action)]) } });
    }
    if (arr(s.states).length) {
      sec.push({ h4: "상황별 화면" }, { table: { head: ["상황", "보이는 모습"], rows: s.states.map((x) => (typeof x === "string" ? [x, ""] : [text(x.name), text(x.description)])) } });
    }
  }
  return sec;
}

// ---------------------------------------------------------------- API · 테이블
function apiSections(spec) {
  const list = keys(spec).map((k) => {
    const v = spec[k];
    const [method, ...rest] = k.split(" ");
    return { key: k, method: rest.length ? method : "", url: rest.length ? rest.join(" ") : k, v: v && typeof v === "object" ? v : { description: text(v) } };
  });
  const sec = [
    { table: { head: ["방식", "주소", "하는 일", "쓸 수 있는 사람", "요구사항"], rows: list.map((a) => [a.method, a.url, text(a.v.description || a.v.summary), text(a.v.auth), text(a.v.requirement_ids)]) } },
  ];
  for (const a of list) {
    const req = fields(a.v.request);
    const res = fields(a.v.response);
    const err = arr(a.v.errors);
    if (!req.length && !res.length && !err.length) continue;
    sec.push({ h3: a.key });
    if (req.length) sec.push({ h4: "보내는 값" }, { table: { head: ["이름", "형식", "필수", "설명"], rows: req.map((x) => [x.name, text(x.type), yesNo(x.required), text(x.description)]) } });
    if (res.length) sec.push({ h4: "받는 값 (성공)" }, { table: { head: ["이름", "형식", "설명"], rows: res.map((x) => [x.name, text(x.type), text(x.description)]) } });
    if (err.length) sec.push({ h4: "실패 응답" }, { table: { head: ["코드", "이런 경우", "사용자에게 보이는 말"], rows: err.map((x) => (typeof x === "string" ? ["", x, ""] : [text(x.code), text(x.when), text(x.message)])) } });
  }
  return sec;
}

function tableSections(schema) {
  const sec = [];
  const simple = [];
  for (const name of keys(schema)) {
    const v = schema[name];
    const cols = fields(Array.isArray(v) ? v : v?.columns);
    if (!cols.some((c) => c.type || c.description)) {
      simple.push([name, Array.isArray(v) ? "" : text(v?.description ?? (typeof v === "string" ? v : "")), cols.map((c) => c.name).join(", ")]);
      continue;
    }
    sec.push({ h3: name });
    if (v.description) sec.push({ p: text(v.description) });
    sec.push({ table: { head: ["열", "형식", "키", "빈 값", "설명"], rows: cols.map((c) => [c.name, text(c.type), text(c.key), c.nullable === true ? "가능" : c.nullable === false ? "안 됨" : text(c.nullable), text(c.description)]) } });
    if (arr(v.relations).length) sec.push({ h4: "다른 테이블과의 관계" }, { list: v.relations.map(text) });
    if (arr(v.indexes).length) sec.push({ h4: "인덱스 (빠른 조회용)" }, { list: v.indexes.map(text) });
  }
  if (simple.length) sec.unshift({ table: { head: ["테이블", "뜻", "열"], rows: simple } });
  return sec;
}

const CSS = `.mk{position:relative;border:1px solid #b8c0cf;border-radius:10px;overflow:hidden;background:#fff;margin:12px 0 14px;font-size:13px;line-height:1.5;box-shadow:0 3px 12px #0001;break-inside:avoid}.mk.mobile{max-width:360px;margin-left:auto;margin-right:auto}
.mk-bar{display:flex;align-items:center;gap:6px;background:#e8ecf3;padding:7px 12px;border-bottom:1px solid #d3d9e4}.mk-bar u{width:9px;height:9px;border-radius:50%;background:#b8c0cf}.mk-bar span{margin-left:8px;background:#fff;border-radius:5px;padding:1px 12px;color:#6b7385;font-size:12px;flex:1}
.mk-header{background:#22304a;color:#fff;padding:8px 18px 8px 30px}.mk-header .mk-btn:not(.pri),.mk-header .mk-link{color:#fff;background:none}.mk-header .mk-el.mk-title{font-size:15px;flex:1 1 auto}.mk-footer{background:#f0f3f8;padding:8px 18px 8px 30px;color:#6b7385}
.mk-body{display:flex;align-items:stretch}.mk.mobile .mk-body{display:block}.mk-main{flex:1;min-width:0;padding:14px 18px 14px 30px}.mk-side{flex:0 0 190px;background:#f7f9fc;border-right:1px solid #e3e7ef;padding:14px 14px 14px 28px}.mk-main+.mk-side{border-right:0;border-left:1px solid #e3e7ef}
.mk-area{margin-bottom:14px}.mk-header .mk-area,.mk-footer .mk-area,.mk-area:last-child{margin-bottom:0}.mk-at{font-size:11.5px;font-weight:700;color:#8a93a6;margin-bottom:6px}.mk-row{display:flex;flex-wrap:wrap;gap:10px 26px;align-items:flex-end}
.mk-el{position:relative;box-sizing:border-box;min-width:0}.mk-el.full{flex:1 1 100%}.mk-el.half{flex:1 1 calc(50% - 26px)}.mk-el.third{flex:1 1 calc(33% - 26px)}.mk-el.auto{flex:0 0 auto}.mk-title{font-size:17px;font-weight:800}
.mk-no{position:absolute;left:-21px;top:0;z-index:1;min-width:17px;height:17px;border-radius:9px;background:#e0523f;color:#fff!important;font:700 11px/17px sans-serif!important;text-align:center;display:block}
.mk-lb{display:block;font-size:12px;color:#4a5265;font-weight:700;margin-bottom:3px}.mk-in{display:flex;justify-content:space-between;gap:8px;border:1px solid #c5ccd9;border-radius:6px;padding:6px 10px;background:#fff;min-height:20px}.mk-in.ta{min-height:58px}.mk-in em{font-style:normal;color:#8a93a6}.mk-ph{color:#a5adbd}
.mk-btn{display:inline-block;border:1px solid #c5ccd9;border-radius:6px;padding:6px 16px;background:#fff;font-weight:700}.mk-btn.pri{background:#3f74dd;border-color:#3f74dd;color:#fff}.mk-link{color:#3f74dd;text-decoration:underline;padding:6px 0;display:inline-block}
.mk-alert{background:#fff3e0;border:1px solid #f0c27a;border-radius:6px;padding:7px 12px;color:#7a4b00}.mk-tabs{display:flex;gap:4px;border-bottom:2px solid #e3e7ef}.mk-tabs span{padding:6px 14px;color:#6b7385}.mk-tabs .on{color:#3f74dd;font-weight:700;border-bottom:2px solid #3f74dd;margin-bottom:-2px}
.mk-opts{display:flex;flex-wrap:wrap;gap:4px 16px}.mk-opts span{display:flex;align-items:center;gap:6px}.mk-opts b{width:13px;height:13px;border:1px solid #8a93a6;border-radius:3px;background:#fff}.mk-opts b.r{border-radius:50%}.mk-opts b.on{background:#3f74dd;border-color:#3f74dd;box-shadow:inset 0 0 0 2px #fff}
.mk-tb{font-size:12.5px;margin:0}.mk-tb th{background:#f0f3f8}.mk-ul{margin:0}.mk-cards{display:flex;flex-wrap:wrap;gap:10px}.mk-cards div{flex:1 1 110px;border:1px solid #dfe3ea;border-radius:8px;padding:9px 12px}.mk-cards small{display:block;color:#6b7385}.mk-cards b{font-size:17px}
.mk-img{background:#eef1f6;border:1px dashed #b8c0cf;border-radius:6px;min-height:70px;display:flex;align-items:center;justify-content:center;color:#8a93a6}.mk-chart{display:flex;gap:10px;align-items:flex-end;border-bottom:1px solid #c5ccd9;padding-top:6px}.mk-chart div{flex:1;text-align:center}.mk-chart b{display:block;background:#8fb0ee;border-radius:4px 4px 0 0}.mk-chart small{color:#6b7385}
.mk-modal{margin:0 auto 18px;max-width:440px;border:1px solid #8a93a6;border-radius:10px;padding:14px 18px 14px 30px;background:#fff;box-shadow:0 6px 22px #0003}.mk-mt{font-size:11.5px;font-weight:700;color:#8a93a6;margin-bottom:8px}`;

module.exports = { featureSections, screenSections, apiSections, tableSections, text, CSS };
