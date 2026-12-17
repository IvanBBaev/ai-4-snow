// FIX-144: what the readings of a journal script or a condition hide of the text stays hidden when they are merged
// (src/mask/text.ts mergeReadings), and the merged text masks to itself. Offline. The generators
// (test/support/mask-corpus.mjs) are seeded: one seed always draws the same texts. The merge's examples, pinned counts and
// classes are in test/mask-merge-readings.test.js (FIX-144), and in test/mask-merge.test.js and the files it names (FIX-146
// to FIX-149).
import { test } from "node:test";
import assert from "node:assert/strict";
import { namesSecret, parsesAsCode } from "../build/mask/broken.js";
import { maskLogLine, maskScript, maskText } from "../build/mask/index.js";
import { readingsOf } from "../build/mask/text.js";
import { gluedPieces, queryArguments, showing } from "./support/mask-corpus.mjs";

test("what the reading as code, as a log line or as code that masks a call's argument hides of a script or a condition stays hidden when they are merged, and the merged text masks to itself: glued pieces, a secret in a log-style argument, encoded queries in a call's argument (FIX-144)", () => {
  const corpora = [
    ...[11, 12, 13].flatMap((seed) => ["gluedfrag", "glued14"].map((family) => [`${family} ${seed}`, gluedPieces(seed, family), 300])),
    ...[11, 12, 13, 14, 15, 16].map((seed) => [`gluedlog ${seed}`, gluedPieces(seed, "gluedlog"), 300]),
    ...[101, 202, 303].map((seed) => [`query arguments ${seed}`, queryArguments(seed, false), 600]),
  ];
  const lost = [];
  const changed = [];
  let planted = 0;
  for (const [corpus, next, n] of corpora)
    for (let i = 0; i < n; i++) {
      const { text, values } = next();
      planted += values.length;
      const script = maskScript(text).value;
      const asScript = readingsOf(text, "script");
      const hidden = (readings, value) => Object.values(readings).some((masked) => !masked.includes(value));
      for (const value of showing(script, values)) if (hidden(asScript, value)) lost.push(`${corpus}, script: ${text} => ${script}`);
      // A condition is merged where its reading as code leaves code that parses and names a secret, else it is that reading.
      const condition = maskText(text);
      const asText = readingsOf(text, "text");
      const merged = namesSecret(asText.code) && parsesAsCode(asText.code);
      for (const value of showing(condition, values))
        if (merged ? hidden(asText, value) : !asText.code.includes(value)) lost.push(`${corpus}, condition: ${text} => ${condition}`);
      // Masked again, as a journal line is when it is read (FIX-119), a condition when kb shows it, a log line: nothing changes.
      const log = maskLogLine(text).value;
      for (const [field, once, twice] of [
        ["script", script, maskScript(script, true).value],
        ["condition", condition, maskText(condition)],
        ["log line", log, maskLogLine(log).value],
      ])
        if (twice !== once) changed.push(`${corpus}, ${field}: ${text} => ${once} => ${twice}`);
    }
  assert.ok(planted > 12000, `${planted} values planted`);
  assert.deepEqual(lost, []);
  assert.deepEqual(changed, []);
});
