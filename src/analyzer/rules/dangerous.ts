// Safety rules of tier X, dynamic access and script-include calls (reviews/07 §4.2, SAN-08).
// Pure: no I/O.
//
// One walk rule reports the tier-X effects of the catalogue (api.ts): calls, template tags
// (`gr.insert`x`` calls gr.insert), methods run another way (`gr.insert.call(gr)`, invocations.ts),
// global references and record writes on sensitive tables. The tier-W effects of the same calls are
// left to the write rules (write.ts); both rules run in the same walk.
//
// The analyzer is an accident guard, not a security boundary (R-10). The cheap ways to
// hide a call from it stay visible and are reported as tier X, so they need the user's
// `--allow` (and are refused on a protected instance, R-23):
//   - EXEC-DYNAMIC: `eval`, `Function`, evaluators, and the Function constructor reached
//     through `.constructor`;
//   - EXEC-DYNAMIC-MEMBER: a call of a computed member whose name is not a known string
//     (`gr[m]()`), a computed member of a platform global (`gs[x]`), access through
//     `this[…]`/`global[…]`, `with`, a write method read without a call
//     (`var f = gr.deleteRecord`) or taken by destructuring (`var { drop } = tu`), and
//     `.call`/`.apply`/`.bind` with a platform object as `this`.
// What stays invisible (script includes, business rules, flows) is listed by
// test/analyzer/bypass.test.js; CALL-SCRIPT-INCLUDE names the script-include calls as info.

import type { AnyNode, CallExpression, Identifier, MemberExpression, NewExpression, ObjectPattern } from "../../../vendor/acorn/acorn.mjs";
import {
  dropWord,
  effectsAt,
  globalsNamed,
  hasMethods,
  knownClass,
  lookupGlobal,
  memberEffects,
  namesClass,
  patternEffects,
  scopeNamespace,
  serverGlobal,
  stripGlobal,
  tableEffects,
  type ScriptFieldAnswer,
  unnamedMemberEffects,
  type EffectMatch,
  type TableEntry,
} from "../api.js";
import { childrenOf, isFunction, isVariableName, staticPropertyName, unwrap, valueFlow, type CallNode } from "../ast.js";
import dangerousData from "../data/dangerous.json" with { type: "json" };
import { parseEncodedQuery } from "../encoded-query.js";
import { argumentAt, mayBeReflectApply, memberNameOf, receiversIn, runsAnother, takenFlow, takenMethod, thisArgRuns } from "../invocations.js";
import { JAVA_CLASS_MEMBER } from "../java-roots.js";
import type { PolicyFinding, RuleDef } from "../policy/prerun.js";
import { globalAliases, NO_GLOBAL_ALIASES, type GlobalAliases } from "../global-object.js";
import type { Binding, ScopeAnalysis } from "../scope.js";
import type { Confidence, Position } from "../types.js";
import { aliasedGlobalName, chainStep, globalName, type AbstractValue } from "../values.js";
import type { FinishContext, WalkContext, WalkRule } from "../walk.js";
import { recordBindingKey } from "./write.js";

/** The rules this module reports, for the policy's rule catalogue. */
export const DANGEROUS_RULES: readonly RuleDef[] = [
  { id: "WRITE-UNFILTERED-BULK", tier: "X", suppressible: false, qualifier: "table" },
  { id: "WRITE-SECURITY-TABLE", tier: "X", suppressible: false, qualifier: "table" },
  { id: "WRITE-PROPERTY", tier: "X", suppressible: false },
  { id: "WRITE-SCHEMA", tier: "X", suppressible: false, qualifier: "table" },
  // Code tables (B-259): tier X until B-266's four checks exist (OD-35).
  { id: "WRITE-CODE", tier: "X", suppressible: false, qualifier: "table" },
  // GlideUpdateManager2.saveRecord (B-259): a record put into the update set; later the off kind data-to-promote.
  { id: "WRITE-UPDATESET-ADD", tier: "X", suppressible: false },
  { id: "SIDE-OUTBOUND", tier: "X", suppressible: false },
  { id: "SIDE-EMAIL", tier: "X", suppressible: false },
  { id: "EXEC-DYNAMIC", tier: "X", suppressible: false },
  { id: "EXEC-JAVA", tier: "X", suppressible: false },
  { id: "EXEC-ASYNC-JOB", tier: "X", suppressible: false },
  // Writes to the MID server's queue and agents (B-259; OD-22 Q2).
  { id: "EXEC-REMOTE-MID", tier: "X", suppressible: false, frame: "never", qualifier: "table" },
  { id: "EXEC-DYNAMIC-MEMBER", tier: "X", suppressible: false },
  { id: "SEC-DECRYPT", tier: "X", suppressible: false },
  { id: "SEC-IMPERSONATE", tier: "X", suppressible: false },
  { id: "SEC-CACHE-FLUSH", tier: "X", suppressible: false },
  // Information only: the effects of the script include are not analyzed.
  { id: "CALL-SCRIPT-INCLUDE", tier: "R", suppressible: false },
];

/** The tier-X rules of this module. */
export const TIER_X: ReadonlySet<string> = new Set(DANGEROUS_RULES.filter((r) => r.tier === "X").map((r) => r.id));

export interface DangerousRuleOptions {
  /**
   * True when `name` (`Cleanup` or `x_acme_app.Cleanup`) is a script include in the
   * knowledge (script_includes.tsv). Without it, CALL-SCRIPT-INCLUDE reports `new X()` and
   * `x_scope.X` names that are neither platform globals nor in the catalogue.
   */
  isScriptInclude?: (name: string) => boolean;
  /** Whether the knowledge gives a table a field of a script type, or cannot say: a code table, WRITE-CODE (B-259, FIX-255). */
  hasScriptField?: (table: string) => ScriptFieldAnswer;
}

// ---------------------------------------------------------------------------------------
// Data (dangerous.json)

export type FilterKind = "always" | "query" | "field" | "query-or-field";

interface DangerousData {
  recordFilters: Array<{ method: string; kind: FilterKind; verified: boolean }>;
  glideQueryFilters: string[];
  notificationEvents: { pattern: string; flags: string; verified: boolean };
  globalObjects: string[];
}

export const DANGEROUS_DATA: Readonly<DangerousData> = dangerousData as DangerousData;

const RECORD_FILTERS = new Map(DANGEROUS_DATA.recordFilters.map((f) => [f.method, f.kind]));
const GLIDE_QUERY_FILTERS: ReadonlySet<string> = new Set(DANGEROUS_DATA.glideQueryFilters);
const NOTIFICATION_EVENT = new RegExp(DANGEROUS_DATA.notificationEvents.pattern, DANGEROUS_DATA.notificationEvents.flags);
const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(DANGEROUS_DATA.globalObjects);
const FUNCTION_METHODS: ReadonlySet<string> = new Set(["call", "apply", "bind"]);
/** The `Object` functions that hand out an object's member values. */
const MEMBER_ENUMERATORS: ReadonlySet<string> = new Set(["values", "entries", "getOwnPropertyDescriptors"]);

// ---------------------------------------------------------------------------------------
// Bulk-write filters (WRITE-UNFILTERED-BULK)

/** `filtered`: a filter that restricts the rows; `maybe-empty`: only filters computed at run time. */
export type FilterState = "filtered" | "maybe-empty" | "unfiltered";

/**
 * Whether a query's steps filter it. A step run by a tag filters nothing the analyzer reads, so it is
 * no filter; and where such a condition is one side of an `orWhere`, the query may let every row in
 * (fail closed, FIX-108).
 */
function queryFilter(chain: readonly string[]): FilterState {
  const steps = chain.map(chainStep);
  const unread = steps.some(({ method, tagged }) => tagged && /^(?:where|orWhere)/.test(method));
  if (unread && steps.some(({ method }) => method.startsWith("orWhere"))) return "unfiltered";
  return chain.some((step) => GLIDE_QUERY_FILTERS.has(step)) ? "filtered" : "unfiltered";
}

