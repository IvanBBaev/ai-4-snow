// The filter conditions of a script and where a write's selection comes from (FIX-120), for the
// checks of kb.ts on a query the script writes: its negated conditions, and the fields of the others
// (FIX-155). Pure: no I/O.
//
// The rule records, during the walk, every call that adds a condition to a query, in the forms the
// name checks of kb.ts do not read too: `addOrCondition` and `addCondition` on a condition object,
// `GlideQuery.parse`, the GlideMultiple classes, a GlideQuery given to `where`, `query(…)` with
// arguments, `.call`, `.apply` and `Reflect.apply`, and a condition method taken without a call.
// After the walk:
// - `origin` gives the record a condition object belongs to, and the tables it may be on;
// - `strings`, `list` and `query` read an argument: literals, variables that hold only literals, a
//   list or an object literal in a variable nothing changes, `join` of a list, and an encoded query
//   built with `+` or step by step, in each combination of the texts its variables hold; its
//   unknown operands stand as UNKNOWN_OPERAND, unless the script puts text that negates a condition
//   where the reader does not follow it. A variable is read only where it was surely written
//   before. What they cannot read is undefined;
// - `sources` follows the values that select a record's rows back to the records they were read
//   from; `unknown` when a part cannot be followed, in at most MAX_SOURCE_STEPS steps;
// - `deciders` gives the records whose rows a test reads that decides those values, or whether the
//   write runs (FIX-253).
// - `names`, `records`, `noRecord` and `fieldUnread` (condition-names.ts, FIX-198) read a field's
//   name, a record and an encoded query's fields through the writes that reach them and the calls of
//   their function, for a write of one row and for what is no record at all.
// `query(…)` of a value the analyzer cannot type is recorded whatever its arguments, and a condition
// that compares no value (`addNullQuery`, `whereNull`) and the field of `get(field, value)` are
// recorded apart: they are no part of the selections that tie a write to a query (FIX-198).
// Everything fails closed: the caller takes undefined and `unknown` for a condition it cannot read
// and a write it cannot rule out.

import type {
  AnyNode,
  ArrayExpression,
  AssignmentExpression,
  CallExpression,
  DoWhileStatement,
  ForStatement,
  Identifier,
  MemberExpression,
  WhileStatement,
} from "../../../vendor/acorn/acorn.mjs";
import { childrenOf, isFunction, staticPropertyName, valueFlow, type FunctionNode } from "../ast.js";
import { QUERY_SCRIPT_DATA } from "../encoded-query.js";
import type { Binding, Definition } from "../scope.js";
import { aliasedGlobalName, chainStep, globalName, MAX_UNION, mayBeOther } from "../values.js";
import type { FinishContext, WalkContext, WalkRule } from "../walk.js";
import { assigned } from "./assigned.js";
import { conditionNames, type ConditionNames, type HeldNames, type HeldRecords, type NameSources } from "./condition-names.js";
import { heldLists } from "./held-lists.js";
import { multipleMade, multipleName, multipleRecord } from "./multiple-class.js";
import { unseenNegation } from "./negated-text.js";
import { DATE_CLASSES } from "./query-script.js";
import { UNKNOWN_OPERAND, unwrap } from "./records.js";

import type { Runs } from "./runs.js";
import { scriptWrites } from "./script-writes.js";
import { ELEMENT_CALLBACKS } from "./table-args.js";

/** An unknown operand that holds no text of the script or its data: a number, a sys_id, a date. It ends no condition (FIX-253). */
const PLAIN_MARK = "\uFFFE";
const PLAIN_OPERAND = `${UNKNOWN_OPERAND}${PLAIN_MARK}`;
/** The script's own text, which may not pass for the mark. */
const unmarked = (text: string): string => text.replaceAll(PLAIN_MARK, "\uFFFD");
/** Whether an unknown operand in the text may hold a `^` and a whole condition after it. */
export const mayHoldCondition = (text: string): boolean => text.replaceAll(PLAIN_OPERAND, "").includes(UNKNOWN_OPERAND);

/** Variables and condition objects followed from one expression, at most. */
export const MAX_READ_DEPTH = 64;
/** Values followed back from one write's selection, at most: past it their source is unknown. */
export const MAX_SOURCE_STEPS = 2048;
/** Values followed one from inside the other, at most: past it their source is unknown too. */
const MAX_SOURCE_DEPTH = 256;
/** Writes of one variable that are read, at most: past it what it holds is unread. */
export const MAX_READ_WRITES = 64;
/** Calls looked at for one that runs a function before a variable is written, at most: past it the variable may be undefined there. */
const MAX_CALL_STEPS = 512;
/** Texts one encoded query may have by the variables joined to it, and their length together, at most: past either it is unread. */
export const MAX_QUERY_TEXTS = 64;
const MAX_QUERY_LENGTH = 262_144;
/** Stands for the sys_id that `gs.getUserID()` returns, so that the sys_id checks take it for one. */
export const SESSION_USER_ID = "0".repeat(32);
/**
 * Stands for the conditions a query built step by step has before a step: one that negates
 * nothing, on a field every table has, so that the check of a written record's fields takes it
 * for none (FIX-155).
 */
export const BEFORE = "sys_idISEMPTY";

/** The records an expression may hold (`recordKeys` in kb.ts); `unknown` when the analyzer cannot tell. */
export type RecordKeys = ReadonlySet<string> | "unknown";

/** One call that adds a condition. An argument that is undefined cannot be seen (a spread, an unread list). */
export type ConditionUse = {
  /** Where the finding points. */
  readonly node: AnyNode;
  readonly how: string;
  /** The record, or the condition object, it is called on; undefined when it cannot be seen. */
  readonly on: AnyNode | undefined;
  /** A method that a record does not have, on a record that may be another value (values.ts `mayBeOther`): the table may be any too. */
  readonly other?: boolean;
} & (
  | {
      readonly kind: "field";
      readonly field: AnyNode | undefined;
      /** `=`: the call gives no operator. */
      readonly op: AnyNode | "=" | undefined;
      readonly value: AnyNode | undefined;
      /** kb.ts reads its field name itself, and reports one the knowledge does not have. */
      readonly direct: boolean;
      /** The call may add no condition at all (a method the analyzer cannot name, `query` or `where` of a value it cannot type): it counts only with an operator it reads as negated. */
      readonly loose?: boolean;
      /**
       * Kept out of the selections that tie writes to a query, which `keyed` has: `null`, a
       * condition that compares no value (`addNullQuery`, `whereNull`); `get`, the field of
       * `get(field, value)`, which selects one row (FIX-198).
       */
      readonly apart?: "null" | "get";
      /** `query(…)` of a value the analyzer cannot type: a condition unless that value is no record ({@link ConditionReader.noRecord}, FIX-198). */
      readonly runs?: true;
    }
  | { readonly kind: "query"; readonly query: AnyNode | undefined; readonly direct: boolean; readonly runs?: true }
  /** The conditions of another GlideQuery, given to `where` or `orWhere`. */
  | { readonly kind: "nested"; readonly inner: AnyNode }
  /** A condition method taken without a call: whatever it adds is not read. */
  | { readonly kind: "taken"; readonly apart?: "null"; readonly runs?: true }
);

/** The record a condition belongs to and the tables it may be on: null for one the analyzer cannot tell, none for a GlideQuery made without a table. */
export interface Origin {
  readonly record: AnyNode | undefined;
  readonly tables: ReadonlyArray<string | null>;
}

/** An encoded query's possible texts (UNKNOWN_OPERAND for each part it cannot read), or the records whose `getEncodedQuery()` it is. */
export interface QueryText {
  readonly texts: readonly string[];
  readonly copies: readonly AnyNode[];
}

/** The records a write's selection takes values from; `unknown` when a part of it cannot be followed. */
export type Sources = readonly RecordKeys[] | "unknown";

export interface ConditionReader {
  origin(expr: AnyNode | undefined): Origin;
  strings(expr: AnyNode): readonly string[] | undefined;
  list(expr: AnyNode): readonly string[] | undefined;
  query(expr: AnyNode): QueryText | undefined;
  /** A string that negates a condition and that a part of a query may hold unseen: such a part is not read. */
  unseenText(): AnyNode | undefined;
  /** Whether the script reads values of the record's rows, or hands the record on. */
  rowsRead(keys: RecordKeys): boolean;
  /** Where the values that select `record`'s rows come from, `extra` arguments of the write included. */
  sources(record: AnyNode | undefined, extra: readonly AnyNode[]): Sources;
  /**
   * The records whose rows a test reads that decides which values select a record's rows, or, with
   * `at`, whether the write there runs (FIX-253). A part the analyzer cannot follow adds none:
   * `sources` answers for it.
   */
  deciders(record: AnyNode | undefined, extra: readonly AnyNode[], at?: AnyNode): RecordKeys;
  /** The names an expression may hold where it is read, also through the calls of its function (condition-names.ts). */
  names(expr: AnyNode): HeldNames;
  /** The records an expression may hold, also through the calls of its function. */
  records(expr: AnyNode): HeldRecords;
  /** Nothing the expression may hold is a record. */
  noRecord(expr: AnyNode | undefined): boolean;
  /** The expression may hold no value where it is read. */
  unset(expr: AnyNode): boolean;
  /** A condition of the encoded query is on a field the analyzer cannot read. */
  fieldUnread(query: AnyNode): boolean;
  /** The variable is written only in the function that reads it here. */
  isLocal(id: Identifier): boolean;
  /** The records handed on: an argument, a property, a return. */
  handedOn(): readonly AnyNode[];
  /** The object literals whose keys a GlideQuery write gets from its argument: in place, in a variable nothing changes, and the parts of a choice, a spread and an `Object.assign`. */
  written(expr: AnyNode): ReadonlyArray<Extract<AnyNode, { type: "ObjectExpression" }>>;
}

export interface Conditions {
  readonly rule: WalkRule;
  readonly uses: readonly ConditionUse[];
  /** The records that `addActiveQuery`, `addInactiveQuery` and `addJoinQuery` narrow, one node for each call (FIX-253). */
  readonly kept: readonly AnyNode[];
  reader(ctx: FinishContext, keysOf: (node: AnyNode | undefined) => RecordKeys, calls: Runs, made: NameSources["made"]): ConditionReader;
}

/** Methods of a record, a condition object or a GlideMultiple class that add a condition on a field. */
const FIELD_CONDITIONS: ReadonlySet<string> = new Set(["addQuery", "addOrCondition", "addCondition"]);
/** GlideQuery's, read on a GlideQuery or a value the analyzer cannot type. */
const QUERY_CONDITIONS: ReadonlySet<string> = new Set(["where", "orWhere"]);
/** Run the query, and add a condition first when they are given one. */
const RUN_CONDITIONS: ReadonlySet<string> = new Set(["query", "_query"]);
/** Add a condition that compares no value: a record's, and a GlideQuery's (FIX-198). */
const NULL_CONDITIONS: ReadonlySet<string> = new Set(["addNullQuery", "addNotNullQuery"]);
const QUERY_NULLS: ReadonlySet<string> = new Set(["whereNull", "whereNotNull", "orWhereNull", "orWhereNotNull"]);
const isNull = (name: string | undefined): name is string => name !== undefined && (NULL_CONDITIONS.has(name) || QUERY_NULLS.has(name));
/** Conditions a record has a method of its own for. */
const KEPT: ReadonlySet<string> = new Set(["addActiveQuery", "addInactiveQuery", "addJoinQuery"]);
/** Calls that return the condition object of their record. */
const CONDITION_RESULTS: ReadonlySet<string> = new Set([
  ...FIELD_CONDITIONS,
  "addNullQuery",
  "addNotNullQuery",
  "addActiveQuery",
  "addInactiveQuery",
  "addJoinQuery",
]);
/** Calls that select a record's rows by a key, or by a condition without a value. */
const KEY_SELECTIONS: ReadonlySet<string> = new Set(["get", "_get", "getBy", "addNotNullQuery", "addNullQuery", "addJoinQuery", "addValue"]);
/** GlideRecord methods whose arguments select no row and that return no value of one (`update` returns the sys_id). Any other counts as both. */
const QUIET: ReadonlySet<string> = new Set([
  "addActiveQuery",
  "addAggregate",
  "addCondition",
  "addEncodedQuery",
  "addExtraField",
  "addHaving",
  "addInactiveQuery",
  "addOrCondition",
  "addQuery",
  "addTrend",
  "applyTemplate",
  "autoSysFields",
  "canCreate",
  "canDelete",
  "canRead",
  "canWrite",
  "chooseWindow",
  "deleteMultiple",
  "deleteRecord",
  "getEncodedQuery",
  "getLabel",
  "getLastErrorMessage",
  "getPlural",
  "getRowCount",
  "getTableName",
  "groupBy",
  "hasNext",
  "initialize",
  "insert",
  "insertWithReferences",
  "isActionAborted",
  "isNewRecord",
  "isValid",
  "isValidField",
  "isValidRecord",
  "newRecord",
  "next",
  "_next",
  "orderBy",
  "orderByAggregate",
  "orderByDesc",
  "query",
  "_query",
  "reset",
  "rewind",
  "setAbortAction",
  "setCategory",
  "setDisplayValue",
  "setGroup",
  "setIntervalYearIncluded",
  "setLimit",
  "setLocation",
  "setNewGuid",
  "setNewGuidValue",
  "setQueryReferences",
  "setValue",
  "setWorkflow",
  "updateMultiple",
]);

