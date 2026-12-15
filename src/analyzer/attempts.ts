// The attempt guard (reviews/07 §8.2, SAN-11): an agent that keeps sending blocked scripts gets
// a deterministic stop signal. Counted per (instance, script file or stdin) in
// <data>/state/attempts.json, so it works with --no-history too; a script that passes resets it.
// The CLI cannot stop an agent; it says so early and explicitly.
//
// The file is shared by every instance, so whoever rewrites it (a run here, the sweep in
// src/stores.ts) reads, changes and renames it under one lock, state/attempts.json.lock (FIX-046).

import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { errnoCode } from "../fs/errors.js";
import { acquireLock, LockLostError, retryFs, type Lock } from "../lock.js";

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

/** How long a writer pauses, in all, for another one; each holds the lock for one read and one rename. */
const LOCK_WAIT_MS = 2000;

/**
 * Runs `change` as the only writer of attempts.json; LockBusyError when another one holds its lock
 * for longer than LOCK_WAIT_MS. `change` checks held() before its rename, so one that was
 * suspended past the lock's time does not write over the next holder's save.
 */
export function withAttemptsLock<T>(home: string, change: (lock: Lock) => T): T {
  const lock = acquireLock(`${attemptsFile(home)}.lock`, { waitMs: LOCK_WAIT_MS, root: home });
  try {
    return change(lock);
  } finally {
    lock.release();
  }
}

/** The key of a script: the instance and the resolved file path, or `stdin`. */
export function attemptKey(instance: string, file: string | undefined): string {
  return `${instance}\n${file === undefined || file === "-" ? "stdin" : path.resolve(file)}`;
}

function load(file: string, now: number): Record<string, Entry> {
  let state: Record<string, Entry> = {};
  try {
    const parsed = JSON.parse(retryFs(() => readFileSync(file, "utf8"))) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) state = parsed as Record<string, Entry>;
  } catch {
    // Missing, broken or (after the retries) unreadable state starts over: the guard is advice, never the outcome.
  }
  for (const [key, entry] of Object.entries(state)) {
    if (!entry || typeof entry.at !== "number" || now - entry.at > ATTEMPT_WINDOW_MS) delete state[key];
  }
  return state;
}

/** Replaces the file by way of a new temporary one, never through a link at its name; `lock` is held when there is one. */
function save(file: string, state: Record<string, Entry>, lock: Lock | undefined): void {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    rmSync(temp, { force: true });
    writeFileSync(temp, `${JSON.stringify(state)}\n`, { mode: 0o600, flag: "wx" });
    if (lock && !lock.held()) throw new LockLostError(lock.file, lock.epoch);
    retryFs(() => renameSync(temp, file));
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/**
 * What acquireLock reports when the thing at the lock's name is no lock file (a folder, a link, a
 * file with a second name) or the epochs are used up: no command can take that lock.
 */
const UNUSABLE = new Set(["EISDIR", "ELOOP", "EMLINK", "EOVERFLOW"]);

/**
 * Runs `change` under the lock; without one when no command can take it (UNUSABLE), or the guard
 * would never count to its STOP again. Every other failure is thrown, as another command may hold
 * the lock meanwhile: a busy lock, no right to it, no free file descriptor.
 */
function changeAttempts<T>(home: string, change: (lock: Lock | undefined) => T): T {
  let locked = false;
  try {
    return withAttemptsLock(home, (lock) => {
      locked = true;
      return change(lock);
    });
  } catch (error) {
    if (locked || !UNUSABLE.has(errnoCode(error))) throw error;
    return change(undefined);
  }
}

/**
 * Counts one blocked attempt and says whether the agent must stop. It never throws: an attempt that
 * cannot be saved (another command holds the lock, the folder is read-only) is judged as the one
 * after those the file holds, so it is the STOP when two are saved.
 */
export function recordBlockedAttempt(home: string, key: string, hash: string, now: number): Attempt {
  const file = attemptsFile(home);
  const count = (keep?: (state: Record<string, Entry>) => void): Attempt => {
    const state = load(file, now);
    const last = state[key];
    const entry: Entry = { count: (last?.count ?? 0) + 1, at: now, hash };
    state[key] = entry;
    keep?.(state);
    return { attempt: entry.count, repeat: last?.hash === hash, stopRetrying: entry.count >= STOP_AFTER };
  };
  try {
    return changeAttempts(home, (lock) => count((state) => save(file, state, lock)));
  } catch {
    return count();
  }
}

/** A script that passed the analyzer resets the counter of its key. */
export function resetAttempts(home: string, key: string, now: number): void {
  const file = attemptsFile(home);
  // Nothing to reset, as for most runs: no lock is taken and nothing is written.
  if (!(key in load(file, now))) return;
  changeAttempts(home, (lock) => {
    const state = load(file, now);
    if (!(key in state)) return;
    delete state[key];
    save(file, state, lock);
  });
}
