// The methods a script runs, however a call is written (FIX-106). Pure: no I/O.
//
// `gr.update()` names its method and its record. The same method also runs as a template's tag
// (FIX-070), through `gr.update.call(gr)`, `gr.update.apply(gr, [])`, `gr.update.bind(gr)()` and
// `Reflect.apply(gr.update, gr, [])`, and each of these through variables the method is kept in
// (`var save = gr.update; save.call(gr)`). `methodRuns` reads them all into one shape: the member
// that names the method, the value it runs on, and its arguments.
//
// What it does not follow (a method put into an object or an array, handed to other code, or past
// its bounds) runs somewhere the analyzer does not see: `takenMethod` finds the members whose
// method may, so that the write rules count them as the write where they are taken (fail closed).

import type { AnyNode, CallExpression, Identifier, MemberExpression } from "../../vendor/acorn/acorn.mjs";
import { serverGlobal, stripGlobal } from "./api.js";
import { childrenOf, isCalled, isFunction, isVariableName, parentMap, staticPropertyName, treeNodes, unwrap, valueFlow, type CallNode } from "./ast.js";
import { paramsTrust } from "./params-trust.js";
import { isScriptFunction, type Binding, type Definition, type ScopeAnalysis } from "./scope.js";
import { aliasedGlobalName, globalName, isUntyped, type Values, type ValueSet } from "./values.js";

/** The methods one value may be; past it the rest is not read. */
export const MAX_TAKEN = 16;
/** How deep an expression, a chain of variables or a chain of binds is followed. */
export const MAX_DEPTH = 32;
/** The expressions read for one variable or call; past it the rest is not read. */
const MAX_READS = 1000;
/** The uses followed for one taken method; past it the method is not followed. */
const MAX_USES = 256;

/** The arguments kept for a bound method. Most rules read the first ones only; one that reads them all asks for `cut`. */
const MAX_BOUND_ARGS = 8;

/** What the resolution needs; a rule's walk context satisfies it. */
export interface InvocationContext {
  readonly scopes: ScopeAnalysis;
  readonly values: Values;
}

/** An argument of a run; undefined for one the analyzer does not see. */
export type Argument = AnyNode | undefined;

/** One method a call runs. */
export interface MethodRun {
  /** The member that names the method: the `gr.update` of `gr.update.call(gr)`. */
  readonly member: MemberExpression;
  /** Where the run is reported: the method's name, or the call's own when the method is named elsewhere. */
  readonly at: AnyNode;
  /** The value the method runs on (its `this`); undefined when the analyzer cannot tell. */
  readonly on: AnyNode | undefined;
  /** The arguments, in order. One the analyzer does not see is undefined, or missing. */
  readonly args: readonly Argument[];
  /** True when the method does not run through a call or a tag of the member itself. */
  readonly detached: boolean;
  /** True when the method is bound with arguments that `args` leaves out: more than MAX_BOUND_ARGS, or in a spread. */
  readonly cut: boolean;
}

/** A method taken as a value, and what `.bind` gave it. */
interface Taken {
  readonly member: MemberExpression;
  readonly bound?: { readonly on: AnyNode | undefined; readonly args: readonly Argument[]; readonly cut: boolean };
}

/**
 * The methods a value may be; `more` when a bound stopped the reading, so that it may be another,
 * and `rebound` when one of them may be bound with more arguments than were read.
 */
interface TakenSet {
  readonly methods: readonly Taken[];
  readonly more: boolean;
  readonly rebound: boolean;
}

const NOTHING: TakenSet = { methods: [], more: false, rebound: false };
const UNREAD: TakenSet = { methods: [], more: true, rebound: false };

interface Resolved {
  readonly bindings: Map<Binding, TakenSet>;
  /** The variables being read, to stop at a cycle (`a = b; b = a`). */
  readonly open: Set<Binding>;
  /** The cycles met so far, and the expressions read for the outermost variable. */
  cycles: number;
  reads: number;
  readonly runs: Map<AnyNode, readonly MethodRun[]>;
  /** The calls whose methods, or their arguments, are not read completely. */
  readonly partial: Set<AnyNode>;
  /** The ones of them that may run a method that was not read. */
  readonly others: Set<AnyNode>;
  /** The places that read each variable, without the ones that write it. */
  readonly uses: Map<Binding, readonly Identifier[]>;
}

/** The resolution of each analysis (one `Values` per walk), so that each node is read once. */
const resolutions = new WeakMap<Values, Resolved>();

function resolvedOf(ctx: InvocationContext): Resolved {
  let found = resolutions.get(ctx.values);
  if (!found) {
    found = { bindings: new Map(), open: new Set(), cycles: 0, reads: 0, runs: new Map(), partial: new Set(), others: new Set(), uses: new Map() };
    resolutions.set(ctx.values, found);
  }
  return found;
}

/** The name of a member: an identifier, a literal key or a key that is a known string. */
export function memberNameOf(member: MemberExpression, values: Values): string | undefined {
  return staticPropertyName(member) ?? (member.computed ? values.stringOf(member.property) : undefined);
}

/** Array methods that run their callback, their first argument, with their second as `this` (FIX-285). */
export const THIS_ARG_METHODS: ReadonlySet<string> = new Set([
  "forEach",
  "map",
  "filter",
  "some",
  "every",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "flatMap",
]);

/**
 * Where a call of the member `name` has the callback it runs with another `this`, that `this` one
 * further (FIX-285): an array method's first argument, `Array.from`'s second; -1 for any other.
 */
export function thisArgCallback(callee: MemberExpression, name: string | undefined, ctx: InvocationContext): number {
  if (name !== undefined && THIS_ARG_METHODS.has(name)) return 0;
  if (name !== "from") return -1;
  const owner = globalName(callee.object, ctx.scopes) ?? aliasedGlobalName(callee.object, ctx.scopes);
  return owner === "Array" || owner === "global.Array" ? 1 : -1;
}

/**
 * The argument at `index`, a spread of an array literal read as its elements; from a spread of anything
 * else on, that spread, which may hide any value (FIX-285).
 */
export function argumentAt(args: readonly AnyNode[], index: number): AnyNode | undefined {
  let at = 0;
  for (const argument of args) {
    if (argument.type !== "SpreadElement") {
      if (at++ === index) return argument;
      continue;
    }
    const list = unwrap(argument.argument);
    if (list.type !== "ArrayExpression" || list.elements.some((element) => !element || element.type === "SpreadElement")) return argument;
    if (index < at + list.elements.length) return list.elements[index - at]!;
    at += list.elements.length;
  }
  return undefined;
}

/**
 * The values a function method run by another may run its function on (FIX-285): each argument, an
 * element of one written as an array, and a spread for what it hides.
 */
export function receiversIn(args: readonly AnyNode[]): AnyNode[] {
  return args.flatMap((argument) => {
    const value = unwrap(argument.type === "SpreadElement" ? argument.argument : argument);
    return value.type === "ArrayExpression" ? value.elements.filter((element): element is NonNullable<typeof element> => element !== null) : [argument];
  });
}

/**
 * True for a function that runs another with a receiver it is given (FIX-285): a function's `call`,
 * `apply` or `bind`, also by a name the analyzer cannot tell (`Function.prototype.call`, `f.call`),
 * and Reflect's `apply`.
 */
export function runsAnother(target: AnyNode, ctx: InvocationContext): boolean {
  if (mayBeReflectApply(target, ctx)) return true;
  if (target.type !== "MemberExpression") return false;
  const name = memberNameOf(target, ctx.values);
  return name === undefined || name === "call" || name === "apply" || name === "bind";
}

/** What the script may write beyond its variables' own definitions (FIX-285), read once for each script: see {@link scriptWrites}. */
export interface ScriptWrites {
  /** A `with`: inside one a bare name may be a member of its object. */
  readonly withs: boolean;
  /** `eval` named: run directly, it may write any variable in sight. */
  readonly evals: boolean;
  /** `this`, `global` or `globalThis` used otherwise than for a member of it: any member of it may be written. */
  readonly globalHanded: boolean;
  /** A member written by a name the analyzer cannot read, on a value other than a string or a list or object literal (`this[k] = v`, `gr[k] = f`). */
  readonly unnamed: boolean;
  /** A member written by a name the analyzer cannot read on any value, a list or object literal's too, or an object literal's key it cannot read (`{ [k]: f }`). */
  readonly anyUnnamed: boolean;
  /** A writer of members or prototypes run (`Object.defineProperty`, `Object.assign`, `Reflect.set`, `__defineGetter__`). */
  readonly writers: boolean;
  /**
   * The names of the members written, updated, deleted or destructured into, on any value; the words of
   * the script's strings and templates; and its objects' keys.
   */
  readonly names: ReadonlySet<string>;
  /** The names of the members written, updated, deleted or destructured into, on any value, and the objects' keys: {@link names} without the strings' words. */
  readonly members: ReadonlySet<string>;
  /** The names a member of which is written (`gs.r = gr`), or that a writer of members is given first: what they hold is what the script puts there. */
  readonly on: ReadonlySet<string>;
}

/** The writers of members or prototypes, by their global names. */
const MEMBER_WRITERS: ReadonlySet<string> = new Set([
  "Object.defineProperty",
  "Object.defineProperties",
  "Object.assign",
  "Object.setPrototypeOf",
  "Reflect.set",
  "Reflect.defineProperty",
  "Reflect.setPrototypeOf",
]);

/** The names of the global object. */
const GLOBAL_OBJECT_NAMES: ReadonlySet<string> = new Set(["global", "globalThis"]);

/** The nodes {@link scriptWrites} reads: a case for each and no case for another, which the compiler checks. */
const WRITE_NODES = [
  "WithStatement",
  "AssignmentExpression",
  "UpdateExpression",
  "UnaryExpression",
  "ForInStatement",
  "ForOfStatement",
  "ArrayPattern",
  "ObjectPattern",
  "AssignmentPattern",
  "RestElement",
  "Property",
  "Literal",
  "TemplateLiteral",
  "ThisExpression",
  "Identifier",
  "MemberExpression",
  "CallExpression",
] as const;
type WriteNode = Extract<AnyNode, { type: (typeof WRITE_NODES)[number] }>;
const WRITE_TYPES: ReadonlySet<string> = new Set(WRITE_NODES);

const writesOf = new WeakMap<ScopeAnalysis, ScriptWrites>();

