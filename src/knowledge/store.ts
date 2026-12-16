// Writes and reads the per-instance knowledge base:
//   <config>/knowledge/<instance>/
//     current.txt            build_id of the current build (written atomically: temp + rename)
//     live.json, STALE.md    the last live identity a run reported, and the staleness notice
//                            while the knowledge does not match it (identity.ts, B-312)
//     lock                   {pid, host, startedAt, expiresAt, epoch, token, purpose} while a
//                            discover runs (`discover`), an asking command deletes replaced builds
//                            (`purge`) or the data class changes (`class`, FIX-054), and beside it
//                            the claims and marks of its last epochs (src/lock.ts)
//     deleted-builds.json    the builds deleted because an older masking version masked them (FIX-032)
//     builds.jsonl           one line per published build, also after the build is deleted, and
//     confirmed.json         the last discover that found the current build unchanged (lineage.ts, B-330)
//     builds/<build_id>/     one immutable build; the current one and the one before it are kept,
//                            the one before, if an older masking version masked it, until the
//                            first asking command an hour after the publish (FIX-032)
//       meta.json, instance.json (identity: src/knowledge/identity.ts), INDEX.md, scopes.tsv,
//       tables.tsv, fields.tsv, overrides.tsv, choices.tsv, relations.tsv, script_includes.tsv,
//       business_rules.tsv, client_scripts.tsv, ui_actions.tsv, rest_apis.tsv, flows.tsv,
//       relationships.tsv, plugins.tsv, flow_triggers.tsv, rest_resources.tsv,
//       rest_messages.tsv, rest_functions.tsv, db_views.tsv, db_view_tables.tsv, remote_tables.tsv,
//       ui_policies.tsv, ui_policy_actions.tsv, data_policies.tsv, data_policy_rules.tsv,
//       acls.tsv (B-636; names, targets and flags only),
//       domains.tsv on a domain-separated instance (B-611),
//       fields.idx.json, choices.idx.json (byte offsets per table: src/knowledge/row-index.ts),
//       index.db (SQLite query index built from the TSVs when node:sqlite is available: index-db.ts),
//       raw/<dataset>.tsv: the rows as discover read them, which `discover --incremental`
//       merges the changed rows into (B-802; src/knowledge/incremental.ts)
// A build is written into a staging folder, renamed into builds/, and only then published by
// replacing current.txt, so readers always see a complete build (no symlinks; Windows-safe).
// A discover that finds what the current build holds publishes nothing (refreshKnowledgeFrom, B-330).
// The flat layout of older versions (files directly in <instance>/) moves into a build on
// first read.
// TSV with a header row; tabs, newlines and backslashes inside values are escaped. The files
// are written as a stream from the extracted rows (in memory, or staged by discover), so a
// large instance never needs its files in memory at once.

import { createHash } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import { dataHome } from "../config.js";
import { acquireLock, LockBusyError, LockLostError, retryFs, type Lock, type LockInfo } from "../lock.js";
import { MASK_VERSION, type MaskRule } from "../mask/index.js";
import { asPublished, changesBetween, contentFiles, contentHash, sameFiles, type Changed, type ContentFiles } from "./content.js";
import { DOMAIN_SCOPED, ExtractError, SESSION_ONLY, triggerTarget, type DomainScope, type Extracted, type InstanceInfo } from "./extract.js";
import { buildIdentity, IDENTITY_FILE, parseIdentity, releaseOf, STALE_FILE, type InstanceIdentity } from "./identity.js";
import { IndexDb, indexNotice, sqliteStatus, writeIndexDb } from "./index-db.js";
import {
  appendLineage,
  CONFIRMED_FILE,
  LINEAGE_FILE,
  lineageEntry,
  readConfirmed,
  sameInstance,
  withConfirmed,
  writeConfirmed,
  type LineageEntry,
} from "./lineage.js";
import { INDEXED_DATASETS, RowRuns, storeRowIndex } from "./row-index.js";
import { shownCondition, SHOWN_CONDITIONS } from "./persons.js";
import { escapeTsv, FileWriter, tsvLine, unescapeTsv } from "./staging.js";

export { escapeTsv, unescapeTsv };

/** meta.json v2 (B-305); v1 knowledge still loads, normalised by readMeta, with a rebuild hint. */
export const FORMAT_VERSION = 2;
const READABLE_FORMATS = [1, FORMAT_VERSION];
/** Every real instance has far more tables than this; fewer means a broken extraction. */
export const MIN_TABLES = 100;
export const REQUIRED_TABLES = ["sys_user", "task"];

/** The instance a build describes, as meta.json records it (the full record is instance.json). */
export interface MetaIdentity {
  /** The instance key derived from the host (B-301); absent in v1 knowledge. */
  key?: string;
  instanceName: string;
  /** The instance's sys_id; provisional (verify with B-219), absent when unknown. */
  instanceId?: string;
}

export interface KnowledgeMeta {
  /** 2 for builds written now; 1 for older knowledge (readMeta fills the v2 fields it can). */
  format: number;
  /** The build's id: its folder name under builds/, and what `run --kb` checks. */
  buildId: string;
  instance: string;
  host: string;
  discoveredAt: string;
  durationMs: number;
  /** glide.buildtag. */
  platformBuild: string;
  /** Family and patch, e.g. "xanadu-patch1-hotfix1"; "" when the build tag does not parse. */
  release: string;
  identity: MetaIdentity;
  /** Domain separation was active at discover time; null when unknown (detection provisional). */
  domainSeparated: boolean | null;
  /**
   * The domains the discover read (B-340, OD-31 Q4): `session` (the default; a plain query()) or
   * `all` (`discover --all-domains --reason`, queryNoDomain()). Absent in builds made before it:
   * read it with domainScopeOf.
   */
  domainScope?: DomainScope;
  /** `domainScope: "all"`: the reason the person gave for the opt-in. */
  domainScopeReason?: string;
  /**
   * Domain names were kept (B-340): only on a `synthetic` or `internal` profile. Readers show the
   * names of domains.tsv only when it is true, so a build made before B-340 shows sys_ids.
   */
  domainNames?: boolean;
  info: InstanceInfo;
  counts: Record<string, number>;
  /** sha256 of each stored TSV file, by file name. Absent in v1 knowledge. */
  datasetHashes?: Record<string, string>;
  /**
   * What the build holds (content.ts): its datasets' rows, stored and raw, whatever their order, the spec hash of each
   * dataset that was read and the masking version; absent in builds made before B-330, or whose files did not read back.
   */
  contentHash?: string;
  /** The build that was current before this one and what differs from it, for builds.jsonl (B-330); nulls when there is none or it cannot be read. */
  lineage?: { previous: string | null; changed: Changed | null };
  /**
   * The masking version (src/mask/masking.json) the rows were masked with before storage (B-250);
   * absent in builds made before it. `kb` masks an older build again when it shows a value.
   */
  masking?: number;
  /**
   * The literals that identify a person are masked in the conditions (B-292): what a discover on `confidential` keeps. False or
   * absent for every other build: where the class is `confidential` now, `kb` masks them as it shows them.
   */
  maskedPersons?: boolean;
  /** How discover read the rows, and each dataset's watermark (B-802); absent before B-802 and without raw/ rows. */
  refresh?: RefreshMeta;
  warnings: string[];
}

/** Row count and latest sys_updated_on of a dataset's query when it was read, and the hash of its spec. */
export interface Watermark {
  count: number;
  /** `YYYY-MM-DD HH:MM:SS` UTC; "" when the dataset was empty. */
  updated: string;
  spec: string;
}

export interface RefreshMeta {
  mode: "full" | "incremental";
  /** The build an incremental refresh started from. */
  base?: string;
  /** discoveredAt of the full discover an incremental chain started from; absent on a full discover (its own). */
  fullAt?: string;
  /** Datasets whose raw/ rows a later incremental refresh can merge changes into. */
  datasets: Record<string, Watermark>;
  /** incremental: the datasets whose merged rows diverged from the instance's, read again in full, and why (B-329). */
  fallback?: Array<{ dataset: string; reason: string }>;
}

/** The raw rows of the datasets a build was made from (B-802). */
export const RAW_DIR = "raw";

/** The instance's knowledge root (current.txt, lock, builds/); the files live in a build below it. */
export function knowledgeDir(instance: string, home: string = dataHome()): string {
  return path.join(home, "knowledge", instance);
}

export function lockFile(instance: string, home?: string): string {
  return path.join(knowledgeDir(instance, home), "lock");
}

/** What holds an instance's knowledge lock (FIX-054): a discover, an asking command's purge of replaced builds, or a change of the data class (a raise, or the `class` command). */
export type KnowledgeLockPurpose = "discover" | "purge" | "class";

/** The purpose of a knowledge lock's holder; a record without one (written before FIX-054), or with one this version does not know, reads as a discover. */
export function heldFor(holder: LockInfo | undefined): KnowledgeLockPurpose {
  const purpose = holder?.purpose;
  return purpose === "purge" || purpose === "class" ? purpose : "discover";
}

/** How a message names the holder of a knowledge lock with this purpose (FIX-054), in a discover's and a change of the data class's warnings alike (FIX-282). */
export function holderNoun(purpose: KnowledgeLockPurpose): string {
  return purpose === "discover" ? "a discover" : purpose === "purge" ? "a purge of builds masked by an older version" : "a change of the data class";
}

export const CURRENT_FILE = "current.txt";
export const BUILDS_DIR = "builds";
export const BUILD_ID = /^\d{8}T\d{6}Z-[0-9a-f]{6}$/;
const FLAT_FILE = /^(meta\.json|INDEX\.md|[a-z_]+\.tsv)$/;
/** Leftovers of a crashed writer (staging folders, pointer temp files) are removed after this. */
const LEFTOVER_AGE_MS = 60 * 60_000;
/**
 * A build writer's staging folder is removed by another discover once it is this old: a writer
 * that lost the instance lock stops at its next fence (src/lock.ts), and two hours is far past it.
 */
