// The coverage gate (scripts/coverage.mjs, CHORE-008): a run whose coverage data is lost fails as that, a run below a threshold
// as the threshold's. Each case runs the script itself, in a small project of its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import "./support/no-child-coverage.mjs";
import { tempDir } from "./support/tmp.mjs";

const root = path.resolve(import.meta.dirname, "..");
const FLOORS = ["protocol", "page", "runner", "config"];
/** A compiled source whose test runs all of it but the `unused` functions' one line each. */
const source = (unused) =>
  ["export function used() {", "  return 1;", "}", ...Array.from({ length: unused }, (_, i) => `export const unused${i} = () => {\n  return ${i};\n};`)].join(
    "\n",
  ) + "\n";

/**
 * Runs the script in a project of the four sources that have a floor of their own, `other`, and the analyzer's bundle (FIX-160), the
 * only one that loads page.js; `blank`: the sources whose lines the report loses; `removed`: it loses the
 * whole file; `extra`: lines added to its test; `floor`: the running Node is the floor, so on Linux the ratchet (B-130) holds in CI,
 * with a record of 100 % for `other` alone.
 */
function gate({ unused = {}, blank, removed = false, extra = "", floor = false } = {}) {
  const cwd = tempDir("ai4snow-coverage-");
  for (const dir of ["build", "scripts", "test/support"]) mkdirSync(path.join(cwd, dir), { recursive: true });
  writeFileSync(
    path.join(cwd, "package.json"),
    `{ "type": "module", "engines": { "node": ">=${floor ? process.versions.node.replace(/\.\d+$/, "") : "0.0"}" } }\n`,
  );
  if (floor) {
    mkdirSync(path.join(cwd, "docs/review-records"), { recursive: true });
    cpSync(path.join(root, "docs/review-records/review-paths.txt"), path.join(cwd, "docs/review-records/review-paths.txt"));
    const floors = { node: process.versions.node, date: "2026-12-24", files: { "src/other.ts": { lines: 100, branches: 100 } } };
    writeFileSync(path.join(cwd, "scripts/coverage-floors.json"), JSON.stringify(floors));
  }
  for (const file of ["coverage.mjs", "coverage-lines.mjs", "coverage-ratchet.mjs", "review-gate.mjs", "test-file-times.mjs"])
    cpSync(path.join(root, "scripts", file), path.join(cwd, "scripts", file));
  writeFileSync(path.join(cwd, "test/support/no-network.mjs"), "");
  if (blank || removed) {
    // The runner's own process loads this reporter, so its exit is after the report is written; a test may run before the file exists.
    const lose = removed
      ? 'rmSync("coverage/lcov.info");'
      : `const records = readFileSync("coverage/lcov.info", "utf8").split("end_of_record");
  writeFileSync("coverage/lcov.info", records.map((r) => (/\\b(?:${blank.join("|")})\\.js$/m.test(r) ? r.replace(/^DA:.*\\n/gm, "") : r)).join("end_of_record"));`;
    writeFileSync(
      path.join(cwd, "scripts/test-file-times.mjs"),
      `import { readFileSync, rmSync, writeFileSync } from "node:fs";
process.on("exit", () => {
  ${lose}
});
export default async function* (source) {
  for await (const _ of source);
}
`,
    );
  }
  const names = [...FLOORS, "other"];
  for (const name of names) writeFileSync(path.join(cwd, "build", `${name}.js`), source(unused[name] ?? 0));
  writeFileSync(path.join(cwd, "build", "analyzer.js"), 'import { used as page } from "./page.js";\nexport function used() {\n  return page();\n}\n');
  const loaded = [...names.filter((name) => name !== "page"), "analyzer"];
  writeFileSync(
    path.join(cwd, "test/all.test.js"),
    `import { test } from "node:test";
import { writeFileSync } from "node:fs";
${loaded.map((name) => `import * as ${name} from "../build/${name}.js";`).join("\n")}
test("all", () => {
  for (const { used } of [${loaded.join(", ")}]) used();
  ${extra}
});
`,
  );
  // A run of its own, not a part of the test run and the coverage around it. NODE_V8_COVERAGE must be gone from this process
  // (no-child-coverage.mjs): Node hands it on even to an explicit environment, and the damaged file would then reach the outer run.
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
  const { status, stdout, stderr } = spawnSync(process.execPath, ["scripts/coverage.mjs"], { cwd, env: { ...env, CI: floor ? "true" : "" }, encoding: "utf8" });
  return { status, stdout, stderr };
}

const MISSING = /coverage gate failed: the coverage data is missing\./;
const THRESHOLD = /lines \d+\.\d\d % < \d+ %/;

test("CHORE-008: the coverage gate passes when every threshold is met", () => {
  const { status, stdout, stderr } = gate();
  assert.equal(status, 0, stdout + stderr);
  assert.match(stdout, /ok {3}100\.00 % \(min 80 %\) {2}src\/ overall \(5 files\)/, "the bundle is not counted");
  assert.match(stdout, /ok {3}100\.00 % \(min 90 %\) {2}src\/page\.ts/, "a source that only the bundle loads has its own lines");
  assert.doesNotMatch(stderr, /coverage gate failed/);
});

