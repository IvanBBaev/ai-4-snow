import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runCli, testEnv, writeInstance, dataDir } from "../support/cli.mjs";
import { fakeFetch, scriptError, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

function setup() {
  const env = testEnv();
  writeInstance(env, "dev");
  const script = path.join(tempDir("ai4snow-post-"), "q.js");
  writeFileSync(script, "return 1;");
  return { env, script };
}

async function run(env, script, post, { now, extra = [] } = {}) {
  return runCli(["run", script, "-i", "dev", ...extra], { env, fetchImpl: fakeFetch(scriptsBackground(post)).fetchImpl, ...(now ? { now } : {}) });
}

test("a history path that is a file: exit 0, result kept, a warning", async () => {
  const { env, script } = setup();
  mkdirSync(dataDir(env), { recursive: true });
  writeFileSync(path.join(dataDir(env), "history"), "not a folder");
  const { exit, json, stderr } = await run(env, script, scriptResult({ n: 1 }));
  assert.equal(exit, 0);
  assert.deepEqual(json.result, { n: 1 });
  assert.match(json.warnings[0], /^history not written: /);
  assert.match(stderr, /warning: history not written/);
});

test(
  "a read-only AI4SNOW_HOME: exit 0, result kept, a warning",
  { skip: process.platform === "win32" ? "POSIX permissions" : process.getuid?.() === 0 ? "root ignores permissions" : false },
  async () => {
    const { env, script } = setup();
    chmodSync(env.AI4SNOW_HOME, 0o500);
    try {
      const { exit, json } = await run(env, script, scriptResult(2));
      assert.equal(exit, 0);
      assert.equal(json.result, 2);
      assert.match(json.warnings[0], /^history not written: EACCES/);
    } finally {
      chmodSync(env.AI4SNOW_HOME, 0o700);
    }
  },
);

test("--no-history creates no history folder", async () => {
  const { env, script } = setup();
  assert.equal((await run(env, script, scriptResult(1), { extra: ["--no-history"] })).exit, 0);
  assert.equal(existsSync(path.join(dataDir(env), "history")), false);
});

test("every injected post-run failure keeps the exit code and the result of the clean run", async () => {
  const breakers = {
    "history is a file": (env) => (mkdirSync(dataDir(env), { recursive: true }), writeFileSync(path.join(dataDir(env), "history"), "x")),
    "history file is a folder": (env) => mkdirSync(path.join(dataDir(env), "history", "dev.jsonl"), { recursive: true }),
    "clock throws": () => () => {
      throw new Error("clock exploded");
    },
  };
  for (const post of [scriptResult({ ok: 1 }), scriptError({ message: "bad", line: 1 })]) {
    const clean = setup();
    const reference = await run(clean.env, clean.script, post);
    for (const [name, breakIt] of Object.entries(breakers)) {
      const { env, script } = setup();
      const now = breakIt(env);
      const broken = await run(env, script, post, { now: typeof now === "function" ? now : undefined });
      assert.equal(broken.exit, reference.exit, name);
      assert.deepEqual(broken.json.result, reference.json.result, name);
      assert.deepEqual(broken.json.error, reference.json.error, name);
      assert.match(broken.json.warnings.at(-1), /^history not written: /, name);
    }
  }
});
