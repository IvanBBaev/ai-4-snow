// The variables that hold the wrapper's `A4S`, and whether the script may have put something else in
// the place of its `table` helper (FIX-089). Pure: no I/O.
//
// `var api = A4S; api.table('syslog')` is the wrapper's record on `syslog`, as `A4S.table('syslog')`
// is. A value the analyzer cannot type is refused where a record is not (a write on it, say), so the
// record is typed with care: the value model always marks it as one that may be another value
// (values.ts `mayBeOther`), and adds the unknown value where the code here shows a way to replace the
// helper (fail closed).
//
// A name the script assigns `A4S` without declaring it is a member of the global object (FIX-140): a
// read may still see the instance's own value of that name, or one that code the analyzer does not see
// put there. Its record stays one on its table for every rule, and a write on it is also one on a table
// the analyzer cannot resolve, beside the table's own rules, wherever the write stands (global-names.ts,
// unresolved-table.ts), unless the assignment provably runs before the name's only read
// ({@link mayHoldOther}).

import type { AnyNode } from "../../vendor/acorn/acorn.mjs";
import { childrenOf, staticPropertyName, unwrap } from "./ast.js";
import { createResolver } from "./resolve.js";
import type { Binding, ScopeAnalysis } from "./scope.js";
import { globalName } from "./values.js";

const HELPER = "A4S";
const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(["global", "globalThis"]);

/** The functions of the platform that write a member of the object they get, or give that object back, by name. */
const WRITES_MEMBERS: ReadonlySet<string> = new Set([
  ...["assign", "defineProperty", "defineProperties", "setPrototypeOf", "__defineGetter__", "__defineSetter__", "__proto__"],
  ...["valueOf", "getPrototypeOf", "constructor"],
]);

/** The globals that can: by a method of any name, or in code held in a string. */
const WRITES_ANYTHING: ReadonlySet<string> = new Set(["Reflect", "eval", "Function"]);

/** The members whose replacement changes what `table` gives: the helper, its method and the class it makes the record with. */
const REPLACES_TABLE: ReadonlySet<string> = new Set([HELPER, "table", "GlideRecord"]);

/** Which of them each variable holds, `A4S` or the global object's name, read once for each; null for none. */
const held = new WeakMap<ScopeAnalysis, (binding: Binding) => string | null>();

/** The name of `A4S` or of the global object that every write of a variable gives it, also through other such variables. */
function heldBy(binding: Binding, scopes: ScopeAnalysis): string | null {
  let resolve = held.get(scopes);
  if (!resolve) {
    resolve = createResolver<string | null>({
      definitions: ({ definitions }) => definitions.map((d) => (d.kind === "init" || d.kind === "assign" ? d.value : undefined)),
      read: (value) => named(value, scopes),
      union: ([first, ...others]) => (first && others.every((other) => other === first) ? first : null),
      same: (a, b) => a === b,
      turn: (next) => next,
      // Variables that only name each other hold nothing.
      unknown: null,
      withUnknown: () => null,
      work: () => 0,
    });
    held.set(scopes, resolve);
  }
  return resolve(binding);
}

/** The name an identifier gives: `A4S`'s or the global object's, itself or through variables. */
function named(expr: AnyNode, scopes: ScopeAnalysis): string | null {
  if (expr.type !== "Identifier") return null;
  const binding = scopes.resolve(expr);
  if (binding) return heldBy(binding, scopes);
  return expr.name === HELPER || GLOBAL_OBJECTS.has(expr.name) ? expr.name : null;
}

/** True for `A4S`, or a variable that holds nothing else, also through any number of other such variables. */
export const isHelper = (expr: AnyNode, scopes: ScopeAnalysis): boolean => named(unwrap(expr), scopes) === HELPER;

/** For each variable the script assigns without declaring, whether a read of it may see another value than `A4S`; once for each. */
const doubted = new WeakMap<ScopeAnalysis, Map<Binding, boolean>>();

