// Secret redaction of run output (reviews/07 §4.5 and §7.5, SEC-R-17, B-216). Pure: no I/O.
//
// Applied by the CLI to the result and the log lines of every run, and to every other text the
// instance sends back (platformLog, platformError, platformMessages, a script error's message
// and stack), before stdout, the spill file (--out or the truncated spill) and history. A value is replaced by
// "[REDACTED:secret]" when its key names a secret (secret-patterns.json fieldNames) or when the
// whole value looks like a credential (values: PEM key, Bearer, Basic, JWT). Inside a longer
// string, credentials, vendor tokens (AWS, Slack, Stripe, …) and the user info and webhook paths
// of URLs are replaced in place, and in log lines also the literal compared with or assigned to
// a secret-named identifier (`password=…`, `token == "…"`) (src/mask/, B-250). Only
// `--allow DATA-SECRET-FIELD` turns it off, for one run and never on a protected instance;
// history is always redacted. This is an accident guard, not a boundary: a script can encode a
// secret past it. PII redaction (`--redact pii`) is B-231. The instance knowledge is masked by
// src/mask/ too, with its stricter URL rule (OD-21 P9).

import type { SECRET_REDACTION_RULE } from "./analyzer/policy/prerun.js";
import { isCredentialKey, MARKER, maskLogLine, maskResultString, maskSourceLines, type MaskContext } from "./mask/index.js";
import { isSecretFieldName, secretTextPatterns, secretValueKind } from "./mask/names.js";
import type { CappedResult, CaptureContext, PlatformMessages, RecordRef, ScriptError } from "./protocol.js";

export const REDACTED = MARKER;

/**
 * The rule whose `--allow` shows secrets, by its literal type: the build fails when the policy's name differs. The
 * analyzer's bundle imports this module, so this module imports nothing of the analyzer (FIX-160);
 * test/redact.test.js compares the two values.
 */
export const REDACTION_RULE: typeof SECRET_REDACTION_RULE = "DATA-SECRET-FIELD";

/** Deeper values are replaced whole (fail closed) rather than walked. */
const MAX_DEPTH = 256;

/** The credential formats of results (PEM, bearer, basic, JWT), for text from local files (secretSpans, B-251). */
const RESULT_TEXT = secretTextPatterns("result");

export interface Redacted<T> {
  value: T;
  /** How many values (or credentials inside strings) were replaced. */
  redactions: number;
}

/** True when the run's output may show secrets: `--allow DATA-SECRET-FIELD`, never on a protected instance. */
export function secretsAllowed(allow: readonly string[], isProtected: boolean): boolean {
  return !isProtected && allow.includes(REDACTION_RULE);
}

function redactString(text: string, logs: boolean, context: MaskContext): Redacted<string> {
  const { value, count } = logs ? maskLogLine(text, context) : maskResultString(text, context);
  return { value, redactions: count };
}

/** A secret key hides any value that could hold one; null, booleans and empty values say nothing. */
function hidesValue(value: unknown): boolean {
  if (value === null || value === undefined || typeof value === "boolean" || value === "") return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value as object).length > 0;
  return true;
}

/** A secret key, or text under the name of a credential header or a session (`Authorization`, `Cookie`; B-240). */
const hidesEntry = (key: string, entry: unknown): boolean =>
  hidesValue(entry) && (isSecretFieldName(key) || ((typeof entry === "string" || Array.isArray(entry)) && isCredentialKey(key)));

/**
 * The entries of an object of a result with their names masked as its strings are (`counts[gr.getValue("u_note")]++`
 * makes a name of a value, B-241) and their values by `visit`. `name` masks one name.
 */
function maskEntries(item: object, name: (key: string) => string, visit: (key: string, entry: unknown) => unknown): Record<string, unknown> {
  const entries = Object.entries(item);
  const names = entries.map(([key]) => name(key));
  // The names that stay as they are keep theirs; only a masked one gets a number.
  const taken = new Set(entries.flatMap(([key], i) => (names[i] === key ? [key] : [])));
  // Per masked name the number to try next, so that many that mask alike stay linear.
  const numbers = new Map<string, number>();
  const untaken = (masked: string): string => {
    let free = masked;
    let n = numbers.get(masked) ?? 1;
    if (n > 1) free = `${masked} (${n})`;
    while (taken.has(free)) free = `${masked} (${++n})`;
    numbers.set(masked, n + 1);
    taken.add(free);
    return free;
  };
  // fromEntries defines own properties, so a "__proto__" key stays a plain key.
  return Object.fromEntries(entries.map(([key, entry], i) => [names[i] === key ? key : untaken(names[i] as string), visit(key, entry)]));
}

