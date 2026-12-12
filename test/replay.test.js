import { test } from "node:test";
import assert from "node:assert/strict";
import { runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { FIXTURES_ROOT, listScenarios, loadScenario, replayFetch } from "./support/replay.mjs";
import { PLACEHOLDER } from "../scripts/sanitize-fixture.mjs";

/** An instance profile that matches the sanitized fixtures. */
function fixtureEnv(user = PLACEHOLDER.user) {
  const env = testEnv();
  writeInstance(env, "fixture", { host: PLACEHOLDER.host, user, password: PLACEHOLDER.password });
  return env;
}

function assertSubset(actual, expected, where) {
  for (const [key, value] of Object.entries(expected)) assert.deepEqual(actual?.[key], value, `${where}: ${key}`);
}

const scenarios = listScenarios();

test("the fixture tree holds labelled scenarios", () => {
  assert.ok(scenarios.length >= 3, "the synthetic scenarios exist");
  for (const dir of scenarios) {
    const scenario = loadScenario(dir);
    const synthetic = scenario.name.startsWith("synthetic/");
    assert.equal(scenario.meta.synthetic, synthetic, `${scenario.name}: synthetic fixtures live under synthetic/, recorded ones never do`);
    assert.ok(scenario.meta.run?.argv && scenario.meta.expect, `${scenario.name}: scenario.json has run and expect`);
  }
});

for (const dir of scenarios) {
  const scenario = loadScenario(dir);
  test(`replays ${scenario.name} end to end`, async () => {
    const replay = replayFetch(scenario);
    const { run, expect } = scenario.meta;
    const { exit, json, stderr } = await runCli([...run.argv, "-i", "fixture"], { env: fixtureEnv(), fetchImpl: replay.fetchImpl, stdin: run.stdin ?? "" });
    replay.assertComplete();
    assert.equal(exit, expect.exit, stderr);
    assertSubset(json, expect.json ?? {}, scenario.name);
  });
}

test("repeated set-cookie headers all reach the session", async () => {
  const replay = replayFetch(loadScenario(`${FIXTURES_ROOT}/synthetic/run-ok`));
  await runCli(["run", "--no-discover", "--no-history", "-i", "fixture"], { env: fixtureEnv(), fetchImpl: replay.fetchImpl, stdin: "return {n: 3};" });
  assert.equal(replay.calls[1].cookie, "JSESSIONID=FIXTURE_COOKIE; glide_session_store=FIXTURE_COOKIE; glide_user_route=FIXTURE_COOKIE");
});

test("the harness reports a request out of order and the exchanges not replayed", async () => {
  const replay = replayFetch(loadScenario(`${FIXTURES_ROOT}/synthetic/run-ok`));
  // probe never posts a script: its logout arrives where the scenario expects the POST.
  await runCli(["probe", "--no-discover", "-i", "fixture"], { env: fixtureEnv(), fetchImpl: replay.fetchImpl });
  assert.throws(() => replay.assertComplete(), (error) => {
    assert.match(error.message, /request 3 \(GET logout\.do\): expected POST sys\.scripts\.do/);
    assert.match(error.message, /exchange not replayed: 03-script\.json/);
    assert.match(error.message, /exchange not replayed: 04-logout\.json/);
    return true;
  });
});

test("the harness reports a recorded form field sent with another value", async () => {
  const replay = replayFetch(loadScenario(`${FIXTURES_ROOT}/synthetic/run-ok`));
  await runCli(["run", "--no-discover", "--no-history", "-i", "fixture"], { env: fixtureEnv("someone.else"), fetchImpl: replay.fetchImpl, stdin: "return 1;" });
  assert.throws(() => replay.assertComplete(), /request 1 \(POST login\.do\): field user_name is "someone\.else", recorded "fixture\.user"/);
});

test("the harness rejects a malformed exchange", () => {
  assert.throws(
    () => replayFetch([{ request: { method: "GET", path: "logout.do" }, response: { status: 200, headers: {}, body: "" } }]),
    /request\.path must be an absolute path/,
  );
  assert.throws(
    () => replayFetch([{ request: { method: "GET", path: "/logout.do", headers: { cookie: "x" } }, response: { status: 200, headers: {}, body: "" } }]),
    /unknown request key\(s\) headers/,
  );
});
