// CI's shards (scripts/ci-shards.mjs, CHORE-016): each shard runs exactly its share of the test files, and the merge of the
// coverage shards (scripts/coverage.mjs merge) judges one whole run or fails. The scripts run in small projects of their own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import "./support/no-child-coverage.mjs";
import { tempDir } from "./support/tmp.mjs";
import { lineCounts } from "../scripts/coverage-lines.mjs";
import { calibrate, measured, raise } from "../scripts/coverage-ratchet.mjs";
import {
  COVERAGE_SHARDS,
  PRELOAD,
  TEST_ARGS,
  TEST_SHARDS,
  collectCoverage,
  parseShard,
  reportName,
  shardOf,
  shareOf,
  shareProblems,
  testFiles,
} from "../scripts/ci-shards.mjs";

const root = path.resolve(import.meta.dirname, "..");
const SCRIPTS = ["ci-shards", "coverage", "coverage-join", "coverage-lines", "coverage-ratchet", "coverage-replay", "review-gate", "test-file-times"];
const FLOOR = process.versions.node.replace(/\.\d+$/, "");

/** A project with these files, the scripts and an empty preload; its floor is no version that runs, unless the files say so. */
function project(files) {
  const cwd = tempDir("ai4snow-shards-");
  const all = { "package.json": '{ "type": "module", "engines": { "node": ">=0.0" } }\n', "test/support/no-network.mjs": "", ...files };
  for (const [file, text] of Object.entries(all)) {
    mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    writeFileSync(path.join(cwd, file), text);
  }
  mkdirSync(path.join(cwd, "scripts"), { recursive: true });
  for (const file of SCRIPTS) cpSync(path.join(root, "scripts", `${file}.mjs`), path.join(cwd, "scripts", `${file}.mjs`));
  return cwd;
}

/** One script there, as npm would start it in a workflow run of commit c1. A variable that is undefined is not set. */
function script(cwd, args, extra = {}) {
  const { NODE_TEST_CONTEXT: _context, TEST_SHARD: _shard, ...env } = process.env;
  Object.assign(env, { npm_execpath: "npm-cli.js", GITHUB_SHA: "c1", GITHUB_RUN_ID: "100", CI: "" }, extra);
  for (const name of Object.keys(env)) if (env[name] === undefined) delete env[name];
  const { status, stdout, stderr } = spawnSync(process.execPath, args, { cwd, env, encoding: "utf8" });
  return { status, stdout, stderr };
}

/** A test file that passes, and that would not see the shard's number, which is for the shard alone. */
const UNSEEN = 'if (process.env.TEST_SHARD !== undefined) throw new Error("TEST_SHARD");\n';
const PASSES = `import { test } from "node:test";\ntest("t", () => {});\n${UNSEEN}`;

test("a shard's number is <index>/<total>, and nothing else is taken for one or for the whole run", () => {
  assert.deepEqual(parseShard("2/3"), { index: 2, total: 3 });
  assert.deepEqual(parseShard("1/1"), { index: 1, total: 1 });
  for (const text of [undefined, "", "0/3", "4/3", "1", "1/", "/3", "1/3/3", " 1/3", "1/3\n", "a/3", "-1/3", "1.5/3", "01/3"])
    assert.throws(() => parseShard(text), /TEST_SHARD must be/, JSON.stringify(text));
  assert.throws(() => shardOf({ TEST_SHARD: "1/3" }), /run a shard through npm/, "test/pack.test.js would skip itself");
  assert.deepEqual(shardOf({ TEST_SHARD: "1/3", npm_execpath: "npm-cli.js" }), { index: 1, total: 3 });
});

test("every test file of the repository is in exactly one shard, of the coverage run and of a test leg", () => {
  const files = testFiles(root);
  assert.ok(files.length > 200 && files.includes("test/ci-shards.test.js") && files.includes("test/analyzer/bundle.test.js"), `${files.length} files`);
  assert.equal(new Set(files).size, files.length);
  for (const total of [COVERAGE_SHARDS, TEST_SHARDS]) {
    const shares = Array.from({ length: total }, (_, i) => shareOf(files, { index: i + 1, total }));
    assert.deepEqual(shares.flat().sort(), [...files].sort());
    const sizes = shares.map((share) => share.length);
    assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1, sizes.join(", "));
  }
});

