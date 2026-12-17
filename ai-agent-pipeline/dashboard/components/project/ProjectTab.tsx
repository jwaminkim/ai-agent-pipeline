"use client";
import { useEffect, useRef, useState } from "react";
import SetupPanel from "./SetupPanel";
import { Config, Project, Phase, phaseOf, PHASE_PILL, stageState, fmtTime, EVENT_COLOR, ctoMessage, postJSON, openDoc } from "./shared";

/**
 * 프로젝트 탭 — 시작 설정 · 진행 현황 · 승인 · 결정 · 문서 변경 · CTO 대화를 한 화면에서.
 * 위: 상태 막대(모드 · 실행 AI · 사용량 · 중지 · 초기화) / 왼쪽: 진행 단계 · 요구사항 문서 · 만들어진 문서
 * 가운데: 지금 할 일(설정 또는 카드) + 진행 기록 / 오른쪽: CTO (자동 알림은 AI를 부르지 않음, 직접 질문만 AI)
 */

const NOTIFY_TEXT: Partial<Record<Phase, string>> = {
  approval: "승인이 필요합니다",
  decision: "결정이 필요합니다",
  docchange: "문서가 바뀌었습니다 — 반영 여부를 정해 주세요",
  done: "파이프라인이 끝났습니다",
  error: "엔진이 오류로 멈췄습니다",
};

