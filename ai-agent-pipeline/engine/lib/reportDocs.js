/**
 * 사람이 읽는 문서 (기획서 · 설계서 · 납품/결과/변경 보고서 · 사용량 보고서 · 이슈 기록)
 *
 * state/ 의 산출물로 문서 내용(섹션 목록)을 만들고, HTML(대시보드 새 탭)과 Markdown(저장 · 보관)으로 바꾼다.
 * 엔진(완료 시 보관)과 대시보드(문서 보기 · 저장)가 같은 모듈을 써서 두 결과가 어긋나지 않게 한다.
 * AI를 부르지 않는다 — 이미 만들어진 산출물을 정리만 한다.
 */
const fs = require("fs");
const path = require("path");
const { readJSON } = require("./atomicFile");
const { evaluatePlan } = require("./stagePlan");
const designDoc = require("./designDoc");
const usageReport = require("./usageReport");
const CONFIG = require("../config/pipeline.config.json");

const STATE_DIR = path.join(__dirname, "..", "..", "state");
const read = (rel, fallback) => readJSON(path.join(STATE_DIR, rel), fallback);
const artifact = (stage) => read(`artifacts/${stage}.json`, null);
const stageName = (id) => CONFIG.stages.find((s) => s.id === id)?.name || id || "";

const REPORT_NAME = { full: "납품 보고서", short: "결과 보고서", change: "변경 보고서" };
const KINDS = ["plan", "design", "report", "usage", "issues"];

