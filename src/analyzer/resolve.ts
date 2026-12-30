// The values of variables that are written with other variables (FIX-087). Pure: no I/O.
//
// `values.ts` gives a variable the union of what its definitions hold, and a definition may name
// other variables. Read by recursion, a chain of them (`a2 = a1`, …) needs the stack, so it was cut
// at a length, and only when it was first read from its end. Here the variables a definition names
// are found first, and each is resolved before the ones that need it, in a loop (Tarjan's
// algorithm): a chain resolves at any length, from either end.
//
// Variables that depend on each other (`u = t; t = u`) form a cycle, resolved together: each starts
// as unknown (or as `start`), and in each pass the definitions that name a variable whose value
// changed are read again, until none gains one. What a variable starts as, and the order of the
// passes, do not depend on which of them the rules ask for, so neither does its value.

import type { AnyNode } from "../../vendor/acorn/acorn.mjs";
import type { Binding } from "./scope.js";

/**
 * The passes over a cycle do at most this many times the work of the first one, so the cost stays
 * linear in the script. From the second pass on a variable only gains values, up to the size of a
 * union, so a definition is read again at most that often for each variable of the cycle it names,
 * and each change reads the union of all the variable's definitions again: only a definition that
 * names dozens of variables which change one after the other, or a variable with about a thousand
 * definitions, can get there. Past it, the variables keep the values found so far, the unknown one
 * included.
 */
export const MAX_CYCLE_WORK = 256;

/**
 * How often a variable of a cycle whose union was too large to hold gains what its next values let
 * go; past it, it keeps only that there is more. So a cycle's cost does not grow with what such a
 * value may keep (FIX-242).
 */
export const MAX_FULL_TURNS = 8;

export interface ResolverOptions<T> {
  /** The expressions that write the variable, in source order; undefined for a write whose value is not known. */
  definitions(binding: Binding): ReadonlyArray<AnyNode | undefined>;
  /**
   * The value of an expression. It asks the resolver for every variable the expression's value can
   * depend on, whatever the values of the others are: a variable asked for only once another is
   * known would be missed (the resolver throws then, and the analysis fails closed).
   */
  read(expr: AnyNode): T;
  union(values: readonly T[]): T;
  same(a: T, b: T): boolean;
  /**
   * The next value of a variable of a cycle that holds `held`, without what another turn of the
   * cycle only makes longer (`q = q.where(…)` adds no GlideQuery to the one `q` holds).
   */
  turn(next: T, held: T): T;
  /** The value of a variable that is not known; a union too large to hold is it too. */
  unknown: T;
  /**
   * True for a union that was too large to hold, where the unknown value may keep what the union let
   * go (values.ts); by default a value that is the `unknown` one. With it, a variable of a cycle past
   * the bound is still read again, for what its next values let go.
   */
  collapsed?(value: T): boolean;
  /** What a variable of a cycle holds before any of its definitions is read; `unknown` by default. */
  start?: T;
  /**
   * `value` with the unknown one: what a variable of a cycle keeps when its next value is too large, or the passes are cut before it is known.
   * `next` is that next value; with `closed`, only that it holds more than `value` is kept of it.
   */
  withUnknown(value: T, next?: T, closed?: boolean): T;
  /** The work done so far. */
  work(): number;
}

/** A variable being resolved (Tarjan's algorithm). */
interface Frame {
  binding: Binding;
  /** Its number: how many variables were entered before it. Never reused. */
  index: number;
  /** The lowest number of a variable still open that it reaches. */
  low: number;
  /** The variables its definitions name that are still to visit. */
  needs: Binding[];
  /** How many open variables there were when it was entered. */
  openFrom: number;
}

/** One definition of a variable of a cycle. */
interface Write<T> {
  binding: Binding;
  expr: AnyNode | undefined;
  value: T;
}

