// The live tier's harness, offline: gating, refusal, record mode and the dry run
// plumbing, all with fake profiles and a fake fetch. Never contacts an instance.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createMatcher, hashList } from "../../scripts/identifier-gate.mjs";
import { scanFixtureTree } from "../support/fixture-guard.mjs";
import { fakeFetch, nonceOf } from "../support/fake-fetch.mjs";
import { loadScenario } from "../support/replay.mjs";
import { tempDir } from "../support/tmp.mjs";
import { writeInstance } from "../support/cli.mjs";
import { LIVE_FIXTURES, REPO_ROOT, liveTier, readAllowList, replayTier, resolveLiveTier, writeRecording } from "./harness.mjs";
import { SCENARIOS } from "./scenarios.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const PDI = "dev00000.service-now.com";
const CANARY = "CANARY-7f3c9e1d";
const returnOne = SCENARIOS.find((s) => s.id === "return-1");

/** An env with a temp config folder, one profile and (optionally) an allow-list outside the repo. */
function liveEnv({ host = PDI, protected: isProtected = false, allow = [PDI], extra = {} } = {}) {
  const env = { AI4SNOW_HOME: tempDir("ai4snow-live-"), AI4SNOW_LIVE_INSTANCE: "pdi", ...extra };
  writeInstance(env, "pdi", { host, user: "jane.doe", password: CANARY, protected: isProtected });
  if (allow) writeFileSync(path.join(env.AI4SNOW_HOME, "live-allowlist"), `# PDIs the live tier may use\n${allow.join("\n")}\n`);
  return env;
}

const resolve = (env, options = {}) => resolveLiveTier({ env, enabled: true, ...options });

test("without AI4SNOW_LIVE_INSTANCE the tier is skipped and reads nothing", () => {
  const env = { AI4SNOW_HOME: path.join(tempDir("ai4snow-live-"), "does-not-exist") };
  for (const enabled of [false, true]) {
    const tier = resolveLiveTier({ env, enabled });
    assert.equal(tier.state, "skip");
    assert.match(tier.reason, /AI4SNOW_LIVE_INSTANCE/);
  }
});

test("the gate (npm test / npm run check) skips the tier even when the variable is set", () => {
  const tier = resolveLiveTier({ env: liveEnv({ protected: true }), enabled: false });
  assert.equal(tier.state, "skip");
  assert.match(tier.reason, /npm run test:live/);
});

test("a protected profile is refused, also when SN_PROTECTED is missing", () => {
  assert.deepEqual(Object.keys(resolve(liveEnv())), ["state", "profile", "host"]);
  const tier = resolve(liveEnv({ protected: true }));
  assert.equal(tier.state, "refuse");
  assert.match(tier.reason, /protected/);
  const env = liveEnv();
  writeFileSync(path.join(env.AI4SNOW_HOME, "instances", "pdi.env"), `SN_INSTANCE=${PDI}\nSN_USER=jane.doe\nSN_PASSWORD=${CANARY}\n`);
  assert.match(resolve(env).reason, /protected/);
});

test("a host that is not a PDI is refused even when allow-listed", () => {
  for (const host of ["example.service-now.com", "x-acme.servicenowservices.com", "devtest.service-now.com"]) {
    const tier = resolve(liveEnv({ host, allow: [host] }));
    assert.equal(tier.state, "refuse", host);
    assert.match(tier.reason, /not a personal developer instance/, host);
  }
});

test("the PDI host must be in an allow-list kept outside the repository", () => {
  assert.match(resolve(liveEnv({ allow: null })).reason, /no allow-list/);
  assert.match(resolve(liveEnv({ allow: ["dev11111.service-now.com"] })).reason, /not in the allow-list/);
  const inRepo = liveEnv({ extra: { AI4SNOW_LIVE_ALLOWLIST: path.join(REPO_ROOT, "live-allowlist") } });
  assert.match(resolve(inRepo).reason, /inside the repository/);
  const elsewhere = path.join(tempDir("ai4snow-allow-"), "hosts");
  writeFileSync(elsewhere, `  DEV00000.service-now.com  # the owner's PDI\n`);
  assert.deepEqual(readAllowList(elsewhere), [PDI]);
  const tier = resolve(liveEnv({ allow: null, extra: { AI4SNOW_LIVE_ALLOWLIST: elsewhere } }));
  assert.equal(tier.state, "ready");
  assert.equal(tier.host, PDI);
  assert.equal(tier.profile.name, "pdi");
});

