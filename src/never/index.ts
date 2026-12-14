// NEVER-LIST (B-019; OD-42 D6, OD-53 I4-U3): the one versioned data file of what ai-4-snow never
// sends, on every profile and whatever the flags, and the matchers every place uses. Pure: no I/O.
//
// A leaf: it imports its data file only, never the analyzer, the CLI or the output, so each place
// that enforces the list (the analyzer today; `before()`, the change set's and the frame's
// validators in their own items) reads the same rows. The file is validated when this module
// loads, and an invalid file throws: nothing runs with a list it cannot read (fail closed).
//
// Rows of scope `everywhere` apply to every run, rows of scope `frame` only inside a story frame
// (none yet). Names are compared trimmed and in lower case; a pattern's trailing `*` matches by
// prefix.

import neverData from "./never-v1.json" with { type: "json" };

export type NeverScope = "everywhere" | "frame";
export type NeverOp = "insert" | "update" | "delete";

export const NEVER_SCOPES: readonly NeverScope[] = ["everywhere", "frame"];
export const NEVER_OPS: readonly NeverOp[] = ["insert", "update", "delete"];

interface MatcherBase {
  /** Unique across the file, kebab-case. */
  readonly id: string;
  /** The decisions and facts the matcher comes from. */
  readonly source: string;
  /** False for names no family has confirmed yet. */
  readonly verified: boolean;
}

/** Record writes on a table: one of `ops` on a table one of `tables` matches. */
export interface NeverTableMatcher extends MatcherBase {
  readonly tables: readonly string[];
  readonly ops: readonly NeverOp[];
  /** Only a write that sets one of these fields matches (NEVER-TABLE-ACCESS). */
  readonly fields?: readonly string[];
  /** With `fields`: a write that sets a field whose name is known only at run time matches too. */
  readonly fieldNamedAtRunTime?: boolean;
}

/** Writes of a system property whose name one of `properties` matches. */
export interface NeverPropertyMatcher extends MatcherBase {
  readonly properties: readonly string[];
}

export type NeverMatcher = NeverTableMatcher | NeverPropertyMatcher;

export interface NeverRow {
  /** The row's id, named in docs/story/story-v1.md section 13. */
  readonly id: string;
  readonly scope: NeverScope;
  /** The rule ID a finding of this row carries. */
  readonly rule: string;
  readonly match: readonly NeverMatcher[];
  readonly source: string;
  /** True only when every matcher is verified. */
  readonly verified: boolean;
}

export interface NeverList {
  /** Bumped by every row added or changed. */
  readonly version: number;
  readonly rows: readonly NeverRow[];
}

/** A row and the matcher of it that matched a name, with the pattern that did. */
export interface NeverHit<M extends NeverMatcher = NeverMatcher> {
  readonly row: NeverRow;
  readonly matcher: M;
  readonly pattern: string;
}

/** Outside a story frame only the `everywhere` rows apply; inside one, every row. */
export interface NeverPlace {
  frame?: boolean;
}

// ---------------------------------------------------------------------------------------
// Validation

const RULE_ID = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/;
const MATCHER_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const PATTERN = /^[a-z0-9_][a-z0-9_.-]*\*?$/;
const FIELD = /^[a-z][a-z0-9_]*$/;
const LIST_KEYS: ReadonlySet<string> = new Set(["$comment", "version", "rows"]);
const ROW_KEYS: ReadonlySet<string> = new Set(["id", "scope", "rule", "match", "source", "verified"]);
const MATCHER_KEYS: ReadonlySet<string> = new Set(["id", "tables", "ops", "fields", "fieldNamedAtRunTime", "properties", "source", "verified"]);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/**
 * Every problem of a never list as data, or none. A list with a problem is refused whole: unknown
 * keys, a scope or op outside the lists, an empty list, a duplicate id, pattern or op, a version
 * that is not a positive integer, a pattern that is not lower case.
 */
