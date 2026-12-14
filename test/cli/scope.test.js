import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { ES_PROBE_SCRIPT } from "../../build/analyzer/target.js";
import { recordLive } from "../../build/knowledge/identity.js";
import { knowledgeDir, writeKnowledge } from "../../build/knowledge/store.js";
import { createRuntime, scriptsPageAnswer } from "../../eval/fake-glide/index.mjs";
import { dataDir, FIXED_NOW, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptOutput, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { knowledgeFixture } from "../support/knowledge.mjs";
import { tempDir } from "../support/tmp.mjs";

function setup() {
  const env = testEnv();
  writeInstance(env, "dev");
  writeInstance(env, "prod", { protected: true });
  const script = path.join(tempDir("ai4snow-scope-"), "q.js");
  writeFileSync(script, "return 1;");
  return { env, script };
}

for (const scope of ["0123456789abcdef0123456789abcdef", "x_acme_app", "GLOBAL"]) {
  for (const instance of ["dev", "prod"]) {
    test(`run --scope ${scope} on ${instance}: refused with exit 64 and zero requests`, async () => {
      const { env, script } = setup();
      const fake = fakeFetch({});
      const out = await runCli(["run", script, "-i", instance, "--scope", scope], { env, fetchImpl: fake.fetchImpl });
      assert.equal(out.exit, 64);
      assert.equal(out.json.failure, "usage");
      assert.equal(out.json.message, "scoped runs are not supported yet (gs.print is not allowed in scoped apps); run in global");
      assert.deepEqual(fake.calls, []);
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