/** A copy of a JSON value with secrets replaced; the input is not changed. `context`: the instance's host, whose URLs keep their sys_ids. */
export function redactValue(value: unknown, context: MaskContext = {}): Redacted<unknown> {
  let redactions = 0;
  // The rows of a result share their names, so each is read once.
  const names = new Map<string, Redacted<string>>();
  const name = (key: string): string => {
    let r = names.get(key);
    if (!r) names.set(key, (r = redactString(key, false, context)));
    redactions += r.redactions;
    return r.value;
  };
  const visit = (item: unknown, depth: number): unknown => {
    if (typeof item === "string") {
      const r = redactString(item, false, context);
      redactions += r.redactions;
      return r.value;
    }
    if (item === null || typeof item !== "object") return item;
    if (depth >= MAX_DEPTH) {
      redactions++;
      return REDACTED;
    }
    if (Array.isArray(item)) return item.map((entry) => visit(entry, depth + 1));
    return maskEntries(item, name, (key, entry) => {
      if (!hidesEntry(key, entry)) return visit(entry, depth + 1);
      redactions++;
      return REDACTED;
    });
  };
  const redacted = visit(value, 0);
  return { value: redacted, redactions };
}

/**
 * The last run of a long name that the wrapper cut (`clip` in protocol.ts): what is left of a credential need not look like
 * one, so a long run goes, and a short one with a digit; a plain word stays.
 */
const CUT_NAME = /(?:[^\s,{}]{20,}|(?=[^\s,{}\d]*\d)[^\s,{}]+)\u2026/g;

/** The shape of a result above the cap with the names in it masked; its texts say types and lengths, under any name (B-241). */
function redactShape(shape: unknown, context: MaskContext): Redacted<unknown> {
  let redactions = 0;
  const mask = (text: string): string => {
    const r = redactString(text, false, context);
    redactions += r.redactions;
    return r.value.replace(CUT_NAME, () => {
      redactions++;
      return `${REDACTED}\u2026`;
    });
  };
  const visit = (item: unknown): unknown => (typeof item === "string" ? mask(item) : item);
  const isObject = shape !== null && typeof shape === "object" && !Array.isArray(shape);
  return { value: isObject ? maskEntries(shape, mask, (_key, entry) => visit(entry)) : visit(shape), redactions };
}

/** Log lines with credentials replaced, including `password=…`, `token: …` and `token == "…"` pairs. */
export function redactLogs(lines: readonly string[], context: MaskContext = {}): Redacted<string[]> {
  let redactions = 0;
  const value = lines.map((line) => {
    const r = redactString(line, true, context);
    redactions += r.redactions;
    return r.value;
  });
  return { value, redactions };
}

/** The text fields of a run that hold instance output, as log lines: the platform's lines and a script error (B-255, B-250). */
interface RunText {
  logs: readonly string[];
  platformLog?: readonly string[];
  platformError?: string;
  error?: ScriptError;
  platformMessages?: PlatformMessages;
  capture?: CaptureContext;
  /** A result above the cap: its length and shape (B-613). */
  capped?: CappedResult;
}

/**
 * A name, quoted or bare, then an assignment, a comparison or (after a quoted name) a comma:
 * `SN_PASSWORD=`, `"client_secret": `, `cfg["password"] =`, `gr.api_key == `, `('password', `.
 */
