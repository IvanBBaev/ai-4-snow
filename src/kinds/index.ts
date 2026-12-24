// The kinds of change (B-949): which kind of `kinds.v1` a record write is. A leaf: it imports no CLI, output, analyzer or runner
// code. It fails closed: what the table or the facts do not settle is `unknown`, never a more permissive kind.
import kindsData from "../story/data/kinds.v1.json" with { type: "json" };
import {
  isCustomerTable,
  isFieldMatcher,
  isTableMatcher,
  isTypeMatcher,
  NEVER_LIST,
  NEVER_OPS,
  neverFieldsTaken,
  neverPropertyHit,
  neverTableHits,
} from "../never/index.js";
import type { ChangeOp, ChangeSet } from "../story/changeset.js";
import { KIND_NAMES } from "../story/types.js";
import type { Identifier, KindName, KindStage, KindVerdictName, Reversibility, SysId } from "../story/types.js";

export interface KindVerdict {
  kind: KindVerdictName;
  stage: KindStage;
  /** The worst class of the kind's row; null where no source gives one. */
  reversibility: Reversibility | null;
  /** Why, for `never`, `unknown` and a kind the facts raised: a fixed text, never a value. */
  reason?: string;
}

/** A field's `internal_type` and its default (null: none), as read. */
export interface KindField {
  type: string;
  default: string | null;
}

/** The live record an update or a remove targets: states only, never a value. */
export interface KindLive {
  /** Per field of a script type: true when it holds its default. */
  atDefault: Record<string, boolean>;
  /** Per flag of the table's row (`run_scripts`, `advanced`, a notification's `active`): true when on. */
  on: Record<string, boolean>;
  /** True when a field the operation does not set holds `javascript:`. */
  javascript: boolean;
  /** For an update that sets the field naming the table the record is about: that table before the operation. */
  about?: { table: Identifier; application: string };
  /** For an update that sets a field of the row's `owners`: the same as `KindFacts.owners`, before the operation. */
  owners?: Record<string, string | null>;
  /** A `sys_properties` record: its name, its type, and whether it is private or restricted to roles. */
  property?: { name: string; type: string; restricted: boolean };
}

/** What `kindOf` must be told: all of it read, none of it assumed. */
export interface KindFacts {
  /** Where the types come from; in a frame only `live` counts. */
  source: "live" | "knowledge";
  /** The frame's application and its scope's name; null outside a frame, where the kind is the table's. */
  frame: { application: SysId; scope: string } | null;
  /** The record's application (a data row's: its table's); an insert's: the session's. */
  application?: string;
  /** For a table no row names: its application, and every table it extends. */
  table?: { application: string; parents: Identifier[] };
  /** The table the record is about (a choice's, a UI policy's), after the operation, with that table's application. */
  about?: { table: Identifier; application: string };
  /**
   * Per field of the row's `owners` (a policy action's policy, a test step's test): the application of the record it names after
   * the operation; null where it names none.
   */
  owners?: Record<string, string | null>;
  /** Every field of the table, inherited ones too, set by the operation or not. */
  fields: Record<string, KindField>;
  /** For an update or a remove. */
  live?: KindLive;
}

export interface KindUse {
  kind: KindVerdictName;
  table: Identifier;
}

export interface KindsApi {
  /**
   * The kind of the complete record an operation leaves or removes, or `never` / `unknown`. A bare table, or an operation without
   * facts, has a kind only where no fact could make it stricter.
   */
  kindOf(op: ChangeOp | Identifier, facts?: KindFacts): KindVerdict;
  /** The change set's kinds × tables, each pair once, in the order of its operations. */
  kindsOf(changeSet: ChangeSet, factsFor?: (op: ChangeOp, index: number) => KindFacts | undefined): KindUse[];
  /**
   * Refuses a `kinds.v1` with a row that has no source or a key it does not know, a table on two rows or on a row and the never
   * list, or a script or password type among the plain ones.
   */
  validateKinds(data: unknown): KindsData;
}

