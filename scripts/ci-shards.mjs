#!/usr/bin/env node
// CI's shards (CHORE-016; OD-79, E19-Q8). .github/workflows/ci.yml runs the coverage run on COVERAGE_SHARDS runners and
// each Windows and Linux leg of the offline tests on TEST_SHARDS, split by the test runner's own --test-shard. The plan
// (scripts/ci-tier.mjs) makes the matrices from the two numbers here, and the merge (`node scripts/coverage.mjs merge`) asks for
// as many reports, so a matrix that is changed alone fails.
//
// A shard is never green on less than its share: after the run it compares the test files that Node reported with the ones
// its number stands for. A coverage shard also leaves the V8 coverage of its processes (coverage/v8.jsonl) and a record of it
// (coverage/shard.json): its number, the commit, the workflow run, the Node version, the compiled code, the files it ran and
// the coverage's hash. readReports takes the reports only when all of that agrees and every test file ran in exactly one shard.
//
//   npm run test:shard    build, then one shard of the offline tests; TEST_SHARD is "<index>/<total>"
//
// The number comes from the environment, since PowerShell takes the `--` that npm needs before a script's arguments, and
// only the two scripts of the shards read it, so `npm run check` is always whole. They refuse to run outside npm, where
// test/pack.test.js skips itself.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, closeSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const COVERAGE_SHARDS = 3;
export const TEST_SHARDS = 2;
/** What the offline tests run with, here, in scripts/coverage.mjs and in package.json's test:unit and test:story together (B-159): the
 * preload, and the files with the time limit. A shard and the coverage run keep the story tests. A hanging test fails instead of stalling the gate (B-256); slow tests set their own. */
export const PRELOAD = ["--import", "./test/support/no-network.mjs"];
export const TEST_ARGS = ["--test", "--test-timeout=300000", "test/**/*.test.js"];
/** A coverage shard's artifact in ci.yml, and its folder where the merge reads it. */
export const reportName = (index) => `coverage-shard-${index}`;
export const RECORD = "shard.json";
export const COVERAGE = "v8.jsonl";

const posix = (file) => file.split(path.sep).join("/");
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

export class ShardError extends Error {}

/** "2/3" as { index: 2, total: 3 }; anything else throws. */
export function parseShard(text) {
  const [, index, total] = (/^([1-9]\d{0,2})\/([1-9]\d{0,2})$/.exec(text ?? "") ?? []).map(Number);
  if (!(index <= total)) throw new ShardError(`TEST_SHARD must be "<index>/<total>", such as 1/3: ${JSON.stringify(text ?? null)}`);
  return { index, total };
}

/** The shard this process was started for. */
export function shardOf(env = process.env) {
  if (!env.npm_execpath) throw new ShardError("run a shard through npm: test/pack.test.js skips itself without it");
  return parseShard(env.TEST_SHARD);
}

/** Every file the glob of TEST_ARGS matches, in the order the test runner deals them out: sorted by the system's own path. */
export function testFiles(root = ".") {
  return readdirSync(path.join(root, "test"), { recursive: true })
    .map((name) => path.join("test", String(name)))
    .filter((file) => file.endsWith(".test.js") && !file.split(path.sep).includes("node_modules"))
    .sort()
    .map(posix);
}

/** The files --test-shard gives one shard: every `total`-th, from the `index`-th on. */
export const shareOf = (files, { index, total }) => files.filter((_, i) => i % total === index - 1);

/** What is wrong with the files a shard ran, by the reporter of scripts/test-file-times.mjs; empty when they are its share. */
export function shareProblems(ran, files, shard) {
  const share = shareOf(files, shard);
  if (share.length === 0) return ["it has no test file"];
  return [
    ...share.filter((file) => !ran.includes(file)).map((file) => `${file} did not run`),
    ...ran.filter((file) => !share.includes(file)).map((file) => `${file} is not one of its files`),
  ];
}

/** The files a run reported, from the reporter's file; none when it wrote nothing readable. */
export function ranFiles(timesFile) {
  try {
    return Object.keys(JSON.parse(readFileSync(timesFile, "utf8"))).sort();
  } catch {
    return [];
  }
}

/** What must be the same in every shard and in the merge: the commit, the workflow run, Node, the system and the compiled code, which the report's line numbers are of. */
export function identity({ root = ".", env = process.env } = {}) {
  const build = createHash("sha256");
  for (const name of readdirSync(path.join(root, "build"), { recursive: true }).map(String).map(posix).sort()) {
    if (name.endsWith(".js")) build.update(`${name}\0${sha256(readFileSync(path.join(root, "build", name)))}\n`);
  }
  return {
    commit: env.GITHUB_SHA || execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
    run: env.GITHUB_RUN_ID || "local",
    node: process.versions.node,
    platform: process.platform,
    build: build.digest("hex"),
  };
}

/**
 * Writes the coverage of the compiled code from Node's coverage files in `raw` into `dir`, a line for each process, and says what
 * it wrote. The files hold every script a process ran, with source maps: this is about a fifth of them. One that does not parse
 * throws; Node has then given no report either, and the shard has failed.
 */
