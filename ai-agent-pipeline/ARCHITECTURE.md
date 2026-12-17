# 설계 방식 · 구조도 · 기술 스택

## 1. 전체 구조도

```
┌─────────────────────────────┐        ┌──────────────────────────────────────┐
│   Next.js 대시보드 (dashboard)  │        │   오케스트레이터 엔진 (engine)            │
│                              │        │   — 독립 Node.js 프로세스               │
│  app/page.tsx (탭 4개)         │        │                                      │
│   01 프로젝트                   │        │  orchestrator.js  (13단계 순차 실행,     │
│      (설정 · 진행 · 승인 · 결정 ·  │        │   전 단계 runWithPmRouting으로 통합)     │
│       문서 변경 · CTO 한 화면)     │        │    ├─ agents/*.js  (역할별 호출)        │
│      components/project/*.tsx │        │    ├─ lib/checkpoint.js (재개 지점)     │
│   02 이슈 히스토리 (보기 전용)     │        │    ├─ lib/events.js · usageLog.js      │
│   03 지식 베이스                 │        │    ├─ lib/reportDocs.js (사람용 문서)   │
│   04 설계 원칙                  │        │    ├─ lib/aiProviders.js (실행 AI)     │
│                              │        │    └─ lib/claudeClient.js (CLI 호출)    │
│                              │        └──────────────────────────────────────┘
│  app/api/*/route.ts           │                        │
│   (얇은 API — 조회/승인/설정)      │                        │
│  lib/engineBridge.ts          │  ─── engine/lib/*.js를 직접 require() (중복 제거)
└──────────────┬───────────────┘                        │
               │              둘 다 아래 파일만 보고 상태를 주고받음
               ▼                                          ▼
        ┌───────────────────────────────────────────────────────┐
        │                     state/  (파일 기반 공유 상태)          │
        │  pipeline_status.json (엔진 전용) · agent_selection.json │
        │  (대시보드 전용, 경합조건 방지로 분리) · approvals.json      │
        │  tech_stack.json · uploads/ · agents/*.history/.status   │
        │  issues/issue_history.json · knowledge/patterns.json     │
        │  usage.json · engine.log · engine.pid.json               │
        │  events.json · usage_log.json · ai_provider.json         │
        │  doc_change_response.json                                │
        └───────────────────────────────────────────────────────┘
```

**핵심 원칙: 대시보드와 엔진은 파일을 통해서만 대화합니다.** 서로 직접 함수를 호출하거나 소켓으로
묶여있지 않습니다 — 그래서 엔진이 5시간을 대기하는 동안 대시보드를 껐다 켜도, 새로고침해도 전혀
문제가 없습니다.

**단, 코드(로직)는 engine/lib에만 두고 대시보드가 그걸 재사용합니다.** `dashboard/lib/engineBridge.ts`가
`engine/lib/claudeClient.js`, `usageMonitor.js`, `authCheck.js` 등을 경로로 직접 불러옵니다. 일반 `require()`는 Next.js 번들러가 가로채
실패하므로 `__non_webpack_require__`를 씁니다.
(예전엔 대시보드가 이 로직들을 따로 복제해서 갖고 있었는데, 한쪽만 고치고 반대쪽을 깜빡하는 문제가
실제로 있었어서 — 시니어 리뷰 후 이렇게 정리했습니다.)

---

## 2. 왜 이렇게 나눴는가 (기술 스택 선택 근거)

### 2-1. Next.js를 골랐지만, 대시보드와 엔진은 반드시 분리

Next.js의 API Routes만으로는 "5시간 동안 대기했다가 자동으로 재개하는 백그라운드 루프"를 안전하게
운영할 수 없습니다:
- API 라우트는 요청-응답 모델에 최적화되어 있어, 그 안에서 몇 시간을 붙잡고 있으면 개발 중
  핫 리로드(코드 저장 시 서버 재시작)에 의해 진행 중이던 루프가 그대로 죽어버립니다.
- 그래서 **오케스트레이터 엔진(engine/orchestrator.js)은 Next.js 밖의 완전히 독립된 Node.js
  프로세스**로 분리했습니다. 대시보드의 "①번 탭 → 파이프라인 시작" 버튼은 이 엔진 프로세스를
  `child_process.spawn(..., {detached: true})`로 직접 띄우고(`app/api/engine/start/route.ts`),
  그 뒤로는 파일(state/)로만 소통합니다.

