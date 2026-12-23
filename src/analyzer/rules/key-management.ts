// Operations of a key-management namespace (B-946; OD-42 D6 5): the never list's `namespaces`
// matcher (`sn_kmf_ns`), read by the never rule at the end of its walk. Pure: no I/O.
//
// The Key Management Framework names an operation by an argument
// (`new sn_kmf_ns.KMFCryptoOperation(module, 'SYMMETRIC_DECRYPTION')`), so a call matcher cannot tell
// a decryption from an encryption. Each use of the namespace is read here: a member whose name holds
// one of the matcher's words, an operation whose second argument does, and, failing closed, a use
// that does not show its operation (a name the analyzer cannot read, the namespace or its operation
// class handed on, destructured or run otherwise than by `new`) is a use the row takes. An operation
// whose every value is read and holds no such word (an encryption) is none. In a script that uses the
// namespace, a string spelled as such an operation (`'SYMMETRIC_DECRYPTION'`) is a use wherever it
// stands, as another member of the namespace, or an object one gives, may take it. A string that is
// data (`isData`: a query value, a field, a log text) names neither the namespace nor an operation.

import type { AnyNode, CallExpression } from "../../../vendor/acorn/acorn.mjs";
import { neverNamespaceHit, neverOperationWord, type NeverHit, type NeverNamespaceMatcher } from "../../never/index.js";
import { stripGlobal } from "../api.js";
import { childrenOf, isVariableName, staticPropertyName } from "../ast.js";
import type { Binding, ScopeAnalysis } from "../scope.js";
import { aliasedGlobalName, globalName, type Values } from "../values.js";

/** The class whose second argument names the operation. */
export const OPERATION_CLASS = "KMFCryptoOperation";

/** A use of a key-management namespace that the never list takes. */
export interface KeyManagementUse {
  readonly node: AnyNode;
  readonly hit: NeverHit<NeverNamespaceMatcher>;
  /** What of it the row takes, as words after "uses sn_kmf_ns": `for an operation named …`. */
  readonly how: string;
  /** The analyzer read the operation's name. */
  readonly read: boolean;
}

/** The expressions that may spell a name in the script's text. */
const TEXTS: ReadonlySet<string> = new Set(["Literal", "TemplateLiteral", "BinaryExpression"]);
const UNREAD = "where the analyzer cannot read the operation";
/** An operation as the Key Management Framework spells one: capitals and `_`. */
export const OPERATION_NAME = /^[A-Z][A-Z0-9_]*$/;

/**
 * Every use of a listed namespace in `program` that the row takes, in source order. `isData`:
 * whether a call's arguments are data, which the instance reads as no name of code;
 * `isRecordValue`: whether an expression is a record's field, which a string may be compared with;
 * `isGlobalThis`: whether a `this` may be the global object.
 */
