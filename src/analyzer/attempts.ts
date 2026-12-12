// The attempt guard (reviews/07 §8.2, SAN-11): an agent that keeps sending blocked scripts gets
// a deterministic stop signal. Counted per (instance, script file or stdin) in
// <data>/state/attempts.json, so it works with --no-history too; a script that passes resets it.
// The CLI cannot stop an agent; it says so early and explicitly.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

export const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
export const STOP_AFTER = 3;

interface Entry {
  /** Blocked attempts in a row within the window. */
  count: number;
  /** Time of the last blocked attempt (ms). */
  at: number;
  /** scriptHash of the last blocked attempt. */
  hash: string;
}

export interface Attempt {
  attempt: number;
  /** The script is identical to the last blocked one. */
  repeat: boolean;
  stopRetrying: boolean;
}

export function attemptsFile(home: string): string {
  return path.join(home, "state", "attempts.json");
}

/** The key of a script: the instance and the resolved file path, or `stdin`. */
export function attemptKey(instance: string, file: string | undefined): string {
  return `${instance}\n${file === undefined || file === "-" ? "stdin" : path.resolve(file)}`;
}

function load(file: string, now: number): Record<string, Entry> {
  let state: Record<string, Entry> = {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) state = parsed as Record<string, Entry>;
  } catch {
    // Missing or unreadable state starts over: the guard is advice, never the outcome.
  }
  for (const [key, entry] of Object.entries(state)) {
    if (!entry || typeof entry.at !== "number" || now - entry.at > ATTEMPT_WINDOW_MS) delete state[key];
  }
  return state;
}

function save(file: string, state: Record<string, Entry>): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  renameSync(temp, file);
}

/** Counts one blocked attempt and says whether the agent must stop. */
export function recordBlockedAttempt(home: string, key: string, hash: string, now: number): Attempt {
  const file = attemptsFile(home);
  const state = load(file, now);
  const last = state[key];
  const entry: Entry = { count: (last?.count ?? 0) + 1, at: now, hash };
  state[key] = entry;
  save(file, state);
  return { attempt: entry.count, repeat: last?.hash === hash, stopRetrying: entry.count >= STOP_AFTER };
}

/** A script that passed the analyzer resets the counter of its key. */
export function resetAttempts(home: string, key: string, now: number): void {
  const file = attemptsFile(home);
  const state = load(file, now);
  if (!(key in state)) return;
  delete state[key];
  save(file, state);
}
