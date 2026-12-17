/**
 * 역할별 응답 형식 (claude CLI의 --json-schema로 강제)
 * prompts/<role>.md의 "출력 (JSON)"과 필드 이름을 맞춘다 — 한쪽을 바꾸면 다른 쪽도 바꿀 것.
 */
const CONFIG = require("./pipeline.config.json");
const str = { type: "string" };
const strings = { type: "array", items: str };
const anyObject = { type: "object" };
const oneOf = (...values) => ({ type: "string", enum: values });
const object = (required, properties) => ({ type: "object", required, properties });

// 설계서의 기능 상세 (lib/designDoc.js가 문서로 그린다)
const feature = object(["id", "name", "summary", "requirement_ids", "flow", "exceptions", "acceptance"], {
  id: str,
  name: str,
  summary: str,
  users: str,
  precondition: str,
  result: str,
  requirement_ids: strings,
  screens: strings,
  apis: strings,
  tables: strings,
  flow: strings,
  inputs: { type: "array", items: object(["name", "rule"], { name: str, type: str, required: { type: "boolean" }, rule: str, error: str }) },
  rules: strings,
  exceptions: { type: "array", items: object(["case", "handling"], { case: str, handling: str }) },
  acceptance: strings,
});
// 화면 시안: 영역(layout)마다 들어가는 요소. 그림은 엔진이 그린다 (AI가 HTML을 쓰지 않음)
const screenElement = object(["type"], {
  type: oneOf("heading", "text", "input", "password", "textarea", "select", "date", "search", "checkbox", "radio", "button", "link", "table", "list", "cards", "tabs", "image", "chart", "alert"),
  label: str,
  value: {}, // 글자 · 숫자 · 참거짓 · 여러 개
  placeholder: str,
  options: strings,
  columns: strings,
  rows: { type: "array" },
  primary: { type: "boolean" },
  width: oneOf("full", "half", "third", "auto"),
  description: str,
  action: str,
});
const screen = object(["name", "purpose", "layout", "requirement_ids"], {
  name: str,
  path: str,
  purpose: str,
  device: oneOf("desktop", "mobile"),
  requirement_ids: strings,
  layout: {
    type: "array",
    items: object(["area", "position", "elements"], {
      area: str,
      position: oneOf("header", "sidebar", "main", "aside", "footer", "modal"),
      elements: { type: "array", items: screenElement },
    }),
  },
  links: { type: "array", items: object(["when", "to"], { when: str, to: str }) },
  states: { type: "array", items: object(["name", "description"], { name: str, description: str }) },
});