### 2-2. React(Vite) 대신 Next.js를 고른 이유

React만 쓰면 "얇은 API 계층"을 위해 Express 서버를 별도로 하나 더 구성해야 합니다. Next.js는
API Routes가 그 역할을 내장하고 있어서, **화면 + API가 하나의 프로젝트로 통합**되고 관리할
코드베이스가 하나 줄어듭니다. (SSR/SEO 등 Next.js의 다른 강점은 로컬 1인 도구 특성상 크게
활용되지 않지만, 이 프로젝트 규모에서 단점이라 할 정도는 아닙니다.)

### 2-3. DB 대신 파일(JSON) 기반 상태

- 로컬에서 혼자 쓰는 도구 규모에서는 DB를 둘 필요가 없다고 판단했습니다.
- 체크포인트/이슈 로그/지식 베이스 전부 `state/` 아래 JSON 파일로 저장하고,
  `engine/lib/atomicFile.js`가 "임시파일에 쓰고 rename" 방식으로 원자적 쓰기를 보장해
  프로세스가 죽어도 파일이 반쪽으로 남지 않게 했습니다.
- **주의**: `enabled_stages`(에이전트 선택)는 `pipeline_status.json`(엔진이 진행상태를 계속 갱신)과
  분리해서 `agent_selection.json`이라는 별도 파일에 둡니다. 처음엔 한 파일에 같이 뒀었는데,
  대시보드와 엔진이 동시에 같은 파일을 read-modify-write하면서 한쪽 변경이 유실되는 경합 조건이
  있어서 시니어 리뷰 후 분리했습니다.
- 나중에 프로젝트 수가 많아지고 검색/필터링이 무거워지면, `knowledgeBase.js` 하단 주석에
  적어둔 것처럼 벡터DB로 이관하는 경로를 열어뒀습니다.

### 2-4. .NET 등 다른 백엔드 프레임워크를 쓰지 않은 이유

프론트(Next.js/React)와 백엔드(Node.js 엔진)를 **같은 언어(JavaScript/TypeScript)**로
통일해서, 타입/인터페이스를 공유하기 쉽고 유지보수 부담을 줄였습니다. 이 프로젝트 규모에서
다른 언어 스택을 섞을 이유가 없습니다.

---

## 3. 자율 해결 우선 원칙 (Tier) 구현 위치

- `engine/prompts/pm.md` — PM 에이전트의 판단 기준을 텍스트로 정의
- `engine/agents/pm.js` → `classifyFailure()` — 실패를 Tier 1/2/3로 분류
- `engine/orchestrator.js` → `runWithPmRouting()` — Tier에 따라 재시도/가정후진행/사람에스컬레이션 분기
- **모든 단계**(역할 12개, 실행 단계 13개 — PM은 단계가 아니고 개발은 DB/백엔드/프론트로 나뉨)가 이 함수를 거칩니다.
- Tier 1: 실패 내용을 전달해 다시 실행 (최대 횟수는 `pipeline.config.json`의 `retry.tier1MaxRetries`)
- Tier 2: `issue_history`에 `resolved`로 기록 후 계속 진행. **리뷰 · 테스트 · 보안 실패에는 쓰지 않습니다.**
- Tier 3: `issue_history`에 `pending`으로 기록하고, 이슈 히스토리 탭의 결정을 시간 제한 없이 기다립니다.
- **리뷰 · 테스트 실패** → `handleVerifyFailure()`가 개발로 되돌리고, `runFix()`가 고친 뒤 리뷰부터 다시 진행합니다.
  `retry.escalateAfterConsecutiveFailures`번 연속 실패하거나 PM이 설계/요구사항 문제로 보면 사람에게 넘깁니다.
  보안 실패는 항상 사람에게 갑니다. 설계 · 기획 단계로 자동으로 되돌리는 기능은 아직 없습니다.
- `needs_clarification` 상태(기획 에이전트가 질문이 있을 때)도 별도로 감지해서 사람에게 escalate합니다.

---

## 4. 사용량(토큰) 소진 대응 구현 위치

