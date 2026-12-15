// The never list in the analyzer (B-019; OD-42 D6, OD-53 I4-U3, OD-66 E6-Q12). Pure: no I/O.
//
// One walk rule reports the rows of the never list (src/never/) that apply outside a frame:
//   - a record write on a listed table, for every table the receiver may be (a literal in any
//     case, joined from literals, in a variable, `global.GlideRecord`, GlideRecordSecure,
//     GlideAggregate, GlideQuery, GlideMultipleUpdate/Delete, `A4S.mustInsert`/`mustUpdate`),
//     also through an alias, `with`, a tagged template (`gr.deleteMultiple```), a write method
//     taken without a call or destructured. The op comes from the write method; a write method
//     the list does not name, a method name the analyzer cannot resolve to one name
//     (`gr[m]()`) and a function run with the record as `this` (`f.call(gr)`) count as every op,
//     on a record typed to a listed table only (an untyped value stays EXEC-DYNAMIC-MEMBER's);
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
//   - a row narrowed to `fields` (NEVER-TABLE-ACCESS): a listed write in a script that sets one
//     of the fields, or a field it cannot name, on such a record, on a record of a table it
//     cannot resolve or on a value it cannot type, or that lets such a record go where it cannot
//     follow it (an argument of code it does not see, an array, an object, a return value).
// The string checks are coarse (a name anywhere in the script but three positions), so they
// never miss a write the walk sees. The policy (prerun.ts) blocks each finding on every profile,
// and no flag or comment lowers it. The analyzer is an accident guard (R-10): a name the script
// spells neither whole nor in part (`join`, `fromCharCode`), code in a string (`eval`,
// evaluators, `new Function`), Java (`Packages`) and a property name it cannot resolve stay with
// the rules that see them (WRITE-UNRESOLVED-TABLE, EXEC-DYNAMIC, EXEC-JAVA, WRITE-PROPERTY, …);
// test/analyzer/bypass.test.js pins them (FIX-048 closes the property names).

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
import { CATALOGUE, effectsAt, knownClass, matchesPattern, memberEffects, serverGlobal, stripGlobal, type EffectMatch } from "../api.js";
import { childrenOf, isFunction, staticPropertyName, type CallNode } from "../ast.js";
import { parseEncodedQuery } from "../encoded-query.js";
import { takenFlow } from "../invocations.js";
import { POLICY_PROPERTY_RULE, type PolicyFinding, type RuleDef } from "../policy/prerun.js";
import type { Binding, ScopeAnalysis } from "../scope.js";
import type { AnalyzeOptions, Confidence, Position } from "../types.js";
import { aliasedGlobalName, globalName, type AbstractValue, type Values } from "../values.js";
import type { FinishContext, WalkContext, WalkRule } from "../walk.js";
import {
  NEVER_LIST,
  NEVER_OPS,
  NEVER_RULES,
  isNeverFieldTable,
  neverNamesIn,
  neverPropertyHit,
  neverPropertyMentions,
  neverSpelledTableHits,
  neverTableHits,
  normalizeNeverName,
  type NeverHit,
  type NeverOp,
  type NeverPropertyMatcher,
  type NeverTableMatcher,
} from "../../never/index.js";
import { UNKNOWN_NAME, spelledNameTest, textName, type SpelledName } from "../spelled.js";

/** The never list's rules, for the policy's rule catalogue: tier X, never lowered by a comment. */
export const NEVER_RULE_DEFS: readonly RuleDef[] = [...NEVER_RULES].map((id) => ({ id, tier: "X" as const, suppressible: false }));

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
};

const rowWhat = (rule: string): string => ROW_WHAT[rule] ?? "a change ai-4-snow never sends";

const LISTED = `it is on ai-4-snow's never list (version ${NEVER_LIST.version}), and no flag unlocks it`;

/** The fix of every never finding. */
export const NEVER_FIX = "Remove this write. If the change is needed, a person makes it in the instance; ai-4-snow never sends it.";

export function verbOf(ops: readonly NeverOp[]): string {
  if (ops.length === 1) return ops[0] === "insert" ? "inserts a record into" : ops[0] === "update" ? "updates records of" : "deletes records of";
  return ops.length === 2 && ops.includes("insert") && ops.includes("update") ? "inserts or updates records of" : "writes records of";
}

