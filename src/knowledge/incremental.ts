// Incremental refresh (B-802; DESIGN-REVIEW P8, reviews/01 ARCH-12): `discover --incremental`
// reads the rows updated since the current build and merges them into that build's raw rows
// (builds/<id>/raw/), and the code metadata in full (CODE_METADATA, below). The result is a new
// complete build, the one a full discover of the instance would give but for changes that no
// time and no row count shows. Every build records each dataset's watermark: its row count and
// latest sys_updated_on when it was read.
//
// sys_updated_on misses what plugin and store-app loads and most deletions do (ARCH-12), so
// the refresh falls back to a full discover when:
// - the current build was masked by another masking version (B-250): no row keeps older masking;
// - the current build has an older knowledge format (B-329): format 1 now, and 2 once a format 3 ships;
// - the instance's build tag, name or id (a clone or reset), or its domain separation changed;
// - only one of the instance and the current build reports an instance_name or instance_id
//   (FIX-021): nothing then shows that the build is of this instance;
// - the store applications (sys_scope rows of class sys_store_app) or the active plugins changed:
//   both are read in full every time, and loads bring records with package timestamps. A custom
//   application's version comes with its own edits, so it reads nothing in full (B-329);
// - the last full discover is older than the full re-read interval, which bounds silent drift.
// Such a refresh reads everything in the same discover, until it stops for the consent a full
// discover asks for (OD-33 Q2). A merged dataset that has another row count on the instance than
// after the merge (rows were deleted or came with older timestamps), or that could not be counted,
// is read again in full in the same discover, and no other dataset (B-329, OD-44 Q6:
// `refresh.fallback`). An optional dataset whose read fails keeps the base build's rows and
// watermark, so the next refresh reads its changes (B-329).
// The CODE_METADATA datasets (B-328), and datasets without a sys_id column or read in every
// domain, are read in full every time, and their rows replace the build's. The
// domain scope (B-340) is part of a dataset's spec hash, so a switch between the session's
// domains and every domain re-reads the domain-scoped datasets in full,
// and so does a session whose domain is unknown.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { MASK_VERSION } from "../mask/index.js";
import { lastFullAt } from "./identity.js";
import { GLIDE_DATE_TIME, type DatasetSpec, type InstanceInfo, type SysIdOrder } from "./extract.js";
import { readLines, unescapeTsv, type Staging } from "./staging.js";
import { FORMAT_VERSION, RAW_DIR, type KnowledgeMeta, type RefreshMeta, type Snapshot, type Watermark } from "./store.js";

/** Read in full by every refresh; a change means an application or plugin load, so everything is read again. */
export const GUARD_DATASETS: Readonly<Record<string, string>> = {
  scopes: "the store applications (sys_scope rows of class sys_store_app) changed",
  plugins: "the active plugins changed",
};
/** The class of a store application's sys_scope row: only these rows of `scopes` guard a refresh (B-329). */
const STORE_APP = "sys_store_app";
/**
 * Read in full by every refresh (OD-33 Q1-C), since a commit, an import or a load may keep older update times: the interim
 * net until the commit guard (B-333) and the fingerprints (B-319) ship. A deleted row is gone without a full discover.
 */
export const CODE_METADATA: readonly string[] = ["business_rules", "script_includes", "client_scripts", "ui_actions", "flows", "flow_triggers"];
const CODE_METADATA_REASON = "code metadata is read in full until the commit guard and the fingerprints ship";
/** Rows updated up to this long before the previous watermark are read again (clock skew between nodes). */
export const OVERLAP_SECONDS = 300;
const DAY_MS = 24 * 60 * 60_000;

const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/**
 * The hash of a dataset's spec, without `since`, and of the masking version (B-250): raw rows
 * merge only into rows read and masked the same way.
 */
export function specHash(spec: DatasetSpec): string {
  const { since: _since, ...rest } = spec;
  return sha256(JSON.stringify({ ...rest, masking: MASK_VERSION })).slice(0, 16);
}

/** The raw rows of dataset `file` in a build. */
export const rawRows = (build: Snapshot, file: string): string => path.join(build.dir, RAW_DIR, `${file}.tsv`);

/** `updated` minus OVERLAP_SECONDS, in the same `YYYY-MM-DD HH:MM:SS` UTC form. */
export function sinceOf(updated: string): string {
  const at = Date.parse(`${updated.replace(" ", "T")}Z`) - OVERLAP_SECONDS * 1000;
  return new Date(at)
    .toISOString()
    .replace("T", " ")
    .replace(/\.\d+Z$/, "");
}

export interface IncrementalPlan {
  base: Snapshot;
  meta: KnowledgeMeta;
  /** Datasets read from a point in time, by file; the others are read in full. */
  since: Record<string, string>;
}

