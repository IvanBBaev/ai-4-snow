// Instance identity (reviews/08 §2.2, ARCH-16). The instance key is derived from the host;
// instance.json binds it to the host, the profiles that built it and a fingerprint of the
// instance, and is written into every knowledge build. The knowledge folder itself stays
// named by profile until OD-08 decides the knowledge key (B-303).
//
// Live identity and staleness (B-312, KNW-17): every run's meta marker reports the build tag,
// instance_name and instance_id (cheap property reads, R-11). The CLI keeps the last one in
// <knowledge>/<instance>/live.json and compares it with the build: staleness is a property of
// the instance, never written into the immutable build. STALE.md sits next to current.txt
// while the knowledge is stale, so readers that bypass the CLI see it too.

import { createHash } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ConfigError } from "../errors.js";
import { retryFs } from "../lock.js";
import type { LiveIdentity } from "../protocol.js";
import type { InstanceInfo } from "./extract.js";
import { avoidDeviceName } from "./paths.js";
import type { KnowledgeMeta } from "./store.js";

export const IDENTITY_FILE = "instance.json";
export const IDENTITY_FORMAT = 1;
export const KEY_MAX = 40;

const SERVICENOW_LABEL = /^([a-z0-9-]+)\.service-now\.com$/;

/** ARCH-16 fingerprint. Optional fields need a platform property that is not verified yet. */
export interface Fingerprint {
  /** glide property instance_name */
  instanceName: string;
  /** The instance's sys_id; property unverified, so absent until it is read. */
  instanceId?: string;
  /** glide.buildtag */
  build: string;
  /** Last clone marker (target-side clone history); unverified, so absent until it is read. */
  lastClone?: string;
  /** sys_dictionary rows in the build. */
  dictionaryCount: number;
  /** Latest sys_dictionary update; not extracted yet. */
  dictionaryUpdated?: string;
}

export interface InstanceIdentity {
  format: number;
  key: string;
  host: string;
  /** Profile names that built knowledge of this instance, in code-point order. */
  profiles: string[];
  created: string;
  updated: string;
  fingerprint: Fingerprint;
}

/**
 * The instance key: `<label>.service-now.com` gives `<label>`, any other host the full host
 * with every character outside `[a-z0-9-]` (runs of them) replaced by `-`. Lowercased,
 * trimmed of `-`, at most 40 characters (a longer one keeps its head plus `--<hash6>` of the
 * host), and a Windows device name gets a leading `_`.
 */
export function instanceKey(host: string): string {
  let name = host.trim().toLowerCase();
  if (name.includes("://")) {
    try {
      name = new URL(name).hostname;
    } catch {
      /* treated as a plain host below */
    }
  }
  name = name.replace(/:\d*$/, "").replace(/\.+$/, "");
  const label = SERVICENOW_LABEL.exec(name)?.[1];
  let key = (label ?? name).replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!key) throw new ConfigError(`cannot derive an instance key from host "${host}"`);
  if (key.length > KEY_MAX) {
    const hash = createHash("sha256").update(name).digest("hex").slice(0, 6);
    key = `${key.slice(0, KEY_MAX - hash.length - 2).replace(/-+$/, "")}--${hash}`;
  }
  return avoidDeviceName(key);
}

export interface IdentityInput {
  profile: string;
  host: string;
  info: InstanceInfo;
  counts: Record<string, number>;
  /** ISO time of this discover. */
  now: string;
  /** The identity of the previous build, if any. */
  previous?: InstanceIdentity | undefined;
}

/** The identity of a new build. Profiles and `created` carry over from the previous build of the same instance key. */
export function buildIdentity({ profile, host, info, counts, now, previous }: IdentityInput): InstanceIdentity {
  const key = instanceKey(host);
  const prior = previous?.key === key ? previous : undefined;
  const profiles = [...new Set([...(prior?.profiles ?? []), profile])].sort();
  return {
    format: IDENTITY_FORMAT,
    key,
    host: host.toLowerCase(),
    profiles,
    created: prior?.created ?? now,
    updated: now,
    fingerprint: {
      instanceName: info.instanceName,
      ...(info.instanceId ? { instanceId: info.instanceId } : {}),
      build: info.build,
      // The instance's own count (B-305) when it answered; else the extracted field rows.
      dictionaryCount: typeof info.dictCount === "number" && info.dictCount >= 0 ? info.dictCount : (counts.fields ?? 0),
      ...(info.dictUpdated ? { dictionaryUpdated: info.dictUpdated } : {}),
    },
  };
}

const BUILD_TAG = /^glide-([a-z]+)-\d{2}-\d{2}-\d{4}(?:__(patch\d+[a-z]?)(?:-(hotfix\d+[a-z]?))?(?:[-_].*)?)?(?:\.zip)?$/i;

/**
 * The release (reviews/08 §6.1) from glide.buildtag, or glide.war when the tag does not
 * parse: `glide-xanadu-07-02-2024__patch1-hotfix1-09-25-2024` → `xanadu-patch1-hotfix1`,
 * `glide-zurich-07-01-2025` → `zurich`; "" when neither has the platform's shape.
 */
