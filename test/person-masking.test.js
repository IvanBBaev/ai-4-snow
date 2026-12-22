// B-292 through discover: the conditions of a build on `confidential` are masked by the dictionary of that discover, whatever the order
// of the datasets, an interruption, a class that goes up meanwhile, and an incremental refresh of a build kept under another
// dictionary or class. What is masked is in test/mask-person-fields.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { discover } from "../build/knowledge/discover.js";
import { DATASETS } from "../build/knowledge/extract.js";
import { CONDITIONS, rowMasker, SHOWN_CONDITIONS } from "../build/knowledge/persons.js";
import { cardKnowledge } from "../build/knowledge/pages/cache.js";
import { Staging, STAGING_DIR } from "../build/knowledge/staging.js";
import { discoverMasksPersons } from "../build/flags/persons.js";
import { EVERY_FIELD, PersonDictionary } from "../build/mask/index.js";
import { currentBuild, knowledgeDir, MIN_TABLES, readTsv, STORED_RULES } from "../build/knowledge/store.js";
import { createRuntime } from "../eval/fake-glide/index.mjs";
import { metadataSeed } from "./support/edit-corpus.mjs";
import { testEnv, writeInstance, dataDir } from "./support/cli.mjs";
import { glideSession, sameKnowledge } from "./support/knowledge.mjs";
import { tempDir } from "./support/tmp.mjs";

const P = "[REDACTED:person]";
const PROFILE = { name: "dev", baseUrl: "https://dev1.service-now.com", user: "admin", password: "pw", protected: false, file: "" };
const PEOPLE = ["jane", "june", "Jane Doe", "example.com"];
const USED = ["scopes", "plugins", "tables", "fields", "overrides", "business_rules", "ui_actions", "flow_triggers", "db_views", "db_view_tables"];
const specs = (pageSize) => DATASETS.filter(({ file }) => USED.includes(file)).map((spec) => ({ ...spec, ...(pageSize ? { pageSize } : {}) }));