export function collectCoverage(raw, dir, { root = "." } = {}) {
  const build = `${pathToFileURL(path.resolve(root, "build")).href}/`;
  const file = path.join(dir, COVERAGE);
  const hash = createHash("sha256");
  let bytes = 0;
  let processes = 0;
  writeFileSync(file, "");
  for (const name of readdirSync(raw).sort()) {
    if (!name.endsWith(".json")) continue;
    const result = JSON.parse(readFileSync(path.join(raw, name), "utf8")).result.filter(({ url }) => url.startsWith(build));
    if (result.length === 0) continue;
    const line = Buffer.from(`${JSON.stringify({ result })}\n`);
    appendFileSync(file, line);
    hash.update(line);
    bytes += line.length;
    processes++;
  }
  return { processes, bytes, sha256: hash.digest("hex") };
}

/** The size and hash of a file, read in parts: a shard's coverage can be longer than a string. */
function digest(file) {
  const fd = openSync(file, "r");
  try {
    const hash = createHash("sha256");
    const part = Buffer.alloc(1024 * 1024);
    let bytes = 0;
    for (let read; (read = readSync(fd, part)) > 0; bytes += read) hash.update(part.subarray(0, read));
    return { bytes, sha256: hash.digest("hex") };
  } finally {
    closeSync(fd);
  }
}

/** Writes a coverage shard's record, last of all: coverage without one is no report. `coverage` is what collectCoverage said. */
export function writeRecord(dir, { shard, passed, files, coverage, is = identity() }) {
  writeFileSync(path.join(dir, RECORD), `${JSON.stringify({ shard: `${shard.index}/${shard.total}`, ...is, passed, files, coverage }, null, 1)}\n`);
}

/**
 * The reports of all `total` coverage shards in `dir`, one folder each: { reports, problems }. `reports` are their coverage
 * files. Any problem (a report missing, cut short, of another commit or run, a file in no shard or in two) means that there is
 * nothing to judge.
 */
export function readReports(dir, { total = COVERAGE_SHARDS, files = testFiles(), is = identity() } = {}) {
  const problems = [];
  const reports = [];
  const shards = Array.from({ length: total }, (_, i) => i + 1);
  let found = [];
  try {
    found = readdirSync(dir);
  } catch (error) {
    problems.push(`the folder of the reports cannot be read (${error.code})`);
  }
  for (const name of found.filter((entry) => !shards.some((index) => entry === reportName(index)))) problems.push(`${name}: not a report of ${total} shards`);
  const ranIn = new Map(files.map((file) => [file, []]));
  for (const index of shards) {
    const fail = (why) => problems.push(`shard ${index}/${total}: ${why}`);
    const file = path.join(dir, reportName(index), COVERAGE);
    let record;
    let coverage;
    try {
      record = JSON.parse(readFileSync(path.join(dir, reportName(index), RECORD), "utf8"));
      coverage = digest(file);
    } catch (error) {
      fail(error.code === "ENOENT" ? "its report is missing" : `its report cannot be read (${error.code ?? error.name})`);
      continue;
    }
    if (record?.shard !== `${index}/${total}`) fail(`its report is of shard ${JSON.stringify(record?.shard)}`);
    for (const key of Object.keys(is)) if (record?.[key] !== is[key]) fail(`its ${key} is ${JSON.stringify(record?.[key])}, not ${JSON.stringify(is[key])}`);
    if (record?.passed !== true) fail("its tests did not pass");
    if (record?.coverage?.bytes !== coverage.bytes || record.coverage.sha256 !== coverage.sha256) fail("its coverage is not what it wrote");
    else if (coverage.bytes === 0) fail("it has no coverage");
    for (const name of Array.isArray(record?.files) ? record.files : []) {
      if (ranIn.has(name)) ranIn.get(name).push(index);
      else fail(`it ran ${name}, which is not a test file here`);
    }
    reports.push(file);
  }
  for (const [file, ran] of ranIn) {
    if (ran.length !== 1) problems.push(`${file}: ${ran.length === 0 ? "ran in no shard" : `ran in shards ${ran.join(" and ")}`}`);
  }
  if (files.length === 0) problems.push("there is no test file");
  return { reports, problems };
}

/** One shard of the offline tests, the files of `npm run test:unit` and `npm run test:story`. Returns the exit code. */
function runTests() {
  const shard = shardOf();
  delete process.env.TEST_SHARD; // this run's, never a nested one's
  const dir = mkdtempSync(path.join(os.tmpdir(), "ai4snow-shard-"));
  const times = path.join(dir, "file-times.json");
  try {
    const reporters = ["--test-reporter=spec", "--test-reporter-destination=stdout"];
    reporters.push("--test-reporter=./scripts/test-file-times.mjs", `--test-reporter-destination=${times}`);
    const [test, ...rest] = TEST_ARGS;
    const args = [...PRELOAD, ...reporters, test, `--test-shard=${shard.index}/${shard.total}`, ...rest];
    const run = spawnSync(process.execPath, args, { stdio: "inherit" });
    if (run.error) throw run.error;
    const files = testFiles();
    const ran = ranFiles(times);
    const problems = shareProblems(ran, files, shard);
    console.log(`\nshard ${shard.index}/${shard.total}: ${ran.length} of ${files.length} test files ran`);
    if (problems.length > 0) console.error(`shard ${shard.index}/${shard.total} failed:\n  ${problems.join("\n  ")}`);
    return run.status !== 0 ? run.status || 1 : problems.length > 0 ? 1 : 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3 || process.argv[2] !== "test") throw new ShardError("usage: node scripts/ci-shards.mjs test (through npm run test:shard)");
    process.exitCode = runTests();
  } catch (error) {
    if (!(error instanceof ShardError)) throw error;
    console.error(`ci-shards: ${error.message}`);
    process.exitCode = 2;
  }
}
