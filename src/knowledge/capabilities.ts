// The global ES capability of an instance (reviews/07 §3.3, SAN-18, R-22): what
// `probe --capabilities` proved about the global scope, kept in
// <knowledge>/<instance>/capabilities.json next to live.json. Like live.json it is a fact about
// the instance, not about a knowledge build, so it is never written into an immutable build and
// does not need a discover. A change of the instance invalidates it: when a later run or discover
// on its host reports another glide.buildtag, instance_name or instance_id, the target is es5 again.
// That command removes the record itself (FIX-005), since live.json is written only with knowledge; the
// record also does not count while live.json holds such a marker of its host (one per instance,
// FIX-020).

import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { ES_LEVELS, ES_PROBE_RESULT, type GlobalCapability } from "../analyzer.js";
import type { EsLevel } from "../analyzer/types.js";
import type { LiveIdentity } from "../protocol.js";
import { differs, instanceKey, liveFor, readLive, writeAtomic, type LiveRecord } from "./identity.js";
import { readRegular } from "./regular.js";

export const CAPABILITIES_FILE = "capabilities.json";
export const CAPABILITIES_FORMAT = 1;

export interface CapabilityRecord {
  format: number;
  /** ISO time of the probe. */
  at: string;
  /** The profile's host at the probe. */
  host: string;
  /** glide.buildtag the probe ran on (from its meta marker). */
  build: string;
  globalEs: EsLevel;
  /** instance_name and instance_id of the probe's meta marker (FIX-020); absent when it reported none, or before FIX-020. */
  instanceName?: string;
  instanceId?: string;
}

/** What a probe run proved: `unknown` is inconclusive and is not recorded. */
export interface ProbeJudgement {
  globalEs: EsLevel | "unknown";
  detail: string;
}

const isRecordValue = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Judges the answer to ES_PROBE_SCRIPT: compiled and returned "1" → es2021; a compile error → es5. */
export function judgeProbe(exec: {
  ok: boolean;
  failure?: string;
  result?: unknown;
  error?: { kind?: string; message: string };
  build?: string;
}): ProbeJudgement {
  if (exec.error?.kind === "compile")
    return { globalEs: "es5", detail: "the global scope refused ES2015+ syntax (compilation error); nothing of the test ran" };
  if (exec.ok && exec.result === ES_PROBE_RESULT) {
    if (!exec.build) return { globalEs: "unknown", detail: "ES2015+ syntax compiled, but the run reported no build tag to bind the result to; not recorded" };
    return { globalEs: "es2021", detail: `the global scope compiled and ran ES2015+ syntax on build ${exec.build}` };
  }
  const why = exec.error?.message ? `: ${exec.error.message.slice(0, 200)}` : "";
  return { globalEs: "unknown", detail: `the test neither compiled cleanly nor was refused at compile time${why}; not recorded` };
}

export function readCapabilities(root: string): CapabilityRecord | undefined {
  let value: unknown;
  try {
    value = JSON.parse(readRegular(path.join(root, CAPABILITIES_FILE)));
  } catch {
    return undefined;
  }
  if (!isRecordValue(value) || value.format !== CAPABILITIES_FORMAT) return undefined;
  if (typeof value.at !== "string" || Number.isNaN(Date.parse(value.at)) || typeof value.host !== "string" || typeof value.build !== "string") return undefined;
  if (!(ES_LEVELS as readonly unknown[]).includes(value.globalEs)) return undefined;
  for (const key of ["instanceName", "instanceId"]) if (value[key] !== undefined && typeof value[key] !== "string") return undefined;
  return value as unknown as CapabilityRecord;
}

/** Writes the probe's capability record, with the identity its meta marker reported in `live` (FIX-020). */
export function recordCapabilities(
  root: string,
  { live, ...record }: Omit<CapabilityRecord, "format" | "instanceName" | "instanceId"> & { live?: LiveIdentity | undefined },
): void {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const identity = { ...(live?.instanceName ? { instanceName: live.instanceName } : {}), ...(live?.instanceId ? { instanceId: live.instanceId } : {}) };
  writeAtomic(path.join(root, CAPABILITIES_FILE), `${JSON.stringify({ format: CAPABILITIES_FORMAT, ...record, ...identity }, null, 2)}\n`);
}

const sameKey = (a: string, b: string): boolean => {
  try {
    return instanceKey(a) === instanceKey(b);
  } catch {
    return false;
  }
};

/** Whether `seen`, a live marker of the record's own instance, is from after the probe and reports another build tag, instance_name or instance_id. */
function contradicts(seen: LiveRecord, record: CapabilityRecord): boolean {
  if (!(Date.parse(seen.at) >= Date.parse(record.at))) return false;
  if (seen.build && seen.build.trim() !== record.build.trim()) return true;
  return differs(seen.instanceName, record.instanceName) || differs(seen.instanceId, record.instanceId);
}

/**
 * The capability record while it still holds for the instance `host` points to: same host, and
 * no live marker of that host since the probe that reported another build tag, instance_name or
 * instance_id. The host's own record counts wherever live.json keeps it, also when another host
 * ran last (FIX-020). Undefined otherwise.
 */
export function validCapability(record: CapabilityRecord | undefined, host: string, live: LiveRecord | undefined): GlobalCapability | undefined {
  if (!record || !sameKey(record.host, host)) return undefined;
  const own = liveFor(live, host);
  if (own && contradicts(own, record)) return undefined;
  return { globalEs: record.globalEs, build: record.build };
}

/** The instance's valid global capability, read from its knowledge root. */
export function globalCapability(root: string, host: string): GlobalCapability | undefined {
  return validCapability(readCapabilities(root), host, readLive(root));
}

/**
 * After a wrapped run, and once a discover has read the instance (FIX-005): removes the capability
 * record that `observed` contradicts, whether or not the profile has knowledge. A record without a
 * build tag (only es5) ends at the first tag seen. A marker without identity (--raw, a run that never
 * reached the instance) and a run on another host say nothing about the record and leave it. Without
 * a lock: a probe that records while that run is on its way can lose its record, which only lowers
 * the target to es5 until the next probe.
 */
export function voidCapability(root: string, observed: LiveRecord | undefined): void {
  const record = observed && readCapabilities(root);
  if (!record || !sameKey(record.host, observed.host) || !contradicts(observed, record)) return;
  rmSync(path.join(root, CAPABILITIES_FILE), { force: true, maxRetries: 10, retryDelay: 100 });
}