interface Sourced {
  verified: boolean;
  source: string;
}
export interface KindRow extends Sourced {
  kind: KindName;
  stage: KindStage;
  reversibility: Reversibility[];
}
export interface KindTableRow extends Sourced {
  table: string;
  kind: KindName | "unknown";
  reason?: string;
  about?: string;
  owners?: string[];
  scriptFields?: string[];
  runFlags?: string[];
  inactive?: string;
}
interface TypeRow extends Sourced {
  type: string;
}
export interface KindsData {
  v: 1;
  kinds: KindRow[];
  tables: KindTableRow[];
  scriptTypes: TypeRow[];
  plainTypes: TypeRow[];
  addField: Sourced & { fields: string[]; types: string[] };
  property: Sourced & { types: string[]; fields: string[]; securityWords: string[]; securitySegments: string[]; securityFields: string[] };
}

const NAME = /^[a-z][a-z0-9_]{0,79}$/;
const ROW_TABLE = /^[a-z][a-z0-9_]{0,79}\*?$/;
const SYS_ID = /^[0-9a-f]{32}$/;
const PROPERTY_NAME = /^[a-z0-9_]+(?:[.-][a-z0-9_]+)*$/;
const STAGES: readonly unknown[] = ["v1", "s2", "code-1", "off"];
/** The nine Scripting Governance types (OD-35 C11): no edit of the data makes one of them plain. */
const GOVERNED_TYPES = ["script", "script_client", "script_plain", "script_server", "email_script", "html_script", "html_template", "xml", "condition_string"];
const CLASSES: readonly Reversibility[] = ["R1", "R2", "R3"];

type Plain = Record<string, unknown>;
const isPlain = (value: unknown): value is Plain =>
  value !== null && typeof value === "object" && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
/** An own property only: no name reaches `Object.prototype`. */
const own = (value: Plain, key: string): unknown => (Object.hasOwn(value, key) ? value[key] : undefined);

// ---------------------------------------------------------------------------------------------
// The data

const neverMatchers = NEVER_LIST.rows.flatMap((row) => row.match);
/** The never list's table patterns that take a write whatever fields it sets. */
const neverPatterns = neverMatchers.filter(isTableMatcher).filter((matcher) => !isFieldMatcher(matcher));
const passwordTypes = new Set(neverMatchers.filter(isTypeMatcher).flatMap((matcher) => matcher.fieldTypes));

const isNeverTable = (table: string): boolean => NEVER_OPS.some((op) => neverTableHits(table, op, { frame: true }).some((hit) => !isFieldMatcher(hit.matcher)));

/** True when the never list alone settles every table of a row: the row would map them a second time. */
const neverOwns = (table: string): boolean =>
  table.endsWith("*")
    ? neverPatterns.some(({ tables, except }) => !except && tables.some((p) => p.endsWith("*") && table.startsWith(p.slice(0, -1))))
    : isNeverTable(table);

