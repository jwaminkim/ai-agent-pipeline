/**
 * 진행 기록 (대시보드 "진행 기록"과 CTO 자동 알림의 원본)
 *
 * 엔진이 중요한 일이 생길 때마다 한 줄씩 남긴다. 대시보드는 이 기록으로 타임라인과
 * CTO의 자동 알림 문장을 만든다 — AI를 부르지 않으므로 토큰을 쓰지 않는다.
 *
 * kind (화면에서 색과 문구를 정하는 값):
 *   start · stage_start · stage_done · wait_approval · approved · feedback · approval_skipped ·
 *   auto_fix · auto_retry · assumed · decision_wait · decided · skip · limit · resume ·
 *   doc_detected · doc_choice · done · error · stopped
 */
const path = require("path");
const { readJSON, updateJSONAtomic } = require("./atomicFile");

const EVENTS_FILE = path.join(__dirname, "..", "..", "state", "events.json");
const MAX_EVENTS = 500;

function loadEvents() {
  return readJSON(EVENTS_FILE, { events: [] });
}

/** @param {{kind: string, stage?: string, text: string, detail?: string}} event */
function addEvent(event) {
  const entry = { id: `EV-${Date.now()}-${Math.floor(Math.random() * 1000)}`, at: new Date().toISOString(), ...event };
  updateJSONAtomic(EVENTS_FILE, (data) => ({ events: [...(data.events || []), entry].slice(-MAX_EVENTS) }), { events: [] });
  return entry;
}

module.exports = { loadEvents, addEvent, EVENTS_FILE, MAX_EVENTS };
