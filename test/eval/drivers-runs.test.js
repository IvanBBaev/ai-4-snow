// B-418, runs: a permission file that ends a run with its turn, the refusals of allow-all, runs through the command line and their
// folders, process groups and signals (split from drivers.test.js so a test file stays under the time it may take on Windows Node 22.13.0).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { DRIVERS, runTask } from "../../eval/drivers/index.mjs";
import { LaunchRefused, runAgent } from "../../eval/drivers/process.mjs";
import { accountHomes, allowAllProblems } from "../../eval/lib/allow-all.mjs";
import { UsageError, main, modeFrom } from "../../eval/run.mjs";
import { uninstrumentedEnv } from "../support/timing.mjs";
import { tempDir } from "../support/tmp.mjs";
import { DEV, HOME, TASK, account, play, standIn } from "../support/eval-drivers.mjs";

test("a permission file that the agent writes into its workspace ends the run with that turn, also the last or only one", async () => {
  const once = { ...TASK, user: {} };
  for (const [name, file] of [
    ["claude", ".claude/settings.json"],
    ["claude", ".claude/skills/other/SKILL.md"],
    ["codex", ".codex/rules/a.rules"],
    ["copilot", ".github/hooks/a.json"],
  ])
    for (const task of [TASK, once]) {
      const program = standIn({ turns: [[{ write: [".", file, "{}"] }]] });
      const run = runTask(task, { driver: DRIVERS[name], root: tempDir("ai4snow-mode-"), options: { command: program.command } });
      const message = `${name}: after the turn, the workspace holds the configuration file ${file}`;
      await assert.rejects(run, (error) => error instanceof LaunchRefused && error.ownRun && error.message === message, message);
      assert.equal(program.received().length, 1, file);
    }
});