/** An instance on the fake Glide runtime with one condition of each kind, and its knowledge in a folder of its own. `hook`: called before each script; what it returns, other than undefined, is the answer. */
function instance({ hook = () => undefined } = {}) {
  const seed = metadataSeed(({ file }) => ({ tables: MIN_TABLES + 5, fields: MIN_TABLES + 20 })[file] ?? 2, specs());
  // In the order of their sys_ids, as discover reads them.
  const rows = (table) => seed.tables[table].rows.toSorted((a, b) => (a.sys_id < b.sys_id ? -1 : 1));
  for (const row of rows("sys_dictionary")) Object.assign(row, { reference: "", reference_qual: "", reference_qual_condition: "", internal_type: "string" });
  const tables = rows("sys_db_object");
  ["task", "sys_user", "incident", "u_contact"].forEach((name, n) => (tables[n].name = name));
  tables[2].super_class = tables[0].sys_id;
  const dictionary = rows("sys_dictionary");
  const set = (n, name, element, internal_type, reference = "", extra = {}) =>
    Object.assign(dictionary[n], { name, element, internal_type, reference, ...extra });
  // The first field's qualifier is on a table whose own fields come on the last pages.
  set(0, "task", "u_contact", "reference", "u_contact", { reference_qual: "u_mail=jane@example.com^active=true", use_reference_qualifier: "simple" });
  set(1, "task", "active", "boolean");
  set(2, "incident", "caller_id", "reference", "sys_user", { reference_qual: "javascript:'user_name=jane^active=true'", use_reference_qualifier: "advanced" });
  set(3, "task", "priority", "integer");
  set(118, "u_contact", "u_mail", "email");
  set(119, "u_contact", "active", "boolean");
  Object.assign(rows("sys_dictionary_override")[0], { name: "incident", element: "u_contact", base_table: "task", reference_qual: "u_mail=june^active=true" });
  Object.assign(rows("sys_dictionary_override")[1], { name: "incident", element: "caller_id", base_table: "incident", reference_qual: "active=true" });
  Object.assign(rows("sys_script")[0], { collection: "incident", filter_condition: "caller_id.email=jane@example.com^priority=1" });
  Object.assign(rows("sys_script")[1], { collection: "incident", filter_condition: "Caller is Jane Doe" });
  Object.assign(rows("sys_ui_action")[0], { table: "incident", condition: "current.caller_id.name == 'Jane Doe' && current.active" });
  Object.assign(rows("sys_ui_action")[1], { table: "incident", condition: "gs.hasRole('itil')" });
  rows("sys_hub_trigger_instance")[0].trigger_inputs = JSON.stringify({ table: "incident", condition: "u_contact.u_mail=june^priority=2" });
  Object.assign(rows("sys_db_view_table")[0], { where_clause: "usr_user_name = 'jane' && inc_active = true" });
  Object.assign(rows("sys_db_view_table")[1], { where_clause: "inc_priority = 1" });
  seed.properties = { instance_name: "dev1", "glide.buildtag": "glide-test-1" };
  const runtime = createRuntime({ seed, timeoutMs: 120_000 });
  const open = glideSession(runtime);
  const asked = [];
  const session = (work) =>
    open((executor) =>
      work({
        ...executor,
        exec: async (body, options) => {
          const of = /var T = "([^"]+)"[^\n]* A = "([^"]*)"/.exec(body);
          if (of) asked.push({ table: of[1], first: of[2] === "" });
          // A hook can answer for the instance: a malformed page, as a failing read gets.
          return (await hook(of?.[1], asked)) ?? executor.exec(body, options);
        },
      }),
    );
  const home = tempDir("ai4snow-persons-");
  return {
    db: runtime.db,
    home,
    asked,
    root: knowledgeDir("dev", home),
    discover: (options = {}) => discover(PROFILE, { session, datasets: specs(50), home, ...options }),
    values: (into = home) => ({
      qualifiers: readTsv("dev", "fields", into).flatMap((row) => (row.reference_qual ? [row.reference_qual] : [])),
      overrides: readTsv("dev", "overrides", into).map((row) => row.reference_qual),
      rules: readTsv("dev", "business_rules", into).map((row) => row.filter_condition),
      actions: readTsv("dev", "ui_actions", into).map((row) => row.condition),
      triggers: readTsv("dev", "flow_triggers", into).map((row) => row.condition),
      joins: readTsv("dev", "db_view_tables", into).map((row) => row.where_clause),
    }),
  };
}

const PLAIN = {
  qualifiers: ["u_mail=jane@example.com^active=true", "javascript:'user_name=jane^active=true'"],
  overrides: ["u_mail=june^active=true", "active=true"],
  rules: ["caller_id.email=jane@example.com^priority=1", "Caller is Jane Doe"],
  actions: ["current.caller_id.name == 'Jane Doe' && current.active", "gs.hasRole('itil')"],
  triggers: ["u_contact.u_mail=june^priority=2", "state=1"],
  joins: ["usr_user_name = 'jane' && inc_active = true", "inc_priority = 1"],
};
const MASKED = {
  qualifiers: [`u_mail=${P}^active=true`, `javascript:'user_name=${P}^active=true'`],
  overrides: [`u_mail=${P}^active=true`, "active=true"],
  rules: [`caller_id.email=${P}^priority=1`, P],
  actions: [`current.caller_id.name == '${P}' && current.active`, "gs.hasRole('itil')"],
  triggers: [`u_contact.u_mail=${P}^priority=2`, "state=1"],
  joins: [`usr_user_name = '${P}' && inc_active = true`, "inc_priority = 1"],
};

/** The files under `dir` that hold a literal of a person, index.db and the raw rows included. */
function leaks(dir) {
  const found = [];
  for (const name of readdirSync(dir, { recursive: true })) {
    const file = path.join(dir, String(name));
    if (!statSync(file).isFile()) continue;
    const text = readFileSync(file, "latin1");
    if (PEOPLE.some((literal) => text.includes(literal))) found.push(String(name));
  }
  return found;
}

