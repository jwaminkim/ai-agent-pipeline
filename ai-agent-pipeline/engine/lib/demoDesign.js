/**
 * 데모 모드의 설계 응답 (AI를 부르지 않고 설계서가 어느 정도로 자세히 나오는지 보여주는 고정 예시).
 * 실제 모드에서는 쓰지 않는다. 형식은 prompts/design.md · config/schemas.js의 design과 같아야 한다.
 */
const el = (type, label, more = {}) => ({ type, label, ...more });
const col = (name, type, key, nullable, description) => ({ name, type, key, nullable, description });
const val = (name, type, required, description) => ({ name, type, required, description });

const features = [
  {
    id: "F-01", name: "회원가입", requirement_ids: ["REQ-001"], users: "비회원",
    summary: "이메일과 비밀번호로 계정을 만든다.",
    precondition: "로그인하지 않은 상태", result: "회원이 저장되고 바로 로그인된 상태가 된다.",
    screens: ["회원가입"], apis: ["POST /api/signup"], tables: ["users"],
    flow: [
      "이메일 · 비밀번호 · 비밀번호 확인을 입력하고 [가입하기]를 누른다",
      "화면에서 형식을 먼저 검사한다",
      "서버에서 형식을 다시 검사하고 이미 가입된 이메일인지 확인한다",
      "비밀번호를 알아볼 수 없게 바꿔(해시) 저장한다",
      "로그인 상태로 만들고 결제 화면으로 이동한다",
    ],
    inputs: [
      { name: "이메일", type: "글자 (최대 254자)", required: true, rule: "이메일 형식, 앞뒤 공백 제거, 대소문자 구분 안 함", error: "이메일 형식이 올바르지 않습니다." },
      { name: "비밀번호", type: "글자 (8~64자)", required: true, rule: "영문과 숫자를 각각 1자 이상 포함", error: "영문과 숫자를 포함해 8자 이상 입력하세요." },
      { name: "비밀번호 확인", type: "글자", required: true, rule: "비밀번호와 같아야 함", error: "비밀번호가 서로 다릅니다." },
    ],
    rules: ["이메일 하나로 계정 하나만 만들 수 있다", "비밀번호 원문은 저장하거나 기록하지 않는다"],
    exceptions: [
      { case: "이미 가입된 이메일", handling: "저장하지 않고 \"이미 가입된 이메일입니다\"와 로그인 링크를 보여준다" },
      { case: "저장 중 서버 오류", handling: "입력한 이메일은 남기고 \"잠시 후 다시 시도하세요\"를 보여준다" },
    ],
    acceptance: ["올바른 값으로 가입하면 회원이 1건 생기고 결제 화면이 열린다", "같은 이메일로 다시 가입하면 거부되고 회원 수가 늘지 않는다", "7자 비밀번호는 거부된다"],
  },
  {
    id: "F-02", name: "로그인", requirement_ids: ["REQ-001"], users: "회원, 관리자",
    summary: "이메일과 비밀번호를 확인하고 로그인 상태를 유지한다.",
    precondition: "가입한 계정이 있음", result: "8시간 동안 로그인 상태가 유지된다.",
    screens: ["로그인"], apis: ["POST /api/login"], tables: ["users"],
    flow: [
      "이메일과 비밀번호를 입력하고 [로그인]을 누른다",
      "서버가 계정 잠김 여부를 확인한다",
      "비밀번호를 확인하고 실패 횟수를 0으로 되돌린다",
      "회원은 결제 화면, 관리자는 관리자 화면으로 이동한다",
    ],
    inputs: [
      { name: "이메일", type: "글자", required: true, rule: "빈 값 불가", error: "이메일을 입력하세요." },
      { name: "비밀번호", type: "글자", required: true, rule: "빈 값 불가", error: "비밀번호를 입력하세요." },
    ],
    rules: ["5번 연속 틀리면 10분 동안 로그인할 수 없다", "이메일과 비밀번호 중 무엇이 틀렸는지는 알려주지 않는다"],
    exceptions: [
      { case: "이메일 또는 비밀번호가 틀림", handling: "\"이메일 또는 비밀번호가 올바르지 않습니다\" 표시, 실패 횟수 1 증가" },
      { case: "계정이 잠긴 상태", handling: "남은 시간을 함께 안내하고 로그인하지 않는다" },
    ],
    acceptance: ["맞는 정보로 로그인하면 역할에 맞는 화면이 열린다", "5번 틀린 뒤에는 맞는 비밀번호도 10분 동안 거부된다"],
  },
  {
    id: "F-03", name: "비밀번호 재설정", requirement_ids: ["REQ-001"], users: "회원",
    summary: "이메일로 받은 링크에서 새 비밀번호를 정한다.",
    precondition: "가입한 이메일을 쓸 수 있음", result: "새 비밀번호로만 로그인할 수 있다.",
    screens: ["로그인", "비밀번호 재설정"], apis: ["POST /api/password/reset-request", "POST /api/password/reset"], tables: ["password_resets", "users"],
    flow: [
      "로그인 화면에서 이메일을 적고 [비밀번호를 잊으셨나요?]를 누른다",
      "적은 이메일로 재설정 링크를 보낸다",
      "링크를 열어 새 비밀번호를 두 번 입력한다",
      "비밀번호를 바꾸고 링크를 사용 완료로 표시한다",
    ],
    inputs: [{ name: "새 비밀번호", type: "글자 (8~64자)", required: true, rule: "회원가입과 같은 규칙", error: "영문과 숫자를 포함해 8자 이상 입력하세요." }],
    rules: ["링크는 30분 동안, 한 번만 쓸 수 있다", "가입되지 않은 이메일에도 같은 안내를 보여준다 (가입 여부 노출 방지)"],
    exceptions: [{ case: "링크가 만료됐거나 이미 사용됨", handling: "\"링크를 다시 요청하세요\"와 [다시 요청] 버튼을 보여준다" }],
    acceptance: ["링크로 비밀번호를 바꾸면 이전 비밀번호로는 로그인되지 않는다", "같은 링크를 두 번 쓰면 거부된다"],
  },
  {
    id: "F-04", name: "결제", requirement_ids: ["REQ-002"], users: "회원",
    summary: "외부 결제사(PG)를 통해 주문 금액을 결제한다.",
    precondition: "로그인한 상태이고 주문 금액이 1원 이상", result: "결제가 '완료' · '실패' · '취소' 중 하나로 기록된다.",
    screens: ["결제"], apis: ["POST /api/payments", "POST /api/payments/confirm"], tables: ["payments"],
    flow: [
      "주문 내용과 금액을 확인하고 결제 수단을 고른다",
      "[결제하기]를 누르면 결제가 '대기'로 저장되고 결제사 창이 열린다",
      "결제사 창에서 결제를 마치면 화면이 서버에 결과 확인을 요청한다",
      "서버가 결제사에 금액과 상태를 다시 확인한다",
      "맞으면 '완료'로 바꾸고 완료 안내를 보여준다",
    ],
    inputs: [
      { name: "결제 수단", type: "선택 (카드 / 계좌이체)", required: true, rule: "둘 중 하나", error: "결제 수단을 고르세요." },
      { name: "진행 동의", type: "체크", required: true, rule: "동의해야 진행", error: "결제 진행에 동의해 주세요." },
    ],
    rules: ["금액은 화면에서 보낸 값이 아니라 서버가 계산한 값을 쓴다", "같은 주문은 '완료' 결제가 하나만 있을 수 있다", "카드번호는 저장하지 않는다"],
    exceptions: [
      { case: "사용자가 결제사 창을 닫음", handling: "'취소'로 기록하고 결제 화면에 남는다" },
      { case: "결제사가 10초 안에 답하지 않음", handling: "'확인 중'으로 두고 결과를 다시 조회한다. 중복 결제를 막기 위해 버튼을 잠근다" },
      { case: "확인한 금액이 다름", handling: "결제를 취소 요청하고 '실패'로 기록한다" },
    ],
    acceptance: ["결제에 성공하면 상태가 '완료'이고 결제사 거래번호가 저장된다", "[결제하기]를 빠르게 두 번 눌러도 결제는 1건이다", "금액이 다르면 완료되지 않는다"],
  },
  {
    id: "F-05", name: "관리자 현황 조회", requirement_ids: ["REQ-003"], users: "관리자",
    summary: "기간을 정해 가입자와 결제 현황을 본다.",
    precondition: "관리자로 로그인", result: "데이터는 바뀌지 않는다 (조회만).",
    screens: ["관리자 대시보드"], apis: ["GET /api/admin/summary", "GET /api/admin/payments"], tables: ["users", "payments"],
    flow: ["화면을 열면 최근 7일 현황이 보인다", "기간 · 결제 상태를 바꾸고 [조회]를 누른다", "요약 숫자, 일별 그래프, 결제 목록이 함께 바뀐다"],
    inputs: [
      { name: "시작일 · 종료일", type: "날짜", required: true, rule: "시작일이 종료일보다 늦을 수 없음, 최대 1년", error: "기간을 다시 확인하세요." },
      { name: "결제 상태", type: "선택", required: false, rule: "전체 / 완료 / 실패 / 취소", error: "" },
    ],
    rules: ["목록은 최신순으로 한 쪽에 20건씩 보여준다", "이메일은 일부를 가린다 (예: ho***@example.com)"],
    exceptions: [
      { case: "관리자가 아닌 회원이 주소로 접근", handling: "접근을 막고 결제 화면으로 보낸다" },
      { case: "조건에 맞는 결제가 없음", handling: "\"조회 결과가 없습니다\"를 보여준다" },
    ],
    acceptance: ["기간을 바꾸면 요약 숫자와 목록의 건수가 서로 맞는다", "일반 회원은 이 화면과 API를 쓸 수 없다"],
  },
];

