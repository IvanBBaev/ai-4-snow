import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";

test("the test preload isolates the environment: no AI4SNOW_*/XDG_* variables and a temporary home (B-256)", () => {
  const marker = globalThis[Symbol.for("ai-4-snow.test-isolation")];
  assert.ok(marker, "test/support/isolate.mjs was not preloaded");
  assert.deepEqual(
    Object.keys(process.env).filter((name) => /^(AI4SNOW_|XDG_)/.test(name)),
    [],
  );
  assert.equal(process.env.LOCALAPPDATA, undefined);
  assert.equal(process.env.APPDATA, undefined);
  assert.equal(os.homedir(), marker.home);
  assert.ok(marker.home.startsWith(os.tmpdir()) || marker.home.includes("ai4snow-test-home-"), marker.home);
});