module.exports = {
  planning: object(["status", "requirement_ids", "assumptions", "questions"], {
    status: oneOf("completed", "needs_clarification", "failed"),
    requirement_ids: strings,
    output: object(["requirements"], {
      requirements: {
        type: "array",
        items: object(["id", "title", "description", "source"], {
          id: str,
          title: str,
          description: str,
          priority: str,
          // 이 요구사항이 나온 곳 — 기획서에서 사람이 원문과 대조할 수 있게 한다
          source: object(["file"], { file: str, location: str, quote: str }),
        }),
      },
    }),
    assumptions: strings,
    // 사람에게 물을 질문과, 답을 받지 못하면 따를 가정
    questions: { type: "array", items: object(["question", "assumption"], { question: str, assumption: str }) },
    excluded: strings, // 문서에 없어서 요구사항에 넣지 않은 것 (사람이 빠진 것을 알아챌 수 있게)
    sources_used: strings,
    detail: str,
  }),
  design: object(["status", "output", "requirement_ids", "assumptions", "stage_plan"], {
    status: oneOf("completed", "needs_clarification", "failed"),
    requirement_ids: strings,
    output: object(["architecture", "features", "screens", "api_spec", "db_schema"], {
      architecture: str,
      // 구조 그림용: 구성요소 (예: 브라우저 / 서버 / DB)
      components: { type: "array", items: object(["name", "role"], { name: str, role: str, tech: str }) },
      permissions: { type: "array", items: object(["role", "can"], { role: str, can: strings, cannot: strings }) },
      features: { type: "array", items: feature },
      screens: { type: "array", items: screen },
      api_spec: anyObject, // 값의 형식은 prompts/design.md
      db_schema: anyObject,
      common_rules: { type: "array", items: object(["area", "rule"], { area: str, rule: str }) },
    }),
    // 건너뛸 수 있는 단계마다 이 프로젝트에 할 일이 있는지 (설계 승인 후 needed:false인 단계는 실행하지 않음)
    stage_plan: {
      type: "array",
      items: object(["stage", "needed", "reason"], {
        stage: oneOf(...CONFIG.autoSkip.skippableStages),
        needed: { type: "boolean" },
        reason: str,
      }),
    },
    assumptions: strings,
    questions: strings,
    confidence: oneOf("high", "medium", "low"),
    open_issues: strings,
    sources_used: strings,
    detail: str,
  }),
  pl: object(["status", "interface_contract", "work_split", "assumptions"], {
    status: oneOf("completed", "failed"),
    interface_contract: object(["api_spec", "data_model"], { api_spec: anyObject, data_model: anyObject }),
    dev_order: strings,
    work_split: { type: "array", items: object(["stage", "items"], { stage: oneOf("05-dev-db", "05-dev-be", "05-dev-fe"), items: strings }) },
    assumptions: strings,
    detail: str,
  }),
  dev: object(["status", "files_changed"], {
    status: oneOf("completed", "failed"),
    requirement_ids: strings,
    files_changed: strings,
    based_on_design_version: str,
    assumptions: strings,
    evidence: anyObject,
    detail: str,
  }),
  review: object(["status", "checklist", "detail"], {
    status: oneOf("pass", "fail"),
    checklist: anyObject,
    detail: str,
  }),
  test: object(["status", "evidence", "detail"], {
    status: oneOf("pass", "fail"),
    evidence: object(["build_success"], { type: str, coverage: { type: "number" }, build_success: { type: "boolean" }, lint_errors: { type: "number" }, log: str }),
    failure_type: { type: ["string", "null"], enum: ["bug", "design", "requirement", null] },
    detail: str,
  }),
  security: object(["status", "vulnerabilities", "detail"], {
    status: oneOf("pass", "fail"),
    vulnerabilities: { type: "array" },
    license_issues: { type: "array" },
    detail: str,
  }),
  docs: object(["status", "docs_generated"], {
    status: oneOf("completed", "failed"),
    docs_generated: strings,
    traceability_matrix_complete: { type: "boolean" },
    missing_req_ids: strings,
    detail: str,
  }),
  devops: object(["status"], {
    status: oneOf("completed", "failed"),
    deployed_to: str,
    rollback_plan: str,
    detail: str,
  }),
  // 보고서 종류: full(납품 보고서) · short(결과 보고서) · change(변경 보고서). 대시보드가 이 내용으로 문서를 만든다
  delivery: object(["status", "report_kind", "summary"], {
    status: oneOf("completed", "failed"),
    report_kind: oneOf("full", "short", "change"),
    summary: str,
    run_instructions: object([], {
      steps: { type: "array", items: object(["command"], { title: str, command: str }) },
      open_url: str,
    }),
    test_results: str,
    traceability: {
      type: "array",
      items: object(["requirement_id"], { requirement_id: str, files: strings, tests: strings, result: str }),
    },
    security_notes: strings,
    known_limits: strings,
    remaining_work: strings,
    changes: {
      type: "array",
      items: object(["what"], { requirement_id: str, what: str, why: str, files: strings }),
    },
    changed_files: { type: "array", items: object(["path"], { path: str, kind: str }) },
    verify_steps: strings,
    impact_notes: strings,
    package_path: str,
    traceability_verified: { type: "boolean" },
    detail: str,
  }),
  pm: object(["decision", "tier", "reasoning"], {
    decision: oneOf("retry_dev", "back_to_design", "back_to_planning", "escalate_to_human", "proceed"),
    tier: { type: "integer", enum: [1, 2, 3] },
    reasoning: str,
    requirement_ids: strings,
    issue_summary: str,
  }),
};