test("every column that holds a condition is declared: each `query` and `trigger` column of the datasets, and where the other two kinds stand", () => {
  const declared = Object.entries(CONDITIONS).flatMap(([file, columns]) => columns.map(({ column }) => `${file}.${column}`));
  const queries = DATASETS.flatMap(({ file, kinds }) =>
    Object.entries(kinds).flatMap(([column, kind]) => (kind === "query" || kind === "trigger" ? [`${file}.${column}`] : [])),
  );
  assert.deepEqual(declared.sort(), [...queries, "ui_actions.condition", "db_view_tables.where_clause"].sort());
  // The stored files, by their own names: kb masks an older build by them.
  const shown = Object.entries(SHOWN_CONDITIONS).flatMap(([file, columns]) => Object.keys(columns).map((column) => `${file}.${column}`));
  const stored = Object.entries(STORED_RULES).flatMap(([file, columns]) =>
    Object.entries(columns).flatMap(([column, rule]) => (rule === "query" ? [`${file}.${column}`] : [])),
  );
  assert.deepEqual(shown.sort(), [...stored, "ui_actions.condition", "db_view_tables.where_clause"].sort());
});

test("a discover masks by its own dictionary, also the qualifiers that arrive before it is complete; no file of the build holds a person's literal", async () => {
  const at = instance();
  const result = await at.discover();
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(at.values(), MASKED);
  assert.equal(result.meta.maskedPersons, true);
  assert.deepEqual(leaks(at.root), []);
  assert.match(readFileSync(path.join(result.dir, "INDEX.md"), "utf8"), /REDACTED:person/);
  const plain = instance();
  const kept = await plain.discover({ maskPersons: () => false });
  assert.deepEqual(plain.values(), PLAIN, "another class keeps them: only secrets go");
  assert.equal(kept.meta.maskedPersons, false);
  assert.doesNotMatch(readFileSync(path.join(kept.dir, "INDEX.md"), "utf8"), /REDACTED:person/);
});

test("the fields of one table, read by their places in the file, are masked too in a build kept without the mask", async () => {
  const at = instance();
  await at.discover({ maskPersons: () => false });
  const build = currentBuild("dev", at.home);
  const qualifier = (snapshot) =>
    cardKnowledge({ instance: "dev", home: at.home, build: snapshot }, "task", "task")
      .kb.fieldsByTable.get("task")
      .find((row) => row.reference_qual).reference_qual;
  assert.equal(qualifier(build), PLAIN.qualifiers[0]);
  assert.equal(qualifier({ ...build, maskPersons: true }), MASKED.qualifiers[0]);
});

test("an interrupted discover leaves no person's literal in its staging, before the dictionary is complete or after", async () => {
  for (const [table, page] of [
    ["sys_dictionary", 2],
    ["sys_dictionary", 3],
    ["sys_db_view_table", 1],
  ]) {
    let stop = true;
    const at = instance({
      hook: (name, asked) => {
        if (stop && name === table && asked.filter((a) => a.table === table).length === page) throw new Error("the connection dropped");
      },
    });
    await assert.rejects(at.discover(), /the connection dropped/);
    assert.ok(existsSync(path.join(at.root, STAGING_DIR, "fields.tsv")));
    assert.deepEqual(leaks(at.root), [], `${table} page ${page}`);
    stop = false;
    at.asked.length = 0;
    const resumed = await at.discover({ resume: true });
    assert.equal(resumed.ok, true, resumed.message);
    // The rows of `fields` were held: what would settle them went with the process, so they are read again.
    assert.deepEqual(resumed.resumedAt, table === "sys_dictionary" ? { dataset: "fields", page: 1 } : { dataset: "db_view_tables", page: 1 });
    assert.ok(!at.asked.some((a) => a.table === "sys_db_object"), "a finished dataset is not read again");
    assert.deepEqual(at.values(), MASKED);
    const fresh = await at.discover({ home: path.join(at.home, "full") });
    sameKnowledge(resumed, fresh);
  }
});

