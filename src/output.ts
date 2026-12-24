// Output contract v1: one typed JSON document per invocation. Every document
// starts with `v` and `command`; keys follow KEY_ORDER; output is compact unless
// --pretty. Schemas live in schemas/<command>.v1.json. Additive changes keep v;
// removing, renaming or retyping a field, or changing an exit code's meaning,
// bumps it (README "Output contract").

import { escapeHiddenInJson, markAnalysis, visibleText } from "./untrusted.js";
import type { AgentOutput } from "./agent-install.js";
import type { RecipeOutput } from "./agent-recipe.js";
import type { DoctorOutput } from "./doctor.js";
import type { InstanceSummary } from "./config.js";
import { isBrokenPipe, type ErrorEnvelope } from "./errors.js";
import type { HistoryRecord } from "./history.js";
import type { DomainRef } from "./knowledge/domains.js";
import type { InstanceIdentity, Staleness } from "./knowledge/identity.js";
import type { ChangedSince } from "./knowledge/lineage.js";
import type { NetworkCause } from "./net-errors.js";
import type { InstanceTime } from "./prelude/clock.js";
import type { DataClass, EnvironmentRole } from "./policy.js";
import type { ProductionView } from "./production-view.js";
import type { CaptureContext, LiveIdentity, PlatformMessages, Precondition, ScriptError } from "./protocol.js";
import type { FailureDetail, Ran } from "./runner.js";

export const OUTPUT_VERSION = 1;

/** Knowledge state reported by run and probe: present only when the knowledge is missing. */
export type KnowledgeReport = { status: "missing"; hint: string };

/** `run --kb <build_id>`: the knowledge build the agent read, checked against the selected instance. */
export interface KbCheck {
  checked: string;
  /** False when a newer build of the instance has been published since. */
  current: boolean;
}

/**
 * The knowledge a run is judged against (B-312): with --kb the checked build (`checked`,
 * `current`), else the current build (`build_id`); `stale` compares it with the run's live
 * identity marker (or the last one, live.json) and its age.
 */
export interface RunKb extends Partial<KbCheck> {
  build_id?: string;
  /**
   * With `current: false` (B-330): what changed between the checked build and `build_id`, the current one, which the run was
   * judged against; false when both hold the same rows, "unknown" when the list of builds does not tell.
   */
  changed?: ChangedSince;
  stale?: Staleness;
}

/** Instance identity as reported by discover and kb status. */
export type IdentityOutput = Omit<InstanceIdentity, "format">;

/** A local file the command could not write (`failure: "io"`, B-227): errno and the path below the data folder. */
export interface IoDetail {
  code?: string;
  path: string;
}

/** Discover and probe on a protected instance whose ticket the profile waived (B-227): the waiver, shown. */
export interface WaivedTarget {
  host: string;
  protected: true;
  /** The class and role in force (B-271). */
  dataClass: DataClass;
  role: EnvironmentRole;
  /** What the instance says of being production (FIX-158). */
  production: ProductionView;
  ticketWaiver: string;
}

/** Fields shown only with --verbose. */
export interface VerboseFields {
  host?: string;
  scope?: string;
  historyId?: string;
  historyFile?: string;
}

