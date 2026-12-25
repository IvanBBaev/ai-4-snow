// B-442 (R-09): a build's page cache stays under its cap, the oldest pages dropped first. Each test gives the cache a
// small cap through PageSource.cacheMax; only the default is the product's 64 MB.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs, {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { capPages, PAGE_CACHE_MAX } from "../build/knowledge/pages/cap.js";
import { buildPages, carryPages, servePage, serveRendered, tablePageRef } from "../build/knowledge/pages/cache.js";
import { pageContext, readManifest } from "../build/knowledge/pages/core.js";
import { diagramInput, inheritancePage } from "../build/knowledge/pages/mermaid-erd.js";
import { buildCoreSet, serveEntryPage } from "../build/knowledge/pages/entry.js";
import { serveObjectPage } from "../build/knowledge/pages/object-cache.js";
import { parseObjectPageId } from "../build/knowledge/pages/objects.js";
import { MASK_VERSION } from "../build/mask/index.js";
import { currentBuild, readMeta, writeKnowledge } from "../build/knowledge/store.js";
import { loadKnowledge } from "../build/knowledge/view.js";
import { knowledgeFixture } from "./support/knowledge.mjs";
import { tempDir } from "./support/tmp.mjs";

const NAME = "acme-dev";
const HOST = "acme-dev.service-now.com";
const TABLE = "x_acme_wo_order";
const CARD = `tables/${TABLE}`;
const ALL = Number.POSITIVE_INFINITY;

/** A build of the fixture in a data folder of its own, as a page source. */
function sourceOf(cacheMax = ALL, home = tempDir("ai4snow-cap-")) {
  writeKnowledge(NAME, HOST, knowledgeFixture(NAME), 1, home);
  const build = currentBuild(NAME, home);
  return { instance: NAME, home, build, context: pageContext(readMeta(NAME, home, build)), cacheMax };
}
const pagesOf = (source) => path.join(source.build.dir, "pages");

/** The files below `dir`, by relative path, with their sizes. */
function filesOf(dir) {
  const found = {};
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    if (entry.isFile()) found[path.relative(dir, file).split(path.sep).join("/")] = statSync(file).size;
  }
  return found;
}
const sizeOf = (dir) => Object.values(filesOf(dir)).reduce((sum, size) => sum + size, 0);
const pageFiles = (dir) =>
  Object.keys(filesOf(dir))
    .filter((name) => name.endsWith(".md"))
    .sort();
/** The manifest and the page files name the same pages. */
const assertConsistent = (dir) =>
  assert.deepEqual(
    Object.keys(readManifest(dir).pages)
      .map((id) => `${id}.md`)
      .sort(),
    pageFiles(dir),
  );

/** A page file of the CLI's for the page `id`, padded to `size` bytes. */
const pageOf = (id, size) => `---\nai4snow_page: 1\npage_type: x\npage_id: ${id}\n---\n`.padEnd(size, "x");

/** A pages folder of plain page files, `sizes` bytes each, written a second apart in the order given, with their manifest. */
function plainCache(sizes, buildId = "b1") {
  const dir = path.join(tempDir("ai4snow-cap-"), "pages");
  const pages = {};
  let at = Date.parse("2026-01-01T00:00:00Z") / 1000;
  for (const [id, size] of Object.entries(sizes)) {
    const file = path.join(dir, `${id}.md`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, pageOf(id, size));
    utimesSync(file, at, at++);
    pages[id] = { path: `${id}.md`, source_hash: "s", content_hash: "c", template: "t" };
  }
  writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ format: 1, build_id: buildId, masking: MASK_VERSION, pages }));
  return dir;
}
const manifestSize = (dir) => statSync(path.join(dir, "manifest.json")).size;

test("the product's cap is 64 MB a build", () => {
  assert.equal(PAGE_CACHE_MAX, 64 * 1024 * 1024);
});

