// B-971: the capture name map loads with a source per row, names the S1 operations, decides capturability from attributes, and resolves names.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { capturable, expectedNames, resolveTables, validateNameMap } from "../../build/story/capture-names.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const data = () => JSON.parse(readFileSync(path.join(root, "src/story/data/capture-names.v1.json"), "utf8"));
const ID = "0123456789abcdef0123456789abcdef";

test("the file loads and every row has a source and a status", () => {
  const map = validateNameMap(data());
  for (const t of ["sys_choice", "sys_documentation", "sys_ui_policy", "sys_ui_policy_action", "sys_properties", "sys_dictionary"]) {
    assert.ok(
      map.rows.some((r) => r.table === t),
      t,
    );
  }
  for (const r of map.rows) assert.ok(r.source && r.status, r.table);
});

test("a planted row without a source or status fails", () => {
  const d = data();
  d.rows.push({ table: "x_acme_planted", name: "{table}_{sys_id}", fields: [], companions: [], status: "documented" });
  assert.throws(() => validateNameMap(d), /no source/);
  const e = data();
  e.rows[0].status = "guess";
  assert.throws(() => validateNameMap(e), /status/);
  const f = data();
  delete f.rows.find((r) => r.companions.length).companions[0].source;
  assert.throws(() => validateNameMap(f), /companion/);
});

test("S1's operations give coalesced choice and documentation names; a dictionary op gives its companion", () => {
  const f = { name: "x_acme_story_item", element: "state" };
  const ops = [1, 2, 3].map((i) => ({ op: "insert", table: "sys_choice", sysId: `${i}`.repeat(32), fields: { ...f, value: `v${i}` } }));
  ops.push({ op: "insert", table: "sys_documentation", sysId: ID, fields: { ...f, language: "en" } });
  ops.push({ op: "insert", table: "sys_properties", sysId: ID });
  const r = expectedNames(ops, []);
  assert.deepEqual(
    r.expected.map((e) => e.name),
    ["sys_choice_set_x_acme_story_item_state", "sys_documentation_x_acme_story_item_state_en", `sys_properties_${ID}`],
  );
  const d = expectedNames([{ op: "insert", table: "sys_dictionary", sysId: ID, fields: f }], []);
  assert.deepEqual(
    d.expected.map((e) => [e.table, e.companion]),
    [
      ["sys_dictionary", false],
      ["sys_documentation", true],
    ],
  );
});

test("a data table with update_synch expects <table>_<sys_id>; without it, notCapturable; without attributes, unknown", () => {
  const ops = (table) => [{ op: "insert", table, sysId: ID }];
  const tracked = { table: "x_acme_story_tracked", attributes: { update_synch: "true" } };
  assert.deepEqual(expectedNames(ops(tracked.table), [tracked]).expected, [{ name: `x_acme_story_tracked_${ID}`, table: tracked.table, companion: false }]);
  const plain = { table: "x_acme_story_item", attributes: {} };
  const p = expectedNames(ops(plain.table), [plain]);
  assert.deepEqual(p.notCapturable, [{ table: plain.table, reason: "update_synch false" }]);
  assert.equal(p.expected.length, 0);
  assert.equal(capturable({ table: "x_acme_story_item" }).result, "unknown");
  assert.equal(capturable({ table: "x_acme_story_item", attributes: null }).result, "unknown");
  assert.equal(capturable({ table: "x_acme_child", parents: ["sys_metadata"] }).result, "capturable");
  assert.equal(capturable({ table: "x_acme_story_item", attributes: { update_synch: false } }).result, "notCapturable");
  const u = expectedNames(ops("x_acme_story_item"), []);
  assert.equal(u.unknown.length, 1);
  assert.equal(u.notCapturable.length, 0);
});

test("names with missing fields, or of unmapped coalesced tables, are unknown", () => {
  const r = expectedNames(
    [
      { op: "update", table: "sys_choice" },
      { op: "insert", table: "sys_ui_list", sysId: ID },
    ],
    [{ table: "sys_ui_list", attributes: { update_synch: "true" } }],
  );
  assert.equal(r.expected.length, 0);
  assert.equal(r.unknown.length, 2);
});

