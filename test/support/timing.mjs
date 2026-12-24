// Wall-clock budgets in tests (B-102). `npm run check` runs the suite under V8 coverage, which
// slows CPU-bound code about two-fold (more on a busy CI runner); under coverage a budget is
// multiplied by COVERAGE_SLOWDOWN so that it still catches a regression, not the instrumentation.
// `npm test` (no coverage) keeps the exact budgets.
//
// FIX-151: the coverage legs measure coverage, the test legs measure time. Under coverage `assertLinear` and
// `assertCostRatio` run each size once and check what the run returns, but assert no ratio: instrumented,
// a ratio of 1.8 against 1.8 is noise, and the exact bounds are held on the test legs. A test file must also stay under the 180 s it may take there.
import assert from "node:assert/strict";

export const UNDER_COVERAGE = process.env.NODE_V8_COVERAGE !== undefined;
export const COVERAGE_SLOWDOWN = 3;

export function budgetMs(ms) {
  return UNDER_COVERAGE ? ms * COVERAGE_SLOWDOWN : ms;
}

/**
 * Shared Windows CI runners (Defender scanning, slow file I/O, every test file running in
 * parallel) run cold module loads about twice as slow as a developer machine: there a cold-start
 * budget at least doubles so that it catches a regression, not the runner; the calibration below
 * scales it elsewhere.
 */
export const SLOW_RUNNER = process.platform === "win32" && Boolean(process.env.CI);

/**
 * The cold-start budgets scale by the runner's speed (OD-75, E15-Q5). The workload is fixed: a fresh
 * child process loads the vendored parser and parses the cold-start test's 1,000-line script with the
 * analyzer's options. Its best run on the reference machine, the owner's at a low load (FIX-138's
 * Outcome), is recorded here with that machine: the highest of its best runs on the four Node versions
 * CI tests, so that the budgets hold unscaled there on each. The factor is the workload's best on the
 * runner divided by it, clamped to [1, 3], so a runner faster than the reference keeps the budgets and
 * one slower gets at most three times them (OD-80, E20-Q3: a CI runner measured 2.96). A factor that
 * reaches 3, or a leg over its budget below it, goes back to a decision. The workload it was measured with is recorded too, acorn's
 * version and the 1,000-line script's SHA-256: the test checks both before it calibrates, so that a
 * changed parser or script asks for a new measurement instead of moving every runner's budgets.
 */
export const COLD_REFERENCE = Object.freeze({
  workloadBestMs: 13.3,
  machine: "Apple M5, 10 cores, 32 GB, macOS 27.2.1",
  date: "2026-12-16",
  acorn: "8.19.2",
  scriptSha256: "e107e98649d9643f6b6c6765be79303aa748b292e3f85a382a52b8074551e3d5",
});

export function calibrationFactor(workloadBestMs, referenceMs = COLD_REFERENCE.workloadBestMs) {
  return Math.min(3, Math.max(1, workloadBestMs / referenceMs));
}

/** A cold-start budget on this runner: scaled by the calibration factor; on a shared Windows CI runner at least doubled. */
export function coldBudgetMs(ms, factor = 1, slowRunner = SLOW_RUNNER) {
  return ms * (slowRunner ? Math.max(2, factor) : factor);
}

/**
 * The environment for a child process that never writes a coverage file: one whose timing is measured, and one that
 * anything may stop (CHORE-015, stopped-children.mjs). The variable is given as `undefined`, not left out: Node copies its
 * own into an environment that lacks the name. What the child starts inherits that.
 */
export function uninstrumentedEnv(env = process.env) {
  return { ...env, NODE_V8_COVERAGE: undefined };
}

/**
 * Runs `run` and gives its result and what it cost, in ms: the process's CPU time where that is
 * less than the wall clock, which also counts the wait for a busy processor. Windows counts CPU
 * time in steps of 16 ms, too coarse here, so there it is the wall clock.
 */
export function costOf(run) {
  const cpu = process.cpuUsage();
  const started = performance.now();
  const result = run();
  const wall = performance.now() - started;
  const { user, system } = process.cpuUsage(cpu);
  return { ms: process.platform === "win32" ? wall : Math.min(wall, (user + system) / 1000), result };
}

/**
 * Asserts that `large` costs at most `most` times as much as `small`: work on one runner, not
 * milliseconds (FIX-135). `small` is the fastest of eight runs, so that a slow one does not hide
 * a regression. A busy runner only adds time, so a ratio over the bound is measured again, five
 * times in all: quadratic work is over it each time. One over twice the bound is no noise by the
 * second time, so a slow regression fails before the time a test file may take is up. Returns the
 * last result of `large`.
 */
export function assertCostRatio(small, large, most, what) {
  if (UNDER_COVERAGE) {
    small();
    return large();
  }
  let [base, cost] = [Infinity, Infinity];
  for (let tries = 0; tries < 5; tries++) {
    for (let i = 0; i < 8; i++) base = Math.min(base, costOf(small).ms);
    const { ms, result } = costOf(large);
    cost = Math.min(cost, ms);
    if (cost <= most * base) return result;
    if (tries > 0 && cost > 2 * most * base) break;
  }
  assert.fail(`${what}: ${cost.toFixed(1)} ms against ${base.toFixed(1)} ms, ${(cost / base).toFixed(1)} times as much, over ${most.toFixed(1)}`);
}

/**
 * Asserts that `run` is linear in the size of its input: a unit of `input(large)` costs at most
 * `most` times as much as one of `input(small)`. Quadratic work costs up to `large / small` times
 * as much, so the sizes lie far apart, and every factor of the guarded cost must grow with the size.
 */
export function assertLinear(run, input, [small, large], most, what) {
  const [few, many] = [input(small), input(large)];
  return assertCostRatio(
    () => run(few),
    () => run(many),
    (most * large) / small,
    `${what}, ${large} against ${small}`,
  );
}