const screens = [
  {
    name: "로그인", path: "/login", purpose: "이메일과 비밀번호로 로그인한다.", requirement_ids: ["REQ-001"],
    layout: [
      { area: "머리글", position: "header", elements: [el("heading", "데모 상점")] },
      {
        area: "로그인", position: "main",
        elements: [
          el("heading", "로그인"),
          el("input", "이메일", { placeholder: "name@example.com", description: "가입할 때 쓴 이메일. 화면을 열면 커서가 여기에 있음" }),
          el("password", "비밀번호", { value: "예시", description: "입력한 글자는 가려서 보임", action: "Enter를 누르면 로그인" }),
          el("button", "로그인", { primary: true, description: "두 칸이 모두 채워져야 누를 수 있음", action: "맞으면 결제 화면(관리자는 관리자 대시보드)으로 이동" }),
          el("link", "비밀번호를 잊으셨나요?", { action: "적은 이메일로 재설정 링크를 보냄" }),
          el("link", "회원가입", { action: "회원가입 화면으로 이동" }),
        ],
      },
    ],
    links: [
      { when: "로그인 성공 (회원)", to: "결제" },
      { when: "로그인 성공 (관리자)", to: "관리자 대시보드" },
      { when: "[회원가입]", to: "회원가입" },
      { when: "메일로 받은 재설정 링크", to: "비밀번호 재설정" },
    ],
    states: [
      { name: "로그인 실패", description: "버튼 위에 빨간 안내문. 이메일은 남기고 비밀번호만 비움" },
      { name: "계정 잠김", description: "\"10분 뒤 다시 시도하세요\"와 남은 시간 표시, 버튼을 누를 수 없음" },
    ],
  },
  {
    name: "회원가입", path: "/signup", purpose: "새 계정을 만든다.", requirement_ids: ["REQ-001"],
    layout: [
      { area: "머리글", position: "header", elements: [el("heading", "데모 상점"), el("link", "로그인", { action: "로그인 화면으로 이동" })] },
      {
        area: "가입 정보", position: "main",
        elements: [
          el("heading", "회원가입"),
          el("input", "이메일", { value: "hong@example.com", description: "칸을 벗어나면 형식 검사" }),
          el("password", "비밀번호", { value: "예시", width: "half", description: "영문 · 숫자 포함 8자 이상" }),
          el("password", "비밀번호 확인", { value: "예시", width: "half", description: "비밀번호와 다르면 아래에 안내" }),
          el("button", "가입하기", { primary: true, description: "세 칸이 모두 맞아야 누를 수 있음", action: "계정을 만들고 로그인된 상태로 결제 화면 이동" }),
        ],
      },
    ],
    links: [{ when: "가입 성공", to: "결제" }, { when: "[로그인]", to: "로그인" }],
    states: [
      { name: "이미 가입된 이메일", description: "이메일 칸 아래에 안내와 로그인 링크" },
      { name: "처리 중", description: "버튼이 \"가입 중...\"으로 바뀌고 잠김" },
    ],
  },
  {
    name: "비밀번호 재설정", path: "/password/reset", purpose: "메일로 받은 링크에서 새 비밀번호를 정한다.", requirement_ids: ["REQ-001"],
    layout: [
      { area: "머리글", position: "header", elements: [el("heading", "데모 상점")] },
      {
        area: "새 비밀번호", position: "main",
        elements: [
          el("heading", "비밀번호 재설정"),
          el("text", "", { value: "새로 쓸 비밀번호를 두 번 입력하세요. 이 링크는 30분 동안만 쓸 수 있습니다." }),
          el("password", "새 비밀번호", { width: "half", placeholder: "8자 이상", description: "회원가입과 같은 규칙" }),
          el("password", "새 비밀번호 확인", { width: "half", placeholder: "한 번 더 입력", description: "서로 다르면 안내" }),
          el("button", "비밀번호 바꾸기", { primary: true, action: "바꾼 뒤 로그인 화면으로 이동" }),
        ],
      },
    ],
    links: [{ when: "변경 완료", to: "로그인" }],
    states: [{ name: "링크 만료", description: "입력칸 대신 만료 안내와 [다시 요청] 버튼" }],
  },
  {
    name: "결제", path: "/checkout", purpose: "주문 내용을 확인하고 결제한다.", requirement_ids: ["REQ-002"],
    layout: [
      { area: "머리글", position: "header", elements: [el("heading", "데모 상점"), el("link", "로그아웃", { action: "로그인 화면으로 이동" })] },
      {
        area: "주문 상품", position: "main",
        elements: [el("table", "주문 상품", { columns: ["상품", "수량", "금액"], rows: [["무선 키보드", "1", "39,000원"], ["마우스", "2", "30,000원"]], description: "확인용이라 고칠 수 없음" })],
      },
      {
        area: "결제 수단", position: "main",
        elements: [
          el("radio", "결제 수단", { options: ["신용카드", "계좌이체"], value: "신용카드", description: "하나만 고를 수 있음. 처음 값은 신용카드" }),
          el("checkbox", "결제 진행에 동의합니다 (필수)", { description: "동의해야 [결제하기]를 누를 수 있음" }),
        ],
      },
      {
        area: "결제 금액", position: "aside",
        elements: [
          el("cards", "금액", { rows: [["상품 합계", "69,000원"], ["배송비", "3,000원"], ["총 결제 금액", "72,000원"]], description: "서버가 계산한 금액" }),
          el("button", "결제하기", { primary: true, description: "누른 뒤에는 결과가 나올 때까지 잠김", action: "결제사 창이 열림" }),
        ],
      },
    ],
    links: [{ when: "[로그아웃]", to: "로그인" }],
    states: [
      { name: "결제 완료", description: "완료 안내와 거래번호, 결제 금액 표시" },
      { name: "결제 실패", description: "실패 이유와 [다시 결제] 버튼" },
      { name: "결과 확인 중", description: "\"결제 결과를 확인하고 있습니다. 다시 누르지 마세요.\"" },
    ],
  },
  {
    name: "관리자 대시보드", path: "/admin", purpose: "가입자와 결제 현황을 조회한다.", requirement_ids: ["REQ-003"],
    layout: [
      { area: "머리글", position: "header", elements: [el("heading", "데모 상점 관리자"), el("link", "로그아웃", { action: "로그인 화면으로 이동" })] },
      { area: "메뉴", position: "sidebar", elements: [el("list", "", { options: ["현황"] })] },
      {
        area: "검색 조건", position: "main",
        elements: [
          el("date", "시작일", { value: "2026-12-09", width: "third", description: "처음 값은 6일 전" }),
          el("date", "종료일", { value: "2026-12-15", width: "third", description: "처음 값은 오늘" }),
          el("select", "결제 상태", { value: "전체", width: "third", options: ["전체", "완료", "실패", "취소"], description: "전체 / 완료 / 실패 / 취소" }),
          el("button", "조회", { primary: true, action: "아래 숫자 · 그래프 · 목록을 새로 불러옴" }),
        ],
      },
      {
        area: "요약", position: "main",
        elements: [
          el("cards", "요약 숫자", { rows: [["새 가입자", "48명"], ["결제 완료", "126건"], ["결제 금액", "8,420,000원"]], description: "고른 기간의 합계" }),
          el("chart", "일별 결제 건수", { rows: [["9일", 12], ["10일", 18], ["11일", 15], ["12일", 22], ["13일", 9], ["14일", 21], ["15일", 29]], description: "날짜별 완료 건수" }),
        ],
      },
      {
        area: "결제 목록", position: "main",
        elements: [
          el("table", "결제 목록", {
            columns: ["결제 시각", "회원", "금액", "상태"],
            rows: [["12-15 10:21", "ho***@example.com", "72,000원", "완료"], ["12-15 09:48", "ki***@example.com", "15,000원", "실패"], ["12-14 18:02", "le***@example.com", "39,000원", "완료"]],
            description: "최신순, 한 쪽에 20건",
          }),
        ],
      },
    ],
    links: [{ when: "[로그아웃]", to: "로그인" }],
    states: [
      { name: "결과 없음", description: "목록 자리에 \"조회 결과가 없습니다\", 숫자는 0" },
      { name: "불러오는 중", description: "숫자와 목록 자리에 회색 막대" },
    ],
  },
];

