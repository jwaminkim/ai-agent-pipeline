const { runAgentStage } = require("../lib/runAgentStage");

const KIND_LABEL = { full: "납품 보고서", short: "결과 보고서", change: "변경 보고서" };

/** reportKind: "full" | "short" | "change" — 프리셋 · 프로젝트 모드에 따라 오케스트레이터가 정한다 */
async function run({ inputs, techConstraints, note, reportKind = "full" }) {
  const userPrompt =
    `보고서 종류: ${reportKind} (${KIND_LABEL[reportKind]})\n` +
    `입력 파일과 현재 작업 폴더의 결과물을 확인해 위 종류의 보고서 내용을 만드세요. ` +
    `프롬프트에 정해진 형식의 항목을 채우고, 확인하지 못한 내용은 지어내지 마세요.`;
  return runAgentStage({ agentName: "delivery", role: "delivery", userPrompt, inputs, note, techConstraints });
}

module.exports = { run, KIND_LABEL };
