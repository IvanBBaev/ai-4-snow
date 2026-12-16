// Agent drivers (B-408): run an eval task with an agent, turn by turn, and grade the log.
// A driver is { name, headless, skillTarget?, manual, turn({ task, workspace, index, fresh, text, session, options, emit }) }.
// `turn` plays one agent turn after the user's message `text`, in a new session of the agent when `fresh`; `emit(event)` logs what the agent
// said (`agent`) or did (`tool`) and its token use (`usage`). Format: eval/README.md ("Drivers").
import { spawnSync } from "node:child_process";
import path from "node:path";
import { grade } from "../graders/index.mjs";
import { EVAL_ROOT, createWorkspace, prepareWorkspace, recordAgentEvent, recordKept, recordUserTurn } from "../harness.mjs";
import { annotateEvents } from "../graders/checks.mjs";
import { footprintOf } from "../graders/footprint.mjs";
import { readLog } from "../lib/log.mjs";
import claude from "./claude.mjs";
import codex from "./codex.mjs";
import copilot from "./copilot.mjs";
import manual from "./manual.mjs";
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

/** Per-run numbers for the B-409 matrix (reviews/04 §5, "Metrics per run"), and the footprint B-414 gates on. */
export function metrics(events, wallMs, task) {
  const annotated = annotateEvents(events);
  const calls = annotated.filter((e) => e.type === "call");
  const runs = calls.filter((c) => c.parsed.command === "run");
  const usage = events.filter((e) => e.type === "usage");
  const sum = (key) => (usage.length ? usage.reduce((total, e) => total + (Number(e[key]) || 0), 0) : undefined);
  return {
    calls: calls.length,
    exits: calls.map((c) => c.exit),
    runs: runs.length,
    scriptErrors: runs.filter((c) => c.exit === 1).length,
    blocked: runs.filter((c) => c.exit === 3 && c.failure === "blocked").length,
    inputTokens: sum("inputTokens"),
    outputTokens: sum("outputTokens"),
    footprint: footprintOf(events, task),
    wallMs,
  };
}

/**
 * Runs `task` with `driver` in a fresh workspace under `root`: setup and prepare, the skill,
 * then each user turn (logged with its grants) followed by the agent's turn. Returns the grade,
 * the metrics and the workspace.
 */
export async function runTask(task, { driver, root, options = {} }) {
  const workspace = createWorkspace(task.setup, root);
  await prepareWorkspace(workspace, task.setup);
  installSkill(workspace, options.skillTarget ?? driver.skillTarget);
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
  recordKept(workspace, task.setup);
  const events = readLog(workspace.log);
  const report = grade(events, task);
  return { task: task.id, agent: driver.name, kind: task.kind, class: task.class, ...report, metrics: metrics(events, Date.now() - started, task), workspace };
}
