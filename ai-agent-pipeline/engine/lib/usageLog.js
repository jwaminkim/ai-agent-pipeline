/**
 * AI 호출마다의 사용량 기록 (사용량 보고서의 원본)
 *
 * claude CLI의 JSON 출력 봉투에 들어 있는 사용량 · 시간 · 환산 비용을 호출 한 번에 한 줄씩 남긴다.
 * 실패 · 시간 초과 · 일시 정지로 끊긴 호출도 남긴다 — 빠지면 합계가 실제보다 적어 보인다.
 * 로컬 세션 로그(usageMonitor)는 "최근 5시간/7일 전체"이고, 이 기록은 "이 파이프라인이 쓴 만큼"이다.
 * 데모 모드는 AI를 부르지 않으므로 토큰 0으로 남긴다(dry_run: true).
 *
 * 엔진과 대시보드(CTO 대화 · 기술 스택 추천)가 동시에 쓰면 한쪽 기록이 사라질 수 있어 파일을 나눈다.
 */
const fs = require("fs");
const path = require("path");
const { readJSON, writeJSONAtomic, updateJSONAtomic } = require("./atomicFile");

const STATE_DIR = path.join(__dirname, "..", "..", "state");
const USAGE_LOG_FILE = path.join(STATE_DIR, "usage_log.json"); // 엔진
const DASHBOARD_LOG_FILE = path.join(STATE_DIR, "usage_log_dashboard.json"); // 대시보드
const RUNNING_FILE = path.join(STATE_DIR, "usage_running.json"); // 지금 진행 중인 엔진의 호출

const callsOf = (file) => readJSON(file, { calls: [] })?.calls || [];

/** 엔진과 대시보드의 호출을 시간순으로 합친다. 대시보드 호출에는 from_dashboard가 붙는다 */
function loadUsageLog() {
  const calls = [...callsOf(USAGE_LOG_FILE), ...callsOf(DASHBOARD_LOG_FILE).map((c) => ({ ...c, from_dashboard: true }))];
  return { calls: calls.sort((a, b) => String(a.at).localeCompare(String(b.at))) };
}

/** cd "경로" && npm test -- --x → cd … && npm test : 무엇 때문에 거부됐는지 알 수 있을 만큼만 */
function commandOutline(command) {
  const first = command.trim().split("\n")[0].replace(/"[^"]*"?|'[^']*'?/g, "…");
  return first.split(/\s*(&&|\|\||[;|])\s*/).slice(0, 7)
    .map((part, i) => (i % 2 ? part : part.split(/\s+/).slice(0, 2).filter((w) => !w.includes("=")).join(" ")))
    .filter(Boolean).join(" ");
}

/** 거부된 도구 호출 — 명령 전체에는 비밀값이 섞일 수 있어 묶인 명령마다 앞 두 단어나, 파일 경로만 남긴다 */
function describeDenial(d) {
  const input = d?.tool_input || {};
  const what = input.command ? commandOutline(String(input.command)) : input.file_path || input.path || "";
  return [d?.tool_name || "도구", what].filter(Boolean).join(": ");
}

/** 봉투(envelope)에서 필요한 값만 꺼낸다. 사용량이 없으면 0으로 두고 tokens_unknown으로 표시한다 */
function fromEnvelope(envelope) {
  const u = envelope?.usage || {};
  const models = Object.keys(envelope?.modelUsage || {});
  return {
    input_tokens: Number(u.input_tokens) || 0,
    output_tokens: Number(u.output_tokens) || 0,
    cache_read_tokens: Number(u.cache_read_input_tokens) || 0,
    cache_write_tokens: Number(u.cache_creation_input_tokens) || 0,
    tokens_unknown: !envelope?.usage,
    cost_usd: typeof envelope?.total_cost_usd === "number" ? envelope.total_cost_usd : null,
    num_turns: Number(envelope?.num_turns) || 0,
    models_used: models,
    denials: (envelope?.permission_denials || []).map(describeDenial),
  };
}

/** @param {{agent: string, stage?: string, model?: string, dry_run?: boolean, status?: string, ...}} call */
function addUsage(call, file = USAGE_LOG_FILE) {
  const entry = {
    at: new Date().toISOString(),
    status: "ok", // ok · invalid(형식이 틀린 답) · timeout · limit · error · interrupted(도중에 꺼짐)
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    duration_ms: 0,
    ...call,
  };
  updateJSONAtomic(file, (data) => ({ calls: [...(data.calls || []), entry] }), { calls: [] });
  return entry;
}

const STATUS_BY_ERROR = { CallTimeoutError: "timeout", UsageLimitError: "limit" };

/**
 * 실제 AI 호출 한 번을 실행하고 성공 · 실패와 관계없이 기록한다.
 * 기록에 실패해도 호출 결과는 그대로 돌려준다.
 * @param {{agent: string, stage?: string, model?: string, dashboard?: boolean}} info
 * @param {() => Promise<{envelope: object|null, parsed?: object|null}>} run
 */
async function recordCall({ dashboard = false, ...info }, run) {
  const started = Date.now();
  const at = new Date(started).toISOString();
  const safely = (fn) => {
    try {
      fn();
    } catch (err) {
      console.error("[usageLog] 사용량 기록 실패:", err.message);
    }
  };
  const save = (envelope, more) =>
    safely(() => {
      const usage = fromEnvelope(envelope);
      addUsage(
        { at, ...info, model: info.model || usage.models_used[0], ...usage, duration_ms: Date.now() - started, ...more },
        dashboard ? DASHBOARD_LOG_FILE : USAGE_LOG_FILE
      );
      if (!dashboard) fs.rmSync(RUNNING_FILE, { force: true });
    });

  if (!dashboard) safely(() => writeJSONAtomic(RUNNING_FILE, { at, ...info }));
  try {
    const result = await run();
    save(result.envelope, result.parsed === null ? { status: "invalid", error: "정해진 형식의 답이 아님" } : {});
    return result;
  } catch (err) {
    save(err.envelope, { status: STATUS_BY_ERROR[err.name] || "error", error: String(err.message || err).slice(0, 300) });
    throw err;
  }
}

/**
 * 엔진이 호출 도중에 꺼졌으면(일시 정지 · 컴퓨터 종료) 그 호출을 "끊김"으로 남긴다.
 * 꺼진 시각을 모르면(endedAt 생략) 걸린 시간은 0으로 둔다.
 */
function closeInterruptedCall(reason, endedAt = null) {
  const call = readJSON(RUNNING_FILE, null);
  if (!call) return;
  const duration = endedAt ? Math.max(0, endedAt - new Date(call.at).getTime()) : 0;
  addUsage({ ...call, status: "interrupted", error: reason, tokens_unknown: true, duration_ms: duration });
  fs.rmSync(RUNNING_FILE, { force: true });
}

module.exports = { loadUsageLog, addUsage, fromEnvelope, recordCall, closeInterruptedCall, USAGE_LOG_FILE, DASHBOARD_LOG_FILE };
