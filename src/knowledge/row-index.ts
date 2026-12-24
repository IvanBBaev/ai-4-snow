// Byte-offset index of a knowledge TSV keyed by its first column (SAN-15, B-313):
// `<dataset>.idx.json` next to `<dataset>.tsv`, so one table's rows are read without reading
// the whole file. Discover writes it with the TSV (store.ts); a reader rebuilds it on first use when it
// is missing, unreadable or older than its TSV (mtime) or sized for another file.
//   { "format": 1, "file": "fields.tsv", "size": <bytes>, "rows": <n>, "columns": [...],
//     "keys": { "<table>": "<start>,<length>,<start>,<length>,…" } }
// Offsets and lengths are base 36 and cover runs of consecutive rows of the key, in file
// order: one run when the file is ordered by table, one run per row when it is not (discover
// stores rows in sys_id order). The content depends only on the TSV's bytes.

import { closeSync, constants, fstatSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { FileWriter, unescapeTsv } from "./staging.js";

/** The datasets with an index: those read per table. */
export const INDEXED_DATASETS = ["fields", "choices"] as const;
export const ROW_INDEX_FORMAT = 1;
const CHUNK = 256 * 1024;
/** Rows of one key closer than this are fetched with one read. */
const READ_GAP = 16 * 1024;

/** An open waits for no pipe's writer. Windows has no such flag, and no such pipe in a folder. */
const NONBLOCK = constants.O_NONBLOCK ?? 0;
/** What is no regular file (a folder, a pipe, a device) in the place of a file of the build. */
const notAFile = (file: string): Error => Object.assign(new Error(`${path.basename(file)} is not a regular file`), { code: "EISDIR" });

/**
 * Opens a file of a build to read it, without waiting for a pipe's writer. The handle is judged, not the path: what is
 * no regular file (a folder, a pipe, a link to a device) is refused, as its read may never end or give no rows (FIX-255).
 */
export function openRegular(file: string): number {
  const fd = openSync(file, constants.O_RDONLY | NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw notAFile(file);
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  return fd;
}

export const rowIndexFile = (dataset: string): string => `${dataset}.idx.json`;

interface IndexData {
  format: number;
  file: string;
  size: number;
  rows: number;
  columns: string[];
  keys: Record<string, string>;
}

const BLOCK = 16_384;

/**
 * Runs of consecutive rows per key, collected in file order: from a scan, or by the writer
 * as it writes the TSV (store.ts). Fixed-size typed blocks keep a large scattered file small
 * in memory (16 bytes per run, nothing copied as it grows).
 */
export class RowRuns {
  /** Keys in first-seen order. */
  readonly keys: string[] = [];
  rows = 0;
  private runs = 0;
  private readonly keyIds = new Map<string, number>();
  /** Per key: the end offset and the number of its last run. */
  private readonly lastEnd: number[] = [];
  private readonly lastRun: number[] = [];
  private readonly starts: Float64Array[] = [];
  private readonly lengths: Uint32Array[] = [];
  private readonly owners: Uint32Array[] = [];
  private grouped: { first: Uint32Array; order: Uint32Array } | undefined;

  /** One row of `key` at byte `start`, `length` bytes with its newline. */
  add(key: string, start: number, length: number): void {
    this.rows++;
    let id = this.keyIds.get(key);
    if (id === undefined) {
      id = this.keys.length;
      this.keyIds.set(key, id);
      this.keys.push(key);
      this.lastEnd.push(-1);
      this.lastRun.push(-1);
    }
    const run = this.lastRun[id] ?? 0;
    const block = this.lengths[run >>> 14];
    if (this.lastEnd[id] === start && block) {
      block[run & (BLOCK - 1)] = (block[run & (BLOCK - 1)] ?? 0) + length;
    } else {
      if ((this.runs & (BLOCK - 1)) === 0) {
        this.starts.push(new Float64Array(BLOCK));
        this.lengths.push(new Uint32Array(BLOCK));
        this.owners.push(new Uint32Array(BLOCK));
      }
      const at = this.runs & (BLOCK - 1);
      const n = this.runs >>> 14;
      (this.starts[n] as Float64Array)[at] = start;
      (this.lengths[n] as Uint32Array)[at] = length;
      (this.owners[n] as Uint32Array)[at] = id;
      this.lastRun[id] = this.runs++;
    }
    this.lastEnd[id] = start + length;
  }

  /** The base-36 runs of key `k`: "start,length,start,length,…". */
  encode(k: number): string {
    // Grouped by key once; a counting sort keeps each key's runs in file order.
    if (!this.grouped) {
      const owner = (r: number): number => this.owners[r >>> 14]?.[r & (BLOCK - 1)] ?? 0;
      const first = new Uint32Array(this.keys.length + 1);
      for (let r = 0; r < this.runs; r++) first[owner(r) + 1] = (first[owner(r) + 1] ?? 0) + 1;
      for (let i = 0; i < this.keys.length; i++) first[i + 1] = (first[i + 1] ?? 0) + (first[i] ?? 0);
      const next = first.slice(0, this.keys.length);
      const order = new Uint32Array(this.runs);
      for (let r = 0; r < this.runs; r++) {
        const slot = next[owner(r)] ?? 0;
        order[slot] = r;
        next[owner(r)] = slot + 1;
      }
      this.grouped = { first, order };
    }
    const { first, order } = this.grouped;
    const parts: string[] = [];
    for (let i = first[k] ?? 0; i < (first[k + 1] ?? 0); i++) {
      const r = order[i] ?? 0;
      parts.push((this.starts[r >>> 14]?.[r & (BLOCK - 1)] ?? 0).toString(36), (this.lengths[r >>> 14]?.[r & (BLOCK - 1)] ?? 0).toString(36));
    }
    return parts.join(",");
  }
}

/** What an index is written from. */
export interface IndexSource {
  /** The TSV's size in bytes. */
  size: number;
  columns: string[];
  runs: RowRuns;
}

/** Scans a TSV once, in chunks, for the byte ranges of each first-column value. */
function scan(file: string): IndexSource {
  const runs = new RowRuns();
  let columns: string[] | undefined;
  // Text is decoded as latin1, so a character index is a byte offset; keys are re-decoded as UTF-8 when not ASCII.
  const utf8 = (latin1: string): string => (/[^\x00-\x7f]/.test(latin1) ? Buffer.from(latin1, "latin1").toString("utf8") : latin1);
  const line = (text: string, from: number, to: number, start: number, end: number): void => {
    if (!columns) {
      columns = utf8(text.slice(from, to)).split("\t");
      return;
    }
    if (from === to) return;
    const tab = text.indexOf("\t", from);
    runs.add(unescapeTsv(utf8(text.slice(from, tab < 0 || tab > to ? to : tab))), start, end - start);
  };
  const fd = openRegular(file);
  let size = 0;
  try {
    const chunk = Buffer.allocUnsafe(CHUNK);
    let rest = "";
    let restAt = 0;
    for (;;) {
      const read = readSync(fd, chunk, 0, CHUNK, null);
      if (read === 0) break;
      size += read;
      const text = rest + chunk.toString("latin1", 0, read);
      let at = 0;
      for (let nl = text.indexOf("\n"); nl >= 0; nl = text.indexOf("\n", at)) {
        line(text, at, nl, restAt + at, restAt + nl + 1);
        at = nl + 1;
      }
      rest = text.slice(at);
      restAt += at;
    }
    if (rest) line(rest, 0, rest.length, restAt, restAt + rest.length);
  } finally {
    closeSync(fd);
  }
  return { size, columns: columns ?? [], runs };
}

function toData(dataset: string, { size, columns, runs }: IndexSource): IndexData {
  // fromEntries defines own properties, so a key such as "__proto__" stays a key.
  const keys: Record<string, string> = Object.fromEntries(runs.keys.map((key, i) => [key, runs.encode(i)]));
  return { format: ROW_INDEX_FORMAT, file: `${dataset}.tsv`, size, rows: runs.rows, columns, keys };
}

/** Writes `<dataset>.idx.json` for `<dataset>.tsv` in `dir` (temp + rename); false when there is no TSV. */
export function writeRowIndex(dir: string, dataset: string): boolean {
  let scanned: IndexSource;
  try {
    scanned = scan(path.join(dir, `${dataset}.tsv`));
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return false;
    throw error;
  }
  storeRowIndex(dir, dataset, scanned);
  return true;
}

/**
 * Writes `<dataset>.idx.json` in `dir` from runs collected elsewhere (temp + rename), as the
 * JSON text of its IndexData, one key at a time. Call it after the TSV is closed: an index
 * older than its TSV is not used.
 */
export function storeRowIndex(dir: string, dataset: string, { size, columns, runs }: IndexSource): void {
  const target = path.join(dir, rowIndexFile(dataset));
  const temp = `${target}.tmp-${process.pid}`;
  try {
    const out = new FileWriter(temp);
    try {
      out.write(`${JSON.stringify({ format: ROW_INDEX_FORMAT, file: `${dataset}.tsv`, size, rows: runs.rows, columns }).slice(0, -1)},"keys":{`);
      runs.keys.forEach((key, i) => out.write(`${i ? "," : ""}${JSON.stringify(key)}:${JSON.stringify(runs.encode(i))}`));
      out.write("}}");
    } finally {
      out.close();
    }
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** The stored index when it still describes the TSV (same size, written after it), else undefined. */
function load(dir: string, dataset: string, tsvSize: number, tsvMtimeMs: number): IndexData | undefined {
  const file = path.join(dir, rowIndexFile(dataset));
  try {
    if (statSync(file).mtimeMs < tsvMtimeMs) return undefined;
    const fd = openRegular(file);
    let text: string;
    try {
      text = readFileSync(fd, "utf8");
    } finally {
      closeSync(fd);
    }
    const data = JSON.parse(text) as IndexData;
    const sound =
      data.format === ROW_INDEX_FORMAT &&
      data.file === `${dataset}.tsv` &&
      data.size === tsvSize &&
      Array.isArray(data.columns) &&
      typeof data.keys === "object" &&
      data.keys !== null;
    return sound ? data : undefined;
  } catch {
    return undefined;
  }
}

export type IndexedRow = Record<string, string>;

/** Rows of one dataset by their first column, read through the index. */
export class RowIndex {
  /** True when the index was (re)built by this open rather than loaded. */
  readonly rebuilt: boolean;
  private readonly tsv: string;
  private readonly data: IndexData;

  private constructor(tsv: string, data: IndexData, rebuilt: boolean) {
    this.tsv = tsv;
    this.data = data;
    this.rebuilt = rebuilt;
  }

  /**
   * The index of `<dataset>.tsv` in `dir`; undefined when there is no such TSV. A missing or
   * out-of-date index is rebuilt and, when `persist`, written back (best effort: a read-only
   * folder still gets an in-memory index). Throws where the TSV cannot be read or is no regular file.
   */
  static open(dir: string, dataset: string, persist = true): RowIndex | undefined {
    const tsv = path.join(dir, `${dataset}.tsv`);
    let size: number;
    let mtimeMs: number;
    try {
      ({ size, mtimeMs } = statSync(tsv));
    } catch {
      return undefined;
    }
    const loaded = load(dir, dataset, size, mtimeMs);
    if (loaded) return new RowIndex(tsv, loaded, false);
    const scanned = scan(tsv);
    if (persist) {
      try {
        storeRowIndex(dir, dataset, scanned);
      } catch {
        /* read-only or vanished build: keep the index in memory */
      }
    }
    return new RowIndex(tsv, toData(dataset, scanned), true);
  }

  get columns(): readonly string[] {
    return this.data.columns;
  }

  /** Number of data rows in the TSV. */
  get size(): number {
    return this.data.rows;
  }

  has(key: string): boolean {
    return Object.hasOwn(this.data.keys, key);
  }

  keys(): string[] {
    return Object.keys(this.data.keys);
  }

  /** The rows whose first column is `key`, in file order. */
  rows(key: string): IndexedRow[] {
    const encoded = Object.hasOwn(this.data.keys, key) ? this.data.keys[key] : undefined;
    if (!encoded) return [];
    const runs = encoded.split(",").map((n) => parseInt(n, 36));
    const out: IndexedRow[] = [];
    const fd = openRegular(this.tsv);
    try {
      for (let i = 0; i < runs.length;) {
        // One read for the runs that sit close together.
        const start = runs[i] ?? 0;
        let end = start + (runs[i + 1] ?? 0);
        let j = i + 2;
        while (j < runs.length && (runs[j] ?? 0) - end <= READ_GAP) {
          end = (runs[j] ?? 0) + (runs[j + 1] ?? 0);
          j += 2;
        }
        const buffer = Buffer.allocUnsafe(end - start);
        for (let at = 0; at < buffer.length;) {
          const read = readSync(fd, buffer, at, buffer.length - at, start + at);
          if (read === 0) throw new Error(`${path.basename(this.tsv)} is shorter than its index`);
          at += read;
        }
        for (; i < j; i += 2) {
          const from = (runs[i] ?? 0) - start;
          const text = buffer.toString("utf8", from, from + (runs[i + 1] ?? 0));
          for (const line of text.split("\n")) if (line) out.push(this.row(line));
        }
      }
    } finally {
      closeSync(fd);
    }
    return out;
  }

  private row(line: string): IndexedRow {
    const cells = line.split("\t");
    const row: IndexedRow = {};
    this.data.columns.forEach((name, i) => (row[name] = unescapeTsv(cells[i] ?? "")));
    return row;
  }
}