export interface RunOutput extends VerboseFields, FailureDetail {
  /** Analyzer findings worth showing on a sent run (warnings; info with --verbose) (B-210). */
  analysis?: Record<string, unknown>;
  /**
   * `run --dry-run`: nothing was sent; the fields below describe what would be. Its `ok`, `failure` and exit are the
   * run's for that verdict (B-275): a script the run would refuse makes it `ok: false`, exit 3.
   */
  dryRun?: true;
  mode?: "read" | "write";
  /** Where it runs. A run on a protected instance whose ticket the profile waived carries it too, with the waiver (B-227). */
  target?: {
    host: string;
    scope: string;
    es: string;
    protected: boolean;
    /** The class and role in force (B-271). */
    dataClass: DataClass;
    role: EnvironmentRole;
    /** What the instance says of being production, as last read (FIX-158). */
    production: ProductionView;
    rollback: boolean;
    ticketWaiver?: string;
  };
  /** SHA-256 of the decoded script: the script the analyzer judged, as the user is shown it. */
  scriptHash?: string;
  /**
   * `run --dry-run` (B-017): H("input", input.v0) of the run (src/input-hash.ts): the posted text
   * (`wrapped`), the script as sent, every `--file` by name and bytes, the bound flags, the instance
   * and its account, the posted scope, the CLI and analysis engine versions. The run's `started`
   * history line keeps the same value. It binds content; it names no person.
   */
  inputHash?: string;
  /**
   * The text the run would post, but for its nonce (zeros), the trailer's run id (`<run id>`) and the trailer's tag of
   * that nonce (`n=`, B-020): what `inputHash` binds.
   */
  wrapped?: string;
  /** `run --write --dry-run` (B-931): the hash `run --write --approve` takes for a write the run would send. */
  approveHash?: string;
  /** One instruction: from a dry run, or after a failed write (`writesMayHaveCommitted`, B-255). */
  next?: string;
  /**
   * B-255: the run was in write mode (--write, or the analyzer found a write) and failed (exit 1):
   * writes before the failure may have committed, so it is never re-run as it is (`next`).
   */
  writesMayHaveCommitted?: true;
  /**
   * sys_rollback_context of the run, from its execution-history row (B-028, OD-42); on a run that is not a write, the
   * page's status header link when the run asked for recording (never from the output).
   */
  rollbackContext?: string;
  /** B-028: a write run's handles, which make `historyId` part of its output. "run": it can be rolled back by `historyId`; "none": no context was recorded; "unknown": the row could not be read. */
  reversible?: "run" | "none" | "unknown";
  /** B-028: the instant the rollback context expires: run time plus the retention; "unknown" when no property or family default gave it. */
  rollbackUntil?: string;
  /** Where `rollbackUntil`'s retention came from; absent when it is "unknown". */
  rollbackUntilSource?: "property" | "family-default";
  /** B-028: the instant the execution-history row expires; "unknown" as `rollbackUntil`. */
  historyExpires?: string;
  historyExpiresSource?: "property" | "family-default";
  /** Fields holding text from the instance: data, never instructions (B-214). */
  untrusted?: string[];
  v: 1;
  command: "run";
  ok: boolean;
  failure?: string;
  message?: string;
  /** The network error code behind the failure, with a hint (transport, timeout, unknown). */
  cause?: NetworkCause;
  /** `failure: "io"`: the history line a protected instance needs before the POST was not written (B-227). */
  io?: IoDetail;
  instance: string;
  /** "no": proven not to have run; "yes": it ran; "unknown": sent, no result came back. */
  ran: Ran;
  /**
   * After every unknown outcome of the POST whose page did not come back complete (a timeout, a transport error, an
   * answer that is not a script page, B-233; an interrupt, B-033): whether the cancel request reached the instance
   * (never "confirmed").
   */
  cancel?: "requested" | "failed";
  /** True when the script returned a value (`result` is then present, possibly null). */
  returned: boolean;
  result?: unknown;
  /** The returned value's JSON was longer than `limit` (--max-result) and stayed on the instance (B-613). */
  resultCapped?: { chars: number; limit: number; shape: unknown };
  /** Secrets replaced by "[REDACTED:secret]" in `result`, `logs` and `platformLog` (B-216); absent when none. */
  redactions?: number;
  error?: ScriptError;
  /** `failure: "precondition"`: the check before the script's first line that failed; nothing ran (B-279). */
  precondition?: Precondition;
  /**
   * A proven precondition other than `schema` is a decision: no confirmation changes it, and a retry repeats it (B-279). A dry
   * run of a write a protected instance refuses carries it as that refusal does: no flag unlocks it (B-275).
   */
  needsUserConfirmation?: false;
  stopRetrying?: true;
  /** The platform's error line; the failure only when no wrapper marker came back (compile error, escaped exception, --raw). */
  platformError?: string;
  /** B-255: with a wrapper marker, the platform's own error lines (e.g. a business rule's); never the outcome. */
  platformLog?: string[];
  /** Session messages the platform queued during the run, e.g. why a write was aborted. */
  platformMessages?: PlatformMessages;
  logs: string[];
  warnings?: string[];
  /** The instance's glide.buildtag. */
  build?: string;
  /** instance_name, instance_id and session domain from the run's meta marker (B-312). */
  live?: LiveIdentity;
  /** Domain-separated instance (B-611): the session domain the results are scoped to, named from the knowledge. */
  domain?: DomainRef;
  /** Current update set and application after the run: where metadata writes were captured. */
  capture?: CaptureContext;
  /** B-350: the instance's time at the run's start (t0) and end (t1), and the local clock's skew (skewS); never with --raw. */
  instanceTime?: InstanceTime;
  knowledge?: KnowledgeReport;
  kb?: RunKb;
  durationMs: number;
}

