// Knowledge-backed rules (reviews/07 §4.6, §5.3; SAN-17, KNW-19, R-16; B-315): the script's
// tables, fields, dot-walks and compared values checked against the knowledge build of the
// instance it runs on. These findings are the schema preflight: there is no other checker.
//
// The rule checks names only when the CLI hands it a knowledge build of the selected instance;
// without one it reports only fields written as their labels (below). Lookups
// go through the knowledge access layer (src/knowledge/schema.ts), which reads one table's slice
// of fields.tsv at a time. Every finding but an impossible table name (below) is a warning; the
// policy turns the unknown table/field findings into blocks in write mode (--write, or a write or
// tier-X operation the analyzer found; FIX-155), and lowers all but the `certain` ones to info
// when the knowledge is stale, except on a protected instance (policy/prerun.ts). The names of the KB-UNKNOWN-TABLE, KB-UNKNOWN-FIELD and KB-FIELD-ON-CHILD
// findings (`schemaRef`) may be newer than the build, so the wrapper checks them on the instance
// before the script's first line (B-613, B-253); a name that no table a record may be on has is
// checked on every one of them. A table name no instance can have (other characters than
// letters, digits and _) cannot be checked, so its finding blocks and is `certain`. A field
// name in a filter or write-target position with a character outside [a-z0-9_.], as a label
// has (`Assignment group`, `Priority`), is no field name either: with or without knowledge its
// KB-UNKNOWN-FIELD is `certain`, a warning that write mode refuses and nothing lowers (FIX-008).
// So is such a name in a read position, and a field term of an encoded query written so, whose
// finding is KB-ENCODED-QUERY. Such a name is reported on any record or query, also one whose
// table is not a literal or that may also hold a value the analyzer cannot tell, for every literal
// its argument may hold, and in a query built at run time up to the first value the analyzer
// cannot read. Such a name, and a member read with capitals, is asserted before the script's
// first line in write mode only (--write, or a write or tier-X operation the analyzer found;
// verdict.ts), so a read with one warns and runs (FIX-034).
// `A4S.count(table, query)` is checked as `new GlideAggregate(table)` with
// `addEncodedQuery(query)`, and both helpers so in every form the value model reads (taken,
// destructured, in a sequence, bound, after `new`: helper-runs.ts, FIX-142). The helper's record
// that may also be a value the analyzer cannot tell, "a record or anything", is checked as a record of
// its literal tables, and no check of it vouches for a table or a field (FIX-142). The table of a
// GlideMultipleUpdate or a GlideMultipleDelete, or of `GlideQuery.parse`, is
// checked as a GlideRecord's is, the conditions of the first two and an update's values as its
// filters and write targets, the query of the last as `addEncodedQuery`'s, and the keys of an
// object GlideQuery writes and the fields `applyEncodedQuery` sets as write targets
// (FIX-155). A field name with capitals is looked up in lower case: `Active` is reported against
// `active` (FIX-010).
//
// A literal a write sets a plain field to (`setValue`, an assignment, the element's `setValue`, a
// GlideMultipleUpdate's value, the objects GlideQuery writes) is judged by checkWriteValue (B-029):
// a choice's label (KB-CHOICE-VALUE) or text that is no sys_id in a reference (KB-REFERENCE-LITERAL)
// that the knowledge proves wrong is marked `writtenValue`, which the policy refuses in write mode
// while the knowledge is current; a doubtful one, or a value that is neither a value nor a label, warns.
//
// A negated condition (`!=`, `NOT IN`, `NOT LIKE`, `DOES NOT CONTAIN`, and their encoded forms)
// whose value the knowledge proves the field cannot hold (a value that is no sys_id, or cannot be
// part of one, against a reference, a record's own sys_id or a document_id; a choice's label, or
// text a whole-number field cannot hold, against a choice field) excludes nothing by that value.
// On a query the script writes in bulk its finding is `certain` and says what the write reaches: a
// warning that --write refuses and nothing lowers, as FIX-008's (FIX-095). A value the knowledge
// does not prove void (a child table's or an inactive choice, another letter case or spelling of a
// stored value, a match through `%` or `_`, a name some keys use, `global`) keeps a warning that
// says when it excludes no row; on a bulk write it is refused too, as nothing proves that it
// narrows the write (FIX-120). A write reaches the query when it is `deleteMultiple()` or
// `updateMultiple()` on the query's record (or a GlideMultipleUpdate or GlideMultipleDelete, which
// is its own query), a per-row `update()`, `updateWithReferences()`, `deleteRecord()`,
// `mustUpdate()` (A4S's, or a value's the analyzer cannot type) or GlideQuery
// `update()`/`insertOrUpdate()` on that record that may run more than once, or any of these in a
// loop or callback that steps through its rows (any loop around a `next()`, or around a call of a
// function that runs one; a function its GlideQuery stream calls per row), also through the
// script's own functions; or a write of other rows, when the values that select them come, or may
// come, from the query's rows (FIX-120). Where the analyzer cannot tell (a record it cannot follow,
// a write method called by a name it cannot read or taken without a call, a step it cannot place),
// the write counts; a member taken under a key it cannot read counts only in a script with a write
// it cannot rule out. A list given as an array is read as a list in a string is. `NOT LIKE` and
// `DOES NOT CONTAIN`, a record's own sys_id, a document_id and a glide_list are reported on such a
// query only. There every form that adds a condition is read (conditions.ts), and a negated
// condition the analyzer cannot read (its field, operator or value, or its record's table), or an
// encoded query it cannot read as a whole, is a KB-UNREAD-CONDITION, certain in the same way. So
// is a condition there that negates nothing whose field the KB rules cannot read (a name the
// analyzer cannot read, or a field of a record whose table it cannot tell), as the platform
// ignores a condition on a field the table does not have; a label, or a name the knowledge lacks,
// in a form the checks above do not read (an alternative, a record handed to a function, `.call`)
// is reported there as where they read it (FIX-155).
//
// FIX-253 closes what these checks took as read. An unknown operand joined to an encoded query may
// hold a `^` and a whole condition after it, so the condition it stands in is unread, unless it is
// known to hold no such text (a number, a sys_id, a date). A test on the query's rows that decides
// which values select a write's rows, or whether that write runs, ties the write to the query as a
// value read from them does. `NSAMEAS` and `NOTON` negate, and a negated condition on a table whose
// fields the knowledge does not hold is unread. A bulk write whose only narrowing conditions are
// negated ones of readable text against a field without a closed form is WRITE-UNFILTERED-BULK.
//
// FIX-198 judges the forms FIX-155 left as their direct ones. A null condition, and `query(…)` on a
// value that may be a record (one handed to a function), are conditions as `addQuery`'s; another
// object's `query(…)` is none. A GlideMultiple class counts by its name also without `new`, as a tag
// and read from any object (multiple-class.ts). The keys of an object GlideQuery writes are read in a
// variable nothing changes, a choice, a spread and an `Object.assign` too. On a write of one row a
// condition whose field's name they cannot read is refused, a name being read through the calls of
// its function first; where only its record's table is unknown it keeps its verdict there. Of a name
// or a query that may be one of several, each that reaches its use is checked, and none where
// `isValidField(f)` vouched for the variable. Without knowledge the labels of a written query's
// conditions are reported in every form the condition reader reads.
//
// Precision first: a receiver the analyzer cannot type, a table name that is not a literal, a
// view or remote table, a table without field rows, a `ref_` downcast, a pseudo-field and a hop
// through a non-reference field (CORR-DOTWALK-UNKNOWN) are not reported, but for a condition of a
// query the script writes (above). A table the script
// checks with isValid() or gs.tableExists() is not reported as unknown on a run in read mode
// only: in write mode (`write`: --write, or a W or X finding, B-255) or in a script with a write
// the analyzer cannot rule out, named or not, that check exempts no table the knowledge lacks,
// whose fields nothing checks (FIX-123). The fields of a known table are checked whatever the
// script checks. A successful isValidField() guards only uses on its table and path (FIX-010, FIX-044).

import type {
  AnyNode,
  CallExpression,
  Identifier,
  MemberExpression,
  NewExpression,
  ObjectPattern,
  TaggedTemplateExpression,
} from "../../../vendor/acorn/acorn.mjs";
import type { ChoiceDef, FieldDef, Schema } from "../../knowledge/schema.js";
import { effectsAt } from "../api.js";
import { calledMember, isFunction, parentMap, staticPropertyName, treeNodes, valueFlow, type CallNode } from "../ast.js";
import { parseEncodedQuery, type FieldRole, type QueryTerm } from "../encoded-query.js";
import { isHelper } from "../helper-alias.js";
import { TABLE_HELPER } from "../helper-runs.js";
import { scriptWrites } from "../invocations.js";
import type { PolicyFinding, RuleDef } from "../policy/prerun.js";
import type { Binding } from "../scope.js";
import { suggest } from "../suggest.js";
import type { Confidence } from "../types.js";
import { aliasedGlobalName, globalName, isMany, isUntyped, MAX_UNION, mayBeOther, type ValueSet } from "../values.js";
import type { FinishContext, WalkContext, WalkRule } from "../walk.js";
import { conditions, BEFORE, mayHoldCondition, SESSION_USER_ID, type ConditionUse, type RecordKeys } from "./conditions.js";
import { multipleMade, multipleName, multipleRecord } from "./multiple-class.js";
import { composeRules, stringFragments, UNKNOWN_OPERAND } from "./records.js";
import { runs, type Runs } from "./runs.js";
import { recordBindingKey } from "./write.js";

/** What the rule asks of a knowledge build; the access layer's Schema provides it. */
export type KnowledgeSchema = Pick<
  Schema,
  "hasTable" | "table" | "tableNames" | "ancestors" | "descendants" | "fields" | "field" | "definedBelow" | "choices" | "describe"
>;

/** The knowledge build of the selected instance (B-302), as the CLI hands it to the analyzer. */
export interface AnalyzerKnowledge {
  schema: KnowledgeSchema;
  /** The build id, reported as `analysis.knowledge.build`. */
  build: string;
  /** Why the knowledge is stale (the B-312 detail); absent while it is current. */
  stale?: string;
  /** The build's fields.tsv is gone or cannot be read though its meta counts rows: no table can be told free of a script field (FIX-255). */
  fieldsUnread?: true;
  /** The build has no database views because their read failed: a table that it lacks may be one (FIX-323). */
  viewsUnread?: true;
}

/** The rules this module reports, for the policy's rule catalogue. */
export const KB_RULES: readonly RuleDef[] = [
  { id: "KB-UNKNOWN-TABLE", tier: "R", suppressible: true },
  { id: "KB-UNKNOWN-FIELD", tier: "R", suppressible: true },
  { id: "KB-FIELD-ON-CHILD", tier: "R", suppressible: true },
  { id: "KB-CHOICE-VALUE", tier: "R", suppressible: true },
  { id: "KB-REFERENCE-LITERAL", tier: "R", suppressible: true },
  { id: "KB-ENCODED-QUERY", tier: "R", suppressible: true },
  { id: "KB-UNREAD-CONDITION", tier: "R", suppressible: true },
  { id: "KB-STALE", tier: "R", suppressible: false },
];

type Role = "filter" | "read" | "write" | "order" | "group";

interface Use {
  node: AnyNode;
  /** How the script names it, for the message: `addQuery('u_x')`, `gr.u_x`. */
  how: string;
}

interface TableUse extends Use {
  table: string;
}

interface FieldUse extends Use {
  /** The tables the receiver may be on (a union of literals). */
  tables: string[];
  path: string;
  role: Role;
  /** The comparison operator, upper case, and the literal values compared. */
  op?: string;
  values?: string[];
  /** The record binding, for WRITE-UNVERIFIED-FILTER (filters only). */
  binding?: number | string;
  /** The record the condition filters, for the writes that reach its query (filters only, FIX-095). */
  record?: AnyNode;
  /** The query of `A4S.count`, on the wrapper's own record, which no write of the script reaches. */
  own?: true;
  /** A member with capitals: reported only where its lower-case name is a field, since a method reference (`gr.getValue`) reads the same way. */
  caseOnly?: boolean;
  /** A field term of an encoded query written as a label: reported as KB-ENCODED-QUERY (FIX-034). */
  encoded?: true;
  /** The literals a write may set the field to (B-029): `setValue`'s value, an assignment's, a GlideQuery object's. */
  written?: string[];
  /** An element's `setValue` the field's own use already checks (B-029): only its value is judged. */
  valueOnly?: true;
}

const FIELD_PATH = /^[a-z0-9_]+(?:\.[a-z0-9_]+)*$/;

/** Full-text search conditions (`addQuery('123TEXTQUERY321', 'term')`): no field to check. */
const TEXT_QUERY_FIELDS: ReadonlySet<string> = new Set(["123TEXTQUERY321", "IR_AND_OR_QUERY", "IR_OR_QUERY"]);

/** System fields every table has, whether or not the dictionary rows were extracted. */
const SYSTEM_FIELDS: ReadonlySet<string> = new Set([
  "sys_id",
  "sys_created_on",
  "sys_created_by",
  "sys_updated_on",
  "sys_updated_by",
  "sys_mod_count",
  "sys_class_name",
  "sys_domain",
  "sys_domain_path",
  "sys_tags",
]);

/** Names that are not dictionary fields but are valid on a record: catalog variables, metadata. */
const PSEUDO_FIELDS: ReadonlySet<string> = new Set(["variables", "sys_meta", "variable_pool"]);

/** The first segment of a field path, before any pseudo-field, that no field name can be: one with a character outside [a-z0-9_]. */
function labelAt(path: string): number | undefined {
  const segments = path.split(".");
  for (let at = 0; at < segments.length; at++) {
    const segment = segments[at] ?? "";
    if (PSEUDO_FIELDS.has(segment)) return undefined;
    if (/[^a-z0-9_]/.test(segment)) return at;
  }
  return undefined;
}

/** The position of an encoded query's field. */
const roleOf = (role: FieldRole): Role => (role === "orderBy" ? "order" : role === "groupBy" ? "group" : "filter");

/**
 * A member that is a label: written, one no field name can be (FIX-008); read, one that no method's
 * name can be either, as with a space (`gr['Assignment group']`), since a method reference with
 * capitals (`gr.getValue`) reads the same way (FIX-010, FIX-034).
 */
const memberLabel = (path: string, role: Role): boolean => labelAt(path) !== undefined && (role === "write" || /[^A-Za-z0-9_$.]/.test(path));

/** Lower-case GlideRecord members that a dotted access may name without calling them. */
const RECORD_MEMBERS: ReadonlySet<string> = new Set([
  "next",
  "query",
  "get",
  "insert",
  "update",
  "initialize",
  "operation",
  "prototype",
  "constructor",
  "length",
]);

/** GlideRecord methods whose first argument is a field, and what they do with it. */
const RECORD_FIELD_METHODS: Readonly<Record<string, Role>> = {
  addNullQuery: "filter",
  addNotNullQuery: "filter",
  orderBy: "order",
  orderByDesc: "order",
  groupBy: "group",
  getValue: "read",
  getDisplayValue: "read",
  getElement: "read",
  setValue: "write",
  setDisplayValue: "write",
};

/** GlideAggregate methods whose second argument is a field. */
const AGGREGATE_FIELD_METHODS: Readonly<Record<string, Role>> = {
  addAggregate: "group",
  getAggregate: "read",
  orderByAggregate: "order",
};

/** GlideQuery methods whose first argument is a field. */
const QUERY_FIELD_METHODS: Readonly<Record<string, Role>> = {
  whereNull: "filter",
  whereNotNull: "filter",
  orWhereNull: "filter",
  orWhereNotNull: "filter",
  orderBy: "order",
  orderByDesc: "order",
  groupBy: "group",
  avg: "read",
  sum: "read",
  min: "read",
  max: "read",
};

/** GlideQuery methods whose first argument is an object of the values they write, by field (FIX-155). */
const QUERY_WRITE_METHODS: ReadonlySet<string> = new Set(["insert", "insertOrUpdate", "update", "updateMultiple"]);

/** The methods of a GlideMultiple class whose first argument is a field or an encoded query: the conditions, and an update's values (FIX-155). */
const MULTIPLE_FIELD_METHODS: ReadonlySet<string> = new Set(["addQuery", "addEncodedQuery", "addNullQuery", "addNotNullQuery", "setValue"]);

const EQUALITY = new Set(["=", "!=", "IN", "NOT IN"]);
const LIST_OPERATORS = new Set(["IN", "NOT IN"]);
/** Operators whose condition keeps the rows that do not hold the value. */
const NEGATED = new Set(["!=", "NOT IN", "NOTON"]);
/** Negated text matches (FIX-095): the condition keeps the rows whose value does not contain the text. */
const NEGATED_LIKE = new Set(["NOT LIKE", "NOTLIKE", "DOES NOT CONTAIN"]);
/** An operator that keeps the rows its value does not match, also one the value checks do not read (`<>`, `NOT STARTSWITH`) (FIX-120). */
const NEGATING = /^(?:!|<>|NOT|NSAMEAS|DOES NOT|IS NOT(?! ?EMPTY))/;
const SYS_ID = /^[0-9a-f]{32}$/;
/** The types of the system fields a table's knowledge may not list. */
const SYSTEM_TYPES: ReadonlyMap<string, string> = new Map([
  ["sys_id", "guid"],
  ["sys_created_on", "glide_date_time"],
  ["sys_created_by", "string"],
  ["sys_updated_on", "glide_date_time"],
  ["sys_updated_by", "string"],
  ["sys_mod_count", "integer"],
  ["sys_class_name", "sys_class_name"],
  ["sys_domain_path", "string"],
]);
/** The form of a value by field type, and of a part of one for a text match: any other text excludes no row (FIX-120). */
const NUMBER_FORM = { whole: /^[-+]?(?:\d+\.?\d*|\.\d+)$/, part: /^[-\d.]+$/ };
const DATE_FORM = { whole: /^\d{4}-\d\d-\d\d(?: \d\d:\d\d(?::\d\d)?)?$/, part: /^[-\d: ]+$/ };
/** False for a day or an hour that no calendar has (`2024-13-99`). */
const isDate = (value: string): boolean => {
  const given = value.includes(" ") ? `${value.replace(" ", "T")}${value.length === 16 ? ":00" : ""}` : `${value}T00:00:00`;
  const at = Date.parse(`${given}Z`);
  return !Number.isNaN(at) && new Date(at).toISOString().slice(0, 19) === given;
};
const VALUE_FORMS: ReadonlyMap<string, { whole: RegExp; part: RegExp }> = new Map([
  ["guid", { whole: /^[0-9a-f]{32}$/, part: /^[0-9a-f]{1,32}$/i }],
  ["boolean", { whole: /^(?:true|false|0|1)$/, part: /^(?:true|false|0|1)$/ }],
  ...["integer", "longint", "decimal", "float", "percent_complete", "auto_increment", "order_index"].map((type) => [type, NUMBER_FORM] as const),
  ...["glide_date_time", "glide_date", "due_date", "date", "datetime"].map((type) => [type, DATE_FORM] as const),
]);
/** The one `javascript:` value known to give a sys_id (B-018's allow-list: the session user's). */
const SESSION_USER_SCRIPT = /^\s*javascript:\s*gs\.getUserID\(\)\s*$/i;
/** A choice value shorter than this, the script's or a stored one, is a code within two edits of every other short code: no guess by spelling is made for it or offers it (FIX-012). */
const CHOICE_SPELLING = 3;

/** A compared value that the value checks leave alone: empty, NULL or computed at run time. */
const unchecked = (value: string): boolean => value === "" || value === "NULL" || /^javascript:/i.test(value);

/**
 * True when a text match may find `value` inside a hex sys_id: hex digits only, in any letter case,
 * at most 32 (FIX-095). `%` and `_` count as themselves, as in `contains`.
 */
const partOfSysId = (value: string): boolean => value.length <= 32 && /^[0-9a-f]*$/i.test(value);

/**
 * True when a text match finds `value` inside `stored`, in any letter case (FIX-095). `%` and `_`
 * count as themselves; `wildContains` reads them as wildcards.
 */
const contains = (stored: string, value: string): boolean => stored.toLowerCase().includes(value.toLowerCase());

/**
 * Whether the platform reads `%` and `_` in a text match's value as wildcards is not known (not in
 * the platform-facts register): a value that may match through them only is a doubt, never a
 * certain miss (FIX-095 review round 1).
 */
const WILDCARD = /[%_]/;
/**
 * True when `value`, its `%` and `_` read as wildcards, matches inside `stored`, in any letter case.
 * A table of prefixes, linear in each length: no backtracking on a value with many `%`.
 */
function wildContains(stored: string, value: string): boolean {
  const pattern = `%${value.toLowerCase()}%`.replace(/%+/g, "%");
  const text = stored.toLowerCase();
  if (pattern.replace(/%/g, "").length > text.length) return false;
  // matched[j]: the pattern so far matches the first j characters of the text.
  let matched: boolean[] = [true, ...Array<boolean>(text.length).fill(false)];
  for (const c of pattern) {
    const next = Array<boolean>(text.length + 1).fill(false);
    let any = false;
    for (let j = 0; j <= text.length; j++) {
      if (c === "%") {
        any = any || matched[j]!;
        next[j] = any;
      } else next[j] = j > 0 && matched[j - 1]! && (c === "_" || c === text[j - 1]);
    }
    matched = next;
  }
  return matched[text.length]!;
}
/** True when `value`, its `%` and `_` read as wildcards, matches inside some hex sys_id. */
const wildPartOfSysId = (value: string): boolean => /^[0-9a-f%_]*$/i.test(value) && value.replace(/%/g, "").length <= 32;

/**
 * What a value that no row holds does to its condition (FIX-012): `=` and `IN` match no record by
 * it, `!=` and `NOT IN` exclude none by it. `whole`: no value of the condition can match, so it
 * speaks for the whole condition; otherwise only that value is void.
 */
function voidConsequence(negated: boolean, whole: boolean, path: string): string {
  if (negated) return whole ? `the condition excludes nothing: it matches every row whose ${path} has a value` : "it excludes no row";
  return whole ? "the condition matches no record" : "no record matches it";
}

/** Tables that references point at by name, not sys_id (the knowledge has no reference_key). */
const KEYED_BY_NAME: ReadonlySet<string> = new Set(["sys_glide_object"]);

/**
 * Tables some references point at by name: sys_dictionary.reference holds a table's name, and the
 * knowledge has no reference_key to tell which field does (FIX-095 review round 1). A table's name
 * compared with such a reference may be its key, so it is no certain miss.
 */
const MAYBE_KEYED_BY_NAME: ReadonlySet<string> = new Set(["sys_db_object"]);

/** The references to a MAYBE_KEYED_BY_NAME table known to hold a name, as `table.field` of the defining table (FIX-029). */
const NAME_KEYED_FIELDS: ReadonlySet<string> = new Set(["sys_dictionary.reference"]);

/**
 * Sys_ids that are no hex GUID, with the tables whose records may have them: the global scope's is
 * `global` (FIX-012's review). Such a value may be a sys_id there, so it is no certain miss.
 */
