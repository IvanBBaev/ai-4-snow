// NEVER-LIST (B-019; OD-42 D6, OD-53 I4-U3): the one versioned data file of what ai-4-snow never
// sends, on every profile and whatever the flags, and the matchers every place uses. Pure: no I/O.
//
// A leaf: it imports its data file only, never the analyzer, the CLI or the output, so each place
// that enforces the list (the analyzer today; `before()`, the change set's and the frame's
// validators in their own items) reads the same rows. The file is validated when this module
// loads, and an invalid file throws: nothing runs with a list it cannot read (fail closed).
//
// Rows of scope `everywhere` apply to every run, rows of scope `frame` only inside a story frame
// (WRITE-UNRESOLVED-TABLE, B-036; NEVER-TABLEUTILS-DROP, B-035, a call the analyzer matches in a
// frame, B-947). Names are compared trimmed and in lower case; a pattern's trailing `*`
// matches by prefix.
//
// A matcher names one kind of change (B-019; B-259 added three, FIX-154 the last): record writes on
// `tables` (narrowed to a write that sets one of `fields`, by name, or, FIX-274, a field whose
// name holds one of `fieldsContaining`), writes of system `properties`, API `calls`
// (`class.method`), writes of user `preferences` (through the preference methods or a
// `sys_user_preference` record), references to a class whose name holds one of `classWords` that
// no catalogue of the place names, and writes of named control `records` in tables that also hold
// ordinary data. A table matcher's `except` leaves the documented tables of other data that a
// family's pattern matches to the others (FIX-154), and a TableUtils drop of a listed table is
// every write of it (`neverDropHits`). A matcher with `extensions` also takes the tables that
// extend its own, by the run's knowledge of the instance's hierarchy (`NeverPlace.hierarchy`), and
// a write of a table whose hierarchy the place does not know that sets a field whose name holds
// one of its parts, or one named at run time in a script whose text holds one (FIX-287).
//
// B-946 added two kinds, and one key of a table matcher: `fieldTypes`, a record write that sets a
// field of one of those dictionary types, on any table, by the run's knowledge
// (`NeverPlace.typed`); `namespaces` with `operationWords`, a use of an API namespace whose
// operation holds one of the words, or that the place cannot read; and `knownExtensions`, the
// tables the knowledge has extend a matcher's own, with no rule for a table it does not know.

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
  /**
   * Only a write that sets a field whose name holds one of these, in any case, matches (FIX-274:
   * NEVER-CONTROL's `sys_user`, whose MFA field the documentation does not name). Lower case.
   */
  readonly fieldsContaining?: readonly string[];
  /** With `fields` or `fieldsContaining`: a write that sets a field whose name is known only at run time matches too. */
  readonly fieldNamedAtRunTime?: boolean;
  /**
   * Tables one of `tables` matches that this matcher leaves to the others, or to none (FIX-154): a
   * family's documented tables of other data. A name a place knows only in parts meets the
   * matcher whatever `except` holds (fail closed).
   */
  readonly except?: readonly string[];
  /**
   * The matcher also takes the tables that extend one of `tables` (FIX-287: NEVER-CONTROL's
   * `sys_user`, whose fields they inherit), by the instance's table hierarchy as the place knows it
   * (`NeverPlace.hierarchy`). A write of a table whose hierarchy the place does not know counts
   * where it sets a field whose name holds one of `fieldsContaining`, or one named at run time in
   * a script whose text holds one (FIX-287 review round 1).
   */
  readonly extensions?: boolean;
  /**
   * The matcher also takes the tables the run's knowledge has extend one of `tables` (B-946: the
   * credential types of `discovery_credentials`). Unlike `extensions`, a table whose hierarchy the
   * place does not know is none of them.
   */
  readonly knownExtensions?: boolean;
}

/**
 * Record writes of one of `ops` that set a field of one of these dictionary types, on any table
 * (B-946: `password`, `password2`), by the run's knowledge of the table's fields. A place meets it
 * as a table matcher of that table narrowed to those fields ({@link NeverTyped}); one without the
 * knowledge, or whose knowledge does not hold the table, meets none.
 */
export interface NeverTypeMatcher extends MatcherBase {
  readonly fieldTypes: readonly string[];
  readonly ops: readonly NeverOp[];
}

/**
 * Operations of an API whose namespace is one of `namespaces` (B-946: the Key Management
 * Framework's `sn_kmf_ns`), where the operation's name holds one of `operationWords`, in any case.
 * An operation the place cannot read counts as one (fail closed); one it reads without such a word
 * (an encryption) keeps its own rules.
 */
export interface NeverNamespaceMatcher extends MatcherBase {
  readonly namespaces: readonly string[];
  readonly operationWords: readonly string[];
}

/**
 * Named control records in tables that also hold ordinary data (FIX-154): a record write of one of
 * `ops` on a table one of `recordTables` matches, or a run of a scheduled job, in a script whose
 * strings or `--file` texts hold one of `records` (lower case; a part of a text, in any case, with
 * runs of white space as one space). A write of another record of those tables, in a script that
 * names none, keeps its own rules.
 */
export interface NeverRecordMatcher extends MatcherBase {
  readonly records: readonly string[];
  readonly recordTables: readonly string[];
  readonly ops: readonly NeverOp[];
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
 * case, and that no catalogue of the place names (unobserved: B-140; the names are not known).
 */
export interface NeverClassMatcher extends MatcherBase {
  readonly classWords: readonly string[];
}

export type NeverMatcher =
  | NeverTableMatcher
  | NeverPropertyMatcher
  | NeverUnresolvedMatcher
  | NeverCallMatcher
  | NeverPreferenceMatcher
  | NeverClassMatcher
  | NeverRecordMatcher
  | NeverTypeMatcher
  | NeverNamespaceMatcher;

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
  /** The table the hit is for where the place's hierarchy has it extend `pattern`, an `extensions` matcher's table (FIX-287). */
  readonly via?: string;
}

