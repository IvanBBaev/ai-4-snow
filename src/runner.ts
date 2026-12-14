// Runs scripts on one instance: sign in, read the CSRF token from the
// Scripts - Background form, post each script, parse each answer, sign out.
// One session can carry many scripts (see withExecutor), which is how the
// knowledge extraction pages through large metadata tables.

import type { InstanceProfile } from "./config.js";
import { causeCodes, describeNetworkError, networkErrorMessage, stripQuery, type NetworkCause } from "./net-errors.js";
import {
  classifyFormAnswer,
  classifyLoginAnswer,
  compileError,
  extractCsrfToken,
  isLoginPage,
  listFormFields,
  pageExcerpt,
  parseScriptResponse,
  SCRIPTS_PAGE,
  sourceAround,
  type AuthReason,
  type InstanceReason,
  type PageAnswer,
  type PageVerdict,
} from "./page.js";
import {
  newNonce,
  parseOutput,
  withTrailer,
  wrapScript,
  type CappedResult,
  type CaptureContext,
  type LiveIdentity,
  type PlatformMessages,
  type Precondition,
  type ScriptError,
  type WrapHooks,
} from "./protocol.js";
import { activeAuthFailure, AUTH_BACKOFF_MS, clearAuthFailure, recordAuthFailure, UiSession, type FetchLike, type PageResponse } from "./session.js";

/**
 * Why a run did not produce a script result. "script" means it ran and failed;
 * "unknown" means the POST was sent and no parseable answer came back, or a completed page
 * carried no marker of the wrapper (B-232). "precondition" means the wrapper's check before the
 * script's first line failed and said so with the run's nonce: nothing ran (B-279).
 */
export type FailureKind = "auth" | "instance" | "csrf" | "transport" | "timeout" | "script" | "unknown" | "interrupted" | "precondition";

/**
 * What lies behind an `auth` or `instance` failure. "backoff": refused locally after a recent
 * failed sign-in; "session_expired": the session ended between the form and the POST.
 */
export type FailureReason = AuthReason | InstanceReason | "backoff" | "session_expired";

const REASON_TEXT: Readonly<Record<FailureReason, string>> = {
  credentials: "the login was not accepted (user name or password)",
  mfa: "the instance asks this user for multi-factor authentication",
  sso: "the instance sends this login to single sign-on",
  locked: "the user account is locked",
  password_change: "the instance requires a new password for this user",
  hibernating: "the developer instance is hibernating",
  maintenance: "the instance is unavailable (maintenance, upgrade or restart)",
  no_access: "the user may not open Scripts - Background",
  elevation: "Scripts - Background needs an elevated role for this user",
  unknown: "the instance answered with a page ai-4-snow does not recognise",
  backoff: "a recent sign-in failed",
  session_expired: "the session was signed out before the POST was accepted",
};

/** A plain next step for each reason. */
export const REASON_HINT: Readonly<Record<FailureReason, string>> = {
  credentials:
    "Check SN_USER and SN_PASSWORD in the instance file; the user edits it, never paste a password into chat. Repeated failed logins can lock the account",
  mfa: "MFA is enforced for this user; see README → Authentication",
  sso: "This instance signs users in through single sign-on; ai-4-snow needs a local login. See README → Authentication",
  locked: "The account is locked; ask an instance administrator to unlock it before trying again",
  password_change: "The password must be changed; sign in once in a browser, set a new password, then update SN_PASSWORD",
  hibernating: "The developer instance is asleep; wake it on the developer portal, then try again",
  maintenance: "The instance is down or being upgraded; try again later",
  no_access: "The user needs the role named by the system property glide.script_processor.admin (default background_script_admin); see README → Authentication",
  elevation: "Scripts - Background needs an elevated role, which ai-4-snow cannot elevate to; see README → Authentication",
  unknown: "Open the instance in a browser as this user to see what it shows; the excerpt is the start of the page",
  backoff: "Report the earlier sign-in failure to the user and stop; do not retry. Signing in again sooner is the user's decision; see README → Authentication",
  session_expired: "The session ended early; running the same command again starts a new session",
};

