/**
 * 사용량 보고서의 내용 (reportDocs.js가 쓴다). 호출 기록(usageLog)과 진행 기록(events)을 정리만 하고 AI는 부르지 않는다.
 */
const { loadUsageLog } = require("./usageLog");
const { loadEvents, MAX_EVENTS } = require("./events");

const num = (n) => Number(n || 0).toLocaleString("ko-KR");
const usd = (n) => `$${Number(n).toFixed(n < 1 ? 3 : 2)}`;

function duration(ms) {
  const s = Math.round((ms || 0) / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return [h && `${h}시간`, m && `${m}분`, !h && s % 60 && `${s % 60}초`].filter(Boolean).join(" ") || "0초";
}

const WAIT_START = { wait_approval: "approval", decision_wait: "decision", doc_detected: "doc" };
const WAIT_END = { approved: "approval", feedback: "approval", decided: "decision", doc_choice: "doc" };
const PAUSE = ["stopped", "limit", "error"];

/**
 * 진행 기록으로 시간을 나눈다: 일한 시간(work) · 사람을 기다린 시간(human) · 멈춰 있던 시간(paused)
 * 일시 정지 뒤 이어서 시작했을 때 승인이 아직 안 끝났으면 다시 기다리는 시간으로 센다.
 */
function timeline(events, now = Date.now()) {
  const t = { work: 0, human: 0, paused: 0, waits: 0, humanByStage: {}, finished: false, start: null, end: null };
  const open = new Map(); // 아직 답하지 않은 것 → 단계
  let state = null;
  let prev = null;
  const add = (kind, ms) => {
    t[kind] += ms;
    if (kind === "human") {
      const stage = [...open.values()].pop() || "";
      t.humanByStage[stage] = (t.humanByStage[stage] || 0) + ms;
    }
  };
  for (const e of events) {
    const at = new Date(e.at).getTime();
    if (prev !== null && state) {
      // 멈췄다는 기록 없이 다시 시작했으면 예기치 않게 꺼져 있던 것이다
      add(["start", "resume"].includes(e.kind) && state === "work" ? "paused" : state, Math.max(0, at - prev));
    }
    if (t.start === null) t.start = at;
    prev = at;
    t.finished = e.kind === "done";
    if (WAIT_START[e.kind]) {
      open.set(WAIT_START[e.kind], e.stage || "");
      t.waits++;
    } else if (WAIT_END[e.kind]) open.delete(WAIT_END[e.kind]);
    else if (e.kind === "stage_start") open.clear(); // 새 단계를 시작했으면 기다리는 것이 없다
    state = e.kind === "done" ? null : PAUSE.includes(e.kind) ? "paused" : open.size ? "human" : "work";
  }
  if (prev !== null && state) add(state, Math.max(0, now - prev));
  t.end = t.finished || prev === null ? prev : now;
  return t;
}

function total(calls) {
  const sum = (k) => calls.reduce((a, c) => a + (Number(c[k]) || 0), 0);
  const priced = calls.filter((c) => typeof c.cost_usd === "number");
  return {
    count: calls.length,
    failed: calls.filter((c) => c.status && c.status !== "ok").length,
    unknown: calls.filter((c) => c.tokens_unknown && !c.dry_run).length,
    ms: sum("duration_ms"),
    input: sum("input_tokens"),
    write: sum("cache_write_tokens"),
    read: sum("cache_read_tokens"),
    output: sum("output_tokens"),
    cost: priced.length ? priced.reduce((a, c) => a + c.cost_usd, 0) : null,
  };
}

const cost = (n) => (typeof n === "number" ? usd(n) : "—");
const STATUS = { ok: "정상 응답", invalid: "형식이 틀린 답", timeout: "시간 초과", limit: "사용 한도", error: "오류", interrupted: "도중에 끊김" };
const TOKEN_HEAD = ["새 입력", "캐시 저장", "캐시 읽기", "출력"];
const tokenCells = (t) => [num(t.input), num(t.write), num(t.read), num(t.output)];

/** @param {{stageName: (id: string) => string, fmtTime: (iso: string) => string, usage: object, done: boolean}} tools done: 파이프라인이 끝났는지(완료 기록을 남기기 직전에 보관하므로 따로 받는다) */
function usageSections({ stageName, fmtTime, usage, done }) {
  const { calls } = loadUsageLog();
  const { events } = loadEvents();
  const pipeline = calls.filter((c) => !c.from_dashboard);
  const all = total(calls);
  const t = timeline(events);
  t.finished = t.finished || done;
  const ai = total(pipeline).ms;
  const sec = [];
  if (pipeline.length && pipeline.every((c) => c.dry_run)) {
    sec.push({ callout: "데모 모드 기록입니다. 파이프라인은 AI를 부르지 않아 토큰이 0입니다. CTO 질문과 기술 스택 추천은 데모 모드에서도 실제 AI를 부릅니다." });
  }
  if (all.unknown) sec.push({ callout: `토큰을 알 수 없는 호출이 ${all.unknown}번 있습니다(시간 초과, 끊김 등). 실제 사용량은 아래 합계보다 많을 수 있습니다.` });

  sec.push({ h: "1. 요약" });
  const rows = [];
  if (t.start !== null) {
    rows.push(
      [t.finished ? "전체 걸린 시간" : "지금까지 걸린 시간", { text: duration(t.end - t.start), sub: `${fmtTime(new Date(t.start).toISOString())} ~ ${t.finished ? fmtTime(new Date(t.end).toISOString()) : "진행 중"}` }],
      ["· AI가 일한 시간", duration(ai)],
      ["· 사람을 기다린 시간", `${duration(t.human)} (${t.waits}번)`],
      ["· 멈춰 있던 시간", { text: duration(t.paused), sub: "일시 정지, 사용 한도 대기, 오류로 꺼져 있던 시간" }],
      ["· 그 밖 (엔진 준비 등)", duration(Math.max(0, t.work - ai))]
    );
  }
  rows.push(
    ["AI 호출", `${all.count}번${all.failed ? ` (그중 성공하지 못한 호출 ${all.failed}번)` : ""}`],
    ["토큰", { text: `새 입력 ${num(all.input)} · 캐시 저장 ${num(all.write)} · 캐시 읽기 ${num(all.read)} · 출력 ${num(all.output)}`, sub: "캐시 읽기는 이미 보낸 내용을 다시 쓰는 것이라 같은 양의 새 입력보다 훨씬 적게 계산됩니다." }],
    ["환산 비용", { text: cost(all.cost), sub: "API 요금으로 바꿔 본 참고값입니다. 구독 요금제의 실제 청구액이 아닙니다." }]
  );
  sec.push({ table: { head: ["항목", "내용"], rows } });
  if (events.length >= MAX_EVENTS) sec.push({ p: `진행 기록은 최근 ${MAX_EVENTS}개만 남아 있어 시간이 실제보다 짧게 나올 수 있습니다.` });

  // 단계별
  const groups = new Map();
  for (const c of calls) {
    const key = c.from_dashboard ? c.agent : c.stage || "";
    groups.set(key, [...(groups.get(key) || []), c]);
  }
  const row = (name, list, wait) => {
    const g = total(list);
    return [name, [...new Set(list.map((c) => c.model).filter(Boolean))].join(", "), `${g.count}번${g.failed ? ` (실패 ${g.failed})` : ""}`, duration(g.ms), wait, ...tokenCells(g), cost(g.cost)];
  };
  const stageRows = [...groups].map(([key, list]) => row(list[0].from_dashboard ? `${key} (대시보드)` : stageName(key) || "—", list, t.humanByStage[key] ? duration(t.humanByStage[key]) : "—"));
  if (stageRows.length) stageRows.push(row("합계", calls, duration(t.human)));
  sec.push(
    { h: "2. 단계별" },
    { p: "호출이 2번 이상이면 다시 실행했거나, 개발 에이전트가 고쳤거나, 실패 원인을 분류한 것입니다." },
    { table: { head: ["단계", "모델", "호출", "AI 시간", "사람 대기", ...TOKEN_HEAD, "환산 비용"], rows: stageRows } }
  );

  sec.push(
    { h: "3. 호출별" },
    {
      table: {
        head: ["시작", "단계", "에이전트", "모델", "시간", ...TOKEN_HEAD, "왕복", "환산 비용", "결과"],
        rows: calls.map((c) => [
          fmtTime(c.at).slice(5), // 열이 많아 연도는 뺀다
          stageName(c.stage) || "—",
          c.agent,
          c.model || "",
          duration(c.duration_ms),
          ...(c.tokens_unknown && !c.dry_run ? ["알 수 없음", "", "", ""] : tokenCells(total([c]))),
          c.num_turns ? `${c.num_turns}번` : "—",
          cost(c.cost_usd),
          c.dry_run ? "데모" : STATUS[c.status || "ok"] || c.status,
        ]),
      },
    }
  );

  const problems = calls.flatMap((c) => {
    const where = [fmtTime(c.at), stageName(c.stage) || "—", c.agent];
    return [
      ...(c.status && c.status !== "ok" ? [[...where, STATUS[c.status] || c.status, c.error || ""]] : []),
      ...(c.denials?.length ? [[...where, "거부된 명령", [...new Set(c.denials)].join(", ")]] : []),
    ];
  });
  sec.push({ h: "4. 실패한 호출 · 거부된 명령" }, problems.length ? { table: { head: ["시작", "단계", "에이전트", "구분", "내용"], rows: problems } } : { p: "없음" });

  if (usage.last_5h) {
    const pct = (n) => (n != null ? `${n}%` : "알 수 없음");
    sec.push(
      { h: "5. 이 PC 전체 사용량 (로컬 세션 로그 기준)" },
      { p: `이 파이프라인 말고 다른 Claude Code 작업도 포함한 값입니다. 같은 메시지가 여러 번 세어져 실제보다 크게 나올 수 있습니다. 확인한 시각: ${fmtTime(usage.checked_at) || "알 수 없음"}` },
      {
        table: {
          head: ["구간", "입력 토큰", "출력 토큰", "한도 대비"],
          rows: [
            ["최근 5시간", num(usage.last_5h.input_tokens), num(usage.last_5h.output_tokens), pct(usage.plan_pct?.five_hour_pct)],
            ["최근 7일", num(usage.last_7d?.input_tokens), num(usage.last_7d?.output_tokens), pct(usage.plan_pct?.seven_day_pct)],
          ],
        },
      }
    );
  }
  return sec;
}

module.exports = { usageSections, timeline, duration };
