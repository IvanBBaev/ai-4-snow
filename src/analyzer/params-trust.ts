// What a script may do to the run's parameters and to the platform's `trim` (FIX-159; the never
// rule's trust of the parameters, FIX-110). Pure: no I/O.
//
// The wrapper runs the script as the body of a non-strict function whose first parameter is `A4S`
// (src/protocol.ts), and `A4S.params` is a plain object of the run's parameters, each `--file`'s
// text under its name. `params`: `A4S.params.<name>` gives the run's parameter wherever the script
// reads it. Not so (fail closed) where the script:
//   - writes, updates, deletes, loops or destructures into a chain of members or calls that starts
//     at `A4S` (`A4S.params.t = …`, `A4S.params.valueOf().t = …`), or assigns `A4S` itself;
//   - uses `A4S` other than as the object of a member read by a name, or `A4S.params` other than as
//     the object of a member read (an alias, an argument);
//   - calls a member of `A4S.params`, which has no methods of its own (`__defineGetter__`, or
//     `valueOf()`, which hands it out), or one of `A4S` other than the wrapper's own;
//   - uses its own top-level `arguments`, whose first element is the `A4S` parameter, or names a
//     member `caller` or `__parent__`, which reach the wrapper's function and scope;
//   - names a function that defines, copies or sets members or prototypes, or hands out a getter
//     ({@link MEMBER_WRITERS}: `Object.defineProperty`, `Object.assign`, `__defineGetter__`, …), or
//     uses `Reflect` or `Proxy`: through a value the analyzer does not follow it may reach the
//     parameters or a member of them;
//   - has a `with` or a direct `eval`, where any name may stand for another.
// `trim`: `.trim()` is the platform's own `String.prototype.trim` as well. Not so where the
// parameters are not, or the script writes a member named `trim`, names a prototype
// ({@link PROTOTYPE_NAMES}), or reaches a member by a name the analyzer cannot read (which may be a
// prototype or a writer of members) on anything but a record, a query or an array or object
// literal, other than by a number or by the key of a `for … in` loop over the same variable; nor
// where it may run code from a string the analyzer does not read, which may replace `trim`
// (review rounds 2 and 3): this test declines early where it names, as a variable, a member or a
// key, a global or a method whose rule is EXEC-DYNAMIC or EXEC-JAVA (`eval`, `Function`, an
// evaluator, `Packages`, `java`, a script include loaded by a computed name), or one of Rhino's own
// ways to Java and code ({@link CODE_NAMES}), or a string, a template, a regular expression or a
// call's argument the value model folds holds a query's script value (`javascript:`, or a piece of
// it of at least MIN_KEYWORD_PART letters at a part's edge, {@link holdsQueryScript}); and after
// the walk a write named through `.trim()` holds wherever one of {@link CODE_FROM_STRING} reports
// (unresolved-table.ts `holdTrimmed`), so the trust is no wider than the analyzer's own detection.
// What code outside the script does (a script include, the instance) and a query's script value
// built at run time are not seen: SECURITY.md's limits.

import type { AnyNode, MemberExpression } from "../../vendor/acorn/acorn.mjs";
import { lookupGlobal, methodsNamed } from "./api.js";
import { childrenOf, isFunction, isVariableName, unwrap } from "./ast.js";
import { endsWithKeywordStart, hasKeyword, isKeywordPiece, startsWithKeywordEnd } from "./encoded-query.js";
import { JAVA_ROOTS } from "./java-roots.js";
import { memberNameOf } from "./invocations.js";
import type { Binding, ScopeAnalysis } from "./scope.js";
import { mayBeOther, type Values } from "./values.js";

/** The wrapper's own members (`API` in src/protocol.ts): any other use of A4S may re-point them (FIX-041). */
export const A4S_MEMBERS: ReadonlySet<string> = new Set(["version", "params", "table", "count", "assertSchema", "mustInsert", "mustUpdate"]);

/** Functions that define, copy or set members or prototypes, or hand out a getter or a setter, by their names (FIX-041's). */
const MEMBER_WRITERS: ReadonlySet<string> = new Set([
  "defineProperty",
  "defineProperties",
  "setPrototypeOf",
  "__defineGetter__",
  "__defineSetter__",
  "getOwnPropertyDescriptor",
  "getOwnPropertyDescriptors",
  "__lookupGetter__",
  "__lookupSetter__",
  "assign",
  "extend",
  "extendsObject",
]);

