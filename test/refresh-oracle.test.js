// "Partial = full" (B-323): after any change of the instance, `discover --incremental` gives what a full discover gives. A
// dataset whose merged rows diverge from the instance's is read again in full, alone (B-329); what only a full read can
// show reads everything and says why, in the same discover until it stops for the consent a full discover asks for.
// - The oracle: seeded sequences of changes on the fake Glide runtime, each refreshed and compared with a full discover.
// - The guards of src/knowledge/incremental.ts: one named test each, which fails when the guard is removed.
// - The named cases that diverge today, as todo with the item that closes them.
// - The ordinary-edit corpus and flagRate(), which a clone or restore rule must pass at 1 % or less (OD-44 Q6).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { discover } from "../build/knowledge/discover.js";
import { DATASETS, datasetsFor, DOMAIN_SCOPED, extract, SESSION_ONLY } from "../build/knowledge/extract.js";
import {
  carryFailed,
  CHANGED_ORDER,
  CODE_METADATA,
  GUARD_DATASETS,
  OVERLAP_SECONDS,
  planIncremental,
  rawRows,
  specHash,
  UNKNOWN_ORDER,
} from "../build/knowledge/incremental.js";
import { readLines, tsvLine } from "../build/knowledge/staging.js";
import { currentBuild, FORMAT_VERSION, knowledgeDir, MIN_TABLES, RAW_DIR, readTsv, REQUIRED_TABLES } from "../build/knowledge/store.js";
import { MASK_VERSION } from "../build/mask/index.js";
import { formatTime } from "../eval/fake-glide/db.mjs";
import { createRuntime, hashId } from "../eval/fake-glide/index.mjs";
import {
  change,
  createScratchApp,
  deleteScratchApp,
  edit,
  flagRate,
  insert,
  metadataSeed,
  random,
  scratchApp,
  someRow,
  SPECS,
  wait,
} from "./support/edit-corpus.mjs";
import { glideSession, sameKnowledge } from "./support/knowledge.mjs";
import { tempDir } from "./support/tmp.mjs";

const specOf = (file) => SPECS.find((spec) => spec.file === file);
const DAY = 86_400_000;
const HOUR = 3_600_000;
const HOSTS = ["dev1.service-now.com", "example.service-now.com"];
const [TOP, ACME, BETA] = ["top", "acme", "beta"].map((name) => hashId("domain", name));

/** By dataset: the rows that only the raw rows folder `dir` of a build holds and the ones that only `read`, a full read, gave. */
function differences(dir, read) {
  const found = {};
  for (const file of new Set([...readdirSync(dir).map((name) => path.basename(name, ".tsv")), ...Object.keys(read)])) {
    const build = existsSync(path.join(dir, `${file}.tsv`)) ? [...readLines(path.join(dir, `${file}.tsv`))] : ["no dataset"];
    const full = read[file]?.map((row) => tsvLine(row).slice(0, -1)) ?? ["no dataset"];
    if (build.join("\n") === full.join("\n")) continue;
    const [onlyBuild, onlyFull] = [build.filter((line) => !full.includes(line)), full.filter((line) => !build.includes(line))];
    found[file] = { onlyBuild, onlyFull, ...(onlyBuild.length || onlyFull.length ? {} : { order: "differs" }) };
  }
  return found;
}

/** Datasets that each have a path of their own in a refresh: read in full every time, required, filtered by a query. */
const ALWAYS = ["scopes", "plugins", "tables", "fields", "choices"];

/** Code metadata, by name: read in full by every refresh (CODE_METADATA, B-328). */
const CODE = ["business_rules", "script_includes", "client_scripts", "ui_actions", "flows", "flow_triggers"];

/** The datasets whose records a session sees by its domain. */
const PER_DOMAIN = [...DOMAIN_SCOPED, ...SESSION_ONLY];

/**
 * An instance on the fake Glide runtime with rows in every dataset, and its knowledge. `datasets`: the specs it is read
 * with, by default those of ALWAYS and one of each domain scope. `options`: more options of the fake's seed.
 */
function instance(datasets = [...ALWAYS, "business_rules", "ui_policies"].map(specOf), options = {}) {
  const seed = metadataSeed((spec) => ({ tables: MIN_TABLES + 5, fields: MIN_TABLES + 45, choices: 5, domains: 0 })[spec.file] ?? 4);
  const choices = seed.tables.sys_choice.rows;
  choices[1].language = "de"; // outside the query of the dataset
  choices[3].name = choices[4].name; // two choices of one table
  // ACME and BETA see as many records as each other, and not the same ones.
  for (const { table } of PER_DOMAIN.map(specOf)) seed.tables[table].rows.forEach((row, n) => (row.sys_domain = ["global", TOP, ACME, BETA][n % 4]));
  ["task", "sys_user"].forEach((name, i) => (seed.tables.sys_db_object.rows[i].name = name));
  seed.tables.sys_domain.rows = [
    { sys_id: TOP, name: "TOP", parent: "" },
    { sys_id: ACME, name: "ACME", parent: TOP },
    { sys_id: BETA, name: "BETA", parent: TOP },
  ].map((row, n) => ({ ...row, sys_updated_on: `2025-12-0${n + 1} 00:00:00` }));
  seed.properties = { instance_name: "dev1", "glide.buildtag": "glide-test-1" };
  // A loaded machine must not stop a script: the fake counts wall time.
  const runtime = createRuntime({ seed: { ...seed, ...options }, timeoutMs: 120_000 });
  // One application is from the store, so a change of it guards a refresh (B-329); the fake keeps it with the others.
  runtime.db.rows("sys_scope")[0].sys_class_name = STORE_APP;
  const session = glideSession(runtime);
  const home = tempDir("ai4snow-oracle-");
  const at = {
    db: runtime.db,
    session,
    home,
    host: HOSTS[0],
    datasets,
    /** A discover into the instance's knowledge, or into another `home`. */
    async discover(options = {}) {
      const profile = { name: "dev", baseUrl: `https://${at.host}`, user: "admin", password: "pw", protected: false, file: "" };
      const result = await discover(profile, { session, datasets: at.datasets, home, ...options });
      assert.equal(result.ok, true, result.message);
      return result;
    },
    /** What a full read of the instance gives now: the raw rows by dataset. */
    async read() {
      return (await session((executor) => extract(executor, undefined, at.datasets))).value.datasets;
    },
    /** The first build, by a full discover. `full` is what the last read of the instance gave. */
    async build() {
      at.last = await at.discover();
      at.full = await at.read();
      return at;
    },
    /**
     * Refreshes the knowledge: in part, reading again in full the datasets that `expect.again` names (B-329), or in full
     * for the reason `expect` when it is one. A refresh in part names the code metadata it read in full (B-328). Either
     * way the new build holds the raw rows, from which every other file of a build is made, that a full read gives.
     */
    async refresh(expect) {
      at.last = await at.discover({ incremental: true });
      const { mode, reason: given = "", readInFull = [], fallback = [] } = at.last.refresh;
      const full = expect instanceof RegExp;
      assert.equal(mode, full ? "full" : "incremental", full ? `expected ${expect}` : given);
      if (full) assert.match(given, expect);
      // FIX-259: `mayAgain` names the datasets that may be read again because no page showed how the instance orders their
      // sys_ids; each other dataset read again is one `again` names, for its diverged rows or for that order, or for the
      // reason `why` gives it.
      const may = new Set(expect?.mayAgain ?? []);
      assert.deepEqual(
        fallback
          .map(({ dataset }) => dataset)
          .filter((dataset) => !may.has(dataset))
          .toSorted(),
        [...(expect?.again ?? [])].toSorted(),
        "the datasets read again",
      );
      for (const { dataset, reason } of fallback) {
        const why = expect?.why?.[dataset];
        assert.ok(why ? reason === why : reason === UNKNOWN_ORDER || (!may.has(dataset) && DIVERGED.test(reason)), `${dataset}: ${reason}`);
      }
      assert.ok(!at.last.meta.warnings.some((warning) => warning.includes("rows were read")), "no dataset was read short");
      const code = full ? [] : at.datasets.filter(({ file, table }) => CODE_METADATA.includes(file) && at.db.hasTable(table));
      assert.deepEqual(
        readInFull.map(({ dataset }) => dataset),
        code.map(({ file }) => file),
      );
      at.full = await at.read();
      assert.deepEqual(differences(path.join(at.last.dir, RAW_DIR), at.full), {});
      return at.last;
    },
    /** Nothing changed since the last refresh: another one, in part or in full, publishes nothing (B-330). */
    async unchanged(incremental = true) {
      const { buildId } = at.last.meta;
      const last = at.last;
      at.last = incremental ? await at.refresh() : await at.discover();
      assert.deepEqual([at.last.published, at.last.meta.buildId, at.last.dir], [false, buildId, last.dir]);
      assert.equal(at.last.pages, undefined);
      return at.last;
    },
    /** The current build is the one a full discover writes, in everything sameKnowledge compares. */
    async sameAsFull() {
      sameKnowledge(at.last, await at.discover({ home: path.join(home, "full") }));
    },
    rows: (file) => readTsv("dev", file, home),
  };
  return at;
}

