import { NextResponse } from "next/server";
import { stopEngine } from "@/lib/engineProcess";
import { events, usageLog } from "@/lib/engineBridge";

// 엔진 중지 — 진행 상태는 남으므로 다시 "시작"하면 멈춘 곳부터 이어진다
export async function POST() {
  const stopped = stopEngine();
  if (stopped) {
    // 사용량 보고서에서 끊긴 호출과 멈춰 있던 시간을 알 수 있게 남긴다
    usageLog.closeInterruptedCall("일시 정지로 끊김", Date.now());
    events.addEvent({ kind: "stopped", text: "일시 정지함" });
  }
  return NextResponse.json({ ok: true, stopped });
}
