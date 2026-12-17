#!/usr/bin/env node
/**
 * 오케스트레이터 (독립 Node.js 프로세스)
 * Next.js 대시보드와는 별도 프로세스로 실행한다 (설계 이유는 README/ARCHITECTURE.md 참고).
 *
 * 실행: node engine/orchestrator.js
 * 데모(실 Claude 호출 없이 흐름만 확인): CLAUDE_DRY_RUN=1 node engine/orchestrator.js
 */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const checkpoint = require("./lib/checkpoint");
const { UsageLimitError } = require("./lib/claudeClient");
const { estimateResetAt, checkAndSaveUsageOnce } = require("./lib/usageMonitor");
const { addIssue, loadIssues } = require("./lib/issueLog");
const { readJSON } = require("./lib/atomicFile");
const { loadPatterns } = require("./lib/knowledgeBase");
const { normalizePlan, evaluatePlan } = require("./lib/stagePlan");
const { saveArtifact, loadArtifact, writeHandoff } = require("./lib/artifacts");
const { checkClaudeAuth } = require("./lib/authCheck");
const { addEvent } = require("./lib/events");
const { closeInterruptedCall } = require("./lib/usageLog");
const { selectedProvider, PROVIDERS } = require("./lib/aiProviders");
const { describeChanges } = require("./lib/docDiff");
const reportDocs = require("./lib/reportDocs");

/** 기획서 · 설계서 · 보고서 · 이슈 기록 · 사용량을 결과물 폴더의 docs\ai-pipeline\ 에 보관한다. 실패해도 파이프라인은 멈추지 않는다 */
function archiveDocs(reason) {
  try {
    return reportDocs.archive(reason);
  } catch (err) {
    console.log(`⚠ 문서 보관 실패: ${err.message}`);
    return null;
  }
}

const planning = require("./agents/planning");
const design = require("./agents/design");
const pl = require("./agents/pl");
const dev = require("./agents/dev");
const review = require("./agents/review");
const test = require("./agents/test");
const security = require("./agents/security");
const docs = require("./agents/docs");
const devops = require("./agents/devops");
const delivery = require("./agents/delivery");
const pm = require("./agents/pm");

const CONFIG = require("./config/pipeline.config.json");
const STATE_DIR = path.join(__dirname, "..", "state");
const APPROVALS_FILE = path.join(STATE_DIR, "approvals.json");
const DOC_CHANGE_RESPONSE_FILE = path.join(STATE_DIR, "doc_change_response.json");
const INPUT_FILE = path.join(STATE_DIR, "project_input.md");
const UPLOADS_DIR = path.join(STATE_DIR, "uploads");
const POLL_INTERVAL_MS = Number(process.env.PIPELINE_POLL_MS) || 5000; // 테스트에서만 줄인다
const MIN_RESET_WAIT_MS = 10 * 60 * 1000; // 리셋 시각은 추정값이라, 너무 이르면 몇 초 간격으로 재시도하게 된다

const DRY_RUN = process.env.CLAUDE_DRY_RUN === "1";
const MAX_NOTE_LENGTH = 4000; // 프롬프트에 직접 넣는 실패 내용의 최대 길이 (명령줄 길이 제한 대비)
const DEV_PARTS = { "05-dev-db": "db", "05-dev-be": "backend", "05-dev-fe": "frontend" };
// 실패하면 개발로 되돌려 고친 뒤, 이 중 첫 단계부터 다시 확인한다
const REWORK_STAGES = ["06-review", "07-unittest", "08-e2e"];
// 실패를 "가정 후 진행"으로 넘길 수 없는 단계
const VERIFY_STAGES = [...REWORK_STAGES, "09-security"];
// 바뀐 점(vN)을 기록하는 단계 — 사람이 문서로 확인하는 기획서 · 설계서 · 보고서
const DOC_STAGES = ["01-planning", "03-design", "12-delivery"];

const stageName = (id) => CONFIG.stages.find((s) => s.id === id)?.name || id;

/** 업로드된 파일들의 절대경로 목록을 만든다.
 *  내용은 여기서 읽지 않는다. 워드 · 엑셀 · 파워포인트를 텍스트로 바꾸는 일은 officeText.js(기획 에이전트)가 한다. */
function listUploads() {
  if (!fs.existsSync(UPLOADS_DIR)) return [];
  const ignored = checkpoint.loadStatus().ignored_files || [];
  return fs.readdirSync(UPLOADS_DIR).filter((f) => !f.startsWith(".") && !ignored.includes(f));
}

function loadRequirementsFilePaths() {
  const files = listUploads();
  if (files.length) return files.map((f) => path.join(UPLOADS_DIR, f));
  if (fs.existsSync(INPUT_FILE)) return [INPUT_FILE];
  return [];
}

/** 기획이 읽은 문서의 목록 · 크기 · 수정 시각. 나중에 문서가 추가 · 변경됐는지 비교하는 기준이다 */
function uploadSnapshot() {
  return listUploads().map((name) => {
    const st = fs.statSync(path.join(UPLOADS_DIR, name));
    return { name, size: st.size, mtimeMs: Math.round(st.mtimeMs) };
  });
}

/** 기획 이후에 추가 · 변경 · 삭제된 문서. 기획을 아직 안 했으면 빈 목록 */
function docChanges() {
  const base = checkpoint.loadStatus().planned_files;
  if (!base) return [];
  const now = uploadSnapshot();
  const changes = [];
  for (const f of now) {
    const old = base.find((b) => b.name === f.name);
    if (!old) changes.push({ name: f.name, kind: "추가" });
    else if (old.size !== f.size || old.mtimeMs !== f.mtimeMs) changes.push({ name: f.name, kind: "변경" });
  }
  for (const b of base) if (!now.some((f) => f.name === b.name)) changes.push({ name: b.name, kind: "삭제" });
  return changes;
}

function stageOrder(stageId) {
  const s = CONFIG.stages.find((x) => x.id === stageId);
  return s ? s.order : -1;
}

/** { <checkpoint>: 승인한 산출물 버전 } — 승인 후 산출물이 다시 만들어지면 버전이 달라 무효가 된다 */
function loadApprovals() {
  return readJSON(APPROVALS_FILE, {});
}