/** Why a merged dataset is read again in full (B-329): its rows do not match the instance's count. */
const DIVERGED = /^diverged: \d+ rows on the instance, \d+ after merging the changed ones; rows were deleted, or loaded with older timestamps$/;
/** What a deletion asks for: its dataset is read again, but code metadata is read in full every time, so its row just goes (B-328). */
const deletedFrom = (file) => (CODE_METADATA.includes(file) ? undefined : { again: [file] });
/** The class of a store application's sys_scope row: only these guard a refresh (B-329). */
const STORE_APP = "sys_store_app";
const SCOPES = /^the store applications \(sys_scope rows of class sys_store_app\) changed$/;
const PLUGINS = /^the active plugins changed$/;
const IDENTITY = /^the instance name or id changed since the current build \(a clone or reset is suspected\)$/;
const ONE_SIDED = (name) => new RegExp(`only one of them reports an ${name}$`);
const SEPARATION = /^domain separation changed since the current build$/;
const HOST = /^the current build is of host /;
const BUILD = /^the instance build changed \(/;
const MASKED = /^the current build was masked by an older version \(masking \d+, now \d+\)/;
const MASKED_NEWER = /^the current build was masked by a newer ai-4-snow \(masking \d+, this one has \d+\)/;

// --- the oracle -----------------------------------------------------------------------------------------------

const idOf = (file, row) => row[specOf(file).fields.indexOf("sys_id")];
/** The last read of the instance gave this row of a dataset. */
const isRead = (at, file, row) => Boolean(at.full[file]?.some((read) => idOf(file, read) === row.sys_id));
const readRows = (at, spec) => at.db.rows(spec.table).filter((row) => isRead(at, spec.file, row));
/** A dataset of `files` (by default any) that an edit may change: no guard, its table is there and has rows. */
const anySpec = ({ db, datasets }, rand, files) =>
  rand.pick(
    datasets.filter(
      ({ file, table }) => !Object.hasOwn(GUARD_DATASETS, file) && (!files || files.includes(file)) && db.hasTable(table) && db.rows(table).length > 0,
    ),
  );

/** The time `seconds` before the latest update of the rows of a dataset that its last read gave, by the database. */
function beforeLast(at, file, seconds) {
  const times = readRows(at, specOf(file)).map((row) => row.sys_updated_on);
  return formatTime(Date.parse(`${times.sort().at(-1).replace(" ", "T")}Z`) - seconds * 1000);
}

/** A new sys_id with capitals that has another place among the rows of a dataset by code than without regard to case. */
function idWithCapitals(at, file, rand) {
  const ids = at.full[file].map((row) => idOf(file, row));
  const place = (id, key) => ids.filter((other) => key(other) < key(id)).length;
  for (let i = 0; i < 100; i++) {
    const id = hashId(at.db.now, i).replace(/[a-f]/g, (c) => (rand.below(2) ? c.toUpperCase() : c));
    if (place(id, (text) => text) !== place(id, (text) => text.toLowerCase())) return id;
  }
  return undefined;
}

/** The table of an optional dataset goes, or comes back with the rows it had. */
function toggleTable(at, table) {
  const { tables, cache } = at.db;
  if (at.gone) tables.set(at.gone.name, at.gone);
  else tables.delete(table.name);
  at.gone = at.gone ? undefined : table;
  cache.fields.clear();
  cache.family.clear();
}

/**
 * Each change of the instance or of the tool: it returns the reason for which the refresh must read everything, if any.
 * A change that is not possible now (a table cannot go twice) does nothing.
 */
const MUTATIONS = {
  insert: (at, rand) => void insert(at.db, anySpec(at, rand)),
  "insert a sys_id with capitals"(at, rand) {
    const spec = anySpec(at, rand);
    const id = idWithCapitals(at, spec.file, rand);
    if (!id) return undefined;
    insert(at.db, spec, { sys_id: id });
    // FIX-259: it goes elsewhere by code than without regard to case, so unless a page shows the order, its dataset is
    // read again in full; that read shows it, and later refreshes merge in it.
    return { mayAgain: [spec.file] };
  },
  update: (at, rand) => void edit(at.db, someRow(at.db, rand, anySpec(at, rand))),
  "update inside the overlap"(at, rand) {
    const spec = anySpec(at, rand);
    const row = rand.pick(readRows(at, spec));
    if (row) at.db.importRow(spec.table, { ...row, ...change(spec, at.db), sys_updated_on: beforeLast(at, spec.file, rand.below(OVERLAP_SECONDS + 1)) });
  },
  delete(at, rand) {
    const spec = anySpec(at, rand);
    const row = someRow(at.db, rand, spec);
    at.db.delete(row);
    return isRead(at, spec.file, row) ? deletedFrom(spec.file) : undefined;
  },
  "delete one row and insert another"(at, rand) {
    const spec = specOf("fields");
    at.db.delete(someRow(at.db, rand, spec));
    insert(at.db, spec);
    return { again: ["fields"] };
  },
  "a choice leaves the query"(at, rand) {
    const row = rand.pick(readRows(at, specOf("choices")));
    if (!row) return undefined;
    edit(at.db, row, { inactive: "true" });
    return { again: ["choices"] };
  },
  "a choice enters the query"(at, rand) {
    const row = rand.pick(at.db.rows("sys_choice").filter(({ inactive }) => inactive === "true"));
    if (row) edit(at.db, row, { inactive: "false" });
  },
  "a record moves to another domain"(at, rand) {
    const spec = at.db.sessionDomain && anySpec(at, rand, PER_DOMAIN);
    if (!spec) return undefined;
    const row = someRow(at.db, rand, spec);
    edit(at.db, row, { sys_domain: rand.pick(["global", TOP, ACME, BETA].filter((id) => id !== row.sys_domain)) });
    return isRead(at, spec.file, row) && !at.db.visibleDomains().has(row.sys_domain) ? deletedFrom(spec.file) : undefined;
  },
  "domain separation is switched on"({ db }) {
    if (db.sessionDomain) return undefined;
    db.sessionDomain = ACME;
    return SEPARATION;
  },
  "domain separation is switched off"({ db }) {
    if (!db.sessionDomain) return undefined;
    db.sessionDomain = "";
    return SEPARATION;
  },
  "the session moves to another domain"({ db }) {
    if (db.sessionDomain) db.sessionDomain = db.sessionDomain === ACME ? BETA : ACME;
  },
  // A custom application's own records come with their own times: no full read (B-329).
  "a scratch application is created"({ db }) {
    if (scratchApp(db)) return undefined;
    createScratchApp(db);
    return undefined;
  },
  "a scratch application is deleted"(at) {
    const app = scratchApp(at.db);
    if (!app) return undefined;
    // Its tables and their fields go with it: each dataset that had read one of them is read again.
    const again = ["tables", "fields"].filter((file) => at.db.rows(specOf(file).table).some((row) => row.sys_scope === app.sys_id && isRead(at, file, row)));
    deleteScratchApp(at.db);
    return { again };
  },
  "an application is updated"({ db }, rand) {
    const row = someRow(db, rand, specOf("scopes"));
    edit(db, row, { version: `2.${db.now}` });
    return row.sys_class_name === STORE_APP ? SCOPES : undefined;
  },
  "a plugin is switched"({ db }, rand) {
    const row = someRow(db, rand, specOf("plugins"));
    edit(db, row, { active: row.active === "active" ? "inactive" : "active" });
    return PLUGINS;
  },
  "a host re-point"(at) {
    at.host = HOSTS.find((host) => host !== at.host);
    return HOST;
  },
  "a clone"({ db }) {
    db.properties.instance_name = `dev${db.now}`;
    return IDENTITY;
  },
  "an upgrade"({ db }) {
    db.properties["glide.buildtag"] = `glide-test-${db.now}`;
    return BUILD;
  },
  "an optional table goes"(at, rand) {
    if (!at.gone) toggleTable(at, at.db.tables.get(rand.pick(at.datasets.filter((spec) => spec.optional && spec.file !== "plugins")).table));
  },
  "an optional table comes back"(at) {
    if (at.gone) toggleTable(at);
  },
  "another dataset spec"(at) {
    const { query } = specOf("choices");
    const changed = at.datasets.find((spec) => spec.file === "choices").query === query ? query.replace("^language=en", "") : query;
    at.datasets = at.datasets.map((spec) => (spec.file === "choices" ? { ...spec, query: changed } : spec));
  },
  "another page size"(at, rand) {
    const { pageSize: before } = at.datasets.find((spec) => spec.file === "fields");
    const pageSize = rand.pick([7, 50, 10_000].filter((size) => size !== before));
    at.datasets = at.datasets.map((spec) => (spec.file === "fields" ? { ...spec, pageSize } : spec));
  },
  "another masking version"(at) {
    const file = path.join(at.last.dir, "meta.json");
    const meta = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...meta, masking: meta.masking - 1 }));
    return MASKED;
  },
  nothing: () => undefined,
};

