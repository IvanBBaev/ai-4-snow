// The single rule walk (reviews/07 §5.1). Pure: no I/O.
//
// Rules subscribe to node types and share one walk over the AST. The walk keeps the
// scope stack, the loop stack, the current function and whether the node is inside a
// returned expression. Two-phase rules record facts per binding during the walk and
// evaluate them in their `finish` hook, which runs once after the walk.

import type { AnyNode, Expression, Identifier, MemberExpression, Program } from "../../vendor/acorn/acorn.mjs";
import {
  childrenOf,
  isFunction,
  isLoop,
  isVariableName,
  staticPropertyName,
  unwrap,
  type FunctionNode,
  type LoopNode,
  type NodeOf,
  type NodeType,
} from "./ast.js";
import { analyzeScopes, isScriptFunction, type Binding, type Definition, type Scope, type ScopeAnalysis } from "./scope.js";
import type { Source } from "./source.js";
import type { Finding } from "./types.js";
import { createValues, orAnything, orAnythingHanded, type ValueSet, type Values } from "./values.js";

export type LoopKind = "for" | "for-in" | "for-of" | "while" | "do-while";

/**
 * How the driver binding advances the loop: a counter (`for (var i = 0; i < n; i++)`),
 * an iterator (`while (gr.next())`) or the element variable of a `for-in`/`for-of`.
 */
export type DriverRole = "counter" | "iterator" | "element";

export interface LoopBounds {
  start: number;
  end: number;
  inclusive: boolean;
  step: number;
  iterations: number;
}

export interface FunctionFrame {
  /** The function node; the program for the script body. */
  readonly node: FunctionNode | Program;
  readonly scope: Scope;
  /** True while the walk is inside the argument of a `return` of this function. */
  readonly inReturn: boolean;
}

export interface LoopFrame {
  readonly kind: LoopKind;
  readonly node: LoopNode;
  /** The binding that drives the loop, when the walk can tell. */
  readonly driver?: Binding;
  readonly driverRole?: DriverRole;
  /** For an iterator loop, the method called in the test (`next`, `hasNext`). */
  readonly driverMethod?: string;
  /** Literal bounds of a counter loop whose body does not write the counter. */
  readonly bounds?: LoopBounds;
  /** The function the loop is written in. */
  readonly fn: FunctionFrame;
}

/** What a rule sees while the walk is at a node. The state is only valid during the call. */
export interface WalkContext {
  readonly program: Program;
  readonly source: Source | undefined;
  readonly scopes: ScopeAnalysis;
  readonly values: Values;
  /** The innermost scope at the node. */
  readonly scope: Scope;
  /** Enclosing loops, outermost first. The loop node itself is not in its own stack. */
  readonly loops: readonly LoopFrame[];
  /** The innermost enclosing loop. */
  readonly loop: LoopFrame | undefined;
  /** The innermost enclosing function (the node itself, for a function's own `leave`, is not). */
  readonly fn: FunctionFrame;
  /** True when the node is inside the returned expression of the current function. */
  readonly inReturn: boolean;
  /** Enclosing nodes, outermost first. */
  readonly ancestors: readonly AnyNode[];
  readonly parent: AnyNode | undefined;
  /** The key of the parent that holds the node (`callee`, `arguments`, `body`, …). */
  readonly key: string;
  binding(id: Identifier): Binding | undefined;
  valueOf(expr: AnyNode): ValueSet;
  addFact(binding: Binding, key: string, fact: unknown): void;
  facts(binding: Binding, key: string): readonly unknown[];
  report(finding: Finding): void;
}

/** What a rule sees in its `finish` hook, after the walk. */
export interface FinishContext {
  readonly program: Program;
  readonly source: Source | undefined;
  readonly scopes: ScopeAnalysis;
  readonly values: Values;
  valueOf(expr: AnyNode): ValueSet;
  facts(binding: Binding, key: string): readonly unknown[];
  /** Every binding with at least one fact under `key`, in declaration order. */
  bindingsWithFacts(key: string): Binding[];
  report(finding: Finding): void;
}

export type Handlers = { [T in NodeType]?: (node: NodeOf<T>, ctx: WalkContext) => void };

export interface WalkRule {
  readonly name: string;
  /** Called before the node's children. */
  readonly enter?: Handlers;
  /** Called after the node's children. */
  readonly leave?: Handlers;
  readonly finish?: (ctx: FinishContext) => void;
  /** The rules it is made of, in order; it has no handlers of its own then. */
  readonly parts?: readonly WalkRule[];
  /**
   * The rule also sees a member read by reflection as that member (FIX-112): its
   * enter handlers (`true`, or the handlers given) get `o[k]` for `Reflect.get(o, k)` and for the
   * `value` of a property descriptor (`Reflect.getOwnPropertyDescriptor(o, k)`,
   * `Object.getOwnPropertyDescriptor(o, k)`), and a call of it (direct, by `new`, as a tag, or
   * through `.call`, `.apply` or `.bind`) as a call of `o[k]`. A getter or its owner held where
   * the view does not read its call (passed, stored, in a branch, followed by a bracketed name the
   * values fold to no one string), a read past MAX_CLIMB enclosing expressions, and
   * `Object.values(o)` or `Object.entries(o)` of a global or a platform object, read a member by a
   * name they cannot tell.
   */
  readonly reflected?: boolean | Handlers;
}