export function neverListProblems(data: unknown): string[] {
  const problems: string[] = [];
  if (!isRecord(data)) return ["the never list is not a JSON object"];
  for (const key of Object.keys(data)) if (!LIST_KEYS.has(key)) problems.push(`unknown key "${key}"`);
  if (!Number.isInteger(data.version) || (data.version as number) < 1) problems.push("version must be a positive integer");
  if (!Array.isArray(data.rows) || data.rows.length === 0) {
    problems.push("rows must be a non-empty array");
    return problems;
  }
  const rowIds = new Set<string>();
  const matcherIds = new Set<string>();
  data.rows.forEach((row: unknown, r) => {
    const at = `rows[${r}]`;
    if (!isRecord(row)) {
      problems.push(`${at} is not an object`);
      return;
    }
    for (const key of Object.keys(row)) if (!ROW_KEYS.has(key)) problems.push(`${at}: unknown key "${key}"`);
    if (typeof row.id !== "string" || !RULE_ID.test(row.id)) problems.push(`${at}.id must be a rule ID such as NEVER-EVIDENCE`);
    else if (rowIds.has(row.id)) problems.push(`${at}.id ${row.id} is a duplicate`);
    else rowIds.add(row.id);
    if (!NEVER_SCOPES.includes(row.scope as NeverScope)) problems.push(`${at}.scope must be one of ${NEVER_SCOPES.join(", ")}`);
    if (typeof row.rule !== "string" || !RULE_ID.test(row.rule)) problems.push(`${at}.rule must be a rule ID such as NEVER-EVIDENCE`);
    if (!isText(row.source)) problems.push(`${at}.source must be a non-empty string`);
    if (typeof row.verified !== "boolean") problems.push(`${at}.verified must be true or false`);
    if (!Array.isArray(row.match) || row.match.length === 0) {
      problems.push(`${at}.match must be a non-empty array`);
      return;
    }
    row.match.forEach((matcher: unknown, m) => problems.push(...matcherProblems(matcher, `${at}.match[${m}]`, matcherIds)));
    const verified = row.match.every((matcher: unknown) => isRecord(matcher) && matcher.verified === true);
    if (typeof row.verified === "boolean" && row.verified !== verified) {
      problems.push(`${at}.verified must be ${verified}: a row is verified exactly when each of its matchers is`);
    }
  });
  return problems;
}

function matcherProblems(matcher: unknown, at: string, ids: Set<string>): string[] {
  const problems: string[] = [];
  if (!isRecord(matcher)) return [`${at} is not an object`];
  for (const key of Object.keys(matcher)) if (!MATCHER_KEYS.has(key)) problems.push(`${at}: unknown key "${key}"`);
  if (typeof matcher.id !== "string" || !MATCHER_ID.test(matcher.id)) problems.push(`${at}.id must be a kebab-case id such as evidence-change`);
  else if (ids.has(matcher.id)) problems.push(`${at}.id ${matcher.id} is a duplicate`);
  else ids.add(matcher.id);
  if (!isText(matcher.source)) problems.push(`${at}.source must be a non-empty string`);
  if (typeof matcher.verified !== "boolean") problems.push(`${at}.verified must be true or false`);
  const kinds = ["tables", "properties"].filter((kind) => kind in matcher);
  if (kinds.length !== 1) {
    problems.push(`${at} must have exactly one of tables and properties`);
    return problems;
  }
  if (kinds[0] === "properties") {
    problems.push(...listProblems(matcher.properties, `${at}.properties`, patternProblem));
    for (const key of ["ops", "fields", "fieldNamedAtRunTime"]) if (key in matcher) problems.push(`${at}.${key} belongs to a tables matcher`);
    return problems;
  }
  problems.push(...listProblems(matcher.tables, `${at}.tables`, patternProblem));
  problems.push(...listProblems(matcher.ops, `${at}.ops`, (op) => (NEVER_OPS.includes(op as NeverOp) ? undefined : `must be one of ${NEVER_OPS.join(", ")}`)));
  if ("fields" in matcher) {
    problems.push(...listProblems(matcher.fields, `${at}.fields`, (field) => (FIELD.test(field) ? undefined : "is not a lower-case field name")));
  }
  if ("fieldNamedAtRunTime" in matcher) {
    if (typeof matcher.fieldNamedAtRunTime !== "boolean") problems.push(`${at}.fieldNamedAtRunTime must be true or false`);
    else if (!("fields" in matcher)) problems.push(`${at}.fieldNamedAtRunTime needs fields`);
  }
  return problems;
}

function listProblems(list: unknown, at: string, check: (item: string) => string | undefined): string[] {
  if (!Array.isArray(list) || list.length === 0) return [`${at} must be a non-empty array`];
  const problems: string[] = [];
  const seen = new Set<string>();
  list.forEach((item: unknown, i) => {
    if (typeof item !== "string") {
      problems.push(`${at}[${i}] is not a string`);
      return;
    }
    const problem = check(item);
    if (problem) problems.push(`${at}[${i}] "${item}" ${problem}`);
    if (seen.has(item)) problems.push(`${at}[${i}] "${item}" is a duplicate`);
    seen.add(item);
  });
  return problems;
}