const FILTER_FACT = "dangerous.filter";
/** A binding that is called: `f()`, `f.call(…)`, `f.apply(…)`, `f.bind(…)`. */
export const CALLED_FACT = "dangerous.called";
/**
 * A use of a variable that may hold a method taken without a call: called (also as a tag or
 * through `.call`, `.apply` and `.bind`), passed on, stored or returned (B-035).
 */
const USED_FACT = "dangerous.used";

interface FilterFact {
  start: number;
  state: Exclude<FilterState, "unfiltered">;
}

/** Whether a filter call restricts the rows, given its method's kind and its arguments. */
function filterCallState(kind: FilterKind, call: CallExpression, ctx: WalkContext): FilterFact["state"] | undefined {
  const args = call.arguments;
  const first = args[0] && args[0].type !== "SpreadElement" ? args[0] : undefined;
  const strings = (): string[] | undefined => {
    if (!first) return undefined;
    const values = ctx.values.valueOf(first);
    return values.every((v) => v.kind === "Str") ? values.map((v) => (v as { value: string }).value) : undefined;
  };
  const query = (): FilterFact["state"] => {
    const values = strings();
    const filters = (q: string): boolean => parseEncodedQuery(q).groups.some((g) => g.terms.length > 0);
    return values && values.every(filters) ? "filtered" : "maybe-empty";
  };
  const field = (): FilterFact["state"] => {
    const values = strings();
    return values && values.every((v) => v.trim() !== "") ? "filtered" : "maybe-empty";
  };
  switch (kind) {
    case "always":
      return "filtered";
    case "query":
      return query();
    case "field":
      return field();
    case "query-or-field":
      if (args.length === 0) return undefined;
      return args.length === 1 ? query() : field();
  }
}

/** Bindings connected by plain copies (`var b = a;`), so a filter on one counts for the other. */
function aliasGroups(scopes: ScopeAnalysis): Map<Binding, Set<Binding>> {
  const groups = new Map<Binding, Set<Binding>>();
  const groupOf = (b: Binding): Set<Binding> => {
    let group = groups.get(b);
    if (!group) groups.set(b, (group = new Set([b])));
    return group;
  };
  for (const binding of scopes.bindings) {
    for (const definition of binding.definitions) {
      const value = definition.value;
      if (!value || value.type !== "Identifier") continue;
      const source = scopes.resolve(value);
      if (!source || source === binding) continue;
      const a = groupOf(binding);
      const b = groupOf(source);
      if (a === b) continue;
      for (const member of b) {
        a.add(member);
        groups.set(member, a);
      }
    }
  }
  return groups;
}

// ---------------------------------------------------------------------------------------
// Helpers

const positionOf = (node: AnyNode): Position => ({ line: node.loc!.start.line, column: node.loc!.start.column + 1 });

/** What the walk and its end both give: enough to judge a node by the script around it. */
export type ScriptContext = Pick<WalkContext, "program" | "source" | "scopes" | "values">;

const memberName = (node: MemberExpression, ctx: ScriptContext): string | undefined => memberNameOf(node, ctx.values);

function sourceName(node: AnyNode): string {
  if (node.type === "Identifier") return node.name;
  if (node.type === "ThisExpression") return "this";
  if (node.type === "MemberExpression" && !node.computed && node.property.type === "Identifier") {
    const object = sourceName(node.object);
    return object === "" ? "" : `${object}.${node.property.name}`;
  }
  return "";
}

/** False when the script has no `this` (the parser takes the word without escapes only) and no undeclared name of the global object. */
const namesGlobalObject = (ctx: ScriptContext): boolean =>
  !ctx.source || ctx.source.text.includes("this") || ctx.scopes.unresolved.some((id) => GLOBAL_OBJECTS.has(id.name));

/**
 * What the script does with its functions, to tell a function that never escapes from one that
 * may be called plainly (B-234). `this` loses its global meaning only in a function the script
 * provably calls as `obj.m(…)` or `new F(…)` and in no other way.
 */
interface EscapeTrace {
  /** Member names read, assigned, destructured or called in any way but `obj.name(…)` and `obj.name = function`. The names are script-wide, not per object. */
  readonly names: ReadonlySet<string>;
  /** Parents of the nodes, for the references of a function. */
  readonly parents: WeakMap<AnyNode, AnyNode>;
  /** The script has a construct that can reach a member by a name the analyzer cannot follow: no `this` is relaxed. */
  readonly untracked: boolean;
  /** The names that hold the global object (FIX-049). */
  readonly aliases: GlobalAliases;
}

/** A member name the code states: `.m`, `['m']`, `[0]` (a number key is its string). */
function statedName(node: MemberExpression): string | undefined {
  if (!node.computed) return node.property.type === "Identifier" ? node.property.name : undefined;
  const key = node.property;
  return key.type === "Literal" && (typeof key.value === "string" || typeof key.value === "number" || typeof key.value === "bigint")
    ? String(key.value)
    : undefined;
}

/** Member names that reach a function or a holder of functions without a name the code states. */
const UNTRACKED_NAMES = new Set([
  "callee",
  "caller",
  "constructor",
  "__proto__",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
  "Reflect",
  "Proxy",
  "Object",
]);

/**
 * `Object.extendsObject(target, members)` copies the members onto its first argument: only a
 * platform class (`global.Name`, or a name nothing in the script declares) is a safe target,
 * never `this`, a global object or a variable of the script.
 */
function extendsAClass(target: AnyNode | undefined, scopes: ScopeAnalysis, aliases: GlobalAliases): boolean {
  if (target && aliases.holds(target)) return false;
  if (target?.type === "Identifier") return !GLOBAL_OBJECTS.has(target.name) && !scopes.resolve(target);
  return (
    target?.type === "MemberExpression" &&
    !target.computed &&
    target.object.type === "Identifier" &&
    GLOBAL_OBJECTS.has(target.object.name) &&
    !scopes.resolve(target.object) &&
    target.property.type === "Identifier" &&
    !GLOBAL_OBJECTS.has(target.property.name)
  );
}

/** The `Object` members that cannot hand out a member by an unstated name (`Object.create` only without a descriptor map). */
const PLAIN_OBJECT_MEMBERS = new Set(["create", "keys"]);

function traceEscapes(program: AnyNode, scopes: ScopeAnalysis, aliases: GlobalAliases): EscapeTrace {
  const names = new Set<string>();
  const parents = new WeakMap<AnyNode, AnyNode>();
  let untracked = false;
  const scan = (node: AnyNode, parent: AnyNode | undefined, key: string | undefined): void => {
    if (parent) parents.set(node, parent);
    if (node.type === "MemberExpression") {
      const name = statedName(node);
      const called = (parent?.type === "CallExpression" || parent?.type === "NewExpression") && parent.callee === node;
      const defined = parent?.type === "AssignmentExpression" && parent.left === node && parent.right.type === "FunctionExpression";
      if (name !== undefined && !called && !defined) names.add(name);
      if (name !== undefined && UNTRACKED_NAMES.has(name)) {
        untracked = true;
      }
      if (name === undefined) {
        const written = parent?.type === "AssignmentExpression" && parent.operator === "=" && parent.left === node;
        // The idiom `this[k] = opts[k]` copies each member to the instance under its own name.
        const copy =
          parent?.type === "AssignmentExpression" &&
          parent.operator === "=" &&
          parent.right === node &&
          parent.left.type === "MemberExpression" &&
          parent.left.object.type === "ThisExpression" &&
          parent.left.computed &&
          parent.left.property.type === "Identifier" &&
          node.property.type === "Identifier" &&
          parent.left.property.name === node.property.name;
        if (!written && !copy) untracked = true;
      }
    } else if (node.type === "Identifier") {
      if (isVariableName(parent, key ?? "")) {
        if (node.name === "Reflect" || node.name === "Proxy") untracked = true;
        else if (node.name === "Object") {
          const member = parent?.type === "MemberExpression" && parent.object === node ? statedName(parent) : undefined;
          const call = parents.get(parent as AnyNode);
          const argc = call?.type === "CallExpression" ? call.arguments.length : 0;
          const extending =
            member === "extendsObject" && call?.type === "CallExpression" && call.callee === parent && extendsAClass(call.arguments[0], scopes, aliases);
          if (!extending && (member === undefined || !PLAIN_OBJECT_MEMBERS.has(member) || (member === "create" && argc > 1))) untracked = true;
        }
      }
    } else if (node.type === "Property" && parent?.type === "ObjectPattern") {
      if (node.computed && !(node.key.type === "Literal")) untracked = true;
      else if (node.key.type === "Identifier") names.add(node.key.name);
      else if (node.key.type === "Literal") names.add(String(node.key.value));
    } else if (
      node.type === "WithStatement" ||
      (node.type === "RestElement" && parent?.type === "ObjectPattern") ||
      (node.type === "SpreadElement" && parent?.type === "ObjectExpression")
    ) {
      untracked = true;
    }
    for (const child of childrenOf(node)) scan(child.node, node, child.key);
  };
  scan(program, undefined, undefined);
  return { names, parents, untracked, aliases };
}

