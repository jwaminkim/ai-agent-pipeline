import { NextResponse } from "next/server";
import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import { authCheck, aiProviders } from "@/lib/engineBridge";
import { LOG_FILE, PID_FILE, isRunning, progressInfo, readPidInfo } from "@/lib/engineProcess";

const ENGINE_DIR = path.join(process.cwd(), "..", "engine");
const STATE_DIR = path.join(process.cwd(), "..", "state");

export async function GET() {
  const { pid } = readPidInfo();
  return NextResponse.json({ running: isRunning(pid), pid, ...progressInfo() });
}

export async function POST(req: Request) {
  const { dryRun } = await req.json().catch(() => ({ dryRun: false }));

  const { pid } = readPidInfo();
  if (isRunning(pid)) {
    return NextResponse.json({ ok: false, error: "엔진이 이미 실행 중입니다." }, { status: 409 });
  }
  const progress = progressInfo();
  if (progress.hasProgress && progress.progressDryRun !== Boolean(dryRun)) {
    return NextResponse.json(
      {
        ok: false,
        error: `이전 진행 기록이 ${progress.progressDryRun ? "데모" : "실제"} 모드입니다. 모드를 바꾸려면 "초기화"를 누른 뒤 다시 시작해주세요.`,
      },
      { status: 409 }
    );
  }

  if (!dryRun) {
    const provider = aiProviders.selectedProvider();
    if (provider !== "claude") {
      const name = aiProviders.PROVIDERS[provider]?.name || provider;
      return NextResponse.json(
        { ok: false, error: `${name}로 파이프라인을 실행하는 기능은 아직 없습니다. 지금은 Claude Code로만 실제 실행할 수 있습니다 (데모 모드는 가능).` },
        { status: 400 }
      );
    }
    const auth = authCheck.checkClaudeAuth();
    if (!auth.installed) {
      return NextResponse.json(
        { ok: false, error: "claude 명령을 찾을 수 없습니다. Claude Code CLI를 설치해주세요." },
        { status: 400 }
      );
    }
    if (!auth.loggedIn) {
      return NextResponse.json(
        { ok: false, error: "Claude Code에 로그인되어 있지 않습니다. ⓪ 실행 AI 연결에서 로그인해주세요." },
        { status: 400 }
      );
    }
  }

  fs.mkdirSync(STATE_DIR, { recursive: true });
  const logStream = fs.openSync(LOG_FILE, "a");

  const child = spawn("node", ["orchestrator.js"], {
    cwd: ENGINE_DIR,
    detached: true,
    stdio: ["ignore", logStream, logStream],
    env: { ...process.env, CLAUDE_DRY_RUN: dryRun ? "1" : "0" },
  });
  child.unref();

  fs.writeFileSync(PID_FILE, JSON.stringify({ pid: child.pid, started_at: new Date().toISOString() }));

  return NextResponse.json({ ok: true, pid: child.pid });
}
