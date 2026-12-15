// The prelude registry's types (B-279). A slot is one file under src/prelude/; it receives the
// run's parameters and returns its part of the wrapper's prelude. Every string is ES5 on one
// line (the prelude is one line of the posted script), without line comments, and ends in ";"
// or "}". The core's names are in scope: q(x) (a JSON string), strings(a) (a JSON array of
// strings), OWN, PRINT, P (the run's literal) and refuse(kind, detailJson).

import type { WriteTargets } from "../analyzer/types.js";

export type { WriteTargets } from "../analyzer/types.js";

/** What a run gives every slot. */
export interface PreludeParams {
  /** A protected instance: the wrapper has no write helpers (OD-11, B-227). */
  readOnly: boolean;
  /** table → fields asserted to exist before the script runs (B-613). */
  schema?: Record<string, string[]>;
  /** Cap on the result's JSON length in characters (B-613). */
  maxResult?: number;
  /** The script's own parameters (`A4S.params`). */
  params: Record<string, unknown>;
  /** A write-mode run (B-255: `--write`, or a W or X finding): the never slot checks its targets (B-034). */
  write?: boolean;
  /**
   * The run's resolved write targets, also in the run's literal as `P.targets` (B-034): the
   * analysis's literal tables, ops, fields and properties. B-265 shares the parameter.
   */
  targets?: WriteTargets;
  /** In a write-mode run, shadows the record classes for the script (B-036, table-guard.ts). No CLI path sets it yet. */
  tableGuard?: boolean;
  /** The run is inside a story frame: only an explicit `false` production property passes (B-969, production.ts). No CLI path sets it yet. */
  inFrame?: boolean;
}

export interface PreludePart {
  /** Function declarations and variables, placed after the write helpers. */
  helpers?: string[];
  /**
   * Statements of `before()` that need nothing of the script, run before its body is compiled
   * (B-034: the never list's check comes ahead of a compile error, which asks for a retry).
   */
  first?: string[];
  /**
   * Statements of `before()`, in registry order, after the body compiled and before `S`. A failed
   * check ends `before()` with `refuse(kind, detailJson)`: the `P` marker, and nothing of the
   * script runs. `detailJson` is a JSON object text built by hand.
   */
  before?: string[];
  /** Statements run just before the script's first line, after `S`. */
  line1?: string[];
  /** Statements of `meta()` extending the local `o` (the marker's JSON members) with `field(o, key, json)`. */
  meta?: string[];
  /** Members of `A4S`, as `name: expression`. */
  api?: string[];
}

export type PreludeSlot = (params: PreludeParams) => PreludePart;
