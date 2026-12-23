// FIX-248: the merge hides what any reading hides, also on text that is mutated or broken, and version 20 hides what version 19
// hid over generated texts, masks them to themselves, and shows no value that version 19 hid. In a file of its own by its time
// (FIX-246); the merge's other test files are named in test/mask-merge.test.js. Offline. The generators
// (test/support/mask-corpus.mjs) are seeded: one seed always draws the same texts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { maskLogLine, maskScript, maskText } from "../build/mask/index.js";
import { readingsOf, unionOf } from "../build/mask/text.js";
import { afterGroup, comparedLiteral, gluedPieces, mulberry32, queryArguments, showing, ternarySecrets } from "./support/mask-corpus.mjs";
import { readNow, readV19, readV24 } from "./support/mask-merge.mjs";

const families = () => [
  ...[1, 2].flatMap((seed) => ["gluedfrag", "glued14", "gluedlog"].map((family) => gluedPieces(seed, family))),
  ...[1, 2].map((seed) => comparedLiteral(seed)),
  ...[1, 2].map((seed) => afterGroup(seed)),
  ...[1, 2].map((seed) => ternarySecrets(seed)),
  ...[1, 2].map((seed) => queryArguments(seed, true)),
];

/** A text broken at random: a character taken out, a stray quote, bracket, comment mark or sign put in, a stretch cut off, two stretches swapped. */
function mutate(random, text) {
  const at = () => Math.floor(random() * (text.length + 1));
  const STRAY = ["'", '"', "`", "(", ")", "[", "]", "{", "}", "/*", "*/", "//", "\\", "@", "#", ";", "?", ":", "^", "\u00e9"];
  switch (Math.floor(random() * 5)) {
    case 0: {
      const i = at();
      return text.slice(0, i) + text.slice(i + 1);
    }
    case 1: {
      const i = at();
      return text.slice(0, i) + STRAY[Math.floor(random() * STRAY.length)] + text.slice(i);
    }
    case 2:
      return text.slice(0, at());
    case 3: {
      const [i, j] = [at(), at()].sort((a, b) => a - b);
      return text.slice(0, i) + text.slice(j);
    }
    default: {
      const [i, j] = [at(), at()].sort((a, b) => a - b);
      return text.slice(0, i) + text.slice(j) + text.slice(i, j);
    }
  }
}

const KINDS = {
  "the journal's script": ["script", (text) => maskScript(text).value],
  "a condition": ["text", (text) => maskText(text)],
  "an encoded query": ["query", (text) => maskText(text, "query")],
};

test("the merge on mutated and broken text shows no value that any single reading hides but one, and the counts of what else differs are pinned (FIX-248)", () => {
  const random = mulberry32(248);
  let texts = 0;
  const shown = [];
  const delimiters = [];
  for (const next of families()) {
    for (let i = 0; i < 150; i++) {
      const { text: whole, values } = next();
      for (const text of [whole, mutate(random, whole), mutate(random, mutate(random, whole))]) {
        texts++;
        for (const [reading, [kind, mask]] of Object.entries(KINDS)) {
          const merged = mask(text);
          const hidden = unionOf(text, [merged]).value;
          for (const [name, single] of Object.entries(readingsOf(text, kind))) {
            for (const value of showing(merged, values))
              if (!single.includes(value)) shown.push(`${reading}, ${name}: ${value} in ${text} => ${merged} (${single})`);
            if (unionOf(text, [merged, single]).value !== hidden) delimiters.push(`${reading}, ${name}: ${text} => ${merged} (${single})`);
          }
        }
      }
    }
  }
  assert.ok(texts > 6000, `${texts} texts read`);
  // One text of the 6300 is the residue: a condition mutated twice whose quotes pair across a bare number, so that no reading
  // sees the number as a value; the number is the only value that shows.
  assert.equal(shown.length, 1, shown.join("\n"));
  assert.match(shown[0], /^a condition, data: 918287778 in u_token=currenhere/);
  // The readings differ in what they hide beyond that only in a delimiter, a bracket or a name, no value.
  assert.equal(delimiters.length, 986);
});

test("version 20 hides what version 19 hid over generated and mutated texts, shows no planted value that version 19 hid, and masks to itself (FIX-248)", () => {
  const random = mulberry32(2480);
  const lost = [];
  const changed = [];
  const hiddenLess = [];
  let narrowed = 0;
  let planted = 0;
  let texts = 0;
  for (const next of families()) {
    for (let i = 0; i < 120; i++) {
      const { text: whole, values } = next();
      for (const text of [whole, mutate(random, whole)]) {
        texts++;
        planted += values.length;
        for (const [reading, mask] of Object.entries(readNow)) {
          const now = mask(text);
          const before = readV19[reading](text);
          // What version 25 shows of what version 19 hid is FIX-241's narrowing (a getter's key, prose, a literal masked in part, a
          // commit id): there version 24, which FIX-248 made, is held to version 19, and the texts are counted, so that the
          // narrowing cannot grow unseen; the planted values are held to version 19 below whatever the version.
          // Version 26 (FIX-181) hides one of version 25's 174 again: a getter's key after a masked value, in a log line.
          if (unionOf(text, [now, before]).value !== unionOf(text, [now]).value) {
            narrowed++;
            const v24 = readV24[reading](text);
            if (unionOf(text, [v24, before]).value !== unionOf(text, [v24]).value) hiddenLess.push(`${reading}: ${text} => ${v24} (${before})`);
          }
          for (const value of showing(now, values)) if (!before.includes(value)) lost.push(`${reading}: ${value} in ${text} => ${now}`);
          const again = reading === "the journal's script" ? maskScript(now, true).value : reading === "a log line" ? maskLogLine(now).value : maskText(now);
          if (again !== now) changed.push(`${reading}: ${text} => ${now} => ${again}`);
        }
      }
    }
  }
  assert.ok(texts > 3000 && planted > 6000, `${texts} texts, ${planted} values planted`);
  assert.deepEqual(hiddenLess.slice(0, 5), []);
  assert.equal(narrowed, 173);
  assert.deepEqual(lost.slice(0, 5), []);
  assert.deepEqual(changed.slice(0, 5), []);
});
