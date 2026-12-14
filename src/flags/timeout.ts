// How long a run waits, and the way its POST goes (B-919's flag file for B-233, then B-023,
// Variant B): the --timeout bounds and their check, moved here from src/cli.ts unchanged, and
// sendRun and sendProbe, the only ways the CLI's run and probe reach the runner. B-233 fills
// cancelUnknown and B-023 inFlight; until then each refuses.

import type { InstanceProfile } from "../config.js";
import { UsageError } from "../errors.js";
import {
  DEFAULT_TIMEOUT_MS,
  probe,
  runScript,
  type ExecResult,
  type ProbeResult,
  type ProbeScript,
  type RunOptions,
  type RunResult,
  type SessionOptions,
} from "../runner.js";
import { notBuiltFlag } from "./not-built.js";

/** `--timeout` bounds (R-13); the HTTP client gives up at 300 s whatever we ask (B-105 lifts this). */
const MIN_TIMEOUT_SEC = 1;
const MAX_TIMEOUT_SEC = 3600;

/** `run --timeout <seconds>` (default 110): outside the bounds a usage error, before the script is read or anything sent. */
export function timeoutSeconds(values: { timeout?: string }): number {
  const timeoutSec = values.timeout ? Number(values.timeout) : DEFAULT_TIMEOUT_MS / 1000;
  if (!(timeoutSec >= MIN_TIMEOUT_SEC && timeoutSec <= MAX_TIMEOUT_SEC)) {
    throw new UsageError(`--timeout must be between ${MIN_TIMEOUT_SEC} and ${MAX_TIMEOUT_SEC} seconds`);
  }
  return timeoutSec;
}

/**
 * What a command's way to the runner knows of its call (B-919, for B-023): the command, its
 * history id, whether it writes, and the CLI's stderr for B-023's early line. Unused until B-023:
 * its in-flight lock and unresolved marker go here, before the sign-in, so a refusal sends nothing.
 */
export interface PostContext {
  command: "run" | "probe" | "doctor";
  /** The command's history id (run, probe); doctor's own for its sign-in. */
  id: string;
  /** `--write`, or a verdict whose mode is `write` (run only; probe and doctor never write). */
  writeMode: boolean;
  stderr: { write(chunk: string): unknown };
}

/** The run handler's POST: runner.ts's runScript, with the options as they are given. */
export function sendRun(profile: InstanceProfile, script: string, options: RunOptions, _post: PostContext): Promise<RunResult> {
  return runScript(profile, script, options);
}

/**
 * probe's sign-in, and its one POST with `script` (`probe --capabilities`): runner.ts's probe, with
 * the options as they are given. `probe`, `probe --capabilities` and `doctor --online` reach it.
 */
export function sendProbe(profile: InstanceProfile, options: SessionOptions & ProbeScript, _post: PostContext): Promise<ProbeResult & { exec?: ExecResult }> {
  return probe(profile, options);
}

/**
 * B-233 fills this: after an outcome with `ran: "unknown"` past the POST that is not an
 * interrupt (a timeout, a transport error, an answer that is not a script page), one cancel
 * request (`cancel_my_transaction.do`, never retried), and the result's `cancel` says whether it
 * was `requested` or `failed`; never after a completed page. The cancel must go in the session
 * that holds the transaction, before its logout (runner.ts's withExecutor, as the timeout's cancel
 * does), which this hook, called after sendRun returns, cannot do: B-233 decides whether to fill it
 * or remove it. Not called before B-233: until then it refuses `not-built`.
 */
export function cancelUnknown(_profile: InstanceProfile, _result: RunResult, _options: SessionOptions): Promise<RunResult> {
  return notBuiltFlag("B-233");
}

/**
 * B-023 fills this: a run's in-flight lock per instance key and script hash, taken before its
 * POST and held until its outcome is final (its TTL the run's timeout plus 60 s), and a write's
 * durable unresolved marker. Meanwhile the same script on the same instance exits 2 `busy` with
 * `inFlight`, and while a write's outcome stays unknown, 3 `unresolved`. Returns the lock's
 * release. Not called before B-023: until then it refuses `not-built`.
 */
export function inFlight(
  _ctx: { home: string; deps: { now: () => number } },
  _profile: InstanceProfile,
  _scriptHash: string,
  _timeoutMs: number,
): { release(): void } {
  return notBuiltFlag("B-023");
}