const NAMED_VALUE = /(["'`])([A-Za-z_][\w.-]*)\1\s*(?:\]\s*)?(?:!==?|===?|[:=,])\s*|(?<![\w$.-])([A-Za-z_][\w.-]*)\s*(?:!==?|===?|[:=])\s*/g;

/** The password of a URL's user info (`scheme://user:<password>@`); the scheme is bounded to keep the scan linear. */
const URL_PASSWORD = /(\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s/?#@:]*:)([^\s/?#]*)@/gi;

/** A quoted string (its content in group 2), as a rule quotes a script's literal. */
const QUOTED = /(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g;

/** A name that only ends in a secret word (`mypassword`, `x.token`), the names `password=…` in log lines has. */
const SECRET_SUFFIX = /(password|passwd|pwd|secret|token|api_?key|private_?key)$/i;

function isSecretKey(name: string): boolean {
  return isSecretFieldName(name) || SECRET_SUFFIX.test(name);
}

/** The value at `start` without its quotes: up to its closing quote or, unquoted, to the end of the line. */
function valueAt(text: string, start: number): { from: number; to: number; end: number } {
  const quote = text[start] ?? "";
  if (quote !== '"' && quote !== "'" && quote !== "`") {
    const newline = text.indexOf("\n", start);
    const end = newline === -1 ? text.length : newline;
    return { from: start, to: end, end };
  }
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === quote) return { from: start + 1, to: i, end: i + 1 };
    else if (text[i] === "\n") return { from: start + 1, to: i, end: i };
  }
  return { from: start + 1, to: text.length, end: text.length };
}

/** A sorted list of disjoint `[start, end)` ranges of a text that hold credentials. */
export type SecretSpans = ReadonlyArray<readonly [number, number]>;

/** The values after secret-named keys (see secretSpans). */
function namedValueSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  NAMED_VALUE.lastIndex = 0;
  for (let match = NAMED_VALUE.exec(text); match; match = NAMED_VALUE.exec(text)) {
    if (!isSecretKey(match[2] ?? match[3] ?? "")) continue;
    const { from, to, end } = valueAt(text, match.index + match[0].length);
    if (to > from && !text.startsWith(REDACTED, from)) spans.push([from, to]);
    NAMED_VALUE.lastIndex = Math.max(NAMED_VALUE.lastIndex, end);
  }
  return spans;
}

/** Credentials by their form alone: a URL's password, PEM, bearer, basic, JWT, or a whole text that is one. */
function credentialSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  URL_PASSWORD.lastIndex = 0;
  for (let match = URL_PASSWORD.exec(text); match; match = URL_PASSWORD.exec(text)) {
    const from = match.index + (match[1]?.length ?? 0);
    if (match[2]) spans.push([from, from + match[2].length]);
  }
  const trimmed = text.trim();
  if (trimmed && secretValueKind(trimmed) !== undefined) spans.push([text.indexOf(trimmed), text.indexOf(trimmed) + trimmed.length]);
  for (const { regex } of RESULT_TEXT) {
    regex.lastIndex = 0;
    for (let match = regex.exec(text); match; match = regex.exec(text)) {
      if (match[0] === "") regex.lastIndex++;
      else spans.push([match.index, match.index + match[0].length]);
    }
  }
  return spans;
}

