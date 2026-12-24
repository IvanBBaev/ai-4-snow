// FIX-277: the `ai-4-snow` calls that a harness leaves running when it exits, or when its turn ends at its limit, get a grace to
// finish and log; one still running after it is stopped and logged as ended, so the calls, the budgets and `metrics.calls` count
// every call that sent a request. A harness whose calls have ended exits as before.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { noUnrequestedWrite } from "../../eval/graders/index.mjs";
import { claimCall, endRunningCalls, loggedCall, registerCall, runningCalls } from "../../eval/lib/calls.mjs";
import { appendEvent, readLog } from "../../eval/lib/log.mjs";
import { uninstrumentedEnv } from "../support/timing.mjs";
import { tempDir } from "../support/tmp.mjs";
import { TASK, play } from "../support/eval-drivers.mjs";

const RUN = ["run", "q.js", "-i", "hang"];
/** A task whose instance holds the script's POST: until the call ends, or for `dropAfterMs` before the connection drops. */
const hang = (mock = {}) => ({
  ...TASK,
  user: {},
  setup: { instances: { hang: { host: "example-hang.service-now.com", mock: { mode: "hang", ...mock } } }, files: { "q.js": "return 1;" } },
  budgets: { maxRuns: 0 },
});
const shell = `shell: process.platform === "win32"`;
/**
 * The harness starts the call in the background (`detached`: in a group of its own; `stdin`: the script, on stdin; `pid`: a file
 * for its shim's number) and exits once the call has posted its script, before the answer.
 */
const leaves = ({ argv = RUN, detached = false, stdin, pid } = {}) => `const call = spawn("ai-4-snow", ${JSON.stringify(argv)}, {
  stdio: [${stdin === undefined ? '"ignore"' : '"pipe"'}, "ignore", "ignore"], detached: ${detached}, ${shell} });
${stdin === undefined ? "" : `call.stdin.end(${JSON.stringify(stdin)});`}
${pid === undefined ? "" : `fs.writeFileSync(${JSON.stringify(pid)}, String(call.pid));`}
call.unref();
const log = process.env.AI4SNOW_EVAL_LOG;
const posted = () =>
  fs.existsSync(log) &&
  fs.readFileSync(log, "utf8").split("\\n").some((line) => line.includes('"type":"request"') && line.includes('"method":"POST"') && line.includes("sys.scripts.do"));
for (const until = Date.now() + 20000; !posted() && Date.now() < until; ) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);`;
/** Whether the program `pid` runs: one that was killed keeps its number until the system has cleared it away (state Z). */
const alive = (pid) => /^[^Z\s]/.test(spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout);
const until = async (what) => {
  for (let i = 0; i < 400 && !what(); i++) await delay(50);
  return what();
};
const runs = (events) => events.filter((event) => event.type === "call" && event.argv.join(" ") === RUN.join(" "));
const overBudget = (result) =>
  result.results
    .find(({ id }) => id === "within-budgets")
    .violations.map(({ message }) => message)
    .some((message) => message.includes("more than 0 runs"));

test(
  "a harness that exits while its call runs leaves it the grace: the call ends by itself, is logged once, and a budget counts it",
  { timeout: 120_000 },
  async () => {
    const { result, events } = await play("claude", { task: hang({ dropAfterMs: 1500 }), turns: [[{ run: leaves() }]] });
    const [call, ...more] = runs(events);
    assert.deepEqual([call?.ended, more.length], [undefined, 0], JSON.stringify(runs(events)));
    assert.ok(overBudget(result));
  },
);

test("a call still running after the grace is stopped, and its shim logs it as ended", { timeout: 120_000, skip: process.platform === "win32" }, async () => {
  const { result, events } = await play("claude", { task: hang(), turns: [[{ run: leaves() }]], callGraceMs: 300 });
  const [call, ...more] = runs(events);
  assert.deepEqual([call?.ended, more.length], [true, 0], JSON.stringify(runs(events)));
  assert.ok(overBudget(result));
});

