// What the knowledge root keeps about the builds, beside them (B-330):
//   builds.jsonl     one line per published build, oldest first; it outlives the builds that prune deletes
//   confirmed.json   the last discover that found the current build unchanged: when, the last full read it counts from,
//                    and the watermarks it read; one about another build than the current one is never read
// Both are written by the discover that holds the instance's lock. A build's line is made from its own meta.json, after
// current.txt names the build and before prune deletes an older one: a discover that died in between leaves a current
// build without a line, and the next discover appends it. An id that has a line never gets another. A reader skips a line
// it cannot read (a torn one, a newer version's), and a build without a line is known by its meta.json while it is there.
//
// A line holds no value of the instance but its identity and the names of datasets and tables. It is append-only but for
// one thing: a discover drops the names from the lines of builds that an older masking version masked (OD-36).

import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import path from "node:path";
import { appendLine } from "../fs/append.js";
import { writeFileAtomic } from "../fs/atomic.js";
import { NOFOLLOW, NONBLOCK } from "../fs/ops.js";
import { instanceKey } from "../identity.js";
import { TABLE_NAME, type Changed } from "./content.js";
import { GLIDE_DATE_TIME, SYS_ID_ORDERS, type SysIdOrder } from "./extract.js";
import { readRegular } from "./regular.js";
import type { KnowledgeMeta, RefreshMeta, Watermark } from "./store.js";

export const LINEAGE_FILE = "builds.jsonl";
export const CONFIRMED_FILE = "confirmed.json";
const LINEAGE_VERSION = 1;
/** At most this much of builds.jsonl is read, from its end: over a thousand of the longest lines a build gets. */
const READ_MAX = 16 * 1024 * 1024;

/** One line of builds.jsonl. */
export interface LineageEntry {
  v: number;
  id: string;
  /** The build that was current before; null for the first one, and where it is not known. */
  previous: string | null;
  /** discoveredAt, by this machine's clock. */
  at: string;
  /** The instance's clock when the discover began, UTC; absent when it was not read. */
  clock?: string;
  mode?: "full" | "incremental";
  base?: string;
  key: string;
  host: string;
  instanceName?: string;
  instanceId?: string;
  /** Absent for a build from before B-330. */
  contentHash?: string;
  masking: number;
  /** What differs from `previous`; null when there is none, or nothing to tell it by. */
  changed: Changed | null;
}

const keyOf = (host: string): string => {
  try {
    return instanceKey(host);
  } catch {
    return "";
  }
};

/** A build's line, from its meta.json; `id` names the build's folder. A file that a person edited may lack the host: the key is "" then. */
export function lineageEntry(meta: KnowledgeMeta, id: string = meta.buildId): LineageEntry {
  const host = typeof meta.host === "string" ? meta.host.toLowerCase() : "";
  const { instanceName, instanceId } = meta.identity ?? {};
  const clock = meta.info.clock;
  return {
    v: LINEAGE_VERSION,
    id,
    previous: meta.lineage?.previous ?? null,
    at: meta.discoveredAt,
    ...(clock && GLIDE_DATE_TIME.test(clock) ? { clock } : {}),
    ...(meta.refresh ? { mode: meta.refresh.mode } : {}),
    ...(meta.refresh?.base ? { base: meta.refresh.base } : {}),
    key: meta.identity?.key ?? keyOf(host),
    host,
    ...(instanceName ? { instanceName } : {}),
    ...(instanceId ? { instanceId } : {}),
    ...(meta.contentHash ? { contentHash: meta.contentHash } : {}),
    masking: meta.masking ?? 1,
    changed: meta.lineage?.changed ?? null,
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === "string";
const optional = (value: unknown): boolean => value === undefined || isString(value);
const names = (value: unknown): value is string[] => Array.isArray(value) && value.every((name) => isString(name) && TABLE_NAME.test(name));

function isChanged(value: unknown): value is Changed {
  return isRecord(value) && names(value.datasets) && names(value.tables) && Number.isInteger(value.more) && (value.more as number) >= 0;
}

function parseEntry(line: string): LineageEntry | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isRecord(value) || value.v !== LINEAGE_VERSION) return undefined;
  const { id, previous, at, key, host, masking, changed } = value;
  if (!isString(id) || !isString(at) || !isString(key) || !isString(host) || typeof masking !== "number") return undefined;
  if (!(previous === null || isString(previous)) || !(changed === null || isChanged(changed))) return undefined;
  if (![value.clock, value.mode, value.base, value.instanceName, value.instanceId, value.contentHash].every(optional)) return undefined;
  return value as unknown as LineageEntry;
}

