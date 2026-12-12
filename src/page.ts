// Pure readers for the platform's "Scripts - Background" page (sys.scripts.do).
// A GET renders the form with the session's CSRF token (`sysparm_ck`); a POST of
// that form runs the script and answers a small HTML document whose <pre> block
// holds the gs.print / gs.info output. Nothing here performs I/O.

export const SCRIPTS_PAGE = "sys.scripts.do";

/** The prefix the platform puts on every gs.print / gs.info line. */
export const PRINT_PREFIX = "*** Script: ";

const COMPLETION_MARKER = /Script completed in scope ([^:<]+):/;
const PLATFORM_ERROR = /^(Script compilation error|Script execution error|Evaluator:)/;

export interface PageOutput {
  /** Plain-text output, one printed line per line. */
  output: string;
  /** Scope the platform evaluated the script in, e.g. "global". */
  scope: string;
  /** sys_id of the sys_script_execution_history row, when the page links one. */
  historyId: string;
  /** First compilation / execution error line reported by the platform. */
  platformError?: string;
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
    const code = lower.startsWith("#x")
      ? Number.parseInt(lower.slice(2), 16)
      : lower.startsWith("#")
        ? Number.parseInt(lower.slice(1), 10)
        : Number.NaN;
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
  return (
    /<input\b[^>]*\bname\s*=\s*["']user_password["']/i.test(html) ||
    /<form\b[^>]*\baction\s*=\s*["'][^"']*login\.do/i.test(html)
  );
}

/** A platform error that means the script did not compile; its line, when the message has one. */
export function compileError(platformError: string): { line?: number } | undefined {
  if (!/^Script compilation error/i.test(platformError)) return undefined;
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
  const output = pre?.[1]
    ? decodeHtmlEntities(pre[1].replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")).replace(
        /[ \t\r\n]+$/,
        "",
      )
    : "";
  const result: PageOutput = {
    output,
    scope: completed[1].trim(),
    historyId:
      html.match(/sys_script_execution_history\.do\?sys_id=([0-9a-f]{32})/i)?.[1] ?? "",
  };
  // A printed line ("*** Script: Evaluator: ...") is script output, not a platform error.
  // verify: gs.print newline rendering (B-219). A gs.print of "a\nEvaluator: x" may still
  // render its second line without the print prefix.
  const failure = output.split("\n").find((line) => !line.startsWith(PRINT_PREFIX) && PLATFORM_ERROR.test(line));
  if (failure) result.platformError = failure;
  return result;
}
