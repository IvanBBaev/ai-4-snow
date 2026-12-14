// A short-lived UI session: a cookie jar over fetch. The instance does not render
// UI pages for a Basic-authenticated request, so the session signs in through
// login.do. Redirects are not followed, so a login or timeout redirect surfaces
// instead of being silently chased.
// It also keeps the auth backoff: after a failed sign-in, further sign-ins to the same
// instance are refused locally for a while, so a retrying agent cannot lock the account.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { REQUEST_TIMEOUT } from "./http.js";
import { packageVersion } from "./version.js";

export interface PageResponse {
  status: number;
  location: string;
  text: string;
}

/** `ai-4-snow/<version> (node/<v>; <platform>)`: no user name, no host (B-215). */
export function userAgent(): string {
  return `ai-4-snow/${packageVersion()} (node/${process.versions.node}; ${process.platform})`;
}

export type FetchLike = typeof fetch;

export class UiSession {
  private readonly cookies = new Map<string, string>();

  constructor(
    private readonly baseUrl: string,
    private readonly signal: AbortSignal,
    private readonly fetchImpl: FetchLike = fetch,
    /** Header/body timeout for the transport of B-105 (ignored by other fetch implementations). */
    private readonly requestTimeoutMs?: number,
  ) {}

  /**
   * Sends one request; `signal` overrides the session's own (cancel and logout use a fresh one). It
   * stays async: the runner reads a throw, unlike a rejection, as a request that was not sent (FIX-077).
   */
  async send(
    method: "GET" | "POST",
    page: string,
    form?: Record<string, string>,
    signal: AbortSignal = this.signal,
    requestTimeoutMs: number | undefined = this.requestTimeoutMs,
  ): Promise<PageResponse> {
    const headers: Record<string, string> = {
      Accept: "text/html,application/xhtml+xml,text/plain",
      "User-Agent": userAgent(),
    };
    if (this.cookies.size > 0) {
      headers.Cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    }
    const init: RequestInit & { [REQUEST_TIMEOUT]?: number } = { method, headers, redirect: "manual", signal };
    if (requestTimeoutMs !== undefined) init[REQUEST_TIMEOUT] = requestTimeoutMs;
    if (form) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      init.body = new URLSearchParams(form).toString();
    }
    const response = await this.fetchImpl(`${this.baseUrl}/${page}`, init);
    for (const cookie of response.headers.getSetCookie()) this.storeCookie(cookie);
    return {
      status: response.status,
      location: response.headers.get("location") ?? "",
      text: await response.text(),
    };
  }

  /** Keeps one Set-Cookie; Max-Age <= 0 or an Expires in the past deletes the cookie (C5). */
  private storeCookie(header: string): void {
    const [pair = "", ...attributes] = header.split(";");
    const eq = pair.indexOf("=");
    if (eq <= 0) return;
    const name = pair.slice(0, eq).trim();
    let expired = false;
    for (const attribute of attributes) {
      const [key = "", ...rest] = attribute.split("=");
      const value = rest.join("=").trim();
      if (/^max-age$/i.test(key.trim()) && Number(value) <= 0) expired = true;
      if (/^expires$/i.test(key.trim()) && Date.parse(value) <= Date.now()) expired = true;
    }
    if (expired) this.cookies.delete(name);
    else this.cookies.set(name, pair.slice(eq + 1).trim());
  }

  login(user: string, password: string): Promise<PageResponse> {
    return this.send("POST", "login.do", {
      user_name: user,
      user_password: password,
      sys_action: "sysverb_login",
      sysparm_login_url: "welcome.do",
    });
  }

  /**
   * Best-effort sign-out with its own deadline, also after the session's signal fired.
   * Errors are ignored, and a request that ignores its signal is abandoned at the deadline.
   */
  async logout(deadlineMs: number): Promise<void> {
    await bounded(this.send("GET", "logout.do", undefined, AbortSignal.timeout(deadlineMs), deadlineMs), deadlineMs);
  }

  /**
   * Asks the instance to cancel this session's running transaction (the page the platform's
   * "transaction in progress" screen uses). The endpoint is unobserved: B-140 (PDI-9).
   */
  async cancelTransaction(deadlineMs: number): Promise<"requested" | "failed"> {
    const answer = await bounded(this.send("GET", "cancel_my_transaction.do", undefined, AbortSignal.timeout(deadlineMs), deadlineMs), deadlineMs);
    return answer && answer.status < 400 ? "requested" : "failed";
  }
}

/** Resolves with the request's answer, or undefined on error or once the deadline passes. */
async function bounded<T>(request: Promise<T>, deadlineMs: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), deadlineMs);
  });
  try {
    return await Promise.race([request.catch(() => undefined), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** How long a failed sign-in blocks further sign-ins to the same instance (SEC-R-25). */
export const AUTH_BACKOFF_MS = 15 * 60_000;

/** What auth-fail.json holds: when the sign-in failed and why. Never credentials. */
export interface AuthFailure {
  v: 1;
  /** ISO time of the failed sign-in. */
  at: string;
  reason: string;
}

/** `<home>/state/<instance>/auth-fail.json`: per-instance state, apart from knowledge and history. */
export function authFailFile(home: string, instance: string): string {
  return path.join(home, "state", instance, "auth-fail.json");
}

/** The recorded failure while its backoff window lasts, else undefined (also for a missing or unreadable file). */
export function activeAuthFailure(home: string, instance: string, now: () => number): (AuthFailure & { remainingMs: number }) | undefined {
  let record: Partial<AuthFailure>;
  try {
    record = JSON.parse(readFileSync(authFailFile(home, instance), "utf8")) as Partial<AuthFailure>;
  } catch {
    return undefined;
  }
  const at = typeof record.at === "string" ? Date.parse(record.at) : Number.NaN;
  if (!Number.isFinite(at)) return undefined;
  // A clock that went backwards keeps the window, but never for longer than one window.
  const elapsed = Math.abs(now() - at);
  if (elapsed >= AUTH_BACKOFF_MS) return undefined;
  return {
    v: 1,
    at: record.at as string,
    reason: typeof record.reason === "string" && /^[a-z_]{1,32}$/.test(record.reason) ? record.reason : "unknown",
    remainingMs: AUTH_BACKOFF_MS - elapsed,
  };
}

/** Records a failed sign-in. Best effort: a failure to write never changes the run's outcome. */
export function recordAuthFailure(home: string, instance: string, reason: string, now: () => number): void {
  const file = authFailFile(home, instance);
  try {
    const record: AuthFailure = { v: 1, at: new Date(now()).toISOString(), reason };
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  } catch {
    /* the backoff is a guard, not a precondition */
  }
}

/** Forgets a failed sign-in after a successful one. */
export function clearAuthFailure(home: string, instance: string): void {
  try {
    rmSync(authFailFile(home, instance), { force: true });
  } catch {
    /* best effort */
  }
}
