// Instance identity (reviews/08 §2.2, ARCH-16). The instance key is derived from the host;
// instance.json binds it to the host, the profiles that built it and a fingerprint of the
// instance, and is written into every knowledge build. The knowledge folder itself stays
// named by profile until OD-08 decides the knowledge key (B-303).

import { createHash } from "node:crypto";
import { ConfigError } from "../errors.js";
import type { InstanceInfo } from "./extract.js";

export const IDENTITY_FILE = "instance.json";
export const IDENTITY_FORMAT = 1;
export const KEY_MAX = 40;

const SERVICENOW_LABEL = /^([a-z0-9-]+)\.service-now\.com$/;
/** Windows device names (KNW N4); a key that is one gets a leading `_`. */
const DEVICE_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/;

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
  return DEVICE_NAME.test(key) ? `_${key}` : key;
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
