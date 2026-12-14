// The literal tables a table argument can take (FIX-006), for the table rules of perf.ts.
// Pure: no I/O.
//
// `values.ts` knows a table only when the argument is one known string. A script that
// loops over tables or hands them to a helper names them elsewhere: in an array literal
// (`['syslog', 'sysevent'].forEach(function (t) { new GlideRecord(t) … })`, a named callback
// `tables.forEach(scan)`, `reduce`'s element, `tables[i]`, `for (var t of tables)`), in a
// helper's call arguments (`scan('syslog')` for `function scan(t) { new GlideRecord(t) … }`) or
// in a parameter's default value. `tables()` collects every literal string such an argument can
// take that the caller wants (`wanted`: perf.ts asks for the huge tables); any other part adds
// nothing. The search visits each node once per argument, and the answer for a variable is kept
// for the next argument that names it, so the cost stays linear in the script. It is bounded in
// depth: past {@link MAX_TABLE_ARG_DEPTH} steps the table is unknown, as any table the analyzer
// cannot name (a known gap, like `join`, `split`, `push`, `.call` and object properties).

import type { AnyNode, CallExpression, Function as FunctionNode } from "../../../vendor/acorn/acorn.mjs";
import { isFunction, staticPropertyName } from "../ast.js";
import type { Binding } from "../scope.js";
import type { FinishContext, WalkRule } from "../walk.js";
import { unwrap } from "./records.js";

/** Variables, elements and parameters followed from one argument, at most. */
export const MAX_TABLE_ARG_DEPTH = 32;
/** Wanted tables collected for one argument, at most: one is enough to report. */
export const MAX_TABLE_ARGS = 16;

/** Array methods whose callback gets each element as a parameter, and that parameter's index. */
export const ELEMENT_CALLBACKS = new Map([
  ["forEach", 0],
  ["map", 0],
  ["filter", 0],
  ["some", 0],
  ["every", 0],
  ["find", 0],
  ["findIndex", 0],
  ["flatMap", 0],
  ["reduce", 1],
  ["reduceRight", 1],
]);

export interface TableArgs {
  /** Joins the shared walk: records the calls of local functions and the array callbacks. */
  readonly rule: WalkRule;
  /** The literal strings the argument can take (its known value included) that `wanted` keeps, in first-seen order. */
  tables(arg: AnyNode | undefined, ctx: FinishContext): string[];
}

