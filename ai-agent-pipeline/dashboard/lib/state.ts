import fs from "fs";
import path from "path";
import { atomicFile } from "@/lib/engineBridge";

// dashboard/ 와 engine/ 이 공유하는 최상위 state/ 폴더
export const STATE_DIR = path.join(process.cwd(), "..", "state");

export function readJSON<T>(relPath: string, fallback: T): T {
  try {
    const full = path.join(STATE_DIR, relPath);
    const raw = fs.readFileSync(full, "utf-8");
    return JSON.parse(raw.replace(/^\uFEFF/, "")) as T; // 메모장 등으로 저장한 파일의 BOM 허용
  } catch {
    return fallback;
  }
}

export function writeJSON(relPath: string, data: unknown) {
  atomicFile.writeJSONAtomic(path.join(STATE_DIR, relPath), data);
}

export function listAgentStatusCards() {
  const dir = path.join(STATE_DIR, "agents");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".status.json"))
    .map((f) => readJSON(path.join("agents", f), null))
    .filter(Boolean);
}
