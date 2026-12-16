// Names a script may change or call through the global object, where no definition of the variable
// shows it (B-036, unresolved-table.ts). Pure: no I/O.
//
// A name the script assigns but never declares (`gr = new GlideRecord('x_acme_request')`) is a
// property of the global object, so `this.gr = …`, `global.gr = …` and a member of any other
// value that may be that object write it too, and `global.close(gr)` calls the function it holds.
// The value model (values.ts) reads the variable's own definitions only. So does it for a name the
// script only reads (`GlideRecord`, `A4S.table`), which `global.GlideRecord = …` replaces. With
// `--raw` no wrapper's function is around the script: its declared top-level names are properties too.
//
// Fail closed: a member of that name written, updated, deleted or destructured into on any value
// counts, and so does a member whose name the analyzer cannot resolve on `this`, `global` or a
// value that may be one of them. Which values may be one: a variable is followed through its own
// definitions; once `this`, `global` or such a variable goes anywhere else (an argument, a returned
// value, an object's member, an array), every value the analyzer cannot type may be. For a function,
// reading the member counts too: it may then be called.
//
// Not seen is a change no member of the script's text shows: a platform function that writes the
// members it is given (`Object.assign`, `Object.defineProperty`, `Reflect.set`), and code outside
// the script that gets the global object.
//
// A name the script assigns `A4S` without declaring it may hold another value at any read, so it
// counts as changed too, unless its one assignment provably runs before its one read with nothing
// before or between them that may run code (helper-alias.ts `mayHoldOther`, FIX-140).

import type { AnyNode, MemberExpression, ObjectPattern } from "../../../vendor/acorn/acorn.mjs";
import { stripGlobal } from "../api.js";
import { calledMember, isAssignTarget, staticPropertyName } from "../ast.js";
import { mayHoldOther } from "../helper-alias.js";
import { memberNameOf } from "../invocations.js";
import type { Binding } from "../scope.js";
import { aliasedGlobalName, globalName } from "../values.js";
import type { FinishContext, WalkContext, WalkRule } from "../walk.js";
import { unwrap } from "./records.js";

/** Variables followed from one value to the next, at most: past it the value may have changed. */
const MAX_VALUE_STEPS = 256;
/** Expressions a value is followed out of, at most (`a || b || …`): past it the value may go anywhere. */
const MAX_FLOW_STEPS = 64;
/** The methods whose first argument the value model reads: the table of `A4S.table(t)` and `GlideQuery.parse(t, q)`. */
const TABLE_METHODS: ReadonlySet<string> = new Set(["table", "parse"]);
/** Expressions whose value is one of their parts' own. */
export const PASSES_VALUE: ReadonlySet<string> = new Set(["ConditionalExpression", "LogicalExpression", "AssignmentExpression", "SequenceExpression"]);
const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(["global", "globalThis"]);

export interface GlobalNames {
  /** Joins the shared walk: records the members the script writes and reads. */
  readonly rule: WalkRule;
  /** True when a name the value of `expr` depends on may be written through the global object. */
  mayChange(expr: AnyNode, ctx: FinishContext): boolean;
  /** True when the script writes the platform global or its member that `callee` names (`gs.info = …`, `global.gs = …`). */
  mayReplace(callee: AnyNode, ctx: FinishContext): boolean;
  /** True when the function a variable holds may be reached as a member of the global object. */
  mayBeReached(binding: Binding, ctx: FinishContext): boolean;
}

/**
 * True when the value of the node being entered may go where the analyzer does not follow it: not as
 * a member's object, the value of a variable's plain definition, an operand or a test.
 */
function goesAway(node: AnyNode, ctx: WalkContext): boolean {
  let child = node;
  for (let steps = 0; steps < MAX_FLOW_STEPS; steps++) {
    const parent = ctx.ancestors[ctx.ancestors.length - 1 - steps];
    switch (parent?.type) {
      case "MemberExpression":
        return parent.object !== child;
      case "AssignmentExpression":
        // `o.g = g = this`: the value of an assignment goes on.
        if (parent.left === child) return false;
        if (parent.left.type !== "Identifier") return true;
        break;
      case "ConditionalExpression":
        if (parent.test === child) return false;
        break;
      case "SequenceExpression":
        if (parent.expressions[parent.expressions.length - 1] !== child) return false;
        break;
      case "LogicalExpression":
      case "ChainExpression":
      case "ParenthesizedExpression":
        break;
      case "VariableDeclarator":
      case "ExpressionStatement":
      case "UnaryExpression":
      case "BinaryExpression":
      case "IfStatement":
      case "WhileStatement":
      case "DoWhileStatement":
      case "ForStatement":
        return false;
      default:
        return true;
    }
    child = parent;
  }
  return true;
}

