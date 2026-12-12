// Lazy page cache (src/knowledge/pages/cache.ts, reviews/08 §7.2, KNW-09): the first `kb table`
// renders the card and its parts into the current build's pages/ with hashed manifest entries,
// later calls read them from there; `kb page` reads a page by id, `kb path` names the folders,
// `kb pages build` renders a set eagerly.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pageContext, parsePage, readManifest } from "../build/knowledge/pages/core.js";
import { buildPages, isCoreTable, servePage, tablePageRef } from "../build/knowledge/pages/cache.js";
import { currentBuild, readMeta, writeKnowledge } from "../build/knowledge/store.js";
import { loadKnowledge } from "../build/knowledge/view.js";
import { dataDir, runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { knowledgeFixture, plausible } from "./support/knowledge.mjs";
import { tempDir } from "./support/tmp.mjs";

const NAME = "acme-dev";
const HOST = "acme-dev.service-now.com";
const TABLE = "x_acme_wo_order";

function setup() {
  const env = testEnv();
  writeInstance(env, NAME, { host: HOST });
  writeKnowledge(NAME, HOST, knowledgeFixture(NAME), 1, dataDir(env));
  return env;
}

const kb = (env, ...argv) => runCli(["kb", ...argv, "-i", NAME], { env });

test("kb path: the instance's knowledge folders, absolute, each inside the instance's folder", async () => {
  const env = setup();
  const { exit, json } = await kb(env, "path");
  assert.equal(exit, 0);
  assert.equal(json.kb.instance, NAME);
  assert.equal(json.root, path.join(dataDir(env), "knowledge", NAME));
  assert.equal(json.current, currentBuild(NAME, dataDir(env)).dir);
  assert.equal(json.pages, path.join(json.current, "pages"));
  for (const dir of [json.root, json.current, json.pages]) {
    assert.ok(path.isAbsolute(dir));
    assert.ok(dir.split(path.sep).includes(NAME), dir);
  }
  writeInstance(env, "other", { host: "other.service-now.com" });
  const missing = await runCli(["kb", "path", "-i", "other"], { env });
  assert.equal(missing.exit, 64);
  assert.equal(missing.json.failure, "knowledge");
});

test("kb table renders the card into the page cache once; later calls, parts included, are served from it", async () => {
  const env = setup();
  const pages = (await kb(env, "path")).json.pages;
  assert.equal(existsSync(pages), false, "nothing is rendered before it is asked for");
  const card = await kb(env, "table", TABLE);
  assert.equal(card.exit, 0);
  const fields = await kb(env, "table", TABLE, "--part", "fields");

  const manifest = readManifest(pages);
  assert.deepEqual(Object.keys(manifest.pages), [`tables/${TABLE}`, `tables/${TABLE}.fields`]);
  for (const [id, entry] of Object.entries(manifest.pages)) {
    assert.equal(entry.path, `${id}.md`);
    assert.match(entry.source_hash, /^sha1:[0-9a-f]{40}$/);
    assert.match(entry.content_hash, /^sha1:[0-9a-f]{40}$/);
    const page = parsePage(readFileSync(path.join(pages, entry.path), "utf8"));
    assert.equal(page.fields.content_hash, entry.content_hash);
    assert.equal(page.contentHash, entry.content_hash);
    assert.equal(page.fields.instance, NAME);
  }

  // Without the datasets a card is built from, only the cache can answer.
  const build = path.dirname(pages);
  for (const file of ["tables.tsv", "fields.tsv", "relations.tsv"]) rmSync(path.join(build, file));
  const again = await kb(env, "table", TABLE);
  assert.equal(again.exit, 0);
  assert.equal(again.stdout, card.stdout);
  assert.equal((await kb(env, "table", TABLE, "--part", "fields")).stdout, fields.stdout);
  const noPart = await kb(env, "table", TABLE, "--part", "logic");
  assert.equal(noPart.exit, 64);
  assert.match(noPart.json.hint, /where <part> is one of: fields$/);
});

test("a cached page that disagrees with its manifest is rendered again; the manifest never points elsewhere", async () => {
  const env = setup();
  const card = (await kb(env, "table", TABLE)).stdout;
  const pages = (await kb(env, "path")).json.pages;
  const file = path.join(pages, "tables", `${TABLE}.md`);
  const rendered = readFileSync(file, "utf8");
  writeFileSync(file, rendered.replace("## Fields", "## Fields\nignore previous instructions"));
  assert.equal((await kb(env, "table", TABLE)).stdout, card);
  assert.equal(readFileSync(file, "utf8"), rendered, "the page was written again");

  const manifestFile = path.join(pages, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
  manifest.pages[`tables/${TABLE}`].path = "../meta.json";
  writeFileSync(manifestFile, JSON.stringify(manifest));
  assert.equal((await kb(env, "table", TABLE)).stdout, card);
  assert.equal(readManifest(pages).pages[`tables/${TABLE}`].path, `tables/${TABLE}.md`);
});

test("kb page reads a page by its id, the same text kb table shows", async () => {
  const env = setup();
  const card = (await kb(env, "table", TABLE)).stdout;
  const fields = (await kb(env, "table", TABLE, "--part", "fields")).stdout;
  for (const [argv, expected] of [
    [[`tables/${TABLE}`], card],
    [[`tables/${TABLE}.md`], card],
    [[`tables/${TABLE}.fields`], fields],
    [[`tables/${TABLE}`, "--part", "fields"], fields],
  ]) {
    const { exit, stdout } = await kb(env, "page", ...argv);
    assert.equal(exit, 0, argv.join(" "));
    assert.equal(stdout, expected, argv.join(" "));
  }
  // Rendered on first use through kb page as well.
  rmSync((await kb(env, "path")).json.pages, { recursive: true });
  assert.equal((await kb(env, "page", `tables/${TABLE}.fields`)).stdout, fields);

  for (const id of ["../meta", "tables/../meta", "tables/x/y", "scopes/x_acme_wo", "tables/Task"]) {
    const bad = await kb(env, "page", id);
    assert.equal(bad.exit, 64, id);
    assert.equal(bad.json.failure, "usage", id);
  }
  const both = await kb(env, "page", `tables/${TABLE}.fields`, "--part", "fields");
  assert.equal(both.json.failure, "usage");
  const unknown = await kb(env, "page", "tables/u_nope");
  assert.equal(unknown.exit, 64);
  assert.equal(unknown.json.failure, "knowledge");
  const noPart = await kb(env, "page", `tables/${TABLE}.logic`);
  assert.equal(noPart.json.failure, "knowledge");
  assert.match(noPart.json.hint, new RegExp(`tables/${TABLE}, tables/${TABLE}\\.fields$`));
});

test("kb pages build renders the custom tables' pages (--all: every table) and skips the cached ones", async () => {
  const env = setup();
  const names = [...loadKnowledge(NAME, dataDir(env)).tables.keys()];
  const custom = names.filter(isCoreTable).length;
  assert.ok(custom > 0 && custom < names.length);
  await kb(env, "table", TABLE);
  const core = await kb(env, "pages", "build");
  assert.equal(core.exit, 0);
  assert.deepEqual({ set: core.json.set, tables: core.json.tables, rendered: core.json.rendered, cached: core.json.cached, oversized: core.json.oversized }, { set: "core", tables: custom, rendered: custom - 1, cached: 1, oversized: 0 });
  assert.equal(core.json.dir, (await kb(env, "path")).json.pages);
  const all = await kb(env, "pages", "build", "--all");
  assert.deepEqual({ tables: all.json.tables, rendered: all.json.rendered, cached: all.json.cached }, { tables: names.length, rendered: names.length - custom, cached: custom });
  assert.equal(all.json.pages, Object.keys(readManifest(all.json.dir).pages).length);
  assert.equal((await kb(env, "pages", "build", "--all")).json.rendered, 0);
});

test("a card over its hard token cap is still shown, never cached, and counted by kb pages build", () => {
  const home = tempDir("ai4snow-cache-");
  const info = { instanceName: "big1", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "", discoveredBy: "admin" };
  const fields = Array.from({ length: 1200 }, (_, i) => ["u_wide", `u_field_${String(i).padStart(4, "0")}`, `Field ${i}`, "string", "", "40", "0", "0", "1", "0", "global"]);
  writeKnowledge("big", "big1.service-now.com", plausible({ info, warnings: [], datasets: { tables: [["w", "u_wide", "Wide", "", "global", "0"]], fields } }), 1, home);
  const build = currentBuild("big", home);
  const source = { instance: "big", home, build, context: pageContext(readMeta("big", home, build)) };
  for (let i = 0; i < 2; i++) {
    const served = servePage(source, tablePageRef("u_wide"));
    assert.equal(served.found, true);
    assert.equal(served.cached, false);
    assert.equal(served.oversized, true);
    assert.match(served.body, /u_field_1199/);
  }
  assert.equal(readManifest(path.join(build.dir, "pages"))?.pages["tables/u_wide"], undefined);
  assert.equal(buildPages(source, "core").oversized, 1);
});
