// Wall-clock budgets in tests (B-102). `npm run check` runs the suite under V8 coverage, which
// slows CPU-bound code about two-fold (more on a busy CI runner); under coverage a budget is
// multiplied by COVERAGE_SLOWDOWN so that it still catches a regression, not the instrumentation.
// `npm test` (no coverage) keeps the exact budgets.
export const UNDER_COVERAGE = process.env.NODE_V8_COVERAGE !== undefined;
export const COVERAGE_SLOWDOWN = 3;

export function budgetMs(ms) {
  return UNDER_COVERAGE ? ms * COVERAGE_SLOWDOWN : ms;
}

/** The environment for a child process whose timing is measured: never instrumented. */
export function uninstrumentedEnv(env = process.env) {
  const { NODE_V8_COVERAGE: _coverage, ...rest } = env;
  return rest;
}
