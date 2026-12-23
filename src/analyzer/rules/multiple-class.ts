// The GlideMultipleUpdate and GlideMultipleDelete records of a script, by the place that makes each
// (FIX-155, FIX-198), for the KB rules. Pure: no I/O.
//
// `values.ts` types only what `new` makes of the class by its name, through `global.` or through one
// variable set to it. The class called without `new` or used as a template's tag, and the class read
// from an object under its name (`this.GlideMultipleDelete`, `global['Glide' + 'MultipleDelete']`,
// a destructured one), give a value of no known type there, which every rule that trusts a type goes
// on refusing. Here they are records of the table they are made with, so that their table and their
// conditions are checked as those of one made with `new`: this only adds findings. A class of the
// script that extends one makes such records too. A member of that name counts on any object but an
// object literal of the script that gives the name a value of its own.

import type { AnyNode, Identifier, Pattern } from "../../../vendor/acorn/acorn.mjs";
import { parentMap, staticPropertyName, unwrap } from "../ast.js";
import type { Binding, Definition, ScopeAnalysis } from "../scope.js";
import type { AbstractValue, Values } from "../values.js";

/** Classes that are their own query and write every row it selects. */
export const MULTIPLE_CLASSES: ReadonlySet<string> = new Set(["GlideMultipleUpdate", "GlideMultipleDelete"]);

/** Variables and values followed from one record expression, at most: past it a part of it is not known (fail closed). */
const MAX_STEPS = 64;

/** What a walk's context and a finish's have for this. */
export interface MultipleContext {
  readonly scopes: ScopeAnalysis;
  readonly values: Values;
}

/** One place that makes a record of a GlideMultiple class. */
export interface MultipleMade {
  readonly cls: string;
  /** The argument that names the table; undefined for a tag, a spread or none. */
  readonly table: AnyNode | undefined;
  /** The table a template's text names, where the class is its tag. */
  readonly text?: string;
  /** Made with `new`. */
  readonly byNew: boolean;
}

/** The class of a GlideMultipleUpdate or GlideMultipleDelete value, without `global.`. */
export const multipleName = (value: AbstractValue): string | undefined => {
  if (value.kind !== "Class") return undefined;
  const name = value.name.replace(/^global\./, "");
  return MULTIPLE_CLASSES.has(name) ? name : undefined;
};

/** The names a pattern takes each of its variables from; one map per pattern, read once. */
const patternKeys = new WeakMap<AnyNode, ReadonlyMap<Identifier, string>>();
function keysOf(pattern: Pattern, ctx: MultipleContext): ReadonlyMap<Identifier, string> {
  let keys = patternKeys.get(pattern);
  if (!keys) {
    const map = new Map<Identifier, string>();
    const stack: AnyNode[] = [pattern];
    for (let next = stack.pop(); next; next = stack.pop()) {
      if (next.type === "AssignmentPattern") stack.push(next.left);
      else if (next.type === "ArrayPattern") stack.push(...next.elements.filter((e) => e !== null));
      else if (next.type === "ObjectPattern")
        for (const property of next.properties) {
          if (property.type !== "Property") continue;
          const { key } = property;
          const target = property.value.type === "AssignmentPattern" ? property.value.left : property.value;
          const name = property.computed
            ? ctx.values.stringOf(key)
            : key.type === "Identifier"
              ? key.name
              : key.type === "Literal"
                ? String(key.value)
                : undefined;
          if (target.type === "Identifier" && name !== undefined) map.set(target, name);
          else stack.push(target);
        }
    }
    patternKeys.set(pattern, (keys = map));
  }
  return keys;
}

const classes = new WeakMap<Binding, string | null>();
/** The GlideMultiple class every write of a variable gives it, `null` aside. */
function classOfBinding(binding: Binding, ctx: MultipleContext, depth: number): string | undefined {
  const known = classes.get(binding);
  if (known !== undefined) return known ?? undefined;
  classes.set(binding, null);
  let found: string | undefined;
  for (const { kind, value, node, target } of binding.definitions) {
    if ((kind === "init" || kind === "assign") && value) {
      if (value.type === "Literal" && value.value === null) continue;
      found = classOf(value, ctx, depth + 1);
    } else if (kind === "pattern") {
      const pattern = node.type === "VariableDeclarator" ? node.id : node.type === "AssignmentExpression" ? node.left : undefined;
      const name = pattern?.type === "ObjectPattern" ? keysOf(pattern, ctx).get(target) : undefined;
      found = name !== undefined && MULTIPLE_CLASSES.has(name) ? name : undefined;
    } else found = kind === "class" ? classOf(node, ctx, depth + 1) : undefined;
    if (found === undefined) return undefined;
  }
  classes.set(binding, found ?? null);
  return found;
}

