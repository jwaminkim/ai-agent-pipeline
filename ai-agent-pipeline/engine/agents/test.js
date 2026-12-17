const { runAgentStage } = require("../lib/runAgentStage");

/** kind: "unit" | "e2e" */
async function run({ kind, inputs, techConstraints, note }) {
  const userPrompt = `${kind === "unit" ? "단위" : "통합/E2E"} 테스트를 작성하고 실제로 실행한 뒤, 실행 로그와 커버리지를 evidence로 제출하세요. 대상은 현재 작업 폴더의 프로젝트입니다. 명령을 실행하지 못했으면 pass로 보고하지 말고 fail로 응답하고 이유를 detail에 적으세요.`;
  const result = await runAgentStage({ agentName: `test-${kind}`, role: "test", userPrompt, inputs, note, techConstraints });
  if (result.status === "pass" && result.evidence?.build_success === false) {
    return { ...result, status: "fail", detail: `통과라고 응답했지만 빌드가 실패함. ${result.detail || ""}`.trim() };
  }
  return result;
}

module.exports = { run };
