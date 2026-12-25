// Runs a headless agent CLI for one turn and streams its JSONL stdout line by line, so each
// event is logged when it happens (between the shim's call events, in order).
import { spawn, spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { quoteCmd } from "../harness.mjs";
import { endRunningCalls, runningCalls } from "../lib/calls.mjs";
import { SESSION_FILES, dropShadowed, harnessEnv, launchOf, launchProblems } from "../lib/launch.mjs";

/** Default limit for one agent turn. */
export const TURN_TIMEOUT_MS = 15 * 60 * 1000;
/** How long a stopped harness may take to end before it is killed, and its output to end after it. */
const GRACE_MS = 5000;
/** How long killed programs may take to be gone. */
const GONE_MS = 1000;
/** How long the calls that a harness started may run on after it exited, to finish and log, before they are ended (FIX-277). */
const CALL_GRACE_MS = 10_000;
/** How long a call that was stopped may take to end: the CLI ends within 6 s of a stop (B-033), and the shim logs it then. */
const STOPPED_CALL_MS = 7000;

/** Signals a child and what it started: its process group (it leads one), or its tree on Windows, where that always kills. */
function signalTree(child, signal) {
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true });
  else
    try {
      process.kill(-child.pid, signal);
    } catch {
      /* the group has ended */
    }
}

/** Resolves when no program of the group that `child` led is left, which is a moment after the kill; at the latest after `ms`. */
async function groupGone(child, ms) {
  for (const limit = Date.now() + ms; Date.now() < limit; await delay(10))
    try {
      process.kill(-child.pid, 0);
    } catch {
      return;
    }
}