/** 에이전트 선택(enabled_stages)은 pipeline_status.json과 별도 파일로 분리되어 있음
 *  — 대시보드(선택 저장)와 엔진(진행상태 갱신)이 같은 파일을 동시에 read-modify-write 하면서
 *    한쪽 변경이 유실되는 경합 조건이 있었음. 파일을 나눠서 원천적으로 제거함. */
function loadEnabledStages() {
  const p = path.join(STATE_DIR, "agent_selection.json");
  const data = readJSON(p, { enabled_stages: [] });
  if (data.enabled_stages && data.enabled_stages.length) return data.enabled_stages;
  return CONFIG.presets["full-delivery"].enabledStages;
}

/** 승인 받을 체크포인트 (대시보드 "승인 받을 횟수": 3 · 2 · 1, 기본 3) */
function approvalRequired(checkpointName) {
  const level = String(readJSON(path.join(STATE_DIR, "agent_selection.json"), {}).approval_level || 3);
  return (CONFIG.approvalLevels[level] || CONFIG.approvalLevels["3"]).includes(checkpointName);
}

/** 납품 단계가 만들 보고서 종류: 기존 프로젝트 수정 → 변경 보고서, 문서화를 껐으면 → 결과 보고서, 그 외 → 납품 보고서 */
function reportKind(selectedStages, techStack) {
  if (techStack.project_mode === "existing") return "change";
  return selectedStages.includes("10-docs") ? "full" : "short";
}

/** 설계 단계의 판단으로 필요 없는 단계를 건너뛸지 (에이전트 선택 화면의 체크박스, 기본 켜짐) */
function loadAutoSkip() {
  return readJSON(path.join(STATE_DIR, "agent_selection.json"), {}).auto_skip !== false;
}

function loadSkipped() {
  return checkpoint.loadStatus().auto_skipped || [];
}

/** 선택한 단계에서 승인된 단계 계획으로 건너뛸 단계를 뺀, 실제로 실행할 단계.
 *  현재 선택 · 체크박스로 매번 다시 계산하고, 화면 표시용으로 auto_skipped에 남긴다 */
function activeStages(selectedStages) {
  const plan = checkpoint.loadStatus().approved_stage_plan;
  const skipped = plan
    ? evaluatePlan(plan, { selectedStages, autoSkip: loadAutoSkip() })
        .filter((p) => p.skip)
        .map((p) => ({ stage: p.stage, reason: p.reason }))
    : [];
  if (JSON.stringify(skipped) !== JSON.stringify(loadSkipped())) checkpoint.saveStatus({ auto_skipped: skipped });
  return selectedStages.filter((id) => !skipped.some((s) => s.stage === id));
}

/** 설계가 승인되면 그 단계 계획을 저장하고, 건너뛰는 단계를 이슈 히스토리에 남긴다. 다시 실행해도 결과가 같다 */
function applyStagePlan(selectedStages) {
  const plan = normalizePlan(loadArtifact("03-design")?.result.stage_plan);
  checkpoint.saveStatus({ approved_stage_plan: plan });
  const logged = readJSON(path.join(STATE_DIR, "issues", "issue_history.json"), { issues: [] }).issues.map((it) => it.title);
  const skipped = evaluatePlan(plan, { selectedStages, autoSkip: loadAutoSkip() }).filter((p) => p.skip);
  for (const p of skipped.filter((p) => !logged.includes(`${p.stage} 자동 제외`))) {
    addIssue({
      stage: p.stage,
      classification: "design",
      status: "resolved",
      title: `${p.stage} 자동 제외`,
      description: p.reason,
      resolution: "설계 단계의 판단에 따라 실행하지 않음 (설계 승인 화면에 표시된 계획)",
    });
  }
  if (skipped.length) {
    console.log(`⏭ 자동 제외: ${skipped.map((p) => p.stage).join(", ")}`);
    for (const p of skipped) addEvent({ kind: "skip", stage: p.stage, text: `${stageName(p.stage)} 건너뜀`, detail: p.reason });
  }
}

function isFailed(result) {
  return result.status === "failed" || result.status === "fail";
}

