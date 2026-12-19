// Which records code the analyzer does not see may write (FIX-285 review round 3). Pure: no I/O.
//
// One predicate per record the script makes: "may be written by code the analyzer does not see". It
// holds unless every use of the record is one the walk models exactly: a method its class lists,
// called on it; a field read or set to a value that is no code (also a parameter of the script's own
// function each call of which gives such a value); a test, a comparison or a conversion; a hand-off to
// the script's own function, whose parameter, `this` or return the reading follows in turn (also one
// put on a record class's prototype, and a parameter's function each call gives); a variable of the
// script that keeps it; a platform function that only reads or prints it; the wrapper's own write path.
// Every other use is an escape, whatever its shape, of one of three kinds:
//
//   - `run`: code the analyzer does not see may run with the record as its `this` (a receiver, a
//     function put on the record under any name, a prototype it inherits from);
//   - `unlisted`: a member its class does not list is run on it (of unknown effect: FIX-152's);
//   - `handoff`: code the analyzer does not see may get the record (an argument, a list, a Map, a Set
//     or an object it is put in, a closure or a getter that hands it out, a value returned or thrown
//     where the reading does not follow it, a variable of the global object such code may read).
//
// The never list (a listed table's record, a FIX-273 control record) and FIX-159's rule (a record of a
// table the run's parameters do not name) count every escape; a record of a literal ordinary table
// counts a `run` as a write by any method (the write tier), and keeps its verdict otherwise: the
// script-include limit, and EXEC-UNMODELED for an unlisted member. `escapeCounts` holds that choice
// (the lead's call of 09:55, 2026-12-18). A use is read once for each record class and never-list place
// of its table (`escapeKey`), so the reading costs no more with the number of records or tables.

import type { AnyNode, CallExpression, Identifier, MemberExpression, NewExpression, TaggedTemplateExpression } from "../../vendor/acorn/acorn.mjs";
import { serverGlobal, stripGlobal } from "./api.js";
import { childrenOf, isFunction, parentMap, unwrap, type FunctionNode } from "./ast.js";
import {
  isReflectApply,
  mayBeReflectApply,
  mayBeUnseenCode,
  mayRebind,
  memberNameOf,
  memberWriterTargets,
  receiverHeld,
  recordMethodsHeld,
  runsAnother,
  scriptWrites,
  thisArgRuns,
  type InvocationContext,
} from "./invocations.js";
import { runsCode } from "./params-trust.js";
import { isScriptFunction, type Binding } from "./scope.js";
import { aliasedGlobalName, globalName, type AbstractValue, type ValueSet } from "./values.js";
import { NEVER_OPS, isNeverRecordTable, neverTableHits } from "../never/index.js";
import { unlistedMethodOf } from "./rules/unmodeled.js";

/** How a record escapes (see the module comment). */
export type EscapeKind = "run" | "unlisted" | "handoff";

/** The classes of a record the decision tells apart. */
export type RecordClass = "listed" | "unnamed" | "literal";

/**
 * The record classes a plain hand-off to code the analyzer does not see is an escape for: the lead's call of 09:55,
 * 2026-12-18 ("b-narrow"). A listed record (a never-list table's or a FIX-273 control record) and a record of a table
 * the run's parameters do not name are never-blocked or refused whatever the allow; a record of a literal ordinary
 * table keeps the script-include limit. A later ruling changes this one line.
 */
export const HANDOFF_ESCAPES: ReadonlySet<RecordClass> = new Set<RecordClass>(["listed", "unnamed"]);

/** Whether an escape of `kind` counts for a record of class `cls` (the one place the decision reads it). */
export function escapeCounts(kind: EscapeKind, cls: RecordClass): boolean {
  if (kind === "handoff") return HANDOFF_ESCAPES.has(cls);
  // A member its class does not list on a literal ordinary table stays EXEC-UNMODELED's (FIX-152).
  if (kind === "unlisted") return cls !== "literal";
  return true;
}

/** The class of a record of `tables` (null: a table the analyzer cannot resolve). */
export function recordClass(tables: Iterable<string | null>): RecordClass {
  let listed = false;
  for (const table of tables) {
    if (table === null) return "unnamed";
    if (isListedTable(table)) listed = true;
  }
  return listed ? "listed" : "literal";
}

/** Whether the never list has a row for `table`: a listed table's, or a table of a control's named records (FIX-273). */
export function isListedTable(table: string): boolean {
  let listed = listedTables.get(table);
  if (listed === undefined) {
    listed = isNeverRecordTable(table) || NEVER_OPS.some((op) => neverTableHits(table, op).length > 0);
    if (listedTables.size < MAX_LISTED_ANSWERS) listedTables.set(table, listed);
  }
  return listed;
}
/** Each table's answer of {@link isListedTable}, once (at most {@link MAX_LISTED_ANSWERS} kept). */
const listedTables = new Map<string, boolean>();
const MAX_LISTED_ANSWERS = 4096;

/**
 * What a use of a record is read again for: its class, and its table where the never list lists it or no literal names
 * it. A use reads the same for any other table, so the reading costs no more with the number of tables a record may
 * be of: an escape reports the first such record, and the write rules its tables (unresolved-table.ts `recordTables`).
 */
export function escapeKey(value: AbstractValue): string {
  const table = value.kind === "GR" || value.kind === "GQ" ? value.table : null;
  const place = table === null ? "?" : isListedTable(table) ? table : "*";
  return value.kind === "GR" ? `GR|${value.class}|${place}` : `GQ|${place}`;
}

/** One escape of a record. */
export interface RecordEscape {
  /** The use: where it is reported. */
  readonly at: AnyNode;
  /** The expression the record came from, for its tables (unresolved-table.ts `recordTables`). */
  readonly record: AnyNode;
  /** The record's values (GR, GQ): their tables. */
  readonly values: ValueSet;
  readonly kind: EscapeKind;
  /** What the use does, as words after "The record": "handed to code the analyzer does not see". */
  readonly how: string;
  /** Where the write rules report the same run (unresolved-table.ts keys a site by it): the member run on the record, or the call it is given to. */
  readonly site?: AnyNode;
}

