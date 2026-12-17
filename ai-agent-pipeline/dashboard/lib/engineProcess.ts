import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import { STATE_DIR, readJSON } from "@/lib/state";

export const PID_FILE = path.join(STATE_DIR, "engine.pid.json");
export const LOG_FILE = path.join(STATE_DIR, "engine.log");

export function readPidInfo(): { pid: number | null } {
  try {
    return JSON.parse(fs.readFileSync(PID_FILE, "utf-8"));
  } catch {
    return { pid: null };
  }
}

export function isRunning(pid: number | null) {
  if (!pid) return false;
  try {
    process.kill(pid, 0); // 신호 0: 실제로 죽이지 않고 존재 여부만 확인
    return true;
  } catch {
    return false;
  }
}

/** 진행 기록이 남아 있는지 — 있으면 "시작"은 처음부터가 아니라 이어서 진행한다 */
export function progressInfo() {
  const s = readJSON<Record<string, any>>("pipeline_status.json", {});
  const started = Boolean(
    s.last_completed_stage || s.pending_approval || s.pending_decision || s.pending_fix || s.pending_redo || s.pending_doc_change || s.current_stage
  );
  return { hasProgress: started, progressDryRun: started ? Boolean(s.dry_run) : null };
}

/** 엔진과 엔진이 띄운 claude 프로세스까지 함께 끈다. 진행 상태는 파일에 남아 있어 다시 시작하면 이어진다 */
export function stopEngine(): boolean {
  const { pid } = readPidInfo();
  if (!isRunning(pid)) return false;
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    } catch {
      /* 이미 종료된 경우 */
    }
  } else {
    try {
      process.kill(-pid!, "SIGTERM"); // detached로 띄웠으므로 프로세스 그룹 전체
    } catch {
      try { process.kill(pid!, "SIGTERM"); } catch { /* 이미 종료 */ }
    }
  }
  return true;
}

// 업로드 파일 · 기술 스택 · 에이전트 선택 · 실행 AI · 지식 베이스는 남기고 진행 기록만 지운다 (README "상태 초기화"와 같은 범위)
const RESET_FILES = [
  "pipeline_status.json", "approvals.json", "issues/issue_history.json", "engine.log", "engine.pid.json",
  "events.json", "usage_log.json", "usage_log_dashboard.json", "usage_running.json", "doc_change_response.json", "dry_run_fail_count.json",
];
const RESET_DIRS = ["artifacts", "handoff"];

export function resetProgress() {
  for (const f of RESET_FILES) fs.rmSync(path.join(STATE_DIR, f), { force: true });
  for (const d of RESET_DIRS) fs.rmSync(path.join(STATE_DIR, d), { recursive: true, force: true });
  const agentsDir = path.join(STATE_DIR, "agents");
  if (fs.existsSync(agentsDir)) {
    for (const f of fs.readdirSync(agentsDir)) if (f.endsWith(".json")) fs.rmSync(path.join(agentsDir, f), { force: true });
  }
}