// Node reads every file in the run's coverage folder; the tests' processes share it.
for (const [what, left] of [
  ["an empty file", ""],
  ["a file cut short", '{"result":[{"scriptId":"1","url":"file:///a'],
]) {
  test(`CHORE-008: ${what} that a killed process left loses the run's coverage: the gate fails with the missing data's reason, not a threshold's`, () => {
    const { status, stdout, stderr } = gate({
      extra: `writeFileSync(process.env.NODE_V8_COVERAGE + "/coverage-1-1700000000000-0.json", ${JSON.stringify(left)});`,
    });
    assert.match(stdout, /pass 1\n/, "the test itself passed");
    assert.match(stdout, /Could not report code coverage/);
    assert.equal(status, 1);
    assert.match(stderr, MISSING);
    assert.doesNotMatch(stderr, THRESHOLD);
    assert.doesNotMatch(stderr, /loaded by no test/);
    assert.doesNotMatch(stdout, /100\.00 %/, "no share of nothing is printed as passed");
  });
}

test("CHORE-008: a run whose coverage report was removed fails with the missing data's reason", () => {
  const { status, stdout, stderr } = gate({ removed: true });
  assert.match(stdout, /pass 1\n/, "the test itself passed");
  assert.equal(status, 1);
  assert.match(stderr, MISSING);
  assert.doesNotMatch(stderr, THRESHOLD);
});

test("CHORE-008: a report with lines of the analyzer's bundle alone fails with the missing data's reason", () => {
  const { status, stdout, stderr } = gate({ blank: [...FLOORS, "other"] });
  assert.match(stdout, /pass 1\n/, "the test itself passed");
  assert.equal(status, 1);
  assert.match(stderr, MISSING);
  assert.doesNotMatch(stdout, /100\.00 %/, "no share of the bundle is printed as passed");
});

test("CHORE-008: coverage below the overall threshold, or below one file's, fails with that threshold's reason", () => {
  const overall = gate({ unused: { other: 40 } });
  assert.equal(overall.status, 1);
  assert.match(overall.stderr, /coverage gate failed:\n {2}src\/ overall \(5 files\): lines \d+\.\d\d % < 80 %\n$/);
  assert.doesNotMatch(overall.stderr, MISSING);
  const one = gate({ unused: { page: 2 } });
  assert.equal(one.status, 1);
  assert.match(one.stderr, /coverage gate failed:\n {2}src\/page\.ts: lines \d+\.\d\d % < 90 %\n$/);
  assert.doesNotMatch(one.stderr, MISSING);
});

test("CHORE-008: a file with a floor of its own that has no line in the report fails, never as a share of nothing", () => {
  const { status, stdout, stderr } = gate({ blank: ["page"] });
  assert.equal(status, 1, stdout);
  assert.match(stderr, /coverage gate failed:\n {2}src\/page\.ts: no coverage data\n$/);
  assert.doesNotMatch(stderr, MISSING);
});

test(
  "B-130: on the floor leg the gate fails on the ratchet's failures, and a run with a failed test leaves no data for records",
  { skip: process.platform !== "linux" },
  () => {
    const passed = gate({ floor: true, unused: { other: 2 } });
    assert.equal(passed.status, 1, passed.stdout + passed.stderr);
    assert.match(passed.stderr, /src\/other\.ts: lines \d+(?:\.\d+)? % is more than 1 below its record 100 %/);
    assert.match(passed.stdout, /^coverage-measured: \{/m);
    const failed = gate({ floor: true, extra: 'throw new Error("fails");' });
    assert.equal(failed.status, 1);
    assert.match(failed.stdout, /measured over src\//);
    assert.doesNotMatch(failed.stdout, /coverage-measured/);
  },
);

test("CHORE-008: every test file that runs eval drivers starts its processes without coverage", () => {
  const read = (file) => readFileSync(path.join(root, "test", file), "utf8");
  const files = readdirSync(path.join(root, "test"), { recursive: true }).filter((file) => /\.m?js$/.test(file));
  // eval/run.mjs only when one of its functions that run tasks is taken; the rest of it reads and grades.
  const drivers = /\b(?:from|import)[\s(]*"[./]*\/eval\/(?:drivers\/(?:index|process)|lib\/person)\.mjs"/;
  const runs = /\bimport\s*(?:\{[^}]*\b(?:main|runAll|runTask)\b[^}]*\}|\*[^"]*)\s*from\s*"[./]*\/eval\/run\.mjs"|\bimport\("[./]*\/eval\/run\.mjs"/;
  const users = files.filter((file) => drivers.test(read(file)) || runs.test(read(file)));
  assert.ok(users.length >= 5, users.join(", "));
  const without = /^import (?:.* from )?"\.{1,2}\/(?:support\/)?(?:no-child-coverage|eval-drivers|dry-run)\.mjs";$/m;
  assert.deepEqual(
    users.filter((file) => !without.test(read(file))),
    [],
    "import test/support/no-child-coverage.mjs there",
  );
});