- `engine/lib/usageMonitor.js` — `/usage` 명령은 헤드리스 모드에서 작동하지 않는다는 걸 공식 문서로
  확인했기 때문에, `~/.claude/projects/**/*.jsonl` 로컬 세션 로그를 직접 파싱해서 최근 5시간/7일
  실제 토큰 사용량(원시 수치)을 계산합니다. 플랜별 정확한 한도가 공개되어 있지 않아 "%"는 기본적으로
  표시하지 않지만, `CLAUDE_CODE_OAUTH_TOKEN` 환경변수가 있으면 비공식 API로 %도 추가 조회합니다.
- `engine/lib/claudeClient.js` → `UsageLimitError` — CLI 응답에서 한도 도달 감지 시 특수 에러로 전달
- `engine/orchestrator.js` → `main()`의 catch 블록 — 5시간 캡이면 프로세스를 유지한 채 대기 후 자동
  재개(실제 사용 이력의 가장 오래된 시점을 기준으로 리셋 시각 추정), 주간 캡이면 자동 대기하지 않고
  사람에게 알리도록 분기
- 대시보드는 `dashboard/lib/engineBridge.ts`를 통해 이 파일의 함수를 그대로 재사용합니다
  (별도 복제 없음).

## 5. 이슈 히스토리 / 지식 베이스 / CTO 대화 구현 위치

- `engine/lib/issueLog.js` — 자동해결/사람결정대기/사람결정완료 3가지 상태로 기록
- `engine/lib/knowledgeBase.js` — 사람이 승인한 패턴만 저장하는 `addPattern()`이 정의되어 있으나,
  **아직 실제로 호출하는 곳이 없어 지식 베이스 탭은 항상 비어있습니다** (README 7번 섹션 참고 — 다음에
  붙일 기능 1순위).
- `dashboard/components/IssueHistoryTab.tsx`, `KnowledgeBaseTab.tsx` — 각각의 화면
- `dashboard/app/api/cto/route.ts` — CTO 에이전트 실제 대화. `engine/prompts/cto.md`를 시스템
  프롬프트로 쓰고, 상태 요약 카드 + 대기 이슈를 컨텍스트로 넣어 `engineBridge`를 통해
  `engine/lib/claudeClient.js`의 `callText()`(일반 텍스트 모드)를 호출합니다. "더 자세히" 요청 시에만
  해당 에이전트 원본 히스토리 최근 6턴을 추가로 넣습니다. 로그인 안 됐거나 CLI 없으면 명확한 안내
  메시지로 응답합니다.

## 6. 기술 스택 설정 / 기존 프로젝트 수정 모드 구현 위치

- `dashboard/app/api/techstack/route.ts`, `state/tech_stack.json` — 언어·프레임워크·프로젝트유형·
  UI프레임워크·ORM·출력위치(`output_path`)·참고코드경로(`reference_paths`, 배열)·프로젝트모드
  (`project_mode`: "new" | "existing")를 저장
- `engine/orchestrator.js` → `prepareOutputPath()` — `project_mode`가 "new"면 `output_path`를
  미리 생성, "existing"이면 실제 존재하는지 검증(없으면 에러로 중단, 실수로 빈 폴더에 새로 만들어버리는
  사고 방지)
- `engine/agents/design.js`, `pl.js`, `dev.js` — `project_mode`가 "existing"이면 "기존 구조를 먼저
  읽고 최소 범위로만 수정하라"는 지침을, 언어/프레임워크가 비어있으면 "폴더 안 파일을 보고 스스로
  판단하라"는 지침을, `reference_paths`가 있으면 "스타일 참고용, 수정 금지" 지침을 프롬프트에 추가
- `engine/lib/runAgentStage.js` — **모든 단계**에서 `output_path`를 Claude Code의 작업 디렉토리(cwd)로 지정합니다.
  업로드 파일은 `--add-dir`로, 참고 코드 경로는 읽기 규칙으로만 엽니다.

### 필요 없는 단계 자동 제외