/** The platform functions that only read, print or convert a record given them (no code of the script runs). */
export const READ_ONLY_SINKS: ReadonlySet<string> = new Set([
  "gs.info",
  "gs.warn",
  "gs.error",
  "gs.debug",
  "gs.print",
  "gs.log",
  "gs.logWarning",
  "gs.logError",
  "gs.addInfoMessage",
  "gs.addErrorMessage",
  "gs.getMessage",
  "gs.nil",
  "JSON.stringify",
  "String",
  "Number",
  "Boolean",
  "parseInt",
  "parseFloat",
  "isNaN",
  "isFinite",
  "encodeURIComponent",
  "encodeURI",
  "decodeURIComponent",
  "decodeURI",
  "Object.keys",
  "Object.values",
  "Object.entries",
  "Object.getOwnPropertyNames",
  "Object.isFrozen",
  "Object.isSealed",
  "Object.isExtensible",
  "Object.is",
  "Array.isArray",
]);

/** The wrapper's own write path (protocol.ts, B-614): the write rules read a record handed to it as its insert or update. */
export const WRAPPER_WRITES: ReadonlySet<string> = new Set(["A4S.mustInsert", "A4S.mustUpdate"]);

/** Whether every class of `classes` lists the method `name` (a GlideQuery's chain: any of its classes). */
export function isListedMethod(classes: readonly string[], name: string): boolean {
  return classes.length > 0 && classes.every((cls) => !unlistedMethodOf(cls, name));
}

/** The classes of a GlideQuery and what its methods give: a method of any of them is its own. */
export const QUERY_CLASSES: readonly string[] = ["GlideQuery", "Stream", "Optional"];

/** The prototypes every record inherits from: a function put on one runs on any record. */
const RECORD_PROTOTYPES: ReadonlySet<string> = new Set([
  "GlideRecord.prototype",
  "GlideRecordSecure.prototype",
  "GlideAggregate.prototype",
  "GlideQuery.prototype",
  "Object.prototype",
]);

const isRecordValue = (value: AbstractValue): boolean => value.kind === "GR" || value.kind === "GQ";

/** The methods of a record or a query that write records: run on `this`, which the write rules do not tie to the record, they count here. */
const WRITE_METHODS: ReadonlySet<string> = new Set([
  "insert",
  "update",
  "deleteRecord",
  "deleteMultiple",
  "updateMultiple",
  "insertWithReferences",
  "updateWithReferences",
  "insertOrUpdate",
]);

/** The escape context: the walk's scopes and values, and the program. */
export type EscapeContext = InvocationContext & { readonly program: AnyNode };

const escapesOf = new WeakMap<object, Map<boolean, readonly RecordEscape[]>>();

/** Each escape of each record the script makes (see the module comment), read once for each analysis. */
export function recordEscapes(ctx: EscapeContext, raw = false): readonly RecordEscape[] {
  let byRaw = escapesOf.get(ctx.values);
  if (!byRaw) escapesOf.set(ctx.values, (byRaw = new Map()));
  const known = byRaw.get(raw);
  if (known) return known;
  const found = readEscapes(ctx, raw);
  byRaw.set(raw, found);
  return found;
}