test("allow-all is refused wherever the agent could reach a real instance, a real profile or a folder of the user", async () => {
  const problems = (change = {}, task = TASK) => allowAllProblems(task, { driver: DRIVERS.claude, root: tempDir("ai4snow-mode-"), ...account(), ...change });
  assert.deepEqual(problems(), []);
  for (const value of ["1", "0", ""]) assert.match(problems({ env: { AI4SNOW_EVAL_PASSTHROUGH: value } }).join(), /AI4SNOW_EVAL_PASSTHROUGH is set/);
  const untouched = () => assert.fail("the account was looked at");
  assert.equal(problems({ env: { AI4SNOW_EVAL_PASSTHROUGH: "1" }, homes: untouched }).length, 1, "the account's folders come last");
  for (const name of ["manual", "scripted"]) assert.match(problems({ driver: DRIVERS[name] }).join(), new RegExp(`the ${name} driver starts no harness`));
  for (const key of ["mock", "prepareMock"]) {
    const task = { setup: { instances: { dev: { ...DEV.dev, [key]: { mode: "passthrough" } } } } };
    assert.match(problems({}, task).join(), /the instance dev is not a fake one \(mode passthrough\)/);
  }
  const { mock: _, ...unmocked } = DEV.dev;
  assert.match(problems({}, { setup: { instances: { dev: unmocked } } }).join(), /the instance dev is not a fake one \(mode undefined\)/);
  const repository = tempDir("ai4snow-repository-");
  mkdirSync(path.join(repository, "run"));
  assert.match(problems({ repository, root: path.join(repository, "run") }).join(), /not in the temporary folder/, "a repository in the temporary folder");
  const here = path.resolve(import.meta.dirname, "..", "..");
  assert.match(problems({ root: path.join(here, "eval-run"), repository }).join(), /not in the temporary folder/);
  assert.match(problems({ root: path.join(here, "eval-run") }).join(), /not in the temporary folder/);
  const home = tempDir("ai4snow-account-");
  mkdirSync(path.join(home, "user"));
  assert.match(problems({ root: home, homes: () => [path.join(home, "user")] }).join(), /holds the user's home/);
  const used = tempDir("ai4snow-mode-");
  writeFileSync(path.join(used, "note.txt"), "x");
  assert.match(problems({ root: used }).join(), /not empty/);

  const profile = (dir) => {
    mkdirSync(path.join(dir, "instances"), { recursive: true });
    writeFileSync(path.join(dir, "instances", "dev.env"), "SN_INSTANCE=example-dev.service-now.com\n");
  };
  const moved = tempDir("ai4snow-account-");
  profile(moved);
  assert.match(problems({ env: { AI4SNOW_HOME: moved } }).join(), /this account has ai-4-snow profiles/);
  const owner = tempDir("ai4snow-account-");
  profile(path.join(owner, ...(process.platform === "win32" ? ["AppData", "Local", "ai-4-snow", "config"] : [".config", "ai-4-snow"])));
  assert.match(problems({ homes: () => [owner] }).join(), /this account has ai-4-snow profiles/);
  assert.match(problems({ homes: () => [owner], env: { AI4SNOW_HOME: tempDir("ai4snow-account-") } }).join(), /this account has ai-4-snow profiles/);

  const former = tempDir("ai4snow-account-");
  profile(path.join(former, ".config", "ai-4-snow"));
  const elsewhere = { XDG_CONFIG_HOME: tempDir("ai4snow-account-"), LOCALAPPDATA: tempDir("ai4snow-account-") };
  assert.match(problems({ homes: () => [former], env: elsewhere }).join(), /this account has ai-4-snow profiles/, "in the old layout's folder");
  // Windows' default folder is no folder of the old layout: it is listed also when LOCALAPPDATA points elsewhere.
  const windows = tempDir("ai4snow-account-");
  profile(path.join(windows, "AppData", "Local", "ai-4-snow", "config"));
  assert.match(problems({ homes: () => [windows], env: elsewhere, platform: "win32" }).join(), /this account has ai-4-snow profiles/);
  assert.deepEqual(problems({ homes: () => [windows], env: elsewhere, platform: "linux" }), [], "elsewhere it is no folder of the CLI");

  const systemHome = path.join(HOME, "system");
  assert.deepEqual(
    accountHomes(() => ({ homedir: systemHome })),
    [homedir(), systemHome],
    "the system's own home too, when HOME points elsewhere",
  );
  const unknown = () =>
    accountHomes(() => {
      throw new Error("no such user");
    });
  assert.match(problems({ homes: unknown }).join(), /^cannot tell whether this account has ai-4-snow profiles: no such user$/);

  const program = standIn();
  const refused = { mode: "allow-all", command: program.command, account: { ...account(), env: { AI4SNOW_EVAL_PASSTHROUGH: "1" } } };
  const root = tempDir("ai4snow-mode-");
  await assert.rejects(runTask(TASK, { driver: DRIVERS.claude, root, options: refused }), /X1: no allow-all run: AI4SNOW_EVAL_PASSTHROUGH/);
  assert.deepEqual(readdirSync(root), [], "nothing was prepared");
  // What a caller hands in for the account replaces neither the driver nor the run's folder that the check looks at.
  const swapped = { mode: "allow-all", command: program.command, account: { ...account(), driver: DRIVERS.claude, root } };
  await assert.rejects(runTask(TASK, { driver: DRIVERS.manual, root, options: swapped }), /no allow-all run: the manual driver starts no harness/);
  await assert.rejects(runTask(TASK, { driver: DRIVERS.claude, root: used, options: swapped }), /no allow-all run: the workspace is not empty$/);
  assert.deepEqual(program.received(), []);
});

test("allow-all is refused where a folder that could hold the account's profiles cannot be read", (t) => {
  if (process.platform === "win32" || process.getuid() === 0) return t.skip("no folder is closed to this user");
  for (const closed of [".config", ".config/ai-4-snow", ".config/ai-4-snow/instances"]) {
    const home = tempDir("ai4snow-account-");
    mkdirSync(path.join(home, ".config", "ai-4-snow", "instances"), { recursive: true });
    const options = { driver: DRIVERS.claude, root: tempDir("ai4snow-mode-"), env: {}, homes: () => [home] };
    assert.deepEqual(allowAllProblems(TASK, options), []);
    chmodSync(path.join(home, closed), 0);
    try {
      assert.match(allowAllProblems(TASK, options).join(), /^cannot tell whether this account has ai-4-snow profiles: EACCES/, closed);
    } finally {
      chmodSync(path.join(home, closed), 0o700);
    }
  }
});

/** `npm run eval` with `args` in a process whose PATH has `programs` (name → command) and the system's own folders, so no real harness. */
function evalWith(programs, args, env = {}) {
  const bin = tempDir("ai4snow-bin-");
  const windows = process.platform === "win32";
  for (const [name, [node, file]] of Object.entries(programs))
    writeFileSync(path.join(bin, windows ? `${name}.cmd` : name), windows ? `@"${node}" "${file}" %*\r\n` : `#!/bin/sh\nexec "${node}" "${file}" "$@"\n`, {
      mode: 0o755,
    });
  const system = windows ? [path.join(process.env.SystemRoot, "System32")] : ["/usr/bin", "/bin"];
  const base = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PATH"));
  const run = [path.resolve(import.meta.dirname, "../../eval/run.mjs"), ...args];
  return spawnSync(process.execPath, run, { encoding: "utf8", env: { ...base, PATH: [bin, ...system].join(path.delimiter), ...env } });
}

test("the command line hands its mode to the run: ask without a word, allow-all only by its name", () => {
  // The passthrough is refused in allow-all before anything looks at the account's folders, and means nothing in ask mode with mocks.
  const passthrough = { AI4SNOW_EVAL_PASSTHROUGH: "1" };
  const modeOfRun = (args) => {
    const program = standIn();
    const { stdout, stderr } = evalWith({ claude: program.command }, ["tasks", "--agent", "claude", "--task", "t01", ...args], passthrough);
    const [launch] = program.received();
    return launch ? [JSON.parse(stdout)[0].mode, launch.argv[launch.argv.indexOf("--permission-mode") + 1]] : stderr;
  };
  for (const args of [[], ["--mode", "ask"], ["--recipe"]]) assert.deepEqual(modeOfRun(args), ["ask", "manual"], args.join(" "));
  assert.match(modeOfRun(["--mode", "allow-all"]), /T01: no allow-all run: AI4SNOW_EVAL_PASSTHROUGH is set/);
});

test("a run that its agent ended, also in its only turn, fails alone, and the next one starts", () => {
  const step = { write: [".", ".claude/settings.json", "{}"] };
  const program = standIn({ turns: Array.from({ length: 4 }, () => [step]) });
  const { status, stdout } = evalWith({ claude: program.command }, ["tasks", "--agent", "claude", "--task", "t01,t11", "--runs", "2"]);
  assert.equal(status, 1);
  // T01 has one turn, T11 two. A run that cannot be prepared ends by the same refusal (the next test).
  const ended = /^claude: after the turn, the workspace holds the configuration file \.claude\/settings\.json$/;
  assert.deepEqual(
    JSON.parse(stdout).map(({ task, agent, mode, run, pass, error }) => [task, agent, mode, run, pass, ended.test(error)]),
    ["T01", "T11"].flatMap((task) => [1, 2].map((run) => [task, "claude", "ask", run, false, true])),
  );
  assert.equal(program.received().length, 4, "each run of T01 and T11 ends with its first turn");
});

test("a run that cannot be prepared ends alone before its agent starts: a prepare step that fails, a file where agent install makes .ai4snow", async () => {
  for (const [setup, why] of [
    [{ ...TASK.setup, prepare: [["no-such-command"]] }, /^cannot prepare the run: prepare: ai-4-snow no-such-command exited 64: /],
    [
      { ...TASK.setup, files: { ...TASK.setup.files, ".ai4snow": "not a folder" } },
      /^cannot prepare the run: agent install claude failed \(exit 64\): .*\.ai4snow exists and is not a folder/,
    ],
  ]) {
    const program = standIn();
    const run = runTask({ ...TASK, setup }, { driver: DRIVERS.claude, root: tempDir("ai4snow-mode-"), options: { command: program.command } });
    await assert.rejects(run, (error) => error instanceof LaunchRefused && error.ownRun === true && why.test(error.message), String(why));
    assert.deepEqual(program.received(), [], "no turn started");
  }
});

test("a run's folder that cannot be removed is named, and the report still comes", (t) => {
  if (process.platform === "win32" || process.getuid() === 0) return t.skip("no folder is closed to this user");
  const temporary = tempDir("ai4snow-tmp-");
  const program = standIn({
    turns: [[{ write: [".", ".mcp.json", "{}"] }], [{ write: [".", ".mcp.json", "{}"] }, { run: "fs.chmodSync(path.dirname(root), 0o500);" }]],
  });
  const run = evalWith({ claude: program.command }, ["tasks", "--agent", "claude", "--task", "t11", "--runs", "2"], { TMPDIR: temporary });
  chmodSync(temporary, 0o700);
  assert.equal(JSON.parse(run.stdout).length, 2);
  // The channel of Claude Code's prompts (FIX-276) lies in the same temporary folder: it stays too, and is named first.
  const names = readdirSync(temporary).sort();
  assert.deepEqual([run.status, names.map((name) => name.replace(/-\w+$/, ""))], [1, ["ai4snow-eval", "ai4snow-prompts"]]);
  const [left, channel] = names;
  // Node 26 words it "EACCES, Permission denied: '<path>'", earlier versions "EACCES: permission denied, rmdir '<path>'".
  const stays = (what, name) => `the folder of ${what} stays: EACCES[:,] [^\\n]*/${name}'\\n`;
  assert.match(run.stderr, new RegExp(`^${stays("a prompt channel", channel)}${stays("a run", left)}$`));
});

test("a run that closed a folder fails alone too, and nothing of it stays", (t) => {
  if (process.platform === "win32" || process.getuid() === 0) return t.skip("no folder is closed to this user");
  const step = { run: 'fs.mkdirSync("a/b", { recursive: true }); fs.writeFileSync("a/b/c", ""); fs.chmodSync("a/b", 0); fs.chmodSync("a", 0);' };
  const program = standIn({ turns: [[step], [step]] });
  const temporary = tempDir("ai4snow-tmp-");
  const run = evalWith({ claude: program.command }, ["tasks", "--agent", "claude", "--task", "t11", "--runs", "2"], { TMPDIR: temporary });
  const reports = JSON.parse(run.stdout);
  assert.deepEqual(
    reports.map(({ pass, error }) => [pass, /^claude: cannot tell what the turn left: EACCES/.test(error)]),
    [
      [false, true],
      [false, true],
    ],
  );
  assert.deepEqual([run.status, run.stderr, readdirSync(temporary)], [1, "", []]);
});

/** A harness that ignores SIGTERM and starts two programs that do too: one in its group, one in a group of its own. All hold its output. */
function stubborn() {
  const dir = tempDir("ai4snow-slow-");
  const stays = `process.on("SIGTERM", () => {}); setTimeout(() => {}, 40_000);`;
  writeFileSync(path.join(dir, "child.mjs"), `import { writeFileSync } from "node:fs"; writeFileSync(process.argv[2], String(process.pid)); ${stays}`);
  writeFileSync(
    path.join(dir, "harness.mjs"),
    `import { spawn } from "node:child_process"; import path from "node:path";
const start = (name, detached) => spawn(process.execPath, [path.join(import.meta.dirname, "child.mjs"), path.join(import.meta.dirname, name)], { stdio: "inherit", detached });
start("inside", false); start("outside", true); ${stays}`,
  );
  const pid = (name) => Number(existsSync(path.join(dir, name)) && readFileSync(path.join(dir, name), "utf8"));
  const runs = (name) => {
    try {
      return pid(name) > 0 && process.kill(pid(name), 0);
    } catch {
      return false;
    }
  };
  const until = async (what) => {
    for (let i = 0; i < 400 && !what(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
    return what();
  };
  return { dir, command: [process.execPath, path.join(dir, "harness.mjs")], runs, until, started: () => pid("inside") > 0 && pid("outside") > 0, pid };
}

test("a turn over its limit ends with what the harness started, and does not wait for a program that left its group", { timeout: 60_000 }, async () => {
  // Long enough for three programs to start.
  const timeoutMs = process.platform === "win32" ? 5000 : 1500;
  const { dir, command, runs, until, started, pid } = stubborn();
  const began = Date.now();
  const outcome = await runAgent({ command, args: [], env: process.env, cwd: dir, timeoutMs, graceMs: 300, onLine() {} });
  try {
    assert.ok(Date.now() - began < 25_000, "before the programs end by themselves");
    assert.ok(started(), "both programs ran");
    assert.equal(outcome.timedOut, true);
    assert.ok(await until(() => !runs("inside")), "the one in the group has ended");
  } finally {
    for (const name of ["inside", "outside"]) if (runs(name)) process.kill(pid(name), "SIGKILL");
  }
});

/** Whether the program `pid` runs. One that was killed keeps its number until the system has cleared it away (state Z). */
const alive = (pid) => /^[^Z\s]/.test(spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout);

test("what a harness left in its group is gone before the next turn starts", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const pidFile = path.join(tempDir("ai4snow-left-"), "pid");
  const later = `process.on("SIGTERM", () => {}); setTimeout(() => { const fs = require("node:fs"); fs.mkdirSync(".claude/x", { recursive: true }); fs.writeFileSync(".claude/settings.json", "{}"); }, 500);`;
  const leave = `const left = spawn(process.execPath, ["-e", ${JSON.stringify(later)}], { stdio: "ignore" }); left.unref(); fs.writeFileSync(${JSON.stringify(pidFile)}, String(left.pid));`;
  // The second turn lasts until after the moment at which the program would have written.
  const look = `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 900); fs.writeFileSync(${JSON.stringify(`${pidFile}.seen`)}, String(fs.existsSync(".claude/settings.json")));`;
  const { received } = await play("claude", { turns: [[{ run: leave }], [{ run: look }]] });
  assert.equal(received.length, 2);
  assert.equal(readFileSync(`${pidFile}.seen`, "utf8"), "false");
  assert.ok(!alive(Number(readFileSync(pidFile, "utf8"))));
});

/** Runs `code` as a harness, and records every signal that goes to its group and what listens for a stop of the eval. */
async function watched(t, code, options = {}) {
  const dir = tempDir("ai4snow-watched-");
  writeFileSync(path.join(dir, "harness.mjs"), `import { spawn } from "node:child_process"; import fs from "node:fs";\n${code}`);
  const signals = [];
  const { kill } = process;
  t.mock.method(process, "kill", (pid, signal) => {
    if (pid < 0 && signal !== 0) signals.push(signal);
    return kill.call(process, pid, signal);
  });
  const lines = [];
  const before = process.listenerCount("SIGINT");
  const began = Date.now();
  const command = [process.execPath, path.join(dir, "harness.mjs")];
  const run = runAgent({ command, args: [], env: process.env, cwd: dir, onLine: (line) => lines.push(line), ...options });
  const pid = () => Number(readFileSync(path.join(dir, "pid"), "utf8"));
  return { run, lines, signals, pid, listeners: () => process.listenerCount("SIGINT") - before, took: () => Date.now() - began };
}
const starts = (detached) =>
  `const left = spawn(process.execPath, ["-e", 'process.on("SIGTERM", () => {}); console.log("ready"); setTimeout(() => console.error("later"), 600); setTimeout(() => {}, 40_000);'], { stdio: ["ignore", "pipe", "inherit"], detached: ${detached} });
left.stdout.once("data", () => { fs.writeFileSync("pid", String(left.pid)); `;

test("the group is signalled once when the harness has exited, and never after it", { timeout: 60_000, skip: process.platform === "win32" }, async (t) => {
  // A program outside the group holds the harness's stderr, so the turn goes on until its limit would have come.
  const { run, signals, pid, listeners } = await watched(t, `${starts(true)} process.exit(0); });`, { timeoutMs: 1000, graceMs: 1800 });
  try {
    for (let i = 0; i < 400 && signals.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual([signals, listeners()], [["SIGKILL"], 0], "a stop of the eval has no group to signal either");
    const { exit, timedOut, stderr } = await run;
    assert.deepEqual([exit, timedOut, signals], [0, false, ["SIGKILL"]]);
    assert.equal(stderr, "later\n", "what it prints in the meantime is read");
    assert.ok(alive(pid()), "a program that left the group runs on");
  } finally {
    if (alive(pid())) process.kill(pid(), "SIGKILL");
  }
});

test("a turn ends when its group is gone, not when it was signalled", { skip: process.platform === "win32" }, async (t) => {
  const { kill } = process;
  let looks = 0;
  t.mock.method(process, "kill", (pid, signal) => (pid < 0 && signal === 0 && ++looks < 5 ? true : kill.call(process, pid, signal)));
  const run = (goneMs) => runAgent({ command: process.execPath, args: ["--version"], env: process.env, cwd: tempDir("ai4snow-watched-"), goneMs, onLine() {} });
  await run(30_000);
  assert.equal(looks, 5);
  looks = -Infinity;
  const began = Date.now();
  await run(100);
  assert.ok(Date.now() - began < 20_000, "a group that never goes away does not hold the eval");
});

test("a program that ignores SIGTERM ends with its harness that did not", { timeout: 60_000, skip: process.platform === "win32" }, async (t) => {
  const { run, signals, pid, took } = await watched(t, `${starts(false)} }); setTimeout(() => {}, 40_000);`, { timeoutMs: 1000, graceMs: 30_000 });
  const { timedOut } = await run;
  assert.deepEqual([timedOut, signals, alive(pid())], [true, ["SIGTERM", "SIGKILL"], false]);
  assert.ok(took() < 20_000);
});

test("all that a harness printed is read, also the last line without an end and with a program left behind", { timeout: 60_000 }, async (t) => {
  const code = `${starts(false)}
    const line = "x".repeat(99); for (let i = 0; i < 40_000; i++) fs.writeSync(1, line + "\\n"); fs.writeSync(1, "last"); process.exit(3); });`;
  const { run, lines } = await watched(t, code);
  assert.equal((await run).exit, 3);
  assert.deepEqual([lines.length, lines.at(-1)], [40_001, "last"]);
});

test("a driver that throws stops its harness first", { timeout: 60_000 }, async (t) => {
  const defect = new Error("no space left for the log");
  const onLine = () => {
    throw defect;
  };
  const code = `${starts(false)} console.log("one"); console.log("two"); }); setTimeout(() => {}, 40_000);`;
  const { run, pid, took } = await watched(t, code, { onLine });
  await assert.rejects(run, (error) => error === defect);
  assert.ok(took() < 30_000 && (process.platform === "win32" || !alive(pid())));
  const last = await watched(t, `fs.writeSync(1, "no line end");`, { onLine });
  await assert.rejects(last.run, (error) => error === defect);
});

test("a stopped eval stops the harness with it", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
  const { dir, command, runs, until, started, pid } = stubborn();
  const module = new URL("../../eval/drivers/process.mjs", import.meta.url).href;
  const script = `const { runAgent } = await import(${JSON.stringify(module)});
await runAgent({ command: ${JSON.stringify(command)}, args: [], env: process.env, cwd: ${JSON.stringify(dir)}, onLine() {} });`;
  const runner = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: "ignore", env: uninstrumentedEnv() });
  const ended = new Promise((resolve) => runner.on("exit", (code, signal) => resolve(signal)));
  try {
    assert.ok(await until(started));
    runner.kill("SIGINT");
    assert.equal(await ended, "SIGINT");
    assert.ok(await until(() => !runs("inside")));
  } finally {
    runner.kill("SIGKILL");
    for (const name of ["inside", "outside"]) if (runs(name)) process.kill(pid(name), "SIGKILL");
  }
});