/** Member names that reach a prototype, or the constructor whose `prototype` it is. */
const PROTOTYPE_NAMES: ReadonlySet<string> = new Set(["prototype", "__proto__", "constructor", "getPrototypeOf"]);

/** Member names that reach the calling function or a function's scope, the wrapper's among them (B-227). */
const SCOPE_NAMES: ReadonlySet<string> = new Set(["caller", "__parent__"]);

/**
 * The rules of code from a string the analyzer does not read: a global or a method of one of them
 * runs such code, and where one reports in the script, a write named through `.trim()` holds
 * (unresolved-table.ts `holdTrimmed`, review round 3).
 */
export const CODE_FROM_STRING: ReadonlySet<string | null> = new Set(["EXEC-DYNAMIC", "EXEC-JAVA", "EXEC-QUERY-SCRIPT"]);

/** Java's ways, the one set of java-roots.ts (review round 3), and Rhino's evaluator, which the catalogue names no global or method for. */
const CODE_NAMES: ReadonlySet<string> = new Set([...JAVA_ROOTS, "evaluateString"]);

/**
 * True when a text may be, or be part of, a query's script value (`javascript:`), as EXEC-QUERY-SCRIPT
 * reads a literal: the keyword itself, or a piece of it at least MIN_KEYWORD_PART long that text
 * beside it may complete (FIX-159 review round 2).
 */
export const holdsQueryScript = (text: string): boolean => hasKeyword(text) || isKeywordPiece(text) || endsWithKeywordStart(text) || startsWithKeywordEnd(text);

const codeNames = new Map<string, boolean>();
/**
 * True for a name that runs code from a string the analyzer does not read: a global or a method whose
 * rule is one of {@link CODE_FROM_STRING}, or one of {@link CODE_NAMES} (FIX-159 review rounds 2 and 3;
 * FIX-265, for what may change the global object before a query's script value runs).
 */
export function runsCode(name: string): boolean {
  let answer = codeNames.get(name);
  if (answer === undefined) {
    answer =
      CODE_NAMES.has(name) ||
      lookupGlobal(name).some((entry) => CODE_FROM_STRING.has(entry.rule)) ||
      methodsNamed(name).some((entry) => CODE_FROM_STRING.has(entry.rule));
    codeNames.set(name, answer);
  }
  return answer;
}

/** Variables a number is followed through, and operators deep, at most: past them it is no number. */
const MAX_NUMBER_STEPS = 32;

export interface ParamsTrust {
  /** `A4S.params.<name>` gives the run's parameter wherever the script reads it. */
  readonly params: boolean;
  /** `.trim()` is the platform's own `String.prototype.trim`, and the parameters are the run's. */
  readonly trim: boolean;
}

/** What the walk and its finish both give. */
export interface TrustContext {
  readonly program: AnyNode;
  readonly scopes: ScopeAnalysis;
  readonly values: Values;
}

const trusted = new WeakMap<AnyNode, ParamsTrust>();

