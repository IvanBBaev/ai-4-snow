// Whether a variable surely has a value where it is read, and whether a function surely returns one
// (FIX-198), for the names a condition's field may have (condition-names.ts). Pure: no I/O.
//
// A name written on one path only (`if (x) f = 'active';`, a `switch` without `default`) is
// undefined on the others, and the platform drops a condition on a field of no name. `before` says
// that every way to a place in its function runs a write first: one in a block around it, both
// branches of an `if`, every case of a `switch` with a `default`, a `try` and its `catch`. What it
// cannot place (a labelled statement, a loop's body, an optional chain) is no such write.
//
// The writes of a variable are carried up from where they stand, once, each up to the first part
// already known: the cost is linear in the script.

import type { AnyNode } from "../../../vendor/acorn/acorn.mjs";
import { isFunction, isLoop, parentMap } from "../ast.js";
import type { Binding, Definition } from "../scope.js";

/** Cases of one `switch`, and its breaks, looked at, at most: past it no write in it is sure. */
const MAX_CASES = 64;
const MAX_BREAKS = 256;

export interface Assigned {
  /** A write of the variable in the same function surely runs before `use`. */
  before(binding: Binding, use: AnyNode): boolean;
  /** Where `part` ends normally, it has written the variable. */
  writes(binding: Binding, part: AnyNode): boolean;
  /** The function may end without a `return`. */
  runsOut(fn: AnyNode): boolean;
}

type SwitchNode = Extract<AnyNode, { type: "SwitchStatement" }>;

/** What a variable's writes make sure. */
interface Sure {
  /** The parts that have written it where they end normally. */
  readonly parts: Set<AnyNode>;
  /** For what runs its parts in order, where the first sure one ends. */
  readonly ends: Map<AnyNode, number>;
  /** The loops that give it a value for each turn. */
  readonly turns: Set<AnyNode>;
}

