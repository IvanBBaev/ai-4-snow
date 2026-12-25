// Scope analysis of a parsed script (reviews/07 §5.1): the binding table. Pure: no I/O.
//
// Two passes over the AST, before the rule walk: the first creates the scopes and
// declares every binding (so `var` and function declarations are hoisted), the second
// resolves every identifier and records each write to a binding. Values are
// flow-insensitive (values.ts), so a binding's definitions must all be known before
// any rule asks for a value.
//
// Scopes: the global scope (implicit globals only), the program scope (the script is
// the body of the wrapper's function), one scope per function, per catch clause, and
// per block, `for` head and `switch` (for `let`, `const` and `class`). `var` and
// function declarations bind in the nearest function scope.

import type { AnyNode, CallExpression, Expression, Identifier, Program } from "../../vendor/acorn/acorn.mjs";
import { childrenOf, isFunction, isVariableName, patternIdentifiers, staticPropertyName } from "./ast.js";

export type ScopeKind = "global" | "program" | "function" | "catch" | "block";

export type BindingKind = "var" | "let" | "const" | "function" | "class" | "param" | "catch" | "implicit";

/**
 * How a definition writes the binding. Only `init` and `assign` carry the written
 * expression; every other kind yields an unknown value.
 */
export type DefinitionKind = "init" | "assign" | "compound" | "update" | "iterate" | "pattern" | "param" | "catch" | "function" | "class";

export interface Definition {
  kind: DefinitionKind;
  /** The identifier that is written. */
  target: Identifier;
  /** The writing node: a declarator, assignment, update, loop, function, class or catch clause. */
  node: AnyNode;
  /** The written expression, for `init` and `assign`. */
  value?: Expression;
  /** The operator of an assignment or update. */
  operator?: string;
}

export interface Binding {
  readonly name: string;
  readonly kind: BindingKind;
  readonly scope: Scope;
  /** The declaring identifiers (`var x; var x;` has two); empty for an implicit global. */
  readonly declarations: Identifier[];
  /** Every write, in source order. A declaration without an initializer is not a write. */
  readonly definitions: Definition[];
  /**
   * The calls that may give the binding's object another prototype or members (B-035): it is the
   * first of two or more arguments of a `setPrototypeOf` or an `assign` (`Object`'s, `Reflect`'s,
   * any receiver's: names are not resolved yet, so this fails closed). The binding's value stays
   * what its definitions say; only the typing of its object (values.ts) reads these.
   */
  readonly reshapes: CallExpression[];
  /** Every identifier that names the binding, declarations included, in source order. */
  readonly references: Identifier[];
}

export interface Scope {
  readonly kind: ScopeKind;
  /** The node that creates the scope; null for the global scope. */
  readonly node: AnyNode | null;
  readonly parent: Scope | null;
  readonly children: Scope[];
  readonly bindings: Map<string, Binding>;
  /** The binding `name` resolves to from this scope, if any. */
  lookup(name: string): Binding | undefined;
}

export interface ScopeAnalysis {
  readonly global: Scope;
  readonly program: Scope;
  /** Every binding, in declaration order (implicit globals last). */
  readonly bindings: readonly Binding[];
  /** Identifiers that name no binding: platform globals such as `gs` and `GlideRecord`. */
  readonly unresolved: readonly Identifier[];
  /** The scope `node` creates, if it creates one. */
  scopeOf(node: AnyNode): Scope | undefined;
  /** The binding an identifier names; undefined for a global or a property key. */
  resolve(id: Identifier): Binding | undefined;
}

/** True when the binding is written exactly once, by its declaration or a single assignment. */
export function isConstant(binding: Binding): boolean {
  if (binding.definitions.length !== 1) return false;
  const kind = binding.definitions[0]!.kind;
  return kind === "init" || kind === "assign" || kind === "function" || kind === "class";
}

/** Asks about a name whose value counts, at the depth of the expression that holds it: false where the answer is no already. */
export type NameTest = (id: Identifier, depth: number) => boolean;

/**
 * Whether an expression is of one kind (a number, no name) whatever the script does: `shape` tells it of an expression
 * at a depth and asks `name` about each variable whose value counts, and a variable is of the kind where every write of
 * it is. One that reaches itself (`i = i + 1`) is where its other writes are; one `follows` refuses, or past `most`
 * variables, is not. What the writes of a variable come to is read once for each depth, so n reads of a variable
 * written n times cost n and not n times n (FIX-329). `shape` must hold only where all it asks does.
 */