export const validateKinds: KindsApi["validateKinds"] = (data) => {
  const fail = (what: string): never => {
    throw new Error(`kinds: ${what}`);
  };
  /** A misspelt key would drop a rule in silence. */
  const closed = (what: string, row: Plain, keys: readonly string[]): void => {
    for (const key of Object.keys(row)) if (!keys.includes(key)) fail(`${what} has the unknown key ${key}`);
  };
  if (!isPlain(data) || data["v"] !== 1) return fail("not a v1 table");
  closed("the file", data, ["$comment", "v", "kinds", "tables", "scriptTypes", "plainTypes", "addField", "property"]);
  const rows = (key: string): Plain[] => {
    const value = own(data, key);
    if (!Array.isArray(value) || value.length === 0 || !value.every(isPlain)) return fail(`${key} is no list of rows`);
    return value;
  };
  const sourced = (what: string, row: unknown, keys: readonly string[]): Plain => {
    if (!isPlain(row)) return fail(`${what} is missing`);
    closed(what, row, [...keys, "verified", "source"]);
    const source = own(row, "source");
    if (typeof source !== "string" || source.trim() === "") fail(`${what} has no source`);
    if (typeof own(row, "verified") !== "boolean") fail(`${what} has no verified`);
    return row;
  };
  const names = (what: string, value: unknown): void => {
    if (!Array.isArray(value) || value.length === 0 || !value.every((name) => typeof name === "string" && NAME.test(name))) fail(`${what} is no list of names`);
  };
  const once = (seen: Set<unknown>, what: string, key: unknown): void => {
    if (seen.has(key)) fail(`${what} is mapped twice`);
    seen.add(key);
  };

  const kinds = new Set<unknown>();
  for (const row of rows("kinds")) {
    const what = `the kind ${String(own(row, "kind"))}`;
    sourced(what, row, ["kind", "stage", "reversibility"]);
    if (!(KIND_NAMES as readonly unknown[]).includes(own(row, "kind"))) fail(`${what} is no kind`);
    once(kinds, what, own(row, "kind"));
    if (!STAGES.includes(own(row, "stage"))) fail(`${what} has no stage`);
    const classes = own(row, "reversibility");
    if (!Array.isArray(classes) || !classes.every((c) => CLASSES.includes(c as Reversibility))) fail(`${what} has no reversibility list`);
  }
  for (const kind of KIND_NAMES) if (!kinds.has(kind)) fail(`the kind ${kind} has no row`);

  const tables = new Set<unknown>();
  for (const row of rows("tables")) {
    const table = own(row, "table");
    const what = `the table ${String(table)}`;
    sourced(what, row, ["table", "kind", "reason", "about", "owners", "scriptFields", "runFlags", "inactive"]);
    if (typeof table !== "string" || !ROW_TABLE.test(table)) return fail(`${what} is no table name or pattern`);
    once(tables, what, table);
    if (neverOwns(table)) fail(`${what} is mapped twice: the never list holds it`);
    const kind = own(row, "kind");
    if (kind !== "unknown" && !kinds.has(kind)) fail(`${what} has no kind`);
    if (kind === "data") fail(`${what} is data by its live application only`);
    const reason = own(row, "reason");
    if (kind === "unknown" && (typeof reason !== "string" || reason.trim() === "")) fail(`${what} is unknown without a reason`);
    for (const key of ["owners", "scriptFields", "runFlags"]) if (Object.hasOwn(row, key)) names(`${what}'s ${key}`, row[key]);
    for (const key of ["about", "inactive"]) if (Object.hasOwn(row, key)) names(`${what}'s ${key}`, [row[key]]);
  }

  const types = new Set<unknown>(passwordTypes);
  const listed = { scriptTypes: new Set<unknown>(), plainTypes: new Set<unknown>() };
  for (const key of ["scriptTypes", "plainTypes"] as const)
    for (const row of rows(key)) {
      const what = `the type ${String(own(row, "type"))}`;
      sourced(what, row, ["type"]);
      names(what, [own(row, "type")]);
      once(types, what, own(row, "type"));
      listed[key].add(own(row, "type"));
    }
  for (const type of GOVERNED_TYPES) if (!listed.scriptTypes.has(type)) fail(`the type ${type} is no script type`);
  const addField = sourced("addField", own(data, "addField"), ["fields", "types"]);
  for (const key of ["fields", "types"]) names(`addField's ${key}`, own(addField, key));
  for (const type of addField["types"] as string[]) if (!listed.plainTypes.has(type)) fail(`addField's type ${type} is no plain type`);
  const property = sourced("property", own(data, "property"), ["types", "fields", "securityWords", "securitySegments", "securityFields"]);
  for (const key of ["types", "fields", "securityWords", "securitySegments", "securityFields"]) names(`property's ${key}`, own(property, key));
  // `choicelist` is a property's type and no field's, so these are only kept off the script and password types.
  for (const type of property["types"] as string[])
    if (listed.scriptTypes.has(type) || passwordTypes.has(type)) fail(`property's type ${type} is a script or password type`);
  // Names are read without their separators: a word that holds one would never match.
  for (const word of [...(property["securityWords"] as string[]), ...(property["securitySegments"] as string[])])
    if (word.includes("_")) fail(`property's word ${word} holds a separator`);
  return data as unknown as KindsData;
};

const DATA = validateKinds(kindsData);
const KINDS = new Map<string, KindRow>(DATA.kinds.map((row) => [row.kind, row]));
const EXACT = new Map(DATA.tables.filter((row) => !row.table.endsWith("*")).map((row) => [row.table, row]));
const PATTERNS = DATA.tables
  .filter((row) => row.table.endsWith("*"))
  .map((row) => ({ stem: row.table.slice(0, -1), row }))
  .sort((a, b) => b.stem.length - a.stem.length);
