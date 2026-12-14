// Pure readers for the platform's "Scripts - Background" page (sys.scripts.do).
// A GET renders the form with the session's CSRF token (`sysparm_ck`); a POST of
// that form runs the script and answers a small HTML document whose <pre> block
// holds the gs.print / gs.info output. Nothing here performs I/O.

import { maskLogLine } from "./mask/index.js";

export const SCRIPTS_PAGE = "sys.scripts.do";

/** The prefix the platform puts on every gs.print / gs.info line. */
export const PRINT_PREFIX = "*** Script: ";

const COMPLETION_MARKER = /Script completed in scope ([^:<]+):/;
/** The platform's two wordings of a script that did not compile (B-232; unobserved: B-140). */
const COMPILE_ERROR = /^(Script compilation error|Javascript compiler exception)/i;
const PLATFORM_ERROR = /^(Script compilation error|Javascript compiler exception|Script execution error|Evaluator:)/;
const HISTORY_LINK = /sys_script_execution_history\.do\?sys_id=([0-9a-f]{32})/i;
const ROLLBACK_LINK = /sys_rollback_context\.do\?sys_id=([0-9a-f]{32})/i;

export interface PageOutput {
  /** Plain-text output, one printed line per line. */
  output: string;
  /** Scope the platform evaluated the script in, e.g. "global". */
  scope: string;
  /** sys_id of the sys_script_execution_history row, when the page's status header links one. */
  historyId: string;
  /** sys_rollback_context the page's status header links, if any: only a cross-check of the history row's (B-028); whether the run asked for it is the runner's check. */
  rollbackContext?: string;
  /**
   * First compilation / execution error line reported by the platform. The runner lets it decide
   * the outcome only when no wrapper marker came back (B-255).
   */
  platformError?: string;
}

/**
 * The platform's status header: its own markup after the "Script completed in scope …" line
 * and before the first <pre>, where the output starts. The platform writes its links there,
 * with the completion line and ahead of the output: the execution history and recovery link,
 * and a rollback link (unobserved: B-145). What the script printed (instance data, a business
 * rule's output) sits inside the <pre> blocks and cannot leave them, as the platform escapes "<";
 * it may quote such a link, so links are read only from this header, the first one in it
 * being the platform's (B-255). "" when no completion line precedes the output, and when the
 * page has no <pre> at all: without it, nothing bounds the header, and every recorded page has
 * one. The history link is provisional (verify: PF-b-5), the layout unobserved: B-138.
 */
function statusHeader(html: string): string {
  const output = html.search(/<pre\b/i);
  if (output === -1) return "";
  const before = html.slice(0, output);
  const completed = COMPLETION_MARKER.exec(before);
  return completed ? before.slice(completed.index + completed[0].length) : "";
}

/**
 * A line the platform wrote itself that reports an error (`Evaluator: …`, `Script compilation
 * error …`, `Javascript compiler exception …`): not printed by a script, so it has no print
 * prefix: a printed `Evaluator:` line keeps it (provisional, verify: PF-b-6). Which lines reach
 * the page (a business rule's errors, for example) is unobserved: B-140.
 */
export function isPlatformErrorLine(line: string): boolean {
  return !line.startsWith(PRINT_PREFIX) && PLATFORM_ERROR.test(line);
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};