const ownMembers = new WeakMap<Binding, ReadonlyMap<string, AnyNode>>();
/**
 * What an object literal of the script's own gives its names, where the variable holds only that and
 * no member of it is written: `var ns = { GlideMultipleDelete: function () { … } }`. Read once for
 * each variable.
 */
function membersOf(binding: Binding, ctx: MultipleContext): ReadonlyMap<string, AnyNode> {
  let members = ownMembers.get(binding);
  if (!members) ownMembers.set(binding, (members = readMembers(binding, ctx)));
  return members;
}
function readMembers(binding: Binding, ctx: MultipleContext): ReadonlyMap<string, AnyNode> {
  const members = new Map<string, AnyNode>();
  const none = new Map<string, AnyNode>();
  const only = binding.definitions.length === 1 && binding.reshapes.length === 0 ? binding.definitions[0]! : undefined;
  const value = only?.kind === "init" && only.value ? unwrap(only.value) : undefined;
  if (value?.type !== "ObjectExpression") return none;
  for (const p of value.properties) {
    if (p.type !== "Property" || p.computed || p.kind !== "init") return none;
    members.set(p.key.type === "Identifier" ? p.key.name : p.key.type === "Literal" ? String(p.key.value) : "", p.value);
  }
  if (![...MULTIPLE_CLASSES].some((name) => members.has(name))) return none;
  const parents = parentMap(ctx.scopes.program.node!);
  const declared = new Set(binding.declarations);
  const read = binding.references.every((id) => {
    if (declared.has(id)) return true;
    const member = parents.get(id);
    if (member?.type !== "MemberExpression" || member.object !== id) return false;
    const around = parents.get(member);
    return around?.type === "VariableDeclarator" || ((around?.type === "CallExpression" || around?.type === "NewExpression") && around.callee === member);
  });
  return read ? members : none;
}

/** The class is one of the script's own that extends a GlideMultiple class and has a constructor: it may name any table. */
function namesTableItself(callee: AnyNode, ctx: MultipleContext): boolean {
  let at: AnyNode | null | undefined = unwrap(callee);
  for (let steps = 0; at && steps < MAX_STEPS; steps++) {
    if (at.type === "Identifier") {
      const binding: Binding | undefined = ctx.scopes.resolve(at);
      if (!binding) return false;
      const only: Definition | undefined = binding.definitions.length === 1 ? binding.definitions[0]! : undefined;
      if (!only) return binding.definitions.some((d) => d.kind === "class" || (d.value && unwrap(d.value).type === "ClassExpression"));
      at = only.kind === "class" ? only.node : only.value && unwrap(only.value);
    } else if (at.type === "ClassDeclaration" || at.type === "ClassExpression") {
      if (at.body.body.some((m) => m.type === "MethodDefinition" && m.kind === "constructor")) return true;
      at = at.superClass && unwrap(at.superClass);
    } else return false;
  }
  return at !== undefined && at !== null;
}

/** The GlideMultiple class an expression names, or extends. */
function classOf(expr: AnyNode, ctx: MultipleContext, depth = 0): string | undefined {
  if (depth > MAX_STEPS) return undefined;
  const n = unwrap(expr);
  if (n.type === "Identifier") {
    const binding = ctx.scopes.resolve(n);
    if (!binding) return MULTIPLE_CLASSES.has(n.name) ? n.name : undefined;
    return classOfBinding(binding, ctx, depth);
  }
  if (n.type === "SequenceExpression") return classOf(n.expressions[n.expressions.length - 1]!, ctx, depth + 1);
  if (n.type === "AssignmentExpression" && n.operator === "=") return classOf(n.right, ctx, depth + 1);
  if (n.type === "ClassDeclaration" || n.type === "ClassExpression") return n.superClass ? classOf(n.superClass, ctx, depth + 1) : undefined;
  if (n.type !== "MemberExpression") return undefined;
  const name = staticPropertyName(n) ?? (n.computed ? ctx.values.stringOf(n.property) : undefined);
  if (name === undefined || !MULTIPLE_CLASSES.has(name)) return undefined;
  const of = unwrap(n.object);
  const holder = of.type === "Identifier" ? ctx.scopes.resolve(of) : undefined;
  const own = holder && membersOf(holder, ctx).get(name);
  return own ? classOf(own, ctx, depth + 1) : name;
}

