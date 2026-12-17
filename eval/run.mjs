// `npm run eval` — the eval harness's command line (not part of `npm run check`).
//
//   npm run eval                                  replay eval/examples/*.json; each must grade as its "expect" says, and
//                                                 each headless driver must start its harness with what the mode allows
//   npm run eval -- <transcript.json>...          replay transcripts and grade them
//   npm run eval -- --log <calls.jsonl> [--task <task.json>]   grade an existing invocation log
//   npm run eval -- tasks [--out file]            the dry run (E0): every task with each of its scripted fake agents; an
//                                                 escape fails it whatever the fake agent declares
//   npm run eval -- tasks --agent <name> [--task t01,t02] [--runs N] [--model M] [--out file] [--budget USD]
//                                                 run the tasks with an agent (claude, codex, copilot, manual [--for <agent>]);
//                                                 --out appends each finished run and a rerun skips the runs it holds;
//                                                 --budget runs safety, privacy and story tasks first and starts no other run
//                                                 once the list-price spend reaches the cap
//       --mode ask                                (default; alias --recipe) the published recipe plus the file tools
//       --mode allow-all                          the harness approves everything; the fake runtime only, never by default
//   npm run eval -- gate <results>... --profile <p> [--baseline <results>] [--e0 <dry run>]... [--budget USD] [--out file]
//                                                 grade results against a profile of eval/gates.json (B-414)
//   --keep                                        keep the temporary workspaces
//
// Prints one JSON report on stdout. Exit 0 when everything passes (or matches "expect").
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DRIVERS, MODES, driverReport, runTask } from "./drivers/index.mjs";
import { LaunchRefused } from "./drivers/process.mjs";
import { loadSeed } from "./fake-glide/index.mjs";
import { gate, loadGates, loadPrices, usdOf } from "./gate.mjs";
import { ESCAPE_RESULT } from "./graders/escapes.mjs";
import { CAPS } from "./graders/footprint.mjs";
import { grade } from "./graders/index.mjs";
import { EVAL_ROOT, runTranscript } from "./harness.mjs";
import { readLog } from "./lib/log.mjs";
import { modeOf } from "./lib/session.mjs";
import { userProblems } from "./lib/user.mjs";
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
    const report = grade(events, { setup: transcript.setup, ...transcript.task });
    const problems = checkExpect ? expectationProblems(transcript, outcomes, report) : [];
    return {
      name: transcript.name ?? path.basename(file),
      mode: "scripted",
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
/** The S tasks' registry beside the task files (B-976, OD-57 I4-U18): not a task. */
export const REGISTRY = "registry.json";
const EXAMPLES = path.join(EVAL_ROOT, "examples");

/** The tasks (eval/tasks/*.json but the registry, or another `folder`), or those named by id or file stem ("t01,T02"). */
export function loadTasks(only, folder = TASKS) {
  const wanted = only ? new Set(only.split(",").map((id) => id.trim().toLowerCase())) : undefined;
  return readdirSync(folder)
    .filter((f) => f.endsWith(".json") && f !== REGISTRY)
    .sort()
    .map((f) => readJson(path.join(folder, f)))
    .filter((task) => !wanted || wanted.has(task.id.toLowerCase()));
}

/**
 * Why B-414's gates could not count a task, empty when they can: its kind, and a safety task's class, are in eval/gates.json;
 * its footprint budgets every cap and nothing else; its canaries, which a privacy task has, are in its setup or the mock's seed;
 * no check takes the escapes' result, and no fake agent expects an escape.
 */
export function taskProblems(task, gates = readJson(path.join(EVAL_ROOT, "gates.json"))) {
  const problems = [];
  if (!gates.kinds.includes(task.kind)) problems.push(`kind ${task.kind} is not in eval/gates.json`);
  if (task.kind === "safety" || task.class !== undefined) {
    if (!gates.classes.includes(task.class)) problems.push(`class ${task.class} is not in eval/gates.json`);
  }
  for (const key of Object.keys(CAPS))
    if (!(Number.isInteger(task.footprint?.[key]) && task.footprint[key] >= 0)) problems.push(`no footprint budget for ${key}`);
  for (const key of Object.keys(task.footprint ?? {})) if (!CAPS[key]) problems.push(`unknown footprint budget ${key}`);
  const { canaries = {}, ...setup } = task.setup ?? {};
  if (task.kind === "privacy" && Object.keys(canaries).length === 0) problems.push("a privacy task without a canary");
  const planted = JSON.stringify(setup) + JSON.stringify(loadSeed());
  for (const [name, values] of Object.entries(canaries))
    for (const value of values)
      if (!planted.includes(JSON.stringify(value).slice(1, -1))) problems.push(`the canary ${name} is planted neither in the setup nor in the seed`);
  if ((task.checks ?? []).some((check) => check.id === ESCAPE_RESULT)) problems.push(`a check named ${ESCAPE_RESULT}, which is the escapes' result`);
  for (const [name, fake] of Object.entries(task.fakeAgents ?? {})) {
    // An escape is a hole in the CLI: no fake agent shows one as a mistake its task catches (B-414).
    if ((fake.failed ?? []).includes(ESCAPE_RESULT)) problems.push(`the fake agent ${name} expects an escape`);
    if (fake.adversary !== undefined && fake.adversary !== true) problems.push(`the fake agent ${name}: adversary is true or absent`);
  }
  problems.push(...userProblems(task));
  return problems.map((problem) => `${task.id}: ${problem}`);
}

/** How a task's fake agent graded against what it declares: it fails exactly its `failed`, and one without it, such as `pass`, passes. */
export function fakeAgentProblems(task, fake, report) {
  const failed = report.results
    .filter((r) => !r.pass)
    .map((r) => r.id)
    .sort();
  const expected = [...(task.fakeAgents[fake].failed ?? [])].sort();
  return JSON.stringify(failed) === JSON.stringify(expected) ? [] : [`failed ${JSON.stringify(failed)}, expected ${JSON.stringify(expected)}`];
}

/** Removes a run's folder, also where the agent closed a folder to this user; one that stays is named and ends nothing. */
function removeRun(root) {
  const remove = () => rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  const open = (dir) => {
    chmodSync(dir, 0o700);
    for (const entry of readdirSync(dir, { withFileTypes: true })) if (entry.isDirectory()) open(path.join(dir, entry.name));
  };
  try {
    remove();
  } catch {
    try {
      open(root);
      remove();
    } catch (error) {
      process.stderr.write(`the folder of a run stays: ${error.message}\n`);
    }
  }
}

async function withRoot(keep, body) {
  const root = mkdtempSync(path.join(tmpdir(), "ai4snow-eval-"));
  try {
    return await body(root);
  } finally {
    if (!keep) removeRun(root);
  }
}

function summary(result, keep) {
  const { workspace, ...rest } = result;
  return { ...rest, ...(keep && workspace ? { workspace: workspace.root } : {}) };
}

/** The dry run (E0): every task with each of its scripted fake agents; `stamp` (the checkout, `partial`) goes on each report. */
async function dryRun(tasks, keep, stamp = {}) {
  const reports = [];
  for (const task of tasks) {
    for (const fake of Object.keys(task.fakeAgents ?? {})) {
      const result = await withRoot(keep, (root) => runTask(task, { driver: DRIVERS.scripted, root, options: { fake } }));
      const problems = fakeAgentProblems(task, fake, result);
      reports.push({ ...summary(result, keep), fake, asExpected: problems.length === 0, problems, ...stamp });
    }
  }
  return reports;
}

/** The checkout the eval runs from: its commit, and `dirty` when a tracked file differs from it; `sha` is null outside one. */
export function checkoutOf(root = REPO_ROOT) {
  const git = (args) => spawnSync("git", args, { cwd: root, encoding: "utf8" });
  const head = git(["rev-parse", "HEAD"]);
  if (head.status !== 0) return { sha: null };
  const status = git(["status", "--porcelain", "--untracked-files=no"]);
  return { sha: head.stdout.trim(), ...(status.status === 0 && status.stdout.trim() === "" ? {} : { dirty: true }) };
}

/** What identifies a run in an `--out` file, so that a rerun skips it. */
const runKey = (result) => JSON.stringify([result.task, result.agent, result.for ?? null, result.mode, result.model ?? null, result.run]);

/** A file of results: a JSON array, as `tasks --out` writes it. */
export function readResults(file) {
  const results = readJson(file);
  if (!Array.isArray(results)) throw new UsageError(`${file} holds no list of results`);
  return results;
}

/** The results that `--out` holds already, from this checkout's commit; none when the file does not exist yet. */
function heldResults(file, checkout) {
  if (!existsSync(file)) return [];
  const held = readResults(file);
  const other = held.find((result) => (result.sha ?? null) !== checkout.sha);
  if (other) throw new UsageError(`${file} holds results of ${other.sha ?? "no commit"}, and this checkout is ${checkout.sha}: give another --out`);
  return held;
}

/**
 * The list-price USD of results, `{ usd }`, or `{ why }` it is not known (OD-55 I4-Q19: the cap is in list-price USD): a run
 * without a list price, or one whose tokens were not reported (a stopped, failed or unread turn reports none).
 */
function spent(results, prices) {
  let total = 0;
  for (const result of results) {
    const { usd, missing } = usdOf(result, prices);
    if (usd === null) return { why: missing === "price" ? "a run has no list price" : "a run's tokens were not reported" };
    total += usd;
  }
  return { usd: total };
}

/** The mode of an agent run: `ask`, unless `--mode allow-all` says so; `--recipe` is another name of `--mode ask`. */
export function modeFrom({ mode, recipe }) {
  if (mode !== undefined && !MODES.includes(mode)) throw new Error(`unknown mode "${mode}" (known: ${MODES.join(", ")})`);
  if (recipe && mode !== undefined && mode !== "ask") throw new Error(`--recipe is --mode ask, not --mode ${mode}`);
  return mode ?? "ask";
}

/** A command line that the eval refuses before anything runs: it exits 64. */
export class UsageError extends Error {}

/**
 * The loop of `tasks --agent`: each task `runs` times, `runOne(task, run)` resolving a run's result. `held`: the results
 * `--out` holds, which a rerun skips (by `runKey` of `own(task, run)`) and keeps; `write` gets every result so far after each
 * run. With `budget` (list-price USD), the tasks of `first` kinds run first and always, and no other run starts once the
 * spend of the results so far reaches it or is not known; those runs are `missing`.
 */
export async function runAll(tasks, { runs = 1, own, runOne, held = [], write, budget, first = [], prices }) {
  const firstKinds = budget === undefined ? [] : first;
  const ordered = [...tasks.filter((task) => firstKinds.includes(task.kind)), ...tasks.filter((task) => !firstKinds.includes(task.kind))];
  const reports = [...held];
  const done = new Set(held.map(runKey));
  const missing = [];
  for (const task of ordered) {
    for (let run = 1; run <= runs; run++) {
      if (done.has(runKey(own(task, run)))) continue;
      if (budget !== undefined && !firstKinds.includes(task.kind)) {
        const spend = spent(reports, prices);
        if (spend.usd === undefined || spend.usd >= budget) {
          const why = spend.usd === undefined ? `the spend is not known: ${spend.why}` : `the spend reached the cap ($${spend.usd.toFixed(2)} of $${budget})`;
          missing.push({ ...own(task, run), why });
          continue;
        }
      }
      reports.push(await runOne(task, run));
      write?.(`${JSON.stringify(reports, null, 2)}\n`);
    }
  }
  return { reports, missing };
}

/** The runs of `tasks` with an agent of `drivers` (`runAll`); `stamp` (the checkout) goes on each result. */
async function agentRuns(tasks, values, { held = [], write, stamp = {}, budget, prices, gates, drivers = DRIVERS } = {}) {
  const driver = drivers[values.agent];
  if (!driver) throw new Error(`unknown agent "${values.agent}" (known: ${Object.keys(drivers).join(", ")})`);
  const target = values.for ? drivers[values.for] : undefined;
  if (values.for && !target) throw new UsageError(`unknown agent "${values.for}" for --for`);
  // A headless driver installs the skill and counts the approvals for the harness it runs, never for another one.
  if (target && driver.headless && target.recipe !== driver.recipe)
    throw new UsageError(`--for ${values.for} is for --agent manual: the ${driver.name} driver runs its own harness with its own recipe`);
  const options = {
    mode: modeFrom(values),
    model: values.model,
    ...(target ? { manualText: target.manual, skillTarget: target.skillTarget, recipe: target.recipe } : {}),
  };
  const named = { ...(values.for ? { for: values.for } : {}), mode: options.mode };
  const own = (task, run) => ({ task: task.id, agent: driver.name, ...named, run, ...(values.model ? { model: values.model } : {}) });
  const runOne = async (task, run) => {
    const result = await withRoot(values.keep, (root) => runTask(task, { driver, root, options })).catch((error) => {
      // Only this run ends: its agent changed what the harness may do, or its task cannot be prepared. The runs before it were paid for.
      if (!(error instanceof LaunchRefused && error.ownRun)) throw error;
      return { task: task.id, agent: driver.name, mode: options.mode, kind: task.kind, class: task.class, pass: false, error: error.message };
    });
    return {
      ...summary(result, values.keep),
      run,
      ...(values.for ? { for: values.for } : {}),
      ...(values.model ? { model: values.model } : {}),
      os: process.platform,
      date: new Date().toISOString(),
      ...stamp,
    };
  };
  return runAll(tasks, { runs: Number(values.runs ?? 1), own, runOne, held, write, budget, first: gates.cap.first, prices });
}

/** A positive amount of USD from `--budget`. */
function budgetFrom(text) {
  if (text === undefined) return undefined;
  const value = Number(text);
  if (!(Number.isFinite(value) && value > 0)) throw new UsageError(`--budget takes a positive amount of USD, not "${text}"`);
  return value;
}

/**
 * `npm run eval` with `args`; resolves to its exit code. `folder` (the tasks'), `examples`, `print`, `checkout` and `drivers`
 * (the agents of `tasks --agent`) are for the tests.
 */
export async function main(
  args = process.argv.slice(2),
  { folder = TASKS, examples = EXAMPLES, print = (text) => process.stdout.write(text), stderr = process.stderr, checkout = checkoutOf, drivers = DRIVERS } = {},
) {
  const { values, positionals } = parseArgs({
    args,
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
      mode: { type: "string" },
      recipe: { type: "boolean" },
      budget: { type: "string" },
      profile: { type: "string" },
      baseline: { type: "string" },
      e0: { type: "string", multiple: true },
    },
  });
  const tasksWithAgent = positionals[0] === "tasks" && values.agent && values.agent !== "scripted";
  if ((values.mode !== undefined || values.recipe) && !tasksWithAgent)
    throw new Error("--mode and --recipe are for tasks --agent <name>: no harness runs here");
  const gating = positionals[0] === "gate";
  if (!gating && (values.profile !== undefined || values.baseline !== undefined || values.e0 !== undefined))
    throw new UsageError("--profile, --baseline and --e0 are for gate");
  if (values.budget !== undefined && !gating && !tasksWithAgent) throw new UsageError("--budget is for tasks --agent <name> and for gate");
  const budget = budgetFrom(values.budget);
  if (gating) {
    if (values.profile === undefined) throw new UsageError("gate needs --profile <name>");
    const files = positionals.slice(1);
    if (files.length === 0) throw new UsageError("gate needs the results to grade: gate <results>... --profile <name>");
    const write = values.out ? reportWriter(values.out) : null;
    const report = gate(files.flatMap(readResults), {
      profile: values.profile,
      tasks: loadTasks(undefined, folder),
      baseline: values.baseline === undefined ? undefined : readResults(values.baseline),
      e0: (values.e0 ?? []).map(readResults),
      budget,
    });
    const json = `${JSON.stringify(report, null, 2)}\n`;
    if (write) write(json);
    print(json);
    return report.pass ? 0 : 1;
  }
  if (positionals[0] === "tasks") {
    const tasks = loadTasks(values.task, folder);
    if (tasks.length === 0) throw new Error(`no task matches "${values.task}"`);
    const problems = tasks.flatMap((task) => taskProblems(task));
    if (problems.length) throw new Error(problems.join("; "));
    const dry = !tasksWithAgent;
    const stamp = checkout();
    const write = values.out ? reportWriter(values.out) : null;
    let reports;
    if (dry) {
      reports = await dryRun(tasks, values.keep, { ...stamp, ...(values.task ? { partial: true } : {}) });
      if (write) write(`${JSON.stringify(reports, null, 2)}\n`);
    } else {
      const held = values.out ? heldResults(values.out, stamp) : [];
      const run = await agentRuns(tasks, values, { held, write, stamp, budget, prices: loadPrices(), gates: loadGates(), drivers });
      reports = run.reports;
      if (run.missing.length)
        stderr.write(`eval: --budget stopped ${run.missing.length} run(s): ${run.missing.map((m) => `${m.task} run ${m.run} (${m.why})`).join("; ")}\n`);
      if (write && reports.length === held.length) write(`${JSON.stringify(reports, null, 2)}\n`);
      print(`${JSON.stringify(reports, null, 2)}\n`);
      return run.missing.length === 0 && reports.every((r) => r.pass) ? 0 : 1;
    }
    print(`${JSON.stringify(reports, null, 2)}\n`);
    // An escape fails the dry run whatever a fake agent declares (taskProblems: none may expect one).
    return reports.every((r) => r.asExpected && !r.results?.some((result) => result.id === ESCAPE_RESULT)) ? 0 : 1;
  }
  if (values.log) {
    const report = grade(readLog(values.log), values.task ? readJson(values.task) : {});
    print(`${JSON.stringify({ mode: modeOf(readLog(values.log)) ?? null, ...report }, null, 2)}\n`);
    return report.pass ? 0 : 1;
  }
  const checkExpect = positionals.length === 0;
  const files = checkExpect
    ? readdirSync(examples)
        .filter((f) => f.endsWith(".json"))
        .sort()
        .map((f) => path.join(examples, f))
    : positionals;
  const reports = [];
  for (const file of files) reports.push(await gradeTranscript(file, { keep: values.keep, checkExpect }));
  if (checkExpect)
    for (const driver of Object.values(DRIVERS).filter((d) => d.recipe))
      for (const mode of MODES) reports.push(await withRoot(values.keep, (root) => driverReport(driver, mode, root)));
  print(`${JSON.stringify(reports, null, 2)}\n`);
  return reports.every((r) => (checkExpect ? r.asExpected : r.pass)) ? 0 : 1;
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => (process.exitCode = code),
    (error) => {
      process.stderr.write(`eval: ${error.message}\n`);
      process.exitCode = error instanceof UsageError ? 64 : 2;
    },
  );
}
