import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { dataDir, runCli, testEnv, writeInstance } from "../support/cli.mjs";

/** The old layout: knowledge, history and spill files next to instances/ in AI4SNOW_HOME. */
function legacyTree() {
  const env = testEnv();
  writeInstance(env, "dev");
  const home = env.AI4SNOW_HOME;
  mkdirSync(path.join(home, "knowledge", "dev"), { recursive: true });
  writeFileSync(path.join(home, "knowledge", "dev", "meta.json"), '{"format":1}');
  mkdirSync(path.join(home, "history"));
  writeFileSync(path.join(home, "history", "dev.jsonl"), '{"at":"x"}\n');
  return env;
}

test("other commands only warn about the old layout", async () => {
  const env = legacyTree();
  const { exit, stderr } = await runCli(["instances"], { env });
  assert.equal(exit, 0);
  assert.match(stderr, /files of the old layout found \(knowledge, history\).*ai-4-snow migrate/);
  assert.ok(existsSync(path.join(env.AI4SNOW_HOME, "knowledge")), "nothing moved implicitly");
});

test("migrate moves the old layout, keeps the content, and is idempotent", async () => {
  const env = legacyTree();
  const first = await runCli(["migrate"], { env });
  assert.equal(first.exit, 0);
  assert.deepEqual(
    first.json.moved.map((m) => m.item),
    ["knowledge", "history"],
  );
  assert.equal(first.json.dataDir, dataDir(env));
  assert.equal(readFileSync(path.join(dataDir(env), "knowledge", "dev", "meta.json"), "utf8"), '{"format":1}');
  assert.equal(readFileSync(path.join(dataDir(env), "history", "dev.jsonl"), "utf8"), '{"at":"x"}\n');
  assert.ok(!existsSync(path.join(env.AI4SNOW_HOME, "knowledge")));
  assert.ok(existsSync(path.join(env.AI4SNOW_HOME, "instances", "dev.env")), "profiles stay in the config folder");
  const second = await runCli(["migrate"], { env });
  assert.deepEqual([second.json.moved, second.json.skipped], [[], []]);
  assert.equal((await runCli(["instances"], { env })).stderr, "");
});

test("migrate never overwrites: an existing target is skipped and reported", async () => {
  const env = legacyTree();
  mkdirSync(path.join(dataDir(env), "history"), { recursive: true });
  const { json } = await runCli(["migrate"], { env });
  assert.deepEqual(
    json.moved.map((m) => m.item),
    ["knowledge"],
  );
  assert.deepEqual(
    json.skipped.map((m) => m.item),
    ["history"],
  );
  assert.ok(existsSync(path.join(env.AI4SNOW_HOME, "history", "dev.jsonl")));
});

test("instances output names no filesystem path", async () => {
  const env = legacyTree();
  const { stdout } = await runCli(["instances"], { env });
  assert.ok(!stdout.includes(env.AI4SNOW_HOME));
});
