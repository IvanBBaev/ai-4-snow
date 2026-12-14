// The journal lines a command writes around its POST (B-919's flag file for B-024, Variant B):
// the history module's options, a history line that never changes the outcome, the write-ahead
// `started` line and the --no-history gate of run's and probe's, moved here from src/cli.ts
// unchanged. B-024 fills writeModeStarted; until then it refuses.

import path from "node:path";
import { pathsFor, type Env, type InstanceProfile } from "../config.js";
import { isBrokenPipe } from "../errors.js";
import { appendHistory, historyFile, type HistoryLine, type HistoryOptions } from "../history.js";
import type { IoDetail } from "../output.js";
import { notBuiltFlag } from "./not-built.js";

/** What these functions read of the CLI's Context: a structural subset, so this file never imports cli.ts. */
export interface HistoryContext {
  io: { stderr: { write(chunk: string): unknown } };
  deps: { env: Env; platform: NodeJS.Platform; now: () => number };
  /** The data folder, which holds the history. */
  home: string;
}

/** The Context of a command whose write-ahead --no-history turns off (run, probe --capabilities). */
export interface WriteAheadContext extends HistoryContext {
  values: { "no-history"?: boolean };
}

/** Writes to a sink; a closed pipe is ignored so it never changes the exit code (cli.ts's `write`). */
function write(sink: { write(chunk: string): unknown }, text: string): void {
  try {
    sink.write(text);
  } catch (error) {
    if (!isBrokenPipe(error)) throw error;
  }
}

/**
 * The history module's options (B-252): the old layout's history folder for the one-time sweep,
 * the clock, and sweep warnings on stderr (and in `warnings`).
 */
export function historyOptions(ctx: Pick<HistoryContext, "io" | "deps">, warnings?: string[]): HistoryOptions {
  return {
    legacy: path.join(pathsFor(ctx.deps.env, ctx.deps.platform).legacyDir, "history"),
    now: ctx.deps.now(),
    warn: (message) => {
      warnings?.push(message);
      write(ctx.io.stderr, `ai-4-snow: warning: ${message}\n`);
    },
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

/** A `started` line a protected instance needs that could not be written (B-227): the command stops before the POST. */
export interface WriteAheadFailure {
  message: string;
  io: IoDetail;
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
    const code = (error as { code?: unknown }).code;
    const io: IoDetail = { ...(typeof code === "string" ? { code } : {}), path: path.relative(ctx.home, historyFile(profile.name, ctx.home)) };
    const why = typeof code === "string" ? code : error instanceof Error ? error.message : String(error);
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

/**
 * The write-ahead of `run` and `probe --capabilities`: none with --no-history (which a protected
 * instance refuses earlier), else writeAhead's. `writeMode` (`--write`, or a verdict whose mode is
 * `write`) is B-024's: today's rule does not depend on it.
 */
export function journalAhead(
  ctx: WriteAheadContext,
  profile: InstanceProfile,
  line: () => HistoryLine,
  _writeMode: boolean,
  warnings?: string[],
): { file?: string; failure?: WriteAheadFailure } {
  return ctx.values["no-history"] ? {} : writeAhead(ctx, profile, line, warnings);
}

/**
 * B-024 fills this: a run in write mode (`--write`, or a verdict whose mode is `write`) on any
 * profile appends its `started` line under the journal lock and fsyncs it before sending; when
 * that fails (an I/O error, or a lock still held after its wait) it returns `failure`, and the
 * run exits 2 with `failure: "io"` and nothing sent. Not called before B-024: until then it
 * refuses `not-built`.
 */
export function writeModeStarted(
  _ctx: WriteAheadContext,
  _profile: InstanceProfile,
  _line: () => HistoryLine,
  _warnings?: string[],
): { file?: string; failure?: WriteAheadFailure } {
  return notBuiltFlag("B-024");
}