/** The getters whose call reads a member: `Reflect.get(o, k)` reads `o[k]`. */
const MEMBER_GETTERS: ReadonlySet<string> = new Set(["Reflect.get"]);
/** The getters whose call holds a member as its descriptor's `value`. */
const DESCRIPTOR_GETTERS: ReadonlySet<string> = new Set(["Reflect.getOwnPropertyDescriptor", "Object.getOwnPropertyDescriptor"]);
/** The globals a reflective getter belongs to. */
const GETTER_OWNERS: ReadonlySet<string> = new Set(["Reflect", "Object"]);
/** The last names of a member that may be a getter or its owner, the only members the view resolves as one. */
const GETTER_NAMES: ReadonlySet<string> = new Set(["get", "getOwnPropertyDescriptor", ...GETTER_OWNERS]);
/** The calls that hand out an object's members' values, by names the analyzer cannot tell. */
const ENUMERATORS: ReadonlySet<string> = new Set(["Object.values", "Object.entries"]);
/** The methods of a function that run it. */
const RUN_METHODS: ReadonlySet<string> = new Set(["call", "apply", "bind"]);
/** The names a script reaches the global object by (`this.Reflect`, `globalThis.Reflect`). */
const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(["global", "globalThis", "this"]);
/** The local aliases followed in a row (`var a = Reflect; var b = a;`); past them a name names no global, which fails closed. */
const MAX_ALIAS_LINKS = 64;

const bare = (node: AnyNode): AnyNode => (node.type === "ParenthesizedExpression" || node.type === "ChainExpression" ? bare(node.expression) : node);
const isGetter = (path: string): boolean => MEMBER_GETTERS.has(path) || DESCRIPTOR_GETTERS.has(path);

/** `path` without the global object's names in front: `Reflect.get` for `this.Reflect.get`. */
function ownPath(path: string): string {
  let rest = path;
  for (let dot = rest.indexOf("."); dot > 0 && GLOBAL_OBJECTS.has(rest.slice(0, dot)); dot = rest.indexOf(".")) rest = rest.slice(dot + 1);
  return rest;
}

/** The global paths the names of one script stand for (FIX-112). */
interface GlobalPaths {
  /** The one global path `node` names (`Reflect.get` for `Reflect['get']`, `this.Reflect.get` or a local alias or destructured name of it). */
  exact(node: AnyNode): string | undefined;
  /**
   * Every global path `node` may name: its exact one, a bare name inside `with` as a member of
   * each `with` object, and, on a value it cannot name, a member whose names end in a getter's
   * owner (`x.Reflect`) or in an owner and its getter (`x.Reflect.get`).
   */
  of(node: AnyNode, withObjects: readonly AnyNode[]): string[];
  /** Whether `node` is a function the script defines, whose body the walk sees. */
  ownFunction(node: AnyNode): boolean;
  /**
   * The one name a member is read by: its literal name, or the one string the values fold its key
   * to (`Reflect[k]` with `k` holding `'get'`); undefined for a key that may be anything else.
   */
  name(member: MemberExpression): string | undefined;
}

function globalPaths(scopes: ScopeAnalysis, values: Values): GlobalPaths {
  const aliases = new Map<Binding, string | null>();
  const nameOf = (member: MemberExpression): string | undefined => {
    const literal = staticPropertyName(member);
    if (literal !== undefined || !member.computed) return literal;
    const folded = values.valueOf(member.property);
    const texts = new Set(folded.flatMap((value) => (value.kind === "Str" ? [value.value] : [])));
    return folded.length > 0 && folded.every((value) => value.kind === "Str") && texts.size === 1 ? [...texts][0] : undefined;
  };
  const pathOf = (node: AnyNode, depth: number): string | undefined => {
    const names: string[] = [];
    let at = bare(node);
    while (at.type === "MemberExpression") {
      const name = nameOf(at);
      if (name === undefined) return undefined;
      names.push(name);
      at = bare(at.object);
    }
    let root: string | undefined;
    if (at.type === "ThisExpression") root = "this";
    else if (at.type === "Identifier") {
      const binding = scopes.resolve(at);
      root = !binding ? at.name : depth < MAX_ALIAS_LINKS ? aliasOf(binding, depth + 1) : undefined;
    }
    if (root === undefined) return undefined;
    names.push(root);
    return ownPath(names.reverse().join("."));
  };
  /** The one global path every write of `binding` names. */
  const aliasOf = (binding: Binding, depth: number): string | undefined => {
    const known = aliases.get(binding);
    if (known !== undefined) return known ?? undefined;
    aliases.set(binding, null);
    let path: string | undefined;
    for (const definition of binding.definitions) {
      const written =
        (definition.kind === "init" || (definition.kind === "assign" && definition.operator === "=")) && definition.value
          ? pathOf(definition.value, depth)
          : definition.kind === "pattern"
            ? destructured(definition, depth)
            : undefined;
      if (written === undefined || (path !== undefined && written !== path)) {
        path = undefined;
        break;
      }
      path = written;
    }
    aliases.set(binding, path ?? null);
    return path;
  };
  /** The global path a name destructured from a global binds (`get` in `var { get } = Reflect` or `var { Reflect: { get } } = this`). */
  const destructured = (definition: Definition, depth: number): string | undefined => {
    const holder = definition.node;
    const pattern = holder.type === "VariableDeclarator" ? holder.id : holder.type === "AssignmentExpression" ? holder.left : undefined;
    const source = holder.type === "VariableDeclarator" ? holder.init : holder.type === "AssignmentExpression" ? holder.right : undefined;
    const owner = pattern && source ? pathOf(source, depth) : undefined;
    if (owner === undefined) return undefined;
    const stack: Array<{ node: AnyNode; path: string }> = [{ node: pattern!, path: owner }];
    while (stack.length > 0) {
      const { node, path } = stack.pop()!;
      const target = node.type === "AssignmentPattern" ? node.left : node;
      if (target === definition.target) return ownPath(path);
      if (target.type !== "ObjectPattern") continue;
      for (const property of target.properties) {
        if (property.type !== "Property") continue;
        const key =
          property.key.type === "Literal"
            ? String(property.key.value)
            : !property.computed && property.key.type === "Identifier"
              ? property.key.name
              : undefined;
        if (key !== undefined) stack.push({ node: property.value, path: `${path}.${key}` });
      }
    }
    return undefined;
  };
  return {
    exact: (node) => pathOf(node, 0),
    of(node, withObjects) {
      const at = bare(node);
      const out: string[] = [];
      const path = pathOf(at, 0);
      if (path !== undefined) out.push(path);
      if (at.type === "Identifier") {
        for (const object of withObjects) {
          const owner = pathOf(object, 0);
          if (owner !== undefined) out.push(ownPath(`${owner}.${at.name}`));
        }
      } else if (at.type === "MemberExpression") {
        const name = nameOf(at);
        const object = bare(at.object);
        const owner = object.type === "MemberExpression" ? nameOf(object) : undefined;
        if (name !== undefined && GETTER_OWNERS.has(name)) out.push(name);
        if (name !== undefined && owner !== undefined && GETTER_OWNERS.has(owner)) out.push(`${owner}.${name}`);
      }
      return out;
    },
    ownFunction: (node) => isScriptFunction(bare(node), scopes),
    name: nameOf,
  };
}

