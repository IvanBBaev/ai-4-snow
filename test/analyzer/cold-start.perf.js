// Analyzer performance (reviews/07 §9, §10.8; SAN-25): a synthetic 1 000-line script is
// judged in < 250 ms and a 10 000-line one in < 1 s, cold: each run is a fresh child process
// that loads the analyzer as the CLI does, in its bundle (FIX-160; acorn included), and judges
// the script once. The time excludes
// Node's own start-up. A busy machine (other test files run in parallel) only slows some
// runs, so the best run is compared: at least MIN_RUNS, and more, up to MAX_RUNS, until one
// is within the budget. Every timing is printed in the test output, and the best and median of
// judging and of loading on a line each (FIX-317): the budget holds their sum, so a growth of one shows there first.
// The budgets scale by the runner's speed (OD-75, E15-Q5): a fixed workload, a fresh child that
// loads the vendored parser and parses the same 1 000-line script, runs before each of the
// analyzer's runs, and each keeps its best. The factor is the workload's best over its best on the
// reference machine (test/support/timing.mjs), clamped to [1, 3] (OD-80, E20-Q3), and is printed with the timings.
// At least MIN_RUNS of each run, as a best of three runs of the short workload can be a quarter over
// its best of eighty on the reference machine. The workload's tie to the reference and the factor's
// arithmetic are tested on every gate (cold-calibration.test.js); each budget test checks the tie first.
// It runs alone, one file at a time, after the main suite (`npm run test:perf`), so other test
// files do not compete for the machine while it is timed. On a shared Windows CI
// runner the budgets at least double (test/support/timing.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { syntheticScript } from "../support/analyzer-synthetic.mjs";
import { WORKLOAD_SCRIPT, assertSameWorkload } from "../support/cold-workload.mjs";
import { COLD_REFERENCE, calibrationFactor, coldBudgetMs, uninstrumentedEnv } from "../support/timing.mjs";
import { tempDir } from "../support/tmp.mjs";

const ANALYZER = new URL("../../build/analyzer.js", import.meta.url).href;
const ACORN = new URL("../../vendor/acorn/acorn.mjs", import.meta.url).href;
const MIN_RUNS = 10;
const MAX_RUNS = 20;

const CHILD = `
import { readFileSync } from "node:fs";
const script = readFileSync(process.argv[1], "utf8");
const t0 = performance.now();
const { judgeScript } = await import(${JSON.stringify(ANALYZER)});
const t1 = performance.now();
const verdict = judgeScript(script, { flags: { write: false, allow: [], force: false, allowProtected: false }, context: { protected: false } });
const t2 = performance.now();
process.stdout.write(JSON.stringify({ load: t1 - t0, judge: t2 - t1, total: t2 - t0, decision: verdict.decision }));
`;

// The calibration's workload: the vendored parser, loaded cold, parses the 1 000-line script with
// the analyzer's options (src/analyzer/parse.ts).
const WORKLOAD = `
import { readFileSync } from "node:fs";
const script = readFileSync(process.argv[1], "utf8");
const t0 = performance.now();
const { parse } = await import(${JSON.stringify(ACORN)});
parse(script, { ecmaVersion: 2022, sourceType: "script", locations: true, allowReturnOutsideFunction: true });
process.stdout.write(JSON.stringify({ total: performance.now() - t0 }));
`;

function childRun(program, file) {
  return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", program, file], { encoding: "utf8", env: uninstrumentedEnv() }));
}

const dir = tempDir("ai4snow-perf-");
const workloadFile = path.join(dir, "workload-1000.js");
writeFileSync(workloadFile, WORKLOAD_SCRIPT);

for (const [lines, baseMs] of [
  [1_000, 250],
  [10_000, 1_000],
]) {
  test(`a ${lines}-line script is judged cold within ${baseMs} ms, scaled by the runner's calibration`, (t) => {
    assertSameWorkload();
    const script = syntheticScript(lines);
    assert.equal(script.split("\n").length, lines);
    const file = path.join(dir, `synthetic-${lines}.js`);
    writeFileSync(file, script);
    const runs = [];
    const workloads = [];
    const best = (list) => Math.min(...list.map((r) => r.total));
    const budget = () => coldBudgetMs(baseMs, calibrationFactor(best(workloads)));
    while (runs.length < MIN_RUNS || (runs.length < MAX_RUNS && !(best(runs) < budget()))) {
      workloads.push(childRun(WORKLOAD, workloadFile));
      runs.push(childRun(CHILD, file));
    }
    for (const run of runs) assert.equal(run.decision, "block", "the synthetic script's writes must reach the policy");
    const fmt = (ms) => ms.toFixed(1);
    const factor = calibrationFactor(best(workloads));
    t.diagnostic(
      `calibration: workload best ${fmt(best(workloads))} ms of ${workloads.map((r) => fmt(r.total)).join(", ")}; ` +
        `reference ${fmt(COLD_REFERENCE.workloadBestMs)} ms (${COLD_REFERENCE.machine}, ${COLD_REFERENCE.date}); ` +
        `factor ${factor.toFixed(2)}; budget ${fmt(budget())} ms`,
    );
    // Judging apart from loading (FIX-317), in ms and in the workload's best, so that runs on two machines compare.
    const split = (part) => {
      const times = runs.map((r) => r[part]).sort((a, b) => a - b);
      return `best ${fmt(times[0])} ms, median ${fmt(times[times.length >> 1])} ms, ${(times[0] / best(workloads)).toFixed(1)} times the workload`;
    };
    t.diagnostic(`${lines} lines, judging: ${split("judge")}`);
    t.diagnostic(`${lines} lines, loading: ${split("load")}`);
    t.diagnostic(`${lines} lines, ${script.length} bytes: ${runs.map((r) => `${fmt(r.total)} ms (load ${fmt(r.load)}, judge ${fmt(r.judge)})`).join("; ")}`);
    assert.ok(best(runs) < budget(), `best of ${runs.length}: ${fmt(best(runs))} ms, budget ${fmt(budget())} ms (factor ${factor.toFixed(2)})`);
  });
}
