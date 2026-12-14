// Runs scripts on one instance: sign in, read the CSRF token from the
// Scripts - Background form, post each script, parse each answer, sign out.
// One session can carry many scripts (see withExecutor), which is how the
// knowledge extraction pages through large metadata tables.

import type { InstanceProfile } from "./config.js";
import type { FrameReason, PreconditionKind } from "./errors.js";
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
  type ParsedOutput,
  type PlatformMessages,
  type Precondition,
  type ScriptError,
  type WrapHooks,
} from "./protocol.js";
import { POSTED_NONCE } from "./input-hash.js";
import { withSkew, type InstanceTime } from "./prelude/clock.js";
import { POLICY_PARAM, policyKeyOf, type PolicyKey, type PolicySeen } from "./prelude/policy.js";
import { maskLogLine } from "./mask/index.js";
import { redactValue, REDACTED } from "./redact.js";
import { activeAuthFailure, AUTH_BACKOFF_MS, clearAuthFailure, recordAuthFailure, UiSession, type FetchLike, type PageResponse } from "./session.js";

/**
 * Why a run did not produce a script result. "script" means it ran and failed;
 * "unknown" means the POST was sent and no parseable answer came back, or a completed page
 * carried no marker of the wrapper (B-232). "precondition" means the wrapper's check before the
 * script's first line failed and said so with the run's nonce: nothing ran (B-279).
 */
export type FailureKind = "auth" | "instance" | "csrf" | "transport" | "timeout" | "script" | "unknown" | "interrupted" | "precondition" | HookFailure;

/** The failures of their own a `beforePost` fill may refuse with, besides `precondition`: B-279's rows that exit 3 (FIX-080). */
export const HOOK_FAILURES = ["stopped", "budget", "never", "frame"] as const;
export type HookFailure = (typeof HOOK_FAILURES)[number];

/** A `beforePost` fill's own refusal (FIX-080): `refusal` is its failure, or the kind of its precondition; the message says why. */
export class HookRefusal extends Error {
  constructor(
    readonly refusal:
      | { failure: "stopped" | "budget" | "never" }
      | { failure: "frame"; reason: FrameReason }
      | { failure: "precondition"; kind: Exclude<PreconditionKind, "schema"> },
    message: string,
  ) {
    super(message);
    this.name = "HookRefusal";
  }
}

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

/**
 * Outcome of asking the instance to cancel the transaction of a POST whose outcome is unknown: a timeout, a
 * transport error, an answer that is not a script page (B-233), an interrupt or a stop (B-033). Never "cancelled".
 */
export type CancelState = "requested" | "failed";

/** Whether the script ran: proven not, proven yes, or not knowable (POST sent, no result). */
export type Ran = "no" | "yes" | "unknown";

/** The request a session was in when it stopped. Only "post" can leave a partial run behind. */
export type Phase = "login" | "form" | "post" | "logout";

export { causeCodes } from "./net-errors.js";

export const NOT_RUN = "the script did not run";
export const MAY_HAVE_RUN = "the script may have run (partially); check its effects before re-running a write";
/** A session that ended before its next POST, after an earlier one was handed to the transport (FIX-080). */
const EARLIER_MAY_HAVE_RUN = `the next script was not sent, but an earlier one of the session was: ${MAY_HAVE_RUN}`;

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

/**
 * FIX-035 (OD-32): a completed page whose result, error or capped marker of this run has no complete
 * meta marker after it. The epilogue prints the meta marker last, so the page may have been cut short:
 * the outcome is unknown, and what the marker carried is only a log line.
 */
const UNCONFIRMED =
  "The page came back with the wrapper's outcome marker but without its closing marker after it, so the page may have been cut short " +
  "and the outcome is unknown: the script may have run partly or wholly. What the marker carried is in logs, unconfirmed; " +
  "it is not the run's result";

/**
 * The log line that reports what an unconfirmed marker carried (FIX-035): never the run's result. A log
 * line gets only line masking, so a returned value is redacted here by its keys first, as a result is,
 * whatever --allow says: it is not the run's result.
 */
function unconfirmedLine(parsed: ParsedOutput): string {
  const kind = parsed.unconfirmed ?? "error";
  if (parsed.error) return `unconfirmed ${kind} marker: ${parsed.error.message}`;
  if (parsed.capped) return `unconfirmed capped marker: a result of ${parsed.capped.chars} characters stayed on the instance`;
  let shown: string;
  try {
    shown = JSON.stringify(redactValue(parsed.result).value) ?? "undefined";
  } catch {
    shown = REDACTED;
  }
  return `unconfirmed result marker: ${shown}`;
}

/**
 * What an answered POST says of the instance policy (B-966). Only a story POST asks with a key; a refusal by another
 * check says nothing of it.
 */