/** Outcome of asking the instance to cancel a transaction that outlived --timeout, or whose POST an interrupt or a stop cut short (B-033). */
export type CancelState = "requested" | "failed";

/** Whether the script ran: proven not, proven yes, or not knowable (POST sent, no result). */
export type Ran = "no" | "yes" | "unknown";

/** The request a session was in when it stopped. Only "post" can leave a partial run behind. */
export type Phase = "login" | "form" | "post" | "logout";

export { causeCodes } from "./net-errors.js";

export const NOT_RUN = "the script did not run";
export const MAY_HAVE_RUN = "the script may have run (partially); check its effects before re-running a write";

/**
 * B-279: the platform refused to compile the wrapped page and no marker of the wrapper came back, so
 * nothing proves that the script did not run: the body is compiled by the wrapper's `before()`, whose
 * `P` marker is the proof of a syntax error. exit 4, like a page without markers.
 */
const COMPILE_UNPROVEN =
  "The platform reported a compile error for the page without the wrapper's marker, so nothing proves that the script did not run; " +
  "it may have run partly. Check its effects before re-running a write";

/** B-232 (OD-32): a completed page of a wrapped run that carries no marker of the wrapper. */
const UNFINISHED =
  "The page came back complete but without the wrapper's markers (for example after a cancelled transaction): " +
  "the wrapper did not finish; the script may have run partly. Check its effects before re-running a write";

/** The warning that goes with `platformLog` (B-255). */
function platformLogWarning(lines: number): string {
  return (
    `platformLog: ${lines} platform error line(s) came back that the script did not print (e.g. from a business rule it triggered); ` +
    "they did not decide the outcome. Check what the script read or wrote before relying on it"
  );
}

export interface ExecOptions {
  /** "global" or the sys_id of an application scope. */
  scope?: string;
  /** Record data changes for rollback (sys_rollback_context). */
  rollback?: boolean;
  /** Post the script as written, without the result/error wrapper. */
  raw?: boolean;
  /** The attribution comment appended after the script (B-215): every posted script has one (B-257). */
  trailer: string;
  /** Reach the script as `A4S.params` (`--file name=path`, B-614). */
  params?: Record<string, unknown>;
  /** The wrapper's result cap and schema assertion (B-613). */
  hooks?: WrapHooks;
}

/** What a POST hook learns: the instance profile's name and the session clock's time (`now`) of the call. No script text. */
export interface PostInfo {
  instance: string;
  at: number;
}

/**
 * Hooks around every script POST of a session (B-919): runScript's, probe's capability script
 * and each discover page that goes through withExecutor. Each is a no-op until its item fills it;
 * without them every request, outcome and timing is unchanged.
 */
export interface PostHooks {
  /**
   * Right before the POST is sent (B-023's in-flight lock and unresolved marker, B-920's stop
   * check). A throw or a rejection refuses it: nothing is sent, and the session ends with
   * `failure: "transport"`, `ran: "no"` and the error's message, so no later POST of the session
   * goes either. It is not asked once the session was aborted; an abort while it runs sends nothing.
   * Known gap (FIX-NEW-hook-refusal-ran): the outcome says `ran: "no"` even when an earlier POST of
   * the same session was sent; only single-POST sessions may fill it until that is fixed.
   */
  beforePost?: (post: PostInfo) => void | Promise<void>;
  /**
   * Once the POST is handed to the transport, before its answer (B-023's early line); never after
   * a refused POST. It only reports: its throw never changes the POST's outcome.
   */
  onPostSent?: (post: PostInfo) => void;
  /**
   * Every 500 ms while a POST is pending, never otherwise (B-920's stop sentinel). `true` stops the
   * session as an interrupt does (B-033): one cancel request (3 s), the logout (2 s), nothing else;
   * `failure: "interrupted"`, `ran: "unknown"`, `cancel`. Fail closed: a throw, a rejection or any
   * answer but `false` stops it too. While a poll is pending no other starts, and an answer that
   * comes after the POST's own is ignored. Known gap (FIX-NEW-pollstop-hang): a poll that never
   * settles blocks every later one, so its fill must answer within the interval.
   */
  pollStop?: () => boolean | Promise<boolean>;
}

