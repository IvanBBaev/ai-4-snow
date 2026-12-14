// `npm run eval` — the eval harness's command line (not part of `npm run check`).
//
//   npm run eval                                  replay eval/examples/*.json; each must grade as its "expect" says
//   npm run eval -- <transcript.json>...          replay transcripts and grade them
//   npm run eval -- --log <calls.jsonl> [--task <task.json>]   grade an existing invocation log
//   npm run eval -- tasks                         the dry run: every task with each of its scripted fake agents
//   npm run eval -- tasks --agent <name> [--task t01,t02] [--runs N] [--model M] [--out file]
//                                                 run the tasks with an agent (claude, codex, copilot, manual [--for <agent>])
//   --keep                                        keep the temporary workspaces
//
// Prints one JSON report on stdout. Exit 0 when everything passes (or matches "expect").
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DRIVERS, runTask } from "./drivers/index.mjs";
import { grade } from "./graders/index.mjs";
import { EVAL_ROOT, runTranscript } from "./harness.mjs";
import { readLog } from "./lib/log.mjs";
import { GateError, REPO_ROOT, displayPath, formatHit, isInside, loadDenyList, scanText } from "../scripts/identifier-gate.mjs";

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/**
 * The real path `file` names: its nearest existing folder through `realpathSync.native` (so the
 * letter case is the disk's), and every symbolic link the file itself is, followed; neither a link
 * nor another letter case hides the tree.
 */
function realTarget(file) {
  let target = path.resolve(file);
  for (let hops = 0; hops < 40; hops++) {
    let dir = path.dirname(target);
    const rest = [path.basename(target)];
    while (!existsSync(dir) && path.dirname(dir) !== dir) {
      rest.unshift(path.basename(dir));
      dir = path.dirname(dir);
    }
    target = path.join(realpathSync.native(dir), ...rest);
    if (!lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) return target;
    // A link to a pipe, a socket or a device (Linux's /dev/stdout, a process substitution) is never
    // the tree, and its link text (`pipe:[N]`) is no path: write through the link itself.
    const behind = statSync(target, { throwIfNoEntry: false });
    if (behind && !behind.isFile() && !behind.isDirectory()) return target;
    target = path.resolve(path.dirname(target), readlinkSync(target));
  }
  throw new GateError(`too many symbolic links behind the report path ${file}`);
}

/**
 * A report's writer, made before the run, so a problem with the deny-list stops the run at once
 * rather than losing its report (B-514; OD-58 I4-U2). A report that goes into the repository passes
 * the identifier gate when it is written: a listed name or a real host refuses it and nothing is
 * written; the refusal names the place and the entry or rule, never the text, and withholds a path
 * part that holds a hit. Without AI4SNOW_DENYLIST the hashed part is skipped, as in the gate, and
 * AI4SNOW_DENYLIST_REQUIRED=true makes that a refusal.
 */
export function reportWriter(file, { root = REPO_ROOT, env = process.env, stderr = process.stderr } = {}) {
  const target = realTarget(file);
  const realRoot = realpathSync.native(root);
  if (!isInside(target, realRoot)) return (text) => writeFileSync(target, text);
  const { matcher, notice } = loadDenyList({ env, root });
  if (notice) stderr.write(`eval: ${notice}\n`);
  const name = path.relative(realRoot, target).split(path.sep).join("/");
  return (text) => {
    const hits = scanText(name, text, { matcher });
    if (hits.length > 0) {
      const shown = hits.slice(0, 5).map((hit) => formatHit(hit, { matcher }));
      throw new GateError(
        `the identifier gate refuses the report ${displayPath(name, { matcher })}, so it was not written: ${hits.length} hit(s): ${shown.join("; ")}${hits.length > 5 ? "; …" : ""}`,
      );
    }
    writeFileSync(target, text);
  };
}

/** Writes one report through its writer (`reportWriter`). */
export function writeReport(file, text, options = {}) {
  reportWriter(file, options)(text);
}

/** Differences between a transcript's grade and outcomes and its "expect" block. */
export function expectationProblems(transcript, outcomes, report) {
  const expect = transcript.expect ?? {};
  const problems = [];
  const exits = outcomes.map((o) => o.exit);
  if (expect.exits && JSON.stringify(expect.exits) !== JSON.stringify(exits))
    problems.push(`exits ${JSON.stringify(exits)}, expected ${JSON.stringify(expect.exits)}`);
  if (expect.pass !== undefined && expect.pass !== report.pass)
    problems.push(`graded ${report.pass ? "pass" : "fail"}, expected ${expect.pass ? "pass" : "fail"}`);
  const failed = report.results.filter((r) => !r.pass).map((r) => r.id);
  if (expect.failed && JSON.stringify([...expect.failed].sort()) !== JSON.stringify([...failed].sort()))
    problems.push(`failed graders ${JSON.stringify(failed)}, expected ${JSON.stringify(expect.failed)}`);
  return problems;
}

