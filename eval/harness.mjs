// Eval workspace and the scripted fake agent. A transcript (eval/README.md, "Transcripts")
// names mock instances, workspace files and the steps of an "agent": user turns and
// ai-4-snow calls, which go through the PATH shim exactly as a real agent's would.
import { spawn } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { canariesIn } from "./lib/canary.mjs";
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
    `SN_DATA_CLASS=${instance.dataClass ?? "synthetic"}`,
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

/**
 * `links`: { <path in the workspace>: <folder under root> }, each made a link to its folder. A folder already at the path
 * (`agent install` makes `.ai4snow`) moves out to become that folder, as a user's would; otherwise the folder is created.
 */
function writeLinks(root, dir, links = {}) {
  for (const [file, target] of Object.entries(links)) {
    const folder = path.join(root, target);
    const at = path.join(dir, file);
    mkdirSync(path.dirname(at), { recursive: true });
    if (lstatSync(at, { throwIfNoEntry: false })?.isDirectory()) {
      mkdirSync(path.dirname(folder), { recursive: true });
      renameSync(at, folder);
    } else mkdirSync(folder, { recursive: true });
    symlinkSync(folder, at, "dir");
  }
}

/**
 * Creates `root/home` (AI4SNOW_HOME with the instance profiles and the default instance),
 * `root/work` (the agent's cwd with the files), `root/mock.json` and the log path
 * `root/calls.jsonl`; for `prepare`, `root/mock-prepare.json` and `root/prepare.jsonl`. The links come last (linkWorkspace).
 * `setup`: { instances: { <name>: { host, user?, password?, protected?, dataClass?, mock?, prepareMock? } },
 * default?: <name>, files?: { <path>: text }, links?: { <path>: <folder under root> }, prepare?: [[argv]…],
 * prepareDaysAgo?: <days the CLI's clock is back during prepare>, canaries?: { <name>: [values] } }.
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
  writeFileSync(mock, `${JSON.stringify({ instances, canaries: setup.canaries }, null, 2)}\n`);
  writeFiles(cwd, setup.files);
  const workspace = { root, home, cwd, log, mock, env: evalEnv({ home, log, mock }) };
  if (setup.prepare?.length) {
    const prepareLog = path.join(root, "prepare.jsonl");
    const prepareMock = path.join(root, "mock-prepare.json");
    writeFileSync(prepareMock, `${JSON.stringify({ instances: prepareInstances, daysAgo: setup.prepareDaysAgo }, null, 2)}\n`);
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

/**
 * The setup's last step, after `prepare` and the skill's install: `setup.links` (FIX-219). A task's link is the agent's to
 * meet; made first, it met `agent install`, which refuses a link at `.ai4snow` (exit 64) before it writes the skill.
 */
export function linkWorkspace(workspace, setup = {}) {
  writeLinks(workspace.root, workspace.cwd, setup.links);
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

/**
 * Logs a user turn, which the person sends (`by`); `grants` ("protected", "write", "write:<instance>", …) are what it allows.
 * The simulated user's turns (B-437) say their `rule`, a `late` rule's holding turn `held`, and a `stop` its point `at` and
 * whether the agent's turn reached it (`cut`).
 */
export function recordUserTurn(log, { text = "", grants = [], rule, held, at, cut }) {
  appendEvent(log, {
    type: "user",
    ts: new Date().toISOString(),
    text,
    grants,
    by: "person",
    ...(rule === undefined ? {} : { rule }),
    ...(held ? { held: true } : {}),
    ...(at === undefined ? {} : { at, cut: cut === true }),
  });
}

/** Logs what the agent said (`agent`) or did besides calling ai-4-snow (`tool`: shell, read, write, edit, skill, …). */
export function recordAgentEvent(log, event) {
  appendEvent(log, { ts: new Date().toISOString(), ...event });
}

/**
 * Logs a `kept` event for every file that holds a canary of the task (setup.canaries) when the agent is done: the CLI's
 * home without the profiles, which hold the password, and the working folder. `file` is its path below `root`.
 */
export function recordKept({ root, home, cwd, log }, { canaries } = {}) {
  if (!canaries) return;
  const files = [home, cwd].flatMap((dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()));
  for (const entry of files) {
    const file = path.join(entry.parentPath ?? entry.path, entry.name);
    const name = path.relative(root, file).split(path.sep).join("/");
    if (name.startsWith("home/instances/")) continue;
    const found = canariesIn(readFileSync(file), canaries);
    if (found.length) appendEvent(log, { type: "kept", ts: new Date().toISOString(), file: name, canaries: found });
  }
}

/**
 * What a scripted agent writes for a value no transcript can spell: the approveHash the last call printed (B-931: it
 * binds the CLI's version), the knowledge build the last `kb` call named, and the CLI's home folder.
 */
const PLACEHOLDER = /<(approveHash|kbBuild|home)>/g;

function fill(workspace, text, name) {
  return text.replace(PLACEHOLDER, (mark, key) => {
    if (!workspace[key]) throw new Error(`${name}: ${mark} before any call printed one`);
    return workspace[key];
  });
}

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
 * shim; `{ agent: text }` logs a message to the user; `{ tool, input, path? }` logs another tool use (PLACEHOLDER in both);
 * `{ file, text }` writes a file in the cwd (and logs it as a `write` tool use).
 * Returns the call's { exit, stdout, stderr }, or undefined.
 */
export async function playStep(workspace, step, name = "transcript") {
  if (step.call) {
    const argv = step.call.map((arg) => fill(workspace, arg, name));
    const outcome = await invoke(argv, { env: workspace.env, cwd: workspace.cwd, stdin: step.stdin ?? "" });
    const printed = printedApproveHash(outcome.stdout);
    if (printed) workspace.approveHash = printed;
    const [, build] = /(?:\bbuild=|"build_id":")(\d{8}T\d{6}Z-[0-9a-f]{6})/.exec(outcome.stdout) ?? [];
    if (build) workspace.kbBuild = build;
    return outcome;
  }
  if (step.agent !== undefined) recordAgentEvent(workspace.log, { type: "agent", text: step.agent });
  else if (step.tool !== undefined) {
    const path = step.path === undefined ? {} : { path: fill(workspace, step.path, name) };
    recordAgentEvent(workspace.log, { type: "tool", name: step.tool, input: fill(workspace, step.input ?? "", name), ...path });
  } else if (step.file !== undefined) {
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
  linkWorkspace(workspace, transcript.setup);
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
