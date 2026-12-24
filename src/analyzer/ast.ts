// AST helpers shared by the scope analysis and the walker. Pure: no I/O.

import type { AnyNode, Identifier, Pattern } from "../../vendor/acorn/acorn.mjs";

export type NodeType = AnyNode["type"];
export type NodeOf<T extends NodeType> = Extract<AnyNode, { type: T }>;
export type FunctionNode = NodeOf<"FunctionDeclaration" | "FunctionExpression" | "ArrowFunctionExpression">;
export type LoopNode = NodeOf<"ForStatement" | "ForInStatement" | "ForOfStatement" | "WhileStatement" | "DoWhileStatement">;

// Child keys in source order, for every node type a script can contain.
const VISITOR_KEYS: Readonly<Record<string, readonly string[]>> = {
  Program: ["body"],
  ExpressionStatement: ["expression"],
  BlockStatement: ["body"],
  StaticBlock: ["body"],
  EmptyStatement: [],
  DebuggerStatement: [],
  WithStatement: ["object", "body"],
  ReturnStatement: ["argument"],
  LabeledStatement: ["label", "body"],
  BreakStatement: ["label"],
  ContinueStatement: ["label"],
  IfStatement: ["test", "consequent", "alternate"],
  SwitchStatement: ["discriminant", "cases"],
  SwitchCase: ["test", "consequent"],
  ThrowStatement: ["argument"],
  TryStatement: ["block", "handler", "finalizer"],
  CatchClause: ["param", "body"],
  WhileStatement: ["test", "body"],
  DoWhileStatement: ["body", "test"],
  ForStatement: ["init", "test", "update", "body"],
  ForInStatement: ["left", "right", "body"],
  ForOfStatement: ["left", "right", "body"],
  FunctionDeclaration: ["id", "params", "body"],
  FunctionExpression: ["id", "params", "body"],
  ArrowFunctionExpression: ["params", "body"],
  VariableDeclaration: ["declarations"],
  VariableDeclarator: ["id", "init"],
  Identifier: [],
  PrivateIdentifier: [],
  Literal: [],
  ThisExpression: [],
  Super: [],
  MetaProperty: [],
  TemplateElement: [],
  ArrayExpression: ["elements"],
  ObjectExpression: ["properties"],
  Property: ["key", "value"],
  UnaryExpression: ["argument"],
  UpdateExpression: ["argument"],
  BinaryExpression: ["left", "right"],
  LogicalExpression: ["left", "right"],
  AssignmentExpression: ["left", "right"],
  MemberExpression: ["object", "property"],
  ConditionalExpression: ["test", "consequent", "alternate"],
  CallExpression: ["callee", "arguments"],
  NewExpression: ["callee", "arguments"],
  SequenceExpression: ["expressions"],
  YieldExpression: ["argument"],
  AwaitExpression: ["argument"],
  SpreadElement: ["argument"],
  RestElement: ["argument"],
  TemplateLiteral: ["quasis", "expressions"],
  TaggedTemplateExpression: ["tag", "quasi"],
  ClassDeclaration: ["id", "superClass", "body"],
  ClassExpression: ["id", "superClass", "body"],
  ClassBody: ["body"],
  MethodDefinition: ["key", "value"],
  PropertyDefinition: ["key", "value"],
  ObjectPattern: ["properties"],
  ArrayPattern: ["elements"],
  AssignmentPattern: ["left", "right"],
  ChainExpression: ["expression"],
  ParenthesizedExpression: ["expression"],
  ImportExpression: ["source", "options"],
};

const isNode = (value: unknown): value is AnyNode => typeof value === "object" && value !== null && typeof (value as { type?: unknown }).type === "string";

export interface Child {
  readonly key: string;
  readonly node: AnyNode;
}

const NO_CHILDREN: readonly Child[] = Object.freeze([]);

/** The direct children of `node` in source order, with the key that holds each. */
export function childrenOf(node: AnyNode): readonly Child[] {
  // Most nodes are names and values.
  if (node.type === "Identifier" || node.type === "Literal") return NO_CHILDREN;
  const record = node as unknown as Record<string, unknown>;
  const keys = VISITOR_KEYS[node.type] ?? Object.keys(record).filter((key) => key !== "loc" && key !== "range");
  const children: Child[] = [];
  for (const key of keys) {
    const value = record[key];
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item)) children.push({ key, node: item });
    } else if (isNode(value)) {
      children.push({ key, node: value });
    }
  }
  // Template quasis and expressions interleave in the source.
  if (node.type === "TemplateLiteral") children.sort((a, b) => a.node.start - b.node.start);
  return children;
}

