import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkNodeVersion, MIN_NODE } from "../build/node-guard.js";
import { runCli, testEnv } from "./support/cli.mjs";

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "build", "bin.js");

test("the built bin prints the same help as main", async () => {
  const env = testEnv();
  const spawned = spawnSync(process.execPath, [bin, "--help"], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
  assert.equal(spawned.status, 0, spawned.stderr);
  assert.match(spawned.stdout, /^ai-4-snow — governed, instance-aware ServiceNow access for AI coding agents\n/);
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