test("past the cap the oldest pages go first, by the time they were written and not by name, until the cache fits", () => {
  const dir = plainCache({ "scripts/z": 1000, "scripts/m": 1000, "scripts/a": 1000, "scripts/b": 1000 });
  capPages(dir, "b1", manifestSize(dir) + 4000);
  assert.equal(pageFiles(dir).length, 4, "at the cap nothing goes");
  capPages(dir, "b1", manifestSize(dir) + 3999);
  assert.deepEqual(pageFiles(dir), ["scripts/a.md", "scripts/b.md", "scripts/m.md"]);
  capPages(dir, "b1", manifestSize(dir) + 2000);
  assert.deepEqual(pageFiles(dir), ["scripts/a.md", "scripts/b.md"]);
});

test("a table's card and its parts go together, so no cached card names a missing part and none lacks its own", () => {
  const dir = plainCache({ "tables/t": 100, "scripts/s": 100, "tables/t.fields": 100, "tables/t.logic-2": 100, "tables/u": 100 });
  // The group of t is as old as its newest page, so the older script goes first.
  capPages(dir, "b1", manifestSize(dir) + 499);
  assert.deepEqual(pageFiles(dir), ["tables/t.fields.md", "tables/t.logic-2.md", "tables/t.md", "tables/u.md"]);
  capPages(dir, "b1", manifestSize(dir) + 350);
  assert.deepEqual(pageFiles(dir), ["tables/u.md"]);
});

test("rendering pages past the cap: every writer of the cache leaves it under the cap, consistent, and serves its page", async () => {
  const full = sourceOf();
  const object = parseObjectPageId("integrations/index");
  const card = () => tablePageRef(TABLE);
  const kb = loadKnowledge(NAME, full.home, full.build);
  const meta = (source) => readMeta(NAME, source.home, source.build);
  const writers = {
    "a table card": (source) => servePage(source, card()),
    "a diagram": (source) => serveRendered(source, `diagrams/${TABLE}.inheritance`, () => [diagramInput(inheritancePage(kb, TABLE))]),
    "an object page": (source) => serveObjectPage(source, object),
    "the entry pages": (source) => serveEntryPage(source, meta(source), "index"),
    "a set of tables": (source) => buildPages(source, "all"),
    "the core set": (source) => buildCoreSet(source, meta(source), "all"),
  };
  for (const [what, work] of Object.entries(writers)) {
    const uncapped = sourceOf();
    const expected = work(uncapped);
    const size = sizeOf(pagesOf(uncapped));
    for (const cap of [Math.floor(size * 0.6), 1]) {
      const source = sourceOf(cap);
      const served = work(source);
      if (cap === 1) assert.deepEqual(pageFiles(pagesOf(source)), [], `${what}: a page larger than the cap is not kept`);
      else assert.ok(sizeOf(pagesOf(source)) <= cap, `${what}: ${sizeOf(pagesOf(source))} bytes under a cap of ${cap}`);
      assertConsistent(pagesOf(source));
      if (expected.body !== undefined) {
        const own = (body) => body.replaceAll(uncapped.build.id, "<build>").replaceAll(source.build.id, "<build>");
        assert.equal(own(served.body), own(expected.body), `${what}: served whole`);
      } else {
        const { tables } = served.tables?.tables === undefined ? served : served.tables;
        assert.ok(tables > 0, `${what} rendered its tables`);
      }
    }
  }
});

test("a set of tables counts the pages the cache kept, and renders the dropped ones again", () => {
  const uncapped = sourceOf();
  buildPages(uncapped, "all");
  const source = sourceOf(Math.floor(sizeOf(pagesOf(uncapped)) / 2));
  const first = buildPages(source, "all");
  assert.equal(first.rendered, first.tables);
  assert.equal(first.pages, pageFiles(pagesOf(source)).length);
  assert.ok(first.pages < pageFiles(pagesOf(uncapped)).length);
  assert.ok(buildPages(source, "all").rendered > 0);
  assert.ok(sizeOf(pagesOf(source)) <= source.cacheMax);
});