/** The reflective getter `callee` may name (`Reflect.get`, a descriptor's getter). */
function getterName(callee: AnyNode, paths: GlobalPaths, withObjects: readonly AnyNode[]): string | undefined {
  return paths.of(callee, withObjects).find(isGetter);
}

/** The arguments an `.apply` or `Reflect.apply` passes in `list`: its elements, or `list` for the object and the key when it is no array literal. */
const listOf = (list: AnyNode | undefined): ReadonlyArray<AnyNode | null> => (list?.type === "ArrayExpression" ? list.elements : list ? [list, list] : []);

/**
 * The object and key a call reads by reflection (FIX-112): `Reflect.get(o, k)`, or a
 * property descriptor of `o` at `k`, whose `value` is the member, also run by `.call`, `.apply`,
 * `Reflect.apply` or bound by `.bind` and called at once; undefined for any other call. An argument
 * the analyzer cannot read (a spread, an argument list of no array literal) stands for the object
 * and the key it may hold, which it then cannot tell.
 */
function reflectedRead(node: AnyNode, paths: GlobalPaths, withObjects: readonly AnyNode[]): { object: AnyNode; key: AnyNode; descriptor: boolean } | undefined {
  if (node.type !== "CallExpression") return undefined;
  const callee = bare(node.callee);
  let getter = getterName(callee, paths, withObjects);
  let args: ReadonlyArray<AnyNode | null> = node.arguments;
  if (getter === undefined) {
    const run = callee.type === "MemberExpression" ? paths.name(callee) : undefined;
    const ran = callee.type === "MemberExpression" && (run === "call" || run === "apply") ? getterName(bare(callee.object), paths, withObjects) : undefined;
    if (ran !== undefined) {
      getter = ran;
      args = run === "call" ? node.arguments.slice(1) : listOf(node.arguments[1]);
    } else if (node.arguments[0] && paths.exact(callee) === "Reflect.apply") {
      // `Reflect.apply(Reflect.get, t, [o, k])`.
      getter = getterName(bare(node.arguments[0]), paths, withObjects);
      args = listOf(node.arguments[2]);
    } else if (callee.type === "CallExpression") {
      // `Reflect.get.bind(t, o)(k)`: the bound arguments, then the call's.
      const bind = bare(callee.callee);
      const bound = bind.type === "MemberExpression" && paths.name(bind) === "bind" ? getterName(bare(bind.object), paths, withObjects) : undefined;
      if (bound !== undefined) {
        getter = bound;
        args = [...callee.arguments.slice(1), ...node.arguments];
      } else if (node.arguments.length >= 2 && !paths.ownFunction(callee.callee)) {
        // A function a call returns, from code the analyzer may not see (`lib.getter()(gs, k)`),
        // given an object and a name: read as a getter (FIX-112). The script's own function is
        // walked, and a getter it returns is read where it stands.
        getter = "Reflect.get";
      }
    }
  }
  if (getter === undefined) return undefined;
  const descriptor = DESCRIPTOR_GETTERS.has(getter);
  const [object, key] = args;
  if (!object) return undefined;
  if (object.type === "SpreadElement") return { object, key: object, descriptor };
  return key ? { object, key, descriptor } : undefined;
}

/**
 * The member `node` reads by reflection, where it stands: `Reflect.get(o, k)` itself, or a
 * descriptor's `.value` (the descriptor itself when the script reads it otherwise, fail closed).
 */
function reflectedAnchor(
  node: AnyNode,
  parent: AnyNode | undefined,
  paths: GlobalPaths,
  withObjects: readonly AnyNode[],
): { object: AnyNode; key: AnyNode } | undefined {
  if (node.type === "CallExpression") {
    const read = reflectedRead(node, paths, withObjects);
    if (read?.descriptor && parent?.type === "MemberExpression" && bare(parent.object) === node && paths.name(parent) === "value") return undefined;
    return read;
  }
  if (node.type !== "MemberExpression" || paths.name(node) !== "value") return undefined;
  const read = reflectedRead(bare(node.object), paths, withObjects);
  return read?.descriptor ? read : undefined;
}

/** Whether `pattern` destructures only names the view follows, each bound by that one write. */
function patternFollowed(pattern: AnyNode, paths: GlobalPaths): boolean {
  if (pattern.type !== "ObjectPattern") return false;
  return pattern.properties.every((property) => {
    if (property.type !== "Property" || (property.computed && property.key.type !== "Literal")) return false;
    const value = property.value.type === "AssignmentPattern" ? property.value.left : property.value;
    return value.type === "Identifier" && paths.exact(value) !== undefined;
  });
}

/** The enclosing expressions `followed` climbs, and the ancestors a member read by reflection is copied into; past them the view reads a member by a name it cannot resolve, which fails closed. */
const MAX_CLIMB = 64;

/**
 * Whether the view reads what the reflective getter or getter owner `node` reads, where it stands
 * (FIX-112): called (directly, through `.call`, `.apply` or `Reflect.apply`, or bound
 * and called at once), an owner's member read by a name the view resolves, a local alias or
 * destructuring the view follows, or a test, comparison or `typeof` that hands nothing on. Anywhere
 * else (an argument, an array or object, a return, a branch of `?:` or `||`, a sequence, a member by
 * a name the values do not fold to one string, past MAX_CLIMB enclosing expressions) the script
 * may call it where the analyzer does not see the call.
 */
