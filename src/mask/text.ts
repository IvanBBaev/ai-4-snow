// Masking of secret-like values in text (B-250, B-240; OD-21 P9, OD-36). Pure: no I/O.
//
// The instance knowledge masks every stored column with these rules, by the kind it declares,
// before anything is stored (src/knowledge/extract.ts), and again whenever it shows one
// (pages, `kb field`, `kb table --all`, `kb grep`), so a build made by an older version is shown
// masked too. Run output (src/redact.ts) uses the tokenizer and the token shapes on its log
// lines and result strings.
//
// - URLs (maskUrl): scheme, host, port and path stay; the user info, every query value (the
//   names stay) and the fragment are dropped; path segments of webhook and token shapes, the
//   segment after a secret-named one whatever it holds, a `%2F` in it, a sys_id or a GUID too
//   (`/token/x`; an action word such as `/token/refresh` stays), the rest of a segment after a
//   secret-named or hook segment written behind a `%2F` inside it (`/abc%2Ftoken%2Fx`; the whole
//   segment when it also holds a `name=value` or matrix value), `name=value` segments, e-mail
//   addresses and high-entropy segments are masked, also among a webhook host's first segments,
//   which go through these rules as any other segment does;
//   a 32-hex segment is a sys_id, and stays, on the instance's own host (MaskContext.host), in a
//   URL with no host, after a table (`/api/now/table/<t>/`) and in a form's URL (`<t>.do?sys_id=`),
//   and is masked anywhere else (B-240); GUIDs and `${…}` placeholders stay, a placeholder also as
//   the scheme (`${protocol}://…`) or the base (`${base_url}/…`) of a URL inside text (FIX-002).
// - Text (maskText): the literal compared with or assigned to a secret-named identifier is
//   masked by a tokenizer (`token == "x"`, `u_api_key!=x`, `"client_secret": "x"`,
//   `setBasicAuth("u", "p")`, also across line breaks and inside an escaped JSON string), and
//   so are the literals joined to it (`+ "x"`; after an assignment also `|| "x"`, `? "x" : "y"`),
//   vendor tokens, credentials and the URLs in the text. Whatever the operator (also `>=`, `<`,
//   SQL's `LIKE` and `IN` with every element of its list, `addQuery(…, 'CONTAINS', "x")`; a word
//   in capitals is an operator only in a query builder's call, and the literals in the arguments
//   after a call's value are masked too, also joined ones), with the literal first
//   (`"x" == current.u_token`) or behind a getter (`gs.getProperty('x.api_key', '') == "x"`), and
//   in an encoded-query term inside text (`u_tokenLIKEx`, `u_tokenINx, y`), whose value in a
//   string literal (found by one forward read of the quotes, which in a condition skips comments
//   and regular expressions and reads a term after `^` in a comment as one in a literal; a quote
//   glued to a term opens one where none is open, and inside a literal of the other kind leaves
//   the read as it is) runs to the term's `^` or the literal's end and on into a literal joined
//   by `+` or glued to it (a "closing" quote that a word follows opens one; a value that holds a
//   quote of the other kind is read on from that quote, so a comparison it ran over where the
//   quotes pair wrongly is masked too), and outside one over a `,` (with a word operator also
//   over the spaces after it; with a sign only over one that no white space follows); a quote at
//   a value's start that would end it empty opens it instead (`^u_token='x'`, also in a comment),
//   one of another kind opens a literal of its own, `==` glued to a field compares (also across a
//   line break), a quoted value outside a literal is masked as its literals (`u_tokenLIKE'x'`,
//   `u_tokenIN'x', 'y'`), and a value that took the secret-named name glued to it
//   (`u_tokenLIKEx<name> == "y"`, also in a string's term value), a quoted name read as a value
//   and a URL's marker that took such a name in the URL's last part, with any operator after it
//   and maybe the start of its value (URLs are masked first; in an encoded query too), are read
//   on as that name, so the value its operator takes, or the rest of a value the URL started (a
//   literal glued to the marker; in an encoded query the rest of the term), is masked too (a quote
//   after a marker that ends the string the marker stands in opens no literal, also for the value
//   the released masking left: `'https://h/x?token=[REDACTED:secret]'; …` ends there; after a
//   secret name and its operator, also a term's at a string's end, `'client_secret=' += …`, the
//   value is then what the string is joined to: the literals after `+`, `+=`, `.concat(` or `,`,
//   `'https://h/x?token=' + '…'`, `gs.info('API token: ', '…')`, but an object's key that is a
//   quoted secret name, `{"label": "Password:", "password": "…"}`, is read as a name, where what
//   follows reads as code that joins or ends a statement or a call that more code follows, never a
//   value of prose after a stray quote, `token = "+aB3/x="`; in a comment only a string the
//   comment's own quotes open ends so, and in a log line, for a URL's marker, only the quote before
//   the URL); a value that took a call's start (`'r.setBasicAuth('`) is read on at the call; after
//   any other marker, outside an encoded query, a compared value is, and a quoted one or a marker
//   assigned to it, and a compared operand that is code is read on from its start (FIX-002). In an
//   encoded query a value runs to its term's end, also after a marker. A condition is code: a value
//   that is code (`previous.u_token`, `gs.getProperty(…)`) stays; so is a script (maskScript: the
//   journal keeps one so). In a log line (maskLogLine) a value is data, whatever its shape, and a
//   `,` or `;` that more of it follows starts it (`apiKey=,…`), unless a field of its own follows
//   (`token=,user=a`). The quoted value that the released masking left after its marker on `==`
//   (`u_token=[REDACTED:secret]"…"`) is masked there too, in what the other readings leave (FIX-181).
//   In an encoded query ("query" mode) a masked value ends at its term's `^`, and each of its
//   `@` or `,` parts is masked on its own, so `u_token=x^state=1` keeps `^state=1`.
// - Formats (B-240): a credential known by its own shape (masking.json tokens) goes wherever it
//   stands, and so do the password of a connection string (connection.ts) and the credential
//   argument of the platform's calls. The formats and connection strings are read last, over what
//   the other rules masked: some run on to the end of a header or to a `;`, and read first they
//   took the name of the next value with them, which then showed. In an encoded query one ends at
//   the next term. Only a scheme with its credential (`Bearer …`) goes before the pairs, where no name
//   is glued to it (maskSchemes), and a pair's unquoted value goes on over the credential after a
//   scheme (schemeValueEnd) and over all the cookies of a `"Cookie":`.
// - Results (maskResultString): a result's string is data, not a condition: the formats, the sinks
//   and the URLs in it, but no `name=value` pair (B-245).
// - Plain values (maskPlain): a stored name, label, id, flag, number or date: the formats only.
// Code that is stored or shown as code is src/mask/code.ts.
// A mask reads MARKER and never sits next to an unmasked part of the value it replaced. Every
// function never throws on malformed input, and each masks again until a pass changes nothing
// (stable): text whose structure a first pass breaks masks further on a second, so what the
// knowledge stores and run output shows masks to itself (FIX-002). Text that names a secret and whose
// structure these rules cannot hold (pieces glued with no separator, code that does not parse) is then
// read by the shape of its runs (src/mask/broken.ts, FIX-118). The patterns and the masking
// version are in masking.json. This is an accident guard, not a boundary: a script or an admin
// can encode a value past it.

import { brokenScript, fieldName, MAX_PARSED, maskCode, maskLoose, maskRandom, namesSecret, parsesAsCode, setWideNames } from "./broken.js";
import { maskConnections, setUnclosedBraceRead } from "./connection.js";
import { MARKER } from "./marker.js";
import { isSecretFieldName, secretTextPatterns, secretValueKind } from "./names.js";
import { ENCODED_QUERY_OPERATORS, FIELD_VALUE_OPERATORS } from "./query-operators.js";
import maskingData from "./masking.json" with { type: "json" };

/** One masking version; `relaxes`: it shows what an earlier version hid, so masking again does not bring older text up to date (OD-36). */
export interface MaskingVersion {
  version: number;
  relaxes: boolean;
  what: string;
}

interface MaskingData {
  versions: MaskingVersion[];
  secretName: { pattern: string; flags: string };
  credentialCalls: Array<{ name: string; argument: number }>;
  namedCalls: string[];
  sameArgument: string[];
  cookies: string;
  credentialKeys: { pattern: string; flags: string };
  tokens: Array<{ id: string; pattern: string; flags: string; keep?: boolean }>;
  url: {
    webhookHosts: Array<{ id: string; host: string; keep: number }>;
    hookSegments: string[];
    secretSegments: string[];
    actionSegments: string[];
    highEntropy: { minLength: number; maxMeanWordLength: number; minDigitRuns: number; minDigits: number };
  };
}

const DATA = maskingData as MaskingData;

/** Every masking version, oldest first (B-240). */
export const MASK_VERSIONS: readonly MaskingVersion[] = DATA.versions;

/** The masking version: builds, pages and dataset specs record it (B-250). */
export const MASK_VERSION: number = Math.max(...DATA.versions.map((entry) => entry.version));

/** What a caller knows of the text it has masked. */
export interface MaskContext {
  /** The instance's own host: a 32-hex segment of a URL there is a sys_id (maskPath). Without it only a URL of a table keeps one. */
  host?: string;
}

interface Count {
  n: number;
  /** The merge's third reading (mergeReadings): in a value's chain, a call's first argument that is an encoded query is masked as one. */
  queries?: boolean;
  /**
   * FIX-145's reading, merged with version 10's (additive): every compound assignment is an operator after a secret-named
   * name, and a value's chain reads on past `typeof`, past `new` before a call that gives its argument back, and over a
   * ternary's condition that holds no secret-named operand to its branches, whose literals it masks (maskValueChain).
   */
  compound?: boolean;
}

const MARKER_ONLY = /^\[REDACTED:[a-z]+\]$/;
const isMarker = (value: string): boolean => MARKER_ONLY.test(value);
/** Markers and the separators between a value's parts only (`[REDACTED:secret],[REDACTED:secret]`): nothing left to mask. */
const MARKERS_ONLY = /^[\s,@]*\[REDACTED:[a-z]+\](?:[\s,@]*\[REDACTED:[a-z]+\])*[\s,@]*$/;
const PLACEHOLDERS_ONLY = /^(?:\$\{[^{}]*\})+$/;
const isPlaceholder = (value: string): boolean => PLACEHOLDERS_ONLY.test(value);
const isQuote = (c: string | undefined): boolean => c === '"' || c === "'" || c === "`";
/** `value` without the quotes around it, trimmed by index: a regular expression would be quadratic on a run of quotes inside it. */
function unquoted(value: string): string {
  let from = 0;
  let to = value.length;
  while (from < to && isQuote(value[from])) from++;
  while (to > from && isQuote(value[to - 1])) to--;
  return value.slice(from, to);
}
/** Kept as they are: empty, already masked (also in quotes, as text masking leaves a quoted value, or part by part), or `${…}` placeholders only. */
const keptValue = (value: string): boolean => value === "" || isMarker(value) || isMarker(unquoted(value)) || isPlaceholder(value) || MARKERS_ONLY.test(value);

const SECRET_NAME = new RegExp(DATA.secretName.pattern, DATA.secretName.flags.replace("g", ""));
/**
 * True when `name` ends in a word that names a secret (`current.u_api_key`, `X-API-Key`,
 * `x_acme.api.key`, `u_pass`, `AccountKey`): by secretName or by the analyzer's fieldNames.
 */
export function isSecretName(name: string): boolean {
  const tail = name.length > 64 ? name.slice(-64) : name;
  return SECRET_NAME.test(tail) || isSecretFieldName(tail);
}

const CREDENTIAL_KEY = new RegExp(DATA.credentialKeys.pattern, DATA.credentialKeys.flags);
/** True for the name of a header, a cookie or a member that holds a credential though it names no secret (`Authorization`, `Cookie`, `g_ck`; B-240). */
export const isCredentialKey = (name: string): boolean => CREDENTIAL_KEY.test(name);
/** One of those names anywhere in a text (compoundShapes). */
const CREDENTIAL_WORD = new RegExp(DATA.credentialKeys.pattern.replace(/^\^/, "").replace(/\$$/, ""), DATA.credentialKeys.flags);

/** Credentials inside text (PEM, bearer, basic, JWT) and vendor tokens, as global regular expressions; `keep`: the first group, the name before the value, stays. */
const TOKENS: Array<{ id: string; regex: RegExp; keep: boolean }> = [
  ...secretTextPatterns("result").map((t) => ({ ...t, keep: false })),
  ...DATA.tokens.map((t) => ({
    id: t.id,
    regex: new RegExp(
      t.pattern.replace("<cookies>", () => DATA.cookies),
      t.flags.includes("g") ? t.flags : `${t.flags}g`,
    ),
    keep: t.keep === true,
  })),
];
/** A scheme with its credential (`Bearer …`, `Basic …`). */
const SCHEMES = TOKENS.filter((t) => t.id === "bearer" || t.id === "basic");
/** Those that are a credential whole, wherever they stand. */
const WHOLE_TOKENS = TOKENS.filter((t) => !t.keep);

/** The next term of an encoded query, where a credential in a term's value ends (`JSESSIONID=…^active=true`). */
const NEXT_TERM = /(?!^)\^(?:(?:OR|NQ|EQ)?[a-z][\w.]{0,80}(?:[!<>=]|[A-Z]{2})|EQ|NQ)/;

/** `query`: the text is an encoded query, where a credential ends at the next term; in any other text a `^` is part of it. */
function maskTokens(text: string, count: Count, query = false): string {
  let value = text;
  for (const { regex, keep } of TOKENS) {
    regex.lastIndex = 0;
    value = value.replace(regex, (whole: string, name: unknown) => {
      count.n++;
      const before = keep ? String(name) : "";
      const credential = whole.slice(before.length);
      const term = query ? credential.search(NEXT_TERM) : -1;
      return `${before}${MARKER}${term < 0 ? "" : credential.slice(term)}`;
    });
  }
  return value;
}

