import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { dataDir, FIXED_NOW, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";

const LOGIN_PAGE = { body: '<form action="login.do"><input name="user_password"></form>' };
const REJECTED = scriptsBackground(scriptResult(1), { "POST login.do": LOGIN_PAGE, "GET sys.scripts.do": LOGIN_PAGE });

function setup() {
  const env = testEnv();
  writeInstance(env, "dev");
  return env;
}

async function cli(env, argv, answers, now = FIXED_NOW) {
  const instance = fakeFetch(answers);
  const result = await runCli([...argv, "-i", "dev"], { env, fetchImpl: instance.fetchImpl, stdin: "return 1;", now: () => now });
  return { ...result, instance };
}

test("a rejected login exits 2 with reason and hint; the next run, probe and discover are refused with zero requests", async () => {
  const env = setup();
  const first = await cli(env, ["run", "--no-history"], REJECTED);
  assert.equal(first.exit, 2);
  assert.deepEqual([first.json.failure, first.json.reason, first.json.ran], ["auth", "credentials", "no"]);
  assert.match(first.json.hint, /SN_PASSWORD/);
  assert.ok(existsSync(path.join(dataDir(env), "state", "dev", "auth-fail.json")));
  for (const argv of [["run", "--no-history"], ["probe"], ["discover"]]) {
    const again = await cli(env, argv, {}, FIXED_NOW + 60_000);
    assert.equal(again.exit, 2, argv[0]);
    assert.deepEqual([again.json.failure, again.json.reason], ["auth", "backoff"], argv[0]);
    assert.deepEqual(again.instance.calls, [], `${argv[0]} sent a request`);
    assert.match(again.stderr, /^ai-4-snow: auth: /m);
    assert.doesNotMatch(again.stdout + again.stderr, /--allow-protected/);
  }
});

test("--retry-auth signs in despite the backoff", async () => {
  const env = setup();
  await cli(env, ["probe"], REJECTED);
  const retried = await cli(env, ["run", "--no-history", "--retry-auth"], scriptsBackground(scriptResult(7)));
  assert.equal(retried.exit, 0);
  assert.equal(retried.json.result, 7);
  const after = await cli(env, ["probe"], scriptsBackground(undefined));
  assert.equal(after.exit, 0, "the successful sign-in cleared the backoff");
});

test("an instance failure exits 2 with failure instance and starts no backoff", async () => {
  const env = setup();
  const down = await cli(env, ["probe"], scriptsBackground(undefined, { "POST login.do": { status: 503, body: "<h1>under maintenance</h1>" } }));
  assert.equal(down.exit, 2);
  assert.deepEqual([down.json.failure, down.json.reason, down.json.ran], ["instance", "maintenance", "no"]);
  assert.equal(down.json.excerpt, undefined);
  const next = await cli(env, ["probe"], scriptsBackground(undefined));
  assert.equal(next.exit, 0);
});

test("run, probe and discover list --retry-auth in their help", async () => {
  for (const command of ["run", "probe", "discover"]) {
    const { exit, stdout } = await runCli([command, "--help"]);
    assert.equal(exit, 0);
    assert.match(stdout, /--retry-auth/, command);
  }
});
