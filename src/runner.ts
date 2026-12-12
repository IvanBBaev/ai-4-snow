// Runs scripts on one instance: sign in, read the CSRF token from the
// Scripts - Background form, post each script, parse each answer, sign out.
// One session can carry many scripts (see withExecutor), which is how the
// knowledge extraction pages through large metadata tables.

import type { InstanceProfile } from "./config.js";
import { causeCodes, describeNetworkError, networkErrorMessage, stripQuery, type NetworkCause } from "./net-errors.js";
import { compileError, extractCsrfToken, isLoginPage, listFormFields, parseScriptResponse, SCRIPTS_PAGE, sourceAround } from "./page.js";
import { newNonce, parseOutput, wrapScript, type ScriptError } from "./protocol.js";
import { UiSession, type FetchLike } from "./session.js";

/**
 * Why a run did not produce a script result. "script" means it ran and failed;
 * "unknown" means the POST was sent and no parseable answer came back.
 */
export type FailureKind = "auth" | "csrf" | "transport" | "timeout" | "script" | "unknown" | "interrupted";

/** Outcome of asking the instance to cancel a transaction that outlived --timeout. */
export type CancelState = "requested" | "failed";

/** Whether the script ran: proven not, proven yes, or not knowable (POST sent, no result). */
export type Ran = "no" | "yes" | "unknown";

/** The request a session was in when it stopped. Only "post" can leave a partial run behind. */
export type Phase = "login" | "form" | "post" | "logout";

export { causeCodes } from "./net-errors.js";

export const NOT_RUN = "the script did not run";
export const MAY_HAVE_RUN = "the script may have run (partially); check its effects before re-running a write";

export interface ExecOptions {
  /** "global" or the sys_id of an application scope. */
  scope?: string;
  /** Record data changes for rollback (sys_rollback_context). */
  rollback?: boolean;
  /** Post the script as written, without the result/error wrapper. */
  raw?: boolean;
}

export interface SessionOptions {
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  /** Aborts the session from outside (SIGINT/SIGTERM/SIGHUP): failure "interrupted". */
  signal?: AbortSignal;
  /** Deadline of the final logout (default 10 s; 5 s after an interrupt). */
  logoutTimeoutMs?: number;
  /** Deadline of the cancel request after a POST timeout (default 15 s). */
  cancelTimeoutMs?: number;
}

const LOGOUT_TIMEOUT_MS = 10_000;
const INTERRUPTED_LOGOUT_TIMEOUT_MS = 5_000;
const CANCEL_TIMEOUT_MS = 15_000;

export type RunOptions = ExecOptions & SessionOptions;

/** The answer to one posted script. */
export interface ExecResult {
  ok: boolean;
  failure?: FailureKind;
  ran: Ran;
  /** Set when a POST timed out: whether the cancel request reached the instance. Never "confirmed". */
  cancel?: CancelState;
  message?: string;
  /** The network error code behind a transport/timeout/unknown failure, with a hint. */
  cause?: NetworkCause;
  scope?: string;
  result?: unknown;
  error?: ScriptError;
  platformError?: string;
  logs: string[];
  /** Anomalies in the output, e.g. ignored extra markers. */
  warnings?: string[];
  historyId?: string;
}

export interface RunResult extends ExecResult {
  instance: string;
  durationMs: number;
}

export interface ProbeResult {
  ok: boolean;
  instance: string;
  failure?: FailureKind;
  /** Always "no": probe never posts a script. */
  ran: "no";
  message?: string;
  cause?: NetworkCause;
  formFields?: string[];
  durationMs: number;
}

export interface ScriptExecutor {
  exec(script: string, options?: ExecOptions): Promise<ExecResult>;
  /** Names of the controls on the Scripts - Background form. */
  readonly formFields: string[];
}

export type SessionOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; failure: FailureKind; message: string; ran: Ran; phase: Phase; cause?: NetworkCause; cancel?: CancelState };

/** Default `--timeout` (R-13): below the 300 s undici header/body limits. */
export const DEFAULT_TIMEOUT_MS = 110_000;

/** The phase of a session, updated before each request. */
interface Tracker {
  phase: Phase;
}

type FormOrFailure = { csrfToken: string; fields: string[] } | { failure: FailureKind; message: string };

