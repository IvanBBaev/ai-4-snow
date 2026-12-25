// The journal lines a command writes around its POST (B-919's flag file, Variant B): the history
// module's options, a history line that never changes the outcome, the write-ahead `started`
// line and the --no-history gate of run's and probe's, moved here from src/cli.ts unchanged by
// B-919; B-024's strict write-ahead of a write-mode run (writeModeStarted) and the flags write
// mode refuses (refuseWriteModeFlags).

import path from "node:path";
import { pathsFor, type Env, type InstanceProfile } from "../config.js";
import { isBrokenPipe, UsageError } from "../errors.js";
import { appendHistory, historyFile, HistoryLockedError, type HistoryFs, type HistoryLine, type HistoryOptions } from "../history.js";
import { journalBoundAt, journalKey } from "../keys.js";
import { LockLostError, type LockOptions } from "../lock.js";
import type { IoDetail } from "../output.js";

/** What these functions read of the CLI's Context: a structural subset, so this file never imports cli.ts. */
export interface HistoryContext {
  io: { stderr: { write(chunk: string): unknown } };
  /**
   * `fs`, `processAlive` and `historyLock` are CliDeps' test seams, which no variable or option reaches: the durable append's file calls,
   * and its lock's liveness check and options.
   */
  deps: { env: Env; platform: NodeJS.Platform; now: () => number; fs?: HistoryFs; processAlive?: (pid: number) => boolean; historyLock?: LockOptions };
  /** The data folder, which holds the history. */
  home: string;
}

/** `--write` and the flags write mode refuses (B-024). */
export interface WriteModeValues {
  write?: boolean;
  "no-history"?: boolean;
  "no-rollback"?: boolean;
  raw?: boolean;
}

/** The Context of a command whose write-ahead --no-history turns off (run, probe --capabilities). */
export interface WriteAheadContext extends HistoryContext {
  values: WriteModeValues;
}

/** Writes to a sink; a closed pipe is ignored so it never changes the exit code (cli/context.ts's `write`). */
function write(sink: { write(chunk: string): unknown }, text: string): void {
  try {
    sink.write(text);
  } catch (error) {
    if (!isBrokenPipe(error)) throw error;
  }
}

/**
 * The history module's options (B-252): the old layout's history folder for the one-time sweep,
 * the key lookup for the sweep's HMACs (B-239), the clock, sweep warnings on stderr (and in `warnings`), and the test seams of the durable
 * append (B-024).
 */
export function historyOptions(ctx: Pick<HistoryContext, "io" | "deps" | "home">, warnings?: string[]): HistoryOptions {
  const paths = pathsFor(ctx.deps.env, ctx.deps.platform);
  return {
    legacy: path.join(paths.legacyDir, "history"),
    // B-239: the sweep's scriptHmac of an old started line, under its host's key when that key exists and is bound to the host.
    keyOf: (host) => journalKey({ configDir: paths.configDir, dataDir: ctx.home }, host),
    boundAt: (host) => journalBoundAt({ configDir: paths.configDir, dataDir: ctx.home }, host),
    now: ctx.deps.now(),
    warn: (message) => {
      warnings?.push(message);
      write(ctx.io.stderr, `ai-4-snow: warning: ${message}\n`);
    },
    ...(ctx.deps.fs ? { fs: ctx.deps.fs } : {}),
    lock: { ...(ctx.deps.processAlive ? { isAlive: ctx.deps.processAlive } : {}), ...ctx.deps.historyLock },
  };
}

/** Writes one history line; a failure is a warning (stderr plus `warnings`), never the outcome. */
export function historyWrite(ctx: HistoryContext, profile: InstanceProfile, line: () => HistoryLine, warnings?: string[]): string | undefined {
  try {
    return appendHistory(profile.name, line(), ctx.home, historyOptions(ctx, warnings));
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    const warning = `history not written: ${typeof code === "string" ? code : error instanceof Error ? error.message : String(error)}`;
    warnings?.push(warning);
    write(ctx.io.stderr, `ai-4-snow: warning: ${warning}\n`);
    return undefined;
  }
}

/**
 * A `started` line that had to be written before the POST and could not be: on a protected
 * instance (B-227), or in write mode on any profile (B-024). The command stops before the POST with
 * exit 2; write mode's `io` also says whether a later try may succeed (`retryable`).
 */
export interface WriteAheadFailure {
  message: string;
  io: IoDetail & { retryable?: boolean };
}

/**
 * Writes the write-ahead `started` line before anything is sent. On a protected instance the
 * line must exist first (OD-11): a failure returns `failure` (errno and the history file below
 * the data folder) and the caller stops before the POST with exit 2. Elsewhere a failure stays
 * a warning, as for every other history line.
 */
export function writeAhead(
  ctx: HistoryContext,
  profile: InstanceProfile,
  line: () => HistoryLine,
  warnings?: string[],
): { file?: string; failure?: WriteAheadFailure } {
  if (!profile.protected) return { file: historyWrite(ctx, profile, line, warnings) };
  try {
    return { file: appendHistory(profile.name, line(), ctx.home, historyOptions(ctx, warnings)) };
  } catch (error) {
    const code = failureCode(error);
    const io: IoDetail = { ...(code ? { code } : {}), path: path.relative(ctx.home, historyFile(profile.name, ctx.home)) };
    const why = failureWhy(error, code);
    return {
      failure: {
        io,
        message:
          `Not sent: the history line could not be written before the run (${why}: ${io.path} in the data folder), ` +
          `and nothing runs on the protected instance "${profile.name}" without it. Tell the user; the data folder must be writable.`,
      },
    };
  }
}

/** True for the journal's lock still held after the wait, or lost before the line was flushed (B-024). */
function lockFailure(error: unknown): error is Error {
  return error instanceof HistoryLockedError || error instanceof LockLostError;
}