/** 조건이 채워질 때까지 시간 제한 없이 기다린다 (사람이 다음 날 승인해도 이어지도록) */
async function pollUntil(check) {
  for (;;) {
    const value = check();
    if (value) return value;
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
}

/** 승인 응답 — 예전 형식(버전 문자열)은 "승인"으로 본다 */
function approvalResponse(name, version) {
  const r = loadApprovals()[name];
  if (r === version) return { version, action: "approve" };
  if (r && typeof r === "object" && r.version === version) return r;
  return null;
}

/** 승인 응답을 기다린다. 그 사이 문서가 바뀌면(미루기로 한 경우 포함) 먼저 반영 여부를 묻도록 돌아간다
 *  @returns {{type: "response", response} | {type: "doc", changes}} */
async function waitForApproval({ checkpoint: name, version }) {
  console.log(`\n⏸  사람 승인 대기: "${name}" — 대시보드 "프로젝트" 탭에서 확인해주세요.`);
  const result = await pollUntil(() => {
    const response = approvalResponse(name, version);
    if (response) return { type: "response", response };
    const deferred = checkpoint.loadStatus().doc_change_deferred;
    const changes = docChanges();
    if (changes.length && (!deferred || deferred.version !== version)) return { type: "doc", changes };
    return null;
  });
  if (result.type === "response") console.log(`✅ "${name}" ${result.response.action === "feedback" ? "의견 받음 — 다시 만듭니다" : "승인 확인됨"}.`);
  return result;
}

async function waitForDecision({ stage, issue_id }) {
  console.log(`\n⏸  사람 결정 대기: ${stage} — 대시보드 "프로젝트" 탭에서 결정해주세요.`);
  const issue = await pollUntil(() => {
    const found = loadIssues().issues.find((it) => it.id === issue_id);
    if (!found) throw new Error(`기다리던 이슈(${issue_id})가 이슈 기록에 없습니다. 상태를 초기화하고 다시 시작해주세요.`);
    return found.status === "decided" ? found : null;
  });
  console.log(`✅ ${stage} 결정 확인됨: ${issue.resolution}`);
  return issue;
}

/** 사람 결정이 필요한 이슈를 남기고 대기 상태로 바꾼다 (실제 대기는 main 루프에서) */
function requestDecision(stageId, { title, description, classification, reasoning, requirementIds, canProceed }) {
  const issue = addIssue({
    stage: stageId,
    requirementIds,
    classification,
    status: "pending",
    title,
    description,
    reasoning,
    canProceed,
  });
  checkpoint.markWaitingForDecision({ stage: stageId, issue_id: issue.id });
  addEvent({ kind: "decision_wait", stage: stageId, text: `${stageName(stageId)} — 결정 필요`, detail: description });
}

/** state/tech_stack.json에서 사람이 설정(또는 추천받아 저장)한 기술 스택을 읽는다 */
function loadTechStack() {
  const p = path.join(STATE_DIR, "tech_stack.json");
  if (!fs.existsSync(p)) return {};
  try {
    return JSON.parse(fs.readFileSync(p, "utf-8"));
  } catch {
    return {};
  }
}

/** 신규 프로젝트면 폴더를 만들고, 기존 프로젝트 수정이면 반드시 이미 존재해야 한다
 *  (기존 모드에서 없는 경로를 그냥 mkdir 해버리면 오타로 인해 엉뚱한 빈 폴더에 "새로 생성"해버리는
 *   위험한 상황이 생길 수 있어 — 존재하지 않으면 에러로 멈춘다) */
function prepareOutputPath(techStack) {
  if (!techStack.output_path) {
    if (DRY_RUN) return;
    throw new Error("프로젝트 위치(output_path)가 없습니다. 대시보드 '① 프로젝트 시작' 탭에서 먼저 입력해주세요.");
  }
  if (techStack.project_mode !== "existing") {
    fs.mkdirSync(techStack.output_path, { recursive: true });
    return;
  }
  if (!fs.existsSync(techStack.output_path)) {
    throw new Error(
      `기존 프로젝트 경로(${techStack.output_path})가 존재하지 않습니다. "기존 프로젝트 수정" 모드에서는 ` +
      `이미 있는 폴더여야 합니다 — 경로를 다시 확인하거나, 신규 프로젝트라면 "신규 프로젝트" 모드로 바꿔주세요.`
    );
  }
  const entries = fs.readdirSync(techStack.output_path).filter((f) => !f.startsWith("."));
  if (!entries.length) {
    console.log(`⚠ 경고: ${techStack.output_path} 가 비어있습니다 — "기존 프로젝트 수정"인데 실제로는 기존 코드가 없어 보입니다.`);
  }
}

function git(args, cwd) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf-8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
    windowsHide: true,
  });
}

/** git이 본 변경 파일 (output_path 기준 경로). Git 저장소가 아니면 빈 목록 */
function listGitChanges(cwd) {
  let prefix;
  try {
    prefix = git(["rev-parse", "--show-prefix"], cwd).trim(); // 저장소의 하위 폴더면 "sub/dir/"
  } catch {
    return []; // Git 저장소가 아니거나 git이 없음 — 에이전트가 보고한 목록만 쓴다
  }
  const excludes = ["node_modules", "bin", "obj"].map((d) => `:(exclude,glob)**/${d}/**`);
  const entries = git(["status", "--porcelain", "-z", "--untracked-files=all", "--", ".", ...excludes], cwd).split("\0");
  const files = [];
  for (let i = 0; i < entries.length; i++) {
    if (!entries[i]) continue;
    files.push(entries[i].slice(3).slice(prefix.length));
    if (/^[RC]/.test(entries[i])) i++; // 이름 변경은 다음 칸에 이전 이름이 붙는다
  }
  return files;
}

/** 개발 에이전트가 보고한 파일 + (Git 저장소면) git이 본 변경 파일 */
function collectChangedFiles(techStack) {
  return {
    reported_by_dev: checkpoint.loadStatus().changed_files || [],
    git_status: techStack.output_path ? listGitChanges(techStack.output_path) : [],
  };
}

/** 단계별 사람 결정을 모아 준다. 호출마다 새 세션이라, 지난 결정을 매번 다시 알려주지 않으면 잊어버린다 */
function loadDecisions(stageIds) {
  const all = checkpoint.loadStatus().decisions || [];
  const matched = all.filter((d) => stageIds.includes(d.stage));
  return matched.length ? matched : null;
}

function addChangedFiles(files = []) {
  const current = checkpoint.loadStatus().changed_files || [];
  checkpoint.saveStatus({ changed_files: [...new Set([...current, ...files])] });
}

/** 앞 단계 산출물을 파일에서 읽는다 (메모리에 두면 엔진을 다시 켰을 때 사라짐) */
function loadResult(stageId, enabledStages) {
  if (!enabledStages.includes(stageId)) return null; // 선택에서 뺀 단계
  if (!(checkpoint.loadStatus().completed_stages || []).includes(stageId)) return null; // 아직 실행하지 않은 단계
  const artifact = loadArtifact(stageId);
  if (!artifact) {
    throw new Error(`${stageId} 는 완료로 되어 있지만 산출물 파일이 없습니다. 상태를 초기화하고 다시 시작해주세요 (README 3번 "상태 초기화").`);
  }
  return artifact.result;
}

/** 단계에 필요한 입력을 파일로 만들고 경로를 돌려준다 */
function buildInputs(stageId, enabledStages, techStack) {
  const order = stageOrder(stageId);
  const status = checkpoint.loadStatus();
  const data = { decisions: loadDecisions([stageId]), human_notes: status.human_notes?.length ? status.human_notes : null };
  if (stageId === "01-planning") data.previous_requirements = loadArtifact("01-planning")?.result || null;
  if (order > stageOrder("01-planning")) data.requirements = loadResult("01-planning", enabledStages);
  if (stageId === "03-design") data.knowledge = loadPatterns().patterns.length ? loadPatterns() : null;
  if (order > stageOrder("03-design")) data.design = loadResult("03-design", enabledStages);
  if (order > stageOrder("04-pl")) {
    const plan = loadResult("04-pl", enabledStages);
    data.contract = plan?.interface_contract && { ...plan.interface_contract, work_split: plan.work_split };
  }
  if (order >= stageOrder("06-review")) data.changed_files = collectChangedFiles(techStack);
  if (order >= stageOrder("10-docs")) {
    const skipped = loadSkipped();
    data.verification = Object.fromEntries(
      VERIFY_STAGES.map((id) => {
        const reason = skipped.find((s) => s.stage === id)?.reason;
        return [id, loadResult(id, enabledStages) || (reason ? `자동 제외: ${reason}` : "미실시")];
      })
    );
  }
  return Object.fromEntries(
    Object.entries(data).filter(([, value]) => value).map(([name, value]) => [name, writeHandoff(name, value)])
  );
}

