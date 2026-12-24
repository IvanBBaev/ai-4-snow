// Which expressions of a script are the global object (FIX-049): `global`, `globalThis`, the `this`
// outside every function, a variable that holds it, and a property of the global object that holds
// it (`this.o = this`), also under its plain name `o`. Pure: no I/O.
//
// A variable holds the global object when every write of it does, so one that also gets another
// value, or is written by a pattern, a loop, a parameter or `+=`, stays what it was. A value holds
// it as itself or as an operand of `||`, `??`, `&&`, `?:`, a comma or a chained `=`, since such a
// value may be the global object. A write of the variable's own value (`g = g || {}`) says nothing
// new: it neither makes the variable an alias nor ends it. A variable of the top level may be a
// property of the global object and the other way round, so each name counts for both.
//
// This is what a read is judged on, so it counts only what the script plainly writes. Whether a
// value may be the global object at all, in doubt, is global-names.ts's question (B-036).
//
// Each expression, variable and name is one fact, which becomes true at most once and then counts
// in the rules that wait for it; the rules are as many as the operands, writes and names. So the
// work is linear in the script, whatever the order of the writes, and no step recurses.

import type { AnyNode, MemberExpression } from "../../vendor/acorn/acorn.mjs";
import { isFunction, treeNodes } from "./ast.js";
import type { Binding, ScopeAnalysis } from "./scope.js";

export interface GlobalAliases {
  /** The expression is the global object, or may be by one of its operands. A bare `this` is the caller's to judge in a function. */
  holds(node: AnyNode): boolean;
  /** The script may put the global object into the top-level variable as a property: here the `this` of any function counts as the global object. */
  mayReplace(binding: Binding): boolean;
}

/** The answer for a script without a `this` and without an undeclared name of the global object: nothing else starts an alias. */
export const NO_GLOBAL_ALIASES: GlobalAliases = { holds: () => false, mayReplace: () => false };

/** Something that holds the global object: an expression, a variable, or the global object's property of a name. */
interface Fact {
  held: boolean;
  /** The rules it is a condition of. */
  readonly rules: Rule[];
}

/** `to` holds when the last of the conditions does. */
interface Rule {
  open: number;
  readonly to: Fact;
}

interface PropertyWrite {
  readonly object: AnyNode;
  readonly name: string;
  readonly value: AnyNode;
}

/** The facts of one reading of the script. */
interface Facts {
  holds(node: AnyNode): boolean;
  holdsName(name: string): boolean;
}

/** `=` and the assignments that may leave the right side's value. */
const KEEPS_VALUE = /^(?:\|\||&&|\?\?)?=$/;

const unwrap = (node: AnyNode): AnyNode => (node.type === "ChainExpression" || node.type === "ParenthesizedExpression" ? unwrap(node.expression) : node);

/** A variable of the script's top level, which a property of the global object of its name may be. */
const isTopLevel = (binding: Binding): boolean => binding.scope.kind === "global" || binding.scope.kind === "program";

/** The operands an operator's value may be; none for another expression. */
function operandsOf(node: AnyNode): readonly AnyNode[] {
  switch (node.type) {
    case "LogicalExpression":
      // The left side of `&&` is the value only when it is falsy, which the global object is not.
      return node.operator === "&&" ? [node.right] : [node.left, node.right];
    case "ConditionalExpression":
      return [node.consequent, node.alternate];
    case "SequenceExpression":
      return node.expressions.slice(-1);
    default:
      return [];
  }
}