export function releaseOf(build: string, war = ""): string {
  for (const tag of [build, war]) {
    const match = BUILD_TAG.exec(tag.trim());
    if (match) return [match[1], match[2], match[3]].filter(Boolean).join("-").toLowerCase();
  }
  return "";
}

const isString = (value: unknown): value is string => typeof value === "string";
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** A stored instance.json, or undefined when it is not one this version understands. */
export function parseIdentity(text: string): InstanceIdentity | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value) || value.format !== IDENTITY_FORMAT) return undefined;
  const { key, host, profiles, created, updated, fingerprint: fp } = value;
  if (!isString(key) || !key || !isString(host) || !host || !isString(created) || !isString(updated)) return undefined;
  if (!Array.isArray(profiles) || !profiles.every(isString)) return undefined;
  if (!isRecord(fp) || !isString(fp.instanceName) || !isString(fp.build) || typeof fp.dictionaryCount !== "number") return undefined;
  for (const optional of ["instanceId", "lastClone", "dictionaryUpdated"]) if (fp[optional] !== undefined && !isString(fp[optional])) return undefined;
  return value as unknown as InstanceIdentity;
}

/** Shown when a build carries no usable instance.json (knowledge of an older version). */
export function identityHint(profile: string): string {
  return `The knowledge of ${profile} predates instance identity (no instance.json); rebuild it to record it: ai-4-snow discover -i ${profile}`;
}

export const LIVE_FILE = "live.json";
export const STALE_FILE = "STALE.md";
export const LIVE_FORMAT = 1;
/**
 * After this many days since the last full discover, `discover --incremental` reads everything
 * again (AI4SNOW_KB_MAX_AGE_DAYS overrides it). Age never makes knowledge stale (OD-16).
 */
export const DEFAULT_KB_MAX_AGE_DAYS = 30;
const DAY_MS = 86_400_000;

/** live.json: the last identity a run's meta marker reported. */
export interface LiveRecord {
  format: number;
  /** ISO time of the run that reported it. */
  at: string;
  /** The profile's host at that run. */
  host: string;
  build?: string;
  instanceName?: string;
  instanceId?: string;
}

/**
 * Why the knowledge no longer matches the instance, most severe first (reviews/08 §6.2):
 * `identity` (instance_name or instance_id changed: clone, zBoot or reset; the backlog's
 * `clone-or-reset`), `build` (glide.buildtag changed; `build-changed`), `schema` (dictionary
 * fingerprint moved; not detected per run, R-11). Age alone is never a reason: knowledge stays
 * valid until it contradicts the instance (OD-16); its age is reported as information.
 */
export type StaleReason = "identity" | "build" | "schema";
export const STALE_REASONS: readonly StaleReason[] = ["identity", "build", "schema"];

export interface Stale {
  reason: StaleReason;
  /** What differs; may quote values the instance reported. */
  detail: string;
}

/** `false` while the knowledge does not contradict the last live marker. */
export type Staleness = false | Stale;

/** The live record of a run's meta marker; undefined when the marker carried no identity (e.g. --raw). */
export function liveRecord(host: string, at: number, build: string | undefined, live: LiveIdentity | undefined): LiveRecord | undefined {
  if (!build && !live?.instanceName && !live?.instanceId) return undefined;
  return {
    format: LIVE_FORMAT,
    at: new Date(at).toISOString(),
    host: host.toLowerCase(),
    ...(build ? { build } : {}),
    ...(live?.instanceName ? { instanceName: live.instanceName } : {}),
    ...(live?.instanceId ? { instanceId: live.instanceId } : {}),
  };
}

/** The full re-read interval of `discover --incremental` in days: AI4SNOW_KB_MAX_AGE_DAYS when positive, else 30. */
export function kbMaxAgeDays(env: Record<string, string | undefined>): number {
  const days = Number(env.AI4SNOW_KB_MAX_AGE_DAYS);
  return env.AI4SNOW_KB_MAX_AGE_DAYS?.trim() && Number.isFinite(days) && days > 0 ? days : DEFAULT_KB_MAX_AGE_DAYS;
}

const sameInstanceHost = (a: string, b: string): boolean => {
  try {
    return instanceKey(a) === instanceKey(b);
  } catch {
    return false;
  }
};

const differs = (live: string | undefined, known: string | undefined): boolean =>
  Boolean(live && known && live.trim().toLowerCase() !== known.trim().toLowerCase());

export interface StalenessInput {
  meta: Pick<KnowledgeMeta, "buildId" | "host" | "discoveredAt" | "platformBuild"> & { identity?: Partial<KnowledgeMeta["identity"]> };
  identity?: InstanceIdentity | undefined;
  live?: LiveRecord | undefined;
  now: number;
}

/**
 * Compares a knowledge build with the last live marker. A marker from before the
 * build, or from another host (a re-pointed profile is refused by the host binding), says
 * nothing about it and is ignored.
 */