const SCRIPT_TYPES = new Set(DATA.scriptTypes.map((row) => row.type));
const PLAIN_TYPES = new Set(DATA.plainTypes.map((row) => row.type));
const PROPERTY_TABLE = "sys_properties";
const DICTIONARY_TABLE = "sys_dictionary";
const ADD_FIELD: KindTableRow = { table: DICTIONARY_TABLE, kind: "schema:add-field", about: "name", verified: false, source: DATA.addField.source };

/** The table's row: its exact name before a pattern, a longer pattern before a shorter one. */
const rowOf = (table: string): KindTableRow | undefined => EXACT.get(table) ?? PATTERNS.find(({ stem }) => table.startsWith(stem))?.row;

// ---------------------------------------------------------------------------------------------
// Verdicts

function verdict(kind: KindName, reason?: string): KindVerdict {
  const row = KINDS.get(kind);
  if (row === undefined) return unknown("no row for the kind");
  const reversibility = [...row.reversibility].sort().at(-1) ?? null;
  return { kind, stage: row.stage, reversibility, ...(reason === undefined ? {} : { reason }) };
}
const unknown = (reason: string): KindVerdict => ({ kind: "unknown", stage: "off", reversibility: null, reason });
const never = (reason: string): KindVerdict => ({ kind: "never", stage: "off", reversibility: null, reason });

/** The row's verdict where no fact could make it stricter: `unknown`, `code`, or a kind that is off. */
function settled(row: KindTableRow): KindVerdict | undefined {
  if (row.kind === "unknown") return unknown(row.reason ?? "unlisted");
  return row.kind === "code" || KINDS.get(row.kind)?.stage === "off" ? verdict(row.kind) : undefined;
}

// ---------------------------------------------------------------------------------------------
// Values

/**
 * `javascript:` anywhere in a value, so in every term of an encoded query too: in any case, in the forms NFKC folds (full-width
 * ones), with white space or characters of Unicode's classes C and Default_Ignorable_Code_Point between its letters, and with its
 * colon as `%3a`, `&colon;` or a numeric reference. An escaped letter, a double escape and a look-alike letter are not read.
 */
function holdsJavascript(value: unknown): boolean {
  const held = isPlain(value) ? own(value, "ref") : value;
  if (typeof held !== "string") return false;
  const text = held
    .normalize("NFKC")
    .replace(/[\s\p{C}\p{Default_Ignorable_Code_Point}]/gu, "")
    .toLowerCase();
  return /javascript(?::|%3a|&colon;|&#0*58(?!\d)|&#x0*3a(?![0-9a-f]))/.test(text);
}

const isRef = (value: unknown): boolean => isPlain(value) && Object.keys(value).length === 1 && typeof own(value, "ref") === "string";
const isValue = (value: unknown): boolean =>
  value === null || typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)) || isRef(value);
/** Only the plain spellings of false are off. */
const isOff = (value: unknown): boolean => value === false || value === 0 || value === "false" || value === "0";
const isEmpty = (value: unknown): boolean => value === null || value === "";
const isStates = (value: unknown): value is Record<string, boolean> => isPlain(value) && Object.values(value).every((state) => typeof state === "boolean");

interface Operation {
  op: "insert" | "update" | "remove";
  table: string;
  values: ReadonlyMap<string, unknown>;
}

/** The operation's parts, or the reason it cannot be read. */
function operationOf(op: Plain, table: string): Operation | string {
  const verb = own(op, "op");
  if (verb !== "insert" && verb !== "update" && verb !== "remove") return "no operation";
  if (verb === "remove") return Object.hasOwn(op, "values") ? "a remove with values" : { op: verb, table, values: new Map() };
  const values = own(op, "values");
  if (!isPlain(values)) return "no values";
  const entries = Object.entries(values);
  if (entries.length === 0) return "no values";
  if (!entries.every(([name, value]) => NAME.test(name) && isValue(value))) return "a field name or value of another shape";
  return { op: verb, table, values: new Map(entries) };
}

interface Facts {
  source: unknown;
  frame: { application: string; scope: string } | null;
  fields: ReadonlyMap<string, KindField>;
  live: KindLive | undefined;
  raw: Plain;
}