export function everyWriteIs(
  scopes: ScopeAnalysis,
  shape: (expr: AnyNode, depth: number, name: NameTest) => boolean,
  { follows, most = Infinity }: { follows: (binding: Binding) => boolean; most?: number },
): (expr: AnyNode) => boolean {
  interface Use {
    readonly binding: Binding;
    readonly depth: number;
    /** The variables its writes ask about, each where it is met first; null where a write is not of the kind. */
    asks?: readonly Use[] | null;
    /** The answer for a read of the variable alone. */
    alone?: boolean;
  }
  const uses = new Map<Binding, Map<number, Use>>();
  const useOf = (binding: Binding, depth: number): Use => {
    let at = uses.get(binding);
    if (!at) uses.set(binding, (at = new Map()));
    let use = at.get(depth);
    if (!use) at.set(depth, (use = { binding, depth }));
    return use;
  };
  /** The variables `ask` asks about, or null where it does not hold. */
  const asked = (ask: (name: NameTest) => boolean): Use[] | null => {
    const met = new Map<Binding, Use>();
    const holds = ask((id, depth) => {
      const binding = scopes.resolve(id);
      if (!binding || !follows(binding)) return false;
      if (!met.has(binding)) met.set(binding, useOf(binding, depth));
      return true;
    });
    return holds ? [...met.values()] : null;
  };
  const isKind = (use: Use, seen: Set<Binding>): boolean => {
    const { binding, depth } = use;
    if (seen.has(binding)) return true;
    if (seen.size >= most) return false;
    seen.add(binding);
    if (use.asks === undefined)
      use.asks = asked((name) =>
        binding.definitions.every((d) => {
          if (d.kind === "update") return true;
          if (d.kind === "compound") return d.operator !== "+=" || (d.node.type === "AssignmentExpression" && shape(d.node.right, depth + 1, name));
          return (d.kind === "init" || d.kind === "assign") && d.value !== undefined && shape(d.value, depth + 1, name);
        }),
      );
    return use.asks !== null && use.asks.every((next) => isKind(next, seen));
  };
  return (expr) => {
    const all = asked((name) => shape(expr, 0, name));
    if (all?.length === 1) return (all[0]!.alone ??= isKind(all[0]!, new Set()));
    const seen = new Set<Binding>();
    return all !== null && all.every((use) => isKind(use, seen));
  };
}

class ScopeImpl implements Scope {
  readonly children: Scope[] = [];
  readonly bindings = new Map<string, Binding>();
  constructor(
    readonly kind: ScopeKind,
    readonly node: AnyNode | null,
    readonly parent: ScopeImpl | null,
  ) {
    parent?.children.push(this);
  }
  lookup(name: string): Binding | undefined {
    for (let scope: ScopeImpl | null = this; scope; scope = scope.parent) {
      const binding = scope.bindings.get(name);
      if (binding) return binding;
    }
    return undefined;
  }
  get functionScope(): ScopeImpl {
    let scope: ScopeImpl = this;
    while (scope.kind !== "function" && scope.kind !== "program" && scope.parent) scope = scope.parent;
    return scope;
  }
}

/** What {@link isScriptFunction} found of each variable: every call of it asks (FIX-329). */
const scriptFunctions = new WeakMap<Binding, boolean>();

/** A function the script defines: the walk sees its body. */
export function isScriptFunction(callee: AnyNode, scopes: ScopeAnalysis): boolean {
  if (callee.type === "FunctionExpression" || callee.type === "ArrowFunctionExpression") return true;
  if (callee.type !== "Identifier") return false;
  const binding = scopes.resolve(callee);
  if (!binding) return false;
  let known = scriptFunctions.get(binding);
  if (known === undefined) {
    known =
      binding.definitions.length > 0 &&
      binding.definitions.every(
        (d) =>
          d.kind === "function" ||
          ((d.kind === "init" || d.kind === "assign") && (d.value?.type === "FunctionExpression" || d.value?.type === "ArrowFunctionExpression")),
      );
    scriptFunctions.set(binding, known);
  }
  return known;
}

