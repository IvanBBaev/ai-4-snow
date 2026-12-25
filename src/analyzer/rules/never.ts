// The never list in the analyzer (B-019; OD-42 D6, OD-53 I4-U3, OD-66 E6-Q12). Pure: no I/O.
//
// One walk rule reports the rows of the never list (src/never/) that apply outside a frame:
//   - a record write on a listed table, for every table the receiver may be (a literal in any
//     case, joined from literals, in a variable, `global.GlideRecord`, GlideRecordSecure,
//     GlideAggregate, GlideQuery, GlideMultipleUpdate/Delete, `A4S.mustInsert`/`mustUpdate`),
//     also through an alias, `with`, a tagged template (`gr.deleteMultiple```), a write method
//     taken without a call or destructured. The op comes from the write method; a write method
//     the list does not name, a method name the analyzer cannot resolve to one name
//     (`gr[m]()`) count as every op, on a record typed to a listed table only (an untyped value stays
//     EXEC-DYNAMIC-MEMBER's); a function run with the record as `this` (`f.call(gr)`,
//     `Reflect.apply(f, gr, a)`, an array method's `thisArg`, any argument of a function method another
//     runs: FIX-285) counts as every op on its listed tables, as a write on a table the analyzer cannot
//     resolve on one it cannot resolve, and so, where the script hands a record on where the walk does
//     not follow it, on a value the analyzer cannot type;
//   - a record write whose table the analyzer cannot resolve (a record returned by a function, a
//     parameter, `arguments[0]`, more table values or a longer alias chain than it follows), when
//     a string of the script names a listed table: a whole word (a prefix row's stem starts it),
//     or, in a table argument (the first argument of a class that may create a record, with every
//     value of a plain variable given as one, however it grows: FIX-065), a name that known parts
//     and parts the analyzer cannot read may spell (src/analyzer/spelled.ts).
//     Strings in three kinds of positions do not count: a field argument of a field or query
//     method of a typed record, aggregate or element (and the fields of an encoded query; its
//     values count), the text of `gs`'s logging and message methods, and the message of an
//     ECMAScript error. That table's rows, for the write's ops; in a script that also spells
//     `sys_properties`, the rows of the listed properties it spells;
//   - a write of a listed system property: `setProperty` or `GlideProperties.set` with a name
//     that resolves to it (also either method taken by destructuring and called, and `set` on a
//     value the analyzer cannot type, in any script), and a write of a `sys_properties` record in
//     a script that spells the name anywhere (B-287's check, now for every property row);
//   - a property write whose script does not show that its property is none of the listed ones
//     (FIX-048): a name the analyzer knows neither whole nor by parts that rule every listed one
//     out, a property-write method it does not follow to a name, a `sys_properties` row that
//     property-rows.ts does not tie to such names, and a write whose table the analyzer cannot
//     resolve in a script that names `sys_properties` for more than records it keeps to itself;
//   - a row narrowed to `fields` (NEVER-TABLE-ACCESS's `sys_db_object`, NEVER-CONTROL's
//     `sys_dictionary`, FIX-062), or to the fields whose names hold one of `fieldsContaining`
//     (NEVER-CONTROL's `sys_user`, FIX-274): a listed write in a script that sets one of the
//     fields, or a field it cannot name, on such a record, on a record of a table it cannot
//     resolve or on a value it cannot type, or that lets such a record go where it cannot follow
//     it (an argument of code it does not see, also a tag's substitution, an array, an object, a
//     returned, thrown or yielded value). A method chosen at run time on such a record or value
//     (`gr[m](…)`, also as a tag) sets a field it cannot name, unless every name it may have sets
//     none (FIX-062 review round 1). So does an element's setter on a value it cannot trace to its
//     field, such as a helper's parameter; an element of such a table handed over sets its field;
//     and such a record or element given to a helper (by a call, `new` or a tag, or as a default
//     value) is followed from the helper's parameter to the same places (review round 2). A name
//     read inside `with` on such a record or an untyped value may be its field, `JSON.stringify`
//     runs a replacer with the record as `this`, and a direct `eval` reaches the script's variables
//     (review round 3); so does `JSON.stringify` by a computed key or through `call`, `apply`
//     or `bind`, an element is set through `with`, and a bare `getElement(k)` there is the
//     record's element (review round 4). The fields counted, script-wide, are left in the sink for
//     `before()`'s targets of such a table (rules/targets.ts).
// The string checks are coarse (a name anywhere in the script but three positions), so they
// never miss a write the walk sees. The policy (prerun.ts) blocks each finding on every profile,
// and no flag or comment lowers it. The analyzer is an accident guard (R-10): a table's name the
// script spells neither whole nor in part (`join`, `fromCharCode`), code in a string (`eval`,
// evaluators, `new Function`) and Java (`Packages`) stay with the rules that see them
// (WRITE-UNRESOLVED-TABLE, EXEC-DYNAMIC, EXEC-JAVA, …); test/analyzer/bypass.test.js pins them.

import type {
  AnyNode,
  AssignmentExpression,
  AssignmentPattern,
  CallExpression,
  Identifier,
  MemberExpression,
  NewExpression,
  ObjectPattern,
  TaggedTemplateExpression,
} from "../../../vendor/acorn/acorn.mjs";
import {
  CATALOGUE,
  dropWord,
  effectsAt,
  globalsNamed,
  hasMethods,
  knownClass,
  lookupBareMethod,
  lookupGlobal,
  lookupMethod,
  memberEffects,
  methodsNamed,
  namesClass,
  scopeNamespace,
  serverGlobal,
  stripGlobal,
  untypedEffects,
  type ApiEntry,
  type EffectMatch,
} from "../api.js";
import { calledMember, childrenOf, isAssignTarget, isFunction, isVariableName, staticPropertyName, type CallNode } from "../ast.js";
import { hasKeyword, parseEncodedQuery, queryBodies, type EncodedQuery, type QueryTerm } from "../encoded-query.js";
import { UNTYPED_METHODS, frameRow } from "../frame-list.js";
import {
  argumentAt,
  argumentsFrom,
  bindsRecordClass,
  isOwnBuiltIn,
  mayBeRecordItself,
  mayBeReflectApply,
  memberNameOf,
  memberWriterTargets,
  methodRuns,
  receiverHeld,
  receiversIn,
  recordStores,
  runsAnother,
  scriptWrites,
  storedFunctionTargets,
  takenFlow,
  takenMethod,
  thisArgRuns,
  type Argument,
} from "../invocations.js";
import { JAVA_ROOTS } from "../java-roots.js";
import { escapeCounts, recordClass, recordEscapes } from "../record-escapes.js";
import { paramsTrust, runsCode } from "../params-trust.js";
import { POLICY_PROPERTY_RULE, type PolicyFinding, type RuleDef } from "../policy/prerun.js";
import { isScriptFunction, onlyCalledIn, type Binding, type Definition, type ScopeAnalysis } from "../scope.js";
import type { AnalyzeOptions, Confidence, Position } from "../types.js";
import { aliasedGlobalName, globalName, isUntyped, mayBeOther, UNKNOWN, type AbstractValue, type Values } from "../values.js";
import type { FinishContext, WalkContext, WalkRule } from "../walk.js";
import { parentOf, thisMayBeGlobal, thisNodeMayBeGlobal, type ScriptContext } from "./dangerous.js";
import { keyManagementUses } from "./key-management.js";
import { composeRules, recordTracker, type MemberUse, type RecordTracker } from "./records.js";
import { spellsJavascript } from "./frame.js";
import {
  NEVER_LIST,
  NEVER_OPS,
  NEVER_NULL_FILTERS,
  NEVER_PREFERENCE_TABLE,
  NEVER_RULES,
  NEVER_RECORD_KEYS_MAX,
  isCustomerTable,
  isFieldMatcher,
  isNamespaceMatcher,
  isNeverFieldTable,
  isNeverRecordKey,
  neverRecordOtherKeys,
  isNeverRecordTable,
  isNeverTextSearchField,
  isRecordMatcher,
  neverCallClasses,
  NEVER_FIX,
  neverCallHit,
  neverClassCallHits,
  neverClassWordHit,
  neverDropHits,
  neverEveryReceiverCallHits,
  neverEveryTableHits,
  neverExtensionPartIn,
  neverExtensionPartInScript,
  neverFieldsTaken,
  neverHierarchyUnknownHits,
  neverKnowledgePlace,
  neverNamesIn,
  neverPartsTaken,
  neverPreferenceHit,
  neverPreferenceRunTimeHits,
  neverPropertyHit,
  neverPropertyMayHit,
  neverPropertyMentions,
  neverRecordKeyOperator,
  neverRecordKeys,
  neverRecordMentions,
  neverRecordTablesNamedIn,
  neverRecordTableHits,
  neverRows,
  neverRules,
  neverSpelledRecordTableHits,
  neverSpelledTableHits,
  neverTableHits,
  normalizeNeverClass,
  normalizeNeverName,
  type NeverCallMatcher,
  type NeverClassMatcher,
  type NeverHit,
  type NeverOp,
  type NeverPlace,
  type NeverPreferenceMatcher,
  type NeverPropertyMatcher,
  type NeverNamespaceMatcher,
  type NeverRecordMatcher,
  type NeverTableMatcher,
  type SpelledSplit,
} from "../../never/index.js";
import { UNKNOWN_NAME, propertyNameTest, spelledNameTest, spellsCustomerOnly, textName, type SpelledName } from "../spelled.js";
import { PASSES_VALUE, valueParts } from "./global-names.js";
import { handedValues } from "./handed-values.js";
import { ELEMENT_CALLBACKS } from "./points-to.js";
import { REFERENCE_METHODS, REFERENCE_OPS, ReferenceWrites } from "./reference-writes.js";
import { preferenceRows, propertyRows, type PreferenceRows, type PropertyRows } from "./property-rows.js";

/**
 * The never list's rules, for the policy's rule catalogue: tier X, never lowered by a comment. The
 * frame's rows too (B-947), but WRITE-UNRESOLVED-TABLE, which unresolved-table.ts defines.
 */
export const NEVER_RULE_DEFS: readonly RuleDef[] = [...new Set([...NEVER_RULES, ...neverRules({ frame: true })])]
  .filter((id) => id !== "WRITE-UNRESOLVED-TABLE")
  .map((id) => ({ id, tier: "X" as const, suppressible: false }));

// ---------------------------------------------------------------------------------------
// Ops and wording, shared with the fallback scan

/** The ops of a write method; a write method not named here counts as every op (fail closed). */
const METHOD_OPS: Readonly<Record<string, readonly NeverOp[]>> = {
  insert: ["insert"],
  insertWithReferences: ["insert"],
  mustInsert: ["insert"],
  update: ["update"],
  updateWithReferences: ["update"],
  updateMultiple: ["update"],
  mustUpdate: ["update"],
  insertOrUpdate: ["insert", "update"],
  deleteRecord: ["delete"],
  deleteMultiple: ["delete"],
};

/** The ops of a global that takes its table as an argument (`new GlideMultipleDelete('t')`). */
const GLOBAL_OPS: Readonly<Record<string, readonly NeverOp[]>> = { GlideMultipleUpdate: ["update"], GlideMultipleDelete: ["delete"] };

export function neverMethodOps(method: string): readonly NeverOp[] {
  return Object.hasOwn(METHOD_OPS, method) ? METHOD_OPS[method]! : NEVER_OPS;
}

/** True for a method name the never rule maps to its ops (a write method of a record). */
export function isNeverMethod(method: string): boolean {
  return Object.hasOwn(METHOD_OPS, method);
}

export function neverGlobalOps(name: string): readonly NeverOp[] {
  return Object.hasOwn(GLOBAL_OPS, name) ? GLOBAL_OPS[name]! : NEVER_OPS;
}

/** The names of the catalogue's record-write methods. */
export const NEVER_DML_METHODS: ReadonlySet<string> = new Set(CATALOGUE.methods.filter((e) => e.dml).map((e) => e.method));
/** The catalogue's property-write methods (`setProperty`, `set`): taken by destructuring, one still writes the name it is given. */
const PROPERTY_METHODS: ReadonlySet<string> = new Set(CATALOGUE.methods.filter((e) => e.rule === "WRITE-PROPERTY").map((e) => e.method));
/** Property-write methods too common to match on any receiver (`bare: false`, `set`): on a value the analyzer cannot type, the name they are given counts (FIX-063). */
const UNTYPED_PROPERTY_METHODS: ReadonlySet<string> = new Set(CATALOGUE.methods.filter((e) => !e.bare && e.rule === "WRITE-PROPERTY").map((e) => e.method));

/** What each row guards, for messages; a row added later without words here gets the plain one. */
const ROW_WHAT: Readonly<Record<string, string>> = {
  "NEVER-EVIDENCE": "the instance's evidence of what ran and what changed",
  "NEVER-CONTROL": "one of the instance's own controls",
  "NEVER-PLATFORM-APP": "a record of the platform's applications",
  "NEVER-TABLE-ACCESS": "the setting of who may read or change a table",
  "WRITE-UPDATESET-SWITCH": "the update set or the application that captures the changes of the user the CLI signs in as",
  "WRITE-UPDATESET-LIFECYCLE": "an update set's records or its lifecycle (create, complete, commit, back out, retrieve, preview, merge, move)",
  "NEVER-GRANT": "a grant of a role or a group",
  "NEVER-IMPERSONATE": "the user the session acts as",
  "NEVER-DECRYPT": "the clear text of an encrypted value",
  "NEVER-CREDENTIAL": "a password, a secret or a credential record",
  "NEVER-TABLEUTILS-DROP": "a table or a column of the instance",
};

const rowWhat = (rule: string): string => ROW_WHAT[rule] ?? "a change ai-4-snow never sends";
/** What the row of a never rule guards, in words, for another rule's never findings (FIX-152). */
export const neverRowWhat = rowWhat;

export { NEVER_FIX };

const LISTED = `it is on ai-4-snow's never list (version ${NEVER_LIST.version}), and no flag unlocks it`;

/** The fix of a finding of the update set's rows (B-259): only a person selects the set and the application, in the instance. */
export const NEVER_UPDATE_SET_FIX =
  "Remove this. A person selects the update set and the application in the instance's UI and completes the set there; no script switches them or changes a set.";

/** The fixes of the rows of rights and credentials (B-946): a person does it in the instance's UI. */
const RIGHTS_FIXES: Readonly<Record<string, string>> = {
  "NEVER-GRANT": "Remove this write. A person grants the role or the group in the instance's UI; ai-4-snow never does. To revoke one, delete its record.",
  "NEVER-IMPERSONATE": "Remove this call. A person impersonates a user in the instance's UI; ai-4-snow never does.",
  "NEVER-DECRYPT": "Remove this call. A person reads an encrypted value in the instance's UI; ai-4-snow never decrypts one.",
  "NEVER-CREDENTIAL": "Remove this write. A person sets the password, the secret or the credential record in the instance's UI; ai-4-snow never writes one.",
};

/** The fix of a finding of rule `rule`. */
export const neverFixOf = (rule: string): string =>
  rule === "WRITE-UPDATESET-SWITCH" || rule === "WRITE-UPDATESET-LIFECYCLE" ? NEVER_UPDATE_SET_FIX : (RIGHTS_FIXES[rule] ?? NEVER_FIX);

/** The fix of a property write whose name the analyzer cannot tell (FIX-048). */
export const PROPERTY_NAME_FIX =
  "Write the property with gs.setProperty and its name as a literal, such as gs.setProperty('x_acme.flag', value), or with a literal start of your own, such as 'x_acme.' + key.";

/** The fix of a sys_properties write whose row the analyzer cannot tell (FIX-048). */
export const PROPERTY_ROW_FIX =
  "Use gs.setProperty with the name as a literal; or keep the record in a variable of its own, load it by a literal name (p.get('name', 'x_acme.flag')) and, for an insert, give it a literal name.";

export function verbOf(ops: readonly NeverOp[]): string {
  if (ops.length === 1) return ops[0] === "insert" ? "inserts a record into" : ops[0] === "update" ? "updates records of" : "deletes records of";
  return ops.length === 2 && ops.includes("insert") && ops.includes("update") ? "inserts or updates records of" : "writes records of";
}

/** The list's pattern a name matched, never the name the script built: `the table sys_app`, `a property matching glide.rollback.*`. */
function described(hit: NeverHit): string {
  const kind = "tables" in hit.matcher ? "table" : "preferences" in hit.matcher ? "preference" : "property";
  if (hit.via !== undefined) return `the ${kind} ${hit.via}, which extends ${hit.pattern}`;
  return hit.pattern.endsWith("*") ? `a ${kind} matching ${hit.pattern}` : `the ${kind} ${hit.pattern}`;
}

/** `gr.deleteMultiple() deletes records of sys_audit, the instance's evidence …`. */
export function neverTableMessage(what: string, ops: readonly NeverOp[], table: string, rule: string): string {
  return `${what} ${verbOf(ops)} ${table}, ${rowWhat(rule)}: ${LISTED}.`;
}

/** B-287's words for the reserved `ai4snow.policy` (OD-31). */
const POLICY_WHY = "which is reserved for the instance owner: ai-4-snow never creates or edits it, and no flag unlocks that.";
const policyMessage = (what: string): string => `${what} writes the property ai4snow.policy, ${POLICY_WHY}`;

/** A write of a listed property, named by the pattern it matched. */
export function neverPropertyMessage(what: string, hit: NeverHit<NeverPropertyMatcher>): string {
  if (hit.row.rule === POLICY_PROPERTY_RULE) return policyMessage(what);
  return `${what} writes ${described(hit)}, ${rowWhat(hit.row.rule)}: ${LISTED}.`;
}

/** Why a property write whose name the analyzer cannot tell is refused: it may be the listed property `hit` (FIX-048). */
function maybeListed(hit: NeverHit<NeverPropertyMatcher>): string {
  if (hit.row.rule === POLICY_PROPERTY_RULE) return `so it may be ai4snow.policy, ${POLICY_WHY}`;
  return `so it may be ${described(hit)}, ${rowWhat(hit.row.rule)}: ${LISTED}.`;
}

/** Where the name of a property write goes out of the analyzer's sight. */
export type UnseenName = "name" | "taken" | "row" | "table";

const UNSEEN_NAME: Readonly<Record<UnseenName, string>> = {
  name: "writes a property whose name the analyzer cannot resolve",
  taken: "goes where the analyzer cannot follow it, and the property it then writes is not known",
  row: "writes a sys_properties record that the analyzer cannot tie to a property by a literal name",
  table: "writes records of a table the analyzer cannot determine, in a script that names sys_properties, and the property is not known",
};

/** A write of a property the analyzer cannot name, or cannot tell from the listed one `hit` (FIX-048). */
export function neverUnseenPropertyMessage(what: string, unseen: UnseenName, hit: NeverHit<NeverPropertyMatcher>): string {
  return `${what} ${UNSEEN_NAME[unseen]}, ${maybeListed(hit)}`;
}

/** The text scan's effect phrase for such a write (fallback.ts). */
export function neverUnseenPropertyEffect(unseen: UnseenName): string {
  return `${UNSEEN_NAME[unseen]}; it may be ai4snow.policy, which is reserved for the instance owner, and no flag unlocks that`;
}

/**
 * Where a listed name stands that the analyzer cannot tie to a write: the script names it whole, a
 * table argument of it may spell it, or a `--file` the script is given names it (FIX-064).
 */
export type NameSource = "script" | "argument" | "file";

/** `a script <how>`: how the script comes to a listed name. */
const namedBy = (hit: NeverHit, from: NameSource): string =>
  `${from === "argument" ? "whose table argument may spell" : from === "file" ? "given a --file that names" : "that names"} ${described(hit)}`;

/** A `sys_properties` write in a script that names a listed property somewhere. */
export function neverMentionMessage(what: string, hit: NeverHit<NeverPropertyMatcher>, from: NameSource = "script"): string {
  const policy = hit.row.rule === POLICY_PROPERTY_RULE;
  if (policy && from === "script") return policyMessage(what);
  const why = policy ? POLICY_WHY : `${rowWhat(hit.row.rule)}: ${LISTED}.`;
  return `${what} writes a sys_properties record in a script ${namedBy(hit, from)}, ${why}`;
}

/** A write to a table the analyzer cannot resolve, in a script that comes to a listed table's name; `dropped`: a TableUtils drop of it (FIX-154). */
export function neverUnresolvedMessage(
  what: string,
  ops: readonly NeverOp[],
  hit: NeverHit<NeverTableMatcher>,
  from: NameSource = "script",
  dropped = false,
): string {
  return `${what} ${dropped ? "drops" : verbOf(ops)} a table the analyzer cannot determine, in a script ${namedBy(hit, from)}, ${rowWhat(hit.row.rule)}: ${LISTED}.`;
}

/** A write of the referenced records where the run does not know a reference's table (B-946 review round 1): the script sets `fields` through one, or (none) a field no place can name. */
export function neverReferenceMessage(what: string, hit: NeverHit<NeverTableMatcher>, fields: readonly string[]): string {
  const sets = fields.length > 0 ? fields.join(" and ") : "a field the analyzer cannot name";
  return `${what} writes the referenced records too, in a script that sets ${sets} on one, or on a record that may be one, whose table the run does not know, so it may be of ${described(hit)}, ${rowWhat(hit.row.rule)}: ${LISTED}.`;
}

/** The text scan's effect phrase for one (fallback.ts). */
export function neverReferenceEffect(hit: NeverHit<NeverTableMatcher>, fields: readonly string[]): string {
  const sets = fields.length > 0 ? `names ${fields.join(" and ")}` : "sets a field the scan cannot name";
  return `writes the referenced records too, in a script that ${sets}, and the scan cannot tell on which table, so it may be of ${described(hit)}, ${rowWhat(hit.row.rule)}; ${LISTED}`;
}

/** The fix of such a finding. */
export const neverReferenceFix = (rule: string): string =>
  `${neverFixOf(rule)} Where no referenced record is to change, use update() or insert(), which write the record alone, and set each field by a literal name.`;

// Named control records and drops (FIX-154).

/** `that names the record "conditional script writer"`: how a script comes to a control's record. */
const recordNamedBy = (hit: NeverHit<NeverRecordMatcher>, from: NameSource): string =>
  `${from === "file" ? "given a --file that names" : "that names"} the record "${hit.pattern}"`;

/**
 * A write of a record of a table that also holds ordinary data, in a script that names a control's
 * record: `m.insert() inserts a record into sys_user_grmember, in a script that names the record
 * "conditional script writer", a record of one of the instance's own controls: …`. `table` null:
 * a table the analyzer cannot resolve; `run`: a run of a scheduled job.
 */
export function neverRecordMessage(
  what: string,
  ops: readonly NeverOp[],
  table: string | null,
  hit: NeverHit<NeverRecordMatcher>,
  from: NameSource = "script",
  run = false,
): string {
  const where = table ?? "a table the analyzer cannot determine";
  const does = run ? `runs a scheduled job of ${where}` : `${verbOf(ops)} ${where}`;
  return `${what} ${does}, in a script ${recordNamedBy(hit, from)}, a record of ${rowWhat(hit.row.rule)}: ${LISTED}.`;
}

/**
 * Whether an encoded query is a listed form's choice of a record of `table` (FIX-273 review round
 * 5): one or more `field=value` terms joined by `^`, each on a plain field (no dot), with a key term
 * whose value is not blank: its `sys_id`, or its one other key, or on a table whose row joins two
 * references (or a trigger) each of them; no OR (`^OR`, `^NQ`), no other operator, no order, no
 * text search and no `javascript:` value.
 */
function listedEncodedQuery(text: string, table: string): boolean {
  const parsed = parseEncodedQuery(text);
  if (parsed.errors.length > 0 || parsed.labels.length > 0 || parsed.groups.length !== 1 || parsed.orderBy.length > 0 || parsed.groupBy.length > 0)
    return false;
  const keyed = new Set<string>();
  for (const term of parsed.groups[0]!.terms) {
    if (term.or || term.kind !== "condition" || term.field === undefined || term.field.path.length !== 1 || term.operator !== "=") return false;
    const field = term.field.path[0]!;
    const value = term.value ?? "";
    if (term.script || term.valueField !== undefined || spellsJavascript(value) || isNeverTextSearchField(field) || !PLAIN_FIELD.test(field)) return false;
    if (value.trim() !== "" && isNeverRecordKey(table, field)) keyed.add(field);
  }
  const others = neverRecordOtherKeys(table);
  return keyed.has("sys_id") || (others.length > 1 ? others.every((key) => keyed.has(key)) : keyed.size > 0);
}

/** A field's name as the platform spells it: another spelling (capitals, a space) names no field, and a filter on none may select every record. */
const PLAIN_FIELD = /^[a-z0-9_]+$/;

/**
 * Why an encoded query on a record of `tables` (null: one the analyzer cannot type) chooses one by
 * a part of a key (`part`: an operator but `=` and `IN` on a key, a text search) or by a key the
 * instance evaluates or that the analyzer cannot read (`runTime`), FIX-273: the first, or undefined.
 */
export function recordQueryReason(text: string, tables: ReadonlyArray<string | null>): { kind: "part" | "runTime"; why: string } | undefined {
  const parsed = parseEncodedQuery(text);
  if (parsed.errors.length > 0 || parsed.labels.length > 0) return { kind: "runTime", why: "an encoded query the analyzer cannot read" };
  for (const group of parsed.groups) {
    for (const term of group.terms) {
      if (term.kind === "text") return { kind: "part", why: "a text search, which may match a part of a name" };
      if (term.kind !== "condition" || term.field === undefined) continue;
      const field = term.field.path.join(".");
      // The parser reads the pseudo-field in capitals only; the platform's other spellings search too (review round 1).
      if (isNeverTextSearchField(field)) return { kind: "part", why: `a text search (${field}), which may match a part of a name` };
      if (!tables.some((table) => isNeverRecordKey(table, field))) continue;
      const kind = neverRecordKeyOperator(term.operator ?? "");
      if (kind === "part") return { kind: "part", why: `an encoded query on its ${field} with the operator ${term.operator ?? "(none)"}` };
      if (kind === "whole" && (term.script || spellsJavascript(term.value ?? "")))
        return { kind: "runTime", why: `the ${field} it selects it by, a javascript: value the instance evaluates` };
    }
  }
  return undefined;
}

/**
 * A write of a table of a control's named records, or a run of a scheduled job, in a script that
 * chooses such a record by a key it reads at run time or by a part of a key (FIX-273): `g.update()
 * updates records of sys_user_group, in a script that chooses such a record selected by a filter on
 * its name with the operator STARTSWITH, so it may be one of the records the list names …`. `how`:
 * the script's part of the sentence.
 */
export function neverRecordKeyMessage(
  what: string,
  ops: readonly NeverOp[],
  table: string | null,
  hit: NeverHit<NeverRecordMatcher>,
  how: string,
  run = false,
): string {
  const where = table ?? "a table the analyzer cannot determine";
  const does = run ? `runs a scheduled job of ${where}` : `${verbOf(ops)} ${where}`;
  const names = hit.matcher.records.map((record) => `"${record}"`).join(", ");
  return `${what} ${does}, in a script ${how}, so it may be one of the records the list names (${names}), the records of ${rowWhat(hit.row.rule)}, which the script names by no literal: ${LISTED}.`;
}

/** The text scan's effect phrase for a write in a script whose text names a control's record. */
export function neverRecordEffect(hit: NeverHit<NeverRecordMatcher>, from: NameSource = "script"): string {
  return `writes or runs a record in a script ${from === "file" ? "given a --file that names" : "whose text names"} the record "${hit.pattern}", a record of ${rowWhat(hit.row.rule)}, and the scan cannot tell which record it writes; ${LISTED}`;
}

/**
 * The refusal of a run whose script and `javascript:` values hold more sys_ids, together, than
 * `before()` reads (FIX-273): each script holds at most as many, but `before()` reads them all at
 * once, so it cannot tell whether one of them is a control's named record.
 */
export function neverRecordKeysOverFinding(count: number): PolicyFinding {
  const rule = neverRows().find((row) => row.match.some(isRecordMatcher))?.rule ?? "NEVER-CONTROL";
  return {
    rule,
    action: "block",
    resolve: "none",
    line: 1,
    column: 0,
    snippet: "",
    message:
      `The script and the scripts of its javascript: values hold more sys_ids (${count}) than before() reads (${NEVER_RECORD_KEYS_MAX}) ` +
      `where they write a table of a control's named records, so it cannot tell whether one of them is such a record: ${LISTED}.`,
    fix: neverFixOf(rule),
    never: true,
    confidence: "medium",
  };
}

/** The text scan's effect phrase for a write in a script that chooses a record of a control's named records' tables by a key it reads at run time or by a part of a key (FIX-273). */
export function neverRecordKeyEffect(hit: NeverHit<NeverRecordMatcher>, how: string): string {
  const names = hit.matcher.records.map((record) => `"${record}"`).join(", ");
  return `writes or runs a record in a script ${how}, which may be one of the records the list names (${names}), the records of ${rowWhat(hit.row.rule)}, and the scan cannot tell which record it writes; ${LISTED}`;
}

/** What a drop of a table deletes that a row lists, by the kind of the matcher that names it. */
function dropHolds(hit: NeverHit): string {
  const rule = hit.row.rule;
  if ("records" in hit.matcher) return `with the records of ${rowWhat(rule)}`;
  if ("preferences" in hit.matcher) return `with the user preferences of ${rowWhat(rule)}`;
  if ("properties" in hit.matcher)
    return rule === POLICY_PROPERTY_RULE
      ? "with the property ai4snow.policy, which is reserved for the instance owner"
      : `with the properties of ${rowWhat(rule)}`;
  return rowWhat(rule);
}

/**
 * A TableUtils drop of a listed table (FIX-154): `drop() drops sys_audit with every record and
 * field, the instance's evidence …`; `root`: the table the drop names, when the listed one extends it.
 */
export function neverDropMessage(what: string, table: string, hit: NeverHit, root?: string): string {
  const through = root !== undefined && root !== table ? `, which extends ${root},` : "";
  return `${what} drops ${table}${through} with every record and field, ${dropHolds(hit)}: ${LISTED}.`;
}

/** A drop of a table and its extensions, which nothing shows to be none of the listed tables (FIX-154). */
export function neverDropUnknownMessage(what: string, root: string | null, hit: NeverHit): string {
  const where = root === null ? "a table the analyzer cannot determine" : root;
  return `${what} drops ${where} and every table that extends it, which the knowledge does not list, so it may drop ${rowWhat(hit.row.rule)}: ${LISTED}.`;
}

/** The text scan's effect phrases for drops. */
export function neverDropEffect(table: string, hit: NeverHit): string {
  return `drops ${table} with every record and field, ${dropHolds(hit)}; ${LISTED}`;
}

/**
 * A drop of a table the analyzer cannot resolve, in a script that names a table of a control's named
 * records: it may delete them all (FIX-154 review round 1).
 */
export function neverDropRecordsMessage(what: string, hit: NeverHit<NeverRecordMatcher>, from: NameSource = "script"): string {
  const named = from === "argument" ? "whose table argument may spell" : from === "file" ? "given a --file that names" : "that names";
  const table = hit.pattern.endsWith("*") ? `a table matching ${hit.pattern}` : `the table ${hit.pattern}`;
  return `${what} drops a table the analyzer cannot determine, in a script ${named} ${table}, which holds the records of ${rowWhat(hit.row.rule)}: ${LISTED}.`;
}

export function neverDropRecordsEffect(hit: NeverHit<NeverRecordMatcher>, from: NameSource = "script"): string {
  const named = from === "argument" ? "whose table argument may spell" : from === "file" ? "given a --file that names" : "whose text names";
  const table = hit.pattern.endsWith("*") ? `a table matching ${hit.pattern}` : `the table ${hit.pattern}`;
  return `drops a table the scan cannot tell, in a script ${named} ${table}, which holds the records of ${rowWhat(hit.row.rule)}; ${LISTED}`;
}

export function neverDropUnknownEffect(hit: NeverHit): string {
  return `drops a table and every table that extends it, which the scan cannot tell are none of the listed ones, so it may drop ${rowWhat(hit.row.rule)}; ${LISTED}`;
}

/** True for a catalogue row of a TableUtils drop (B-035's `WRITE-SCHEMA`): it deletes its table, every record and field (FIX-154). */
export const isTableDrop = (entry: ApiEntry): boolean => entry.kind === "method" && entry.class === "TableUtils" && entry.rule === "WRITE-SCHEMA";

/** True for a drop that also drops the tables that extend its own: `dropTableAndExtensions()`, and a drop the API page does not list (fail closed). */
export const dropsExtensions = (entry: ApiEntry): boolean => entry.kind === "method" && entry.method !== "drop" && entry.method !== "dropAndClean";

/**
 * The tables a drop the API page does not list may drop (the `drop*` row, which names no table
 * argument; FIX-154 review round 1): the table its TableUtils was made for, and each string any
 * argument may be, as one may name a table; null for a receiver or an argument the analyzer cannot
 * read, and for arguments it does not see (fail closed).
 */
export function unlistedDropTables(
  receiver: readonly AbstractValue[] | undefined,
  args: ReadonlyArray<readonly AbstractValue[] | undefined> | undefined,
): Array<string | null> {
  const tables = new Set<string | null>();
  if (!receiver || receiver.length === 0) tables.add(null);
  else for (const value of receiver) tables.add(value.kind === "Class" && typeof value.table === "string" ? value.table : null);
  if (!args) tables.add(null);
  else for (const values of args) for (const value of values ?? [UNKNOWN]) tables.add(value.kind === "Str" ? value.value : null);
  return [...tables];
}

/** A write to a table the analyzer cannot resolve, in a script that names sys_properties and a listed property; `inFiles`: one of the two only in a `--file`. */
export function neverUnresolvedPropertyMessage(what: string, hit: NeverHit<NeverPropertyMatcher>, inFiles = false): string {
  const where = `${what} writes records of a table the analyzer cannot determine, in a script that names${inFiles ? ", itself or in a --file," : ""} sys_properties and`;
  if (hit.row.rule === POLICY_PROPERTY_RULE) {
    return `${where} ai4snow.policy, ${POLICY_WHY}`;
  }
  return `${where} ${described(hit)}, ${rowWhat(hit.row.rule)}: ${LISTED}.`;
}

// The fallback scan's effect phrases (fallback.ts): `<what>: <effect>. The script does not parse, …`.

export function neverTableEffect(ops: readonly NeverOp[], table: string, rule: string, fieldsUnseen: boolean): string {
  const fields = fieldsUnseen ? ", and the scan cannot tell which fields the script sets" : "";
  return `${verbOf(ops)} ${table}, ${rowWhat(rule)}${fields}; ${LISTED}`;
}

/**
 * A write of a table whose hierarchy the run does not know, in a script that sets a field whose
 * name holds a part of an `extensions` matcher's (FIX-287): `table` null where the analyzer cannot
 * resolve it. With `part`, the script sets a field the analyzer cannot name, and its text holds
 * that part (review round 1).
 */
export function neverHierarchyMessage(
  what: string,
  ops: readonly NeverOp[],
  table: string | null,
  hit: NeverHit<NeverTableMatcher>,
  sets: string,
  part?: string,
): string {
  const script = part === undefined ? `a script that sets ${sets}` : `a script that sets a field the analyzer cannot name and whose text holds ${part}`;
  const doubt =
    table === null
      ? `a table the analyzer cannot determine, in ${script}; the table may extend ${hit.pattern}`
      : `${table} in ${script}; the analyzer does not know whether ${table} extends ${hit.pattern} (the instance's knowledge tells it)`;
  return `${what} ${verbOf(ops)} ${doubt}, so the field may be ${rowWhat(hit.row.rule)}: ${LISTED}.`;
}

/** The text scan's effect phrase for such a write: `part` is the part the script's text holds (FIX-287). */
export function neverHierarchyEffect(ops: readonly NeverOp[], table: string | null, hit: NeverHit<NeverTableMatcher>, part: string): string {
  const where = table ?? "a table the scan cannot tell";
  return `${verbOf(ops)} ${where} in a script whose text holds ${part}; the scan cannot tell which fields the script sets, nor whether the table extends ${hit.pattern}, so a field may be ${rowWhat(hit.row.rule)}; ${LISTED}`;
}

export function neverPropertyEffect(hit: NeverHit<NeverPropertyMatcher>): string {
  if (hit.row.rule === POLICY_PROPERTY_RULE) return "writes the property ai4snow.policy, which is reserved for the instance owner; no flag unlocks that";
  return `writes ${described(hit)}, ${rowWhat(hit.row.rule)}; ${LISTED}`;
}

export function neverMentionEffect(hit: NeverHit<NeverPropertyMatcher>): string {
  if (hit.row.rule === POLICY_PROPERTY_RULE)
    return "writes sys_properties in a script that names ai4snow.policy, which is reserved for the instance owner; no flag unlocks that";
  return `writes sys_properties in a script that names ${described(hit)}, ${rowWhat(hit.row.rule)}; ${LISTED}`;
}

/** A write the scan cannot tie to a table or a property, in a script whose text names a listed one. */
export function neverNamedEffect(hit: NeverHit, from: NameSource = "script"): string {
  const how = from === "script" ? `whose text names ${described(hit)}` : namedBy(hit, from);
  return `writes in a script ${how}, ${rowWhat(hit.row.rule)}, and the scan cannot tell what it writes; ${LISTED}`;
}

// The update set's rows (B-259): calls, class words and preferences.

/** What a call of a row does, for messages. */
const CALL_DOES: Readonly<Record<string, string>> = {
  "WRITE-UPDATESET-SWITCH": "switches the update set or the application that captures the changes of the user the CLI signs in as",
  "WRITE-UPDATESET-LIFECYCLE": "acts on an update set (creates, completes, commits, backs out, retrieves, previews, merges or moves one, or loads updates)",
  "NEVER-IMPERSONATE": "makes the session act as another user",
  "NEVER-DECRYPT": "returns the clear text of an encrypted value",
  "NEVER-TABLEUTILS-DROP": "drops a table or a column of the instance, which nothing brings back",
};

const callDoes = (rule: string): string => CALL_DOES[rule] ?? `changes ${rowWhat(rule)}`;

/** The list's call pattern, as a reader sees it: `glideupdateset.set`, `a method matching setcurrentapplication* of any object`. */
function describedCall(hit: NeverHit<NeverCallMatcher>): string {
  const dot = hit.pattern.lastIndexOf(".");
  const cls = hit.pattern.slice(0, dot);
  const method = hit.pattern.slice(dot + 1);
  if (cls === "*") return `a method matching ${method} of any object`;
  return method === "*" ? `a method of ${cls}` : hit.pattern;
}

/** `us.set() calls glideupdateset.set, which switches the update set …: it is on the never list …`. */
export function neverCallMessage(what: string, hit: NeverHit<NeverCallMatcher>, coarse?: string): string {
  return `${what} calls ${describedCall(hit)}${coarse ? ` (${coarse})` : ""}, which ${callDoes(hit.row.rule)}: ${LISTED}.`;
}

export function neverCallEffect(hit: NeverHit<NeverCallMatcher>, coarse?: string): string {
  return `calls ${describedCall(hit)}${coarse ? ` (${coarse})` : ""}, which ${callDoes(hit.row.rule)}; ${LISTED}`;
}

/** A use of a key-management namespace (B-946): `sn_kmf_ns is used for the operation SYMMETRIC_DECRYPTION, which …`. */
export function neverNamespaceMessage(hit: NeverHit<NeverNamespaceMatcher>, how: string, read: boolean): string {
  return `${hit.pattern} is used ${how}, which ${read ? "" : "may be one that "}${callDoes(hit.row.rule)}: ${LISTED}.`;
}

export function neverNamespaceEffect(hit: NeverHit<NeverNamespaceMatcher>, how: string, read: boolean): string {
  return `is used ${how}, which ${read ? "" : "may be one that "}${callDoes(hit.row.rule)}; ${LISTED}`;
}

/** A reference to a class the catalogues do not know, whose name holds one of the row's words: fail closed. */
export function neverClassMessage(name: string, hit: NeverHit<NeverClassMatcher>): string {
  return `${name} is a class or global whose name holds "${hit.pattern}" and that ai-4-snow does not know, so it may act on an update set: ${LISTED}.`;
}

export function neverClassEffect(name: string, hit: NeverHit<NeverClassMatcher>): string {
  return `${name} is a class or global whose name holds "${hit.pattern}" and that ai-4-snow does not know, so it may act on an update set; ${LISTED}`;
}

/** A write of a listed user preference, by the pattern its name matched. */
export function neverPreferenceMessage(what: string, hit: NeverHit<NeverPreferenceMatcher>): string {
  return `${what} writes ${described(hit)}, which ${callDoes(hit.row.rule)}: ${LISTED}.`;
}

export function neverPreferenceEffect(hit: NeverHit<NeverPreferenceMatcher>): string {
  return `writes ${described(hit)}, which ${callDoes(hit.row.rule)}; ${LISTED}`;
}

/** The listed preferences of a matcher, for a write whose name the analyzer cannot tell. */
const preferenceList = (hit: NeverHit<NeverPreferenceMatcher>): string => hit.matcher.preferences.join(", ");

/** A preference write whose name the analyzer cannot resolve (`nameAtRunTime`). */
export function neverPreferenceRunTimeMessage(what: string, hit: NeverHit<NeverPreferenceMatcher>, why: string): string {
  return `${what} writes a user preference ${why}, so it may be one of ${preferenceList(hit)}, which ${callDoes(hit.row.rule)}: ${LISTED}.`;
}

export function neverPreferenceRunTimeEffect(hit: NeverHit<NeverPreferenceMatcher>, why: string): string {
  return `writes a user preference ${why}, so it may be one of ${preferenceList(hit)}, which ${callDoes(hit.row.rule)}; ${LISTED}`;
}

// ---------------------------------------------------------------------------------------
// Helpers

/** The write methods the catalogue knows (record, property and preference writes): the calls worth a lookup. */
const isWriteMethodName = (name: string): boolean => methodsNamed(name).some((e) => e.dml || e.rule === "WRITE-PROPERTY" || e.rule === "WRITE-PREFERENCE");
/** The calls the never rule judges: the write methods, a TableUtils drop and a run of a scheduled job (FIX-154). */
const isNeverCallName = (name: string): boolean =>
  isWriteMethodName(name) || methodsNamed(name).some((e) => isTableDrop(e) || (e.rule === "EXEC-ASYNC-JOB" && e.method === "executeNow"));

/** Calls that set fields of the record (or element) they are called on. */
const FIELD_SETTERS: ReadonlySet<string> = new Set(["setValue", "setDisplayValue"]);
/** Calls that set fields named in their argument: an encoded query, or a template's fields. */
const QUERY_SETTERS: ReadonlySet<string> = new Set(["applyEncodedQuery", "applyTemplate"]);
/**
 * Methods of a record, an aggregate or a GlideMultipleUpdate that set none of its fields: the read
 * methods of B-967's record rows, and the writes, which write what was set before them (FIX-062
 * review round 1). Any other name may set a field; so may a GlideQuery's writes, whose object holds
 * the fields they set, and `getElement`, whose element is set next (review round 2).
 */
const RECORD_NON_SETTERS: ReadonlySet<string> = new Set([
  ...frameRow("glide-record").methods.filter((name) => name !== "getElement"),
  ...frameRow("glide-aggregate").methods,
  ...NEVER_DML_METHODS,
  "execute",
]);
/** An element's methods that set nothing: its reads on B-967's list. */
const ELEMENT_NON_SETTERS: ReadonlySet<string> = new Set(frameRow("glide-element").methods);
/** Function methods that run (or bind) a function with the value of their first argument as `this`. */
const THIS_METHODS: ReadonlySet<string> = new Set(["call", "apply", "bind"]);
/**
 * The ECMAScript built-ins that may change a record handed to them, or run a function with it as
 * `this` (FIX-062 review round 2): the others only read their arguments. They also hand out other
 * objects' members or methods (`Object.values`, `Reflect.get`, `Function.prototype.call`; FIX-112).
 */
const HANDING_BUILTINS: ReadonlySet<string> = new Set(["Object", "Reflect", "Function", "Array"]);
/** The groups of server globals whose names are no record: a method chosen at run time on one sets no field. */
const NON_RECORD_GLOBALS: ReadonlySet<string> = new Set(["ecmascript", "rhino", "rhino-java", "platform", "wrapper", "platform-internal"]);
/** The record classes whose prototype's methods are a record's own (`GlideRecord.prototype.deleteMultiple`). */
const RECORD_CLASSES: ReadonlySet<string> = new Set(["GlideRecord", "GlideRecordSecure", "GlideAggregate", "GlideQuery"]);

const unwrap = (node: AnyNode): AnyNode => (node.type === "ChainExpression" || node.type === "ParenthesizedExpression" ? unwrap(node.expression) : node);

const positionOf = (node: AnyNode): Position => ({ line: node.loc!.start.line, column: node.loc!.start.column + 1 });

function memberName(node: MemberExpression, ctx: Pick<WalkContext, "values">): string | undefined {
  return staticPropertyName(node) ?? (node.computed ? ctx.values.stringOf(node.property) : undefined);
}

function sourceName(node: AnyNode): string {
  if (node.type === "Identifier") return node.name;
  if (node.type === "MemberExpression" && !node.computed && node.property.type === "Identifier") {
    const object = sourceName(node.object);
    return object === "" ? "" : `${object}.${node.property.name}`;
  }
  return "";
}

/** The tables of the records a value may be: GlideRecord-like and GlideQuery values; null for a table not resolved, and for a value that may be another one. */
function recordTables(values: readonly AbstractValue[]): Array<string | null> {
  return values.flatMap((v) => (v.kind === "GR" || v.kind === "GQ" ? (mayBeOther(v) ? [v.table, null] : [v.table]) : []));
}

/** The record's tables a call's argument may be, as `A4S.mustInsert(gr)` gets its record. */
const argumentTables = (arg: AnyNode | null | undefined, values: Values): Array<string | null> =>
  arg && arg.type !== "SpreadElement" ? recordTables(values.valueOf(arg)) : [];

/** The listed tables a typed record may be: only those count for `.call(gr)` and `gr[m]()`. */
const typedTables = (values: readonly AbstractValue[]): string[] => recordTables(values).filter((t): t is string => t !== null);

/** `gs`'s logging and message methods: their text names no table. */
/** The methods of a record, a query or an element whose arguments are fields and values. */
const FIELD_VALUE_METHODS: ReadonlySet<string> = new Set(
  "get addQuery addOrCondition addEncodedQuery addNullQuery addNotNullQuery where orWhere setValue setDisplayValue getValue getDisplayValue isValidField".split(
    " ",
  ),
);
const GS_TEXT_METHODS: ReadonlySet<string> = new Set(["info", "log", "print", "debug", "warn", "error", "addInfoMessage", "addErrorMessage"]);
/** The ECMAScript error constructors: their message names no table. */
const ERROR_CLASSES: ReadonlySet<string> = new Set([
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "EvalError",
  "URIError",
  "AggregateError",
]);
/** The GlideQuery steps that read: what they give is no query. */
const QUERY_READS: ReadonlySet<string> = new Set(["select", "selectOne", "get", "getBy", "count", "sum", "avg", "min", "max"]);
/** The classes whose first argument is a record's table. */
const TABLE_CLASSES: ReadonlySet<string> = new Set([...RECORD_CLASSES, "GlideMultipleUpdate", "GlideMultipleDelete"]);
/** The platform's classes whose constructor's first argument can only be a table's name (FIX-287 review round 2). */
const NAMED_TABLE_CLASSES: ReadonlySet<string> = new Set([...TABLE_CLASSES, "TableUtils"]);
/** A name of {@link NAMED_TABLE_CLASSES} as a whole word of a text. */
const CLASS_WORDS = new RegExp(`(?<![\\w$])(?:${[...NAMED_TABLE_CLASSES].join("|")})(?![\\w$])`, "g");

/**
 * A record whose fields matter for a row narrowed to fields: one of such a table (at `place`, whose
 * hierarchy adds the tables that extend one, FIX-287), or of a table the analyzer cannot resolve,
 * or a GlideMultipleUpdate (its table is not kept).
 */
const isFieldRecordAt = (v: AbstractValue, place: NeverPlace): boolean =>
  ((v.kind === "GR" || v.kind === "GQ") && (v.table === null || isNeverFieldTable(v.table, place))) ||
  (v.kind === "Class" && Object.hasOwn(GLOBAL_OPS, stripGlobal(v.name)));

const isFieldElementAt = (v: AbstractValue, place: NeverPlace): v is Extract<AbstractValue, { kind: "Element" }> =>
  v.kind === "Element" && (v.table === null || isNeverFieldTable(v.table, place));

/** A name a method may have: what a string handed to code the analyzer does not see may name (FIX-112). */
const METHOD_NAME = /^[A-Za-z_$][\w$]*$/;

/** The values whose members are known: the script's own literals, a string, a record and its elements, none a switch method. */
const KNOWN_MEMBERS: ReadonlySet<AbstractValue["kind"]> = new Set(["Plain", "Str", "GR", "GQ", "Element"]);

/** Function and class literals: their members are the script's own, or of Function.prototype. */
const OWN_LITERALS: ReadonlySet<string> = new Set(["FunctionExpression", "ArrowFunctionExpression", "ClassExpression", "Literal", "TemplateLiteral"]);

/**
 * Whether a member of `receiver` may be a method of a call matcher (FIX-112): of a value the analyzer
 * cannot type, `gs`, a user, a session or a class; not of the script's own literals, a string, a
 * record or its element, nor of an ECMAScript built-in that hands out no other object's methods (`Math`).
 */
const mayHoldMethods = (receiver: AnyNode | undefined, ctx: Pick<FinishContext, "values" | "scopes">): boolean => {
  if (receiver === undefined) return true;
  const node = unwrap(receiver);
  if (OWN_LITERALS.has(node.type)) return false;
  const root = globalName(node, ctx.scopes)?.split(".")[0];
  if (root !== undefined && serverGlobal(root)?.id === "ecmascript" && !HANDING_BUILTINS.has(root)) return false;
  return ctx.values.valueOf(node).some((v) => !KNOWN_MEMBERS.has(v.kind));
};

/**
 * The ops of a call whose method name is one of `names` (each value of a computed key): those of
 * its write methods; every op when a name is not a known string (fail closed).
 */
export function opsOfNames(names: readonly AbstractValue[]): readonly NeverOp[] {
  if (!names.every((v) => v.kind === "Str")) return NEVER_OPS;
  const ops = new Set<NeverOp>();
  for (const v of names)
    if (NEVER_DML_METHODS.has((v as { value: string }).value)) for (const op of neverMethodOps((v as { value: string }).value)) ops.add(op);
  return NEVER_OPS.filter((op) => ops.has(op));
}

/**
 * The ops of `target` run with a record as `this`: a method a record has by name counts as that method,
 * anything else as every op. The method is the record's own only where its owner is nothing but a record,
 * or a record class's prototype, and nothing may have put another function in its place (FIX-285): no
 * `with` around it, no member written by a name the analyzer cannot read, no writer of members run, and
 * no member of the method's name, `prototype`, `__proto__` or the class's name written, nor such a word
 * in a string (invocations.ts `scriptWrites`).
 */
export function opsOfThisCall(target: AnyNode, ctx: WalkContext): readonly NeverOp[] {
  if (target.type !== "MemberExpression") return NEVER_OPS;
  const name = memberName(target, ctx);
  const owner = globalName(target.object, ctx.scopes) ?? aliasedGlobalName(target.object, ctx.scopes);
  const object = ctx.values.valueOf(target.object);
  const classes = object.flatMap((v) => (v.kind === "GR" ? [v.class] : v.kind === "GQ" ? ["GlideQuery"] : []));
  const prototypeOf = owner?.endsWith(".prototype") ? stripGlobal(owner).replace(/\.prototype$/, "") : undefined;
  const ownMethod = (classes.length === object.length && !object.some(mayBeOther)) || (prototypeOf !== undefined && RECORD_CLASSES.has(prototypeOf));
  if (name === undefined || !ownMethod) return NEVER_OPS;
  const writes = scriptWrites(ctx);
  const replaced =
    ctx.ancestors.some((a) => a.type === "WithStatement") ||
    writes.unnamed ||
    writes.writers ||
    [name, "prototype", "__proto__", ...classes, ...(prototypeOf === undefined ? [] : [prototypeOf])].some((word) => writes.names.has(word));
  if (replaced) return NEVER_OPS;
  return NEVER_DML_METHODS.has(name) ? neverMethodOps(name) : [];
}

/** True when a function's own body (not a nested function's) returns a value. */
function returnsValue(fn: AnyNode): boolean {
  const stack: AnyNode[] = childrenOf(fn).map((child) => child.node);
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.type === "ReturnStatement" && node.argument) return true;
    if (!isFunction(node)) stack.push(...childrenOf(node).map((child) => child.node));
  }
  return false;
}

/** A function the script defines: the walk sees its body (in `scope.ts`, which the walk reads too: FIX-112). */
export { isScriptFunction };

/** The functions of the script a callee may be (B-259 review round 8, FIX-062 review round 2): none when it may be another. */
function scriptFunctions(callee: AnyNode, scopes: ScopeAnalysis): AnyNode[] {
  const node = unwrap(callee);
  if (!isScriptFunction(node, scopes)) return [];
  if (node.type !== "Identifier") return [node];
  return scopes.resolve(node)!.definitions.map((d) => (d.kind === "function" ? d.node : d.value!));
}

/**
 * The variable of a function's parameter at position `i` (B-259 review round 8, FIX-062 review
 * round 2): undefined when there is none, so the value goes nowhere; `lost` when the analyzer does
 * not follow the value there (a pattern or a rest parameter, or a body that reads `arguments`).
 */
function parameterAt(fn: AnyNode, i: number, scopes: ScopeAnalysis, readsArguments: (fn: AnyNode) => boolean): Binding | "lost" | undefined {
  if (readsArguments(fn)) return "lost";
  const params = (fn as { params: AnyNode[] }).params;
  if (params.slice(0, i + 1).some((p) => p.type === "RestElement")) return "lost";
  const param = params[i];
  if (param === undefined) return undefined;
  const id = param.type === "AssignmentPattern" ? param.left : param;
  return (id.type === "Identifier" && scopes.resolve(id)) || "lost";
}

/** The values `node` may be: through `a || b`, `c ? a : b`, `(x, a)` and `a = b`. */
function valueRoots(node: AnyNode): AnyNode[] {
  const roots: AnyNode[] = [];
  const stack: AnyNode[] = [node];
  while (stack.length > 0) {
    const n = unwrap(stack.pop()!);
    if (n.type === "LogicalExpression") stack.push(n.right, n.left);
    else if (n.type === "ConditionalExpression") stack.push(n.alternate, n.consequent);
    else if (n.type === "SequenceExpression") stack.push(n.expressions[n.expressions.length - 1]!);
    else if (n.type === "AssignmentExpression" && n.operator === "=") stack.push(n.right);
    else roots.push(n);
  }
  return roots;
}

/** True when `node` names a variable of `held`. */
function isHeld(node: AnyNode, held: ReadonlySet<Binding>, scopes: ScopeAnalysis): boolean {
  if (node.type !== "Identifier") return false;
  const binding = scopes.resolve(node);
  return binding !== undefined && held.has(binding);
}

/** A call, a `new`, or a tagged template, which calls its tag with the template's strings and its substitutions (FIX-062 review round 3). */
type CallLike = CallExpression | NewExpression | TaggedTemplateExpression;

/** The function a call-like runs: a call's callee, a tagged template's tag. */
function calleeOf(node: CallLike): AnyNode {
  return node.type === "TaggedTemplateExpression" ? node.tag : node.callee;
}

/**
 * What a call-like hands the function it runs, and the parameter the first of them goes to: a
 * tag gets the template's strings first, then its substitutions.
 */
function argumentsOf(node: CallLike): { args: readonly AnyNode[]; offset: number } {
  return node.type === "TaggedTemplateExpression" ? { args: node.quasi.expressions, offset: 1 } : { args: node.arguments, offset: 0 };
}

/** `eval(code)` itself, which runs the code with the caller's variables in reach (an indirect one reaches the global ones only). */
function isDirectEval(node: CallLike, scopes: ScopeAnalysis): boolean {
  return node.type === "CallExpression" && node.callee.type === "Identifier" && node.callee.name === "eval" && !scopes.resolve(node.callee);
}

/**
 * The object a destructuring takes a variable from (`var { audit } = d`, `({ audit } = d)`): the
 * variable holds one of its members (FIX-062 review round 3).
 */
function destructuringSource(definition: Definition): AnyNode | undefined {
  if (definition.kind !== "pattern") return undefined;
  const node = definition.node;
  if (node.type === "VariableDeclarator") return node.init ?? undefined;
  if (node.type === "AssignmentExpression") return node.right;
  return undefined;
}

/** The spellings of a call of `Reflect.get`: direct, or run through a method every function has. */
const REFLECT_GETS: ReadonlySet<string> = new Set(["Reflect.get", "Reflect.get.call", "Reflect.get.apply", "Reflect.get.bind"]);

/** The expressions of a list of arguments, with those of an array, a spread, an object or a choice (`a || b`) written in it in their place. */
function writtenParts(args: readonly (AnyNode | null)[]): AnyNode[] {
  const out: AnyNode[] = [];
  const stack: Array<AnyNode | null> = [];
  // One by one: a list may hold more items than a call may take arguments.
  const add = (nodes: readonly (AnyNode | null)[]): void => {
    for (let i = nodes.length - 1; i >= 0; i--) stack.push(nodes[i]!);
  };
  add(args);
  while (stack.length > 0) {
    const next = stack.pop();
    if (!next) continue;
    const node = unwrap(next);
    if (node.type === "SpreadElement") stack.push(node.argument);
    else if (node.type === "ArrayExpression") add(node.elements);
    else if (node.type === "ObjectExpression") add(node.properties.map((p) => (p.type === "SpreadElement" ? p : p.value)));
    else if (PASSES_VALUE.has(node.type)) add(valueParts(node));
    else out.push(node);
  }
  return out;
}

/** The one string a tagged template passes as its first argument, when it has no `${…}`. */
function templateText(node: TaggedTemplateExpression): string | undefined {
  return node.quasi.expressions.length === 0 ? (node.quasi.quasis[0]?.value.cooked ?? undefined) : undefined;
}

// ---------------------------------------------------------------------------------------
// The update set's rows (B-259): receivers, catalogued classes, preference names

/** The classes the call matchers name: counted as catalogued, and looked for when a receiver is untyped. */
const NEVER_CALL_CLASSES = neverCallClasses();
/** In a story frame, with those of the frame's rows (B-947). */
const FRAME_CALL_CLASSES = neverCallClasses({ frame: true });

/** The namespaces of the namespace matchers (B-946). */
const NAMESPACES: ReadonlySet<string> = new Set(NEVER_LIST.rows.flatMap((row) => row.match.filter(isNamespaceMatcher).flatMap((m) => m.namespaces)));

/** The functions nested in a function (or the program), by the node: computed once each. */
const NESTED_FUNCTIONS = new WeakMap<AnyNode, readonly AnyNode[]>();

/** A function nested in `fn` (not `fn` itself) whose source holds the offset `at`, if one does (review round 2). */
function nestedFunctionAt(fn: AnyNode, at: number): AnyNode | undefined {
  let nested = NESTED_FUNCTIONS.get(fn);
  if (!nested) {
    const found: AnyNode[] = [];
    const stack: AnyNode[] = childrenOf(fn).map((child) => child.node);
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (isFunction(node)) found.push(node);
      for (const child of childrenOf(node)) stack.push(child.node);
    }
    nested = found;
    NESTED_FUNCTIONS.set(fn, nested);
  }
  return nested.find((node) => node.start <= at && at < node.end);
}

/**
 * The classes a receiver may be, for the call matchers: a global or an alias of one by its name, a
 * typed value by its class; `untyped` when a value may be anything (a plain value is never a class).
 */
function receiverClasses(object: AnyNode, ctx: Pick<WalkContext, "scopes" | "values">): { classes: string[]; untyped: boolean } {
  const owner = globalName(object, ctx.scopes) ?? aliasedGlobalName(object, ctx.scopes);
  if (owner !== undefined) return { classes: [stripGlobal(owner)], untyped: false };
  const classes = new Set<string>();
  let untyped = false;
  for (const value of ctx.values.valueOf(object)) {
    if (mayBeOther(value)) untyped = true;
    switch (value.kind) {
      case "Class":
        classes.add(stripGlobal(value.name));
        break;
      case "GR":
        classes.add(value.class);
        break;
      case "GQ":
        classes.add("GlideQuery");
        break;
      case "Element":
        classes.add("GlideElement");
        break;
      case "User":
        classes.add("GlideUser");
        break;
      case "Session":
        classes.add("GlideSession");
        break;
      case "Unknown":
        untyped = true;
        break;
      case "Str":
      case "Plain":
        break;
    }
  }
  return { classes: [...classes], untyped };
}

/**
 * True when a catalogue names the global `name` itself: the effect catalogue (an exact global, a
 * class, a receiver of its methods) or the never list's call matchers. A prefix entry (`Packages.*`)
 * does not count: it names what reaching Java does, not what the class is.
 */
function isCatalogued(name: string): boolean {
  const bare = stripGlobal(name);
  return (
    lookupGlobal(bare).some((entry) => entry.name === bare) ||
    knownClass(bare) !== undefined ||
    hasMethods(bare) ||
    NEVER_CALL_CLASSES.has(normalizeNeverClass(bare))
  );
}

/**
 * The roots of the namespaces whose every member may be a class (review round 3): the global object
 * (`global`, `globalThis`), Java's ways (`Packages`, `java`, `org`, … `importPackage`, the one set of
 * java-roots.ts, FIX-159) and `SNC`, the platform's internal classes; the scopes (`x_*`, `sn_*`) are
 * by prefix.
 */
const NAMESPACE_ROOTS: ReadonlySet<string> = new Set(["SNC", "global", "globalThis", ...JAVA_ROOTS]);

/** True when a global's dotted name is a namespace, the global object, or a member of one. */
export function isNamespaceName(name: string): boolean {
  const dot = name.indexOf(".");
  const root = dot < 0 ? name : name.slice(0, dot);
  return NAMESPACE_ROOTS.has(root) || scopeNamespace(root) !== undefined;
}

/** True when a name is a namespace's own (a root or a scope's), so it names a namespace in any case. */
function isNamespaceRoot(name: string): boolean {
  return NAMESPACE_ROOTS.has(name) || scopeNamespace(name) !== undefined;
}

/**
 * True when a member's name may name a namespace object rather than a class or a constant (B-259
 * review round 8): one that does not start with a capital, an unknown one, or a namespace's own.
 */
function mayNameNamespaceObject(key: string | undefined): boolean {
  return key === undefined || !/^[A-Z]/.test(key) || isNamespaceRoot(key);
}

/**
 * True when a global's dotted name may be a namespace object (B-259 review round 8): a namespace or
 * the global object, or a member of one each step of whose path may name one
 * (`Packages.java.lang`, `global.x_kg_app`); a capitalised member is a class or a constant.
 */
function isNamespaceObjectName(name: string): boolean {
  return isNamespaceName(name) && name.split(".").slice(1).every(mayNameNamespaceObject);
}

/** The first index of an ascending list whose value is at least `value`; the list's length when none is. */
function firstAtOrAfter(sorted: ArrayLike<number>, value: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid]! < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** How a search follows its steps: each one's answer, what it leads to, and where answers are kept. */
interface StepSearch<S, A> {
  /** What a step met again is known by (a variable, a node); none for a step met once. */
  identity(step: S): object | undefined;
  /** A step's answer kept from an earlier search: found, none (`null`), or not known. */
  known(step: S): { found: A } | null | undefined;
  /** A step's own answer, or the steps it leads to. */
  expand(step: S): { found: A } | S[];
  /** Keeps a step's answer: found, or none (`undefined`). */
  learn(step: S, found: A | undefined): void;
}

/**
 * The first answer the steps lead to, if any (review round 6): a depth-first search without
 * recursion that follows each step once, however long the chain, and closes a cycle where it
 * closes. Strongly connected steps (Tarjan) answer together, so a search that finds nothing keeps
 * "none" for every step it met, and one that finds an answer keeps it for every step on the way.
 */
function searchSteps<S, A>(first: S, how: StepSearch<S, A>): A | undefined {
  interface Frame {
    steps: S[];
    next: number;
    index: number;
    low: number;
    step: S;
  }
  const indexOf = new Map<object, number>();
  const open = new Set<object>();
  const component: Array<{ step: S; key: object; index: number }> = [];
  const frames: Frame[] = [];
  let count = 0;
  const enter = (step: S): { found: A } | undefined => {
    const key = how.identity(step);
    const seen = key === undefined ? undefined : indexOf.get(key);
    if (seen !== undefined) {
      const top = frames[frames.length - 1];
      if (top && open.has(key!)) top.low = Math.min(top.low, seen);
      return undefined;
    }
    const known = how.known(step);
    if (known !== undefined) return known ?? undefined;
    const next = how.expand(step);
    if (!Array.isArray(next)) return next;
    const index = count++;
    if (key !== undefined) {
      indexOf.set(key, index);
      open.add(key);
      component.push({ step, key, index });
    }
    frames.push({ steps: next, next: 0, index, low: index, step });
    return undefined;
  };
  let found = enter(first);
  while (!found && frames.length > 0) {
    const top = frames[frames.length - 1]!;
    if (top.next < top.steps.length) {
      found = enter(top.steps[top.next++]!);
      continue;
    }
    frames.pop();
    const parent = frames[frames.length - 1];
    if (parent) parent.low = Math.min(parent.low, top.low);
    if (top.low !== top.index) continue;
    // The first step of a component: none of its steps leads to an answer.
    while (component.length > 0 && component[component.length - 1]!.index >= top.index) {
      const member = component.pop()!;
      open.delete(member.key);
      how.learn(member.step, undefined);
    }
  }
  if (!found) return undefined;
  // The steps on the way lead to the answer, and so does every step of a component still open: it
  // reaches the component's first step, which is on the way.
  for (const frame of frames) how.learn(frame.step, found.found);
  for (const member of component) how.learn(member.step, found.found);
  return found.found;
}

/** ECMAScript's own methods called on a value read it as data (`push.Commits.forEach(…)`); `call`, `apply` and `bind` run it. */
export const BUILTIN_METHODS: ReadonlySet<string> = new Set(
  [...UNTYPED_METHODS].filter((method) => method !== "call" && method !== "apply" && method !== "bind"),
);

/** The calls whose first argument is used as a class: built, run or extended. */
export const CLASS_ARGUMENT_CALLEES: ReadonlySet<string> = new Set(["Reflect.construct", "Reflect.apply", "Object.extendsObject"]);

/**
 * ECMAScript's own methods that read a class-word member as data when called directly on it
 * (FIX-110): not `call`, `apply` and `bind`, which run it, and not `exec` and `test`, which a class
 * may hold as static factories, nor a Glide method, which only a member typed as a record has.
 */
export const DATA_METHODS: ReadonlySet<string> = new Set(
  frameRow("ecmascript-values").methods.filter((method) => !["call", "apply", "bind", "exec", "test", "valueOf"].includes(method)),
);

/**
 * The ECMAScript methods whose value is a primitive, a list of strings or nothing: no class comes
 * out of them (FIX-110). What the others give (`find`, `slice`, `map`) goes on as the member did.
 */
export const PRIMITIVE_METHODS: ReadonlySet<string> = new Set(
  [...DATA_METHODS].filter(
    (method) =>
      /^(?:to[A-Z]|get[A-Z]|set[A-Z])/.test(method) ||
      [
        "hasOwnProperty",
        "isPrototypeOf",
        "propertyIsEnumerable",
        "every",
        "some",
        "findIndex",
        "findLastIndex",
        "forEach",
        "includes",
        "indexOf",
        "lastIndexOf",
        "join",
        "push",
        "unshift",
        "charAt",
        "charCodeAt",
        "codePointAt",
        "endsWith",
        "startsWith",
        "localeCompare",
        "normalize",
        "padEnd",
        "padStart",
        "repeat",
        "replace",
        "replaceAll",
        "search",
        "split",
        "substr",
        "substring",
        "trim",
        "trimEnd",
        "trimStart",
      ].includes(method),
  ),
);

/**
 * The global functions a class-word member may be handed to as data (FIX-110): `gs`'s logging and
 * message methods, which write it as text, and the ECMAScript functions that turn it into a
 * primitive.
 */
export const DATA_FUNCTIONS: ReadonlySet<string> = new Set([
  "String",
  "Number",
  "Boolean",
  "parseInt",
  "parseFloat",
  "isNaN",
  "isFinite",
  "encodeURI",
  "encodeURIComponent",
  "decodeURI",
  "decodeURIComponent",
  "escape",
  "unescape",
  "JSON.stringify",
  "gs.info",
  "gs.log",
  "gs.print",
  "gs.debug",
  "gs.warn",
  "gs.error",
  "gs.addInfoMessage",
  "gs.addErrorMessage",
  "gs.getMessage",
]);

/**
 * The globals the functions of {@link DATA_FUNCTIONS} hang on, and the run's parameters' (`A4S`): a
 * script that writes a member of one of these names (`this.gs = f`, `global.String = f`) may have
 * replaced it (FIX-110).
 */
export const DATA_ROOT_NAMES: ReadonlySet<string> = new Set([...[...DATA_FUNCTIONS].map((name) => name.split(".")[0]!), "A4S"]);

/** The globals whose members are data functions (`gs.info`, `JSON.stringify`) or give data (`JSON.parse`): a write of any member of one may replace it (FIX-110). */
export const DATA_OWNERS: ReadonlySet<string> = new Set(["gs", "JSON"]);

/**
 * The classes whose objects the analyzer types as records, elements, queries, the user or the
 * session: a script that writes one of these names may have replaced it (review round 2).
 */
export const RECORD_CLASS_NAMES: ReadonlySet<string> = new Set([
  "GlideRecord",
  "GlideRecordSecure",
  "GlideAggregate",
  "GlideQuery",
  "GlideElement",
  "GlideUser",
  "GlideSession",
]);

/** The calls that write a member by a name they take, or a getter: after one, a data function or root may be another. */
const REFLECTIVE_WRITERS: ReadonlySet<string> = new Set([
  "Object.defineProperty",
  "Object.defineProperties",
  "Object.assign",
  "Object.setPrototypeOf",
  "Reflect.set",
  "Reflect.defineProperty",
  "Reflect.setPrototypeOf",
]);

/** The logical assignments: the target keeps the value it is given, and the walk does not follow it there. */
const LOGICAL_ASSIGNMENTS: ReadonlySet<string> = new Set(["||=", "&&=", "??="]);

/**
 * How a class-word member's value is used, as the walk climbs from it (FIX-110):
 * - `data`: it goes only to a comparison, a string, a log call, a test, an ECMAScript method
 *   called directly on it whose value is a primitive or goes nowhere else, or nowhere;
 * - `alias`: it goes, through `?:`, `||`, `&&`, `??`, a comma or an assignment, to a local whose
 *   own uses decide;
 * - `call`: it is called or a tag's function (a method of the value, for a lower-case name);
 * - `construct`: it is built (`new`, `Reflect.construct`, `Reflect.apply`, `Object.extendsObject`),
 *   its `prototype` read, or the class of `instanceof`;
 * - `through`: a call goes through it (a static method, or a call on what an ECMAScript method of
 *   it gives);
 * - `plain`: it goes anywhere else, so code the analyzer does not follow may build it: handed to a
 *   call, held in an array, an object or a member, returned from a function, thrown, spread.
 */
export type ClassWordUse = "data" | "alias" | "call" | "construct" | "through" | "plain";

/**
 * Whether a class-word member counts as class use (FIX-110): on any use but data, except that a
 * lower-case one called directly is a method of its value (`tx.commit()`), and that a member of a
 * value that holds no class (`exempt`: a record typed by the analyzer, parsed data, the script's
 * own member) counts only where it is used as a class.
 */
export function classWordCounts(use: ClassWordUse, upper: boolean, exempt: boolean): boolean {
  switch (use) {
    case "data":
    case "alias":
      return false;
    case "call":
      return upper;
    case "construct":
      return true;
    case "through":
      return upper || !exempt;
    case "plain":
      return !exempt;
  }
}

/**
 * The class matcher a reference meets (B-259; review round 3): `key` is a global the script does
 * not bind (`owner` undefined), a member of the global object (`global`, `globalThis`), or a member
 * of the global `owner`. Any member of a namespace counts on any use. A global the script does not
 * bind counts on any use when its name starts with a capital, and in lower case where it is
 * created, called or read from (`classUse`), not as a value (`updateSetId`). A member of any other
 * global (`gs`, `JSUtil`, `A4S.params`, one the analyzer does not know) counts only when its name
 * starts with a capital and it is used as a class (`classUse`: built, called, its prototype read, or
 * the callee chain of a call passing through it). With `anyCase` (FIX-110, which adds to B-259's
 * counting), such a member counts in any letter case where `classUse` says, as
 * {@link classWordCounts} decides it, but a member of an ECMAScript built-in. The reference counts
 * when `key` holds a class word and no catalogue names it.
 */
export function neverClassReference(
  owner: string | undefined,
  key: string,
  classUse = true,
  anyCase = false,
): { name: string; hit: NeverHit<NeverClassMatcher> } | undefined {
  let name: string;
  if (owner === undefined || owner === "global" || owner === "globalThis") {
    if (!classUse && !/^[A-Z]/.test(key)) return undefined;
    name = key;
  } else {
    if (!isNamespaceName(owner) && (serverGlobal(owner.split(".")[0]!)?.id === "ecmascript" || (!anyCase && !/^[A-Z]/.test(key)) || !classUse))
      return undefined;
    name = `${owner}.${key}`;
  }
  const hit = neverClassWordHit(key);
  return hit && !isCatalogued(name) ? { name: stripGlobal(name), hit } : undefined;
}

/** A member of a namespace whose name, in any case, holds a class word that no catalogue names (review round 3). */
export function neverClassWordMember(key: string): { name: string; hit: NeverHit<NeverClassMatcher> } | undefined {
  const hit = neverClassWordHit(key);
  return hit && !isCatalogued(key) ? { name: key, hit } : undefined;
}

/** The comparison operators that select a preference by its name: anything else selects names the analyzer cannot list. */
const NAME_EQUALITY: ReadonlySet<string> = new Set(["=", "IN"]);
/** What a script says when it reaches a GlideUser or its preferences (FIX-111). */
export const USER_WORDS: readonly string[] = ["getUser", "GlideUser", "setPreference", "savePreference", NEVER_PREFERENCE_TABLE];
/** The methods of a GlideUser that write a preference, as the test of a spelled name reads them. */
const PREFERENCE_METHODS: readonly string[] = ["setpreference", "savepreference"];
/** The field that holds a user preference's name. */
const PREFERENCE_NAME_FIELD = "name";
/** The methods that filter a record or a GlideQuery by a field: `(field, value)`, `(field, op, value)`. */
const NAME_FILTERS: ReadonlySet<string> = new Set(["addQuery", "addOrCondition", "where", "orWhere"]);
/** The filters FIX-273 reads a key from: B-259's, and `addCondition` of a join query or a condition (review round 1). */
const RECORD_KEY_FILTERS: ReadonlySet<string> = new Set([...NAME_FILTERS, "addCondition"]);
/** A record's runs of its query that take the filter `addQuery` takes: one argument an encoded query, two a field and a value (FIX-273 review round 2). */
const QUERY_RUNS: ReadonlySet<string> = new Set(["query", "_query", "queryNoDomain"]);
/** The classes whose prototype's methods are a record's, a query's or a multiple write's (FIX-273 review round 2). */
const RECORD_KEY_CLASSES: ReadonlySet<string> = new Set([
  "GlideRecord",
  "GlideRecordSecure",
  "GlideAggregate",
  "GlideQuery",
  "GlideMultipleUpdate",
  "GlideMultipleDelete",
]);
/** The methods whose argument is an encoded query (applyEncodedQuery also sets the fields it names). */
const ENCODED_QUERY_METHODS: ReadonlySet<string> = new Set(["addEncodedQuery", "applyEncodedQuery"]);
/** The GlideQuery writes whose object argument sets fields. */
const GLIDE_QUERY_WRITES: ReadonlySet<string> = new Set(["insert", "update", "insertOrUpdate", "updateMultiple"]);
/**
 * The methods FIX-273 reads a record's key from: its filters, loads, query runs and field sets. Taken
 * where the walk reads no call of them (`call`, `apply`, `bind`, a variable, an object, `Reflect.apply`,
 * the prototype, destructuring), their arguments go unread, so the key is one read at run time (review round 2).
 */
const RECORD_KEY_METHODS: ReadonlySet<string> = new Set([
  ...RECORD_KEY_FILTERS,
  ...NEVER_NULL_FILTERS.keys(),
  ...ENCODED_QUERY_METHODS,
  ...QUERY_RUNS,
  "get",
  "setValue",
  "setDisplayValue",
  "setNewGuidValue",
  "applyTemplate",
]);
/** The classes of the records a listed form pins (FIX-273 review round 5). */
const LISTED_CLASSES: ReadonlySet<string> = new Set(["GlideRecord", "GlideRecordSecure", "GlideMultipleUpdate", "GlideMultipleDelete"]);
/** The calls that choose a listed form's record (FIX-273 review round 5). */
const LISTED_CHOICES: ReadonlySet<string> = new Set(["get", "addQuery", "addEncodedQuery"]);
/** The writes of a listed form's chosen record (FIX-273 review round 5): a multiple write's `execute()` among them. */
const LISTED_WRITES: ReadonlySet<string> = new Set(["update", "deleteRecord", "updateMultiple", "deleteMultiple", "execute"]);
/** The methods of a GlideRecord a listed form takes (FIX-273 review round 5): its choice, its run, its writes, its field sets and reads. */
const LISTED_RECORD_METHODS: ReadonlySet<string> = new Set([
  "get",
  "addQuery",
  "addEncodedQuery",
  "query",
  "next",
  "hasNext",
  "update",
  "deleteRecord",
  "updateMultiple",
  "deleteMultiple",
  "insert",
  "initialize",
  "newRecord",
  "setValue",
  "setDisplayValue",
  "getValue",
  "getDisplayValue",
  "getUniqueValue",
  "getRowCount",
  "isValidRecord",
  "getTableName",
  "setWorkflow",
  "autoSysFields",
]);
/** The methods of a multiple write a listed form takes (FIX-273 review round 5). */
const LISTED_MULTIPLE_METHODS: ReadonlySet<string> = new Set(["addQuery", "addEncodedQuery", "execute", "setValue"]);
/** An element's methods a listed form's record may call on a field it reads (FIX-273 review round 5): they read it as text (an operator's `valueOf` too, in `PIN_METHODS`). */
const LISTED_ELEMENT_READS: ReadonlySet<string> = new Set(["toString", "getValue", "getDisplayValue"]);
/**
 * The names whose methods or classes a record's pin trusts (FIX-273 review rounds 4 and 5): set or
 * defined by the script on any object, they may not be the platform's.
 */
const PIN_METHODS: ReadonlySet<string> = new Set([
  ...RECORD_KEY_METHODS,
  "parse",
  ...LISTED_RECORD_METHODS,
  ...LISTED_MULTIPLE_METHODS,
  ...LISTED_ELEMENT_READS,
  "valueOf",
  ...LISTED_CLASSES,
]);
/** The classes whose prototype, named, may change a pinned record's methods or its elements' (FIX-273 review rounds 4 and 5). */
const PIN_CLASSES: ReadonlySet<string> = new Set([...RECORD_KEY_CLASSES, "GlideElement"]);
/** The calls that give an object's prototype (FIX-273 review round 4). */
const PROTOTYPE_GETTERS: ReadonlySet<string> = new Set(["Object.getPrototypeOf", "Reflect.getPrototypeOf"]);
/** The methods that define a member by its name (FIX-273 review round 4). */
const MEMBER_DEFINERS: ReadonlySet<string> = new Set(["defineProperty", "defineProperties", "__defineGetter__", "__defineSetter__"]);
/** A fact of a binding: the script names its preference (a name filter, or a name set on it). */
const PREFERENCE_NAMED = "never.preferenceNamed";
/** A fact of a binding: a record of it is loaded by another field than its name (`get(sys_id)`), which its name filter does not select (review round 1). */
const PREFERENCE_LOADED_OTHERWISE = "never.preferenceLoadedOtherwise";
/** A fact of a binding: the script sets its record's name (an assignment, `setValue`, an element's setter), not only filters by it (review round 2). */
const PREFERENCE_NAME_SET = "never.preferenceNameSet";
/** The GlideRecord filters that change the record they are called on; GlideQuery's `where` calls return a new query (review round 2). */
const RECORD_FILTERS: ReadonlySet<string> = new Set(["addQuery", "addOrCondition"]);
/** How to write a control's table's record the never list lets pass (FIX-273): in a listed form, by a key the analyzer reads. */
const RECORD_PIN_FIX =
  "Choose the record by a literal or a --file's key, in a listed form: var g = new GlideRecord('<table>'); then one g.get('<sys_id>'), g.get('<key>', v), g.addQuery('<key>', v) or g.addEncodedQuery('<key>=<value>') of a plain key of the table (name, sys_id, or the reference that joins it), with v a literal or a --file's parameter; then write it straight after, in the same block, or straight inside if (g.get(…)), or after g.query(); inside if (g.next()) or while (g.next()). The never list refuses a record of these tables that a script chooses otherwise, whatever the flags.";
/** `f(x)` where `x` is defined. */
const mapDefined = <T, U>(value: T | undefined, f: (value: T) => U): U | undefined => (value === undefined ? undefined : f(value));
/** The wrapper's helpers that write the record they are given (FIX-273). */
const HELPER_WRITES: ReadonlySet<string> = new Set(["mustInsert", "mustUpdate"]);
/** The multiple writes, whose records their filters choose (FIX-273). */
const MULTIPLE_WRITES: ReadonlySet<string> = new Set(["GlideMultipleUpdate", "GlideMultipleDelete"]);
/** The OR conditions of a filter: each widens the conditions it joins (review round 1). */
const OR_FILTERS: ReadonlySet<string> = new Set(["addOrCondition", "orWhere", "orWhereNull", "orWhereNotNull"]);
/** The calls a chain of joined conditions goes back through: a condition's `addOrCondition`, a GlideQuery's `where` calls. */
const CHAIN_CONDITIONS: ReadonlySet<string> = new Set(["addOrCondition", "where", "orWhere", "whereNull", "orWhereNull", "whereNotNull", "orWhereNotNull"]);

/** A term of an encoded query on the preference's name. */
const isNameTerm = (term: QueryTerm): boolean =>
  term.kind === "condition" && term.field !== undefined && normalizeNeverName(term.field.path[0] ?? "") === PREFERENCE_NAME_FIELD;

/**
 * True when an encoded query selects names the analyzer cannot list (review round 1): an `^OR`
 * that joins a name term to another condition, or `^NQ` queries one of which has no term chain of
 * names only (an OR of whole queries, one of which selects any name).
 */
function encodedQueryWidens(parsed: EncodedQuery): boolean {
  let bounded = 0;
  for (const group of parsed.groups) {
    const chains: QueryTerm[][] = [];
    for (const term of group.terms) {
      if (term.or && chains.length > 0) chains[chains.length - 1]!.push(term);
      else chains.push([term]);
    }
    if (chains.some((chain) => chain.some(isNameTerm) && !chain.every(isNameTerm))) return true;
    if (chains.some((chain) => chain.every(isNameTerm))) bounded++;
  }
  return parsed.groups.length > 1 && bounded < parsed.groups.length;
}

/** A value that may be a record of the user preferences: of that table, of a table the analyzer cannot resolve, or untyped. */
const mayBePreference = (values: readonly AbstractValue[]): boolean =>
  values.some(
    (v) =>
      ((v.kind === "GR" || v.kind === "GQ") && (v.table === null || normalizeNeverName(v.table) === NEVER_PREFERENCE_TABLE)) ||
      isUntyped(v) ||
      (v.kind === "Class" && Object.hasOwn(GLOBAL_OPS, stripGlobal(v.name))),
  );

/** A GlideUser: the session's user (`gs.getUser()`), or one made by `new GlideUser()` (review round 2). */
const isUserValue = (v: AbstractValue): boolean => v.kind === "User" || (v.kind === "Class" && stripGlobal(v.name) === "GlideUser");

/** A value that is a record typed to the user preferences. */
const isPreferenceRecord = (v: AbstractValue): boolean =>
  (v.kind === "GR" || v.kind === "GQ") && v.table !== null && normalizeNeverName(v.table) === NEVER_PREFERENCE_TABLE;

/**
 * A hit of a call pattern of one class and one method (or method prefix), not `*.m` nor `c.*`: what
 * a receiver the analyzer cannot type may meet, in a script that names the class.
 */
const isNamedCall = (hit: NeverHit<NeverCallMatcher> | undefined): boolean => hit !== undefined && !hit.pattern.startsWith("*.") && !hit.pattern.endsWith(".*");

// ---------------------------------------------------------------------------------------
// The walk rule

interface Site {
  position: Position;
  what: string;
  /** The record (or object) the write or call is on, when the analyzer has its node: for the preference rows' names. */
  receiver?: AnyNode;
  /** The record a multiple write made where it is written writes: the variable that holds it, for the key that pins it (FIX-273). */
  record?: AnyNode;
  /** "medium" for a write code the analyzer does not see may make (FIX-285's escapes): the finding's confidence. */
  confidence?: Confidence;
}

/**
 * The definitions of a variable that may reach a use of it, when fewer than all do (review round
 * 2), as bounds: `own`, and those within `from` and `to` but the ones around the use.
 */
interface Reaching {
  own: Definition;
  from: number;
  to: number;
  /** The definitions around the use (its own assignment), which run after it reads the variable. */
  around: readonly Definition[];
}

interface WriteSite extends Site {
  ops: readonly NeverOp[];
  /** The definitions of the receiver variable that may reach the write, when fewer than all do (review round 2). */
  reaching?: Reaching;
  /** The receiver variable may be a `with` object's member at run time (review round 3): its record names nothing. */
  shadowed?: boolean;
  /** A TableUtils drop of the table, which deletes every record and field (FIX-154). */
  dropped?: boolean;
}

/** A write of a record of a table that also holds a control's named records (FIX-154), judged once the script's strings are known. */
interface RecordSite extends WriteSite {
  table: string;
  hit: NeverHit<NeverRecordMatcher>;
}

/** A run of a scheduled job (`gs.executeNow(job)`, FIX-154): the tables its record may be, null for one the analyzer cannot resolve. */
interface JobRunSite extends Site {
  tables: ReadonlyArray<string | null>;
  /** The job's record as the call gives it, for whether a literal key pins it (FIX-273). */
  record?: AnyNode;
}

interface FieldSite extends WriteSite {
  /** The table written; null when the analyzer cannot resolve it and the script names the matcher's table. */
  table: string | null;
  hit: NeverHit<NeverTableMatcher>;
  /** With a table the analyzer cannot resolve: how the script comes to the listed name. */
  from?: NameSource;
}

/** A write of a `sys_user_preference` record (B-259), or of a table the analyzer cannot resolve in a script that names it. */
interface PreferenceSite extends WriteSite {
  /** The table is not resolved: the names of the whole script decide. */
  unresolved?: boolean;
  /** A GlideQuery write whose object sets the name. */
  namedByObject?: boolean;
}

/**
 * A call, on values the analyzer cannot type, of a method whose name it cannot tell, with a first
 * argument that may be any name (FIX-111): `u[m](name, v)`. Judged once the script's names are known.
 */
interface ChosenCallSite extends Site {
  readonly on: readonly AnyNode[];
  /** The expression that names the method. */
  readonly method?: AnyNode;
  /** What the method is read from, a member or a function's result: it counts when the script puts one chosen at run time there. */
  readonly keptMethod?: AnyNode;
}

/** A method chosen at run time (the expression that names it) that the script puts in a member of an object, or returns. */
interface PlacedMethod {
  readonly method: AnyNode;
  /** The member's name; undefined when the analyzer cannot tell it, and then `object` is the variable it is put in. */
  readonly name?: string | undefined;
  readonly object?: Binding | undefined;
  /** The function that returns it. */
  readonly fn?: AnyNode;
}

/** A member of a value the analyzer cannot type, whose name a call matcher of a class has (B-259). */
interface UntypedCallSite extends Site {
  method: string;
}

/** A write of a `sys_properties` record, with what the call names when it is written out (`p.update()`). */
interface RowSite extends Site {
  call?: { readonly record: AnyNode; readonly method: string; readonly args: readonly AnyNode[] };
}

/** A property write whose name is judged after the walk: an expression, or none the analyzer can tell. */
interface NameSite extends Site {
  name: AnyNode | undefined;
  unseen: UnseenName;
}

/** A string that names `sys_properties`, with the record it creates when it stands in that creation. */
interface TableMention {
  /** The creation whose table it is; undefined when the string stands elsewhere. */
  creation?: AnyNode;
  /** It is read in place, and nothing else gets the record. */
  read: boolean;
}

/** A member by a name the analyzer cannot read (B-259 review round 8). */
interface UnnamedSite extends Site {
  /** Its name is a for-in loop's key: it names an enumerable member of what the loop reads (FIX-112). */
  forIn?: boolean;
  /** It is called (directly, by `new`, as a tag, or through `call`, `apply` or `bind`), not only taken. */
  called?: boolean;
  /** It is only printed: a whole argument of a `gs` log call (`gs.info(row[k])`). */
  printed?: boolean;
}

/** What a call passes as the name of a field or a property: one known string, or none it can tell. */
type FirstName = { node: AnyNode | null | undefined } | { text: string | undefined };

/**
 * The fields the never rule counts as set anywhere in the script, for the rows narrowed to fields:
 * their names, and whether a field the analyzer cannot name is set (FIX-062 review round 1). Left at
 * the end of the walk, so that `before()`'s targets of such a table carry what the rule judged.
 * Asked only for a target that needs them: counting reads the arguments of every call.
 */
export interface NeverFields {
  names(): ReadonlySet<string>;
  unnamed(): boolean;
}

/**
 * What a class-word member may go to as data, as the script lets the analyzer trust it (FIX-110):
 * its data functions, `JSON.parse`, the run's parameters (`A4S.params`), a record's type.
 */
export interface DataTrust {
  calls: boolean;
  json: boolean;
  params: boolean;
  records: boolean;
  /**
   * The global names the script's `javascript:` values' scripts read are the platform's (FIX-265):
   * the script writes no member of what may be the global object nor of a platform global, assigns
   * no name it does not declare (with `--raw`, gives none a value at its top), hands neither on,
   * runs no writer of members and no code from a string, and has no `with`. Where it may have, a
   * write of such a value's script is held (query-body.ts).
   */
  globals: boolean;
  /** Where `globals` is false: the first change in the script's order, by its place and its line's excerpt, which a held write names (FIX-265). */
  globalsAt?: Position & { snippet: string };
}

/** Nothing trusted: a `javascript:` value's script whose script around it no walk read (FIX-113). */
export const NO_DATA_TRUST: DataTrust = { calls: false, json: false, params: false, records: false, globals: false };

/** The names of the global object itself. */
const GLOBAL_OBJECT_NAMES: ReadonlySet<string> = new Set(["global", "globalThis"]);

/**
 * True for a global of the platform (or the global object): one a catalogue names that ECMAScript
 * does not (FIX-265). Its members are the platform's functions a query's script value reads.
 */
export const isPlatformGlobal = (name: string): boolean =>
  GLOBAL_OBJECT_NAMES.has(name) ||
  knownClass(name) !== undefined ||
  (serverGlobal(name) !== undefined && serverGlobal(name)?.id !== "ecmascript") ||
  CATALOGUE.globals.some((entry) => entry.name === name || entry.name.startsWith(`${name}.`));

/**
 * True when a reference to a global goes on as a value (FIX-265): anywhere but as a member's object,
 * a call's, a `new`'s or a tag's callee, an operand of `typeof`, `instanceof`, a comparison or
 * arithmetic, a test, a template's part or a statement of its own.
 */
const handsOn = (parent: AnyNode | undefined, key: string): boolean => {
  switch (parent?.type) {
    case "MemberExpression":
      return key !== "object";
    case "CallExpression":
    case "NewExpression":
      return key !== "callee";
    case "TaggedTemplateExpression":
      return key !== "tag";
    case "UnaryExpression":
      return parent.operator === "delete";
    case "IfStatement":
    case "WhileStatement":
    case "DoWhileStatement":
    case "ForStatement":
    case "ConditionalExpression":
    case "SwitchCase":
      return key !== "test";
    case "SwitchStatement":
      return key !== "discriminant";
    case "BinaryExpression":
    case "TemplateLiteral":
    case "ExpressionStatement":
      return false;
    default:
      return true;
  }
};

/** Where the never rule leaves its fields: set in `finish`, when the walk ran to its end. */
export interface NeverFieldsSink {
  neverFields?: NeverFields;
  /** The tables the script writes through references, with the fields it sets there (undefined: one it cannot name), for `before()`'s targets (B-946): set in `finish`. */
  neverReferenced?: ReadonlyMap<string, ReadonlySet<string | undefined>>;
  /** The sys_ids `before()` reads, where the script writes a table of a control's named records (FIX-273): set in `finish`. */
  recordKeys?: string[];
  /** What the script lets the never rule trust (FIX-110), for the scripts of its `javascript:` values (FIX-113): set in `finish`. */
  dataTrust?: () => DataTrust;
  /** The same, of the script alone, with what the scripts of its own `javascript:` values replace, not what the script around it does (FIX-156): set in `finish`. */
  ownTrust?: () => DataTrust;
}

/** What the scripts of a script's `javascript:` values may replace (FIX-156): a data function or root, a data owner's member, a record class. */
export interface ValueScriptWrites {
  replaced: boolean;
  recordClassWritten: boolean;
}

/**
 * The never list's rows as one rule of the shared walk: those of scope `everywhere`, and in a story
 * frame (`frame`) the calls of the frame's rows too (B-947). `raw`: the
 * script is sent without the wrapper (`--raw`), which refuses nothing at run time (FIX-112).
 * `around`: the script's text around the code judged, when that code is the script of a
 * `javascript:` value of the script (FIX-113), which runs with no wrapper around it either.
 * `trust`: for such code, what the script around it lets the analyzer trust, as the value's script
 * runs after what that script may have replaced: the code's own trust holds only where that one
 * does, and `A4S` there is no wrapper's, so no run's parameters (FIX-110). `knowledge`: the tables
 * that extend a table `dropTableAndExtensions()` drops (FIX-154). `before`: whether a wrapper's
 * `before()` reads the run's targets, the sys_ids FIX-273 hands it among them: by default unless
 * `raw`; for a value's script, which runs inside the run, unless the run is `--raw`'s.
 */
export function neverRule(
  options: Pick<AnalyzeOptions, "files" | "raw" | "knowledge" | "frame"> & {
    around?: string;
    trust?: () => DataTrust;
    tracker?: RecordTracker;
    before?: boolean;
    /**
     * What the scripts of `javascript:` values (the texts after the keyword) may replace
     * (query-body.ts `valueScriptsReplace`, FIX-156): such a script runs when its query runs,
     * before the rest of the script, so what it replaces the whole script trusts no longer.
     */
    valueScripts?: (bodies: readonly string[]) => ValueScriptWrites;
    /**
     * The script holds a `javascript:` value whose script text built at run time continues or may
     * start (FIX-156 review round 1): that text may replace any of the script's code, so the rule
     * trusts none of it.
     */
    distrust?: boolean;
  } = {},
  sink: NeverFieldsSink = {},
): WalkRule {
  /** The `--file` texts, read as strings of the script for a write it cannot tie to a name (FIX-064). */
  const files = Object.values(options.files ?? {});
  /** The instance's table hierarchy as the run's knowledge holds it, for the MFA row's tables (FIX-287); none without it. */
  const place: NeverPlace = neverKnowledgePlace(options.knowledge?.schema, options.knowledge?.stale !== undefined);
  /** Where the call matchers are read: the frame's calls count in a story frame only. The frame's row of tables is unresolved-table.ts's. */
  const callPlace: NeverPlace = options.frame ? { frame: true } : {};
  const callClasses = options.frame ? FRAME_CALL_CLASSES : NEVER_CALL_CLASSES;
  /** The fields set through references, and the methods that write the referenced records (B-946 review round 1). */
  const references = new ReferenceWrites(place);
  const isFieldRecord = (v: AbstractValue): boolean => isFieldRecordAt(v, place);
  const isFieldElement = (v: AbstractValue): v is Extract<AbstractValue, { kind: "Element" }> => isFieldElementAt(v, place);
  /**
   * The text of the script around the code judged, when the code is the script of a `javascript:`
   * value of that script (FIX-113): read as strings of the code, for the names it checks script-wide.
   */
  const surrounding = options.around === undefined ? [] : [options.around];
  const reported = new Set<string>();
  const propertySites: RowSite[] = [];
  /** Property writes whose name is not one the walk saw to be listed (FIX-048). */
  const nameSites: NameSite[] = [];
  /** The variables that hold a property-write method taken by destructuring. */
  const takenInto = new Map<Binding, string>();
  /** The identifiers that are called, or a template's tag. */
  const callees = new Set<AnyNode>();
  /** The strings that name `sys_properties` whole. */
  const tableMentions = new Map<AnyNode, TableMention>();
  const fieldSites: FieldSite[] = [];
  /**
   * Writes of a table whose hierarchy the run does not know, with an `extensions` matcher they may
   * meet (FIX-287): counted where the script sets a field whose name holds one of its parts, or one
   * the analyzer cannot name in a script whose text holds one (review round 1).
   */
  const hierarchySites: FieldSite[] = [];
  /**
   * The fields whose names hold a part of an `extensions` matcher, set on a typed record or element,
   * by its table (FIX-287); those set on a value the analyzer cannot type or on a record of a table
   * it cannot resolve are `setFields`' too.
   */
  const partFields = new Map<string, Set<string>>();
  /**
   * The tables of typed records on which the script sets a field the analyzer cannot name (FIX-287
   * review round 1): a setter's name it cannot read, a GlideQuery write's object or an encoded query
   * it cannot read whole, a template, a method chosen at run time, the record handed to code the
   * walk does not see. Such a value it cannot type or of a table it cannot resolve is `unnamedField`'s.
   */
  const unnamedTables = new Set<string>();
  /** The script's names, read for the parts of an `extensions` matcher where a write sets a field the analyzer cannot name (review round 1). */
  const codeNames: Identifier[] = [];
  /**
   * The literal spellings of table arguments, the only text that part test leaves out (review round 2),
   * each with the platform class it names a table of: see {@link noteTableNameLiterals}.
   */
  const tableNameLiterals = new Map<AnyNode, string>();
  /** The platform classes of {@link NAMED_TABLE_CLASSES} the script names otherwise than by `new X(…)` or `new global.X(…)`: it may re-point one (review round 2). */
  const touchedClasses = new Set<string>();
  /** Writes of a record whose table the analyzer cannot resolve. */
  const unresolvedSites: WriteSite[] = [];
  /** Drops of a table built in parts and its extensions, and the expressions the table is spelled by (review round 3). */
  const extensionDropsOpen: Array<{ site: Site; nodes: readonly AnyNode[] }> = [];
  /** Writes of a table that also holds a control's named records, and runs of scheduled jobs (FIX-154). */
  const recordSites: RecordSite[] = [];
  const jobRuns: JobRunSite[] = [];
  /** Functions the analyzer does not see, run on a value it cannot type (FIX-285): unresolved writes where the script hands a record on. */
  const untypedRuns: WriteSite[] = [];
  /**
   * Values that go where the analyzer cannot follow them: array elements, object values, values
   * stored in a member, returned values, thrown values (FIX-062 review round 2).
   */
  const escapes: AnyNode[] = [];
  /**
   * The values stored, returned or handed where the walk does not follow them (an array, a member,
   * an object literal, a return, a call's argument): `finish` asks for the first that may be a
   * namespace (review round 7). That question may use only what `ctx` holds for the whole walk
   * (values, scopes), not its parent, key or ancestors: the walk is over by then.
   */
  const namespaceEscapes: Array<{ node: AnyNode; ctx: WalkContext }> = [];
  /**
   * Class-word members (in any case) the walk lets pass, read from a value it cannot type: each may
   * be such a namespace's member, so each is refused when one escaped (review round 7).
   */
  const classWordReads: Array<{ what: string; hit: NeverHit<NeverClassMatcher>; position: Position }> = [];
  /**
   * Arguments whose strings name no table: `skip` (a field name, log text, an error's message) or
   * `query` (an encoded query: its values count, its fields do not).
   */
  const argumentPositions = new Map<AnyNode, "skip" | "query">();
  /** The strings that may name the table of a write the analyzer cannot resolve: those not in such a position. */
  const tableStrings: AnyNode[] = [];
  /** The roots of encoded queries, read for their values only. */
  const queryRoots = new Set<AnyNode>();
  /** The first argument of each class that may create a record, and of `A4S.table(…)`: where a partial name counts. */
  const tableArgs: AnyNode[] = [];
  /**
   * Default values of parameters and patterns (`function f(r = p)`), read with the variables of the
   * table arguments, and for what the name they bind may get (B-259 review round 8).
   */
  const defaults: AssignmentPattern[] = [];
  /** The identifiers inside `with` blocks: any of them may be a member of the block's object. */
  const withNames: Identifier[] = [];
  /** The assignments that stand as statements right in the program's or a function's body, with that body. */
  const statements: Array<{ write: AssignmentExpression; body: AnyNode }> = [];
  /** Literals, templates and outermost `+` chains, read only when a check needs the script's strings. */
  const strings: AnyNode[] = [];
  /**
   * Calls with arguments, and tagged templates with values (a tag gets them as its arguments after
   * the strings): what a record is handed to, and how it flows into the script's own functions
   * (B-259 review round 8, FIX-062 review round 3).
   */
  const calls: CallLike[] = [];
  /** Field names set on a record of a field-narrowed table, or on a value the analyzer cannot type. */
  const setFields = new Set<string>();
  /** A field set whose name the analyzer cannot tell, or such a record handed to code it does not follow. */
  let unnamedField = false;
  const withObjects: AnyNode[] = [];
  /**
   * Names the script does not bind, read inside `with` on a record of a field-narrowed table or a
   * value the analyzer cannot type: each may be a field of it (FIX-062 review round 3).
   */
  const withValues = new Set<AnyNode>();
  /** The identifiers and static member names of the script, in lower case: what names a class of a call matcher. */
  const identifiers = new Set<string>();
  /** Members of values the analyzer cannot type, judged once the script's names are known. */
  const untypedCalls: UntypedCallSite[] = [];
  /** Members by a computed name the analyzer cannot read that may be a method, judged once the script's names are known (review round 8). */
  const unnamedMembers: UnnamedSite[] = [];
  /** A for-in loop's member taken into a variable (`var f = o[k]`), counted where the variable is called (FIX-112). */
  const forInHeld: Array<{ site: UnnamedSite; binding: Binding }> = [];
  /** The names the script calls: directly, by `new`, as a tag, or through `call`, `apply` or `bind` (FIX-112). */
  const calledNames = new Set<AnyNode>();
  /** Writes of user preference records. */
  const preferenceSites: PreferenceSite[] = [];
  /** Calls of a method chosen at run time, of values the analyzer cannot type (FIX-111). */
  const chosenCalls: ChosenCallSite[] = [];
  /** What each function returns, and what is put into a member, for the values unseen code hands the script. */
  const returned: Array<{ fn: AnyNode; value: AnyNode }> = [];
  const stored: Array<{ object: AnyNode; value: AnyNode }> = [];
  /** The methods chosen at run time that the script keeps, for the calls that run one from where it is kept. */
  const placed: PlacedMethod[] = [];
  /** The literal names the script gives a record that may be a user preference (filters and sets). */
  const preferenceNames = new Set<string>();
  /**
   * FIX-273: why the script chooses a record that may be one of a control's named records by a key
   * it reads at run time (`recordKeyRunTime`), or by a part of a key (`recordKeyPart`): the first of
   * each.
   */
  let recordKeyRunTime: string | undefined;
  let recordKeyPart: string | undefined;
  /** The texts of the keys the script gives such a record as the analyzer reads them (FIX-273): their sys_ids go to `before()` too. */
  const recordKeyTexts: string[] = [];
  /** The keys that are a `--file`'s parameter (FIX-273): whole, they pin a record as a literal does, its file read as the script's. */
  const paramsKeys = new Set<AnyNode>();
  /** The member uses of the script's variables, for the records a listed form pins (FIX-273): the shared walk's, or the rule's own. */
  const recordUses = options.tracker ?? recordTracker();
  /** The script has a `with`, inside which any name may be a member of its object (FIX-273: no record is pinned there). */
  let withSeen = false;
  /**
   * Why a record's own methods may not be the platform's (FIX-273 review rounds 4 and 5): the
   * script sets or defines a member by the name of a method a listed form relies on, or of a record
   * class (on any object: it may be a record's, a prototype a record gets, or the global object),
   * or names a record class's prototype, a record's own or an element's, through which it may set
   * one by any name. Where so, no record is pinned.
   */
  let pinMethodsInDoubt: string | undefined;
  /** The records the script hands the wrapper's own write helpers (`A4S.mustUpdate(gr)`), which write them and do nothing else, by the helper (FIX-273). */
  const helperRecords = new Map<AnyNode, string>();
  /** Why a preference name the script gives is known only at run time, if one is. */
  let preferenceRunTime: string | undefined;
  /**
   * Why a name a filter selects by is known only at run time, if one is (review round 2): it does
   * not decide the name of a record that the script names by a literal and inserts.
   */
  let preferenceSelectRunTime: string | undefined;
  /** The definitions that reach a read of a GlideQuery variable written more than once, by the read (review round 3). */
  const reachingAt = new Map<AnyNode, Reaching>();
  /** Variables written with one another (`var q = p`): one record under several names, built on first use (review round 2). */
  let aliasLinks: Map<Binding, Set<Binding>> | undefined;

  const report = (
    ctx: WalkContext | FinishContext,
    rule: string,
    message: string,
    position: Position,
    confidence?: Confidence,
    table?: string,
    fix: string = neverFixOf(rule),
  ): void => {
    const key = `${rule}@${position.line}`;
    if (reported.has(key)) return;
    reported.add(key);
    const { line, column } = position;
    const finding: PolicyFinding = {
      rule,
      action: "block",
      resolve: "none",
      line,
      column,
      snippet: ctx.source?.snippet(line, column) ?? "",
      message,
      fix,
      never: true,
    };
    if (confidence) finding.confidence = confidence;
    if (table !== undefined) finding.table = table;
    ctx.report(finding);
  };

  const noteField = (name: string | undefined): void => {
    if (name === undefined) unnamedField = true;
    else setFields.add(normalizeNeverName(name));
  };

  /**
   * `names` set on `values` (an element's own field on an element): those that hold a part of an
   * `extensions` matcher, by the value's table (FIX-287), and the table where a name is one the
   * analyzer cannot tell (`undefined`, review round 1).
   */
  const noteParts = (values: readonly AbstractValue[], names: ReadonlyArray<string | undefined>): void => {
    for (const v of values) {
      if ((v.kind !== "GR" && v.kind !== "GQ" && v.kind !== "Element" && v.kind !== "Class") || typeof v.table !== "string") continue;
      const table = normalizeNeverName(v.table);
      for (const name of v.kind === "Element" ? v.path : names) {
        if (name === undefined) unnamedTables.add(table);
        if (name === undefined || neverExtensionPartIn(name, place) === undefined) continue;
        const fields = partFields.get(table) ?? new Set<string>();
        fields.add(normalizeNeverName(name));
        partFields.set(table, fields);
      }
    }
  };

  /**
   * The fields a query setter sets, for {@link noteParts}: an encoded query's, and `undefined` for a
   * template or a query the analyzer cannot read whole (FIX-287 review round 1).
   */
  const queryNames = (name: string, text: string | undefined): Array<string | undefined> => {
    if (name !== "applyEncodedQuery" || text === undefined) return [undefined];
    const query = parseEncodedQuery(text);
    return [...query.fields.map((field) => field.path[0]), ...(query.errors.length > 0 || query.labels.length > 0 ? [undefined] : [])];
  };

  /** The same with each field's whole path, for the fields set through references (B-946 review round 1). */
  const queryPaths = (name: string, text: string | undefined): Array<string | undefined> => {
    if (name !== "applyEncodedQuery" || text === undefined) return [undefined];
    const query = parseEncodedQuery(text);
    return [...query.fields.map((field) => field.path.join(".")), ...(query.errors.length > 0 || query.labels.length > 0 ? [undefined] : [])];
  };

  /** The one string a call's first argument (or a tag's template) is, if the analyzer can tell. */
  const firstText = (first: FirstName, ctx: WalkContext): string | undefined =>
    "text" in first ? first.text : first.node && first.node.type !== "SpreadElement" ? ctx.values.stringOf(first.node) : undefined;

  /** A record write of `ops` on each of `tables`; rows narrowed to fields, and tables not resolved, wait for the end of the walk. */
  const recordWrite = (
    ctx: WalkContext | FinishContext,
    site: Site,
    ops: readonly NeverOp[],
    tables: Iterable<string | null>,
    call?: RowSite["call"],
  ): void => {
    if (ops.length === 0) return;
    // Inside `with (o)` on an object that may have any member, the variable a write is on may be
    // o's member at run time (review round 3): its table and its name are not known. (A write the
    // end of the walk reports has no receiver: FIX-285's escapes.)
    const walking = "ancestors" in ctx ? ctx : undefined;
    const shadowed = walking !== undefined && shadowedReceiver(site.receiver, walking);
    for (const table of new Set(shadowed ? [...tables, null] : tables)) {
      if (table === null) {
        const reaching = walking && reachingDefinitions(site.receiver, walking);
        unresolvedSites.push({ ...site, ops, ...(reaching ? { reaching } : {}), ...(shadowed ? { shadowed } : {}) });
        continue;
      }
      for (const op of ops) {
        for (const hit of neverTableHits(table, op, place)) {
          if (isFieldMatcher(hit.matcher)) fieldSites.push({ ...site, ops, table, hit });
          else report(ctx, hit.row.rule, neverTableMessage(site.what, ops, table, hit.row.rule), site.position, site.confidence, table);
        }
        // A table whose hierarchy the run does not know may extend the MFA row's sys_user (FIX-287).
        for (const hit of neverHierarchyUnknownHits(table, op, place)) hierarchySites.push({ ...site, ops, table, hit });
      }
      // A table that also holds a control's named records: the script's names decide (FIX-154).
      const seen = new Set<NeverRecordMatcher>();
      for (const op of ops) {
        for (const hit of neverRecordTableHits(table, op)) {
          if (seen.has(hit.matcher)) continue;
          seen.add(hit.matcher);
          recordSites.push({ ...site, ops, table, hit });
        }
      }
      if (normalizeNeverName(table) === "sys_properties") propertySites.push(call ? { ...site, call } : site);
      if (normalizeNeverName(table) === NEVER_PREFERENCE_TABLE) {
        const reaching = walking && reachingDefinitions(site.receiver, walking);
        preferenceSites.push({ ...site, ops, ...(reaching ? { reaching } : {}), ...(shadowed ? { shadowed } : {}) });
      }
    }
  };

  /** True when a write's receiver is a variable of the script inside `with (o)` on an object that may have any member: o's member may stand for it. */
  const shadowedReceiver = (receiver: AnyNode | undefined, ctx: WalkContext): boolean => {
    if (!receiver || withObjects.length === 0) return false;
    let root = unwrap(receiver);
    while (root.type === "MemberExpression") root = unwrap(root.object);
    if (root.type !== "Identifier" || !ctx.scopes.resolve(root)) return false;
    return withObjects.some((object) => ctx.values.valueOf(object).some((v) => isUntyped(v) || v.kind === "Plain"));
  };

  /**
   * A TableUtils drop (FIX-154): each table it drops loses every record and field, so every row
   * that names the table counts, whatever its ops and fields. `dropTableAndExtensions()` drops the
   * tables that extend its own too: the knowledge's, or every listed table where neither the
   * knowledge nor the customer's namespace (`x_`, `u_`) shows that none extends it. A table the
   * analyzer cannot resolve is a write of every op of one, judged as such at the end of the walk.
   */
  const tableDrop = (
    ctx: WalkContext,
    site: Site,
    tables: readonly (string | null)[],
    extensions: boolean,
    taken?: "seen" | "unseen",
    tableNodes?: readonly AnyNode[],
  ): void => {
    const schema = options.knowledge?.schema;
    for (const table of new Set(tables)) {
      // A drop taken without a call, whose receiver names no table, drops the table its runs give it:
      // `detachedRuns` judges each run the analyzer reads (`seen`); one it may not see is a drop of a
      // table it cannot resolve (`unseen`), as a write method handed on writes its receiver's table.
      if (table === null && taken === "seen") continue;
      if (table === null || (extensions && !isCustomerTable(table) && !schema?.hasTable(table))) {
        // A table built in parts whose every name starts with the customer's prefix (`'x_acme_' + s`)
        // is the customer's own, which no listed table is or extends: judged after the walk (review round 3).
        if (extensions && table === null && tableNodes) extensionDropsOpen.push({ site, nodes: tableNodes });
        else if (extensions) {
          for (const hit of neverEveryTableHits()) report(ctx, hit.row.rule, neverDropUnknownMessage(site.what, table, hit), site.position, "medium");
        } else {
          unresolvedSites.push({ ...site, ops: NEVER_OPS, dropped: true });
        }
        continue;
      }
      const dropped = [table, ...(extensions && schema?.hasTable(table) ? schema.descendants(table) : [])];
      for (const name of dropped) {
        for (const hit of neverDropHits(name, place)) report(ctx, hit.row.rule, neverDropMessage(site.what, name, hit, table), site.position, undefined, name);
        // Every op of a table whose hierarchy the run does not know (FIX-287), as a write of it.
        for (const op of NEVER_OPS)
          for (const hit of neverHierarchyUnknownHits(name, op, place)) hierarchySites.push({ ...site, ops: NEVER_OPS, table: name, hit });
      }
    }
  };

  /**
   * The expressions a TableUtils's table is given by (`new TableUtils(t)`, through variables whose
   * every write is one, at most MAX_LINKS): undefined where the analyzer reads none (review round 3).
   */
  const constructorTables = (node: AnyNode | undefined, ctx: WalkContext, steps = 0): AnyNode[] | undefined => {
    if (!node || steps > 16) return undefined;
    const at = unwrap(node);
    if (at.type === "NewExpression") {
      const arg = at.arguments[0];
      // `new TableUtils()` is made with no table.
      return arg === undefined ? [] : arg.type !== "SpreadElement" ? [arg] : undefined;
    }
    if (at.type !== "Identifier") return undefined;
    const binding = ctx.scopes.resolve(at);
    if (!binding || binding.definitions.length === 0) return undefined;
    const out: AnyNode[] = [];
    for (const definition of binding.definitions) {
      if (definition.value === undefined) return undefined;
      const found = constructorTables(definition.value, ctx, steps + 1);
      if (!found) return undefined;
      out.push(...found);
    }
    return out;
  };

  /** A run of a scheduled job (`gs.executeNow(job)`): its record, for the named control records (FIX-154). */
  const jobRun = (ctx: WalkContext, site: Site, first: FirstName): void => {
    const tables = "node" in first ? argumentTables(first.node, ctx.values) : [];
    const record = "node" in first && first.node && first.node.type !== "SpreadElement" ? first.node : undefined;
    jobRuns.push({ ...site, tables: tables.length > 0 ? tables : [null], ...(record ? { record } : {}) });
  };

  /**
   * A property write (`setProperty(name, …)`, `GlideProperties.set(name, …)`): each string the
   * name may be. With `judged`, a name that is none of the listed ones is judged after the walk: the
   * write is refused unless the name cannot be a listed one (FIX-048).
   */
  const propertyWrite = (ctx: WalkContext, site: Site, first: FirstName, judged: boolean): void => {
    const names =
      "text" in first
        ? first.text === undefined
          ? []
          : [first.text]
        : first.node && first.node.type !== "SpreadElement"
          ? ctx.values.valueOf(first.node).flatMap((v) => (v.kind === "Str" ? [v.value] : []))
          : [];
    let listed = false;
    for (const name of names) {
      const hit = neverPropertyHit(name);
      if (!hit) continue;
      listed = true;
      report(ctx, hit.row.rule, neverPropertyMessage(site.what, hit), site.position);
    }
    if (!judged || listed || ("text" in first && first.text !== undefined)) return;
    nameSites.push({ ...site, unseen: "name", name: "node" in first && first.node?.type !== "SpreadElement" ? (first.node ?? undefined) : undefined });
  };

  /** The strings a value always is, or undefined when it may be anything else. */
  const stringsOf = (node: AnyNode | null | undefined, ctx: WalkContext): string[] | undefined => {
    if (!node || node.type === "SpreadElement") return undefined;
    const values = ctx.values.valueOf(node);
    return values.every((v) => v.kind === "Str") ? values.map((v) => (v as { value: string }).value) : undefined;
  };

  /** A preference write by method (`setPreference(name, …)`, `savePreference(name, …)`, B-259): each name it may be; a name it cannot resolve fails closed. */
  const preferenceWrite = (ctx: WalkContext, site: Site, first: FirstName): void => {
    const names = "text" in first ? (first.text === undefined ? undefined : [first.text]) : stringsOf(first.node, ctx);
    if (names === undefined) {
      for (const hit of neverPreferenceRunTimeHits()) {
        report(ctx, hit.row.rule, neverPreferenceRunTimeMessage(site.what, hit, "whose name the analyzer cannot resolve"), site.position, "medium");
      }
      return;
    }
    for (const name of names) {
      const hit = neverPreferenceHit(name);
      if (hit) report(ctx, hit.row.rule, neverPreferenceMessage(site.what, hit), site.position);
    }
  };

  /**
   * A method of a GlideUser the analyzer cannot name (`u[m](name, v)`, review round 1): when it may
   * be `setPreference` or `savePreference`, it is a preference write of its first argument, as
   * `gr[m]()` counts as every op of a record. On a value the analyzer cannot type it counts here
   * only with a listed literal name: such a call of any object would otherwise be one. With a name
   * the analyzer cannot resolve it waits for the end of the walk (`chosenCall`).
   */
  const dynamicUserCall = (ctx: WalkContext, object: AnyNode, property: AnyNode, site: Site, first: FirstName): void => {
    const values = ctx.values.valueOf(object);
    // A record of the preferences whose method the analyzer cannot name may be loaded by `get(sys_id)` (review round 2).
    if (mayBePreference(values) && ctx.values.valueOf(property).some((v) => v.kind !== "Str" || v.value === "get")) markLoadedOtherwise(object, ctx);
    const user = values.some(isUserValue);
    if (!user && !values.some(isUntyped)) return;
    const names = ctx.values.valueOf(property);
    if (names.every((v) => v.kind === "Str" && v.value !== "setPreference" && v.value !== "savePreference")) return;
    if (user) return preferenceWrite(ctx, site, first);
    const texts = "text" in first ? (first.text === undefined ? undefined : [first.text]) : stringsOf(first.node, ctx);
    for (const text of texts ?? []) {
      const hit = neverPreferenceHit(text);
      if (hit) report(ctx, hit.row.rule, neverPreferenceMessage(site.what, hit), site.position, "medium");
    }
  };

  /** Notes each method of a value that may be a GlideUser, chosen at run time, that `value` may be. */
  const notePlaced = (value: AnyNode, ctx: WalkContext, where: () => Omit<PlacedMethod, "method">): void => {
    for (const root of valueRoots(value)) {
      if (root.type !== "MemberExpression" || !root.computed) continue;
      if (!ctx.values.valueOf(root.property).some((v) => v.kind !== "Str" || PREFERENCE_METHODS.includes(v.value.toLowerCase()))) continue;
      if (ctx.values.valueOf(root.object).some((v) => isUserValue(v) || isUntyped(v))) placed.push({ ...where(), method: root.property });
    }
  };

  /** True when a value may be a text, so a preference's name: not one the analyzer knows as a record, a function or another object. */
  const mayBeText = (node: AnyNode, ctx: WalkContext): boolean => {
    const value = unwrap(node);
    if (value.type === "Literal") return typeof value.value === "string";
    if (isFunction(value)) return false;
    if (value.type === "ObjectExpression")
      return value.properties.some((property) => propertyKey(property, ctx) === undefined || propertyKey(property, ctx) === "toString");
    return ctx.values
      .valueOf(value)
      .some((v) => mayBeOther(v) || v.kind === "Str" || v.kind === "Element" || v.kind === "Plain" || v.kind === "Unknown" || isTextObject(v));
  };
  /** True for an object the platform may read as a text: `new String(n)`, or one of a class the analyzer does not know. */
  const isTextObject = (value: AbstractValue): boolean => {
    if (value.kind !== "Class") return false;
    const name = stripGlobal(value.name);
    return name.split(".").pop() === "String" || (knownClass(name) === undefined && serverGlobal(name) === undefined);
  };

  /**
   * A call of a method chosen at run time (FIX-111), of one of the values `on`, that may be
   * `setPreference` or `savePreference` with a name the analyzer cannot resolve: kept for the end of
   * the walk. A GlideUser the analyzer types is judged where the method is named (`dynamicUserCall`).
   */
  const chosenCall = (
    ctx: WalkContext,
    on: readonly AnyNode[],
    method: AnyNode | undefined,
    site: Site & Pick<ChosenCallSite, "keptMethod">,
    args: readonly Argument[],
  ): void => {
    const name = args[0];
    if (args.length === 0 || (name && (!mayBeText(name, ctx) || stringsOf(name, ctx) !== undefined))) return;
    if (method && ctx.values.valueOf(method).every((v) => v.kind === "Str" && v.value !== "setPreference" && v.value !== "savePreference")) return;
    // A method of the platform's own objects (`gs[level](text)`, `Math[f](x)`) is none of a GlideUser's.
    const open = on.filter((object) => ctx.values.valueOf(object).some((v) => isUserValue(v) || (isUntyped(v) && platformOwner(object, ctx) === undefined)));
    if (open.length > 0) chosenCalls.push({ ...site, on: open, ...(method ? { method } : {}) });
  };

  /**
   * Marks the record a name filter or a name set is on as naming its preference (its binding, when
   * it has one; `set` also notes that the name is set). A GlideQuery is immutable: a filter or a
   * name given to the variable leaves the query it holds as it was, so only the chain a write is
   * built from names it (review round 2).
   */
  const markNamed = (receiver: AnyNode, ctx: WalkContext, set = false): void => {
    const node = unwrap(receiver);
    if (node.type !== "Identifier" || ctx.values.valueOf(node).some((v) => v.kind === "GQ")) return;
    const binding = ctx.scopes.resolve(node);
    if (!binding) return;
    ctx.addFact(binding, PREFERENCE_NAMED, true);
    if (set) ctx.addFact(binding, PREFERENCE_NAME_SET, true);
  };

  /**
   * The variables a value may be (`p`, `c ? p : q`, `p || q`, `(x = p)`): what an alias is written
   * from, through any nesting of the value (review round 6: no bound, which left a deeper source
   * out of the alias group).
   */
  const aliasSources = (value: AnyNode | undefined, ctx: WalkContext): Binding[] => {
    const sources: Binding[] = [];
    const stack: AnyNode[] = value ? [value] : [];
    while (stack.length > 0) {
      const node = unwrap(stack.pop()!);
      switch (node.type) {
        case "Identifier": {
          const binding = ctx.scopes.resolve(node);
          if (binding) sources.push(binding);
          break;
        }
        case "LogicalExpression":
          stack.push(node.right, node.left);
          break;
        case "ConditionalExpression":
          stack.push(node.alternate, node.consequent);
          break;
        case "SequenceExpression":
          stack.push(node.expressions[node.expressions.length - 1]!);
          break;
        case "AssignmentExpression":
          if (node.operator === "=") stack.push(node.right);
          break;
      }
    }
    return sources;
  };

  /** The variables that may hold the same record as `binding`, written from it or it from them, in either direction (review round 2). */
  const aliasGroup = (binding: Binding, ctx: WalkContext): Set<Binding> => {
    if (!aliasLinks) {
      aliasLinks = new Map();
      const link = (a: Binding, b: Binding): void => {
        if (a === b) return;
        for (const [from, to] of [
          [a, b],
          [b, a],
        ] as const) {
          const set = aliasLinks!.get(from) ?? new Set<Binding>();
          set.add(to);
          aliasLinks!.set(from, set);
        }
      };
      for (const other of ctx.scopes.bindings)
        for (const definition of other.definitions) for (const source of aliasSources(definition.value, ctx)) link(other, source);
    }
    const group = new Set<Binding>([binding]);
    const queue = [binding];
    while (queue.length > 0) {
      for (const next of aliasLinks.get(queue.pop()!) ?? []) {
        if (group.has(next)) continue;
        group.add(next);
        queue.push(next);
      }
    }
    return group;
  };

  /**
   * Marks the record a load by another field than its name is on (`get(sys_id)`, review round 1),
   * and every variable that may hold the same record, written from it or it from them (review
   * round 2): its name filter does not select the record loaded.
   */
  const markLoadedOtherwise = (receiver: AnyNode, ctx: WalkContext): void => {
    const node = unwrap(receiver);
    if (node.type !== "Identifier") return;
    const binding = ctx.scopes.resolve(node);
    // The group is marked once: a load on any of its variables marks them all.
    if (!binding || loadedOtherwise.has(binding)) return;
    for (const alias of aliasGroup(binding, ctx)) {
      loadedOtherwise.add(alias);
      ctx.addFact(alias, PREFERENCE_LOADED_OTHERWISE, true);
    }
  };
  const loadedOtherwise = new Set<Binding>();

  /**
   * The definitions of a variable that may reach a use of it (review round 2): when a definition
   * that is a statement of its own (`q = …;`, `var q = …;`) precedes the use in a block around it,
   * in the same function, only that definition and those within the statements after it, up to
   * the use's, reach it. Undefined when no such definition is found, or a function other than the
   * use's writes the variable: every definition may reach it. Kept as bounds, which a check counts
   * within (`bindingNamed`); each block is indexed once, each variable's own definitions in it once,
   * so a use costs a search, not a walk back over the statements (the rebase over FIX-006).
   */
  const reachingDefinitions = (receiver: AnyNode | undefined, ctx: WalkContext): Reaching | undefined => {
    const id = receiver && unwrap(receiver);
    if (id?.type !== "Identifier") return undefined;
    const binding = ctx.scopes.resolve(id);
    if (!binding || binding.definitions.length < 2) return undefined;
    if (writtenElsewhere(binding, ctx.fn.node)) return undefined;
    const ancestors = ctx.ancestors;
    for (let i = ancestors.length - 1; i >= 0; i--) {
      const holder = ancestors[i]!;
      if (isFunction(holder)) return undefined;
      const list = statementList(holder);
      const onPath = ancestors[i + 1];
      if (!list || !onPath) continue;
      const at = statementAt(holder, list).get(onPath);
      if (at === undefined) continue;
      // The last statement before the use's that holds an own definition.
      const owns = ownDefinitions(binding, holder, ctx);
      const last = firstAtOrAfter(owns.indexes, at) - 1;
      if (last < 0) continue;
      // The use's own assignment (`q = q.where(…)`) runs after it reads the variable: a definition
      // around the use is one of the nodes the walk stands in.
      const writes = definitionsByNode(binding);
      const around = ancestors.flatMap((node) => (writes.get(node) ?? []).filter((d) => d.node.start <= id.start && id.end <= d.node.end));
      return { own: owns.definitions[last]!, from: list[owns.indexes[last]!]!.end, to: list[at]!.end, around };
    }
    return undefined;
  };

  /** A variable's definitions by their writing node, built once per variable. */
  const writesByNode = new Map<Binding, Map<AnyNode, Definition[]>>();
  const definitionsByNode = (binding: Binding): Map<AnyNode, Definition[]> => {
    let writes = writesByNode.get(binding);
    if (!writes) {
      writes = new Map();
      for (const definition of binding.definitions) {
        const list = writes.get(definition.node);
        if (list) list.push(definition);
        else writes.set(definition.node, [definition]);
      }
      writesByNode.set(binding, writes);
    }
    return writes;
  };

  /** The statements of a block, the program or a switch case, in order; none for another node. */
  const statementList = (holder: AnyNode): readonly AnyNode[] | undefined =>
    holder.type === "Program" || holder.type === "BlockStatement" ? holder.body : holder.type === "SwitchCase" ? holder.consequent : undefined;

  /** Where each statement of a block stands in it, built once per block. */
  const statementIndexes = new WeakMap<AnyNode, Map<AnyNode, number>>();
  const statementAt = (holder: AnyNode, list: readonly AnyNode[]): Map<AnyNode, number> => {
    let indexes = statementIndexes.get(holder);
    if (!indexes) statementIndexes.set(holder, (indexes = new Map(list.map((statement, index) => [statement, index]))));
    return indexes;
  };

  /**
   * A variable's own definitions in each block, by the statement's index, the first of a statement
   * only: the variable's definitions are grouped by block once, so a variable written in many
   * blocks costs one pass (review round 7).
   */
  const ownsByBinding = new Map<Binding, Map<AnyNode, { indexes: number[]; definitions: Definition[] }>>();
  const noOwns: { indexes: number[]; definitions: Definition[] } = { indexes: [], definitions: [] };
  const ownDefinitions = (binding: Binding, holder: AnyNode, ctx: WalkContext): { indexes: number[]; definitions: Definition[] } => {
    let byHolder = ownsByBinding.get(binding);
    if (!byHolder) {
      byHolder = new Map();
      for (const definition of binding.definitions) {
        const statement = ownStatement(definition, ctx);
        const block = statement && parentOf(statement, ctx);
        const list = block && statementList(block);
        const index = list ? statementAt(block, list).get(statement) : undefined;
        if (index === undefined) continue;
        let owns = byHolder.get(block!);
        if (!owns) byHolder.set(block!, (owns = { indexes: [], definitions: [] }));
        // Definitions come in source order: a statement's first is the one kept.
        if (owns.indexes[owns.indexes.length - 1] === index) continue;
        owns.indexes.push(index);
        owns.definitions.push(definition);
      }
      ownsByBinding.set(binding, byHolder);
    }
    return byHolder.get(holder) ?? noOwns;
  };

  /** The statement a definition is all of, if it is one: a declarator's `var`, or an `=` assignment that is a statement of its own. */
  const ownStatement = (definition: Definition, ctx: WalkContext): AnyNode | undefined => {
    let up = parentOf(definition.node, ctx);
    if (definition.kind === "init") return up?.type === "VariableDeclaration" ? up : undefined;
    if (definition.kind !== "assign" || definition.operator !== "=") return undefined;
    while (up && (up.type === "ParenthesizedExpression" || up.type === "ChainExpression")) up = parentOf(up, ctx);
    return up?.type === "ExpressionStatement" && unwrap(up.expression) === definition.node ? up : undefined;
  };

  /** Whether a function other than `fn` writes the variable, or `fn` does not hold one of its definitions: by variable and function, once. */
  const writtenElsewhereMemo = new WeakMap<AnyNode, Map<Binding, boolean>>();
  const writtenElsewhere = (binding: Binding, fn: AnyNode): boolean => {
    let byBinding = writtenElsewhereMemo.get(fn);
    if (!byBinding) writtenElsewhereMemo.set(fn, (byBinding = new Map()));
    let answer = byBinding.get(binding);
    if (answer === undefined) {
      answer = binding.definitions.some((d) => d.node.start < fn.start || d.node.end > fn.end || nestedFunctionAt(fn, d.node.start) !== undefined);
      byBinding.set(binding, answer);
    }
    return answer;
  };

  /**
   * The conditions an OR joins (review round 1): the chain it is called on, back to the record or
   * the GlideQuery it starts on (`r.addQuery(f, v).addOrCondition(…)`, a variable that holds such a
   * condition, a GlideQuery's `where` calls). A field is true for the preference's name, false for
   * another, undefined for one the analyzer cannot name; `joined` is false when the OR is called on
   * no condition the analyzer can follow, so what it joins is not known. Kept as what the check
   * reads (whether a field may be the name, whether one may be another, whether the base may be a
   * user preference), and kept per variable and depth, so a variable written from itself many
   * times is read once per depth, not once per path (the rebase over FIX-006).
   */
  interface ConditionChain {
    /** A field is the name, or one the analyzer cannot name. */
    nameMaybe: boolean;
    /** A field is another, or one the analyzer cannot name. */
    otherMaybe: boolean;
    /** The record or GlideQuery the chain starts on may be a user preference. */
    preference: boolean;
    joined: boolean;
  }
  const conditionChainMemo = new Map<Binding, Map<number, ConditionChain>>();
  const conditionChain = (node: AnyNode, ctx: WalkContext, depth = 0): ConditionChain => {
    const current = unwrap(node);
    if (depth <= 32 && current.type === "CallExpression" && current.callee.type === "MemberExpression") {
      const method = staticPropertyName(current.callee);
      const first = current.arguments[0];
      const text = first && first.type !== "SpreadElement" ? ctx.values.stringOf(first) : undefined;
      const field = text === undefined ? undefined : normalizeNeverName(text) === PREFERENCE_NAME_FIELD;
      // A GlideRecord's condition: the record's other conditions are joined by AND, so the chain starts here.
      if (method === "addQuery") {
        const own = current.arguments.length >= 2 ? field : undefined;
        return { nameMaybe: own !== false, otherMaybe: own !== true, preference: mayBePreference(ctx.values.valueOf(current.callee.object)), joined: true };
      }
      if (method !== undefined && CHAIN_CONDITIONS.has(method)) {
        const inner = conditionChain(current.callee.object, ctx, depth + 1);
        return { nameMaybe: inner.nameMaybe || field !== false, otherMaybe: inner.otherMaybe || field !== true, preference: inner.preference, joined: true };
      }
    }
    const binding = depth <= 32 && current.type === "Identifier" ? ctx.scopes.resolve(current) : undefined;
    if (binding) {
      let byDepth = conditionChainMemo.get(binding);
      if (!byDepth) conditionChainMemo.set(binding, (byDepth = new Map()));
      const known = byDepth.get(depth);
      if (known) return known;
      const values = binding.definitions.map((d) => d.value);
      const isCondition = (value: AnyNode | undefined): boolean => {
        const v = value && unwrap(value);
        const method = v?.type === "CallExpression" && v.callee.type === "MemberExpression" ? staticPropertyName(v.callee) : undefined;
        return method !== undefined && (method === "addQuery" || CHAIN_CONDITIONS.has(method));
      };
      let chain: ConditionChain = { nameMaybe: false, otherMaybe: false, preference: mayBePreference(ctx.values.valueOf(current)), joined: false };
      if (values.length > 0 && values.some(isCondition)) {
        chain = { nameMaybe: false, otherMaybe: false, preference: false, joined: true };
        for (const value of values) {
          const one = value
            ? conditionChain(value, ctx, depth + 1)
            : { nameMaybe: true, otherMaybe: true, preference: mayBePreference([UNKNOWN]), joined: false };
          chain = {
            nameMaybe: chain.nameMaybe || one.nameMaybe,
            otherMaybe: chain.otherMaybe || one.otherMaybe,
            preference: chain.preference || one.preference,
            joined: chain.joined && one.joined,
          };
        }
      }
      byDepth.set(depth, chain);
      return chain;
    }
    return { nameMaybe: false, otherMaybe: false, preference: mayBePreference(ctx.values.valueOf(current)), joined: false };
  };

  /**
   * An OR condition on a record that may be a user preference (review round 1): joined to the name
   * filter, a condition on another field widens it to any preference, and so does a name joined to
   * another field; an OR whose chain the analyzer cannot follow may join either.
   */
  const orCondition = (member: MemberExpression, field: boolean | undefined, ctx: WalkContext): void => {
    const chain = conditionChain(member.object, ctx);
    if (!chain.preference) return;
    const nameMaybe = chain.nameMaybe || field !== false || !chain.joined;
    const otherMaybe = chain.otherMaybe || field !== true || !chain.joined;
    if (nameMaybe && otherMaybe) {
      preferenceSelectRunTime ??= "selected by an OR that joins its name filter to another condition, which may select any preference";
    }
  };

  /**
   * Notes why a preference name is known only at run time: one a filter selects by (`select`),
   * which decides which records a load or an update or delete takes, or one the script sets.
   */
  const runTimeName = (why: string, select: boolean): void => {
    if (select) preferenceSelectRunTime ??= why;
    else preferenceRunTime ??= why;
  };

  /**
   * A name the script gives a record that may be a user preference, by a filter (`select`) or a set:
   * each literal it may be, or a reason it is known only at run time. A value that spells
   * `javascript:` is evaluated by the instance (review round 2; B-967's spelling). A name for a
   * write that is only a guess (`guessed`) names no other record, so just a listed one is kept (FIX-108).
   */
  const notePreferenceName = (value: AnyNode | null | undefined, ctx: WalkContext, op = "=", select = false, guessed = false): void => {
    if (!NAME_EQUALITY.has(op.toUpperCase())) {
      runTimeName(`selected by a name filter with the operator ${op}, which matches names the analyzer cannot list`, true);
      return;
    }
    const names = stringsOf(value, ctx);
    if (names === undefined) {
      runTimeName("whose name the analyzer cannot resolve", select);
      return;
    }
    for (const name of names) {
      if (spellsJavascript(name)) {
        runTimeName("whose name is a javascript: value the instance evaluates", select);
        continue;
      }
      for (const part of op.toUpperCase() === "IN" ? name.split(",") : [name])
        if (!guessed || neverPreferenceHit(part.trim())) preferenceNames.add(part.trim());
    }
  };

  /** The `name` terms of an encoded query on a record that may be a user preference, a filter (`select`) or applied as sets; true when it has one. */
  const notePreferenceQuery = (query: AnyNode | null | undefined, ctx: WalkContext, select = true): boolean => {
    const texts = stringsOf(query, ctx);
    if (texts === undefined) {
      runTimeName("selected by an encoded query the analyzer cannot read", select);
      return true;
    }
    let named = false;
    for (const text of texts) {
      const parsed = parseEncodedQuery(text);
      // A field written as a label (FIX-034) is read as the parse error it was: the platform may match it in any letter case.
      if (parsed.errors.length > 0 || parsed.labels.length > 0) runTimeName("selected by an encoded query the analyzer cannot read", select);
      if (encodedQueryWidens(parsed)) {
        runTimeName("selected by an encoded query whose OR (^OR, ^NQ) joins its name filter to another condition, which may select any preference", select);
      }
      for (const group of parsed.groups) {
        for (const term of group.terms) {
          if (term.field === undefined || normalizeNeverName(term.field.path[0] ?? "") !== PREFERENCE_NAME_FIELD) continue;
          named = true;
          const op = term.operator ?? "";
          if (!NAME_EQUALITY.has(op.toUpperCase()) || term.value === undefined) {
            runTimeName(`selected by a name filter with the operator ${op || "(none)"}, which matches names the analyzer cannot list`, select);
            continue;
          }
          if (term.script || spellsJavascript(term.value)) {
            runTimeName("whose name is a javascript: value the instance evaluates", select);
            continue;
          }
          for (const part of op.toUpperCase() === "IN" ? term.value.split(",") : [term.value]) preferenceNames.add(part.trim());
        }
      }
    }
    return named;
  };

  /** True when the object of a GlideQuery's insertOrUpdate may choose the row by its sys_id. */
  const setsRow = (arg: AnyNode | null | undefined, ctx: WalkContext): boolean => {
    const object = arg && unwrap(arg);
    if (object?.type !== "ObjectExpression") return true;
    return object.properties.some((property) => {
      const key = propertyKey(property, ctx);
      return key === undefined || normalizeNeverName(key) === "sys_id";
    });
  };

  /** The `name` key of a GlideQuery write's object; true when it sets one (or may: a key the analyzer cannot read). */
  const notePreferenceObject = (arg: AnyNode | null | undefined, ctx: WalkContext, guessed: boolean, isQuery: boolean): boolean => {
    const object = arg && arg.type !== "SpreadElement" ? unwrap(arg) : undefined;
    if (object?.type !== "ObjectExpression") {
      // `r.update()` of a value the analyzer cannot type: a record's takes no object, and a query's
      // is refused as a write on a value that is no record the script names (FIX-111).
      if (isQuery) preferenceRunTime ??= "written from an object the analyzer cannot read";
      return isQuery;
    }
    let named = false;
    for (const property of object.properties) {
      if (property.type === "SpreadElement") {
        preferenceRunTime ??= "written from an object the analyzer cannot read";
        named = true;
        continue;
      }
      const key = property.computed
        ? ctx.values.stringOf(property.key)
        : property.key.type === "Identifier"
          ? property.key.name
          : property.key.type === "Literal"
            ? String(property.key.value)
            : undefined;
      if (key === undefined) {
        preferenceRunTime ??= "written with a field the analyzer cannot name";
        named = true;
      } else if (normalizeNeverName(key) === PREFERENCE_NAME_FIELD) {
        notePreferenceName(property.value, ctx, "=", false, guessed);
        named = true;
      }
    }
    return named;
  };

  /**
   * The preference names a call gives a record that may be a user preference (B-259): a filter
   * (`addQuery`, `addOrCondition`, a two-argument `get`, GlideQuery's `where`, `orWhere`), an
   * encoded query, a field set (`setValue`, `setDisplayValue`, `applyTemplate`), a GlideQuery
   * write's object. A field the analyzer cannot name counts as the name, known only at run time.
   */
  const preferenceCall = (node: CallExpression, member: MemberExpression, name: string, ctx: WalkContext): void => {
    const values = ctx.values.valueOf(member.object);
    const preferenceElement = values.some((v) => v.kind === "Element" && (v.table === null || normalizeNeverName(v.table) === NEVER_PREFERENCE_TABLE));
    if (!mayBePreference(values) && !preferenceElement) return;
    const args = node.arguments;
    const field = (i: number): string | undefined => {
      const arg = args[i];
      return arg && arg.type !== "SpreadElement" ? ctx.values.stringOf(arg) : undefined;
    };
    const isName = (i: number): boolean | undefined => {
      const text = field(i);
      return text === undefined ? undefined : normalizeNeverName(text) === PREFERENCE_NAME_FIELD;
    };
    const named = (): void => markNamed(member.object, ctx);
    if (OR_FILTERS.has(name)) orCondition(member, args.length >= 1 ? isName(0) : undefined, ctx);
    if (name === "get" && args.length === 1) {
      // By sys_id: the record loaded is not the one a name filter selects.
      markLoadedOtherwise(member.object, ctx);
      return;
    }
    if (NAME_FILTERS.has(name) && args.length >= 2) {
      const fieldIsName = isName(0);
      if (fieldIsName === false) return;
      // A GlideRecord filter changes the record; GlideQuery's `where` returns a new query, and only
      // the chain a write is built from names it (review round 2).
      if (RECORD_FILTERS.has(name)) named();
      if (fieldIsName === undefined) {
        runTimeName("filtered by a field the analyzer cannot name", true);
        return;
      }
      const op = args.length >= 3 ? field(1) : "=";
      if (op === undefined) runTimeName("selected by a name filter whose operator the analyzer cannot resolve", true);
      else notePreferenceName(args[args.length - 1], ctx, op, true);
      return;
    }
    if ((name === "addQuery" && args.length === 1) || ENCODED_QUERY_METHODS.has(name)) {
      // applyEncodedQuery sets the fields it names; the others filter.
      const select = name !== "applyEncodedQuery";
      if (notePreferenceQuery(args[0], ctx, select)) markNamed(member.object, ctx, !select);
      return;
    }
    if (name === "get" && args.length >= 2) {
      const fieldIsName = isName(0);
      if (fieldIsName === false) {
        markLoadedOtherwise(member.object, ctx);
        return;
      }
      named();
      if (fieldIsName === undefined) runTimeName("selected by a field the analyzer cannot name", true);
      else notePreferenceName(args[1], ctx, "=", true);
      return;
    }
    if (name === "applyTemplate") {
      markNamed(member.object, ctx, true);
      runTimeName("given fields by a template the analyzer cannot read", false);
      return;
    }
    if ((name === "setValue" || name === "setDisplayValue") && args.length >= 2) {
      const fieldIsName = isName(0);
      if (fieldIsName === false) return;
      markNamed(member.object, ctx, true);
      if (fieldIsName === undefined) runTimeName("given a field the analyzer cannot name", false);
      else notePreferenceName(args[1], ctx);
      return;
    }
    if ((name === "setValue" || name === "setDisplayValue") && args.length === 1) {
      // An element's setter: `x.name.setValue(v)`, `x.getElement('name').setValue(v)`; on a value the
      // analyzer cannot type, the member or getElement field it is read from may be the element.
      const receiver = unwrap(member.object);
      let elementIsName = values.some((v) => v.kind === "Element" && normalizeNeverName(v.path[v.path.length - 1] ?? "") === PREFERENCE_NAME_FIELD);
      if (!elementIsName && values.some(isUntyped)) {
        const field =
          receiver.type === "MemberExpression"
            ? memberName(receiver, ctx)
            : receiver.type === "CallExpression" && receiver.callee.type === "MemberExpression" && staticPropertyName(receiver.callee) === "getElement"
              ? (stringsOf(receiver.arguments[0], ctx) ?? [])[0]
              : "";
        if (field === undefined) runTimeName("given a field the analyzer cannot name", false);
        else elementIsName = normalizeNeverName(field) === PREFERENCE_NAME_FIELD;
      }
      if (elementIsName) {
        notePreferenceName(args[0], ctx);
        if (receiver.type === "MemberExpression") markNamed(receiver.object, ctx, true);
        else if (receiver.type === "CallExpression" && receiver.callee.type === "MemberExpression") markNamed(receiver.callee.object, ctx, true);
      }
    }
  };

  /** A value that holds no record: a literal that is no string, `undefined`, `void …` (`var p = null`). */
  const holdsNoRecord = (node: AnyNode): boolean => {
    const current = unwrap(node);
    return (
      (current.type === "Literal" && typeof current.value !== "string") ||
      (current.type === "Identifier" && current.name === "undefined") ||
      (current.type === "UnaryExpression" && current.operator === "void")
    );
  };

  /**
   * True when every record a variable holds names its preference (review round 1): the name filters
   * and sets on the variable count only while it holds one record (written once at most with
   * anything but a literal) that nothing loads by another field (`get(sys_id)`); otherwise each
   * record written to it must name its own (a GlideQuery chain with a name filter). `reaching`, the
   * definitions that may reach the write when fewer than all do, narrows the records a GlideQuery
   * variable holds there (`q = q.where('name', …)` before the write, review round 2).
   */
  const bindingNamed = (binding: Binding, ctx: FinishContext, depth: number, reaching?: Reaching): boolean => {
    const counts = namedCounts(binding, ctx, depth);
    if (counts.oneNamedRecord) return true;
    const size = counts.starts.length;
    if (!reaching) return counts.records[size]! > 0 && counts.unnamed[size]! === 0;
    // The own definition, and those that start within the bounds (they end within them too), but
    // the ones around the use.
    const one = (at: number): [number, number] => [counts.records[at + 1]! - counts.records[at]!, counts.unnamed[at + 1]! - counts.unnamed[at]!];
    const from = firstAtOrAfter(counts.starts, reaching.from);
    const to = firstAtOrAfter(counts.starts, reaching.to);
    const [ownRecord, ownUnnamed] = one(counts.indexOf.get(reaching.own)!);
    let records = counts.records[to]! - counts.records[from]! + ownRecord;
    let unnamed = counts.unnamed[to]! - counts.unnamed[from]! + ownUnnamed;
    for (const definition of reaching.around) {
      const at = counts.indexOf.get(definition)!;
      if (at < from || at >= to) continue;
      const [record, notNamed] = one(at);
      records -= record;
      unnamed -= notNamed;
    }
    return records > 0 && unnamed === 0;
  };

  /**
   * For a variable at one depth of `bindingNamed` (the rebase over FIX-006): its definitions in
   * source order, and, counted up to each, those that hold a record and those of them that do not
   * name their preference, so that the definitions reaching a use are counted, not each read again.
   * Whether a definition names its preference is asked once per depth, as `recordNamed` would.
   */
  interface NamedCounts {
    /** The variable holds one record at most, named, and loaded by nothing else. */
    oneNamedRecord: boolean;
    starts: number[];
    indexOf: Map<Definition, number>;
    records: Int32Array;
    unnamed: Int32Array;
  }
  const namedCountsMemo = new Map<Binding, Map<number, NamedCounts>>();
  const namedCounts = (binding: Binding, ctx: FinishContext, depth: number): NamedCounts => {
    let byDepth = namedCountsMemo.get(binding);
    if (!byDepth) namedCountsMemo.set(binding, (byDepth = new Map()));
    const known = byDepth.get(depth);
    if (known) return known;
    const order = [...binding.definitions].sort((a, b) => a.node.start - b.node.start);
    const holds = order.map((d) => d.value === undefined || !holdsNoRecord(d.value));
    const oneNamedRecord =
      holds.filter(Boolean).length <= 1 && ctx.facts(binding, PREFERENCE_NAMED).length > 0 && ctx.facts(binding, PREFERENCE_LOADED_OTHERWISE).length === 0;
    const records = new Int32Array(order.length + 1);
    const unnamed = new Int32Array(order.length + 1);
    if (!oneNamedRecord) {
      order.forEach((d, i) => {
        const named = !holds[i] || (d.value !== undefined && recordNamed(d.value, ctx, depth + 1));
        records[i + 1] = records[i]! + (holds[i] ? 1 : 0);
        unnamed[i + 1] = unnamed[i]! + (named ? 0 : 1);
      });
    }
    const counts: NamedCounts = {
      oneNamedRecord,
      starts: order.map((d) => d.node.start),
      indexOf: new Map(order.map((d, i) => [d, i])),
      records,
      unnamed,
    };
    byDepth.set(depth, counts);
    return counts;
  };

  /**
   * True when an insert's record gets its name from a literal the script sets (a GlideQuery insert's
   * object, or a name set on the one record of its variable), not from a record a filter loaded
   * (review round 2).
   */
  const insertNamedBySet = (site: PreferenceSite, ctx: FinishContext): boolean => {
    if (site.namedByObject === true) return true;
    const node = site.receiver && unwrap(site.receiver);
    const binding = node?.type === "Identifier" ? ctx.scopes.resolve(node) : undefined;
    return binding !== undefined && ctx.facts(binding, PREFERENCE_NAME_SET).length > 0 && bindingNamed(binding, ctx, 0, site.reaching);
  };

  /** Why a preference record write counts as unnamed: a variable the script names may hold another record (review round 1). */
  const unnamedReason = (receiver: AnyNode | undefined, ctx: FinishContext): string => {
    const node = receiver && unwrap(receiver);
    const binding = node?.type === "Identifier" ? ctx.scopes.resolve(node) : undefined;
    if (binding && ctx.facts(binding, PREFERENCE_NAMED).length > 0) {
      return "whose variable the script names, but which may hold another record (the variable is written again, the record is loaded by sys_id, by another field or in one branch only, or it goes where the analyzer does not follow it)";
    }
    return "that the script neither selects nor names by a literal preference name";
  };

  /** True when a GlideQuery chain or a variable names its preference: a name filter in the chain, a name set on the variable or its aliases. */
  const recordNamed = (node: AnyNode, ctx: FinishContext, depth = 0, reaching?: Reaching): boolean => {
    if (depth > 32) return false;
    const current = unwrap(node);
    if (current.type === "Identifier") {
      const binding = ctx.scopes.resolve(current);
      return binding !== undefined && bindingNamed(binding, ctx, depth, reaching ?? reachingAt.get(current));
    }
    if (current.type !== "CallExpression" || current.callee.type !== "MemberExpression") return false;
    const callee = current.callee;
    const method = staticPropertyName(callee) ?? (callee.computed ? ctx.values.stringOf(callee.property) : undefined);
    const first = current.arguments[0];
    const firstText = first && first.type !== "SpreadElement" ? ctx.values.stringOf(first) : undefined;
    if (method !== undefined && (NAME_FILTERS.has(method) || method === "get") && current.arguments.length >= 2) {
      if (firstText === undefined || normalizeNeverName(firstText) === PREFERENCE_NAME_FIELD) return true;
    }
    if (method !== undefined && (ENCODED_QUERY_METHODS.has(method) || (method === "addQuery" && current.arguments.length === 1))) {
      if (firstText === undefined) return true;
      if (parseEncodedQuery(firstText).fields.some((f) => normalizeNeverName(f.path[0] ?? "") === PREFERENCE_NAME_FIELD)) return true;
    }
    return recordNamed(callee.object, ctx, depth + 1);
  };

  /**
   * True when a preference write is tied to literal, unlisted names on its own path (FIX-111): a
   * GlideQuery by the chain it is built from, or by the object an insert writes; a record by the
   * rows the script loads it with and the names it gives it (property-rows.ts).
   */
  const isTied = (site: PreferenceSite, ctx: FinishContext, rows: () => PreferenceRows): boolean => {
    if (site.shadowed) return false;
    if (site.namedByObject) return true;
    if (site.receiver === undefined) return false;
    // A query narrowed step by step (`q = q.where(…)`) has a value the analyzer cannot type among its own.
    return ctx.values.valueOf(site.receiver).some((v) => v.kind === "GQ") ? recordNamed(site.receiver, ctx, 0, site.reaching) : rows().isNamed(site.receiver);
  };

  /** True for a global whose code the analyzer does not know: not the platform's, not ECMAScript's. */
  const isUnseenGlobal = (name: string): boolean =>
    serverGlobal(name) === undefined && knownClass(name) === undefined && !CATALOGUE.globals.some((entry) => entry.name === name);

  /**
   * The calls of a method chosen at run time that may write a user preference under a name the
   * analyzer cannot resolve (FIX-111): in a script that reaches a GlideUser or names its
   * preferences, and of a value that code the analyzer does not see hands the script, which may be
   * a GlideUser the script never names.
   */
  const chosenPreferenceCalls = (ctx: FinishContext): ChosenCallSite[] => {
    const fitsOf = (methods: readonly AnyNode[]) => PREFERENCE_METHODS.map(propertyNameTest(spelledArguments(methods, ctx, true)));
    const fits = fitsOf(chosenCalls.flatMap(({ method }) => (method ? [method] : [])));
    const isPlacedFit = fitsOf(placed.map(({ method }) => method));
    const kept = placed.filter((_, i) => isPlacedFit.some((matches) => matches[i]));
    const keptNames = new Set(kept.map(({ name }) => name));
    const keptObjects = new Set(kept.map(({ object }) => object));
    const keptFunctions = new Set(kept.map(({ fn }) => fn));
    /** True when the script puts a method chosen at run time where `from` reads one: under that name, in that object, or as that function's result. */
    const isPlaced = (from: AnyNode): boolean => {
      if (from.type === "CallExpression") return scriptFunctions(from.callee, ctx.scopes).some((fn) => keptFunctions.has(fn));
      if (from.type !== "MemberExpression") return false;
      const name = memberNameOf(from, ctx.values);
      if (name !== undefined && keptNames.has(name)) return true;
      const object = unwrap(from.object);
      const binding = object.type === "Identifier" ? ctx.scopes.resolve(object) : undefined;
      return binding !== undefined && keptObjects.has(binding);
    };
    let at = 0;
    const open = chosenCalls.filter(({ method, keptMethod }) => {
      if (!method) return !keptMethod || isPlaced(keptMethod);
      const index = at++;
      return fits.some((matches) => matches[index]);
    });
    if (open.length === 0 || USER_WORDS.some((word) => namesClass(ctx, word))) return open;
    const isHanded = handedValues(
      ctx.scopes,
      {
        calls: calls.map((call) =>
          call.type === "TaggedTemplateExpression"
            ? { callee: call.tag, args: [call.quasi, ...call.quasi.expressions] }
            : { callee: call.callee, args: call.arguments },
        ),
        returns: returned,
        stored,
        defaults,
      },
      {
        functionsOf: (callee) => scriptFunctions(callee, ctx.scopes),
        rootsOf: valueRoots,
        isUnseen: isUnseenGlobal,
        // `gs[m]()` and `gs.getSession()[m]()` may give the session's user.
        isUnread: (member) =>
          member.type === "MemberExpression" &&
          member.computed &&
          staticPropertyName(member) === undefined &&
          ctx.values.stringOf(member.property) === undefined &&
          (stripGlobal(globalName(member.object, ctx.scopes) ?? aliasedGlobalName(member.object, ctx.scopes) ?? "") === "gs" ||
            ctx.values.valueOf(member.object).some((v) => v.kind === "Session")),
      },
    );
    return open.filter(({ on }) => on.some(isHanded));
  };

  /** True when a method matched by its name alone is a map's own (`new Map().set(k, v)`). */
  const isMapMethod = (match: EffectMatch): boolean => match.via === "bare" && (match.receiver === "Map" || match.receiver === "WeakMap");

  /** True when `set` of a value the analyzer cannot type may be GlideProperties.set: the script names that class (FIX-063). */
  const namesProperties = (ctx: WalkContext): boolean => namesClass(ctx, "GlideProperties");

  /** The keys a GlideQuery write sets: an object literal's; anything else names its fields at run time. */
  const objectFields = (arg: AnyNode | undefined, ctx: WalkContext): void => {
    if (!arg) return;
    const object = unwrap(arg);
    if (object.type !== "ObjectExpression") {
      unnamedField = true;
      return;
    }
    for (const property of object.properties) {
      if (property.type === "SpreadElement") unnamedField = true;
      else if (property.computed) noteField(ctx.values.stringOf(property.key));
      else noteField(property.key.type === "Identifier" ? property.key.name : property.key.type === "Literal" ? String(property.key.value) : undefined);
    }
  };

  /**
   * The keys an object literal names (FIX-287): a computed one the analyzer reads; `undefined` for
   * one it cannot read, a spread, or a value that is no object literal (review round 1).
   */
  const objectKeys = (arg: AnyNode, ctx: WalkContext): Array<string | undefined> => {
    const object = unwrap(arg);
    if (object.type !== "ObjectExpression") return [undefined];
    return object.properties.map((property) => {
      if (property.type === "SpreadElement") return undefined;
      return property.computed
        ? ctx.values.stringOf(property.key)
        : property.key.type === "Identifier"
          ? property.key.name
          : property.key.type === "Literal"
            ? String(property.key.value)
            : undefined;
    });
  };

  /**
   * The never rows of a call's catalogue matches. `args` are what the method gets: a call's
   * arguments, or a tag's template, whose first argument is the array of its strings.
   */
  const writeMatches = (
    ctx: WalkContext,
    matches: readonly EffectMatch[],
    site: Site,
    first: FirstName,
    records: ReadonlyArray<AnyNode | null | undefined>,
    /** The call of the method by its name, on the record it names. */
    call?: { readonly record: AnyNode | undefined; readonly args: readonly AnyNode[] },
    judged = true,
    /** A method taken without a call: whether the analyzer reads its every run (FIX-154: a drop's table is the run's). */
    taken?: "seen" | "unseen",
  ): void => {
    // The method of a value that may be another one is any method of its name too (FIX-108).
    const names = new Set(matches.flatMap(({ entry, via, other }) => (other && via === "class" && entry.kind === "method" ? [entry.method] : [])));
    const guesses = [...names].flatMap((name) => untypedEffects(name, ctx));
    for (const match of [...matches, ...guesses]) {
      const entry = match.entry;
      if (entry.kind !== "method") continue;
      // `set(<a listed property>, …)` on a value the analyzer cannot type may be GlideProperties.set, in any script (FIX-063).
      if (match.via === "bare" && UNTYPED_PROPERTY_METHODS.has(entry.method))
        propertyWrite(ctx, { ...site, what: `${site.what} (which may be GlideProperties.set)` }, first, false);
      // A call without arguments names no property.
      if (entry.rule === "WRITE-PROPERTY") propertyWrite(ctx, site, first, judged && call?.args.length !== 0 && !isMapMethod(match));
      if (entry.rule === "WRITE-PREFERENCE") preferenceWrite(ctx, site, first);
      // A TableUtils drop deletes its table with every record and field (FIX-154); a word only the
      // `drop*` row matches, on a value the analyzer cannot type in a script that never names
      // TableUtils (`dropdown`), stays B-035's WRITE-SCHEMA. That row names no table argument: its
      // drop may be of its TableUtils's table or of one its arguments name (review round 1).
      if (isTableDrop(entry) && !dropWord([match], ctx)) {
        const receiver = site.receiver ?? (entry.class === "A4S" ? undefined : call?.record);
        const args = call ? call.args : "text" in first ? undefined : records;
        // Its table argument, which a name built in parts may spell (review round 2): the first, or
        // for a drop the API page does not list, any.
        const named = match.tables.length > 0 ? (args ?? []).slice(0, 1) : (args ?? []);
        for (const arg of named) if (arg) noteTableArgument(arg);
        const tables =
          match.tables.length > 0
            ? match.tables
            : unlistedDropTables(
                receiver ? ctx.values.valueOf(receiver) : undefined,
                args?.map((arg) => (arg && arg.type !== "SpreadElement" ? ctx.values.valueOf(arg) : undefined)),
              );
        // The expressions its table is spelled by: its table argument, else its TableUtils's constructor's (review round 3).
        const own = named.length === 0 || match.tables.length === 0 ? constructorTables(receiver, ctx) : [];
        const nodes =
          args === undefined || own === undefined || named.some((arg) => !arg || arg.type === "SpreadElement") ? undefined : [...(named as AnyNode[]), ...own];
        tableDrop(ctx, site, tables, dropsExtensions(entry), taken, nodes && nodes.length > 0 ? nodes : undefined);
      }
      // A run of a scheduled job runs its record, which may be a control's named job (FIX-154).
      if (entry.rule === "EXEC-ASYNC-JOB" && entry.method === "executeNow") jobRun(ctx, site, first);
      if (!entry.dml) continue;
      const tables: Array<string | null> = [...match.tables];
      // The wrapper's helpers on an untyped receiver (`api.mustInsert(gr)`): the record is an argument.
      if (entry.class === "A4S") for (const record of records) tables.push(...argumentTables(record, ctx.values));
      if (entry.class === "GlideQuery" && tables.some((t) => t === null || isNeverFieldTable(t, place))) {
        if ("node" in first) objectFields(first.node && first.node.type !== "SpreadElement" ? first.node : undefined, ctx);
        else unnamedField = true;
      }
      if (entry.class === "GlideQuery" && !("node" in first && first.node === undefined) && neverMethodOps(entry.method).some((op) => op !== "delete"))
        noteParts(
          tables.flatMap((table) => (table === null ? [] : [{ kind: "GQ" as const, table, chain: [] }])),
          "node" in first && first.node && first.node.type !== "SpreadElement" ? objectKeys(first.node, ctx) : [undefined],
        );
      const record = entry.class === "A4S" ? call?.args[0] : call?.record;
      // A GlideQuery write's object may set the preference's name (B-259).
      const namedByObject =
        entry.class === "GlideQuery" &&
        tables.some((t) => t === null || normalizeNeverName(t) === NEVER_PREFERENCE_TABLE) &&
        "node" in first &&
        GLIDE_QUERY_WRITES.has(entry.method) &&
        notePreferenceObject(first.node, ctx, guesses.includes(match), match.via === "class" && !guesses.includes(match)) &&
        // An update's object renames the rows its chain selects; so does an insertOrUpdate of a sys_id (FIX-111).
        neverMethodOps(entry.method).includes("insert") &&
        !(entry.method === "insertOrUpdate" && setsRow(first.node, ctx));
      // The wrapper's helpers get the record as their argument.
      const receiver = entry.class === "A4S" && records[0] ? records[0] : (call?.record ?? site.receiver);
      recordWrite(
        ctx,
        { ...site, ...(receiver ? { receiver } : {}), ...(namedByObject ? { namedByObject: true } : {}) },
        neverMethodOps(entry.method),
        tables,
        call && record && { record, method: entry.method, args: call.args },
      );
    }
  };

  /** `x.setValue(f, v)`, `x.f.setValue(v)`, `x.getElement(f).setValue(v)`, `x.applyEncodedQuery(q)`. */
  const fieldSetterCall = (ctx: WalkContext, member: MemberExpression, name: string, first: FirstName, argCount: number): void => {
    const values = ctx.values.valueOf(member.object);
    const firstName = firstText(first, ctx);
    if (QUERY_SETTERS.has(name)) {
      noteParts(values, queryNames(name, firstName));
      for (const field of queryPaths(name, firstName)) references.set(values, field);
      if (!values.some((v) => isFieldRecord(v) || isUntyped(v))) return;
      if (name === "applyTemplate" || firstName === undefined) {
        unnamedField = true;
        return;
      }
      const query = parseEncodedQuery(firstName);
      // A field written as a label (FIX-034) is a field the analyzer cannot name: the platform may match it in any letter case.
      if (query.errors.length > 0 || query.labels.length > 0) unnamedField = true;
      for (const field of query.fields) noteField(field.path[0]);
      return;
    }
    noteParts(values, [firstName]);
    references.set(
      values.filter((v) => v.kind === "GR"),
      firstName,
    );
    references.element(values);
    if (values.some(isUntyped)) {
      // A record's field, or the element's own, as below.
      const receiver = unwrap(member.object);
      if (argCount >= 2) references.set([UNKNOWN], firstName);
      else if (receiver.type === "MemberExpression") references.set([UNKNOWN], memberName(receiver, ctx));
      else {
        const got = receiver.type === "CallExpression" && receiver.callee.type === "MemberExpression" && staticPropertyName(receiver.callee) === "getElement";
        const arg = got ? receiver.arguments[0] : undefined;
        references.set([UNKNOWN], arg && arg.type !== "SpreadElement" ? ctx.values.stringOf(arg) : undefined);
      }
    }
    for (const value of values) {
      if (isFieldElement(value)) value.path.forEach(noteField);
      else if (isFieldRecord(value)) noteField(firstName);
      if (isUntyped(value)) {
        // Either a record (`setValue(field, value)`) or an element (`x.f.setValue(value)`): both names count.
        const receiver = unwrap(member.object);
        if (argCount >= 2 || "text" in first || firstName !== undefined) noteField(firstName);
        if (receiver.type === "MemberExpression") noteField(memberName(receiver, ctx));
        else if (receiver.type === "CallExpression" && receiver.callee.type === "MemberExpression" && staticPropertyName(receiver.callee) === "getElement") {
          const arg = receiver.arguments[0];
          noteField(arg && arg.type !== "SpreadElement" ? ctx.values.stringOf(arg) : undefined);
        } else if (argCount < 2) {
          // An element the analyzer cannot trace to its field (a helper's parameter, its return
          // value, a variable): the field it sets has no name here (FIX-062 review round 2).
          noteField(undefined);
        }
      }
    }
  };

  /**
   * `x[m](…)` or ``x[m]`…` ``, a method chosen at run time, on a value that may be a record of a
   * field-narrowed table, of a table the analyzer cannot resolve, or one it cannot type (FIX-062
   * review round 1): it may be a field setter, so it sets a field the analyzer cannot name (an
   * element's own field, on an element), unless every name it may have is a method that sets none.
   */
  const computedFieldCall = (ctx: WalkContext, object: AnyNode, property: AnyNode): void => {
    // A platform or ECMAScript global itself (`gs[m](…)`) is no record (review round 2); the
    // business rule's `current` and `previous` are.
    const global = unwrap(object).type === "Identifier" ? globalName(unwrap(object), ctx.scopes) : undefined;
    if (global !== undefined && NON_RECORD_GLOBALS.has(serverGlobal(stripGlobal(global))?.id ?? "")) return;
    const names = ctx.values.valueOf(property);
    const sets = (nonSetters: ReadonlySet<string>, objectWrites: boolean): boolean =>
      names.some((v) => v.kind !== "Str" || !nonSetters.has(v.value) || (objectWrites && GLIDE_QUERY_WRITES.has(v.value)));
    for (const value of ctx.values.valueOf(object)) {
      const element = value.kind === "Element";
      if (element ? sets(ELEMENT_NON_SETTERS, false) : sets(RECORD_NON_SETTERS, isUntyped(value))) {
        if (element) references.element([value]);
        else references.set([value], undefined);
      }
      if (isFieldElement(value)) {
        if (sets(ELEMENT_NON_SETTERS, false)) value.path.forEach(noteField);
      } else if (isFieldRecord(value) || isUntyped(value)) {
        // A GlideQuery's writes take the object of the fields they set; a value the analyzer cannot type may be one.
        if (sets(RECORD_NON_SETTERS, value.kind === "GQ" || isUntyped(value))) noteField(undefined);
      } else if (element ? sets(ELEMENT_NON_SETTERS, false) : sets(RECORD_NON_SETTERS, value.kind === "GQ")) {
        // Another table's element (its own field) or record (a field the analyzer cannot name), for the MFA row's hierarchy rule (FIX-287 review round 1).
        noteParts([value], element ? [] : [undefined]);
      }
    }
  };

  /** True when a value may be a record of a field-narrowed table (or of a table the analyzer cannot resolve). */
  const holdsFieldRecord = (node: AnyNode, ctx: FinishContext): boolean =>
    ctx.values.valueOf(node.type === "SpreadElement" ? node.argument : node).some((v) => (v.kind === "GR" || v.kind === "GQ") && isFieldRecord(v));

  /** True when a value may be a record typed to the user preferences (B-259). */
  const holdsPreferenceRecord = (node: AnyNode, ctx: FinishContext): boolean =>
    ctx.values.valueOf(node.type === "SpreadElement" ? node.argument : node).some(isPreferenceRecord);

  /**
   * The variables and parameters that may hold a value `typed` says is one, and whether one went
   * where the analyzer does not follow a parameter: one walk for the flow of a user preference
   * record (B-259 review round 8) and of a record or an element of a field-narrowed table (FIX-062
   * review rounds 2 and 3). The walk types no parameter, so a value is followed into the script's
   * own functions: a call, a `new` or a tag passes it, or a variable that may hold it, at a
   * parameter's position, or a default gives it, and a variable written from one holds it too,
   * through any number of functions (each variable once). With `members`, a value taken from one
   * holds it too (`r.audit`, `r.getElement(k)`, a destructuring of it): an element of a record is
   * set through it. One that goes where a parameter is not followed (a pattern, a rest parameter,
   * `arguments`, a spread argument) is `lost`.
   */
  const followHolders = (ctx: FinishContext, typed: (node: AnyNode) => boolean, members: boolean): { held: Set<Binding>; lost: boolean } => {
    const { scopes } = ctx;
    const held = new Set<Binding>();
    // Where a variable's value goes: a parameter of the script's functions, a variable written
    // from it, the name a default binds. Each value typed where it stands starts there.
    type Sink = { fns: AnyNode[]; index: number; spread: boolean } | { binding: Binding } | { pattern: AnyNode };
    const sinks = new Map<Binding, Sink[]>();
    const starts: Sink[] = [];
    const note = (value: AnyNode, sink: Sink): void => {
      const inner = value.type === "SpreadElement" ? value.argument : value;
      if (typed(inner)) starts.push(sink);
      const roots = members ? memberChains(inner, ctx).map((chain) => chain.root) : valueRoots(inner);
      for (const root of roots) {
        const binding = root.type === "Identifier" ? scopes.resolve(root) : undefined;
        if (!binding) continue;
        const list = sinks.get(binding);
        if (list) list.push(sink);
        else sinks.set(binding, [sink]);
      }
    };
    for (const call of calls) {
      const fns = scriptFunctions(calleeOf(call), scopes);
      if (fns.length === 0) continue;
      const { args, offset } = argumentsOf(call);
      args.forEach((arg, i) => note(arg, { fns, index: i + offset, spread: arg.type === "SpreadElement" }));
    }
    for (const { left, right } of defaults) {
      const binding = left.type === "Identifier" ? scopes.resolve(left) : undefined;
      note(right, binding ? { binding } : { pattern: left });
    }
    for (const binding of scopes.bindings)
      for (const d of binding.definitions) {
        if (d.value !== undefined) note(d.value, { binding });
        // A destructuring takes its variables from members of its source (`var { audit } = d`).
        const source = members ? destructuringSource(d) : undefined;
        if (source) note(source, { binding });
      }
    // Where `arguments` is read, once: a function that reads it within its body loses what it gets.
    const argumentsAt = scopes.unresolved.filter((id) => id.name === "arguments").map((id) => id.start);
    argumentsAt.sort((a, b) => a - b);
    const readsArguments = (fn: AnyNode): boolean => {
      const at = argumentsAt[firstAtOrAfter(argumentsAt, fn.start)];
      return at !== undefined && at < fn.end;
    };
    let lost = false;
    const queue: Binding[] = [];
    const hold = (binding: Binding): void => {
      if (held.has(binding)) return;
      held.add(binding);
      queue.push(binding);
    };
    const reach = (sink: Sink): void => {
      if ("pattern" in sink) lost = true;
      else if ("binding" in sink) hold(sink.binding);
      else if (sink.spread) lost = true;
      else
        for (const fn of sink.fns) {
          const param = parameterAt(fn, sink.index, scopes, readsArguments);
          if (param === "lost") lost = true;
          else if (param) hold(param);
        }
    };
    starts.forEach(reach);
    while (queue.length > 0 && !lost) for (const sink of sinks.get(queue.pop()!) ?? []) reach(sink);
    return { held, lost };
  };

  /**
   * The flow of a record or an element of a field-narrowed table (FIX-062 review rounds 2 and 3),
   * followed once, in `finish`: also from a name read inside `with` on such a record.
   */
  let fieldHolders: { held: Set<Binding>; lost: boolean } | undefined;
  const fieldHoldersOf = (ctx: FinishContext): { held: Set<Binding>; lost: boolean } =>
    (fieldHolders ??= followHolders(
      ctx,
      (node) =>
        ctx.values.valueOf(node).some((v) => ((v.kind === "GR" || v.kind === "GQ") && isFieldRecord(v)) || isFieldElement(v)) ||
        memberChains(node, ctx).some(({ root }) => withValues.has(root) || isWithElement(root)),
      true,
    ));

  /**
   * The ways `node` may be taken from a variable: its root, and the fields named on the way
   * (`r.audit`, `r.ref.audit`, `r[k]` and `r.getElement(k)`, `undefined` for a name the analyzer
   * cannot tell), through `a || b`, `c ? a : b`, `(x, a)` and `a = b`.
   */
  const memberChains = (node: AnyNode, ctx: FinishContext): Array<{ root: AnyNode; names: Array<string | undefined> }> =>
    valueRoots(node.type === "SpreadElement" ? node.argument : node).map((start) => {
      const names: Array<string | undefined> = [];
      let n = start;
      for (;;) {
        if (n.type === "MemberExpression") {
          names.push(memberName(n, ctx));
          n = unwrap(n.object);
        } else if (n.type === "CallExpression" && n.callee.type === "MemberExpression" && staticPropertyName(n.callee) === "getElement") {
          const arg = n.arguments[0];
          names.push(arg && arg.type !== "SpreadElement" ? ctx.values.stringOf(arg) : undefined);
          n = unwrap(n.callee.object);
        } else if (isWithElement(n)) {
          // `with (d) { lib.off(getElement('audit')); }`: the element of the with object (review round 4).
          const arg = (n as CallExpression).arguments[0];
          names.push(arg && arg.type !== "SpreadElement" ? ctx.values.stringOf(arg) : undefined);
          break;
        } else break;
      }
      return { root: n, names };
    });

  /**
   * Notes what `node`, handed to code the analyzer does not follow or put where it cannot follow
   * it, may have set (FIX-062 review round 2): an element of a field-narrowed table, its field
   * (`lib.off(d.audit)`; `d[k]` or `d.getElement(k)`, any field); a value taken from a helper's
   * parameter that may hold such a record or element, its field, or any field.
   */
  const noteHandedFields = (node: AnyNode, ctx: FinishContext): void => {
    const handed = ctx.values.valueOf(node.type === "SpreadElement" ? node.argument : node);
    noteParts(
      handed.filter((v) => v.kind === "Element"),
      [],
    );
    for (const v of handed) if (isFieldElement(v)) v.path.forEach(noteField);
    const { held } = fieldHoldersOf(ctx);
    for (const { root, names } of memberChains(node, ctx)) {
      if (isHeld(root, held, ctx.scopes)) (names.length === 0 ? [undefined] : names).forEach(noteField);
      else if (names.length > 0 && holdsFieldRecord(root, ctx)) names.forEach(noteField);
      // `with (d) { lib.off(audit); }`: the name may be the object's field (review round 3); a bare
      // `getElement(k)` there is its element `k` (review round 4).
      if (withValues.has(root)) [(root as { name: string }).name, ...names].forEach(noteField);
      else if (isWithElement(root)) names.forEach(noteField);
    }
  };

  /**
   * True when a user preference record goes where the analyzer does not follow it, so that code it
   * does not see may give it any name: handed to such code (a call's argument, a tag's value),
   * stored or returned, by the script or by a parameter of the script's own function that may hold
   * one, as {@link followHolders} follows it (review round 8). One that goes where a parameter is
   * not followed counts at once.
   */
  const preferenceHandedOver = (ctx: FinishContext): boolean => {
    const { held, lost } = followHolders(ctx, (node) => holdsPreferenceRecord(node, ctx), false);
    if (lost) return true;
    const holds = (node: AnyNode): boolean => {
      const value = node.type === "SpreadElement" ? node.argument : node;
      return holdsPreferenceRecord(value, ctx) || valueRoots(value).some((root) => isHeld(root, held, ctx.scopes));
    };
    return calls.some((call) => handedOver(call, ctx, holds)) || escapes.some((node) => holds(node));
  };

  /**
   * A call of code the walk does not see, which may change what it is handed: not the script's own
   * function, the wrapper's helpers (where they are surely its own, FIX-141), gs, or an ECMAScript
   * built-in that only reads its arguments.
   * `Object.assign(gr, …)` sets fields; `Function.prototype.call.call(gr.setValue, gr, …)` and an
   * array method's `thisArg` run a function with the record as `this`, and `Array.prototype.push`
   * is a container's method (FIX-062 review round 2). One check for the field-narrowed rows and the
   * user preferences (B-259 review round 8).
   */
  const unseenCall = (node: CallLike, ctx: FinishContext): boolean => {
    const callee = unwrap(calleeOf(node));
    if (isScriptFunction(callee, ctx.scopes)) return false;
    const owner =
      callee.type === "MemberExpression"
        ? (globalName(callee.object, ctx.scopes) ?? aliasedGlobalName(callee.object, ctx.scopes))
        : globalName(callee, ctx.scopes);
    if (owner !== undefined) {
      const root = stripGlobal(owner).split(".")[0]!;
      // The wrapper's helpers change no field of what they are handed, unless they may not be its
      // own: also where no wrapper runs (`--raw`, a `javascript:` value's script).
      if (root === "gs" || (root === "A4S" && options.raw !== true && !ctx.values.helperInDoubt())) return false;
      // `JSON.stringify(gr, replacer)` runs the replacer with the record as `this`: one the walk
      // does not see may set its fields (review round 3). So may it by a computed key, a key the
      // analyzer cannot read, or through `call`, `apply` or `bind` (review round 4).
      if (serverGlobal(root)?.id === "ecmascript" && !HANDING_BUILTINS.has(root)) {
        const path = calleePath(callee, ctx);
        if (path === undefined || path[0] !== "JSON" || path.length < 2) return false;
        if (path[1] === undefined) return true;
        if (path[1] !== "stringify") return false;
        return path.length > 2 || unseenFunction(node, ctx);
      }
    }
    return true;
  };

  /**
   * The names of a callee from the global it starts at (`JSON.stringify.call`,
   * `global.JSON['stringify']`), a computed key read as its string; `undefined` for a key the
   * analyzer cannot read (review round 4).
   */
  const calleePath = (callee: AnyNode, ctx: FinishContext): Array<string | undefined> | undefined => {
    const keys: Array<string | undefined> = [];
    let n = unwrap(callee);
    while (n.type === "MemberExpression") {
      keys.unshift(memberName(n, ctx));
      n = unwrap(n.object);
    }
    const root = globalName(n, ctx.scopes) ?? aliasedGlobalName(n, ctx.scopes);
    if (root === undefined) return undefined;
    const path: Array<string | undefined> = [...root.split("."), ...keys];
    while (path[0] === "global") path.shift();
    return path;
  };

  /** `JSON.stringify`'s replacer, when it may be a function the walk does not see: not a literal, an array, an object, `undefined` or the script's own function. */
  const unseenFunction = (node: CallLike, ctx: FinishContext): boolean => {
    const { args, offset } = argumentsOf(node);
    const replacer = args[1 - offset];
    if (replacer === undefined) return false;
    if (replacer.type === "SpreadElement") return true;
    const value = unwrap(replacer);
    if (value.type === "Literal" || value.type === "TemplateLiteral" || value.type === "ArrayExpression" || value.type === "ObjectExpression") return false;
    if (value.type === "Identifier" && value.name === "undefined" && !ctx.scopes.resolve(value)) return false;
    return !isScriptFunction(value, ctx.scopes);
  };

  /**
   * A record passed to code the walk does not see: a record of a field-narrowed table, which may set
   * any field there, or, with `holds`, a user preference record (B-259). A container's method
   * (`rows.push(t)`) counts too: the analyzer does not follow what the container is handed to.
   */
  const handedOver = (node: CallLike, ctx: FinishContext, holds = holdsFieldRecord): boolean =>
    unseenCall(node, ctx) && argumentsOf(node).args.some((arg) => holds(arg, ctx));

  /** True when a `with` object may be a record or an element of a field-narrowed table, or a value the analyzer cannot type (review rounds 3 and 4). */
  const mayHoldFields = (object: AnyNode, ctx: WalkContext): boolean =>
    ctx.values.valueOf(object).some((v) => isFieldRecord(v) || isFieldElement(v) || isUntyped(v));

  /** A bare `getElement(k)` read inside `with` on a record of a field-narrowed table or a value the analyzer cannot type (review round 4). */
  const isWithElement = (node: AnyNode): boolean =>
    node.type === "CallExpression" && node.callee.type === "Identifier" && node.callee.name === "getElement" && withValues.has(node.callee);

  /**
   * Whether a call runs code the analyzer does not see that may read a member by a name it is given
   * (FIX-112): one `unseenCall` counts as code that may change what it is handed, not of a
   * catalogued class, nor a method of a value whose members are known (a record, a string, the
   * script's own literal).
   */
  const namedToUnseen = (node: CallLike, ctx: FinishContext): boolean => {
    if (!unseenCall(node, ctx)) return false;
    const callee = unwrap(calleeOf(node));
    if (callee.type === "MemberExpression") return mayHoldMethods(callee.object, ctx);
    const name = globalName(callee, ctx.scopes) ?? aliasedGlobalName(callee, ctx.scopes);
    return name === undefined || knownClass(name) === undefined;
  };

  /** What arguments hand on: each of them, and what an array or an object literal among them holds. */
  const handedNodes = (args: ReadonlyArray<AnyNode | null>): AnyNode[] => {
    const out: AnyNode[] = [];
    const open = [...args];
    while (open.length > 0) {
      const next = open.pop();
      if (!next) continue;
      const node = unwrap(next);
      if (node.type === "SpreadElement") open.push(node.argument);
      else if (node.type === "ArrayExpression") open.push(...node.elements);
      else if (node.type === "ObjectExpression") open.push(...node.properties.map((p) => (p.type === "SpreadElement" ? p : p.value)));
      else out.push(node);
    }
    return out;
  };

  /** `gr.update.call(gr)`, `.apply`, `.bind`, `Reflect.apply(gr.update, gr, [])`: a record's own method by its name, which sets no field. */
  const runsNonSetter = (node: CallLike, ctx: FinishContext): boolean => {
    const callee = unwrap(calleeOf(node));
    if (callee.type !== "MemberExpression") return false;
    const name = memberName(callee, ctx);
    const reflected = name === "apply" && globalName(callee.object, ctx.scopes) === "Reflect" ? argumentsOf(node).args[0] : undefined;
    const target = reflected ?? (name !== undefined && THIS_METHODS.has(name) ? callee.object : undefined);
    const method = target && target.type !== "SpreadElement" ? unwrap(target) : undefined;
    const run = method?.type === "MemberExpression" ? memberName(method, ctx) : undefined;
    if (method?.type !== "MemberExpression" || run === undefined || !RECORD_NON_SETTERS.has(run)) return false;
    const owners = ctx.values.valueOf(method.object);
    return owners.length > 0 && owners.every((v) => v.kind === "GR" && !mayBeOther(v));
  };

  /**
   * The writes of the records that references name (reference-writes.ts): one whose table the
   * knowledge resolves is a write of that table, with its field; else a field a row names, or one
   * the analyzer cannot read, refuses the script. The method's name as a string that is a whole text
   * of the script (`Reflect.get(gr, 'updateWithReferences')`) counts as the method.
   */
  const referencedWrites = (ctx: FinishContext): void => {
    for (const node of references.sets ? strings : [])
      for (const text of runsOf(partsOf(node, ctx)))
        if (REFERENCE_METHODS.has(text)) references.site({ position: positionOf(node), what: `'${text}'`, tables: [null] });
    if (!references.any) return;
    // A record handed to code the analyzer does not see: any field, through any reference; an element, its own.
    for (const call of calls) {
      if (!unseenCall(call, ctx) || runsNonSetter(call, ctx)) continue;
      for (const arg of handedNodes(argumentsOf(call).args)) {
        const values = ctx.values.valueOf(arg);
        references.set(
          values.filter((v) => v.kind === "GR"),
          undefined,
        );
        references.element(values);
        // `Object.assign(gr.r, o)`, `Reflect.set(gr.r, f, v)`: a field of the referenced record.
        const callee = unwrap(calleeOf(call));
        const owner = callee.type === "MemberExpression" ? globalName(callee.object, ctx.scopes) : undefined;
        if (owner !== undefined && HANDING_BUILTINS.has(stripGlobal(owner)))
          references.set(
            values.filter((v) => v.kind === "Element"),
            undefined,
          );
      }
    }
    const referenced = new Map<string, Set<string | undefined>>();
    for (const { site, tables, open } of references.judge()) {
      for (const [table, fields] of tables) {
        const all = referenced.get(table) ?? new Set();
        for (const field of fields) {
          all.add(field);
          if (isNeverFieldTable(table, place)) noteField(field);
          noteParts([{ kind: "GQ", table, chain: [] }], [field]);
        }
        referenced.set(table, all);
        recordWrite(ctx, { position: site.position, what: `${site.what}, which writes the referenced records too,` }, REFERENCE_OPS, [table]);
      }
      for (const { hit, fields } of open)
        report(ctx, hit.row.rule, neverReferenceMessage(site.what, hit, fields), site.position, "medium", undefined, neverReferenceFix(hit.row.rule));
    }
    if (referenced.size > 0) sink.neverReferenced = referenced;
  };

  /**
   * Whether the arguments of a call are data, which name no namespace (B-946 review round 1): a
   * field, a query value or a value a typed record's or query's own method gets, a `gs` log's text,
   * and the plugin manager's question whether one is active.
   */
  const dataArguments = (node: CallExpression, ctx: FinishContext): boolean => {
    const callee = unwrap(node.callee);
    if (callee.type !== "MemberExpression") return false;
    const name = memberName(callee, ctx);
    if (name === undefined) return false;
    const owner = globalName(callee.object, ctx.scopes) ?? aliasedGlobalName(callee.object, ctx.scopes);
    if (owner !== undefined) return stripGlobal(owner) === "gs" && GS_TEXT_METHODS.has(name);
    const values = ctx.values.valueOf(callee.object);
    return (
      values.length > 0 &&
      values.every(
        (v) =>
          !mayBeOther(v) &&
          (v.kind === "GR" || v.kind === "GQ" || v.kind === "Element"
            ? FIELD_VALUE_METHODS.has(name)
            : v.kind === "Class" && stripGlobal(v.name) === "GlidePluginManager" && name === "isActive"),
      )
    );
  };

  /** Whether an expression is a record's field: an element of a typed record, or what its `getValue` or `getDisplayValue` gives. */
  const recordValue = (node: AnyNode, ctx: FinishContext): boolean => {
    const at = unwrap(node);
    const every = (of: AnyNode, kind: "Element" | "GR"): boolean => {
      const values = ctx.values.valueOf(of);
      return values.length > 0 && values.every((v) => v.kind === kind && !mayBeOther(v));
    };
    if (at.type !== "CallExpression") return at.type !== "Literal" && every(at, "Element");
    const callee = unwrap(at.callee);
    if (callee.type !== "MemberExpression") return false;
    const name = memberName(callee, ctx);
    return (name === "getValue" || name === "getDisplayValue") && every(callee.object, "GR");
  };

  /** A name the script does not bind itself: inside `with`, it may be a member of the object. */
  const unbound = (id: AnyNode, ctx: WalkContext): boolean => {
    if (id.type !== "Identifier") return false;
    const binding = ctx.scopes.resolve(id);
    return !binding || binding.kind === "implicit";
  };

  /**
   * The update set's call matchers (B-259) for the member `method` of `object` (undefined: a name
   * the analyzer cannot tell): on a typed receiver by its class, on any receiver for the patterns
   * of every receiver; a receiver the analyzer cannot type waits for the end of the walk.
   */
  const callReference = (ctx: WalkContext, object: AnyNode, method: string | undefined, site: Site): void => {
    if (method === "prototype") return;
    const { classes, untyped } = receiverClasses(object, ctx);
    if (method === undefined) {
      for (const cls of classes) {
        for (const hit of neverClassCallHits(cls, callPlace)) {
          report(ctx, hit.row.rule, neverCallMessage(site.what, hit, "a method the analyzer cannot name, of that class"), site.position, "medium");
        }
      }
      return;
    }
    for (const cls of classes) {
      const hit = neverCallHit(cls, method, callPlace);
      if (hit) report(ctx, hit.row.rule, neverCallMessage(site.what, hit), site.position);
    }
    if (!untyped) return;
    const any = neverCallHit(undefined, method, callPlace);
    if (any) report(ctx, any.row.rule, neverCallMessage(site.what, any), site.position);
    if ([...callClasses].some((cls) => isNamedCall(neverCallHit(cls, method, callPlace)))) untypedCalls.push({ ...site, method });
  };

  /** Whether `key` is a for-in loop's key: every write of it is such a loop's head (FIX-112). */
  const forInKey = (key: AnyNode, ctx: WalkContext): boolean => {
    const binding = key.type === "Identifier" ? ctx.binding(key) : undefined;
    return (
      binding !== undefined && binding.definitions.length > 0 && binding.definitions.every((d) => d.kind === "iterate" && d.node.type === "ForInStatement")
    );
  };

  /** Whether the member `node` is called: directly, by `new`, as a tag, or through `call`, `apply` or `bind` (FIX-112). */
  const isCalledMember = (node: MemberExpression, ctx: WalkContext): boolean => {
    const ancestors = ctx.ancestors;
    let child: AnyNode = node;
    let i = ancestors.length - 1;
    while (i >= 0 && (ancestors[i]!.type === "ChainExpression" || ancestors[i]!.type === "ParenthesizedExpression")) child = ancestors[i--]!;
    const parent = ancestors[i];
    const calls = (outer: AnyNode | undefined, inner: AnyNode): boolean =>
      ((outer?.type === "CallExpression" || outer?.type === "NewExpression") && outer.callee === inner) ||
      (outer?.type === "TaggedTemplateExpression" && outer.tag === inner);
    if (calls(parent, child)) return true;
    if (parent?.type !== "MemberExpression" || parent.object !== child || !THIS_METHODS.has(memberName(parent, ctx) ?? "")) return false;
    return calls(ancestors[i - 1], parent);
  };

  /** The variable the member `node` is taken into whole (`var f = o[k]`, `f = o[k]`), if any (FIX-112). */
  const heldIn = (node: MemberExpression, ctx: WalkContext): Binding | undefined => {
    const ancestors = ctx.ancestors;
    let child: AnyNode = node;
    let i = ancestors.length - 1;
    while (i >= 0 && (ancestors[i]!.type === "ChainExpression" || ancestors[i]!.type === "ParenthesizedExpression")) child = ancestors[i--]!;
    const parent = ancestors[i];
    if (parent?.type === "VariableDeclarator" && parent.init === child && parent.id.type === "Identifier") return ctx.binding(parent.id);
    if (parent?.type === "AssignmentExpression" && parent.right === child && parent.operator === "=" && parent.left.type === "Identifier")
      return ctx.binding(parent.left);
    return undefined;
  };

  /** Notes the name a call runs (`f(…)`, `f.call(…)`, `f.bind(t)(…)`), for a for-in loop's member taken into it (FIX-112). */
  const noteCalledName = (callee: AnyNode, ctx: WalkContext): void => {
    let target = unwrap(callee);
    if (target.type === "CallExpression") {
      const inner = unwrap(target.callee);
      if (inner.type !== "MemberExpression" || memberName(inner, ctx) !== "bind") return;
      target = unwrap(inner.object);
    } else if (target.type === "MemberExpression" && THIS_METHODS.has(memberName(target, ctx) ?? "")) target = unwrap(target.object);
    if (target.type === "Identifier") calledNames.add(target);
  };

  /**
   * True when a member may be taken as a method (review round 8): not assigned, and not read for a
   * member of its own other than `call`, `apply` or `bind` (`rows[i].name` reads data).
   */
  const mayBeMethod = (node: MemberExpression, ctx: WalkContext): boolean => {
    if (isAssignTarget(node, ctx)) return false;
    const parent = ctx.parent;
    if (parent?.type !== "MemberExpression" || parent.object !== node) return true;
    const next = memberName(parent, ctx);
    return next === undefined || next === "call" || next === "apply" || next === "bind";
  };

  /**
   * Whether `node` is a whole argument of a log call of the global `gs` (`gs.info(row[k])`), which
   * only prints it, in a script that uses `gs` only to call its methods.
   */
  let gsOnlyCalled: boolean | undefined;
  const printedArgument = (node: AnyNode, ctx: WalkContext): boolean => {
    const parent = ctx.parent;
    if (parent?.type !== "CallExpression" || !parent.arguments.some((arg) => arg === node)) return false;
    if (!(gsOnlyCalled ??= ctx.source !== undefined && onlyCalledIn(ctx.source.text, "gs"))) return false;
    const callee = unwrap(parent.callee);
    if (callee.type !== "MemberExpression") return false;
    const name = memberName(callee, ctx);
    const owner = globalName(callee.object, ctx.scopes) ?? aliasedGlobalName(callee.object, ctx.scopes);
    return name !== undefined && GS_TEXT_METHODS.has(name) && owner !== undefined && stripGlobal(owner) === "gs";
  };

  /** What a member reference is, for messages: a call, a tag, or a method taken without a call. */
  const memberWhat = (node: MemberExpression, name: string | undefined, ctx: WalkContext): string => {
    const text = sourceName(node) || (name !== undefined ? `${sourceName(node.object) || "a value"}.${name}` : `${sourceName(node.object) || "a value"}[…]`);
    const parent = ctx.parent;
    if ((parent?.type === "CallExpression" || parent?.type === "NewExpression") && parent.callee === node) return `${text}()`;
    if (parent?.type === "TaggedTemplateExpression" && parent.tag === node) return `${text}\`…\``;
    return `${text} (taken without a call)`;
  };

  /**
   * Whether a `this` node may be the global object (B-234's rule; review round 3), asked of the node
   * itself, so a `this` the walk has not reached yet counts too (review round 6).
   */
  const globalThisAnswers = new WeakMap<AnyNode, boolean>();
  const thisIsGlobalObject = (node: AnyNode, ctx: ScriptContext): boolean => {
    let answer = globalThisAnswers.get(node);
    if (answer === undefined) globalThisAnswers.set(node, (answer = thisNodeMayBeGlobal(node, ctx)));
    return answer;
  };
  /**
   * Whether each step of a namespace question may be a namespace, as a question answered it (review
   * round 6), by the step's identity: a variable, a node, a function, or a variable's member.
   */
  const namespaceAnswers = new Map<object, boolean>();
  /** The same for the narrower question whether a step may be a namespace object (review round 8). */
  const namespaceObjectAnswers = new Map<object, boolean>();
  /** One identity per variable and text (a member's key, a pattern's keys), for the steps that stand for them. */
  const bindingKeys = new Map<Binding, Map<string, object>>();
  const bindingKey = (binding: Binding, text: string): object => {
    let byText = bindingKeys.get(binding);
    if (!byText) bindingKeys.set(binding, (byText = new Map()));
    let key = byText.get(text);
    if (!key) byText.set(text, (key = {}));
    return key;
  };
  /** The same per node and text, for a pattern's keys below a value that is no variable. */
  const nodeKeys = new WeakMap<AnyNode, Map<string, object>>();
  const nodeKey = (node: AnyNode, text: string): object => {
    let byText = nodeKeys.get(node);
    if (!byText) nodeKeys.set(node, (byText = new Map()));
    let key = byText.get(text);
    if (!key) byText.set(text, (key = {}));
    return key;
  };
  /** One key per function of the script, for a namespace question's steps: apart from the function as a value. */
  const functionKeys = new WeakMap<AnyNode, object>();
  const functionKey = (fn: AnyNode): object => {
    let key = functionKeys.get(fn);
    if (!key) functionKeys.set(fn, (key = {}));
    return key;
  };

  /** The name of an object literal's property: its identifier, its literal, or a computed name the analyzer resolves. */
  const propertyKey = (property: AnyNode, ctx: WalkContext): string | undefined => {
    if (property.type !== "Property") return undefined;
    if (!property.computed && property.key.type === "Identifier") return property.key.name;
    if (property.key.type === "Literal") return String(property.key.value);
    return property.computed ? ctx.values.stringOf(property.key) : undefined;
  };

  /** The object literals a value may be: the literal itself, or the literals a variable is written with. */
  const objectLiterals = (expr: AnyNode, ctx: WalkContext): AnyNode[] => {
    const node = unwrap(expr);
    if (node.type === "ObjectExpression") return [node];
    if (node.type !== "Identifier") return [];
    const binding = ctx.scopes.resolve(node);
    return binding ? objectLiteralsOf(binding) : [];
  };

  /** The object literals a variable is written with, once per variable. */
  const literalsByBinding = new Map<Binding, AnyNode[]>();
  const objectLiteralsOf = (binding: Binding): AnyNode[] => {
    let literals = literalsByBinding.get(binding);
    if (!literals) {
      literals = binding.definitions.flatMap((d) => (d.value && unwrap(d.value).type === "ObjectExpression" ? [unwrap(d.value)] : []));
      literalsByBinding.set(binding, literals);
    }
    return literals;
  };

  /** The script's own functions a callee may be: a function expression, or a variable every definition of which is a function. */
  const ownFunctions = (callee: AnyNode, ctx: WalkContext): AnyNode[] => {
    const node = unwrap(callee);
    if (isFunction(node)) return [node];
    if (node.type !== "Identifier") return [];
    const binding = ctx.scopes.resolve(node);
    if (!binding || binding.definitions.length === 0) return [];
    const fns = binding.definitions.map((d) => (d.kind === "function" ? d.node : d.value ? unwrap(d.value) : undefined));
    return fns.every((fn) => fn !== undefined && isFunction(fn)) ? (fns as AnyNode[]) : [];
  };

  /**
   * A step of a namespace question: a value, a variable, a function of the script, the values the
   * object literals written to a variable hold at a key (`held`), or the value at some keys below a
   * value (`path`, a pattern's).
   */
  type NamespaceStep =
    | { kind: "value"; node: AnyNode }
    | { kind: "variable"; binding: Binding }
    | { kind: "function"; fn: AnyNode }
    | { kind: "held"; binding: Binding; key: string }
    | { kind: "path"; node: AnyNode; keys: ReadonlyArray<string | undefined>; level: number }
    | { kind: "elements"; binding: Binding };

  /**
   * True when a value may be a namespace or the global object by what the source shows (review
   * round 3): a namespace's name, a variable written with one, `this` where it is the global
   * object, through `?:`, `||`, `&&`, `??`, an assignment or a sequence; an object that spreads one
   * (`{ ...SNC }`); a member of one, or an object literal's member that holds one; a call of the
   * script's own function that returns one, or `this` (called plainly: the global object). Every
   * alias, branch, key and member is followed once, however long the chain or deep the nesting,
   * and a cycle ends where it closes (review round 6).
   */
  const namespaceLike = (expr: AnyNode | null | undefined, ctx: WalkContext): boolean => (expr ? namespaceQuestion({ kind: "value", node: expr }, ctx) : false);

  /**
   * True when a value may be a namespace object (review round 8): as {@link namespaceLike}, but a
   * member of a namespace counts only where its name may name one (`Packages.java.lang`,
   * `x_kg_app.util`, a computed one); a capitalised member is a class or a constant
   * (`x_kg_app.KgfixConst`), whose own read the class-word rules judge, and so is its member.
   */
  const namespaceObjectLike = (expr: AnyNode | null | undefined, ctx: WalkContext): boolean =>
    expr ? namespaceQuestion({ kind: "value", node: expr }, ctx, true) : false;

  /** True when the value at `keys` below `source` may be a namespace: a member of a namespace may be one, and an object literal's member is followed. */
  const sourceMemberLike = (source: AnyNode | null | undefined, keys: ReadonlyArray<string | undefined>, ctx: WalkContext): boolean =>
    source ? namespaceQuestion({ kind: "path", node: source, keys, level: 0 }, ctx) : false;

  /** What a namespace question's step is known by, across questions: each step is followed once in all of them. */
  const namespaceIdentity = (step: NamespaceStep, ctx: WalkContext): object => {
    switch (step.kind) {
      case "value":
        return unwrap(step.node);
      case "variable":
        return step.binding;
      case "function":
        return functionKey(step.fn);
      case "held":
        return bindingKey(step.binding, `held ${step.key}`);
      case "elements":
        return bindingKey(step.binding, "elements");
      case "path": {
        const node = unwrap(step.node);
        const binding = node.type === "Identifier" ? ctx.scopes.resolve(node) : undefined;
        const text = `path ${JSON.stringify(step.keys.slice(step.level).map((key) => key ?? null))}`;
        return binding ? bindingKey(binding, text) : nodeKey(node, text);
      }
    }
  };

  /** One namespace question, from its first step (review round 6); `object`: whether it may be a namespace object (review round 8). */
  const namespaceQuestion = (first: NamespaceStep, ctx: WalkContext, object = false): boolean => {
    const answers = object ? namespaceObjectAnswers : namespaceAnswers;
    return (
      searchSteps<NamespaceStep, true>(first, {
        identity: (step) => namespaceIdentity(step, ctx),
        known: (step) => {
          const known = answers.get(namespaceIdentity(step, ctx));
          return known === undefined ? undefined : known ? { found: true } : null;
        },
        expand: (step) => namespaceSteps(step, ctx, object),
        learn: (step, like) => {
          answers.set(namespaceIdentity(step, ctx), like === true);
        },
      }) === true
    );
  };

  /**
   * Where a namespace question's step leads: a namespace (`found`), or further steps. For a
   * namespace object (`object`, review round 8), a member of a namespace leads on only where its
   * name may name one.
   */
  const namespaceSteps = (step: NamespaceStep, ctx: WalkContext, object = false): { found: true } | NamespaceStep[] => {
    const yes = { found: true as const };
    const values = (nodes: ReadonlyArray<AnyNode | null | undefined>): NamespaceStep[] =>
      nodes.flatMap((node) => (node ? [{ kind: "value" as const, node }] : []));
    switch (step.kind) {
      case "variable":
        return step.binding.definitions.flatMap((d) => [...values([d.value]), ...destructuredSteps(d, ctx)]);
      case "function": {
        // A function of the script that returns a namespace, or `this` (a function's own, called
        // plainly; an arrow's, where it is the global object).
        const fn = step.fn;
        const arrow = fn.type === "ArrowFunctionExpression";
        const body = (fn as AnyNode & { body: AnyNode }).body;
        if (arrow && body.type !== "BlockStatement") return values([body]);
        const next: NamespaceStep[] = [];
        const stack: AnyNode[] = [body];
        while (stack.length > 0) {
          const node = stack.pop()!;
          if (node.type === "ReturnStatement" && node.argument) {
            const argument = unwrap(node.argument);
            if (argument.type !== "ThisExpression") next.push({ kind: "value", node: argument });
            else if (!arrow || thisIsGlobalObject(argument, ctx)) return yes;
          }
          for (const child of childrenOf(node)) if (!isFunction(child.node)) stack.push(child.node);
        }
        return next;
      }
      case "elements":
        // The elements of the array literals written to a variable (FIX-110): `var a = [SNC]; a[0]`.
        return values(
          step.binding.definitions.flatMap((d) => {
            const value = d.value ? unwrap(d.value) : undefined;
            return value?.type === "ArrayExpression" ? value.elements.map((e) => (e?.type === "SpreadElement" ? e.argument : e)) : [];
          }),
        );
      case "held":
        // The values the object literals written to a variable hold at the key.
        return values(
          objectLiteralsOf(step.binding).flatMap((literal) =>
            (literal as AnyNode & { properties: AnyNode[] }).properties.flatMap((p) =>
              p.type === "Property" && propertyKey(p, ctx) === step.key ? [p.value] : [],
            ),
          ),
        );
      case "path": {
        // A member of a namespace may be one; below an object literal, the member at the next key
        // (a spread's members too).
        if (step.level === step.keys.length) return values([step.node]);
        const key = step.keys[step.level];
        const below = objectLiterals(step.node, ctx).flatMap((literal) =>
          (literal as AnyNode & { properties: AnyNode[] }).properties.flatMap((p) =>
            p.type === "Property" && key !== undefined && propertyKey(p, ctx) === key ? [p.value] : p.type === "SpreadElement" ? [p.argument] : [],
          ),
        );
        const member = !object || step.keys.slice(step.level).every(mayNameNamespaceObject) ? values([step.node]) : [];
        return [...member, ...below.map((node): NamespaceStep => ({ kind: "path", node, keys: step.keys, level: step.level + 1 }))];
      }
      case "value":
        break;
    }
    const node = unwrap(step.node);
    switch (node.type) {
      case "Identifier": {
        const global = globalName(node, ctx.scopes);
        if (global !== undefined) return isNamespaceName(global) ? yes : [];
        const binding = ctx.scopes.resolve(node);
        return binding ? [{ kind: "variable", binding }] : [];
      }
      case "ThisExpression":
        return thisIsGlobalObject(node, ctx) ? yes : [];
      case "ObjectExpression":
        return values(node.properties.map((p) => (p.type === "SpreadElement" ? p.argument : undefined)));
      case "MemberExpression": {
        const global = globalName(node, ctx.scopes);
        if (global !== undefined) return (object ? isNamespaceObjectName(global) : isNamespaceName(global)) ? yes : [];
        const key = memberName(node, ctx);
        const owner = unwrap(node.object);
        // An element of an array literal, or of the ones a variable is written with (FIX-110).
        const element = key === undefined || /^\d+$/.test(key);
        const binding = owner.type === "Identifier" ? ctx.scopes.resolve(owner) : undefined;
        const elements: NamespaceStep[] = !element
          ? []
          : owner.type === "ArrayExpression"
            ? values(owner.elements.map((e) => (e?.type === "SpreadElement" ? e.argument : e)))
            : binding
              ? [{ kind: "elements", binding }]
              : [];
        if (key === undefined) return [...values([owner]), ...elements];
        // A member of a namespace may be one; for a namespace object, only by a name that may name one.
        const member = !object || mayNameNamespaceObject(key) ? values([owner]) : [];
        // An object literal's member that holds one: a variable's once for all its reads.
        if (binding) return [...member, ...elements, { kind: "held", binding, key }];
        const held = objectLiterals(owner, ctx).flatMap((literal) =>
          (literal as AnyNode & { properties: AnyNode[] }).properties.flatMap((p) => (p.type === "Property" && propertyKey(p, ctx) === key ? [p.value] : [])),
        );
        return [...member, ...elements, ...values(held)];
      }
      case "ConditionalExpression":
        return values([node.consequent, node.alternate]);
      case "LogicalExpression":
        return values([node.left, node.right]);
      case "AssignmentExpression":
        return node.operator === "=" ? values([node.right]) : [];
      case "SequenceExpression":
        return values([node.expressions[node.expressions.length - 1]]);
      case "CallExpression":
        return ownFunctions(node.callee, ctx).map((fn) => ({ kind: "function" as const, fn }));
      default:
        return [];
    }
  };

  /**
   * Where a name a pattern binds may get a namespace (review round 3): bound at any depth below a
   * value that may be one (`var { Tools: T } = SNC`, `var { ...rest } = SNC`), or given one by a
   * default (`{ T = SNC }`), a parameter's too.
   */
  const destructuredSteps = (d: Definition, ctx: WalkContext): NamespaceStep[] => {
    if (d.kind !== "pattern" && d.kind !== "param") return [];
    const node = d.node as AnyNode & { id?: AnyNode; init?: AnyNode | null; left?: AnyNode; right?: AnyNode; params?: AnyNode[] };
    const roots =
      d.kind === "param" ? (node.params ?? []) : node.type === "VariableDeclarator" ? [node.id!] : node.type === "AssignmentExpression" ? [node.left!] : [];
    const source = d.kind !== "pattern" ? undefined : node.type === "VariableDeclarator" ? node.init : node.right;
    const steps: NamespaceStep[] = [];
    for (const root of roots) {
      const path = patternPathTo(root, d.target, ctx);
      if (!path) continue;
      for (const value of path.defaults) steps.push({ kind: "value", node: value });
      if (source) steps.push({ kind: "path", node: source, keys: path.keys, level: 0 });
    }
    return steps;
  };

  /**
   * The keys from a pattern down to a name it binds (none for an array's element), and the defaults
   * on the way; a rest element stands at its object's level. Found without recursion, however deep
   * the pattern (review round 7).
   */
  const patternPathTo = (pattern: AnyNode, target: AnyNode, ctx: WalkContext): { keys: Array<string | undefined>; defaults: AnyNode[] } | undefined => {
    /** A node of the pattern, the step it was reached from, and the key or the default on the way to it. */
    interface Step {
      node: AnyNode;
      up: number;
      keyed: boolean;
      key?: string | undefined;
      fallback?: AnyNode;
    }
    const steps: Step[] = [{ node: pattern, up: -1, keyed: false }];
    const stack = [0];
    while (stack.length > 0) {
      const at = stack.pop()!;
      const node = steps[at]!.node;
      if (node === target) {
        const keys: Array<string | undefined> = [];
        const defaults: AnyNode[] = [];
        for (let i = at; i >= 0; i = steps[i]!.up) {
          const step = steps[i]!;
          if (step.keyed) keys.push(step.key);
          if (step.fallback) defaults.push(step.fallback);
        }
        return { keys: keys.reverse(), defaults: defaults.reverse() };
      }
      const next: Step[] = [];
      switch (node.type) {
        case "ObjectPattern":
          for (const p of node.properties)
            next.push(p.type === "RestElement" ? { node: p.argument, up: at, keyed: false } : { node: p.value, up: at, keyed: true, key: propertyKey(p, ctx) });
          break;
        case "ArrayPattern":
          for (const element of node.elements) if (element) next.push({ node: element, up: at, keyed: true, key: undefined });
          break;
        case "AssignmentPattern":
          next.push({ node: node.left, up: at, keyed: false, fallback: node.right });
          break;
        case "RestElement":
          next.push({ node: node.argument, up: at, keyed: false });
          break;
      }
      for (let i = next.length - 1; i >= 0; i--) {
        steps.push(next[i]!);
        stack.push(steps.length - 1);
      }
    }
    return undefined;
  };

  /**
   * What the script may do to the functions and roots a class-word member may go to as data
   * (FIX-110), read once. A data function may be another where the script writes a member named
   * like a global it hangs on (`this.gs = f`), writes any member of `gs` or `JSON` (`gs.info = f`),
   * or one by a name the analyzer cannot read of them or of what may be the global object
   * (`this[k] = f`), hands `gs` or `JSON` on (an alias, an argument), runs a reflective writer
   * (`Object.defineProperty`, `Object.assign`, `__defineGetter__`) or uses `with`: then no member
   * goes to one as data, and `JSON.parse` gives no data the analyzer trusts. What may be the global
   * object is `this`, `global` or what the namespace question says may be one (a local that holds
   * `this`). `A4S.params` holds the run's parameters where the script cannot change what it gives
   * (params-trust.ts, shared with FIX-159's table the parameters name). The script of a
   * `javascript:` value that writes one of these, or a record class, does so for the whole script
   * (FIX-156): it runs when its query runs, before the rest of the script, and the scripts of the
   * other values trust no more. Nor are the parameters trusted then, by the never list or by
   * FIX-159's table the parameters name: their own members are out of that script's reach, but a
   * name the run does not pass is read through a prototype it may write (the stricter reading).
   */
  let dataTrust: DataTrust | undefined;
  let ownTrust: DataTrust | undefined;
  /** A context of the walk, for what the script's `javascript:` values' scripts trust (FIX-113): what `trustOf` asks, it asks of the nodes themselves. */
  let walked: WalkContext | undefined;
  const trustOf = (ctx: WalkContext): DataTrust => {
    if (dataTrust) return dataTrust;
    const own = ownTrustOf(ctx);
    const outer = options.trust?.();
    // The script of a `javascript:` value: what the script around it may have replaced runs first (FIX-113).
    const globalsAt = outer && !outer.globals ? outer.globalsAt : own.globalsAt;
    return (dataTrust = outer
      ? {
          calls: own.calls && outer.calls,
          json: own.json && outer.json,
          params: false,
          records: own.records && outer.records,
          globals: own.globals && outer.globals,
          ...(globalsAt ? { globalsAt } : {}),
        }
      : own);
  };
  const ownTrustOf = (ctx: WalkContext): DataTrust => {
    if (ownTrust) return ownTrust;
    if (options.distrust) return (ownTrust = NO_DATA_TRUST);
    let replaced = false;
    let recordClassWritten = false;
    /** The global object or a platform global may have changed (FIX-265): {@link DataTrust.globals}. */
    let globalsChanged = false;
    /** FIX-265: the first node, in the script's order, after which the global object may have changed, which a held write names. */
    let firstChange: AnyNode | undefined;
    /** Notes `node` as such a change, keeping the first; true, for the flag it sets. */
    const noted = (node: AnyNode): true => {
      if (firstChange === undefined || node.start < firstChange.start) firstChange = node;
      return true;
    };
    /**
     * A name the script does not declare, or with `--raw` one at its top: a member of the global object.
     * A `javascript:` value's script runs at the top (`raw`), so every name it gives a value there, and
     * every one it does not declare, may be another such script's: that holds the other's write
     * (query-body.ts), not its own, which its own walk judges by name (FIX-154).
     */
    const onGlobalObject = (id: Extract<AnyNode, { type: "Identifier" }>): boolean => {
      const binding = ctx.scopes.resolve(id);
      return !binding || binding.kind === "implicit" || (options.raw === true && binding.scope === ctx.scopes.program);
    };
    /** The names a declaration's pattern binds. */
    const boundIds = (pattern: AnyNode): Array<Extract<AnyNode, { type: "Identifier" }>> => {
      const ids: Array<Extract<AnyNode, { type: "Identifier" }>> = [];
      const stack: AnyNode[] = [pattern];
      while (stack.length > 0) {
        const at = stack.pop()!;
        if (at.type === "Identifier") ids.push(at);
        else if (at.type === "ObjectPattern") {
          for (const p of at.properties) stack.push(p.type === "Property" ? p.value : p.argument);
        } else if (at.type === "ArrayPattern") {
          for (const e of at.elements) if (e) stack.push(e);
        } else if (at.type === "AssignmentPattern") stack.push(at.left);
        else if (at.type === "RestElement") stack.push(at.argument);
      }
      return ids;
    };
    /** A `javascript:` value's script writes one of them, or a record class: the parameters are not trusted then either. */
    let valueWrites = false;
    const global = (node: AnyNode): string | undefined => {
      const at = unwrap(node);
      const name = globalName(at, ctx.scopes) ?? aliasedGlobalName(at, ctx.scopes);
      return name === undefined ? undefined : stripGlobal(name);
    };
    /** The texts of the script that hold `javascript:`: a string, a template's parts, joined strings, a pattern (FIX-156). */
    const scriptTexts = new Set<string>();
    const keywordText = (text: unknown): void => {
      if (typeof text === "string" && hasKeyword(text)) scriptTexts.add(text);
    };
    const target = (node: AnyNode | null | undefined): void => {
      if (!node) return;
      const at = unwrap(node);
      // A record class's name written, on the global object or as a global (review round 2).
      if (at.type === "Identifier" && RECORD_CLASS_NAMES.has(at.name)) recordClassWritten = noted(at);
      // FIX-265: a name the script does not declare is the global object's.
      if (at.type === "Identifier" && onGlobalObject(at)) globalsChanged = noted(at);
      if (at.type !== "MemberExpression") return;
      const name = memberName(at, ctx);
      if (name !== undefined && RECORD_CLASS_NAMES.has(name)) recordClassWritten = noted(at);
      const owner = global(at.object);
      const object = unwrap(at.object);
      // FIX-265: a member, by any name, of what may be the global object or of a global (`gs.info = f`).
      if (object.type === "ThisExpression" || owner !== undefined) globalsChanged = noted(at);
      if (name !== undefined && DATA_ROOT_NAMES.has(name)) replaced = noted(at);
      if (owner !== undefined && DATA_OWNERS.has(owner)) replaced = noted(at);
      // A name the analyzer cannot read, on what may be the global object: any value it cannot type (review round 2).
      if (
        name === undefined &&
        (object.type === "ThisExpression" ||
          owner === "global" ||
          owner === "globalThis" ||
          namespaceLike(object, ctx) ||
          ctx.values.valueOf(object).some(isUntyped))
      )
        replaced = noted(at);
    };
    const stack: Array<{ node: AnyNode; parent: AnyNode | undefined; key: string }> = [{ node: ctx.program, parent: undefined, key: "" }];
    while (stack.length > 0) {
      const { node, parent, key } = stack.pop()!;
      switch (node.type) {
        case "AssignmentExpression":
          target(node.left);
          break;
        case "UpdateExpression":
          target(node.argument);
          break;
        case "UnaryExpression":
          if (node.operator === "delete") target(node.argument);
          break;
        case "ForInStatement":
        case "ForOfStatement":
          target(node.left);
          break;
        case "Property":
          if (parent?.type === "ObjectPattern") target(node.value);
          break;
        case "ArrayPattern":
          for (const element of node.elements) target(element);
          break;
        case "AssignmentPattern":
          target(node.left);
          break;
        case "RestElement":
          target(node.argument);
          break;
        case "WithStatement":
          replaced = noted(node);
          break;
        // FIX-265: with `--raw`, and in a value's script, a top-level name given a value is the global object's.
        case "VariableDeclarator":
          if (options.raw === true && node.init && boundIds(node.id).some(onGlobalObject)) globalsChanged = noted(node);
          break;
        case "FunctionDeclaration":
        case "ClassDeclaration":
          if (options.raw === true && node.id && onGlobalObject(node.id)) globalsChanged = noted(node);
          break;
        // FIX-265: `this` handed on may be the global object, which code the analyzer does not follow may then write.
        case "ThisExpression":
          if (handsOn(parent, key)) globalsChanged = noted(node);
          break;
        case "Literal":
          // FIX-265: a member named by a string that runs code from a string (`gs['include'](n)`).
          if (typeof node.value === "string" && parent?.type === "MemberExpression" && key === "property" && runsCode(node.value)) globalsChanged = noted(node);
          keywordText(typeof node.value === "string" ? node.value : "regex" in node && node.regex ? node.regex.pattern : undefined);
          break;
        case "CallExpression": {
          const callee = unwrap(node.callee);
          const name = globalName(callee, ctx.scopes);
          if (name !== undefined && REFLECTIVE_WRITERS.has(stripGlobal(name))) replaced = noted(node);
          const method = callee.type === "MemberExpression" ? memberName(callee, ctx) : undefined;
          if (method === "__defineGetter__" || method === "__defineSetter__") replaced = noted(node);
          break;
        }
        case "Identifier":
          if (parent && isVariableName(parent, key) && !ctx.scopes.resolve(node)) {
            const read = parent.type === "MemberExpression" && parent.object === node && memberName(parent, ctx) !== undefined;
            // `gs` and `JSON` handed on may get a member written where the analyzer does not see it.
            if (DATA_OWNERS.has(node.name) && !read) replaced = noted(node);
          }
          // FIX-265: the global object or a platform global (or an alias of one) handed on may get a member
          // written where the analyzer does not see it, and a name that runs code from a string, as a
          // variable, a member or a key, may write anything.
          if (parent && isVariableName(parent, key) && handsOn(parent, key)) {
            const named = ctx.scopes.resolve(node) ? aliasedGlobalName(node, ctx.scopes) : node.name;
            if (named !== undefined && isPlatformGlobal(stripGlobal(named).split(".")[0]!)) globalsChanged = noted(node);
          }
          if (runsCode(node.name)) globalsChanged = noted(node);
          break;
        case "TemplateLiteral":
          for (const quasi of node.quasis) {
            keywordText(quasi.value.raw);
            keywordText(quasi.value.cooked);
          }
          break;
      }
      // Joined strings, read once at the outermost `+`: their parts may spell the keyword between them.
      const joined = node.type === "BinaryExpression" && node.operator === "+" && !(parent?.type === "BinaryExpression" && parent.operator === "+");
      if (options.valueScripts && (joined || node.type === "TemplateLiteral" || node.type === "TaggedTemplateExpression")) {
        for (const value of ctx.values.valueOf(node)) if (value.kind === "Str") keywordText(value.value);
      }
      for (const child of childrenOf(node)) stack.push({ node: child.node, parent: node, key: child.key });
    }
    // FIX-265's globals: what the script's own code may change. A value's script's own changes are
    // read by query-body.ts (`changing`), as on main; what such scripts replace drops the rest below.
    const globals = !replaced && !recordClassWritten && !globalsChanged;
    // FIX-156: what the scripts of the script's own `javascript:` values write.
    if (options.valueScripts && scriptTexts.size > 0) {
      const bodies = new Set<string>();
      let unread = false;
      for (const text of scriptTexts) {
        const found = queryBodies(text, "either");
        if (found === undefined) unread = true;
        else for (const { body } of found) bodies.add(body);
      }
      const writes = unread ? { replaced: true, recordClassWritten: true } : options.valueScripts([...bodies]);
      replaced ||= writes.replaced;
      recordClassWritten ||= writes.recordClassWritten;
      valueWrites = writes.replaced || writes.recordClassWritten;
    }
    const first = firstChange === undefined ? undefined : positionOf(firstChange);
    return (ownTrust = {
      calls: !replaced,
      json: !replaced,
      params: paramsTrust(ctx).params && !valueWrites,
      records: !replaced && !recordClassWritten,
      globals,
      ...(first ? { globalsAt: { ...first, snippet: ctx.source?.snippet(first.line, first.column) ?? "" } } : {}),
    });
  };

  /**
   * The name of a call that turns a class-word member handed to it into text or a primitive: one of
   * {@link DATA_FUNCTIONS}, unless the script may replace it (FIX-110).
   */
  const dataCall = (call: CallExpression, ctx: WalkContext): string | undefined => {
    const name = globalName(unwrap(call.callee), ctx.scopes);
    const bare = name === undefined ? undefined : stripGlobal(name);
    return bare !== undefined && DATA_FUNCTIONS.has(bare) && trustOf(ctx).calls ? bare : undefined;
  };

  /** `JSON.stringify`'s second argument that calls nothing and is handed nothing: none, `null`, or a list of literal names (FIX-110). */
  const namesOnly = (replacer: AnyNode | undefined): boolean => {
    if (!replacer) return true;
    const node = unwrap(replacer);
    if (node.type === "Literal") return node.value === null;
    return node.type === "ArrayExpression" && node.elements.every((element) => element?.type === "Literal");
  };

  /**
   * True unless a write of `local` at the climb's ancestor `i` stands inside `with`, where the name
   * may be the object's member: there only `let` or `const` declared inside the body binds it (FIX-110).
   */
  const boundInsideWith = (local: Binding, ancestors: readonly AnyNode[], i: number): boolean => {
    if (withObjects.length === 0) return true;
    for (let j = i - 1; j >= 0; j--) {
      const statement = ancestors[j]!;
      if (statement.type !== "WithStatement" || ancestors[j + 1] !== statement.body) continue;
      const body = statement.body;
      return (local.kind === "let" || local.kind === "const") && local.declarations.every((id) => id.start >= body.start && id.end <= body.end);
    }
    return true;
  };

  /**
   * True when the value of a Glide record, element or query (`gr.u_commit.getDisplayValue()`): its
   * Glide methods read it (FIX-110). Not a tag's value, whose type the never list does not rely on
   * (FIX-108).
   */
  const glideTyped = (expr: AnyNode, ctx: WalkContext): boolean => {
    const values = ctx.values.valueOf(expr);
    return values.length > 0 && values.every((v) => (v.kind === "GR" || v.kind === "GQ" || v.kind === "Element") && !mayBeOther(v));
  };

  /**
   * How the value of the node at the walk's position, a class-word member or a local that may hold
   * one, is used (FIX-110): see {@link ClassWordUse}. The walk climbs from it through what passes a
   * value on (`?:`, `||`, `&&`, `??`, a comma, an assignment to a local, a member read below it,
   * an ECMAScript method's value) to the first place that decides. An array or object literal that
   * holds it is data only where the literal goes to a string, a log call or the script's own
   * result (the wrapper writes it as JSON); anywhere else its members may be read under any name.
   */
  const useOf = (node: AnyNode, ctx: WalkContext): ClassWordUse => {
    const known = useMemo.get(node);
    if (known !== undefined) return known;
    const passed: AnyNode[] = [node];
    const use = climbUse(node, ctx, passed);
    for (const at of passed) useMemo.set(at, use);
    return use;
  };
  /**
   * The use a climb found from each node it passed with nothing held or given on the way: what the
   * climb from that node finds too, so that each wrapper is climbed once however many values it
   * passes on (a long `||` chain).
   */
  const useMemo = new WeakMap<AnyNode, ClassWordUse>();
  /**
   * The climb of {@link useOf}, which adds the nodes it passes with nothing held or given to
   * `passed`. Each step goes up one ancestor or more, so the walk's own depth bounds it.
   */
  const climbUse = (node: AnyNode, ctx: WalkContext, passed: AnyNode[]): ClassWordUse => {
    const ancestors = ctx.ancestors;
    let child: AnyNode = node;
    let held = false;
    /** Inside what an ECMAScript method of the member gives: whether its value is a primitive. */
    let given: "primitive" | "value" | undefined;
    /** A static member read below the member: a call through it, an ECMAScript method's too, goes through the member. */
    let below = false;
    const settle = (use: ClassWordUse): ClassWordUse => {
      if (given === undefined) return use;
      // A call on what the method gives goes through the member.
      if (use === "call" || use === "construct" || use === "through") return "through";
      return given === "primitive" ? "data" : use;
    };
    for (let i = ancestors.length - 1; i >= 0; i--) {
      if (child !== node && !held && given === undefined && !below) {
        const known = useMemo.get(child);
        if (known !== undefined) return known;
        passed.push(child);
      }
      const parent = ancestors[i]!;
      switch (parent.type) {
        case "ParenthesizedExpression":
        case "ChainExpression":
          break;
        case "LogicalExpression":
          // A test: only a falsy value goes on.
          if (parent.operator === "&&" && parent.left === child) return settle("data");
          break;
        case "ConditionalExpression":
          if (parent.test === child) return settle("data");
          break;
        case "SequenceExpression":
          if (parent.expressions[parent.expressions.length - 1] !== child) return settle("data");
          break;
        case "AssignmentExpression": {
          if (parent.left === child) return "data";
          if (parent.operator !== "=") return settle(LOGICAL_ASSIGNMENTS.has(parent.operator) ? "plain" : "data");
          const left = parent.left;
          const local = left.type === "Identifier" ? ctx.scopes.resolve(left) : undefined;
          // A local holds it, and its own uses decide; the assignment's value goes on too. A
          // parameter is no such local: `arguments` may hand it on. Inside `with`, the name may be
          // the object's member, unless `let` or `const` binds it inside the body.
          if (held || !local || local.kind === "implicit" || local.kind === "param" || !boundInsideWith(local, ancestors, i)) return settle("plain");
          break;
        }
        case "VariableDeclarator": {
          if (parent.init !== child) return "data";
          // Inside `with`, `var` writes the object's member of that name, if it has one.
          const declaration = ancestors[i - 1];
          const scoped = declaration?.type === "VariableDeclaration" && declaration.kind !== "var";
          return settle(!held && parent.id.type === "Identifier" && (scoped || withObjects.length === 0) ? "alias" : "plain");
        }
        case "UnaryExpression":
        case "UpdateExpression":
          return settle("data");
        case "BinaryExpression":
          return settle(parent.operator === "instanceof" && parent.right === child ? "construct" : "data");
        case "TemplateLiteral":
          return settle(ancestors[i - 1]?.type === "TaggedTemplateExpression" ? "plain" : "data");
        case "TaggedTemplateExpression":
          return settle(parent.tag === child && !held ? "call" : "plain");
        case "CallExpression": {
          if (parent.callee === child) return settle(held ? "plain" : "call");
          if (parent.arguments[0] === child) {
            const callee = globalName(unwrap(parent.callee), ctx.scopes);
            if (callee !== undefined && CLASS_ARGUMENT_CALLEES.has(stripGlobal(callee))) return settle("construct");
          }
          const data = dataCall(parent, ctx);
          if (data === "JSON.stringify") {
            // It calls its replacer, and hands the value to one: data only beside none, `null` or a list of names.
            if (parent.arguments[0] !== child) return settle("through");
            return settle(namesOnly(parent.arguments[1]) ? "data" : "plain");
          }
          return settle(data !== undefined ? "data" : "plain");
        }
        case "NewExpression":
          return settle(parent.callee === child ? "construct" : "plain");
        case "MemberExpression": {
          if (parent.object !== child) return settle("data");
          const name = memberName(parent, ctx);
          if (name === "length") return settle("data");
          if (held) return settle("plain");
          if (name === "prototype") return settle("construct");
          const outer = ancestors[i - 1];
          if (outer?.type === "NewExpression" && outer.callee === parent) return settle("construct");
          if (outer?.type === "TaggedTemplateExpression" && outer.tag === parent) return settle("through");
          if (outer?.type === "CallExpression" && outer.callee === parent) {
            // Only an ECMAScript method called directly on the member reads it as data: any other
            // method, a Glide method too (the type is no proof), and any method of a static member
            // below it is a call through it.
            const method = !below && name !== undefined && (DATA_METHODS.has(name) || name === "valueOf");
            if (!method) return settle((name === "call" || name === "apply") && !below ? "call" : "through");
            // What the method gives goes on; a primitive is data wherever it goes.
            if (given === undefined || given === "primitive") given = name !== undefined && PRIMITIVE_METHODS.has(name) ? "primitive" : "value";
            child = outer;
            i--;
            continue;
          }
          // A static member's value goes on.
          below = true;
          break;
        }
        case "Property":
          if (parent.value !== child) return settle("data");
          held = true;
          child = ancestors[--i]!;
          continue;
        case "ArrayExpression":
          held = true;
          break;
        case "ReturnStatement":
          // The script's own result: the wrapper writes it as JSON.
          return settle(ctx.fn.node.type === "Program" ? "data" : "plain");
        case "ExpressionStatement":
        case "IfStatement":
        case "WhileStatement":
        case "DoWhileStatement":
        case "ForStatement":
        case "SwitchStatement":
        case "SwitchCase":
          return settle("data");
        case "ForInStatement":
          return settle(parent.right === child ? "data" : "plain");
        default:
          return settle("plain");
      }
      child = parent;
    }
    return settle("plain");
  };

  /** Every identifier that declares or writes a variable: no use of it (FIX-110). */
  let writeTargets: WeakSet<AnyNode> | undefined;
  const isWriteTarget = (node: AnyNode, ctx: WalkContext): boolean => {
    if (!writeTargets) {
      writeTargets = new WeakSet();
      for (const binding of ctx.scopes.bindings) {
        for (const id of binding.declarations) writeTargets.add(id);
        for (const d of binding.definitions) writeTargets.add(d.target);
      }
    }
    return writeTargets.has(node);
  };

  /**
   * True when a value is data the script reads and keeps to itself (FIX-110), so that a member of it
   * holds no class: a literal, a string or number an operator makes, `JSON.parse(…)`, the run's
   * parameters (`A4S.params`), a member of such a value, an array or object literal of such values,
   * a branch of `?:`, `||`, `&&`, `??` or a comma, and a local written only with such values whose
   * every use reads a member of it and writes none.
   */
  const pureAnswers = new Map<object, boolean>();
  const referencesStayAnswers = new Map<Binding, boolean>();
  type PureStep = { kind: "value"; node: AnyNode } | { kind: "variable"; binding: Binding };
  const pureIdentity = (step: PureStep): object => (step.kind === "variable" ? step.binding : unwrap(step.node));
  const pureData = (expr: AnyNode | null | undefined, ctx: WalkContext): boolean => {
    if (!expr) return false;
    const impure = searchSteps<PureStep, true>(
      { kind: "value", node: expr },
      {
        identity: pureIdentity,
        known: (step) => {
          const known = pureAnswers.get(pureIdentity(step));
          return known === undefined ? undefined : known ? null : { found: true };
        },
        expand: (step) => impureSteps(step, ctx),
        learn: (step, found) => {
          pureAnswers.set(pureIdentity(step), found !== true);
        },
      },
    );
    return impure !== true;
  };
  /** The uses of a local all read a member of it, and none writes below it. */
  const referencesStay = (binding: Binding, ctx: WalkContext): boolean => {
    let answer = referencesStayAnswers.get(binding);
    if (answer !== undefined) return answer;
    answer = binding.references.every((id) => {
      if (isWriteTarget(id, ctx)) return true;
      let at: AnyNode = id;
      let parent = parentOf(at, ctx);
      if (parent?.type !== "MemberExpression" || parent.object !== at) return false;
      while (parent?.type === "MemberExpression" && parent.object === at) {
        at = parent;
        parent = parentOf(at, ctx);
      }
      if (!parent) return true;
      if (parent.type === "AssignmentExpression" || parent.type === "ForInStatement" || parent.type === "ForOfStatement") return parent.left !== at;
      if (parent.type === "UnaryExpression") return parent.operator !== "delete";
      return !(
        parent.type === "UpdateExpression" ||
        parent.type === "ArrayPattern" ||
        parent.type === "RestElement" ||
        parent.type === "AssignmentPattern" ||
        (parent.type === "Property" && parentOf(parent, ctx)?.type === "ObjectPattern")
      );
    });
    referencesStayAnswers.set(binding, answer);
    return answer;
  };
  const impureSteps = (step: PureStep, ctx: WalkContext): { found: true } | PureStep[] => {
    const impure = { found: true as const };
    const values = (...nodes: Array<AnyNode | null | undefined>): PureStep[] => nodes.flatMap((node) => (node ? [{ kind: "value" as const, node }] : []));
    if (step.kind === "variable") {
      const binding = step.binding;
      if (binding.kind === "implicit" || !referencesStay(binding, ctx)) return impure;
      const next: PureStep[] = [];
      for (const d of binding.definitions) {
        if ((d.kind === "init" || d.kind === "assign") && d.value) next.push({ kind: "value", node: d.value });
        else if (d.kind !== "update" && d.kind !== "compound") return impure;
      }
      return next;
    }
    const node = unwrap(step.node);
    switch (node.type) {
      case "Literal":
      case "TemplateLiteral":
      case "UnaryExpression":
      case "BinaryExpression":
      case "UpdateExpression":
        return [];
      case "Identifier": {
        const binding = ctx.scopes.resolve(node);
        if (binding) return [{ kind: "variable", binding }];
        return node.name === "undefined" || node.name === "NaN" || node.name === "Infinity" ? [] : impure;
      }
      case "MemberExpression": {
        const global = globalName(node, ctx.scopes);
        if (global !== undefined) return (global === "A4S.params" || global.startsWith("A4S.params.")) && trustOf(ctx).params ? [] : impure;
        return values(node.object);
      }
      case "CallExpression": {
        const callee = globalName(unwrap(node.callee), ctx.scopes);
        return callee === "JSON.parse" && trustOf(ctx).json ? [] : impure;
      }
      case "ConditionalExpression":
        return values(node.consequent, node.alternate);
      case "LogicalExpression":
        return values(node.left, node.right);
      case "SequenceExpression":
        return values(node.expressions[node.expressions.length - 1]);
      case "AssignmentExpression":
        return node.operator === "=" ? values(node.right) : [];
      case "ObjectExpression": {
        const next: PureStep[] = [];
        for (const property of node.properties) {
          if (property.type === "SpreadElement") next.push({ kind: "value", node: property.argument });
          else if (property.kind !== "init" || property.method) return impure;
          else next.push({ kind: "value", node: property.value });
        }
        return next;
      }
      case "ArrayExpression":
        return values(...node.elements.map((element) => (element?.type === "SpreadElement" ? element.argument : element)));
      default:
        return impure;
    }
  };

  /**
   * True when `this` stands in a method of an object literal (a class's prototype too) whose methods
   * assign `this.<key>`, or that holds `key` itself (FIX-110): a member the script's own class gives
   * itself, not a platform class (the negative corpus's `this.UpgradeMode`). B-234 keeps such a
   * method from running with another `this`.
   */
  const ownKeys = new WeakMap<AnyNode, Set<string>>();
  const ownMember = (thisNode: AnyNode, key: string, ctx: WalkContext): boolean => {
    let fn: AnyNode | undefined;
    for (let at = parentOf(thisNode, ctx); at; at = parentOf(at, ctx)) {
      if (isFunction(at) && at.type !== "ArrowFunctionExpression") {
        fn = at;
        break;
      }
    }
    const property = fn ? parentOf(fn, ctx) : undefined;
    const literal = property?.type === "Property" && property.value === fn ? parentOf(property, ctx) : undefined;
    if (literal?.type !== "ObjectExpression") return false;
    let keys = ownKeys.get(literal);
    if (!keys) {
      keys = new Set();
      for (const p of literal.properties) {
        if (p.type !== "Property") continue;
        const name = propertyKey(p, ctx);
        if (name !== undefined) keys.add(name);
        if (!isFunction(p.value) || p.value.type === "ArrowFunctionExpression") continue;
        // `this.<key> = …` in the method, outside the functions that have a `this` of their own.
        const stack: AnyNode[] = [(p.value as AnyNode & { body: AnyNode }).body];
        while (stack.length > 0) {
          const node = stack.pop()!;
          if (node.type === "AssignmentExpression" && node.left.type === "MemberExpression" && unwrap(node.left.object).type === "ThisExpression") {
            const assigned = memberName(node.left, ctx);
            if (assigned !== undefined) keys.add(assigned);
          }
          for (const child of childrenOf(node)) if (!isFunction(child.node) || child.node.type === "ArrowFunctionExpression") stack.push(child.node);
        }
      }
      ownKeys.set(literal, keys);
    }
    return keys.has(key);
  };

  /**
   * True when a member of `receiver` under `key` holds no class (FIX-110): the receiver is a record,
   * element or query the analyzer types, the user or the session, data the script keeps to itself
   * ({@link pureData}), or `this` in a method of the script's own class that gives itself `key`.
   * Such a member counts only where it is used as a class.
   */
  const receiverExempt = (receiver: AnyNode | undefined, key: string, ctx: WalkContext): boolean => {
    if (!receiver) return false;
    const node = unwrap(receiver);
    if (node.type === "ThisExpression") return !thisIsGlobalObject(node, ctx) && ownMember(node, key, ctx);
    return holdsNoClass(node, ctx);
  };

  /**
   * True when no member of a value, at any depth, holds a class: a typed record, element or query,
   * the user, the session, or {@link pureData} (FIX-110). Not a tag's value, whose type the never
   * list does not rely on (FIX-108).
   */
  const holdsNoClass = (receiver: AnyNode, ctx: WalkContext): boolean => {
    const values = ctx.values.valueOf(receiver);
    const typed = (v: AbstractValue): boolean =>
      (v.kind === "GR" || v.kind === "GQ" || v.kind === "Element" || v.kind === "User" || v.kind === "Session") && !mayBeOther(v);
    // Not where the script may have replaced a record class (review round 2): the type is no proof.
    if (values.length > 0 && values.every(typed) && trustOf(ctx).records) return true;
    return pureData(receiver, ctx);
  };

  /**
   * The value a pattern destructures, from the pattern at the walk's position up through the
   * patterns around it, and whether the pattern is nested in another (FIX-110); no value for a
   * parameter's, a catch clause's or a loop's pattern.
   */
  const patternTop = (pattern: AnyNode, ctx: WalkContext): { source: AnyNode | undefined; nested: boolean } => {
    let child: AnyNode = pattern;
    let nested = false;
    for (let i = ctx.ancestors.length - 1; i >= 0; i--) {
      const parent = ctx.ancestors[i]!;
      if (parent.type === "VariableDeclarator" && parent.id === child) return { source: parent.init ?? undefined, nested };
      if (parent.type === "AssignmentExpression" && parent.left === child) return { source: parent.right, nested };
      if (parent.type === "Property" || parent.type === "ArrayPattern") nested = true;
      else if (parent.type !== "ObjectPattern" && parent.type !== "AssignmentPattern" && parent.type !== "RestElement") return { source: undefined, nested };
      child = parent;
    }
    return { source: undefined, nested };
  };

  /** The property key a pattern binds `target` under (`{ X: C }`, also nested or with a default), if it does; found without recursion (review round 7). */
  const keyIn = (pattern: AnyNode | null | undefined, target: AnyNode, ctx: WalkContext): string | undefined => {
    const stack: AnyNode[] = pattern ? [pattern] : [];
    while (stack.length > 0) {
      const node = stack.pop()!;
      const next: AnyNode[] = [];
      switch (node.type) {
        case "ObjectPattern":
          for (const property of node.properties) {
            if (property.type !== "Property") continue;
            const value = property.value.type === "AssignmentPattern" ? property.value.left : property.value;
            if (value === target) return propertyKey(property, ctx);
            next.push(value);
          }
          break;
        case "ArrayPattern":
          for (const element of node.elements) if (element) next.push(element);
          break;
        case "AssignmentPattern":
          next.push(node.left);
          break;
        case "VariableDeclaration":
          for (const declarator of node.declarations) next.push(declarator.id);
          break;
      }
      for (let i = next.length - 1; i >= 0; i--) stack.push(next[i]!);
    }
    return undefined;
  };

  /** The keys a destructuring definition binds its variable under: a declaration's, an assignment's, a parameter's, a catch clause's or a loop's pattern. */
  const patternKeyOf = (definition: Definition, ctx: WalkContext): string | undefined => {
    const node = definition.node;
    const roots: Array<AnyNode | null | undefined> =
      node.type === "VariableDeclarator"
        ? [node.id]
        : node.type === "AssignmentExpression"
          ? [node.left]
          : isFunction(node)
            ? [...node.params]
            : node.type === "CatchClause"
              ? [node.param]
              : node.type === "ForInStatement" || node.type === "ForOfStatement"
                ? [node.left]
                : [];
    for (const root of roots) {
      const key = keyIn(root, definition.target, ctx);
      if (key !== undefined) return key;
    }
    return undefined;
  };

  /** The value a declaration's or an assignment's pattern destructures; none for a parameter's, a catch clause's or a loop's (FIX-110). */
  const patternSourceOf = (definition: Definition): AnyNode | undefined => {
    const node = definition.node;
    if (node.type === "VariableDeclarator") return node.init ?? undefined;
    return node.type === "AssignmentExpression" ? node.right : undefined;
  };

  /**
   * What a use of a local needs of the class-word members it may hold (FIX-110): any member where it
   * is built (`any`), a capitalised one where it is called (`upper`), a capitalised one or one of a
   * value that may hold a class where a call goes through it (`through`), and one of a value that may
   * hold a class anywhere else (`plain`); where a method is called on it, as a `through` one, a
   * member the local holds a static member below (`below`, review round 2), not through what an
   * ECMAScript method of it gives.
   */
  type AliasNeed = "any" | "upper" | "through" | "plain" | "below";
  const aliasNeedOf = (use: ClassWordUse): AliasNeed | undefined =>
    use === "construct" ? "any" : use === "call" ? "upper" : use === "through" ? "through" : use === "plain" ? "plain" : undefined;

  /**
   * A step of the search for a variable's class-word member: a variable, a value, or a member's name
   * and the value it is read from. `below`: the variable's value is a static member below it (for
   * a value or a variable, below all it holds), not what an ECMAScript method of it gives.
   */
  type MemberStep =
    | { kind: "variable"; binding: Binding; below: boolean }
    | { kind: "value"; node: AnyNode; below: boolean }
    | { kind: "key"; key: string; receiver: AnyNode | undefined; below: boolean };

  /** The class-word member each variable may hold, per need, `null` for none (review round 6; FIX-110); for `below`, per variable reached below or not. */
  const classKeyMemos = new Map<AliasNeed, Map<object, string | null>>();
  const belowIdentities = new WeakMap<Binding, object>();
  const variableIdentity = (need: AliasNeed, binding: Binding, below: boolean): object => {
    if (need !== "below" || !below) return binding;
    let identity = belowIdentities.get(binding);
    if (!identity) belowIdentities.set(binding, (identity = {}));
    return identity;
  };

  /** True when a member's name holds a class word and fits what the use needs (FIX-110). */
  const keyFits = (need: AliasNeed, key: string, receiver: AnyNode | undefined, ctx: WalkContext): boolean => {
    if (!neverClassWordMember(key)) return false;
    const upper = /^[A-Z]/.test(key);
    switch (need) {
      case "any":
        return true;
      case "upper":
        return upper;
      case "through":
      case "below":
        return upper || !receiverExempt(receiver, key, ctx);
      case "plain":
        return !receiverExempt(receiver, key, ctx);
    }
  };

  /**
   * The members a value read from a member chain may be (FIX-110): each member of the chain down to
   * its root (a static member's value comes from its class), through what an ECMAScript method of a
   * member gives (`v.X.find(…)`, `v.X.valueOf()`) and a Glide method of a record, and the members a
   * local at its root may hold (review round 2); none past `length`, a number. Each step is below
   * where a static member stands between it and the value (`below`: the value already is).
   */
  const chainKeys = (node: AnyNode, below: boolean, ctx: WalkContext): MemberStep[] => {
    const steps: MemberStep[] = [];
    let at = unwrap(node);
    let members = below;
    let given = false;
    for (;;) {
      if (at.type === "MemberExpression") {
        const key = memberName(at, ctx);
        if (key === "length") break;
        if (key !== undefined) steps.push({ kind: "key", key, receiver: at.object, below: members && !given });
        members = true;
        at = unwrap(at.object);
        continue;
      }
      if (at.type === "Identifier" && at !== unwrap(node)) {
        const binding = ctx.scopes.resolve(at);
        if (binding) steps.push({ kind: "variable", binding, below: members && !given });
        break;
      }
      const callee = at.type === "CallExpression" ? unwrap(at.callee) : undefined;
      if (callee?.type !== "MemberExpression") break;
      const method = memberName(callee, ctx);
      const gives = method !== undefined && (method === "valueOf" || (DATA_METHODS.has(method) && !PRIMITIVE_METHODS.has(method)));
      if (!gives && !glideTyped(callee.object, ctx)) break;
      given = true;
      at = unwrap(callee.object);
    }
    return steps;
  };

  /**
   * The first class-word member a variable may hold that fits a use (review round 3; FIX-110): an
   * alias of a member (`v.X`, a static member of it, what an ECMAScript method of it gives, through
   * `?:`, `||`, an assignment, a sequence or another variable), or a key a pattern binds it under,
   * nested or a parameter's. In the order of its definitions and of each value's branches; every
   * alias is followed once, however long the chain (review round 6).
   */
  const bindingClassKey = (binding: Binding, need: AliasNeed, ctx: WalkContext): string | undefined => {
    let memo = classKeyMemos.get(need);
    if (!memo) classKeyMemos.set(need, (memo = new Map()));
    const answers = memo;
    return searchSteps<MemberStep, string>(
      { kind: "variable", binding, below: false },
      {
        identity: (step) => (step.kind === "variable" ? variableIdentity(need, step.binding, step.below) : undefined),
        known: (step) => {
          if (step.kind !== "variable") return undefined;
          const known = answers.get(variableIdentity(need, step.binding, step.below));
          return known === undefined ? undefined : known === null ? null : { found: known };
        },
        expand: (step): { found: string } | MemberStep[] => {
          // `below`: only a member the value stands below, through no ECMAScript method's value.
          if (step.kind === "key") return (need !== "below" || step.below) && keyFits(need, step.key, step.receiver, ctx) ? { found: step.key } : [];
          if (step.kind === "variable") {
            return step.binding.definitions.flatMap((d): MemberStep[] => {
              if (d.value !== undefined) return [{ kind: "value", node: d.value, below: step.below }];
              const key = patternKeyOf(d, ctx);
              if (key === undefined) return [];
              // A pattern's key is a member of the value it destructures, which stands above it.
              const source = patternSourceOf(d);
              const steps: MemberStep[] = [{ kind: "key", key, receiver: source, below: step.below }];
              if (source) steps.push({ kind: "value", node: source, below: true });
              return steps;
            });
          }
          const node = unwrap(step.node);
          const below = step.below;
          const values = (...nodes: AnyNode[]): MemberStep[] => nodes.map((value) => ({ kind: "value", node: value, below }));
          switch (node.type) {
            case "MemberExpression":
            case "CallExpression":
              return chainKeys(node, below, ctx);
            case "ConditionalExpression":
              return values(node.consequent, node.alternate);
            case "LogicalExpression":
              return values(node.left, node.right);
            case "AssignmentExpression":
              return node.operator === "=" ? values(node.right) : [];
            case "SequenceExpression":
              return values(node.expressions[node.expressions.length - 1]!);
            case "Identifier": {
              const next = ctx.scopes.resolve(node);
              return next ? [{ kind: "variable", binding: next, below }] : [];
            }
            default:
              return [];
          }
        },
        learn: (step, key) => {
          if (step.kind === "variable") answers.set(variableIdentity(need, step.binding, step.below), key ?? null);
        },
      },
    );
  };

  /** True when a method is called on the identifier at the walk's position (`h.forEach(…)`), or a tag is one of its methods. */
  const calledThrough = (node: AnyNode, ctx: WalkContext): boolean => {
    const ancestors = ctx.ancestors;
    let child: AnyNode = node;
    let i = ancestors.length - 1;
    while (i >= 0 && (ancestors[i]!.type === "ParenthesizedExpression" || ancestors[i]!.type === "ChainExpression")) child = ancestors[i--]!;
    const member = ancestors[i];
    if (member?.type !== "MemberExpression" || member.object !== child) return false;
    let callee: AnyNode = member;
    i--;
    while (i >= 0 && (ancestors[i]!.type === "ParenthesizedExpression" || ancestors[i]!.type === "ChainExpression")) callee = ancestors[i--]!;
    const outer = ancestors[i];
    return (outer?.type === "CallExpression" && outer.callee === callee) || (outer?.type === "TaggedTemplateExpression" && outer.tag === callee);
  };

  // B-259's counting, kept as it was: FIX-110's rule adds refusals to it and takes none away.

  /** A global's reference created by `new`, called, a tag's function, or a member read from it: used as a class or a function (B-259). */
  const createdCalledOrRead = (node: AnyNode, ctx: WalkContext): boolean => {
    const parent = ctx.parent;
    return (
      ((parent?.type === "NewExpression" || parent?.type === "CallExpression") && parent.callee === node) ||
      (parent?.type === "MemberExpression" && parent.object === node) ||
      (parent?.type === "TaggedTemplateExpression" && parent.tag === node)
    );
  };

  /**
   * True when the node at the walk's position, an identifier or a member, is used as a class
   * (B-259 review round 3): built (`new`), called or a tag's function, the first argument of
   * `Reflect.construct`, `Reflect.apply` or `Object.extendsObject`, its `prototype` read, or the
   * callee chain of a call or `new` passing through it (`v.X.run()`, `v.X.a.b()`), except an
   * ECMAScript method called directly on it, which reads it as data (`v.Commits.forEach(…)`).
   */
  const classUseAt = (node: AnyNode, ctx: WalkContext): boolean => {
    const ancestors = ctx.ancestors;
    let i = ancestors.length - 1;
    const parent = ancestors[i];
    if (!parent) return false;
    if ((parent.type === "NewExpression" || parent.type === "CallExpression") && parent.callee === node) return true;
    if (parent.type === "TaggedTemplateExpression" && parent.tag === node) return true;
    if (parent.type === "CallExpression" && parent.arguments[0] === node) {
      const callee = globalName(unwrap(parent.callee), ctx.scopes);
      if (callee !== undefined && CLASS_ARGUMENT_CALLEES.has(stripGlobal(callee))) return true;
    }
    if (parent.type !== "MemberExpression" || parent.object !== node) return false;
    const first = memberName(parent, ctx);
    if (first === "prototype") return true;
    let top: AnyNode = parent;
    i--;
    while (i >= 0 && ancestors[i]!.type === "MemberExpression" && (ancestors[i] as MemberExpression).object === top) top = ancestors[i--]!;
    const outer = ancestors[i];
    const called =
      outer !== undefined &&
      (((outer.type === "NewExpression" || outer.type === "CallExpression") && outer.callee === top) ||
        (outer.type === "TaggedTemplateExpression" && outer.tag === top));
    if (!called) return false;
    return !(top === parent && outer.type === "CallExpression" && first !== undefined && BUILTIN_METHODS.has(first));
  };

  /** The hit of a class-word member of a value that is no namespace: a name that starts with a capital and that no catalogue names (B-259). */
  const classMemberHit = (key: string | undefined): NeverHit<NeverClassMatcher> | undefined => {
    if (key === undefined || !/^[A-Z]/.test(key)) return undefined;
    return neverClassReference(undefined, key)?.hit;
  };

  /** The capitalised class-word member each variable may hold, as B-259 searches it, `null` for none. */
  const b259KeyMemo = new Map<Binding, string | null>();
  /**
   * The first capitalised class-word member a variable may hold (B-259 review rounds 3 and 6): an
   * alias of a member (`v.X`, through `?:`, `||`, an assignment, a sequence or another variable),
   * or a key a pattern binds it under, nested or a parameter's.
   */
  const b259ClassKey = (binding: Binding, ctx: WalkContext): string | undefined =>
    searchSteps<MemberStep, string>(
      { kind: "variable", binding, below: false },
      {
        identity: (step) => (step.kind === "variable" ? step.binding : undefined),
        known: (step) => {
          if (step.kind !== "variable") return undefined;
          const memo = b259KeyMemo.get(step.binding);
          return memo === undefined ? undefined : memo === null ? null : { found: memo };
        },
        expand: (step): { found: string } | MemberStep[] => {
          if (step.kind === "key") return classMemberHit(step.key) ? { found: step.key } : [];
          if (step.kind === "variable") {
            return step.binding.definitions.flatMap((d): MemberStep[] => {
              if (d.value !== undefined) return [{ kind: "value", node: d.value, below: false }];
              const key = patternKeyOf(d, ctx);
              return key !== undefined ? [{ kind: "key", key, receiver: undefined, below: false }] : [];
            });
          }
          const node = unwrap(step.node);
          const values = (...nodes: AnyNode[]): MemberStep[] => nodes.map((value) => ({ kind: "value", node: value, below: false }));
          switch (node.type) {
            case "MemberExpression": {
              const key = memberName(node, ctx);
              return key !== undefined ? [{ kind: "key", key, receiver: undefined, below: false }] : [];
            }
            case "ConditionalExpression":
              return values(node.consequent, node.alternate);
            case "LogicalExpression":
              return values(node.left, node.right);
            case "AssignmentExpression":
              return node.operator === "=" ? values(node.right) : [];
            case "SequenceExpression":
              return values(node.expressions[node.expressions.length - 1]!);
            case "Identifier": {
              const next = ctx.scopes.resolve(node);
              return next ? [{ kind: "variable", binding: next, below: false }] : [];
            }
            default:
              return [];
          }
        },
        learn: (step, key) => {
          if (step.kind === "variable") b259KeyMemo.set(step.binding, key ?? null);
        },
      },
    );

  /** The hit of any member of a value that may be a namespace: a name, in any case, that holds a class word and that no catalogue names. */
  const namespaceMemberHit = (key: string | undefined): NeverHit<NeverClassMatcher> | undefined =>
    key === undefined ? undefined : neverClassWordMember(key)?.hit;

  /**
   * A name inside `with (object)` may be the object's member at run time (review round 3): one that
   * holds a class word counts on any use when the object may be a namespace, written too, and where
   * it is used as a class on another object that may have any member (B-259); on such an object, as
   * a member of a value that may hold a class does, also on any use but data (FIX-110). True when it
   * reported.
   */
  const withClassWord = (node: AnyNode & { name: string }, ctx: WalkContext): boolean => {
    if (withObjects.length === 0) return false;
    let use: ClassWordUse | undefined;
    for (const object of withObjects) {
      const like = namespaceLike(object, ctx);
      const untyped = ctx.values.valueOf(object).some((v) => isUntyped(v) || v.kind === "Plain");
      let hit: NeverHit<NeverClassMatcher> | undefined;
      if (like) hit = namespaceMemberHit(node.name);
      else if (untyped && classUseAt(node, ctx)) hit = classMemberHit(node.name);
      if (!hit && !like && untyped && namespaceMemberHit(node.name)) {
        const upper = /^[A-Z]/.test(node.name);
        if (!isWriteTarget(node, ctx)) {
          use ??= useOf(node, ctx);
          if (classWordCounts(use, upper, false)) hit = namespaceMemberHit(node.name);
        }
        if (!hit && (use !== "call" || upper)) noteClassWordRead(undefined, `${node.name} (inside with)`, node.name, positionOf(node), ctx);
      }
      if (!hit) continue;
      report(ctx, hit.row.rule, neverClassMessage(`${node.name} (inside with)`, hit), positionOf(node));
      return true;
    }
    return false;
  };

  /**
   * A global or another global's member (`JSUtil.UpgradeRunner`, `A4S.params.UpgradeTarget`) whose
   * name holds a class word. As B-259 counts it: a global itself, or a member of the global object,
   * on any use when its name starts with a capital, and in lower case where it is created, called or
   * read from; a member of a namespace on any use; a capitalised member of another global where it
   * is used as a class. FIX-110 adds: a global itself, or a member of the global object, in lower
   * case on any other use but data; a member of another global, in any case, as a member of a value
   * that may hold a class counts, and of the run's parameters where it is used as a class.
   */
  const globalClassWord = (owner: string | undefined, key: string, node: AnyNode, ctx: WalkContext): void => {
    if (!neverClassWordHit(key)) return;
    const objectGlobal = owner === undefined || owner === "global" || owner === "globalThis";
    let found = neverClassReference(owner, key, objectGlobal ? createdCalledOrRead(node, ctx) : classUseAt(node, ctx));
    if (!found && !(node.type === "Identifier" && isWriteTarget(node, ctx))) {
      const use = useOf(node, ctx);
      let classUse: boolean;
      if (objectGlobal) classUse = use !== "data";
      else if (isNamespaceName(owner)) classUse = true;
      else {
        const params = (owner === "A4S.params" || owner.startsWith("A4S.params.")) && trustOf(ctx).params;
        classUse = classWordCounts(use, /^[A-Z]/.test(key), params);
      }
      found = neverClassReference(owner, key, classUse, true);
    }
    if (found) report(ctx, found.hit.row.rule, neverClassMessage(found.name, found.hit), positionOf(node));
  };

  /**
   * A reference to a class or other global whose name holds a word of the class matchers (B-259,
   * review round 3), that no catalogue names. On any use: a global the script does not bind (in
   * lower case, on any use but data: FIX-110), any member of a namespace or of the global object,
   * also through a plain alias, `this` where it is the global object, and a value the source shows
   * may be one (`?:`, `||`, an assignment, an object literal's member, a spread, a function that
   * returns one). A member of any other value or global, in any case, also through a local alias or
   * a destructured binding (`var C = v.X; new C()`, `var { X: C } = v; C.run()`), nested or a
   * parameter's, counts on any use but data, as {@link classWordCounts} decides (FIX-110).
   */
  const classWordReference = (node: AnyNode, ctx: WalkContext): void => {
    if (node.type === "Identifier") {
      if (!isVariableName(ctx.parent, ctx.key)) return;
      // A name inside `with`, a written one too (B-259).
      if (withClassWord(node, ctx)) return;
      // The global itself, or a local alias of it (`var C = SncBackoutHelper; new C()`).
      const global = globalName(node, ctx.scopes) ?? aliasedGlobalName(node, ctx.scopes);
      if (global !== undefined) {
        const dot = global.lastIndexOf(".");
        globalClassWord(dot < 0 ? undefined : global.slice(0, dot), global.slice(dot + 1), node, ctx);
        return;
      }
      const binding = ctx.scopes.resolve(node);
      if (!binding) return;
      // A local alias or a destructured binding of a capitalised class-word member, used as a class (B-259).
      if (classUseAt(node, ctx)) {
        const key = b259ClassKey(binding, ctx);
        const hit = classMemberHit(key);
        if (hit) {
          report(ctx, hit.row.rule, neverClassMessage(`${node.name} (${key})`, hit), positionOf(node));
          return;
        }
      }
      // One in any case, on its uses (FIX-110); a declaration or a write is no use.
      if (isWriteTarget(node, ctx) || bindingClassKey(binding, "any", ctx) === undefined) return;
      const need = aliasNeedOf(useOf(node, ctx));
      let key = need ? bindingClassKey(binding, need, ctx) : undefined;
      // A method called on a local that holds a static member below a class-word member goes through
      // that member, an ECMAScript method's too (review round 2).
      if (key === undefined && calledThrough(node, ctx)) key = bindingClassKey(binding, "below", ctx);
      const hit = namespaceMemberHit(key);
      if (hit) report(ctx, hit.row.rule, neverClassMessage(`${node.name} (${key})`, hit), positionOf(node));
      return;
    }
    if (node.type !== "MemberExpression") return;
    const key = memberName(node, ctx);
    // Nothing below reports, or keeps for `finish`, a name without a class word.
    if (key === undefined || !neverClassWordHit(key)) return;
    const object = unwrap(node.object);
    const owner = globalName(object, ctx.scopes) ?? aliasedGlobalName(object, ctx.scopes);
    if (owner !== undefined) return globalClassWord(owner, key, node, ctx);
    // `this` where it is the global object: a global's name, as B-259 counts it, and on any other use but data (FIX-110).
    if (object.type === "ThisExpression" && thisMayBeGlobal(ctx)) {
      const found = neverClassReference(undefined, key, createdCalledOrRead(node, ctx) || useOf(node, ctx) !== "data");
      if (found) report(ctx, found.hit.row.rule, neverClassMessage(`this.${key}`, found.hit), positionOf(node));
      return;
    }
    // A value the source shows may be a namespace or the global object: any member, on any use.
    if (namespaceLike(object, ctx)) {
      const hit = namespaceMemberHit(key);
      if (hit) report(ctx, hit.row.rule, neverClassMessage(`${sourceName(object) || "a value"}.${key}`, hit), positionOf(node));
      return;
    }
    // Any other value: a capitalised member used as a class (B-259), and a member in any case on
    // any use but data (FIX-110).
    if (isAssignTarget(node, ctx) || ctx.values.valueOf(object).every((v) => v.kind === "Str")) return;
    const hit = namespaceMemberHit(key);
    if (!hit) return;
    const what = `${sourceName(object) || "a value"}.${key}`;
    const used = classUseAt(node, ctx) ? classMemberHit(key) : undefined;
    if (used) {
      report(ctx, used.row.rule, neverClassMessage(what, used), positionOf(node));
      return;
    }
    const use = useOf(node, ctx);
    const upper = /^[A-Z]/.test(key);
    if (classWordCounts(use, upper, receiverExempt(object, key, ctx))) report(ctx, hit.row.rule, neverClassMessage(what, hit), positionOf(node));
    // A lower-case member called directly is a method of the value, no class it reads.
    else if (use !== "call" || upper) noteClassWordRead(object, what, key, positionOf(node), ctx);
  };

  /**
   * A value that may be a namespace object where the walk does not follow it: `finish` asks for the
   * first (review round 7), and only when the walk let a class-word member pass. A class or a
   * constant of a namespace (`x_kg_app.KgfixConst`) is none: its own read is judged where it stands
   * (review round 8).
   */
  const noteEscape = (node: AnyNode, ctx: WalkContext): void => {
    namespaceEscapes.push({ node, ctx });
  };

  /**
   * A class-word member the walk lets pass, of a value it cannot type (review round 7), in any case
   * (FIX-110): beside a namespace object the script puts where the walk does not follow it, the
   * value may be that namespace. A lower-case member called directly is a method, not noted.
   */
  const noteClassWordRead = (object: AnyNode | undefined, what: string, key: string | undefined, position: Position, ctx: WalkContext): void => {
    const hit = namespaceMemberHit(key);
    if (!hit) return;
    if (object && !ctx.values.valueOf(object).some((v) => isUntyped(v) || v.kind === "Plain")) return;
    classWordReads.push({ what, hit, position });
  };

  /**
   * True when the value a pattern destructures may be a namespace or the global object (review
   * round 3): its declaration's or assignment's value, or for a nested pattern the member of the
   * outer pattern's value (`var { a: { X: M } } = { a: SNC }`), or a default on the way, a
   * parameter's too (`function f({ X: M } = SNC)`).
   */
  const patternSourceLike = (pattern: AnyNode, ctx: WalkContext): boolean => {
    const keys: Array<string | undefined> = [];
    let child: AnyNode = pattern;
    for (let i = ctx.ancestors.length - 1; i >= 0; i--) {
      const parent = ctx.ancestors[i]!;
      if (parent.type === "VariableDeclarator" && parent.id === child) return sourceMemberLike(parent.init, keys, ctx);
      if (parent.type === "AssignmentExpression" && parent.left === child) return sourceMemberLike(parent.right, keys, ctx);
      if (parent.type === "AssignmentPattern" && parent.left === child && sourceMemberLike(parent.right, keys, ctx)) return true;
      if (parent.type === "Property") keys.unshift(propertyKey(parent, ctx));
      else if (parent.type === "ArrayPattern") keys.unshift(undefined);
      else if (parent.type !== "ObjectPattern" && parent.type !== "AssignmentPattern") return false;
      child = parent;
    }
    return false;
  };

  /**
   * The platform global an expression names. A name the script does not declare and the platform does
   * not have is none: the global object's property of that name may hold anything (`this.o = gs; o.…`).
   */
  const platformOwner = (object: AnyNode, ctx: WalkContext): string | undefined => {
    const owner = stripGlobal(globalName(object, ctx.scopes) ?? aliasedGlobalName(object, ctx.scopes) ?? "");
    return serverGlobal(owner.split(".")[0]!) !== undefined || knownClass(owner) !== undefined ? owner : undefined;
  };

  /** True when `name`, read inside `with (object)`, may be a property-write method of the object. */
  const mayHoldProperties = (object: AnyNode, name: string, ctx: WalkContext): boolean => {
    if (!PROPERTY_METHODS.has(name)) return false;
    const owner = platformOwner(object, ctx);
    if (owner !== undefined) return lookupMethod(owner, name).some((entry) => entry.rule === "WRITE-PROPERTY");
    if (!ctx.values.valueOf(object).some(isUntyped)) return false;
    return !UNTYPED_PROPERTY_METHODS.has(name) || namesProperties(ctx);
  };

  /** True when a computed name may be a property-write method of `object` (`gs[c ? 'setProperty' : 'getProperty']`). */
  const mayPickProperty = (object: AnyNode, name: AnyNode, ctx: WalkContext): boolean =>
    ctx.values.valueOf(name).some((v) => v.kind === "Str" && mayHoldProperties(object, v.value, ctx));

  /** True for `gs`, `GlideProperties` or an alias of one: a platform object with a property-write method. */
  const ownsPropertyMethod = (object: AnyNode, ctx: WalkContext): boolean => {
    return platformOwner(object, ctx) !== undefined && [...PROPERTY_METHODS].some((method) => mayHoldProperties(object, method, ctx));
  };

  /**
   * `Reflect.get(gs, 'setProperty')`, and any other call given such an object and a name that may be
   * its method's, also inside an array, a spread or an object written there: the method goes where
   * no call by its name shows it. `Reflect.get` counts with a name the analyzer cannot resolve too,
   * and on a value it cannot type.
   */
  const handedByName = (node: CallExpression | NewExpression | TaggedTemplateExpression, ctx: WalkContext): void => {
    const callee = node.type === "TaggedTemplateExpression" ? node.tag : node.callee;
    const written = node.type === "TaggedTemplateExpression" ? node.quasi.expressions : node.arguments;
    const args = writtenParts(written);
    if (args.length < 2) return;
    const nameOf = (expr: AnyNode): string => stripGlobal(globalName(expr, ctx.scopes) ?? aliasedGlobalName(expr, ctx.scopes) ?? "");
    const isGet = REFLECT_GETS.has(nameOf(callee)) || (nameOf(callee) === "Reflect.apply" && nameOf(args[0]!) === "Reflect.get");
    // What `Reflect.get` itself is given: `.call` and the like take another `this` first. A spread may hold both.
    const others = nameOf(callee) === "Reflect.get" ? 0 : nameOf(callee) === "Reflect.apply" ? 2 : 1;
    const given = isGet && !written.slice(0, others).some((arg) => arg.type === "SpreadElement") ? writtenParts(written.slice(others)) : [];
    // No name of a method: `gs` itself, or a value that is none.
    const isNoName = (arg: AnyNode): boolean => (arg.type === "Literal" && arg.value === null) || nameOf(arg) === "undefined" || ownsPropertyMethod(arg, ctx);
    // A name the analyzer cannot resolve, or one that a bound `Reflect.get` gets later.
    const isUnread = isGet && (given.length < 2 || given.some((arg) => ctx.values.stringOf(arg) === undefined && !isNoName(arg)));
    // One expression for each name: the list may hold as many as the script is long.
    const names = new Map<string, AnyNode>();
    for (const arg of args) {
      for (const v of ctx.values.valueOf(arg)) if (v.kind === "Str" && PROPERTY_METHODS.has(v.value) && !names.has(v.value)) names.set(v.value, arg);
    }
    if (!isUnread && names.size === 0) return;
    const object = args.find(
      (arg) =>
        (isUnread && ownsPropertyMethod(arg, ctx)) ||
        ((isGet || ownsPropertyMethod(arg, ctx)) && [...names.keys()].some((name) => mayHoldProperties(arg, name, ctx))),
    );
    if (!object) return;
    nameSites.push({
      position: positionOf(node),
      what: `${sourceName(callee) || "A call"}(${sourceName(object) || "a value"}, …)`,
      unseen: "taken",
      name: undefined,
    });
  };

  /**
   * A drop's name called inside `with (u) { … }` where `u` may be a TableUtils (review round 4): a
   * drop of its argument's table, else of u's own, as `u.drop(…)` is. A word only the `drop*` row
   * matches, in a script that never names TableUtils, is no drop (B-035). Without the arguments (a
   * tag), its table is one the analyzer cannot resolve.
   */
  const withDrop = (ctx: WalkContext, object: AnyNode, name: string, site: Site, args: readonly AnyNode[] | undefined): void => {
    const values = ctx.values.valueOf(object);
    if (!values.some((v) => (v.kind === "Class" && stripGlobal(v.name) === "TableUtils") || isUntyped(v))) return;
    for (const entry of lookupBareMethod(name, (cls) => namesClass(ctx, cls))) {
      if (!isTableDrop(entry) || (entry.method.endsWith("*") && !namesClass(ctx, "TableUtils"))) continue;
      const first = args?.[0];
      const argValues = args?.map((arg) => (arg.type !== "SpreadElement" ? ctx.values.valueOf(arg) : undefined));
      for (const arg of entry.method.endsWith("*") ? (args ?? []) : (args?.slice(0, 1) ?? [])) noteTableArgument(arg);
      const tables = entry.method.endsWith("*")
        ? unlistedDropTables(values, argValues)
        : !args
          ? [null]
          : first
            ? (argValues![0] ?? [UNKNOWN]).map((v) => (v.kind === "Str" ? v.value : null))
            : values.map((v) => (v.kind === "Class" && typeof v.table === "string" ? v.table : null));
      const own = first ? [] : constructorTables(object, ctx);
      const nodes = !args || own === undefined || first?.type === "SpreadElement" ? undefined : [...(first ? [first] : []), ...own];
      tableDrop(ctx, { ...site, receiver: object }, tables, dropsExtensions(entry), undefined, nodes && nodes.length > 0 ? nodes : undefined);
    }
  };

  /**
   * `u[m](t)`: a method the analyzer cannot name, of a TableUtils, may be one of its drops (review
   * round 4), as on the text scan: of its argument's table, else of the TableUtils's, and of their
   * extensions unless every name the key may be is a drop that keeps to its table.
   */
  const computedDrop = (ctx: WalkContext, site: Site, object: AnyNode, property: AnyNode, args: readonly AnyNode[]): void => {
    // A member an enumeration hands out (FIX-112's `o[…]()`, whose key the walk makes a spread) is a method taken
    // without a call, whose arguments no call shows (FIX-NEW-detached-effect-method).
    if (property.type === "SpreadElement") return;
    const values = ctx.values.valueOf(object);
    if (!values.some((v) => v.kind === "Class" && stripGlobal(v.name) === "TableUtils")) return;
    const keys = ctx.values.valueOf(property).map((v) => (v.kind === "Str" ? v.value : null));
    const drops = keys.includes(null) ? undefined : keys.flatMap((key) => lookupMethod("TableUtils", key!).filter(isTableDrop));
    if (drops?.length === 0) return;
    const first = args[0];
    if (first) noteTableArgument(first);
    const tables = first
      ? first.type === "SpreadElement"
        ? [null]
        : ctx.values.valueOf(first).map((v) => (v.kind === "Str" ? v.value : null))
      : values.map((v) => (v.kind === "Class" && typeof v.table === "string" ? v.table : null));
    const own = first ? [] : constructorTables(object, ctx);
    const nodes = own === undefined || first?.type === "SpreadElement" ? undefined : [...(first ? [first] : []), ...own];
    tableDrop(ctx, site, tables, drops === undefined || drops.some(dropsExtensions), undefined, nodes && nodes.length > 0 ? nodes : undefined);
  };

  /** A call (or tag) inside `with (record) { … }` of a name the script does not bind: a method of the record. */
  const withCall = (ctx: WalkContext, name: string, site: Site, first: FirstName, args?: readonly AnyNode[]): void => {
    for (const object of withObjects) {
      const values = ctx.values.valueOf(object);
      if (Object.hasOwn(METHOD_OPS, name)) recordWrite(ctx, { ...site, receiver: object }, METHOD_OPS[name]!, recordTables(values));
      if (name.startsWith("drop")) withDrop(ctx, object, name, site, args);
      if (mayHoldProperties(object, name, ctx)) propertyWrite(ctx, site, first, true);
      // A bare `set(…)` inside `with` on a value the analyzer cannot type may be GlideProperties.set,
      // in any script: a listed property given to it counts (FIX-112, FIX-063's glideproperties-with).
      else if (UNTYPED_PROPERTY_METHODS.has(name) && values.some(isUntyped))
        propertyWrite(ctx, { ...site, what: `${site.what} (which may be GlideProperties.set)` }, first, false);
      if ((name === "setPreference" || name === "savePreference") && values.some((v) => isUserValue(v) || isUntyped(v))) {
        preferenceWrite(ctx, site, first);
      }
      // `with (p) { get(id); }`: a load by sys_id or a field other than the name (review round 2).
      if (name === "get" && mayBePreference(values)) {
        const field = args && args.length >= 2 && args[0]!.type !== "SpreadElement" ? ctx.values.stringOf(args[0]!) : undefined;
        if (field === undefined || normalizeNeverName(field) !== PREFERENCE_NAME_FIELD) markLoadedOtherwise(object, ctx);
      }
      if (FIELD_SETTERS.has(name)) {
        noteParts(values, [firstText(first, ctx)]);
        const own = !args || args.length < 2;
        references.set(
          values.filter((v) => v.kind === "GR"),
          firstText(first, ctx),
        );
        references.element(values);
        if (values.some(isUntyped)) references.set([UNKNOWN], own ? undefined : firstText(first, ctx));
      }
      if (FIELD_SETTERS.has(name) && values.some((v) => isFieldRecord(v) || isUntyped(v))) {
        noteField(firstText(first, ctx));
        // On a value the analyzer cannot type, which may be an element, a one-argument setter's field has no name here (review round 3).
        if (values.some(isUntyped) && (!args || args.length < 2)) noteField(undefined);
      }
      // `with (d.audit) { setValue(false); }`: an element's setter sets its own field (review round 4).
      if (FIELD_SETTERS.has(name)) for (const v of values) if (isFieldElement(v)) v.path.forEach(noteField);
      if (QUERY_SETTERS.has(name)) {
        noteParts(values, queryNames(name, firstText(first, ctx)));
        for (const field of queryPaths(name, firstText(first, ctx))) references.set(values, field);
      }
      if (QUERY_SETTERS.has(name) && values.some((v) => isFieldRecord(v) || isUntyped(v))) {
        const text = firstText(first, ctx);
        const query = name === "applyEncodedQuery" && text !== undefined ? parseEncodedQuery(text) : undefined;
        if (!query || query.errors.length > 0) noteField(undefined);
        for (const field of query?.fields ?? []) noteField(field.path[0]);
      }
      callReference(ctx, object, name, site);
    }
  };

  /**
   * A bare name inside `with` run through `call` or `apply` (`set.call(t, name, v)`,
   * `set.apply(t, [name, v])`): a call of the `with` object's member by that name (FIX-112).
   */
  const withRun = (ctx: WalkContext, node: CallExpression, callee: MemberExpression, how: string): void => {
    const target = unwrap(callee.object);
    if (withObjects.length === 0 || how === "bind" || target.type !== "Identifier" || !unbound(target, ctx)) return;
    const list = node.arguments[1] && node.arguments[1].type !== "SpreadElement" ? unwrap(node.arguments[1]) : undefined;
    const args: readonly AnyNode[] =
      how === "call" ? node.arguments.slice(1) : list?.type === "ArrayExpression" ? list.elements.flatMap((e) => (e === null ? [] : [e])) : [];
    withCall(ctx, target.name, { position: positionOf(target), what: `${target.name}.${how}() inside with` }, { node: args[0] }, args);
  };

  /** `GlideProperties.set(name, …)` (also through an alias): a property write, matched here whatever the catalogue holds. */
  const isGlideProperties = (object: AnyNode, ctx: WalkContext): boolean =>
    stripGlobal(globalName(object, ctx.scopes) ?? aliasedGlobalName(object, ctx.scopes) ?? "") === "GlideProperties";

  const keysTaken = new Map<Binding, ReadonlyArray<string | undefined>>();
  /**
   * The keys a binding was taken under by destructuring: `var { setProperty: sp } = gs`,
   * `({ set } = x)`, a loop head's, a parameter's or a catch clause's `{ set }`, also inside a rest
   * element (`...[{ set }]`); undefined for a computed key the analyzer cannot resolve. Read once a variable (FIX-329).
   */
  const destructuredKeys = (binding: Binding, ctx: WalkContext): ReadonlyArray<string | undefined> => {
    let keys = keysTaken.get(binding);
    if (!keys) keysTaken.set(binding, (keys = readDestructuredKeys(binding, ctx)));
    return keys;
  };
  const readDestructuredKeys = (binding: Binding, ctx: WalkContext): Array<string | undefined> => {
    const stack: AnyNode[] = [];
    for (const definition of binding.definitions) {
      const node = definition.node;
      if (definition.kind === "pattern") {
        if (node.type === "VariableDeclarator") stack.push(node.id);
        else if (node.type === "AssignmentExpression") stack.push(node.left);
      } else if (definition.kind === "iterate" && (node.type === "ForInStatement" || node.type === "ForOfStatement")) {
        if (node.left.type === "VariableDeclaration") stack.push(...node.left.declarations.map((declarator) => declarator.id));
        else stack.push(node.left);
      }
    }
    const owner = binding.scope.node;
    if (binding.kind === "param" && owner && isFunction(owner)) stack.push(...owner.params);
    if (binding.kind === "catch" && owner?.type === "CatchClause" && owner.param) stack.push(owner.param);
    const own = new Set<AnyNode>([...binding.declarations, ...binding.definitions.map((d) => d.target)]);
    const keys: Array<string | undefined> = [];
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (node.type === "ObjectPattern") {
        for (const property of node.properties) {
          if (property.type === "RestElement") continue;
          const value = property.value.type === "AssignmentPattern" ? property.value.left : property.value;
          if (!own.has(value)) stack.push(value);
          else if (property.computed) for (const v of ctx.values.valueOf(property.key)) keys.push(v.kind === "Str" ? v.value : undefined);
          else if (property.key.type === "Identifier") keys.push(property.key.name);
          else if (property.key.type === "Literal") keys.push(String(property.key.value));
        }
      } else if (node.type === "ArrayPattern") {
        for (const element of node.elements) if (element) stack.push(element);
      } else if (node.type === "AssignmentPattern") stack.push(node.left);
      else if (node.type === "RestElement") stack.push(node.argument);
    }
    return keys;
  };

  /**
   * A property-write method taken by destructuring and called by its own name
   * (`var { setProperty: sp } = gs; sp(name, …)`), or a method taken under a key the analyzer
   * cannot resolve: the name it is given, against the property rows, whatever object it was taken
   * from (FIX-063).
   */
  const destructuredCall = (ctx: WalkContext, callee: AnyNode, site: Site, first: FirstName): void => {
    const binding = callee.type === "Identifier" ? ctx.scopes.resolve(callee) : undefined;
    const keys = binding ? destructuredKeys(binding, ctx) : [];
    if (!keys.some((key) => key === undefined || PROPERTY_METHODS.has(key))) return;
    // A name the analyzer cannot tell counts where the method surely writes a property: any other
    // method may have been taken under a key it cannot resolve, and `set` is a Map's too.
    const judged = keys.some((key) => key !== undefined && PROPERTY_METHODS.has(key) && (!UNTYPED_PROPERTY_METHODS.has(key) || namesProperties(ctx)));
    propertyWrite(ctx, site, first, judged);
  };

  /**
   * A function that may be code the analyzer does not see, put on a value under a name the script may run on it
   * (review round 2, invocations.ts `storedFunctionTargets`): it runs with that value as `this`, as a function run
   * with the value as its receiver does, wherever and however it runs.
   */
  const storedFunctions = (node: AnyNode, at: AnyNode, ctx: WalkContext): void => {
    for (const target of storedFunctionTargets(node, ctx, options.raw === true)) {
      const where = unwrap(at);
      const site: Site = {
        position: positionOf(where.type === "MemberExpression" ? where.property : where),
        what: `a function put on ${sourceName(target) || "a value"}`,
        receiver: target,
      };
      thisCall(ctx, undefined, unwrap(target), site, true);
    }
  };

  /**
   * A function run with a record as `this` (`f.call(gr)`, `f.apply(gr, a)`, `f.bind(gr)`,
   * `Reflect.apply(f, gr, a)`, an array method's `thisArg`, FIX-285): a method the record has by name
   * counts as that method, anything else as every op, on the record's tables, one the analyzer cannot
   * resolve among them as such a write; so does a record in a list or an object given as `this`
   * (invocations.ts `receiverHeld`). A literal or `this` outside a function counts for nothing; a
   * value the analyzer cannot type, or a list or object that may hold one, run by a function it does not
   * see, counts in `finish` as a write on a table it cannot resolve where the script hands a record on where
   * the walk does not follow it. What a receiver reaches is read so that it fails closed (`receiverHeld`): a
   * platform global the script gives no other value, and a variable of literals the script writes, reach none.
   * `target` undefined is a function the analyzer does not see; `thisArg` "any" a value it does not see.
   * An ECMAScript built-in, the script's own list's included (`rows.push.apply(rows, more)`), runs no
   * other code: only a record given itself counts there.
   */
  const thisCall = (ctx: WalkContext, target: AnyNode | undefined, thisArg: AnyNode | "any" | undefined, site: Site, stored = false): void => {
    if (!thisArg) return;
    const raw = options.raw === true;
    const known = thisArg !== "any" && thisArg.type !== "SpreadElement" ? thisArg : undefined;
    const records: Array<string | null> = known ? recordTables(ctx.values.valueOf(known)) : [];
    const ops = target ? opsOfThisCall(target, ctx) : NEVER_OPS;
    const owner = target && (globalName(target, ctx.scopes) ?? aliasedGlobalName(target, ctx.scopes));
    const builtIn =
      target !== undefined &&
      ((owner !== undefined && serverGlobal(stripGlobal(owner).split(".")[0]!)?.id === "ecmascript" && !runsAnother(target, ctx)) ||
        isOwnBuiltIn(target, ctx.ancestors, ctx, raw, known));
    let any = !known;
    if (known && !builtIn) {
      // What the receiver may hold, read so that it fails closed (review round 2); a list or an object of the script's
      // a function is put on counts for what the script put in it, the rest being the script-include limit's.
      const held = receiverHeld(known, ctx.ancestors, ctx, raw);
      const self = unwrap(known);
      for (const record of held.records) if (record !== self) records.push(...recordTables(ctx.values.valueOf(record)));
      any ||= held.any && (!stored || mayBeRecordItself(known, ctx.ancestors, ctx, raw));
    }
    if (records.length > 0) recordWrite(ctx, site, ops, records);
    if (any && ops.length > 0 && !builtIn && !(target && isScriptFunction(target, ctx.scopes))) untypedRuns.push({ ...site, ops });
  };

  /**
   * A function method run by another (`Function.prototype.call.call(f, gr)`, `Reflect.apply(f.call, f, [gr])`):
   * any argument, or an element of one written as an array, may be the receiver of the function it runs
   * in turn (FIX-285).
   */
  const anotherCall = (ctx: WalkContext, target: AnyNode, args: readonly AnyNode[], site: Site): void => {
    for (const value of receiversIn(args)) {
      thisCall(ctx, target, value, site);
      thisCallOnClass(ctx, target, value, site);
    }
  };

  /**
   * A function run with an object of a class the call matchers name as `this` (B-259; `f.call(us)`):
   * a method of that class by its name is judged where it is named (`us.get.call(us)`); a function
   * the script defines is walked; any other may call any method of the object (confidence medium).
   */
  const thisCallOnClass = (ctx: WalkContext, target: AnyNode, thisArg: AnyNode | undefined, site: Site): void => {
    if (!thisArg || thisArg.type === "SpreadElement") return;
    const named = receiverClasses(thisArg, ctx).classes.filter((cls) => neverClassCallHits(cls, callPlace).length > 0);
    if (named.length === 0) return;
    if (isScriptFunction(target, ctx.scopes)) return;
    if (target.type === "MemberExpression") {
      const owner = globalName(target.object, ctx.scopes) ?? aliasedGlobalName(target.object, ctx.scopes);
      // An ECMAScript built-in (`Array.prototype.slice.call(us)`) calls no method of the object.
      if (owner !== undefined && serverGlobal(stripGlobal(owner).split(".")[0]!)?.id === "ecmascript") return;
      const ownerClasses = receiverClasses(target.object, ctx).classes.map(normalizeNeverClass);
      if (memberName(target, ctx) !== undefined && named.some((cls) => ownerClasses.includes(normalizeNeverClass(cls)))) return;
    }
    const how = `a function the analyzer cannot follow, run with ${sourceName(thisArg) || "such an object"} as this`;
    for (const cls of named) {
      for (const hit of neverClassCallHits(cls, callPlace)) report(ctx, hit.row.rule, neverCallMessage(site.what, hit, how), site.position, "medium");
    }
  };

  /**
   * The arguments of a call or `new` whose strings name no table: a field argument of a field or
   * query method of a typed record, aggregate or element (an encoded query's fields), the text of
   * `gs`'s logging and message methods, and the message of an ECMAScript error. Never by name
   * alone: an untyped receiver's or the script's own methods keep their arguments.
   */
  const noteArgumentPositions = (node: CallExpression | NewExpression, ctx: WalkContext): void => {
    const callee = unwrap(node.callee);
    const set = (i: number, position: "skip" | "query"): void => {
      const arg = node.arguments[i];
      if (arg && arg.type !== "SpreadElement") argumentPositions.set(arg, position);
    };
    const own = globalName(callee, ctx.scopes) ?? aliasedGlobalName(callee, ctx.scopes);
    if (own !== undefined && ERROR_CLASSES.has(stripGlobal(own))) {
      node.arguments.forEach((_, i) => set(i, "skip"));
      return;
    }
    if (node.type !== "CallExpression" || callee.type !== "MemberExpression") return;
    const name = memberName(callee, ctx);
    if (name === undefined) return;
    const owner = globalName(callee.object, ctx.scopes) ?? aliasedGlobalName(callee.object, ctx.scopes);
    if (owner !== undefined && stripGlobal(owner) === "gs") {
      if (GS_TEXT_METHODS.has(name)) node.arguments.forEach((_, i) => set(i, "skip"));
      return;
    }
    const values = ctx.values.valueOf(callee.object);
    if (values.length === 0 || !values.every((v) => (v.kind === "GR" || v.kind === "GQ" || v.kind === "Element") && !mayBeOther(v))) return;
    const records = values.every((v) => v.kind !== "Element");
    switch (name) {
      case "addQuery":
      case "addOrCondition":
        set(0, node.arguments.length >= 2 ? "skip" : "query");
        break;
      case "addNullQuery":
      case "addNotNullQuery":
      case "getValue":
      case "getDisplayValue":
      case "getElement":
      case "isValidField":
      case "orderBy":
      case "orderByDesc":
      case "groupBy":
      case "where":
      case "orWhere":
      case "whereNull":
      case "whereNotNull":
      case "orWhereNull":
      case "orWhereNotNull":
        set(0, "skip");
        break;
      case "select":
      case "selectOne":
        node.arguments.forEach((_, i) => set(i, "skip"));
        break;
      case "setValue":
      case "setDisplayValue":
        // An element's `setValue(v)` or `setDisplayValue(v)` takes a value, not a field.
        if (records) set(0, "skip");
        break;
      case "get":
        if (node.arguments.length >= 2) set(0, "skip");
        break;
      case "addAggregate":
      case "getAggregate":
        set(1, "skip");
        break;
      case "addEncodedQuery":
      case "applyEncodedQuery":
        set(0, "query");
        break;
    }
  };

  /**
   * The position of a string: the argument it is (or is built into, through `+`, a template,
   * the branches of `?:`, `||`, `&&` and parentheses), when that argument names no table.
   */
  const positionOfString = (node: AnyNode, ctx: WalkContext): { root: AnyNode; position: "skip" | "query" } | undefined => {
    let current = node;
    const ancestors = ctx.ancestors;
    for (let i = ancestors.length - 1; i >= 0; i--) {
      const parent = ancestors[i]!;
      const builds =
        parent.type === "ParenthesizedExpression" ||
        parent.type === "TemplateLiteral" ||
        parent.type === "LogicalExpression" ||
        (parent.type === "BinaryExpression" && parent.operator === "+") ||
        (parent.type === "ConditionalExpression" && parent.test !== current);
      if (!builds) break;
      current = parent;
    }
    const position = argumentPositions.get(current);
    return position ? { root: current, position } : undefined;
  };

  /** What a string that names `sys_properties` creates there, and whether the record is read in place. */
  const mentionOf = (node: AnyNode, ctx: WalkContext): TableMention => {
    const { ancestors } = ctx;
    let i = ancestors.length - 1;
    const creation = ancestors[i];
    if ((creation?.type !== "NewExpression" && creation?.type !== "CallExpression") || creation.arguments[0] !== node) return { read: false };
    // A count that may run something else than the helper (another form of it, or one the script may
    // have replaced) reads nothing for certain (FIX-142).
    const aggregate = creation.type === "CallExpression" ? ctx.values.implicitAggregate(creation) : undefined;
    const count = aggregate !== undefined && aggregate.doubted !== true;
    if (count || !ctx.values.valueOf(creation).every((v) => v.kind === "GQ")) return { creation, read: count };
    // `new GlideQuery('sys_properties').where(…).select(…)`: what a read gives, and all it is then asked for, is no query.
    for (; i >= 2; i -= 2) {
      const [member, call] = [ancestors[i - 1]!, ancestors[i - 2]!];
      if (member.type !== "MemberExpression" || member.object !== ancestors[i] || call.type !== "CallExpression" || call.callee !== member) break;
      const step = staticPropertyName(member);
      if (step === undefined || isWriteMethodName(step)) break;
      if (QUERY_READS.has(step)) return { creation, read: true };
    }
    return { creation, read: false };
  };

  /** A string of the script: counted for the table check unless its position names no table. */
  const noteString = (node: AnyNode, ctx: WalkContext): void => {
    const at = positionOfString(node, ctx);
    if (!at) {
      tableStrings.push(node);
      if (node.type === "Literal" && normalizeNeverName(String(node.value)) === "sys_properties") tableMentions.set(node, mentionOf(node, ctx));
    } else if (at.position === "query") queryRoots.add(at.root);
  };

  /** Whether every value of a variable is a function of the script's that returns no value, read once a variable (FIX-329). */
  const ownConstructors = new Map<Binding, boolean>();
  const buildsOwnObject = (binding: Binding): boolean => {
    let known = ownConstructors.get(binding);
    if (known === undefined) {
      const bodies = binding.definitions.map((d) => (d.kind === "function" ? d.node : d.value));
      known =
        bodies.length > 0 &&
        bodies.every((body) => body !== undefined && (body.type === "FunctionDeclaration" || body.type === "FunctionExpression") && !returnsValue(body));
      ownConstructors.set(binding, known);
    }
    return known;
  };

  /**
   * True when `new <callee>(…)` may create a record, so its first argument is a table argument: a
   * record class, or a class the analyzer does not know (the script's own, an alias, a computed
   * one). A class the catalogue or ECMAScript knows otherwise (`GlideDateTime`, `Error`) does not.
   */
  const mayCreateRecord = (callee: AnyNode, ctx: WalkContext): boolean => {
    // The script's own constructor that returns no value builds its own object, not a record.
    const own = callee.type === "Identifier" ? ctx.scopes.resolve(callee) : undefined;
    if (own && buildsOwnObject(own)) return false;
    const name = globalName(callee, ctx.scopes) ?? aliasedGlobalName(callee, ctx.scopes);
    if (name === undefined) return true;
    const bare = stripGlobal(name);
    if (TABLE_CLASSES.has(bare)) return true;
    return knownClass(bare) === undefined && serverGlobal(bare.split(".")[0]!) === undefined && globalsNamed(bare).length === 0;
  };

  /** `A4S.table(name)`: the wrapper's record on a table, like `new GlideRecord(name)`. */
  const isTableHelper = (node: CallNode, ctx: WalkContext): boolean => {
    const callee = calledMember(node);
    if (!callee || memberName(callee, ctx) !== "table") return false;
    return (globalName(callee.object, ctx.scopes) ?? aliasedGlobalName(callee.object, ctx.scopes)) === "A4S";
  };

  /** Notes the table argument of a `new` or `A4S.table(…)`. */
  const noteTableArgument = (arg: AnyNode | undefined): void => {
    if (arg) tableArgs.push(arg.type === "SpreadElement" ? arg.argument : arg);
  };

  /** The platform class whose first argument `new <callee>(…)` surely takes as a table's name, if any (FIX-287 review round 2). */
  const tableClassNamed = (callee: AnyNode, ctx: WalkContext): string | undefined => {
    const name = globalName(callee, ctx.scopes) ?? aliasedGlobalName(callee, ctx.scopes);
    const bare = name === undefined ? undefined : stripGlobal(name);
    return bare !== undefined && NAMED_TABLE_CLASSES.has(bare) ? bare : undefined;
  };

  /**
   * The class the wrapper's own `A4S.table(name)` or `A4S.count(name)` makes its record with, whose
   * first argument can only be a table's name (FIX-287 review round 2); none where the helper may
   * not be the wrapper's.
   */
  const tableNamingHelper = (node: CallNode, ctx: WalkContext): string | undefined => {
    const callee = calledMember(node);
    const name = callee ? memberName(callee, ctx) : undefined;
    if (!callee || (name !== "table" && name !== "count") || ctx.values.helperInDoubt()) return undefined;
    if ((globalName(callee.object, ctx.scopes) ?? aliasedGlobalName(callee.object, ctx.scopes)) !== "A4S") return undefined;
    return name === "table" ? "GlideRecord" : "GlideAggregate";
  };

  /**
   * Notes the literal spelling of such a table argument of the class `of` (FIX-287 review round 2):
   * its string literals and templates without a value, joined by `+`, and the branches of `?:`, `||`,
   * `&&` and `??`. Nothing inside an assignment, a sequence, a call, an object or another value is
   * noted, nor the test of a choice: their text may be anything, a field's name too.
   */
  const noteTableNameLiterals = (arg: AnyNode | undefined, of: string): void => {
    if (!arg || arg.type === "SpreadElement") return;
    const node = unwrap(arg);
    if ((node.type === "Literal" && typeof node.value === "string") || (node.type === "TemplateLiteral" && node.expressions.length === 0)) {
      tableNameLiterals.set(node, of);
    } else if (node.type === "BinaryExpression" && node.operator === "+") {
      tableNameLiterals.set(node, of);
      noteTableNameLiterals(node.left, of);
      noteTableNameLiterals(node.right, of);
    } else if (node.type === "LogicalExpression") {
      noteTableNameLiterals(node.left, of);
      noteTableNameLiterals(node.right, of);
    } else if (node.type === "ConditionalExpression") {
      noteTableNameLiterals(node.consequent, of);
      noteTableNameLiterals(node.alternate, of);
    }
  };

  /**
   * Notes a name of {@link NAMED_TABLE_CLASSES} used otherwise than as `new X(…)` or
   * `new global.X(…)` (FIX-287 review round 2): declared, written, read, handed on or a key, the
   * script may put its own class in the platform's place, and that class's argument may be anything.
   */
  const noteClassName = (node: Identifier, ctx: WalkContext): void => {
    if (!NAMED_TABLE_CLASSES.has(node.name)) return;
    const parent = ctx.parent;
    if (parent?.type === "NewExpression" && ctx.key === "callee") return;
    if (parent?.type === "MemberExpression" && ctx.key === "property" && !parent.computed) {
      const above = ctx.ancestors[ctx.ancestors.length - 2];
      if (above?.type === "NewExpression" && unwrap(above.callee) === parent && globalName(parent.object, ctx.scopes) === "global") return;
    }
    touchedClasses.add(node.name);
  };

  /**
   * A write method a call runs on a record other than the method's own (`gr.deleteRecord.call(other)`,
   * a bound or stored one, `Reflect.apply`) writes that record's table (FIX-106).
   */
  const detachedRuns = (node: CallNode, ctx: WalkContext): void => {
    // `u[m].call(u, name, v)`, also through a variable the method is kept in (FIX-111).
    for (const run of methodRuns(node, ctx)) {
      if (!run.detached || memberName(run.member, ctx) !== undefined) continue;
      const what = `${sourceName(run.member.object) || "a value"}[…] (run without calling it by its name)`;
      chosenCall(ctx, run.on ? [run.on, run.member.object] : [run.member.object], run.member.property, { position: positionOf(run.at), what }, run.args);
    }
    const matches = effectsAt(node, ctx).filter((match) => match.run !== undefined);
    for (const run of new Set(matches.map((match) => match.run!))) {
      const name = memberName(run.member, ctx);
      if (name === undefined || !isNeverCallName(name)) continue;
      const site = { position: positionOf(run.at), what: `${sourceName(run.member) || name} (run without calling it by its name)` };
      writeMatches(
        ctx,
        matches.filter((match) => match.run === run),
        site,
        { node: run.args[0] },
        [run.args[0]],
      );
    }
  };

  const visitCall = (node: CallExpression, ctx: WalkContext): void => {
    if (node.arguments.length > 0) calls.push(node);
    noteCalledName(node.callee, ctx);
    // `Object.extendsObject`'s first argument is the base class, which it reads only (review round 8).
    const base = stripGlobal(globalName(unwrap(node.callee), ctx.scopes) ?? "") === "Object.extendsObject" ? node.arguments[0] : undefined;
    for (const argument of node.arguments) if (argument !== base) noteEscape(argument, ctx);
    noteArgumentPositions(node, ctx);
    detachedRuns(node, ctx);
    handedByName(node, ctx);
    notePinMethodCall(node, ctx);
    if (isTableHelper(node, ctx)) noteTableArgument(node.arguments[0]);
    const helperClass = tableNamingHelper(node, ctx);
    if (helperClass) noteTableNameLiterals(node.arguments[0], helperClass);
    const callee = unwrap(node.callee);
    const first: FirstName = { node: node.arguments[0] };
    // `Reflect.apply(f, gr, a)`: `f` runs with `gr` as its receiver, as `f.call(gr, …a)` does (FIX-285).
    const applied = mayBeReflectApply(callee, ctx) ? argumentAt(node.arguments, 0) : undefined;
    if (applied && applied.type !== "SpreadElement") {
      const target = unwrap(applied);
      const run = {
        position: positionOf(callee.type === "MemberExpression" ? callee.property : callee),
        what: `${sourceName(target) || "a function"} (run by Reflect.apply)`,
      };
      if (runsAnother(target, ctx)) anotherCall(ctx, target, node.arguments.slice(1), run);
      else {
        thisCall(ctx, target, argumentAt(node.arguments, 1), run);
        thisCallOnClass(ctx, target, argumentAt(node.arguments, 1), run);
      }
    }
    // An array method's callback runs with the `this` given after it, however the method is run (FIX-285).
    const callbackRuns = thisArgRuns(node, ctx);
    if (callbackRuns.length > 0) {
      const named = callee.type === "MemberExpression" ? memberName(callee, ctx) : undefined;
      const runSite: Site =
        callee.type === "MemberExpression"
          ? {
              position: positionOf(callee.property),
              what: `${sourceName(callee) || (named ?? `${sourceName(callee.object) || "a value"}[…]`)}()`,
              receiver: callee.object,
            }
          : { position: positionOf(callee), what: `${sourceName(callee) || "a function"}()` };
      for (const run of callbackRuns) {
        const fn = run.fn && unwrap(run.fn);
        thisCall(ctx, fn, run.on ?? "any", runSite);
        if (fn && run.on) thisCallOnClass(ctx, fn, run.on, runSite);
      }
    }
    // A getter or a function a writer of members puts on a value runs on it where its member is read or called,
    // and so does one the script stores on a record under a name it then calls (FIX-285).
    const written = memberWriterTargets(node, ctx);
    const stores = callee.type === "MemberExpression" ? recordStores(ctx) : undefined;
    const storedName = callee.type === "MemberExpression" ? memberName(callee, ctx) : undefined;
    const stored = stores !== undefined && storedName !== undefined && !NEVER_DML_METHODS.has(storedName) && (stores.any || stores.names.has(storedName));
    if (written.length > 0 || stored) {
      const runSite: Site =
        callee.type === "MemberExpression"
          ? { position: positionOf(callee.property), what: `${sourceName(callee) || (storedName ?? "a function")}()`, receiver: callee.object }
          : { position: positionOf(callee), what: `${sourceName(callee) || "a function"}()` };
      for (const target of written) thisCall(ctx, undefined, target ?? "any", runSite);
      if (stored && callee.type === "MemberExpression") thisCall(ctx, undefined, unwrap(callee.object), runSite);
    }
    if (callee.type === "Identifier") {
      callees.add(callee);
      destructuredCall(ctx, callee, { position: positionOf(callee), what: `${callee.name}() (taken by destructuring)` }, first);
      if (withObjects.length > 0 && unbound(callee, ctx)) {
        withCall(ctx, callee.name, { position: positionOf(callee), what: `${callee.name}() inside with` }, first, node.arguments);
        // FIX-273 review round 2: a key method of a record that may be one of a control's named records, by its bare name.
        if (RECORD_KEY_METHODS.has(callee.name) && withObjects.some((object) => keyOwnerTables(object, ctx).length > 0))
          recordKeyRunTime ??= `the ${callee.name} it calls by its bare name inside with, whose arguments the analyzer does not read`;
      }
      return;
    }
    if (callee.type !== "MemberExpression") return;
    const name = memberName(callee, ctx);
    const site = {
      position: positionOf(callee.property),
      what: `${sourceName(callee) || (name ?? `${sourceName(callee.object) || "a value"}[…]`)}()`,
      receiver: callee.object,
    };
    if (name === undefined) {
      // `gr[m]()`: a method the analyzer cannot name, of a record typed to a listed table.
      recordWrite(ctx, site, opsOfNames(ctx.values.valueOf(callee.property)), typedTables(ctx.values.valueOf(callee.object)));
      computedDrop(ctx, site, callee.object, callee.property, node.arguments);
      if (mayPickProperty(callee.object, callee.property, ctx)) propertyWrite(ctx, site, first, node.arguments.length > 0);
      // A method the analyzer cannot name at all: a name it sees to be listed counts (`gs[level](text)` is an idiom).
      else if (ownsPropertyMethod(callee.object, ctx)) propertyWrite(ctx, site, first, false);
      computedFieldCall(ctx, callee.object, callee.property);
      dynamicUserCall(ctx, callee.object, callee.property, site, first);
      chosenCall(ctx, [callee.object], callee.property, site, argumentsFrom(node.arguments, 0));
      return;
    }
    const callback = ELEMENT_CALLBACKS.has(name) && node.arguments[0] ? unwrap(node.arguments[0]) : undefined;
    if (callback?.type === "MemberExpression" && memberName(callback, ctx) === undefined) {
      // `[name].forEach(u[m], u)`: the method gets each element as its first argument.
      const self = node.arguments[1];
      const on = self && self.type !== "SpreadElement" ? [self, callback.object] : [callback.object];
      chosenCall(ctx, on, callback.property, { position: site.position, what: `${sourceName(callback.object) || "a value"}[…] (run by ${name}())` }, [
        undefined,
      ]);
    }
    if (THIS_METHODS.has(name)) {
      // `var { [m]: f } = u; f.call(u, name, v)`: a method taken under a key the analyzer cannot tell (FIX-111).
      const taken = unwrap(callee.object);
      const binding = taken.type === "Identifier" ? ctx.scopes.resolve(taken) : undefined;
      // `o.f.call(u, name, v)` and `pick(u).call(u, name, v)`, in a script that keeps or returns such a method.
      const isKept =
        unwrap(node.arguments[0] ?? taken).type !== "ThisExpression" &&
        (taken.type === "CallExpression" || (taken.type === "MemberExpression" && memberName(taken, ctx) !== undefined));
      if (node.arguments[0] && (isKept || (binding && destructuredKeys(binding, ctx).includes(undefined)))) {
        const list = node.arguments[1] && unwrap(node.arguments[1]);
        const args = name !== "apply" ? argumentsFrom(node.arguments, 1) : list?.type === "ArrayExpression" ? argumentsFrom(list.elements, 0) : [undefined];
        chosenCall(ctx, [node.arguments[0]], undefined, isKept ? { ...site, keptMethod: taken } : site, args);
      }
      const target = unwrap(callee.object);
      if (runsAnother(target, ctx)) anotherCall(ctx, target, node.arguments, site);
      else {
        thisCall(ctx, target, argumentAt(node.arguments, 0), site);
        thisCallOnClass(ctx, target, argumentAt(node.arguments, 0), site);
      }
      withRun(ctx, node, callee, name);
    }
    if (name === "set" && isGlideProperties(callee.object, ctx)) propertyWrite(ctx, site, first, node.arguments.length > 0);
    if (FIELD_SETTERS.has(name) || QUERY_SETTERS.has(name)) fieldSetterCall(ctx, callee, name, first, node.arguments.length);
    preferenceCall(node, callee, name, ctx);
    recordKeyCall(node.arguments, callee, name, ctx);
    if (!isNeverCallName(name)) return;
    const matches = effectsAt(node, ctx);
    if (matches.length === 0) return;
    const owner = globalName(callee.object, ctx.scopes) ?? aliasedGlobalName(callee.object, ctx.scopes);
    // The wrapper's own write helper writes the record it is given, and does nothing else with it (FIX-273).
    const helped = node.arguments[0];
    if (owner === "A4S" && HELPER_WRITES.has(name) && helped && options.raw !== true && !ctx.values.helperInDoubt()) helperRecords.set(helped, name);
    const receiver = owner === "A4S" ? owner : matches[0]!.receiver;
    writeMatches(ctx, matches, { ...site, what: receiver ? `${receiver}.${name}()` : `${name}()` }, first, [node.arguments[0]], {
      record: owner === "A4S" ? node.arguments[0] : callee.object,
      args: node.arguments,
    });
  };

  /** `gr.deleteMultiple```: a tag is called with the template's parts, so it counts as a call of the method. */
  const visitTagged = (node: TaggedTemplateExpression, ctx: WalkContext): void => {
    detachedRuns(node, ctx);
    if (isTableHelper(node, ctx)) noteTableArgument(node.quasi);
    const helperClass = tableNamingHelper(node, ctx);
    if (helperClass) noteTableNameLiterals(node.quasi, helperClass);
    // A tag gets the template's values as its arguments (B-259 review round 8, FIX-062 review round 3).
    if (node.quasi.expressions.length > 0) calls.push(node);
    handedByName(node, ctx);
    noteCalledName(node.tag, ctx);
    const tag = unwrap(node.tag);
    const first: FirstName = { text: templateText(node) };
    if (tag.type === "Identifier") {
      callees.add(tag);
      const site = { position: positionOf(tag), what: `${tag.name}\`…\`` };
      destructuredCall(ctx, tag, site, first);
      if (withObjects.length > 0 && unbound(tag, ctx)) {
        withCall(ctx, tag.name, site, first);
        // FIX-273 review round 2: a key method by its bare name inside `with`, as a tag.
        if (RECORD_KEY_METHODS.has(tag.name) && withObjects.some((object) => keyOwnerTables(object, ctx).length > 0))
          recordKeyRunTime ??= `the ${tag.name} it runs by its bare name inside with, whose arguments the analyzer does not read`;
      }
      return;
    }
    if (tag.type !== "MemberExpression") return;
    const name = memberName(tag, ctx);
    const site = {
      position: positionOf(tag.property),
      what: `${sourceName(tag) || (name ?? `${sourceName(tag.object) || "a value"}[…]`)}\`…\``,
      receiver: tag.object,
    };
    if (name === undefined) {
      recordWrite(ctx, site, opsOfNames(ctx.values.valueOf(tag.property)), typedTables(ctx.values.valueOf(tag.object)));
      computedFieldCall(ctx, tag.object, tag.property);
      dynamicUserCall(ctx, tag.object, tag.property, site, first);
      if (templateText(node) === undefined) chosenCall(ctx, [tag.object], tag.property, site, [undefined]);
      if (mayPickProperty(tag.object, tag.property, ctx)) propertyWrite(ctx, site, first, true);
      return;
    }
    if (name === "set" && isGlideProperties(tag.object, ctx)) propertyWrite(ctx, site, first, true);
    if (FIELD_SETTERS.has(name) || QUERY_SETTERS.has(name)) fieldSetterCall(ctx, tag, name, first, 1);
    // FIX-273 review round 2: a key method as a tag gets the template's text as its argument (FIX-108); a template
    // with values gives it the list of its strings, which the analyzer does not read as a key.
    if (RECORD_KEY_METHODS.has(name) || name === "parse") {
      if (node.quasi.expressions.length === 0) recordKeyCall([node.quasi], tag, name, ctx);
      else if (name === "parse" || keyOwnerTables(tag.object, ctx).length > 0)
        recordKeyRunTime ??= `the ${name} it runs as the tag of a template with values, which the analyzer does not read as a key`;
    }
    if (!isNeverCallName(name)) return;
    writeMatches(ctx, memberEffects(tag, undefined, ctx), site, first, node.quasi.expressions);
  };

  /** `new GlideMultipleDelete('sys_audit')` and `GlideMultipleDelete`sys_audit``, also through a local alias of the global: only a callee or a tag has its table. */
  const visitGlobal = (node: AnyNode, ctx: WalkContext): void => {
    if (ctx.key !== "callee" && ctx.key !== "tag") return;
    for (const match of effectsAt(node, ctx)) {
      if (match.via !== "global" || match.entry.kind !== "global" || match.entry.tableArg === undefined) continue;
      // The variable the multiple write is made into, whose filters choose its records (FIX-273).
      const made = ctx.parent;
      const holder = ctx.ancestors[ctx.ancestors.length - 2];
      const record =
        holder?.type === "VariableDeclarator" && holder.init === made && holder.id.type === "Identifier"
          ? holder.id
          : holder?.type === "AssignmentExpression" && holder.right === made && holder.operator === "=" && holder.left.type === "Identifier"
            ? holder.left
            : made;
      recordWrite(ctx, { position: positionOf(node), what: match.entry.name, ...(record ? { record } : {}) }, neverGlobalOps(match.entry.name), match.tables);
    }
  };

  /**
   * A write method taken without a call (`var f = gr.deleteMultiple`, `gr.deleteRecord.call(gr)`,
   * `gs.setProperty.call(gs, name, …)`, `gs.setProperty.bind(gs, name)`): it writes where it is
   * called, so it counts here.
   */
  const detached = (node: MemberExpression, ctx: WalkContext): void => {
    const parent = ctx.parent;
    if ((parent?.type === "CallExpression" || parent?.type === "NewExpression") && parent.callee === node) return;
    if (parent?.type === "TaggedTemplateExpression" && parent.tag === node) return;
    const name = memberName(node, ctx);
    if (name === undefined && !isAssignTarget(node, ctx) && mayPickProperty(node.object, node.property, ctx)) {
      const what = `${sourceName(node.object) || "a value"}[…] (taken without a call)`;
      nameSites.push({ position: positionOf(node.property), what, unseen: "taken", name: undefined });
    }
    if (name !== undefined && !isNeverCallName(name)) return;
    const flow = takenFlow(node, ctx);
    // A method by a name the analyzer cannot read counts where its value flows on (review round 1),
    // not where it only escapes (FIX-106 counts a known object's method there).
    if (flow === undefined || (name === undefined && flow === "escaped")) return;
    const site = {
      position: positionOf(node.property),
      what: `${sourceName(node) || (name ?? `${sourceName(node.object) || "a value"}[…]`)} (taken without a call)`,
      receiver: node.object,
    };
    // `.call(this, a, b)` and `.apply(this, [a, b])`: the call's own arguments.
    const call = ctx.ancestors[ctx.ancestors.length - 2];
    const via = parent?.type === "MemberExpression" && parent.object === node ? staticPropertyName(parent) : undefined;
    const args: Array<AnyNode | null | undefined> = [];
    if (call?.type === "CallExpression" && call.callee === parent && (via === "call" || via === "apply" || via === "bind")) {
      if (via !== "apply") args.push(...call.arguments.slice(1));
      else if (call.arguments[1]?.type === "ArrayExpression") args.push(...call.arguments[1].elements);
    }
    // `var f = u[m]`: a GlideUser's method the analyzer cannot name, taken without a call (review round 1).
    if (name === undefined) return dynamicUserCall(ctx, node.object, node.property, site, { node: args[0] ?? undefined });
    const matches = memberEffects(node, undefined, ctx).filter((match) => flow !== "escaped" || match.via === "class");
    // A name the analyzer cannot tell is judged at each call it reads (`detachedRuns`), and here
    // when the method goes where it reads none; so is a drop's table its receiver does not name (FIX-154).
    const drops = matches.some((match) => isTableDrop(match.entry));
    const taken = drops
      ? takenMethod(
          node,
          matches.some((match) => match.via === "class"),
          ctx,
        )
        ? "unseen"
        : "seen"
      : undefined;
    writeMatches(ctx, matches, site, { node: args[0] }, [args[0]], undefined, false, taken);
    const property = matches.filter((match) => match.entry.rule === "WRITE-PROPERTY");
    const typed = property.some((match) => match.via === "class");
    if (property.length > 0 && takenMethod(node, typed, ctx)) nameSites.push({ ...site, unseen: "taken", name: undefined });
  };

  /** `var { deleteMultiple: d } = gr;`: a write method of the record, taken by destructuring; also a method of the update set's calls (B-259). */
  const destructured = (node: ObjectPattern, ctx: WalkContext): void => {
    // A property-write method: judged at each call of its variable, and where that is used otherwise.
    for (const property of node.properties) {
      if (property.type !== "Property") continue;
      const keys = property.computed ? ctx.values.valueOf(property.key).map((v) => (v.kind === "Str" ? v.value : undefined)) : [propertyKey(property, ctx)];
      const method = keys.find((key) => key !== undefined && PROPERTY_METHODS.has(key) && (!UNTYPED_PROPERTY_METHODS.has(key) || namesProperties(ctx)));
      if (method === undefined) continue;
      const target = property.value.type === "AssignmentPattern" ? property.value.left : property.value;
      const site = { position: positionOf(property), what: `${method} (destructured)` };
      const binding = target.type === "Identifier" ? ctx.scopes.resolve(target) : undefined;
      if (binding) takenInto.set(binding, method);
      else if (target.type === "MemberExpression") nameSites.push({ ...site, unseen: "taken", name: undefined });
    }
    // A key destructured from a value that may be a namespace or the global object, also in a
    // nested pattern, holds that namespace's member: on any use (review round 3).
    if (patternSourceLike(node, ctx)) {
      for (const property of node.properties) {
        const key = propertyKey(property, ctx);
        const hit = namespaceMemberHit(key);
        if (hit) report(ctx, hit.row.rule, neverClassMessage(`${key} (destructured)`, hit), positionOf(property));
      }
    } else {
      // Any other value's class-word member, in any case (FIX-110): a name the pattern binds holds
      // it, and its uses decide; a nested pattern or a member it is written to takes it where the
      // walk does not follow it, which counts unless the value holds no class.
      const top = patternTop(node, ctx);
      for (const property of node.properties) {
        const key = propertyKey(property, ctx);
        if (property.type === "Property" && key !== undefined) {
          const target = property.value.type === "AssignmentPattern" ? property.value.left : property.value;
          const hit = target.type === "Identifier" ? undefined : namespaceMemberHit(key);
          const exempt = top.source !== undefined && (top.nested ? holdsNoClass(top.source, ctx) : receiverExempt(top.source, key, ctx));
          if (hit && !exempt) {
            report(ctx, hit.row.rule, neverClassMessage(`${key} (destructured)`, hit), positionOf(property));
            continue;
          }
        }
        noteClassWordRead(undefined, `${key} (destructured)`, key, positionOf(property), ctx);
      }
    }
    const parent = ctx.parent;
    const source =
      parent?.type === "VariableDeclarator" && parent.id === node
        ? parent.init
        : parent?.type === "AssignmentExpression" && parent.left === node
          ? parent.right
          : undefined;
    if (!source) return;
    const values = ctx.values.valueOf(source);
    // A key method taken by destructuring, or every method by a rest element or a key the analyzer cannot read, from any
    // record (review round 3): its arguments go unread (FIX-273 review round 2). From a value the analyzer cannot type,
    // a key method counts where its variable is called.
    const keyOwner = recordKeyRunTime === undefined ? keyMethodOwner(source, ctx) : undefined;
    if (keyOwner === "record") {
      for (const property of node.properties) {
        const key = property.type === "Property" ? propertyKey(property, ctx) : undefined;
        if (key === undefined || RECORD_KEY_METHODS.has(key)) {
          recordKeyRunTime ??= `${key === undefined ? "a method by a key the analyzer cannot read" : `the ${key}`} it takes by destructuring, whose arguments the analyzer does not read`;
          break;
        }
      }
    } else if (keyOwner === "untyped") {
      for (const property of node.properties) {
        if (property.type !== "Property" || !RECORD_KEY_METHODS.has(propertyKey(property, ctx) ?? "")) continue;
        const target = property.value.type === "AssignmentPattern" ? property.value.left : property.value;
        const binding = target.type === "Identifier" ? ctx.scopes.resolve(target) : undefined;
        if (binding) recordKeyHeld.push(binding);
      }
    }
    const tables = recordTables(values);
    for (const property of node.properties) {
      if (property.type !== "Property") {
        // `var { ...rest } = us`: every method of the object, by names the analyzer cannot tell.
        callReference(ctx, source, undefined, { position: positionOf(property), what: "a rest element (destructured)", receiver: source });
        continue;
      }
      const key = property.computed
        ? ctx.values.stringOf(property.key)
        : property.key.type === "Identifier"
          ? property.key.name
          : property.key.type === "Literal"
            ? String(property.key.value)
            : undefined;
      const site = { position: positionOf(property), what: `${key ?? "a member"} (destructured)`, receiver: source };
      callReference(ctx, source, key, site);
      // A preference method taken by destructuring writes a name the analyzer does not follow; so
      // may a GlideUser's method whose name the analyzer cannot tell (review round 1).
      if (
        ((key === "setPreference" || key === "savePreference") && values.some((v) => isUserValue(v) || isUntyped(v))) ||
        (key === undefined && values.some(isUserValue))
      ) {
        preferenceWrite(ctx, site, { node: undefined });
      }
      if (key === undefined || !Object.hasOwn(METHOD_OPS, key) || tables.length === 0) continue;
      recordWrite(ctx, site, METHOD_OPS[key]!, tables);
    }
  };

  /** `x.name = v` on a record that may be a user preference (B-259): the name it gets; a field the analyzer cannot name may be the name. */
  const preferenceAssignment = (node: MemberExpression, name: string | undefined, values: readonly AbstractValue[], ctx: WalkContext): void => {
    if (!mayBePreference(values)) return;
    if (name !== undefined && normalizeNeverName(name) !== PREFERENCE_NAME_FIELD) return;
    markNamed(node.object, ctx, true);
    const parent = ctx.parent;
    if (name === undefined) preferenceRunTime ??= "given a field the analyzer cannot name";
    else if (parent?.type === "AssignmentExpression" && parent.left === node && parent.operator === "=") notePreferenceName(parent.right, ctx);
    else preferenceRunTime ??= "given a name the analyzer cannot resolve";
  };

  // ---------------------------------------------------------------------------------------
  // FIX-273: a record of a control's named records' tables chosen by a key the script reads at run
  // time or by a part of a name, which the script's text does not name (FIX-154 reads its text).

  /**
   * The tables of a control's named records a value may be a record of (FIX-273): a GlideRecord or a
   * GlideQuery of such a table, or of one the analyzer cannot resolve (null), a GlideMultipleUpdate
   * or GlideMultipleDelete, whose table the value does not keep (null), and a value it cannot type
   * (null, also an element's owner); none when the value is none of them.
   */
  const controlTables = (values: readonly AbstractValue[]): Array<string | null> => {
    const out = new Set<string | null>();
    for (const v of values) {
      if (v.kind === "GR" || v.kind === "GQ") {
        if (v.table === null) out.add(null);
        else if (isNeverRecordTable(v.table)) out.add(v.table);
      } else if (isUntyped(v) || (v.kind === "Class" && Object.hasOwn(GLOBAL_OPS, stripGlobal(v.name)))) out.add(null);
    }
    return [...out];
  };

  /**
   * True for the run's parameter of a `--file` (`A4S.params.<name>`, also trimmed where `trim` is
   * the platform's own, or a variable whose every write is one), where the script cannot change
   * what `A4S.params` gives (params-trust.ts): `before()` reads the sys_ids of the file, and the
   * records matcher its names (FIX-154). Only a --file the run gives, read whole, whose text is
   * neither blank nor a `javascript:` value (review round 5). None with `--raw`, which posts no
   * `A4S.params`, nor where the run's files are not known.
   */
  const isParamsKey = (value: AnyNode | null | undefined, ctx: WalkContext, depth = 0): boolean => {
    if (!value || value.type === "SpreadElement" || depth > 8 || options.raw === true || !trustOf(ctx).params) return false;
    const node = unwrap(value);
    if (node.type === "CallExpression" && node.arguments.length === 0 && node.callee.type === "MemberExpression") {
      return staticPropertyName(node.callee) === "trim" && paramsTrust(ctx).trim && isParamsKey(node.callee.object, ctx, depth + 1);
    }
    // `A4S.params.<name>` read whole, of a --file the run gives, whose text is a key (review round 5): not one the run does
    // not give (read from `Object.prototype`), not a member of one (`String.prototype`'s), not blank, not `javascript:`.
    if (node.type === "MemberExpression") {
      const name = globalName(node, ctx.scopes) ?? "";
      const key = name.startsWith("A4S.params.") ? name.slice("A4S.params.".length) : undefined;
      const text = key !== undefined && !key.includes(".") && options.files && Object.hasOwn(options.files, key) ? options.files[key] : undefined;
      return text !== undefined && text.trim() !== "" && !spellsJavascript(text);
    }
    if (node.type !== "Identifier") return false;
    const binding = ctx.scopes.resolve(node);
    if (!binding || binding.kind === "implicit" || binding.definitions.length === 0) return false;
    return binding.definitions.every((d) => (d.kind === "init" || (d.kind === "assign" && d.operator === "=")) && isParamsKey(d.value, ctx, depth + 1));
  };

  /** The name of the run's parameter a `--file` key is (`A4S.params.<name>`, through `.trim()` and plain variables); undefined when it may be another. */
  const paramsName = (value: AnyNode | null | undefined, ctx: WalkContext, depth = 0): string | undefined => {
    if (!value || value.type === "SpreadElement" || depth > 8) return undefined;
    const node = unwrap(value);
    if (node.type === "CallExpression" && node.callee.type === "MemberExpression") return paramsName(node.callee.object, ctx, depth + 1);
    if (node.type === "MemberExpression") {
      const name = globalName(node, ctx.scopes) ?? "";
      return name.startsWith("A4S.params.") && !name.slice("A4S.params.".length).includes(".") ? name.slice("A4S.params.".length) : undefined;
    }
    if (node.type !== "Identifier") return undefined;
    const binding = ctx.scopes.resolve(node);
    const names = new Set((binding?.definitions ?? []).map((d) => paramsName(d.value, ctx, depth + 1)));
    return names.size === 1 ? [...names][0] : undefined;
  };

  /**
   * A key the script gives a record that may be one of a control's named records (FIX-273): a
   * literal is known (its name the records matcher reads, a sys_id `before()`), and so is a
   * `--file`'s parameter; anything else is read at run time, another record's sys_id too (review
   * round 5), and a `javascript:` value the instance evaluates.
   */
  const noteRecordKey = (value: AnyNode | null | undefined, ctx: WalkContext, how: string): void => {
    if (!value || value.type === "SpreadElement") {
      recordKeyRunTime ??= `${how}, a value the analyzer cannot read`;
      return;
    }
    // A list of keys (GlideQuery's `where(f, 'IN', [a, b])`): each of them.
    if (value.type === "ArrayExpression") {
      for (const element of value.elements) noteRecordKey(element, ctx, how);
      return;
    }
    const texts = stringsOf(value, ctx);
    if (texts !== undefined) {
      if (texts.some(spellsJavascript)) recordKeyRunTime ??= `${how}, a javascript: value the instance evaluates`;
      recordKeyTexts.push(...texts);
      return;
    }
    if (isParamsKey(value, ctx)) {
      paramsKeys.add(value);
      return;
    }
    recordKeyRunTime ??= how;
  };

  /** The key terms of an encoded query on such a record (FIX-273): a part of a key, a text search, or a value the instance evaluates. */
  const noteRecordQueryText = (text: string, tables: ReadonlyArray<string | null>): void => {
    const reason = recordQueryReason(text, tables);
    if (reason?.kind === "part") recordKeyPart ??= reason.why;
    else if (reason?.kind === "runTime") recordKeyRunTime ??= reason.why;
  };

  /** An encoded query the script gives such a record (FIX-273): each text it may be, or one read at run time; a `--file`'s, its own way. */
  const noteRecordQuery = (arg: AnyNode | null | undefined, ctx: WalkContext, tables: ReadonlyArray<string | null>): void => {
    const texts = arg && arg.type !== "SpreadElement" ? stringsOf(arg, ctx) : undefined;
    if (texts !== undefined) {
      recordKeyTexts.push(...texts);
      for (const text of texts) noteRecordQueryText(text, tables);
      return;
    }
    // A --file's encoded query: its sys_ids before() reads, its names the records matcher, and its
    // parts here, from the file's text (every file's, where the analyzer cannot tell which).
    if (!isParamsKey(arg, ctx)) {
      recordKeyRunTime ??= "an encoded query the analyzer cannot read";
      return;
    }
    const name = paramsName(arg, ctx);
    const fileTexts = name !== undefined ? (Object.hasOwn(options.files ?? {}, name) ? [options.files![name]!] : []) : files;
    for (const text of fileTexts) noteRecordQueryText(text.trim(), tables);
  };

  /**
   * The keys a call gives a record that may be one of a control's named records (FIX-273): a load
   * (`get(sys_id)`, `get(field, value)`), a filter (`addQuery`, `addOrCondition`, GlideQuery's
   * `where`, `orWhere`), an encoded query, a field set (`setValue`, `setDisplayValue`, an element's
   * setter, `setNewGuidValue`, `applyTemplate`) and a GlideQuery write's object. A field the
   * analyzer cannot name may be a key; an operator but `=` and `IN` on a key selects by a part of
   * it (`neverRecordKeyOperator`).
   */
  const recordKeyCall = (args: CallExpression["arguments"], member: MemberExpression, name: string, ctx: WalkContext): void => {
    // `GlideQuery.parse(table, query)`: a GlideQuery of that table, chosen by that encoded query (review round 1).
    if (name === "parse" && args.length >= 2) {
      const owner = globalName(member.object, ctx.scopes) ?? aliasedGlobalName(member.object, ctx.scopes);
      if (owner !== "GlideQuery" && owner !== "global.GlideQuery") return;
      const named = stringsOf(args[0], ctx);
      const parsed = named === undefined ? [null] : named.filter((table) => isNeverRecordTable(table));
      if (parsed.length > 0) noteRecordQuery(args[1], ctx, parsed);
      return;
    }
    const values = ctx.values.valueOf(member.object);
    const tables = controlTables(values);
    const text = (i: number): string | undefined => {
      const arg = args[i];
      return arg && arg.type !== "SpreadElement" ? ctx.values.stringOf(arg) : undefined;
    };
    /** Whether the field argument `i` is a key of the record's tables; undefined when the analyzer cannot name it. */
    const keyAt = (i: number): boolean | undefined => {
      const field = text(i);
      return field === undefined ? undefined : tables.some((table) => isNeverRecordKey(table, field));
    };
    // A record the value model types (not only a value it cannot type): what a sys_id load, a template or a new sys_id is of.
    const typed = values.some((v) => (v.kind === "GR" || v.kind === "GQ") && (v.table === null || isNeverRecordTable(v.table)));
    /** A text search on the field argument `i`, which may match a part of a name, in any case (review round 1). */
    const searched = (i: number): boolean => {
      const field = text(i);
      if (field === undefined || !isNeverTextSearchField(field)) return false;
      recordKeyPart ??= `a text search (${field.trim()}), which may match a part of a name`;
      return true;
    };
    if (tables.length > 0) {
      if (name === "get" && args.length === 1) {
        if (typed) noteRecordKey(args[0], ctx, "the sys_id it loads it by");
        return;
      }
      if ((name === "get" || name === "setValue" || name === "setDisplayValue") && args.length >= 2) {
        if (name === "get" && searched(0)) return;
        const key = keyAt(0);
        if (key === undefined) recordKeyRunTime ??= "a field the analyzer cannot name";
        else if (key) noteRecordKey(args[1], ctx, name === "get" ? `the ${text(0)} it loads it by` : `the ${text(0)} it gives it`);
        return;
      }
      if ((RECORD_KEY_FILTERS.has(name) || QUERY_RUNS.has(name)) && args.length >= 2) {
        if (searched(0)) return;
        const key = keyAt(0);
        if (key === false) return;
        if (key === undefined) {
          recordKeyRunTime ??= "a filter on a field the analyzer cannot name";
          return;
        }
        const op = args.length >= 3 ? text(1) : "=";
        if (op === undefined) recordKeyRunTime ??= `a filter on its ${text(0)} whose operator the analyzer cannot resolve`;
        else if (neverRecordKeyOperator(op) === "part") recordKeyPart ??= `a filter on its ${text(0)} with the operator ${op.trim()}`;
        else if (neverRecordKeyOperator(op) === "whole") noteRecordKey(args[args.length - 1], ctx, `the ${text(0)} it selects it by`);
        return;
      }
      // `addNotNullQuery(f)` is `f ISNOTEMPTY`, `addNullQuery(f)` is `f ISEMPTY`, as GlideQuery's `whereNotNull` and `whereNull` are (review round 1).
      const emptiness = NEVER_NULL_FILTERS.get(name);
      if (emptiness !== undefined && args.length >= 1) {
        if (searched(0)) return;
        const key = keyAt(0);
        if (key === undefined) recordKeyRunTime ??= "a filter on a field the analyzer cannot name";
        else if (key && neverRecordKeyOperator(emptiness) === "part") recordKeyPart ??= `a filter on its ${text(0)} with ${name} (${emptiness})`;
        return;
      }
      if (((name === "addQuery" || QUERY_RUNS.has(name)) && args.length === 1) || ENCODED_QUERY_METHODS.has(name)) {
        noteRecordQuery(args[0], ctx, tables);
        return;
      }
      if (name === "applyTemplate" && typed) {
        recordKeyRunTime ??= "the fields a template gives it, which the analyzer cannot read";
        return;
      }
      if (name === "setNewGuidValue" && typed) {
        noteRecordKey(args[0], ctx, "the sys_id it gives it");
        return;
      }
      if (GLIDE_QUERY_WRITES.has(name) && values.some((v) => v.kind === "GQ")) {
        noteRecordObject(args[0], ctx, tables);
        return;
      }
    }
    // An element's setter: `m.group.setValue(v)`, `m.getElement('group').setDisplayValue(v)`.
    if ((name === "setValue" || name === "setDisplayValue") && args.length === 1) {
      for (const v of values) {
        if (v.kind !== "Element" || v.path.length !== 1 || (v.table !== null && !isNeverRecordTable(v.table))) continue;
        if (isNeverRecordKey(v.table, v.path[0]!)) noteRecordKey(args[0], ctx, `the ${v.path[0]} it gives it`);
      }
    }
  };

  /** The keys a GlideQuery write's object gives such a record (FIX-273); an object the analyzer cannot read may give any. */
  const noteRecordObject = (arg: AnyNode | null | undefined, ctx: WalkContext, tables: ReadonlyArray<string | null>): void => {
    const object = arg && arg.type !== "SpreadElement" ? unwrap(arg) : undefined;
    if (object?.type !== "ObjectExpression") {
      recordKeyRunTime ??= "the fields of an object the analyzer cannot read";
      return;
    }
    for (const property of object.properties) {
      if (property.type === "SpreadElement") {
        recordKeyRunTime ??= "the fields of an object the analyzer cannot read";
        continue;
      }
      const key = propertyKey(property, ctx);
      if (key === undefined) recordKeyRunTime ??= "a field the analyzer cannot name";
      else if (tables.some((table) => isNeverRecordKey(table, key))) noteRecordKey(property.value, ctx, `the ${key} it gives it`);
    }
  };

  /** `m.group = v` on a record that may be one of a control's named records (FIX-273): the key it gets. */
  const recordKeyAssignment = (node: MemberExpression, name: string | undefined, values: readonly AbstractValue[], ctx: WalkContext): void => {
    const tables = controlTables(values);
    if (tables.length === 0) return;
    if (name === undefined) {
      if (values.some((v) => v.kind === "GR" || v.kind === "GQ")) recordKeyRunTime ??= "a field the analyzer cannot name";
      return;
    }
    if (!tables.some((table) => isNeverRecordKey(table, name))) return;
    const parent = ctx.parent;
    if (parent?.type === "AssignmentExpression" && parent.left === node && parent.operator === "=") noteRecordKey(parent.right, ctx, `the ${name} it gives it`);
    else recordKeyRunTime ??= `the ${name} it gives it, by a value the analyzer cannot resolve`;
  };

  // ---------------------------------------------------------------------------------------
  // FIX-273's step 4 as a closed list (review round 5, the lead's calls of 01:55 and 02:10,
  // 2026-12-18): a record of a table of a control's named records is pinned only in one of the
  // forms below, each proved whole; anything else is unpinned, and refused whatever the flags.
  //  1. A GlideRecord or GlideRecordSecure the script chooses: declared once by a statement of its
  //     own, `var g = new GlideRecord('<table>')` with a literal table, never written again; chosen
  //     by one statement, `g.get(v)`, `g.get('<key>', v)`, `g.addQuery('<key>', v)`,
  //     `g.addQuery('<key>', '=', v)` or `g.addEncodedQuery('<key>=<value>^…')` of `=` terms only,
  //     or by the test of `if (g.get(…))`; `<key>` a plain field (no dot) of the table's keys, `v` a
  //     string literal or a --file's key. Its writes (`update`, `deleteRecord`, `updateMultiple`,
  //     `deleteMultiple`, the wrapper's `A4S.mustUpdate`) stand straight after the choice in its
  //     block, or straight inside the `if (g.get(…))` that is the choice, or inside an
  //     `if (g.next())` or `while (g.next())` that follows the run, `g.query();`, straight after
  //     the choice: only expression statements, declarations and empty ones between.
  //  2. A GlideMultipleUpdate or GlideMultipleDelete, the same with `addQuery` or `addEncodedQuery`
  //     and `execute()` straight after.
  //  4. A record only filled in and inserted: declared as in 1, no choice, run or other write;
  //     each insert (`insert()`, `A4S.mustInsert`) straight after the declaration in its block.
  //     Its keys are judged where they are set (`noteRecordKey`).
  //  5. A run of a scheduled job whose record form 1 pins, the run standing as one of its writes.
  // Each: every use of the variable in the function that declares it, a member's (a listed
  // method, a field set, a field read as a value) or the helper's or the run's argument; for one
  // of the top level, no `this`, `globalThis` or other `global` that may reach it. Script-wide:
  // no `with`, no direct `eval`, no member set or defined by a name the forms rely on, and no
  // record class's prototype named (`pinMethodsInDoubt`). A GlideQuery, a record the wrapper's
  // `A4S.table()` makes and a record made where it is written are off the list.

  /** The parent of each node of the program, and whether its global object may reach a top-level name: read once, where a pin is judged. */
  let programIndex: { parents: Map<AnyNode, AnyNode>; globalAny: boolean; globalNames: Set<string> } | undefined;
  const indexOf = (ctx: FinishContext): NonNullable<typeof programIndex> => {
    if (programIndex) return programIndex;
    const index = { parents: new Map<AnyNode, AnyNode>(), globalAny: false, globalNames: new Set<string>() };
    const stack: AnyNode[] = [ctx.program];
    while (stack.length > 0) {
      const at = stack.pop()!;
      for (const { node: child } of childrenOf(at)) {
        index.parents.set(child, at);
        stack.push(child);
        if (child.type === "ThisExpression" || (child.type === "MemberExpression" && staticPropertyName(child) === "__parent__")) index.globalAny = true;
        else if (child.type === "Identifier" && (child.name === "global" || child.name === "globalThis") && !ctx.scopes.resolve(child)) {
          // A property's name (`o.global`, `{ global: 1 }`) is no reference; `global.<name>` reaches that name; anything else, any.
          if (at.type === "MemberExpression" && !at.computed && at.property === child) continue;
          if (at.type === "Property" && !at.computed && !at.shorthand && at.key === child) continue;
          if (child.name === "global" && at.type === "MemberExpression" && at.object === child && !at.computed && at.property.type === "Identifier")
            index.globalNames.add(at.property.name);
          else index.globalAny = true;
        }
      }
    }
    return (programIndex = index);
  };
  const parentIn = (node: AnyNode, ctx: FinishContext): AnyNode | undefined => indexOf(ctx).parents.get(node);

  /** The innermost statement a node stands in. */
  const statementOf = (node: AnyNode, ctx: FinishContext): AnyNode | undefined => {
    for (let at: AnyNode | undefined = node; at; at = parentIn(at, ctx)) if (/(?:Statement|Declaration)$/.test(at.type)) return at;
    return undefined;
  };
  /** Where a statement stands in a list of statements (a program's, a block's, a switch case's). */
  const placeOf = (statement: AnyNode, ctx: FinishContext): { holder: AnyNode; list: readonly AnyNode[]; index: number } | undefined => {
    const holder = parentIn(statement, ctx);
    const list = holder && statementList(holder);
    const index = list ? statementAt(holder!, list).get(statement) : undefined;
    return index === undefined ? undefined : { holder: holder!, list: list!, index };
  };
  /** The statements of a list strictly between two indexes run straight on: expression statements, declarations and empty ones. */
  const straightBetween = (list: readonly AnyNode[], from: number, to: number): boolean =>
    list.slice(from + 1, to).every((s) => s.type === "ExpressionStatement" || s.type === "VariableDeclaration" || s.type === "EmptyStatement");
  /** A statement is a body, or stands in the body's block with only straight statements before it. */
  const straightIn = (body: AnyNode, statement: AnyNode, ctx: FinishContext): boolean => {
    if (statement === body) return true;
    const place = placeOf(statement, ctx);
    return body.type === "BlockStatement" && place?.holder === body && straightBetween(place.list, -1, place.index);
  };
  /** A string literal, or a template with no substitution: its text. */
  const literalText = (node: AnyNode | undefined): string | undefined => {
    const at = node && unwrap(node);
    if (at?.type === "Literal" && typeof at.value === "string") return at.value;
    return at?.type === "TemplateLiteral" && at.expressions.length === 0 ? (at.quasis[0]?.value.cooked ?? undefined) : undefined;
  };
  /**
   * A member of a listed form's record read as a value that cannot hold the element (FIX-273
   * review round 5): an operand of an operator, a test, a template's substitution, or the object of
   * an element's `toString()`, `getValue()` or `getDisplayValue()`.
   */
  const readAsValue = (member: AnyNode, ctx: FinishContext): boolean => {
    let child = member;
    let parent = parentIn(child, ctx);
    while (parent && (parent.type === "ParenthesizedExpression" || parent.type === "ChainExpression")) parent = parentIn((child = parent), ctx);
    if (!parent) return false;
    switch (parent.type) {
      case "BinaryExpression":
        return parent.operator !== "in" && parent.operator !== "instanceof";
      case "UnaryExpression":
        return parent.operator !== "delete";
      case "TemplateLiteral":
        return parentIn(parent, ctx)?.type !== "TaggedTemplateExpression";
      case "IfStatement":
      case "WhileStatement":
      case "DoWhileStatement":
      case "ForStatement":
      case "ConditionalExpression":
        return parent.test === child;
      case "MemberExpression": {
        const call = parentIn(parent, ctx);
        return (
          parent.object === child && call?.type === "CallExpression" && call.callee === parent && LISTED_ELEMENT_READS.has(staticPropertyName(parent) ?? "")
        );
      }
      default:
        return false;
    }
  };

  /** Why no record of the script is pinned, script-wide (FIX-273 review rounds 4 and 5). */
  const pinDoubt = (ctx: FinishContext): string | undefined => {
    if (withSeen) return "a with block, inside which any name may be the record's";
    if (pinMethodsInDoubt !== undefined) return pinMethodsInDoubt;
    if (calls.some((call) => isDirectEval(call, ctx.scopes))) return "a direct eval, whose code may reach the record";
    // A record class or the global object's data the script may replace (FIX-110's records), by its own code or by the
    // script of one of its javascript: values, which runs when its query runs, or by text built at run time continuing one
    // (FIX-156): no record's class or method is then the platform's for certain (the merge of FIX-156 onto FIX-273).
    return walked !== undefined && !trustOf(walked).records ? "a record class the script or its values' scripts may replace" : undefined;
  };

  interface ListedForm {
    /** Why no listed form takes the variable's record; undefined where one does. */
    why?: string;
    /** The form selects a record (1, 2, 5), or inserts one (4). */
    chosen: boolean;
    /** Its literal table, normalised. */
    table?: string;
  }
  /** Each variable's listed form, read once. */
  const listedForms = new Map<Binding, ListedForm>();
  const listedForm = (binding: Binding, ctx: FinishContext): ListedForm => {
    let form = listedForms.get(binding);
    if (!form) listedForms.set(binding, (form = readListedForm(binding, ctx)));
    return form;
  };
  const readListedForm = (binding: Binding, ctx: FinishContext): ListedForm => {
    const off = (why: string): ListedForm => ({ why, chosen: false });
    const definition = binding.definitions[0];
    if (
      binding.kind === "implicit" ||
      binding.declarations.length !== 1 ||
      binding.definitions.length !== 1 ||
      definition?.kind !== "init" ||
      !definition.value
    )
      return off("a variable not declared once with its record, or written again");
    const declaration = parentIn(definition.node, ctx);
    const declared = declaration?.type === "VariableDeclaration" ? placeOf(declaration, ctx) : undefined;
    const fn = recordUses.writeAt(definition.node)?.fn;
    if (!declaration || !declared || !fn) return off("a record not declared by a statement of its own");
    const made = unwrap(definition.value);
    const named = made.type === "NewExpression" ? globalName(unwrap(made.callee), ctx.scopes) : undefined;
    const cls = named === undefined ? undefined : stripGlobal(named);
    if (cls === "GlideQuery") return off("a GlideQuery, which no listed form takes");
    if (cls === undefined || !LISTED_CLASSES.has(cls))
      return off("a record not made by new GlideRecord, GlideRecordSecure, GlideMultipleUpdate or GlideMultipleDelete");
    const multiple = MULTIPLE_WRITES.has(cls);
    const tableText = made.type === "NewExpression" && made.arguments.length === 1 ? literalText(made.arguments[0]) : undefined;
    if (tableText === undefined) return off("a record of a table that is no literal");
    const table = normalizeNeverName(tableText);
    if ((binding.scope.kind === "program" || binding.scope.kind === "global") && (indexOf(ctx).globalAny || indexOf(ctx).globalNames.has(binding.name)))
      return off("a variable of the top level, which this, global or globalThis may reach");

    let choice: MemberUse | undefined;
    let run: MemberUse | undefined;
    const nexts: MemberUse[] = [];
    /** The nodes of its writes: a write method's call, a record handed to the wrapper's helper or a job's run. */
    const selects: AnyNode[] = [];
    const inserts: AnyNode[] = [];
    let makes = false;
    let multiples = false;
    for (const use of recordUses.membersOf(binding)) {
      const name = use.name;
      if (use.fn !== fn) return off("a use of the record in another function than the one that declares it");
      if (name === undefined) return off("a member of the record by a name the analyzer cannot read");
      if (use.assigned) {
        if (normalizeNeverName(name) === "sys_id") return off("its sys_id, set");
        continue;
      }
      if (!use.call) {
        if (!readAsValue(use.member, ctx)) return off(`its ${name}, used other than as a value`);
        continue;
      }
      const args = use.call.arguments;
      if (multiple ? !LISTED_MULTIPLE_METHODS.has(name) : !LISTED_RECORD_METHODS.has(name)) return off(`its ${name}, which no listed form takes`);
      if (LISTED_CHOICES.has(name)) {
        if (choice) return off("a second filter or load of the record");
        choice = use;
      } else if (name === "query") {
        if (run || args.length > 0) return off("a second run of its query, or a run given a filter");
        run = use;
      } else if (name === "next") nexts.push(use);
      else if (name === "insert") inserts.push(use.call);
      else if (name === "initialize" || name === "newRecord") makes = true;
      else if (LISTED_WRITES.has(name)) {
        selects.push(use.call);
        if (name === "updateMultiple" || name === "deleteMultiple") multiples = true;
      } else if (name === "setValue" || name === "setDisplayValue") {
        const field = literalText(args[0]) ?? (args[0] && args[0].type !== "SpreadElement" ? ctx.values.stringOf(args[0]) : undefined);
        if (field === undefined || normalizeNeverName(field) === "sys_id") return off("its sys_id, or a field the analyzer cannot name, set");
      }
    }
    for (const node of recordUses.escapesOf(binding)) {
      const helper = helperRecords.get(node);
      if (helper === "mustInsert") inserts.push(node);
      else if (helper === "mustUpdate" || jobRuns.some((site) => site.record === node)) selects.push(node);
      else return off("a record handed to code the analyzer does not follow");
    }

    // Form 4: a record only filled in and inserted, each insert straight after its declaration.
    if (!choice) {
      if (multiple || run || nexts.length > 0 || selects.length > 0) return off("a write that selects records with no choice by a literal or a --file's key");
      for (const node of inserts) {
        const statement = statementOf(node, ctx);
        const place = statement && placeOf(statement, ctx);
        if (!place || place.holder !== declared.holder || place.index <= declared.index || !straightBetween(declared.list, declared.index, place.index))
          return off("an insert that does not follow the record's declaration straight, in its block");
      }
      return { chosen: false, table };
    }
    if (inserts.length > 0 || makes) return off("an insert or a new record of a record it chooses");

    // Forms 1, 2 and 5: the choice, by a plain key of the table and a literal or a --file's key.
    const args = choice.call!.arguments;
    // A value is a literal or a --file's key, neither blank (review round 5) nor a `javascript:` value.
    const value = (arg: AnyNode | undefined): boolean => {
      const text = literalText(arg);
      return text !== undefined ? text.trim() !== "" && !spellsJavascript(text) : arg !== undefined && paramsKeys.has(arg);
    };
    // A key is a field of the table's keys as the platform spells it; on a table whose row joins two references (or a
    // trigger), only its sys_id: one of the two leaves the other free (review round 5).
    const joins = neverRecordOtherKeys(table).length > 1;
    const key = (arg: AnyNode | undefined): boolean => {
      const field = literalText(arg);
      return field !== undefined && PLAIN_FIELD.test(field) && (joins ? field === "sys_id" : isNeverRecordKey(table, field) && !isNeverTextSearchField(field));
    };
    // A one-argument `get` may fall back to the display field where no record has that sys_id: on a table whose row joins
    // two keys (a trigger's name), the other stays free, so there it is no choice (review round 6).
    const chosenBy =
      choice.name === "get"
        ? args.length === 1
          ? !joins && value(args[0])
          : args.length === 2 && key(args[0]) && value(args[1])
        : choice.name === "addQuery"
          ? (args.length === 2 || (args.length === 3 && literalText(args[1]) === "=")) && key(args[0]) && value(args[args.length - 1])
          : args.length === 1 && literalText(args[0]) !== undefined && listedEncodedQuery(literalText(args[0])!, table);
    if (!chosenBy)
      return off(
        `a choice by ${choice.name} that is no listed one: a key of the table, its sys_id on a join of two references, by =, and a literal or a --file's key, not blank`,
      );
    // `get` loads one record; a multiple write acts on the query, which `get` leaves (review round 5).
    if (choice.name === "get" && multiples) return off("a multiple write after a get, which acts on a query the get does not filter");
    const chosen = statementOf(choice.call!, ctx);
    const ifGet = chosen?.type === "IfStatement" && choice.name === "get" && unwrap(chosen.test) === choice.call;
    const at = chosen && placeOf(chosen, ctx);
    if (!chosen || !at || !(ifGet || (chosen.type === "ExpressionStatement" && unwrap(chosen.expression) === choice.call)))
      return off("a choice that is not a statement of its own in a block, nor for get the test of an if");
    if (declaration.end > chosen.start) return off("a choice before the record's declaration");
    let ran: { index: number } | undefined;
    if (run) {
      const statement = statementOf(run.call!, ctx);
      const place = statement && placeOf(statement, ctx);
      if (
        choice.name === "get" ||
        statement?.type !== "ExpressionStatement" ||
        unwrap(statement.expression) !== run.call ||
        !place ||
        place.holder !== at.holder ||
        place.index <= at.index ||
        !straightBetween(at.list, at.index, place.index)
      )
        return off("a run of its query that is not a statement straight after its choice, in its block");
      ran = place;
    }
    if (nexts.some((next) => !ran || !run || next.member.start < run.call!.end)) return off("a call of next before the run of its query");
    for (const node of selects) {
      const statement = statementOf(node, ctx);
      if (!statement) return off("a write the analyzer cannot place");
      if (ifGet) {
        if (chosen.type === "IfStatement" && straightIn(chosen.consequent, statement, ctx)) continue;
        return off("a write outside the if on get that chooses its record, or not straight inside it");
      }
      const place = placeOf(statement, ctx);
      if (place && place.holder === at.holder && place.index > at.index && straightBetween(at.list, at.index, place.index)) continue;
      // Inside the `if (g.next())` or `while (g.next())` that follows the run straight.
      const holder = parentIn(statement, ctx);
      const body = holder?.type === "BlockStatement" ? holder : statement;
      const loop = parentIn(body, ctx);
      const test =
        loop?.type === "IfStatement" && loop.consequent === body ? loop.test : loop?.type === "WhileStatement" && loop.body === body ? loop.test : undefined;
      const testedAt = test && loop ? placeOf(loop, ctx) : undefined;
      if (
        ran &&
        test &&
        testedAt &&
        nexts.some((next) => next.call === unwrap(test)) &&
        straightIn(body, statement, ctx) &&
        testedAt.holder === at.holder &&
        testedAt.index > ran.index &&
        straightBetween(at.list, ran.index, testedAt.index)
      )
        continue;
      return off("a write that does not follow its choice straight, in its block, nor stand straight inside the if or while on next after its run");
    }
    return { chosen: true, table };
  };

  /**
   * Why a write of a table of a control's named records may write a record that no literal and no
   * `--file`'s key pins (FIX-273's step 4, the draft control-records-unpinned folded in by the lead's
   * call of 19:30; a closed list since review round 5): undefined where a listed form takes it.
   */
  const unpinnedWhy = (receiver: AnyNode | undefined, table: string | null, ops: readonly NeverOp[], ctx: FinishContext): string | undefined => {
    const doubt = pinDoubt(ctx);
    if (doubt !== undefined) return doubt;
    const node = receiver && unwrap(receiver);
    if (!node) return "a write the analyzer cannot tie to a record";
    if (node.type !== "Identifier")
      return node.type === "CallExpression" || node.type === "NewExpression" || node.type === "TaggedTemplateExpression"
        ? "a record or query made or chosen where it is written, which no listed form takes"
        : "a record the analyzer cannot tie to a variable";
    const binding = ctx.scopes.resolve(node);
    if (!binding || binding.kind === "implicit" || binding.definitions.length === 0)
      return "a record the script does not make (a parameter, a global, a value handed in)";
    const form = listedForm(binding, ctx);
    if (form.why !== undefined) return form.why;
    if (table === null || normalizeNeverName(table) !== form.table) return "a record of a table the analyzer cannot name";
    if (ops.some((op) => op !== "insert") !== form.chosen)
      return form.chosen ? "an insert of a record it chooses" : "a write that selects records with no choice by a literal or a --file's key";
    return undefined;
  };

  /**
   * The tables of a control's named records whose records the owner of a member may be (FIX-273):
   * a record's, a query's or a multiple write's (`controlTables`), and a record class's prototype,
   * whose methods any such record has (review round 2). `typed`: only a value the analyzer types as
   * one, not a value it cannot type, for a member by a name it cannot read (`a[i]` is data).
   */
  const keyOwnerTables = (object: AnyNode, ctx: WalkContext, typed = false): Array<string | null> => {
    const owner = unwrap(object);
    if (owner.type === "MemberExpression" && memberName(owner, ctx) === "prototype") {
      const cls = globalName(owner.object, ctx.scopes) ?? aliasedGlobalName(owner.object, ctx.scopes);
      if (cls !== undefined && RECORD_KEY_CLASSES.has(stripGlobal(cls))) return [null];
    }
    const values = ctx.values.valueOf(object);
    return controlTables(typed ? values.filter((v) => !isUntyped(v) || v.kind === "GR" || v.kind === "GQ") : values);
  };

  /**
   * A record, a query, an aggregate or a multiple write of any table, or such a class (FIX-273
   * review rounds 3 and 4); an element, and a value the analyzer cannot type, which may be either
   * (round 5).
   */
  const isRecordLike = (node: AnyNode, ctx: WalkContext): boolean => {
    const values = ctx.values.valueOf(node);
    return (
      values.length === 0 ||
      values.some(
        (v) =>
          v.kind === "GR" || v.kind === "GQ" || v.kind === "Element" || isUntyped(v) || (v.kind === "Class" && Object.hasOwn(GLOBAL_OPS, stripGlobal(v.name))),
      )
    );
  };

  /** A member that may replace a record's methods (`pinMethodsInDoubt`): set by a name the listed forms rely on, or a record class's prototype or a record's own. */
  const notePinMethods = (node: MemberExpression, name: string | undefined, ctx: WalkContext): void => {
    if (pinMethodsInDoubt !== undefined) return;
    if (name !== undefined && PIN_METHODS.has(name) && isAssignTarget(node, ctx)) {
      pinMethodsInDoubt = `a member named ${name} set, which may replace a record's class or a method its pin relies on`;
      return;
    }
    if (name === "prototype") {
      const base = unwrap(node.object);
      const cls = globalName(base, ctx.scopes) ?? aliasedGlobalName(base, ctx.scopes);
      // A platform class's prototype (a record's, an element's, one the analyzer does not know), not an ECMAScript built-in's.
      if (cls !== undefined && (PIN_CLASSES.has(stripGlobal(cls)) || serverGlobal(stripGlobal(cls).split(".")[0]!)?.id !== "ecmascript"))
        pinMethodsInDoubt = `${stripGlobal(cls)}'s prototype named, whose methods the script may replace`;
      else if (base.type === "MemberExpression" && memberName(base, ctx) === "constructor" && isRecordLike(base.object, ctx))
        pinMethodsInDoubt = "a record's prototype named, whose methods the script may replace";
      return;
    }
    if ((name === "__proto__" || name === "constructor") && isRecordLike(node.object, ctx))
      pinMethodsInDoubt = `a record's ${name} named, whose methods the script may replace`;
    else if (name === "toPrimitive" && globalName(unwrap(node.object), ctx.scopes) === "Symbol")
      pinMethodsInDoubt = "Symbol.toPrimitive named, through which the script may change how a record's field reads";
  };

  /** A call that may replace a record's filter methods (`pinMethodsInDoubt`): a record's prototype got, or a member defined by a key method's name. */
  const notePinMethodCall = (node: CallExpression, ctx: WalkContext): void => {
    if (pinMethodsInDoubt !== undefined) return;
    const callee = unwrap(node.callee);
    const first = node.arguments[0];
    if (PROTOTYPE_GETTERS.has(stripGlobal(globalName(callee, ctx.scopes) ?? "")) && first && first.type !== "SpreadElement" && isRecordLike(first, ctx)) {
      pinMethodsInDoubt = "a record's prototype named, whose methods the script may replace";
      return;
    }
    const method = callee.type === "MemberExpression" ? memberName(callee, ctx) : undefined;
    if (method === undefined || !MEMBER_DEFINERS.has(method)) return;
    for (const argument of node.arguments) {
      if (argument.type === "SpreadElement") continue;
      const names =
        argument.type === "ObjectExpression"
          ? argument.properties.flatMap((p) =>
              p.type !== "Property" ? [] : !p.computed && p.key.type === "Identifier" ? [p.key.name] : p.key.type === "Literal" ? [String(p.key.value)] : [],
            )
          : (stringsOf(argument, ctx) ?? []);
      const hit = names.find((n) => PIN_METHODS.has(n));
      if (hit !== undefined) {
        pinMethodsInDoubt = `a member named ${hit} defined, which may replace a record's class or a method its pin relies on`;
        return;
      }
    }
  };

  /**
   * Whether the owner of a key method may be a record, whose methods every record shares (FIX-273
   * review round 3): `record` for a record, a query, an aggregate or a multiple write of any table,
   * a record class's prototype, or a record's own (`r.constructor.prototype`,
   * `Object.getPrototypeOf(r)`, `r.__proto__`); `untyped` for a value the analyzer cannot type;
   * undefined for any other (a literal object's `query`, a string's `match`).
   */
  const keyMethodOwner = (object: AnyNode, ctx: WalkContext): "record" | "untyped" | undefined => {
    const recordLike = (node: AnyNode): boolean => isRecordLike(node, ctx);
    const owner = unwrap(object);
    if (owner.type === "MemberExpression") {
      const member = memberName(owner, ctx);
      if (member === "prototype") {
        const base = unwrap(owner.object);
        const cls = globalName(base, ctx.scopes) ?? aliasedGlobalName(base, ctx.scopes);
        if (cls !== undefined && RECORD_KEY_CLASSES.has(stripGlobal(cls))) return "record";
        if (base.type === "MemberExpression" && memberName(base, ctx) === "constructor" && recordLike(base.object)) return "record";
      }
      if (member === "__proto__" && recordLike(owner.object)) return "record";
    }
    if (owner.type === "CallExpression" && owner.arguments[0] && owner.arguments[0].type !== "SpreadElement") {
      const fn = stripGlobal(globalName(unwrap(owner.callee), ctx.scopes) ?? "");
      if ((fn === "Object.getPrototypeOf" || fn === "Reflect.getPrototypeOf") && recordLike(owner.arguments[0])) return "record";
    }
    if (recordLike(object)) return "record";
    return ctx.values.valueOf(object).some(isUntyped) ? "untyped" : undefined;
  };

  /**
   * Where a member's value goes, past the expressions that give it on whole: a conditional's branch,
   * `||` and `??`, the right of `&&`, a sequence's last, brackets (FIX-273 review round 3). `called`
   * as a callee, a tag or through `call`, `apply` or `bind`; `handed` as a call's argument, but a
   * log call's of the member itself, which only prints it; `kept` returned or stored where the walk
   * does not follow it (an object's or an array's element, another object's member); `held` the
   * variable it is taken into.
   */
  const memberFlow = (node: MemberExpression, ctx: WalkContext): { how?: "called" | "handed" | "kept"; held?: Binding } => {
    const ancestors = ctx.ancestors;
    let top: AnyNode = node;
    let i = ancestors.length - 1;
    for (; i >= 0; i--) {
      const a = ancestors[i]!;
      const passes =
        a.type === "ChainExpression" ||
        a.type === "ParenthesizedExpression" ||
        (a.type === "ConditionalExpression" && a.test !== top) ||
        (a.type === "LogicalExpression" && (a.operator !== "&&" || a.right === top)) ||
        (a.type === "SequenceExpression" && a.expressions[a.expressions.length - 1] === top);
      if (!passes) break;
      top = a;
    }
    const parent = ancestors[i];
    switch (parent?.type) {
      case "CallExpression":
      case "NewExpression":
        if (parent.callee === top) return { how: "called" };
        return parent.arguments.includes(top as never) && !(top === node && printedArgument(node, ctx)) ? { how: "handed" } : {};
      case "TaggedTemplateExpression":
        return parent.tag === top ? { how: "called" } : {};
      case "MemberExpression":
        return parent.object === top && THIS_METHODS.has(memberName(parent, ctx) ?? "") ? { how: "called" } : {};
      case "ReturnStatement":
      case "ArrayExpression":
        return { how: "kept" };
      case "ArrowFunctionExpression":
        return parent.body === top ? { how: "kept" } : {};
      case "Property":
        return parent.value === top ? { how: "kept" } : {};
      case "VariableDeclarator":
        return parent.init === top && parent.id.type === "Identifier" ? { held: ctx.binding(parent.id) } : {};
      case "AssignmentExpression":
        if (parent.right !== top) return {};
        if (parent.left.type === "MemberExpression") return { how: "kept" };
        return parent.left.type === "Identifier" ? { held: ctx.binding(parent.left) } : {};
      default:
        return {};
    }
  };

  /** A member taken into a variable: a key method if the variable is called (FIX-273 review rounds 2 and 3). */
  const recordKeyHeld: Binding[] = [];

  /**
   * A key method taken where the walk reads no call of it (FIX-273 review round 2): through `call`,
   * `apply` or `bind`, into a variable or an object, given to `Reflect.apply` or to any other call,
   * and `GlideQuery.parse` so. Every record shares its methods, so it may run on a control's named
   * record whatever it is taken from (review round 3): a record, a query, an aggregate or a multiple
   * write of any table, a record class's prototype or a record's own, and a value the analyzer
   * cannot type where it is called, handed on, stored, or held in a variable that is called. A
   * member by a name the analyzer cannot read counts on such a record called directly, and on any
   * record called otherwise, handed on or held in a variable that is called. Its arguments go
   * unread, so it may choose any record: a key read at run time.
   */
  const recordKeyTaken = (node: MemberExpression, name: string | undefined, ctx: WalkContext): void => {
    if (recordKeyRunTime !== undefined || isAssignTarget(node, ctx)) return;
    if (name !== undefined && !RECORD_KEY_METHODS.has(name) && name !== "parse") return;
    const called = isCalledMember(node, ctx);
    let child: AnyNode = node;
    let at = ctx.ancestors.length - 1;
    while (at >= 0 && (ctx.ancestors[at]!.type === "ChainExpression" || ctx.ancestors[at]!.type === "ParenthesizedExpression")) child = ctx.ancestors[at--]!;
    const outer = ctx.ancestors[at];
    const direct =
      called && ((outer?.type === "CallExpression" && outer.callee === child) || (outer?.type === "TaggedTemplateExpression" && outer.tag === child));
    // A call or a tag by its name is read where it is made (recordKeyCall, the tag's visitor).
    if (name !== undefined && direct) return;
    // A member read only for its type (`typeof r.queryNoDomain === 'function'`) cannot run.
    if (outer?.type === "UnaryExpression" && outer.operator === "typeof") return;
    if (name === "parse") {
      const owner = globalName(node.object, ctx.scopes) ?? aliasedGlobalName(node.object, ctx.scopes);
      if (owner === "GlideQuery" || owner === "global.GlideQuery")
        recordKeyRunTime ??= "GlideQuery.parse, taken without a call, whose query the analyzer does not read";
      return;
    }
    const flow = memberFlow(node, ctx);
    if (name !== undefined) {
      const owner = keyMethodOwner(node.object, ctx);
      if (owner === "record" || (owner === "untyped" && (called || flow.how !== undefined))) {
        recordKeyRunTime ??= `the ${name} it takes without a call, whose arguments the analyzer does not read`;
        return;
      }
      // A value the analyzer cannot type, read for its key method's name without a call: that method if its variable is called.
      if (owner === "untyped" && flow.held) recordKeyHeld.push(flow.held);
      return;
    }
    if (direct) {
      if (keyOwnerTables(node.object, ctx, true).length > 0) recordKeyRunTime ??= "a method the analyzer cannot name, whose arguments it does not read";
      return;
    }
    if (keyMethodOwner(node.object, ctx) !== "record") return;
    if (called || flow.how === "called" || flow.how === "handed") {
      recordKeyRunTime ??= "a method the analyzer cannot name, whose arguments it does not read";
      return;
    }
    if (flow.held) recordKeyHeld.push(flow.held);
  };

  /** A member that is, or may be, a method that writes the referenced records, called or taken (B-946 review round 1). */
  const referenceMethod = (node: MemberExpression, name: string | undefined, site: Site, ctx: WalkContext): void => {
    const named = name !== undefined && REFERENCE_METHODS.has(name);
    const chosen = name === undefined && isCalledMember(node, ctx) ? ctx.values.valueOf(node.property) : [];
    const listed = named || chosen.some((v) => v.kind === "Str" && REFERENCE_METHODS.has(v.value));
    if (!listed && !chosen.some((v) => v.kind !== "Str")) return;
    // A prototype's method, or one of a value the analyzer cannot type, may run on any record.
    const records = ctx.values.valueOf(node.object).map((v) => (v.kind === "GR" && !isUntyped(v) ? v.table : null));
    if (!listed && records.every((table) => table === null)) return;
    references.site({
      position: site.position,
      what: site.what,
      tables: listed ? records : records.filter((table) => table !== null),
      ...(listed ? {} : { guessed: true as const }),
    });
  };

  const visitMember = (node: MemberExpression, ctx: WalkContext): void => {
    visitGlobal(node, ctx);
    detached(node, ctx);
    const name = memberName(node, ctx);
    // `global['Glide' + 'Record']`: a class named by a key (FIX-287 review round 2).
    if (node.computed && name !== undefined && NAMED_TABLE_CLASSES.has(name)) touchedClasses.add(name);
    notePinMethods(node, name, ctx);
    recordKeyTaken(node, name, ctx);
    const site = { position: positionOf(node.property), what: memberWhat(node, name, ctx), receiver: node.object };
    callReference(ctx, node.object, name, site);
    referenceMethod(node, name, site, ctx);
    if (name === undefined && node.computed && mayBeMethod(node, ctx)) {
      // A name the analyzer reads as one of some strings (`c ? 'a' : 'b'`): each of them; one it
      // cannot read waits for the script's names (B-259 review round 8).
      const values = ctx.values.valueOf(node.property);
      const texts = values.flatMap((v) => (v.kind === "Str" ? [v.value] : []));
      if (texts.length === values.length) for (const text of new Set(texts)) callReference(ctx, node.object, text, site);
      else {
        const unnamed: UnnamedSite = {
          ...site,
          ...(forInKey(node.property, ctx) ? { forIn: true } : {}),
          ...(isCalledMember(node, ctx) ? { called: true } : {}),
          ...(printedArgument(node, ctx) ? { printed: true } : {}),
        };
        unnamedMembers.push(unnamed);
        const held = unnamed.forIn && !unnamed.called ? heldIn(node, ctx) : undefined;
        if (held) forInHeld.push({ site: unnamed, binding: held });
      }
    }
    classWordReference(node, ctx);
    if (!isAssignTarget(node, ctx)) return;
    const values = ctx.values.valueOf(node.object);
    preferenceAssignment(node, name, values, ctx);
    noteParts(values, [name]);
    references.set(values, name);
    recordKeyAssignment(node, name, values, ctx);
    if (!values.some((v) => isFieldRecord(v) || isFieldElement(v) || isUntyped(v))) return;
    noteField(name);
    for (const value of values) if (isFieldElement(value)) value.path.forEach(noteField);
  };

  /**
   * The parts a string expression spells, in order: a literal, a template, or an outermost `+`
   * tree, whose operands (a template's strings and values) the analyzer reads once each, with no
   * recursion. A known part is its text; a part the analyzer cannot read is null.
   */
  const partsOf = (node: AnyNode, ctx: FinishContext): Array<string | null> => {
    const known = (operand: AnyNode): string | null => {
      const values = ctx.values.valueOf(operand);
      return values.length === 1 && values[0]!.kind === "Str" ? values[0]!.value : null;
    };
    const operands: AnyNode[] = [];
    const stack: AnyNode[] = [node];
    while (stack.length > 0) {
      const next = unwrap(stack.pop()!);
      if (next.type === "BinaryExpression" && next.operator === "+") stack.push(next.right, next.left);
      else operands.push(next);
    }
    const parts: Array<string | null> = [];
    for (const operand of operands) {
      if (operand.type === "TemplateLiteral" && known(operand) === null) {
        operand.quasis.forEach((quasi, i) => {
          parts.push(quasi.value.cooked ?? null);
          const value = operand.expressions[i];
          if (value) parts.push(known(value));
        });
      } else {
        parts.push(known(operand));
      }
    }
    return parts;
  };

  /** The texts of a string expression: each run of known parts, joined (`'a' + 'b' + x` gives `ab`). */
  const runsOf = (parts: ReadonlyArray<string | null>): string[] => {
    const out: string[] = [];
    let run: string | undefined;
    for (const part of parts) {
      if (part !== null) {
        run = (run ?? "") + part;
        continue;
      }
      if (run !== undefined) out.push(run);
      run = undefined;
    }
    if (run !== undefined) out.push(run);
    return out;
  };

  /** The texts of all the script's strings (B-287's check reads them all), and the script around the code. */
  const stringValues = (ctx: FinishContext): string[] => [...strings.flatMap((node) => runsOf(partsOf(node, ctx))), ...surrounding];

  /**
   * The first part of an `extensions` matcher that the script holds, or a --file holds: its names
   * and strings, but the literal spelling of a platform class's table argument where the script
   * cannot have put its own class in that class's place (a table's name is none of its fields;
   * review round 2), and the script around a value's script; the text scan's test (FIX-287 review
   * round 1), read once. The class is the platform's where the script names it only to construct
   * it, no string or --file names it, and the script may have replaced no record class (FIX-110's
   * {@link DataTrust.records}: no key it cannot read written on what may be the global object, no
   * writer of members, no `with`).
   */
  let partHeld: string | null | undefined;
  const heldPart = (ctx: FinishContext): string | undefined => {
    if (partHeld === undefined) {
      const trusted = tableNameLiterals.size > 0 && walked !== undefined && trustOf(walked).records;
      // A string that names a class may reach it by a key (`global['GlideRecord'] = …`).
      const spelled = new Set<string>();
      if (trusted) for (const text of [...stringValues(ctx), ...files]) for (const match of text.matchAll(CLASS_WORDS)) spelled.add(match[0]);
      const tableName = (node: AnyNode): boolean => {
        const of = tableNameLiterals.get(node);
        return of !== undefined && trusted && !touchedClasses.has(of) && !spelled.has(of);
      };
      const texts = strings.filter((node) => !tableName(node)).flatMap((node) => runsOf(partsOf(node, ctx)));
      partHeld =
        neverExtensionPartInScript(
          codeNames.map((id) => id.name),
          [...texts, ...surrounding, ...files],
          place,
        ) ?? null;
    }
    return partHeld ?? undefined;
  };

  /**
   * The table arguments as the script spells them (FIX-065): literals, templates and `+` as their
   * parts, the branches of `?:`, `||` and `&&` as a choice, and a variable as the choice of all its
   * values. A variable that grows holds itself: `t += s` is `t` followed by `s`, and `t = s + t` or
   * a template with `t` in it holds `t` where it stands. One only `+=` writes starts with text the
   * analyzer cannot read. So may one read inside a `with` block (the object may hold it), and one the
   * script does not declare (other code may have set it) unless, before any use, a statement gives
   * it a value or a branch its one known value. A default (`function (t = 's')`,
   * `var { t = 's' } = o`) is a value too.
   * Each expression and each binding is read once, with no recursion.
   * With `property` the arguments are names of properties (FIX-048): there a number or a boolean
   * joined to the name is read too (`'x_acme.' + 1`).
   */
  const spelledArguments = (args: readonly AnyNode[], ctx: FinishContext, property = false): SpelledName[] => {
    const defaultsOf = new Map<Binding, AnyNode[]>();
    for (const { left, right } of defaults) {
      const binding = left.type === "Identifier" ? ctx.scopes.resolve(left) : undefined;
      if (!binding) continue;
      const values = defaultsOf.get(binding);
      if (values) values.push(right);
      else defaultsOf.set(binding, [right]);
    }
    const inWith = new Set(withNames.map((id) => ctx.scopes.resolve(id)));
    const started = new Set<Binding>();
    for (const { write, body } of statements) {
      const binding = write.left.type === "Identifier" ? ctx.scopes.resolve(write.left) : undefined;
      if (!binding) continue;
      const [first, second] = binding.references;
      const last = binding.references[binding.references.length - 1]!;
      if (first === write.left && (second === undefined || second.start >= write.end) && last.end <= body.end) started.add(binding);
    }
    const setElsewhere = (binding: Binding): boolean => {
      if (inWith.has(binding)) return true;
      if (binding.kind !== "implicit" || started.has(binding)) return false;
      const [first, ...others] = binding.definitions;
      // Its one value is known, and nothing above it reads the variable.
      return others.length > 0 || first?.value === undefined || binding.references[0] !== first.target || partsOf(first.value, ctx).includes(null);
    };
    const made = new Map<object, SpelledName>();
    const todo: Array<() => void> = [];
    const spelled = (key: object, name: SpelledName, fill: () => void): SpelledName => {
      made.set(key, name);
      todo.push(fill);
      return name;
    };
    const join = (key: object, operands: () => SpelledName[]): SpelledName => {
      const parts: SpelledName[] = [];
      return spelled(key, { kind: "join", parts }, () => {
        for (const operand of operands()) parts.push(operand);
      });
    };
    const choice = (key: object, names: () => SpelledName[]): SpelledName => {
      const of: SpelledName[] = [];
      return spelled(key, { kind: "choice", of }, () => {
        for (const name of names()) of.push(name);
      });
    };
    const variable = (binding: Binding): SpelledName =>
      choice(binding, () => {
        const names = binding.definitions.map((definition): SpelledName => {
          if (definition.value) return nameOf(definition.value);
          const write = definition.node;
          if (definition.kind !== "compound" || definition.operator !== "+=" || write.type !== "AssignmentExpression") return UNKNOWN_NAME;
          return nameOf(write);
        });
        names.push(...(defaultsOf.get(binding) ?? []).map(nameOf));
        if (setElsewhere(binding) || binding.definitions.every((definition) => definition.operator === "+=")) names.push(UNKNOWN_NAME);
        return names;
      });
    const nameOf = (expression: AnyNode): SpelledName => {
      const node = unwrap(expression);
      const key = node.type === "Identifier" ? ctx.scopes.resolve(node) : node;
      if (key === undefined) return UNKNOWN_NAME;
      const known = made.get(key);
      if (known) return known;
      switch (node.type) {
        case "Literal":
          if (property && (typeof node.value === "number" || typeof node.value === "boolean")) return textName(String(node.value));
          return typeof node.value === "string" ? textName(node.value) : UNKNOWN_NAME;
        case "Identifier":
          return variable(key as Binding);
        case "TemplateLiteral":
          return join(node, () =>
            node.quasis.flatMap((quasi, i) => {
              const text = typeof quasi.value.cooked === "string" ? textName(quasi.value.cooked) : UNKNOWN_NAME;
              const value = node.expressions[i];
              return value ? [text, nameOf(value)] : [text];
            }),
          );
        case "BinaryExpression":
          if (node.operator !== "+") return UNKNOWN_NAME;
          return join(node, () => {
            const operands: SpelledName[] = [];
            const stack: AnyNode[] = [node];
            while (stack.length > 0) {
              const next = unwrap(stack.pop()!);
              if (next.type === "BinaryExpression" && next.operator === "+") stack.push(next.right, next.left);
              else operands.push(nameOf(next));
            }
            return operands;
          });
        case "ConditionalExpression":
          return choice(node, () => [nameOf(node.consequent), nameOf(node.alternate)]);
        case "LogicalExpression":
          return choice(node, () => [nameOf(node.left), nameOf(node.right)]);
        case "SequenceExpression":
          return choice(node, () => [nameOf(node.expressions[node.expressions.length - 1]!)]);
        case "AssignmentExpression": {
          const { left, right, operator } = node;
          if (operator === "=") return choice(node, () => [nameOf(right)]);
          if (operator === "+=") return join(node, () => [left.type === "Identifier" ? nameOf(left) : UNKNOWN_NAME, nameOf(right)]);
          if (operator === "||=" || operator === "&&=" || operator === "??=")
            return choice(node, () => [left.type === "Identifier" ? nameOf(left) : UNKNOWN_NAME, nameOf(right)]);
          return UNKNOWN_NAME;
        }
        default:
          return UNKNOWN_NAME;
      }
    };
    const names = args.map(nameOf);
    while (todo.length > 0) todo.pop()!();
    return names;
  };

  /**
   * Judges the writes whose property the walk did not see to be listed (FIX-048): a name is fine when
   * it is known and not a listed one, or when its known parts rule out every listed one. A
   * `sys_properties` record's row is fine when property-rows.ts ties it to such names.
   */
  const judgeNames = (ctx: FinishContext, rows: PropertyRows, rowSites: readonly RowSite[]): void => {
    for (const [binding, method] of takenInto) {
      const written = new Set<AnyNode>([...binding.declarations, ...binding.definitions.map((d) => d.target)]);
      const other = binding.references.find((reference) => !written.has(reference) && !callees.has(reference));
      if (other) nameSites.push({ position: positionOf(other), what: `${binding.name} (${method}, taken by destructuring)`, unseen: "taken", name: undefined });
    }
    for (const { call, ...site } of rowSites) {
      const names = call && rows.namesOf(call.record, call.method, call.args);
      if (!names) nameSites.push({ ...site, unseen: "row", name: undefined });
      else for (const name of names) nameSites.push({ ...site, unseen: "row", name });
    }
    const refuse = (site: NameSite, message: string, rule: string): void => {
      const fix = site.unseen === "row" || site.unseen === "table" ? PROPERTY_ROW_FIX : PROPERTY_NAME_FIX;
      report(ctx, rule, message, site.position, "medium", undefined, fix);
    };
    // Names the analyzer reads whole first; the others by their known parts, all in one test.
    const open: NameSite[] = [];
    const args: AnyNode[] = [];
    for (const site of nameSites) {
      const known = site.name && rows.stringsOf(site.name);
      if (!known) {
        open.push(site);
        if (site.name) args.push(site.name);
        continue;
      }
      const hit = known.map((text) => neverPropertyHit(text)).find((found) => found !== undefined);
      if (hit) refuse(site, neverMentionMessage(site.what, hit), hit.row.rule);
    }
    if (open.length === 0) return;
    const spelled = new Map(spelledArguments(args, ctx, true).map((name, i) => [args[i]!, name]));
    const mayBe = propertyNameTest(open.map(({ name }) => (name && !rows.mayChange(name) ? spelled.get(name)! : UNKNOWN_NAME)));
    const answers = new Map<string, readonly boolean[]>();
    open.forEach((site, i) => {
      const hit = neverPropertyMayHit((pattern) => {
        const answer = answers.get(pattern) ?? mayBe(pattern);
        answers.set(pattern, answer);
        return answer[i]!;
      });
      if (hit) refuse(site, neverUnseenPropertyMessage(site.what, site.unseen, hit), hit.row.rule);
    });
  };

  /**
   * True when something but a record this script keeps to itself names `sys_properties`, so that a
   * write whose table the analyzer cannot resolve may be on it (FIX-048): a record handed to other
   * code, a list of tables, a partial name, a `--file`. A script that only reads the table in place
   * names it nowhere else.
   */
  const handsOnProperties = (ctx: FinishContext, rows: PropertyRows): boolean => {
    const isKept = (node: AnyNode): boolean => {
      const mention = tableMentions.get(node);
      return mention !== undefined && (mention.read || (mention.creation !== undefined && rows.isKept(mention.creation)));
    };
    const loose = tableNames(
      ctx,
      tableStrings.filter((node) => !isKept(node)),
      tableArgs.filter((node) => !isKept(node)),
    );
    return loose.sysProperties !== undefined;
  };

  /**
   * What the strings that may name a table name (the v4 rule): the listed tables a whole word of
   * them names (a token that starts with a prefix row's stem counts), and the values of encoded
   * queries; the ones a table argument may spell in parts, some of them known and all of those
   * table-name characters; the ones a `--file` names as the script's strings do; whether they
   * name `sys_properties` that way, and where; and whether the script's strings or table arguments
   * name `sys_user_preference` (B-259).
   */
  const tableNames = (
    ctx: FinishContext,
    stringNodes: readonly AnyNode[] = tableStrings,
    argumentNodes: readonly AnyNode[] = tableArgs,
  ): {
    named: Array<{ hit: NeverHit<NeverTableMatcher>; from: NameSource }>;
    records: Array<{ hit: NeverHit<NeverRecordMatcher>; from: NameSource }>;
    sysProperties?: NameSource;
    userPreferences?: NameSource;
  } => {
    const texts = [...stringNodes.flatMap((node) => runsOf(partsOf(node, ctx))), ...surrounding];
    const roots = spelledArguments(argumentNodes, ctx);
    const maySpell = spelledNameTest(roots);
    // A name known whole is no family's when its `except` takes it (FIX-154).
    const split: SpelledSplit = {
      partly: () => spelledNameTest(roots.filter((root) => root.kind !== "text")),
      whole: roots.flatMap((root) => (root.kind === "text" ? [root.text] : [])),
    };
    for (const root of queryRoots) {
      for (const query of runsOf(partsOf(root, ctx))) {
        for (const group of parseEncodedQuery(query).groups) for (const term of group.terms) if (term.value !== undefined) texts.push(term.value);
      }
    }
    const named: Array<{ hit: NeverHit<NeverTableMatcher>; from: NameSource }> = [];
    const add = (hits: Iterable<NeverHit<NeverTableMatcher>>, from: NameSource): void => {
      for (const hit of hits) if (!named.some((known) => known.hit.matcher === hit.matcher)) named.push({ hit, from });
    };
    add(neverNamesIn(texts, place).tables, "script");
    add(neverSpelledTableHits(maySpell, place, split), "argument");
    add(neverNamesIn(files, place).tables, "file");
    // The tables of a control's named records, for a drop's (FIX-154 review round 1).
    const records: Array<{ hit: NeverHit<NeverRecordMatcher>; from: NameSource }> = [];
    const addRecords = (hits: Iterable<NeverHit<NeverRecordMatcher>>, from: NameSource): void => {
      for (const hit of hits) if (!records.some((known) => known.hit.matcher === hit.matcher)) records.push({ hit, from });
    };
    addRecords(neverRecordTablesNamedIn(texts), "script");
    addRecords(neverSpelledRecordTableHits(maySpell), "argument");
    addRecords(neverRecordTablesNamedIn(files), "file");
    const namesTable = (text: string, table: string): boolean =>
      text
        .toLowerCase()
        .match(/[a-z0-9_]+/g)
        ?.includes(table) === true;
    const namesIt = (text: string): boolean => namesTable(text, "sys_properties");
    const sysProperties = texts.some(namesIt) ? "script" : maySpell("sys_properties") ? "argument" : files.some(namesIt) ? "file" : undefined;
    // A --file that names the table counts as a string of the script does (FIX-154, as FIX-064 for the listed tables).
    const namesPreferences = (text: string): boolean => namesTable(text, NEVER_PREFERENCE_TABLE);
    const userPreferences: NameSource | undefined = texts.some(namesPreferences)
      ? "script"
      : maySpell(NEVER_PREFERENCE_TABLE)
        ? "argument"
        : files.some(namesPreferences)
          ? "file"
          : undefined;
    return { named, records, ...(sysProperties ? { sysProperties } : {}), ...(userPreferences ? { userPreferences } : {}) };
  };

  /** True when `node` is an operand of a `+` around it: only the outermost `+` of a tree is kept. */
  const insidePlus = (ctx: WalkContext): boolean => {
    const ancestors = ctx.ancestors;
    for (let i = ancestors.length - 1; i >= 0; i--) {
      const ancestor = ancestors[i]!;
      if (ancestor.type === "ParenthesizedExpression") continue;
      return ancestor.type === "BinaryExpression" && ancestor.operator === "+";
    }
    return false;
  };

  const rule: WalkRule = {
    name: "never",
    // A member read by reflection is that member (FIX-112).
    reflected: true,
    enter: {
      CallExpression: visitCall,
      NewExpression(node, ctx) {
        if (node.arguments.length > 0) calls.push(node);
        noteCalledName(node.callee, ctx);
        for (const argument of node.arguments) noteEscape(argument, ctx);
        noteArgumentPositions(node, ctx);
        handedByName(node, ctx);
        if (mayCreateRecord(unwrap(node.callee), ctx)) noteTableArgument(node.arguments[0]);
        // A TableUtils's table, which its drops drop, is a table argument too (FIX-154 review round 2).
        else if (ctx.values.valueOf(node).some((v) => v.kind === "Class" && stripGlobal(v.name) === "TableUtils")) noteTableArgument(node.arguments[0]);
        const tableClass = tableClassNamed(unwrap(node.callee), ctx);
        if (tableClass) noteTableNameLiterals(node.arguments[0], tableClass);
      },
      TaggedTemplateExpression: visitTagged,
      Identifier(node, ctx) {
        if (withObjects.length > 0) {
          withNames.push(node);
          // `with (gs) { var f = setProperty; }`: taken by its bare name.
          const called =
            (ctx.parent?.type === "CallExpression" && ctx.key === "callee") || (ctx.parent?.type === "TaggedTemplateExpression" && ctx.key === "tag");
          if (PROPERTY_METHODS.has(node.name) && !called && isVariableName(ctx.parent, ctx.key) && unbound(node, ctx)) {
            if (withObjects.some((object) => mayHoldProperties(object, node.name, ctx)))
              nameSites.push({ position: positionOf(node), what: `${node.name} inside with (taken without a call)`, unseen: "taken", name: undefined });
          }
        }
        identifiers.add(node.name.toLowerCase());
        // `var { updateWithReferences: u } = gr`, or its bare name inside `with`; as a member's name it is visitMember's.
        if (REFERENCE_METHODS.has(node.name) && !(ctx.parent?.type === "MemberExpression" && ctx.key === "property" && !ctx.parent.computed))
          references.site({ position: positionOf(node), what: node.name, tables: [null] });
        codeNames.push(node);
        noteClassName(node, ctx);
        walked ??= ctx;
        if (withObjects.length > 0 && isVariableName(ctx.parent, ctx.key) && unbound(node, ctx) && withObjects.some((object) => mayHoldFields(object, ctx)))
          withValues.add(node);
        visitGlobal(node, ctx);
        classWordReference(node, ctx);
        // A GlideQuery variable narrowed more than once (`q = q.where(…)` twice): what reaches each read of it.
        const binding = isVariableName(ctx.parent, ctx.key) ? ctx.scopes.resolve(node) : undefined;
        if (binding && binding.definitions.length > 1 && ctx.values.bindingValue(binding).some((v) => v.kind === "GQ")) {
          const reaching = reachingDefinitions(node, ctx);
          if (reaching) reachingAt.set(node, reaching);
        }
      },
      MemberExpression: visitMember,
      ObjectPattern: destructured,
      Literal(node, ctx) {
        if (typeof node.value !== "string") return;
        strings.push(node);
        noteString(node, ctx);
      },
      TemplateLiteral(node, ctx) {
        strings.push(node);
        noteString(node, ctx);
      },
      BinaryExpression(node, ctx) {
        if (node.operator !== "+" || insidePlus(ctx)) return;
        strings.push(node);
        noteString(node, ctx);
      },
      AssignmentExpression(node, ctx) {
        storedFunctions(node, node.left, ctx);
        if (node.left.type === "MemberExpression") {
          escapes.push(node.right);
          stored.push({ object: node.left.object, value: node.right });
          const { left } = node;
          notePlaced(node.right, ctx, () => {
            const name = memberName(left, ctx);
            const object = unwrap(left.object);
            return name === undefined && object.type === "Identifier" ? { object: ctx.scopes.resolve(object) } : { name };
          });
          noteEscape(node.right, ctx);
        }
        const [outer, body, statement] = [undefined, undefined, undefined, ...ctx.ancestors].slice(-3);
        if (node.operator === "=" && statement?.type === "ExpressionStatement" && body && (body.type === "Program" || (outer && isFunction(outer)))) {
          statements.push({ write: node, body });
        }
        // `with (record) { create_access = 'x'; }`: a name the script does not bind may be a field.
        if (withObjects.length === 0 || !unbound(node.left, ctx)) return;
        for (const object of withObjects) {
          noteParts(ctx.values.valueOf(object), [(node.left as { name: string }).name]);
          references.set(ctx.values.valueOf(object), (node.left as { name: string }).name);
        }
        if (withObjects.some((object) => mayHoldFields(object, ctx))) noteField((node.left as { name: string }).name);
        // `with (preference) { name = 'sys_update_set'; }` (B-259).
        const left = (node.left as { name: string }).name;
        const records = withObjects.filter((object) => mayBePreference(ctx.values.valueOf(object)));
        if (records.length > 0 && normalizeNeverName(left) === PREFERENCE_NAME_FIELD) {
          if (node.operator === "=") notePreferenceName(node.right, ctx);
          else preferenceRunTime ??= "given a name the analyzer cannot resolve";
          for (const object of records) markNamed(object, ctx, true);
        }
        // `with (member) { group = v; }` on a record that may be one of a control's named records (FIX-273).
        const keyed = withObjects.flatMap((object) => controlTables(ctx.values.valueOf(object))).filter((table) => isNeverRecordKey(table, left));
        if (keyed.length > 0) {
          if (node.operator === "=") noteRecordKey(node.right, ctx, `the ${left} it gives it`);
          else recordKeyRunTime ??= `the ${left} it gives it, by a value the analyzer cannot resolve`;
        }
      },
      AssignmentPattern(node) {
        defaults.push(node);
      },
      ArrayExpression(node, ctx) {
        for (const [index, element] of node.elements.entries()) {
          if (!element) continue;
          escapes.push(element);
          noteEscape(element, ctx);
          notePlaced(element, ctx, () => ({ name: String(index) }));
        }
      },
      ForOfStatement(node, ctx) {
        storedFunctions(node, node.left, ctx);
      },
      ObjectExpression(node, ctx) {
        storedFunctions(node, node, ctx);
        for (const property of node.properties) {
          const value = property.type === "SpreadElement" ? property.argument : property.value;
          escapes.push(value);
          noteEscape(value, ctx);
          if (property.type === "Property") notePlaced(value, ctx, () => ({ name: propertyKey(property, ctx) }));
        }
      },
      ReturnStatement(node, ctx) {
        if (!node.argument) return;
        escapes.push(node.argument);
        returned.push({ fn: ctx.fn.node, value: node.argument });
        notePlaced(node.argument, ctx, () => ({ fn: ctx.fn.node }));
        noteEscape(node.argument, ctx);
      },
      ArrowFunctionExpression(node, ctx) {
        if (!node.expression) return;
        returned.push({ fn: node, value: node.body });
        notePlaced(node.body, ctx, () => ({ fn: node }));
      },
      ThrowStatement(node, ctx) {
        escapes.push(node.argument);
        // A thrown namespace object goes where the walk does not follow it, to a catch (review round 9).
        noteEscape(node.argument, ctx);
      },
      YieldExpression(node) {
        if (node.argument) escapes.push(node.argument);
      },
      WithStatement(node) {
        withObjects.push(node.object);
        withSeen = true;
      },
    },
    leave: {
      WithStatement() {
        withObjects.pop();
      },
    },
    finish(ctx) {
      // FIX-285 review round 3: a record code the analyzer does not see may write (record-escapes.ts) is written by any
      // method: a listed table's row refuses it, a FIX-273 control record's too, and one on a table the analyzer cannot
      // resolve is judged as such a write; a plain hand-off counts as the lead's call of 09:55, 2026-12-18 says.
      for (const escape of recordEscapes({ scopes: ctx.scopes, values: ctx.values, program: ctx.program }, options.raw === true)) {
        const what = `${sourceName(escape.at) || "A record"}, ${escape.how} (code the analyzer does not see may write it by any method),`;
        const site: Site = { position: positionOf(escape.at), what, record: escape.record, confidence: "medium" };
        for (const table of new Set(escape.values.map((v) => ("table" in v ? (v.table ?? null) : null))))
          if (escapeCounts(escape.kind, table === null ? "unnamed" : recordClass([table]))) recordWrite(ctx, site, NEVER_OPS, [table]);
      }
      // The records a write's references name (B-946 review round 1), before the checks that wait for
      // every write and field of the script.
      referencedWrites(ctx);
      // A namespace the script stores, returns or hands where the walk does not follow it, in a
      // script that reads a class-word member from a value the walk cannot type: the member may
      // be that namespace's (review round 7).
      const escape =
        classWordReads.length > 0
          ? namespaceEscapes.find(({ node, ctx: at }) => namespaceObjectLike(node.type === "SpreadElement" ? node.argument : node, at))?.node
          : undefined;
      if (escape !== undefined) {
        const line = positionOf(escape).line;
        for (const read of classWordReads) {
          const what = `${read.what}, read from a value that may hold the namespace the script puts where the analyzer does not follow it (line ${line}),`;
          report(ctx, read.hit.row.rule, neverClassMessage(what, read.hit), read.position);
        }
      }
      // The script's strings, read once, when a check needs them.
      let strings_: string[] | undefined;
      const scriptStrings = (): string[] => (strings_ ??= stringValues(ctx));
      // The listed properties the script's strings spell (B-287's check): read once, when needed.
      let mentioned: Array<{ hit: NeverHit<NeverPropertyMatcher>; from: NameSource }> | undefined;
      const mentions = (): Array<{ hit: NeverHit<NeverPropertyMatcher>; from: NameSource }> => {
        if (mentioned) return mentioned;
        const byMatcher = new Map<string, { hit: NeverHit<NeverPropertyMatcher>; from: NameSource }>();
        const add = (texts: readonly string[], from: NameSource): void => {
          for (const text of texts) {
            for (const hit of neverPropertyMentions(text)) if (!byMatcher.has(hit.matcher.id)) byMatcher.set(hit.matcher.id, { hit, from });
          }
        };
        add(scriptStrings(), "script");
        add(files, "file");
        return (mentioned = [...byMatcher.values()]);
      };
      for (const site of propertySites)
        for (const { hit, from } of mentions()) report(ctx, hit.row.rule, neverMentionMessage(site.what, hit, from), site.position, site.confidence);
      // A write to a table the analyzer cannot resolve (fail closed): the rows of the listed tables
      // the script's strings name, out of the positions that name no table, or a `--file` names; in
      // a script that also names sys_properties, the rows of the listed properties it spells.
      // A function run on a value the analyzer cannot type is a write on a table it cannot resolve where
      // the script hands a record on where the walk does not follow it, or binds a record class's name,
      // so that no record it makes is typed (FIX-285).
      if (untypedRuns.length > 0) {
        const isRecord = (node: AnyNode): boolean =>
          ctx.values.valueOf(node.type === "SpreadElement" ? node.argument : node).some((v) => v.kind === "GR" || v.kind === "GQ");
        const handedOn =
          bindsRecordClass(ctx.scopes) ||
          escapes.some(isRecord) ||
          defaults.some((d) => isRecord(d.right)) ||
          returned.some((r) => isRecord(r.value)) ||
          calls.some((call) => (call.type === "TaggedTemplateExpression" ? call.quasi.expressions : call.arguments).some(isRecord));
        if (handedOn) unresolvedSites.push(...untypedRuns);
      }
      let mayNameProperties = false;
      const names = unresolvedSites.length > 0 ? tableNames(ctx) : undefined;
      if (names) {
        const { named, sysProperties } = names;
        mayNameProperties = sysProperties !== undefined && mentions().length === 0;
        for (const site of unresolvedSites) {
          for (const { hit, from } of named) {
            if (!hit.matcher.ops.some((op) => site.ops.includes(op))) continue;
            // A drop deletes every field (FIX-154): no field decides it.
            if (isFieldMatcher(hit.matcher) && site.dropped !== true) fieldSites.push({ ...site, table: null, hit, from });
            else report(ctx, hit.row.rule, neverUnresolvedMessage(site.what, site.ops, hit, from, site.dropped === true), site.position, "medium");
          }
          // A drop deletes every record of a table of a control's named records the script names, the
          // named ones too (FIX-154 review round 1).
          if (site.dropped === true)
            for (const { hit, from } of names.records) report(ctx, hit.row.rule, neverDropRecordsMessage(site.what, hit, from), site.position, "medium");
          if (!sysProperties) continue;
          for (const { hit, from } of mentions()) {
            const inFiles = sysProperties === "file" || from === "file";
            report(ctx, hit.row.rule, neverUnresolvedPropertyMessage(site.what, hit, inFiles), site.position, "medium");
          }
        }
      }
      // FIX-287: a table the analyzer cannot resolve has a hierarchy the run does not know, whatever the script names.
      for (const site of unresolvedSites) {
        for (const op of site.ops) for (const hit of neverHierarchyUnknownHits(null, op, place)) hierarchySites.push({ ...site, table: null, hit });
      }
      // A drop of a table built in parts and its extensions (review round 3): of every listed table,
      // unless every name its parts may spell starts with the customer's prefix (`'x_acme_' + s`).
      for (const { site, nodes } of extensionDropsOpen) {
        if (spellsCustomerOnly(spelledArguments(nodes, ctx))) continue;
        for (const hit of neverEveryTableHits()) report(ctx, hit.row.rule, neverDropUnknownMessage(site.what, null, hit), site.position, "medium");
      }
      // The named control records (FIX-154): a write of a table that also holds them, a write the
      // analyzer cannot tie to a table and a run of a scheduled job, in a script whose strings or
      // `--file` texts name one of a control's records. Their other records keep their own rules.
      if (recordSites.length + unresolvedSites.length + jobRuns.length > 0) {
        const fromScript = neverRecordMentions(scriptStrings()).map((hit) => ({ hit, from: "script" as NameSource }));
        const fromFiles = neverRecordMentions(files)
          .filter((hit) => !fromScript.some((known) => known.hit.matcher === hit.matcher))
          .map((hit) => ({ hit, from: "file" as NameSource }));
        const mentioned = [...fromScript, ...fromFiles];
        for (const site of mentioned.length > 0 ? recordSites : []) {
          const found = mentioned.find(({ hit }) => hit.matcher === site.hit.matcher);
          if (found)
            report(
              ctx,
              found.hit.row.rule,
              neverRecordMessage(site.what, site.ops, site.table, found.hit, found.from),
              site.position,
              site.confidence,
              site.table,
            );
        }
        for (const site of mentioned.length > 0 ? unresolvedSites : []) {
          for (const { hit, from } of mentioned) {
            if (hit.matcher.ops.some((op) => site.ops.includes(op)))
              report(ctx, hit.row.rule, neverRecordMessage(site.what, site.ops, null, hit, from), site.position, "medium");
          }
        }
        for (const site of mentioned.length > 0 ? jobRuns : []) {
          for (const { hit, from } of mentioned) {
            const table = site.tables.find((t) => t !== null && neverRecordTableHits(t, "update").some((h) => h.matcher === hit.matcher));
            if (table === undefined && !site.tables.includes(null)) continue;
            report(
              ctx,
              hit.row.rule,
              neverRecordMessage(site.what, ["update"], table ?? null, hit, from, true),
              site.position,
              table === undefined ? "medium" : undefined,
            );
          }
        }
      }
      // FIX-273: a control's named record the script chooses by a key it reads at run time (neither
      // a literal nor a --file's parameter) or by a part of a key (any operator but `=` and `IN`): a
      // write of a table of the named records, a write the analyzer cannot tie to a table in a script
      // whose text or a --file names one, and a run of a scheduled job may be of a named record,
      // whatever the script's text names. One the script holds the sys_id of, `before()` reads: the
      // analysis hands it the sys_ids its strings and --file texts may hold.
      if (recordSites.length + unresolvedSites.length + jobRuns.length > 0) {
        if (recordKeyRunTime === undefined && recordKeyHeld.some((binding) => binding.references.some((r) => calledNames.has(r))))
          recordKeyRunTime = "a method the analyzer cannot name, taken into a variable that is called, whose arguments it does not read";
        const keys = neverRecordKeys([...scriptStrings(), ...files, ...recordKeyTexts]);
        const why =
          recordKeyRunTime !== undefined
            ? `by a key it reads at run time (${recordKeyRunTime})`
            : recordKeyPart !== undefined
              ? `by a part of a key (${recordKeyPart})`
              : undefined;
        const chooses =
          why !== undefined
            ? `that chooses such a record ${why}`
            : keys.length > NEVER_RECORD_KEYS_MAX
              ? `whose strings and --file texts hold more sys_ids (${keys.length}) than before() reads (${NEVER_RECORD_KEYS_MAX})`
              : keys.length > 0 && (options.before ?? options.raw !== true) === false
                ? `whose strings or --file texts hold a sys_id (${keys[0]}), on a --raw run, which posts no before() to read which record it is`
                : undefined;
        // Without such a key, a write whose record no listed form chooses (step 4, the draft control-records-unpinned
        // folded in by the lead's call of 19:30, a closed list since review round 5): also one the analyzer cannot tie to a
        // table, in a script whose text or a --file names one of those tables, and a run of a job no listed form chooses.
        const unpinned = (why: string): string => `that does not pin such a record by a literal or a --file's key (${why})`;
        const named = [...neverRecordTablesNamedIn(scriptStrings()), ...neverRecordTablesNamedIn(files)];
        for (const site of recordSites) {
          const how = chooses ?? mapDefined(unpinnedWhy(site.record ?? site.receiver, site.table, site.ops, ctx), unpinned);
          if (how !== undefined)
            report(
              ctx,
              site.hit.row.rule,
              neverRecordKeyMessage(site.what, site.ops, site.table, site.hit, how),
              site.position,
              "medium",
              site.table,
              chooses === undefined ? RECORD_PIN_FIX : undefined,
            );
        }
        for (const site of named.length > 0 ? unresolvedSites : []) {
          const how = chooses ?? unpinned("a write the analyzer cannot tie to a table");
          for (const hit of named)
            if (hit.matcher.ops.some((op) => site.ops.includes(op)))
              report(
                ctx,
                hit.row.rule,
                neverRecordKeyMessage(site.what, site.ops, null, hit, how),
                site.position,
                "medium",
                undefined,
                chooses === undefined ? RECORD_PIN_FIX : undefined,
              );
        }
        for (const site of jobRuns) {
          for (const table of new Set(site.tables)) {
            // A job the analyzer cannot tie to its table is a scheduled job's record all the same.
            const how = chooses ?? mapDefined(unpinnedWhy(site.record, table, ["update"], ctx), unpinned);
            if (how === undefined) continue;
            for (const hit of neverRecordTableHits(table ?? "sysauto_script", "update"))
              report(
                ctx,
                hit.row.rule,
                neverRecordKeyMessage(site.what, ["update"], table, hit, how, true),
                site.position,
                "medium",
                table ?? undefined,
                chooses === undefined ? RECORD_PIN_FIX : undefined,
              );
          }
        }
        if (keys.length > 0 && keys.length <= NEVER_RECORD_KEYS_MAX) sink.recordKeys = keys;
      }
      // The update set's calls on a value the analyzer cannot type (B-259): in a script that names
      // the class, as a whole word of its code or of its strings (fail closed, confidence medium).
      if (untypedCalls.length > 0) {
        const words = new Set(identifiers);
        for (const text of stringValues(ctx)) for (const word of text.toLowerCase().match(/[a-z0-9_$]+/g) ?? []) words.add(word);
        const named = [...callClasses].filter((cls) => words.has(cls.split(".").pop()!));
        for (const site of untypedCalls) {
          for (const cls of named) {
            const hit = neverCallHit(cls, site.method, callPlace);
            if (!hit || !isNamedCall(hit)) continue;
            report(
              ctx,
              hit.row.rule,
              neverCallMessage(site.what, hit, `on a value the analyzer cannot type, in a script that names ${cls}`),
              site.position,
              "medium",
            );
          }
        }
      }
      // A member by a computed name the analyzer cannot read, in a script whose code or strings name
      // a method of a call matcher on every receiver (`setCurrentUpdateSetId`): that call (review
      // round 8), as a computed call is a write of a listed table the script names (B-019). On a
      // `--raw` run, which posts no wrapper to refuse such a read (META-WRAPPER-INTERNAL), the never
      // list cannot be excluded: such a member of a value that may hold a switch method is each of
      // those calls, whatever the script names (FIX-112).
      for (const { site, binding } of forInHeld) if (binding.references.some((r) => calledNames.has(r))) site.called = true;
      if (unnamedMembers.length > 0) {
        const words = new Set(identifiers);
        for (const text of stringValues(ctx)) for (const word of text.toLowerCase().match(/[a-z0-9_$]+/g) ?? []) words.add(word);
        const named = new Map<string, { hit: NeverHit<NeverCallMatcher>; word: string }>();
        for (const word of words) {
          const hit = neverCallHit(undefined, word, callPlace);
          if (hit && !named.has(hit.matcher.id)) named.set(hit.matcher.id, { hit, word });
        }
        for (const site of unnamedMembers) {
          for (const { hit, word } of named.values())
            report(
              ctx,
              hit.row.rule,
              neverCallMessage(site.what, hit, `by a name the analyzer cannot read, in a script that names ${word}`),
              site.position,
              "medium",
            );
          // A for-in key, which names an enumerable member, counts where the member is called, also
          // through a variable it is taken into; a copy of what the loop reads (`this[k] = o[k]`) is
          // judged where it is called by its own name.
          const counted = site.forIn ? site.called === true : options.raw === true && site.printed !== true;
          if (!counted || !mayHoldMethods(site.receiver, ctx)) continue;
          const why = site.forIn
            ? "by a for-in loop's key, which may name any method of what the loop reads"
            : "by a name the analyzer cannot read, on a --raw run, which has no wrapper to refuse it";
          for (const hit of neverEveryReceiverCallHits(callPlace)) {
            if (!named.has(hit.matcher.id)) report(ctx, hit.row.rule, neverCallMessage(site.what, hit, why), site.position, "medium");
          }
        }
      }
      // The operations of a key-management namespace (B-946), read once the script names one.
      if ([...NAMESPACES].some((name) => identifiers.has(name) || scriptStrings().some((text) => text.toLowerCase().includes(name))))
        for (const use of keyManagementUses(
          ctx.program,
          ctx.scopes,
          ctx.values,
          (call) => dataArguments(call, ctx),
          (node) => recordValue(node, ctx),
          (node) => thisIsGlobalObject(node, ctx),
        ))
          report(ctx, use.hit.row.rule, neverNamespaceMessage(use.hit, use.how, use.read), positionOf(use.node), use.read ? undefined : "medium");
      // The name of a method of a call matcher handed to code the analyzer does not see (FIX-112): a
      // function from such code (`lib.getter()(gs, 'setCurrentApplicationId')`) may read that member
      // of what it is given and call it, as a getter read by reflection would, so it counts as that
      // call, also on an object of a class another argument may be.
      for (const call of calls) {
        if (!namedToUnseen(call, ctx)) continue;
        const callee = calleeOf(call);
        const { args } = argumentsOf(call);
        const classes = new Set<string>();
        for (const arg of args) if (arg && arg.type !== "SpreadElement") for (const cls of receiverClasses(arg, ctx).classes) classes.add(cls);
        for (const arg of args) {
          if (!arg || arg.type === "SpreadElement") continue;
          const values = ctx.values.valueOf(arg);
          if (!values.every((v) => v.kind === "Str")) continue;
          for (const name of new Set(values.map((v) => (v as { value: string }).value))) {
            if (!METHOD_NAME.test(name)) continue;
            const hits = new Map<string, NeverHit<NeverCallMatcher>>();
            for (const cls of [undefined, ...classes]) {
              const hit = neverCallHit(cls, name, callPlace);
              if (hit && !hits.has(hit.matcher.id)) hits.set(hit.matcher.id, hit);
            }
            const what = `${sourceName(unwrap(callee)) || "a function"}(…) given '${name}'`;
            for (const hit of hits.values())
              report(
                ctx,
                hit.row.rule,
                neverCallMessage(what, hit, "a name handed to code the analyzer does not see, which may read and call it"),
                positionOf(arg),
                "medium",
              );
          }
        }
      }
      // The user preferences (B-259): a sys_user_preference write (or one of a table the analyzer
      // cannot resolve, in a script that names that table) is refused when a name the script gives
      // such a record is listed, is known only at run time, or when the record it writes is neither
      // selected nor named by a literal name on the write's own path (FIX-111; an update of every
      // preference of a user).
      const preferences: PreferenceSite[] = [...preferenceSites];
      if (names?.userPreferences) for (const site of unresolvedSites) preferences.push({ ...site, unresolved: true });
      if (preferences.length > 0) {
        if (preferenceRunTime === undefined) {
          if (preferenceHandedOver(ctx)) preferenceRunTime = "handed to code the analyzer does not follow, which may give it any name";
        }
        let rows: PreferenceRows | undefined;
        const readRows = (): PreferenceRows => (rows ??= preferenceRows(ctx.program, ctx.scopes, { raw: options.raw }));
        const hits = new Map<string, NeverHit<NeverPreferenceMatcher>>();
        for (const name of preferenceNames) {
          const hit = neverPreferenceHit(name);
          if (hit && !hits.has(hit.pattern)) hits.set(hit.pattern, hit);
        }
        for (const site of preferences) {
          // A --file that names the table counts as the script's strings do (FIX-154, as FIX-064 for tables).
          const how = names?.userPreferences === "file" ? "given a --file that names" : "that names";
          const what = site.unresolved ? `${site.what}, on a table the analyzer cannot determine in a script ${how} ${NEVER_PREFERENCE_TABLE},` : site.what;
          const table = site.unresolved ? undefined : NEVER_PREFERENCE_TABLE;
          for (const hit of hits.values())
            report(ctx, hit.row.rule, neverPreferenceMessage(what, hit), site.position, site.unresolved ? "medium" : site.confidence, table);
          if (hits.size > 0) continue;
          // A filter does not decide the name of a record the script names by a literal and inserts (review round 2).
          const select = site.ops.every((op) => op === "insert") && insertNamedBySet(site, ctx) ? undefined : preferenceSelectRunTime;
          // A drop of the table deletes every preference (FIX-154).
          const dropped = site.dropped === true ? "in a drop of the table, which deletes every preference" : undefined;
          const why = dropped ?? preferenceRunTime ?? select ?? (isTied(site, ctx, readRows) ? undefined : unnamedReason(site.receiver, ctx));
          if (why === undefined) continue;
          for (const hit of neverPreferenceRunTimeHits())
            report(ctx, hit.row.rule, neverPreferenceRunTimeMessage(what, hit, why), site.position, "medium", table);
        }
      }
      if (chosenCalls.length > 0) {
        for (const site of chosenPreferenceCalls(ctx)) {
          const what = `${site.what}, a method the analyzer cannot name of a value that may be a GlideUser,`;
          for (const hit of neverPreferenceRunTimeHits())
            report(ctx, hit.row.rule, neverPreferenceRunTimeMessage(what, hit, "whose name the analyzer cannot resolve"), site.position, "medium");
        }
      }
      // Property writes the analyzer cannot tell from a listed one (FIX-048). A script that spells a
      // listed property had each of its record writes refused above.
      const rowSites = propertySites.length > 0 && mentions().length === 0 ? propertySites : [];
      const mayWriteProperties = mayNameProperties ? unresolvedSites : [];
      if (nameSites.length + takenInto.size + rowSites.length + mayWriteProperties.length > 0) {
        const rows = propertyRows(ctx.program, ctx.scopes, { raw: options.raw });
        if (mayWriteProperties.length > 0 && handsOnProperties(ctx, rows))
          for (const { position, what } of mayWriteProperties) nameSites.push({ position, what, unseen: "table", name: undefined });
        judgeNames(ctx, rows, rowSites);
      }
      /**
       * What the walk could not see set, counted once a check needs the fields: a record of a
       * field-narrowed table handed over or stored, any field; such an element, or a value taken
       * from a helper's parameter that may hold one, its field or any field (review round 2).
       */
      let counted = false;
      const countFields = (): void => {
        if (counted) return;
        counted = true;
        for (const call of calls) {
          if (!unseenCall(call, ctx)) continue;
          for (const arg of argumentsOf(call).args) {
            noteHandedFields(arg, ctx);
            // Another table's record handed over: a field the analyzer cannot name there (FIX-287 review round 1).
            noteParts(
              ctx.values.valueOf(arg.type === "SpreadElement" ? arg.argument : arg).filter((v) => v.kind === "GR" || v.kind === "GQ"),
              [undefined],
            );
          }
        }
        for (const node of escapes) noteHandedFields(node, ctx);
        // A direct `eval` runs code the walk does not see with the script's own variables in reach (review round 3).
        if (calls.some((call) => isDirectEval(call, ctx.scopes))) unnamedField = true;
        if (fieldHoldersOf(ctx).lost) unnamedField = true;
        if (!unnamedField) unnamedField = calls.some((call) => handedOver(call, ctx)) || escapes.some((node) => holdsFieldRecord(node, ctx));
      };
      if (fieldSites.length + hierarchySites.length > 0) countFields();
      sink.dataTrust = () => (walked ? trustOf(walked) : NO_DATA_TRUST);
      // A script without one identifier replaces nothing.
      sink.ownTrust = () => (walked ? ownTrustOf(walked) : { calls: true, json: true, params: true, records: true, globals: true });
      sink.neverFields = {
        names: () => {
          countFields();
          return setFields;
        },
        unnamed: () => {
          countFields();
          return unnamedField;
        },
      };
      for (const site of fieldSites) {
        const matcher = site.hit.matcher;
        const named = neverFieldsTaken(matcher, setFields);
        const unnamed = matcher.fieldNamedAtRunTime === true && unnamedField;
        if (named.length === 0 && !unnamed) continue;
        const sets = [...named, ...(unnamed ? ["a field the analyzer cannot name"] : [])].join(" and ");
        const from = site.from ?? "script";
        const by =
          from === "file"
            ? `that sets ${sets}, ${namedBy(site.hit, from)}`
            : `${namedBy(site.hit, from)} and ${from === "argument" ? "that " : ""}sets ${sets}`;
        // FIX-287: a table the run's knowledge has extend the matcher's own.
        const extended = site.table !== null && site.hit.via !== undefined ? `, which extends ${site.hit.pattern},` : "";
        const where =
          site.table === null ? `a table the analyzer cannot determine, in a script ${by}` : `${site.table}${extended} in a script that sets ${sets}`;
        const message = `${site.what} ${verbOf(site.ops)} ${where}, ${rowWhat(site.hit.row.rule)}: ${LISTED}.`;
        report(ctx, site.hit.row.rule, message, site.position, named.length > 0 && site.table !== null ? site.confidence : "medium");
      }
      // FIX-287: a write of a table whose hierarchy the run does not know counts where the script sets
      // a field whose name holds a part of the matcher's, on a record of that table, of a table the
      // analyzer cannot resolve or on a value it cannot type; or, in a script whose text or a --file
      // holds such a part (the text scan's test), a field the analyzer cannot name there (review
      // round 1). A field named at run time in a script without one is not taken.
      for (const site of hierarchySites) {
        const table = site.table === null ? null : normalizeNeverName(site.table);
        const own = table === null ? [...partFields.values()].flatMap((fields) => [...fields]) : [...(partFields.get(table) ?? [])];
        const named = neverPartsTaken(site.hit.matcher, [...setFields, ...own]);
        const unnamed = named.length === 0 && (unnamedField || (table === null ? unnamedTables.size > 0 : unnamedTables.has(table)));
        const part = unnamed ? heldPart(ctx) : undefined;
        if (named.length === 0 && part === undefined) continue;
        const message = neverHierarchyMessage(site.what, site.ops, site.table, site.hit, named.join(" and "), part);
        report(ctx, site.hit.row.rule, message, site.position, site.table === null || named.length === 0 ? "medium" : site.confidence);
      }
    },
  };
  // The member uses FIX-273 reads, where the shared walk has none to share.
  return options.tracker ? rule : composeRules("never", [recordUses.rule, rule]);
}
