#!/usr/bin/env node
// The test run of `npm run check` (B-102): every offline test under Node's built-in V8 coverage
// (`node --test --experimental-test-coverage`), then the line-coverage gate on the compiled
// sources (build/**/*.js, one file per src/**/*.ts). Exits 1 when a test fails, when coverage is
// below a threshold, or when a source file is loaded by no test (Node only sees loaded modules).
// On the floor leg the ratchet holds too: 95 % lines, 85 % branches and the records per file (B-130, scripts/coverage-ratchet.mjs).
// The analyzer's bundle is not counted, as its modules are (FIX-160, scripts/coverage-lines.mjs).
// Node writes the report from the coverage of every process, joined first into that of one (CHORE-019, scripts/coverage-join.mjs):
// its own joining gives other figures for the same code when the files are listed in another order.
// A run that left no coverage data fails as that, not as a threshold (CHORE-008): no data is never coverage that passed.
// It also prints the slowest test files (FIX-209), which do not fail it.
// Spawned without a shell, so the glob and the reporter paths need no quoting on any OS.
//
//   node scripts/coverage.mjs                 the whole run and the gate, as in `npm run check`; no variable makes it less
//   node scripts/coverage.mjs shard           one shard of the run (TEST_SHARD, through npm run test:coverage:shard): it
//                                             leaves its V8 coverage and its record in coverage/ and judges no threshold (CHORE-016)
//   node scripts/coverage.mjs merge <folder>  the gate over the coverage of every shard (scripts/ci-shards.mjs). Node makes one
//                                             report of all of it: lcov reports cannot be joined, as Node numbers the
//                                             branches of each on their own
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  COVERAGE,
  COVERAGE_SHARDS,
  PRELOAD,
  ShardError,
  TEST_ARGS,
  collectCoverage,
  ranFiles,
  readReports,
  shardOf,
  shareProblems,
  testFiles,
  writeRecord,
} from "./ci-shards.mjs";
import { lineCounts } from "./coverage-lines.mjs";
import { nodeFloor, onFloorLeg, ratchet } from "./coverage-ratchet.mjs";

const OVERALL_LINES = 80;
const FILE_LINES = { "src/protocol.ts": 90, "src/page.ts": 90, "src/runner.ts": 90, "src/config.ts": 90 };
const LCOV = path.join("coverage", "lcov.info");
const TIMES = path.join("coverage", "file-times.json");
// A test file should take less than this on every leg (FIX-151, FIX-209). --test-timeout gives each test 300 s (CHORE-009; it was 180), and on
// Node 22 a whole test file too; on Node 24 and later a file has no limit of its own.
const FILE_SECONDS = 120;

/** The compiled sources, as the build left them. */
const built = readdirSync("build", { recursive: true })
  .map((name) => `build/${String(name).split(path.sep).join("/")}`)
  .filter((name) => name.endsWith(".js"));

function emptyFolder() {
  rmSync("coverage", { recursive: true, force: true });
  mkdirSync("coverage");
}

