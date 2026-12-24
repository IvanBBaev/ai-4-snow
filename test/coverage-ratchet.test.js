// B-130: the coverage ratchet of scripts/coverage-ratchet.mjs, on small lcov reports.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lineCounts } from "../scripts/coverage-lines.mjs";
import {
  FLOORS_FILE,
  LOG_MARK,
  MEASURED_FILE,
  SAFETY_MODULES,
  calibrate,
  formatFloors,
  judge,
  measured,
  nodeFloor,
  onFloorLeg,
  parseMeasured,
  raise,
  ratchet,
  readFloors,
  safetyModules,
} from "../scripts/coverage-ratchet.mjs";
import { readReviewPaths } from "../scripts/review-gate.mjs";
import { tempDir } from "./support/tmp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FLOOR_RUN = { node: "22.13.0", platform: "linux", date: "2026-12-24" };
const SAFE = "src/redact.ts";
const PLAIN = "src/other.ts";

/** An lcov report whose files each have 1,000 lines and 1,000 branches, of which the given numbers are hit. */
function lcov(files) {
  return Object.entries(files)
    .map(([file, [lines, branches]]) => {
      const rows = [`SF:${file.replace(/^src\//, "build/").replace(/\.ts$/, ".js")}`];
      for (let i = 1; i <= 1000; i++) rows.push(`BRDA:${i},${i},0,${i <= branches ? 3 : i % 2 ? 0 : "-"}`);
      for (let i = 1; i <= 1000; i++) rows.push(`DA:${i},${i <= lines ? 1 : 0}`);
      return [...rows, "end_of_record"].join("\n");
    })
    .join("\n");
}
const runOf = (files) => measured(lineCounts(lcov(files), []), FLOOR_RUN);
const verdict = (now, records, { changed = [], safety = [] } = {}) => judge({ run: runOf(now), floors: calibrate(runOf(records)), changed, safety });

test("src/ as a whole needs 95 % lines and 85 % branches", () => {
  const at = (lines, branches) => verdict({ [PLAIN]: [lines, branches] }, { [PLAIN]: [lines, branches] }).failures;
  assert.deepEqual(at(950, 850), []);
  assert.deepEqual(at(949, 850), ["src/ overall: lines 94.9 % < 95 %"]);
  assert.deepEqual(at(950, 849), ["src/ overall: branches 84.9 % < 85 %"]);
});

test("a safety module may be 2 points under its record, not 2.1, whether the branch changes it or not", () => {
  const records = { [SAFE]: [990, 950] };
  assert.deepEqual(verdict({ [SAFE]: [970, 930] }, records, { safety: [SAFE] }).failures, []);
  assert.match(
    verdict({ [SAFE]: [969, 930] }, records, { safety: [SAFE] }).failures.join(),
    /^src\/redact\.ts: lines 96\.9 % is more than 2 below its record 99 %/,
  );
  assert.match(verdict({ [SAFE]: [970, 929] }, records, { safety: [SAFE] }).failures.join(), /^src\/redact\.ts: branches 92\.9 %/);
});

test("a safety module without coverage data or without a record fails", () => {
  assert.match(verdict({ [PLAIN]: [990, 950] }, { [SAFE]: [990, 950] }, { safety: [SAFE] }).failures.join(), /without coverage data/);
  assert.match(verdict({ [SAFE]: [990, 950] }, { [PLAIN]: [990, 950] }, { safety: [SAFE] }).failures.join(), /without a record/);
});

test("a changed file may lose 1 point, not 1.1; an unchanged file's drop counts only in the total", () => {
  const records = { [PLAIN]: [990, 950] };
  const changed = [PLAIN];
  assert.deepEqual(verdict({ [PLAIN]: [981, 941] }, records, { changed }).failures, [], "0.9 points");
  assert.deepEqual(verdict({ [PLAIN]: [980, 940] }, records, { changed }).failures, [], "1 point exactly");
  assert.match(verdict({ [PLAIN]: [979, 940] }, records, { changed }).failures.join(), /lines 97\.9 % is more than 1 below/);
  assert.match(verdict({ [PLAIN]: [980, 939] }, records, { changed }).failures.join(), /branches 93\.9 % is more than 1 below/);
  assert.deepEqual(verdict({ [PLAIN]: [955, 860] }, records).failures, [], "unchanged, and the total holds");
  assert.deepEqual(verdict({ [PLAIN]: [949, 860] }, records).failures, ["src/ overall: lines 94.9 % < 95 %"]);
});