/**
 * Every node of a tree in one fixed order, each parent before its children (a stack's: the last child first), as
 * columns: the node, its type, where its parent stands in the list (-1 for the root) and the key that holds it there.
 */
export interface TreeNodes {
  readonly nodes: readonly AnyNode[];
  readonly types: readonly NodeType[];
  readonly parents: readonly number[];
  readonly keys: readonly string[];
}

interface Tree extends TreeNodes {
  readonly parentOf: ReadonlyMap<AnyNode, AnyNode>;
}

const trees = new WeakMap<AnyNode, Tree>();

/** One pass over each tree, made the first time a rule asks and shared by the passes that read every node once (FIX-138, FIX-317). */
function treeOf(root: AnyNode): Tree {
  const known = trees.get(root);
  if (known) return known;
  const parentOf = new Map<AnyNode, AnyNode>();
  const tree = { nodes: [] as AnyNode[], types: [] as NodeType[], parents: [] as number[], keys: [] as string[], parentOf };
  const [nodes, parents, keys]: [AnyNode[], number[], string[]] = [[root], [-1], [""]];
  while (nodes.length > 0) {
    const node = nodes.pop()!;
    const at = tree.nodes.push(node) - 1;
    tree.types.push(node.type);
    tree.parents.push(parents.pop()!);
    tree.keys.push(keys.pop()!);
    for (const child of childrenOf(node)) {
      parentOf.set(child.node, node);
      nodes.push(child.node);
      parents.push(at);
      keys.push(child.key);
    }
  }
  trees.set(root, tree);
  return tree;
}

/** The nodes of the tree below `root`, itself first. */
export const treeNodes = (root: AnyNode): TreeNodes => treeOf(root);

/**
 * The node each node below `root` is a child of. One map per tree, built the first time a rule
 * asks, so the rules that go up from a node share one pass over the tree (FIX-138).
 */
export const parentMap = (root: AnyNode): ReadonlyMap<AnyNode, AnyNode> => treeOf(root).parentOf;

/** True when an identifier in this position names a variable (not a property key or label). */
export function isVariableName(parent: AnyNode | undefined, key: string): boolean {
  if (!parent) return true;
  switch (parent.type) {
    case "MemberExpression":
      return key !== "property" || parent.computed;
    case "Property":
    case "MethodDefinition":
    case "PropertyDefinition":
      return key !== "key" || parent.computed;
    case "LabeledStatement":
    case "BreakStatement":
    case "ContinueStatement":
      return key !== "label";
    default:
      return true;
  }
}

export function isFunction(node: AnyNode): node is FunctionNode {
  return node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression";
}

export function isLoop(node: AnyNode): node is LoopNode {
  return (
    node.type === "ForStatement" ||
    node.type === "ForInStatement" ||
    node.type === "ForOfStatement" ||
    node.type === "WhileStatement" ||
    node.type === "DoWhileStatement"
  );
}

/** The identifiers a binding pattern declares or assigns, in source order. */
export function patternIdentifiers(pattern: Pattern | null | undefined): Identifier[] {
  if (!pattern) return [];
  switch (pattern.type) {
    case "Identifier":
      return [pattern];
    case "ObjectPattern":
      return pattern.properties.flatMap((property) =>
        property.type === "RestElement" ? patternIdentifiers(property.argument) : patternIdentifiers(property.value),
      );
    case "ArrayPattern":
      return pattern.elements.flatMap((element) => patternIdentifiers(element));
    case "RestElement":
      return patternIdentifiers(pattern.argument);
    case "AssignmentPattern":
      return patternIdentifiers(pattern.left);
    default:
      return [];
  }
}

/** The property name of a member access: the identifier, or a string/number literal key. */
export function staticPropertyName(node: NodeOf<"MemberExpression">): string | undefined {
  if (!node.computed) return node.property.type === "Identifier" ? node.property.name : undefined;
  const property = node.property;
  if (property.type === "Literal" && (typeof property.value === "string" || typeof property.value === "number")) {
    return String(property.value);
  }
  return undefined;
}