export function keyManagementUses(
  program: AnyNode,
  scopes: ScopeAnalysis,
  values: Values,
  isData: (call: CallExpression) => boolean,
  isRecordValue: (node: AnyNode) => boolean,
  isGlobalThis: (node: AnyNode) => boolean,
): KeyManagementUse[] {
  const out: KeyManagementUse[] = [];
  /** The first use of the namespace, taken or not, and the strings spelled as an operation. */
  let used: NeverHit<NeverNamespaceMatcher> | undefined;
  const operations: Array<{ node: AnyNode; text: string }> = [];
  /** The namespace's name and the operations, as the value of a variable that may only ever be data. */
  const held: Array<{ binding: Binding; node: AnyNode; text: string }> = [];
  const memberOf = (node: AnyNode): string | undefined =>
    node.type === "MemberExpression" ? (staticPropertyName(node) ?? (node.computed ? values.stringOf(node.property) : undefined)) : undefined;
  const nameOf = (node: AnyNode): string | undefined => {
    // A name of the namespace has at most a few parts: a long chain's is not read at each of its members.
    if (membersOf(node) > MAX_NAME_PARTS) return undefined;
    const name = globalName(node, scopes) ?? aliasedGlobalName(node, scopes);
    return name === undefined ? undefined : stripGlobal(name);
  };
  /** The namespace itself: by its name, an alias, or a member of that name of any object (`global['sn_kmf_ns']`). */
  const namespaceAt = (node: AnyNode): NeverHit<NeverNamespaceMatcher> | undefined => {
    const name = nameOf(node) ?? memberOf(node);
    return name === undefined ? undefined : neverNamespaceHit(name);
  };
  /** A member of the namespace, by its name: undefined for no member of one, null for one whose name the analyzer cannot read. */
  const memberAt = (node: AnyNode): { hit: NeverHit<NeverNamespaceMatcher>; member: string | null } | undefined => {
    if (node.type === "MemberExpression") {
      const hit = namespaceAt(bare(node.object));
      if (hit) return { hit, member: memberOf(node) ?? null };
    }
    const parts = nameOf(node)?.split(".") ?? [];
    const hit = parts.length === 2 ? neverNamespaceHit(parts[0]!) : undefined;
    return hit ? { hit, member: parts[1]! } : undefined;
  };
  const visit = (node: AnyNode, parent: AnyNode | undefined, key: string, data: boolean): void => {
    const take = (hit: NeverHit<NeverNamespaceMatcher>, how: string, read = false): void => void out.push({ node, hit, how, read });
    // `var K = sn_kmf_ns.KMFCryptoOperation`: each use of the variable is read as the class's.
    const target =
      parent?.type === "VariableDeclarator" && key === "init"
        ? parent.id
        : parent?.type === "AssignmentExpression" && key === "right"
          ? parent.left
          : undefined;
    const aliased = target?.type === "Identifier" && aliasedGlobalName(target, scopes) !== undefined;
    const written = (parent?.type === "VariableDeclarator" && key === "id") || (parent?.type === "AssignmentExpression" && key === "left");
    const tested = parent?.type === "UnaryExpression" && parent.operator === "typeof";
    const isValue = !tested && !(written && node.type === "Identifier") && (node.type !== "Identifier" || isVariableName(parent, key));
    const member = isValue ? memberAt(node) : undefined;
    if (member) {
      used ??= member.hit;
      const word = member.member === null ? undefined : neverOperationWord(member.hit.matcher, member.member);
      if (member.member === null) take(member.hit, UNREAD);
      else if (word !== undefined) take(member.hit, `for ${member.member}`, true);
      else if (member.member === OPERATION_CLASS && !aliased) operation(node, parent, key, member.hit, take);
    } else if (isValue) {
      const hit = namespaceAt(node);
      used ??= hit;
      if (hit && !aliased && !(parent?.type === "MemberExpression" && key === "object")) take(hit, `${UNREAD}: the namespace is handed on`);
    }
    // The namespace's name as a string that is no member's key read above (`Reflect.get(global, 'sn_kmf_ns')`).
    // A string built of others is read whole, at its outermost node: read again at each of its parts,
    // a long one costs the square of its length (B-946 review round 1).
    if (
      TEXTS.has(node.type) &&
      !data &&
      !(node.type !== "Literal" && parent && builds(parent)) &&
      !(parent?.type === "MemberExpression" && key === "property")
    ) {
      const text = node.type === "Literal" ? (typeof node.value === "string" ? node.value : undefined) : values.stringOf(node);
      if (text === undefined || (!neverNamespaceHit(text) && !OPERATION_NAME.test(text))) return;
      const binding = parent?.type === "VariableDeclarator" && key === "init" && parent.id.type === "Identifier" ? scopes.resolve(parent.id) : undefined;
      if (binding !== undefined && binding.definitions.length === 1) held.push({ binding, node, text });
      else spelled(node, text);
    }
  };
  /** A string that is no data: the namespace's name is a use of it, an operation's one where the script has another. */
  const spelled = (node: AnyNode, text: string): void => {
    const hit = neverNamespaceHit(text);
    if (hit) {
      used ??= hit;
      out.push({ node, hit, how: `${UNREAD}: the namespace is named by a string`, read: false });
    } else operations.push({ node, text });
  };
  const operation = (
    node: AnyNode,
    parent: AnyNode | undefined,
    key: string,
    hit: NeverHit<NeverNamespaceMatcher>,
    take: (hit: NeverHit<NeverNamespaceMatcher>, how: string, read?: boolean) => void,
  ): void => {
    if (parent?.type !== "NewExpression" || key !== "callee") return take(hit, `${UNREAD}: ${OPERATION_CLASS} is not made with new`);
    const spread = parent.arguments.slice(0, 2).some((arg) => arg.type === "SpreadElement");
    const name = parent.arguments[1];
    const read = name && !spread ? values.valueOf(name) : [];
    const texts = read.flatMap((v) => (v.kind === "Str" ? [v.value] : []));
    const named = texts.find((text) => neverOperationWord(hit.matcher, text) !== undefined);
    if (named !== undefined) take(hit, `for the operation ${named}`, true);
    else if (texts.length === 0 || texts.length < read.length) take(hit, UNREAD);
  };
  // `data`: the node is, or is built into, an argument that is data.
  const stack: Array<{ node: AnyNode; parent?: AnyNode; key: string; data: boolean }> = [{ node: program, key: "", data: false }];
  while (stack.length > 0) {
    const { node, parent, key, data } = stack.pop()!;
    visit(node, parent, key, data);
    const children = childrenOf(node);
    const own = children.some(({ node: child, key: at }) => at !== "callee" && mayHoldText(child)) && takesData(node, isData, isRecordValue);
    const kept = data && (builds(node) || node.type === "ArrayExpression");
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i]!;
      stack.push({ node: child.node, parent: node, key: child.key, data: kept || (own && child.key !== "callee") });
    }
  }
  if (held.length > 0) {
    const code = usedAsCode(program, scopes, new Set(held.map(({ binding }) => binding)), {
      isData: (node) => takesData(node, isData, isRecordValue),
      textOf: (node) => values.stringOf(node),
      isGlobal: (node) =>
        node.type === "ThisExpression" ? isGlobalThis(node) : node.type === "Identifier" && GLOBALS.has(node.name) && scopes.resolve(node) === undefined,
    });
    for (const { binding, node, text } of held) if (code.has(binding)) spelled(node, text);
  }
  const taken = new Set(out.map((use) => use.node));
  for (const { node, text } of used ? operations : []) {
    if (neverOperationWord(used!.matcher, text) !== undefined && !taken.has(node)) out.push({ node, hit: used!, how: `for the operation ${text}`, read: true });
  }
  return out.sort((a, b) => a.node.start - b.node.start);
}

