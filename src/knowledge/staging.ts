// The staging area of a running discover (B-308): the raw rows of every dataset, appended
// page by page, and a checkpoint that lets `discover --resume` continue after an
// interruption instead of starting over.
//   <knowledge root>/staging/
//     checkpoint.json     host, instance identity and build tag, dataset-spec hash, each dataset's state
//     <dataset>.tsv       raw rows as the page scripts return them (escaped TSV, no header)
// A page is appended first, then the checkpoint is replaced atomically (temp + rename). On
// resume each file is cut back to the length the checkpoint recorded, which drops a page
// appended after the last checkpoint. A checkpoint resumes only for the same host, the same
// instance (instance_name and instance_id, FIX-021), the same instance build tag, the same
// dataset specs and masking version; anything else starts over. Rows that another instance on the
// same host proves to have staged (a clone or reset) stop the discover instead (stagedByAnother).
// Rows staged by another masking version are deleted before a discover reads anything
// (purgeStaleStaging, B-250, OD-36).
// An incremental refresh (B-802) stages the changed rows only, records the build it started
// from, and merges them into that build's raw rows by sys_id (merge()) once every page is in.
// A dataset whose merged rows then diverge from the instance's is staged again from its first
// page and read in full (refill(), B-329); its checkpoint says so, so a resume reads it in full too.

import { createHash } from "node:crypto";
import { closeSync, existsSync, ftruncateSync, mkdirSync, openSync, readSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { retryFs } from "../lock.js";
import { MASK_VERSION } from "../mask/index.js";
import { sysIdAfter, type DatasetSpec, type DatasetState, type DomainScope, type InstanceInfo, type PageTarget, type SysIdOrder } from "./extract.js";
import { openRegular, readRegular } from "./regular.js";
import type { Watermark } from "./store.js";

export const STAGING_DIR = "staging";
export const CHECKPOINT_FILE = "checkpoint.json";
// Still 1 with the identity fields (FIX-021): stagedMasking and purgeStaleStaging read only this
// format, so a new number would leave an older masking's staged rows unpurged before the first
// read (B-250). A checkpoint without them is never resumed (Staging.open).
const CHECKPOINT_FORMAT = 1;
const RM = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 } as const;
const CHUNK = 256 * 1024;

const NEEDS_ESCAPE = /[\\\t\n\r]/;
const ESCAPED = /\\(\\|t|n|r)/g;

export function escapeTsv(value: string): string {
  if (!NEEDS_ESCAPE.test(value)) return value;
  return value.replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r");
}

export function unescapeTsv(value: string): string {
  if (!value.includes("\\")) return value;
  return value.replace(ESCAPED, (_, c: string) => (c === "t" ? "\t" : c === "n" ? "\n" : c === "r" ? "\r" : "\\"));
}

/** One row as an escaped TSV line. */
export function tsvLine(row: readonly string[]): string {
  let line = "";
  for (let i = 0; i < row.length; i++) line += (i ? "\t" : "") + escapeTsv(row[i] ?? "");
  return `${line}\n`;
}

/** The lines of a file, read in 256 KB chunks so a large file never sits in memory whole. */
export function* readLines(file: string): Generator<string> {
  const fd = openRegular(file);
  try {
    const buffer = Buffer.allocUnsafe(CHUNK);
    const decoder = new StringDecoder("utf8");
    let rest = "";
    for (;;) {
      const read = readSync(fd, buffer, 0, CHUNK, null);
      if (read === 0) break;
      const text = rest + decoder.write(buffer.subarray(0, read));
      const lines = text.split("\n");
      rest = lines.pop() ?? "";
      yield* lines;
    }
    rest += decoder.end();
    if (rest) yield rest;
  } finally {
    closeSync(fd);
  }
}

/** Buffered file writer; `bytes` and `hash` (SHA-256) cover what it wrote. */
export class FileWriter {
  private readonly fd: number;
  private readonly digest = createHash("sha256");
  private parts: string[] = [];
  private pending = 0;
  bytes = 0;
  hash = "";

  constructor(file: string, flags: "w" | "a" = "w") {
    this.fd = openSync(file, flags, 0o600);
  }