function followed(node: AnyNode, ancestors: readonly AnyNode[], owner: boolean, paths: GlobalPaths): boolean {
  let child: AnyNode = node;
  let mixed = false;
  for (let i = ancestors.length - 1; i >= 0; i--) {
    if (ancestors.length - i > MAX_CLIMB) return false;
    const p = ancestors[i]!;
    switch (p.type) {
      case "ParenthesizedExpression":
      case "ChainExpression":
        child = p;
        continue;
      case "SequenceExpression":
        if (p.expressions[p.expressions.length - 1] !== child) return true;
        mixed = true;
        child = p;
        continue;
      case "LogicalExpression":
        mixed = true;
        child = p;
        continue;
      case "ConditionalExpression":
        if (p.test === child) return true;
        mixed = true;
        child = p;
        continue;
      case "UnaryExpression":
      case "BinaryExpression":
      case "ExpressionStatement":
      case "TemplateLiteral":
      case "IfStatement":
      case "WhileStatement":
      case "DoWhileStatement":
      case "ForStatement":
      case "SwitchStatement":
      case "SwitchCase":
        return true;
      case "CallExpression":
        if (mixed) return false;
        return p.callee === child || (p.arguments[0] === child && paths.exact(p.callee) === "Reflect.apply");
      case "NewExpression":
        return !mixed && p.callee === child;
      case "TaggedTemplateExpression":
        return !mixed && p.tag === child;
      case "MemberExpression": {
        if (p.object !== child) return true;
        if (mixed) return false;
        const name = paths.name(p);
        if (name === undefined) return false;
        if (owner || name !== "bind") return true;
        const bound = ancestors[i - 1];
        const outer = ancestors[i - 2];
        return bound?.type === "CallExpression" && bound.callee === p && outer?.type === "CallExpression" && outer.callee === bound;
      }
      case "VariableDeclarator":
        if (mixed || p.init !== child) return false;
        return p.id.type === "Identifier" ? paths.exact(p.id) !== undefined : owner && patternFollowed(p.id, paths);
      case "AssignmentExpression":
        if (p.right !== child) return true;
        if (mixed || p.operator !== "=") return false;
        return p.left.type === "Identifier" ? paths.exact(p.left) !== undefined : owner && patternFollowed(p.left, paths);
      case "WithStatement":
        return !mixed && owner && p.object === child;
      default:
        return false;
    }
  }
  return false;
}

/** The longest list a copy of a node copies; a longer one is viewed with its one item replaced, so that a read in a long list costs no copy of it. */
const SHORT_LIST = 32;

/** A shallow copy of `node` whose child under `key` (at `index` when that holds a list) is `replacement`. */
function withChild(node: AnyNode, key: string, index: number, replacement: AnyNode): AnyNode {
  const copy: Record<string, unknown> = { ...(node as unknown as Record<string, unknown>) };
  const value = copy[key];
  if (index < 0 || !Array.isArray(value)) copy[key] = replacement;
  else if (value.length <= SHORT_LIST) copy[key] = value.map((item, i) => (i === index ? replacement : item));
  else {
    const at = String(index);
    copy[key] = new Proxy(value, { get: (target, property, receiver) => (property === at ? replacement : Reflect.get(target, property, receiver)) });
  }
  return copy as unknown as AnyNode;
}

export interface WalkOptions {
  /** Passed through to the rules, for snippets. */
  source?: Source;
  /** A scope analysis already computed for `program`. */
  scopes?: ScopeAnalysis;
  /** The script is sent without the wrapper (`--raw`), or runs where none is: the values put every call of its helpers in doubt (FIX-141). */
  raw?: boolean;
}

export interface WalkResult {
  scopes: ScopeAnalysis;
  values: Values;
  findings: Finding[];
}

type AnyHandler = (node: AnyNode, ctx: WalkContext) => void;

const partsOf = (rule: WalkRule): readonly WalkRule[] => rule.parts?.flatMap(partsOf) ?? [rule];

