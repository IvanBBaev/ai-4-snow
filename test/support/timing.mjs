// Wall-clock budgets in tests (B-102). `npm run check` runs the suite under V8 coverage, which
// slows CPU-bound code about two-fold (more on a busy CI runner); under coverage a budget is
// multiplied by COVERAGE_SLOWDOWN so that it still catches a regression, not the instrumentation.
// `npm test` (no coverage) keeps the exact budgets.
//
// FIX-151: the coverage legs measure coverage, the test legs measure time. Under coverage `assertLinear` and
// `assertCostRatio` run each size once and check what the run returns, but assert no ratio, and `withinMs`
// asserts no ceiling: instrumented, a ratio of 1.8 against 1.8 or a ceiling on a busy runner is noise, and the
// exact bounds are held on the test legs. A test file must also stay under the 180 s it may take there.
import assert from "node:assert/strict";

export const UNDER_COVERAGE = process.env.NODE_V8_COVERAGE !== undefined;
export const COVERAGE_SLOWDOWN = 3;

export function budgetMs(ms) {
  return UNDER_COVERAGE ? ms * COVERAGE_SLOWDOWN : ms;
}

/** Asserts that `ms` is under `limit`; under coverage nothing is asserted (FIX-151), the test legs hold the limit. */
export function withinMs(ms, limit, what) {
  if (!UNDER_COVERAGE) assert.ok(ms < limit, `${what}: ${Math.round(ms)} ms, over ${limit} ms`);
}

/**
 * Shared Windows CI runners (Defender scanning, slow file I/O, every test file running in
 * parallel) run cold module loads about twice as slow as a developer machine: there a cold-start
 * budget doubles so that it catches a regression, not the runner. Everywhere else it is exact.
 */
export const SLOW_RUNNER = process.platform === "win32" && Boolean(process.env.CI);

export function coldBudgetMs(ms) {
  return SLOW_RUNNER ? ms * 2 : ms;
}

/** The environment for a child process whose timing is measured: never instrumented. */
export function uninstrumentedEnv(env = process.env) {
  const { NODE_V8_COVERAGE: _coverage, ...rest } = env;
  return rest;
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
  // Under coverage the sizes are the small one and twice it: the results are checked, no ratio is (FIX-151).
  if (UNDER_COVERAGE) large = small * 2;
  const [few, many] = [input(small), input(large)];
  return assertCostRatio(
    () => run(few),
    () => run(many),
    (most * large) / small,
    `${what}, ${large} against ${small}`,
  );
}
