#!/usr/bin/env node
// The coverage ratchet (B-130, OD-38 C16). scripts/coverage.mjs calls it after the tests, on the floor leg only: Linux
// with the lowest Node version package.json supports, where CI's `coverage-merge` job joins the shards (CHORE-016). Another version or system counts
// branches differently, so there only the B-102 thresholds hold. On the floor leg it fails when
//   - src/ as a whole is below 95 % lines or 85 % branches;
//   - a safety module is more than 2 points below its record in scripts/coverage-floors.json, or has no record;
//   - a file the branch changes (against origin/main) is more than 1 point below its record.
//
//   node scripts/coverage-ratchet.mjs --update [--from <file>]     raise records and add new files; never lowers one
//   node scripts/coverage-ratchet.mjs --calibrate [--from <file>]  rewrite every record (B-123, after the CLI split)
//
// --from is coverage/measured.json (the default) or the log of a CI `coverage-merge` job, which holds the same data on one line;
// "-" reads it from stdin. Lowering a record by hand changes a review path, so it needs an approving review record.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { changedPaths, DEFAULT_BASE, listedPaths, mergeBase, readReviewPaths } from "./review-gate.mjs";

export const FLOORS_FILE = "scripts/coverage-floors.json";
export const MEASURED_FILE = "coverage/measured.json";
export const LOG_MARK = "coverage-measured: ";
export const OVERALL = { lines: 95, branches: 85 };
export const SAFETY_POINTS = 2;
export const CHANGED_POINTS = 1;
/** The safety modules B-130 names; every file with the review class `security` counts as one too. */
export const SAFETY_MODULES = ["src/analyzer/policy/prerun.ts", "src/redact.ts", "src/script-input.ts", "src/agent-install.ts", "src/history.ts"];

const KINDS = ["lines", "branches"];
/** Percent with two decimals, rounded down, so a record never says more than was measured. */
export const percent = ({ found, hit }) => (found === 0 ? 100 : Math.floor((hit * 10000) / found) / 100);

/** The floor version of package.json's `engines` (">=22.13" gives "22.13"). */
export function nodeFloor(root = ".") {
  const range = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).engines?.node;
  const floor = /^>=(\d+\.\d+)(?:\.\d+)?$/.exec(range)?.[1];
  if (!floor) throw new Error(`package.json: engines.node ${range} names no floor`);
  return floor;
}

export const onFloorLeg = (floor, node = process.versions.node, platform = process.platform) => platform === "linux" && node.startsWith(`${floor}.`);

/** What a run measured, from the counts of coverage-lines.mjs: the record format, with the totals. A file without a counted line has `lines: null`, a report without a branch `overall.branches: null`. */
export function measured({ covered, total, branches, branchTotal }, { node = process.versions.node, platform = process.platform, date } = {}) {
  const files = {};
  for (const file of [...covered.keys()].sort()) {
    const lines = covered.get(file);
    files[file] = { lines: lines.found === 0 ? null : percent(lines), branches: percent(branches.get(file)) };
  }
  return {
    node,
    platform,
    date: date ?? new Date().toISOString().slice(0, 10),
    overall: { lines: percent(total), branches: branchTotal.found === 0 ? null : percent(branchTotal) },
    files,
  };
}

/** Whether `value` is more than `points` below `record`; both have two decimals, so whole hundredths compare exactly. */
const below = (value, record, points) => Math.round(value * 100) < Math.round((record - points) * 100);

/** The failures of a run, and the changed files that have no record yet. */
export function judge({ run, floors, changed, safety }) {
  const failures = [];
  const unrecorded = [];
  for (const kind of KINDS) {
    if (run.overall[kind] === null) failures.push(`src/ overall: the report has no ${kind}`);
    else if (below(run.overall[kind], OVERALL[kind], 0)) failures.push(`src/ overall: ${kind} ${run.overall[kind]} % < ${OVERALL[kind]} %`);
  }
  const compare = (file, points, what) => {
    // Lost data is never a share that passed (CHORE-008).
    if (run.files[file].lines === null) return void failures.push(`${file}: no coverage data (${what})`);
    for (const kind of KINDS) {
      const value = run.files[file][kind];
      const record = floors.files[file][kind];
      if (below(value, record, points)) failures.push(`${file}: ${kind} ${value} % is more than ${points} below its record ${record} % (${what})`);
    }
  };
  for (const file of safety) {
    if (!run.files[file]) failures.push(`${file}: a safety module without coverage data`);
    else if (!floors.files[file]) failures.push(`${file}: a safety module without a record; add it with coverage-ratchet.mjs --update`);
    else compare(file, SAFETY_POINTS, "a safety module");
  }
  for (const file of changed) {
    if (!run.files[file]) continue; // no compiled source, or removed; one that no test loads fails in coverage.mjs
    if (floors.files[file]) compare(file, CHANGED_POINTS, "changed on this branch");
    else unrecorded.push(file);
  }
  return { failures, unrecorded };
}

/** The named safety modules, and each measured file whose review class is `security`. */
export function safetyModules(files, rules) {
  const secured = listedPaths(files, rules).filter(({ cls }) => cls === "security");
  return [...new Set([...SAFETY_MODULES, ...secured.map(({ file }) => file)])].sort();
}

