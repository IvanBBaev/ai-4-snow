// The exit codes of a run's and of a story verb's answer.
import { EXIT, OUTCOME_TABLE, preconditionExit } from "../errors.js";
import { HOOK_FAILURES } from "../runner.js";
import type { Precondition } from "../protocol.js";

export type RunLike = { ok: boolean; failure?: string; ran?: string; precondition?: Precondition };

/** The exit code of a run/probe/discover result. */
export function runExit(result: RunLike): number {
  if (result.ok) return EXIT.ok;
  if (result.failure === "script") return EXIT.script;
  if (result.ran === "unknown") return EXIT.unknown;
  if (result.failure === "precondition" && result.precondition) return preconditionExit(result.precondition.kind);
  // B-023: a write of the same script whose outcome is unknown refused the run, nothing sent: the user decides (B-279's row).
  if (result.failure === "unresolved" && result.ran === "no") return EXIT.notSent;
  // FIX-080: a POST hook refused with its own failure (B-279's rows): a decision, not a failed connection.
  if (result.ran === "no" && (HOOK_FAILURES as readonly string[]).includes(result.failure ?? "")) return EXIT.notSent;
  return EXIT.notRun;
}

/**
 * The exit of a story verb's answer (B-919): as B-279's outcome table maps its failure, its `ran`
 * (a row without one is `absent`: a local failure, which an answer saying `ran: "no"` also matches)
 * and its kind (`precondition.kind`, `reason` or
 * `kind`) where rows of one failure differ: 1 for a script that failed, 2 for a proven not-run
 * (`io`, `busy`, …), 3 for a refusal, 4 for `ran: "unknown"`, 64 for usage. What the table does
 * not list follows `run`'s outcome(): what ran exits 1 (never re-run it as it is); what did not
 * run exits 1 for a `script` or a `schema` precondition, 3 for any other or no precondition kind
 * and 2 otherwise. `ran: "unknown"` exits 4 whatever else the answer says; only `ok: true` without a
 * failure exits 0. An `ok` that is not a boolean, `ok: true` with a failure, a failure without a
 * name or named `ok`, or one that does not say whether it ran, is a bug (70).
 */
export function storyExit(output: { ok: unknown; failure?: unknown; ran?: unknown; reason?: unknown; kind?: unknown; precondition?: unknown }): number {
  if (output.ran === "unknown") return EXIT.unknown;
  if (typeof output.ok !== "boolean") return EXIT.internal;
  if (output.ok) return output.failure === undefined ? EXIT.ok : EXIT.internal;
  if (typeof output.failure !== "string" || output.failure === "ok") return EXIT.internal;
  const ran = output.ran ?? "absent";
  const precondition = output.precondition as { kind?: unknown } | undefined;
  const kind = precondition?.kind ?? output.reason ?? output.kind;
  const match = (wanted: unknown) => {
    const rows = OUTCOME_TABLE.filter((row) => row.failure === output.failure && row.ran === wanted);
    return rows.find((candidate) => candidate.kind === kind) ?? rows.find((candidate) => candidate.kind === undefined);
  };
  const row = match(ran) ?? (ran === "no" ? match("absent") : undefined);
  if (row) return row.exit;
  if (ran === "yes") return EXIT.script;
  if (ran !== "no") return EXIT.internal;
  if (output.failure === "script") return EXIT.script;
  if (output.failure === "precondition") return kind === "schema" ? EXIT.script : EXIT.notSent;
  return EXIT.notRun;
}