function hasToken(text: string): boolean {
  return WHOLE_TOKENS.some(({ regex }) => {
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
/** Words that follow a secret-named segment as an action, not as its value (`/token/refresh`, `/password/reset`). */
const ACTION_SEGMENTS = new Set(DATA.url.actionSegments);
const HIGH_ENTROPY = DATA.url.highEntropy;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SYS_ID = /^[0-9a-f]{32}$/;
const EMAIL = /^[^@\s/]+@[^@\s/]+\.[A-Za-z]{2,}$/;
const WORDS = /[A-Z]+(?=[A-Z][a-z])|[A-Z]?[a-z]+|[A-Z]+|[0-9]+/g;
/** Parameter names that carry credentials besides the secret names (`?key=`, `&sig=`); used where query values are kept (run output). */
const SECRET_URL_PARAM = /^(key|sig|signature|auth|authorization|credentials?|code|awsaccesskeyid|x-(amz|goog)-(signature|credential))$/i;
/** A sys_id, or a key of the same shape. */
const HEX_32 = /^[0-9a-f]{32}(?![\w-])/i;
/** The 32-hex parts of a path's segment: whole, behind `%2F`, or before an extension, an action or a sentence's end (`<hex>.json`, `<hex>:run`). */
const HEX_32_PARTS = /(?<=^|%2f)[0-9a-f]{32}(?![\w-])/gi;
/** The path before a record's sys_id in the platform's REST API: `/api/now/table/<t>/`, with a version (`/api/now/v2/table/<t>/`) too. */
const TABLE_PATH = /\/api\/now\/(?:v[0-9]{1,2}\/)?table\/[a-z0-9_]{1,80}\/$/i;
/** The path of a form or a list, and the parameter that names its record (`/incident.do?sys_id=…`): no secret on any host. */
const FORM_PATH = /(?:^|\/)[a-z0-9_]{1,80}\.do$/i;
const RECORD_PARAM = /^sys_id=[0-9a-f]{32}$/;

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

/**
 * A path segment that names a secret, whose next segment is masked: one of url.secretSegments
 * (`key`, `token`, `sig`, …) or a secret-named identifier (`client_secret`, `x-api-key`,
 * `refresh_token`; secretName or the analyzer's fieldNames).
 */
const secretSegment = (lower: string): boolean => SECRET_SEGMENTS.has(lower) || (lower.length <= 64 && isSecretName(lower));

/** The path segments a webhook host keeps before the credential; undefined for any other host. */
const webhookKeep = (host: string): number | undefined => DATA.url.webhookHosts.find((rule) => rule.host === host)?.keep;

interface UrlOptions {
  /** P9 (knowledge): drop every query value and the fragment, mask e-mail and high-entropy segments. Without it (run output) only secrets go. */
  drop: boolean;
  /** The instance's own host (MaskContext). */
  host?: string;
}

/** A host without its port, in lower case. */
const hostName = (host: string): string => host.replace(/:\d*$/, "").toLowerCase();

/**
 * True where every 32-hex segment of a URL is a sys_id: on the instance's own host, and in a path
 * with no host (`/x_acme_app/<sys_id>`), which is the instance's too. Not behind a `${…}` base, which
 * can be any host.
 */
const ownHost = (host: string, hosted: boolean, options: UrlOptions): boolean =>
  hosted ? options.host !== undefined && host !== "" && host === hostName(options.host) : true;

/** `name=value`: the name stays; the value is dropped (P9) or, without `drop`, masked when the name is secret or, where no sys_id is expected (`sysIds`), when it is 32-hex. */
function maskParam(param: string, options: UrlOptions, count: Count, sysIds = true): string {
  const eq = findOutside(param, "=");
  if (eq < 0) return maskBare(param, options, count);
  const name = param.slice(0, eq);
  const value = param.slice(eq + 1);
  const shownName = maskBare(name, options, count);
  if (keptValue(value)) return `${shownName}=${value}`;
  if (options.drop || isSecretName(name) || SECRET_URL_PARAM.test(name) || (!sysIds && HEX_32.test(value))) {
    count.n++;
    // In a run's output the backslashes that escape the quote after the URL (JSON text in a string) stay.
    return `${shownName}=${MARKER}${options.drop ? "" : (/\\+$/.exec(value)?.[0] ?? "")}`;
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
/** A scheme with its `//`: letters (`https://`) or a `${…}` placeholder (`${protocol}://`, FIX-002). */
const SCHEME = /^(?:(?:[A-Za-z][A-Za-z0-9+.-]*|\$\{[^{}]{0,64}\}):)?\/\//;
/** Characters at most of a `${…}` placeholder that stands for a URL's scheme or base. */
const PLACEHOLDER_MAX = 66;

/** The start of the `${…}` placeholder whose `}` is at `close`, within PLACEHOLDER_MAX characters; -1 when there is none. */
function placeholderOpen(text: string, close: number): number {
  for (let p = close - 1; p > 0 && close - p < PLACEHOLDER_MAX; p--) {
    const c = text[p];
    if (c === "}" || c === "{") return c === "{" && text[p - 1] === "$" ? p - 1 : -1;
  }
  return -1;
}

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
  /** The URL names a host, or may: a `${…}` base can stand for any. */
  let hosted = false;
  const scheme = SCHEME.exec(rest);
  if (scheme) {
    const slash = findOutside(rest, "/", scheme[0].length);
    const authority = maskAuthority(slash < 0 ? rest.slice(scheme[0].length) : rest.slice(scheme[0].length, slash), count);
    head = `${scheme[0]}${authority.text}`;
    host = authority.host;
    hosted = true;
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
      hosted = true;
    } else hosted = first.includes("${");
  }
  const own = ownHost(host, hosted, options);
  const out = [head + maskPath(path, host, options, count, own)];
  if (query !== undefined) out.push(`?${maskQuery(query, options, count, own, FORM_PATH.test(path))}`);
  if (fragment !== undefined) out.push(`#${maskFragment(fragment, options, count, own)}`);
  return out.join("");
}

/** The parameters of a query. The `sys_id` of a form's or a list's path (`form`) stays, with `drop` too; any other 32-hex value only on the instance's own host (`own`) and without it. */
function maskQuery(query: string, options: UrlOptions, count: Count, own: boolean, form = false): string {
  // Split at `&` and `;`, keeping each separator as it was.
  const find = outsideFinder(query);
  let out = "";
  let start = 0;
  for (let at = find("&;"); ; at = find("&;", start)) {
    const end = at < 0 ? query.length : at;
    const param = query.slice(start, end);
    const record = form && RECORD_PARAM.test(param);
    out += record ? param : maskParam(param, options, count, own);
    if (at < 0) return out;
    out += query[at];
    start = at + 1;
  }
}

function maskFragment(fragment: string, options: UrlOptions, count: Count, own: boolean): string {
  if (keptValue(fragment)) return fragment;
  if (options.drop) {
    count.n++;
    return MARKER;
  }
  return findOutside(fragment, "=") >= 0 ? maskQuery(fragment, options, count, own) : fragment;
}

/**
 * The path: webhook hosts and hook segments mask everything after them, a secret-named segment its
 * next one, the rest segment by segment. 32 hex characters that are a segment, or one part of it
 * (HEX_32_PARTS), are a sys_id on the instance's own host (`own`) or after a table (TABLE_PATH),
 * and a key anywhere else (OD-36, B-240).
 */
function maskPath(path: string, host: string, options: UrlOptions, count: Count, own: boolean): string {
  if (path === "") return path;
  const segments = splitOutside(path, "/");
  let keep = webhookKeep(host);
  let hidden = false;
  let previous = "";
  const out: string[] = [];
  /** A run of segments after a webhook prefix or a hook segment becomes one marker. */
  let collapsing = false;
  for (const [at, whole] of segments.entries()) {
    const key = !own && !TABLE_PATH.test(`${segments.slice(Math.max(0, at - 6), at).join("/")}/`);
    const segment = key ? whole.replace(HEX_32_PARTS, MARKER) : whole;
    if (segment !== whole) count.n++;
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
    if (HOOK_SEGMENTS.has(lower)) {
      out.push(segment);
      hidden = true;
      continue;
    }
    // The segment after a secret-named one is its value, whatever it holds (FIX-002); an action word or a placeholder stays.
    if (secretSegment(previous) && !keptValue(segment) && !ACTION_SEGMENTS.has(lower)) {
      count.n++;
      out.push(MARKER);
    } else {
      const encoded = maskEncodedSegment(segment, options, count);
      out.push(encoded?.text ?? maskSegment(segment, options, count));
      // A hook segment behind `%2F` hides the rest of the path, as a plain one does.
      if (encoded?.hook) {
        hidden = true;
        collapsing = true;
      }
    }
    previous = lastPiece(lower);
    // A webhook host's first segments go through these rules as any other segment does; the path after them is hidden.
    if (keep !== undefined && --keep <= 0) hidden = true;
  }
  return out.join("/");
}

/** A slash encoded as `%2F` inside a segment. */
const ENCODED_SLASH = /%2f/i;
/** The last non-empty part of a lower-cased segment after its encoded slashes (`abc%2ftoken` gives `token`): the segment a next one follows. */
function lastPiece(lower: string): string {
  if (lower.includes("${") || !lower.includes("%2f")) return lower;
  const pieces = lower.split("%2f").filter((piece) => piece !== "");
  return pieces[pieces.length - 1] ?? "";
}

/**
 * A segment whose encoded slash hides a secret-named or a hook segment (`token%2F<value>`,
 * `hooks%2F<value>`): the text before that name masked as a segment, the name, and everything after
 * its `%2F` masked as one value (an action word or a placeholder stays). When maskSegment masks a
 * part of the segment too (a `name=value` or matrix value around it, a token), the whole segment is
 * one value, so that nothing it masks shows. Undefined when the segment hides no such name, so that
 * maskSegment masks it whole as before (`sig=a%2Fb` and `x;token=a%2Fb` keep their values whole).
 */
function maskEncodedSegment(segment: string, options: UrlOptions, count: Count): { text: string; hook: boolean } | undefined {
  if (segment.includes("${") || !ENCODED_SLASH.test(segment)) return undefined;
  const pieces = segment.split(/(%2f)/i);
  let at = 0;
  for (let n = 0; n + 2 < pieces.length; n += 2) {
    const original = pieces[n] as string;
    const piece = original.toLowerCase();
    const valueAt = at + original.length + 3;
    const hook = HOOK_SEGMENTS.has(piece);
    if (piece !== "" && (hook || secretSegment(piece))) {
      const value = segment.slice(valueAt);
      if (value === "") return undefined;
      if (maskSegment(segment, options, { n: 0 }) !== segment) {
        count.n++;
        return { text: MARKER, hook };
      }
      const before = at > 3 ? `${maskSegment(segment.slice(0, at - 3), options, count)}${segment.slice(at - 3, at)}` : segment.slice(0, at);
      let shown = value;
      if (!keptValue(value) && (hook || !ACTION_SEGMENTS.has(value.toLowerCase()))) {
        count.n++;
        shown = MARKER;
      }
      return { text: `${before}${segment.slice(at, valueAt)}${shown}`, hook };
    }
    at = valueAt;
  }
  return undefined;
}

/** An endpoint (OD-21 P9): scheme, host, port and path stay, credentials and parameter values go. */
export function maskUrl(url: string, context: MaskContext = {}): string {
  return stable(url, (text, count) => maskUrlCounted(text, { ...context, drop: true }, count)).value;
}

/** Passes at most that a value is masked until masking it again changes nothing (stable). */
const STABLE_PASSES = 3;

/**
 * `value` masked by `mask` again until a pass changes nothing, STABLE_PASSES passes at most, and how
 * many values the passes masked: text whose structure a first pass breaks (a value that takes a
 * backslash before a quote, or the start of a call) masks further on a second, so what the knowledge
 * stores and what run output shows masks to itself (FIX-002). Text that a third pass still changes
 * (broken text, such as `u_token=' 'u_token=' 'u_token=' 'u_token='…`) becomes one marker.
 */
function stable(value: string, mask: (text: string, count: Count) => string, queries = false, compound = false): { value: string; count: number } {
  let current = value;
  let total = 0;
  for (let n = 0; n < STABLE_PASSES; n++) {
    const count: Count = { n: 0, queries, compound };
    const next = mask(current, count);
    if (next === current) return { value: current, count: total };
    total += count.n;
    current = next;
  }
  return { value: MARKER, count: total + 1 };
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
  // A value with white space inside is text that holds URLs, not one URL, and so is one with a call that takes a credential.
  if (/\s/.test(core)) return maskFreeText(url, "text", options, count, "code");
  // With such a call but no white space it may still be one: what the text's rules leave goes through the URL's.
  if (SINK_CALL.test(core)) return url.slice(0, start) + maskOneUrl(maskFreeText(core, "text", options, count, "code"), options, count) + url.slice(end);
  return `${url.slice(0, start)}${maskConnections(maskTokens(maskOneUrl(core, options, count), count), count)}${url.slice(end)}`;
}

/** What a masked URL's marker took of a secret-named name in the URL's last part (tookName). */
interface Took {
  /** The operator after the name, taken too; "" when the URL ends with the name. */
  operator: string;
  /**
   * The URL took the start of the value too (`…/key/<value>u_token=<value>`), or a word operator
   * whose value starts glued to it (`…/key/<value>u_tokenLIKE`): the value goes on only glued to
   * the marker, as a quoted literal right after it or, in an encoded query, to the term's end.
   */
  value: boolean;
  /** The quote right before the URL, which opens the string it stands in (`"https://…"`); undefined when none. */
  open?: string;
}

/** Operators that may stand inside a URL after a name, longest first (`<` and `>` end a URL). */
const URL_OPERATORS = ["===", "!==", "==", "!=", ":=", "=", ":"];

/**
 * What the last part of a URL (after its last `/`) holds of a secret-named name: the last such name
 * with an operator after it (`…/key/<value>password==`, `…/key/<value>u_token=<value>`; a word
 * operator glued to a field in lower case, `u_tokenLIKE`), or the name that ends the URL
 * (`…/key/<value>current.u_token`); undefined when it holds none. One scan; each name is read for
 * 64 characters at most, and base64 padding (`?sig=abc=`) names nothing.
 */
function tookName(url: string): Took | undefined {
  let took: Took | undefined;
  /** Where the identifier run, and the run of field characters in it, that `p` stands in started; -1 when none. */
  let run = -1;
  let field = -1;
  for (let p = url.lastIndexOf("/") + 1; p <= url.length; p++) {
    const code = p < url.length ? url.charCodeAt(p) : -1;
    if (identChar(code)) {
      if (run < 0) run = p;
      if (fieldChar(code)) {
        if (field < 0) field = p;
        continue;
      }
      const operator = field >= 0 && code >= 65 && code <= 90 ? URL_WORD_OPERATORS.find((op) => url.startsWith(op, p)) : undefined;
      if (operator !== undefined && isSecretName(url.slice(Math.max(field, p - 64), p))) took = { operator, value: true };
      field = -1;
      continue;
    }
    if (run >= 0 && isSecretName(url.slice(Math.max(run, p - 64), p))) {
      const operator = p === url.length ? "" : URL_OPERATORS.find((op) => url.startsWith(op, p));
      if (operator !== undefined) took = { operator, value: operator !== "" && p + operator.length < url.length };
    }
    run = -1;
    field = -1;
  }
  return took;
}

/**
 * The URLs inside `text`, each masked: `scheme://…`, also with a `${…}` placeholder as its scheme
 * (`${protocol}://…`) or its base (`${base_url}/…`, FIX-002). A URL ends at white space, a quote,
 * `<`, `>` or `^`, and before a `:` or `(` that ends it there and a credential call's name glued
 * before that `(` (`…/key/<value>r.setBasicAuth(`). A URL with escaped slashes
 * (`https:\/\/…` in a JSON string) is masked unescaped and escaped again. `named` gets where each
 * marker ends that closes a masked URL whose last part holds a secret-named name (tookName), with
 * what the URL took: the value took the name, and the tokenizer reads such a marker as the name,
 * after which an operator the URL took is read already and a value it took goes on (maskPairs).
 */
function maskUrlsIn(text: string, options: UrlOptions, count: Count, named?: Map<number, Took>): string {
  let out = "";
  let copied = 0;
  /** The length of a credential call's name that ends the URL at [from, to) before its `(` (`…/key/<value>r.setBasicAuth(`): it is no part of the URL. */
  const glued = (from: number, to: number): number => {
    if (text[to] !== "(") return 0;
    for (const name of CREDENTIAL_CALLS.keys()) if (to - name.length > from && text.slice(to - name.length, to).toLowerCase() === name) return name.length;
    return 0;
  };
  /** Appends the text before the URL at `start` and the URL masked; records where its marker ends when it took a name. */
  const put = (start: number, url: string, masked: string): void => {
    out += text.slice(copied, start) + masked;
    if (named === undefined || !masked.endsWith(MARKER)) return;
    // A `:` that ended the URL was left after it, to be read as an operator after the marker.
    const took = tookName(url);
    if (took !== undefined) named.set(out.length, isQuote(text[start - 1]) ? { ...took, open: text[start - 1] } : took);
  };
  let from = 0;
  let plain = text.indexOf("://");
  let escaped = text.indexOf(":\\/\\/");
  let based = text.indexOf("}/");
  while (plain >= 0 || escaped >= 0 || based >= 0) {
    if (plain >= 0 && plain < from) plain = text.indexOf("://", from);
    if (escaped >= 0 && escaped < from) escaped = text.indexOf(":\\/\\/", from);
    if (based >= 0 && based < from) based = text.indexOf("}/", from);
    const at = Math.min(...[plain, escaped, based].filter((hit) => hit >= 0));
    if (at === Infinity) break;
    if (at === based) {
      // A placeholder base: the URL starts at its `${`.
      const start = placeholderOpen(text, at);
      if (start < 0 || start < copied) {
        from = at + 2;
        continue;
      }
      let end = at + 2;
      while (end < text.length && !/[\s"'`<>^]/.test(text[end] as string)) end++;
      while (end - 1 > at + 2 && (text[end - 1] === ":" || text[end - 1] === "(")) end--;
      end -= glued(at + 2, end);
      const url = text.slice(start, end);
      put(start, url, maskOneUrl(url, options, count));
      copied = end;
      from = end;
      continue;
    }
    const slashes = at === escaped;
    let start = at;
    while (start > 0 && at - start < 32 && /[A-Za-z0-9+.-]/.test(text[start - 1] as string)) start--;
    while (start < at && !/[A-Za-z]/.test(text[start] as string)) start++;
    // A placeholder as the scheme: `${protocol}://…`.
    if (start === at && text[at - 1] === "}") {
      const open = placeholderOpen(text, at - 1);
      if (open >= 0) start = open;
    }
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
    // A second URL glued by `|` (`https://a/x|https://b/y?key=…`) is a URL of its own (FIX-249).
    if (!slashes) {
      const glue = /\|(?=[A-Za-z][A-Za-z0-9+.-]{0,31}:\/\/)/.exec(text.slice(at + 3, end));
      if (glue !== null) end = at + 3 + glue.index;
    }
    // A `:` or `(` that ends a URL (a name glued to its last segment, `…/key/<value>password: '…'`, a call's start
    // `…/key/<value>g_form.setValue('u_password', '…')`, or prose) is no part of it: the tokenizer reads it after the
    // masked URL, as an operator or a call.
    while (end - 1 > at + 3 && (text[end - 1] === ":" || text[end - 1] === "(")) end--;
    end -= glued(at + 3, end);
    const url = text.slice(start, end);
    put(start, url, slashes ? maskOneUrl(url.replace(/\\\//g, "/"), options, count).replace(/\//g, "\\/") : maskOneUrl(url, options, count));
    copied = end;
    from = end;
  }
  const done = copied === 0 ? text : out + text.slice(copied);
  return done.includes("//") ? maskSchemeRelative(done, count) : done;
}

/** The authority of an address without a scheme (`//user:…@host/…`, a redirect's `Location`): its user info goes as it does with a scheme (FIX-249). */
function maskSchemeRelative(text: string, count: Count): string {
  return text.replace(
    /(?<![:\w/\\.-])\/\/([^\s/"'`<>^?#]{1,300}@[^\s/"'`<>^?#]{0,300})/g,
    (whole, authority: string) => `//${maskAuthority(authority, count).text}`,
  );
}

// --- text: the tokenizer ----------------------------------------------------------------------

/** Characters of an identifier run (`current.u_api_key`, `X-API-Key`, `$token`, `--password`). */
const identChar = (code: number): boolean =>
  (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 46 || code === 36 || code === 45;
/** Comparison and assignment operators after a secret-named identifier, longest first. */
const OPERATORS = ["===", "!==", "==", "!=", "<>", ">=", "<=", ":=", "=", ":", ">", "<"];
/** Those and every compound assignment (`token += '…'`), longest first: FIX-145's reading (Count.compound). */
const COMPOUND_OPERATORS = [
  ">>>=",
  "===",
  "!==",
  "**=",
  "<<=",
  ">>=",
  "&&=",
  "||=",
  "??=",
  "==",
  "!=",
  "<>",
  ">=",
  "<=",
  ":=",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&=",
  "|=",
  "^=",
  "=",
  ":",
  ">",
  "<",
];
/** Where a compound assignment stands: only there can FIX-145's operators read otherwise than version 10's (compoundShapes). */
const COMPOUND_ASSIGNMENT = /(?:>>>|\*\*|<<|>>|&&|\|\||\?\?|[-+*/%&|^])=/;
/** An unquoted value in code (a condition of the knowledge) ends at one of these. */
const CODE_VALUE_END = /[\s"'`,;&)\]}<>|^]/;
/** An unquoted value in a log line is data: it ends only at white space, a quote, `,`, `;` or `&` (as B-216's pattern did). */
const DATA_VALUE_END = /[\s"'`,;&]/;
/** Unquoted words that are never a secret. */
const NOT_SECRET = new Set(["null", "undefined", "true", "false", "NaN", "new", "typeof", "function"]);
/**
 * Of those, the keywords before an operand that a value's chain reads on to in FIX-145's reading: `typeof x`, and `new`
 * before a call that gives its argument back (`new String('…')`); before any other call (`new GlideRecord('…')`) the chain
 * stops there, as before.
 */
function beforeOperand(text: string, at: number, end: number, word: string): boolean {
  if (word === "typeof") return true;
  if (word !== "new") return false;
  const callee = MEMBER_PATH.exec(text.slice(skipSpace(text, at, end), Math.min(end, at + SCAN_MAX)))?.[0];
  return callee !== undefined && takesValue(callee.slice(callee.lastIndexOf(".") + 1));
}
/** Comparisons in a value's chain: the operand after one is compared, not the value (`typeof x === 'undefined' ? '…' : y`), longest first. */
const CHAIN_COMPARISONS = ["===", "!==", "==", "!=", ">=", "<=", ">", "<"];

/**
 * True where one operand that names no secret, a literal, a name or a number, stands at `at` and a ternary's `?` after
 * it: only then does a value's chain read on over the comparison before it to the branches (FIX-145).
 */
function beforeTernary(text: string, at: number, end: number): boolean {
  let p = skipSpace(text, at, end);
  const delimiter = delimiterAt(text, p);
  if (delimiter !== undefined) {
    const literal = literalAt(text, p, end, delimiter);
    if (!literal || namesSecret(text.slice(literal.start, literal.end))) return false;
    p = literal.end + delimiter.length;
  } else {
    const operand = /^(?:[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*|\d+(?:\.\d+)?)/.exec(text.slice(p, Math.min(end, p + SCAN_MAX)))?.[0];
    if (operand === undefined || isSecretName(operand)) return false;
    p += operand.length;
  }
  p = skipSpace(text, p, end);
  return text[p] === "?" && text[p + 1] !== "." && text[p + 1] !== "?";
}

/** A name or a dotted path in a ternary's condition (ternaryAhead). */
const CONDITION_WORD = /[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/y;
/** A number there. */
const CONDITION_NUMBER = /\d[\w.]*/y;
/** An operator there, longest first: one that `=` follows is an assignment (`+=`, `&&=`), which ends the condition. */
const CONDITION_OPERATOR = /===|!==|==|!=|<=|>=|&&|\|\||\?\?|>>>|<<|>>|\*\*|[<>+\-*%&|^~!.]/y;
/** Words that end a ternary's condition: a statement starts (STATEMENT_KEYWORDS and the others). */
const CONDITION_ENDS = new Set([
  "var",
  "let",
  "const",
  "if",
  "for",
  "while",
  "return",
  "function",
  "throw",
  "try",
  "switch",
  "else",
  "case",
  "default",
  "do",
  "class",
  "catch",
  "finally",
  "import",
  "export",
]);

/** True where a `:` that is no marker's stands in (at, end): a ternary's `?` is followed by one (FIX-145). Masking puts markers in only, so text masked again holds one only where the text did. */
function colonAfter(text: string, at: number, end: number): boolean {
  for (let q = at + 1; q < end; q++) if (text[q] === ":" && !text.startsWith("[REDACTED", q - 9)) return true;
  return false;
}

/** The brackets an unquoted value opens and does not close (`(x` of `password = (x != null && …) ? …`). */
function openedBrackets(value: string): number {
  let open = 0;
  for (let i = 0; i < value.length; i++) open = value[i] === "(" ? open + 1 : value[i] === ")" ? Math.max(0, open - 1) : open;
  return open;
}

/**
 * In FIX-145's reading of a value's chain, the ternary whose condition the chain stopped in at `from`: where its `?`
 * stands, at the chain's depth or after the condition closes some of the chain's brackets, and the depth there. The
 * condition is any expression of names, literals, numbers, calls, indexes, members and operators (`x != null && x != ''`,
 * `k in o`, `(a || b) && !c`). Undefined where the condition holds a secret-named operand (`segment` and `group`: the
 * chain read one there before `from`, per depth since the last `,`, `?` or `:` and since its bracket opened), where it
 * ends first (`;`, a `,` or `:` at its depth, an assignment, a statement's word, a bracket the chain did not open), where
 * it cannot be read (a `/`, which may start a regular expression), and at `stop`. `outer`: the brackets that the value
 * opened before the chain (`password = (x != null && …) ? …`, its first operand masked with them), which the condition
 * may close too, and `outerSecret` whether that operand named a secret; the brackets of those still open at the `?`.
 */
function ternaryAhead(
  text: string,
  from: number,
  stop: number,
  closers: readonly string[],
  segment: readonly boolean[],
  group: readonly boolean[],
  outer: number,
  outerSecret: boolean,
): { at: number; depth: number; outer: number } | undefined {
  /** The brackets the condition opens itself. */
  const own: string[] = [];
  let depth = closers.length;
  let secret = segment[depth] === true;
  let whole = group[depth] === true;
  let opened = outer;
  let q = from;
  while (q < stop) {
    const c = text[q] as string;
    if (isSpace(c)) {
      q++;
      continue;
    }
    if (text.startsWith(MARKER, q)) {
      q += MARKER.length;
      continue;
    }
    const delimiter = delimiterAt(text, q);
    if (delimiter !== undefined) {
      const literal = literalAt(text, q, stop, delimiter);
      if (!literal) return undefined;
      if (namesSecret(text.slice(literal.start, literal.end))) secret = whole = true;
      q = literal.end + delimiter.length;
      continue;
    }
    CONDITION_WORD.lastIndex = q;
    const word = CONDITION_WORD.exec(text)?.[0];
    if (word !== undefined) {
      if (CONDITION_ENDS.has(word)) return undefined;
      if (isSecretName(word)) secret = whole = true;
      q += word.length;
      continue;
    }
    if (c >= "0" && c <= "9") {
      CONDITION_NUMBER.lastIndex = q;
      q += (CONDITION_NUMBER.exec(text)?.[0] ?? c).length;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") {
      own.push(c === "(" ? ")" : c === "[" ? "]" : "}");
      q++;
      continue;
    }
    if (c === ")" || c === "]" || c === "}") {
      if (own.length > 0) {
        if (own.pop() !== c) return undefined;
      } else if (depth > 0 && closers[depth - 1] === c) {
        // The condition closes a bracket of the chain's: it goes on in the bracket's parent, with what the bracket held.
        depth--;
        secret = segment[depth] === true || whole;
        whole = group[depth] === true || whole;
      } else if (depth === 0 && c === ")" && opened > 0) {
        // Or one that the value opened before the chain, with its first operand.
        opened--;
        secret = whole = outerSecret || whole;
      } else return undefined;
      q++;
      continue;
    }
    if (c === "?" && text[q + 1] === ".") {
      q += 2;
      continue;
    }
    if (c === "?" && text[q + 1] !== "?") {
      // A ternary inside the condition's own brackets is a part of it.
      if (own.length > 0) {
        q++;
        continue;
      }
      return secret || !colonAfter(text, q, stop) ? undefined : { at: q, depth, outer: opened };
    }
    if ((c === ":" || c === ",") && own.length > 0) {
      q++;
      continue;
    }
    CONDITION_OPERATOR.lastIndex = q;
    const operator = CONDITION_OPERATOR.exec(text)?.[0];
    if (operator === undefined || text[q + operator.length] === "=") return undefined;
    q += operator.length;
  }
  return undefined;
}
/** After a bare `pass` an unquoted number of at most three digits is a count (`Tests pass: 5, fail: 0`); after any other secret name a number is masked (a PIN, an OTP). */
const BARE_PASS = /^pass$/i;
const PASS_COUNT = /^\d{1,3}$/;
/** Comparisons: their value ends before a `?`, `||` or `??` that follows it (`a == "…" ? "x" : "y"`), which binds looser. */
const COMPARISONS = new Set(["===", "!==", "==", "!=", "<>", ">=", "<=", ">", "<"]);
/** The comparisons a literal may make with a secret-named operand on its right (`'…' == current.u_token`), longest first. */
const LEFT_COMPARISONS = ["===", "!==", "==", "!=", "<>", ">=", "<=", ">", "<"];
/** A character that starts a value: after a quote, it shows the quote opens a literal, as no closing quote is glued to one in valid code. */
const VALUE_START = /^[A-Za-z0-9_$]$/;
/** Literals and paths joined by `+` at most before a comparison (`'a' + x + 'b' == current.u_token`). */
const JOIN_MAX = 8;
/**
 * SQL's pattern and list operators after a name and white space (a join clause:
 * `inc_u_token LIKE '…'`, `inc_u_token NOT IN ('…', '…')`); in capitals before any value, in other
 * cases only before a quoted value or a list.
 */
const SQL_OPERATOR = /^(?:NOT[ \t]+)?(?:LIKE|IN)(?![\w$.-])/i;
/** How a script prints an object (`token: [object GlideRecord]`): never a secret. */
const OBJECT_TEXT = /^\[object [A-Za-z][\w$.]*\]/;
const MARKER_AT = /^\[REDACTED:[a-z]+\]/;
/** Encoded-query operators, longest first; the analyzer's list. */
const QUERY_OPERATORS = [...ENCODED_QUERY_OPERATORS].sort((a, b) => b.length - a.length);
/** Encoded-query operators that take no value. */
const NO_VALUE_OPERATORS = new Set(["ISEMPTY", "ISNOTEMPTY", "ANYTHING", "EMPTYSTRING", "VALCHANGES"]);
/** The word operators that take a value of their own and may stand in a URL (no space in them), longest first: `LIKE`, `STARTSWITH`, `IN`, … */
const URL_WORD_OPERATORS = QUERY_OPERATORS.filter((op) => /^[A-Z]+$/.test(op) && !NO_VALUE_OPERATORS.has(op) && !FIELD_VALUE_OPERATORS.has(op));
/** The operators of `addQuery(field, operator, value)`: the encoded query's and GlideRecord's own (`CONTAINS`, `DOES NOT CONTAIN`). */
const OPERATOR_LITERALS = new Set([...ENCODED_QUERY_OPERATORS, "==", "===", "!==", "CONTAINS", "DOES NOT CONTAIN"]);
/** A word in capitals, as an operator literal is written (`'MATCHES'`, `'NOT LIKE'`): an operator only in a query builder's call. */
const CAPITALS = /^[A-Z][A-Z_ ]{0,31}$/;
/** GlideRecord's query builders, whose operator may stand between the field and its value (`addQuery("u_token", "CONTAINS", "…")`). */
const QUERY_BUILDERS = new Set(["addquery", "addorcondition", "addcondition"]);
const CREDENTIAL_CALLS = new Map(DATA.credentialCalls.map((c) => [c.name.toLowerCase(), c.argument]));
/** The start of a call that takes a credential (masking.json credentialCalls and namedCalls), up to its `(`. */
const SINK = `\\b(?:${[...DATA.credentialCalls.map((c) => c.name), ...DATA.namedCalls].join("|")})\\s{0,8}\\(`;
const SINK_CALL = new RegExp(SINK);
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

/** Words after which a literal or a name may stand in code (`return '…'`, `case "…"`, `var x`, `new X`). */
const LEADING_KEYWORDS = new Set([
  "return",
  "typeof",
  "case",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "instanceof",
  "yield",
  "await",
  "var",
  "let",
  "const",
  "else",
  "do",
]);

/** Words that start a statement (`var password = …`). */
const STATEMENT_KEYWORDS = new Set(["var", "let", "const", "if", "for", "while", "return", "function", "throw", "try", "switch"]);

/** Words that are operators between two operands (`'token=' in params`), so they may follow one. */
const BINARY_KEYWORDS = new Set(["in", "instanceof"]);

/** How far codeFollows reads after a string's end. */
const FOLLOW_MAX = 256;

/** What joins a string to the literal right after it: `+`, `+=`, `,`, `.concat(`. */
const JOINS = new Set(["+", "+=", ",", ".concat("]);

/** A `name=` or `name:` field at the start of the text (`user=admin`, `code: 401`), looked for over FIELD_MAX characters. */
const FIELD_START = /^[A-Za-z_][\w.-]*[ \t]*[=:]/;
const FIELD_MAX = 128;

const wordChar = (code: number): boolean =>
  (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36;

/**
 * True when the text from `at`, right after a quote that may end a string, reads as code that joins
 * the string to something or goes on past it, within FOLLOW_MAX characters: `+`, `+=`, `,` or
 * `.concat(` alone before a literal (`"…?api_key=" + "…"`), or names, numbers, literals, operators and
 * brackets, never two operands side by side on one line (the string is the first: `'token=' x()` reads
 * as no code; `in` and `instanceof` are operators), up to the end of a statement or a call that
 * more code follows (`;`, `)` or a line break, white space, then a statement's keyword or a name that
 * `.`, `(`, `[` or `=` follows: `' + key); var password = …`), or, starting with `+`, `,` or `.`, up
 * to the text's end after a literal that `+` joins or an argument (`' + key + '&f=' + '…'`,
 * `', token, "…")`; in a condition also after the end of a statement or a call). A value of prose
 * after a stray quote reads so only where it holds such code (`token = "+aB3/x="` and `";x;"` do
 * not). Comments are skipped in a condition (code), and in a log line once a statement has ended
 * where code follows them within the window (a comment between `… + t);` and `var password = …`);
 * there commented-out code that only comments follow is read as text (`… + t); // x = 1; …`).
 */
function codeFollows(text: string, at: number, end: number, mode: ValueMode): boolean {
  const stop = Math.min(end, at + FOLLOW_MAX);
  /** The last token was a name, a number, a literal or a closing bracket: the string that just closed is one. */
  let operand = true;
  /** The text of the tokens read, while it may still be one of JOINS. */
  let head = "";
  /** After `;`, `)` or an operand that a line break ends: 1; and white space: 2; and a name: 3. */
  let stage = 0;
  /** A literal that `+` joins, or an argument, was read. */
  let joined = false;
  /** Where the comment at `from` ends: past a block comment's close, at a line comment's line end; -1 past the window. */
  const commentEnd = (from: number): number => {
    if (text[from + 1] === "*") {
      const close = text.slice(from + 2, stop).indexOf("*/");
      return close < 0 ? -1 : from + close + 4;
    }
    let q = from + 2;
    while (q < stop && text[q] !== "\n" && text[q] !== "\r") q++;
    return q < stop || stop === end ? q : -1;
  };
  /** In a log line: where the code after the comments skipped last starts. */
  let codeAt = -1;
  /** In a log line: a comment was read on as text, and so is every later one. */
  let readOn = false;
  /** In a log line: a block comment was left open within the window, so a later one is read on as text too. */
  let blockOpen = false;
  let p = at;
  while (p < stop) {
    const c = text[p] as string;
    const code = text.charCodeAt(p);
    if (code === 32 || (code >= 9 && code <= 13) || (code > 127 && isSpace(c))) {
      if ((c === "\n" || c === "\r") && operand) stage = 2;
      else if (stage === 1) stage = 2;
      if (c === "\n" || c === "\r") operand = false;
      p++;
      continue;
    }
    if (mode !== "code" && stage > 0 && !readOn && c === "/" && (text[p + 1] === "/" || (text[p + 1] === "*" && !blockOpen))) {
      // In a log line a comment after a statement's end is skipped where code follows it within the window
      // (`… + t); /* note */ var password = …`); where only comments follow it to the text's end, a yes at the end
      // stands. Otherwise, as where it runs past the window or is left open (a reason writes `*/` as `* /`), the
      // comment is read on as text, as commented-out code (`… + t); // x = 1; var password = …`); after a block
      // comment left open, a later line comment is still looked through.
      const close = commentEnd(p);
      if (close >= 0 && codeAt < close) {
        let q = close;
        let comment = false;
        for (;;) {
          while (q < stop && isSpace(text[q])) q++;
          comment = q < stop && text[q] === "/" && (text[q + 1] === "/" || text[q + 1] === "*");
          const next = comment ? commentEnd(q) : -1;
          if (next < 0) break;
          q = next;
        }
        if (q < stop && !comment) codeAt = q;
        else if (q >= end && joined && "+,.".includes(head[0] ?? "")) return true;
      }
      if (close >= 0 && codeAt >= close) {
        p = close;
        continue;
      }
      if (close < 0 && text[p + 1] === "*") blockOpen = true;
      else readOn = true;
    }
    if (mode === "code" && c === "/" && text[p + 1] === "/") {
      p += 2;
      while (p < stop && text[p] !== "\n" && text[p] !== "\r") p++;
      continue;
    }
    if (mode === "code" && c === "/" && text[p + 1] === "*") {
      const close = text.slice(p + 2, stop).indexOf("*/");
      if (close < 0) return false;
      p += close + 4;
      continue;
    }
    let q = p + 1;
    if (isQuote(c)) {
      if (JOINS.has(head)) return true;
      // A literal of its own, closed on its line (a template literal may span lines).
      const literal = operand ? undefined : quotedAt(text, p, stop);
      if (literal === undefined) return false;
      if (c !== "`") for (let r = literal.start; r < literal.end; r++) if (text[r] === "\n" || text[r] === "\r") return false;
      joined ||= "+,(".includes(text[skipSpaceBack(text, at, p) - 1] ?? " ");
      q = literal.end + 1;
      operand = true;
      stage = 0;
    } else if (wordChar(code)) {
      while (q < stop && wordChar(text.charCodeAt(q))) q++;
      const word = q - p <= 10 ? text.slice(p, q) : "";
      if (stage === 2 && STATEMENT_KEYWORDS.has(word)) return true;
      if (operand && stage !== 2 && !BINARY_KEYWORDS.has(word)) return false;
      operand = !LEADING_KEYWORDS.has(word);
      stage = stage === 2 ? 3 : 0;
    } else if (c === ")" || c === "]") {
      operand = true;
      stage = c === ")" ? 1 : 0;
    } else if (c === "(" || c === ";" || c === ",") {
      if (stage === 3 && c === "(") return true;
      operand = false;
      stage = c === ";" ? 1 : 0;
    } else if (c === "{" && (stage === 1 || stage === 2)) {
      // A block after a statement's end or a condition's `)`: a statement may start in it (`if (…) { var password = …`).
      operand = false;
      stage = 2;
    } else if ("[{}.:?=!&|+-*/%<>~^".includes(c)) {
      if (stage === 3 && (c === "." || c === "[" || c === "=")) return true;
      operand = false;
      stage = 0;
    } else return false;
    if (head.length <= 8) head += text.slice(p, Math.min(q, p + 9));
    p = q;
  }
  return p >= end && ((mode === "code" && stage > 0) || (joined && "+,.".includes(head[0] ?? "")));
}

/** Where the white space that ends [from, to) starts, after at most SPACE_MAX characters of it. */
function skipSpaceBack(text: string, from: number, to: number): number {
  let p = to;
  while (p > from && to - p < SPACE_MAX && isSpace(text[p - 1])) p--;
  return p;
}

/** The lower-cased name of the method whose call opens at `open` (`gr.addQuery (` gives `addquery`); empty when no name stands before it. */
function calleeAt(text: string, start: number, open: number): string {
  let p = open;
  while (p > start && open - p < SPACE_MAX && isSpace(text[p - 1])) p--;
  const to = p;
  while (p > start && to - p < 256 && identChar(text.charCodeAt(p - 1))) p--;
  const name = text.slice(p, to);
  return name.slice(name.lastIndexOf(".") + 1).toLowerCase();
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

/** An unquoted value that ends in the scheme of a credential: the credential after it is the rest of the value (`"Authorization": Bearer …`). */
const SCHEME_WORD = /(?:^|\W)(?:Basic|Bearer|Digest|Token|ApiKey|Key|SSWS|GenieKey|Splunk|Negotiate|NTLM|OAuth|Hawk|AWS|AWS4-HMAC-SHA256)$/i;
/** What a scheme is followed by, told from prose (`Basic information`): long, or with a digit or a sign of base64. */
const AFTER_SCHEME = /^(?:\S{16}|(?=\S{0,255}[0-9+/=])\S{6})/;
/** One parameter; its value is quoted, masked or a run, and only the list of a signature's headers holds a `;`. */
const PARAMETER =
  '(?:SignedHeaders=[\\w;.-]{1,4096}|[A-Za-z][\\w-]{0,31}=(?:\\\\{0,3}"[^"\\r\\n]{0,4096}"|\\[REDACTED:secret\\]|[^\\s"\'`\\\\,;(){}\\]]{1,4096}))';
/** The parameters of a digest or a signature: `username="…", response="…"`, `Credential=…, Signature=…`. */
const PARAMETERS = new RegExp(`${PARAMETER}(?:(?:,\\s{0,4}|[ \\t]{1,4})${PARAMETER})*`, "y");
/** The cookies of a header, as the format `cookie-header` reads them (masking.json). */
const COOKIES = new RegExp(DATA.cookies, "iy");
/** What stands before the first cookie in a value: an opening bracket, a call's start (`[sid=…`). */
const COOKIE_START = /^[^=]{0,64}?(?<![\w.-])(?=[\w.-]{1,64}(?:=|$))/;
const COOKIE_NAME = /^(?:set-)?cookie$/i;
const AUTHORIZATION_NAME = /^(?:proxy-)?authorization$/i;

/** Where a sticky `pattern` that matches at `at` ends, within `end`; undefined when it does not. */
function matchEnd(pattern: RegExp, text: string, at: number, end: number): number | undefined {
  pattern.lastIndex = at;
  return pattern.test(text) ? Math.min(pattern.lastIndex, end) : undefined;
}

/** The end of the unquoted value at [at, p): past the credential too when the value ends in its scheme, or is one for certain (`scheme`). */
function schemeValueEnd(text: string, at: number, p: number, end: number, stop: RegExp, scheme = false): number {
  if (!scheme && !SCHEME_WORD.test(text.slice(Math.max(at, p - 24), p))) return p;
  let from = p;
  while (from < end && from - p < SPACE_MAX && (text[from] === " " || text[from] === "\t")) from++;
  if (from === p) return p;
  const marker = MARKER_AT.exec(text.slice(from, Math.min(end, from + 32)))?.[0];
  if (marker) return from + marker.length;
  let run = from;
  while (run < end && !stop.test(text[run] as string)) run++;
  const parameters = matchEnd(PARAMETERS, text, from, end);
  if (parameters !== undefined) return Math.max(parameters, run);
  return AFTER_SCHEME.test(text.slice(from, Math.min(run, from + 256))) ? run : p;
}

/** Where the braced value that starts at `at` ends (after its closing `}`): its braces balance, `}}` inside is one `}`; undefined when it does not close within 1024 characters. */
function bracedEnd(text: string, at: number, end: number): number | undefined {
  const stop = Math.min(end, at + 1024);
  let depth = 0;
  for (let p = at; p < stop; p++) {
    const c = text[p];
    if (c === "\n" || c === "\r") return undefined;
    if (c === "{") depth++;
    else if (c === "}") {
      if (depth === 1 && text[p + 1] === "}" && p + 1 < stop) p++;
      else if (--depth === 0) return p + 1;
    }
  }
  return undefined;
}

/** False while maskAsVersion22 reads: a braced value that never closes is then read as before FIX-305. */
let unclosedBraceRead = true;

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
  // In a query the value runs to the term's end, as maskTerm reads it, also after a marker.
  if (mode === "query") return { start: at, end, next: end, quoted: false };
  // Already masked: the whole marker, though `]` ends an unquoted value in code.
  const marker = MARKER_AT.exec(text.slice(at, Math.min(end, at + 32)))?.[0];
  if (marker) return { start: at, end: at + marker.length, next: at + marker.length, quoted: false };
  // A connection string's value in braces holds the `;` that ends other values (`Password={a;b}`, FIX-249).
  // It runs to its closing brace whatever quotes it holds, and a text glued after the brace goes with it (FIX-283).
  const stop = mode === "code" ? CODE_VALUE_END : DATA_VALUE_END;
  const closed = text[at] === "{" ? bracedEnd(text, at, end) : undefined;
  if (closed !== undefined) {
    let close = closed;
    while (close < end && !/[\s;]/.test(text[close] as string) && !stop.test(text[close] as string)) close++;
    return { start: at, end: close, next: close, quoted: false };
  }
  // A braced value that never closes runs to the end of its line (FIX-305).
  if (text[at] === "{" && unclosedBraceRead) {
    const stopAt = lineEnd(text, at, end);
    return { start: at, end: stopAt, next: stopAt, quoted: false };
  }
  let p = at;
  while (p < end && !stop.test(text[p] as string)) p++;
  p = schemeValueEnd(text, at, p, end, stop);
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

/** True when [at, end) reads one property and nothing else (`gs.getProperty('x.y');`): its argument is a name. */
function isPropertyRead(text: string, at: number, end: number): boolean {
  const path = MEMBER_PATH.exec(text.slice(at, Math.min(end, at + SCAN_MAX)))?.[0];
  if (
    path === undefined ||
    !path.includes(".") ||
    !SCRIPT_ROOTS.has(path.split(".")[0] as string) ||
    !/\.getProperty$/.test(path) ||
    text[at + path.length] !== "("
  )
    return false;
  const close = closingBracket(text, at + path.length, end);
  return close !== undefined && /^[\s;]{0,8}$/.test(text.slice(close + 1, Math.min(end, close + 10)));
}

/** Functions that give their argument back in another form. */
const SAME_ARGUMENT = new Set(DATA.sameArgument);
/** Their names and `concat` anywhere in a text (compoundShapes). */
const GIVES_ARGUMENT_BACK = new RegExp([...SAME_ARGUMENT, "concat"].map((name) => name.replace(/[$.]/g, "\\$&")).join("|"));
/** A term of an encoded query in a literal: a field, its operator, and maybe more terms (maskValueChain). */
const QUERY_TERM = /^(?:\^?(?:OR|NQ)?[a-z][a-z0-9_.]*(?:[!<>=]|[A-Z]))/;
/** A literal that reads as a log line's text (FIX-146): a name with `:` or `=` after it, or a JSON object. */
const LOG_TEXT = /^\s*(?:\{\s*\\?["']|[\w$.-]{1,64}\s*[:=])/;
/** False only while maskAsVersion12 reads: a log line's text in a call's argument is then left to the reading before FIX-146. */
let logTextRead = true;
/** False while maskAsVersion12 and maskAsVersion13 read: the third reading then stays out of log lines and conditions that do not parse, and hides no literal whole (FIX-147). */
let wholeRead = true;
/** A literal of either kind: the merge's third reading differs from the first only in text that holds one. */
const OLD_THIRD_LITERAL = /["'`]\s*(?:\^?(?:OR|NQ)?[a-z][a-z0-9_.]*(?:[!<>=]|[A-Z])|\{\s*\\?["']|[\w$.-]{1,64}\s*[:=])/;
/** Any literal: since FIX-147 the third reading also masks whole a log line's text that no start places (unplacedText), which any literal may be. */
const ANY_LITERAL = /["'`]/;
const holdsLiteral = (text: string): boolean => (wholeRead ? ANY_LITERAL : OLD_THIRD_LITERAL).test(text);
/** A JSON object anywhere in a literal: LOG_TEXT reads one at its start only. */
const OBJECT = /\{\s*\\?["']/;
const NAME_CHAR = /[\w$.-]/;
/** True where a name of more than 64 characters stands before `:` or `=` anywhere in a literal (LOG_TEXT reads 64 at most): one pass. */
function longName(value: string): boolean {
  let run = 0;
  for (let i = 0; i <= value.length; i++) {
    if (i < value.length && NAME_CHAR.test(value[i] as string)) {
      run++;
      continue;
    }
    if (run > 64) {
      let j = i;
      while (j < value.length && /\s/.test(value[j] as string)) j++;
      if (value[j] === ":" || value[j] === "=") return true;
    }
    run = 0;
  }
  return false;
}
/**
 * A literal that is an argument of a call in a secret's value, which the reader cannot place as no secret's part (FIX-147): one
 * that is neither a term of an encoded query nor a log line's text by its start (`gs.getProperty('x.api_key')`,
 * `gs.info('login failed, pwd: …')`, `gs.info('the password is …')`), or that holds a JSON object that its start does not
 * place, or a name of more than 64 characters before `:` or `=`. Masked whole, and only a literal that reads as a query or a
 * log line from its start and shows no more is left to those readings.
 */
const unplacedText = (value: string): boolean =>
  !queryShaped(value) && (OBJECT.test(value) || longName(value) || !(QUERY_TERM.test(value) || LOG_TEXT.test(value)));

/** False while maskAsVersion24 and earlier read: FIX-241's narrowing of FIX-147's and FIX-148's catch-alls is then left out. */
let narrowRead = true;
/** A word of prose: lower-case letters, a capital and lower-case letters, or an abbreviation of five capitals at most. */
const PROSE_WORD = /^(?:[a-z]{1,24}|[A-Z][a-z]{0,23}|[A-Z]{1,5})$/;
/** The words that name a secret by themselves, whole: a word that only ends in one (`Topsecret`, `adminpassword`) is none. */
const SECRET_WORDS = new Set(["password", "passwords", "passwd", "passphrase", "pwd", "secret", "secrets", "token", "tokens", "credential", "credentials"]);
/** Two words that name a secret together (`API key`, `client secret`). */
const SECRET_PAIRS = new Set([
  "api key",
  "private key",
  "access key",
  "secret key",
  "signing key",
  "account key",
  "encryption key",
  "client secret",
  "access token",
]);
/** The calls whose first argument is a message to a person, where prose stands. */
const MESSAGE_CALLS = new Set(["info", "warn", "error", "debug", "log", "print", "addinfomessage", "adderrormessage", "getmessage"]);
/**
 * Prose that names a secret and holds no value after the name (FIX-241): two to twelve words of letters (PROSE_WORD), apart by
 * white space or a comma, the last one a whole word that names a secret or the last two such a pair, then at most one `:`, `?`,
 * `.` or `!` (`Enter your password:`, `Wrong API key.`). A digit, a sign or a word after the name makes it none, so a value
 * stays masked; one word alone (`'Password'`, `'Topsecret'`) may be the value itself and is none either.
 */
function namingProse(value: string): boolean {
  if (value.length > 160) return false;
  let text = value.trim();
  if (/[:?.!]$/.test(text)) text = text.slice(0, -1).trimEnd();
  const words = text.split(/,?[ \t]+/);
  if (words.length < 2 || words.length > 12 || !words.every((word) => PROSE_WORD.test(word))) return false;
  const last = (words[words.length - 1] as string).toLowerCase();
  return SECRET_WORDS.has(last) || SECRET_PAIRS.has(`${(words[words.length - 2] as string).toLowerCase()} ${last}`);
}
/** True where the literal whose quote opens at `quote` is the first argument of a call that gives a person a message (`gs.info(`). */
function messageArgument(text: string, quote: number): boolean {
  const open = skipSpaceBack(text, 0, quote) - 1;
  return text[open] === "(" && MESSAGE_CALLS.has(calleeAt(text, 0, open));
}
const MARKERS_IN = /\[REDACTED:[a-z]+\]/g;
/** A name, as a key or a field is written: a letter, `_` or `$` first. */
const KEY_RUN = /^[A-Za-z_$][\w$.-]{0,63}$/;
/** What a literal masked in part may hold besides its markers and names: quotes, brackets, separators, white space and operators. */
const SETTLED_REST = /^[\u0001"'\\ \t{}[\](),:=!<>]*$/;
/**
 * A literal that a reading masked in part, whose rest is only names, each right before its operator (`:`, `=`, `!=`, `<`, `>`,
 * or an encoded query's field and operator glued to it) and that operator right before a marker, and quotes, brackets,
 * separators and white space (`{"passphrase":"<marker>"}`, `<marker>><marker>`): it stays as that reading left it, where
 * FIX-147's catch-all made it whole in the next round (FIX-241). Any other word or sign (a value, prose, a value's last `!` or
 * `=`) leaves the catch-all as it was.
 */
function settledLiteral(value: string): boolean {
  if (!value.includes("[REDACTED:")) return false;
  const own = value.replace(MARKERS_IN, "\u0001");
  let rest = "";
  let from = 0;
  for (const match of own.matchAll(/[\w$.-]+/g)) {
    const name = match[0];
    let next = match.index + name.length;
    rest += own.slice(from, match.index);
    const skip = (): void => {
      while (next < own.length && /["'\\ \t]/.test(own[next] as string)) next++;
    };
    if (!KEY_RUN.test(name)) return false;
    if (TERM_OPERATOR.exec(name)?.[0].length === name.length) {
      if (own[next] !== "\u0001") return false;
    } else {
      skip();
      const operator = /^(?:!=|[:=<>])/.exec(own.slice(next, next + 2))?.[0];
      if (operator === undefined) return false;
      next += operator.length;
      skip();
      if (own[next] !== "\u0001") return false;
    }
    from = match.index + name.length;
  }
  return SETTLED_REST.test(rest + own.slice(from));
}
/** A property's name: dotted words of letters, digits and `_` (`x_acme.api.token`, `glide.servlet.uri`). */
const PROPERTY_NAME = /^[A-Za-z0-9_]{1,64}(?:\.[A-Za-z0-9_]{1,64}){1,15}$/;
/**
 * The key of `gs.getProperty('…')`, whose quote opens at `quote`, where it has a property name's shape and FIX-157's shapes
 * judge none of it random (shapedRun): a name, which FIX-147's catch-all masked whole in a secret's value (FIX-241).
 */
function propertyKey(text: string, quote: number, value: string): boolean {
  if (!PROPERTY_NAME.test(value) || shapedRun(value) !== value) return false;
  const open = skipSpaceBack(text, 0, quote) - 1;
  return text[open] === "(" && calleeAt(text, 0, open) === "getproperty";
}
/** A literal that FIX-147's catch-all leaves as it stands since FIX-241: one a reading masked in part; as a call's first argument, prose that names a secret given to a message call, and a property's key. */
const keptByNarrowing = (text: string, quote: number, value: string, first: boolean): boolean =>
  narrowRead && (settledLiteral(value) || (first && ((namingProse(value) && messageArgument(text, quote)) || propertyKey(text, quote, value))));
/** The start of a term of an encoded query, or of what a reading masked of one. */
const QUERY_SEGMENT = /^(?:\[REDACTED:[a-z]+\]|(?:OR|NQ|EQ)?[a-z][a-z0-9_.]*(?:[!<>=]|[A-Z]))/;
/** A literal of terms joined by `^`, each as a term starts (the encoded query a reading masked in part): the query's reading placed it. */
const queryShaped = (value: string): boolean => value.includes("^") && value.split("^").every((term) => term === "" || QUERY_SEGMENT.test(term));

/** False while maskAsVersion14 and earlier read: the readings of FIX-148 (secretShapes, literalShapes) are then left out. */
let shapeRead = true;
const OPERATOR_CHARS = "=!<>+-*/%|&^?:";
const GROUP_MAX = 1024;
const NAME_BACK = 128;
const BARE_VALUE = /[A-Za-z0-9]/;
/** False while maskAsVersion20 and earlier read: the readings of FIX-284 are then left out. */
let residueRead = true;
/** False while maskAsVersion22 and earlier read: the readings of FIX-295 are then left out. */
let followRead = true;
/** A bare value that reads as one: digits and lower-case letters, or letters of both cases with a digit; since FIX-284 a short one (1 to 3 characters) too. */
const bareValue = (run: string): boolean =>
  (run.length >= 4 || (residueRead && run.length >= 1)) && (!/[A-Z]/.test(run) || (/[a-z]/.test(run) && /[0-9]/.test(run)));
const IDENT_CHAR = /[\w$]/;
/** A run of 20 or more characters url.highEntropy judges, as FIX-157 reads a person's text (person.ts). */
const HIGH_ENTROPY_RUN = /[A-Za-z0-9_-]{20,}={0,2}/g;

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A term of an encoded query up to its value: the field and its operator (`u_tokenSTARTSWITH`, `ORu_x>=`, `NQu_y.u_zNOT IN`). */
const TERM_OPERATOR = new RegExp(`^(?:OR|NQ|EQ)?[a-z][a-z0-9_.]*(?:${QUERY_OPERATORS.map(escapeRegex).join("|")})`);

/**
 * The ranges of a group's literal that FIX-148 masks: all of it, or where it reads as an encoded query (a `^`, or a term with
 * its operator), each term's value by itself, the fields and operators staying as the reading of a query leaves them.
 */
function literalRanges(text: string, start: number, end: number): Array<[number, number]> {
  const content = text.slice(start, end);
  if (!content.includes("^") && !TERM_OPERATOR.test(content)) return [[start, end]];
  const ranges: Array<[number, number]> = [];
  let at = 0;
  for (const term of content.split("^")) {
    const operator = TERM_OPERATOR.exec(term)?.[0].length ?? 0;
    let from = operator;
    for (const value of term.slice(operator).split(",")) {
      ranges.push([start + at + from, start + at + from + value.length]);
      from += value.length + 1;
    }
    at += term.length + 1;
  }
  return ranges;
}

/** Where the literal that starts at `at` ends (its closing quote), or -1; escapes are skipped. */
function literalEnd(text: string, at: number, limit: number): number {
  const quote = text[at];
  for (let i = at + 1; i < limit; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === quote) return i;
  }
  return -1;
}

/** Where the group that opens at `open` ends, past its `)`, or -1; the contents of its literals go to `spans`. */
function groupEnd(text: string, open: number, spans: Array<[number, number]>): number {
  const limit = Math.min(text.length, open + GROUP_MAX);
  let depth = 0;
  for (let i = open; i < limit; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === "`") {
      const end = literalEnd(text, i, limit);
      if (end < 0) return -1;
      spans.push(...literalRanges(text, i + 1, end));
      i = end;
    } else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i + 1;
  }
  return -1;
}

/**
 * A secret's value that stands after a group or a call to its end (FIX-148): after a secret's name and its operator, a group
 * or a call (`token = ("^") + '<value>'`, `sessionToken = abc('x>y')<value>`, also chained: `.trim()`), the literals in it,
 * and the literals and the bare values (digits and lower-case letters, or both cases with a digit) that follow it, glued or after `+`, `||` or `??`,
 * are masked, as markers in place of their contents. Only the text's own ranges: a reading that merges (mergeReadings).
 */
function secretShapes(text: string): string {
  if (!namesSecret(text)) return text;
  const spans: Array<[number, number]> = [];
  // A quote that closes nothing leaves every later one of its kind closing nothing: it is scanned once for the whole text.
  const unclosed = new Set<string>();
  for (let i = 0; i < text.length; i++) {
    if ((text[i] !== "=" && text[i] !== ":") || text[i + 1] === ">") continue;
    let before = i;
    while (before > 0 && i - before < 3 && OPERATOR_CHARS.includes(text[before - 1] as string)) before--;
    let after = i + 1;
    while (after < text.length && after - i < 3 && text[after] === "=") after++;
    let nameEnd = before;
    while (nameEnd > 0 && /\s/.test(text[nameEnd - 1] as string)) nameEnd--;
    if (/["'`]/.test(text[nameEnd - 1] ?? "")) nameEnd--;
    let nameStart = nameEnd;
    while (nameStart > 0 && nameEnd - nameStart < NAME_BACK && /[\w$.-]/.test(text[nameStart - 1] as string)) nameStart--;
    const resume = after - 1;
    if (nameStart === nameEnd || !isSecretName(text.slice(nameStart, nameEnd))) {
      i = resume;
      continue;
    }
    i = resume;
    let p = after;
    while (p < text.length && /\s/.test(text[p] as string)) p++;
    const own: Array<[number, number]> = [];
    let end = p;
    // The literals in a call's arguments are read by the other readings (FIX-147); in a bare group, only this one reads them.
    let inCall = false;
    if (text[p] !== "(") {
      while (end < text.length && /[\w$.]/.test(text[end] as string)) end++;
      if (end === p || text[end] !== "(") continue;
      inCall = true;
    }
    for (;;) {
      end = groupEnd(text, end, inCall ? [] : own);
      if (end < 0) break;
      if (text[end] !== ".") break;
      let name = end + 1;
      while (name < text.length && IDENT_CHAR.test(text[name] as string)) name++;
      if (name === end + 1 || text[name] !== "(") break;
      end = name;
    }
    if (end < 0) continue;
    for (let operand = 0; operand < 8; operand++) {
      let q = end;
      while (q < text.length && (text[q] === " " || text[q] === "\t")) q++;
      // FIX-295: a line that starts with an operator after a line that ends in a group goes on with the value.
      if (followRead && (text[q] === "\n" || text[q] === "\r")) {
        let ahead = q;
        while (ahead < text.length && /\s/.test(text[ahead] as string)) ahead++;
        if (["+", "||", "??"].some((operator) => text.startsWith(operator, ahead))) q = ahead;
      }
      const joined = ["+", "||", "??"].find((operator) => text.startsWith(operator, q));
      if (joined !== undefined) {
        q += joined.length;
        while (q < text.length && (text[q] === " " || text[q] === "\t")) q++;
      } else if (q !== end) break;
      const c = text[q];
      if (c === '"' || c === "'" || c === "`") {
        const close = unclosed.has(c) ? -1 : literalEnd(text, q, text.length);
        if (close < 0) {
          unclosed.add(c);
          break;
        }
        own.push([q + 1, close]);
        end = close + 1;
        continue;
      }
      let run = q;
      while (run < text.length && BARE_VALUE.test(text[run] as string)) run++;
      const next = text[run];
      if (
        !bareValue(text.slice(q, run)) ||
        (next !== undefined && (IDENT_CHAR.test(next) || next === "(" || next === "[" || (next === "." && IDENT_CHAR.test(text[run + 1] ?? ""))))
      )
        break;
      own.push([q, run]);
      end = run;
    }
    spans.push(...own.filter(([start, stop]) => !keptLiteral(text.slice(start, stop))));
  }
  return replaceRanges(text, spans);
}

/** False while maskAsVersion15 and earlier read: the reading of FIX-149 (comparedLiterals) is then left out. */
let compareRead = true;
const COMPARISON = /^(?:===|!==|==|!=)/;
/** An ordering comparison (FIX-284): `<`, `>`, `<=`, `>=` as the whole run of operator characters. */
const ORDERING = /^(?:<=|>=|<|>)$/;
/** What may continue a value on the next line: an operator, a call or a member, not a new statement. */
const CONTINUES = /[?:&|+.=!<>*/%^,]/;
/** What `typeof` gives back: a literal that is one of these names a type, not a value (and `typeof` itself is masked as it is, so the text cannot say which). */
const TYPEOF_RESULTS = new Set(["string", "number", "boolean", "object", "undefined", "function", "symbol", "bigint"]);

/**
 * A literal compared with any operand in a secret's value (FIX-149): after a secret's name and its operator (`=`, `:`, every
 * compound assignment, or a comparison itself), up to the end of the statement, the literal that stands after `==`, `===`, `!=`
 * or `!==` (`var token = gs.getProperty('x.api_key') == '<value>' ? a : b`, `current.getValue('u_token') !== '<value>'`) and the
 * literal before it are masked, as markers in place of their contents. A call `f('<secret name>')` opens such a value too.
 * One pass over the text: a quote that closes nothing is recorded per kind. Only the text's own ranges: a reading that merges.
 */
function comparedLiterals(text: string): string {
  if (!namesSecret(text)) return text;
  const spans: Array<[number, number]> = [];
  const unclosed = new Set<string>();
  let inValue = false;
  let depth = 0;
  let valueDepth = 0;
  let before: [number, number] | undefined;
  let compared = false;
  const open = (): void => {
    if (!inValue) valueDepth = depth;
    inValue = true;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (c === " " || c === "\t" || c === "\r") continue;
    if (c === "\n") {
      let next = i + 1;
      while (next < text.length && /\s/.test(text[next] as string)) next++;
      let last = i - 1;
      while (last >= 0 && /\s/.test(text[last] as string)) last--;
      // A line that ends in an operator goes on (FIX-284: `var token = ok &&\n limit < '<value>'`).
      if (inValue && !CONTINUES.test(text[next] ?? "") && !(residueRead && /[&|+?<>]/.test(text[last] ?? ""))) inValue = false;
      i = next - 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      const end = unclosed.has(c) ? -1 : literalEnd(text, i, text.length);
      if (end < 0) {
        unclosed.add(c);
        before = undefined;
        compared = false;
        continue;
      }
      const content = text.slice(i + 1, end);
      if (compared && !keptLiteral(content) && !TYPEOF_RESULTS.has(content)) spans.push([i + 1, end]);
      before = [i + 1, end];
      compared = false;
      let openAt = i - 1;
      while (openAt >= 0 && (text[openAt] === " " || text[openAt] === "\t")) openAt--;
      let close = end + 1;
      while (close < text.length && (text[close] === " " || text[close] === "\t")) close++;
      if (text[openAt] === "(" && text[close] === ")" && isSecretName(text.slice(i + 1, end))) open();
      i = end;
      continue;
    }
    if (c === ";") {
      inValue = false;
      before = undefined;
      compared = false;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") {
      depth++;
      before = undefined;
      continue;
    }
    if (c === ")" || c === "]" || c === "}") {
      depth--;
      before = undefined;
      if (inValue && depth < valueDepth) inValue = false;
      continue;
    }
    if (!OPERATOR_CHARS.includes(c)) {
      before = undefined;
      compared = false;
      continue;
    }
    let stop = i + 1;
    while (stop < text.length && stop - i < 4 && OPERATOR_CHARS.includes(text[stop] as string)) stop++;
    const run = text.slice(i, stop);
    if (run.endsWith("=") || run.endsWith(":")) {
      let nameEnd = i;
      while (nameEnd > 0 && /\s/.test(text[nameEnd - 1] as string)) nameEnd--;
      if (/["'`]/.test(text[nameEnd - 1] ?? "")) nameEnd--;
      let nameStart = nameEnd;
      while (nameStart > 0 && nameEnd - nameStart < NAME_BACK && /[\w$.-]/.test(text[nameStart - 1] as string)) nameStart--;
      // A quoted name that this operator follows is the name, not a literal compared.
      if (nameStart < nameEnd && isSecretName(text.slice(nameStart, nameEnd))) {
        open();
        if (before !== undefined && before[1] === nameEnd) before = undefined;
      }
    }
    if ((COMPARISON.test(run) || (residueRead && ORDERING.test(run))) && inValue) {
      if (before !== undefined && !keptLiteral(text.slice(before[0], before[1]))) spans.push(before);
      compared = true;
    } else compared = false;
    before = undefined;
    i = stop - 1;
  }
  return replaceRanges(text, spans);
}

/** False while maskAsVersion16 reads (version 17 and earlier): the readings of FIX-207 (ternaryLiterals, joinedLiterals) are then left out. */
let ternaryRead = true;
/** False while maskAsVersion19 reads (version 19 and earlier): the readings of FIX-248 are then left out. */
let lineRead = true;
/** Words after which a `/` starts a regular expression, not a division. */
const BEFORE_REGEX = new Set(["return", "typeof", "in", "of", "case", "void", "delete", "throw", "new", "else", "do", "instanceof"]);

/** Where the regular expression that starts at `at` ends (its closing `/`, flags skipped), or -1 where the line holds none. */
function conditionRegexEnd(text: string, at: number): number {
  let inClass = false;
  for (let i = at + 1; i < text.length; i++) {
    const c = text[i] as string;
    if (c === "\n") return -1;
    if (c === "\\") i++;
    else if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) {
      let end = i + 1;
      while (end < text.length && /[a-z]/.test(text[end] as string)) end++;
      return end;
    }
  }
  return -1;
}

/**
 * A ternary's branches in a secret's value, or whose condition names a secret (FIX-207): the literals, the numbers of two digits
 * or more and the literals of a call's arguments after the `?` up to the end of the expression are masked, as markers in place
 * of their contents, whatever the condition holds (`var token = current.u_token != '' ? '<value>' : z`, `pin = x ? <digits> : 0`,
 * `token = a / b > 2 ? '<value>' : y`, `token = /a/.test(x) ? fn('<value>') : y`). A `/` is a regular expression where an
 * operand may start, else a division; one that reads as neither is a division, which leaves the branches read all the same. A `?`
 * is a ternary's where a `:` follows, as in FIX-145's reading. An object's key stays. One pass over the text; only the text's own
 * ranges: a reading that merges.
 */
function ternaryLiterals(text: string): string {
  if (!text.includes("?") || !namesSecret(text)) return text;
  const spans: Array<[number, number]> = [];
  const unclosed = new Set<string>();
  const brackets: string[] = [];
  /** Per depth, whether an operand that names a secret stands in the expression read so far. */
  const named: boolean[] = [false];
  let inValue = false;
  let valueDepth = 0;
  /** The shallowest depth of a ternary's `?` whose `:` was read, from where its branches are masked, or Infinity. */
  let active = Infinity;
  /** A `?` whose `:` is not read yet, with the ranges that its true branch would have masked: kept only if the `:` comes before its expression ends. */
  let pending: { depth: number; spans: Array<[number, number]> } | undefined;
  /** True after an operand (a literal, a name, a number or a closing bracket), where `/` divides. */
  let operand = false;
  let previous = "";
  let noRegexTo = -1;
  const mask = (from: number, to: number): void => {
    if (active !== Infinity) spans.push([from, to]);
    else pending?.spans.push([from, to]);
  };
  const open = (): void => {
    if (!inValue) valueDepth = brackets.length;
    inValue = true;
  };
  const end = (): void => {
    inValue = false;
    active = Infinity;
    pending = undefined;
    named[brackets.length] = false;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (c === " " || c === "\t" || c === "\r") continue;
    if (c === "\n") {
      let next = i + 1;
      while (next < text.length && /\s/.test(text[next] as string)) next++;
      if (!CONTINUES.test(text[next] ?? "") && brackets.length <= Math.max(active, pending?.depth ?? 0, valueDepth)) end();
      i = next - 1;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      const stop = unclosed.has(c) ? -1 : literalEnd(text, i, text.length);
      if (stop < 0) {
        unclosed.add(c);
        continue;
      }
      const content = text.slice(i + 1, stop);
      let close = stop + 1;
      while (close < text.length && (text[close] === " " || text[close] === "\t")) close++;
      const key = brackets.at(-1) === "}" && text[close] === ":" && (previous === "{" || previous === ",");
      if (!key && !keptLiteral(content)) mask(i + 1, stop);
      if (isSecretName(content)) {
        named[brackets.length] = true;
        let before = i - 1;
        while (before >= 0 && (text[before] === " " || text[before] === "\t")) before--;
        if (text[before] === "(" && text[close] === ")") open();
      }
      operand = true;
      previous = c;
      i = stop;
      continue;
    }
    if (/[\w$]/.test(c)) {
      let stop = i + 1;
      while (stop < text.length && /[\w$.]/.test(text[stop] as string)) stop++;
      const word = text.slice(i, stop);
      if (c >= "0" && c <= "9") {
        if (word.length >= 2) mask(i, stop);
        operand = true;
      } else {
        if (isSecretName(word)) named[brackets.length] = true;
        operand = !BEFORE_REGEX.has(word);
      }
      previous = c;
      i = stop - 1;
      continue;
    }
    if (c === "/" && !operand && text[i + 1] !== "/" && text[i + 1] !== "*" && text[i - 1] !== "/" && i >= noRegexTo) {
      const stop = conditionRegexEnd(text, i);
      if (stop >= 0) {
        operand = true;
        previous = "/";
        i = stop - 1;
        continue;
      }
      const lineEnd = text.indexOf("\n", i);
      noRegexTo = lineEnd < 0 ? text.length : lineEnd;
    }
    if (c === ";") {
      end();
      operand = false;
      previous = c;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") {
      brackets.push(c === "(" ? ")" : c === "[" ? "]" : "}");
      named[brackets.length] = false;
      operand = false;
      previous = c;
      continue;
    }
    if (c === ")" || c === "]" || c === "}") {
      const depth = brackets.length;
      if (depth > 0) {
        if (named[depth]) named[depth - 1] = true;
        brackets.pop();
      }
      if (inValue && depth <= valueDepth) inValue = false;
      if (depth <= active) active = Infinity;
      if (depth <= (pending?.depth ?? -1)) pending = undefined;
      operand = true;
      previous = c;
      continue;
    }
    if (c === ",") {
      if (brackets.length === active) active = Infinity;
      if (brackets.length === pending?.depth) pending = undefined;
      if (brackets.length === valueDepth) inValue = false;
      operand = false;
      previous = c;
      continue;
    }
    if (c === "?" && text[i + 1] !== "?" && !(text[i + 1] === "." && !/\d/.test(text[i + 2] ?? ""))) {
      if (active === Infinity && pending === undefined && (inValue || named[brackets.length])) pending = { depth: brackets.length, spans: [] };
      operand = false;
      previous = c;
      continue;
    }
    // The `:` of a URL's scheme (`https://`) is no ternary's.
    if (c === ":" && pending !== undefined && pending.depth === brackets.length && !(text[i + 1] === "/" && text[i + 2] === "/")) {
      spans.push(...pending.spans);
      active = pending.depth;
      pending = undefined;
    }
    if (!OPERATOR_CHARS.includes(c)) {
      operand = false;
      previous = c;
      continue;
    }
    // A `/` ends a run: whether it divides or starts a regular expression is read on its own.
    let stop = i + 1;
    if (c === "/") {
      if (text[stop] === "=") stop++;
    } else while (stop < text.length && stop - i < 4 && text[stop] !== "/" && OPERATOR_CHARS.includes(text[stop] as string)) stop++;
    const run = text.slice(i, stop);
    if (run.endsWith("=") || run.endsWith(":")) {
      let nameEnd = i;
      while (nameEnd > 0 && /\s/.test(text[nameEnd - 1] as string)) nameEnd--;
      if (/["'`]/.test(text[nameEnd - 1] ?? "")) nameEnd--;
      let nameStart = nameEnd;
      while (nameStart > 0 && nameEnd - nameStart < NAME_BACK && /[\w$.-]/.test(text[nameStart - 1] as string)) nameStart--;
      if (nameStart < nameEnd && isSecretName(text.slice(nameStart, nameEnd))) open();
      else if (run.endsWith("=") && !/^(?:===?|!==?|<=|>=)$/.test(run)) named[brackets.length] = false;
    }
    // After `a++` a `/` divides.
    operand = operand && (run === "++" || run === "--");
    previous = c;
    i = stop - 1;
  }
  return replaceRanges(text, spans);
}

const IDENTIFIER = /[\w$.-]+/g;
const OPERATOR_GLUE = /[a-z0-9_](?=[A-Z]{2})/g;
const plainName = (word: string): boolean => isSecretName(word) || /setBasicAuth/i.test(word);
/** True when a word ends in a secret's name before an encoded query's operator (`u_tokenSTARTSWITH<value>`). */
function gluedName(word: string): boolean {
  for (const match of word.matchAll(OPERATOR_GLUE)) if (isSecretName(word.slice(Math.max(0, match.index + 1 - 64), match.index + 1))) return true;
  return false;
}
const wordNames = (word: string): boolean => plainName(word) || gluedName(word);
const MASKED = /\[REDACTED:[a-z]+\]/g;
const OPERATOR_AFTER = /[\\"']{0,3}\s*(?:[=:!<>^]|\\u[0-9a-fA-F]{4})/y;
/** A name written as code inside a string: a secret's name before an operator (`token: `, `u_token=`) or with an encoded query's operator glued to it. */
function codeNames(content: string): boolean {
  for (const match of content.matchAll(IDENTIFIER)) {
    if (gluedName(match[0])) return true;
    OPERATOR_AFTER.lastIndex = match.index + match[0].length;
    if (plainName(match[0]) && OPERATOR_AFTER.test(content)) return true;
  }
  return false;
}

/**
 * True when a line names a secret as code: by a word outside its literals (`u_token`, `password`), by a literal that stands in a
 * name's place (`x['token']`, `{ "token": … }`), or by a name and its operator inside a literal (`"u_token=…"`); a word that only
 * holds a secret's word (`tokens`, `token_type`) or a literal that only says one (`'password'`, `'token hash '`) names none.
 * A quote that is never closed leaves nothing to tell the two apart: any word of the line then counts.
 */
function lineNames(line: string): boolean {
  if (lineNamesAs(line)) return true;
  // A name written with a JSON `\u` escape (`p\u0061ssword`) names as its letters do.
  return line.includes("\\u") && lineNamesAs(unescapeJson(line));
}

const unescapeJson = (text: string): string => text.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
const namesSecretEscaped = (text: string): boolean => namesSecret(text) || (text.includes("\\u") && namesSecret(unescapeJson(text)));

function lineNamesAs(line: string): boolean {
  const own = line.replace(MASKED, "\u0001");
  if (!namesSecret(own)) return false;
  const words = (part: string): boolean => {
    for (const match of part.matchAll(IDENTIFIER)) if (wordNames(match[0])) return true;
    return false;
  };
  let outside = 0;
  for (let i = 0; i < own.length; i++) {
    if (!quoteAt(own, i)) continue;
    const close = literalEnd(own, i, own.length);
    if (close < 0) return words(own);
    if (words(own.slice(outside, i))) return true;
    const content = own.slice(i + 1, close);
    if (NAME_LITERAL.test(content) && isSecretName(content)) {
      let before = i - 1;
      while (before >= 0 && (own[before] === " " || own[before] === "\t")) before--;
      let after = close + 1;
      while (after < own.length && (own[after] === " " || own[after] === "\t")) after++;
      const next = own[after] ?? "?";
      if ("=!<>:".includes(next) || ("[({,".includes(own[before] ?? "?") && "])},".includes(next))) return true;
    } else if (codeNames(content)) return true;
    outside = close + 1;
    i = close;
  }
  return words(own.slice(outside));
}

/** True when a quote or a block comment of the text is never closed. */
function unclosed(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (quoteAt(text, i)) {
      const close = literalEnd(text, i, text.length);
      if (close < 0) return true;
      i = close;
    } else if (text[i] === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      if (close < 0) return true;
      i = close + 1;
    }
  }
  return false;
}

/** A literal that is a secret's name by itself (`'u_token'`, `"password"`): name-shaped and a secret's. */
const NAME_LITERAL = /^[A-Za-z_$][\w$.-]{0,63}$/;

/**
 * Tracks the brackets of a line as it is read: `true` for a brace of an object, `false` for any other, and for a brace a
 * ternary's branch opens (`? {`). A key stays only in an object that is no branch's, so that a branch's literals are masked.
 */
function trackBracket(text: string, at: number, stack: boolean[]): void {
  const c = text[at];
  if (c === "{") {
    let before = at - 1;
    while (before >= 0 && (text[before] === " " || text[before] === "\t")) before--;
    const prior = text[before];
    stack.push(keysStay(stack) && prior !== "?");
  } else if (c === "[" || c === "(") stack.push(false);
  else if ((c === "}" || c === "]" || c === ")") && stack.length > 0) stack.pop();
}
const keysStay = (stack: boolean[]): boolean => stack.length === 0 || stack[stack.length - 1] === true;

/**
 * Where a quote that opens at `at` (before `end`) closes, or `end` where the line never closes it; the literal's contents,
 * `[at + 1, stop)`, go to `spans` unless they are nothing or masked already. A name in the place of a name (`x['token']`,
 * `getValue('u_token')`, `{ token: … }`) stays, so that the line still says what it is about.
 */
function lineLiteral(text: string, at: number, end: number, spans: Array<[number, number]>, keys: boolean, apostrophes = false): number {
  const close = apostrophes ? apostropheEnd(text, at, end) : literalEnd(text, at, end);
  const stop = close < 0 ? end : close;
  const content = text.slice(at + 1, stop);
  if (content === "" || keptValue(content)) return stop;
  if (close >= 0 && NAME_LITERAL.test(content)) {
    let before = at - 1;
    while (before >= 0 && (text[before] === " " || text[before] === "\t")) before--;
    let after = close + 1;
    while (after < end && (text[after] === " " || text[after] === "\t")) after++;
    // What a mask took of a call's start (`gs.getProperty(`) leaves its name behind a marker: it stays as it stood behind the `(`.
    const opener = text[before] === "]" && endsInMarker(text, before + 1) ? "(" : text[before];
    const next = text[after];
    // An object's key (`{"rows": …`) stays as it stood, whatever it is; a secret's name stays in a list or a call's argument too.
    if (
      next === ":"
        ? keys && (opener === "{" || opener === "," || opener === undefined || (opener === "\n" && !branchStart(text, before)))
        : isSecretName(content) && (opener === "[" || opener === "(") && (next === "]" || next === ")" || next === ",")
    )
      return close;
  }
  spans.push([at + 1, stop]);
  return stop;
}

/** True where the text before a line's start ends in `?` or `:`: a literal that starts the line is then a ternary's branch, not an object's key (FIX-284). */
function branchStart(text: string, lineStart: number): boolean {
  if (!residueRead) return false;
  let i = lineStart;
  while (i >= 0 && /\s/.test(text[i] as string)) i--;
  return text[i] === "?" || text[i] === ":";
}

/** literalEnd, where a `'` that is an apostrophe (`don't`) closes no literal (FIX-284: an odd quote leaves the others unpaired). */
function apostropheEnd(text: string, at: number, limit: number): number {
  const quote = text[at];
  for (let i = at + 1; i < limit; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === quote && !(quote === "'" && /[A-Za-z]/.test(text[i - 1] as string) && APOSTROPHE.test(text.slice(i, i + 4)))) return i;
  }
  return -1;
}

/** A `'` between a letter and a contraction's ending (`don't`, `token's`) is an apostrophe: it opens no literal. */
const APOSTROPHE = /^'(?:s|t|d|m|re|ve|ll)(?![\w$])/;
const APOSTROPHE_IN_LINE = /[A-Za-z]'(?:s|t|d|m|re|ve|ll)(?![\w$])/;
const MARKER_END = /\[REDACTED:[a-z]+\]$/;
const endsInMarker = (text: string, to: number): boolean => MARKER_END.test(text.slice(Math.max(0, to - 24), to));
const quoteAt = (text: string, at: number): boolean => {
  const c = text[at];
  if (c === "'") return !(at > 0 && (/[A-Za-z]/.test(text[at - 1] as string) || endsInMarker(text, at)) && APOSTROPHE.test(text.slice(at, at + 4)));
  return c === '"' || c === "`";
};

/** What a line ends in where its statement goes on: an operator or an opening bracket. */
const LINE_GOES_ON = /[?:&|+=,.<>*%^({[-]$/;

/** The literals of the line `[from, end)` go to `spans` (keys too) until the bracket that opens at depth 1 closes; the depth left. */
function objectLiterals(text: string, from: number, end: number, depth: number, spans: Array<[number, number]>): number {
  for (let i = from; i < end; i++) {
    const c = text[i] as string;
    if (quoteAt(text, i)) i = lineLiteral(text, i, end, spans, false);
    else if (c === "/" && text[i + 1] === "/") break;
    else if (c === "{" || c === "[" || c === "(") depth++;
    else if ((c === "}" || c === "]" || c === ")") && --depth <= 0) return 0;
  }
  return depth;
}

/**
 * FIX-295: after a line of a secret's value that ends in `?` or `:`, a line that starts with `//` has its quoted literals
 * masked (a branch that the comment holds), and a line that starts with `{` opens a branch whose literals, keys too, are masked
 * up to its closing bracket. One pass over the lines; only the text's own ranges: a reading that merges.
 */
function branchLines(text: string): string {
  if (!/[?:][ \t\r]*\n/.test(text) || !namesSecretEscaped(text)) return text;
  const spans: Array<[number, number]> = [];
  /** Whether the previous code line is in a secret's value and goes on, and whether it ends in `?` or `:`. */
  let continues = false;
  let branch = false;
  let depth: number = 0;
  for (let start = 0; start < text.length;) {
    let end = text.indexOf("\n", start);
    if (end < 0) end = text.length;
    let from = start;
    while (from < end && /\s/.test(text[from] as string)) from++;
    let last = end;
    while (last > from && /\s/.test(text[last - 1] as string)) last--;
    start = end + 1;
    if (from === last) continue;
    const scanned: boolean = depth > 0 || (branch && text[from] === "{");
    if (branch && !scanned && text.startsWith("//", from)) {
      objectLiterals(text, from + 2, last, 1, spans);
      continue;
    }
    if (scanned) depth = objectLiterals(text, from, last, depth, spans);
    const inValue: boolean = scanned || continues || lineNames(text.slice(from, last));
    const tail = text.slice(Math.max(from, last - 1), last);
    continues = inValue && LINE_GOES_ON.test(tail);
    branch = depth === 0 && inValue && (tail === "?" || tail === ":");
  }
  return replaceRanges(text, spans);
}

/**
 * A script line, a condition or a log line that names a secret has every literal on it masked whole (FIX-248: a value in an
 * encoded query that an operator hides from the other readings, in a `\u` escape, behind a comment between `new` and its callee,
 * in a regular expression's escapes, after a function's body or a comment's quote in a ternary, an exact type name): a quote
 * that is never closed masks the rest of its line. The line is read twice, as it stands and with its comments skipped, since
 * a quote inside a comment pairs the wrong quotes; the masks of both are applied. One pass per reading, so linear.
 */
function lineLiterals(text: string): string {
  if (!namesSecretEscaped(text)) return text;
  const spans: Array<[number, number]> = [];
  /** FIX-295: a line read that leaves a quote open and is followed by a line that starts with `/`: that line is read too, its literals are the value a `/` swallowed. */
  let carried = false;
  for (let start = 0; start < text.length;) {
    let end = text.indexOf("\n", start);
    if (end < 0) end = text.length;
    const read = end > start && (carried || lineNames(text.slice(start, end)));
    carried = false;
    if (read) {
      let stack: boolean[] = [];
      let open = false;
      for (let i = start; i < end; i++) {
        if (quoteAt(text, i)) {
          i = lineLiteral(text, i, end, spans, keysStay(stack));
          open = i >= end;
        } else trackBracket(text, i, stack);
      }
      if (followRead && open) {
        let next = end + 1;
        while (next < text.length && (text[next] === " " || text[next] === "\t")) next++;
        carried = text[next] === "/" && text[next + 1] !== "/" && text[next + 1] !== "*";
      }
      stack = [];
      for (let i = start; i < end; i++) {
        const c = text[i] as string;
        if (quoteAt(text, i)) i = lineLiteral(text, i, end, spans, keysStay(stack));
        else if (c === "/" && text[i + 1] === "*") {
          const close = text.indexOf("*/", i + 2);
          i = close < 0 || close >= end ? end : close + 1;
        } else if (c === "/" && text[i + 1] === "/") i = end;
        else trackBracket(text, i, stack);
      }
      // FIX-284: a contraction's apostrophe (`it's`) in an earlier literal leaves the quotes unpaired; read the line once more with it as none.
      if (residueRead && APOSTROPHE_IN_LINE.test(text.slice(start, end))) {
        stack = [];
        for (let i = start; i < end; i++) {
          if (quoteAt(text, i)) i = lineLiteral(text, i, end, spans, keysStay(stack), true);
          else trackBracket(text, i, stack);
        }
      }
    }
    start = end + 1;
  }
  return replaceRanges(text, spans);
}

/** A field and a word operator, glued to the field as an encoded query writes them: `u_tokenCONTAINS<value>`, `u_tokenCONTAINS <value>`. */
const GLUED_OPERATOR = /([A-Za-z][\w.]*?)(DOES NOT CONTAIN|NSAMEAS|SAMEAS|CONTAINS|STARTSWITH|ENDSWITH|NOT LIKE|LIKE)[ \t]*(?=[^\s^"'`])/g;

/** Where a word operator's value ends: its term's `^`, a quote or the line's end; an escape (`\u0041`, `\"`) is part of the value. */
function operatorValueEnd(text: string, start: number): number {
  for (let i = start; i < text.length; i++) {
    const c = text[i] as string;
    if (c === "\\") i += text[i + 1] === "u" ? 5 : 1;
    else if (c === "^" || c === '"' || c === "'" || c === "`" || c === "\n") return i;
  }
  return text.length;
}

/**
 * The value after CONTAINS, DOES NOT CONTAIN, SAMEAS, NSAMEAS, STARTSWITH, ENDSWITH or LIKE on a secret's field (FIX-248,
 * FIX-118's S4), glued to the operator or after white space, as an encoded query writes it: masked, whatever its length,
 * up to its term's `^`, a quote or the line's end (a backslash escape is read through), in a condition, a log line and a
 * JSON line's string. One pass: a match inside a value already taken is skipped.
 */
function operatorValues(text: string): string {
  if (!namesSecret(text) || !/CONTAIN|SAMEAS|STARTSWITH|ENDSWITH|LIKE/.test(text)) return text;
  const spans: Array<[number, number]> = [];
  let taken = 0;
  for (const match of text.matchAll(GLUED_OPERATOR)) {
    if (match.index < taken) continue;
    // The operators of FIX-118's list name a secret as any word does; the others only a secret's field (`u_tokensLIKEx` stays).
    if (!(/^(?:DOES|NSAMEAS|SAMEAS|CONTAINS)/.test(match[2] as string) ? namesSecret(match[1] as string) : isSecretName(match[1] as string))) continue;
    const start = match.index + match[0].length;
    const stop = operatorValueEnd(text, start);
    taken = stop;
    if (stop > start && !keptValue(text.slice(start, stop))) spans.push([start, stop]);
  }
  return replaceRanges(text, spans);
}

/** A sign that code has no use for outside a literal, a comment and a regular expression: where a reading of the text stops. */
const STRAY_SIGN = /[@#\\\u0080-\uffff]/;

/**
 * In a text too long to parse (MAX_PARSED), on a line that names a secret, the rest of the line after a stray sign is masked
 * whole (FIX-248, FIX-118's S2): the structure that a value is read by stops there, and a parse would have said so.
 */
function strayRests(text: string): string {
  if (text.length <= MAX_PARSED.script || !namesSecretEscaped(text)) return text;
  const spans: Array<[number, number]> = [];
  for (let start = 0; start < text.length;) {
    let end = text.indexOf("\n", start);
    if (end < 0) end = text.length;
    if (end > start && lineNames(text.slice(start, end))) {
      for (let i = start; i < end; i++) {
        const c = text[i] as string;
        if (c === '"' || c === "'" || c === "`") {
          const close = literalEnd(text, i, end);
          if (close < 0) break;
          i = close;
        } else if (c === "/" && text[i + 1] === "*") {
          const close = text.indexOf("*/", i + 2);
          if (close < 0 || close >= end) break;
          i = close + 1;
        } else if (c === "/" && text[i + 1] === "/") break;
        else if (STRAY_SIGN.test(c)) {
          const rest = text.slice(i + 1, end);
          if (rest.trim() !== "" && !keptValue(rest.trim())) spans.push([i + 1, end]);
          break;
        }
      }
    }
    start = end + 1;
  }
  return replaceRanges(text, spans);
}

/** A literal and `+` that may join literals: the text holds the two, in either order or with a marker for a literal. */
const JOINABLE = /["'`\]]\s*\+\s*["'`[]/;
const ANY_MARKER = /\[REDACTED:[a-z]+\]/;

/**
 * A literal joined by `+` to a masked one (FIX-207, FIX-118's open point): in a chain of literals joined by `+`, every literal
 * after one that holds a marker (a literal masked) is masked whole, as a
 * marker in place of its contents, whatever the reading that masked the first (`password="<a>"+"<digits>"` once `"<a>"` is
 * masked). The literals before it stay: they are the name a value follows (`'https://x?token=' + '<value>'`). One pass; it
 * reads the text that the other readings leave, for which it is merged in every round.
 */
function joinedLiterals(text: string): string {
  if (!text.includes("[REDACTED:")) return text;
  const spans: Array<[number, number]> = [];
  const unclosed = new Set<string>();
  let masked = false;
  /** After an element: "after", then "plus" once the `+` of a join was read. */
  let state: "none" | "after" | "plus" = "none";
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (c === " " || c === "\t" || c === "\r" || c === "\n") continue;
    let element: [number, number] | undefined;
    let stop = i;
    if (c === '"' || c === "'" || c === "`") {
      const end = unclosed.has(c) ? -1 : literalEnd(text, i, text.length);
      if (end < 0) {
        unclosed.add(c);
        masked = false;
        state = "none";
        continue;
      }
      element = [i + 1, end];
      stop = end;
    }
    if (element !== undefined) {
      if (state !== "plus") masked = false;
      const content = text.slice(element[0], element[1]);
      if (masked && !keptLiteral(content)) spans.push(element);
      else if (ANY_MARKER.test(content)) masked = true;
      state = "after";
      i = stop;
      continue;
    }
    if (c === "+" && state === "after" && text[i + 1] !== "+" && text[i + 1] !== "=") state = "plus";
    else {
      masked = false;
      state = "none";
    }
  }
  return replaceRanges(text, spans);
}

/** `text` with each of the ranges, which may overlap, one marker. */
function replaceRanges(text: string, ranges: Array<[number, number]>): string {
  if (ranges.length === 0) return text;
  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let out = "";
  let copied = 0;
  for (const [start, stop] of ranges) {
    if (stop <= copied && start < copied) continue;
    if (start > copied) out += text.slice(copied, start);
    out += MARKER;
    copied = Math.max(copied, stop);
  }
  return out + text.slice(copied);
}

/** A run of text as the reading of a person's text takes it (broken.ts RUN). */
const SHAPE_RUN = /\[REDACTED:[a-z]+\]|[^\s"'`()[\]{};,<>=!&|:?^#\\]+/g;
/** The field and the operator that an encoded query's term puts before its value with no separator (`u_tokenLIKE…`). */
const TERM_PREFIX = new RegExp(
  `^(?:(?:OR|NQ|EQ)?[a-z][a-z0-9_.]*)?(?:${QUERY_OPERATORS.filter((operator) => /^[A-Z]/.test(operator))
    .map(escapeRegex)
    .join("|")})(?=[\\w$+/-])`,
);
/** One run read by its shape: what stands after a query term's field and operator is judged, the field and the operator stay. */
function shapedRun(run: string): string {
  if (isMarker(run)) return run;
  const prefix = TERM_PREFIX.exec(run)?.[0] ?? "";
  const rest = run.slice(prefix.length);
  // A run that is a URL or a path (`@host/v1/token/<value>/items`) is judged word by word, so that its host and its path stay.
  const random = (part: string): string => maskRandom(part, { n: 0 });
  const judged = /[/@]/.test(rest) ? rest.replace(/[A-Za-z0-9_$]+/g, random) : random(rest);
  return prefix + judged.replace(HIGH_ENTROPY_RUN, (part) => (fieldName(part) || maskUrl(part) === part ? part : MARKER));
}

const COMMIT_ID = /^[0-9a-f]{40}$/;
/** The word `commit` at the end of what stands before a run, then white space, and maybe a `:` or `#`. */
const COMMIT_BEFORE = /(?:^|[^\w$])commit[ \t]{0,4}[:#]?[ \t]{0,4}$/i;
/** A 40-hex run after the word `commit` (`deployed commit 3f2a…`): a commit id, which FIX-148's shapes no longer mask in a literal that names no secret (FIX-241). */
function commitId(content: string, run: string, at: number): boolean {
  if (!narrowRead || !COMMIT_ID.test(run)) return false;
  const from = Math.max(0, at - 24);
  const before = content.slice(from, at);
  const match = COMMIT_BEFORE.exec(before);
  // A window that starts inside a longer word (`recommit`) is no `commit` at the text's start.
  return match !== null && (match.index > 0 || /^[^\w$]/.test(match[0]) || from === 0);
}

/**
 * Every literal read by FIX-157's shapes, whatever names stand around it (FIX-148): a run that no program's names are like
 * (maskRandom) and a run of 20 or more characters that url.highEntropy judges, unless it is a field's name or a sys_id.
 */
function literalShapes(text: string): string {
  let out = "";
  let copied = 0;
  // A quote that closes nothing (`literalEnd` -1) leaves every later one of its kind closing nothing: the scan is not repeated.
  const unclosed = new Set<string>();
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c !== '"' && c !== "'" && c !== "`") continue;
    if (unclosed.has(c)) continue;
    const end = literalEnd(text, i, text.length);
    if (end < 0) {
      unclosed.add(c);
      continue;
    }
    const content = text.slice(i + 1, end);
    // Whether the literal names a secret is read once, and only for a literal that holds a commit id: one pass over it.
    let names: boolean | undefined;
    const kept = (run: string, at: number): boolean => commitId(content, run, at) && !(names ??= namesSecret(content));
    const masked = content.replace(SHAPE_RUN, (run: string, at: number) => (kept(run, at) ? run : shapedRun(run)));
    if (masked !== content) {
      out += text.slice(copied, i + 1) + masked;
      copied = end;
    }
    i = end;
  }
  return copied === 0 ? text : out + text.slice(copied);
}

/**
 * True where a journal script as written is read the third way in the merge's first round (maskScript): it holds a literal
 * that starts as a query's term, and it parses. Of a script that does not, the first reading is the outline, which hides
 * every such value already, and read as code without it the third reading can fail to settle, which makes the whole script
 * one marker (FIX-144). Read again (FIX-119) and in the later rounds, a text is read the third way wherever it holds such a
 * literal, so a line prints with the readings it was written with.
 */
const thirdReading = (script: string): boolean => holdsLiteral(script) && !brokenScript(script);
/** True for a function whose arguments are the value itself, or joined to it, and name no property (also in code.ts). */
export const takesValue = (name: string): boolean => name === "concat" || SAME_ARGUMENT.has(name);

/**
 * The rest of a value from `at`, within SCAN_MAX characters: a chain of operands (a quoted
 * literal, a number, or a path with its calls, indexes and members) joined by `+`, `||`, `??`,
 * `?` and `:`, the arguments of its calls split by `,`. Its quoted literals are masked
 * (`current.u_x + "…"`, `gs.getProperty('x.y') || "…"`, the default of
 * `gs.getProperty('x.y', "…")`) except the first operand of a call or an index, which names a
 * property or a field (`gs.getProperty('x_acme.token.name')`, `map['key']`), but not of a function
 * that takes the value itself (takesValue: `'…'.concat("…")`, `base64Encode("…")`). After a comparison
 * (`compared`) the value binds tighter than `?`, `||` and `??`: outside brackets they end it, so
 * the branches in `a == "…" ? "x" : "y"` stay; after an assignment they are part of the value.
 * `code`: the chain starts with an operand, a value that is code; else with the join after a
 * literal. Returns where the tokenizer goes on: where the chain ends, or at the last name in it
 * when the chain ends right after one, so that a comparison there
 * (`foo(current.u_token == "…")`) is still read. In FIX-145's reading (Count.compound), after an
 * assignment: a ternary whose condition holds no secret-named operand, whatever else it is
 * (`x != null && x != '' ? x : "…"`, `k in o ? …`), has every literal of its branches masked, a
 * call's first argument and the elements of an array or the values of an object there too
 * (`x ? fn("…") : ["…"]`); the chain reads on over a condition it cannot read itself to the `?`
 * (ternaryAhead).
 */
function maskValueChain(
  text: string,
  at: number,
  end: number,
  code: boolean,
  compared: boolean,
  count: Count,
  replace: Replace,
  groups = 0,
  groupsSecret = false,
): number {
  const stop = Math.min(end, at + SCAN_MAX);
  /** The brackets the value opened before `at` with its first operand, which a ternary's condition may close (FIX-145). */
  let outer = groups;
  /** FIX-145's reading of a ternary in a value after an assignment. */
  const wide = count.compound === true && !compared;
  /** Per open call, index or group: the bracket that closes it, and true until its first operand is read (a name, which stays). */
  const closers: string[] = [];
  const first: boolean[] = [];
  /**
   * Per depth, the chain's own and its open brackets' (FIX-145): whether the operands read since the last `,`, `?` or `:`
   * there hold a secret-named one, and whether those since the bracket opened do.
   */
  const segment: boolean[] = [false];
  const group: boolean[] = [false];
  /** The ternaries whose branches are masked whole (FIX-145): the depth of each one's `?` and the count of ternaries after it. */
  const branches: Array<{ depth: number; level: number }> = [];
  let ternary = 0;
  /** True while a ternary's branches are read whose condition holds no secret-named operand. */
  const inBranch = (): boolean => {
    for (let top = branches.at(-1); top !== undefined && (closers.length < top.depth || ternary < top.level - 1); top = branches.at(-1)) branches.pop();
    return branches.length > 0;
  };
  const open = (closer: string, firstArgument: boolean): void => {
    closers.push(closer);
    // In a ternary's branches a call's first argument is masked too.
    first.push(firstArgument && !inBranch());
    segment.push(false);
    group.push(false);
  };
  /** Closes the innermost bracket with `c`; false when `c` does not close it, which ends the chain. */
  const close = (c: string): boolean => {
    if (closers[closers.length - 1] !== c) return false;
    closers.pop();
    first.pop();
    segment.pop();
    if (group.pop() === true) segment[segment.length - 1] = group[group.length - 1] = true;
    return true;
  };
  const secretOperand = (): void => {
    segment[segment.length - 1] = group[group.length - 1] = true;
  };
  let operand = code;
  /** True for the operand after a comparison in the chain (FIX-145). */
  let compares = false;
  let name: number | undefined;
  /** The path read last, while it is the operand a call may follow. */
  let callee: string | undefined;
  let p = at;
  /** Where the first `:` that is no marker's stands after the `?` read last, or `stop`: each character is looked at once. */
  let colon = at;
  /** A ternary's `?` read: its branches are masked whole where its condition holds no secret-named operand (FIX-145). */
  const question = (): void => {
    ternary++;
    if (!wide || segment[segment.length - 1]) return;
    if (colon <= p) {
      colon = p + 1;
      while (colon < stop && (text[colon] !== ":" || text.startsWith("[REDACTED", colon - 9))) colon++;
    }
    if (colon < stop) branches.push({ depth: closers.length, level: ternary });
  };
  /** On over a condition the chain cannot read to its ternary's `?`, read as such, where ternaryAhead finds one (FIX-145). */
  const ahead = (): boolean => {
    if (!wide) return false;
    const found = ternaryAhead(text, p, stop, closers, segment, group, outer, groupsSecret);
    if (found === undefined) return false;
    while (closers.length > found.depth) close(closers[closers.length - 1] as string);
    outer = found.outer;
    p = found.at;
    question();
    segment[segment.length - 1] = false;
    p++;
    operand = true;
    name = undefined;
    callee = undefined;
    compares = false;
    return true;
  };
  for (;;) {
    p = skipSpace(text, p, stop);
    if (p >= stop) return name ?? p;
    const c = text[p] as string;
    if (operand) {
      const delimiter = delimiterAt(text, p);
      const path = delimiter ? undefined : MEMBER_PATH.exec(text.slice(p, stop))?.[0];
      if (count.compound === true && path !== undefined && /\s/.test(text[p + path.length] ?? "") && beforeOperand(text, p + path.length, stop, path)) {
        p += path.length;
        continue;
      }
      const number = delimiter || path ? undefined : /^\d+(?:\.\d+)?/.exec(text.slice(p, Math.min(stop, p + 32)))?.[0];
      name = undefined;
      // The first operand of a call or an index names a property or a field, and a compared one is no value; any other one is.
      const argument = !compares && first[first.length - 1] === true && c !== ")" && c !== "]";
      if (argument) first[first.length - 1] = false;
      const named = argument || compares;
      compares = false;
      callee = path;
      if (delimiter) {
        const literal = literalAt(text, p, stop, delimiter);
        if (!literal) return p;
        const value = text.slice(literal.start, literal.end);
        // An object's key in a ternary's branch (`{ "k": … }`) names its value, as a call's first argument does (FIX-145).
        const key = closers[closers.length - 1] === "}" && text[skipSpace(text, literal.end + delimiter.length, stop)] === ":";
        if (wide && namesSecret(value)) secretOperand();
        if (!named && !key && !keptValue(value) && !NOT_SECRET.has(value) && !(count.queries === true && wholeRead && keptByNarrowing(text, p, value, false))) {
          count.n++;
          replace(literal.start, literal.end, MARKER);
        } else if (named && count.queries === true && (QUERY_TERM.test(value) || (logTextRead && LOG_TEXT.test(value)) || wholeRead)) {
          // Only in the merge's third reading: a first argument that is an encoded query is masked as one
          // (`token = gr.addEncodedQuery('u_token=…^active=true')`), where the chain keeps it as a field's name;
          // one that reads as a log line's text (`gs.info('pwd: …')`) is masked as that (FIX-146).
          let masked = QUERY_TERM.test(value) ? maskEncodedQuery(value, count) : value;
          if (masked === value && LOG_TEXT.test(value)) {
            const line = maskLogLine(value);
            count.n += line.count;
            masked = line.value;
          }
          if (
            masked === value &&
            wholeRead &&
            !keptValue(value) &&
            !NOT_SECRET.has(value) &&
            unplacedText(value) &&
            !keptByNarrowing(text, p, value, argument)
          ) {
            count.n++;
            masked = MARKER;
          }
          if (masked !== value) replace(literal.start, literal.end, masked);
        }
        p = literal.end + delimiter.length;
      } else if (path) {
        if (wide && isSecretName(path)) secretOperand();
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
      } else if ((c === ")" || c === "]" || c === "}") && close(c)) {
        // An empty call: `getToken()`.
        p++;
      } else if ((c === "[" || c === "{") && inBranch()) {
        // An array or an object in a ternary's branch, whose literals are masked (FIX-145).
        open(c === "[" ? "]" : "}", false);
        p++;
        continue;
      } else if (ahead()) continue;
      else return p;
      operand = false;
      continue;
    }
    // After an operand: a call, an index, a member, a closing bracket or a join.
    if (c === "(" || c === "[") {
      open(c === "(" ? ")" : "]", c === "[" || callee === undefined || !takesValue(callee.slice(callee.lastIndexOf(".") + 1)));
      callee = undefined;
      p++;
      operand = true;
      name = undefined;
      continue;
    }
    if (c === ")" || c === "]" || (c === "}" && closers[closers.length - 1] === "}")) {
      if (!close(c)) {
        // Where the value opened the bracket before the chain, a ternary's condition may end in it (FIX-145).
        if (ahead()) continue;
        return name ?? p;
      }
      p++;
      name = undefined;
      continue;
    }
    const member = c === "." ? 1 : c === "?" && text[p + 1] === "." ? 2 : 0;
    let join = member;
    if (!member) {
      const looser = text.startsWith("||", p) || text.startsWith("??", p) || c === "?" || (c === ":" && ternary > 0);
      if (looser && compared && closers.length === 0) return name ?? p;
      // In FIX-145's reading `||=` and `??=` are compound assignments, which end the value as `+=` does: no join.
      if (count.compound === true && (text.startsWith("||=", p) || text.startsWith("??=", p))) join = 0;
      else if (text.startsWith("||", p) || text.startsWith("??", p)) join = 2;
      else if (c === "+" && text[p + 1] !== "+" && text[p + 1] !== "=") join = 1;
      else if (c === "?") {
        question();
        join = 1;
      } else if (c === ":" && closers[closers.length - 1] === "}") join = 1;
      else if (c === ":" && ternary > 0) {
        ternary--;
        join = 1;
      } else if (c === "," && first.length > 0) join = 1;
      else if (count.compound === true && !compared && closers.length === 0 && (name === undefined || !isSecretName(callee ?? ""))) {
        // A comparison before a ternary's branches: `typeof x === 'undefined' ? '…' : y`. One with a secret-named operand
        // on its left, or one whose operand names a secret, is the tokenizer's to read (`x ? current.u_token == '…' : y`).
        const comparison = CHAIN_COMPARISONS.find((op) => text.startsWith(op, p) && text[p + op.length] !== "=");
        if (comparison !== undefined && beforeTernary(text, p + comparison.length, stop)) {
          join = comparison.length;
          compares = true;
        }
      }
      // A ternary's branch, an argument and an object's member each start what a ternary's condition may be.
      if (join > 0 && (c === "?" || c === ":" || c === ",")) segment[segment.length - 1] = false;
    }
    if (!join) {
      if (ahead()) continue;
      return name ?? p;
    }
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

/** Where the argument `index` (1-based) of a call whose `(` is at `open` starts, within SCAN_MAX characters; undefined when the call has none. */
function callArgument(text: string, open: number, end: number, index: number): number | undefined {
  const stop = Math.min(end, open + SCAN_MAX);
  let p = open + 1;
  for (let arg = 1; p < stop; arg++) {
    p = skipSpace(text, p, stop);
    if (arg === index) return p;
    // Skip one argument: a quoted literal or anything up to the next comma at depth 0.
    let depth = 0;
    for (; p < stop; p++) {
      const c = text[p] as string;
      const delimiter = c === "\\" || QUOTES.includes(c) ? delimiterAt(text, p) : undefined;
      if (delimiter !== undefined) {
        const quoted = literalAt(text, p, stop, delimiter);
        if (!quoted) return undefined;
        p = quoted.end + delimiter.length - 1;
      } else if (c === "/" && text[p + 1] === "*") {
        // A comment holds no argument, whatever commas it has (`"svc" /* u, p */`; FIX-249).
        const close = text.indexOf("*/", p + 2);
        if (close < 0 || close >= stop) return undefined;
        p = close + 1;
      } else if (c === "/" && text[p + 1] === "/" && /\s/.test(text[p - 1] ?? " ")) {
        const eol = text.slice(p, stop).search(/[\r\n]/);
        if (eol < 0) return undefined;
        p += eol;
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

/** A secret-named operand (see operand). */
interface Operand {
  /** Where its operator may start. */
  k: number;
  /** A quoted name (`"api_key"`): `>` and `<` after it are no comparison. */
  quoted: boolean;
  /** `,` may be its operator: a quoted name that opens a call's arguments or a pair (`setRequestHeader("X-API-Key", "…")`). */
  comma?: "call" | "pair";
  /** The `(` of the call whose first argument the quoted name is (`gs.getProperty('x.api_key', '')`): the call's value may be compared. */
  call?: number;
  /** The operator read already, right before `k`: a URL's marker took it with the name (`…/key/<value>u_token=` masked whole). */
  operator?: string;
  /** The URL's marker took the start of the value too (Took.value): the value goes on right at `k`, glued to it. */
  inside?: boolean;
}

/**
 * The name at [i, j) as a secret-named operand, and where its operator may start: the name itself
 * (`password`, `"api_key"`, `\"client_secret\"`) or its value read by a method
 * (`current.u_token.toString()`), then its suffixes (OPERAND_SUFFIX: `.trim()`, `+ ''`, the `)` of
 * `String(current.u_api_key)`). `comma`: a quoted name without suffixes, whose operator may be `,`
 * (`setRequestHeader("X-API-Key", "…")`). Undefined when the name is no secret.
 */
function operand(text: string, start: number, i: number, j: number, end: number): Operand | undefined {
  const name = text.slice(i, j);
  let k = j;
  /** Where the quoted name's opening delimiter starts; -1 for a name without one. */
  let opened = -1;
  const credential = !isSecretName(name) && isCredentialKey(name) && nameDelimiter(text, i, j) !== undefined;
  if (credential || isSecretName(name)) {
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
  const quoted = opened >= 0;
  if (!quoted || k !== named) return { k, quoted };
  // `,` is an operator only after a quoted name that opens a call's arguments or a pair, never after a name in a list of names.
  let before = opened - 1;
  while (before >= start && opened - before <= SPACE_MAX && isSpace(text[before])) before--;
  const bracket = before >= start ? text[before] : undefined;
  // A property named by a quoted index (`x['password'] = '…'`) is read as a dotted one is (FIX-212): its operator follows the `]`.
  if (bracket === "[") {
    const close = skipSpace(text, named, end);
    if (text[close] === "]") return { k: close + 1, quoted };
  }
  return bracket === "(" ? { k, quoted, comma: "call", call: before } : bracket === "[" ? { k, quoted, comma: "pair" } : { k, quoted };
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
 * `>` and `<` compare only after a bare name (the name at `i`, the operator at `at`): never after
 * a quoted one, in a tag (`<token>`, `</token>`), in a shift (`>>`, `<<`) or before `/` and `!`.
 */
function bareComparison(text: string, i: number, at: number, operator: string, quoted: boolean): boolean {
  if (operator !== ">" && operator !== "<") return true;
  const next = text[at + 1];
  if (quoted || next === operator) return false;
  return operator === ">" ? text[i - 1] !== "<" && !(text[i - 1] === "/" && text[i - 2] === "<") : next !== "/" && next !== "!";
}

/** A field name's characters in an encoded query (`u_ref.u_token`). */
const fieldChar = (code: number): boolean => (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 95 || code === 46;

/**
 * The field and operator of an encoded-query term in the identifier run at [i, j), whatever the field
 * names: a field in lower case (after `OR` or `NQ`) with an operator glued to it, in capitals inside
 * the run (`LIKE`, `STARTSWITH`, `IN`, `NOT IN`, …; `word`) or a sign right after it (`=`, `!=`,
 * `>=`, …; `=` and `!=` with the `=` glued after them, a comparison: `password=='…'`); undefined
 * otherwise.
 */
function termShapeAt(text: string, i: number, j: number): { field: number; at: number; operator: string; word: boolean } | undefined {
  let field = i;
  if ((text.startsWith("OR", i) || text.startsWith("NQ", i)) && fieldChar(text.charCodeAt(i + 2))) field = i + 2;
  let p = field;
  while (p < j && fieldChar(text.charCodeAt(p))) p++;
  if (p === field) return undefined;
  const word = p < j;
  let operator = QUERY_OPERATORS.find((op) => text.startsWith(op, p) && word === /^[A-Z]/.test(op));
  if (operator === "=" || operator === "!=") while (operator.length < 3 && text[p + operator.length] === "=") operator += "=";
  return operator === undefined ? undefined : { field, at: p, operator, word };
}

/**
 * An encoded-query term in the identifier run at [i, j) (`addEncodedQuery("u_tokenLIKE…^active=true")`,
 * a log line; see termShapeAt): where its value starts, when the field is secret-named and the
 * operator takes a value that names no other field (`SAMEAS`, `GT_FIELD`, …); undefined otherwise.
 */
function queryTermAt(text: string, i: number, j: number): { value: number; word: boolean } | undefined {
  const term = termShapeAt(text, i, j);
  if (term === undefined || FIELD_VALUE_OPERATORS.has(term.operator) || NO_VALUE_OPERATORS.has(term.operator)) return undefined;
  return isSecretName(text.slice(term.field, term.at)) ? { value: term.at + term.operator.length, word: term.word } : undefined;
}

/**
 * Where the value of an encoded-query term outside a string literal ends: at its term's `^` (`^^`
 * is a caret), or where an unquoted value of the mode ends; a `,` and the spaces after it go on to
 * the next element of a list (`u_tokenINa, b`), and a marker is read whole.
 */
function termValueEnd(text: string, at: number, end: number, mode: ValueMode): number {
  const stop = mode === "code" ? CODE_VALUE_END : DATA_VALUE_END;
  let p = at;
  while (p < end) {
    const c = text[p] as string;
    if (c === "^") {
      if (text[p + 1] !== "^") return p;
      p += 2;
      continue;
    }
    if (c === ",") {
      p++;
      while (text[p] === " " || text[p] === "\t") p++;
      continue;
    }
    const marker = c === "[" ? MARKER_AT.exec(text.slice(p, Math.min(end, p + 32)))?.[0] : undefined;
    if (marker) {
      p += marker.length;
      continue;
    }
    if (stop.test(c)) return p;
    p++;
  }
  return p;
}

/**
 * Where the unquoted value of an encoded-query term with a sign (`u_token=a,b`) ends outside a string
 * literal, from `at`, where an unquoted value of the mode ended: a `,` that neither white space nor
 * another end of the value follows goes on to the next part, a marker read whole.
 */
function signTermValueEnd(text: string, at: number, end: number, mode: ValueMode): number {
  const stop = mode === "code" ? CODE_VALUE_END : DATA_VALUE_END;
  let p = at;
  while (text[p] === "," && p + 1 < end && !stop.test(text[p + 1] as string)) {
    p++;
    const marker = MARKER_AT.exec(text.slice(p, Math.min(end, p + 32)))?.[0];
    if (marker) p += marker.length;
    else while (p < end && !stop.test(text[p] as string)) p++;
  }
  return p;
}

/** True when the quote at `at` can open a string literal: at the start of the text, or after white space or one of `(,=:+[{?!|&;`. */
const opensLiteral = (text: string, start: number, at: number): boolean => at <= start || /[\s(,=:+[{?!|&;]/.test(text[at - 1] as string);

/** Keywords after which a `/` starts a regular expression, not a division (`return /x/`). */
const REGEX_KEYWORDS = new Set(["return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "instanceof", "yield", "await"]);

/** True when a `/` at `at` can start a regular-expression literal: where a value can start (after one of `(,=:[!&|?{};+-*%<>~^` or such a keyword, or at the start; never after `++` or `--`). */
function regexCanStart(text: string, start: number, at: number): boolean {
  let p = at - 1;
  while (p >= start && at - p <= SPACE_MAX && isSpace(text[p])) p--;
  if (p < start) return true;
  if ((text[p] === "+" || text[p] === "-") && text[p - 1] === text[p]) return false;
  if ("(,=:[!&|?{};+-*%<>~^".includes(text[p] as string)) return true;
  let q = p;
  while (q >= start && p - q < 10 && identChar(text.charCodeAt(q))) q--;
  return q < p && REGEX_KEYWORDS.has(text.slice(q + 1, p + 1));
}

/**
 * The regular-expression literal whose `/` is at `at`: where its scan stopped, right after its
 * closing `/` (`closed`) on the same line within SCAN_MAX characters (a `/` in a class `[…]` or
 * after a backslash does not close it), or at the line break or the limit where it gave up.
 */
function regexEnd(text: string, at: number, end: number): { at: number; closed: boolean } {
  const stop = Math.min(end, at + SCAN_MAX);
  let inClass = false;
  for (let p = at + 1; p < stop; p++) {
    const c = text[p];
    if (c === "\\") p++;
    else if (c === "\n" || c === "\r") return { at: p, closed: false };
    else if (inClass) inClass = c !== "]";
    else if (c === "[") inClass = true;
    else if (c === "/") return { at: p + 1, closed: true };
  }
  return { at: stop, closed: false };
}

/**
 * Where the value of an encoded-query term inside a string literal ends: at its term's `^` (`^^` is a
 * caret), a closing quote, one of `quotes` (`closed`; a backslash escapes the next character), or the
 * end of the line.
 */
function literalValueEnd(text: string, at: number, end: number, quotes: string): { end: number; closed: boolean } {
  for (let p = at; p < end; p++) {
    const c = text[p] as string;
    if (c === "\\") p++;
    else if (quotes.includes(c)) return { end: p, closed: true };
    else if (c === "\n" || c === "\r") return { end: p, closed: false };
    else if (c === "^") {
      if (text[p + 1] !== "^") return { end: p, closed: false };
      p++;
    }
  }
  return { end, closed: false };
}

/** `value` with each of its `,` or `@` parts masked on its own, outside `${…}` placeholders; the white space around a part stays, as do empty parts, placeholders and markers. */
function maskedParts(value: string, count: Count): string {
  const find = outsideFinder(value);
  let out = "";
  let start = 0;
  for (;;) {
    const at = find("@,", start);
    const part = value.slice(start, at < 0 ? value.length : at);
    const core = part.trim();
    if (core === "" || keptValue(core)) out += part;
    else {
      const lead = part.length - part.trimStart().length;
      count.n++;
      out += `${part.slice(0, lead)}${MARKER}${part.slice(lead + core.length)}`;
    }
    if (at < 0) return out;
    out += value[at];
    start = at + 1;
  }
}

/** A plain quoted literal (its content) or a number at `at`, before `end`; undefined otherwise. */
function leftLiteral(text: string, at: number, end: number): { start: number; end: number; next: number; quoted: boolean } | undefined {
  const c = text[at];
  if (at >= end || c === undefined) return undefined;
  if (QUOTES.includes(c)) {
    const literal = quotedAt(text, at, end);
    return literal && { ...literal, next: literal.end + 1, quoted: true };
  }
  const digit = (p: number): boolean => text.charCodeAt(p) >= 48 && text.charCodeAt(p) <= 57;
  let p = at;
  while (p < end && digit(p)) p++;
  if (p > at && text[p] === "." && digit(p + 1)) for (p++; p < end && digit(p);) p++;
  return p > at && !identChar(text.charCodeAt(p)) ? { start: at, end: p, next: p, quoted: false } : undefined;
}

/**
 * The secret name of the operand at `at`, when it is one: a secret-named name (`current.u_token`),
 * its value read by a method (`current.u_token.toString()`), a quoted secret name, or one of these
 * as the first argument of a call or an index, within SUFFIX_MAX of them
 * (`current.getValue('u_token')`, `gs.getProperty('x.api_key', '')`, `String(current.u_api_key)`).
 * Undefined otherwise; a type check (`typeof current.u_token`) compares no value.
 */
function secretOperandAt(text: string, at: number, end: number): string | undefined {
  let p = at;
  for (let depth = 0; depth <= SUFFIX_MAX; depth++) {
    p = skipSpace(text, p, end);
    const c = text[p];
    if (p >= end || c === undefined) return undefined;
    if (c === "(") {
      p++;
      continue;
    }
    if (QUOTES.includes(c)) {
      const quoted = quotedAt(text, p, Math.min(end, p + 130));
      const name = quoted ? text.slice(quoted.start, quoted.end) : "";
      return isSecretName(name) ? name : undefined;
    }
    let r = p;
    while (r < end && r - p < 256 && identChar(text.charCodeAt(r))) r++;
    const name = text.slice(p, r);
    if (name === "" || name === "typeof") return undefined;
    if (isSecretName(name)) return name;
    const method = VALUE_METHOD.exec(name);
    if (method && isSecretName(name.slice(0, method.index))) return name.slice(0, method.index);
    const next = skipSpace(text, r, end);
    if (text[next] !== "(" && text[next] !== "[") return undefined;
    p = next + 1;
  }
  return undefined;
}

/**
 * The tokenizer over `text` between `start` and `end`: after a secret-named operand (see operand)
 * that is not a type check, any white space, an operator (`=`, `==`, `===`, `!=`, `!==`, `<>`,
 * `>=`, `<=`, `>`, `<`, `:=`, `:`; SQL's `LIKE`, `IN`, `NOT LIKE` and `NOT IN` after white space;
 * `,` after a quoted name that opens a call's arguments or a pair, as in
 * `setRequestHeader("X-API-Key", "…")`), white space and a delimiter, the literal is masked, and so
 * are the literals joined to it, also after a kept one (maskValueChain), and every element of an
 * `IN` list; after a getter's call with more arguments also the value its call is compared with
 * (`gs.getProperty('x.api_key', '') == "…"`); in a condition also the quoted value the released
 * masking left after its marker on `==` (releasedLeftover). A literal compared with such an
 * operand from its left is masked too (`'…' == current.u_token`), as is the value of an
 * encoded-query term on a secret-named field inside text, whatever its operator
 * (`u_tokenLIKE…`, `u_tokenIN…, …`): in a string literal (enclosingQuote; a quote glued to a term
 * opens one where none is open, and inside one of the other kind leaves the read as it is, the
 * term's value ending where that literal does; in a skipped comment a term after `^` is read as
 * one in a literal) up to the term's `^` or the literal's end, and on into a literal joined by
 * `+` (maskLiteralValue), or, where its own quote opens the value, that literal and the list after
 * it (maskQuotedValue); outside one up to where an unquoted value ends, over a list's `,` and the
 * spaces after it, with a sign over a `,` that no white space follows (signTermValueEnd), a quoted
 * one as its literals. A value that took the secret-named name glued to it, a quoted name read as
 * a value and a marker followed by an operator are read as names (namedValue). A
 * known operator literal is no value (`addQuery("u_token", "CONTAINS", "…")`), nor in a query
 * builder's call any other quoted word in capitals before a third argument; after a call's value
 * the literals in its later arguments are masked too, also joined ones (maskLaterArguments). An
 * unquoted value that is code (isCode) stays, as do `[object …]` and, in free text, a count of at
 * most three digits after a bare `pass`. In a query term an unquoted value runs to the end of the
 * term.
 */
function maskPairs(text: string, start: number, end: number, mode: ValueMode, count: Count, named?: ReadonlyMap<number, Took>): string {
  const operators = count.compound === true ? COMPOUND_OPERATORS : OPERATORS;
  let out = "";
  let copied = start;
  const replace: Replace = (from, to, value) => {
    // Reading goes on inside a value masked already (maskLiteralValue): what is masked stays masked, and a value that
    // runs on past it is masked from there whole.
    if (to <= copied) return;
    out += from < copied ? MARKER : text.slice(copied, from) + value;
    copied = to;
  };
  const query = mode === "query";

  /**
   * How far enclosingQuote has read, the quote of the string literal open there, and the comment or
   * regular expression it skipped last, [skipFrom, skipped).
   */
  let scanned = start;
  let openQuote: string | undefined;
  let skipFrom = start;
  let skipped = start;
  /** False once no `*` `/` closes a block comment after where one was looked for. */
  let blockCloses = true;
  /** What the scans for a regular expression's end may still read together: twice the text, so that `(/[` repeated stays linear; then a `/` starts none. */
  let regexBudget = 2 * (end - start) + SCAN_MAX;
  /**
   * Where the comment or regular-expression literal at `at` (a `/`) ends, in a condition (code):
   * `//` to the end of the line (not after `:`, as in `https://`), `/*` to its `*` `/`, a regular
   * expression where a value can start to its closing `/` on the same line within SCAN_MAX
   * characters (regexEnd); `at` when none starts there.
   */
  const skipEnd = (at: number): number => {
    const next = text[at + 1];
    if (next === "/") return text[at - 1] === ":" ? at : lineEnd(text, at, end);
    if (next === "*") {
      const close = blockCloses ? text.indexOf("*/", at + 2) : -1;
      if (close >= 0 && close + 2 <= end) return close + 2;
      blockCloses = false;
      return at;
    }
    if (regexBudget <= 0 || !regexCanStart(text, start, at)) return at;
    const regex = regexEnd(text, at, end);
    regexBudget -= regex.at - at;
    return regex.closed ? regex.at : at;
  };
  /** Where the comment or regular expression that the scan skipped last ends its text: before its `*` `/` or closing `/`. */
  const skippedTextEnd = (): number => (text[skipFrom + 1] === "/" ? skipped : text[skipFrom + 1] === "*" ? skipped - 2 : skipped - 1);
  /**
   * The quote of the string literal that `at` stands in, by one forward scan that each call carries
   * on (terms come in order): a quote that no backslash escapes opens a literal where one can open
   * (opensLiteral), only a quote of the same kind closes it (an apostrophe inside `"…"`, or `"x"`
   * inside `'…'`, is text), and a line break ends a `'` or `"` literal; in a condition the scan skips
   * comments and regular expressions, whose quotes open nothing (`/['"]/`, `// it's`). Undefined
   * outside a literal.
   */
  const enclosingQuote = (at: number): string | undefined => {
    while (scanned < at) {
      const c = text[scanned] as string;
      if (c === "\\") {
        scanned += 2;
        continue;
      }
      if (openQuote !== undefined) {
        if (c === openQuote || ((c === "\n" || c === "\r") && openQuote !== "`")) openQuote = undefined;
      } else if (c === "/" && mode === "code") {
        const skip = skipEnd(scanned);
        if (skip > scanned) {
          skipFrom = scanned;
          scanned = skipped = skip;
          continue;
        }
      } else if (QUOTES.includes(c) && opensLiteral(text, start, scanned)) openQuote = c;
      scanned++;
    }
    return openQuote;
  };
  /** How far commentQuote has read the comment the reading skipped last, from where, and the quote open there. */
  let commentFrom = -1;
  let commentScanned = start;
  let commentOpen: string | undefined;
  /**
   * The quote of the string literal that `p` stands in inside the comment the reading skipped last,
   * by the rules of enclosingQuote, read from the comment's start over its own quotes only: one
   * forward read per comment, which each call carries on.
   */
  const commentQuote = (p: number): string | undefined => {
    if (commentFrom !== skipFrom) {
      commentFrom = skipFrom;
      commentScanned = skipFrom + 2;
      commentOpen = undefined;
    }
    while (commentScanned < p) {
      const c = text[commentScanned] as string;
      if (c === "\\") {
        commentScanned += 2;
        continue;
      }
      if (commentOpen !== undefined) {
        if (c === commentOpen || ((c === "\n" || c === "\r") && commentOpen !== "`")) commentOpen = undefined;
      } else if (QUOTES.includes(c) && opensLiteral(text, skipFrom + 2, commentScanned)) commentOpen = c;
      commentScanned++;
    }
    return commentOpen;
  };
  /**
   * True when the quote at `p` ends the string a marker before it stands in: it closes the string
   * literal the reading has open there (enclosingQuote; in a comment the reading skipped, one that
   * the comment's own quotes open, commentQuote), and no letter, digit, `_` or `$` follows it
   * (`'https://h/x?api_key=[REDACTED:secret]' && …`), so it opens no literal glued to the marker.
   * Reads forward to `p`, so callers go in order.
   */
  const closesString = (p: number): boolean => {
    if (VALUE_START.test(text[p + 1] ?? "")) return false;
    const around = enclosingQuote(p);
    const commented = p >= skipFrom && p < skipped && (text[skipFrom + 1] === "/" || text[skipFrom + 1] === "*");
    return (commented ? commentQuote(p) : around) === text[p];
  };

  /** The last answer of codeFollows, by where it read from: a term read as a name asks again at the same quote. */
  let followsAt = -1;
  let followsResult = false;
  const follows = (at: number): boolean => {
    if (at !== followsAt) {
      followsAt = at;
      followsResult = codeFollows(text, at, end, mode);
    }
    return followsResult;
  };

  /**
   * The last end literalValueEnd found for each kind of closing quote and limit, and where its scan
   * began: a value that starts inside it ends there too (a term's value never starts after a
   * backslash), so reading on inside a masked value (maskLiteralValue) scans each part once.
   */
  const valueEnds = new Map<string, { from: number; end: number; closed: boolean }>();
  const valueEnd = (at: number, quotes: string, limit: number): { end: number; closed: boolean } => {
    const key = `${quotes}${limit}`;
    const last = valueEnds.get(key);
    if (last !== undefined && at >= last.from && at <= last.end) return last;
    const found = { from: at, ...literalValueEnd(text, at, limit, quotes) };
    valueEnds.set(key, found);
    return found;
  };
  /** How far literalName has read: each part of the text is read for such a word once. */
  let literalNamesRead = start;
  /**
   * Where a word starts in [from, to), a term's value in a string literal, that ends in a
   * secret-named name with an operator after it inside the value (`'u_tokenLIKEtoken == '…'`, with
   * a quote of the string's own kind inside it: its "closing" quote then opens the compared
   * literal); undefined when there is none, or the part was read for it already.
   */
  const literalName = (from: number, to: number): number | undefined => {
    let p = Math.max(from, literalNamesRead);
    literalNamesRead = Math.max(literalNamesRead, to);
    while (p < to) {
      if (!identChar(text.charCodeAt(p))) {
        p++;
        continue;
      }
      let q = p;
      while (q < to && identChar(text.charCodeAt(q))) q++;
      const at = skipSpace(text, q, to);
      if (at < to && isSecretName(text.slice(Math.max(p, q - 64), q)) && operators.some((op) => text.startsWith(op, at))) return p;
      // A term with a word operator that ends the value, whose own quoted value the closing quote opens (`…u_tokenLIKE'…'`).
      const term = q === to ? queryTermAt(text, p, q) : undefined;
      if (term?.word === true && term.value === q) return p;
      p = q;
    }
    return undefined;
  };
  /**
   * The value of an encoded-query term from `at` inside a literal that one of `quotes` closes, masked
   * part by part up to the term's end (literalValueEnd) before `limit`; while the literal closes
   * first, the term goes on in a literal joined to it by `+` (`'u_tokenLIKE' + '…'`), JOIN_MAX of
   * them at most. Where scanning goes on: after the value, or at the first quote of another kind in
   * it, since then the quotes may pair wrongly (a prose apostrophe, a stray regular expression) and
   * the value may hold a comparison whose literal the "closing" quote opens (`"^u_passwordLIKE…" then
   * token == '…'`), at a word in it that is a secret-named name with an operator after it
   * (literalName), or at the start of a call whose `(` ends it (calledAt), whichever comes first. A
   * "closing" quote that a word follows opens a literal glued to the value, which the value runs on
   * into (`'bobu_token=u_note='…'`), JOIN_MAX of them at most.
   */
  const maskLiteralValue = (at: number, quotes: string, limit = end): number => {
    let from = at;
    let delimiter = quotes;
    let other: number | undefined;
    for (let n = 0; ; n++) {
      const value = valueEnd(from, delimiter, limit);
      const head = Math.max(from, copied);
      if (value.end > head) {
        const content = text.slice(head, value.end);
        if (!keptValue(content)) replace(head, value.end, maskedParts(content, count));
      }
      for (let q = from; other === undefined && q < value.end; q++) if (isQuote(text[q]) && !delimiter.includes(text[q] as string)) other = q;
      const named = literalName(from, value.end);
      if (named !== undefined && (other === undefined || named < other)) other = named;
      const call = value.closed ? calledAt(from, value.end) : undefined;
      if (call !== undefined && (other === undefined || call < other)) other = call;
      if (!value.closed) return other ?? value.end;
      // A "closing" quote that a value character follows opens a literal glued to the value instead, since valid code
      // never glues a closing quote to a word (`'bobu_token=u_note='…'`): the value goes on in that literal. After a
      // call's start it opens the call's first argument, which reading goes on to (calledAt).
      if (call === undefined && n < JOIN_MAX && value.end + 1 < limit && VALUE_START.test(text[value.end + 1] ?? "")) {
        from = value.end + 1;
        delimiter = text[value.end] as string;
        continue;
      }
      let p = skipSpace(text, value.end + 1, limit);
      if (n >= JOIN_MAX || text[p] !== "+" || text[p + 1] === "+" || text[p + 1] === "=") return other ?? value.end + 1;
      p = skipSpace(text, p + 1, limit);
      const next = text[p];
      if (p >= limit || next === undefined || !QUOTES.includes(next)) return other ?? value.end + 1;
      from = p + 1;
      delimiter = next;
    }
  };
  /**
   * Where the call starts whose `(` ends the value at [from, to): a call's start that the value took,
   * whose "closing" quote opens the call's first argument (`password=='r.setBasicAuth('u', '…')`,
   * `token == 'g_form.setValue('u_password', '…')`): its name, or the `(` where none stands before it
   * (a URL's marker took it). Reading goes on there, so that the call's arguments are read; undefined
   * when no `(` ends the value. The name is read for 256 characters at most.
   */
  const calledAt = (from: number, to: number): number | undefined => {
    let p = skipSpaceBack(text, from, to);
    if (p <= from || text[p - 1] !== "(") return undefined;
    const open = p - 1;
    p = skipSpaceBack(text, from, open);
    const nameEnd = p;
    while (p > from && nameEnd - p < 256 && identChar(text.charCodeAt(p - 1))) p--;
    return p < nameEnd ? p : open;
  };
  /**
   * True when the value at [from, to) holds a word that ends in a secret-named name, or is a marker,
   * and an operator follows that word (also after white space), inside the value or at `after`: a
   * value that took the name glued to it (`u_token=<value>token == '…'`, `u_token=a,btoken: '…'`;
   * masked, as the released masking stored it: `u_token=[REDACTED:secret] =[REDACTED:secret] '…'`),
   * a quoted name read as a value (`current.u_token LIKE "client_secret": "…"`), or what B-250's
   * reading of a string's end took (`… abc); var password = "…"`). Reading goes on at such a value,
   * where the word then reads as a name or a marker, so that its operator and value are read; not
   * inside a value read again (readAgain).
   */
  const namedValue = (from: number, to: number, after: number): boolean => {
    const operatorAt = (p: number): boolean => operators.some((op) => text.startsWith(op, p < to ? p : skipSpace(text, after, end)));
    const marker = MARKER_AT.exec(text.slice(from, Math.min(to, from + 32)))?.[0];
    // A marker followed by a call's `(`: a URL took the call's name, and its arguments are read, not chained.
    if (marker !== undefined && from + marker.length === to) return (operatorAt(to) || text[skipSpace(text, after, end)] === "(") && readAgain(from, to);
    for (let p = from; p < to;) {
      if (!identChar(text.charCodeAt(p))) {
        p++;
        continue;
      }
      let q = p;
      while (q < to && identChar(text.charCodeAt(q))) q++;
      // White space may stand between the word and its operator (`… // var apiKey = "…"`).
      if (isSecretName(text.slice(Math.max(p, q - 64), q)) && (operatorAt(q) || (q < to && operatorAt(skipSpace(text, q, to))))) return readAgain(from, to);
      p = q;
    }
    return false;
  };
  /** Where the value ends that reading went back into last: no value inside it sends reading back again, so it is read twice at most. */
  let rereadEnd = start;
  const readAgain = (from: number, to: number): boolean => {
    if (from < rereadEnd) return false;
    rereadEnd = to;
    return true;
  };
  /**
   * The value whose own quote opens at `at` (`^u_token='…'`), masked as a literal of that quote
   * (maskLiteralValue), and each quoted element of a list after it (`'…','…'`), in one walk forward;
   * where scanning goes on: after them, or at an element that is a name (namedValue).
   */
  const maskQuotedValue = (at: number, limit: number): number => {
    let p = at;
    for (;;) {
      const next = maskLiteralValue(p + 1, text[p] as string, limit);
      if (text[next - 1] === text[p] && namedValue(p + 1, next - 1, next)) return p + 1;
      let r = skipSpace(text, next, limit);
      if (text[r] !== ",") return next;
      r = skipSpace(text, r + 1, limit);
      if (r >= limit || !isQuote(text[r])) return next;
      p = r;
    }
  };
  /** The elements of an `IN` list at `at`, in parentheses (`('…', '…')`) or bare (`…,…`), each masked on its own; where scanning goes on. */
  const maskList = (at: number): number => {
    const paren = text[at] === "(";
    const elements: ValueMode = paren || mode !== "data" ? "code" : "data";
    let p = paren ? at + 1 : at;
    for (;;) {
      if (paren) p = skipSpace(text, p, end);
      const value = valueAt(text, p, end, elements);
      if (!value) return p;
      const literal = text.slice(value.start, value.end);
      if (value.end > value.start && !keptValue(literal) && !NOT_SECRET.has(literal) && (value.quoted || !isCode(text, value.start, end, elements))) {
        count.n++;
        replace(value.start, value.end, MARKER);
      }
      p = paren ? skipSpace(text, value.next, end) : value.next;
      if (text[p] === ",") {
        p++;
        continue;
      }
      return paren && text[p] === ")" ? p + 1 : p;
    }
  };

  /**
   * The arguments after the value of a call whose first argument names a secret, from `at` (where the
   * value's chain ended, maybe at a name it read last: `'a' + x, '…'`), each read as a value chain
   * whose literals are masked, also those joined to it (`g_form.setValue('u_password', '…', '…' + '…')`:
   * the display value; `gs.setProperty('x.api_key', '…', '…')`: the description with it), JOIN_MAX of
   * them at most; where scanning goes on, also at an object's key that is a quoted secret name.
   */
  const maskLaterArguments = (at: number): number => {
    let p = at;
    for (let n = 0; n < JOIN_MAX; n++) {
      const name = MEMBER_PATH.exec(text.slice(p, Math.min(end, p + SCAN_MAX)))?.[0];
      // A term the chain ended at (`'a' + u_tokenINx,y`) is read by the tokenizer, as before.
      if (name !== undefined && queryTermAt(text, p, p + name.length) !== undefined) return p;
      const comma = skipSpace(text, p + (name?.length ?? 0), end);
      if (text[comma] !== ",") return p;
      const argument = skipSpace(text, comma + 1, end);
      const value = delimiterAt(text, argument) === undefined ? undefined : valueAt(text, argument, end, mode);
      if (value === undefined) {
        // A call whose first argument is a quoted secret name is read by the tokenizer (`foo('client_secret', x)`).
        const path = MEMBER_PATH.exec(text.slice(argument, Math.min(end, argument + SCAN_MAX)))?.[0];
        const open = path === undefined ? -1 : skipSpace(text, argument + path.length, end);
        const first = open >= 0 && text[open] === "(" ? skipSpace(text, open + 1, end) : -1;
        const named = first >= 0 && isQuote(text[first]) ? quotedAt(text, first, Math.min(end, first + 130)) : undefined;
        if (named !== undefined && isSecretName(text.slice(named.start, named.end))) return argument;
        p = maskValueChain(text, argument, end, true, false, count, replace);
        continue;
      }
      const literal = text.slice(value.start, value.end);
      // An object's key (`{"label": "Password:", "password": "…"}`): a quoted secret name that a `:` follows is read by
      // the tokenizer, which masks the value after it.
      if (value.quoted && text[skipSpace(text, value.next, end)] === ":" && isSecretName(literal)) return argument;
      if (value.end > value.start && !keptValue(literal) && !NOT_SECRET.has(literal)) {
        count.n++;
        replace(value.start, value.end, MARKER);
      }
      p = maskValueChain(text, value.next, end, false, false, count, replace);
    }
    return p;
  };
  /**
   * What a string that ends in a secret name and its operator, before `at`, is joined to: the chain after
   * it (maskValueChain: `+ "…"`, `.concat("…")`), also after `+=`, and the arguments after a `,` that
   * follows (`gs.info('API token: ', "…")`, `r.setEndpoint('…?api_key=' + key, "…")`,
   * maskLaterArguments); their literals are masked, their code stays. Where scanning goes on.
   */
  const maskJoined = (at: number, compared: boolean): number => {
    const p = skipSpace(text, at, end);
    // A literal side by side with the string (the string a URL's marker ends, `"…/key/<value>u_token=" "…"`).
    if (p > at && isQuote(text[p])) return maskLaterArguments(maskValueChain(text, p, end, true, compared, count, replace));
    if (text[p] === "+" && text[p + 1] === "=") return maskLaterArguments(maskValueChain(text, p + 2, end, true, compared, count, replace));
    return maskLaterArguments(text[p] === "," ? at : maskValueChain(text, at, end, false, compared, count, replace));
  };

  /**
   * The value after the operator of the secret-named operand `name` at [i, j) whose expression ends
   * at `after`, masked; where scanning goes on, or undefined when no operator follows (`compare`:
   * no comparison follows). `term`: the operand is an encoded-query term (queryTermAt).
   */
  const maskAfter = (
    name: string,
    i: number,
    j: number,
    after: number,
    found: Operand,
    compare: boolean,
    term?: { value: number; word: boolean },
  ): number | undefined => {
    const opStart = found.operator === undefined ? skipSpace(text, after, end) : after - found.operator.length;
    const spaced = opStart > after;
    let operator =
      found.operator ??
      operators.find((op) => text.startsWith(op, opStart) && bareComparison(text, i, opStart, op, found.quoted)) ??
      (found.comma && after === found.k && text[opStart] === "," ? "," : undefined);
    let compared = operator !== undefined && COMPARISONS.has(operator);
    if (operator === undefined && spaced && !query) {
      const sql = SQL_OPERATOR.exec(text.slice(opStart, Math.min(end, opStart + 48)))?.[0];
      if (sql !== undefined) {
        const k = skipSpace(text, opStart + sql.length, end);
        const capitals = sql === sql.toUpperCase();
        if (/in$/i.test(sql)) {
          if (capitals || text[k] === "(") return Math.max(maskList(k), j);
        } else if (capitals || delimiterAt(text, k)) {
          operator = sql;
          compared = true;
        }
      }
    }
    if (operator === undefined || (compare && !compared)) return undefined;
    /** After the value of a call whose first argument names a secret, its later arguments are read too. */
    const later = (p: number): number => (operator === "," && found.comma === "call" ? maskLaterArguments(p) : p);
    let k = found.inside === true ? after : skipSpace(text, opStart + operator.length, end);
    // In a condition, a value glued to `=` may be the marker the released masking put on `==` (a build from before B-250):
    // the quoted value it left after it is a compared value, but never a quote that ends the string the marker stands
    // in (`'https://h/x?token=[REDACTED:secret]'; …`).
    const glued = mode === "code" && found.inside !== true && (operator === "=" || operator === ":") && k === opStart + 1;
    let leftover = glued ? releasedLeftover(text, k, end, spaced) : undefined;
    if (leftover !== undefined && closesString(leftover)) leftover = undefined;
    if (leftover !== undefined) {
      k = leftover;
      compared = true;
    }
    // A quote at `k` that ends the string the name and its operator stand in (`'https://h/x?token=' + '…'`,
    // `"API token: " + token`) opens no value: the value is what that string is joined to (maskJoined), its literals
    // masked and its code kept. Not where a quote follows it, since two literals never stand side by side in code, nor
    // where what follows the quote does not read as code (codeFollows): a value of prose after a stray quote.
    if (!query && isQuote(text[k]) && closesString(k) && !isQuote(text[skipSpace(text, k + 1, end)]) && follows(k + 1))
      return Math.max(later(maskJoined(k + 1, compared)), j);
    if (!query && !delimiterAt(text, k)) {
      const object = OBJECT_TEXT.exec(text.slice(k, Math.min(end, k + 64)))?.[0];
      if (object) return Math.max(later(k + object.length), j);
      // Code is found before the value is read, so a value that is code is never scanned whole.
      if (isCode(text, k, end, mode)) return Math.max(later(maskValueChain(text, k, end, true, compared, count, replace)), j);
    }
    // A script in an encoded query's place (`var token = gs.getProperty('x_acme.api.token');`): the call is no value of a term.
    if (query && term === undefined && isPropertyRead(text, k, end)) return Math.max(maskValueChain(text, k, end, true, compared, count, replace), j);
    // In an encoded query, a value that a URL's marker started runs on to the term's end, quotes and all.
    let value = found.inside === true && query ? { start: k, end, next: end, quoted: false } : valueAt(text, k, end, mode);
    // In a log line a `,` or `;` that more of the value follows starts it (`apiKey=,…`, `token = ;…`): it does not end it empty.
    // Not where a field follows the separator (`token=,user=admin`): the field is empty, and the next one is its own.
    if (
      mode === "data" &&
      operator !== "," &&
      value?.end === value?.start &&
      (text[k] === "," || text[k] === ";") &&
      VALUE_START.test(text[k + 1] ?? "") &&
      !FIELD_START.test(text.slice(k + 1, Math.min(end, k + 1 + FIELD_MAX)))
    ) {
      const rest = valueAt(text, k + 1, end, mode);
      // Not over a marker or a URL, which other rules read (a URL's marker that took a name).
      if (rest && !/\[|:\/\//.test(text.slice(k + 1, rest.end))) value = { start: k, end: rest.end, next: rest.next, quoted: false };
    }
    // addQuery("u_token", "CONTAINS", "…"): the operator literal is not the value. In a query builder's call a literal in
    // capitals that names no known operator (`'MATCHES'`) is one when a third argument follows; alone it is the value.
    // In any other call only a known operator is one (`gs.setProperty('x.api_key', 'ABCDEF', '…')` masks `ABCDEF`).
    if (operator === "," && value?.quoted) {
      const word = text.slice(value.start, value.end).trim();
      const known = OPERATOR_LITERALS.has(word.toUpperCase());
      if (known || (found.call !== undefined && CAPITALS.test(word) && QUERY_BUILDERS.has(calleeAt(text, start, found.call)))) {
        const next = skipSpace(text, value.next, end);
        if (text[next] === ",") value = valueAt(text, skipSpace(text, next + 1, end), end, mode);
        else if (known) value = undefined;
      }
    }
    if (!value) return Math.max(j, k);
    // In an authorization header any word before a credential is its scheme (`"Authorization": Custom …`).
    if (!query && !value.quoted && AUTHORIZATION_NAME.test(name)) {
      const stop = schemeValueEnd(text, value.start, value.end, end, mode === "code" ? CODE_VALUE_END : DATA_VALUE_END, true);
      if (stop > value.end) value = { start: value.start, end: stop, next: stop, quoted: false };
    }
    // A cookie header's value is all its cookies (`"Cookie": a=…; b=…`).
    const opened = COOKIE_START.exec(text.slice(value.start, Math.min(value.end, value.start + 160)))?.[0].length ?? 0;
    const cookies = !query && !value.quoted && COOKIE_NAME.test(name) ? matchEnd(COOKIES, text, value.start + opened, end) : undefined;
    if (cookies !== undefined && cookies > value.end) value = { start: value.start, end: cookies, next: cookies, quoted: false };
    // In brackets a name and its value are a pair (`["X-API-Key", "…"]`); a third item makes a list of names.
    if (operator === "," && found.comma === "pair" && text[skipSpace(text, value.next, end)] !== "]") return j;
    // An encoded-query term with a sign and its value glued to it, outside a literal (`query: u_token=a,b`): a `,` that no
    // white space follows does not end the value.
    if (term !== undefined && !term.word && !value.quoted && !query && value.start === term.value && value.end > value.start) {
      const stop = signTermValueEnd(text, value.end, end, mode);
      if (stop > value.end) value = { start: value.start, end: stop, next: stop, quoted: false };
    }
    const literal = text.slice(value.start, value.end);
    const kept =
      value.end <= value.start ||
      keptValue(literal) ||
      NOT_SECRET.has(literal) ||
      (!value.quoted && !query && BARE_PASS.test(name) && PASS_COUNT.test(literal));
    // A value that took a call's start is read on at the call: `password=='r.setBasicAuth('u', '…')`.
    const call = !query && !kept ? calledAt(value.start, value.end) : undefined;
    if (!kept) {
      replace(value.start, value.end, maskedValue(literal, query, count));
      // Masked, an unquoted value glued to `=` reads as such a marker: a quoted literal in the place of the released
      // leftover is masked now as a compared value, so that masking again changes nothing.
      let next = glued && leftover === undefined && !value.quoted ? quotedAfter(text, value.end, end, spaced) : undefined;
      if (next !== undefined && closesString(next)) next = undefined;
      const again = next === undefined ? undefined : valueAt(text, next, end, mode);
      if (again) {
        compared = true;
        value = again;
        const content = text.slice(again.start, again.end);
        if (again.end > again.start && !keptValue(content) && !NOT_SECRET.has(content)) replace(again.start, again.end, maskedValue(content, query, count));
      }
    }
    // A value that took the secret-named name glued to it (`u_token=<value>token == '…'`; a marker where it was masked), or
    // a quoted name read as a value (`current.u_token LIKE "client_secret": "…"`), is read on as a name.
    if (!query && (!kept || MARKER_AT.test(literal)) && namedValue(value.start, value.end, value.next)) return Math.max(value.start, j);
    // In FIX-145's reading a bracket that ends the value and opens a ternary's condition (`password = ('k' in o) ? …`)
    // is that condition: reading goes on at the ternary's `?`, so that its branches are read.
    if (call !== undefined && count.compound === true && !compared && text[call] === "(") {
      const found = ternaryAhead(text, call + 1, Math.min(end, call + SCAN_MAX), [")"], [false, false], [false, false], 0, false);
      if (found?.depth === 0) return Math.max(later(maskValueChain(text, found.at, end, false, false, count, replace)), j);
    }
    // In the merge's third reading the call's arguments are read as a value chain too, so that a literal in any of them is masked (FIX-147).
    if (call !== undefined && count.queries === true && wholeRead && mode === "data") {
      const open = skipSpaceBack(text, value.start, value.end) - 1;
      return Math.max(later(maskValueChain(text, open, end, false, compared, count, replace)), j);
    }
    if (call === undefined && !kept && count.queries === true && wholeRead && mode === "data" && !value.quoted && !query && openedBrackets(literal) > 0) {
      const stack: number[] = [];
      for (let i = value.start; i < value.end; i++) {
        if (text[i] === "(") stack.push(i);
        else if (text[i] === ")") stack.pop();
      }
      const open = stack[stack.length - 1] ?? value.next;
      return Math.max(later(maskValueChain(text, open, end, false, compared, count, replace)), j);
    }
    if (call !== undefined) return Math.max(call, j);
    // The rest of the value is read also after a kept part: `password = '' + "…"`, `token = null || "…"`.
    // In an encoded query a term's value is done; the value given to a call (`setRequestHeader("Authorization", "Basic " + …)`) is code.
    if (query && !(operator === "," && found.comma === "call" && value.quoted)) return Math.max(later(value.next), j);
    // In FIX-145's reading a keyword before an operand (`token = new String('…')`) is read on as code: the operand after it is the value.
    const before = count.compound === true && !value.quoted && beforeOperand(text, value.next, end, literal);
    // In FIX-145's reading the brackets that an unquoted value opened (`password = (x != null && …) ? …`) may end a ternary's condition.
    const groups = count.compound === true && !value.quoted ? openedBrackets(literal) : 0;
    return Math.max(later(maskValueChain(text, value.next, end, before, compared, count, replace, groups, groups > 0 && namesSecret(literal))), j);
  };

  /**
   * The literals at `at` (one, or several joined by `+` with paths between them) compared with a
   * secret-named operand on their right (`'…' == current.u_token`, `"…" != gs.getProperty('x.api_key')`),
   * masked; the operand's start, where scanning goes on, or undefined when no such comparison
   * starts at `at`.
   */
  const literalFirst = (at: number): number | undefined => {
    const literals: Array<{ start: number; end: number; quoted: boolean }> = [];
    let p = at;
    for (let n = 0; n < JOIN_MAX; n++) {
      const literal = leftLiteral(text, p, end);
      if (literal) {
        literals.push(literal);
        p = literal.next;
      } else {
        const path = n > 0 ? MEMBER_PATH.exec(text.slice(p, Math.min(end, p + SCAN_MAX)))?.[0] : undefined;
        if (path === undefined) return undefined;
        p += path.length;
      }
      p = skipSpace(text, p, end);
      if (text[p] !== "+" || text[p + 1] === "+" || text[p + 1] === "=") break;
      p = skipSpace(text, p + 1, end);
    }
    const operator = LEFT_COMPARISONS.find((op) => text.startsWith(op, p));
    if (operator === undefined) return undefined;
    const next = text[p + operator.length];
    if ((operator === ">" && next === ">") || (operator === "<" && (next === "<" || next === "/" || next === "!"))) return undefined;
    const q = skipSpace(text, p + operator.length, end);
    const name = secretOperandAt(text, q, end);
    if (name === undefined) return undefined;
    for (const literal of literals) {
      const content = text.slice(literal.start, literal.end);
      const kept =
        literal.end <= literal.start ||
        keptValue(content) ||
        NOT_SECRET.has(content) ||
        (!literal.quoted && !query && BARE_PASS.test(name) && PASS_COUNT.test(content));
      if (kept) continue;
      count.n++;
      replace(literal.start, literal.end, MARKER);
    }
    return q;
  };

  let i = start;
  while (i < end) {
    const code = text.charCodeAt(i);
    // A literal compared with a secret-named operand on its right: a plain quote, or a number that starts a word.
    if (code === 34 || code === 39 || code === 96 ? text[i - 1] !== "\\" : code >= 48 && code <= 57 && !identChar(text.charCodeAt(i - 1))) {
      const next = literalFirst(i);
      if (next !== undefined) {
        i = next;
        continue;
      }
    }
    // A marker stands for a masked value, which may have taken the secret-named name glued to it: the URLs in the text
    // are masked before this pass (`${protocol}://h/key/<value>current.u_token == '…'`). The value compared with it is
    // masked, and a quoted one assigned to it or one the released masking left after its marker on `==`; after a URL's
    // marker that took such a name (`named`), any value its operator takes, also in an encoded query: after the operator
    // where the URL took it too (`…/key/<value>password=='…'`), and glued to the marker where it took the start of the
    // value (`…/key/<value>u_token=<value>'…'`; in an encoded query the rest of the term).
    if (code === 91 && (!query || named !== undefined)) {
      const marker = MARKER_AT.exec(text.slice(i, Math.min(end, i + 32)))?.[0];
      if (marker !== undefined) {
        const after = i + marker.length;
        // What the URL took with the name: the operator, read already, and maybe the start of the value.
        const took = named?.get(after);
        const at = skipSpace(text, after, end);
        const operator = took?.operator || operators.find((op) => text.startsWith(op, at));
        const value = took?.value === true ? after : operator === undefined || took?.operator ? at : skipSpace(text, at + operator.length, end);
        // A quote there that ends the string the marker stands in is no value (`'https://h/x?api_key=[REDACTED:secret]' && …`):
        // in a condition by the reading of its quotes; in a log line, whose quotes that reading cannot pair (comments and
        // prose are read as text there), only the quote of a URL's own string, the one right before the URL.
        const quote = !query && isQuote(text[value]) ? text[value] : undefined;
        const closes = quote !== undefined && (mode === "code" ? closesString(value) : took?.open === quote && !VALUE_START.test(text[value + 1] ?? ""));
        const taken =
          operator !== undefined &&
          !closes &&
          (took?.value === true
            ? query || (delimiterAt(text, after) !== undefined && (mode === "code" || VALUE_START.test(text[after + 1] ?? "")))
            : took !== undefined ||
              (!query &&
                (COMPARISONS.has(operator) || delimiterAt(text, value) !== undefined || MARKER_AT.test(text.slice(value, Math.min(end, value + 32))))));
        const next = taken
          ? maskAfter(marker, i, after, after, { k: after, quoted: false, operator: took?.operator || undefined, inside: took?.value }, false)
          : undefined;
        if (next !== undefined) {
          // A compared operand that is code is read on from its start, so that a call glued into it is read
          // (`[REDACTED:secret] == current.u_tokengr.addQuery('u_password', …)`).
          i = !query && identChar(text.charCodeAt(value)) ? Math.max(value, i + 1) : next;
          continue;
        }
        // A URL that took a name and the operator that ends it, at the end of its string: the value is what the string
        // is joined to (`"https://h/key/<value>u_token=" + "…"`), as after a name.
        if (closes && took !== undefined && took.value !== true && operator !== undefined) {
          i = Math.max(maskJoined(value + 1, COMPARISONS.has(operator)), i + 1);
          continue;
        }
      }
    }
    if (!identChar(code)) {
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
        if (arg !== undefined) {
          const delimiter = delimiterAt(text, arg);
          const literal = delimiter === undefined ? undefined : literalAt(text, arg, end, delimiter);
          if (literal === undefined || delimiter === undefined) {
            // Code, whose literals are masked but a property's name (`gs.getProperty('x.y') + "…"`).
            i = Math.max(maskValueChain(text, arg, end, true, false, count, replace), j);
            continue;
          }
          if (literal.end > literal.start && !keptValue(text.slice(literal.start, literal.end))) {
            count.n++;
            replace(literal.start, literal.end, MARKER);
          }
          // The literals joined to it (`'…' + "…"`).
          i = maskValueChain(text, literal.end + delimiter.length, end, false, false, count, replace);
          continue;
        }
      }
      i = j;
      continue;
    }
    // A closing quote is never glued to a field name in valid code: a quote right before a term (of any field,
    // `'active=true^…'` too) that can open a literal opens one where the scan reads none open, whatever it made of the
    // quotes before it. Inside a literal of the other kind the scan stays as it is, and this term's value ends where that
    // literal does (`"see 'u_tokenLIKE…'…"`); in a comment or regular expression the scan skipped, at the next quote of
    // either kind.
    let local: string | undefined;
    if (!query && i > start && isQuote(text[i - 1]) && opensLiteral(text, start, i - 1) && termShapeAt(text, i, j) !== undefined) {
      const around = enclosingQuote(i);
      const skippedQuote = i - 1 >= skipFrom && i - 1 < skipped;
      if (around === undefined && !skippedQuote) openQuote = text[i - 1];
      else if (around !== text[i - 1]) local = around ?? QUOTES;
    }
    // An encoded-query term inside a string literal, whatever its operator: its value runs to the term's `^` or the
    // literal's end, and on through literals joined to it by `+` (`'u_tokenLIKE' + '…'`), each `,` or `@` part masked.
    const term = queryTermAt(text, i, j);
    if (term !== undefined && !query && (QUOTES.includes(text[i - 1] ?? "") || (text[i - 1] === "^" && text[i - 2] !== "^"))) {
      let quote = local ?? enclosingQuote(i);
      // In a skipped comment (not a regular expression) a term after its `^` is read as a glued one is:
      // `// gr.addEncodedQuery("active=true^u_tokenLIKE…");`. A value never runs past what the scan skipped.
      const skippedTerm = i > skipFrom && i < skipped;
      if (quote === undefined && skippedTerm && text[i - 1] === "^" && (text[skipFrom + 1] === "/" || text[skipFrom + 1] === "*")) quote = QUOTES;
      // A sign whose value a line break leaves empty compares across it, read as a name and its operator outside a
      // string are: `'bobpassword==`, a line break, `'…'`.
      const acrossLine = !term.word && (text[term.value] === "\n" || text[term.value] === "\r");
      if (quote !== undefined && !acrossLine) {
        const limit = skippedTerm ? skippedTextEnd() : end;
        // A quote at the value's start that would end it empty opens it instead (`^u_token='…'`) where a value ends at a
        // quote of either kind and that quote is not the one glued before the term, or where a value character follows
        // it, since valid code never glues a closing quote to a word; one that a `+` follows closes a join.
        const opening = text[term.value];
        if (
          opening !== undefined &&
          quote.includes(opening) &&
          text[skipSpace(text, term.value + 1, limit)] !== "+" &&
          ((quote === QUOTES && opening !== text[i - 1]) || VALUE_START.test(text[term.value + 1] ?? ""))
        ) {
          i = Math.max(maskQuotedValue(term.value, limit), j);
          continue;
        }
        // A quote of another kind at the value's start opens a literal of its own, as after an operator outside a string:
        // the value runs to that literal's end where the string around the term ends first (`'bobpassword=` and a
        // backtick before `'…',`).
        if (
          opening !== undefined &&
          isQuote(opening) &&
          !quote.includes(opening) &&
          valueEnd(term.value + 1, opening, limit).end > valueEnd(term.value, quote, limit).end
        ) {
          i = Math.max(maskLiteralValue(term.value + 1, opening, limit), j);
          continue;
        }
        // A sign whose value the string's own closing quote leaves empty, where code follows the string (codeFollows:
        // `'client_secret=' += …`, `"u_token=" + key + …`), is read as a name and its operator outside a string are
        // (maskAfter): the value is what the string is joined to. Where a `+` joins a literal to it, the value runs on into
        // that literal and ends at that term's end, as above.
        const next = skipSpace(text, term.value + 1, limit);
        const joined = text[next] === "+" && text[next + 1] !== "=" && isQuote(text[skipSpace(text, next + 1, limit)]);
        const ends = !term.word && !skippedTerm && !joined && opening === quote && !isQuote(text[next]) && closesString(term.value);
        if (!ends || !follows(term.value + 1)) {
          // Where what follows reads as no code, the string's closing quote opens the value, as B-250 read it
          // (`set 'client_secret=' to …`).
          if (ends) {
            const value = valueEnd(term.value + 1, opening, end);
            const call = value.closed ? calledAt(term.value + 1, value.end) : undefined;
            const next = maskQuotedValue(term.value, end);
            // A value that a call's `(` ends is read on at the call, as after a name (maskAfter), so that a getter
            // compared there is read: `"client_secret=" apiKey=1 (current.getValue("u_secret") == "…")`.
            i = Math.max(call ?? next, j);
            continue;
          }
          // Reading may go on inside the value, also inside the word it shares with the term (`u_tokenLIKEtoken == …`).
          i = Math.max(maskLiteralValue(term.value, quote, limit), i + 1);
          continue;
        }
      }
    }
    // Outside a literal, a term whose operator is a word: its value up to the term's end or where an unquoted value ends.
    if (term?.word) {
      // A quoted value is masked as its literal, and so is each quoted element of a list after it (`u_tokenLIKE'…'`,
      // `u_tokenIN'…', '…'`).
      if (!query && isQuote(text[term.value])) {
        i = Math.max(maskQuotedValue(term.value, end), j);
        continue;
      }
      const stop = query ? end : termValueEnd(text, term.value, end, mode);
      if (stop > copied) {
        const value = text.slice(term.value, stop);
        if (!keptValue(value)) replace(term.value, stop, maskedParts(value, count));
      }
      // Reading goes on inside the value: a secret-named name glued to it is read with its operator and value
      // (`u_tokenLIKE<value>token == '…'`; the term, its operator and such a value make one word).
      i = !query && readAgain(term.value, stop) ? term.value : Math.max(stop, j);
      continue;
    }
    const found = operand(text, start, i, j, end);
    if (!found || TYPEOF_BEFORE.test(text.slice(Math.max(start, i - 16), i))) {
      i = j;
      continue;
    }
    let next = maskAfter(name, i, j, found.k, found, false, term);
    // A getter's call with more arguments is compared as a whole: `gs.getProperty('x.api_key', '') == "…"`.
    if (found.call !== undefined) {
      const close = closingBracket(text, found.call, end);
      if (close !== undefined) {
        let after = close + 1;
        for (let n = 0; n < SUFFIX_MAX; n++) {
          const suffix = OPERAND_SUFFIX.exec(text.slice(after, Math.min(end, after + 48)));
          if (!suffix) break;
          after += suffix[0].length;
        }
        if (after >= (next ?? j)) next = maskAfter(name, i, j, after, found, true) ?? next;
      }
    }
    i = next ?? j;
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
function maskTerm(text: string, start: number, end: number, count: Count, named?: ReadonlyMap<number, Took>): string {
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
  return maskPairs(text, start, end, "query", count, named);
}

/** An encoded query with each term masked (maskTerm); `named`: the markers of URLs that took a secret-named name (maskUrlsIn). */
function maskEncodedQuery(text: string, count: Count, named?: ReadonlyMap<number, Took>): string {
  let out = "";
  let start = 0;
  for (;;) {
    const end = termEnd(text, start);
    out += maskTerm(text, start, end, count, named);
    if (end >= text.length) return out;
    out += "^";
    start = end + 1;
  }
}

/** The calls in a result's string that take a credential, their arguments masked as in a condition (`setBasicAuth("svc", "…")`, B-240); the rest stays. */
function maskSinks(text: string, count: Count): string {
  const calls = new RegExp(SINK, "g");
  let out = "";
  let copied = 0;
  for (let match = calls.exec(text); match; match = calls.exec(text)) {
    const open = calls.lastIndex - 1;
    const close = closingBracket(text, open, text.length);
    const end = close === undefined ? Math.min(text.length, open + SCAN_MAX) : close + 1;
    out += text.slice(copied, match.index) + maskPairs(text, match.index, end, "code", count);
    copied = end;
    calls.lastIndex = end;
  }
  return copied === 0 ? text : out + text.slice(copied);
}

/**
 * `text` with each scheme and its credential masked before the pairs are read, which would take the scheme
 * alone as a value (`"Authorization": Bearer …`). Not where a name may be glued to the credential
 * (`Bearer …/password = "…"`): a secret's name in it, or an operator or a quote right after it, leaves it to the
 * rules after. The places in `named` move along.
 */
function maskSchemes(text: string, count: Count, named: Map<number, Took>): string {
  let value = text;
  for (const { regex } of SCHEMES) {
    let out = "";
    let copied = 0;
    const places = [...named];
    const moved: Array<[number, Took]> = [];
    const move = (until: number): void => {
      for (let next = places[moved.length]; next !== undefined && next[0] <= until; next = places[moved.length])
        moved.push([next[0] + out.length - copied, next[1]]);
    };
    regex.lastIndex = 0;
    for (let match = regex.exec(value); match; match = regex.exec(value)) {
      const end = regex.lastIndex;
      const next = value[end] ?? "";
      if (/[\w:=(<>!~]/.test(next) || (value[end - 1] === "=" && /["'`\\]/.test(next)) || namesSecret(value.slice(match.index, end))) continue;
      move(match.index);
      out += value.slice(copied, match.index) + MARKER;
      copied = end;
      count.n++;
    }
    if (copied === 0) continue;
    move(value.length);
    named.clear();
    for (const [at, took] of moved) named.set(at, took);
    value = out + value.slice(copied);
  }
  return value;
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
  const named = new Map<number, Took>();
  let value = maskSchemes(maskUrlsIn(text, options, count, named), count, named);
  if (!pairs) value = maskSinks(value, count);
  else
    value =
      mode === "query" && !/^\s*javascript:/i.test(value) ? maskEncodedQuery(value, count, named) : maskPairs(value, 0, value.length, pairs, count, named);
  // Last, so that a value these rules read further than the pairs do takes no name of another one with it.
  return maskConnections(maskTokens(value, count, mode === "query"), count, mode === "query");
}

/** Rounds at most of the merged readings, until both leave the text as it is (mergeReadings). */
const MERGE_ROUNDS = 3;

const MARKER_SPLIT = /\[REDACTED:[a-z]+\]/;

/**
 * Where `part` starts first in `text` at `from` or after (`backward` false), or last, ending at `from` or before
 * (`backward` true); -1 where it does not. Knuth, Morris and Pratt's search: linear in the text it reads and the part,
 * whatever they hold, as the engine's own search is not (a part such as `a…aba…a` among `a`s).
 */
function find(text: string, part: string, from: number, backward: boolean): number {
  const m = part.length;
  if (m === 0) return from;
  const at = backward ? (i: number) => part.charCodeAt(m - 1 - i) : (i: number) => part.charCodeAt(i);
  const failure = new Int32Array(m);
  for (let i = 1, k = 0; i < m; i++) {
    while (k > 0 && at(i) !== at(k)) k = failure[k - 1] as number;
    if (at(i) === at(k)) k++;
    failure[i] = k;
  }
  const step = backward ? -1 : 1;
  for (let i = backward ? from - 1 : from, k = 0; backward ? i >= 0 : i < text.length; i += step) {
    const c = text.charCodeAt(i);
    while (k > 0 && c !== at(k)) k = failure[k - 1] as number;
    if (c === at(k)) k++;
    if (k === m) return backward ? i : i - m + 1;
  }
  return -1;
}

/**
 * The ranges of `text` that `masked`, the text with spans of it replaced by markers, keeps under every way of lining
 * the two up, sorted; undefined where they cannot be lined up. Split at its markers, the masked text's first part
 * must start the text, its last end it, and the others stand in order between: each part's earliest start is found
 * from the left and its latest from the right, and a character is kept only where its part covers it at both, so
 * text that repeats is taken as hidden, never as kept. Each search goes on from where the last one ended: linear.
 */
function keptRanges(text: string, masked: string): Array<[number, number]> | undefined {
  const parts = masked.split(MARKER_SPLIT);
  const last = parts.length - 1;
  if (last === 0) return masked === text ? [[0, text.length]] : undefined;
  const earliest: number[] = [];
  let from = 0;
  for (let i = 0; i <= last; i++) {
    const part = parts[i] as string;
    const at = i === 0 ? (text.startsWith(part) ? 0 : -1) : i === last ? text.length - part.length : find(text, part, from, false);
    if (at < from || (i === last && !text.endsWith(part))) return undefined;
    earliest.push(at);
    from = at + part.length;
  }
  const kept: Array<[number, number]> = [];
  let to = text.length;
  for (let i = last; i >= 0; i--) {
    const part = parts[i] as string;
    const at = i === last ? text.length - part.length : i === 0 ? 0 : find(text, part, to, true);
    if (at < (earliest[i] as number) || at + part.length > to) return undefined;
    const end = (earliest[i] as number) + part.length;
    if (at < end) kept.push([at, end]);
    to = at;
  }
  return kept.reverse();
}

/**
 * `text` with what any of `readings` hides of it hidden: each reading's output is lined up with the text (keptRanges),
 * the characters that one of them hides become one marker for each run of them, and an output that cannot be lined up
 * hides the whole text; how many runs are hidden that were no marker already. Exported for the tests.
 */
export function unionOf(text: string, readings: readonly string[]): { value: string; count: number } {
  let kept: Array<[number, number]> = [[0, text.length]];
  for (const masked of readings) {
    if (masked === text) continue;
    const own = keptRanges(text, masked);
    if (own === undefined) return { value: MARKER, count: 1 };
    // What both keep: one walk over the two sorted lists.
    const both: Array<[number, number]> = [];
    for (let i = 0, j = 0; i < kept.length && j < own.length;) {
      const [a, b] = kept[i] as [number, number];
      const [c, d] = own[j] as [number, number];
      const start = Math.max(a, c);
      const end = Math.min(b, d);
      if (start < end) both.push([start, end]);
      if (b < d) i++;
      else j++;
    }
    kept = both;
  }
  let value = "";
  let count = 0;
  let copied = 0;
  for (const [start, end] of [...kept, [text.length, text.length] as [number, number]]) {
    if (start > copied) {
      if (!/^\[REDACTED:[a-z]+\]$/.test(text.slice(copied, start))) count++;
      value += MARKER;
    }
    value += text.slice(start, end);
    copied = end;
  }
  return { value, count };
}

type Masked = { value: string; count: number };

/** A reading merged (mergeReadings): its output for the text, how it reads a text masked already, and whether that output is what that returns for it. */
interface Merged {
  value: string;
  again: (text: string) => string;
  settled: boolean;
}

/**
 * `text` with what any of its readings hides of it hidden (unionOf), and then the same for what that leaves, each
 * reading read again (`again`), until all of them leave the text as it is: whatever one reading of the text hides is
 * hidden, and the result masks to itself under each (FIX-144). MERGE_ROUNDS rounds at most, and a reading that
 * changes the text and hides no more of it, fail closed: one marker. A reading's output is its fixed point (stable),
 * so a reading whose last output is the text as it is now (`settled`: also its first) is not read again.
 */
function mergeReadings(text: string, readings: readonly Merged[]): Masked {
  const fixed = readings.map((reading) => (reading.settled ? reading.value : undefined));
  let current = unionOf(
    text,
    readings.map((reading) => reading.value),
  );
  let total = current.count;
  for (let round = 1; round < MERGE_ROUNDS; round++) {
    const outputs = readings.map((reading, i) => (current.value === fixed[i] ? current.value : (fixed[i] = reading.again(current.value))));
    if (outputs.every((output) => output === current.value)) return { value: current.value, count: total };
    const next = unionOf(current.value, outputs);
    if (next.value === current.value) break;
    total += next.count;
    current = next;
  }
  return { value: MARKER, count: total + 1 };
}

/** The readings of one masking call, by what makes them differ and then by text: a merge reads a text again that two of its readings read (FIX-248). */
let memo: Map<string, Map<string, Masked>> | undefined;
const contextIds = new WeakMap<object, number>();
let contexts = 0;

/** `read` for the text, once per call and reading: a reading is a function of the text, the context and the flags, which the call holds. */
function remembered(context: MaskContext, kind: string, text: string, read: () => Masked): Masked {
  if (memo === undefined) return read();
  let id = contextIds.get(context);
  if (id === undefined) contextIds.set(context, (id = ++contexts));
  const key = `${kind}|${id}`;
  let known = memo.get(key);
  if (known === undefined) memo.set(key, (known = new Map()));
  let masked = known.get(text);
  if (masked === undefined) known.set(text, (masked = read()));
  return masked;
}

/** Free text read as code, as a condition is (FIX-002), or as data, as a log line is (B-250): maskText's two readings. */
function textAs(text: string, mode: "text" | "query", context: MaskContext, reading: "code" | "data", queries = false, compound = false): Masked {
  return remembered(context, `text|${mode}|${reading}|${queries}|${compound}`, text, () =>
    stable(
      text,
      (value, count) => maskLoose(value, count, (whole) => maskFreeText(whole, mode, { ...context, drop: true }, count, reading)),
      queries,
      compound,
    ),
  );
}

/** A journal script read as code (FIX-002), or cut to its outline (`outline`: it does not parse, FIX-118): maskScript's first reading. */
function scriptAsCode(script: string, outline: boolean, context: MaskContext, queries = false, compound = false): Masked {
  return remembered(context, `script|${outline}|${queries}|${compound}`, script, () =>
    stable(
      script,
      (value, count) => maskCode(value, outline, count, (part, reading) => maskFreeText(part, "text", { ...context, drop: false }, count, reading)),
      queries,
      compound,
    ),
  );
}

/** A log line read as version 10 does, or (`compound`) as FIX-145's reading does: maskLogLine merges the two; `queries`: the merge's third reading. */
function logLineAs(line: string, context: MaskContext, compound: boolean, queries = false): Masked {
  return remembered(context, `line|${queries}|${compound}`, line, () =>
    stable(
      line,
      (value, count) => maskLoose(value, count, (whole) => maskFreeText(whole, "text", { ...context, drop: false }, count, "data")),
      queries,
      compound,
    ),
  );
}

/** A log line's reading, and where it holds a literal, the third reading (FIX-147), merged: what either hides is hidden. */
function logLineReading(line: string, context: MaskContext, compound: boolean): Masked {
  const first = logLineAs(line, context, compound);
  if (!wholeRead || !ANY_LITERAL.test(line) || !namesSecret(line)) return first;
  const queries = (current: string): string => (ANY_LITERAL.test(current) ? logLineAs(current, context, compound, true).value : current);
  return mergeReadings(line, [
    { value: first.value, again: (current) => logLineAs(current, context, compound).value, settled: true },
    { value: queries(line), again: queries, settled: true },
  ]);
}

/**
 * True where one of FIX-145's rules can read the text otherwise than version 10 does: it holds a compound assignment,
 * `typeof`, `new` before a call that gives its argument back, a comparison and a ternary's `?`, or a `?` with a `:` after
 * it that is no marker's (colonAfter) and a secret's name or a credential's key, after which alone a value's chain reads
 * a ternary's branches. Masking only puts markers in, which make none of these, so what a later pass or round reads holds
 * one only where the text did: elsewhere the two readings are one.
 */
function compoundShapes(text: string): boolean {
  if (COMPOUND_ASSIGNMENT.test(text) || /\btypeof\b/.test(text)) return true;
  const question = /\?(?![.?])/.exec(text);
  if (question === null) return /\bnew\b/.test(text) && GIVES_ARGUMENT_BACK.test(text);
  if (/===?|!==?|[<>]/.test(text)) return true;
  // A ternary's branches are read in a secret's value only: after a secret's name or a credential's key.
  if (colonAfter(text, question.index, text.length) && (namesSecret(text) || CREDENTIAL_WORD.test(text))) return true;
  // `new` and a call that gives its argument back, anywhere: more than beforeOperand reads, never less, and linear.
  return /\bnew\b/.test(text) && GIVES_ARGUMENT_BACK.test(text);
}

const LINE_READINGS = new Set<(text: string) => string>([lineLiterals, operatorValues, strayRests]);

/** Runs `run` with FIX-248's line readings off, as version 19 reads. */
function withoutLineRead<T>(run: () => T): T {
  lineRead = false;
  try {
    return run();
  } finally {
    lineRead = true;
  }
}

/**
 * FIX-145's reading of a text, which only adds to version 10's: where it can read otherwise (compoundShapes), what either
 * version hides of the text is hidden (mergeReadings), and the result masks to itself under both; elsewhere it is version
 * 10's. `read(text, compound, first)`: the text read by version 10 or by FIX-145's rules; `first` for the text as given,
 * else for text masked already (a journal script read again, FIX-119).
 */
function additive(text: string, read: (text: string, compound: boolean, first: boolean) => Masked, shapes = false, given = true): Masked {
  if (memo !== undefined) return additiveOf(text, read, shapes, given);
  memo = new Map();
  try {
    return additiveOf(text, read, shapes, given);
  } finally {
    memo = undefined;
  }
}

function additiveOf(text: string, read: (text: string, compound: boolean, first: boolean) => Masked, shapes: boolean, given: boolean): Masked {
  const before = read(text, false, given);
  // FIX-148's, FIX-149's and FIX-207's readings, which only add: a secret's value after a group or a call; a literal compared in a secret's value; a ternary's branches; in a condition or a log line, a literal's shape too.
  const readingsOf = [
    ...(shapeRead ? [secretShapes, ...(shapes ? [literalShapes] : [])] : []),
    ...(compareRead ? [comparedLiterals] : []),
    ...(ternaryRead ? [ternaryLiterals] : []),
    ...(lineRead ? [lineLiterals, operatorValues, strayRests] : []),
    ...(followRead ? [branchLines] : []),
  ];
  const extra = readingsOf.map((reading) => ({ reading, value: reading(text) })).filter((e) => e.value !== text);
  // A literal joined to a masked one is read on the text that the other readings leave, so it is in every merge where one can stand.
  if (ternaryRead && JOINABLE.test(text)) extra.push({ reading: joinedLiterals, value: joinedLiterals(text) });
  const compound = compoundShapes(text);
  if (!compound && extra.length === 0) return compareRead ? settleCompared(before) : before;
  const readings: Merged[] = [{ value: before.value, again: (current) => read(current, false, false).value, settled: true }];
  if (compound) readings.push({ value: read(text, true, given).value, again: (current) => read(current, true, false).value, settled: true });
  for (const { reading, value } of extra) readings.push({ value, again: reading, settled: true });
  // FIX-248: the line readings move the quotes that the others pair, so what version 19's merge hides of the text is a reading of the merge too.
  if (lineRead && extra.some((e) => LINE_READINGS.has(e.reading))) {
    // A text that the merge reads again is masked already, as a journal script read again is (FIX-119).
    const legacy = (current: string, given: boolean): string => withoutLineRead(() => additive(current, read, shapes, given).value);
    readings.push({ value: legacy(text, given), again: (current) => legacy(current, false), settled: true });
  }
  const merged = mergeReadings(text, readings);
  return compareRead ? settleCompared(merged) : merged;
}

/**
 * A comparison's literal that follows a marker the other readings put in (`<marker> == '<value>'`) is read only once the
 * markers are there; one more reading of the merged text, to a fixed point (each pass only adds markers, so it ends), makes
 * the masking of a text and of its masked text one.
 */
function settleCompared(masked: Masked): Masked {
  let value = masked.value;
  for (let pass = 0; pass < 4; pass++) {
    const next = comparedLiterals(value);
    if (next === value) break;
    value = next;
  }
  if (value === masked.value) return masked;
  const markers = (text: string): number => text.match(/\[REDACTED:[a-z]+\]/g)?.length ?? 0;
  return { value, count: masked.count + markers(value) - markers(masked.value) };
}

/**
 * The readings that maskScript and maskText merge, each of the text alone: `code`, the only one where the text names
 * no secret (or a condition is no code that parses), `data`, the reading as a log line, and `queries`, the reading as
 * code that masks a call's first argument that is an encoded query. For the tests: the merge hides whatever one hides.
 */
export function readingsOf(text: string, kind: "script" | "text" | "query", context: MaskContext = {}): { code: string; data: string; queries: string } {
  const code = kind === "script" ? scriptAsCode(text, brokenScript(text), context).value : textAs(text, kind, context, "code").value;
  const data = kind === "script" ? logLineAs(text, context, false).value : textAs(text, kind, context, "data").value;
  if (kind === "script" ? !thirdReading(text) : !holdsLiteral(text)) return { code, data, queries: code };
  return { code, data, queries: kind === "script" ? scriptAsCode(text, false, context, true).value : textAs(text, kind, context, "code", true).value };
}

/**
 * A condition, qualifier, join clause or other free text of the knowledge, its secrets masked
 * (B-250). "query": an encoded query, whose masked values end at their term's `^`. A condition whose
 * reading as code (FIX-002) leaves code that parses and names a secret, also a `javascript:`
 * qualifier, is read as a log line too, and what either reading hides of it is hidden
 * (mergeReadings): a value glued to the code after it (`password=<value>gr.query()`) or a term in a
 * call's argument (`token = gr.addEncodedQuery('u_token=<value>')`), which the reading as code
 * takes for code, does not show. Elsewhere the reading is FIX-002's. FIX-145's reading only adds (additive).
 */
export function maskText(text: string, mode: "text" | "query" = "text", context: MaskContext = {}): string {
  return additive(text, (current, compound) => textReading(current, mode, context, compound), mode === "text").value;
}

/** maskText's reading, as version 10 reads (FIX-144) or with FIX-145's rules (`compound`). */
function textReading(text: string, mode: "text" | "query", context: MaskContext, compound: boolean): Masked {
  const asCode = textAs(text, mode, context, "code", false, compound);
  // Decided on what the reading as code leaves, so that masking that again takes the same way.
  const code = mode === "text" || /^\s*javascript:/i.test(text);
  if (!code || !namesSecret(asCode.value)) return asCode;
  const read = (reading: "code" | "data") => (current: string) => textAs(current, mode, context, reading, false, compound).value;
  const queries = (current: string): string => (holdsLiteral(current) ? textAs(current, mode, context, "code", true, compound).value : current);
  if (!parsesAsCode(asCode.value)) {
    // A condition that does not parse is read as code only, and with the third reading since FIX-147.
    if (!wholeRead) return asCode;
    if (!holdsLiteral(text) && !lineRead) return asCode;
    const readings: Merged[] = [{ value: asCode.value, again: read("code"), settled: true }];
    if (holdsLiteral(text)) readings.push({ value: queries(text), again: queries, settled: true });
    // FIX-248: where the text does not parse for want of a closing quote or comment (`api_key=/*(x)+<value>`), what the reading as a log line hides is hidden too.
    if (lineRead && unclosed(text)) readings.push({ value: textAs(text, mode, context, "data", false, compound).value, again: read("data"), settled: true });
    return mergeReadings(text, readings);
  }
  const readings: Merged[] = [
    { value: asCode.value, again: read("code"), settled: true },
    { value: textAs(text, mode, context, "data", false, compound).value, again: read("data"), settled: true },
  ];
  // Where the text holds no literal the third reading reads, it is the first one.
  if (holdsLiteral(text)) readings.push({ value: queries(text), again: queries, settled: true });
  return mergeReadings(text, readings);
}

/** What every credential format, URL, connection string and sink holds one of: a short name, a flag or a number never does. */
const MAY_HOLD =
  /[:=(]|["'],|\}\/|KEY-----|eyJ|Bearer|Basic|AKIA|ASIA|ABIA|ACCA|[sr]k[_-]|xox|xapp-|gh[pousr]_|github_pat_|glpat-|AIza|npm_|SG\.|key-|SK[0-9a-f]|whsec_|ya29\.|GOCSPX-|1\/\/0|\+A|ACDb|AzFu|AzSe|[0-9]Q~|ifttt|AWS4|SharedAccess/i;
/** A label that starts as a credential's scheme does (`Basic information`, `Bearer token`): plain words only. */
const SCHEME_LABEL = /^(?:Basic|Bearer)(?: (?:[A-Z]?[a-z]{1,15}|[A-Z]{1,5})){1,8}$/;
/** A name shorter than the shortest vendor token (15 characters, a Slack one): most values, told apart at once. */
const SHORT_NAME = /^[\w.-]{0,14}$/;
/** A sys_id, a number, a flag or a date as the platform stores it. */
const PLAIN = /^(?:[0-9a-f]{32}|-?[0-9.]{1,32}|true|false|[0-9]{4}-[0-9]{2}-[0-9]{2}(?: [0-9]{2}:[0-9]{2}:[0-9]{2})?)?$/;

/**
 * A stored value that is no free text (a name, a label, a flag): only what is a credential whatever
 * stands around it is masked, as in a result's string; `name=value` pairs stay (B-240).
 */
export function maskPlain(text: string, context: MaskContext = {}): string {
  if (SHORT_NAME.test(text) || PLAIN.test(text) || !MAY_HOLD.test(text) || SCHEME_LABEL.test(text)) return text;
  return stable(text, (value, count) => maskFreeText(value, "text", { ...context, drop: true }, count, false)).value;
}

/** False while maskAsVersion25 and earlier read: a log line's leftover (leftoverLiterals) is then left as before FIX-181. */
let leftoverRead = true;
/** An operator with a marker right after it, the name before it (also quoted, a member's or a getter's: `x['password']`, `getValue('u_token')`), and the white space before the operator and after the marker. The name is read back from the operator, so that a long line without one costs nothing. */
const RELEASED_MARKER = /[=:](?<=([\w$.-]{1,128})(?:\\{0,4}["'`][\])]?)?(\s{0,64})[=:])\[REDACTED:[a-z]+\](\s*)(?=\\*["'`])/g;

/**
 * In a log line, the quoted value that the released masking left after its marker on `==` (FIX-181, releasedLeftover:
 * `u_token=[REDACTED:secret]"…"`), masked whole. As in a condition, white space after the marker needs white space before
 * the operator too. It closes on its line (one in backticks, anywhere); a quote right before a line break, an apostrophe
 * of prose (`token=[REDACTED:secret]'s owner`) and the key of what follows (`"Cookie":`) start no such value.
 */
function leftoverLiterals(text: string): string {
  const spans: Array<[number, number]> = [];
  // The end of the line at hand, looked up once per line: many markers on one long line stay linear.
  let line = -1;
  for (const match of text.matchAll(RELEASED_MARKER)) {
    if ((match[3] !== "" && match[2] === "") || !isSecretName(match[1] as string)) continue;
    const at = match.index + match[0].length;
    const delimiter = delimiterAt(text, at);
    if (delimiter === undefined) continue;
    if (line < at) line = lineEnd(text, at, text.length);
    if (proseQuote(text, at, line)) continue;
    const literal = literalAt(text, at, delimiter === "`" ? text.length : line, delimiter);
    if (literal === undefined || keptValue(text.slice(literal.start, literal.end))) continue;
    const next = skipSpace(text, literal.end + delimiter.length, text.length);
    if (!/^(?::|=(?!=))/.test(text.slice(next, next + 2))) spans.push([literal.start, literal.end]);
  }
  return replaceRanges(text, spans);
}

/** True when the quote at `at` ends its line (`end`: the line's end), or is prose's apostrophe (`abc's owner`) that no `'` closes as a literal there (one that a letter, digit, `_` or `$` follows is the next apostrophe or literal). */
function proseQuote(text: string, at: number, end: number): boolean {
  if (/^["'`]\r?\n/.test(text.slice(at, at + 3))) return true;
  if (!APOSTROPHE.test(text.slice(at, at + 4))) return false;
  const close = quotedAt(text, at, end)?.end;
  return close === undefined || VALUE_START.test(text[close + 1] ?? "");
}

/**
 * A log line of a run with its secrets masked, and how many were (B-216, B-250); FIX-145's reading only adds (additive).
 * FIX-181's reading (leftoverLiterals) only adds too: what it or the others hide of the line is hidden (unionOf), and it
 * then takes what they leave, until neither changes the line. A line that does not settle fails closed: one marker.
 */
export function maskLogLine(line: string, context: MaskContext = {}): { value: string; count: number } {
  const masked = logLineMasked(line, context, true);
  if (!leftoverRead) return masked;
  const own = leftoverLiterals(line);
  let current = masked;
  if (own !== line) {
    const union = unionOf(line, [masked.value, own]);
    current = { value: union.value, count: Math.max(masked.count, union.count) };
  }
  for (let round = 0; round <= MERGE_ROUNDS; round++) {
    const read = current === masked ? masked.value : logLineMasked(current.value, context, true).value;
    const value = leftoverLiterals(read);
    if (value === current.value) return current;
    const added = (value.match(MARKERS_IN)?.length ?? 0) - (current.value.match(MARKERS_IN)?.length ?? 0);
    current = { value, count: current.count + Math.max(0, added) };
  }
  return { value: MARKER, count: 1 };
}

/** maskLogLine; `shapes`: a literal is also read by its shape (FIX-148), which the text of a script's literal or comment (maskCodeText) is not. */
function logLineMasked(line: string, context: MaskContext, shapes: boolean): Masked {
  return additive(line, (current, compound) => logLineReading(current, context, compound), shapes);
}

/**
 * A script of the journal with its secrets masked, and how many were: read as code, as a condition is
 * (its quotes paired, its comments skipped), its URLs as in run output, where only secrets go (FIX-002).
 * A script that does not parse is cut to its outline (FIX-118); what is stored as code goes through
 * maskSource (code.ts), which refuses one. One that names a secret is read as a log line too, as
 * B-250 read every script, and what either reading hides of the script itself is hidden
 * (mergeReadings): a value glued to the code after it or a term in a call's argument, which the
 * reading as code takes for code, does not show. The result masks to itself when a journal line is
 * masked again on read (`masked`: the script is one this function masked before, a journal line's
 * `scriptMasked`, FIX-119). FIX-145's reading only adds (additive).
 */
export function maskScript(script: string, masked = false, context: MaskContext = {}): Masked {
  // Read again, the result is a script masked already (FIX-119).
  return additive(script, (current, compound, first) => scriptReading(current, first ? masked : true, context, compound));
}

/** maskScript's reading, as version 10 reads (FIX-144) or with FIX-145's rules (`compound`). */
function scriptReading(script: string, masked: boolean, context: MaskContext, compound: boolean): Masked {
  // Masking can leave code that no longer parses (`hasPassword: [REDACTED:secret]),`), so a script the caller
  // says is masked already is not read as broken: masking a kept script again changes nothing.
  const broken = !masked && brokenScript(script);
  const first = scriptAsCode(script, broken, context, false, compound);
  if (!namesSecret(script)) return first;
  // The later rounds read the script as masked already, as a journal line is when it is read again (FIX-119).
  const readings: Merged[] = [
    { value: first.value, again: (current) => scriptAsCode(current, false, context, false, compound).value, settled: !broken },
    { value: logLineAs(script, context, compound).value, again: (current) => logLineAs(current, context, compound).value, settled: true },
  ];
  const queries = (text: string): string => (holdsLiteral(text) ? scriptAsCode(text, false, context, true, compound).value : text);
  const taken = masked || thirdReading(script);
  // Where the first round does not read the third way (a script that does not parse) and the script holds such a literal,
  // the next round does, as a line read again does (FIX-119).
  readings.push({ value: taken ? queries(script) : script, again: queries, settled: taken || !holdsLiteral(script) });
  return mergeReadings(script, readings);
}

/** True for a literal in a secret's place that says nothing: empty, masked already, placeholders only, or a word such as `null` (code.ts). */
export const keptLiteral = (value: string): boolean => keptValue(value) || NOT_SECRET.has(value);
/** The 1-based argument of a call by this name that is a credential (masking.json credentialCalls). */
export const sinkArgument = (name: string): number | undefined => CREDENTIAL_CALLS.get(name.toLowerCase());
/** True for the operator of `addQuery(field, operator, value)`. */
export const isComparedOperator = (value: string): boolean => OPERATOR_LITERALS.has(value.trim().toUpperCase());

/** The start of an encoded query with more than one term: a field, an operator, and a `^` further on. */
const QUERY_START = /^(?:OR|NQ)?[a-z][a-z0-9_.]*(?:[!<>=]|[A-Z])[^\n]*\^/;

/** The text of a literal or a comment in code (code.ts): an encoded query as one, anything else as a log line; its URLs as in run output. */
export function maskCodeText(text: string, context: MaskContext = {}): string {
  if (!QUERY_START.test(text)) return logLineMasked(text, context, false).value;
  const asQuery = (current: string, compound: boolean): Masked =>
    stable(
      current,
      (value, count) => maskLoose(value, count, (whole) => maskFreeText(whole, "query", { ...context, drop: false }, count, "code")),
      false,
      compound,
    );
  return additive(text, asQuery).value;
}

/** For the tests: what version 10 (FIX-144) makes of a text, which FIX-145's reading only adds to. */
export function maskAsVersion10(text: string, kind: "script" | "text" | "query" | "log", context: MaskContext = {}): string {
  wholeRead = false;
  shapeRead = false;
  compareRead = false;
  ternaryRead = false;
  try {
    if (kind === "script") return scriptReading(text, false, context, false).value;
    if (kind === "log") return logLineAs(text, context, false).value;
    return textReading(text, kind, context, false).value;
  } finally {
    wholeRead = true;
    shapeRead = true;
    compareRead = true;
    ternaryRead = true;
  }
}

/** For the tests: what version 12 (FIX-157) makes of a text, which FIX-146's reading only adds to. */
export function maskAsVersion12(text: string, kind: "script" | "text" | "query" | "log", context: MaskContext = {}): string {
  logTextRead = false;
  try {
    return maskAsVersion13(text, kind, context);
  } finally {
    logTextRead = true;
  }
}

/** For the tests: what version 13 (FIX-146) makes of a text, which FIX-147's reading only adds to. */
export function maskAsVersion13(text: string, kind: "script" | "text" | "query" | "log", context: MaskContext = {}): string {
  wholeRead = false;
  try {
    return maskAsVersion14(text, kind, context);
  } finally {
    wholeRead = true;
  }
}

/** For the tests: what version 14 (FIX-147) makes of a text, which FIX-148's readings only add to. */
export function maskAsVersion14(text: string, kind: "script" | "text" | "query" | "log", context: MaskContext = {}): string {
  shapeRead = false;
  try {
    return maskAsVersion15(text, kind, context);
  } finally {
    shapeRead = true;
  }
}

/** For the tests: what version 15 (FIX-148) makes of a text, which FIX-149's reading only adds to. */
export function maskAsVersion15(text: string, kind: "script" | "text" | "query" | "log", context: MaskContext = {}): string {
  compareRead = false;
  try {
    return maskAsVersion16(text, kind, context);
  } finally {
    compareRead = true;
  }
}

/** For the tests: what version 17 (FIX-212) makes of a text, which FIX-207's readings only add to. */
export function maskAsVersion16(text: string, kind: "script" | "text" | "query" | "log", context: MaskContext = {}): string {
  ternaryRead = false;
  try {
    return maskAsVersion19(text, kind, context);
  } finally {
    ternaryRead = true;
  }
}

/** For the tests: what version 19 (FIX-249) makes of a text, which FIX-248's readings only add to. */
export function maskAsVersion19(text: string, kind: "script" | "text" | "query" | "log", context: MaskContext = {}): string {
  lineRead = false;
  setWideNames(false);
  try {
    return maskAsVersion20(text, kind, context);
  } finally {
    lineRead = true;
    setWideNames(true);
  }
}

/** For the tests: what version 20 (FIX-248) makes of a text, which FIX-284's readings only add to. */
export function maskAsVersion20(text: string, kind: "script" | "text" | "query" | "log", context: MaskContext = {}): string {
  residueRead = false;
  try {
    return maskAsVersion22(text, kind, context);
  } finally {
    residueRead = true;
  }
}

/** For the tests: what version 22 (FIX-283) makes of a text, which FIX-305's and FIX-295's readings only add to. */
export function maskAsVersion22(text: string, kind: "script" | "text" | "query" | "log", context: MaskContext = {}): string {
  unclosedBraceRead = false;
  setUnclosedBraceRead(false);
  followRead = false;
  try {
    return maskAsVersion24(text, kind, context);
  } finally {
    unclosedBraceRead = true;
    setUnclosedBraceRead(true);
    followRead = true;
  }
}

/** For the tests: what version 23 (FIX-305) makes of a text, which FIX-295's readings only add to. */
export function maskAsVersion23(text: string, kind: "script" | "text" | "query" | "log", context: MaskContext = {}): string {
  followRead = false;
  try {
    return maskAsVersion24(text, kind, context);
  } finally {
    followRead = true;
  }
}

/** For the tests: what version 24 (FIX-295) makes of a text, before FIX-241 narrowed FIX-147's and FIX-148's catch-alls. */
export function maskAsVersion24(text: string, kind: "script" | "text" | "query" | "log", context: MaskContext = {}): string {
  narrowRead = false;
  try {
    return maskAsVersion25(text, kind, context);
  } finally {
    narrowRead = true;
  }
}

/** For the tests: what version 25 (FIX-241) makes of a text, which FIX-181's reading only adds to. */
export function maskAsVersion25(text: string, kind: "script" | "text" | "query" | "log", context: MaskContext = {}): string {
  leftoverRead = false;
  try {
    if (kind === "script") return maskScript(text, false, context).value;
    if (kind === "log") return maskLogLine(text, context).value;
    return maskText(text, kind, context);
  } finally {
    leftoverRead = true;
  }
}

/** A string of a run's result with its secrets masked, and how many were; `name=value` pairs stay (B-216: logs only). */
export function maskResultString(text: string, context: MaskContext = {}): { value: string; count: number } {
  return stable(text, (value, count) => maskFreeText(value, "text", { ...context, drop: false }, count, false));
}