test("a shard whose files are not its share is wrong: a file that did not run, one of another shard, none at all", () => {
  const files = ["test/a.test.js", "test/b.test.js", "test/c.test.js"];
  const first = { index: 1, total: 2 };
  assert.deepEqual(shareProblems(["test/a.test.js", "test/c.test.js"], files, first), []);
  assert.deepEqual(shareProblems(["test/a.test.js"], files, first), ["test/c.test.js did not run"]);
  assert.deepEqual(shareProblems(["test/a.test.js", "test/b.test.js", "test/c.test.js"], files, first), ["test/b.test.js is not one of its files"]);
  assert.deepEqual(shareProblems([], files, { index: 4, total: 4 }), ["it has no test file"]);
});

test("npm run test:shard runs what test:unit and test:story run together, and check stays whole", () => {
  const { scripts } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  const quoted = [...PRELOAD, ...TEST_ARGS].map((arg) => (arg.includes("*") ? `"${arg}"` : arg)).join(" ");
  // test/ci-tier.test.js holds that the two sets of files are apart and together the whole of TEST_ARGS (B-159).
  assert.equal(scripts["test:unit"], `npm run build && node ${quoted.replace('"test/**/*.test.js"', '"test/*.test.js" "test/!(story)/**/*.test.js"')}`);
  assert.equal(scripts["test:story"], `npm run build && node ${quoted.replace('"test/**/', '"test/story/**/')}`);
  assert.equal(scripts["test:shard"], "npm run build && node scripts/ci-shards.mjs test");
  assert.equal(scripts["test:coverage"], "npm run build && node scripts/coverage.mjs");
  assert.equal(scripts["test:coverage:shard"], "npm run build && node scripts/coverage.mjs shard");
  assert.equal(scripts.check, "npm run typecheck && npm run lint && npm run format:check && npm run test:coverage && npm run test:perf");
});

test("the runner deals the files out as shareOf does, in folders too, and a shard passes on its own files", () => {
  // Names that sort differently with another separator, or without the folder.
  const names = ["a", "sub/b", "sub-c", "sub.d", "sub0", "z", "Sub/e"];
  const cwd = project(Object.fromEntries(names.map((name) => [`test/${name}.test.js`, PASSES])));
  const files = testFiles(cwd);
  assert.equal(files.length, names.length);
  for (let index = 1; index <= 3; index++) {
    const { status, stdout, stderr } = script(cwd, ["scripts/ci-shards.mjs", "test"], { TEST_SHARD: `${index}/3` });
    assert.equal(status, 0, stdout + stderr);
    assert.match(stdout, new RegExp(`shard ${index}/3: ${shareOf(files, { index, total: 3 }).length} of ${names.length} test files ran`));
  }
});

test("a shard fails on a failed test, without its number, outside npm, without a file, and when the runner reports other files", () => {
  const cwd = project({ "test/a.test.js": PASSES, "test/b.test.js": PASSES.replace("{}", '{ throw new Error("planted"); }') });
  const run = (extra) => script(cwd, ["scripts/ci-shards.mjs", "test"], extra);
  assert.equal(run({ TEST_SHARD: "1/2" }).status, 0);
  assert.equal(run({ TEST_SHARD: "2/2" }).status, 1, "its test failed");
  assert.equal(run({ TEST_SHARD: "" }).status, 2, "as in a leg without a number");
  assert.equal(run({ TEST_SHARD: undefined }).status, 2);
  assert.equal(run({ TEST_SHARD: "1/2", npm_execpath: undefined }).status, 2);
  assert.equal(script(cwd, ["scripts/ci-shards.mjs"], { TEST_SHARD: "1/2" }).status, 2);
  const none = run({ TEST_SHARD: "3/3" });
  assert.equal(none.status, 1, "the runner itself passes on no file");
  assert.match(none.stderr, /shard 3\/3 failed:\n {2}it has no test file/);
  // A run that ended before it got to a file, as the reporter shows it.
  writeFileSync(
    path.join(cwd, "scripts/test-file-times.mjs"),
    'export default async function* (source) {\n  for await (const _ of source);\n  yield "{}";\n}\n',
  );
  const silent = run({ TEST_SHARD: "1/2" });
  assert.equal(silent.status, 1);
  assert.match(silent.stderr, /shard 1\/2 failed:\n {2}test\/a\.test\.js did not run/);
});