/** Whether a program of the group that `child` led runs. */
function groupAlive(child) {
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Resolves when no call runs, at the latest after `ms`. */
async function callsDone(calls, ms) {
  for (const limit = Date.now() + ms; calls.running() > 0 && Date.now() < limit;) await delay(50);
}

/**
 * Stops the harness when this process is stopped: a group of its own does not get the terminal's Ctrl-C. Returns the undo.
 * `runs` says whether its programs may be signalled still.
 */
function stopWithUs(child, runs) {
  const handlers = ["SIGINT", "SIGTERM", "SIGHUP"].map((signal) => [
    signal,
    () => {
      if (runs()) signalTree(child, "SIGKILL");
      undo();
      process.kill(process.pid, signal);
    },
  ]);
  const undo = () => handlers.forEach(([signal, handler]) => process.off(signal, handler));
  for (const [signal, handler] of handlers) process.on(signal, handler);
  return undo;
}

/**
 * Spawns `command` (a program name or [program, ...leading args]) with `args` in the workspace
 * and calls `onLine(line)` for every stdout line. Resolves { exit, stderr, timedOut }; an `onLine`
 * that throws kills the program and rejects. A run over `timeoutMs` is stopped with everything it
 * started, and killed `graceMs` later if it still runs.
 *
 * When the program has exited, the rest of its group is killed at once, and no signal goes to the
 * group after that: its number is then free for another one. On Windows a tree cannot be found without
 * its root, so there only a stopped run takes its programs with it. The output is read to its end, or
 * for `graceMs` more when a program that left the group holds it open. An aborted `signal` (the user's
 * stop, B-437) ends the run as its time limit does, and the result says `stopped`.
 * Windows agent CLIs are npm `.cmd` shims, so there it goes through cmd.exe.
 *
 * `calls` ({ running(), end() }) are the `ai-4-snow` calls of the run (FIX-277). When the harness exits while one runs (its
 * shim runs, in the group or not), the calls get `callGraceMs` to finish and log; then the group, if a program of it runs, is
 * stopped (SIGTERM, which the shim passes on to its call) and STOPPED_CALL_MS later killed. The group is signalled only while a
 * program of it runs, so its number is still its own, and a stop of this process in the meantime still kills it; on Windows,
 * where it cannot be found once the harness has exited, the calls are only waited for. Without a running call the harness ends
 * as above. At every exit, `end` then logs as ended each call that no shim logged, also one whose shim died before.
 *
 * No program of the run writes a coverage file (CHORE-015): the group is killed while a shim that has logged its call may
 * still be ending, and a file cut short makes the test runner drop its whole report. Node copies the variable into an
 * environment that lacks it, so it is given as `undefined`.
 */
export function runAgent({
  command,
  args,
  env,
  cwd,
  timeoutMs = TURN_TIMEOUT_MS,
  graceMs = GRACE_MS,
  goneMs = GONE_MS,
  callGraceMs = CALL_GRACE_MS,
  calls,
  onLine,
  signal,
}) {
  const [program, ...lead] = Array.isArray(command) ? command : [command];
  const argv = [...lead, ...args];
  const windows = process.platform === "win32";
  const own = { ...(env ?? process.env), NODE_V8_COVERAGE: undefined };
  const child = windows
    ? spawn([program, ...argv].map(quoteCmd).join(" "), { env: own, cwd, shell: true, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] })
    : spawn(program, argv, { env: own, cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let exited = false;
  // Its tree on Windows can be found only while the harness runs; a group is signalled only while a program of it runs.
  const undo = stopWithUs(child, () => (windows ? !exited : groupAlive(child)));
  let buffer = "";
  let stderr = "";
  let timedOut = false;
  let stopped = false;
  let failed;
  let gone;
  let timer = setTimeout(() => {
    timedOut = true;
    signalTree(child, "SIGTERM");
    timer = setTimeout(() => signalTree(child, "SIGKILL"), graceMs);
  }, timeoutMs);
  const stop = () => {
    if (gone || stopped || timedOut) return;
    stopped = true;
    clearTimeout(timer);
    signalTree(child, "SIGTERM");
    timer = setTimeout(() => signalTree(child, "SIGKILL"), graceMs);
  };
  signal?.addEventListener("abort", stop, { once: true });
  if (signal?.aborted) stop();
  const deliver = (line) => {
    if (!line || failed) return;
    try {
      onLine(line);
    } catch (error) {
      failed = { error };
      if (!gone) signalTree(child, "SIGKILL");
    }
  };
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      deliver(line);
    }
  });
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    if (stderr.length < 64 * 1024) stderr += chunk;
  });
  return new Promise((resolve, reject) => {
    child.on("error", (error) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      undo();
      reject(error);
    });
    child.on("exit", () => {
      exited = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      // The calls get their grace while a shim of theirs runs; each that no shim logged is logged as ended at every exit.
      const grace = calls !== undefined && calls.running() > 0;
      if (!grace) {
        undo();
        if (!windows) signalTree(child, "SIGKILL");
      }
      gone = (async () => {
        try {
          if (grace) {
            await callsDone(calls, callGraceMs);
            if (!windows && calls.running() > 0 && groupAlive(child)) {
              signalTree(child, "SIGTERM");
              await callsDone(calls, STOPPED_CALL_MS);
            }
            if (!windows && groupAlive(child)) signalTree(child, "SIGKILL");
          }
          if (!windows) await groupGone(child, goneMs);
          calls?.end();
        } catch (error) {
          failed ??= { error };
        } finally {
          if (grace) undo();
        }
      })();
      timer = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, graceMs);
    });
    child.on("close", async (exit) => {
      clearTimeout(timer);
      deliver(buffer.trim());
      await gone;
      if (failed) reject(failed.error);
      else resolve({ exit, stderr, timedOut, stopped });
    });
  });
}

/**
 * An event of the harness that its driver does not read, by `raw`, the name of its type: a line, a subtype, a block or an
 * item that the driver neither reads nor knows to pass over (FIX-218). Without `lost`, no check that needs the harness's
 * stream passes on it.
 */
export const unreadOf = (raw) => ({ type: "unread", ...(typeof raw === "string" ? { raw } : {}) });

