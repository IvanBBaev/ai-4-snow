// Per-instance lock for knowledge builds, and a retry wrapper for file operations that
// Windows refuses while another process (antivirus, indexer, an agent's grep) holds a handle.
//
// The lock is a file created with the "wx" flag (fails when it exists) holding
// {pid, host, startedAt}. A lock whose process is gone (same host) or that is older than
// STALE_LOCK_MS is stale and is taken over. Portable: no symlinks, no advisory locks.

import { closeSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";

export const STALE_LOCK_MS = 2 * 60 * 60_000;
/** A lock file that cannot be parsed is being written right now, unless it is older than this. */
const UNREADABLE_GRACE_MS = 10_000;

export interface LockInfo {
  pid: number;
  host: string;
  startedAt: string;
}

export interface Lock {
  file: string;
  info: LockInfo;
  /** The stale holder this lock replaced, when it took one over. */
  tookOver?: LockInfo;
  /** Removes the lock file if it is still ours; never throws. */
  release(): void;
}

export class LockBusyError extends Error {
  constructor(
    readonly file: string,
    readonly holder: LockInfo,
  ) {
    super(`locked since ${holder.startedAt} by process ${holder.pid} on ${holder.host}`);
    this.name = "LockBusyError";
  }
}

export interface LockOptions {
  /** Milliseconds since the epoch. */
  now?: () => number;
  pid?: number;
  host?: string;
  staleMs?: number;
  isAlive?: (pid: number) => boolean;
}

/** True while a process with this pid exists (EPERM: it exists but belongs to another user). */
export function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: unknown }).code === "EPERM";
  }
}

function readHolder(file: string): { raw: string; info?: LockInfo; mtimeMs: number } | undefined {
  try {
    const raw = readFileSync(file, "utf8");
    const mtimeMs = statSync(file).mtimeMs;
    try {
      const parsed = JSON.parse(raw) as Partial<LockInfo>;
      if (typeof parsed.pid === "number" && typeof parsed.host === "string" && typeof parsed.startedAt === "string") {
        return { raw, info: { pid: parsed.pid, host: parsed.host, startedAt: parsed.startedAt }, mtimeMs };
      }
    } catch {
      /* unreadable: judged by its age below */
    }
    return { raw, mtimeMs };
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * Takes the lock or throws LockBusyError with the live holder. A stale lock is replaced;
 * the result names the holder it replaced so the caller can warn.
 */
export function acquireLock(file: string, options: LockOptions = {}): Lock {
  const { now = Date.now, pid = process.pid, host = hostname(), staleMs = STALE_LOCK_MS, isAlive = processAlive } = options;
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  let tookOver: LockInfo | undefined;
  for (let attempt = 0; attempt < 5; attempt++) {
    const info: LockInfo = { pid, host, startedAt: new Date(now()).toISOString() };
    const body = `${JSON.stringify(info)}\n`;
    let fd: number | undefined;
    try {
      fd = openSync(file, "wx", 0o600);
    } catch (error) {
      if ((error as { code?: unknown }).code !== "EEXIST") throw error;
    }
    if (fd !== undefined) {
      try {
        writeSync(fd, body);
      } finally {
        closeSync(fd);
      }
      return { file, info, ...(tookOver ? { tookOver } : {}), release: () => releaseLock(file, body) };
    }
    const holder = readHolder(file);
    if (!holder) continue; // released between our open and our read
    const age = now() - (holder.info ? Date.parse(holder.info.startedAt) : holder.mtimeMs);
    const stale = holder.info
      ? !(age < staleMs) || (holder.info.host === host && holder.info.pid !== pid && !isAlive(holder.info.pid))
      : now() - holder.mtimeMs > UNREADABLE_GRACE_MS;
    if (!stale) throw new LockBusyError(file, holder.info ?? { pid: 0, host: "?", startedAt: new Date(holder.mtimeMs).toISOString() });
    // Remove the stale lock only if it is still the one we judged: another process may
    // have taken it over in the meantime.
    const again = readHolder(file);
    if (again && again.raw === holder.raw) {
      try {
        unlinkSync(file);
      } catch (error) {
        if ((error as { code?: unknown }).code !== "ENOENT") throw error;
      }
      tookOver = holder.info ?? { pid: 0, host: "?", startedAt: new Date(holder.mtimeMs).toISOString() };
    }
  }
  const holder = readHolder(file)?.info;
  throw new LockBusyError(file, holder ?? { pid: 0, host: "?", startedAt: new Date(now()).toISOString() });
}

function releaseLock(file: string, body: string): void {
  try {
    if (readFileSync(file, "utf8") === body) unlinkSync(file);
  } catch {
    /* already gone, or taken over as stale: not ours to remove */
  }
}

/** Error codes Windows returns while another process holds a handle on the path. */
const TRANSIENT = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);
const RETRY_BUDGET_MS = 10_000;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export interface RetryOptions {
  platform?: NodeJS.Platform;
  sleep?: (ms: number) => void;
}

/**
 * Runs a synchronous file operation, retrying transient Windows errors with exponential
 * backoff (50 ms × 2^n, about 10 s in total), as graceful-fs does. Elsewhere it runs once.
 */
export function retryFs<T>(fn: () => T, options: RetryOptions = {}): T {
  const { platform = process.platform, sleep = sleepSync } = options;
  let waited = 0;
  for (let attempt = 0; ; attempt++) {
    try {
      return fn();
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      const delay = 50 * 2 ** attempt;
      if (platform !== "win32" || typeof code !== "string" || !TRANSIENT.has(code) || waited + delay > RETRY_BUDGET_MS) throw error;
      sleep(delay);
      waited += delay;
    }
  }
}
