import { NextResponse } from "next/server";
import { readJSON, writeJSON } from "@/lib/state";

/** 진행 중에 바뀐 문서를 반영할지: now(바뀐 점만 기획부터) · later(다음 승인 때 다시 묻기) · ignore(반영 안 함) */
export async function POST(req: Request) {
  const { id, choice } = (await req.json()) as { id: string; choice: string };
  const pending = readJSON<{ pending_doc_change?: { id: string } | null }>("pipeline_status.json", {}).pending_doc_change;
  if (!pending || pending.id !== id) {
    return NextResponse.json({ ok: false, error: "이미 처리된 질문입니다. 화면을 새로 고쳐주세요." }, { status: 409 });
  }
  if (!["now", "later", "ignore"].includes(choice)) return NextResponse.json({ ok: false, error: "선택을 확인해주세요." }, { status: 400 });
  writeJSON("doc_change_response.json", { id, choice, at: new Date().toISOString() });
  return NextResponse.json({ ok: true });
}
