import { NextResponse } from "next/server";
import { readJSON, writeJSON } from "@/lib/state";

/**
 * 승인 화면의 응답. { <checkpoint>: { version, action, text, answers } }
 * - action "approve": 승인 (질문 답변 · 의견은 다음 단계 에이전트에게 전달)
 * - action "feedback": 의견 · 답변을 반영해 같은 단계를 다시 만든다
 * 산출물이 다시 만들어지면 버전이 달라 지난 응답은 무효가 된다.
 */
type Answer = { question: string; answer: string };
type Response = { version: string; action: "approve" | "feedback"; text?: string; answers?: Answer[] };
type PendingApproval = { checkpoint: string; stage: string; version: string };

export async function GET() {
  return NextResponse.json(readJSON<Record<string, Response | string>>("approvals.json", {}));
}

export async function POST(req: Request) {
  const body = (await req.json()) as { checkpoint: string; version: string; action?: string; text?: string; answers?: Answer[] };
  const action = body.action === "feedback" ? "feedback" : "approve";
  const { pending_approval: pending } = readJSON<{ pending_approval?: PendingApproval | null }>("pipeline_status.json", {});
  if (!pending || pending.checkpoint !== body.checkpoint || pending.version !== body.version) {
    return NextResponse.json(
      { ok: false, error: "승인할 결과가 바뀌었습니다. 화면의 최신 내용을 확인한 뒤 다시 눌러주세요." },
      { status: 409 }
    );
  }
  const answers = (body.answers || []).filter((a) => a && a.answer && a.answer.trim()).map((a) => ({ question: a.question, answer: a.answer.trim() }));
  const text = (body.text || "").trim();
  if (action === "feedback" && !text && !answers.length) {
    return NextResponse.json({ ok: false, error: "고칠 점이나 질문의 답을 먼저 적어주세요." }, { status: 400 });
  }
  const approvals = { ...readJSON<Record<string, unknown>>("approvals.json", {}), [body.checkpoint]: { version: body.version, action, text, answers } };
  writeJSON("approvals.json", approvals);
  return NextResponse.json({ ok: true });
}
