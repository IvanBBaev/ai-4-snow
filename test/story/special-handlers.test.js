// B-972: the map of special handlers loads closed, agrees with `kinds.v1` and the capture name map, and a reinserted record keeps its entry.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateKinds } from "../../build/kinds/index.js";
import { capturable, expectedNames, handlerOf, naturalKey, resolveTables, validateHandlers, validateNameMap } from "../../build/story/capture-names.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (name) => JSON.parse(readFileSync(path.join(root, "src/story/data", name), "utf8"));
const data = () => read("special-handlers.v1.json");
const names = () => read("capture-names.v1.json");
const kinds = () => read("kinds.v1.json");
const rowOf = (map, table) => map.rows.find((r) => r.tables.includes(table));
const ID = "0123456789abcdef0123456789abcdef";
const NEW_ID = "fedcba9876543210fedcba9876543210";

const covers = (pattern, name) => (pattern.endsWith("*") ? name.replace(/\*$/, "").startsWith(pattern.slice(0, -1)) : pattern === name);

/** The rows of `kinds.v1`'s `config` that reach a table of a handler outside v1. */
const outsideInConfig = (kindsData, handlers) =>
  kindsData.tables
    .filter((row) => row.kind === "config")
    .map((row) => row.table)
    .filter((table) => handlers.rows.some((r) => r.v1 === "outside" && r.tables.some((t) => covers(table, t) || covers(t, table))));

test("the file loads, with a row per handler type and a source and a status per row", () => {
  const map = validateHandlers(data());
  assert.deepEqual(
    map.rows.map((r) => [r.handler, r.v1, r.reinserts]),
    [
      ["choice list", "config", true],
      ["field label and documentation", "config", true],
      ["form section", "outside", true],
      ["form layout", "outside", "unknown"],
      ["form", "outside", "unknown"],
      ["list", "outside", true],
      ["related list", "outside", "unknown"],
    ],
  );
  for (const r of map.rows) {
    assert.ok(r.source && r.status, r.handler);
    assert.equal(r.scriptReinserts, "unknown", `${r.handler}: PDI-13 settles whether a script write reinserts`);
  }
  assert.deepEqual(rowOf(map, "sys_choice").naturalKey, ["name", "element", "value"]);
  assert.deepEqual(rowOf(map, "sys_documentation").naturalKey, ["name", "element", "language"]);
});

test("the loader refuses a map that is not closed", () => {
  const cases = [
    [(d) => (d.v = 2), /not a v1 map/],
    [(d) => (d.rows = []), /not a v1 map/],
    [(d) => delete d.rows, /not a v1 map/],
    [(d) => (d.extra = 1), /unknown key extra/],
    [(d) => (d.rows[0] = null), /no handler/],
    [(d) => delete d.rows[0].handler, /no handler/],
    [(d) => (d.rows[0].handler = " "), /no handler/],
    [(d) => (d.rows[1].handler = d.rows[0].handler), /duplicate handler/],
    [(d) => (d.rows[0].reinsert = true), /unknown key reinsert/],
    [(d) => delete d.rows[0].source, /no source/],
    [(d) => (d.rows[0].source = " "), /no source/],
    [(d) => delete d.rows[0].status, /no valid status/],
    [(d) => (d.rows[0].status = "guess"), /no valid status/],
    [(d) => delete d.rows[0].reinserts, /no valid reinserts/],
    [(d) => (d.rows[0].scriptReinserts = "maybe"), /no valid scriptReinserts/],
    [(d) => delete d.rows[0].v1, /no valid v1 rule/],
    [(d) => delete d.rows[0].tables, /invalid tables/],
    [(d) => (d.rows[0].tables = []), /invalid tables/],
    [(d) => (d.rows[0].tables = [1]), /invalid tables/],
    [(d) => (d.rows[0].tables = ["sys_choice", "sys_choice"]), /invalid tables/],
    [(d) => (d.rows[0].tables = ["*"]), /invalid tables/],
    [(d) => delete d.rows[0].naturalKey, /invalid natural key/],
    [(d) => (d.rows[0].naturalKey = ["a b"]), /invalid natural key/],
    [(d) => d.rows[0].naturalKey.push("sys_id"), /invalid natural key/],
    [(d) => d.rows[0].naturalKey.push("table"), /invalid natural key/],
    [(d) => (d.rows[0].naturalKey = []), /no natural key/],
    [(d) => d.rows[2].tables.push("sys_choice"), /sys_choice is on two rows/],
    [(d) => d.rows[2].tables.push("sys_ui_list_element"), /sys_ui_list\* is on two rows/],
    [(d) => d.rows[2].tables.push("sys_ui_*"), /sys_ui_\* is on two rows/],
    [(d) => delete d.rows[2].entry, /outside v1 but has/],
    [(d) => (d.rows[2].entry = "sys_ui_section_{name}"), /outside v1 but has/],
    [(d) => (d.rows[2].naturalKey = ["name"]), /outside v1 but has/],
  ];
  for (const [change, error] of cases) {
    const d = data();
    change(d);
    assert.throws(() => validateHandlers(d), error, change.toString());
  }
  assert.throws(() => validateHandlers(null), /not a v1 map/);
});