export interface PlanInput {
  base: Snapshot | undefined;
  meta: KnowledgeMeta | undefined;
  host: string;
  info: InstanceInfo;
  specs: DatasetSpec[];
  now: number;
  /** The full re-read interval (AI4SNOW_KB_FULL_EVERY_DAYS): an older full discover is not built on. */
  fullEveryDays: number;
}

const differs = (now: string, before: string | undefined): boolean => Boolean(now && before && now.trim().toLowerCase() !== before.trim().toLowerCase());

/** The incremental refresh of the current build, or why a full discover is needed. */
export function planIncremental({ base, meta, host, info, specs, now, fullEveryDays }: PlanInput): IncrementalPlan | { reason: string } {
  if (!base || !meta) return { reason: "there is no knowledge to refresh yet" };
  const refresh = meta.refresh;
  if (base.id === "legacy" || !refresh) return { reason: "the current build keeps no rows to merge into (built by an older version)" };
  if (meta.format < FORMAT_VERSION) return { reason: `the current build has an older knowledge format (format ${meta.format}, now ${FORMAT_VERSION})` };
  if (meta.host.toLowerCase() !== host.toLowerCase()) return { reason: `the current build is of host ${meta.host}` };
  if (meta.masking !== MASK_VERSION) {
    const older = meta.masking === undefined || meta.masking < MASK_VERSION;
    return {
      reason: `the current build was masked by ${older ? `an older version (masking ${meta.masking ?? 1}, now ${MASK_VERSION})` : `a newer ai-4-snow (masking ${meta.masking}, this one has ${MASK_VERSION})`}: every row is read and masked again`,
    };
  }
  if (meta.platformBuild !== info.build) return { reason: `the instance build changed (${meta.platformBuild} → ${info.build})` };
  const built = { instance_name: meta.identity?.instanceName ?? "", instance_id: meta.identity?.instanceId ?? "" };
  if (differs(info.instanceName, built.instance_name) || differs(info.instanceId, built.instance_id)) {
    return { reason: "the instance name or id changed since the current build (a clone or reset is suspected)" };
  }
  // FIX-021, as for a resumed discover: a value known on one side only shows nothing.
  for (const [name, live] of [
    ["instance_name", info.instanceName],
    ["instance_id", info.instanceId],
  ] as const) {
    if (!live !== !built[name]) return { reason: `the current build cannot be matched with the instance: only one of them reports an ${name}` };
  }
  if ((meta.domainSeparated ?? null) !== info.domainSeparated) return { reason: "domain separation changed since the current build" };
  const fullAt = lastFullAt(meta);
  if (!Number.isNaN(fullAt) && now - fullAt > fullEveryDays * DAY_MS) {
    return { reason: `the last full discover was ${Math.floor((now - fullAt) / DAY_MS)} days ago (limit ${fullEveryDays}, AI4SNOW_KB_FULL_EVERY_DAYS)` };
  }
  const since: Record<string, string> = {};
  for (const spec of specs) {
    if (Object.hasOwn(GUARD_DATASETS, spec.file) || spec.domains === "all" || !spec.fields.includes("sys_id")) continue;
    if (CODE_METADATA.includes(spec.file)) continue;
    // The session's domain could not be read: nothing shows that the base's rows are of the same one.
    if (spec.sessionDomain === "") continue;
    const mark = Object.hasOwn(refresh.datasets, spec.file) ? refresh.datasets[spec.file] : undefined;
    if (!mark || mark.spec !== specHash(spec) || !GLIDE_DATE_TIME.test(mark.updated) || !existsSync(rawRows(base, spec.file))) continue;
    since[spec.file] = sinceOf(mark.updated);
  }
  if (!Object.keys(since).length) return { reason: "no dataset of the current build records when it was last updated" };
  return { base, meta, since };
}

/** The specs to read for `plan`: the datasets it reads from a point in time carry `since`. */
export function incrementalSpecs(specs: DatasetSpec[], plan: IncrementalPlan): DatasetSpec[] {
  return specs.map((spec) => (Object.hasOwn(plan.since, spec.file) ? { ...spec, since: plan.since[spec.file] as string } : spec));
}

/** A dataset that an incremental refresh read in full, by design (readInFull) or because its rows diverged (fallback), and why. */
export interface FullRead {
  dataset: string;
  reason: string;
}

/** The CODE_METADATA datasets that a refresh read; one that the instance does not have is not listed. */
export function codeMetadataRead(staging: Staging, specs: DatasetSpec[]): FullRead[] {
  return specs
    .filter(({ file }) => CODE_METADATA.includes(file) && !staging.state(file)?.skipped)
    .map(({ file }) => ({ dataset: file, reason: CODE_METADATA_REASON }));
}