function policyRead({ policy, refusal }: ParsedOutput, { hooks, params }: ExecOptions): Pick<ExecResult, "policy"> {
  if (!policy) return {};
  const key =
    hooks?.inFrame && (!refusal || refusal.kind === "policy") ? policyKeyOf(params?.[POLICY_PARAM], refusal ? refusal.detail?.reason : null) : undefined;
  return { policy: { ...policy, ...(key ? { key } : {}) } };
}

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
  /**
   * The POST's nonce, made by the caller (B-020): `run` and `probe` make it before their `started`
   * line, which keeps its tag (`nonceTag`), never the nonce. Without it the POST makes its own
   * (discover's scripts). One per POST: 32 lower-case hex digits, never B-017's fixed nonce, which
   * every dry run prints. `runScript` and `probe` refuse any other before the sign-in, so nothing
   * is sent; an executor's `exec` refuses it before its POST, so no script is posted.
   */
  nonce?: string;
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
   * Right before the POST is sent (B-920's stop check). A throw or a rejection refuses it: nothing
   * of it is sent, and the session ends with the error's message, so no later POST of the session
   * goes either: a work that catches the refusal gets it again from every later `exec`. A HookRefusal
   * gives the outcome its own failure, anything else is `transport`; `ran` is "no", or "unknown" once
   * an earlier POST of the session was handed to the transport. It is not asked once the session was
   * aborted; an abort while it runs sends nothing.
   */
  beforePost?: (post: PostInfo) => void | Promise<void>;
  /**
   * Once the POST is handed to the transport, before its answer (B-023's early line); never after
   * a refused POST. It only reports: its throw never changes the POST's outcome, and is a warning of
   * the session's. So is an async fill's rejection, when it comes before the session's work ends.
   */
  onPostSent?: (post: PostInfo) => void;
  /**
   * Every 500 ms while a POST is pending, never otherwise (B-920's stop sentinel). `true` stops the
   * session as an interrupt does (B-033): one cancel request (3 s), the logout (2 s), nothing else;
   * `failure: "interrupted"`, `ran: "unknown"`, `cancel`. Fail closed: a throw, a rejection or any
   * answer but `false` stops it too, and so does a poll without an answer when the next one is due,
   * 500 ms later; the message names the poll. An answer that comes after the POST's own is ignored.
   * So a fill answers at once or after one await: after a blocked event loop only an answer that is
   * already in counts, and one that needs several turns would stop a healthy POST.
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
  /**
   * Each script POST's own deadline from its handover to the transport (B-233; discover's pages: 120 s), within
   * `timeoutMs`. Past it the session aborts as at `timeoutMs`: failure "timeout", ran "unknown", one cancel.
   */
  postTimeoutMs?: number;
  /** Deadline of the final logout (default 10 s; 2 s after an interrupt, also one that comes while it runs). */
  logoutTimeoutMs?: number;
  /**
   * Deadline of the cancel request after an unknown outcome that is not an interrupt or a stop (default 15 s;
   * B-233); an interrupt that comes while it runs leaves it 3 s at most.
   */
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

/**
 * Why an `auth` or `instance` failure happened, with a next step, or a `frame` refusal's reason (a POST hook's, FIX-080);
 * `excerpt` only for reason "unknown".
 */
export interface FailureDetail {
  reason?: FailureReason | FrameReason;
  hint?: string;
  /** At most 200 characters of the unrecognised page, with tokens and cookies redacted. */
  excerpt?: string;
}

const LOGOUT_TIMEOUT_MS = 10_000;
const CANCEL_TIMEOUT_MS = 15_000;
// B-033 (OD-55 I4-U17): after an interrupt or a stop, the cancel and the logout fit in bin.ts's 6 s grace; an
// interrupt during another cancel leaves it 3 s too (B-233).
const INTERRUPTED_CANCEL_TIMEOUT_MS = 3_000;
const INTERRUPTED_LOGOUT_TIMEOUT_MS = 2_000;

export type RunOptions = ExecOptions &
  SessionOptions & {
    /** Called with the run's answer; the script it returns is posted in the same session when the run came back with a history id. */
    followUp?: (first: ExecResult) => FollowUp | undefined;
  };

/** The answer to one posted script. */
export interface ExecResult extends FailureDetail {
  ok: boolean;
  failure?: FailureKind;
  ran: Ran;
  /**
   * Set after every outcome with ran "unknown" whose page did not come back complete: a timeout, a transport error,
   * an answer that is not a script page (B-233), an interrupt or a stop (B-033). Whether the cancel request reached
   * the instance; never "confirmed".
   */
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
  /**
   * What the instance says of being production, read before the script (B-268): the wrapper meta marker's value, or
   * "true" of a `production` refusal; absent when unknown or when the marker was lost. Not printed; productionChange
   * judges it in a frame (B-969).
   */
  production?: "true" | "false";
  /** glide.email.smtp.active as a run that ran read it (B-268's step 6); absent when unknown. Not printed. */
  smtp?: "true" | "false";
  /** What the run read of the instance policy, and, of a story POST, whether it lists the key (B-966); absent when the marker was lost. Not printed. */
  policy?: PolicySeen & { key?: PolicyKey };
  /** Current update set and application after the run (wrapper meta marker). */
  capture?: CaptureContext;
  /** B-350: the instance's time at the run's start and end (wrapper `before()` and meta marker), with the local clock's skew; never with --raw. */
  instanceTime?: InstanceTime;
  historyId?: string;
  /**
   * sys_rollback_context of this run: only when it asked for rollback recording and the page's
   * status header links one, never from the script's output (B-255; the link is unobserved: B-145).
   */
  rollbackContext?: string;
  /** The rollback link of the page's status header as it stands, whether or not the run asked for recording: a cross-check only (B-028). */
  rollbackLink?: string;
  /**
   * Internal (FIX-035): the unknown outcome of a completed page whose outcome marker had no complete meta
   * marker after it. The run command gives read mode its `next` by it; never printed.
   */
  unconfirmed?: true;
}

/** The generated read-only script a write run's session posts after the run, before the sign-out (B-028). */
export interface FollowUp {
  script: string;
  trailer: string;
}

export interface RunResult extends ExecResult {
  instance: string;
  durationMs: number;
  /** The follow-up's answer; a follow-up that could not be posted or answered reads as a failed result. */
  followUp?: ExecResult;
}

export interface ProbeResult extends FailureDetail {
  ok: boolean;
  instance: string;
  failure?: FailureKind;
  /** "no" unless a script was posted (`probe --capabilities`). */
  ran: Ran;
  message?: string;
  cause?: NetworkCause;
  /** The precondition a POST hook refused with (FIX-080). */
  precondition?: Precondition;
  /** What the session's hooks could not report (FIX-080). */
  warnings?: string[];
  formFields?: string[];
  durationMs: number;
}

export interface ScriptExecutor {
  /**
   * Posts one script and reads its answer. One at a time (B-233, FIX-NEW-overlapping-exec): the session judges by one
   * flag whether a POST's page is out, so overlapping calls could report a sent POST as `ran: "no"` without a cancel. A
   * call while another of the session is pending is refused before anything of it is sent, and it ends the session
   * (B-023, FIX-NEW-overlap-pending-exec): the pending call sends nothing more, the POST it handed over gets its one
   * cancel unless its page came back complete, and the session's outcome is `ran: "unknown"` with that cancel's state if
   * it handed one over, else `ran: "no"`. Neither call's rejection goes unhandled (FIX-068). Await each before the next.
   */
  exec(script: string, options: ExecOptions): Promise<ExecResult>;
  /** Names of the controls on the Scripts - Background form. */
  readonly formFields: string[];
}

export type SessionOutcome<T> = (
  | { ok: true; value: T }
  | ({
      ok: false;
      failure: FailureKind;
      message: string;
      ran: Ran;
      phase: Phase;
      cause?: NetworkCause;
      cancel?: CancelState;
      /** With `failure: "precondition"`: the one a HookRefusal named. */
      precondition?: Precondition;
    } & FailureDetail)
) & {
  /** What the session's hooks could not report (onPostSent, FIX-080). */
  warnings?: string[];
};

/** Default `--timeout` (R-13): below the 300 s undici header/body limits. */
export const DEFAULT_TIMEOUT_MS = 110_000;

/** The phase of a session, updated before each request; of a script POST once it is handed to the transport (FIX-077). */
interface Tracker {
  phase: Phase;
  /**
   * A script POST went to the transport and its complete page has not come back: only then does an abort count as
   * one during the POST (B-033), and only then does a session that ends send the POST's cancel (B-233).
   */
  unanswered: boolean;
  /** The script POSTs handed to the transport so far: whether a pending exec has sent its own (B-023). */
  posted: number;
}

type FormFailure = { failure: "auth" | "instance"; message: string; reason: FailureReason; hint: string; excerpt?: string };
type FormOrFailure = { csrfToken: string; fields: string[] } | FormFailure;

/** The classified refusal of `page`, with an excerpt only when the page is not recognised. */
function refusal(page: string, answer: PageAnswer, verdict: PageVerdict, profile: InstanceProfile): FormFailure {
  // B-241: the address can carry a credential too, in its user info or as a segment of its path.
  const where = answer.location ? ` (redirected to ${maskLogLine(stripQuery(answer.location), { host: new URL(profile.baseUrl).host }).value})` : "";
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
  /** Stops the session as the interrupt signal does; `cause` names the poll in the message. */
  stop: (cause: string) => void;
  /** A warning of the session's outcome. */
  warn: (warning: string) => void;
  /** The refusal that ended the session's POSTs (FIX-080). */
  refused?: PostRefused;
}

/** beforePost refused a POST (B-919): nothing of it was sent. */
class PostRefused extends Error {
  constructor(readonly refusal: unknown) {
    super("beforePost refused the POST");
  }
}

/**
 * An exec called while another of the session was pending (B-023, FIX-NEW-overlap-pending-exec): refused, nothing of it
 * sent, and the session aborted with it as the reason. `posted`: the pending call had handed its POST over by then.
 */
class OverlapRefused extends Error {
  constructor(readonly posted: boolean) {
    super("one script at a time: another script of this session was still pending, so nothing of this one was sent and the session stopped");
  }
}

/** What each POST gets from its session (B-233): its own deadline, and the one cancel of a POST whose outcome is unknown. */
interface PostLimits {
  /** Starts the POST's own deadline (SessionOptions.postTimeoutMs) once it is handed to the transport; returns its stop. */
  start: () => () => void;
  /**
   * Asks the instance to cancel the session's running transaction, once per POST: a second call for the same POST (its
   * late answer after the session's end sent the cancel) gets the first one's state and sends nothing; never retried.
   */
  cancel: () => Promise<CancelState>;
}

/** Asks beforePost; its throw or rejection becomes PostRefused. An abort of the session, before or while it runs, is thrown as it is. */
async function askBeforePost(gate: PostGate, beforePost: NonNullable<PostHooks["beforePost"]>): Promise<void> {
  gate.signal.throwIfAborted();
  if (gate.refused) throw gate.refused;
  try {
    await untilAborted((async () => beforePost(gate.info()))(), gate.signal);
  } catch (error) {
    if (gate.signal.aborted) throw error;
    gate.refused = new PostRefused(error);
    throw gate.refused;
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

/** What a hook threw, in one line; a value that cannot be described never throws again (FIX-080). */
function describeThrown(error: unknown): string {
  try {
    return networkErrorMessage(error);
  } catch {
    return "an error without a message";
  }
}

/** onPostSent only reports: neither its throw nor the rejection of an async fill changes the POST's outcome; either is a warning. */
function notifySent(onPostSent: NonNullable<PostHooks["onPostSent"]>, gate: PostGate): void {
  const failed = (error: unknown): void => gate.warn(`the script was sent, but its report (onPostSent) failed: ${describeThrown(error)}`);
  try {
    const returned: unknown = onPostSent(gate.info());
    if (returned instanceof Promise) returned.catch(failed);
  } catch (error) {
    failed(error);
  }
}

/** Why a poll's answer stops the session; undefined for `false`, which does not. */
async function askPollStop(pollStop: NonNullable<PostHooks["pollStop"]>): Promise<string | undefined> {
  try {
    const answer: unknown = await pollStop();
    if (answer === false) return undefined;
    return answer === true ? "the stop poll found a stop" : "the stop poll answered neither true nor false";
  } catch (error) {
    return `the stop poll failed: ${describeThrown(error)}`;
  }
}

/**
 * Awaits the answer of a POST handed to the transport: onPostSent first, then pollStop every 500 ms until the answer,
 * one poll at a time. A poll that has not answered when the next is due stops the session (FIX-080).
 */
async function whilePending(sending: Promise<PageResponse>, gate: PostGate): Promise<PageResponse> {
  const { onPostSent, pollStop } = gate.hooks;
  if (onPostSent) notifySent(onPostSent, gate);
  if (!pollStop) return await sending;
  let pending = true;
  let polling = false;
  const stop = (cause: string): void => {
    if (pending && !gate.signal.aborted) gate.stop(cause);
  };
  const poll = async (): Promise<void> => {
    polling = true;
    const cause = await askPollStop(pollStop);
    polling = false;
    if (cause !== undefined) stop(cause);
  };
  const timer = setInterval(() => {
    if (gate.signal.aborted) return;
    if (!polling) return void poll();
    // After a blocked event loop an answer may be in, its callback not yet run: one turn lets it count.
    setImmediate(() => {
      if (polling) stop(`the stop poll did not answer within ${POLL_STOP_MS} ms`);
    });
  }, POLL_STOP_MS);
  timer.unref();
  try {
    return await sending;
  } finally {
    pending = false;
    clearInterval(timer);
  }
}

/**
 * The `script` field of a POST: the wrapped script, or with `raw` the script and its trailer; on a
 * protected instance (`readOnly`) the wrapper has no write helpers (B-227). The run's input hash
 * binds it with a fixed nonce and run id (B-017), and the dry run shows that text; the trailer's
 * tag (B-020) is then the fixed nonce's.
 */
export function postedScript(script: string, nonce: string, options: ExecOptions, readOnly: boolean): string {
  const hooks: WrapHooks = { ...options.hooks, ...(readOnly ? { readOnly: true } : {}) };
  return options.raw ? withTrailer(script, options.trailer) : wrapScript(script, nonce, options.params ?? {}, options.trailer, hooks);
}

const NONCE_SHAPE = /^[0-9a-f]{32}$/;

/**
 * Why a caller's nonce may not wrap a POST (B-020), or undefined when it may: printed text could know one of another
 * shape (an empty one) or B-017's fixed nonce, which every dry run prints, and so forge the outcome. Exported for
 * sendRun, which refuses such a nonce before B-023's flight and B-024's started line (B-024).
 */
export function nonceProblem(nonce: string | undefined): string | undefined {
  if (nonce === undefined) return undefined;
  if (!NONCE_SHAPE.test(nonce)) return "the caller's nonce is not 32 lower-case hex digits";
  return nonce === POSTED_NONCE ? "the caller's nonce is the dry run's fixed one, which every dry run prints" : undefined;
}

/** `runScript`'s and `probe`'s refusal of a caller's nonce (B-020): before the sign-in, so nothing is sent. */
function refusedNonce(nonce: string | undefined): SessionOutcome<never> | undefined {
  const problem = nonceProblem(nonce);
  return problem ? { ok: false, failure: "transport", ran: "no", phase: "login", message: `refused before the sign-in: ${problem}; ${NOT_RUN}` } : undefined;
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
  limits: PostLimits,
  now: () => number,
  gate?: PostGate,
): Promise<ExecResult> {
  // B-020: the caller's nonce, whose tag its journal keeps, else one of its own. An executor of an open session refuses
  // one that printed text could know before its POST, so no script is posted (runScript and probe refuse it earlier).
  const problem = nonceProblem(options.nonce);
  if (problem) throw new Error(`${problem}: no script is posted`);
  const nonce = options.nonce ?? newNonce();
  const fields: Record<string, string> = {
    script: postedScript(script, nonce, options, readOnly),
    runscript: "Run script",
    sysparm_ck: csrfToken,
    sys_scope: options.scope ?? "global",
    quota_managed_transaction: "on",
  };
  if (options.rollback) fields.record_for_rollback = "on";
  // beforePost goes before the handover: a refused POST was never sent.
  if (gate?.hooks.beforePost) await askBeforePost(gate, gate.hooks.beforePost);
  // B-033: once the session was aborted (an interrupt, a stop, a deadline), no POST leaves, whatever the transport does with the signal.
  signal.throwIfAborted();
  // FIX-077: a send that throws here has handed nothing over, so it ends the session as at the form, also after an earlier POST.
  tracker.phase = "form";
  const sending = session.send("POST", SCRIPTS_PAGE, fields);
  // Handed to the transport: from here an abort cancels it (B-033), and its own deadline runs (B-233).
  tracker.phase = "post";
  tracker.unanswered = true;
  tracker.posted++;
  const stopDeadline = limits.start();
  let posted: PageResponse;
  try {
    posted = gate ? await whilePending(sending, gate) : await sending;
  } finally {
    stopDeadline();
  }
  tracker.unanswered = false;
  // B-350: when the answer arrived, by the session's clock: the run's skew is this minus the instance's T1.
  const arrived = now();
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
      // B-233: no script page came back (an error page of the instance, a gateway or the transport, or a page
      // cut short), so the transaction may still be running: one cancel, as after a timeout.
      cancel: await limits.cancel(),
      logs: [],
    };
  }
  const compiled = page.platformError ? compileError(page.platformError) : undefined;
  const parsed = parseOutput(page.output, nonce, { printedOnly: Boolean(compiled) });
  // B-279: a failed check of `before()` ends it with the `P` marker, which proves the script never
  // started: the only proof of `ran: "no"` after a POST besides the CSRF rejection and the login page.
  const refusal = options.raw ? undefined : parsed.refusal;
  const instanceTime = !options.raw && parsed.instanceTime ? { instanceTime: withSkew(parsed.instanceTime, arrived) } : {};
  if (refusal) {
    // The refusal itself proves `true`, also where the answer lost its meta marker.
    const production = refusal.kind === "production" ? "true" : parsed.production;
    const wrapper = {
      ran: "no" as const,
      scope: page.scope,
      logs: parsed.logs,
      ...(parsed.warnings ? { warnings: parsed.warnings } : {}),
      ...(parsed.platformMessages ? { platformMessages: parsed.platformMessages } : {}),
      ...(parsed.build ? { build: parsed.build } : {}),
      ...(parsed.live ? { live: parsed.live } : {}),
      ...(production ? { production } : {}),
      ...policyRead(parsed, options),
      ...instanceTime,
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
      ...(page.rollbackContext ? { rollbackLink: page.rollbackContext } : {}),
      ...(page.rollbackContext && options.rollback ? { rollbackContext: page.rollbackContext } : {}),
    };
  }
  // FIX-035 (OD-32, amends B-232): the epilogue prints the meta marker after the outcome's marker, so a
  // completed page with an outcome marker of this run and no complete meta marker after it may have been
  // cut short: exit 4, in read and write mode alike. The page is complete, so no cancel follows.
  if (!options.raw && parsed.unconfirmed) {
    const warnings = parsed.platformLog ? [...(parsed.warnings ?? []), platformLogWarning(parsed.platformLog.length)] : parsed.warnings;
    return {
      ok: false,
      failure: "unknown",
      ran: "unknown",
      unconfirmed: true,
      message: UNCONFIRMED,
      scope: page.scope,
      logs: [...parsed.logs, unconfirmedLine(parsed)],
      ...(parsed.platformLog ? { platformLog: parsed.platformLog } : {}),
      ...(warnings ? { warnings } : {}),
      ...(page.historyId ? { historyId: page.historyId } : {}),
      ...(page.rollbackContext ? { rollbackLink: page.rollbackContext } : {}),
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
    ...(parsed.production ? { production: parsed.production } : {}),
    ...(parsed.smtp ? { smtp: parsed.smtp } : {}),
    ...policyRead(parsed, options),
    ...(parsed.capture ? { capture: parsed.capture } : {}),
    ...instanceTime,
    ...(page.historyId ? { historyId: page.historyId } : {}),
    // A rollback link counts only for a run that asked for rollback recording (B-255).
    ...(page.rollbackContext ? { rollbackLink: page.rollbackContext } : {}),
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
  // B-033, B-233: one abort path, with three sources: an interrupt, a stop (pollStop), and a deadline, the
  // session's (`timeoutMs`, --timeout) or a POST's own (`postTimeoutMs`). `limitMs` is the deadline that passed.
  let limitMs = timeoutMs;
  const expire = (ms: number): void => {
    if (controller.signal.aborted) return;
    limitMs = ms;
    controller.abort();
  };
  const timer = setTimeout(() => expire(timeoutMs), timeoutMs);
  let interrupted = false;
  /** The poll that stopped the session, when it was one (FIX-080). */
  let stopCause: string | undefined;
  const onInterrupt = (): void => {
    interrupted = true;
    controller.abort();
  };
  const hookWarnings: string[] = [];
  const warned = (): { warnings?: string[] } => (hookWarnings.length ? { warnings: [...hookWarnings] } : {});
  if (options.signal?.aborted) onInterrupt();
  options.signal?.addEventListener("abort", onInterrupt, { once: true });
  // The transport's own header/body timeouts sit just above the session deadline (B-105).
  const session = new UiSession(profile.baseUrl, controller.signal, options.fetchImpl, timeoutMs + 15_000);
  const tracker: Tracker = { phase: "login", unanswered: false, posted: 0 };
  // B-233: the one cancel of a POST whose outcome is unknown, never retried and never reported as confirmed: 3 s
  // after an interrupt or a stop (B-033), else `cancelTimeoutMs`, cut to 3 s by an interrupt that comes while it
  // runs, so that it and the 2 s sign-out still end within bin.ts's 6 s grace. One per POST (B-023): the session's
  // end and the POST's own late answer share it, so a POST cancelled before the sign-out gets no second one after it.
  let cancelled: Promise<CancelState> | undefined;
  const cancel = (): Promise<CancelState> =>
    (cancelled ??= cutOnAbort<CancelState>(
      session.cancelTransaction(interrupted ? INTERRUPTED_CANCEL_TIMEOUT_MS : (options.cancelTimeoutMs ?? CANCEL_TIMEOUT_MS)),
      options.signal,
      INTERRUPTED_CANCEL_TIMEOUT_MS,
      "failed",
    ));
  const { postTimeoutMs } = options;
  const limits: PostLimits = {
    start: () => {
      cancelled = undefined;
      if (postTimeoutMs === undefined) return () => undefined;
      const postTimer = setTimeout(() => expire(postTimeoutMs), postTimeoutMs);
      return () => clearTimeout(postTimer);
    },
    cancel,
  };
  // B-023 (FIX-NEW-overlap-pending-exec): an exec called while another is pending ends the session.
  let overlap: OverlapRefused | undefined;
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
      stop: (cause) => {
        stopCause ??= cause;
        onInterrupt();
      },
      warn: (warning) => hookWarnings.push(warning),
    };
    let pending: { posted: number; result: Promise<ExecResult> } | undefined;
    const executor: ScriptExecutor = {
      exec: (script, execOptions) => {
        // An overlap ended the session: a call that comes after it, with the pending one settled, is refused as well (FIX-068).
        if (pending || overlap) {
          // The session is aborted before the refusal goes back, so the pending call sends nothing more (a beforePost
          // it waits on included); its own rejection, which nobody may await now, is handled here.
          overlap ??= new OverlapRefused(pending !== undefined && tracker.posted > pending.posted);
          void pending?.result.catch(() => undefined);
          controller.abort(overlap);
          // The session's outcome carries the refusal, so a work that never awaits this call leaves nothing unhandled (FIX-068).
          const refused = Promise.reject<ExecResult>(overlap);
          void refused.catch(() => undefined);
          return refused;
        }
        const posted = tracker.posted;
        const result = postScript(session, tracker, form.csrfToken, script, execOptions, profile.protected, controller.signal, limits, now, gate).finally(
          () => {
            if (pending?.result === result) pending = undefined;
          },
        );
        pending = { posted, result };
        return result;
      },
      formFields: form.fields.filter((name) => name !== "sysparm_ck"),
    };
    const value = await work(executor);
    // A work that caught the refusal still ends as the refused session did.
    if (overlap) throw overlap;
    return { ok: true, value, ...warned() };
  } catch (error) {
    // B-033: an abort (an interrupt, a stop, a deadline) that came once the last POST's page was complete
    // stopped the session before its next POST, which was never sent: it counts as one at the form (no
    // cancel), whatever phase that page left. A POST whose page is still out stays in "post".
    const phase = controller.signal.aborted && tracker.phase === "post" && !tracker.unanswered ? "form" : tracker.phase;
    const ended = overlap
      ? describeOverlap(overlap, phase)
      : interrupted
        ? describeInterrupt(phase, stopCause)
        : error instanceof PostRefused
          ? describeRefusal(error, phase)
          : describeFailure(error, phase, controller.signal.aborted, limitMs);
    // FIX-080: no end of a session says "no" once one of its POSTs was handed over, whatever that one's answer was.
    const failure = tracker.posted > 0 ? afterEarlierPost(ended) : ended;
    // B-033, B-233: a POST whose page is still out may be running on the instance, whatever ended the session
    // (an interrupt, a stop, a deadline, a transport error): its one cancel. Never before the POST, never once
    // its page came back complete (B-232); an answer that is not a script page had its cancel in postScript, which
    // after an overlap reaches no one but this outcome, so it is kept, still running or over (FIX-068). An overlap
    // reports only the cancel of the pending call's POST: with none handed over, a cancel is an earlier POST's.
    const state = tracker.unanswered ? await cancel() : overlap?.posted ? await cancelled : undefined;
    const reported = overlap && !overlap.posted ? undefined : state;
    return { ok: false, ...failure, ...(reported ? { cancel: reported } : {}), ...warned() };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onInterrupt);
    const deadline = options.logoutTimeoutMs ?? (interrupted ? INTERRUPTED_LOGOUT_TIMEOUT_MS : LOGOUT_TIMEOUT_MS);
    await cutOnAbort(session.logout(deadline), options.signal, INTERRUPTED_LOGOUT_TIMEOUT_MS, undefined);
  }
}