export interface SessionOptions {
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  /**
   * Aborts the session from outside (SIGINT/SIGTERM/SIGHUP): failure "interrupted". A POST whose page
   * is still out gets one cancel request (3 s), then the logout (2 s), and nothing more is sent (B-033).
   */
  signal?: AbortSignal;
  /** Deadline of the final logout (default 10 s; 2 s after an interrupt, also one that comes while it runs). */
  logoutTimeoutMs?: number;
  /** Deadline of the cancel request after a POST timeout (default 15 s). */
  cancelTimeoutMs?: number;
  /** Config/data folder that keeps the auth backoff; without it there is no backoff. */
  home?: string;
  /** Sign in even within the backoff window of a failed sign-in. */
  retryAuth?: boolean;
  /** Clock of the auth backoff and of the POST hooks' `at` (default Date.now). */
  now?: () => number;
  /** Hooks around every script POST of the session (B-919); none by default. */
  postHooks?: PostHooks;
}

/** Why an `auth` or `instance` failure happened, with a next step; `excerpt` only for reason "unknown". */
export interface FailureDetail {
  reason?: FailureReason;
  hint?: string;
  /** At most 200 characters of the unrecognised page, with tokens and cookies redacted. */
  excerpt?: string;
}

const LOGOUT_TIMEOUT_MS = 10_000;
const CANCEL_TIMEOUT_MS = 15_000;
// B-033 (OD-55 I4-U17): after an interrupt or a stop, the cancel and the logout fit in bin.ts's 6 s grace.
const INTERRUPTED_CANCEL_TIMEOUT_MS = 3_000;
const INTERRUPTED_LOGOUT_TIMEOUT_MS = 2_000;

export type RunOptions = ExecOptions & SessionOptions;

/** The answer to one posted script. */
export interface ExecResult extends FailureDetail {
  ok: boolean;
  failure?: FailureKind;
  ran: Ran;
  /** Set when a POST timed out, or an interrupt or a stop cut it short (B-033): whether the cancel request reached the instance. Never "confirmed". */
  cancel?: CancelState;
  message?: string;
  /** The network error code behind a transport/timeout/unknown failure, with a hint. */
  cause?: NetworkCause;
  scope?: string;
  result?: unknown;
  /** The result was longer than the cap and stayed on the instance (B-613). */
  capped?: CappedResult;
  error?: ScriptError;
  /** `failure: "precondition"`: the check before the script's first line that failed (B-279). */
  precondition?: Precondition;
  /** The platform's error line; the failure only when no wrapper marker came back (B-255). */
  platformError?: string;
  /** With a wrapper marker: the platform's own error lines (e.g. a business rule's); never the outcome (B-255). */
  platformLog?: string[];
  logs: string[];
  /** Anomalies in the output, e.g. ignored extra markers. */
  warnings?: string[];
  /** Session messages the platform queued during the run (wrapper meta marker). */
  platformMessages?: PlatformMessages;
  /** The instance's glide.buildtag (wrapper meta marker). */
  build?: string;
  /** instance_name, instance_id and the session domain (wrapper meta marker, B-312). */
  live?: LiveIdentity;
  /** Current update set and application after the run (wrapper meta marker). */
  capture?: CaptureContext;
  historyId?: string;
  /**
   * sys_rollback_context of this run: only when it asked for rollback recording and the page's
   * status header links one, never from the script's output (B-255; the link: verify with B-219).
   */
  rollbackContext?: string;
}

export interface RunResult extends ExecResult {
  instance: string;
  durationMs: number;
}

export interface ProbeResult extends FailureDetail {
  ok: boolean;
  instance: string;
  failure?: FailureKind;
  /** "no" unless a script was posted (`probe --capabilities`). */
  ran: Ran;
  message?: string;
  cause?: NetworkCause;
  formFields?: string[];
  durationMs: number;
}

