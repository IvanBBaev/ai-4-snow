import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expired, objectsFolder, putObject, readObject, stableJson, sweepExpired } from "../build/store/cas.js";
import { partsOf } from "../build/store/spill.js";
import { tempDir } from "./support/tmp.mjs";

const key = Buffer.alloc(32, 7);
const options = (home, now = 1_000, extra = {}) => ({ home, instance: "dev", kind: "spill", key, maskVersion: 21, now, ...extra });

test("B-242: an object is named by the keyed hash of its content, whatever the key order; the first write's time stays", () => {
  const home = tempDir("ai4snow-cas-");
  const a = putObject(options(home, 1_000), { returned: true, result: { b: 1, a: 2 } });
  const b = putObject(options(home, 9_000), { result: { a: 2, b: 1 }, returned: true });
  assert.equal(a, b);
  assert.equal(stableJson({ b: 1, a: 2 }), stableJson({ a: 2, b: 1 }));
  assert.equal(readdirSync(objectsFolder(home, "dev", "spill")).length, 1);
  assert.equal(readObject(home, "dev", "spill", a, key).createdAt, new Date(1_000).toISOString());
  assert.notEqual(putObject(options(home, 1_000, { key: Buffer.alloc(32, 8) }), { returned: true, result: { b: 1, a: 2 } }), a);
});

test("B-242: an object whose name does not match its content, or a name that is no hash, is not read", () => {
  const home = tempDir("ai4snow-cas-");
  const name = putObject(options(home), { returned: true, result: 1 });
  assert.equal(readObject(home, "dev", "spill", "../x", key), "absent");
  assert.equal(readObject(home, "dev", "spill", "0".repeat(64), key), "absent");
  assert.equal(readObject(home, "dev", "spill", name, Buffer.alloc(32, 9)), "invalid");
  const file = path.join(objectsFolder(home, "dev", "spill"), `${name}.json`);
  writeFileSync(file, "{}");
  assert.equal(readObject(home, "dev", "spill", name, key), "invalid");
});

test("B-242: an object reads at exactly its class's age and not after; the sweep deletes the older ones; null keeps all", () => {
  const home = tempDir("ai4snow-cas-");
  const day = 24 * 3600 * 1000;
  const name = putObject(options(home, 0), { returned: true, result: 1 });
  assert.equal(expired(new Date(0).toISOString(), day, day), false);
  assert.equal(expired(new Date(0).toISOString(), day, day + 1000), true);
  assert.equal(expired(new Date(0).toISOString(), null, 10 * day), false);
  assert.equal(sweepExpired(home, "dev", "spill", null, 10 * day), 0);
  assert.equal(sweepExpired(home, "dev", "spill", day, day), 0);
  assert.equal(sweepExpired(home, "dev", "spill", day, day + 1000), 1);
  assert.equal(existsSync(path.join(objectsFolder(home, "dev", "spill"), `${name}.json`)), false);
});

test("B-242: parts of whole items and cut text join back to the document, each within the budget", () => {
  const rows = Array.from({ length: 300 }, (_, i) => ({ n: i, t: "é😀".repeat(20) }));
  const parts = partsOf({ returned: true, result: rows, logs: ["a", "b"] }, 2048);
  assert.deepEqual(
    parts.filter((p) => p.section === "result").flatMap((p) => p.items),
    rows,
  );
  assert.deepEqual(
    parts.filter((p) => p.section === "logs").flatMap((p) => p.items),
    ["a", "b"],
  );
  for (const part of parts) assert.ok(Buffer.byteLength(JSON.stringify(part)) <= 2048);
  const text = partsOf({ returned: true, result: "😀".repeat(5000) }, 1024);
  assert.equal(text.map((p) => p.text).join(""), JSON.stringify("😀".repeat(5000)));
});

test("B-242: a createdAt ahead of the clock, or no time at all, counts as expired", () => {
  assert.equal(expired(new Date(10 * 60_000).toISOString(), 1000, 0), true);
  assert.equal(expired(new Date(30_000).toISOString(), 1000, 0), false);
  assert.equal(expired("never", 1000, 0), true);
});

test("B-242: the sweep deletes what a read refuses: a createdAt ahead of the clock, a number, none", () => {
  const home = tempDir("ai4snow-cas-");
  const dir = objectsFolder(home, "dev", "spill");
  const day = 24 * 3600 * 1000;
  const names = [
    { returned: true, result: 1 },
    { returned: true, result: 2 },
    { returned: true, result: 3 },
  ].map((c) => putObject(options(home, 5 * day), c));
  const set = (name, createdAt) => {
    const file = path.join(dir, `${name}.json`);
    const envelope = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...envelope, createdAt }));
  };
  set(names[0], new Date(50 * day).toISOString());
  set(names[1], 9e15);
  set(names[2], undefined);
  assert.equal(sweepExpired(home, "dev", "spill", day, 5 * day), 3);
});
