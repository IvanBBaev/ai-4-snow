// A test file split into parts runs each of its tests once (FIX-246). Each part is loaded with node:test replaced by a
// recorder (test/support/test-titles.mjs), so no test runs here: no title stands in two parts of a file, each test the
// file held at the split is in its part once and not skipped, and each part is a file that the runner's
// test/**/*.test.js takes. A row table that parts run a share of each (FIX-222) runs each row's test as often as the
// table holds the row, across its parts, none skipped, and each part runs some of it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
    "test/mask-merge-families.test.js": ["FIX-002's glued families over generated texts show in no reading what version 15 hid"],
    "test/mask-merge-queries.test.js": ["FIX-002's query and group families over generated texts show in no reading what version 15 hid"],
    "test/mask-merge-ternary.test.js": ["the ternary branches and joined literals in a secret's value show in no reading over generated texts"],
    "test/mask-merge-lines.test.js": [
      "the merge on mutated and broken text shows no value that any single reading hides but one",
      "version 20 hides what version 19 hid",
    ],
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
    "test/mask-linear-scans-3.test.js": ["a script line that names a secret has every literal on it masked in time linear"],
  },
  // FIX-222: FIX-112's rows and the never list's runs in a javascript: value are TABLES' rows below.
  "test/analyzer/bypass.test.js": {
    "test/analyzer/bypass.test.js": [
      "known gaps: at least 10 are documented (SEC-R-04)",
      "text scan: table drop by its bare name inside `with` is refused under --force --write",
    ],
    "test/analyzer/bypass-cannot-exclude-1.test.js": [
      "the walk fails on the bypass suite's padding, so the scan judges the rows built on it",
      "what the analysis cannot complete or resolve is refused on every profile: code nested past the stack",
      "what the analysis cannot complete or resolve is refused on every profile: on a --raw run, a member it only prints passes",
      "what the analysis cannot complete or resolve is refused on every profile: a neighbour passes, the values of an object literal",
    ],
    "test/analyzer/bypass-cannot-exclude-2.test.js": [
      "what the analysis cannot complete or resolve is refused on every profile: each path's table holds the forms",
    ],
    "test/analyzer/bypass-2.test.js": [
      "bypass blocked: META-WRAPPER-INTERNAL, a computed name: name built by ",
      "unloaded write reported: alias",
      "a member that says it runs tests, of what a template's tag gives, in a",
      "the knowledge judges a record of A4S.table: A4S itself",
      "a guard exempts no table the knowledge lacks with --write: isValid() r",
      "label refused with --write: addQuery",
      "EXEC-ATF is a write: tier W, not suppressible (B-026)",
      "the never list refuses a property set through what A4S.table gives ins",
    ],
  },
  "test/never-list-body.test.js": {
    "test/never-list-body.test.js": ["every registered place reads a javascript: value's script, with a refused case and a neighbour per row (FIX-113)"],
    "test/never-list-body-2.test.js": ["FIX-265: in each form a query takes a javascript: value"],
  },
  // CHORE-013: the linear-time tests apart. A title that a loop builds from a table needs no line: its loop stands in one part.
  "test/analyzer/unmodeled.test.js": {
    "test/analyzer/unmodeled.test.js": [
      "an undeclared alias of A4S that FIX-140's proof resolves is X",
      "a script of the class is never-blocked where a --file it is g",
      "a list split from a run's parameter or a literal, kept in a c",
      "a record's method taken under a computed key that can spell a",
      "a record's read method taken under a literal key keeps its v",
      "ruling (A): a counter in base 36 kept in a container is any t",
      "ruling (A): a number spells digits only in the container for",
      "a text method the reader cannot fold is any text of its inpu",
      "blocker 1: a listed table joined around a null, in a script o",
      "blocker 1: the text 'null' in a list, or a null in a + join,",
      "the straddle: a record's method taken under a key a run-time",
      "a decryption written into the script's own container it keep",
      "a JSON copy, a pattern's members, a function run by .call or",
      "a record's field written with a run-time value before a stem",
      "round 8's defaults keep a run-time value one the reader cann",
      "FIX-292's guards: a run-time read through the same routes is",
      "FIX-292, review round 1: numbers summed, and an own list joi",
      "FIX-292, the whole name: a sentence that holds it, or a reco",
      "FIX-292, review round 2: an ordinary template a kept method f",
      "FIX-292 round 3: an ordinary JSON text or label a decoder re",
      "FIX-292 round 3: an ordinary label JSON or a URL encodes bes",
      "FIX-292: an own prefix of a switch method's name decoded bes",
      "FIX-292 round 3: a container stored through 1,600 variables i",
      "a run-time number in a base past ten spells no letter: the c",
      "a run-time number in base 32 keeps its kind: no form kept in",
      "a literal number in a base is spelled exactly, not as any te",
      "a run-time tail after a known prefix is X, not never-blocked",
      "a platform class re-pointed by code the analyzer does not se",
      "a javascript: value's script of the class is never-blocked w",
      "the class names no target in a script of it that names none:",
      "the negative corpus has no form of the class",
      "EXEC-UNMODELED names its flag outside a protected profile, a",
      "in a story frame a field's listed reads, a text written by a",
      "the pattern fold admits no pattern that backtracks long: fol",
      "FIX-292: the scan records overflow once after the last store",
      "FIX-292: named lists and decoded values share scan work acro",
      "FIX-292: a global read by its own first assignment has no pr",
    ],
    "test/analyzer/unmodeled-class-linear.test.js": ["the class's rule is linear in the script, on both paths"],
    "test/analyzer/unmodeled-class-linear-2.test.js": ["the class's rule is linear in the forms its one reader reads"],
  },
  "test/analyzer/quality.test.js": {
    "test/analyzer/quality.test.js": [
      "CORR-DOTWALK-UNKNOWN: with knowledge, a dot-walk through a f",
      "CORR-UNDEFINED-VAR: with the knowledge's script includes, an",
      "CORR-UNDEFINED-VAR: a class named like its variable is not a",
      "PERF rules use the knowledge's table hierarchy: a child of t",
      "PERF-GETROWCOUNT is only info on a table the row counts say i",
      "PERF-HUGE-TABLE reads the filters of 64 queries of one varia",
      "PERF-HUGE-TABLE follows a table through any number of helper",
      "no number of large tables hides a huge one the same argument",
      "an object or a list that grows does not hide a huge table na",
      "when the steps run out, a huge table counts however the scri",
      "a script that puts an output or a query together does not ru",
      "a text too long for a table's name is not built, and a long c",
      "the texts a table's name is built from are bounded (FIX-124)",
      "following a table's name stays linear in the script (FIX-124",
      "PERF-HUGE-TABLE on a GlideQuery: past 16 paths or the step b",
      "PERF-HUGE-TABLE stays linear with many writes of a helper's t",
      "PERF-HUGE-TABLE stays linear with many writes in one helper a",
      "PERF-HUGE-TABLE stays linear with many conditions deep in ne",
      "PERF-HUGE-TABLE stays linear with many records, 64 queries e",
      "PERF-HUGE-TABLE: with --raw a top-level function read throug",
      "PERF-HUGE-TABLE places a function's query at its calls: past",
      "the negative corpus has no CORR/PERF block or warning with k",
      "an unbounded sys_audit query is refused without --allow-heav",
      "escalations: PERF warnings block on a protected instance; ru",
      "names longer than 64 characters are never a typo: two 24 000",
      "the did-you-mean distance equals the full optimal-string-ali",
      "the did-you-mean's index answers what comparing every declar",
      "a typo within distance 2 of a declared name is still named t",
      "past MAX_TYPO_WORK steps the did-you-mean stops, and the scr",
      "a chain of thousands of variables is judged, not a stack ove",
      "a table named through variables that depend on each other ke",
      "a table that goes round a ring of variables behind names tha",
      "a record variable of a cycle that holds as many tables as a u",
      "a chain of variables is resolved in linear time, from either",
      "the wrapper's helper taken at the end of a chain of variable",
      "an object of sn_atf held through 8 levels of variables, each",
      "an alias chain too long to follow still blocks a change of t",
      "an alias chain from the define function still blocks a chang",
      "a block is never hidden by an earlier finding of its rule on",
      "CORR-STRICT-EQ-ELEMENT's fix reads the element's own field",
    ],
    "test/analyzer/quality-escapes-linear.test.js": [
      "a scope member by its bare name inside nested with statement",
      "thousands of lists given to functions as their receivers are",
      "thousands of functions put on records, and of functions clos",
      "FIX-285: every argument collected by a rest parameter is han",
      "FIX-285: a receiver cycle is uncertain once and a shared cal",
      "FIX-285: wide calls and shared record prototypes scale with s",
      "thousands of records handed through the script's own functio",
      "thousands of undeclared aliases of A4S, each read after or b",
      "records handed to thousands of functions that may be entered",
    ],
    "test/analyzer/quality-typo-linear.test.js": [
      "every loop of the did-you-mean counts or takes constant time",
      "CORR-UNDEFINED-VAR's did-you-mean is judged in linear time: n",
    ],
  },
};

