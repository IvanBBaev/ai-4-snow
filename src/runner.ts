// Runs scripts on one instance: sign in, read the CSRF token from the
// Scripts - Background form, post each script, parse each answer, sign out.
// One session can carry many scripts (see withExecutor), which is how the
// knowledge extraction pages through large metadata tables.

import type { InstanceProfile } from "./config.js";
import { extractCsrfToken, isLoginPage, listFormFields, parseScriptResponse, SCRIPTS_PAGE } from "./page.js";
import { newNonce, parseOutput, wrapScript, type ScriptError } from "./protocol.js";
import { UiSession, type FetchLike } from "./session.js";

/** Why a run did not produce a script result. "script" means it ran and failed. */
export type FailureKind = "auth" | "csrf" | "transport" | "timeout" | "script";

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
}

export type RunOptions = ExecOptions & SessionOptions;

/** The answer to one posted script. */
export interface ExecResult {
  ok: boolean;
  failure?: FailureKind;
  message?: string;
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
  message?: string;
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
  | { ok: false; failure: FailureKind; message: string };

const DEFAULT_TIMEOUT_MS = 300_000;

type FormOrFailure = { csrfToken: string; fields: string[] } | { failure: FailureKind; message: string };

async function openForm(session: UiSession, profile: InstanceProfile): Promise<FormOrFailure> {
  const login = await session.login(profile.user, profile.password);
  if (login.status >= 400) {
    return { failure: "auth", message: `login.do answered HTTP ${login.status}` };
  }
  const page = await session.send("GET", SCRIPTS_PAGE);
  const csrfToken = page.status < 300 ? extractCsrfToken(page.text) : null;
  if (csrfToken) return { csrfToken, fields: listFormFields(page.text) };
  const where = page.location ? ` (redirected to ${page.location})` : "";
  const why = isLoginPage(page.text) ? "the login was not accepted" : "the form did not render";
  return {
    failure: "auth",
    message:
      `${SCRIPTS_PAGE}: HTTP ${page.status}${where}, ${why}. ` +
      "Needs a local (non-SSO, non-MFA) login of a user with the admin role.",
  };
}

async function postScript(
  session: UiSession,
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
  const posted = await session.send("POST", SCRIPTS_PAGE, fields);
  const page = parseScriptResponse(posted.text);
  if (!page) {
    const csrf = posted.text.trim() === "not authorized";
    return {
      ok: false,
      failure: csrf ? "csrf" : isLoginPage(posted.text) ? "auth" : "transport",
      message: csrf
        ? "The instance rejected the CSRF token; the script did not run"
        : `${SCRIPTS_PAGE} answered HTTP ${posted.status} without a script result; the script did not run`,
      logs: [],
    };
  }
  const parsed = parseOutput(page.output, nonce);
  const failed = Boolean(parsed.error || page.platformError);
  return {
    ok: !failed,
    ...(failed ? { failure: "script" as const } : {}),
    scope: page.scope,
    ...(parsed.result !== undefined ? { result: parsed.result } : {}),
    ...(parsed.error ? { error: parsed.error } : {}),
    ...(page.platformError ? { platformError: page.platformError } : {}),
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
  const session = new UiSession(profile.baseUrl, controller.signal, options.fetchImpl);
  try {
    const form = await openForm(session, profile);
    if ("failure" in form) return { ok: false, failure: form.failure, message: form.message };
    const executor: ScriptExecutor = {
      exec: (script, execOptions = {}) => postScript(session, form.csrfToken, script, execOptions),
      formFields: form.fields.filter((name) => name !== "sysparm_ck"),
    };
    return { ok: true, value: await work(executor) };
  } catch (error) {
    return controller.signal.aborted
      ? {
          ok: false,
          failure: "timeout",
          message: `No answer within ${Math.round(timeoutMs / 1000)}s; the script may still be running on the instance`,
        }
      : { ok: false, failure: "transport", message: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
    if (!controller.signal.aborted) await session.logout();
  }
}

export async function runScript(profile: InstanceProfile, script: string, options: RunOptions = {}): Promise<RunResult> {
  const started = Date.now();
  const outcome = await withExecutor(profile, options, (executor) => executor.exec(script, options));
  const body: ExecResult = outcome.ok
    ? outcome.value
    : { ok: false, failure: outcome.failure, message: outcome.message, logs: [] };
  return { ...body, instance: profile.name, durationMs: Date.now() - started };
}

/** Signs in and renders the form; runs nothing. Lists the form's field names. */
export async function probe(profile: InstanceProfile, options: SessionOptions = {}): Promise<ProbeResult> {
  const started = Date.now();
  const outcome = await withExecutor(profile, { timeoutMs: 60_000, ...options }, async (executor) => executor.formFields);
  const body = outcome.ok
    ? { ok: true, formFields: outcome.value }
    : { ok: false, failure: outcome.failure, message: outcome.message };
  return { ...body, instance: profile.name, durationMs: Date.now() - started };
}