function esc(t) {
  return String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
const arr = (v) => (Array.isArray(v) ? v : []);
const keys = (o) => (o && typeof o === "object" && !Array.isArray(o) ? Object.keys(o) : []);
const pad = (n) => String(n).padStart(2, "0");
/** 2026-12-15 12:49 (이 PC의 시간대) */
const fmtTime = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function loadSelection() {
  const sel = read("agent_selection.json", {});
  return {
    selected: sel.enabled_stages?.length ? sel.enabled_stages : CONFIG.presets["full-delivery"].enabledStages,
    autoSkip: sel.auto_skip !== false,
  };
}

function versionCallout(stage) {
  const v = read("pipeline_status.json", {}).doc_versions?.[stage];
  if (!v || v.n < 2 || !v.changes?.length) return [];
  return [{ callout: `v${v.n} — 바뀐 점: ${v.changes.join(" / ")}` }];
}

function docVersion(stage) {
  return read("pipeline_status.json", {}).doc_versions?.[stage]?.n || 1;
}

/** 승인 상태 문구 */
function approvalState(stage) {
  const s = read("pipeline_status.json", {});
  if (s.pending_approval?.stage === stage) return "승인 대기";
  if ((s.completed_stages || []).includes(stage)) return "확정";
  return "작성 중";
}

/** 기획 단계 승인 때 사람이 답한 질문 */
function answeredQuestions() {
  const notes = read("pipeline_status.json", {}).human_notes || [];
  return notes.filter((n) => n.stage === "01-planning").flatMap((n) => n.answers || []);
}

// ---------------------------------------------------------------- 기획서
function planSections() {
  const a = artifact("01-planning");
  if (!a) return null;
  const r = a.result;
  const reqs = arr(r.output?.requirements);
  const answered = answeredQuestions();
  const questions = arr(r.questions).map((q) => (typeof q === "string" ? { question: q, assumption: "" } : q));
  const open = questions.filter((q) => !answered.some((x) => x.question === q.question));
  const byFile = new Map();
  for (const q of reqs) {
    const f = q.source?.file || "(근거 미기재)";
    byFile.set(f, [...(byFile.get(f) || []), q.id]);
  }
  const sec = [...versionCallout("01-planning")];
  sec.push({ h: "1. 요약" }, { p: `요구사항 ${reqs.length}개 · 확인이 필요한 질문 ${open.length}개 · 가정 ${arr(r.assumptions).length}개` });
  sec.push({ h: "2. 참고한 문서" }, { table: { head: ["파일", "이 문서에서 나온 요구사항"], rows: [...byFile].map(([f, ids]) => [f, ids.join(", ")]) } });
  sec.push(
    { h: `3. 요구사항 (${reqs.length}개)` },
    { p: "각 요구사항이 문서의 어디에서 나왔는지 함께 적었습니다." },
    {
      table: {
        head: ["ID", "기능", "내용", "우선순위", "원문 근거"],
        rows: reqs.map((q) => [
          q.id,
          q.title,
          q.description,
          q.priority || "",
          { text: [q.source?.file, q.source?.location].filter(Boolean).join(" · "), sub: q.source?.quote ? `"${q.source.quote}"` : "" },
        ]),
      },
    }
  );
  sec.push({ h: "4. AI가 가정한 점" }, { list: [...arr(r.assumptions), ...open.filter((q) => q.assumption).map((q) => `${q.question} → ${q.assumption}`)], empty: "없음" });
  sec.push(
    { h: "5. 질문과 답변" },
    { list: [...answered.map((q) => `${q.question} — 답: ${q.answer}`), ...open.map((q) => `${q.question} — (답변 없음: ${q.assumption || "가정 없음"})`)], empty: "없음" }
  );
  sec.push({ h: "6. 문서에 없어서 넣지 않은 것" }, { list: arr(r.excluded), empty: "없음" });
  return { title: `기획서 v${docVersion("01-planning")}`, state: approvalState("01-planning"), sections: sec, toc: true };
}

// ---------------------------------------------------------------- 설계서
function archHtml(components) {
  if (!components.length) return null;
  const boxes = components.map((c) => `<div class="bx"><b>${esc(c.name)}</b><br>${esc(c.role || "")}${c.tech ? `<br><small>${esc(c.tech)}</small>` : ""}</div>`);
  return `<div class="arch">${boxes.join('<div class="ar">→</div>')}</div>`;
}

/** 기능 · 화면 시안 · API · 테이블의 자세한 내용은 designDoc.js가 만든다 */
function designSections() {
  const a = artifact("03-design");
  if (!a) return null;
  const r = a.result;
  const o = r.output || {};
  const reqs = arr(artifact("01-planning")?.result.output?.requirements);
  const features = arr(o.features);
  const screens = arr(o.screens);
  const apis = keys(o.api_spec);
  const tables = keys(o.db_schema);
  const comps = arr(o.components);
  let n = 1;
  const sec = [];
  if (r.demo) sec.push({ callout: "데모 예시입니다. 올린 문서를 읽고 만든 설계가 아니라, 설계서가 어떤 모습인지 보여주는 고정된 예시입니다." });
  sec.push(...versionCallout("03-design"));

  sec.push({ h: `${n++}. 전체 구조` }, { p: o.architecture || "" });
  const ah = archHtml(comps);
  if (ah) sec.push({ html: ah, alt: comps.map((c) => `${c.name}(${c.role || ""})`).join(" → ") });
  if (arr(o.permissions).length) {
    sec.push({ h3: "사용자별 권한" }, { table: { head: ["역할", "할 수 있는 일", "할 수 없는 일"], rows: o.permissions.map((p) => [p.role, designDoc.text(p.can), designDoc.text(p.cannot)]) } });
  }
  if (features.length) sec.push({ h: `${n++}. 기능 상세 (${features.length}개)` }, ...designDoc.featureSections(features));
  sec.push({ h: `${n++}. 화면 시안 (${screens.length}개)` }, ...(screens.length ? designDoc.screenSections(screens) : [{ p: "화면이 없는 프로젝트입니다." }]));
  sec.push({ h: `${n++}. API (${apis.length}개)` }, ...(apis.length ? designDoc.apiSections(o.api_spec) : [{ p: "없음" }]));
  sec.push({ h: `${n++}. 테이블 (${tables.length}개)` }, ...(tables.length ? designDoc.tableSections(o.db_schema) : [{ p: "없음" }]));
  if (arr(o.common_rules).length) {
    sec.push({ h: `${n++}. 공통 기준` }, { table: { head: ["구분", "기준"], rows: o.common_rules.map((c) => [c.area, c.rule]) } });
  }

  if (reqs.length) {
    const linked = (x, id) => arr(x?.requirement_ids).includes(id);
    const join = (list) => list.join(", ") || "—";
    sec.push(
      { h: `${n++}. 요구사항 ↔ 설계 연결` },
      {
        table: {
          head: ["요구사항", "기능", "화면", "API"],
          rows: reqs.map((q) => [
            `${q.id} ${q.title}`,
            join(features.filter((x) => linked(x, q.id)).map((x) => `${x.id} ${x.name}`)),
            join(screens.filter((x) => linked(x, q.id)).map((x) => x.name)),
            join(apis.filter((k) => linked(o.api_spec[k], q.id))),
          ]),
        },
      }
    );
  }
  const sel = loadSelection();
  const plan = r.stage_plan ? evaluatePlan(r.stage_plan, { selectedStages: sel.selected, autoSkip: sel.autoSkip }) : [];
  if (plan.length) {
    sec.push(
      { h: `${n++}. 실행할 단계` },
      { table: { head: ["단계", "실행", "이유"], rows: plan.map((p) => [stageName(p.stage), p.skip ? "건너뜀" : "실행", p.note ? `${p.reason} (${p.note})` : p.reason]) } }
    );
  }
  sec.push({ h: `${n++}. 설계에서 가정한 점` }, { list: arr(r.assumptions), empty: "없음" });
  if (arr(r.open_issues).length) sec.push({ h: `${n++}. 확인이 필요한 점` }, { list: r.open_issues });
  return { title: `설계서 v${docVersion("03-design")}`, state: approvalState("03-design"), sections: sec, toc: true };
}

// ---------------------------------------------------------------- 납품 · 결과 · 변경 보고서
function issueRows() {
  return arr(read("issues/issue_history.json", { issues: [] }).issues)
    .slice()
    .reverse()
    .map((x) => [fmtTime(x.at), stageName(x.stage), x.title, x.resolution || (x.status === "pending" ? "결정 대기" : "—")]);
}

function reportSections() {
  const a = artifact("12-delivery");
  if (!a) return null;
  const r = a.result;
  const kind = REPORT_NAME[r.report_kind] ? r.report_kind : "full";
  const tech = read("tech_stack.json", {});
  const sec = [];
  if (kind === "short") sec.push({ callout: "빠른 프로토타입용 결과 보고서입니다. 실제로 쓰기 전에 '남은 일'을 확인하세요." });
  sec.push({ h: "1. 요약" }, { p: r.summary || "" }, { table: { head: ["항목", "내용"], rows: [["결과물 위치", tech.output_path || "(지정 안 됨)"], ["테스트", r.test_results || "—"]] } });

  let n = 2;
  const steps = arr(r.run_instructions?.steps);
  if (kind !== "change" && steps.length) {
    sec.push(
      { h: `${n++}. 실행 방법` },
      { p: `결과물 폴더에서 명령 창(터미널)을 열고 아래를 차례로 실행하세요.${r.run_instructions.open_url ? ` 그다음 브라우저에서 ${r.run_instructions.open_url} 을 엽니다.` : ""}` },
      { code: steps }
    );
  }
  if (kind === "full") {
    sec.push(
      { h: `${n++}. 요구사항 추적표` },
      { table: { head: ["요구사항", "구현 파일", "테스트", "결과"], rows: arr(r.traceability).map((t) => [t.requirement_id, arr(t.files).join(", "), arr(t.tests).join(", "), t.result || ""]) } },
      { h: `${n++}. 보안 검토` },
      { list: arr(r.security_notes), empty: "기록 없음" }
    );
  }
  if (kind === "short") sec.push({ h: `${n++}. 남은 일` }, { list: arr(r.remaining_work), empty: "없음" });
  if (kind === "change") {
    sec.push(
      { h: `${n++}. 무엇을 왜 고쳤나` },
      { table: { head: ["요구사항", "고친 내용", "이유", "파일"], rows: arr(r.changes).map((c) => [c.requirement_id || "", c.what, c.why || "", arr(c.files).join(", ")]) } },
      { h: `${n++}. 바뀐 파일 목록` },
      { table: { head: ["구분", "파일"], rows: arr(r.changed_files).map((f) => [f.kind || "", f.path]) } },
      { h: `${n++}. 확인 방법` },
      { p: "기존 프로젝트의 빌드 · 실행 방식은 그대로입니다. 평소처럼 빌드한 뒤 아래를 확인하세요." },
      { list: arr(r.verify_steps), empty: "기록 없음" },
      { h: `${n++}. 영향 범위 · 주의` },
      { list: arr(r.impact_notes), empty: "없음" }
    );
  }
  const issues = issueRows();
  sec.push({ h: `${n++}. 진행 중 있었던 일` }, issues.length ? { table: { head: ["시각", "단계", "내용", "처리"], rows: issues } } : { p: "없음" });
  if (kind !== "short") sec.push({ h: `${n++}. 알려진 한계` }, { list: arr(r.known_limits), empty: "없음" });
  return { title: REPORT_NAME[kind], state: approvalState("12-delivery"), sections: sec, kind, toc: true };
}

// ---------------------------------------------------------------- 사용량 · 이슈
function usageSections() {
  const sections = usageReport.usageSections({ stageName, fmtTime, usage: read("usage.json", {}), done: read("pipeline_status.json", {}).status === "done" });
  return { title: "사용량 보고서", state: "기록", sections, toc: true };
}

function issuesSections() {
  const issues = arr(read("issues/issue_history.json", { issues: [] }).issues).slice().reverse();
  const STATUS = { resolved: "자동 해결", pending: "사람 결정 대기", decided: "사람 결정 완료" };
  return {
    title: "이슈 기록",
    state: "기록",
    sections: [
      issues.length
        ? { table: { head: ["시각", "단계", "상태", "내용", "설명", "해결 · 결정"], rows: issues.map((x) => [fmtTime(x.at), stageName(x.stage), STATUS[x.status] || x.status, x.title, x.description || "", x.resolution || ""]) } }
        : { p: "기록된 이슈가 없습니다." },
    ],
  };
}

/** @param {"plan"|"design"|"report"|"usage"|"issues"} kind  @returns 문서 또는 아직 없으면 null */
function buildDoc(kind) {
  const builders = { plan: planSections, design: designSections, report: reportSections, usage: usageSections, issues: issuesSections };
  const doc = builders[kind]?.();
  if (!doc) return null;
  const tech = read("tech_stack.json", {});
  const project = tech.output_path ? path.basename(tech.output_path) : "프로젝트";
  return { ...doc, project, meta: `작성: AI 에이전트 파이프라인 · ${fmtTime(new Date().toISOString())} · 상태: ${doc.state}` };
}

// ---------------------------------------------------------------- 출력
const cellText = (c) => (c && typeof c === "object" ? [c.text, c.sub].filter(Boolean).join(" / ") : String(c ?? ""));

function toMarkdown(doc) {
  let md = `# ${doc.title} — ${doc.project}\n\n${doc.meta}\n\n`;
  for (const s of doc.sections) {
    if (s.h) md += `## ${s.h}\n\n`;
    if (s.h3) md += `### ${s.h3}\n\n`;
    if (s.h4) md += `**${s.h4}**\n\n`;
    if (s.steps) md += s.steps.map((x, i) => `${i + 1}. ${x}`).join("\n") + "\n\n";
    if (s.p) md += `${s.p}\n\n`;
    if (s.callout) md += `> ${s.callout}\n\n`;
    if (s.list) md += (s.list.length ? s.list.map((x) => `- ${x}`).join("\n") : `- ${s.empty || "없음"}`) + "\n\n";
    if (s.table) {
      const cell = (c) => cellText(c).replace(/\|/g, "\\|").replace(/\n/g, " ");
      md += `| ${s.table.head.join(" | ")} |\n|${s.table.head.map(() => "---").join("|")}|\n`;
      md += s.table.rows.map((r) => `| ${r.map(cell).join(" | ")} |`).join("\n") + "\n\n";
    }
    if (s.html) md += `(그림) ${s.alt || ""}\n\n`;
    if (s.code) md += "```bash\n" + s.code.map((c) => (c.title ? `# ${c.title}\n${c.command}` : c.command)).join("\n\n") + "\n```\n\n";
  }
  return md;
}

const CSS = `body{font-family:"Malgun Gothic","Noto Sans KR",sans-serif;color:#1d2330;background:#f4f6fa;margin:0;line-height:1.65;font-size:14.5px}
.paper{max-width:980px;margin:70px auto 40px;background:#fff;padding:40px 48px;border-radius:10px;box-shadow:0 2px 14px #0001}
h1{font-size:24px;margin:0 0 4px}.meta{color:#6b7385;font-size:13px;margin-bottom:24px;border-bottom:1px solid #e3e7ef;padding-bottom:14px}
h2{font-size:17px;margin:28px 0 10px;padding-left:10px;border-left:4px solid #5b8def}
table{border-collapse:collapse;width:100%;font-size:13.5px;margin:8px 0 6px}th,td{border:1px solid #dfe3ea;padding:7px 10px;text-align:left;vertical-align:top}th{background:#f0f3f8;color:#4a5265;white-space:nowrap}
td i{color:#6b7385;font-size:12.5px;display:block}ul{margin:6px 0;padding-left:22px}li{margin:3px 0}
.callout{background:#fff6e5;border-left:4px solid #e8a33d;padding:10px 14px;border-radius:0 6px 6px 0;font-size:13.5px;margin-bottom:10px}
.arch{display:flex;align-items:center;gap:10px;margin:10px 0}.bx{flex:1;border:2px solid #5b8def;border-radius:10px;padding:14px;text-align:center;background:#f3f7ff}.bx small{color:#6b7385}.ar{color:#5b8def;font-weight:700;font-size:20px}
.wf{border:2px solid #9aa3b5;border-radius:8px;padding:12px;background:#fafbfd;font-size:13px;margin:10px 0}.wf-h{font-weight:800;border-bottom:1px dashed #b8c0cf;padding-bottom:8px;margin-bottom:8px;display:flex;justify-content:space-between}.wf-h span{font-weight:400;color:#5b8def;font-size:12px}
.wf-box{border:1px dashed #b8c0cf;border-radius:6px;padding:8px 10px;margin-top:6px;color:#4a5265}.wf-cap{color:#6b7385;font-size:12.5px}
.codewrap{position:relative;margin:8px 0}.code{background:#1E1E1E;color:#DCDCDC;font-family:"Cascadia Mono",Consolas,"Malgun Gothic",monospace;font-size:13px;line-height:1.65;padding:14px 16px;border-radius:8px;margin:0;white-space:pre}
.t-cm{color:#57A64A}.t-fn{color:#DCDCAA}.cp{position:absolute;right:8px;top:8px;background:#333;color:#ddd;border:1px solid #555;border-radius:5px;font-size:12px;padding:2px 9px;cursor:pointer}
.tb{position:fixed;top:0;left:0;right:0;background:#12161f;color:#e7eaf0;display:flex;gap:8px;align-items:center;padding:10px 20px;z-index:5;font-size:13px}.tb b{margin-right:auto}.tb a,.tb button{background:#1b2130;color:#e7eaf0;border:1px solid #2f3747;border-radius:6px;padding:5px 12px;cursor:pointer;font:inherit;font-size:13px;text-decoration:none}.tb .pr{background:#5b8def;border-color:#5b8def;font-weight:700}
h2,h3{scroll-margin-top:60px}h3{font-size:15.5px;margin:26px 0 8px;padding-bottom:5px;border-bottom:1px solid #dfe3ea}h4{font-size:13.5px;margin:14px 0 4px;color:#3a4256}ol{margin:6px 0;padding-left:24px}td{word-break:break-word}td.nw{white-space:nowrap}
.layout{display:flex;align-items:flex-start;gap:20px;max-width:1300px;margin:0 auto;padding:0 20px}.layout .paper{flex:1;min-width:0;margin-left:0;margin-right:0}
.toc{position:sticky;top:62px;flex:0 0 230px;box-sizing:border-box;margin-top:70px;max-height:calc(100vh - 82px);overflow-y:auto;background:#fff;border-radius:10px;box-shadow:0 2px 14px #0001;padding:16px 10px;font-size:13.5px;line-height:1.45}.toc b{display:block;padding:0 10px 8px}
.toc a{display:block;color:#4a5265;text-decoration:none;padding:6px 10px;border-left:3px solid transparent;border-radius:0 6px 6px 0}.toc a:hover{background:#f0f3f8}.toc a.on{color:#2f62c9;font-weight:700;border-left-color:#5b8def;background:#f3f7ff}.toc .sub{padding:4px 10px 4px 22px;font-size:12.5px}.toc.js .sub{display:none}.toc.js .sub.open{display:block}
@media screen and (max-width:900px){.layout{display:block;padding:0 10px}.toc{z-index:4;max-height:34vh;margin-bottom:12px}.layout .paper{margin-top:0;padding:24px 18px}h2,h3{scroll-margin-top:calc(34vh + 70px)!important}}
${designDoc.CSS}
@media print{body *{print-color-adjust:exact;-webkit-print-color-adjust:exact}tr{break-inside:avoid}h2,h3,h4{break-after:avoid}.tb,.cp,.toc{display:none}.layout{display:block;padding:0;max-width:none}.paper{box-shadow:none;margin:0;padding:0}body{background:#fff}}`;

function codeHtml(steps) {
  const plain = steps.map((c) => (c.title ? `# ${c.title}\n${c.command}` : c.command)).join("\n\n");
  const colored = steps
    .map((c) => {
      const [cmd, ...rest] = String(c.command).split(" ");
      return `${c.title ? `<span class="t-cm"># ${esc(c.title)}</span>\n` : ""}<span class="t-fn">${esc(cmd)}</span>${rest.length ? " " + esc(rest.join(" ")) : ""}`;
    })
    .join("\n\n");
  return `<div class="codewrap"><button class="cp" onclick="cpy(this)">복사</button><pre class="code">${colored}</pre><textarea class="raw" hidden>${esc(plain)}</textarea></div>`;
}

/** 왼쪽 목차: 지금 읽는 곳을 표시하고, 그 장의 작은 제목만 펼친다 (스크립트가 막힌 곳에서는 모두 펼쳐진 채로 보인다) */
const TOC_SCRIPT = `<script>(function(){var t=document.querySelector(".toc"),L=[].slice.call(t.querySelectorAll("a")),H=L.map(function(a){return document.getElementById(a.getAttribute("href").slice(1))}),last=-1;t.classList.add("js");
function f(){var k=0,m=parseFloat(getComputedStyle(H[0]).scrollMarginTop)+12;H.forEach(function(h,i){if(h.getBoundingClientRect().top<=m)k=i});if(innerHeight+scrollY>=document.documentElement.scrollHeight-2)k=H.length-1;if(k===last)return;last=k;var p=L[k].dataset.p||H[k].id;
L.forEach(function(a,i){a.classList.toggle("on",i===k);a.classList.toggle("open",a.dataset.p===p)});var r=L[k].getBoundingClientRect(),c=t.getBoundingClientRect();if(r.top<c.top+30)t.scrollTop-=c.top+30-r.top;else if(r.bottom>c.bottom-10)t.scrollTop+=r.bottom-c.bottom+10}
addEventListener("scroll",f,{passive:true});addEventListener("resize",f);f()})()</script>`;

/** @param {object} doc buildDoc 결과  @param {{toolbar?: {htmlUrl: string, mdUrl: string}}} [opts] 대시보드에서 볼 때만 저장 · 인쇄 막대를 붙인다 */
function toHTML(doc, opts = {}) {
  let body = "";
  let headNo = 0;
  let subNo = 0;
  let toc = "";
  for (const s of doc.sections) {
    if (s.h) {
      subNo = 0;
      body += `<h2 id="s${++headNo}">${esc(s.h)}</h2>`;
      toc += `<a href="#s${headNo}">${esc(s.h)}</a>`;
    }
    if (s.h3) {
      const id = `s${headNo}-${++subNo}`;
      body += `<h3 id="${id}">${esc(s.h3)}</h3>`;
      toc += `<a class="sub" data-p="s${headNo}" href="#${id}">${esc(s.h3)}</a>`;
    }
    if (s.h4) body += `<h4>${esc(s.h4)}</h4>`;
    if (s.steps) body += `<ol>${s.steps.map((x) => `<li>${esc(x)}</li>`).join("")}</ol>`;
    if (s.p) body += `<p>${esc(s.p)}</p>`;
    if (s.callout) body += `<div class="callout">${esc(s.callout)}</div>`;
    if (s.list) body += `<ul>${(s.list.length ? s.list : [s.empty || "없음"]).map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
    if (s.table) {
      const cell = (c) => (c && typeof c === "object" ? `${esc(c.text)}${c.sub ? `<i>${esc(c.sub)}</i>` : ""}` : esc(c));
      body += `<table><tr>${s.table.head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr>${s.table.rows
        .map((r) => `<tr>${r.map((c) => `<td${/^\S{1,14}$/.test(cellText(c)) ? ' class="nw"' : ""}>${cell(c)}</td>`).join("")}</tr>`)
        .join("")}</table>`;
    }
    if (s.html) body += s.html; // 이 모듈과 designDoc.js에서 값을 이스케이프해 만든 그림
    if (s.code) body += codeHtml(s.code);
  }
  const title = `${doc.title} — ${doc.project}`;
  const paper = `<div class="paper"><h1>${esc(title)}</h1><div class="meta">${esc(doc.meta)}</div>${body}</div>`;
  const tb = opts.toolbar
    ? `<!--tb--><div class="tb"><b>📄 ${esc(title)}</b><a href="${esc(opts.toolbar.htmlUrl)}">HTML 저장</a><a href="${esc(opts.toolbar.mdUrl)}">MD 저장</a><button class="pr" onclick="print()">인쇄 / PDF</button></div><!--/tb-->`
    : "";
  const script = `<script>function cpy(b){navigator.clipboard.writeText(b.parentNode.querySelector(".raw").value);b.textContent="복사됨";setTimeout(function(){b.textContent="복사"},1200)}</script>`;
  return `<!DOCTYPE html><html lang="ko"><head><meta charset="UTF-8"><title>${esc(title)}</title><style>${CSS}${opts.toolbar ? "" : ".paper{margin-top:30px}.toc{top:20px;max-height:calc(100vh - 40px);margin-top:30px}h2,h3{scroll-margin-top:16px}"}</style></head><body>${tb}${doc.toc ? `<div class="layout"><nav class="toc"><b>목차</b>${toc}</nav>${paper}</div>` : paper}${script}${doc.toc ? TOC_SCRIPT : ""}</body></html>`;
}

/** 저장할 파일 이름 (예: 기획서_v2) */
function fileBase(doc) {
  return doc.title.replace(/\s+/g, "_");
}

/**
 * 만들어진 문서를 모두 결과물 폴더의 docs\ai-pipeline\<시각>\ 에 Markdown으로 보관한다 (그림이 있는 문서는 HTML도 함께).
 * @returns {string|null} 보관한 폴더. 결과물 위치가 없거나 문서가 하나도 없으면 null
 */
function archive(reason = "") {
  const tech = read("tech_stack.json", {});
  if (!tech.output_path || !fs.existsSync(tech.output_path)) return null;
  if (!artifact("01-planning")) return null; // 기획도 안 했으면 보관할 것이 없다
  const docs = KINDS.map(buildDoc).filter(Boolean);
  const now = new Date();
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const dir = path.join(tech.output_path, "docs", "ai-pipeline", stamp);
  fs.mkdirSync(dir, { recursive: true });
  const files = [];
  const save = (name, content) => {
    fs.writeFileSync(path.join(dir, name), content, "utf-8");
    files.push(name);
  };
  for (const d of docs) {
    save(`${fileBase(d)}.md`, toMarkdown(d));
    if (d.sections.some((s) => s.html)) save(`${fileBase(d)}.html`, toHTML(d)); // 그림(화면 시안)은 Markdown에 담을 수 없다
  }
  fs.writeFileSync(path.join(dir, "README.md"), `# AI 파이프라인 기록\n\n보관 이유: ${reason || "-"}\n보관 시각: ${fmtTime(new Date().toISOString())}\n\n${files.map((x) => `- ${x}`).join("\n")}\n`, "utf-8");
  return dir;
}

module.exports = { buildDoc, toHTML, toMarkdown, fileBase, archive, KINDS, REPORT_NAME };
