/** 프로젝트 탭 공용: 서버 응답 형식, 진행 단계 판단, 화면 문구 */

export type Stage = { id: string; order: number; name: string; role: string; required: boolean; humanCheckpoint: string | null; dependsOn: string[] };
export type Config = {
  stages: Stage[];
  presets: Record<string, { label: string; description: string; enabledStages: string[] }>;
  dependencyWarnings: { if: { stage: string; on: boolean }; andMissing: string; message: string }[];
  approvalLevels: Record<string, string[]>;
  autoSkip: { skippableStages: string[] };
  models: Record<string, string>;
};
export type Event = { id: string; at: string; kind: string; stage?: string; text: string; detail?: string };
export type Project = {
  status: any;
  engine: { running: boolean; hasProgress: boolean; progressDryRun: boolean | null };
  events: Event[];
  uploads: { name: string; state: "used" | "new" | "changed" | "ignored"; problem: string }[];
  selection: any;
  tech: any;
  approval: any;
  decision: any;
  docChange: any;
  docs: { plan: boolean; design: boolean; report: string | null; usage: boolean; versions: Record<string, { n: number; changes: string[] }> };
  usage: any;
  issueCount: number;
  pendingIssues: number;
};

export type Phase = "setup" | "running" | "approval" | "decision" | "docchange" | "limit" | "stopped" | "error" | "done";

/** 지금 화면이 보여 줄 상황 */
export function phaseOf(p: Project | null): Phase {
  if (!p) return "setup";
  const s = p.status || {};
  if (s.status === "done") return "done";
  if (s.pending_doc_change) return "docchange";
  if (s.pending_decision) return "decision";
  if (s.pending_approval && p.approval) return "approval";
  if (s.status === "waiting_for_reset") return "limit";
  if (s.status === "error" && !p.engine.running) return "error";
  if (p.engine.running) return "running";
  if (p.engine.hasProgress) return "stopped";
  return "setup";
}

export const PHASE_PILL: Record<Phase, [string, string]> = {
  setup: ["idle", "시작 전"],
  running: ["run", "실행 중"],
  approval: ["wait", "승인 대기"],
  decision: ["err", "결정 필요"],
  docchange: ["wait", "확인 필요 · 문서 변경"],
  limit: ["idle", "한도 대기"],
  stopped: ["idle", "중지됨"],
  error: ["err", "오류로 멈춤"],
  done: ["done", "완료"],
};

/** 진행 단계 목록의 상태 */
export function stageState(p: Project, id: string): { cls: string; tag: string } {
  const s = p.status || {};
  const selected: string[] = p.selection?.enabled_stages || [];
  if ((s.completed_stages || []).includes(id)) return { cls: "done", tag: "" };
  if (s.pending_approval?.stage === id) return { cls: "wait", tag: "승인 대기" };
  if (s.pending_decision?.stage === id) return { cls: "err", tag: "결정 필요" };
  if ((s.auto_skipped || []).some((x: any) => x.stage === id)) return { cls: "skip", tag: "건너뜀" };
  if (selected.length && !selected.includes(id)) return { cls: "skip", tag: "꺼 둠" };
  if (s.current_stage === id && p.engine.running && s.status === "running") {
    return { cls: "run", tag: s.fixing ? "고치는 중" : s.rework_count ? `수정 ${s.rework_count}회` : "진행 중" };
  }
  return { cls: "", tag: "" };
}

export const fmtTime = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false }) : "");

/** 진행 기록 색 */
export const EVENT_COLOR: Record<string, string> = {
  start: "flow", resume: "flow", stage_start: "flow", stage_done: "ok", approved: "ok", done: "ok",
  wait_approval: "hum", feedback: "hum", decision_wait: "hum", decided: "hum", doc_detected: "hum", doc_choice: "hum", skip: "hum", approval_skipped: "hum",
  auto_fix: "pm", auto_retry: "pm", assumed: "pm", limit: "risk", error: "risk",
};

/** CTO 자동 알림으로 바꿀 기록과 문구 (AI를 부르지 않는다) */
export function ctoMessage(e: Event): { text: string; warn?: boolean } | null {
  switch (e.kind) {
    case "start":
      return { text: `시작했습니다 (${e.detail}). 확인이 필요한 일이 생기면 여기서 먼저 여쭤보겠습니다. 지금은 하실 일이 없습니다.` };
    case "resume":
      return { text: "멈춘 곳부터 이어서 진행합니다." };
    case "wait_approval":
      return { text: `${e.text.replace(" 완료 → 승인 대기", "")} 단계가 끝났습니다. 가운데 카드에서 결과를 확인하고 승인해 주세요.` };
    case "approval_skipped":
      return { text: `${e.text} — 문서는 왼쪽 "만들어진 문서"에서 볼 수 있습니다.` };
    case "feedback":
      return { text: `의견을 전달해 ${e.text.split(" — ")[0]} 단계를 다시 만듭니다.` };
    case "auto_fix":
    case "auto_retry":
      return { text: `${e.text}. 하실 일은 없습니다 — 3번 연속 실패하면 여쭤봅니다.` };
    case "decision_wait":
      return { text: `${e.text}. AI가 스스로 해결하지 못했습니다. 가운데 카드에서 어떻게 할지 골라 주세요.`, warn: true };
    case "doc_detected":
      return { text: `${e.text.replace(" → 반영 여부 확인 대기", "")}. 반영할지 가운데 카드에서 정해 주세요.` };
    case "skip":
      return { text: `${e.text}: ${e.detail}` };
    case "limit":
      return { text: `${e.text}. ${e.detail || ""}`, warn: true };
    case "done":
      return { text: `파이프라인이 끝났습니다. ${e.detail || ""}` };
    case "error":
      return { text: `엔진이 멈췄습니다: ${e.detail}`, warn: true };
    default:
      return null;
  }
}

export async function postJSON(url: string, body: unknown) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return res.json().catch(() => ({ ok: false, error: "응답을 읽지 못했습니다." }));
}

export function openDoc(kind: string) {
  window.open(`/api/doc/${kind}`, "_blank");
}
