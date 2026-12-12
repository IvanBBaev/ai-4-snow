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

  async send(method: "GET" | "POST", page: string, form?: Record<string, string>): Promise<PageResponse> {
    const headers: Record<string, string> = {
      Accept: "text/html,application/xhtml+xml,text/plain",
      "User-Agent": "ai-4-snow",
    };
    if (this.cookies.size > 0) {
      headers.Cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    }
    const init: RequestInit = { method, headers, redirect: "manual", signal: this.signal };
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

  async logout(): Promise<void> {
    await this.send("GET", "logout.do").catch(() => undefined);
  }
}