/** The names of the global object. */
const GLOBALS: ReadonlySet<string> = new Set(["global", "globalThis"]);
const EQUALITIES: ReadonlySet<string> = new Set(["==", "===", "!=", "!=="]);
/** Whether the strings right under `node`, a callee apart, are data: a call's arguments, or one side of a comparison with a record's field. */
const takesData = (node: AnyNode, isData: (call: CallExpression) => boolean, isRecordValue: (node: AnyNode) => boolean): boolean =>
  node.type === "CallExpression"
    ? isData(node)
    : node.type === "BinaryExpression" && EQUALITIES.has(node.operator) && (isRecordValue(node.left) || isRecordValue(node.right));

/**
 * The variables of `held` (each set once, to a string) that the script uses otherwise than as data
 * (B-946 review round 2). One whose name is also a member's or a string's is one of them: it may be
 * read as a property of the global object; a text built of others is read whole. A global one is used
 * too where the script reads the global object by a key the analyzer cannot read, or hands it on
 * (review round 3).
 */
function usedAsCode(
  program: AnyNode,
  scopes: ScopeAnalysis,
  held: ReadonlySet<Binding>,
  read: {
    readonly isData: (node: AnyNode) => boolean;
    readonly textOf: (node: AnyNode) => string | undefined;
    readonly isGlobal: (node: AnyNode) => boolean;
  },
): Set<Binding> {
  const globals = [...held].filter(({ scope }) => scope === scopes.program || scope === scopes.global);
  const names = new Map<string, Binding[]>();
  for (const binding of held) names.set(binding.name, [...(names.get(binding.name) ?? []), binding]);
  const code = new Set<Binding>();
  const stack: Array<{ node: AnyNode; parent?: AnyNode; key: string; data: boolean }> = [{ node: program, key: "", data: false }];
  while (stack.length > 0) {
    const { node, parent, key, data } = stack.pop()!;
    if (node.type === "Identifier") {
      const binding = scopes.resolve(node);
      if (binding === undefined) for (const other of names.get(node.name) ?? []) code.add(other);
      else if (held.has(binding) && !data && !(parent?.type === "VariableDeclarator" && key === "id")) code.add(binding);
    }
    // A computed key, or a text at its outermost node (as in `visit`).
    const isKey = parent?.type === "MemberExpression" && parent.computed && key === "property";
    if (isKey || (TEXTS.has(node.type) && !(node.type !== "Literal" && parent && builds(parent)))) {
      const text = node.type === "Literal" ? String(node.value) : read.textOf(node);
      for (const other of text === undefined ? [] : (names.get(text) ?? [])) code.add(other);
    }
    if (globals.length > 0 && read.isGlobal(node)) {
      const readable =
        parent?.type === "MemberExpression" && key === "object" && (staticPropertyName(parent) ?? (parent.computed ? read.textOf(parent.property) : undefined));
      const tested = parent?.type === "UnaryExpression" && parent.operator === "typeof";
      if (typeof readable !== "string" && !tested) for (const binding of globals.splice(0)) code.add(binding);
    }
    const children = childrenOf(node);
    const own = children.some(({ node: child, key: at }) => at !== "callee" && (child.type === "Identifier" || mayHoldText(child))) && read.isData(node);
    const kept = data && (builds(node) || node.type === "ArrayExpression");
    for (const child of children) stack.push({ node: child.node, parent: node, key: child.key, data: kept || (own && child.key !== "callee") });
  }
  return code;
}

/** An expression whose value is built of its operands' texts. */
const builds = (node: AnyNode): boolean => (node.type === "BinaryExpression" && node.operator === "+") || node.type === "TemplateLiteral";
const mayHoldText = (node: AnyNode): boolean => TEXTS.has(node.type) || node.type === "ArrayExpression";

/** The parts a name of the namespace may have, `global.` and a member's included, with room for more. */
const MAX_NAME_PARTS = 8;
/** The members `node` reads one from the other, counted to just past {@link MAX_NAME_PARTS}. */
function membersOf(node: AnyNode): number {
  let count = 0;
  for (let at = node; at.type === "MemberExpression" && count <= MAX_NAME_PARTS; at = at.object) count++;
  return count;
}

const bare = (node: AnyNode): AnyNode => (node.type === "ChainExpression" || node.type === "ParenthesizedExpression" ? bare(node.expression) : node);
