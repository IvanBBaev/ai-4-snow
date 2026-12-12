// Analyzer performance (reviews/07 §9, §10.8; SAN-25): a synthetic 1 000-line script is
// judged in < 250 ms and a 10 000-line one in < 1 s, cold: each run is a fresh child process
// that loads the analyzer (acorn included) and judges the script once. The time excludes
// Node's own start-up. A busy machine (other test files run in parallel) only slows some
// runs, so the best run is compared: at least MIN_RUNS, and more, up to MAX_RUNS, until one
// is within the budget. Every timing is printed in the test output.
// It runs alone, one file at a time, after the main suite (`npm run test:perf`), so other test
// files do not compete for the machine while it is timed. On a shared Windows CI
// runner the budgets double (test/support/timing.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { syntheticScript } from "../support/analyzer-synthetic.mjs";
import { coldBudgetMs, uninstrumentedEnv } from "../support/timing.mjs";
import { tempDir } from "../support/tmp.mjs";

const VERDICT = new URL("../../build/analyzer/verdict.js", import.meta.url).href;
const MIN_RUNS = 3;
const MAX_RUNS = 20;

const CHILD = `
import { readFileSync } from "node:fs";
const script = readFileSync(process.argv[1], "utf8");
const t0 = performance.now();
const { judgeScript } = await import(${JSON.stringify(VERDICT)});
const t1 = performance.now();
const verdict = judgeScript(script, { flags: { write: false, allow: [], force: false, allowProtected: false }, context: { protected: false } });
const t2 = performance.now();
process.stdout.write(JSON.stringify({ load: t1 - t0, judge: t2 - t1, total: t2 - t0, decision: verdict.decision }));
`;

function coldRun(file) {
  return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", CHILD, file], { encoding: "utf8", env: uninstrumentedEnv() }));
}

const dir = tempDir("ai4snow-perf-");

for (const [lines, budgetMs] of [
  [1_000, coldBudgetMs(250)],
  [10_000, coldBudgetMs(1_000)],
]) {
  test(`a ${lines}-line script is judged cold in < ${budgetMs} ms`, (t) => {
    const script = syntheticScript(lines);
    assert.equal(script.split("\n").length, lines);
    const file = path.join(dir, `synthetic-${lines}.js`);
    writeFileSync(file, script);
    const runs = [];
    while (runs.length < MIN_RUNS || (runs.length < MAX_RUNS && !runs.some((r) => r.total < budgetMs))) runs.push(coldRun(file));
    for (const run of runs) assert.equal(run.decision, "block", "the synthetic script's writes must reach the policy");
    const fmt = (ms) => ms.toFixed(1);
    t.diagnostic(`${lines} lines, ${script.length} bytes: ${runs.map((r) => `${fmt(r.total)} ms (load ${fmt(r.load)}, judge ${fmt(r.judge)})`).join("; ")}`);
    const best = Math.min(...runs.map((r) => r.total));
    assert.ok(best < budgetMs, `best of ${runs.length}: ${fmt(best)} ms, budget ${budgetMs} ms`);
  });
}