export function createResolver<T>(options: ResolverOptions<T>): (binding: Binding) => T {
  const { read, union, same, unknown } = options;
  const collapsed = options.collapsed ?? ((value: T): boolean => same(value, unknown));
  const values = new Map<Binding, T>();
  /** While a definition is read for the first time: the variables it names that have no value yet. */
  let asked: Set<Binding> | undefined;
  /** While a cycle is resolved: the value each of its variables has in this pass. */
  let pass: Map<Binding, T> | undefined;

  const readFirst = (expr: AnyNode): { value: T; needs: Set<Binding> } => {
    const needs = new Set<Binding>();
    asked = needs;
    try {
      return { value: read(expr), needs };
    } finally {
      asked = undefined;
    }
  };

  /** Gives the variables of a cycle their values, or the one variable that is in none. */
  const settle = (members: readonly Binding[]): void => {
    const current = new Map(members.map((binding) => [binding, options.start ?? unknown]));
    const writesOf = new Map<Binding, Array<Write<T>>>();
    /** The definitions that name each variable of the cycle. */
    const readersOf = new Map<Binding, Array<Write<T>>>();
    const started = options.work();
    pass = current;
    try {
      for (const binding of members) {
        const writes = options.definitions(binding).map((expr) => ({ binding, expr, value: unknown }));
        writesOf.set(binding, writes);
        for (const write of writes) {
          if (!write.expr) continue;
          const { value, needs } = readFirst(write.expr);
          write.value = value;
          for (const need of needs) {
            const readers = readersOf.get(need);
            if (readers) readers.push(write);
            else readersOf.set(need, [write]);
          }
        }
      }
      /** The variables past the bound, and how often each was read since. */
      const full = new Map<Binding, number>();
      let unions = 0;
      let limit: number | undefined;
      let due: Iterable<Binding> = members;
      for (;;) {
        const changed: Binding[] = [];
        for (const binding of due) {
          if (full.has(binding) && !options.collapsed) continue;
          const writes = writesOf.get(binding)!;
          unions += writes.length;
          const before = current.get(binding)!;
          // After the first pass a variable keeps what it has: the passes cannot go round and round.
          const held = limit === undefined ? [] : [before];
          let next = options.turn(union([...held, ...writes.map((write) => write.value)]), before);
          if (same(next, before)) continue;
          if (full.has(binding) || (collapsed(next) && !collapsed(before))) {
            const turns = full.get(binding) ?? 0;
            full.set(binding, turns + 1);
            next = options.withUnknown(before, next, turns >= MAX_FULL_TURNS);
            if (same(next, before)) continue;
          }
          current.set(binding, next);
          changed.push(binding);
        }
        const again = new Set(changed.flatMap((binding) => readersOf.get(binding) ?? []));
        const work = options.work() - started + unions;
        limit ??= work * MAX_CYCLE_WORK;
        if (again.size === 0) break;
        if (work > limit) {
          // Started from anything else, the variables do not hold the unknown value yet.
          if (options.start !== undefined) for (const [binding, value] of current) current.set(binding, options.withUnknown(value));
          break;
        }
        for (const write of again) write.value = read(write.expr!);
        due = new Set([...again].map((write) => write.binding));
      }
    } finally {
      pass = undefined;
    }
    for (const [binding, value] of current) values.set(binding, value);
  };

  const resolve = (root: Binding): T => {
    const indexOf = new Map<Binding, number>();
    const frames: Frame[] = [];
    /** The variables entered that have no value yet, in that order. */
    const open: Binding[] = [];
    const enter = (binding: Binding): void => {
      const index = indexOf.size;
      indexOf.set(binding, index);
      const needs = new Set<Binding>();
      const own: T[] = [];
      for (const expr of options.definitions(binding)) {
        const first = expr && readFirst(expr);
        own.push(first ? first.value : unknown);
        if (first) for (const need of first.needs) needs.add(need);
      }
      // It names no variable without a value, so what was read is final: as `settle` ends after one pass.
      if (needs.size === 0) {
        const before = options.start ?? unknown;
        const value = options.turn(union(own), before);
        values.set(binding, same(value, before) ? before : same(value, unknown) ? options.withUnknown(before) : value);
        return;
      }
      frames.push({ binding, index, low: index, needs: [...needs], openFrom: open.length });
      open.push(binding);
    };
    enter(root);
    while (frames.length > 0) {
      const frame = frames[frames.length - 1]!;
      const next = frame.needs.pop();
      if (next) {
        const index = indexOf.get(next);
        if (index === undefined) enter(next);
        else if (!values.has(next)) frame.low = Math.min(frame.low, index);
        continue;
      }
      frames.pop();
      const parent = frames[frames.length - 1];
      if (parent) parent.low = Math.min(parent.low, frame.low);
      if (frame.low === frame.index) settle(open.splice(frame.openFrom));
    }
    return values.get(root)!;
  };

  return (binding) => {
    const known = values.get(binding);
    if (known !== undefined) return known;
    asked?.add(binding);
    const inPass = pass?.get(binding);
    if (inPass !== undefined) return inPass;
    if (pass) throw new Error("a variable was asked for only once the value of another was known");
    return asked ? unknown : resolve(binding);
  };
}