/** What the script may write beyond its variables' own definitions (FIX-285), read once for each script. */
export function scriptWrites(ctx: InvocationContext): ScriptWrites {
  const known = writesOf.get(ctx.scopes);
  if (known) return known;
  const { scopes, values } = ctx;
  const names = new Set<string>();
  const members = new Set<string>();
  const on = new Set<string>();
  const writes = { withs: false, evals: false, globalHanded: false, unnamed: false, anyUnnamed: false, writers: false, names, members, on };
  const written = (name: string): void => {
    names.add(name);
    members.add(name);
  };
  const words = (text: string | null | undefined): void => {
    for (const word of text?.match(/[A-Za-z_$][\w$]*/g) ?? []) names.add(word);
  };
  /** A written member: its name, or, where the analyzer cannot read it, a write of any name on a value that may hold members. */
  const target = (node: AnyNode | null | undefined): void => {
    if (!node) return;
    const member = unwrap(node);
    if (member.type !== "MemberExpression" || member.property.type === "PrivateIdentifier") return;
    const owner = unwrap(member.object);
    if (owner.type === "Identifier") on.add(owner.name);
    const name = memberNameOf(member, values);
    if (name !== undefined) {
      written(name);
      return;
    }
    writes.anyUnnamed = true;
    if (unwrap(member.object).type === "ThisExpression" || values.valueOf(member.object).some((v) => v.kind !== "Str" && v.kind !== "Plain")) {
      writes.unnamed = true;
    }
  };
  /** The global object used otherwise than for a member of it. */
  const handed = (node: AnyNode, parent: AnyNode | undefined): boolean => !(parent?.type === "MemberExpression" && parent.object === node);
  const root = scopes.program.node;
  const tree = root ? treeNodes(root) : undefined;
  for (let at = 0; tree && at < tree.nodes.length; at++) {
    if (!WRITE_TYPES.has(tree.types[at]!)) continue;
    const node = tree.nodes[at] as WriteNode;
    const parent = tree.nodes[tree.parents[at]!];
    const key = tree.keys[at]!;
    switch (node.type) {
      case "WithStatement":
        writes.withs = true;
        break;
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
      case "ArrayPattern":
        for (const element of node.elements) target(element);
        break;
      case "ObjectPattern":
        for (const property of node.properties) target(property.type === "RestElement" ? property.argument : property.value);
        break;
      case "AssignmentPattern":
        target(node.left);
        break;
      case "RestElement":
        target(node.argument);
        break;
      case "Property":
        if (parent?.type === "ObjectExpression" && !node.computed) {
          const key = node.key.type === "Identifier" ? node.key.name : String((node.key as { value?: unknown }).value);
          words(key);
          members.add(key);
        } else if (parent?.type === "ObjectExpression") {
          const key = values.stringOf(node.key);
          if (key === undefined) writes.anyUnnamed = true;
          else written(key);
        }
        break;
      case "Literal":
        if (typeof node.value === "string") words(node.value);
        break;
      case "TemplateLiteral":
        for (const quasi of node.quasis) words(quasi.value.cooked ?? quasi.value.raw);
        break;
      case "ThisExpression":
        if (handed(node, parent)) writes.globalHanded = true;
        break;
      case "Identifier":
        if (isVariableName(parent, key) && !scopes.resolve(node)) {
          if (node.name === "eval") writes.evals = true;
          if (GLOBAL_OBJECT_NAMES.has(node.name) && handed(node, parent)) writes.globalHanded = true;
        }
        break;
      case "MemberExpression":
        // `this.global` is the global object too.
        if (GLOBAL_OBJECT_NAMES.has(staticPropertyName(node) ?? "") && handed(node, parent)) writes.globalHanded = true;
        break;
      case "CallExpression": {
        const callee = unwrap(node.callee);
        const name = globalName(callee, scopes) ?? aliasedGlobalName(callee, scopes);
        if (name !== undefined && MEMBER_WRITERS.has(stripGlobal(name))) {
          writes.writers = true;
          const first = node.arguments[0] && unwrap(node.arguments[0]);
          if (first?.type === "Identifier") on.add(first.name);
        }
        const method = callee.type === "MemberExpression" ? memberNameOf(callee, values) : undefined;
        if (method === "__defineGetter__" || method === "__defineSetter__") writes.writers = true;
        break;
      }
      default:
        node satisfies never;
    }
  }
  writesOf.set(scopes, writes);
  return writes;
}

/**
 * True when the script may give the platform global `name` another value than the platform's (FIX-285):
 * a binding of its own (a declaration, an assignment, a pattern, a loop's variable) makes it no global
 * at all; beyond that a member of that name written on any value (`this.gs = …`, `global['gs'] = …`,
 * `[this.gs] = …`), a member the analyzer cannot name written, the global object handed on, a writer of
 * members run, the name in a string or as an object's key (`Object.defineProperty(o, 'gs', …)`), `eval`,
 * or a `with`, in which the name may be a member of the object.
 */
export function mayRebind(name: string, ctx: InvocationContext): boolean {
  const writes = scriptWrites(ctx);
  return writes.withs || writes.evals || writes.globalHanded || writes.unnamed || writes.writers || writes.names.has(name);
}

/**
 * The values a call writes members or a prototype of (FIX-285): the first argument of a writer of members
 * (`Object.defineProperty(gr, …)`, `Object.assign`, `Reflect.set`, `Object.setPrototypeOf` and the like),
 * and the receiver of `__defineGetter__` or `__defineSetter__`, however the writer is run (`methodRuns`:
 * through `call`, `apply`, `Reflect.apply`, a variable or a bound one). A getter or a function so put on
 * a value runs on it where its member is read or called: the value is a receiver of code the analyzer does
 * not see. One the analyzer does not see is undefined.
 */
export function memberWriterTargets(node: CallExpression, ctx: InvocationContext): Argument[] {
  const targets: Argument[] = [];
  for (const run of methodRuns(node, ctx)) {
    const name = memberNameOf(run.member, ctx.values);
    if (name === "__defineGetter__" || name === "__defineSetter__") {
      targets.push(run.on);
      continue;
    }
    const owner = globalName(run.member, ctx.scopes) ?? aliasedGlobalName(run.member, ctx.scopes);
    if (owner === undefined || !MEMBER_WRITERS.has(stripGlobal(owner))) continue;
    if (run.args.length > 0 || run.cut) targets.push(run.args[0]);
  }
  // A writer taken from `Object` or `Reflect` by a pattern or a member's name `methodRuns` does not read (review round 2).
  const callee = unwrap(node.callee);
  if (targets.length === 0 && callee.type === "Identifier" && holdsWriter(callee, ctx)) {
    const first = argumentAt(node.arguments, 0);
    targets.push(first && first.type !== "SpreadElement" ? first : undefined);
  }
  return targets;
}

/** {@link mayHoldWriter} of a variable called, read once a variable: each call of it asks (FIX-329). */
function holdsWriter(callee: Identifier, ctx: InvocationContext): boolean {
  const binding = ctx.scopes.resolve(callee);
  return binding !== undefined && bindingAnswer(ctx, "writer", binding, true, () => mayHoldWriter(callee, ctx, new Set()));
}

/**
 * True where the variable `callee` may hold a writer of members taken from `Object` or `Reflect` (review round 2,
 * fail closed): a member of either by a writer's name or one the analyzer cannot read, a pattern that takes such
 * a key from either, or another such variable, within MAX_DEPTH variables in a row.
 */
function mayHoldWriter(callee: Identifier, ctx: InvocationContext, seen: Set<Binding>): boolean {
  const binding = ctx.scopes.resolve(callee);
  if (!binding || seen.has(binding)) return false;
  if (seen.size >= MAX_DEPTH) return true;
  seen.add(binding);
  const ownerOf = (expr: AnyNode): string | undefined => {
    const owner = globalName(expr, ctx.scopes) ?? aliasedGlobalName(expr, ctx.scopes);
    const name = owner === undefined ? undefined : stripGlobal(owner);
    return name === "Object" || name === "Reflect" ? name : undefined;
  };
  const isWriter = (owner: string, name: string | undefined): boolean => name === undefined || MEMBER_WRITERS.has(`${owner}.${name}`);
  const holds = (expr: AnyNode, depth: number): boolean => {
    const value = unwrap(expr);
    if (depth > MAX_DEPTH) return true;
    if (value.type === "MemberExpression") {
      const owner = ownerOf(value.object);
      if (owner !== undefined) return isWriter(owner, memberNameOf(value, ctx.values));
      // `Object.defineProperty.bind(Object)` and the like.
      const name = memberNameOf(value, ctx.values);
      return name === "bind" && holds(value.object, depth + 1);
    }
    if (value.type === "CallExpression") return holds(value.callee, depth + 1);
    if (value.type === "Identifier") return mayHoldWriter(value, ctx, seen);
    if (value.type === "ConditionalExpression") return holds(value.consequent, depth + 1) || holds(value.alternate, depth + 1);
    if (value.type === "LogicalExpression") return holds(value.left, depth + 1) || holds(value.right, depth + 1);
    if (value.type === "SequenceExpression") return holds(value.expressions[value.expressions.length - 1]!, depth + 1);
    return false;
  };
  return binding.definitions.some((d) => {
    if ((d.kind === "init" || d.kind === "assign") && d.value) return holds(d.value, 0);
    if (d.kind !== "pattern") return false;
    const [pattern, source] =
      d.node.type === "VariableDeclarator" ? [d.node.id, d.node.init] : d.node.type === "AssignmentExpression" ? [d.node.left, d.node.right] : [];
    const owner = source ? ownerOf(unwrap(source)) : undefined;
    if (!pattern || owner === undefined || pattern.type !== "ObjectPattern") return false;
    return pattern.properties.some((property) => {
      if (property.type === "RestElement") return true;
      const target = property.value.type === "AssignmentPattern" ? property.value.left : property.value;
      if (target !== d.target) return false;
      const key = property.computed
        ? ctx.values.stringOf(property.key)
        : property.key.type === "Identifier"
          ? property.key.name
          : String((property.key as { value?: unknown }).value);
      return isWriter(owner, key);
    });
  });
}

/**
 * The members of records a variable holds where every write of it is one (`var read = gr.getValue`), the methods a
 * run of it may be (FIX-107 reads them so); undefined for any other function. Whether such a method is the record's
 * own, or one the script or code the analyzer does not see put in its place, the caller asks (`opsOfThisCall`).
 */
export function recordMethodsHeld(fn: AnyNode, ctx: InvocationContext): MemberExpression[] | undefined {
  const value = unwrap(fn);
  if (value.type !== "Identifier") return undefined;
  const binding = ctx.scopes.resolve(value);
  if (!binding || !SCRIPT_VARIABLES.has(binding.kind) || binding.definitions.length === 0) return undefined;
  const members: MemberExpression[] = [];
  for (const d of binding.definitions) {
    const written = (d.kind === "init" || d.kind === "assign") && d.value ? unwrap(d.value) : undefined;
    if (written?.type !== "MemberExpression" || !ctx.values.valueOf(written.object).every((v) => v.kind === "GR" || v.kind === "GQ")) return undefined;
    members.push(written);
  }
  return members;
}

/** Answers about a variable read once for each analysis (`kind` names the question); one being read answers `open` (a cycle). */
const bindingAnswers = new WeakMap<Values, Map<string, Map<Binding, boolean>>>();
function bindingAnswer(ctx: InvocationContext, kind: string, binding: Binding, open: boolean, read: () => boolean): boolean {
  let byKind = bindingAnswers.get(ctx.values);
  if (!byKind) bindingAnswers.set(ctx.values, (byKind = new Map()));
  let answers = byKind.get(kind);
  if (!answers) byKind.set(kind, (answers = new Map()));
  const known = answers.get(binding);
  if (known !== undefined) return known;
  answers.set(binding, open);
  const answer = read();
  answers.set(binding, answer);
  return answer;
}

/** The names a value's conversion by the platform runs (a string, a number, JSON): stored under one, a function runs where the value is converted. */
export const CONVERSION_NAMES: ReadonlySet<string> = new Set(["toString", "toLocaleString", "valueOf", "toJSON"]);

/** The members the script may run on a value by their names (review round 2): see {@link scriptCalls}. */
export interface ScriptCalls {
  readonly names: ReadonlySet<string>;
  /** A member may run by a name the analyzer cannot read. */
  readonly any: boolean;
}

const callsOf = new WeakMap<ScopeAnalysis, ScriptCalls>();

/**
 * The names of the members the script runs on a value with it as their `this`, however it spells the run (review
 * round 2): called or tagged (`o.m()`, `o?.m()`, `o['m']()`), through the function's own `call`, `apply` or `bind`
 * or `Reflect.apply` (`o.m.call(o)`, also of a variable that holds such a member); `any` where it may run one by a
 * name the analyzer cannot read: a computed member called, a variable of the kind called through `call` that
 * holds what it cannot read, a bare call inside `with`, a direct `eval`. Read once for each script.
 */
export function scriptCalls(ctx: InvocationContext): ScriptCalls {
  const known = callsOf.get(ctx.scopes);
  if (known) return known;
  const names = new Set<string>();
  const calls = { names, any: scriptWrites(ctx).withs || scriptWrites(ctx).evals };
  const seen = new Set<Binding>();
  /** The member a run's function is (`o.m`, a variable that holds one): its name, or any where it cannot be read. */
  const member = (expr: AnyNode | undefined, depth: number): void => {
    if (!expr || calls.any) return;
    const value = unwrap(expr);
    if (depth > MAX_DEPTH) {
      calls.any = true;
      return;
    }
    if (value.type === "MemberExpression") {
      const name = memberNameOf(value, ctx.values);
      if (name === undefined) calls.any = true;
      else names.add(name);
      return;
    }
    if (value.type === "ConditionalExpression") {
      member(value.consequent, depth + 1);
      member(value.alternate, depth + 1);
      return;
    }
    if (value.type === "LogicalExpression") {
      member(value.left, depth + 1);
      member(value.right, depth + 1);
      return;
    }
    if (value.type !== "Identifier") return;
    const binding = ctx.scopes.resolve(value);
    if (!binding || seen.has(binding)) return;
    seen.add(binding);
    for (const d of binding.definitions) {
      if ((d.kind === "init" || d.kind === "assign") && d.value) member(d.value, depth + 1);
      else if (d.kind !== "function" && d.kind !== "class") calls.any = true;
    }
  };
  const root = ctx.scopes.program.node;
  const nodes = root ? treeNodes(root).nodes : [];
  for (let at = 0; at < nodes.length && !calls.any; at++) {
    const node = nodes[at]!;
    if (node.type === "CallExpression" || node.type === "TaggedTemplateExpression") {
      const callee = unwrap(node.type === "CallExpression" ? node.callee : node.tag);
      if (callee.type === "MemberExpression") {
        const name = memberNameOf(callee, ctx.values);
        if (name === undefined) calls.any = true;
        else {
          names.add(name);
          if (name === "call" || name === "apply" || name === "bind") member(callee.object, 0);
        }
      }
      if (node.type === "CallExpression" && mayBeReflectApply(callee, ctx)) member(argumentAt(node.arguments, 0), 0);
    }
  }
  callsOf.set(ctx.scopes, calls);
  return calls;
}