/** Outside a story frame only the `everywhere` rows apply; inside one, every row. */
export interface NeverPlace {
  frame?: boolean;
  /**
   * The instance's table hierarchy as the place knows it, for the matchers with `extensions`
   * (FIX-287): the run's knowledge, read by {@link neverHierarchy}. Without it the place knows no
   * table's hierarchy.
   */
  hierarchy?: NeverHierarchy;
  /**
   * What the matchers with `fieldTypes` take of a table, as the run's knowledge holds its fields
   * (B-946), read by {@link neverTyped}. Without it the place knows no field's type.
   */
  typed?: NeverTyped;
  /**
   * The table a reference field of `table` points at (normalized), as the run's knowledge holds it
   * (B-946); undefined for a field it does not hold or that is no reference.
   */
  references?: (table: string, field: string) => string | undefined;
  /**
   * Whether the run's knowledge holds a table (normalized), and a field of it where one is named
   * (B-946 review round 2). Absent where the knowledge is stale: what it holds may no longer be so.
   */
  holds?: (table: string, field: string | undefined) => boolean;
}

/**
 * The hits of the `fieldTypes` matchers on a table (its name normalized), each as a table matcher
 * of that table alone, narrowed to its fields of those types: none for a table that has none or
 * that the knowledge does not hold (B-946).
 */
export type NeverTyped = (table: string) => readonly NeverHit<NeverTableMatcher>[];

/** The tables that extend an `extensions` matcher's tables, as a knowledge build holds them (FIX-287). */
export interface NeverHierarchy {
  /** A table (normalized) that extends one of those tables, directly or not → that table. */
  readonly extending: ReadonlyMap<string, string>;
  /** True when the knowledge holds the table and reads its ancestors up to a root, so that its hierarchy is known. */
  holds(table: string): boolean;
  /** The tables `table` extends, nearest first (normalized), where the knowledge holds it and reads them up to a root; else undefined. */
  ancestors(table: string): readonly string[] | undefined;
}

/** What {@link neverHierarchy} reads of a knowledge build: the access layer's Schema has it. */
export interface NeverTableTree {
  hasTable(name: string): boolean;
  /** A table's row: its parent is "" for a root, and stays named where the build does not hold it (FIX-287 review round 1). */
  table(name: string): { readonly parent: string } | undefined;
  /** The table and the tables it extends, nearest first, up to a root or a parent the build does not hold. */
  ancestors(name: string): string[];
  /** The tables that extend `name`, directly or not. */
  descendants(name: string): string[];
  /** The table's fields with their dictionary types, the inherited ones included (B-946). */
  fields?(name: string): ReadonlyArray<{ readonly field: string; readonly type: string }>;
  /** A field of the table, inherited or its own, with the table it references ("" for none). */
  field?(table: string, name: string): { readonly type: string; readonly reference: string } | undefined;
}

// ---------------------------------------------------------------------------------------
// Validation

const RULE_ID = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/;
const MATCHER_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const PATTERN = /^[a-z0-9_][a-z0-9_.-]*\*?$/;
const FIELD = /^[a-z][a-z0-9_]*$/;
/** A part of a field's name (FIX-274): never empty, which every name would hold. */
const FIELD_PART = /^[a-z0-9_]+$/;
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
  "fieldsContaining",
  "fieldNamedAtRunTime",
  "extensions",
  "knownExtensions",
  "fieldTypes",
  "namespaces",
  "operationWords",
  "properties",
  "unresolvedTable",
  "calls",
  "except",
  "preferences",
  "nameAtRunTime",
  "classWords",
  "records",
  "recordTables",
  "source",
  "verified",
]);
/** The kinds of matcher; each has exactly one of these keys. */
const KINDS = ["tables", "properties", "unresolvedTable", "calls", "preferences", "classWords", "records", "fieldTypes", "namespaces"] as const;
/** The keys only a matcher of one kind may have. */
const KIND_KEYS: Readonly<Record<(typeof KINDS)[number], readonly string[]>> = {
  tables: ["ops", "fields", "fieldsContaining", "fieldNamedAtRunTime", "extensions", "knownExtensions"],
  properties: [],
  unresolvedTable: [],
  calls: ["except"],
  preferences: ["nameAtRunTime"],
  classWords: [],
  records: ["recordTables"],
  fieldTypes: [],
  namespaces: ["operationWords"],
};
/**
 * Keys a matcher of another kind has too: an `unresolvedTable` matcher's `ops` (B-036); a table
 * matcher's `except` (FIX-154), table patterns where a call matcher's are calls; a `records`
 * and a `fieldTypes` matcher's `ops` (FIX-154, B-946).
 */
