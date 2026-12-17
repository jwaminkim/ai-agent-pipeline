import { NextResponse } from "next/server";
import { listAgentStatusCards } from "@/lib/state";

// 없으면 next build가 빌드 시점의 응답으로 고정해버린다
export const dynamic = "force-dynamic";

export async function GET() {
  const cards = listAgentStatusCards();
  return NextResponse.json({ agents: cards });
}
