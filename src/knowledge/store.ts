// Writes and reads the per-instance knowledge base:
//   <config>/knowledge/<instance>/
//     current.txt            build_id of the current build (written atomically: temp + rename)
//     lock                   {pid, host, startedAt} while a discover runs (src/lock.ts)
//     builds/<build_id>/     one immutable build; the current one and the one before it are kept
//       meta.json, instance.json (identity: src/knowledge/identity.ts), INDEX.md, scopes.tsv,
//       tables.tsv, fields.tsv, choices.tsv, relations.tsv, script_includes.tsv,
//       business_rules.tsv, client_scripts.tsv, ui_actions.tsv, rest_apis.tsv, flows.tsv,
//       relationships.tsv, plugins.tsv
// A build is written into a staging folder, renamed into builds/, and only then published by
// replacing current.txt, so readers always see a complete build (no symlinks; Windows-safe).
// The flat layout of older versions (files directly in <instance>/) moves into a build on
// first read.
// TSV with a header row; tabs, newlines and backslashes inside values are escaped.

import { createHash } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import { dataHome } from "../config.js";
import { retryFs } from "../lock.js";
import { ExtractError, type Extracted, type InstanceInfo } from "./extract.js";
import { buildIdentity, IDENTITY_FILE, parseIdentity, type InstanceIdentity } from "./identity.js";

export const FORMAT_VERSION = 1;
/** Every real instance has far more tables than this; fewer means a broken extraction. */
export const MIN_TABLES = 100;
export const REQUIRED_TABLES = ["sys_user", "task"];

export interface KnowledgeMeta {
  format: number;
  instance: string;
  host: string;
  discoveredAt: string;
  durationMs: number;
  info: InstanceInfo;
  counts: Record<string, number>;
  warnings: string[];
}

/** The instance's knowledge root (current.txt, lock, builds/); the files live in a build below it. */
export function knowledgeDir(instance: string, home: string = dataHome()): string {
  return path.join(home, "knowledge", instance);
}

export function lockFile(instance: string, home?: string): string {
  return path.join(knowledgeDir(instance, home), "lock");
}

export const CURRENT_FILE = "current.txt";
export const BUILDS_DIR = "builds";
const BUILD_ID = /^\d{8}T\d{6}Z-[0-9a-f]{6}$/;
const FLAT_FILE = /^(meta\.json|INDEX\.md|[a-z_]+\.tsv)$/;
/** Leftovers of a crashed writer (staging folders, pointer temp files) are removed after this. */
const LEFTOVER_AGE_MS = 60 * 60_000;
const RM = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 } as const;

/** One build of the knowledge base, resolved once per command. */
export interface Snapshot {
  /** build_id, or "legacy" for an old flat layout that could not be moved. */
  id: string;
  /** Folder holding meta.json and the TSV files. */
  dir: string;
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
    return readdirSync(path.join(root, BUILDS_DIR)).filter((name) => BUILD_ID.test(name)).sort();
  } catch {
    return [];
  }
}

/**
 * The current build: the one current.txt names, else the newest complete build, else the
 * old flat layout (moved into a build on this first read). Readers call this once and pass
 * the snapshot on, so one command never mixes two builds.
 */
export function currentBuild(instance: string, home?: string): Snapshot | undefined {
  const root = knowledgeDir(instance, home);
  const id = readPointer(root);
  if (id && complete(path.join(root, BUILDS_DIR, id))) return { id, dir: path.join(root, BUILDS_DIR, id) };
  const newest = listBuilds(root).reverse().find((name) => complete(path.join(root, BUILDS_DIR, name)));
  if (newest) return { id: newest, dir: path.join(root, BUILDS_DIR, newest) };
  if (complete(root)) return migrateFlat(root);
  return undefined;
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
    const files = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isFile() && FLAT_FILE.test(entry.name)).map((entry) => entry.name);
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