test("the class goes up during the discover: what was read before it is masked before the build is written", async () => {
  let raised = false;
  const at = instance({ hook: (name) => void (raised ||= name === "sys_db_view_table") });
  const result = await at.discover({ maskPersons: () => raised });
  assert.equal(result.ok, true, result.message);
  assert.deepEqual([at.values(), result.meta.maskedPersons], [MASKED, true]);
  assert.deepEqual(leaks(at.root), []);
  // It counts as a build of the raised class: the next refresh merges into it, and gives what a full discover gives.
  const next = await at.discover({ incremental: true });
  assert.equal(next.refresh.mode, "incremental", next.refresh.reason);
  sameKnowledge(next, await at.discover({ home: path.join(at.home, "full") }));
});

test("rows kept under one class are never merged with another's, nor resumed: the condition datasets are read in full", async () => {
  const at = instance();
  const given = await at.discover({ maskPersons: () => false });
  assert.equal(given.ok, true, given.message);
  for (const [masks, want] of [
    [true, MASKED],
    [false, PLAIN],
  ]) {
    const result = await at.discover({ incremental: true, maskPersons: () => masks });
    assert.equal(result.refresh.mode, "incremental", result.refresh.reason);
    assert.deepEqual([at.values(), result.meta.maskedPersons], [want, masks]);
    sameKnowledge(result, await at.discover({ maskPersons: () => masks, home: path.join(at.home, `full-${masks}`) }));
  }
  let stop = true;
  const other = instance({
    hook: (name) => {
      if (stop && name === "sys_db_view_table") throw new Error("the connection dropped");
    },
  });
  await assert.rejects(other.discover({ maskPersons: () => false }));
  stop = false;
  const resumed = await other.discover({ resume: true });
  assert.equal(resumed.resumedAt, undefined);
  assert.match(resumed.warnings.join("\n"), /cannot resume: the checkpoint is of .* another data class/);
  assert.deepEqual(other.values(), MASKED);
});

test("a refresh in which only the dictionary changed: a field that became a person's masks the old rows, one that is none any more reads everything", async () => {
  const at = instance();
  const field = (element) => at.db.rows("sys_dictionary").find((row) => row.name === "u_contact" && row.element === element);
  const edit = (element, changes) => {
    at.db.tick();
    at.db.edit(field(element), changes, { user: "editor.one" });
  };
  const same = async (result) => sameKnowledge(result, await at.discover({ home: tempDir("ai4snow-full-") }));
  await at.discover();
  edit("active", { internal_type: "email" });
  const masked = await at.discover({ incremental: true });
  assert.equal(masked.refresh.mode, "incremental", masked.refresh.reason);
  assert.equal(at.values().overrides[0], `u_mail=${P}^active=true`, "`true` is nobody");
  await same(masked);
  edit("u_mail", { internal_type: "string" });
  const read = await at.discover({ incremental: true });
  assert.equal(read.refresh.mode, "full");
  assert.match(read.refresh.reason, /a field that identified a person does not any more/);
  assert.deepEqual(
    [at.values().overrides[0], at.values().qualifiers[0]],
    ["u_mail=june^active=true", `u_mail=${P}^active=true`],
    "an address goes whatever its field is",
  );
  await same(read);
  edit("u_mail", { internal_type: "email" });
  const again = await at.discover({ incremental: true });
  assert.equal(again.refresh.mode, "incremental", again.refresh.reason);
  assert.equal(at.values().overrides[0], `u_mail=${P}^active=true`);
  await same(again);
  const idle = await at.discover({ incremental: true });
  assert.equal(idle.refresh.mode, "incremental", idle.refresh.reason);
  await same(idle);
});

