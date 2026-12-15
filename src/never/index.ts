// NEVER-LIST (B-019; OD-42 D6, OD-53 I4-U3): the one versioned data file of what ai-4-snow never
// sends, on every profile and whatever the flags, and the matchers every place uses. Pure: no I/O.
//
// A leaf: it imports its data file only, never the analyzer, the CLI or the output, so each place
// that enforces the list (the analyzer today; `before()`, the change set's and the frame's
// validators in their own items) reads the same rows. The file is validated when this module
// loads, and an invalid file throws: nothing runs with a list it cannot read (fail closed).
//
// Rows of scope `everywhere` apply to every run, rows of scope `frame` only inside a story frame
// (WRITE-UNRESOLVED-TABLE, B-036; NEVER-TABLEUTILS-DROP, B-035, a call, which no place matches in
// a frame before B-947). Names are compared trimmed and in lower case; a pattern's trailing `*`
// matches by prefix.
//
// A matcher names one kind of change (B-019; B-259 added the last three): record writes on
// `tables`, writes of system `properties`, API `calls` (`class.method`), writes of user
// `preferences` (through the preference methods or a `sys_user_preference` record), and
// references to a class whose name holds one of `classWords` that no catalogue of the place names.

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
  /** Only a write that sets one of these fields matches (NEVER-TABLE-ACCESS's `sys_db_object`, NEVER-CONTROL's `sys_dictionary`). */
  readonly fields?: readonly string[];
  /** With `fields`: a write that sets a field whose name is known only at run time matches too. */
  readonly fieldNamedAtRunTime?: boolean;
}

/** Writes of a system property whose name one of `properties` matches. */
export interface NeverPropertyMatcher extends MatcherBase {
  readonly properties: readonly string[];
}

/** Record writes of one of `ops` on a table the analyzer cannot resolve to a literal name (B-036). */
export interface NeverUnresolvedMatcher extends MatcherBase {
  readonly unresolvedTable: true;
  readonly ops: readonly NeverOp[];
}

/**
 * Calls of an API, as `class.method` patterns: the class is a dotted global name, or `*` for any
 * receiver; a method ending in `*` matches by prefix, and the method `*` alone any method of the
 * class. A call is taken by the first matcher, in file order, that matches it and whose `except`
 * does not.
 */
export interface NeverCallMatcher extends MatcherBase {
  readonly calls: readonly string[];
  /** Calls this matcher leaves to the matchers after it, or to none (a read the class has). */
  readonly except?: readonly string[];
}

/**
 * Writes of a user preference whose name one of `preferences` matches: through the preference
 * methods (`setPreference`, `savePreference`), or an insert, update or delete of a record of
 * {@link NEVER_PREFERENCE_TABLE} with that name.
 */
export interface NeverPreferenceMatcher extends MatcherBase {
  readonly preferences: readonly string[];
  /** A preference write whose name the place cannot resolve matches too (fail closed). */
  readonly nameAtRunTime?: boolean;
}

/**
 * A reference to a class or other global whose dotted name holds one of `classWords`, in any
 * case, and that no catalogue of the place names (`verified: false`: the names are not known).
 */
export interface NeverClassMatcher extends MatcherBase {
  readonly classWords: readonly string[];
}

