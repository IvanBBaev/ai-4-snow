// What a build holds, apart from when and how it was read (B-330): the content hash that tells an unchanged refresh from
// a changed one, and the datasets and tables in which two builds differ. Both go by rows, never by the order of the rows,
// and read one file at a time, line by line: no row stays in memory.

import { createHash, hash } from "node:crypto";
import { closeSync, readdirSync, readSync } from "node:fs";
import path from "node:path";
import { openRegular } from "./regular.js";
import { readLines } from "./staging.js";

/** 32-bit words of a sha512. */
const WORDS = 16;
const TSV = /^([a-z_]+)\.tsv$/;

const sha256 = (text: string | Uint8Array): string => hash("sha256", text);

/**
 * A hash of a file's rows, each as often as it is there, whatever their order: the sum of the rows' digests, a 32-bit word at a time.
 * It tells a change from none in a fixed amount of memory; it is no defence against rows made to add up to the same sum.
 */
function rowsHash(rows: Iterable<string>): string {
  const sum = new Float64Array(WORDS);
  let count = 0;
  for (const row of rows) {
    addDigest(sum, row, WORDS);
    // Two million sums of 32 bits stay exact in a double.
    if (++count % 2 ** 20 === 0) for (let word = 0; word < WORDS; word++) sum[word] = (sum[word] as number) % 2 ** 32;
  }
  return sha256(`${[...sum].map((word) => word % 2 ** 32).join()}`);
}

/** Adds the first 32-bit words of the row's sha512 to `sum`. A string, not a Buffer: nothing is kept outside the heap. */
function addDigest(sum: Float64Array, row: string, words: number): void {
  const digest = hash("sha512", row, "binary");
  for (let word = 0; word < words; word++) {
    const at = word * 4;
    const value = digest.charCodeAt(at) * 2 ** 24 + (digest.charCodeAt(at + 1) << 16) + (digest.charCodeAt(at + 2) << 8) + digest.charCodeAt(at + 3);
    sum[word] = (sum[word] as number) + value;
  }
}

/** The header of a stored file and the hash of its rows. */
function storedHash(file: string): string {
  const lines = readLines(file);
  const header = lines.next();
  return sha256(`${header.done ? "" : header.value}\n${rowsHash(lines)}`);
}

/** The datasets with a file in `dir`; none without the folder, and one that cannot be read throws. */
const datasetsIn = (dir: string): string[] => {
  try {
    return readdirSync(dir).flatMap((name) => TSV.exec(name)?.[1] ?? []);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
};

/** A hash per dataset: of its stored file under the dataset's name, of its raw rows under `raw/<name>`. */
export type ContentFiles = Readonly<Record<string, string>>;

/** The hashes of the files a build folder holds now, read from disk. */
export function contentFiles(dir: string, rawDir: string): ContentFiles {
  const raw = path.join(dir, rawDir);
  return Object.fromEntries([
    ...datasetsIn(dir).map((name) => [name, storedHash(path.join(dir, `${name}.tsv`))] as const),
    ...datasetsIn(raw).map((name) => [`raw/${name}`, sha256(rowsHash(readLines(path.join(raw, `${name}.tsv`))))] as const),
  ]);
}

const sorted = (record: Readonly<Record<string, string>>): Array<[string, string]> => Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1));

/**
 * meta.json's `contentHash`: the dataset hashes, the spec hash of each dataset that was read, and the masking version. A
 * dataset that was skipped has no spec hash, so it never equals an empty one. No time, duration, mode or warning is in it.
 */
export function contentHash(files: ContentFiles, specs: Readonly<Record<string, string>>, masking: number): string {
  return sha256(JSON.stringify({ files: sorted(files), specs: sorted(specs), masking }));
}

