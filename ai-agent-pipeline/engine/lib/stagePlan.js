/**
 * 설계 에이전트의 단계 계획(stage_plan)으로 실제로 건너뛸 단계를 계산한다.
 * 엔진(orchestrator.js)과 대시보드(설계 승인 카드 미리보기)가 같은 함수를 써서 화면과 실제 동작이 어긋나지 않게 한다.
 *
 * 승인된 계획 원본은 그대로 저장해 두고 매번 현재 선택 · 체크박스로 다시 계산한다
 * — 승인 뒤에 체크박스를 끄거나 선택을 바꿔도 다음 실행부터 반영되도록.
 */
const CONFIG = require("../config/pipeline.config.json");

const DEV_STAGES = ["05-dev-db", "05-dev-be", "05-dev-fe"];

/** 같은 단계가 여러 번 나오면 하나로 합친다. 하나라도 needed:true면 실행 (애매하면 실행한다는 원칙) */
function normalizePlan(plan) {
  const byStage = new Map();
  for (const p of Array.isArray(plan) ? plan : []) {
    if (!p || !CONFIG.autoSkip.skippableStages.includes(p.stage)) continue;
    const prev = byStage.get(p.stage);
    if (!prev || (p.needed && !prev.needed)) byStage.set(p.stage, { stage: p.stage, needed: Boolean(p.needed), reason: p.reason || "" });
  }
  return CONFIG.autoSkip.skippableStages.filter((id) => byStage.has(id)).map((id) => byStage.get(id));
}

/**
 * @returns {{stage, needed, reason, skip, note}[]} skip이 true인 단계만 건너뛴다. note는 needed:false인데 실행하는 이유
 */
function evaluatePlan(plan, { selectedStages, autoSkip }) {
  const items = normalizePlan(plan).map((p) => {
    if (p.needed) return { ...p, skip: false, note: null };
    if (!autoSkip) return { ...p, skip: false, note: "자동 제외를 꺼 둠" };
    if (!selectedStages.includes(p.stage)) return { ...p, skip: false, note: "선택하지 않은 단계" };
    return { ...p, skip: true, note: null };
  });
  const selectedDev = selectedStages.filter((id) => DEV_STAGES.includes(id));
  const allDevSkipped = selectedDev.length && selectedDev.every((id) => items.some((p) => p.stage === id && p.skip));
  if (allDevSkipped) {
    // 개발 단계를 모두 빼면 만들 에이전트가 없으므로 개발 단계는 실행한다
    for (const p of items) if (DEV_STAGES.includes(p.stage)) Object.assign(p, { skip: false, note: "개발 단계는 최소 1개 실행" });
  }
  return items;
}

module.exports = { normalizePlan, evaluatePlan };