test("kinds.v1's config holds no table of a handler outside v1", () => {
  const handlers = validateHandlers(data());
  assert.deepEqual(outsideInConfig(validateKinds(kinds()), handlers), []);
  // The counter-cases: `kinds.v1` itself still loads with each, so only this check sees them.
  for (const table of ["sys_ui_section", "sys_ui_element", "sys_ui_list*", "sys_ui_related_list*", "sys_ui_*"]) {
    const planted = kinds();
    planted.tables.find((row) => row.table === table).kind = "config";
    delete planted.tables.find((row) => row.table === table).reason;
    assert.deepEqual(outsideInConfig(validateKinds(planted), handlers), [table]);
  }
  for (const table of ["sys_ui_form", "sys_ui_form_section"]) {
    const planted = kinds();
    planted.tables.unshift({ table, kind: "config" });
    assert.deepEqual(outsideInConfig(planted, handlers), [table]);
  }
});

test("every type the map puts in config is config in kinds.v1", () => {
  const config = new Set(
    kinds()
      .tables.filter((row) => row.kind === "config")
      .map((row) => row.table),
  );
  for (const row of validateHandlers(data()).rows.filter((r) => r.v1 === "config")) for (const table of row.tables) assert.ok(config.has(table), table);
});

test("every packaged entry has a row in the capture name map with the same name", () => {
  const map = validateNameMap(names());
  for (const row of validateHandlers(data(), map).rows.filter((r) => r.v1 === "config"))
    for (const table of row.tables) assert.equal(map.rows.find((r) => r.table === table)?.name, row.entry, table);

  const missing = names();
  missing.rows = missing.rows.filter((r) => r.table !== "sys_choice");
  assert.throws(() => validateHandlers(data(), validateNameMap(missing)), /not the name row of sys_choice/);

  const perRecord = names();
  Object.assign(
    perRecord.rows.find((r) => r.table === "sys_choice"),
    { name: "{table}_{sys_id}", fields: [] },
  );
  assert.throws(() => validateHandlers(data(), validateNameMap(perRecord)), /not the name row of sys_choice/);
  // Both files changed alike still fail: a new sys_id would rename the entry.
  const alike = data();
  rowOf(alike, "sys_choice").entry = "{table}_{sys_id}";
  assert.throws(() => validateHandlers(alike, validateNameMap(perRecord)), /a reinsertion would rename/);

  const known = names();
  known.rows.push({ table: "sys_ui_section", name: "{table}_{sys_id}", fields: [], companions: [], source: "a test", status: "documented" });
  assert.throws(() => validateHandlers(data(), validateNameMap(known)), /table sys_ui_section has a name row/);
  const companion = names();
  companion.rows
    .find((r) => r.table === "sys_ui_policy")
    .companions.push({ table: "sys_ui_list_element", name: "{table}_{sys_id}", source: "a test", status: "documented" });
  assert.throws(() => validateHandlers(data(), validateNameMap(companion)), /table sys_ui_list_element has a name row/);
});