/** Record methods that return a value of the current row. */
const ROW_VALUES: ReadonlySet<string> = new Set(["getUniqueValue", "getValue", "getDisplayValue", "getElement", "getRecordClassName"]);
/** GlideQuery methods that read rows. */
const QUERY_READS: ReadonlySet<string> = new Set(["select", "selectOne", "get", "getBy", "toGlideRecord", "aggregate", "avg", "max", "min", "sum"]);
/** GlideQuery stream methods whose result is what a function returns. */
const STREAM_RESULTS: ReadonlySet<string> = new Set(["map", "flatMap", "reduce"]);
/** Methods of a list or a string that change neither and return only what they hold and are given. */
const PURE: ReadonlySet<string> = new Set([
  "join",
  "slice",
  "concat",
  "indexOf",
  "lastIndexOf",
  "includes",
  "toString",
  "split",
  "trim",
  "substring",
  "substr",
  "replace",
  "toLowerCase",
  "toUpperCase",
  "charAt",
]);
/** Those that return text or a number, never a list someone could change later. */
const TEXT_RESULTS: ReadonlySet<string> = new Set([...[...PURE].filter((m) => m !== "slice" && m !== "concat" && m !== "split"), ...ROW_VALUES]);
/** Record methods that may give a row a sys_id of the script's own. */
const KEY_SETTERS: ReadonlySet<string> = new Set(["setValue", "setDisplayValue", "setNewGuidValue", "applyEncodedQuery", "applyTemplate"]);
const CONVERSIONS: ReadonlySet<string> = new Set(["String", "Number", "Boolean", "parseInt", "parseFloat"]);
/** Platform functions that return nothing a script put there: the date and user helpers, and the clock. */
const PLAIN_CALLS: ReadonlySet<string> = new Set([
  ...QUERY_SCRIPT_DATA.helpers.map((h) => h.name),
  "gs.now",
  "gs.nowDateTime",
  "gs.yesterday",
  "gs.getUserName",
]);

/** What a date of the platform gives in its own format, whatever it was made of; a format of the script's own may hold any text. */
const DATE_TEXTS: ReadonlySet<string> = new Set(["getValue", "toString", "getNumericValue"]);
const DATE_PARTS: ReadonlySet<string> = new Set(["getDate", "getLocalDate", "getTime", "getLocalTime"]);

const bare = (name: string): string => (name.startsWith("global.") ? name.slice("global.".length) : name);
/** What holds statements that run one after the other; a `for` head runs before its body. */
const isBlock = (node: AnyNode): boolean => ["Program", "BlockStatement", "SwitchCase", "ForStatement"].includes(node.type);
const isNothing = (node: AnyNode): boolean => node.type === "Literal" && node.value === null;

/** A use of a variable that holds a list: what a reference to it does to the list. */
type ListUse =
  | { readonly kind: "read" }
  /** A field of it is read, and goes on `to` there. */
  | { readonly kind: "field"; readonly to: Going }
  /** An element of it goes on to where it may be changed, if it is a list or an object. */
  | { readonly kind: "element" }
  /** An element of it is put in `into`. */
  | { readonly kind: "alias"; readonly into: Identifier; readonly boxed: boolean }
  | { readonly kind: "walk"; readonly fn: AnyNode; readonly element: AnyNode | undefined }
  | { readonly kind: "push"; readonly args: readonly AnyNode[] };

/** Where a value goes: nowhere it could be changed, into a variable (`boxed`: into the list it holds), or to where the analyzer does not follow it. */
type Going = "read" | "away" | { readonly into: Identifier; readonly boxed?: boolean };

/** A place whose tests decide whether what is in it runs; of a function none does, but those around its calls. */
interface Guard {
  readonly node: AnyNode;
  /** Each decides what starts at `from` or later; `walks`: it only steps a loop on. */
  tests: Array<{ readonly test: AnyNode; readonly from: number; readonly walks: boolean }>;
  up: Guard | undefined;
}

const LOOPS: ReadonlySet<string> = new Set(["ForStatement", "WhileStatement", "DoWhileStatement", "ForInStatement", "ForOfStatement"]);
const STEPS: ReadonlySet<string> = new Set(["next", "_next", "hasNext"]);
/** `gr.next()` alone, which tells a loop only that there is a row. */
const isStep = (test: AnyNode): boolean => {
  const n = unwrap(test);
  const callee = n.type === "CallExpression" ? unwrap(n.callee) : undefined;
  return callee?.type === "MemberExpression" && STEPS.has(staticPropertyName(callee) ?? "");
};

/** Reads an expression, `depth` variables and parts away from the one asked about. */
type Read<T> = (expr: AnyNode, depth?: number) => T;

