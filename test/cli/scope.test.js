import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ES_PROBE_SCRIPT } from "../../build/analyzer/target.js";
import { CAPABILITIES_FILE, readCapabilities, recordCapabilities, voidCapability } from "../../build/knowledge/capabilities.js";
import { recordLive } from "../../build/knowledge/identity.js";
import { readHistory } from "../../build/history.js";
import { knowledgeDir, writeKnowledge } from "../../build/knowledge/store.js";
import { createRuntime, scriptsPageAnswer } from "../../eval/fake-glide/index.mjs";
import { dataDir, FIXED_NOW, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptOutput, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { knowledgeFixture } from "../support/knowledge.mjs";
import { tempDir } from "../support/tmp.mjs";

function setup() {
  const env = testEnv();
  writeInstance(env, "lab", { dataClass: "internal" });
  writeInstance(env, "dev", { dataClass: "none" });
  writeInstance(env, "prod", { protected: true });
  const script = path.join(tempDir("ai4snow-scope-"), "q.js");
  writeFileSync(script, "return 1;");
  return { env, script };
}

for (const command of ["check", "run"]) {
  test(`${command} rejects a blank scope before reading the script or contacting the instance (FIX-019)`, async () => {
    const { env, script } = setup();
    const fake = fakeFetch({});
    const cases = [
      [script, "--scope", ""],
      [script, "--scope", " \t "],
      [script + ".missing", "--scope="],
    ];
    if (command === "run") cases.push([script, "--dry-run", "--scope=  "]);
    for (const args of cases) {
      const out = await runCli([command, ...args, "-i", "lab"], { env, fetchImpl: fake.fetchImpl });
      assert.deepEqual(fake.calls, []);
      assert.deepEqual([out.exit, out.json.failure, out.json.message], [64, "usage", "--scope requires a non-empty value"]);
    }
  });
}

for (const scope of ["0123456789abcdef0123456789abcdef", "x_acme_app", "GLOBAL"]) {
  for (const instance of ["lab", "dev", "prod"]) {
    test(`run --scope ${scope} on ${instance}: refused with zero requests, by the class or the protection first (B-271)`, async () => {
      const { env, script } = setup();
      const fake = fakeFetch({});
      const out = await runCli(["run", script, "-i", instance, "--scope", scope], { env, fetchImpl: fake.fetchImpl });
      assert.deepEqual(fake.calls, []);
      if (instance === "lab") {
        assert.deepEqual([out.exit, out.json.failure], [64, "usage"]);
        assert.equal(out.json.message, "scoped runs are not supported yet (gs.print is not allowed in scoped apps); run in global");
        return;
      }
      const [failure, message] = {
        dev: ["class", "scoped runs (run --scope) is off because the class is confidential; a person changes it with ai-4-snow class -i dev --lower"],
        prod: ["protected", "scoped runs (run --scope) is off because the instance is protected; no flag unlocks it"],
      }[instance];
      assert.deepEqual([out.exit, out.json.failure, out.json.message], [3, failure, message]);
      assert.deepEqual([out.json.ran, out.json.needsUserConfirmation, out.json.instance], ["no", false, instance]);
      const [{ blocked }] = readHistory(instance, dataDir(env));
      assert.deepEqual([blocked.failure, blocked.message, blocked.flags.scope], [failure, message, scope]);
    });
  }
}

test("run --scope global is accepted and posts sys_scope=global", async () => {
  const { env, script } = setup();
  const fake = fakeFetch(scriptsBackground(scriptResult(1)));
  const out = await runCli(["run", script, "-i", "dev", "--scope", "global"], { env, fetchImpl: fake.fetchImpl });
  assert.equal(out.exit, 0, out.stderr);
  assert.deepEqual(fake.unexpected, []);
  const post = fake.calls.find((call) => call.key === "POST sys.scripts.do");
  assert.equal(post.body.get("sys_scope"), "global");
});

// B-613 (SAN-18): the target a script is judged for. Scoped runs stay refused (B-220): a scope
// only feeds the analyzer of `check`.
const ES2015 = "const n = 1;\nvar f = () => n;\nreturn f();\n";
const esLevel = (json) => json.analysis.findings.filter((f) => f.rule === "ES-LEVEL").map((f) => f.message);

test("check --scope reads the scope's js_level from the instance's knowledge; an unknown scope is KB-UNKNOWN-SCOPE (64)", async () => {
  const env = testEnv();
  writeInstance(env, "acme-dev", { host: "acme-dev.service-now.com" });
  writeKnowledge("acme-dev", "acme-dev.service-now.com", knowledgeFixture("acme-dev"), 1, dataDir(env));
  for (const scope of ["x_acme_wo", "s_wo"]) {
    const { exit, json } = await runCli(["check", "-", "-i", "acme-dev", "--scope", scope], { env, stdin: ES2015 });
    assert.equal(exit, 0);
    assert.deepEqual(json.analysis.target, { scope, es: "es2021", source: "scope" });
    assert.deepEqual(esLevel(json), []);
  }
  const unknown = await runCli(["check", "-", "-i", "acme-dev", "--scope", "x_acme_w"], { env, stdin: ES2015 });
  assert.equal(unknown.exit, 64);
  assert.equal(unknown.json.failure, "usage");
  assert.match(
    unknown.json.message,
    /^KB-UNKNOWN-SCOPE: the scope x_acme_w is not in the knowledge of this instance \(knowledge built .*\); did you mean x_acme_wo\?$/,
  );
  // FIX-012: the scope written in other letter case is the first suggestion.
  const cased = await runCli(["check", "-", "-i", "acme-dev", "--scope", "X_ACME_WO"], { env, stdin: ES2015 });
  assert.equal(cased.exit, 64);
  assert.match(
    cased.json.message,
    /^KB-UNKNOWN-SCOPE: the scope X_ACME_WO is not in the knowledge of this instance \(knowledge built .*\); did you mean x_acme_wo\?$/,
  );
  const global = await runCli(["check", "-", "-i", "acme-dev"], { env, stdin: ES2015 });
  assert.deepEqual(global.json.analysis.target, { scope: "global", es: "es5" });
  // The resolved scope reaches B-612's scoped-app rule; global keeps gs.print.
  const print = "gs.print('x');\nreturn 1;\n";
  const scoped = await runCli(["check", "-", "-i", "acme-dev", "--scope", "x_acme_wo"], { env, stdin: print });
  assert.ok(scoped.json.analysis.findings.some((f) => f.rule === "CORR-GS-PRINT-SCOPED"));
  const inGlobal = await runCli(["check", "-", "-i", "acme-dev"], { env, stdin: print });
  assert.ok(!inGlobal.json.analysis.findings.some((f) => f.rule === "CORR-GS-PRINT-SCOPED"));
});

test("probe --capabilities: a global scope that refuses ES2015+ syntax is recorded es5; --es es2021 stays refused", async () => {
  const { env } = setup();
  const runtime = createRuntime();
  const fake = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime)));
  const refused = await runCli(["check", "-", "-i", "dev", "--es", "es2021"], { env, stdin: ES2015 });
  assert.equal(refused.exit, 64);
  assert.match(refused.json.message, /^--es es2021 in the global scope needs a capability probe/);
  assert.match(refused.json.hint, /ai-4-snow probe --capabilities -i dev/);
  const { exit, json } = await runCli(["probe", "-i", "dev", "--capabilities"], { env, fetchImpl: fake.fetchImpl });
  assert.equal(exit, 0, JSON.stringify(json));
  assert.deepEqual([json.ok, json.ran, json.capabilities.globalEs, json.capabilities.recorded], [true, "no", "es5", true]);
  assert.equal(runtime.runs.length, 1);
  assert.ok(runtime.runs[0].script.includes(ES_PROBE_SCRIPT));
  assert.equal((await runCli(["check", "-", "-i", "dev", "--es", "es2021"], { env, stdin: ES2015 })).exit, 64);
  const history = await runCli(["history", "list", "-i", "dev"], { env });
  assert.deepEqual(
    history.json.entries.map((e) => [e.command, e.status]),
    [["probe", "finished"]],
  );
});