export function walk(program: Program, given: readonly WalkRule[], options: WalkOptions = {}): WalkResult {
  const rules = given.flatMap(partsOf);
  const scopes = options.scopes ?? analyzeScopes(program);
  const values = createValues(scopes, { raw: options.raw === true });
  const findings: Finding[] = [];
  const factTable = new Map<Binding, Map<string, unknown[]>>();

  const handlers = (phase: "enter" | "leave"): Map<string, AnyHandler[]> => {
    const table = new Map<string, AnyHandler[]>();
    for (const rule of rules) {
      for (const [type, handler] of Object.entries(rule[phase] ?? {})) {
        if (!handler) continue;
        const list = table.get(type) ?? [];
        list.push(handler as AnyHandler);
        table.set(type, list);
      }
    }
    return table;
  };
  const enterHandlers = handlers("enter");
  const leaveHandlers = handlers("leave");
  const reflectedHandlers = new Map<string, AnyHandler[]>();
  for (const rule of rules) {
    const own = rule.reflected === true ? rule.enter : rule.reflected || undefined;
    for (const [type, handler] of Object.entries(own ?? {})) {
      if (!handler) continue;
      const list = reflectedHandlers.get(type) ?? [];
      list.push(handler as AnyHandler);
      reflectedHandlers.set(type, list);
    }
  }

  const facts = (binding: Binding, key: string): readonly unknown[] => factTable.get(binding)?.get(key) ?? [];
  const report = (finding: Finding): void => {
    findings.push(finding);
  };

  const scopeStack: Scope[] = [scopes.program];
  const loops: LoopFrame[] = [];
  const ancestors: AnyNode[] = [];
  /** The key each ancestor has in the one before it, and its index there when that is a list (else -1). */
  const ancestorKeys: string[] = [];
  const ancestorIndexes: number[] = [];
  const fnStack: Array<{ node: FunctionNode | Program; scope: Scope; inReturn: boolean }> = [{ node: program, scope: scopes.program, inReturn: false }];
  let currentKey = "";
  // A rule may keep what it reads of the state, so it gets a copy: one for all the rules that ask at the same node.
  let loopsCopy: readonly LoopFrame[] | undefined;
  let ancestorsCopy: readonly AnyNode[] | undefined;
  let fnCopy: FunctionFrame | undefined;

  const ctx: WalkContext = {
    program,
    source: options.source,
    scopes,
    values,
    get scope() {
      return scopeStack[scopeStack.length - 1]!;
    },
    get loops() {
      return (loopsCopy ??= loops.slice());
    },
    get loop() {
      return loops[loops.length - 1];
    },
    get fn() {
      return (fnCopy ??= { ...fnStack[fnStack.length - 1]! });
    },
    get inReturn() {
      return fnStack[fnStack.length - 1]!.inReturn;
    },
    get ancestors() {
      return (ancestorsCopy ??= ancestors.slice());
    },
    get parent() {
      return ancestors[ancestors.length - 1];
    },
    get key() {
      return currentKey;
    },
    binding: (id) => scopes.resolve(id),
    valueOf: (expr) => values.valueOf(expr),
    addFact(binding, key, fact) {
      let byKey = factTable.get(binding);
      if (!byKey) factTable.set(binding, (byKey = new Map()));
      const list = byKey.get(key) ?? [];
      list.push(fact);
      byKey.set(key, list);
    },
    facts,
    report,
  };

  const dispatch = (table: Map<string, AnyHandler[]>, node: AnyNode, key: string): void => {
    const list = table.get(node.type);
    if (!list) return;
    currentKey = key;
    loopsCopy = ancestorsCopy = fnCopy = undefined;
    for (const handler of list) handler(node, ctx);
  };

  /** The objects of the `with` statements around the node. */
  const withObjects: AnyNode[] = [];
  const paths = globalPaths(scopes, values);
  /** The names that declare or write a variable, which hand no value on. */
  let written: Set<AnyNode> | undefined;
  const writes = (): Set<AnyNode> => {
    if (written) return written;
    written = new Set();
    for (const binding of scopes.bindings) {
      for (const id of binding.declarations) written.add(id);
      for (const definition of binding.definitions) written.add(definition.target);
    }
    return written;
  };
  /**
   * A member read by reflection, for the rules that ask (FIX-112): the enter handlers
   * see the member `o[k]` where the read stands, in a copy of the expressions around it up to their
   * statement (not past a function), and a call of it as a call of `o[k]`.
   */
  const visitReflected = (node: AnyNode, key: string, index: number): void => {
    const read = reflectedAnchor(node, ancestors[ancestors.length - 1], paths, withObjects);
    if (read) readReflected(node, read, key, index);
    const handed = read ? undefined : enumerated(node);
    if (handed) handOut(node, handed);
  };
  /** A value the analyzer cannot tell, standing for `node`. */
  const unknownOf = (node: AnyNode): AnyNode =>
    ({ type: "SpreadElement", argument: node, start: node.start, end: node.end, ...(node.loc ? { loc: node.loc } : {}) }) as unknown as AnyNode;
  /**
   * `Object.values(o)` or `Object.entries(o)` of anything but data (a global, an alias of one, a
   * platform object, a parameter, a value from code the analyzer does not see): its members, by names
   * the analyzer cannot tell (FIX-112), handed out where the script may call them.
   */
  const enumerated = (node: AnyNode): { object: AnyNode; key: AnyNode } | undefined => {
    if (node.type !== "CallExpression" || !paths.of(node.callee, withObjects).some((path) => ENUMERATORS.has(path))) return undefined;
    const object = node.arguments[0];
    if (!object || object.type === "SpreadElement") return undefined;
    return dataValue(object, 0) ? undefined : { object, key: unknownOf(node) };
  };
  /**
   * Data no global can be behind: a literal or a string, `JSON.parse`'s result, or a variable every
   * write of which is one, within MAX_ALIAS_LINKS variables (FIX-112).
   */
  const dataValue = (node: AnyNode, depth: number): boolean => {
    const at = bare(node);
    if (paths.exact(at) !== undefined && at.type !== "CallExpression") return false;
    if (values.valueOf(at).every((value) => value.kind === "Plain" || value.kind === "Str")) return true;
    if (at.type === "CallExpression") return paths.exact(at.callee) === "JSON.parse";
    if (at.type !== "Identifier" || depth >= MAX_ALIAS_LINKS) return false;
    const binding = scopes.resolve(at);
    return (
      binding !== undefined &&
      binding.definitions.length > 0 &&
      binding.definitions.every((d) => (d.kind === "init" || d.kind === "assign") && d.value !== undefined && dataValue(d.value, depth + 1))
    );
  };
  /**
   * Members handed out by names the analyzer cannot tell (FIX-112): the enter handlers see each as
   * a call of `o[k]` in a statement of its own where the enumeration stands, as the script may call
   * any of them wherever they go.
   */
  const handOut = (node: AnyNode, read: { object: AnyNode; key: AnyNode }): void => {
    const where = { start: node.start, end: node.end, ...(node.loc ? { loc: node.loc } : {}) };
    const member = {
      type: "MemberExpression",
      object: read.object,
      property: read.key,
      computed: true,
      optional: false,
      ...where,
    } as unknown as MemberExpression;
    const call = { type: "CallExpression", callee: member, arguments: [], optional: false, ...where } as unknown as AnyNode;
    const statement = { type: "ExpressionStatement", expression: call, ...where } as unknown as AnyNode;
    const base = ancestors.length;
    viewed(
      member,
      base + 2,
      "callee",
      (i) => (i < base ? ancestors[i]! : i === base ? statement : call),
      () => [...ancestors, statement, call],
    );
    viewed(
      call,
      base + 1,
      "expression",
      (i) => (i < base ? ancestors[i]! : statement),
      () => [...ancestors, statement, call],
    );
  };
  /**
   * The reflected handlers of `n`, at `depth` in a view of the ancestors (`nodeAt`), with one copy of
   * the view for all the handlers that ask, made only when one does, as `ctx.ancestors` is (FIX-138);
   * the rest of the state is the walk's where the view stands.
   */
  const viewed = (n: AnyNode, depth: number, k: string, nodeAt: (i: number) => AnyNode, all: () => readonly AnyNode[]): void => {
    const list = reflectedHandlers.get(n.type);
    if (!list) return;
    loopsCopy = ancestorsCopy = fnCopy = undefined;
    let copy: readonly AnyNode[] | undefined;
    const at = Object.create(ctx, {
      ancestors: { get: () => (copy ??= all().slice(0, depth)) },
      parent: { get: () => (depth > 0 ? nodeAt(depth - 1) : undefined) },
      key: { get: () => k },
    }) as WalkContext;
    for (const handler of list) handler(n, at);
  };
  /**
   * A reflective getter or its owner held where the view does not read what it reads (an argument,
   * an array, a return, a branch): a read of a member the analyzer cannot name, of a value it cannot
   * type, where it stands (FIX-112).
   */
  const visitHeld = (node: AnyNode, key: string, index: number): void => {
    if (node.type === "Identifier") {
      if (!isVariableName(ancestors[ancestors.length - 1], key) || writes().has(node)) return;
    } else if (node.type !== "MemberExpression" || !GETTER_NAMES.has(paths.name(node) ?? "")) return;
    const found = paths.of(node, withObjects);
    const getter = found.some(isGetter);
    if (!getter && !found.some((path) => GETTER_OWNERS.has(path))) return;
    if (followed(node, ancestors, !getter, paths)) return;
    const unknown = unknownOf(node);
    readReflected(node, { object: unknown, key: unknown }, key, index);
  };
  const readReflected = (node: AnyNode, given: { object: AnyNode; key: AnyNode }, key: string, index: number): void => {
    // The read is copied into the expressions around it up to its statement; past MAX_CLIMB of them
    // it is a member by a name the analyzer cannot resolve, of a value it cannot type (fail closed).
    let reach = 0;
    for (let i = ancestors.length - 1; i >= 0 && reach <= MAX_CLIMB; i--) {
      const ancestor = ancestors[i]!;
      if (isFunction(ancestor) || ancestor.type === "Program") break;
      reach++;
      if (/Statement$|Declaration$/.test(ancestor.type)) break;
    }
    const read = reach > MAX_CLIMB ? { object: unknownOf(node), key: unknownOf(node) } : given;
    const member = {
      type: "MemberExpression",
      object: read.object,
      property: read.key,
      computed: true,
      optional: false,
      start: node.start,
      end: node.end,
      ...(node.loc ? { loc: node.loc } : {}),
    } as unknown as MemberExpression;
    // The ancestors up to the statement, MAX_CLIMB at most, copied with the read in place:
    // `copies[j]` stands for `ancestors[first + j]`; the ones above are the walk's own.
    const depth = ancestors.length;
    const copies: AnyNode[] = [];
    let first = depth;
    let childKey = key;
    let childIndex = index;
    let replacement: AnyNode = member;
    for (let i = depth - 1; i >= 0 && depth - i <= MAX_CLIMB; i--) {
      const ancestor = ancestors[i]!;
      if (isFunction(ancestor) || ancestor.type === "Program") break;
      replacement = withChild(ancestor, childKey, childIndex, replacement);
      copies.push(replacement);
      first = i;
      childKey = ancestorKeys[i]!;
      childIndex = ancestorIndexes[i]!;
      if (/Statement$|Declaration$/.test(ancestor.type)) break;
    }
    copies.reverse();
    const nodeAt = (i: number): AnyNode => (i >= first ? copies[i - first]! : ancestors[i]!);
    let all: AnyNode[] | undefined;
    const allOf = (): readonly AnyNode[] => (all ??= [...ancestors.slice(0, first), ...copies]);
    viewed(member, depth, key, nodeAt, allOf);
    // Called: directly, by `new`, as a tag, or through `.call`, `.apply` or `.bind`.
    const calls = (outer: AnyNode | undefined, inner: AnyNode): boolean =>
      ((outer?.type === "CallExpression" || outer?.type === "NewExpression") && outer.callee === inner) ||
      (outer?.type === "TaggedTemplateExpression" && outer.tag === inner);
    const parent = depth > 0 ? nodeAt(depth - 1) : undefined;
    if (calls(parent, member)) viewed(parent!, depth - 1, ancestorKeys[depth - 1]!, nodeAt, allOf);
    else if (parent?.type === "MemberExpression" && parent.object === member && RUN_METHODS.has(paths.name(parent) ?? "")) {
      const grand = depth > 1 ? nodeAt(depth - 2) : undefined;
      if (calls(grand, parent)) viewed(grand!, depth - 2, ancestorKeys[depth - 2]!, nodeAt, allOf);
    }
  };

  /** `listIndex`: where the node stands in its parent's list under `key`, else -1. */
  const visit = (node: AnyNode, key: string, listIndex: number): void => {
    dispatch(enterHandlers, node, key);
    if (reflectedHandlers.size > 0 && (node.type === "CallExpression" || node.type === "MemberExpression")) visitReflected(node, key, listIndex);
    if (reflectedHandlers.size > 0 && (node.type === "Identifier" || node.type === "MemberExpression")) visitHeld(node, key, listIndex);
    if (node.type === "Identifier" || node.type === "Literal") {
      dispatch(leaveHandlers, node, key);
      return;
    }
    if (node.type === "WithStatement") withObjects.push(node.object);
    const scope = node.type === "Program" ? undefined : scopes.scopeOf(node);
    if (scope) scopeStack.push(scope);
    if (isFunction(node)) fnStack.push({ node, scope: scope ?? ctx.scope, inReturn: false });
    ancestors.push(node);
    ancestorKeys.push(key);
    ancestorIndexes.push(listIndex);

    const children = childrenOf(node);
    // Where each child stands in its list, counted per key (template parts interleave).
    let listed: Map<string, number> | undefined;
    // The loop frame covers only the parts that run once per iteration.
    const loopStart = isLoop(node) ? firstRepeatedChild(node, children) : -1;
    let inLoop = false;
    for (let index = 0; index < children.length; index++) {
      const child = children[index]!;
      if (index === loopStart) {
        loops.push(describeLoop(node as LoopNode, scopes, fnStack[fnStack.length - 1]!));
        inLoop = true;
      }
      const fn = fnStack[fnStack.length - 1]!;
      const returned = node.type === "ReturnStatement" && child.key === "argument" && !fn.inReturn;
      if (returned) fn.inReturn = true;
      const list = (node as unknown as Record<string, unknown>)[child.key];
      let at = -1;
      if (Array.isArray(list)) {
        listed ??= new Map();
        const next = listed.get(child.key) ?? 0;
        at = list[next] === child.node ? next : list.indexOf(child.node, next);
        listed.set(child.key, at + 1);
      }
      visit(child.node, child.key, at);
      if (returned) fn.inReturn = false;
    }
    if (inLoop) loops.pop();

    ancestors.pop();
    ancestorKeys.pop();
    ancestorIndexes.pop();
    if (node.type === "WithStatement") withObjects.pop();
    if (isFunction(node)) fnStack.pop();
    if (scope) scopeStack.pop();
    dispatch(leaveHandlers, node, key);
  };
  visit(program, "", -1);

  const finishContext: FinishContext = {
    program,
    source: options.source,
    scopes,
    values,
    valueOf: (expr) => values.valueOf(expr),
    facts,
    bindingsWithFacts: (key) => scopes.bindings.filter((binding) => facts(binding, key).length > 0),
    report,
  };
  for (const rule of rules) rule.finish?.(finishContext);

  return { scopes, values, findings };
}

