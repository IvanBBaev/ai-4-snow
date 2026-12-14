import type { PreludeSlot } from "./types.js";

/**
 * The instance's time at a run's start and end (B-350, RUN-CLOCK; OD-52 I4-Q5, I4-Q8): `t0` read as
 * the first act of `before()`, before any check and before the script's first line, `t1` in
 * `meta()`, after the script. Both are `new GlideDateTime().getValue()`, UTC `YYYY-MM-DD HH:MM:SS`,
 * whole seconds. `skewS` is the local time the answer arrived minus `t1`, in whole seconds
 * (positive: the local clock runs ahead), approximate as it includes the transfer; only the
 * runner adds it, never the wrapper.
 */
export interface InstanceTime {
  t0?: string;
  t1?: string;
  skewS?: number;
}

/**
 * The constructor and its prototype's getValue are taken before the script runs (uncurried, as B-227 takes the
 * other platform calls), so a script that replaces the global or the prototype's method changes neither read.
 * Without a prototype method (a host object that has none), the instance's own getValue is called.
 */
const HELPERS = [
  "var CLOCK = typeof GlideDateTime === 'undefined' ? null : GlideDateTime, CLOCK_VALUE = null, T0 = '';",
  "try { if (CLOCK && CLOCK.prototype && typeof CLOCK.prototype.getValue === 'function') { CLOCK_VALUE = uncurry(CLOCK.prototype.getValue); } } catch (e) {}",
  "function clockRead() { try { if (CLOCK) { var d = new CLOCK(), v = CLOCK_VALUE ? CLOCK_VALUE(d) : d.getValue(); return v ? str(v) : ''; } } catch (e) {} return ''; }",
];

/**
 * The clock slot (B-350): two reads of the instance's clock, no query, no wait and no extra POST. A
 * read that fails or returns nothing leaves its field out; nothing is guessed. unobserved: B-138
 * records that `new GlideDateTime().getValue()` in the global scope is UTC in this format, and
 * whether `GlideDateTime.prototype.getValue` is a function there (else the instance's own method
 * is called, which a script could replace on a host object that allows it). The CLI keeps only a
 * value of the format ({@link instanceTimeOf}).
 */
export const slot: PreludeSlot = () => ({
  helpers: HELPERS,
  first: ["T0 = clockRead();"],
  meta: [
    "var T1 = clockRead(), it = ''; if (T0) { it = field(it, 't0', q(T0)); } if (T1) { it = field(it, 't1', q(T1)); } if (it) { o = field(o, 'instanceTime', '{' + it + '}'); }",
  ],
});

const STAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

/** Epoch milliseconds of an instance time (`YYYY-MM-DD HH:MM:SS`, UTC), or undefined for anything else, a day or hour out of range included. */
export function instanceMs(value: unknown): number | undefined {
  if (typeof value !== "string" || !STAMP.test(value)) return undefined;
  const ms = Date.parse(`${value.replace(" ", "T")}Z`);
  // Date.parse rolls 2026-02-30 over to March: the value must come back as it was.
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19).replace("T", " ") === value ? ms : undefined;
}

/** The meta marker's `instanceTime`, typed and checked: `t0` and `t1` of the format, anything else dropped. */
export function instanceTimeOf(value: unknown): Pick<InstanceTime, "t0" | "t1"> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { t0, t1 } = value as Record<string, unknown>;
  const kept = {
    ...(instanceMs(t0) !== undefined ? { t0: t0 as string } : {}),
    ...(instanceMs(t1) !== undefined ? { t1: t1 as string } : {}),
  };
  return kept.t0 || kept.t1 ? kept : undefined;
}

/** The run's `instanceTime`: the marker's times and, with `t1`, the skew of the local clock at `arrivedMs`. */
export function withSkew(time: Pick<InstanceTime, "t0" | "t1">, arrivedMs: number): InstanceTime {
  const t1 = instanceMs(time.t1);
  return t1 === undefined || !Number.isFinite(arrivedMs) ? { ...time } : { ...time, skewS: Math.round((arrivedMs - t1) / 1000) };
}