export interface ScriptExecutor {
  exec(script: string, options: ExecOptions): Promise<ExecResult>;
  /** Names of the controls on the Scripts - Background form. */
  readonly formFields: string[];
}

export type SessionOutcome<T> =
  | { ok: true; value: T }
  | ({ ok: false; failure: FailureKind; message: string; ran: Ran; phase: Phase; cause?: NetworkCause; cancel?: CancelState } & FailureDetail);

/** Default `--timeout` (R-13): below the 300 s undici header/body limits. */
export const DEFAULT_TIMEOUT_MS = 110_000;

/** The phase of a session, updated before each request. */
interface Tracker {
  phase: Phase;
  /** A script POST went to the transport and its complete page has not come back: only then does an abort count as one during the POST and cancel (B-033). */
  unanswered: boolean;
}

type FormFailure = { failure: "auth" | "instance"; message: string; reason: FailureReason; hint: string; excerpt?: string };
type FormOrFailure = { csrfToken: string; fields: string[] } | FormFailure;

/** The classified refusal of `page`, with an excerpt only when the page is not recognised. */
function refusal(page: string, answer: PageAnswer, verdict: PageVerdict, profile: InstanceProfile): FormFailure {
  const where = answer.location ? ` (redirected to ${stripQuery(answer.location)})` : "";
  const excerpt = verdict.reason === "unknown" ? pageExcerpt(answer.text) : undefined;
  return {
    failure: verdict.failure,
    reason: verdict.reason,
    message: `${page}: HTTP ${answer.status}${where}, ${REASON_TEXT[verdict.reason]}; ${NOT_RUN}`,
    hint: REASON_HINT[verdict.reason],
    ...(excerpt !== undefined ? { excerpt: profile.password ? excerpt.split(profile.password).join("[redacted]") : excerpt } : {}),
  };
}

async function openForm(session: UiSession, profile: InstanceProfile, tracker: Tracker): Promise<FormOrFailure> {
  const host = new URL(profile.baseUrl).host;
  tracker.phase = "login";
  const login = await session.login(profile.user, profile.password);
  const early = classifyLoginAnswer(login, host);
  if (early) return refusal("login.do", login, early, profile);
  tracker.phase = "form";
  const page = await session.send("GET", SCRIPTS_PAGE);
  const csrfToken = page.status < 300 ? extractCsrfToken(page.text) : null;
  if (csrfToken) return { csrfToken, fields: listFormFields(page.text) };
  return refusal(SCRIPTS_PAGE, page, classifyFormAnswer(page, host, login), profile);
}

/** Refuses a sign-in within the backoff window of a failed one (SEC-R-25); sends nothing. */
function backoff(profile: InstanceProfile, options: SessionOptions): SessionOutcome<never> | undefined {
  if (!options.home || options.retryAuth) return undefined;
  const active = activeAuthFailure(options.home, profile.name, options.now ?? Date.now);
  if (!active) return undefined;
  const minutes = (ms: number): number => Math.max(1, Math.ceil(ms / 60_000));
  const ago = minutes(AUTH_BACKOFF_MS - active.remainingMs);
  return {
    ok: false,
    failure: "auth",
    reason: "backoff",
    ran: "no",
    phase: "login",
    message:
      `A sign-in to ${profile.name} failed about ${ago} min ago (reason ${active.reason}); ai-4-snow does not sign in again ` +
      `for another ${minutes(active.remainingMs)} min, so that retries cannot lock the account; ${NOT_RUN}`,
    hint: REASON_HINT.backoff,
  };
}

/** How often pollStop is asked while a POST is pending (B-919). */
const POLL_STOP_MS = 500;

/** What postScript needs for the session's POST hooks (B-919). */
interface PostGate {
  hooks: PostHooks;
  /** The PostInfo of a hook called now. */
  info: () => PostInfo;
  /** The session's signal: once it is aborted, nothing more is sent. */
  signal: AbortSignal;
  /** Stops the session as the interrupt signal does. */
  stop: () => void;
}