/** Whether the stored files of a build are byte for byte the ones it was published with: meta.json's `datasetHashes`, by dataset. */
export function asPublished(dir: string, hashes: Readonly<Record<string, string>> | undefined): boolean {
  const names = datasetsIn(dir);
  return hashes !== undefined && names.length === Object.keys(hashes).length && names.every((name) => hashes[name] === fileHash(path.join(dir, `${name}.tsv`)));
}

function fileHash(file: string): string {
  const digest = createHash("sha256");
  const chunk = Buffer.allocUnsafe(64 * 1024);
  const fd = openRegular(file);
  try {
    for (let read = readSync(fd, chunk); read > 0; read = readSync(fd, chunk)) digest.update(chunk.subarray(0, read));
  } finally {
    closeSync(fd);
  }
  return digest.digest("hex");
}

export const sameFiles = (a: ContentFiles, b: ContentFiles): boolean => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

/** The datasets and the tables whose rows differ between two builds. */
export interface Changed {
  datasets: string[];
  /** Names of the tables the changed rows are about, at most {@link TABLES_MAX}, in code-point order. */
  tables: string[];
  /** Changed tables that `tables` leaves out: over the limit, or with a name that is no plain identifier. */
  more: number;
}

export const TABLES_MAX = 200;
/** A name that may go into a warning: nothing in it reads as text. */
export const TABLE_NAME = /^[a-z0-9_]{1,80}$/i;

/** The column of a stored file that names the table a row is about; a file that is not here is about no one table. */
const TABLE_COLUMN: Readonly<Record<string, string>> = {
  tables: "name",
  fields: "table",
  overrides: "table",
  relations: "table",
  choices: "table",
  business_rules: "table",
  client_scripts: "table",
  ui_actions: "table",
  relationships: "applies_to",
  flow_triggers: "table",
  db_views: "name",
  db_view_tables: "view",
  remote_tables: "table",
  ui_policies: "table",
  ui_policy_actions: "table",
  data_policies: "table",
  data_policy_rules: "table",
  acls: "table",
};

/** Per table, the sum of its rows' digests (four 32-bit words, exact up to two million rows) and their number. */
function tableSums(dir: string, dataset: string, column: string): Map<string, Float64Array> {
  const sums = new Map<string, Float64Array>();
  if (!datasetsIn(dir).includes(dataset)) return sums;
  const lines = readLines(path.join(dir, `${dataset}.tsv`));
  const header = lines.next();
  const index = header.done ? -1 : header.value.split("\t").indexOf(column);
  if (index < 0) return sums;
  for (const line of lines) {
    const table = line.split("\t", index + 1)[index] ?? "";
    let sum = sums.get(table);
    if (!sum) sums.set(table, (sum = new Float64Array(5)));
    addDigest(sum, line, 4);
    sum[4] = (sum[4] as number) + 1;
  }
  return sums;
}

/** What differs between the builds in two folders, by the hashes contentFiles gave for each. */
export function changesBetween(before: { dir: string; files: ContentFiles }, after: { dir: string; files: ContentFiles }): Changed {
  const names = [...new Set([...Object.keys(before.files), ...Object.keys(after.files)])].filter((name) => before.files[name] !== after.files[name]);
  const datasets = [...new Set(names.map((name) => name.replace(/^raw\//, "")))].sort();
  const tables = new Set<string>();
  for (const dataset of names) {
    const column = Object.hasOwn(TABLE_COLUMN, dataset) ? TABLE_COLUMN[dataset] : undefined;
    if (column === undefined) continue;
    const [old, now] = [tableSums(before.dir, dataset, column), tableSums(after.dir, dataset, column)];
    for (const table of new Set([...old.keys(), ...now.keys()])) {
      if (table && String(old.get(table)) !== String(now.get(table))) tables.add(table);
    }
  }
  const named = [...tables].filter((table) => TABLE_NAME.test(table)).sort();
  return { datasets, tables: named.slice(0, TABLES_MAX), more: tables.size - Math.min(named.length, TABLES_MAX) };
}