test("a changed file without a record is named; a changed path that is no compiled source is left out", () => {
  const result = verdict(
    { [PLAIN]: [990, 950], "src/new.ts": [960, 900] },
    { [PLAIN]: [990, 950] },
    { changed: ["src/new.ts", "README.md", "src/removed.ts"] },
  );
  assert.deepEqual(result, { failures: [], unrecorded: ["src/new.ts"] });
});

test("--update raises and adds records, drops those of removed files, and never lowers a value; --calibrate takes the run's", () => {
  const floors = calibrate(runOf({ [SAFE]: [990, 900], "src/gone.ts": [990, 900] }));
  const run = runOf({ [SAFE]: [980, 950], [PLAIN]: [970, 910] });
  const exists = (file) => file !== "src/gone.ts";
  assert.deepEqual(raise(floors, run, exists).files, { [SAFE]: { lines: 99, branches: 95 }, [PLAIN]: { lines: 97, branches: 91 } });
  const partial = runOf({ [PLAIN]: [970, 910] });
  assert.deepEqual(raise(floors, partial, exists).files[SAFE], { lines: 99, branches: 90 }, "a source that the run left out keeps its record");
  assert.deepEqual(calibrate(run).files[SAFE], { lines: 98, branches: 95 });
  assert.deepEqual(JSON.parse(formatFloors(calibrate(run))), calibrate(run));
});

test("a file that a test imports again under a query counts the lines of every record, and the branches of the fullest one", () => {
  const record = (...lines) => ["SF:build/a.js", ...lines, "end_of_record"];
  const full = record("BRDA:1,0,0,4", "BRDA:2,1,0,2", "BRDA:3,2,0,0", "DA:1,1", "DA:2,1", "DA:3,0", "DA:4,0");
  const fresh = record("BRDA:1,0,0,1", "DA:1,1", "DA:2,0", "DA:3,0", "DA:4,1");
  for (const report of [
    [...full, ...fresh],
    [...fresh, ...full],
  ]) {
    const counts = lineCounts(report.join("\n"), ["build/a.js"]);
    assert.deepEqual(counts.covered.get("src/a.ts"), { found: 4, hit: 3 });
    assert.deepEqual(counts.total, { found: 4, hit: 3 });
    assert.deepEqual(counts.branches.get("src/a.ts"), { found: 3, hit: 2 });
    assert.deepEqual(counts.branchTotal, { found: 3, hit: 2 });
    assert.deepEqual(counts.unloaded, []);
  }
});

test("a percentage is rounded down, and a file without branches has them all", () => {
  const counts = lineCounts(["SF:build/a.js", "DA:1,1", "DA:2,1", "DA:3,0", "end_of_record"].join("\r\n"), []);
  assert.deepEqual(measured(counts, FLOOR_RUN).files, { "src/a.ts": { lines: 66.66, branches: 100 } });
});

test("a safety module or a changed file whose report lost its lines fails, never as a share of nothing", () => {
  const lost = "SF:build/redact.js\nend_of_record\nSF:build/other.js\nend_of_record";
  const whole = "SF:build/third.js\nDA:1,1\nBRDA:1,0,0,1\nend_of_record";
  const run = measured(lineCounts(`${lost}\n${whole}`, []), FLOOR_RUN);
  const floors = calibrate(runOf({ [SAFE]: [990, 950], [PLAIN]: [990, 950] }));
  assert.deepEqual(judge({ run, floors, changed: [PLAIN], safety: [SAFE] }).failures, [
    "src/redact.ts: no coverage data (a safety module)",
    "src/other.ts: no coverage data (changed on this branch)",
  ]);
});

test("the safety modules are the five that B-130 names and each file whose review class is security", () => {
  const rules = readReviewPaths(root);
  assert.deepEqual(safetyModules(["src/cli.ts", "src/policy.ts"], rules), [...SAFETY_MODULES, "src/policy.ts"].sort());
});