/** 문서 추가 · 설계 되돌리기 뒤에 다시 실행하는 동안 모든 단계에 붙이는 안내 (이미 만든 것은 고치기만) */
function changeNoteFor(stageId) {
  const cn = checkpoint.loadStatus().change_note;
  return cn && stageOrder(stageId) <= stageOrder(cn.until) ? cn.text : null;
}

const joinNotes = (...notes) => notes.filter(Boolean).join("\n\n") || null;

/** 에이전트를 한 번 실행한다 */
function runAgent(stageId, { enabledStages, selectedStages, techStack, note }) {
  const common = {
    inputs: buildInputs(stageId, enabledStages, techStack),
    techConstraints: techStack,
    note: joinNotes(changeNoteFor(stageId), note),
  };
  const devStages = enabledStages.filter((id) => DEV_PARTS[id]);
  switch (stageId) {
    case "01-planning":
      checkpoint.saveStatus({ planned_files: uploadSnapshot() }); // 이 시점의 문서를 기준으로 이후 변경을 감지한다
      return planning.run({ filePaths: loadRequirementsFilePaths(), ...common });
    case "03-design":
      return design.run(common);
    case "04-pl":
      return pl.run({ ...common, devStages });
    case "05-dev-db":
    case "05-dev-be":
    case "05-dev-fe":
      return dev.run({ part: DEV_PARTS[stageId], stageId, isLast: devStages[devStages.length - 1] === stageId, ...common });
    case "06-review":
      return review.run(common);
    case "07-unittest":
      return test.run({ kind: "unit", ...common });
    case "08-e2e":
      return test.run({ kind: "e2e", ...common });
    case "09-security":
      return security.run(common);
    case "10-docs":
      return docs.run(common);
    case "11-devops":
      return devops.run(common);
    case "12-delivery":
      return delivery.run({ ...common, reportKind: reportKind(selectedStages || enabledStages, techStack) });
    default:
      throw new Error(`알 수 없는 stage: ${stageId}`);
  }
}

function classifyFailure(stageId, result, retryCount, maxRetries, techStack) {
  return pm.classifyFailure({
    stageId,
    inputs: { failure: writeHandoff("failure", result) },
    retryCount,
    maxRetries,
    techConstraints: techStack,
  });
}

const isEmpty = (value) => !value || Object.keys(value).length === 0;

/** 실패했지만 다음 단계가 쓸 산출물이 없으면 "가정 후 진행"을 할 수 없다 */
function hasUsableOutput(stageId, result) {
  if (result.invalid_response) return false;
  if (stageId === "01-planning") return Boolean(result.output?.requirements?.length);
  if (stageId === "03-design") return !isEmpty(result.output?.architecture);
  if (stageId === "04-pl") return !isEmpty(result.interface_contract?.api_spec) || !isEmpty(result.interface_contract?.data_model);
  return true;
}

/** PM이 "이 단계를 다시 실행하거나 코드를 고쳐서는 해결되지 않는다"고 판단했는가 (앞 단계로 자동 되돌리기는 아직 없음) */
function needsHuman(stageId, { tier, decision }) {
  if (tier === 3 || decision === "escalate_to_human") return true;
  if (decision === "back_to_design") return stageId !== "03-design";
  if (decision === "back_to_planning") return stageId !== "01-planning";
  return false;
}

/**
 * 한 단계를 실행한다. 실패하면 PM 분류에 따라 실패 내용을 전달해 다시 실행하거나, 가정 후 진행하거나, 사람에게 넘긴다.
 * 리뷰·테스트·보안이 형식에 맞게 "실패"로 답한 경우는 같은 단계를 반복하지 않고 그대로 돌려준다(handleVerifyFailure에서 처리).
 * @returns 결과. 사람 결정을 요청했으면 null.
 */
async function runWithPmRouting(stageId, context, initialNote = null) {
  const maxRetries = CONFIG.retry.tier1MaxRetries;
  const canProceed = stageOrder(stageId) >= stageOrder("06-review");
  let note = initialNote;

  for (let attempt = 1; ; attempt++) {
    const result = await runAgent(stageId, { ...context, note });
    if (DEV_PARTS[stageId]) addChangedFiles(result.files_changed); // 실패해도 파일은 바뀌었을 수 있다
    if (!isFailed(result)) return result;
    if (VERIFY_STAGES.includes(stageId) && !result.invalid_response) return result;

    const classification = await classifyFailure(stageId, result, attempt, maxRetries, context.techStack);
    const toHuman = needsHuman(stageId, classification);

    if (!toHuman && classification.tier === 2 && !VERIFY_STAGES.includes(stageId) && hasUsableOutput(stageId, result)) {
      addIssue({
        stage: stageId,
        requirementIds: result.requirement_ids || [],
        classification: "design",
        status: "resolved",
        title: `${stageId} 이슈 → 가정 후 진행`,
        description: result.detail || "",
        resolution: "합리적 가정으로 진행, 다음 정기 승인에서 일괄 검토 예정",
        reasoning: classification.reasoning,
      });
      addEvent({ kind: "assumed", stage: stageId, text: `${stageName(stageId)} — 가정하고 진행`, detail: result.detail || "" });
      return { ...result, status: "completed", proceeded_with_assumption: true };
    }

    if (!toHuman && attempt <= maxRetries) {
      addIssue({
        stage: stageId,
        requirementIds: result.requirement_ids || [],
        classification: "bug",
        status: "resolved",
        title: `${stageId} 실패 → 자동 재시도 (${attempt}/${maxRetries})`,
        description: result.detail || "실패 내용을 전달해 다시 실행",
        reasoning: classification.reasoning,
      });
      note = joinNotes(initialNote, `직전 실행이 실패했습니다. 이유: ${(result.detail || "이유가 보고되지 않음").slice(0, MAX_NOTE_LENGTH)}`);
      addEvent({ kind: "auto_retry", stage: stageId, text: `${stageName(stageId)} 실패 → 자동으로 다시 실행 (${attempt}/${maxRetries})`, detail: result.detail || "" });
      continue;
    }

    // Tier 3 또는 재시도 초과: 사람 에스컬레이션
    saveArtifact(stageId, result);
    requestDecision(stageId, {
      title: `${stageId} — 사람 결정 필요`,
      description: result.detail || classification.issue_summary || "",
      classification: classification.decision === "back_to_planning" ? "requirement" : "design",
      reasoning: classification.reasoning,
      requirementIds: result.requirement_ids || [],
      canProceed,
    });
    return null;
  }
}