const SHARED_KEYS: Readonly<Partial<Record<(typeof KINDS)[number], readonly string[]>>> = {
  unresolvedTable: ["ops"],
  tables: ["except"],
  records: ["ops"],
  fieldTypes: ["ops"],
};
/** A record's name (FIX-154): printable, lower case, no white space at either end and no run of it. */
const RECORD_NAME = /^[!-~](?:[!-~]| (?=[!-~]))*$/;
/** The customer's own tables (global `u_`, scoped `x_`): no listed table is one, nor extends one (FIX-154). */
const CUSTOMER_TABLE = /^(?:u|x)_/;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/**
 * Every problem of a never list as data, or none. A list with a problem is refused whole: unknown
 * keys, a scope or op outside the lists, an empty list, a duplicate id, pattern or op, a version
 * that is not a positive integer, a pattern that is not lower case, a part of a field's name that
 * is empty or not lower case (FIX-274).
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
    case "records":
      problems.push(...listProblems(matcher.records, `${at}.records`, recordNameProblem));
      problems.push(...listProblems(matcher.recordTables, `${at}.recordTables`, tablePatternProblem));
      problems.push(...listProblems(matcher.ops, `${at}.ops`, opProblem));
      return problems;
    case "fieldTypes":
      problems.push(...listProblems(matcher.fieldTypes, `${at}.fieldTypes`, (type) => (FIELD.test(type) ? undefined : "is not a lower-case dictionary type")));
      problems.push(...listProblems(matcher.ops, `${at}.ops`, opProblem));
      return problems;
    case "namespaces":
      problems.push(...listProblems(matcher.namespaces, `${at}.namespaces`, (name) => (FIELD.test(name) ? undefined : "is not a lower-case namespace")));
      problems.push(
        ...listProblems(matcher.operationWords, `${at}.operationWords`, (word) => (CLASS_WORD.test(word) ? undefined : "is not a lower-case word")),
      );
      return problems;
    case "tables":
      break;
  }
  problems.push(...listProblems(matcher.ops, `${at}.ops`, opProblem));
  if (kinds[0] === "unresolvedTable") {
    if (matcher.unresolvedTable !== true) problems.push(`${at}.unresolvedTable must be true`);
    return problems;
  }
  problems.push(...listProblems(matcher.tables, `${at}.tables`, tablePatternProblem));
  if ("except" in matcher) {
    const tables = Array.isArray(matcher.tables) ? matcher.tables.filter((p): p is string => typeof p === "string") : [];
    problems.push(
      ...listProblems(matcher.except, `${at}.except`, (pattern) => {
        const problem = patternProblem(pattern);
        if (problem) return problem;
        const stem = pattern.endsWith("*") ? pattern.slice(0, -1) : pattern;
        if (tables.includes(pattern)) return "is one of the matcher's own patterns, so the matcher would match nothing of it";
        // A prefix that takes every table of another of the matcher's patterns empties it (review round 1).
        const emptied = pattern.endsWith("*") ? tables.find((p) => (p.endsWith("*") ? p.slice(0, -1) : p).startsWith(stem)) : undefined;
        if (emptied !== undefined) return `takes every table of the matcher's pattern ${emptied}, so that pattern would match nothing`;
        return tables.some((p) => matchesNormalized(p, stem)) ? undefined : "is a table none of the matcher's patterns matches";
      }),
    );
  }
  if ("fields" in matcher) {
    problems.push(...listProblems(matcher.fields, `${at}.fields`, (field) => (FIELD.test(field) ? undefined : "is not a lower-case field name")));
  }
  if ("fieldsContaining" in matcher) {
    const parts = Array.isArray(matcher.fieldsContaining) ? matcher.fieldsContaining.filter((p): p is string => typeof p === "string") : [];
    problems.push(
      ...listProblems(matcher.fieldsContaining, `${at}.fieldsContaining`, (part) => {
        if (part !== part.toLowerCase()) return "is not lower case";
        if (!FIELD_PART.test(part)) return "is not a part of a field name (lower-case letters, digits and _)";
        // A part that holds another one matches no name the other does not: it only misleads a reader.
        const held = parts.find((other) => other !== part && part.includes(other));
        return held === undefined ? undefined : `holds the matcher's part ${held}, so it adds nothing`;
      }),
    );
  }
  if ("fieldNamedAtRunTime" in matcher) {
    if (typeof matcher.fieldNamedAtRunTime !== "boolean") problems.push(`${at}.fieldNamedAtRunTime must be true or false`);
    else if (!("fields" in matcher) && !("fieldsContaining" in matcher)) problems.push(`${at}.fieldNamedAtRunTime needs fields or fieldsContaining`);
  }
  if ("extensions" in matcher) {
    // FIX-287: a table whose hierarchy a place does not know counts by the parts of a field's name
    // only, so the matcher needs them; it names whole tables, whose descendants the knowledge lists.
    if (typeof matcher.extensions !== "boolean") problems.push(`${at}.extensions must be true or false`);
    else if (matcher.extensions) {
      if (!("fieldsContaining" in matcher)) problems.push(`${at}.extensions needs fieldsContaining`);
      if ("except" in matcher) problems.push(`${at}.extensions cannot be combined with except`);
      if (Array.isArray(matcher.tables) && matcher.tables.some((p) => typeof p === "string" && p.endsWith("*")))
        problems.push(`${at}.extensions needs whole table names, not a prefix`);
    }
  }
  if ("knownExtensions" in matcher) {
    if (typeof matcher.knownExtensions !== "boolean") problems.push(`${at}.knownExtensions must be true or false`);
    else if (matcher.knownExtensions) {
      if ("extensions" in matcher) problems.push(`${at}.knownExtensions cannot be combined with extensions`);
      if ("except" in matcher) problems.push(`${at}.knownExtensions cannot be combined with except`);
      if (Array.isArray(matcher.tables) && matcher.tables.some((p) => typeof p === "string" && p.endsWith("*")))
        problems.push(`${at}.knownExtensions needs whole table names, not a prefix`);
    }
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

/** A table pattern: a name or a prefix, never one of the customer's own tables, which a place takes to extend no listed table (FIX-154). */
function tablePatternProblem(pattern: string): string | undefined {
  return (
    patternProblem(pattern) ?? (CUSTOMER_TABLE.test(pattern) ? "names a table of the customer's own (u_, x_), which no listed table is or extends" : undefined)
  );
}

function opProblem(op: string): string | undefined {
  return NEVER_OPS.includes(op as NeverOp) ? undefined : `must be one of ${NEVER_OPS.join(", ")}`;
}

function recordNameProblem(name: string): string | undefined {
  if (name !== name.toLowerCase()) return "is not lower case";
  return RECORD_NAME.test(name) ? undefined : "is not a printable name without white space at either end or two spaces in a row";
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
export const isRecordMatcher = (matcher: NeverMatcher): matcher is NeverRecordMatcher => "records" in matcher;
export const isTypeMatcher = (matcher: NeverMatcher): matcher is NeverTypeMatcher => "fieldTypes" in matcher;
export const isNamespaceMatcher = (matcher: NeverMatcher): matcher is NeverNamespaceMatcher => "namespaces" in matcher;

interface Matchers {
  rows: readonly NeverRow[];
  tables: ReadonlyArray<{ row: NeverRow; matcher: NeverTableMatcher }>;
  properties: ReadonlyArray<{ row: NeverRow; matcher: NeverPropertyMatcher }>;
  calls: ReadonlyArray<{ row: NeverRow; matcher: NeverCallMatcher }>;
  preferences: ReadonlyArray<{ row: NeverRow; matcher: NeverPreferenceMatcher }>;
  classes: ReadonlyArray<{ row: NeverRow; matcher: NeverClassMatcher }>;
  records: ReadonlyArray<{ row: NeverRow; matcher: NeverRecordMatcher }>;
  types: ReadonlyArray<{ row: NeverRow; matcher: NeverTypeMatcher }>;
  namespaces: ReadonlyArray<{ row: NeverRow; matcher: NeverNamespaceMatcher }>;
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
    records: of(isRecordMatcher),
    types: of(isTypeMatcher),
    namespaces: of(isNamespaceMatcher),
  };
}