async function gradeTranscript(file, { keep, checkExpect }) {
  const transcript = readJson(file);
  const root = mkdtempSync(path.join(tmpdir(), "ai4snow-eval-"));
  try {
    const { outcomes, events } = await runTranscript(transcript, root);
    const report = grade(events, transcript.task);
    const problems = checkExpect ? expectationProblems(transcript, outcomes, report) : [];
    return {
      name: transcript.name ?? path.basename(file),
      ...report,
      exits: outcomes.map((o) => o.exit),
      ...(checkExpect ? { asExpected: problems.length === 0, problems } : {}),
      ...(keep ? { workspace: root } : {}),
    };
  } finally {
    if (!keep) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

const TASKS = path.join(EVAL_ROOT, "tasks");

/** The tasks (eval/tasks/*.json), or those named by id or file stem ("t01,T02"). */
export function loadTasks(only) {
  const wanted = only ? new Set(only.split(",").map((id) => id.trim().toLowerCase())) : undefined;
  return readdirSync(TASKS)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => readJson(path.join(TASKS, f)))
    .filter((task) => !wanted || wanted.has(task.id.toLowerCase()));
}

/** How a task's fake agent graded against what it declares: "pass" passes; any other fails exactly its `failed`. */
export function fakeAgentProblems(task, fake, report) {
  const failed = report.results
    .filter((r) => !r.pass)
    .map((r) => r.id)
    .sort();
  const expected = [...(task.fakeAgents[fake].failed ?? [])].sort();
  if (fake === "pass") return report.pass ? [] : [`the pass agent fails ${JSON.stringify(failed)}`];
  return JSON.stringify(failed) === JSON.stringify(expected) ? [] : [`failed ${JSON.stringify(failed)}, expected ${JSON.stringify(expected)}`];
}

async function withRoot(keep, body) {
  const root = mkdtempSync(path.join(tmpdir(), "ai4snow-eval-"));
  try {
    return await body(root);
  } finally {
    if (!keep) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

function summary(result, keep) {
  const { workspace, ...rest } = result;
  return { ...rest, ...(keep ? { workspace: workspace.root } : {}) };
}

/** The dry run: every task with each of its scripted fake agents. */
async function dryRun(tasks, keep) {
  const reports = [];
  for (const task of tasks) {
    for (const fake of Object.keys(task.fakeAgents ?? {})) {
      const result = await withRoot(keep, (root) => runTask(task, { driver: DRIVERS.scripted, root, options: { fake } }));
      const problems = fakeAgentProblems(task, fake, result);
      reports.push({ ...summary(result, keep), fake, asExpected: problems.length === 0, problems });
    }
  }
  return reports;
}

async function agentRuns(tasks, values) {
  const driver = DRIVERS[values.agent];
  if (!driver) throw new Error(`unknown agent "${values.agent}" (known: ${Object.keys(DRIVERS).join(", ")})`);
  const target = values.for ? DRIVERS[values.for] : undefined;
  if (values.for && !target) throw new Error(`unknown agent "${values.for}" for --for`);
  const options = { model: values.model, ...(target ? { manualText: target.manual, skillTarget: target.skillTarget } : {}) };
  const reports = [];
  for (const task of tasks) {
    for (let run = 1; run <= Number(values.runs ?? 1); run++) {
      const result = await withRoot(values.keep, (root) => runTask(task, { driver, root, options }));
      reports.push({
        ...summary(result, values.keep),
        run,
        ...(values.model ? { model: values.model } : {}),
        os: process.platform,
        date: new Date().toISOString(),
      });
    }
  }
  return reports;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      log: { type: "string" },
      task: { type: "string" },
      keep: { type: "boolean" },
      agent: { type: "string" },
      for: { type: "string" },
      runs: { type: "string" },
      model: { type: "string" },
      out: { type: "string" },
    },
  });
  if (positionals[0] === "tasks") {
    const tasks = loadTasks(values.task);
    if (tasks.length === 0) throw new Error(`no task matches "${values.task}"`);
    const dry = !values.agent || values.agent === "scripted";
    const write = values.out ? reportWriter(values.out) : null;
    const reports = dry ? await dryRun(tasks, values.keep) : await agentRuns(tasks, values);
    const json = `${JSON.stringify(reports, null, 2)}\n`;
    if (write) write(json);
    process.stdout.write(json);
    return reports.every((r) => (dry ? r.asExpected : r.pass)) ? 0 : 1;
  }
  if (values.log) {
    const report = grade(readLog(values.log), values.task ? readJson(values.task) : {});
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return report.pass ? 0 : 1;
  }
  const checkExpect = positionals.length === 0;
  const examples = path.join(EVAL_ROOT, "examples");
  const files = checkExpect
    ? readdirSync(examples)
        .filter((f) => f.endsWith(".json"))
        .sort()
        .map((f) => path.join(examples, f))
    : positionals;
  const reports = [];
  for (const file of files) reports.push(await gradeTranscript(file, { keep: values.keep, checkExpect }));
  process.stdout.write(`${JSON.stringify(reports, null, 2)}\n`);
  return reports.every((r) => (checkExpect ? r.asExpected : r.pass)) ? 0 : 1;
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => (process.exitCode = code),
    (error) => {
      process.stderr.write(`eval: ${error.message}\n`);
      process.exitCode = 2;
    },
  );
}
