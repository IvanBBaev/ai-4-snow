// Output contract v1: one typed JSON document per invocation. Every document
// starts with `v` and `command`; keys follow KEY_ORDER; output is compact unless
// --pretty. Schemas live in schemas/<command>.v1.json. Additive changes keep v;
// removing, renaming or retyping a field, or changing an exit code's meaning,
// bumps it (README "Output contract").

import type { InstanceSummary } from "./config.js";
import type { ErrorEnvelope } from "./errors.js";
import type { NetworkCause } from "./net-errors.js";
import type { ScriptError } from "./protocol.js";
import type { Ran } from "./runner.js";

export const OUTPUT_VERSION = 1;

/** Knowledge state reported by run and probe: present only when the knowledge is missing. */
export type KnowledgeReport = { status: "missing"; hint: string };

/** Fields shown only with --verbose. */
export interface VerboseFields {
  host?: string;
  scope?: string;
  historyId?: string;
  historyFile?: string;
}

export interface RunOutput extends VerboseFields {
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

export interface ProbeOutput extends VerboseFields {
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

export interface DiscoverOutput extends VerboseFields {
  v: 1;
  command: "discover";
  ok: boolean;
  failure?: string;
  message?: string;
  /** The network error code behind the failure, with a hint (transport, timeout, unknown). */
  cause?: NetworkCause;
  instance: string;
  dir?: string;
  discoveredAt?: string;
  build?: string;
  counts?: Record<string, number>;
  warnings?: string[];
  durationMs?: number;
}

export interface InstancesOutput {
  v: 1;
  command: "instances";
  ok: true;
  dir: string;
  instances: InstanceSummary[];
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
  warnings?: string[];
  hints?: string[];
}

export type Output = RunOutput | ProbeOutput | DiscoverOutput | InstancesOutput | AddOutput | UseOutput | KbStatusOutput | ErrorEnvelope;

/** Contract key order; keys not listed keep their relative order after these. */
export const KEY_ORDER = [
  "v", "command", "ok", "failure", "reason", "message", "cause", "hint", "instance", "status", "ran", "cancel", "returned", "result", "error",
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