function readEscapes(ctx: EscapeContext, raw: boolean): RecordEscape[] {
  const { scopes, values } = ctx;
  const parents = parentMap(ctx.program);
  const parentOf = (node: AnyNode): AnyNode | undefined => parents.get(node);
  const writes = scriptWrites(ctx);
  const out: RecordEscape[] = [];
  /** The record values each node was read with, by {@link escapeKey}: a node is read again only for new ones. */
  const seen = new Map<AnyNode, Set<string>>();
  const queue: Array<{ node: AnyNode; vals: ValueSet; record: AnyNode }> = [];

  const enqueue = (node: AnyNode, vals: ValueSet, record: AnyNode): void => {
    let had = seen.get(node);
    if (!had) seen.set(node, (had = new Set()));
    const fresh: AbstractValue[] = [];
    for (const v of vals) {
      const key = escapeKey(v);
      if (had.has(key)) continue;
      had.add(key);
      fresh.push(v);
    }
    if (fresh.length === 0) return;
    queue.push({ node, vals: fresh, record });
  };
  /** The values a variable, a parameter or a function's `this` was not yet entered with (by {@link escapeKey}): its uses are read once for each. */
  const entered = new Map<object, Set<string>>();
  const freshFor = (owner: object, vals: ValueSet): ValueSet => {
    let had = entered.get(owner);
    if (!had) entered.set(owner, (had = new Set()));
    const fresh: AbstractValue[] = [];
    for (const v of vals) {
      const key = escapeKey(v);
      if (had.has(key)) continue;
      had.add(key);
      fresh.push(v);
    }
    return fresh;
  };
  // Index a wide call or template once. Each record argument needs its position and
  // whether a preceding spread makes that position uncertain.
  const positions = new Map<readonly AnyNode[], Map<AnyNode, number>>();
  const position = (args: readonly AnyNode[], node: AnyNode): number => {
    let byNode = positions.get(args);
    if (!byNode) {
      byNode = new Map();
      args.forEach((arg, i) => byNode!.set(arg, i));
      positions.set(args, byNode);
    }
    return byNode.get(node) ?? -1;
  };
  const spreads = new Map<readonly AnyNode[], number>();
  const firstSpread = (args: readonly AnyNode[]): number => {
    let index = spreads.get(args);
    if (index === undefined) {
      index = args.findIndex((a) => a.type === "SpreadElement");
      if (index < 0) index = Infinity;
      spreads.set(args, index);
    }
    return index;
  };
  /** Where the write rules report the same run (unresolved-table.ts keys a site by it): the member run on the record, or the call it is given to. */
  const siteOf = (at: AnyNode): AnyNode | undefined => {
    let use = at;
    let p = parentOf(use);
    while (p && (p.type === "ParenthesizedExpression" || p.type === "ChainExpression")) {
      use = p;
      p = parentOf(use);
    }
    if (p?.type === "MemberExpression" && p.object === use) return p;
    if ((p?.type === "CallExpression" || p?.type === "NewExpression") && p.callee !== use) {
      const callee = unwrap(p.callee);
      return callee.type === "MemberExpression" ? callee : p;
    }
    return undefined;
  };
  const escape = (at: AnyNode, vals: ValueSet, record: AnyNode, kind: EscapeKind, how: string, member?: MemberExpression): void => {
    const site = member ?? siteOf(at);
    out.push({ at, record, values: vals, kind, how, ...(site ? { site } : {}) });
  };

  // The function that runs a node: undefined at the top level.
  const functionOf = (node: AnyNode): FunctionNode | undefined => {
    for (let p = parentOf(node); p; p = parentOf(p)) if (isFunction(p)) return p;
    return undefined;
  };

  /**
   * Code the analyzer may not see runs in the script: the script names code it does not see. The instance's own code a
   * write runs (business rules) is not the script's: what it reads of the global object is no route the script writes.
   */
  let unseenRuns: boolean | undefined;
  const mayRunUnseen = (): boolean => {
    if (unseenRuns !== undefined) return unseenRuns;
    unseenRuns = writes.evals || writes.withs;
    // A name the script does not bind and the platform does not know (a script include, a library), or one the script
    // rebinds or that runs code from a string.
    for (const id of scopes.unresolved) {
      if (unseenRuns) break;
      if (id.name !== "undefined" && (serverGlobal(id.name) === undefined || mayRebind(id.name, ctx) || runsCode(id.name))) unseenRuns = true;
    }
    // A platform method that runs code from a string (`gs.include`, an evaluator's).
    for (const node of parents.keys()) {
      if (unseenRuns) break;
      if (node.type !== "CallExpression") continue;
      const callee = unwrap(node.callee);
      const name = callee.type === "MemberExpression" ? memberNameOf(callee, values) : undefined;
      if (name !== undefined && runsCode(name)) unseenRuns = true;
    }
    return unseenRuns;
  };

  /** A function value the script writes or declares, with its node: what the reading follows into. */
  const ownFunction = (fn: AnyNode): FunctionNode | undefined => {
    const value = unwrap(fn);
    if (value.type === "FunctionExpression" || value.type === "ArrowFunctionExpression") return value;
    // With --raw a member of the global object (`this.close` outside a function, `global.close`) is the script's own
    // function of its top level of that name, where the script writes no such member and none it cannot name.
    if (raw && value.type === "MemberExpression" && !value.computed && value.property.type === "Identifier") {
      const object = unwrap(value.object);
      const ofGlobal =
        (object.type === "ThisExpression" && !functionOf(object)) || (object.type === "Identifier" && object.name === "global" && !scopes.resolve(object));
      const name = value.property.name;
      if (!ofGlobal || writes.unnamed || writes.withs || writes.evals || writes.members.has(name)) return undefined;
      const binding = scopes.program.bindings.get(name);
      const d = binding?.definitions.length === 1 ? binding.definitions[0] : undefined;
      return d?.kind === "function" && isFunction(d.node) ? d.node : undefined;
    }
    if (value.type !== "Identifier" || !isScriptFunction(value, scopes)) return undefined;
    const binding = scopes.resolve(value);
    if (!binding || binding.definitions.length !== 1 || (raw && binding.scope === scopes.program) || binding.kind === "implicit") return undefined;
    const d = binding.definitions[0]!;
    if (d.kind === "function" && isFunction(d.node)) return d.node;
    const v = d.value && unwrap(d.value);
    return v && (v.type === "FunctionExpression" || v.type === "ArrowFunctionExpression") ? v : undefined;
  };

  /** Whether every record value lists `name` (its class's own method). */
  const listedFor = (vals: ValueSet, name: string): boolean =>
    vals.every((v) => (v.kind === "GR" ? isListedMethod([v.class], name) : v.kind === "GQ" ? QUERY_CLASSES.some((cls) => isListedMethod([cls], name)) : false));

  /** The kind of a function a call runs: the script's own, a platform one, a record's own method, or one the analyzer does not see. */
  function calleeKind(callee: AnyNode): "own" | "platform" | "record" | "unseen" {
    const fn = unwrap(callee);
    if (ownFunction(fn)) return "own";
    if (fn.type === "MemberExpression") {
      const objectValues = values.valueOf(fn.object);
      if (objectValues.length > 0 && objectValues.every(isRecordValue)) {
        const name = memberNameOf(fn, values);
        return name !== undefined && listedFor(objectValues.filter(isRecordValue), name) ? "record" : "unseen";
      }
    }
    const name = globalName(fn, scopes) ?? aliasedGlobalName(fn, scopes);
    if (name !== undefined) {
      const root = stripGlobal(name).split(".")[0]!;
      if (serverGlobal(root) !== undefined && !mayRebind(root, ctx) && !writes.on.has(root)) return "platform";
    }
    return "unseen";
  }

  /** The platform function a call runs, by its name, where it is one: `gs.info`, `JSON.stringify`. */
  const platformName = (callee: AnyNode): string | undefined => {
    const fn = unwrap(callee);
    const name = globalName(fn, scopes) ?? aliasedGlobalName(fn, scopes);
    return name === undefined ? undefined : stripGlobal(name);
  };

  /** The ECMAScript functions whose result may be a function the analyzer does not see (or code from a string). */
  const CODE_RESULTS: ReadonlySet<string> = new Set([
    "Function",
    "eval",
    "Reflect.get",
    "Reflect.apply",
    "Reflect.construct",
    "Object.assign",
    "Object.getOwnPropertyDescriptor",
  ]);
  const codeAnswers = new Map<Binding, boolean>();
  /**
   * Whether a value put on a record may be a function the analyzer does not see (review round 3: whatever the name it is
   * put under, a function the platform may run there runs with the record as `this`). A value the script writes in place
   * (a literal, a list, an object, its own function), an operator's result, what a platform function or a record's method
   * returns (no code of the script), a field or a method of a record, and a variable every write of which is one of these
   * are no such function; a parameter, a value of the global object, and what code the analyzer does not see returns may be.
   */
  /** The direct calls of the script's own function: undefined where code the analyzer does not see may call it too. */
  const callsByFunction = new Map<FunctionNode, Array<CallExpression | NewExpression | TaggedTemplateExpression> | undefined>();
  const callsOf = (fn: FunctionNode): Array<CallExpression | NewExpression | TaggedTemplateExpression> | undefined => {
    if (callsByFunction.has(fn)) return callsByFunction.get(fn);
    const climb = (node: AnyNode): { use: AnyNode; parent: AnyNode | undefined } => {
      let use = node;
      let parent = parentOf(use);
      while (parent && parent.type === "ParenthesizedExpression") {
        use = parent;
        parent = parentOf(use);
      }
      return { use, parent };
    };
    const callOf = (node: AnyNode): CallExpression | NewExpression | TaggedTemplateExpression | undefined => {
      const { use, parent } = climb(node);
      if (parent && (parent.type === "CallExpression" || parent.type === "NewExpression") && parent.callee === use) return parent;
      if (parent && parent.type === "TaggedTemplateExpression" && parent.tag === use) return parent;
      return undefined;
    };
    const answer = ((): Array<CallExpression | NewExpression | TaggedTemplateExpression> | undefined => {
      // A function run in place (`(function (v) { … })(1)`).
      const inPlace = callOf(fn);
      if (inPlace) return [inPlace];
      const parent = climb(fn).parent;
      let binding: Binding | undefined;
      if (fn.type === "FunctionDeclaration" && fn.id) binding = scopes.resolve(fn.id);
      else if (parent?.type === "VariableDeclarator" && parent.id.type === "Identifier" && parent.init && unwrap(parent.init) === fn)
        binding = scopes.resolve(parent.id);
      if (!binding || binding.definitions.length !== 1 || binding.kind === "implicit" || (raw && binding.scope === scopes.program)) return undefined;
      const calls: Array<CallExpression | NewExpression | TaggedTemplateExpression> = [];
      for (const r of readsOf(binding)) {
        const call = callOf(r);
        if (!call) return undefined;
        calls.push(call);
      }
      return calls;
    })();
    callsByFunction.set(fn, answer);
    return answer;
  };

  /**
   * What each call of the script's own function gives its parameter `binding`, and its default value: undefined where
   * code the analyzer does not see may call the function, or the parameter may get another value (another write,
   * `arguments`, a spread before it, a pattern).
   */
  const argumentsByParameter = new Map<Binding, AnyNode[] | undefined>();
  const parameterArguments = (binding: Binding): AnyNode[] | undefined => {
    if (argumentsByParameter.has(binding)) return argumentsByParameter.get(binding);
    const answer = ((): AnyNode[] | undefined => {
      if (binding.kind !== "param" || binding.definitions.length !== 1) return undefined;
      const d = binding.definitions[0]!;
      if (d.kind !== "param" || !isFunction(d.node)) return undefined;
      const fn = d.node;
      const index = fn.params.findIndex((p) => p === d.target || (p.type === "AssignmentPattern" && p.left === d.target));
      if (index < 0 || readsArguments(fn)) return undefined;
      const param = fn.params[index]!;
      const given: AnyNode[] = param.type === "AssignmentPattern" ? [param.right] : [];
      const calls = callsOf(fn);
      if (!calls) return undefined;
      for (const call of calls) {
        if (call.type === "TaggedTemplateExpression") {
          // The first is the list of the template's strings.
          const e = index === 0 ? undefined : call.quasi.expressions[index - 1];
          if (e) given.push(e);
          continue;
        }
        if (firstSpread(call.arguments) <= index) return undefined;
        const arg = call.arguments[index];
        if (arg) given.push(arg);
      }
      return given;
    })();
    argumentsByParameter.set(binding, answer);
    return answer;
  };

  const mayBeCodeValue = (expr: AnyNode, depth = 0): boolean => {
    const value = unwrap(expr);
    if (depth > 32) return true;
    switch (value.type) {
      case "Literal":
      case "TemplateLiteral":
      case "UnaryExpression":
      case "BinaryExpression":
      case "UpdateExpression":
      case "ArrayExpression":
      case "ObjectExpression":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
      case "ClassExpression":
        return false;
      case "ConditionalExpression":
        return mayBeCodeValue(value.consequent, depth + 1) || mayBeCodeValue(value.alternate, depth + 1);
      case "LogicalExpression":
        return mayBeCodeValue(value.left, depth + 1) || mayBeCodeValue(value.right, depth + 1);
      case "SequenceExpression":
        return mayBeCodeValue(value.expressions[value.expressions.length - 1]!, depth + 1);
      case "AssignmentExpression":
        return mayBeCodeValue(value.right, depth + 1);
      case "CallExpression":
      case "NewExpression":
      case "TaggedTemplateExpression": {
        const callee = value.type === "TaggedTemplateExpression" ? value.tag : value.callee;
        const kind = calleeKind(callee);
        if (kind === "record") return false;
        if (kind === "platform") {
          const name = platformName(callee);
          return (
            name === undefined ||
            CODE_RESULTS.has(name) ||
            (serverGlobal(name.split(".")[0]!)?.id === "ecmascript" && /\b(?:get|call|apply|bind|construct)$/.test(name))
          );
        }
        return mayBeUnseenCode(value, ctx, raw);
      }
      case "MemberExpression": {
        const owner = values.valueOf(value.object);
        // A field or a method of a record, a member of a platform object.
        if (
          owner.length > 0 &&
          owner.every((v) => v.kind === "GR" || v.kind === "GQ" || v.kind === "Element" || v.kind === "Str" || v.kind === "User" || v.kind === "Session")
        )
          return false;
        const object = unwrap(value.object);
        if (object.type === "CallExpression" && platformName(object.callee) === "JSON.parse") return false;
        // A member of a list or an object the script fills only with values of no record and no code of
        // another's (invocations.ts `receiverHeld`: literals, strings, the script's own functions).
        const ancestors: AnyNode[] = [];
        for (let p = parentOf(value); p; p = parentOf(p)) ancestors.push(p);
        const held = receiverHeld(value.object, ancestors, ctx, raw);
        if (!held.any && held.records.length === 0) return false;
        return mayBeUnseenCode(value, ctx, raw);
      }
      case "Identifier": {
        const binding = scopes.resolve(value);
        if (!binding) return mayBeUnseenCode(value, ctx, raw);
        if (binding.kind === "implicit" || binding.kind === "catch" || (raw && binding.scope === scopes.program)) return true;
        const known = codeAnswers.get(binding);
        if (known !== undefined) return known;
        codeAnswers.set(binding, true);
        // A parameter of the script's own function: what each of its calls gives it.
        if (binding.kind === "param") {
          const given = parameterArguments(binding);
          const answer = given === undefined || given.some((arg) => mayBeCodeValue(arg, depth + 1));
          codeAnswers.set(binding, answer);
          return answer;
        }
        const answer = binding.definitions.some((d) => {
          if (d.kind === "function" || d.kind === "class" || d.kind === "compound" || d.kind === "update") return false;
          if ((d.kind === "init" || d.kind === "assign") && d.value) return mayBeCodeValue(d.value, depth + 1);
          return d.kind !== "iterate" || d.node.type !== "ForInStatement";
        });
        codeAnswers.set(binding, answer);
        return answer;
      }
      default:
        return mayBeUnseenCode(value, ctx, raw);
    }
  };

  /** The `this` of an ordinary function the script writes: each `this` in its body (an arrow's is its own). */
  const thisNodes = new Map<FunctionNode, AnyNode[]>();
  const followThis = (fn: FunctionNode, vals: ValueSet, record: AnyNode): void => {
    if (fn.type === "ArrowFunctionExpression") return;
    let nodes = thisNodes.get(fn);
    if (!nodes) {
      thisNodes.set(fn, (nodes = []));
      const stack: AnyNode[] = [fn.body];
      while (stack.length > 0) {
        const node = stack.pop()!;
        if (node.type === "ThisExpression") {
          nodes.push(node);
          continue;
        }
        if (node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ClassBody") continue;
        for (const child of childrenOf(node)) stack.push(child.node);
      }
    }
    const fresh = freshFor(fn, vals);
    if (fresh.length > 0) for (const node of nodes) enqueue(node, fresh, record);
  };

  /** Whether a function reads `arguments` in its own body, through which its parameters are written and read. */
  const argumentsReaders = new Map<FunctionNode, boolean>();
  const readsArguments = (fn: FunctionNode): boolean => {
    if (fn.type === "ArrowFunctionExpression") return false;
    let reads = argumentsReaders.get(fn);
    if (reads !== undefined) return reads;
    reads = false;
    const stack: AnyNode[] = [fn.body];
    while (stack.length > 0 && !reads) {
      const node = stack.pop()!;
      if (node.type === "Identifier" && node.name === "arguments") reads = true;
      else if (node.type !== "FunctionDeclaration" && node.type !== "FunctionExpression") for (const child of childrenOf(node)) stack.push(child.node);
    }
    argumentsReaders.set(fn, reads);
    return reads;
  };

  /** The reads of a variable (not its writes or declarations). */
  const readsByBinding = new Map<Binding, Identifier[]>();
  const readsOf = (binding: Binding): Identifier[] => {
    let known = readsByBinding.get(binding);
    if (!known) {
      const written = new Set<AnyNode>([...binding.declarations, ...binding.definitions.map((d) => d.target)]);
      readsByBinding.set(binding, (known = binding.references.filter((r) => !written.has(r))));
    }
    return known;
  };

  /** A variable takes the record: its reads carry it, unless other code may read the variable too. */
  const intoVariable = (target: Identifier, at: AnyNode, vals: ValueSet, record: AnyNode): void => {
    const binding = scopes.resolve(target);
    const exposed = !binding || binding.kind === "implicit" || (raw && binding.scope === scopes.program);
    if (exposed && mayRunUnseen()) escape(at, vals, record, "handoff", "put in a variable of the global object, which code the analyzer does not see may read");
    const fresh = binding ? freshFor(binding, vals) : [];
    if (binding && fresh.length > 0) for (const r of readsOf(binding)) enqueue(r, fresh, record);
  };

  /** A parameter of the script's own function takes the record (argument `index`). */
  const intoParameter = (fn: FunctionNode, index: number, at: AnyNode, vals: ValueSet, record: AnyNode): void => {
    if (readsArguments(fn)) {
      escape(at, vals, record, "handoff", "handed to a function that reads `arguments`, which the analyzer does not follow");
      return;
    }
    const last = fn.params.at(-1);
    const param = fn.params[index] ?? (last?.type === "RestElement" ? last : undefined);
    if (!param) return;
    const target = param.type === "AssignmentPattern" ? param.left : param;
    if (target.type === "Identifier") {
      const binding = scopes.resolve(target);
      const fresh = binding ? freshFor(binding, vals) : [];
      if (binding && fresh.length > 0) for (const r of readsOf(binding)) enqueue(r, fresh, record);
      return;
    }
    // A pattern reads the record's members; a rest parameter keeps it in a list.
    if (target.type === "RestElement") escape(at, vals, record, "handoff", "kept in a rest parameter's list");
  };

  /** The callers of the script's own function get what it returns. */
  const fromReturn = (fn: FunctionNode | undefined, at: AnyNode, vals: ValueSet, record: AnyNode): void => {
    // The script's own result: printed or returned to the run, where no code of the script's runs.
    if (!fn) return;
    const parent = parentOf(fn);
    // A function run in place (`(function () { return gr; })()`).
    if (parent && parent.type === "CallExpression" && unwrap(parent.callee) === fn) {
      enqueue(parent, vals, record);
      return;
    }
    let binding: Binding | undefined;
    if (fn.type === "FunctionDeclaration" && fn.id) binding = scopes.resolve(fn.id);
    else if (parent?.type === "VariableDeclarator" && parent.init === fn && parent.id.type === "Identifier") binding = scopes.resolve(parent.id);
    if (!binding || binding.definitions.length !== 1 || binding.kind === "implicit" || (raw && binding.scope === scopes.program)) {
      escape(at, vals, record, "handoff", "returned by a function the analyzer does not see every caller of");
      return;
    }
    for (const r of readsOf(binding)) {
      const p = parentOf(r);
      if (p && p.type === "CallExpression" && unwrap(p.callee) === r) enqueue(p, vals, record);
      else {
        escape(at, vals, record, "handoff", "returned by a function handed to code the analyzer may not see");
        return;
      }
    }
  };

  /** A function runs with the record as its `this`: the script's own is followed; a record's own method is its; any other may write it. */
  const asReceiver = (target: AnyNode | undefined, at: AnyNode, vals: ValueSet, record: AnyNode): void => {
    // Bindings form a graph. Visit each once per receiver, even when many calls
    // converge on it. A back edge or depth limit is an unknown receiver.
    const expanded = new Map<Binding, "active" | "done">();
    let unknown = false;
    const uncertain = (): void => {
      if (!unknown) escape(at, vals, record, "run", "run with code the analyzer does not see as its this");
      unknown = true;
    };
    const visit = (target: AnyNode | undefined, depth: number): void => {
      if (!target || depth > 16) {
        uncertain();
        return;
      }
      const fn = ownFunction(target);
      if (fn) {
        followThis(fn, vals, record);
        return;
      }
      const value = unwrap(target);
      // A parameter of the script's own function: each function its calls give it.
      if (value.type === "Identifier") {
        const binding = scopes.resolve(value);
        if (binding?.kind === "param") {
          const state = expanded.get(binding);
          if (state === "active") return uncertain();
          if (state === "done") return;
          const given = parameterArguments(binding);
          if (given) {
            expanded.set(binding, "active");
            for (const arg of given) visit(arg, depth + 1);
            expanded.set(binding, "done");
            return;
          }
        }
      }
      // A method its class lists, kept in a variable or named off a record or a record class's prototype.
      const members = recordMethodsHeld(value, ctx) ?? (value.type === "MemberExpression" ? [value] : undefined);
      if (members) {
        let all = true;
        for (const member of members) {
          const name = memberNameOf(member, values);
          const owner = values.valueOf(member.object);
          const prototypeOf = (globalName(member.object, scopes) ?? "").replace(/^global\./, "");
          const ofRecords = owner.length > 0 && owner.every(isRecordValue);
          if (
            name !== undefined &&
            (ofRecords ? listedFor(owner, name) : prototypeOf.endsWith(".prototype") && RECORD_PROTOTYPES.has(prototypeOf) && listedFor(vals, name))
          )
            continue;
          all = false;
          if (name !== undefined && (ofRecords || RECORD_PROTOTYPES.has(prototypeOf))) {
            escape(at, vals, record, "unlisted", `run by a member its class does not list (${name})`);
            return;
          }
        }
        if (all) return;
      }
      // An ECMAScript built-in that runs no other function reads it.
      const owner = globalName(value, scopes) ?? aliasedGlobalName(value, scopes);
      if (owner !== undefined && serverGlobal(stripGlobal(owner).split(".")[0]!)?.id === "ecmascript" && !runsAnother(value, ctx)) return;
      uncertain();
    };
    visit(target, 0);
  };

  const replacers = new Map<CallExpression, boolean>();
  const hasReplacer = (call: CallExpression): boolean => {
    let result = replacers.get(call);
    if (result === undefined) {
      result = call.arguments.some((a, index) => index > 0 && (a.type === "SpreadElement" || mayBeCodeValue(a)));
      replacers.set(call, result);
    }
    return result;
  };

  /** Whether a call writes members of its first argument with values that may be code the analyzer does not see. */
  const writesCodeOn = (call: CallExpression, node: AnyNode): boolean => {
    const targets = memberWriterTargets(call, ctx);
    if (!targets.some((t) => t !== undefined && unwrap(t) === node)) return false;
    return call.arguments.some((arg) => arg !== node && (arg.type === "SpreadElement" || mayBeCodeValue(arg) || holdsFunctions(arg)));
  };
  /** Whether an object literal written in place has a member that may be code (a getter, a setter, a function value). */
  const holdsFunctions = (arg: AnyNode): boolean => {
    const value = unwrap(arg);
    if (value.type !== "ObjectExpression") return false;
    return value.properties.some((p) => p.type === "SpreadElement" || p.kind !== "init" || mayBeCodeValue(p.value) || holdsFunctions(p.value));
  };

  /** The record is an argument of a call (`index`; a spread's elements count as at any place). */
  const asArgument = (call: CallExpression | NewExpression, index: number, arg: AnyNode, at: AnyNode, vals: ValueSet, record: AnyNode): void => {
    const callee = unwrap(call.callee);
    const spreadBefore = firstSpread(call.arguments) < index;
    if (call.type === "CallExpression") {
      if (isReflectApply(callee, ctx) || mayBeReflectApply(callee, ctx)) {
        if (index === 1 && !spreadBefore) asReceiver(call.arguments[0], at, vals, record);
        else if (index !== 0) escape(at, vals, record, "run", "given to a function run by Reflect's apply");
        return;
      }
      // `f.call(gr)`, `f.apply(gr)`, `f.bind(gr)`: the record is `this`; after it, an argument of `f`.
      const name = callee.type === "MemberExpression" ? memberNameOf(callee, values) : undefined;
      if (callee.type === "MemberExpression" && (name === "call" || name === "apply" || name === "bind")) {
        const target = unwrap(callee.object);
        // A function method run by another (`Function.prototype.call.call(f, gr)`): any argument may be the receiver.
        const inner = target.type === "MemberExpression" ? memberNameOf(target, values) : undefined;
        if (inner === "call" || inner === "apply" || inner === "bind") {
          escape(at, vals, record, "run", "run with code the analyzer does not see as its this");
          return;
        }
        if (index === 0 && !spreadBefore) {
          asReceiver(target, at, vals, record);
          return;
        }
        const fn = ownFunction(target);
        if (fn && name !== "apply" && !spreadBefore) {
          intoParameter(fn, index - 1, at, vals, record);
          return;
        }
        if (calleeKind(target) === "record") return;
        // A platform function run by its own `call`: one that only reads or prints; a writer of members may put code on it.
        const platform = calleeKind(target) === "platform" ? platformName(target) : undefined;
        if (platform !== undefined && READ_ONLY_SINKS.has(platform) && platform !== "JSON.stringify") return;
        if (platform !== undefined && /^(?:Object|Reflect)\.(?:assign|defineProperty|defineProperties|setPrototypeOf|set)$/.test(stripGlobal(platform))) {
          escape(at, vals, record, "run", "given members that may be code the analyzer does not see");
          return;
        }
        escape(at, vals, record, "handoff", "handed to code the analyzer does not see");
        return;
      }
      for (const run of thisArgRuns(call, ctx)) {
        if (run.on !== undefined && unwrap(run.on) === unwrap(arg)) {
          asReceiver(run.fn, at, vals, record);
          return;
        }
      }
    }
    if (spreadBefore) {
      escape(at, vals, record, "handoff", "handed on where the analyzer cannot tell which argument it is");
      return;
    }
    const kind = calleeKind(callee);
    if (kind === "own") {
      const fn = ownFunction(callee)!;
      intoParameter(fn, index, at, vals, record);
      return;
    }
    if (kind === "record") return;
    if (kind === "platform" && call.type === "CallExpression") {
      // A writer of members puts on the record what its other arguments hold (review round 2).
      if (writesCodeOn(call, at)) {
        escape(at, vals, record, "run", "given members that may be code the analyzer does not see");
        return;
      }
      const name = platformName(callee);
      if (name !== undefined && WRAPPER_WRITES.has(stripGlobal(name))) return;
      if (name !== undefined && READ_ONLY_SINKS.has(name)) {
        // A replacer from code the analyzer does not see runs with the record's holder as its this.
        if (name === "JSON.stringify" && hasReplacer(call)) {
          escape(at, vals, record, "run", "converted by a replacer the analyzer does not see");
        }
        return;
      }
      if (name !== undefined && /^(?:Object|Reflect)\.(?:freeze|seal|preventExtensions|getOwnPropertyDescriptors?|getPrototypeOf|has|ownKeys|get)$/.test(name))
        return;
    }
    escape(at, vals, record, "handoff", "handed to code the analyzer does not see");
  };

  /** The record is the object of a member (`gr.m`, `gr[k]`). */
  const asOwner = (member: MemberExpression, at: AnyNode, vals: ValueSet, record: AnyNode): void => {
    const name = memberNameOf(member, values);
    // What the member is used as: climb the parentheses and an optional chain.
    let use: AnyNode = member;
    let p = parentOf(use);
    while (p && (p.type === "ChainExpression" || p.type === "ParenthesizedExpression")) {
      use = p;
      p = parentOf(use);
    }
    if (!p) return;
    // Called (or used as a tag): a method its class lists, or an unlisted one of unknown effect.
    if (
      (p.type === "CallExpression" && unwrap(p.callee) === member) ||
      (p.type === "TaggedTemplateExpression" && unwrap(p.tag) === member) ||
      (p.type === "NewExpression" && unwrap(p.callee) === member)
    ) {
      if (name === undefined || !listedFor(vals, name))
        escape(at, vals, record, "unlisted", `whose member its class does not list (${name ?? "a name the analyzer cannot read"}) is run`, member);
      // A write through `this` in a function run on the record: the write rules do not tie `this` to it.
      else if (unwrap(at).type === "ThisExpression" && WRITE_METHODS.has(name))
        escape(at, vals, record, "run", `written through this (${name}) in a function run on it`);
      return;
    }
    // `gr.m.call(…)`: the record is only the method's owner; the receiver given is read where it is.
    if (p.type === "MemberExpression" && p.object === use) {
      const next = memberNameOf(p, values);
      const call = parentOf(p);
      if ((next === "call" || next === "apply" || next === "bind") && call?.type === "CallExpression" && unwrap(call.callee) === p) {
        if (name === undefined || !listedFor(vals, name))
          escape(at, vals, record, "unlisted", `whose member its class does not list (${name ?? "a name the analyzer cannot read"}) is run`, member);
      }
      return;
    }
    // Written: a field set to a value that is no code; a function put on the record runs on it, whatever its name.
    if ((p.type === "AssignmentExpression" && p.left === use) || (p.type === "UpdateExpression" && p.argument === use)) {
      if (p.type === "UpdateExpression" || (p.type === "AssignmentExpression" && p.operator !== "=" && !["||=", "&&=", "??="].includes(p.operator))) return;
      const written = p.right;
      const fn = ownFunction(written);
      if (fn) followThis(fn, vals, record);
      else if (mayBeCodeValue(written) || holdsFunctions(written))
        escape(at, vals, record, "run", `given a function the analyzer does not see (${name ?? "by a name it cannot read"})`);
      return;
    }
    if (p.type === "UnaryExpression" && p.operator === "delete") return;
    // A target of a pattern or a loop's head takes a value the analyzer does not read.
    if (
      p.type === "ForInStatement" ||
      p.type === "ForOfStatement" ||
      p.type === "ArrayPattern" ||
      p.type === "Property" ||
      p.type === "AssignmentPattern" ||
      p.type === "RestElement"
    ) {
      if (p.type === "Property" && parentOf(p)?.type === "ObjectExpression") return;
      escape(at, vals, record, "run", `given a value the analyzer does not read (${name ?? "by a name it cannot read"})`);
      return;
    }
    // Read: a field, an element, a method taken without a call (judged where it runs).
  };

  /**
   * Whether a list or an object written in place is only the run's result (returned outside every function, which the
   * wrapper prints) or what a platform function only prints: its values go nowhere else. An object of it with a member
   * that may be code (a getter, `toJSON`) is not, as printing runs it.
   */
  const onlyPrinted = (literal: AnyNode): boolean => {
    let node = literal;
    for (let steps = 0; steps < 64; steps++) {
      if (node.type === "ObjectExpression" && holdsFunctions(node)) return false;
      const p = parentOf(node);
      if (!p) return false;
      if (p.type === "ParenthesizedExpression" || (p.type === "ArrayExpression" && p.elements.some((e) => e === node))) {
        node = p;
        continue;
      }
      const object = p.type === "Property" && p.value === node ? parentOf(p) : undefined;
      if (object?.type === "ObjectExpression") {
        node = object;
        continue;
      }
      if (p.type === "ReturnStatement") return functionOf(p) === undefined;
      if (p.type === "CallExpression" && p.callee !== node && calleeKind(p.callee) === "platform") {
        const name = platformName(p.callee);
        return name !== undefined && READ_ONLY_SINKS.has(name) && !(name === "JSON.stringify" && hasReplacer(p));
      }
      return false;
    }
    return false;
  };

  /** Each use of a node that holds a record: escapes, and the nodes the record flows on to. */
  const classify = (start: AnyNode, vals: ValueSet, record: AnyNode): void => {
    let node: AnyNode = start;
    for (let steps = 0; steps < 64; steps++) {
      const p = parentOf(node);
      if (!p) return;
      switch (p.type) {
        case "ParenthesizedExpression":
        case "ChainExpression":
        case "AwaitExpression":
          node = p;
          continue;
        case "ConditionalExpression":
          if (p.test === node) return;
          node = p;
          continue;
        case "LogicalExpression":
          node = p;
          continue;
        case "SequenceExpression":
          if (p.expressions[p.expressions.length - 1] !== node) return;
          node = p;
          continue;
        case "AssignmentExpression": {
          if (p.right !== node) {
            // The record's own variable written over: no use.
            return;
          }
          const left = unwrap(p.left as AnyNode);
          if (left.type === "Identifier") intoVariable(left, p, vals, record);
          else if (left.type === "MemberExpression") {
            const ownerValues = values.valueOf(left.object);
            // A record put in a field of another record is its sys_id there; in any other object, it is kept where the analyzer does not follow it.
            if (!(ownerValues.length > 0 && ownerValues.every(isRecordValue)))
              escape(p, vals, record, "handoff", "put in an object the analyzer does not follow");
          }
          // A pattern reads its members.
          node = p;
          continue;
        }
        case "MemberExpression":
          if (p.object === node) asOwner(p, start, vals, record);
          // A computed key is made a string.
          return;
        case "CallExpression":
        case "NewExpression": {
          if (p.callee === node) return;
          const index = position(p.arguments, node);
          if (index >= 0) asArgument(p, index, node, start, vals, record);
          return;
        }
        case "TaggedTemplateExpression":
          // A template's values are its tag's arguments.
          if (p.tag === node) return;
          return;
        case "TemplateLiteral": {
          const outer = parentOf(p);
          if (outer?.type === "TaggedTemplateExpression" && outer.quasi === p) {
            const kind = calleeKind(outer.tag);
            if (kind === "own") {
              const fn = ownFunction(outer.tag)!;
              intoParameter(fn, 1 + position(p.expressions, node), start, vals, record);
            } else if (kind !== "record" && kind !== "platform") escape(start, vals, record, "handoff", "handed to a tag the analyzer does not see");
          }
          return;
        }
        case "ArrayExpression":
          if (!onlyPrinted(p)) escape(start, vals, record, "handoff", "put in a list the analyzer does not follow");
          return;
        case "SpreadElement":
          escape(start, vals, record, "handoff", "put in a list the analyzer does not follow");
          return;
        case "Property": {
          const object = parentOf(p);
          if (p.value === node && object?.type === "ObjectExpression" && !onlyPrinted(object))
            escape(start, vals, record, "handoff", "put in an object the analyzer does not follow");
          return;
        }
        case "VariableDeclarator":
          if (p.init === node) {
            if (p.id.type === "Identifier") intoVariable(p.id, p, vals, record);
            // A pattern reads the record's members.
          }
          return;
        case "ReturnStatement":
          fromReturn(functionOf(p), start, vals, record);
          return;
        case "ArrowFunctionExpression":
          if (p.body === node) fromReturn(p, start, vals, record);
          return;
        case "ThrowStatement":
          escape(start, vals, record, "handoff", "thrown where the analyzer does not follow it");
          return;
        case "YieldExpression":
          escape(start, vals, record, "handoff", "yielded to code the analyzer does not see");
          return;
        case "WithStatement":
          if (p.object === node) escape(start, vals, record, "unlisted", "inside with, where a bare name may run a member its class does not list");
          return;
        case "BinaryExpression":
          // `gr instanceof C` runs C's has-instance method with the record.
          if (p.operator === "instanceof" && p.left === node && calleeKind(p.right) === "unseen")
            escape(start, vals, record, "handoff", "handed to a has-instance method the analyzer does not see");
          return;
        case "AssignmentPattern":
          if (p.right === node) {
            if (p.left.type === "Identifier") intoVariable(p.left, p, vals, record);
          }
          return;
        case "UnaryExpression":
        case "UpdateExpression":
        case "IfStatement":
        case "WhileStatement":
        case "DoWhileStatement":
        case "ForStatement":
        case "ForInStatement":
        case "ForOfStatement":
        case "SwitchStatement":
        case "SwitchCase":
        case "ExpressionStatement":
        case "TemplateElement":
          return;
        default:
          escape(start, vals, record, "handoff", "used where the analyzer does not follow it");
          return;
      }
    }
  };

  // The records the script makes and the variables that hold them, by the value model.
  for (const node of parents.keys()) {
    if (node.type === "Identifier") {
      const parent = parentOf(node);
      if (parent?.type === "MemberExpression" && parent.property === node && !parent.computed) continue;
      if (parent?.type === "Property" && parent.key === node && !parent.computed && parent.value !== node) continue;
      if (
        parent &&
        (parent.type === "FunctionDeclaration" ||
          parent.type === "FunctionExpression" ||
          parent.type === "ArrowFunctionExpression" ||
          parent.type === "ClassDeclaration")
      )
        continue;
      if (parent?.type === "VariableDeclarator" && parent.id === node) continue;
      if (parent?.type === "AssignmentExpression" && parent.left === node) continue;
      if (parent?.type === "LabeledStatement" || parent?.type === "BreakStatement" || parent?.type === "ContinueStatement") continue;
    } else if (node.type !== "NewExpression" && node.type !== "CallExpression" && node.type !== "TaggedTemplateExpression" && node.type !== "ThisExpression")
      continue;
    const vals = values.valueOf(node).filter(isRecordValue);
    if (vals.length > 0) enqueue(node, vals, node);
  }

  // A function put on a prototype every record inherits from, or a record's, runs on each record (review round 3): one
  // the analyzer does not see may write it; the script's own ordinary function gets each record as its `this`.
  const prototypeStores: AnyNode[] = [];
  const prototypeFunctions: FunctionNode[] = [];
  const isRecordPrototype = (object: AnyNode): boolean => {
    const value = unwrap(object);
    const name = (globalName(value, scopes) ?? aliasedGlobalName(value, scopes) ?? "").replace(/^global\./, "");
    if (RECORD_PROTOTYPES.has(name)) return true;
    if (value.type === "MemberExpression") {
      const key = memberNameOf(value, values);
      const inner = unwrap(value.object);
      if (key === "__proto__" || (key === "prototype" && inner.type === "MemberExpression" && memberNameOf(inner, values) === "constructor"))
        return values.valueOf(key === "__proto__" ? value.object : (inner as MemberExpression).object).some(isRecordValue);
      if (key === "prototype") return values.valueOf(value.object).some((v) => v.kind === "Unknown");
    }
    if (value.type === "CallExpression") {
      const name = stripGlobal(globalName(unwrap(value.callee), scopes) ?? "");
      if ((name === "Object.getPrototypeOf" || name === "Reflect.getPrototypeOf") && value.arguments[0])
        return values.valueOf(value.arguments[0]).some(isRecordValue);
    }
    return false;
  };
  for (const node of parents.keys()) {
    if (node.type === "AssignmentExpression" && node.left.type === "MemberExpression" && isRecordPrototype(node.left.object)) {
      const own = ownFunction(node.right);
      if (own) {
        if (own.type !== "ArrowFunctionExpression") prototypeFunctions.push(own);
      } else if (mayBeCodeValue(node.right) || holdsFunctions(node.right)) prototypeStores.push(node);
    } else if (node.type === "CallExpression") {
      for (const target of memberWriterTargets(node, ctx)) {
        if (target !== undefined && isRecordPrototype(target)) prototypeStores.push(node);
      }
      const name = stripGlobal(globalName(unwrap(node.callee), scopes) ?? "");
      if ((name === "Object.setPrototypeOf" || name === "Reflect.setPrototypeOf") && node.arguments[0] && isRecordPrototype(node.arguments[0]))
        prototypeStores.push(node);
    }
  }

  // Read each use once for each record value it may hold.
  let next = 0;
  const drain = (): void => {
    while (next < queue.length) {
      const { node, vals, record } = queue[next++]!;
      classify(node, vals, record);
    }
  };
  drain();

  // Every record the script makes inherits what a prototype store puts there; code from a string or `eval` may reach any.
  const seeds = [...seen.keys()].filter((node) => node.type === "NewExpression" || node.type === "CallExpression" || node.type === "TaggedTemplateExpression");
  if (prototypeFunctions.length > 0) {
    for (const node of seeds) {
      const vals = values.valueOf(node).filter(isRecordValue);
      // Every prototype function sees the same classes and table groups. Deduplicate
      // before iterating the functions, just as followThis does for a single one.
      const fresh = freshFor(prototypeFunctions, vals);
      if (fresh.length > 0) for (const fn of prototypeFunctions) followThis(fn, fresh, node);
    }
    drain();
  }
  if (prototypeStores.length > 0 || writes.evals) {
    for (const node of seeds) {
      const vals = values.valueOf(node).filter(isRecordValue);
      if (vals.length === 0) continue;
      if (prototypeStores.length > 0) escape(prototypeStores[0]!, vals, node, "run", "whose class's prototype is given a function the analyzer does not see");
      if (writes.evals) escape(node, vals, node, "handoff", "in a script whose eval may reach it");
    }
  }
  return out;
}