test("three choice ops on one field expect one packaged entry, and a reinserted choice neither misses nor adds one", () => {
  const field = { name: "x_acme_story_item", element: "state" };
  const choice = (value, sysId) => ({ op: "insert", table: "sys_choice", sysId, fields: { ...field, value } });
  const before = [choice("new", "1".repeat(32)), choice("open", "2".repeat(32)), choice("in progress", ID)];
  const plan = expectedNames(before, []);
  assert.deepEqual(plan, {
    expected: [{ name: "sys_choice_set_x_acme_story_item_state", table: "sys_choice", companion: false }],
    notCapturable: [],
    unknown: [],
    collisions: [],
  });

  // The handler deletes the choice and inserts it again: the live records give the same entry, so nothing is missing or unexpected.
  const after = [before[0], before[1], choice("in progress", NEW_ID)];
  assert.deepEqual(expectedNames(after, []), plan);
  assert.deepEqual(expectedNames([...before, ...after], []), plan, "the old and the new record are no collision");
  assert.deepEqual(naturalKey("sys_choice", after[2].fields), naturalKey("sys_choice", before[2].fields));
  const keys = before.map((op) => naturalKey("sys_choice", op.fields));
  assert.ok(keys.every((k) => k.result === "key"));
  assert.equal(new Set(keys.map((k) => k.key)).size, 3, "another value is another choice");
});

test("a reinserted label keeps its entry and its natural key, per language", () => {
  const fields = { name: "x_acme_story_item", element: "state", language: "en" };
  const plan = (sysId) => expectedNames([{ op: "update", table: "sys_documentation", sysId, fields }], []);
  assert.deepEqual(
    plan(ID).expected.map((e) => e.name),
    ["sys_documentation_x_acme_story_item_state_en"],
  );
  assert.deepEqual(plan(NEW_ID), plan(ID));
  assert.notDeepEqual(naturalKey("sys_documentation", { ...fields, language: "de" }), naturalKey("sys_documentation", fields));
});

test("a natural key is unknown without all its fields, and none where no handler packages the table", () => {
  const unknown = { result: "unknown", reason: "natural key fields missing" };
  assert.deepEqual(naturalKey("sys_choice", { name: "a", element: "b" }), unknown);
  assert.deepEqual(naturalKey("sys_choice", { name: "a", element: "b", value: "" }), unknown);
  assert.deepEqual(naturalKey("sys_ui_section", { name: "a" }), { result: "unknown", reason: "special handler outside v1" });
  assert.deepEqual(naturalKey("sys_properties", { name: "a" }), { result: "none" });
  assert.equal(handlerOf("sys_properties"), undefined);
  assert.equal(handlerOf("sys_ui_list_element").handler, "list");
  assert.deepEqual(naturalKey("sys_choice", Object.create({ name: "a", element: "b", value: "c" })), unknown, "an inherited value is not the record's");
  assert.deepEqual(naturalKey("sys_choice_set", { name: "a", element: "b" }), { result: "unknown", reason: "name not mapped" });
});

test("a natural key names its table and joins its values without ambiguity", () => {
  const fields = { name: "a", element: "b", value: "en", language: "en" };
  const key = (table, values) => {
    const k = naturalKey(table, values);
    assert.equal(k.result, "key");
    return k.key;
  };
  assert.notEqual(key("sys_choice", fields), key("sys_documentation", fields));
  assert.notEqual(key("sys_choice", { ...fields, name: "a_b", element: "c" }), key("sys_choice", { ...fields, name: "a", element: "b_c" }));
  assert.notEqual(key("sys_choice", { ...fields, name: 'a","b', element: "c" }), key("sys_choice", { ...fields, name: "a", element: 'b","c' }));
  assert.notEqual(key("sys_choice", { ...fields, name: "a,b", element: "c" }), key("sys_choice", { ...fields, name: "a", element: "b,c" }));
});