const denied = { code: "403", when: "관리자가 아님", message: "권한이 없습니다." };
const api_spec = {
  "POST /api/signup": {
    description: "회원가입", auth: "누구나", requirement_ids: ["REQ-001"],
    request: [val("email", "string", true, "이메일"), val("password", "string", true, "비밀번호 (8~64자)")],
    response: [val("user_id", "number", true, "새 회원 번호"), val("role", "string", true, "member")],
    errors: [
      { code: "400", when: "형식이 틀림", message: "입력한 내용을 확인하세요." },
      { code: "409", when: "이미 가입된 이메일", message: "이미 가입된 이메일입니다." },
    ],
  },
  "POST /api/login": {
    description: "로그인", auth: "누구나", requirement_ids: ["REQ-001"],
    request: [val("email", "string", true, "이메일"), val("password", "string", true, "비밀번호")],
    response: [val("role", "string", true, "member 또는 admin. 로그인 정보는 쿠키로 저장")],
    errors: [
      { code: "401", when: "이메일 또는 비밀번호가 틀림", message: "이메일 또는 비밀번호가 올바르지 않습니다." },
      { code: "423", when: "5번 연속 실패로 잠김", message: "10분 뒤 다시 시도하세요." },
    ],
  },
  "POST /api/password/reset-request": {
    description: "재설정 메일 보내기", auth: "누구나", requirement_ids: ["REQ-001"],
    request: [val("email", "string", true, "가입한 이메일")],
    response: [val("ok", "boolean", true, "가입 여부와 관계없이 항상 true")],
  },
  "POST /api/password/reset": {
    description: "새 비밀번호 저장", auth: "메일 링크를 가진 사람", requirement_ids: ["REQ-001"],
    request: [val("token", "string", true, "메일 링크에 든 값"), val("password", "string", true, "새 비밀번호")],
    response: [val("ok", "boolean", true, "변경 완료")],
    errors: [{ code: "410", when: "링크 만료 또는 이미 사용", message: "링크를 다시 요청하세요." }],
  },
  "POST /api/payments": {
    description: "결제 시작", auth: "회원", requirement_ids: ["REQ-002"],
    request: [val("order_id", "number", true, "주문 번호"), val("method", "string", true, "card 또는 transfer")],
    response: [val("payment_id", "number", true, "결제 번호"), val("pay_url", "string", true, "결제사 창 주소")],
    errors: [
      { code: "409", when: "이미 완료된 주문", message: "이미 결제한 주문입니다." },
      { code: "502", when: "결제사 연결 실패", message: "결제사에 연결할 수 없습니다. 잠시 후 다시 시도하세요." },
    ],
  },
  "POST /api/payments/confirm": {
    description: "결제 결과 확인", auth: "회원 (본인 결제만)", requirement_ids: ["REQ-002"],
    request: [val("payment_id", "number", true, "결제 번호")],
    response: [val("status", "string", true, "paid · failed · canceled · checking"), val("pg_tx_id", "string", false, "결제사 거래번호 (완료일 때)")],
    errors: [{ code: "404", when: "본인 결제가 아니거나 없음", message: "결제를 찾을 수 없습니다." }],
  },
  "GET /api/admin/summary": {
    description: "기간별 요약과 일별 건수", auth: "관리자", requirement_ids: ["REQ-003"],
    request: [val("from", "date", true, "시작일"), val("to", "date", true, "종료일 (최대 1년)")],
    response: [val("new_users", "number", true, "새 가입자 수"), val("paid_count", "number", true, "완료 건수"), val("paid_amount", "number", true, "완료 금액 합계"), val("daily", "array", true, "날짜별 완료 건수")],
    errors: [denied],
  },
  "GET /api/admin/payments": {
    description: "결제 목록", auth: "관리자", requirement_ids: ["REQ-003"],
    request: [val("from", "date", true, "시작일"), val("to", "date", true, "종료일"), val("status", "string", false, "결제 상태 (없으면 전체)"), val("page", "number", false, "쪽 번호 (처음 값 1)")],
    response: [val("items", "array", true, "결제 시각, 가린 이메일, 금액, 상태"), val("total", "number", true, "전체 건수")],
    errors: [denied],
  },
};