test("an unknown or broken profile, pull-request runs and a record dir inside the repo are refused", () => {
  assert.match(resolve(liveEnv({ extra: { AI4SNOW_LIVE_INSTANCE: "nope" } })).reason, /Unknown instance "nope"/);
  assert.match(resolve(liveEnv({ extra: { GITHUB_EVENT_NAME: "pull_request_target" } })).reason, /never on pull requests/);
  assert.match(resolve(liveEnv({ extra: { AI4SNOW_RECORD_DIR: path.join(REPO_ROOT, "test", "fixtures", "rec") } })).reason, /inside the repository/);
  const recordDir = path.join(tempDir("ai4snow-rec-"), "new");
  assert.equal(resolve(liveEnv({ extra: { AI4SNOW_RECORD_DIR: recordDir } })).recordDir, recordDir);
});

/** Runs test/live/live.test.js in a child `node --test` (no network either way). */
function runLiveFile(env, { enable }) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("AI4SNOW_") && key !== "NODE_TEST_CONTEXT"));
  // --import takes a URL: a bare Windows path (D:\…) is read as a URL scheme.
  const preload = (file) => ["--import", pathToFileURL(file).href];
  // The fetch guard alone: the child gets exactly the environment this test builds (no isolation).
  const args = [...preload(path.join(REPO_ROOT, "test", "support", "fetch-guard.mjs")), ...(enable ? preload(path.join(here, "enable.mjs")) : [])];
  const child = spawnSync(process.execPath, [...args, "--test", "--test-reporter=tap", path.join(here, "live.test.js")], {
    cwd: REPO_ROOT,
    env: { ...clean, ...env },
    encoding: "utf8",
  });
  const count = (name) => Number(child.stdout.match(new RegExp(`^# ${name} (\\d+)$`, "m"))?.[1]);
  return { status: child.status, out: child.stdout, pass: count("pass"), fail: count("fail"), skipped: count("skipped") };
}

test("without the variable every live test is skipped and the run passes", () => {
  for (const enable of [false, true]) {
    const run = runLiveFile({ AI4SNOW_HOME: tempDir("ai4snow-live-") }, { enable });
    assert.equal(run.status, 0, run.out);
    assert.equal(run.skipped, SCENARIOS.length + 1, run.out);
    assert.equal(run.fail, 0);
  }
});

test("pointed at a protected profile, the tier refuses to start", () => {
  const run = runLiveFile(liveEnv({ protected: true }), { enable: true });
  assert.notEqual(run.status, 0);
  assert.equal(run.fail, 1);
  assert.match(run.out, /not ok \d+ - live tier preflight/);
  assert.match(run.out, /refuses to start: profile "pdi" is protected/);
  assert.equal(run.skipped, SCENARIOS.length);
  assert.doesNotMatch(run.out, new RegExp(CANARY));
});

/** A fake PDI whose answers carry what the sanitizer must remove. */
function fakePdi() {
  const location = { location: `https://${PDI}/welcome.do` };
  return fakeFetch({
    "POST login.do": {
      status: 302,
      headers: { ...location, "set-cookie": "JSESSIONID=8F3A1C0D9E7B6A5F4E3D2C1B0A998877; Path=/; HttpOnly", "x-request-id": "abc" },
    },
    "GET sys.scripts.do": {
      body: `<html><script>var g_ck = 'c3f1e2d4a5b6978812ab34cd56ef7890'; var userName = 'jane.doe';</script><form><textarea name="script"></textarea><input type="hidden" name="sysparm_ck" value="c3f1e2d4a5b6978812ab34cd56ef7890"></form> jane.doe@acme.org</html>`,
    },
    "POST sys.scripts.do": (call) => ({
      body: `Script completed in scope global: script<PRE>*** Script: @@A4S:${nonceOf(call.body.get("script"))}:R@@1<BR/>*** Script: @@A4S:${nonceOf(call.body.get("script"))}:M@@{&quot;capture&quot;:{}}<BR/></PRE><a href="https://${PDI}/x.do">x</a>`,
    }),
    "GET logout.do": { status: 302, headers: location },
  });
}

