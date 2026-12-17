/**
 * 실행 AI (Claude Code · Codex · Gemini) 선택 · 연결 확인 · 로그인
 *
 * - 연결 확인: 각 CLI의 로그인 상태 명령을 실행해 종료 코드만 본다 (출력에 계정 정보가 있을 수 있어 화면에 넘기지 않는다).
 * - 로그인: 대시보드에서 [로그인 링크 열기]를 누르면 CLI의 로그인 명령을 실행하고, 출력에서 로그인 주소와 기기 코드만 꺼내 보여 준다.
 *   로그인 정보(토큰)는 각 CLI가 자기 위치에 저장한다. 이 모듈은 토큰을 읽거나 저장하지 않는다.
 * - 실제 파이프라인 실행은 아직 Claude Code만 지원한다 (엔진이 claude 전용 옵션 --json-schema 등을 쓰기 때문).
 *
 * ⚠️ TO VERIFY: 대시보드(터미널 없음)에서 실행한 `claude auth login`이 링크만 출력하고 끝나는지,
 *    코드를 다시 붙여 넣어야 하는지는 실제 로그인으로 확인하지 않았다 (계정 로그인을 바꾸므로 사용자 확인 후 시험).
 */
const fs = require("fs");
const path = require("path");
const { spawn, spawnSync, execFileSync } = require("child_process");
const { readJSON, writeJSONAtomic } = require("./atomicFile");

const STATE_DIR = path.join(__dirname, "..", "..", "state");
const PROVIDER_FILE = path.join(STATE_DIR, "ai_provider.json");
const LOGIN_FILE = path.join(STATE_DIR, "ai_login.json");
const LOGIN_LOG = path.join(STATE_DIR, "ai_login.log");

const PROVIDERS = {
  claude: {
    name: "Claude Code",
    vendor: "Anthropic · claude 명령",
    cmd: "claude",
    statusArgs: ["auth", "status", "--text"],
    methods: [
      { id: "claudeai", label: "Claude 구독 계정", desc: "Pro · Max 요금제 (기본)", args: ["auth", "login", "--claudeai"] },
      { id: "console", label: "Anthropic Console", desc: "API 사용량만큼 과금", args: ["auth", "login", "--console"] },
      { id: "sso", label: "회사 계정 (SSO)", desc: "회사가 SSO를 쓰는 경우", args: ["auth", "login", "--sso"] },
    ],
    install: "npm install -g @anthropic-ai/claude-code",
    runnable: true,
  },
  codex: {
    name: "Codex",
    vendor: "OpenAI · codex 명령",
    cmd: "codex",
    statusArgs: ["login", "status"],
    methods: [
      { id: "browser", label: "브라우저 로그인", desc: "ChatGPT 계정 (기본)", args: ["login"] },
      { id: "device", label: "기기 코드", desc: "링크와 코드를 아무 기기의 브라우저에 입력", args: ["login", "--device-auth"] },
    ],
    install: "npm install -g @openai/codex",
    runnable: false,
  },
  gemini: {
    name: "Gemini",
    vendor: "Google · gemini 명령",
    cmd: "gemini",
    statusArgs: null, // 로그인 상태를 확인하는 명령이 없어 설치 여부만 본다
    versionArgs: ["--version"],
    methods: [],
    install: "npm install -g @google/gemini-cli",
    loginNote: "Gemini는 로그인 상태를 확인하는 명령이 없습니다. 터미널에서 gemini를 실행해 로그인하세요.",
    runnable: false,
  },
};

// Windows의 npm 설치 명령(codex.cmd 등)은 셸을 거쳐야 실행된다. 셸에 넘기는 것은 위의 고정값뿐이다(사용자 입력 없음)
const SHELL = process.platform === "win32";
/** 셸을 쓸 때는 명령 한 줄로 넘긴다 (인자 배열 + shell은 Node가 경고한다) */
const run = (fn, cmd, args, opts) => (SHELL ? fn([cmd, ...args].join(" "), { ...opts, shell: true }) : fn(cmd, args, opts));