/** Runs Node's test runner under coverage: the lcov report and the runner's exit code. */
function runNode(args, env = {}) {
  const excludes = ["test/**", "eval/**", "scripts/**", "vendor/**"].map((glob) => `--test-coverage-exclude=${glob}`);
  const reporters = ["--test-reporter=spec", "--test-reporter-destination=stdout", "--test-reporter=lcov", `--test-reporter-destination=${LCOV}`];
  const run = spawnSync(process.execPath, [...PRELOAD, "--experimental-test-coverage", ...excludes, ...reporters, ...args], {
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  if (run.error) throw run.error;
  return { lcov: existsSync(LCOV) ? readFileSync(LCOV, "utf8") : "", status: run.status === 0 ? 0 : run.status || 1 };
}

/** Runs the tests, or one shard of them. */
function runTests(shard, env) {
  emptyFolder();
  const times = ["--test-reporter=./scripts/test-file-times.mjs", `--test-reporter-destination=${TIMES}`];
  // Before the glob: Node takes what comes after it for more files, and would run them all.
  const run = runNode([...times, ...(shard ? [`--test-shard=${shard.index}/${shard.total}`] : []), ...TEST_ARGS], env);
  printTimes();
  return run;
}

/** Node's report of the coverage in `files` (collectCoverage), whatever their order and that of the processes in them. */
const report = (files) => runNode(["--test", "scripts/coverage-replay.mjs"], { COVERAGE_REPORTS: JSON.stringify(files) });

/** The time of each test file that the reporter wrote, slowest first; none when it wrote nothing readable. It decides nothing. */
function fileTimes() {
  try {
    return Object.entries(JSON.parse(readFileSync(TIMES, "utf8"))).sort(([, a], [, b]) => b - a);
  } catch {
    return [];
  }
}

function printTimes() {
  const times = fileTimes();
  console.log(`\nthe slowest test files (each should take under ${FILE_SECONDS} s; on Node 22 --test-timeout ends one at 300 s):`);
  for (const [file, ms] of times.filter(([, ms], i) => i < 8 || ms >= FILE_SECONDS * 1000)) {
    console.log(`  ${ms >= FILE_SECONDS * 1000 ? "over" : "ok  "} ${(ms / 1000).toFixed(1).padStart(6)} s  ${file}`);
  }
  if (times.length === 0) console.log("  no file times were recorded");
}

/** The counts of a report, or null, with the reason printed, when it has none. */
function measure(lcov) {
  const counts = lineCounts(lcov, built);
  // The bundle's lines are not in the total, so a report that holds only them is missing data too.
  if (counts.total.found > 0) return counts;
  console.error(
    `\ncoverage gate failed: the coverage data is missing. ${LCOV} has no line of a compiled source, so no threshold was checked.\n` +
      '  Node\'s own reason, if it gave one, is above ("Could not report code coverage"). What to do: CONTRIBUTING.md, "Missing coverage data".',
  );
  return null;
}

/** The gate over the report of every test, from one run or merged: prints each threshold and returns the failures. */
function judge({ covered, total, unloaded }) {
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
  return failures;
}

/** Judges `lcov` and returns the exit code; `status` is the tests' own. */
function gate(lcov, status) {
  const counts = measure(lcov);
  if (!counts) return status || 1;
  const failures = [...judge(counts), ...ratchet(counts, { passed: status === 0 })];
  if (failures.length > 0) console.error(`coverage gate failed:\n  ${failures.join("\n  ")}`);
  return status || (failures.length > 0 ? 1 : 0);
}

function wholeRun() {
  const raw = mkdtempSync(path.join(os.tmpdir(), "ai4snow-v8-"));
  try {
    const tests = runTests(undefined, { NODE_V8_COVERAGE: raw });
    if (!measure(tests.lcov)) return tests.status || 1;
    collectCoverage(raw, raw);
    const { lcov, status } = report([path.join(raw, COVERAGE)]);
    return gate(lcov, tests.status || status);
  } finally {
    rmSync(raw, { recursive: true, force: true });
  }
}

function shardRun() {
  const shard = shardOf();
  delete process.env.TEST_SHARD; // this run's, never a nested one's
  const raw = mkdtempSync(path.join(os.tmpdir(), "ai4snow-v8-"));
  try {
    // Node reports from a folder of its own and then moves the processes' files here.
    const { lcov, status } = runTests(shard, { NODE_V8_COVERAGE: raw });
    if (!measure(lcov)) return status || 1;
    const files = ranFiles(TIMES);
    const all = testFiles();
    const coverage = collectCoverage(raw, "coverage");
    const problems = shareProblems(files, all, shard);
    if (coverage.processes === 0) problems.push("Node left no coverage of its processes");
    writeRecord("coverage", { shard, passed: status === 0 && problems.length === 0, files, coverage });
    const name = `coverage shard ${shard.index}/${shard.total}`;
    console.log(`\n${name}: ${files.length} of ${all.length} test files ran; the merge of all shards holds the thresholds`);
    if (problems.length > 0) console.error(`${name} failed:\n  ${problems.join("\n  ")}`);
    return status || (problems.length > 0 ? 1 : 0);
  } finally {
    rmSync(raw, { recursive: true, force: true });
  }
}

function merge(folder) {
  // The ratchet passes over any other leg, so in CI a merge there would check less than the gate promises.
  if (process.env.CI && !onFloorLeg(nodeFloor())) {
    console.error(`coverage gate failed: in CI the merge runs on Linux with Node ${nodeFloor()}, where the ratchet (B-130) holds; nothing was checked.`);
    return 1;
  }
  const files = testFiles();
  const { reports, problems } = readReports(path.resolve(folder), { files });
  if (problems.length > 0) {
    console.error(`coverage gate failed: the shards' reports are not one whole run, so no threshold was checked.\n  ${problems.join("\n  ")}`);
    return 1;
  }
  console.log(`the reports of ${COVERAGE_SHARDS} shards: each of the ${files.length} test files ran in exactly one`);
  emptyFolder();
  const { lcov, status } = report(reports);
  return gate(lcov, status);
}

const [mode, ...rest] = process.argv.slice(2);
try {
  if (mode === undefined) process.exitCode = wholeRun();
  else if (mode === "shard" && rest.length === 0) process.exitCode = shardRun();
  else if (mode === "merge" && rest.length === 1) process.exitCode = merge(rest[0]);
  else throw new ShardError("usage: node scripts/coverage.mjs [shard | merge <folder>]");
} catch (error) {
  if (!(error instanceof ShardError)) throw error;
  console.error(`coverage: ${error.message}`);
  process.exitCode = 2;
}
