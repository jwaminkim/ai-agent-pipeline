/**
 * 에이전트 1회 호출 공용 러너
 * - prompts/<role>.md를 시스템 프롬프트로 사용
 * - 실행 결과를 history + status card에 기록
 * - CLAUDE_DRY_RUN=1 이면 실제 CLI를 호출하지 않고 가짜 성공 응답을 돌려줌
 *   (Claude Code 설치/로그인 없이도 파이프라인 흐름 자체를 테스트해볼 수 있게)
 */
const fs = require("fs");
const path = require("path");
const { callAgent } = require("./claudeClient");
const { appendTurn, updateStatusCard } = require("./agentHistory");
const { HANDOFF_DIR } = require("./artifacts");
const { addUsage, recordCall } = require("./usageLog");
const { readJSON, writeJSONAtomic } = require("./atomicFile");
const { demoDesign } = require("./demoDesign");

const STATE_DIR = path.join(__dirname, "..", "..", "state");

const PROMPTS_DIR = path.join(__dirname, "..", "prompts");
const CONFIG = require("../config/pipeline.config.json");
const SCHEMAS = require("../config/schemas");

const INPUT_LABELS = {
  requirements: "요구사항",
  design: "설계",
  contract: "인터페이스 계약",
  changed_files: "이번 작업에서 변경된 파일 목록",
  verification: "리뷰 · 테스트 · 보안 검토 결과",
  failure: "실패 내용",
  decisions: "지금까지의 사람 결정 (반드시 따르세요. action이 proceed인 항목은 사람이 감수하기로 한 것이므로 다시 실패로 보지 마세요)",
  knowledge: "지난 프로젝트에서 사람이 승인한 기술 패턴",
  human_notes: "사람이 준 답변과 의견 (반드시 반영하세요)",
  previous_requirements: "이전 요구사항 (이것을 기준으로 바뀐 점만 반영하세요)",
};

/** 지금 실행 중인 단계 — 사용량 기록에 단계 이름을 남기기 위해 읽는다 */
function currentStage() {
  return readJSON(path.join(STATE_DIR, "pipeline_status.json"), {}).current_stage || null;
}

/**
 * 데모 모드에서 실패 흐름(자동 수정 · 결정 요청)을 화면으로 확인하기 위한 장치.
 * CLAUDE_DRY_RUN_FAIL="08-e2e:3" 이면 그 단계의 검증이 처음 3번 실패로 답한다. 실제 모드에서는 쓰지 않는다.
 */
function dryRunShouldFail(stage) {
  const spec = process.env.CLAUDE_DRY_RUN_FAIL || "";
  const [target, times] = spec.split(":");
  if (!target || target !== stage) return false;
  const p = path.join(STATE_DIR, "dry_run_fail_count.json");
  const counts = readJSON(p, {});
  const n = (counts[stage] || 0) + 1;
  writeJSONAtomic(p, { ...counts, [stage]: n });
  return n <= Number(times || 1);
}

function loadSystemPrompt(role) {
  const p = path.join(PROMPTS_DIR, `${role}.md`);
  return fs.readFileSync(p, "utf-8");
}

/** 역할별로 pipeline.config.json > models 에 지정된 모델을 찾는다. 없으면 default, 둘 다 없으면 undefined(Claude Code 기본값) */
function resolveModel(role) {
  const models = CONFIG.models || {};
  return models[role] || models.default || undefined;
}

/** 허용 명령을 CLI 규칙으로 바꾼다 (Windows에서는 Bash 대신 PowerShell 도구를 쓸 수 있어 둘 다 허용) */
function resolveAllowedTools(role) {
  const { commandRoles, allowedCommands, exactCommands = {} } = CONFIG.permissions;
  const open = commandRoles.includes(role) ? allowedCommands : [];
  return ["Bash", "PowerShell"].flatMap((tool) => [
    ...open.flatMap((cmd) => [`${tool}(${cmd})`, `${tool}(${cmd} *)`]),
    ...(exactCommands[role] || []).map((cmd) => `${tool}(${cmd})`),
  ]);
}