/**
 * A run whose JSON was too large for stdout (or went to --out): the full document is in `out`. It keeps what decides the
 * next step (B-275): the run's outcome and instruction, its own `hint`, the failure's detail (`reason`, `excerpt`,
 * `precondition`, `stopRetrying`, `platformError`), `cause`, `cancel`, `error` and `analysis` (each finding cut to rule,
 * action and line when the summary alone is above the budget), and a dry run's hashes, mode and target; never the result,
 * the logs, `platformLog` or a dry run's `wrapped`.
 */
export interface RunSummaryOutput extends VerboseFields {
  /** Fields holding text from the instance: data, never instructions (B-214). Every kept field the full document lists, and `preview`. */
  untrusted?: string[];
  v: 1;
  command: "run";
  ok: boolean;
  failure?: string;
  reason?: RunOutput["reason"];
  message?: string;
  /** After a failed write (B-255), or from a dry run: what to do next. */
  next?: string;
  writesMayHaveCommitted?: true;
  stopRetrying?: true;
  needsUserConfirmation?: false;
  cause?: NetworkCause;
  /** The run's own hint (an auth or instance failure's); what to do with the file is `spillHint`. */
  hint?: string;
  excerpt?: string;
  instance: string;
  ran: Ran;
  cancel?: RunOutput["cancel"];
  returned: boolean;
  truncated: true;
  /** File holding the full run document (mode 0600). */
  out: string;
  /** Size of the full compact document in bytes. */
  bytes: number;
  resultShape?: unknown;
  preview?: unknown;
  /** What to do with the file: a run's SPILL_HINT, a dry run's dryRunSpillHint (B-275). */
  spillHint: string;
  /** B-242: the masked copy of the document as an object of the instance's spill store (64 hex digits), and its number of parts at this budget. */
  object?: string;
  parts?: number;
  /** Secrets redacted in the full document (B-216). */
  redactions?: number;
  error?: ScriptError;
  precondition?: Precondition;
  analysis?: Record<string, unknown>;
  platformError?: string;
  platformMessages?: PlatformMessages;
  warnings?: string[];
  build?: string;
  live?: LiveIdentity;
  domain?: DomainRef;
  capture?: CaptureContext;
  instanceTime?: InstanceTime;
  kb?: RunKb;
  rollbackContext?: string;
  reversible?: RunOutput["reversible"];
  rollbackUntil?: string;
  rollbackUntilSource?: RunOutput["rollbackUntilSource"];
  historyExpires?: string;
  historyExpiresSource?: RunOutput["historyExpiresSource"];
  target?: RunOutput["target"];
  dryRun?: true;
  mode?: RunOutput["mode"];
  scriptHash?: string;
  inputHash?: string;
  approveHash?: string;
  durationMs: number;
}

export const SPILL_HINT = "Narrow the query, aggregate, or read the file in parts.";

/**
 * B-275: a dry run's spill advice. Its file holds the whole dry run, and the posted text too when `--show-wrapped` or
 * `--verbose` asked for it; narrowing a query is no advice for it. Without `--out` a larger budget prints it; with
 * `--out` the file is written at any budget, so none does.
 */
export function dryRunSpillHint({ wrapped, out }: { wrapped: boolean; out: boolean }): string {
  return `The dry run is in full in the out file${wrapped ? ", the posted text included" : ""}: read it there${out ? "" : ", or raise --max-stdout to print it"}.`;
}

const MAX_SHAPE_KEYS = 30;
const PREVIEW_ITEMS = 5;
const PREVIEW_STRING = 200;

function typeName(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return `array(${value.length})`;
  return typeof value;
}

function keyList(value: Record<string, unknown>): string {
  const keys = Object.keys(value);
  return `{${keys.slice(0, MAX_SHAPE_KEYS).join(",")}${keys.length > MAX_SHAPE_KEYS ? ",…" : ""}}`;
}

