const { runAgentStage } = require("../lib/runAgentStage");

async function run({ inputs, techConstraints, note }) {
  const userPrompt = `현재 작업 폴더의 프로젝트에 대해 취약점, 인증/인가, 민감정보 노출, 의존성 라이선스를 검토하세요.`;
  return runAgentStage({ agentName: "security", role: "security", userPrompt, inputs, note, techConstraints });
}

module.exports = { run };
