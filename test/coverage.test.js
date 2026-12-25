// The coverage gate (scripts/coverage.mjs, CHORE-008): a run whose coverage data is lost fails as that, a run below a threshold
// as the threshold's. Each case runs the script itself, in a small project of its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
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
  for (const file of ["ci-shards", "coverage", "coverage-join", "coverage-lines", "coverage-ratchet", "coverage-replay", "review-gate", "test-file-times"])
    cpSync(path.join(root, "scripts", `${file}.mjs`), path.join(cwd, "scripts", `${file}.mjs`));
  writeFileSync(path.join(cwd, "test/support/no-network.mjs"), "");
  if (blank || removed) {
    // Loaded into the gate's own process: each report of Node's is damaged before the gate reads it, the one of the tests' run and
    // the one of the joined coverage (CHORE-019).
    const lose = removed
      ? "rmSync(LCOV);"
      : `const records = readFileSync(LCOV, "utf8").split("end_of_record");
  writeFileSync(LCOV, records.map((r) => (/\\b(?:${blank.join("|")})\\.js$/m.test(r) ? r.replace(/^DA:.*\\n/gm, "") : r)).join("end_of_record"));`;
    writeFileSync(
      path.join(cwd, "scripts/lose.mjs"),
      `import childProcess from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const LCOV = "coverage/lcov.info";
const { spawnSync } = childProcess;
childProcess.spawnSync = (command, args, options) => {
  const run = spawnSync(command, args, options);
  if (args.includes("--experimental-test-coverage")) {
    ${lose}
  }
  return run;
};
syncBuiltinESMExports();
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
  const args = [...(blank || removed ? ["--import", "./scripts/lose.mjs"] : []), "scripts/coverage.mjs"];
  const { status, stdout, stderr } = spawnSync(process.execPath, args, { cwd, env: { ...env, CI: floor ? "true" : "" }, encoding: "utf8" });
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