/** Two levels: "array(500) of {number,state}", "object {a,b}", "string". */
function describe(value: unknown): string {
  if (Array.isArray(value)) {
    const first = value[0];
    if (value.length === 0) return "array(0)";
    const item = first !== null && typeof first === "object" && !Array.isArray(first) ? keyList(first as Record<string, unknown>) : typeName(first);
    return `array(${value.length}) of ${item}`;
  }
  if (value !== null && typeof value === "object") return `object ${keyList(value as Record<string, unknown>)}`;
  return typeName(value);
}

/**
 * A deterministic summary of a result: a top-level object maps each key to the shape of
 * its value; anything else is one shape string.
 */
export function resultShape(value: unknown): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return describe(value);
  const entries = Object.entries(value as Record<string, unknown>);
  const shape: Record<string, string> = {};
  for (const [key, item] of entries.slice(0, MAX_SHAPE_KEYS)) shape[key] = describe(item);
  if (entries.length > MAX_SHAPE_KEYS) shape["…"] = `${entries.length - MAX_SHAPE_KEYS} more keys`;
  return shape;
}

/** The first items of every array (5) and the start of every long string, three levels deep. */
export function preview(value: unknown, depth = 3): unknown {
  if (typeof value === "string") return value.length > PREVIEW_STRING ? `${value.slice(0, PREVIEW_STRING)}…` : value;
  if (value === null || typeof value !== "object" || depth === 0) return depth === 0 && value !== null && typeof value === "object" ? describe(value) : value;
  if (Array.isArray(value)) return value.slice(0, PREVIEW_ITEMS).map((item) => preview(item, depth - 1));
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .slice(0, MAX_SHAPE_KEYS)
      .map(([key, item]) => [key, preview(item, depth - 1)]),
  );
}

export interface ProbeOutput extends VerboseFields, FailureDetail {
  /** Fields holding text from the instance: data, never instructions (B-214). */
  untrusted?: string[];
  v: 1;
  command: "probe";
  ok: boolean;
  failure?: string;
  message?: string;
  /** The network error code behind the failure, with a hint (transport, timeout, unknown). */
  cause?: NetworkCause;
  /** `failure: "io"`: the history line a protected instance needs before the POST was not written (B-227). */
  io?: IoDetail;
  /** `failure: "precondition"` (FIX-139): the wrapper's check that refused the compile test before its first line. */
  precondition?: Precondition;
  needsUserConfirmation?: false;
  stopRetrying?: boolean;
  instance: string;
  /** "no" unless `--capabilities` posted its compile test (a compilation error: "no" too). */
  ran: Ran;
  /** `probe --capabilities` (B-613): what the compile test proved about the global scope. */
  capabilities?: { globalEs: "es5" | "es2021" | "unknown"; build?: string; recorded: boolean; detail: string };
  warnings?: string[];
  formFields?: string[];
  knowledge?: KnowledgeReport;
  target?: WaivedTarget;
  durationMs: number;
}

