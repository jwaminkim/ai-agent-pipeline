const { runAgentStage } = require("../lib/runAgentStage");

async function run({ inputs, techConstraints, note }) {
  const userPrompt = `현재 작업 폴더의 변경사항을 기술스택 준수 여부·보안·컨벤션 관점에서 체크리스트로 검토하세요. 변경된 파일은 입력 파일의 목록을 보고 직접 열어서 확인하세요.\n기술제약: ${JSON.stringify(techConstraints)}`;
  const result = await runAgentStage({ agentName: "review", role: "review", userPrompt, inputs, note, techConstraints });
  const failedItems = Object.entries(result.checklist || {}).filter(([, value]) => value === "fail").map(([name]) => name);
  if (result.status === "pass" && failedItems.length) {
    return { ...result, status: "fail", detail: `통과라고 응답했지만 실패 항목이 있음: ${failedItems.join(", ")}. ${result.detail || ""}`.trim() };
  }
  return result;
}

module.exports = { run };