/** The text of builds.jsonl, its last READ_MAX bytes at most; undefined without a regular file that can be read. */
function readText(root: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path.join(root, LINEAGE_FILE), constants.O_RDONLY | NOFOLLOW | NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile()) return undefined;
    const start = Math.max(0, stat.size - READ_MAX);
    const bytes = Buffer.alloc(stat.size - start);
    let length = 0;
    for (let read = 1; length < bytes.length && read > 0; length += read) read = readSync(fd, bytes, length, bytes.length - length, start + length);
    // Where the file is cut, its first line is half a line: it does not parse, and is skipped as a torn one.
    return bytes.toString("utf8", 0, length);
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The published builds of a knowledge root, oldest first; a line that does not read is skipped, and of an id listed twice the first line counts. */
export function readLineage(root: string): LineageEntry[] {
  const entries = new Map<string, LineageEntry>();
  for (const line of (readText(root) ?? "").split("\n")) {
    const entry = line && parseEntry(line);
    if (entry && !entries.has(entry.id)) entries.set(entry.id, entry);
  }
  return [...entries.values()];
}

/**
 * Appends the entries whose id has no line yet, in the given order. `fence` runs before each write; what it throws, or a
 * failed write, stops there. A torn last line is ended first, so the line after it is whole.
 */
export function appendLineage(root: string, entries: readonly LineageEntry[], fence: () => void = () => undefined): void {
  const listed = new Set(readLineage(root).map(({ id }) => id));
  const missing = entries.filter(({ id }) => !listed.has(id));
  if (!missing.length) return;
  const file = path.join(root, LINEAGE_FILE);
  const options = { root: path.dirname(path.dirname(root)) };
  const text = readText(root);
  if (text && !text.endsWith("\n")) {
    fence();
    appendLine(file, "", options);
  }
  for (const entry of missing) {
    fence();
    appendLine(file, JSON.stringify(entry), options);
  }
}

/** Drops the names of datasets and tables from the lines of builds that a masking version older than `masking` masked. */
export function dropOlderNames(root: string, masking: number, fence: () => void = () => undefined): void {
  const entries = readLineage(root);
  if (!entries.some((entry) => entry.masking < masking && entry.changed)) return;
  const lines = entries.map((entry) => `${JSON.stringify(entry.masking < masking ? { ...entry, changed: null } : entry)}\n`);
  fence();
  writeFileAtomic(path.join(root, LINEAGE_FILE), lines.join(""), { root: path.dirname(path.dirname(root)) });
}

/** By String(): a meta.json that a person edited may hold anything there. */
const same = (a: string | undefined, b: string | undefined): boolean =>
  String(a ?? "")
    .trim()
    .toLowerCase() ===
  String(b ?? "")
    .trim()
    .toLowerCase();

/**
 * Two builds are of one instance: the same key, and the same instance_name and instance_id. A value that only one of them
 * has shows nothing, so they are not (FIX-021's rule); one that neither has says nothing against it.
 */
export function sameInstance(a: LineageEntry, b: LineageEntry): boolean {
  return a.key !== "" && a.key === b.key && same(a.instanceName, b.instanceName) && same(a.instanceId, b.instanceId);
}

/** What changed from one build to a later one: false for nothing, "unknown" when the lines between them do not tell. */
export type ChangedSince = false | "unknown" | { datasets: string[]; tables: string[]; moreTables?: true };