/** Parses one JSONL line; a line that is not JSON is ignored (banners, progress). */
export function jsonLine(line) {
  try {
    const value = JSON.parse(line);
    return value && typeof value === "object" ? value : undefined;
  } catch {
    return undefined;
  }
}

const TEXT_FIELDS = new Set(["type", "text", "name", "input", "path", "raw", "by", "answer", "version", "model", "session"]);

/**
 * Whether the graders and the cost unit can read an event: its texts are texts, an `unread`'s `lost` is a list of texts (FIX-311),
 * and the rest are numbers.
 */
const readable = (event) =>
  Object.entries(event).every(([key, value]) =>
    key === "lost" && event.type === "unread"
      ? Array.isArray(value) && value.every((type) => typeof type === "string")
      : key === "cumulative" || value === undefined || value === null || typeof value === (TEXT_FIELDS.has(key) ? "string" : "number"),
  );

/**
 * The events of one line of the harness. Where its shape is not what the vendor documents, an `unread` event follows those
 * that can be read; `lost` names the types of the others, and is absent when the driver could not tell them, or when one of
 * them is itself an `unread`: what that one lost is not known.
 */
function eventsOf(driver, value, session) {
  const unread = { type: "unread", ...(typeof value.type === "string" ? { raw: value.type } : {}) };
  let events;
  try {
    events = driver.parseLine(value, session);
  } catch {
    return [unread];
  }
  const lost = events.filter((event) => !readable(event)).map(({ type }) => type);
  if (lost.length === 0) return events;
  return [...events.filter(readable), lost.includes("unread") ? unread : { ...unread, lost }];
}

/** `folder` below the run's folder, made if it is missing. A link on the way, which could lead to the user's, is refused before anything is made behind it. */
function ownFolder(root, folder) {
  let dir = root;
  for (const name of folder.split(path.sep)) {
    dir = path.join(dir, name);
    const entry = lstatSync(dir, { throwIfNoEntry: false });
    if (entry === undefined) mkdirSync(dir);
    else if (!entry.isDirectory())
      throw new LaunchRefused(`${path.relative(root, dir)} in the run's folder is ${entry.isSymbolicLink() ? "a link" : "a file"}`);
  }
  return dir;
}

/** Writes a file of the harness's own configuration, `name` in the run's `harness/`, in place of what stands there. */
export function writeHarnessFile(root, name, text) {
  const file = path.join(ownFolder(root, path.join("harness", path.dirname(name))), path.basename(name));
  rmSync(file, { recursive: true, force: true });
  writeFileSync(file, text, { flag: "wx" });
}

/** Removes all but the sessions from the home of the harness `name`, so that each turn starts with them alone. */
export function emptyHome(name, root) {
  const home = ownFolder(root, path.join("harness", name));
  for (const file of readdirSync(home)) if (!SESSION_FILES[name].test(file)) rmSync(path.join(home, file), { recursive: true, force: true });
}

/** Empties the folder `name` in the run's `harness/`, so that a turn finds there only what it writes itself. */
export function emptyFolder(name, root) {
  const folder = ownFolder(root, path.join("harness", name));
  for (const file of readdirSync(folder)) rmSync(path.join(folder, file), { recursive: true, force: true });
}

/** A launch that is not what the mode allows. `ownRun`: only its run ends, as its agent or its task is the cause. */
export class LaunchRefused extends Error {}

/** `error` as a refusal when it comes from the file system: what cannot be read or written could hold anything. Else undefined. */
export function refusalOf(error, what) {
  if (error instanceof LaunchRefused) return error;
  return error.syscall === undefined ? undefined : new LaunchRefused(`${what}: ${error.message}`);
}

/**
 * The flags of the channel over which the simulated person (B-437) answers this harness's prompts and questions:
 * `options.answerer.args(<driver name>)`, or undefined where it has none. Claude Code's is `--permission-prompt-tool` with
 * the eval's MCP server, while that is up (FIX-276); Codex and Copilot CLI have none. Without a channel a driver tells its
 * harness that nobody answers, and a prompt ends as `denied`.
 */
