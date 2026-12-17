#!/usr/bin/env node
// The test run of `npm run check` (B-102): every offline test under Node's built-in V8 coverage
// (`node --test --experimental-test-coverage`), then the line-coverage gate on the compiled
// sources (build/**/*.js, one file per src/**/*.ts). Exits 1 when a test fails, when coverage is
// below a threshold, or when a source file is loaded by no test (Node only sees loaded modules).
// It also prints the slowest test files (FIX-209), which do not fail it.
// Spawned without a shell, so the glob and the reporter paths need no quoting on any OS.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";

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

const toSource = (file) => file.replace(/^build\//, "src/").replace(/\.js$/, ".ts");
const covered = new Map();
let current = null;
for (const line of readFileSync(LCOV, "utf8").split(/\r?\n/)) {
  if (line.startsWith("SF:")) {
    const rel = path.relative(process.cwd(), line.slice(3)).split(path.sep).join("/");
    current = rel.startsWith("build/") && rel.endsWith(".js") ? { found: 0, hit: 0 } : null;
    if (current) covered.set(toSource(rel), current);
  } else if (current && line.startsWith("DA:")) {
    current.found++;
    if (Number(line.split(",")[1]) > 0) current.hit++;
  }
}

const failures = readdirSync("build", { recursive: true })
  .map((name) => `build/${String(name).split(path.sep).join("/")}`)
  .filter((name) => name.endsWith(".js"))
  .map(toSource)
  .filter((file) => !covered.has(file))
  .map((file) => `${file}: loaded by no test`);
const pct = ({ found, hit }) => (found === 0 ? 100 : (hit / found) * 100);
const total = { found: 0, hit: 0 };
for (const counts of covered.values()) {
  total.found += counts.found;
  total.hit += counts.hit;
}
const rows = [
  [`src/ overall (${covered.size} files)`, total, OVERALL_LINES],
  ...Object.entries(FILE_LINES).map(([file, min]) => [file, covered.get(file), min]),
];
console.log("\nline coverage of the compiled sources (B-102 thresholds):");
for (const [label, counts, min] of rows) {
  if (!counts) {
    failures.push(`${label}: no coverage data`);
    continue;
  }
  const value = pct(counts);
  console.log(`  ${value >= min ? "ok  " : "FAIL"} ${value.toFixed(2).padStart(6)} % (min ${min} %)  ${label}`);
  if (value < min) failures.push(`${label}: lines ${value.toFixed(2)} % < ${min} %`);
}
if (failures.length > 0) console.error(`coverage gate failed:\n  ${failures.join("\n  ")}`);
process.exit(run.status !== 0 ? run.status || 1 : failures.length > 0 ? 1 : 0);
