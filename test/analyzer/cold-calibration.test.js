// The cold-start test's calibration without its timing (OD-75, E15-Q5; FIX-138), so that every branch
// gate runs it: the workload is the parser and the script its reference was measured with, and the
// factor, its clamp (OD-80, E20-Q3; CHORE-017) and the Windows floor are as decided. The timed budgets are test/analyzer/cold-start.perf.js's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertSameWorkload } from "../support/cold-workload.mjs";
import { COLD_REFERENCE, calibrationFactor, coldBudgetMs } from "../support/timing.mjs";

test("the calibration's workload is the parser and script its reference was measured with", () => {
  assertSameWorkload();
});

test("the calibration keeps the budgets on a runner as fast as the reference, at most triples them, and at least doubles them on Windows CI", () => {
  assert.equal(calibrationFactor(COLD_REFERENCE.workloadBestMs), 1);
  assert.equal(calibrationFactor(10, 20), 1);
  assert.equal(calibrationFactor(30, 20), 1.5);
  assert.equal(calibrationFactor(59, 20), 2.95);
  assert.equal(calibrationFactor(60, 20), 3);
  assert.equal(calibrationFactor(100, 20), 3);
  assert.equal(coldBudgetMs(250, 1, false), 250);
  assert.equal(coldBudgetMs(250, 1.5, false), 375);
  assert.equal(coldBudgetMs(250, 1, true), 500);
  assert.equal(coldBudgetMs(1_000, 2, true), 2_000);
  assert.equal(coldBudgetMs(1_000, 3, true), 3_000);
});

test("CHORE-017: a runner 2.96 times slower than the reference gets budgets 2.96 times as long", () => {
  // The workload's best on the CI leg that failed under the clamp of 2, with the reference of that day.
  const factor = calibrationFactor(39.4, 13.3);
  assert.equal(factor.toFixed(2), "2.96");
  assert.equal(Math.round(coldBudgetMs(250, factor, false)), 741);
  assert.equal(Math.round(coldBudgetMs(1_000, factor, false)), 2_962);
});
