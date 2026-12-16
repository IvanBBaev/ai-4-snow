// Seeded edits of an instance's metadata on the fake Glide tables (B-323), for two readers:
// - test/refresh-oracle.test.js changes an instance (metadataSeed) step by step and compares a partial with a full read;
// - flagRate(rule) gives the share of ordinary edit sequences that a clone or restore rule flags. Such a rule ships only
//   at 1 % or less (OD-44 Q6; B-319, B-346).
// The same seed gives the same edits. How often each kind of edit comes is invented, not measured on an instance.
import { DATASETS, DOMAIN_FIELDS, DOMAIN_SCOPED, DOMAINS_DATASET, SESSION_ONLY } from "../../build/knowledge/extract.js";
import { REQUIRED_TABLES } from "../../build/knowledge/store.js";
import { Database, formatTime, hashId } from "../../eval/fake-glide/db.mjs";

/** When the clock of a seeded instance starts; its rows were last updated in the hours and days before. */
const START = Date.parse("2026-01-02T03:04:05Z");
const HOUR = 3_600_000;

export const SPECS = [...DATASETS, DOMAINS_DATASET];

/** A seeded generator: `below(n)` gives an integer from 0 to n - 1, `pick` an entry of a list. */
export function random(seed) {
  let a = seed | 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n) => Math.floor(next() * n);
  return { below, pick: (list) => list[below(list.length)] };
}

/** A value of each kind of column (DatasetSpec.kinds). */
const VALUES = {
  id: (field, n) => hashId(field, n),
  flag: () => "true",
  number: (_field, n) => String(n),
  query: (_field, n) => `state=${n}`,
  url: (_field, n) => `https://api.example.com/v${n}`,
  trigger: (_field, n) => JSON.stringify({ table: "incident", condition: `state=${n}` }),
};
/** What a dataset's own query asks of a row, and references that must hold. */
const FIXED = {
  sys_db_object: { super_class: "" },
  sys_choice: { inactive: "false", language: "en" },
  v_plugin: { active: "active" },
  sys_domain: { parent: "" },
};

/** Row `n` of a dataset's table, with a value in every column that discover reads but the dates. */
function rowOf(spec, n) {
  const row = {};
  for (const field of spec.fields) {
    const kind = spec.kinds[field];
    if (kind !== "date") row[field] = (VALUES[kind] ?? (() => `${field} ${n}`))(field, n);
  }
  return {
    ...row,
    ...(spec.fields.includes("sys_scope") ? { sys_scope: "global" } : {}),
    ...([...DOMAIN_SCOPED, ...SESSION_ONLY].includes(spec.file) ? { sys_domain: "global" } : {}),
    ...FIXED[spec.table],
    sys_id: hashId(spec.table, n),
  };
}

/** A fake-glide seed with `size(spec)` rows in the table of every dataset, updated an hour apart. */
export function metadataSeed(size, specs = SPECS) {
  const tables = {};
  for (const spec of specs) {
    const count = size(spec);
    // A session sees the SESSION_ONLY ones by domain too, though discover reads no domain column of theirs.
    const fields = [...DOMAIN_SCOPED, ...SESSION_ONLY].includes(spec.file) ? [...spec.fields, ...DOMAIN_FIELDS] : spec.fields;
    const at = (n) => ({ sys_updated_on: formatTime(START - (count - n + 1) * HOUR), sys_mod_count: "3" });
    tables[spec.table] = {
      fields: Object.fromEntries([...fields, ...Object.keys(FIXED[spec.table] ?? {})].map((field) => [field, {}])),
      rows: Array.from({ length: count }, (_, n) => ({ ...rowOf(spec, n), ...at(n) })),
    };
  }
  return { tables };
}

// --- the edits ----------------------------------------------------------------------------------------------

const byTable = (table) => SPECS.find((spec) => spec.table === table);
const EDITOR = { user: "editor.one" };
/** The column an edit writes: the last name of the dataset, which its query and the references do not use. */
const textField = (spec) => spec.fields.findLast((field) => spec.kinds[field] === "name");
/** A number no other edit has: every edit moves the clock. */
const stamp = (db) => db.now / 1000;

/** Time passes before the next edit: a second to two days. */
export const wait = (db, rand) => void (db.now += rand.pick([1, 60, 3600, 2 * 86_400]) * 1000);

/** A row a person may change or delete: never one of the tables every instance has. */
export const someRow = (db, rand, spec) => rand.pick(db.rows(spec.table).filter((row) => !REQUIRED_TABLES.includes(row.name)));

/** What an edit changes in a row of `spec`. */
export const change = (spec, db) => ({ [textField(spec)]: `edited ${stamp(db)}` });

export const edit = (db, row, changes = change(byTable(row.sys_class_name), db)) => db.edit(row, changes, EDITOR);