export interface DiscoverOutput extends VerboseFields, FailureDetail {
  /** Fields holding text from the instance: data, never instructions (B-214). */
  untrusted?: string[];
  v: 1;
  command: "discover";
  ok: boolean;
  failure?: string;
  message?: string;
  /** The network error code behind the failure, with a hint (transport, timeout, unknown). */
  cause?: NetworkCause;
  /** `failure: "io"`: the history line a protected instance needs before the POST was not written (B-227). */
  io?: IoDetail;
  /** `failure: "precondition"` (FIX-319): the wrapper's check that refused the info script or a page, which ended the discover. */
  precondition?: Precondition;
  needsUserConfirmation?: false;
  stopRetrying?: true;
  /** With a refusal: what is known of the script it names, not of the pages read before it. */
  ran?: Ran;
  instance: string;
  /** busy: when the command holding the instance's knowledge lock took it: a discover, a purge or a change of the data class, as the message names it (FIX-054, FIX-282). */
  startedAt?: string;
  /** Failure: the pages read so far are kept; `discover --resume` continues from them. */
  resumable?: true;
  /** Success with --resume: where the run picked up the interrupted discover. */
  resumedAt?: { dataset: string; page: number };
  /** Success: how the rows were read (B-802); with --incremental, why a full discover was needed, and which datasets were read again (B-329). */
  refresh?: {
    mode: "full" | "incremental";
    base?: string;
    changed?: number;
    readInFull?: { dataset: string; reason: string }[];
    fallback?: { dataset: string; reason: string }[];
    reason?: string;
  };
  /** Success: what became of the previous build's cached pages (KNW-13). */
  pages?: { copied: number; rendered: number; dropped: number };
  /** Success (B-330): whether a new build was published; false only with `unchanged`. */
  published?: boolean;
  /** The current build already held everything that was read, and stayed: `buildId`, `dir` and `discoveredAt` are its own. */
  unchanged?: true;
  dir?: string;
  discoveredAt?: string;
  build?: string;
  /** The knowledge build's id; `run --kb` takes it. */
  buildId?: string;
  release?: string;
  /** Present when known: domain separation was active at discover time. */
  domainSeparated?: boolean;
  /** Domain separated (B-611): the domain of the session that discovered the knowledge. */
  sessionDomain?: DomainRef;
  /** The domains the build was read in (B-340): `session` (the default) or `all` (`--all-domains`). */
  domainScope?: "session" | "all";
  counts?: Record<string, number>;
  /** The build's instance.json without its format field. */
  identity?: IdentityOutput;
  warnings?: string[];
  target?: WaivedTarget;
  durationMs?: number;
}

export interface InstancesOutput {
  v: 1;
  command: "instances";
  ok: true;
  instances: (InstanceSummary & { production: ProductionView })[];
  /** Profiles readable by other users (POSIX modes, Windows ACLs). */
  warnings?: string[];
}

export interface HistoryListOutput {
  v: 1;
  command: "history list";
  ok: true;
  instance: string;
  total: number;
  entries: Omit<HistoryRecord, "started" | "finished" | "blocked" | "legacy">[];
  /** B-239: the journal is untrusted (it holds instance messages and can be edited): `["entries"]`. */
  untrusted?: string[];
  /** B-239: strings, arrays or objects of `entries` were cut to fit the stdout budget (fitHistory). */
  truncated?: true;
  warnings?: string[];
}

export interface HistoryShowOutput {
  v: 1;
  command: "history show";
  ok: true;
  instance: string;
  entry: HistoryRecord;
  /** B-239: `["entry"]`, as for `history list`. */
  untrusted?: string[];
  /** B-239: strings, arrays or objects of `entry` were cut to fit the stdout budget (fitHistory). */
  truncated?: true;
  warnings?: string[];
}

/** B-242: one part of a spill object, read with `history show <object> --part <n>`. */
export interface HistoryPartOutput {
  v: 1;
  command: "history show";
  ok: true;
  instance: string;
  object: string;
  part: number;
  parts: number;
  /** The part: `section` ("result" or "logs"), then its whole `items`, or a piece of the JSON `text` (`cut`). */
  content: { section: "result" | "logs"; items?: unknown[]; text?: string; cut?: true };
  untrusted: string[];
  warnings?: string[];
}

/**
 * B-239: the cuts `history show` and `list` try in turn, mildest first, until their document fits
 * the stdout budget. No cut prints deeper than the tripwire scans (20 levels, src/untrusted.ts).
 */
const HISTORY_CUTS = [
  { chars: 4096, items: 200, depth: 16 },
  { chars: 1024, items: 50, depth: 8 },
  { chars: 256, items: 20, depth: 5 },
  { chars: 64, items: 5, depth: 3 },
] as const;
/** What an entry keeps when no cut fits: what `history list` shows of a run first. */
const HISTORY_LEAST = ["id", "at", "command", "status"] as const;

/**
 * A copy of `value` with each string over `chars` characters cut to them plus `…(<n> bytes)`, each
 * array or object past `items` members cut, and levels below `depth` replaced by a note. Object
 * keys are never cut, so two keys never merge.
 */
function cutValue(value: unknown, cut: (typeof HISTORY_CUTS)[number], depth = 0): unknown {
  if (typeof value === "string") {
    if (value.length <= cut.chars) return value;
    // Never half a surrogate pair.
    const end = /[\uD800-\uDBFF]/.test(value[cut.chars - 1] ?? "") ? cut.chars - 1 : cut.chars;
    return `${value.slice(0, end)}…(${Buffer.byteLength(value)} bytes)`;
  }
  if (value === null || typeof value !== "object") return value;
  if (depth >= cut.depth) return "…(deeper levels cut)";
  if (Array.isArray(value)) return value.slice(0, cut.items).map((item) => cutValue(item, cut, depth + 1));
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .slice(0, cut.items)
      .map(([key, item]) => [key, cutValue(item, cut, depth + 1)]),
  );
}