/** The floors after `--update`: each value the higher of the two, new files added, records dropped only of sources that no longer exist. */
export function raise(floors, run, exists = existsSync) {
  const files = Object.fromEntries(Object.entries(floors.files).filter(([file]) => exists(file)));
  for (const [file, now] of Object.entries(run.files)) {
    const before = floors.files[file] ?? now;
    files[file] = { lines: Math.max(before.lines, now.lines), branches: Math.max(before.branches, now.branches) };
  }
  return { node: run.node, date: run.date, files };
}

export const calibrate = (run) => ({ node: run.node, date: run.date, files: run.files });

/** One line per file, so a diff of the floors shows each changed record. */
export function formatFloors({ node, date, files }) {
  const rows = Object.keys(files)
    .sort()
    .map((file) => `    ${JSON.stringify(file)}: { "lines": ${files[file].lines}, "branches": ${files[file].branches} }`);
  return `{\n  "node": ${JSON.stringify(node)},\n  "date": ${JSON.stringify(date)},\n  "files": {\n${rows.join(",\n")}\n  }\n}\n`;
}

/** The measured data of a measured.json, or of the last marked line in a CI log. */
export function parseMeasured(text) {
  const at = text.lastIndexOf(LOG_MARK);
  if (at < 0 && !text.trimStart().startsWith("{"))
    throw new Error(`the input has no "${LOG_MARK.trim()}" line; a coverage-merge job prints it, once every test has passed`);
  const run = JSON.parse(at < 0 ? text : text.slice(at + LOG_MARK.length).split(/\r?\n/, 1)[0]);
  if (!run?.node || !run.platform || !run.date || !run.overall || Object.keys(run.files ?? {}).length === 0)
    throw new Error("no measured coverage in the input");
  const lost = Object.keys(run.files).filter((file) => typeof run.files[file].lines !== "number" || typeof run.files[file].branches !== "number");
  if (lost.length > 0) throw new Error(`no coverage data for ${lost.join(", ")}`);
  if (typeof run.overall.branches !== "number") throw new Error("the measured report has no branches");
  return run;
}

/** The committed records. One that is not two percentages would compare as never "below", so it is an error. */
export function readFloors(root = ".") {
  const floors = JSON.parse(readFileSync(path.join(root, FLOORS_FILE), "utf8"));
  const isPercent = (value) => typeof value === "number" && value >= 0 && value <= 100;
  const bad = Object.entries(floors.files).filter(([, record]) => !KINDS.every((kind) => isPercent(record?.[kind])));
  if (bad.length > 0) throw new Error(`${FLOORS_FILE}: no percentage for lines and branches of ${bad.map(([file]) => file).join(", ")}`);
  return floors;
}

/** The gate of scripts/coverage.mjs: prints what it checked and returns the failures. */
export function ratchet(
  counts,
  { root = ".", say = console.log, passed, node = process.versions.node, platform = process.platform, ci = Boolean(process.env.CI) },
) {
  const run = measured(counts, { node, platform });
  // Records come from this file or the marked line, so a run with a failed test, which covers less, leaves neither.
  if (passed) writeFileSync(path.join(root, MEASURED_FILE), `${JSON.stringify(run, null, 1)}\n`);
  const floor = nodeFloor(root);
  say(`\nmeasured over src/: lines ${run.overall.lines} %, branches ${run.overall.branches} %`);
  if (!onFloorLeg(floor, node, platform)) {
    say(`  the ratchet (B-130) was not checked: it runs on Linux with Node ${floor} only, in CI's coverage-merge job`);
    return [];
  }
  if (ci && passed) say(`${LOG_MARK}${JSON.stringify(run)}`);
  if (!existsSync(path.join(root, FLOORS_FILE))) return [`${FLOORS_FILE} is missing: calibrate it`];
  const floors = readFloors(root);
  if (!onFloorLeg(floor, floors.node, "linux")) return [`${FLOORS_FILE} was measured on Node ${floors.node}, not on the floor ${floor}: calibrate it again`];
  let changed;
  try {
    changed = changedPaths(root, mergeBase(root, DEFAULT_BASE));
  } catch (error) {
    // Without main there is no telling what the branch changes, so every file counts as changed.
    say(`  every file counts as changed: ${error.message}`);
    changed = Object.keys(run.files);
  }
  const safety = safetyModules(Object.keys(run.files), readReviewPaths(root));
  const { failures, unrecorded } = judge({ run, floors, changed, safety });
  say(
    `  the ratchet (B-130): ${safety.length} safety modules, ${changed.filter((file) => run.files[file]).length} changed files, ${failures.length} failure(s)`,
  );
  for (const file of unrecorded) say(`  no record yet: ${file} (coverage-ratchet.mjs --update adds it)`);
  return failures;
}

function main(argv) {
  const { values } = parseArgs({ args: argv, options: { update: { type: "boolean" }, calibrate: { type: "boolean" }, from: { type: "string" } } });
  if (Boolean(values.update) === Boolean(values.calibrate)) throw new Error("give one of --update and --calibrate");
  const run = parseMeasured(readFileSync(values.from === "-" ? 0 : (values.from ?? MEASURED_FILE), "utf8"));
  const floor = nodeFloor();
  if (!onFloorLeg(floor, run.node, run.platform))
    throw new Error(`measured on ${run.platform} with Node ${run.node}; records come from Linux with Node ${floor}`);
  const floors = values.calibrate ? calibrate(run) : raise(readFloors(), run);
  writeFileSync(FLOORS_FILE, formatFloors(floors));
  console.log(`${FLOORS_FILE}: ${Object.keys(floors.files).length} files, Node ${floors.node}, ${floors.date}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`coverage-ratchet: ${error.message}`);
    process.exit(1);
  }
}
