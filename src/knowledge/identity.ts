// Instance identity (reviews/08 §2.2, ARCH-16). The instance key is derived from the host;
// instance.json binds it to the host, the profiles that built it and a fingerprint of the
// instance, and is written into every knowledge build. The knowledge folder itself stays
// named by profile until OD-08 decides the knowledge key (B-303).
//
// Live identity and staleness (B-312, KNW-17): every run's meta marker reports the build tag,
// instance_name and instance_id (cheap property reads, R-11). The CLI keeps the last one of each
// instance in <knowledge>/<instance>/live.json (FIX-020) and compares a build with its own
// instance's: staleness is a property of the instance, never written into the immutable build.
// STALE.md sits next to current.txt while the knowledge is stale, so readers that bypass the CLI
// see it too; a run against another host leaves it.

import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { instanceKey } from "../identity.js";
import { acquireLock, LockBusyError, retryFs, type LockOptions } from "../lock.js";
import { policySeenOf, type PolicyKey, type PolicySeen } from "../prelude/policy.js";
import type { LiveIdentity } from "../protocol.js";
import type { InstanceInfo } from "./extract.js";
import type { KnowledgeMeta } from "./store.js";

export const IDENTITY_FILE = "instance.json";
export const IDENTITY_FORMAT = 1;
export { instanceKey, KEY_MAX } from "../identity.js";