async function openForm(session: UiSession, profile: InstanceProfile, tracker: Tracker): Promise<FormOrFailure> {
  tracker.phase = "login";
  const login = await session.login(profile.user, profile.password);
  if (login.status >= 400) {
    return { failure: "auth", message: `login.do answered HTTP ${login.status}; ${NOT_RUN}` };
  }
  tracker.phase = "form";
  const page = await session.send("GET", SCRIPTS_PAGE);
  const csrfToken = page.status < 300 ? extractCsrfToken(page.text) : null;
  if (csrfToken) return { csrfToken, fields: listFormFields(page.text) };
  const where = page.location ? ` (redirected to ${stripQuery(page.location)})` : "";
  const why = isLoginPage(page.text) ? "the login was not accepted" : "the form did not render";
  return {
    failure: "auth",
    message:
      `${SCRIPTS_PAGE}: HTTP ${page.status}${where}, ${why}; ${NOT_RUN}. ` +
      "Needs a local (non-SSO, non-MFA) login of a user with the admin role.",
  };
}

async function postScript(
  session: UiSession,
  tracker: Tracker,
  csrfToken: string,
  script: string,
  options: ExecOptions,
): Promise<ExecResult> {
  const nonce = newNonce();
  const fields: Record<string, string> = {
    script: options.raw ? script : wrapScript(script, nonce),
    runscript: "Run script",
    sysparm_ck: csrfToken,
    sys_scope: options.scope ?? "global",
    quota_managed_transaction: "on",
  };
  if (options.rollback) fields.record_for_rollback = "on";
  tracker.phase = "post";
  const posted = await session.send("POST", SCRIPTS_PAGE, fields);
  const page = parseScriptResponse(posted.text);
  if (!page) {
    // Only two answers prove the processor never ran: the CSRF rejection and the login page.
    if (posted.text.trim() === "not authorized") {
      return { ok: false, failure: "csrf", ran: "no", message: `The instance rejected the CSRF token; ${NOT_RUN}`, logs: [] };
    }
    if (isLoginPage(posted.text)) {
      return { ok: false, failure: "auth", ran: "no", message: `The session was signed out before the POST was accepted; ${NOT_RUN}`, logs: [] };
    }
    return {
      ok: false,
      failure: "unknown",
      ran: "unknown",
      message: `${SCRIPTS_PAGE} answered HTTP ${posted.status} without a script result; ${MAY_HAVE_RUN}`,
      logs: [],
    };
  }
  const compile = page.platformError ? compileError(page.platformError) : undefined;
  const parsed = parseOutput(page.output, nonce, { printedOnly: Boolean(compile) });
  if (compile && page.platformError) {
    // A compile error replaces the platform's echo of the whole script with the lines around it.
    parsed.error = {
      kind: "compile",
      message: page.platformError,
      ...(compile.line !== undefined ? { line: compile.line, source: sourceAround(script, compile.line) } : {}),
    };
  }
  const platformError = compile ? undefined : page.platformError;
  const failed = Boolean(parsed.error || platformError);
  return {
    ok: !failed,
    ...(failed ? { failure: "script" as const } : {}),
    ran: "yes",
    scope: page.scope,
    ...(parsed.result !== undefined ? { result: parsed.result } : {}),
    ...(parsed.error ? { error: parsed.error } : {}),
    ...(platformError ? { platformError } : {}),
    logs: parsed.logs,
    ...(parsed.warnings ? { warnings: parsed.warnings } : {}),
    ...(page.historyId ? { historyId: page.historyId } : {}),
  };
}

/**
 * Opens one signed-in session, hands an executor to `work`, then signs out.
 * Session-level problems (login, form, network, overall timeout) come back as
 * a failed outcome; per-script problems come back from exec() itself.
 */