/** True where the script may run a member of `name` on a value it is stored on: a conversion's, one it runs, or one the analyzer cannot read (review round 2). */
function runnable(name: string | undefined, ctx: InvocationContext): boolean {
  if (name === undefined || CONVERSION_NAMES.has(name)) return true;
  const calls = scriptCalls(ctx);
  return calls.any || calls.names.has(name);
}

/**
 * True where `expr` may be code the analyzer does not see (review round 2): no literal, template, operator's
 * result, list, object or function or class the script writes, no value the value model types (a string, a
 * record, a field, a platform object, a list), no platform global the script gives no other value, and no
 * variable every write of which is one of these or a number (`n++`) or a `for…in` key.
 */
export function mayBeUnseenCode(expr: AnyNode, ctx: InvocationContext & { readonly program: AnyNode }, raw = false, depth = 0): boolean {
  const value = unwrap(expr);
  if (depth > MAX_DEPTH) return true;
  const next = (child: AnyNode): boolean => mayBeUnseenCode(child, ctx, raw, depth + 1);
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
      return next(value.consequent) || next(value.alternate);
    case "LogicalExpression":
      return next(value.left) || next(value.right);
    case "SequenceExpression":
      return next(value.expressions[value.expressions.length - 1]!);
    case "AssignmentExpression":
      return value.operator === "=" ? next(value.right) : LOGICAL.has(value.operator) ? next(value.left) || next(value.right) : false;
    case "Identifier": {
      const binding = ctx.scopes.resolve(value);
      if (!binding) return value.name !== "undefined" && (serverGlobal(value.name) === undefined || mayRebind(value.name, ctx));
      if (binding.kind === "implicit" || (raw && binding.scope === ctx.scopes.program)) return true;
      if (!ctx.values.valueOf(value).some(isUntyped)) return false;
      return bindingAnswer(ctx, `code${raw ? ":raw" : ""}`, binding, true, () =>
        binding.definitions.some((d) => {
          if (d.kind === "function" || d.kind === "class" || d.kind === "compound" || d.kind === "update") return false;
          if ((d.kind === "init" || d.kind === "assign") && d.value) return mayBeUnseenCode(d.value, ctx, raw, 0);
          if (d.kind === "iterate") return d.node.type !== "ForInStatement";
          return true;
        }),
      );
    }
    case "MemberExpression": {
      // A parameter of the run is a string, where the script cannot change them (FIX-110).
      const name = globalName(value, ctx.scopes);
      if (name !== undefined && name.startsWith("A4S.params.") && paramsTrust(ctx).params) return false;
      return ctx.values.valueOf(value).some(isUntyped);
    }
    default:
      return ctx.values.valueOf(value).some(isUntyped);
  }
}

/**
 * Whether a value a function is put on may itself be a record (review round 2), not only hold one: a value the
 * analyzer types as no record, a primitive, a list, an object, a function or a class written in place, the global
 * object outside a function, a platform global the script gives no other value, and a variable of the script's every
 * write of which is one of these, is none. What a list or an object holds counts where the script put it in.
 */
export function mayBeRecordItself(node: AnyNode, ancestors: readonly AnyNode[], ctx: InvocationContext, raw = false, depth = 0): boolean {
  const value = unwrap(node);
  if (depth > MAX_DEPTH) return true;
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
    case "ThisExpression":
      return ancestors.some((a) => isFunction(a) && a.type !== "ArrowFunctionExpression");
  }
  const values = ctx.values.valueOf(value);
  if (values.some((v) => v.kind === "GR" || v.kind === "GQ")) return true;
  if (!values.some(isUntyped)) return false;
  if (value.type !== "Identifier") return true;
  const binding = ctx.scopes.resolve(value);
  if (!binding) return value.name === "arguments" || serverGlobal(value.name) === undefined || mayRebind(value.name, ctx);
  if (!SCRIPT_VARIABLES.has(binding.kind) || (raw && binding.scope === ctx.scopes.program) || scriptWrites(ctx).evals) return true;
  return bindingAnswer(ctx, `record${raw ? ":raw" : ""}`, binding, true, () =>
    binding.definitions.some((d) =>
      (d.kind === "init" || d.kind === "assign") && d.value
        ? d.value !== value && mayBeRecordItself(d.value, [], ctx, raw, 0)
        : d.kind !== "compound" && d.kind !== "update",
    ),
  );
}

/**
 * The values a function that may be code the analyzer does not see is put on, under a name the script may run on
 * them (review round 2): the object of a member written so (`gr.m = f`, `gr[k] = f`, a pattern's or a `for…of`
 * loop's member, any value under `__proto__`), and an object literal that holds one (`{ r: gr, toString: f }`, a
 * spread of what may hold one). Such a function runs with the value as its `this`: it is given to code the
 * analyzer does not see as a receiver is. A name the script may run is a conversion's (`toString`, `toJSON`),
 * one it calls on any value, or one the analyzer cannot read ({@link scriptCalls}).
 */
export function storedFunctionTargets(node: AnyNode, ctx: InvocationContext & { readonly program: AnyNode }, raw = false): AnyNode[] {
  const stored = (target: AnyNode, value: AnyNode | undefined): AnyNode[] => {
    const member = unwrap(target);
    if (member.type !== "MemberExpression") return [];
    const name = memberNameOf(member, ctx.values);
    if (name === "__proto__") return [member.object];
    return runnable(name, ctx) && (!value || mayBeUnseenCode(value, ctx, raw)) ? [member.object] : [];
  };
  switch (node.type) {
    case "AssignmentExpression":
      if (node.left.type === "MemberExpression") return node.operator === "=" || LOGICAL.has(node.operator) ? stored(node.left, node.right) : [];
      return patternMembers(node.left).flatMap((target) => stored(target, undefined));
    case "ForOfStatement":
      return patternMembers(node.left).flatMap((target) => stored(target, undefined));
    case "ObjectExpression": {
      const holds = node.properties.some((property) => {
        if (property.type === "SpreadElement") return mayBeUnseenCode(property.argument, ctx, raw) || ctx.values.valueOf(property.argument).some(isUntyped);
        if (property.kind !== "init" || property.method) return false;
        const key = property.computed
          ? ctx.values.stringOf(property.key)
          : property.key.type === "Identifier"
            ? property.key.name
            : String((property.key as { value?: unknown }).value);
        if (key === "__proto__" && !property.computed) return true;
        return runnable(key, ctx) && mayBeUnseenCode(property.value, ctx, raw);
      });
      return holds ? [node] : [];
    }
    default:
      return [];
  }
}

/** The members a function may be stored under on a record (FIX-285): by name, or any where one is written by a name the analyzer cannot read. */
export interface RecordStores {
  readonly names: ReadonlySet<string>;
  readonly any: boolean;
}

const storesOf = new WeakMap<ScopeAnalysis, RecordStores>();

/**
 * The members of a value that may be a record the script writes a value that may be a function to (FIX-285:
 * `gr.check = f`, `gr[k] = f`, a pattern's target, and `gr.__proto__ = p`, which gives it every member of
 * `p`): a call of such a member on a record runs that function on it. A value the analyzer types as a string,
 * a list or object literal, a record or a field is no function. Read once for each script.
 */
export function recordStores(ctx: InvocationContext): RecordStores {
  const known = storesOf.get(ctx.scopes);
  if (known) return known;
  const names = new Set<string>();
  const stores = { names, any: false };
  const mayBeRecord = (node: AnyNode): boolean => ctx.values.valueOf(node).some((v) => v.kind === "GR" || v.kind === "GQ");
  const mayBeFunction = (node: AnyNode | undefined): boolean => {
    if (!node) return true;
    const value = unwrap(node);
    if (isFunction(value) || value.type === "ClassExpression") return true;
    return ctx.values.valueOf(value).some(isUntyped);
  };
  const store = (target: AnyNode, value: AnyNode | undefined): void => {
    const member = unwrap(target);
    if (member.type !== "MemberExpression" || !mayBeRecord(member.object)) return;
    const name = memberNameOf(member, ctx.values);
    if (name === "__proto__") stores.any = true;
    else if (!mayBeFunction(value)) return;
    else if (name === undefined) stores.any = true;
    else names.add(name);
  };
  const root = ctx.scopes.program.node;
  for (const node of root ? treeNodes(root).nodes : []) {
    if (node.type === "AssignmentExpression") {
      if (node.left.type === "MemberExpression") store(node.left, node.operator === "=" || LOGICAL.has(node.operator) ? node.right : undefined);
      else for (const target of patternMembers(node.left)) store(target, undefined);
    } else if (node.type === "ForInStatement" || node.type === "ForOfStatement") {
      for (const target of patternMembers(node.left)) store(target, undefined);
    }
  }
  storesOf.set(ctx.scopes, stores);
  return stores;
}

const LOGICAL: ReadonlySet<string> = new Set(["||=", "&&=", "??="]);

/** The members a pattern writes (`[gr.m] = …`, `({ a: gr.m } = …)`), and a member a loop's head is. */
function patternMembers(pattern: AnyNode): AnyNode[] {
  const out: AnyNode[] = [];
  const stack: AnyNode[] = [pattern];
  while (stack.length > 0) {
    const node = unwrap(stack.pop()!);
    if (node.type === "MemberExpression") out.push(node);
    else if (node.type === "ArrayPattern") for (const element of node.elements) element && stack.push(element);
    else if (node.type === "ObjectPattern")
      for (const property of node.properties) stack.push(property.type === "RestElement" ? property.argument : property.value);
    else if (node.type === "AssignmentPattern") stack.push(node.left);
    else if (node.type === "RestElement") stack.push(node.argument);
  }
  return out;
}

/** The classes `new` makes a record of (values.ts). */
const RECORD_MAKERS: ReadonlySet<string> = new Set(["GlideRecord", "GlideRecordSecure", "GlideAggregate", "GlideQuery"]);

const bindsClass = new WeakMap<ScopeAnalysis, boolean>();

/**
 * True where the script binds the name of a class `new` makes a record of (`GlideRecord = …`, a variable or a
 * function of that name): the analyzer then types none of the records `new` makes, so a value it cannot type
 * may be one the script made before (FIX-285). Read once for each script.
 */
export function bindsRecordClass(scopes: ScopeAnalysis): boolean {
  let binds = bindsClass.get(scopes);
  if (binds === undefined) bindsClass.set(scopes, (binds = scopes.bindings.some((binding) => RECORD_MAKERS.has(binding.name))));
  return binds;
}

/** True for `Reflect` itself, or a variable every write of which is it (`var R = Reflect`). */
function isReflectObject(expr: AnyNode, ctx: InvocationContext): boolean {
  const owner = globalName(expr, ctx.scopes) ?? aliasedGlobalName(expr, ctx.scopes);
  return owner === "Reflect" || owner === "global.Reflect";
}

/** The answers of {@link isReflectApply} and {@link mayBeReflectApply} for variables, read once for each. */
const reflectApplies = { every: new WeakMap<Binding, boolean>(), some: new WeakMap<Binding, boolean>() };

/**
 * True for `Reflect.apply`, also through an alias of either (FIX-285): `Reflect['apply']`, and a variable
 * every write of which is one of these or another such variable (also in a choice), or that a pattern
 * takes from Reflect under `apply` (`var { apply: run } = Reflect`), within MAX_DEPTH variables in a row. A
 * call of it is read as Reflect's `apply` alone; {@link mayBeReflectApply} is the reading that fails closed.
 */
export function isReflectApply(callee: AnyNode, ctx: InvocationContext): boolean {
  return reflectApplyOf(callee, ctx, "every");
}

/**
 * True where `callee` may be `Reflect.apply` (FIX-285): as {@link isReflectApply}, and a member of Reflect by
 * a name the analyzer cannot read, a variable some write of which may be such a one, a pattern's key it
 * cannot read, and past MAX_DEPTH variables in a row (fail closed). A call of it is read as Reflect's
 * `apply` besides what else it may be.
 */