/** Whether a function is only constructed, and whether its own name escapes: told once for each function, for all its `this` (FIX-071). */
const CONSTRUCTED = new WeakMap<AnyNode, boolean>();
const INNER_NAMES = new WeakMap<AnyNode, boolean>();

/** The answer kept for `fn`, asked for once. */
function toldOnce(told: WeakMap<AnyNode, boolean>, fn: AnyNode, ask: () => boolean): boolean {
  let answer = told.get(fn);
  if (answer === undefined) told.set(fn, (answer = ask()));
  return answer;
}

/** A function the script only ever calls as `new F(…)`: its one definition, no other reference. */
function onlyConstructed(binding: Binding, fn: AnyNode, trace: EscapeTrace): boolean {
  if (binding.definitions.length > 1) return false;
  return binding.references.every((id) => {
    if (binding.declarations.includes(id)) return true;
    const parent = trace.parents.get(id);
    if (parent?.type === "NewExpression" && parent.callee === id) return true;
    return parent?.type === "AssignmentExpression" && parent.left === id && parent.right === fn;
  });
}

/** A named function expression whose own name is used for anything but `new G(…)` can call itself plainly. */
function innerNameEscapes(fn: AnyNode, ctx: ScriptContext, trace: EscapeTrace): boolean {
  if (fn.type !== "FunctionExpression" || !fn.id) return false;
  const binding = ctx.scopes.resolve(fn.id);
  if (!binding) return true;
  return binding.references.some((id) => {
    if (binding.declarations.includes(id)) return false;
    const parent = trace.parents.get(id);
    return !(parent?.type === "NewExpression" && parent.callee === id);
  });
}

/**
 * Whether `this` at the walk's current position may be the global object. It is at the top level
 * and in any function that can be called plainly. It is an ordinary member only in a function the
 * script provably never lets escape (B-234): a method of an object literal or a prototype member
 * whose name is used only as `obj.name(…)`, or a function used only as `new F(…)`, whose own name
 * (a named function expression) is not used either. A function taken as a value, passed on,
 * aliased, called with `.call`/`.apply`/`.bind` or called plainly keeps the block, and so does
 * every function of a script that can reach a member by a name the analyzer cannot follow
 * (`o[k]` with an unknown `k`, `Reflect`, `Object.values`/`defineProperty`/…, a rest or spread of
 * an object, `with`). Arrow functions take the `this` of the code around them. The names are
 * tracked script-wide and not per object, which is deliberately conservative.
 */
function thisIsGlobal(chain: readonly AnyNode[], ctx: ScriptContext, trace: EscapeTrace): boolean {
  if (trace.untracked) return true;
  for (let i = chain.length - 1; i >= 0; i--) {
    const fn = chain[i]!;
    if (!isFunction(fn) || fn.type === "ArrowFunctionExpression") continue;
    if (toldOnce(INNER_NAMES, fn, () => innerNameEscapes(fn, ctx, trace))) return true;
    const parent = chain[i - 1];
    if (parent?.type === "Property" && parent.value === fn && parent.kind === "init" && !parent.computed) {
      const key = parent.key.type === "Identifier" ? parent.key.name : parent.key.type === "Literal" ? String(parent.key.value) : undefined;
      return key === undefined || trace.names.has(key);
    }
    if (parent?.type === "AssignmentExpression" && parent.right === fn && parent.left.type === "MemberExpression") {
      const name = statedName(parent.left);
      if (name === undefined || trace.names.has(name)) return true;
      return !freshReceiver(parent.left.object, chain.slice(0, i - 1), ctx, trace);
    }
    let binding: Binding | undefined;
    if (fn.type === "FunctionDeclaration" && fn.id) binding = ctx.scopes.resolve(fn.id);
    else if (parent?.type === "VariableDeclarator" && parent.init === fn && parent.id.type === "Identifier") binding = ctx.scopes.resolve(parent.id);
    else if (parent?.type === "AssignmentExpression" && parent.right === fn && parent.left.type === "Identifier") binding = ctx.scopes.resolve(parent.left);
    return !toldOnce(CONSTRUCTED, fn, () => binding !== undefined && onlyConstructed(binding, fn, trace));
  }
  return true;
}

/** The aliases of the global object (FIX-049) and the escape traces, built once for each program, when a rule first asks: most scripts have no `this` a rule asks about. */
const SHARED_ALIASES = new WeakMap<AnyNode, GlobalAliases>();
const SHARED_TRACES = new WeakMap<AnyNode, EscapeTrace>();

const sharedAliases = (ctx: ScriptContext): GlobalAliases => {
  let aliases = SHARED_ALIASES.get(ctx.program);
  if (!aliases) {
    aliases = namesGlobalObject(ctx) ? globalAliases(ctx.program, ctx.scopes, GLOBAL_OBJECTS, (member) => memberName(member, ctx)) : NO_GLOBAL_ALIASES;
    SHARED_ALIASES.set(ctx.program, aliases);
  }
  return aliases;
};

const sharedTrace = (ctx: ScriptContext): EscapeTrace => {
  let trace = SHARED_TRACES.get(ctx.program);
  if (!trace) {
    trace = traceEscapes(ctx.program, ctx.scopes, sharedAliases(ctx));
    SHARED_TRACES.set(ctx.program, trace);
  }
  return trace;
};

/**
 * Whether `this` at the walk's current position may be the global object, by B-234's rule, for
 * another rule: the never list's class words (B-259 review round 3).
 */
export function thisMayBeGlobal(ctx: WalkContext): boolean {
  return thisIsGlobal(ctx.ancestors, ctx, sharedTrace(ctx));
}

/** The parent of a node anywhere in the program, from the same trace (B-259 review round 7). */
export function parentOf(node: AnyNode, ctx: WalkContext): AnyNode | undefined {
  return sharedTrace(ctx).parents.get(node);
}

/**
 * Whether a `this` node anywhere in the program may be the global object, by the same rule over
 * its own ancestors: an answer that does not wait for the walk to reach the node (B-259 review
 * round 6).
 */
export function thisNodeMayBeGlobal(node: AnyNode, ctx: ScriptContext): boolean {
  const trace = sharedTrace(ctx);
  const chain: AnyNode[] = [];
  for (let parent = trace.parents.get(node); parent; parent = trace.parents.get(parent)) chain.push(parent);
  return thisIsGlobal(chain.reverse(), ctx, trace);
}

/**
 * Whether a `this` node may be the global object by B-234's reading of its own functions only: at
 * the top level, or in a function the script may call plainly. A construct that reaches a member by
 * a name the analyzer cannot follow does not make every `this` the global object here: what reads
 * such a member is judged where it stands (EXEC-UNMODELED's writes to the global object, FIX-152).
 */