export async function withExecutor<T>(
  profile: InstanceProfile,
  options: SessionOptions,
  work: (executor: ScriptExecutor) => Promise<T>,
): Promise<SessionOutcome<T>> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let interrupted = false;
  const onInterrupt = (): void => {
    interrupted = true;
    controller.abort();
  };
  if (options.signal?.aborted) onInterrupt();
  options.signal?.addEventListener("abort", onInterrupt, { once: true });
  const session = new UiSession(profile.baseUrl, controller.signal, options.fetchImpl);
  const tracker: Tracker = { phase: "login" };
  try {
    if (interrupted) throw new Error("interrupted before the session started");
    const form = await openForm(session, profile, tracker);
    if ("failure" in form) return { ok: false, failure: form.failure, message: form.message, ran: "no", phase: tracker.phase };
    const executor: ScriptExecutor = {
      exec: (script, execOptions = {}) => postScript(session, tracker, form.csrfToken, script, execOptions),
      formFields: form.fields.filter((name) => name !== "sysparm_ck"),
    };
    return { ok: true, value: await work(executor) };
  } catch (error) {
    const failure = interrupted ? describeInterrupt(tracker.phase) : describeFailure(error, tracker.phase, controller.signal.aborted, timeoutMs);
    // A timed-out POST may still be running: ask the instance to cancel it (never retried).
    const cancel =
      failure.failure === "timeout" && tracker.phase === "post" && !interrupted
        ? await session.cancelTransaction(options.cancelTimeoutMs ?? CANCEL_TIMEOUT_MS)
        : undefined;
    return { ok: false, ...failure, ...(cancel ? { cancel } : {}) };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onInterrupt);
    const deadline = options.logoutTimeoutMs ?? (interrupted ? INTERRUPTED_LOGOUT_TIMEOUT_MS : LOGOUT_TIMEOUT_MS);
    await session.logout(deadline);
  }
}

/** A run stopped by SIGINT/SIGTERM/SIGHUP, classified by the phase it stopped in. */
export function describeInterrupt(phase: Phase): { failure: FailureKind; message: string; ran: Ran; phase: Phase } {
  const sent = phase === "post";
  return { failure: "interrupted", ran: sent ? "unknown" : "no", phase, message: `Interrupted during ${phase}; ${sent ? MAY_HAVE_RUN : NOT_RUN}` };
}

const TIMEOUT_CODES = new Set(["UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);

/** Classifies a thrown session error by the phase it happened in. */
export function describeFailure(
  error: unknown,
  phase: Phase,
  aborted: boolean,
  timeoutMs: number,
): { failure: FailureKind; message: string; ran: Ran; phase: Phase; cause?: NetworkCause } {
  const timedOut = aborted || causeCodes(error).some((code) => TIMEOUT_CODES.has(code));
  const sent = phase === "post";
  const consequence = sent ? MAY_HAVE_RUN : NOT_RUN;
  const network = aborted ? undefined : describeNetworkError(error);
  const cause = network ? { cause: { code: network.code, hint: network.hint } } : {};
  if (timedOut) {
    const limit = aborted ? `within ${Math.round(timeoutMs / 1000)}s` : "before the HTTP client's own timeout";
    return { failure: "timeout", ran: sent ? "unknown" : "no", phase, message: `No answer ${limit} during ${phase}; ${consequence}`, ...cause };
  }
  const detail = networkErrorMessage(error, network);
  return sent
    ? { failure: "unknown", ran: "unknown", phase, message: `${detail} during ${phase}; ${consequence}`, ...cause }
    : { failure: "transport", ran: "no", phase, message: `${detail} during ${phase}; ${consequence}`, ...cause };
}

export async function runScript(profile: InstanceProfile, script: string, options: RunOptions = {}): Promise<RunResult> {
  const started = Date.now();
  const outcome = await withExecutor(profile, options, (executor) => executor.exec(script, options));
  const body: ExecResult = outcome.ok
    ? outcome.value
    : {
        ok: false,
        failure: outcome.failure,
        ran: outcome.ran,
        message: outcome.message,
        ...(outcome.cancel ? { cancel: outcome.cancel } : {}),
        ...(outcome.cause ? { cause: outcome.cause } : {}),
        logs: [],
      };
  return { ...body, instance: profile.name, durationMs: Date.now() - started };
}

/** Signs in and renders the form; runs nothing. Lists the form's field names. */
export async function probe(profile: InstanceProfile, options: SessionOptions = {}): Promise<ProbeResult> {
  const started = Date.now();
  const outcome = await withExecutor(profile, { timeoutMs: 60_000, ...options }, async (executor) => executor.formFields);
  const body = outcome.ok
    ? { ok: true, formFields: outcome.value }
    : { ok: false, failure: outcome.failure, message: outcome.message, ...(outcome.cause ? { cause: outcome.cause } : {}) };
  return { ...body, ran: "no", instance: profile.name, durationMs: Date.now() - started };
}