test("the last page asked for stays, the first one goes, and the dropped one is served again with its parts", () => {
  const probe = sourceOf();
  const card = servePage(probe, tablePageRef(TABLE)).body;
  const order = sizeOf(pagesOf(probe));
  const source = sourceOf(order + 200);
  servePage(source, tablePageRef(TABLE));
  for (const name of pageFiles(pagesOf(source))) utimesSync(path.join(pagesOf(source), name), 1, 1);
  assert.equal(servePage(source, tablePageRef("task")).found, true);
  assert.ok(existsSync(path.join(pagesOf(source), "tables", "task.md")));
  assert.equal(existsSync(path.join(pagesOf(source), `${CARD}.md`)), false);
  assert.equal(servePage(source, tablePageRef(TABLE, { part: "fields", n: 1 })).found, true, "the part is not reported missing");
  const again = servePage(source, tablePageRef(TABLE));
  assert.equal(again.body.replaceAll(source.build.id, "b"), card.replaceAll(probe.build.id, "b"));
});

test("carrying pages into a new build keeps that build's cache under the cap", () => {
  const previous = sourceOf();
  buildPages(previous, "all");
  const size = sizeOf(pagesOf(previous));
  const next = sourceOf(Math.floor(size / 2), previous.home);
  assert.notEqual(next.build.id, previous.build.id);
  rmSync(pagesOf(next), { recursive: true, force: true });
  assert.ok(carryPages(previous, next).copied.length > 0);
  assert.ok(sizeOf(pagesOf(next)) <= next.cacheMax);
  assert.ok(pageFiles(pagesOf(next)).length > 0);
  assertConsistent(pagesOf(next));
  assert.equal(sizeOf(pagesOf(previous)), size, "the previous build is not touched");
});

test("only the cache's own files are deleted: no other file, no link and nothing a link leads to", { skip: process.platform === "win32" }, () => {
  const outside = tempDir("ai4snow-cap-outside-");
  writeFileSync(path.join(outside, "kept.md"), pageOf("scripts/hard", 5000));
  const dir = plainCache({ "scripts/a": 100, "scripts/b": 100 });
  writeFileSync(path.join(dir, "notes.txt"), "x".repeat(5000));
  symlinkSync(outside, path.join(dir, "linked"));
  symlinkSync(path.join(outside, "kept.md"), path.join(dir, "scripts", "link.md"));
  capPages(dir, "b1", 1);
  assert.deepEqual(readdirSync(path.join(dir, "scripts")), ["link.md"]);
  assert.ok(existsSync(path.join(dir, "notes.txt")) && lstatSync(path.join(dir, "linked")).isSymbolicLink());
  assert.equal(statSync(path.join(outside, "kept.md")).size, 5000);
  // A hard link: only the cache's name for the file goes.
  const hard = plainCache({ "scripts/a": 100 });
  linkSync(path.join(outside, "kept.md"), path.join(hard, "scripts", "hard.md"));
  capPages(hard, "b1", 1);
  assert.deepEqual(pageFiles(hard), []);
  assert.equal(statSync(path.join(outside, "kept.md")).size, 5000);
  // The pages folder is itself a link.
  const linked = path.join(tempDir("ai4snow-cap-"), "pages");
  const target = plainCache({ "scripts/a": 100 });
  symlinkSync(target, linked);
  capPages(linked, "b1", 1);
  assert.deepEqual(pageFiles(target), ["scripts/a.md"]);
});

test("a linked pages folder, or a linked folder in it, is not written through; the read is served", { skip: process.platform === "win32" }, () => {
  for (const linked of ["pages", "pages/tables"]) {
    const source = sourceOf();
    const outside = tempDir("ai4snow-cap-outside-");
    const at = path.join(source.build.dir, linked);
    mkdirSync(path.dirname(at), { recursive: true });
    symlinkSync(outside, at);
    assert.equal(servePage(source, tablePageRef(TABLE)).found, true, linked);
    assert.equal(serveEntryPage(source, readMeta(NAME, source.home, source.build), "index").found, true, linked);
    assert.throws(() => buildPages(source, "all"), /is not a folder of the build/, linked);
    assert.deepEqual(readdirSync(outside), [], linked);
  }
});