/**
 * Each row table that parts run a share of each (FIX-222): its parts, and the titles of its rows' tests, which `titles`
 * builds from the whole table as the parts' loops title them. FIX-065's growth forms were checked so by
 * test/never-list-growth-parts.test.js (FIX-154).
 */
const TABLES = {
  "linear text scans": {
    parts: ["test/analyzer/fallback-linear.test.js", "test/analyzer/fallback-linear-2.test.js", "test/analyzer/fallback-linear-3.test.js"],
    titles: async () => (await import("./support/fallback-shapes.mjs")).scanTitles,
  },
  "FIX-065's growth forms": {
    parts: ["test/never-list-growth-1.test.js", "test/never-list-growth-2.test.js"],
    titles: async () =>
      Object.keys((await import("./support/never-growth.mjs")).GROWTH).map(
        (form) => `a listed table name split over ${form} is refused as its row on both paths, on every profile, under every flag (FIX-065)`,
      ),
  },
  "FIX-112's tables": {
    parts: ["test/analyzer/bypass-cannot-exclude-1.test.js", "test/analyzer/bypass-cannot-exclude-2.test.js"],
    titles: async () =>
      (await import("./support/cannot-exclude.mjs")).CANNOT_EXCLUDE_TABLES.flatMap(([where, cases]) =>
        cases.map(([how]) => `what the analysis cannot complete or resolve is refused on every profile: ${where}, ${how}`),
      ),
  },
  "the never list's runs in a javascript: value": {
    parts: ["test/never-list-body.test.js", "test/never-list-body-2.test.js", "test/never-list-body-3.test.js", "test/never-list-body-4.test.js"],
    titles: async () =>
      (await import("./support/never-body.mjs")).BODY_RUNS.map(
        ([row, matcher, place]) =>
          `${row.id} (${matcher.id}) at the ${place}, in a javascript: value's script: refused whatever the flags, and its neighbour passes (FIX-113)`,
      ),
  },
};

