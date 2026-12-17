import { NextResponse } from "next/server";
import { aiProviders } from "@/lib/engineBridge";

export const dynamic = "force-dynamic";

/** 실행 AI 목록 · 선택 · 연결 상태. ?check=claude 처럼 주면 그 AI의 연결을 확인한다 (설치 · 로그인 여부만, 계정 정보는 보내지 않음) */
export async function GET(req: Request) {
  const check = new URL(req.url).searchParams.get("check");
  return NextResponse.json({
    providers: aiProviders.publicInfo(),
    selected: aiProviders.selectedProvider(),
    status: check ? { [check]: aiProviders.checkProvider(check) } : {},
  });
}

export async function POST(req: Request) {
  const { provider } = await req.json();
  try {
    aiProviders.selectProvider(provider);
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