/** 거부될 명령을 시도하느라 시간과 토큰을 쓰지 않게, 되는 것과 쓰는 방법을 알려 준다 */
function commandGuide(role) {
  const { commandRoles, allowedCommands, exactCommands = {} } = CONFIG.permissions;
  const open = commandRoles.includes(role) ? allowedCommands : [];
  const exact = exactCommands[role] || [];
  const files = "파일과 폴더를 볼 때는 명령(ls, cat, grep 등) 대신 Read · Glob · Grep 도구를 쓰세요.";
  if (!open.length && !exact.length) return `이 단계에서는 명령을 실행할 수 없습니다(시도하면 거부됩니다). ${files}`;
  return [
    "**명령 실행 방법** — 아래를 벗어난 명령은 거부됩니다.",
    ...(open.length ? [`- 실행할 수 있는 명령: ${open.join(", ")}`] : []),
    ...(exact.length ? [`- 적힌 그대로만(옵션을 바꾸지 말고) 실행할 수 있는 명령: ${exact.join(", ")}`] : []),
    "- 이미 작업 폴더에서 시작하므로 cd로 이동하지 마세요. 한 번에 명령 하나만 실행하고 &&, ;, 반복문으로 묶지 마세요.",
    `- ${files}${CONFIG.permissions.editRoles.includes(role) ? " 파일을 만들거나 고칠 때는 Write · Edit 도구를 쓰세요." : ""}`,
    ...(open.length ? ["- 임시 스크립트(node 파일.js, node -e)는 실행할 수 없습니다. 동작은 테스트 파일을 만들어 테스트 명령으로 확인하세요."] : []),
  ].join("\n");
}

/** 참고 코드는 읽기만 허용한다 (--add-dir로 열면 편집까지 자동 승인되므로 Read 규칙을 쓴다).
 *  규칙의 절대경로는 //c/Users/... 형식이다. */