const fn = (name, lines) => `export function ${name}() {\n${"  Math.abs(1);\n".repeat(lines)}}\n`;
const uses = (...calls) =>
  `import { test } from "node:test";\n${calls.map(([file, name], i) => `import { ${name} as f${i} } from "../build/${file}.js";\n`).join("")}test("t", () => {\n${calls
    .map((_, i) => `  f${i}();\n`)
    .join("")}});\n`;
/** Shard 1 has the files a and d, shard 2 b, shard 3 c. protocol.js is loaded in shard 1 only, and split.js runs half in shard 2 and half in shard 3. */
const SHARDED = {
  ...Object.fromEntries(["protocol", "page", "runner", "config"].map((name) => [`build/${name}.js`, fn("used", 3)])),
  "build/split.js": fn("one", 40) + fn("two", 40),
  "test/a.test.js": uses(["protocol", "used"], ["page", "used"]),
  "test/b.test.js": uses(["split", "one"], ["runner", "used"], ["page", "used"]),
  "test/c.test.js": uses(["split", "two"], ["config", "used"], ["page", "used"]),
  "test/d.test.js": uses(["page", "used"]),
};

/** Runs the coverage shards of a project one after the other and collects their reports as the workflow does. */
function runShards(cwd, reports, shards = ["1/3", "2/3", "3/3"], extra = {}) {
  return shards.map((TEST_SHARD) => {
    const run = script(cwd, ["scripts/coverage.mjs", "shard"], { TEST_SHARD, ...extra });
    cpSync(path.join(cwd, "coverage"), path.join(reports, reportName(TEST_SHARD.split("/")[0])), { recursive: true, force: true });
    return run;
  });
}
const mergeOf = (cwd, reports, extra) => script(cwd, ["scripts/coverage.mjs", "merge", reports], extra);

test("the merge of all shards holds the thresholds over every source; a line hit in one shard is hit, and a source loaded in one is loaded", () => {
  const cwd = project(SHARDED);
  const reports = tempDir("ai4snow-reports-");
  for (const { status, stdout, stderr } of runShards(cwd, reports)) {
    assert.equal(status, 0, stdout + stderr);
    assert.doesNotMatch(stdout, /B-102 thresholds/, "a shard judges none");
  }
  const { status, stdout, stderr } = mergeOf(cwd, reports);
  assert.equal(status, 0, stdout + stderr);
  assert.match(stdout, /the reports of 3 shards: each of the 4 test files ran in exactly one\n/);
  assert.match(stdout, /ok {3}100\.00 % \(min 80 %\) {2}src\/ overall \(5 files\)/, "neither shard alone runs both halves of split.js");
  const whole = script(cwd, ["scripts/coverage.mjs"], { TEST_SHARD: "1/3" });
  assert.equal(whole.status, 0, whole.stderr);
  const table = (text) => text.slice(text.indexOf("\nline coverage of the compiled sources"));
  assert.equal(table(stdout), table(whole.stdout), "one unsharded run says the same, and TEST_SHARD does not make it less");
});

test("the merge fails on a threshold and on a source that no shard loads, as the whole run does", () => {
  const cwd = project({
    ...SHARDED,
    "build/split.js": SHARDED["build/split.js"] + fn("unused", 60),
    "build/lonely.js": fn("used", 3),
    "test/d.test.js": SHARDED["test/d.test.js"] + UNSEEN,
  });
  const reports = tempDir("ai4snow-reports-");
  for (const { status, stderr } of runShards(cwd, reports)) assert.equal(status, 0, stderr);
  const { status, stderr } = mergeOf(cwd, reports);
  assert.equal(status, 1);
  const failure = stderr.slice(stderr.indexOf("coverage gate failed:")); // after a warning of Node's own
  assert.match(failure, /^coverage gate failed:\n {2}src\/lonely\.ts: loaded by no test\n {2}src\/ overall \(5 files\): lines \d+\.\d\d % < 80 %\n$/);
  assert.ok(script(cwd, ["scripts/coverage.mjs"]).stderr.endsWith(failure), "one unsharded run says the same");
});