/** The list's pattern a name matched, never the name the script built: `the table sys_app`, `a property matching glide.rollback.*`. */
function described(hit: NeverHit): string {
  const kind = "tables" in hit.matcher ? "table" : "property";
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

/** A write to a table the analyzer cannot resolve, in a script that comes to a listed table's name. */
export function neverUnresolvedMessage(what: string, ops: readonly NeverOp[], hit: NeverHit<NeverTableMatcher>, from: NameSource = "script"): string {
  return `${what} ${verbOf(ops)} a table the analyzer cannot determine, in a script ${namedBy(hit, from)}, ${rowWhat(hit.row.rule)}: ${LISTED}.`;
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

// ---------------------------------------------------------------------------------------
// Helpers

/** The write methods the catalogue knows (record writes and property writes): the calls worth a lookup. */
const WRITE_METHODS = CATALOGUE.methods.filter((e) => e.dml || e.rule === "WRITE-PROPERTY");
const isWriteMethodName = (name: string): boolean => WRITE_METHODS.some((e) => matchesPattern(e.method, name));

/** Calls that set fields of the record (or element) they are called on. */
const FIELD_SETTERS: ReadonlySet<string> = new Set(["setValue", "setDisplayValue"]);
/** Calls that set fields named in their argument: an encoded query, or a template's fields. */
const QUERY_SETTERS: ReadonlySet<string> = new Set(["applyEncodedQuery", "applyTemplate"]);
/** Function methods that run (or bind) a function with the value of their first argument as `this`. */
const THIS_METHODS: ReadonlySet<string> = new Set(["call", "apply", "bind"]);
/** The record classes whose prototype's methods are a record's own (`GlideRecord.prototype.deleteMultiple`). */
const RECORD_CLASSES: ReadonlySet<string> = new Set(["GlideRecord", "GlideRecordSecure", "GlideAggregate", "GlideQuery"]);

const unwrap = (node: AnyNode): AnyNode => (node.type === "ChainExpression" || node.type === "ParenthesizedExpression" ? unwrap(node.expression) : node);

const positionOf = (node: AnyNode): Position => ({ line: node.loc!.start.line, column: node.loc!.start.column + 1 });

function memberName(node: MemberExpression, ctx: WalkContext): string | undefined {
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

/** The tables of the records a value may be: GlideRecord-like and GlideQuery values; null for a table not resolved. */
function recordTables(values: readonly AbstractValue[]): Array<string | null> {
  return values.flatMap((v) => (v.kind === "GR" || v.kind === "GQ" ? [v.table] : []));
}

/** The record's tables a call's argument may be, as `A4S.mustInsert(gr)` gets its record. */
const argumentTables = (arg: AnyNode | null | undefined, values: Values): Array<string | null> =>
  arg && arg.type !== "SpreadElement" ? recordTables(values.valueOf(arg)) : [];

/** The listed tables a typed record may be: only those count for `.call(gr)` and `gr[m]()`. */
const typedTables = (values: readonly AbstractValue[]): string[] => recordTables(values).filter((t): t is string => t !== null);

/** `gs`'s logging and message methods: their text names no table. */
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
/** The classes whose first argument is a record's table. */
const TABLE_CLASSES: ReadonlySet<string> = new Set([...RECORD_CLASSES, "GlideMultipleUpdate", "GlideMultipleDelete"]);

/**
 * A record whose fields matter for a row narrowed to fields: one of such a table, or of a table
 * the analyzer cannot resolve, or a GlideMultipleUpdate (its table is not kept).
 */
const isFieldRecord = (v: AbstractValue): boolean =>
  ((v.kind === "GR" || v.kind === "GQ") && (v.table === null || isNeverFieldTable(v.table))) ||
  (v.kind === "Class" && Object.hasOwn(GLOBAL_OPS, stripGlobal(v.name)));

const isFieldElement = (v: AbstractValue): v is Extract<AbstractValue, { kind: "Element" }> =>
  v.kind === "Element" && (v.table === null || isNeverFieldTable(v.table));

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

/** The ops of `target` run with a record as `this`: a method a record has by name counts as that method, anything else as every op. */
export function opsOfThisCall(target: AnyNode, ctx: WalkContext): readonly NeverOp[] {
  if (target.type !== "MemberExpression") return NEVER_OPS;
  const name = memberName(target, ctx);
  const owner = globalName(target.object, ctx.scopes) ?? aliasedGlobalName(target.object, ctx.scopes);
  const ownMethod =
    recordTables(ctx.values.valueOf(target.object)).length > 0 ||
    (owner !== undefined && RECORD_CLASSES.has(stripGlobal(owner).replace(/\.prototype$/, "")) && owner.endsWith(".prototype"));
  if (name === undefined || !ownMethod) return NEVER_OPS;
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

/** A function the script defines: the walk sees its body. */
export function isScriptFunction(callee: AnyNode, scopes: ScopeAnalysis): boolean {
  if (callee.type === "FunctionExpression" || callee.type === "ArrowFunctionExpression") return true;
  if (callee.type !== "Identifier") return false;
  const binding = scopes.resolve(callee);
  if (!binding || binding.definitions.length === 0) return false;
  return binding.definitions.every(
    (d) =>
      d.kind === "function" ||
      ((d.kind === "init" || d.kind === "assign") && (d.value?.type === "FunctionExpression" || d.value?.type === "ArrowFunctionExpression")),
  );
}

/** A member write target: `x.f = …`, `x.f++`, `for (x.f in …)`, `({ a: x.f } = …)`. */
export function isAssignTarget(node: MemberExpression, ctx: WalkContext): boolean {
  const parent = ctx.parent;
  const key = ctx.key;
  if (!parent) return false;
  switch (parent.type) {
    case "AssignmentExpression":
    case "ForInStatement":
    case "ForOfStatement":
      return key === "left";
    case "UpdateExpression":
    case "ArrayPattern":
    case "RestElement":
      return true;
    case "AssignmentPattern":
      return key === "left";
    case "Property":
      return key === "value" && ctx.ancestors[ctx.ancestors.length - 2]?.type === "ObjectPattern";
    default:
      return false;
  }
}

/** The one string a tagged template passes as its first argument, when it has no `${…}`. */
function templateText(node: TaggedTemplateExpression): string | undefined {
  return node.quasi.expressions.length === 0 ? (node.quasi.quasis[0]?.value.cooked ?? undefined) : undefined;
}

// ---------------------------------------------------------------------------------------
// The walk rule

interface Site {
  position: Position;
  what: string;
}

interface WriteSite extends Site {
  ops: readonly NeverOp[];
}

interface FieldSite extends WriteSite {
  /** The table written; null when the analyzer cannot resolve it and the script names the matcher's table. */
  table: string | null;
  hit: NeverHit<NeverTableMatcher>;
  /** With a table the analyzer cannot resolve: how the script comes to the listed name. */
  from?: NameSource;
}

/** What a call passes as the name of a field or a property: one known string, or none it can tell. */
type FirstName = { node: AnyNode | null | undefined } | { text: string | undefined };

/** The never list's rows that apply outside a frame, as one rule of the shared walk. */
export function neverRule(options: Pick<AnalyzeOptions, "files"> = {}): WalkRule {
  /** The `--file` texts, read as strings of the script for a write it cannot tie to a name (FIX-064). */
  const files = Object.values(options.files ?? {});
  const reported = new Set<string>();
  const propertySites: Site[] = [];
  const fieldSites: FieldSite[] = [];
  /** Writes of a record whose table the analyzer cannot resolve. */
  const unresolvedSites: WriteSite[] = [];
  /** Values that go where the analyzer cannot follow them: array elements, object values, values stored in a member, returned values. */
  const escapes: AnyNode[] = [];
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
  /** Default values of parameters and patterns, read with the variables of the table arguments. */
  const defaults: AssignmentPattern[] = [];
  /** The identifiers inside `with` blocks: any of them may be a member of the block's object. */
  const withNames: Identifier[] = [];
  /** The assignments that stand as statements right in the program's or a function's body, with that body. */
  const statements: Array<{ write: AssignmentExpression; body: AnyNode }> = [];
  /** Literals, templates and outermost `+` chains, read only when a check needs the script's strings. */
  const strings: AnyNode[] = [];
  /** Calls with arguments, read only when a script writes a field-narrowed table. */
  const calls: Array<CallExpression | NewExpression> = [];
  /** Field names set on a record of a field-narrowed table, or on a value the analyzer cannot type. */
  const setFields = new Set<string>();
  /** A field set whose name the analyzer cannot tell, or such a record handed to code it does not follow. */
  let unnamedField = false;
  const withObjects: AnyNode[] = [];

  const report = (ctx: WalkContext | FinishContext, rule: string, message: string, position: Position, confidence?: Confidence): void => {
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
      fix: NEVER_FIX,
      never: true,
    };
    if (confidence) finding.confidence = confidence;
    ctx.report(finding);
  };

  const noteField = (name: string | undefined): void => {
    if (name === undefined) unnamedField = true;
    else setFields.add(normalizeNeverName(name));
  };

  /** The one string a call's first argument (or a tag's template) is, if the analyzer can tell. */
  const firstText = (first: FirstName, ctx: WalkContext): string | undefined =>
    "text" in first ? first.text : first.node && first.node.type !== "SpreadElement" ? ctx.values.stringOf(first.node) : undefined;

  /** A record write of `ops` on each of `tables`; rows narrowed to fields, and tables not resolved, wait for the end of the walk. */
  const recordWrite = (ctx: WalkContext, site: Site, ops: readonly NeverOp[], tables: Iterable<string | null>): void => {
    if (ops.length === 0) return;
    for (const table of new Set(tables)) {
      if (table === null) {
        unresolvedSites.push({ ...site, ops });
        continue;
      }
      for (const op of ops) {
        for (const hit of neverTableHits(table, op)) {
          if (hit.matcher.fields) fieldSites.push({ ...site, ops, table, hit });
          else report(ctx, hit.row.rule, neverTableMessage(site.what, ops, table, hit.row.rule), site.position);
        }
      }
      if (normalizeNeverName(table) === "sys_properties") propertySites.push(site);
    }
  };

  /**
   * A property write (`setProperty(name, …)`, `GlideProperties.set(name, …)`): each string the
   * name may be. A name the analyzer cannot resolve stays WRITE-PROPERTY (FIX-048).
   */
  const propertyWrite = (ctx: WalkContext, site: Site, first: FirstName): void => {
    const names =
      "text" in first
        ? first.text === undefined
          ? []
          : [first.text]
        : first.node && first.node.type !== "SpreadElement"
          ? ctx.values.valueOf(first.node).flatMap((v) => (v.kind === "Str" ? [v.value] : []))
          : [];
    for (const name of names) {
      const hit = neverPropertyHit(name);
      if (hit) report(ctx, hit.row.rule, neverPropertyMessage(site.what, hit), site.position);
    }
  };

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
   * The never rows of a call's catalogue matches. `args` are what the method gets: a call's
   * arguments, or a tag's template, whose first argument is the array of its strings.
   */
  const writeMatches = (
    ctx: WalkContext,
    matches: readonly EffectMatch[],
    site: Site,
    first: FirstName,
    records: ReadonlyArray<AnyNode | null | undefined>,
  ): void => {
    for (const match of matches) {
      const entry = match.entry;
      if (entry.kind !== "method") continue;
      // `set(<a listed property>, …)` on a value the analyzer cannot type may be GlideProperties.set, in any script (FIX-063).
      if (match.via === "bare" && UNTYPED_PROPERTY_METHODS.has(entry.method))
        propertyWrite(ctx, { ...site, what: `${site.what} (which may be GlideProperties.set)` }, first);
      if (entry.rule === "WRITE-PROPERTY") propertyWrite(ctx, site, first);
      if (!entry.dml) continue;
      const tables: Array<string | null> = [...match.tables];
      // The wrapper's helpers on an untyped receiver (`api.mustInsert(gr)`): the record is an argument.
      if (entry.class === "A4S") for (const record of records) tables.push(...argumentTables(record, ctx.values));
      if (entry.class === "GlideQuery" && tables.some((t) => t === null || isNeverFieldTable(t))) {
        if ("node" in first) objectFields(first.node && first.node.type !== "SpreadElement" ? first.node : undefined, ctx);
        else unnamedField = true;
      }
      recordWrite(ctx, site, neverMethodOps(entry.method), tables);
    }
  };

  /** `x.setValue(f, v)`, `x.f.setValue(v)`, `x.getElement(f).setValue(v)`, `x.applyEncodedQuery(q)`. */
  const fieldSetterCall = (ctx: WalkContext, member: MemberExpression, name: string, first: FirstName, argCount: number): void => {
    const values = ctx.values.valueOf(member.object);
    const firstName = firstText(first, ctx);
    if (QUERY_SETTERS.has(name)) {
      if (!values.some((v) => isFieldRecord(v) || v.kind === "Unknown")) return;
      if (name === "applyTemplate" || firstName === undefined) {
        unnamedField = true;
        return;
      }
      const query = parseEncodedQuery(firstName);
      if (query.errors.length > 0) unnamedField = true;
      for (const field of query.fields) noteField(field.path[0]);
      return;
    }
    for (const value of values) {
      if (isFieldElement(value)) value.path.forEach(noteField);
      else if (isFieldRecord(value)) noteField(firstName);
      else if (value.kind === "Unknown") {
        // Either a record (`setValue(field, value)`) or an element (`x.f.setValue(value)`): both names count.
        const receiver = unwrap(member.object);
        if (argCount >= 2 || "text" in first) noteField(firstName);
        if (receiver.type === "MemberExpression") noteField(memberName(receiver, ctx));
        else if (receiver.type === "CallExpression" && receiver.callee.type === "MemberExpression" && staticPropertyName(receiver.callee) === "getElement") {
          const arg = receiver.arguments[0];
          noteField(arg && arg.type !== "SpreadElement" ? ctx.values.stringOf(arg) : undefined);
        }
      }
    }
  };

  /** True when a value may be a record of a field-narrowed table (or of a table the analyzer cannot resolve). */
  const holdsFieldRecord = (node: AnyNode, ctx: FinishContext): boolean =>
    ctx.values.valueOf(node.type === "SpreadElement" ? node.argument : node).some((v) => (v.kind === "GR" || v.kind === "GQ") && isFieldRecord(v));

  /**
   * A record of a field-narrowed table passed to code the walk does not see: it may set any
   * field. A container's method (`rows.push(t)`) counts too: the analyzer does not follow what
   * the container is handed to.
   */
  const handedOver = (node: CallExpression | NewExpression, ctx: FinishContext): boolean => {
    const callee = unwrap(node.callee);
    if (isScriptFunction(callee, ctx.scopes)) return false;
    const owner =
      callee.type === "MemberExpression"
        ? (globalName(callee.object, ctx.scopes) ?? aliasedGlobalName(callee.object, ctx.scopes))
        : globalName(callee, ctx.scopes);
    if (owner !== undefined) {
      const root = stripGlobal(owner).split(".")[0]!;
      // The wrapper's helpers and gs take a record without changing its fields, and so do the
      // ECMAScript built-ins other than Object and Reflect (`Object.assign(gr, …)` sets them).
      if (root === "A4S" || root === "gs") return false;
      if (serverGlobal(root)?.id === "ecmascript" && root !== "Object" && root !== "Reflect") return false;
    }
    return node.arguments.some((arg) => holdsFieldRecord(arg, ctx));
  };

  /** A name the script does not bind itself: inside `with`, it may be a member of the object. */
  const unbound = (id: AnyNode, ctx: WalkContext): boolean => {
    if (id.type !== "Identifier") return false;
    const binding = ctx.scopes.resolve(id);
    return !binding || binding.kind === "implicit";
  };

  /** A call (or tag) inside `with (record) { … }` of a name the script does not bind: a method of the record. */
  const withCall = (ctx: WalkContext, name: string, site: Site, first: FirstName): void => {
    for (const object of withObjects) {
      const values = ctx.values.valueOf(object);
      if (Object.hasOwn(METHOD_OPS, name)) recordWrite(ctx, site, METHOD_OPS[name]!, recordTables(values));
      if (name === "setProperty" && (globalName(object, ctx.scopes) === "gs" || values.some((v) => v.kind === "Unknown"))) propertyWrite(ctx, site, first);
      if (FIELD_SETTERS.has(name) && values.some(isFieldRecord)) noteField(firstText(first, ctx));
    }
  };

  /** `GlideProperties.set(name, …)` (also through an alias): a property write, matched here whatever the catalogue holds. */
  const isGlideProperties = (object: AnyNode, ctx: WalkContext): boolean =>
    stripGlobal(globalName(object, ctx.scopes) ?? aliasedGlobalName(object, ctx.scopes) ?? "") === "GlideProperties";

  /**
   * The keys a binding was taken under by destructuring: `var { setProperty: sp } = gs`,
   * `({ set } = x)`, a loop head's, a parameter's or a catch clause's `{ set }`, also inside a rest
   * element (`...[{ set }]`); undefined for a computed key the analyzer cannot resolve.
   */
  const destructuredKeys = (binding: NonNullable<ReturnType<ScopeAnalysis["resolve"]>>, ctx: WalkContext): Array<string | undefined> => {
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
          else if (property.computed) keys.push(ctx.values.stringOf(property.key));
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
    if (binding && destructuredKeys(binding, ctx).some((key) => key === undefined || PROPERTY_METHODS.has(key))) propertyWrite(ctx, site, first);
  };

  /**
   * A function run with a record typed to a listed table as `this` (`f.call(gr)`, `f.apply(gr, a)`,
   * `f.bind(gr)`): a method the record has by name counts as that method, anything else as every
   * op. A literal, `this` or a value the analyzer cannot type counts for nothing here.
   */
  const thisCall = (ctx: WalkContext, node: CallExpression, callee: MemberExpression, site: Site): void => {
    const thisArg = node.arguments[0];
    if (!thisArg || thisArg.type === "SpreadElement") return;
    const records = typedTables(ctx.values.valueOf(thisArg));
    if (records.length > 0) recordWrite(ctx, site, opsOfThisCall(unwrap(callee.object), ctx), records);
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
    if (values.length === 0 || !values.every((v) => v.kind === "GR" || v.kind === "GQ" || v.kind === "Element")) return;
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
    // `ctx.ancestors` copies the stack on each read: read it once.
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

  /** A string of the script: counted for the table check unless its position names no table. */
  const noteString = (node: AnyNode, ctx: WalkContext): void => {
    const at = positionOfString(node, ctx);
    if (!at) tableStrings.push(node);
    else if (at.position === "query") queryRoots.add(at.root);
  };

  /**
   * True when `new <callee>(…)` may create a record, so its first argument is a table argument: a
   * record class, or a class the analyzer does not know (the script's own, an alias, a computed
   * one). A class the catalogue or ECMAScript knows otherwise (`GlideDateTime`, `Error`) does not.
   */
  const mayCreateRecord = (callee: AnyNode, ctx: WalkContext): boolean => {
    // The script's own constructor that returns no value builds its own object, not a record.
    const own = callee.type === "Identifier" ? ctx.scopes.resolve(callee) : undefined;
    const bodies = own?.definitions.map((d) => (d.kind === "function" ? d.node : d.value)) ?? [];
    if (
      bodies.length > 0 &&
      bodies.every((body) => body !== undefined && (body.type === "FunctionDeclaration" || body.type === "FunctionExpression") && !returnsValue(body))
    ) {
      return false;
    }
    const name = globalName(callee, ctx.scopes) ?? aliasedGlobalName(callee, ctx.scopes);
    if (name === undefined) return true;
    const bare = stripGlobal(name);
    if (TABLE_CLASSES.has(bare)) return true;
    return knownClass(bare) === undefined && serverGlobal(bare.split(".")[0]!) === undefined && !CATALOGUE.globals.some((entry) => entry.name === bare);
  };

  /** `A4S.table(name)`: the wrapper's record on a table, like `new GlideRecord(name)`. */
  const isTableHelper = (node: CallExpression, ctx: WalkContext): boolean => {
    const callee = unwrap(node.callee);
    if (callee.type !== "MemberExpression" || staticPropertyName(callee) !== "table") return false;
    return (globalName(callee.object, ctx.scopes) ?? aliasedGlobalName(callee.object, ctx.scopes)) === "A4S";
  };

  /** Notes the table argument of a `new` or `A4S.table(…)`. */
  const noteTableArgument = (arg: AnyNode | undefined): void => {
    if (arg) tableArgs.push(arg.type === "SpreadElement" ? arg.argument : arg);
  };

  /**
   * A write method a call runs on a record other than the method's own (`gr.deleteRecord.call(other)`,
   * a bound or stored one, `Reflect.apply`) writes that record's table (FIX-106).
   */
  const detachedRuns = (node: CallNode, ctx: WalkContext): void => {
    const matches = effectsAt(node, ctx).filter((match) => match.run !== undefined);
    for (const run of new Set(matches.map((match) => match.run!))) {
      const name = memberName(run.member, ctx);
      if (name === undefined || !isWriteMethodName(name)) continue;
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
    noteArgumentPositions(node, ctx);
    detachedRuns(node, ctx);
    if (isTableHelper(node, ctx)) noteTableArgument(node.arguments[0]);
    const callee = unwrap(node.callee);
    const first: FirstName = { node: node.arguments[0] };
    if (callee.type === "Identifier") {
      destructuredCall(ctx, callee, { position: positionOf(callee), what: `${callee.name}() (taken by destructuring)` }, first);
      if (withObjects.length > 0 && unbound(callee, ctx))
        withCall(ctx, callee.name, { position: positionOf(callee), what: `${callee.name}() inside with` }, first);
      return;
    }
    if (callee.type !== "MemberExpression") return;
    const name = memberName(callee, ctx);
    const site = {
      position: positionOf(callee.property),
      what: `${sourceName(callee) || (name ?? `${sourceName(callee.object) || "a value"}[…]`)}()`,
    };
    if (name === undefined) {
      // `gr[m]()`: a method the analyzer cannot name, of a record typed to a listed table.
      recordWrite(ctx, site, opsOfNames(ctx.values.valueOf(callee.property)), typedTables(ctx.values.valueOf(callee.object)));
      return;
    }
    if (THIS_METHODS.has(name)) thisCall(ctx, node, callee, site);
    if (name === "set" && isGlideProperties(callee.object, ctx)) propertyWrite(ctx, site, first);
    if (FIELD_SETTERS.has(name) || QUERY_SETTERS.has(name)) fieldSetterCall(ctx, callee, name, first, node.arguments.length);
    if (!isWriteMethodName(name)) return;
    const matches = effectsAt(node, ctx);
    if (matches.length === 0) return;
    const owner = globalName(callee.object, ctx.scopes) ?? aliasedGlobalName(callee.object, ctx.scopes);
    const receiver = owner === "A4S" ? owner : matches[0]!.receiver;
    writeMatches(ctx, matches, { ...site, what: receiver ? `${receiver}.${name}()` : `${name}()` }, first, [node.arguments[0]]);
  };

  /** `gr.deleteMultiple```: a tag is called with the template's parts, so it counts as a call of the method. */
  const visitTagged = (node: TaggedTemplateExpression, ctx: WalkContext): void => {
    detachedRuns(node, ctx);
    const tag = unwrap(node.tag);
    const first: FirstName = { text: templateText(node) };
    if (tag.type === "Identifier") {
      const site = { position: positionOf(tag), what: `${tag.name}\`…\`` };
      destructuredCall(ctx, tag, site, first);
      if (withObjects.length > 0 && unbound(tag, ctx)) withCall(ctx, tag.name, site, first);
      // `GlideMultipleDelete`sys_audit``: the global's table is the template's string.
      const global = stripGlobal(globalName(tag, ctx.scopes) ?? aliasedGlobalName(tag, ctx.scopes) ?? "");
      if (Object.hasOwn(GLOBAL_OPS, global)) recordWrite(ctx, site, GLOBAL_OPS[global]!, [first.text ?? null]);
      return;
    }
    if (tag.type !== "MemberExpression") return;
    const name = memberName(tag, ctx);
    const site = {
      position: positionOf(tag.property),
      what: `${sourceName(tag) || (name ?? `${sourceName(tag.object) || "a value"}[…]`)}\`…\``,
    };
    if (name === undefined) {
      recordWrite(ctx, site, opsOfNames(ctx.values.valueOf(tag.property)), typedTables(ctx.values.valueOf(tag.object)));
      return;
    }
    if (name === "set" && isGlideProperties(tag.object, ctx)) propertyWrite(ctx, site, first);
    if (FIELD_SETTERS.has(name) || QUERY_SETTERS.has(name)) fieldSetterCall(ctx, tag, name, first, 1);
    if (!isWriteMethodName(name)) return;
    writeMatches(ctx, memberEffects(tag, undefined, ctx), site, first, node.quasi.expressions);
  };

  /** `new GlideMultipleDelete('sys_audit')`, also through a local alias of the global: only a callee has its table. */
  const visitGlobal = (node: AnyNode, ctx: WalkContext): void => {
    if (ctx.key !== "callee") return;
    for (const match of effectsAt(node, ctx)) {
      if (match.via !== "global" || match.entry.kind !== "global" || match.entry.tableArg === undefined) continue;
      recordWrite(ctx, { position: positionOf(node), what: match.entry.name }, neverGlobalOps(match.entry.name), match.tables);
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
    if (name === undefined || !isWriteMethodName(name)) return;
    const flow = takenFlow(node, ctx);
    if (flow === undefined) return;
    const site = { position: positionOf(node.property), what: `${sourceName(node) || name} (taken without a call)` };
    // `.call(this, a, b)` and `.apply(this, [a, b])`: the call's own arguments.
    const call = ctx.ancestors[ctx.ancestors.length - 2];
    const via = parent?.type === "MemberExpression" && parent.object === node ? staticPropertyName(parent) : undefined;
    const args: Array<AnyNode | null | undefined> = [];
    if (call?.type === "CallExpression" && call.callee === parent && (via === "call" || via === "apply" || via === "bind")) {
      if (via !== "apply") args.push(...call.arguments.slice(1));
      else if (call.arguments[1]?.type === "ArrayExpression") args.push(...call.arguments[1].elements);
    }
    const matches = memberEffects(node, undefined, ctx).filter((match) => flow !== "escaped" || match.via === "class");
    writeMatches(ctx, matches, site, { node: args[0] }, [args[0]]);
  };

  /** `var { deleteMultiple: d } = gr;`: a write method of the record, taken by destructuring. */
  const destructured = (node: ObjectPattern, ctx: WalkContext): void => {
    const parent = ctx.parent;
    const source =
      parent?.type === "VariableDeclarator" && parent.id === node
        ? parent.init
        : parent?.type === "AssignmentExpression" && parent.left === node
          ? parent.right
          : undefined;
    if (!source) return;
    const tables = recordTables(ctx.values.valueOf(source));
    if (tables.length === 0) return;
    for (const property of node.properties) {
      if (property.type !== "Property") continue;
      const key = property.computed
        ? ctx.values.stringOf(property.key)
        : property.key.type === "Identifier"
          ? property.key.name
          : property.key.type === "Literal"
            ? String(property.key.value)
            : undefined;
      if (key === undefined || !Object.hasOwn(METHOD_OPS, key)) continue;
      recordWrite(ctx, { position: positionOf(property), what: `${key} (destructured)` }, METHOD_OPS[key]!, tables);
    }
  };

  const visitMember = (node: MemberExpression, ctx: WalkContext): void => {
    visitGlobal(node, ctx);
    detached(node, ctx);
    if (!isAssignTarget(node, ctx)) return;
    const values = ctx.values.valueOf(node.object);
    if (!values.some((v) => isFieldRecord(v) || isFieldElement(v) || v.kind === "Unknown")) return;
    noteField(memberName(node, ctx));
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

  /** The texts of all the script's strings (B-287's check reads them all). */
  const stringValues = (ctx: FinishContext): string[] => strings.flatMap((node) => runsOf(partsOf(node, ctx)));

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
   */
  const spelledArguments = (ctx: FinishContext): SpelledName[] => {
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
    const names = tableArgs.map(nameOf);
    while (todo.length > 0) todo.pop()!();
    return names;
  };

  /**
   * What the strings that may name a table name (the v4 rule): the listed tables a whole word of
   * them names (a token that starts with a prefix row's stem counts), and the values of encoded
   * queries; the ones a table argument may spell in parts, some of them known and all of those
   * table-name characters; the ones a `--file` names as the script's strings do; and whether they
   * name `sys_properties` that way, and where.
   */
  const tableNames = (ctx: FinishContext): { named: Array<{ hit: NeverHit<NeverTableMatcher>; from: NameSource }>; sysProperties?: NameSource } => {
    const texts = tableStrings.flatMap((node) => runsOf(partsOf(node, ctx)));
    const maySpell = spelledNameTest(spelledArguments(ctx));
    for (const root of queryRoots) {
      for (const query of runsOf(partsOf(root, ctx))) {
        for (const group of parseEncodedQuery(query).groups) for (const term of group.terms) if (term.value !== undefined) texts.push(term.value);
      }
    }
    const named: Array<{ hit: NeverHit<NeverTableMatcher>; from: NameSource }> = [];
    const add = (hits: Iterable<NeverHit<NeverTableMatcher>>, from: NameSource): void => {
      for (const hit of hits) if (!named.some((known) => known.hit.matcher === hit.matcher)) named.push({ hit, from });
    };
    add(neverNamesIn(texts).tables, "script");
    add(neverSpelledTableHits(maySpell), "argument");
    add(neverNamesIn(files).tables, "file");
    const namesIt = (text: string): boolean =>
      text
        .toLowerCase()
        .match(/[a-z0-9_]+/g)
        ?.includes("sys_properties") === true;
    const sysProperties = texts.some(namesIt) ? "script" : maySpell("sys_properties") ? "argument" : files.some(namesIt) ? "file" : undefined;
    return { named, ...(sysProperties ? { sysProperties } : {}) };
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

  return {
    name: "never",
    enter: {
      CallExpression: visitCall,
      NewExpression(node, ctx) {
        if (node.arguments.length > 0) calls.push(node);
        noteArgumentPositions(node, ctx);
        if (mayCreateRecord(unwrap(node.callee), ctx)) noteTableArgument(node.arguments[0]);
      },
      TaggedTemplateExpression: visitTagged,
      Identifier(node, ctx) {
        if (withObjects.length > 0) withNames.push(node);
        visitGlobal(node, ctx);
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
        if (node.left.type === "MemberExpression") escapes.push(node.right);
        const [outer, body, statement] = [undefined, undefined, undefined, ...ctx.ancestors].slice(-3);
        if (node.operator === "=" && statement?.type === "ExpressionStatement" && body && (body.type === "Program" || (outer && isFunction(outer)))) {
          statements.push({ write: node, body });
        }
        // `with (record) { create_access = 'x'; }`: a name the script does not bind may be a field.
        if (withObjects.length === 0 || !unbound(node.left, ctx)) return;
        if (withObjects.some((object) => ctx.values.valueOf(object).some(isFieldRecord))) noteField((node.left as { name: string }).name);
      },
      AssignmentPattern(node) {
        defaults.push(node);
      },
      ArrayExpression(node) {
        for (const element of node.elements) if (element) escapes.push(element);
      },
      ObjectExpression(node) {
        for (const property of node.properties) escapes.push(property.type === "SpreadElement" ? property.argument : property.value);
      },
      ReturnStatement(node) {
        if (node.argument) escapes.push(node.argument);
      },
      WithStatement(node) {
        withObjects.push(node.object);
      },
    },
    leave: {
      WithStatement() {
        withObjects.pop();
      },
    },
    finish(ctx) {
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
        add(stringValues(ctx), "script");
        add(files, "file");
        return (mentioned = [...byMatcher.values()]);
      };
      for (const site of propertySites)
        for (const { hit, from } of mentions()) report(ctx, hit.row.rule, neverMentionMessage(site.what, hit, from), site.position);
      // A write to a table the analyzer cannot resolve (fail closed): the rows of the listed tables
      // the script's strings name, out of the positions that name no table, or a `--file` names; in
      // a script that also names sys_properties, the rows of the listed properties it spells.
      if (unresolvedSites.length > 0) {
        const { named, sysProperties } = tableNames(ctx);
        for (const site of unresolvedSites) {
          for (const { hit, from } of named) {
            if (!hit.matcher.ops.some((op) => site.ops.includes(op))) continue;
            if (hit.matcher.fields) fieldSites.push({ ...site, table: null, hit, from });
            else report(ctx, hit.row.rule, neverUnresolvedMessage(site.what, site.ops, hit, from), site.position, "medium");
          }
          if (!sysProperties) continue;
          for (const { hit, from } of mentions()) {
            const inFiles = sysProperties === "file" || from === "file";
            report(ctx, hit.row.rule, neverUnresolvedPropertyMessage(site.what, hit, inFiles), site.position, "medium");
          }
        }
      }
      if (fieldSites.length > 0 && !unnamedField) {
        unnamedField = calls.some((call) => handedOver(call, ctx)) || escapes.some((node) => holdsFieldRecord(node, ctx));
      }
      for (const site of fieldSites) {
        const matcher = site.hit.matcher;
        const named = (matcher.fields ?? []).filter((field) => setFields.has(field));
        const unnamed = matcher.fieldNamedAtRunTime === true && unnamedField;
        if (named.length === 0 && !unnamed) continue;
        const sets = [...named, ...(unnamed ? ["a field the analyzer cannot name"] : [])].join(" and ");
        const from = site.from ?? "script";
        const by =
          from === "file"
            ? `that sets ${sets}, ${namedBy(site.hit, from)}`
            : `${namedBy(site.hit, from)} and ${from === "argument" ? "that " : ""}sets ${sets}`;
        const where = site.table === null ? `a table the analyzer cannot determine, in a script ${by}` : `${site.table} in a script that sets ${sets}`;
        const message = `${site.what} ${verbOf(site.ops)} ${where}, ${rowWhat(site.hit.row.rule)}: ${LISTED}.`;
        report(ctx, site.hit.row.rule, message, site.position, named.length > 0 && site.table !== null ? undefined : "medium");
      }
    },
  };
}