export function mayBeReflectApply(callee: AnyNode, ctx: InvocationContext): boolean {
  return reflectApplyOf(callee, ctx, "some");
}

function reflectApplyOf(callee: AnyNode, ctx: InvocationContext, mode: "every" | "some"): boolean {
  if (callee.type === "MemberExpression") {
    if (!isReflectObject(callee.object, ctx)) return false;
    const name = memberNameOf(callee, ctx.values);
    return name === "apply" || (mode === "some" && name === undefined);
  }
  const binding = callee.type === "Identifier" ? ctx.scopes.resolve(callee) : undefined;
  if (!binding) return false;
  const known = reflectApplies[mode];
  let answer = known.get(binding);
  if (answer === undefined) known.set(binding, (answer = holdsReflectApply(binding, ctx, new Set(), mode)));
  return answer;
}

/**
 * Whether the writes of `binding` give it `Reflect.apply`: every one (`every`) or some (`some`); `seen` the
 * variables read so far, each once.
 */
function holdsReflectApply(binding: Binding, ctx: InvocationContext, seen: Set<Binding>, mode: "every" | "some"): boolean {
  if (seen.has(binding)) return false;
  if (seen.size >= MAX_DEPTH) return mode === "some";
  seen.add(binding);
  const some = mode === "some";
  const join = (a: boolean, b: boolean): boolean => (some ? a || b : a && b);
  const holds = (expr: AnyNode): boolean => {
    const value = unwrap(expr);
    switch (value.type) {
      case "MemberExpression": {
        if (!isReflectObject(value.object, ctx)) return false;
        const name = memberNameOf(value, ctx.values);
        return name === "apply" || (some && name === undefined);
      }
      case "Identifier": {
        const next = ctx.scopes.resolve(value);
        return next !== undefined && holdsReflectApply(next, ctx, seen, mode);
      }
      case "ConditionalExpression":
        return join(holds(value.consequent), holds(value.alternate));
      case "LogicalExpression":
        return join(holds(value.left), holds(value.right));
      case "SequenceExpression":
        return holds(value.expressions[value.expressions.length - 1]!);
      case "AssignmentExpression":
        return value.operator === "=" && holds(value.right);
      default:
        return false;
    }
  };
  const taken = (d: Definition): boolean => {
    if ((d.kind === "init" || d.kind === "assign") && d.value) return holds(d.value);
    if (d.kind !== "pattern") return false;
    const [pattern, source] =
      d.node.type === "VariableDeclarator" ? [d.node.id, d.node.init] : d.node.type === "AssignmentExpression" ? [d.node.left, d.node.right] : [];
    if (!pattern || !source || pattern.type !== "ObjectPattern" || !isReflectObject(unwrap(source), ctx)) return false;
    return pattern.properties.some((property) => {
      if (property.type === "RestElement") return false;
      const target = property.value.type === "AssignmentPattern" ? property.value.left : property.value;
      if (target !== d.target) return false;
      const key = property.computed
        ? ctx.values.stringOf(property.key)
        : property.key.type === "Identifier"
          ? property.key.name
          : String((property.key as { value?: unknown }).value);
      return key === "apply" || (some && key === undefined);
    });
  };
  return binding.definitions.length > 0 && (some ? binding.definitions.some(taken) : binding.definitions.every(taken));
}

/** A callback run with a `this` it is given (FIX-285). */
export interface CallbackRun {
  /** The method that runs it (`forEach`, `from`). */
  readonly method: string;
  /** The callback; undefined where the analyzer does not see it, so that it may be any function. */
  readonly fn: AnyNode | undefined;
  /** Its `this`; undefined where the analyzer does not see it, so that it may be any value. */
  readonly on: AnyNode | undefined;
}

/**
 * The callbacks a call runs with a `this` it is given (FIX-285): an array method's or `Array.from`'s,
 * called by its name (a spread of an array literal read as its elements), through its own `call` or
 * `apply`, by `Reflect.apply`, or bound and called, as `methodRuns` reads them, and bound by `bind`,
 * whose bound function code the analyzer does not see may call. A callback or `this` given where the
 * analyzer does not see it (a spread, a list that is no literal, a later call of a bound function) is
 * undefined; where no `this` is given, the callback runs on none.
 */
export function thisArgRuns(node: CallExpression, ctx: InvocationContext): CallbackRun[] {
  const runs: CallbackRun[] = [];
  const seen = (argument: AnyNode | undefined): AnyNode | undefined => (argument?.type === "SpreadElement" ? undefined : argument);
  for (const run of methodRuns(node, ctx)) {
    const method = memberNameOf(run.member, ctx.values);
    const at = thisArgCallback(run.member, method, ctx);
    if (at < 0) continue;
    if (!run.detached) {
      const on = argumentAt(node.arguments, at + 1);
      if (on) runs.push({ method: method!, fn: seen(argumentAt(node.arguments, at)), on: seen(on) });
      continue;
    }
    if (at + 1 < run.args.length || run.cut) runs.push({ method: method!, fn: run.args[at], on: run.args[at + 1] });
  }
  const callee = unwrap(node.callee);
  if (callee.type === "MemberExpression" && memberNameOf(callee, ctx.values) === "bind") {
    const target = unwrap(callee.object);
    const method = target.type === "MemberExpression" ? memberNameOf(target, ctx.values) : undefined;
    const at = target.type === "MemberExpression" ? thisArgCallback(target, method, ctx) : -1;
    if (at >= 0) {
      const bound = argumentsFrom(node.arguments, 1);
      runs.push({ method: method!, fn: bound[at], on: bound[at + 1] });
    }
  }
  return runs;
}

/**
 * The methods a list or an object has from the ECMAScript built-ins that run no function they are given
 * (FIX-285): run on the script's own list or object, they run no code it does not see.
 */
export const OWN_BUILT_INS: ReadonlySet<string> = new Set([
  "push",
  "pop",
  "shift",
  "unshift",
  "splice",
  "slice",
  "concat",
  "join",
  "reverse",
  "indexOf",
  "lastIndexOf",
  "includes",
  "fill",
  "copyWithin",
  "keys",
  "values",
  "entries",
  "at",
  "flat",
  "toString",
  "toLocaleString",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "valueOf",
]);

/** The ones of them that put their arguments into the list, from the argument at the index on. */
const FILLERS: ReadonlyMap<string, number> = new Map([
  ["push", 0],
  ["unshift", 0],
  ["splice", 2],
  ["fill", 0],
]);

/** The records a value written into a list or an object may hold, past which it may hold any (FIX-285). */
const MAX_HELD = 64;

/**
 * True when `target` is a built-in method of the script's own list or object that runs no function it is
 * given ({@link OWN_BUILT_INS}), so that what it runs on, or holds, reaches no code the analyzer does not see
 * (FIX-285: `rows.push.apply(rows, more)`): read off a list or object written in place, or off a variable of
 * the script's (no global, no member of the global object with `raw`) the values give lists or objects only;
 * and nothing may have put another function in the method's place: no `with`, no direct `eval`, no member of
 * the method's name, `prototype` or `__proto__` written nor an object key of these, no member written by a
 * name the analyzer cannot read, no writer of members. Run on another value than the variable's own (`on`), the
 * method is one of the language's only where no other code had the variable's list or object (FIX-315).
 */
export function isOwnBuiltIn(target: AnyNode, ancestors: readonly AnyNode[], ctx: InvocationContext, raw = false, on?: AnyNode): boolean {
  if (target.type !== "MemberExpression") return false;
  const name = memberNameOf(target, ctx.values);
  if (name === undefined || !OWN_BUILT_INS.has(name)) return false;
  const object = unwrap(target.object);
  if (object.type === "Identifier") {
    const binding = ctx.scopes.resolve(object);
    if (!binding || !SCRIPT_VARIABLES.has(binding.kind) || (raw && binding.scope === ctx.scopes.program)) return false;
    if (!ctx.values.valueOf(object).every((v) => v.kind === "Plain")) return false;
    const receiver = on && unwrap(on);
    if (!(receiver?.type === "Identifier" && ctx.scopes.resolve(receiver) === binding) && isHandedOn(binding, ctx)) return false;
  } else if (!isPlainLiteral(object, ctx)) return false;
  if (ancestors.some((a) => a.type === "WithStatement")) return false;
  const writes = scriptWrites(ctx);
  return !writes.withs && !writes.evals && !writes.anyUnnamed && !writes.writers && ![name, "prototype", "__proto__"].some((word) => writes.members.has(word));
}

/**
 * True for a method of the name read off a list or an object of the script, written in place or in a variable no
 * other code had (`on`, the variable it is run on, is judged by its own uses), or off a prototype of the language's
 * (`Array.prototype.push`), where the script writes no member of that name (FIX-315).
 */
function isLanguageMethod(method: MemberExpression, name: string, ctx: InvocationContext, on: Binding, raw: boolean): boolean {
  const { members, anyUnnamed } = scriptWrites(ctx);
  if (members.has(name) || members.has("__proto__")) return false;
  const object = unwrap(method.object);
  if (isPlainLiteral(object, ctx)) return true;
  if (object.type === "Identifier") {
    const binding = ctx.scopes.resolve(object);
    if (raw && binding?.scope === ctx.scopes.program) return false;
    return (
      binding !== undefined && ctx.values.valueOf(object).every((v) => v.kind === "Plain") && (binding === on || (!anyUnnamed && !isHandedOn(binding, ctx)))
    );
  }
  if (object.type !== "MemberExpression" || memberNameOf(object, ctx.values) !== "prototype") return false;
  const owner = globalName(unwrap(object.object), ctx.scopes);
  return owner !== undefined && serverGlobal(stripGlobal(owner))?.id === "ecmascript";
}

/** True for a list or an object written in place whose members the analyzer all reads. */
const isPlainLiteral = (node: AnyNode, ctx: InvocationContext): boolean =>
  node.type === "ArrayExpression" ||
  (node.type === "ObjectExpression" &&
    node.properties.every((p) => p.type === "Property" && p.kind === "init" && (!p.computed || ctx.values.stringOf(p.key) !== undefined)));

/** Whether other code may have had each variable's value, read once for each. */
const handedOn = new WeakMap<Binding, boolean>();

/**
 * True where code the analyzer does not see may have had the list or the object of a variable, and so may have put a
 * method on it: at any use but its writing in place, a member of it, a test, an operand, a text, a loop's object, and the receiver or the
 * argument of a function of the language (FIX-315).
 */
