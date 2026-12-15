// B-305 / KNW-18: `run --kb <build_id>` checks the knowledge build against the selected
// instance before any request; the domain-separation warning comes from the stored knowledge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { writeKnowledge } from "../../build/knowledge/store.js";
import { dataDir, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptOutput, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { knowledgeFixture, plausible } from "../support/knowledge.mjs";
import { tempDir } from "../support/tmp.mjs";

const info = (extra = {}) => ({
  instanceName: "x",
  instanceId: "",
  build: "glide-xanadu-07-02-2024__patch1-09-25-2024",
  war: "",
  timeZone: "UTC",
  dateFormat: "",
  timeFormat: "",
  dictCount: -1,
  dictUpdated: "",
  domainSeparated: false,
  sessionDomain: "",
  ...extra,
});
const knowledge = (extra) =>
  plausible({
    info: info(extra),
    warnings: [],
    datasets: {
      tables: [["t1", "incident", "Incident", "", "global", "0"]],
      fields: [["incident", "number", "Number", "string", "", "40", "0", "0", "1", "1", "global"]],
    },
  });

function setup() {
  const env = testEnv();
  writeInstance(env, "a");
  writeInstance(env, "b");
  const a = writeKnowledge("a", "a1.service-now.com", knowledge(), 1, dataDir(env)).buildId;
  const b = writeKnowledge("b", "b1.service-now.com", knowledge(), 1, dataDir(env)).buildId;
  const script = path.join(tempDir("ai4snow-kb-"), "q.js");
  writeFileSync(script, "return 1;");
  return { env, script, a, b };
}

test("a build id of instance A run with -i B exits 64 before any request and names A", async () => {
  const { env, script, a } = setup();
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit, json, stdout, stderr } = await runCli(["run", script, "-i", "b", "--kb", a], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 64);
  assert.equal(json.failure, "knowledge");
  assert.match(json.message, new RegExp(`knowledge build ${a} is not a build of instance "b"; it is a build of "a"\\. Nothing was sent`));
  assert.match(json.hint, /ai-4-snow kb status -i b/);
  assert.equal(instance.calls.length, 0);
  assert.ok(!`${stdout}${stderr}`.includes("--allow-protected"));
});

test("an id that is no build at all, or not a build id, exits 64 before any request", async () => {
  const { env, script } = setup();
  for (const [id, failure] of [
    ["20200101T000000Z-abcdef", "knowledge"],
    ["latest", "usage"],
    ["../a", "usage"],
  ]) {
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    const { exit, json } = await runCli(["run", script, "-i", "b", "--kb", id], { env, fetchImpl: instance.fetchImpl });
    assert.equal(exit, 64, id);
    assert.equal(json.failure, failure, id);
    assert.equal(instance.calls.length, 0, id);
  }
});

test("the build of the selected instance runs and echoes kb.checked", async () => {
  const { env, script, b } = setup();
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit, json } = await runCli(["run", script, "-i", "b", "--kb", b], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 0);
  assert.deepEqual(json.kb, { checked: b, current: true, stale: false });
  assert.equal(json.warnings, undefined);
  assert.equal(instance.calls.length, 4);
});

test("a kept older build still belongs to the instance, with current false and a warning", async () => {
  const { env, script, b } = setup();
  writeKnowledge("b", "b1.service-now.com", knowledge({ build: "glide-xanadu-07-02-2024__patch2-10-25-2024" }), 1, dataDir(env));
  const { exit, json } = await runCli(["run", script, "-i", "b", "--kb", b], { env, fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl });
  assert.equal(exit, 0);
  assert.deepEqual(json.kb, { checked: b, current: false, stale: false });
  assert.match(json.warnings.join("\n"), new RegExp(`knowledge build ${b} is no longer the current one of "b"`));
});

test("a build taken from another host than the profile now points at exits 64", async () => {
  const { env, script, b } = setup();
  writeInstance(env, "b", { host: "b2.service-now.com" });
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit, json } = await runCli(["run", script, "-i", "b", "--kb", b], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 64);
  assert.equal(json.failure, "knowledge");
  assert.match(json.message, /describes b1\.service-now\.com, but instance "b" now points at b2\.service-now\.com\. Nothing was sent/);
  assert.equal(instance.calls.length, 0);
});