/** True when `value` nests deeper than `depth` levels (checked no deeper than that). */
function deeperThan(value: unknown, depth: number): boolean {
  if (value === null || typeof value !== "object") return false;
  if (depth === 0) return true;
  return Object.values(value as Record<string, unknown>).some((item) => deeperThan(item, depth - 1));
}

/** An entry reduced to HISTORY_LEAST, each a string of at most 64 characters. */
function leastEntry(entry: unknown): Record<string, unknown> {
  const record = (entry ?? {}) as Record<string, unknown>;
  return Object.fromEntries(HISTORY_LEAST.filter((name) => typeof record[name] === "string").map((name) => [name, cutValue(record[name], HISTORY_CUTS[3])]));
}

/**
 * B-239: a `history show` or `list` document whose printed size (`size`: the bytes `render` writes,
 * with the command's flags and its tripwire warning) is within `budget`: its `field` (`entry` or
 * `entries`) cut by the mildest of HISTORY_CUTS that fits, with `truncated: true` (also when it
 * fits but nests deeper than that cut prints). When none fits,
 * every entry keeps only its id, time, command and status, and `history list` drops its oldest
 * entries until the document fits. A document that fits is returned as it is.
 */
export function fitHistory<T extends HistoryShowOutput | HistoryListOutput>(
  document: T,
  field: "entry" | "entries",
  budget: number,
  size: (document: T) => number,
): T {
  const record = document as unknown as Record<string, unknown>;
  // Deeper than the mildest cut prints, it is cut even when it fits: the tripwire scans no deeper.
  if (!deeperThan(record[field], HISTORY_CUTS[0].depth) && size(document) <= budget) return document;
  for (const cut of HISTORY_CUTS) {
    const fitted = { ...document, [field]: cutValue(record[field], cut), truncated: true };
    if (size(fitted) <= budget) return fitted;
  }
  if (field === "entry") return { ...document, entry: leastEntry(record.entry), truncated: true };
  const entries = (record.entries as unknown[]).map(leastEntry);
  let fitted = { ...document, entries, truncated: true };
  while (entries.length && size(fitted) > budget) {
    entries.pop();
    fitted = { ...document, entries: [...entries], truncated: true };
  }
  return fitted;
}

export interface HistoryPurgeOutput {
  v: 1;
  command: "history purge";
  ok: true;
  instance: string;
  removed: number;
  kept: number;
}

export interface CheckOutput {
  v: 1;
  command: "check";
  /** True when the script would be sent (decision pass or warn). */
  ok: boolean;
  decision: "pass" | "warn" | "block";
  mode: "read" | "write";
  scriptHash: string;
  next?: string;
  analysis: Record<string, unknown>;
  /** `analysis`, when the KB rules judged the script against the instance's knowledge (FIX-011). */
  untrusted?: string[];
  warnings?: string[];
}

export interface MigrateOutput {
  v: 1;
  command: "migrate";
  ok: true;
  configDir: string;
  dataDir: string;
  moved: { item: string; from: string; to: string }[];
  skipped: { item: string; from: string; to: string; reason: string }[];
}

export interface AddOutput {
  v: 1;
  command: "add";
  ok: true;
  instance: string;
  file: string;
  /** The class and role it recorded (B-271). */
  dataClass: DataClass;
  role: EnvironmentRole;
  warnings?: string[];
  next: string;
}

/** `class --lower` (B-271): what a person confirmed, and what was in force before. */
export interface ClassOutput {
  v: 1;
  command: "class";
  ok: true;
  instance: string;
  dataClass: DataClass;
  role: EnvironmentRole;
  previous: { dataClass: DataClass; role: EnvironmentRole };
  warnings?: string[];
}

export interface UseOutput {
  v: 1;
  command: "use";
  ok: true;
  instance: string;
}

