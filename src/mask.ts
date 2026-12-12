// Masking of secret-like values (B-250; OD-21 P9, the first part of masking v2). Pure: no I/O.
//
// The instance knowledge masks every condition, qualifier, join clause and endpoint with these
// rules before anything is stored (src/knowledge/extract.ts), and again whenever it shows one
// (pages, `kb field`, `kb table --all`, `kb grep`), so a build made by an older version is shown
// masked too. Run output (src/redact.ts) uses the tokenizer and the token shapes on its log
// lines and result strings.
//
// - URLs (maskUrl): scheme, host, port and path stay; the user info, every query value (the
//   names stay) and the fragment are dropped; path segments of webhook and token shapes,
//   `name=value` segments, e-mail addresses and high-entropy segments are masked; 32-hex
//   sys_ids, GUIDs and `${…}` placeholders stay.
// - Text (maskText): the literal compared with or assigned to a secret-named identifier is
//   masked by a tokenizer (`token == "x"`, `u_api_key!=x`, `"client_secret": "x"`,
//   `setBasicAuth("u", "p")`, also across line breaks and inside an escaped JSON string), and
//   so are the literals joined to it (`+ "x"`; after an assignment also `|| "x"`, `? "x" : "y"`),
//   vendor tokens, credentials and the URLs in the text. A condition is code: a value that is code (`previous.u_token`,
//   `gs.getProperty(…)`) stays. In a log line (maskLogLine) a value is data, whatever its shape.
//   In an encoded query ("query" mode) a masked value ends at its term's `^`, and each of its
//   `@` or `,` parts is masked on its own, so `u_token=x^state=1` keeps `^state=1`.
// A mask reads MARKER and never sits next to an unmasked part of the value it replaced. Every
// function is idempotent and never throws on malformed input. The patterns and the masking
// version are in masking.json. This is an accident guard, not a boundary: a script or an admin
// can encode a value past it.

import { isSecretFieldName, secretTextPatterns, secretValueKind } from "./analyzer/api.js";
import { ENCODED_QUERY_OPERATORS, FIELD_VALUE_OPERATORS } from "./analyzer/encoded-query.js";
import maskingData from "./masking.json" with { type: "json" };

interface MaskingData {
  version: number;
  secretName: { pattern: string; flags: string };
  credentialCalls: Array<{ name: string; argument: number }>;
  tokens: Array<{ id: string; pattern: string; flags: string }>;
  url: {
    webhookHosts: Array<{ id: string; host: string; keep: number }>;
    hookSegments: string[];
    secretSegments: string[];
    highEntropy: { minLength: number; maxMeanWordLength: number; minDigitRuns: number; minDigits: number };
  };
}

const DATA = maskingData as MaskingData;

/** The masking version: builds, pages and dataset specs record it (B-250). */
export const MASK_VERSION: number = DATA.version;

/** What a masked value reads. */
export const MARKER = "[REDACTED:secret]";

/** How a stored column is masked: free text (a UI action condition, a join clause), an encoded query, or a URL. */
export type MaskRule = "text" | "query" | "url";

interface Count {
  n: number;
}