export function thisNodeMayBeGlobalByFunction(node: AnyNode, ctx: WalkContext): boolean {
  const trace = sharedTrace(ctx);
  const chain: AnyNode[] = [];
  for (let parent = trace.parents.get(node); parent; parent = trace.parents.get(parent)) chain.push(parent);
  return thisIsGlobal(chain.reverse(), ctx, trace.untracked ? { ...trace, untracked: false } : trace);
}

/**
 * A function or class of the script whose `prototype` stays its own: one definition, and no use
 * but `new X(…)` and `X.prototype.name`, so nothing assigns, aliases or hands out the prototype.
 */
function ownsPrototype(object: AnyNode, ctx: ScriptContext, trace: EscapeTrace): boolean {
  if (object.type !== "Identifier") return false;
  const binding = ctx.scopes.resolve(object);
  const only = binding?.definitions.length === 1 ? binding.definitions[0] : undefined;
  const declared = only?.kind === "function" || only?.kind === "class" || (only?.kind === "init" && only.value?.type === "FunctionExpression");
  if (!binding || !declared) return false;
  return binding.references.every((id) => {
    if (binding.declarations.includes(id)) return true;
    const parent = trace.parents.get(id);
    if (parent?.type === "NewExpression" && parent.callee === id) return true;
    if (parent?.type !== "MemberExpression" || parent.object !== id || statedName(parent) !== "prototype") return false;
    const outer = trace.parents.get(parent);
    return outer?.type === "MemberExpression" && outer.object === parent;
  });
}

/**
 * The object a member function is assigned to is never the global object: the prototype of a
 * function of the script that keeps it, an object literal no other write replaces, as a variable
 * or as the global object's property of that name (`this.o = this`), or the instance a relaxed
 * function builds. A `new` result is not fresh (a constructor can return the
 * global object), and neither is any other receiver.
 */
function freshReceiver(object: AnyNode, outer: readonly AnyNode[], ctx: ScriptContext, trace: EscapeTrace): boolean {
  if (object.type === "ThisExpression") return !thisIsGlobal(outer, ctx, trace);
  if (object.type === "MemberExpression") return statedName(object) === "prototype" && ownsPrototype(object.object, ctx, trace);
  if (object.type !== "Identifier") return false;
  const binding = ctx.scopes.resolve(object);
  const only = binding?.definitions.length === 1 ? binding.definitions[0] : undefined;
  return only?.kind === "init" && only.value?.type === "ObjectExpression" && !trace.aliases.mayReplace(binding!);
}

const isEcmaScriptGlobal = (name: string): boolean => serverGlobal(name)?.id === "ecmascript";

/** True when a global (dotted) name has a catalogue entry: a global, a method receiver or a class. */
function isCatalogued(name: string): boolean {
  return lookupGlobal(name).length > 0 || hasMethods(name) || knownClass(name) !== undefined;
}

/**
 * A receiver a computed call can reach a platform method on: anything but plain values
 * (array and object literals, strings) and ECMAScript built-ins (`Math[op]()`).
 */
function isDynamicReceiver(object: AnyNode, ctx: WalkContext): boolean {
  const name = globalName(object, ctx.scopes);
  if (name !== undefined) {
    const root = stripGlobal(name).split(".")[0]!;
    return !isEcmaScriptGlobal(root) || lookupGlobal(root).length > 0;
  }
  return ctx.values.valueOf(object).some((v) => v.kind !== "Plain" && v.kind !== "Str");
}

const PLATFORM_VALUES: ReadonlySet<AbstractValue["kind"]> = new Set(["GR", "GQ", "Element", "User", "Session"]);

/** A platform object: a typed Glide value, `gs`, or an instance of a catalogued class. */
function isPlatformObject(expr: AnyNode, ctx: WalkContext): boolean {
  const name = globalName(expr, ctx.scopes);
  if (name !== undefined) return stripGlobal(name) === "gs" || isCatalogued(stripGlobal(name));
  return ctx.values.valueOf(expr).some((v) => PLATFORM_VALUES.has(v.kind) || (v.kind === "Class" && isCatalogued(stripGlobal(v.name))));
}

