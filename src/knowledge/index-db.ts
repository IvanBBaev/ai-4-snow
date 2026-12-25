// The SQLite query index of a knowledge build (B-602, DESIGN-REVIEW P3, analysis/01 §8):
// `index.db` next to the TSV files, built from them at discover with `node:sqlite` (no
// dependency). It holds the datasets `kb find`, `kb table` and `kb field` read, one SQLite
// table per dataset (`d_<dataset>`, the TSV's columns in order, rowid = file order), indexes on
// the lookup columns, and FTS5 word tables for `kb find` (`find_tables`, `find_fields`).
// The TSV files stay the truth and the fallback: without `node:sqlite` (or a SQLite without
// FTS5) discover skips the file with a notice, and
// a reader uses the TSV path whenever index.db is missing, unreadable or does not match the
// TSVs it was built from (sizes and mtimes are checked on open). Both paths give the same
// rows in the same order, so every view renders the same bytes.

import { closeSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";
import { removeTemp } from "../lock.js";
import { domainNames } from "./domains.js";
import { tokens } from "./find.js";
import { openRegular } from "./regular.js";
import { unescapeTsv } from "./staging.js";
import { currentBuild, domainNamesKept, isSeparatedBuild, type Row, type Snapshot } from "./store.js";
import { CODE_DATASETS, loadKnowledge, type Knowledge, type KnowledgeIndex } from "./view.js";

export const INDEX_DB_FILE = "index.db";
/** What SQLite looks for beside a database file. */
const SIDE_FILES = ["-journal", "-wal", "-shm"];
/** PRAGMA user_version of a complete index.db; a reader ignores any other. */
export const INDEX_DB_FORMAT = 1;

/** The datasets index.db holds, each with the column sets it indexes. */
const DATASETS: Record<string, string[][]> = {
  tables: [],
  fields: [["table"], ["field"]],
  choices: [["table", "field"]],
  overrides: [["table", "field"]],
  relations: [["target"]],
  business_rules: [["table"]],
  client_scripts: [["table"]],
  ui_actions: [["table"]],
  ui_policies: [["table"]],
  ui_policy_actions: [["policy"]],
  data_policies: [["table"]],
  data_policy_rules: [["policy"]],
  acls: [["table"]],
  db_view_tables: [["view"]],
  domains: [],
};
/** The datasets with FTS5 words for `kb find`, and the name column of each. */
const WORDS: Record<string, { name: string; label: string }> = {
  tables: { name: "name", label: "label" },
  fields: { name: "field", label: "label" },
};

type Sqlite = typeof import("node:sqlite");
export type SqliteStatus = { sqlite: Sqlite; reason?: undefined } | { sqlite?: undefined; reason: string };

let status: SqliteStatus | undefined;

const SQLITE_WARNING = /sqlite/i;

/**
 * `node:sqlite` with FTS5, or why it cannot be used. Loaded once per process; its
 * ExperimentalWarning (Node 22) is not printed, so nothing but the command's output appears.
 */
export function sqliteStatus(): SqliteStatus {
  if (status) return status;
  const emit = process.emitWarning;
  process.emitWarning = function (this: unknown, warning: string | Error, ...rest: unknown[]): void {
    const kind = typeof rest[0] === "string" ? rest[0] : (rest[0] as { type?: unknown } | undefined)?.type;
    if (kind === "ExperimentalWarning" && SQLITE_WARNING.test(String(warning))) return;
    (emit as (...args: unknown[]) => void).call(process, warning, ...rest);
  } as typeof process.emitWarning;
  try {
    const sqlite = process.getBuiltinModule("node:sqlite") as Sqlite | undefined;
    if (!sqlite) {
      status = { reason: `Node ${process.versions.node} has no node:sqlite; Node 22.13 or later has it` };
    } else {
      const probe = new sqlite.DatabaseSync(":memory:");
      try {
        probe.exec("CREATE VIRTUAL TABLE probe USING fts5(words)");
        status = { sqlite };
      } catch {
        status = { reason: `the SQLite in Node ${process.versions.node} has no FTS5` };
      } finally {
        probe.close();
      }
    }
  } catch (error) {
    status = { reason: `node:sqlite failed to load: ${(error as Error).message}` };
  } finally {
    process.emitWarning = emit;
  }
  return status;
}

/** Replaces the probed status (tests force the TSV fallback with it); undefined probes again. */
export function setSqliteStatus(next: SqliteStatus | undefined): void {
  status = next;
}

const quote = (name: string): string => `"${name.replace(/"/g, '""')}"`;
const tableOf = (dataset: string): string => quote(`d_${dataset}`);

/**
 * A find token as one FTS5 word: ASCII tokens as they are, others hex-encoded, so the
 * FTS5 tokenizer sees exactly find's tokens (find re-scores every candidate, so a rare
 * collision only adds a candidate).
 */
const ftsWord = (token: string): string => (/^[a-z0-9]+$/.test(token) ? token : `u${Buffer.from(token, "utf8").toString("hex")}`);

/** The FTS5 words of a row: the tokens of its label and of its name (underscores split it). */
const rowWords = (name: string, label: string): string => [...new Set([...tokens(label), ...tokens(name.replace(/_/g, " "))].map(ftsWord))].join(" ");

/** The FTS5 query for rows holding every token. */
const ftsQuery = (words: readonly string[]): string => [...new Set(words.map(ftsWord))].map((word) => `"${word}"`).join(" AND ");

const CHUNK = 1 << 20;

/** The lines of a TSV file, read in chunks (never the whole file), decoded as UTF-8; empty lines are skipped as readTsv does. */
function* tsvLines(file: string): Generator<string> {
  const fd = openRegular(file);
  try {
    const chunk = Buffer.allocUnsafe(CHUNK);
    let rest: Buffer = Buffer.alloc(0);
    for (;;) {
      const read = readSync(fd, chunk, 0, CHUNK, null);
      if (read === 0) break;
      const data = rest.length ? Buffer.concat([rest, chunk.subarray(0, read)]) : chunk.subarray(0, read);
      let at = 0;
      for (let nl = data.indexOf(10); nl >= 0; nl = data.indexOf(10, at)) {
        if (nl > at) yield data.toString("utf8", at, nl);
        at = nl + 1;
      }
      rest = Buffer.from(data.subarray(at));
    }
    if (rest.length) yield rest.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** Size of the TSV of `dataset` in `dir`, -1 when it does not exist. */
function tsvSize(dir: string, dataset: string): { size: number; mtimeMs: number } {
  try {
    const { size, mtimeMs } = statSync(path.join(dir, `${dataset}.tsv`));
    return { size, mtimeMs };
  } catch {
    return { size: -1, mtimeMs: 0 };
  }
}

export type IndexDbResult = { ok: true; ms: number } | { ok: false; reason: string };

/**
 * Builds `index.db` in `dir` from the TSV files there (a build folder being written).
 * Never throws: without a usable `node:sqlite`, or when the build fails, there is no
 * index.db and the reason says why.
 */
export function writeIndexDb(dir: string): IndexDbResult {
  const { sqlite, reason } = sqliteStatus();
  if (!sqlite) return { ok: false, reason };
  const started = performance.now();
  const file = path.join(dir, INDEX_DB_FILE);
  let db: DatabaseSync | undefined;
  try {
    rmSync(file, { force: true });
    // Created first, so it has the knowledge files' private mode (SQLite would use the umask).
    writeFileSync(file, "", { mode: 0o600 });
    db = new sqlite.DatabaseSync(file);
    db.exec("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA locking_mode = EXCLUSIVE");
    db.exec("CREATE TABLE info (dataset TEXT PRIMARY KEY, size INTEGER NOT NULL, columns TEXT NOT NULL)");
    const info = db.prepare("INSERT INTO info VALUES (?, ?, ?)");
    for (const [dataset, indexes] of Object.entries(DATASETS)) {
      const source = path.join(dir, `${dataset}.tsv`);
      const { size } = tsvSize(dir, dataset);
      if (size < 0) {
        info.run(dataset, -1, "[]");
        continue;
      }
      const lines = tsvLines(source);
      const words = WORDS[dataset];
      let header: string[];
      try {
        const first = lines.next();
        header = (first.done ? "" : first.value).split("\t");
        db.exec(`CREATE TABLE ${tableOf(dataset)} (${header.map((name) => `${quote(name)} TEXT NOT NULL`).join(", ")})`);
        const insert = db.prepare(`INSERT INTO ${tableOf(dataset)} VALUES (${header.map(() => "?").join(", ")})`);
        let wordInsert: StatementSync | undefined;
        let name = -1;
        let label = -1;
        if (words) {
          db.exec(`CREATE VIRTUAL TABLE ${quote(`find_${dataset}`)} USING fts5(words, content='', columnsize=0, detail=none)`);
          wordInsert = db.prepare(`INSERT INTO ${quote(`find_${dataset}`)} (rowid, words) VALUES (?, ?)`);
          name = header.indexOf(words.name);
          label = header.indexOf(words.label);
        }
        db.exec("BEGIN");
        let rowid = 0;
        for (const line of lines) {
          const cells = line.split("\t");
          const values: SQLInputValue[] = header.map((_, i) => unescapeTsv(cells[i] ?? ""));
          insert.run(...values);
          rowid++;
          if (wordInsert) wordInsert.run(rowid, rowWords(String(values[name] ?? ""), String(values[label] ?? "")));
        }
        db.exec("COMMIT");
      } finally {
        // Closes the TSV even when it was not read to the end (an open file blocks the build's rename on Windows).
        lines.return(undefined);
      }
      for (const columns of indexes) {
        if (!columns.every((column) => header.includes(column))) continue;
        db.exec(`CREATE INDEX ${quote(`i_${dataset}_${columns.join("_")}`)} ON ${tableOf(dataset)} (${columns.map(quote).join(", ")})`);
      }
      if (words) db.exec(`INSERT INTO ${quote(`find_${dataset}`)} (${quote(`find_${dataset}`)}) VALUES ('optimize')`);
      info.run(dataset, size, JSON.stringify(header));
    }
    // Last: a file without it is incomplete and never read.
    db.exec(`PRAGMA user_version = ${INDEX_DB_FORMAT}`);
    db.close();
    db = undefined;
    return { ok: true, ms: Math.round(performance.now() - started) };
  } catch (error) {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
    // One that stays without its user_version is taken by no reader.
    removeTemp(file);
    return { ok: false, reason: `building ${INDEX_DB_FILE} failed: ${(error as Error).message}` };
  }
}

/** The notice discover gives when a build has no index.db. */
export const indexNotice = (reason: string): string => `${INDEX_DB_FILE} was not built: ${reason}. kb reads the TSV files instead, which is slower`;

/** A row as readTsv gives it: a plain object, the TSV's columns in order. */
const plain = (row: Record<string, unknown>): Row => ({ ...row }) as Row;

/**
 * A map read from index.db: one key at a time, and whole (in file order, as the TSV path
 * builds it) only when it is iterated or sized.
 */
class LazyMap<V> implements ReadonlyMap<string, V> {
  private readonly cache = new Map<string, V | undefined>();
  private full: Map<string, V> | undefined;

  constructor(
    private readonly one: (key: string) => V | undefined,
    private readonly every: () => Map<string, V>,
    private readonly allKeys?: () => string[],
  ) {}

  get(key: string): V | undefined {
    if (this.full) return this.full.get(key);
    if (!this.cache.has(key)) this.cache.set(key, this.one(key));
    return this.cache.get(key);
  }

  has(key: string): boolean {
    return this.get(key) !== undefined;
  }

  get size(): number {
    return this.loaded().size;
  }

  keys(): MapIterator<string> {
    if (this.full || !this.allKeys) return this.loaded().keys();
    return new Map(this.allKeys().map((key) => [key, true])).keys();
  }

  values(): MapIterator<V> {
    return this.loaded().values();
  }

  entries(): MapIterator<[string, V]> {
    return this.loaded().entries();
  }

  forEach(callback: (value: V, key: string, map: ReadonlyMap<string, V>) => void, thisArg?: unknown): void {
    for (const [key, value] of this.loaded()) callback.call(thisArg, value, key, this);
  }

  [Symbol.iterator](): MapIterator<[string, V]> {
    return this.entries();
  }

  private loaded(): Map<string, V> {
    if (!this.full) {
      const all = this.every();
      // Values handed out already stay the same objects.
      for (const [key, value] of this.cache) if (value !== undefined && all.has(key)) all.set(key, value);
      this.full = all;
    }
    return this.full;
  }
}

function groupBy(rows: Row[], key: (row: Row) => string): Map<string, Row[]> {
  const map = new Map<string, Row[]>();
  for (const row of rows) {
    const k = key(row);
    const list = map.get(k);
    if (list) list.push(row);
    else map.set(k, [row]);
  }
  return map;
}

/** Every split of "<table>.<field>" at a dot (a key built from two columns that may hold dots). */
const splits = (key: string): Array<[string, string]> => {
  const out: Array<[string, string]> = [];
  for (let dot = key.indexOf("."); dot >= 0; dot = key.indexOf(".", dot + 1)) out.push([key.slice(0, dot), key.slice(dot + 1)]);
  return out;
};

/** An open index.db of one build. Close it when the command is done (an open file cannot be removed on Windows). */
export class IndexDb implements KnowledgeIndex {
  private readonly statements = new Map<string, StatementSync>();
  private readonly withField = new Map<string, ReadonlySet<string>>();
  private readonly grouped = new Map<string, Map<string, Row[]>>();
  private open = true;

  private constructor(
    private readonly db: DatabaseSync,
    /** The columns of each dataset; undefined for a dataset the build does not have. */
    private readonly columns: Map<string, string[] | undefined>,
  ) {}

  /** The index.db of the build in `dir` when node:sqlite is usable and the file matches the TSVs; else undefined. */
  static open(dir: string): IndexDb | undefined {
    const { sqlite } = sqliteStatus();
    if (!sqlite) return undefined;
    const file = path.join(dir, INDEX_DB_FILE);
    let indexMtime: number;
    try {
      // SQLite opens by path and with a wait, and a journal or a log beside the file too: a build has none (FIX-318).
      if (SIDE_FILES.some((side) => statSync(`${file}${side}`, { throwIfNoEntry: false })?.isFile() === false)) return undefined;
      const stat = statSync(file);
      if (!stat.isFile()) return undefined;
      indexMtime = stat.mtimeMs;
    } catch {
      return undefined;
    }
    let db: DatabaseSync;
    try {
      db = new sqlite.DatabaseSync(file, { readOnly: true });
    } catch {
      return undefined;
    }
    try {
      const version = (db.prepare("PRAGMA user_version").get() as { user_version?: unknown } | undefined)?.user_version;
      if (version !== INDEX_DB_FORMAT) throw new Error("incomplete or other format");
      const recorded = new Map(
        (db.prepare("SELECT dataset, size, columns FROM info").all() as Array<{ dataset: string; size: number; columns: string }>).map((row) => [
          row.dataset,
          row,
        ]),
      );
      const columns = new Map<string, string[] | undefined>();
      for (const dataset of Object.keys(DATASETS)) {
        const row = recorded.get(dataset);
        const tsv = tsvSize(dir, dataset);
        // An index.db from before this dataset joined (B-636): usable while the build has no such TSV.
        if (!row && tsv.size < 0) {
          columns.set(dataset, undefined);
          continue;
        }
        if (!row || row.size !== tsv.size || tsv.mtimeMs > indexMtime) throw new Error(`${dataset}.tsv changed`);
        columns.set(dataset, tsv.size < 0 ? undefined : (JSON.parse(row.columns) as string[]));
      }
      return new IndexDb(db, columns);
    } catch {
      db.close();
      return undefined;
    }
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.statements.clear();
    this.db.close();
  }

  private query(sql: string, ...params: SQLInputValue[]): Row[] {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return (statement.all(...params) as Array<Record<string, unknown>>).map(plain);
  }

  /** Every row of a dataset, in file order; [] when the build does not have it. */
  all(dataset: string): Row[] {
    return this.columns.get(dataset) ? this.query(`SELECT * FROM ${tableOf(dataset)} ORDER BY rowid`) : [];
  }

  rowsWhere(dataset: string, column: string, values: readonly string[]): Row[] {
    const columns = this.columns.get(dataset);
    if (!columns || !values.length) return [];
    // A column the dataset lacks reads as "" on the TSV path.
    if (!columns.includes(column)) return values.includes("") ? this.all(dataset) : [];
    const unique = [...new Set(values)];
    return this.query(`SELECT * FROM ${tableOf(dataset)} WHERE ${quote(column)} IN (${unique.map(() => "?").join(", ")}) ORDER BY rowid`, ...unique);
  }

  /**
   * Rows of a dataset keyed "<table>.<field>", in file order. Views ask for many fields of the
   * same few tables, so a table's rows are read once, grouped by field.
   */
  private rowsByPair(dataset: string, key: string): Row[] {
    const columns = this.columns.get(dataset);
    const pairs = splits(key);
    if (!columns?.includes("table") || !columns.includes("field") || !pairs.length) return [];
    const found = pairs.map(([table, field]) => this.byField(dataset, table).get(field)).filter((rows) => rows !== undefined);
    if (found.length < 2) return found[0] ?? [];
    // Two splits of one key both match (dots in names): file order across them.
    const where = pairs.map(() => `("table" = ? AND "field" = ?)`).join(" OR ");
    return this.query(`SELECT * FROM ${tableOf(dataset)} WHERE ${where} ORDER BY rowid`, ...pairs.flat());
  }

  private byField(dataset: string, table: string): Map<string, Row[]> {
    const key = `${dataset}\t${table}`;
    let grouped = this.grouped.get(key);
    if (!grouped) {
      grouped = groupBy(this.query(`SELECT * FROM ${tableOf(dataset)} WHERE "table" = ? ORDER BY rowid`, table), (row) => row.field ?? "");
      this.grouped.set(key, grouped);
    }
    return grouped;
  }

  findTables(words: readonly string[]): string[] {
    if (!words.length || !this.columns.get("tables")) return [];
    return this.query(
      `SELECT DISTINCT "name" FROM ${tableOf("tables")} WHERE rowid IN (SELECT rowid FROM "find_tables" WHERE "find_tables" MATCH ?)`,
      ftsQuery(words),
    ).map((row) => row.name ?? "");
  }

  findFields(words: readonly string[]): Row[] {
    if (!words.length || !this.columns.get("fields")) return [];
    return this.query(
      `SELECT * FROM ${tableOf("fields")} WHERE rowid IN (SELECT rowid FROM "find_fields" WHERE "find_fields" MATCH ?) ORDER BY rowid`,
      ftsQuery(words),
    );
  }

  tablesWithField(field: string): ReadonlySet<string> {
    let tables = this.withField.get(field);
    if (!tables) {
      const columns = this.columns.get("fields");
      const rows =
        columns?.includes("table") && columns.includes("field") ? this.query(`SELECT DISTINCT "table" FROM ${tableOf("fields")} WHERE "field" = ?`, field) : [];
      tables = new Set(rows.map((row) => row.table ?? ""));
      this.withField.set(field, tables);
    }
    return tables;
  }

  /**
   * The build as a Knowledge: tables and domains read whole, the large maps one key at a time.
   * `namesKept`: the build kept domain names (B-340, domainNamesKept); otherwise none is read.
   * `separated`: the instance is domain separated (isSeparatedBuild).
   */
  knowledge(namesKept = false, separated = false): Knowledge {
    const tables = new Map(this.all("tables").map((row) => [row.name ?? "", row]));
    const children = new Map<string, string[]>();
    for (const row of tables.values()) {
      if (!row.parent) continue;
      const list = children.get(row.parent);
      if (list) list.push(row.name ?? "");
      else children.set(row.parent, [row.name ?? ""]);
    }
    const some = (rows: Row[]): Row[] | undefined => (rows.length ? rows : undefined);
    const pairKey = (row: Row): string => `${row.table}.${row.field}`;
    const lazy: Record<string, Row[] | undefined> = {};
    const whole = (dataset: string): Row[] => (lazy[dataset] ??= this.all(dataset));
    const code = {} as Record<string, Row[]>;
    for (const dataset of CODE_DATASETS) Object.defineProperty(code, dataset, { enumerable: true, get: () => whole(dataset) });
    const kb: Knowledge = {
      tables,
      views: new LazyMap(
        (view) => some(this.rowsWhere("db_view_tables", "view", [view])),
        () => groupBy(whole("db_view_tables"), (row) => row.view ?? ""),
      ),
      fieldsByTable: new LazyMap(
        (table) => some(this.rowsWhere("fields", "table", [table])),
        () => groupBy(whole("fields"), (row) => row.table ?? ""),
      ),
      choices: new LazyMap(
        (key) => some(this.rowsByPair("choices", key)),
        () => groupBy(whole("choices"), pairKey),
      ),
      overrides: new LazyMap(
        // The TSV path keeps the last row of a key.
        (key) => this.rowsByPair("overrides", key).at(-1),
        () => new Map(whole("overrides").map((row) => [pairKey(row), row])),
        () => [...new Set(this.columns.get("overrides") ? this.query(`SELECT "table", "field" FROM ${tableOf("overrides")} ORDER BY rowid`).map(pairKey) : [])],
      ),
      get relations(): Row[] {
        return whole("relations");
      },
      children,
      code,
      domains: domainNames(namesKept ? this.all("domains") : [], namesKept),
      separated,
      index: this,
    };
    return kb;
  }
}

/**
 * The knowledge of a build for a read command: through index.db when it is usable, else read
 * from the TSV files (loadKnowledge). Pass the result to closeKnowledge when done.
 */
export function openKnowledge(instance: string, home?: string, build: Snapshot | undefined = currentBuild(instance, home)): Knowledge {
  const db = build ? IndexDb.open(build.dir) : undefined;
  if (db) {
    try {
      return db.knowledge(domainNamesKept(instance, home, build), isSeparatedBuild(instance, home, build));
    } catch {
      db.close();
    }
  }
  return loadKnowledge(instance, home, build);
}

export function closeKnowledge(kb: Knowledge): void {
  kb.index?.close();
}
