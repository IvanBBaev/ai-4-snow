// Preloaded through no-network.mjs (CHORE-015): under coverage a test file fails when it stops a child that writes a
// coverage file. A Node program writes that file as it exits, into the folder NODE_V8_COVERAGE names; one stopped in the
// middle leaves it cut short, and the test runner then drops the whole report ("Could not report code coverage"). So a
// child that anything may stop starts with uninstrumentedEnv() (timing.mjs), and what it starts inherits that. The guard
// looks at the signal and not at the source, so it also finds a stop that a module under test sends (eval/drivers/process.mjs).
//
// It names, on stderr, each place that sends a signal to a child that carries the variable, or to that child's group; each
// that signals a program this process did not start while such a child runs, which may have started it; and each that gives
// a child it waits for synchronously a time limit. A child that still runs when the test file ends is named too: it may
// write while the runner reads.
import childProcess, { ChildProcess } from "node:child_process";
import { writeSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";

const VARIABLE = "NODE_V8_COVERAGE";
/** Windows' own program, which the CLI gives a time limit (src/acl.ts): it writes no coverage file. */
const NOT_NODE = /^icacls\.exe$/i;

const endsItself = new WeakSet();
/**
 * Says that `child` handles SIGINT, SIGTERM and SIGHUP and ends by itself, and that the test waits for that end: it may
 * keep its coverage and get those signals, for code that nothing else covers. SIGKILL stays refused, and on Windows, where
 * every signal ends a program at once, each does. Returns `child`.
 */
export function handlesSignals(child) {
  endsItself.add(child);
  return child;
}

function watch() {
  const places = new Set();
  /** Per pid of each child that this process started without waiting: the child, whether it writes a coverage file, and the place that started it. */
  const started = new Map();

  /** The nearest caller that is neither Node's nor this file's: none when a timer of Node's own calls. */
  const caller = () => {
    const at = new Error().stack.split("\n").slice(1);
    return at.find((line) => !line.includes(import.meta.url) && !line.includes("node:"))?.trim();
  };
  /** Names the caller; for the time limit of an asynchronous child, which Node's timer ends, the place that `start`ed it. */
  const note = (what, start) => {
    const from = caller() ?? (start && `started ${start}`);
    places.add(`${what}${from ? ` ${from}` : ""}`);
  };

  const { spawn, kill } = ChildProcess.prototype;
  ChildProcess.prototype.spawn = function (options) {
    const result = spawn.call(this, options);
    const writes = options.envPairs.some((pair) => pair.startsWith(`${VARIABLE}=`));
    if (this.pid) started.set(this.pid, { child: this, writes, start: caller() });
    return result;
  };
  const ended = (child) => child.exitCode !== null || child.signalCode !== null;
  const allowed = (child, signal) => endsItself.has(child) && process.platform !== "win32" && signal !== "SIGKILL" && signal !== 9;

  ChildProcess.prototype.kill = function (signal) {
    const own = started.get(this.pid);
    if (signal !== 0 && !ended(this) && own?.writes && !allowed(this, signal)) note(`${signal ?? "SIGTERM"} to a child`, own.start);
    return kill.call(this, signal);
  };
  const processKill = process.kill;
  process.kill = function (pid, signal) {
    if (signal !== 0 && pid !== process.pid) {
      const own = started.get(Math.abs(pid));
      if (own === undefined) {
        const other = [...started.values()].find(({ child, writes }) => writes && !ended(child));
        if (other) note(`${signal ?? "SIGTERM"} to a program that a child may have started: ${other.child.spawnargs.join(" ").slice(0, 200)}`);
      } else if (own.writes && (pid < 0 || (!ended(own.child) && !allowed(own.child, signal)))) {
        note(`${signal ?? "SIGTERM"} to ${pid < 0 ? "the group of a child" : "a child"}`);
      }
    }
    return processKill.call(this, pid, signal);
  };

  for (const name of ["spawnSync", "execFileSync", "execSync"]) {
    const run = childProcess[name];
    childProcess[name] = function (file, ...rest) {
      const options = rest.findLast((value) => value !== null && typeof value === "object" && !Array.isArray(value));
      const without = options?.env && Object.hasOwn(options.env, VARIABLE) && options.env[VARIABLE] === undefined;
      const writes = process.env[VARIABLE] !== undefined && !without && !NOT_NODE.test(path.win32.basename(String(file)));
      if (options?.timeout && writes) note(`a time limit for ${name}`);
      return run.call(this, file, ...rest);
    };
  }
  syncBuiltinESMExports();

  process.on("exit", () => {
    for (const { child, writes } of started.values())
      if (writes && !ended(child)) places.add(`a child that still runs: ${child.spawnargs.join(" ").slice(0, 200)}`);
    if (places.size === 0) return;
    process.exitCode = 1;
    // Synchronously: an exit listener cannot wait.
    writeSync(
      2,
      `This file stops a child that writes a coverage file; cut short, it drops the whole coverage report. Start the child with uninstrumentedEnv() (test/support/timing.mjs), or see handlesSignals (test/support/stopped-children.mjs):\n  ${[...places].join("\n  ")}\n`,
    );
  });
}

// Under scripts/coverage.mjs the runner has the variable too, and is watched like any other; `npm test` never has it.
if (process.env[VARIABLE] !== undefined) watch();
