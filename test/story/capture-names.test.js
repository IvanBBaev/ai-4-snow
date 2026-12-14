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
