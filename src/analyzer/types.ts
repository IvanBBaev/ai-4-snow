// Shared types of the pre-run script analyzer (reviews/07 §2.2). Pure: no I/O.
//
// Positions in findings are 1-based lines and 1-based columns. Columns count UTF-16
// code units, as acorn and most editors do. Offsets are 0-based UTF-16 offsets into the
// normalised source text (see source.ts).

import type { UnreadKnowledge } from "./api.js";
import type { AnalyzerKnowledge } from "./rules/kb.js";

/** `block` stops the run, `warn` runs and reports, `info` is shown only by `check`/`--verbose`. */
export type Action = "block" | "warn" | "info";

/**
 * `fix`: the agent rewrites the script. `approve`: only the user can unlock it (see `unlock`).
 * `none`: nothing unlocks it (a write refused on a protected instance, B-227; the never list, B-019;
 * an analysis that did not complete, ANALYZER-INTERNAL, FIX-112).
 */
export type Resolve = "fix" | "approve" | "none";

/** Target ES level. ES5 everywhere unless a capability probe proved otherwise (R-22). */
export type EsLevel = "es5" | "es2021";

export const DEFAULT_ES_LEVEL: EsLevel = "es5";

/** Version of the rule engine, reported as `analysis.engine`. */
export const ENGINE_VERSION = "0.1.0";

export interface Position {
  /** 1-based. */
  line: number;
  /** 1-based, in UTF-16 code units. */
  column: number;
}

export interface Edit {
  line: number;
  column: number;
  /** Number of UTF-16 code units replaced. */
  length: number;
  text: string;
  /** True when the edit cannot change behaviour and may be applied by `--fix`. */
  safe: boolean;
}

export interface Finding {
  /** Rule ID, e.g. `ES-SYNTAX`, `WRITE-DML`. */
  rule: string;
  action: Action;
  resolve: Resolve;
  line: number;
  column: number;
  /** Every line of a grouped finding, when the rule fired more than once. */
  lines?: number[];
  /** The source line of `line`, trimmed. */
  snippet: string;
  message: string;
  fix?: string;
  edits?: Edit[];
  /** The flag that unlocks an `approve` finding, e.g. `--write`. */
  unlock?: string;
  /**
   * The finding is on the never list (B-019, src/never/): it blocks on every profile, and no flag
   * or comment unlocks it (`resolve: "none"`, no `unlock`).
   */
  never?: true;
  suggestions?: string[];
  /** How sure the rule is; absent means high. The fallback scan of an unparseable script reports `medium`. */
  confidence?: Confidence;
  /**
   * The table the finding is about, when the analyzer knows it (EXEC-QUERY-SCRIPT: the table of the
   * query, B-018; the table rules and the never list's table rows, B-259; WRITE-SCHEMA of a
   * TableUtils drop: the table it drops, B-035). Absent when the analyzer cannot resolve it. A tier-X
   * finding with a table is unlocked only by `--allow RULE:table`, one without by the bare rule (B-260).
   */
  table?: string;
}

export type Confidence = "high" | "medium" | "low";

export interface AnalyzeOptions {
  /**
   * The script is sent unwrapped (`--raw`): a top-level `return` is a syntax error.
   * Otherwise the script is parsed as the body of the wrapper's function.
   */
  raw?: boolean;
  /** Target ES level; defaults to {@link DEFAULT_ES_LEVEL}. */
  es?: EsLevel;
  /** The scope the script is judged for (target.ts): "global" adds the global-only checks; absent: not known. */
  scope?: string;
  /** The run records data changes for rollback: WRITE-NO-ROLLBACK is not reported. */
  rollback?: boolean;
  /**
   * The run is in write mode (B-255: --write, or a W or X finding, which judgeScript reads off a
   * first analysis): a check that a table exists exempts no table the knowledge lacks (FIX-123).
   */
  write?: boolean;
  /** The knowledge build of the target instance: the KB-* rules run only with it (B-315). */
  knowledge?: AnalyzerKnowledge;
  /** The instance's knowledge was built and cannot be used: a write of any table is WRITE-CODE, with or without `knowledge` (FIX-318). */
  unread?: UnreadKnowledge;
  /** The target is a scoped application (CORR-GS-PRINT-SCOPED); the CLI runs in global only. */
  scoped?: boolean;
  /** The script runs inside a story frame: FRAME-READ-STRICT judges it (B-967). */
  frame?: boolean;
  /** The text of each `--file` by its parameter's name (`A4S.params`): the never list counts it as a string of the script (FIX-064). */
  files?: Readonly<Record<string, string>>;
  /** The profile's `SN_PERF_ALLOW` (B-273): `table:field` names a person says are indexed, for PERF-HOT-TABLE-SCAN. */
  perfAllow?: readonly string[];
}

/** A record write's op, as the never list names it. */
export type WriteOp = "insert" | "update" | "delete";

/**
 * The writes a script names with literals (B-034, rules/targets.ts): what `before()` checks
 * against its copy of the never list. Names are trimmed and in lower case, each list sorted. A
 * write the analyzer cannot resolve to a literal is not here; its own rules judge it.
 */
export interface WriteTargets {
  /**
   * A table written: the ops the script runs on its records, the fields it sets on them, and, where
   * the run's knowledge holds the table and they decide the MFA row's hierarchy rule, its ancestors
   * (FIX-287), and the fields of a password or secret type it may set there (B-946).
   */
  tables: Array<{ table: string; ops: WriteOp[]; fields?: string[]; fieldsUnknown?: true; ancestors?: string[]; secretFields?: string[] }>;
  /** System properties the script sets by a literal name. */
  properties: string[];
  /**
   * The sys_ids the script's strings and its `--file` texts may hold, in a script that writes a
   * table of a control's named records, writes one the analyzer cannot resolve, or runs a scheduled
   * job (FIX-273): `before()` reads which records they are and refuses one of a control's.
   */
  recordKeys?: string[];
}

export interface Analysis {
  engine: string;
  target: { es: EsLevel };
  /** The script's literal write targets (B-034); absent when it did not parse or names none. */
  targets?: WriteTargets;
  /**
   * False when the script did not parse or the analyzer failed. The findings are then
   * `ES-SYNTAX` / `ES-RHINO-EXT` or `ANALYZER-INTERNAL`, plus the fallback scan's safety
   * findings (fallback.ts). `META-HIDDEN-CHAR` (rules/hidden.ts) and `META-TRAILER-FORGED`
   * (rules/trailer.ts) are reported either way.
   */
  parsed: boolean;
  findings: Finding[];
  /** Set when the analyzer threw (ANALYZER-INTERNAL); the stack goes to the history entry. */
  internalError?: { message: string; stack?: string };
  /**
   * A check that a table exists (gs.tableExists(), isValid()) kept a table the knowledge lacks
   * from KB-UNKNOWN-TABLE: the analysis holds for a run in read mode only, and judgeScript judges
   * a run in write mode again with `write` (FIX-123).
   */
  checkExempted?: true;
}
