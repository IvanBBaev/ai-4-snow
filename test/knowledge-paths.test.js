// Safe page names (src/knowledge/paths.ts, reviews/08 §2.4 N1–N10). The property test runs on
// every CI leg, Windows included, and writes a sample of the names to disk there.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  assertPathBudget,
  identifierName,
  isDeviceName,
  isSafeSegment,
  objectName,
  objectNames,
  pageFileName,
  pagePath,
  PARTS,
  PathRegistry,
  SEGMENT_MAX,
  slug,
} from "../build/knowledge/paths.js";
import { tempDir } from "./support/tmp.mjs";

const DEVICES = ["CON", "prn", "Aux", "nul", "COM0", "com9", "LPT1", "lpt9"];

/** Deterministic PRNG (mulberry32), so a failure reproduces. */
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PIECES = [
  ...DEVICES,
  "Order",
  "order",
  "ORDER",
  "Zürich",
  "Ärger",
  "ǅemal",
  "ﬁle",
  "日本語",
  "😀",
  "\u200b",
  "\u202e",
  "\u0000",
  "\t",
  "\n",
  " ",
  ".",
  "..",
  "-",
  "_",
  "--",
  ":",
  "\\",
  "/",
  '<>|?*"',
  "x".repeat(150),
  "a.b",
  "con.",
  "API v2.1",
];

function randomName(rand) {
  const count = Math.floor(rand() * 5);
  let name = "";
  for (let i = 0; i < count; i++) name += PIECES[Math.floor(rand() * PIECES.length)] + (rand() < 0.3 ? String(Math.floor(rand() * 100)) : "");
  return name;
}

const hex = (rand, n) => Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join("");

test("property: 10k random names give no device names, no case collisions and no segment over 100", () => {
  const rand = prng(601);
  const objects = [];
  const identifiers = new Set();
  for (let i = 0; i < 10_000; i++) {
    const name = randomName(rand);
    const s = slug(name);
    assert.ok(isSafeSegment(`${s}.md`) && s.length <= 94, `slug ${JSON.stringify(name)} → ${s}`);
    assert.ok(!isDeviceName(s), s);
    // Few distinct sys_id prefixes, so N3 collisions really happen.
    objects.push({ name, sysId: `${hex(rand, 2).padStart(12, "0")}${hex(rand, 20)}` });
    const id =
      rand() < 0.1
        ? DEVICES[i % DEVICES.length].toLowerCase()
        : Array.from({ length: 1 + Math.floor(rand() * 80) }, () => "abcdefghijklmnopqrstuvwxyz0123456789_"[Math.floor(rand() * 37)]).join("");
    identifiers.add(id);
  }

  const stems = objectNames(objects);
  const objectFiles = [...stems.values()].map((stem) => `${stem}.md`);
  const identifierFiles = [...identifiers].flatMap((id) => {
    const base = identifierName(id);
    return [pageFileName(base), ...PARTS.map((part, i) => pageFileName(base, part, i + 1)), pageFileName(base, "children", 99)];
  });
  for (const file of [...objectFiles, ...identifierFiles]) {
    assert.ok(file.length <= SEGMENT_MAX, `${file} is ${file.length} characters`);
    assert.ok(isSafeSegment(file), file);
    assert.ok(!isDeviceName(file), file);
  }
  assert.ok(
    objectFiles.some((file) => /--[0-9a-f]{32}\.md$/.test(file)),
    "the generator produced N3 collisions",
  );

  const registry = new PathRegistry();
  for (const file of objectFiles) registry.claim(`script-includes/global/${file}`);
  for (const file of identifierFiles) registry.claim(`tables/${file}`);
  for (const file of identifierFiles) assert.ok(pagePath("tables", file).length <= 120);

  // On disk: every name is a separate, ordinary file (Windows swallows device names and folds case).
  const dir = tempDir("ai4snow-names-");
  const sample = [...objectFiles.slice(0, 600), ...identifierFiles.slice(0, 600)];
  for (const file of sample) writeFileSync(path.join(dir, file), file);
  assert.deepEqual(readdirSync(dir).sort(), [...sample].sort());
});

test("N1: free text becomes [a-z0-9._-], runs collapse, edges are trimmed", () => {
  assert.equal(slug("Create Work Order"), "create-work-order");
  assert.equal(slug("  Zürich: Ärger / Öl  "), "zurich-arger-ol");
  assert.equal(slug("..API v2.1 (beta)--"), "api-v2.1-beta");
  assert.equal(slug("a -- b"), "a-b", "never `--`, the N3 separator");
  assert.equal(slug("İstanbul Ǆ"), "istanbul-dz", "lowercased before accents are dropped");
  assert.equal(slug("日本語"), "unnamed");
  assert.equal(slug(""), "unnamed");
  assert.equal(slug("20261212T01:01:34Z"), "20261212t01-01-34z", "no colons");
});

