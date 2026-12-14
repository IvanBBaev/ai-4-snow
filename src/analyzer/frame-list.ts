// FRAME-READ-STRICT's list (B-967; OD-53 I4-U20): the one versioned data file of what an agent's
// script may use inside a story frame, validated when this module loads. Pure: no I/O.
//
// A leaf: it imports its data file only. An invalid file throws, so nothing judges a framed script
// with a list it cannot read (fail closed): an unknown key or kind, a name that is not an
// identifier, a duplicate, a reflective member (`constructor`, `__proto__`, …), a row that extends
// a row it cannot see, or a query call that is not one of the row's calls. A row that `extends`
// another class row gets that row's methods, query calls and fields too.

import listData from "./data/frame-read-strict.v1.json" with { type: "json" };

export type FrameRowKind = "class" | "object" | "value" | "ecmascript";

export const FRAME_ROW_KINDS: readonly FrameRowKind[] = ["class", "object", "value", "ecmascript"];

export interface FrameRow {
  /** Unique across the file, kebab-case. */
  readonly id: string;
  readonly kind: FrameRowKind;
  /** Global names (a value row: the names of the values it describes, for messages). */
  readonly names: readonly string[];
  /** The class row whose methods, query calls and fields this row takes too. */
  readonly extends?: string;
  /** `new Name(…)` is allowed. */
  readonly new: boolean;
  /** `Name(…)` is allowed (ECMAScript's own functions and constructors). */
  readonly call: boolean;
  /** The name may stand as a value (`undefined`). */
  readonly value: boolean;
  /** Read methods of the row's instances (a value row: of the values), with those of the row it extends. */
  readonly methods: readonly string[];
  /** Calls on the global itself (`gs.getProperty`). */
  readonly statics: readonly string[];
  /** Members of the global that hold data (`A4S.params`); their own members are data too. */
  readonly data: readonly string[];
  /** The calls whose arguments are query terms (`new` for the constructor), with those of the row it extends. */
  readonly query: readonly string[];
  /** A member read that is no method reads a field (a record's, a field's own fields when dot-walking). */
  readonly fields: boolean;
  /** The methods may be called on a value the analyzer cannot type: such a value may be one of these. */
  readonly untyped: boolean;
  /** The row's words in a refusal's `next`, instead of its names and methods. */
  readonly summary?: string;
  readonly source: string;
  /** False for names no documentation confirms. */
  readonly verified: boolean;
}

export interface FrameList {
  /** Bumped by every row added or changed. */
  readonly version: number;
  readonly rows: readonly FrameRow[];
}

/**
 * Members that reach past the script, which no row may list: the Function constructor, prototypes,
 * scopes, callers, getters and setters, Java reflection, and the wrapper's internals.
 */
export const REFLECTIVE_MEMBERS: ReadonlyMap<string, string> = new Map([
  ["constructor", "the Function constructor, which runs code from a string"],
  ["prototype", "a prototype, which every object of its kind shares"],
  ["__proto__", "an object's prototype"],
  ["__parent__", "a function's scope, and through it the run's wrapper"],
  ["__defineGetter__", "a getter, which runs code on a read"],
  ["__defineSetter__", "a setter, which runs code on a write"],
  ["__lookupGetter__", "a getter of another object"],
  ["__lookupSetter__", "a setter of another object"],
  ["__iterator__", "an iterator hook of Rhino"],
  ["__noSuchMethod__", "a hook of Rhino that runs on any call"],
  ["caller", "the calling function"],
  ["callee", "the running function"],
  ["getClass", "Java reflection"],
]);

const LIST_KEYS: ReadonlySet<string> = new Set(["$comment", "version", "rows"]);
const ROW_KEYS: ReadonlySet<string> = new Set([
  "id",
  "kind",
  "names",
  "extends",
  "new",
  "call",
  "value",
  "methods",
  "statics",
  "data",
  "query",
  "fields",
  "untyped",
  "summary",
  "source",
  "verified",
]);
const ROW_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const BOOLEAN_KEYS = ["new", "call", "value", "fields", "untyped"] as const;
const LIST_FIELDS = ["methods", "statics", "data", "query"] as const;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const isWrapperName = (name: string): boolean => /__a4s|__ai4snow/i.test(name);