/** The changes that no row shows: they change where the knowledge comes from or how it is read. */
const NO_ROWS = ["a host re-point", "a clone", "an upgrade", "another page size", "another masking version"];
const settings = (at) =>
  JSON.stringify([at.host, at.db.properties, at.datasets, JSON.parse(readFileSync(path.join(at.last.dir, "meta.json"), "utf8")).masking]);
/** Everything a build is made from: what the last full read gave, the settings and the session's domain. */
const stateOf = (at) => JSON.stringify([at.full, settings(at), at.db.sessionDomain]);
/** The raw rows the last read gave, but for the domains: those differ for every session. */
const rowsRead = (at) => JSON.stringify({ ...at.full, domains: undefined });

/** The last change of a sequence, and it stays incremental: in every dataset a row is edited and one inserted, and a domain comes. */
function changeAll(at, rand) {
  for (const spec of at.datasets) {
    if (Object.hasOwn(GUARD_DATASETS, spec.file)) continue;
    const row = rand.pick(readRows(at, spec).filter(({ name }) => !REQUIRED_TABLES.includes(name)));
    if (row) edit(at.db, row);
    insert(at.db, spec);
  }
  if (at.db.sessionDomain) insert(at.db, specOf("domains"), { parent: at.db.sessionDomain });
}

/** In every `npm test`. A change that the seeds do not make fails the last test of this part: choose other seeds. */
const SEEDS = [3, 41, 210, 256];
/** The changes made with an effect: on what a full read gives or, for NO_ROWS, on the settings. */
const made = new Set(["nothing"]);

for (const seed of SEEDS) {
  test(`seed ${seed}: after each change an incremental refresh equals a full discover, or reads everything for the expected reason`, async () => {
    const rand = random(seed);
    // Half the datasets, so half the files to write; the four seeds have four remainders, so they read every dataset.
    const others = DATASETS.filter((spec) => !ALWAYS.includes(spec.file)).filter((_, i) => i % 4 === seed % 4);
    const at = instance([...ALWAYS.map(specOf), ...others]);
    at.db.sessionDomain = rand.pick(["", ACME]);
    const done = [];
    const make = async (name, mutation = MUTATIONS[name]) => {
      wait(at.db, rand);
      done.push(name);
      const effect = NO_ROWS.includes(name) ? settings : rowsRead;
      const before = effect(at);
      const [full, state] = [at.full, stateOf(at)];
      const reason = mutation(at, rand);
      const set = effect(at);
      const changed = stateOf(at) !== state;
      await at.refresh(reason);
      // B-330: a build is published when, and only when, something it is made from changed.
      assert.equal(at.last.published, changed || JSON.stringify(at.full) !== JSON.stringify(full), `published after "${name}"`);
      // Every other time a second refresh follows, and the next change is read from where that one stopped.
      if (done.length % 2) await at.unchanged();
      if ((NO_ROWS.includes(name) ? set : effect(at)) !== before) made.add(name);
    };
    try {
      await at.build();
      for (let left = 10 + rand.below(9); left > 0; left--) await make(rand.pick(Object.keys(MUTATIONS)));
      if (at.gone) await make("an optional table comes back");
      await make("a row edited and one inserted in every dataset", changeAll);
      await at.sameAsFull();
    } catch (error) {
      throw new Error(`seed ${seed}, change ${done.length}: ${error.message}\n  after: ${done.join("; ")}`, { cause: error });
    }
  });
}