export type NeverMatcher = NeverTableMatcher | NeverPropertyMatcher | NeverUnresolvedMatcher | NeverCallMatcher | NeverPreferenceMatcher | NeverClassMatcher;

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
/** `class.method`: a dotted lower-case class or `*`, then a method, a method prefix ending in `*`, or `*`. */
const CALL = /^(?:\*|[a-z_$][a-z0-9_$]*(?:\.[a-z_$][a-z0-9_$]*)*)\.(?:[a-z_$][a-z0-9_$]*\*?|\*)$/;
const CLASS_WORD = /^[a-z0-9_]+$/;
const LIST_KEYS: ReadonlySet<string> = new Set(["$comment", "version", "rows"]);
const ROW_KEYS: ReadonlySet<string> = new Set(["id", "scope", "rule", "match", "source", "verified"]);
const MATCHER_KEYS: ReadonlySet<string> = new Set([
  "id",
  "tables",
  "ops",
  "fields",
  "fieldNamedAtRunTime",
  "properties",
  "unresolvedTable",
  "calls",
  "except",
  "preferences",
  "nameAtRunTime",
  "classWords",
  "source",
  "verified",
]);
/** The kinds of matcher; each has exactly one of these keys. */
const KINDS = ["tables", "properties", "unresolvedTable", "calls", "preferences", "classWords"] as const;
/** The keys only a matcher of one kind may have. */
const KIND_KEYS: Readonly<Record<(typeof KINDS)[number], readonly string[]>> = {
  tables: ["ops", "fields", "fieldNamedAtRunTime"],
  properties: [],
  unresolvedTable: [],
  calls: ["except"],
  preferences: ["nameAtRunTime"],
  classWords: [],
};
/** Keys a matcher of another kind has too: an `unresolvedTable` matcher's `ops` (B-036). */
const SHARED_KEYS: Readonly<Partial<Record<(typeof KINDS)[number], readonly string[]>>> = { unresolvedTable: ["ops"] };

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
  const kinds = KINDS.filter((kind) => kind in matcher);
  if (kinds.length !== 1) {
    problems.push(`${at} must have exactly one of ${KINDS.slice(0, -1).join(", ")} and ${KINDS[KINDS.length - 1]}`);
    return problems;
  }
  const kind = kinds[0]!;
  for (const other of KINDS) {
    if (other === kind) continue;
    for (const key of KIND_KEYS[other]) if (key in matcher && !SHARED_KEYS[kind]?.includes(key)) problems.push(`${at}.${key} belongs to a ${other} matcher`);
  }
  switch (kind) {
    case "properties":
      problems.push(...listProblems(matcher.properties, `${at}.properties`, patternProblem));
      return problems;
    case "preferences":
      problems.push(...listProblems(matcher.preferences, `${at}.preferences`, patternProblem));
      if ("nameAtRunTime" in matcher && typeof matcher.nameAtRunTime !== "boolean") problems.push(`${at}.nameAtRunTime must be true or false`);
      return problems;
    case "calls":
      problems.push(...listProblems(matcher.calls, `${at}.calls`, callProblem));
      if ("except" in matcher) problems.push(...listProblems(matcher.except, `${at}.except`, callProblem));
      return problems;
    case "classWords":
      problems.push(...listProblems(matcher.classWords, `${at}.classWords`, (word) => (CLASS_WORD.test(word) ? undefined : "is not a lower-case word")));
      return problems;
    case "tables":
      break;
  }
  problems.push(...listProblems(matcher.ops, `${at}.ops`, (op) => (NEVER_OPS.includes(op as NeverOp) ? undefined : `must be one of ${NEVER_OPS.join(", ")}`)));
  if (kinds[0] === "unresolvedTable") {
    if (matcher.unresolvedTable !== true) problems.push(`${at}.unresolvedTable must be true`);
    return problems;
  }
  problems.push(...listProblems(matcher.tables, `${at}.tables`, patternProblem));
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