/**
 * Every problem of a list as data, or none. A list with a problem is refused whole (see the module
 * comment); a version that is not a positive integer and an empty list are problems too.
 */
export function frameListProblems(data: unknown): string[] {
  const problems: string[] = [];
  if (!isRecord(data)) return ["the frame's list is not a JSON object"];
  for (const key of Object.keys(data)) if (!LIST_KEYS.has(key)) problems.push(`unknown key "${key}"`);
  if (!Number.isInteger(data.version) || (data.version as number) < 1) problems.push("version must be a positive integer");
  if (!Array.isArray(data.rows) || data.rows.length === 0) {
    problems.push("rows must be a non-empty array");
    return problems;
  }
  const ids = new Map<string, Record<string, unknown>>();
  const globals = new Set<string>();
  data.rows.forEach((row: unknown, r) => {
    const at = `rows[${r}]`;
    if (!isRecord(row)) {
      problems.push(`${at} is not an object`);
      return;
    }
    for (const key of Object.keys(row)) if (!ROW_KEYS.has(key)) problems.push(`${at}: unknown key "${key}"`);
    if (typeof row.id !== "string" || !ROW_ID.test(row.id)) problems.push(`${at}.id must be a kebab-case id such as glide-record`);
    else if (ids.has(row.id)) problems.push(`${at}.id ${row.id} is a duplicate`);
    const kind = row.kind as FrameRowKind;
    if (!FRAME_ROW_KINDS.includes(kind)) problems.push(`${at}.kind must be one of ${FRAME_ROW_KINDS.join(", ")}`);
    if (!isText(row.source)) problems.push(`${at}.source must be a non-empty string`);
    if (typeof row.verified !== "boolean") problems.push(`${at}.verified must be true or false`);
    if ("summary" in row && !isText(row.summary)) problems.push(`${at}.summary must be a non-empty string`);
    for (const key of BOOLEAN_KEYS) if (key in row && typeof row[key] !== "boolean") problems.push(`${at}.${key} must be true or false`);
    if (!Array.isArray(row.names) || row.names.length === 0) problems.push(`${at}.names must be a non-empty array`);
    else
      row.names.forEach((name: unknown, i) => {
        const where = `${at}.names[${i}]`;
        if (kind === "value") {
          if (!isText(name)) problems.push(`${where} must be a non-empty string`);
          return;
        }
        if (typeof name !== "string" || !IDENTIFIER.test(name)) problems.push(`${where} must be a global name`);
        else if (isWrapperName(name) || REFLECTIVE_MEMBERS.has(name)) problems.push(`${where} "${name}" may never be listed`);
        else if (globals.has(name)) problems.push(`${where} "${name}" is listed twice`);
        else globals.add(name);
      });
    for (const key of LIST_FIELDS) {
      if (!(key in row)) continue;
      const list = row[key];
      if (!Array.isArray(list) || list.length === 0) {
        problems.push(`${at}.${key} must be a non-empty array`);
        continue;
      }
      const seen = new Set<string>();
      list.forEach((name: unknown, i) => {
        const where = `${at}.${key}[${i}]`;
        if (typeof name !== "string" || !IDENTIFIER.test(name)) problems.push(`${where} must be a member name`);
        else if (isWrapperName(name) || REFLECTIVE_MEMBERS.has(name)) problems.push(`${where} "${name}" may never be listed`);
        else if (seen.has(name)) problems.push(`${where} "${name}" is a duplicate`);
        seen.add(name as string);
      });
    }
    if ("extends" in row) {
      const base = typeof row.extends === "string" ? ids.get(row.extends) : undefined;
      if (!base) problems.push(`${at}.extends must name an earlier row`);
      else if (base.kind !== "class" || kind !== "class") problems.push(`${at}.extends joins class rows only`);
    }
    const calls = new Set<string>([...listOf(row, "methods"), ...listOf(row, "statics"), ...(row.new === true ? ["new"] : [])]);
    const base = typeof row.extends === "string" ? ids.get(row.extends) : undefined;
    for (const name of base ? [...listOf(base, "methods"), ...(base.new === true ? ["new"] : [])] : []) calls.add(name);
    for (const name of listOf(row, "query")) if (!calls.has(name)) problems.push(`${at}.query names ${name}, which is not one of the row's calls`);
    problems.push(...kindProblems(row, kind, at));
    if (typeof row.id === "string" && !ids.has(row.id)) ids.set(row.id, row);
  });
  return problems;
}