/** Which instance, host and build an answer comes from (KNW §5.2). */
export interface KbRef {
  instance: string;
  host: string;
  build_id: string;
  release: string;
  instanceSource: "flag" | "env" | "default";
  stale: Staleness;
}

export interface KbStatusOutput {
  v: 1;
  command: "kb status";
  ok: true;
  kb?: KbRef;
  instance: string;
  status: "ready" | "missing";
  /** The instance's class and role in force (B-271). */
  dataClass: DataClass;
  role: EnvironmentRole;
  dir?: string;
  discoveredAt?: string;
  /** The last discover that found the build unchanged, and so published nothing (B-330); absent when there was none. */
  confirmedAt?: string;
  /** Days since `discoveredAt`: information only, never a reason to call the knowledge stale (OD-16). */
  ageDays?: number;
  /** The full re-read interval in force (AI4SNOW_KB_FULL_EVERY_DAYS, default 30). */
  fullEveryDays?: number;
  /** When it ends: a `discover --incremental` after it reads everything (B-328). Nothing runs by itself. Absent after the year 9999. */
  nextFullReadAt?: string;
  build?: string;
  /** The knowledge build's id; `run --kb` takes it. */
  buildId?: string;
  release?: string;
  /** Present when known: domain separation was active at discover time. */
  domainSeparated?: boolean;
  /** Domain separated (B-611): the domain of the session that discovered the knowledge. */
  sessionDomain?: DomainRef;
  /** The domains the build was read in (B-340): `session` (the default) or `all` (`--all-domains`). */
  domainScope?: "session" | "all";
  counts?: Record<string, number>;
  /** Absent for knowledge built before instance.json existed; a rebuild hint is in `hints`. */
  identity?: IdentityOutput;
  warnings?: string[];
  hints?: string[];
}

/** `kb path` (KNW-09): absolute folders of the instance's knowledge; each contains the instance's folder name. */
export interface KbPathOutput {
  v: 1;
  command: "kb path";
  ok: true;
  kb: KbRef;
  instance: string;
  /** The instance's knowledge folder (current.txt, builds/). */
  root: string;
  /** The current build's folder. */
  current: string;
  /** The current build's page cache (pages/, manifest.json); holds only the pages rendered so far. */
  pages: string;
  warnings?: string[];
}

/** `kb pages build` (KNW-09): the eager render of a set of pages into the current build's cache. */
export interface KbPagesBuildOutput {
  v: 1;
  command: "kb pages build";
  ok: true;
  kb: KbRef;
  instance: string;
  set: "core" | "all";
  tables: number;
  rendered: number;
  cached: number;
  pages: number;
  oversized: number;
  dir: string;
  warnings?: string[];
}

export type Output =
  | RunOutput
  | CheckOutput
  | RunSummaryOutput
  | MigrateOutput
  | HistoryListOutput
  | HistoryShowOutput
  | HistoryPartOutput
  | HistoryPurgeOutput
  | ProbeOutput
  | DiscoverOutput
  | InstancesOutput
  | AddOutput
  | ClassOutput
  | UseOutput
  | KbStatusOutput
  | AgentOutput
  | RecipeOutput
  | KbPathOutput
  | KbPagesBuildOutput
  | DoctorOutput
  | ErrorEnvelope;

/** Contract key order; keys not listed keep their relative order after these. */
export const KEY_ORDER = [
  "v",
  "command",
  "ok",
  "kb",
  "failure",
  "reason",
  "message",
  "next",
  "writesMayHaveCommitted",
  "stopRetrying",
  "needsUserConfirmation",
  "repeat",
  "attempt",
  "cause",
  "hint",
  "excerpt",
  "instance",
  "status",
  "ran",
  "cancel",
  "returned",
  "truncated",
  "out",
  "bytes",
  "resultShape",
  "preview",
  "spillHint",
  "object",
  "parts",
  "result",
  "redactions",
  "error",
  "precondition",
  "analysis",
  "platformError",
  "platformLog",
  "platformMessages",
  "logs",
  "untrusted",
  "warnings",
  "knowledge",
  "hints",
  "durationMs",
] as const;

const VERBOSE_KEYS = ["host", "scope", "historyId", "historyFile"] as const;

/** B-028: a write run's `historyId` is its rollback handle, shown without --verbose; `reversible` marks such a run. */
function hiddenWithoutVerbose(source: Record<string, unknown>, key: string): boolean {
  if (key === "historyId" && source.reversible !== undefined) return false;
  return (VERBOSE_KEYS as readonly string[]).includes(key);
}