/** The rule and the readers behind kb.ts's checks of the conditions of a written query (FIX-120, FIX-155). */
export function conditions(): Conditions {
  const uses: ConditionUse[] = [];
  const kept: AnyNode[] = [];
  /** Members read as the function of a `.call`, `.apply` or `Reflect.apply` that a condition was read from. */
  const handled = new Set<AnyNode>();
  /** Those of a null condition, whose selection is still kept apart. */
  const handledNull = new Set<AnyNode>();
  const listUses = new Map<Identifier, ListUse>();
  /** The script may give a row a sys_id of its own, which may hold any text. */
  let setsKey = false;
  /** Functions that read `arguments`, which hold an element callback's list. */
  const readsArguments = new Set<AnyNode>();
  /** The list or stream a function written in place is an element callback of. */
  const callbackOf = new Map<AnyNode, AnyNode>();
  const rowReads: AnyNode[] = [];
  /** Records handed on: an argument, a property, a return. */
  const handedOn: AnyNode[] = [];
  /** What a function is run on by `.call`, `.apply`, `.bind` or `Reflect.apply`. */
  const ranOn: Array<AnyNode | undefined> = [];
  /** The calls that run the write of a GlideMultiple record. */
  const executes: Array<{ readonly on: AnyNode; readonly at: AnyNode }> = [];
  /** Calls that select rows by their arguments; undefined: arguments the analyzer does not read. */
  const keyed: Array<{ on: AnyNode | undefined; args: readonly AnyNode[] | undefined }> = [];
  const constructed = new Map<string, AnyNode | undefined>();
  let paramsChanged = false;
  /** Variables that hold a parameter, or a list it was put in: it is unchanged while they only read it. */
  const paramsHeld: Array<{ readonly into: Identifier; readonly boxed?: boolean }> = [];
  /** The function around each use of a variable, and around each function. */
  const inFunction = new Map<AnyNode, AnyNode>();
  /** The block a variable's write is a statement of: what follows it there runs after it. */
  const statementOf = new Map<AnyNode, AnyNode>();
  /** What decides whether the code in it runs, and the functions, whose calls are looked at instead (FIX-253). */
  const guards: Guard[] = [];
  const guardOf = new Map<AnyNode, Guard>();
  /** The variable a function written as a value is put in. */
  const functionTargets = new Map<AnyNode, Identifier>();
  /** The `return`s of each function that give a value. */
  const returned = new Map<AnyNode, AnyNode[]>();
  /** The call of each callee, and what is assigned to a property of a variable. */
  const callOf = new Map<AnyNode, CallExpression>();
  const fieldWrites: Array<{ readonly of: Identifier; readonly name: string | undefined; readonly write: AssignmentExpression }> = [];
  const guard = (node: AnyNode, tests: ReadonlyArray<AnyNode | null | undefined>, walks = false): void => {
    const made: Guard = { node, tests: tests.flatMap((test) => (test ? [{ test, from: node.start, walks }] : [])), up: undefined };
    guards.push(made);
    guardOf.set(node, made);
  };
  const onLoop = (node: ForStatement | WhileStatement | DoWhileStatement): void => guard(node, [node.test], node.test ? isStep(node.test) : false);
  /** A jump under a test decides whether what it skips runs. */
  const onJump = (node: AnyNode, ctx: WalkContext): void => {
    const label = (node.type === "BreakStatement" || node.type === "ContinueStatement") && node.label ? node.label.name : undefined;
    const tests: AnyNode[] = [];
    for (let i = ctx.ancestors.length - 1; i >= 0; i--) {
      const around = ctx.ancestors[i]!;
      const isLoop = LOOPS.has(around.type);
      const ends =
        isFunction(around) || around.type === "Program"
          ? true
          : label !== undefined
            ? around.type === "LabeledStatement" && around.label.name === label
            : node.type === "ContinueStatement"
              ? isLoop
              : node.type === "BreakStatement" && (isLoop || around.type === "SwitchStatement");
      if (ends) {
        const loop = around.type === "LabeledStatement" ? around.body : around;
        // What a `continue` skips comes after it; what a `break` or `return` in a loop skips comes round again.
        const from = node.type === "ContinueStatement" || !LOOPS.has(loop.type) ? node.start : loop.start;
        const held = guardOf.get(loop) ?? guardOf.get(around);
        if (held) for (const test of tests) held.tests.push({ test, from, walks: false });
        else if (tests.length > 0) {
          guard(loop, tests);
          const made = guardOf.get(loop)!;
          made.tests = tests.map((test) => ({ test, from, walks: false }));
        }
        return;
      }
      if (around.type === "IfStatement") tests.push(around.test);
      else if (around.type === "SwitchStatement") tests.push(around.discriminant, ...around.cases.flatMap((c) => c.test ?? []));
      else if (isLoop && "test" in around && around.test && !isStep(around.test)) tests.push(around.test);
    }
  };

  const kinds = (expr: AnyNode, ctx: WalkContext | FinishContext): ReadonlySet<string> => new Set(ctx.valueOf(expr).map((v) => v.kind));
  /** False for text and for a list or object literal, whose `addQuery` is no query's. */
  const mayBeRecord = (expr: AnyNode, ctx: WalkContext | FinishContext): boolean => {
    const found = kinds(expr, ctx);
    return ["GR", "GQ", "Class", "Unknown"].some((kind) => found.has(kind));
  };
  const nameOf = (node: MemberExpression, ctx: WalkContext | FinishContext): string | undefined =>
    staticPropertyName(node) ?? (node.computed ? ctx.values.stringOf(node.property) : undefined);
  /** The names a computed member may have, when the analyzer reads each. */
  const namesOf = (node: MemberExpression, ctx: WalkContext): string[] | undefined => {
    const values = ctx.valueOf(node.property);
    return values.length > 0 && values.every((v) => v.kind === "Str") ? values.map((v) => (v as { value: string }).value) : undefined;
  };
  const globalOf = (node: AnyNode, ctx: WalkContext | FinishContext): string | undefined => {
    const name = globalName(node, ctx.scopes) ?? aliasedGlobalName(node, ctx.scopes);
    return name === undefined ? undefined : bare(name);
  };

  /** A function the script writes: what it does with its `this` is read in its body. */
  const ownFunction = (expr: AnyNode, ctx: WalkContext): boolean => {
    const n = unwrap(expr);
    if (isFunction(n)) return true;
    const binding = n.type === "Identifier" ? ctx.binding(n) : undefined;
    return (
      binding !== undefined &&
      binding.definitions.length > 0 &&
      binding.definitions.every((d) => d.kind === "function" || (d.kind === "init" && d.value !== undefined && isFunction(unwrap(d.value))))
    );
  };

  /** Records the condition that `method` adds on `on`, its arguments given one by one; undefined: a list the analyzer cannot see. */
  const note = (
    node: AnyNode,
    method: string | undefined,
    on: AnyNode | undefined,
    given: ReadonlyArray<AnyNode | null> | undefined,
    direct: boolean,
    ctx: WalkContext,
  ): void => {
    const args = given?.some((a) => a === null || a.type === "SpreadElement") ? undefined : (given as readonly AnyNode[] | undefined);
    const typed = on === undefined ? undefined : kinds(on, ctx);
    // `where` of a record that may be another value, as one through an alias of A4S (FIX-089).
    const other =
      method !== undefined &&
      (QUERY_CONDITIONS.has(method) || QUERY_NULLS.has(method)) &&
      on !== undefined &&
      ctx.valueOf(on).some((v) => v.kind !== "GQ" && mayBeOther(v));
    const untyped = typed === undefined || typed.has("Unknown") || typed.has("Class") || other;
    const use = { node: args?.[0] ?? node, how: method ?? "a method the analyzer cannot name", on, ...(other ? { other } : {}) };
    if (method === undefined) {
      // On a record it may be any method that adds a condition; on a value the analyzer cannot type,
      // it counts with an operator that negates only.
      const record = typed !== undefined && (typed.has("GR") || typed.has("GQ"));
      if (args && args.length >= 3) uses.push({ ...use, kind: "field", field: args[0], op: args[1], value: args[2], direct: false, loose: !record });
      // `addEncodedQuery` reads its first argument only.
      if (record && args && args.length > 0) uses.push({ ...use, kind: "query", query: args[0], direct: false });
      else if (record && !args) uses.push({ ...use, kind: "taken" });
      return;
    }
    if (method === "addEncodedQuery") {
      if (args?.length !== 0) uses.push({ ...use, kind: "query", query: args?.[0], direct });
      return;
    }
    const query = QUERY_CONDITIONS.has(method) || QUERY_NULLS.has(method);
    if (query && !untyped && !typed?.has("GQ")) return;
    if (isNull(method)) {
      if (args?.length !== 0) uses.push({ ...use, kind: "field", field: args?.[0], op: "=", value: undefined, direct, apart: "null" });
      return;
    }
    const loose = RUN_CONDITIONS.has(method) && (other || !typed?.has("GR"));
    // On a record handed to a function too (FIX-198); on another object's value, only what may negate.
    if (loose && !typed?.has("Unknown") && (args === undefined || args.length < 3)) return;
    const runs = loose ? { runs: true as const } : {};
    if (args === undefined) {
      uses.push({ ...use, kind: "field", field: undefined, op: undefined, value: undefined, direct: false, loose, ...runs });
      return;
    }
    if (args.length === 0) return;
    if (args.length === 1) {
      const only = args[0]!;
      if (query) {
        const inner = kinds(only, ctx);
        if (typed?.has("GQ") || (!isFunction(unwrap(only)) && ["GQ", "Class", "Unknown"].some((kind) => inner.has(kind))))
          uses.push({ ...use, kind: "nested", inner: only });
      } else if (method !== "addCondition" && method !== "addOrCondition")
        uses.push({ ...use, kind: "query", query: only, direct: direct && method === "addQuery", ...runs });
      return;
    }
    const read = direct && (method === "addQuery" || query);
    uses.push({
      ...use,
      kind: "field",
      field: args[0],
      op: args.length >= 3 ? args[1] : "=",
      value: args[args.length >= 3 ? 2 : 1],
      direct: read,
      loose,
      ...runs,
    });
  };
  const adds = (name: string | undefined): name is string =>
    name !== undefined && (FIELD_CONDITIONS.has(name) || QUERY_CONDITIONS.has(name) || RUN_CONDITIONS.has(name) || name === "addEncodedQuery");

  const onCall = (node: CallExpression, ctx: WalkContext): void => {
    const callee = unwrap(node.callee);
    callOf.set(callee, node);
    if (callee.type !== "MemberExpression") return;
    const object = unwrap(callee.object);
    const name = nameOf(callee, ctx);
    const args = node.arguments as readonly AnyNode[];
    if (name === undefined ? kinds(object, ctx).has("GR") : KEY_SETTERS.has(name)) {
      const field = name === "setValue" || name === "setDisplayValue" ? args[0] && ctx.values.stringOf(args[0]) : undefined;
      if (field === undefined || field === "sys_id") setsKey = true;
    }
    if (name !== undefined && KEPT.has(name)) kept.push(object);
    if (name === "execute") executes.push({ on: object, at: callee.property });
    noteMade(node, ctx);
    const global = globalOf(callee, ctx);
    if (global === "GlideQuery.parse") {
      constructed.set(`new@${node.start}`, args[0]);
      uses.push({
        kind: "query",
        node: args[1] ?? node,
        how: "GlideQuery.parse",
        on: node,
        query: args[1]?.type === "SpreadElement" ? undefined : args[1],
        direct: false,
      });
      return;
    }
    if (global === "A4S.table") constructed.set(`new@${node.start}`, args[0]);
    // `gr.addQuery.call(gr, …)`, `.apply(gr, […])` and `Reflect.apply(gr.addQuery, gr, […])`.
    const reflected = global === "Reflect.apply";
    const target = reflected ? args[0] && unwrap(args[0]) : name === "call" || name === "apply" || name === "bind" ? object : undefined;
    if (target) {
      const method = target.type === "MemberExpression" ? nameOf(target, ctx) : undefined;
      const on = args[reflected ? 1 : 0];
      const record = on !== undefined && on.type !== "SpreadElement" ? unwrap(on) : undefined;
      ranOn.push(record);
      const held = record ? kinds(record, ctx) : new Set<string>();
      const spread = args.findIndex((a) => a.type === "SpreadElement");
      const list = args[reflected ? 2 : 1];
      const rest =
        name === "call" && !reflected
          ? spread === -1
            ? args.slice(1)
            : undefined
          : spread === -1 && list && unwrap(list).type === "ArrayExpression"
            ? (unwrap(list) as ArrayExpression).elements
            : undefined;
      if (target.type === "MemberExpression" && adds(method) && name !== "bind") {
        handled.add(target);
        note(node, method, record, rest, false, ctx);
        return;
      }
      if (target.type === "MemberExpression" && isNull(method) && name !== "bind") {
        handledNull.add(target);
        note(node, method, record, rest, false, ctx);
      }
      // `gr.query.bind(gr)('actve', false)`: what the bound method is called with is not read (FIX-198).
      if (target.type === "MemberExpression" && method !== undefined && RUN_CONDITIONS.has(method) && (!record || mayBeRecord(record, ctx)))
        uses.push({ kind: "taken", node, how: method, on: record, runs: true });
      // `gr.get.call(gr, field, value)` loads the row its condition selects, as `gr.get(field, value)` does.
      if (method === "get" && name !== "bind" && record && mayBeRecord(record, ctx)) noteGet(node, record, rest, ctx);
      // A selection, or a method the analyzer cannot name, run on a record: `d.get.call(d, id)`, `f.call(gr, …)`.
      if (method !== undefined && KEY_SELECTIONS.has(method)) keyed.push({ on: record, args: undefined });
      else if (method === undefined && record && (held.has("GR") || held.has("GQ")) && !ownFunction(target, ctx)) {
        keyed.push({ on: record, args: undefined });
        if (name === "bind") uses.push({ kind: "taken", node, how: "bind", on: record });
        else note(node, undefined, record, rest, false, ctx);
      } else if (method === undefined && record && name !== "bind" && !ownFunction(target, ctx) && mayBeRecord(record, ctx))
        note(node, undefined, record, rest, false, ctx);
    }
    if (global === "Reflect.get" && args[0] && args[0].type !== "SpreadElement") {
      const from = kinds(args[0], ctx);
      const method = args[1] && ctx.values.stringOf(args[1]);
      const parse = globalOf(args[0], ctx) === "GlideQuery" && (method === undefined || method === "parse");
      const typed = from.has("GR") || from.has("GQ");
      if (parse || (method === undefined ? typed : adds(method) && !RUN_CONDITIONS.has(method) && mayBeRecord(args[0], ctx)))
        uses.push({ kind: "taken", node, how: method ?? "Reflect.get", on: parse ? undefined : args[0] });
      else if (isNull(method) && mayBeRecord(args[0], ctx)) uses.push({ kind: "taken", node, how: method, on: args[0], apart: "null" });
      if (method === undefined ? typed : KEY_SELECTIONS.has(method) && mayBeRecord(args[0], ctx)) keyed.push({ on: args[0], args: undefined });
    }
    onRecordCallback(node, name, object, ctx);
    if (ELEMENT_CALLBACKS.has(name ?? "") && args[0] && isFunction(unwrap(args[0]))) callbackOf.set(unwrap(args[0]), object);
    if (!mayBeRecord(object, ctx)) return;
    // One of several names the analyzer reads, none of which adds a condition or selects a row.
    if (name === undefined && namesOf(callee, ctx)?.every((n) => !adds(n) && !KEY_SELECTIONS.has(n))) {
      rowReads.push(object);
      return;
    }
    if (name === undefined ? callee.computed : adds(name) || isNull(name)) {
      const typed = ctx.valueOf(object).every((v) => v.kind === "GR" || v.kind === "GQ");
      note(node, name, object, args, typed, ctx);
    }
    const typed = kinds(object, ctx);
    if (name === "get") noteGet(node, object, args, ctx);
    const other = typed.has("GR") && (name === undefined || !QUIET.has(name));
    if (args.length > 0 && globalOf(object, ctx) === undefined && (other || (name !== undefined && KEY_SELECTIONS.has(name)))) keyed.push({ on: object, args });
    if (other || (name !== undefined && (ROW_VALUES.has(name) || (QUERY_READS.has(name) && typed.has("GQ"))))) rowReads.push(object);
  };

  /** `get(field, value)` loads the first row its condition selects (FIX-198); undefined, or a spread: arguments the analyzer cannot see. */
  const noteGet = (node: AnyNode, on: AnyNode, given: ReadonlyArray<AnyNode | null> | undefined, ctx: WalkContext): void => {
    const typed = kinds(on, ctx);
    const args = given?.some((a) => a === null || a.type === "SpreadElement") ? undefined : (given as readonly AnyNode[] | undefined);
    if ((args && args.length !== 2) || !(typed.has("GR") || typed.has("Unknown"))) return;
    const [field, value] = args ?? [];
    uses.push({ kind: "field", node: field ?? node, how: "get", on, field, op: "=", value, direct: false, loose: !typed.has("GR"), apart: "get" });
  };

  /** A record of a GlideMultiple class made without `new`, or of a class under a name the value model does not type (FIX-198). */
  const noteMade = (node: AnyNode, ctx: WalkContext): void => {
    const made = multipleMade(node, ctx);
    if (made) constructed.set(`new@${node.start}`, made.table);
  };

  /**
   * A method of a record handed to an array's method with the record as `this`
   * (`ids.forEach(d.get, d)`, also through `.call`, `.apply` and `Array.from`): it runs with what the array holds.
   */
  const onRecordCallback = (node: CallExpression, name: string | undefined, object: AnyNode, ctx: WalkContext): void => {
    const through = name === "call" || name === "apply" ? (object.type === "MemberExpression" ? nameOf(object, ctx) : undefined) : name;
    if (through === undefined || !(ELEMENT_CALLBACKS.has(through) || through === "from")) return;
    const given = (node.arguments as readonly AnyNode[]).flatMap((a): readonly AnyNode[] => {
      const n = a.type === "SpreadElement" ? a : unwrap(a);
      return n.type === "ArrayExpression" && name === "apply" ? n.elements.filter((e) => e !== null) : [n];
    });
    if (given.some((a) => a.type !== "SpreadElement" && ownFunction(a, ctx))) return;
    for (const on of given) {
      if (on.type === "SpreadElement") continue;
      const held = kinds(on, ctx);
      if (!held.has("GR") && !held.has("GQ")) continue;
      uses.push({ kind: "taken", node, how: through, on });
      keyed.push({ on, args: undefined });
    }
  };

  /**
   * Where the value of `node` goes, `chain` being the nodes around it: up through what hands it on
   * unchanged or as a copy whose elements are the same.
   */
  const going = (node: AnyNode, chain: readonly AnyNode[], ctx: WalkContext): Going => {
    let child = node;
    for (let i = chain.length - 1; i >= 0; child = chain[i--]!) {
      const p = chain[i]!;
      switch (p.type) {
        case "LogicalExpression":
        case "ChainExpression":
        case "ParenthesizedExpression":
          continue;
        case "ConditionalExpression":
          if (p.test === child) return "read";
          continue;
        case "SequenceExpression":
          if (p.expressions[p.expressions.length - 1] !== child) return "read";
          continue;
        case "MemberExpression": {
          if (p.object !== child) return "read";
          const name = staticPropertyName(p);
          const grand = chain[i - 1];
          if (grand?.type === "CallExpression" && grand.callee === p) {
            if (name === undefined || !PURE.has(name)) return "away";
            if (TEXT_RESULTS.has(name) || name === "split") return "read";
            i--;
            continue;
          }
          if (memberWritten(p, grand)) return "away";
          if (name === "length") return "read";
          continue;
        }
        case "BinaryExpression":
        case "UnaryExpression":
        case "TemplateLiteral":
        case "IfStatement":
        case "WhileStatement":
        case "DoWhileStatement":
        case "ForStatement":
        case "SwitchStatement":
        case "ExpressionStatement":
        case "ForInStatement":
          return "read";
        case "ForOfStatement": {
          if (p.right !== child) return "away";
          const left = p.left.type === "VariableDeclaration" ? p.left.declarations[0]?.id : p.left;
          return left?.type === "Identifier" ? { into: left } : "away";
        }
        case "VariableDeclarator":
          return p.id.type === "Identifier" ? { into: p.id } : "away";
        case "AssignmentExpression":
          if (p.operator === "+=") return "read";
          return p.right === child && p.left.type === "Identifier" && chain[i - 1]?.type === "ExpressionStatement" ? { into: p.left } : "away";
        case "CallExpression": {
          // Handed to a function, it could be changed there; a record's methods and the platform's only read it.
          if (p.callee === child) return "away";
          const callee = unwrap(p.callee);
          const global = globalOf(callee, ctx);
          if (global !== undefined)
            return global.startsWith("gs.") || global.startsWith("A4S.") || CONVERSIONS.has(global) || global === "JSON.stringify" ? "read" : "away";
          if (callee.type !== "MemberExpression") return "away";
          const method = staticPropertyName(callee);
          if (method !== undefined && TEXT_RESULTS.has(method)) return "read";
          if (method === "push" && callee.object.type === "Identifier") return { into: callee.object, boxed: true };
          return ctx.valueOf(callee.object).every((v) => v.kind === "GR" || v.kind === "GQ" || v.kind === "Class") || multipleRecord(callee.object, ctx)
            ? "read"
            : "away";
        }
        case "NewExpression":
          return p.callee !== child && !kinds(p, ctx).has("Unknown") ? "read" : "away";
        default:
          return "away";
      }
    }
    return "away";
  };

  /** A list's variable, by what the script does with it here; anything not recorded may change it. */
  const onIdentifier = (node: Identifier, ctx: WalkContext): void => {
    if (node.name === "arguments" && !ctx.binding(node)) {
      const owner = [...ctx.ancestors].reverse().find((a) => a.type === "FunctionDeclaration" || a.type === "FunctionExpression");
      if (owner) readsArguments.add(owner);
      return;
    }
    const parent = ctx.parent;
    if (!parent) return;
    if (node.name === "A4S" && !ctx.binding(node)) {
      if (!paramsOnlyRead(node, ctx)) paramsChanged = true;
      return;
    }
    if (node.name === "GlideQuery" && !ctx.binding(node)) {
      // The class handed on: `parse` may be called where the analyzer does not see it.
      const aliased = parent.type === "VariableDeclarator" && parent.id.type === "Identifier";
      if (!aliased && valueFlow(node, ctx.ancestors) !== undefined) uses.push({ kind: "taken", node, how: "GlideQuery", on: undefined });
      return;
    }
    if (!ctx.binding(node)) return;
    inFunction.set(node, ctx.fn.node);
    const typed = kinds(node, ctx);
    if ((typed.has("GR") || typed.has("GQ")) && valueFlow(node, ctx.ancestors) !== undefined) {
      // A record handed on (an argument, a property, a return) may have its rows read there.
      const plain =
        (parent.type === "VariableDeclarator" && parent.id.type === "Identifier") ||
        (parent.type === "AssignmentExpression" && parent.left.type === "Identifier");
      if (!plain) {
        rowReads.push(node);
        handedOn.push(node);
      }
      return;
    }
    const grand = ctx.ancestors[ctx.ancestors.length - 2];
    const use = listUse(node, parent, grand, ctx);
    if (use) listUses.set(node, use);
  };

  const listUse = (node: Identifier, parent: AnyNode, grand: AnyNode | undefined, ctx: WalkContext): ListUse | undefined => {
    const read: ListUse = { kind: "read" };
    const handed = (to: Going): ListUse =>
      to === "read" ? read : to === "away" ? { kind: "element" } : { kind: "alias", into: to.into, boxed: to.boxed === true };
    switch (parent.type) {
      case "MemberExpression": {
        if (parent.object !== node) return read;
        const called = grand?.type === "CallExpression" && grand.callee === parent;
        const name = staticPropertyName(parent);
        if (called) {
          if (name === undefined) return undefined;
          if (PURE.has(name)) return handed(going(node, ctx.ancestors, ctx));
          const args = grand.arguments as readonly AnyNode[];
          if ((name === "push" || name === "unshift") && !args.some((a) => a.type === "SpreadElement")) return { kind: "push", args };
          const fn = args[0] && unwrap(args[0]);
          const element = ELEMENT_CALLBACKS.get(name);
          // The callback's parameter after the index is the list itself.
          if (
            args.length === 1 &&
            element !== undefined &&
            fn &&
            isFunction(fn) &&
            fn.params.length <= element + 2 &&
            !fn.params.some((p) => p.type === "RestElement")
          )
            return { kind: "walk", fn, element: fn.params[element] };
          return undefined;
        }
        if (memberWritten(parent, grand)) return undefined;
        const to = going(node, ctx.ancestors, ctx);
        if (parent.computed || name === "length") return handed(to);
        // A field of an object: what it holds may be changed through it, unless it is a row's value.
        return grand?.type === "MemberExpression" && to === "away" ? undefined : { kind: "field", to };
      }
      case "CallExpression": {
        if (parent.callee === node) return undefined;
        const callee = unwrap(parent.callee);
        if (callee.type !== "MemberExpression") return CONVERSIONS.has(globalOf(callee, ctx) ?? "") ? read : undefined;
        // Only a record's own method leaves the list as it is; another object's may have the same name.
        if (globalOf(callee, ctx)?.startsWith("gs.") || globalOf(callee, ctx) === "JSON.stringify") return read;
        const on = ctx.valueOf(callee.object);
        return adds(nameOf(callee, ctx)) && on.every((v) => v.kind === "GR" || v.kind === "GQ") ? read : undefined;
      }
      case "ForOfStatement":
        return parent.right === node ? handed(going(node, ctx.ancestors, ctx)) : undefined;
      case "ForInStatement":
        return parent.right === node ? read : undefined;
      case "BinaryExpression":
      case "UnaryExpression":
      case "TemplateLiteral":
      case "IfStatement":
        return read;
      default:
        return undefined;
    }
  };

  /** The member is written, deleted or called, not only read. */
  const memberWritten = (node: AnyNode, parent: AnyNode | undefined): boolean => {
    switch (parent?.type) {
      case "AssignmentExpression":
        return parent.left === node;
      case "UpdateExpression":
      case "ArrayPattern":
      case "AssignmentPattern":
      case "RestElement":
        return true;
      case "Property":
        return parent.value === node;
      case "UnaryExpression":
        return parent.operator === "delete";
      case "ForInStatement":
      case "ForOfStatement":
        return parent.left === node;
      case "CallExpression":
      case "NewExpression":
      case "TaggedTemplateExpression":
        return (parent.type === "TaggedTemplateExpression" ? parent.tag : parent.callee) === node;
      default:
        return false;
    }
  };

  /** True when this `A4S` only reads a parameter (`A4S.params.x`) or calls a helper: the script's parameters stay what it was given. */
  const paramsOnlyRead = (id: Identifier, ctx: WalkContext): boolean => {
    const chain = ctx.ancestors;
    const first = chain[chain.length - 1];
    if (first?.type !== "MemberExpression" || first.object !== id) return false;
    if (staticPropertyName(first) !== "params") return staticPropertyName(first) !== undefined;
    const member = chain[chain.length - 2];
    if (member?.type !== "MemberExpression" || member.object !== first) return false;
    const to = going(first, chain.slice(0, -1), ctx);
    if (typeof to !== "string") paramsHeld.push(to);
    return to !== "away";
  };

  const onMember = (node: MemberExpression, ctx: WalkContext): void => {
    const object = unwrap(node.object);
    const name = nameOf(node, ctx);
    const parent = ctx.parent;
    const called = parent?.type === "CallExpression" && parent.callee === node;
    if (!called) {
      if (name !== undefined && KEY_SETTERS.has(name)) setsKey = true;
      const typed = kinds(object, ctx);
      // A field written under a key the analyzer cannot read may be the sys_id.
      if (name === undefined && typed.has("GR") && parent?.type === "AssignmentExpression" && parent.left === node) setsKey = true;
      // A field of a row, also under a key the analyzer cannot read; on a value it cannot type, the sys_id.
      if (typed.has("GR") ? name === undefined || !adds(name) : name === "sys_id" && typed.has("Unknown")) rowReads.push(object);
    }
    if (!called && (name === undefined ? node.computed : name === "parse") && globalOf(object, ctx) === "GlideQuery") {
      uses.push({ kind: "taken", node: node.property, how: name ?? "a member of GlideQuery", on: undefined });
      return;
    }
    if (name === undefined || handled.has(node) || called || (!adds(name) && !isNull(name) && !KEY_SELECTIONS.has(name)) || RUN_CONDITIONS.has(name)) return;
    if (valueFlow(node, ctx.ancestors) === undefined || !mayBeRecord(object, ctx)) return;
    // On a value the analyzer cannot type, `where` may be any field: what runs it is read in `onCall`.
    if ((QUERY_CONDITIONS.has(name) || QUERY_NULLS.has(name)) && !kinds(object, ctx).has("GQ")) return;
    if (KEY_SELECTIONS.has(name)) keyed.push({ on: object, args: undefined });
    if (isNull(name)) {
      if (!handledNull.has(node)) uses.push({ kind: "taken", node: node.property, how: name, on: object, apart: "null" });
    } else if (!KEY_SELECTIONS.has(name)) uses.push({ kind: "taken", node: node.property, how: name, on: object });
  };

  const onFunction = (node: AnyNode, ctx: WalkContext): void => {
    inFunction.set(node, ctx.fn.node);
    guard(node, []);
  };

  const rule: WalkRule = {
    name: "kb-conditions",
    enter: {
      CallExpression: onCall,
      FunctionDeclaration: onFunction,
      FunctionExpression: onFunction,
      ArrowFunctionExpression: onFunction,
      IfStatement: (node) => guard(node, [node.test]),
      ConditionalExpression: (node) => guard(node, [node.test]),
      LogicalExpression: (node) => guard(node, [node.left]),
      SwitchStatement: (node) => guard(node, [node.discriminant, ...node.cases.map((c) => c.test)]),
      WhileStatement: onLoop,
      DoWhileStatement: onLoop,
      ForStatement: onLoop,
      ForInStatement: (node) => guard(node, [node.right], true),
      ForOfStatement: (node) => guard(node, [node.right], true),
      BreakStatement: onJump,
      ContinueStatement: onJump,
      ReturnStatement: (node, ctx) => {
        onJump(node, ctx);
        if (!node.argument) return;
        const values = returned.get(ctx.fn.node);
        if (values) values.push(node.argument);
        else returned.set(ctx.fn.node, [node.argument]);
      },
      ThrowStatement: onJump,
      AssignmentExpression(node, ctx) {
        if (node.left.type !== "MemberExpression") return;
        const of = unwrap(node.left.object);
        if (of.type === "Identifier") fieldWrites.push({ of, name: nameOf(node.left, ctx), write: node });
      },
      VariableDeclaration(node, ctx) {
        for (const d of node.declarations) if (d.init && isFunction(unwrap(d.init)) && d.id.type === "Identifier") functionTargets.set(unwrap(d.init), d.id);
        if (ctx.parent && isBlock(ctx.parent)) for (const d of node.declarations) statementOf.set(d, ctx.parent);
      },
      ExpressionStatement(node, ctx) {
        const written = unwrap(node.expression);
        if (ctx.parent && isBlock(ctx.parent) && written.type === "AssignmentExpression") statementOf.set(written, ctx.parent);
      },
      NewExpression(node, ctx) {
        const first = node.arguments[0];
        noteMade(node, ctx);
        if (kinds(node, ctx).has("Unknown")) return;
        constructed.set(`new@${node.start}`, first);
      },
      MemberExpression: onMember,
      // A tag is called with the template's text: `gr[m]`state!=7`` may add a condition.
      TaggedTemplateExpression(node, ctx) {
        noteMade(node, ctx);
        const tag = unwrap(node.tag);
        if (tag.type !== "MemberExpression") return;
        const name = nameOf(tag, ctx);
        // `gr.query`actve=false`` runs the query with the template's text (FIX-198); the other condition methods are read as members.
        if (name !== undefined && RUN_CONDITIONS.has(name) && mayBeRecord(tag.object, ctx))
          uses.push({ kind: "taken", node, how: name, on: tag.object, runs: true });
        if (!tag.computed || name !== undefined) return;
        const typed = kinds(tag.object, ctx);
        if (typed.has("GR") || typed.has("GQ")) uses.push({ kind: "taken", node, how: "a method the analyzer cannot name", on: tag.object });
      },
      Identifier: onIdentifier,
      ObjectPattern(node, ctx) {
        const parent = ctx.parent;
        const source = parent?.type === "VariableDeclarator" ? parent.init : parent?.type === "AssignmentExpression" ? parent.right : undefined;
        for (const property of node.properties) {
          if (property.type !== "Property") continue;
          const { key } = property;
          const name =
            !property.computed && key.type === "Identifier"
              ? key.name
              : key.type === "Literal"
                ? String(key.value)
                : property.computed
                  ? ctx.values.stringOf(key)
                  : undefined;
          const from = source ? kinds(source, ctx) : undefined;
          const record = from !== undefined && (from.has("GR") || from.has("GQ"));
          const parse = (name === undefined || name === "parse") && source !== undefined && source !== null && globalOf(source, ctx) === "GlideQuery";
          const condition =
            name === undefined
              ? record
              : FIELD_CONDITIONS.has(name) || name === "addEncodedQuery" || (QUERY_CONDITIONS.has(name) && (from?.has("GQ") ?? false));
          if (parse || condition) uses.push({ kind: "taken", node: property, how: name ?? "a member", on: parse ? undefined : (source ?? undefined) });
          else if (NULL_CONDITIONS.has(name ?? "") || (QUERY_NULLS.has(name ?? "") && from?.has("GQ")))
            uses.push({ kind: "taken", node: property, how: name!, on: source ?? undefined, apart: "null" });
        }
      },
    },
  };

  const reader = (ctx: FinishContext, keysOf: (node: AnyNode | undefined) => RecordKeys, calls: Runs, made: NameSources["made"]): ConditionReader => {
    const script = scriptWrites(ctx);
    const lists = heldLists(ctx, script);
    let followed: ConditionNames | undefined;
    const follow = (): ConditionNames =>
      (followed ??= conditionNames(ctx, {
        calls,
        held: lists.literal,
        filled: lists.filled,
        still: lists.still,
        script,
        written: writes,
        whole,
        made,
        ranOn: () => ranOn,
      }));
    const noRecord = (on: AnyNode | undefined): boolean => on !== undefined && follow().noRecord(on);
    const bindingOf = (n: Identifier): Binding | undefined => ctx.scopes.resolve(n);
    /** The values written to a variable, when each is an expression the script writes. */
    const written = (binding: Binding): AnyNode[] | undefined => {
      const out: AnyNode[] = [];
      for (const d of binding.definitions) {
        if ((d.kind !== "init" && d.kind !== "assign") || !d.value) return undefined;
        out.push(d.value);
      }
      return out.length > 0 ? out : undefined;
    };

    /**
     * Reads each expression once: variables that hold each other, or the same one twice, would be
     * read again for every path between them. `unread` answers past MAX_READ_DEPTH, and for an
     * expression that is being read (a variable written from itself).
     */
    const once = <T>(unread: T, read: (n: AnyNode, depth: number) => T): Read<T> => {
      const held = new Map<AnyNode, T>();
      return (expr, depth = 0) => {
        const n = unwrap(expr);
        if (held.has(n)) return held.get(n)!;
        if (depth > MAX_READ_DEPTH) return unread;
        held.set(n, unread);
        const answer = read(n, depth);
        held.set(n, answer);
        return answer;
      };
    };

    /**
     * The variable was surely written before `use` runs: by a statement before it in a block around
     * it, or, for a use in a function, before every place the function is used. Otherwise it may be
     * undefined there.
     */
    const writtenBefore = (binding: Binding, use: AnyNode): boolean =>
      binding.definitions.some((d) => {
        const block = statementOf.get(d.node);
        if (!block || (d.kind !== "init" && (d.kind !== "assign" || d.operator !== "="))) return false;
        return block.start <= use.start && use.end <= block.end && d.node.end <= use.start && inFunction.get(d.target) === inFunction.get(use);
      });
    const settledBy = (writtenBefore: (binding: Binding, use: AnyNode) => boolean): ((binding: Binding, use: AnyNode) => boolean) => {
      const settledIn = new Map<Binding, Map<AnyNode, boolean>>();
      return (binding, use) => {
        if (binding.definitions.length > MAX_READ_WRITES) return false;
        if (binding.definitions.some((d) => d.kind === "function" || d.kind === "param" || d.kind === "class")) return true;
        if (writtenBefore(binding, use)) return true;
        const start = inFunction.get(use);
        if (!start) return false;
        let held = settledIn.get(binding);
        if (!held) settledIn.set(binding, (held = new Map()));
        // Every function from which the use is reached without a write before it, and the one it was
        // reached from: an answer found in a circle of calls holds for all of them together only.
        const from = new Map<AnyNode, AnyNode | undefined>([[start, undefined]]);
        let steps = 0;
        for (const fn of from.keys()) {
          const known = fn.type === "Program" ? false : held.get(fn);
          if (known === true) continue;
          // A function written in place is used where it is written, a declared one where its name is.
          const name = fn.type === "FunctionDeclaration" ? fn.id : undefined;
          const uses = known === false ? undefined : fn.type !== "FunctionDeclaration" ? [fn] : name && bindingOf(name)?.references.filter((id) => id !== name);
          steps += 1 + (uses?.length ?? 0);
          const open = (steps > MAX_CALL_STEPS ? undefined : uses)?.filter((id) => !writtenBefore(binding, id)).map((id) => inFunction.get(id));
          if (!open || open.includes(undefined)) {
            for (let at: AnyNode | undefined = fn; at; at = from.get(at)) held.set(at, false);
            return false;
          }
          for (const next of open) if (!from.has(next!)) from.set(next!, fn);
        }
        for (const fn of from.keys()) held.set(fn, true);
        return true;
      };
    };
    const settled = settledBy(writtenBefore);

    /** Whether every variable `expr` takes its value from was written before it is read there. */
    const certainBy = (settled: (binding: Binding, use: AnyNode) => boolean): ((expr: AnyNode) => boolean) => {
      const certainMemo = new Map<AnyNode, boolean>();
      const certainIn = new Set<Binding>();
      return (expr) => {
        const known = certainMemo.get(expr);
        if (known !== undefined) return known;
        const seen = new Set<Binding>();
        const queue: AnyNode[] = [expr];
        let answer = true;
        for (let steps = 0, n = queue.pop(); n && answer; n = queue.pop()) {
          if (++steps > MAX_SOURCE_STEPS) answer = false;
          else if (n.type === "Identifier") {
            const binding = bindingOf(n);
            if (!binding) answer = n.name !== "undefined";
            else if (!settled(binding, n)) answer = false;
            else if (!seen.has(binding) && !certainIn.has(binding)) {
              seen.add(binding);
              for (const d of binding.definitions) if (d.value) queue.push(d.value);
            }
          } else if (!isFunction(n))
            for (const { key, node } of childrenOf(n))
              if (!(n.type === "MemberExpression" && key === "property" && !n.computed) && !(n.type === "Property" && key === "key")) queue.push(node);
        }
        // Only an answer found for all of them holds for each.
        if (answer) for (const binding of seen) certainIn.add(binding);
        certainMemo.set(expr, answer);
        return answer;
      };
    };
    const certain = certainBy(settled);
    // For the names of a condition's field, a write on every path counts too (FIX-198).
    const assignments = assigned(ctx.program);
    const writes = {
      ...assignments,
      before: settledBy((binding, use) => inFunction.get(use) !== undefined && assignments.before(binding, use)),
    };
    const whole = certainBy(writes.before);

    const merge = <T>(sets: ReadonlyArray<readonly T[] | undefined>): T[] | undefined => {
      const out = new Set<T>();
      for (const set of sets) {
        if (!set) return undefined;
        for (const value of set) out.add(value);
      }
      return out.size > 0 && out.size <= MAX_UNION ? [...out] : undefined;
    };

    const strings: Read<readonly string[] | undefined> = once(undefined, (n, depth) => {
      const values = ctx.valueOf(n);
      if (values.every((v) => v.kind === "Str")) return certain(n) ? values.map((v) => (v as { value: string }).value) : undefined;
      switch (n.type) {
        case "Literal":
          if (n.value === null && !n.regex) return [""];
          return typeof n.value === "number" || typeof n.value === "boolean" ? [String(n.value)] : undefined;
        case "UnaryExpression": {
          const number = unwrap(n.argument);
          return n.operator === "-" && number.type === "Literal" && typeof number.value === "number" ? [String(-number.value)] : undefined;
        }
        case "Identifier": {
          const binding = bindingOf(n);
          return binding && settled(binding, n) ? merge((written(binding) ?? [undefined]).map((v) => v && strings(v, depth + 1))) : undefined;
        }
        case "MemberExpression": {
          const value = constant(n);
          return value && strings(value, depth + 1);
        }
        case "ConditionalExpression":
          return merge([strings(n.consequent, depth + 1), strings(n.alternate, depth + 1)]);
        case "CallExpression":
          return globalOf(n.callee, ctx) === "gs.getUserID" && n.arguments.length === 0 ? [SESSION_USER_ID] : undefined;
        default:
          return undefined;
      }
    });

    /** The list or object literal a variable holds, when nothing in the script changes it: an element handed on is text, or the reader does not read it. */
    const heldListOf = new Map<Binding, AnyNode | undefined>();
    const heldList = (binding: Binding): AnyNode | undefined => {
      if (heldListOf.has(binding)) return heldListOf.get(binding);
      const only = binding.definitions.length === 1 ? binding.definitions[0]! : undefined;
      const value = only?.kind === "init" && only.value ? unwrap(only.value) : undefined;
      const literal = value?.type === "ArrayExpression" || value?.type === "ObjectExpression";
      const own = new Set<Identifier>(binding.declarations);
      const plain = literal && binding.references.every((id) => own.has(id) || ["read", "element", "alias", "field"].includes(listUses.get(id)?.kind ?? ""));
      heldListOf.set(binding, plain ? value : undefined);
      return plain ? value : undefined;
    };
    type ObjectNode = Extract<AnyNode, { type: "ObjectExpression" }>;
    const writtenObjects = (expr: AnyNode): readonly ObjectNode[] => {
      const found = new Set<ObjectNode>();
      const seen = new Set<AnyNode>();
      const stack: AnyNode[] = [expr];
      for (let next = stack.pop(); next && seen.size <= MAX_READ_DEPTH; next = stack.pop()) {
        const n = unwrap(next);
        if (seen.has(n)) continue;
        seen.add(n);
        if (n.type === "ObjectExpression") {
          found.add(n);
          for (const p of n.properties) if (p.type === "SpreadElement") stack.push(p.argument);
        } else if (n.type === "Identifier") {
          const binding = bindingOf(n);
          const value = binding && lists.literal(binding);
          if (value) stack.push(value);
        } else if (n.type === "ConditionalExpression") stack.push(n.consequent, n.alternate);
        else if (n.type === "LogicalExpression") stack.push(n.left, n.right);
        else if (n.type === "CallExpression" && globalOf(n.callee, ctx) === "Object.assign")
          for (const arg of n.arguments) if (arg.type !== "SpreadElement") stack.push(arg);
      }
      return [...found];
    };

    /** What `STATES.CLOSED` holds, for an object literal in a variable that nothing changes. */
    const constant = (n: MemberExpression): AnyNode | undefined => {
      const object = unwrap(n.object);
      const name = staticPropertyName(n);
      const binding = object.type === "Identifier" ? bindingOf(object) : undefined;
      const held = binding && name !== undefined && settled(binding, object) ? heldList(binding) : undefined;
      if (held?.type !== "ObjectExpression") return undefined;
      let value: AnyNode | undefined;
      for (const p of held.properties) {
        if (p.type !== "Property" || p.computed || p.kind !== "init") return undefined;
        const key = p.key.type === "Identifier" ? p.key.name : p.key.type === "Literal" ? String(p.key.value) : undefined;
        if (key === name) value = p.value;
      }
      return value;
    };

    const list: Read<readonly string[] | undefined> = once(undefined, (n, depth) => {
      if (n.type === "ArrayExpression") {
        const out: string[] = [];
        for (const element of n.elements) {
          const read = element && element.type !== "SpreadElement" ? strings(element) : undefined;
          if (!read) return undefined;
          out.push(...read);
        }
        return out;
      }
      if (n.type === "Identifier") {
        const binding = bindingOf(n);
        const held = binding && settled(binding, n) ? heldList(binding) : undefined;
        if (held?.type === "ArrayExpression") return list(held, depth + 1);
      }
      if (n.type === "CallExpression") {
        const callee = unwrap(n.callee);
        if (callee.type === "MemberExpression" && staticPropertyName(callee) === "join") {
          const [separator] = n.arguments;
          if (n.arguments.length > 1 || separator?.type === "SpreadElement") return undefined;
          if (separator && ctx.values.stringOf(separator)?.trim() !== ",") return undefined;
          const object = unwrap(callee.object);
          return object.type === "ArrayExpression" || object.type === "Identifier" ? list(object, depth + 1) : undefined;
        }
      }
      return strings(n, depth + 1);
    });

    const query: Read<QueryText | undefined> = once(undefined, (n, depth) => {
      const read = fragments(n, depth);
      // Text that starts with `^` is added to a query: conditions that negate nothing stand for what it follows.
      return read && { ...read, texts: read.texts.map((text) => (text.startsWith("^") ? `${BEFORE}${text}` : text)) };
    });
    /**
     * The texts an expression may give a query, UNKNOWN_OPERAND for each part that is not read:
     * one for every combination of the texts its variables may hold. For a variable built step by
     * step (`q += '^state!=7'`, `q = q + '^…'`), each step alone stands for the steps before it,
     * as a step that starts with `^` ends the condition before it. Undefined when a part that is
     * not read may hold conditions the script spells, when a step may go on with a condition begun
     * before it, and past MAX_QUERY_TEXTS.
     */
    const fragments: Read<QueryText | undefined> = once(undefined, (n, depth) => {
      const known = strings(n, depth);
      if (known) return { texts: known.map(unmarked), copies: [] };
      switch (n.type) {
        case "BinaryExpression":
          return n.operator === "+" ? joinedText(operands(n), depth) : opaque(n);
        case "TemplateLiteral":
          return joinedText(
            n.quasis.flatMap((q, i): Array<string | AnyNode> => [q.value.cooked ?? q.value.raw, ...(n.expressions[i] ? [n.expressions[i]] : [])]),
            depth,
          );
        case "ConditionalExpression":
          return either([fragments(n.consequent, depth + 1), fragments(n.alternate, depth + 1)]);
        case "LogicalExpression":
          return either([fragments(n.left, depth + 1), fragments(n.right, depth + 1)]);
        case "CallExpression": {
          const callee = unwrap(n.callee);
          const method = callee.type === "MemberExpression" ? staticPropertyName(callee) : undefined;
          if (method === "join") return joinedList(n, depth);
          if (callee.type !== "MemberExpression" || method !== "getEncodedQuery") return opaque(n);
          const copied = unwrap(callee.object);
          return keysOf(copied) === "unknown" ? undefined : { texts: [BEFORE], copies: [copied] };
        }
        case "Identifier": {
          const binding = bindingOf(n);
          if (!binding) return opaque();
          const read = heldText(binding, depth + 1);
          // A list holds what is pushed on it later too.
          const held = read?.texts.includes(PLAIN_OPERAND) && !holdsNoText(n) ? either([read, { texts: [UNKNOWN_OPERAND], copies: [] }]) : read;
          return settled(binding, n) ? held : either([held, { texts: [holdsNoText(n) ? PLAIN_OPERAND : UNKNOWN_OPERAND], copies: [] }]);
        }
        default:
          return opaque(n);
      }
    });
    /** `['active=true', 'state!=7'].join('^')`, of a list literal or one in a variable that nothing changes. */
    const joinedLists = new Map<number, Map<string, { readonly read: QueryText | undefined }>>();
    const joinedList = (n: CallExpression, depth: number): QueryText | undefined => {
      const object = unwrap((unwrap(n.callee) as MemberExpression).object);
      const binding = object.type === "Identifier" ? bindingOf(object) : undefined;
      const held = binding && settled(binding, object) ? heldList(binding) : object;
      const [separator] = n.arguments;
      const between = separator ? (separator.type === "SpreadElement" ? undefined : ctx.values.stringOf(separator)) : ",";
      if (held?.type !== "ArrayExpression" || between === undefined || n.arguments.length > 1) return opaque(n);
      const key = held.start;
      const known = joinedLists.get(key)?.get(between);
      if (known) return known.read;
      const parts: Array<string | AnyNode> = [""];
      for (const [i, element] of held.elements.entries()) {
        if (!element || element.type === "SpreadElement") return opaque(n);
        parts.push(...(i > 0 ? [between] : []), element);
      }
      const read = joinedText(parts, depth, true);
      if (!joinedLists.has(key)) joinedLists.set(key, new Map());
      joinedLists.get(key)!.set(between, { read });
      return read;
    };
    const heldTexts = new Map<Binding, QueryText | undefined>();
    const heldText = (binding: Binding, depth: number): QueryText | undefined => {
      if (heldTexts.has(binding)) return heldTexts.get(binding);
      heldTexts.set(binding, undefined);
      const parts =
        binding.definitions.length > MAX_READ_WRITES
          ? [undefined]
          : binding.definitions.map((d): QueryText | undefined => {
              if (d.kind === "compound" && d.operator === "+=" && d.node.type === "AssignmentExpression") return step(fragments(d.node.right, depth));
              if (counts(d)) return number();
              if ((d.kind !== "init" && d.kind !== "assign") || !d.value) return opaque();
              const value = unwrap(d.value);
              const all = value.type === "BinaryExpression" && value.operator === "+" ? operands(value) : [];
              const first = all[0];
              if (first !== undefined && typeof first !== "string" && first.type === "Identifier" && bindingOf(first) === binding)
                return step(joinedText(all.slice(1), depth));
              return fragments(value, depth);
            });
      const answer = parts.length > 0 ? either(parts) : { texts: [UNKNOWN_OPERAND], copies: [] };
      heldTexts.set(binding, answer);
      return answer;
    };
    const step = (read: QueryText | undefined): QueryText | undefined => (read?.texts.every((text) => text === "" || text.startsWith("^")) ? read : undefined);
    const either = (parts: ReadonlyArray<QueryText | undefined>): QueryText | undefined => {
      const texts = new Set<string>();
      const copies = new Set<AnyNode>();
      for (const part of parts) {
        if (!part) return undefined;
        for (const text of part.texts) texts.add(text);
        for (const copy of part.copies) copies.add(copy);
      }
      return texts.size <= MAX_QUERY_TEXTS ? { texts: [...texts], copies: [...copies] } : undefined;
    };
    /** The operands of a chain of `+`, in order. */
    const operands = (node: AnyNode): AnyNode[] => {
      const out: AnyNode[] = [];
      let left = node;
      while (left.type === "BinaryExpression" && left.operator === "+") {
        out.push(unwrap(left.right));
        left = unwrap(left.left);
      }
      out.push(left);
      return out.reverse();
    };
    const joinedText = (parts: ReadonlyArray<string | AnyNode>, depth: number, isText = false): QueryText | undefined => {
      let texts: string[] = [""];
      const copies = new Set<AnyNode>();
      // Numbers before the first text are added up, not joined: what they give is not read.
      let spelled = isText;
      for (const [at, part] of parts.entries()) {
        const read: QueryText | undefined = typeof part === "string" ? { texts: [unmarked(part)], copies: [] } : fragments(part, depth + 1);
        if (!read) return undefined;
        for (const copy of read.copies) copies.add(copy);
        const text = typeof part === "string" || ctx.valueOf(part).every((v) => v.kind === "Str") || read.texts.some((t) => /[=^!<>]/.test(t));
        if (texts.length * read.texts.length > MAX_QUERY_TEXTS) return undefined;
        texts =
          !spelled && !text && at > 0
            ? [[...texts, ...read.texts].some(mayHoldCondition) ? UNKNOWN_OPERAND : PLAIN_OPERAND]
            : texts.flatMap((head) => read.texts.map((tail) => head + tail));
        spelled ||= text;
        if (texts.reduce((sum, t) => sum + t.length, 0) > MAX_QUERY_LENGTH) return undefined;
      }
      return { texts: [...new Set(texts)], copies: [...copies] };
    };
    /** A part that is not read: taken for a value, unless a string of the script that negates a condition may be in it. */
    const opaque = (n?: AnyNode): QueryText | undefined =>
      unseenText() ? undefined : { texts: [n && holdsNoText(n) ? PLAIN_OPERAND : UNKNOWN_OPERAND], copies: [] };
    /** Whether a write leaves a number whatever was held before: `i++`, `i -= 2`. */
    const counts = (d: Definition): boolean => d.kind === "update" || (d.kind === "compound" && /^[-*/%]=$/.test(d.operator ?? ""));
    /** What `i++` or `i -= 2` leaves: a number, which spells no condition. */
    const number = (): QueryText | undefined => (unseenText() ? undefined : { texts: [PLAIN_OPERAND], copies: [] });
    /**
     * Whether the value can hold no `^`: a number, a sys_id a record gives, what a date or user
     * helper returns, or a list of nothing but those, joined by text without one.
     */
    const holdsNoText = (expr: AnyNode): boolean => {
      const seen = new Set<Binding>();
      const queue: AnyNode[] = [expr];
      for (let steps = 0, next = queue.pop(); next; next = queue.pop()) {
        if (++steps > MAX_SOURCE_STEPS) return false;
        const n = unwrap(next);
        if (isDate(n)) continue;
        const text = ctx.values.stringOf(n);
        if (text !== undefined) {
          if (text.includes("^")) return false;
          continue;
        }
        switch (n.type) {
          case "Literal":
            if (typeof n.value === "string" || (typeof n.value === "object" && n.value !== null)) return false;
            break;
          case "UpdateExpression":
            break;
          case "UnaryExpression":
            break;
          case "BinaryExpression":
            if (n.operator === "+") queue.push(n.left, n.right);
            break;
          case "LogicalExpression":
            queue.push(n.left, n.right);
            break;
          case "ConditionalExpression":
            queue.push(n.consequent, n.alternate);
            break;
          case "ArrayExpression":
            for (const e of n.elements) if (e) queue.push(e.type === "SpreadElement" ? e.argument : e);
            break;
          case "Identifier": {
            const binding = bindingOf(n);
            if (!binding) return false;
            if (seen.has(binding)) break;
            seen.add(binding);
            if (binding.definitions.length === 0) return false;
            let list = false;
            for (const d of binding.definitions) {
              if (counts(d) || ((d.kind === "init" || d.kind === "assign") && d.value && isDate(d.value))) continue;
              if (d.kind === "compound" && d.operator === "+=" && d.node.type === "AssignmentExpression") queue.push(d.node.right);
              else if ((d.kind === "init" || d.kind === "assign") && d.value) {
                queue.push(d.value);
                list ||= !isText(unwrap(d.value));
              } else return false;
            }
            if (!list) break;
            // A list holds what is pushed on it, if nothing else may change it.
            const changes = changesOf(binding);
            if (!changes || changes.fields || changes.elements) return false;
            queue.push(...changes.pushes);
            break;
          }
          case "MemberExpression": {
            const name = staticPropertyName(n);
            const held = unwrap(n.object);
            const of = held.type === "Identifier" ? bindingOf(held) : undefined;
            if (name === "length" && (held.type === "ArrayExpression" || (of && holdsText(of)))) break;
            if (name === "sys_id" && givesKey(held)) break;
            return false;
          }
          case "CallExpression": {
            const callee = unwrap(n.callee);
            const global = globalOf(callee, ctx);
            const args = n.arguments as readonly AnyNode[];
            if (global !== undefined) {
              if (PLAIN_CALLS.has(global) || (CONVERSIONS.has(global) && global !== "String")) break;
              if (global !== "String") return false;
              queue.push(...args);
              break;
            }
            if (callee.type !== "MemberExpression") return false;
            const name = staticPropertyName(callee);
            if (name === "getUniqueValue" && givesKey(callee.object)) break;
            if (name === "getValue" && args.length === 1 && givesKey(callee.object) && ctx.values.stringOf(args[0]!) === "sys_id") break;
            if (args.length === 0 && DATE_TEXTS.has(name ?? "") && isDate(callee.object)) break;
            if (name !== "toString" && name !== "join") return false;
            queue.push(callee.object, ...args);
            break;
          }
          default:
            return false;
        }
      }
      return true;
    };
    /** Whether the value is a date the script makes of the platform's class, or a part of one: as text, it holds only what the platform formats. */
    const isDate = (expr: AnyNode, depth = 0): boolean => {
      if (depth > MAX_READ_DEPTH || script.unread()) return false;
      const n = unwrap(expr);
      if (n.type === "NewExpression")
        return (
          DATE_CLASSES.has(globalOf(unwrap(n.callee), ctx) ?? "") && [...DATE_TEXTS, ...DATE_PARTS, "valueOf"].every((name) => script.of(name).length === 0)
        );
      if (n.type === "CallExpression") {
        const callee = unwrap(n.callee);
        return (
          callee.type === "MemberExpression" && n.arguments.length === 0 && DATE_PARTS.has(staticPropertyName(callee) ?? "") && isDate(callee.object, depth + 1)
        );
      }
      // A variable of one value: more would be followed again and again.
      const [only, ...more] = n.type === "Identifier" ? (bindingOf(n)?.definitions ?? []) : [];
      return only !== undefined && more.length === 0 && only.kind === "init" && only.value !== undefined && isDate(only.value, depth + 1);
    };
    /** Whether the value is a record whose sys_id is the platform's: the script gives none one of its own. */
    const givesKey = (n: AnyNode): boolean => {
      const values = ctx.valueOf(n);
      return (
        values.length > 0 &&
        values.every((v) => v.kind === "GR") &&
        !setsKey &&
        !script.unread() &&
        ["sys_id", "getUniqueValue", "getValue"].every((name) => script.of(name).length === 0)
      );
    };
    let unseen: { readonly text: AnyNode | undefined } | undefined;
    const unseenText = (): AnyNode | undefined => {
      unseen ??= { text: unseenNegation({ ctx, globalOf: (node) => globalOf(node, ctx), adds, isQuery }) };
      return unseen.text;
    };
    /** A record's conditions are read, and those of a record the analyzer cannot tell; those of an object of the script's own are not. */
    const isQuery = (on: AnyNode): boolean => {
      const { record } = origin(on);
      if (!record) return true;
      const values = ctx.valueOf(record);
      if (values.some((v) => v.kind === "GR" || v.kind === "GQ" || multipleName(v) !== undefined)) return true;
      if (multipleRecord(record, ctx)) return true;
      return values.some((v) => v.kind === "Unknown") && keysOf(record) === "unknown";
    };

    const tablesIn: Read<ReadonlyArray<string | null>> = once([null], (n, depth) => {
      const all = (parts: readonly AnyNode[]): ReadonlyArray<string | null> => {
        const real = parts.filter((p) => !isNothing(unwrap(p)));
        const out = new Set(real.flatMap((p) => tablesIn(p, depth + 1)));
        return real.length > 0 && out.size <= MAX_UNION ? [...out] : [null];
      };
      const multiple = multipleMade(n, ctx);
      if (multiple) return multiple.text !== undefined ? [multiple.text] : namedTables(multiple.table);
      switch (n.type) {
        case "Identifier": {
          const binding = bindingOf(n);
          const parts = binding && written(binding);
          return parts ? all(parts) : [null];
        }
        case "ConditionalExpression":
          return all([n.consequent, n.alternate]);
        case "LogicalExpression":
          return all([n.left, n.right]);
        case "SequenceExpression":
          return tablesIn(n.expressions[n.expressions.length - 1]!, depth + 1);
        case "AssignmentExpression":
          return n.operator === "=" ? tablesIn(n.right, depth + 1) : [null];
        case "NewExpression": {
          const name = globalOf(n.callee, ctx);
          // Conditions to give to another GlideQuery: on that one's table, which its copies name.
          if (name === "GlideQuery" && n.arguments.length === 0) return [];
          break;
        }
        case "CallExpression": {
          const callee = unwrap(n.callee);
          if (callee.type === "MemberExpression" && ctx.valueOf(n).every((v) => v.kind === "GQ" && v.table === null)) return tablesIn(callee.object, depth + 1);
          break;
        }
        default:
      }
      const out = new Set<string | null>();
      for (const v of ctx.valueOf(n)) out.add(v.kind === "GR" || v.kind === "GQ" ? v.table : null);
      return [...out];
    });
    const namedTables = (arg: AnyNode | undefined): ReadonlyArray<string | null> => (arg && arg.type !== "SpreadElement" ? strings(arg) : undefined) ?? [null];

    const origin = (expr: AnyNode | undefined, depth = 0): Origin => {
      if (!expr || depth > MAX_READ_DEPTH) return { record: undefined, tables: [null] };
      const n = unwrap(expr);
      if (n.type === "CallExpression") {
        const callee = unwrap(n.callee);
        const name = callee.type === "MemberExpression" ? nameOf(callee, ctx) : undefined;
        if (callee.type === "MemberExpression" && name !== undefined && CONDITION_RESULTS.has(name)) {
          const base = origin(callee.object, depth + 1);
          // The condition of a join is on the joined table.
          return name === "addJoinQuery" ? { record: base.record, tables: namedTables(n.arguments[0]) } : base;
        }
      }
      if (n.type === "Identifier" && ctx.valueOf(n).every((v) => v.kind === "Unknown")) {
        const binding = bindingOf(n);
        const parts = binding && written(binding);
        const only = parts?.length === 1 ? unwrap(parts[0]!) : undefined;
        if (only?.type === "CallExpression" || only?.type === "Identifier") return origin(only, depth + 1);
      }
      return { record: n, tables: tablesIn(n) };
    };

    const originKeys = (on: AnyNode | undefined): RecordKeys => keysOf(origin(on).record);

    let readKeys: Set<string> | undefined;
    const rowsRead = (keys: RecordKeys): boolean => {
      if (!readKeys) {
        readKeys = new Set();
        for (const node of rowReads) {
          const read = keysOf(rowRecord(node));
          for (const key of read === "unknown" ? ["unknown"] : read) readKeys.add(key);
        }
      }
      return keys === "unknown" ? readKeys.size > 0 : readKeys.has("unknown") || [...keys].some((key) => readKeys!.has(key));
    };
    /** The record a row's field is of (`gr` for `gr.caller_id.name`), or the expression itself. */
    const rowRecord = (node: AnyNode): AnyNode => {
      let n = unwrap(node);
      while (n.type === "MemberExpression" && ctx.valueOf(n).some((v) => v.kind === "Element")) n = unwrap(n.object);
      return n;
    };

    // The arguments that select the rows of each record, by record key; under `unknown`, those of a
    // record the analyzer cannot tell, which may be any.
    type Selection = { readonly args: readonly AnyNode[] } | { readonly of: AnyNode } | undefined;
    let selections: Map<string, Selection[]> | undefined;
    const selectionsOf = (keys: readonly string[]): Selection[] => {
      if (!selections) {
        const index = new Map<string, Selection[]>();
        selections = index;
        const put = (key: string, args: Selection): void => {
          const held = index.get(key);
          if (held) held.push(args);
          else index.set(key, [args]);
        };
        const add = (on: AnyNode | undefined, args: Selection): void => {
          const found = originKeys(on);
          for (const key of found === "unknown" ? ["unknown"] : found) put(key, args);
        };
        for (const use of uses) {
          // Those kept apart are in `keyed`, or compare no value (FIX-198); what is no record's is no condition.
          if ("apart" in use && use.apart) continue;
          const narrow = use.kind === "query" || use.kind === "taken" || (use.kind === "field" && (use.op === "=" || use.op === undefined));
          if ("runs" in use && use.runs && narrow && noRecord(use.on)) continue;
          if (use.kind === "taken") add(use.on, undefined);
          else if (use.kind === "nested") add(use.on, { of: use.inner });
          else if (use.kind === "query") add(use.on, use.query && { args: [use.query] });
          else add(use.on, use.field && use.op && use.value ? { args: [use.field, ...(use.op === "=" ? [] : [use.op]), use.value] } : undefined);
        }
        for (const { on, args } of keyed) add(on, args && { args });
        for (const [key, table] of constructed) if (table) put(key, { args: [table] });
      }
      return keys.flatMap((key) => selections!.get(key) ?? []);
    };

    const ownOf = (binding: Binding): ReadonlySet<Identifier> => new Set([...binding.declarations, ...binding.definitions.map((d) => d.target)]);
    /** Nothing in the script changes what the variable holds, or what is in that, through it or a variable its elements are put in. */
    const readOnlyMemo = new Map<Identifier, boolean>();
    const readOnly = (held: Identifier, boxed = false): boolean => {
      const known = readOnlyMemo.get(held);
      if (known !== undefined) return known;
      const all: Array<{ readonly id: Identifier; readonly boxed: boolean }> = [{ id: held, boxed }];
      const seen = { box: new Set<Binding>(), value: new Set<Binding>() };
      let answer = true;
      for (const { id: holder, boxed: box } of all) {
        const binding = bindingOf(holder);
        if (!binding || all.length > MAX_SOURCE_STEPS) answer = false;
        if (!answer || !binding) break;
        if (seen[box ? "box" : "value"].has(binding)) continue;
        seen[box ? "box" : "value"].add(binding);
        const own = ownOf(binding);
        for (const id of binding.references) {
          if (own.has(id)) continue;
          const use = listUses.get(id);
          const to = use?.kind === "alias" ? use : use?.kind === "field" ? use.to : use?.kind === "read" || (box && use?.kind === "push") ? "read" : "away";
          if (to === "away") answer = false;
          else if (to !== "read") all.push({ id: to.into, boxed: "boxed" in to && to.boxed === true });
        }
      }
      readOnlyMemo.set(held, answer);
      return answer;
    };
    /** No part of the script changes a parameter, a list or an object in one included. */
    let kept: boolean | undefined;
    const paramsKept = (): boolean => (kept ??= !paramsChanged && paramsHeld.every(({ into, boxed }) => readOnly(into, boxed)));

    /** What the uses of a variable do to a list it holds: undefined when one may change it unseen; `elements`: one may change a list or an object in it. */
    type Changes = { readonly pushes: readonly AnyNode[]; readonly fields: boolean; readonly elements: boolean };
    const changesMemo = new Map<Binding, Changes | undefined>();
    const changesOf = (binding: Binding): Changes | undefined => {
      if (changesMemo.has(binding)) return changesMemo.get(binding);
      const own = ownOf(binding);
      const pushes: AnyNode[] = [];
      let fields = false;
      let elements = false;
      let seen = true;
      for (const id of binding.references) {
        if (own.has(id)) continue;
        const use = listUses.get(id);
        if (!use || (use.kind === "walk" && readsArguments.has(use.fn))) {
          seen = false;
          break;
        }
        if (use.kind === "push") for (const arg of use.args) pushes.push(arg);
        fields ||= use.kind === "field";
        elements ||=
          use.kind === "element" ||
          (use.kind === "alias" && !readOnly(use.into, use.boxed)) ||
          (use.kind === "walk" && use.element !== undefined && (use.element.type !== "Identifier" || !readOnly(use.element)));
      }
      const answer: Changes | undefined = seen ? { pushes, fields, elements } : undefined;
      changesMemo.set(binding, answer);
      return answer;
    };

    const isText = (n: AnyNode): boolean => {
      if (
        n.type === "Literal" ||
        n.type === "TemplateLiteral" ||
        n.type === "BinaryExpression" ||
        n.type === "UnaryExpression" ||
        n.type === "UpdateExpression"
      )
        return true;
      if (n.type !== "CallExpression") return false;
      const callee = unwrap(n.callee);
      const global = globalOf(callee, ctx);
      if (global !== undefined) return CONVERSIONS.has(global) || PLAIN_CALLS.has(global);
      return callee.type === "MemberExpression" && TEXT_RESULTS.has(staticPropertyName(callee) ?? "");
    };
    /** Whether the variable holds text, or a list of nothing but text: what nobody can change through an element. */
    const textMemo = new Map<Binding, boolean>();
    const holdsText = (binding: Binding): boolean => {
      const known = textMemo.get(binding);
      if (known !== undefined) return known;
      // What must be text (`list` false), or text or a list of it.
      const seen: Record<"list" | "text", Set<Binding>> = { list: new Set([binding]), text: new Set() };
      const queue: Array<{ readonly expr: AnyNode; readonly list: boolean }> = [];
      const addAll = (of: Binding, asList: boolean): boolean => {
        const changes = asList ? changesOf(of) : undefined;
        if (asList && !changes) return false;
        for (const arg of changes?.pushes ?? []) queue.push({ expr: arg, list: false });
        return of.definitions.every((d) => {
          if (d.kind === "update" || d.kind === "compound") return true;
          if (d.kind === "iterate" && d.node.type === "ForInStatement") return true;
          const held = d.kind === "iterate" && d.node.type === "ForOfStatement" ? d.node.right : d.kind === "param" ? callbackOf.get(d.node) : undefined;
          if (held) queue.push({ expr: held, list: true });
          else if ((d.kind === "init" || d.kind === "assign") && d.value) queue.push({ expr: d.value, list: asList });
          else return false;
          return true;
        });
      };
      let answer = addAll(binding, true);
      for (let steps = 0, next = queue.pop(); next && answer; next = queue.pop()) {
        const n = unwrap(next.expr);
        const asList = next.list;
        const both = (...parts: AnyNode[]): boolean => (queue.push(...parts.map((expr) => ({ expr, list: asList }))), true);
        const callee = n.type === "CallExpression" ? unwrap(n.callee) : undefined;
        const method = callee?.type === "MemberExpression" ? staticPropertyName(callee) : undefined;
        if (++steps > MAX_SOURCE_STEPS) answer = false;
        else if (isText(n) || ctx.valueOf(n).every((v) => v.kind === "Str" || v.kind === "Element")) continue;
        else if (n.type === "LogicalExpression") answer = both(n.left, n.right);
        else if (n.type === "ConditionalExpression") answer = both(n.consequent, n.alternate);
        else if (n.type === "ArrayExpression" && asList) {
          answer = n.elements.every((e) => e !== null && e.type !== "SpreadElement");
          for (const e of n.elements) if (e) queue.push({ expr: e, list: false });
        } else if (n.type === "Identifier") {
          const of = bindingOf(n);
          const set = seen[asList ? "list" : "text"];
          if (!of) answer = n.name === "undefined";
          else if (!set.has(of)) answer = set.add(of) && addAll(of, asList);
        } else if (n.type === "MemberExpression") {
          // A parameter is followed where it is read: `paramsKept`.
          if (globalOf(n, ctx)?.startsWith("A4S.params.")) continue;
          if (n.computed) queue.push({ expr: n.object, list: true });
          else answer = false;
        } else if (callee?.type === "MemberExpression" && asList && (method === "split" || method === "slice" || method === "concat")) {
          if (method !== "split") queue.push(...[callee.object, ...(n as CallExpression).arguments].map((expr) => ({ expr, list: true })));
        } else answer = false;
      }
      textMemo.set(binding, answer);
      return answer;
    };

    /** The sources of a variable, and of what every record is selected by, found once for all writes. */
    const heldSources = new Map<Binding | "unknown", Sources>();
    const sourceMemo = new Map<AnyNode, Sources>();
    const sources = (record: AnyNode | undefined, extra: readonly AnyNode[]): Sources => {
      const keys = keysOf(record);
      if (!record || keys === "unknown") return "unknown";
      const known = sourceMemo.get(record);
      if (known) return known;
      const parts: Sources[] = [everyRecord()];
      for (const by of selectionsOf([...keys])) {
        if (by === undefined) parts.push("unknown");
        else if ("of" in by) parts.push(traced((trace) => trace.selected(keysOf(by.of))));
        else for (const arg of by.args) parts.push(sourcesOf(arg));
      }
      for (const arg of extra) parts.push(sourcesOf(arg));
      const answer: Sources = parts.includes("unknown") ? "unknown" : distinct(parts.flatMap((part) => part as readonly RecordKeys[]));
      sourceMemo.set(record, answer);
      return answer;
    };
    const distinct = (found: readonly RecordKeys[]): readonly RecordKeys[] => [
      ...new Map(found.map((keys) => [keys === "unknown" ? keys : [...keys].sort().join(" "), keys])).values(),
    ];
    /** The sources of what a record the analyzer cannot tell is selected by: it may be any record. */
    const everyRecord = (): Sources => {
      let found = heldSources.get("unknown");
      if (!found) heldSources.set("unknown", (found = traced((trace) => trace.selected(new Set()))));
      return found;
    };
    const sourcesOf = (expr: AnyNode): Sources => {
      let n = unwrap(expr);
      // `ids.join(',')` holds what `ids` does.
      while (n.type === "CallExpression" && n.arguments.every((a) => a.type === "Literal")) {
        const callee = unwrap(n.callee);
        if (callee.type !== "MemberExpression" || globalOf(callee, ctx) !== undefined || !PURE.has(nameOf(callee, ctx) ?? "")) break;
        n = unwrap(callee.object);
      }
      const binding = n.type === "Identifier" ? bindingOf(n) : undefined;
      if (!binding) return traced((trace) => trace.follow(n));
      let found = heldSources.get(binding);
      if (!found) heldSources.set(binding, (found = traced((trace) => trace.follow(n))));
      return found;
    };

    /** Follows values from where `start` begins, in at most MAX_SOURCE_STEPS steps. */
    const traced = (start: (trace: { selected: (of: RecordKeys) => boolean; follow: (expr: AnyNode) => boolean }) => boolean): Sources => {
      const found: RecordKeys[] = [];
      const seenBindings = new Set<Binding>();
      const seenKeys = new Set<string>();
      let steps = 0;

      const selected = (of: RecordKeys): boolean => {
        if (of === "unknown") return false;
        const fresh = [...of, "unknown"].filter((key) => !seenKeys.has(key));
        for (const key of fresh) seenKeys.add(key);
        // The conditions of another query given to this one select as that query does; no row of it is read.
        return selectionsOf(fresh).every((by) => by !== undefined && ("of" in by ? selected(keysOf(by.of)) : by.args.every(follow)));
      };
      const readFrom = (node: AnyNode): boolean => {
        // What a stream's own function returns is not followed.
        if (ctx.valueOf(node).some((v) => v.kind === "GQ" && v.chain.some((step) => STREAM_RESULTS.has(chainStep(step).method)))) return false;
        const of = keysOf(rowRecord(node));
        if (of === "unknown") return false;
        found.push(of);
        return selected(of);
      };
      const followBinding = (binding: Binding): boolean => {
        if (seenBindings.has(binding)) return true;
        seenBindings.add(binding);
        steps += binding.definitions.length;
        if (steps > MAX_SOURCE_STEPS) return false;
        let changeable = false;
        let rows = true;
        if (binding.definitions.length === 0) return false;
        for (const d of binding.definitions) {
          if (d.kind === "update") continue;
          if (d.kind === "compound" && d.node.type === "AssignmentExpression") {
            if (!follow(d.node.right)) return false;
          } else if (d.kind === "iterate" && (d.node.type === "ForOfStatement" || d.node.type === "ForInStatement")) {
            if (!follow(d.node.right)) return false;
            changeable = true;
          } else if (d.kind === "param" && isFunction(d.node)) {
            // An element callback's parameters hold what its list or stream holds.
            const of = callbackOf.get(d.node);
            if (!of || !follow(of)) return false;
            changeable = true;
            if (ctx.valueOf(of).every((v) => v.kind === "GQ")) continue;
          } else if ((d.kind === "init" || d.kind === "assign") && d.value) {
            if (!follow(d.value)) return false;
            changeable ||= !isText(unwrap(d.value));
          } else return false;
          rows = false;
        }
        if (!changeable) return true;
        // A list is what is written to it and pushed on it, if nothing else may change it.
        const changes = changesOf(binding);
        return changes !== undefined && (rows || !changes.fields) && (!changes.elements || holdsText(binding)) && changes.pushes.every(follow);
      };
      const isHolder = (e: AnyNode): boolean => ["ArrayExpression", "ObjectExpression"].includes(unwrap(e).type);

      /** Follows one expression; false when a part of it cannot be followed. */
      let deep = 0;
      const follow = (expr: AnyNode): boolean => {
        if (++steps > MAX_SOURCE_STEPS || deep >= MAX_SOURCE_DEPTH) return false;
        deep++;
        const answer = followed(expr);
        deep--;
        return answer;
      };
      const followed = (expr: AnyNode): boolean => {
        const n = unwrap(expr);
        const values = ctx.valueOf(n);
        if (values.every((v) => v.kind === "Str")) return true;
        if (values.some((v) => v.kind === "GR" || v.kind === "GQ")) return readFrom(n);
        switch (n.type) {
          case "Literal":
            return true;
          case "TemplateLiteral":
            return n.expressions.every(follow);
          case "UnaryExpression":
            return follow(n.argument);
          case "BinaryExpression":
            return follow(n.left) && follow(n.right);
          case "LogicalExpression":
            return follow(n.left) && follow(n.right);
          case "ConditionalExpression":
            return follow(n.consequent) && follow(n.alternate);
          case "SequenceExpression":
            return follow(n.expressions[n.expressions.length - 1]!);
          case "AssignmentExpression":
            return n.operator === "=" && follow(n.right);
          case "ArrayExpression":
            // A list or an object in it could be changed through another name.
            return n.elements.every((e) => e === null || (!isHolder(e) && follow(e.type === "SpreadElement" ? e.argument : e)));
          case "ObjectExpression":
            return n.properties.every((p) => p.type === "Property" && !p.computed && !isHolder(p.value) && follow(p.value));
          case "Identifier": {
            const binding = bindingOf(n);
            return binding ? followBinding(binding) : n.name === "undefined";
          }
          case "MemberExpression": {
            if (globalOf(n, ctx)?.startsWith("A4S.params.")) return paramsKept();
            if (values.every((v) => v.kind === "Element")) return readFrom(n);
            return (!n.computed || follow(n.property)) && follow(n.object);
          }
          case "CallExpression": {
            const callee = unwrap(n.callee);
            const args = n.arguments as readonly AnyNode[];
            const global = globalOf(callee, ctx);
            if (global !== undefined && !global.startsWith("A4S.")) return (CONVERSIONS.has(global) || PLAIN_CALLS.has(global)) && args.every(follow);
            const name = callee.type === "MemberExpression" ? nameOf(callee, ctx) : undefined;
            if (callee.type !== "MemberExpression" || name === undefined) return false;
            if (name === "getEncodedQuery") return selected(keysOf(callee.object));
            return (PURE.has(name) || ROW_VALUES.has(name)) && follow(callee.object) && args.every(follow);
          }
          default:
            return false;
        }
      };
      return start({ selected, follow }) ? distinct(found) : "unknown";
    };

    /** The guards by where they start, each with the one around it. */
    let placed: Guard[] | undefined;
    const guardAt = (at: AnyNode): Guard | undefined => {
      if (!placed) {
        placed = [...guards].sort((a, b) => a.node.start - b.node.start || b.node.end - a.node.end);
        const open: Guard[] = [];
        for (const g of placed) {
          g.tests.sort((a, b) => a.from - b.from);
          while (open.length > 0 && open[open.length - 1]!.node.end <= g.node.start) open.pop();
          g.up = open[open.length - 1];
          open.push(g);
        }
      }
      let low = 0;
      let high = placed.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (placed[mid]!.node.start <= at.start) low = mid + 1;
        else high = mid;
      }
      let g: Guard | undefined = placed[low - 1];
      while (g && g.node.end < at.end) g = g.up;
      return g;
    };
    let tables: Set<AnyNode> | undefined;
    const deciderMemo = new Map<AnyNode, RecordKeys>();
    const deciders = (record: AnyNode | undefined, extra: readonly AnyNode[], at?: AnyNode): RecordKeys => {
      const memoOn = at ?? record;
      const known = memoOn && deciderMemo.get(memoOn);
      if (known) return known;
      const found = new Set<string>();
      let unknown = false;
      let steps = 0;
      const seenBindings = new Map<Binding, boolean>();
      const seenKeys = new Set<string>();
      const seenTests = new Set<AnyNode>();
      const seenFunctions = new Set<AnyNode>();
      /** How many of a guard's tests are taken, for a place and for a value: none is looked at twice. */
      const taken = { place: new Map<Guard, number>(), value: new Map<Guard, number>() };
      // Parts still to read: a list and not calls in calls, so no depth ends the search.
      const todo: Array<{ readonly node: AnyNode; readonly test: boolean }> = [];
      const selecting = (keys: Iterable<string>): void => {
        const fresh = [...keys].filter((key) => !seenKeys.has(key));
        for (const key of fresh) seenKeys.add(key);
        for (const by of selectionsOf(fresh)) {
          if (by === undefined) continue;
          if ("of" in by) {
            const of = keysOf(by.of);
            if (of !== "unknown") selecting(of);
            continue;
          }
          const last = by.args[by.args.length - 1];
          // The table a record is made on selects no row.
          if (!last || (tables ??= new Set([...constructed.values()].flatMap((t) => t ?? []))).has(last)) continue;
          for (const arg of by.args) todo.push({ node: arg, test: false });
          under(last);
        }
      };
      /**
       * The tests around `at`; of a value put in `held`, those that do not hold every use of it too;
       * of a value the function `within` returns, those in it.
       */
      const under = (from: AnyNode, held?: Binding, within?: AnyNode): void => {
        for (let g = guardAt(from); g; g = g.up) {
          if (++steps > MAX_SOURCE_STEPS) return;
          if (held) {
            const uses = held.references;
            if (uses[0]!.start >= g.node.start && uses[uses.length - 1]!.end <= g.node.end) return;
          }
          const upTo = taken[held || within ? "value" : "place"];
          let next = upTo.get(g) ?? 0;
          for (; next < g.tests.length && g.tests[next]!.from <= from.start; next++) {
            const { test, walks } = g.tests[next]!;
            if ((walks && !held && !within) || seenTests.has(test)) continue;
            seenTests.add(test);
            todo.push({ node: test, test: true });
          }
          upTo.set(g, next);
          if (g.node === within) return;
          if (!isFunction(g.node) || seenFunctions.has(g.node)) continue;
          seenFunctions.add(g.node);
          for (const call of calledAt(g.node)) under(call, held);
        }
      };
      /** Where a function with a name is used. */
      const calledAt = (fn: AnyNode): readonly AnyNode[] => {
        const binding = functionNames().get(fn);
        if (!binding) return [];
        const own = ownOf(binding);
        return binding.references.filter((id) => !own.has(id));
      };
      const held = (binding: Binding, test: boolean): void => {
        const before = seenBindings.get(binding);
        if (before === true || before === test) return;
        seenBindings.set(binding, test);
        for (const d of binding.definitions) {
          if (++steps > MAX_SOURCE_STEPS) return;
          if (d.kind === "update") under(d.node, binding);
          else if (d.value) {
            todo.push({ node: d.value, test });
            under(d.value, binding);
          } else if (d.node.type === "AssignmentExpression") {
            todo.push({ node: d.node.right, test });
            under(d.node, binding);
          } else if (d.node.type === "ForOfStatement" || d.node.type === "ForInStatement") todo.push({ node: d.node.right, test });
          else if (d.kind === "param" && callbackOf.has(d.node)) todo.push({ node: callbackOf.get(d.node)!, test });
          else if (d.kind === "param" && isFunction(d.node)) passed(d.node, d.target, test);
          // A test that calls a function of the script is decided by what that reads, a value by what it returns.
          else if (isFunction(d.node) && d.kind !== "param") todo.push({ node: test ? d.node.body : d.node, test });
        }
        for (const arg of changesOf(binding)?.pushes ?? []) {
          if (++steps > MAX_SOURCE_STEPS) return;
          todo.push({ node: arg, test });
          under(arg, binding);
        }
      };
      /** What the calls of `fn` give its parameter. A test around a call is found from the place of what runs in it. */
      const passed = (fn: FunctionNode, param: Identifier, test: boolean): void => {
        const at = fn.params.findIndex((p) => p.start <= param.start && param.end <= p.end);
        for (const callee of [fn, ...calledAt(fn)]) {
          if (++steps > MAX_SOURCE_STEPS) return;
          const args = callOf.get(callee)?.arguments ?? [];
          const one = fn.params[at]?.type !== "RestElement" && !args.slice(0, at + 1).some((a) => a.type === "SpreadElement");
          for (const arg of one ? args.slice(at, at + 1) : args) todo.push({ node: arg, test });
        }
      };
      const seenFields = new Map<string, Set<Binding>>();
      /** What is assigned to the property a variable's object is read by. */
      const heldField = (binding: Binding, name: string | undefined, test: boolean): void => {
        const key = `${test} ${name ?? ""}`;
        const seen = seenFields.get(key) ?? new Set();
        seenFields.set(key, seen);
        if (seen.has(binding)) return;
        seen.add(binding);
        for (const write of fieldsOf(binding, name)) {
          if (++steps > MAX_SOURCE_STEPS) return;
          todo.push({ node: write.right, test });
          under(write, binding);
        }
      };
      const keys = keysOf(record);
      if (keys !== "unknown") selecting(keys);
      for (const arg of extra) todo.push({ node: arg, test: false });
      if (at) {
        under(at);
        // What a GlideMultiple record writes is written where it is run, not where it is made.
        for (const run of executes) {
          const of = keysOf(run.on);
          if (keys === "unknown" || of === "unknown" || [...of].some((key) => keys.has(key))) under(run.at);
        }
      }
      while (todo.length > 0 && steps <= MAX_SOURCE_STEPS) {
        const { node, test } = todo.pop()!;
        steps++;
        const values = ctx.valueOf(node);
        if (node.type === "Literal") continue;
        if (values.some((v) => v.kind === "GR" || v.kind === "GQ" || v.kind === "Element")) {
          const of = keysOf(rowRecord(node));
          if (of === "unknown") unknown ||= test;
          else {
            if (test) for (const key of of) found.add(key);
            selecting(of);
          }
          if (node.type === "Identifier") continue;
        }
        if (node.type === "Identifier") {
          const binding = bindingOf(node);
          if (binding) held(binding, test);
          continue;
        }
        if (node.type === "ConditionalExpression" && !test) {
          todo.push({ node: node.test, test: true }, { node: node.consequent, test }, { node: node.alternate, test });
          continue;
        }
        if (isFunction(node) && !test) {
          const values = node.body.type === "BlockStatement" ? (returned.get(node) ?? []) : [node.body];
          for (const value of values) {
            todo.push({ node: value, test });
            under(value, undefined, node);
          }
          continue;
        }
        if (node.type === "MemberExpression") {
          const of = unwrap(node.object);
          const binding = of.type === "Identifier" ? bindingOf(of) : undefined;
          if (binding) heldField(binding, nameOf(node, ctx), test);
        }
        for (const child of childrenOf(node)) {
          // A member's or a property's own name reads nothing.
          if (
            (node.type === "MemberExpression" && child.key === "property" && !node.computed) ||
            (node.type === "Property" && child.key === "key" && !node.computed)
          )
            continue;
          todo.push({ node: child.node, test });
        }
      }
      if (steps > MAX_SOURCE_STEPS) unknown = true;
      const answer: RecordKeys = unknown ? new Set([...found, "unknown"]) : found;
      if (memoOn) deciderMemo.set(memoOn, answer);
      return answer;
    };
    /** What is assigned to the properties of each variable, by name; `undefined` where the name is unknown. */
    let fieldsBy: Map<Binding, Map<string | undefined, AssignmentExpression[]>> | undefined;
    const fieldsOf = (binding: Binding, name: string | undefined): readonly AssignmentExpression[] => {
      if (!fieldsBy) {
        fieldsBy = new Map();
        for (const field of fieldWrites) {
          const of = bindingOf(field.of);
          if (!of) continue;
          const names = fieldsBy.get(of) ?? new Map<string | undefined, AssignmentExpression[]>();
          fieldsBy.set(of, names);
          const writes = names.get(field.name);
          if (writes) writes.push(field.write);
          else names.set(field.name, [field.write]);
        }
      }
      const names = fieldsBy.get(binding);
      if (!names) return [];
      return name === undefined ? [...names.values()].flat() : [...(names.get(name) ?? []), ...(names.get(undefined) ?? [])];
    };
    let named: Map<AnyNode, Binding> | undefined;
    const functionNames = (): ReadonlyMap<AnyNode, Binding> => {
      if (named) return named;
      named = new Map();
      for (const g of guards) {
        if (!isFunction(g.node)) continue;
        const id = g.node.id ?? functionTargets.get(g.node);
        const binding = id && bindingOf(id as Identifier);
        if (binding) named.set(g.node, binding);
      }
      return named;
    };

    return {
      origin,
      deciders,
      strings,
      list,
      query,
      unseenText,
      rowsRead,
      sources,
      names: (expr) => follow().names(expr),
      records: (expr) => follow().records(expr),
      noRecord,
      unset: (n) => follow().unset(n),
      fieldUnread: (n) => follow().fieldUnread(n),
      isLocal: (id) => follow().isLocal(id),
      handedOn: () => handedOn,
      written: writtenObjects,
    };
  };

  return { rule, uses, kept, reader };
}