const LOST_WRITER_AGE_MS = 2 * 60 * 60_000;
const RM = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 } as const;

/** One build of the knowledge base, resolved once per command. */
export interface Snapshot {
  /** build_id, or "legacy" for an old flat layout that could not be moved. */
  id: string;
  /** Folder holding meta.json and the TSV files. */
  dir: string;
  /**
   * The class is `confidential` now and the build was kept without the mask of what identifies a person (B-292,
   * KnowledgeMeta.maskedPersons): its conditions are masked as they are read, and no page of it is cached or read from the cache.
   */
  maskPersons?: true;
}

/** `<utc compact>-<hash6>`, e.g. 20261212T010134Z-3f9a1c; sorts by time. */
export function buildId(discoveredAt: string, hash: string): string {
  const when = new Date(Date.parse(discoveredAt) || 0).toISOString();
  return `${when.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}-${hash.slice(0, 6)}`;
}

const sha256 = (...parts: string[]): string => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part);
  return hash.digest("hex");
};

const complete = (dir: string): boolean => existsSync(path.join(dir, "meta.json"));

function readPointer(root: string): string | undefined {
  try {
    const id = readFileSync(path.join(root, CURRENT_FILE), "utf8").trim();
    return BUILD_ID.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

function listBuilds(root: string): string[] {
  try {
    return readdirSync(path.join(root, BUILDS_DIR))
      .filter((name) => BUILD_ID.test(name))
      .sort();
  } catch {
    return [];
  }
}

/**
 * The current build: the one current.txt names, else the newest complete build, else the
 * old flat layout (moved into a build on this first read; read where it is when `migrate` is
 * false, by a command that writes nothing). Readers call this once and pass the snapshot on,
 * so one command never mixes two builds.
 */
export function currentBuild(instance: string, home?: string, { migrate = true }: { migrate?: boolean } = {}): Snapshot | undefined {
  const root = knowledgeDir(instance, home);
  const id = readPointer(root);
  if (id && complete(path.join(root, BUILDS_DIR, id))) return { id, dir: path.join(root, BUILDS_DIR, id) };
  const newest = listBuilds(root)
    .reverse()
    .find((name) => complete(path.join(root, BUILDS_DIR, name)));
  if (newest) return { id: newest, dir: path.join(root, BUILDS_DIR, newest) };
  if (complete(root)) return migrate ? migrateFlat(root) : { id: "legacy", dir: root };
  return undefined;
}

/**
 * The complete build `id` of the instance while it is on disk, current or kept for readers in flight, whatever masked it.
 * No run reads a build found here unless it was the current one when the run started (checkKb in cli.ts, OD-62).
 */
export function findAcceptedBuild(instance: string, id: string, home?: string): Snapshot | undefined {
  if (!BUILD_ID.test(id)) return undefined;
  const dir = path.join(knowledgeDir(instance, home), BUILDS_DIR, id);
  return complete(dir) ? { id, dir } : undefined;
}

/**
 * Moves an old flat layout into builds/<build_id>/ once. Copy, publish, then delete the
 * flat files, so a concurrent reader always finds one of the two. When the move fails the
 * flat files are read where they are.
 */
function migrateFlat(root: string): Snapshot | undefined {
  try {
    const metaRaw = readFileSync(path.join(root, "meta.json"), "utf8");
    let discoveredAt: unknown;
    try {
      discoveredAt = (JSON.parse(metaRaw) as { discoveredAt?: unknown }).discoveredAt;
    } catch {
      /* dated by the file below */
    }
    const when = typeof discoveredAt === "string" && Date.parse(discoveredAt) ? discoveredAt : statSync(path.join(root, "meta.json")).mtime.toISOString();
    const id = buildId(when, sha256(metaRaw));
    const target = path.join(root, BUILDS_DIR, id);
    const files = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isFile() && FLAT_FILE.test(entry.name))
      .map((entry) => entry.name);
    if (!complete(target)) {
      const staging = `${target}.staging-${process.pid}`;
      rmSync(staging, RM);
      mkdirSync(staging, { recursive: true, mode: 0o700 });
      try {
        // meta.json last: a build is complete once it has meta.json.
        for (const name of [...files.filter((f) => f !== "meta.json"), "meta.json"]) copyFileSync(path.join(root, name), path.join(staging, name));
        retryFs(() => renameSync(staging, target));
      } catch (error) {
        rmSync(staging, RM);
        if (!complete(target)) throw error;
      }
    }
    // Create the pointer only if none exists: a discover may have published a newer build meanwhile.
    try {
      const fd = openSync(path.join(root, CURRENT_FILE), "wx", 0o600);
      try {
        writeSync(fd, `${id}\n`);
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      if ((error as { code?: unknown }).code !== "EEXIST") throw error;
    }
    for (const name of files) rmSync(path.join(root, name), { force: true, maxRetries: 10, retryDelay: 100 });
    const current = readPointer(root);
    return current && complete(path.join(root, BUILDS_DIR, current)) ? { id: current, dir: path.join(root, BUILDS_DIR, current) } : { id, dir: target };
  } catch {
    const id = readPointer(root);
    if (id && complete(path.join(root, BUILDS_DIR, id))) return { id, dir: path.join(root, BUILDS_DIR, id) };
    return complete(root) ? { id: "legacy", dir: root } : undefined;
  }
}

/** Replaces current.txt atomically: a temp file renamed over it (MoveFileEx on Windows). */
function publish(root: string, id: string): void {
  const temp = path.join(root, `${CURRENT_FILE}.tmp-${process.pid}`);
  writeFileSync(temp, `${id}\n`, { mode: 0o600 });
  try {
    retryFs(() => renameSync(temp, path.join(root, CURRENT_FILE)));
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/**
 * Best-effort: builds not in `keep` (the new current one and the one before it) and old leftovers go; errors (open
 * handles) are ignored. Each build of an older masking version it deletes is recorded (deleted-builds.json, FIX-032).
 */
function prune(root: string, keep: string[], now = Date.now()): void {
  const old = (file: string): boolean => {
    try {
      return now - statSync(file).mtimeMs > LEFTOVER_AGE_MS;
    } catch {
      return false;
    }
  };
  const remove = (file: string): void => {
    try {
      rmSync(file, RM);
    } catch {
      /* still open somewhere (Windows); the next build retries */
    }
  };
  const builds = path.join(root, BUILDS_DIR);
  let entries: string[] = [];
  try {
    entries = readdirSync(builds);
  } catch {
    /* nothing to prune */
  }
  const deleted: Record<string, number> = {};
  for (const name of entries) {
    const file = path.join(builds, name);
    if (!BUILD_ID.test(name)) {
      if (name.includes(".staging-") && old(file)) remove(file);
    } else if (!keep.includes(name)) {
      const masking = removeBuild(file);
      if (masking !== undefined) deleted[name] = masking;
    }
  }
  recordDeleted(root, deleted, now);
  for (const name of safeReaddir(root)) if (name.startsWith(`${CURRENT_FILE}.tmp-`) && old(path.join(root, name))) remove(path.join(root, name));
  // Staging folders of the flat layout's writer sat next to the instance folder.
  const parent = path.dirname(root);
  const prefix = `${path.basename(root)}.staging-`;
  for (const name of safeReaddir(parent)) if (name.startsWith(prefix) && old(path.join(parent, name))) remove(path.join(parent, name));
}

/** The masking version of the build in `dir` (1 before B-250 recorded it), read whatever its meta format; undefined without a readable meta.json. */
function buildMasking(dir: string): number | undefined {
  try {
    const masking = (JSON.parse(readFileSync(path.join(dir, "meta.json"), "utf8")) as { masking?: unknown }).masking;
    return typeof masking === "number" ? masking : 1;
  } catch {
    return undefined;
  }
}

/** True when `meta` names an older masking version than this one: one that is no number reads as 1 (before B-250 recorded it), as buildMasking reads it; a newer version's build is left alone. */
export const maskedByOlder = (meta: { masking?: unknown }): boolean => (typeof meta.masking === "number" ? meta.masking : 1) < MASK_VERSION;

/** True when the build in `dir` was masked by an older masking version than this one; a newer version's build is left alone. */
const olderMasking = (dir: string): boolean => maskedByOlder({ masking: buildMasking(dir) });

/**
 * Deletes the build folder `dir`, best effort: an open handle (Windows) leaves it for the next try.
 * Returns the masking version to record when an older one masked the build and the deletion left
 * it unusable (its meta.json gone, even if the folder is not); undefined otherwise.
 */
function removeBuild(dir: string): number | undefined {
  const masking = buildMasking(dir);
  try {
    rmSync(dir, RM);
  } catch {
    /* still open somewhere: prune() or the next asking command retries */
  }
  return masking !== undefined && masking < MASK_VERSION && !complete(dir) ? masking : undefined;
}

/**
 * Every deletion of a build that an older masking version masked, by a publish's prune or an
 * asking command (OD-62 E2-Q1, FIX-032), so that `run --kb` names the reason (B-250). Each entry
 * holds no instance data: the build id, the reason, the masking version and the time.
 */
export const DELETED_FILE = "deleted-builds.json";
const DELETED_MAX = 50;
const OLDER_MASKED = "older-masked" as const;

interface DeletedBuild {
  id: string;
  reason: typeof OLDER_MASKED;
  /** The masking version that masked the build. */
  masking: number;
  /** When it was deleted (ISO 8601); absent in the entries B-250 wrote. */
  at?: string;
}

function readDeleted(root: string): DeletedBuild[] {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path.join(root, DELETED_FILE), "utf8"));
  } catch {
    return [];
  }
  // B-250 wrote {id: masking}.
  const entries: unknown[] = Array.isArray(value)
    ? value
    : value !== null && typeof value === "object"
      ? Object.entries(value).map(([id, masking]) => ({ id, reason: OLDER_MASKED, masking }))
      : [];
  return entries.filter((entry): entry is DeletedBuild => {
    const { id, reason, masking, at } = (entry ?? {}) as Partial<Record<keyof DeletedBuild, unknown>>;
    return (
      typeof id === "string" && BUILD_ID.test(id) && reason === OLDER_MASKED && typeof masking === "number" && (at === undefined || typeof at === "string")
    );
  });
}

/** Records the builds deleted for their masking version (id → version), the newest last; best effort, written whole or not at all. */
function recordDeleted(root: string, deleted: Record<string, number>, now: number): void {
  if (!Object.keys(deleted).length) return;
  const file = path.join(root, DELETED_FILE);
  const temp = `${file}.tmp-${process.pid}`;
  try {
    const at = new Date(now).toISOString();
    const entries: DeletedBuild[] = [
      ...readDeleted(root).filter((entry) => !Object.hasOwn(deleted, entry.id)),
      ...Object.entries(deleted).map(([id, masking]) => ({ id, reason: OLDER_MASKED, masking, at })),
    ].slice(-DELETED_MAX);
    writeFileSync(temp, `${JSON.stringify(entries, null, 2)}\n`, { mode: 0o600 });
    retryFs(() => renameSync(temp, file));
  } catch {
    // The reason is only a better message.
    try {
      rmSync(temp, { force: true });
    } catch {
      /* a leftover temp file holds only what deleted-builds.json would */
    }
  }
}

/** The masking version of the build `id` in `dir` when it is withdrawn from runs: kept, not the current build, and masked by an older masking version (FIX-040). */
function withdrawnMasking(instance: string, id: string, dir: string, home?: string): number | undefined {
  const masking = buildMasking(dir);
  return masking !== undefined && masking < MASK_VERSION && currentBuild(instance, home, { migrate: false })?.id !== id ? masking : undefined;
}

/**
 * The masking version for which build `id` of the instance is withdrawn from runs: the older one
 * it has while it is kept for readers in flight (FIX-040), or the one it had when it was deleted
 * for it (deleted-builds.json, B-250, FIX-032); undefined otherwise.
 */
export function deletedForMasking(instance: string, id: string, home?: string): number | undefined {
  const dir = path.join(knowledgeDir(instance, home), BUILDS_DIR, id);
  const kept = BUILD_ID.test(id) && complete(dir) ? withdrawnMasking(instance, id, dir, home) : undefined;
  return (
    kept ??
    readDeleted(knowledgeDir(instance, home))
      .filter((entry) => entry.id === id)
      .at(-1)?.masking
  );
}

/** When the current build was published: the pointer's write time; undefined without a pointer. */
function publishedAt(root: string): number | undefined {
  try {
    return statSync(path.join(root, CURRENT_FILE)).mtimeMs;
  } catch {
    return undefined;
  }
}

/**
 * What an older masking left behind and nothing reads (B-250, OD-36 as OD-62 amends it): every
 * build but the current one that an older masking version masked (a newer version's builds are
 * left alone), once the current build has been current for an hour, the build writer's leftovers
 * older than two hours (a writer that lost its lock may still write until its next fence), and
 * flat files that a build has replaced. A build that stopped being current less than an hour ago
 * may still have readers in flight, which resolved it before the pointer moved: it stays, and the
 * first asking command after the hour (purgeReplacedBuilds) or a publish's rotation deletes it;
 * until then kb masks what it shows again. A discover runs this before it reads anything. Each
 * build deleted is recorded (deleted-builds.json) as soon as it is gone. Callers hold the
 * instance's knowledge lock; `fence` runs before each deletion and each record, and when it says
 * no (the caller renews its lock and lost it, B-022), the purge stops there: nothing more is
 * deleted or recorded. Best effort, like prune(). Returns the ids of the builds deleted.
 */
export function purgeOtherMasking(instance: string, home?: string, now = Date.now(), fence: () => boolean = () => true): string[] {
  const root = knowledgeDir(instance, home);
  const current = currentBuild(instance, home)?.id;
  const builds = path.join(root, BUILDS_DIR);
  // Without a pointer the newest build is read; the others are kept for readers in flight.
  const published = publishedAt(root);
  const settled = published !== undefined && now - published > LEFTOVER_AGE_MS;
  const deleted: string[] = [];
  /** False when the fence says no, and nothing is removed. */
  const remove = (file: string): boolean => {
    if (!fence()) return false;
    try {
      rmSync(file, RM);
    } catch {
      /* an open handle (Windows): prune() retries */
    }
    return true;
  };
  const old = (file: string): boolean => {
    try {
      return now - statSync(file).mtimeMs > LOST_WRITER_AGE_MS;
    } catch {
      return false;
    }
  };
  for (const name of safeReaddir(builds)) {
    const dir = path.join(builds, name);
    if (BUILD_ID.test(name)) {
      if (name === current || !settled || !olderMasking(dir)) continue;
      if (!fence()) return deleted;
      const masking = removeBuild(dir);
      if (masking === undefined) continue;
      deleted.push(name);
      if (!fence()) return deleted;
      recordDeleted(root, { [name]: masking }, now);
    } else if (name.startsWith("pending.staging-") && old(dir) && !remove(dir)) return deleted;
  }
  // Flat files a build has replaced are never read again (a move into a build that failed halfway).
  if (current && current !== "legacy") {
    for (const name of safeReaddir(root)) {
      const file = path.join(root, name);
      if (FLAT_FILE.test(name) && isFile(file) && !remove(file)) return deleted;
    }
  }
  return deleted;
}

/** The builds that wait for an asking command to delete them (FIX-032). */
export interface ReplacedBuilds {
  /** The builds other than the current one that an older masking version masked (or whose masking cannot be read), as purgeOtherMasking finds them. */
  ids: string[];
  /** An hour after the current build was published (ms); undefined without a pointer, when nothing falls due. */
  dueAt?: number;
  /** There are some, and the hour has passed: the next asking command deletes them. */
  due: boolean;
}

/**
 * What purgeOtherMasking would delete of the instance's builds, found without deleting, locking
 * or moving anything: doctor counts it (R-09), and an asking command takes the instance's lock
 * only when it is due.
 */
export function replacedBuilds(instance: string, home?: string, now = Date.now()): ReplacedBuilds {
  const root = knowledgeDir(instance, home);
  const current = currentBuild(instance, home, { migrate: false })?.id;
  if (current === "legacy") return { ids: [], due: false };
  const ids = listBuilds(root).filter((name) => name !== current && olderMasking(path.join(root, BUILDS_DIR, name)));
  const published = publishedAt(root);
  if (published === undefined) return { ids, due: false };
  const dueAt = published + LEFTOVER_AGE_MS;
  return { ids, dueAt, due: ids.length > 0 && now > dueAt };
}

/** What an asking command's purge did (FIX-032). */
export interface ReplacedPurge {
  /** The ids of the builds deleted, by instance. */
  deleted: Record<string, string[]>;
  /** The instances with builds due whose knowledge lock was held: a later asking command deletes them. */
  skipped: string[];
  /** The instances whose stale knowledge lock (its holder's process gone from this machine, or expired) it took over, with that holder. */
  tookOver: Array<{ instance: string; holder: LockInfo }>;
  /** The instances whose lock expired or was taken over while it deleted: it stopped there, and a later asking command finishes. */
  lost: string[];
}

/**
 * OD-62 (E2-Q1): at the start of every asking command, the builds of every instance that an older
 * masking version masked and a publish replaced more than an hour ago (replacedBuilds) are deleted
 * and recorded by purgeOtherMasking, each instance under its knowledge lock (B-022), taken at once:
 * an instance whose lock is held (a discover runs) is skipped, and a later asking command deletes
 * them; a stale lock is taken over, as a discover does, and the caller warns. The deletions are the
 * lock's writes: it is renewed before each deletion and each record, and a purge that lost it stops
 * before its next one and leaves the rest to a later asking command. Never called by `kb`, `check`,
 * `doctor` or any other auto-approved command (R-09). Best effort: never throws.
 */
export function purgeReplacedBuilds(home: string = dataHome(), now = Date.now()): ReplacedPurge {
  const result: ReplacedPurge = { deleted: {}, skipped: [], tookOver: [], lost: [] };
  for (const instance of safeReaddir(path.join(home, "knowledge")).sort()) {
    let lock: Lock | undefined;
    try {
      if (!replacedBuilds(instance, home, now).due) continue;
      lock = acquireLock(lockFile(instance, home), { root: home, purpose: "purge" satisfies KnowledgeLockPurpose });
      if (lock.tookOver) result.tookOver.push({ instance, holder: lock.tookOver });
      const held = lock;
      let stopped: unknown;
      const fence = (): boolean => {
        try {
          held.renew();
          return true;
        } catch (error) {
          stopped = error;
          return false;
        }
      };
      const ids = purgeOtherMasking(instance, home, now, fence);
      if (ids.length) result.deleted[instance] = ids;
      if (stopped instanceof LockLostError) result.lost.push(instance);
    } catch (error) {
      if (error instanceof LockBusyError) result.skipped.push(instance);
      /* any other error: a later asking command tries again */
    } finally {
      lock?.release();
    }
  }
  return result;
}

function isFile(file: string): boolean {
  try {
    return lstatSync(file).isFile();
  } catch {
    return false;
  }
}

function safeReaddir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** Meta of the current build (see readCurrent), or of `build`, resolved earlier in the same command. */
export function readMeta(instance: string, home?: string, build?: Snapshot): KnowledgeMeta | undefined {
  return build ? readBuildMeta(build) : readCurrent(instance, home)?.meta;
}

/** A build and its meta, read together (readCurrent). */
export interface CurrentKnowledge {
  build: Snapshot;
  /** undefined when the build's meta.json is unusable: of an unknown format or breaking the invariants. */
  meta: KnowledgeMeta | undefined;
}

/** How many builds a reader tries when the current one moves on while it reads (readCurrent). */
const READ_ATTEMPTS = 3;

/**
 * The current build (see currentBuild) and its meta, read as one snapshot. Prune keeps the build
 * before the current one for readers in flight, but a reader paused between resolving the build
 * and reading its meta.json can miss two publishes: the build it resolved is then deleted, or
 * half deleted (meta.json gone, the folder not yet). When meta.json cannot be read and
 * current.txt has moved, the build it names now is read instead, a few times at most. undefined
 * only without a current build.
 */
export function readCurrent(instance: string, home?: string, options: { migrate?: boolean } = {}): CurrentKnowledge | undefined {
  let build = currentBuild(instance, home, options);
  for (let attempt = 1; build; attempt++) {
    const meta = readBuildMeta(build);
    if (meta || attempt === READ_ATTEMPTS) return { build, meta };
    const now = currentBuild(instance, home, options);
    if (now?.id === build.id) return { build, meta };
    build = now;
  }
  return undefined;
}

function readBuildMeta(build: Snapshot): KnowledgeMeta | undefined {
  const file = path.join(build.dir, "meta.json");
  if (!existsSync(file)) return undefined;
  try {
    const meta = JSON.parse(readFileSync(file, "utf8")) as KnowledgeMeta;
    if (!READABLE_FORMATS.includes(meta.format) || !usableMeta(meta)) return undefined;
    return meta.format === 1 ? fromV1(meta, build) : meta;
  } catch {
    return undefined;
  }
}

/** A v1 meta.json with the v2 fields it allows: the folder's build id, the release from its tag, nothing guessed. */
function fromV1(meta: KnowledgeMeta, build: Snapshot): KnowledgeMeta {
  const { discoveredBy: _discoveredBy, ...info } = meta.info as Partial<InstanceInfo> & Pick<InstanceInfo, "build"> & { discoveredBy?: unknown };
  return {
    ...meta,
    buildId: build.id,
    platformBuild: info.build,
    release: releaseOf(info.build, info.war ?? ""),
    identity: { instanceName: info.instanceName ?? "" },
    domainSeparated: null,
    info: {
      instanceName: "",
      war: "",
      timeZone: "",
      dateFormat: "",
      timeFormat: "",
      instanceId: "",
      dictCount: -1,
      dictUpdated: "",
      domainSeparated: null,
      sessionDomain: "",
      clock: "",
      ...info,
    } as InstanceInfo,
  };
}

/** Shown while the current build has a v1 meta.json (written before B-305). */
export function metaHint(instance: string): string {
  return `The knowledge of ${instance} was built by an older version (no release or domain separation data); rebuild it to record them: ai-4-snow discover -i ${instance}`;
}

/**
 * instance.json of the current build (or of `build`); undefined for knowledge built before
 * B-301 or an unreadable file, which callers tolerate with a rebuild hint (identityHint).
 */
export function readIdentity(instance: string, home?: string, build: Snapshot | undefined = currentBuild(instance, home)): InstanceIdentity | undefined {
  if (!build) return undefined;
  try {
    return parseIdentity(readFileSync(path.join(build.dir, IDENTITY_FILE), "utf8"));
  } catch {
    return undefined;
  }
}

/** A stored meta.json that breaks the invariants (e.g. written by an older build) counts as missing. */
function usableMeta(meta: KnowledgeMeta): boolean {
  const tables = meta.counts?.tables ?? 0;
  const fields = meta.counts?.fields ?? 0;
  return typeof meta.info?.build === "string" && meta.info.build.trim() !== "" && tables >= MIN_TABLES && fields >= tables;
}

/** Why a knowledge base must not replace the previous one; empty when it is sound. */
export function invariantViolations(info: InstanceInfo, counts: Record<string, number>, tableNames: Iterable<string>): string[] {
  const violations: string[] = [];
  const tables = counts.tables ?? 0;
  const fields = counts.fields ?? 0;
  if (tables < MIN_TABLES) violations.push(`${tables} tables (expected at least ${MIN_TABLES})`);
  const names = new Set(tableNames);
  const absent = REQUIRED_TABLES.filter((name) => !names.has(name));
  if (absent.length) violations.push(`${absent.join(" and ")} not among the tables`);
  if (fields < tables) violations.push(`${fields} fields for ${tables} tables`);
  if (typeof info?.build !== "string" || !info.build.trim()) violations.push("empty build tag");
  return violations;
}

export type Row = Record<string, string>;

/** Rows of one TSV file of the current build (or of `build`, resolved earlier in the same command). */
export function readTsv(instance: string, file: string, home?: string, build: Snapshot | undefined = currentBuild(instance, home)): Row[] {
  if (!build) return [];
  const full = path.join(build.dir, `${file}.tsv`);
  if (!existsSync(full)) return [];
  const lines = readFileSync(full, "utf8")
    .split("\n")
    .filter((line) => line.length > 0);
  const header = (lines.shift() ?? "").split("\t");
  return shownRows(
    build,
    file,
    lines.map((line) => {
      const cells = line.split("\t");
      const row: Row = {};
      header.forEach((name, i) => (row[name] = unescapeTsv(cells[i] ?? "")));
      return row;
    }),
  );
}

/** Rows of a build as they may be shown: with the conditions masked where the snapshot says so (B-292). */
export function shownRows(build: Snapshot, file: string, rows: Row[]): Row[] {
  if (!build.maskPersons) return rows;
  const masks = Object.keys(SHOWN_CONDITIONS[file] ?? {}).flatMap((column) => {
    const mask = shownCondition(file, column);
    return mask ? [{ column, mask }] : [];
  });
  if (!masks.length) return rows;
  return rows.map((row) => ({ ...row, ...Object.fromEntries(masks.map(({ column, mask }) => [column, mask(row[column] ?? "")])) }));
}

/** overrides.tsv: each attribute is an `*_override` flag and the value that applies when it is set. */
export const OVERRIDE_COLUMNS = [
  "table",
  "field",
  "base_table",
  "default_override",
  "default_value",
  "mandatory_override",
  "mandatory",
  "read_only_override",
  "read_only",
  "ref_qual_override",
  "reference_qual",
];

/** What the columns of DOMAIN_COLUMNS hold. */
const DOMAIN_COLUMN_KINDS = { domain: "id", overrides: "id", domain_path: "name" } as const;

/**
 * What every column of the stored files holds, by its stored name, and so how it is masked (B-250,
 * B-240): the extractor's kinds (DATASETS `kinds`), after the columns are renamed and resolved.
 * `kb grep` masks every hit again by them before it prints it, whatever version stored the row;
 * `endpoint_host` is the endpoint of builds from before OD-17. A file or a column that is not here is
 * masked as free text.
 */
export const STORED_RULES: Readonly<Record<string, Readonly<Record<string, MaskRule>>>> = {
  tables: { name: "name", label: "name", parent: "name", scope: "name", extendable: "flag", kind: "name" },
  fields: {
    table: "name",
    field: "name",
    label: "name",
    type: "name",
    reference: "name",
    max_length: "number",
    mandatory: "flag",
    read_only: "flag",
    active: "flag",
    display: "flag",
    scope: "name",
    dependent_on_field: "name",
    use_reference_qualifier: "name",
    reference_qual: "query",
    dynamic_ref_qual: "name",
  },
  overrides: {
    table: "name",
    field: "name",
    base_table: "name",
    default_override: "flag",
    default_value: "text",
    mandatory_override: "flag",
    mandatory: "flag",
    read_only_override: "flag",
    read_only: "flag",
    ref_qual_override: "flag",
    reference_qual: "query",
  },
  relations: { table: "name", field: "name", type: "name", target: "name", qualifier_kind: "name", dependent_on_field: "name" },
  choices: { table: "name", field: "name", value: "name", label: "name", sequence: "number" },
  scopes: { sys_id: "id", scope: "name", name: "name", version: "name", vendor: "name", class: "name", js_level: "name", active: "flag" },
  script_includes: {
    sys_id: "id",
    api_name: "name",
    active: "flag",
    client_callable: "flag",
    access: "name",
    scope: "name",
    name: "name",
    sys_updated_on: "date",
  },
  business_rules: {
    sys_id: "id",
    table: "name",
    name: "name",
    when: "name",
    order: "number",
    active: "flag",
    insert: "flag",
    update: "flag",
    delete: "flag",
    query: "flag",
    scope: "name",
    advanced: "flag",
    filter_condition: "query",
    sys_updated_on: "date",
    ...DOMAIN_COLUMN_KINDS,
  },
  client_scripts: {
    sys_id: "id",
    table: "name",
    name: "name",
    type: "name",
    field: "name",
    ui_type: "name",
    active: "flag",
    scope: "name",
    isolate_script: "flag",
    sys_updated_on: "date",
    ...DOMAIN_COLUMN_KINDS,
  },
  ui_actions: {
    sys_id: "id",
    table: "name",
    name: "name",
    action_name: "name",
    active: "flag",
    client: "flag",
    form_button: "flag",
    list_button: "flag",
    scope: "name",
    form_link: "flag",
    condition: "text",
    sys_updated_on: "date",
    ...DOMAIN_COLUMN_KINDS,
  },
  rest_apis: { sys_id: "id", name: "name", base_uri: "name", active: "flag", scope: "name" },
  flows: {
    sys_id: "id",
    name: "name",
    type: "name",
    status: "name",
    active: "flag",
    scope: "name",
    run_as: "name",
    sys_updated_on: "date",
    ...DOMAIN_COLUMN_KINDS,
  },
  relationships: { sys_id: "id", name: "name", applies_to: "name", queries_from: "name", advanced: "flag", scope: "name" },
  plugins: { id: "id", name: "name", version: "name" },
  flow_triggers: { sys_id: "id", flow: "id", trigger_type: "name", trigger_definition: "name", table: "name", condition: "query" },
  rest_resources: {
    sys_id: "id",
    api: "id",
    name: "name",
    http_method: "name",
    relative_path: "name",
    operation_uri: "name",
    requires_authentication: "flag",
    requires_acl_authorization: "flag",
    active: "flag",
    scope: "name",
    sys_updated_on: "date",
  },
  rest_messages: { sys_id: "id", name: "name", endpoint: "url", authentication_type: "name", scope: "name", sys_updated_on: "date", endpoint_host: "url" },
  rest_functions: { sys_id: "id", rest_message: "id", name: "name", http_method: "name", endpoint: "url", endpoint_host: "url" },
  db_views: { sys_id: "id", name: "name", label: "name", scope: "name" },
  db_view_tables: { view: "name", table: "name", prefix: "name", order: "number", where_clause: "text", left_join: "flag" },
  remote_tables: { sys_id: "id", table: "name", active: "flag", scope: "name" },
  ui_policies: {
    sys_id: "id",
    table: "name",
    short_description: "text",
    active: "flag",
    global: "flag",
    on_load: "flag",
    reverse_if_false: "flag",
    run_scripts: "flag",
    order: "number",
    scope: "name",
  },
  ui_policy_actions: { sys_id: "id", policy: "id", table: "name", field: "name", visible: "flag", mandatory: "flag", disabled: "flag" },
  data_policies: { sys_id: "id", table: "name", short_description: "text", active: "flag", enforce_ui: "flag", scope: "name" },
  data_policy_rules: { sys_id: "id", policy: "id", table: "name", field: "name", mandatory: "flag", disabled: "flag" },
  acls: { sys_id: "id", name: "name", table: "name", operation: "name", type: "name", active: "flag", admin_overrides: "flag", scope: "name" },
  domains: { sys_id: "id", name: "name", parent: "id", type: "name", active: "flag" },
};

/** Columns the DOMAIN_SCOPED files gain on a domain-separated instance (sys_domain, sys_overrides, sys_domain_path). */
export const DOMAIN_COLUMNS = ["domain", "overrides", "domain_path"];
/** domains.tsv (sys_domain); parent is the parent domain's sys_id. */
export const DOMAINS_COLUMNS = ["sys_id", "name", "parent", "type", "active"];

/** acls.tsv (B-636); `table` is derived from the name (aclTable). */
export const ACL_COLUMNS = ["sys_id", "name", "table", "operation", "type", "active", "admin_overrides", "scope"];

const SYS_ID = /^[0-9a-f]{32}$/;

/**
 * The table an ACL's name points at (B-636): the part before the first dot (`incident`,
 * `incident.number`, `incident.*`; `*` for `*` and `*.number`), or "" when its type is
 * known not to be `record` (in any case). A type held as a sys_security_type id is not resolved, so an ACL of
 * another type keeps the first part of its name here.
 */
export function aclTable(name: string, type: string): string {
  if (type && type.toLowerCase() !== "record" && !SYS_ID.test(type)) return "";
  return name.split(".")[0] ?? "";
}

const bool = (value: string | undefined): string => (value === "1" || value === "true" ? "true" : "false");

/** Rows of the extracted datasets, from memory or from discover's staging files. */
export interface KnowledgeSource {
  info: InstanceInfo;
  warnings: string[];
  /** Raw rows of a dataset in page-script column order; undefined when it was not extracted. */
  rows(file: string): Iterable<string[]> | undefined;
  /** Files of raw rows (escaped TSV, no header) to keep in the build's raw/ folder, by dataset. */
  raw?: Record<string, string>;
  refresh?: RefreshMeta;
  /** The spec hash of each dataset that was read, by dataset (B-330); one that was skipped is not there. */
  specs?: Readonly<Record<string, string>>;
  /** The discover's domain scope (B-340); `session` when absent. */
  domainScope?: DomainScope;
  /** `domainScope: "all"`: the opt-in's reason. */
  domainScopeReason?: string;
  /** Domain names were kept (B-340); false when absent. */
  domainNames?: boolean;
  /** The conditions are masked for what identifies a person (B-292); false when absent. */
  maskedPersons?: boolean;
}

/**
 * Whether a build's domain names may be shown (B-340): its meta.json says they were kept, which a
 * discover writes only on a `synthetic` or `internal` profile. False for a build made before
 * B-340, a build without a readable meta.json, or no build.
 */
export function domainNamesKept(instance: string, home: string | undefined, build: Snapshot | undefined): boolean {
  if (!build) return false;
  try {
    return readMeta(instance, home, build)?.domainNames === true;
  } catch {
    return false;
  }
}

/** Whether a build's instance is domain separated, by its meta.json; false for one without a readable meta.json. */
export function isSeparatedBuild(instance: string, home: string | undefined, build: Snapshot | undefined): boolean {
  if (!build) return false;
  try {
    return readMeta(instance, home, build)?.domainSeparated === true;
  } catch {
    return false;
  }
}

/**
 * The domains a build was read in (B-340): its recorded scope, else, for a build made before
 * B-340, `all` on a domain-separated instance (B-611 read every domain) and `session` otherwise.
 */
export function domainScopeOf(meta: Pick<KnowledgeMeta, "domainScope" | "domainSeparated">): DomainScope {
  if (meta.domainScope === "session" || meta.domainScope === "all") return meta.domainScope;
  return meta.domainSeparated === true ? "all" : "session";
}

/** A TSV file written row by row: header first, rows counted. */
class TsvFile {
  private readonly out: FileWriter;
  /** Byte offsets per table, for the datasets read one table at a time (row-index.ts). */
  private readonly runs: RowRuns | undefined;
  private offset: number;
  rows = 0;

  constructor(
    private readonly dir: string,
    private readonly name: string,
    private readonly header: string[],
  ) {
    this.out = new FileWriter(path.join(dir, `${name}.tsv`));
    const line = tsvLine(header);
    this.out.write(line);
    this.offset = Buffer.byteLength(line);
    this.runs = (INDEXED_DATASETS as readonly string[]).includes(name) ? new RowRuns() : undefined;
  }

  add(row: string[]): void {
    const line = tsvLine(row);
    this.out.write(line);
    this.rows++;
    if (this.runs) {
      const length = Buffer.byteLength(line);
      this.runs.add(row[0] ?? "", this.offset, length);
      this.offset += length;
    }
  }

  close(): string {
    this.out.close();
    // After the TSV: an index older than its TSV is rebuilt by the reader.
    if (this.runs) storeRowIndex(this.dir, this.name, { size: this.out.bytes, columns: this.header, runs: this.runs });
    return this.out.hash;
  }
}

interface WrittenFiles {
  counts: Record<string, number>;
  /** SHA-256 per file name, for the build id. */
  hashes: Record<string, string>;
  tableNames: string[];
}

/**
 * Turns raw extracted rows into the stored files in `dir` (scope sys_ids → scope names,
 * etc.). Scopes and tables are held in memory for the name lookups; every other dataset
 * streams through one row at a time.
 */
function writeFiles(source: KnowledgeSource, dir: string, host: string): WrittenFiles {
  const counts: Record<string, number> = {};
  const hashes: Record<string, string> = {};
  const open = (name: string, header: string[]): TsvFile => new TsvFile(dir, name, header);
  const close = (name: string, file: TsvFile): void => {
    hashes[name] = file.close();
    counts[name] = file.rows;
  };
  const write = (name: string, header: string[], rows: Iterable<string[]>, map: (row: string[]) => string[] = (row) => row): void => {
    const file = open(name, header);
    try {
      for (const row of rows) file.add(map(row));
    } finally {
      close(name, file);
    }
  };

  const scopes = [...(source.rows("scopes") ?? [])];
  const tables = [...(source.rows("tables") ?? [])];
  const scopeName = new Map<string, string>([["global", "global"]]);
  for (const [sysId = "", scope = ""] of scopes) scopeName.set(sysId, scope);
  const scopeOf = (sysId: string | undefined): string => scopeName.get(sysId ?? "") ?? (sysId || "");
  const tableName = new Map<string, string>();
  for (const [sysId = "", name = ""] of tables) tableName.set(sysId, name);
  // A table field may hold a sys_db_object sys_id or the table's name.
  const tableOf = (value: string | undefined): string => tableName.get(value ?? "") ?? (value || "");

  write("scopes", ["sys_id", "scope", "name", "version", "vendor", "class", "js_level", "active"], scopes, (r) => [
    r[0] ?? "",
    r[1] ?? "",
    r[2] ?? "",
    r[3] ?? "",
    r[4] ?? "",
    r[5] ?? "",
    r[6] ?? "",
    bool(r[7]),
  ]);

  // Database views and remote tables are marked in tables.tsv (kind); a view that is not in
  // sys_db_object is added, so `kb table` and `kb find` know it (ARCH-23).
  const views = [...(source.rows("db_views") ?? [])];
  const remote = [...(source.rows("remote_tables") ?? [])];
  const viewName = new Map<string, string>();
  for (const [sysId = "", name = ""] of views) viewName.set(sysId, name);
  const viewNames = new Set(viewName.values());
  const remoteNames = new Set(remote.map((r) => tableOf(r[1])));
  const kindOf = (name: string): string => (viewNames.has(name) ? "view" : remoteNames.has(name) ? "remote" : "table");
  const tableHeader = ["name", "label", "parent", "scope", "extendable", "kind"];
  const tableFile = open("tables", tableHeader);
  const names: string[] = [];
  try {
    for (const r of tables) {
      const name = r[1] ?? "";
      names.push(name);
      // A parent the build does not hold stays named (its sys_id), as a scope does: "" is a root's only (FIX-287 review round 1).
      tableFile.add([name, r[2] ?? "", tableOf(r[3]), scopeOf(r[4]), bool(r[5]), kindOf(name)]);
    }
    const known = new Set(names);
    for (const [, name = "", label = "", scope = ""] of views) {
      if (!name || known.has(name)) continue;
      known.add(name);
      names.push(name);
      tableFile.add([name, label, "", scopeOf(scope), "false", "view"]);
    }
  } finally {
    close("tables", tableFile);
  }

  const fields = open("fields", [
    "table",
    "field",
    "label",
    "type",
    "reference",
    "max_length",
    "mandatory",
    "read_only",
    "active",
    "display",
    "scope",
    "dependent_on_field",
    "use_reference_qualifier",
    "reference_qual",
    "dynamic_ref_qual",
  ]);
  const relations = open("relations", ["table", "field", "type", "target", "qualifier_kind", "dependent_on_field"]);
  try {
    for (const r of source.rows("fields") ?? []) {
      const [dependent = "", kind = "", qual = "", condition = "", dynamic = ""] = r.slice(11);
      // The kind (simple / dynamic / advanced) only when a qualifier is set: the platform defaults it on every field.
      const qualifier = kind === "simple" ? condition || qual : qual || condition;
      const qualifierKind = qualifier || dynamic ? kind : "";
      const row = [
        r[0] ?? "",
        r[1] ?? "",
        r[2] ?? "",
        r[3] ?? "",
        r[4] ?? "",
        r[5] ?? "",
        bool(r[6]),
        bool(r[7]),
        bool(r[8]),
        bool(r[9]),
        scopeOf(r[10]),
        dependent,
        qualifierKind,
        qualifier,
        dynamic,
      ];
      fields.add(row);
      const type = row[3] ?? "";
      // A document_id field points at a record of any table, named by its dependent table field.
      if ((row[4] && (type === "reference" || type === "glide_list")) || type === "document_id") {
        relations.add([row[0] ?? "", row[1] ?? "", type, row[4] ?? "", qualifierKind, dependent]);
      }
    }
  } finally {
    close("fields", fields);
    close("relations", relations);
  }
  const overrides = source.rows("overrides");
  if (overrides) {
    write("overrides", OVERRIDE_COLUMNS, overrides, (r) => [
      r[0] ?? "",
      r[1] ?? "",
      r[2] ?? "",
      bool(r[3]),
      r[4] ?? "",
      bool(r[5]),
      bool(r[6]),
      bool(r[7]),
      bool(r[8]),
      bool(r[9]),
      r[10] ?? "",
    ]);
  }
  write("choices", ["table", "field", "value", "label", "sequence"], source.rows("choices") ?? [], (r) => r.slice(0, 5));

  // Stored columns in page-script order: "scope" resolves a scope sys_id, the listed booleans
  // become true/false. Columns added in B-606 follow the older ones.
  const code: Array<[string, string[], string[]]> = [
    ["script_includes", ["sys_id", "api_name", "active", "client_callable", "access", "scope", "name", "sys_updated_on"], ["active", "client_callable"]],
    [
      "business_rules",
      ["sys_id", "table", "name", "when", "order", "active", "insert", "update", "delete", "query", "scope", "advanced", "filter_condition", "sys_updated_on"],
      ["active", "insert", "update", "delete", "query", "advanced"],
    ],
    [
      "client_scripts",
      ["sys_id", "table", "name", "type", "field", "ui_type", "active", "scope", "isolate_script", "sys_updated_on"],
      ["active", "isolate_script"],
    ],
    [
      "ui_actions",
      ["sys_id", "table", "name", "action_name", "active", "client", "form_button", "list_button", "scope", "form_link", "condition", "sys_updated_on"],
      ["active", "client", "form_button", "list_button", "form_link"],
    ],
    ["rest_apis", ["sys_id", "name", "base_uri", "active", "scope"], ["active"]],
    ["flows", ["sys_id", "name", "type", "status", "active", "scope", "run_as", "sys_updated_on"], ["active"]],
    ["relationships", ["sys_id", "name", "applies_to", "queries_from", "advanced", "scope"], ["advanced"]],
    [
      "rest_resources",
      [
        "sys_id",
        "api",
        "name",
        "http_method",
        "relative_path",
        "operation_uri",
        "requires_authentication",
        "requires_acl_authorization",
        "active",
        "scope",
        "sys_updated_on",
      ],
      ["requires_authentication", "requires_acl_authorization", "active"],
    ],
    ["rest_messages", ["sys_id", "name", "endpoint", "authentication_type", "scope", "sys_updated_on"], []],
    ["rest_functions", ["sys_id", "rest_message", "name", "http_method", "endpoint"], []],
    ["db_views", ["sys_id", "name", "label", "scope"], []],
    [
      "ui_policies",
      ["sys_id", "table", "short_description", "active", "global", "on_load", "reverse_if_false", "run_scripts", "order", "scope"],
      ["active", "global", "on_load", "reverse_if_false", "run_scripts"],
    ],
    ["ui_policy_actions", ["sys_id", "policy", "table", "field", "visible", "mandatory", "disabled"], []],
    ["data_policies", ["sys_id", "table", "short_description", "active", "enforce_ui", "scope"], ["active", "enforce_ui"]],
    ["data_policy_rules", ["sys_id", "policy", "table", "field", "mandatory", "disabled"], []],
  ];
  // A domain-separated instance's process records carry their domain columns (B-611).
  const separated = source.info.domainSeparated === true;
  for (const [file, columns, boolColumns] of code) {
    const rows = source.rows(file);
    if (!rows) continue;
    const header = separated && DOMAIN_SCOPED.includes(file) ? [...columns, ...DOMAIN_COLUMNS] : columns;
    write(file, header, rows, (r) => header.map((name, i) => (name === "scope" ? scopeOf(r[i]) : boolColumns.includes(name) ? bool(r[i]) : (r[i] ?? ""))));
  }
  const domains = separated ? source.rows("domains") : undefined;
  if (domains) write("domains", DOMAINS_COLUMNS, domains, (r) => [r[0] ?? "", r[1] ?? "", r[2] ?? "", r[3] ?? "", bool(r[4])]);
  const plugins = source.rows("plugins");
  if (plugins) write("plugins", ["id", "name", "version"], plugins);
  const triggers = source.rows("flow_triggers");
  if (triggers) {
    write("flow_triggers", ["sys_id", "flow", "trigger_type", "trigger_definition", "table", "condition"], triggers, (r) => {
      const { table, condition } = triggerTarget(r[4] ?? "", { host });
      return [r[0] ?? "", r[1] ?? "", r[2] ?? "", r[3] ?? "", table, condition];
    });
  }
  const joins = source.rows("db_view_tables");
  if (joins) {
    write("db_view_tables", ["view", "table", "prefix", "order", "where_clause", "left_join"], joins, (r) => [
      viewName.get(r[1] ?? "") ?? r[1] ?? "",
      tableOf(r[2]),
      r[3] ?? "",
      r[4] ?? "",
      r[5] ?? "",
      bool(r[6]),
    ]);
  }
  if (source.rows("remote_tables"))
    write("remote_tables", ["sys_id", "table", "active", "scope"], remote, (r) => [r[0] ?? "", tableOf(r[1]), bool(r[2]), scopeOf(r[3])]);
  const acls = source.rows("acls");
  if (acls) {
    write("acls", ACL_COLUMNS, acls, ([sysId = "", name = "", operation = "", type = "", active, adminOverrides, scope]) => [
      sysId,
      name,
      aclTable(name, type),
      operation,
      type,
      bool(active),
      bool(adminOverrides),
      scopeOf(scope),
    ]);
  }
  return { counts, hashes, tableNames: names };
}

/** INDEX.md lines of a domain-separated build: domains.tsv and the domain columns (B-611). */
function domainIndex(meta: KnowledgeMeta): string {
  const c = meta.counts;
  const seen =
    domainScopeOf(meta) === "all"
      ? "the records of every domain (read with --all-domains)"
      : "the records of the domains the discovering session sees (its domain, the domains above and below it, and global), not every domain";
  return `| domains.tsv | ${c.domains ?? 0} | ${DOMAINS_COLUMNS.join(", ")} (domains; parent is a sys_id; name is empty unless the class is synthetic or internal) |

Domain separated: ${DOMAIN_SCOPED.map((file) => `${file}.tsv`).join(", ")} list ${seen} and
end with ${DOMAIN_COLUMNS.join(", ")}: the record's domain (a domains.tsv sys_id; "global" for the
global domain) and the record it overrides in a parent domain. The record that applies in a session
is the one of the session's domain or its closest parent.

${SESSION_ONLY.map((file) => `${file}.tsv`).join(", ")} hold no domain columns and always list only
what the discovering session sees, also after --all-domains: a policy of another domain may be missing, and
those of several domains stand side by side.
`;
}

/** INDEX.md's words on the mask of what identifies a person (B-292). */
const personsIndex = ` A literal compared
with a person's field (an e-mail address, a phone number, a user's name or a path through a user) reads
\`[REDACTED:person]\`, and so does a whole condition that cannot be read; sys_ids stay.`;

function indexMarkdown(meta: KnowledgeMeta): string {
  const c = meta.counts;
  const ds = meta.domainSeparated === null ? "unknown" : meta.domainSeparated ? "yes (results depend on the session's domain)" : "no";
  return `# Instance knowledge: ${meta.instance} (${meta.host})

Build \`${meta.buildId}\` · discovered ${meta.discoveredAt} · platform build \`${meta.platformBuild}\`${meta.release ? ` (${meta.release})` : ""}
Time zone ${meta.info.timeZone || "?"} · date format ${meta.info.dateFormat || "?"} · domain separated: ${ds}

Metadata only (no business records). Refresh with \`ai-4-snow discover -i ${meta.instance}\` (\`--incremental\`: changed rows, and code metadata in full).
If \`${STALE_FILE}\` exists in the instance folder (next to \`current.txt\`, two levels up), this build no
longer matches the live instance: read it first.

| File | Rows | Columns |
|---|---|---|
| tables.tsv | ${c.tables ?? 0} | name, label, parent, scope, extendable, kind (table / view / remote) |
| fields.tsv | ${c.fields ?? 0} | table, field, label, type, reference, max_length, mandatory, read_only, active, display, scope, dependent_on_field, use_reference_qualifier (when a qualifier is set), reference_qual, dynamic_ref_qual |
| overrides.tsv | ${c.overrides ?? 0} | ${OVERRIDE_COLUMNS.join(", ")} (dictionary overrides on child tables) |
| relations.tsv | ${c.relations ?? 0} | table, field, type (reference / glide_list / document_id), target, qualifier_kind, dependent_on_field |
| choices.tsv | ${c.choices ?? 0} | table, field, value, label, sequence |
| scopes.tsv | ${c.scopes ?? 0} | sys_id, scope, name, version, vendor, class, js_level, active |
| script_includes.tsv | ${c.script_includes ?? 0} | sys_id, api_name, active, client_callable, access, scope, name, sys_updated_on |
| business_rules.tsv | ${c.business_rules ?? 0} | sys_id, table, name, when, order, active, insert, update, delete, query, scope, advanced, filter_condition, sys_updated_on |
| client_scripts.tsv | ${c.client_scripts ?? 0} | sys_id, table, name, type, field, ui_type, active, scope, isolate_script, sys_updated_on |
| ui_actions.tsv | ${c.ui_actions ?? 0} | sys_id, table, name, action_name, active, client, form_button, list_button, scope, form_link, condition, sys_updated_on |
| rest_apis.tsv | ${c.rest_apis ?? 0} | sys_id, name, base_uri, active, scope |
| flows.tsv | ${c.flows ?? 0} | sys_id, name, type, status, active, scope, run_as, sys_updated_on |
| relationships.tsv | ${c.relationships ?? 0} | sys_id, name, applies_to, queries_from, advanced, scope |
| plugins.tsv | ${c.plugins ?? 0} | id, name, version (active plugins) |
| flow_triggers.tsv | ${c.flow_triggers ?? 0} | sys_id, flow, trigger_type, trigger_definition, table, condition |
| rest_resources.tsv | ${c.rest_resources ?? 0} | sys_id, api, name, http_method, relative_path, operation_uri, requires_authentication, requires_acl_authorization, active, scope, sys_updated_on |
| rest_messages.tsv | ${c.rest_messages ?? 0} | sys_id, name, endpoint, authentication_type, scope, sys_updated_on |
| rest_functions.tsv | ${c.rest_functions ?? 0} | sys_id, rest_message, name, http_method, endpoint |
| db_views.tsv | ${c.db_views ?? 0} | sys_id, name, label, scope (database views) |
| db_view_tables.tsv | ${c.db_view_tables ?? 0} | view, table, prefix, order, where_clause, left_join |
| remote_tables.tsv | ${c.remote_tables ?? 0} | sys_id, table, active, scope (remote table definitions) |
| ui_policies.tsv | ${c.ui_policies ?? 0} | sys_id, table, short_description, active, global (every view), on_load, reverse_if_false, run_scripts, order, scope |
| ui_policy_actions.tsv | ${c.ui_policy_actions ?? 0} | sys_id, policy (a ui_policies.tsv sys_id), table, field, visible, mandatory, disabled (read-only); each true, false or ignore |
| data_policies.tsv | ${c.data_policies ?? 0} | sys_id, table, short_description, active, enforce_ui, scope |
| data_policy_rules.tsv | ${c.data_policy_rules ?? 0} | sys_id, policy (a data_policies.tsv sys_id), table, field, mandatory, disabled (read-only) |
| acls.tsv | ${c.acls ?? 0} | ${ACL_COLUMNS.join(", ")} (no roles, conditions or scripts; table is the name's first part) |
${meta.domainSeparated === true ? domainIndex(meta) : ""}
No script bodies are stored. Conditions, qualifiers and join clauses are whole, the value compared
with a secret-named field, tokens and credentials masked as \`[REDACTED:secret]\`.${meta.maskedPersons ? personsIndex : ""} Endpoints keep
scheme, host, port and path; user info, query values and fragments are dropped, and webhook, token
and high-entropy path segments masked (masking version ${meta.masking ?? 1}).
\`instance.json\` records the instance's identity: host, instance key, profiles, fingerprint.
\`fields.idx.json\`, \`choices.idx.json\` and \`index.db\` (SQLite, when the Node.js that built them has it) are
indexes the CLI reads, and \`raw/\` holds the rows an incremental refresh starts from; nothing to read there.
Fields are stored on the table that defines them; a table also has its parents' fields, with
the overrides on it or its parents applied.
\`ai-4-snow kb table <name> -i ${meta.instance}\` shows the full picture (inherited fields,
choices, references in and out, code on the table). \`ai-4-snow kb search <term>\` finds
tables and fields by name or label.
${meta.warnings.length ? `\nWarnings:\n${meta.warnings.map((w) => `- ${w}`).join("\n")}\n` : ""}`;
}

export interface WriteHooks {
  /** Called when the new build is complete in builds/ and not yet published (tests inject crashes here). */
  beforePublish?: (buildId: string) => void;
  /**
   * Throws when the caller no longer holds the instance's lock (B-022): called before an unchanged read is recorded, and
   * before each line of builds.jsonl, where a throw leaves the line to the next discover.
   */
  fence?: () => void;
  /** Told why the build has no index.db (B-602), e.g. node:sqlite is not available. */
  notice?: (message: string) => void;
  /** Clock for discoveredAt; a fixed one makes the build reproducible (the synthetic snapshot does). */
  now?: () => Date;
}

/**
 * Writes a new build and publishes it by replacing current.txt; until then readers see the
 * previous build. Throws ExtractError, leaving the previous knowledge untouched, when the
 * extraction breaks an invariant; any other failure also leaves current.txt unchanged.
 * Callers that may run concurrently hold the instance lock (discover does).
 */
export function writeKnowledge(instance: string, host: string, extracted: Extracted, durationMs: number, home?: string, hooks: WriteHooks = {}): KnowledgeMeta {
  const source: KnowledgeSource = {
    info: extracted.info,
    warnings: extracted.warnings,
    rows: (file) => extracted.datasets[file],
    ...(extracted.domainNames ? { domainNames: true } : {}),
    ...(extracted.maskedPersons ? { maskedPersons: true } : {}),
  };
  return writeKnowledgeFrom(instance, host, source, durationMs, home, hooks);
}

/** writeKnowledge() from rows that stream in (discover's staging files); same guarantees. */
export function writeKnowledgeFrom(
  instance: string,
  host: string,
  source: KnowledgeSource,
  durationMs: number,
  home?: string,
  hooks: WriteHooks = {},
): KnowledgeMeta {
  return writeBuild(instance, host, source, durationMs, home, hooks, false).meta;
}

export interface WrittenKnowledge {
  /** The current build: the new one, or the one that stayed. */
  build: Snapshot;
  meta: KnowledgeMeta;
  /** False when the current build already held everything that was read, and stayed. */
  published: boolean;
}

/**
 * writeKnowledgeFrom() for a discover (B-330): when the current build already holds what was read (alreadyCurrent), the
 * staged build is dropped, current.txt stays, and confirmed.json records when the instance was read, the last full read
 * and the watermarks; `meta` has them too, with this discover's duration.
 */
export function refreshKnowledgeFrom(
  instance: string,
  host: string,
  source: KnowledgeSource,
  durationMs: number,
  home?: string,
  hooks: WriteHooks = {},
): WrittenKnowledge {
  return writeBuild(instance, host, source, durationMs, home, hooks, true);
}

/** The parts of `info` that every discover reads anew and that make no build by themselves. */
const VOLATILE_INFO = ["dictCount", "dictUpdated", "clock"];

/** What a build says beside its rows and that a reader relies on: the instance, its settings and the domains. The warnings of the read are in INDEX.md. */
function factsOf(meta: KnowledgeMeta): string {
  const info = Object.entries(meta.info)
    .filter(([name]) => !VOLATILE_INFO.includes(name))
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const { format, host, masking, platformBuild, release, identity, domainSeparated, domainScope, domainNames } = meta;
  const { key, instanceName, instanceId } = identity ?? {};
  return JSON.stringify([
    format,
    masking,
    host.toLowerCase(),
    platformBuild,
    release,
    key,
    instanceName,
    instanceId,
    domainSeparated,
    domainScope,
    domainNames,
    info,
  ]);
}

/**
 * Whether the current build is what publishing the staged one would give, but for its id and date: current.txt names it,
 * the same content hash, the same facts (factsOf), the same INDEX.md, which has the warnings, and whole on disk: its files
 * still hold the rows it was published with, its instance.json reads, and it has an index.db if one can be built here.
 * Otherwise the staged build is published, also when something of the current one cannot be read. A build that readers only
 * fall back to (currentBuild: current.txt is lost, torn, or names a build without meta.json) is replaced too: it may be one
 * that a crash left unpublished, and only a publish writes current.txt, whose age the purge of replaced builds goes by.
 */
function alreadyCurrent(
  instance: string,
  home: string | undefined,
  { build, meta }: { build: Snapshot; meta: KnowledgeMeta },
  staged: { meta: KnowledgeMeta; files: ContentFiles },
): boolean {
  if (readPointer(knowledgeDir(instance, home)) !== build.id) return false;
  if (!meta.contentHash || meta.contentHash !== staged.meta.contentHash) return false;
  try {
    if (factsOf(meta) !== factsOf(staged.meta) || readIdentity(instance, home, build)?.key !== staged.meta.identity.key) return false;
    const index = indexMarkdown({ ...staged.meta, buildId: meta.buildId, discoveredAt: meta.discoveredAt });
    if (readFileSync(path.join(build.dir, "INDEX.md"), "utf8") !== index) return false;
    if (sqliteStatus().sqlite) {
      const db = IndexDb.open(build.dir);
      if (!db) return false;
      db.close();
    }
    return sameFiles(contentFiles(build.dir, RAW_DIR), staged.files);
  } catch {
    return false;
  }
}

/** The content hashes of the staged build; none when its files cannot be read back, which then publishes without a contentHash. */
function stagedFiles(dir: string): ContentFiles | undefined {
  try {
    return contentFiles(dir, RAW_DIR);
  } catch {
    return undefined;
  }
}

/**
 * What differs between the current build and the staged one; null without a current build, and for one that was masked by
 * another version, is of another instance, or whose files do not read or are not the ones it was published with
 * (`datasetHashes`): a row that damage took from it could hide a change.
 */
function changedFrom(
  instance: string,
  home: string | undefined,
  previous: Snapshot | undefined,
  staged: { dir: string; meta: KnowledgeMeta; files: ContentFiles | undefined },
): Changed | null {
  const before = previous && previous.id !== "legacy" ? readMeta(instance, home, previous) : undefined;
  if (!previous || !before || !staged.files || before.masking !== MASK_VERSION) return null;
  try {
    if (!sameInstance(lineageEntry(before), lineageEntry(staged.meta)) || !asPublished(previous.dir, before.datasetHashes)) return null;
    return changesBetween({ dir: previous.dir, files: contentFiles(previous.dir, RAW_DIR) }, { dir: staged.dir, files: staged.files });
  } catch {
    return null;
  }
}

/**
 * The lines builds.jsonl must have once `build` is current: its own, and those of the builds before it that are still on
 * disk, oldest first. appendLineage writes the missing ones, so a line that a crash or a full disk cost is made up for.
 */
function lineageOf(instance: string, home: string | undefined, build: Snapshot, meta: KnowledgeMeta): LineageEntry[] {
  const entries = [lineageEntry(meta, build.id)];
  for (let id = entries[0]?.previous; id && !entries.some((entry) => entry.id === id); id = entries[0]?.previous) {
    const before = findAcceptedBuild(instance, id, home);
    const known = before && readMeta(instance, home, before);
    if (!known) break;
    entries.unshift(lineageEntry(known, id));
  }
  return entries;
}

/** Best effort, after the build is current: a failure, or a lock lost meanwhile, is a notice and never undoes the publish. */
function recordLineage(instance: string, home: string | undefined, build: Snapshot, meta: KnowledgeMeta, hooks: WriteHooks): void {
  try {
    appendLineage(knowledgeDir(instance, home), lineageOf(instance, home, build, meta), hooks.fence);
  } catch (error) {
    const why = error instanceof LockLostError ? "the instance lock was lost" : errorCode(error);
    hooks.notice?.(`the line of build ${build.id} in ${LINEAGE_FILE} was not written (${why}): the next discover writes it`);
  }
}

const errorCode = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "write failed";
};