function callProblem(pattern: string): string | undefined {
  if (pattern !== pattern.toLowerCase()) return "is not lower case";
  if (!CALL.test(pattern)) return "is not class.method (the class * for any receiver; a method prefix ending in *, or *)";
  // A place strips `global.` and a trailing `.prototype` from the class it resolves
  // (normalizeNeverClass), so a pattern whose class keeps either could never match (B-035).
  const cls = pattern.slice(0, pattern.lastIndexOf("."));
  return cls.startsWith("global.") || cls.endsWith(".prototype")
    ? "names its class with global. or .prototype, which a place strips from a call, so it never matches"
    : undefined;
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
export const isUnresolvedMatcher = (matcher: NeverMatcher): matcher is NeverUnresolvedMatcher => "unresolvedTable" in matcher;
export const isPropertyMatcher = (matcher: NeverMatcher): matcher is NeverPropertyMatcher => "properties" in matcher;
export const isCallMatcher = (matcher: NeverMatcher): matcher is NeverCallMatcher => "calls" in matcher;
export const isPreferenceMatcher = (matcher: NeverMatcher): matcher is NeverPreferenceMatcher => "preferences" in matcher;
export const isClassMatcher = (matcher: NeverMatcher): matcher is NeverClassMatcher => "classWords" in matcher;

interface Matchers {
  rows: readonly NeverRow[];
  tables: ReadonlyArray<{ row: NeverRow; matcher: NeverTableMatcher }>;
  properties: ReadonlyArray<{ row: NeverRow; matcher: NeverPropertyMatcher }>;
  calls: ReadonlyArray<{ row: NeverRow; matcher: NeverCallMatcher }>;
  preferences: ReadonlyArray<{ row: NeverRow; matcher: NeverPreferenceMatcher }>;
  classes: ReadonlyArray<{ row: NeverRow; matcher: NeverClassMatcher }>;
}

function matchersOf(rows: readonly NeverRow[]): Matchers {
  const of = <M extends NeverMatcher>(is: (matcher: NeverMatcher) => matcher is M): Array<{ row: NeverRow; matcher: M }> =>
    rows.flatMap((row) => row.match.filter(is).map((matcher) => ({ row, matcher })));
  return {
    rows,
    tables: of(isTableMatcher),
    properties: of(isPropertyMatcher),
    calls: of(isCallMatcher),
    preferences: of(isPreferenceMatcher),
    classes: of(isClassMatcher),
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

const FRAME_NEVER_RULES: ReadonlySet<string> = new Set(neverRows({ frame: true }).map((row) => row.rule));

/** The rule IDs no flag unlocks at a place: {@link NEVER_RULES}, and inside a story frame the rows of scope `frame` too. */
export const neverRules = (place: NeverPlace = {}): ReadonlySet<string> => (place.frame === true ? FRAME_NEVER_RULES : NEVER_RULES);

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

/** True when a name that starts with `prefix` may be a listed property's. */
export function neverPropertyMayStart(prefix: string, place: NeverPlace = {}): boolean {
  const start = normalizeNeverName(prefix);
  return at(place).properties.some(({ matcher }) =>
    matcher.properties.some((p) => (p.endsWith("*") ? start.startsWith(p.slice(0, -1)) || p.startsWith(start) : p.startsWith(start))),
  );
}

/** The first property matcher, in file order, one of whose patterns `mayMatch` accepts: for a name the analyzer knows in parts only (FIX-048). */
export function neverPropertyMayHit(mayMatch: (pattern: string) => boolean, place: NeverPlace = {}): NeverHit<NeverPropertyMatcher> | undefined {
  for (const { row, matcher } of at(place).properties) {
    const pattern = matcher.properties.find(mayMatch);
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

// ---------------------------------------------------------------------------------------
// Calls, preferences and class words (B-259)

/** The table whose records are the user preferences a preference matcher names. */
export const NEVER_PREFERENCE_TABLE = "sys_user_preference";

/** A pattern's class (`glideupdateset`, `*`) and method (`set`, `setcurrentapplication*`, `*`). */
function callParts(pattern: string): { cls: string; method: string } {
  const dot = pattern.lastIndexOf(".");
  return { cls: pattern.slice(0, dot), method: pattern.slice(dot + 1) };
}

/** True when `class.method` (normalized; the class "" for a receiver the place cannot name) matches a call pattern. */
function matchesCall(pattern: string, cls: string, method: string): boolean {
  const parts = callParts(pattern);
  if (parts.cls !== "*" && parts.cls !== cls) return false;
  return parts.method === "*" || matchesNormalized(parts.method, method);
}

/** The class as the call matchers compare it: trimmed, lower case, without `global.` and a trailing `.prototype`. */
export function normalizeNeverClass(name: string): string {
  const lower = normalizeNeverName(name);
  const bare = lower.startsWith("global.") ? lower.slice("global.".length) : lower;
  return bare.endsWith(".prototype") ? bare.slice(0, -".prototype".length) : bare;
}

/**
 * The call matcher that takes a call of `method` on a receiver of class `className`: the first in
 * file order with a pattern that matches and no `except` that does. A receiver the place cannot
 * name (`className` undefined) meets the patterns of every receiver (`*.method`) only.
 */
export function neverCallHit(className: string | undefined, method: string, place: NeverPlace = {}): NeverHit<NeverCallMatcher> | undefined {
  const cls = className === undefined ? "" : normalizeNeverClass(className);
  const name = normalizeNeverName(method);
  for (const { row, matcher } of at(place).calls) {
    const pattern = matcher.calls.find((p) => matchesCall(p, cls, name));
    if (pattern === undefined || matcher.except?.some((p) => matchesCall(p, cls, name))) continue;
    return { row, matcher, pattern };
  }
  return undefined;
}

/**
 * The call matchers a call of a method the place cannot name may meet on a receiver of class
 * `className`: those with a pattern of that class (not `*`: every receiver's computed call would
 * count), in file order.
 */
export function neverClassCallHits(className: string, place: NeverPlace = {}): NeverHit<NeverCallMatcher>[] {
  const cls = normalizeNeverClass(className);
  const out: NeverHit<NeverCallMatcher>[] = [];
  for (const { row, matcher } of at(place).calls) {
    const pattern = matcher.calls.find((p) => callParts(p).cls === cls);
    if (pattern !== undefined) out.push({ row, matcher, pattern });
  }
  return out;
}

/** The classes the call matchers name (lower case, `*` left out): the place counts them as catalogued. */
export function neverCallClasses(place: NeverPlace = {}): ReadonlySet<string> {
  return new Set(
    at(place)
      .calls.flatMap(({ matcher }) => matcher.calls.map((p) => callParts(p).cls))
      .filter((cls) => cls !== "*"),
  );
}

/**
 * The call matchers with a pattern of every receiver (`*.method`), in file order: those a call of a
 * method the place cannot name may meet on any receiver, where nothing else refuses such a call (a
 * `--raw` run, which has no wrapper; FIX-112).
 */
export function neverEveryReceiverCallHits(place: NeverPlace = {}): NeverHit<NeverCallMatcher>[] {
  const out: NeverHit<NeverCallMatcher>[] = [];
  for (const { row, matcher } of at(place).calls) {
    const pattern = matcher.calls.find((p) => callParts(p).cls === "*");
    if (pattern !== undefined) out.push({ row, matcher, pattern });
  }
  return out;
}

/** The preference matcher that takes the name `name`: the first in file order that matches it. */
export function neverPreferenceHit(name: string, place: NeverPlace = {}): NeverHit<NeverPreferenceMatcher> | undefined {
  const normalized = normalizeNeverName(name);
  for (const { row, matcher } of at(place).preferences) {
    const pattern = matcher.preferences.find((p) => matchesNormalized(p, normalized));
    if (pattern !== undefined) return { row, matcher, pattern };
  }
  return undefined;
}

/** The preference matchers that also take a write whose name the place cannot resolve (`nameAtRunTime`), in file order. */
export function neverPreferenceRunTimeHits(place: NeverPlace = {}): NeverHit<NeverPreferenceMatcher>[] {
  return at(place)
    .preferences.filter(({ matcher }) => matcher.nameAtRunTime === true)
    .map(({ row, matcher }) => ({ row, matcher, pattern: matcher.preferences[0]! }));
}

/**
 * The class matcher whose word the global name `name` holds, in any case, and the word: the
 * first in file order. The place checks that none of its catalogues names `name`.
 */
export function neverClassWordHit(name: string, place: NeverPlace = {}): NeverHit<NeverClassMatcher> | undefined {
  const lower = name.toLowerCase();
  for (const { row, matcher } of at(place).classes) {
    const word = matcher.classWords.find((w) => lower.includes(w));
    if (word !== undefined) return { row, matcher, pattern: word };
  }
  return undefined;
}

/**
 * The matchers whose names a text spells as a whole word: tables, properties and preferences, and
 * the call matchers whose class it names.
 */
export interface NeverNames {
  tables: NeverHit<NeverTableMatcher>[];
  properties: NeverHit<NeverPropertyMatcher>[];
  preferences: NeverHit<NeverPreferenceMatcher>[];
  calls: NeverHit<NeverCallMatcher>[];
}

const TABLE_WORD = /[a-z0-9_]+/g;
const PROPERTY_WORD = /[a-z0-9_.-]+/g;

/**
 * The matchers a text names, in any case, as a whole word: a table name is a run of letters,
 * digits and `_`, a property or preference name may hold `.` and `-` too; a prefix pattern
 * matches every word that starts with its prefix. A property (or preference) word is taken by the
 * first matcher that matches it; a call matcher counts when the text names its class.
 * For the checks that cannot see which table, property or preference a write goes to (fail closed).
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
  const preferences = new Map<NeverPreferenceMatcher, NeverHit<NeverPreferenceMatcher>>();
  for (const word of propertyWords) {
    const hit = neverPreferenceHit(word, place);
    if (hit && !preferences.has(hit.matcher)) preferences.set(hit.matcher, hit);
  }
  // One hit for each class of a matcher the text names: a matcher may have several (FIX-114).
  const calls: NeverHit<NeverCallMatcher>[] = [];
  for (const { row, matcher } of at(place).calls) {
    const named = new Set<string>();
    for (const pattern of matcher.calls) {
      const cls = callParts(pattern).cls;
      if (cls === "*" || named.has(cls) || !(tableWords.has(cls) || propertyWords.has(cls))) continue;
      named.add(cls);
      calls.push({ row, matcher, pattern });
    }
  }
  return { tables, properties: [...properties.values()], preferences: [...preferences.values()], calls };
}

/**
 * The table matchers a name the script spells in parts may meet (B-019, FIX-065): a matcher counts
 * when `mayMatch`, the test of those names (`spelledNameTest` in src/analyzer/spelled.ts), accepts one of its
 * patterns. For a check that cannot see the whole name (fail closed).
 */
export function neverSpelledTableHits(mayMatch: (pattern: string) => boolean, place: NeverPlace = {}): NeverHit<NeverTableMatcher>[] {
  const out: NeverHit<NeverTableMatcher>[] = [];
  for (const { row, matcher } of at(place).tables) {
    const pattern = matcher.tables.find(mayMatch);
    if (pattern !== undefined) out.push({ row, matcher, pattern });
  }
  return out;
}