/** What the script may do to the run's parameters and to `trim` (the module comment); read once for each program. */
export function paramsTrust(ctx: TrustContext): ParamsTrust {
  const known = trusted.get(ctx.program);
  if (known) return known;
  const { scopes, values } = ctx;
  let params = true;
  let trim = true;

  /** A name the script does not declare: a global, also where it assigns it. */
  const isGlobal = (id: AnyNode): boolean => {
    if (id.type !== "Identifier") return false;
    const binding = scopes.resolve(id);
    return binding === undefined || binding.kind === "implicit";
  };
  const isA4S = (node: AnyNode): boolean => node.type === "Identifier" && node.name === "A4S" && isGlobal(node);
  const isParams = (node: AnyNode): boolean => node.type === "MemberExpression" && isA4S(unwrap(node.object)) && memberNameOf(node, values) === "params";
  /** The start of a chain of members and calls: `A4S` for `A4S.params.valueOf().t`. */
  const rootOf = (node: AnyNode): AnyNode => {
    let at = unwrap(node);
    while (at.type === "MemberExpression" || at.type === "CallExpression") at = unwrap(at.type === "MemberExpression" ? at.object : at.callee);
    return at;
  };
  /** A text that may be a query's script value: code the platform runs from it. */
  const text = (value: string | undefined): void => {
    if (value !== undefined && holdsQueryScript(value)) trim = false;
  };

  /** A number, a boolean, null or undefined whatever the script does: a literal, arithmetic, a variable every write of which is one (a loop counter). */
  const numeric = (expr: AnyNode, seen: Set<Binding>, depth = 0): boolean => {
    const e = unwrap(expr);
    if (depth >= MAX_NUMBER_STEPS) return false;
    const of = (part: AnyNode): boolean => numeric(part, seen, depth + 1);
    switch (e.type) {
      case "Literal":
        return e.regex === undefined && (e.bigint !== undefined || e.value === null || typeof e.value === "number" || typeof e.value === "boolean");
      case "UnaryExpression":
        return e.operator !== "typeof";
      case "UpdateExpression":
        return true;
      case "BinaryExpression":
        return e.operator !== "+" || (of(e.left) && of(e.right));
      case "LogicalExpression":
        return of(e.left) && of(e.right);
      case "ConditionalExpression":
        return of(e.consequent) && of(e.alternate);
      case "SequenceExpression":
        return of(e.expressions[e.expressions.length - 1]!);
      case "Identifier": {
        const binding = scopes.resolve(e);
        if (!binding || binding.kind === "implicit") return false;
        // A variable that reaches itself (`i = i + 1`) is a number on that path when its other writes are.
        if (seen.has(binding)) return true;
        if (seen.size >= MAX_NUMBER_STEPS) return false;
        seen.add(binding);
        return binding.definitions.every((d) => {
          if (d.kind === "update") return true;
          if (d.kind === "compound") return d.operator !== "+=" || (d.node.type === "AssignmentExpression" && of(d.node.right));
          return (d.kind === "init" || d.kind === "assign") && d.value !== undefined && of(d.value);
        });
      }
      default:
        return false;
    }
  };

  /** `o[k]` in the body of `for (k in o)`, `o` a variable written at most once: an own or enumerable member of `o`, never a prototype or a built-in function. */
  const forInKey = (member: MemberExpression): boolean => {
    const key = unwrap(member.property);
    const object = unwrap(member.object);
    if (key.type !== "Identifier" || object.type !== "Identifier") return false;
    const k = scopes.resolve(key);
    const o = scopes.resolve(object);
    if (!k || !o || k.kind === "implicit" || o.kind === "implicit" || k.definitions.length !== 1 || o.definitions.length > 1) return false;
    const [definition] = k.definitions;
    const loop = definition!.node;
    if (definition!.kind !== "iterate" || loop.type !== "ForInStatement") return false;
    const right = unwrap(loop.right);
    return right.type === "Identifier" && scopes.resolve(right) === o && member.start >= loop.body.start && member.end <= loop.body.end;
  };

  /** A receiver no member of which by an unread name is a prototype or a writer the script can reach on: a record, a query, an array or object literal. */
  const plainReceiver = (node: AnyNode): boolean =>
    values.valueOf(node).every((v) => (v.kind === "GR" || v.kind === "GQ" || v.kind === "Plain") && !mayBeOther(v));

  const named = (name: string): void => {
    if (SCOPE_NAMES.has(name)) params = false;
    if (MEMBER_WRITERS.has(name)) params = trim = false;
    if (PROTOTYPE_NAMES.has(name) || runsCode(name)) trim = false;
  };

  /** A member reached by a name the analyzer cannot read: a write, a call or a pattern's key (`read` false), or a read. */
  const unread = (member: MemberExpression | undefined, key: AnyNode, read: boolean): void => {
    if (numeric(key, new Set())) return;
    if (member && plainReceiver(member.object)) return;
    if (member && read && forInKey(member)) return;
    trim = false;
  };

  /** A member written, updated, deleted, looped into or destructured into, or `A4S` itself. */
  const written = (node: AnyNode | null | undefined): void => {
    if (!node) return;
    const at = unwrap(node);
    if (isA4S(rootOf(at))) params = false;
    if (at.type === "MemberExpression" && memberNameOf(at, values) === "trim") trim = false;
  };

  const writeTargets = new Set<AnyNode>();
  const target = (node: AnyNode | null | undefined): void => {
    if (!node) return;
    written(node);
    writeTargets.add(unwrap(node));
  };

  const stack: Array<{ node: AnyNode; parent: AnyNode | undefined; key: string; inFunction: boolean }> = [
    { node: ctx.program, parent: undefined, key: "", inFunction: false },
  ];
  while (stack.length > 0 && (params || trim)) {
    const { node, parent, key, inFunction } = stack.pop()!;
    switch (node.type) {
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
      case "Property":
        if (parent?.type === "ObjectPattern") {
          target(node.value);
          // A pattern reads its source's members by its keys.
          const name = node.computed
            ? values.stringOf(node.key)
            : node.key.type === "Identifier"
              ? node.key.name
              : node.key.type === "Literal"
                ? String(node.key.value)
                : undefined;
          if (name === undefined) unread(undefined, node.key, false);
          else named(name);
        }
        break;
      case "ArrayPattern":
        for (const element of node.elements) target(element);
        break;
      case "AssignmentPattern":
        target(node.left);
        break;
      case "RestElement":
        target(node.argument);
        break;
      case "WithStatement":
        params = trim = false;
        break;
      // A query's script value, written in place or folded from parts (review round 2).
      case "Literal":
        text(typeof node.value === "string" ? node.value : node.regex?.pattern);
        break;
      case "TemplateLiteral":
        for (const quasi of node.quasis) text(quasi.value.cooked ?? quasi.value.raw);
        break;
      case "CallExpression":
      case "NewExpression":
      case "TaggedTemplateExpression": {
        if (node.type !== "TaggedTemplateExpression")
          for (const argument of node.arguments) if (argument.type !== "SpreadElement") text(values.stringOf(argument));
        const callee = unwrap(node.type === "TaggedTemplateExpression" ? node.tag : node.callee);
        if (callee.type === "MemberExpression") {
          const object = unwrap(callee.object);
          // `A4S.params` has no methods of its own, and `A4S` only the wrapper's.
          if (isParams(object)) params = false;
          if (isA4S(object) && !A4S_MEMBERS.has(memberNameOf(callee, values) ?? "")) params = false;
          // A call by a name the analyzer cannot read may run a writer of members.
          if (memberNameOf(callee, values) === undefined) unread(callee, callee.property, false);
        }
        // A direct `eval` runs in the script's own scope.
        if (node.type === "CallExpression" && callee.type === "Identifier" && callee.name === "eval" && isGlobal(callee)) params = false;
        break;
      }
      case "MemberExpression": {
        if (isParams(node) && !(parent?.type === "MemberExpression" && parent.object === node)) params = false;
        const name = memberNameOf(node, values);
        if (name !== undefined) named(name);
        else {
          const call = (parent?.type === "CallExpression" && parent.callee === node) || (parent?.type === "TaggedTemplateExpression" && parent.tag === node);
          // A call's own callee is judged at the call; a write target, here, as no read.
          if (!call) unread(node, node.property, !writeTargets.has(node));
        }
        break;
      }
      case "Identifier":
        if (parent && isVariableName(parent, key)) {
          if (isA4S(node) && !(parent.type === "MemberExpression" && parent.object === node && memberNameOf(parent, values) !== undefined)) params = false;
          // The script's own top-level `arguments`: its first element is the wrapper's `A4S` parameter.
          if (node.name === "arguments" && !inFunction) params = false;
          if (isGlobal(node)) {
            if (node.name === "Reflect" || node.name === "Proxy") params = trim = false;
            else if (runsCode(node.name)) trim = false;
          }
        }
        break;
    }
    const inner = inFunction || (isFunction(node) && node.type !== "ArrowFunctionExpression");
    for (const child of childrenOf(node)) stack.push({ node: child.node, parent: node, key: child.key, inFunction: inner });
  }
  const answer: ParamsTrust = { params, trim: params && trim };
  trusted.set(ctx.program, answer);
  return answer;
}