test("the seeds read every dataset, and make every change at least once with an effect", () => {
  assert.equal(new Set(SEEDS.map((seed) => seed % 4)).size, 4);
  assert.deepEqual(
    Object.keys(MUTATIONS).filter((name) => !made.has(name)),
    [],
  );
});

// --- the guards -----------------------------------------------------------------------------------------------

/** Times well before every watermark. */
const LONG_AGO = { sys_updated_on: "2025-11-01 00:00:00" };

const PLANNED_AT = Date.parse("2026-01-02T00:00:00Z");
/** A dataset without a sys_id column that is no guard. */
const KEYLESS = { file: "keyless", table: "x_acme_keyless", query: "", fields: ["name"], kinds: { name: "name" }, pageSize: 10 };

/**
 * planIncremental for a build that can be refreshed, after `change` of its input: a domain-separated instance in ACME,
 * every dataset recorded as last updated on 2026-01-01 10:00:00.
 */
function plan(change = () => undefined) {
  const dir = tempDir("ai4snow-plan-");
  mkdirSync(path.join(dir, RAW_DIR));
  const info = { build: "glide-test-1", instanceName: "dev1", instanceId: hashId("instance"), domainSeparated: true, sessionDomain: ACME };
  const specs = [...datasetsFor(info), KEYLESS];
  const refresh = { mode: "full", datasets: {} };
  for (const spec of specs) {
    writeFileSync(path.join(dir, RAW_DIR, `${spec.file}.tsv`), "");
    refresh.datasets[spec.file] = { count: 0, updated: "2026-01-01 10:00:00", spec: specHash(spec) };
  }
  const meta = {
    format: FORMAT_VERSION,
    host: HOSTS[0],
    platformBuild: info.build,
    masking: MASK_VERSION,
    identity: { instanceName: info.instanceName, instanceId: info.instanceId },
    domainSeparated: true,
    discoveredAt: "2026-01-01T10:00:00Z",
    refresh,
  };
  const input = { base: { id: "b1", dir }, meta, host: HOSTS[0], info, specs, now: PLANNED_AT, fullEveryDays: 30 };
  change(input);
  return planIncremental(input);
}

test("guard: a build that can be refreshed is read from five minutes before its last update, except the guards, the code metadata and a dataset without a sys_id", () => {
  const { since } = plan();
  const files = datasetsFor({ domainSeparated: true, sessionDomain: ACME }).map((spec) => spec.file);
  assert.deepEqual(
    Object.keys(since),
    files.filter((file) => !["scopes", "plugins", ...CODE].includes(file)),
  );
  assert.deepEqual([...new Set(Object.values(since))], ["2026-01-01 09:55:00"]);
});

/** [guard, what breaks it, the reason]: why planIncremental wants a full discover. */
const REFUSALS = [
  ["an instance without a build", (input) => (input.base = undefined), /^there is no knowledge to refresh yet$/],
  ["a build whose meta.json cannot be read", (input) => (input.meta = undefined), /^there is no knowledge to refresh yet$/],
  ["a build in the flat layout of older versions", (input) => (input.base.id = "legacy"), /^the current build keeps no rows to merge into/],
  ["a build without a refresh record", (input) => delete input.meta.refresh, /^the current build keeps no rows to merge into/],
  [
    "a build of an older knowledge format (B-329)",
    (input) => (input.meta.format = FORMAT_VERSION - 1),
    new RegExp(`^the current build has an older knowledge format \\(format ${FORMAT_VERSION - 1}, now ${FORMAT_VERSION}\\)$`),
  ],
  ["another host", (input) => (input.host = HOSTS[1]), HOST],
  ["a build masked before masking versions", (input) => delete input.meta.masking, MASKED],
  ["a build of an older masking version", (input) => (input.meta.masking -= 1), MASKED],
  ["a build of a newer masking version", (input) => (input.meta.masking += 1), MASKED_NEWER],
  ["another instance build", (input) => (input.info.build = "glide-test-2"), BUILD],
  ["another instance_name", (input) => (input.info.instanceName = "dev2"), IDENTITY],
  ["another instance_id", (input) => (input.info.instanceId = hashId("another instance")), IDENTITY],
  ["an instance_name on one side only", (input) => (input.info.instanceName = ""), ONE_SIDED("instance_name")],
  ["an instance_id on one side only", (input) => delete input.meta.identity.instanceId, ONE_SIDED("instance_id")],
  ["domain separation switched off", (input) => (input.info.domainSeparated = false), SEPARATION],
  ["domain separation that could not be read", (input) => (input.info.domainSeparated = null), SEPARATION],
  [
    "a full discover over the age limit",
    (input) => (input.now += 31 * DAY),
    /^the last full discover was 31 days ago \(limit 30, AI4SNOW_KB_FULL_EVERY_DAYS\)$/,
  ],
  [
    "a refresh of yesterday on a full discover over the age limit",
    (input) => (input.meta.refresh = { ...input.meta.refresh, mode: "incremental", fullAt: "2025-12-01T10:00:00Z" }),
    /^the last full discover was 31 days ago/,
  ],
  ["a build without any watermark", (input) => (input.meta.refresh.datasets = {}), /^no dataset of the current build records when it was last updated$/],
];

for (const [guard, change, reason] of REFUSALS) {
  test(`guard: a full discover is needed for ${guard}`, () => {
    assert.match(plan(change).reason ?? "a plan", reason);
  });
}

/** Changes the spec of a dataset, and its watermark with it: the build was read with the changed spec. */
function respec(input, file, changes) {
  const spec = Object.assign(
    input.specs.find((found) => found.file === file),
    changes,
  );
  input.meta.refresh.datasets[file].spec = specHash(spec);
}
/** The hash of a spec as it was before it covered the masking version (B-250). */
const hashBeforeMasking = (spec) => createHash("sha256").update(JSON.stringify(spec)).digest("hex").slice(0, 16);

/** A spec as an older version read it, before it had the column `field`. */
const withoutColumn = (spec, field) => {
  assert.ok(spec.fields.includes(field), field);
  const { [field]: _kind, ...kinds } = spec.kinds;
  return { ...spec, fields: spec.fields.filter((name) => name !== field), kinds };
};