  write(text: string): void {
    this.parts.push(text);
    this.pending += text.length;
    if (this.pending >= CHUNK) this.flush();
  }

  private flush(): void {
    if (!this.parts.length) return;
    const bytes = Buffer.from(this.parts.join(""), "utf8");
    this.parts = [];
    this.pending = 0;
    this.digest.update(bytes);
    this.bytes += bytes.length;
    for (let at = 0; at < bytes.length;) at += writeSync(this.fd, bytes, at);
  }

  close(): void {
    try {
      this.flush();
      this.hash = this.digest.digest("hex");
    } finally {
      closeSync(this.fd);
    }
  }
}

interface StagedDataset extends DatasetState {
  /** Length of <dataset>.tsv after the last stored page. */
  bytes: number;
  /** An incremental refresh reads the dataset again in full, for this reason (B-329): its rows are a full read's. */
  fallback?: string;
}

/** The refill mark of a staged dataset, which its later pages and a skip keep. */
const fallbackOf = (staged: StagedDataset | undefined): { fallback?: string } => (staged?.fallback === undefined ? {} : { fallback: staged.fallback });

interface Checkpoint {
  format: number;
  host: string;
  /** The instance the rows were read from, "" for a value it did not report; absent before FIX-021. */
  instanceName?: string;
  instanceId?: string;
  build: string;
  specs: string;
  /** The domains the discover was asked to read (FIX-297), as resumeCommand names them; absent before it. */
  domains?: DomainScope;
  /** The masking version the staged rows were masked with (B-250); absent before it. */
  masking?: number;
  /** The build an incremental refresh merges into; absent for a full discover. */
  base?: string;
  /** Its skips say whether the table is gone (`missing`, B-329); absent in a checkpoint staged before, which carries nothing. */
  missingMarked?: true;
  startedAt: string;
  datasets: Record<string, StagedDataset>;
}

/** Where a resumed discover picks up: the first dataset not done and its next page. */
export interface ResumePoint {
  dataset: string;
  page: number;
}

export interface OpenStagingOptions {
  host: string;
  info: InstanceInfo;
  datasets: DatasetSpec[];
  /** Continue from the checkpoint if it matches; otherwise (and by default) start over. */
  resume?: boolean;
  /** Incremental refresh: the build the changed rows are merged into (B-802). */
  base?: string;
  /** The domains the discover reads (B-340), recorded for --resume (FIX-297). */
  domains?: DomainScope;
  now?: () => Date;
}

/** The specs and the masking version (B-250): rows staged by another version are never resumed. */
const specsHash = (datasets: DatasetSpec[]): string =>
  createHash("sha256")
    .update(JSON.stringify({ masking: MASK_VERSION, datasets }))
    .digest("hex")
    .slice(0, 16);

/** The staging folder of an instance's knowledge root. */
export const stagingDir = (root: string): string => path.join(root, STAGING_DIR);

/** True when an interrupted discover left a checkpoint that `--resume` can continue. */
export function hasCheckpoint(root: string): boolean {
  return existsSync(path.join(stagingDir(root), CHECKPOINT_FILE));
}

/**
 * What the rows staged under `root` are of: an incremental refresh of a build, or a full read, which `discover --resume`
 * continues only without `--incremental` (B-329); undefined without a readable checkpoint.
 */
export function stagedMode(root: string): "full" | "incremental" | undefined {
  const found = readCheckpoint(stagingDir(root));
  return found ? (found.base ? "incremental" : "full") : undefined;
}

/** The domains that the discover which staged the rows under `root` was asked to read (FIX-297); undefined without a readable checkpoint that says so. */
export function stagedScope(root: string): DomainScope | undefined {
  const domains = readCheckpoint(stagingDir(root))?.domains;
  return domains === "session" || domains === "all" ? domains : undefined;
}

/** What `--all-domains` needs beside it: the reason is the person's to give each time, so no text shows an earlier one (FIX-297). */
export const ALL_DOMAINS_FLAGS = '--all-domains --reason "<why>"';

/**
 * The command that continues the rows staged under `root`, with the flags they were staged with: `--incremental` for an
 * incremental refresh's (B-329), `--all-domains` for a read of every domain (FIX-297). `asked`: the domains to name
 * where the checkpoint does not say.
 */
