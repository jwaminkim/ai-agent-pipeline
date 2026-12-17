import { NextResponse } from "next/server";
import { readJSON } from "@/lib/state";
import { stagePlan } from "@/lib/engineBridge";
import CONFIG from "../../../../engine/config/pipeline.config.json";

// 없으면 next build가 빌드 시점의 응답으로 고정해버린다
export const dynamic = "force-dynamic";

export async function GET() {
  const pipelineStatus = readJSON("pipeline_status.json", {});
  const usage = readJSON("usage.json", {
    checked_at: null,
    source: "not_checked",
    last_5h: { input_tokens: 0, output_tokens: 0, message_count: 0, earliest_ts: null },
    last_7d: { input_tokens: 0, output_tokens: 0, message_count: 0, earliest_ts: null },
    note: null,
    plan_pct: null,
  });
  // 설계 승인 카드에 "승인하면 실제로 적용될" 단계 계획을 보여준다 (엔진과 같은 함수로 계산)
  const design = readJSON<{ result?: { stage_plan?: unknown[] } } | null>("artifacts/03-design.json", null);
  const selection = readJSON<{ enabled_stages?: string[]; auto_skip?: boolean }>("agent_selection.json", {});
  const designPlan = design?.result?.stage_plan
    ? stagePlan.evaluatePlan(design.result.stage_plan, {
        selectedStages: selection.enabled_stages?.length ? selection.enabled_stages : CONFIG.presets["full-delivery"].enabledStages,
        autoSkip: selection.auto_skip !== false,
      })
    : null;
  return NextResponse.json({ pipelineStatus, usage, designPlan });
}