/** [guard, dataset, what breaks it]: why one dataset is read in full while the others are read from their watermark. */
const IN_FULL = [
  ["read in an unknown domain", "ui_policies", (input) => respec(input, "ui_policies", { sessionDomain: "" })],
  ["read in every domain", "domains", (input) => respec(input, "domains", { domains: "all" })],
  ["without a watermark", "choices", (input) => delete input.meta.refresh.datasets.choices],
  ["whose spec changed", "choices", (input) => (input.meta.refresh.datasets.choices.spec = specHash({ ...specOf("choices"), query: "" }))],
  ["read without a column", "choices", (input) => (input.meta.refresh.datasets.choices.spec = specHash(withoutColumn(specOf("choices"), "sequence")))],
  ["masked before its hash covered the masking", "choices", (input) => (input.meta.refresh.datasets.choices.spec = hashBeforeMasking(specOf("choices")))],
  ["that was empty, so without a latest update", "choices", (input) => (input.meta.refresh.datasets.choices.updated = "")],
  ["whose raw rows are gone", "choices", (input) => rmSync(rawRows(input.base, "choices"))],
];

for (const [guard, file, change] of IN_FULL) {
  test(`guard: a dataset ${guard} is read in full, the others from their last update`, () => {
    const { since, reason } = plan(change);
    assert.deepEqual([reason, since?.[file], since?.fields], [undefined, undefined, "2026-01-01 09:55:00"]);
  });
}

/** An instance with a build, and time gone by since. */
async function built(datasets, options) {
  const at = await instance(datasets, options).build();
  at.db.now += 2 * DAY;
  return at;
}

/** A session whose first page of `table` lacks `key` (`count` or `updated`), as when its GlideAggregate fails. */
const without = (key, table, session) => (work) =>
  session((executor) =>
    work({
      ...executor,
      async exec(body) {
        const answer = await executor.exec(body);
        if (body.includes(`var T = "${table}"`)) delete answer.result[key];
        return answer;
      },
    }),
  );

const editRow = (at, file, changes) => edit(at.db, at.db.rows(specOf(file).table).at(-1), changes);

test("guard: a changed store application reads everything; a custom application's new version is read as any edit (B-329)", async () => {
  const at = await built();
  const [store, custom] = [STORE_APP, "sys_scope"].map((name) => at.db.rows("sys_scope").find((row) => row.sys_class_name === name));
  edit(at.db, custom, { version: "2.0" });
  await at.refresh();
  edit(at.db, store, { version: "2.0" });
  await at.refresh(SCOPES);
});

test("guard: applications that the build read with other columns are compared whole, so a store application that went still reads everything (B-329)", async () => {
  const at = await built();
  at.datasets = at.datasets.map((spec) => (spec.file === "scopes" ? withoutColumn(spec, "vendor") : spec));
  edit(
    at.db,
    at.db.rows("sys_scope").find((row) => row.sys_class_name === STORE_APP),
    { sys_class_name: "sys_scope" },
  );
  await at.refresh(/^the store applications \(sys_scope rows of class sys_store_app\) changed, or the current build read them in another way$/);
});

test("guard: a failed optional dataset is carried only as the build read it: with the same spec, in a known session domain, from a checkpoint that tells a table that is gone (B-329)", () => {
  const dir = tempDir("ai4snow-carry-");
  mkdirSync(path.join(dir, RAW_DIR));
  writeFileSync(rawRows({ dir }, "acls"), "");
  const acls = specOf("acls");
  /** What carryFailed keeps of `spec`, whose read failed, from a build that read the acls with `built`. */
  const carried = (spec, built = spec, marksMissing = true) => {
    const plan = {
      base: { id: "b1", dir },
      meta: { refresh: { mode: "full", datasets: { acls: { count: 0, updated: "", spec: specHash(built) } } } },
      since: {},
    };
    const staging = {
      state: () => ({ pages: 0, rows: 0, cursor: "", skipped: "page 1 is malformed: rows is not an array" }),
      fallbacks: () => [],
      marksMissing: () => marksMissing,
      carry: () => undefined,
    };
    return carryFailed(staging, [spec], plan).map(({ dataset }) => dataset);
  };
  assert.deepEqual(carried(acls), ["acls"]);
  assert.deepEqual(carried(acls, { ...acls, query: "active=true" }), [], "read with another query");
  const unknown = { ...acls, sessionDomain: "" };
  assert.deepEqual(carried(unknown), [], "read in a session domain that could not be read");
  assert.deepEqual(carried(acls, acls, false), [], "from a checkpoint staged before B-329");
});

test("guard: a changed plugin reads everything", async () => {
  const at = await built();
  editRow(at, "plugins", { version: "2.0" });
  await at.refresh(PLUGINS);
});

test("guard: a deleted row reads its dataset again in full, and no other (B-329)", async () => {
  const at = await built();
  at.db.delete(at.db.rows("sys_choice")[0]);
  await at.refresh({ again: ["choices"] });
});

test("guard: a deleted row of an optional dataset reads that dataset again in full, and no other (B-329)", async () => {
  const at = await built([...ALWAYS, "acls"].map(specOf));
  at.db.delete(at.db.rows("sys_security_acl")[0]);
  await at.refresh({ again: ["acls"] });
});

test("guard: a new row with times older than the last update, as an XML import brings it, reads its dataset again in full (B-329)", async () => {
  const at = await built();
  insert(at.db, specOf("choices"), LONG_AGO);
  await at.refresh({ again: ["choices"] });
});

test("guard: a dataset that cannot be counted is read again in full, and no other (B-329)", async () => {
  const at = await built();
  const { refresh, dir } = await at.discover({ incremental: true, session: without("count", "sys_choice", at.session) });
  assert.deepEqual(
    [refresh.mode, refresh.fallback],
    ["incremental", [{ dataset: "choices", reason: "its rows could not be counted, so the merge could not be checked" }]],
  );
  assert.deepEqual(differences(path.join(dir, RAW_DIR), await at.read()), {});
});

test("guard: a dataset without a row count or a latest update gets no watermark, so the next refresh reads it in full", async () => {
  for (const key of ["count", "updated"]) {
    const at = instance();
    const { meta } = await at.discover({ session: without(key, "sys_choice", at.session) });
    assert.equal(meta.refresh.datasets.choices, undefined, key);
    // Only a full read sees a row that comes with old times in place of another.
    at.db.delete(at.db.rows("sys_choice")[0]);
    insert(at.db, specOf("choices"), LONG_AGO);
    await at.refresh();
  }
});

test("guard: a dataset read in full replaces the rows of the build; nothing is merged", async () => {
  const at = await built();
  at.datasets = at.datasets.map((spec) => (spec.file === "choices" ? { ...spec, query: "inactive=false" } : spec));
  at.db.delete(at.db.rows("sys_choice")[0]);
  await at.refresh();
});

test("guard: an optional table that went is no reason to read everything; back with its old rows it is read in full", async () => {
  const at = await built();
  toggleTable(at, at.db.tables.get("sys_ui_policy"));
  await at.refresh();
  toggleTable(at);
  await at.refresh();
  assert.equal(at.rows("ui_policies").length, 4);
});