/** The views of a walk's contexts that read the values past a helper's doubt, one for each context. */
const likelyViews = new WeakMap<object, object>();

/** The same where a check is called on a record whose check vouches for nothing (values.ts `orAnythingHanded`). */
const checkViews = new WeakMap<object, object>();

/** `ctx` with the doubt of a helper's call read as FIX-142's record or anything (values.ts `orAnything`; `check`: `orAnythingHanded`). */
function likelyView<C extends WalkContext | FinishContext>(ctx: C, check = false): C {
  const views = check ? checkViews : likelyViews;
  const read = check ? orAnythingHanded : orAnything;
  let view = views.get(ctx) as C | undefined;
  if (!view) {
    const values: Values = {
      ...ctx.values,
      valueOf: (expr) => read(ctx.values.valueOf(expr)),
      bindingValue: (binding) => read(ctx.values.bindingValue(binding)),
    };
    view = Object.create(ctx, { values: { value: values }, valueOf: { value: values.valueOf } }) as C;
    views.set(ctx, view);
  }
  return view;
}

/** The checks of a record that exempt its table or a field from a finding (kb.ts, FIX-123). */
const RECORD_CHECKS: ReadonlySet<string> = new Set(["isValid", "isValidField"]);

/** True for a call of a record's check, also by a name the values resolve. */
function isRecordCheck(node: AnyNode, { values }: WalkContext): boolean {
  if (node.type !== "CallExpression") return false;
  const callee = unwrap(node.callee);
  if (callee.type !== "MemberExpression") return false;
  return RECORD_CHECKS.has(staticPropertyName(callee) ?? (callee.computed ? (values.stringOf(callee.property) ?? "") : ""));
}