function isHandedOn(binding: Binding, ctx: InvocationContext): boolean {
  const known = handedOn.get(binding);
  if (known !== undefined) return known;
  const root = ctx.scopes.program.node;
  const parents = root ? parentMap(root) : undefined;
  const { members } = scriptWrites(ctx);
  /** Whether a method of that name run on the value, called by `call` with `args`, keeps the value from other code. */
  const method = (name: string | undefined, call: AnyNode, args: readonly AnyNode[]): boolean => {
    if (name === undefined || members.has(name)) return false;
    if (GIVES_ITSELF.has(name)) return kept(call);
    const own = LIST_ARGUMENT.get(name);
    return own === undefined ? OWN_BUILT_INS.has(name) : args[0] !== undefined && getsNoList(args[0], own, ctx);
  };
  const kept = (use: AnyNode): boolean => {
    const parent = parents?.get(use);
    switch (parent?.type) {
      case "ParenthesizedExpression":
      case "ChainExpression":
        return kept(parent);
      case "MemberExpression": {
        // A key: made a string.
        if (parent.object !== use) return true;
        const name = memberNameOf(parent, ctx.values);
        // What leads to the prototype is no plain read.
        if (name === "constructor" || name === "__proto__") return false;
        let member: AnyNode = parent;
        let around = parents?.get(member);
        while (around?.type === "ParenthesizedExpression" || around?.type === "ChainExpression") around = parents?.get((member = around));
        if (around?.type === "TaggedTemplateExpression" && around.tag === member) return false;
        return around?.type === "CallExpression" && around.callee === member ? method(name, around, around.arguments) : true;
      }
      case "BinaryExpression":
      case "UnaryExpression":
      case "TemplateLiteral":
      case "ExpressionStatement":
      case "IfStatement":
      case "WhileStatement":
      case "DoWhileStatement":
      // As the variable of a loop it is written otherwise than in place.
      case "ForInStatement":
      case "ForOfStatement":
        return true;
      case "VariableDeclarator":
        return parent.id === use;
      case "AssignmentExpression":
        return parent.left === use;
      case "CallExpression": {
        const callee = unwrap(parent.callee);
        const run = callee.type === "MemberExpression" && RUNNERS.has(memberNameOf(callee, ctx.values) ?? "") ? unwrap(callee.object) : callee;
        const name = run.type === "MemberExpression" ? memberNameOf(run, ctx.values) : undefined;
        // `rows.push.apply(rows, more)`
        if (run !== callee && name !== undefined && OWN_BUILT_INS.has(name)) {
          const object = unwrap((run as MemberExpression).object);
          if (object.type === "Identifier" && ctx.scopes.resolve(object) === binding)
            return parent.arguments.indexOf(use as never) === 0 && method(name, parent, parent.arguments.slice(1));
        }
        const global = globalName(run, ctx.scopes);
        const plain = global === undefined ? undefined : stripGlobal(global);
        // Only the receiver of a prototype's method is not put anywhere, and a function given to `JSON.stringify` gets the object.
        const alone = run === callee ? !(plain === "JSON.stringify" && runsOnJson(parent.arguments)) : parent.arguments.indexOf(use as never) === 0;
        return alone && plain !== undefined && serverGlobal(plain.split(".")[0]!)?.id === "ecmascript" && KEEPS_NOTHING.test(plain);
      }
      default:
        return false;
    }
  };
  const made = ({ value }: Definition): boolean => {
    const from = value && unwrap(value);
    return from !== undefined && (from.type === "NewExpression" || isPlainLiteral(from, ctx));
  };
  // An operator, a text and `JSON.stringify` run a method of these names on the value.
  const handed = CONVERTS.some((name) => members.has(name)) || !binding.definitions.every(made) || !binding.references.every(kept);
  handedOn.set(binding, handed);
  return handed;
}
/** True where `JSON.parse` or `JSON.stringify` is given a second argument that may be a function. */
export const runsOnJson = (args: readonly AnyNode[]): boolean =>
  args.some((arg) => arg.type === "SpreadElement") ||
  (args[1] !== undefined && unwrap(args[1]).type !== "Literal" && unwrap(args[1]).type !== "ArrayExpression");
export const CONVERTS: readonly string[] = ["toString", "valueOf", "toJSON"];
/** The methods whose result is the list or the object itself. */
const GIVES_ITSELF: ReadonlySet<string> = new Set(["reverse", "sort", "fill", "copyWithin", "valueOf"]);
/** The list methods that give the list to the function they run, and the place of that argument. */
const LIST_ARGUMENT: ReadonlyMap<string, number> = new Map([
  ...["forEach", "map", "filter", "some", "every", "find", "findIndex"].map((name) => [name, 2] as const),
  ["reduce", 3],
  ["reduceRight", 3],
]);
/** The functions of the language that make a text, a number or a truth value of an element (`rows.filter(Boolean)`). */
export const CONVERTERS: ReadonlySet<string> = new Set(["Boolean", "String", "Number", "parseInt", "parseFloat"]);
/** Where each `arguments` of the script stands, in order. */
const argumentsAt = new WeakMap<ScopeAnalysis, readonly number[]>();
function usesArguments(start: number, end: number, scopes: ScopeAnalysis): boolean {
  let at = argumentsAt.get(scopes);
  if (!at) {
    at = scopes.unresolved.filter((id) => id.name === "arguments").map((id) => id.start);
    argumentsAt.set(scopes, (at = [...at].sort((a, b) => a - b)));
  }
  let [low, high] = [0, at.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (at[middle]! < start) low = middle + 1;
    else high = middle;
  }
  return low < at.length && at[low]! < end;
}
/** True for a function a list method runs that does not take its argument at `index`: the script's own, written there or declared once, or a converter. */
function getsNoList(callback: AnyNode, index: number, ctx: InvocationContext): boolean {
  let fn: AnyNode = unwrap(callback);
  if (fn.type === "Identifier") {
    const binding = ctx.scopes.resolve(fn);
    if (!binding) return CONVERTERS.has(fn.name) && !mayRebind(fn.name, ctx);
    const [only, more] = binding.definitions;
    // The node of a parameter's definition is the function around it.
    const made = more ? undefined : only?.kind === "function" ? only.node : only?.kind === "init" || only?.kind === "assign" ? only.value : undefined;
    if (!made) return false;
    fn = unwrap(made);
  }
  if (!isFunction(fn)) return false;
  const { start, end, params } = fn;
  return params.length <= index && params.every((param) => param.type !== "RestElement") && !usesArguments(start, end, ctx.scopes);
}
const RUNNERS: ReadonlySet<string> = new Set(["call", "apply"]);
/** The functions of the language that neither keep nor give back a list or an object they are given, nor run a function on it. */
const KEEPS_NOTHING =
  /^(?:JSON\.stringify|Object\.keys|String|Boolean|Number|Array\.isArray|(?:Array|Object)\.prototype\.(?:push|join|indexOf|toString|hasOwnProperty))$/;

/** The kinds of the variables the script declares and the walk follows every write of. */
const SCRIPT_VARIABLES: ReadonlySet<string> = new Set(["var", "let", "const"]);

/** What a function run with a value as its receiver reaches inside it (FIX-285): the records the script puts there, and whether any other value may be there. */
export interface Held {
  readonly records: readonly AnyNode[];
  readonly any: boolean;
}

interface Holding {
  records: AnyNode[];
  any: boolean;
  /** A list or an object may be inside, which a member read hands out to be filled. */
  containers: boolean;
  /** A member is read, used as a value of its own. */
  reads: boolean;
}

const ANY_HELD: Held = { records: [], any: true };

/** The contents of each variable of lists and objects, read once for each analysis; and the ones being read, to stop at a cycle. */
const heldBy = new WeakMap<Values, { known: Map<Binding, Held>; open: Set<Binding> }>();

/**
 * What code the analyzer does not see reaches through `node`, given to it as its receiver or as the value a
 * function is put on (FIX-285; review round 2: one reading, which fails closed): the records the script
 * makes that may be there (`records`, the value itself among them where it may be one), and whether any
 * other value may be (`any`). Only what the analyzer can show holds no record is none: a primitive (a
 * literal, a template, an operator's result), `undefined`, a string, a field or another platform object
 * made of no record, and a platform global the script gives no other value. A list or an object written in
 * place, through `?:`, `||` and `,`, holds what its elements and values hold ({@link heldLeaf}); a variable of
 * the script's lists or objects, what is put into it ({@link variableHeld}); the global object (`this`
 * outside a function, `ancestors` being the node's; `global`), what the script and other code put there
 * ({@link globalHeld}). Anything else may hold any value: a function or a class (what it closes over), what a
 * call or `new` makes of a class the catalogue does not know or of an ECMAScript one (a `Map`, a `Proxy`), or
 * of anything that holds a record, a member read, `arguments`, `this` in a function, a parameter, a name
 * inside `with` or of the global object, a variable a direct `eval` may write, and, where the script binds a
 * record class's name, a name it declares.
 */
export function receiverHeld(node: AnyNode, ancestors: readonly AnyNode[], ctx: InvocationContext & { readonly program: AnyNode }, raw = false): Held {
  const state: Holding = { records: [], any: false, containers: false, reads: false };
  const roots: AnyNode[] = [node];
  for (let root = roots.pop(); root; root = roots.pop()) {
    const value = unwrap(root);
    switch (value.type) {
      case "ConditionalExpression":
        roots.push(value.consequent, value.alternate);
        continue;
      case "LogicalExpression":
        roots.push(value.left, value.right);
        continue;
      case "SequenceExpression":
        roots.push(value.expressions[value.expressions.length - 1]!);
        continue;
      case "AssignmentExpression":
        if (value.operator === "=") roots.push(value.right);
        else if (LOGICAL.has(value.operator)) roots.push(value.left, value.right);
        continue;
      case "ThisExpression":
        if (ancestors.some((a) => isFunction(a) && a.type !== "ArrowFunctionExpression")) state.any = true;
        else merge(state, globalHeld(ctx, raw));
        continue;
      case "SpreadElement":
        state.any = true;
        continue;
      case "Identifier": {
        // Inside `with` a name may be a member of its object.
        if (ancestors.some((a) => a.type === "WithStatement")) {
          state.any = true;
          continue;
        }
        const binding = ctx.scopes.resolve(value);
        if (!binding) {
          if (value.name === "undefined") continue;
          if (GLOBAL_OBJECT_NAMES.has(value.name)) merge(state, globalHeld(ctx, raw));
          // `arguments` holds what its function is given; a platform global, what the script puts on it.
          else if (value.name === "arguments" || serverGlobal(value.name) === undefined || mayRebind(value.name, ctx) || scriptWrites(ctx).on.has(value.name))
            state.any = true;
          continue;
        }
        // A member of the global object, which code the analyzer does not see may write; a variable a direct `eval` may write.
        if (binding.kind === "implicit" || (raw && binding.scope === ctx.scopes.program) || scriptWrites(ctx).evals || bindsRecordClass(ctx.scopes))
          state.any = true;
        break;
      }
    }
    heldLeaf(value, ctx, raw, state, 0, true);
  }
  return state.records.length > MAX_HELD ? ANY_HELD : { records: state.records, any: state.any };
}

const globalHolds = new WeakMap<Values, Held>();

/**
 * What the global object holds (FIX-285): the records the script puts there, in a name it does not declare
 * (with `raw`, one of its top level too) or as a member of `this` outside a function, `global` or
 * `globalThis`; and any value, which code the analyzer does not see, or the script through an alias of
 * the global object, may put there (held where the script hands a record on). Read once for each analysis.
 */
function globalHeld(ctx: InvocationContext & { readonly program: AnyNode }, raw: boolean): Held {
  const known = globalHolds.get(ctx.values);
  if (known) return known;
  const state: Holding = { records: [], any: true, containers: false, reads: false };
  for (const binding of ctx.scopes.bindings) {
    if (binding.kind !== "implicit" && !(raw && binding.scope === ctx.scopes.program)) continue;
    for (const d of binding.definitions) if ((d.kind === "init" || d.kind === "assign") && d.value) heldLeaf(d.value, ctx, raw, state, 1);
  }
  const stack: Array<{ node: AnyNode; inFunction: boolean }> = [{ node: ctx.program, inFunction: false }];
  while (stack.length > 0) {
    const { node, inFunction } = stack.pop()!;
    if (node.type === "AssignmentExpression" && node.left.type === "MemberExpression") {
      const object = unwrap(node.left.object);
      const isGlobal =
        (object.type === "ThisExpression" && !inFunction) ||
        (object.type === "Identifier" && GLOBAL_OBJECT_NAMES.has(object.name) && !ctx.scopes.resolve(object));
      if (isGlobal) heldLeaf(node.right, ctx, raw, state, 1);
    }
    const nested = inFunction || (isFunction(node) && node.type !== "ArrowFunctionExpression");
    for (const child of childrenOf(node)) stack.push({ node: child.node, inFunction: nested });
  }
  const held: Held = state.records.length > MAX_HELD ? ANY_HELD : { records: state.records, any: true };
  globalHolds.set(ctx.values, held);
  return held;
}

function merge(state: Holding, held: Held): void {
  state.records.push(...held.records);
  if (held.any) state.any = true;
}

/**
 * What `node`, put into a list or an object, holds there (see {@link receiverHeld}); `top` where it is the list or
 * object itself (a variable's write, a descriptor or a source a writer of members copies from), whose elements and
 * values are what goes in, rather than a list or object put inside.
 */
