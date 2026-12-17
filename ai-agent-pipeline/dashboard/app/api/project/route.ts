import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { readJSON, STATE_DIR } from "@/lib/state";
import { stagePlan, events, reportDocs, officeText } from "@/lib/engineBridge";
import { isRunning, progressInfo, readPidInfo } from "@/lib/engineProcess";
import CONFIG from "../../../../engine/config/pipeline.config.json";

// 없으면 next build가 빌드 시점의 응답으로 고정해버린다
export const dynamic = "force-dynamic";

const keys = (o: any) => (o && typeof o === "object" && !Array.isArray(o) ? Object.keys(o) : []);

/** 업로드 문서와 각 문서의 상태 (기획에 반영됨 · 새 파일 · 바뀜 · 반영 안 함) */
function uploads(status: any) {
  const dir = path.join(STATE_DIR, "uploads");
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => !f.startsWith(".")) : [];
  const base: { name: string; size: number; mtimeMs: number }[] | undefined = status.planned_files;
  const stateOf = (name: string) => {
    if ((status.ignored_files || []).includes(name)) return { name, state: "ignored" };
    if (!base) return { name, state: "new" };
    const st = fs.statSync(path.join(dir, name));
    const old = base.find((b) => b.name === name);
    if (!old) return { name, state: "new" };
    return { name, state: old.size !== st.size || old.mtimeMs !== Math.round(st.mtimeMs) ? "changed" : "used" };
  };
  return files.map((name) => ({ ...stateOf(name), problem: officeText.readProblem(path.join(dir, name)) }));
}

/** 승인 화면에 보여 줄 요약 (문서 전체는 /api/doc 에서) */
function approvalCard(status: any, selection: any) {
  const p = status.pending_approval;
  if (!p) return null;
  const art = readJSON<any>(`artifacts/${p.stage}.json`, null);
  const r = art?.result || {};
  const ver = status.doc_versions?.[p.stage] || { n: 1, changes: [] };
  const card: any = { ...p, docVersion: ver.n, changes: ver.changes || [] };
  if (p.stage === "01-planning") {
    const answered = (status.human_notes || []).filter((n: any) => n.stage === "01-planning").flatMap((n: any) => n.answers || []);
    const questions = (r.questions || [])
      .map((q: any) => (typeof q === "string" ? { question: q, assumption: "" } : q))
      .filter((q: any) => !answered.some((a: any) => a.question === q.question));
    card.questions = questions;
    card.facts = [
      ["요구사항", `${r.output?.requirements?.length || 0}개`],
      ["AI가 가정한 점", `${(r.assumptions || []).length}개`],
      ["AI의 질문", `${questions.length}개`],
    ];
  }
  if (p.stage === "03-design") {
    const o = r.output || {};
    card.facts = [
      ["기능", `${(o.features || []).length}개`],
      ["API", `${keys(o.api_spec).length}개`],
      ["테이블", `${keys(o.db_schema).length}개`],
      ["화면", `${(o.screens || []).length}개`],
    ];
    card.plan = r.stage_plan
      ? stagePlan.evaluatePlan(r.stage_plan, {
          selectedStages: selection.enabled_stages?.length ? selection.enabled_stages : CONFIG.presets["full-delivery"].enabledStages,
          autoSkip: selection.auto_skip !== false,
        })
      : null;
  }
  if (p.stage === "12-delivery") {
    card.reportName = reportDocs.REPORT_NAME[r.report_kind] || "납품 보고서";
    card.summary = r.summary || "";
    card.facts = [
      ["보고서", card.reportName],
      ["테스트", r.test_results || "—"],
    ];
  }
  return card;
}

export async function GET() {
  const status = readJSON<any>("pipeline_status.json", {});
  const selection = readJSON<any>("agent_selection.json", {});
  const issues = readJSON<any>("issues/issue_history.json", { issues: [] }).issues || [];
  const { pid } = readPidInfo();
  const decisionIssue = status.pending_decision ? issues.find((i: any) => i.id === status.pending_decision.issue_id) || null : null;
  const report = readJSON<any>("artifacts/12-delivery.json", null);
  return NextResponse.json({
    status,
    engine: { running: isRunning(pid), ...progressInfo() },
    events: (events.loadEvents().events || []).slice(-200),
    uploads: uploads(status),
    selection,
    tech: readJSON<any>("tech_stack.json", {}),
    approval: status.status === "waiting_for_human" ? approvalCard(status, selection) : null,
    decision: decisionIssue,
    docChange: status.pending_doc_change || null,
    docs: {
      plan: fs.existsSync(path.join(STATE_DIR, "artifacts", "01-planning.json")),
      design: fs.existsSync(path.join(STATE_DIR, "artifacts", "03-design.json")),
      report: report ? reportDocs.REPORT_NAME[report.result?.report_kind] || "납품 보고서" : null,
      usage: ["usage_log.json", "usage_log_dashboard.json"].some((f) => fs.existsSync(path.join(STATE_DIR, f))),
      versions: status.doc_versions || {},
    },
    usage: readJSON("usage.json", null),
    issueCount: issues.length,
    pendingIssues: issues.filter((i: any) => i.status === "pending").length,
  });
}