export function globalAliases(
  program: AnyNode,
  scopes: ScopeAnalysis,
  globalObjects: ReadonlySet<string>,
  memberName: (node: MemberExpression) => string | undefined,
): GlobalAliases {
  /** The `this` expressions outside every function and class: the global object itself. */
  const topLevelThis = new Set<AnyNode>();
  const properties: PropertyWrite[] = [];
  const { nodes, parents } = treeNodes(program);
  /** For each node, whether its children stand outside every function and class: a parent comes before its children. */
  const outside: boolean[] = [];
  for (let at = 0; at < nodes.length; at++) {
    const node = nodes[at]!;
    const own = at === 0 || outside[parents[at]!]!;
    if (node.type === "ThisExpression" && own) topLevelThis.add(node);
    if (node.type === "AssignmentExpression" && node.left.type === "MemberExpression" && KEEPS_VALUE.test(node.operator)) {
      const name = memberName(node.left);
      if (name !== undefined) properties.push({ object: node.left.object, name, value: node.right });
    }
    outside.push(own && !(isFunction(node) && node.type !== "ArrowFunctionExpression") && node.type !== "ClassBody");
  }

  /** `this` at the top level, or an undeclared `global` or `globalThis`. */
  const isNamed = (node: AnyNode): boolean => (node.type === "Identifier" ? globalObjects.has(node.name) && !scopes.resolve(node) : topLevelThis.has(node));

  /**
   * The variable is an operand of the value written to it, also through the global object's own
   * name for itself (`g.global`) or as its property of that name (`this.g`). An assignment inside
   * the value is a write of its own.
   */
  const writesItself = (binding: Binding, value: AnyNode): boolean => {
    const left = [value];
    for (let next = left.pop(); next; next = left.pop()) {
      const node = unwrap(next);
      if (node.type === "Identifier" && node.name === binding.name && scopes.resolve(node) === binding) return true;
      left.push(...operandsOf(node));
      if (node.type !== "MemberExpression") continue;
      const name = memberName(node);
      if (name !== undefined && globalObjects.has(name)) left.push(node.object);
      else if (name === binding.name && isTopLevel(binding) && isNamed(unwrap(node.object))) return true;
    }
    return false;
  };

  /**
   * The least set of facts. Without `maybe`, the `this` of every function counts as the global
   * object. With it, only the top level's does, and a name the script never writes as a variable
   * holds what `maybe` says: nothing but the global object's property can give it a value.
   */
  const factsOf = (maybe?: Facts): Facts => {
    const expressions = new Map<AnyNode, Fact>();
    const variables = new Map<Binding, Fact>();
    const names = new Map<string, Fact>();
    const unread: Array<{ node: AnyNode; fact: Fact }> = [];
    const fresh: Fact[] = [];

    const factIn = <K>(facts: Map<K, Fact>, key: K): Fact => {
      let fact = facts.get(key);
      if (!fact) facts.set(key, (fact = { held: false, rules: [] }));
      return fact;
    };
    const factOfNode = (expr: AnyNode): Fact => {
      const node = unwrap(expr);
      const known = expressions.get(node);
      if (known) return known;
      const fact = factIn(expressions, node);
      unread.push({ node, fact });
      return fact;
    };
    const hold = (fact: Fact): void => {
      if (fact.held) return;
      fact.held = true;
      fresh.push(fact);
    };
    const whenAll = (conditions: readonly Fact[], to: Fact): void => {
      const open = conditions.filter((fact) => !fact.held);
      if (open.length === 0) return hold(to);
      const rule: Rule = { open: open.length, to };
      for (const fact of open) fact.rules.push(rule);
    };
    const whenAny = (conditions: readonly Fact[], to: Fact): void => {
      for (const fact of conditions) whenAll([fact], to);
    };

    const read = (node: AnyNode, fact: Fact): void => {
      if (node.type === "ThisExpression") {
        if (!maybe || topLevelThis.has(node)) hold(fact);
      } else if (node.type === "Identifier") {
        const binding = scopes.resolve(node);
        if (!binding && globalObjects.has(node.name)) return hold(fact);
        if (binding) whenAny([factIn(variables, binding)], fact);
        if (binding && !isTopLevel(binding)) return;
        whenAny([factIn(names, node.name)], fact);
        if ((!binding || binding.definitions.length === 0) && maybe?.holdsName(node.name)) hold(fact);
      } else if (node.type === "MemberExpression") {
        const name = memberName(node);
        if (name === undefined) return;
        const object = factOfNode(node.object);
        whenAll(globalObjects.has(name) ? [object] : [object, factIn(names, name)], fact);
      } else if (node.type === "AssignmentExpression") {
        if (KEEPS_VALUE.test(node.operator)) whenAny([factOfNode(node.right)], fact);
      } else {
        whenAny(operandsOf(node).map(factOfNode), fact);
      }
    };
    const settle = (): void => {
      for (;;) {
        const next = unread.pop();
        if (next) {
          read(next.node, next.fact);
          continue;
        }
        const fact = fresh.pop();
        if (!fact) return;
        for (const rule of fact.rules) if (--rule.open === 0) hold(rule.to);
      }
    };

    for (const binding of scopes.bindings) {
      const { definitions } = binding;
      if (definitions.length === 0 || !definitions.every((d) => (d.kind === "init" || d.kind === "assign") && d.value)) continue;
      const fact = factIn(variables, binding);
      const values = definitions.map((d) => d.value!);
      const others = values.filter((value) => !writesItself(binding, value));
      if (others.length > 0) whenAll(others.map(factOfNode), fact);
      else whenAny(values.map(factOfNode), fact);
      if (isTopLevel(binding)) whenAny([fact], factIn(names, binding.name));
    }
    for (const { object, name, value } of properties) whenAll([factOfNode(object), factOfNode(value)], factIn(names, name));
    settle();
    return {
      holds: (node) => {
        const fact = factOfNode(node);
        settle();
        return fact.held;
      },
      holdsName: (name) => names.get(name)?.held === true,
    };
  };

  const maybe = factsOf();
  const sure = factsOf(maybe);
  return { holds: sure.holds, mayReplace: (binding) => isTopLevel(binding) && maybe.holdsName(binding.name) };
}