/** 리뷰·테스트·보안이 실패로 답했을 때: 개발로 되돌리거나 사람에게 넘긴다 */
async function handleVerifyFailure(stageId, result, { enabledStages, techStack }) {
  saveArtifact(stageId, result);
  const limit = CONFIG.retry.escalateAfterConsecutiveFailures;
  const failures = (checkpoint.loadStatus().rework_count || 0) + 1;

  let reason = null;
  let classification = {};
  if (stageId === "09-security") reason = "보안 검토 실패는 사람이 확인해야 합니다.";
  else if (!hasDevStage(enabledStages)) reason = "개발 단계가 선택되지 않아 자동으로 고칠 수 없습니다.";
  else if (failures >= limit) reason = `${failures}번 연속 실패했습니다.`;
  else {
    classification = await classifyFailure(stageId, result, failures, limit, techStack);
    if (needsHuman(stageId, classification)) {
      reason = "PM이 코드 수정만으로 해결할 수 없다고 판단했습니다.";
    }
  }

  if (reason) {
    requestDecision(stageId, {
      title: `${stageId} — 사람 결정 필요`,
      description: `${reason} ${result.detail || ""}`.trim(),
      classification: classification.decision === "back_to_planning" ? "requirement" : classification.decision === "back_to_design" ? "design" : "bug",
      reasoning: classification.reasoning,
      canProceed: true,
    });
    return;
  }

  addIssue({
    stage: stageId,
    classification: "bug",
    status: "resolved",
    title: `${stageId} 실패 → 개발로 되돌려 수정 (${failures}/${limit - 1})`,
    description: result.detail || "",
    reasoning: classification.reasoning,
  });
  checkpoint.saveStatus({ rework_count: failures, pending_fix: { stage: stageId } });
  addEvent({ kind: "auto_fix", stage: stageId, text: `${stageName(stageId)} 실패 → 개발 에이전트가 고침 (${failures}/${limit})`, detail: result.detail || "" });
}

function hasDevStage(enabledStages) {
  return enabledStages.some((id) => DEV_PARTS[id]);
}

/** 실패한 단계의 내용을 개발 에이전트가 고치게 한 뒤, 리뷰부터 다시 진행하도록 되돌린다 */
async function runFix({ stage }, { enabledStages, techStack }) {
  checkpoint.markRunning(stage);
  checkpoint.saveStatus({ fixing: true });
  console.log(`\n🔧 ${stage} 실패 내용을 개발 에이전트가 수정 중...`);
  const inputs = buildInputs("06-review", enabledStages, techStack);
  inputs.failure = writeHandoff("failure", loadArtifact(stage)?.result || {});
  const decisions = loadDecisions(VERIFY_STAGES);
  if (decisions) inputs.decisions = writeHandoff("decisions", decisions);
  const result = await dev.run({ part: "fix", inputs, techConstraints: techStack });
  addChangedFiles(result.files_changed);
  checkpoint.saveStatus({ fixing: false });

  if (isFailed(result)) {
    checkpoint.saveStatus({ pending_fix: null });
    requestDecision(stage, {
      title: `${stage} — 개발 에이전트가 실패를 고치지 못했습니다`,
      description: result.detail || "",
      classification: "bug",
      canProceed: true,
    });
    return;
  }

  const redo = enabledStages.filter((id) => VERIFY_STAGES.includes(id));
  if (!redo.length) {
    // 수정을 기다리는 동안 검증 단계를 모두 선택에서 뺀 경우 — 되돌릴 곳이 없으므로 이어서 진행
    checkpoint.saveStatus({ pending_fix: null });
    return;
  }
  checkpoint.rewindTo(enabledStages[enabledStages.indexOf(redo[0]) - 1] || null, redo);
  console.log(`✔ 수정 완료 — ${redo[0]} 부터 다시 확인합니다.`);
  addEvent({ kind: "auto_fix", stage, text: `개발 에이전트가 고침 → ${stageName(redo[0])}부터 다시 확인`, detail: (result.files_changed || []).join(", ") });
}

function completeStage(stageId, enabledStages) {
  checkpoint.markStageComplete(stageId);
  const next = enabledStages[enabledStages.indexOf(stageId) + 1];
  if (!REWORK_STAGES.includes(next)) checkpoint.saveStatus({ rework_count: 0 }); // 리뷰·테스트를 모두 통과함
  const cn = checkpoint.loadStatus().change_note;
  if (cn && stageOrder(stageId) >= stageOrder(cn.until)) checkpoint.saveStatus({ change_note: null }); // 바뀐 점 반영을 따라잡음
  console.log(`✔ ${stageId} 완료`);
  addEvent({ kind: "stage_done", stage: stageId, text: `${stageName(stageId)} 완료` });
}

/** 문서 단계의 판(vN)과 바뀐 점을 남긴다 */
function recordDocVersion(stageId, prevResult, result) {
  if (!DOC_STAGES.includes(stageId)) return;
  const versions = checkpoint.loadStatus().doc_versions || {};
  const n = (versions[stageId]?.n || 0) + 1;
  const changes = describeChanges(stageId, prevResult, result);
  checkpoint.saveStatus({ doc_versions: { ...versions, [stageId]: { n, changes, at: new Date().toISOString() } } });
}