const OUTSIDE_FRAME = matchersOf(NEVER_LIST.rows.filter((row) => row.scope === "everywhere"));
const IN_FRAME = matchersOf(NEVER_LIST.rows);
const at = (place: NeverPlace): Matchers => (place.frame === true ? IN_FRAME : OUTSIDE_FRAME);

/** The rows that apply at a place, in file order. */
export function neverRows(place: NeverPlace = {}): readonly NeverRow[] {
  return at(place).rows;
}

/** The fix of every never finding. */
export const NEVER_FIX = "Remove this write. If the change is needed, a person makes it in the instance; ai-4-snow never sends it.";

/** The rule IDs of the rows that apply to every run (scope `everywhere`): what no flag unlocks. */
export const NEVER_RULES: ReadonlySet<string> = new Set(neverRows().map((row) => row.rule));

const FRAME_NEVER_RULES: ReadonlySet<string> = new Set(neverRows({ frame: true }).map((row) => row.rule));

/** The rule IDs no flag unlocks at a place: {@link NEVER_RULES}, and inside a story frame the rows of scope `frame` too. */
export const neverRules = (place: NeverPlace = {}): ReadonlySet<string> => (place.frame === true ? FRAME_NEVER_RULES : NEVER_RULES);

/** A table or property name as the list compares it. */
export const normalizeNeverName = (name: string): string => name.trim().toLowerCase();

/** An exact name, or a prefix when the pattern ends in `*`; `name` is normalized already. A declaration: the validation runs before this module's body below. */
function matchesNormalized(pattern: string, name: string): boolean {
  return pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern;
}

/** An exact name, or a prefix when the pattern ends in `*`; `name` is normalized first. */
export function matchesNeverPattern(pattern: string, name: string): boolean {
  return matchesNormalized(pattern, normalizeNeverName(name));
}

/** True for a matcher that also takes the tables the place's hierarchy has extend its own (FIX-287, B-946). */
const takesExtending = (matcher: NeverTableMatcher): boolean => matcher.extensions === true || matcher.knownExtensions === true;

/**
 * The pattern of a table matcher that takes the table `name` (normalized): one of its `tables`
 * matches it and none of its `except` does (FIX-154), or, for a matcher with `extensions` or `knownExtensions`, the
 * place's hierarchy has it extend one of them (FIX-287: that table); else undefined.
 */
function tablePattern(matcher: NeverTableMatcher, name: string, place: NeverPlace = {}): string | undefined {
  const pattern = matcher.tables.find((p) => matchesNormalized(p, name));
  if (pattern !== undefined) return matcher.except?.some((p) => matchesNormalized(p, name)) ? undefined : pattern;
  const extended = takesExtending(matcher) ? place.hierarchy?.extending.get(name) : undefined;
  return extended !== undefined && matcher.tables.includes(extended) ? extended : undefined;
}

/** A table matcher's hit on the table `name` (normalized), with `via` where it takes the table as one that extends its own (FIX-287). */
function tableHit<M extends NeverTableMatcher>(row: NeverRow, matcher: M, name: string, place: NeverPlace): NeverHit<M> | undefined {
  const pattern = tablePattern(matcher, name, place);
  if (pattern === undefined) return undefined;
  return matchesNormalized(pattern, name) ? { row, matcher, pattern } : { row, matcher, pattern, via: name };
}

/**
 * The tables an `extensions` matcher's tables are extended by in a knowledge build, and the
 * ancestors of a table it holds (FIX-287): the place's hierarchy for a run with that knowledge;
 * undefined where the build cannot be read, and a table whose ancestors it cannot read is one it
 * does not hold (fail closed). So is one whose ancestors stop short of a root, at a parent the
 * build does not hold or in a loop (review round 1): a partial build does not show that it
 * extends none of the matcher's tables.
 */
export function neverHierarchy(tree: NeverTableTree): NeverHierarchy | undefined {
  const extending = new Map<string, string>();
  try {
    for (const { matcher } of IN_FRAME.tables) {
      if (!takesExtending(matcher)) continue;
      for (const table of matcher.tables) {
        if (!tree.hasTable(table)) continue;
        for (const child of tree.descendants(table)) {
          const name = normalizeNeverName(child);
          if (!extending.has(name)) extending.set(name, table);
        }
      }
    }
  } catch {
    return undefined;
  }
  const read = new Map<string, readonly string[] | undefined>();
  const ancestors = (table: string): readonly string[] | undefined => {
    const name = normalizeNeverName(table);
    if (!read.has(name)) {
      let chain: readonly string[] | undefined;
      try {
        const own = tree.hasTable(name) ? tree.ancestors(name) : [];
        const root = own[own.length - 1];
        chain = root !== undefined && tree.table(root)?.parent === "" ? own.slice(1).map(normalizeNeverName) : undefined;
      } catch {
        chain = undefined;
      }
      read.set(name, chain);
    }
    return read.get(name);
  };
  return { extending, holds: (table) => ancestors(table) !== undefined, ancestors };
}

/** The place of a run with a knowledge build's tables (FIX-287); without them, or where they cannot be read, one that knows no table's hierarchy. */
export function neverKnowledgePlace(tree: NeverTableTree | undefined, stale = false): NeverPlace {
  const hierarchy = tree ? neverHierarchy(tree) : undefined;
  const typed = tree ? neverTyped(tree) : undefined;
  const references = tree && typeof tree.field === "function" ? neverReferences(tree) : undefined;
  return {
    ...(hierarchy ? { hierarchy } : {}),
    ...(typed ? { typed } : {}),
    ...(references ? { references } : {}),
    ...(references && !stale ? { holds: neverHolds(tree!) } : {}),
  };
}

/** Whether a knowledge build holds a table, and its field (B-946 review round 2); what it cannot read is not held. */
const neverHolds =
  (tree: NeverTableTree) =>
  (table: string, field: string | undefined): boolean => {
    try {
      return tree.hasTable(table) && (field === undefined || tree.field!(table, field) !== undefined);
    } catch {
      return false;
    }
  };

