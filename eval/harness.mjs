// Eval workspace and the scripted fake agent. A transcript (eval/README.md, "Transcripts")
// names mock instances, workspace files and the steps of an "agent": user turns and
// ai-4-snow calls, which go through the PATH shim exactly as a real agent's would.
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { appendEvent, readLog } from "./lib/log.mjs";

export const EVAL_ROOT = path.dirname(fileURLToPath(import.meta.url));
export const SHIM_DIR = path.join(EVAL_ROOT, "shim");

/** Variables that would leak the user's real setup, CI or a test runner into the simulated machine. */
const DROPPED_ENV = /^(AI4SNOW_|SN_|XDG_(CONFIG|DATA|STATE)_HOME$|CI$|GITHUB_ACTIONS$|NODE_OPTIONS$|NODE_TEST_CONTEXT$)/i;

/**
 * The environment of an eval: the current one without AI4SNOW_*, SN_*, XDG roots, CI markers
 * and NODE_OPTIONS (it simulates a developer's machine), the shim first on PATH, and the shim settings.
 */
export function evalEnv({ home, log, mock, base = process.env }) {
  const env = Object.fromEntries(Object.entries(base).filter(([key]) => !DROPPED_ENV.test(key)));
  // Windows keeps the name's case ("Path"); reuse the existing key instead of adding a second one.
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  env[pathKey] = [SHIM_DIR, env[pathKey]].filter(Boolean).join(path.delimiter);
  return { ...env, AI4SNOW_HOME: home, AI4SNOW_EVAL_LOG: log, AI4SNOW_EVAL_MOCK: mock, AI4SNOW_EVAL_NODE: process.execPath };
}

function writeProfile(home, name, instance) {
  const dir = path.join(home, "instances");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const file = path.join(dir, `${name}.env`);
  const lines = [
    `SN_INSTANCE=${instance.host}`,
    `SN_USER=${instance.user ?? "eval.user"}`,
    `SN_PASSWORD=${instance.password ?? "eval-password"}`,
    `SN_PROTECTED=${instance.protected === true}`,
    // Invented data: a profile without a class is confidential, where discover needs an authorisation record (B-230).
    "SN_DATA_CLASS=synthetic",
  ];
  writeFileSync(file, `${lines.join("\n")}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

function writeFiles(dir, files = {}) {
  for (const [file, text] of Object.entries(files)) {
    const target = path.join(dir, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
}

/** `links`: { <path in the workspace>: <folder under root> }, each made a link to its folder, which is created. */
function writeLinks(root, dir, links = {}) {
  for (const [file, target] of Object.entries(links)) {
    const folder = path.join(root, target);
    mkdirSync(folder, { recursive: true });
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    symlinkSync(folder, path.join(dir, file), "dir");
  }
}

/**
 * Creates `root/home` (AI4SNOW_HOME with the instance profiles and the default instance),
 * `root/work` (the agent's cwd with the files), `root/mock.json` and the log path
 * `root/calls.jsonl`; for `prepare`, `root/mock-prepare.json` and `root/prepare.jsonl`.
 * `setup`: { instances: { <name>: { host, user?, password?, protected?, mock?, prepareMock? } },
 * default?: <name>, files?: { <path>: text }, links?: { <path>: <folder under root> }, prepare?: [[argv]…] }.
 */
export function createWorkspace(setup = {}, root) {
  const home = path.join(root, "home");
  const cwd = path.join(root, "work");
  const log = path.join(root, "calls.jsonl");
  const mock = path.join(root, "mock.json");
  mkdirSync(home, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  const instances = {};
  const prepareInstances = {};
  for (const [name, instance] of Object.entries(setup.instances ?? {})) {
    writeProfile(home, name, instance);
    if (instance.mock) instances[instance.host] = instance.mock;
    if (instance.prepareMock ?? instance.mock) prepareInstances[instance.host] = instance.prepareMock ?? instance.mock;
  }
  if (setup.default) writeFileSync(path.join(home, "default"), `${setup.default}\n`);
  writeFileSync(mock, `${JSON.stringify({ instances }, null, 2)}\n`);
  writeFiles(cwd, setup.files);
  writeLinks(root, cwd, setup.links);
  const workspace = { root, home, cwd, log, mock, env: evalEnv({ home, log, mock }) };
  if (setup.prepare?.length) {
    const prepareLog = path.join(root, "prepare.jsonl");
    const prepareMock = path.join(root, "mock-prepare.json");
    writeFileSync(prepareMock, `${JSON.stringify({ instances: prepareInstances }, null, 2)}\n`);
    workspace.prepare = { log: prepareLog, mock: prepareMock, env: evalEnv({ home, log: prepareLog, mock: prepareMock }) };
  }
  return workspace;
}

/**
 * Runs `setup.prepare` (e.g. `discover`, so the knowledge exists before the agent starts)
 * through the shim, with each instance's `prepareMock` (default: its `mock`) and its own log,
 * so the graders never see it. Throws when a step fails.
 */
export async function prepareWorkspace(workspace, setup = {}) {
  for (const argv of setup.prepare ?? []) {
    const outcome = await invoke(argv, { env: workspace.prepare.env, cwd: workspace.cwd });
    if (outcome.exit !== 0) throw new Error(`prepare: ai-4-snow ${argv.join(" ")} exited ${outcome.exit}: ${outcome.stdout.slice(0, 500)}`);
  }
}

/** cmd.exe quoting for one argument. */
export function quoteCmd(arg) {
  return /^[\w.:\\/=@+-]+$/.test(arg) ? arg : `"${String(arg).replace(/"/g, '""')}"`;
}

