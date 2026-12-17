import { NextResponse } from "next/server";
import { readJSON } from "@/lib/state";
import { issueLog } from "@/lib/engineBridge";

type Issue = {
  id: string;
  at: string;
  stage: string;
  requirement_ids: string[];
  classification: "bug" | "design" | "requirement";
  status: "resolved" | "pending" | "decided";
  title: string;
  description: string;
  resolution: string | null;
  reasoning?: string | null;
  decided_at?: string;
  can_proceed?: boolean;
  decision_action?: "retry" | "proceed" | "back_to_design";
};

export async function GET() {
  const data = readJSON<{ issues: Issue[] }>("issues/issue_history.json", { issues: [] });
  return NextResponse.json(data);
}

// 사람이 "결정 필요" 이슈에 결정을 입력할 때 사용 (프로젝트 탭의 결정 카드).
// action: "retry"(지시를 에이전트에게 전달해 다시 실행) | "proceed"(실패를 감수하고 다음 단계로) | "back_to_design"(설계부터 다시)
export async function POST(req: Request) {
  const body = await req.json();
  const { issueId, decisionText, action } = body as { issueId: string; decisionText: string; action: "retry" | "proceed" | "back_to_design" };

  const data = readJSON<{ issues: Issue[] }>("issues/issue_history.json", { issues: [] });
  const issue = data.issues.find((it) => it.id === issueId);
  if (!issue || issue.status !== "pending") {
    return NextResponse.json({ ok: false, error: "이미 처리됐거나 없는 이슈입니다." }, { status: 409 });
  }
  if (!decisionText?.trim() || !["retry", "proceed", "back_to_design"].includes(action) || (action === "proceed" && !issue.can_proceed)) {
    return NextResponse.json({ ok: false, error: "결정 내용과 처리 방법을 확인해주세요." }, { status: 400 });
  }
  issueLog.decideIssue(issueId, decisionText, action);
  return NextResponse.json({ ok: true });
}
