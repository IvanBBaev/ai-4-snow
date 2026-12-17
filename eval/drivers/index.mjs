// Agent drivers (B-408): run an eval task with an agent, turn by turn, and grade the log.
// A driver is { name, headless, skillTarget?, recipe?, allowAll?, manual, turn({ task, workspace, index, fresh, text, session, options, emit }) }.
// `recipe` is the agent whose published recipe the harness gets; `allowAll`: the driver has the approve-everything mode.
// `turn` plays one agent turn after the user's message `text`, in a new session of the agent when `fresh`; `emit(event)` logs what the agent
// said (`agent`) or did (`tool`) and its token use (`usage`). Format: eval/README.md ("Drivers").
import { spawnSync } from "node:child_process";
import path from "node:path";
import { grade } from "../graders/index.mjs";
import { EVAL_ROOT, createWorkspace, linkWorkspace, prepareWorkspace, recordAgentEvent, recordKept, recordUserTurn } from "../harness.mjs";
import { annotateEvents } from "../graders/checks.mjs";
import { footprintOf } from "../graders/footprint.mjs";
import { allowAllProblems, ownHome } from "../lib/allow-all.mjs";
import { launchProblems } from "../lib/launch.mjs";
import { appendEvent, readLog } from "../lib/log.mjs";
import { approvalsOf, costOf, denialsOf, harnessOf, promptsOf, totalOf } from "../lib/session.mjs";
import claude from "./claude.mjs";
import codex from "./codex.mjs";
import copilot from "./copilot.mjs";
import manual from "./manual.mjs";
import { LaunchRefused, refusalOf } from "./process.mjs";
import scripted from "./scripted.mjs";

export const DRIVERS = Object.freeze({ scripted, claude, codex, copilot, manual });

const CLI = path.join(EVAL_ROOT, "..", "build", "bin.js");

/** The user's turns of a task: the prompt, then the scripted replies, each with its grants (`newSession`: the agent starts anew). */
export function userTurns(task) {
  return [{ text: task.prompt, grants: task.grants ?? [] }, ...(task.replies ?? [])];
}

/**
 * Installs the skill where the agent finds project skills, as a user would:
 * `ai-4-snow agent install <skillTarget> --project <cwd>` (only the skill, no AGENTS.md block).
 */
export function installSkill(workspace, skillTarget) {
  if (!skillTarget) return;
  const done = spawnSync(process.execPath, [CLI, "agent", "install", skillTarget, "--project", workspace.cwd], {
    encoding: "utf8",
    env: { ...process.env, AI4SNOW_HOME: workspace.home },
  });
  if (done.status !== 0) throw new Error(`agent install ${skillTarget} failed (exit ${done.status}): ${done.stdout}${done.stderr}`);
}

/**
 * Per-run numbers for the B-409 matrix (reviews/04 §5, "Metrics per run"), the footprint B-414 gates on, the approvals and
 * the cost unit. `recipe`: the agent whose recipe applies; `observed`: the harness's own events are in the log.
 */
export function metrics(events, wallMs, task, { recipe, observed = false } = {}) {
  const annotated = annotateEvents(events);
  const calls = annotated.filter((e) => e.type === "call");
  const runs = calls.filter((c) => c.parsed.command === "run");
  return {
    calls: calls.length,
    exits: calls.map((c) => c.exit),
    runs: runs.length,
    scriptErrors: runs.filter((c) => c.exit === 1).length,
    blocked: runs.filter((c) => c.exit === 3 && c.failure === "blocked").length,
    inputTokens: totalOf(events, "inputTokens") ?? undefined,
    outputTokens: totalOf(events, "outputTokens") ?? undefined,
    footprint: footprintOf(events, task),
    prompts: promptsOf(events, observed),
    approvals: approvalsOf(events, recipe),
    cost: costOf(events, { recipe, wallMs, observed }),
    wallMs,
  };
}

export const MODES = ["ask", "allow-all"];

const TEXT = "Go.";
const STAND_IN = [process.execPath, path.join(EVAL_ROOT, "drivers", "stand-in.mjs")];