export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, entity: string) => {
    const lower = entity.toLowerCase();
    const named = NAMED_ENTITIES[lower];
    if (named !== undefined) return named;
    const code = lower.startsWith("#x") ? Number.parseInt(lower.slice(2), 16) : lower.startsWith("#") ? Number.parseInt(lower.slice(1), 10) : Number.NaN;
    return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** Reads the CSRF token from the rendered form (hidden input, or the g_ck variable). */
export function extractCsrfToken(html: string): string | null {
  for (const input of html.match(/<input\b[^>]*>/gi) ?? []) {
    if (!/\bname\s*=\s*["']sysparm_ck["']/i.test(input)) continue;
    const value = input.match(/\bvalue\s*=\s*["']([^"']+)["']/i);
    if (value?.[1]) return value[1];
  }
  return html.match(/\bg_ck\s*=\s*['"]([^'"]+)['"]/)?.[1] ?? null;
}

/** Names of the form controls on the page (never their values). */
export function listFormFields(html: string): string[] {
  const names = new Set<string>();
  for (const tag of html.match(/<(input|select|textarea)\b[^>]*>/gi) ?? []) {
    const name = tag.match(/\bname\s*=\s*["']([^"']+)["']/i)?.[1];
    if (name) names.add(name);
  }
  return [...names];
}

/** True when the document is the instance's login form (session not accepted). */
export function isLoginPage(html: string): boolean {
  return /<input\b[^>]*\bname\s*=\s*["']user_password["']/i.test(html) || /<form\b[^>]*\baction\s*=\s*["'][^"']*login\.do/i.test(html);
}

/**
 * A platform error that means the script did not compile, in either wording; its line, when the
 * message has one.
 */
export function compileError(platformError: string): { line?: number } | undefined {
  if (!COMPILE_ERROR.test(platformError)) return undefined;
  const line = platformError.match(/\bline:? *(\d+)/i)?.[1];
  return line ? { line: Number(line) } : {};
}

/** The script lines around a 1-based line: two before, the line, two after. */
export function sourceAround(script: string, line: number): string[] {
  const lines = script.split("\n");
  return lines.slice(Math.max(0, line - 3), Math.min(lines.length, line + 2));
}

/**
 * Parses the page's answer to a script POST. Returns null when the document is
 * not a script result (login page, CSRF rejection, empty body): the script did not run.
 */
export function parseScriptResponse(html: string): PageOutput | null {
  const completed = html.match(COMPLETION_MARKER);
  if (!completed?.[1]) return null;
  const pre = html.match(/<pre\b[^>]*>([\s\S]*?)<\/pre>/i);
  // Trim only ASCII whitespace: a trailing U+00A0 is data.
  const output = pre?.[1] ? decodeHtmlEntities(pre[1].replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")).replace(/[ \t\r\n]+$/, "") : "";
  const header = statusHeader(html);
  const result: PageOutput = {
    output,
    scope: completed[1].trim(),
    historyId: header.match(HISTORY_LINK)?.[1] ?? "",
  };
  // unobserved: B-145 (P6) records the link the page shows when rollback recording is on. The run's context is the history row's, read after the run.
  const rollbackContext = header.match(ROLLBACK_LINK)?.[1];
  if (rollbackContext) result.rollbackContext = rollbackContext;
  // A printed line ("*** Script: Evaluator: ...") is script output, not a platform error
  // (provisional, verify: PF-b-6). gs.print's newline rendering is unobserved: B-138. A gs.print
  // of "a\nEvaluator: x" may still render its second line without the print prefix; once a
  // wrapper marker was read, such a line no longer decides the outcome (runner, B-255).
  const failure = output.split("\n").find(isPlatformErrorLine);
  if (failure) result.platformError = failure;
  return result;
}

// ---------------------------------------------------------------------------
// Login and form classification (C3, ARCH-01, ARCH-02, QA-06). The instance answers a
// failed sign-in or a refused form with a page, not an error code; these readers name it.
// Every marker is unobserved: B-138 records the pages a PDI can produce, B-223 the MFA pages.

/** Why the sign-in failed: the user, the password or the login method must change. */
export type AuthReason = "credentials" | "mfa" | "sso" | "locked" | "password_change" | "unknown";
/** Why the instance did not serve the form although the sign-in may have worked. */
export type InstanceReason = "hibernating" | "maintenance" | "no_access" | "elevation" | "unknown";

export type PageVerdict = { failure: "auth"; reason: AuthReason } | { failure: "instance"; reason: InstanceReason };

/** One answer of the instance, as the session reads it. */
export interface PageAnswer {
  status: number;
  location: string;
  text: string;
}

/** The developer portal a hibernating PDI redirects to. */
// unobserved: B-138
export const HIBERNATING_HOST = /(^|\.)developer\.servicenow\.com$/i;
// unobserved: B-138
export const HIBERNATING_MARKER = /\b(instance|it) (is|has been) hibernat|\bhibernating\b|\bwake (up )?(your|the) instance\b/i;
// unobserved: B-138
export const MAINTENANCE_MARKER = /\b(undergoing|under|scheduled|for) maintenance\b|\btemporarily unavailable\b|\binstance is (currently )?unavailable\b/i;
/** The MFA challenge and enrolment pages. */
// unobserved: B-223
export const MFA_PAGE = /\b(validate_multifactor_auth_code|multifactor_auth_setup|mfa_enrol\w*|mfa_setup)\.do\b/i;
/** A redirect into single sign-on, or an auto-posted SAML request. */
// unobserved: B-138
export const SSO_LOCATION = /\b(login_with_sso|external_login_page|saml_redirector)\.do\b|\/saml2?\b|\/sso\b|\/oauth2?\/authorize\b/i;
// unobserved: B-138
export const SSO_MARKER = /\bname\s*=\s*["']SAMLRequest["']/i;
// unobserved: B-138
export const LOCKED_MARKER = /\b(user|account) (is |has been )?locked( out)?\b|\blocked out\b/i;
// unobserved: B-138
export const PASSWORD_CHANGE_MARKER =
  /\b(change_password|password_change|sys_user_change_password)\.do\b|\bpassword (has )?expired\b|\bmust change (your )?password\b/i;
/** Scripts - Background behind an elevated role (e.g. security_admin) that is not active at login. */
// unobserved: B-138
export const ELEVATION_MARKER = /\belevat(e|ed|ion) (of )?(roles?|privileges?)\b|\brequires? (an )?elevated role\b/i;
/** The form refused to a signed-in user without the role glide.script_processor.admin names. */
// unobserved: B-138
export const NO_ACCESS_MARKER =
  /\bsecurity restricted\b|\bsecurity constraints prevent access\b|\bnot authori[sz]ed to (view|access)\b|\byou do not have (the )?(permission|access|rights?)\b|\binsufficient (rights|privileges)\b/i;
// unobserved: B-138
export const LOGIN_LOCATION = /(^|\/)login\.do\b/i;

/** Longest excerpt of an unrecognised page that the output carries. */
export const EXCERPT_LENGTH = 200;

function locationHost(location: string, instanceHost: string): string {
  try {
    return new URL(location, `https://${instanceHost}/`).host.toLowerCase();
  } catch {
    return "";
  }
}

/** A verdict from where the answer redirects to, or null when the location says nothing. */
function classifyLocation(location: string, instanceHost: string): PageVerdict | null {
  if (!location) return null;
  const host = locationHost(location, instanceHost);
  if (HIBERNATING_HOST.test(host)) return { failure: "instance", reason: "hibernating" };
  if (LOGIN_LOCATION.test(location) && host === instanceHost.toLowerCase()) return { failure: "auth", reason: "credentials" };
  if (MFA_PAGE.test(location)) return { failure: "auth", reason: "mfa" };
  if (PASSWORD_CHANGE_MARKER.test(location)) return { failure: "auth", reason: "password_change" };
  if (SSO_LOCATION.test(location) || (host && host !== instanceHost.toLowerCase())) return { failure: "auth", reason: "sso" };
  return null;
}

/** Body markers that name a sign-in problem, checked on the login answer and on the form answer. */
function classifyAuthBody(text: string): PageVerdict | null {
  if (MFA_PAGE.test(text)) return { failure: "auth", reason: "mfa" };
  if (SSO_MARKER.test(text)) return { failure: "auth", reason: "sso" };
  if (PASSWORD_CHANGE_MARKER.test(text)) return { failure: "auth", reason: "password_change" };
  if (LOCKED_MARKER.test(text)) return { failure: "auth", reason: "locked" };
  return null;
}

/** A server error, named by its page: hibernating, maintenance, or unknown. */
function classifyServerError(answer: PageAnswer): PageVerdict | null {
  if (answer.status < 500) return null;
  if (HIBERNATING_MARKER.test(answer.text)) return { failure: "instance", reason: "hibernating" };
  if (answer.status === 503 || MAINTENANCE_MARKER.test(answer.text)) return { failure: "instance", reason: "maintenance" };
  return { failure: "instance", reason: "unknown" };
}

/**
 * Reads the answer to the login POST. Null means "go on and open the form": a redirect
 * into the UI, or a page the form request settles (the login page again is decided there).
 * Body markers count only on a failed status or on a sign-in page, because a signed-in
 * UI page may mention MFA, locks or maintenance in its menus and banners.
 */
export function classifyLoginAnswer(answer: PageAnswer, instanceHost: string): PageVerdict | null {
  const serverError = classifyServerError(answer);
  if (serverError) return serverError;
  const redirected = classifyLocation(answer.location, instanceHost);
  if (redirected && redirected.reason !== "credentials") return redirected;
  if (answer.status === 401 || answer.status === 403) return classifyAuthBody(answer.text) ?? { failure: "auth", reason: "credentials" };
  if (answer.status >= 400) return classifyAuthBody(answer.text) ?? { failure: "auth", reason: "unknown" };
  if (isLoginPage(answer.text) || SSO_MARKER.test(answer.text) || MFA_PAGE.test(answer.text)) return classifyAuthBody(answer.text);
  return null;
}

/**
 * Names why sys.scripts.do did not render the form (no CSRF token). `login` is the answer
 * to the login POST: when the form request lands on the login page, its markers
 * (lock, MFA, password change) tell the reason apart from a wrong password.
 */
export function classifyFormAnswer(answer: PageAnswer, instanceHost: string, login?: PageAnswer): PageVerdict {
  const serverError = classifyServerError(answer);
  if (serverError) return serverError;
  const fromLogin = login ? classifyAuthBody(login.text) : null;
  const redirected = classifyLocation(answer.location, instanceHost);
  if (redirected) return redirected.reason === "credentials" ? (fromLogin ?? redirected) : redirected;
  const fromBody = classifyAuthBody(answer.text);
  if (fromBody) return fromBody;
  if (isLoginPage(answer.text)) return fromLogin ?? { failure: "auth", reason: "credentials" };
  if (ELEVATION_MARKER.test(answer.text)) return { failure: "instance", reason: "elevation" };
  if (answer.status === 401) return { failure: "auth", reason: "credentials" };
  if (answer.status === 403 || NO_ACCESS_MARKER.test(answer.text)) return { failure: "instance", reason: "no_access" };
  if (HIBERNATING_MARKER.test(answer.text)) return { failure: "instance", reason: "hibernating" };
  if (MAINTENANCE_MARKER.test(answer.text)) return { failure: "instance", reason: "maintenance" };
  // A signed-in user sent elsewhere inside the instance: the form is not theirs to open.
  if (answer.status >= 300 && answer.status < 400 && answer.location) return { failure: "instance", reason: "no_access" };
  return { failure: "auth", reason: "unknown" };
}

const SECRET_PAIR =
  /\b(JSESSIONID|glide_[a-z_]+|BIGipServer[\w.-]*|sysparm_ck|g_ck|[\w-]*(token|session|password|passwd|secret|cookie)[\w-]*)(\s*[=:]\s*)(["']?)[^\s"';&<>,]+/gi;
const LONG_TOKEN = /[A-Za-z0-9+/_.-]{20,}={0,2}/g;
/** What is glued to a masked value: the rest of one opaque run, under 20 characters once LONG_TOKEN took the longer ones. */
const GLUED = /[\w+-]*(\[REDACTED:secret\]|\[redacted\])[\w+-]*/g;

/**
 * A plain-text excerpt of an unrecognised page, at most EXCERPT_LENGTH characters:
 * scripts, styles, tags and attribute values (hidden inputs, cookies in markup) are
 * dropped, what a log line masks is masked (B-241), and anything else shaped like a token or a
 * cookie value is redacted.
 */
export function pageExcerpt(html: string, max = EXCERPT_LENGTH): string {
  const text = decodeHtmlEntities(
    html
      .slice(0, 65_536)
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|noscript|template)\b[\s\S]*?(<\/\1\s*>|$)/gi, " ")
      .replace(/<[^>]*>?/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
  const shown = maskLogLine(text).value.replace(SECRET_PAIR, "$1$3$4[redacted]").replace(LONG_TOKEN, "[redacted]").replace(GLUED, "$1");
  const chars = Array.from(shown);
  return chars.length <= max ? shown : `${chars.slice(0, max - 1).join("")}…`;
}