test("guard: a row updated five minutes before the last update seen is read again", async () => {
  const at = await built();
  at.db.importRow("sys_choice", { ...at.db.rows("sys_choice")[0], label: "late", sys_updated_on: beforeLast(at, "choices", 300) });
  await at.refresh();
  assert.ok(at.rows("choices").some((row) => row.label === "late"));
});

test("guard: a refresh of a refresh stays incremental and keeps the date of the last full discover", async () => {
  const at = await built();
  const { discoveredAt } = at.last.meta;
  for (let i = 0; i < 2; i++) {
    editRow(at, "choices");
    const { meta } = await at.refresh();
    assert.equal(meta.refresh.fullAt, discoveredAt);
  }
});

test("guard: a session of another domain reads the records of its own in full, also where no column names the domain", async () => {
  const at = instance();
  at.db.sessionDomain = ACME;
  await at.build();
  const before = at.rows("ui_policies");
  at.db.sessionDomain = BETA;
  await at.refresh();
  // As many, so the count does not tell.
  assert.equal(at.rows("ui_policies").length, before.length);
  assert.notDeepEqual(at.rows("ui_policies"), before);
});

test("an incremental refresh reads every page of the changed rows", async () => {
  const at = await built(ALWAYS.map(specOf).map((spec) => (spec.file === "choices" ? { ...spec, pageSize: 2 } : spec)));
  for (const row of at.db.rows("sys_choice")) edit(at.db, row);
  await at.refresh();
});

/** A commit that brings a newer version of a row of each of `files`, with the times of the instance it was made on (B-139 observes whether a commit keeps them). */
async function commit(files) {
  const at = await built([...ALWAYS, "ui_policies", ...CODE].map(specOf));
  at.db.commitUpdateSet(
    "Acme release 2",
    files.map((file) => {
      const spec = specOf(file);
      return { table: spec.table, values: { ...at.db.rows(spec.table)[0], ...change(spec, at.db), ...LONG_AGO } };
    }),
  );
  await at.refresh();
}

test("guard: a commit with old times to code metadata is in the next refresh (B-328)", () => commit(CODE));

test("guard: a deleted row of code metadata goes without a full discover, also when a new one with old times keeps the count (B-328)", async () => {
  const at = await built([...ALWAYS, ...CODE].map(specOf));
  for (const file of CODE) {
    at.db.delete(at.db.rows(specOf(file).table)[0]);
    await at.refresh();
    assert.equal(at.rows(file).length, 3, file);
    at.db.delete(at.db.rows(specOf(file).table)[0]);
    insert(at.db, specOf(file), LONG_AGO);
    await at.refresh();
    assert.equal(at.rows(file).length, 3, file);
  }
});

test("guard: refresh.readInFull names no code metadata whose table the instance lacks, and is left out when none is read (B-328)", async () => {
  const at = instance([...ALWAYS, "business_rules", "flows"].map(specOf));
  at.db.dropTable(specOf("flows").table);
  await at.build();
  await at.refresh();
  assert.deepEqual(
    at.last.refresh.readInFull.map(({ dataset }) => dataset),
    ["business_rules"],
  );
  at.db.dropTable(specOf("business_rules").table);
  at.datasets = [...ALWAYS, "flows"].map(specOf);
  await at.refresh();
  assert.ok(!Object.hasOwn(at.last.refresh, "readInFull"));
});

// --- changes that diverge today, and what a later item adds ------------------------------------------------------

test("a commit with old times: every other dataset", { todo: "B-333" }, () => commit(["fields", "choices", "ui_policies"]));

test("a delete and a commit of a new row with old times: the row count stays", { todo: "B-333" }, async () => {
  const at = await built();
  const [row] = at.db.rows("sys_choice");
  at.db.delete(row);
  at.db.commitUpdateSet("Acme release 2", [{ table: "sys_choice", values: { ...row, sys_id: hashId("a new choice"), ...LONG_AGO } }]);
  await at.refresh();
});

test("a row with a future date does not hide the later edits of its dataset", { todo: "B-319" }, async () => {
  const at = await built();
  at.db.importRow("sys_choice", { ...at.db.rows("sys_choice")[0], sys_updated_on: "2099-01-01 00:00:00" });
  await at.refresh();
  editRow(at, "choices");
  await at.refresh();
});

/** The newest choice is edited and the instance read; then the edit is rolled back, and MAX(sys_updated_on) moves backwards. */
async function rolledBack() {
  const at = await built();
  const edited = at.db.recorded(() => editRow(at, "choices"));
  await at.refresh();
  at.db.now += DAY;
  at.db.rollBack(edited);
  return at;
}

test("MAX moves backwards: a rollback to an older version is read", { todo: "B-319" }, async () => {
  const at = await rolledBack();
  await at.refresh();
});

// B-346 compares the rows that a re-read replaces. The rolled back row alone causes none before B-319; a row that went from
// the same table's choices does, by the count (B-329, B-334).
test("a surviving row's sys_mod_count fell: a restore is suspected", { todo: "B-346" }, async () => {
  const at = await rolledBack();
  at.db.delete(at.db.rows("sys_choice").at(-2));
  const refreshed = await at.discover({ incremental: true });
  assert.equal(refreshed.restoreSuspected?.[0]?.dataset, "choices");
});

test("the session's domain moves under another parent: the former parent's records go", { todo: "no item yet" }, async () => {
  const at = instance();
  const OTHER = hashId("domain", "other");
  at.db.sessionDomain = ACME;
  at.db.importRow("sys_domain", { sys_id: OTHER, name: "OTHER", parent: "", ...LONG_AGO });
  // As many records in the one parent as in the other: the counts stay.
  for (const table of ["sys_script", "sys_ui_policy"]) at.db.importRow(table, { ...at.db.rows(table)[0], sys_domain: OTHER });
  await at.build();
  at.db.now += 2 * DAY;
  edit(at.db, at.db.findById("sys_domain", ACME), { parent: OTHER });
  await at.refresh();
});

test("FIX-259: where sys_ids are ordered without regard to case, a full discover and a refresh keep a dataset whose page starts with a small letter and ends with a capital", async () => {
  const at = instance([...ALWAYS, "ui_policies"].map(specOf), { sysIdOrder: "caseless" });
  const spec = specOf("ui_policies");
  for (const row of [...at.db.rows(spec.table)]) at.db.delete(row);
  // By code "B…" sorts before "a…", so this page was "not in sys_id order" and the dataset skipped.
  for (const id of ["a".repeat(32), "B".repeat(32)]) insert(at.db, spec, { sys_id: id });
  await at.build();
  assert.deepEqual(
    at.rows("ui_policies").map(({ sys_id }) => sys_id),
    ["a".repeat(32), "B".repeat(32)],
  );
  assert.equal(at.last.meta.refresh.orders?.ui_policies, "caseless");
  at.db.now += 2 * DAY;
  edit(at.db, at.db.findById(spec.table, "a".repeat(32)));
  await at.refresh();
  assert.deepEqual(
    at.rows("ui_policies").map(({ sys_id }) => sys_id),
    ["a".repeat(32), "B".repeat(32)],
  );
  await at.sameAsFull();
});

