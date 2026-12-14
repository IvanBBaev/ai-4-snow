// Every sentence the CLI says about rolling a write run back (B-028, U5): one owner. A rollback
// is a person's action in the instance's UI, by the run's `historyId`; no command does it. The
// README, SKILL.md and SECURITY.md carry ROLLBACK_SENTENCE, which a doc test holds to this file.

/** What a rollback does not do, and the rule that follows from it. */
export const ROLLBACK_LIMITS =
  "records changed later are not restored; outbound calls, e-mail, events, async jobs and schema changes are not undone; never re-run it";

/** `rollbackUntil` and `historyExpires` when the instance's property, or its family default, did not give a date. */
export const UNKNOWN_DATE = "unknown";

/** The sentence in its general form, as the docs carry it. */
export const ROLLBACK_SENTENCE = rollbackSentence("<historyId>", "<date>");

/** Whether the run can be rolled back: from its history row's `rollback_context` ("unknown": the row could not be read). */
export type Reversible = "run" | "none" | "unknown";

/** The handles of a write run that a `next` names. */
export interface RollbackHandles {
  historyId?: string;
  reversible: Reversible;
  rollbackUntil: string;
}

/** The documented path to the rollback, with its deadline, and what it leaves alone. */
export function rollbackSentence(historyId: string, until: string): string {
  const when = until === UNKNOWN_DATE ? `a date this CLI could not read (rollbackUntil is "${UNKNOWN_DATE}")` : until;
  return `Script Execution History ${historyId} → Rollback Script Execution, until ${when}; ${ROLLBACK_LIMITS}`;
}

/** The undo part of a failed or unknown write's `next`. */
function undoText(handles: RollbackHandles): string {
  const { historyId, reversible, rollbackUntil } = handles;
  if (!historyId) return "No execution history id came back for this run, so it cannot be rolled back by id";
  if (reversible === "none") {
    return `No rollback context was recorded for this run (Script Execution History ${historyId}), so it cannot be rolled back; ${ROLLBACK_LIMITS}`;
  }
  const lead =
    reversible === "unknown"
      ? "Whether the run recorded a rollback context could not be read; if it did, the user can roll it back: "
      : "Ask the user to roll the run back: ";
  return `${lead}${rollbackSentence(historyId, rollbackUntil)}`;
}

/** B-255: what to do after a run in write mode failed (exit 1): its writes before the failure stay committed. */
export function writeFailureNext(handles: RollbackHandles): string {
  return (
    "Do not re-run this script: its writes before the failure may have committed. " +
    `${undoText(handles)}. Check their effects with a read-only script; then fix the script and run it only on the remaining rows.`
  );
}

/**
 * B-232, B-233: what to do after a run in write mode ended with an unknown outcome (exit 4). `history
 * resolve <runId>` is named only as not available yet, never as a line to run (B-921).
 */
export function writeUnknownNext(handles: RollbackHandles): string {
  return (
    "Do not re-run this script: it may have run, partly or wholly, and its writes may have committed. " +
    `${undoText(handles)}. Check their effects with a read-only script; then run it only on the remaining rows. ` +
    "history resolve <runId> will settle such an outcome once B-921 builds it; it is not available yet."
  );
}

/** WRITE-NO-ROLLBACK's message and fix: the analyzer's warning for a write run that records no rollback. */
export const WRITE_NO_ROLLBACK_MESSAGE = "The script writes records and the run records no rollback, so its changes cannot be rolled back by their history id.";
export const WRITE_NO_ROLLBACK_FIX =
  "Run it with --write, which records rollback unless --no-rollback is given; a rollback is then the user's action in the instance's UI.";