/** ARCH-16 fingerprint. Its optional fields stay absent until a script reads them. */
export interface Fingerprint {
  /** glide property instance_name */
  instanceName: string;
  /** The instance's sys_id; property provisional (verify: PF-a-10), so absent until it is read. */
  instanceId?: string;
  /** glide.buildtag */
  build: string;
  /** Last clone marker (target-side clone history); no script reads it yet, so it is absent. */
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
/** live.json keeps the last record of at most this many instances, newest first (FIX-020). */
const LIVE_INSTANCES_MAX = 8;
/**
 * After this many days since the last full discover, `discover --incremental` reads everything
 * again (AI4SNOW_KB_FULL_EVERY_DAYS overrides it). Age never makes knowledge stale (OD-16).
 */
export const DEFAULT_KB_FULL_EVERY_DAYS = 30;
const DAY_MS = 86_400_000;

/** The last read of the instance policy in live.json (B-966). */
export type PolicyRecord = PolicySeen & {
  /** ISO time of the run that read it. */
  at: string;
  /** Whether the policy lists the key of the last story POST that asked, while its text stays the same. */
  key?: PolicyKey;
};

/**
 * live.json: the last identity a run's meta marker reported, at the top, and in `others` the last
 * one of each other instance (by instance key, newest first; FIX-020), so a run against another
 * host never replaces the record a build of the first instance is judged by. A file written
 * before FIX-020 holds one record, which counts for its own host only; a reader that knows one
 * record still reads the last one.
 */
export interface LiveRecord {
  format: number;
  /** ISO time of the run that reported it. */
  at: string;
  /** The profile's host at that run. */
  host: string;
  build?: string;
  instanceName?: string;
  instanceId?: string;
  /**
   * What the last wrapped run read of glide.installation.production (FIX-139): `true` or `false`; absent
   * when that run could not tell, which `--raw` takes as "not known to be false".
   */
  production?: "true" | "false";
  /** ISO time that flag was read (FIX-195); `at` when absent. The newest read wins when two writers meet. */
  productionAt?: string;
  /**
   * ISO time that read's answer arrived (FIX-211); `productionAt` or `at` when absent. A `false` replaces this read only if
   * its request left after it. A record without a flag has it from an unknown read (FIX-221).
   */
  productionAnsweredAt?: string;
  /** What the last wrapped run that reported it read of the instance policy (B-966), and when; never its text. */
  policy?: PolicyRecord;
  /** The other instances' last records, newest first (FIX-020); only at the top of live.json. */
  others?: LiveRecord[];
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
export function liveRecord(
  host: string,
  at: number,
  build: string | undefined,
  live: LiveIdentity | undefined,
  production?: "true" | "false",
  productionAt?: number,
  policy?: PolicySeen & { key?: PolicyKey },
): LiveRecord | undefined {
  if (!build && !live?.instanceName && !live?.instanceId && !production && !policy) return undefined;
  return {
    format: LIVE_FORMAT,
    at: new Date(at).toISOString(),
    host: host.toLowerCase(),
    ...(build ? { build } : {}),
    ...(live?.instanceName ? { instanceName: live.instanceName } : {}),
    ...(live?.instanceId ? { instanceId: live.instanceId } : {}),
    ...(production
      ? {
          production,
          ...(productionAt === undefined ? {} : { productionAt: new Date(productionAt).toISOString() }),
          productionAnsweredAt: new Date(at).toISOString(),
        }
      : {}),
    ...(policy ? { policy: { ...policy, at: new Date(at).toISOString() } } : {}),
  };
}

/** live.json's policy record; anything else reads as none. */
function policyRecordOf(value: unknown): PolicyRecord | undefined {
  const seen = policySeenOf(value);
  if (!seen) return undefined;
  const { at, key } = value as Record<string, unknown>;
  if (typeof at !== "string" || Number.isNaN(Date.parse(at))) return undefined;
  const known = isRecordValue(key) && typeof key.keyFp === "string" && typeof key.listed === "boolean" ? { key: { keyFp: key.keyFp, listed: key.listed } } : {};
  return { ...seen, at, ...known };
}

type Env = Record<string, string | undefined>;

/**
 * The full re-read interval of `discover --incremental` in days (OD-33 C5): AI4SNOW_KB_FULL_EVERY_DAYS, else its older
 * name AI4SNOW_KB_MAX_AGE_DAYS. An empty variable is not set; a value that is no positive number gives the default,
 * never the other variable's value.
 */
export function kbFullEveryDays(env: Env): number {
  const days = Number(env.AI4SNOW_KB_FULL_EVERY_DAYS?.trim() || env.AI4SNOW_KB_MAX_AGE_DAYS?.trim());
  return Number.isFinite(days) && days > 0 ? days : DEFAULT_KB_FULL_EVERY_DAYS;
}

/** The warning for a set AI4SNOW_KB_MAX_AGE_DAYS, given once by each command that reads the interval (B-328). */
export function kbMaxAgeWarning(env: Env): string | undefined {
  if (!env.AI4SNOW_KB_MAX_AGE_DAYS?.trim()) return undefined;
  return env.AI4SNOW_KB_FULL_EVERY_DAYS?.trim()
    ? "AI4SNOW_KB_MAX_AGE_DAYS is ignored, because AI4SNOW_KB_FULL_EVERY_DAYS, its new name, is set: unset it"
    : "AI4SNOW_KB_MAX_AGE_DAYS is now AI4SNOW_KB_FULL_EVERY_DAYS: the old name still works; rename it";
}

/** When everything was last read: a build's own discover, or the full one its refreshes started from. NaN when unreadable. */
export const lastFullAt = (meta: Pick<KnowledgeMeta, "discoveredAt" | "refresh">): number => Date.parse(meta.refresh?.fullAt ?? meta.discoveredAt);

/**
 * When the interval ends: a `discover --incremental` after it reads everything. Undefined after the year 9999, which many
 * parsers refuse, and for a date that cannot be read.
 */
export function nextFullReadAt(meta: Pick<KnowledgeMeta, "discoveredAt" | "refresh">, fullEveryDays: number): string | undefined {
  const next = new Date(lastFullAt(meta) + fullEveryDays * DAY_MS);
  return next.getUTCFullYear() <= 9999 ? next.toISOString() : undefined;
}

const sameInstanceHost = (a: string, b: string): boolean => {
  try {
    return instanceKey(a) === instanceKey(b);
  } catch {
    return false;
  }
};

/** Two identity values that are both known and differ, trimmed and case-insensitive. */
export const differs = (live: string | undefined, known: string | undefined): boolean =>
  Boolean(live && known && live.trim().toLowerCase() !== known.trim().toLowerCase());

export interface StalenessInput {
  meta: Pick<KnowledgeMeta, "buildId" | "host" | "discoveredAt" | "platformBuild"> & { identity?: Partial<KnowledgeMeta["identity"]> };
  identity?: InstanceIdentity | undefined;
  live?: LiveRecord | undefined;
  now: number;
}

/**
 * The record of `host`'s instance: `live` itself or one live.json keeps under `others` (FIX-020);
 * undefined when none is of that instance.
 */
export function liveFor(live: LiveRecord | undefined, host: string): LiveRecord | undefined {
  return live ? [live, ...(live.others ?? [])].find((record) => sameInstanceHost(record.host, host)) : undefined;
}

/**
 * Compares a knowledge build with the last live marker of its own instance, which live.json keeps
 * per instance (FIX-020). A marker from before the build, or only from another host (a re-pointed
 * profile is refused by the host binding), says nothing about it and is ignored.
 */
export function assessStaleness({ meta, identity, live }: StalenessInput): Staleness {
  const taken = Date.parse(meta.discoveredAt);
  const own = liveFor(live, meta.host);
  const usable = own && Date.parse(own.at) >= (Number.isNaN(taken) ? Infinity : taken) ? own : undefined;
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

/** One record of live.json, without its `others`; undefined when it is not one this version reads. */
function parseLiveRecord(value: unknown): LiveRecord | undefined {
  if (
    !isRecordValue(value) ||
    value.format !== LIVE_FORMAT ||
    typeof value.at !== "string" ||
    Number.isNaN(Date.parse(value.at)) ||
    typeof value.host !== "string"
  )
    return undefined;
  for (const key of ["build", "instanceName", "instanceId"]) if (value[key] !== undefined && typeof value[key] !== "string") return undefined;
  const { others: _others, production, productionAt, productionAnsweredAt, policy: policyRead, ...rest } = value;
  const policy = policyRecordOf(policyRead);
  const record = { ...rest, ...(policy ? { policy } : {}) };
  // Any other value reads as none: the record keeps its identity and `--raw` stays refused. An unknown read keeps the time
  // its answer arrived (FIX-221), which a later `false` is ordered by.
  if (production !== "true" && production !== "false") {
    const answered = typeof productionAnsweredAt === "string" && !Number.isNaN(Date.parse(productionAnsweredAt)) ? { productionAnsweredAt } : {};
    return { ...record, ...answered } as unknown as LiveRecord;
  }
  const read = {
    ...(typeof productionAt === "string" && !Number.isNaN(Date.parse(productionAt)) ? { productionAt } : {}),
    ...(typeof productionAnsweredAt === "string" && !Number.isNaN(Date.parse(productionAnsweredAt)) ? { productionAnsweredAt } : {}),
  };
  return { ...record, production, ...read } as unknown as LiveRecord;
}

/**
 * live.json of an instance's knowledge root: the last record, with the other instances' records
 * it keeps (FIX-020); undefined when absent or not one this version reads. An entry of `others`
 * that does not read is dropped, never the file; at most LIVE_INSTANCES_MAX records are read.
 * With `newer` (a run's own record), the file as it reads once `newer` is recorded: `newer` on top,
 * in place of its own instance's record, so a run is judged by its record over the stored ones.
 */
export function readLive(root: string, newer?: LiveRecord, marks?: LiveMark[]): LiveRecord | undefined {
  const stored = readStoredLive(root, marks);
  if (!newer) return stored;
  const { others: _others, ...last } = newer;
  const records: LiveRecord[] = [last];
  for (const { others: _kept, ...record } of stored ? [stored, ...(stored.others ?? [])] : []) {
    if (records.length < LIVE_INSTANCES_MAX && !records.some((known) => sameInstanceHost(known.host, record.host))) records.push(record);
  }
  const others = records.slice(1);
  return others.length ? { ...last, others } : last;
}

function readStoredLive(root: string, marks: LiveMark[] = readMarks(root), strict = false): LiveRecord | undefined {
  return applyMarks(readStoredFile(root, strict), marks);
}

/**
 * live.json itself. `strict` (FIX-221's drop): a file that is there but cannot be read throws, so the drop never takes it
 * for none; a file that does not parse is none, as for `--raw`, which reads it the same way.
 */
function readStoredFile(root: string, strict = false): LiveRecord | undefined {
  let text: string;
  try {
    text = strict ? retryFs(() => readFileSync(path.join(root, LIVE_FILE), "utf8")) : readFileSync(path.join(root, LIVE_FILE), "utf8");
  } catch (error) {
    if (strict && (error as { code?: unknown } | undefined)?.code !== "ENOENT") throw error;
    return undefined;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const last = parseLiveRecord(value);
  if (!last) return undefined;
  const listed = isRecordValue(value) && Array.isArray(value.others) ? (value.others as unknown[]).slice(0, LIVE_INSTANCES_MAX - 1) : [];
  const others = listed.map(parseLiveRecord).filter((record): record is LiveRecord => record !== undefined);
  return others.length ? { ...last, others } : last;
}

/** Instance-reported text flattened to printable ASCII on one line, capped. */
const plain = (text: string, max = 120): string => text.replace(/[^\x20-\x7e]/g, "_").slice(0, max);

/** STALE.md: the instance tag, what differs and what to do; values from the instance are flattened to ASCII. */
export function staleMarkdown(profile: string, key: string, host: string, buildId: string, stale: Stale): string {
  return `# Stale knowledge: ${plain(profile)}

[ai4snow] instance=${plain(key)} host=${plain(host)} build=${plain(buildId)} stale=${stale.reason}

${plain(stale.detail, 600)}.

What to do: ${staleAdvice(stale.reason, profile)}.

The build under builds/${plain(buildId)}/ is unchanged; this file goes away when a rebuild (or a run against this
instance that finds the knowledge current again) clears the staleness; a run against another host leaves it. live.json
next to it holds the last live identity reported for each instance.
`;
}

/** The host in STALE.md's tag line, whose record flagged the build; undefined when the text has none. */
const staleHost = (text: string): string | undefined => /^\[ai4snow\] instance=\S* host=(\S+) /m.exec(text)?.[1];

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

/** How long a writer of live.json waits for another one; it is a read and a rename, so a holder is gone within moments. */
const LIVE_LOCK_WAIT_MS = 3000;
export const LIVE_LOCK_FILE = "live.json.lock";

/** When the answer of `record`'s production read arrived: its own time, else the time its request left, else the run's. */
const answeredAt = (record: LiveRecord): number => Date.parse(record.productionAnsweredAt ?? record.productionAt ?? record.at);

/**
 * `live` with the production flag of the newest read (FIX-195), in one direction only: a `false` whose request left
 * before (or at the same time as) the answer of the `true` or the unknown on disk gives way to it (FIX-211). A `true` or an unknown always goes in, so a stored
 * `false`, whatever time it names, never holds a refusal back. A `false` that names no read time (the run had no clock
 * before its request) gives way to any record of its host that reads `true` or unknown.
 */
function withNewestProduction(live: LiveRecord, stored: LiveRecord | undefined): LiveRecord {
  const prior = stored ? liveFor(stored, live.host) : undefined;
  // A `true` or an unknown always goes in, and keeps the later of its read time and the one it replaces, so a later `false`
  // sent before either gives way (FIX-221).
  if (live.production !== "false")
    return prior && answeredAt(prior) > answeredAt(live) ? { ...live, productionAnsweredAt: new Date(answeredAt(prior)).toISOString() } : live;
  if (!prior || prior.production === "false" || answeredAt(prior) < (live.productionAt ? Date.parse(live.productionAt) : -Infinity)) return live;
  const { production: _own, productionAt: _ownAt, ...rest } = live;
  return {
    ...rest,
    ...(prior.production
      ? { production: prior.production, productionAt: prior.productionAt ?? prior.at, productionAnsweredAt: new Date(answeredAt(prior)).toISOString() }
      : // The unknown it gave way to keeps its time, so a later `false` sent before it gives way too (FIX-221).
        { productionAnsweredAt: new Date(Math.max(Date.parse(rest.at) || 0, answeredAt(prior))).toISOString() }),
  };
}

/**
 * What a writer that read `true` or `unknown` leaves when it cannot take live.json's lock in time (FIX-211): a file beside
 * live.json, created whole under a name of its own and never replaced, so it needs no lock. Every reader of live.json
 * reads the marks as part of it, and the next writer that holds the lock merges them and removes them.
 */
interface LiveMark {
  file: string;
  /** Undefined for a mark that does not read: it counts as `unknown` for every host. */
  host?: string;
  production: "true" | "unknown";
  at: number;
  answeredAt: number;
  requestAt?: number;
}

const MARK_PREFIX = `${LIVE_FILE}.mark-`;
const MARK_FILE = /^live\.json\.mark-[0-9a-f]{16}$/;

function parseMark(file: string, text: string): LiveMark {
  try {
    const value: unknown = JSON.parse(text);
    if (
      isRecordValue(value) &&
      value.format === LIVE_FORMAT &&
      typeof value.host === "string" &&
      (value.production === "true" || value.production === "unknown")
    ) {
      const at = typeof value.at === "string" ? Date.parse(value.at) : NaN;
      const answered = typeof value.productionAnsweredAt === "string" ? Date.parse(value.productionAnsweredAt) : NaN;
      const sent = typeof value.productionAt === "string" ? Date.parse(value.productionAt) : NaN;
      if (!Number.isNaN(at))
        return {
          file,
          host: value.host.toLowerCase(),
          production: value.production,
          at,
          answeredAt: Number.isNaN(answered) ? at : answered,
          ...(Number.isNaN(sent) ? {} : { requestAt: sent }),
        };
    }
  } catch {
    /* not one this version reads */
  }
  return { file, production: "unknown", at: 0, answeredAt: 0 };
}

/** The marks beside live.json, oldest read first; a mark that cannot be read counts as `unknown` for every host. */
function readMarks(root: string): LiveMark[] {
  let names: string[];
  try {
    names = readdirSync(root).filter((name) => MARK_FILE.test(name));
  } catch (error) {
    // A folder that cannot be listed may hold marks: every record reads `unknown` (no file of its own to remove).
    return (error as { code?: unknown }).code === "ENOENT" ? [] : [parseMark("", "")];
  }
  const marks = names.map((name) => {
    try {
      return parseMark(name, readFileSync(path.join(root, name), "utf8"));
    } catch {
      return parseMark(name, "");
    }
  });
  return marks.sort((a, b) => a.answeredAt - b.answeredAt || a.file.localeCompare(b.file));
}

/** `record` as one mark changes it: a `true` goes in; an `unknown` clears the flag, as a writer's own unknown does (FIX-195). */
function withMark(record: LiveRecord, mark: LiveMark): LiveRecord {
  const { production: _was, productionAt: _at, productionAnsweredAt: _answered, ...rest } = record;
  // The time the unknown read was answered, which a `false` is ordered by, is its own: `at` stays the time the record's
  // identity and build tag were read, so an older reading never looks newer than a build discovered after it (FIX-221).
  if (mark.production === "unknown")
    return { ...rest, productionAnsweredAt: new Date(Math.max(Date.parse(rest.at) || 0, answeredAt(record), mark.answeredAt)).toISOString() };
  return {
    ...rest,
    production: "true",
    ...(mark.requestAt === undefined ? {} : { productionAt: new Date(mark.requestAt).toISOString() }),
    productionAnsweredAt: new Date(Math.max(mark.answeredAt, answeredAt(record))).toISOString(),
  };
}

/** live.json's records as they read once `marks` are merged; a mark of a host with no record adds one. */
function applyMarks(stored: LiveRecord | undefined, marks: LiveMark[]): LiveRecord | undefined {
  let records = stored ? [{ ...stored, others: undefined }, ...(stored.others ?? [])] : [];
  for (const mark of marks) {
    if (mark.host === undefined) {
      records = records.map((record) => withMark(record, mark));
      continue;
    }
    const at = records.findIndex((record) => sameInstanceHost(record.host, mark.host!));
    const base = at >= 0 ? records[at]! : { format: LIVE_FORMAT, at: new Date(mark.at).toISOString(), host: mark.host };
    const merged = withMark(base, mark);
    records = at >= 0 ? records.map((record, index) => (index === at ? merged : record)) : [merged, ...records].slice(0, LIVE_INSTANCES_MAX);
  }
  const [top, ...others] = records.map(({ others: _others, ...record }) => record as LiveRecord);
  if (!top) return undefined;
  return others.length ? { ...top, others } : top;
}

function leaveMark(root: string, host: string, production: "true" | "unknown", at: number, productionAt: string | undefined, answeredAt: number): void {
  const file = path.join(root, `${MARK_PREFIX}${randomBytes(8).toString("hex")}`);
  const text = JSON.stringify({
    format: LIVE_FORMAT,
    host: host.toLowerCase(),
    production,
    at: new Date(at).toISOString(),
    ...(productionAt ? { productionAt } : {}),
    productionAnsweredAt: new Date(answeredAt).toISOString(),
  });
  writeAtomic(file, `${text}\n`);
}

/**
 * Whether `live` is shown to be a reading of the instance `prior` was read on (B-330, FIX-221): the same instance_id on
 * both sides, and no instance_name that differs. A clone may keep its instance_name, so a reading or a record without an
 * instance_id shows nothing.
 */
const shownSameInstance = (prior: LiveRecord, live: LiveRecord): boolean =>
  Boolean(prior.instanceId?.trim() && live.instanceId?.trim()) &&
  !differs(live.instanceId, prior.instanceId) &&
  !differs(live.instanceName, prior.instanceName);

/**
 * A stored `false` that `live` does not show to be of its own instance: a copied flag after an identity change, a clone
 * signal (C13), so `--raw` never goes by it. Only readings with no flag of their own are judged so: a wrapped run records
 * what it read.
 */
const copiedFalse = (prior: LiveRecord, live: LiveRecord): boolean => prior.production === "false" && !shownSameInstance(prior, live);

/**
 * `live`, a record that read no production flag (a discover's, B-330), with the flag of its host's stored record, at the
 * time that record read it: a `true` always, a `false` only while `live` is shown to be of the same instance (copiedFalse),
 * so a `false` read on another instance never lets `--raw` run on this one.
 */
function withStoredProduction(live: LiveRecord, stored: LiveRecord | undefined): LiveRecord {
  const prior = stored ? liveFor(stored, live.host) : undefined;
  if (live.production || !prior?.production || copiedFalse(prior, live)) return live;
  return {
    ...live,
    production: prior.production,
    productionAt: prior.productionAt ?? prior.at,
    productionAnsweredAt: new Date(answeredAt(prior)).toISOString(),
  };
}

/**
 * `live` with what its host's stored record knows of the policy (B-966): the last read, when `live` has none (an answer
 * that lost its marker, a discover), unless the two report different instances; and what a story POST learned of its key,
 * while the policy's text is the same.
 */
function withStoredPolicy(live: LiveRecord, stored: LiveRecord | undefined): LiveRecord {
  const prior = stored ? liveFor(stored, live.host) : undefined;
  if (!prior?.policy || differs(live.instanceId, prior.instanceId) || differs(live.instanceName, prior.instanceName)) return live;
  if (!live.policy) return { ...live, policy: prior.policy };
  const { key, sha256 } = prior.policy;
  return key && !live.policy.key && sha256 !== null && sha256 === live.policy.sha256 ? { ...live, policy: { ...live.policy, key } } : live;
}

/**
 * Runs `change` while holding live.json's lock, which sits beside it and is its own (the discover lock lasts a whole
 * discover). A writer that cannot take the lock in time writes nothing and says so.
 */
function underLiveLock(root: string, lock: LockOptions | undefined, onBusy: () => boolean, change: (marks: LiveMark[]) => void): void {
  let held;
  try {
    held = acquireLock(path.join(root, LIVE_LOCK_FILE), { waitMs: LIVE_LOCK_WAIT_MS, ...lock });
  } catch (error) {
    if (error instanceof LockBusyError) {
      throw new Error(
        onBusy()
          ? "live.json is being written by another run; the production read was left as a mark that --raw honors and the next writer merges"
          : "live.json is being written by another run; nothing was written",
      );
    }
    throw error;
  }
  try {
    const marks = readMarks(root);
    change(marks);
    for (const mark of marks) if (mark.file) rmSync(path.join(root, mark.file), { force: true });
  } finally {
    held.release();
  }
}

/**
 * Writes live.json with `live` on top; nothing when the run reported no record. It reads, merges and replaces the file
 * under live.json's lock, and the production flag keeps the newest read (FIX-195). A record without the flag is a run
 * that could not tell, and drops the stored one; with `keepProduction` it is a record that read none, and keeps it.
 */
export function saveLive(root: string, live: LiveRecord | undefined, lock?: LockOptions, keepProduction = false): void {
  if (!live) return;
  // A record that read no flag (keepProduction) has no production read to leave as a mark (FIX-211): it writes nothing.
  const busy = (): boolean => {
    if (keepProduction || live.production === "false") return false;
    leaveMark(root, live.host, live.production ?? "unknown", Date.parse(live.at), live.productionAt, answeredAt(live));
    return true;
  };
  underLiveLock(root, lock, busy, (marks) => {
    const stored = readStoredLive(root, marks);
    const merged = withStoredPolicy(withNewestProduction(keepProduction ? withStoredProduction(live, stored) : live, stored), stored);
    writeAtomic(path.join(root, LIVE_FILE), `${JSON.stringify(readLive(root, merged, marks), null, 2)}\n`);
  });
}

/**
 * After a discover's info read (FIX-221), `live`: when the host's record holds a `false` that `live` does not show to be of
 * its own instance (copiedFalse), `live` takes its place without the flag, as after the clone stop, so `--raw` waits for a
 * wrapped run on this instance however the discover ends. A `true`, a `false` shown to be of the same instance and no
 * record leave live.json as it is. The record keeps the time of the reading, so a wrapped run that read `false` before it
 * gives way to it (FIX-195). When live.json's lock stays busy, an unknown mark at the reading's time stands for the drop
 * (FIX-211). True when it wrote or left the mark; a live.json that cannot be read throws.
 */
export function dropCopiedFalse(root: string, live: LiveRecord, lock?: LockOptions): boolean {
  const copied = (marks: LiveMark[] = readMarks(root)): boolean => {
    const prior = liveFor(readStoredLive(root, marks, true), live.host);
    return prior !== undefined && copiedFalse(prior, live);
  };
  // Most discovers find none, and leave live.json and its lock alone; the lock holder looks again.
  if (!copied()) return false;
  // A busy lock leaves the drop as an unknown read at the reading's time: --raw honors it, and the next writer merges it.
  let marked = false;
  const busy = (): boolean => {
    leaveMark(root, live.host, "unknown", Date.parse(live.at), undefined, Date.parse(live.at));
    marked = true;
    return true;
  };
  let dropped = false;
  try {
    underLiveLock(root, lock, busy, (marks) => {
      if (!copied(marks)) {
        // The holder removes the marks it read, so it writes them in, as every writer under the lock does (FIX-211).
        const merged = readStoredLive(root, marks, true);
        if (marks.length && merged) writeAtomic(path.join(root, LIVE_FILE), `${JSON.stringify(merged, null, 2)}\n`);
        return;
      }
      const { others: _others, production: _flag, productionAt: _read, productionAnsweredAt: _answered, ...reading } = live;
      writeAtomic(path.join(root, LIVE_FILE), `${JSON.stringify(readLive(root, reading, marks), null, 2)}\n`);
      dropped = true;
    });
  } catch (error) {
    if (marked) return true;
    throw error;
  }
  return dropped;
}

/**
 * A refusal of production by discover or probe (FIX-162): the instance read `true`, so `--raw` is refused from now on.
 * The host's last record keeps what else it holds; nothing a refusal reads ever writes `false`. The record it keeps is
 * read under the lock that saveLive takes, so a writer in between is never overwritten with an older flag.
 */
export function recordProduction(root: string, host: string, at: number, lock?: LockOptions): void {
  const busy = (): boolean => {
    leaveMark(root, host, "true", at, new Date(at).toISOString(), at);
    return true;
  };
  underLiveLock(root, lock, busy, (marks) => {
    const stored = readStoredLive(root, marks);
    const {
      others: _others,
      productionAt: _was,
      productionAnsweredAt: _answered,
      ...base
    } = liveFor(stored, host) ?? { format: LIVE_FORMAT, at: "", host: host.toLowerCase() };
    const record = {
      ...base,
      at: new Date(at).toISOString(),
      production: "true" as const,
      productionAt: new Date(at).toISOString(),
      productionAnsweredAt: new Date(at).toISOString(),
    };
    writeAtomic(path.join(root, LIVE_FILE), `${JSON.stringify(readLive(root, withNewestProduction(record, stored), marks), null, 2)}\n`);
  });
}

/**
 * The local writes after a run: live.json when the marker carried an identity, and STALE.md
 * written (only when its text changes) or removed. live.json keeps the last record of each
 * instance (FIX-020): the new one goes to the top and replaces only its own instance's, at most
 * LIVE_INSTANCES_MAX in all. STALE.md is about the current build, whose host is `buildHost` (the
 * host STALE.md names when it is not given): only a record of that instance removes it, the run's
 * own or, with no new record, the stored one the run was judged by, once the build is not stale.
 * So a run against another host never removes the current build's file, while one left about
 * another host's build (a publish that could not remove it) goes at the first run that finds the
 * current build current. A STALE.md this run could not read is never removed. The last writer wins
 * without a lock: a profile points at one host at a time, so the runs that share its knowledge root
 * write the same instance's record. Never touches a build. `keepProduction` is saveLive's.
 */
export function recordLive(root: string, live: LiveRecord | undefined, staleText: string | undefined, buildHost?: string, keepProduction = false): void {
  saveLive(root, live, undefined, keepProduction);
  const file = path.join(root, STALE_FILE);
  let previous: string | undefined;
  try {
    previous = readFileSync(file, "utf8");
  } catch {
    /* none, or not readable */
  }
  if (staleText !== undefined) {
    if (previous !== staleText) writeAtomic(file, staleText);
    return;
  }
  if (previous === undefined) return;
  const owner = buildHost ?? staleHost(previous);
  if (owner && !liveFor(live ?? readLive(root), owner)) return;
  rmSync(file, { force: true, maxRetries: 10, retryDelay: 100 });
}
