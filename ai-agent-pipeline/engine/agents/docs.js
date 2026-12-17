const { runAgentStage } = require("../lib/runAgentStage");

async function run({ inputs, techConstraints, note }) {
  const userPrompt = `README, API 문서, 배포 가이드, 요구사항 추적 매트릭스를 작성하세요. 대상은 현재 작업 폴더의 프로젝트입니다.`;
  return runAgentStage({ agentName: "docs", role: "docs", userPrompt, inputs, note, techConstraints });
}

module.exports = { run };