/** A new row, updated now unless `values` say otherwise. */
export function insert(db, spec, values = {}) {
  db.tick();
  return db.importRow(spec.table, { ...rowOf(spec, stamp(db)), ...values });
}

const SCRATCH = "x_acme_scratch";

/** A scratch application: its sys_scope row, two tables and their dictionary entries. */
export function createScratchApp(db) {
  const { sys_id: scope } = insert(db, byTable("sys_scope"), { scope: SCRATCH });
  for (const name of [`${SCRATCH}_item`, `${SCRATCH}_task`]) {
    insert(db, byTable("sys_db_object"), { name, sys_scope: scope });
    for (const element of ["number", "state"]) insert(db, byTable("sys_dictionary"), { name, element, sys_scope: scope });
  }
}

export const scratchApp = (db) => db.findBy("sys_scope", "scope", SCRATCH);

/** The application goes with every row in its scope. */
export function deleteScratchApp(db) {
  const { sys_id: scope } = scratchApp(db);
  for (const table of ["sys_dictionary", "sys_db_object"]) for (const row of db.rows(table).filter((r) => r.sys_scope === scope)) db.delete(row);
  db.delete(scratchApp(db));
}

// --- the ordinary-edit corpus ---------------------------------------------------------------------------------

const CORPUS = ["sys_scope", "sys_db_object", "sys_dictionary", "sys_choice", "sys_script", "sys_script_include"].map(byTable);
const CORPUS_SEED = metadataSeed(() => 5, CORPUS);

/** The ordinary edits: [share, kind, edit]. A scratch application and a run that is rolled back later take two turns. */
const EDITS = [
  [8, "edit", ({ db, rand, spec }) => edit(db, someRow(db, rand, spec))],
  [4, "insert", ({ db, spec }) => insert(db, spec)],
  [2, "delete", ({ db, rand, spec }) => db.delete(someRow(db, rand, spec))],
  [1, "scratch application", ({ db }) => (scratchApp(db) ? deleteScratchApp(db) : createScratchApp(db))],
  [1, "XML import with old times", ({ db, rand, spec }) => importXml(db, rand, spec)],
  [
    1,
    "journaled run and its rollback",
    (at) => {
      const { db, rand, spec } = at;
      if (at.undo) db.rollBack(at.undo);
      at.undo = at.undo ? undefined : db.recorded(() => edit(db, someRow(db, rand, spec)));
    },
  ],
];
const TURNS = EDITS.flatMap(([share, kind, run]) => Array(share).fill({ kind, run }));

/** An XML import keeps the times of the file: a new row, and a newer version of a row that is there, both updated a month ago. */
function importXml(db, rand, spec) {
  const old = { sys_updated_on: formatTime(START - 30 * 24 * HOUR) };
  const row = someRow(db, rand, spec);
  insert(db, spec, old);
  db.importRow(spec.table, { ...row, ...change(spec, db), ...old, sys_mod_count: String(Number(row.sys_mod_count) + 1) });
}

/** What a check can know of each table: its row count, latest update, SUM of sys_mod_count, and each row's own two. */
function fingerprint(db) {
  const tables = {};
  for (const { table } of CORPUS) {
    const rows = new Map(db.rows(table).map((row) => [row.sys_id, { updated: row.sys_updated_on, modCount: Number(row.sys_mod_count) }]));
    const all = [...rows.values()];
    tables[table] = {
      count: all.length,
      updated: all.reduce((max, row) => (row.updated > max ? row.updated : max), ""),
      modCounts: all.reduce((sum, row) => sum + row.modCount, 0),
      rows,
    };
  }
  return tables;
}

/**
 * The ordinary-edit sequence of `seed`: up to 20 edits, each `{ kind, journaled, before, after }` with the fingerprint
 * of every table around it. `journaled`: the edit is a rollback that the journal knows.
 */
export function* editSequence(seed) {
  const rand = random(seed);
  const at = { db: new Database(CORPUS_SEED, { now: START }), rand };
  let before = fingerprint(at.db);
  for (let left = 1 + rand.below(20); left > 0; left--) {
    wait(at.db, rand);
    at.spec = rand.pick(CORPUS.slice(1));
    const { kind, run } = rand.pick(TURNS);
    const journaled = kind.startsWith("journaled") && at.undo !== undefined;
    run(at);
    const after = fingerprint(at.db);
    yield { kind, journaled, before, after };
    before = after;
  }
}

/**
 * The share (0 to 1) of `sequences` ordinary edit sequences that `rule` flags: `rule(edit)` is true for at least one edit
 * of the sequence (see editSequence).
 */
export function flagRate(rule, sequences = 500) {
  let flagged = 0;
  for (let seed = 1; seed <= sequences; seed++)
    for (const step of editSequence(seed))
      if (rule(step)) {
        flagged++;
        break;
      }
  return flagged / sequences;
}