/** A row of `table` that no condition above names: its last one, or of the dictionary one of the plain fields. */
const plainRow = (db, table) => {
  const rows = db.rows(table).toSorted((a, b) => (a.sys_id < b.sys_id ? -1 : 1));
  return table === "sys_dictionary" ? rows[60] : rows.at(-1);
};
/** MASKED without what deleting plainRow takes away. */
const maskedWithout = (table) =>
  ({
    sys_dictionary_override: { ...MASKED, overrides: MASKED.overrides.slice(0, 1) },
    sys_db_view_table: { ...MASKED, joins: MASKED.joins.slice(0, 1) },
  })[table] ?? MASKED;

test("a dataset read again in full during a refresh (B-329) is masked as it comes, and one of the dictionary settles the others by it", async () => {
  for (const [table, dataset] of [
    ["sys_dictionary_override", "overrides"],
    ["sys_db_view_table", "db_view_tables"],
    ["sys_dictionary", "fields"],
  ]) {
    const at = instance();
    await at.discover();
    at.db.tick();
    at.db.delete(plainRow(at.db, table));
    const refreshed = await at.discover({ incremental: true });
    assert.equal(refreshed.ok, true, refreshed.message);
    assert.equal(refreshed.refresh.mode, "incremental", refreshed.refresh.reason);
    assert.deepEqual(
      refreshed.refresh.fallback?.map((read) => read.dataset),
      [dataset],
      table,
    );
    assert.deepEqual(leaks(at.root), [], table);
    assert.deepEqual(at.values(), maskedWithout(table), table);
    sameKnowledge(refreshed, await at.discover({ home: tempDir("ai4snow-full-") }));
  }
});

test("a field of a person that the dictionary read again in full no longer has makes the refresh read everything, as a changed one does", async () => {
  const at = instance();
  await at.discover();
  at.db.tick();
  at.db.delete(at.db.rows("sys_dictionary").find((row) => row.name === "u_contact" && row.element === "u_mail"));
  const refreshed = await at.discover({ incremental: true });
  assert.equal(refreshed.ok, true, refreshed.message);
  assert.equal(refreshed.refresh.mode, "full");
  assert.match(refreshed.refresh.reason, /a field that identified a person does not any more/);
  sameKnowledge(refreshed, await at.discover({ home: tempDir("ai4snow-full-") }));
});

test("a table that the read again in full no longer has makes a reference to it a person's: the merged rows are masked by it", async () => {
  const at = instance();
  const rule = at.db.rows("sys_script").find((row) => row.filter_condition === "Caller is Jane Doe");
  Object.assign(rule, { filter_condition: "u_contact=abc123^active=true" });
  const first = await at.discover();
  assert.equal(first.ok, true, first.message);
  assert.ok(at.values().rules.includes("u_contact=abc123^active=true"), "a reference to a table of no person keeps its value");
  at.db.tick();
  at.db.delete(at.db.rows("sys_db_object").find((row) => row.name === "u_contact"));
  const refreshed = await at.discover({ incremental: true });
  assert.equal(refreshed.ok, true, refreshed.message);
  assert.deepEqual(
    refreshed.refresh.fallback?.map((read) => read.dataset),
    ["tables"],
    JSON.stringify(refreshed.refresh),
  );
  assert.ok(at.values().rules.includes(`u_contact=${P}^active=true`), JSON.stringify(at.values().rules));
  sameKnowledge(refreshed, await at.discover({ home: tempDir("ai4snow-full-") }));
});

test("a refresh stopped while it reads the dictionary again leaves no person's literal, and its resume masks what follows", async () => {
  let stop = false;
  const at = instance({
    hook: (name, asked) => {
      const last = asked.at(-1);
      if (stop && name === "sys_dictionary" && last && !last.first) throw new Error("the connection dropped");
    },
  });
  await at.discover();
  at.db.tick();
  at.db.delete(plainRow(at.db, "sys_dictionary"));
  stop = true;
  await assert.rejects(at.discover({ incremental: true }), /the connection dropped/);
  assert.deepEqual(leaks(at.root), []);
  stop = false;
  const resumed = await at.discover({ incremental: true, resume: true });
  assert.equal(resumed.ok, true, resumed.message);
  assert.equal(resumed.refresh.mode, "incremental", resumed.refresh.reason);
  assert.deepEqual(leaks(at.root), []);
  assert.deepEqual(at.values(), MASKED);
  sameKnowledge(resumed, await at.discover({ home: tempDir("ai4snow-full-") }));
});