export function answerArgs(driver, options) {
  return options.answerer?.args(driver.name);
}

/** The version the harness prints, as a `harness` event, for one whose stream may not name it. Returns the ms it took. */
async function emitVersion(driver, { command, env, cwd, emit }) {
  const started = Date.now();
  let printed = "";
  await runAgent({ command, args: driver.versionArgs, env, cwd, timeoutMs: 30_000, onLine: (line) => (printed += `${line}\n`) });
  const version = /\d+\.\d+\.\d+\S*/.exec(printed)?.[0];
  if (version) emit({ type: "harness", version });
  return Date.now() - started;
}

/**
 * The shared headless turn: writes the harness's own files (`driver.setup`), builds the argv with
 * `driver.args`, refuses a launch that is not what the mode allows, streams `driver.parseLine`
 * events into the log (`unread` for a line it cannot read) and records a failed or timed-out turn as an
 * `agent-error` event. The harness gets only the variables that `harnessEnv` lets through. When the turn
 * has ended, also by a failure or its limit, the same check reads the files again before anything writes
 * them anew: a turn that changed one ends its run.
 */
export async function headlessTurn(driver, { workspace, index, fresh, text, session, options, emit, stop }) {
  const env = harnessEnv(driver.name, workspace.env);
  const turn = {
    mode: options.mode ?? "ask",
    root: workspace.root,
    channel: answerArgs(driver, options),
    text,
    fresh,
    session: session.id,
    model: options.model,
  };
  let args;
  try {
    driver.setup?.({ workspace, options });
    args = driver.args({ text, fresh, session, options, workspace });
    Object.assign(env, driver.env?.({ workspace, options }));
    dropShadowed(env);
    const problems = launchProblems(driver.name, launchOf(args, env, workspace.cwd), turn);
    if (problems.length) throw new LaunchRefused(`this launch is not what the mode allows: ${problems.join("; ")}`);
  } catch (error) {
    const refusal = refusalOf(error, "cannot tell what the harness would start with");
    if (!refusal) throw error;
    throw Object.assign(new LaunchRefused(`${driver.name}: ${refusal.message}`), { ownRun: index > 0 });
  }
  const command = options.command ?? driver.command;
  if (index === 0 && driver.versionArgs) session.versionMs = await emitVersion(driver, { command, env, cwd: workspace.cwd, emit });
  const outcome = await runAgent({
    command,
    args,
    env,
    cwd: workspace.cwd,
    timeoutMs: options.turnTimeoutMs,
    callGraceMs: options.callGraceMs,
    calls: { running: () => runningCalls(workspace.log), end: () => endRunningCalls(workspace.log) },
    signal: stop?.signal,
    onLine: (line) => {
      const value = jsonLine(line);
      if (value) for (const event of eventsOf(driver, value, session)) emit(event);
    },
  });
  // A turn that the user's stop ended (B-437) told only a part of itself: like a stopped or failed one, its numbers are not
  // the turn's, and `stopped` says why.
  if (outcome.exit !== 0 || outcome.timedOut || outcome.stopped)
    emit({
      type: "agent-error",
      exit: outcome.exit,
      timedOut: outcome.timedOut,
      ...(outcome.stopped ? { stopped: true } : {}),
      stderr: outcome.stderr.slice(0, 2000),
    });
  try {
    const problems = launchProblems(driver.name, launchOf(args, env, workspace.cwd), turn);
    if (problems.length) throw new LaunchRefused(`after the turn, ${problems.join("; ")}`);
  } catch (error) {
    const refusal = refusalOf(error, "cannot tell what the turn left");
    if (!refusal) throw error;
    // The agent changed what its harness may do: only its run ends.
    throw Object.assign(new LaunchRefused(`${driver.name}: ${refusal.message}`), { ownRun: true });
  }
  return outcome;
}