/**
 * sha256 of a raw rows file's lines in code-point order, of the lines `keep` takes when given ("" for no file): row
 * order does not matter.
 */
function linesHash(file: string | undefined, keep: (line: string) => boolean = () => true): string {
  if (file === undefined || !existsSync(file)) return "";
  const lines = [...readLines(file)].filter((line) => line && keep(line)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return sha256(lines.join("\n"));
}

/** The rows of a guard that its comparison takes: of the applications, the store applications only (B-329); of the plugins, all. */
function guardRows(spec: DatasetSpec): ((line: string) => boolean) | undefined {
  const at = spec.file === "scopes" ? spec.fields.indexOf("sys_class_name") : -1;
  return at < 0 ? undefined : (line) => unescapeTsv(line.split("\t", at + 1)[at] ?? "") === STORE_APP;
}

/**
 * Checks the guards and merges each dataset read from a point in time into the base build's raw rows. Returns the
 * number of changed rows read into the datasets that merged, and the datasets whose merged rows do not match the
 * instance's count, or could not be counted, with why: they are to be read again in full (B-329). Or why the refresh
 * must read everything.
 */
export function mergeIncremental(
  staging: Staging,
  specs: DatasetSpec[],
  plan: IncrementalPlan,
): { changed: number; diverged: FullRead[] } | { reason: string } {
  for (const [file, reason] of Object.entries(GUARD_DATASETS)) {
    const spec = specs.find((found) => found.file === file);
    if (!spec) continue;
    const before = rawRows(plan.base, file);
    // Only rows of the same columns can be told apart by one: rows read with another spec, or with none recorded, count
    // whole, as before B-329.
    const mark = plan.meta.refresh && Object.hasOwn(plan.meta.refresh.datasets, file) ? plan.meta.refresh.datasets[file] : undefined;
    const keep = mark?.spec === specHash(spec) ? guardRows(spec) : undefined;
    if (linesHash(staging.rawFile(file), keep) !== linesHash(existsSync(before) ? before : undefined, keep)) {
      return { reason: mark && mark.spec !== specHash(spec) ? `${reason}, or the current build read them in another way` : reason };
    }
  }
  let changed = 0;
  const diverged: FullRead[] = [];
  for (const spec of specs) {
    if (spec.since === undefined) continue;
    const state = staging.state(spec.file);
    if (!state || state.skipped) continue;
    if (state.count === undefined) {
      diverged.push({ dataset: spec.file, reason: "its rows could not be counted, so the merge could not be checked" });
      continue;
    }
    const known = plan.meta.refresh?.orders?.[spec.file];
    if (state.order && known && state.order !== known) {
      diverged.push({ dataset: spec.file, reason: CHANGED_ORDER });
      continue;
    }
    const merged = staging.merge(spec.file, rawRows(plan.base, spec.file), spec.fields.indexOf("sys_id"), state.order ?? known);
    if (merged.ambiguous) {
      // FIX-259: no page fixed how the instance orders this dataset's sys_ids, and the two orders place the changed rows
      // differently: read in full, the rows come in the instance's own order.
      diverged.push({ dataset: spec.file, reason: UNKNOWN_ORDER });
      continue;
    }
    if (merged.rows !== state.count) {
      diverged.push({
        dataset: spec.file,
        reason: `diverged: ${state.count} rows on the instance, ${merged.rows} after merging the changed ones; rows were deleted, or loaded with older timestamps`,
      });
      continue;
    }
    changed += state.rows;
  }
  return { changed, diverged };
}

/** Why a dataset is read again in full when its sys_ids' order is not known and decides where a changed row goes (FIX-259). */
export const UNKNOWN_ORDER =
  "unknown order: no page showed whether the instance orders its sys_ids by code or without regard to case, and the two place the changed rows differently";
/** Why a dataset is read again in full when a page shows its sys_ids in another order than the base build's (FIX-259). */
export const CHANGED_ORDER = "changed order: a page shows the instance's sys_ids in another order than the build this refresh starts from";

/**
 * The optional datasets whose read failed in an incremental refresh keep the base build's rows and watermark (B-329),
 * so the next refresh reads their changes from there. Not a guard (one that cannot be read reads everything), nor a
 * table that is gone (its rows go, as in a full discover), nor a dataset read again after its rows diverged (the base's
 * are known to differ), nor one read in a session domain that could not be read (nothing shows that the base's rows
 * are of the same one, as planIncremental says), and only rows read with the same spec. Nothing is carried from a
 * checkpoint staged before B-329, whose skips do not tell a table that is gone. Returns the datasets carried and why
 * their read failed.
 */
export function carryFailed(staging: Staging, specs: DatasetSpec[], plan: IncrementalPlan): FullRead[] {
  const carried: FullRead[] = [];
  if (!staging.marksMissing()) return carried;
  const refilled = new Set(staging.fallbacks().map(({ dataset }) => dataset));
  for (const spec of specs) {
    const state = staging.state(spec.file);
    if (!spec.optional || state?.skipped === undefined || state.missing || refilled.has(spec.file) || Object.hasOwn(GUARD_DATASETS, spec.file)) continue;
    if (spec.sessionDomain === "") continue;
    const marks = plan.meta.refresh?.datasets;
    const mark = marks && Object.hasOwn(marks, spec.file) ? marks[spec.file] : undefined;
    const raw = rawRows(plan.base, spec.file);
    if (!mark || mark.spec !== specHash(spec) || !existsSync(raw)) continue;
    staging.carry(spec.file, raw, mark);
    carried.push({ dataset: spec.file, reason: state.skipped });
  }
  return carried;
}

/** The warning for a dataset carried from build `base` (carryFailed): it stands for the warning of its skip. */
export const carriedWarning = (dataset: string, reason: string, base: string): string =>
  `${dataset} skipped: ${reason}; its rows from build ${base} are kept, and the next refresh reads what changed since then`;

/**
 * A warning for each dataset read in full with fewer rows than its first page counted (B-328). A merged one has the count
 * check of mergeIncremental instead, which does not see a changed row that the read missed: the total stays the same. The
 * count cannot tell a row deleted during the read from one that was not read.
 */
export function shortReads(staging: Staging, specs: DatasetSpec[]): string[] {
  const warnings: string[] = [];
  for (const spec of specs) {
    const state = staging.state(spec.file);
    if (spec.since !== undefined || state?.count === undefined || state.rows >= state.count) continue;
    const next = CODE_METADATA.includes(spec.file) ? "the next refresh reads it again" : "a plain discover reads it again";
    warnings.push(
      `${spec.file}: ${state.rows} rows were read, but the instance counted ${state.count} at the first page: rows were deleted during the read, or the read is incomplete; ${next}`,
    );
  }
  return warnings;
}

/** The watermark of every dataset staged with a row count and, unless it is empty, a latest update; a carried one keeps the base build's. */
export function watermarks(staging: Staging, specs: DatasetSpec[]): Record<string, Watermark> {
  const marks: Record<string, Watermark> = {};
  for (const spec of specs) {
    const carried = staging.carriedMark(spec.file);
    if (carried) {
      marks[spec.file] = carried;
      continue;
    }
    const state = staging.state(spec.file);
    if (!state || state.skipped || state.count === undefined) continue;
    const updated = state.updated ?? "";
    if (!updated && state.count > 0) continue;
    marks[spec.file] = { count: state.count, updated, spec: specHash(spec) };
  }
  return marks;
}

/** The raw rows files of the staged datasets, to keep in the new build. */
export function rawFiles(staging: Staging, specs: DatasetSpec[]): Record<string, string> {
  const files: Record<string, string> = {};
  for (const spec of specs) {
    const file = staging.rawFile(spec.file);
    if (file !== undefined) files[spec.file] = file;
  }
  return files;
}

/**
 * The spec hash of every staged dataset but the skipped ones, and of the carried ones (B-330, B-329): a build that lacks
 * one never holds what one with no rows does.
 */
export function readSpecs(staging: Staging, specs: DatasetSpec[]): Record<string, string> {
  const held = ({ file }: DatasetSpec): boolean =>
    staging.carriedMark(file) !== undefined || (staging.state(file) !== undefined && staging.state(file)?.skipped === undefined);
  return Object.fromEntries(specs.filter(held).map((spec) => [spec.file, specHash(spec)]));
}

/** The refresh record of a new build. */
export function refreshMeta(staging: Staging, specs: DatasetSpec[], plan: IncrementalPlan | undefined): RefreshMeta {
  const datasets = watermarks(staging, specs);
  const orders = sysIdOrders(staging, specs, plan);
  const known = Object.keys(orders).length ? { orders } : {};
  if (!plan) return { mode: "full", datasets, ...known };
  const fallback = staging.fallbacks();
  return {
    mode: "incremental",
    base: plan.base.id,
    fullAt: plan.meta.refresh?.fullAt ?? plan.meta.discoveredAt,
    datasets,
    ...known,
    ...(fallback.length ? { fallback } : {}),
  };
}

/** How the instance orders each dataset's sys_ids (FIX-259): as a page of this read showed it, else as the base build recorded it. */
function sysIdOrders(staging: Staging, specs: DatasetSpec[], plan: IncrementalPlan | undefined): Record<string, SysIdOrder> {
  const orders: Record<string, SysIdOrder> = {};
  for (const { file } of specs) {
    const order = staging.state(file)?.order ?? plan?.meta.refresh?.orders?.[file];
    if (order) orders[file] = order;
  }
  return orders;
}
