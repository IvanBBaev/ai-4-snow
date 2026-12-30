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
// put there. Its record stays one on its table for every rule, marked so that no check or limit on it
// vouches for anything (values.ts `isHanded`, FIX-201), and a write on it is also one on a table the
// analyzer cannot resolve, beside the table's own rules, wherever the write stands (global-names.ts,
// unresolved-table.ts), unless the assignment provably runs before the name's only read
// ({@link mayHoldOther}).

import type { AnyNode } from "../../vendor/acorn/acorn.mjs";
import { childrenOf, staticPropertyName, unwrap } from "./ast.js";
import { serverGlobal } from "./api.js";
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

/**
 * The members the wrapper defines on `A4S` (protocol.ts, `prelude`; a protected instance's lacks
 * the write helpers): only these, read or called where they are named, hand nothing out (FIX-141).
 */
export const A4S_OWN_MEMBERS: ReadonlySet<string> = new Set(["version", "params", "mustInsert", "mustUpdate", "table", "count", "assertSchema"]);

/** The unary operators that turn a value into a number, by a method of the value itself. */
const TO_NUMBER: ReadonlySet<string> = new Set(["+", "-", "~"]);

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

const replacedItself = new WeakMap<ScopeAnalysis, boolean>();

/**
 * True when the script may have put something else in the place of `A4S.table` on `A4S` itself, of
 * its other helpers, or of the class of its record: as {@link mayReplaceTable}, but a primitive
 * written to a member of `A4S` other than those names, which no function can be, does not count,
 * and `A4S` given to a name the script does not declare does where the script calls code the
 * analyzer does not see: that name is a member of the global object, which such code may read,
 * whatever FIX-140's proof shows of the name's own read (FIX-141). So does a use that gives `A4S`
 * to a method it inherits (FIX-244). Read once.
 */
export function mayReplaceHelper(scopes: ScopeAnalysis): boolean {
  let may = replacedItself.get(scopes);
  if (may === undefined) replacedItself.set(scopes, (may = findReplaced(scopes, true)));
  return may;
}

/** A value no function can be: a literal that is not a regular expression, a template, a number's sign. */
const isPrimitive = (node: AnyNode): boolean => {
  const value = unwrap(node);
  if (value.type === "Literal") return !("regex" in value && value.regex);
  if (value.type === "TemplateLiteral") return true;
  return value.type === "UnaryExpression" && value.operator !== "delete" && isPrimitive(value.argument);
};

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
function findReplaced(scopes: ScopeAnalysis, itself = false): boolean {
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
  // For `A4S` itself (FIX-141): `A4S` given to a name the script does not declare is a member of the
  // global object, where code the analyzer does not see may read it; so it counts where the script
  // calls such code, whatever FIX-140's proof shows of the name's own read.
  const globalNames = new Set(
    itself ? scopes.bindings.filter((binding) => binding.kind === "implicit" && heldBy(binding, scopes) === HELPER).map((binding) => binding.name) : [],
  );
  const heldGlobally = globalNames.size > 0;
  /** `A4S`, or a name the script gave it without declaring one, read as a member of the global object (`a = A4S; this.a`). */
  const isHelperValue = (value: AnyNode): boolean => {
    const node = unwrap(value);
    if (isHelper(node, scopes)) return true;
    if (node.type !== "MemberExpression" || !globalNames.has(staticPropertyName(node) ?? "")) return false;
    const object = unwrap(node.object);
    return object.type === "ThisExpression" || isNamed(object, objects);
  };
  /**
   * For `A4S` itself (FIX-244): a use of `A4S`, the child `key` of `node`, that may run what the object
   * prototype holds with `A4S` as its `this`: a member the wrapper does not define, read or called, a
   * join, an operator that makes it a number, or a comparison or other operator between two values.
   * Every such operator counts, also one that runs nothing (`A4S === null`), as on the text scan. A
   * primitive written to such a member is not counted.
   */
  const runsInherited = (node: AnyNode, key: string, child: AnyNode, parent: AnyNode | undefined): boolean => {
    if (!itself || !isHelperValue(child)) return false;
    if (node.type === "BinaryExpression") return true;
    if (node.type === "UnaryExpression") return TO_NUMBER.has(node.operator);
    if (node.type !== "MemberExpression" || key !== "object") return false;
    const name = staticPropertyName(node);
    if (name === undefined || A4S_OWN_MEMBERS.has(name)) return false;
    return !(parent?.type === "AssignmentExpression" && parent.operator === "=" && parent.left === node && isPrimitive(parent.right));
  };
  /** A call, `new` or tag of code the analyzer does not see: rooted at `this`, at the global object, or at a global the catalogue does not know. */
  const callsUnseen = (node: AnyNode): boolean => {
    const called =
      node.type === "CallExpression" || node.type === "NewExpression" ? node.callee : node.type === "TaggedTemplateExpression" ? node.tag : undefined;
    let callee: AnyNode | undefined = called && unwrap(called);
    while (callee?.type === "MemberExpression") callee = unwrap(callee.object);
    if (callee?.type === "ThisExpression") return true;
    if (callee?.type !== "Identifier") return false;
    const binding = scopes.resolve(callee);
    if (binding && binding.kind !== "implicit") return false;
    if (GLOBAL_OBJECTS.has(callee.name)) return true;
    return callee.name !== HELPER && (!binding || heldBy(binding, scopes) !== HELPER) && serverGlobal(callee.name) === undefined;
  };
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
  /** True when a write to `target` (of `value`, where it is known) may replace the helper, or a variable that holds it through the global object. */
  const replaces = (target: AnyNode | null, value?: AnyNode): boolean => {
    if (!target) return false;
    const node = unwrap(target);
    if (node.type === "AssignmentPattern") return replaces(node.left);
    if (node.type !== "MemberExpression" || node.property.type === "PrivateIdentifier") return false;
    const object = unwrap(node.object);
    if (isOwn(object)) return false;
    // For `A4S` itself, a primitive is no function, under any name: in the helper's or its class's
    // place it makes the call fail, and gives no other record (FIX-141).
    if (itself && value !== undefined && isPrimitive(value)) return false;
    const name = staticPropertyName(node);
    if (name === undefined || REPLACES_TABLE.has(name) || helpers.has(name) || objects.has(name)) return true;
    // A function written on the helper gets it as its `this`.
    return isNamed(object, helpers);
  };
  const mayReplace = (node: AnyNode, parent: AnyNode | undefined, inFunction: boolean): boolean => {
    switch (node.type) {
      case "AssignmentExpression":
        return replaces(node.left, node.operator === "=" ? node.right : undefined);
      case "ForInStatement":
      case "ForOfStatement":
        return replaces(node.left);
      case "UpdateExpression":
      case "RestElement":
        return replaces(node.argument);
      case "UnaryExpression":
        return node.operator === "delete" && replaces(node.argument);
      case "ArrayPattern":
        return node.elements.some((element) => replaces(element));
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
    if (heldGlobally && callsUnseen(node)) return true;
    if (mayReplace(node, parent, inFunction)) {
      // A copy into a new object writes nothing else: `Object.assign({}, a)`.
      if (!isCopyCallee(node, parent, scopes)) return true;
    }
    const isCopy = node.type === "CallExpression" && isCopyCallee(node.callee, node, scopes);
    for (const { key, node: child } of childrenOf(node)) {
      if (!isCopy && !staysInSight(node, key, parent, holds) && isKept(child)) return true;
      if (runsInherited(node, key, child, parent)) return true;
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