/**
 * True for a variable the script assigns `A4S` without declaring it, also through other variables
 * (FIX-140): a read may see the instance's own value of that name, or one that code the analyzer does
 * not see put there. False where its one assignment provably runs before its one read, with nothing
 * before or between them that may run code ({@link runsFirst}), and for any other variable.
 */
export function mayHoldOther(binding: Binding, scopes: ScopeAnalysis): boolean {
  if (binding.kind !== "implicit") return false;
  let known = doubted.get(scopes);
  if (!known) doubted.set(scopes, (known = new Map()));
  let doubt = known.get(binding);
  if (doubt === undefined) known.set(binding, (doubt = heldBy(binding, scopes) === HELPER && !runsFirst(binding, scopes)));
  return doubt;
}

/** The indexes of the program's statements that may run code, read once for each program. */
const codeOf = new WeakMap<AnyNode, readonly number[]>();

/**
 * True where the one write of a variable is a statement `name = …;` of the program itself, the first
 * one that may run code, and its one read is the first thing that the next statement which may run
 * code reads: what stands before and between them runs nothing. So a read before the write, a second
 * read, a write or a read in a function, a loop, a branch or a `try`, and either one after a call, a
 * `new`, a tag or a member read or written, are not: such code may have made the name another value.
 */
function runsFirst(binding: Binding, scopes: ScopeAnalysis): boolean {
  const [write, ...others] = binding.definitions;
  const program = scopes.program.node;
  // The name of the global object may stay its own, whatever the script gives it.
  if (!write || others.length > 0 || write.kind !== "assign" || write.operator !== "=" || program?.type !== "Program" || GLOBAL_OBJECTS.has(binding.name))
    return false;
  let code = codeOf.get(program);
  if (!code) codeOf.set(program, (code = program.body.flatMap((statement, i) => (runsNothing(statement) ? [] : [i]))));
  const first = code[0] === undefined ? undefined : program.body[code[0]];
  if (first?.type !== "ExpressionStatement" || first.expression !== write.node) return false;
  const read = code[1] === undefined ? undefined : firstRead(program.body[code[1]]!, scopes);
  return binding.references.every((id) => id === write.target || id === read);
}

/** A value whose making runs no code: a literal, a template with no `${…}`, a function. */
const isInert = (value: AnyNode): boolean =>
  value.type === "Literal" ||
  (value.type === "TemplateLiteral" && value.expressions.length === 0) ||
  value.type === "FunctionExpression" ||
  value.type === "ArrowFunctionExpression";

/** A statement that runs no code where it stands: an empty one, a function's declaration, variables declared with no value or an inert one. */
const runsNothing = (statement: AnyNode): boolean =>
  statement.type === "EmptyStatement" ||
  statement.type === "FunctionDeclaration" ||
  (statement.type === "VariableDeclaration" &&
    statement.declarations.every((declarator) => declarator.id.type === "Identifier" && (!declarator.init || isInert(declarator.init))));

/**
 * The name a statement reads before it runs anything: the start of the chain of members and calls it
 * begins with, as `api` in `var gr = api.table('x');`, `api.table('x').query();` or `return api…;`, also
 * set to a variable the script declares; undefined for any other statement.
 */
function firstRead(statement: AnyNode, scopes: ScopeAnalysis): AnyNode | undefined {
  let node: AnyNode | null | undefined = statement;
  while (node) {
    switch (node.type) {
      case "Identifier":
        return node;
      case "ExpressionStatement":
      case "ChainExpression":
      case "ParenthesizedExpression":
        node = node.expression;
        break;
      case "ReturnStatement":
        node = node.argument;
        break;
      case "VariableDeclaration":
        node = node.declarations.find((declarator) => declarator.init)?.init;
        break;
      case "AssignmentExpression": {
        // A variable the script declares is set without running anything; an undeclared one is a member of the global object.
        const target: Binding | undefined = node.left.type === "Identifier" ? scopes.resolve(node.left) : undefined;
        node = node.operator === "=" && target !== undefined && target.kind !== "implicit" ? node.right : undefined;
        break;
      }
      case "MemberExpression":
        node = node.object;
        break;
      case "CallExpression":
      case "NewExpression":
        node = node.callee;
        break;
      case "TaggedTemplateExpression":
        node = node.tag;
        break;
      default:
        return undefined;
    }
  }
  return undefined;
}