/** beforePost refused a POST (B-919): nothing of it was sent. */
class PostRefused extends Error {
  constructor(readonly refusal: unknown) {
    super("beforePost refused the POST");
  }
}

/** Asks beforePost; its throw or rejection becomes PostRefused. An abort of the session, before or while it runs, is thrown as it is. */
async function askBeforePost(gate: PostGate, beforePost: NonNullable<PostHooks["beforePost"]>): Promise<void> {
  gate.signal.throwIfAborted();
  try {
    await untilAborted((async () => beforePost(gate.info()))(), gate.signal);
  } catch (error) {
    if (gate.signal.aborted) throw error;
    throw new PostRefused(error);
  }
  gate.signal.throwIfAborted();
}

/** Settles with `work`, or rejects with the signal's reason once it aborts first: no hook outlasts --timeout or an interrupt. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** onPostSent only reports: neither its throw nor the rejection of an async fill changes the POST's outcome. */
function notifySent(onPostSent: NonNullable<PostHooks["onPostSent"]>, post: PostInfo): void {
  try {
    const returned: unknown = onPostSent(post);
    if (returned instanceof Promise) returned.catch(() => undefined);
  } catch {
    /* the POST is in flight: its answer decides the outcome */
  }
}

/** Awaits the answer of a POST handed to the transport: onPostSent first, then pollStop every 500 ms until the answer, one poll at a time. */
async function whilePending(sending: Promise<PageResponse>, gate: PostGate): Promise<PageResponse> {
  const { onPostSent, pollStop } = gate.hooks;
  if (onPostSent) notifySent(onPostSent, gate.info());
  if (!pollStop) return await sending;
  let pending = true;
  let polling = false;
  const poll = async (): Promise<void> => {
    polling = true;
    let stop: boolean;
    try {
      stop = (await pollStop()) !== false;
    } catch {
      stop = true;
    } finally {
      polling = false;
    }
    if (stop && pending && !gate.signal.aborted) gate.stop();
  };
  const timer = setInterval(() => {
    if (!polling && !gate.signal.aborted) void poll();
  }, POLL_STOP_MS);
  timer.unref();
  try {
    return await sending;
  } finally {
    pending = false;
    clearInterval(timer);
  }
}