/**
 * `rule`, and the rules it is made of, reading the doubt of a helper's call as FIX-142's "a record or
 * anything": for a rule that judges such a record, its findings as where the helper is the
 * wrapper's, and lets no check of it vouch for anything (FIX-141). A check of a declared alias's
 * record vouches for nothing either where the script hands `A4S` out through an undeclared name; the
 * rule reads that record at every other place as it reads one it relies on (FIX-227).
 */
export function readsLikely(rule: WalkRule): WalkRule {
  const wrap = (handlers: Handlers): Handlers =>
    Object.fromEntries(
      Object.entries(handlers).map(([type, handler]) => [
        type,
        handler && ((node: never, ctx: WalkContext) => (handler as AnyHandler)(node, likelyView(ctx, isRecordCheck(node, ctx)))),
      ]),
    ) as Handlers;
  const { enter, leave, finish, parts, reflected } = rule;
  return {
    ...rule,
    ...(enter ? { enter: wrap(enter) } : {}),
    ...(leave ? { leave: wrap(leave) } : {}),
    ...(reflected && reflected !== true ? { reflected: wrap(reflected) } : {}),
    ...(finish ? { finish: (ctx: FinishContext) => finish(likelyView(ctx)) } : {}),
    ...(parts ? { parts: parts.map(readsLikely) } : {}),
  };
}

// Index of the first child that runs on every iteration; -1 when none does.
function firstRepeatedChild(node: LoopNode, children: ReadonlyArray<{ key: string }>): number {
  const once = node.type === "ForStatement" ? ["init"] : node.type === "ForInStatement" || node.type === "ForOfStatement" ? ["left", "right"] : [];
  return children.findIndex((child) => !once.includes(child.key));
}

const LOOP_KINDS: Record<LoopNode["type"], LoopKind> = {
  ForStatement: "for",
  ForInStatement: "for-in",
  ForOfStatement: "for-of",
  WhileStatement: "while",
  DoWhileStatement: "do-while",
};

const COMPARISONS = new Set(["<", "<=", ">", ">=", "!=", "!=="]);
const FLIPPED: Record<string, string> = { "<": ">", "<=": ">=", ">": "<", ">=": "<=", "!=": "!=", "!==": "!==" };