function heldLeaf(node: AnyNode, ctx: InvocationContext & { readonly program: AnyNode }, raw: boolean, state: Holding, depth: number, top = false): void {
  if (depth > MAX_DEPTH || state.records.length > MAX_HELD) {
    state.any = true;
    return;
  }
  const value = unwrap(node);
  const next = (child: AnyNode): void => heldLeaf(child, ctx, raw, state, depth + 1);
  switch (value.type) {
    case "SpreadElement": {
      const list = unwrap(value.argument);
      if (list.type === "ArrayExpression") heldLeaf(list, ctx, raw, state, depth + 1, true);
      else state.any = true;
      return;
    }
    case "ArrayExpression":
      if (!top) state.containers = true;
      for (const element of value.elements) if (element) next(element);
      return;
    case "ObjectExpression":
      if (!top) state.containers = true;
      for (const property of value.properties) {
        // A getter, a setter or a spread runs or copies what the analyzer does not follow here.
        if (property.type !== "Property" || property.kind !== "init") state.any = true;
        else next(property.value);
      }
      return;
    case "Literal":
    case "TemplateLiteral":
      return;
    case "ConditionalExpression":
      heldLeaf(value.consequent, ctx, raw, state, depth + 1, top);
      heldLeaf(value.alternate, ctx, raw, state, depth + 1, top);
      return;
    case "LogicalExpression":
      heldLeaf(value.left, ctx, raw, state, depth + 1, top);
      heldLeaf(value.right, ctx, raw, state, depth + 1, top);
      return;
    case "SequenceExpression":
      heldLeaf(value.expressions[value.expressions.length - 1]!, ctx, raw, state, depth + 1, top);
      return;
    case "AssignmentExpression":
      if (value.operator === "=") heldLeaf(value.right, ctx, raw, state, depth + 1, top);
      else if (LOGICAL.has(value.operator)) {
        heldLeaf(value.left, ctx, raw, state, depth + 1, top);
        heldLeaf(value.right, ctx, raw, state, depth + 1, top);
      }
      return;
    // An operator's result is a primitive.
    case "UnaryExpression":
    case "BinaryExpression":
    case "UpdateExpression":
      return;
  }
  // A function may hand out what it reaches; a class too (review round 2: what it closes over).
  if (isFunction(value) || value.type === "ClassExpression") {
    merge(state, closureHeld(value, ctx, raw, depth));
    return;
  }
  const values = ctx.values.valueOf(value);
  if (values.some((v) => v.kind === "GR" || v.kind === "GQ")) state.records.push(value);
  if (values.some(isUntyped)) {
    const binding = value.type === "Identifier" ? ctx.scopes.resolve(value) : undefined;
    if (value.type === "Identifier" && !binding) {
      // A platform global the script gives no other value and puts nothing on (`gs`, `A4S`) holds no record of its.
      if (serverGlobal(value.name) === undefined || value.name === "arguments" || mayRebind(value.name, ctx) || scriptWrites(ctx).on.has(value.name))
        state.any = true;
    } else if (binding && SCRIPT_VARIABLES.has(binding.kind) && !(raw && binding.scope === ctx.scopes.program) && !scriptWrites(ctx).on.has(binding.name)) {
      // A variable of the script holds what its writes give it (`var api = A4S`), where nothing writes a member of it.
      merge(state, aliasHeld(binding, ctx, raw, depth));
    } else if (
      binding &&
      (binding.kind === "function" || binding.kind === "class") &&
      binding.definitions.length === 1 &&
      !(raw && binding.scope === ctx.scopes.program) &&
      !scriptWrites(ctx).on.has(binding.name)
    ) {
      // A function or a class the script declares, and nothing else gives that name: what it closes over.
      merge(state, closureHeld(binding.definitions[0]!.node, ctx, raw, depth));
    } else state.any = true;
  }
  // What `new` or a call makes of a class the catalogue does not know, or an ECMAScript one (a `Map`, a `Proxy`), may
  // hold anything; a platform object, what it is made of (review round 2).
  if (values.some((v) => v.kind === "Class")) madeOf(value, values, ctx, raw, state, depth);
  if (!values.some((v) => v.kind === "Plain")) return;
  if (!top) state.containers = true;
  const binding = value.type === "Identifier" ? ctx.scopes.resolve(value) : undefined;
  merge(state, binding ? variableHeld(binding, ctx, raw, depth + 1) : ANY_HELD);
}

const closuresHeld = new WeakMap<Values, Map<AnyNode, Held>>();
/**
 * What a function or a class the script writes may hand out (review round 2): what each name it reads from outside
 * itself may hold (a function or a class the script declares, in turn), any value where it reads a name the script
 * does not declare (but a platform global it gives no other value), `this` of the code around an arrow, or where the
 * script has `eval` or `with`. Its parameters, `arguments` and its own `this` are what its caller gives it: code the
 * analyzer does not see gives it what it has. Read once for each; in a cycle, any value.
 */
function closureHeld(fn: AnyNode, ctx: InvocationContext & { readonly program: AnyNode }, raw: boolean, depth: number): Held {
  let memo = closuresHeld.get(ctx.values);
  if (!memo) closuresHeld.set(ctx.values, (memo = new Map()));
  const known = memo.get(fn);
  if (known) return known;
  memo.set(fn, ANY_HELD);
  const writes = scriptWrites(ctx);
  if (writes.evals || writes.withs || depth > MAX_DEPTH) return ANY_HELD;
  const state: Holding = { records: [], any: false, containers: false, reads: false };
  const inside = (node: AnyNode | null): boolean => node !== null && node.start >= fn.start && node.end <= fn.end;
  const stack: Array<{ node: AnyNode; parent: AnyNode | undefined; key: string; arrowThis: boolean }> = childrenOf(fn).map((child) => ({
    node: child.node,
    parent: fn,
    key: child.key,
    arrowThis: fn.type === "ArrowFunctionExpression",
  }));
  while (stack.length > 0 && !state.any) {
    const { node, parent, key, arrowThis } = stack.pop()!;
    if (node.type === "ThisExpression" && arrowThis) state.any = true;
    else if (node.type === "Identifier" && isVariableName(parent, key)) {
      const binding = ctx.scopes.resolve(node);
      if (!binding) {
        if (
          node.name !== "undefined" &&
          node.name !== "arguments" &&
          (serverGlobal(node.name) === undefined || mayRebind(node.name, ctx) || writes.on.has(node.name))
        )
          state.any = true;
      } else if (!inside(binding.scope.node)) heldLeaf(node, ctx, raw, state, depth + 1);
    }
    // An arrow's `this` is the code's around it; any other function's, its own.
    const thisOf = isFunction(node) ? node.type === "ArrowFunctionExpression" && arrowThis : arrowThis;
    for (const child of childrenOf(node)) stack.push({ node: child.node, parent: node, key: child.key, arrowThis: thisOf });
  }
  const held: Held = state.any || state.records.length > MAX_HELD ? ANY_HELD : { records: state.records, any: false };
  memo.set(fn, held);
  return held;
}

const aliasesHeld = new WeakMap<Values, Map<Binding, Held>>();
/** What a variable of the script holds that the value model cannot type: what its writes hold, read once (review round 2); in a cycle, any value. */
function aliasHeld(binding: Binding, ctx: InvocationContext & { readonly program: AnyNode }, raw: boolean, depth: number): Held {
  let memo = aliasesHeld.get(ctx.values);
  if (!memo) aliasesHeld.set(ctx.values, (memo = new Map()));
  const known = memo.get(binding);
  if (known) return known;
  memo.set(binding, ANY_HELD);
  const state: Holding = { records: [], any: false, containers: false, reads: false };
  for (const d of binding.definitions) {
    if ((d.kind === "init" || d.kind === "assign") && d.value) heldLeaf(d.value, ctx, raw, state, depth + 1, true);
    else if (d.kind !== "compound" && d.kind !== "update") state.any = true;
  }
  const held: Held = state.any || state.records.length > MAX_HELD ? ANY_HELD : { records: state.records, any: false };
  memo.set(binding, held);
  return held;
}

/**
 * What an object of a class holds (review round 2): one `new` or a call makes in place, what it is made of where the
 * class is the platform's (`new GlideDateTime()`); one in a variable, what each write of it is made of; an object
 * of a class the catalogue does not know or of an ECMAScript one (a `Map`, a `Set`, a `Proxy`, an instance of a
 * script include), which may keep what it is given and be filled later, any value; so is one read from a member.
 */
function madeOf(value: AnyNode, values: ValueSet, ctx: InvocationContext & { readonly program: AnyNode }, raw: boolean, state: Holding, depth: number): void {
  if (values.some((v) => v.kind === "Class" && !isPlatformClass(v.name))) {
    state.any = true;
    return;
  }
  if (value.type === "NewExpression" || value.type === "CallExpression") {
    for (const argument of value.arguments) heldLeaf(argument, ctx, raw, state, depth + 1);
    return;
  }
  const binding = value.type === "Identifier" ? ctx.scopes.resolve(value) : undefined;
  if (!binding || depth > MAX_DEPTH) {
    state.any = true;
    return;
  }
  for (const d of binding.definitions) {
    if ((d.kind === "init" || d.kind === "assign") && d.value) heldLeaf(d.value, ctx, raw, state, depth + 1);
    else state.any = true;
  }
}

/** True for a class of the platform's own (`GlideDateTime`, `sn_ws.RESTMessageV2`), no ECMAScript one and none the catalogue does not know. */
function isPlatformClass(name: string): boolean {
  const global = serverGlobal(stripGlobal(name).split(".")[0]!);
  return global !== undefined && global.id !== "ecmascript";
}

/**
 * True where a callback may be a filler of a list ({@link FILLERS}) the script reads, or a value the analyzer
 * cannot tell from one (review round 2): a member of that name or of one it cannot read, a function's own
 * `call`, `apply` or `bind`, what a call gives (a bound function), a variable some write of which may be one
 * of these or is no expression it reads. Run with a list as its `this`, it puts what it is handed into it.
 * A name the script does not declare is code the analyzer does not see, judged where it runs.
 */
function mayBeFiller(fn: AnyNode, ctx: InvocationContext, depth = 0): boolean {
  const value = unwrap(fn);
  if (depth > MAX_DEPTH) return true;
  switch (value.type) {
    case "MemberExpression": {
      const name = memberNameOf(value, ctx.values);
      return name === undefined || FILLERS.has(name) || name === "call" || name === "apply" || name === "bind";
    }
    case "Identifier": {
      const binding = ctx.scopes.resolve(value);
      if (!binding) return false;
      return bindingAnswer(ctx, "filler", binding, true, () =>
        binding.definitions.some((d) =>
          (d.kind === "init" || d.kind === "assign") && d.value ? mayBeFiller(d.value, ctx, 0) : d.kind !== "function" && d.kind !== "class",
        ),
      );
    }
    case "FunctionExpression":
    case "ArrowFunctionExpression":
    case "ClassExpression":
      return false;
    case "ConditionalExpression":
      return mayBeFiller(value.consequent, ctx, depth + 1) || mayBeFiller(value.alternate, ctx, depth + 1);
    case "LogicalExpression":
      return mayBeFiller(value.left, ctx, depth + 1) || mayBeFiller(value.right, ctx, depth + 1);
    default:
      return true;
  }
}

/**
 * What a variable of the script's lists and objects holds (FIX-285): what each write of it holds, and what
 * a use of it puts in: its own `push`, `unshift`, `splice` or `fill`, also through their `call`, `apply` or
 * `bind` or run on it by another (`Array.prototype.push.call(rows, gr)`), and a member written (`rows[0] =
 * gr`; by a name the analyzer cannot read, any value). Any value may be in it where it may be written
 * otherwise or something the analyzer does not follow may reach it: a variable it does not declare, one of
 * the top level with `raw`, `with` or a direct `eval` in the script, a write other than `=`, and any use but
 * these: a member read (where a list or an object may be inside, only `length`), a call of one of the methods
 * of {@link OWN_BUILT_INS}, a test, a comparison, an operand, a template's value, a `for…in` loop's object,
 * and the receiver of a function the analyzer does not see, judged where that runs. Each variable is read
 * once; past MAX_DEPTH variables, or in a cycle of them, it may hold any value.
 */
