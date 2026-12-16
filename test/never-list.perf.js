// The cost of two shapes of the never rule that are not linear yet (FIX-151): a ratio over 8 times the size
// is about 48, so test/never-list.test.js holds their results and this file holds their absolute cost, in the
// perf run where no other test takes the processor. The ceilings are those the gate held before.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSource, parseSource } from "../build/analyzer/index.js";
import { judgeScript } from "../build/analyzer/verdict.js";
import { neverRule } from "../build/analyzer/rules/never.js";
import { walk } from "../build/analyzer/walk.js";

const RUNS = 3;

function best(run) {
  let least = Infinity;
  for (let i = 0; i < RUNS; i++) {
    const started = performance.now();
    run();
    least = Math.min(least, performance.now() - started);
  }
  return least;
}

test("2,000 joined terms are judged in under a second", () => {
  const chain = (c, count) => Array.from({ length: count }, (_, i) => (c === 1 && i === 500 ? "'glide.rollback.' + 'x'" : `'p${c}_${i}'`));
  const script = `var s0 = ${chain(0, 1000).join(" + ")};\nvar s1 = ${chain(1, 999).join(" + ")};\nvar p = new GlideRecord('sys_properties');\np.name = s0 + s1;\np.insert();`;
  const flags = { write: true, allow: [], reason: "approved", force: false, allowProtected: false };
  const ms = best(() => judgeScript(script, { flags, context: { protected: false } }));
  assert.ok(ms < 1000, `2,000 joined terms: ${Math.round(ms)} ms, over 1000 ms`);
});

test("one name with thousands of functions, called thousands of times, is read in under 1.5 s", () => {
  const lines = (count, line) => Array.from({ length: count }, (_, i) => line(i)).join("\n");
  const script = `var f;\nvar v = kgfixUser();\n${lines(3000, () => "f = function (x) {\n  return x;\n};\nv = f(v);")}\nv[kgfixM](kgfixN, '1');`;
  const source = createSource(script);
  const parsed = parseSource(source, { es: "es2021" });
  assert.ok(parsed.ok);
  const ms = best(() => walk(parsed.program, [neverRule()], { source }));
  assert.ok(ms < 1500, `${Math.round(ms)} ms, over 1500 ms`);
});