const listed = new Map();
/**
 * The tests that `part` defines under `base`, each `{ title, kind }`, read without running one (once per part and base).
 * The recorder writes them to a file, as a long list on stdout through a pipe is cut on macOS. The child's stderr (a
 * deprecation warning on some Node versions) stays out of the runner's output; a part that fails to load throws with it.
 */
function testsOf(part, base) {
  const key = `${base}\n${part}`;
  if (!listed.has(key)) {
    const dir = mkdtempSync(path.join(tmpdir(), "ai4snow-titles-"));
    try {
      const out = path.join(dir, "tests.json");
      execFileSync(process.execPath, [...IMPORTS, part], {
        cwd: base,
        env: { ...uninstrumentedEnv(), TEST_TITLES_OUT: out },
        stdio: ["ignore", "ignore", "pipe"],
      });
      listed.set(key, JSON.parse(readFileSync(out, "utf8")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return listed.get(key);
}

/**
 * What keeps a test of `splits` from running once across its parts, read under `base`: a finding for each. A title that a
 * part holds more than once is the file's own (bypass.test.js had five such at its split); one in two parts is the split's.
 * A row of a table that parts share (`rows`: each row's title with its table's parts) is `tableFindings`' to count in those
 * parts, and a finding in any other part of a split.
 */
function splitFindings(splits, base = root, rows = new Map()) {
  const findings = [];
  for (const [file, parts] of Object.entries(splits)) {
    const where = new Map();
    for (const [part, moved] of Object.entries(parts)) {
      if (!/^test\/(?:[\w-]+\/)*[\w.-]+\.test\.js$/.test(part)) findings.push(`${part}: not a file that test/**/*.test.js takes`);
      const tests = testsOf(part, base);
      if (tests.length === 0) findings.push(`${part}: defines no test`);
      for (const { title } of tests) {
        if (rows.has(title)) {
          if (!rows.get(title).has(part)) findings.push(`${part}: "${title}" is a row of a table that ${[...rows.get(title)].join(" and ")} run`);
          continue;
        }
        if (where.has(title) && where.get(title) !== part) findings.push(`${file}: "${title}" is in ${where.get(title)} and in ${part}`);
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

/** What keeps a row of `tables` from running as often as its table holds it across its parts, read under `base`. */
async function tableFindings(tables, base = root) {
  const findings = [];
  for (const [name, { parts, titles }] of Object.entries(tables)) {
    const want = new Map();
    for (const title of await titles()) want.set(title, (want.get(title) ?? 0) + 1);
    const ran = new Map();
    for (const part of parts) {
      const rows = testsOf(part, base).filter(({ title }) => want.has(title));
      if (rows.length === 0) findings.push(`${part}: runs no row of ${name}`);
      for (const { title, kind } of rows) {
        if (kind !== "test") findings.push(`${part}: the row "${title}" is ${kind}`);
        ran.set(title, (ran.get(title) ?? 0) + 1);
      }
    }
    for (const [title, times] of want)
      if ((ran.get(title) ?? 0) !== times) findings.push(`${name}: "${title}" runs ${ran.get(title) ?? 0} times, not ${times}`);
  }
  return findings;
}

/** The title of each row of `tables`, with the parts of its table. */
async function rowTitles(tables) {
  const rows = new Map();
  for (const { parts, titles } of Object.values(tables)) for (const title of await titles()) rows.set(title, new Set(parts));
  return rows;
}

test("every test of a split file runs once across its parts: in one part only, each one it held in its part and not skipped, each part a file the runner takes (FIX-246)", async () => {
  assert.deepEqual(splitFindings(SPLITS, root, await rowTitles(TABLES)), []);
});

test("every row of a table that parts share runs as often as the table holds it across them, none skipped, and each part runs some (FIX-222)", async () => {
  assert.deepEqual(await tableFindings(TABLES), []);
});

test("the guard finds a test in two parts, a listed test that is missing, twice or skipped, a part with no test and one the runner does not take (FIX-246)", () => {
  const base = mkdtempSync(path.join(tmpdir(), "ai4snow-split-"));
  try {
    mkdirSync(path.join(base, "test"));
    const part = (name, body) => writeFileSync(path.join(base, "test", name), `import { test } from "node:test";\n${body}\n`);
    // "eight" twice in one part is the file's own (FIX-222); "nine", in two parts, is a row of a table they share, and "ten"
    // a row of a table that a-2 alone runs.
    part(
      "a.test.js",
      'test("one", () => {});\ntest("two", () => {});\ntest("eight", () => {});\ntest("eight", () => {});\ntest("nine", () => {});\ntest("ten", () => {});',
    );
    part(
      "a-2.test.js",
      'test("two", () => {});\ntest.skip("three", () => {});\ntest("four", { todo: true });\ntest("seven a", () => {});\ntest("seven b", () => {});\ntest("nine", () => {});\ntest("ten", () => {});',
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
    const rows = new Map([
      ["nine", new Set(["test/a.test.js", "test/a-2.test.js"])],
      ["ten", new Set(["test/a-2.test.js"])],
    ]);
    assert.deepEqual(splitFindings(splits, base, rows), [
      'test/a.test.js: "ten" is a row of a table that test/a-2.test.js run',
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

test("the table check finds a row that runs too often or not at all, a skipped row and a part that runs none; a row the table holds twice runs twice (FIX-222)", async () => {
  const base = mkdtempSync(path.join(tmpdir(), "ai4snow-split-"));
  try {
    mkdirSync(path.join(base, "test"));
    const part = (name, body) => writeFileSync(path.join(base, "test", name), `import { test } from "node:test";\n${body}\n`);
    part("t-1.test.js", 'test("row a", () => {});\ntest("row b", () => {});\ntest("row b", () => {});\ntest("row r", () => {});\ntest("other", () => {});');
    part("t-2.test.js", 'test.skip("row c", () => {});\ntest("row r", () => {});');
    part("t-3.test.js", 'test("other", () => {});');
    const tables = {
      "a table": {
        parts: ["test/t-1.test.js", "test/t-2.test.js", "test/t-3.test.js"],
        titles: async () => ["row a", "row b", "row c", "row d", "row r", "row r"],
      },
    };
    assert.deepEqual(await tableFindings(tables, base), [
      'test/t-2.test.js: the row "row c" is skip',
      "test/t-3.test.js: runs no row of a table",
      'a table: "row b" runs 2 times, not 1',
      'a table: "row d" runs 0 times, not 1',
    ]);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