function listOf(row: Record<string, unknown>, key: (typeof LIST_FIELDS)[number]): string[] {
  const list = row[key];
  return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
}

/** What each kind may hold: a value row is no global (no new, call, statics or data); only ECMAScript's own are called or stand as values. */
function kindProblems(row: Record<string, unknown>, kind: FrameRowKind, at: string): string[] {
  const problems: string[] = [];
  const allowed: Record<FrameRowKind, readonly string[]> = {
    class: ["new", "methods", "statics", "query", "fields", "untyped", "extends"],
    object: ["statics", "data", "query"],
    value: ["methods", "fields", "untyped"],
    ecmascript: ["new", "call", "value", "statics", "data"],
  };
  if (!FRAME_ROW_KINDS.includes(kind)) return problems;
  for (const key of [...BOOLEAN_KEYS, ...LIST_FIELDS, "extends"]) {
    if (key in row && !allowed[kind].includes(key)) problems.push(`${at}.${key} does not belong to a ${kind} row`);
  }
  return problems;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** The list in `data`, with each row's `extends` resolved, frozen; throws with every problem when it is not valid. */
export function validateFrameList(data: unknown): FrameList {
  const problems = frameListProblems(data);
  if (problems.length > 0) throw new Error(`the frame's list is not valid: ${problems.join("; ")}`);
  const raw = data as { version: number; rows: Array<Record<string, unknown>> };
  const rows: FrameRow[] = [];
  for (const row of raw.rows) {
    const base = typeof row.extends === "string" ? rows.find((r) => r.id === row.extends) : undefined;
    const merged = (key: "methods" | "query"): string[] => [...new Set([...(base?.[key] ?? []), ...listOf(row, key)])];
    rows.push({
      id: row.id as string,
      kind: row.kind as FrameRowKind,
      names: [...(row.names as string[])],
      ...(base ? { extends: base.id } : {}),
      new: row.new === true,
      call: row.call === true,
      value: row.value === true,
      methods: merged("methods"),
      statics: listOf(row, "statics"),
      data: listOf(row, "data"),
      query: merged("query"),
      fields: row.fields === true || Boolean(base?.fields),
      untyped: row.untyped === true,
      ...(typeof row.summary === "string" ? { summary: row.summary } : {}),
      source: row.source as string,
      verified: row.verified as boolean,
    });
  }
  return deepFreeze({ version: raw.version, rows });
}

export const FRAME_LIST: FrameList = validateFrameList(listData);

const byGlobal = new Map<string, FrameRow>();
for (const row of FRAME_LIST.rows) if (row.kind !== "value") for (const name of row.names) byGlobal.set(name, row);

/** The row of a global name (`GlideRecord`, `gs`, `Math`, `undefined`), if the list has it. */
export function frameGlobal(name: string): FrameRow | undefined {
  return byGlobal.get(name);
}

/** The row with this id; throws for an id the list does not have (a bug of the rule). */
export function frameRow(id: string): FrameRow {
  const row = FRAME_LIST.rows.find((r) => r.id === id);
  if (!row) throw new Error(`frame list: no row ${id}`);
  return row;
}

/** Every method the list allows on a value the analyzer cannot type: the methods of its `untyped` rows. */
export const UNTYPED_METHODS: ReadonlySet<string> = new Set(FRAME_LIST.rows.filter((row) => row.untyped).flatMap((row) => row.methods));

/** Every call whose arguments are query terms on a value the analyzer cannot type: the query calls of its `untyped` rows. */
export const UNTYPED_QUERY_CALLS: ReadonlySet<string> = new Set(
  FRAME_LIST.rows.filter((row) => row.untyped).flatMap((row) => row.query.filter((name) => name !== "new")),
);
