// One benchmark operation in a fresh process, so its peak RSS is its own. Prints one JSON line.
//   node test/bench/op.mjs <home> <instance> <runs> write <seed> <scale>
//   node test/bench/op.mjs <home> <instance> <runs> load
//   node test/bench/op.mjs <home> <instance> <runs> table <name>
//   node test/bench/op.mjs <home> <instance> <runs> search <term>
//   node test/bench/op.mjs <home> <instance> <runs> schema <table,table,…>
import { DISCOVERED_AT, HOST, generateExtracted } from "../../scripts/gen-snapshot.mjs";
import { writeKnowledge } from "../../build/knowledge/store.js";
import { loadKnowledge, search } from "../../build/knowledge/view.js";
import { openSchema } from "../../build/knowledge/schema.js";
import { writeRowIndex } from "../../build/knowledge/row-index.js";
import { tableCard } from "../../build/knowledge/pages/table.js";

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
} else if (op === "load") {
  result.loadMs = Array.from({ length: runs }, () => timed(() => loadKnowledge(instance, home)).ms);
} else if (op === "table" || op === "search") {
  const view = op === "table" ? (kb) => tableCard(kb, arg)?.body : (kb) => search(kb, arg);
  result.totalMs = [];
  result.viewMs = [];
  for (let i = 0; i < runs; i++) {
    const loaded = timed(() => loadKnowledge(instance, home));
    const shown = timed(() => view(loaded.value));
    if (shown.value === undefined) throw new Error(`${op} ${arg}: not found`);
    result.totalMs.push(loaded.ms + shown.ms);
    result.viewMs.push(shown.ms);
    result.chars = shown.value.length;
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
  }
} else {
  throw new Error(`unknown op ${op}`);
}
// maxRSS is in kilobytes.
result.maxRssMb = Math.round(process.resourceUsage().maxRSS / 1024);
console.log(JSON.stringify(result));
