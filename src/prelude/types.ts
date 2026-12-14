// The prelude registry's types (B-279). A slot is one file under src/prelude/; it receives the
// run's parameters and returns its part of the wrapper's prelude. Every string is ES5 on one
// line (the prelude is one line of the posted script), without line comments, and ends in ";"
// or "}". The core's names are in scope: q(x) (a JSON string), strings(a) (a JSON array of
// strings), OWN, PRINT, P (the run's literal) and refuse(kind, detailJson).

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
}

export interface PreludePart {
  /** Function declarations and variables, placed after the write helpers. */
  helpers?: string[];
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