/** The expressions whose value the value model gives `node` (values.ts `valueOf`); a variable's definitions are not among them. */
export function valueParts(node: AnyNode): readonly AnyNode[] {
  switch (node.type) {
    case "NewExpression":
      return node.arguments[0] ? [node.callee, node.arguments[0]] : [node.callee];
    // A tag gives its call's value (FIX-108): a template's text is its table, and one with `${…}` names none.
    case "TaggedTemplateExpression": {
      const tag = calledMember(node);
      return tag ? [tag] : [];
    }
    case "CallExpression": {
      const callee = calledMember(node);
      if (!callee) return [];
      const name = callee.property.type === "Identifier" && !callee.computed ? callee.property.name : undefined;
      const table = node.arguments[0];
      return table && (name === undefined || TABLE_METHODS.has(name)) ? [callee, table] : [callee];
    }
    case "MemberExpression":
      return node.computed ? [node.object, node.property] : [node.object];
    case "ConditionalExpression":
      return [node.consequent, node.alternate];
    case "LogicalExpression":
    case "BinaryExpression":
      return [node.left, node.right];
    case "AssignmentExpression":
      return [node.right];
    case "SequenceExpression":
      return node.expressions.slice(-1);
    case "TemplateLiteral":
      return node.expressions;
    case "ChainExpression":
    case "ParenthesizedExpression":
      return [node.expression];
    default:
      return [];
  }
}