test("FIX-259: a new sys_id with capitals, where sys_ids are ordered without regard to case: the rows keep the order of a full read", async () => {
  const at = instance(undefined, { sysIdOrder: "caseless" });
  // The refresh reads the latest row again beside the new one. An id below "F" keeps that page in both orders, so no page
  // shows how the instance orders sys_ids, while "FFFF…" goes elsewhere in each: choices is read again in full, in the
  // instance's own order, and that read shows it, so the next refresh merges without regard to case.
  edit(
    at.db,
    at.db.rows("sys_choice").find(({ sys_id }) => sys_id < "9"),
  );
  await at.build();
  at.db.now += 2 * DAY;
  insert(at.db, specOf("choices"), { sys_id: "F".repeat(32) });
  await at.refresh({ again: ["choices"] });
  assert.equal(at.last.meta.refresh.orders?.choices, "caseless");
  at.db.now += 2 * DAY;
  insert(at.db, specOf("choices"), { sys_id: `E${"0".repeat(31)}` });
  await at.refresh();
});

/** An instance whose UI policies are only `ids`, inserted an hour apart, in sys_id order `order`, read with pages of `pageSize` rows. */
function policiesOnly(ids, order, pageSize) {
  const at = instance(
    [...ALWAYS, "ui_policies"].map(specOf).map((spec) => (spec.file === "ui_policies" && pageSize ? { ...spec, pageSize } : spec)),
    order ? { sysIdOrder: order } : {},
  );
  const spec = specOf("ui_policies");
  for (const row of [...at.db.rows(spec.table)]) at.db.delete(row);
  for (const id of ids) {
    insert(at.db, spec, { sys_id: id });
    at.db.now += HOUR;
  }
  return { at, spec, ids: () => at.rows("ui_policies").map(({ sys_id }) => sys_id) };
}

const [SMALL_A, CAPITAL_B, SMALL_C, CAPITAL_D] = ["a", "B", "c", "D"].map((letter) => letter.repeat(32));

test("FIX-259: where sys_ids are ordered without regard to case, the keyset takes a page that starts with a capital after one that ends with a small letter", async () => {
  // A row a page: by code "B…" does not come after "a…", so the dataset was skipped.
  const { at, ids } = policiesOnly([SMALL_A, CAPITAL_B, SMALL_C], "caseless", 1);
  await at.build();
  assert.deepEqual(ids(), [SMALL_A, CAPITAL_B, SMALL_C]);
  assert.equal(at.last.meta.refresh.orders?.ui_policies, "caseless");
});

test("FIX-259: a new sys_id that the two orders place differently against one with capitals of the build reads its dataset again, where no page showed the order", async () => {
  // "0…" and "B…" sort alike in both orders, so the full read shows neither.
  const { at, spec } = policiesOnly([CAPITAL_B, "0".repeat(32)], "caseless");
  await at.build();
  assert.equal(at.last.meta.refresh.orders?.ui_policies, undefined);
  at.db.now += 2 * DAY;
  // By code "a…" comes after "B…", without regard to case before it: only the build's "B…" tells them apart.
  insert(at.db, spec, { sys_id: SMALL_A });
  await at.refresh({ again: ["ui_policies"] });
  assert.equal(at.last.meta.refresh.orders?.ui_policies, "caseless");
});

test("FIX-259: a page that shows another order than the build's reads its dataset again, and the next refresh merges in the order it showed", async () => {
  const { at, spec, ids } = policiesOnly([SMALL_A, CAPITAL_B]);
  await at.build();
  assert.equal(at.last.meta.refresh.orders?.ui_policies, "code");
  // The instance now orders its sys_ids without regard to case, and the page of the changed rows shows it.
  at.db.caselessIds = true;
  at.db.now += 2 * DAY;
  for (const id of [SMALL_C, CAPITAL_D]) {
    insert(at.db, spec, { sys_id: id });
    at.db.now += HOUR;
  }
  await at.refresh({ again: ["ui_policies"], why: { ui_policies: CHANGED_ORDER } });
  assert.equal(at.last.meta.refresh.orders?.ui_policies, "caseless");
  // "CX…" and the latest row "D…" sort alike in both orders, so their page shows none: the recorded order places "CX…",
  // which goes elsewhere by code, and nothing is read again.
  at.db.now += 2 * DAY;
  insert(at.db, spec, { sys_id: `C${"X".repeat(31)}` });
  await at.refresh();
  assert.deepEqual(ids(), [SMALL_A, CAPITAL_B, SMALL_C, `C${"X".repeat(31)}`, CAPITAL_D]);
  assert.equal(at.last.meta.refresh.orders?.ui_policies, "caseless");
});

test("FIX-259: the order a refresh found is kept when it publishes nothing, so the next refresh merges in it", async () => {
  const { at, spec } = policiesOnly(["0".repeat(32), SMALL_A, SMALL_C, CAPITAL_B], "caseless");
  await at.build();
  // As a version before FIX-259 left the build: no order recorded.
  const file = path.join(at.last.dir, "meta.json");
  const {
    refresh: { orders: _orders, ...refresh },
    ...meta
  } = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...meta, refresh }));
  // "B…" only touched: alone on its page, it goes elsewhere by code than without regard to case, so its dataset is read
  // again, which shows the order, and nothing changed to publish.
  const touch = () => {
    at.db.now += 2 * DAY;
    at.db.importRow(spec.table, { ...at.db.findById(spec.table, CAPITAL_B), sys_updated_on: formatTime(at.db.now) });
  };
  touch();
  await at.refresh({ again: ["ui_policies"] });
  assert.deepEqual([at.last.published, at.last.meta.refresh.orders?.ui_policies], [false, "caseless"]);
  touch();
  await at.refresh();
  assert.equal(at.last.published, false);
});

// --- a refusal by the wrapper's check in the second read of a refresh (FIX-319) ----------------------------------

/**
 * Refreshes `at`, whose knowledge is built, twice while the check refuses the second reading of page 1 of `file`, once as
 * production and once by another kind, then resumes. The first reading went through, so the refused page is one of the
 * dataset's read again in full, or of the refresh that reads everything: `why` is the progress line that says which.
 */
