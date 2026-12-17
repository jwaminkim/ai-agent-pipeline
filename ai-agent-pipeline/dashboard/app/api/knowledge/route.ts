import { NextResponse } from "next/server";
import { readJSON } from "@/lib/state";

// 없으면 next build가 빌드 시점의 응답으로 고정해버린다
export const dynamic = "force-dynamic";

export async function GET() {
  const data = readJSON("knowledge/patterns.json", { patterns: [] });
  return NextResponse.json(data);
}