/** A function the script itself defines: its body is analyzed by the walk. */
function isScriptFunction(expr: AnyNode, scopes: ScopeAnalysis): boolean {
  const node = unwrap(expr);
  if (node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression") return true;
  if (node.type !== "Identifier") return false;
  const binding = scopes.resolve(node);
  if (!binding || binding.definitions.length === 0) return false;
  return binding.definitions.every(
    (d) =>
      d.kind === "function" ||
      ((d.kind === "init" || d.kind === "assign") && (d.value?.type === "FunctionExpression" || d.value?.type === "ArrowFunctionExpression")),
  );
}

/** True when `node` is the callee of a call or `new`, without anything in between. */
function isDirectCallee(node: AnyNode, ctx: WalkContext): boolean {
  const parent = ctx.parent;
  return (parent?.type === "CallExpression" || parent?.type === "NewExpression") && parent.callee === node;
}

/** Where the value of `node` flows (ast.ts `valueFlow`), from the walk's ancestors. */
function flowOf(node: AnyNode, ctx: WalkContext): "stored" | "function" | undefined {
  return valueFlow(node, ctx.ancestors, (member) => memberName(member, ctx));
}

/** The variable a stored value is written to (`var f = …`, `f = …`), if any. */
function storedInto(node: AnyNode, ctx: WalkContext): Binding | undefined {
  const parent = ctx.parent;
  if (parent?.type === "VariableDeclarator" && parent.init === node && parent.id.type === "Identifier") return ctx.scopes.resolve(parent.id);
  if (parent?.type === "AssignmentExpression" && parent.right === node && parent.left.type === "Identifier") return ctx.scopes.resolve(parent.left);
  return undefined;
}

/**
 * True when only prefix rows (`drop*`, `activate*`, `flush*`, `loadUserBy*`) match the name, in a
 * script that names none of their classes: a word such as `dropdown` or `activated` (B-035).
 */
function prefixWord(matches: readonly EffectMatch[], ctx: WalkContext): boolean {
  return matches.length > 0 && matches.every((m) => m.entry.kind === "method" && m.entry.method.endsWith("*") && !namesClass(ctx, m.entry.class));
}

/**
 * The values a pattern takes apart: a declaration's initializer, an assignment's right side, a
 * default's value. `unseen` when it may take apart a value the analyzer does not see: a parameter's,
 * a loop head's, a catch clause's, a member or element of another pattern's value, or the value a
 * default stands in for.
 */
function patternSources(node: ObjectPattern, ctx: WalkContext): { sources: AnyNode[]; unseen: boolean } {
  const parent = ctx.parent;
  if (parent?.type === "VariableDeclarator" && parent.id === node)
    return parent.init ? { sources: [parent.init], unseen: false } : { sources: [], unseen: true };
  if (parent?.type === "AssignmentExpression" && parent.left === node) return { sources: [parent.right], unseen: false };
  if (parent?.type === "AssignmentPattern" && parent.left === node) return { sources: [parent.right], unseen: true };
  return { sources: [], unseen: true };
}

/** The name a pattern's property takes: an identifier, a literal key or a computed key that is a known string. */
function patternKey(property: Extract<ObjectPattern["properties"][number], { type: "Property" }>, ctx: WalkContext): string | undefined {
  if (property.computed) return ctx.values.stringOf(property.key);
  if (property.key.type === "Identifier") return property.key.name;
  return property.key.type === "Literal" ? String(property.key.value) : undefined;
}

/** A few of the methods a match list names, for a message. */
function methodsOf(matches: readonly EffectMatch[]): string {
  const names = [...new Set(matches.map((m) => (m.entry.kind === "method" ? `${m.receiver ?? m.entry.class}.${m.entry.method}()` : m.entry.name)))];
  return names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ");
}

/** EXEC-JAVA for a member's `getClass` (FIX-159): a Java object's class, and with it Java reflection. */
export const JAVA_CLASS_MESSAGE =
  ".getClass hands out a Java object's class, and with it Java reflection: the script can load, make and call Java classes the analyzer does not see.";

function effectMessage(match: EffectMatch, name: string, table?: string | null): string {
  const entry = match.entry;
  const tail = entry.rule === "EXEC-DYNAMIC" ? " The analyzer cannot check that code, so no other rule applies to it." : "";
  if (entry.kind === "global") return `${name || entry.name} ${entry.effect}.${tail}`;
  const method = name || entry.method;
  // A method that acts on a table (B-035) names it, or says the analyzer cannot resolve it.
  const on = table === undefined ? "" : ` on ${table ?? "a table the analyzer cannot resolve"}`;
  if (match.via === "bare") {
    return (
      `${method}() is called on a value whose type the analyzer cannot determine, so it is treated as ` +
      `${entry.class}.${method}()${on}, which ${entry.effect}.${tail}`
    );
  }
  return `${match.receiver ?? entry.class}.${method}()${on} ${entry.effect}.${tail}`;
}

/** The tables a match writes records to: DML methods and constructors with a table argument. */
function writtenTables(match: EffectMatch): ReadonlyArray<string | null> {
  if (match.entry.kind === "method") return match.entry.dml ? match.tables : [];
  return match.entry.tableArg !== undefined ? match.tables : [];
}

/** A write of a table the catalogue lists as sensitive. */
export function tableMessage(what: string, table: string, entry: TableEntry): string {
  const fields = entry.fields.length > 0 ? ` (sensitive fields: ${entry.fields.join(", ")})` : "";
  return `${what} writes ${table}, which ${entry.effect}${fields}.`;
}

// ---------------------------------------------------------------------------------------
// The walk rule

interface Reported {
  rule: string;
  message: string;
  position: Position;
  binding?: number | string;
  confidence?: Confidence;
  fix?: string;
  /** The table the finding is about: a table rule's (B-259) or a TableUtils drop's (B-035). One finding per rule, line and table. */
  table?: string;
}

interface BulkSite {
  /** Where the write runs: the call, the template, or the member taken without a call the analyzer reads. */
  call: AnyNode;
  /** The records' object; undefined when the analyzer cannot tell. */
  receiver: AnyNode | undefined;
  position: Position;
  what: string;
  effect: string;
  tables: ReadonlyArray<string | null>;
  binding?: number | string;
}

interface StoredRead {
  binding: Binding;
  position: Position;
  message: string;
}

/** The tier-X safety rules, EXEC-DYNAMIC-MEMBER and CALL-SCRIPT-INCLUDE, as one rule of the shared walk. */
export function dangerousRule(options: DangerousRuleOptions = {}): WalkRule {
  const reported = new Set<string>();
  const bulkSites: BulkSite[] = [];
  /** The knowledge's script fields, for the code tables (B-259). */
  const tableMap = options.hasScriptField ? { hasScriptField: options.hasScriptField } : {};
  const storedReads: StoredRead[] = [];

  const report = (ctx: WalkContext | FinishContext, r: Reported): void => {
    const { line, column } = r.position;
    // One finding per rule and line (and table): a single evasion often matches more than one
    // pattern, while each table a line writes (B-259) or drops (B-035) gets its own finding.
    const key = `${r.rule}@${line}${r.table !== undefined ? `@${r.table}` : ""}`;
    if (reported.has(key)) return;
    reported.add(key);
    const tierX = TIER_X.has(r.rule);
    const finding: PolicyFinding = {
      rule: r.rule,
      action: tierX ? "block" : "info",
      resolve: tierX ? "approve" : "fix",
      line,
      column,
      snippet: ctx.source?.snippet(line, column) ?? "",
      message: r.message,
    };
    if (r.fix) finding.fix = r.fix;
    if (tierX) finding.unlock = `--allow ${r.rule}${r.table === undefined ? "" : `:${r.table}`}`;
    if (r.confidence) finding.confidence = r.confidence;
    if (r.binding !== undefined) finding.binding = r.binding;
    if (r.table !== undefined) finding.table = r.table;
    ctx.report(finding);
  };

  const dynamicMember = (ctx: WalkContext, position: Position, message: string): void =>
    report(ctx, { rule: "EXEC-DYNAMIC-MEMBER", message, position, confidence: "medium" });

  /** Tier-X effects of a match, and of the sensitive tables it writes. */
  const reportMatches = (ctx: WalkContext, matches: readonly EffectMatch[], position: Position, name: string): void => {
    for (const match of matches) {
      const rule = match.entry.rule;
      if (rule !== null && TIER_X.has(rule)) {
        if (match.entry.kind === "method" && match.entry.tableArg !== undefined) {
          // B-035: one finding per table the method acts on; one the analyzer cannot resolve has no table.
          for (const table of new Set(match.tables.length > 0 ? match.tables : [null])) {
            report(ctx, { rule, message: effectMessage(match, name, table), position, ...(table !== null ? { table } : {}) });
          }
        } else report(ctx, { rule, message: effectMessage(match, name), position });
      }
      const what = match.entry.kind === "method" ? `${match.receiver ?? match.entry.class}.${name || match.entry.method}()` : name || match.entry.name;
      for (const table of writtenTables(match)) {
        if (table === null) continue;
        const byRule = new Map<string, TableEntry>();
        for (const entry of tableEffects(table, tableMap)) for (const r of entry.rules) if (TIER_X.has(r) && !byRule.has(r)) byRule.set(r, entry);
        for (const [r, entry] of byRule) report(ctx, { rule: r, message: tableMessage(what, table, entry), position, table });
      }
    }
  };

  const scriptInclude = (node: CallExpression | NewExpression, ctx: WalkContext): void => {
    const callee = unwrap(node.callee);
    const candidates: string[] = [];
    const own = globalName(callee, ctx.scopes);
    if (own !== undefined) candidates.push(stripGlobal(own));
    if (node.type === "CallExpression" && callee.type === "MemberExpression") {
      const object = globalName(callee.object, ctx.scopes);
      if (object !== undefined) candidates.push(stripGlobal(object));
    }
    for (const name of candidates) {
      const parts = name.split(".");
      if (isCatalogued(name) || parts.some((_, i) => lookupGlobal(parts.slice(0, i + 1).join(".")).length > 0)) continue;
      let known: boolean;
      if (options.isScriptInclude) known = options.isScriptInclude(name);
      else if (serverGlobal(parts[0]!)) known = false;
      else if (scopeNamespace(parts[0]!)) known = parts.length === 2;
      else known = parts.length === 1 && node.type === "NewExpression";
      if (!known) continue;
      const message = options.isScriptInclude
        ? `${name} is a script include; the analyzer does not analyze what it does.`
        : `${name} is not a platform API the analyzer knows; if it is a script include, the analyzer does not analyze what it does.`;
      report(ctx, { rule: "CALL-SCRIPT-INCLUDE", message, position: positionOf(callee) });
      return;
    }
  };

  /** `obj[key]()`, `new obj[key]()` and `obj[key]` as the tag of a template, with a key that is not a known string. */
  const computedCallee = (node: CallNode | NewExpression, ctx: WalkContext): void => {
    const callee = unwrap(node.type === "TaggedTemplateExpression" ? node.tag : node.callee);
    if (callee.type !== "MemberExpression" || !callee.computed || memberName(callee, ctx) !== undefined) return;
    if (!isDynamicReceiver(callee.object, ctx)) return;
    dynamicMember(
      ctx,
      positionOf(callee.property),
      `${sourceName(callee.object) || "A value"}[…] calls a method whose name is computed at run time, so the analyzer ` +
        "cannot tell which method runs; it may be a write or any other platform call.",
    );
  };

  /** `f.call(gr, …)`, `f.apply(gs, …)`, `gr[m].call(gr)`, and `Reflect.apply(f, gr, …)`, which runs `f` with `gr` as its receiver too (FIX-285). */
  const functionMethod = (node: CallExpression, ctx: WalkContext): void => {
    const callee = unwrap(node.callee);
    const applied = mayBeReflectApply(callee, ctx) ? argumentAt(node.arguments, 0) : undefined;
    // A function method run by another may run its function on any of the arguments (FIX-285); one by a
    // name the analyzer cannot tell is the computed call below.
    const runs = (target: AnyNode): boolean => runsAnother(target, ctx) && (target.type !== "MemberExpression" || memberName(target, ctx) !== undefined);
    const another =
      applied && applied.type !== "SpreadElement"
        ? runs(unwrap(applied)) && node.arguments.slice(1)
        : callee.type === "MemberExpression" && FUNCTION_METHODS.has(memberName(callee, ctx) ?? "") && runs(unwrap(callee.object)) && node.arguments;
    const platform = another ? receiversIn(another).find((value) => value.type !== "SpreadElement" && isPlatformObject(value, ctx)) : undefined;
    if (platform) {
      dynamicMember(
        ctx,
        positionOf(callee.type === "MemberExpression" ? callee.property : callee),
        `${sourceName(callee) || "A function method"}() runs a function the analyzer cannot resolve, which may run with a platform object ` +
          `(${sourceName(platform) || "a GlideRecord or gs"}) as this, so it may call any of its methods.`,
      );
      return;
    }
    const appliedTo = applied ? argumentAt(node.arguments, 1) : undefined;
    if (applied && applied.type !== "SpreadElement" && appliedTo && appliedTo.type !== "SpreadElement" && isPlatformObject(appliedTo, ctx)) {
      const target = unwrap(applied);
      const root = globalName(target, ctx.scopes);
      if (isScriptFunction(target, ctx.scopes) || (root !== undefined && isEcmaScriptGlobal(stripGlobal(root).split(".")[0]!))) return;
      dynamicMember(
        ctx,
        positionOf(callee.type === "MemberExpression" ? callee.property : callee),
        `Reflect.apply() runs ${sourceName(target) || "a function"}, which the analyzer cannot resolve, with a platform object ` +
          `(${sourceName(appliedTo) || "a GlideRecord or gs"}) as this, so it may call any of its methods.`,
      );
      return;
    }
    // An array method's callback runs with the `this` given after it, however the method is run (FIX-285).
    for (const { method, fn, on } of thisArgRuns(node, ctx)) {
      if (!on || !isPlatformObject(on, ctx)) continue;
      const run = fn && unwrap(fn);
      const owner = run && globalName(run, ctx.scopes);
      if (run && (isScriptFunction(run, ctx.scopes) || (owner !== undefined && isEcmaScriptGlobal(stripGlobal(owner).split(".")[0]!)))) continue;
      dynamicMember(
        ctx,
        positionOf(callee.type === "MemberExpression" ? callee.property : callee),
        `${method}() runs ${(run && sourceName(run)) || "a function"}, which the analyzer cannot resolve, with a platform object ` +
          `(${sourceName(on) || "a GlideRecord or gs"}) as this, so it may call any of its methods.`,
      );
      return;
    }
    if (callee.type !== "MemberExpression") return;
    const name = memberName(callee, ctx);
    if (name === undefined || !FUNCTION_METHODS.has(name)) return;
    const target = unwrap(callee.object);
    if (target.type === "MemberExpression" && target.computed && memberName(target, ctx) === undefined && isDynamicReceiver(target.object, ctx)) {
      dynamicMember(
        ctx,
        positionOf(target.property),
        `${sourceName(target.object) || "A value"}[…].${name}() calls a method whose name is computed at run time, ` +
          "so the analyzer cannot tell which method runs.",
      );
      return;
    }
    const thisArg = argumentAt(node.arguments, 0);
    if (!thisArg || thisArg.type === "SpreadElement" || !isPlatformObject(thisArg, ctx)) return;
    if (isScriptFunction(target, ctx.scopes)) return;
    const root = globalName(target, ctx.scopes);
    if (root !== undefined && isEcmaScriptGlobal(stripGlobal(root).split(".")[0]!)) return;
    dynamicMember(
      ctx,
      positionOf(callee.property),
      `${sourceName(target) || "A function"}.${name}() runs a function the analyzer cannot resolve with a platform ` +
        `object (${sourceName(thisArg) || "a GlideRecord or gs"}) as this, so it may call any of its methods.`,
    );
  };

  const bulkSite = (ctx: WalkContext, match: EffectMatch, call: AnyNode, position: Position, name: string, receiver: AnyNode | undefined): void => {
    const entry = match.entry;
    if (entry.kind !== "method") return;
    bulkSites.push({
      call,
      receiver,
      position,
      what:
        match.via === "bare"
          ? `${name || entry.method}() on a value whose type the analyzer cannot determine (treated as ${entry.class}.${name || entry.method}())`
          : `${match.receiver ?? entry.class}.${name || entry.method}()`,
      effect: entry.effect,
      tables: match.tables,
      binding: receiver && recordBindingKey(receiver, ctx.scopes),
    });
  };

  /**
   * `Object.values(tu)`, `Object.entries(tu)`, `Object.getOwnPropertyDescriptors(tu)`: they hand out
   * every member of a platform object, methods included, as a rest element does (B-035).
   */
  const enumeratedMembers = (node: CallExpression, ctx: WalkContext): void => {
    const callee = unwrap(node.callee);
    if (callee.type !== "MemberExpression") return;
    const name = staticPropertyName(callee);
    const owner = globalName(callee.object, ctx.scopes) ?? aliasedGlobalName(callee.object, ctx.scopes);
    if (owner !== "Object" || name === undefined || !MEMBER_ENUMERATORS.has(name)) return;
    const arg = node.arguments[0];
    if (!arg || arg.type === "SpreadElement") return;
    const { matches } = unnamedMemberEffects([arg], false, ctx);
    if (matches.length === 0) return;
    dynamicMember(
      ctx,
      positionOf(callee.property),
      `Object.${name}() hands out every member of ${sourceName(arg) || matches[0]!.receiver}, among them ${methodsOf(matches)}, ` +
        "so the analyzer cannot follow where they are called.",
    );
  };

  /** A call, or a template whose tag is a method: `gr.insert`x`` calls gr.insert (FIX-070). */
  const visitCall = (node: CallNode, ctx: WalkContext): void => {
    const call = node.type === "CallExpression" ? node : undefined;
    const callee = unwrap(node.type === "CallExpression" ? node.callee : node.tag);
    const member = callee.type === "MemberExpression" ? callee : undefined;
    const position = member ? positionOf(member.property) : positionOf(node);
    const name = member ? (memberName(member, ctx) ?? "") : "";
    for (const match of effectsAt(node, ctx)) {
      // A method run another way (`gr.insert.call(gr)`) has its own place, name and record (FIX-106).
      const run = match.run;
      const at = run ? positionOf(run.at) : position;
      const method = run ? (memberName(run.member, ctx) ?? "") : name;
      const receiver = run ? run.on : member?.object;
      reportMatches(ctx, [match], at, method);
      const entry = match.entry;
      if (entry.kind !== "method") continue;
      if (entry.rule === "WRITE-BULK") {
        bulkSite(ctx, match, node, at, method, receiver);
      } else if (entry.rule === "SIDE-EVENT") {
        const arg = run ? run.args[0] : node.type === "CallExpression" ? node.arguments[0] : node.quasi;
        const event = arg && arg.type !== "SpreadElement" ? ctx.values.stringOf(arg) : undefined;
        if (event !== undefined && NOTIFICATION_EVENT.test(event)) {
          report(ctx, {
            rule: "SIDE-EMAIL",
            message: `${method || entry.method}() queues the event '${event}', whose name looks like a notification; e-mail sent to real people cannot be undone.`,
            position: at,
            confidence: "medium",
          });
        }
      }
    }

    // Facts for the bulk-write filter check and for detached write methods.
    if (member) {
      const kind = name ? RECORD_FILTERS.get(name) : undefined;
      const object = unwrap(member.object);
      if (kind && object.type === "Identifier") {
        const binding = ctx.scopes.resolve(object);
        // A tag's filter is not read: a bulk write after it stays unfiltered (fail closed).
        const state = binding && call && filterCallState(kind, call, ctx);
        if (binding && state) ctx.addFact(binding, FILTER_FACT, { start: node.start, state } satisfies FilterFact);
      }
      if (FUNCTION_METHODS.has(name) && object.type === "Identifier") {
        const binding = ctx.scopes.resolve(object);
        if (binding) ctx.addFact(binding, CALLED_FACT, node.start);
      }
    } else if (callee.type === "Identifier") {
      const binding = ctx.scopes.resolve(callee);
      if (binding) ctx.addFact(binding, CALLED_FACT, node.start);
    }

    computedCallee(node, ctx);
    if (!call) return;
    functionMethod(call, ctx);
    scriptInclude(call, ctx);
    enumeratedMembers(call, ctx);
  };

  const visitGlobalReference = (node: AnyNode, ctx: WalkContext): void => {
    const parent = ctx.parent;
    if (parent?.type === "BinaryExpression" && parent.operator === "instanceof" && parent.right === node) return;
    const matches = effectsAt(node, ctx).filter((m) => m.via === "global");
    if (matches.length > 0) reportMatches(ctx, matches, positionOf(node), sourceName(node));
  };

  const visitMember = (node: MemberExpression, ctx: WalkContext): void => {
    visitGlobalReference(node, ctx);
    const name = memberName(node, ctx);
    const position = positionOf(node.computed ? node : node.property);

    // this[…], global[…], an alias of either, and the globals reached through `this.eval`, `globalThis.Packages`.
    const object = unwrap(node.object);
    const globalObject = object.type === "ThisExpression" ? thisMayBeGlobal(ctx) : sharedAliases(ctx).holds(object);
    if (globalObject) {
      const objectName = sourceName(object) || "The global object";
      const globals = name === undefined ? [] : lookupGlobal(name).filter((g) => g.rule !== null && (g.name === name || g.prefix));
      for (const entry of globals) {
        report(ctx, {
          rule: entry.rule!,
          message: `${objectName}.${name} is the global ${entry.name}, which ${entry.effect}.`,
          position: positionOf(node),
        });
      }
      const platform = name !== undefined && (globals.length > 0 || (serverGlobal(name) !== undefined && !isEcmaScriptGlobal(name)));
      // `global.X` names X, which the catalogue judges; only a computed `global[…]` hides the name.
      // So does `g.X` with `g = global`, where X is called or read on: taken as a value it is lost.
      const used = isDirectCallee(node, ctx) || (ctx.parent?.type === "MemberExpression" && ctx.parent.object === node);
      const itself = object.type === "Identifier" && object.name === "global" && !ctx.scopes.resolve(object);
      const named = itself || (used && aliasedGlobalName(object, ctx.scopes) === "global");
      if (node.computed || (platform && !named)) {
        dynamicMember(
          ctx,
          positionOf(node),
          node.computed
            ? `${objectName}[…] reaches a global by a computed name${name === undefined ? " the analyzer cannot determine" : ` ('${name}')`}, which hides which API is called.`
            : `${objectName}.${name} reaches the platform global ${name} through ${objectName}, which hides it from the analyzer.`,
        );
      }
    } else if (node.computed) {
      const objectName = globalName(node.object, ctx.scopes);
      if (objectName !== undefined) {
        const root = stripGlobal(objectName).split(".")[0]!;
        if (name !== undefined) {
          const full = stripGlobal(`${objectName}.${name}`);
          const globals = globalsNamed(full).filter((g) => g.rule !== null);
          if (globals.length > 0) {
            reportMatches(
              ctx,
              globals.map((entry) => ({ entry, via: "global" as const, receiver: full, tables: [] })),
              positionOf(node),
              full,
            );
          }
        } else if (!isEcmaScriptGlobal(root)) {
          dynamicMember(
            ctx,
            positionOf(node.property),
            `${objectName}[…] reads a member of a platform global by a name computed at run time, so the analyzer cannot tell which API is used.`,
          );
        }
      }
    }

    // Java reflection through a member's `getClass` (FIX-159, folding FIX-NEW-java-top-packages): a
    // Java object hands out its class, through which a script loads, makes and calls any Java class
    // (`getClassLoader().loadClass`, `getMethod(…).invoke`, `newInstance`, a field), where only
    // `.forName` on it counted. The global object's `getClass` is the global's, above.
    if (name === JAVA_CLASS_MEMBER && !globalObject) {
      const parent = ctx.parent;
      const chained = parent?.type === "MemberExpression" && parent.object === node;
      if (isDirectCallee(node, ctx) || chained || flowOf(node, ctx) !== undefined) {
        report(ctx, { rule: "EXEC-JAVA", message: JAVA_CLASS_MESSAGE, position });
      }
    }

    // The Function constructor reached through `.constructor` (`(function(){}).constructor('…')`).
    if (name === "constructor") {
      const parent = ctx.parent;
      const chained = parent?.type === "MemberExpression" && parent.object === node && staticPropertyName(parent) === "constructor";
      if (isDirectCallee(node, ctx) || chained || flowOf(node, ctx) !== undefined) {
        report(ctx, {
          rule: "EXEC-DYNAMIC",
          message:
            "A .constructor chain can reach the Function constructor, which runs code built from a string. " +
            "The analyzer cannot check that code, so no other rule applies to it.",
          position,
        });
      }
    }

    // A write method read without a call: `var f = gr.deleteRecord;`, `gs.setProperty.call(gs, …)`.
    if (name !== undefined && !isDirectCallee(node, ctx)) {
      const flow = takenFlow(node, ctx);
      if (flow === undefined) return;
      const matches = memberEffects(node, undefined, ctx).filter((m) => m.entry.rule !== null);
      if (matches.length === 0) return;
      const typed = matches.filter((m) => m.via === "class");
      // A word only B-035's `TableUtils.drop*` row matches (`dropdown`) handed straight to a function
      // is judged as before the row (`dropWord`); the other prefix rows keep FIX-106's rule.
      if (flow === "function" && dropWord(matches, ctx)) return;
      // Where no call the analyzer reads runs the method, its tables and effects are judged here (FIX-106).
      if (takenMethod(node, typed.length > 0, ctx)) {
        reportMatches(ctx, matches, position, name);
        // The record it runs on is not known there, so neither are its filters.
        for (const match of matches) if (match.entry.rule === "WRITE-BULK") bulkSite(ctx, match, node, position, name, undefined);
      }
      const what = `${sourceName(node.object) || "a value"}.${name}`;
      const message =
        `${what} takes the method ${name} without calling it, so the analyzer cannot follow where it is called; ` + `it ${matches[0]!.entry.effect}.`;
      if (typed.length > 0 || flow === "function") {
        dynamicMember(ctx, position, message);
      } else if (flow === "stored") {
        // An untyped receiver: report once the variable it is stored in is used, and at once when it
        // is stored anywhere else (a property, an array element, a return value), which the
        // analyzer does not follow (B-035). Not at once for a word only a prefix row matches
        // (`dropdown`, `activated`) in a script that names none of its classes.
        const binding = storedInto(node, ctx);
        if (binding) storedReads.push({ binding, position, message });
        else if (!prefixWord(matches, ctx)) dynamicMember(ctx, position, message);
      }
    }
  };

  /**
   * A member taken by destructuring is a member taken without a call (B-035): `var { drop: d } =
   * new TableUtils()` as `var d = tu.drop`. A method with a rule of a value the analyzer types is
   * EXEC-DYNAMIC-MEMBER where the pattern takes it, and so is a member of such a value taken under
   * a key the analyzer cannot read or by a rest element. A method it finds by its bare name, on a
   * value it cannot type or does not see (a parameter, a loop head, a catch clause, a member or
   * element of another pattern's value), is EXEC-DYNAMIC-MEMBER once the variable the pattern binds
   * it to is used: called, passed on, stored or returned; at once when the pattern stores it in a
   * member. A pattern nested under the method takes members of the function, which run nothing.
   */
  const visitPattern = (node: ObjectPattern, ctx: WalkContext): void => {
    const { sources, unseen } = patternSources(node, ctx);
    const from = sources.map(sourceName).find((name) => name !== "");
    for (const property of node.properties) {
      if (property.type === "RestElement") {
        const { matches } = unnamedMemberEffects(sources, unseen, ctx);
        if (matches.length === 0) continue;
        dynamicMember(
          ctx,
          positionOf(property),
          `A rest element copies every member of ${from ?? matches[0]!.receiver}, among them ${methodsOf(matches)}, ` +
            "so the analyzer cannot follow where they are called.",
        );
        continue;
      }
      // A Java object's `getClass` taken by destructuring (FIX-159): Java reflection, as a member's.
      if (patternKey(property, ctx) === JAVA_CLASS_MEMBER) report(ctx, { rule: "EXEC-JAVA", message: JAVA_CLASS_MESSAGE, position: positionOf(property) });
      const target = property.value.type === "AssignmentPattern" ? property.value.left : property.value;
      if (target.type === "ObjectPattern" || target.type === "ArrayPattern") continue;
      const key = patternKey(property, ctx);
      let typed: boolean;
      let prefix = false;
      let message: string;
      if (key !== undefined) {
        const matches = patternEffects(sources, unseen, key, ctx).filter((m) => m.entry.rule !== null);
        if (matches.length === 0) continue;
        const match = matches.find((m) => m.via === "class");
        typed = match !== undefined;
        prefix = prefixWord(matches, ctx);
        const effect = (match ?? matches[0]!).entry.effect;
        message = match
          ? `${from ?? match.receiver}.${key} is taken by destructuring, without a call, so the analyzer cannot follow where it is called; it ${effect}.`
          : `${key} is taken by destructuring from a value whose type the analyzer cannot determine, so it is treated as ` +
            `${methodsOf(matches)}, and the analyzer cannot follow where it is called; it ${effect}.`;
      } else {
        const { matches, untyped } = unnamedMemberEffects(sources, unseen, ctx);
        if (matches.length === 0 && !untyped) continue;
        typed = matches.length > 0;
        message =
          `A member of ${from ?? matches[0]?.receiver ?? "a value the analyzer cannot type"} is taken by destructuring under a name ` +
          `computed at run time, so the analyzer cannot tell which method it takes (${typed ? `among them ${methodsOf(matches)}` : "a write among them"}) ` +
          "or follow where it is called.";
      }
      const position = positionOf(property.key);
      const binding = target.type === "Identifier" ? ctx.scopes.resolve(target) : undefined;
      if (typed) dynamicMember(ctx, position, message);
      else if (binding) storedReads.push({ binding, position, message });
      else if (!prefix) dynamicMember(ctx, position, message);
    }
  };

  /** A use of a variable (USED_FACT): not where it is declared or written, nor where it is only read or tested. */
  /** The names each variable is declared or written by, asked at each of its uses (FIX-329). */
  const writtenBy = new Map<Binding, ReadonlySet<Identifier>>();
  const noteUse = (node: Identifier, ctx: WalkContext): void => {
    if (!isVariableName(ctx.parent, ctx.key)) return;
    const binding = ctx.scopes.resolve(node);
    if (!binding) return;
    let names = writtenBy.get(binding);
    if (!names) writtenBy.set(binding, (names = new Set([...binding.declarations, ...binding.definitions.map((d) => d.target)])));
    if (names.has(node)) return;
    if (isDirectCallee(node, ctx) || flowOf(node, ctx) !== undefined) ctx.addFact(binding, USED_FACT, node.start);
  };

  return {
    name: "dangerous",
    // A member read by reflection is that member (FIX-112).
    reflected: true,
    enter: {
      CallExpression: visitCall,
      NewExpression(node, ctx) {
        computedCallee(node, ctx);
        scriptInclude(node, ctx);
      },
      TaggedTemplateExpression: visitCall,
      Identifier(node, ctx) {
        visitGlobalReference(node, ctx);
        noteUse(node, ctx);
      },
      MemberExpression: visitMember,
      ObjectPattern: visitPattern,
      WithStatement(node, ctx) {
        const object = node.object;
        const name = globalName(object, ctx.scopes);
        if (name !== undefined && isEcmaScriptGlobal(stripGlobal(name).split(".")[0]!)) return;
        if (name === undefined && !ctx.values.valueOf(object).some((v) => v.kind !== "Plain" && v.kind !== "Str")) return;
        dynamicMember(
          ctx,
          positionOf(node),
          "with (…) makes every name in its body a possible member of the object, so the analyzer cannot tell which methods are called.",
        );
      },
    },
    finish(ctx) {
      for (const read of storedReads) {
        if (ctx.facts(read.binding, USED_FACT).length === 0) continue;
        report(ctx, { rule: "EXEC-DYNAMIC-MEMBER", message: read.message, position: read.position, confidence: "medium" });
      }
      if (bulkSites.length === 0) return;
      const groups = aliasGroups(ctx.scopes);
      for (const site of bulkSites) {
        const state = bulkFilter(site, ctx, groups);
        if (state === "filtered") continue;
        // One finding for each table the write may reach, and one without a table for what is not resolved (B-260).
        for (const table of new Set(site.tables.length > 0 ? site.tables : [null])) {
          const where = table === null ? "" : ` in ${table}`;
          const message =
            state === "unfiltered"
              ? `${site.what} ${site.effect}, and the analyzer sees no filter on it (addQuery, addEncodedQuery, addNullQuery, ` +
                `addActiveQuery, get or a GlideQuery where), so it acts on every record${where}.`
              : `${site.what} ${site.effect}, and its filter is computed at run time and may be empty, so it may act on every record${where}.`;
          report(ctx, {
            rule: "WRITE-UNFILTERED-BULK",
            message,
            position: site.position,
            binding: site.binding,
            ...(table === null ? {} : { table }),
            fix: "Filter the records with a literal addQuery/addEncodedQuery (or a GlideQuery where) before the bulk write.",
          });
        }
      }
    },
  };

  function bulkFilter(site: BulkSite, ctx: FinishContext, groups: Map<Binding, Set<Binding>>): FilterState {
    const states: FilterState[] = [];
    if (!site.receiver) return "unfiltered";
    let untyped = false;
    for (const value of ctx.values.valueOf(site.receiver)) {
      if (value.kind === "GQ") states.push(queryFilter(value.chain));
      else untyped = true;
    }
    if (untyped) states.push(bindingFilter(site, ctx, groups));
    if (states.includes("unfiltered")) return "unfiltered";
    return states.includes("maybe-empty") ? "maybe-empty" : "filtered";
  }

  function bindingFilter(site: BulkSite, ctx: FinishContext, groups: Map<Binding, Set<Binding>>): FilterState {
    const receiver = site.receiver && unwrap(site.receiver);
    if (receiver?.type !== "Identifier") return "unfiltered";
    const binding = ctx.scopes.resolve(receiver);
    if (!binding) return "unfiltered";
    let state: FilterState = "unfiltered";
    for (const member of groups.get(binding) ?? [binding]) {
      for (const fact of ctx.facts(member, FILTER_FACT) as readonly FilterFact[]) {
        if (fact.start >= site.call.start) continue;
        if (fact.state === "filtered") return "filtered";
        state = "maybe-empty";
      }
    }
    return state;
  }
}