test("the merge and a whole run fail when their replay ends with an error, though the report it left meets every threshold", () => {
  const cwd = project(SHARDED);
  const reports = tempDir("ai4snow-reports-");
  for (const { status, stderr } of runShards(cwd, reports)) assert.equal(status, 0, stderr);
  const replay = path.join(cwd, "scripts/coverage-replay.mjs");
  writeFileSync(replay, `${readFileSync(replay, "utf8")}\nthrow new Error("the replay broke off");\n`);
  for (const { status, stdout, stderr } of [mergeOf(cwd, reports), script(cwd, ["scripts/coverage.mjs"])]) {
    assert.match(stdout, /ok {3}100\.00 % \(min 80 %\) {2}src\/ overall \(5 files\)/, stdout + stderr);
    assert.doesNotMatch(stdout + stderr, /coverage gate failed/);
    assert.equal(status, 1);
  }
});

test("the merge takes only one whole run: every way a report can be missing, damaged or another's fails, and no threshold is printed", async (t) => {
  const cwd = project(SHARDED);
  const good = tempDir("ai4snow-reports-");
  for (const { status, stderr } of runShards(cwd, good)) assert.equal(status, 0, stderr);
  const at = (dir, index, ...rest) => path.join(dir, reportName(index), ...rest);
  const edit = (dir, index, change) => {
    const file = at(dir, index, "shard.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ...change }));
  };
  const cut = (file, share) => writeFileSync(file, readFileSync(file, "utf8").slice(0, share));
  const cases = {
    "no report at all": [(dir) => rmSync(dir, { recursive: true }), /the folder of the reports cannot be read \(ENOENT\)/],
    "a shard's report is missing": [
      (dir) => rmSync(at(dir, 2), { recursive: true }),
      /shard 2\/3: its report is missing\n {2}test\/b\.test\.js: ran in no shard/,
    ],
    "an artifact without its record": [(dir) => rmSync(at(dir, 2, "shard.json")), /shard 2\/3: its report is missing/],
    "an artifact without its coverage": [(dir) => rmSync(at(dir, 2, "v8.jsonl")), /shard 2\/3: its report is missing/],
    "an empty record": [(dir) => cut(at(dir, 1, "shard.json"), 0), /shard 1\/3: its report cannot be read \(SyntaxError\)/],
    "a record of null": [(dir) => writeFileSync(at(dir, 1, "shard.json"), "null"), /shard 1\/3: its report is of shard undefined/],
    "a record cut short": [(dir) => cut(at(dir, 1, "shard.json"), 60), /shard 1\/3: its report cannot be read \(SyntaxError\)/],
    "empty coverage": [(dir) => cut(at(dir, 3, "v8.jsonl"), 0), /shard 3\/3: its coverage is not what it wrote/],
    "coverage cut short": [(dir) => cut(at(dir, 3, "v8.jsonl"), -40), /shard 3\/3: its coverage is not what it wrote/],
    "coverage of the same size with another byte": [
      (dir) => writeFileSync(at(dir, 3, "v8.jsonl"), readFileSync(at(dir, 3, "v8.jsonl"), "utf8").replace('"count":1', '"count":2')),
      /shard 3\/3: its coverage is not what it wrote/,
    ],
    "a shard that says it has no coverage": [
      (dir) => {
        cut(at(dir, 3, "v8.jsonl"), 0);
        edit(dir, 3, { coverage: { processes: 0, bytes: 0, sha256: createHash("sha256").digest("hex") } });
      },
      /shard 3\/3: it has no coverage/,
    ],
    "a report of another commit": [(dir) => edit(dir, 2, { commit: "c0" }), /shard 2\/3: its commit is "c0", not "c1"/],
    "a report of another run": [(dir) => edit(dir, 2, { run: "99" }), /shard 2\/3: its run is "99", not "100"/],
    "a report of another Node version": [(dir) => edit(dir, 2, { node: "20.0.0" }), /shard 2\/3: its node is "20\.0\.0", not /],
    "a report of another build": [(dir) => edit(dir, 2, { build: "0" }), /shard 2\/3: its build is "0", not /],
    "a shard whose tests failed": [(dir) => edit(dir, 2, { passed: false }), /shard 2\/3: its tests did not pass/],
    "a file in two shards": [(dir) => edit(dir, 2, { files: ["test/a.test.js", "test/b.test.js"] }), /test\/a\.test\.js: ran in shards 1 and 2/],
    "a file in no shard": [(dir) => edit(dir, 1, { files: ["test/a.test.js"] }), /test\/d\.test\.js: ran in no shard/],
    "a file that is not in the tree": [
      (dir) => edit(dir, 1, { files: ["test/a.test.js", "test/d.test.js", "test/x.test.js"] }),
      /it ran test\/x\.test\.js, which is not/,
    ],
    "one shard's report under two numbers": [
      (dir) => (rmSync(at(dir, 2), { recursive: true }), cpSync(at(dir, 1), at(dir, 2), { recursive: true })),
      /shard 2\/3: its report is of shard "1\/3"/,
    ],
    "a report of a fourth shard": [(dir) => cpSync(at(dir, 3), at(dir, 4), { recursive: true }), /coverage-shard-4: not a report of 3 shards/],
  };
  for (const [name, [damage, reason]] of Object.entries(cases)) {
    await t.test(name, () => {
      const reports = path.join(tempDir("ai4snow-reports-"), "reports");
      cpSync(good, reports, { recursive: true });
      damage(reports);
      const { status, stdout, stderr } = mergeOf(cwd, reports);
      assert.equal(status, 1, stdout);
      assert.match(stderr, /^coverage gate failed: the shards' reports are not one whole run, so no threshold was checked\./);
      assert.match(stderr, reason);
      assert.doesNotMatch(stdout, /%/);
    });
  }
  assert.equal(mergeOf(cwd, good).status, 0, "the reports as they were still pass");
  assert.equal(script(cwd, ["scripts/coverage.mjs", "merge"]).status, 2, "no folder");
  assert.equal(script(cwd, ["scripts/coverage.mjs", "shards"], { TEST_SHARD: "1/3" }).status, 2, "a word it does not know is not the whole run");
});

test("a matrix of other shards than the merge asks for fails: two shards, or one number given twice", () => {
  const cwd = project(SHARDED);
  const two = tempDir("ai4snow-reports-");
  for (const { status, stderr } of runShards(cwd, two, ["1/2", "2/2"])) assert.equal(status, 0, stderr);
  const pair = mergeOf(cwd, two);
  assert.equal(pair.status, 1);
  assert.match(pair.stderr, /shard 1\/3: its report is of shard "1\/2"\n {2}shard 2\/3: its report is of shard "2\/2"\n {2}shard 3\/3: its report is missing/);
  const twice = tempDir("ai4snow-reports-");
  runShards(cwd, twice, ["1/3", "2/3", "2/3"]);
  const same = mergeOf(cwd, twice);
  assert.equal(same.status, 1);
  assert.match(same.stderr, /shard 3\/3: its report is missing\n {2}test\/c\.test\.js: ran in no shard/);
});

test("a coverage shard fails on a failed test, on lost coverage data and on files that are not its share, and its record says so", () => {
  const failing = project({ ...SHARDED, "test/b.test.js": SHARDED["test/b.test.js"] + 'test("planted", () => {\n  throw new Error("planted");\n});\n' });
  const reports = tempDir("ai4snow-reports-");
  assert.deepEqual(
    runShards(failing, reports).map(({ status }) => status),
    [0, 1, 0],
  );
  assert.match(mergeOf(failing, reports).stderr, /shard 2\/3: its tests did not pass/, "were it to reach the merge");
  const whole = script(failing, ["scripts/coverage.mjs"]);
  assert.equal(whole.status, 1, "a whole run of it fails too");
  assert.doesNotMatch(whole.stderr, /coverage gate failed/, "for the test alone: every threshold is met");

  const lost = project({
    ...SHARDED,
    "test/b.test.js":
      'import { writeFileSync } from "node:fs";\n' +
      SHARDED["test/b.test.js"] +
      'writeFileSync(process.env.NODE_V8_COVERAGE + "/coverage-1-1700000000000-0.json", "");\n',
  });
  const [run] = runShards(lost, tempDir("ai4snow-reports-"), ["2/3"]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /the coverage data is missing/);
  assert.equal(script(lost, ["scripts/coverage.mjs", "shard"]).status, 2, "without its number");

  const silent = project(SHARDED);
  renameSync(path.join(silent, "scripts/test-file-times.mjs"), path.join(silent, "scripts/times.mjs"));
  writeFileSync(
    path.join(silent, "scripts/test-file-times.mjs"),
    'export default async function* (source) {\n  for await (const _ of source);\n  yield "{}";\n}\n',
  );
  const [none] = runShards(silent, tempDir("ai4snow-reports-"), ["1/3"]);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /coverage shard 1\/3 failed:\n {2}test\/a\.test\.js did not run\n {2}test\/d\.test\.js did not run/);
});

test("the merged report is the one a whole run gives, branches included, which the lcov reports of the shards cannot be joined to", () => {
  // b.test.js takes the first of three branches, and c.test.js the other two.
  const branches = ["one", "two", "three"].map((name) => `  if (which.includes("${name}")) {\n    Math.abs(1);\n  }\n`).join("");
  const sides = (...names) => `import { sides } from "../build/sides.js";\nsides(${JSON.stringify(names)});\n`;
  const cwd = project({
    ...SHARDED,
    "build/sides.js": `export function sides(which) {\n${branches}}\n`,
    "test/b.test.js": sides("one") + SHARDED["test/b.test.js"],
    "test/c.test.js": sides("two", "three") + SHARDED["test/c.test.js"],
  });
  const reports = tempDir("ai4snow-reports-");
  for (const { status, stderr } of runShards(cwd, reports)) assert.equal(status, 0, stderr);
  const counts = (lcov) => {
    const { branches, covered } = lineCounts(lcov, [], cwd);
    return { branches: branches.get("src/sides.ts"), lines: covered.get("src/sides.ts") };
  };
  const joined = counts([1, 2, 3].map((index) => readFileSync(path.join(reports, reportName(index), "lcov.info"), "utf8")).join(""));
  assert.equal(mergeOf(cwd, reports).status, 0);
  const merged = readFileSync(path.join(cwd, "coverage/lcov.info"), "utf8");
  assert.equal(script(cwd, ["scripts/coverage.mjs"]).status, 0);
  assert.equal(merged, readFileSync(path.join(cwd, "coverage/lcov.info"), "utf8"));
  const share = ({ branches: { hit, found } }) => hit / found;
  assert.equal(share(counts(merged)), 1);
  assert.equal(share(joined), 0.5, "each lcov report still holds the branches that its own shard did not take");
});

test("CHORE-019: code that no process ran is missed in the merge and in a whole run, though each process ran another part around it", () => {
  // step(1, 1) runs none of the text after `return "both"`, and step(0, 0) none of the first block; Node's own joining drops both
  // unrun ranges, in every order, and with them lines 6 to 8.
  const step = `export function step(first, second) {
  if (first) {
    if (second) {
      return "both";
    }
    Math.abs(1);
    Math.abs(2);
  }
  Math.abs(3);
  return "end";
}
`;
  const calls = (...args) => `import { step } from "../build/step.js";\nstep(${args});\n`;
  const cwd = project({
    ...SHARDED,
    "build/step.js": step,
    "test/a.test.js": calls(1, 1) + SHARDED["test/a.test.js"],
    "test/b.test.js": calls(0, 0) + SHARDED["test/b.test.js"],
  });
  const reports = tempDir("ai4snow-reports-");
  for (const { status, stderr } of runShards(cwd, reports)) assert.equal(status, 0, stderr);
  assert.equal(mergeOf(cwd, reports).status, 0);
  const lcov = () => readFileSync(path.join(cwd, "coverage/lcov.info"), "utf8");
  const merged = lcov();
  assert.equal(script(cwd, ["scripts/coverage.mjs"]).status, 0);
  assert.equal(lcov(), merged, "one unsharded run says the same");
  // What was judged, not only what was written: Node's own report of the run comes first, and says 100 %.
  const judged = JSON.parse(readFileSync(path.join(cwd, "coverage/measured.json"), "utf8"));
  assert.deepEqual(judged.files["src/step.ts"], { lines: 72.72, branches: 66.66 });
  const { covered, branches } = lineCounts(merged, [], cwd);
  assert.deepEqual(covered.get("src/step.ts"), { found: 11, hit: 8 });
  // The module and the function ran, and the one unrun part is a branch.
  assert.deepEqual(branches.get("src/step.ts"), { found: 3, hit: 2 });
  const record = merged.split("end_of_record").find((text) => text.includes("step.js"));
  assert.deepEqual(record.match(/^DA:\d+,0$/gm), ["DA:6,0", "DA:7,0", "DA:8,0"]);
});

test("CHORE-019: coverage that cannot be read ends the collection and the report, and is never passed over", () => {
  const cwd = project({});
  const [raw, dir] = [tempDir("ai4snow-raw-"), tempDir("ai4snow-broken-")];
  const url = pathToFileURL(path.join(realpathSync(cwd), "build/step.js")).href;
  const good = JSON.stringify({ result: [{ scriptId: "1", url, functions: [] }] });
  writeFileSync(path.join(raw, "coverage-1-1-0.json"), good);
  assert.equal(collectCoverage(raw, dir, { root: realpathSync(cwd) }).processes, 1);
  writeFileSync(path.join(raw, "coverage-2-1-0.json"), good.slice(0, -5));
  assert.throws(() => collectCoverage(raw, dir, { root: realpathSync(cwd) }), SyntaxError);

  const file = path.join(dir, "reports.jsonl");
  const replay = (...files) => script(cwd, ["scripts/coverage-replay.mjs"], { NODE_V8_COVERAGE: dir, COVERAGE_REPORTS: JSON.stringify(files) }).status;
  writeFileSync(file, `${good}\n`);
  assert.equal(replay(file), 0);
  assert.notEqual(replay(file, path.join(dir, "none.jsonl")), 0);
  writeFileSync(file, `${good}\n${good.slice(0, -5)}\n`);
  assert.notEqual(replay(file), 0);
});

test("CHORE-019: the order of the processes' files never raises a record: the report of each order gives --update the same figures", () => {
  // Of the three calls none runs the inner block. Node's own joining says 100 % in two of the six orders.
  const step = `export function step(first, second, third) {
  if (first) {
    if (second) {
      return "both";
    }
    if (third) {
      Math.abs(1);
      Math.abs(2);
    }
    Math.abs(3);
  }
  return "end";
}
`;
  const cwd = project({ "build/step.js": step });
  const files = ["1, 1, 0", "0, 0, 0", "1, 0, 0"].map((args, i) => {
    const [raw, dir] = [tempDir("ai4snow-raw-"), path.join(cwd, `process-${i}`)];
    writeFileSync(path.join(cwd, "call.mjs"), `import { step } from "./build/step.js";\nstep(${args});\n`);
    assert.equal(script(cwd, ["call.mjs"], { NODE_V8_COVERAGE: raw }).status, 0);
    mkdirSync(dir);
    assert.equal(collectCoverage(raw, dir, { root: realpathSync(cwd) }).processes, 1);
    return path.join(dir, "v8.jsonl");
  });
  const orders = (list) => (list.length < 2 ? [list] : list.flatMap((one, i) => orders(list.toSpliced(i, 1)).map((rest) => [one, ...rest])));
  const runs = orders(files).map((order) => {
    const reporter = ["--test-reporter=lcov", "--test-reporter-destination=order.info"];
    const args = ["--experimental-test-coverage", "--test-coverage-exclude=scripts/**", ...reporter, "--test", "scripts/coverage-replay.mjs"];
    assert.equal(script(cwd, args, { COVERAGE_REPORTS: JSON.stringify(order) }).status, 0);
    return measured(lineCounts(readFileSync(path.join(cwd, "order.info"), "utf8"), [], cwd), { date: "2026-12-25" });
  });
  assert.equal(runs.length, 6);
  const floors = calibrate(runs[0]);
  assert.deepEqual(floors.files, { "src/step.ts": { lines: 76.92, branches: 66.66 } });
  for (const run of runs)
    assert.deepEqual(
      raise(floors, run, () => true),
      floors,
    );
});

// The ratchet holds on Linux only; elsewhere the scripts are told that they run there.
const linux = (cwd) => {
  if (process.platform === "linux") return [];
  writeFileSync(path.join(cwd, "linux.mjs"), 'Object.defineProperty(process, "platform", { value: "linux" });\n');
  return ["--import", "./linux.mjs"];
};

test(
  "B-130's ratchet holds over all shards on the floor leg: a file below its record fails the merge and no shard, and in CI another leg is refused",
  { skip: process.platform === "win32" && "a path here is not a path on Linux" },
  () => {
    const records = (lines) =>
      `${JSON.stringify({ node: process.versions.node, date: "2026-12-24", files: { "src/split.ts": { lines, branches: 100 }, ...SAFE } })}\n`;
    const names = ["analyzer/policy/prerun", "redact", "script-input", "agent-install", "history"];
    const SAFE = Object.fromEntries([...names, "protocol", "page", "runner", "config"].map((name) => [`src/${name}.ts`, { lines: 100, branches: 100 }]));
    const files = {
      ...SHARDED,
      ...Object.fromEntries(names.map((name) => [`build/${name}.js`, fn("used", 3)])),
      "test/d.test.js": uses(...names.map((name) => [name, "used"])),
      "docs/review-records/review-paths.txt": readFileSync(path.join(root, "docs/review-records/review-paths.txt"), "utf8"),
      "package.json": `{ "type": "module", "engines": { "node": ">=${FLOOR}" } }\n`,
      "scripts/coverage-floors.json": records(100),
    };
    const run = (unused) => {
      const cwd = project({ ...files, "build/split.js": files["build/split.js"] + unused });
      const pre = linux(cwd);
      const reports = tempDir("ai4snow-reports-");
      for (const TEST_SHARD of ["1/3", "2/3", "3/3"]) {
        const { status, stdout, stderr } = script(cwd, [...pre, "scripts/coverage.mjs", "shard"], { TEST_SHARD, CI: "true" });
        assert.equal(status, 0, stdout + stderr);
        assert.doesNotMatch(stdout, /ratchet|coverage-measured/, "a shard has no share to compare with a record");
        cpSync(path.join(cwd, "coverage"), path.join(reports, reportName(TEST_SHARD[0])), { recursive: true });
      }
      return { cwd, merged: script(cwd, [...pre, "scripts/coverage.mjs", "merge", reports], { CI: "true" }), reports };
    };
    const whole = run("");
    assert.equal(whole.merged.status, 0, whole.merged.stdout + whole.merged.stderr);
    assert.match(whole.merged.stdout, /^coverage-measured: \{/m, "the line that --update takes");
    assert.match(whole.merged.stdout, /the ratchet \(B-130\): 6 safety modules, 10 changed files, 0 failure\(s\)/);

    const less = run(fn("unused", 2));
    assert.equal(less.merged.status, 1);
    assert.match(
      less.merged.stderr,
      /coverage gate failed:\n {2}src\/split\.ts: lines 9\d\.\d+ % is more than 1 below its record 100 % \(changed on this branch\)/,
    );

    // The same reports on a leg that is not the floor, where the ratchet passes over everything.
    writeFileSync(path.join(whole.cwd, "package.json"), '{ "type": "module", "engines": { "node": ">=0.0" } }\n');
    const other = script(whole.cwd, [...linux(whole.cwd), "scripts/coverage.mjs", "merge", whole.reports], { CI: "true" });
    assert.equal(other.status, 1);
    assert.match(
      other.stderr,
      /^coverage gate failed: in CI the merge runs on Linux with Node 0\.0, where the ratchet \(B-130\) holds; nothing was checked\.\n$/,
    );
  },
);
