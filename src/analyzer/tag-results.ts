// What a template's tag returns, where the script may have changed it (FIX-108). Pure: no I/O.
//
// `` A4S.table`incident` `` has the value of `A4S.table('incident')` as long as the helper is the
// wrapper's own, and a step of a GlideQuery gives the query as long as no function of the script
// makes the result. Elsewhere the value of a tag stays partly unknown, so that the rules for a value
// the analyzer cannot tell apply too (fail closed).

import type { AnyNode } from "../../vendor/acorn/acorn.mjs";
import { scopeNamespace, serverGlobal } from "./api.js";
import { childrenOf, staticPropertyName, unwrap } from "./ast.js";
import type { Binding, Definition, ScopeAnalysis } from "./scope.js";
import { globalName } from "./values.js";

/**
 * The steps of a GlideQuery, its Stream and its Optional whose result no function or value of the
 * script makes. `get` may give what an earlier `map` made; `toArray` gives a list, which the
 * script may fill, and `find` may give what it put there.
 */
const OWN_STEPS: ReadonlySet<string> = new Set([
  ...["where", "whereNull", "whereNotNull", "orWhere", "orWhereNull", "orWhereNotNull", "orderBy", "orderByDesc", "limit"],
  ...["withAcls", "withSecurityDataFilters", "disableWorkflow", "disableAutoSysFields", "forceUpdate", "groupBy", "aggregate", "having"],
  ...["select", "selectOne", "getBy", "insert", "insertOrUpdate", "update", "updateMultiple", "deleteMultiple"],
  ...["count", "sum", "avg", "min", "max", "filter", "forEach", "ifPresent", "isPresent", "isEmpty"],
]);

export const isOwnStep = (method: string): boolean => OWN_STEPS.has(method);

/** Names through which a script reaches a function that writes the members of an object it is given. */
const WRITERS: ReadonlySet<string> = new Set([
  ...["Reflect", "assign", "defineProperty", "defineProperties", "setPrototypeOf", "__defineGetter__", "__defineSetter__", "__proto__"],
  ...["constructor", "eval", "Function"],
]);

/** The objects through which a script reaches {@link WRITERS} without their names. */
const HOLDERS: ReadonlySet<string> = new Set(["Object", "JSON", "global", "globalThis"]);

/** The functions of `Object` and `JSON` that only read what they are given; `parse` with one argument ({@link isReadByName}). */
const READERS: Readonly<Record<string, ReadonlySet<string>>> = {
  Object: new Set(["keys", "values", "entries", "freeze"]),
  JSON: new Set(["parse", "stringify"]),
};

/** Expressions whose value is never an object or a function. */
const PRIMITIVES: ReadonlySet<string> = new Set(["Literal", "TemplateLiteral", "BinaryExpression", "UnaryExpression", "UpdateExpression"]);

/** The methods of `gs` that ordinary scripts store in a field: each gives a string. */
const GS_TEXTS: ReadonlySet<string> = new Set([
  ...["getUserID", "getUserName", "getUserDisplayName", "getProperty", "getMessage", "now", "nowDateTime", "daysAgo", "daysAgoStart"],
  ...["daysAgoEnd", "hoursAgo", "minutesAgo", "beginningOfToday", "endOfToday", "generateGUID"],
]);

/** The members that Rhino adds to them. */
const RHINO_BUILT_INS: ReadonlySet<string> = new Set(["toSource", "equals", "equalsIgnoreCase"]);
const BUILT_INS: readonly object[] = [Object, Array, String, Number, Boolean].map((type) => type.prototype as object);
/** A member that every object, list, text or number has, so a path reaches no function without one. */
const isBuiltInMember = (name: string): boolean => RHINO_BUILT_INS.has(name) || BUILT_INS.some((prototype) => name in prototype);

/**
 * True when a name the script gives a value is, or may be, the platform's own: the helpers and the
 * classes look it up when they run. A name nobody declares is a member of the global object, where
 * any class or script include may have it; a declared one is too with `--raw`, at the top level.
 */
const replacesGlobal = ({ name, kind }: Binding): boolean =>
  kind === "implicit"
    ? /^[A-Z]/.test(name) || serverGlobal(name) !== undefined || scopeNamespace(name) !== undefined
    : name === "A4S" || name === "gs" || name === "global" || (/^[A-Z]/.test(name) && serverGlobal(name) !== undefined);

/** The assignments that may leave the right side's value itself; any other operator leaves a primitive. */
const STORES: ReadonlySet<string> = new Set(["=", "||=", "&&=", "??="]);

/**
 * True when the script may have put a value of its own in a member of an object that is not its own,
 * such as a helper of `A4S`, a method of a platform class or a field of a record, or in a global of
 * the platform. One pass over the program.
 */
