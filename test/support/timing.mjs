// Wall-clock budgets in tests (B-102). `npm run check` runs the suite under V8 coverage, which
// slows CPU-bound code about two-fold (more on a busy CI runner); under coverage a budget is
// multiplied by COVERAGE_SLOWDOWN so that it still catches a regression, not the instrumentation.
// `npm test` (no coverage) keeps the exact budgets.
export const UNDER_COVERAGE = process.env.NODE_V8_COVERAGE !== undefined;
export const COVERAGE_SLOWDOWN = 3;

export function budgetMs(ms) {
  return UNDER_COVERAGE ? ms * COVERAGE_SLOWDOWN : ms;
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
