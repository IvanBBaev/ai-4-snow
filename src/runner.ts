// Runs one script on one instance: sign in, read the CSRF token from the
// Scripts - Background form, post the script, parse the answer, sign out.

import type { InstanceProfile } from "./config.js";
import { extractCsrfToken, isLoginPage, listFormFields, parseScriptResponse, SCRIPTS_PAGE } from "./page.js";
import { parseOutput, wrapScript, type ScriptError } from "./protocol.js";
import { UiSession, type FetchLike } from "./session.js";

/** Why a run did not produce a script result. "script" means it ran and failed. */
export type FailureKind = "auth" | "csrf" | "transport" | "timeout" | "script";

export interface RunOptions {
  /** "global" or the sys_id of an application scope. */
  scope?: string;
  /** Record data changes for rollback (sys_rollback_context). */
  rollback?: boolean;
  /** Post the script as written, without the result/error wrapper. */
  raw?: boolean;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}

export interface RunResult {
  ok: boolean;
  instance: string;
  failure?: FailureKind;
  message?: string;
  scope?: string;
  result?: unknown;
  error?: ScriptError;
  platformError?: string;
  logs: string[];
  historyId?: string;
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

async function withSession<T extends { instance: string; durationMs: number }>(
  profile: InstanceProfile,
  timeoutMs: number,
  fetchImpl: FetchLike | undefined,
  work: (session: UiSession) => Promise<Omit<T, "instance" | "durationMs">>,
  onFailure: (failure: FailureKind, message: string) => Omit<T, "instance" | "durationMs">,
): Promise<T> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const session = new UiSession(profile.baseUrl, controller.signal, fetchImpl);
  let body: Omit<T, "instance" | "durationMs">;
  try {
    body = await work(session);
  } catch (error) {
    body = controller.signal.aborted
      ? onFailure("timeout", `No answer within ${Math.round(timeoutMs / 1000)}s; the script may still be running on the instance`)
      : onFailure("transport", error instanceof Error ? error.message : String(error));
  } finally {
    clearTimeout(timer);
  }
  if (!controller.signal.aborted) await session.logout();
  return { ...body, instance: profile.name, durationMs: Date.now() - started } as T;
}

export function runScript(profile: InstanceProfile, script: string, options: RunOptions = {}): Promise<RunResult> {
  return withSession<RunResult>(
    profile,
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    options.fetchImpl,
    async (session) => {
      const form = await openForm(session, profile);
      if ("failure" in form) return { ok: false, failure: form.failure, message: form.message, logs: [] };
      const fields: Record<string, string> = {
        script: options.raw ? script : wrapScript(script),
        runscript: "Run script",
        sysparm_ck: form.csrfToken,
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
      const parsed = parseOutput(page.output);
      const failed = Boolean(parsed.error || page.platformError);
      return {
        ok: !failed,
        ...(failed ? { failure: "script" as const } : {}),
        scope: page.scope,
        ...(parsed.result !== undefined ? { result: parsed.result } : {}),
        ...(parsed.error ? { error: parsed.error } : {}),
        ...(page.platformError ? { platformError: page.platformError } : {}),
        logs: parsed.logs,
        ...(page.historyId ? { historyId: page.historyId } : {}),
      };
    },
    (failure, message) => ({ ok: false, failure, message, logs: [] }),
  );
}

/** Signs in and renders the form; runs nothing. Lists the form's field names. */
export function probe(profile: InstanceProfile, options: { timeoutMs?: number; fetchImpl?: FetchLike } = {}): Promise<ProbeResult> {
  return withSession<ProbeResult>(
    profile,
    options.timeoutMs ?? 60_000,
    options.fetchImpl,
    async (session) => {
      const form = await openForm(session, profile);
      if ("failure" in form) return { ok: false, failure: form.failure, message: form.message };
      return { ok: true, formFields: form.fields.filter((name) => name !== "sysparm_ck") };
    },
    (failure, message) => ({ ok: false, failure, message }),
  );
}
