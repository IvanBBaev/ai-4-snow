// Safety rules of tier X, dynamic access and script-include calls (reviews/07 §4.2, SAN-08).
// Pure: no I/O.
//
// One walk rule reports the tier-X effects of the catalogue (api.ts): calls, global
// references and record writes on sensitive tables. The tier-W effects of the same calls
// are left to the write rules (write.ts); both rules run in the same walk.
//
// The analyzer is an accident guard, not a security boundary (R-10). The cheap ways to
// hide a call from it stay visible and are reported as tier X, so they need the user's
// `--allow` (and are refused on a protected instance, R-23):
//   - EXEC-DYNAMIC: `eval`, `Function`, evaluators, and the Function constructor reached
//     through `.constructor`;
//   - EXEC-DYNAMIC-MEMBER: a call of a computed member whose name is not a known string
//     (`gr[m]()`), a computed member of a platform global (`gs[x]`), access through
//     `this[…]`/`global[…]`, `with`, a write method read without a call
//     (`var f = gr.deleteRecord`), and `.call`/`.apply`/`.bind` with a platform object as
//     `this`.
// What stays invisible (script includes, business rules, flows) is listed by
// test/analyzer/bypass.test.js; CALL-SCRIPT-INCLUDE names the script-include calls as info.

import type { AnyNode, CallExpression, MemberExpression, NewExpression } from "../../../vendor/acorn/acorn.mjs";
import {
  CATALOGUE,
  effectsAt,
  knownClass,
  lookupGlobal,
  memberEffects,
  scopeNamespace,
  serverGlobal,
  stripGlobal,
  tableEffects,
  type EffectMatch,
  type TableEntry,
} from "../api.js";
import { childrenOf, isFunction, isVariableName, staticPropertyName, valueFlow } from "../ast.js";
import dangerousData from "../data/dangerous.json" with { type: "json" };
import { parseEncodedQuery } from "../encoded-query.js";
import { POLICY_PROPERTY_RULE, type PolicyFinding, type RuleDef } from "../policy/prerun.js";
import type { Binding, ScopeAnalysis } from "../scope.js";
import type { Confidence, Position } from "../types.js";
import { globalName, type AbstractValue } from "../values.js";
import type { FinishContext, WalkContext, WalkRule } from "../walk.js";
import { recordBindingKey } from "./write.js";

/** The rules this module reports, for the policy's rule catalogue. */
export const DANGEROUS_RULES: readonly RuleDef[] = [
  { id: "WRITE-UNFILTERED-BULK", tier: "X", suppressible: false },
  { id: "WRITE-SECURITY-TABLE", tier: "X", suppressible: false },
  { id: "WRITE-PROPERTY", tier: "X", suppressible: false },
  // Reserved for the instance owner (OD-31): refused on every profile, no flag unlocks it (prerun.ts).
  { id: POLICY_PROPERTY_RULE, tier: "X", suppressible: false },
  { id: "WRITE-SCHEMA", tier: "X", suppressible: false },
  { id: "SIDE-OUTBOUND", tier: "X", suppressible: false },
  { id: "SIDE-EMAIL", tier: "X", suppressible: false },
  { id: "EXEC-DYNAMIC", tier: "X", suppressible: false },
  { id: "EXEC-JAVA", tier: "X", suppressible: false },
  { id: "EXEC-ASYNC-JOB", tier: "X", suppressible: false },
  { id: "EXEC-DYNAMIC-MEMBER", tier: "X", suppressible: false },
  { id: "SEC-DECRYPT", tier: "X", suppressible: false },
  { id: "SEC-IMPERSONATE", tier: "X", suppressible: false },
  { id: "SEC-CACHE-FLUSH", tier: "X", suppressible: false },
  // Information only: the effects of the script include are not analyzed.
  { id: "CALL-SCRIPT-INCLUDE", tier: "R", suppressible: false },
];

const TIER_X: ReadonlySet<string> = new Set(DANGEROUS_RULES.filter((r) => r.tier === "X").map((r) => r.id));