function variableHeld(binding: Binding, ctx: InvocationContext & { readonly program: AnyNode }, raw: boolean, depth: number): Held {
  let memo = heldBy.get(ctx.values);
  if (!memo) heldBy.set(ctx.values, (memo = { known: new Map(), open: new Set() }));
  const known = memo.known.get(binding);
  if (known) return known;
  if (memo.open.has(binding) || depth > MAX_DEPTH) return ANY_HELD;
  const writes = scriptWrites(ctx);
  if (!SCRIPT_VARIABLES.has(binding.kind) || (raw && binding.scope === ctx.scopes.program) || writes.withs || writes.evals || binding.reshapes.length > 0) {
    memo.known.set(binding, ANY_HELD);
    return ANY_HELD;
  }
  memo.open.add(binding);
  const state: Holding = { records: [], any: false, containers: false, reads: false };
  const leaf = (node: AnyNode, top = false): void => heldLeaf(node, ctx, raw, state, depth + 1, top);
  for (const d of binding.definitions) {
    if ((d.kind === "init" || d.kind === "assign") && d.value) leaf(d.value, true);
    else state.any = true;
  }
  const parents = parentMap(ctx.program);
  /** What a filler puts in from `args` on, the list `apply` is given read as its elements. */
  const filled = (name: string, args: readonly AnyNode[], from: number, how: string | undefined): void => {
    const at = FILLERS.get(name)!;
    if (how === "apply") {
      const list = argumentAt(args, from);
      const array = list && unwrap(list);
      if (!array || array.type !== "ArrayExpression") state.any = true;
      else for (const element of argumentsFrom(array.elements, at)) element ? leaf(element) : (state.any = true);
      return;
    }
    for (const argument of argumentsFrom(args, from + at)) argument ? leaf(argument) : (state.any = true);
  };
  /** Any of what a function is given, from `from` on. */
  const put = (args: readonly AnyNode[], from: number, how: string | undefined): void => {
    const list = how === "apply" ? argumentAt(args, from) : undefined;
    const array = list && unwrap(list);
    const given = how !== "apply" ? argumentsFrom(args, from) : array?.type === "ArrayExpression" ? argumentsFrom(array.elements, 0) : list ? [undefined] : [];
    for (const argument of given) argument ? leaf(argument) : (state.any = true);
  };
  /** Other code had the list as its receiver, so a method of it may be that code's, which puts in what it likes (FIX-315). */
  let handed = false;
  const kept: Array<() => void> = [];
  /** A method of the list, by `name`, run with `args` (from `from` on); `how` is `call`, `apply` or `bind` where it is run so. */
  const method = (name: string | undefined, args: readonly AnyNode[], from: number, how: string | undefined): void => {
    // A filler bound puts in what a later call gives it (review round 2).
    if (name !== undefined && FILLERS.has(name)) {
      how === "bind" ? (state.any = true) : filled(name, args, from, how);
      // The first two of `splice` are no elements.
      const at = FILLERS.get(name)!;
      if (at > 0) kept.push(() => put(how === "apply" ? args : args.slice(0, from + at), from, how));
    } else if (name === undefined || !OWN_BUILT_INS.has(name)) state.any = true;
    else kept.push(() => put(args, from, how));
  };
  const outside = (node: AnyNode): { node: AnyNode; parent: AnyNode | undefined } => {
    let child = node;
    let parent = parents.get(child);
    while (parent && (parent.type === "ParenthesizedExpression" || parent.type === "ChainExpression")) {
      child = parent;
      parent = parents.get(child);
    }
    return { node: child, parent };
  };
  /**
   * The variable given as the receiver of a function run by `call`, `apply`, `bind` or `Reflect.apply`
   * (`args` the run's, the receiver first): a method of {@link OWN_BUILT_INS} as that method; the script's
   * own function, which reaches it as `this`, or one that runs another, as any value; any other function
   * is judged where it runs, but may put what else it is given into it (an alias of `push`), as may a method
   * of such a name read off another's object (FIX-315).
   */
  const runOn = (target: AnyNode | undefined, args: readonly AnyNode[], how: string): void => {
    const fn = target && target.type !== "SpreadElement" ? unwrap(target) : undefined;
    const name = fn?.type === "MemberExpression" ? memberNameOf(fn, ctx.values) : undefined;
    if (
      !fn ||
      (fn.type === "MemberExpression" && (name === undefined || ARRAY_CALLBACKS.has(name))) ||
      isScriptFunction(fn, ctx.scopes) ||
      runsAnother(fn, ctx)
    ) {
      state.any = true;
      return;
    }
    if (fn.type === "MemberExpression" && name !== undefined && (FILLERS.has(name) || OWN_BUILT_INS.has(name))) {
      // What other code's method in its place would put in is read below, or where the variable's own is run.
      const before = kept.length;
      method(name, args, 1, how);
      kept.length = before;
      if (isLanguageMethod(fn, name, ctx, binding, raw)) return;
    }
    handed = true;
    if (how === "bind" && mayBeFiller(fn, ctx)) state.any = true;
    else put(args, 1, how);
  };
  for (const reference of readsOf(binding, resolvedOf(ctx))) {
    if (state.any) break;
    const { node: use, parent } = outside(reference);
    if (!parent) {
      state.any = true;
      continue;
    }
    switch (parent.type) {
      case "MemberExpression": {
        // A key: made a string.
        if (parent.object !== use) {
          if (parent.computed && parent.property === use) continue;
          break;
        }
        const name = memberNameOf(parent, ctx.values);
        const { node: member, parent: around } = outside(parent);
        if (around?.type === "CallExpression" && around.callee === member) {
          method(name, around.arguments, 0, undefined);
          continue;
        }
        if (around?.type === "MemberExpression" && around.object === member) {
          const how = memberNameOf(around, ctx.values);
          const { node: run, parent: call } = outside(around);
          if ((how === "call" || how === "apply" || how === "bind") && call?.type === "CallExpression" && call.callee === run) {
            method(name, call.arguments, 1, how);
            continue;
          }
          // A member of a member: what is inside may be filled.
          state.reads = true;
          continue;
        }
        if (around?.type === "AssignmentExpression" && around.left === member) {
          if (around.operator === "=" || around.operator === "||=" || around.operator === "&&=" || around.operator === "??=") {
            if (name === undefined) state.any = true;
            else leaf(around.right);
          }
          continue;
        }
        if (around?.type === "UpdateExpression" || (around?.type === "UnaryExpression" && around.operator === "delete")) continue;
        // Written by a pattern or as a loop's variable: any value.
        if (isPatternPart(around, member, parents)) break;
        if (name !== "length") state.reads = true;
        continue;
      }
      case "CallExpression": {
        if (parent.callee === use) continue;
        const callee = unwrap(parent.callee);
        const index = parent.arguments.indexOf(use as never);
        const how = callee.type === "MemberExpression" ? memberNameOf(callee, ctx.values) : undefined;
        if (callee.type === "MemberExpression" && index === 0 && (how === "call" || how === "apply" || how === "bind")) {
          runOn(callee.object, parent.arguments, how);
          continue;
        }
        if (index === 1 && isReflectApply(callee, ctx)) {
          runOn(parent.arguments[0], parent.arguments.slice(1), "apply");
          continue;
        }
        const at = callee.type === "MemberExpression" ? thisArgCallback(callee, how, ctx) : -1;
        if (at >= 0 && index === at + 1) {
          // Its `this`: the script's own callback reaches it, and a filler puts the elements into it (review round 2).
          const fn = parent.arguments[at];
          if (!fn || fn.type === "SpreadElement" || isScriptFunction(unwrap(fn), ctx.scopes) || mayBeFiller(unwrap(fn), ctx)) state.any = true;
          continue;
        }
        // A writer of members puts what its other arguments hold into it (`Object.defineProperty(o, 'a', { value: 1 })`).
        const writer = globalName(callee, ctx.scopes) ?? aliasedGlobalName(callee, ctx.scopes);
        if (index === 0 && writer !== undefined && MEMBER_WRITERS.has(stripGlobal(writer))) {
          for (const argument of parent.arguments.slice(1)) leaf(argument, true);
          continue;
        }
        break;
      }
      case "BinaryExpression":
      case "TemplateLiteral":
      case "IfStatement":
      case "WhileStatement":
      case "DoWhileStatement":
      case "SwitchStatement":
      case "ExpressionStatement":
        continue;
      case "UnaryExpression":
        if (parent.operator !== "delete") continue;
        break;
      case "ConditionalExpression":
      case "ForStatement":
        if (parent.test === use) continue;
        break;
      case "ForInStatement":
        if (parent.right === use) continue;
        break;
      case "ForOfStatement":
        if (parent.right === use) {
          state.reads = true;
          continue;
        }
        break;
    }
    state.any = true;
  }
  if (handed && !state.any) for (const run of kept) run();
  if (state.containers && state.reads) state.any = true;
  memo.open.delete(binding);
  const held: Held = state.any || state.records.length > MAX_HELD ? ANY_HELD : { records: state.records, any: false };
  memo.known.set(binding, held);
  return held;
}

/** The array methods that run a function they are given on the list's elements, the list too. */
const ARRAY_CALLBACKS: ReadonlySet<string> = new Set([...THIS_ARG_METHODS, "reduce", "reduceRight", "sort", "from"]);

/** True when `node`, a child of `parent`, is written there as part of a pattern or a loop's variable. */
function isPatternPart(parent: AnyNode | undefined, node: AnyNode, parents: ReadonlyMap<AnyNode, AnyNode>): boolean {
  if (!parent) return false;
  if (parent.type === "ArrayPattern" || parent.type === "ObjectPattern" || parent.type === "RestElement") return true;
  if (parent.type === "AssignmentPattern") return parent.left === node;
  if (parent.type === "Property") return parent.value === node && parents.get(parent)?.type === "ObjectPattern";
  return (parent.type === "ForInStatement" || parent.type === "ForOfStatement") && parent.left === node;
}

/** Arguments the analyzer does not see, as many as a rule may read: what a later call adds comes after them. */
const UNSEEN: readonly Argument[] = new Array<Argument>(MAX_BOUND_ARGS).fill(undefined);

/** The arguments from `from` on, as far as the analyzer sees them: a spread hides its own and what follows. */
export function argumentsFrom(args: ReadonlyArray<AnyNode | null>, from: number): Argument[] {
  const spread = args.findIndex((arg) => arg?.type === "SpreadElement");
  const seen = (spread < 0 ? args : args.slice(0, spread)).slice(from).map((arg): Argument => arg ?? undefined);
  return spread < 0 ? seen : [...seen, ...UNSEEN];
}

/** A bound method's arguments, then the ones its call gives. */
const joined = (bound: readonly Argument[], rest: readonly Argument[]): readonly Argument[] => [
  ...bound.slice(0, MAX_BOUND_ARGS),
  ...rest.slice(0, Math.max(0, MAX_BOUND_ARGS - bound.length)),
];

/** The arguments of a list given to `.apply` or `Reflect.apply`: an array literal's elements. */
function argumentList(list: Argument): readonly Argument[] {
  const array = list && unwrap(list);
  return array?.type === "ArrayExpression" ? argumentsFrom(array.elements, 0) : UNSEEN;
}

/** The methods of every set in `sets`, each method that is not bound once. */
function union(sets: readonly TakenSet[]): TakenSet {
  const methods: Taken[] = [];
  const unbound = new Set<AnyNode>();
  let more = false;
  let rebound = false;
  for (const set of sets) {
    more ||= set.more;
    rebound ||= set.rebound;
    for (const taken of set.methods) {
      if (!taken.bound && unbound.has(taken.member)) continue;
      if (!taken.bound) unbound.add(taken.member);
      if (methods.length >= MAX_TAKEN) return { methods, more: true, rebound };
      methods.push(taken);
    }
  }
  return { methods, more, rebound };
}

/** The methods the value of `expr` may be. */
function takenBy(expr: AnyNode, ctx: InvocationContext, depth = 0): TakenSet {
  const resolved = resolvedOf(ctx);
  if (depth > MAX_DEPTH || ++resolved.reads > MAX_READS) return UNREAD;
  const e = unwrap(expr);
  const next = (node: AnyNode): TakenSet => takenBy(node, ctx, depth + 1);
  switch (e.type) {
    case "MemberExpression":
      return { methods: [{ member: e }], more: false, rebound: false };
    case "Identifier": {
      const binding = ctx.scopes.resolve(e);
      return binding ? takenInto(binding, ctx, depth) : NOTHING;
    }
    case "SequenceExpression":
      return next(e.expressions[e.expressions.length - 1]!);
    case "AssignmentExpression":
      return e.operator === "=" ? next(e.right) : NOTHING;
    case "ConditionalExpression":
      return union([next(e.consequent), next(e.alternate)]);
    case "LogicalExpression":
      return union([next(e.left), next(e.right)]);
    case "CallExpression": {
      const callee = unwrap(e.callee);
      if (callee.type !== "MemberExpression" || memberNameOf(callee, ctx.values) !== "bind") return NOTHING;
      const on = argumentsFrom(e.arguments, 0)[0];
      const args = argumentsFrom(e.arguments, 1);
      const spread = e.arguments.some((arg) => arg.type === "SpreadElement");
      const { cycles } = resolved;
      const { methods, more, rebound } = next(callee.object);
      return {
        // A bound method keeps its first `this`; a later bind only adds arguments.
        methods: methods.map(({ member, bound }): Taken => {
          const before = bound?.args ?? [];
          const cut = bound?.cut === true || spread || before.length + args.length > MAX_BOUND_ARGS;
          return { member, bound: { on: bound ? bound.on : on, args: joined(before, args), cut } };
        }),
        // A method bound again and again in a cycle (`f = f.bind(gr, x)`) has more arguments than one turn gives it.
        more,
        rebound: rebound || cycles !== resolved.cycles,
      };
    }
    default:
      return NOTHING;
  }
}