/** Best-effort: builds not in `keep` (the new current one and the one before it) and old leftovers go; errors (open handles) are ignored. */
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
  for (const name of entries) {
    const file = path.join(builds, name);
    if (BUILD_ID.test(name) ? !keep.includes(name) : name.includes(".staging-") && old(file)) remove(file);
  }
  for (const name of safeReaddir(root)) if (name.startsWith(`${CURRENT_FILE}.tmp-`) && old(path.join(root, name))) remove(path.join(root, name));
  // Staging folders of the flat layout's writer sat next to the instance folder.
  const parent = path.dirname(root);
  const prefix = `${path.basename(root)}.staging-`;
  for (const name of safeReaddir(parent)) if (name.startsWith(prefix) && old(path.join(parent, name))) remove(path.join(parent, name));
}

function safeReaddir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** Meta of the current build (or of `build`, resolved earlier in the same command). */
export function readMeta(instance: string, home?: string, build: Snapshot | undefined = currentBuild(instance, home)): KnowledgeMeta | undefined {
  if (!build) return undefined;
  const file = path.join(build.dir, "meta.json");
  if (!existsSync(file)) return undefined;
  try {
    const meta = JSON.parse(readFileSync(file, "utf8")) as KnowledgeMeta;
    return meta.format === FORMAT_VERSION && usableMeta(meta) ? meta : undefined;
  } catch {
    return undefined;
  }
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

export function escapeTsv(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r");
}

export function unescapeTsv(value: string): string {
  return value.replace(/\\(\\|t|n|r)/g, (_, c: string) => (c === "t" ? "\t" : c === "n" ? "\n" : c === "r" ? "\r" : "\\"));
}

export function toTsv(header: string[], rows: string[][]): string {
  return [header, ...rows].map((row) => row.map(escapeTsv).join("\t")).join("\n") + "\n";
}

export type Row = Record<string, string>;

/** Rows of one TSV file of the current build (or of `build`, resolved earlier in the same command). */
export function readTsv(instance: string, file: string, home?: string, build: Snapshot | undefined = currentBuild(instance, home)): Row[] {
  if (!build) return [];
  const full = path.join(build.dir, `${file}.tsv`);
  if (!existsSync(full)) return [];
  const lines = readFileSync(full, "utf8").split("\n").filter((line) => line.length > 0);
  const header = (lines.shift() ?? "").split("\t");
  return lines.map((line) => {
    const cells = line.split("\t");
    const row: Row = {};
    header.forEach((name, i) => (row[name] = unescapeTsv(cells[i] ?? "")));
    return row;
  });
}

const bool = (value: string | undefined): string => (value === "1" || value === "true" ? "true" : "false");

/** Turns raw extracted rows into the stored files (scope sys_ids → scope names, etc.). */
export function buildFiles(extracted: Extracted): Record<string, string> {
  const d = extracted.datasets;
  const scopeName = new Map<string, string>([["global", "global"]]);
  for (const [sysId = "", scope = ""] of d.scopes ?? []) scopeName.set(sysId, scope);
  const scopeOf = (sysId: string | undefined): string => scopeName.get(sysId ?? "") ?? (sysId || "");
  const tableName = new Map<string, string>();
  for (const [sysId = "", name = ""] of d.tables ?? []) tableName.set(sysId, name);

  const files: Record<string, string> = {};
  files.scopes = toTsv(
    ["sys_id", "scope", "name", "version", "vendor", "class", "js_level", "active"],
    (d.scopes ?? []).map((r) => [r[0] ?? "", r[1] ?? "", r[2] ?? "", r[3] ?? "", r[4] ?? "", r[5] ?? "", r[6] ?? "", bool(r[7])]),
  );
  files.tables = toTsv(
    ["name", "label", "parent", "scope", "extendable"],
    (d.tables ?? []).map((r) => [r[1] ?? "", r[2] ?? "", tableName.get(r[3] ?? "") ?? "", scopeOf(r[4]), bool(r[5])]),
  );
  const fieldRows = (d.fields ?? []).map((r) => [
    r[0] ?? "", r[1] ?? "", r[2] ?? "", r[3] ?? "", r[4] ?? "", r[5] ?? "",
    bool(r[6]), bool(r[7]), bool(r[8]), bool(r[9]), scopeOf(r[10]),
  ]);
  files.fields = toTsv(
    ["table", "field", "label", "type", "reference", "max_length", "mandatory", "read_only", "active", "display", "scope"],
    fieldRows,
  );
  files.relations = toTsv(
    ["table", "field", "type", "target"],
    fieldRows.filter((r) => r[4] && (r[3] === "reference" || r[3] === "glide_list")).map((r) => [r[0] ?? "", r[1] ?? "", r[3] ?? "", r[4] ?? ""]),
  );
  files.choices = toTsv(["table", "field", "value", "label", "sequence"], d.choices ?? []);

  const code: Array<[string, string[], number[]]> = [
    ["script_includes", ["sys_id", "api_name", "active", "client_callable", "access", "scope"], [2, 3]],
    ["business_rules", ["sys_id", "table", "name", "when", "order", "active", "insert", "update", "delete", "query", "scope"], [5, 6, 7, 8, 9]],
    ["client_scripts", ["sys_id", "table", "name", "type", "field", "ui_type", "active", "scope"], [6]],
    ["ui_actions", ["sys_id", "table", "name", "action_name", "active", "client", "form_button", "list_button", "scope"], [4, 5, 6, 7]],
    ["rest_apis", ["sys_id", "name", "base_uri", "active", "scope"], [3]],
    ["flows", ["sys_id", "name", "type", "status", "active", "scope"], [4]],
    ["relationships", ["sys_id", "name", "applies_to", "queries_from", "advanced", "scope"], [4]],
  ];
  for (const [file, header, boolColumns] of code) {
    const rows = d[file];
    if (!rows) continue;
    const scopeColumn = header.length - 1;
    files[file] = toTsv(
      header,
      rows.map((r) => r.map((v, i) => (i === scopeColumn ? scopeOf(v) : boolColumns.includes(i) ? bool(v) : v))),
    );
  }
  if (d.plugins) files.plugins = toTsv(["id", "name", "version"], d.plugins);
  return files;
}

function indexMarkdown(meta: KnowledgeMeta): string {
  const c = meta.counts;
  return `# Instance knowledge: ${meta.instance} (${meta.host})

Discovered ${meta.discoveredAt} by ${meta.info.discoveredBy} · build \`${meta.info.build}\`
Time zone ${meta.info.timeZone || "?"} · date format ${meta.info.dateFormat || "?"}

Metadata only (no business records). Refresh with \`ai-4-snow discover -i ${meta.instance}\`.

| File | Rows | Columns |
|---|---|---|
| tables.tsv | ${c.tables ?? 0} | name, label, parent, scope, extendable |
| fields.tsv | ${c.fields ?? 0} | table, field, label, type, reference, max_length, mandatory, read_only, active, display, scope |
| relations.tsv | ${c.relations ?? 0} | table, field, type (reference / glide_list), target |
| choices.tsv | ${c.choices ?? 0} | table, field, value, label, sequence |
| scopes.tsv | ${c.scopes ?? 0} | sys_id, scope, name, version, vendor, class, js_level, active |
| script_includes.tsv | ${c.script_includes ?? 0} | sys_id, api_name, active, client_callable, access, scope |
| business_rules.tsv | ${c.business_rules ?? 0} | sys_id, table, name, when, order, active, insert, update, delete, query, scope |
| client_scripts.tsv | ${c.client_scripts ?? 0} | sys_id, table, name, type, field, ui_type, active, scope |
| ui_actions.tsv | ${c.ui_actions ?? 0} | sys_id, table, name, action_name, active, client, form_button, list_button, scope |
| rest_apis.tsv | ${c.rest_apis ?? 0} | sys_id, name, base_uri, active, scope |
| flows.tsv | ${c.flows ?? 0} | sys_id, name, type, status, active, scope |
| relationships.tsv | ${c.relationships ?? 0} | sys_id, name, applies_to, queries_from, advanced, scope |
| plugins.tsv | ${c.plugins ?? 0} | id, name, version (active plugins) |

\`instance.json\` records the instance's identity: host, instance key, profiles, fingerprint.
Fields are stored on the table that defines them; a table also has its parents' fields.
\`ai-4-snow kb table <name> -i ${meta.instance}\` shows the full picture (inherited fields,
choices, references in and out, code on the table). \`ai-4-snow kb search <term>\` finds
tables and fields by name or label.
${meta.warnings.length ? `\nWarnings:\n${meta.warnings.map((w) => `- ${w}`).join("\n")}\n` : ""}`;
}

export interface WriteHooks {
  /** Called when the new build is complete in builds/ and not yet published (tests inject crashes here). */
  beforePublish?: (buildId: string) => void;
  /** Clock for discoveredAt; a fixed one makes the build reproducible (the synthetic snapshot does). */
  now?: () => Date;
}

/**
 * Writes a new build and publishes it by replacing current.txt; until then readers see the
 * previous build. Throws ExtractError, leaving the previous knowledge untouched, when the
 * extraction breaks an invariant; any other failure also leaves current.txt unchanged.
 * Callers that may run concurrently hold the instance lock (discover does).
 */
export function writeKnowledge(
  instance: string,
  host: string,
  extracted: Extracted,
  durationMs: number,
  home?: string,
  hooks: WriteHooks = {},
): KnowledgeMeta {
  const files = buildFiles(extracted);
  const counts: Record<string, number> = {};
  for (const [name, body] of Object.entries(files)) counts[name] = Math.max(0, body.split("\n").length - 2);
  const violations = invariantViolations(extracted.info, counts, (extracted.datasets.tables ?? []).map((row) => row[1] ?? ""));
  if (violations.length) throw new ExtractError(`the extracted knowledge is implausible: ${violations.join("; ")}`);
  const meta: KnowledgeMeta = {
    format: FORMAT_VERSION,
    instance,
    host,
    discoveredAt: (hooks.now?.() ?? new Date()).toISOString(),
    durationMs,
    info: extracted.info,
    counts,
    warnings: extracted.warnings,
  };
  const metaJson = `${JSON.stringify(meta, null, 2)}\n`;
  const index = indexMarkdown(meta);
  const root = knowledgeDir(instance, home);
  const previous = currentBuild(instance, home);
  const identity = buildIdentity({ profile: instance, host, info: extracted.info, counts, now: meta.discoveredAt, previous: readIdentity(instance, home, previous) });
  const builds = path.join(root, BUILDS_DIR);
  mkdirSync(builds, { recursive: true, mode: 0o700 });
  const names = Object.keys(files).sort();
  let id = buildId(meta.discoveredAt, sha256(metaJson, ...names.flatMap((name) => [name, files[name] ?? ""])));
  for (let n = 1; existsSync(path.join(builds, id)) || id === previous?.id; n++) id = buildId(meta.discoveredAt, sha256(metaJson, id, String(n)));
  const dir = path.join(builds, id);
  const staging = `${dir}.staging-${process.pid}`;
  try {
    rmSync(staging, RM);
    mkdirSync(staging, { recursive: true, mode: 0o700 });
    for (const name of names) writeFileSync(path.join(staging, `${name}.tsv`), files[name] ?? "", { mode: 0o600 });
    writeFileSync(path.join(staging, "INDEX.md"), index, { mode: 0o600 });
    // Inside the build, so it is published atomically with the build by current.txt.
    writeFileSync(path.join(staging, IDENTITY_FILE), `${JSON.stringify(identity, null, 2)}\n`, { mode: 0o600 });
    writeFileSync(path.join(staging, "meta.json"), metaJson, { mode: 0o600 });
    retryFs(() => renameSync(staging, dir));
    hooks.beforePublish?.(id);
    publish(root, id);
  } catch (error) {
    for (const leftover of [staging, dir]) {
      try {
        rmSync(leftover, RM);
      } catch {
        /* an unpublished build is pruned by the next discover */
      }
    }
    throw error;
  }
  prune(root, previous && previous.id !== "legacy" ? [id, previous.id] : [id]);
  return meta;
}
