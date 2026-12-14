// `--approve <hash>` (B-919's flag file for B-931, Variant B): `run --write --approve <hash>` and
// the approveHash of `check --write` are B-931's. Until it fills this file the parser accepts the
// flag, no help text lists it, and `run` and `check` refuse it first, whatever its value.

import { notBuiltFlag } from "./not-built.js";

/**
 * The first step of `run` and `check`: `--approve` given, with any value (an empty one too),
 * refuses `not-built` (B-931): exit 3, before anything is read, written or sent.
 */
export function refuseApprove(values: { approve?: string }, command: "run" | "check"): void {
  if (values.approve !== undefined) notBuiltFlag("B-931", `${command} --approve`);
}

/** What B-931 binds once the input and the verdict exist (B-017's input, the target, the verdict). */
export interface ApproveInput {
  command: "run" | "check";
  values: { write?: boolean; approve?: string };
  /** The script as it will be sent (run) or judged (check). */
  script: string;
  /** The analyzer's verdict: its mode tells a write that `--write` did not name. */
  verdict: { decision: string; mode?: string };
  /** The profile a run is sent to; check may have none. */
  profile?: { name: string; protected: boolean };
}

/**
 * B-931 fills this: `run --write` without `--approve` posts nothing and exits 3 with
 * `needsUserConfirmation: true` and the hash; with `--approve` the binding is recomputed over the
 * bytes about to be sent and a mismatch is refused. Called in `run` and `check` once the script and
 * the verdict exist, before anything is printed or sent. On today's path, so it refuses nothing: a
 * no-op until B-931 (`--approve` itself is refused first by refuseApprove).
 */
export function approveGate(_input: ApproveInput): void {}

/**
 * B-931 fills this: `approveHash` in the dry run's and `check --write`'s document. On today's path,
 * so it adds nothing until B-931.
 */
export function approveFields(_input: ApproveInput): Record<string, never> {
  return {};
}
