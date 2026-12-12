// One benchmark operation in a fresh process, so its peak RSS is its own. Prints one JSON line.
//   node test/bench/op.mjs <home> <instance> <runs> write <seed> <scale>
//   node test/bench/op.mjs <home> <instance> <runs> load
//   node test/bench/op.mjs <home> <instance> <runs> table <name>
//   node test/bench/op.mjs <home> <instance> <runs> search <term>
import { DISCOVERED_AT, HOST, generateExtracted } from "../../scripts/gen-snapshot.mjs";
import { writeKnowledge } from "../../build/knowledge/store.js";
import { loadKnowledge, search, tableView } from "../../build/knowledge/view.js";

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
  const view = op === "table" ? (kb) => tableView(kb, arg) : (kb) => search(kb, arg);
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
} else {
  throw new Error(`unknown op ${op}`);
}
// maxRSS is in kilobytes.
result.maxRssMb = Math.round(process.resourceUsage().maxRSS / 1024);
console.log(JSON.stringify(result));
