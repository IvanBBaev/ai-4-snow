// Local audit trail: every executed script and its result, one JSON line per run,
// in ~/.config/ai-4-snow/history/<instance>.jsonl. Credentials are never written.

import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { configHome } from "./config.js";
import type { RunResult } from "./runner.js";

export function recordRun(
  script: string,
  options: Record<string, unknown>,
  result: RunResult,
  home: string = configHome(),
  at: Date = new Date(),
): string {
  const dir = path.join(home, "history");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${result.instance}.jsonl`);
  const entry = { at: at.toISOString(), options, script, result };
  appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  return file;
}
