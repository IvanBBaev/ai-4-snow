#!/usr/bin/env node
// The test run of `npm run check` (B-102): every offline test under Node's built-in V8 coverage
// (`node --test --experimental-test-coverage`), then the line-coverage gate on the compiled
// sources (build/**/*.js, one file per src/**/*.ts). Exits 1 when a test fails, when coverage is
// below a threshold, or when a source file is loaded by no test (Node only sees loaded modules).
// On the floor leg the ratchet holds too: 95 % lines, 85 % branches and the records per file (B-130, scripts/coverage-ratchet.mjs).
// The analyzer's bundle is not counted, as its modules are (FIX-160, scripts/coverage-lines.mjs).
// A run that left no coverage data fails as that, not as a threshold (CHORE-008): no data is never coverage that passed.
// It also prints the slowest test files (FIX-209), which do not fail it.
// Spawned without a shell, so the glob and the reporter paths need no quoting on any OS.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { lineCounts } from "./coverage-lines.mjs";
import { ratchet } from "./coverage-ratchet.mjs";

const OVERALL_LINES = 80;
const FILE_LINES = { "src/protocol.ts": 90, "src/page.ts": 90, "src/runner.ts": 90, "src/config.ts": 90 };
const LCOV = path.join("coverage", "lcov.info");
const TIMES = path.join("coverage", "file-times.json");
// A test file should take less than this on every leg (FIX-151, FIX-209). --test-timeout gives each test 300 s (CHORE-009; it was 180), and on
// Node 22 a whole test file too; on Node 24 and later a file has no limit of its own.
const FILE_SECONDS = 120;

rmSync("coverage", { recursive: true, force: true });
mkdirSync("coverage");
const excludes = ["test/**", "eval/**", "scripts/**", "vendor/**"].map((glob) => `--test-coverage-exclude=${glob}`);
const run = spawnSync(
  process.execPath,
  [
    "--import",
    "./test/support/no-network.mjs",
    "--experimental-test-coverage",
    ...excludes,
    "--test-reporter=spec",
    "--test-reporter-destination=stdout",
    "--test-reporter=lcov",
    `--test-reporter-destination=${LCOV}`,
    "--test-reporter=./scripts/test-file-times.mjs",
    `--test-reporter-destination=${TIMES}`,
    "--test",
    // A hanging test fails instead of stalling the gate (B-256); slow tests set their own.
    "--test-timeout=300000",
    "test/**/*.test.js",
  ],
  { stdio: "inherit" },
);
if (run.error) throw run.error;

/** The time of each test file that the reporter wrote, slowest first; none when it wrote nothing readable. It decides nothing. */
function fileTimes() {
  try {
    return Object.entries(JSON.parse(readFileSync(TIMES, "utf8"))).sort(([, a], [, b]) => b - a);
  } catch {
    return [];
  }
}
const times = fileTimes();
console.log(`\nthe slowest test files (each should take under ${FILE_SECONDS} s; on Node 22 --test-timeout ends one at 300 s):`);
for (const [file, ms] of times.filter(([, ms], i) => i < 8 || ms >= FILE_SECONDS * 1000)) {
  console.log(`  ${ms >= FILE_SECONDS * 1000 ? "over" : "ok  "} ${(ms / 1000).toFixed(1).padStart(6)} s  ${file}`);
}
if (times.length === 0) console.log("  no file times were recorded");

const built = readdirSync("build", { recursive: true })
  .map((name) => `build/${String(name).split(path.sep).join("/")}`)
  .filter((name) => name.endsWith(".js"));
const report = lineCounts(existsSync(LCOV) ? readFileSync(LCOV, "utf8") : "", built);
const { covered, total, unloaded } = report;
// The bundle's lines are not in the total, so a report that holds only them is missing data too.
if (total.found === 0) {
  console.error(
    `\ncoverage gate failed: the coverage data is missing. ${LCOV} has no line of a compiled source, so no threshold was checked.\n` +
      '  Node\'s own reason, if it gave one, is above ("Could not report code coverage"). What to do: CONTRIBUTING.md, "Missing coverage data".',
  );
  process.exit(run.status || 1);
}
const failures = unloaded.map((file) => `${file}: loaded by no test`);
const rows = [
  [`src/ overall (${covered.size} files)`, total, OVERALL_LINES],
  ...Object.entries(FILE_LINES).map(([file, min]) => [file, covered.get(file), min]),
];
console.log("\nline coverage of the compiled sources (B-102 thresholds):");
for (const [label, counts, min] of rows) {
  if (!counts || counts.found === 0) {
    failures.push(`${label}: no coverage data`);
    continue;
  }
  const value = (counts.hit / counts.found) * 100;
  console.log(`  ${value >= min ? "ok  " : "FAIL"} ${value.toFixed(2).padStart(6)} % (min ${min} %)  ${label}`);
  if (value < min) failures.push(`${label}: lines ${value.toFixed(2)} % < ${min} %`);
}
failures.push(...ratchet(report, { passed: run.status === 0 }));
if (failures.length > 0) console.error(`coverage gate failed:\n  ${failures.join("\n  ")}`);
process.exit(run.status !== 0 ? run.status || 1 : failures.length > 0 ? 1 : 0);