function patternProblem(pattern: string): string | undefined {
  if (pattern !== pattern.toLowerCase()) return "is not lower case";
  return PATTERN.test(pattern) ? undefined : "is not a name, or a prefix ending in *";
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** The never list in `data`, frozen; throws with every problem when it is not valid. */
export function validateNeverList(data: unknown): NeverList {
  const problems = neverListProblems(data);
  if (problems.length > 0) throw new Error(`the never list is not valid: ${problems.join("; ")}`);
  const { version, rows } = data as { version: number; rows: NeverRow[] };
  return deepFreeze(structuredClone({ version, rows }));
}

// ---------------------------------------------------------------------------------------
// The list and its matchers

export const NEVER_LIST: NeverList = validateNeverList(neverData);

export const isTableMatcher = (matcher: NeverMatcher): matcher is NeverTableMatcher => "tables" in matcher;
export const isPropertyMatcher = (matcher: NeverMatcher): matcher is NeverPropertyMatcher => "properties" in matcher;

interface Matchers {
  rows: readonly NeverRow[];
  tables: ReadonlyArray<{ row: NeverRow; matcher: NeverTableMatcher }>;
  properties: ReadonlyArray<{ row: NeverRow; matcher: NeverPropertyMatcher }>;
}

function matchersOf(rows: readonly NeverRow[]): Matchers {
  return {
    rows,
    tables: rows.flatMap((row) => row.match.filter(isTableMatcher).map((matcher) => ({ row, matcher }))),
    properties: rows.flatMap((row) => row.match.filter(isPropertyMatcher).map((matcher) => ({ row, matcher }))),
  };
}

const OUTSIDE_FRAME = matchersOf(NEVER_LIST.rows.filter((row) => row.scope === "everywhere"));
const IN_FRAME = matchersOf(NEVER_LIST.rows);
const at = (place: NeverPlace): Matchers => (place.frame === true ? IN_FRAME : OUTSIDE_FRAME);

/** The rows that apply at a place, in file order. */
export function neverRows(place: NeverPlace = {}): readonly NeverRow[] {
  return at(place).rows;
}

/** The rule IDs of the rows that apply to every run (scope `everywhere`): what no flag unlocks. */
export const NEVER_RULES: ReadonlySet<string> = new Set(neverRows().map((row) => row.rule));

/** A table or property name as the list compares it. */
export const normalizeNeverName = (name: string): string => name.trim().toLowerCase();

const matchesNormalized = (pattern: string, name: string): boolean => (pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern);

/** An exact name, or a prefix when the pattern ends in `*`; `name` is normalized first. */
export function matchesNeverPattern(pattern: string, name: string): boolean {
  return matchesNormalized(pattern, normalizeNeverName(name));
}

/**
 * The table matchers a record write of `op` on `table` meets, in file order. A matcher with
 * `fields` matches only a write that sets one of them: the caller checks that.
 */
export function neverTableHits(table: string, op: NeverOp, place: NeverPlace = {}): NeverHit<NeverTableMatcher>[] {
  const name = normalizeNeverName(table);
  const out: NeverHit<NeverTableMatcher>[] = [];
  for (const { row, matcher } of at(place).tables) {
    if (!matcher.ops.includes(op)) continue;
    const pattern = matcher.tables.find((p) => matchesNormalized(p, name));
    if (pattern !== undefined) out.push({ row, matcher, pattern });
  }
  return out;
}

/** The property matcher that takes the name `name`: the first in file order that matches it. */
export function neverPropertyHit(name: string, place: NeverPlace = {}): NeverHit<NeverPropertyMatcher> | undefined {
  const normalized = normalizeNeverName(name);
  for (const { row, matcher } of at(place).properties) {
    const pattern = matcher.properties.find((p) => matchesNormalized(p, normalized));
    if (pattern !== undefined) return { row, matcher, pattern };
  }
  return undefined;
}

/**
 * The property matchers whose names `text` spells anywhere, in any case (an exact name: the text
 * contains it; a prefix: the text contains the prefix). A name is taken by the first matcher
 * that spells it at its position, so `ai4snow.policy` names WRITE-POLICY-PROPERTY only.
 */
export function neverPropertyMentions(text: string, place: NeverPlace = {}): NeverHit<NeverPropertyMatcher>[] {
  const lower = text.toLowerCase();
  const taken = new Set<number>();
  const out: NeverHit<NeverPropertyMatcher>[] = [];
  for (const { row, matcher } of at(place).properties) {
    const starts: number[] = [];
    let first: string | undefined;
    for (const pattern of matcher.properties) {
      const needle = pattern.endsWith("*") ? pattern.slice(0, -1) : pattern;
      for (let from = lower.indexOf(needle); from !== -1; from = lower.indexOf(needle, from + 1)) {
        if (taken.has(from)) continue;
        starts.push(from);
        first ??= pattern;
      }
    }
    if (first === undefined) continue;
    for (const from of starts) taken.add(from);
    out.push({ row, matcher, pattern: first });
  }
  return out;
}

/** True when a write on `table` counts only with the fields it sets (a matcher with `fields`). */
export function isNeverFieldTable(table: string, place: NeverPlace = {}): boolean {
  const name = normalizeNeverName(table);
  return at(place).tables.some(({ matcher }) => matcher.fields !== undefined && matcher.tables.some((p) => matchesNormalized(p, name)));
}

/** The matchers whose names a text spells as a whole word: tables and properties, separately. */
export interface NeverNames {
  tables: NeverHit<NeverTableMatcher>[];
  properties: NeverHit<NeverPropertyMatcher>[];
}

const TABLE_WORD = /[a-z0-9_]+/g;
const PROPERTY_WORD = /[a-z0-9_.-]+/g;

/**
 * The matchers a text names, in any case, as a whole word: a table name is a run of letters,
 * digits and `_`, a property name may hold `.` and `-` too; a prefix pattern matches every word
 * that starts with its prefix. A property word is taken by the first matcher that matches it.
 * For the checks that cannot see which table or property a write goes to (fail closed).
 */
export function neverNamesIn(texts: Iterable<string>, place: NeverPlace = {}): NeverNames {
  const tableWords = new Set<string>();
  const propertyWords = new Set<string>();
  for (const text of texts) {
    const lower = text.toLowerCase();
    for (const word of lower.match(TABLE_WORD) ?? []) tableWords.add(word);
    for (const word of lower.match(PROPERTY_WORD) ?? []) propertyWords.add(word);
  }
  const names = (words: ReadonlySet<string>, patterns: readonly string[]): string | undefined =>
    patterns.find((p) => (p.endsWith("*") ? [...words].some((word) => word.startsWith(p.slice(0, -1))) : words.has(p)));
  const tables: NeverHit<NeverTableMatcher>[] = [];
  for (const { row, matcher } of at(place).tables) {
    const pattern = names(tableWords, matcher.tables);
    if (pattern !== undefined) tables.push({ row, matcher, pattern });
  }
  const properties = new Map<NeverPropertyMatcher, NeverHit<NeverPropertyMatcher>>();
  for (const word of propertyWords) {
    const hit = neverPropertyHit(word, place);
    if (hit && !properties.has(hit.matcher)) properties.set(hit.matcher, hit);
  }
  return { tables, properties: [...properties.values()] };
}

/**
 * True when some name the parts may spell matches `pattern` (lower case; a `*` at its end makes it
 * a prefix). A null part stands for any text the scan cannot read, so it may supply any letters.
 */
export function neverPatternMayMatch(parts: ReadonlyArray<string | null>, pattern: string): boolean {
  const prefix = pattern.endsWith("*");
  const target = prefix ? pattern.slice(0, -1) : pattern;
  const lower = parts.map((part) => (part === null ? null : part.toLowerCase()));
  const memo = new Map<number, boolean>();
  const from = (i: number, at: number): boolean => {
    if (prefix && at === target.length) return true;
    if (i === lower.length) return at === target.length;
    const id = i * (target.length + 1) + at;
    const known = memo.get(id);
    if (known !== undefined) return known;
    const part = lower[i] ?? null;
    let result = false;
    if (part === null) {
      // Unknown text: it may spell the rest of a prefix, or any slice of an exact name.
      if (prefix) result = true;
      else for (let end = at; end <= target.length && !result; end++) result = from(i + 1, end);
    } else if (prefix && target.length - at < part.length) {
      result = part.startsWith(target.slice(at));
    } else {
      result = target.startsWith(part, at) && from(i + 1, at + part.length);
    }
    memo.set(id, result);
    return result;
  };
  return from(0, 0);
}

/**
 * The table matchers a name spelled in part may meet (the scan's split names, B-019): each way
 * of spelling it is a list of known texts and unknown parts (null), and a matcher counts when one
 * of its patterns may match some way. For a check that cannot see the whole name (fail closed).
 */
export function neverPartialTableHits(spellings: ReadonlyArray<ReadonlyArray<string | null>>, place: NeverPlace = {}): NeverHit<NeverTableMatcher>[] {
  const out: NeverHit<NeverTableMatcher>[] = [];
  for (const { row, matcher } of at(place).tables) {
    const pattern = matcher.tables.find((p) => spellings.some((parts) => neverPatternMayMatch(parts, p)));
    if (pattern !== undefined) out.push({ row, matcher, pattern });
  }
  return out;
}