export function tableArgs(wanted: (name: string) => boolean): TableArgs {
  /** A function passed as the callback of `array.forEach(…)` and the like → that call and the element's index. */
  const callbackOf = new Map<AnyNode, { call: CallExpression; index: number }>();
  /** The calls of each local binding called by name: `scan('syslog')`. */
  const callsOf = new Map<Binding, CallExpression[]>();
  /** The calls of each function, built from `callsOf` on first use (after the walk). */
  let callsOfFunction: Map<AnyNode, CallExpression[]> | undefined;
  /** The answer for a variable, once found: any later argument that names it gets the same. */
  const byBinding = new Map<Binding, string[]>();

  const functionsOf = (binding: Binding): AnyNode[] =>
    binding.definitions.flatMap((d) => {
      if (d.kind === "function") return [d.node];
      const value = d.value === undefined ? undefined : unwrap(d.value);
      return value !== undefined && isFunction(value) ? [value] : [];
    });

  const rule: WalkRule = {
    name: "table-args",
    enter: {
      CallExpression(node, ctx) {
        const callee = unwrap(node.callee);
        if (callee.type === "Identifier") {
          const binding = ctx.binding(callee);
          if (binding) {
            const list = callsOf.get(binding) ?? [];
            list.push(node);
            callsOf.set(binding, list);
          }
        }
        const index = callee.type === "MemberExpression" ? ELEMENT_CALLBACKS.get(staticPropertyName(callee) ?? "") : undefined;
        const first = node.arguments[0];
        if (index === undefined || !first || first.type === "SpreadElement") return;
        const callback = unwrap(first);
        if (isFunction(callback)) callbackOf.set(callback, { call: node, index });
        else if (callback.type === "Identifier") {
          const binding = ctx.binding(callback);
          for (const fn of binding ? functionsOf(binding) : []) callbackOf.set(fn, { call: node, index });
        }
      },
    },
  };

  const callsOfFn = (fn: AnyNode): readonly CallExpression[] => {
    if (!callsOfFunction) {
      const index = new Map<AnyNode, CallExpression[]>();
      for (const [binding, calls] of callsOf) {
        for (const f of functionsOf(binding)) {
          const list = index.get(f) ?? [];
          for (const call of calls) list.push(call);
          index.set(f, list);
        }
      }
      callsOfFunction = index;
    }
    return callsOfFunction.get(fn) ?? [];
  };

  const tables = (arg: AnyNode | undefined, ctx: FinishContext): string[] => {
    const top = arg === undefined ? undefined : unwrap(arg);
    const topBinding = top?.type === "Identifier" ? ctx.scopes.resolve(top) : undefined;
    const known = topBinding ? byBinding.get(topBinding) : undefined;
    if (known) return known;

    const out = new Set<string>();
    const seen = new Set<AnyNode>();
    const add = (value: string): void => {
      if (out.size < MAX_TABLE_ARGS && wanted(value)) out.add(value);
    };

    const strings = (node: AnyNode | undefined, depth: number): void => {
      if (!node || depth > MAX_TABLE_ARG_DEPTH || seen.has(node) || out.size >= MAX_TABLE_ARGS) return;
      seen.add(node);
      const n = unwrap(node);
      for (const value of ctx.valueOf(n)) if (value.kind === "Str") add(value.value);
      switch (n.type) {
        case "Identifier": {
          const binding = ctx.scopes.resolve(n);
          if (!binding) return;
          const answer = byBinding.get(binding);
          if (answer) {
            for (const value of answer) add(value);
            return;
          }
          for (const definition of binding.definitions) {
            if ((definition.kind === "init" || definition.kind === "assign") && definition.value) strings(definition.value, depth + 1);
            else if (definition.kind === "iterate" && definition.node.type === "ForOfStatement") elements(definition.node.right, depth + 1);
            else if (definition.kind === "param") parameter(definition.node, definition.target, depth + 1);
          }
          return;
        }
        case "MemberExpression":
          if (n.computed) elements(n.object, depth + 1);
          return;
        case "ConditionalExpression":
          strings(n.consequent, depth + 1);
          strings(n.alternate, depth + 1);
          return;
        case "LogicalExpression":
          strings(n.left, depth + 1);
          strings(n.right, depth + 1);
          return;
        default:
          return;
      }
    };

    /** The strings among the elements of an array: a literal, or a variable holding one. */
    const elements = (node: AnyNode, depth: number): void => {
      if (depth > MAX_TABLE_ARG_DEPTH || seen.has(node)) return;
      seen.add(node);
      const n = unwrap(node);
      if (n.type === "ArrayExpression") {
        for (const element of n.elements) if (element && element.type !== "SpreadElement") strings(element, depth + 1);
      } else if (n.type === "Identifier") {
        const binding = ctx.scopes.resolve(n);
        for (const definition of binding?.definitions ?? []) {
          if ((definition.kind === "init" || definition.kind === "assign") && definition.value) elements(definition.value, depth + 1);
        }
      }
    };

    /** A parameter: its default value, the elements of the array a callback iterates, or a helper's call arguments. */
    const parameter = (fn: AnyNode, target: AnyNode, depth: number): void => {
      if (!isFunction(fn)) return;
      const params = (fn as FunctionNode).params;
      let index = params.findIndex((param) => param === target);
      if (index < 0) {
        index = params.findIndex((param) => param.type === "AssignmentPattern" && param.left === target);
        const param = params[index];
        if (param?.type !== "AssignmentPattern") return;
        strings(param.right, depth);
      }
      const iterated = callbackOf.get(fn);
      if (iterated) {
        const callee = unwrap(iterated.call.callee);
        if (index === iterated.index && callee.type === "MemberExpression") elements(callee.object, depth);
      }
      for (const call of callsOfFn(fn)) {
        const argument = call.arguments[index];
        if (argument && argument.type !== "SpreadElement") strings(argument, depth);
      }
    };

    strings(arg, 0);
    const answer = [...out];
    if (topBinding) byBinding.set(topBinding, answer);
    return answer;
  };

  return { rule, tables };
}
