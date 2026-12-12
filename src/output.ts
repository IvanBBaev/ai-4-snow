// Output contract v1: one typed JSON document per invocation. Every document
// starts with `v` and `command`; keys follow KEY_ORDER; output is compact unless
// --pretty. Schemas live in schemas/<command>.v1.json. Additive changes keep v;
// removing, renaming or retyping a field, or changing an exit code's meaning,
// bumps it (README "Output contract").

import type { InstanceSummary } from "./config.js";
import type { ErrorEnvelope } from "./errors.js";
import type { HistoryRecord } from "./history.js";
import type { InstanceIdentity } from "./knowledge/identity.js";
import type { NetworkCause } from "./net-errors.js";
import type { ScriptError } from "./protocol.js";
import type { FailureDetail, Ran } from "./runner.js";

export const OUTPUT_VERSION = 1;

/** Knowledge state reported by run and probe: present only when the knowledge is missing. */
export type KnowledgeReport = { status: "missing"; hint: string };

/** Instance identity as reported by discover and kb status. */
export type IdentityOutput = Omit<InstanceIdentity, "format">;

/** Fields shown only with --verbose. */
export interface VerboseFields {
  host?: string;
  scope?: string;
  historyId?: string;
  historyFile?: string;
}

export interface RunOutput extends VerboseFields, FailureDetail {
  v: 1;
  command: "run";
  ok: boolean;
  failure?: string;
  message?: string;
  /** The network error code behind the failure, with a hint (transport, timeout, unknown). */
  cause?: NetworkCause;
  instance: string;
  /** "no": proven not to have run; "yes": it ran; "unknown": sent, no result came back. */
  ran: Ran;
  /** After a POST timeout: whether the cancel request reached the instance (never "confirmed"). */
  cancel?: "requested" | "failed";
  /** True when the script returned a value (`result` is then present, possibly null). */
  returned: boolean;
  result?: unknown;
  error?: ScriptError;
  platformError?: string;
  logs: string[];
  warnings?: string[];
  knowledge?: KnowledgeReport;
  durationMs: number;
}

/** A run whose JSON was too large for stdout (or went to --out): the full document is in `out`. */
export interface RunSummaryOutput extends VerboseFields {
  v: 1;
  command: "run";
  ok: boolean;
  failure?: string;
  message?: string;
  instance: string;
  ran: Ran;
  returned: boolean;
  truncated: true;
  /** File holding the full run document (mode 0600). */
  out: string;
  /** Size of the full compact document in bytes. */
  bytes: number;
  resultShape?: unknown;
  preview?: unknown;
  hint: string;
  warnings?: string[];
  durationMs: number;
}

export const SPILL_HINT = "Narrow the query, aggregate, or read the file in parts.";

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
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).slice(0, MAX_SHAPE_KEYS).map(([key, item]) => [key, preview(item, depth - 1)]));
}

export interface ProbeOutput extends VerboseFields, FailureDetail {
  v: 1;
  command: "probe";
  ok: boolean;
  failure?: string;
  message?: string;
  /** The network error code behind the failure, with a hint (transport, timeout, unknown). */
  cause?: NetworkCause;
  instance: string;
  /** Always "no": probe never posts a script. */
  ran: "no";
  formFields?: string[];
  knowledge?: KnowledgeReport;
  durationMs: number;
}

export interface DiscoverOutput extends VerboseFields, FailureDetail {
  v: 1;
  command: "discover";
  ok: boolean;
  failure?: string;
  message?: string;
  /** The network error code behind the failure, with a hint (transport, timeout, unknown). */
  cause?: NetworkCause;
  instance: string;
  /** busy: when the discover holding the instance lock started. */
  startedAt?: string;
  dir?: string;
  discoveredAt?: string;
  build?: string;
  counts?: Record<string, number>;
  /** The build's instance.json without its format field. */
  identity?: IdentityOutput;
  warnings?: string[];
  durationMs?: number;
}

export interface InstancesOutput {
  v: 1;
  command: "instances";
  ok: true;
  instances: InstanceSummary[];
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
}

export interface HistoryShowOutput {
  v: 1;
  command: "history show";
  ok: true;
  instance: string;
  entry: HistoryRecord;
}

export interface HistoryPurgeOutput {
  v: 1;
  command: "history purge";
  ok: true;
  instance: string;
  removed: number;
  kept: number;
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
  next: string;
}

export interface UseOutput {
  v: 1;
  command: "use";
  ok: true;
  instance: string;
}

export interface KbStatusOutput {
  v: 1;
  command: "kb status";
  ok: true;
  instance: string;
  status: "ready" | "missing";
  dir?: string;
  discoveredAt?: string;
  build?: string;
  counts?: Record<string, number>;
  /** Absent for knowledge built before instance.json existed; a rebuild hint is in `hints`. */
  identity?: IdentityOutput;
  warnings?: string[];
  hints?: string[];
}

export type Output = RunOutput | RunSummaryOutput | MigrateOutput | HistoryListOutput | HistoryShowOutput | HistoryPurgeOutput | ProbeOutput | DiscoverOutput | InstancesOutput | AddOutput | UseOutput | KbStatusOutput | ErrorEnvelope;

/** Contract key order; keys not listed keep their relative order after these. */
export const KEY_ORDER = [
  "v", "command", "ok", "failure", "reason", "message", "cause", "hint", "excerpt", "instance", "status", "ran", "cancel", "returned", "truncated", "out", "bytes", "resultShape", "preview", "result", "error",
  "platformError", "logs", "warnings", "knowledge", "hints", "durationMs",
] as const;

const VERBOSE_KEYS = ["host", "scope", "historyId", "historyFile"] as const;

function ordered(output: Output, verbose: boolean): Record<string, unknown> {
  const source = output as unknown as Record<string, unknown>;
  const rank = (key: string): number => {
    const index = (KEY_ORDER as readonly string[]).indexOf(key);
    return index === -1 ? KEY_ORDER.length : index;
  };
  const keys = Object.keys(source)
    .filter((key) => source[key] !== undefined)
    .filter((key) => verbose || !(VERBOSE_KEYS as readonly string[]).includes(key))
    .map((key, position) => ({ key, position }))
    .sort((a, b) => rank(a.key) - rank(b.key) || a.position - b.position);
  return Object.fromEntries(keys.map(({ key }) => [key, source[key]]));
}

/** Serialises one output document: compact by default, indented with `pretty`. */
export function render(output: Output, options: { pretty?: boolean; verbose?: boolean } = {}): string {
  return `${JSON.stringify(ordered(output, Boolean(options.verbose)), null, options.pretty ? 2 : undefined)}\n`;
}
