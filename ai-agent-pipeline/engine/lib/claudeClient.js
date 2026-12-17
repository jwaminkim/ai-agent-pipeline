/**
 * Claude Code CLI 래퍼
 *
 * 전제: 로컬에 Claude Code CLI(`claude`)가 설치 및 로그인(Pro/Max 구독)되어 있어야 함.
 * 이 파일은 "에이전트 하나 호출" = "claude CLI를 비대화형으로 한 번 실행"으로 매핑한다.
 *
 * 권한: 헤드리스(-p) 모드에서는 권한을 물어볼 수 없어, 미리 허용하지 않은 도구 호출은 거부된다
 * (공식 문서 기준: https://code.claude.com/docs/en/headless).
 * - 파일을 만드는 역할: acceptEdits — 작업 폴더 안의 편집만 자동 승인. npm test 같은 명령은 포함되지 않는다.
 * - 읽기만 하는 역할: dontAsk — 미리 허용하지 않은 호출은 모두 거부.
 * - 빌드/테스트 명령: pipeline.config.json > permissions.allowedCommands를 --allowedTools로 허용.
 *
 * ⚠️ TO VERIFY: 실제 Claude 호출로 아직 확인하지 않았다 (옵션 이름은 2.1.345의 claude --help와 일치).
 */
const { spawn } = require("child_process");
const path = require("path");
const { detectLimitHit } = require("./usageMonitor");
const { recordCall } = require("./usageLog");

const PROJECT_ROOT = path.join(__dirname, "..", "..");

// 네트워크 문제 등으로 인한 무한 대기에 대비한 안전장치.
// 이게 없으면 문제가 재발했을 때 파이프라인이 로그 한 줄 없이 몇 시간이고 멈춰있게 된다.
const CALL_TIMEOUT_MS = 15 * 60 * 1000; // 단일 에이전트 호출 최대 15분

class UsageLimitError extends Error {
  constructor(limitType, rawText) {
    super(`Claude usage limit hit: ${limitType}`);
    this.name = "UsageLimitError";
    this.limitType = limitType; // "5hour" | "weekly"
    this.rawText = rawText;
  }
}

class CallTimeoutError extends Error {
  constructor(ms) {
    super(`Claude 호출이 ${ms}ms 안에 끝나지 않아 강제 종료했습니다 (작업이 너무 크거나 네트워크 문제일 수 있습니다).`);
    this.name = "CallTimeoutError";
  }
}

/**
 * ⚠️ --add-dir, --allowedTools는 뒤따르는 값을 여러 개 받는 옵션이라, 마지막에 두면 프롬프트까지 값으로 삼킨다.
 *    반드시 값이 하나인 옵션(--permission-mode 등)을 그 뒤에 둘 것.
 */
function buildArgs({ systemPrompt, userPrompt, model, schema, json, canEdit, addDirs = [], allowedTools = [] }) {
  const args = ["--print"];
  if (addDirs.length) args.push("--add-dir", ...addDirs);
  if (allowedTools.length) args.push("--allowedTools", ...allowedTools);
  args.push("--permission-mode", canEdit ? "acceptEdits" : "dontAsk");
  if (json) args.push("--output-format", "json");
  if (schema) args.push("--json-schema", JSON.stringify(schema));
  args.push("--append-system-prompt", systemPrompt);
  if (model) args.push("--model", model);
  args.push(userPrompt);
  return args;
}

