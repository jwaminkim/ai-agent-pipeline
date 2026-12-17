/**
 * 같은 단계의 이전 산출물과 새 산출물을 비교해 "바뀐 점"을 사람이 읽는 문장으로 만든다.
 * 승인 화면과 기획서 · 설계서 맨 위의 "vN — 바뀐 점"에 쓰인다.
 */
const keysOf = (o) => (o && typeof o === "object" && !Array.isArray(o) ? Object.keys(o) : []);
const namesOf = (arr) => (Array.isArray(arr) ? arr.map((x) => x?.name).filter(Boolean) : []);

function listDiff(label, before, after) {
  const added = after.filter((k) => !before.includes(k));
  const removed = before.filter((k) => !after.includes(k));
  return [
    ...added.map((k) => `추가: ${label} ${k}`),
    ...removed.map((k) => `삭제: ${label} ${k}`),
  ];
}

function planningChanges(prev, next) {
  const a = prev?.output?.requirements || [];
  const b = next?.output?.requirements || [];
  const byId = new Map(a.map((r) => [r.id, r]));
  const out = [];
  for (const r of b) {
    const old = byId.get(r.id);
    if (!old) out.push(`추가: ${r.id} ${r.title}`);
    else if (old.title !== r.title || old.description !== r.description || old.priority !== r.priority) out.push(`변경: ${r.id} ${r.title}`);
  }
  for (const r of a) if (!b.some((x) => x.id === r.id)) out.push(`삭제: ${r.id} ${r.title}`);
  return out;
}

function designChanges(prev, next) {
  const p = prev?.output || {};
  const n = next?.output || {};
  const out = [
    ...listDiff("기능", namesOf(p.features), namesOf(n.features)),
    ...listDiff("API", keysOf(p.api_spec), keysOf(n.api_spec)),
    ...listDiff("테이블", keysOf(p.db_schema), keysOf(n.db_schema)),
    ...listDiff("화면", namesOf(p.screens), namesOf(n.screens)),
  ];
  for (const k of keysOf(n.api_spec)) {
    if (keysOf(p.api_spec).includes(k) && JSON.stringify(p.api_spec[k]) !== JSON.stringify(n.api_spec[k])) out.push(`변경: API ${k}`);
  }
  for (const k of keysOf(n.db_schema)) {
    if (keysOf(p.db_schema).includes(k) && JSON.stringify(p.db_schema[k]) !== JSON.stringify(n.db_schema[k])) out.push(`변경: 테이블 ${k}`);
  }
  for (const [label, key] of [["기능", "features"], ["화면", "screens"]]) {
    const list = (o) => (Array.isArray(o[key]) ? o[key] : []);
    const before = new Map(list(p).map((x) => [x?.name, JSON.stringify(x)]));
    for (const x of list(n)) if (before.has(x?.name) && before.get(x.name) !== JSON.stringify(x)) out.push(`변경: ${label} ${x.name}`);
  }
  if (!out.length && p.architecture !== n.architecture) out.push("변경: 전체 구조 설명");
  return out;
}

/** @returns {string[]} 바뀐 점. 이전 산출물이 없으면 빈 배열 */
function describeChanges(stageId, prevResult, nextResult) {
  if (!prevResult) return [];
  if (stageId === "01-planning") return planningChanges(prevResult, nextResult);
  if (stageId === "03-design") return designChanges(prevResult, nextResult);
  return [];
}

module.exports = { describeChanges };