/** 산출물을 저장하고, 승인이 필요한 단계면 승인 대기로, 아니면 완료로 바꾼다 */
function finishStage(stageId, result, { enabledStages, selectedStages }) {
  const prev = loadArtifact(stageId)?.result;
  const artifact = saveArtifact(stageId, result);
  recordDocVersion(stageId, prev, result);
  const name = CONFIG.stages.find((s) => s.id === stageId).humanCheckpoint;
  if (name && approvalRequired(name)) {
    checkpoint.markWaitingForApproval({ checkpoint: name, stage: stageId, version: artifact.version });
    addEvent({ kind: "wait_approval", stage: stageId, text: `${stageName(stageId)} 완료 → 승인 대기` });
    return;
  }
  if (name) addEvent({ kind: "approval_skipped", stage: stageId, text: `${stageName(stageId)} 완료 — 승인 없이 진행 (승인 받을 횟수 설정)` });
  if (stageId === "03-design") applyStagePlan(selectedStages || enabledStages);
  completeStage(stageId, enabledStages);
}

const ACTION_LABEL = { retry: "지시를 적고 다시 실행", proceed: "실패를 감수하고 진행", back_to_design: "설계로 돌아가기" };

/** 결정을 기록하고 다음 할 일을 정한다. 도중에 꺼져도 결정이 사라지지 않도록 pending_decision은 마지막에 지운다 */
function applyDecision(stageId, issue, { enabledStages, selectedStages }) {
  let action = issue.decision_action || "retry";
  if (action === "back_to_design" && !enabledStages.includes("03-design")) action = "retry"; // 설계 단계를 꺼 둔 경우
  const others = (checkpoint.loadStatus().decisions || []).filter((d) => d.issue_id !== issue.id);
  const decision = { stage: stageId, issue_id: issue.id, problem: issue.description, decision: issue.resolution, action };
  checkpoint.saveStatus({ decisions: [...others, decision], rework_count: 0 });
  addEvent({ kind: "decided", stage: stageId, text: `결정: ${ACTION_LABEL[action] || action}`, detail: issue.resolution });

  if (action === "back_to_design") {
    // 설계부터 다시: 설계 이후 단계를 모두 다시 실행하되, 이미 만든 코드는 고치기만 한다
    const designOrder = stageOrder("03-design");
    const done = checkpoint.loadStatus().completed_stages || [];
    const before = enabledStages.filter((id) => stageOrder(id) < designOrder);
    checkpoint.saveStatus({
      last_completed_stage: before[before.length - 1] || null,
      completed_stages: done.filter((id) => stageOrder(id) < designOrder),
      pending_redo: { stage: "03-design", note: `사람 결정으로 설계를 다시 정합니다.\n문제: ${issue.description}\n결정: ${issue.resolution}` },
      change_note: {
        text: "설계를 다시 정하는 중입니다. 작업 폴더에 이미 만든 코드가 있으면 새로 만들지 말고, 바뀐 설계에 해당하는 곳만 고치세요.",
        until: stageId,
      },
      pending_fix: null,
      pending_decision: null,
    });
    return;
  }

  if (action === "proceed") {
    finishStage(stageId, { ...loadArtifact(stageId).result, human_accepted: issue.resolution }, { enabledStages, selectedStages });
    checkpoint.saveStatus({ pending_decision: null });
    return;
  }
  // 응답 형식이 틀린 경우는 코드 문제가 아니므로 개발로 보내지 않고 그 단계를 다시 실행한다
  const needsFix =
    VERIFY_STAGES.includes(stageId) && hasDevStage(enabledStages) && !loadArtifact(stageId)?.result.invalid_response;
  checkpoint.saveStatus({ pending_decision: null, pending_fix: needsFix ? { stage: stageId } : null });
}

/** 데모와 실제 모드의 진행 상태가 섞이면 가짜 산출물이 실제 개발에 쓰이므로 막는다 */
function checkModeMatches() {
  const s = checkpoint.loadStatus();
  const started = s.last_completed_stage || s.pending_approval || s.pending_decision || s.pending_fix || s.pending_redo || s.pending_doc_change;
  if (started && Boolean(s.dry_run) !== DRY_RUN) {
    throw new Error(
      `이전 진행 상태가 ${s.dry_run ? "데모" : "실제"} 모드에서 만들어졌습니다. 상태를 초기화하고 다시 시작해주세요 (README 3번 "상태 초기화").`
    );
  }
  checkpoint.saveStatus({ dry_run: DRY_RUN });
}

/** 사람이 승인 화면에서 준 답변 · 의견을 남긴다. 다음 단계부터 모든 에이전트에게 전달된다 */
function addHumanNote(stageId, response) {
  const answers = (response.answers || []).filter((a) => a.answer && a.answer.trim());
  if (!answers.length && !response.text?.trim()) return;
  const notes = checkpoint.loadStatus().human_notes || [];
  checkpoint.saveStatus({
    human_notes: [
      ...notes,
      { stage: stageId, kind: response.action, text: response.text || "", answers, at: new Date().toISOString() },
    ],
  });
}

function feedbackNote(response) {
  const lines = [];
  if (response.text?.trim()) lines.push(`사람의 의견: ${response.text.trim()}`);
  for (const a of response.answers || []) if (a.answer?.trim()) lines.push(`질문 "${a.question}"에 대한 사람의 답: ${a.answer.trim()}`);
  return `사람이 결과를 보고 다시 만들어 달라고 했습니다. 이전 결과를 기준으로 아래를 반영하세요.\n${lines.join("\n")}`;
}

/** 승인 응답을 처리한다. 의견이면 같은 단계를 다시 실행하도록 남긴다 */
function applyApprovalResponse(pending, response, selectedStages, enabledStages) {
  addHumanNote(pending.stage, response);
  if (response.action === "feedback") {
    addEvent({ kind: "feedback", stage: pending.stage, text: `${stageName(pending.stage)} — 의견 반영해서 다시 만들기`, detail: response.text || "질문 답변" });
    checkpoint.saveStatus({ pending_redo: { stage: pending.stage, note: feedbackNote(response) }, pending_approval: null });
    return;
  }
  const n = (response.answers || []).filter((a) => a.answer?.trim()).length;
  addEvent({ kind: "approved", stage: pending.stage, text: `${stageName(pending.stage)} 승인함`, detail: n ? `질문 답변 ${n}건을 다음 단계에 전달` : response.text || "" });
  if (pending.stage === "03-design") applyStagePlan(selectedStages);
  completeStage(pending.stage, enabledStages);
  checkpoint.saveStatus({ pending_approval: null }); // 완료 기록 뒤에 지워야, 그 사이 꺼져도 단계를 다시 실행하지 않음
}

