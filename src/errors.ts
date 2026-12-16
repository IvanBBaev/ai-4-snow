// The exit-code contract (docs/BACKLOG.md "Shared contract") and the errors that
// map onto it. Every failing exit prints one JSON envelope on stdout.

import type { Attempt } from "./analyzer/attempts.js";

/** Exit codes, keyed to the agent's next action. */
export const EXIT = {
  /** The script ran; the answer is in `result`. */
  ok: 0,
  /** The script ran and threw or did not compile: fix it and retry. */
  script: 1,
  /** Proven not to have run (auth, instance, CSRF, network, timeout before the POST). */
  notRun: 2,
  /** Not sent: the script must change or the user must decide (blocked, protected). */
  notSent: 3,
  /** The POST was sent and no result came back: never re-run a write blindly. */
  unknown: 4,
  /** Usage, configuration or input error. */
  usage: 64,
  /** A bug in ai-4-snow. */
  internal: 70,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

/**
 * What a `precondition` names: a check that failed before the script's first line (B-279, OD-32).
 * `schema` is the wrapper's check of the names the knowledge could not confirm (exit 1: edit the
 * script and run again); every other kind is a decision for the user or the story (exit 3).
 * The kinds after `schema` are reserved here, one row each in OUTCOME_TABLE naming the item that
 * fills it (the implementation plan's §3.1): no other item adds one of them in W1-W4.
 */
export const PRECONDITION_KINDS = [
  "schema",
  "update-set",
  "scope",
  "policy",
  "production",
  "production-unknown",
  "table-access",
  "plan",
  "frame",
  "approval",
  "id-collision",
  "not-built",
  "horizon-unknown",
  "never",
  "atf-runner",
  "smtp",
] as const;

export type PreconditionKind = (typeof PRECONDITION_KINDS)[number];

/**
 * The reasons of `failure: "frame"` (the reserved row below; story-v1 section 6): B-902's six,
 * then B-908's `horizon`, `kind-not-enabled`, `cadence` and `reserved`, and the refusals every
 * frame check makes before the frame's own fields: a `protected` profile, `ci` (`CI` or
 * `GITHUB_ACTIONS` with a real transport) and the `account` (one's own outside a single-user
 * `synthetic` PDI, or a declared account other than the frame's). src/story/types.ts and
 * src/story/data/refusals.v1.json repeat this list; test/story/frame.test.js compares them.
 */
export const FRAME_REASONS = [
  "expired",
  "class-not-enabled",
  "widen-needed",
  "env-role",
  "unsigned",
  "wrong-key",
  "horizon",
  "kind-not-enabled",
  "cadence",
  "reserved",
  "protected",
  "ci",
  "account",
] as const;

export type FrameReason = (typeof FRAME_REASONS)[number];

/** The exit code of a proven precondition: 1 for `schema`, else 3 (the user or the story decides). */
export function preconditionExit(kind: PreconditionKind): ExitCode {
  return kind === "schema" ? EXIT.script : EXIT.notSent;
}

export type LocalFailure = "usage" | "input" | "config" | "knowledge" | "internal";

export class CliError extends Error {
  constructor(
    message: string,
    readonly exit: ExitCode,
    readonly failure: string,
    readonly hint?: string,
    /** Extra envelope fields, e.g. needsUserConfirmation. */
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/** Wrong command, flag or argument. */
export class UsageError extends CliError {
  constructor(message: string, hint?: string) {
    super(message, EXIT.usage, "usage", hint);
  }
}

/** The script (or another input) is missing, unreadable or invalid. */
export class InputError extends CliError {
  constructor(message: string, hint?: string) {
    super(message, EXIT.usage, "input", hint);
  }
}

/** An instance profile or the config folder is missing or invalid. */
export class ConfigError extends CliError {
  constructor(message: string, hint?: string) {
    super(message, EXIT.usage, "config", hint);
  }
}

/**
 * A protected instance refused the command before any request (exit 3). The message steers the
 * agent to the user and never names the bypass flag. With `refusal`, the instance is read-only
 * and the command would write (OD-11, B-227): no confirmation helps (`needsUserConfirmation:
 * false`), and `next` says that no flag unlocks it.
 */
export class ProtectedError extends CliError {
  constructor(instance: string, message: string, refusal?: { next: string; analysis?: Record<string, unknown> }) {
    super(
      message,
      EXIT.notSent,
      "protected",
      undefined,
      refusal
        ? { instance, needsUserConfirmation: false, ran: "no", next: refusal.next, ...(refusal.analysis ? { analysis: refusal.analysis } : {}) }
        : { instance, needsUserConfirmation: true },
    );
  }
}

/**
 * The analyzer refused the script before anything was sent (exit 3, SAN-10). `next` says
 * whether to edit the script or to ask the user; `analysis` lists the findings.
 */
export class BlockedError extends CliError {
  constructor(message: string, details: { instance: string; next: string; analysis: Record<string, unknown>; attempt?: Attempt }) {
    const { attempt } = details;
    super(message, EXIT.notSent, "blocked", undefined, {
      instance: details.instance,
      ran: "no",
      next: details.next,
      ...(attempt?.stopRetrying ? { stopRetrying: true } : {}),
      ...(attempt?.repeat ? { repeat: true } : {}),
      ...(attempt ? { attempt: attempt.attempt } : {}),
      analysis: details.analysis,
    });
  }
}

/** The local knowledge base is missing or does not have what was asked. */
export class KnowledgeError extends CliError {
  constructor(message: string, hint?: string) {
    super(message, EXIT.usage, "knowledge", hint);
  }
}

export interface ErrorEnvelope {
  v: 1;
  command: string;
  ok: false;
  failure: string;
  message: string;
  hint?: string;
  instance?: string;
  needsUserConfirmation?: boolean;
  ran?: "no";
  next?: string;
  stopRetrying?: true;
  repeat?: true;
  attempt?: number;
  analysis?: Record<string, unknown>;
  /** `analysis`, when the KB rules judged the refused script against the instance's knowledge; added as it is printed (FIX-011). */
  untrusted?: string[];
  warnings?: string[];
}

/** Maps anything thrown to its envelope and exit code; unknown errors are internal (70). */
export function toEnvelope(command: string, error: unknown): { exit: ExitCode; envelope: ErrorEnvelope } {
  if (error instanceof CliError) {
    return {
      exit: error.exit,
      envelope: {
        v: 1,
        command,
        ok: false,
        failure: error.failure,
        message: error.message,
        ...(error.hint ? { hint: error.hint } : {}),
        ...error.details,
      },
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { exit: EXIT.internal, envelope: { v: 1, command, ok: false, failure: "internal", message } };
}

/** True for a write to a closed pipe (e.g. `ai-4-snow guide | head`). */
export function isBrokenPipe(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "EPIPE";
}

/** Whether a row's `ran` is proven by the run's nonce, or not a run's at all (`absent`: nothing was sent). */
type RowRan = "yes" | "no" | "unknown" | "absent";

/**
 * One outcome of a run (QM-5): failure × `ran` × exit × `next` × `writesMayHaveCommitted` ×
 * `needsUserConfirmation`, as data. README, `--help`, the schemas and the SKILL note follow it;
 * test/cli/contract.test.js reaches every `built` row by its `scenario` (a fake-fetch scenario of
 * that file) and checks the document against the row. A `reserved` row belongs to the item it
 * names: that item fills it (its scenario and its wording) and edits no other file for the value.
 */
export interface OutcomeRow {
  /** `ok` for a script that ran and returned. */
  failure: string;
  /** `precondition.kind`, `error.kind` or the reason that tells rows of one failure apart. */
  kind?: string;
  ran: RowRan;
  exit: ExitCode;
  /** What `next` tells the agent, in short; `-` when the document has none. */
  next: string;
  /** `write-mode`: set when the run was in write mode (and only then). */
  writesMayHaveCommitted: "never" | "write-mode";
  needsUserConfirmation: boolean | null;
  status: "built" | "reserved";
  /** The item that built the row, or that fills a reserved one. */
  item: string;
  /** The fake-fetch scenario of test/cli/contract.test.js that reaches a built row. */
  scenario?: string;
}

const built = (item: string, scenario: string, row: Omit<OutcomeRow, "status" | "item" | "scenario">): OutcomeRow => ({
  ...row,
  status: "built",
  item,
  scenario,
});
const reserved = (
  item: string,
  row: Omit<OutcomeRow, "status" | "item" | "scenario" | "writesMayHaveCommitted" | "needsUserConfirmation"> &
    Partial<Pick<OutcomeRow, "needsUserConfirmation">>,
): OutcomeRow => ({
  writesMayHaveCommitted: "never",
  needsUserConfirmation: null,
  ...row,
  status: "reserved",
  item,
});

const refusal = (item: string, kind: PreconditionKind): OutcomeRow =>
  reserved(item, { failure: "precondition", kind, ran: "no", exit: EXIT.notSent, next: "the check's own instruction", needsUserConfirmation: false });

export const OUTCOME_TABLE: readonly OutcomeRow[] = [
  built("B-279", "read-returns", { failure: "ok", ran: "yes", exit: EXIT.ok, next: "-", writesMayHaveCommitted: "never", needsUserConfirmation: null }),
  built("B-255", "script-throws", {
    failure: "script",
    ran: "yes",
    exit: EXIT.script,
    next: "write mode: do not re-run, check the effects, then run only the remaining rows",
    writesMayHaveCommitted: "write-mode",
    needsUserConfirmation: null,
  }),
  built("B-279", "compile-proven", {
    failure: "script",
    kind: "compile",
    ran: "no",
    exit: EXIT.script,
    next: "fix the script and run it again: nothing ran",
    writesMayHaveCommitted: "never",
    needsUserConfirmation: null,
  }),
  built("B-279", "schema-before-line-1", {
    failure: "precondition",
    kind: "schema",
    ran: "no",
    exit: EXIT.script,
    next: "fix the names in precondition.missing and run it again: nothing ran",
    writesMayHaveCommitted: "never",
    needsUserConfirmation: false,
  }),
  built("B-232", "no-marker", {
    failure: "unknown",
    ran: "unknown",
    exit: EXIT.unknown,
    next: "write mode: do not re-run, check the effects with a read-only script",
    writesMayHaveCommitted: "never",
    needsUserConfirmation: null,
  }),
  // FIX-035 (OD-32): an R, E or T marker of the run without the M marker after it.
  built("FIX-035", "marker-without-meta", {
    failure: "unknown",
    ran: "unknown",
    exit: EXIT.unknown,
    next: "read mode: may be run again; write mode: do not re-run, check the effects with a read-only script",
    writesMayHaveCommitted: "never",
    needsUserConfirmation: null,
  }),
  built("B-279", "compile-unproven", {
    failure: "unknown",
    kind: "compile",
    ran: "unknown",
    exit: EXIT.unknown,
    next: "write mode: do not re-run, check the effects with a read-only script",
    writesMayHaveCommitted: "never",
    needsUserConfirmation: null,
  }),
  built("B-232", "timeout-after-post", {
    failure: "timeout",
    ran: "unknown",
    exit: EXIT.unknown,
    next: "write mode: do not re-run, check the effects with a read-only script",
    writesMayHaveCommitted: "never",
    needsUserConfirmation: null,
  }),
  built("B-232", "interrupted-after-post", {
    failure: "interrupted",
    ran: "unknown",
    exit: EXIT.unknown,
    next: "write mode: do not re-run, check the effects with a read-only script",
    writesMayHaveCommitted: "never",
    needsUserConfirmation: null,
  }),
  built("B-279", "auth-refused", { failure: "auth", ran: "no", exit: EXIT.notRun, next: "-", writesMayHaveCommitted: "never", needsUserConfirmation: null }),
  built("B-279", "instance-hibernating", {
    failure: "instance",
    ran: "no",
    exit: EXIT.notRun,
    next: "-",
    writesMayHaveCommitted: "never",
    needsUserConfirmation: null,
  }),
  built("B-279", "csrf-rejected", { failure: "csrf", ran: "no", exit: EXIT.notRun, next: "-", writesMayHaveCommitted: "never", needsUserConfirmation: null }),
  built("B-279", "transport-before-post", {
    failure: "transport",
    ran: "no",
    exit: EXIT.notRun,
    next: "-",
    writesMayHaveCommitted: "never",
    needsUserConfirmation: null,
  }),
  built("B-279", "blocked-by-analyzer", {
    failure: "blocked",
    ran: "no",
    exit: EXIT.notSent,
    next: "edit the script, or ask the user when the finding says so",
    writesMayHaveCommitted: "never",
    needsUserConfirmation: null,
  }),
  built("B-227", "protected-read-only", {
    failure: "protected",
    ran: "no",
    exit: EXIT.notSent,
    next: "no flag unlocks a write on a protected instance",
    writesMayHaveCommitted: "never",
    needsUserConfirmation: false,
  }),
  built("B-279", "usage-error", { failure: "usage", ran: "absent", exit: EXIT.usage, next: "-", writesMayHaveCommitted: "never", needsUserConfirmation: null }),
  built("B-279", "input-missing", {
    failure: "input",
    ran: "absent",
    exit: EXIT.usage,
    next: "-",
    writesMayHaveCommitted: "never",
    needsUserConfirmation: null,
  }),
  built("B-279", "config-missing", {
    failure: "config",
    ran: "absent",
    exit: EXIT.usage,
    next: "-",
    writesMayHaveCommitted: "never",
    needsUserConfirmation: null,
  }),
  refusal("B-265", "update-set"),
  refusal("B-220", "scope"),
  refusal("B-966", "policy"),
  refusal("B-268", "production"),
  refusal("B-969", "production-unknown"),
  refusal("B-917", "table-access"),
  refusal("B-916", "plan"),
  refusal("B-917", "frame"),
  refusal("B-914", "approval"),
  refusal("B-911", "id-collision"),
  refusal("B-948", "not-built"),
  refusal("B-915", "horizon-unknown"),
  built("B-034", "never-before-line-1", {
    failure: "precondition",
    kind: "never",
    ran: "no",
    exit: EXIT.notSent,
    next: "the never list refuses a target: no flag unlocks it; tell the user",
    writesMayHaveCommitted: "never",
    needsUserConfirmation: false,
  }),
  refusal("B-027", "atf-runner"),
  refusal("B-027", "smtp"),
  reserved("B-024", { failure: "io", ran: "no", exit: EXIT.notRun, next: "the journal's folder must be writable" }),
  reserved("B-922", { failure: "budget", ran: "no", exit: EXIT.notSent, next: "the story's budget is spent" }),
  reserved("B-034", { failure: "never", ran: "no", exit: EXIT.notSent, next: "the never list refuses the target" }),
  reserved("B-920", { failure: "stopped", ran: "no", exit: EXIT.notSent, next: "the story was stopped" }),
  reserved("B-908", { failure: "frame", ran: "no", exit: EXIT.notSent, next: "the frame's reason says what to do (env-role among them)" }),
  built("B-023", "unresolved-write", {
    failure: "unresolved",
    ran: "no",
    exit: EXIT.notSent,
    next: "history resolve <runId>",
    writesMayHaveCommitted: "never",
    needsUserConfirmation: null,
  }),
  built("B-023, B-922", "busy-in-flight", {
    failure: "busy",
    kind: "inFlight",
    ran: "no",
    exit: EXIT.notRun,
    next: "wait for the run in flight; never start the script again",
    writesMayHaveCommitted: "never",
    needsUserConfirmation: null,
  }),
  reserved("B-912", { failure: "input", kind: "card-too-large", ran: "absent", exit: EXIT.usage, next: "split the change set" }),
  reserved("B-280", { failure: "suspect", ran: "yes", exit: EXIT.script, next: "never re-run a write" }),
  reserved("B-280", { failure: "setup", ran: "absent", exit: EXIT.notRun, next: "tell the user what to fix" }),
  built("B-271", "class-scoped-run", {
    failure: "class",
    ran: "no",
    exit: EXIT.notSent,
    next: "the data class does not allow the command: no flag unlocks it, a person lowers the class",
    writesMayHaveCommitted: "never",
    needsUserConfirmation: false,
  }),
  built("B-230", "mandate-expired", {
    failure: "mandate",
    ran: "no",
    exit: EXIT.notSent,
    next: "the authorisation record is missing, does not count or expired: no flag unlocks it, a person writes it",
    writesMayHaveCommitted: "never",
    needsUserConfirmation: false,
  }),
];
