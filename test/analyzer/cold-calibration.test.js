// The cold-start test's calibration without its timing (OD-75, E15-Q5; FIX-138), so that every branch
// gate runs it: the workload is the parser and the script its reference was measured with, and the
// factor and the Windows floor are as decided. The timed budgets are test/analyzer/cold-start.perf.js's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertSameWorkload } from "../support/cold-workload.mjs";
import { COLD_REFERENCE, calibrationFactor, coldBudgetMs } from "../support/timing.mjs";

test("the calibration's workload is the parser and script its reference was measured with", () => {
  assertSameWorkload();
});

test("the calibration keeps the budgets on a runner as fast as the reference, at most doubles them, and doubles them on Windows CI", () => {
  assert.equal(calibrationFactor(COLD_REFERENCE.workloadBestMs), 1);
  assert.equal(calibrationFactor(10, 20), 1);
  assert.equal(calibrationFactor(30, 20), 1.5);
  assert.equal(calibrationFactor(100, 20), 2);
  assert.equal(coldBudgetMs(250, 1, false), 250);
  assert.equal(coldBudgetMs(250, 1.5, false), 375);
  assert.equal(coldBudgetMs(250, 1, true), 500);
  assert.equal(coldBudgetMs(1_000, 2, true), 2_000);
});
