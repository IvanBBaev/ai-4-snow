// The global ES capability of an instance (reviews/07 §3.3, SAN-18, R-22): what
// `probe --capabilities` proved about the global scope, kept in
// <knowledge>/<instance>/capabilities.json next to live.json. Like live.json it is a fact about
// the instance, not about a knowledge build, so it is never written into an immutable build and
// does not need a discover. A build-tag change invalidates it: when a later run's meta marker
// (live.json) reports another glide.buildtag, the record no longer counts and the target is es5.

import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { ES_LEVELS, ES_PROBE_RESULT, type GlobalCapability } from "../analyzer/target.js";
import type { EsLevel } from "../analyzer/types.js";
import { instanceKey, readLive, writeAtomic, type LiveRecord } from "./identity.js";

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
    value = JSON.parse(readFileSync(path.join(root, CAPABILITIES_FILE), "utf8"));
  } catch {
    return undefined;
  }
  if (!isRecordValue(value) || value.format !== CAPABILITIES_FORMAT) return undefined;
  if (typeof value.at !== "string" || Number.isNaN(Date.parse(value.at)) || typeof value.host !== "string" || typeof value.build !== "string") return undefined;
  if (!(ES_LEVELS as readonly unknown[]).includes(value.globalEs)) return undefined;
  return value as unknown as CapabilityRecord;
}

export function recordCapabilities(root: string, record: Omit<CapabilityRecord, "format">): void {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  writeAtomic(path.join(root, CAPABILITIES_FILE), `${JSON.stringify({ format: CAPABILITIES_FORMAT, ...record }, null, 2)}\n`);
}

const sameKey = (a: string, b: string): boolean => {
  try {
    return instanceKey(a) === instanceKey(b);
  } catch {
    return false;
  }
};

/**
 * The capability record while it still holds for the instance `host` points to: same host, and
 * no live marker since the probe that reported another build tag. Undefined otherwise.
 */
export function validCapability(record: CapabilityRecord | undefined, host: string, live: LiveRecord | undefined): GlobalCapability | undefined {
  if (!record || !sameKey(record.host, host)) return undefined;
  const newer = live && sameKey(live.host, host) && Date.parse(live.at) >= Date.parse(record.at) ? live : undefined;
  if (newer?.build && newer.build.trim() !== record.build.trim()) return undefined;
  return { globalEs: record.globalEs, build: record.build };
}

/** The instance's valid global capability, read from its knowledge root. */
export function globalCapability(root: string, host: string): GlobalCapability | undefined {
  return validCapability(readCapabilities(root), host, readLive(root));
}
