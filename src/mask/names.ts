// What names a secret and what a credential looks like (reviews/07 §4.5), read from masking.json by the
// masking and, through src/analyzer/api.ts, by the analyzer's data rules (B-240). Pure: no I/O.

import maskingData from "./masking.json" with { type: "json" };

interface PatternEntry {
  readonly id: string;
  readonly pattern: string;
  readonly flags: string;
  readonly verified: boolean;
  /** `text` only: applies to log lines, not to the strings of a result. */
  readonly logsOnly?: boolean;
}

const DATA = maskingData as { fieldNames: PatternEntry[]; values: PatternEntry[]; text: PatternEntry[] };

const compile = (entries: readonly PatternEntry[]): Array<{ id: string; regex: RegExp }> =>
  entries.map((e) => ({ id: e.id, regex: new RegExp(e.pattern, e.flags) }));
const secretNames = compile(DATA.fieldNames);
const secretValues = compile(DATA.values);

/** `clientSecret` → `client_secret`, `glide.smtp.password` → `glide_smtp_password`: the form fieldNames match. */
export function normalizeName(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toLowerCase();
}

/** True when a field, key or property name looks like it holds a secret. */
export function isSecretFieldName(name: string): boolean {
  const normalized = normalizeName(name);
  return secretNames.some((p) => p.regex.test(normalized));
}

/** The id of the value pattern a string matches (`bearer`, `jwt`, …), if it looks like a credential. */
export function secretValueKind(value: string): string | undefined {
  return secretValues.find((p) => p.regex.test(value))?.id;
}

/** Patterns that find credentials inside free text, as global regular expressions. */
export function secretTextPatterns(where: "result" | "logs"): Array<{ id: string; regex: RegExp }> {
  return DATA.text
    .filter((e) => where === "logs" || !e.logsOnly)
    .map((e) => ({ id: e.id, regex: new RegExp(e.pattern, e.flags.includes("g") ? e.flags : `${e.flags}g`) }));
}