test("N2: platform identifiers are verbatim; anything else is refused", () => {
  assert.equal(identifierName("x_acme_wo_order"), "x_acme_wo_order");
  assert.equal(pageFileName(identifierName("incident")), "incident.md");
  for (const bad of ["Incident", "a-b", "a.b", "", "x".repeat(81), "../x"]) assert.throws(() => identifierName(bad), /not a platform identifier/, bad);
});

test("N3: free-text objects get <slug>--<sysid12>; a clash falls back to the full sys_id", () => {
  const id = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
  assert.equal(objectName("OrderService", id), "orderservice--a1b2c3d4e5f6");
  assert.equal(objectName("OrderService", id.toUpperCase()), "orderservice--a1b2c3d4e5f6");
  assert.equal(objectName("OrderService", id, true), `orderservice--${id}`);
  assert.throws(() => objectName("x", "nope"), /not a sys_id/);
  const twin = "a1b2c3d4e5f6ffffffffffffffffffff";
  const other = "0000000000000000000000000000000f";
  const names = objectNames([
    { name: "Order Service", sysId: id },
    { name: "order-service", sysId: twin },
    { name: "Order Service", sysId: other },
  ]);
  assert.deepEqual([...names.values()], [`order-service--${id}`, `order-service--${twin}`, "order-service--000000000000"]);
  const long = objectName("y".repeat(300), id, true);
  assert.ok(`${long}.md`.length <= SEGMENT_MAX && long.endsWith(`--${id}`), long);
});

test("N4: device names are matched before the first dot, case-insensitively, and get a leading _", () => {
  for (const name of ["con", "CON.md", "Aux.fields.md", "com0", "LPT9.x"]) assert.ok(isDeviceName(name), name);
  for (const name of ["console", "com10", "lpt", "x.con", "_con"]) assert.ok(!isDeviceName(name), name);
  assert.equal(slug("CON"), "_con");
  assert.equal(slug("nul.txt"), "_nul.txt");
  assert.equal(pageFileName(identifierName("aux"), "fields"), "_aux.fields.md");
  assert.equal(pageFileName(identifierName("con")), "_con.md");
  assert.ok(!isSafeSegment("con.md") && isSafeSegment("_con.md"));
});

test("N5: a second name that differs only by case is a generator bug", () => {
  const registry = new PathRegistry();
  registry.claim("tables/incident.md");
  registry.claim("tables/task.md");
  assert.throws(() => registry.claim("tables/Incident.md"), /collides with "tables\/incident.md"/);
  assert.throws(() => registry.claim("tables/incident.md"), /collides/);
  assert.throws(() => registry.claim("Tables/x.md"), /collides with "tables"/);
  assert.throws(() => registry.claim("tables/task.md/x.md"), /collides/, "a file is not a folder");
});

test("N6: a segment never exceeds 100 characters; long slugs keep 80 characters and a hash", () => {
  const long = slug(`${"Very long name ".repeat(20)}!`);
  assert.ok(long.length > 90 && long.length <= 94, long);
  assert.match(long, /^(very-long-name-)+very--[0-9a-f]{12}$/, "head cut at 80, trailing - trimmed");
  assert.equal(long, slug(`${"Very long name ".repeat(20)}!`), "deterministic");
  assert.notEqual(long, slug(`${"Very long name ".repeat(20)}?`), "the hash is of the whole text");
  assert.ok(!isSafeSegment("x".repeat(101)) && isSafeSegment("x".repeat(100)));
});

test("N7: page paths are relative, safe and within the 120-character budget", () => {
  assert.equal(pagePath("tables", "incident.md"), "tables/incident.md");
  assert.equal(pagePath("script-includes/x_acme_wo", "orderservice--a1b2c3d4e5f6.md"), "script-includes/x_acme_wo/orderservice--a1b2c3d4e5f6.md");
  for (const bad of [["..", "x.md"], ["tables", "a:b.md"], ["/tables"], ["tables", "con.md"], ["Tables", "x.md"], ["tables", "x.md."], ["tables", ""]]) {
    assert.throws(() => pagePath(...bad), /unsafe page path segment/, bad.join("/"));
  }
  assert.throws(() => pagePath("a".repeat(60), "b".repeat(60)), /over the 120-character budget/);
  assert.doesNotThrow(() => assertPathBudget("a".repeat(120)));
  assert.throws(() => assertPathBudget("a".repeat(121)), /121 characters/);
});

test("N10: part files are <base>.<part>[-<n>].md with n ≥ 2", () => {
  assert.equal(pageFileName("task", "fields"), "task.fields.md");
  assert.equal(pageFileName("task", "fields", 2), "task.fields-2.md");
  assert.equal(pageFileName("task", "refs-in"), "task.refs-in.md");
  assert.throws(() => pageFileName("task", "bodies"), /unknown part/);
  assert.throws(() => pageFileName("task", "fields", 0), /whole number/);
  assert.throws(() => pageFileName("task", undefined, 2), /needs a part/);
});
