// FIX-207: a ternary's branches in a secret's value, a number in one, and a literal joined to a masked one show in no reading
// over generated texts. In a file of its own by its time (FIX-246); the merge's other test files are named in
// test/mask-merge.test.js. Offline. The generators (test/support/mask-corpus.mjs) are seeded: one seed always draws the same texts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { maskScript } from "../build/mask/index.js";
import { afterGroup, comparedLiteral, gluedPieces, ternarySecrets } from "./support/mask-corpus.mjs";
import { readNow, readV16 } from "./support/mask-merge.mjs";

test("the ternary branches and joined literals in a secret's value show in no reading over generated texts, nothing that version 17 hides shows, and the changes are counted (FIX-207)", () => {
  const markers = (text) => (text.match(/\[REDACTED:[a-z]+\]/g) ?? []).length;
  const shown = { "version 17": 0, "version 18": 0 };
  const extra = Object.fromEntries(Object.keys(readNow).map((reading) => [reading, 0]));
  const extraIn = { "the ternary family": { ...extra }, "the older families": { ...extra } };
  let lost = 0;
  let texts = 0;
  const families = [
    ...[1, 2, 3, 4].map((seed) => ["the ternary family", ternarySecrets(seed)]),
    ...[11, 12].flatMap((seed) => ["gluedfrag", "glued14"].map((family) => ["the older families", gluedPieces(seed, family)])),
    ...[11, 12, 13].map((seed) => ["the older families", gluedPieces(seed, "gluedlog")]),
    ...[1, 2].map((seed) => ["the older families", comparedLiteral(seed)]),
    ...[1, 2].map((seed) => ["the older families", afterGroup(seed)]),
  ];
  for (const [family, next] of families) {
    for (let i = 0; i < (family === "the ternary family" ? 750 : 300); i++) {
      const { text, values } = next();
      texts++;
      for (const reading of Object.keys(readNow)) {
        const now = readNow[reading](text);
        const before = readV16[reading](text);
        for (const value of values) {
          if (now.includes(value) && !before.includes(value)) lost++;
          if (family === "the ternary family") {
            if (before.includes(value)) shown["version 17"]++;
            if (now.includes(value)) shown["version 18"]++;
          }
        }
        extraIn[family][reading] += Math.max(0, markers(now) - markers(before));
        assert.equal(reading === "the journal's script" ? maskScript(now, true).value : readNow[reading](now), now, `${reading} twice: ${text}`);
      }
    }
  }
  assert.equal(texts, 3000 + 3300);
  assert.equal(lost, 0);
  assert.ok(shown["version 17"] > 0, "the class shows in version 17");
  assert.equal(shown["version 18"], 0);
  // Markers that version 20 puts in beyond version 17's: the first family plants the shapes on purpose, the others are over-masking (since FIX-248 every literal of a line that names a secret is masked whole).
  assert.deepEqual(extraIn, TERNARY_MARKERS);
});

// Version 24 put 627 / 1,258 / 1,329 and 2,959 / 3,408 / 3,224; FIX-241 keeps a getter's key there.
const TERNARY_MARKERS = {
  "the older families": { "the journal's script": 625, "a condition": 1248, "a log line": 1319 },
  "the ternary family": { "the journal's script": 2895, "a condition": 3341, "a log line": 3157 },
};
