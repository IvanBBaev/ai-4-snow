// One benchmark operation in a fresh process, so its peak RSS is its own. Prints one JSON line.
//   node test/bench/op.mjs <home> <instance> <runs> write <seed> <scale>
//   node test/bench/op.mjs <home> <instance> <runs> load
//   node test/bench/op.mjs <home> <instance> <runs> table <name>
//   node test/bench/op.mjs <home> <instance> <runs> find <words>
//   node test/bench/op.mjs <home> <instance> <runs> search <term>
//   node test/bench/op.mjs <home> <instance> <runs> schema <table,table,…>
//   node test/bench/op.mjs <home> <instance> <runs> page <table>
//   node test/bench/op.mjs <home> <instance> <runs> pages <core|all>
// table, find, schema, page and pages read index.db when the build has it (B-602); load and search read the TSV files.
import { DISCOVERED_AT, HOST, generateExtracted } from "../../scripts/gen-snapshot.mjs";
import { rmSync } from "node:fs";
import { currentBuild, readIdentity, readMeta, writeKnowledge } from "../../build/knowledge/store.js";
import { loadKnowledge, search } from "../../build/knowledge/view.js";
import { closeKnowledge, openKnowledge, writeIndexDb } from "../../build/knowledge/index-db.js";
import { find } from "../../build/knowledge/find.js";
import { openSchema } from "../../build/knowledge/schema.js";
import { writeRowIndex } from "../../build/knowledge/row-index.js";
import { tableCard } from "../../build/knowledge/pages/table.js";
import { pageContext, pagesDir } from "../../build/knowledge/pages/core.js";
import { servePage, tablePageRef } from "../../build/knowledge/pages/cache.js";
import { buildCoreSet } from "../../build/knowledge/pages/entry.js";

const [home, instance, runsArg, op, arg, scale] = process.argv.slice(2);
const runs = Number(runsArg);

const timed = (fn) => {
  const started = performance.now();
  const value = fn();
  return { ms: performance.now() - started, value };
};

const result = {};
if (op === "write") {
  const generated = timed(() => generateExtracted({ seed: Number(arg), scale: Number(scale) }));
  const written = timed(() => writeKnowledge(instance, HOST, generated.value, 0, home, { now: () => new Date(DISCOVERED_AT) }));
  Object.assign(result, { generateMs: [generated.ms], writeMs: [written.ms], counts: written.value.counts });
  // The index.db part of the write, rebuilt alone (the same file again).
  const indexed = timed(() => writeIndexDb(currentBuild(instance, home).dir));
  if (indexed.value.ok) result.indexMs = [indexed.ms];
} else if (op === "load") {
  result.loadMs = Array.from({ length: runs }, () => timed(() => loadKnowledge(instance, home)).ms);
} else if (op === "table" || op === "find" || op === "search") {
  const view = { table: (kb) => tableCard(kb, arg)?.body, find: (kb) => find(kb, arg, {}, instance), search: (kb) => search(kb, arg) }[op];
  result.totalMs = [];
  result.viewMs = [];
  for (let i = 0; i < runs; i++) {
    const loaded = timed(() => (op === "search" ? loadKnowledge(instance, home) : openKnowledge(instance, home)));
    const shown = timed(() => view(loaded.value));
    closeKnowledge(loaded.value);
    if (shown.value === undefined) throw new Error(`${op} ${arg}: not found`);
    result.totalMs.push(loaded.ms + shown.ms);
    result.viewMs.push(shown.ms);
    result.chars = shown.value.length;
    result.backend = loaded.value.index ? "sqlite" : "tsv";
  }
} else if (op === "schema") {
  // The access layer (B-313): open (tables.tsv), the first lookup (loads fields.idx.json), then one table's fields each.
  const tables = arg.split(",");
  Object.assign(result, { openMs: [], firstLookupMs: [], lookupMs: [], indexBuildMs: [] });
  for (let i = 0; i < runs; i++) {
    const opened = timed(() => openSchema(instance, home));
    const schema = opened.value;
    result.openMs.push(opened.ms);
    result.firstLookupMs.push(timed(() => schema.ownFields(tables[0])).ms);
    for (const table of tables.slice(1)) result.lookupMs.push(timed(() => schema.ownFields(table)).ms);
    result.indexBuildMs.push(timed(() => writeRowIndex(schema.build.dir, "fields")).ms);
    result.backend = schema.backend;
    schema.close();
  }
} else if (op === "page" || op === "pages") {
  // The page cache (B-604): a lazy render into an empty cache, then the same page from the cache.
  const build = currentBuild(instance, home);
  const meta = readMeta(instance, home, build);
  const source = { instance, home, build, context: pageContext(meta, readIdentity(instance, home, build)) };
  const empty = () => rmSync(pagesDir(build.dir), { recursive: true, force: true });
  Object.assign(result, op === "page" ? { lazyMs: [], cachedMs: [] } : { buildMs: [] });
  for (let i = 0; i < runs; i++) {
    empty();
    if (op === "pages") {
      const built = timed(() => buildCoreSet(source, meta, arg));
      result.buildMs.push(built.ms);
      Object.assign(result, built.value);
      continue;
    }
    const lazy = timed(() => servePage(source, tablePageRef(arg)));
    const cached = timed(() => servePage(source, tablePageRef(arg)));
    if (!lazy.value.found || lazy.value.cached || !cached.value.cached) throw new Error(`page ${arg}: not rendered, then cached`);
    result.lazyMs.push(lazy.ms);
    result.cachedMs.push(cached.ms);
  }
  empty();
} else {
  throw new Error(`unknown op ${op}`);
}
// maxRSS is in kilobytes.
result.maxRssMb = Math.round(process.resourceUsage().maxRSS / 1024);
console.log(JSON.stringify(result));