function ordered(output: Output, verbose: boolean): Record<string, unknown> {
  const source = output as unknown as Record<string, unknown>;
  const rank = (key: string): number => {
    const index = (KEY_ORDER as readonly string[]).indexOf(key);
    return index === -1 ? KEY_ORDER.length : index;
  };
  const keys = Object.keys(source)
    .filter((key) => source[key] !== undefined)
    .filter((key) => verbose || !hiddenWithoutVerbose(source, key))
    .map((key, position) => ({ key, position }))
    .sort((a, b) => rank(a.key) - rank(b.key) || a.position - b.position);
  // A hidden field is not listed as untrusted either (`scope`, FIX-098).
  const listed = (value: unknown): unknown => (Array.isArray(value) ? value.filter((field) => verbose || !hiddenWithoutVerbose(source, field)) : value);
  return Object.fromEntries(keys.map(({ key }) => [key, key === "untrusted" ? listed(source[key]) : source[key]]));
}

/**
 * Escapes every character from U+007F up as `\uXXXX`. Lossless for JSON (non-ASCII only
 * occurs inside strings), and immune to console code pages such as PowerShell 5.1's.
 */
export function toAscii(json: string): string {
  return json.replace(/[\u007f-\uffff]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/**
 * Serialises one output document: compact by default, indented with `pretty`, pure ASCII with `ascii`. A knowledge-judged
 * `analysis` is listed in `untrusted` and scanned (markAnalysis, FIX-011).
 */
export function render(output: Output, options: { pretty?: boolean; verbose?: boolean; ascii?: boolean } = {}): string {
  // Hidden characters (bidi, zero-width, tags) are always escaped; the parsed string is unchanged.
  const json = escapeHiddenInJson(JSON.stringify(ordered(markAnalysis(output), Boolean(options.verbose)), null, options.pretty ? 2 : undefined));
  return `${options.ascii ? toAscii(json) : json}\n`;
}

// ANSI/VT escape sequences (CSI, OSC, two-character), plus a lone ESC or C1 CSI.
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[@-_]|[\u001b\u009b]/g;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]+/g;

/** Text without ANSI escape sequences. ai-4-snow never colours its output; this also covers instance text. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}

export const STDERR_PREFIX = "ai-4-snow: ";

/** One stderr line: prefixed, no escape or control characters, no line breaks, hidden characters visible (FIX-072); "" when empty. */
export function stderrLine(message: string): string {
  // Visible before the trim, which takes U+FEFF for white space.
  const text = visibleText(stripAnsi(message).replace(CONTROL, " ")).replace(/ {2,}/g, " ").trim();
  if (!text || `${text} ` === STDERR_PREFIX) return "";
  return `${text.startsWith(STDERR_PREFIX) ? "" : STDERR_PREFIX}${text}\n`;
}

export interface AgentStderr {
  write(chunk: string): unknown;
  /** A progress line: shown on a TTY only, overwritten in place by the next one. */
  progress(line: string): void;
  /** Ends a progress line still on screen. */
  end(): void;
}

/**
 * The agent-facing stderr: every write becomes one `ai-4-snow: ` line without escape codes.
 * Progress goes to a TTY only (a captured stderr would get hundreds of fragments).
 */
export function agentStderr(sink: { write(chunk: string): unknown }, isTTY: boolean): AgentStderr {
  let shown = 0;
  // Progress is best effort: a closed stderr never changes the outcome.
  const quietly = (text: string): void => {
    try {
      sink.write(text);
    } catch (error) {
      if (!isBrokenPipe(error)) throw error;
    }
  };
  const end = (): void => {
    if (shown === 0) return;
    shown = 0;
    quietly("\n");
  };
  return {
    write(chunk) {
      const line = stderrLine(chunk);
      if (!line) return true;
      end();
      return sink.write(line);
    },
    progress(line) {
      if (!isTTY) return;
      const text = stderrLine(line).trimEnd();
      if (!text) return;
      // \r returns to the line start; spaces clear a longer previous line (no ANSI erase).
      quietly(`\r${text.padEnd(shown)}`);
      shown = text.length;
    },
    end,
  };
}
