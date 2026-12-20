// Keep the typo index scaling checks in a separate test process (CHORE-013).
import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeScript } from "../../build/analyzer/index.js";
import { TYPO_UNREAD, typoIndex } from "../../build/analyzer/rules/correctness.js";
import { assertLinear } from "../support/timing.mjs";

const LINEAR = 3;

test("every loop of the did-you-mean counts or takes constant time: letter-case variants of one name, and names whose keys crowd a range of the index's slots, are judged in linear time (FIX-308)", () => {
  // n names that spell one word from a lower-case letter, and n of its capitalised spellings read: each
  // reads as a class named like a variable (FIX-007), from two counts per spelling (review round 1).
  const word = "kgfixcasevariantword";
  const variant = (first, k) => first + [...word.slice(1)].map((c, i) => ((k >> i) & 1 ? c.toUpperCase() : c)).join("");
  const twins = (n) =>
    [...Array.from({ length: n }, (_, k) => `var ${variant("k", k)} = ${k};`), ...Array.from({ length: n }, (_, k) => `gs.info(${variant("K", k)});`)].join(
      "\n",
    );
  const read = assertLinear(analyzeScript, twins, [1_000, 16_000], LINEAR, "letter-case variants of one name");
  assert.deepEqual(
    read.findings.filter((f) => f.rule === "CORR-UNDEFINED-VAR"),
    [],
  );
  const twinIndex = typoIndex(Array.from({ length: 16_000 }, (_, k) => ({ kind: "var", name: variant("k", k) })));
  for (let k = 0; k < 16_000; k++) assert.equal(twinIndex.closest(variant("K", k), true), undefined);
  assert.equal(twinIndex.spent(), 3 * 16_000);
  // n names whose keys of the whole name fall into the first 1/256 of a deletion index's slots, whatever
  // its size, and 64 names read that build it: each key goes at the head of its slot's chain.
  const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const step = (hash, c) => (Math.imul(hash, 0x01000193) + c.charCodeAt(0)) | 0;
  const crowding = (n) => {
    const names = [];
    const kgfix = [..."kgfix"].reduce(step, 0);
    for (const a of alphabet) {
      const ha = step(kgfix, a);
      for (const b of alphabet) {
        const hb = step(ha, b);
        for (const c of alphabet) {
          const hc = step(hb, c);
          for (const d of alphabet) {
            if (Math.imul(step(hc, d), 0x9e3779b1) >>> 24 === 0) names.push(`kgfix${a}${b}${c}${d}`);
            if (names.length === n) return names;
          }
        }
      }
    }
    return names;
  };
  const crowd = (n) =>
    [...crowding(n).map((name, i) => `var ${name} = ${i};`), ...Array.from({ length: 64 }, (_, i) => `gs.info(kgfixQ${String(i).padStart(3, "0")});`)].join(
      "\n",
    );
  const crowded = assertLinear(analyzeScript, crowd, [1_000, 16_000], LINEAR, "names whose keys crowd a range of slots");
  assert.equal(crowded.findings.filter((f) => f.rule === "CORR-UNDEFINED-VAR").length, 64);
  const steps = (n) => {
    const index = typoIndex(crowding(n).map((name) => ({ kind: "var", name })));
    for (let i = 0; i < 64; i++) assert.notEqual(index.closest(`kgfixQ${String(i).padStart(3, "0")}`, false), TYPO_UNREAD);
    assert.deepEqual(index.indexed(), [9]);
    return index.spent();
  };
  assert.ok(steps(16_000) <= 16 * 1.25 * steps(1_000), `${steps(16_000)} against ${steps(1_000)}`);
});

test("CORR-UNDEFINED-VAR's did-you-mean is judged in linear time: n declared and n undeclared names of one length, and records handed to unseen code as receivers (FIX-308)", () => {
  const pad = (i) => String(i).padStart(5, "0");
  // The analyzer lane's measured shape: each undeclared name is compared with the declared names of its length.
  const measured = (n) =>
    [...Array.from({ length: n }, (_, i) => `var abc${pad(i)} = ${i};`), ...Array.from({ length: n }, (_, i) => `gs.info(xyz${pad(i)});`)].join("\n");
  const plain = assertLinear(analyzeScript, measured, [500, 4_000], LINEAR, "declared and undeclared names").findings.filter(
    (f) => f.rule === "CORR-UNDEFINED-VAR",
  );
  assert.deepEqual([plain.length, plain.filter((f) => f.action === "warn" && !f.suggestions).length], [4_000, 4_000]);
  // The review's shape: each record handed to unseen code, run as its receiver; each unseen name a typo of its record's.
  const receivers = (n) => Array.from({ length: n }, (_, i) => `var kgfixRec${i} = new GlideRecord('incident');\nkgfixRun${i}.call(kgfixRec${i});`).join("\n");
  const typos = assertLinear(analyzeScript, receivers, [250, 2_000], LINEAR, "records handed to unseen code").findings.filter(
    (f) => f.rule === "CORR-UNDEFINED-VAR",
  );
  assert.equal(typos.length, 2_000);
  for (const f of typos) assert.deepEqual([f.action, f.suggestions], ["block", [f.message.split(" ")[0].replace("Run", "Rec")]], f.message);
  // The steps grow with the names, on every runner.
  const steps = (n) => {
    const index = typoIndex(Array.from({ length: n }, (_, i) => ({ kind: "var", name: `abc${pad(i)}` })));
    for (let i = 0; i < n; i++) assert.equal(index.closest(`xyz${pad(i)}`, false), undefined);
    return index.spent();
  };
  assert.ok(steps(32_000) <= 8 * 1.25 * steps(4_000), `${steps(32_000)} against ${steps(4_000)}`);
});