test("probe --capabilities reads the other compile wording as es5; a page without the wrapper's markers is exit 4 (B-232)", async () => {
  const { env } = setup();
  const probe = (post) =>
    runCli(["probe", "-i", "dev", "--capabilities"], {
      env,
      fetchImpl: fakeFetch(scriptsBackground(post, { "GET cancel_my_transaction.do": { body: "" } })).fetchImpl,
    });
  // The wrapper compiles the test itself (B-279): its P marker is a compile error, proven before any line ran.
  const compiled = await probe(
    scriptOutput((m) => [`${m.precondition}{"kind":"compile","detail":{"message":"syntax error","line":1}}`, `${m.meta}{"capture":{}}`]),
  );
  assert.equal(compiled.exit, 0, compiled.stdout);
  assert.deepEqual([compiled.json.ran, compiled.json.capabilities.globalEs, compiled.json.capabilities.recorded], ["no", "es5", true]);
  const unfinished = await probe(scriptOutput(() => []));
  assert.deepEqual([unfinished.exit, unfinished.json.failure, unfinished.json.ran, unfinished.json.capabilities], [4, "unknown", "unknown", undefined]);
});

test("probe --capabilities on a global scope that compiles ES2021 raises the global target until the build tag changes", async () => {
  const { env } = setup();
  const runtime = createRuntime({ ecmaVersion: 2021 });
  const { exit, json } = await runCli(["probe", "-i", "dev", "--capabilities"], {
    env,
    fetchImpl: fakeFetch(scriptsBackground(scriptsPageAnswer(runtime))).fetchImpl,
  });
  assert.equal(exit, 0, JSON.stringify(json));
  assert.deepEqual(json.capabilities, {
    globalEs: "es2021",
    build: "glide-fake-01-02-2026__patch0-fake",
    recorded: true,
    detail: "the global scope compiled and ran ES2015+ syntax on build glide-fake-01-02-2026__patch0-fake",
  });
  assert.equal(json.ran, "yes");
  assert.ok(json.untrusted.includes("capabilities"));
  const raised = await runCli(["check", "-", "-i", "dev"], { env, stdin: ES2015 });
  assert.deepEqual(raised.json.analysis.target, { scope: "global", es: "es2021", source: "probe" });
  // The arrow compiles; const still does not behave as in ES2015 in the global scope.
  assert.equal(esLevel(raised.json).length, 1);
  assert.match(esLevel(raised.json)[0], /legacy semantics/);
  assert.equal((await runCli(["check", "-", "-i", "dev", "--es", "es2021"], { env, stdin: ES2015 })).json.analysis.target.source, "flag");
  // A later run reported another build: the probe no longer counts.
  recordLive(
    knowledgeDir("dev", dataDir(env)),
    { format: 1, at: new Date(FIXED_NOW + 60_000).toISOString(), host: "dev1.service-now.com", build: "glide-next" },
    undefined,
  );
  const upgraded = await runCli(["check", "-", "-i", "dev"], { env, stdin: ES2015, now: () => FIXED_NOW + 120_000 });
  assert.deepEqual(upgraded.json.analysis.target, { scope: "global", es: "es5" });
});

