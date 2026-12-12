// Secret redaction of run output (reviews/07 §4.5 and §7.5, SEC-R-17, B-216). Pure: no I/O.
//
// Applied by the CLI to the result and the log lines of every run, before stdout, the spill
// file (--out or the truncated spill) and history. A value is replaced by
// "[REDACTED:secret]" when its key names a secret (secret-patterns.json fieldNames), when the
// whole value looks like a credential (values: PEM key, Bearer, Basic, JWT), and a credential
// inside a longer string is replaced in place (text). Only `--allow DATA-SECRET-FIELD` turns it
// off, for one run and never on a protected instance; history is always redacted.
// This is an accident guard, not a boundary: a script can encode a secret past it.
// PII redaction (`--redact pii`) is B-227. maskText and maskUrl apply the same patterns to the
// conditions and endpoints of the instance knowledge before they are stored (OD-17).

import { isSecretFieldName, secretTextPatterns, secretValueKind } from "./analyzer/api.js";
import { SECRET_REDACTION_RULE } from "./analyzer/policy/prerun.js";

export const REDACTED = "[REDACTED:secret]";

/** Deeper values are replaced whole (fail closed) rather than walked. */
const MAX_DEPTH = 256;

const RESULT_TEXT = secretTextPatterns("result");
const LOG_TEXT = secretTextPatterns("logs");

export interface Redacted<T> {
  value: T;
  /** How many values (or credentials inside strings) were replaced. */
  redactions: number;
}

/** True when the run's output may show secrets: `--allow DATA-SECRET-FIELD`, never on a protected instance. */
export function secretsAllowed(allow: readonly string[], isProtected: boolean): boolean {
  return !isProtected && allow.includes(SECRET_REDACTION_RULE);
}

function redactString(text: string, patterns: ReadonlyArray<{ regex: RegExp }>): Redacted<string> {
  if (secretValueKind(text) !== undefined || secretValueKind(text.trim()) !== undefined) return { value: REDACTED, redactions: 1 };
  let redactions = 0;
  let value = text;
  for (const { regex } of patterns) {
    regex.lastIndex = 0;
    value = value.replace(regex, () => {
      redactions++;
      return REDACTED;
    });
  }
  return { value, redactions };
}

/** A secret key hides any value that could hold one; null, booleans and empty values say nothing. */
function hidesValue(value: unknown): boolean {
  if (value === null || value === undefined || typeof value === "boolean" || value === "") return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value as object).length > 0;
  return true;
}

/** A copy of a JSON value with secrets replaced; the input is not changed. */
export function redactValue(value: unknown): Redacted<unknown> {
  let redactions = 0;
  const visit = (item: unknown, depth: number): unknown => {
    if (typeof item === "string") {
      const r = redactString(item, RESULT_TEXT);
      redactions += r.redactions;
      return r.value;
    }
    if (item === null || typeof item !== "object") return item;
    if (depth >= MAX_DEPTH) {
      redactions++;
      return REDACTED;
    }
    if (Array.isArray(item)) return item.map((entry) => visit(entry, depth + 1));
    // fromEntries defines own properties, so a "__proto__" key stays a plain key.
    return Object.fromEntries(
      Object.entries(item as Record<string, unknown>).map(([key, entry]) => {
        if (isSecretFieldName(key) && hidesValue(entry)) {
          redactions++;
          return [key, REDACTED];
        }
        return [key, visit(entry, depth + 1)];
      }),
    );
  };
  const redacted = visit(value, 0);
  return { value: redacted, redactions };
}

/** Log lines with credentials replaced, including `password=…` / `token: …` pairs. */
export function redactLogs(lines: readonly string[]): Redacted<string[]> {
  let redactions = 0;
  const value = lines.map((line) => {
    const r = redactString(line, LOG_TEXT);
    redactions += r.redactions;
    return r.value;
  });
  return { value, redactions };
}

/**
 * Free text of the knowledge (a condition, qualifier or join clause) with credentials masked in
 * place, as in log lines (OD-17): the rest of the text stays whole.
 */
export function maskText(text: string): string {
  return redactString(text, LOG_TEXT).value;
}

/** URL parameter names that carry credentials besides the secret field names (`?key=`, `&sig=`). */
const SECRET_URL_PARAM = /^(key|sig|signature|auth|authorization|credentials?)$/i;

/**
 * An endpoint URL whole (OD-17) with its credentials masked: the user info (`user:pass@`), the
 * values of query and fragment parameters whose names look secret (`api_key`, `token`, `sig`),
 * and credentials anywhere in it (a bearer token, a JWT, `password=…`).
 */
export function maskUrl(url: string): string {
  const masked = url
    .replace(/^(\s*(?:[a-z][a-z0-9+.-]*:)?\/\/|\s*)([^/?#\\\s]*)@/i, (_all, start: string) => `${start}${REDACTED}@`)
    .replace(/([?&#;])([^=&#;\s]+)=([^&#;\s]*)/g, (all, sep: string, name: string, value: string) =>
      value && (isSecretFieldName(name) || SECRET_URL_PARAM.test(name)) ? `${sep}${name}=${REDACTED}` : all,
    );
  return maskText(masked);
}

/**
 * The redacted result, logs and platform lines of a run, and the count; `result` and
 * `platformLog` stay absent when they were. It never throws: if redaction fails, the result
 * and every line are withheld (fail closed).
 */
export function redactRun(run: { returned: boolean; result?: unknown; logs: readonly string[]; platformLog?: readonly string[] }): {
  result?: unknown;
  logs: string[];
  platformLog?: string[];
  redactions: number;
} {
  try {
    const logs = redactLogs(run.logs);
    // Platform lines are log lines the platform wrote itself (B-255): the same patterns.
    const platform = run.platformLog ? redactLogs(run.platformLog) : undefined;
    const lines = { logs: logs.value, ...(platform ? { platformLog: platform.value } : {}) };
    const lineRedactions = logs.redactions + (platform?.redactions ?? 0);
    if (!run.returned) return { ...lines, redactions: lineRedactions };
    const result = redactValue(run.result);
    return { result: result.value, ...lines, redactions: result.redactions + lineRedactions };
  } catch {
    const logs = run.logs.map(() => REDACTED);
    const platformLog = run.platformLog?.map(() => REDACTED);
    return {
      ...(run.returned ? { result: REDACTED } : {}),
      logs,
      ...(platformLog ? { platformLog } : {}),
      redactions: logs.length + (platformLog?.length ?? 0) + (run.returned ? 1 : 0),
    };
  }
}
