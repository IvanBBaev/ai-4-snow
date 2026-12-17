// A test file split into parts runs each of its tests once (FIX-246). Each part is loaded with node:test replaced by a
// recorder (test/support/test-titles.mjs), so no test runs here: no title stands in two parts of a file, each test the
// file held at the split is in its part once and not skipped, and each part is a file that the runner's
// test/**/*.test.js takes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { uninstrumentedEnv } from "./support/timing.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const IMPORTS = ["no-network.mjs", "test-titles.mjs"].flatMap((name) => ["--import", pathToFileURL(path.join(root, "test", "support", name)).href]);

/** Each split file: its parts, each with the start of the title of every test it held at the split. A test added later needs no line. */
const SPLITS = {
  "test/mask-merge.test.js": {
    "test/mask-merge.test.js": [
      "a log line's text in the first argument of a call that is a secret's value hides its value",
      "the log-style family shows none of this class",
      "a term of an encoded query in the first argument of a call that is a secret's value is masked",
      "a first-argument literal in a secret's value whose log line's text no start places",
      "every literal argument of a call in a secret's value that no reading places",
      "the three readings differ from version 13 only by hiding more",
      "a secret's value after a group or a call with a query in its argument is masked in every place",
      "a literal compared with any operand in a secret's value is masked in every place",
    ],
    "test/mask-merge-readings.test.js": [
      "in glued text that parses, a value in a call's argument",
      "a value glued to code or in a call's argument shows neither",
      "encoded queries in a call's argument, a value only where a rule should find it",
      "the review's examples: a value that the masking before showed",
      "a condition masks to itself: a secret's term with every operator of a query",
      "a script that does not parse is not read the third way",
      "each round decides the third reading on the text it reads",
      "history show reads a line an older masking wrote the third way",
    ],
    "test/mask-merge-groups.test.js": ["the shapes after a group show in no reading over generated texts"],
    "test/mask-merge-comparisons.test.js": ["the comparisons in a secret's value show in no reading over generated texts"],
    "test/mask-merge-ternary.test.js": ["the ternary branches and joined literals in a secret's value show in no reading over generated texts"],
  },
  "test/mask-linear.test.js": {
    "test/mask-linear.test.js": [
      "the merge of the readings is linear in the text",
      "a long name-like literal in a secret's call is masked in time linear",
      "a secret's value after a group, and a literal read by its shape, are masked in time linear",
      "a literal compared in a secret's value is masked in time linear",
    ],
    "test/mask-linear-scans-1.test.js": ["FIX-002's scans stay linear in a text:", "FIX-002's scans stay linear in a URL:"],
    "test/mask-linear-scans-2.test.js": [
      "FIX-002's scans stay linear in an encoded query:",
      "FIX-002's scans stay linear in a log line:",
      "a script or a condition that parses and names a secret is read as code and as a log line",
    ],
  },
};

/** The tests that `part` defines under `base`, each `{ title, kind }`, read without running one. The child's stderr (a
 * deprecation warning on some Node versions) stays out of the runner's output; a part that fails to load throws with it. */
function testsOf(part, base) {
  const out = execFileSync(process.execPath, [...IMPORTS, part], { cwd: base, env: uninstrumentedEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return JSON.parse(out.trim().split("\n").at(-1));
}

/** What keeps a test of `splits` from running once across its parts, read under `base`: a finding for each. */
function splitFindings(splits, base = root) {
  const findings = [];
  for (const [file, parts] of Object.entries(splits)) {
    const where = new Map();
    for (const [part, moved] of Object.entries(parts)) {
      if (!/^test\/(?:[\w-]+\/)*[\w.-]+\.test\.js$/.test(part)) findings.push(`${part}: not a file that test/**/*.test.js takes`);
      const tests = testsOf(part, base);
      if (tests.length === 0) findings.push(`${part}: defines no test`);
      for (const { title } of tests) {
        if (where.has(title)) findings.push(`${file}: "${title}" is in ${where.get(title)} and in ${part}`);
        else where.set(title, part);
      }
      for (const start of moved) {
        const kinds = tests.filter(({ title }) => title.startsWith(start)).map(({ kind }) => kind);
        if (kinds.length !== 1) findings.push(`${part}: "${start}…" is in it ${kinds.length} times`);
        else if (kinds[0] !== "test") findings.push(`${part}: "${start}…" is ${kinds[0]}`);
      }
    }
  }
  return findings;
}

test("every test of a split file runs once across its parts: in one part only, each one it held in its part and not skipped, each part a file the runner takes (FIX-246)", () => {
  assert.deepEqual(splitFindings(SPLITS), []);
});

test("the guard finds a test in two parts, a listed test that is missing, twice or skipped, a part with no test and one the runner does not take (FIX-246)", () => {
  const base = mkdtempSync(path.join(tmpdir(), "ai4snow-split-"));
  try {
    mkdirSync(path.join(base, "test"));
    const part = (name, body) => writeFileSync(path.join(base, "test", name), `import { test } from "node:test";\n${body}\n`);
    part("a.test.js", 'test("one", () => {});\ntest("two", () => {});');
    part(
      "a-2.test.js",
      'test("two", () => {});\ntest.skip("three", () => {});\ntest("four", { todo: true });\ntest("seven a", () => {});\ntest("seven b", () => {});',
    );
    part("a-3.spec.js", 'test("five", () => {});');
    part("a-4.test.js", "");
    const splits = {
      "test/a.test.js": {
        "test/a.test.js": ["one"],
        "test/a-2.test.js": ["three", "four", "six", "seven"],
        "test/a-3.spec.js": ["five"],
        "test/a-4.test.js": [],
      },
    };
    assert.deepEqual(splitFindings(splits, base), [
      'test/a.test.js: "two" is in test/a.test.js and in test/a-2.test.js',
      'test/a-2.test.js: "three…" is skip',
      'test/a-2.test.js: "four…" is todo',
      'test/a-2.test.js: "six…" is in it 0 times',
      'test/a-2.test.js: "seven…" is in it 2 times',
      "test/a-3.spec.js: not a file that test/**/*.test.js takes",
      "test/a-4.test.js: defines no test",
    ]);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