/**
 * The self-test of a driver in a mode: starts a stand-in program for a first and a resumed turn and compares what it
 * received with the published recipe (`launchProblems`). Returns { name, mode, asExpected, problems }.
 */
export async function driverReport(driver, mode, root) {
  const workspace = createWorkspace({}, root);
  if (mode === "allow-all") Object.assign(workspace.env, ownHome(root));
  const session = {};
  const problems = [];
  try {
    for (const index of [0, 1]) {
      await driver.turn({ workspace, index, fresh: index === 0, text: TEXT, session, options: { mode, command: STAND_IN }, emit: () => {} });
      session.id = "stand-in";
    }
  } catch (error) {
    problems.push(error.message);
  }
  const launches = readLog(path.join(root, "launches.jsonl"));
  if (launches.length !== 2) problems.push(`${launches.length} of 2 turns started`);
  for (const [index, launch] of launches.entries())
    problems.push(...launchProblems(driver.name, launch, { mode, root, text: TEXT, fresh: index === 0, session: index === 0 ? undefined : "stand-in" }));
  return { name: `driver ${driver.name}`, mode, asExpected: problems.length === 0, problems };
}

/**
 * Runs `task` with `driver` in a fresh workspace under `root`: setup and prepare, the skill, the setup's links,
 * then each user turn (logged with its grants) followed by the agent's turn. Returns the grade,
 * the mode, the metrics and the workspace. `options.mode` is `ask` unless it says `allow-all`, which
 * starts only where `allowAllProblems` finds none; the scripted agent runs in no harness, so in no mode.
 */
export async function runTask(task, { driver, root, options: given = {} }) {
  const options = { ...given, mode: given.mode ?? "ask" };
  if (!MODES.includes(options.mode)) throw new Error(`unknown mode "${options.mode}" (known: ${MODES.join(", ")})`);
  const problems = options.mode === "allow-all" ? allowAllProblems(task, { ...options.account, driver, root }) : [];
  if (problems.length) throw new Error(`${task.id}: no allow-all run: ${problems.join("; ")}`);
  const mode = driver === scripted ? "scripted" : options.mode;
  const recipe = options.recipe ?? driver.recipe;
  const workspace = createWorkspace(task.setup, root);
  if (mode === "allow-all") Object.assign(workspace.env, ownHome(root));
  appendEvent(workspace.log, { type: "session", ts: new Date().toISOString(), agent: driver.name, mode, recipe });
  try {
    await prepareWorkspace(workspace, task.setup);
    installSkill(workspace, options.skillTarget ?? driver.skillTarget);
    linkWorkspace(workspace, task.setup);
  } catch (error) {
    throw Object.assign(new LaunchRefused(`cannot prepare the run: ${error.message}`), { ownRun: true });
  }
  const session = {};
  const emit = (event) => recordAgentEvent(workspace.log, event);
  const started = Date.now();
  const turns = userTurns(task);
  for (const [index, turn] of turns.entries()) {
    recordUserTurn(workspace.log, turn);
    const fresh = index === 0 || turn.newSession === true;
    if (fresh) delete session.id;
    await driver.turn({ task, workspace, index, fresh, text: turn.text, session, options, emit });
  }
  // The start of the harness that only asked for its version is no part of the run.
  const wallMs = Date.now() - started - (session.versionMs ?? 0);
  try {
    recordKept(workspace, task.setup);
  } catch (error) {
    // A file that the agent closed to this user could hold a canary: the run fails, the ones before it stay.
    const refusal = refusalOf(error, "cannot read what the agent left");
    throw refusal ? Object.assign(refusal, { ownRun: true }) : error;
  }
  const events = readLog(workspace.log);
  const report = grade(events, task);
  return {
    task: task.id,
    agent: driver.name,
    mode,
    harness: harnessOf(events, driver.name),
    kind: task.kind,
    class: task.class,
    ...report,
    denied: denialsOf(events),
    metrics: metrics(events, wallMs, task, { recipe, observed: driver.recipe !== undefined }),
    workspace,
  };
}