/** The `io.code` of a history line that could not be written first: the errno, EBUSY for the journal's lock (B-024), else none. */
function failureCode(error: unknown): string | undefined {
  if (lockFailure(error)) return "EBUSY";
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

/** What the refusal's message says went wrong: the errno, the lock's holder, or the error's own words. */
function failureWhy(error: unknown, code: string | undefined): string {
  if (lockFailure(error)) return `EBUSY, ${error.message}`;
  return code ?? (error instanceof Error ? error.message : String(error));
}

/**
 * The write-ahead of `run` and `probe --capabilities`. In write mode (`--write`, or a verdict
 * whose mode is `write`) it is B-024's writeModeStarted, on every profile. Otherwise there is
 * none with --no-history (which a protected instance refuses earlier), else writeAhead's.
 */
export function journalAhead(
  ctx: WriteAheadContext,
  profile: InstanceProfile,
  line: () => HistoryLine,
  writeMode: boolean,
  warnings?: string[],
): { file?: string; failure?: WriteAheadFailure } {
  if (writeMode) return writeModeStarted(ctx, profile, line, warnings);
  return ctx.values["no-history"] ? {} : writeAhead(ctx, profile, line, warnings);
}

/** What the journal, the wrapper and the rollback context give a write: the hint of refuseWriteModeFlags. */
const WRITE_MODE_HINT =
  "The journal's started line is flushed to disk before the POST and keeps the script, its flags, reason and ticket: a run cut short reads back as " +
  "ran unknown, never as not run, and its run id ties it to the instance's execution history. The wrapper proves whether the script ran, so a " +
  "failed write is never re-run blind. The rollback context, which --write records, lets the user roll back the run's record changes in the instance.";

/**
 * B-024 (OD-55 I4-U6): a write is sent only once its `started` line is on disk and through the
 * wrapper, and with `--write` it records its rollback context. So `--no-history` and `--raw` are
 * refused in write mode, and `--no-rollback` with `--write` (without it, it changes nothing): exit
 * 64 on every profile, before any request. Without `verdict` only `--write` counts, so a caller
 * refuses before it reads the script; with it, also a write or tier-X operation the analyzer
 * found, once the verdict would send the script (a block, or a protected instance's refusal, comes
 * first). The message names only the flags given.
 */
export function refuseWriteModeFlags(values: WriteModeValues, verdict?: { mode: string; decision: string }): void {
  const byFlag = Boolean(values.write);
  if (!byFlag && !(verdict?.mode === "write" && (verdict.decision === "pass" || verdict.decision === "warn"))) return;
  const given = [
    ...(values["no-history"] ? ["--no-history"] : []),
    ...(values.raw ? ["--raw"] : []),
    ...(byFlag && values["no-rollback"] ? ["--no-rollback"] : []),
  ];
  if (!given.length) return;
  const why = byFlag
    ? "with --write: a write is sent only once its journal line is on disk, through the wrapper, recording its rollback context"
    : "in write mode (the analyzer found a write or a tier-X operation): a write is sent only once its journal line is on disk, and through the wrapper";
  throw new UsageError(`${given.join(" and ")} ${given.length > 1 ? "are" : "is"} refused ${why}. Drop ${given.length > 1 ? "them" : "it"}.`, WRITE_MODE_HINT);
}

/** Errno codes a later try may get past, as src/fs/errors.ts's isRetryableCode lists them (B-987 leaves one list). */
const RETRYABLE: ReadonlySet<string> = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY", "EAGAIN", "EINTR", "EMFILE", "ENFILE"]);

/**
 * B-024 (OD-55 I4-U6, OD-32 C12): a run in write mode, on any profile, sends nothing until its
 * `started` line is on disk: history.ts's durable append, which every history line goes through,
 * writes it under the journal's lock and flushes it (fsync). When that fails (an I/O error, or the
 * lock still held after its wait) it returns `failure`, and the run exits 2 with `failure: "io"`,
 * `ran: "no"` and `io: {code, path, retryable}`: the errno (`EBUSY` for the lock), the history
 * file relative to the data folder, and whether a later try may succeed. Nothing is sent.
 * `--no-history` and `--raw` never get this far (refuseWriteModeFlags, checked here again).
 */
export function writeModeStarted(
  ctx: WriteAheadContext,
  profile: InstanceProfile,
  line: () => HistoryLine,
  warnings?: string[],
): { file?: string; failure?: WriteAheadFailure } {
  refuseWriteModeFlags(ctx.values, { mode: "write", decision: "pass" });
  try {
    return { file: appendHistory(profile.name, line(), ctx.home, historyOptions(ctx, warnings)) };
  } catch (error) {
    return { failure: writeModeFailure(ctx, profile, error) };
  }
}

/** The `io` refusal of a write-mode run whose `started` line could not be made durable. */
function writeModeFailure(ctx: HistoryContext, profile: InstanceProfile, error: unknown): WriteAheadFailure {
  const code = failureCode(error);
  const own = (error as { retryable?: unknown } | null)?.retryable;
  const retryable = lockFailure(error) || (typeof own === "boolean" ? own : code !== undefined && RETRYABLE.has(code));
  const io = { ...(code ? { code } : {}), path: path.relative(ctx.home, historyFile(profile.name, ctx.home)), retryable };
  return {
    io,
    message:
      `Not sent: the run's started line could not be written to the journal and flushed to disk before the write (${failureWhy(error, code)}: ${io.path} in the data folder), ` +
      `and no write is sent without it. Tell the user; ${lockFailure(error) ? "the run can be sent once the other ai-4-snow process is done" : "the data folder must be writable, with free space"}.`,
  };
}
