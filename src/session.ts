// A short-lived UI session: a cookie jar over fetch. The instance does not render
// UI pages for a Basic-authenticated request, so the session signs in through
// login.do. Redirects are not followed, so a login or timeout redirect surfaces
// instead of being silently chased.

export interface PageResponse {
  status: number;
  location: string;
  text: string;
}

export type FetchLike = typeof fetch;

export class UiSession {
  private readonly cookies = new Map<string, string>();

  constructor(
    private readonly baseUrl: string,
    private readonly signal: AbortSignal,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  /** Sends one request; `signal` overrides the session's own (cancel and logout use a fresh one). */
  async send(method: "GET" | "POST", page: string, form?: Record<string, string>, signal: AbortSignal = this.signal): Promise<PageResponse> {
    const headers: Record<string, string> = {
      Accept: "text/html,application/xhtml+xml,text/plain",
      "User-Agent": "ai-4-snow",
    };
    if (this.cookies.size > 0) {
      headers.Cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    }
    const init: RequestInit = { method, headers, redirect: "manual", signal };
    if (form) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      init.body = new URLSearchParams(form).toString();
    }
    const response = await this.fetchImpl(`${this.baseUrl}/${page}`, init);
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(";", 1)[0] ?? "";
      const eq = pair.indexOf("=");
      if (eq > 0) this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
    return {
      status: response.status,
      location: response.headers.get("location") ?? "",
      text: await response.text(),
    };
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
    await bounded(this.send("GET", "logout.do", undefined, AbortSignal.timeout(deadlineMs)), deadlineMs);
  }

  /**
   * Asks the instance to cancel this session's running transaction (the page the platform's
   * "transaction in progress" screen uses). Unverified endpoint: B-219 confirms it.
   */
  async cancelTransaction(deadlineMs: number): Promise<"requested" | "failed"> {
    const answer = await bounded(this.send("GET", "cancel_my_transaction.do", undefined, AbortSignal.timeout(deadlineMs)), deadlineMs);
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