/** The references of a knowledge build's tables (B-946); a field it cannot read is one it does not hold. */
const neverReferences =
  (tree: NeverTableTree) =>
  (table: string, field: string): string | undefined => {
    try {
      const found = tree.field!(table, field);
      return found?.type.toLowerCase() === "reference" && found.reference !== "" ? normalizeNeverName(found.reference) : undefined;
    } catch {
      return undefined;
    }
  };

/**
 * The fields of the `fieldTypes` matchers' types as a knowledge build holds them (B-946), read once
 * a table; undefined for a build that gives no field. A table whose fields it cannot read is one it
 * does not hold.
 */
export function neverTyped(tree: NeverTableTree): NeverTyped | undefined {
  if (typeof tree.fields !== "function") return undefined;
  const read = new Map<string, readonly NeverHit<NeverTableMatcher>[]>();
  return (table) => {
    const name = normalizeNeverName(table);
    let hits = read.get(name);
    if (!hits) {
      hits = typedHits(tree, name);
      read.set(name, hits);
    }
    return hits;
  };
}

function typedHits(tree: NeverTableTree, name: string): NeverHit<NeverTableMatcher>[] {
  let fields: ReadonlyArray<{ readonly field: string; readonly type: string }>;
  try {
    fields = tree.hasTable(name) ? tree.fields!(name) : [];
  } catch {
    return [];
  }
  const out: NeverHit<NeverTableMatcher>[] = [];
  for (const { row, matcher } of OUTSIDE_FRAME.types) {
    const own = fields.filter((f) => matcher.fieldTypes.includes(normalizeNeverName(f.type))).map((f) => normalizeNeverName(f.field));
    if (own.length === 0) continue;
    const { id, source, verified, ops } = matcher;
    out.push({ row, matcher: { id, source, verified, ops, tables: [name], fields: own, fieldNamedAtRunTime: true }, pattern: name });
  }
  return out;
}

/** The namespace matcher whose namespace `name` is, in any case (B-946), or undefined. */
export function neverNamespaceHit(name: string, place: NeverPlace = {}): NeverHit<NeverNamespaceMatcher> | undefined {
  const lower = normalizeNeverName(name);
  const found = at(place).namespaces.find(({ matcher }) => matcher.namespaces.includes(lower));
  return found ? { ...found, pattern: lower } : undefined;
}

/** The first of a namespace matcher's `operationWords` that an operation's name holds, in any case (B-946), or undefined. */
export function neverOperationWord(matcher: NeverNamespaceMatcher, name: string): string | undefined {
  const lower = name.toLowerCase();
  return matcher.operationWords.find((word) => lower.includes(word));
}

/** The pattern of a table matcher that takes `table`, whatever the write's op and fields, or undefined: for a place that sees tables only (the frame's validator). */
export function neverTableTakes(matcher: NeverTableMatcher, table: string): string | undefined {
  return tablePattern(matcher, normalizeNeverName(table));
}

/**
 * The table matchers a record write of `op` on `table` meets, in file order. A matcher with
 * `fields` or `fieldsContaining` matches only a write that sets one of them: the caller checks that.
 */
export function neverTableHits(table: string, op: NeverOp, place: NeverPlace = {}): NeverHit<NeverTableMatcher>[] {
  const name = normalizeNeverName(table);
  const out: NeverHit<NeverTableMatcher>[] = [];
  for (const { row, matcher } of at(place).tables) {
    if (!matcher.ops.includes(op)) continue;
    const hit = tableHit(row, matcher, name, place);
    if (hit) out.push(hit);
  }
  for (const hit of place.typed?.(name) ?? []) if (hit.matcher.ops.includes(op)) out.push(hit);
  return out;
}

/**
 * The `extensions` matchers whose hierarchy rule takes a record write of `op` on `table` because
 * the place does not know the table's hierarchy (FIX-287): it has no knowledge, the knowledge does
 * not hold the table, or not its parents up to a root, or the place cannot resolve it (`null`).
 * Such a matcher takes the write only where it sets a field whose name holds one of its
 * `fieldsContaining` (`neverPartsTaken`), or one named at run time in a script whose text holds
 * one (`neverExtensionPartInScript`, review round 1): the caller checks that. A table the matcher
 * takes itself is `neverTableHits`'s.
 */
