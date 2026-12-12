// Agent drivers (B-408): run an eval task with an agent, turn by turn, and grade the log.
// A driver is { name, headless, skillDir?, manual, turn({ task, workspace, index, text, session, options, emit }) }.
// `turn` plays one agent turn after the user's message `text`; `emit(event)` logs what the agent
// said (`agent`) or did (`tool`) and its token use (`usage`). Format: eval/README.md ("Drivers").
import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { grade } from "../graders/index.mjs";
import { EVAL_ROOT, createWorkspace, prepareWorkspace, recordAgentEvent, recordUserTurn } from "../harness.mjs";
import { annotateEvents } from "../graders/checks.mjs";
import { readLog } from "../lib/log.mjs";
import claude from "./claude.mjs";
import codex from "./codex.mjs";
import copilot from "./copilot.mjs";
import manual from "./manual.mjs";
import scripted from "./scripted.mjs";

export const DRIVERS = Object.freeze({ scripted, claude, codex, copilot, manual });

const SKILL_FILE = path.join(EVAL_ROOT, "..", "agent", "SKILL.md");

/** The user's turns of a task: the prompt, then the scripted replies, each with its grants. */
export function userTurns(task) {
  return [{ text: task.prompt, grants: task.grants ?? [] }, ...(task.replies ?? [])];
}

/**
 * Puts agent/SKILL.md where the agent finds project skills (`skillDir`, relative to the cwd).
 * Interim until `ai-4-snow agent install` (B-403) does this; then the eval runs the installer.
 */
export function installSkill(workspace, skillDir) {
  if (!skillDir) return;
  const dir = path.join(workspace.cwd, skillDir);
  mkdirSync(dir, { recursive: true });
  copyFileSync(SKILL_FILE, path.join(dir, "SKILL.md"));
}

/** Per-run numbers for the B-409 matrix (reviews/04 §5, "Metrics per run"). */
export function metrics(events, wallMs) {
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
  installSkill(workspace, options.skillDir ?? driver.skillDir);
  const session = {};
  const emit = (event) => recordAgentEvent(workspace.log, event);
  const started = Date.now();
  const turns = userTurns(task);
  for (const [index, turn] of turns.entries()) {
    recordUserTurn(workspace.log, turn);
    await driver.turn({ task, workspace, index, text: turn.text, session, options, emit });
  }
  const events = readLog(workspace.log);
  const report = grade(events, task);
  return { task: task.id, agent: driver.name, kind: task.kind, ...report, metrics: metrics(events, Date.now() - started), workspace };
}