test("the run's build marker differing from the checked build adds a warning, with no extra request", async () => {
  const { env, script, b } = setup();
  const instance = fakeFetch(
    scriptsBackground(
      scriptOutput((markers) => [
        `${markers.result}1`,
        `${markers.meta}${JSON.stringify({ build: "glide-yokohama-12-18-2024__patch0-01-08-2025", capture: {} })}`,
      ]),
    ),
  );
  const { exit, json } = await runCli(["run", script, "-i", "b", "--kb", b], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 0);
  assert.equal(instance.calls.length, 4);
  // FIX-098: the warning names the knowledge build by its id; the tag the instance reported is in `build`, which `untrusted` lists.
  assert.ok(json.warnings.includes(`the instance runs another platform build (see build) than knowledge build ${b} was taken on; verify critical fields live`));
  assert.equal(json.build, "glide-yokohama-12-18-2024__patch0-01-08-2025");
  assert.ok(json.untrusted.includes("build"));
  assert.doesNotMatch(json.warnings.join("\n"), /glide-/);
});

test("kb.checked survives the spill summary", async () => {
  const { env, script, b } = setup();
  const out = path.join(tempDir("ai4snow-kb-out-"), "run.json");
  const { json } = await runCli(["run", script, "-i", "b", "--kb", b, "--out", out], {
    env,
    fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl,
  });
  assert.equal(json.truncated, true);
  assert.deepEqual(json.kb, { checked: b, current: true, stale: false });
  assert.deepEqual(JSON.parse(readFileSync(out, "utf8")).kb, { checked: b, current: true, stale: false });
});

test("a domain-separated instance's run warns that results depend on the session domain", async () => {
  const env = testEnv();
  writeInstance(env, "ds");
  writeKnowledge("ds", "ds1.service-now.com", knowledge({ domainSeparated: true }), 1, dataDir(env));
  const script = path.join(tempDir("ai4snow-kb-"), "q.js");
  writeFileSync(script, "return 1;");
  const { exit, json } = await runCli(["run", script, "-i", "ds"], { env, fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl });
  assert.equal(exit, 0);
  assert.deepEqual(json.warnings, ['instance "ds" is domain separated: results and counts depend on the session\'s domain; say so when reporting them']);
});

/** A fake instance whose meta marker names the session domain `domain`. */
const inDomain = (domain) =>
  fakeFetch(scriptsBackground(scriptOutput((m) => [`${m.result}1`, `${m.meta}${JSON.stringify({ capture: {}, sessionDomain: domain })}`])));

test("an instance that is not domain separated, or not known to be, gets no domain warning and no domain", async () => {
  for (const domainSeparated of [false, null]) {
    const env = testEnv();
    writeInstance(env, "dev");
    writeKnowledge("dev", "dev1.service-now.com", knowledge({ domainSeparated }), 1, dataDir(env));
    const script = path.join(tempDir("ai4snow-kb-"), "q.js");
    writeFileSync(script, "return 1;");
    const { json } = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: inDomain("global").fetchImpl });
    assert.equal(json.warnings, undefined, String(domainSeparated));
    assert.equal(json.domain, undefined, String(domainSeparated));
    const status = await runCli(["kb", "status", "-i", "dev"], { env });
    assert.equal(status.json.sessionDomain, undefined, String(domainSeparated));
  }
});

// B-611 / ARCH-09 on the synthetic domain-separated fixture (test/fixtures/kb-acme-ds).
test("a domain-separated instance: kb status names the discovering session's domain, a run reports its session domain", async () => {
  const env = testEnv();
  // B-340: names are kept and shown only on synthetic and internal profiles, by builds that say so.
  writeInstance(env, "ds", { dataClass: "synthetic" });
  const fixture = { ...knowledgeFixture("acme-ds"), domainNames: true };
  const [, acme, beta] = fixture.datasets.domains.map(([sysId]) => sysId);
  writeKnowledge("ds", "ds1.service-now.com", fixture, 1, dataDir(env));
  const status = await runCli(["kb", "status", "-i", "ds"], { env });
  assert.equal(status.json.domainSeparated, true);
  assert.deepEqual(status.json.sessionDomain, { sysId: acme, name: "ACME" });

  const script = path.join(tempDir("ai4snow-kb-"), "q.js");
  writeFileSync(script, "return 1;");
  const run = await runCli(["run", script, "-i", "ds"], { env, fetchImpl: inDomain(beta).fetchImpl });
  assert.equal(run.exit, 0);
  assert.deepEqual(run.json.domain, { sysId: beta, name: "ACME Beta" });
  assert.ok(run.json.untrusted.includes("domain"), "the domain name is instance text");
  assert.match(run.json.warnings.join("\n"), /is domain separated: results and counts depend on the session's domain/);
  const unknown = await runCli(["run", script, "-i", "ds"], { env, fetchImpl: inDomain("0123456789abcdef0123456789abcdef").fetchImpl });
  assert.deepEqual(unknown.json.domain, { sysId: "0123456789abcdef0123456789abcdef" }, "a domain the knowledge does not list keeps its sys_id only");
});
