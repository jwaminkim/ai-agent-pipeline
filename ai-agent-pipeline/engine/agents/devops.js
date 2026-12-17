const { runAgentStage } = require("../lib/runAgentStage");

async function run({ inputs, techConstraints, note }) {
  const userPrompt = `CI/CD 구성, 배포, 모니터링/롤백 준비를 진행하세요. 대상은 현재 작업 폴더의 프로젝트입니다.`;
  return runAgentStage({ agentName: "devops", role: "devops", userPrompt, inputs, note, techConstraints });
}

module.exports = { run };