export function resumeCommand(instance: string, root: string, asked: DomainScope = "session"): string {
  const incremental = stagedMode(root) === "incremental" ? " --incremental" : "";
  const domains = (stagedScope(root) ?? asked) === "all" ? ` ${ALL_DOMAINS_FLAGS}` : "";
  return `ai-4-snow discover -i ${instance} --resume${incremental}${domains}`;
}

/** The command of a new discover in the domains `asked`, which starts over. */
export function discoverCommand(instance: string, asked: DomainScope, incremental = false): string {
  return `ai-4-snow discover -i ${instance}${incremental ? " --incremental" : ""}${asked === "all" ? ` ${ALL_DOMAINS_FLAGS}` : ""}`;
}

/**
 * The resumeCommand that a discover asked to read the domains `asked` offers when it ends; undefined where the rows were staged
 * in other domains, by an earlier discover: continuing those is not what was asked, and in the session's domains it would
 * replace a build of every domain (FIX-297).
 */
export function ownResume(instance: string, root: string, asked: DomainScope): string | undefined {
  return (stagedScope(root) ?? asked) === asked ? resumeCommand(instance, root, asked) : undefined;
}

function readCheckpoint(dir: string): Checkpoint | undefined {
  try {
    const value = JSON.parse(readRegular(path.join(dir, CHECKPOINT_FILE))) as Checkpoint;
    return value?.format === CHECKPOINT_FORMAT && typeof value.datasets === "object" && value.datasets !== null ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Why rows masked by masking version `masking` are not resumed (B-250): an older version's are
 * deleted; a newer version's are left to the newer ai-4-snow. Undefined for this version's.
 */
export function maskingReason(masking: number): string | undefined {
  if (masking === MASK_VERSION) return undefined;
  return masking < MASK_VERSION
    ? `the staged rows were masked by an older version (masking ${masking}, now ${MASK_VERSION})`
    : `the staged rows were masked by a newer ai-4-snow (masking ${masking}, this one has ${MASK_VERSION})`;
}

/** The masking version of the rows staged under `root` (1 before B-250 recorded it); undefined without a readable checkpoint. */
export function stagedMasking(root: string): number | undefined {
  const found = readCheckpoint(stagingDir(root));
  return found ? (found.masking ?? 1) : undefined;
}

/**
 * Deletes the staging area under `root` when an older masking version staged its rows, before a
 * discover reads anything (B-250, OD-36): such rows are never resumed, nor kept. A newer
 * version's rows are left alone. Returns why, or undefined when nothing was deleted.
 */
export function purgeStaleStaging(root: string): string | undefined {
  const masking = stagedMasking(root);
  if (masking === undefined || masking >= MASK_VERSION) return undefined;
  try {
    rmSync(stagingDir(root), RM);
  } catch {
    /* an open handle (Windows): Staging.open refuses the rows and starts over */
  }
  return maskingReason(masking);
}

/** Trimmed and case-insensitive, as identity.ts compares an identity: both values known and different. */
const differs = (a: string, b: string): boolean => Boolean(a && b && a.trim().toLowerCase() !== b.trim().toLowerCase());

/**
 * Why the rows of checkpoint `found` may not be of the instance `info` describes (FIX-021), or
 * undefined for the same instance. `changed`: its instance_name or instance_id, known on both
 * sides, differ (a clone or reset). Otherwise it cannot tell: the checkpoint predates FIX-021,
 * or a value is known on one side only.
 */
function otherInstance(found: Checkpoint, info: InstanceInfo): { changed: boolean; why: string } | undefined {
  const { instanceName, instanceId = "" } = found;
  if (typeof instanceName !== "string" || typeof instanceId !== "string")
    return { changed: false, why: "the checkpoint does not record which instance its rows were read from (an older version wrote it)" };
  if (differs(instanceName, info.instanceName) || differs(instanceId, info.instanceId))
    return { changed: true, why: "the instance's name or id changed since the checkpoint (clone or reset suspected)" };
  for (const [name, staged, live] of [
    ["instance_name", instanceName, info.instanceName],
    ["instance_id", instanceId, info.instanceId],
  ] as const) {
    if (!staged !== !live) return { changed: false, why: `the checkpoint cannot be matched with the instance: only one of them reports an ${name}` };
  }
  return undefined;
}

/**
 * True when the rows staged under `root` were read from another instance than `info` describes:
 * their instance_name or instance_id, known on both sides, differ (a clone or reset; FIX-021).
 * Such rows are never resumed. False without a readable checkpoint, for a checkpoint of another
 * host than `host` (Staging.open then starts over with its host notice), and when it cannot tell
 * (Staging.open then starts over too).
 */
export function stagedByAnother(root: string, host: string, info: InstanceInfo): boolean {
  const found = readCheckpoint(stagingDir(root));
  return found !== undefined && found.host === host && otherInstance(found, info)?.changed === true;
}

/** Deletes the staging area under `root`; false when part of it is left (an open handle on Windows). */
export function discardStaging(root: string): boolean {
  const dir = stagingDir(root);
  try {
    rmSync(dir, RM);
  } catch {
    /* told by the result */
  }
  return !existsSync(dir);
}

/** Whether something other than a regular file is in the place of `file`, or what is there cannot be told, as of a link to itself. */
function notRegular(file: string): boolean {
  try {
    return statSync(file, { throwIfNoEntry: false })?.isFile() === false;
  } catch {
    return true;
  }
}

/** The raw rows of a discover in progress; a PageTarget that survives an interruption. */
export class Staging implements PageTarget {
  /** Datasets merged into a base build's raw rows: the merged file. */
  private readonly merged = new Map<string, string>();
  /** Optional datasets whose read failed in an incremental refresh: the base build's raw rows and watermark (B-329). */
  private readonly carried = new Map<string, { raw: string; mark: Watermark }>();

  private constructor(
    readonly dir: string,
    private readonly checkpoint: Checkpoint,
  ) {}

  /**
   * Opens the staging folder under `root`. With `resume`, a matching checkpoint is continued
   * (`resumed` says where) and a mismatch is reported in `notice`; anything else starts over.
   */
  static open(root: string, options: OpenStagingOptions): { staging: Staging; resumed?: ResumePoint; notice?: string } {
    const dir = stagingDir(root);
    const specs = specsHash(options.datasets);
    if (options.resume) {
      const found = readCheckpoint(dir);
      let why = !found
        ? "nothing to resume"
        : (maskingReason(found.masking ?? 1) ??
          (found.host !== options.host ? `the checkpoint is of host ${found.host}` : undefined) ??
          otherInstance(found, options.info)?.why ??
          (found.build !== options.info.build
            ? `the instance build changed since the checkpoint (${found.build} → ${options.info.build})`
            : found.base !== options.base
              ? found.base
                ? `the checkpoint is of an incremental refresh of build ${found.base}`
                : "the checkpoint is of a full discover"
              : found.specs !== specs
                ? "the checkpoint is of another version of the discovery, another domain scope or another session domain"
                : undefined));
      if (!why && found) {
        const staging = new Staging(dir, found);
        const broken = staging.trim(options.datasets);
        if (broken === undefined) {
          const next = options.datasets.find((spec) => !found.datasets[spec.file]?.done && !found.datasets[spec.file]?.skipped);
          return { staging, ...(next ? { resumed: { dataset: next.file, page: (found.datasets[next.file]?.pages ?? 0) + 1 } } : {}) };
        }
        why = broken;
      }
      const notice = `cannot resume: ${why}; starting from the first page`;
      return { staging: Staging.fresh(dir, options, specs), notice };
    }
    return { staging: Staging.fresh(dir, options, specs) };
  }

  private static fresh(dir: string, options: OpenStagingOptions, specs: string): Staging {
    rmSync(dir, RM);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const staging = new Staging(dir, {
      format: CHECKPOINT_FORMAT,
      host: options.host,
      instanceName: options.info.instanceName,
      instanceId: options.info.instanceId,
      build: options.info.build,
      specs,
      ...(options.domains ? { domains: options.domains } : {}),
      masking: MASK_VERSION,
      ...(options.base ? { base: options.base } : {}),
      missingMarked: true,
      startedAt: (options.now?.() ?? new Date()).toISOString(),
      datasets: {},
    });
    staging.save();
    return staging;
  }

  /** Cuts every staged file back to its checkpointed length; why the rows cannot be continued with `datasets`, or undefined when they can. */
  private trim(datasets: readonly DatasetSpec[]): string | undefined {
    // The next page and the merged rows are written by name: a write to a pipe there would wait for its reader (FIX-318).
    const names = new Set([...datasets.map((spec) => spec.file), ...Object.keys(this.checkpoint.datasets)]);
    if ([...names].some((file) => notRegular(this.file(file)) || notRegular(this.mergedFile(file)))) return "a staged file is not a regular file";
    for (const [file, state] of Object.entries(this.checkpoint.datasets)) {
      if (state.skipped) continue;
      const name = this.file(file);
      let size: number;
      try {
        size = statSync(name).size;
      } catch {
        size = 0;
      }
      if (size < state.bytes) return "the staged rows are shorter than the checkpoint";
      if (size > state.bytes) {
        const fd = openSync(name, "r+");
        try {
          ftruncateSync(fd, state.bytes);
        } finally {
          closeSync(fd);
        }
      }
    }
    return undefined;
  }

  private file(dataset: string): string {
    return path.join(this.dir, `${dataset}.tsv`);
  }

  private mergedFile(dataset: string): string {
    return path.join(this.dir, `${dataset}.merged.tsv`);
  }

  private save(): void {
    const target = path.join(this.dir, CHECKPOINT_FILE);
    const temp = `${target}.tmp-${process.pid}`;
    writeFileSync(temp, `${JSON.stringify(this.checkpoint)}\n`, { mode: 0o600 });
    retryFs(() => renameSync(temp, target));
  }

  state(file: string): DatasetState | undefined {
    const staged = this.checkpoint.datasets[file];
    if (!staged) return undefined;
    const { bytes: _bytes, fallback: _fallback, ...state } = staged;
    return state;
  }

  page(file: string, rows: string[][], state: DatasetState): void {
    const prior = this.checkpoint.datasets[file];
    const before = prior?.bytes ?? 0;
    const out = new FileWriter(this.file(file), before === 0 ? "w" : "a");
    try {
      for (const row of rows) out.write(tsvLine(row));
    } finally {
      out.close();
    }
    this.checkpoint.datasets[file] = { ...state, bytes: before + out.bytes, ...fallbackOf(prior) };
    this.save();
  }

  skip(file: string, reason: string, missing = false): void {
    const prior = this.checkpoint.datasets[file];
    retryFs(() => rmSync(this.file(file), { force: true }));
    this.checkpoint.datasets[file] = { pages: 0, rows: 0, cursor: "", skipped: reason, ...(missing ? { missing: true } : {}), bytes: 0, ...fallbackOf(prior) };
    this.save();
  }

  /** Records the page of `file` that no script page answered (FIX-323); its stored pages stay, and page(), skip() and refill() drop the record. */
  unanswered(file: string, page: number): void {
    const prior = this.checkpoint.datasets[file] ?? { pages: 0, rows: 0, cursor: "", bytes: 0 };
    this.checkpoint.datasets[file] = { ...prior, unanswered: page };
    this.save();
  }

  /**
   * Stages dataset `file` again from its first page, for a full read (B-329): its staged and merged rows go, and the
   * checkpoint records `reason`, so a resumed refresh reads it in full too.
   */
  refill(file: string, reason: string): void {
    retryFs(() => rmSync(this.file(file), { force: true }));
    const merged = this.merged.get(file);
    if (merged) retryFs(() => rmSync(merged, { force: true }));
    this.merged.delete(file);
    this.checkpoint.datasets[file] = { pages: 0, rows: 0, cursor: "", bytes: 0, fallback: reason };
    this.save();
  }

  /** The datasets staged again for a full read (refill), and why. */
  fallbacks(): Array<{ dataset: string; reason: string }> {
    return Object.entries(this.checkpoint.datasets).flatMap(([dataset, { fallback }]) => (fallback === undefined ? [] : [{ dataset, reason: fallback }]));
  }

  /** An optional dataset whose read failed: the rows of the base build stand for it, with their watermark (B-329). */
  carry(file: string, raw: string, mark: Watermark): void {
    this.carried.set(file, { raw, mark });
  }

  /** The watermark of a dataset carried from the base build; undefined for any other. */
  carriedMark(file: string): Watermark | undefined {
    return this.carried.get(file)?.mark;
  }

  /** Whether the skips of this checkpoint say when a table is gone (B-329): false for one staged before. */
  marksMissing(): boolean {
    return this.checkpoint.missingMarked === true;
  }

  /** The staged rows of a dataset (merged, after merge(); the base build's, after carry()); undefined when it was skipped or never paged. */
  rows(file: string): Iterable<string[]> | undefined {
    const name = this.rawFile(file);
    if (name === undefined) return undefined;
    return {
      *[Symbol.iterator]() {
        for (const line of readLines(name)) if (line) yield line.split("\t").map(unescapeTsv);
      },
    };
  }

  /**
   * The file of a dataset's rows (escaped TSV lines, merged after merge(); the base build's after carry()); undefined when
   * it was skipped or never paged.
   */
  rawFile(file: string): string | undefined {
    const carried = this.carried.get(file);
    if (carried) return carried.raw;
    const state = this.checkpoint.datasets[file];
    if (!state || state.skipped) return undefined;
    const merged = this.merged.get(file);
    if (merged) return merged;
    const name = this.file(file);
    if (!existsSync(name)) writeFileSync(name, "", { mode: 0o600 });
    return name;
  }

  /**
   * Merges the staged changed rows of `file` into the rows of `base` (a raw/ file of the
   * previous build): both are in the order the instance gives the dataset's sys_ids (column `id`
   * of each row), so one pass keeps that order and a changed row replaces the row with its
   * sys_id. `order` is that order when a page fixed it (FIX-259). Without it the pass goes by
   * code, and a second pass, which writes nothing, without regard to case: when the two give the
   * sys_ids in another sequence (a row goes elsewhere in each, or is written twice in one), the
   * placement depends on the order, so nothing is merged and `ambiguous` says so, for the
   * dataset to be read again in full. Each pass reads both files once. Returns the merged row
   * count; rows() and rawFile() then give the merged rows.
   */
  merge(file: string, base: string, id: number, order?: SysIdOrder): { rows: number; ambiguous?: true } {
    const staged = this.rawFile(file);
    if (staged === undefined) return { rows: 0 };
    const target = this.mergedFile(file);
    const idOf = (line: string): string => unescapeTsv(line.split("\t", id + 1)[id] ?? "");
    /** One pass in order `by`: each merged line to `emit`; returns a hash of the sequence of their sys_ids. */
    const pass = (by: SysIdOrder, emit: (line: string) => void): string => {
      const sequence = createHash("sha256");
      const write = (line: string): void => {
        sequence.update(JSON.stringify(idOf(line)));
        emit(line);
      };
      const changed = readLines(staged)[Symbol.iterator]();
      try {
        let next = changed.next();
        for (const line of readLines(base)) {
          if (!line) continue;
          const key = idOf(line);
          let replaced = false;
          for (; !next.done; next = changed.next()) {
            const changedKey = idOf(next.value);
            if (sysIdAfter(by, changedKey, key)) break;
            if (next.value) write(next.value);
            if (changedKey === key) replaced = true;
          }
          if (!replaced) write(line);
        }
        for (; !next.done; next = changed.next()) if (next.value) write(next.value);
      } finally {
        changed.return(undefined);
      }
      return sequence.digest("hex");
    };
    const out = new FileWriter(target);
    let rows = 0;
    let merged: string;
    try {
      merged = pass(order ?? "code", (line) => {
        out.write(`${line}\n`);
        rows++;
      });
    } finally {
      out.close();
    }
    if (!order && pass("caseless", () => undefined) !== merged) {
      rmSync(target, RM);
      return { rows: 0, ambiguous: true };
    }
    this.merged.set(file, target);
    return { rows };
  }

  remove(): void {
    try {
      rmSync(this.dir, RM);
    } catch {
      /* a fresh discover clears it */
    }
  }
}