/** 바뀐 문서를 반영할지 사람에게 묻는다 (지금 하던 단계는 끝난 뒤) */
function requestDocChange(changes) {
  const status = checkpoint.loadStatus();
  const pending = {
    id: `DOC-${Date.now()}`,
    files: changes,
    after_stage: status.pending_approval?.stage || status.last_completed_stage || null,
  };
  checkpoint.saveStatus({ pending_doc_change: pending, status: "waiting_for_human", human_wait_reason: "doc_change" });
  addEvent({ kind: "doc_detected", text: `문서 ${changes.map((c) => `${c.name}(${c.kind})`).join(", ")} → 반영 여부 확인 대기` });
  console.log(`\n📄 문서가 바뀌었습니다: ${changes.map((c) => c.name).join(", ")} — 대시보드에서 반영 여부를 정해주세요.`);
}

/** choice: now(바뀐 점만 기획부터 다시) · later(다음 승인 때 다시 묻기) · ignore(반영 안 함) */
function applyDocChoice(pending, choice) {
  const status = checkpoint.loadStatus();
  const names = pending.files.map((f) => f.name).join(", ");
  addEvent({ kind: "doc_choice", text: `문서 변경: ${{ now: "지금 반영", later: "다음 승인 때", ignore: "반영 안 함" }[choice]}`, detail: names });

  if (choice === "ignore") {
    // 새 파일은 앞으로도 읽지 않고, 바뀐 · 지운 파일은 지금 상태를 새 기준으로 삼는다
    const added = pending.files.filter((f) => f.kind === "추가").map((f) => f.name);
    checkpoint.saveStatus({ ignored_files: [...new Set([...(status.ignored_files || []), ...added])] });
    checkpoint.saveStatus({ planned_files: uploadSnapshot(), pending_doc_change: null, doc_change_deferred: null });
    return;
  }
  if (choice === "later") {
    checkpoint.saveStatus({ doc_change_deferred: { version: status.pending_approval?.version || null }, pending_doc_change: null });
    return;
  }
  // 지금 반영: 기획부터 다시 실행하되 바뀐 점만 반영하고, 이미 만든 결과물은 고치기만 한다
  const reached = status.pending_approval?.stage || status.last_completed_stage || "01-planning";
  checkpoint.saveStatus({
    last_completed_stage: null,
    completed_stages: [],
    pending_approval: null,
    pending_fix: null,
    rework_count: 0,
    doc_change_deferred: null,
    planned_files: uploadSnapshot(), // 기획을 다시 실행하기 전까지 같은 변경을 또 묻지 않게
    pending_redo: {
      stage: "01-planning",
      note: `요구사항 문서가 바뀌었습니다 (${pending.files.map((f) => `${f.name}: ${f.kind}`).join(", ")}). 입력의 이전 요구사항을 기준으로 바뀐 점만 반영하세요.`,
    },
    change_note: {
      text: "요구사항 문서가 추가 · 변경되어 바뀐 점만 반영하는 중입니다. 작업 폴더에 이미 만든 결과물이 있으면 새로 만들지 말고, 바뀐 요구사항 · 설계에 해당하는 곳만 고치세요.",
      until: reached,
    },
    pending_doc_change: null,
  });
}

async function waitForDocChoice(pending) {
  const response = await pollUntil(() => {
    const r = readJSON(DOC_CHANGE_RESPONSE_FILE, null);
    return r && r.id === pending.id && ["now", "later", "ignore"].includes(r.choice) ? r : null;
  });
  return response.choice;
}

/** 한 단계를 실행하고 결과에 따라 승인 대기 · 완료 · 수정 · 결정 요청으로 넘긴다 */
async function runAndFinish(stageId, context, note) {
  checkpoint.markRunning(stageId);
  console.log(`\n▶ ${stageId} 실행 중...`);
  addEvent({ kind: "stage_start", stage: stageId, text: `${stageName(stageId)} 시작`, detail: note ? "의견 · 변경 사항을 반영해 다시 만듦" : "" });
  const result = await runWithPmRouting(stageId, context, note);
  if (!result) return; // 사람 결정 대기로 넘어감

  if (result.status === "needs_clarification") {
    saveArtifact(stageId, result);
    const questions = (result.questions || []).map((q) => (typeof q === "string" ? q : q.question));
    requestDecision(stageId, {
      title: `${stageId} — 명확화가 필요한 질문이 있습니다`,
      description: questions.join(" / ") || "에이전트가 진행 전 확인이 필요하다고 응답함",
      classification: "requirement",
      requirementIds: result.requirement_ids || [],
      canProceed: false,
    });
    return;
  }
  if (isFailed(result)) {
    await handleVerifyFailure(stageId, result, context);
    return;
  }
  finishStage(stageId, result, context);
}

/** 다음에 할 일을 하나 처리한다. 모든 진행 상태는 파일에 남으므로 언제 꺼져도 여기서 이어진다.
 *  @returns {Promise<boolean>} 더 할 일이 없으면 false */
async function step(selectedStages, techStack) {
  const enabledStages = activeStages(selectedStages);
  const status = checkpoint.loadStatus();
  const context = { enabledStages, selectedStages, techStack };

  if (status.pending_doc_change) {
    checkpoint.saveStatus({ status: "waiting_for_human", human_wait_reason: "doc_change" });
    const choice = await waitForDocChoice(status.pending_doc_change);
    applyDocChoice(status.pending_doc_change, choice);
    return true;
  }
  if (status.pending_decision) {
    checkpoint.markWaitingForDecision(status.pending_decision);
    const issue = await waitForDecision(status.pending_decision);
    applyDecision(status.pending_decision.stage, issue, context);
    return true;
  }
  if (status.pending_approval) {
    checkpoint.markWaitingForApproval(status.pending_approval);
    const waited = await waitForApproval(status.pending_approval);
    if (waited.type === "doc") requestDocChange(waited.changes);
    else applyApprovalResponse(status.pending_approval, waited.response, selectedStages, enabledStages);
    return true;
  }
  if (status.pending_fix) {
    await runFix(status.pending_fix, context);
    return true;
  }

  // 단계와 단계 사이: 문서가 바뀌었으면 먼저 묻는다 ("다음 승인 때"로 미룬 경우는 승인 대기에서 묻는다)
  const changes = docChanges();
  if (changes.length && !status.doc_change_deferred) {
    requestDocChange(changes);
    return true;
  }

  if (status.pending_redo) {
    const { stage, note } = status.pending_redo;
    await runAndFinish(stage, context, note);
    checkpoint.saveStatus({ pending_redo: null });
    return true;
  }

  const lastOrder = status.last_completed_stage ? stageOrder(status.last_completed_stage) : 0;
  const stageId = enabledStages.find((id) => stageOrder(id) > lastOrder);
  if (!stageId) return false;

  await runAndFinish(stageId, context, null);
  return true;
}