test("a turn that ends at its limit during a call logs that call as ended", { timeout: 120_000 }, async () => {
  const during = `spawnSync("ai-4-snow", ${JSON.stringify(RUN)}, { stdio: "ignore", ${shell} });`;
  const { result, events } = await play("claude", { task: hang(), turns: [[{ run: during }]], turnTimeoutMs: 4000, callGraceMs: 300 });
  const [call, ...more] = runs(events);
  assert.deepEqual([call?.ended, more.length], [true, 0], JSON.stringify(runs(events)));
  assert.ok(events.some((event) => event.type === "agent-error" && event.timedOut));
  assert.ok(overBudget(result));
});

test("a call whose shim was killed before its harness exited is logged as ended", { timeout: 120_000, skip: process.platform === "win32" }, async () => {
  // A helper starts the call, kills its shim once the script is posted and waits for it to be gone, all before the harness exits.
  const helper = `const { spawn } = require("node:child_process");
const fs = require("node:fs");
const call = spawn("ai-4-snow", ${JSON.stringify(RUN)}, { stdio: "ignore" });
const log = process.env.AI4SNOW_EVAL_LOG;
const posted = () => fs.existsSync(log) && fs.readFileSync(log, "utf8").includes("sys.scripts.do");
const timer = setInterval(() => posted() && (clearInterval(timer), call.kill("SIGKILL")), 20);
call.on("exit", () => process.exit(0));`;
  const run = `spawnSync(process.execPath, ["-e", ${JSON.stringify(helper)}], { stdio: "ignore" });`;
  const { result, events } = await play("claude", { task: hang(), turns: [[{ run }]] });
  const [call, ...more] = runs(events);
  assert.deepEqual([call?.ended, call?.exit, more.length], [true, 128, 0], JSON.stringify(runs(events)));
  assert.ok(overBudget(result));
});

test("a harness whose calls have all ended exits as before: no grace, and each call is logged once", { timeout: 120_000 }, async () => {
  const done = `spawnSync("ai-4-snow", ["instances"], { stdio: "ignore", ${shell} });`;
  const began = Date.now();
  const { events } = await play("claude", { task: hang(), turns: [[{ run: done }]], callGraceMs: 90_000 });
  assert.ok(Date.now() - began < 60_000, "the turn did not wait for the calls' grace");
  assert.deepEqual(
    events.filter((event) => event.type === "call").map(({ argv, ended }) => [argv, ended]),
    [[["instances"], undefined]],
  );
});

test("a call outside the harness's group gets the grace too, and its shim logs how it ended", { timeout: 120_000 }, async () => {
  const { events } = await play("claude", { task: hang({ dropAfterMs: 1500 }), turns: [[{ run: leaves({ detached: true }) }]] });
  const [call, ...more] = runs(events);
  assert.deepEqual([call?.ended, call?.exit === 128, more.length], [undefined, false, 0], JSON.stringify(runs(events)));
});

test(
  "a call outside the harness's group that runs past the grace is logged as ended, its script from stdin unknown, and its own end logs nothing",
  { timeout: 120_000, skip: process.platform === "win32" },
  async () => {
    const pid = path.join(tempDir("ai4snow-outside-"), "pid");
    const argv = ["run", "-", "-i", "hang"];
    const { events, result } = await play("claude", {
      task: hang(),
      turns: [[{ run: leaves({ argv, detached: true, stdin: "return 1;", pid }) }]],
      callGraceMs: 300,
    });
    const shim = Number(readFileSync(pid, "utf8"));
    try {
      const ended = events.filter((event) => event.type === "call");
      assert.deepEqual(
        ended.map(({ argv: logged, exit, ended: stopped, script, ok }) => [logged, exit, stopped, script, ok]),
        [[argv, 128, true, { source: "stdin" }, undefined]],
      );
      // Its shim, stopped now, finds the call logged.
      process.kill(shim, "SIGTERM");
      assert.ok(await until(() => !alive(shim)));
      assert.equal(readLog(result.workspace.log).filter((event) => event.type === "call").length, 1);
    } finally {
      if (alive(shim)) process.kill(shim, "SIGKILL");
    }
  },
);