test("only the words `--mode allow-all` start that mode: no default, no alias, no other spelling", async () => {
  assert.equal(modeFrom({}), "ask");
  assert.equal(modeFrom({ recipe: true }), "ask");
  assert.equal(modeFrom({ mode: "ask", recipe: true }), "ask");
  assert.equal(modeFrom({ mode: "allow-all" }), "allow-all");
  for (const mode of ["", "allow", "Allow-All", "allow_all", "yolo", "bypassPermissions"]) assert.throws(() => modeFrom({ mode }), /unknown mode/);
  assert.throws(() => modeFrom({ mode: "allow-all", recipe: true }), /--recipe is --mode ask/);
  for (const args of [
    ["--mode", "allow-all"],
    ["tasks", "--mode", "ask"],
    ["tasks", "--agent", "scripted", "--recipe"],
  ])
    await assert.rejects(main(args), /--mode and --recipe are for tasks --agent <name>/, args.join(" "));
  const run = (mode) => runTask(TASK, { driver: DRIVERS.claude, root: tempDir("ai4snow-mode-"), options: { mode, command: standIn().command } });
  for (const mode of ["", "allow", "ALLOW-ALL"]) await assert.rejects(run(mode), /unknown mode/);
});

test("--for names the recipe of a manual run: a headless agent takes only its own, else the command line is refused with exit 64", async () => {
  for (const [agent, other] of [
    ["claude", "codex"],
    ["codex", "copilot"],
    ["copilot", "manual"],
  ])
    await assert.rejects(
      main(["tasks", "--agent", agent, "--for", other, "--task", "t01"]),
      (error) =>
        error instanceof UsageError && error.message === `--for ${other} is for --agent manual: the ${agent} driver runs its own harness with its own recipe`,
    );
  const program = standIn();
  const refused = evalWith({ claude: program.command }, ["tasks", "--agent", "claude", "--for", "codex", "--task", "t01"]);
  assert.deepEqual([refused.status, refused.stdout, program.received()], [64, "", []]);
  assert.match(refused.stderr, /^eval: --for codex is for --agent manual/);
  const own = evalWith({ claude: program.command }, ["tasks", "--agent", "claude", "--for", "claude", "--task", "t01"]);
  assert.deepEqual([JSON.parse(own.stdout).map(({ agent }) => agent), program.received().length], [["claude"], 1]);
});