/** The facts, or the reason they cannot be read. */
function factsOf(facts: unknown): Facts | string {
  if (facts === undefined) return "facts-missing";
  if (!isPlain(facts)) return "facts of another shape";
  const source = own(facts, "source");
  if (source !== "live" && source !== "knowledge") return "no source of the types";
  const frame = own(facts, "frame");
  if (frame !== null) {
    if (!isPlain(frame)) return "no frame application";
    const [application, scope] = [own(frame, "application"), own(frame, "scope")];
    if (typeof application !== "string" || !SYS_ID.test(application)) return "no frame application";
    if (typeof scope !== "string" || !NAME.test(scope) || scope === "global") return "no frame scope";
    if (source !== "live") return "types from the knowledge in a frame";
  }
  const fields = own(facts, "fields");
  if (!isPlain(fields) || Object.keys(fields).length === 0) return "no field types";
  const types = new Map<string, KindField>();
  for (const [name, field] of Object.entries(fields)) {
    if (!isPlain(field)) return "a field without a type";
    const [type, byDefault] = [own(field, "type"), own(field, "default")];
    if (typeof type !== "string" || (byDefault !== null && typeof byDefault !== "string")) return "a field without a type or default";
    types.set(name, { type: type.toLowerCase(), default: byDefault });
  }
  const live = own(facts, "live");
  if (live !== undefined) {
    if (!isPlain(live) || !isStates(own(live, "atDefault")) || !isStates(own(live, "on")) || typeof own(live, "javascript") !== "boolean")
      return "live states of another shape";
  }
  return { source, frame: frame as Facts["frame"], fields: types, live: live as KindLive | undefined, raw: facts };
}

// ---------------------------------------------------------------------------------------------
// The kind

/** The tables the facts say the table extends, or null when they do not say. */
function parentsOf(facts: unknown): string[] | null {
  const table = isPlain(facts) ? own(facts, "table") : undefined;
  const parents = isPlain(table) ? own(table, "parents") : undefined;
  return Array.isArray(parents) && parents.every((name) => typeof name === "string" && NAME.test(name)) ? (parents as string[]) : null;
}

/** The never list's verdict: a table it holds whatever the operation, a field it holds, a password field, a property's name. */
function neverVerdict(tables: readonly string[], op: Plain | undefined, facts: unknown): KindVerdict | undefined {
  if (tables.some(isNeverTable)) return never("the never list holds the table");
  const values = op === undefined ? undefined : own(op, "values");
  const set = isPlain(values) ? values : {};
  const names = new Set(Object.keys(set).map((name) => name.trim().toLowerCase()));
  for (const table of tables)
    for (const verb of NEVER_OPS)
      for (const { matcher } of neverTableHits(table, verb, { frame: true }))
        if (isFieldMatcher(matcher) && neverFieldsTaken(matcher, names).length > 0) return never("the never list holds a field");
  const given = isPlain(facts) ? own(facts, "fields") : undefined;
  if (isPlain(given))
    for (const name of Object.keys(set)) {
      const field = own(given, name);
      const type = isPlain(field) ? own(field, "type") : undefined;
      if (typeof type === "string" && passwordTypes.has(type.trim().toLowerCase())) return never("a password field");
    }
  if (tables[0]?.trim().toLowerCase() === PROPERTY_TABLE) {
    const live = isPlain(facts) ? own(facts, "live") : undefined;
    const property = isPlain(live) ? own(live, "property") : undefined;
    const before = isPlain(property) ? property : {};
    for (const name of [own(set, "name"), own(before, "name")])
      if (typeof name === "string" && neverPropertyHit(name)) return never("the never list holds the property");
    const typeField = isPlain(given) ? own(given, "type") : undefined;
    // An insert that sets no type takes the default; on an update both the live type and the new one count.
    const byDefault =
      op !== undefined && own(op, "op") === "insert" && !Object.hasOwn(set, "type") && isPlain(typeField) ? own(typeField, "default") : undefined;
    for (const type of [own(set, "type"), own(before, "type"), byDefault])
      if (typeof type === "string" && passwordTypes.has(type.trim().toLowerCase())) return never("a password property");
  }
  return undefined;
}

/** An application a record may carry that is not the frame's: another one, or global. */
const isOther = (application: unknown, frame: string): boolean =>
  typeof application === "string" && (application === "global" || SYS_ID.test(application)) && application !== frame;