test("the rows of a dataset carried from the base build after its read failed are masked by the new dictionary", async () => {
  let fail = false;
  const at = instance({ hook: (name) => (fail && name === "sys_db_view_table" ? { ok: true, result: { rows: "none" }, logs: [] } : undefined) });
  await at.discover();
  at.db.tick();
  const priority = at.db.rows("sys_dictionary").find((row) => row.name === "task" && row.element === "priority");
  at.db.edit(priority, { internal_type: "email" }, { user: "editor.one" });
  fail = true;
  const refreshed = await at.discover({ incremental: true });
  assert.equal(refreshed.ok, true, refreshed.message);
  assert.equal(refreshed.refresh.mode, "incremental", refreshed.refresh.reason);
  assert.ok(
    refreshed.meta.warnings.some((warning) => warning.startsWith("db_view_tables skipped:") && warning.includes("are kept")),
    JSON.stringify(refreshed.meta.warnings),
  );
  fail = false;
  const full = tempDir("ai4snow-full-");
  await at.discover({ home: full });
  assert.deepEqual(at.values().joins, at.values(full).joins);
  assert.equal(at.values().joins[1], `inc_priority = ${P}`);
});

test("a table that moves under sys_user masks the rows of the base build too", async () => {
  const at = instance();
  const tables = at.db.rows("sys_db_object");
  const row = at.db.rows("sys_script").find((r) => r.filter_condition.includes("email"));
  at.db.edit(row, { collection: "u_contact", filter_condition: "name=Jane Doe^u_new=june" });
  const contact = at.db.rows("sys_dictionary").find((r) => r.name === "u_contact" && r.element === "u_mail");
  at.db.edit(contact, { element: "name", internal_type: "string" });
  at.db.edit(
    at.db.rows("sys_dictionary_override").find((r) => r.element === "u_contact"),
    { reference_qual: "name=Jane Doe^active=true" },
  );
  await at.discover();
  assert.equal(at.values().overrides[0], "name=Jane Doe^active=true");
  at.db.tick();
  at.db.edit(
    tables.find((t) => t.name === "u_contact"),
    { super_class: tables.find((t) => t.name === "sys_user").sys_id },
  );
  const result = await at.discover({ incremental: true });
  assert.equal(result.refresh.mode, "incremental", result.refresh.reason);
  assert.equal(at.values().overrides[0], `name=${P}^active=true`);
  sameKnowledge(result, await at.discover({ home: path.join(at.home, "full") }));
});