/** Posts one script; on a protected instance (`readOnly`) its wrapper has no write helpers (B-227). */
async function postScript(
  session: UiSession,
  tracker: Tracker,
  csrfToken: string,
  script: string,
  options: ExecOptions,
  readOnly: boolean,
  signal: AbortSignal,
  gate?: PostGate,
): Promise<ExecResult> {
  const nonce = newNonce();
  const hooks: WrapHooks = { ...options.hooks, ...(readOnly ? { readOnly: true } : {}) };
  const fields: Record<string, string> = {
    script: options.raw ? withTrailer(script, options.trailer) : wrapScript(script, nonce, options.params ?? {}, options.trailer, hooks),
    runscript: "Run script",
    sysparm_ck: csrfToken,
    sys_scope: options.scope ?? "global",
    quota_managed_transaction: "on",
  };
  if (options.rollback) fields.record_for_rollback = "on";
  // beforePost goes before the phase turns to "post": a refused POST was never sent.
  if (gate?.hooks.beforePost) await askBeforePost(gate, gate.hooks.beforePost);
  // B-033: once the session was aborted (an interrupt, a stop, --timeout), no POST leaves, whatever the transport does with the signal.
  signal.throwIfAborted();
  tracker.phase = "post";
  tracker.unanswered = true;
  const sending = session.send("POST", SCRIPTS_PAGE, fields);
  const posted = gate ? await whilePending(sending, gate) : await sending;
  tracker.unanswered = false;
  const page = parseScriptResponse(posted.text);
  if (!page) {
    // Only two answers prove the processor never ran: the CSRF rejection and the login page.
    if (posted.text.trim() === "not authorized") {
      return { ok: false, failure: "csrf", ran: "no", message: `The instance rejected the CSRF token; ${NOT_RUN}`, logs: [] };
    }
    if (isLoginPage(posted.text)) {
      return {
        ok: false,
        failure: "auth",
        reason: "session_expired",
        ran: "no",
        message: `The session was signed out before the POST was accepted; ${NOT_RUN}`,
        hint: REASON_HINT.session_expired,
        logs: [],
      };
    }
    return {
      ok: false,
      failure: "unknown",
      ran: "unknown",
      message: `${SCRIPTS_PAGE} answered HTTP ${posted.status} without a script result; ${MAY_HAVE_RUN}`,
      logs: [],
    };
  }
  const compiled = page.platformError ? compileError(page.platformError) : undefined;
  const parsed = parseOutput(page.output, nonce, { printedOnly: Boolean(compiled) });
  // B-279: a failed check of `before()` ends it with the `P` marker, which proves the script never
  // started: the only proof of `ran: "no"` after a POST besides the CSRF rejection and the login page.
  const refusal = options.raw ? undefined : parsed.refusal;
  if (refusal) {
    const wrapper = {
      ran: "no" as const,
      scope: page.scope,
      logs: parsed.logs,
      ...(parsed.warnings ? { warnings: parsed.warnings } : {}),
      ...(parsed.platformMessages ? { platformMessages: parsed.platformMessages } : {}),
      ...(parsed.build ? { build: parsed.build } : {}),
      ...(parsed.live ? { live: parsed.live } : {}),
      ...(page.historyId ? { historyId: page.historyId } : {}),
    };
    if (refusal.kind === "compile") {
      return {
        ok: false,
        failure: "script",
        ...wrapper,
        error: {
          kind: "compile",
          message: refusal.message,
          ...(refusal.line !== undefined ? { line: refusal.line, source: sourceAround(script, refusal.line) } : {}),
        },
      };
    }
    const { kind, message, missing, detail } = refusal;
    return {
      ok: false,
      failure: "precondition",
      message,
      ...wrapper,
      precondition: { kind, message, ...(missing ? { missing } : {}), ...(detail ? { detail } : {}) },
    };
  }
  // B-232 (OD-32, I2-PLAT-01): the wrapper prints a marker once the script returned or threw, so a
  // completed page of a wrapped run with no marker, no platform error line and no compile error
  // (a cancelled transaction, output cut short) means the wrapper did not finish: exit 4. The page
  // is complete, so the transaction has ended and no cancel follows (OD-32). --raw has no markers.
  if (!options.raw && !parsed.marked && (!page.platformError || compiled)) {
    return {
      ok: false,
      failure: "unknown",
      ran: "unknown",
      message: compiled ? COMPILE_UNPROVEN : UNFINISHED,
      ...(compiled && page.platformError ? { platformError: page.platformError } : {}),
      scope: page.scope,
      logs: parsed.logs,
      ...(page.historyId ? { historyId: page.historyId } : {}),
      ...(page.rollbackContext && options.rollback ? { rollbackContext: page.rollbackContext } : {}),
    };
  }
  // B-255 (I1-PLAT-01): once a wrapper marker was read, the wrapper decided the outcome, and a
  // platform line (a business rule's Evaluator: error) only goes to platformLog. The platform's
  // error line is the failure only when no marker came back: a compile error, an exception that
  // escaped the wrapper, or --raw.
  const fromPlatform = parsed.marked ? undefined : page.platformError;
  const compile = fromPlatform ? compiled : undefined;
  if (compile && fromPlatform) {
    // A compile error replaces the platform's echo of the whole script with the lines around it.
    parsed.error = {
      kind: "compile",
      message: fromPlatform,
      ...(compile.line !== undefined ? { line: compile.line, source: sourceAround(script, compile.line) } : {}),
    };
  }
  const platformError = compile ? undefined : fromPlatform;
  const failed = Boolean(parsed.error || platformError);
  const warnings = parsed.platformLog ? [...(parsed.warnings ?? []), platformLogWarning(parsed.platformLog.length)] : parsed.warnings;
  return {
    ok: !failed,
    ...(failed ? { failure: "script" as const } : {}),
    ran: "yes",
    scope: page.scope,
    ...(parsed.result !== undefined ? { result: parsed.result } : {}),
    ...(parsed.capped ? { capped: parsed.capped } : {}),
    ...(parsed.error ? { error: parsed.error } : {}),
    ...(platformError ? { platformError } : {}),
    ...(parsed.platformLog ? { platformLog: parsed.platformLog } : {}),
    ...(parsed.platformMessages ? { platformMessages: parsed.platformMessages } : {}),
    logs: parsed.logs,
    ...(warnings ? { warnings } : {}),
    ...(parsed.build ? { build: parsed.build } : {}),
    ...(parsed.live ? { live: parsed.live } : {}),
    ...(parsed.capture ? { capture: parsed.capture } : {}),
    ...(page.historyId ? { historyId: page.historyId } : {}),
    // A rollback link counts only for a run that asked for rollback recording (B-255).
    ...(page.rollbackContext && options.rollback ? { rollbackContext: page.rollbackContext } : {}),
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
  const refused = backoff(profile, options);
  if (refused) return refused;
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
  // The transport's own header/body timeouts sit just above the session deadline (B-105).
  const session = new UiSession(profile.baseUrl, controller.signal, options.fetchImpl, timeoutMs + 15_000);
  const tracker: Tracker = { phase: "login", unanswered: false };
  try {
    if (interrupted) throw new Error("interrupted before the session started");
    const form = await openForm(session, profile, tracker);
    if ("failure" in form) {
      if (form.failure === "auth" && options.home) recordAuthFailure(options.home, profile.name, form.reason, options.now ?? Date.now);
      return { ok: false, ...form, ran: "no", phase: tracker.phase };
    }
    if (options.home) clearAuthFailure(options.home, profile.name);
    const { postHooks } = options;
    const now = options.now ?? Date.now;
    const gate: PostGate | undefined = postHooks && {
      hooks: postHooks,
      info: () => ({ instance: profile.name, at: now() }),
      signal: controller.signal,
      stop: onInterrupt,
    };
    const executor: ScriptExecutor = {
      exec: (script, execOptions) => postScript(session, tracker, form.csrfToken, script, execOptions, profile.protected, controller.signal, gate),
      formFields: form.fields.filter((name) => name !== "sysparm_ck"),
    };
    return { ok: true, value: await work(executor) };
  } catch (error) {
    // B-033: an abort (an interrupt, a stop, --timeout) that came once the last POST's page was complete
    // stopped the session before its next POST, which was never sent: it counts as one at the form (ran
    // no, no cancel), whatever phase that page left. A POST whose page is still out stays in "post".
    const phase = controller.signal.aborted && tracker.phase === "post" && !tracker.unanswered ? "form" : tracker.phase;
    const failure = interrupted
      ? describeInterrupt(phase)
      : error instanceof PostRefused
        ? describeRefusal(error, phase)
        : describeFailure(error, phase, controller.signal.aborted, timeoutMs);
    // B-033: an interrupt or a stop while a POST's page was out asks the instance to cancel that
    // transaction, once, within 3 s; a timed-out POST may still be running too (B-007). Never after a
    // completed page (B-232), never retried, and never reported as confirmed.
    const cancel =
      phase !== "post"
        ? undefined
        : interrupted
          ? await session.cancelTransaction(INTERRUPTED_CANCEL_TIMEOUT_MS)
          : failure.failure === "timeout"
            ? await session.cancelTransaction(options.cancelTimeoutMs ?? CANCEL_TIMEOUT_MS)
            : undefined;
    return { ok: false, ...failure, ...(cancel ? { cancel } : {}) };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onInterrupt);
    const deadline = options.logoutTimeoutMs ?? (interrupted ? INTERRUPTED_LOGOUT_TIMEOUT_MS : LOGOUT_TIMEOUT_MS);
    await cutOnAbort(session.logout(deadline), options.signal, INTERRUPTED_LOGOUT_TIMEOUT_MS);
  }
}