const db_schema = {
  users: {
    description: "회원과 관리자 계정",
    columns: [
      col("id", "정수", "기본 키", false, "자동 증가"),
      col("email", "글자(254)", "고유", false, "소문자로 저장"),
      col("password_hash", "글자", "", false, "알아볼 수 없게 바꾼 비밀번호"),
      col("role", "글자", "", false, "member(처음 값) · admin"),
      col("failed_count", "정수", "", false, "연속 로그인 실패 횟수, 처음 값 0"),
      col("locked_until", "날짜시간", "", true, "이 시각까지 로그인 불가"),
      col("created_at", "날짜시간", "", false, "가입 시각"),
    ],
  },
  password_resets: {
    description: "비밀번호 재설정 링크",
    columns: [
      col("id", "정수", "기본 키", false, "자동 증가"),
      col("user_id", "정수", "외래 키", false, "요청한 회원"),
      col("token_hash", "글자", "고유", false, "링크에 든 값을 바꿔서 저장"),
      col("expires_at", "날짜시간", "", false, "만든 시각 + 30분"),
      col("used_at", "날짜시간", "", true, "사용한 시각"),
    ],
    relations: ["user_id → users.id (회원 1명에 여러 건)"],
  },
  payments: {
    description: "결제 기록",
    columns: [
      col("id", "정수", "기본 키", false, "자동 증가"),
      col("user_id", "정수", "외래 키", false, "결제한 회원"),
      col("order_id", "정수", "", false, "주문 번호"),
      col("amount", "정수", "", false, "결제 금액(원)"),
      col("status", "글자", "", false, "pending · paid · failed · canceled · checking"),
      col("pg_tx_id", "글자", "고유", true, "결제사 거래번호"),
      col("created_at", "날짜시간", "", false, "결제 시작 시각"),
    ],
    relations: ["user_id → users.id (회원 1명에 여러 건)"],
    indexes: ["created_at, status — 관리자 기간 · 상태 조회", "order_id (paid만 고유) — 같은 주문의 중복 결제 방지"],
  },
};