/** A member write target: `x.f = …`, `x.f++`, `for (x.f in …)`, `({ a: x.f } = …)`. */
export function isAssignTarget(
  node: NodeOf<"MemberExpression">,
  at: { readonly parent: AnyNode | undefined; readonly key: string; readonly ancestors: readonly AnyNode[] },
): boolean {
  const { parent, key } = at;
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
      // The walk copies its ancestors at each read.
      return key === "value" && at.ancestors[at.ancestors.length - 2]?.type === "ObjectPattern";
    default:
      return false;
  }
}

/** A node that calls a function: a call, or a template with its tag (`gr.update`x`` calls gr.update). */
export type CallNode = NodeOf<"CallExpression" | "TaggedTemplateExpression">;

/** `node` without the parentheses and the optional chain around it: the `gr.update` of `(gr?.update)()`. */
export function unwrap(node: AnyNode): AnyNode {
  let n = node;
  while (n.type === "ChainExpression" || n.type === "ParenthesizedExpression") n = n.expression;
  return n;
}

/** The member a call calls or a template uses as its tag, in parentheses and an optional chain too. */
export function calledMember(node: CallNode): NodeOf<"MemberExpression"> | undefined {
  const called = unwrap(node.type === "CallExpression" ? node.callee : node.tag);
  return called.type === "MemberExpression" ? called : undefined;
}

/**
 * True when `node`, given its ancestors (innermost last), is the member {@link calledMember} finds
 * for a call or a template's tag.
 */
export function isCalled(node: AnyNode, ancestors: readonly AnyNode[]): boolean {
  let child = node;
  let i = ancestors.length - 1;
  for (; i >= 0 && unwrap(ancestors[i]!) !== ancestors[i]; i--) child = ancestors[i]!;
  const p = ancestors[i];
  return (p?.type === "CallExpression" && p.callee === child) || (p?.type === "TaggedTemplateExpression" && p.tag === child);
}

/** Function methods that call (or bind) the function they are read from. */
const CALL_METHODS: ReadonlySet<string> = new Set(["call", "apply", "bind"]);

/**
 * Where the value of `node` flows, given its ancestors (innermost last): `stored` (a variable,
 * property, array, return value), `function` (called indirectly, passed as an argument or in a
 * template to its tag, the object of `.call`/`.apply`/`.bind`, or the tag of a template), or undefined when it is only
 * tested, compared or read. `nameOf` reads a member's name (a joined one too, with the values).
 */
export function valueFlow(
  node: AnyNode,
  ancestors: readonly AnyNode[],
  nameOf: (member: NodeOf<"MemberExpression">) => string | undefined = staticPropertyName,
): "stored" | "function" | undefined {
  let child: AnyNode = node;
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const p = ancestors[i]!;
    switch (p.type) {
      case "LogicalExpression":
      case "ChainExpression":
      case "ParenthesizedExpression":
        child = p;
        continue;
      case "ConditionalExpression":
        if (p.test === child) return undefined;
        child = p;
        continue;
      case "SequenceExpression":
        if (p.expressions[p.expressions.length - 1] !== child) return undefined;
        child = p;
        continue;
      case "CallExpression":
      case "NewExpression":
        if (p.callee === child) return child === node ? undefined : "function";
        return "function";
      case "TaggedTemplateExpression":
        // A tag is called with the template's parts (`gr.deleteMultiple```), never a plain read.
        return p.tag === child ? "function" : undefined;
      case "TemplateLiteral": {
        // A template's values are its tag's arguments; without a tag they are made a string.
        const outer = ancestors[i - 1];
        return outer?.type === "TaggedTemplateExpression" && outer.quasi === p ? "function" : undefined;
      }
      case "MemberExpression": {
        if (p.object !== child) return undefined;
        const name = nameOf(p);
        return name !== undefined && CALL_METHODS.has(name) ? "function" : undefined;
      }
      case "VariableDeclarator":
        return p.init === child ? "stored" : undefined;
      case "AssignmentExpression":
      case "AssignmentPattern":
        return p.right === child ? "stored" : undefined;
      case "Property":
        return p.value === child ? "stored" : undefined;
      case "ArrayExpression":
      case "ReturnStatement":
      case "ArrowFunctionExpression":
      case "SpreadElement":
      case "YieldExpression":
        return "stored";
      default:
        return undefined;
    }
  }
  return undefined;
}
