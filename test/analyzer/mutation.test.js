// The mutation recall gate (reviews/07 §10.5; QA-22): every block rule keeps ≥ 98 % recall
// on the mutants of scripts/analyzer-mutate.mjs. `npm run analyzer:mutate` prints the table.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BLOCK_RULES, INJECTIONS, RECALL_TARGET, TRANSFORMS, belowTarget, mutationRecall } from "../../scripts/analyzer-mutate.mjs";

test(`every block rule keeps ≥ ${RECALL_TARGET * 100} % recall under mutation`, (t) => {
  const report = mutationRecall();
  for (const r of report.operators) assert.ok(r.expected > 0, `operator ${r.key} produced no mutant`);
  assert.deepEqual(report.operators.map((r) => r.key).sort(), [...Object.keys(TRANSFORMS), ...Object.keys(INJECTIONS).map((k) => `inject:${k}`)].sort());
  assert.deepEqual(
    [...BLOCK_RULES].filter((rule) => !report.rules.some((r) => r.key === rule)),
    [],
    "block rules without a mutant",
  );
  t.diagnostic(`${report.rules.length} block rules, ${report.misses.length} missed finding(s)`);
  assert.deepEqual(
    belowTarget(report).map((r) => `${r.key} ${(r.recall * 100).toFixed(1)} %`),
    [],
    JSON.stringify(report.misses, null, 2),
  );
});