const replaced = new WeakMap<ScopeAnalysis, boolean>();

/** True when the script may have put something else in the place of `A4S.table`, of a variable that holds `A4S`, or of the class of its record. Read once. */
export function mayReplaceTable(scopes: ScopeAnalysis): boolean {
  let may = replaced.get(scopes);
  if (may === undefined) replaced.set(scopes, (may = findReplaced(scopes)));
  return may;
}

const keyName = (key: AnyNode): string => (key.type === "Identifier" ? key.name : key.type === "Literal" ? String(key.value) : "");

/** True where the value of the child `key` of `parent` stays in sight: read for a member the text names, called, tested or given to a variable that `holds` it. */
function staysInSight(parent: AnyNode, key: string, above: AnyNode | undefined, holds: (target: AnyNode) => boolean): boolean {
  switch (parent.type) {
    case "MemberExpression":
      return key === "property" ? !parent.computed : staticPropertyName(parent) !== undefined;
    case "Property":
    case "MethodDefinition":
    case "PropertyDefinition":
      return key === "key" && !parent.computed;
    case "VariableDeclarator":
      return key === "id" || holds(parent.id);
    case "AssignmentExpression":
      return key === "left" || (parent.operator === "=" && holds(parent.left) && above?.type === "ExpressionStatement");
    case "CallExpression":
    case "NewExpression":
      return key === "callee";
    case "ConditionalExpression":
      return key === "test";
    case "BinaryExpression":
      // The right side of `instanceof` may be an object whose own method gets the left one.
      return parent.operator !== "instanceof" || key === "right";
    case "UnaryExpression":
    case "IfStatement":
    case "ExpressionStatement":
    case "LabeledStatement":
    case "BreakStatement":
    case "ContinueStatement":
      return true;
    default:
      return false;
  }
}

/**
 * Read off the code as written: `A4S` may be reached by a parameter, a member, `this` or an operator,
 * which no value shows. So `A4S`, the global object, the record's class or a variable that holds one
 * counts as replaced where it goes anywhere but in sight.
 */