const demoDesign = () => ({
  status: "completed",
  demo: true, // 설계서 맨 위에 "데모 예시"라고 표시한다
  requirement_ids: ["REQ-001", "REQ-002", "REQ-003"],
  output: {
    architecture:
      "[데모] 브라우저 화면 → 웹 서버(API) → DB 3계층 구조입니다. 브라우저는 화면 표시와 1차 입력 검사만 하고, 권한 확인 · 금액 계산 · 저장은 모두 서버가 합니다. 결제는 서버가 외부 결제사와 통신해 결과를 확인합니다.",
    components: [
      { name: "브라우저", role: `화면 ${screens.length}개`, tech: "웹 화면" },
      { name: "웹 서버", role: `API ${Object.keys(api_spec).length}개, 결제사 연동`, tech: "서버" },
      { name: "DB", role: `테이블 ${Object.keys(db_schema).length}개`, tech: "DB" },
    ],
    permissions: [
      { role: "비회원", can: ["회원가입", "로그인", "비밀번호 재설정"], cannot: ["결제", "관리자 현황 조회"] },
      { role: "회원", can: ["결제", "본인 결제 확인"], cannot: ["다른 회원의 결제 조회", "관리자 현황 조회"] },
      { role: "관리자", can: ["관리자 현황 조회"], cannot: ["결제 기록 수정 · 삭제"] },
    ],
    features,
    screens,
    api_spec,
    db_schema,
    common_rules: [
      { area: "보안", rule: "로그인 쿠키는 스크립트로 읽을 수 없게 하고, 로그인이 필요한 API에서는 권한을 매번 확인한다" },
      { area: "오류 처리", rule: "사용자에게는 쉬운 안내문만 보여주고, 자세한 오류는 서버 기록에만 남긴다" },
      { area: "성능", rule: "관리자 조회는 1년치 자료에서 2초 안에 답한다 (가정)" },
      { area: "기록", rule: "로그인 실패와 결제 상태 변경을 기록한다. 비밀번호 · 카드 정보는 기록하지 않는다" },
    ],
  },
  stage_plan: [
    { stage: "05-dev-db", needed: true, reason: "[데모] 회원 · 결제 데이터를 저장해야 함" },
    { stage: "05-dev-be", needed: true, reason: "[데모] 결제사 연동 API가 필요함" },
    { stage: "05-dev-fe", needed: true, reason: "[데모] 관리자 화면이 필요함" },
    { stage: "08-e2e", needed: true, reason: "[데모] 가입부터 결제까지 이어지는 흐름 확인 필요" },
    { stage: "11-devops", needed: false, reason: "[데모] 요구사항에 배포 · 운영 환경 요구가 없음" },
  ],
  assumptions: ["[데모] 결제사 응답 대기 시간은 10초로 가정", "[데모] 로그인 유지 8시간, 잠금 10분은 문서에 없어 일반적인 값으로 정함"],
  open_issues: ["[데모] 환불 기능이 필요한지 문서에 없음 — 이번 설계에는 넣지 않음"],
});

module.exports = { demoDesign };