test("what a join, a script or a condition masked whole lost comes back too when the field or the table it stood for is a person's no more", async () => {
  const dictionary = (at, name, element) => at.db.rows("sys_dictionary").find((row) => row.name === name && row.element === element);
  const table = (at, name) => at.db.rows("sys_db_object").find((row) => row.name === name);
  const toString = (at) => at.db.edit(dictionary(at, "u_contact", "u_mail"), { internal_type: "string" }, { user: "editor.one" });
  // Only u_contact has the field, so the join's column goes by that one; a number takes its whole script along.
  const number = "javascript:current.u_mail == 5550100199 ? 'active=true' : ''";
  for (const [kind, condition, kept, change] of [
    ["join", "usr_u_mail = 'june'", `usr_u_mail = '${P}'`, toString],
    ["override", number, `javascript:${P}`, toString],
    ["override", number, `javascript:${P}`, (at) => at.db.edit(dictionary(at, "task", "u_contact"), { reference: "u_other" }, { user: "editor.one" })],
    [
      "override",
      "javascript:var g = new GlideRecord('u_contact'); g.get('june'); g.u_x",
      `javascript:var g = new GlideRecord('u_contact'); g.get('${P}'); g.u_x`,
      (at) => at.db.edit(table(at, "u_contact"), { super_class: "" }, { user: "editor.one" }),
    ],
  ]) {
    const at = instance();
    // No other condition speaks of the field. Every row is older than the last one: a refresh reads those edited last again.
    Object.assign(dictionary(at, "task", "u_contact"), { reference_qual: "" });
    for (const row of at.db.rows("sys_dictionary_override")) Object.assign(row, { reference_qual: "" });
    const other = at.db.rows("sys_db_object").find((row) => !["task", "sys_user", "incident", "u_contact"].includes(row.name));
    Object.assign(other, { name: "u_other" });
    Object.assign(dictionary(at, "u_contact", "active"), { name: "u_other", element: "u_mail", internal_type: "integer" });
    if (condition.includes("GlideRecord")) Object.assign(table(at, "u_contact"), { super_class: table(at, "sys_user").sys_id });
    const [row, column] =
      kind === "join"
        ? [at.db.rows("sys_db_view_table").find((r) => r.where_clause.includes("usr_")), "where_clause"]
        : [at.db.rows("sys_dictionary_override").find((r) => r.element === "u_contact"), "reference_qual"];
    Object.assign(row, { [column]: condition, sys_updated_on: "2025-12-01 00:00:00" });
    const stored = () => (kind === "join" ? at.values().joins : at.values().overrides);
    await at.discover();
    assert.ok(stored().includes(kept), `${condition}: ${stored()}`);
    at.db.tick();
    change(at);
    const result = await at.discover({ incremental: true });
    assert.match(result.refresh.reason ?? "", /a field that identified a person does not any more/, condition);
    assert.ok(stored().includes(condition), `${condition}: ${stored()}`);
    sameKnowledge(result, await at.discover({ home: tempDir("ai4snow-full-") }));
  }
});

test("a table whose parents are not all read counts as a person's, and the build says so once", async () => {
  const row = (at, name) => at.db.rows("sys_db_object").find((table) => table.name === name);
  for (const [why, spoil] of Object.entries({
    "its own row is missing": (at) => at.db.edit(row(at, "u_contact"), { name: "u_other" }),
    "its parent's row is missing": (at) => at.db.edit(row(at, "u_contact"), { super_class: "f".repeat(32) }),
    "its parents run in a loop": (at) => at.db.edit(row(at, "u_contact"), { super_class: row(at, "u_contact").sys_id }),
  })) {
    const at = instance();
    const rule = at.db.rows("sys_script").find((r) => r.filter_condition.includes("Caller is"));
    at.db.edit(rule, { filter_condition: "u_contact.active=jane^u_contact=June^priority=1" });
    const first = await at.discover();
    assert.ok(at.values().rules.includes("u_contact.active=jane^u_contact=June^priority=1"), why);
    assert.doesNotMatch((first.warnings ?? []).concat(first.meta.warnings).join("\n"), /a table they extend/);
    spoil(at);
    const result = await at.discover();
    assert.ok(at.values().rules.includes(`u_contact.active=${P}^u_contact=${P}^priority=1`), `${why}: ${at.values().rules}`);
    const said = result.meta.warnings.filter((warning) =>
      /^1 table\(s\) that fields refer to are missing in this read, or a table they extend is/.test(warning),
    );
    assert.equal(said.length, 1, `${why}: ${result.meta.warnings}`);
    assert.deepEqual(
      (await at.discover({ maskPersons: () => false })).meta.warnings.filter((warning) => /a table they extend/.test(warning)),
      [],
    );
  }
});