/**
 * Whether the text uses the global `name` only to call its methods (`gs.info(…)`): every word
 * `name` in it, in strings and comments too, is followed by `.method(`. A write of it or of a member
 * (`gs.info = f`, `this.gs = o`), or a use that hands it on, is not.
 */
export function onlyCalledIn(text: string, name: string): boolean {
  for (const match of text.matchAll(new RegExp(`(?<![\\w$])${name}(?![\\w$])`, "g"))) {
    if (!/^\s*\.\s*[A-Za-z_$][\w$]*\s*\(/.test(text.slice(match.index + name.length, match.index + name.length + 160))) return false;
  }
  return true;
}

export function analyzeScopes(program: Program): ScopeAnalysis {
  const global = new ScopeImpl("global", null, null);
  const programScope = new ScopeImpl("program", program, global);
  const scopes = new Map<AnyNode, ScopeImpl>([[program, programScope]]);
  const bindings: Binding[] = [];
  const resolved = new Map<Identifier, Binding>();
  const unresolved: Identifier[] = [];
  // Function bodies and catch bodies share the scope of their function or clause.
  const sharedBodies = new Set<AnyNode>();

  const declare = (scope: ScopeImpl, id: Identifier, kind: BindingKind): void => {
    let binding = scope.bindings.get(id.name);
    if (!binding) {
      binding = { name: id.name, kind, scope, declarations: [], definitions: [], reshapes: [], references: [] };
      scope.bindings.set(id.name, binding);
      bindings.push(binding);
    }
    binding.declarations.push(id);
  };

  const open = (kind: ScopeKind, node: AnyNode, parent: ScopeImpl): ScopeImpl => {
    const scope = new ScopeImpl(kind, node, parent);
    scopes.set(node, scope);
    return scope;
  };

  // Pass 1: scopes and declarations.
  const declarePass = (node: AnyNode, scope: ScopeImpl): void => {
    if (node.type === "Identifier" || node.type === "Literal") return;
    let inner = scope;
    if (isFunction(node)) {
      inner = open("function", node, scope);
      if (node.type === "FunctionDeclaration" && node.id) declare(scope.functionScope, node.id, "function");
      if (node.type === "FunctionExpression" && node.id) declare(inner, node.id, "function");
      for (const param of node.params) for (const id of patternIdentifiers(param)) declare(inner, id, "param");
      if (node.body.type === "BlockStatement") sharedBodies.add(node.body);
    } else if (node.type === "CatchClause") {
      inner = open("catch", node, scope);
      for (const id of patternIdentifiers(node.param)) declare(inner, id, "catch");
      sharedBodies.add(node.body);
    } else if (node.type === "StaticBlock") {
      inner = open("function", node, scope);
    } else if (
      (node.type === "BlockStatement" && !sharedBodies.has(node)) ||
      node.type === "ForStatement" ||
      node.type === "ForInStatement" ||
      node.type === "ForOfStatement" ||
      node.type === "SwitchStatement"
    ) {
      inner = open("block", node, scope);
    } else if (node.type === "VariableDeclaration") {
      const target = node.kind === "var" ? scope.functionScope : scope;
      const kind: BindingKind = node.kind === "var" || node.kind === "let" ? node.kind : "const";
      for (const declarator of node.declarations) {
        for (const id of patternIdentifiers(declarator.id)) declare(target, id, kind);
      }
    } else if (node.type === "ClassDeclaration" && node.id) {
      declare(scope, node.id, "class");
    }
    for (const child of childrenOf(node)) declarePass(child.node, inner);
  };
  declarePass(program, programScope);

  // Pass 2: resolve identifiers and record writes.
  const writes: Definition[] = [];
  const reshapes: Array<{ target: Identifier; call: CallExpression }> = [];
  const writeTargets = new Set<Identifier>();
  const write = (definition: Definition): void => {
    writes.push(definition);
    writeTargets.add(definition.target);
  };
  const writePattern = (pattern: Parameters<typeof patternIdentifiers>[0], kind: DefinitionKind, node: AnyNode): void => {
    for (const target of patternIdentifiers(pattern)) write({ kind, target, node });
  };

  const recordWrites = (node: AnyNode): void => {
    switch (node.type) {
      case "VariableDeclarator":
        if (node.id.type === "Identifier") {
          if (node.init) write({ kind: "init", target: node.id, node, value: node.init });
        } else if (node.init) {
          writePattern(node.id, "pattern", node);
        }
        break;
      case "AssignmentExpression":
        if (node.left.type === "Identifier") {
          const logical = node.operator === "||=" || node.operator === "&&=" || node.operator === "??=";
          if (node.operator === "=" || logical) {
            write({ kind: "assign", target: node.left, node, value: node.right, operator: node.operator });
          } else {
            write({ kind: "compound", target: node.left, node, operator: node.operator });
          }
        } else {
          writePattern(node.left, "pattern", node);
        }
        break;
      case "UpdateExpression":
        if (node.argument.type === "Identifier") {
          write({ kind: "update", target: node.argument, node, operator: node.operator });
        }
        break;
      case "CallExpression": {
        // `Object.setPrototypeOf(x, p)`, `Object.assign(x, …)`, also through an alias of `Object`
        // (on any receiver: names are not resolved yet, so this fails closed): x's object may become
        // any object (B-035). No write of x, nor a write target: it never makes a platform global an
        // implicit variable, and it changes no definition another rule reads (FIX-049's aliases of
        // the global object among them).
        const callee = node.callee;
        const target = node.arguments[0];
        const method = callee.type === "MemberExpression" ? staticPropertyName(callee) : undefined;
        if ((method === "setPrototypeOf" || method === "assign") && node.arguments.length >= 2 && target?.type === "Identifier") {
          reshapes.push({ target, call: node });
        }
        break;
      }
      case "ForInStatement":
      case "ForOfStatement":
        if (node.left.type === "VariableDeclaration") {
          for (const declarator of node.left.declarations) writePattern(declarator.id, "iterate", node);
        } else {
          writePattern(node.left, "iterate", node);
        }
        break;
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        if (node.type !== "ArrowFunctionExpression" && node.id) write({ kind: "function", target: node.id, node });
        for (const param of node.params) writePattern(param, "param", node);
        break;
      case "CatchClause":
        writePattern(node.param, "catch", node);
        break;
      case "ClassDeclaration":
        if (node.id) write({ kind: "class", target: node.id, node });
        break;
    }
  };

  const implicit = new Map<string, Binding>();
  const pending: Identifier[] = [];
  const resolveId = (id: Identifier, scope: ScopeImpl): void => {
    const binding = scope.lookup(id.name);
    if (binding) {
      resolved.set(id, binding);
      binding.references.push(id);
    } else if (writeTargets.has(id)) {
      let created = implicit.get(id.name);
      if (!created) {
        created = { name: id.name, kind: "implicit", scope: global, declarations: [], definitions: [], reshapes: [], references: [] };
        global.bindings.set(id.name, created);
        implicit.set(id.name, created);
      }
      resolved.set(id, created);
      created.references.push(id);
    } else {
      pending.push(id);
    }
  };
  const resolvePass = (node: AnyNode, parent: AnyNode | undefined, key: string, scope: ScopeImpl): void => {
    if (node.type === "Identifier") {
      if (isVariableName(parent, key)) resolveId(node, scope);
      return;
    }
    if (node.type === "Literal") return;
    recordWrites(node);
    // A declaration's own name belongs to the enclosing scope.
    if ((node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") && node.id) resolveId(node.id, scope);
    const inner = scopes.get(node) ?? scope;
    for (const child of childrenOf(node)) {
      if (child.key === "id" && (node.type === "FunctionDeclaration" || node.type === "ClassDeclaration")) continue;
      resolvePass(child.node, node, child.key, inner);
    }
  };
  resolvePass(program, undefined, "", programScope);

  // A read of an implicit global may come before (or in another function than) its write.
  for (const id of pending) {
    const binding = implicit.get(id.name);
    if (binding) {
      resolved.set(id, binding);
      binding.references.push(id);
    } else {
      unresolved.push(id);
    }
  }
  for (const binding of implicit.values()) {
    binding.references.sort((a, b) => a.start - b.start);
    bindings.push(binding);
  }
  for (const definition of writes) resolved.get(definition.target)?.definitions.push(definition);
  for (const { target, call } of reshapes) resolved.get(target)?.reshapes.push(call);

  return {
    global,
    program: programScope,
    bindings,
    unresolved,
    scopeOf: (node) => scopes.get(node),
    resolve: (id) => resolved.get(id),
  };
}
