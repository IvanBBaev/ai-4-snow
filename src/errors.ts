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
