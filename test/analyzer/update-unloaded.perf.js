// The cost of reading a flag set in many places (FIX-151): it is about n²/2 steps, bounded by MAX_GUARD_WORK, so a
// ratio does not hold it and update-unloaded.test.js holds the results. The ceilings are those the gate held before,
// measured in the perf run where no other test takes the processor.
import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeScript } from "../../build/analyzer/index.js";
import { MAX_GUARD_WORK } from "../../build/analyzer/rules/correctness.js";

const setAt = (n, writes = 1) => {
  const lines = ["var kgfixRecord = new GlideRecord('x_kg_item');", "if (kgfixRecord.get('x_kg_a')) {", "  var kgfixOk = false;"];
  for (let i = 0; i < n; i++) lines.push(`  if (A4S.params.kgfixC${i}) kgfixOk = true;`);
  lines.push("}");
  for (let i = 0; i < writes; i++) lines.push("if (kgfixOk) kgfixRecord.update();");
  return lines.join("\n");
};

function best(script) {
  let least = Infinity;
  for (let i = 0; i < 3; i++) {
    const started = performance.now();
    analyzeScript(script);
    least = Math.min(least, performance.now() - started);
  }
  return least;
}

test("a flag set in many places, read once for a thousand writes, takes under 2 s", () => {
  const ms = best(setAt(Math.floor(Math.sqrt(MAX_GUARD_WORK)), 1000));
  assert.ok(ms < 2000, `${Math.round(ms)} ms, over 2000 ms`);
});

test("a flag set in more places than the budget takes under 1 s", () => {
  const ms = best(setAt(Math.ceil(Math.sqrt(4 * MAX_GUARD_WORK))));
  assert.ok(ms < 1000, `${Math.round(ms)} ms, over 1000 ms`);
});