test("only Linux with the floor's Node version is the floor leg", () => {
  assert.equal(nodeFloor(root), "22.13");
  assert.equal(onFloorLeg("22.13", "22.13.0", "linux"), true);
  assert.equal(onFloorLeg("22.13", "22.130.0", "linux"), false);
  assert.equal(onFloorLeg("22.13", "24.1.0", "linux"), false);
  assert.equal(onFloorLeg("22.13", "22.13.0", "win32"), false);
});

test("the measured data is read from measured.json and from a CI log, its last run", () => {
  const run = runOf({ [PLAIN]: [990, 950] });
  assert.deepEqual(parseMeasured(JSON.stringify(run)), run);
  const older = JSON.stringify({ ...run, date: "2026-12-01" });
  assert.deepEqual(
    parseMeasured(`check\t2026-12-24T07:00:00Z ${LOG_MARK}${older}\r\ncheck\t2026-12-24T07:01:00Z ${LOG_MARK}${JSON.stringify(run)}\r\nmore`),
    run,
  );
  assert.throws(() => parseMeasured("{}"), /no measured coverage/);
  assert.throws(() => parseMeasured("check\tno such line\n"), /no "coverage-measured:" line/);
  assert.throws(() => parseMeasured(JSON.stringify({ ...run, files: { [PLAIN]: { lines: null, branches: 100 } } })), /no coverage data for src\/other\.ts/);
});

test("the command writes the floors file, and takes only a run of the floor leg", () => {
  const dir = tempDir("ai4snow-ratchet-");
  mkdirSync(path.join(dir, "scripts"));
  cpSync(path.join(root, "package.json"), path.join(dir, "package.json"));
  const script = path.join(root, "scripts", "coverage-ratchet.mjs");
  const command = (args, run) => spawnSync(process.execPath, [script, ...args, "--from", "-"], { cwd: dir, input: JSON.stringify(run), encoding: "utf8" });
  const run = runOf({ [PLAIN]: [990, 950] });
  assert.equal(command(["--calibrate"], run).status, 0);
  assert.equal(command(["--update"], runOf({ [PLAIN]: [960, 960] })).status, 0);
  assert.deepEqual(readFloors(dir).files, { [PLAIN]: { lines: 99, branches: 96 } });
  const before = readFileSync(path.join(dir, FLOORS_FILE), "utf8");
  for (const [args, input] of [
    [["--update"], { ...run, node: "24.1.0" }],
    [["--calibrate"], { ...run, platform: "darwin" }],
    [["--update", "--calibrate"], run],
    [[], run],
  ]) {
    assert.equal(command(args, input).status, 1);
  }
  assert.equal(readFileSync(path.join(dir, FLOORS_FILE), "utf8"), before);
});

/** A git project whose branch changes src/other.ts alone, `origin/main` its base unless `main` is false. */
function project({ main = true, floorsNode = "22.13.0" } = {}) {
  const dir = tempDir("ai4snow-ratchet-");
  const git = (...args) => {
    const { status, stderr } = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(status, 0, stderr);
  };
  for (const sub of ["scripts", "src", "coverage", "docs/review-records"]) mkdirSync(path.join(dir, sub), { recursive: true });
  for (const file of ["package.json", "docs/review-records/review-paths.txt"]) cpSync(path.join(root, file), path.join(dir, file));
  const files = Object.fromEntries([...SAFETY_MODULES, PLAIN, "src/still.ts"].map((file) => [file, [990, 950]]));
  writeFileSync(path.join(dir, FLOORS_FILE), formatFloors({ ...calibrate(runOf(files)), node: floorsNode }));
  writeFileSync(path.join(dir, PLAIN), "1;\n");
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "base");
  if (main) git("update-ref", "refs/remotes/origin/main", "HEAD");
  writeFileSync(path.join(dir, PLAIN), "2;\n");
  git("commit", "-qam", "change");
  /** The gate's failures and what it printed, for a run with `now` in place of some files' values. */
  return (now = {}, { passed = true, node = "22.13.0", ci = true } = {}) => {
    const said = [];
    const failures = ratchet(lineCounts(lcov({ ...files, ...now }), []), { root: dir, say: (line) => said.push(line), passed, node, platform: "linux", ci });
    return { failures, said: said.join("\n"), file: existsSync(path.join(dir, MEASURED_FILE)) };
  };
}

