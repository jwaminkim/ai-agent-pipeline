import { NextResponse } from "next/server";
import { aiProviders } from "@/lib/engineBridge";

export const dynamic = "force-dynamic";

/** 로그인 진행 상황: 로그인 주소 · 기기 코드 (토큰은 다루지 않는다) */
export async function GET() {
  return NextResponse.json(aiProviders.loginInfo());
}

/** [로그인 링크 열기] — 선택한 AI의 로그인 명령을 실행한다 */
export async function POST(req: Request) {
  const { provider, method } = await req.json();
  try {
    aiProviders.startLogin(provider, method);
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}

/** 로그인 취소 · 완료 뒤 정리 (로그인 주소가 담긴 기록을 지운다) */
export async function DELETE() {
  aiProviders.cancelLogin();
  return NextResponse.json({ ok: true });
}
