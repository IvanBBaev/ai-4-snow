// B-630: the parity harness (test/support/parity.mjs) on the acme-dev fixture and a small B-309 snapshot, and on a build
// whose every list page continues in parts. Every kb view and every page type renders the same bytes with index.db and
// with SQLite switched off, and no SQLite prefilter drops a row the TSV path's predicate accepts. Where node:sqlite has no
// FTS5 (Node 22.13.0) no build has an index.db, so there is nothing to compare and these tests skip. The test of the
// test: a prefilter that drops one accepted row fails both, and a view or a template without a parity row fails the
// completeness check.
import { test } from "node:test";
import assert from "node:assert/strict";
import { HOST, writeSnapshot } from "../scripts/gen-snapshot.mjs";
import { IndexDb, sqliteStatus } from "../build/knowledge/index-db.js";
import { writeKnowledge } from "../build/knowledge/store.js";
import { loadKnowledge } from "../build/knowledge/view.js";
import { dataDir, testEnv, writeInstance } from "./support/cli.mjs";
import { knowledgeFixture } from "./support/knowledge.mjs";
import {
  assertSame,
  assertSupersets,
  buildOf,
  cardsTwice,
  coverage,
  gaps,
  parityRows,
  parityTargets,
  prefilterCases,
  random,
  renderTwice,
  spillingExtraction,
} from "./support/parity.mjs";

const { sqlite, reason } = sqliteStatus();
const needsSqlite = sqlite ? {} : { skip: `node:sqlite is not usable here: ${reason}` };
const TAKEN = () => new Date("2026-01-01T00:00:00.000Z");

/** The committed acme-dev fixture as a build. */
function fixture() {
  const env = testEnv();
  writeInstance(env, "acme-dev", { host: "acme-dev.service-now.com" });
  writeKnowledge("acme-dev", "acme-dev.service-now.com", knowledgeFixture("acme-dev"), 1, dataDir(env), { now: TAKEN });
  return { instance: "acme-dev", env };
}

/** A small B-309 snapshot: hostile labels, Unicode, deep hierarchies, code, flows and REST APIs. */
function snapshot() {
  const env = testEnv();
  writeInstance(env, "synthetic", { host: HOST, customDomain: true });
  writeSnapshot({ seed: 3, scale: 0.01, home: dataDir(env) });
  return { instance: "synthetic", env };
}

/** A build whose every list page continues in parts (spillingExtraction). */
function lists() {
  const env = testEnv();
  writeInstance(env, "acme-lists", { host: "acme-lists.service-now.com" });
  writeKnowledge("acme-lists", "acme-lists.service-now.com", spillingExtraction(), 1, dataDir(env), { now: TAKEN });
  return { instance: "acme-lists", env };
}

/** The builds of the byte comparison, with their rows; the spilling build needs only the entry pages, which `page index` renders. */
const BUILDS = {
  "the acme-dev fixture": { make: fixture, rows: parityRows, cards: true },
  "a small B-309 snapshot": { make: snapshot, rows: parityRows, cards: true },
  "a build whose every list continues in parts": { make: lists, rows: () => [["page", "index"]], cards: false },
};
/** What each build's parity test covered, by build: the completeness test needs them all. */
const covered = new Map();

for (const [name, { make, rows, cards }] of Object.entries(BUILDS))
  test(`every kb view and every page render the same bytes with index.db and with SQLite switched off: ${name}`, needsSqlite, async () => {
    const target = make();
    const rendered = [...(await renderTwice(target, rows(target))), ...(cards ? cardsTwice(target) : [])];
    assertSame(rendered);
    covered.set(name, coverage(rendered));
  });

test("every kb view, page type and template has a parity row, and every one rendered is a target", needsSqlite, async () => {
  assert.deepEqual([...covered.keys()], Object.keys(BUILDS), "the parity test of every build ran first");
  const union = { views: new Set(), types: new Set(), templates: new Set() };
  for (const one of covered.values()) for (const [kind, set] of Object.entries(one)) for (const item of set) union[kind].add(item);
  assert.deepEqual(gaps(await parityTargets(), union), []);
});

