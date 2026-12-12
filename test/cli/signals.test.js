import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { testEnv, writeInstance } from "../support/cli.mjs";
import { tempDir } from "../support/tmp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const bin = path.join(root, "build", "bin.js");
const preload = pathToFileURL(path.join(root, "test", "support", "hung-instance.mjs")).href;

// Windows has no POSIX signals for child processes; Ctrl+C there ends the process (README).
test(
  "SIGTERM during a hung POST logs out and reports interrupted with ran unknown",
  { skip: process.platform === "win32" ? "no POSIX signals on Windows" : false },
  async () => {
    const env = testEnv();
    writeInstance(env, "dev");
    const dir = tempDir("ai4snow-signal-");
    const script = path.join(dir, "q.js");
    writeFileSync(script, "return 1;");
    const log = path.join(dir, "requests.log");
    const child = spawn(process.execPath, ["--import", preload, bin, "run", script, "-i", "dev", "--no-history"], {
      env: { PATH: process.env.PATH, ...env, AI4SNOW_FAKE_LOG: log },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    const deadline = Date.now() + 10_000;
    while (!(existsSync(log) && readFileSync(log, "utf8").includes("POST sys.scripts.do"))) {
      assert.ok(Date.now() < deadline, "the POST never started");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    child.kill("SIGTERM");
    const code = await new Promise((resolve) => child.on("close", resolve));
    assert.equal(code, 4);
    assert.ok(readFileSync(log, "utf8").split("\n").includes("GET logout.do"), "a logout was attempted");
    const json = JSON.parse(stdout);
    assert.deepEqual([json.failure, json.ran], ["interrupted", "unknown"]);
  },
);