test("FIX-020: a probe whose marker carries no build tag records its own host's last one, wherever live.json keeps it", async () => {
  const { env } = setup();
  const root = knowledgeDir("dev", dataDir(env));
  mkdirSync(root, { recursive: true });
  recordLive(root, { format: 1, at: new Date(FIXED_NOW - 60_000).toISOString(), host: "dev1.service-now.com", build: "glide-own" }, undefined);
  // Another host ran last: its record is at the top of live.json.
  recordLive(root, { format: 1, at: new Date(FIXED_NOW - 30_000).toISOString(), host: "dev2.service-now.com", build: "glide-other" }, undefined);
  const compileError = scriptOutput((m) => [`${m.precondition}{"kind":"compile","detail":{"message":"syntax error","line":1}}`, `${m.meta}{"capture":{}}`]);
  const { exit, json } = await runCli(["probe", "-i", "dev", "--capabilities"], { env, fetchImpl: fakeFetch(scriptsBackground(compileError)).fetchImpl });
  assert.equal(exit, 0, JSON.stringify(json));
  assert.deepEqual([json.capabilities.globalEs, json.capabilities.build], ["es5", "glide-own"]);
});

test("FIX-020: a later record of the probed host voids the capability wherever live.json keeps it: another build or identity, also when another host ran last", async () => {
  const probed = "glide-fake-01-02-2026__patch0-fake";
  for (const [later, es] of [
    [{ build: "glide-next", instanceName: "fakeglide" }, "es5"],
    [{ build: probed, instanceName: "fakeglide-reset" }, "es5"],
    [{ build: probed, instanceName: "fakeglide" }, "es2021"],
  ]) {
    const { env } = setup();
    const fake = fakeFetch(scriptsBackground(scriptsPageAnswer(createRuntime({ ecmaVersion: 2021 }))));
    assert.equal((await runCli(["probe", "-i", "dev", "--capabilities"], { env, fetchImpl: fake.fetchImpl })).json.capabilities.recorded, true);
    const root = knowledgeDir("dev", dataDir(env));
    recordLive(root, { format: 1, at: new Date(FIXED_NOW + 60_000).toISOString(), host: "dev1.service-now.com", ...later }, undefined);
    // Another host ran last: its record is at the top of live.json, the probed host's under others.
    recordLive(root, { format: 1, at: new Date(FIXED_NOW + 90_000).toISOString(), host: "dev2.service-now.com", build: "glide-other" }, undefined);
    const checked = await runCli(["check", "-", "-i", "dev"], { env, stdin: ES2015, now: () => FIXED_NOW + 120_000 });
    assert.equal(checked.json.analysis.target.es, es, JSON.stringify(later));
  }
});

