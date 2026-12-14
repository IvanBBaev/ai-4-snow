import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkNodeVersion, MIN_NODE } from "../build/node-guard.js";
import { runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { tempDir } from "./support/tmp.mjs";

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "build", "bin.js");

test("the built bin prints the same help as main", async () => {
  const env = testEnv();
  const spawned = spawnSync(process.execPath, [bin, "--help"], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
  assert.equal(spawned.status, 0, spawned.stderr);
  assert.match(spawned.stdout, /^ai-4-snow — human-controlled, instance-aware ServiceNow access for AI coding agents\n/);
  assert.equal(spawned.stdout, (await runCli(["--help"], { env })).stdout);
});

test("the version guard refuses Node below the floor with the exit-64 envelope", () => {
  assert.equal(MIN_NODE, "22.13.0");
  const failure = checkNodeVersion("20.11.0");
  assert.deepEqual({ ...failure, message: undefined }, { v: 1, command: "bin", ok: false, failure: "usage", message: undefined });
  assert.match(failure.message, /needs Node 22\.13\.0 or newer; this is Node 20\.11\.0/);
  assert.ok(checkNodeVersion("22.12.0"));
  assert.ok(checkNodeVersion("v12.22.12"));
  for (const ok of ["22.13.0", "22.20.1", "23.0.0", "24.15.0", "v26.1.0"]) assert.equal(checkNodeVersion(ok), undefined, ok);
});

test("the bin passes node's own flags in: a protected instance refuses `node --import … bin.js` before any request (OD-30)", () => {
  const env = testEnv();
  writeInstance(env, "prod", { protected: true });
  const script = path.join(tempDir("ai4snow-bin-"), "q.js");
  writeFileSync(script, "return 1;");
  const guard = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "support", "fetch-guard.mjs")).href;
  const argv = ["run", script, "-i", "prod", "--allow-protected", "--reason", "the user confirmed in chat", "--ticket", "CHG0000001"];
  // AI4SNOW_TRANSPORT=fetch: should the refusal ever fail, the guard stops the request.
  const spawned = spawnSync(process.execPath, ["--import", guard, bin, ...argv], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...env, AI4SNOW_TRANSPORT: "fetch" },
  });
  assert.equal(spawned.status, 64, spawned.stdout);
  const json = JSON.parse(spawned.stdout);
  assert.equal(json.failure, "config");
  assert.match(json.message, /node started with --import \(/);
  assert.doesNotMatch(spawned.stdout, /fetch-guard/, "the flag's value is never shown");
});
