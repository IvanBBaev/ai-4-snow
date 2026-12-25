// The value of `--allow` (B-260): `RULE`, or `RULE:<table>`. One parser for the policy, for a list of
// allowed entries (B-908) and for a story frame, where only the qualified form exists (B-948).
// Strict: nothing is trimmed, split or folded, so a value that is not exactly one entry is refused
// and never read as a wider one. Whether the rule exists, and what its approval may unlock, is the
// policy's question (prerun.ts). Pure: no I/O.

/** What a rule's qualifier names. A class for EXEC-UNKNOWN-EFFECT is added here by B-274. */
export type QualifierKind = "table";

const RULE_ID = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/;

/** How each kind of qualifier is written, and what an error calls it. */
const QUALIFIERS: Record<QualifierKind, { form: RegExp; name: string }> = {
  table: { form: /^[a-z0-9_]{1,80}$/, name: "a table name in lower case" },
};

export interface AllowEntry {
  rule: string;
  /** The table the approval is for; absent for a bare rule. */
  qualifier?: string;
  /** The entry as `--allow` writes it: two values are the same approval exactly when their keys are equal. */
  key: string;
}

export type ParsedAllow = { ok: true; entry: AllowEntry } | { ok: false; error: string };

export interface ParseAllowOptions {
  /** Refuse a bare rule: a list of approvals, or a story frame. */
  qualifiedOnly?: boolean;
  /** The kind of qualifier a rule takes; a table without it. */
  kindOf?: (rule: string) => QualifierKind | undefined;
}

/** Reads one `--allow` value. An `error` says what is wrong, without the flag's name and value. */
export function parseAllow(value: string, options: ParseAllowOptions = {}): ParsedAllow {
  const refuse = (error: string): ParsedAllow => ({ ok: false, error });
  if (value.includes(",")) return refuse("one rule for each --allow; repeat the flag for the next one");
  const colon = value.indexOf(":");
  const rule = colon < 0 ? value : value.slice(0, colon);
  if (!RULE_ID.test(rule)) return refuse("not a rule ID, or <RULE>:<table>");
  if (colon < 0) {
    if (options.qualifiedOnly) return refuse("name the table too, as <RULE>:<table>; a rule alone approves nothing here");
    return { ok: true, entry: { rule, key: rule } };
  }
  const kind = QUALIFIERS[options.kindOf?.(rule) ?? "table"];
  const qualifier = value.slice(colon + 1);
  if (!kind.form.test(qualifier)) return refuse(`not ${kind.name} after the rule ID`);
  return { ok: true, entry: { rule, qualifier, key: `${rule}:${qualifier}` } };
}

/**
 * A finding's table as `--allow` names it: trimmed and in lower case, as the rules compare tables.
 * `undefined` for a text no table can have as its name, which no flag can then approve.
 */
export function allowTableOf(table: string): string | undefined {
  const name = table.trim().toLowerCase();
  return QUALIFIERS.table.form.test(name) ? name : undefined;
}