test("the gate fails on a changed file's drop and not on an unchanged one's, against origin/main", () => {
  const gate = project();
  assert.deepEqual(gate().failures, []);
  assert.deepEqual(gate({ "src/still.ts": [970, 930] }).failures, []);
  assert.match(gate({ [PLAIN]: [970, 950] }).failures.join("\n"), /^src\/other\.ts: lines 97 % is more than 1 below its record 99 %[^\n]*$/);
});

test("without origin/main every file counts as changed", () => {
  const { failures, said } = project({ main: false })({ "src/still.ts": [970, 950] });
  assert.match(failures.join("\n"), /^src\/still\.ts: lines 97 %/);
  assert.match(said, /every file counts as changed/);
});

test("records that another Node version measured fail the gate", () => {
  assert.match(project({ floorsNode: "24.1.0" })().failures.join(), /was measured on Node 24\.1\.0, not on the floor 22\.13/);
});

test("a record that is not two percentages is an error that names the file, never a floor that everything passes", () => {
  const dir = tempDir("ai4snow-ratchet-");
  mkdirSync(path.join(dir, "scripts"));
  const good = { lines: 99, branches: 95 };
  const write = (record) => writeFileSync(path.join(dir, FLOORS_FILE), JSON.stringify({ ...FLOOR_RUN, files: { [PLAIN]: good, [SAFE]: record } }));
  write(good);
  assert.deepEqual(readFloors(dir).files[SAFE], good);
  for (const record of [
    null,
    {},
    { lines: 99 },
    { branches: 95 },
    { lines: null, branches: null },
    { lines: "99", branches: "95" },
    { lines: 99, branches: 101 },
  ]) {
    write(record);
    assert.throws(() => readFloors(dir), /no percentage for lines and branches of src\/redact\.ts$/, JSON.stringify(record));
  }
});

test("a report without any branch fails and gives no records", () => {
  const counts = lineCounts(`SF:build/redact.js\nDA:1,1\nend_of_record\n`, []);
  const run = measured(counts, FLOOR_RUN);
  const { failures } = judge({ run, floors: calibrate(runOf({ [SAFE]: [990, 950] })), changed: [], safety: [] });
  assert.deepEqual(failures, ["src/ overall: the report has no branches"]);
  assert.throws(() => parseMeasured(JSON.stringify(run)), /has no branches/);
});

test("of two records with equally many hit branches the one that lists more counts, whatever their order", () => {
  const record = (missed) => `SF:build/redact.js\nDA:1,1\nBRDA:1,0,0,1\n${"BRDA:1,1,0,0\n".repeat(missed)}end_of_record\n`;
  for (const report of [record(0) + record(1), record(1) + record(0)]) {
    assert.deepEqual(lineCounts(report, []).branches.get(SAFE), { found: 2, hit: 1 });
  }
});

test("a run with a failed test leaves no data for records; off the floor leg nothing is judged", () => {
  const gate = project();
  const failed = gate({}, { passed: false });
  assert.equal(failed.file, false);
  assert.doesNotMatch(failed.said, new RegExp(LOG_MARK));
  const elsewhere = gate({ [PLAIN]: [100, 100] }, { node: "24.1.0" });
  assert.deepEqual(elsewhere.failures, []);
  assert.match(elsewhere.said, /was not checked/);
  const passed = gate();
  assert.equal(passed.file, true);
  assert.deepEqual(parseMeasured(passed.said).files[PLAIN], { lines: 99, branches: 95 });
});

test("the committed floors were measured on the floor version and hold every safety module B-130 names", () => {
  const floors = readFloors(root);
  assert.ok(onFloorLeg(nodeFloor(root), floors.node, "linux"), floors.node);
  assert.equal(readFileSync(path.join(root, FLOORS_FILE), "utf8"), formatFloors(floors));
  for (const file of SAFETY_MODULES) assert.ok(floors.files[file], file);
});