/** Follows `previous` from `current` back to `from` and joins what each build changed. A table that changed back counts as changed. */
export function changesSince(entries: readonly LineageEntry[], from: LineageEntry, current: LineageEntry): ChangedSince {
  if (from.contentHash && from.contentHash === current.contentHash) return false;
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const [datasets, tables] = [new Set<string>(), new Set<string>()];
  let more = false;
  for (let entry: LineageEntry | undefined = current, steps = 0; entry?.id !== from.id; steps++) {
    if (!entry?.changed || !entry.previous || steps > entries.length) return "unknown";
    entry.changed.datasets.forEach((name) => datasets.add(name));
    entry.changed.tables.forEach((name) => tables.add(name));
    more ||= entry.changed.more > 0;
    entry = byId.get(entry.previous);
  }
  return { datasets: [...datasets].sort(), tables: [...tables].sort(), ...(more ? { moreTables: true } : {}) };
}

/** confirmed.json: the last discover that read the instance and found nothing to publish. */
export interface Confirmed {
  format: 1;
  /** The build it found unchanged; the file says nothing about any other. */
  build: string;
  at: string;
  mode: "full" | "incremental";
  /** The last full read: this one, or the one its refreshes started from. */
  fullAt: string;
  datasets: Record<string, Watermark>;
  /** How the instance orders each dataset's sys_ids, where a page showed it (FIX-259); absent before, or without one. */
  orders?: Record<string, SysIdOrder>;
}

/** What confirmed.json says about build `id`; undefined when it is about another build or cannot be read. */
export function readConfirmed(root: string, id: string): Confirmed | undefined {
  let value: unknown;
  try {
    value = JSON.parse(readRegular(path.join(root, CONFIRMED_FILE)));
  } catch {
    return undefined;
  }
  if (!isRecord(value) || value.format !== 1 || value.build !== id || !isRecord(value.datasets)) return undefined;
  if (![value.at, value.fullAt].every((at) => isString(at) && !Number.isNaN(Date.parse(at)))) return undefined;
  if (value.mode !== "full" && value.mode !== "incremental") return undefined;
  const marks = Object.values(value.datasets);
  if (!marks.every((mark) => isRecord(mark) && typeof mark.count === "number" && isString(mark.updated) && isString(mark.spec))) return undefined;
  // Orders it cannot read are left out: a refresh then merges as if no page had shown them.
  const { orders, ...rest } = value;
  const known = isRecord(orders) && Object.values(orders).every((order) => SYS_ID_ORDERS.includes(order as SysIdOrder));
  return { ...rest, ...(known ? { orders } : {}) } as unknown as Confirmed;
}

export function writeConfirmed(root: string, build: string, at: string, refresh: RefreshMeta): Confirmed {
  const confirmed: Confirmed = {
    format: 1,
    build,
    at,
    mode: refresh.mode,
    fullAt: refresh.fullAt ?? at,
    datasets: refresh.datasets,
    ...(refresh.orders ? { orders: refresh.orders } : {}),
  };
  writeFileAtomic(path.join(root, CONFIRMED_FILE), `${JSON.stringify(confirmed, null, 2)}\n`, { root: path.dirname(path.dirname(root)) });
  return confirmed;
}

/**
 * A build's meta with the last full read and the watermarks of the discover that found it unchanged, and the sys_id orders
 * its pages showed beside the build's (FIX-259), so that a read which found an order and published nothing keeps it.
 */
export function withConfirmed(meta: KnowledgeMeta, confirmed: Confirmed | undefined): KnowledgeMeta {
  if (!confirmed || !meta.refresh) return meta;
  const orders = { ...meta.refresh.orders, ...confirmed.orders };
  return {
    ...meta,
    refresh: { ...meta.refresh, fullAt: confirmed.fullAt, datasets: confirmed.datasets, ...(Object.keys(orders).length ? { orders } : {}) },
  };
}