export function globalNames(options: { raw?: boolean } = {}): GlobalNames {
  /** Member names written, updated, deleted or destructured into. */
  const written = new Set<string>();
  /** Member names read or written, and the keys a pattern takes. */
  const named = new Set<string>();
  /** The members of platform globals the script writes, by their whole name (`A4S.table`). */
  const replaced = new Set<string>();
  /** The names the script writes on the global object itself: `global.gs = …`, or `this.gs = …` outside any function. */
  const onGlobal = new Set<string>();
  /** The platform globals the script writes a member of whose name the analyzer cannot resolve: any member may be replaced (FIX-089). */
  const replacedAny = new Set<string>();
  /** The objects of members whose name the analyzer cannot resolve. */
  const unnamed: Array<{ object: AnyNode | undefined; write: boolean }> = [];
  /** `this` or `global` goes where the analyzer does not follow it: any value it cannot type may be one. */
  let escapes = false;
  /** The variables that go there: when one of them may be `this` or `global`, that goes there too. */
  const handedOn: AnyNode[] = [];

  const visitMember = (node: MemberExpression, ctx: WalkContext): void => {
    const write = isAssignTarget(node, ctx) || (ctx.parent?.type === "UnaryExpression" && ctx.parent.operator === "delete");
    if (node.property.type === "PrivateIdentifier") return;
    const owner = write ? (globalName(node.object, ctx.scopes) ?? aliasedGlobalName(node.object, ctx.scopes)) : undefined;
    const names =
      !node.computed && node.property.type === "Identifier"
        ? [node.property.name]
        : ctx.valueOf(node.property).map((v) => (v.kind === "Str" ? v.value : undefined));
    if (names.includes(undefined)) {
      // A number is no variable's name (`list[0]`).
      if (node.property.type === "Literal") return;
      unnamed.push({ object: node.object, write });
      if (owner !== undefined) replacedAny.add(stripGlobal(owner));
      return;
    }
    // `this.global` is the global object too.
    if (names.some((name) => GLOBAL_OBJECTS.has(name!)) && goesAway(node, ctx)) escapes = true;
    const isOnGlobal =
      write &&
      (owner === undefined
        ? unwrap(node.object).type === "ThisExpression" && !ctx.ancestors.some((a) => a.type === "FunctionDeclaration" || a.type === "FunctionExpression")
        : GLOBAL_OBJECTS.has(owner));
    for (const name of names as string[]) {
      named.add(name);
      if (isOnGlobal) onGlobal.add(name);
      if (write) written.add(name);
      if (owner !== undefined) replaced.add(`${stripGlobal(owner)}.${name}`);
    }
  };

  const visitPattern = (node: ObjectPattern, ctx: WalkContext): void => {
    for (const property of node.properties) {
      if (property.type !== "Property") continue;
      if (!property.computed && property.key.type === "Identifier") named.add(property.key.name);
      else if (property.key.type === "Literal") named.add(String(property.key.value));
      else {
        const parent = ctx.parent;
        const source = parent?.type === "VariableDeclarator" ? parent.init : parent?.type === "AssignmentExpression" ? parent.right : undefined;
        unnamed.push({ object: source ?? undefined, write: false });
      }
    }
  };

  const rule: WalkRule = {
    name: "global-names",
    enter: {
      MemberExpression: visitMember,
      ObjectPattern: visitPattern,
      ThisExpression(node, ctx) {
        escapes ||= goesAway(node, ctx);
      },
      Identifier(node, ctx) {
        if (escapes || ctx.key === "property" || ctx.key === "key" || !goesAway(node, ctx)) return;
        if (GLOBAL_OBJECTS.has(node.name) && !ctx.binding(node)) escapes = true;
        else handedOn.push(node);
      },
    },
  };

  const holders = new Map<Binding, boolean>();
  /** True when a value may be the global object; `seen` are the variables followed to it. */
  const mayBeGlobal = (expr: AnyNode | undefined, ctx: FinishContext, seen = new Set<Binding>()): boolean => {
    if (!expr) return escapes;
    const node = unwrap(expr);
    if (node.type === "ThisExpression") return true;
    if (node.type === "Identifier") {
      const binding = ctx.scopes.resolve(node);
      if (!binding) return GLOBAL_OBJECTS.has(node.name);
      const known = holders.get(binding);
      if (known !== undefined) return known;
      if (seen.has(binding)) return false;
      const isFirst = seen.size === 0;
      seen.add(binding);
      const answer =
        seen.size > MAX_VALUE_STEPS ||
        binding.definitions.some((d) => (d.value ? mayBeGlobal(d.value, ctx, seen) : d.kind !== "function" && d.kind !== "class" && escapes));
      // Within a cycle only a yes is certain.
      if (answer || isFirst) holders.set(binding, answer);
      return answer;
    }
    if (node.type === "MemberExpression" && GLOBAL_OBJECTS.has(staticPropertyName(node) ?? "")) return true;
    if (PASSES_VALUE.has(node.type)) return valueParts(node).some((part) => mayBeGlobal(part, ctx, seen));
    return escapes && ctx.valueOf(node).some((v) => v.kind === "Unknown");
  };

  let settled = false;
  /** Whether the global object goes where the analyzer does not follow it, by a variable too. */
  const settle = (ctx: FinishContext): void => {
    if (settled) return;
    settled = true;
    if (escapes || unnamed.length === 0) return;
    const seen = new Set<Binding>();
    for (const node of handedOn) {
      const binding = ctx.scopes.resolve(node as Extract<AnyNode, { type: "Identifier" }>);
      if (!binding || seen.has(binding)) continue;
      seen.add(binding);
      if (!mayBeGlobal(node, ctx)) continue;
      escapes = true;
      holders.clear();
      return;
    }
  };

  const unnamedOnGlobal: { write?: boolean; any?: boolean } = {};
  const unnamedWrite = (ctx: FinishContext): boolean => {
    settle(ctx);
    return (unnamedOnGlobal.write ??= unnamed.some((u) => u.write && mayBeGlobal(u.object, ctx)));
  };
  const unnamedAny = (ctx: FinishContext): boolean => {
    settle(ctx);
    return (unnamedOnGlobal.any ??= unnamed.some((u) => mayBeGlobal(u.object, ctx)));
  };

  /** True when a variable is a property of the global object: never declared, or a top-level name of a script sent as it is. */
  const isProperty = (binding: Binding, ctx: FinishContext): boolean =>
    binding.scope === ctx.scopes.global || (options.raw === true && binding.scope === ctx.scopes.program);

  const changed = new Map<AnyNode | Binding, boolean>();
  let steps = 0;
  const bindingMayChange = (binding: Binding, ctx: FinishContext): boolean => {
    const known = changed.get(binding);
    if (known !== undefined) return known;
    if (steps >= MAX_VALUE_STEPS) return true;
    // A variable that depends on itself has no known value on that path (values.ts): fail closed.
    changed.set(binding, true);
    steps++;
    const answer =
      (isProperty(binding, ctx) && (written.has(binding.name) || unnamedWrite(ctx) || mayHoldOther(binding, ctx.scopes))) ||
      binding.definitions.some((d) => d.value !== undefined && mayChange(d.value, ctx));
    steps--;
    changed.set(binding, answer);
    return answer;
  };

  const ownChange = (node: AnyNode, ctx: FinishContext): boolean => {
    if (node.type === "Identifier") {
      const binding = ctx.scopes.resolve(node);
      return binding ? bindingMayChange(binding, ctx) : written.has(node.name);
    }
    const name = node.type === "MemberExpression" ? memberNameOf(node, ctx.values) : undefined;
    if (node.type !== "MemberExpression" || name === undefined) return false;
    // `A4S.table`, `GlideQuery.parse` and `global.GlideRecord`: a platform global's member, replaced.
    const owner = globalName(node.object, ctx.scopes) ?? aliasedGlobalName(node.object, ctx.scopes);
    if (owner === undefined) return false;
    const global = stripGlobal(owner);
    return replaced.has(`${global}.${name}`) || replacedAny.has(global) || (GLOBAL_OBJECTS.has(owner) && written.has(name));
  };

  const mayChange = (expr: AnyNode, ctx: FinishContext): boolean => {
    const known = changed.get(expr);
    if (known !== undefined) return known;
    const answer = ownChange(expr, ctx) || valueParts(expr).some((part) => mayChange(part, ctx));
    changed.set(expr, answer);
    return answer;
  };

  return {
    rule,
    mayChange,
    mayReplace: (callee, ctx) => {
      const root = globalName(callee, ctx.scopes)?.split(".")[0];
      return (root !== undefined && onGlobal.has(root)) || (callee.type === "MemberExpression" && ownChange(callee, ctx));
    },
    mayBeReached: (binding, ctx) => isProperty(binding, ctx) && (named.has(binding.name) || unnamedAny(ctx)),
  };
}