test("record mode writes only sanitized exchanges, and they replay through the same body", async () => {
  const recordDir = tempDir("ai4snow-rec-");
  const tier = resolve(liveEnv({ extra: { AI4SNOW_RECORD_DIR: recordDir } }));
  assert.equal(tier.state, "ready");
  const pdi = fakePdi();
  const session = liveTier(tier, { fetchImpl: pdi.fetchImpl, pace: 0, now: () => new Date("2026-01-02T00:00:00Z") }).open(returnOne);
  await returnOne.body(session);
  const recorded = session.finish();
  assert.deepEqual(pdi.log(), ["POST login.do", "GET sys.scripts.do", "POST sys.scripts.do", "GET logout.do"]);
  assert.deepEqual(recorded.files, ["01-login.json", "02-form.json", "03-script.json", "04-logout.json", "scenario.json"]);
  assert.match(recorded.summary, /cookie|csrf token|host/);

  assert.deepEqual(scanFixtureTree(recordDir), []);
  const written = readdirSync(recorded.dir)
    .map((f) => readFileSync(path.join(recorded.dir, f), "utf8"))
    .join("\n");
  for (const secret of [CANARY, PDI, "dev00000", "jane.doe", "8F3A1C0D9E7B6A5F4E3D2C1B0A998877", "c3f1e2d4a5b6978812ab34cd56ef7890", "x-request-id"])
    assert.ok(!written.includes(secret), secret);
  assert.ok(existsSync(path.join(recordDir, "return-1.summary.txt")));

  const scenario = loadScenario(recorded.dir);
  assert.equal(scenario.meta.synthetic, false);
  assert.equal(scenario.meta.sanitizerVersion, 1);
  assert.deepEqual(scenario.meta.expect, { exit: 0, json: { ok: true, ran: "yes" } });
  assert.match(scenario.exchanges[2].response.body, /@@A4S:\{\{NONCE\}\}:R@@1/);

  const replayed = replayTier({ fixturesRoot: recordDir }).open(returnOne);
  await returnOne.body(replayed);
  replayed.finish();
});

test("a recording the sanitizer cannot clean is not written at all", () => {
  const dir = tempDir("ai4snow-rec-");
  const exchange = { request: { method: "GET", path: "/x.do" }, response: { status: 200, headers: {}, body: `pw ${CANARY}` } };
  assert.throws(
    () => writeRecording({ dir, id: "leak", exchanges: [exchange], meta: { synthetic: false }, host: PDI, user: "jane.doe", password: CANARY }),
    /recording leak not written; the sanitized output still holds:\n {2}01-x-do\.json: the password/,
  );
  assert.deepEqual(readdirSync(dir), []);
});

test("a recording never prints a deny-list entry: exchange names are shown as the identifier gate prints paths (B-504)", () => {
  const dir = tempDir("ai4snow-rec-");
  // A synthetic entry in a scoped page's path: it reaches the exchange's file name and its content.
  const matcher = createMatcher(hashList("Halvenor Trestle").list);
  const exchange = { request: { method: "GET", path: "/x_halvenor_trestle_page.do" }, response: { status: 200, headers: {}, body: `pw ${CANARY}` } };
  let message = "";
  assert.throws(
    () => writeRecording({ dir, id: "leak", exchanges: [exchange], meta: { synthetic: false }, host: PDI, user: "jane.doe", password: CANARY, matcher }),
    (error) => (message = error.message).startsWith("recording leak not written"),
  );
  assert.match(message, /^ {2}<withheld>: a deny-list entry in the file name$/m);
  assert.match(message, /^ {2}<withheld>: the password$/m);
  assert.match(message, /^ {2}<withheld>: deny-list$/m);
  assert.doesNotMatch(message, /halvenor|trestle/i);
  assert.deepEqual(readdirSync(dir), []);
});

test("live sessions are read-only, paced and capped", async () => {
  const tier = resolve(liveEnv());
  const pdi = fakePdi();
  const session = liveTier(tier, { fetchImpl: pdi.fetchImpl, pace: 0, maxScripts: 1 }).open(returnOne);
  await assert.rejects(session.cli(["run"], { stdin: "var gr = new GlideRecord('incident'); gr.insert();" }), /read-only/);
  await assert.rejects(session.cli(["run"], { stdin: "gs.setProperty('x', 'y');" }), /read-only/);
  assert.deepEqual(pdi.log(), [], "nothing was sent");
  await session.cli(["run", "--no-history"], { stdin: "return 1;" });
  await assert.rejects(session.cli(["run", "--no-history"], { stdin: "return 1;" }), /more than 1 scripts/);
  assert.equal(session.finish(), undefined, "no record dir, nothing written");
});

test("every live scenario has a synthetic replay fixture that passes the fixture guard", () => {
  assert.deepEqual(scanFixtureTree(LIVE_FIXTURES), []);
  const ids = SCENARIOS.map((s) => s.replay?.fixture ?? s.id);
  assert.deepEqual(readdirSync(LIVE_FIXTURES).sort(), [...ids].sort());
  for (const id of ids) assert.equal(loadScenario(path.join(LIVE_FIXTURES, id)).meta.synthetic, true, id);
});