export function assigned(program: AnyNode): Assigned {
  const parents = parentMap(program);

  let breaks: Map<AnyNode, AnyNode[]> | undefined;
  /** The breaks that end a `switch`. */
  const breaksOf = (node: SwitchNode): readonly AnyNode[] => {
    if (!breaks) {
      breaks = new Map();
      for (const at of parents.keys()) {
        if (at.type !== "BreakStatement" || at.label) continue;
        let target = parents.get(at);
        while (target && !isLoop(target) && target.type !== "SwitchStatement") target = parents.get(target);
        if (target?.type !== "SwitchStatement") continue;
        const held = breaks.get(target);
        if (held) held.push(at);
        else breaks.set(target, [at]);
      }
    }
    return breaks.get(node) ?? [];
  };

  const leavesMemo = new Map<AnyNode, boolean>();
  /** The statement never ends normally: it returns, throws, breaks or goes on with the next turn. */
  const leaves = (node: AnyNode | null | undefined): boolean => {
    if (!node) return false;
    const known = leavesMemo.get(node);
    if (known !== undefined) return known;
    const answer = ((): boolean => {
      switch (node.type) {
        case "ReturnStatement":
        case "ThrowStatement":
        case "BreakStatement":
        case "ContinueStatement":
          return true;
        case "BlockStatement":
          return node.body.some(leaves);
        case "IfStatement":
          return leaves(node.consequent) && leaves(node.alternate);
        case "TryStatement":
          return leaves(node.finalizer) || (leaves(node.block) && (!node.handler || leaves(node.handler.body)));
        case "SwitchStatement": {
          const last = node.cases[node.cases.length - 1];
          return node.cases.some((c) => !c.test) && breaksOf(node).length === 0 && last !== undefined && last.consequent.some(leaves);
        }
        default:
          return false;
      }
    })();
    leavesMemo.set(node, answer);
    return answer;
  };

  const runsBefore = ({ ends, turns }: Sure, use: AnyNode, stop?: AnyNode): boolean => {
    for (let child = use, at = parents.get(use); at && at !== stop && !isFunction(at); child = at, at = parents.get(at)) {
      const end = ends.get(at);
      if (end !== undefined && end <= child.start) return true;
      if ((at.type === "ForInStatement" || at.type === "ForOfStatement") && at.body === child && turns.has(at)) return true;
    }
    return false;
  };

  /** Every way through the `switch` has written the variable, by what is known of its cases so far. */
  const throughCases = (node: SwitchNode, sure: Sure): boolean => {
    const { cases } = node;
    const out = breaksOf(node);
    if (cases.length > MAX_CASES || out.length > MAX_BREAKS || !cases.some((c) => !c.test)) return false;
    let last = false;
    // From the last case back: one that ends without either falls through to the next.
    for (let i = cases.length - 1; i >= 0; i--) {
      last = sure.ends.has(cases[i]!) || cases[i]!.consequent.some(leaves) || (i < cases.length - 1 && last);
      if (!last) return false;
    }
    return out.every((at) => runsBefore(sure, at, node));
  };

  /** Whether `at` has surely run its part `child` where it ends normally; notes where what comes after it there begins. */
  const carries = (at: AnyNode, child: AnyNode, sure: Sure): boolean => {
    const { parts, ends } = sure;
    const inOrder = (): true => (ends.set(at, Math.min(ends.get(at) ?? Infinity, child.end)), true);
    switch (at.type) {
      case "Program":
      case "BlockStatement":
      case "SequenceExpression":
        return inOrder();
      case "SwitchCase":
        return child !== at.test && inOrder();
      case "SwitchStatement":
        return child === at.discriminant ? inOrder() : throughCases(at, sure);
      case "IfStatement": {
        if (child === at.test) return inOrder();
        const other = child === at.consequent ? at.alternate : at.consequent;
        return !!other && (parts.has(other) || leaves(other));
      }
      case "WhileStatement":
        return child === at.test && inOrder();
      case "ForStatement":
        return (child === at.init || (child === at.test && !ends.has(at))) && inOrder();
      case "ForInStatement":
      case "ForOfStatement":
        return child === at.right && inOrder();
      case "TryStatement":
        if (child === at.finalizer) return true;
        if (child === at.block) return !at.handler || parts.has(at.handler) || leaves(at.handler.body);
        return parts.has(at.block) || leaves(at.block);
      case "CatchClause":
        return child === at.body;
      case "LogicalExpression":
        return child === at.left;
      case "ConditionalExpression":
        return child === at.test;
      case "AssignmentExpression":
        // `a ||= (f = 'x')` may not run its right side.
        return child !== at.right || !["||=", "&&=", "??="].includes(at.operator);
      case "DoWhileStatement":
      case "LabeledStatement":
      case "WithStatement":
      case "ChainExpression":
      case "AssignmentPattern":
      case "PropertyDefinition":
      case "StaticBlock":
        return false;
      default:
        return true;
    }
  };

  const sureOf = new Map<Binding, Sure>();
  const sure = (binding: Binding): Sure => {
    const known = sureOf.get(binding);
    if (known) return known;
    const found: Sure = { parts: new Set(), ends: new Map(), turns: new Set() };
    sureOf.set(binding, found);
    const given = (d: Definition): boolean => (d.kind === "init" && d.value !== undefined) || (d.kind === "assign" && d.operator === "=");
    for (const d of binding.definitions) {
      if (d.kind === "iterate") found.turns.add(d.node);
      if (!given(d)) continue;
      for (let child: AnyNode = d.node, at = parents.get(child); !found.parts.has(child); child = at, at = parents.get(at)) {
        found.parts.add(child);
        if (!at || isFunction(at) || !carries(at, child, found)) break;
      }
    }
    return found;
  };

  return {
    before: (binding, use) => runsBefore(sure(binding), use),
    writes: (binding, part) => sure(binding).parts.has(part),
    runsOut: (fn) => isFunction(fn) && fn.body.type === "BlockStatement" && !leaves(fn.body),
  };
}