async function main() {
  console.log("=== AI 에이전트 개발 파이프라인 오케스트레이터 ===");
  if (DRY_RUN) {
    console.log("(DRY RUN 모드 — 실제 Claude 호출 없음, 로그인 체크 생략)\n");
  } else {
    const provider = selectedProvider();
    if (provider !== "claude") {
      const msg = `${PROVIDERS[provider]?.name || provider}로 파이프라인을 실행하는 기능은 아직 없습니다. 지금은 Claude Code로만 실행할 수 있습니다.`;
      console.log(`🛑 ${msg}`);
      checkpoint.saveStatus({ status: "error", error: msg });
      return;
    }
    const auth = checkClaudeAuth();
    if (!auth.installed) {
      console.log("🛑 claude 명령을 찾을 수 없습니다. Claude Code CLI가 설치되어 있는지 확인해주세요.");
      checkpoint.saveStatus({ status: "error", error: "claude CLI 미설치" });
      return;
    }
    if (!auth.loggedIn) {
      console.log("🛑 Claude Code에 로그인되어 있지 않습니다. 터미널에서 `claude auth login`을 먼저 실행해주세요.");
      checkpoint.saveStatus({ status: "error", error: "Claude 로그인 필요 (claude auth login)" });
      return;
    }
    console.log("✅ Claude Code 로그인 확인됨.\n");

    console.log("📊 시작 전 현재 토큰 사용량 확인 중 (로컬 세션 로그 기반)...");
    const startUsage = await checkAndSaveUsageOnce();
    if (startUsage.source === "local_session_logs") {
      console.log(
        `   최근 5시간: 입력 ${startUsage.last_5h.input_tokens.toLocaleString()} / 출력 ${startUsage.last_5h.output_tokens.toLocaleString()} 토큰 (${startUsage.last_5h.message_count}건)`
      );
      console.log(
        `   최근 7일: 입력 ${startUsage.last_7d.input_tokens.toLocaleString()} / 출력 ${startUsage.last_7d.output_tokens.toLocaleString()} 토큰 (${startUsage.last_7d.message_count}건)`
      );
      console.log(`   ⚠ 플랜별 정확한 한도가 공개되어 있지 않아 "한도 대비 %"는 계산할 수 없습니다 — 원시 수치입니다.\n`);
    } else {
      console.log(`   ⚠ ${startUsage.note}\n`);
    }
  }

  const enabledStages = loadEnabledStages()
    .slice()
    .sort((a, b) => stageOrder(a) - stageOrder(b));

  try {
    checkModeMatches();
    const techStack = loadTechStack();
    prepareOutputPath(techStack);
    closeInterruptedCall("엔진이 예기치 않게 꺼짐");
    const before = checkpoint.loadStatus();
    const resumed = Boolean(before.last_completed_stage || before.pending_approval || before.pending_decision || before.pending_redo);
    addEvent({
      kind: resumed ? "resume" : "start",
      text: resumed ? "이어서 시작" : "파이프라인 시작",
      detail: `${DRY_RUN ? "데모" : "실제"} 모드 · 단계 ${enabledStages.length}개`,
    });
    while (await step(enabledStages, techStack));
  } catch (err) {
    if (err instanceof UsageLimitError) {
      // 한도 도달 시점에 사용량을 다시 한번 체크해서, 실제 사용 이력 기준으로 리셋 시각을 추정한다
      const usage = await checkAndSaveUsageOnce();
      const windowUsage = err.limitType === "weekly" ? usage.last_7d : usage.last_5h;
      const estimated = new Date(estimateResetAt(err.limitType, windowUsage?.earliest_ts)).getTime();
      const resetAt = new Date(Math.max(estimated, Date.now() + MIN_RESET_WAIT_MS)).toISOString();
      checkpoint.markWaitingForReset(err.limitType, resetAt);
      addEvent({
        kind: "limit",
        text: err.limitType === "weekly" ? "주간 사용 한도 도달 — 엔진을 멈춤" : "5시간 사용 한도 도달 — 자동으로 기다렸다 이어 감",
        detail: `예상 재개: ${resetAt}`,
      });

      if (err.limitType === "weekly") {
        console.log(`\n🛑 주간 사용량 한도 도달. 예상 리셋: ${resetAt}`);
        console.log("주간 캡은 자동 대기하지 않습니다 — 사람 확인 후 다시 실행해주세요.");
        return;
      }

      const waitMs = new Date(resetAt).getTime() - Date.now();
      console.log(`\n⏳ 5시간 세션 한도 도달. 예상 리셋: ${resetAt} (${Math.round(waitMs / 60000)}분 후)`);
      if (waitMs > 0 && waitMs < 6 * 60 * 60 * 1000) {
        console.log("프로세스를 유지한 채 대기합니다. 종료하지 마세요...");
        await new Promise((r) => setTimeout(r, waitMs + 5000));
        console.log("재개합니다.");
        return main(); // 재귀적으로 재개 (체크포인트 기준 이어서 진행됨)
      }
      console.log("대기 시간이 비정상적으로 깁니다. 엔진을 종료합니다 — 리셋 후 수동으로 재실행해주세요.");
      return;
    }
    console.error("❌ 처리 중 예외:", err.message);
    checkpoint.saveStatus({ status: "error", error: err.message });
    addEvent({ kind: "error", text: "엔진이 오류로 멈춤", detail: err.message });
    return;
  }

  checkpoint.saveStatus({ status: "done", current_stage: null });
  const archived = archiveDocs("완료");
  addEvent({ kind: "done", text: "파이프라인 완료", detail: archived ? `문서 보관: ${archived}` : "" });
  console.log("\n🎉 파이프라인 완료.");
}

main().catch((err) => {
  console.error("치명적 오류:", err);
  process.exit(1);
});