- `engine/prompts/design.md`, `engine/config/schemas.js` — 설계 에이전트가 `stage_plan`(단계마다 needed · reason)을 함께 낸다.
- `orchestrator.js` → `applyStagePlan()` — 설계가 승인되면 계획 원본을 `pipeline_status.json`의 `approved_stage_plan`에 저장한다.
  `step()`은 매번 `activeStages()`에서 현재 선택 · 체크박스로 다시 계산해(`engine/lib/stagePlan.js`, 대시보드 승인 카드도 같은 함수)
  건너뛸 단계를 빼고 진행하며, 화면 표시용으로 `auto_skipped`에 남긴다. 건너뛸 수 있는 단계는 `pipeline.config.json`의
  `autoSkip.skippableStages`뿐이며, 개발 단계는 최소 1개 남긴다. `agent_selection.json`의 `auto_skip: false`로 끈다.

### 산출물 저장과 재개

- `engine/lib/artifacts.js` — 단계가 끝나면 `state/artifacts/<단계>.json`에 버전과 함께 저장하고, 다음 단계는 메모리가
  아니라 이 파일에서 읽습니다. 에이전트에게는 사본(`state/handoff/`)의 경로만 넘깁니다(명령줄 길이 제한).
- `orchestrator.js` → `step()` — 할 일을 하나씩 처리하며 `pending_approval`, `pending_decision`, `pending_fix`를
  `pipeline_status.json`에 남깁니다. 언제 꺼져도 같은 자리에서 이어집니다. 사람의 결정은 `decisions`에 쌓아 두고,
  그 단계를 다시 실행할 때마다 모두 전달합니다(호출마다 새 세션이라 이전 답을 기억하지 못함).

### 사람의 승인 · 의견 · 문서 변경 (프로젝트 탭)

- 승인 횟수: `agent_selection.json`의 `approval_level`(3 · 2 · 1) → `pipeline.config.json`의 `approvalLevels`가 승인 받을 체크포인트를 정한다.
  `orchestrator.js`의 `approvalRequired()`가 이를 보고, 승인하지 않는 단계는 `approval_skipped` 기록만 남기고 넘어간다.
- 승인 응답: `approvals.json`의 `{ <체크포인트>: { version, action, text, answers } }`(`/api/approve`). `action: "feedback"`이면
  `pending_redo`로 같은 단계를 다시 실행하고, 답 · 의견은 `human_notes`에 쌓여 이후 모든 단계 입력(`buildInputs`)에 들어간다.
  기획을 다시 실행할 때는 이전 요구사항(`previous_requirements`)도 넘겨 바뀐 점만 고치게 한다.
- 문서 버전: `completeStage` 전에 `recordDocVersion()`이 `doc_versions[단계] = { n, changes }`를 남긴다. 바뀐 점은
  `engine/lib/docDiff.js`가 요구사항 · API · 테이블 · 화면을 비교해 만든다(AI 호출 없음).
- 문서 변경: 기획 단계에서 `planned_files`(이름 · 크기 · 수정 시각)를 찍어 두고, 단계 사이와 승인 대기 중에 `docChanges()`로 비교한다.
  바뀌면 `pending_doc_change`를 남기고 `doc_change_response.json`(`/api/docchange`)을 기다린다. now = 기획부터 다시(`pending_redo` +
  `change_note`: 이미 만든 결과물은 필요한 곳만 고치라는 지시를 따라잡을 때까지 모든 단계에 붙임), later = `doc_change_deferred`(다음 승인 때 다시 묻기),
  ignore = `ignored_files`에 추가.
- 결정의 "설계로 돌아가기"(`back_to_design`): 설계 직전으로 되감고 설계를 `pending_redo`로 다시 실행, 실패했던 단계까지 `change_note`를 붙인다.
- 진행 기록: `engine/lib/events.js` → `state/events.json`(최대 500건). 프로젝트 탭의 진행 기록과 CTO 자동 알림이 이 파일을 쓴다.
  CTO 자동 알림은 `components/project/shared.ts`의 `ctoMessage()`가 정해진 문구로 바꾼 것으로, AI를 부르지 않는다.
- 사용량 기록: `engine/lib/usageLog.js` → `state/usage_log.json`(호출마다 단계 · 모델 · 토큰 · 시간). 데모 모드도 0으로 남긴다.

### 사람이 읽는 문서