const NAMED_SYS_IDS: ReadonlyArray<{ readonly id: string; readonly tables: readonly string[]; readonly whose: string }> = [
  { id: "global", tables: ["sys_package", "sys_scope"], whose: "the global scope's" },
  // A domain-separated instance's global domain (B-029 review round 1).
  { id: "global", tables: ["domain", "sys_domain"], whose: "the global domain's" },
];

/** Field types whose column holds a whole number: no other text is stored in them. */
const WHOLE_NUMBER_TYPES: ReadonlySet<string> = new Set(["integer", "longint"]);
/** Text that some reading takes as a number (`7`, `+7`, `7.0`, `7e0`): compared with a whole number, it may equal one. */
const NUMBER_TEXT = /^\s*[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?\s*$/i;

/**
 * Child tables whose choice lists are read for a value compared on their parent (a query on a
 * parent also reads its children's rows); past it the knowledge proves no miss, so the finding of
 * a bulk write's negated condition stays a warning (FIX-095 review round 1).
 */
export const MAX_CHOICE_TABLES = 2048;

// ---------------------------------------------------------------------------------------
// B-029: a literal written as a field's stored value

/**
 * What a literal written into a field as its stored value is, by the knowledge (B-029):
 * - `label`: a label of the field's choices, written instead of `stored`, the value(s) it is the label of;
 * - `display`: text that is no sys_id, written into a reference to `target`;
 * - `unknown`: neither a stored value nor a label of the field's choices (`choices`, the table's list).
 * `sure` (label and display): the knowledge proves the miss. A label is sure when it equals a label
 * exactly and is no stored value of the table's list or of a child table's (whose rows the record
 * may be), in any letter case or, in a whole-number field, as a number; text in a reference is
 * sure unless the reference may hold names or a named sys_id (`global`), or it is a sys_id in
 * capitals. `doubt` says why one is not sure. Undefined when the value may be stored as it is, the
 * field has no choices and is no reference, or the knowledge does not know the field.
 * The one place this check lives (OD-42): the change set's values reuse it.
 */
export type WriteValueCheck =
  | { kind: "label"; sure: boolean; stored: string[]; doubt?: string }
  | { kind: "display"; sure: boolean; target: string; doubt?: string }
  | { kind: "unknown"; choices: ChoiceDef[] };

export function checkWriteValue(table: string, field: string, value: string, schema: KnowledgeSchema): WriteValueCheck | undefined {
  if (unchecked(value)) return undefined;
  const def = schema.field(table, field);
  if (!def) return undefined;
  if (def.type.toLowerCase() === "reference") return writtenReference(def.reference, value, schema);
  const choices = schema.choices(table, field);
  if (!choices.length || choices.some((c) => c.value === value)) return undefined;
  const lists = childChoiceLists(table, field, choices, schema);
  const all = [choices, ...(lists ?? [])].flat();
  if (all.some((c) => c.value === value)) return undefined;
  const text = value.trim();
  const exact = text === "" ? [] : choices.filter((c) => c.label.trim() === text);
  const labelled = exact.length ? exact : choices.filter((c) => text !== "" && c.label.trim().toLowerCase() === text.toLowerCase());
  if (!labelled.length) return { kind: "unknown", choices };
  const stored = [...new Set(labelled.map((c) => c.value))];
  const numeric = WHOLE_NUMBER_TYPES.has(def.type) && NUMBER_TEXT.test(value);
  const doubt = !exact.length
    ? "it equals a label only in other letter case"
    : !lists
      ? `${table} has more than ${MAX_CHOICE_TABLES} child tables, whose choices were not read`
      : all.some((c) => c.value.toLowerCase() === value.toLowerCase())
        ? "a stored value differs from it only in letter case"
        : numeric && all.some((c) => NUMBER_TEXT.test(c.value) && Number(c.value) === Number(value))
          ? "as a number it is a stored value"
          : undefined;
  return { kind: "label", sure: doubt === undefined, stored, ...(doubt ? { doubt } : {}) };
}

/** The child tables' choice lists of a field, by schema, table and field: read once a script (B-029 review round 1). */
const childLists = new WeakMap<KnowledgeSchema, Map<string, ChoiceDef[][] | undefined>>();

/**
 * The choice lists of `table`'s child tables for `field` that `choices` (the table's own) is not:
 * each list once, by the table it is stored on. Undefined past MAX_CHOICE_TABLES children.
 */
function childChoiceLists(table: string, field: string, choices: readonly ChoiceDef[], schema: KnowledgeSchema): ChoiceDef[][] | undefined {
  let bySchema = childLists.get(schema);
  if (!bySchema) childLists.set(schema, (bySchema = new Map()));
  const key = `${table}\u0000${field}`;
  if (bySchema.has(key)) return bySchema.get(key);
  const below = schema.descendants(table);
  let lists: ChoiceDef[][] | undefined;
  if (below.length <= MAX_CHOICE_TABLES) {
    const owners = new Set(choices.map((c) => c.table));
    lists = [];
    for (const child of below) {
      const list = schema.choices(child, field);
      const owner = list[0]?.table;
      if (owner === undefined || owners.has(owner)) continue;
      owners.add(owner);
      lists.push(list);
    }
  }
  bySchema.set(key, lists);
  return lists;
}

/** A literal written into a reference to `target`: no finding for a sys_id or where the reference holds names. */
function writtenReference(target: string, value: string, schema: KnowledgeSchema): WriteValueCheck | undefined {
  if (SYS_ID.test(value) || KEYED_BY_NAME.has(target)) return undefined;
  const ancestors = schema.ancestors(target);
  const named = NAMED_SYS_IDS.find((n) => n.id === value.toLowerCase() && ancestors.some((t) => n.tables.includes(t)));
  if (named && named.id === value) return undefined;
  if (MAYBE_KEYED_BY_NAME.has(target) && schema.tableNames().some((t) => t === value)) return undefined;
  const doubt = named
    ? `in other letter case it is ${named.whose} sys_id '${named.id}'`
    : /^[0-9a-f]{32}$/i.test(value)
      ? "it is a sys_id in capitals"
      : MAYBE_KEYED_BY_NAME.has(target)
        ? `some references to ${target} hold a table's name`
        : undefined;
  return { kind: "display", sure: doubt === undefined, target, ...(doubt ? { doubt } : {}) };
}

// ---------------------------------------------------------------------------------------
// FIX-095: the writes that reach a query's rows

/** Writes of every row a query selects. */
const BULK_WRITES: ReadonlySet<string> = new Set(["deleteMultiple", "updateMultiple"]);
/** Writes of one row: a loop of them over a query writes its rows (an insert reaches no row of a query). */
const ROW_WRITES: ReadonlySet<string> = new Set(["update", "updateWithReferences", "deleteRecord", "insertOrUpdate"]);
/** Calls that step a record to its next row. */
const STEPS: ReadonlySet<string> = new Set(["next", "_next"]);
/**
 * Methods of a GlideQuery stream that call the function given to them once per row. An Optional's
 * (`ifPresent`, and its `map`, `filter` and `flatMap`) call it once at most, so a write there is a
 * single-row write (FIX-095 review round 1).
 */
const ROW_CALLBACKS: ReadonlySet<string> = new Set(["forEach", "map", "flatMap", "filter", "reduce", "some", "every", "find"]);
/** GlideQuery methods that return an Optional (a stream's `find` too): at most one row. */
const OPTIONAL_RESULTS: ReadonlySet<string> = new Set(["selectOne", "get", "getBy", "insert", "insertOrUpdate", "update", "avg", "max", "min", "sum", "find"]);
/** An Optional's methods that return an Optional. */
const OPTIONAL_KEEPS: ReadonlySet<string> = new Set(["map", "filter"]);
/** Array methods that call their first argument with the `this` given as their second. */
const THIS_CALLBACKS: ReadonlySet<string> = new Set(["forEach", "map", "filter", "some", "every", "find", "findIndex", "flatMap"]);
/** Array methods that give their callback two of the array's elements together (`list.sort(f)`). */
const PAIR_CALLBACKS: ReadonlySet<string> = new Set(["sort", "toSorted", "reduce", "reduceRight"]);
/** Methods whose result is a text or a number: a function that returns it returns no record. */
const TEXT_METHODS: ReadonlySet<string> = new Set([
  "getDisplayValue",
  "getRowCount",
  "getTableName",
  "getUniqueValue",
  "getValue",
  "indexOf",
  "join",
  "replace",
  "stringify",
  "substring",
  "toLowerCase",
  "toString",
  "toUpperCase",
  "trim",
]);
/** The classes whose `new` makes an error and nothing else. */
const BUILT_IN_ERRORS: ReadonlySet<string> = new Set(["Error", "EvalError", "RangeError", "ReferenceError", "SyntaxError", "TypeError", "URIError"]);
/** Constructors that hand what they are given to no function of the script; every other one may (`new Map(list).forEach(f)`). */
const KEEPING_CONSTRUCTORS: ReadonlySet<string> = new Set(["Array", "Date", "Error", "Number", "Object", "RegExp", "Set", "String"]);
/** Object and array literals followed into one another from a call's argument; what a deeper one holds is not counted but taken as several values (fail closed). */
const MAX_HANDED_DEPTH = 3;
/** The methods and tables an object of values in a variable is judged for, at most, so that the cost stays linear in the script (FIX-198). */
const MAX_OBJECT_WRITES = 64;
/** Variables and values followed from one record expression; past it the record is unknown (fail closed). */
export const MAX_RECORD_STEPS = 64;

/** Types without a closed form in {@link VALUE_FORMS} whose values the knowledge judges in another way. */
const KEYED_TYPES: ReadonlySet<string> = new Set(["guid", "reference", "glide_list", "sys_class_name", "table_name"]);
/** Methods that join their condition to another as an alternative. */
const ALTERNATIVES: ReadonlySet<string> = new Set(["addOrCondition", "orWhere", "orWhereNull", "orWhereNotNull"]);
/** The stand-in for the conditions before a step of a query built step by step. */
const isBefore = (term: QueryTerm): boolean => term.field?.name === "sys_id" && term.operator === "ISEMPTY";

/** A write that may reach a query's rows. */
interface WriteSite {
  /** How the finding names it: `deleteMultiple()`, `A4S.mustUpdate()`, `gr[…]()`. */
  what: string;
  /** It may write every row of its record's query: a bulk write, a method the analyzer cannot name or one taken without a call. */
  bulk: boolean;
  /** One the analyzer cannot read: a method it cannot name, or one taken without a call. */
  unread: boolean;
  /**
   * A member of a record taken under a key the analyzer cannot read (`var v = gr[k]`), which may
   * be a write method or a field: it counts only in a script with a write the analyzer cannot rule
   * out, so a read keeps its verdict (FIX-095 review round 2).
   */
  maybe?: boolean;
  /** The record it writes; undefined when the analyzer cannot tell. */
  record: AnyNode | undefined;
  /** Arguments that select the row it writes (`insertOrUpdate`'s values). */
  selects?: readonly AnyNode[];
  /** The node that writes. */
  at: AnyNode;
  start: number;
  line: number;
  column: number;
  /** A condition from here on comes after the write; of a GlideMultiple object, which its own call makes write, none does. */
  end: number;
  /** The function it is in; the program for the script body. */
  fn: AnyNode;
  /** A loop is around it, in its function or an outer one. */
  looped: boolean;
  /** Its enclosing nodes, outermost first. */
  around: readonly AnyNode[];
}

/** Where a record steps through its rows. */
interface Iteration {
  /** The record stepped; undefined when the analyzer cannot see it (a destructured parameter). */
  record: AnyNode | undefined;
  /**
   * `loop`: a loop of its own function around a `next()`, each of them; `fn`: the function around
   * a `next()` outside any loop of its own; `callback`: a function given to a stream's `forEach`
   * and the like; `unplaced`: such a call with a function the analyzer cannot resolve, or `next`
   * taken without a call.
   */
  kind: "loop" | "fn" | "callback" | "unplaced";
  node: AnyNode;
  /** The function the step is written in. */
  fn: AnyNode;
}

/** The write a negated condition's query reaches, as the finding names it. */
interface Reach {
  what: string;
  line: number;
  start: number;
  /** A row write, run for each row. */
  row: boolean;
  /** The analyzer cannot tell the write's record, or where the record steps, apart from this query's. */
  doubt: boolean;
  /** A write of one row that the query finds (FIX-198). */
  single?: true;
  /** Tied by its values only: what selects its rows was read, or may have been read, from this query's rows (FIX-120). */
  values?: true;
}

/** A compared condition as the value checks read it. */
interface Compared {
  /** A negated text match (`NOT LIKE`, `DOES NOT CONTAIN`). */
  like: boolean;
  /** The condition keeps the rows that do not hold the value. */
  negated: boolean;
  /** `IN` or `NOT IN`: the values are a list. */
  list: boolean;
  values: readonly string[];
  /** The write that reaches the query's rows; read once, and for a negated condition only. */
  bulk: () => Reach | undefined;
}

/** A field a condition names, on a record a write reaches, as `checkNamed` judges it (FIX-155). */
interface Named {
  /** The condition's argument: its field, or its encoded query. */
  node: AnyNode;
  name: string;
  how: string;
  /** A field of an encoded query. */
  encoded: boolean;
  /** One of several names or texts of which the analyzer cannot tell that it reaches the condition: judged for labels only (FIX-034). */
  several: boolean;
  tables: ReadonlyArray<string | null>;
  on: AnyNode | undefined;
  reached: Reach;
  use: ConditionUse;
}

const NO_KNOWLEDGE: { readonly schema: KnowledgeSchema } = {
  // Without knowledge no name is known, so only labels are reported (FIX-198).
  schema: {
    hasTable: () => false,
    table: () => undefined,
    tableNames: () => [],
    ancestors: () => [],
    descendants: () => [],
    fields: () => [],
    field: () => undefined,
    definedBelow: () => [],
    choices: () => [],
    describe: () => "",
  },
};

/** Why a condition's field that cannot be checked is not known to narrow a write (FIX-155). */
const IGNORED_CONDITION = ", and the platform ignores a condition on a field the table does not have";

/**
 * The key of the place that makes a record: a `new`, `A4S.table(…)`, `GlideQuery.parse(…)`, a
 * GlideMultiple class called without `new` (FIX-198); undefined for any other expression.
 */
function madeKey(n: AnyNode, ctx: FinishContext): string | undefined {
  if (n.type === "NewExpression") return `new@${n.start}`;
  if (n.type !== "CallExpression" && n.type !== "TaggedTemplateExpression") return undefined;
  if (multipleMade(n, ctx)) return `new@${n.start}`;
  const callee = calledMember(n);
  if (!callee) return undefined;
  const owner = globalName(callee.object, ctx.scopes) ?? aliasedGlobalName(callee.object, ctx.scopes);
  const method = staticPropertyName(callee);
  return (method === "table" && isHelper(callee.object, ctx.scopes)) || ((owner === "GlideQuery" || owner === "global.GlideQuery") && method === "parse")
    ? `new@${n.start}`
    : undefined;
}

/**
 * The records `expr` may hold: `new@<offset>` for a record made in place (`madeKey`), `var@<index>`
 * for each variable on the way, through plain copies, `?:`, `||`, assignments and a GlideQuery's
 * chained calls. Anything else (a parameter, a call's result, a property, `this`, a global) is
 * unknown, as is a chain past MAX_RECORD_STEPS, and what `new` makes of a class of the script that
 * `isAnother` cannot rule out to give a record made elsewhere (FIX-198).
 */
function recordKeys(expr: AnyNode | undefined, ctx: FinishContext, isAnother: (made: AnyNode) => boolean): RecordKeys {
  if (!expr) return "unknown";
  const keys = new Set<string>();
  const seen = new Set<Binding>();
  let steps = 0;
  const visit = (node: AnyNode): boolean => {
    if (++steps > MAX_RECORD_STEPS) return false;
    const n = unwrap(node);
    const made = madeKey(n, ctx);
    if (made !== undefined) {
      if (n.type === "NewExpression" && isAnother(n)) return false;
      keys.add(made);
      return true;
    }
    switch (n.type) {
      case "Literal":
        return n.value === null;
      case "Identifier": {
        const binding = ctx.scopes.resolve(n);
        if (!binding) return n.name === "undefined";
        keys.add(`var@${ctx.scopes.bindings.indexOf(binding)}`);
        if (seen.has(binding)) return true;
        seen.add(binding);
        return binding.definitions.every((d) => (d.kind === "init" || d.kind === "assign") && d.value !== undefined && visit(d.value));
      }
      case "ConditionalExpression":
        return visit(n.consequent) && visit(n.alternate);
      case "LogicalExpression":
        return visit(n.left) && visit(n.right);
      case "SequenceExpression":
        return visit(n.expressions[n.expressions.length - 1]!);
      case "AssignmentExpression":
        return n.operator === "=" && visit(n.right);
      case "CallExpression":
      case "TaggedTemplateExpression": {
        const callee = calledMember(n);
        // A GlideQuery's chained call returns the same query with one more step.
        return callee !== undefined && ctx.values.valueOf(n).every((v) => v.kind === "GQ") && visit(callee.object);
      }
      default:
        return false;
    }
  };
  return visit(expr) ? keys : "unknown";
}

/** The write of a finding's sentence, with how it is tied to the query where that is not its record. */
const reachWrite = (reach: Reach): string =>
  `${reach.what} on line ${reach.line}${reach.values ? ", whose rows may be selected by values read from this query's rows," : reach.row ? ", run for each row," : ""}`;

/**
 * The sentence a negated condition's finding gets on a query written in bulk (FIX-095). `whole`: no
 * value of the condition excludes a row; otherwise `value` was to exclude some. `lead` comes before
 * the write: `So` after words that say the condition excludes nothing, the choice finding's own
 * (`choiceLead`), or `If so,` after words that say it excludes no row only unless something holds.
 */
function reachSentence(reach: Reach, whole: boolean, value: string, lead: string): string {
  const write = reachWrite(reach);
  const rows = whole ? "every row the other conditions select" : `the rows '${value}' was to exclude`;
  const reaches = `${reach.doubt ? "may " : ""}${whole ? "" : "also "}reach${reach.doubt ? "" : "es"}`;
  return ` ${lead} ${write} ${reaches} ${rows}.`;
}

/** What a choice finding says first on a query written in bulk, when no stored value holds the value. */
const choiceLead = (whole: boolean, value: string): string =>
  whole ? "Compared with the stored values, the condition excludes nothing, so" : `Compared with the stored values, '${value}' excludes no row, so`;

/** A table or field name the wrapper can check on the instance; no table or field has any other. */
export const SCHEMA_NAME = /^[A-Za-z0-9_]+$/;

const unwrap = (node: AnyNode): AnyNode => (node.type === "ChainExpression" || node.type === "ParenthesizedExpression" ? unwrap(node.expression) : node);

function sourceName(node: AnyNode): string {
  const n = unwrap(node);
  if (n.type === "Identifier") return n.name;
  if (n.type === "MemberExpression" && !n.computed && n.property.type === "Identifier") {
    const object = sourceName(n.object);
    return object === "" ? "" : `${object}.${n.property.name}`;
  }
  return "";
}

/**
 * A receiver one of whose values is a `kind`: its distinct literal tables, and `open` when some value's table is not a
 * literal or the receiver may also hold a value the analyzer cannot tell (`var gr = null`), so only labels are read
 * (FIX-034). The wrapper's helper's record that may be such a value (`mayBeOther`, in a form that may run something
 * else) is "a record or anything": checked as a record of its tables, `doubted`, so that no check of it vouches for a
 * table or a field (FIX-142). Undefined when no value is a `kind`, or one is another known kind.
 */
function receiverOf(values: ValueSet, kind: "GR" | "GQ"): { tables: string[]; open: boolean; doubted: boolean } | undefined {
  const tables: string[] = [];
  let open = false;
  let unknown = false;
  let helper = false;
  let typed = false;
  for (const value of values) {
    // What stands for the records a value has no place for says as little as the unknown value (FIX-242).
    if (value.kind === "Unknown" || isMany(value)) {
      unknown = true;
      continue;
    }
    if (value.kind !== kind) return undefined;
    typed = true;
    if (kind === "GR" && mayBeOther(value)) helper = true;
    if (value.table === null) open = true;
    else if (!tables.includes(value.table)) tables.push(value.table);
  }
  if (unknown && !helper) open = true;
  return typed ? { tables, open, doubted: unknown } : undefined;
}

/** The distinct tables of a receiver whose every value is a `kind` with a literal table. */
function tablesOf(values: ValueSet, kind: "GR" | "GQ"): string[] | undefined {
  const receiver = receiverOf(values, kind);
  return receiver && !receiver.open && receiver.tables.length ? receiver.tables : undefined;
}

/** How a field resolved on one table; `column` is the field a name with capitals means in lower case. */
type Resolution =
  { ok: true; table: string; field?: FieldDef } | { ok: false; child: boolean; table: string; segment: string; at: number; below: string[]; column?: string };

/** Where the rule leaves what the analysis reports beside its findings: set in `finish`. */
export interface KbSink {
  /**
   * A check that a table exists kept a table the knowledge lacks from KB-UNKNOWN-TABLE, on a run
   * the rule was not told is in write mode (FIX-123).
   */
  checkExempted?: true;
}

// FIX-044: a successful test proves a field only in the subtrees entered on success.
// After a failed test exits, only later statements in that same block inherit the proof.
// Index by subtree and field so repeated guards never scan a list of earlier tests.
function fieldGuards() {
  const regions = new Map<AnyNode, Map<string, number>>();

  function exits(node: AnyNode | null | undefined): boolean {
    while (node?.type === "BlockStatement") node = node.body.at(-1);
    return node?.type === "ReturnStatement" || node?.type === "ThrowStatement" || node?.type === "BreakStatement" || node?.type === "ContinueStatement";
  }

  function record(call: CallExpression, key: string, ctx: WalkContext): void {
    const cover = (region: AnyNode, from = region.start): void => {
      const fields = regions.get(region) ?? new Map<string, number>();
      fields.set(key, Math.min(from, fields.get(key) ?? from));
      regions.set(region, fields);
    };
    // Which outcome of this expression implies that the call succeeded?
    let truth = true;
    let child: AnyNode = call;
    for (let i = ctx.ancestors.length - 1; i >= 0; i--) {
      const parent = ctx.ancestors[i]!;
      if (parent.type === "UnaryExpression" && parent.operator === "!") truth = !truth;
      else if (parent.type === "LogicalExpression" && parent.operator === (truth ? "&&" : "||")) {
        if (parent.left === child) cover(parent.right);
      } else {
        if ((parent.type === "IfStatement" || parent.type === "ConditionalExpression") && parent.test === child) {
          const success = truth ? parent.consequent : parent.alternate;
          if (success) cover(success);
          const block = ctx.ancestors[i - 1];
          if (
            parent.type === "IfStatement" &&
            (block?.type === "BlockStatement" || block?.type === "Program") &&
            exits(truth ? parent.alternate : parent.consequent)
          ) {
            cover(block, parent.end);
          }
        }
        if (truth && (parent.type === "WhileStatement" || parent.type === "ForStatement") && parent.test === child) cover(parent.body);
        return;
      }
      child = parent;
    }
  }

  function covers(program: AnyNode, use: AnyNode, key: string): boolean {
    if (!regions.size) return false;
    const parents = parentMap(program);
    // A nested function can be called independently, even before its declaration.
    for (let at: AnyNode | undefined = use; at && !isFunction(at); at = parents.get(at)) {
      const from = regions.get(at)?.get(key);
      if (from !== undefined && use.start >= from) return true;
    }
    return false;
  }

  return { record, covers };
}

/** Whether the script puts a value where this member stands: an assignment, a pattern or a loop's head. */
function isWritten(node: AnyNode, parent: AnyNode | undefined, outer: AnyNode | undefined): boolean {
  switch (parent?.type) {
    case "AssignmentExpression":
    case "AssignmentPattern":
    case "ForInStatement":
    case "ForOfStatement":
      return parent.left === node;
    case "UpdateExpression":
    case "ArrayPattern":
    case "RestElement":
      return true;
    case "Property":
      return parent.value === node && outer?.type === "ObjectPattern";
    default:
      return false;
  }
}

/** The KB-* rules, as one rule of the shared walk; the checks run in `finish`. Without knowledge, only fields written as labels (FIX-008). */
export function kbRule(knowledge: AnalyzerKnowledge | undefined, options: { raw?: boolean; write?: boolean; sink?: KbSink } = {}): WalkRule {
  const tableUses: TableUse[] = [];
  const fieldUses: FieldUse[] = [];
  const queryUses: Array<Use & { query: string; tables: string[]; binding?: number | string; record?: AnyNode; own?: true; role?: Role }> = [];
  const guardedTables = new Set<string>();
  const guardedFields = fieldGuards();
  // FIX-155: the condition arguments (a field's name, an encoded query) whose names the checks
  // below judge on the record's tables, and the labels they report of each; `finish` judges what
  // they leave of a condition of a record the script writes.
  const checkedNames = new Set<AnyNode>();
  const labelledNames = new Map<AnyNode, Set<string>>();
  const labelled = (node: AnyNode, name: string): void => {
    const names = labelledNames.get(node);
    if (names) names.add(name);
    else labelledNames.set(node, new Set([name]));
  };

  const guardKeys = new Map<Binding, string>();
  /** Stands for the name a variable holds, in the key of a field's guard: no field's name has a space. */
  const guardKey = (binding: Binding): string => {
    let key = guardKeys.get(binding);
    if (key === undefined) guardKeys.set(binding, (key = `variable ${guardKeys.size}`));
    return key;
  };
  const heldIn = (node: AnyNode, ctx: Pick<FinishContext, "scopes">): Binding | undefined => {
    const n = unwrap(node);
    return n.type === "Identifier" ? ctx.scopes.resolve(n) : undefined;
  };

  // FIX-198: the uses of a name that may be one of several, and the encoded queries with several
  // texts: `finish` judges each name that reaches the use, as the direct form's. A variable written
  // again for another table holds that name only from there on.
  const severalUses: Array<Omit<FieldUse, "path" | "how"> & { from: AnyNode; how: (name: string) => string; prefix?: string }> = [];
  const severalQueries: Array<(typeof queryUses)[number]> = [];
  // The objects GlideQuery writes that are not written in place, read once the walk knows what changes them.
  const heldWrites: Array<{ given: AnyNode; method: string; tables: string[]; open: boolean }> = [];

  // FIX-095: a list given as an array (GlideQuery's own form, or addQuery's) is one value per element.
  const literals = (node: AnyNode | undefined, ctx: Pick<FinishContext, "valueOf">, list = false): string[] | undefined => {
    if (!node) return undefined;
    const n = unwrap(node);
    if (n.type === "Literal" && typeof n.value === "number") return [String(n.value)];
    if (list && n.type === "ArrayExpression") {
      const out: string[] = [];
      for (const element of n.elements) {
        const values = element && element.type !== "SpreadElement" ? literals(element, ctx) : undefined;
        if (!values) return undefined;
        out.push(...values);
      }
      return out;
    }
    const values = ctx.valueOf(n);
    return values.every((v) => v.kind === "Str") ? values.map((v) => (v as { value: string }).value) : undefined;
  };

  const field = (
    ctx: WalkContext,
    node: AnyNode | undefined,
    tables: string[],
    how: string,
    role: Role,
    extra: { op?: string | undefined; value?: AnyNode | undefined; receiver?: AnyNode; open?: boolean; written?: AnyNode | undefined } = {},
  ): void => {
    if (!node) return;
    // Every literal the name may hold. One of several, or a name on a record whose table is not a
    // literal, is kept only as a label, which no table has as a field (FIX-034).
    const held = ctx.valueOf(node);
    const possible = extra.open === true || held.length > 1;
    if (role === "filter" && !possible && held[0]?.kind === "Str") checkedNames.add(node);
    if (knowledge && !extra.open && held.length > 1 && held.some((v) => v.kind === "Str")) {
      const binding = role === "filter" && extra.receiver ? recordBindingKey(extra.receiver, ctx.scopes) : undefined;
      severalUses.push({ node, from: node, how: (name) => `${how}('${name}')`, tables, role, ...(binding !== undefined ? { binding } : {}) });
    }
    for (const value of held) {
      if (value.kind !== "Str") continue;
      const name = value.value;
      const path = name.split("$")[0] ?? name;
      const label = labelAt(path) !== undefined;
      if (TEXT_QUERY_FIELDS.has(path) || !(label || (!possible && FIELD_PATH.test(path.toLowerCase())))) continue;
      if (label && role === "filter") labelled(node, name);
      const use: FieldUse = { node, how: `${how}('${name}')`, tables, path, role };
      if (extra.op !== undefined && extra.value) {
        const op = extra.op.toUpperCase();
        const values = literals(extra.value, ctx, LIST_OPERATORS.has(op));
        if (values) Object.assign(use, { op, values });
      }
      // B-029: the value `setValue` writes, on a plain name the call alone may hold.
      if (extra.written && role === "write" && !possible) writtenInto(use, extra.written, ctx);
      if (role === "filter" && extra.receiver) {
        const binding = recordBindingKey(extra.receiver, ctx.scopes);
        if (binding !== undefined) use.binding = binding;
        use.record = extra.receiver;
      }
      fieldUses.push(use);
    }
  };

  // B-029: the literals a write of a field sets it to, on a plain field name (no dot-walk, no
  // label), when every value the analyzer reads is a literal.
  const writtenInto = (use: FieldUse, value: AnyNode, ctx: Pick<FinishContext, "valueOf">): void => {
    if (!FIELD_PATH.test(use.path) || use.path.includes(".")) return;
    const values = literals(value, ctx);
    if (values?.length) use.written = values;
  };

  const elementWrite = (node: CallExpression, object: AnyNode, held: ValueSet, value: AnyNode, ctx: WalkContext): void => {
    const [one] = held;
    if (held.length !== 1 || one?.kind !== "Element" || one.table === null || one.doubted) return;
    const use: FieldUse = { node, how: `${sourceName(object) || one.field}.setValue()`, tables: [one.table], path: one.field, role: "write", valueOnly: true };
    writtenInto(use, value, ctx);
    if (use.written) fieldUses.push(use);
  };

  // FIX-034: the labels of an encoded query, on any record, in every literal the query may hold. A
  // query built with a value the analyzer cannot read is read up to that value (review round 1):
  // a label needs an operator after it, so a name the value may go on is none. `role`: the fields
  // of `applyEncodedQuery`, which it writes (FIX-155).
  const queryLabels = (ctx: WalkContext, node: AnyNode, how: string, tables: string[], role?: Role): void => {
    const held = ctx.valueOf(node);
    const queries = held.flatMap((value) => (value.kind === "Str" ? [value.value] : []));
    if (queries.length < held.length) queries.push(stringFragments(node, (n) => ctx.values.stringOf(n))[0]?.split(UNKNOWN_OPERAND)[0] ?? "");
    for (const query of queries) {
      for (const ref of parseEncodedQuery(query).labels)
        if (labelAt(ref.name) !== undefined) {
          if (role === undefined) labelled(node, ref.name);
          fieldUses.push({ node, how: `${how} field '${ref.name}'`, tables, path: ref.name, role: role ?? roleOf(ref.role), encoded: true });
        }
    }
  };

  /** Keeps an encoded query with several texts for `finish` (FIX-198). */
  const severalQuery = (use: (typeof queryUses)[number], ctx: WalkContext): void => {
    if (knowledge && ctx.valueOf(use.node).length > 1) severalQueries.push(use);
  };

  // `open`: a record whose table is not a literal, read for labels only (FIX-034).
  const recordCall = (node: CallExpression, method: string, receiver: AnyNode, tables: string[], ctx: WalkContext, open = false): void => {
    const args = node.arguments.map((a) => (a.type === "SpreadElement" ? undefined : a));
    if (method === "isValid") {
      for (const table of tables) guardedTables.add(table);
      return;
    }
    if (method === "isValidField") {
      const name = args[0] && ctx.values.stringOf(args[0]);
      // It vouches for the name on the receiver's tables only, never on every table (FIX-010).
      if (name && tables.length === 1) guardedFields.record(node, `${tables[0]}.${name}`, ctx);
      // One of several names, or one it cannot read, in a variable no later write changes: for that variable (FIX-198).
      const held = name === undefined && args[0] ? heldIn(args[0], ctx) : undefined;
      const last = held?.definitions[held.definitions.length - 1];
      if (held && last && tables.length === 1 && last.target.start < node.start) guardedFields.record(node, `${tables[0]}.${guardKey(held)}`, ctx);
      return;
    }
    // `query(field, value)` and `query(encodedQuery)` filter as addQuery does, also as `_query` (FIX-034 review).
    const filter = method === "addQuery" || method === "query" || method === "_query";
    if (method === "addEncodedQuery" || (filter && args.length === 1)) {
      if (args[0]) queryLabels(ctx, args[0], `${method}()`, tables);
      const query = args[0] && ctx.values.stringOf(args[0]);
      if (open || !args[0]) return;
      const binding = recordBindingKey(receiver, ctx.scopes);
      const use = { node: args[0], how: `${method}()`, query: query ?? "", tables, ...(binding !== undefined ? { binding } : {}), record: receiver };
      if (query === undefined) {
        severalQuery(use, ctx);
        return;
      }
      queryUses.push(use);
      checkedNames.add(args[0]);
      return;
    }
    // FIX-155: the fields `applyEncodedQuery` sets are write targets, as `setValue`'s.
    if (method === "applyEncodedQuery") {
      if (args[0]) queryLabels(ctx, args[0], `${method}()`, tables, "write");
      const query = args[0] && ctx.values.stringOf(args[0]);
      if (open || !args[0]) return;
      const use = { node: args[0], how: `${method}()`, query: query ?? "", tables, role: "write" as const };
      if (query === undefined) severalQuery(use, ctx);
      else queryUses.push(use);
      return;
    }
    if (filter || (method === "get" && args.length === 2)) {
      const three = args.length >= 3;
      const op = three ? args[1] && ctx.values.stringOf(args[1]) : "=";
      field(ctx, args[0], tables, method, "filter", { op, value: three ? args[2] : args[1], receiver, open });
      return;
    }
    const role = RECORD_FIELD_METHODS[method];
    if (role) {
      field(ctx, args[0], tables, method, role, { receiver, open, ...(method === "setValue" ? { written: args[1] } : {}) });
      return;
    }
    const aggregate = AGGREGATE_FIELD_METHODS[method];
    if (aggregate) field(ctx, args[1], tables, method, aggregate, { open });
  };

  const queryCall = (node: CallExpression, method: string, receiver: AnyNode, tables: string[], ctx: WalkContext, open = false): void => {
    const args = node.arguments.map((a) => (a.type === "SpreadElement" ? undefined : a));
    if (method === "where" || method === "orWhere") {
      const three = args.length >= 3;
      const op = three ? args[1] && ctx.values.stringOf(args[1]) : "=";
      field(ctx, args[0], tables, method, "filter", { op, value: three ? args[2] : args[1], receiver, open });
      return;
    }
    if (method === "select" || method === "selectOne") {
      for (const arg of args) field(ctx, arg, tables, method, "read", { open });
      return;
    }
    const role = QUERY_FIELD_METHODS[method];
    if (role) {
      field(ctx, args[0], tables, method, role, { receiver, open });
      return;
    }
    // FIX-155: the keys of the values GlideQuery writes are write targets, as `setValue`'s.
    if (!QUERY_WRITE_METHODS.has(method) || !args[0]) return;
    const values = unwrap(args[0]);
    if (values.type === "ObjectExpression") writtenKeys(values, method, tables, open, ctx);
    // A variable's object, a choice of two, an `Object.assign` and a spread's (FIX-198).
    if (values.type !== "ObjectExpression" || values.properties.some((p) => p.type === "SpreadElement"))
      heldWrites.push({ given: values, method, tables, open });
  };

  /** The keys of an object of values GlideQuery writes, as `setValue`'s field (FIX-155). */
  const writtenKeys = (
    values: Extract<AnyNode, { type: "ObjectExpression" }>,
    method: string,
    tables: string[],
    open: boolean,
    ctx: Pick<FinishContext, "valueOf">,
    valued = true,
  ): void => {
    for (const property of values.properties) {
      if (property.type !== "Property" || property.kind !== "init") continue;
      const key = property.key;
      const held = property.computed ? ctx.valueOf(key) : undefined;
      const names = held
        ? held.flatMap((v) => (v.kind === "Str" ? [v.value] : []))
        : key.type === "Identifier"
          ? [key.name]
          : key.type === "Literal" && (typeof key.value === "string" || typeof key.value === "number")
            ? [String(key.value)]
            : [];
      // On a query whose table is not a literal a key is read for its labels only (FIX-034); one of several names is judged where it reaches the object (FIX-198).
      const possible = open || (held !== undefined && held.length > 1);
      if (knowledge && !open && possible) severalUses.push({ node: key, from: key, how: (name) => `${method}() key '${name}'`, tables, role: "write" });
      for (const name of names)
        if (labelAt(name) !== undefined || (!possible && FIELD_PATH.test(name))) {
          const use: FieldUse = { node: key, how: `${method}() key '${name}'`, tables, path: name, role: "write" };
          if (!possible && valued) writtenInto(use, property.value, ctx);
          fieldUses.push(use);
        }
    }
  };

  const tableUse = (ctx: WalkContext, node: AnyNode | undefined, how: string): void => {
    if (!node) return;
    const values = ctx.valueOf(node);
    for (const value of values) {
      if (value.kind === "Str") tableUses.push({ node, how: `${how}('${value.value}')`, table: value.value });
    }
  };

  /**
   * The wrapper's helpers in every form the value model reads (FIX-142): the table of `A4S.table(…)`,
   * and `A4S.count(table, query)`, the wrapper's new GlideAggregate(table) with
   * addEncodedQuery(query) (B-253); also each table `.bind` may have given where the analyzer cannot
   * read what it bound. True when the node may run one.
   */
  const helperCall = (node: CallNode | NewExpression, ctx: WalkContext): boolean => {
    const run = ctx.values.helperRun(node);
    const bound = run?.unbound ?? [];
    if (run && (run.helpers & TABLE_HELPER) !== 0) for (const table of [run.template ?? run.args[0], ...bound]) tableUse(ctx, table, "A4S.table");
    const count = ctx.values.implicitAggregate(node);
    if (count) {
      for (const table of [count.table ?? run?.template, ...bound]) tableUse(ctx, table, "A4S.count");
      const tables = tablesOf(count.record, "GR");
      const query = count.query && ctx.values.stringOf(count.query);
      if (count.query) queryLabels(ctx, count.query, "A4S.count()", receiverOf(count.record, "GR")?.tables ?? []);
      if (tables && count.query) {
        const use = { node: count.query, how: "A4S.count()", query: query ?? "", tables, own: true as const };
        if (query === undefined) severalQuery(use, ctx);
        else queryUses.push(use);
      }
    }
    return run !== undefined || count !== undefined;
  };

  /** The table of a GlideMultiple class that the value model types nothing of: called without `new`, a tag, or read under its name from an object (FIX-198). */
  const madeTable = (node: CallNode | NewExpression, ctx: WalkContext): boolean => {
    const made = multipleMade(node, ctx);
    if (!made) return false;
    const how = `${made.byNew ? "new " : ""}${made.cls}`;
    if (made.text !== undefined) tableUses.push({ node, how: `${how}('${made.text}')`, table: made.text });
    else tableUse(ctx, made.table, how);
    return true;
  };

  const visitCall = (node: CallExpression, ctx: WalkContext): void => {
    if (helperCall(node, ctx) || madeTable(node, ctx)) return;
    const callee = unwrap(node.callee);
    if (callee.type !== "MemberExpression") return;
    const method = staticPropertyName(callee) ?? (callee.computed ? ctx.values.stringOf(callee.property) : undefined);
    if (method === undefined) return;
    const object = unwrap(callee.object);
    const global = globalName(object, ctx.scopes);
    const first = node.arguments[0]?.type === "SpreadElement" ? undefined : node.arguments[0];
    if (global === "gs" && method === "tableExists") {
      const table = first && ctx.values.stringOf(first);
      if (table) guardedTables.add(table);
      return;
    }
    // GlideQuery.parse(table, query): its table is a table use, and the fields of its query field
    // uses, as GlideQuery's and addEncodedQuery's are (FIX-034, FIX-155).
    const owner = global ?? aliasedGlobalName(object, ctx.scopes);
    if ((owner === "GlideQuery" || owner === "global.GlideQuery") && method === "parse") {
      const query = node.arguments[1]?.type === "SpreadElement" ? undefined : node.arguments[1];
      const held = first ? ctx.valueOf(first) : [];
      const tables = held.flatMap((v) => (v.kind === "Str" ? [v.value] : []));
      tableUse(ctx, first, "GlideQuery.parse");
      if (!query) return;
      queryLabels(ctx, query, "GlideQuery.parse()", tables);
      const text = ctx.values.stringOf(query);
      if (tables.length === 0 || tables.length < held.length) return;
      const use = { node: query, how: "GlideQuery.parse()", query: text ?? "", tables, record: node };
      if (text === undefined) {
        severalQuery(use, ctx);
        return;
      }
      queryUses.push(use);
      checkedNames.add(query);
      return;
    }
    // FIX-155: the conditions of a GlideMultipleUpdate or GlideMultipleDelete, and an update's
    // values, are field uses on the table it is made with.
    const onMultiple = MULTIPLE_FIELD_METHODS.has(method) ? multipleRecord(object, ctx) : undefined;
    if (onMultiple) {
      recordCall(node, method, object, onMultiple.tables, ctx, onMultiple.open);
      return;
    }
    // A record or query whose table is not a literal (`new GlideRecord(t)`, `getRefRecord()`), or
    // that may also hold a value the analyzer cannot tell (`var gr = null`), is read for labels
    // only, and no check of it vouches for a table or a field (FIX-034).
    const receiver = ctx.valueOf(object);
    // B-029: an element's setValue on an element the member walk does not see as one
    // (`gr.getElement('state').setValue(v)`, `var e = gr.state; e.setValue(v)`).
    if (method === "setValue" && object.type !== "MemberExpression" && first) elementWrite(node, object, receiver, first, ctx);
    const onRecord = receiverOf(receiver, "GR");
    if (onRecord) {
      const vouches = !onRecord.open && !onRecord.doubted;
      if (vouches || (method !== "isValid" && method !== "isValidField")) recordCall(node, method, object, onRecord.tables, ctx, onRecord.open);
      return;
    }
    const onQuery = receiverOf(receiver, "GQ");
    if (onQuery) queryCall(node, method, object, onQuery.tables, ctx, onQuery.open);
  };

  const visitNew = (node: NewExpression, ctx: WalkContext): void => {
    // `new A4S.table('syslog')` is the helper's record (FIX-142).
    if (helperCall(node, ctx)) return;
    const values = ctx.valueOf(node);
    const value = values[0];
    const first = node.arguments[0]?.type === "SpreadElement" ? undefined : node.arguments[0];
    // FIX-155: the table of a GlideMultipleUpdate or GlideMultipleDelete is a table use too.
    if (madeTable(node, ctx)) return;
    if (!value || (value.kind !== "GR" && value.kind !== "GQ")) return;
    tableUse(ctx, first, `new ${value.kind === "GR" ? value.class : "GlideQuery"}`);
  };

  // FIX-034: a member under a computed key that may hold several literals (`gr[f]`), on a record or
  // a field of one: each label among the literals.
  const memberLabels = (node: MemberExpression, role: Role, ctx: WalkContext): void => {
    const tables: string[] = [];
    let open = false;
    const prefixes = new Set<string>();
    for (const value of ctx.valueOf(node.object)) {
      if (value.kind === "Unknown" || value.kind === "Plain") open = true;
      if (value.kind === "Unknown") continue;
      if (value.kind !== "GR" && value.kind !== "Element") return;
      prefixes.add(value.kind === "Element" ? `${value.field}.` : "");
      if (value.table === null) open = true;
      else if (!tables.includes(value.table)) tables.push(value.table);
    }
    const [prefix] = prefixes;
    if (prefix === undefined || prefixes.size > 1) return;
    // Each name that reaches it is a field of the record, but for a method's (FIX-198).
    if (knowledge && !open) severalUses.push({ node: node.property, from: node.property, how: (name) => `${prefix}${name}`, tables, role, prefix });
    for (const key of ctx.valueOf(node.property)) {
      const path = key.kind === "Str" ? `${prefix}${key.value}` : undefined;
      if (path !== undefined && memberLabel(path, role)) fieldUses.push({ node: node.property, how: path, tables, path, role });
    }
  };

  // `gr.caller_id.name`: the longest member chain that is not itself a method call.
  const visitMember = (node: MemberExpression, ctx: WalkContext): void => {
    const parent = ctx.parent;
    if (parent && (parent.type === "CallExpression" || parent.type === "NewExpression") && parent.callee === node) return;
    if (parent?.type === "MemberExpression" && parent.object === node) {
      const ancestors = ctx.ancestors;
      const grand = ancestors[ancestors.length - 2];
      if (!(grand?.type === "CallExpression" && grand.callee === parent)) return;
    }
    const role: Role = parent?.type === "AssignmentExpression" && parent.left === node ? "write" : "read";
    if (node.computed && ctx.valueOf(node.property).length > 1) {
      memberLabels(node, role, ctx);
      return;
    }
    const values = ctx.valueOf(node);
    // A record that may also be a value the analyzer cannot tell is read for labels only (FIX-034),
    // the helper's as a record of its tables (FIX-142); one that may be another known value is not read.
    if (ctx.valueOf(node.object).some((v) => v.kind !== "GR" && v.kind !== "Element" && v.kind !== "Unknown")) return;
    const tables: string[] = [];
    let path: string | undefined;
    let open = values.some((v) => v.kind === "Unknown") && !values.some((v) => v.kind === "Element" && mayBeOther(v));
    for (const value of values) {
      if (value.kind === "Unknown") continue;
      if (value.kind !== "Element" || (path !== undefined && path !== value.field)) return;
      path = value.field;
      if (value.table === null) open = true;
      else if (!tables.includes(value.table)) tables.push(value.table);
    }
    if (path === undefined || RECORD_MEMBERS.has(path.split(".")[0] ?? "")) return;
    // A member that no field name can be (FIX-008), also on a record whose table is not a literal
    // (FIX-034); a read with capitals may be a method (FIX-010).
    const label = memberLabel(path, role);
    if (!label && (open || !FIELD_PATH.test(path.toLowerCase()))) return;
    const use: FieldUse = {
      node: node.property,
      how: sourceName(node) || path,
      tables,
      path,
      role,
      ...(path !== path.toLowerCase() && !label ? { caseOnly: true } : {}),
    };
    // B-029: the value a plain assignment writes (`gr.state = '7'`), and the element's `setValue` (`gr.state.setValue('7')`).
    const call = ctx.ancestors[ctx.ancestors.length - 2];
    const written =
      parent?.type === "AssignmentExpression" && parent.left === node && parent.operator === "="
        ? parent.right
        : parent?.type === "MemberExpression" && staticPropertyName(parent) === "setValue" && call?.type === "CallExpression" && call.callee === parent
          ? call.arguments[0]
          : undefined;
    if (!open && written && written.type !== "SpreadElement") writtenInto(use, written, ctx);
    fieldUses.push(use);
  };

  // FIX-095: the writes that may reach a query's rows and the places where a record steps through
  // them, for the negated conditions the value checks find, and for the labels of a written query's
  // conditions, which need no knowledge (FIX-198).
  const calls: Runs = runs({ raw: options.raw === true });
  // FIX-120: every call that adds a condition, in the forms the checks above do not read too.
  const filters = conditions();
  const writes: WriteSite[] = [];
  const iterations: Iteration[] = [];
  /** Functions written in place that an Optional calls, once at most per call there: where that call is. */
  const onceRun = new Map<AnyNode, { fn: AnyNode; looped: boolean }>();
  const lineOf = (node: AnyNode): number => node.loc!.start.line;
  const mayBeRecord = (expr: AnyNode, ctx: WalkContext): boolean => ctx.valueOf(expr).some((v) => v.kind === "GR" || v.kind === "GQ" || v.kind === "Unknown");
  const noteWrite = (ctx: WalkContext, site: Pick<WriteSite, "what" | "bulk" | "unread" | "maybe" | "record" | "selects" | "start" | "at">): void => {
    const { at } = site;
    writes.push({
      ...site,
      line: lineOf(at),
      column: at.loc!.start.column + 1,
      end: at === site.record ? Infinity : at.start,
      fn: ctx.fn.node,
      looped: ctx.loops.length > 0,
      around: ctx.ancestors,
    });
  };

  /** A function written in place, or a local name that holds only functions the script writes. */
  const localFunction = (expr: AnyNode, ctx: WalkContext): boolean => {
    const n = unwrap(expr);
    if (isFunction(n)) return true;
    const binding = n.type === "Identifier" ? ctx.binding(n) : undefined;
    if (!binding) return false;
    let local = localFunctions.get(binding);
    if (local === undefined) {
      local =
        binding.definitions.length > 0 &&
        binding.definitions.every(
          (d) => d.kind === "function" || ((d.kind === "init" || d.kind === "assign") && d.value !== undefined && isFunction(unwrap(d.value))),
        );
      localFunctions.set(binding, local);
    }
    return local;
  };
  /** What {@link localFunction} answers for each variable asked about, so that the cost stays linear in the script. */
  const localFunctions = new Map<Binding, boolean>();
  /** A value no call of the script resolves: neither a function it writes nor a known global's method (but `Function.prototype`'s). */
  const unresolved = (expr: AnyNode, ctx: WalkContext): boolean => {
    if (localFunction(expr, ctx)) return false;
    const owner = globalName(unwrap(expr), ctx.scopes) ?? aliasedGlobalName(unwrap(expr), ctx.scopes);
    return owner === undefined || owner.startsWith("Function");
  };
  /**
   * A value the analyzer cannot resolve is run with a `this` that is no record: no write, unless
   * other code of the script may give it a record ({@link recordMayReachThis}). Set only where such
   * a call is let pass. An object the script writes as a literal is told apart, as other code may fill
   * it: the variables asked about are kept with whether each holds object literals only, and so is
   * each place where such a variable was the `this` of a call let pass.
   */
  let bareThis = false;
  let literalThis = false;
  const literalHeld = new Map<Binding, boolean>();
  const literalGiven = new Map<Binding, { at: AnyNode; fn: AnyNode; looped: boolean }[]>();
  /**
   * True when a `this` is no record as written (FIX-121): none given, `null`, `undefined`, another
   * primitive, the function's `arguments`, an object or array literal, or a variable that holds only
   * object literals. A literal with a `__proto__` or a spread may be a record, and one that holds two
   * values that may be records or functions may be the list a runner takes them from.
   */
  const bareAsWritten = (given: AnyNode | null | undefined, ctx: WalkContext): boolean => {
    if (!given) return true;
    const n = unwrap(given);
    if (n.type === "Literal" || n.type === "TemplateLiteral" || n.type === "UnaryExpression" || n.type === "BinaryExpression") return true;
    const literal = (value: AnyNode): boolean =>
      (value.type === "ObjectExpression" || value.type === "ArrayExpression") &&
      ctx.valueOf(value).every((v) => v.kind === "Plain") &&
      handedIn([value], ctx) < 2;
    let plain = literal(n);
    if (n.type === "Identifier") {
      const binding = ctx.binding(n);
      if (!binding) return n.name === "arguments" || n.name === "undefined";
      const known = literalHeld.get(binding);
      plain =
        known ??
        (!(options.raw && binding.scope === ctx.scopes.program) &&
          binding.definitions.length > 0 &&
          binding.reshapes.length === 0 &&
          binding.definitions.every(
            (d) =>
              (d.kind === "init" || d.kind === "assign") && d.value !== undefined && unwrap(d.value).type === "ObjectExpression" && literal(unwrap(d.value)),
          ));
      if (known === undefined) literalHeld.set(binding, plain);
      if (plain) {
        const places = literalGiven.get(binding) ?? [];
        places.push({ at: n, fn: ctx.fn.node, looped: ctx.loops.length > 0 });
        literalGiven.set(binding, places);
      }
    }
    if (plain) literalThis = true;
    return plain;
  };
  /** Whether a call of a value the analyzer cannot resolve counts as a write for its `this`; one that does not is noted. */
  const thisMayBeRecord = (given: AnyNode | null | undefined, ctx: WalkContext, others: readonly (AnyNode | null)[] = []): boolean => {
    if (!bareAsWritten(given, ctx)) return true;
    // The function called may put what it is given on the object of a variable (`h.push.call(o, gr)`).
    const self = given ? unwrap(given) : undefined;
    const binding = self?.type === "Identifier" ? ctx.binding(self) : undefined;
    if (binding && literalHeld.get(binding) && handedIn(others, ctx) > 0) return true;
    bareThis = true;
    return false;
  };
  /**
   * The script hands on, in one call, two values that may be records or functions, or a list the
   * analyzer cannot count. Where it also runs a value the analyzer cannot resolve, that value may be a
   * runner given a record's method and the record (`h.each.call([1], f, gr)`), or may change a
   * prototype (`h.set(o, gr)`). It counts only beside a call {@link thisMayBeRecord} let pass, so
   * every doubt here keeps the answer such a script had before.
   */
  let handed = false;
  /** How many of these arguments may be records or functions the script does not write, those in object and array literals too; more than one where the analyzer cannot count them. */
  const handedIn = (args: readonly (AnyNode | null)[], ctx: WalkContext, depth = 0): number => {
    let count = 0;
    for (const arg of args) {
      if (count > 1) break;
      if (!arg) continue;
      if (arg.type === "SpreadElement") return 2;
      const n = unwrap(arg);
      if (n.type === "ArrayExpression" || n.type === "ObjectExpression") {
        // An object's own function may give or take any value: a getter, an iterator, a method that fills the object.
        if (n.type === "ObjectExpression" && n.properties.some((p) => p.type === "Property" && (p.kind !== "init" || localFunction(p.value, ctx)))) return 2;
        const held = n.type === "ArrayExpression" ? n.elements : n.properties.map((p) => (p.type === "Property" ? p.value : p));
        if (held.length > 0) count += depth < MAX_HANDED_DEPTH ? handedIn(held, ctx, depth + 1) : 2;
        continue;
      }
      if (n.type === "Literal" || n.type === "TemplateLiteral" || n.type === "UnaryExpression" || n.type === "BinaryExpression" || localFunction(n, ctx))
        continue;
      if (n.type === "Identifier" && !ctx.binding(n)) {
        if (n.name === "undefined") continue;
        // What the function was given: any number of values.
        if (n.name === "arguments") return 2;
      }
      const values = ctx.valueOf(n);
      if (values.length === 0 || values.some((v) => v.kind !== "Str")) count++;
    }
    return count;
  };
  /** An argument list the analyzer cannot read: not absent, `null`, `undefined` or an array literal. */
  const unreadList = (list: AnyNode | undefined, ctx: WalkContext): boolean => {
    if (!list) return false;
    const n = unwrap(list);
    if (n.type === "Identifier" && n.name === "undefined" && !ctx.binding(n)) return false;
    return n.type !== "ArrayExpression" && n.type !== "Literal";
  };
  /** Whether this call may hand two such values on together: see {@link handed}. */
  const handsOn = (node: CallNode, ctx: WalkContext): boolean => {
    if (node.type === "TaggedTemplateExpression") return handedIn(node.quasi.expressions, ctx) > 1;
    const callee = unwrap(node.callee);
    if (callee.type !== "MemberExpression") return handedIn(node.arguments, ctx) > 1;
    const global = globalName(callee, ctx.scopes) ?? aliasedGlobalName(callee, ctx.scopes);
    const name = staticPropertyName(callee);
    const { arguments: args } = node;
    // A member the script writes under this name may be any function (`list.map = Object.setPrototypeOf`).
    if (name !== undefined && scriptWrites(ctx).members.has(name) && handedIn(args, ctx) > 1) return true;
    // The record and query methods and `gs` run no argument with another as its `this`.
    if (global?.startsWith("gs.")) return false;
    const receiver = ctx.valueOf(callee.object);
    if (receiver.length > 0 && receiver.every((v) => v.kind === "GR" || v.kind === "GQ")) return false;
    // `h.each[k]([1], list)` may be an `apply`.
    if (name === undefined) return handedIn(args, ctx) > 0;
    if (global === "Reflect.apply" ? unreadList(args[2], ctx) : name === "apply" && unreadList(args[1], ctx)) return true;
    // A constructor given as the `this` may return the object the values are put on (`Array.of.call(make, f)`).
    if ((name === "call" || name === "apply") && args.length > 1 && localFunction(args[0]!, ctx) && handedIn(args.slice(1), ctx) > 0) return true;
    // The function `.bind` makes gets the arguments of its own calls after the bound ones.
    if (name === "bind") {
      if (handedIn(args.slice(1), ctx) > 0) return true;
      // `[].reduce.bind(list)(callback)`: the callback gets two of the list's elements together.
      const bound = unwrap(callee.object);
      const taken =
        globalName(bound, ctx.scopes) ?? aliasedGlobalName(bound, ctx.scopes) ?? (bound.type === "MemberExpression" ? staticPropertyName(bound) : undefined);
      if (taken !== undefined && PAIR_CALLBACKS.has(taken.slice(taken.lastIndexOf(".") + 1)) && handedIn(args, ctx) > 0) return true;
    }
    // The callback gets two of the list's elements together.
    if (PAIR_CALLBACKS.has(name) && handedIn(args.slice(0, 1), ctx) > 0) return true;
    const run = name === "call" ? unwrap(callee.object) : undefined;
    const method = run?.type === "MemberExpression" ? staticPropertyName(run) : undefined;
    const known = run !== undefined && ownedByArray(run, ctx);
    // A copy of the arguments (`Array.prototype.slice.call(arguments)`): they are the list, not two values.
    const first = args[0] && unwrap(args[0]);
    if (known && args.length === 1 && first?.type === "Identifier" && first.name === "arguments") return false;
    // A callback whose `this` is read (see `noteCall`) gets an element, its index and the list, never the `this`.
    let together: readonly AnyNode[] = args;
    if (global === "Reflect.apply" || global === "Array.from" || !args.every((a) => a.type !== "SpreadElement")) together = args;
    else if (known && method !== undefined && THIS_CALLBACKS.has(method) && args.length === 3) together = [args[0]!, args[2]!];
    else if (THIS_CALLBACKS.has(name) && args.length === 2 && isArray(callee.object, ctx)) together = args.slice(1);
    return handedIn(together, ctx) > 1;
  };
  /** A method of the array prototype or of an array literal (`Array.prototype.map`, `[].slice`). */
  const ownedByArray = (method: AnyNode, ctx: WalkContext): boolean => {
    if (method.type !== "MemberExpression") return false;
    const holder = unwrap(method.object);
    return holder.type === "ArrayExpression" || globalName(holder, ctx.scopes) === "Array.prototype";
  };
  /** An array literal, or a variable that holds only array literals. */
  const arrayHeld = new Map<Binding, boolean>();
  const isArray = (expr: AnyNode, ctx: WalkContext): boolean => {
    const n = unwrap(expr);
    if (n.type === "ArrayExpression") return true;
    const binding = n.type === "Identifier" ? ctx.binding(n) : undefined;
    if (!binding) return false;
    let held = arrayHeld.get(binding);
    if (held === undefined) {
      held =
        binding.definitions.length > 0 &&
        binding.definitions.every((d) => (d.kind === "init" || d.kind === "assign") && d.value !== undefined && unwrap(d.value).type === "ArrayExpression");
      arrayHeld.set(binding, held);
    }
    return held;
  };
  /**
   * The script changes a prototype, or stores a value on something other than a list or an object it
   * writes: called as a member of a record, a function runs with that record as its `this`.
   */
  let stored = false;
  const isCallee = (node: AnyNode, parent: AnyNode | undefined): boolean =>
    (parent?.type === "CallExpression" || parent?.type === "NewExpression") && parent.callee === node;
  /**
   * Whether `Symbol` or `Array` is used for more than a named member, a call or a comparison. A list made
   * by `Array.from` or `Array.of` run with another `this`, or by a list whose `species` the script chooses,
   * is what a function of the script's choice returns, one from outside it too, which may be a record.
   */
  const builtinTaken = (node: AnyNode, parent: AnyNode | undefined): boolean =>
    !(
      isCallee(node, parent) ||
      parent?.type === "BinaryExpression" ||
      (parent?.type === "MemberExpression" && parent.object === node && staticPropertyName(parent) !== undefined)
    );
  const noteStored = (node: MemberExpression, ctx: WalkContext): void => {
    if (stored) return;
    const parent = ctx.parent;
    const name = staticPropertyName(node);
    if (
      name === "getPrototypeOf" ||
      name === "species" ||
      // An array method makes its list with the `constructor` of the list it runs on.
      name === "constructor" ||
      ((name === "Symbol" || name === "Array") && builtinTaken(node, parent)) ||
      ((name === "from" || name === "of") && !isCallee(node, parent) && /(?:^|\.)Array\.\w+$/.test(globalName(node, ctx.scopes) ?? "")) ||
      (name === "prototype" &&
        !(parent?.type === "MemberExpression" && parent.object === node && !isWritten(parent, ctx.ancestors.at(-2), ctx.ancestors.at(-3))))
    ) {
      stored = true;
      return;
    }
    if (!isWritten(node, parent, ctx.ancestors.at(-2))) return;
    const owner = unwrap(node.object);
    const values = ctx.valueOf(owner);
    stored = owner.type === "MemberExpression" || values.length === 0 || values.some((v) => v.kind !== "Plain");
    if (!stored && name === undefined) {
      // The key may be `constructor` or a list's species.
      if (parent?.type === "AssignmentExpression" && /^(?:|\|\||&&|\?\?)=$/.test(parent.operator)) noteReturn(parent.right, ctx);
      else stored = parent?.type !== "UpdateExpression" && parent?.type !== "AssignmentExpression";
    }
  };
  /** The same for a member of an object or a field of a class as the script writes it. */
  const noteKey = (node: Extract<AnyNode, { type: "Property" | "PropertyDefinition" }>, ctx: WalkContext): void => {
    if (stored || !node.value || ctx.parent?.type === "ObjectPattern") return;
    const { key } = node;
    const name = !node.computed && key.type === "Identifier" ? key.name : key.type === "Literal" ? String(key.value) : ctx.values.stringOf(key);
    if (name === "constructor") stored = true;
    else if (name === undefined) noteReturn(node.value, ctx);
  };
  /** The names a class field or `Object.fromEntries` may give a function of the script's choice; undefined for any name. */
  const readOwnNames = (ctx: WalkContext): ReadonlySet<string> | undefined => {
    const names = new Set<string>();
    const root = ctx.scopes.program.node;
    if (!root) return undefined;
    const tree = treeNodes(root);
    for (const [at, node] of tree.nodes.entries()) {
      const parent = tree.nodes[tree.parents[at]!];
      if (node.type === "PropertyDefinition" && node.value) {
        const { key } = node;
        const name = node.computed ? ctx.values.stringOf(key) : key.type === "Identifier" ? key.name : key.type === "Literal" ? String(key.value) : "";
        if (name === undefined) return undefined;
        names.add(name);
      } else if (node.type === "MemberExpression" && staticPropertyName(node) === "fromEntries") return undefined;
      // `Object` kept, or asked for a member the analyzer cannot name, may be `Object.fromEntries` too.
      else if (node.type === "Identifier" && node.name === "Object" && !(parent?.type === "MemberExpression" && staticPropertyName(parent) !== undefined))
        return undefined;
    }
    return names;
  };
  let ownNames: { readonly names: ReadonlySet<string> | undefined } | undefined;
  /** Whether an object of the script's may hold a function of its choice under `name`. */
  const mayBeOwn = (name: string, ctx: WalkContext): boolean => {
    const writes = scriptWrites(ctx);
    if (writes.anyUnnamed || writes.writers || writes.members.has(name)) return true;
    ownNames ??= { names: readOwnNames(ctx) };
    return ownNames.names?.has(name) !== false;
  };
  /**
   * A value that is no record, though the analyzer cannot type it: a copy a list's own `slice` makes
   * (`[].slice.call(arguments)`), a text or a number, or a field of a record. A text method counts by its
   * name, except where the script may put a function of its own under it.
   */
  const noRecord = (node: AnyNode, ctx: WalkContext): boolean => {
    if (node.type === "MemberExpression") {
      const on = ctx.valueOf(node.object);
      return staticPropertyName(node) !== undefined && on.length > 0 && on.every((v) => v.kind === "GR");
    }
    if (node.type !== "CallExpression") return false;
    const callee = unwrap(node.callee);
    if (callee.type !== "MemberExpression") return ["String", "Number", "Boolean"].includes(globalName(callee, ctx.scopes) ?? "");
    const name = staticPropertyName(callee);
    const run = name === "call" ? unwrap(callee.object) : undefined;
    if (run?.type === "MemberExpression") return staticPropertyName(run) === "slice" && ownedByArray(run, ctx);
    return name !== undefined && TEXT_METHODS.has(name) && !mayBeOwn(name, ctx);
  };
  /**
   * Whether a function, or a value kept under a key the analyzer cannot read, may give a record the
   * script never names: some value the expression chooses is one the analyzer cannot type. Every kind of
   * expression counts but those that make a value of their own.
   */
  const noteReturn = (returned: AnyNode, ctx: WalkContext): void => {
    const left: AnyNode[] = [returned];
    while (!stored && left.length > 0) {
      const node = unwrap(left.pop()!);
      switch (node.type) {
        case "LogicalExpression":
          left.push(node.left, node.right);
          break;
        case "ConditionalExpression":
          left.push(node.consequent, node.alternate);
          break;
        case "SequenceExpression":
          left.push(node.expressions.at(-1)!);
          break;
        case "AssignmentExpression":
          if (node.operator === "=") left.push(node.right);
          else if (/^(?:\|\||&&|\?\?)=$/.test(node.operator)) left.push(node.left, node.right);
          break;
        case "AwaitExpression":
          left.push(node.argument);
          break;
        case "Literal":
        case "TemplateLiteral":
        case "UnaryExpression":
        case "UpdateExpression":
        case "BinaryExpression":
        case "ArrayExpression":
        case "ObjectExpression":
        case "FunctionExpression":
        case "ArrowFunctionExpression":
        case "ClassExpression":
        // What a call runs on, no value of its own: a record comes there by a way that counts already.
        case "ThisExpression":
          break;
        default: {
          if (node.type === "Identifier" && !ctx.binding(node) && ["undefined", "NaN", "Infinity", "arguments"].includes(node.name)) break;
          // `throw new Error(…)`.
          if (node.type === "NewExpression" && BUILT_IN_ERRORS.has(globalName(unwrap(node.callee), ctx.scopes) ?? "")) break;
          const values = ctx.valueOf(node);
          stored = !localFunction(node, ctx) && !noRecord(node, ctx) && (values.length === 0 || values.some((v) => v.kind !== "Str" && v.kind !== "Plain"));
        }
      }
    }
  };
  /**
   * The script hands a record on as a value: given to a call, returned, kept in a list or an object, thrown,
   * taken apart, chosen. A record that is only made, kept in a variable of its own and asked for its members
   * is the `this` of no other call, whatever code the script holds. What a function returns is read by
   * {@link noteReturn}.
   */
  const noteEscape = (node: AnyNode, ctx: WalkContext): void => {
    if (stored) return;
    const parent = ctx.parent;
    let at: AnyNode = node;
    let above = 0;
    let outer = parent;
    while (outer?.type === "ChainExpression" || outer?.type === "ParenthesizedExpression") {
      at = outer;
      outer = ctx.ancestors.at(-2 - above);
      above++;
    }
    switch (outer?.type) {
      case undefined:
      case "ExpressionStatement":
        return;
      case "MemberExpression":
        if (outer.object === at) return;
        break;
      case "VariableDeclarator":
        if (outer.id === at || outer.id.type === "Identifier") return;
        break;
      case "AssignmentExpression":
        if (outer.left === at) return;
        if (outer.left.type === "Identifier" && ctx.ancestors.at(-2 - above)?.type === "ExpressionStatement") return;
        break;
      case "BinaryExpression":
        // `gr instanceof C` gives the record to `C[Symbol.hasInstance]`, which a class of the script's may write.
        if (outer.operator !== "instanceof" || outer.left !== at || globalName(unwrap(outer.right), ctx.scopes) !== undefined) return;
        break;
      case "UnaryExpression":
      case "IfStatement":
      case "WhileStatement":
      case "DoWhileStatement":
      case "TemplateLiteral":
        return;
      case "Property":
        // A key that is no value.
        if (outer.key === at && !outer.shorthand && !outer.computed) return;
        break;
      default:
    }
    stored = ctx.valueOf(node).some((v) => v.kind === "GR");
  };
  /**
   * The object of a variable that a call let pass has as its `this` may be filled or changed: the
   * variable is used for more than reading a member and that one call, or the call may run twice.
   */
  const literalFilled = (ctx: FinishContext): boolean => {
    const places = new Set<AnyNode>();
    for (const given of literalGiven.values()) {
      const [only] = given;
      if (given.length > 1 || only!.looped || (only!.fn.type !== "Program" && calls.repeats(only!.fn, ctx))) return true;
      places.add(only!.at);
    }
    const names = new Set<AnyNode>();
    for (const [binding, held] of literalHeld) if (held) for (const name of binding.references) if (!places.has(name)) names.add(name);
    const root = ctx.scopes.program.node;
    if (names.size === 0 || !root) return false;
    const tree = treeNodes(root);
    return tree.nodes.some((node, at) => {
      if (!names.has(node)) return false;
      const parent = tree.nodes[tree.parents[at]!];
      if (parent?.type === "VariableDeclarator") return parent.id !== node;
      if (parent?.type === "AssignmentExpression" && parent.left === node) return tree.nodes[tree.parents[tree.parents[at]!]!]?.type !== "ExpressionStatement";
      if (parent?.type !== "MemberExpression" || parent.object !== node || staticPropertyName(parent) === undefined) return true;
      const above = tree.parents[tree.parents[at]!]!;
      const outer = tree.nodes[above];
      return (
        isWritten(parent, outer, tree.nodes[tree.parents[above]!]) ||
        (outer?.type === "CallExpression" && outer.callee === parent) ||
        outer?.type === "TaggedTemplateExpression"
      );
    });
  };
  /**
   * True when code of the script may give a call whose `this` is no record as written one: it hands a
   * record on with another value, stores a function on a record, changes a prototype, or writes
   * members the analyzer cannot name.
   */
  const recordMayReachThis = (ctx: FinishContext): boolean => {
    if (!bareThis) return false;
    if (handed || stored) return true;
    const writes = scriptWrites(ctx);
    if (
      writes.withs ||
      writes.evals ||
      writes.globalHanded ||
      writes.unnamed ||
      writes.writers ||
      writes.names.has("__proto__") ||
      writes.names.has("prototype") ||
      writes.names.has("getPrototypeOf")
    )
      return true;
    if (!literalThis) return false;
    if (writes.anyUnnamed || [...literalHeld].some(([binding, held]) => held && (writes.members.has(binding.name) || writes.on.has(binding.name)))) return true;
    return literalFilled(ctx);
  };
  /**
   * The script has a write the analyzer cannot rule out, beside the writes it records (FIX-095
   * review round 2): a call the write rule's catalogue counts as a write (a template's tag is
   * called too, FIX-070), or as code it cannot read (`eval` and the like); or a call that runs a value the analyzer cannot resolve with a `this` of
   * its choosing, which may run a record's method taken under a key it cannot read: `.call`,
   * `.apply` or `.bind` of such a value, `Reflect.apply` of one, or an array's element callback
   * given one and a `this` (`list.forEach(f, gr)`). A `this` that is no record as written counts
   * only where a record may reach it all the same ({@link thisMayBeRecord}, {@link recordMayReachThis}).
   */
  let writing = false;
  const noteCall = (node: CallNode, ctx: WalkContext): void => {
    if (writing) return;
    if (effectsAt(node, ctx).some((m) => m.entry.rule !== null && (m.entry.rule.startsWith("WRITE-") || m.entry.rule.startsWith("EXEC-")))) {
      writing = true;
      return;
    }
    handed ||= handsOn(node, ctx);
    if (node.type !== "CallExpression") return;
    const callee = unwrap(node.callee);
    if (callee.type !== "MemberExpression") return;
    const global = globalName(callee, ctx.scopes) ?? aliasedGlobalName(callee, ctx.scopes);
    const name = staticPropertyName(callee);
    const [first, second, third] = node.arguments;
    const callback = global === "Reflect.apply" ? first : global === "Array.from" ? second : name !== undefined && THIS_CALLBACKS.has(name) ? first : undefined;
    const given = global === "Reflect.apply" || node.arguments.length >= (global === "Array.from" ? 3 : 2);
    // An array method run by `.call` or `.apply` with a `this` for its callback (`Array.prototype.forEach.call(list, f, gr)`, FIX-120).
    const run = name === "call" || name === "apply" ? unwrap(callee.object) : undefined;
    const method = run?.type === "MemberExpression" ? staticPropertyName(run) : undefined;
    if (method !== undefined && THIS_CALLBACKS.has(method)) {
      const list = second && second.type !== "SpreadElement" ? unwrap(second) : undefined;
      const rest = name === "call" ? node.arguments.slice(1) : list?.type === "ArrayExpression" ? list.elements : undefined;
      const [fn, self] = rest ?? [];
      writing =
        !rest ||
        rest.some((a) => a === null || a.type === "SpreadElement") ||
        (rest.length >= 2 && unresolved(fn!, ctx) && mayBeFunction(fn!, ctx) && thisMayBeRecord(self, ctx));
      // Another object's member of that name may be any function.
      if (!ownedByArray(run!, ctx)) writing ||= unresolved(callee.object, ctx) && thisMayBeRecord(first, ctx);
      return;
    }
    if (callback && given) {
      // A spread gives arguments the analyzer does not see, the `this` too.
      const spread = node.arguments.some((a) => a.type === "SpreadElement");
      writing =
        callback.type === "SpreadElement" ||
        (unresolved(callback, ctx) && mayBeFunction(callback, ctx) && (spread || thisMayBeRecord(global === "Array.from" ? third : second, ctx)));
    } else if ((global === undefined || global.startsWith("Function.")) && (name === "call" || name === "apply" || name === "bind"))
      writing = unresolved(callee.object, ctx) && (first?.type === "SpreadElement" || thisMayBeRecord(first, ctx, node.arguments.slice(1)));
  };

  /** The function a callback argument names: a function written in place, or a variable that holds only one. */
  const callbackOf = (arg: AnyNode, ctx: WalkContext): AnyNode | undefined => {
    const n = unwrap(arg);
    if (isFunction(n)) return n;
    if (n.type !== "Identifier") return undefined;
    const definitions = ctx.binding(n)?.definitions ?? [];
    const only = definitions.length === 1 ? definitions[0] : undefined;
    if (only?.kind === "function") return only.node;
    return only?.kind === "init" && only.value && isFunction(only.value) ? only.value : undefined;
  };

  /**
   * True when `expr` is a GlideQuery's Optional: the result of `selectOne()`, `get()` and the like
   * on a GlideQuery (a stream's `find()`), of an Optional's `map` or `filter`, or a variable that
   * holds only such. Anything else may be a stream (fail closed).
   */
  const optional = (expr: AnyNode, ctx: WalkContext, depth = 0): boolean => {
    if (depth > MAX_RECORD_STEPS) return false;
    const n = unwrap(expr);
    if (n.type === "Identifier") {
      const definitions = ctx.binding(n)?.definitions ?? [];
      return (
        definitions.length > 0 &&
        definitions.every((d) => (d.kind === "init" || d.kind === "assign") && d.value !== undefined && optional(d.value, ctx, depth + 1))
      );
    }
    if (n.type !== "CallExpression") return false;
    const callee = unwrap(n.callee);
    const name = callee.type === "MemberExpression" ? staticPropertyName(callee) : undefined;
    if (callee.type !== "MemberExpression" || name === undefined) return false;
    if (OPTIONAL_RESULTS.has(name)) return ctx.valueOf(callee.object).every((v) => v.kind === "GQ");
    return OPTIONAL_KEEPS.has(name) && optional(callee.object, ctx, depth + 1);
  };

  /** False only for an argument no call can run: text, a number, a literal array or object. A value the analyzer cannot type may be a function. */
  const mayBeFunction = (arg: AnyNode, ctx: WalkContext): boolean => {
    const n = unwrap(arg);
    if (n.type === "Literal" || n.type === "TemplateLiteral" || n.type === "ArrayExpression" || n.type === "ObjectExpression") return false;
    const values = ctx.valueOf(n);
    return values.length === 0 || values.some((v) => v.kind !== "Str" && v.kind !== "Plain");
  };

  /**
   * A step of `record` to its next row: every loop of its own function around it steps through the
   * rows (not the innermost only: a write in an outer one runs per row too, FIX-095 review), and so
   * does that function, whether a loop of its own is around the step or not: each call steps the
   * record again, so a loop around a call of it steps through the rows (review round 2).
   */
  const noteStep = (record: AnyNode | undefined, ctx: WalkContext): void => {
    const fn = ctx.fn.node;
    for (const loop of ctx.loops) if (loop.fn.node === fn) iterations.push({ record, kind: "loop", node: loop.node, fn });
    if (fn.type !== "Program") iterations.push({ record, kind: "fn", node: fn, fn });
  };

  /**
   * A write method, a step, a stream's per-row method or the wrapper's update helper taken without
   * a call (`var f = gr.deleteMultiple`, `gr.next.call(gr)`, `Reflect.apply(s.forEach, s, [fn])`,
   * `Reflect.get(gr, 'next')`, a tag, destructuring) may run anywhere, any number of times: a write
   * counts as a bulk write of its record, `next` and a stream's `forEach` and the like as a step the
   * analyzer cannot place, and `mustUpdate` (of A4S, or of a value it cannot type, as the write rule
   * counts it) as a bulk write of a record it cannot tell (FIX-095 reviews). `name` is undefined for
   * a key the analyzer cannot read: on A4S the update helper, on a typed record a possible write
   * (`maybe`); `object`, for a pattern whose value it cannot see (a parameter's), any record.
   */
  const takenMethod = (name: string | undefined, object: AnyNode | undefined, at: AnyNode, ctx: WalkContext): void => {
    const a4s = object !== undefined && (globalName(object, ctx.scopes) ?? aliasedGlobalName(object, ctx.scopes)) === "A4S";
    const untyped = object === undefined || ctx.valueOf(object).some(isUntyped);
    if (a4s ? name === undefined || name === "mustUpdate" : name === "mustUpdate" && untyped) {
      noteWrite(ctx, { what: "A4S.mustUpdate()", bulk: true, unread: true, record: undefined, start: at.start, at });
      return;
    }
    if (a4s || name === "mustUpdate") return;
    if (name !== undefined && ROW_CALLBACKS.has(name)) {
      const stream = object === undefined || ctx.valueOf(object).some((v) => v.kind === "GQ" || isUntyped(v));
      if (stream && !(object && optional(object, ctx))) iterations.push({ record: object, kind: "unplaced", node: at, fn: ctx.fn.node });
      return;
    }
    if (object !== undefined && !(name === undefined ? ctx.valueOf(object).some((v) => v.kind === "GR" || v.kind === "GQ") : mayBeRecord(object, ctx))) return;
    if (name !== undefined && STEPS.has(name)) iterations.push({ record: object, kind: "unplaced", node: at, fn: ctx.fn.node });
    else
      noteWrite(ctx, {
        what: name === undefined ? `${(object && sourceName(object)) || "a record"}[…]()` : `${name}()`,
        bulk: true,
        unread: true,
        ...(name === undefined && object !== undefined ? { maybe: true } : {}),
        record: object,
        start: at.start,
        at,
      });
  };
  const TAKEN: ReadonlySet<string> = new Set([...BULK_WRITES, ...ROW_WRITES, ...STEPS, ...ROW_CALLBACKS, "mustUpdate"]);

  const reachCall = (node: CallExpression, ctx: WalkContext): void => {
    noteCall(node, ctx);
    reachMade(node, ctx);
    const callee = unwrap(node.callee);
    if (callee.type !== "MemberExpression") return;
    const record = unwrap(callee.object);
    const name = staticPropertyName(callee) ?? (callee.computed ? ctx.values.stringOf(callee.property) : undefined);
    // `Reflect.get(o, key)` takes a member as `o[key]` does (review round 2).
    if ((globalName(callee, ctx.scopes) ?? aliasedGlobalName(callee, ctx.scopes)) === "Reflect.get") {
      const [target, key] = node.arguments;
      if (!target || target.type === "SpreadElement" || valueFlow(node, ctx.ancestors) === undefined) return;
      const taken = key && key.type !== "SpreadElement" ? ctx.values.stringOf(key) : undefined;
      if (taken === undefined || TAKEN.has(taken)) takenMethod(taken, unwrap(target), node, ctx);
      return;
    }
    if (name === undefined) {
      // A method called by a name the analyzer cannot read may be any write of its record; one of
      // several names it reads is a write only if one of them is.
      const named = ctx.valueOf(callee.property);
      if (callee.computed && named.length > 0 && named.every((v) => v.kind === "Str" && !TAKEN.has(v.value))) return;
      if (callee.computed && mayBeRecord(record, ctx))
        noteWrite(ctx, {
          what: `${sourceName(record) || "a record"}[…]()`,
          bulk: true,
          unread: true,
          record,
          start: node.start,
          at: callee.property,
        });
      return;
    }
    // A GlideQuery stream, or a value the analyzer cannot type, calls the function given to it once
    // per row (`select(…).forEach(fn)`); an Optional, once at most. One it cannot resolve to a
    // function (`fn.bind(this)`, `obj.method`, a factory's result, `a ? f : g`, `list[i]`, a
    // spread) is a step it cannot place.
    if ((ROW_CALLBACKS.has(name) || name === "ifPresent") && optional(record, ctx)) {
      for (const arg of node.arguments) if (isFunction(unwrap(arg))) onceRun.set(unwrap(arg), { fn: ctx.fn.node, looped: ctx.loops.length > 0 });
      return;
    }
    if (ROW_CALLBACKS.has(name) && ctx.valueOf(record).some((v) => v.kind === "GQ" || isUntyped(v))) {
      for (const arg of node.arguments) {
        const fn = arg.type === "SpreadElement" ? undefined : callbackOf(arg, ctx);
        if (fn) iterations.push({ record, kind: "callback", node: fn, fn: ctx.fn.node });
        else if (arg.type === "SpreadElement" || mayBeFunction(arg, ctx)) iterations.push({ record, kind: "unplaced", node, fn: ctx.fn.node });
      }
      return;
    }
    if (STEPS.has(name)) {
      if (mayBeRecord(record, ctx)) noteStep(record, ctx);
      return;
    }
    // The wrapper's update helper: on A4S, or on a value the analyzer cannot type, which the write
    // rule's catalogue counts as A4S's (B-227; review round 2).
    const a4s = (globalName(record, ctx.scopes) ?? aliasedGlobalName(record, ctx.scopes)) === "A4S";
    const helper = name === "mustUpdate" && (a4s || ctx.valueOf(record).some(isUntyped));
    if (!BULK_WRITES.has(name) && !ROW_WRITES.has(name) && !helper) return;
    // The write rule's catalogue decides whether the call writes, on a typed or an untyped receiver.
    const matches = effectsAt(node, ctx).filter(
      (m) =>
        m.entry.kind === "method" &&
        (m.entry.rule === "WRITE-BULK" || (m.entry.rule === "WRITE-DML" && (ROW_WRITES.has(m.entry.method) || (helper && m.entry.method === "mustUpdate")))),
    );
    if (!matches.length) return;
    const arg = node.arguments[0];
    noteWrite(ctx, {
      ...(name === "insertOrUpdate" ? { selects: node.arguments } : {}),
      what: helper ? `${a4s ? "A4S" : sourceName(record) || "a value"}.mustUpdate()` : `${name}()`,
      bulk: matches.some((m) => m.entry.rule === "WRITE-BULK"),
      unread: false,
      record: helper ? (arg && arg.type !== "SpreadElement" ? arg : undefined) : record,
      start: node.start,
      at: callee.property,
    });
  };

  // A GlideMultipleUpdate or GlideMultipleDelete writes every row its conditions select (FIX-120).
  // So does one made without `new`, or under a name the value model does not type (FIX-198).
  const reachMade = (node: NewExpression | CallNode, ctx: WalkContext): void => {
    const name =
      multipleMade(node, ctx)?.cls ??
      (node.type === "NewExpression"
        ? ctx
            .valueOf(node)
            .map(multipleName)
            .find((n) => n !== undefined)
        : undefined);
    if (name !== undefined) noteWrite(ctx, { what: name, bulk: true, unread: false, record: node, start: node.start, at: node });
  };

  // A record's member under a name the analyzer cannot read, used as a tag, is called with the record as `this` (FIX-120).
  const reachTag = (node: TaggedTemplateExpression, ctx: WalkContext): void => {
    const tag = unwrap(node.tag);
    if (tag.type !== "MemberExpression" || !tag.computed || ctx.values.stringOf(tag.property) !== undefined || !mayBeRecord(tag.object, ctx)) return;
    noteWrite(ctx, {
      what: `${sourceName(tag.object) || "a record"}[…]()`,
      bulk: true,
      unread: true,
      record: unwrap(tag.object),
      start: node.start,
      at: tag.property,
    });
  };

  // A write method, a step or the wrapper's update helper taken without a call, or a member taken
  // under a key the analyzer cannot read: see takenMethod.
  const reachMember = (node: MemberExpression, ctx: WalkContext): void => {
    const name = staticPropertyName(node) ?? (node.computed ? ctx.values.stringOf(node.property) : undefined);
    if (name === undefined ? !node.computed : !TAKEN.has(name)) return;
    if (valueFlow(node, ctx.ancestors) === undefined) return;
    takenMethod(name, unwrap(node.object), node.property, ctx);
  };

  // The same taken by destructuring a record or A4S: `var { deleteRecord, next } = gr`. A pattern
  // whose value the analyzer cannot see (a parameter's, a nested one) may take them from any record.
  const reachPattern = (node: ObjectPattern, ctx: WalkContext): void => {
    const parent = ctx.parent;
    const source =
      parent?.type === "VariableDeclarator" && parent.id === node
        ? parent.init
        : parent?.type === "AssignmentExpression" && parent.left === node
          ? parent.right
          : undefined;
    for (const property of node.properties) {
      if (property.type !== "Property") continue;
      const key = property.key;
      const name = property.computed
        ? ctx.values.stringOf(key)
        : key.type === "Identifier"
          ? key.name
          : key.type === "Literal" && (typeof key.value === "string" || typeof key.value === "number")
            ? String(key.value)
            : undefined;
      if (name === undefined ? property.computed : TAKEN.has(name)) takenMethod(name, source ? unwrap(source) : undefined, property, ctx);
    }
  };

  const own: WalkRule = {
    name: "kb",
    enter: {
      CallExpression: visitCall,
      NewExpression: visitNew,
      // `` A4S.table`incident` `` is A4S.table('incident') (FIX-108), in every form of the helper (FIX-142).
      TaggedTemplateExpression(node, ctx) {
        if (node.quasi.expressions.length > 0 || !helperCall(node, ctx)) madeTable(node, ctx);
      },
      MemberExpression: visitMember,
    },
    finish(ctx) {
      const reported = new Set<string>();
      const report = (
        rule: string,
        use: Use,
        message: string,
        more: {
          suggestions?: string[];
          fix?: string;
          confidence?: Confidence;
          binding?: number | string;
          schemaRef?: PolicyFinding["schemaRef"];
          /** `block`: blocks whatever the flags (B-253); `warn`: a warning that --write refuses (FIX-008, FIX-095). Nothing lowers either. */
          certain?: "block" | "warn";
          /** A label or a display value written as the stored value (B-029): the policy refuses it in write mode on current knowledge. */
          writtenValue?: true;
        } = {},
      ): void => {
        const line = use.node.loc!.start.line;
        const column = use.node.loc!.start.column + 1;
        const key = `${rule}\u0000${line}\u0000${message}`;
        if (reported.has(key)) return;
        reported.add(key);
        const finding: PolicyFinding = { rule, action: "warn", resolve: "fix", line, column, snippet: ctx.source?.snippet(line, column) ?? "", message };
        if (more.fix) finding.fix = more.fix;
        if (more.suggestions?.length) finding.suggestions = more.suggestions;
        if (more.confidence) finding.confidence = more.confidence;
        if (more.binding !== undefined) finding.binding = more.binding;
        if (more.schemaRef) finding.schemaRef = more.schemaRef;
        if (more.writtenValue) finding.writtenValue = true;
        if (more.certain) {
          if (more.certain === "block") finding.action = "block";
          finding.certain = true;
        }
        ctx.report(finding);
      };

      const consequence = (role: Role): string =>
        role === "filter"
          ? " The platform ignores a condition on an unknown field, so the query may match every row."
          : role === "write"
            ? " The platform ignores a write to an unknown field."
            : "";

      // FIX-008: a field written as its label, or with capitals or spaces, in a filter or
      // write-target position. No field has such a name, so the miss is certain, with or without
      // knowledge: neither stale knowledge, a comment, a guard nor --force lowers it. With
      // knowledge, `meant` is what the record's table has: the field whose label it is, the field
      // it is in lower case, or a did-you-mean. FIX-034: the same in a read position and in an
      // encoded query (KB-ENCODED-QUERY). A name the wrapper can check (`Priority`) is asserted on
      // that table in write mode only (verdict.ts), so a read with one warns and runs.
      const reportLabel = (use: FieldUse, at: number, meant?: { table: string; names: string[]; how: "label" | "case" | "near" }): void => {
        const segments = use.path.split(".");
        const segment = segments[at] ?? "";
        const prefix = segments.slice(0, at).join(".");
        const names = meant?.names ?? [];
        const suggestions = names.map((name) => (prefix ? `${prefix}.${name}` : name));
        const full = names.map((name) => `${meant?.table}.${name}`);
        const means =
          !full.length || meant?.how === "near"
            ? ""
            : meant?.how === "label"
              ? ` It is the label of ${full.join(", ")}.`
              : ` In lower case it is ${full.join(", ")}.`;
        report(
          use.encoded ? "KB-ENCODED-QUERY" : "KB-UNKNOWN-FIELD",
          use,
          `${use.how}: '${segment}' is not a field name: field names have only lower-case letters, digits and _.${means}${consequence(use.role)}`,
          {
            ...(suggestions.length ? { suggestions } : {}),
            fix: !suggestions.length
              ? "Use the field's name (lower-case letters, digits and _), not its label."
              : meant?.how === "near"
                ? `Did you mean ${suggestions.join(" or ")}? Check with ai-4-snow kb table ${meant.table}.`
                : `Use ${suggestions.join(" or ")}.`,
            ...(use.binding !== undefined ? { binding: use.binding } : {}),
            ...(meant ? { schemaRef: { table: meant.table, field: segment, suggestions: full } } : {}),
            certain: "warn",
          },
        );
      };
      const reportLabels = (meaning?: (table: string, use: FieldUse, at: number) => Parameters<typeof reportLabel>[2]): void => {
        for (const use of fieldUses) {
          // A member read with capitals may be a method reference (FIX-010).
          const at = use.caseOnly ? undefined : labelAt(use.path);
          if (at === undefined) continue;
          // A record whose table is not a literal has no table to say what the label means.
          if (meaning && use.tables.length) for (const table of use.tables) reportLabel(use, at, meaning(table, use, at));
          else reportLabel(use, at);
        }
      };
      const keysMemo = new Map<AnyNode, RecordKeys>();
      const keysOf = (node: AnyNode | undefined): RecordKeys => {
        if (!node) return "unknown";
        let keys = keysMemo.get(node);
        if (!keys) keysMemo.set(node, (keys = recordKeys(node, ctx, isAnother)));
        return keys;
      };
      /** `new M()` of a class of the script whose constructor may return, or whose prototype may be, a record. */
      const isAnother = (made: AnyNode): boolean =>
        made.type === "NewExpression" &&
        heldIn(made.callee, ctx) !== undefined &&
        ctx.valueOf(made).some((v) => v.kind === "Unknown") &&
        !reader.noRecord(made) &&
        !multipleMade(made, ctx);
      const reader = filters.reader(ctx, keysOf, calls, (n) => madeKey(n, ctx));
      // FIX-198: the objects GlideQuery writes that a variable holds, or a choice, a spread or an `Object.assign` gives.
      const judgedObjects = new Map<AnyNode, Set<string>>();
      for (const { given, method, tables, open } of heldWrites) {
        const objects = reader.written(given);
        for (const object of objects) {
          if (object === given) continue;
          let judged = judgedObjects.get(object);
          if (!judged) judgedObjects.set(object, (judged = new Set()));
          const write = [method, open, ...tables].join(" ");
          if (judged.has(write) || judged.size >= MAX_OBJECT_WRITES) continue;
          judged.add(write);
          // Of several objects put together, a later one may replace a value: only their names are judged.
          writtenKeys(object, method, tables, open, ctx, objects.length === 1);
        }
      }
      if (!knowledge) {
        reportLabels();
        // The labels of the conditions only the reader reads need no knowledge, where the script writes (FIX-198).
        if (writes.length === 0) return;
      }

      const { schema } = knowledge ?? NO_KNOWLEDGE;
      const built = schema.describe();
      // B-253: a name created after discover is not in the knowledge; the wrapper checks every
      // such name on the instance before the script's first line. --raw has no wrapper.
      const newer =
        ` It may be newer than knowledge build ${knowledge?.build ?? ""}` +
        (options.raw
          ? "; --raw cannot check it on the instance."
          : ": the run checks it on the instance before the script's first line and stops if it is missing.");
      // FIX-010: a name with capitals is no newer field, but a run in write mode checks it all the
      // same; a read is not stopped for it (FIX-034, schemaAssertions in verdict.ts).
      const lowerCase = options.raw
        ? " --raw cannot check it on the instance."
        : " In write mode the run checks it on the instance before the script's first line and stops if it is missing.";
      const touched = new Set(tableUses.map((u) => u.table).filter((t) => schema.hasTable(t)));

      // A table guard (isValid(), gs.tableExists()) proves only that the table exists: it never
      // turns off the checks of its fields (FIX-010); it exempts a table the knowledge lacks from
      // KB-UNKNOWN-TABLE on a run in read mode only (below, FIX-123).
      const checkable = (table: string): boolean => {
        const def = schema.table(table);
        return Boolean(def) && def!.kind === "table" && schema.fields(table).length > 0;
      };

      const resolve = (start: string, path: string, node: AnyNode): Resolution => {
        const segments = path.split(".");
        let table = start;
        for (let at = 0; at < segments.length; at++) {
          const segment = segments[at] ?? "";
          if (PSEUDO_FIELDS.has(segment) || segment.startsWith("ref_") || !checkable(table)) return { ok: true, table };
          const def = schema.field(table, segment);
          if (!def) {
            const guarded =
              guardedFields.covers(ctx.program, node, `${table}.${segment}`) ||
              guardedFields.covers(ctx.program, node, `${start}.${segments.slice(0, at + 1).join(".")}`);
            if (SYSTEM_FIELDS.has(segment) || guarded) return { ok: true, table };
            const lower = segment.toLowerCase();
            if (lower !== segment && (SYSTEM_FIELDS.has(lower) || schema.field(table, lower)))
              return { ok: false, child: false, table, segment, at, below: [], column: lower };
            const below = schema.definedBelow(table, segment);
            return { ok: false, child: below.length > 0, table, segment, at, below };
          }
          if (at === segments.length - 1) return { ok: true, table, field: def };
          if (def.type !== "reference" || !def.reference) return { ok: true, table };
          table = def.reference;
        }
        return { ok: true, table };
      };

      // FIX-095: the first write that reaches the rows of a negated condition's query (see the
      // module comment), or undefined; `doubt` where the analyzer cannot tell its record or step.
      const repeats = (w: WriteSite): boolean => w.looped || (w.fn.type !== "Program" && calls.repeats(w.fn, ctx));
      /** As `repeats`, with the function an Optional calls run once where it is given (FIX-120). */
      const runsAgain = (w: WriteSite): boolean => {
        if (w.looped) return true;
        let fn = w.fn;
        for (let once = onceRun.get(fn); once; once = onceRun.get(fn)) {
          if (once.looped) return true;
          fn = once.fn;
        }
        return fn.type !== "Program" && calls.repeats(fn, ctx);
      };
      /** Whether `w` runs once per row `step` steps to: `doubt` where the analyzer cannot place the step or the write. */
      const stepped = (step: Iteration, w: WriteSite): "yes" | "doubt" | undefined => {
        if (step.kind === "unplaced") return repeats(w) ? "doubt" : undefined;
        if (w.around.includes(step.node)) return step.kind !== "fn" || calls.repeats(step.node, ctx) ? "yes" : undefined;
        if (step.kind === "fn") {
          // A step in a helper: the write shares a loop with a call of the helper.
          const points = calls.pointsIn(step.node, w.fn, ctx);
          if (!points) return repeats(w) ? "doubt" : undefined;
          return points.some((p) => p.loops.some((loop) => w.around.includes(loop))) ? "yes" : undefined;
        }
        if (w.fn.type === "Program") return undefined;
        // The write's function runs inside the loop or the callback, directly or through others.
        const points = calls.pointsIn(w.fn, step.kind === "loop" ? step.fn : step.node, ctx);
        if (!points) return "doubt";
        return (step.kind === "loop" ? points.some((p) => p.loops.includes(step.node)) : points.length > 0) ? "yes" : undefined;
      };
      // A possible write (a member taken under a key the analyzer cannot read) counts only in a
      // script with a write the analyzer cannot rule out (see `writing`, and every write it
      // records). A script with none only reads, and keeps its verdict (review round 2), and a
      // table check of its own (FIX-123, below).
      const ruledIn = writing || recordMayReachThis(ctx) || writes.some((w) => !w.maybe);
      const reachMemo = new Map<string, Reach | undefined>();
      /** The first write of the record's own rows, or of rows its values select. */
      const ownReach = (record: AnyNode | undefined): Reach | undefined => {
        const mine = keysOf(record);
        const key = mine === "unknown" ? mine : [...mine].sort().join();
        if (!reachMemo.has(key)) reachMemo.set(key, firstReach(mine));
        return reachMemo.get(key);
      };
      /** A write of a query that got this one's conditions reaches what they select too. */
      const reachOf = (record: AnyNode | undefined): Reach | undefined => ownReach(record) ?? copiedTo(keysOf(record)).reach;
      /** The writes of one row (FIX-198). */
      interface RowWrites {
        /** The first of each record, through the calls of the write's function too. */
        readonly of: ReadonlyMap<string, WriteSite>;
        /** The first whose record is not followed to its end. */
        readonly anywhere: WriteSite | undefined;
        /** The first of such a record, or of one that is handed on. */
        readonly loose: WriteSite | undefined;
        /** The records handed on: an argument, a property, a return. */
        readonly handed: ReadonlySet<string>;
        /** The records the script steps through or writes. */
        readonly used: ReadonlySet<string>;
        /** The first write whose row is selected by a value read from each record's rows, where the analyzer follows it. */
        readonly byValue: () => ReadonlyMap<string, WriteSite>;
      }
      let rowWrites: RowWrites | undefined;
      const readRowWrites = (): RowWrites => {
        const handed = new Set(reader.handedOn().flatMap((node) => [...reader.records(node).keys]));
        const used = new Set<string>();
        for (const { record } of [...iterations, ...writes]) if (record) for (const key of reader.records(record).keys) used.add(key);
        const of = new Map<string, WriteSite>();
        let anywhere: WriteSite | undefined;
        let loose: WriteSite | undefined;
        for (const w of writes) {
          if (w.maybe || w.bulk || !w.record) continue;
          const { keys, open } = reader.records(w.record);
          for (const key of keys) if (!of.has(key)) of.set(key, w);
          if (open) anywhere ??= w;
          if (open || [...keys].some((key) => handed.has(key))) loose ??= w;
        }
        let values: Map<string, WriteSite> | undefined;
        const byValue = (): ReadonlyMap<string, WriteSite> => {
          if (values) return values;
          values = new Map();
          for (const w of writes) {
            const from = w.maybe ? [] : reader.sources(w.record, w.selects ?? []);
            if (from === "unknown") continue;
            for (const keys of from) if (keys !== "unknown") for (const key of keys) if (!values.has(key)) values.set(key, w);
          }
          return values;
        };
        return { of, anywhere, loose, handed, used, byValue };
      };
      /** The write of one row that a record's query finds: of the record itself, or of one the analyzer does not follow where either is handed on. */
      const rowReach = (record: AnyNode | undefined): Reach | undefined => {
        if (!record) return undefined;
        rowWrites ??= readRowWrites();
        const { of, anywhere, loose, handed, byValue } = rowWrites;
        const { keys, open } = reader.records(record);
        let found: WriteSite | undefined;
        for (const key of keys) found ??= of.get(key);
        const own = found !== undefined;
        if (!found && [...keys].some((key) => handed.has(key))) found = anywhere;
        if (!found && open) found = loose;
        for (const key of found ? [] : keys) found ??= byValue().get(key);
        return found && { what: found.what, line: found.line, start: found.start, row: false, doubt: !own, single: true };
      };
      /** The value a loose condition is on is a record: one the analyzer types reaches it, or the script steps through its rows or writes it. */
      const isRecord = (on: AnyNode | undefined): boolean => {
        if (!on) return false;
        const { keys, record } = reader.records(on);
        rowWrites ??= readRowWrites();
        return record || [...keys].some((key) => rowWrites!.used.has(key));
      };
      /** The tables of a record handed to the script's functions, where every call of them is followed; `null` for one that is not. */
      const rowTables = (on: AnyNode | undefined, tables: ReadonlyArray<string | null>): ReadonlyArray<string | null> => {
        if (!on || !tables.includes(null)) return tables;
        const held = reader.records(on);
        return held.record && !held.open && !held.tables.has(null) ? [...held.tables] : tables;
      };
      /** `isValidField(f)` succeeded on every way to this use of `f`, on each of the tables. */
      const guardedVariable = (node: AnyNode, tables: ReadonlyArray<string | null>): boolean => {
        const held = heldIn(node, ctx);
        const key = held && guardKeys.get(held);
        return (
          key !== undefined &&
          reader.isLocal(unwrap(node) as Identifier) &&
          tables.length > 0 &&
          tables.every((table) => table !== null && guardedFields.covers(ctx.program, node, `${table}.${key}`))
        );
      };
      /** The writes whose rows are selected by values from each record's rows, by record key; under `unknown`, by values the analyzer cannot follow. */
      let valueWrites: Map<string, WriteSite[]> | undefined;
      /** The writes a test on rows decides, and those of them where the analyzer cannot name the rows, or stopped at its step limit. */
      const decided: WriteSite[] = [];
      const undecided: WriteSite[] = [];
      const writesBy = (mine: RecordKeys): readonly WriteSite[] => {
        if (!valueWrites) {
          valueWrites = new Map();
          for (const w of writes) {
            if (w.maybe || !(w.bulk || runsAgain(w))) continue;
            const from = reader.sources(w.record, w.selects ?? []);
            const keys = new Set(from === "unknown" ? [from] : from.flatMap((of) => (of === "unknown" ? [of] : [...of])));
            // A test on a query's rows may choose the values, or whether a write of other rows runs, as well as a value of one does (FIX-253).
            const by = reader.deciders(w.record, w.selects ?? [], w.bulk || repeats(w) ? w.at : undefined);
            if (by === "unknown" || by.size > 0) decided.push(w);
            if (by === "unknown" || by.has("unknown")) undecided.push(w);
            for (const key of by === "unknown" ? [by] : by) keys.add(key);
            for (const key of keys) {
              const held = valueWrites.get(key);
              if (held) held.push(w);
              else valueWrites.set(key, [w]);
            }
          }
        }
        // Which rows a test reads is known by the test itself; a value's, only where the record's values are read at all.
        const read = reader.rowsRead(mine);
        if (mine === "unknown") return read ? [...valueWrites.values()].flat() : decided;
        return [...mine].flatMap((key) => valueWrites!.get(key) ?? []).concat(read ? (valueWrites.get("unknown") ?? []) : undecided);
      };
      /** The sites on a record that may be `mine`, without a look at every other record's. */
      const byRecord = <T extends { readonly record: AnyNode | undefined }>(sites: readonly T[]): ((mine: RecordKeys) => readonly T[]) => {
        const held = new Map<string, T[]>();
        for (const site of sites) {
          const keys = keysOf(site.record);
          for (const key of keys === "unknown" ? [keys] : keys) {
            const on = held.get(key);
            if (on) on.push(site);
            else held.set(key, [site]);
          }
        }
        return (mine) => (mine === "unknown" ? sites : [...new Set([...mine, "unknown"].flatMap((key) => held.get(key) ?? []))]);
      };
      let writesOn: ((mine: RecordKeys) => readonly WriteSite[]) | undefined;
      let stepsOn: ((mine: RecordKeys) => readonly Iteration[]) | undefined;
      const firstReach = (mine: RecordKeys): Reach | undefined => {
        let found: Reach | undefined;
        const counts = (w: WriteSite): boolean => !(found && found.start <= w.start) && !(w.maybe && !ruledIn);
        for (const w of (writesOn ??= byRecord(writes))(mine)) {
          if (!counts(w) || !(w.bulk || repeats(w))) continue;
          found = { what: w.what, line: w.line, start: w.start, row: !w.bulk, doubt: mine === "unknown" || keysOf(w.record) === "unknown" || w.unread };
        }
        const steps = (stepsOn ??= byRecord(iterations))(mine);
        for (const w of steps.length > 0 ? writes : []) {
          if (!counts(w)) continue;
          for (const step of steps) {
            const how = stepped(step, w);
            if (!how) continue;
            found = {
              what: w.what,
              line: w.line,
              start: w.start,
              row: true,
              doubt: how === "doubt" || mine === "unknown" || keysOf(step.record) === "unknown",
            };
            break;
          }
        }
        if (found) return found;
        // FIX-120: a write of other rows, selected by values that come, or may come, from this
        // query's rows (their sys_ids kept in a list and written after the loop).
        for (const w of writesBy(mine)) {
          if (found && found.start <= w.start) continue;
          found = { what: w.what, line: w.line, start: w.start, row: !w.bulk, doubt: true, values: true };
        }
        return found;
      };

      /**
       * What gets a record's conditions: `gr.addEncodedQuery(other.getEncodedQuery())`, and a
       * GlideQuery given to `where`; straight or through other copies. `reach` is the first write
       * that reaches what they select there, `tables` the tables of the records so written.
       */
      interface Copied {
        reach: Reach | undefined;
        tables: ReadonlySet<string | null>;
      }
      const NOT_COPIED: Copied = { reach: undefined, tables: new Set() };
      let copied: Map<string, Copied> | undefined;
      const copiedTo = (mine: RecordKeys): Copied => {
        copied ??= readCopies();
        const all = mine === "unknown" ? [] : [...mine].flatMap((key) => copied!.get(key) ?? []);
        return all.length > 1 ? all.reduce(joined) : (all[0] ?? NOT_COPIED);
      };
      /** Of two reaches the one held stays, and a table the analyzer cannot tell stands for all: what is held only grows. */
      const joined = (a: Copied, b: Copied): Copied => {
        const tables = new Set([...a.tables, ...b.tables]);
        return { reach: a.reach ?? b.reach, tables: tables.has(null) || tables.size > MAX_UNION ? new Set([null]) : tables };
      };
      /** Each record's, by its key, carried back from the records that get its conditions until nothing changes (queries may be copied in a circle). */
      const readCopies = (): Map<string, Copied> => {
        const from = new Map<string, Set<string>>();
        const out = new Map<string, Copied>();
        const changed: string[] = [];
        const add = (key: string, more: Copied): void => {
          const held = out.get(key) ?? NOT_COPIED;
          const next = joined(held, more);
          if (next.reach === held.reach && [...next.tables].every((t) => held.tables.has(t))) return;
          out.set(key, next);
          changed.push(key);
        };
        for (const use of filters.uses) {
          const given = use.kind === "nested" ? [use.inner] : use.kind === "query" && use.query ? (reader.query(use.query)?.copies ?? []) : [];
          if (given.length === 0) continue;
          const to = reader.origin(use.on);
          const reach = ownReach(to.record);
          const keys = keysOf(to.record);
          for (const key of given.map(keysOf).flatMap((of) => (of === "unknown" ? [] : [...of]))) {
            if (reach) add(key, { reach, tables: new Set(to.tables) });
            for (const target of keys === "unknown" ? [] : keys) from.set(target, (from.get(target) ?? new Set()).add(key));
          }
        }
        for (let key = changed.pop(); key !== undefined; key = changed.pop()) for (const source of from.get(key) ?? []) add(source, out.get(key)!);
        return out;
      };
      // FIX-095: a negated condition's value that its field cannot hold excludes nothing; on a
      // query the script writes in bulk, the finding is certain and says what the write reaches.
      // A value the knowledge does not prove void (one that may be a sys_id or a key after all, a
      // child table's or an inactive choice, a stored value in other letter case) is not proven to
      // exclude a row either: certain too, its words say what holds unless it is so (FIX-120).
      // `NOT LIKE` and `DOES NOT CONTAIN` are reported on a bulk write's query only: a read
      // keeps its verdict.
      const checkValues = (use: FieldUse, table: string, def: FieldDef): void => {
        const op = use.op;
        if (!op || !use.values) return;
        const like = NEGATED_LIKE.has(op);
        if (!EQUALITY.has(op) && !like) return;
        let reach: Reach | undefined | null = null;
        const negated = like || NEGATED.has(op);
        const compared: Compared = {
          like,
          negated,
          list: LIST_OPERATORS.has(op),
          values: use.values.flatMap((v) => (LIST_OPERATORS.has(op) ? v.split(",") : [v])).map((v) => v.trim()),
          bulk: () => (reach === null ? (reach = negated && !use.own ? reachOf(use.record) : undefined) : reach),
        };
        // A field that holds a sys_id: a reference, the record's own (review round 1: GUID fields),
        // or a document_id, whose table another field names (review round 2).
        const type = def.type.toLowerCase();
        if (type === "reference") checkSysId(use, def, { kind: "reference", target: def.reference }, compared);
        else if (type === "guid") checkSysId(use, def, { kind: "own", target: table }, compared);
        else if (type === "document_id") checkSysId(use, def, { kind: "document", target: "" }, compared);
        else if (type === "glide_list") checkSysId(use, def, { kind: "list", target: def.reference }, compared);
        else checkChoice(use, table, def, compared);
      };

      /**
       * What holds the sys_id: a reference to `target`, the record of `target` itself, a
       * document_id, whose table varies, or a glide_list, which holds several and, in some lists,
       * other text: the knowledge does not tell which, so only a sys_id is known to be held (FIX-120).
       */
      type Holder = { kind: "reference" | "own" | "document" | "list"; target: string };
      const checkSysId = (use: FieldUse, def: FieldDef, { kind, target }: Holder, { like, negated, list, values, bulk }: Compared): void => {
        if (kind === "reference" && KEYED_BY_NAME.has(target)) return;
        const document = kind === "document";
        const several = kind === "list";
        const ancestors = document || several ? [] : schema.ancestors(target);
        const named = several ? [] : document ? NAMED_SYS_IDS : NAMED_SYS_IDS.filter((n) => ancestors.some((t) => n.tables.includes(t)));
        const byName = kind === "reference" && MAYBE_KEYED_BY_NAME.has(target);
        const nameKeyed = byName && NAME_KEYED_FIELDS.has(`${def.table}.${def.field}`);
        const records = document ? "records" : `${target} records`;
        const record = document ? "a record's" : `a ${target} record's`;
        // How a value that is no hex sys_id may still be held; undefined when it cannot be.
        const doubt = (v: string): { is: string; unless: string } | undefined => {
          if (several) return { is: "is not one, and the knowledge does not tell whether the list holds other text too", unless: "it does" };
          // A sys_id that is a name, in any letter case (review round 2: `GLOBAL` as `global`).
          const id = named.find((n) => (like ? contains(n.id, v) : n.id === v.toLowerCase()));
          if (id) {
            const cased = like || id.id === v;
            return {
              is: `is no hex sys_id, but ${cased ? "" : "in other letter case it is the name "}some ${records} have ${cased ? "a name " : ""}for one (${id.whose} is '${id.id}')`,
              unless: `${like ? `${record} sys_id contains it` : `it is ${record} sys_id`}${cased ? "" : " and the comparison ignores letter case"}`,
            };
          }
          const name = byName ? schema.tableNames().find((t) => (like ? contains(t, v) : t.toLowerCase() === v.toLowerCase())) : undefined;
          if (name !== undefined) {
            const cased = like || name === v;
            return {
              is: `is no sys_id but ${like ? "part of " : ""}a table's name${cased ? "" : " in other letter case"}, which some references to ${target} hold (sys_dictionary.reference does)`,
              unless: `${def.field} holds names${cased ? "" : " and the comparison ignores letter case"}`,
            };
          }
          if (!like && /^[0-9a-f]{32}$/i.test(v))
            return { is: "is one in capitals, and a sys_id is stored in lower case", unless: "the comparison ignores letter case" };
          if (
            like &&
            WILDCARD.test(v) &&
            (wildPartOfSysId(v) || named.some((n) => wildContains(n.id, v)) || (byName && schema.tableNames().some((t) => wildContains(t, v))))
          )
            return { is: "can be part of one only if the platform reads % and _ in it as wildcards", unless: "it does" };
          return undefined;
        };
        const empty = (v: string): boolean =>
          !unchecked(v) && (several ? !v.split(",").every((part) => SYS_ID.test(part.trim())) : like ? !partOfSysId(v) : !SYS_ID.test(v));
        // No value of the condition can match: it speaks for the whole condition.
        const whole = !list || values.every((v) => empty(v) && !doubt(v));
        const display = document || several ? undefined : (schema.fields(target).find((f) => f.display)?.field ?? "name");
        const suggestion =
          display === undefined ? undefined : kind === "own" ? [...use.path.split(".").slice(0, -1), display].join(".") : `${use.path}.${display}`;
        const subject =
          kind === "own"
            ? `${def.field} holds the ${target} record's sys_id`
            : document
              ? `${def.field} holds the sys_id of a record of the table ${def.dependentOnField ? `its ${def.dependentOnField} field names` : "another field names"}`
              : several
                ? `${def.field} is a list of ${target ? `${target} ` : ""}sys_ids`
                : `${def.field} is a reference to ${target}, which stores a sys_id${byName ? " (in some references, the table's name)" : ""}`;
        for (const value of values) {
          if (!empty(value)) continue;
          const reached = bulk();
          // A text match, a record's own sys_id and a document_id are checked on a query written in
          // bulk only: a read keeps its verdict.
          if ((like || kind !== "reference") && !reached) return;
          // On a read, a reference that may hold names gets no certain text: the knowledge does not
          // tell what it holds, and a table's name is what one known to hold names is compared with (FIX-029).
          if (byName && !reached && !/^[0-9a-f]{32}$/i.test(value)) {
            const names = schema.tableNames();
            const isTable = names.includes(value);
            if (nameKeyed && isTable) continue;
            const stored = isTable ? undefined : names.find((t) => t.toLowerCase() === value.toLowerCase());
            const other = stored === undefined ? undefined : `the table name '${stored}' in other letter case`;
            const may = negated ? "it may exclude no row" : "it may match no record";
            report(
              "KB-REFERENCE-LITERAL",
              use,
              nameKeyed
                ? `${use.how}: ${def.field} is a reference to ${target} that holds the table's name; '${value}' is ${other ?? "no table's name in the knowledge"}, so ${may}.`
                : `${use.how}: ${def.field} is a reference to ${target}, which stores a sys_id or, in some references, the table's name; '${value}' is ${isTable ? "a table's name" : (other ?? "neither")}, so ${may}.`,
              {
                // Its display value is a right query where the reference holds a sys_id.
                ...(!nameKeyed && suggestion !== undefined ? { suggestions: [suggestion] } : {}),
                fix: nameKeyed
                  ? `Compare with the table's name${stored === undefined ? "" : ` '${stored}'`}.`
                  : `If ${def.field} holds table names, compare the table's name; otherwise look the record up and use its sys_id.`,
              },
            );
            continue;
          }
          const why = doubt(value);
          const message = why
            ? `${use.how}: ${subject}; '${value}' ${why.is}. Unless ${why.unless}, ${voidConsequence(negated, false, use.path)}.` +
              (reached ? reachSentence(reached, false, value, "If so,") : "")
            : `${use.how}: ${subject}; '${value}' ${like ? "cannot be part of one" : byName ? "is neither" : "is not one"}, so ${like ? "compared with the stored value " : ""}${voidConsequence(negated, whole, use.path)}.` +
              (reached ? reachSentence(reached, whole, value, "So") : "");
          report("KB-REFERENCE-LITERAL", use, message, {
            ...(suggestion !== undefined ? { suggestions: [suggestion] } : {}),
            fix: byName
              ? `If ${def.field} holds table names, compare the table's name; otherwise look the record up and use its sys_id.`
              : suggestion === undefined
                ? "Look the record up and use its sys_id."
                : `Compare ${suggestion} with the display value, or look the record up and use its sys_id.`,
            ...(reached ? { certain: "warn" as const } : {}),
          });
        }
      };

      const checkChoice = (use: FieldUse, table: string, def: FieldDef, { like, negated, values, bulk }: Compared): void => {
        const choices = schema.choices(table, def.field);
        if (!choices.length) return;
        const holds = (list: readonly ChoiceDef[], v: string): boolean => list.some((c) => (like ? contains(c.value, v) : c.value === v));
        const held = (v: string): boolean => unchecked(v) || holds(choices, v);
        // The lists of the table's child tables, whose rows a query on it reads too; undefined past
        // MAX_CHOICE_TABLES (FIX-095 review).
        const belowLists = (): ChoiceDef[][] | undefined => childChoiceLists(table, def.field, choices, schema);
        // How a value the table's own list does not hold may still be held; undefined when the
        // knowledge proves that no row holds it.
        const doubt = (v: string): { is: string; unless: string } | undefined => {
          const numeric = WHOLE_NUMBER_TYPES.has(def.type);
          const lists = belowLists();
          const bound = { is: `${table} has more than ${MAX_CHOICE_TABLES} child tables, whose choices were not read`, unless: "a row holds it" };
          if (numeric && (like ? /[^0-9\-%_]/.test(v) : !NUMBER_TEXT.test(v))) {
            // A whole number never holds text that is no number. A comparison with one may read such
            // text as 0, though (not in the platform-facts register): where 0 is a stored value, it
            // would exclude those rows (review round 2). A text match reads the number's text.
            if (like) return undefined;
            if (!lists) return bound;
            const zero = [choices, ...lists].flat().find((c) => NUMBER_TEXT.test(c.value) && Number(c.value) === 0);
            return zero
              ? {
                  is: `A comparison with a whole number may read text that is no number as 0, and '${zero.value}' is a stored value`,
                  unless: "it is read as 0",
                }
              : undefined;
          }
          if (!lists) return bound;
          const child = lists.find((list) => holds(list, v))?.[0]?.table;
          if (child) return { is: `The choices of ${child}, whose rows the query reads too, have it`, unless: `a row of ${child} holds it` };
          const all = [choices, ...lists].flat();
          // Number text in another spelling (`+7`, `7.0`) equals a stored value as a number (review round 2).
          const number = numeric && !like ? all.find((c) => NUMBER_TEXT.test(c.value) && Number(c.value) === Number(v)) : undefined;
          if (number) return { is: `As a number it is the stored value '${number.value}'`, unless: "the comparison reads it as a number" };
          if (!like && all.some((c) => c.value.toLowerCase() === v.toLowerCase()))
            return { is: "A stored value differs from it only in letter case", unless: "the comparison ignores letter case" };
          if (like && WILDCARD.test(v) && all.some((c) => wildContains(c.value, v)))
            return { is: "A stored value holds it only if the platform reads % and _ in it as wildcards", unless: "it does" };
          if (all.some((c) => c.label.trim().toLowerCase() === v.toLowerCase())) return undefined;
          return { is: "The knowledge lists active choices only", unless: "a row holds it as an inactive choice" };
        };
        let whole: boolean | undefined;
        for (const value of values) {
          if (held(value)) continue;
          const reached = negated ? bulk() : undefined;
          if (like && !reached) return;
          const lists = belowLists();
          // A child table's value matches that child's rows, so a read of them is right (FIX-029).
          if (!reached && lists?.some((list) => holds(list, value))) continue;
          let tail = "";
          const certain = reached ? { certain: "warn" as const } : {};
          if (reached) {
            const why = doubt(value);
            whole ??= values.every((v) => !held(v) && doubt(v) === undefined);
            if (why) tail = ` ${why.is}. Unless ${why.unless}, it excludes no row.${reachSentence(reached, false, value, "If so,")}`;
            else tail = reachSentence(reached, whole, value, choiceLead(whole, value));
          } else if (!lists) tail = ` ${table} has more than ${MAX_CHOICE_TABLES} child tables, whose choices were not read.`;
          const byLabel = choices.find((c) => c.label.trim().toLowerCase() === value.toLowerCase());
          if (byLabel) {
            report(
              "KB-CHOICE-VALUE",
              use,
              `${use.how}: '${value}' is the label of a choice of ${table}.${def.field}; the stored value is '${byLabel.value}'.${tail}`,
              {
                suggestions: [byLabel.value],
                fix: `Compare with the stored value '${byLabel.value}'.`,
                ...certain,
              },
            );
            continue;
          }
          const listed = choices
            .slice(0, 6)
            .map((c) => `${c.value} (${c.label})`)
            .join(", ");
          report(
            "KB-CHOICE-VALUE",
            use,
            `${use.how}: '${value}' is ${like ? "part of no" : "not a"} choice value of ${table}.${def.field} in the knowledge (${built}).${tail}`,
            {
              // FIX-012: a short code gets a suggestion only in other letter case or from a label, never by its spelling.
              suggestions: suggest(
                value,
                choices.map((c) => ({ name: c.value, label: c.label })),
                { spellingFrom: CHOICE_SPELLING },
              ),
              fix:
                `Use a stored value: ${listed}${choices.length > 6 ? ", …" : ""}.` +
                (!lists || lists.length ? ` Those are ${table}'s own: its child tables may have others.` : ""),
              confidence: "medium",
              ...certain,
            },
          );
        }
      };

      // B-029: a literal a write sets a field to, judged by checkWriteValue. A sure label or display
      // value is marked `writtenValue`: the policy refuses it in write mode while the knowledge is
      // current (prerun.ts); one the knowledge does not prove, and a value that is neither a value
      // nor a label, warn.
      const checkWritten = (use: FieldUse, table: string, def: FieldDef): void => {
        for (const value of use.written ?? []) {
          const found = checkWriteValue(table, def.field, value, schema);
          if (!found) continue;
          const doubt = found.kind !== "unknown" && found.doubt ? ` It may be stored as it is: ${found.doubt}.` : "";
          const sure = found.kind !== "unknown" && found.sure ? { writtenValue: true as const } : { confidence: "medium" as const };
          if (found.kind === "label") {
            const stored = found.stored.map((v) => `'${v}'`).join(" or ");
            report(
              "KB-CHOICE-VALUE",
              use,
              `${use.how}: '${value}' is the label of a choice of ${table}.${def.field}, not its stored value ${stored}, so the write does not set that choice.${doubt}`,
              { suggestions: found.stored, fix: `Write the stored value ${stored}.`, ...sure },
            );
          } else if (found.kind === "display") {
            report(
              "KB-REFERENCE-LITERAL",
              use,
              `${use.how}: ${def.field} is a reference to ${found.target}, which stores a sys_id; '${value}' is not one, so the write points ${def.field} at no record.${doubt}`,
              {
                fix: `Write the sys_id of the ${found.target} record, or set it with setDisplayValue('${def.field}', …) on a GlideRecord, which looks the record up by its display value.`,
                ...sure,
              },
            );
          } else {
            const listed = found.choices
              .slice(0, 6)
              .map((c) => `${c.value} (${c.label})`)
              .join(", ");
            report(
              "KB-CHOICE-VALUE",
              use,
              `${use.how}: '${value}' is neither a choice value nor a label of ${table}.${def.field} in the knowledge (${built}).`,
              {
                suggestions: suggest(
                  value,
                  found.choices.map((c) => ({ name: c.value, label: c.label })),
                  { spellingFrom: CHOICE_SPELLING },
                ),
                fix: `Write a stored value: ${listed}${found.choices.length > 6 ? ", …" : ""}.`,
                confidence: "medium",
              },
            );
          }
        }
      };

      const checkField = (use: FieldUse): void => {
        if (!use.caseOnly && labelAt(use.path) !== undefined) return;
        const results = use.tables.map((table) => resolve(table, use.path, use.node));
        const ok = results.find((r): r is Extract<Resolution, { ok: true }> => r.ok);
        if (use.valueOnly) {
          if (ok?.field) checkWritten(use, ok.table, ok.field);
          return;
        }
        if (ok) {
          if (use.tables.length === 1 && ok.field) {
            if (use.written) checkWritten(use, ok.table, ok.field);
            else checkValues(use, ok.table, ok.field);
          }
          return;
        }
        // No table the record may be on has the name: it is reported and checked on every one of
        // them, not only the first (B-253). When one has it, a variable reused for another table
        // is the likely reading, and nothing is reported.
        for (const miss of results as Array<Extract<Resolution, { ok: false }>>) if (!use.caseOnly || miss.column) reportMiss(use, miss);
      };

      /** FIX-198: of a name or a query that may be one of several, each that reaches its use; a label is reported wherever it is (FIX-034). */
      const checkSeveral = (): void => {
        for (const { from, how, prefix, ...use } of severalUses) {
          if (guardedVariable(from, use.tables)) continue;
          for (const name of reader.names(from).names) {
            const path = `${prefix ?? ""}${name.split("$")[0] ?? name}`;
            if (TEXT_QUERY_FIELDS.has(path) || !FIELD_PATH.test(path) || (prefix !== undefined && RECORD_MEMBERS.has(path.split(".")[0] ?? ""))) continue;
            checkField({ ...use, how: how(name), path });
          }
        }
        for (const use of severalQueries)
          for (const query of reader.names(use.node).names)
            for (const ref of parseEncodedQuery(query).fields)
              checkField({
                node: use.node,
                how: `${use.how} field '${ref.name}'`,
                tables: use.tables,
                path: ref.name,
                role: use.role ?? roleOf(ref.role),
                ...(use.binding !== undefined && ref.role === "condition" ? { binding: use.binding } : {}),
              });
      };

      const reportMiss = (use: FieldUse, miss: Extract<Resolution, { ok: false }>): void => {
        const segments = use.path.split(".");
        const walked = miss.at > 0 ? ` (reached through ${segments.slice(0, miss.at).join(".")})` : "";
        const union = use.tables.length > 1 ? ` The record may be on any of ${use.tables.join(", ")}.` : "";
        if (miss.child) {
          const where = miss.below.slice(0, 3).join(", ") + (miss.below.length > 3 ? ", …" : "");
          report(
            "KB-FIELD-ON-CHILD",
            use,
            `${use.how}: '${miss.segment}' is not a field of ${miss.table}${walked}; only its child table(s) ${where} define it.${union}${consequence(use.role)}${newer}`,
            {
              suggestions: miss.below.slice(0, 3),
              fix: miss.at === 0 ? `Query ${miss.below[0]} instead of ${miss.table}.` : `Dot-walk to a field that ${miss.table} has.`,
              ...(use.binding !== undefined ? { binding: use.binding } : {}),
              schemaRef: { table: miss.table, field: miss.segment, suggestions: miss.below.slice(0, 3).map((child) => `${child}.${miss.segment}`) },
            },
          );
          return;
        }
        const names = miss.column
          ? [miss.column]
          : suggest(
              miss.segment,
              schema.fields(miss.table).map((f) => ({ name: f.field, label: f.label })),
            );
        const prefix = segments.slice(0, miss.at).join(".");
        const suggestions = names.map((name) => (prefix ? `${prefix}.${name}` : name));
        report(
          "KB-UNKNOWN-FIELD",
          use,
          miss.column
            ? `${use.how}: ${miss.table}${walked} has no field '${miss.segment}': field names are lower case, and its field is '${miss.column}'.${union}${consequence(use.role)}${lowerCase}`
            : `${use.how}: ${miss.table}${walked} has no field '${miss.segment}', nor do its parent tables, in the knowledge (${built}).${union}${consequence(use.role)}${newer}`,
          {
            ...(suggestions.length ? { suggestions } : {}),
            fix: miss.column
              ? `Use ${suggestions[0]}: field names are lower case.`
              : suggestions.length
                ? `Did you mean ${suggestions.join(" or ")}? Check with ai-4-snow kb table ${miss.table}.`
                : `Check the field names with ai-4-snow kb table ${miss.table}.`,
            ...(use.binding !== undefined ? { binding: use.binding } : {}),
            schemaRef: { table: miss.table, field: miss.segment, suggestions: names.map((name) => `${miss.table}.${name}`) },
          },
        );
      };

      // FIX-120: the conditions of a query the script writes in bulk, in every form that adds one.
      // A negated condition whose value the analyzer reads goes through the value checks above, on
      // every table its record may be on; one it cannot read, or whose record's table it cannot
      // tell, is not known to narrow the write, and is certain as a void value is.
      const unreadCondition = (use: ConditionUse, how: string, what: string, reached: Reach, negates: boolean): void => {
        if (!knowledge) return;
        report(
          "KB-UNREAD-CONDITION",
          { node: use.node, how },
          `${how}: ${what}, so it is not known whether this condition, which ${negates ? "excludes" : "may exclude"} rows, narrows the write. So ${reachWrite(reached)} may ${reached.single ? "write another row than the one it was to select" : "reach the rows it was to spare"}.`,
          {
            fix: "Write the condition so that the analyzer can read it: addQuery with a literal field, operator and value (a sys_id for a reference, looked up in a read first; the stored value for a choice), on a record of one literal table. A field's name that is only known at run time passes on a write of one row where gr.isValidField(f) is tested before it, f a plain variable.",
            certain: "warn",
          },
        );
      };
      /** One negated (or unreadable) condition on a field: `undefined` for a part the analyzer cannot read. */
      interface Negated {
        fields: readonly string[] | undefined;
        /** Negated operators, upper case; undefined when it cannot be read. */
        ops: readonly string[] | undefined;
        values: (list: boolean) => readonly string[] | undefined;
        how: (field: string) => string;
        direct: boolean;
      }
      const checkNegated = (use: ConditionUse, on: AnyNode | undefined, tables: ReadonlyArray<string | null>, negated: Negated): ReadonlySet<string> => {
        const weak = new Set<string>();
        const reached = reachOf(on);
        if (!reached) return weak;
        const { fields, ops } = negated;
        const negates = ops !== undefined;
        const unread = (how: string, what: string): void => unreadCondition(use, how, what, reached, negates);
        if (!fields) {
          unread(`${use.how}()`, "the analyzer cannot read the condition's field");
          return weak;
        }
        for (const name of fields) {
          const path = name.split("$")[0] ?? name;
          const how = negated.how(name);
          if (TEXT_QUERY_FIELDS.has(path)) continue;
          if (tables.includes(null)) {
            unread(how, "the analyzer cannot tell which table the record is on");
            continue;
          }
          const known = (tables as readonly string[]).filter(checkable);
          // FIX-253: a view or a remote table, whose fields the knowledge does not hold.
          const bare = (tables as readonly string[]).find((table) => schema.hasTable(table) && !checkable(table));
          if (bare !== undefined) {
            unread(how, `the knowledge has no fields of ${bare}`);
            continue;
          }
          // The knowledge has none of its tables: KB-UNKNOWN-TABLE's.
          if (known.length === 0) continue;
          const results = known.map((table) => ({ table, at: resolve(table, path, use.node) }));
          // KB-UNKNOWN-FIELD reports a name no table has, where it reads the condition.
          if (negated.direct && results.every((r) => !r.at.ok)) continue;
          const missing = results.find((r) => !r.at.ok);
          if (missing) {
            unread(how, `${missing.table} has no field '${path}' in the knowledge`);
            continue;
          }
          if (!ops) {
            unread(how, "the analyzer cannot read the condition's operator");
            continue;
          }
          for (const op of ops) {
            if (op === "NSAMEAS") {
              unread(how, "it compares the field with another field of the row");
              continue;
            }
            if (!NEGATED.has(op) && !NEGATED_LIKE.has(op)) {
              unread(how, `the analyzer does not read the operator '${op}'`);
              continue;
            }
            const list = LIST_OPERATORS.has(op);
            const values = negated.values(list);
            if (!values) {
              unread(how, "the analyzer cannot read the condition's value");
              continue;
            }
            const parts = list ? values.flatMap((v) => v.split(",")) : values;
            if ((list || NEGATED_LIKE.has(op)) && parts.every((v) => v.trim() === "")) {
              unread(how, "the condition has no value to exclude");
              continue;
            }
            if (!NEGATED_LIKE.has(op) && parts.some((v) => v !== v.trim())) {
              unread(how, "a value has a space around it, which may be compared too");
              continue;
            }
            for (const { table, at } of results) {
              if (!at.ok) continue;
              const type = at.field?.type.toLowerCase() ?? SYSTEM_TYPES.get(path.slice(path.lastIndexOf(".") + 1));
              if (type === undefined) {
                unread(how, `the knowledge has no definition of '${path}' on ${table}`);
                continue;
              }
              if (op === "NOTON" && VALUE_FORMS.get(type) !== DATE_FORM) {
                unread(how, `the operator 'NOTON' takes a date, and the field is of type ${type}`);
                continue;
              }
              // A `javascript:` value runs on the instance: the session user's sys_id is the one it is known to give.
              const users = at.field?.type.toLowerCase() === "guid" ? at.table : at.field?.reference;
              const held = (type === "reference" || type === "guid" || type === "glide_list") && users === "sys_user";
              const script = parts.find((v) => /^\s*javascript:/i.test(v) && !(held && SESSION_USER_SCRIPT.test(v)));
              if (script !== undefined || (!held && parts.includes(SESSION_USER_ID))) {
                unread(how, "the condition's value is computed on the instance");
                continue;
              }
              const chosen = schema.choices(at.table, at.field?.field ?? path).length > 0;
              const odd =
                (at.field && type === "guid") || chosen
                  ? undefined
                  : parts.find((v) => v.trim() !== "" && v !== "NULL" && !fits(type, v, NEGATED_LIKE.has(op), at.table));
              if (!chosen && !KEYED_TYPES.has(type) && !VALUE_FORMS.has(type) && parts.some((v) => v.trim() !== "" && v !== "NULL")) weak.add(table);
              if (odd !== undefined) unread(how, `'${odd}' is no value the knowledge shows a field of type ${type} to hold`);
              else if (at.field)
                checkValues(
                  { node: use.node, how, tables: [at.table], path, role: "filter", op, values: [...values], ...(on ? { record: on } : {}) },
                  at.table,
                  at.field,
                );
            }
          }
        }
        return weak;
      };
      /** Whether a field of a type with a closed form may hold `value` (a text match: a value that contains it). */
      const fits = (type: string, value: string, like: boolean, table: string): boolean => {
        // A row's class is its table or one that extends it.
        if (type === "sys_class_name")
          return like ? [table, ...schema.descendants(table)].some((t) => contains(t, value)) : schema.ancestors(value).includes(table);
        if (type === "table_name") return like ? schema.tableNames().some((t) => contains(t, value)) : schema.hasTable(value);
        const form = VALUE_FORMS.get(type);
        return !form || (like ? form.part.test(value) : form.whole.test(value) && (form !== DATE_FORM || isDate(value)));
      };
      const parsedTexts = new Map<string, ReturnType<typeof parseEncodedQuery>>();
      /**
       * FIX-253: the conditions that exclude next to nothing (`name != 'x'`: text against a field
       * whose values the knowledge cannot list), with the tables they are on.
       */
      const weakUses = new Map<ConditionUse, ReadonlySet<string>>();
      /**
       * Whether an encoded query with such conditions narrows its rows all the same: each part that
       * `^NQ` joins has a condition that does, one with alternatives where each of them does. Of the
       * texts it may have each must; of the steps it is built in, one.
       */
      const narrowsQuery = (texts: readonly string[], weak: (term: QueryTerm) => boolean): boolean => {
        const narrows = (text: string): boolean => {
          const parts = parsedTexts.get(text)!.groups.filter((group) => group.terms.length > 0);
          return (
            parts.length > 0 &&
            parts.every(({ terms }) => {
              const heads: boolean[] = [];
              for (const term of terms) {
                const does = !weak(term) && !isBefore(term);
                if (term.or && heads.length > 0) heads[heads.length - 1] &&= does;
                else heads.push(does);
              }
              return heads.includes(true);
            })
          );
        };
        return texts.some((text) => text.includes(BEFORE)) ? texts.some(narrows) : texts.every(narrows);
      };
      /** A part the analyzer cannot read may end a condition, so that what follows it begins one: `'a=1' + sep + 'state!=7'`. */
      const negatesAfterUnknown = (text: string): boolean =>
        text
          .split("^")
          .some((term) => term.includes(UNKNOWN_OPERAND) && /!|<>|NOT|NSAMEAS/.test(term.slice(term.indexOf(UNKNOWN_OPERAND) + UNKNOWN_OPERAND.length)));
      const checkCondition = (use: ConditionUse): void => {
        if (!knowledge) return checkLabels(use);
        const runs = "runs" in use && use.runs === true;
        // Another object's `query(…)` is no condition: only one that negates counts there, as before (FIX-198).
        const other = runs && reader.noRecord(use.on);
        if (other && (use.kind === "query" || use.kind === "taken" || (use.kind === "field" && (use.op === "=" || use.op === undefined)))) return;
        const { record: on, tables: own } = reader.origin(use.on);
        // A copied condition is one on the tables of the records that got it too.
        const tables = [...new Set([...own, ...(use.other ? [null] : []), ...copiedTo(keysOf(on)).tables])];
        const unread = (how: string, what: string): void => {
          const reached = reachOf(on);
          if (reached) unreadCondition(use, how, what, reached, false);
        };
        if (use.kind === "taken") return unread(use.how, "the method is taken without a call, so the analyzer cannot read the conditions it adds");
        if (use.kind === "nested") {
          if (keysOf(use.inner) === "unknown") unread(`${use.how}()`, "the analyzer cannot follow the query given to it");
          return;
        }
        if (use.kind === "field") {
          const loose = use.loose === true && !(runs && !other);
          if (use.apart === "get" ? !loose || reader.records(use.on!).record : !loose && !use.other && !(runs && !isRecord(on)) && !reachOf(on))
            return checkRow(use, on, tables);
          if (use.apart === "get") return;
          const ops = use.op === "=" ? ["="] : use.op && reader.strings(use.op);
          const negating = ops?.map((op) => op.trim().toUpperCase()).filter((op) => NEGATING.test(op));
          if (negating ? negating.length === 0 : loose) {
            // FIX-155: one that negates nothing is judged for its field, unless it may add no
            // condition at all (a method a record does not have, on a value that may be another).
            if (negating && !loose && !use.other) checkName(use, on, tables);
            return;
          }
          const weak = checkNegated(use, on, tables, {
            fields: use.field && reader.strings(use.field),
            ops: negating,
            values: (list) => use.value && (list ? reader.list(use.value) : reader.strings(use.value)),
            how: (field) => `${use.how}('${field}')`,
            direct: use.direct,
          });
          if (weak.size > 0) weakUses.set(use, weak);
          return;
        }
        // FIX-198: an encoded query with a condition on a field the analyzer cannot read, on a write of one row.
        if (!reachOf(on)) {
          if (runs && !isRecord(on)) return;
          const row = rowReach(on);
          if (row && (!use.query || reader.unset(use.query) || reader.fieldUnread(use.query)))
            unreadCondition(use, `${use.how}()`, `the analyzer cannot read the field of a condition in the encoded query${IGNORED_CONDITION}`, row, false);
        }
        const query = use.query && reader.query(use.query);
        const unreadQuery = (): void => unread(`${use.how}()`, "the analyzer cannot read the whole encoded query");
        if (!query) {
          const text = reader.unseenText();
          if (!text) return unreadQuery();
          return unread(
            `${use.how}()`,
            `the analyzer cannot read the whole encoded query, and a part of it may hold the text on line ${lineOf(text)}, which negates a condition (if it is a value, give it to addQuery as its own argument)`,
          );
        }
        const checked = new Set<string>();
        /** FIX-155: the fields its conditions name, in the texts that are read. */
        const named = new Set<string>();
        /** The tables of each negated condition that excludes next to nothing, by the condition. */
        const weakTerms = new Map<string, ReadonlySet<string>>();
        const keyOf = (term: QueryTerm): string => JSON.stringify([term.field?.name, term.operator, term.value ?? ""]);
        for (const text of query.texts) {
          let parsed = parsedTexts.get(text);
          if (!parsed) parsedTexts.set(text, (parsed = parseEncodedQuery(text)));
          // A query that does not parse is read only where nothing in it negates or is unknown; nor
          // is one with a field written as a label (FIX-034), whose condition the platform drops.
          // The conditions of a related list query are not read, nor is `<>`, which reads as `<`.
          const unparsed = parsed.errors.length > 0 || parsed.labels.length > 0 || text.includes("RLQUERY") || text.includes("<>");
          if ((unparsed && (text.includes(UNKNOWN_OPERAND) || /!|<>|NOT|NSAMEAS/i.test(text))) || negatesAfterUnknown(text)) {
            unreadQuery();
            continue;
          }
          for (const ref of [...parsed.fields, ...parsed.labels]) if (ref.role === "condition") named.add(ref.name);
          for (const term of parsed.groups.flatMap((group) => group.terms)) {
            if (!term.field || !term.operator) continue;
            const value = term.value ?? "";
            if (!NEGATING.test(term.operator)) {
              // FIX-253: the unknown part of a value may end the condition and hold another.
              const how = `${use.how}() field '${term.field.name}'`;
              if (mayHoldCondition(value) && !checked.has(how)) {
                checked.add(how);
                unread(
                  how,
                  "the analyzer does not know a part of the value joined to the encoded query, which may hold a whole condition (give the value to addQuery(field, operator, value) as its own argument, which is read as one value)",
                );
              }
              continue;
            }
            // The same condition in several of the texts is one.
            const same = keyOf(term);
            if (checked.has(same)) continue;
            checked.add(same);
            const weak = checkNegated(use, on, tables, {
              fields: [term.field.name],
              ops: [term.operator],
              values: () => (value.includes(UNKNOWN_OPERAND) ? undefined : [value]),
              how: (field) => `${use.how}() field '${field}'`,
              direct: use.direct,
            });
            if (weak.size > 0) weakTerms.set(same, weak);
          }
        }
        if (weakTerms.size > 0 && !narrowsQuery(query.texts, (term) => weakTerms.has(keyOf(term))))
          weakUses.set(use, new Set([...weakTerms.values()].flatMap((of) => [...of])));
        if (named.size === 0 || !use.query) return;
        const bulk = reachOf(on);
        const reached = bulk ?? rowReach(on);
        const reaching = query.texts.length > 1 ? fieldsIn(reader.names(use.query).names) : undefined;
        if (reached)
          for (const name of named)
            checkNamed({
              node: use.query,
              name,
              how: `${use.how}() field '${name}'`,
              encoded: true,
              several: reaching !== undefined && !reaching.has(name),
              tables: bulk ? tables : rowTables(on, tables),
              on,
              reached,
              use,
            });
      };
      /**
       * FIX-155: the field of a condition that negates nothing, on a record a write reaches. One the
       * analyzer cannot read, or on a record whose table it cannot tell, is not known to be a field
       * of the record's table, and the platform ignores a condition on a field the table does not
       * have: certain as FIX-120's unread condition is. A label, and a name the knowledge does not
       * have, are reported as where the checks above read them, unless they did.
       */
      const checkName = (use: Extract<ConditionUse, { kind: "field" }>, on: AnyNode | undefined, tables: ReadonlyArray<string | null>): void => {
        const reached = reachOf(on);
        if (!reached) return;
        const node = use.field;
        const names = node && reader.strings(node);
        if (!node || !names) return unreadCondition(use, `${use.how}()`, `the analyzer cannot read the condition's field${IGNORED_CONDITION}`, reached, false);
        // Of several names, those that reach the condition are judged (FIX-198).
        const reaching = names.length > 1 && !guardedVariable(node, tables) ? reader.names(node).names : undefined;
        for (const name of names) {
          const several = names.length > 1 && !reaching?.has(name);
          checkNamed({ node, name, how: `${use.how}('${name}')`, encoded: false, several, tables, on, reached, use });
        }
      };
      /**
       * FIX-198: the field of a condition whose query finds the one row a write writes. A name is
       * read through the calls of its function too, and a record's table: a name the table lacks is
       * reported as in the direct form, and one the analyzer cannot read is a condition the platform
       * may drop. A record whose table it cannot tell is judged for its labels only.
       */
      const checkRow = (use: Extract<ConditionUse, { kind: "field" }>, on: AnyNode | undefined, tables: ReadonlyArray<string | null>): void => {
        const node = use.field;
        // The walk's checks judged the one name it holds, but not whether it holds it on every path.
        if (node && checkedNames.has(node) && !reader.unset(node)) return;
        const reached = rowReach(on) ?? (use.apart === "get" ? reachOf(on) : undefined);
        if (!reached) return;
        const own = rowTables(on, tables);
        const held = node && reader.names(node);
        const names = held && !held.open ? [...held.names] : undefined;
        if (node && guardedVariable(node, own)) return;
        for (const name of names ?? held?.names ?? [])
          if (node)
            checkNamed({
              node,
              name,
              how: `${use.how}('${name}')`,
              encoded: false,
              several: false,
              tables: own,
              on,
              reached: { ...reached, single: true },
              use,
            });
        if (!names) unreadCondition(use, `${use.how}()`, `the analyzer cannot read the condition's field${IGNORED_CONDITION}`, reached, false);
      };
      /** The fields of the conditions in encoded queries. */
      const fieldsIn = (texts: Iterable<string>): ReadonlySet<string> => {
        const names = new Set<string>();
        for (const text of texts) {
          const parsed = parseEncodedQuery(text);
          for (const ref of [...parsed.fields, ...parsed.labels]) if (ref.role === "condition") names.add(ref.name);
        }
        return names;
      };
      /** The labels an encoded query names, by its text: many uses may share one. */
      const labelsOf = new Map<string, readonly string[]>();
      /** FIX-198: without knowledge, the labels of a condition on a query the script writes, where the walk did not read them. */
      const checkLabels = (use: ConditionUse): void => {
        if (use.kind !== "field" && use.kind !== "query") return;
        const node = use.kind === "field" ? use.field : use.query;
        if (!node) return;
        const texts = new Set(reader.names(node).names);
        for (const text of (use.kind === "field" ? reader.strings(node) : reader.query(node)?.texts) ?? []) texts.add(text);
        // A name with a part that is not read may be a field's.
        const isLabel = (name: string): boolean => !name.includes(UNKNOWN_OPERAND) && labelAt(name.split("$")[0] ?? name) !== undefined;
        const labels = new Set<string>();
        for (const text of texts) {
          if (use.kind === "field") {
            if (isLabel(text)) labels.add(text);
            continue;
          }
          let known = labelsOf.get(text);
          if (!known) labelsOf.set(text, (known = [...fieldsIn([text])].filter(isLabel)));
          for (const name of known) labels.add(name);
        }
        if (labels.size === 0) return;
        const loose = use.kind === "field" && use.loose === true;
        const { record: on, tables } = reader.origin(use.on);
        if ((loose || use.runs) && (reader.noRecord(on) || !isRecord(on) || (loose && !use.runs && use.kind === "field" && use.apart !== "get"))) return;
        const reached = reachOf(on) ?? rowReach(on);
        if (!reached) return;
        for (const name of labels) {
          const how = use.kind === "field" ? `${use.how}('${name}')` : `${use.how}() field '${name}'`;
          checkNamed({ node, name, how, encoded: use.kind === "query", several: false, tables, on, reached, use });
        }
      };
      const checkNamed = ({ node, name, how, encoded, several, tables, on, reached, use }: Named): void => {
        const path = name.split("$")[0] ?? name;
        if (TEXT_QUERY_FIELDS.has(path)) return;
        const known = tables.filter((t): t is string => t !== null);
        const binding = on ? recordBindingKey(on, ctx.scopes) : undefined;
        const named: FieldUse = {
          node,
          how,
          tables: known,
          path,
          role: "filter",
          ...(encoded ? { encoded: true } : {}),
          ...(binding !== undefined ? { binding } : {}),
        };
        const at = labelAt(path);
        if (at !== undefined) {
          if (labelledNames.get(node)?.has(name)) return;
          if (known.length) for (const table of known) reportLabel(named, at, labelMeaning(table, named, at));
          else reportLabel(named, at);
          return;
        }
        if (checkedNames.has(node)) return;
        if (tables.includes(null) && reached.single) return;
        if (tables.includes(null))
          return unreadCondition(use, how, `the analyzer cannot tell which table the record is on${IGNORED_CONDITION}`, reached, false);
        // Of several names, or texts, only the labels are judged, as above (FIX-034).
        const checks = known.filter(checkable);
        if (!several && checks.length > 0) checkField({ ...named, tables: checks });
      };
      const checkConditions = (): void => {
        if (writes.length === 0) return;
        for (const use of filters.uses) checkCondition(use);
        if (weakUses.size > 0) checkNarrowing();
      };
      /**
       * FIX-253: a bulk write whose query has only conditions that exclude next to nothing is
       * refused as one with no condition is. An alternative of that kind (`addOrCondition`) lets
       * through what the condition it is joined to keeps out.
       */
      const checkNarrowing = (): void => {
        interface Added {
          readonly start: number;
          readonly use?: ConditionUse;
        }
        const byKey = new Map<string, Added[]>();
        /** Those of a record the analyzer cannot follow, by the write they reach first. */
        const byReach = new Map<number, Added[]>();
        /** The records whose conditions a record got. */
        const given = new Map<string, Set<string>>();
        const put = <K>(map: Map<K, Added[]>, key: K, one: Added): void => {
          const held = map.get(key);
          if (held) held.push(one);
          else map.set(key, [one]);
        };
        const add = (record: AnyNode | undefined, one: Added): void => {
          const keys = keysOf(record);
          if (keys !== "unknown") for (const key of keys) put(byKey, key, one);
          const reached = keys === "unknown" ? reachOf(record) : undefined;
          if (reached) put(byReach, reached.start, one);
        };
        for (const use of filters.uses) {
          const on = reader.origin(use.on).record;
          const copies = use.kind === "nested" ? [use.inner] : use.kind === "query" && use.query ? (reader.query(use.query)?.copies ?? []) : [];
          const from = copies.map(keysOf).flatMap((of) => (of === "unknown" ? [] : [...of]));
          const keys = from.length > 0 ? keysOf(on) : "unknown";
          if (keys !== "unknown")
            for (const key of keys) {
              const held = given.get(key) ?? new Set();
              for (const other of from) held.add(other);
              given.set(key, held);
            }
          // What a copy brings is counted by the other query's own conditions.
          if (from.length === 0 || weakUses.has(use)) add(on, { start: use.node.start, use });
        }
        for (const node of filters.kept) add(reader.origin(node).record, { start: node.start });
        const judged = new Set<string>();
        for (const w of writes) {
          if (!w.bulk || w.unread || w.maybe) continue;
          const mine = keysOf(w.record);
          const id = mine === "unknown" ? mine : [...mine].sort().join();
          // Later writes of the same records have the first one's conditions and more.
          if (judged.has(id)) continue;
          judged.add(id);
          const reaching = new Set(mine === "unknown" ? [] : mine);
          for (const key of reaching) for (const other of given.get(key) ?? []) reaching.add(other);
          const added = new Set([...reaching].flatMap((key) => byKey.get(key) ?? []).concat(byReach.get(w.start) ?? []));
          const tables = new Set<string>();
          const voided = new Set<string | number>();
          let narrowing = 0;
          for (const { start, use } of added) {
            if (start >= w.end && use?.kind !== "nested") continue;
            const weak = use && weakUses.get(use);
            const or = use !== undefined && ALTERNATIVES.has(use.how);
            if (weak) {
              for (const table of weak) tables.add(table);
              if (or) voided.add(headOf(use.on));
            } else if (!or) narrowing++;
          }
          if (tables.size === 0 || narrowing > voided.size) continue;
          for (const table of tables)
            ctx.report({
              rule: "WRITE-UNFILTERED-BULK",
              action: "block",
              resolve: "approve",
              line: w.line,
              column: w.column,
              snippet: ctx.source?.snippet(w.line, w.column) ?? "",
              message:
                `${w.what} writes every row its query selects, and the only conditions on it exclude a text from a field that may hold any ` +
                `(such as a string or a URL), which narrows next to nothing, so it may act on every record in ${table}.`,
              fix: "Add a condition that selects the rows to write: = or IN with values read first, or a condition on a choice, a reference or a date.",
              unlock: `--allow WRITE-UNFILTERED-BULK:${table}`,
              table,
            });
        }
      };
      /** The condition an alternative is joined to: where its call starts, or the variable that holds it. */
      const headOf = (on: AnyNode | undefined): string | number => {
        let node = on && unwrap(on);
        while (node?.type === "CallExpression") {
          const callee = unwrap(node.callee);
          if (callee.type !== "MemberExpression" || !ALTERNATIVES.has(staticPropertyName(callee) ?? "")) return node.start + node.end / 2 ** 32;
          node = unwrap(callee.object);
        }
        return node?.type === "Identifier" ? node.name : (node?.start ?? -1);
      };

      // FIX-008: a field written as its label needs no knowledge to be reported; a knowledge read
      // that fails only loses what it means.
      const labelMeaning = (table: string, use: FieldUse, at: number): Parameters<typeof reportLabel>[2] => {
        try {
          const miss = resolve(table, use.path, use.node);
          if (miss.ok || miss.at !== at) return undefined;
          const fields = schema.fields(miss.table);
          const label = fields.filter((f) => f.label.trim().toLowerCase() === miss.segment.toLowerCase()).map((f) => f.field);
          if (label.length) return { table: miss.table, names: label.slice(0, 3), how: "label" };
          if (miss.column) return { table: miss.table, names: [miss.column], how: "case" };
          return {
            table: miss.table,
            names: suggest(
              miss.segment,
              fields.map((f) => ({ name: f.field, label: f.label })),
            ),
            how: "near",
          };
        } catch {
          return undefined;
        }
      };
      if (!knowledge) return checkConditions();
      reportLabels(labelMeaning);

      // A knowledge read that fails must not stop the analysis: the KB checks are skipped.
      try {
        // FIX-123: a check that a table exists exempts a table the knowledge lacks on a run in read
        // mode only: never in write mode (`write`, which judgeScript also passes for a W or X
        // finding such as `eval(…)` that --allow runs without --write), nor in a script with a
        // write the analyzer cannot rule out (`ruledIn`), named or not (`gr[m]()`).
        const checksExempt = !options.write && !ruledIn;
        for (const use of tableUses) {
          if (schema.hasTable(use.table)) continue;
          const checked = guardedTables.has(use.table);
          if (checked && checksExempt) {
            if (options.sink) options.sink.checkExempted = true;
            continue;
          }
          const names = suggest(
            use.table,
            schema.tableNames().map((name) => ({ name, label: schema.table(name)?.label ?? "" })),
            { prefer: touched },
          );
          const fix = names.length ? `Did you mean ${names.join(" or ")}? Look tables up with ai-4-snow kb find.` : "Look the table up with ai-4-snow kb find.";
          // No instance has such a table, and the wrapper cannot check it: certain, whatever the knowledge's state.
          if (!SCHEMA_NAME.test(use.table)) {
            report("KB-UNKNOWN-TABLE", use, `${use.how}: '${use.table}' cannot be a table name (only letters, digits and _), so no instance has it.`, {
              ...(names.length ? { suggestions: names } : {}),
              fix,
              certain: "block",
            });
            continue;
          }
          const exempts = checked
            ? " The script checks that it exists, but on a run that may write such a check exempts no table the knowledge lacks, as none of its fields can be checked."
            : "";
          const unread = knowledge.viewsUnread ? " It may be a database view: that build has none, as their read failed." : "";
          report(
            "KB-UNKNOWN-TABLE",
            use,
            `${use.how}: the table ${use.table} is not in the knowledge of this instance (${built}).${unread}${exempts}${newer}`,
            {
              ...(names.length ? { suggestions: names } : {}),
              fix,
              schemaRef: { table: use.table, suggestions: names },
            },
          );
        }
        for (const use of queryUses) {
          const parsed = parseEncodedQuery(use.query);
          for (const error of parsed.errors) {
            report("KB-ENCODED-QUERY", use, `${use.how}: ${error.message}.`, {
              fix: "Join conditions with ^ (AND), ^OR or ^NQ and use the condition-builder operators (=, !=, IN, LIKE, …).",
            });
          }
          const compared = new Map<object, { op: string; value: string }>();
          for (const group of parsed.groups) {
            for (const term of group.terms) {
              if (term.field && term.operator && term.value !== undefined && !term.script) compared.set(term.field, { op: term.operator, value: term.value });
            }
          }
          for (const ref of parsed.fields) {
            // The fields `applyEncodedQuery` sets are checked as names only, as `setValue`'s (FIX-155).
            const cmp = use.role === "write" ? undefined : compared.get(ref);
            const role = use.role ?? roleOf(ref.role);
            checkField({
              node: use.node,
              how: `${use.how} field '${ref.name}'`,
              tables: use.tables,
              path: ref.name,
              role,
              ...(cmp ? { op: cmp.op, values: [cmp.value] } : {}),
              ...(use.binding !== undefined && role === "filter" ? { binding: use.binding } : {}),
              ...(use.record ? { record: use.record } : {}),
              ...(use.own ? { own: true as const } : {}),
            });
          }
        }
        for (const use of fieldUses) checkField(use);
        checkSeveral();
        checkConditions();
      } catch {
        // A bulk write whose conditions were not checked is not known to be narrowed (FIX-120).
        const use = filters.uses.find((u) => (u.kind === "field" ? u.op !== "=" : u.kind !== "query" || !u.runs));
        const write = writes.find((w) => !w.maybe && (w.bulk || w.looped || w.fn.type !== "Program"));
        if (use && write) {
          const reached = { what: write.what, line: write.line, start: write.start, row: false, doubt: true };
          unreadCondition(use, `${use.how}()`, "the check of the script's conditions failed", reached, false);
        }
        return;
      }
      if (knowledge.stale && (tableUses.length || fieldUses.length || queryUses.length)) {
        // Line 0: about the knowledge, not a source line.
        ctx.report({
          rule: "KB-STALE",
          action: "info",
          resolve: "fix",
          line: 0,
          column: 0,
          snippet: "",
          message: `The knowledge of this instance is stale (${knowledge.stale}), so the KB findings may be out of date. Ask the user whether to rebuild it with ai-4-snow discover.`,
        });
      }
    },
  };
  /**
   * A class with a parent: its fields are set, and its getters and its parent's run, on what the parent's constructor
   * returns, which may be a record; and `super(list)` may build a `Map`.
   */
  const reachClass = (node: Extract<AnyNode, { type: "ClassDeclaration" | "ClassExpression" }>): void => {
    stored ||= node.superClass != null;
  };
  const reach: WalkRule = {
    name: "kb-reach",
    enter: {
      CallExpression(node, ctx) {
        noteEscape(node, ctx);
        reachCall(node, ctx);
      },
      TaggedTemplateExpression(node, ctx) {
        noteCall(node, ctx);
        reachMade(node, ctx);
        reachTag(node, ctx);
      },
      MemberExpression(node, ctx) {
        noteStored(node, ctx);
        noteEscape(node, ctx);
        reachMember(node, ctx);
      },
      ReturnStatement(node, ctx) {
        if (node.argument) noteReturn(node.argument, ctx);
      },
      ArrowFunctionExpression(node, ctx) {
        if (node.body.type !== "BlockStatement") noteReturn(node.body, ctx);
      },
      YieldExpression(node, ctx) {
        if (node.argument) noteReturn(node.argument, ctx);
      },
      ThrowStatement(node, ctx) {
        noteReturn(node.argument, ctx);
      },
      Identifier(node, ctx) {
        if ((node.name === "Symbol" || node.name === "Array") && !ctx.binding(node) && builtinTaken(node, ctx.parent)) stored = true;
        if (ctx.binding(node)) noteEscape(node, ctx);
      },
      ClassDeclaration: reachClass,
      ClassExpression: reachClass,
      ObjectPattern: reachPattern,
      Property: noteKey,
      PropertyDefinition: noteKey,
      NewExpression(node, ctx) {
        noteEscape(node, ctx);
        // A `Map` hands each key and value it is built of to its own `forEach` callback together.
        const made = globalName(unwrap(node.callee), ctx.scopes)?.replace(/^(?:global|globalThis)\./, "");
        const keeps = made !== undefined && (KEEPING_CONSTRUCTORS.has(made) || /^Glide\w+$/.test(made));
        handed ||= handedIn(node.arguments, ctx) > (keeps ? 1 : 0);
        reachMade(node, ctx);
      },
    },
  };
  return composeRules("kb", [calls.rule, reach, filters.rule, own]);
}