/** The loop frame of a loop node: its kind, driver binding and literal bounds. */
export function describeLoop(node: LoopNode, scopes: ScopeAnalysis, fn: FunctionFrame): LoopFrame {
  const kind = LOOP_KINDS[node.type];
  const frame = { kind, node, fn: { node: fn.node, scope: fn.scope, inReturn: fn.inReturn } };

  if (node.type === "ForInStatement" || node.type === "ForOfStatement") {
    const left = node.left.type === "VariableDeclaration" ? node.left.declarations[0]?.id : node.left;
    const driver = left?.type === "Identifier" ? scopes.resolve(left) : undefined;
    return driver ? { ...frame, driver, driverRole: "element" } : frame;
  }

  const test = node.test ?? undefined;
  const iterator = test ? iteratorDriver(test, scopes) : undefined;
  if (iterator) return { ...frame, ...iterator, driverRole: "iterator" };

  const counter = counterOf(node, scopes);
  if (!counter) return frame;
  const bounds = node.type === "ForStatement" ? boundsOf(node, counter) : undefined;
  return bounds ? { ...frame, driver: counter.binding, driverRole: "counter", bounds } : { ...frame, driver: counter.binding, driverRole: "counter" };
}

// `while (gr.next())`, `for (; it.hasNext(); )`: the receiver drives the loop.
function iteratorDriver(test: Expression, scopes: ScopeAnalysis): { driver: Binding; driverMethod: string } | undefined {
  if (test.type !== "CallExpression" || test.callee.type !== "MemberExpression" || test.callee.computed) return undefined;
  const { object, property } = test.callee;
  if (object.type !== "Identifier" || property.type !== "Identifier") return undefined;
  const driver = scopes.resolve(object);
  return driver ? { driver, driverMethod: property.name } : undefined;
}

interface Counter {
  binding: Binding;
  /** The writing node of the initializer, if the loop head has one. */
  init?: AnyNode;
  start?: number;
}

function counterOf(node: LoopNode, scopes: ScopeAnalysis): Counter | undefined {
  let init: Counter | undefined;
  if (node.type === "ForStatement" && node.init) {
    if (node.init.type === "VariableDeclaration" && node.init.declarations.length >= 1) {
      const declarator = node.init.declarations[0]!;
      const binding = declarator.id.type === "Identifier" ? scopes.resolve(declarator.id) : undefined;
      if (binding) init = { binding, init: declarator, start: numberOf(declarator.init) };
    } else if (node.init.type === "AssignmentExpression" && node.init.operator === "=" && node.init.left.type === "Identifier") {
      const binding = scopes.resolve(node.init.left);
      if (binding) init = { binding, init: node.init, start: numberOf(node.init.right) };
    }
  }
  const test = "test" in node ? node.test : undefined;
  const compared = test ? comparedIdentifiers(test) : [];
  if (init) return compared.some((id) => scopes.resolve(id) === init.binding) || compared.length === 0 ? init : undefined;
  for (const id of compared) {
    const binding = scopes.resolve(id);
    if (binding) return { binding };
  }
  return undefined;
}

function comparedIdentifiers(test: Expression): Identifier[] {
  if (test.type !== "BinaryExpression" || !COMPARISONS.has(test.operator)) return [];
  return [test.left, test.right].filter((side): side is Identifier => side.type === "Identifier");
}

function numberOf(expr: AnyNode | null | undefined): number | undefined {
  if (!expr) return undefined;
  if (expr.type === "Literal" && typeof expr.value === "number") return expr.value;
  if (expr.type === "UnaryExpression" && (expr.operator === "-" || expr.operator === "+")) {
    const value = numberOf(expr.argument);
    return value === undefined ? undefined : expr.operator === "-" ? -value : value;
  }
  return undefined;
}

function boundsOf(node: NodeOf<"ForStatement">, counter: Counter): LoopBounds | undefined {
  const { binding, start } = counter;
  if (start === undefined || !node.test || node.test.type !== "BinaryExpression" || !node.update) return undefined;
  const { left, right } = node.test;
  let operator: string = node.test.operator;
  let end: number | undefined;
  if (left.type === "Identifier" && binding.references.includes(left)) end = numberOf(right);
  else if (right.type === "Identifier" && binding.references.includes(right)) {
    end = numberOf(left);
    operator = FLIPPED[operator] ?? operator;
  }
  if (end === undefined) return undefined;

  const step = stepOf(node.update, binding);
  if (step === undefined || step === 0) return undefined;
  // The counter must be written only by the loop head.
  const body = node.body;
  if (binding.definitions.some((d) => d.node.start >= body.start && d.node.end <= body.end)) return undefined;

  let iterations: number | undefined;
  if (step > 0 && operator === "<") iterations = end > start ? Math.ceil((end - start) / step) : 0;
  else if (step > 0 && operator === "<=") iterations = end >= start ? Math.floor((end - start) / step) + 1 : 0;
  else if (step < 0 && operator === ">") iterations = start > end ? Math.ceil((start - end) / -step) : 0;
  else if (step < 0 && operator === ">=") iterations = start >= end ? Math.floor((start - end) / -step) + 1 : 0;
  if (iterations === undefined || !Number.isFinite(iterations)) return undefined;
  return { start, end, inclusive: operator === "<=" || operator === ">=", step, iterations };
}

function stepOf(update: Expression, binding: Binding): number | undefined {
  const target = (id: AnyNode): boolean => id.type === "Identifier" && binding.references.includes(id);
  if (update.type === "UpdateExpression" && target(update.argument)) return update.operator === "++" ? 1 : -1;
  if (update.type === "AssignmentExpression" && target(update.left)) {
    const amount = numberOf(update.right);
    if (amount === undefined) return undefined;
    if (update.operator === "+=") return amount;
    if (update.operator === "-=") return -amount;
  }
  return undefined;
}