- `engine/lib/reportDocs.js` — 산출물로 기획서 · 설계서 · 납품/결과/변경 보고서 · 사용량 보고서 · 이슈 기록을 만들고 HTML · Markdown으로 바꾼다.
- `engine/lib/designDoc.js` — 설계서의 기능 상세 · 화면 시안 · API · 테이블을 만든다. 시안은 AI가 답한 화면 구성을 값 이스케이프 후 그린다. 데모 예시는 `demoDesign.js`.
- `engine/lib/usageLog.js` · `usageReport.js` — 모든 AI 호출의 토큰 · 시간 · 환산 비용 · 실패 이유를 기록하고, 진행 기록과 합쳐 사용량 보고서를 만든다. 엔진과 대시보드는 기록 파일을 나눠 동시에 써도 사라지지 않게 했다.
  대시보드 `/api/doc/[kind]`(새 탭 · HTML 저장 · MD 저장 · 인쇄)와 엔진(완료 시 `archive()`로 결과물 폴더 `docs/ai-pipeline/<시각>/`에 보관)이 같은 모듈을 쓴다.
  초기화(`/api/engine/reset`)도 지우기 전에 보관한다.
- 보고서 종류는 `orchestrator.js`의 `reportKind()`: 기존 프로젝트 모드 → change, 문서화 단계가 꺼진 구성(빠른 프로토타입) → short, 그 외 → full.
  `agents/delivery.js`가 종류를 프롬프트에 넣고, `schemas.js`의 delivery 형식이 종류별 필드를 받는다.

### 실행 AI 선택 · 로그인

- `engine/lib/aiProviders.js` — Claude Code · Codex · Gemini의 명령, 로그인 상태 확인 명령(종료 코드만 봄), 로그인 방법별 명령을 고정값으로 둔다.
  `/api/ai`(목록 · 선택 · 연결 확인), `/api/ai/login`(로그인 명령 실행 · 주소와 기기 코드만 꺼내 보여 줌 · 취소 시 기록 삭제).
  토큰은 각 CLI가 저장하며 이 코드는 읽지 않는다. 선택은 `state/ai_provider.json`.
- 실제 실행은 Claude Code만 된다(엔진이 `--json-schema` 등 claude 전용 옵션을 씀). 다른 AI를 고르면 시작 버튼 · 엔진이 실제 모드를 막는다.

## 7. 헤드리스 모드 권한과 응답 형식

- 공식 문서 기준으로 헤드리스(`-p`) 모드에서 미리 허용하지 않은 도구 호출은 **거부**됩니다(멈추지 않음).
- `pipeline.config.json` → `permissions` — 파일을 만드는 역할은 `acceptEdits`, 나머지는 `dontAsk`(읽기만).
  개발 · 테스트 역할만 `allowedCommands`의 명령을 실행할 수 있습니다. 보안 역할은 `exactCommands`에 적힌 취약점 검사 명령만 적힌 그대로 실행합니다.
- `engine/config/schemas.js` — 역할별 응답 형식을 `--json-schema`로 강제합니다. CLI 출력은 봉투이므로
  `claudeClient.js`의 `callAgent()`가 `structured_output`에서 답을 꺼내며, 상태값이 없으면 실패로 처리합니다.
- 한도 문구 검사는 CLI가 **오류로 끝났을 때만** 합니다. 단일 호출은 최대 15분입니다(`CallTimeoutError`).
- **아직 검증 안 됨**: 위 내용은 가짜 Claude로만 확인했습니다. 실제 호출 확인이 필요합니다.

---

## 8. 확장 아이디어 (지금 다음 단계)

- 대시보드가 파일을 폴링(10~15초 간격)하는 대신, 엔진이 상태 변경 시 로컬 WebSocket으로 즉시 알리게
  하면 더 실시간처럼 느껴집니다.
- `knowledgeBase.js`의 `addPattern()`을 실제로 호출하는 흐름 만들기 (예: 납품 단계 완료 후 "이번
  프로젝트에서 배운 점을 지식베이스에 남기겠습니까" 확인 절차) — 지금은 이 연결이 아예 없습니다.
- `knowledgeBase.js`의 키워드 매칭 검색을 임베딩 기반 유사도 검색(벡터DB)으로 교체.
- 프로젝트 간 격리(여러 프로젝트 동시 진행) — 지금은 `state/` 하나가 프로젝트 하나만 처리 가능한
  구조라, 프로젝트별로 state 폴더를 분리하는 작업이 필요합니다.
- Electron으로 감싸서 아이콘 클릭 한 번으로 대시보드+엔진이 함께 뜨는 데스크톱 앱으로 패키징.