function resolveReadRules(paths) {
  return paths
    .filter((p) => p && fs.existsSync(p))
    .map((p) => {
      const posix = path.resolve(p).replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`).replace(/\/$/, "");
      return `Read(/${posix}${fs.statSync(p).isDirectory() ? "/**" : ""})`;
    });
}

/** --add-dir는 실제로 있는 폴더만 받으므로, 파일 경로는 상위 폴더로 바꾸고 없는 경로는 뺀다 */
function resolveDirs(paths) {
  const dirs = paths
    .filter((p) => p && fs.existsSync(p))
    .map((p) => (fs.statSync(p).isDirectory() ? p : path.dirname(p)));
  return [...new Set(dirs)];
}

/** 긴 내용은 파일로 넘기고 프롬프트에는 경로만 적는다 (Windows 명령줄 길이 제한) */
function buildPrompt({ userPrompt, inputs, note, role, outputPath }) {
  let prompt = userPrompt;
  const entries = Object.entries(inputs);
  if (entries.length) {
    prompt += `\n\n입력 파일 (작업 전에 모두 읽으세요):\n${entries.map(([k, p]) => `- ${INPUT_LABELS[k]}: ${p}`).join("\n")}`;
  }
  prompt += `\n\n${commandGuide(role)}`;
  // 보관된 예전 기획서 · 설계서를 이번 요구사항으로 착각하지 않게 한다
  if (outputPath && fs.existsSync(path.join(outputPath, "docs", "ai-pipeline"))) {
    prompt += "\n\n작업 폴더의 docs/ai-pipeline/은 이 파이프라인이 예전에 실행한 기록을 보관한 곳입니다. 이번 작업과 관계없으니 읽거나 고치지 마세요.";
  }
  if (note) prompt += `\n\n**이번 실행에서 반드시 반영할 내용**\n${note}`;
  return prompt;
}

function dryRunResponse(agentName, userPrompt) {
  // 데모용 가짜 응답 — 승인 화면과 문서에서 실제로 무엇이 보이는지 확인할 수 있게 역할별 형식을 흉내낸다.
  const stage = currentStage();
  if (agentName === "planning") {
    const changed = /요구사항 문서가 바뀌었습니다/.test(userPrompt);
    const requirements = [
      { id: "REQ-001", title: "회원가입 / 로그인", description: "이메일 기반 가입, 로그인, 비밀번호 재설정", priority: "높음",
        source: { file: "requirements.md", location: "2.1 회원", quote: "이메일로 가입하고 로그인할 수 있어야 한다" } },
      { id: "REQ-002", title: "결제 (외부 PG 연동)", description: "외부 결제사 API 연동, 실패 처리 포함", priority: "높음",
        source: { file: "requirements.md", location: "2.3 결제", quote: "결제는 외부 PG사를 통해 처리한다" } },
      { id: "REQ-003", title: "관리자 대시보드", description: "가입자 · 결제 현황 조회", priority: "보통",
        source: { file: "requirements.md", location: "3. 관리자", quote: "관리자는 가입자와 결제 현황을 볼 수 있다" } },
    ];
    if (changed) {
      requirements.push({ id: "REQ-004", title: "[데모] 추가 문서의 요구사항", description: "진행 중에 추가된 문서에서 찾은 요구사항", priority: "보통",
        source: { file: "(추가된 문서)", location: "1쪽", quote: "[데모] 추가 문서 내용" } });
    }
    return {
      status: "completed",
      requirement_ids: requirements.map((r) => r.id),
      output: { requirements },
      assumptions: ["[데모] 우선순위는 문서에 없어 기능 성격으로 추정함"],
      questions: changed ? [] : [
        { question: "[데모] 비밀번호 재설정은 이메일 링크 방식인가요, 임시 비밀번호 방식인가요?", assumption: "이메일 링크 방식으로 가정함" },
        { question: "[데모] 결제 실패 시 몇 번까지 다시 시도하나요?", assumption: "자동 재시도 없이 사용자에게 안내만 함" },
      ],
      excluded: ["[데모] 소셜 로그인 (문서에 언급 없음)", "[데모] 모바일 앱 (웹만 언급됨)"],
      sources_used: ["state/uploads/* (데모 — 실제로 파일을 읽지 않음)"],
    };
  }
  if (agentName === "design") return demoDesign();
  if (agentName === "delivery") {
    const kind = (userPrompt.match(/보고서 종류: (full|short|change)/) || [])[1] || "full";
    return {
      status: "completed",
      report_kind: kind,
      summary: `[데모] ${kind === "change" ? "변경 요청을 기존 프로젝트에 반영했습니다." : "요구사항을 모두 구현했습니다."}`,
      run_instructions: {
        steps: [
          { title: "처음 한 번만 — 필요한 부품 설치", command: "npm install" },
          { title: "프로그램 실행", command: "npm start" },
          { title: "테스트 실행", command: "npm test" },
        ],
        open_url: "http://localhost:3000",
      },
      test_results: "[데모] 실제 테스트를 실행하지 않았습니다",
      traceability: ["REQ-001", "REQ-002", "REQ-003"].map((id) => ({ requirement_id: id, files: ["(데모)"], tests: ["(데모)"], result: "데모" })),
      security_notes: ["[데모] 보안 검토 결과 요약"],
      known_limits: ["[데모] 데모 모드라 실제 코드는 만들지 않았습니다"],
      remaining_work: kind === "short" ? ["[데모] 꺼 둔 단계(통합 테스트, 보안 검토, 문서화)"] : [],
      changes: kind === "change" ? [{ requirement_id: "REQ-001", what: "[데모] 로그인 화면 수정", why: "변경 요청 문서", files: ["(데모)"] }] : [],
      changed_files: [],
      verify_steps: kind === "change" ? ["[데모] 로그인 화면에서 확인"] : [],
      impact_notes: [],
      package_path: "",
      traceability_verified: true,
    };
  }
  if (["test-unit", "test-e2e", "review", "security"].includes(agentName) && dryRunShouldFail(stage)) {
    return { status: "fail", detail: `[데모] ${stage} 실패 (CLAUDE_DRY_RUN_FAIL로 일부러 실패)`, evidence: { build_success: true }, checklist: {}, vulnerabilities: [] };
  }
  if (["test-unit", "test-e2e"].includes(agentName)) {
    return { status: "pass", detail: "[데모] 통과", evidence: { type: "dry_run", build_success: true } };
  }
  if (agentName === "review") return { status: "pass", checklist: { demo: "pass" }, detail: "[데모] 통과" };
  if (agentName === "security") return { status: "pass", vulnerabilities: [], detail: "[데모] 문제 없음" };
  if (agentName === "pm") {
    return { decision: "retry_dev", tier: 1, reasoning: "[데모] 구현 버그로 분류" };
  }
  return {
    status: "completed",
    output: { note: `[데모] ${agentName} 에이전트가 처리 완료로 응답: ${userPrompt.slice(0, 80)}...` },
    requirement_ids: [],
    files_changed: [],
    assumptions: [],
    evidence: { type: "dry_run", detail: "실제 Claude Code 호출 없이 생성된 목 응답" },
  };
}

/**
 * @param {object} [opts.inputs] - { requirements | design | contract | ... : 파일 경로 }
 * @param {string} [opts.note] - 이전 실패 내용, 사람 결정 등 이번 실행에 덧붙일 지시
 * @param {object} [opts.techConstraints] - output_path가 작업 폴더가 된다
 * @param {string[]} [opts.extraPaths] - 추가로 읽을 파일/폴더 (업로드된 요구사항 등)
 */
async function runAgentStage({ agentName, role, userPrompt: basePrompt, inputs = {}, note, techConstraints, extraPaths = [] }) {
  const userPrompt = buildPrompt({ userPrompt: basePrompt, inputs, note, role, outputPath: techConstraints?.output_path });
  updateStatusCard(agentName, { current_status: "running" });

  let parsed;
  if (process.env.CLAUDE_DRY_RUN === "1") {
    parsed = dryRunResponse(agentName, userPrompt);
    appendTurn(agentName, { role: "user", content: userPrompt });
    appendTurn(agentName, { role: "assistant", content: JSON.stringify(parsed) });
    addUsage({ agent: agentName, stage: currentStage(), model: resolveModel(role), dry_run: true });
  } else {
    const systemPrompt = loadSystemPrompt(role);
    const model = resolveModel(role);
    // UsageLimitError는 호출부(orchestrator)에서 캐치
    const call = {
      systemPrompt,
      userPrompt,
      model,
      schema: SCHEMAS[role],
      cwd: techConstraints?.output_path || undefined,
      canEdit: CONFIG.permissions.editRoles.includes(role),
      addDirs: resolveDirs([HANDOFF_DIR, ...extraPaths]),
      allowedTools: [...resolveAllowedTools(role), ...resolveReadRules(techConstraints?.reference_paths || [])],
    };
    const result = await recordCall({ agent: agentName, stage: currentStage(), model }, () => callAgent(call));
    appendTurn(agentName, { role: "user", content: userPrompt });
    appendTurn(agentName, { role: "assistant", content: result.raw });
    const isValid = result.parsed && (role === "pm" ? result.parsed.tier : result.parsed.status);
    parsed = isValid
      ? result.parsed
      : { status: "failed", invalid_response: true, detail: "응답에서 정해진 형식의 답을 찾지 못함 — 원문을 history에서 확인" };
  }

  updateStatusCard(agentName, {
    current_status: parsed.status || "unknown",
    summary: summarize(parsed),
    open_issues: parsed.open_issues || [],
    last_output: parsed, // 승인 화면에서 전체 구조화 내용을 보여주기 위해 통째로 저장
  });

  return parsed;
}

function summarize(parsed) {
  if (parsed.output?.requirements) {
    return `요구사항 ${parsed.output.requirements.length}건 분석 완료 (${parsed.requirement_ids?.join(", ") || ""})`;
  }
  if (parsed.output?.note) return parsed.output.note;
  if (parsed.detail) return parsed.detail;
  return `status=${parsed.status || "unknown"}`;
}

module.exports = { runAgentStage, loadSystemPrompt };
