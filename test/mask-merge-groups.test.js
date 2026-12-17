// FIX-148: the shapes after a group show in no reading over generated texts. In a file of its own by its time (FIX-246: a
// file should take under 80 s under coverage); the merge's other test files are named in test/mask-merge.test.js.
// Offline. The generators (test/support/mask-corpus.mjs) are seeded: one seed always draws the same texts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { maskScript } from "../build/mask/index.js";
import { afterGroup, gluedPieces, queryArguments } from "./support/mask-corpus.mjs";
import { readNow, readV14, readV15 } from "./support/mask-merge.mjs";

test("the shapes after a group show in no reading over generated texts, nothing that version 14 hides shows, and the changes are counted (FIX-148)", () => {
  const MARKERS = /\[REDACTED:[a-z]+\]/g;
  const markers = (text) => (text.match(MARKERS) ?? []).length;
  const shown = { "version 14": 0, "version 15": 0 };
  const extra = Object.fromEntries(Object.keys(readNow).map((reading) => [reading, 0]));
  const extraIn = { "the shapes' family": { ...extra }, "FIX-002's and the query families": { ...extra } };
  let lost = 0;
  let texts = 0;
  const families = [
    ...[1, 2, 3, 4].map((seed) => ["the shapes' family", afterGroup(seed)]),
    ...[11, 12, 13].flatMap((seed) => ["gluedfrag", "glued14"].map((family) => ["FIX-002's and the query families", gluedPieces(seed, family)])),
    ...[11, 12, 13, 14, 15, 16].map((seed) => ["FIX-002's and the query families", gluedPieces(seed, "gluedlog")]),
    ...[101, 202, 303].map((seed) => ["FIX-002's and the query families", queryArguments(seed, false)]),
  ];
  for (const [family, next] of families) {
    for (let i = 0; i < (family === "the shapes' family" ? 750 : 300); i++) {
      const { text, values } = next();
      texts++;
      for (const reading of Object.keys(readNow)) {
        const now = readV15[reading](text);
        const before = readV14[reading](text);
        for (const value of values) {
          if (now.includes(value) && !before.includes(value)) lost++;
          if (family === "the shapes' family") {
            if (before.includes(value)) shown["version 14"]++;
            if (now.includes(value)) shown["version 15"]++;
          }
        }
        extraIn[family][reading] += Math.max(0, markers(now) - markers(before));
        const latest = readNow[reading](text);
        assert.equal(reading === "the journal's script" ? maskScript(latest, true).value : readNow[reading](latest), latest, `${reading} twice: ${text}`);
      }
    }
  }
  assert.equal(texts, 3000 + 4500);
  assert.equal(lost, 0);
  assert.ok(shown["version 14"] > 0, "the class shows in version 14");
  assert.equal(shown["version 15"], 0);
  // Markers that version 15 puts in beyond version 14's: over-masking and the values themselves; the first family plants the shapes on purpose.
  assert.deepEqual(extraIn, EXTRA_MARKERS);
});

const EXTRA_MARKERS = {
  "FIX-002's and the query families": { "the journal's script": 4, "a condition": 454, "a log line": 437 },
  "the shapes' family": { "the journal's script": 717, "a condition": 1732, "a log line": 1447 },
};