/** The record of a GlideMultiple class that this call, tag or `new` makes. */
export function multipleMade(node: AnyNode, ctx: MultipleContext): MultipleMade | undefined {
  if (node.type === "TaggedTemplateExpression") {
    const cls = classOf(node.tag, ctx);
    if (cls === undefined) return undefined;
    const text = node.quasi.expressions.length === 0 ? node.quasi.quasis[0]!.value.cooked : undefined;
    return { cls, table: undefined, byNew: false, ...(typeof text === "string" ? { text } : {}) };
  }
  if (node.type !== "NewExpression" && node.type !== "CallExpression") return undefined;
  const cls = classOf(node.callee, ctx);
  if (cls === undefined) return undefined;
  const first = namesTableItself(node.callee, ctx) ? undefined : node.arguments[0];
  return { cls, table: first && first.type !== "SpreadElement" ? first : undefined, byNew: node.type === "NewExpression" };
}

/**
 * The tables of the GlideMultipleUpdate or GlideMultipleDelete records `expr` may hold, read where
 * each is made: `open` when one is not a literal, or the analyzer cannot follow the value to where
 * it is made (in at most MAX_STEPS steps), so that only labels are read (FIX-034). Undefined for a
 * value of another kind, and for one of no known type that is followed to no such record.
 */
export function multipleRecord(expr: AnyNode, ctx: MultipleContext): { tables: string[]; open: boolean } | undefined {
  const values = ctx.values.valueOf(expr);
  if (values.some((v) => v.kind !== "Unknown" && multipleName(v) === undefined)) return undefined;
  let found = values.some((v) => multipleName(v) !== undefined);
  const tables: string[] = [];
  // Beside a typed record the unknown value may be anything; alone, it is followed below.
  let open = found && values.some((v) => v.kind === "Unknown");
  const seen = new Set<Binding>();
  let steps = 0;
  const visit = (node: AnyNode): void => {
    const n = unwrap(node);
    if (++steps > MAX_STEPS) {
      open = true;
      return;
    }
    switch (n.type) {
      case "NewExpression":
      case "CallExpression":
      case "TaggedTemplateExpression": {
        const made = multipleMade(n, ctx);
        if (made) found = true;
        if (made?.text !== undefined) {
          if (!tables.includes(made.text)) tables.push(made.text);
          return;
        }
        if (!made?.table) {
          open = true;
          return;
        }
        for (const v of ctx.values.valueOf(made.table)) {
          if (v.kind !== "Str") open = true;
          else if (!tables.includes(v.value)) tables.push(v.value);
        }
        return;
      }
      case "Literal":
        if (n.value !== null) open = true;
        return;
      case "Identifier": {
        const binding = ctx.scopes.resolve(n);
        if (!binding || binding.definitions.length === 0) {
          open = true;
          return;
        }
        if (seen.has(binding)) return;
        seen.add(binding);
        for (const d of binding.definitions) {
          if (steps > MAX_STEPS) break;
          if ((d.kind === "init" || d.kind === "assign") && d.value !== undefined) visit(d.value);
          else {
            steps++;
            open = true;
          }
        }
        return;
      }
      case "ConditionalExpression":
        visit(n.consequent);
        visit(n.alternate);
        return;
      case "LogicalExpression":
        visit(n.left);
        visit(n.right);
        return;
      case "SequenceExpression":
        visit(n.expressions[n.expressions.length - 1]!);
        return;
      case "AssignmentExpression":
        if (n.operator === "=") visit(n.right);
        else open = true;
        return;
      default:
        open = true;
    }
  };
  visit(expr);
  if (!found) return undefined;
  return { tables, open: open || tables.length === 0 };
}