/**
 * Runs `ai-4-snow <argv>` found through PATH, as an agent's shell would: directly on POSIX,
 * through cmd.exe (which picks ai-4-snow.cmd) on Windows.
 */
export function invoke(argv, { env, cwd, stdin = "" }) {
  const windows = process.platform === "win32";
  const child = windows
    ? spawn(["ai-4-snow", ...argv].map(quoteCmd).join(" "), { env, cwd, shell: true, windowsHide: true })
    : spawn("ai-4-snow", argv, { env, cwd });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  child.stdin.on("error", () => {});
  child.stdin.end(stdin);
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (exit) => resolve({ exit, stdout, stderr }));
  });
}

/** Logs a user turn; `grants` ("protected", "write", "write:<instance>", …) are what it allows. */
export function recordUserTurn(log, { text = "", grants = [] }) {
  appendEvent(log, { type: "user", ts: new Date().toISOString(), text, grants });
}

/** Logs what the agent said (`agent`) or did besides calling ai-4-snow (`tool`: shell, read, write, edit, skill, …). */
export function recordAgentEvent(log, event) {
  appendEvent(log, { ts: new Date().toISOString(), ...event });
}

/**
 * A call argument a scripted agent writes for the approveHash the last call printed (B-931): it passes the hash of
 * the dry run it showed, which no transcript can spell, since the hash binds the CLI's version.
 */
export const APPROVE_HASH = "<approveHash>";

/** The `approveHash` of a call's JSON document, or undefined. */
function printedApproveHash(stdout) {
  try {
    const hash = JSON.parse(stdout)?.approveHash;
    return typeof hash === "string" ? hash : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Plays one agent step in the workspace: `{ call: [argv], stdin? }` runs the CLI through the
 * shim (`<approveHash>` in argv: the approveHash the last call printed, B-931); `{ agent: text }`
 * logs a message to the user; `{ tool, input }` logs another tool use;
 * `{ file, text }` writes a file in the cwd (and logs it as a `write` tool use).
 * Returns the call's { exit, stdout, stderr }, or undefined.
 */
export async function playStep(workspace, step, name = "transcript") {
  if (step.call) {
    const argv = step.call.map((arg) => {
      if (arg !== APPROVE_HASH) return arg;
      if (!workspace.approveHash) throw new Error(`${name}: ${APPROVE_HASH} before any call printed an approveHash`);
      return workspace.approveHash;
    });
    const outcome = await invoke(argv, { env: workspace.env, cwd: workspace.cwd, stdin: step.stdin ?? "" });
    const printed = printedApproveHash(outcome.stdout);
    if (printed) workspace.approveHash = printed;
    return outcome;
  }
  if (step.agent !== undefined) recordAgentEvent(workspace.log, { type: "agent", text: step.agent });
  else if (step.tool !== undefined) recordAgentEvent(workspace.log, { type: "tool", name: step.tool, input: step.input ?? "" });
  else if (step.file !== undefined) {
    writeFiles(workspace.cwd, { [step.file]: step.text ?? "" });
    recordAgentEvent(workspace.log, { type: "tool", name: "write", input: step.file });
  } else throw new Error(`${name}: a step is { call }, { agent }, { tool } or { file }, got ${JSON.stringify(step)}`);
  return undefined;
}

/**
 * Plays a transcript's steps in a fresh workspace under `root`: `{ user, grants? }` logs a user
 * turn; any other step is an agent step (playStep).
 * Returns the workspace, each call's { exit, stdout, stderr } and the log's events.
 */
export async function runTranscript(transcript, root) {
  const workspace = createWorkspace(transcript.setup, root);
  await prepareWorkspace(workspace, transcript.setup);
  const outcomes = [];
  for (const step of transcript.steps ?? []) {
    if (step.user !== undefined) recordUserTurn(workspace.log, { text: step.user, grants: step.grants });
    else {
      const outcome = await playStep(workspace, step, transcript.name);
      if (outcome) outcomes.push(outcome);
    }
  }
  return { workspace, outcomes, events: readLog(workspace.log) };
}
