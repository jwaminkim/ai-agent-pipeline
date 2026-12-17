import { NextResponse } from "next/server";
import { isRunning, readPidInfo, resetProgress } from "@/lib/engineProcess";
import { reportDocs } from "@/lib/engineBridge";

// 진행 기록 초기화 — 요구사항 파일을 바꿨거나 데모 ↔ 실제 모드를 바꿀 때 처음부터 다시 시작하기 위해 쓴다.
// 지우기 전에 지금까지 만든 문서(기획서 · 설계서 · 보고서 · 이슈 · 사용량)를 결과물 폴더 docs\ai-pipeline\ 에 보관한다.
export async function POST() {
  if (isRunning(readPidInfo().pid)) {
    return NextResponse.json({ ok: false, error: "엔진이 실행 중입니다. 먼저 중지해주세요." }, { status: 409 });
  }
  let archived: string | null = null;
  try {
    archived = reportDocs.archive("초기화 전 보관");
  } catch {
    archived = null; // 보관에 실패해도 초기화는 진행한다 (화면에 보관 위치가 표시되지 않음)
  }
  resetProgress();
  return NextResponse.json({ ok: true, archived });
}
