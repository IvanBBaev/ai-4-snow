// The map from each kind of record or logic to its datasets (src/knowledge/sources.ts, B-636).
import { test } from "node:test";
import assert from "node:assert/strict";
import { DATASETS } from "../build/knowledge/extract.js";
import { SOURCE_KINDS } from "../build/knowledge/sources.js";
import { CODE_DATASETS } from "../build/knowledge/view.js";

test("every kind of record or logic is listed once, with the datasets that model it", () => {
  assert.deepEqual(
    SOURCE_KINDS.map(({ kind, datasets }) => [kind, datasets]),
    [
      ["business_rules", ["business_rules"]],
      ["client_scripts", ["client_scripts"]],
      ["ui_actions", ["ui_actions"]],
      ["ui_policies", ["ui_policies", "ui_policy_actions"]],
      ["data_policies", ["data_policies", "data_policy_rules"]],
      ["acls", ["acls"]],
      ["notifications", []],
      ["flows", ["flows", "flow_triggers"]],
      ["form_layout", []],
      ["hints", []],
      ["properties", []],
    ],
  );
  const labels = SOURCE_KINDS.map((s) => s.label);
  assert.equal(new Set(labels).size, labels.length);
  const tables = SOURCE_KINDS.flatMap((s) => s.tables);
  assert.equal(new Set(tables).size, tables.length, "a platform table belongs to one kind");
});

test("a kind is modelled exactly when the discover reads its tables, so the map cannot fall behind the datasets", () => {
  const tableOf = new Map(DATASETS.map((spec) => [spec.file, spec.table]));
  const read = new Set(DATASETS.map((spec) => spec.table));
  for (const { kind, tables, datasets } of SOURCE_KINDS) {
    assert.ok(tables.length > 0, kind);
    assert.deepEqual(
      datasets.map((file) => tableOf.get(file)),
      tables.filter((table) => read.has(table)),
      `${kind}: its datasets read its tables`,
    );
  }
  // Everything a table card reads as code or policy belongs to a kind that acts on tables.
  const acting = SOURCE_KINDS.filter((s) => s.actsOnTable).flatMap((s) => s.datasets);
  for (const dataset of CODE_DATASETS) assert.ok(acting.includes(dataset), dataset);
});