export interface DangerousRuleOptions {
  /**
   * True when `name` (`Cleanup` or `x_acme_app.Cleanup`) is a script include in the
   * knowledge (script_includes.tsv). Without it, CALL-SCRIPT-INCLUDE reports `new X()` and
   * `x_scope.X` names that are neither platform globals nor in the catalogue.
   */
  isScriptInclude?: (name: string) => boolean;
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

// ---------------------------------------------------------------------------------------
// Bulk-write filters (WRITE-UNFILTERED-BULK)

/** `filtered`: a filter that restricts the rows; `maybe-empty`: only filters computed at run time. */
export type FilterState = "filtered" | "maybe-empty" | "unfiltered";

const FILTER_FACT = "dangerous.filter";
const CALLED_FACT = "dangerous.called";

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

const unwrap = (node: AnyNode): AnyNode => (node.type === "ChainExpression" || node.type === "ParenthesizedExpression" ? unwrap(node.expression) : node);

const positionOf = (node: AnyNode): Position => ({ line: node.loc!.start.line, column: node.loc!.start.column + 1 });

/** The name of a member: an identifier, a literal key or a key that is a known string. */
function memberName(node: MemberExpression, ctx: WalkContext): string | undefined {
  return staticPropertyName(node) ?? (node.computed ? ctx.values.stringOf(node.property) : undefined);
}

function sourceName(node: AnyNode): string {
  if (node.type === "Identifier") return node.name;
  if (node.type === "ThisExpression") return "this";
  if (node.type === "MemberExpression" && !node.computed && node.property.type === "Identifier") {
    const object = sourceName(node.object);
    return object === "" ? "" : `${object}.${node.property.name}`;
  }
  return "";
}

/** `this`, or `global`/`globalThis` when the script does not declare them. */
function isGlobalObject(node: AnyNode, scopes: ScopeAnalysis): boolean {
  const n = unwrap(node);
  return n.type === "ThisExpression" || (n.type === "Identifier" && GLOBAL_OBJECTS.has(n.name) && !scopes.resolve(n));
}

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
}

