import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readHistory } from "../../build/history.js";
import { dataDir, testEnv, writeInstance } from "../support/cli.mjs";
import { assertSchema } from "../support/schema.mjs";
import { handlesSignals } from "../support/stopped-children.mjs";
import { tempDir } from "../support/tmp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const bin = path.join(root, "build", "bin.js");
const preload = pathToFileURL(path.join(root, "test", "support", "hung-instance.mjs")).href;
const POST = "POST sys.scripts.do";
const CANCEL = "GET cancel_my_transaction.do";
const LOGOUT = "GET logout.do";

// Windows has no POSIX signals for child processes; Ctrl+C there ends the process (README).
const NO_SIGNALS = process.platform === "win32" ? "no POSIX signals on Windows" : false;

/** Starts `ai-4-snow run` against the hung instance (hung-instance.mjs); `dead` lists requests that never answer. */
function hungRun({ dead = [] } = {}) {
  const env = testEnv();
  writeInstance(env, "dev");
  const dir = tempDir("ai4snow-signal-");
  const script = path.join(dir, "q.js");
  writeFileSync(script, "return 1;");
  const log = path.join(dir, "requests.log");
  // Through NODE_OPTIONS: the bin refuses node's own --import at start-up (FIX-017).
  // The CLI ends itself on each signal sent here, and only its own process runs that code: its coverage counts.
  const child = handlesSignals(
    spawn(process.execPath, [bin, "run", script, "-i", "dev"], {
      env: { PATH: process.env.PATH, ...env, AI4SNOW_FAKE_LOG: log, AI4SNOW_FAKE_HANG: dead.join(","), NODE_OPTIONS: `--import=${preload}` },
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );
  const output = { stdout: "" };
  child.stdout.on("data", (chunk) => (output.stdout += chunk));
  const closed = new Promise((resolve) => child.on("close", resolve));
  const requests = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
  /** Resolves once `key` was requested. */
  const reached = async (key) => {
    const deadline = Date.now() + 10_000;
    while (!requests().includes(key)) {
      assert.ok(Date.now() < deadline, `${key} never came`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  return { env, child, output, closed, requests, reached };
}

// B-033: the first signal aborts the session; the POST in flight gets one cancel request, then the
// logout, and the output (and the history's finished line) carry cancel, never "cancelled".
test(
  "SIGTERM during a hung POST: the cancel, then the logout; exit 4, interrupted, ran unknown, cancel requested in the output and the history (B-033)",
  { skip: NO_SIGNALS },
  async () => {
    const { env, child, output, closed, requests, reached } = hungRun();
    await reached(POST);
    child.kill("SIGTERM");
    const code = await closed;
    assert.equal(code, 4, output.stdout);
    assert.deepEqual(requests(), ["POST login.do", "GET sys.scripts.do", POST, CANCEL, LOGOUT]);
    const json = JSON.parse(output.stdout);
    assertSchema(json, code);
    assert.deepEqual([json.ok, json.failure, json.ran, json.cancel], [false, "interrupted", "unknown", "requested"]);
    assert.doesNotMatch(json.message, /cancel/i, "nothing says that the transaction was cancelled");
    const finished = readHistory("dev", dataDir(env)).at(-1)?.finished;
    assert.deepEqual(finished?.outcome, { ok: false, failure: "interrupted", ran: "unknown", cancel: "requested", message: json.message });
  },
);

test("a second SIGTERM while the cancel hangs ends the process at once, before the logout and without output (B-033)", { skip: NO_SIGNALS }, async () => {
  const { child, output, closed, requests, reached } = hungRun({ dead: [CANCEL] });
  await reached(POST);
  child.kill("SIGTERM");
  await reached(CANCEL);
  child.kill("SIGTERM");
  assert.equal(await closed, 143);
  assert.equal(output.stdout, "");
  assert.deepEqual(requests(), ["POST login.do", "GET sys.scripts.do", POST, CANCEL]);
});
