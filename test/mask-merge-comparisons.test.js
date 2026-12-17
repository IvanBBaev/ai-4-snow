// FIX-149: the comparisons in a secret's value show in no reading over generated texts. In a file of its own by its time
// (FIX-246: a file should take under 80 s under coverage); the merge's other test files are named in
// test/mask-merge.test.js. FIX-002's families are in test/mask-merge-families.test.js. Offline. The generators (test/support/mask-corpus.mjs) are seeded: one seed always draws the
// same texts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { maskScript } from "../build/mask/index.js";
import { comparedLiteral } from "./support/mask-corpus.mjs";
import { readNow, readV15, readV16 } from "./support/mask-merge.mjs";

test("the comparisons in a secret's value show in no reading over generated texts, nothing that version 15 hides shows, and the changes are counted (FIX-149)", () => {
  const markers = (text) => (text.match(/\[REDACTED:[a-z]+\]/g) ?? []).length;
  const shown = { "version 15": 0, "version 16": 0 };
  const extra = Object.fromEntries(Object.keys(readNow).map((reading) => [reading, 0]));
  const extraIn = { ...extra };
  let lost = 0;
  let texts = 0;
  for (const next of [1, 2, 3, 4].map((seed) => comparedLiteral(seed))) {
    for (let i = 0; i < 750; i++) {
      const { text, values } = next();
      texts++;
      for (const reading of Object.keys(readNow)) {
        const now = readV16[reading](text);
        const before = readV15[reading](text);
        for (const value of values) {
          if (now.includes(value) && !before.includes(value)) lost++;
          if (before.includes(value)) shown["version 15"]++;
          if (now.includes(value)) shown["version 16"]++;
        }
        extraIn[reading] += Math.max(0, markers(now) - markers(before));
        const current = readNow[reading](text);
        assert.equal(reading === "the journal's script" ? maskScript(current, true).value : readNow[reading](current), current, `${reading} twice: ${text}`);
      }
    }
  }
  assert.equal(texts, 3000);
  assert.equal(lost, 0);
  assert.ok(shown["version 15"] > 0, "the class shows in version 15");
  assert.equal(shown["version 16"], 0);
  // Markers that version 16 puts in beyond version 15's: the family plants the shapes on purpose.
  assert.deepEqual(extraIn, COMPARED_MARKERS);
});

const COMPARED_MARKERS = { "the journal's script": 367, "a condition": 709, "a log line": 636 };
