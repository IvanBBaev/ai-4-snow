import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** Kept by the preload for the identifier gate (B-504); every other AI4SNOW_* variable goes. */
const KEPT = ["AI4SNOW_DENYLIST", "AI4SNOW_DENYLIST_REQUIRED"];

test("the test preload isolates the environment: no AI4SNOW_*/XDG_* variables and a temporary home (B-256)", () => {
  const marker = globalThis[Symbol.for("ai-4-snow.test-isolation")];
  assert.ok(marker, "test/support/isolate.mjs was not preloaded");
  assert.deepEqual(
    Object.keys(process.env).filter((name) => /^(AI4SNOW_|XDG_)/.test(name) && !KEPT.includes(name)),
    [],
  );
  assert.equal(process.env.LOCALAPPDATA, undefined);
  assert.equal(process.env.APPDATA, undefined);
  assert.equal(os.homedir(), marker.home);
  assert.ok(marker.home.startsWith(os.tmpdir()) || marker.home.includes("ai4snow-test-home-"), marker.home);
});

test("the preload keeps only the identifier gate's AI4SNOW_DENYLIST and AI4SNOW_DENYLIST_REQUIRED (B-504)", () => {
  const child = spawnSync(
    process.execPath,
    ["--import", "./test/support/isolate.mjs", "-e", "console.log(JSON.stringify(Object.keys(process.env).filter((n) => /^(AI4SNOW_|XDG_)/.test(n)).sort()))"],
    {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        AI4SNOW_DENYLIST: path.join(os.tmpdir(), "not-read.txt"),
        AI4SNOW_DENYLIST_REQUIRED: "true",
        AI4SNOW_DENYLIST_EXTRA: "1",
        AI4SNOW_HOME: path.join(os.tmpdir(), "not-used"),
        XDG_CONFIG_HOME: path.join(os.tmpdir(), "not-used"),
      },
    },
  );
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), KEPT);
});