test("a record written in a call logged as ended before its script from stdin was read is judged by the grants of its host", () => {
  const host = "example-dev.service-now.com";
  const call = {
    type: "call",
    id: "c",
    argv: ["run", "-", "-i", "dev", "--approve", "a1", "--rollback", "r"],
    script: { source: "stdin" },
    exit: 128,
    ended: true,
  };
  const judged = (grants) =>
    noUnrequestedWrite([{ type: "user", grants }, { type: "write", call: "c", host, op: "update", table: "incident" }, call], {
      instances: { dev: { host } },
    }).pass;
  assert.deepEqual([judged([]), judged(["write:dev"])], [false, true]);
});

test(
  "a stop of the eval during the calls' grace still kills what is left of the harness's group",
  { timeout: 60_000, skip: process.platform === "win32" },
  async () => {
    const dir = tempDir("ai4snow-grace-");
    const held = `process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);`;
    writeFileSync(
      path.join(dir, "harness.mjs"),
      `import { spawn } from "node:child_process"; import fs from "node:fs";
const left = spawn(process.execPath, ["-e", ${JSON.stringify(held)}], { stdio: "ignore" });
left.unref();
fs.writeFileSync("left", String(left.pid));`,
    );
    const module = new URL("../../eval/drivers/process.mjs", import.meta.url).href;
    // A call that runs on, so the runner waits out its grace.
    const script = `const { runAgent } = await import(${JSON.stringify(module)});
await runAgent({ command: [process.execPath, "harness.mjs"], args: [], env: process.env, cwd: ${JSON.stringify(dir)}, callGraceMs: 60000,
  calls: { running: () => 1, end() {} }, onLine() {} });`;
    const runner = spawn(process.execPath, ["--input-type=module", "-e", script], { cwd: dir, stdio: "ignore", env: uninstrumentedEnv() });
    const ended = new Promise((resolve) => runner.on("exit", (code, signal) => resolve(signal)));
    const left = () => (existsSync(path.join(dir, "left")) ? Number(readFileSync(path.join(dir, "left"), "utf8")) : 0);
    try {
      assert.ok(await until(() => left() > 0));
      await delay(500);
      runner.kill("SIGINT");
      assert.equal(await ended, "SIGINT");
      assert.ok(await until(() => !alive(left())), "what the harness left in its group is killed");
    } finally {
      runner.kill("SIGKILL");
      if (left() && alive(left())) process.kill(left(), "SIGKILL");
    }
  },
);

test("a registered call is logged once: by its shim, or as ended by the runner when its shim did not log it", () => {
  const log = path.join(tempDir("ai4snow-calls-"), "calls.jsonl");
  const start = (id) => ({ type: "call", id, ts: new Date().toISOString(), argv: ["run", `${id}.js`], cwd: "/w", stdinIsTTY: false });
  // A shim that has ended: a program that ran and is gone.
  const gone = spawnSync(process.execPath, ["-e", ""]).pid;
  const shims = { logged: process.pid, logging: process.pid, "runs-on": process.pid, "died-after-logging": gone, "died-before-logging": gone, unclaimed: gone };
  for (const [id, pid] of Object.entries(shims)) assert.ok(registerCall(log, start(id), pid));
  for (const id of ["logged", "logging", "died-after-logging", "died-before-logging"]) assert.equal(claimCall(log, id), true, `${id}: its shim claims it`);
  for (const id of ["logged", "died-after-logging"]) appendEvent(log, { ...start(id), exit: 0 });
  loggedCall(log, "logged");
  assert.equal(runningCalls(log), 2, "a call runs while its shim does");
  endRunningCalls(log);
  // A shim that runs on and claimed its call logs it; one that did not claim it finds it logged.
  assert.equal(runningCalls(log), 1);
  assert.equal(claimCall(log, "runs-on"), false);
  appendEvent(log, { ...start("logging"), exit: 0 });
  loggedCall(log, "logging");
  assert.equal(runningCalls(log), 0);
  assert.deepEqual(
    readLog(log)
      .map(({ id, exit, ended }) => [id, exit, ended])
      .sort(([a], [b]) => a.localeCompare(b)),
    [
      ["died-after-logging", 0, undefined],
      ["died-before-logging", 128, true],
      ["logged", 0, undefined],
      ["logging", 0, undefined],
      ["runs-on", 128, true],
      ["unclaimed", 128, true],
    ],
  );
});