test("a kb view, a page type or a template without a parity row, or one rendered that is no target, fails the completeness check", async () => {
  const targets = await parityTargets();
  const all = { views: new Set(targets.views), types: new Set(targets.types), templates: new Set(targets.templates) };
  assert.ok(
    targets.views.includes("table") && targets.types.includes("table-part") && ["flow@2", "scope-index-part@1"].every((t) => targets.templates.includes(t)),
    "the lists are read from the build, the part templates of the lists among them",
  );
  assert.deepEqual(gaps(targets, all), []);
  const grown = { views: [...targets.views, "brand-new"], types: [...targets.types, "brand-new"], templates: [...targets.templates, "brand-new@1"] };
  assert.deepEqual(gaps(grown, all), ["kb brand-new", "page type brand-new", "template brand-new@1"]);
  all.templates.add("brand-new-part@1");
  assert.deepEqual(gaps(targets, all), ["template brand-new-part@1 is rendered but is no target"]);
});

const SEEDS = [1, 2, 3];
/** The builds of the property test: the spec's two. */
const PROPERTY_BUILDS = { "the acme-dev fixture": fixture, "a small B-309 snapshot": snapshot };

for (const [name, make] of Object.entries(PROPERTY_BUILDS))
  test(`no SQLite prefilter drops a row the TSV path's predicate accepts (seeded): ${name}`, needsSqlite, () => {
    const target = make();
    const { home, build } = buildOf(target);
    const kb = loadKnowledge(target.instance, home, build);
    const index = IndexDb.open(build.dir);
    assert.ok(index, "the build's index.db is usable");
    try {
      const exercised = {};
      for (const seed of SEEDS) {
        const counts = assertSupersets(index, kb, prefilterCases(kb, random(seed), 300), seed);
        for (const [prefilter, n] of Object.entries(counts)) exercised[prefilter] = (exercised[prefilter] ?? 0) + n;
      }
      // Every prefilter met cases the predicate accepts rows for, so none passed on empty answers alone.
      for (const prefilter of ["findTables", "findFields", "rowsWhere", "tablesWithField"])
        assert.ok((exercised[prefilter] ?? 0) >= 20, `${prefilter}: ${exercised[prefilter] ?? 0} cases with accepted rows`);
    } finally {
      index.close();
    }
  });

/** `index`, with `prefilter` dropping the first row of every answer that has one. */
function dropping(index, prefilter) {
  return new Proxy(index, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (typeof value !== "function") return value;
      if (property !== prefilter) return value.bind(target);
      return (...args) => {
        const answer = value.apply(target, args);
        return answer instanceof Set ? new Set([...answer].slice(1)) : answer.slice(1);
      };
    },
  });
}

test("a prefilter that drops one accepted row fails the property test", needsSqlite, () => {
  const target = snapshot();
  const { home, build } = buildOf(target);
  const kb = loadKnowledge(target.instance, home, build);
  const index = IndexDb.open(build.dir);
  try {
    const cases = prefilterCases(kb, random(1), 300);
    assertSupersets(index, kb, cases, 1);
    for (const prefilter of ["findTables", "findFields", "rowsWhere", "tablesWithField"])
      assert.throws(() => assertSupersets(dropping(index, prefilter), kb, cases, 1), new RegExp(`seed 1, case \\d+: ${prefilter}\\(.*\\) drops 1 of the`));
  } finally {
    index.close();
  }
});

test("a prefilter that drops one row through the CLI fails the byte comparison", needsSqlite, async () => {
  const target = fixture();
  const rows = [
    ["table", "x_acme_wo_order"],
    ["find", "order"],
  ];
  assertSame(await renderTwice(target, rows));
  for (const [prefilter, row] of [
    ["rowsWhere", rows[0]],
    ["findTables", rows[1]],
  ]) {
    const original = IndexDb.prototype[prefilter];
    IndexDb.prototype[prefilter] = function (...args) {
      return original.apply(this, args).slice(1);
    };
    try {
      const rendered = await renderTwice(target, [row]);
      assert.throws(() => assertSame(rendered), new RegExp(`kb ${row.join(" ")}: `));
    } finally {
      IndexDb.prototype[prefilter] = original;
    }
  }
});