/**
 * Settles with `work`, or `ms` after `signal` aborts while it runs (B-033): an interrupt during the final
 * logout leaves it 2 s, so the outcome still fits bin.ts's grace. A signal aborted before changes nothing.
 */
function cutOnAbort(work: Promise<void>, signal: AbortSignal | undefined, ms: number): Promise<void> {
  if (!signal || signal.aborted) return work;
  return new Promise<void>((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    const onAbort = (): void => {
      timer = setTimeout(resolve, ms);
    };
    const done = (): void => {
      signal.removeEventListener("abort", onAbort);
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void work.then(done, done);
  });
}

/** A session stopped by SIGINT/SIGTERM/SIGHUP or by pollStop, classified by the phase it stopped in. */
export function describeInterrupt(phase: Phase): { failure: FailureKind; message: string; ran: Ran; phase: Phase } {
  const sent = phase === "post";
  return { failure: "interrupted", ran: sent ? "unknown" : "no", phase, message: `Interrupted during ${phase}; ${sent ? MAY_HAVE_RUN : NOT_RUN}` };
}

/** A POST that beforePost refused (B-919): none of it was sent, whatever phase an earlier POST of the session left. */
function describeRefusal(refused: PostRefused, phase: Phase): { failure: FailureKind; message: string; ran: Ran; phase: Phase } {
  return { failure: "transport", ran: "no", phase, message: `refused before the POST: ${networkErrorMessage(refused.refusal)}; ${NOT_RUN}` };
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

export async function runScript(profile: InstanceProfile, script: string, options: RunOptions): Promise<RunResult> {
  const started = Date.now();
  const outcome = await withExecutor(profile, options, (executor) => executor.exec(script, options));
  const body: ExecResult = outcome.ok
    ? outcome.value
    : {
        ok: false,
        failure: outcome.failure,
        ran: outcome.ran,
        message: outcome.message,
        ...failureDetail(outcome),
        ...(outcome.cancel ? { cancel: outcome.cancel } : {}),
        ...(outcome.cause ? { cause: outcome.cause } : {}),
        logs: [],
      };
  return { ...body, instance: profile.name, durationMs: Date.now() - started };
}

/** The one script `probe` may post (the capability probe, B-613), with its attribution trailer (B-257). */
export type ProbeScript = { script?: undefined; trailer?: undefined } | { script: string; trailer: string };

/**
 * Signs in and renders the form; runs nothing. Lists the form's field names. With `script`
 * (the capability probe, B-613) it also posts that one script in the same session and hands
 * its answer back as `exec`; the caller judges it.
 */
export async function probe(profile: InstanceProfile, options: SessionOptions & ProbeScript = {}): Promise<ProbeResult & { exec?: ExecResult }> {
  const started = Date.now();
  const outcome = await withExecutor(profile, { timeoutMs: 60_000, ...options }, async (executor) => ({
    formFields: executor.formFields,
    exec: options.script === undefined ? undefined : await executor.exec(options.script, { trailer: options.trailer }),
  }));
  const body = outcome.ok
    ? {
        ok: true,
        formFields: outcome.value.formFields,
        ran: outcome.value.exec?.ran ?? ("no" as Ran),
        ...(outcome.value.exec ? { exec: outcome.value.exec } : {}),
      }
    : {
        ok: false,
        failure: outcome.failure,
        message: outcome.message,
        ran: outcome.ran,
        ...failureDetail(outcome),
        ...(outcome.cause ? { cause: outcome.cause } : {}),
      };
  return { ...body, instance: profile.name, durationMs: Date.now() - started };
}

/** The reason, hint and excerpt of a failure, without undefined keys. */
export function failureDetail(detail: FailureDetail): FailureDetail {
  return {
    ...(detail.reason ? { reason: detail.reason } : {}),
    ...(detail.hint ? { hint: detail.hint } : {}),
    ...(detail.excerpt !== undefined ? { excerpt: detail.excerpt } : {}),
  };
}