/**
 * Settles with `work`, or with `cut` `ms` after `signal` aborts while it runs (B-033, B-233): an interrupt during
 * a cancel or the final logout leaves each at most `ms`, so the outcome still fits bin.ts's grace. A signal
 * aborted before changes nothing.
 */
function cutOnAbort<T>(work: Promise<T>, signal: AbortSignal | undefined, ms: number, cut: T): Promise<T> {
  if (!signal || signal.aborted) return work;
  return new Promise<T>((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    const onAbort = (): void => {
      timer = setTimeout(() => resolve(cut), ms);
    };
    const done = (value: T): void => {
      signal.removeEventListener("abort", onAbort);
      clearTimeout(timer);
      resolve(value);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void work.then(done, () => done(cut));
  });
}

/**
 * A session's end after one of its POSTs was handed to the transport (FIX-080): a "no" is of the next script only. The
 * message's own end changes, never a hook's text.
 */
function afterEarlierPost<T extends { ran: Ran; message: string }>(ended: T): T {
  if (ended.ran !== "no") return ended;
  const why = ended.message.endsWith(NOT_RUN) ? ended.message.slice(0, -NOT_RUN.length) : `${ended.message}; `;
  return { ...ended, ran: "unknown", message: `${why}${EARLIER_MAY_HAVE_RUN}` };
}

/** A session stopped by SIGINT/SIGTERM/SIGHUP or by pollStop (`cause` says how), classified by the phase it stopped in. */
export function describeInterrupt(phase: Phase, cause?: string): { failure: FailureKind; message: string; ran: Ran; phase: Phase } {
  const sent = phase === "post";
  const during = `Interrupted during ${phase}${cause ? ` (${cause})` : ""}`;
  return { failure: "interrupted", ran: sent ? "unknown" : "no", phase, message: `${during}; ${sent ? MAY_HAVE_RUN : NOT_RUN}` };
}

/** A POST that beforePost refused (B-919): none of it was sent. A HookRefusal keeps its own failure (FIX-080). */
function describeRefusal(
  refused: PostRefused,
  phase: Phase,
): { failure: FailureKind; message: string; ran: Ran; phase: Phase; reason?: FrameReason; precondition?: Precondition } {
  const { refusal: error } = refused;
  const why = describeThrown(error);
  const base = { failure: "transport" as FailureKind, ran: "no" as Ran, phase, message: `refused before the POST: ${why}; ${NOT_RUN}` };
  if (!(error instanceof HookRefusal)) return base;
  const { refusal } = error;
  if (refusal.failure === "precondition") return { ...base, failure: refusal.failure, precondition: { kind: refusal.kind, message: why } };
  return { ...base, failure: refusal.failure, ...(refusal.failure === "frame" ? { reason: refusal.reason } : {}) };
}

/**
 * A session an overlapping exec ended (B-023, FIX-NEW-overlap-pending-exec): the refused call sent nothing, and the
 * pending one's POST, once handed over, may have run (its answer, if any, reached no one), so the outcome is unknown.
 */
function describeOverlap(refused: OverlapRefused, phase: Phase): { failure: FailureKind; message: string; ran: Ran; phase: Phase } {
  return refused.posted
    ? { failure: "unknown", ran: "unknown", phase: "post", message: `${refused.message}; the pending one's POST was sent: ${MAY_HAVE_RUN}` }
    : { failure: "transport", ran: "no", phase, message: `${refused.message}; ${NOT_RUN}` };
}

const TIMEOUT_CODES = new Set(["UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);

/** Classifies a thrown session error by the phase it happened in; `aborted`: the deadline of `limitMs` passed (B-233). */
export function describeFailure(
  error: unknown,
  phase: Phase,
  aborted: boolean,
  limitMs: number,
): { failure: FailureKind; message: string; ran: Ran; phase: Phase; cause?: NetworkCause } {
  const timedOut = aborted || causeCodes(error).some((code) => TIMEOUT_CODES.has(code));
  const sent = phase === "post";
  const consequence = sent ? MAY_HAVE_RUN : NOT_RUN;
  const network = aborted ? undefined : describeNetworkError(error);
  const cause = network ? { cause: { code: network.code, hint: network.hint } } : {};
  if (timedOut) {
    const limit = aborted ? `within ${Math.round(limitMs / 1000)}s` : "before the HTTP client's own timeout";
    return { failure: "timeout", ran: sent ? "unknown" : "no", phase, message: `No answer ${limit} during ${phase}; ${consequence}`, ...cause };
  }
  const detail = networkErrorMessage(error, network);
  return sent
    ? { failure: "unknown", ran: "unknown", phase, message: `${detail} during ${phase}; ${consequence}`, ...cause }
    : { failure: "transport", ran: "no", phase, message: `${detail} during ${phase}; ${consequence}`, ...cause };
}

export async function runScript(profile: InstanceProfile, script: string, options: RunOptions): Promise<RunResult> {
  const started = Date.now();
  const outcome =
    refusedNonce(options.nonce) ??
    (await withExecutor(profile, options, async (executor) => {
      const first = await executor.exec(script, options);
      // A run proven not to have started wrote nothing: there is nothing to roll back, so nothing is read.
      const plan = first.historyId && first.ran !== "no" ? options.followUp?.(first) : undefined;
      if (!plan) return { first };
      // The run's outcome is final: a follow-up that fails never replaces it. It reads in the global scope.
      try {
        return { first, followUp: await executor.exec(plan.script, { trailer: plan.trailer }) };
      } catch {
        return { first, followUp: { ok: false, failure: "unknown", ran: "unknown", logs: [] } satisfies ExecResult };
      }
    }));
  const body: ExecResult = outcome.ok
    ? outcome.value.first
    : {
        ok: false,
        failure: outcome.failure,
        ran: outcome.ran,
        message: outcome.message,
        ...failureDetail(outcome),
        ...(outcome.cancel ? { cancel: outcome.cancel } : {}),
        ...(outcome.cause ? { cause: outcome.cause } : {}),
        ...(outcome.precondition ? { precondition: outcome.precondition } : {}),
        logs: [],
      };
  const warnings = [...(body.warnings ?? []), ...(outcome.warnings ?? [])];
  return {
    ...body,
    ...(warnings.length ? { warnings } : {}),
    ...(outcome.ok && outcome.value.followUp ? { followUp: outcome.value.followUp } : {}),
    instance: profile.name,
    durationMs: Date.now() - started,
  };
}

/**
 * The one script `probe` may post (the capability probe, B-613), with its attribution trailer (B-257) and the nonce
 * its `started` line keeps the tag of (B-020).
 */
export type ProbeScript = { script?: undefined; trailer?: undefined; nonce?: undefined } | { script: string; trailer: string; nonce?: string };

/** `probe`'s session deadline when the caller gives none (B-023's early line names it). */
export const PROBE_TIMEOUT_MS = 60_000;

/**
 * Signs in and renders the form; runs nothing. Lists the form's field names. With `script`
 * (the capability probe, B-613) it also posts that one script in the same session and hands
 * its answer back as `exec`; the caller judges it.
 */
export async function probe(profile: InstanceProfile, options: SessionOptions & ProbeScript = {}): Promise<ProbeResult & { exec?: ExecResult }> {
  const started = Date.now();
  const outcome =
    refusedNonce(options.nonce) ??
    (await withExecutor(profile, { timeoutMs: PROBE_TIMEOUT_MS, ...options }, async (executor) => ({
      formFields: executor.formFields,
      exec:
        options.script === undefined
          ? undefined
          : await executor.exec(options.script, { trailer: options.trailer, ...(options.nonce !== undefined ? { nonce: options.nonce } : {}) }),
    })));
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
        ...(outcome.precondition ? { precondition: outcome.precondition } : {}),
      };
  return { ...body, ...(outcome.warnings ? { warnings: outcome.warnings } : {}), instance: profile.name, durationMs: Date.now() - started };
}

/** The reason, hint and excerpt of a failure, without undefined keys. */
export function failureDetail(detail: FailureDetail): FailureDetail {
  return {
    ...(detail.reason ? { reason: detail.reason } : {}),
    ...(detail.hint ? { hint: detail.hint } : {}),
    ...(detail.excerpt !== undefined ? { excerpt: detail.excerpt } : {}),
  };
}