/** The methods written to a variable. */
function takenInto(binding: Binding, ctx: InvocationContext, depth: number): TakenSet {
  const resolved = resolvedOf(ctx);
  const { bindings, open } = resolved;
  const known = bindings.get(binding);
  if (known) return known;
  if (open.has(binding)) {
    resolved.cycles++;
    return NOTHING;
  }
  const outermost = open.size === 0;
  if (outermost) resolved.reads = 0;
  const { cycles } = resolved;
  open.add(binding);
  const sets: TakenSet[] = [];
  for (const d of binding.definitions) {
    if ((d.kind !== "init" && d.kind !== "assign") || !d.value) continue;
    const set = takenBy(d.value, ctx, outermost ? 0 : depth + 1);
    sets.push(set);
    if (set.more) break;
  }
  open.delete(binding);
  const found = union(sets);
  // What a cycle or a bound cut short depends on where the reading began: only the outermost variable's is kept.
  if (outermost || (cycles === resolved.cycles && !found.more)) bindings.set(binding, found);
  return found;
}

/**
 * The methods a call, or a template through its tag, runs: the member it calls by its name, else
 * the one `.call`, `.apply` or `Reflect.apply` runs, a bound one, or one kept in a variable. Empty
 * when the analyzer sees none.
 */
export function methodRuns(node: CallNode, ctx: InvocationContext): readonly MethodRun[] {
  const { runs } = resolvedOf(ctx);
  const known = runs.get(node);
  if (known) return known;
  const found = findRuns(node, ctx);
  runs.set(node, found);
  return found;
}

/** The methods a variable may hold, each with the value `.bind` gave it (undefined when none did, or the analyzer cannot tell which). */
export function heldMethods(binding: Binding, ctx: InvocationContext): ReadonlyArray<{ readonly member: MemberExpression; readonly on: AnyNode | undefined }> {
  return takenInto(binding, ctx, 0).methods.map(({ member, bound }) => ({ member, on: bound?.on }));
}

/** True when `node` may run a method that the analyzer did not read. */
export function runsOthers(node: CallNode, ctx: InvocationContext): boolean {
  methodRuns(node, ctx);
  return resolvedOf(ctx).others.has(node);
}

/** True when the analyzer did not read every method `node` may run, or every way it is bound. */
function runsPartly(node: CallNode, ctx: InvocationContext): boolean {
  methodRuns(node, ctx);
  return resolvedOf(ctx).partial.has(node);
}

function findRuns(node: CallNode, ctx: InvocationContext): MethodRun[] {
  const resolved = resolvedOf(ctx);
  resolved.reads = 0;
  const called = unwrap(node.type === "CallExpression" ? node.callee : node.tag);
  // A tag's first argument is the list of the template's strings.
  const args: readonly AnyNode[] = node.type === "CallExpression" ? node.arguments : [];
  const given = node.type === "CallExpression" ? argumentsFrom(args, 0) : [undefined, ...node.quasi.expressions];
  const name = called.type === "MemberExpression" ? called.property : called;
  const run = (t: Taken, on: AnyNode | undefined, rest: readonly Argument[]): MethodRun => ({
    member: t.member,
    at: t.member.start >= node.start && t.member.end <= node.end ? t.member.property : name,
    on: t.bound ? t.bound.on : on,
    args: t.bound ? joined(t.bound.args, rest) : rest,
    detached: true,
    cut: t.bound?.cut === true,
  });
  /** The runs of what `expr` may be, and of its methods on any value when some of it is not read (fail closed). */
  const runsOf = (expr: AnyNode, on: AnyNode | undefined, rest: readonly Argument[]): MethodRun[] => {
    const { methods, more, rebound } = takenBy(expr, ctx);
    const runs = methods.map((t) => run(t, on, rest));
    if (!more && !rebound) return runs;
    if (more) resolved.others.add(node);
    resolved.partial.add(node);
    const members = new Set(methods.map((t) => t.member));
    return [...runs, ...[...members].map((member) => run({ member, bound: { on: undefined, args: UNSEEN, cut: true } }, undefined, UNSEEN))];
  };
  if (isReflectApply(called, ctx)) {
    const [method, on, list] = given;
    return method && node.type === "CallExpression" ? runsOf(method, on, argumentList(list)) : [];
  }
  if (called.type !== "MemberExpression") return runsOf(called, undefined, given);
  const direct: MethodRun = { member: called, at: called.property, on: called.object, args: given, detached: false, cut: false };
  const method = memberNameOf(called, ctx.values);
  if (method !== "call" && method !== "apply") return [direct];
  const on = node.type === "CallExpression" ? given[0] : undefined;
  const rest = node.type !== "CallExpression" ? UNSEEN : method === "call" ? given.slice(1) : argumentList(given[1]);
  return [direct, ...runsOf(called.object, on, rest)];
}

// ---------------------------------------------------------------------------------------
// Methods taken without a call the analyzer reads

/** What becomes of a taken method: runs `methodRuns` reads, calls it does not, and other code it reaches. */
interface Uses {
  runs: boolean;
  calls: boolean;
  /** Its own `.call`, `.apply` or `.bind` is taken without a call (`gr.update.call.call(…)`). */
  borrowed: boolean;
  lost: boolean;
}

function readsOf(binding: Binding, resolved: Resolved): readonly Identifier[] {
  let reads = resolved.uses.get(binding);
  if (!reads) {
    const written = new Set<Identifier>([...binding.declarations, ...binding.definitions.map((d) => d.target)]);
    resolved.uses.set(binding, (reads = binding.references.filter((reference) => !written.has(reference))));
  }
  return reads;
}

/** Follows the value of `member`, a method of some object, to where it is called. */
function usesOf(member: MemberExpression, ctx: InvocationContext & { readonly program: AnyNode }): Uses {
  const resolved = resolvedOf(ctx);
  const parents = parentMap(ctx.program);
  const uses: Uses = { runs: false, calls: false, borrowed: false, lost: false };
  const seen = new Set<Binding>();
  const queue: AnyNode[] = [member];
  const called = (call: CallNode): void => {
    const read = methodRuns(call, ctx).some((run) => run.member === member);
    if (read) uses.runs = true;
    if (!read || runsPartly(call, ctx)) uses.calls = true;
  };
  const stored = (target: AnyNode): void => {
    const binding = target.type === "Identifier" ? ctx.scopes.resolve(target) : undefined;
    // A global of the script is seen by other code too.
    if (!binding || binding.kind === "implicit") uses.lost = true;
    if (!binding || seen.has(binding)) return;
    seen.add(binding);
    const reads = readsOf(binding, resolved);
    if (reads.length > MAX_USES) uses.calls = uses.lost = true;
    else queue.push(...reads);
  };
  let steps = 0;
  for (let node = queue.pop(); node; node = queue.pop()) {
    for (let child: AnyNode = node; ;) {
      // Past the bound it may run anywhere (fail closed).
      if (++steps > MAX_USES) return { ...uses, calls: true, lost: true };
      const p = parents.get(child);
      if (!p) break;
      if (passesOn(p, child)) child = p;
      else if (p.type === "SequenceExpression") break;
      else if (p.type === "VariableDeclarator") {
        stored(p.id);
        break;
      } else if (p.type === "AssignmentExpression" && p.operator === "=" && p.right === child) {
        stored(p.left);
        child = p;
      } else if (p.type === "TaggedTemplateExpression" || (p.type === "CallExpression" && p.callee === child)) {
        called(p);
        break;
      } else if (p.type === "CallExpression" && p.arguments[0] === child && isReflectApply(unwrap(p.callee), ctx)) {
        called(p);
        break;
      } else if (p.type === "MemberExpression" && p.object === child) {
        // `.call(…)`, `.apply(…)`, or a `.bind(…)` whose value goes on; anything else read off the method is lost.
        const name = memberNameOf(p, ctx.values);
        let outer: AnyNode = p;
        let call = parents.get(outer);
        while (call && unwrap(call) !== call) {
          outer = call;
          call = parents.get(outer);
        }
        const calls = (call?.type === "CallExpression" && call.callee === outer) || (call?.type === "TaggedTemplateExpression" && call.tag === outer);
        const own = name === "call" || name === "apply" || name === "bind";
        if (!calls || !own) {
          uses.lost = true;
          if (own) uses.borrowed = true;
          break;
        }
        if (name !== "bind" || call!.type !== "CallExpression") {
          called(call as CallNode);
          break;
        }
        child = call!;
      } else {
        // A test or a statement only reads it; any other place hands it on.
        const read =
          p.type === "ExpressionStatement" ||
          p.type === "IfStatement" ||
          p.type === "ConditionalExpression" ||
          p.type === "WhileStatement" ||
          p.type === "DoWhileStatement" ||
          p.type === "ForStatement" ||
          p.type === "UnaryExpression" ||
          p.type === "BinaryExpression";
        if (!read) uses.lost = true;
        break;
      }
    }
  }
  return uses;
}

/** True when the value of `parent` may be the one of its child `child`: in parentheses, an optional chain, `||`, `?:` or a sequence. */
const passesOn = (parent: AnyNode, child: AnyNode): boolean =>
  parent.type === "ChainExpression" ||
  parent.type === "ParenthesizedExpression" ||
  parent.type === "LogicalExpression" ||
  (parent.type === "ConditionalExpression" && parent.test !== child) ||
  (parent.type === "SequenceExpression" && parent.expressions[parent.expressions.length - 1] === child);

/**
 * Where a member taken without a call goes: {@link valueFlow}, which reads a method's name with the
 * values; or `escaped`, where `valueFlow` sees a plain read: the object of a method that is called
 * (`gr.update.valueOf()`, `(0, gr.update)[k](gr)`), a thrown value or a class field. A method of an
 * object the analyzer knows is handed on there; under the same name an unknown object may hold a
 * list (`opts.insert.push(row)`).
 */
export function takenFlow(
  member: MemberExpression,
  ctx: InvocationContext & { readonly ancestors: readonly AnyNode[] },
): "stored" | "function" | "escaped" | undefined {
  // Read once: the walk's context copies its ancestors at each read.
  const { ancestors } = ctx;
  const flow = valueFlow(member, ancestors, (m) => memberNameOf(m, ctx.values));
  if (flow !== undefined) return flow;
  let child: AnyNode = member;
  let i = ancestors.length - 1;
  for (; i >= 0 && passesOn(ancestors[i]!, child); i--) child = ancestors[i]!;
  const p = ancestors[i];
  if (p?.type === "ThrowStatement" || (p?.type === "PropertyDefinition" && p.value === child)) return "escaped";
  if (p?.type !== "MemberExpression" || p.object !== child) return undefined;
  return isCalled(p, ancestors.slice(0, i)) ? "escaped" : undefined;
}

/**
 * True when the method of `member` reaches a call that `methodRuns` does not read completely: past a
 * bound, bound again into its own variable, or through its own `.call`, `.apply` or `.bind` taken as
 * a value. What it is given there may be anything. A method handed to other code is not one of these.
 */
export function runsUnread(member: MemberExpression, ctx: InvocationContext & { readonly program: AnyNode }): boolean {
  const { calls, borrowed } = usesOf(member, ctx);
  return calls || borrowed;
}

/**
 * True when `member`, a method that is not called by its name there, may run where `methodRuns`
 * does not see it: it is handed to other code, put into an object or an array, or kept in a
 * variable some use of which the analyzer does not read. `typed` says that the analyzer knows the
 * member's object; an untyped one's member kept in a variable counts only when that is called, as
 * EXEC-DYNAMIC-MEMBER counts it (a property of the script's own object may have any name).
 */
export function takenMethod(
  member: MemberExpression,
  typed: boolean,
  ctx: InvocationContext & { readonly program: AnyNode; readonly ancestors: readonly AnyNode[] },
): boolean {
  const flow = takenFlow(member, ctx);
  if (flow === undefined || (flow === "escaped" && !typed)) return false;
  const uses = usesOf(member, ctx);
  if (typed || flow === "function") return uses.lost || uses.calls || !uses.runs;
  return uses.calls;
}
