import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { tempDir } from "./support/tmp.mjs";
import { REFERENCE, writeSnapshot } from "../scripts/gen-snapshot.mjs";
import { currentBuild, readTsv } from "../build/knowledge/store.js";

const SCALE = 0.02;

function files(home) {
  const root = path.join(home, "knowledge", "synthetic");
  return Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const file = path.join(entry.parentPath, entry.name);
        return [path.relative(root, file).split(path.sep).join("/"), readFileSync(file)];
      }),
  );
}

test("the synthetic snapshot generator is deterministic: same seed, same bytes", () => {
  const first = writeSnapshot({ seed: 7, scale: SCALE, home: tempDir() });
  const second = writeSnapshot({ seed: 7, scale: SCALE, home: tempDir() });
  const a = files(first.home);
  const b = files(second.home);
  assert.ok(Object.keys(a).includes("current.txt") && Object.keys(a).some((name) => name.endsWith("/fields.tsv")));
  assert.deepEqual(Object.keys(b).sort(), Object.keys(a).sort());
  for (const [name, bytes] of Object.entries(a)) assert.ok(bytes.equals(b[name]), `${name} differs`);

  const other = files(writeSnapshot({ seed: 8, scale: SCALE, home: tempDir() }).home);
  assert.notEqual(other["current.txt"].toString(), a["current.txt"].toString());
});

test("the synthetic snapshot scales the reference counts and carries hostile labels", () => {
  const { home, meta } = writeSnapshot({ seed: 1, scale: SCALE, home: tempDir() });
  for (const key of ["tables", "fields", "choices", "business_rules"]) assert.equal(meta.counts[key], Math.round(REFERENCE[key] * SCALE), key);
  const build = currentBuild("synthetic", home);
  const tables = readTsv("synthetic", "tables", home, build);
  assert.equal(tables.find((t) => t.name === "incident")?.parent, "task");
  assert.ok(tables.some((t) => t.scope.startsWith("x_acme_")));
  assert.ok(tables.every((t) => t.scope === "global" || t.scope.startsWith("x_acme_")));
  const labels = readTsv("synthetic", "fields", home, build).map((f) => f.label);
  for (const needle of ["\t", "\n", "|", "\\"])
    assert.ok(
      labels.some((l) => l.includes(needle)),
      JSON.stringify(needle),
    );
  assert.ok(labels.some((l) => /[^\x00-\x7f]/.test(l)));
});