const EMPTY_TRACE: EscapeTrace = { names: new Set(), parents: new WeakMap(), untracked: true };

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
function extendsAClass(target: AnyNode | undefined, scopes: ScopeAnalysis): boolean {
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

function traceEscapes(program: AnyNode, scopes: ScopeAnalysis): EscapeTrace {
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
          const extending = member === "extendsObject" && call?.type === "CallExpression" && call.callee === parent && extendsAClass(call.arguments[0], scopes);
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
  return { names, parents, untracked };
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
function innerNameEscapes(fn: AnyNode, ctx: WalkContext, trace: EscapeTrace): boolean {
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
function thisIsGlobal(chain: readonly AnyNode[], ctx: WalkContext, trace: EscapeTrace): boolean {
  if (trace.untracked) return true;
  for (let i = chain.length - 1; i >= 0; i--) {
    const fn = chain[i]!;
    if (!isFunction(fn) || fn.type === "ArrowFunctionExpression") continue;
    if (innerNameEscapes(fn, ctx, trace)) return true;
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
    return !(binding && onlyConstructed(binding, fn, trace));
  }
  return true;
}

/**
 * A function or class of the script whose `prototype` stays its own: one definition, and no use
 * but `new X(…)` and `X.prototype.name`, so nothing assigns, aliases or hands out the prototype.
 */
function ownsPrototype(object: AnyNode, ctx: WalkContext, trace: EscapeTrace): boolean {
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
 * function of the script that keeps it, an object literal no other write replaces, or the
 * instance a relaxed function builds. A `new` result is not fresh (a constructor can return the
 * global object), and neither is any other receiver.
 */
function freshReceiver(object: AnyNode, outer: readonly AnyNode[], ctx: WalkContext, trace: EscapeTrace): boolean {
  if (object.type === "ThisExpression") return !thisIsGlobal(outer, ctx, trace);
  if (object.type === "MemberExpression") return statedName(object) === "prototype" && ownsPrototype(object.object, ctx, trace);
  if (object.type !== "Identifier") return false;
  const binding = ctx.scopes.resolve(object);
  const only = binding?.definitions.length === 1 ? binding.definitions[0] : undefined;
  return only?.kind === "init" && only.value?.type === "ObjectExpression";
}

const isEcmaScriptGlobal = (name: string): boolean => serverGlobal(name)?.id === "ecmascript";

/** True when a global (dotted) name has a catalogue entry: a global, a method receiver or a class. */
function isCatalogued(name: string): boolean {
  return lookupGlobal(name).length > 0 || CATALOGUE.methods.some((m) => m.class === name) || knownClass(name) !== undefined;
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
  return valueFlow(node, ctx.ancestors);
}

/** The variable a stored value is written to (`var f = …`, `f = …`), if any. */
function storedInto(node: AnyNode, ctx: WalkContext): Binding | undefined {
  const parent = ctx.parent;
  if (parent?.type === "VariableDeclarator" && parent.init === node && parent.id.type === "Identifier") return ctx.scopes.resolve(parent.id);
  if (parent?.type === "AssignmentExpression" && parent.right === node && parent.left.type === "Identifier") return ctx.scopes.resolve(parent.left);
  return undefined;
}

function effectMessage(match: EffectMatch, name: string): string {
  const entry = match.entry;
  const tail = entry.rule === "EXEC-DYNAMIC" ? " The analyzer cannot check that code, so no other rule applies to it." : "";
  if (entry.kind === "global") return `${name || entry.name} ${entry.effect}.${tail}`;
  const method = name || entry.method;
  if (match.via === "bare") {
    return (
      `${method}() is called on a value whose type the analyzer cannot determine, so it is treated as ` +
      `${entry.class}.${method}(), which ${entry.effect}.${tail}`
    );
  }
  return `${match.receiver ?? entry.class}.${method}() ${entry.effect}.${tail}`;
}

/** The tables a match writes records to: DML methods and constructors with a table argument. */
function writtenTables(match: EffectMatch): ReadonlyArray<string | null> {
  if (match.entry.kind === "method") return match.entry.dml ? match.tables : [];
  return match.entry.tableArg !== undefined ? match.tables : [];
}

function tableMessage(what: string, table: string, entry: TableEntry): string {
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
}

interface BulkSite {
  call: CallExpression;
  receiver: AnyNode;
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

const POLICY_PROPERTY = "ai4snow.policy";

/** The reserved property name, in any case, spelled out in a string value. */
const isPolicyName = (v: AbstractValue): boolean => v.kind === "Str" && v.value.trim().toLowerCase() === POLICY_PROPERTY;
const mentionsPolicyName = (v: AbstractValue): boolean => v.kind === "Str" && v.value.toLowerCase().includes(POLICY_PROPERTY);

interface PolicySite {
  position: Position;
  what: string;
}

/** The tier-X safety rules, EXEC-DYNAMIC-MEMBER and CALL-SCRIPT-INCLUDE, as one rule of the shared walk. */
export function dangerousRule(options: DangerousRuleOptions = {}): WalkRule {
  const reported = new Set<string>();
  const bulkSites: BulkSite[] = [];
  const storedReads: StoredRead[] = [];
  const policySites: PolicySite[] = [];
  let policyNameSeen = false;
  let trace: EscapeTrace = EMPTY_TRACE;

  const report = (ctx: WalkContext | FinishContext, r: Reported): void => {
    const { line, column } = r.position;
    // One finding per rule and line: a single evasion often matches more than one pattern.
    const key = `${r.rule}@${line}`;
    if (reported.has(key)) return;
    reported.add(key);
    const tierX = TIER_X.has(r.rule);
    const reserved = r.rule === POLICY_PROPERTY_RULE;
    const finding: PolicyFinding = {
      rule: r.rule,
      action: tierX ? "block" : "info",
      resolve: reserved ? "none" : tierX ? "approve" : "fix",
      line,
      column,
      snippet: ctx.source?.snippet(line, column) ?? "",
      message: r.message,
    };
    if (r.fix) finding.fix = r.fix;
    if (tierX && !reserved) finding.unlock = `--allow ${r.rule}`;
    if (r.confidence) finding.confidence = r.confidence;
    if (r.binding !== undefined) finding.binding = r.binding;
    ctx.report(finding);
  };

  const dynamicMember = (ctx: WalkContext, position: Position, message: string): void =>
    report(ctx, { rule: "EXEC-DYNAMIC-MEMBER", message, position, confidence: "medium" });

  /** Tier-X effects of a match, and of the sensitive tables it writes. */
  const reportMatches = (ctx: WalkContext, matches: readonly EffectMatch[], position: Position, name: string): void => {
    for (const match of matches) {
      const rule = match.entry.rule;
      if (rule !== null && TIER_X.has(rule)) report(ctx, { rule, message: effectMessage(match, name), position });
      const what = match.entry.kind === "method" ? `${match.receiver ?? match.entry.class}.${name || match.entry.method}()` : name || match.entry.name;
      for (const table of writtenTables(match)) {
        if (table === null) continue;
        const byRule = new Map<string, TableEntry>();
        for (const entry of tableEffects(table)) for (const r of entry.rules) if (TIER_X.has(r) && !byRule.has(r)) byRule.set(r, entry);
        for (const [r, entry] of byRule) report(ctx, { rule: r, message: tableMessage(what, table, entry), position });
        if (table.toLowerCase() === "sys_properties") policySites.push({ position, what });
      }
    }
  };

  const policyMessage = (what: string): string =>
    `${what} writes the property ${POLICY_PROPERTY}, which is reserved for the instance owner: ai-4-snow never creates or edits it, and no flag unlocks that.`;

  /** `gs.setProperty('ai4snow.policy', …)`, whatever the case or how the literals are joined. */
  const policySetProperty = (node: CallExpression, matches: readonly EffectMatch[], ctx: WalkContext, position: Position, name: string): void => {
    const arg = node.arguments[0];
    if (!arg || arg.type === "SpreadElement") return;
    const setter = matches.find((m) => m.entry.rule === "WRITE-PROPERTY" && m.entry.kind === "method");
    if (!setter || !ctx.values.valueOf(arg).some(isPolicyName)) return;
    report(ctx, { rule: POLICY_PROPERTY_RULE, message: policyMessage(`${setter.receiver ?? "gs"}.${name || "setProperty"}()`), position });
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

  /** `obj[key]()` and `new obj[key]()` with a key that is not a known string. */
  const computedCallee = (node: CallExpression | NewExpression, ctx: WalkContext): void => {
    const callee = unwrap(node.callee);
    if (callee.type !== "MemberExpression" || !callee.computed || memberName(callee, ctx) !== undefined) return;
    if (!isDynamicReceiver(callee.object, ctx)) return;
    dynamicMember(
      ctx,
      positionOf(callee.property),
      `${sourceName(callee.object) || "A value"}[…] calls a method whose name is computed at run time, so the analyzer ` +
        "cannot tell which method runs; it may be a write or any other platform call.",
    );
  };

  /** `f.call(gr, …)`, `f.apply(gs, …)`, `gr[m].call(gr)`. */
  const functionMethod = (node: CallExpression, ctx: WalkContext): void => {
    const callee = unwrap(node.callee);
    if (callee.type !== "MemberExpression") return;
    const name = staticPropertyName(callee);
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
    const thisArg = node.arguments[0];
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

  const visitCall = (node: CallExpression, ctx: WalkContext): void => {
    const callee = unwrap(node.callee);
    const member = callee.type === "MemberExpression" ? callee : undefined;
    const position = member ? positionOf(member.property) : positionOf(node);
    const name = member ? (memberName(member, ctx) ?? "") : "";
    const matches = effectsAt(node, ctx);
    reportMatches(ctx, matches, position, name);
    policySetProperty(node, matches, ctx, position, name);

    for (const match of matches) {
      const entry = match.entry;
      if (entry.kind !== "method" || !member) continue;
      if (entry.rule === "WRITE-BULK") {
        bulkSites.push({
          call: node,
          receiver: member.object,
          position,
          what:
            match.via === "bare"
              ? `${name || entry.method}() on a value whose type the analyzer cannot determine (treated as ${entry.class}.${name || entry.method}())`
              : `${match.receiver ?? entry.class}.${name || entry.method}()`,
          effect: entry.effect,
          tables: match.tables,
          binding: recordBindingKey(member.object, ctx.scopes),
        });
      } else if (entry.rule === "SIDE-EVENT") {
        const arg = node.arguments[0];
        const event = arg && arg.type !== "SpreadElement" ? ctx.values.stringOf(arg) : undefined;
        if (event !== undefined && NOTIFICATION_EVENT.test(event)) {
          report(ctx, {
            rule: "SIDE-EMAIL",
            message: `${name || entry.method}() queues the event '${event}', whose name looks like a notification; e-mail sent to real people cannot be undone.`,
            position,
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
        const state = binding && filterCallState(kind, node, ctx);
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
    functionMethod(node, ctx);
    scriptInclude(node, ctx);
  };

  const visitGlobalReference = (node: AnyNode, ctx: WalkContext): void => {
    const parent = ctx.parent;
    if (parent?.type === "BinaryExpression" && parent.operator === "instanceof" && parent.right === node) return;
    const matches = effectsAt(node, ctx).filter((m) => m.via === "global");
    if (matches.length > 0) reportMatches(ctx, matches, positionOf(node), sourceName(node));
  };

  /** A string that is, or is joined from literals into, the reserved name; used by the sys_properties write check. */
  const noteString = (node: AnyNode, ctx: WalkContext): void => {
    if (!policyNameSeen && ctx.values.valueOf(node).some(mentionsPolicyName)) policyNameSeen = true;
  };

  const visitMember = (node: MemberExpression, ctx: WalkContext): void => {
    visitGlobalReference(node, ctx);
    const name = memberName(node, ctx);
    const position = positionOf(node.computed ? node : node.property);

    // this[…], global[…], and the globals reached through `this.eval`, `globalThis.Packages`.
    const globalObject = isGlobalObject(node.object, ctx.scopes) && (unwrap(node.object).type !== "ThisExpression" || thisIsGlobal(ctx.ancestors, ctx, trace));
    if (globalObject) {
      const objectName = sourceName(unwrap(node.object));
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
      if ((node.computed || platform) && !(!node.computed && sourceName(unwrap(node.object)) === "global")) {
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
          const globals = CATALOGUE.globals.filter((g) => g.name === full && g.rule !== null);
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
      const flow = flowOf(node, ctx);
      if (flow === undefined) return;
      const matches = memberEffects(node, undefined, ctx).filter((m) => m.entry.rule !== null);
      if (matches.length === 0) return;
      const typed = matches.filter((m) => m.via === "class");
      const what = `${sourceName(node.object) || "a value"}.${name}`;
      const message =
        `${what} takes the method ${name} without calling it, so the analyzer cannot follow where it is called; ` + `it ${matches[0]!.entry.effect}.`;
      if (typed.length > 0 || flow === "function") {
        dynamicMember(ctx, position, message);
      } else {
        // An untyped receiver: report only when the variable it is stored in is called.
        const binding = storedInto(node, ctx);
        if (binding) storedReads.push({ binding, position, message });
      }
    }
  };

  return {
    name: "dangerous",
    enter: {
      Program(node, ctx) {
        trace = traceEscapes(node, ctx.scopes);
      },
      CallExpression: visitCall,
      NewExpression(node, ctx) {
        computedCallee(node, ctx);
        scriptInclude(node, ctx);
      },
      Identifier: visitGlobalReference,
      Literal: noteString,
      TemplateLiteral: noteString,
      BinaryExpression: noteString,
      MemberExpression: visitMember,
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
        if (ctx.facts(read.binding, CALLED_FACT).length === 0) continue;
        report(ctx, { rule: "EXEC-DYNAMIC-MEMBER", message: read.message, position: read.position, confidence: "medium" });
      }
      if (policyNameSeen) {
        for (const site of policySites) report(ctx, { rule: POLICY_PROPERTY_RULE, message: policyMessage(site.what), position: site.position });
      }
      if (bulkSites.length === 0) return;
      const groups = aliasGroups(ctx.scopes);
      for (const site of bulkSites) {
        const state = bulkFilter(site, ctx, groups);
        if (state === "filtered") continue;
        const known = site.tables.filter((t): t is string => t !== null);
        const where = known.length > 0 ? ` in ${known.join(", ")}` : "";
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
          fix: "Filter the records with a literal addQuery/addEncodedQuery (or a GlideQuery where) before the bulk write.",
        });
      }
    },
  };

  function bulkFilter(site: BulkSite, ctx: FinishContext, groups: Map<Binding, Set<Binding>>): FilterState {
    const states: FilterState[] = [];
    let untyped = false;
    for (const value of ctx.values.valueOf(site.receiver)) {
      if (value.kind === "GQ") states.push(value.chain.some((m) => GLIDE_QUERY_FILTERS.has(m)) ? "filtered" : "unfiltered");
      else untyped = true;
    }
    if (untyped) states.push(bindingFilter(site, ctx, groups));
    if (states.includes("unfiltered")) return "unfiltered";
    return states.includes("maybe-empty") ? "maybe-empty" : "filtered";
  }

  function bindingFilter(site: BulkSite, ctx: FinishContext, groups: Map<Binding, Set<Binding>>): FilterState {
    const receiver = unwrap(site.receiver);
    if (receiver.type !== "Identifier") return "unfiltered";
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