/** Whether the record is the frame application's own: undefined when it is, else the stricter verdict. */
function foreign(row: KindTableRow | undefined, { op, values }: Operation, { frame, fields, live, raw }: Facts): KindVerdict | undefined {
  const scope = values.get("sys_scope");
  if (values.has("sys_scope") && (typeof scope !== "string" || !(scope === "global" || SYS_ID.test(scope)))) return unknown("sys_scope names no application");
  // Any other platform field moves the record or forges its history; the fields of the record it belongs to are judged below.
  const judged = ["sys_scope", ...(row?.owners ?? [])];
  if ([...values.keys()].some((name) => name.startsWith("sys_") && !judged.includes(name))) return unknown("a platform field");
  if (frame === null) return undefined;
  const elsewhere = verdict("baseline", "another application's record");
  const owned = (application: unknown): KindVerdict | undefined =>
    application === frame.application ? undefined : isOther(application, frame.application) ? elsewhere : unknown("the record's application is not known");
  const record = owned(own(raw, "application")) ?? (values.has("sys_scope") ? owned(scope) : undefined);
  if (record !== undefined || row === undefined) return record;

  // The record it belongs to, and the one it is taken from: a step changes the test that runs it.
  const [owners, ownersBefore] = [own(raw, "owners"), live?.owners as unknown];
  for (const name of row.owners ?? []) {
    const field = fields.get(name);
    if (field === undefined) return unknown("the types lack the field of the record it belongs to");
    const set = values.has(name);
    const owner = isPlain(owners) ? own(owners, name) : undefined;
    if ((set || op === "insert") && isEmpty(set ? values.get(name) : field.default) !== (owner === null))
      return unknown("the record it belongs to is not the one it names");
    const before = op === "update" && set ? (isPlain(ownersBefore) ? own(ownersBefore, name) : undefined) : null;
    for (const application of [owner, before]) {
      const stricter = application === null ? undefined : owned(application);
      if (stricter !== undefined) return stricter;
    }
  }
  if (row.about === undefined) return undefined;

  /** A table without a customer's prefix, or one that a row or the never list names, is not the application's own, whatever the facts say. */
  const ownTable = (about: unknown): KindVerdict | undefined => {
    const table = isPlain(about) ? own(about, "table") : undefined;
    if (!isPlain(about) || typeof table !== "string" || !NAME.test(table)) return unknown("the table the record is about is not known");
    return !isCustomerTable(table) || isNeverTable(table) || rowOf(table) !== undefined ? elsewhere : owned(own(about, "application"));
  };
  const about = own(raw, "about");
  const set = values.has(row.about);
  if (isPlain(about) && (set ? values.get(row.about) !== own(about, "table") : op === "insert"))
    return unknown("the table the record is about is not the one it names");
  return ownTable(about) ?? (op === "update" && set ? ownTable(live?.about) : undefined);
}

/** The kind of a table no row names: `data` for an own table of the application that is no metadata, by its live facts. */
function unlisted(table: string, facts: Facts): KindVerdict {
  const parents = parentsOf(facts.raw);
  if (parents === null) return unknown("unlisted");
  if (parents.includes("sys_metadata")) return unknown("an application file no row names");
  for (const parent of parents) {
    const row = rowOf(parent);
    // A row of a table that extends `task` is still the application's own data; any other listed parent is not.
    if (row !== undefined && row.kind !== "baseline") return settled(row) ?? unknown("it extends a table of another kind");
  }
  const stated = own(facts.raw, "table") as Plain;
  const application = own(stated, "application");
  if (facts.frame !== null && application !== facts.frame.application)
    return isOther(application, facts.frame.application) ? verdict("baseline", "another application's table") : unknown("the table's application is not known");
  // A table of the customer's own has the customer's prefix; without it the facts are not believed.
  return isCustomerTable(table) ? verdict("data") : unknown("no table of a customer's application");
}

