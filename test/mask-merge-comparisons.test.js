// FIX-149: the comparisons in a secret's value show in no reading over generated texts. In a file of its own by its time
// (FIX-246: a file should take under 80 s under coverage); the merge's other test files are named in
// test/mask-merge.test.js. Offline. The generators (test/support/mask-corpus.mjs) are seeded: one seed always draws the
// same texts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { maskScript } from "../build/mask/index.js";
import { afterGroup, comparedLiteral, gluedPieces, queryArguments } from "./support/mask-corpus.mjs";
import { readNow, readV15, readV16 } from "./support/mask-merge.mjs";

test("the comparisons in a secret's value show in no reading over generated texts, nothing that version 15 hides shows, and the changes are counted (FIX-149)", () => {
  const markers = (text) => (text.match(/\[REDACTED:[a-z]+\]/g) ?? []).length;
  const shown = { "version 15": 0, "version 16": 0 };
  const extra = Object.fromEntries(Object.keys(readNow).map((reading) => [reading, 0]));
  const extraIn = { "the comparisons' family": { ...extra }, "FIX-002's, the query and the group families": { ...extra } };
  let lost = 0;
  let texts = 0;
  const families = [
    ...[1, 2, 3, 4].map((seed) => ["the comparisons' family", comparedLiteral(seed)]),
    ...[11, 12, 13].flatMap((seed) => ["gluedfrag", "glued14"].map((family) => ["FIX-002's, the query and the group families", gluedPieces(seed, family)])),
    ...[11, 12, 13, 14, 15, 16].map((seed) => ["FIX-002's, the query and the group families", gluedPieces(seed, "gluedlog")]),
    ...[101, 202, 303].map((seed) => ["FIX-002's, the query and the group families", queryArguments(seed, false)]),
    ...[1, 2, 3, 4].map((seed) => ["FIX-002's, the query and the group families", afterGroup(seed)]),
  ];
  for (const [family, next] of families) {
    for (let i = 0; i < (family === "the comparisons' family" ? 750 : 300); i++) {
      const { text, values } = next();
      texts++;
      for (const reading of Object.keys(readNow)) {
        const now = readV16[reading](text);
        const before = readV15[reading](text);
        for (const value of values) {
          if (now.includes(value) && !before.includes(value)) lost++;
          if (family === "the comparisons' family") {
            if (before.includes(value)) shown["version 15"]++;
            if (now.includes(value)) shown["version 16"]++;
          }
        }
        extraIn[family][reading] += Math.max(0, markers(now) - markers(before));
        const current = readNow[reading](text);
        assert.equal(reading === "the journal's script" ? maskScript(current, true).value : readNow[reading](current), current, `${reading} twice: ${text}`);
      }
    }
  }
  assert.equal(texts, 3000 + 4500 + 1200);
  assert.equal(lost, 0);
  assert.ok(shown["version 15"] > 0, "the class shows in version 15");
  assert.equal(shown["version 16"], 0);
  // Markers that version 16 puts in beyond version 15's: the first family plants the shapes on purpose, the others are over-masking.
  assert.deepEqual(extraIn, COMPARED_MARKERS);
});

const COMPARED_MARKERS = {
  "FIX-002's, the query and the group families": { "the journal's script": 63, "a condition": 74, "a log line": 67 },
  "the comparisons' family": { "the journal's script": 367, "a condition": 709, "a log line": 636 },
};