export function assessStaleness({ meta, identity, live }: StalenessInput): Staleness {
  const taken = Date.parse(meta.discoveredAt);
  const usable = live && sameInstanceHost(live.host, meta.host) && Date.parse(live.at) >= (Number.isNaN(taken) ? Infinity : taken) ? live : undefined;
  const name = identity?.fingerprint.instanceName || meta.identity?.instanceName || "";
  const id = identity?.fingerprint.instanceId || meta.identity?.instanceId || "";
  const build = meta.buildId || "the build";
  if (usable && (differs(usable.instanceName, name) || differs(usable.instanceId, id))) {
    const seen = [usable.instanceName ? `instance_name "${usable.instanceName}"` : "", usable.instanceId ? `instance_id ${usable.instanceId}` : ""]
      .filter(Boolean)
      .join(", ");
    const known = [name ? `instance_name "${name}"` : "", id ? `instance_id ${id}` : ""].filter(Boolean).join(", ");
    return {
      reason: "identity",
      detail: `the instance reported ${seen} at ${usable.at}; knowledge ${build} was taken from ${known}: a clone or reset is suspected`,
    };
  }
  if (usable && differs(usable.build, meta.platformBuild)) {
    return { reason: "build", detail: `the instance runs ${usable.build} since ${usable.at}; knowledge ${build} was taken on ${meta.platformBuild}` };
  }
  return false;
}

/** Whole days since the knowledge was taken: information only, never staleness (OD-16). */
export function knowledgeAgeDays(discoveredAt: string, now: number): number | undefined {
  const taken = Date.parse(discoveredAt);
  return Number.isNaN(taken) ? undefined : Math.max(0, Math.floor((now - taken) / DAY_MS));
}

/** What the agent does about stale knowledge; names only the local profile, never instance data. */
export function staleAdvice(reason: StaleReason, profile: string): string {
  const rebuild = `ai-4-snow discover -i ${profile}`;
  switch (reason) {
    case "identity":
      return `the instance behind "${profile}" is no longer the one its knowledge describes (clone or reset suspected): stop, tell the user to re-check the profile's credentials and data class (it may now hold another instance's data), and ask whether to rebuild the knowledge: ${rebuild}`;
    case "build":
      return `the instance build changed since the knowledge was built: verify critical fields live, or ask the user whether to rebuild it: ${rebuild}`;
    case "schema":
      return `the instance's dictionary changed since the knowledge was built: ask the user whether to rebuild it: ${rebuild}`;
  }
}

const isRecordValue = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** live.json of an instance's knowledge root, or undefined when absent or not one this version reads. */
export function readLive(root: string): LiveRecord | undefined {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path.join(root, LIVE_FILE), "utf8"));
  } catch {
    return undefined;
  }
  if (
    !isRecordValue(value) ||
    value.format !== LIVE_FORMAT ||
    typeof value.at !== "string" ||
    Number.isNaN(Date.parse(value.at)) ||
    typeof value.host !== "string"
  )
    return undefined;
  for (const key of ["build", "instanceName", "instanceId"]) if (value[key] !== undefined && typeof value[key] !== "string") return undefined;
  return value as unknown as LiveRecord;
}

/** Instance-reported text flattened to printable ASCII on one line, capped. */
const plain = (text: string, max = 120): string => text.replace(/[^\x20-\x7e]/g, "_").slice(0, max);

/** STALE.md: the instance tag, what differs and what to do; values from the instance are flattened to ASCII. */
export function staleMarkdown(profile: string, key: string, host: string, buildId: string, stale: Stale): string {
  return `# Stale knowledge: ${plain(profile)}

[ai4snow] instance=${plain(key)} host=${plain(host)} build=${plain(buildId)} stale=${stale.reason}

${plain(stale.detail, 600)}.

What to do: ${staleAdvice(stale.reason, profile)}.

The build under builds/${plain(buildId)}/ is unchanged; this file goes away when a rebuild (or a run that finds the
knowledge current again) clears the staleness. live.json next to it holds the last live identity a run reported.
`;
}

export function writeAtomic(file: string, text: string): void {
  const temp = `${file}.tmp-${process.pid}`;
  writeFileSync(temp, text, { mode: 0o600 });
  try {
    retryFs(() => renameSync(temp, file));
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/**
 * The local writes after a run: live.json when the marker carried an identity, and STALE.md
 * written (only when its text changes) or removed. Never touches a build.
 */
export function recordLive(root: string, live: LiveRecord | undefined, staleText: string | undefined): void {
  if (live) writeAtomic(path.join(root, LIVE_FILE), `${JSON.stringify(live, null, 2)}\n`);
  const file = path.join(root, STALE_FILE);
  if (staleText === undefined) {
    rmSync(file, { force: true, maxRetries: 10, retryDelay: 100 });
    return;
  }
  let previous: string | undefined;
  try {
    previous = readFileSync(file, "utf8");
  } catch {
    /* none yet */
  }
  if (previous !== staleText) writeAtomic(file, staleText);
}