export default function ProjectTab({ onPending }: { onPending?: (n: number) => void }) {
  const [config, setConfig] = useState<Config | null>(null);
  const [p, setP] = useState<Project | null>(null);
  const [aiName, setAiName] = useState("Claude Code");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function load() {
    try {
      const d = await fetch("/api/project", { cache: "no-store" }).then((r) => r.json());
      setP(d);
    } catch {
      /* 다음 주기에 다시 */
    }
  }
  useEffect(() => {
    fetch("/api/config", { cache: "no-store" }).then((r) => r.json()).then((d) => setConfig(d.config));
    fetch("/api/ai", { cache: "no-store" }).then((r) => r.json()).then((d) => setAiName(d.providers?.[d.selected]?.name || "Claude Code"));
    load();
    const id = setInterval(load, 3000);
    return () => clearInterval(id);
  }, []);

  const phase = phaseOf(p);

  // 사람이 필요한 상황이 새로 생기면 PC 알림 (④의 "알림 받기"가 켜져 있을 때)
  const lastKey = useRef<string | null>(null);
  useEffect(() => {
    if (!p) return;
    const key = `${phase}:${p.status?.pending_approval?.version || ""}:${p.status?.pending_decision?.issue_id || ""}:${p.status?.pending_doc_change?.id || ""}`;
    const first = lastKey.current === null;
    if (key === lastKey.current) return;
    lastKey.current = key;
    onPending?.(["approval", "decision", "docchange"].includes(phase) ? 1 : 0);
    if (first || !NOTIFY_TEXT[phase]) return;
    if (localStorage.getItem("aip.notify") === "0" || !("Notification" in window) || Notification.permission !== "granted") return;
    const n = new Notification("AI 개발 파이프라인", { body: NOTIFY_TEXT[phase] });
    n.onclick = () => window.focus();
  }, [p, phase]);

  async function stopEngine() {
    setBusy(true);
    await fetch("/api/engine/stop", { method: "POST" });
    setBusy(false);
    setMsg("⏸ 일시 정지했습니다. 진행 기록은 남아 있어 \"이어서 시작\"하면 멈춘 단계부터 진행합니다. (처음부터 하려면 \"초기화\")");
    load();
  }
  async function resetAll() {
    const ok = window.confirm(
      "엔진을 멈추고 지금까지의 진행 기록(단계별 산출물, 승인, 이슈, 진행 기록, 사용량 기록)을 지워 처음 상태로 되돌립니다.\n" +
        "지우기 전에 만들어진 문서는 결과물 폴더의 docs\\ai-pipeline\\ 에 보관합니다.\n" +
        "올린 문서, 기술 스택, 에이전트 선택, 실행 AI는 그대로 남고, 프로젝트 폴더의 코드는 지우지 않습니다. 계속할까요?"
    );
    if (!ok) return;
    setBusy(true);
    await fetch("/api/engine/stop", { method: "POST" });
    const d = await fetch("/api/engine/reset", { method: "POST" }).then((r) => r.json());
    setBusy(false);
    setMsg(d.ok ? `↺ 초기화했습니다.${d.archived ? ` 이전 문서는 ${d.archived} 에 보관했습니다.` : ""} 설정을 확인한 뒤 시작을 눌러주세요.` : `⚠ ${d.error || "초기화에 실패했습니다."}`);
    load();
  }

  if (!config || !p) return <p className="sub">불러오는 중...</p>;
  const [pillCls, pillText] = PHASE_PILL[phase];
  const started = phase !== "setup";

  return (
    <div>
      {/* 상태 막대 */}
      <div className="statusbar">
        <span className={`pill ${pillCls}`}>{pillText}</span>
        {started && <span className="sb-item">모드 <b>{p.engine.progressDryRun ? "데모" : "실제"}</b></span>}
        <span className="sb-item">실행 AI <b>{aiName}</b></span>
        <UsageMini usage={p.usage} />
        <span style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
          {p.engine.running && (
            <button className="btn sm" onClick={stopEngine} disabled={busy}
              title={"지금 하던 일을 멈춥니다. 진행 기록(끝난 단계·문서·승인)은 그대로 남아 \"이어서 시작\"하면 멈춘 단계부터 다시 합니다.\n설정을 바꾸거나, 사용량을 아끼거나, 잠시 쉬고 싶을 때 씁니다."}>
              일시 정지 (나중에 이어서)
            </button>
          )}
          {(p.engine.running || p.engine.hasProgress) && <button className="btn sm" onClick={resetAll} disabled={busy}>초기화 (처음부터 다시)</button>}
        </span>
      </div>
      {msg && <div className="sb-msg" onClick={() => setMsg(null)}>{msg}</div>}

      <div className="proj-grid">
        <LeftPanel config={config} p={p} reload={load} aiName={aiName} />

        <div className="proj-center">
          {phase === "setup" && <SetupPanel config={config} hasProgress={false} progressDryRun={null} onStarted={load} />}
          {phase === "stopped" && (
            <>
              <div className="card"><h3>⏸ 일시 정지됨</h3><p>진행 기록이 남아 있습니다. 설정을 확인한 뒤 아래 "이어서 시작"을 누르면 멈춘 곳부터 진행합니다.</p></div>
              <SetupPanel config={config} hasProgress progressDryRun={p.engine.progressDryRun} onStarted={load} />
            </>
          )}
          {phase === "running" && <RunningCard p={p} config={config} />}
          {phase === "approval" && <ApprovalCard p={p} reload={load} onStop={stopEngine} />}
          {phase === "decision" && <DecisionCard p={p} reload={load} onStop={stopEngine} />}
          {phase === "docchange" && <DocChangeCard p={p} reload={load} />}
          {phase === "limit" && (
            <div className="card hl-risk">
              <h3>⏳ 사용 한도 도달</h3>
              <p>{p.status.limit_type === "weekly" ? "주간 사용 한도에 도달해 엔진을 멈췄습니다. 한도가 풀린 뒤 \"이어서 시작\"을 누르세요." : "5시간 사용 한도에 도달했습니다. 한도가 풀리면 자동으로 이어서 진행합니다."}</p>
              {p.status.estimated_reset_at && <p className="sub">예상 재개: {new Date(p.status.estimated_reset_at).toLocaleString("ko-KR", { hour12: false })}</p>}
            </div>
          )}
          {phase === "error" && (
            <>
              <div className="card hl-risk"><h3>⚠ 오류로 멈춤</h3><p style={{ whiteSpace: "pre-wrap" }}>{p.status.error}</p><p className="sub">원인을 고친 뒤 아래에서 "이어서 시작"을 누르세요.</p></div>
              <SetupPanel config={config} hasProgress={p.engine.hasProgress} progressDryRun={p.engine.progressDryRun} onStarted={load} />
            </>
          )}
          {phase === "done" && <DoneCard p={p} />}

          {started && <Timeline p={p} />}
        </div>

        <CtoPanel p={p} />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ 사용량 (상태 막대)
function UsageMini({ usage }: { usage: any }) {
  const [u, setU] = useState(usage);
  const [checking, setChecking] = useState(false);
  useEffect(() => setU(usage), [usage]);
  const fmt = (n?: number) => (n == null ? "-" : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));
  const pct = u?.plan_pct;
  const show = (label: string, p: number | null | undefined, b: any) => (
    <span className="sb-item" title="입력 / 출력 토큰 (이 PC의 Claude Code 로컬 기록 기준)">
      {label} <b className={p != null && p >= 85 ? "risk" : p != null && p >= 60 ? "warn" : ""}>{p != null ? `${p}%` : b ? `${fmt(b.input_tokens)} / ${fmt(b.output_tokens)}` : "확인 전"}</b>
    </span>
  );
  async function check() {
    setChecking(true);
    try {
      setU(await fetch("/api/usage/check", { method: "POST" }).then((r) => r.json()));
    } finally {
      setChecking(false);
    }
  }
  return (
    <>
      {show("5시간", pct?.five_hour_pct, u?.last_5h)}
      {show("주간", pct?.seven_day_pct, u?.last_7d)}
      <button className="btn sm ghost" onClick={check} disabled={checking}>{checking ? "확인 중" : "사용량 확인"}</button>
      <button className="btn sm ghost" onClick={() => openDoc("usage")}>단계별 사용량</button>
    </>
  );
}

// ------------------------------------------------------------------ 왼쪽
/** 시작할 때 고른 설정 — 진행 중에도 늘 보이게 (설정 화면은 시작하면 사라지므로) */
const CHECKPOINT_NAME: Record<string, string> = { requirements: "기획", design: "설계", delivery: "납품" };
function MySettings({ config, p, aiName }: { config: Config; p: Project; aiName: string }) {
  const t = p.tech || {};
  const s = p.selection || {};
  const existing = t.project_mode === "existing";
  const level = String(s.approval_level || 3);
  const presetName = s.preset === "custom" ? "커스텀" : config.presets[s.preset]?.label || "—";
  const stages: string[] = s.enabled_stages || [];
  const rows: [string, string | undefined][] = [
    ["실행 AI", aiName],
    ["모드", p.engine.progressDryRun == null ? undefined : p.engine.progressDryRun ? "데모 (토큰 안 씀)" : "실제"],
    ["작업 종류", existing ? "기존 프로젝트 수정" : "새 프로젝트"],
    [existing ? "프로젝트 경로" : "만들 위치", t.output_path],
    ["언어", t.language],
    ["프레임워크", t.framework],
    ["프로젝트 유형", t.project_type],
    ["UI 프레임워크", t.ui_framework],
    ["ORM / DB", t.orm],
    ["참고 경로", (t.reference_paths || []).join("\n")],
    ["추가 제약사항", t.notes],
    ["에이전트", `${presetName} · ${stages.length}개 단계${s.auto_skip !== false ? " · 할 일 없는 단계 자동 건너뜀" : ""}`],
    ["승인 횟수", `${level}번 (${(config.approvalLevels[level] || []).map((c) => CHECKPOINT_NAME[c] || c).join(" · ")})`],
  ];
  return (
    <div className="card">
      <h4>내 설정</h4>
      <dl className="my-set">
        {rows.filter(([, v]) => v && v.trim()).map(([k, v]) => (
          <div key={k}><dt>{k}</dt><dd title={v}>{v}</dd></div>
        ))}
      </dl>
      <p className="sub" style={{ margin: "6px 0 0", fontSize: 11.5 }}>바꾸려면 "일시 정지" 후 설정 화면에서 고치고 "이어서 시작"을 누르세요.</p>
    </div>
  );
}

function LeftPanel({ config, p, reload, aiName }: { config: Config; p: Project; reload: () => void; aiName: string }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setUploading(true);
    const fd = new FormData();
    Array.from(files).forEach((f) => fd.append("files", f));
    await fetch("/api/upload", { method: "POST", body: fd });
    setUploading(false);
    if (fileRef.current) fileRef.current.value = "";
    reload();
  }
  const UP: Record<string, [string, string]> = { used: ["ok", "반영됨"], new: ["hum", "새 파일"], changed: ["hum", "바뀜"], ignored: ["skip", "반영 안 함"] };
  const started = Boolean(p.status?.planned_files);
  const v = p.docs.versions;
  const docs: [string, string, boolean | string | null, number | undefined][] = [
    ["plan", "기획서", p.docs.plan, v["01-planning"]?.n],
    ["design", "설계서", p.docs.design, v["03-design"]?.n],
    ["report", p.docs.report || "보고서", p.docs.report, undefined],
    ["usage", "사용량 보고서", p.docs.usage, undefined],
    ["issues", "이슈 기록", p.issueCount > 0, undefined],
  ];
  return (
    <div className="proj-left">
      {(p.engine.running || p.engine.hasProgress) && <MySettings config={config} p={p} aiName={aiName} />}
      <div className="card">
        <h4>진행 단계</h4>
        {config.stages.map((s) => {
          const st = stageState(p, s.id);
          return (
            <div key={s.id} className={`stage-row ${st.cls}`}>
              <span className="dot" />
              <span className="nm">{s.name}</span>
              {st.tag && <span className="st-tag">{st.tag}</span>}
            </div>
          );
        })}
      </div>
      <div className="card">
        <h4>요구사항 문서</h4>
        {p.uploads.map((f) => (
          <div key={f.name}>
            <div className="up-row">
              <span className="fn" title={f.name}>📄 {f.name}</span>
              {started && <span className={`tag ${UP[f.state][0]}`}>{UP[f.state][1]}</span>}
            </div>
            {f.problem && <div className="up-problem">⚠ {f.problem}</div>}
          </div>
        ))}
        {!p.uploads.length && <p className="sub" style={{ margin: 0 }}>없음</p>}
        <input ref={fileRef} type="file" multiple style={{ display: "none" }} onChange={(e) => upload(e.target.files)} />
        <button className="btn sm" style={{ marginTop: 8, width: "100%" }} onClick={() => fileRef.current?.click()} disabled={uploading}>{uploading ? "올리는 중..." : "+ 문서 추가"}</button>
        {started && <p className="sub" style={{ margin: "6px 0 0", fontSize: 11.5 }}>진행 중에 올려도 됩니다. 지금 단계가 끝나면 반영할지 물어봅니다.</p>}
      </div>
      <div className="card">
        <h4>만들어진 문서</h4>
        {docs.map(([kind, name, ok, n]) => (
          <button key={kind} className="doc-btn" disabled={!ok} onClick={() => openDoc(kind)}>
            {name}{n && n > 1 ? ` v${n}` : ""} <span>{ok ? "새 탭 ↗" : "아직 없음"}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ 가운데 카드
function RunningCard({ p, config }: { p: Project; config: Config }) {
  const s = p.status;
  const stage = config.stages.find((x) => x.id === s.current_stage);
  return (
    <div className="card hl-flow">
      <h3><span className="live-dot" /> {stage ? `${stage.name} 진행 중` : "준비 중"}</h3>
      <p>{stage?.role || "엔진이 다음 단계를 준비하고 있습니다."}</p>
      {s.fixing && <p className="sub">검증에서 문제가 나와 개발 에이전트가 고치는 중입니다.</p>}
      {s.rework_count > 0 && <p className="sub">자동 재시도 {s.rework_count}회 — 3번 연속 실패하면 여쭤봅니다.</p>}
      <p className="sub" style={{ marginBottom: 0 }}>지금은 하실 일이 없습니다. 확인이 필요하면 이 자리에 카드가 나타나고 알림을 보냅니다.</p>
    </div>
  );
}

function ApprovalCard({ p, reload, onStop }: { p: Project; reload: () => void; onStop: () => void }) {
  const a = p.approval;
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [text, setText] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  useEffect(() => { setAnswers({}); setText(""); setErr(null); }, [a.version]);
  const docKind = { "01-planning": "plan", "03-design": "design", "12-delivery": "report" }[a.stage as string] || "plan";
  const docName = { plan: "기획서", design: "설계서", report: a.reportName || "보고서" }[docKind];

  async function send(action: "approve" | "feedback") {
    setSending(true);
    setErr(null);
    const list = (a.questions || []).map((q: any, i: number) => ({ question: q.question, answer: answers[i] || "" }));
    const res = await postJSON("/api/approve", { checkpoint: a.checkpoint, version: a.version, action, text, answers: list });
    setSending(false);
    if (!res.ok) setErr(res.error);
    reload();
  }
  return (
    <div className="card hl-human">
      <h3>✋ {docName} 확인 · 승인 {a.docVersion > 1 && <span className="tag hum">v{a.docVersion}</span>}</h3>
      <div className="facts">
        {(a.facts || []).map(([k, v]: [string, string]) => <div key={k}><span>{k}</span><b>{v}</b></div>)}
      </div>
      {a.summary && <p>{a.summary}</p>}
      {a.changes?.length > 0 && (
        <div className="changes"><b>지난 버전에서 바뀐 점</b><ul>{a.changes.map((c: string) => <li key={c}>{c}</li>)}</ul></div>
      )}
      {a.plan && (
        <div className="changes">
          <b>실행할 단계</b>
          <ul>{a.plan.map((x: any) => <li key={x.stage}>{x.skip ? "건너뜀" : "실행"} · {x.stage} — {x.reason}{x.note ? ` (${x.note})` : ""}</li>)}</ul>
        </div>
      )}
      <button className="btn primary" onClick={() => openDoc(docKind)}>{docName} 열기 (새 탭) ↗</button>

      {a.questions?.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <b style={{ fontSize: 13.5 }}>AI의 질문 — 답하면 다음 단계에 전달됩니다 (비우면 AI가 가정한 대로 진행)</b>
          {a.questions.map((q: any, i: number) => (
            <div key={i} className="q-row">
              <div>{q.question}</div>
              {q.assumption && <div className="sub" style={{ margin: "2px 0 4px" }}>AI의 가정: {q.assumption}</div>}
              <input className="tech-input" style={{ width: "100%" }} placeholder="답 (선택)" value={answers[i] || ""} onChange={(e) => setAnswers({ ...answers, [i]: e.target.value })} />
            </div>
          ))}
        </div>
      )}
      <div style={{ marginTop: 14 }}>
        <div className="field-label">고칠 점 · 의견 (다시 만들 때 필수, 승인할 때는 선택 — 다음 단계에 전달)</div>
        <textarea className="tech-input" rows={3} style={{ width: "100%" }} value={text} onChange={(e) => setText(e.target.value)} placeholder="예: 비밀번호 재설정은 메일 링크 방식으로" />
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
        <button className="btn primary" onClick={() => send("approve")} disabled={sending}>승인하고 다음 단계로</button>
        <button className="btn" onClick={() => send("feedback")} disabled={sending}>의견 반영해서 다시 만들기</button>
        <button className="btn" onClick={onStop} disabled={sending}>멈추기</button>
      </div>
      {err && <div className="warn-line">⚠ {err}</div>}
    </div>
  );
}

function DecisionCard({ p, reload, onStop }: { p: Project; reload: () => void; onStop: () => void }) {
  const issue = p.decision;
  const [choice, setChoice] = useState<"retry" | "proceed" | "back_to_design" | "stop">("retry");
  const [text, setText] = useState("");
  const [err, setErr] = useState<string | null>(null);
  if (!issue) return <div className="card"><p>결정할 이슈를 불러오는 중...</p></div>;
  const opts: [typeof choice, string, string, boolean][] = [
    ["retry", "A. 지시를 주고 다시 시도", "아래 지시를 에이전트에게 전달해 다시 실행합니다.", true],
    ["proceed", "B. 이대로 다음 단계로", "실패를 감수하고 넘어갑니다 (보고서의 알려진 한계에 남음).", Boolean(issue.can_proceed)],
    ["back_to_design", "C. 설계로 돌아가기", "설계부터 다시 만들고, 이미 만든 코드는 바뀐 설계에 맞게 고칩니다.", true],
    ["stop", "D. 멈추기", "엔진을 멈춥니다. 나중에 이어서 결정할 수 있습니다.", true],
  ];
  async function submit() {
    if (choice === "stop") return onStop();
    if (!text.trim()) return setErr("지시 · 이유를 적어주세요. 에이전트에게 그대로 전달됩니다.");
    const res = await postJSON("/api/issues", { issueId: issue.id, decisionText: text, action: choice });
    if (!res.ok) setErr(res.error || "저장하지 못했습니다.");
    else reload();
  }
  return (
    <div className="card hl-risk">
      <h3>❗ 결정이 필요합니다</h3>
      <p><b>{issue.title}</b></p>
      <p style={{ whiteSpace: "pre-wrap" }}>{issue.description}</p>
      {opts.map(([k, t, d, ok]) => (
        <div key={k} className={`preset-row ${choice === k ? "active" : ""} ${ok ? "" : "disabled"}`} onClick={() => ok && setChoice(k)}>
          <div className="radio" />
          <div><div style={{ fontWeight: 700, fontSize: 14 }}>{t}</div><div style={{ fontSize: 12.5, color: "var(--muted)" }}>{ok ? d : "보안 문제 · 질문은 그냥 넘어갈 수 없습니다."}</div></div>
        </div>
      ))}
      {choice !== "stop" && (
        <textarea className="tech-input" rows={3} style={{ width: "100%", marginTop: 8 }} value={text} onChange={(e) => setText(e.target.value)}
          placeholder={choice === "back_to_design" ? "설계에서 다시 정할 내용 (예: 연체 규칙을 하루 단위로)" : "에이전트에게 전달할 지시 · 결정 이유"} />
      )}
      <button className="btn primary" style={{ marginTop: 8 }} onClick={submit}>결정</button>
      {err && <div className="warn-line">⚠ {err}</div>}
    </div>
  );
}

function DocChangeCard({ p, reload }: { p: Project; reload: () => void }) {
  const d = p.docChange;
  const [err, setErr] = useState<string | null>(null);
  async function choose(choice: string) {
    const res = await postJSON("/api/docchange", { id: d.id, choice });
    if (!res.ok) setErr(res.error);
    reload();
  }
  return (
    <div className="card hl-human">
      <h3>📄 요구사항 문서가 바뀌었습니다</h3>
      <ul>{d.files.map((f: any) => <li key={f.name}>{f.name} — {f.kind}</li>)}</ul>
      <p className="sub">"지금 반영"을 고르면 기획부터 다시 실행하되 바뀐 점만 반영하고, 이미 만든 결과물은 새로 만들지 않고 필요한 곳만 고칩니다. 기획서 · 설계서의 새 버전에 바뀐 점이 표시됩니다.</p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button className="btn primary" onClick={() => choose("now")}>지금 반영</button>
        <button className="btn" onClick={() => choose("later")}>나중에 (다음 승인 때 다시 묻기)</button>
        <button className="btn" onClick={() => choose("ignore")}>반영 안 함</button>
      </div>
      {err && <div className="warn-line">⚠ {err}</div>}
    </div>
  );
}

function DoneCard({ p }: { p: Project }) {
  const last = [...p.events].reverse().find((e) => e.kind === "done");
  return (
    <div className="card hl-ok">
      <h3>🎉 완료</h3>
      <p>모든 단계가 끝났습니다. {p.docs.report} 에 실행 방법과 결과가 정리되어 있습니다.</p>
      {last?.detail && <p className="sub">{last.detail}</p>}
      <button className="btn primary" onClick={() => openDoc("report")}>{p.docs.report || "보고서"} 열기 ↗</button>
    </div>
  );
}

// ------------------------------------------------------------------ 진행 기록
function Timeline({ p }: { p: Project }) {
  const [all, setAll] = useState(false);
  const list = [...p.events].reverse();
  const shown = all ? list : list.slice(0, 12);
  return (
    <div className="card">
      <h4>진행 기록</h4>
      {shown.map((e) => (
        <div key={e.id} className="tl-row">
          <span className="tm">{fmtTime(e.at)}</span>
          <span className={`tl-dot ${EVENT_COLOR[e.kind] || ""}`} />
          <span>{e.text}{e.detail && <span className="tl-detail"> — {e.detail}</span>}</span>
        </div>
      ))}
      {list.length > 12 && <button className="btn sm ghost" onClick={() => setAll(!all)}>{all ? "접기" : `전체 ${list.length}건 보기`}</button>}
    </div>
  );
}

// ------------------------------------------------------------------ CTO
type Msg = { role: "human" | "cto"; text: string; warn?: boolean; at?: string };
function CtoPanel({ p }: { p: Project }) {
  const [chat, setChat] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  // 자동 알림: 진행 기록을 정해진 문구로 바꾼 것 (토큰 0)
  const auto: Msg[] = p.events.flatMap((e) => {
    const m = ctoMessage(e);
    return m ? [{ role: "cto" as const, text: m.text, warn: m.warn, at: e.at }] : [];
  });
  const merged = [...auto, ...chat].sort((a, b) => (a.at || "").localeCompare(b.at || ""));
  useEffect(() => { logRef.current?.scrollTo(0, logRef.current.scrollHeight); }, [merged.length]);

  async function send() {
    const q = input.trim();
    if (!q) return;
    setChat((c) => [...c, { role: "human", text: q, at: new Date().toISOString() }]);
    setInput("");
    setLoading(true);
    try {
      const d = await postJSON("/api/cto", { message: q });
      setChat((c) => [...c, { role: "cto", text: d.reply || d.error || "답을 받지 못했습니다.", at: new Date().toISOString() }]);
    } finally {
      setLoading(false);
    }
  }
  return (
    <div className="proj-right card">
      <h4>CTO</h4>
      <div className="cto-log" ref={logRef}>
        {merged.length === 0 && <div className="cto-msg cto">안녕하세요, CTO 에이전트입니다. 시작하면 진행 상황과 확인이 필요한 일을 여기서 알려 드립니다.</div>}
        {merged.map((m, i) => (
          <div key={i} className={`cto-msg ${m.role} ${m.warn ? "warn" : ""}`} style={{ whiteSpace: "pre-wrap" }}>
            {m.text}
            {m.at && <span className="cto-tm">{fmtTime(m.at)}</span>}
          </div>
        ))}
        {loading && <div className="cto-msg cto">...</div>}
      </div>
      <div className="cto-input-row">
        <input value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && send()} placeholder="질문하기 (AI가 답함 · 토큰 사용)" />
        <button className="btn" onClick={send} disabled={loading}>보내기</button>
      </div>
      <p className="sub" style={{ margin: "6px 0 0", fontSize: 11.5 }}>자동 알림은 정해진 문구라 토큰을 쓰지 않습니다. 직접 질문만 AI가 답합니다.</p>
    </div>
  );
}