export function replacesMembers(scopes: ScopeAnalysis): boolean {
  if (scopes.bindings.some(replacesGlobal)) return true;
  /** Whether `node` is a variable whose every write passes `test`; asked once per variable, which a script may name at each write. */
  const everyWrite = (test: (definition: Definition) => boolean): ((node: AnyNode) => boolean) => {
    const known = new Map<Binding, boolean>();
    return (node) => {
      const binding = node.type === "Identifier" ? scopes.resolve(node) : undefined;
      if (!binding) return false;
      let passes = known.get(binding);
      if (passes === undefined) known.set(binding, (passes = binding.definitions.length > 0 && binding.definitions.every(test)));
      return passes;
    };
  };
  /** A variable that only ever holds an object or a list the script writes in place. */
  const isOwnObject = everyWrite(({ value }) => value?.type === "ObjectExpression" || value?.type === "ArrayExpression");
  /** A counter: a variable that starts at a number and is only counted up or down. */
  const isCounter = everyWrite(({ node: write, value }) => write.type === "UpdateExpression" || (value?.type === "Literal" && typeof value.value === "number"));

  /** A primitive, a named run parameter (JSON data), or a string `gs` gives: never a function of the script's own. */
  const isData = (expr: AnyNode): boolean => {
    const value = unwrap(expr);
    if (PRIMITIVES.has(value.type)) return true;
    if (value.type === "MemberExpression") return isRunParameter(value);
    if (value.type !== "CallExpression") return false;
    const callee = unwrap(value.callee);
    if (callee.type !== "MemberExpression" || !GS_TEXTS.has(staticPropertyName(callee) ?? "") || globalName(callee.object, scopes) !== "gs") return false;
    // A method may give back what it is given: the default of `getProperty`.
    return value.arguments.every((arg) => arg.type !== "SpreadElement" && isData(arg));
  };
  /** `A4S.params.…`, each step a written name: a script may fill a list, and a name that lists or texts have too is a method. */
  const isRunParameter = (member: AnyNode): boolean => {
    const names: string[] = [];
    let object = member;
    for (; object.type === "MemberExpression"; object = unwrap(object.object)) {
      if (object.computed || object.property.type !== "Identifier") return false;
      names.push(object.property.name);
    }
    if (object.type !== "Identifier" || globalName(object, scopes) !== "A4S" || names.pop() !== "params") return false;
    return names.length > 0 && !names.some(isBuiltInMember);
  };

  /** A name in brackets that may be one of {@link WRITERS} or {@link HOLDERS}. */
  const mayNameWriter = (key: AnyNode): boolean => {
    const name = joinedText(key);
    return name === undefined ? !isCounter(key) : WRITERS.has(name) || HOLDERS.has(name);
  };

  const replaces = (node: AnyNode, parent: AnyNode | undefined, key: string): boolean => {
    switch (node.type) {
      case "WithStatement":
      // A field of a class is written on the object its constructor returns.
      case "PropertyDefinition":
        return true;
      case "Literal":
        return typeof node.value === "string" && (WRITERS.has(node.value) || HOLDERS.has(node.value));
      case "Identifier":
        return WRITERS.has(node.name) || (HOLDERS.has(node.name) && !isReadByName(node, parent, key));
      case "ThisExpression":
        return !isReadByName(node, parent, key);
      case "MemberExpression":
        // `JSON.parse` with a second argument writes what that function returns into the members of what it reads.
        if (staticPropertyName(node) === "parse" && unwrap(node.object).type === "Identifier" && globalName(unwrap(node.object), scopes) === "JSON") {
          if (parent?.type !== "CallExpression" || key !== "callee" || parent.arguments.length !== 1 || parent.arguments[0]!.type === "SpreadElement")
            return true;
        }
        return node.computed && mayNameWriter(node.property);
      case "Property":
      case "MethodDefinition":
        return node.computed && mayNameWriter(node.key);
      case "AssignmentExpression": {
        const target = unwrap(node.left);
        return target.type === "MemberExpression" && STORES.has(node.operator) && !isData(node.right) && !isOwnObject(target.object);
      }
      case "ObjectPattern":
        return node.properties.some((property) => property.type === "Property" && isMember(property.value));
      case "ArrayPattern":
        return node.elements.some(isMember);
      case "RestElement":
        return isMember(node.argument);
      case "AssignmentPattern":
      case "ForInStatement":
      case "ForOfStatement":
        return isMember(node.left);
      default:
        return false;
    }
  };

  const stack: Array<{ node: AnyNode; parent?: AnyNode; key: string }> = scopes.program.node ? [{ node: scopes.program.node, key: "" }] : [];
  for (let next = stack.pop(); next; next = stack.pop()) {
    if (replaces(next.node, next.parent, next.key)) return true;
    for (const child of childrenOf(next.node)) stack.push({ node: child.node, parent: next.node, key: child.key });
  }
  return false;
}

const isMember = (node: AnyNode | null): boolean => node !== null && unwrap(node).type === "MemberExpression";

/** `this`, `global`, `Object` or `JSON` as the object of a member whose name is written and reaches no {@link WRITERS}. */
function isReadByName(node: AnyNode, parent: AnyNode | undefined, key: string): boolean {
  if (parent?.type !== "MemberExpression" || key !== "object") return false;
  const name = staticPropertyName(parent);
  return name !== undefined && (node.type !== "Identifier" || (READERS[node.name]?.has(name) ?? true));
}

/** The text of literals joined by `+`; undefined for anything else. */
function joinedText(node: AnyNode): string | undefined {
  // Without recursion on the left side: a joined text may have any number of parts.
  const parts: string[] = [];
  let rest = node;
  for (; rest.type === "BinaryExpression" && rest.operator === "+"; rest = rest.left) {
    const { right } = rest;
    if (right.type !== "Literal" || typeof right.value !== "string") return undefined;
    parts.push(right.value);
  }
  if (rest.type !== "Literal" || (typeof rest.value !== "string" && typeof rest.value !== "number")) return undefined;
  return String(rest.value) + parts.reverse().join("");
}