test("a page that cannot be deleted stays with its entry, and the read is served", { skip: process.platform === "win32" || process.getuid?.() === 0 }, () => {
  const dir = plainCache({ "scripts/a": 100, "tables/t": 100, "tables/t.fields": 100, "processes/p": 100 });
  const locked = ["scripts", "tables"].map((name) => path.join(dir, name));
  for (const folder of locked) chmodSync(folder, 0o500);
  try {
    capPages(dir, "b1", 1);
  } finally {
    for (const folder of locked) chmodSync(folder, 0o700);
  }
  assert.deepEqual(pageFiles(dir), ["scripts/a.md", "tables/t.fields.md", "tables/t.md"]);
  assertConsistent(dir);

  const source = sourceOf(1);
  const tables = path.join(pagesOf(source), "tables");
  mkdirSync(tables, { recursive: true });
  writeFileSync(path.join(tables, "old.md"), pageOf("tables/old", 100));
  chmodSync(tables, 0o500);
  try {
    assert.equal(servePage(source, tablePageRef(TABLE)).found, true);
  } finally {
    chmodSync(tables, 0o700);
  }
});

test("a file the CLI did not write is kept and not counted, whatever its name; a page of its own that no manifest names is dropped (B-442)", () => {
  const foreign = {
    "notes.md": "# My notes\n".padEnd(5000, "x"),
    "tables/notes.md": "---\ntitle: notes\npage_id: tables/notes\n---\n".padEnd(5000, "x"),
    "scripts/copy.md": pageOf("scripts/a", 5000),
    "scripts/empty.md": "",
    "scripts/draft.md.tmp-1": "my draft".padEnd(5000, "x"),
  };
  const dir = plainCache({ "scripts/a": 100, "scripts/b": 100 });
  mkdirSync(path.join(dir, "tables"));
  for (const [name, text] of Object.entries(foreign)) {
    writeFileSync(path.join(dir, name), text);
    utimesSync(path.join(dir, name), 1, 1);
  }
  const own = ["tables/orphan.md", "tables/orphan.md.tmp-1", "tables/cut.md.tmp-2", "manifest.json.tmp-3"].map((name) => path.join(dir, name));
  writeFileSync(own[0], pageOf("tables/orphan", 100));
  writeFileSync(own[1], pageOf("tables/orphan", 100));
  writeFileSync(own[2], "");
  writeFileSync(own[3], "{".padEnd(100, "x"));
  for (const file of own) utimesSync(file, 2, 2);
  const kept = () => Object.keys(foreign).filter((name) => existsSync(path.join(dir, name)) && readFileSync(path.join(dir, name), "utf8") === foreign[name]);
  capPages(dir, "b1", manifestSize(dir) + 500);
  assert.deepEqual(own.map(existsSync), [true, true, true, true], "the foreign files do not count, so the cache is at its cap");
  capPages(dir, "b1", manifestSize(dir) + 200);
  assert.deepEqual([...own.map(existsSync), existsSync(path.join(dir, "scripts/a.md"))], [false, false, false, false, true]);
  capPages(dir, "b1", 1);
  assert.deepEqual(kept(), Object.keys(foreign));
  assert.deepEqual(readManifest(dir).pages, {});

  // In the place of a page the manifest names.
  const replaced = plainCache({ "scripts/a": 100, "scripts/b": 100 });
  writeFileSync(path.join(replaced, "scripts", "a.md"), foreign["notes.md"]);
  capPages(replaced, "b1", 1);
  assert.deepEqual(pageFiles(replaced), ["scripts/a.md"]);
  assert.equal(readFileSync(path.join(replaced, "scripts", "a.md"), "utf8"), foreign["notes.md"]);
});