// FIX-005: live.json is written only with knowledge, so a run voids the record itself.
const PROBED = "glide-fake-01-02-2026__patch0-fake";
const probeGlobal = async (env, instance = "dev") => {
  const fake = fakeFetch(scriptsBackground(scriptsPageAnswer(createRuntime({ ecmaVersion: 2021 }))));
  const { json } = await runCli(["probe", "-i", instance, "--capabilities"], { env, fetchImpl: fake.fetchImpl });
  assert.deepEqual([json.capabilities.globalEs, json.capabilities.build, json.capabilities.recorded], ["es2021", PROBED, true]);
};
/** A wrapped run's answer whose meta marker reports `identity`. */
const answered = (identity) => scriptsBackground(scriptOutput((m) => [`${m.result}1`, `${m.meta}${JSON.stringify({ ...identity, capture: {} })}`]));
const targetOf = async (env, now, instance = "dev") =>
  (await runCli(["check", "-", "-i", instance], { env, stdin: ES2015, now: () => now })).json.analysis.target;

for (const knowledge of [false, true]) {
  test(`FIX-005: a run that reports another build voids the recorded capability, ${knowledge ? "with" : "without"} knowledge`, async () => {
    const { env, script } = setup();
    if (knowledge) writeKnowledge("dev", "dev1.service-now.com", knowledgeFixture("acme-dev"), 1, dataDir(env));
    const file = path.join(knowledgeDir("dev", dataDir(env)), CAPABILITIES_FILE);
    await probeGlobal(env);
    const run = async (identity, at) => {
      const out = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: fakeFetch(answered(identity)).fetchImpl, now: () => at });
      assert.equal(out.exit, 0, out.stderr);
      assert.ok(!(out.json.warnings ?? []).some((warning) => /capability/.test(warning)), JSON.stringify(out.json.warnings));
    };
    // The probed build, and a marker that names none, leave the record.
    await run({ build: PROBED }, FIXED_NOW + 60_000);
    await run({}, FIXED_NOW + 120_000);
    assert.deepEqual(await targetOf(env, FIXED_NOW + 180_000), { scope: "global", es: "es2021", source: "probe" });
    await run({ build: "glide-next" }, FIXED_NOW + 240_000);
    assert.equal(existsSync(file), false);
    assert.deepEqual(await targetOf(env, FIXED_NOW + 300_000), { scope: "global", es: "es5" });
    // Voided for good: the old build's return does not bring the result back, a new probe does.
    await run({ build: PROBED }, FIXED_NOW + 360_000);
    assert.equal((await targetOf(env, FIXED_NOW + 420_000)).es, "es5");
  });
}