test("the parents of a table are followed 64 steps: a longer way counts as a person's", () => {
  const dictionary = new PersonDictionary();
  for (let n = 0; n < 70; n++) dictionary.addTable(`t${n}`, n ? `t${n - 1}` : "");
  for (const n of [0, 63, 64]) dictionary.addField("x", `to_${n}`, "reference", `t${n}`);
  dictionary.addTable("x", "");
  assert.deepEqual(
    [0, 63, 64].map((n) => dictionary.compares("x", [`to_${n}`])),
    [false, false, "person"],
  );
  assert.equal(dictionary.incomplete(), 1);
});

test("a trigger's input that is no JSON is masked whole", () => {
  const masker = rowMasker("flow_triggers", ["sys_id", "trigger_inputs"], new PersonDictionary(), EVERY_FIELD);
  assert.deepEqual(masker(["t1", '{"table":"incident","condition":"caller_id=Jane']), ["t1", P]);
});

/** Runs `work` with fs.renameSync replaced. */
async function withRename(renameSync, work) {
  const real = fs.renameSync;
  fs.renameSync = (from, to) => renameSync(real, from, to);
  syncBuiltinESMExports();
  try {
    return await work();
  } finally {
    fs.renameSync = real;
    syncBuiltinESMExports();
  }
}

test("a dataset that is rewritten when the process ends is read again by a resume", async () => {
  const root = tempDir("ai4snow-rewrite-");
  const [spec] = specs().filter(({ file }) => file === "db_view_tables");
  const options = { host: "dev1.service-now.com", info: { instanceName: "dev1", build: "b1" }, datasets: [spec] };
  const { staging } = Staging.open(root, options);
  const rows = [spec.fields.map(() => "jane")];
  staging.page(spec.file, rows, { pages: 1, rows: 1, cursor: "jane", done: true });
  const resumed = () => Staging.open(root, { ...options, resume: true }).staging.state(spec.file);
  assert.equal(resumed()?.done, true);
  await withRename(
    (real, from, to) => {
      real(from, to);
      if (to.endsWith(`${spec.file}.tsv`)) throw new Error("killed");
    },
    () => assert.throws(() => staging.rewrite(spec.file, (row) => row.map(() => "june")), /killed/),
  );
  assert.equal(resumed(), undefined);
});

test("the class is asked again before the build is written: no answer counts as `confidential`, and rows that cannot be masked then go", async () => {
  let asked = 0;
  const once = () => {
    if (asked++) throw new Error("the profile is gone");
    return false;
  };
  const at = instance();
  const result = await at.discover({ maskPersons: once });
  assert.equal(asked, 2);
  assert.deepEqual([at.values(), result.meta.maskedPersons], [MASKED, true]);
  // What is masked then says the same of an incomplete hierarchy as what was masked from the start.
  asked = 0;
  const contact = at.db.rows("sys_db_object").find((table) => table.name === "u_contact");
  at.db.edit(contact, { super_class: "f".repeat(32) });
  const late = await at.discover({ maskPersons: once });
  assert.equal(asked, 2);
  assert.equal(late.meta.warnings.filter((warning) => /a table they extend/.test(warning)).length, 1);
  const broken = instance();
  asked = 0;
  await withRename(
    (real, from, to) => {
      if (asked > 1 && to.endsWith("fields.tsv")) throw new Error("the disk is full");
      real(from, to);
    },
    () => assert.rejects(broken.discover({ maskPersons: once }), /the disk is full/),
  );
  assert.equal(existsSync(path.join(broken.root, STAGING_DIR)), false);
  assert.deepEqual(leaks(broken.root), []);
});

test("a class that a person lowers while a discover runs counts as it was at the start", () => {
  const env = testEnv();
  writeInstance(env, "dev", { dataClass: "internal" });
  const asked = (maskPersonLiterals) =>
    discoverMasksPersons(
      { name: "dev", host: "dev1.service-now.com", env, dataDir: dataDir(env), now: () => 0, atStart: { policy: { maskPersonLiterals }, record: undefined } },
      { instanceName: "" },
    );
  assert.deepEqual([asked(true), asked(false)], [true, false]);
});