const MARKER_ONLY = /^\[REDACTED:[a-z]+\]$/;
const isMarker = (value: string): boolean => MARKER_ONLY.test(value);
const PLACEHOLDERS_ONLY = /^(?:\$\{[^{}]*\})+$/;
const isPlaceholder = (value: string): boolean => PLACEHOLDERS_ONLY.test(value);
/** Kept as they are: empty, already masked (also in quotes, as text masking leaves a quoted value), or `${…}` placeholders only. */
const keptValue = (value: string): boolean => value === "" || isMarker(value) || isMarker(value.replace(/^["'`]+|["'`]+$/g, "")) || isPlaceholder(value);

const SECRET_NAME = new RegExp(DATA.secretName.pattern, DATA.secretName.flags.replace("g", ""));
/**
 * True when `name` ends in a word that names a secret (`current.u_api_key`, `X-API-Key`,
 * `x_acme.api.key`, `u_pass`, `AccountKey`): by secretName or by the analyzer's fieldNames.
 */
function isSecretName(name: string): boolean {
  const tail = name.length > 64 ? name.slice(-64) : name;
  return SECRET_NAME.test(tail) || isSecretFieldName(tail);
}

/** Credentials inside text (PEM, bearer, basic, JWT) and vendor tokens, as global regular expressions. */
const TOKENS = [
  ...secretTextPatterns("result"),
  ...DATA.tokens.map((t) => ({ id: t.id, regex: new RegExp(t.pattern, t.flags.includes("g") ? t.flags : `${t.flags}g`) })),
];

function maskTokens(text: string, count: Count): string {
  let value = text;
  for (const { regex } of TOKENS) {
    regex.lastIndex = 0;
    value = value.replace(regex, () => {
      count.n++;
      return MARKER;
    });
  }
  return value;
}

function hasToken(text: string): boolean {
  return TOKENS.some(({ regex }) => {
    regex.lastIndex = 0;
    const found = regex.test(text);
    regex.lastIndex = 0;
    return found;
  });
}

/** A whole value that is a credential (a PEM key, `Bearer …`, `Basic …`, a JWT). */
const wholeCredential = (text: string): boolean => secretValueKind(text) !== undefined || secretValueKind(text.trim()) !== undefined;

// --- placeholders ---------------------------------------------------------------------------

/**
 * A search of `text` for the characters of `chars` at or after `from`, outside `${…}`
 * placeholders; -1 when none. A `${` that no `}` closes is plain text. For repeated searches of
 * one string: its last `}` is found once, so no search scans the rest of the string again.
 */
function outsideFinder(text: string): (chars: string, from?: number) => number {
  const lastClose = text.lastIndexOf("}");
  return (chars, from = 0) => {
    for (let i = from; i < text.length; i++) {
      const ch = text[i] as string;
      if (ch === "$" && text[i + 1] === "{" && lastClose > i + 1) {
        i = text.indexOf("}", i + 2);
        continue;
      }
      if (chars.includes(ch)) return i;
    }
    return -1;
  };
}

/** Index of the first character of `chars` at or after `from`, outside `${…}` placeholders; -1 when none. */
function findOutside(text: string, chars: string, from = 0): number {
  return outsideFinder(text)(chars, from);
}

/** `text` split at every character of `chars` outside placeholders. */
function splitOutside(text: string, chars: string): string[] {
  const find = outsideFinder(text);
  const parts: string[] = [];
  let start = 0;
  for (let at = find(chars); at >= 0; at = find(chars, start)) {
    parts.push(text.slice(start, at));
    start = at + 1;
  }
  parts.push(text.slice(start));
  return parts;
}

/** The literal runs and placeholders of `text`, in order. */
function placeholderRuns(text: string): Array<{ text: string; placeholder: boolean }> {
  const runs: Array<{ text: string; placeholder: boolean }> = [];
  let last = 0;
  for (const m of text.matchAll(/\$\{[^{}]*\}/g)) {
    if (m.index > last) runs.push({ text: text.slice(last, m.index), placeholder: false });
    runs.push({ text: m[0], placeholder: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) runs.push({ text: text.slice(last), placeholder: false });
  return runs;
}

// --- URLs -----------------------------------------------------------------------------------

const HOOK_SEGMENTS = new Set(DATA.url.hookSegments);
const SECRET_SEGMENTS = new Set(DATA.url.secretSegments);
const HIGH_ENTROPY = DATA.url.highEntropy;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SYS_ID = /^[0-9a-f]{32}$/;
const EMAIL = /^[^@\s/]+@[^@\s/]+\.[A-Za-z]{2,}$/;
const WORDS = /[A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z]+|[A-Z]+|[0-9]+/g;
/** Parameter names that carry credentials besides the secret names (`?key=`, `&sig=`); used where query values are kept (run output). */
const SECRET_URL_PARAM = /^(key|sig|signature|auth|authorization|credentials?|code)$/i;

/** A run of 20+ base62 / base64url / hex characters whose words are too short, or too full of digits, to be words. */
function highEntropy(run: string): boolean {
  if (run.length < HIGH_ENTROPY.minLength || !/^[A-Za-z0-9_-]+={0,2}$/.test(run)) return false;
  const core = run.replace(/=+$/, "");
  if (SYS_ID.test(core) || GUID.test(core) || /^[0-9]+$/.test(core)) return false;
  let words = 0;
  let chars = 0;
  let digitRuns = 0;
  let digits = 0;
  for (const chunk of core.split(/[-_]+/)) {
    for (const m of chunk.matchAll(WORDS)) {
      words++;
      chars += m[0].length;
      if (m[0].charCodeAt(0) <= 57) {
        digitRuns++;
        digits += m[0].length;
      }
    }
  }
  return words > 0 && (chars / words < HIGH_ENTROPY.maxMeanWordLength || (digitRuns >= HIGH_ENTROPY.minDigitRuns && digits >= HIGH_ENTROPY.minDigits));
}

const decoded = (segment: string): string => {
  if (!segment.includes("%")) return segment;
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

/** A value after a secret-named segment (`/key/<value>`) rather than a word (`/token/refresh`). */
const valueLike = (segment: string): boolean => /\d/.test(segment) || segment.length >= 16 || /.[A-Z]/.test(segment) || /[^A-Za-z_-]/.test(segment);

/** The path segments a webhook host keeps before the credential; undefined for any other host. */
const webhookKeep = (host: string): number | undefined => DATA.url.webhookHosts.find((rule) => rule.host === host)?.keep;

interface UrlOptions {
  /** P9 (knowledge): drop every query value and the fragment, mask e-mail and high-entropy segments. Without it (run output) only secrets go. */
  drop: boolean;
}

/** `name=value`: the name stays; the value is dropped (P9) or, without `drop`, masked when the name is secret. */
function maskParam(param: string, options: UrlOptions, count: Count): string {
  const eq = findOutside(param, "=");
  if (eq < 0) return maskBare(param, options, count);
  const name = param.slice(0, eq);
  const value = param.slice(eq + 1);
  const shownName = maskBare(name, options, count);
  if (keptValue(value)) return `${shownName}=${value}`;
  if (options.drop || isSecretName(name) || SECRET_URL_PARAM.test(name)) {
    count.n++;
    return `${shownName}=${MARKER}`;
  }
  return `${shownName}=${value}`;
}

/** A bare name or flag (`?flag`, a matrix name): masked only when it is a token, an e-mail address or (P9) high-entropy. */
function maskBare(text: string, options: UrlOptions, count: Count): string {
  if (keptValue(text)) return text;
  const plain = decoded(text);
  if (hasToken(text) || hasToken(plain) || (options.drop && (EMAIL.test(plain) || highEntropy(text)))) {
    count.n++;
    return MARKER;
  }
  return text;
}

/** One path segment, outside any webhook or hook context. */
function maskSegment(segment: string, options: UrlOptions, count: Count): string {
  if (keptValue(segment)) return segment;
  const plain = decoded(segment);
  if (hasToken(segment) || hasToken(plain) || (options.drop && (EMAIL.test(plain) || highEntropy(segment)))) {
    count.n++;
    return MARKER;
  }
  const semi = findOutside(segment, ";");
  if (semi >= 0) {
    // Matrix parameters (`;jsessionid=…`) are parameters like the query's.
    const params = splitOutside(segment.slice(semi + 1), ";").map((param) => maskParam(param, options, count));
    return [maskSegment(segment.slice(0, semi), options, count), ...params].join(";");
  }
  const eq = findOutside(segment, "=");
  // `name=value`, not the `=` padding at the end of base64.
  if (eq > 0 && !/^=*$/.test(segment.slice(eq + 1))) return maskParam(segment, options, count);
  const colon = findOutside(segment, ":");
  if (colon > 0 && colon < segment.length - 1 && isSecretName(segment.slice(0, colon)) && !keptValue(segment.slice(colon + 1))) {
    count.n++;
    return `${segment.slice(0, colon + 1)}${MARKER}`;
  }
  if (!options.drop) return segment;
  let masked = false;
  const runs = placeholderRuns(segment).map((run) => {
    if (run.placeholder || !highEntropy(run.text)) return run.text;
    masked = true;
    count.n++;
    return MARKER;
  });
  return masked ? runs.join("") : segment;
}

/** The authority with its user info masked (placeholders only stay), and its host in lower case. */
function maskAuthority(authority: string, count: Count): { text: string; host: string } {
  const find = outsideFinder(authority);
  let at = -1;
  for (let i = find("@"); i >= 0; i = find("@", i + 1)) at = i;
  const hostPort = at < 0 ? authority : authority.slice(at + 1);
  const host = hostPort.replace(/:\d*$/, "").toLowerCase();
  if (at < 0) return { text: authority, host };
  const user = authority.slice(0, at);
  if (keptValue(user) || /^(?:\$\{[^{}]*\}|:)+$/.test(user)) return { text: authority, host };
  count.n++;
  return { text: `${MARKER}@${hostPort}`, host };
}

const BARE_HOST = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?::\d+)?$/;

/** One URL without surrounding white space. */
function maskOneUrl(url: string, options: UrlOptions, count: Count): string {
  let rest = url;
  let fragment: string | undefined;
  let query: string | undefined;
  const hash = findOutside(rest, "#");
  if (hash >= 0) {
    fragment = rest.slice(hash + 1);
    rest = rest.slice(0, hash);
  }
  const mark = findOutside(rest, "?");
  if (mark >= 0) {
    query = rest.slice(mark + 1);
    rest = rest.slice(0, mark);
  }
  let head = "";
  let path = rest;
  let host = "";
  const scheme = /^(?:[A-Za-z][A-Za-z0-9+.-]*:)?\/\//.exec(rest);
  if (scheme) {
    const slash = findOutside(rest, "/", scheme[0].length);
    const authority = maskAuthority(slash < 0 ? rest.slice(scheme[0].length) : rest.slice(scheme[0].length, slash), count);
    head = `${scheme[0]}${authority.text}`;
    host = authority.host;
    path = slash < 0 ? "" : rest.slice(slash);
  } else {
    // No `//`: a placeholder base (`${base}/x`), a bare host (`api.example.com/x`), or `user:pw@host/x`.
    const slash = findOutside(rest, "/");
    const first = slash < 0 ? rest : rest.slice(0, slash);
    if (findOutside(first, "@") >= 0 || BARE_HOST.test(first)) {
      const authority = maskAuthority(first, count);
      head = authority.text;
      host = authority.host;
      path = slash < 0 ? "" : rest.slice(slash);
    }
  }
  const out = [head + maskPath(path, host, options, count)];
  if (query !== undefined) out.push(`?${maskQuery(query, options, count)}`);
  if (fragment !== undefined) out.push(`#${maskFragment(fragment, options, count)}`);
  return out.join("");
}

function maskQuery(query: string, options: UrlOptions, count: Count): string {
  // Split at `&` and `;`, keeping each separator as it was.
  const find = outsideFinder(query);
  let out = "";
  let start = 0;
  for (let at = find("&;"); ; at = find("&;", start)) {
    const end = at < 0 ? query.length : at;
    out += maskParam(query.slice(start, end), options, count);
    if (at < 0) return out;
    out += query[at];
    start = at + 1;
  }
}

function maskFragment(fragment: string, options: UrlOptions, count: Count): string {
  if (keptValue(fragment)) return fragment;
  if (options.drop) {
    count.n++;
    return MARKER;
  }
  return findOutside(fragment, "=") >= 0 ? maskQuery(fragment, options, count) : fragment;
}

/** The path: webhook hosts and hook segments mask everything after them, secret segments the next value, the rest segment by segment. */
function maskPath(path: string, host: string, options: UrlOptions, count: Count): string {
  if (path === "") return path;
  const segments = splitOutside(path, "/");
  let keep = webhookKeep(host);
  let hidden = false;
  let previous = "";
  const out: string[] = [];
  /** A run of segments after a webhook prefix or a hook segment becomes one marker. */
  let collapsing = false;
  for (const segment of segments) {
    if (segment === "") {
      out.push(segment);
      collapsing = false;
      continue;
    }
    if (hidden) {
      if (isPlaceholder(segment)) {
        out.push(segment);
        collapsing = false;
      } else if (!collapsing) {
        if (!isMarker(segment)) count.n++;
        out.push(MARKER);
        collapsing = true;
      }
      continue;
    }
    const lower = segment.toLowerCase();
    if (keep !== undefined) {
      out.push(segment);
      keep--;
      if (keep <= 0) hidden = true;
      continue;
    }
    if (HOOK_SEGMENTS.has(lower)) {
      out.push(segment);
      hidden = true;
      continue;
    }
    if (SECRET_SEGMENTS.has(previous) && !keptValue(segment) && valueLike(segment)) {
      count.n++;
      out.push(MARKER);
    } else out.push(maskSegment(segment, options, count));
    previous = lower;
  }
  return out.join("/");
}

/** An endpoint (OD-21 P9): scheme, host, port and path stay, credentials and parameter values go. */
export function maskUrl(url: string): string {
  return maskUrlCounted(url, { drop: true }, { n: 0 });
}

function maskUrlCounted(url: string, options: UrlOptions, count: Count): string {
  const start = url.length - url.trimStart().length;
  const end = url.trimEnd().length;
  const core = url.slice(start, end);
  if (core === "") return url;
  if (wholeCredential(core)) {
    count.n++;
    return `${url.slice(0, start)}${MARKER}${url.slice(end)}`;
  }
  // A value with white space inside is text that holds URLs, not one URL.
  if (/\s/.test(core)) return maskFreeText(url, "text", options, count, "code");
  return `${url.slice(0, start)}${maskTokens(maskOneUrl(core, options, count), count)}${url.slice(end)}`;
}

/**
 * The `scheme://…` URLs inside `text`, each masked; a URL ends at white space, a quote, `<`, `>`
 * or `^`. A URL with escaped slashes (`https:\/\/…` in a JSON string) is masked unescaped and
 * escaped again.
 */
function maskUrlsIn(text: string, options: UrlOptions, count: Count): string {
  let out = "";
  let copied = 0;
  let from = 0;
  let plain = text.indexOf("://");
  let escaped = text.indexOf(":\\/\\/");
  while (plain >= 0 || escaped >= 0) {
    if (plain >= 0 && plain < from) plain = text.indexOf("://", from);
    if (escaped >= 0 && escaped < from) escaped = text.indexOf(":\\/\\/", from);
    if (plain < 0 && escaped < 0) break;
    const slashes = escaped >= 0 && (plain < 0 || escaped < plain);
    const at = slashes ? escaped : plain;
    let start = at;
    while (start > 0 && at - start < 32 && /[A-Za-z0-9+.-]/.test(text[start - 1] as string)) start--;
    while (start < at && !/[A-Za-z]/.test(text[start] as string)) start++;
    if (start === at || start < copied) {
      from = at + 3;
      continue;
    }
    let end = at + (slashes ? 5 : 3);
    while (end < text.length && !/[\s"'`<>^]/.test(text[end] as string)) {
      if (slashes && text[end] === "\\") {
        if (text[end + 1] !== "/") break;
        end++;
      }
      end++;
    }
    const url = text.slice(start, end);
    out +=
      text.slice(copied, start) + (slashes ? maskOneUrl(url.replace(/\\\//g, "/"), options, count).replace(/\//g, "\\/") : maskOneUrl(url, options, count));
    copied = end;
    from = end;
  }
  return copied === 0 ? text : out + text.slice(copied);
}

// --- text: the tokenizer ----------------------------------------------------------------------

/** Characters of an identifier run (`current.u_api_key`, `X-API-Key`, `$token`, `--password`). */
const identChar = (code: number): boolean =>
  (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 46 || code === 36 || code === 45;
/** Comparison and assignment operators after a secret-named identifier, longest first. */
const OPERATORS = ["===", "!==", "==", "!=", "<>", ":=", "=", ":"];
/** An unquoted value in code (a condition of the knowledge) ends at one of these. */
const CODE_VALUE_END = /[\s"'`,;&)\]}<>|^]/;
/** An unquoted value in a log line is data: it ends only at white space, a quote, `,`, `;` or `&` (as B-216's pattern did). */
const DATA_VALUE_END = /[\s"'`,;&]/;
/** Unquoted words that are never a secret. */
const NOT_SECRET = new Set(["null", "undefined", "true", "false", "NaN", "new", "typeof", "function"]);
/** After a bare `pass` an unquoted number of at most three digits is a count (`Tests pass: 5, fail: 0`); after any other secret name a number is masked (a PIN, an OTP). */
const BARE_PASS = /^pass$/i;
const PASS_COUNT = /^\d{1,3}$/;
/** Comparisons: their value ends before a `?`, `||` or `??` that follows it (`a == "…" ? "x" : "y"`), which binds looser. */
const COMPARISONS = new Set(["===", "!==", "==", "!=", "<>"]);
/** How a script prints an object (`token: [object GlideRecord]`): never a secret. */
const OBJECT_TEXT = /^\[object [A-Za-z][\w$.]*\]/;
const MARKER_AT = /^\[REDACTED:[a-z]+\]/;
/** Encoded-query operators, longest first; the analyzer's list. */
const QUERY_OPERATORS = [...ENCODED_QUERY_OPERATORS].sort((a, b) => b.length - a.length);
const OPERATOR_LITERALS = new Set([...ENCODED_QUERY_OPERATORS, "==", "===", "!=="]);
const CREDENTIAL_CALLS = new Map(DATA.credentialCalls.map((c) => [c.name.toLowerCase(), c.argument]));
/** Methods that return the value of a field, as in `current.u_token.toString() == "…"`. */
const VALUE_METHODS = "toString|getValue|getDisplayValue|valueOf|trim|toLowerCase|toUpperCase";
const VALUE_METHOD = new RegExp(`\\.(?:${VALUE_METHODS})$`);
const EMPTY_CALL = /^[ \t]*\([ \t]*\)/;
/**
 * What may follow a secret-named operand before its operator, up to SUFFIX_MAX times: a value
 * method (`.toString().trim()`), an empty string added (`+ ''`), or the closing parenthesis of a
 * call around it (`String(current.u_api_key)`, `getValue("u_token")`).
 */
const OPERAND_SUFFIX = new RegExp("^\\s*(?:\\.(?:" + VALUE_METHODS + ")\\s*\\(\\s*\\)|\\+\\s*(?:''|\"\"|``)|\\))");
const SUFFIX_MAX = 6;
/** A type check (`typeof current.u_token == "string"`) compares no value. */
const TYPEOF_BEFORE = /\btypeof\s*\(?\s*$/;
/** Objects of server and client scripts: a value that is a member of one is code (`previous.u_token`), not a literal. */
const SCRIPT_ROOTS = new Set([
  "current",
  "previous",
  "gs",
  "g_form",
  "g_user",
  "g_scratchpad",
  "g_list",
  "this",
  "JSON",
  "Math",
  "String",
  "Number",
  "Boolean",
]);
/** ServiceNow's script objects: in a log line, a member of one (`current.u_x`, `gs.getProperty(…)`) is the only value taken for code. */
const LOG_CODE_ROOTS = new Set(["current", "previous", "gs", "g_form", "g_user", "g_scratchpad", "g_list"]);
const MEMBER_PATH = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/;
/** A variable (`gr`, `parent`), the start of a dotted path to a field. */
const VARIABLE = /^[a-z_$][\w$]*$/;
/** The last part of a dotted path to a field (`gr.u_old_token`, `parent.sys_id`). */
const FIELD_NAME = /^[a-z][a-z0-9]*_[a-z0-9_]*$/;

const QUOTES = "\"'`";
/** Backslashes before an escaped quote at most (a JSON string inside JSON inside JSON). */
const MAX_ESCAPES = 7;
/** White space at most between a name, its operator and its value (line breaks included). */
const SPACE_MAX = 256;
/** Characters at most that a value, a call or an index is scanned for its parts or its closing bracket. */
const SCAN_MAX = 512;

/** How the tokenizer reads a value: a term of an encoded query, code (a condition of the knowledge) or data (a log line). */
type ValueMode = "query" | "code" | "data";
type Replace = (from: number, to: number, value: string) => void;

const isSpace = (c: string | undefined): boolean => c !== undefined && /\s/.test(c);

/** Where the white space at `at` ends (line breaks too), after at most SPACE_MAX characters of it. */
function skipSpace(text: string, at: number, end: number): number {
  let k = at;
  while (k < end && k - at < SPACE_MAX && isSpace(text[k])) k++;
  return k;
}

/** The index of the first line break at or after `from` before `end`; `end` when none. */
function lineEnd(text: string, from: number, end: number): number {
  const at = text.indexOf("\n", from);
  return at >= 0 && at < end ? at : end;
}

/** A quoted literal at `at` (an opening quote) up to its closing quote before `end`: the content span, or undefined when it does not close. */
function quotedAt(text: string, at: number, end: number): { start: number; end: number } | undefined {
  const quote = text[at] as string;
  for (let p = at + 1; p < end; p++) {
    const c = text[p];
    if (c === "\\") p++;
    else if (c === quote) return { start: at + 1, end: p };
  }
  return undefined;
}

/** The delimiter of a literal at `at`: a quote, or an escaped quote (`\"` in a JSON string inside JSON); undefined when there is none. */
function delimiterAt(text: string, at: number): string | undefined {
  let escapes = 0;
  while (escapes <= MAX_ESCAPES && text[at + escapes] === "\\") escapes++;
  const quote = text[at + escapes];
  return escapes <= MAX_ESCAPES && quote !== undefined && QUOTES.includes(quote) ? text.slice(at, at + escapes + 1) : undefined;
}

/**
 * The content of the literal that `delimiter` opens at `at`: up to the same delimiter (a quote
 * with exactly as many backslashes before it), on the same line; a plain quote as quotedAt finds it.
 */
function literalAt(text: string, at: number, end: number, delimiter: string): { start: number; end: number } | undefined {
  if (delimiter.length === 1) return quotedAt(text, at, end);
  const quote = delimiter[delimiter.length - 1];
  const escapes = delimiter.length - 1;
  for (let p = at + delimiter.length; p < end; p++) {
    if (text[p] === "\n") return undefined;
    if (text[p] !== quote) continue;
    let before = 0;
    while (text[p - 1 - before] === "\\") before++;
    if (before === escapes) return { start: at + delimiter.length, end: p - escapes };
  }
  return undefined;
}

/** The delimiter around the name at [i, j) when the same one closes it at j (`"api_key"`, `\"client_secret\"`). */
function nameDelimiter(text: string, i: number, j: number): string | undefined {
  const quote = text[i - 1];
  if (quote === undefined || !QUOTES.includes(quote)) return undefined;
  let escapes = 0;
  while (escapes < MAX_ESCAPES && text[i - 2 - escapes] === "\\") escapes++;
  const delimiter = `${"\\".repeat(escapes)}${quote}`;
  return text.startsWith(delimiter, j) ? delimiter : undefined;
}

/** The value after an operator at `at`: its span (without delimiters), and where scanning goes on. */
function valueAt(text: string, at: number, end: number, mode: ValueMode): { start: number; end: number; next: number; quoted: boolean } | undefined {
  if (at >= end) return undefined;
  const delimiter = delimiterAt(text, at);
  if (delimiter) {
    const literal = literalAt(text, at, end, delimiter);
    if (literal) return { ...literal, next: literal.end + delimiter.length, quoted: true };
    // Unclosed: everything to the end of the term (query) or of the line.
    const stop = mode === "query" ? end : lineEnd(text, at, end);
    return { start: at + delimiter.length, end: stop, next: stop, quoted: true };
  }
  // Already masked: the whole marker, though `]` ends an unquoted value in code.
  const marker = MARKER_AT.exec(text.slice(at, Math.min(end, at + 32)))?.[0];
  if (marker) return { start: at, end: at + marker.length, next: at + marker.length, quoted: false };
  if (mode === "query") return { start: at, end, next: end, quoted: false };
  const stop = mode === "code" ? CODE_VALUE_END : DATA_VALUE_END;
  let p = at;
  while (p < end && !stop.test(text[p] as string)) p++;
  return { start: at, end: p, next: p, quoted: false };
}

/**
 * The index of the bracket that closes the `(` or `[` at `open`, each bracket closed by its own
 * kind, within SCAN_MAX characters; undefined when it does not close there.
 */
function closingBracket(text: string, open: number, end: number): number | undefined {
  const stop = Math.min(end, open + SCAN_MAX);
  const closers: string[] = [];
  for (let p = open; p < stop; p++) {
    const c = text[p] as string;
    if (c === "(" || c === "[") closers.push(c === "(" ? ")" : "]");
    else if (c === ")" || c === "]") {
      if (closers.pop() !== c) return undefined;
      if (closers.length === 0) return p;
    } else if (QUOTES.includes(c)) {
      const quoted = quotedAt(text, p, stop);
      if (!quoted) return undefined;
      p = quoted.end;
    }
  }
  return undefined;
}

/**
 * True when the unquoted value at `at` is code, not a literal. In code (a condition of the
 * knowledge): a member of a script object (`previous.u_token`, `gs.getProperty(…)`), a dotted
 * path from a variable to a field (`gr.u_old_token`), or a call or an index that closes
 * (`getToken()`, `parts[1]`); `Zq7.Secret` and `ab(cd` are literals. In a log line (data) only
 * a member of one of ServiceNow's script objects is code (`current.u_x`); any other value is data.
 */
function isCode(text: string, at: number, end: number, mode: ValueMode): boolean {
  const path = MEMBER_PATH.exec(text.slice(at, Math.min(end, at + SCAN_MAX)))?.[0];
  if (!path) return false;
  const parts = path.split(".");
  const root = parts[0] as string;
  if (mode === "data") return parts.length > 1 && LOG_CODE_ROOTS.has(root);
  const after = at + path.length;
  if (text[after] === "(" || text[after] === "[") return closingBracket(text, after, end) !== undefined || SCRIPT_ROOTS.has(root);
  return parts.length > 1 && (SCRIPT_ROOTS.has(root) || (VARIABLE.test(root) && FIELD_NAME.test(parts[parts.length - 1] as string)));
}

/**
 * The rest of a value from `at`, within SCAN_MAX characters: a chain of operands (a quoted
 * literal, a number, or a path with its calls, indexes and members) joined by `+`, `||`, `??`,
 * `?` and `:`, the arguments of its calls split by `,`. Its quoted literals are masked
 * (`current.u_x + "…"`, `gs.getProperty('x.y') || "…"`, the default of
 * `gs.getProperty('x.y', "…")`) except the first operand of a call or an index, which names a
 * property or a field (`gs.getProperty('x_acme.token.name')`, `map['key']`). After a comparison
 * (`compared`) the value binds tighter than `?`, `||` and `??`: outside brackets they end it, so
 * the branches in `a == "…" ? "x" : "y"` stay; after an assignment they are part of the value.
 * `code`: the chain starts with an operand, a value that is code; else with the join after a
 * literal. Returns where the tokenizer goes on: where the chain ends, or at the last name in it
 * when the chain ends right after one, so that a comparison there
 * (`foo(current.u_token == "…")`) is still read.
 */
function maskValueChain(text: string, at: number, end: number, code: boolean, compared: boolean, count: Count, replace: Replace): number {
  const stop = Math.min(end, at + SCAN_MAX);
  /** Per open call, index or group: the bracket that closes it, and true until its first operand is read (a name, which stays). */
  const closers: string[] = [];
  const first: boolean[] = [];
  const open = (closer: string, firstArgument: boolean): void => {
    closers.push(closer);
    first.push(firstArgument);
  };
  /** Closes the innermost bracket with `c`; false when `c` does not close it, which ends the chain. */
  const close = (c: string): boolean => {
    if (closers[closers.length - 1] !== c) return false;
    closers.pop();
    first.pop();
    return true;
  };
  let operand = code;
  let ternary = 0;
  let name: number | undefined;
  let p = at;
  for (;;) {
    p = skipSpace(text, p, stop);
    if (p >= stop) return name ?? p;
    const c = text[p] as string;
    if (operand) {
      const delimiter = delimiterAt(text, p);
      const path = delimiter ? undefined : MEMBER_PATH.exec(text.slice(p, stop))?.[0];
      const number = delimiter || path ? undefined : /^\d+(?:\.\d+)?/.exec(text.slice(p, Math.min(stop, p + 32)))?.[0];
      name = undefined;
      // The first operand of a call or an index names a property or a field; any later one is a value.
      const named = first[first.length - 1] === true && c !== ")" && c !== "]";
      if (named) first[first.length - 1] = false;
      if (delimiter) {
        const literal = literalAt(text, p, stop, delimiter);
        if (!literal) return p;
        const value = text.slice(literal.start, literal.end);
        if (!named && !keptValue(value) && !NOT_SECRET.has(value)) {
          count.n++;
          replace(literal.start, literal.end, MARKER);
        }
        p = literal.end + delimiter.length;
      } else if (path) {
        name = p;
        p += path.length;
      } else if (number) p += number.length;
      else if (c === "(") {
        // A group: its first operand is its parent's.
        open(")", named);
        p++;
        continue;
      } else if (c === "!") {
        p++;
        continue;
      } else if ((c === ")" || c === "]") && close(c)) {
        // An empty call: `getToken()`.
        p++;
      } else return p;
      operand = false;
      continue;
    }
    // After an operand: a call, an index, a member, a closing bracket or a join.
    if (c === "(" || c === "[") {
      open(c === "(" ? ")" : "]", true);
      p++;
      operand = true;
      name = undefined;
      continue;
    }
    if (c === ")" || c === "]") {
      if (!close(c)) return name ?? p;
      p++;
      name = undefined;
      continue;
    }
    const member = c === "." ? 1 : c === "?" && text[p + 1] === "." ? 2 : 0;
    let join = member;
    if (!member) {
      const looser = text.startsWith("||", p) || text.startsWith("??", p) || c === "?" || (c === ":" && ternary > 0);
      if (looser && compared && closers.length === 0) return name ?? p;
      if (text.startsWith("||", p) || text.startsWith("??", p)) join = 2;
      else if (c === "+" && text[p + 1] !== "+" && text[p + 1] !== "=") join = 1;
      else if (c === "?") {
        ternary++;
        join = 1;
      } else if (c === ":" && ternary > 0) {
        ternary--;
        join = 1;
      } else if (c === "," && first.length > 0) join = 1;
    }
    if (!join) return name ?? p;
    p += join;
    operand = true;
    name = undefined;
  }
}

/** The masked value: one marker, or in a query one per `@` / `,` part, so none sits next to an unmasked part. */
function maskedValue(value: string, query: boolean, count: Count): string {
  if (!query) {
    count.n++;
    return MARKER;
  }
  return value
    .split(/([@,])/)
    .map((part) => {
      if (part === "@" || part === "," || keptValue(part)) return part;
      count.n++;
      return MARKER;
    })
    .join("");
}

/** The span of the argument `index` (1-based) of a call whose `(` is at `open`, a quoted literal only; within SCAN_MAX characters. */
function callArgument(text: string, open: number, end: number, index: number): { start: number; end: number } | undefined {
  const stop = Math.min(end, open + SCAN_MAX);
  let p = open + 1;
  for (let arg = 1; p < stop; arg++) {
    p = skipSpace(text, p, stop);
    if (arg === index) return QUOTES.includes(text[p] ?? "") ? quotedAt(text, p, stop) : undefined;
    // Skip one argument: a quoted literal or anything up to the next comma at depth 0.
    let depth = 0;
    for (; p < stop; p++) {
      const c = text[p] as string;
      if (QUOTES.includes(c)) {
        const quoted = quotedAt(text, p, stop);
        if (!quoted) return undefined;
        p = quoted.end;
      } else if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") {
        if (depth === 0) return undefined;
        depth--;
      } else if (c === "," && depth === 0) break;
    }
    p++;
  }
  return undefined;
}

/**
 * The name at [i, j) as a secret-named operand, and where its operator may start: the name itself
 * (`password`, `"api_key"`, `\"client_secret\"`) or its value read by a method
 * (`current.u_token.toString()`), then its suffixes (OPERAND_SUFFIX: `.trim()`, `+ ''`, the `)` of
 * `String(current.u_api_key)`). `comma`: a quoted name without suffixes, whose operator may be `,`
 * (`setRequestHeader("X-API-Key", "…")`). Undefined when the name is no secret.
 */
function operand(text: string, start: number, i: number, j: number, end: number): { k: number; comma?: "call" | "pair" } | undefined {
  const name = text.slice(i, j);
  let k = j;
  /** Where the quoted name's opening delimiter starts; -1 for a name without one. */
  let opened = -1;
  if (isSecretName(name)) {
    const delimiter = nameDelimiter(text, i, j);
    if (delimiter) {
      k += delimiter.length;
      opened = i - delimiter.length;
    }
  } else {
    const method = VALUE_METHOD.exec(name);
    const call = method && isSecretName(name.slice(0, method.index)) ? EMPTY_CALL.exec(text.slice(j, Math.min(end, j + 16))) : null;
    if (!call) return undefined;
    k += call[0].length;
  }
  const named = k;
  for (let n = 0; n < SUFFIX_MAX; n++) {
    const suffix = OPERAND_SUFFIX.exec(text.slice(k, Math.min(end, k + 48)));
    if (!suffix) break;
    k += suffix[0].length;
  }
  if (opened < 0 || k !== named) return { k };
  // `,` is an operator only after a quoted name that opens a call's arguments or a pair, never after a name in a list of names.
  let before = opened - 1;
  while (before >= start && opened - before <= SPACE_MAX && isSpace(text[before])) before--;
  const bracket = before >= start ? text[before] : undefined;
  return bracket === "(" ? { k, comma: "call" } : bracket === "[" ? { k, comma: "pair" } : { k };
}

/** Where a quoted literal starts after `after`: right there, or after white space when `spaced`; undefined otherwise. */
function quotedAfter(text: string, after: number, end: number, spaced: boolean): number | undefined {
  const next = spaced ? skipSpace(text, after, end) : after;
  return next < end && delimiterAt(text, next) !== undefined ? next : undefined;
}

/**
 * Where the quoted value starts that the released masking (B-216's `secret-pair`, before B-250)
 * left visible: it masked the second `=` of `==` and `===` as the value, so its marker sits on the
 * operator and the compared literal follows (`a =[REDACTED:secret] "x"`, `a=[REDACTED:secret]"x"`).
 * Undefined when no marker starts at `at` or no quoted literal follows it (right after it, or
 * after white space when `spaced`: white space came between the name and the operator). An
 * unquoted word after such a marker is code, an identifier, and stays.
 */
function releasedLeftover(text: string, at: number, end: number, spaced: boolean): number | undefined {
  const marker = MARKER_AT.exec(text.slice(at, Math.min(end, at + 32)))?.[0];
  return marker ? quotedAfter(text, at + marker.length, end, spaced) : undefined;
}

/**
 * The tokenizer over `text` between `start` and `end`: after a secret-named operand (see operand)
 * that is not a type check, any white space, an operator (`=`, `==`, `===`, `!=`, `!==`, `<>`,
 * `:=`, `:`; `,` after a quoted name that opens a call's arguments or a pair, as in
 * `setRequestHeader("X-API-Key", "…")`), white space and a delimiter, the literal is masked, and so
 * are the literals joined to it, also after a kept one (maskValueChain); in a condition also the
 * quoted value the released masking left after its marker on `==` (releasedLeftover). An
 * unquoted value that is code (isCode) stays, as do `[object …]` and, in free text, a count of at
 * most three digits after a bare `pass`. In a query term an unquoted value runs to the end of the
 * term.
 */
function maskPairs(text: string, start: number, end: number, mode: ValueMode, count: Count): string {
  let out = "";
  let copied = start;
  const replace: Replace = (from, to, value) => {
    out += text.slice(copied, from) + value;
    copied = to;
  };
  const query = mode === "query";
  let i = start;
  while (i < end) {
    if (!identChar(text.charCodeAt(i))) {
      i++;
      continue;
    }
    let j = i;
    while (j < end && identChar(text.charCodeAt(j))) j++;
    const name = text.slice(i, j);
    const call = CREDENTIAL_CALLS.get(name.slice(name.lastIndexOf(".") + 1).toLowerCase());
    if (call !== undefined) {
      const open = skipSpace(text, j, end);
      if (text[open] === "(") {
        const arg = callArgument(text, open, end, call);
        if (arg && arg.end > arg.start && !keptValue(text.slice(arg.start, arg.end))) {
          count.n++;
          replace(arg.start, arg.end, MARKER);
          i = arg.end;
          continue;
        }
      }
      i = j;
      continue;
    }
    const found = operand(text, start, i, j, end);
    if (!found || TYPEOF_BEFORE.test(text.slice(Math.max(start, i - 16), i))) {
      i = j;
      continue;
    }
    const opStart = skipSpace(text, found.k, end);
    const operator = OPERATORS.find((op) => text.startsWith(op, opStart)) ?? (found.comma && text[opStart] === "," ? "," : undefined);
    if (operator === undefined) {
      i = j;
      continue;
    }
    let k = skipSpace(text, opStart + operator.length, end);
    let compared = COMPARISONS.has(operator);
    // In a condition, a value glued to `=` may be the marker the released masking put on `==` (a build from before B-250):
    // the quoted value it left after it is a compared value.
    const spaced = opStart > found.k;
    const glued = mode === "code" && (operator === "=" || operator === ":") && k === opStart + 1;
    const leftover = glued ? releasedLeftover(text, k, end, spaced) : undefined;
    if (leftover !== undefined) {
      k = leftover;
      compared = true;
    }
    if (!query && !delimiterAt(text, k)) {
      const object = OBJECT_TEXT.exec(text.slice(k, Math.min(end, k + 64)))?.[0];
      if (object) {
        i = Math.max(k + object.length, j);
        continue;
      }
      // Code is found before the value is read, so a value that is code is never scanned whole.
      if (isCode(text, k, end, mode)) {
        i = Math.max(maskValueChain(text, k, end, true, compared, count, replace), j);
        continue;
      }
    }
    let value = valueAt(text, k, end, mode);
    // addQuery("u_token", "=", "…"): the operator literal is not the value.
    if (operator === "," && value?.quoted && OPERATOR_LITERALS.has(text.slice(value.start, value.end).trim().toUpperCase())) {
      const next = skipSpace(text, value.next, end);
      value = text[next] === "," ? valueAt(text, skipSpace(text, next + 1, end), end, mode) : undefined;
    }
    if (!value) {
      i = Math.max(j, k);
      continue;
    }
    // In brackets a name and its value are a pair (`["X-API-Key", "…"]`); a third item makes a list of names.
    if (operator === "," && found.comma === "pair" && text[skipSpace(text, value.next, end)] !== "]") {
      i = j;
      continue;
    }
    const literal = text.slice(value.start, value.end);
    const kept =
      value.end <= value.start ||
      keptValue(literal) ||
      NOT_SECRET.has(literal) ||
      (!value.quoted && !query && BARE_PASS.test(name) && PASS_COUNT.test(literal));
    if (!kept) {
      replace(value.start, value.end, maskedValue(literal, query, count));
      // Masked, an unquoted value glued to `=` reads as such a marker: a quoted literal in the place of the released
      // leftover is masked now as a compared value, so that masking again changes nothing.
      const next = glued && leftover === undefined && !value.quoted ? quotedAfter(text, value.end, end, spaced) : undefined;
      const again = next === undefined ? undefined : valueAt(text, next, end, mode);
      if (again) {
        compared = true;
        value = again;
        const content = text.slice(again.start, again.end);
        if (again.end > again.start && !keptValue(content) && !NOT_SECRET.has(content)) replace(again.start, again.end, maskedValue(content, query, count));
      }
    }
    // The rest of the value is read also after a kept part: `password = '' + "…"`, `token = null || "…"`.
    i = Math.max(query ? value.next : maskValueChain(text, value.next, end, false, compared, count, replace), j);
  }
  return copied === start ? text.slice(start, end) : out + text.slice(copied, end);
}

/** The index of the next term separator `^` at or after `from` (`^^` is an escaped caret); `text.length` when none. */
function termEnd(text: string, from: number): number {
  for (let i = from; i < text.length; i++) {
    if (text.charCodeAt(i) !== 94) continue;
    if (text.charCodeAt(i + 1) === 94) {
      i++;
      continue;
    }
    return i;
  }
  return text.length;
}

/**
 * One encoded-query term: `[OR|NQ]field<operator>value`; a secret-named field gets its value
 * masked, part by part, unless the operator compares it with another field (`SAMEAS`, `GT_FIELD`, …).
 */
function maskTerm(text: string, start: number, end: number, count: Count): string {
  const term = text.slice(start, end);
  const field = /^(?:OR|NQ)?([a-z0-9_.]+)/.exec(term);
  if (field?.[1] && isSecretName(field[1])) {
    const at = field[0].length;
    const operator = QUERY_OPERATORS.find((op) => term.startsWith(op, at));
    if (operator !== undefined && !FIELD_VALUE_OPERATORS.has(operator)) {
      const value = term.slice(at + operator.length);
      if (keptValue(value)) return term;
      return `${term.slice(0, at + operator.length)}${maskedValue(value, true, count)}`;
    }
  }
  return maskPairs(text, start, end, "query", count);
}

function maskEncodedQuery(text: string, count: Count): string {
  let out = "";
  let start = 0;
  for (;;) {
    const end = termEnd(text, start);
    out += maskTerm(text, start, end, count);
    if (end >= text.length) return out;
    out += "^";
    start = end + 1;
  }
}

/**
 * Free text with its secrets masked: a whole-value credential, the URLs in it, the literals
 * after secret-named identifiers (unless `pairs` is false: result strings keep them, B-216) and
 * credentials and vendor tokens anywhere.
 */
function maskFreeText(text: string, mode: "text" | "query", options: UrlOptions, count: Count, pairs: "code" | "data" | false): string {
  if (text === "") return text;
  if (wholeCredential(text)) {
    count.n++;
    return MARKER;
  }
  let value = maskUrlsIn(text, options, count);
  if (pairs) value = mode === "query" && !/^\s*javascript:/i.test(value) ? maskEncodedQuery(value, count) : maskPairs(value, 0, value.length, pairs, count);
  return maskTokens(value, count);
}

/**
 * A condition, qualifier, join clause or other free text of the knowledge, its secrets masked
 * (B-250). "query": an encoded query, whose masked values end at their term's `^`.
 */
export function maskText(text: string, mode: "text" | "query" = "text"): string {
  return maskFreeText(text, mode, { drop: true }, { n: 0 }, "code");
}

/** A stored value of the knowledge masked by its column's rule. */
export function maskColumn(rule: MaskRule, value: string): string {
  return rule === "url" ? maskUrl(value) : maskText(value, rule);
}

/** A log line of a run with its secrets masked, and how many were (B-216, B-250). */
export function maskLogLine(line: string): { value: string; count: number } {
  const count = { n: 0 };
  const value = maskFreeText(line, "text", { drop: false }, count, "data");
  return { value, count: count.n };
}

/** A string of a run's result with its secrets masked, and how many were; `name=value` pairs stay (B-216: logs only). */
export function maskResultString(text: string): { value: string; count: number } {
  const count = { n: 0 };
  const value = maskFreeText(text, "text", { drop: false }, count, false);
  return { value, count: count.n };
}
