// `--approve <hash>` (B-919's flag file for B-931, Variant B): `run --write --approve <hash>` and
// the approveHash of `check --write` are B-931's. Until it fills this file the parser accepts the
// flag, no help text lists it, and `run` and `check` refuse it first, whatever its value.

import type { InputRecord } from "../input-hash.js";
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
  /** The profile a run is sent to, by its name and protection only, never its credentials; check may have none. */
  profile?: { name: string; protected: boolean };
  /**
   * B-017's input of a run: its input.v0 record, built from the one read of the script and of every
   * `--file` and from the text the POST carries, and `hash`, H("input", record), the `inputHash` the
   * dry run prints and the started line keeps. The binding is checked against this, the bytes about
   * to be sent, never against a second read. `check` has none until B-931 gives it the run's flags.
   */
  input?: { hash: string; record: InputRecord };
}

/**
 * B-931 fills this: `run --write` without `--approve` posts nothing and exits 3 with
 * `needsUserConfirmation: true` and the hash; with `--approve` the binding is recomputed over the
 * bytes about to be sent (`input`) and a mismatch is refused. Called in `run` once B-017's input
 * exists, after the input hash and before the dry run's branch, and in `check` once the verdict
 * exists: before anything is printed or sent. On today's path, so it refuses nothing: a no-op until
 * B-931 (`--approve` itself is refused first by refuseApprove).
 */
export function approveGate(_input: ApproveInput): void {}

/**
 * B-931 fills this: `approveHash` in the dry run's and `check --write`'s document, from the same
 * object approveGate was given. On today's path, so it adds nothing until B-931.
 */
export function approveFields(_input: ApproveInput): Record<string, never> {
  return {};
}
