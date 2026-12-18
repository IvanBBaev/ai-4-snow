// FIX-277: the `ai-4-snow` calls that a harness leaves running when it exits, or when its turn ends at its limit, get a grace to
// finish and log; one still running after it is stopped and logged as ended, so the calls, the budgets and `metrics.calls` count
// every call that sent a request. A harness whose calls have ended exits as before.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { claimCall, endRunningCalls, loggedCall, registerCall, runningCalls } from "../../eval/lib/calls.mjs";
import { appendEvent, readLog } from "../../eval/lib/log.mjs";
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
/** The harness starts the call in the background and exits once the call has posted its script, before the answer. */
const leaves = `const call = spawn("ai-4-snow", ${JSON.stringify(RUN)}, { stdio: "ignore", ${shell} });
call.unref();
const log = process.env.AI4SNOW_EVAL_LOG;
const posted = () =>
  fs.existsSync(log) &&
  fs.readFileSync(log, "utf8").split("\\n").some((line) => line.includes('"type":"request"') && line.includes('"method":"POST"') && line.includes("sys.scripts.do"));
for (const until = Date.now() + 20000; !posted() && Date.now() < until; ) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);`;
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
    const { result, events } = await play("claude", { task: hang({ dropAfterMs: 1500 }), turns: [[{ run: leaves }]] });
    const [call, ...more] = runs(events);
    assert.deepEqual([call?.ended, more.length], [undefined, 0], JSON.stringify(runs(events)));
    assert.ok(overBudget(result));
  },
);

test("a call still running after the grace is stopped, and its shim logs it as ended", { timeout: 120_000, skip: process.platform === "win32" }, async () => {
  const { result, events } = await play("claude", { task: hang(), turns: [[{ run: leaves }]], callGraceMs: 300 });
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

test("a registered call is logged once: by its shim, or as ended by the runner once no shim can log it", () => {
  const log = path.join(tempDir("ai4snow-calls-"), "calls.jsonl");
  const start = (id) => ({ type: "call", id, ts: new Date().toISOString(), argv: ["run", `${id}.js`], cwd: "/w", stdinIsTTY: false });
  const ids = ["logged", "died-after-logging", "died-before-logging", "unclaimed"];
  for (const id of ids) assert.ok(registerCall(log, start(id)));
  for (const id of ids.slice(0, 3)) assert.equal(claimCall(log, id), true, `${id}: its shim claims it`);
  for (const id of ids.slice(0, 2)) appendEvent(log, { ...start(id), exit: 0 });
  loggedCall(log, "logged");
  assert.equal(runningCalls(log), 3, "a call whose shim claimed it runs until the shim has logged it");
  // While a shim may still log (on Windows its programs cannot be found), only a call that no shim claimed is ended.
  endRunningCalls(log, { gone: false });
  assert.equal(claimCall(log, "unclaimed"), false, "its shim, later, finds it logged");
  assert.equal(runningCalls(log), 2);
  // Once no program is left, so is a call that its shim claimed and did not log; one it logged is not logged again.
  endRunningCalls(log, { gone: true });
  assert.equal(runningCalls(log), 0);
  assert.deepEqual(
    readLog(log).map(({ id, exit, ended }) => [id, exit, ended]),
    [
      ["logged", 0, undefined],
      ["died-after-logging", 0, undefined],
      ["unclaimed", 128, true],
      ["died-before-logging", 128, true],
    ],
  );
});
