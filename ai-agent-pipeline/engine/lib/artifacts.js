/**
 * 단계별 산출물 저장 + 에이전트에게 넘길 입력 파일
 *
 * - state/artifacts/<stage>.json : 엔진이 쓰는 원본. 재개할 때 여기서 앞 단계 결과를 다시 읽는다.
 * - state/handoff/<name>.json    : 에이전트가 읽을 사본. 긴 설계/계약을 명령줄 인자로 넘기면
 *   Windows 길이 제한(약 32,000자)에 걸리므로 파일로 만들고 경로만 프롬프트에 적는다.
 *   원본과 나눈 이유: 에이전트가 사본을 고쳐도 엔진이 쓰는 원본은 바뀌지 않게 하기 위함.
 */
const path = require("path");
const crypto = require("crypto");
const { readJSON, writeJSONAtomic } = require("./atomicFile");

const STATE_DIR = path.join(__dirname, "..", "..", "state");
const ARTIFACTS_DIR = path.join(STATE_DIR, "artifacts");
const HANDOFF_DIR = path.join(STATE_DIR, "handoff");

function artifactPath(stageId) {
  return path.join(ARTIFACTS_DIR, `${stageId}.json`);
}

/** 저장할 때마다 새 버전을 부여한다 — 승인은 이 버전에 묶여, 다시 만든 산출물에 지난 승인이 쓰이지 않는다 */
function saveArtifact(stageId, result) {
  const artifact = { stage: stageId, version: crypto.randomUUID(), saved_at: new Date().toISOString(), result };
  writeJSONAtomic(artifactPath(stageId), artifact);
  return artifact;
}

function loadArtifact(stageId) {
  return readJSON(artifactPath(stageId), null);
}

/** @returns 에이전트가 읽을 파일의 절대경로 */
function writeHandoff(name, data) {
  const p = path.join(HANDOFF_DIR, `${name}.json`);
  writeJSONAtomic(p, data);
  return p;
}

module.exports = { saveArtifact, loadArtifact, writeHandoff, HANDOFF_DIR };
