import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { readJSON, writeJSON } from "@/lib/state";

const PIPELINE_CONFIG_PATH = path.join(process.cwd(), "..", "engine", "config", "pipeline.config.json");

export async function GET() {
  const config = JSON.parse(fs.readFileSync(PIPELINE_CONFIG_PATH, "utf-8"));
  // enabled_stages는 pipeline_status.json과 별도 파일에서 관리 (엔진이 진행상태를 갱신하는 파일과
  // 동시에 read-modify-write 하면서 한쪽 변경이 유실되는 경합 조건을 막기 위함)
  const selection = readJSON<{ enabled_stages?: string[]; auto_skip?: boolean; approval_level?: number; preset?: string }>("agent_selection.json", { enabled_stages: [] });
  return NextResponse.json({
    config,
    enabledStages: selection.enabled_stages || [],
    autoSkip: selection.auto_skip !== false,
    approvalLevel: selection.approval_level || 3,
    preset: selection.preset || null,
  });
}

// 프리셋 · 커스텀 체크 · 자동 건너뛰기 · 승인 받을 횟수를 agent_selection.json에 저장
export async function POST(req: Request) {
  const body = await req.json();
  const { enabledStages, autoSkip, approvalLevel, preset } = body as { enabledStages: string[]; autoSkip?: boolean; approvalLevel?: number; preset?: string };
  const level = [1, 2, 3].includes(Number(approvalLevel)) ? Number(approvalLevel) : 3;
  writeJSON("agent_selection.json", { enabled_stages: enabledStages, auto_skip: autoSkip !== false, approval_level: level, preset: preset || null });
  return NextResponse.json({ ok: true });
}