function findReplaced(scopes: ScopeAnalysis): boolean {
  /** The names whose values may not leave the text's sight: as a variable, and as a member of anything. */
  const helpers = new Set([HELPER, "GlideRecord"]);
  const objects = new Set(GLOBAL_OBJECTS);
  for (const binding of scopes.bindings) {
    // `GlideRecord = other;`
    if (binding.kind === "implicit" && REPLACES_TABLE.has(binding.name)) return true;
    const name = heldBy(binding, scopes);
    if (name) (name === HELPER ? helpers : objects).add(binding.name);
  }
  /** True for a node with one of the names: by its name alone where it is a member, whose object may be anything. */
  const isNamed = (node: AnyNode, among: ReadonlySet<string>): boolean => {
    if (node.type === "MemberExpression") return among.has(staticPropertyName(node) ?? "");
    if (node.type !== "Identifier" || !among.has(node.name)) return false;
    const binding = scopes.resolve(node);
    return !binding || heldBy(binding, scopes) !== null;
  };
  const isKept = (node: AnyNode): boolean => node.type === "ThisExpression" || isNamed(node, objects) || isNamed(node, helpers);
  const holds = (target: AnyNode): boolean => named(target, scopes) !== null;
  /** A variable only ever given an object or array literal holds no platform object, unless it is a member of the global object too. */
  const own = new Map<Binding, boolean>();
  const isOwn = (object: AnyNode): boolean => {
    const binding = object.type === "Identifier" ? scopes.resolve(object) : undefined;
    if (!binding || binding.kind === "implicit" || binding.definitions.length === 0) return false;
    let is = own.get(binding);
    if (is === undefined) {
      is = binding.definitions.every(
        ({ kind, value }) => (kind === "init" || kind === "assign") && (value?.type === "ObjectExpression" || value?.type === "ArrayExpression"),
      );
      own.set(binding, is);
    }
    return is;
  };
  /** True when a write to `target` may replace the helper, or a variable that holds it through the global object. */
  const replaces = (target: AnyNode | null): boolean => {
    if (!target) return false;
    const node = unwrap(target);
    if (node.type === "AssignmentPattern") return replaces(node.left);
    if (node.type !== "MemberExpression" || node.property.type === "PrivateIdentifier") return false;
    const object = unwrap(node.object);
    if (isOwn(object)) return false;
    const name = staticPropertyName(node);
    // A function written on the helper gets it as its `this`.
    return isNamed(object, helpers) || name === undefined || REPLACES_TABLE.has(name) || helpers.has(name) || objects.has(name);
  };
  const mayReplace = (node: AnyNode, parent: AnyNode | undefined, inFunction: boolean): boolean => {
    switch (node.type) {
      case "AssignmentExpression":
      case "ForInStatement":
      case "ForOfStatement":
        return replaces(node.left);
      case "UpdateExpression":
      case "RestElement":
        return replaces(node.argument);
      case "UnaryExpression":
        return node.operator === "delete" && replaces(node.argument);
      case "ArrayPattern":
        return node.elements.some(replaces);
      case "ObjectPattern":
        return node.properties.some((property) => {
          if (property.type !== "Property") return false;
          // `var { assign } = Object`, `var { A4S: api } = this`
          const key = keyName(property.key);
          return replaces(property.value) || WRITES_MEMBERS.has(key) || helpers.has(key) || objects.has(key);
        });
      case "MemberExpression": {
        const name = staticPropertyName(node);
        if (name === undefined) return globalName(node.object, scopes) === "Object"; // `Object[key]` may be any of them.
        // `GlideRecord.prototype` and what becomes of it.
        return WRITES_MEMBERS.has(name) || (name === "prototype" && isNamed(unwrap(node.object), helpers));
      }
      case "Identifier":
        // The wrapper gives the script `A4S` as an argument.
        return (WRITES_ANYTHING.has(node.name) && !scopes.resolve(node)) || (node.name === "arguments" && !inFunction);
      case "WithStatement":
        return true;
      default:
        return false;
    }
  };
  const stack: Array<{ node: AnyNode; parent?: AnyNode; inFunction: boolean }> = scopes.program.node ? [{ node: scopes.program.node, inFunction: false }] : [];
  for (let top = stack.pop(); top; top = stack.pop()) {
    const { node, parent } = top;
    const inFunction = top.inFunction || node.type === "FunctionDeclaration" || node.type === "FunctionExpression";
    if (mayReplace(node, parent, inFunction)) {
      // A copy into a new object writes nothing else: `Object.assign({}, a)`.
      if (!isCopyCallee(node, parent, scopes)) return true;
    }
    const isCopy = node.type === "CallExpression" && isCopyCallee(node.callee, node, scopes);
    for (const { key, node: child } of childrenOf(node)) {
      if (!isCopy && !staysInSight(node, key, parent, holds) && isKept(child)) return true;
      stack.push({ node: child, parent: node, inFunction });
    }
  }
  return false;
}

/** `Object.assign` called with a new object to copy into. */
const isCopyCallee = (node: AnyNode, parent: AnyNode | undefined, scopes: ScopeAnalysis): boolean =>
  parent?.type === "CallExpression" &&
  parent.callee === node &&
  globalName(node, scopes) === "Object.assign" &&
  parent.arguments[0]?.type === "ObjectExpression";