/** `code` when the complete record holds code, `unknown` when the facts do not show that it holds none. */
function scripted(row: KindTableRow | undefined, { op, values }: Operation, { frame, fields, live }: Facts): KindVerdict | undefined {
  const scriptFields = new Set(row?.scriptFields);
  const flags = [...(row?.runFlags ?? []), ...(row?.inactive === undefined ? [] : [row.inactive])];
  // A read that lacks a field the table is known to have is no complete read.
  if (![...scriptFields, ...flags].every((name) => fields.has(name))) return unknown("the types lack a script field or a run flag");
  if (![...values.keys()].every((name) => fields.has(name))) return unknown("a field without a type");
  for (const [name, { type }] of fields)
    if (SCRIPT_TYPES.has(type)) scriptFields.add(name);
    else if (!PLAIN_TYPES.has(type) && !passwordTypes.has(type)) return unknown("a field type no row lists");

  if (op !== "insert") {
    if (live === undefined && (frame !== null || scriptFields.size > 0 || flags.length > 0)) return unknown("the target's live states are missing");
    if (live !== undefined) {
      const left = (names: Iterable<string>): string[] => [...names].filter((name) => !values.has(name));
      if (!left(scriptFields).every((name) => Object.hasOwn(live.atDefault, name)) || !left(flags).every((name) => Object.hasOwn(live.on, name)))
        return unknown("a live state is missing");
    }
  }

  const code = (reason: string): KindVerdict => verdict("code", reason);
  for (const [name, field] of fields) {
    const byDefault = field.default ?? "";
    const set = values.has(name);
    const value = values.get(name);
    if (scriptFields.has(name)) {
      const kept = set ? (value === null ? "" : value) === byDefault : op === "insert" || live?.atDefault[name] === true;
      if (!kept) return code("a script field is not at its default");
      if (holdsJavascript(byDefault)) return code("a default holds javascript:");
    } else if (set ? holdsJavascript(value) : op === "insert" && holdsJavascript(byDefault)) return code("a value holds javascript:");
  }
  if (live?.javascript === true) return code("a value holds javascript:");
  if ((row?.runFlags ?? []).some((name) => isOn(name, op, values, fields, live))) return code("a run flag is on");
  return undefined;
}

function isOn(name: string, op: Operation["op"], values: ReadonlyMap<string, unknown>, fields: Facts["fields"], live: KindLive | undefined): boolean {
  if (values.has(name)) return !isOff(values.get(name));
  if (op !== "insert") return live?.on[name] !== false;
  const byDefault = fields.get(name)?.default ?? null;
  return !(isEmpty(byDefault) || isOff(byDefault));
}

/**
 * Whether a property's name, without its prefix, holds a security word. A word of five letters or more counts across separators
 * too (`log_in`), at the price of a stricter kind for a name that only looks like it. A short segment word counts as a whole part
 * of the name alone, with a plural or a number at most, as it is found inside ordinary words.
 */
function isSecurityName(name: string): boolean {
  const { securityWords, securitySegments } = DATA.property;
  const joined = name.replace(/[._-]/g, "");
  if (securityWords.some((word) => name.includes(word) || (word.length >= 5 && joined.includes(word)))) return true;
  return name.split(/[._-]/).some((part) => {
    const word = part.replace(/[0-9]+$/, "");
    return securitySegments.includes(word) || securitySegments.includes(word.replace(/s$/, ""));
  });
}

/** A property's own rule: under the application's prefix, of a plain type, with the listed fields only, and no security setting. */
function propertyVerdict({ op, values }: Operation, { frame, fields, live }: Facts): KindVerdict | undefined {
  const { types, fields: settable, securityFields } = DATA.property;
  const before = live?.property;
  if (op !== "insert" && (!isPlain(before) || typeof before.name !== "string" || typeof before.type !== "string" || typeof before.restricted !== "boolean"))
    return unknown("the live property is missing");
  if (![...values.keys()].every((name) => settable.includes(name))) return unknown("a property field no row lists");
  // An insert takes the defaults of these; a read without them is no complete read.
  if (!securityFields.every((name) => fields.has(name))) return unknown("the types lack a restriction field");
  const names = [...(values.has("name") ? [values.get("name")] : []), ...(before === undefined ? [] : [before.name])];
  if (names.length === 0) return unknown("a property without a name");
  for (const name of names) {
    if (typeof name !== "string" || !PROPERTY_NAME.test(name)) return unknown("a property name of another shape");
    const prefix = frame === null ? /^[xu]_[a-z0-9_]*\./.exec(name)?.[0] : name.startsWith(`${frame.scope}.`) ? `${frame.scope}.` : undefined;
    if (prefix === undefined) return verdict("baseline", "a property outside the application's prefix");
    if (isSecurityName(name.slice(prefix.length))) return verdict("security-config", "a security property");
  }
  const left = (name: string): unknown => (values.has(name) ? values.get(name) : op === "insert" ? (fields.get(name)?.default ?? null) : null);
  if (before?.restricted === true || securityFields.some((name) => !isEmpty(left(name)) && !isOff(left(name))))
    return verdict("security-config", "a private or restricted property");
  // The live type too: a change of type does not take a property of another type in.
  const held = [...(op === "insert" || values.has("type") ? [left("type")] : []), ...(before === undefined ? [] : [before.type])];
  return held.every((type) => typeof type === "string" && types.includes(type)) ? undefined : unknown("a property type no row lists");
}

