"use client";
import { useEffect, useRef, useState } from "react";
import { Config, postJSON } from "./shared";

/**
 * 시작 전 설정: ⓪ 실행 AI 연결 → ① 요구사항 문서 → ② 기술 스택 → ③ 실행할 에이전트 → ④ 시작
 * 예전 "프로젝트 시작" 탭(AgentSelectTab)의 입력칸 · 버튼을 모두 그대로 두고, 아래를 더했다.
 * - ⓪ 실행 AI 선택 · 로그인 링크 · 연결 확인 (연결 전에는 아래가 모두 잠김)
 * - ② [추천대로 채우기], ③ 승인 받을 횟수, ④ 모드 기억 · 알림
 */

type AiProvider = { id: string; name: string; vendor: string; install: string; runnable: boolean; loginNote: string | null; methods: { id: string; label: string; desc: string; command: string }[] };
type ConnState = "checking" | "ok" | "login" | "missing" | "unknown";

const LS_REMEMBER = "aip.rememberMode";
const LS_MODE = "aip.dryRun";
const LS_NOTIFY = "aip.notify";

const field = (label: string) => <div className="field-label">{label}</div>;

export default function SetupPanel({ config, hasProgress, progressDryRun, onStarted }: {
  config: Config;
  hasProgress: boolean;
  progressDryRun: boolean | null;
  onStarted: () => void;
}) {
  // ---------------------------------------------------------------- ⓪ 실행 AI
  const [providers, setProviders] = useState<Record<string, AiProvider>>({});
  const [provider, setProvider] = useState("claude");
  const [conn, setConn] = useState<Record<string, ConnState>>({});
  const [method, setMethod] = useState<Record<string, string>>({});
  const [login, setLogin] = useState<{ running: boolean; url?: string | null; code?: string | null; asksCode?: boolean } | null>(null);
  const [loginErr, setLoginErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function checkConn(id: string) {
    setConn((c) => ({ ...c, [id]: "checking" }));
    const d = await fetch(`/api/ai?check=${id}`, { cache: "no-store" }).then((r) => r.json());
    setConn((c) => ({ ...c, [id]: d.status?.[id]?.state || "unknown" }));
    return d.status?.[id]?.state as ConnState;
  }
  useEffect(() => {
    fetch("/api/ai", { cache: "no-store" }).then((r) => r.json()).then((d) => {
      setProviders(d.providers || {});
      setProvider(d.selected || "claude");
      checkConn(d.selected || "claude");
    });
  }, []);

  async function chooseProvider(id: string) {
    setProvider(id);
    setLogin(null);
    setLoginErr(null);
    await postJSON("/api/ai", { provider: id });
    checkConn(id);
  }

  // 로그인 명령을 실행하면 CLI가 브라우저를 연다. 주소 · 기기 코드를 보여 주고, 로그인이 끝날 때까지 연결 상태를 확인한다
  const loginTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  async function startLogin() {
    setLoginErr(null);
    const p = providers[provider];
    const res = await postJSON("/api/ai/login", { provider, method: method[provider] || p.methods[0]?.id });
    if (!res.ok) {
      setLoginErr(res.error);
      return;
    }
    setLogin({ running: true });
    if (loginTimer.current) clearInterval(loginTimer.current);
    let n = 0;
    loginTimer.current = setInterval(async () => {
      n += 1;
      const info = await fetch("/api/ai/login", { cache: "no-store" }).then((r) => r.json());
      setLogin(info);
      const state = n % 2 === 0 ? await checkConn(provider) : null;
      if (state === "ok" || (!info.running && n > 2) || n > 200) {
        clearInterval(loginTimer.current!);
        loginTimer.current = null;
        if (state === "ok") {
          await fetch("/api/ai/login", { method: "DELETE" }); // 로그인 주소가 담긴 기록을 지운다
          setLogin(null);
        } else checkConn(provider);
      }
    }, 3000);
  }
  async function cancelLogin() {
    if (loginTimer.current) clearInterval(loginTimer.current);
    loginTimer.current = null;
    await fetch("/api/ai/login", { method: "DELETE" });
    setLogin(null);
  }
  useEffect(() => () => { if (loginTimer.current) clearInterval(loginTimer.current); }, []);

  const connected = conn[provider] === "ok" || conn[provider] === "unknown";
  const locked = !connected;

  // ---------------------------------------------------------------- ① 요구사항 문서
  const [uploadedFiles, setUploadedFiles] = useState<string[]>([]);
  const [uploadProblems, setUploadProblems] = useState<Record<string, string>>({});
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  async function loadUploads() {
    const data = await fetch("/api/upload", { cache: "no-store" }).then((r) => r.json());
    setUploadedFiles(data.files || []);
    setUploadProblems(data.problems || {});
  }
  useEffect(() => { loadUploads(); }, []);

  async function handleUpload(files: FileList | null) {
    if (!files || !files.length) return;
    setUploading(true);
    const formData = new FormData();
    Array.from(files).forEach((f) => formData.append("files", f));
    await fetch("/api/upload", { method: "POST", body: formData });
    setUploading(false);
    if (fileInputRef.current) fileInputRef.current.value = "";
    loadUploads();
  }
  async function removeFile(filename: string) {
    await fetch("/api/upload", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ filename }) });
    loadUploads();
  }

  // ---------------------------------------------------------------- ② 기술 스택
  const [tech, setTech] = useState({
    project_mode: "new" as "new" | "existing",
    language: "", framework: "", project_type: "", ui_framework: "", orm: "", output_path: "", notes: "",
    reference_paths: [] as string[],
  });
  const [newRefPath, setNewRefPath] = useState("");
  const [techSaved, setTechSaved] = useState(false);
  const [recommending, setRecommending] = useState(false);
  const [recommendation, setRecommendation] = useState<string | null>(null);
  const [recFields, setRecFields] = useState<Record<string, string>>({});
  const [recommendError, setRecommendError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/techstack", { cache: "no-store" }).then((r) => r.json()).then((data) => {
      setTech({
        project_mode: data.project_mode || "new",
        language: data.language || "", framework: data.framework || "", project_type: data.project_type || "",
        ui_framework: data.ui_framework || "", orm: data.orm || "", output_path: data.output_path || "", notes: data.notes || "",
        reference_paths: data.reference_paths || [],
      });
    });
  }, []);

  function addReferencePath() {
    const p = newRefPath.trim();
    if (!p || tech.reference_paths.includes(p)) return;
    setTech({ ...tech, reference_paths: [...tech.reference_paths, p] });
    setNewRefPath("");
  }
  function removeReferencePath(p: string) {
    setTech({ ...tech, reference_paths: tech.reference_paths.filter((x) => x !== p) });
  }
  async function saveTechStack() {
    await postJSON("/api/techstack", tech);
    setTechSaved(true);
    setTimeout(() => setTechSaved(false), 1500);
  }
  async function getRecommendation() {
    setRecommending(true);
    setRecommendError(null);
    setRecommendation(null);
    const data = await fetch("/api/techstack/recommend", { method: "POST" }).then((r) => r.json());
    setRecommending(false);
    if (data.ok) {
      setRecommendation(data.recommendation);
      setRecFields(data.fields || {});
    } else setRecommendError(data.error || "추천을 받아오지 못했습니다.");
  }
  // 추천 결과에서 찾은 칸만 바꾼다 (못 찾은 칸 · 위치 · 제약사항은 그대로)
  function applyRecommendation() {
    const pick = (k: string, cur: string) => recFields[k] || cur;
    setTech({
      ...tech,
      language: pick("language", tech.language), framework: pick("framework", tech.framework),
      project_type: pick("project_type", tech.project_type), ui_framework: pick("ui_framework", tech.ui_framework), orm: pick("orm", tech.orm),
    });
  }
  const recCount = ["language", "framework", "project_type", "ui_framework", "orm"].filter((k) => recFields[k]).length;

  // ---------------------------------------------------------------- ③ 실행할 에이전트
  const [enabled, setEnabled] = useState<string[]>([]);
  const [presetKey, setPresetKey] = useState<string>("full-delivery");
  const [autoSkip, setAutoSkip] = useState(true);
  const [approvalLevel, setApprovalLevel] = useState(3);
  const [savedConfig, setSavedConfig] = useState(false);

  useEffect(() => {
    fetch("/api/config", { cache: "no-store" }).then((r) => r.json()).then((data) => {
      const stages = data.enabledStages?.length ? data.enabledStages : config.presets["full-delivery"].enabledStages;
      setEnabled(stages);
      setAutoSkip(data.autoSkip !== false);
      setApprovalLevel(data.approvalLevel || 3);
      // 저장된 프리셋이 없으면 단계 구성이 같은 프리셋을 찾고, 없으면 커스텀
      const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
      const found = data.preset || Object.keys(config.presets).find((k) => same(config.presets[k].enabledStages, stages));
      setPresetKey(found || "custom");
    });
  }, [config]);

  function applyPreset(key: string) {
    setPresetKey(key);
    // 커스텀을 고르면 일단 전체 에이전트를 다 켜두고, 필요 없는 것만 사람이 끄도록 함
    setEnabled(key === "custom" ? config.stages.map((s) => s.id) : config.presets[key].enabledStages);
  }
  function toggleStage(id: string) {
    setPresetKey("custom");
    setEnabled((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }
  async function saveSelection() {
    await postJSON("/api/config", { enabledStages: enabled, autoSkip, approvalLevel, preset: presetKey });
    setSavedConfig(true);
    setTimeout(() => setSavedConfig(false), 1500);
  }

  // ---------------------------------------------------------------- ④ 시작
  const [remember, setRemember] = useState(true);
  const [dryRun, setDryRun] = useState(true);
  const [notify, setNotify] = useState(true);
  const [starting, setStarting] = useState(false);
  const [startMsg, setStartMsg] = useState<string | null>(null);

  useEffect(() => {
    const rem = localStorage.getItem(LS_REMEMBER) !== "0";
    setRemember(rem);
    setDryRun(rem ? localStorage.getItem(LS_MODE) !== "0" : true); // 기억하지 않으면 매번 데모 모드로 시작
    setNotify(localStorage.getItem(LS_NOTIFY) !== "0");
  }, []);
  useEffect(() => {
    if (hasProgress && progressDryRun != null) setDryRun(progressDryRun); // 이어서 할 때는 지난 모드와 같아야 한다
  }, [hasProgress, progressDryRun]);

  function changeMode(dry: boolean) {
    setDryRun(dry);
    if (remember) localStorage.setItem(LS_MODE, dry ? "1" : "0");
  }
  function changeRemember(v: boolean) {
    setRemember(v);
    localStorage.setItem(LS_REMEMBER, v ? "1" : "0");
    if (v) localStorage.setItem(LS_MODE, dryRun ? "1" : "0");
    else localStorage.removeItem(LS_MODE);
  }
  async function changeNotify(v: boolean) {
    setNotify(v);
    localStorage.setItem(LS_NOTIFY, v ? "1" : "0");
    if (v && "Notification" in window && Notification.permission === "default") await Notification.requestPermission();
  }

  async function startPipeline() {
    if (!uploadedFiles.length) return setStartMsg("⚠ 먼저 ①에서 요구사항 문서를 올려주세요.");
    if (tech.project_mode === "existing" && !tech.output_path.trim()) return setStartMsg('⚠ "기존 프로젝트 수정"에서는 프로젝트 경로가 필수입니다 — ②에서 입력해주세요.');
    if (!tech.output_path.trim()) return setStartMsg("⚠ 프로젝트가 만들어질 위치를 ②에서 입력해주세요.");
    if (!dryRun && !providers[provider]?.runnable) return setStartMsg(`⚠ ${providers[provider]?.name}로 실제 실행하는 기능은 다음 단계에서 지원합니다. 지금은 Claude Code로 실행하거나 데모 모드를 쓰세요.`);
    setStarting(true);
    setStartMsg(null);
    await saveSelection(); // 시작 직전에 선택한 에이전트 구성 · 기술 스택을 저장
    await saveTechStack();
    if (notify && "Notification" in window && Notification.permission === "default") await Notification.requestPermission();
    const data = await postJSON("/api/engine/start", { dryRun });
    setStarting(false);
    if (data.ok) onStarted();
    else setStartMsg(`⚠ ${data.error || "시작에 실패했습니다."}`);
  }

  // ---------------------------------------------------------------- 경고
  const dependencyWarnings = config.stages
    .filter((s) => enabled.includes(s.id))
    .flatMap((s) =>
      (s.dependsOn || []).filter((dep) => !enabled.includes(dep)).map((dep) => {
        const depStage = config.stages.find((x) => x.id === dep);
        return `"${s.name}"이 켜져 있는데, 이 단계가 입력으로 쓰는 "${depStage?.name || dep}"은 꺼져 있습니다 — 앞 단계 없이 진행되어 결과물 품질이 떨어지거나 의미 없는 산출물이 나올 수 있습니다.`;
      })
    );
  const customWarnings = config.dependencyWarnings.filter((w) => enabled.includes(w.if.stage) === w.if.on && !enabled.includes(w.andMissing));
  // 필수로 표시된 단계라도 사람이 원하면 뺄 수 있어야 함 — 막지 않고 경고만 보여준다
  const requiredButOff = config.stages.filter((s) => s.required && !enabled.includes(s.id));
  const levelStages = (config.approvalLevels?.[String(approvalLevel)] || []).map((c) => ({ requirements: "기획서", design: "설계서", delivery: "납품" }[c] || c));

  const p = providers[provider];
  const stateText: Record<ConnState, string> = {
    checking: "확인 중...", ok: "● 연결됨", login: "로그인 필요", missing: "설치 안 됨", unknown: "설치됨 · 로그인은 터미널에서 확인",
  };

  return (
    <div>
      {/* ⓪ 실행 AI */}
      <div className="card">
        <h3>⓪ 실행 AI 연결</h3>
        <p className="sub" style={{ margin: "0 0 10px" }}>파이프라인에서 일할 AI를 고르고 연결을 확인하세요. 연결되기 전에는 아래 설정과 시작 버튼이 잠겨 있습니다.</p>
        <div className="ai-grid">
          {Object.values(providers).map((x) => (
            <div key={x.id} className={`preset-row ${provider === x.id ? "active" : ""}`} style={{ margin: 0 }} onClick={() => chooseProvider(x.id)}>
              <div className="radio" />
              <div>
                <div style={{ fontWeight: 700, fontSize: 14 }}>{x.name} {x.id === "claude" && <span className="tag flow">기본</span>}</div>
                <div style={{ fontSize: 12, color: "var(--muted)" }}>{x.vendor}</div>
                {conn[x.id] && <div className={`conn ${conn[x.id]}`}>{stateText[conn[x.id]]}</div>}
              </div>
            </div>
          ))}
        </div>
        {p && conn[provider] === "missing" && (
          <div className="note-box">
            {p.name}가 이 PC에 설치되어 있지 않습니다. 터미널에서 아래 명령으로 설치한 뒤 [다시 확인]을 누르세요.
            <pre className="code-line">{p.install}</pre>
          </div>
        )}
        {p && conn[provider] === "login" && (
          <div className="note-box">
            <div style={{ marginBottom: 8 }}>로그인 방법을 고른 뒤 [로그인 링크 열기]를 누르세요. 브라우저에 로그인 화면이 열립니다.</div>
            {p.methods.map((m) => (
              <label key={m.id} className="check-row" style={{ display: "flex" }}>
                <input type="radio" name="login-method" checked={(method[provider] || p.methods[0]?.id) === m.id} onChange={() => setMethod({ ...method, [provider]: m.id })} />
                <span>{m.label} <span style={{ color: "var(--muted)", fontSize: 12 }}>— {m.desc} · <code>{m.command}</code></span></span>
              </label>
            ))}
            <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
              <button className="btn primary" onClick={startLogin} disabled={Boolean(login?.running)}>로그인 링크 열기</button>
              {login && <button className="btn" onClick={cancelLogin}>취소</button>}
            </div>
            {login && (
              <div style={{ marginTop: 10, fontSize: 13 }}>
                {login.url ? (
                  <>
                    <div>브라우저가 열리지 않으면 아래 주소를 직접 여세요.</div>
                    <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 4 }}>
                      <code className="url-box">{login.url}</code>
                      <button className="btn sm" onClick={() => { navigator.clipboard.writeText(login.url!); setCopied(true); setTimeout(() => setCopied(false), 1200); }}>{copied ? "복사됨" : "복사"}</button>
                    </div>
                  </>
                ) : <div className="sub" style={{ margin: 0 }}>로그인 화면을 여는 중입니다...</div>}
                {login.code && <div style={{ marginTop: 8 }}>로그인 화면에 이 코드를 입력하세요: <b className="dev-code">{login.code}</b></div>}
                {login.asksCode && <div className="warn-line">로그인 명령이 코드를 다시 붙여 넣으라고 합니다. 이 경우 터미널에서 <code>{p.methods.find((m) => m.id === (method[provider] || p.methods[0]?.id))?.command}</code>을 직접 실행해 주세요.</div>}
                <div className="sub" style={{ margin: "8px 0 0" }}>로그인을 마치면 자동으로 "연결됨"으로 바뀝니다.</div>
              </div>
            )}
            {loginErr && <div className="warn-line">⚠ {loginErr}</div>}
          </div>
        )}
        {p && conn[provider] === "unknown" && p.loginNote && <div className="note-box">{p.loginNote}</div>}
        {p && connected && !p.runnable && (
          <div className="warn-line">⚠ {p.name}로 파이프라인을 실제 실행하는 기능은 다음 단계에서 지원합니다. 지금은 데모 모드만 쓸 수 있습니다.</div>
        )}
        <button className="btn sm" style={{ marginTop: 10 }} onClick={() => checkConn(provider)}>다시 확인</button>
      </div>

      <fieldset disabled={locked} className={locked ? "locked" : ""}>
        {/* ① 요구사항 문서 */}
        <div className="card">
          <h3>① 요구사항 문서 올리기</h3>
          <p style={{ marginBottom: 12 }}>
            스토리보드 · 요구사항 문서를 여러 개 올리세요. <b>워드, 엑셀, 파워포인트, 한글(hwp · hwpx), PDF, 텍스트, 그림을 섞어도 됩니다</b> —
            문서 안의 그림 · 차트 · 도형도 함께 분석합니다. 암호가 걸렸거나 손상된 파일은 올리면 바로 알려 드립니다. 진행 중에도 언제든 올릴 수 있고, 바뀐 점만 반영할지 그때 물어봅니다.
          </p>
          <p className="sub" style={{ margin: "0 0 12px" }}>데모 모드에서는 실제 파일을 읽지 않고 파일명만 흉내내어 응답합니다.</p>
          <input ref={fileInputRef} type="file" multiple style={{ display: "none" }} onChange={(e) => handleUpload(e.target.files)} />
          <button className="btn" onClick={() => fileInputRef.current?.click()} disabled={uploading}>{uploading ? "올리는 중..." : "파일 선택"}</button>
          {uploadedFiles.map((f) => (
            <div key={f}>
              <div className="file-row">
                <span>📄 {f}</span>
                <button className="btn sm" onClick={() => removeFile(f)}>삭제</button>
              </div>
              {uploadProblems[f] && <div className="up-problem">⚠ {uploadProblems[f]}</div>}
            </div>
          ))}
          {uploadedFiles.length === 0 && <p className="sub" style={{ margin: "10px 0 0" }}>아직 올린 문서가 없습니다.</p>}
        </div>

        {/* ② 기술 스택 */}
        <div className="card">
          <h3>② 기술 스택 설정</h3>
          <p style={{ marginBottom: 14 }}>
            개발 언어 · 프레임워크 · 프로젝트 유형과, 실제 코드가 만들어질(또는 이미 있는) 위치를 지정하세요. 직접 적어도 되고,
            [AI에게 추천받기] 후 [추천대로 채우기]로 채울 수도 있습니다. 설계 · 개발 에이전트가 이 설정을 반드시 따릅니다.
          </p>
          <div style={{ display: "flex", gap: 10, marginBottom: 16 }}>
            {([["new", "신규 프로젝트", "비어있는 위치에 처음부터 새로 생성"], ["existing", "기존 프로젝트 수정", "이미 존재하는 코드베이스에 변경사항 반영"]] as const).map(([k, t, d]) => (
              <div key={k} className={`preset-row ${tech.project_mode === k ? "active" : ""}`} style={{ flex: 1, margin: 0 }} onClick={() => setTech({ ...tech, project_mode: k })}>
                <div className="radio" />
                <div>
                  <div style={{ fontWeight: 700, fontSize: 14 }}>{t}</div>
                  <div style={{ fontSize: 12.5, color: "var(--muted)" }}>{d}</div>
                </div>
              </div>
            ))}
          </div>

          {tech.project_mode === "existing" && (
            <div className="human-note">
              ⚠ 기존 프로젝트 모드에서는 ①에서 올린 문서가 전체 요구사항이 아니라 <b>변경 요청 사항</b>으로 취급됩니다.
              <b> 언어 · 프레임워크 등을 안 채워도 됩니다</b> — 아래 경로(이미 존재하는 프로젝트 폴더)만 정확히 입력하면, 에이전트가 그 폴더를 직접 읽어
              언어 · 프레임워크 · 컨벤션을 스스로 판단합니다 (없는 경로면 오류로 멈춥니다). Git으로 버전관리 중인 프로젝트를 권장합니다 — 바뀐 내용을 diff로 검토할 수 있습니다.
              마지막 보고서는 <b>변경 보고서</b>(무엇을 왜 고쳤나 · 바뀐 파일 · 확인 방법)로 나옵니다.
            </div>
          )}

          {(() => {
            const opt = tech.project_mode === "existing";
            const inputs = (
              <div className="grid2">
                <div>{field(opt ? "언어 (선택)" : "언어")}<input className="tech-input" placeholder={opt ? "비워두면 자동 판단" : "예: C#, TypeScript, Python"} value={tech.language} onChange={(e) => setTech({ ...tech, language: e.target.value })} /></div>
                <div>{field(opt ? "프레임워크 (선택)" : "프레임워크 / 런타임")}<input className="tech-input" placeholder={opt ? "비워두면 자동 판단" : "예: .NET 8.0, .NET Framework 4.8, Node.js"} value={tech.framework} onChange={(e) => setTech({ ...tech, framework: e.target.value })} /></div>
                <div>{field(opt ? "프로젝트 유형 (선택)" : "프로젝트 유형")}<input className="tech-input" placeholder={opt ? "비워두면 자동 판단" : "예: 웹, 데스크톱, CLI, API 서버"} value={tech.project_type} onChange={(e) => setTech({ ...tech, project_type: e.target.value })} /></div>
                <div>{field(opt ? "UI 프레임워크 (선택)" : "UI 프레임워크")}<input className="tech-input" placeholder={opt ? "비워두면 자동 판단" : "예: WPF, WinForms, React, 해당없음"} value={tech.ui_framework} onChange={(e) => setTech({ ...tech, ui_framework: e.target.value })} /></div>
                <div>{field(opt ? "ORM / 데이터베이스 (선택)" : "ORM / 데이터베이스")}<input className="tech-input" placeholder={opt ? "비워두면 자동 판단" : "예: Entity Framework Core, Prisma, 해당없음"} value={tech.orm} onChange={(e) => setTech({ ...tech, orm: e.target.value })} /></div>
              </div>
            );
            return opt ? (
              <details style={{ marginBottom: 16 }}>
                <summary style={{ cursor: "pointer", fontSize: 12.5, color: "var(--muted)" }}>(선택) 그래도 언어/프레임워크 등을 힌트로 알려주고 싶다면 펼치기</summary>
                <div style={{ marginTop: 10 }}>{inputs}</div>
              </details>
            ) : <div style={{ marginBottom: 12 }}>{inputs}</div>;
          })()}

          <div style={{ marginBottom: 12 }}>
            {field(tech.project_mode === "existing" ? "기존 프로젝트 경로 (이미 존재해야 함, 필수)" : "프로젝트가 만들어질 위치")}
            <input className="tech-input" style={{ width: "100%" }}
              placeholder={tech.project_mode === "existing" ? "예: D:\\Projects\\기존서비스 (실제 존재하는 폴더)" : "예: D:\\Projects\\my-app (절대경로 권장)"}
              value={tech.output_path} onChange={(e) => setTech({ ...tech, output_path: e.target.value })} />
          </div>
          <div style={{ marginBottom: 16 }}>
            {field("참고 코드 레퍼런스 (선택) — 스타일 · 패턴만 참고, 직접 수정하지 않음")}
            <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
              <input className="tech-input" style={{ flex: 1 }} placeholder="예: D:\Projects\기존모듈-참고용" value={newRefPath}
                onChange={(e) => setNewRefPath(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addReferencePath()} />
              <button className="btn" onClick={addReferencePath}>추가</button>
            </div>
            {tech.reference_paths.map((rp) => (
              <div key={rp} className="ref-row">
                <span>📁 {rp}</span>
                <button className="btn sm" onClick={() => removeReferencePath(rp)}>삭제</button>
              </div>
            ))}
            {tech.reference_paths.length === 0 && <p className="sub" style={{ margin: "4px 0 0" }}>없음 — 참고할 기존 코드/프로젝트가 있다면 로컬 경로를 추가하세요.</p>}
          </div>
          <div style={{ marginBottom: 14 }}>
            {field("추가 제약사항 (선택)")}
            <input className="tech-input" style={{ width: "100%" }} placeholder="예: 사내 코딩 컨벤션 준수, 특정 라이브러리 금지 등"
              value={tech.notes} onChange={(e) => setTech({ ...tech, notes: e.target.value })} />
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="btn" onClick={saveTechStack}>{techSaved ? "저장됨 ✓" : "기술 스택 저장"}</button>
            <button className="btn" onClick={getRecommendation} disabled={recommending || !uploadedFiles.length}>
              {recommending ? "추천받는 중..." : "AI에게 추천받기 (올린 문서 기반)"}
            </button>
          </div>
          {!uploadedFiles.length && <p className="sub" style={{ margin: "8px 0 0" }}>추천을 받으려면 먼저 ①에서 문서를 올리세요.</p>}
          {uploadedFiles.length > 0 && <p className="sub" style={{ margin: "8px 0 0" }}>AI 추천은 데모 모드에서도 실제 AI를 불러 토큰을 조금 씁니다.</p>}
          {recommendError && <p className="warn-line">⚠ {recommendError}</p>}
          {recommendation && (
            <div className="rec-box">
              <div style={{ color: "var(--muted-dim)", fontSize: 11, marginBottom: 6 }}>AI 추천</div>
              {recommendation}
              <div style={{ marginTop: 10, display: "flex", gap: 8, alignItems: "center" }}>
                <button className="btn primary" onClick={applyRecommendation} disabled={!recCount}>추천대로 채우기</button>
                <span className="sub" style={{ margin: 0 }}>
                  {recCount ? `위 입력칸 ${recCount}개를 바꿉니다. 위치 · 참고 경로 · 제약사항은 그대로 둡니다.` : "추천에서 칸에 넣을 값을 찾지 못했습니다. 직접 옮겨 적어 주세요."}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* ③ 실행할 에이전트 */}
        <div className="card">
          <h3>③ 실행할 에이전트 선택</h3>
          {Object.entries(config.presets).map(([key, preset]) => (
            <div key={key} className={`preset-row ${presetKey === key ? "active" : ""}`} onClick={() => applyPreset(key)}>
              <div className="radio" />
              <div>
                <div style={{ fontWeight: 700, fontSize: 14 }}>{preset.label}</div>
                <div style={{ fontSize: 12.5, color: "var(--muted)" }}>{preset.description}</div>
              </div>
            </div>
          ))}
          <div className={`preset-row ${presetKey === "custom" ? "active" : ""}`} onClick={() => applyPreset("custom")}>
            <div className="radio" />
            <div>
              <div style={{ fontWeight: 700, fontSize: 14 }}>커스텀 (전체 실행 후 필요 없는 것만 해제)</div>
              <div style={{ fontSize: 12.5, color: "var(--muted)" }}>선택하면 일단 전체 에이전트가 켜집니다 — 아래에서 원하는 것만 끄세요</div>
            </div>
          </div>

          <div className="stage-checks">
            {config.stages.map((s) => (
              <label key={s.id} className="check-row" style={{ display: "flex" }}>
                <input type="checkbox" checked={enabled.includes(s.id)} onChange={() => toggleStage(s.id)} />
                <span>{s.id} · {s.name} {s.required && <span className="tag flow" style={{ marginLeft: 6 }}>핵심 단계</span>}</span>
              </label>
            ))}
          </div>
          {requiredButOff.map((s) => (
            <div key={`warn-${s.id}`} className="warn-line">⚠ "{s.name}"은 파이프라인 핵심 단계입니다 — 빼면 뒤 단계가 정상 동작하지 않을 수 있어요 (그래도 원하시면 뺄 수 있습니다).</div>
          ))}
          {dependencyWarnings.map((w, i) => <div key={`dep-${i}`} className="warn-line">⚠ {w}</div>)}
          {customWarnings.map((w, i) => <div key={`custom-${i}`} className="warn-line">⚠ {w.message}</div>)}

          <label className="check-row" style={{ display: "flex", marginTop: 14 }}>
            <input type="checkbox" checked={autoSkip} onChange={(e) => setAutoSkip(e.target.checked)} />
            <span>
              할 일 없는 단계는 AI가 판단해서 건너뛰기 (개발 DB · 백엔드 · 프론트, 통합 테스트, 배포)
              <span style={{ display: "block", fontSize: 12, color: "var(--muted)" }}>설계 단계에서 판단하며, 건너뛸 단계와 이유는 설계 승인 화면에 표시됩니다. 리뷰 · 단위 테스트 · 보안 · 문서화 · 납품은 항상 실행합니다.</span>
            </span>
          </label>

          <div style={{ marginTop: 14 }}>
            {field("사람이 승인할 횟수")}
            <div style={{ display: "flex", gap: 8 }}>
              {[3, 2, 1].map((n) => (
                <button key={n} className={`btn ${approvalLevel === n ? "primary" : ""}`} onClick={() => setApprovalLevel(n)}>
                  {n}번{n === 3 ? " (기본)" : ""}
                </button>
              ))}
            </div>
            <p className="sub" style={{ margin: "6px 0 0" }}>
              승인 받을 곳: {levelStages.join(" · ")}. 승인을 받지 않는 문서도 만들어지며 왼쪽 "만들어진 문서"에서 언제든 볼 수 있습니다.
            </p>
          </div>
          <button className="btn" style={{ marginTop: 12 }} onClick={saveSelection}>{savedConfig ? "저장됨 ✓" : "이 선택 저장"}</button>
        </div>

        {/* ④ 시작 */}
        <div className="card" style={{ borderColor: "var(--flow)" }}>
          <h3>④ 시작</h3>
          <div style={{ display: "flex", gap: 10, marginBottom: 10 }}>
            {([[true, "데모 모드", "AI를 부르지 않고 흐름만 확인 (토큰 0)"], [false, "실제 모드", "AI가 실제로 문서를 읽고 코드를 만듦 (토큰 사용)"]] as const).map(([dry, t, d]) => (
              <div key={t} className={`preset-row ${dryRun === dry ? "active" : ""}`} style={{ flex: 1, margin: 0, opacity: hasProgress && progressDryRun !== dry ? 0.45 : 1 }}
                onClick={() => !(hasProgress && progressDryRun !== null && progressDryRun !== dry) && changeMode(dry)}>
                <div className="radio" />
                <div>
                  <div style={{ fontWeight: 700, fontSize: 14 }}>{t}</div>
                  <div style={{ fontSize: 12.5, color: "var(--muted)" }}>{d}</div>
                </div>
              </div>
            ))}
          </div>
          <label className="check-row" style={{ display: "flex" }}>
            <input type="checkbox" checked={remember} onChange={(e) => changeRemember(e.target.checked)} />
            <span>이 모드 기억하기 <span style={{ color: "var(--muted)", fontSize: 12 }}>— 끄면 다음에 열 때 데모 모드로 시작합니다</span></span>
          </label>
          <label className="check-row" style={{ display: "flex" }}>
            <input type="checkbox" checked={notify} onChange={(e) => changeNotify(e.target.checked)} />
            <span>내 확인이 필요할 때 PC 알림 받기 <span style={{ color: "var(--muted)", fontSize: 12 }}>— 승인 · 결정 · 문서 변경 · 완료 때 알림</span></span>
          </label>
          {hasProgress && (
            <p className="sub" style={{ margin: "8px 0" }}>
              지난 진행 기록이 있습니다 ({progressDryRun ? "데모" : "실제"} 모드). "이어서 시작"은 멈춘 곳부터 진행합니다. 모드를 바꾸려면 위쪽 상태 막대의 "초기화"를 누르세요.
            </p>
          )}
          <button className="btn primary big" onClick={startPipeline} disabled={starting}>
            {starting ? "시작하는 중..." : hasProgress ? "이어서 시작" : "선택한 에이전트로 시작"}
          </button>
          {startMsg && <p style={{ marginTop: 10, fontSize: 13 }}>{startMsg}</p>}
        </div>
      </fieldset>
    </div>
  );
}