test("a pattern or another invalid table name has no handler and no natural key", () => {
  const fields = { name: "a", element: "b", value: "c", language: "en" };
  for (const table of ["*", "sys*", "sys_choice*", "sys_ui_list*", "", "sys_choice ", "sys_choice\n", "9sys", "sys-choice"]) {
    assert.equal(handlerOf(table), undefined, table);
    assert.deepEqual(naturalKey(table, fields), { result: "unknown", reason: "invalid table name" }, table);
  }
});

test("a table name in another case is no way round the rule for a type outside v1", () => {
  const reason = "special handler outside v1";
  for (const table of ["SYS_UI_SECTION", "Sys_ui_element", "Sys_UI_List_Element"]) {
    assert.deepEqual(capturable({ table, parents: ["sys_metadata"], attributes: { update_synch: true } }), { result: "unknown", reason }, table);
    assert.equal(naturalKey(table, { name: "a" }).result, "unknown", table);
    assert.deepEqual(resolveTables([`${table}_${ID}`]), [{ name: `${table}_${ID}`, result: "unknown" }]);
  }
  for (const table of ["SYS_CHOICE", "SYS_CHOICE_SET", "Sys_properties"])
    assert.equal(naturalKey(table, { name: "a", element: "b", value: "c" }).result, "unknown", table);
});

test("a table name that is not in the platform's lower case is not capturable, and no captured name resolves to it", () => {
  for (const table of ["SYS_CHOICE_SET", "Sys_properties", "sys_ui_section\n", "9sys"])
    assert.deepEqual(capturable({ table, parents: ["sys_metadata"] }), { result: "unknown", reason: "invalid table name" }, table);
  for (const table of ["SYS_CHOICE_SET", "Sys_properties"])
    assert.deepEqual(resolveTables([`${table}_${ID}`]), [{ name: `${table}_${ID}`, result: "unknown" }]);
});

test("a table that extends one of a handler outside v1 is unknown", () => {
  const reason = "special handler outside v1";
  for (const parents of [["sys_ui_section", "sys_metadata"], ["x_acme_mid", "sys_ui_form"], ["SYS_UI_LIST"]])
    assert.deepEqual(capturable({ table: "x_acme_child", parents, attributes: { update_synch: true } }), { result: "unknown", reason }, parents.join());
});

test("a name that starts as an entry of a type outside v1 does not resolve to a table", () => {
  for (const name of [`sys_ui_section_x_acme_${ID}`, `sys_ui_form_x_acme_${ID}`]) assert.deepEqual(resolveTables([name]), [{ name, result: "unknown" }]);
  assert.equal(resolveTables([`sys_ui_formatter_${ID}`])[0].table, "sys_ui_formatter", "another table that shares only letters still resolves");
});

test("a table of a handler outside v1 has no expected name, whatever its facts say", () => {
  const reason = "special handler outside v1";
  for (const table of ["sys_ui_section", "sys_ui_element", "sys_ui_form", "sys_ui_form_section", "sys_ui_list_element", "sys_ui_related_list_entry"]) {
    const facts = { table, parents: ["sys_metadata"], attributes: { update_synch: "true" } };
    assert.deepEqual(capturable(facts), { result: "unknown", reason }, table);
    const names = expectedNames([{ op: "insert", table, sysId: ID }], [facts]);
    assert.deepEqual([names.expected, names.unknown], [[], [{ table, reason }]], table);
    assert.deepEqual(resolveTables([`${table}_${ID}`]), [{ name: `${table}_${ID}`, result: "unknown" }]);
  }
});