async function refusedAgain(at, file, why) {
  const stop = `${file} p1`;
  const root = knowledgeDir("dev", at.home);
  const builds = () => [currentBuild("dev", at.home).id, readdirSync(path.join(root, "builds")).toSorted()];
  const before = builds();
  /** A discover, its result, scripts and progress; `kind`: how the second reading of the page is refused. */
  const run = async (options, kind) => {
    const [scripts, lines] = [[], []];
    const session = (work) =>
      at.session((executor) =>
        work({
          ...executor,
          exec(body, given) {
            const script = / discover \S+ (info|\S+ p\d+)/.exec(given.trailer)[1];
            scripts.push(script);
            if (kind && script === stop && scripts.filter((sent) => sent === stop).length === 2)
              return Promise.resolve({ ok: false, failure: "precondition", ran: "no", precondition: { kind, message: `refused: ${kind}.` }, logs: [] });
            return executor.exec(body, given);
          },
        }),
      );
    const profile = { name: "dev", baseUrl: `https://${at.host}`, user: "admin", password: "pw", protected: false, file: "" };
    const result = await discover(profile, { session, datasets: at.datasets, home: at.home, progress: (line) => void lines.push(line), ...options });
    return { result, scripts, lines };
  };
  for (const kind of ["production", "policy"]) {
    const { result, scripts, lines } = await run({ incremental: true }, kind);
    assert.ok(
      lines.some((line) => why.test(line)),
      `${kind}: ${lines.join("\n")}`,
    );
    assert.deepEqual([result.ok, result.failure, result.precondition?.kind, result.ran], [false, "precondition", kind, "no"], JSON.stringify(result));
    assert.deepEqual([scripts.at(-1), scripts.filter((sent) => sent === stop).length], [stop, 2], `${kind}: no script after the refused one`);
    assert.deepEqual(builds(), before, `${kind}: nothing published, the current build stays`);
    const kept = kind !== "production";
    assert.deepEqual([existsSync(path.join(root, "staging")), result.resumable === true], [kept, kept], `${kind}: the staged rows`);
  }
  const incremental = !/everything/.test(why.source);
  const resumed = await run({ resume: true, incremental });
  assert.equal(resumed.result.ok, true, resumed.result.message);
  assert.ok(resumed.scripts.includes(stop) && !resumed.scripts.includes("tables p1"), `from the refused page: ${resumed.scripts}`);
  assert.deepEqual(differences(path.join(resumed.result.dir, RAW_DIR), await at.read()), {});
}

test("FIX-319: a refusal while a dataset whose count diverged is read again in full ends the refresh, a required dataset or an optional one", async () => {
  for (const file of ["choices", "ui_policies"]) {
    const at = await built();
    at.db.delete(at.db.rows(specOf(file).table)[0]);
    await refusedAgain(at, file, new RegExp(`^reading ${file} again in full \\(diverged: `));
  }
});

test("FIX-319: a refusal while a dataset is read again in full for an unknown or a changed order ends the refresh", async () => {
  const unknown = policiesOnly([CAPITAL_B, "0".repeat(32)], "caseless");
  await unknown.at.build();
  unknown.at.db.now += 2 * DAY;
  insert(unknown.at.db, unknown.spec, { sys_id: SMALL_A });
  await refusedAgain(unknown.at, "ui_policies", /^reading ui_policies again in full \(unknown order: /);

  const changed = policiesOnly([SMALL_A, CAPITAL_B]);
  await changed.at.build();
  changed.at.db.caselessIds = true;
  changed.at.db.now += 2 * DAY;
  for (const id of [SMALL_C, CAPITAL_D]) {
    insert(changed.at.db, changed.spec, { sys_id: id });
    changed.at.db.now += HOUR;
  }
  await refusedAgain(changed.at, "ui_policies", /^reading ui_policies again in full \(changed order: /);
});

test("FIX-319: a refusal while a refresh reads everything, for a store application or a plugin, ends it, on a required dataset or an optional one", async () => {
  for (const [file, change, why] of [
    [
      "choices",
      (at) =>
        edit(
          at.db,
          at.db.rows("sys_scope").find((row) => row.sys_class_name === STORE_APP),
          { version: "2.0" },
        ),
      /^reading everything: the store applications /,
    ],
    ["ui_policies", (at) => editRow(at, "plugins", { version: "2.0" }), /^reading everything: the active plugins changed$/],
  ]) {
    const at = await built();
    change(at);
    await refusedAgain(at, file, why);
  }
});

test("an unchanged state publishes nothing, read in part or in full, and the watermarks and the last full read move on (B-330)", async () => {
  const at = await built();
  const before = at.last;
  const builds = path.dirname(before.dir);
  const FULL = Date.parse("2026-01-02T00:00:00.000Z");
  const clock = { now: () => new Date(FULL) };
  for (let n = 0; n < 2; n++) await at.unchanged();
  assert.equal(at.last.meta.refresh.fullAt, before.meta.discoveredAt, "a refresh counts from the full read it builds on");
  at.last = await at.discover({ hooks: clock });
  assert.deepEqual([at.last.published, at.last.meta.buildId], [false, before.meta.buildId]);
  assert.equal(at.last.meta.refresh.fullAt, "2026-01-02T00:00:00.000Z", "an unchanged full discover moves the date on");
  assert.equal(at.last.meta.discoveredAt, before.meta.discoveredAt);
  assert.deepEqual(readdirSync(builds), [before.meta.buildId], "no staged build is left");
  // The next refresh is measured from that full read: not due at 29 days, due at 31.
  at.last = await at.discover({ incremental: true, now: () => FULL + 29 * DAY });
  assert.deepEqual([at.last.refresh.mode, at.last.published], ["incremental", false]);
  at.last = await at.discover({ incremental: true, now: () => FULL + 31 * DAY });
  assert.deepEqual([at.last.refresh.mode, at.last.published], ["full", false]);
  assert.match(at.last.refresh.reason, /^the last full discover was 31 days ago/);
});

test("a row that was only touched publishes nothing, and the next refresh starts from its new time (B-330)", async () => {
  const at = await built();
  // The overlap reads the latest rows of every dataset again.
  const { changed: latest } = (await at.unchanged()).refresh;
  const row = at.db.rows("sys_choice")[2];
  at.db.importRow("sys_choice", { ...row, sys_updated_on: formatTime(at.db.now) });
  await at.unchanged();
  assert.equal(at.last.refresh.changed, latest + 1, "the touched row beside the latest one");
  assert.equal(at.last.meta.refresh.datasets.choices.updated, formatTime(at.db.now));
  await at.sameAsFull();
  assert.equal((await at.unchanged()).refresh.changed, latest, "the touched row is the latest one now");
});

test.todo("a story inserts a field and uses it: the table is marked until a read begun after the write covers it (B-320)");
test.todo("discover --written refreshes the tables a story marked as a full discover gives them, and clears the marks (B-335)");

// --- the ordinary-edit corpus ------------------------------------------------------------------------------------

/** MAX(sys_updated_on) of some table is earlier than before the edit. */
const backwards = ({ before, after }) => Object.keys(before).some((table) => after[table].updated < before[table].updated);

test("flagRate: a rule that flags every backwards MAX is over 1 %, by the deletes of scratch applications alone; one that flags nothing is 0", () => {
  assert.ok(flagRate(backwards) > 0.01);
  assert.ok(flagRate((step) => step.kind === "scratch application" && backwards(step)) > 0.01);
  assert.equal(
    flagRate(() => false),
    0,
  );
  assert.equal(
    flagRate(() => true),
    1,
  );
});
