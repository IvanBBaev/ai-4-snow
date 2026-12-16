// When a local function runs, relative to the code around it (FIX-006), for PERF-HUGE-TABLE's
// reading of each query in perf.ts, and with which arguments (B-036, unresolved-table.ts). Pure: no I/O.
//
// A query inside a function runs where the function is called, not where it is written: a write
// of the record's variable written after the function but run before its call reaches the
// query. The rule records, during the walk, how each local function is entered: a call by its
// name (`run()`), an immediate call of a function expression (`(function () { … })()`, also
// through `.call`/`.apply`), or the callback of `forEach` and the like (once per element).
// After the walk:
// - `pointsIn(fn, outer)` gives the calls in `outer` through which `fn` runs, directly or
//   through other local functions, each with the conditional parts and the loops of `outer`
//   around it; undefined when the analyzer cannot tell (the function is passed, stored in more
//   than one variable, reached through `arguments`, a generator or async, never called, or
//   reached through more than MAX_RUN_POINTS calls or MAX_RUN_DEPTH functions);
// - `repeats(fn)` is true when `fn` may run more than once: called twice or more, in a loop, as
//   an array callback, from a function that repeats, in a way the analyzer cannot follow, or
//   through more than MAX_RUN_DEPTH functions.
// Each answer is computed once per function (and outer function), so the cost stays linear in
// the number of calls.

import type { AnyNode, CallExpression, Function as FunctionNode } from "../../../vendor/acorn/acorn.mjs";
import { isFunction, staticPropertyName } from "../ast.js";
import type { Binding } from "../scope.js";
import type { FinishContext, WalkContext, WalkRule } from "../walk.js";
import { armsOf, unwrap } from "./records.js";
import { ELEMENT_CALLBACKS } from "./table-args.js";

/** Calls through which a function runs in one outer function, at most: past it the analyzer cannot tell. */
export const MAX_RUN_POINTS = 16;
/** Functions followed from one function to its callers, at most: past it the answer fails closed. */
export const MAX_RUN_DEPTH = 64;

/** A place in an outer function where a function runs: the call, and the arms and loops around it there. */
export interface RunPoint {
  readonly start: number;
  readonly end: number;
  /** The conditional parts around the call (see `MemberUse.arms` in records.ts). */
  readonly arms: readonly AnyNode[];
  /** The loops of the calling function around the call. */
  readonly loops: readonly AnyNode[];
}

/** One way a function is entered: the call, the function it is in, and whether it runs once per element. */
export interface RunEntry extends RunPoint {
  /** The call that enters it: its callee is the function's name, the function itself, or a method that runs it (`.call`, `forEach`). */
  readonly call: CallExpression;
  readonly caller: AnyNode;
  readonly iterated: boolean;
}

export interface Runs {
  /** Joins the shared walk: records how each function is entered. */
  readonly rule: WalkRule;
  /** The function `fn` is written in; the program for a top-level one. */
  parentOf(fn: AnyNode): AnyNode | undefined;
  /** Every way `fn` is entered; undefined when it may be entered in a way the analyzer does not see. */
  entries(fn: AnyNode, ctx: FinishContext): readonly RunEntry[] | undefined;
  /** The calls the analyzer sees enter `fn` by a name that holds it alone, or at once, also where it may be entered in other ways (`entries` is undefined then). */
  seenEntries(fn: AnyNode, ctx: FinishContext): readonly RunEntry[];
  /** The calls in `outer` through which `fn` runs (see the module comment). */
  pointsIn(fn: AnyNode, outer: AnyNode, ctx: FinishContext): readonly RunPoint[] | undefined;
  /** True when `fn` may run more than once (see the module comment); false for the program. */
  repeats(fn: AnyNode, ctx: FinishContext): boolean;
}

