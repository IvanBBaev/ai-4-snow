// The single rule walk (reviews/07 §5.1). Pure: no I/O.
//
// Rules subscribe to node types and share one walk over the AST. The walk keeps the
// scope stack, the loop stack, the current function and whether the node is inside a
// returned expression. Two-phase rules record facts per binding during the walk and
// evaluate them in their `finish` hook, which runs once after the walk.

import type { AnyNode, Expression, Identifier, Program } from "../../vendor/acorn/acorn.mjs";
import { childrenOf, isFunction, isLoop, type FunctionNode, type LoopNode, type NodeOf, type NodeType } from "./ast.js";
import { analyzeScopes, type Binding, type Scope, type ScopeAnalysis } from "./scope.js";
import type { Source } from "./source.js";
import type { Finding } from "./types.js";
import { createValues, type ValueSet, type Values } from "./values.js";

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
}

export interface WalkOptions {
  /** Passed through to the rules, for snippets. */
  source?: Source;
  /** A scope analysis already computed for `program`. */
  scopes?: ScopeAnalysis;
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
  const values = createValues(scopes);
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

  const facts = (binding: Binding, key: string): readonly unknown[] => factTable.get(binding)?.get(key) ?? [];
  const report = (finding: Finding): void => {
    findings.push(finding);
  };

  const scopeStack: Scope[] = [scopes.program];
  const loops: LoopFrame[] = [];
  const ancestors: AnyNode[] = [];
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

  const visit = (node: AnyNode, key: string): void => {
    dispatch(enterHandlers, node, key);
    if (node.type === "Identifier" || node.type === "Literal") {
      dispatch(leaveHandlers, node, key);
      return;
    }
    const scope = node.type === "Program" ? undefined : scopes.scopeOf(node);
    if (scope) scopeStack.push(scope);
    if (isFunction(node)) fnStack.push({ node, scope: scope ?? ctx.scope, inReturn: false });
    ancestors.push(node);

    const children = childrenOf(node);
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
      visit(child.node, child.key);
      if (returned) fn.inReturn = false;
    }
    if (inLoop) loops.pop();

    ancestors.pop();
    if (isFunction(node)) fnStack.pop();
    if (scope) scopeStack.pop();
    dispatch(leaveHandlers, node, key);
  };
  visit(program, "");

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