test("resolveTables names the table behind a name; a name no row explains is unknown", () => {
  const r = resolveTables([
    "sys_choice_set_x_acme_story_item_state",
    "sys_documentation_x_acme_story_item_state_en",
    "sys_dictionary_x_acme_story_item_state",
    `sys_ui_policy_action_${ID}`,
    `x_acme_story_tracked_${ID}`,
    "something_else",
    `sys_ui_list_${ID}`,
  ]);
  assert.deepEqual(
    r.map((x) => (x.result === "table" ? x.table : "unknown")),
    ["sys_choice", "sys_documentation", "sys_dictionary", "sys_ui_policy_action", "x_acme_story_tracked", "unknown", "unknown"],
  );
});

test("two records that give one name are reported as a collision, never dropped", () => {
  const op = (name, element) => ({ op: "insert", table: "sys_dictionary", sysId: ID, fields: { name, element } });
  const r = expectedNames([op("a_b", "c"), op("a", "b_c")], []);
  assert.equal(r.expected.length, 2);
  assert.deepEqual(
    r.collisions.map((c) => c.name),
    ["sys_dictionary_a_b_c", "sys_documentation_a_b_c_en"],
  );
  assert.equal(expectedNames([op("a_b", "c"), op("a_b", "c")], []).collisions.length, 0);
});

test("a bad sys_id or name field never reaches a name", () => {
  const bad = [
    { op: "insert", table: "sys_properties", sysId: "../etc" },
    { op: "insert", table: "sys_properties", sysId: ID.toUpperCase() },
    { op: "insert", table: "sys_dictionary", sysId: ID, fields: { name: "a/b", element: "c" } },
    { op: "insert", table: "sys_dictionary", sysId: ID, fields: { name: "a..", element: "c d" } },
    { op: "insert", table: "sys_dictionary", sysId: ID, fields: { name: "a", element: "c\n" } },
  ];
  const r = expectedNames(bad, []);
  assert.equal(r.expected.length, 0);
  assert.equal(r.unknown.length, bad.length);
});

test("resolveTables is anchored: an override or a choice-set id is unknown, whatever the row order", () => {
  const names = [
    `sys_dictionary_override_${ID}`,
    `sys_choice_set_${ID}`,
    `sys_dictionary_x_${ID}`,
    `sys_documentation_extra_${ID}`,
    `sys_properties_${ID}x`,
    `x/${ID}`,
  ];
  const expected = names.map(() => "unknown");
  const map = validateNameMap(data());
  assert.deepEqual(
    resolveTables(names, map).map((x) => x.result),
    expected,
  );
  const flipped = validateNameMap({ ...data(), rows: [...data().rows].reverse() });
  assert.deepEqual(
    resolveTables(names, flipped).map((x) => x.result),
    expected,
  );
  assert.equal(resolveTables([`sys_properties_${ID}`], flipped)[0].table, "sys_properties");
});

test("a duplicate row, a row also unmapped, a non-string name and a fields mismatch are refused", () => {
  const dup = data();
  dup.rows.push({ ...dup.rows[3] });
  assert.throws(() => validateNameMap(dup), /duplicate/);
  const both = data();
  both.unmapped.push({ ...both.unmapped[0], table: "sys_choice" });
  assert.throws(() => validateNameMap(both), /both a row and unmapped/);
  const nm = data();
  nm.rows[0].name = 7;
  assert.throws(() => validateNameMap(nm), /name template/);
  const nt = data();
  nt.rows[0].table = { x: 1 };
  assert.throws(() => validateNameMap(nt), /identifier/);
  const mismatch = data();
  mismatch.rows[0].fields = ["name"];
  assert.throws(() => validateNameMap(mismatch), /fields differ/);
  const extra = data();
  extra.rows[3].fields = ["name"];
  assert.throws(() => validateNameMap(extra), /fields differ/);
  const repeated = data();
  const two = repeated.rows.find((r) => r.fields.length === 2);
  two.fields = [two.fields[0], two.fields[0]];
  assert.throws(() => validateNameMap(repeated), /fields differ/);
});