function parseJSON(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// 정해진 횟수 안에 형식에 맞는 답을 만들지 못한 경우. 호출 자체의 오류가 아니라 "형식이 틀린 응답"으로 다룬다
const INVALID_OUTPUT_SUBTYPE = "error_max_structured_output_retries";

/** 봉투에서 오류 문구만 꺼낸다 — 봉투 전체를 보면 요구사항에 있는 "주간" 같은 말을 한도로 오인한다 */
function envelopeError(envelope) {
  return [envelope.result, ...(envelope.errors || []), envelope.subtype].filter(Boolean).join(" / ");
}

/** Windows에서 kill()은 claude만 끝내고 그 아래 npm/dotnet은 남기므로 프로세스 트리를 끝낸다 */
function killTree(child) {
  if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  else child.kill("SIGKILL");
}

/** 오류로 끝난 호출을 한도 도달과 일반 오류로 구분한다. 봉투가 있으면 사용량을 기록할 수 있게 붙여 둔다 */
function toCallError(message, fallback, envelope = null) {
  const limitCheck = detectLimitHit(message);
  const err = limitCheck.hit ? new UsageLimitError(limitCheck.type, message) : new Error(fallback);
  err.envelope = envelope;
  return err;
}

/**
 * 저수준 실행 함수: claude CLI를 지정된 인자로 한 번 실행하고 stdout을 반환.
 * callAgent(JSON 모드)와 callText(일반 텍스트 모드, CTO 대화용)가 공통으로 이걸 쓴다.
 * ⚠️ 대시보드(dashboard/app/api/**)도 이 파일을 직접 require()해서 재사용한다 —
 *    별도로 복제하지 말 것 (엔진/대시보드 코드 중복 방지, README 6번 섹션 참고).
 * @param {string} [opts.stdin] - 명령줄 인자로 넘기기에 긴 참고 내용 (CLI가 프롬프트와 함께 읽음)
 */
function spawnClaude(args, { cwd, stdin } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn("claude", args, { shell: false, cwd: cwd || PROJECT_ROOT, windowsHide: true });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      killTree(child);
      reject(new CallTimeoutError(CALL_TIMEOUT_MS));
    }, CALL_TIMEOUT_MS);

    // 한글이 청크 경계에서 깨지지 않도록 스트림 단위로 디코딩한다
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.stdin.on("error", () => {}); // CLI가 먼저 종료된 경우 — 원인은 close 이벤트에서 처리
    child.stdin.end(stdin || "");

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err); // claude CLI 자체가 설치 안 되어 있는 경우 등
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      if (code !== 0) {
        const envelope = parseJSON(stdout);
        if (envelope?.subtype === INVALID_OUTPUT_SUBTYPE) {
          resolve(stdout);
          return;
        }
        const message = envelope ? `${envelopeError(envelope)} ${stderr}`.trim() : `${stderr}\n${stdout}`.trim();
        reject(toCallError(message, `claude CLI exited with code ${code}: ${message}`, envelope));
        return;
      }
      resolve(stdout);
    });
  });
}

/**
 * 에이전트 한 번 호출 (JSON 모드 — 실무 에이전트들이 씀).
 * CLI의 JSON 출력은 답을 감싼 봉투다: { result, structured_output, session_id, is_error, ... }
 * → 에이전트의 답은 structured_output(없으면 result 안의 JSON)에서 꺼낸다.
 * @param {object} opts
 * @param {string} opts.systemPrompt - 해당 에이전트 역할의 시스템 프롬프트 (prompts/*.md 내용)
 * @param {string} opts.userPrompt - 이번 턴에 실제로 전달할 지시 (긴 내용은 파일 경로로)
 * @param {object} [opts.schema] - 답의 JSON Schema
 * @param {string} [opts.model] - 이 호출에 사용할 모델. 생략 시 Claude Code 기본값.
 * @param {string} [opts.cwd] - Claude Code의 작업 디렉토리. 생략 시 프로젝트 루트(ai-agent-pipeline).
 * @param {boolean} [opts.canEdit] - 파일 편집 허용 여부
 * @param {string[]} [opts.addDirs] - cwd 외에 접근을 허용할 폴더
 * @param {string[]} [opts.allowedTools] - 미리 허용할 도구 규칙 (예: "Bash(npm test)")
 * @returns {Promise<{raw: string, parsed: object|null, envelope: object|null}>} envelope는 사용량(usage) 기록용
 */
async function callAgent({ cwd, ...options }) {
  const raw = await spawnClaude(buildArgs({ ...options, json: true }), { cwd });
  const envelope = parseJSON(raw);
  if (envelope?.subtype === INVALID_OUTPUT_SUBTYPE) return { raw, parsed: null, envelope };
  if (envelope?.is_error) {
    const message = envelopeError(envelope);
    throw toCallError(message, `claude 호출 실패: ${message}`, envelope);
  }
  const answer = envelope?.structured_output || parseJSON(envelope?.result);
  return { raw, parsed: answer && typeof answer === "object" ? answer : null, envelope };
}

/**
 * 자연어 답변 호출 (CTO 대화, 기술 스택 추천). 파일은 읽기만 한다.
 * 사용량을 알 수 있게 JSON 봉투로 받아 답(result)만 돌려주고, 호출은 usageLog에 남긴다.
 * @param {string} opts.agent - 사용량 보고서에 보일 이름
 * @returns {Promise<string>}
 */
async function callText({ agent, systemPrompt, userPrompt, model, cwd, stdin }) {
  const { text } = await recordCall({ agent, model, dashboard: true }, async () => {
    const stdout = await spawnClaude(buildArgs({ systemPrompt, userPrompt, model, json: true }), { cwd, stdin });
    const envelope = parseJSON(stdout);
    if (envelope?.is_error) {
      const message = envelopeError(envelope);
      throw toCallError(message, `claude 호출 실패: ${message}`, envelope);
    }
    return { envelope, text: typeof envelope?.result === "string" ? envelope.result : stdout };
  });
  return text.trim();
}

module.exports = { callAgent, callText, spawnClaude, UsageLimitError, CallTimeoutError };