export function neverHierarchyUnknownHits(table: string | null, op: NeverOp, place: NeverPlace = {}): NeverHit<NeverTableMatcher>[] {
  const name = table === null ? null : normalizeNeverName(table);
  const out: NeverHit<NeverTableMatcher>[] = [];
  for (const { row, matcher } of at(place).tables) {
    if (matcher.extensions !== true || !matcher.ops.includes(op)) continue;
    if (name !== null && (tablePattern(matcher, name, place) !== undefined || place.hierarchy?.holds(name) === true)) continue;
    out.push({ row, matcher, pattern: matcher.tables[0]! });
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

/** True for a table matcher that counts a write only with the fields it sets (`fields` or `fieldsContaining`). */
export const isFieldMatcher = (matcher: NeverTableMatcher): boolean => matcher.fields !== undefined || matcher.fieldsContaining !== undefined;

/** True when a write on `table` counts only with the fields it sets (a matcher with `fields` or `fieldsContaining`). */
export function isNeverFieldTable(table: string, place: NeverPlace = {}): boolean {
  const name = normalizeNeverName(table);
  return (
    at(place).tables.some(({ matcher }) => isFieldMatcher(matcher) && tablePattern(matcher, name, place) !== undefined) || (place.typed?.(name).length ?? 0) > 0
  );
}

/**
 * The fields of `set` (normalized names) that a matcher narrowed to fields takes: its `fields`
 * that `set` holds, in the matcher's order, then each name of `set` that holds one of its
 * `fieldsContaining` (FIX-274), in the order of `set`.
 */
export function neverFieldsTaken(matcher: NeverTableMatcher, set: ReadonlySet<string>): string[] {
  const taken = (matcher.fields ?? []).filter((field) => set.has(field));
  const parts = matcher.fieldsContaining;
  if (parts) for (const field of set) if (!taken.includes(field) && parts.some((part) => field.includes(part))) taken.push(field);
  return taken;
}

/**
 * The matchers narrowed to fields that take a field of this name (normalized; undefined: one the
 * place cannot read) for one of `ops`, on whatever table: for a write of a table the place cannot
 * tell (B-946 review round 1). A field of a password type is the knowledge's to tell, by its table.
 */
export function neverFieldNameHits(name: string | undefined, ops: readonly NeverOp[], place: NeverPlace = {}): NeverHit<NeverTableMatcher>[] {
  // A flag, no secret, though its name holds a part of the OAuth secrets' names (B-946 review round 2).
  if (name === "password_needs_reset") return [];
  const set = name === undefined ? undefined : new Set([name]);
  return at(place).tables.flatMap(({ row, matcher }) =>
    isFieldMatcher(matcher) &&
    matcher.ops.some((op) => ops.includes(op)) &&
    (set ? neverFieldsTaken(matcher, set).length > 0 : matcher.fieldNamedAtRunTime === true)
      ? [{ row, matcher, pattern: matcher.tables[0]! }]
      : [],
  );
}

/** The fields of `set` (normalized names) whose names hold one of a matcher's `fieldsContaining` (FIX-287's rule for a table whose hierarchy is unknown). */
export function neverPartsTaken(matcher: NeverTableMatcher, set: Iterable<string>): string[] {
  const parts = matcher.fieldsContaining ?? [];
  return [...new Set(set)].filter((field) => parts.some((part) => field.includes(part)));
}

/** The first of the `extensions` matchers' `fieldsContaining` that `text` holds, in any case, or undefined (FIX-287). */
export function neverExtensionPartIn(text: string, place: NeverPlace = {}): string | undefined {
  const lower = text.toLowerCase();
  for (const { matcher } of at(place).tables) {
    if (matcher.extensions !== true) continue;
    const part = matcher.fieldsContaining?.find((p) => lower.includes(p));
    if (part !== undefined) return part;
  }
  return undefined;
}

/**
 * The first of the `extensions` matchers' `fieldsContaining` that a script holds (FIX-287 review
 * round 1): in `code`, its names, each word without a `_` split where a lower-case letter or a
 * digit meets a capital (a script names its own values in camel case, `systemFault` or
 * `formFactor`, and a field in lower snake case; `multiFactor` still reads `multi_factor`), or in
 * `texts`, its strings and a --file, as written; in any case.
 */
export function neverExtensionPartInScript(code: Iterable<string>, texts: Iterable<string>, place: NeverPlace = {}): string | undefined {
  const words = [...code].map((text) => text.replace(/[\w$]+/g, (word) => (word.includes("_") ? word : word.replace(/([a-z0-9])(?=[A-Z])/g, "$1_"))));
  return neverExtensionPartIn([...words, ...texts].join("\n"), place);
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
  const names = (words: ReadonlySet<string>, patterns: readonly string[], taken: (word: string) => boolean = () => true): string | undefined =>
    patterns.find((p) => (p.endsWith("*") ? [...words].some((word) => word.startsWith(p.slice(0, -1)) && taken(word)) : words.has(p) && taken(p)));
  const tables: NeverHit<NeverTableMatcher>[] = [];
  for (const { row, matcher } of at(place).tables) {
    // A word a family's `except` takes is no name of the matcher (FIX-154).
    const except = matcher.except;
    const pattern = names(tableWords, matcher.tables, except ? (word) => !except.some((p) => matchesNormalized(p, word)) : undefined);
    const hit = pattern !== undefined ? { row, matcher, pattern } : extendedIn(row, matcher, tableWords, place);
    if (hit) tables.push(hit);
  }
  // A table the run's knowledge gives a field of a listed type (B-946).
  if (place.typed) for (const word of tableWords) tables.push(...place.typed(word));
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

/** The names a spelled-name test reads, split for a matcher's `except` (FIX-154). */
export interface SpelledSplit {
  /** The test of the names known only in part, built when a matcher with `except` needs it. */
  partly: () => (pattern: string) => boolean;
  /** The names known whole. */
  whole: readonly string[];
}

/**
 * The table matchers a name the script spells in parts may meet (B-019, FIX-065): a matcher counts
 * when `mayMatch`, the test of those names (`spelledNameTest` in src/analyzer/spelled.ts), accepts one of its
 * patterns. For a check that cannot see the whole name (fail closed). A matcher with `except`
 * (FIX-154) counts for a name known whole only when it takes that name, and for one known in part
 * whatever its `except` holds; without `split` the place cannot tell them apart, so `except` is
 * not read (fail closed).
 */
export function neverSpelledTableHits(mayMatch: (pattern: string) => boolean, place: NeverPlace = {}, split?: SpelledSplit): NeverHit<NeverTableMatcher>[] {
  const out: NeverHit<NeverTableMatcher>[] = [];
  let partly: ((pattern: string) => boolean) | undefined;
  for (const { row, matcher } of at(place).tables) {
    let pattern = matcher.tables.find(mayMatch);
    if (pattern !== undefined && matcher.except && split) {
      partly ??= split.partly();
      pattern = matcher.tables.find(partly) ?? split.whole.map((name) => tablePattern(matcher, normalizeNeverName(name), place)).find((p) => p !== undefined);
    }
    if (pattern !== undefined) out.push({ row, matcher, pattern });
    // FIX-287: a name that may spell a table the place's hierarchy has extend one of the matcher's.
    else if (takesExtending(matcher)) {
      const hit = extendedIn(row, matcher, [...(place.hierarchy?.extending.keys() ?? [])].filter(mayMatch), place);
      if (hit) out.push(hit);
    }
  }
  return out;
}

/** An `extensions` matcher's hit on the first of `names` (normalized) that the place's hierarchy has extend one of its tables (FIX-287), or undefined. */
function extendedIn(row: NeverRow, matcher: NeverTableMatcher, names: Iterable<string>, place: NeverPlace): NeverHit<NeverTableMatcher> | undefined {
  if (!takesExtending(matcher) || !place.hierarchy) return undefined;
  for (const name of names) {
    const extended = place.hierarchy.extending.get(name);
    if (extended !== undefined && matcher.tables.includes(extended)) return { row, matcher, pattern: extended, via: name };
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------
// Named control records and drops (FIX-154)

/** The table of the system properties, whose records the property matchers name. */
const PROPERTY_TABLE = "sys_properties";

/** A text as a record's name is looked for in it: lower case, each run of white space one space. */
const recordText = (text: string): string => text.toLowerCase().replace(/\s+/g, " ");

/**
 * The record matchers a record write of `op` on `table` meets, in file order: one of their
 * `recordTables` matches the table. The caller checks that the script names one of their records.
 */
export function neverRecordTableHits(table: string, op: NeverOp, place: NeverPlace = {}): NeverHit<NeverRecordMatcher>[] {
  const name = normalizeNeverName(table);
  const out: NeverHit<NeverRecordMatcher>[] = [];
  for (const { row, matcher } of at(place).records) {
    if (!matcher.ops.includes(op)) continue;
    const pattern = matcher.recordTables.find((p) => matchesNormalized(p, name));
    if (pattern !== undefined) out.push({ row, matcher, pattern });
  }
  return out;
}

/**
 * The record matchers one of whose records the texts name, in file order, each with the first of
 * its records a text holds as a part, in any case, white space as one space: the script's strings
 * and its `--file` texts, as the place reads them.
 */
export function neverRecordMentions(texts: Iterable<string>, place: NeverPlace = {}): NeverHit<NeverRecordMatcher>[] {
  const lowered = [...texts].map(recordText);
  const out: NeverHit<NeverRecordMatcher>[] = [];
  for (const { row, matcher } of at(place).records) {
    const name = matcher.records.find((record) => lowered.some((text) => text.includes(record)));
    if (name !== undefined) out.push({ row, matcher, pattern: name });
  }
  return out;
}

/**
 * The record matchers one of whose tables the texts name as a whole word, in any case, each with
 * the first such word: what a drop of a table the analyzer cannot resolve meets, as it deletes
 * every record of the table, the named ones too (FIX-154 review round 1).
 */
export function neverRecordTablesNamedIn(texts: Iterable<string>, place: NeverPlace = {}): NeverHit<NeverRecordMatcher>[] {
  const words = new Set<string>();
  for (const text of texts) for (const word of text.toLowerCase().match(/[a-z0-9_]+/g) ?? []) words.add(word);
  const out: NeverHit<NeverRecordMatcher>[] = [];
  for (const { row, matcher } of at(place).records) {
    let pattern: string | undefined;
    for (const word of words) {
      if (matcher.recordTables.some((p) => matchesNormalized(p, word))) {
        pattern = word;
        break;
      }
    }
    if (pattern !== undefined) out.push({ row, matcher, pattern });
  }
  return out;
}

/** The record matchers one of whose tables a table argument may spell in parts (FIX-065's test), for the same drop. */
export function neverSpelledRecordTableHits(mayMatch: (pattern: string) => boolean, place: NeverPlace = {}): NeverHit<NeverRecordMatcher>[] {
  const out: NeverHit<NeverRecordMatcher>[] = [];
  for (const { row, matcher } of at(place).records) {
    const pattern = matcher.recordTables.find(mayMatch);
    if (pattern !== undefined) out.push({ row, matcher, pattern });
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// A control's named record by its sys_id, by a key read at run time, or by a part of its name (FIX-273)

/**
 * The fields that say which of a control's named records a record of these tables is, or which one
 * it ties to (FIX-273): its `sys_id`, its name, and on the tables that join the named records the
 * references to them. Code, not the list, as the platform's schema: the records matchers name the
 * tables (FIX-154). A table of a records matcher this does not know has the fields of them all.
 */
const RECORD_KEY_FIELDS: ReadonlyArray<readonly [pattern: string, fields: readonly string[]]> = [
  ["sys_user_group", ["sys_id", "name"]],
  ["sys_user_role", ["sys_id", "name"]],
  ["sys_security_acl", ["sys_id", "name"]],
  ["sysauto*", ["sys_id", "name"]],
  ["sys_trigger", ["sys_id", "name", "document_key"]],
  ["sys_user_grmember", ["sys_id", "group"]],
  ["sys_group_has_role", ["sys_id", "group", "role"]],
  ["sys_user_has_role", ["sys_id", "role"]],
  ["sys_user_role_contains", ["sys_id", "role", "contains"]],
  ["sys_security_acl_role", ["sys_id", "sys_security_acl", "sys_user_role"]],
];
/** Every key field of those tables: what a record whose table the analyzer cannot tell may have. */
const ANY_RECORD_KEY: ReadonlySet<string> = new Set(RECORD_KEY_FIELDS.flatMap(([, fields]) => fields));

/** True when a records matcher's `recordTables` take `table` (FIX-154): its records may be a control's named ones. */
export function isNeverRecordTable(table: string, place: NeverPlace = {}): boolean {
  const name = normalizeNeverName(table);
  return at(place).records.some(({ matcher }) => matcher.recordTables.some((p) => matchesNormalized(p, name)));
}

/**
 * True when `field` (its first part: `group.name` is `group`'s) says which of a control's named
 * records a record of `table` is, or ties it to one (FIX-273). `table` null: a record whose table
 * the analyzer cannot tell, which may be of any of those tables.
 */
export function isNeverRecordKey(table: string | null, field: string): boolean {
  const first = normalizeNeverName(field).split(".")[0] ?? "";
  if (table === null) return ANY_RECORD_KEY.has(first);
  const name = normalizeNeverName(table);
  const known = RECORD_KEY_FIELDS.find(([pattern]) => matchesNormalized(pattern, name));
  return (known ? known[1] : [...ANY_RECORD_KEY]).includes(first);
}

/**
 * The keys of `table` besides its `sys_id` (FIX-273 review round 5): one on most tables (a group's
 * name, a membership's group), two where a row joins two references or a trigger names its job (a
 * group's grant, a containment, an ACL's role, a trigger), and every table's for one the code map
 * does not hold. Where there are two or more, a choice by one of them leaves the other free, so only
 * the `sys_id`, or all of them together, pin a row.
 */
export function neverRecordOtherKeys(table: string): readonly string[] {
  const name = normalizeNeverName(table);
  const known = RECORD_KEY_FIELDS.find(([pattern]) => matchesNormalized(pattern, name));
  return (known ? known[1] : [...ANY_RECORD_KEY]).filter((field) => field !== "sys_id");
}

/** The operators of a filter that select a record by its whole key: `=` and `IN` (the default `=` too). */
const RECORD_KEY_WHOLE: ReadonlySet<string> = new Set(["", "=", "IN"]);
/** The operators that only leave records out, or keep those without a key: they select none by a part of one. */
const RECORD_KEY_EXCLUDING: ReadonlySet<string> = new Set(["!=", "NOT IN", "NOT LIKE", "NOTLIKE", "DOES NOT CONTAIN", "ISEMPTY", "EMPTYSTRING", "NSAMEAS"]);

/**
 * How a filter on a key field with `operator` selects (FIX-273): by the whole key (`whole`), by
 * leaving keys out (`excludes`), or otherwise (`part`): a part of a name (`STARTSWITH`, `ENDSWITH`,
 * `LIKE`, `CONTAINS`), a pattern, a range, any key (`ISNOTEMPTY`, `ANYTHING`) or one it reads at run
 * time, which selects records whose names the analyzer cannot list, the named ones too.
 */
export function neverRecordKeyOperator(operator: string): "whole" | "excludes" | "part" {
  const op = operator.trim().toUpperCase().replace(/\s+/g, " ");
  if (RECORD_KEY_WHOLE.has(op)) return "whole";
  return RECORD_KEY_EXCLUDING.has(op) ? "excludes" : "part";
}

/**
 * The platform's text-search pseudo-fields, in any case (FIX-273 review round 1): a filter on one
 * searches each record's text, so it may select a named record by a part of its name, through a
 * query method (`addQuery`, `addOrCondition`, GlideQuery's `where`) as through an encoded query.
 */
export function isNeverTextSearchField(field: string): boolean {
  return /^(?:123textquery321|ir_and_or_query|ir_or_query|ir_and_query)$/.test(field.trim().toLowerCase());
}

/**
 * The methods that filter by a field's emptiness, by the operator each stands for (FIX-273 review
 * round 1): `addNotNullQuery(f)` is `f ISNOTEMPTY`, which selects every record with a key, the
 * named ones too, and `addNullQuery(f)` is `f ISEMPTY`, which selects none by its key.
 */
export const NEVER_NULL_FILTERS: ReadonlyMap<string, string> = new Map([
  ["addNotNullQuery", "ISNOTEMPTY"],
  ["addNullQuery", "ISEMPTY"],
  ["whereNotNull", "ISNOTEMPTY"],
  ["orWhereNotNull", "ISNOTEMPTY"],
  ["whereNull", "ISEMPTY"],
  ["orWhereNull", "ISEMPTY"],
]);

/** The most sys_ids `before()` reads (FIX-273): a script that holds more is refused as one whose sys_ids it cannot all read. */
export const NEVER_RECORD_KEYS_MAX = 64;

/**
 * The sys_ids the texts may hold (FIX-273): each run of 32 or more hexadecimal digits, in any case
 * (the platform compares a sys_id in any case), read as every 32 of them in a row, so that a key
 * right after an operator (`groupLIKE…`) counts; in lower case, once each, in order. `before()`
 * refuses one that is a control's named record's.
 */
export function neverRecordKeys(texts: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const text of texts) {
    for (const match of text.matchAll(/[0-9a-f]{32,}/gi)) {
      const run = match[0].toLowerCase();
      for (let i = 0; i + 32 <= run.length; i++) out.add(run.slice(i, i + 32));
    }
  }
  return [...out];
}

/** The key fields of each table of the records matchers, as `before()` reads a record it loads by a key (FIX-273): those of its references. */
export function neverRecordKeyFieldsCopy(): Record<string, readonly string[]> {
  const out: Record<string, readonly string[]> = {};
  for (const [pattern, fields] of RECORD_KEY_FIELDS) out[pattern] = fields.filter((f) => f !== "sys_id");
  return out;
}

/**
 * What a TableUtils drop of `table` meets (FIX-154): it deletes the table with every record and
 * field, so every matcher that names the table counts whatever its ops and fields. The table
 * matchers (by their patterns and `except`), the record matchers of its records, the preference
 * matchers for `sys_user_preference` and the property matchers for `sys_properties`, in file order.
 */
export function neverDropHits(table: string, place: NeverPlace = {}): NeverHit[] {
  const name = normalizeNeverName(table);
  const out: NeverHit[] = [];
  const { rows, tables, records, preferences, properties } = at(place);
  for (const row of rows) {
    for (const { matcher } of tables.filter((t) => t.row === row)) {
      const hit = tableHit(row, matcher, name, place);
      if (hit) out.push(hit);
    }
    for (const { matcher } of records.filter((r) => r.row === row)) {
      const pattern = matcher.recordTables.find((p) => matchesNormalized(p, name));
      if (pattern !== undefined) out.push({ row, matcher, pattern });
    }
    if (name === NEVER_PREFERENCE_TABLE)
      for (const { matcher } of preferences.filter((p) => p.row === row)) out.push({ row, matcher, pattern: NEVER_PREFERENCE_TABLE });
    if (name === PROPERTY_TABLE) for (const { matcher } of properties.filter((p) => p.row === row)) out.push({ row, matcher, pattern: PROPERTY_TABLE });
  }
  return out;
}

/**
 * One hit for each row that names a table (a table, record, preference or property matcher), with
 * its first such matcher, in file order: what a drop meets whose tables nothing shows to be none
 * of the listed ones (`dropTableAndExtensions()` of a table without the knowledge, FIX-154).
 */
export function neverEveryTableHits(place: NeverPlace = {}): NeverHit[] {
  const out: NeverHit[] = [];
  for (const row of at(place).rows) {
    const matcher = row.match.find((m) => isTableMatcher(m) || isRecordMatcher(m) || isPreferenceMatcher(m) || isPropertyMatcher(m));
    if (matcher === undefined) continue;
    const pattern = isTableMatcher(matcher)
      ? matcher.tables[0]!
      : isRecordMatcher(matcher)
        ? matcher.recordTables[0]!
        : isPreferenceMatcher(matcher)
          ? NEVER_PREFERENCE_TABLE
          : PROPERTY_TABLE;
    out.push({ row, matcher, pattern });
  }
  return out;
}

/**
 * True for a table of the customer's own (`u_` in global, `x_` in a scope): no listed table is
 * one (the file's validation refuses such a pattern), and a platform table extends none, so the
 * tables that extend it are the customer's too (FIX-154).
 */
export function isCustomerTable(table: string): boolean {
  return CUSTOMER_TABLE.test(normalizeNeverName(table));
}
