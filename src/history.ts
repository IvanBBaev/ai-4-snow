// Local audit trail, one JSON line per event in <data>/history/<instance>.jsonl (0600, folder
// 0700). Write-ahead: a `started` line before anything is sent, a `finished` line after; a
// started run without a finished line reads as ran "unknown" (the CLI died in between).
// Refusals are `blocked` lines. Result values are not kept unless AI4SNOW_HISTORY_RESULTS=full
// (never for protected instances): only their shape, size and hash (R-12). Credentials are
// never written. The history is a journal that keeps every entry until a person changes or
// purges it (`history purge`): nothing expires by age or size (OD-15).

import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { dataHome, type Env } from "./config.js";
import { resultShape } from "./output.js";

export const HISTORY_VERSION = 2;

export type HistoryCommand = "run" | "discover" | "probe";

export interface StartedEntry {
  v: 2;
  kind: "started";
  id: string;
  at: string;
  command: HistoryCommand;
  instance: string;
  host: string;
  user: string;
  cliVersion: string;
  flags: Record<string, unknown>;
  /** Filled by B-215 (`--reason`, `--ticket`). */
  reason: string | null;
  ticket: string | null;
  scriptSha256?: string;
  script?: string;
}

export interface Outcome {
  ok: boolean;
  failure?: string;
  ran?: string;
  cancel?: string;
  message?: string;
}

export interface ResultRecord {
  returned: boolean;
  shape?: unknown;
  bytes?: number;
  sha256?: string;
  /** Only with AI4SNOW_HISTORY_RESULTS=full on an unprotected instance. */
  value?: unknown;
}

export interface FinishedEntry {
  v: 2;
  kind: "finished";
  id: string;
  at: string;
  outcome: Outcome;
  result?: ResultRecord;
  durationMs?: number;
  /** The instance's own sys_script_execution_history record. */
  historyId?: string;
}

export interface BlockedEntry {
  v: 2;
  kind: "blocked";
  id: string;
  at: string;
  command: HistoryCommand;
  instance: string;
  decision: "blocked";
  failure: string;
  message: string;
  flags: Record<string, unknown>;
  /** Analyzer refusals (B-210): the verdict, without the script's values. */
  scriptSha256?: string;
  analysis?: {
    engine: string;
    decision: string;
    findings: { rule: string; action: string; line: number }[];
    suppressions?: { rule: string; line: number; reason: string }[];
    /** Blocked attempts at this script within 15 minutes (B-212). */
    attempt?: number;
  };
}

export type HistoryLine = StartedEntry | FinishedEntry | BlockedEntry;

/** One run as read back: the started line merged with its finished line. */
export interface HistoryRecord {
  id: string;
  at: string;
  command: HistoryCommand | "legacy";
  status: "finished" | "incomplete" | "blocked" | "legacy";
  decision?: "blocked";
  ok?: boolean;
  failure?: string;
  ran?: string;
  durationMs?: number;
  scriptSha256?: string;
  started?: StartedEntry;
  finished?: FinishedEntry;
  blocked?: BlockedEntry;
  legacy?: unknown;
}

export function historyFile(instance: string, home: string = dataHome()): string {
  return path.join(home, "history", `${instance}.jsonl`);
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function newRunId(): string {
  return randomUUID();
}

/** What a finished line keeps of a result: shape, size and hash; the value only when allowed. */
export function recordResult(returned: boolean, value: unknown, options: { env: Env; protected: boolean }): ResultRecord {
  if (!returned) return { returned: false };
  const json = JSON.stringify(value) ?? "null";
  const keep = options.env.AI4SNOW_HISTORY_RESULTS === "full" && !options.protected;
  return { returned: true, shape: resultShape(value), bytes: Buffer.byteLength(json), sha256: sha256(json), ...(keep ? { value } : {}) };
}

function appendLine(file: string, line: HistoryLine): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  appendFileSync(file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
  if (process.platform !== "win32") chmodSync(file, 0o600);
}

/** Appends one line to the instance's history and returns the file. */
export function appendHistory(instance: string, line: HistoryLine, home: string = dataHome(), _now = Date.now()): string {
  const file = historyFile(instance, home);
  appendLine(file, line);
  return file;
}

function parseLines(text: string): unknown[] {
  return text
    .split("\n")
    .filter((line) => line.trim())
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as unknown];
      } catch {
        return [];
      }
    });
}

function lineTime(line: unknown): number {
  const at = (line as { at?: unknown }).at;
  return typeof at === "string" ? Date.parse(at) : Number.NaN;
}

function rewrite(file: string, lines: string[]): void {
  const temp = `${file}.tmp-${process.pid}`;
  writeFileSync(temp, lines.length ? `${lines.join("\n")}\n` : "", { mode: 0o600 });
  renameSync(temp, file);
}

/** Every run of an instance, oldest first, with started and finished lines merged. */
export function readHistory(instance: string, home: string = dataHome()): HistoryRecord[] {
  const file = historyFile(instance, home);
  if (!existsSync(file)) return [];
  const records: HistoryRecord[] = [];
  const byId = new Map<string, HistoryRecord>();
  parseLines(readFileSync(file, "utf8")).forEach((line, index) => {
    const entry = line as Partial<HistoryLine> & { at?: string };
    if (entry.v !== HISTORY_VERSION) {
      records.push({ id: `legacy-${index + 1}`, at: entry.at ?? "", command: "legacy", status: "legacy", legacy: line });
      return;
    }
    if (entry.kind === "started") {
      const started = entry as StartedEntry;
      // Until a finished line arrives, nothing says whether the POST was sent: unknown.
      const record: HistoryRecord = {
        id: started.id,
        at: started.at,
        command: started.command,
        status: "incomplete",
        ran: "unknown",
        ...(started.scriptSha256 ? { scriptSha256: started.scriptSha256 } : {}),
        started,
      };
      byId.set(started.id, record);
      records.push(record);
    } else if (entry.kind === "finished") {
      const finished = entry as FinishedEntry;
      const record = byId.get(finished.id);
      if (!record) return;
      record.status = "finished";
      record.finished = finished;
      record.ok = finished.outcome.ok;
      if (finished.outcome.failure) record.failure = finished.outcome.failure;
      if (finished.outcome.ran) record.ran = finished.outcome.ran;
      else delete record.ran;
      if (finished.durationMs !== undefined) record.durationMs = finished.durationMs;
    } else if (entry.kind === "blocked") {
      const blocked = entry as BlockedEntry;
      records.push({
        id: blocked.id,
        at: blocked.at,
        command: blocked.command,
        status: "blocked",
        decision: "blocked",
        ok: false,
        failure: blocked.failure,
        ran: "no",
        blocked,
      });
    }
  });
  return records;
}

/** Removes the instance's history, or only the runs started before `before`. Returns counts. */
export function purgeHistory(instance: string, home: string = dataHome(), before?: number): { removed: number; kept: number } {
  const file = historyFile(instance, home);
  if (!existsSync(file)) return { removed: 0, kept: 0 };
  const lines = readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim());
  if (before === undefined) {
    rmSync(file, { force: true });
    return { removed: lines.length, kept: 0 };
  }
  const kept = lines.filter((line) => !(lineTime(parseLines(line)[0]) < before));
  rewrite(file, kept);
  return { removed: lines.length - kept.length, kept: kept.length };
}