/** Records a read that the current build already holds: confirmed.json, and the build's line if it has none. */
function confirm(
  instance: string,
  home: string | undefined,
  current: { build: Snapshot; meta: KnowledgeMeta },
  read: KnowledgeMeta,
  hooks: WriteHooks,
): KnowledgeMeta {
  const { build, meta } = current;
  const root = knowledgeDir(instance, home);
  let confirmed = readConfirmed(root, build.id);
  if (read.refresh) {
    try {
      confirmed = writeConfirmed(root, build.id, read.discoveredAt, read.refresh);
    } catch (error) {
      hooks.notice?.(
        `nothing changed, but ${CONFIRMED_FILE} was not written (${errorCode(error)}): nextFullReadAt still counts from the full read recorded before, and the next refresh reads again what this one did`,
      );
    }
  }
  recordLineage(instance, home, build, meta, hooks);
  return { ...withConfirmed(meta, confirmed), durationMs: read.durationMs };
}

function writeBuild(
  instance: string,
  host: string,
  source: KnowledgeSource,
  durationMs: number,
  home: string | undefined,
  hooks: WriteHooks,
  keepUnchanged: boolean,
): WrittenKnowledge {
  const root = knowledgeDir(instance, home);
  const builds = path.join(root, BUILDS_DIR);
  const created = [root, builds].filter((dir) => !existsSync(dir));
  mkdirSync(builds, { recursive: true, mode: 0o700 });
  // Named before its id is known (the id hashes the files); prune() clears leftovers.
  const staging = path.join(builds, `pending.staging-${process.pid}`);
  let dir: string | undefined;
  let previous: Snapshot | undefined;
  let id = "";
  let meta: KnowledgeMeta;
  try {
    rmSync(staging, RM);
    mkdirSync(staging, { recursive: true, mode: 0o700 });
    const { counts, hashes, tableNames } = writeFiles(source, staging, host);
    if (source.raw) {
      mkdirSync(path.join(staging, RAW_DIR), { mode: 0o700 });
      for (const [name, file] of Object.entries(source.raw)) copyFileSync(file, path.join(staging, RAW_DIR, `${name}.tsv`));
    }
    const { info } = source;
    const violations = invariantViolations(info, counts, tableNames);
    if (violations.length) throw new ExtractError(`the extracted knowledge is implausible: ${violations.join("; ")}`);
    const files = stagedFiles(staging);
    const discoveredAt = (hooks.now?.() ?? new Date()).toISOString();
    previous = currentBuild(instance, home);
    const identity = buildIdentity({ profile: instance, host, info, counts, now: discoveredAt, previous: readIdentity(instance, home, previous) });
    const names = Object.keys(hashes).sort();
    meta = {
      format: FORMAT_VERSION,
      buildId: "",
      instance,
      host,
      discoveredAt,
      durationMs,
      platformBuild: info.build,
      release: releaseOf(info.build, info.war),
      identity: { key: identity.key, instanceName: info.instanceName, ...(info.instanceId ? { instanceId: info.instanceId } : {}) },
      domainSeparated: typeof info.domainSeparated === "boolean" ? info.domainSeparated : null,
      domainScope: source.domainScope ?? "session",
      domainNames: source.domainNames === true,
      ...(source.domainScope === "all" && source.domainScopeReason ? { domainScopeReason: source.domainScopeReason } : {}),
      info,
      counts,
      datasetHashes: Object.fromEntries(names.map((name) => [name, hashes[name] ?? ""])),
      ...(files ? { contentHash: contentHash(files, source.specs ?? {}, MASK_VERSION) } : {}),
      masking: MASK_VERSION,
      maskedPersons: source.maskedPersons === true,
      ...(source.refresh ? { refresh: source.refresh } : {}),
      warnings: source.warnings,
    };
    const before = keepUnchanged && previous ? readMeta(instance, home, previous) : undefined;
    if (previous && before && files && alreadyCurrent(instance, home, { build: previous, meta: before }, { meta, files })) {
      hooks.fence?.();
      const { reason } = sqliteStatus();
      if (reason !== undefined) hooks.notice?.(indexNotice(reason));
      try {
        rmSync(staging, RM);
      } catch {
        /* an open handle (Windows): purgeOtherMasking or prune removes it later */
      }
      return { build: previous, meta: confirm(instance, home, { build: previous, meta: before }, meta, hooks), published: false };
    }
    // Optional and derived from the TSVs: without it, readers use the TSV files.
    const indexed = writeIndexDb(staging);
    if (!indexed.ok) hooks.notice?.(indexNotice(indexed.reason));
    meta.lineage = {
      previous: previous && previous.id !== "legacy" ? previous.id : null,
      changed: changedFrom(instance, home, previous, { dir: staging, meta, files }),
    };
    // The id hashes the build's content (meta includes each file's sha256); meta.json then records it.
    const content = JSON.stringify(meta);
    id = buildId(discoveredAt, sha256(content));
    for (let n = 1; existsSync(path.join(builds, id)) || id === previous?.id; n++) id = buildId(discoveredAt, sha256(content, id, String(n)));
    meta.buildId = id;
    writeFileSync(path.join(staging, "INDEX.md"), indexMarkdown(meta), { mode: 0o600 });
    // Inside the build, so it is published atomically with the build by current.txt.
    writeFileSync(path.join(staging, IDENTITY_FILE), `${JSON.stringify(identity, null, 2)}\n`, { mode: 0o600 });
    writeFileSync(path.join(staging, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`, { mode: 0o600 });
    const target = path.join(builds, id);
    retryFs(() => renameSync(staging, target));
    dir = target;
    hooks.beforePublish?.(id);
    publish(root, id);
  } catch (error) {
    for (const leftover of dir ? [staging, dir] : [staging]) {
      try {
        rmSync(leftover, RM);
      } catch {
        /* an unpublished build is pruned by the next discover */
      }
    }
    // A first build that failed leaves no empty folders behind.
    for (const folder of created.reverse()) {
      try {
        rmdirSync(folder);
      } catch {
        /* not empty: something else lives there */
      }
    }
    throw error;
  }
  const build = { id, dir: path.join(builds, id) };
  // Before prune, so that a build never goes without its line if the line could be written.
  recordLineage(instance, home, build, meta, hooks);
  // The build before stays for readers in flight, also one of an older masking version (B-250): the first asking
  // command deletes that one once it has been replaced for an hour (purgeReplacedBuilds, FIX-032), else this rotation.
  prune(root, previous && previous.id !== "legacy" ? [id, previous.id] : [id]);
  // A fresh build matches the instance it was just read from; the next run re-checks it.
  try {
    rmSync(path.join(root, STALE_FILE), RM);
  } catch {
    /* an open handle (Windows); the next run rewrites or removes it */
  }
  return { build, meta, published: true };
}
