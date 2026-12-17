// FIX-149: the families of FIX-002's generated texts (glued fragments and glued log lines) show nothing in any reading that version 15 hid, and the readings are stable when applied twice.
// In a file of its own by its time (FIX-246); the comparisons' own family is in test/mask-merge-comparisons.test.js, the query and group families in test/mask-merge-queries.test.js.
// Offline. The generators (test/support/mask-corpus.mjs) are seeded.
import { test } from "node:test";
import assert from "node:assert/strict";
import { maskScript } from "../build/mask/index.js";
import { gluedPieces } from "./support/mask-corpus.mjs";
import { readNow, readV15, readV16 } from "./support/mask-merge.mjs";

test("FIX-002's glued families over generated texts show in no reading what version 15 hid, and the changes are counted (FIX-149)", () => {
  const markers = (text) => (text.match(/\[REDACTED:[a-z]+\]/g) ?? []).length;
  const extra = Object.fromEntries(Object.keys(readNow).map((reading) => [reading, 0]));
  let lost = 0;
  let texts = 0;
  const families = [
    ...[11, 12, 13].flatMap((seed) => ["gluedfrag", "glued14"].map((family) => gluedPieces(seed, family))),
    ...[11, 12, 13, 14, 15, 16].map((seed) => gluedPieces(seed, "gluedlog")),
  ];
  for (const next of families) {
    for (let i = 0; i < 300; i++) {
      const { text, values } = next();
      texts++;
      for (const reading of Object.keys(readNow)) {
        const now = readV16[reading](text);
        const before = readV15[reading](text);
        for (const value of values) if (now.includes(value) && !before.includes(value)) lost++;
        extra[reading] += Math.max(0, markers(now) - markers(before));
        const current = readNow[reading](text);
        assert.equal(reading === "the journal's script" ? maskScript(current, true).value : readNow[reading](current), current, `${reading} twice: ${text}`);
      }
    }
  }
  assert.equal(texts, 3600);
  assert.equal(lost, 0);
  // Markers that version 16 puts in beyond version 15's: none.
  assert.deepEqual(extra, { "the journal's script": 0, "a condition": 0, "a log line": 0 });
});