export function runs(options: { raw?: boolean } = {}): Runs {
  const parents = new Map<AnyNode, AnyNode>();
  /** The calls by name of each local binding. */
  const byName = new Map<Binding, RunEntry[]>();
  /** The identifiers that are the callee of such a call. */
  const callees = new Set<AnyNode>();
  /** The entry of a function expression called at once, or passed to `forEach` and the like. */
  const direct = new Map<AnyNode, RunEntry>();
  /** Function expressions whose value also goes where no call by name shows it (see `isOnlyNamed`). */
  const handedOut = new Set<AnyNode>();
  let bindingsOfFunction: Map<AnyNode, Binding[]> | undefined;
  /** Names read as members of `this` or `global` (`--raw` only: see `entries`). */
  const globalNames = new Set<string>();
  /** Functions that may reach themselves through `arguments` (`arguments.callee`, or `arguments` read as a whole). */
  const selfCalled = new Set<AnyNode>();
  const entryMemo = new Map<AnyNode, readonly RunEntry[] | undefined>();
  const repeatMemo = new Map<AnyNode, boolean>();
  const pointMemo = new Map<AnyNode, Map<AnyNode, readonly RunPoint[] | undefined>>();
  /** Calls of `repeats` or `pointsIn` in progress. */
  let depth = 0;

  const entryAt = (node: CallExpression, ctx: WalkContext, iterated: boolean): RunEntry => {
    const caller = ctx.fn.node;
    return {
      call: node,
      start: node.start,
      end: node.end,
      arms: armsOf(ctx.ancestors, node),
      loops: ctx.loops.filter((loop) => loop.fn.node === caller).map((loop) => loop.node),
      caller,
      iterated,
    };
  };

  const onFunction = (node: AnyNode, ctx: WalkContext): void => {
    parents.set(node, ctx.fn.node);
    // The call around a function expression is visited first, so `direct` already has it.
    if (node.type !== "FunctionDeclaration" && !direct.has(node) && !isOnlyNamed(node, ctx)) handedOut.add(node);
  };

  /**
   * True when the value of a function expression goes to one variable and nowhere else: `var f =
   * function …`, or `f = function …;` as a statement. In `o.f = f = function …`, `return f =
   * function …` and `(f = function …)(gr)` the assignment's own value is the function too, and a
   * named function expression in an object, an argument or after `new` has a name of its own beside
   * the way it is entered.
   */
  const isOnlyNamed = (node: AnyNode, ctx: WalkContext): boolean => {
    const parent = ctx.parent;
    if (parent?.type === "VariableDeclarator") return parent.id.type === "Identifier";
    const statement = ctx.ancestors[ctx.ancestors.length - 2];
    return (
      parent?.type === "AssignmentExpression" &&
      parent.right === node &&
      parent.operator === "=" &&
      parent.left.type === "Identifier" &&
      statement?.type === "ExpressionStatement"
    );
  };

  const rule: WalkRule = {
    name: "runs",
    enter: {
      FunctionDeclaration: onFunction,
      FunctionExpression: onFunction,
      ArrowFunctionExpression: onFunction,
      MemberExpression(node, ctx) {
        if (!options.raw) return;
        const object = unwrap(node.object);
        if (object.type === "ThisExpression" || (object.type === "Identifier" && object.name === "global" && !ctx.binding(object))) {
          const name = staticPropertyName(node);
          if (name !== undefined) globalNames.add(name);
        }
      },
      Identifier(node, ctx) {
        // `arguments` read other than as `arguments[0]` or `arguments.length` may reach
        // `arguments.callee`, the function itself.
        if (node.name !== "arguments" || ctx.binding(node)) return;
        const parent = ctx.parent;
        if (parent?.type === "MemberExpression") {
          if (parent.property === node && !parent.computed) return;
          if (parent.object === node) {
            const name = parent.computed ? undefined : staticPropertyName(parent);
            if (name === "length") return;
            if (parent.computed && parent.property.type === "Literal" && typeof parent.property.value === "number") return;
          }
        }
        if (parent?.type === "Property" && parent.key === node && !parent.computed && !parent.shorthand) return;
        // An arrow function has no `arguments` of its own: it is the enclosing function's.
        const owner = [...ctx.ancestors].reverse().find((a) => a.type === "FunctionDeclaration" || a.type === "FunctionExpression");
        if (owner) selfCalled.add(owner);
      },
      CallExpression(node, ctx) {
        const callee = unwrap(node.callee);
        if (callee.type === "Identifier") {
          const binding = ctx.binding(callee);
          if (!binding) return;
          const list = byName.get(binding) ?? [];
          list.push(entryAt(node, ctx, false));
          byName.set(binding, list);
          callees.add(callee);
          return;
        }
        if (isFunction(callee)) {
          direct.set(callee, entryAt(node, ctx, false));
          return;
        }
        if (callee.type !== "MemberExpression") return;
        const method = staticPropertyName(callee) ?? "";
        const object = unwrap(callee.object);
        if ((method === "call" || method === "apply") && isFunction(object)) {
          direct.set(object, entryAt(node, ctx, false));
          return;
        }
        const first = node.arguments[0];
        if (!ELEMENT_CALLBACKS.has(method) || !first || first.type === "SpreadElement") return;
        const callback = unwrap(first);
        if (isFunction(callback)) direct.set(callback, entryAt(node, ctx, true));
      },
    },
  };

  /** The bindings that hold a function: its declaration's name, a variable given it. */
  const holdersOf = (fn: AnyNode, ctx: FinishContext): readonly Binding[] => {
    if (!bindingsOfFunction) {
      bindingsOfFunction = new Map();
      for (const binding of ctx.scopes.bindings) {
        for (const d of binding.definitions) {
          const value = d.kind === "function" ? d.node : d.value === undefined ? undefined : unwrap(d.value);
          if (value === undefined || !isFunction(value)) continue;
          const list = bindingsOfFunction.get(value) ?? [];
          list.push(binding);
          bindingsOfFunction.set(value, list);
        }
      }
    }
    return bindingsOfFunction.get(fn) ?? [];
  };

  const entries = (fn: AnyNode, ctx: FinishContext): readonly RunEntry[] | undefined => {
    if (entryMemo.has(fn)) return entryMemo.get(fn);
    // Every name the function is held in (a variable, a declaration, a function expression's own
    // name) must be used only to call it: any other use, a name written twice, `arguments.callee`
    // or no call at all leaves the ways it runs unknown. The wrapper runs the script inside a
    // function, so `this.run()` never reaches a top-level function `run`; a script sent with
    // `--raw` is not wrapped, its top-level functions are globals, and a top-level name read
    // through `this` or `global` is unknown too. A generator or an async function runs its body
    // later than its call: unknown as well. So is a function expression whose value also goes
    // elsewhere than to one variable.
    const once = direct.get(fn);
    let answer: RunEntry[] | undefined = once ? [once] : [];
    for (const binding of holdersOf(fn, ctx)) {
      if (binding.definitions.length !== 1) {
        answer = undefined;
        break;
      }
      const named = new Set<AnyNode>([...binding.declarations, ...binding.definitions.map((d) => d.target)]);
      const global = binding.scope === ctx.scopes.program || binding.scope === ctx.scopes.global;
      if ((global && globalNames.has(binding.name)) || !binding.references.every((id) => named.has(id) || callees.has(id))) {
        answer = undefined;
        break;
      }
      for (const entry of byName.get(binding) ?? []) answer.push(entry);
    }
    const later = isFunction(fn) && ((fn as FunctionNode).generator || (fn as FunctionNode).async);
    if (answer?.length === 0 || selfCalled.has(fn) || handedOut.has(fn) || later) answer = undefined;
    entryMemo.set(fn, answer);
    return answer;
  };

  const repeats = (fn: AnyNode, ctx: FinishContext): boolean => {
    if (fn.type === "Program") return false;
    const known = repeatMemo.get(fn);
    if (known !== undefined) return known;
    // A cycle (recursion) repeats, and so does a chain of callers too long to follow.
    repeatMemo.set(fn, true);
    if (depth >= MAX_RUN_DEPTH) return true;
    depth++;
    const list = entries(fn, ctx);
    const answer = list === undefined || (list.length > 0 && (list.length > 1 || list.some((e) => e.iterated || e.loops.length > 0 || repeats(e.caller, ctx))));
    depth--;
    repeatMemo.set(fn, answer);
    return answer;
  };

  const pointsIn = (fn: AnyNode, outer: AnyNode, ctx: FinishContext): readonly RunPoint[] | undefined => {
    let byOuter = pointMemo.get(fn);
    if (!byOuter) pointMemo.set(fn, (byOuter = new Map()));
    if (byOuter.has(outer)) return byOuter.get(outer);
    // A cycle cannot be told, nor a chain of callers too long to follow.
    byOuter.set(outer, undefined);
    if (depth >= MAX_RUN_DEPTH) return undefined;
    depth++;
    const list = entries(fn, ctx);
    let out: RunPoint[] | undefined = list && list.length <= MAX_RUN_POINTS ? [] : undefined;
    for (const entry of out ? list! : []) {
      const points = entry.caller === outer ? [entry] : entry.caller.type === "Program" ? undefined : pointsIn(entry.caller, outer, ctx);
      if (!points || out!.length + points.length > MAX_RUN_POINTS) {
        out = undefined;
        break;
      }
      out!.push(...points);
    }
    depth--;
    byOuter.set(outer, out);
    return out;
  };

  const seenEntries = (fn: AnyNode, ctx: FinishContext): readonly RunEntry[] => {
    const once = direct.get(fn);
    // A name given another value too may call that one: its calls are not this function's alone.
    const holders = holdersOf(fn, ctx).filter((binding) => binding.definitions.length === 1);
    return [...(once ? [once] : []), ...holders.flatMap((binding) => byName.get(binding) ?? [])];
  };

  return { rule, parentOf: (fn) => parents.get(fn), entries, seenEntries, pointsIn, repeats };
}