function publicInfo() {
  return Object.fromEntries(
    Object.entries(PROVIDERS).map(([id, p]) => [
      id,
      { id, name: p.name, vendor: p.vendor, install: p.install, runnable: p.runnable, loginNote: p.loginNote || null,
        methods: p.methods.map(({ id: m, label, desc, args }) => ({ id: m, label, desc, command: [p.cmd, ...args].join(" ") })) },
    ])
  );
}

/** @returns {{state: "ok"|"login"|"missing"|"unknown"}} 출력 내용은 돌려주지 않는다 (계정 정보가 들어 있을 수 있음) */
function checkProvider(id) {
  const p = PROVIDERS[id];
  if (!p) return { state: "missing" };
  const args = p.statusArgs || p.versionArgs;
  const r = run(spawnSync, p.cmd, args, { encoding: "utf-8", timeout: 20000, windowsHide: true });
  const notFound = r.error || (SHELL && r.status !== 0 && /not recognized|인식되지 않습니다|찾을 수 없습니다/i.test(`${r.stderr}${r.stdout}`));
  if (notFound) return { state: "missing" };
  if (!p.statusArgs) return { state: r.status === 0 ? "unknown" : "missing" };
  return { state: r.status === 0 ? "ok" : "login" };
}

function selectedProvider() {
  return readJSON(PROVIDER_FILE, { provider: "claude" }).provider || "claude";
}

function selectProvider(id) {
  if (!PROVIDERS[id]) throw new Error(`알 수 없는 AI: ${id}`);
  writeJSONAtomic(PROVIDER_FILE, { provider: id });
}

function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** 로그인 명령을 실행한다. 출력은 state/ai_login.log에 남기고 주소 · 코드만 꺼내 보여 준다 */
function startLogin(id, methodId) {
  const p = PROVIDERS[id];
  const method = p?.methods.find((m) => m.id === methodId) || p?.methods[0];
  if (!method) throw new Error(`${p ? p.name : id}은 대시보드에서 로그인할 수 없습니다.`);
  cancelLogin();
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const out = fs.openSync(LOGIN_LOG, "w");
  const child = run(spawn, p.cmd, method.args, { stdio: ["ignore", out, out], windowsHide: false });
  child.unref();
  writeJSONAtomic(LOGIN_FILE, { provider: id, method: method.id, pid: child.pid, started_at: new Date().toISOString() });
  return { pid: child.pid };
}

const stripAnsi = (t) => t.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "");

/** 진행 중인 로그인의 주소 · 기기 코드. 끝났으면 running:false */
function loginInfo() {
  const info = readJSON(LOGIN_FILE, null);
  if (!info) return { running: false };
  let text = "";
  try {
    text = stripAnsi(fs.readFileSync(LOGIN_LOG, "utf-8"));
  } catch {
    /* 아직 출력 없음 */
  }
  const url = (text.match(/https?:\/\/[^\s"'<>]+/) || [])[0] || null;
  const code = (text.match(/\b[A-Z0-9]{4}-[A-Z0-9]{4,5}\b/) || [])[0] || null;
  const asksCode = /paste|code here|코드를 입력|enter.*code/i.test(text) && !code;
  return { running: isAlive(info.pid), provider: info.provider, method: info.method, url, code, asksCode };
}

function cancelLogin() {
  const info = readJSON(LOGIN_FILE, null);
  if (info?.pid && isAlive(info.pid)) {
    try {
      if (process.platform === "win32") execFileSync("taskkill", ["/pid", String(info.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      else process.kill(info.pid);
    } catch {
      /* 이미 끝남 */
    }
  }
  fs.rmSync(LOGIN_FILE, { force: true });
  fs.rmSync(LOGIN_LOG, { force: true }); // 로그인 주소가 남지 않게 지운다
}

module.exports = { PROVIDERS, publicInfo, checkProvider, selectedProvider, selectProvider, startLogin, loginInfo, cancelLogin };
