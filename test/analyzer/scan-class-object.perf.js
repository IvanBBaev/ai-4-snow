// The reader of src/analyzer/scan-class-object.ts (FIX-114) stays linear: in the perf run, where no other test takes the processor.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createSource, fallbackFindings } from "../../build/analyzer/index.js";
import { maskSource } from "../../build/analyzer/fallback.js";
import { unfollowedClass } from "../../build/analyzer/scan-class-object.js";

const SHAPES = {
  "members and arguments": (n) => `${"um.saveRecord(gr);\n".repeat(n)}${"go(um, new GlideUpdateManager2());\n".repeat(n)}`,
  "a chain of the class's name": (n) => `var v = ${"global.GlideUpdateManager2.".repeat(n)}x;`,
  "the class's name alone in a chain": (n) => `${"GlideUpdateManager2.".repeat(n)}x;`,
  "open brackets": (n) => `${"(".repeat(n)}um`,
  "a long name and a long space": (n) => `${"a".repeat(n)} um${" ".repeat(n)};`,
  "a long declaration": (n) => `var a${", um".repeat(n)};`,
};

for (const [name, shape] of Object.entries(SHAPES)) {
  test(`the reader is linear in the length of the script: ${name}`, () => {
    const sizes = [4000, 16000].map((n) => maskSource(`var um = new GlideUpdateManager2();\n${shape(n)}`));
    // The least of several rounds that alternate between the sizes, so a busy machine slows both.
    const best = [Infinity, Infinity];
    for (let round = 0; round < 25; round++) {
      sizes.forEach((masked, i) => {
        const start = performance.now();
        unfollowedClass({ masked, cls: "glideupdatemanager2", joined: [], decode: (raw) => raw, receiverIs: () => true, holds: () => true });
        best[i] = Math.min(best[i], performance.now() - start);
      });
    }
    // Four times the text: linear is about 4, quadratic 16. Below a millisecond there is nothing to compare.
    assert.ok(best[1] < Math.max(1, best[0] * 11), `${best[0].toFixed(2)} ms at 4,000, ${best[1].toFixed(2)} ms at 16,000`);
  });
}

test("the whole scan stays linear over a chain of the class's name", () => {
  const sizes = [1000, 4000].map((n) => createSource(`var um = new GlideUpdateManager2();\n${SHAPES["a chain of the class's name"](n)}`));
  const best = [Infinity, Infinity];
  for (let round = 0; round < 8; round++) {
    sizes.forEach((source, i) => {
      const start = performance.now();
      fallbackFindings(source, {});
      best[i] = Math.min(best[i], performance.now() - start);
    });
  }
  assert.ok(best[1] < best[0] * 11, `${best[0].toFixed(2)} ms at 1,000, ${best[1].toFixed(2)} ms at 4,000`);
});
