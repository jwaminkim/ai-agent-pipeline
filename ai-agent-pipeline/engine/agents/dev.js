const { runAgentStage } = require("../lib/runAgentStage");

const PART_INSTRUCTIONS = {
  db: "당신은 db 파트를 담당하는 개발 에이전트입니다. 입력 파일의 인터페이스 계약과 아래 기술 스택을 기준으로 코드를 작성하세요.",
  backend: "당신은 backend 파트를 담당하는 개발 에이전트입니다. 입력 파일의 인터페이스 계약과 아래 기술 스택을 기준으로 코드를 작성하세요.",
  frontend: "당신은 frontend 파트를 담당하는 개발 에이전트입니다. 입력 파일의 인터페이스 계약과 아래 기술 스택을 기준으로 코드를 작성하세요.",
  fix:
    "리뷰 또는 테스트에서 실패가 나왔습니다. 입력 파일의 실패 내용을 읽고 원인이 되는 코드를 고치세요. " +
    "실패와 관계없는 코드는 바꾸지 말고, 통과시키려고 테스트를 지우거나 약하게 만들지 마세요.",
};

/** part: "db" | "backend" | "frontend" | "fix"(리뷰·테스트 실패 수정)
 *  stageId · isLast: 작업 배분(work_split)에서 자기 몫을 찾고, 배분이 없을 때 README를 누가 만들지 정하는 데 쓴다 */
async function run({ part, inputs, techConstraints, note, stageId, isLast }) {
  const outputPath = techConstraints?.output_path;
  const isExisting = techConstraints?.project_mode === "existing";

  const noTechSpecified = !techConstraints?.language && !techConstraints?.framework;
  let outputNote;
  if (outputPath && isExisting) {
    outputNote =
      `\n\n이 프로젝트의 작업 디렉토리는 기존 프로젝트 ${outputPath} 로 설정되어 있습니다 (Claude Code가 이 폴더를 기준으로 실행됨).\n` +
      `**먼저 이 폴더의 기존 파일 구조·코딩 컨벤션·네이밍 규칙을 확인**하고, 그 스타일을 그대로 따라서 필요한 부분만 수정하세요. ` +
      `관련 없는 기존 코드는 건드리지 마세요. 커밋은 하지 마세요 — 사람이 diff를 확인하고 직접 커밋합니다.` +
      (noTechSpecified ? ` 언어/프레임워크가 지정 안 됐으니 폴더 안 실제 파일들을 보고 스스로 판단하세요.` : "");
  } else if (outputPath) {
    outputNote = `\n\n이 프로젝트의 작업 디렉토리는 이미 ${outputPath} 로 설정되어 있습니다 (Claude Code가 이 폴더를 기준으로 실행됨). 이 폴더 기준 상대경로로 파일을 생성/수정하세요 — 이 폴더 밖에는 아무것도 만들지 마세요.`;
  } else {
    outputNote = "\n\n(⚠ 프로젝트 생성 위치가 지정되지 않아 임시 작업 디렉토리에서 실행됩니다 — 대시보드 '① 프로젝트 시작' 탭에서 output_path를 먼저 설정하세요.)";
  }

  const refPaths = techConstraints?.reference_paths || [];
  const refNote = refPaths.length
    ? `\n\n**참고 코드 레퍼런스** (스타일 · 패턴만 참고, 이 경로 자체는 수정하지 말 것):\n${refPaths.map((p) => `- ${p}`).join("\n")}`
    : "";
  const ownNote = stageId
    ? `\n\n당신의 단계는 ${stageId}입니다. 인터페이스 계약 파일의 work_split에서 이 단계의 항목을 모두 만드세요. ` +
      `work_split이 없으면 이 파트의 코드와 단위 테스트${isLast ? ", README(설치 · 실행 · 테스트 방법)" : ""}를 만드세요.`
    : "";
  const userPrompt = `${PART_INSTRUCTIONS[part]}${ownNote}\n기술 스택: ${JSON.stringify(techConstraints)}${outputNote}${refNote}`;
  return runAgentStage({ agentName: `dev-${part}`, role: "dev", userPrompt, inputs, note, techConstraints });
}

module.exports = { run };