test("FIX-005: an inconclusive probe --capabilities on another build voids the recorded capability", async () => {
  const { env } = setup();
  await probeGlobal(env);
  const { json } = await runCli(["probe", "-i", "dev", "--capabilities"], {
    env,
    fetchImpl: fakeFetch(scriptsBackground(scriptOutput((m) => [`${m.error}{"message":"x"}`, `${m.meta}{"build":"glide-next","capture":{}}`]))).fetchImpl,
    now: () => FIXED_NOW + 60_000,
  });
  assert.deepEqual([json.capabilities.globalEs, json.capabilities.recorded], ["unknown", false], JSON.stringify(json));
  assert.deepEqual(await targetOf(env, FIXED_NOW + 120_000), { scope: "global", es: "es5" });
});

test(
  "FIX-005: a record that cannot be removed is a warning; the run keeps its exit code and result",
  { skip: process.platform === "win32" || process.getuid?.() === 0 ? "POSIX modes, not as root" : false },
  async () => {
    const { env, script } = setup();
    await probeGlobal(env);
    const folder = knowledgeDir("dev", dataDir(env));
    chmodSync(folder, 0o500);
    try {
      const out = await runCli(["run", script, "-i", "dev"], {
        env,
        fetchImpl: fakeFetch(answered({ build: "glide-next" })).fetchImpl,
        now: () => FIXED_NOW + 60_000,
      });
      assert.deepEqual([out.exit, out.json.result], [0, 1], out.stderr);
      assert.ok(out.json.warnings.includes("capability record not voided: EACCES"), JSON.stringify(out.json.warnings));
    } finally {
      chmodSync(folder, 0o700);
    }
  },
);

test("FIX-005: voidCapability removes the record only on a later marker of its own host with another build or identity", () => {
  const at = (ms) => new Date(FIXED_NOW + ms).toISOString();
  const seen = { format: 1, at: at(60_000), host: "dev1.service-now.com", build: "glide-a", instanceName: "dev1", instanceId: "1".repeat(32) };
  for (const [what, live, kept] of [
    ["no marker", undefined, true],
    ["the same build and identity", seen, true],
    ["another host", { ...seen, host: "dev2.service-now.com", build: "glide-b" }, true],
    ["a marker from before the probe", { ...seen, at: at(-60_000), build: "glide-b" }, true],
    ["another build", { ...seen, build: "glide-b" }, false],
    ["another instance_name", { ...seen, instanceName: "dev9" }, false],
    ["another instance_id", { ...seen, instanceId: "2".repeat(32) }, false],
  ]) {
    const root = tempDir("ai4snow-capability-");
    const { instanceName, instanceId } = seen;
    recordCapabilities(root, { at: at(0), host: seen.host, build: seen.build, globalEs: "es2021", live: { instanceName, instanceId } });
    voidCapability(root, live);
    assert.equal(readCapabilities(root) !== undefined, kept, what);
  }
  // Nothing recorded: nothing to void.
  voidCapability(path.join(tempDir("ai4snow-capability-"), "none"), seen);
});