test("a page written again between the listing and its turn is kept with its entry (B-442)", () => {
  const written = {
    // As writeFileAtomic does it, within the clock's resolution: another file with the same time.
    "replaced by another file": (file, { atime, mtime }) => {
      writeFileSync(`${file}.new`, pageOf("scripts/b", 100));
      utimesSync(`${file}.new`, atime, mtime);
      renameSync(`${file}.new`, file);
    },
    "written in place": (file) => writeFileSync(file, pageOf("scripts/b", 100)),
  };
  for (const [what, again] of Object.entries(written)) {
    const dir = plainCache({ "scripts/a": 100, "scripts/b": 100, "scripts/c": 100 });
    const page = path.join(dir, "scripts", "b.md");
    const real = fs.unlinkSync;
    const restore = () => {
      fs.unlinkSync = real;
      syncBuiltinESMExports();
    };
    fs.unlinkSync = (file) => {
      restore();
      real(file);
      again(page, statSync(page));
    };
    syncBuiltinESMExports();
    try {
      capPages(dir, "b1", 1);
    } finally {
      restore();
    }
    assert.deepEqual(pageFiles(dir), ["scripts/b.md"], what);
    assertConsistent(dir);
  }
});

test("a temp file an interrupted write left is dropped once it is old; a fresh one is another process's", () => {
  const dir = plainCache({ "scripts/a": 100 });
  const [old, fresh] = ["old.md.tmp-1", "fresh.md.tmp-2"].map((name) => path.join(dir, "scripts", name));
  for (const [file, id] of [
    [old, "scripts/old"],
    [fresh, "scripts/fresh"],
  ])
    writeFileSync(file, pageOf(id, 100));
  utimesSync(old, 1, 1);
  capPages(dir, "b1", manifestSize(dir) + 250);
  assert.deepEqual([existsSync(old), existsSync(fresh), pageFiles(dir).length], [false, true, 1]);
  capPages(dir, "b1", 1);
  assert.ok(existsSync(fresh));
});

test("another build's manifest is left as it is; a missing folder or a broken manifest is no error", () => {
  const dir = plainCache({ "scripts/a": 100 }, "other");
  const before = readFileSync(path.join(dir, "manifest.json"), "utf8");
  capPages(dir, "b1", 1);
  assert.equal(readFileSync(path.join(dir, "manifest.json"), "utf8"), before);
  capPages(path.join(dir, "missing"), "b1", 1);
  const broken = plainCache({ "scripts/a": 100 });
  writeFileSync(path.join(broken, "manifest.json"), "{");
  capPages(broken, "b1", 1);
  assert.deepEqual(pageFiles(broken), []);
});

test("processes that render and drop pages of one build at once all serve their pages, and the cache ends under the cap", async () => {
  const uncapped = sourceOf();
  buildPages(uncapped, "all");
  const source = sourceOf(Math.floor(sizeOf(pagesOf(uncapped)) / 3));
  const at = (file) => JSON.stringify(new URL(`../build/${file}`, import.meta.url).href);
  const script = `
    const { servePage, tablePageRef } = await import(${at("knowledge/pages/cache.js")});
    const { loadKnowledge } = await import(${at("knowledge/view.js")});
    const source = ${JSON.stringify(source)};
    const names = [...loadKnowledge(source.instance, source.home, source.build).tables.keys()];
    if (process.argv[1] === "1") names.reverse();
    for (let round = 0; round < 5; round++)
      for (const name of names) if (!servePage(source, tablePageRef(name)).found) throw new Error("not served: " + name);
  `;
  const run = (n) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", script, String(n)], { stdio: ["ignore", "ignore", "pipe"] });
      let stderr = "";
      child.stderr.on("data", (chunk) => (stderr += chunk));
      child.on("close", (code) => resolve([code, stderr]));
    });
  for (const [code, stderr] of await Promise.all([0, 1, 2].map(run))) assert.equal(code, 0, stderr);
  // The last write of either process may race the other's cap; the next one settles it.
  servePage(source, tablePageRef("task"));
  capPages(pagesOf(source), source.context.buildId, source.cacheMax);
  assert.ok(sizeOf(pagesOf(source)) <= source.cacheMax);
  assert.deepEqual(
    Object.keys(filesOf(pagesOf(source))).filter((name) => name.includes(".tmp-")),
    [],
  );
});