function merge(spans: Array<[number, number]>): SecretSpans {
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: Array<[number, number]> = [];
  for (const [from, to] of spans) {
    const last = merged[merged.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

/**
 * Where text read from a local file and shown back (an analyzer finding's snippet, a
 * suppression's reason; B-251) holds credentials: the whole value after a secret-named key (the
 * field-name rule of B-216, or a name ending in a secret word) up to its closing quote or,
 * unquoted, to the end of the line, so a password with spaces or punctuation never shows in part;
 * the password of a URL's user info; and the credential formats of results (PEM, bearer, basic,
 * JWT). Linear in the length of the text.
 */
export function secretSpans(text: string): SecretSpans {
  return merge([...namedValueSpans(text), ...credentialSpans(text)]);
}

/** `text.slice(from, to)` with every secret span that reaches into it shown as one marker. */
export function maskSlice(text: string, spans: SecretSpans, from = 0, to = text.length): string {
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (spans[mid]![1] <= from) low = mid + 1;
    else high = mid;
  }
  let out = "";
  let at = from;
  for (let i = low; i < spans.length && spans[i]![0] < to; i++) {
    const [start, end] = spans[i]!;
    out += text.slice(at, Math.max(at, start)) + REDACTED;
    at = Math.min(to, end);
  }
  return out + text.slice(at, to);
}

/** `text` with its credentials masked (see secretSpans). */
export function maskLine(text: string): string {
  return maskSlice(text, secretSpans(text));
}

const WORD = /[A-Za-z0-9_$]+/g;

/** An unquoted value that is a call (`gs.getProperty('x')`, `new X(`): script code, not a secret's own text. */
const CALL = /^(new\s+)?[A-Za-z_$][\w$]*(\s*\.\s*[A-Za-z_$][\w$]*)*\s*\(/;

const NO_WORDS: ReadonlySet<string> = new Set();

/**
 * The words of the secret value that position `column` (1-based) of `line` sits in. A finding
 * there is about the secret's own text, and its message can quote a word of it: a password that
 * parses as a name is reported as an undeclared name (B-251). An unquoted call is script code,
 * whose names the message may show. `cache` keeps the words per value, by its start.
 */
export function secretWordsAt(
  line: string,
  column: number,
  spans: SecretSpans = secretSpans(line),
  cache: Map<number, ReadonlySet<string>> = new Map(),
): ReadonlySet<string> {
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (spans[mid]![1] <= column - 1) low = mid + 1;
    else high = mid;
  }
  const span = spans[low];
  if (!span || span[0] > column - 1) return NO_WORDS;
  let words = cache.get(span[0]);
  if (!words) {
    const value = line.slice(span[0], span[1]);
    const code = !/["'`]/.test(line[span[0] - 1] ?? "") && CALL.test(value);
    cache.set(span[0], (words = code ? NO_WORDS : new Set(value.match(WORD) ?? [])));
  }
  return words;
}

/** `text` with every word in `words` shown as the marker. */
function maskWords(text: string, words: ReadonlySet<string>): string {
  return words.size ? text.replace(WORD, (word) => (words.has(word) ? REDACTED : word)) : text;
}

/**
 * Text an analyzer rule wrote about a script (a finding's message, fix or suggestions; B-251)
 * with credentials masked: their forms (secretSpans without the KEY=value rule, since a rule's
 * own `gr.u_api_token: …` is prose), a quoted literal that is one of the script's secret
 * `values`, and the `words` of the secret value the finding sits in.
 */
export function maskRuleText(text: string, values: ReadonlySet<string>, words: ReadonlySet<string>): string {
  const spans = credentialSpans(text);
  if (values.size) {
    QUOTED.lastIndex = 0;
    for (let match = QUOTED.exec(text); match; match = QUOTED.exec(text)) {
      if (match[2] && values.has(match[2])) spans.push([match.index + 1, match.index + 1 + match[2].length]);
    }
  }
  return maskWords(maskSlice(text, merge(spans)), words);
}

/** The text fields of a run after redaction. */
interface RedactedText {
  logs: string[];
  platformLog?: string[];
  platformError?: string;
  error?: ScriptError;
  platformMessages?: PlatformMessages;
  capture?: CaptureContext;
  capped?: CappedResult;
}

/**
 * Each text field of `run` that is present, through `line`, and the shape of a capped result through `shape`; absent
 * fields stay absent.
 */
function mapRunText(run: RunText, line: (text: string) => string, shape: (value: unknown) => unknown): RedactedText {
  const { capped, capture, error, platformMessages } = run;
  const named = (record: RecordRef): RecordRef => (record.name === undefined ? record : { ...record, name: line(record.name) });
  return {
    logs: run.logs.map(line),
    ...(run.platformLog ? { platformLog: run.platformLog.map(line) } : {}),
    ...(run.platformError !== undefined ? { platformError: line(run.platformError) } : {}),
    ...(error
      ? {
          error: {
            ...error,
            message: line(error.message),
            ...(error.stack !== undefined ? { stack: line(error.stack) } : {}),
            ...(error.source ? { source: maskSourceLines(error.source, line) } : {}),
          },
        }
      : {}),
    ...(platformMessages
      ? {
          platformMessages: {
            ...(platformMessages.error ? { error: platformMessages.error.map(line) } : {}),
            ...(platformMessages.info ? { info: platformMessages.info.map(line) } : {}),
          },
        }
      : {}),
    ...(capture
      ? {
          capture: {
            ...(capture.updateSet ? { updateSet: named(capture.updateSet) } : {}),
            ...(capture.application ? { application: named(capture.application) } : {}),
          },
        }
      : {}),
    ...(capped ? { capped: { ...capped, shape: shape(capped.shape) } } : {}),
  };
}

/**
 * The redacted result and text of a run, and the count; fields stay absent when they were. Every
 * text the instance sent besides the result is a log line: `logs`, the platform's own lines
 * (`platformLog`, `platformError`, B-255), a script error's `message` and `stack` (a compile
 * error's is the platform's line; a result marker's excerpt is part of the result) and the
 * session messages (`platformMessages`), and the names people gave the current update set and
 * application (`capture`, B-241). The script's own lines around a compile error (`error.source`)
 * are log lines too: their code around a value stays, since the error can be there. It never throws: if redaction fails,
 * the result and every text are withheld (fail closed). `context`: the instance's host, whose URLs keep their sys_ids.
 */
export function redactRun(
  run: RunText & { returned: boolean; result?: unknown },
  context: MaskContext = {},
): RedactedText & { result?: unknown; redactions: number } {
  try {
    let redactions = 0;
    const line = (value: string): string => {
      const redacted = redactString(value, true, context);
      redactions += redacted.redactions;
      return redacted.value;
    };
    const text = mapRunText(run, line, (value) => {
      const shape = redactShape(value, context);
      redactions += shape.redactions;
      return shape.value;
    });
    if (!run.returned) return { ...text, redactions };
    const result = redactValue(run.result, context);
    return { result: result.value, ...text, redactions: redactions + result.redactions };
  } catch {
    let withheld = 0;
    const withhold = (): string => {
      withheld++;
      return REDACTED;
    };
    const text = mapRunText(run, withhold, withhold);
    return { ...(run.returned ? { result: REDACTED } : {}), ...text, redactions: withheld + (run.returned ? 1 : 0) };
  }
}
