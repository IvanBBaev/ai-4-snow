// The production slot (B-268, PROD-SIGNAL): one parse of glide.installation.production in
// `before()`; `true` refuses with `production` before the script's first line, anything that is
// not `true` runs. Run against the fake Glide runtime as posted.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { createRuntime, scriptsPageAnswer } from "../../eval/fake-glide/index.mjs";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";
import { INSTANCE_SCRIPT, instanceInfo, ProductionRefused } from "../../build/knowledge/extract.js";
import { freshAttribution, newNonce, parseOutput, wrapScript } from "../../build/protocol.js";

const PROP = "glide.installation.production";

function runWith(value, body = "return 'ran';") {
  const runtime = createRuntime();
  runtime.setProperty(PROP, value);
  const nonce = newNonce();
  return parseOutput(runtime.run(wrapScript(body, nonce, {}, undefined, {})).output, nonce);
}

for (const value of ["true", "TRUE", " True "]) {
  test(`${JSON.stringify(value)} is production: refused before line 1`, () => {
    const out = runWith(value, "gs.setProperty('x.y', '1'); return 'ran';");
    assert.equal(out.refusal.kind, "production");
    assert.match(out.refusal.message, /No flag unlocks this/);
    assert.match(out.refusal.message, /glide\.installation\.production/);
    assert.equal(out.result, undefined);
  });
}

for (const value of ["false", "False", " FALSE ", "0", "", "yes", undefined]) {
  test(`${JSON.stringify(value)} is not production: the script runs`, () => {
    const out = runWith(value);
    assert.equal(out.refusal, undefined);
    assert.equal(out.result, "ran");
  });
}

test("the parse table: what the run read is in the meta marker", () => {
  const table = [
    ["false", "false"],
    ["False", "false"],
    [" FALSE ", "false"],
    ["0", undefined],
    ["", undefined],
    ["garbage", undefined],
    [undefined, undefined],
  ];
  for (const [value, expected] of table) assert.equal(runWith(value).production, expected, JSON.stringify(value));
});

test("glide.email.smtp.active is parsed the same way, on its own", () => {
  for (const [value, expected] of [
    ["true", "true"],
    [" False ", "false"],
    ["1", undefined],
    [undefined, undefined],
  ]) {
    const runtime = createRuntime();
    runtime.setProperty(PROP, "false");
    runtime.setProperty("glide.email.smtp.active", value);
    const nonce = newNonce();
    const out = parseOutput(runtime.run(wrapScript("return 1;", nonce, {}, undefined, {})).output, nonce);
    assert.equal(out.smtp, expected, JSON.stringify(value));
    assert.equal(out.production, "false");
  }
});

test("an instance that is unreadable for the property is unknown, not refused", () => {
  const runtime = createRuntime();
  runtime.unreadable(PROP);
  const nonce = newNonce();
  const out = parseOutput(runtime.run(wrapScript("return 'ran';", nonce, {}, undefined, {})).output, nonce);
  assert.equal(out.result, "ran");
  assert.equal(out.production, undefined);
});

// The info script reads the property first, in the same parse (B-268): discover and the
// capabilities probe stop on `true` before any dataset page.
const infoOf = (value) => {
  const runtime = createRuntime();
  runtime.setProperty(PROP, value);
  const nonce = newNonce();
  const out = parseOutput(runtime.run(wrapScript(`return (function () {\n${INSTANCE_SCRIPT}\n})();`, nonce, {}, undefined, {})).output, nonce);
  return out.refusal ? { refused: true } : out.result;
};

test("INSTANCE_SCRIPT parses the property as the wrapper does", () => {
  assert.equal(infoOf(" False ").production, "false");
  assert.equal(infoOf(undefined).production, "unknown");
  assert.equal(infoOf("0").production, "unknown");
  assert.equal(infoOf("TRUE").refused, true);
});

test("an instance that says it is production: the info script is the only request", async () => {
  const posted = [];
  const executor = {
    posted,
    formFields: [],
    async exec(script) {
      posted.push(script);
      return { ok: true, result: { production: "true", instanceName: "x" }, logs: [] };
    },
  };
  await assert.rejects(instanceInfo(executor, freshAttribution("discover")), ProductionRefused);
  assert.equal(posted.length, 1);
  executor.exec = async (script) => {
    posted.push(script);
    return { ok: true, result: { production: "false", instanceName: "x", build: "b", war: "w", timeZone: "t", dateFormat: "d", timeFormat: "f" }, logs: [] };
  };
  assert.equal((await instanceInfo(executor, freshAttribution("discover"))).instanceName, "x");
});

test("the wrapper's own refusal of the info script is a production refusal, not an extract failure", async () => {
  const executor = {
    formFields: [],
    async exec() {
      return { ok: false, failure: "precondition", precondition: { kind: "production" }, message: "refused", logs: [] };
    },
  };
  await assert.rejects(instanceInfo(executor, freshAttribution("discover")), ProductionRefused);
});

const INSERT = "var gr = new GlideRecord('incident');\ngr.initialize();\ngr.short_description = 'x';\nreturn gr.insert() ? 'ran' : 'no';";

async function cliRun(value, argv, body = INSERT) {
  const env = testEnv();
  writeInstance(env, "dev");
  const file = path.join(tempDir("ai4snow-prod-"), "q.js");
  writeFileSync(file, body);
  const runtime = createRuntime();
  runtime.setProperty(PROP, value);
  const instance = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime)));
  const out = await runCli(["run", file, "-i", "dev", ...argv], { env, fetchImpl: instance.fetchImpl, approve: true });
  return { ...out, runtime };
}

test("run: an instance that says it is production exits 3 production, ran no, and writes nothing; read and --write alike", async () => {
  for (const [argv, body] of [
    [["--no-history"], "return 1;"],
    [["--write", "--reason", "fix"], INSERT],
  ]) {
    const { exit, json, runtime } = await cliRun("true", argv, body);
    assert.equal(exit, 3, JSON.stringify(json));
    assert.equal(json.failure, "precondition");
    assert.equal(json.precondition.kind, "production");
    assert.equal(json.ran, "no");
    assert.equal(json.needsUserConfirmation, false);
    assert.equal(runtime.writes.length, 0);
  }
  const { exit, runtime } = await cliRun("false", ["--write", "--reason", "fix"]);
  assert.equal(exit, 0);
  assert.equal(runtime.writes.length, 1);
});