function classify(row: KindTableRow | undefined, operation: Operation, facts: Facts): KindVerdict {
  const base = row === undefined ? unlisted(operation.table, facts) : row.kind === "unknown" ? unknown(row.reason ?? "unlisted") : verdict(row.kind);
  if (base.kind === "unknown" || (base.stage === "off" && row !== ADD_FIELD)) return base;
  const stricter = foreign(row, operation, facts) ?? (operation.table === PROPERTY_TABLE ? propertyVerdict(operation, facts) : undefined);
  const inCode = stricter ?? scripted(row, operation, facts);
  if (inCode !== undefined) return inCode;
  if (row?.inactive !== undefined && isOn(row.inactive, operation.op, operation.values, facts.fields, facts.live)) return verdict("executors", "left active");
  return base;
}

/** An additive column on the application's own table; whatever falls short of that is `schema`. */
function dictionaryVerdict(operation: Operation, facts: Facts): KindVerdict {
  const { op, values } = operation;
  const { fields, types } = DATA.addField;
  const [element, type, reference] = [values.get("element"), values.get("internal_type"), values.get("reference")];
  const additive =
    op === "insert" &&
    facts.frame !== null &&
    [...values.keys()].every((name) => fields.includes(name)) &&
    typeof element === "string" &&
    NAME.test(element) &&
    !element.startsWith("sys_") &&
    typeof type === "string" &&
    types.includes(type) &&
    (reference === undefined || (typeof reference === "string" && NAME.test(reference)));
  if (!additive) return verdict("schema");
  const kind = classify(ADD_FIELD, operation, facts);
  return kind.kind === "schema:add-field" || kind.kind === "baseline" ? kind : verdict("schema", kind.reason);
}

export const kindOf: KindsApi["kindOf"] = (op, facts) => {
  const asked: unknown = op;
  const operation = isPlain(asked) ? asked : undefined;
  const table = operation === undefined ? asked : own(operation, "table");
  if (typeof table !== "string") return unknown("no table");
  const listed = neverVerdict([table, ...(parentsOf(facts) ?? [])], operation, facts);
  if (listed !== undefined) return listed;
  if (!NAME.test(table)) return unknown("no table name");
  const row = rowOf(table);
  if (operation === undefined) return row === undefined ? unknown("unlisted") : (settled(row) ?? unknown("facts-missing"));

  const parts = operationOf(operation, table);
  const known = factsOf(facts);
  if (row !== undefined) {
    if (table === DICTIONARY_TABLE && typeof parts !== "string" && typeof known !== "string") return dictionaryVerdict(parts, known);
    const fixed = settled(row);
    if (fixed !== undefined) return fixed;
  }
  if (typeof parts === "string") return unknown(parts);
  if (typeof known === "string") return unknown(known);
  return classify(row, parts, known);
};

export const kindsOf: KindsApi["kindsOf"] = (changeSet, factsFor) => {
  const ops: unknown = isPlain(changeSet) ? own(changeSet, "ops") : undefined;
  if (!Array.isArray(ops) || ops.length === 0) return [{ kind: "unknown", table: "" }];
  const out = new Map<string, KindUse>();
  // Array.from visits the holes of a sparse list too.
  Array.from(ops as ChangeOp[]).forEach((op, index) => {
    const table: unknown = isPlain(op) ? own(op, "table") : undefined;
    // An operation is read as one: a bare string in the list is no table.
    const { kind } = isPlain(op) ? kindOf(op, factsFor?.(op, index)) : unknown("no operation");
    const use: KindUse = { kind, table: typeof table === "string" ? table : "" };
    out.set(JSON.stringify([use.kind, use.table]), use);
  });
  return [...out.values()];
};
