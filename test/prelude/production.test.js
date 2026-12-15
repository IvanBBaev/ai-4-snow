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
import { EXIT, preconditionExit } from "../../build/errors.js";
import { runScript } from "../../build/runner.js";
import { productionChange } from "../../build/story/production.js";
import { PRODUCTION_MESSAGE, PRODUCTION_UNKNOWN_MESSAGE } from "../../build/prelude/production.js";
import { freshAttribution, newNonce, parseOutput, wrapScript } from "../../build/protocol.js";

const PROP = "glide.installation.production";

function runWith(value, body = "return 'ran';", hooks = {}) {
  const runtime = createRuntime();
  runtime.setProperty(PROP, value);
  const nonce = newNonce();
  return parseOutput(runtime.run(wrapScript(body, nonce, {}, undefined, hooks)).output, nonce);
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
  const { exit, json, runtime } = await cliRun("false", ["--write", "--reason", "fix"]);
  assert.equal(exit, 0);
  // The result's own value is for the story commands (B-969): run does not print it.
  assert.ok(!("production" in json));
  assert.equal(runtime.writes.length, 1);
});

// B-969 (PROD-IN-FRAME): the frame mode of the same slot. Only an explicit `false` passes.
const UNREADABLE = Symbol("unreadable");
const PROFILE = { name: "dev", baseUrl: "https://dev1.service-now.com", user: "admin", password: "pw", protected: false, file: "" };
const FRAME_TABLE = [
  [undefined, "production-unknown"],
  ["", "production-unknown"],
  ["garbage", "production-unknown"],
  ["0", "production-unknown"],
  ["false;", "production-unknown"],
  [UNREADABLE, "production-unknown"],
  ["true", "production"],
  ["TRUE", "production"],
  [" True ", "production"],
  ["false", null],
  ["  False  ", null],
];

for (const [value, kind] of FRAME_TABLE) {
  test(`in a frame ${typeof value === "symbol" ? "an unreadable property" : JSON.stringify(value)} ${kind ? `is refused: ${kind}` : "passes"}`, async () => {
    const runtime = createRuntime();
    if (value === UNREADABLE) runtime.unreadable(PROP);
    else runtime.setProperty(PROP, value);
    const instance = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime)));
    const options = { trailer: "// ai-4-snow test", hooks: { write: true, inFrame: true }, fetchImpl: instance.fetchImpl };
    const out = await runScript(PROFILE, INSERT, options);
    if (kind === null) {
      assert.equal(out.ok, true, JSON.stringify(out));
      assert.deepEqual([out.result, runtime.writes.length], ["ran", 1]);
      return;
    }
    assert.deepEqual([out.ok, out.failure, out.ran, out.precondition?.kind], [false, "precondition", "no", kind], JSON.stringify(out));
    assert.equal(preconditionExit(out.precondition.kind), EXIT.notSent);
    assert.equal(out.precondition.message, kind === "production" ? PRODUCTION_MESSAGE : PRODUCTION_UNKNOWN_MESSAGE);
    assert.equal(out.precondition.detail.property, PROP);
    assert.equal(runtime.writes.length, 0);
  });
}

test("in a frame the refusal comes before the script compiles, and its text names the property, the person and the CLI", () => {
  assert.equal(runWith(undefined, "this is not a script", { inFrame: true }).refusal.kind, "production-unknown");
  for (const message of [PRODUCTION_MESSAGE, PRODUCTION_UNKNOWN_MESSAGE]) {
    assert.match(message, /glide\.installation\.production/);
    assert.match(message, /The CLI never sets this property: the person sets it to false in the instance UI/);
    // Both go into a single-quoted literal of the wrapper.
    assert.doesNotMatch(message, /['\\\r\n]/);
  }
});

test("a POST's result carries the value productionChange judges: `true` revokes, `false` goes on, missing or an answer cut short pauses", async () => {
  const post = async (value, cut = (body) => body) => {
    const runtime = createRuntime();
    runtime.setProperty(PROP, value);
    const answer = scriptsPageAnswer(runtime);
    const instance = fakeFetch(
      scriptsBackground(async (request) => {
        const page = await answer(request);
        return { ...page, body: cut(page.body) };
      }),
    );
    const out = await runScript(PROFILE, INSERT, { trailer: "// ai-4-snow test", hooks: { write: true, inFrame: true }, fetchImpl: instance.fetchImpl });
    return { out, writes: runtime.writes.length, change: productionChange("false", out.production) };
  };
  const seen = async (...args) => {
    const { out, writes, change } = await post(...args);
    return [out.ran, writes, out.production, change.action];
  };
  assert.deepEqual(await seen("true"), ["no", 0, "true", "revoke"]);
  assert.deepEqual(await seen("false"), ["yes", 1, "false", "go-on"]);
  assert.deepEqual(await seen(undefined), ["no", 0, undefined, "pause"]);
  // The insert ran, and the answer lost its last marker, the one with the value.
  const cut = (body) => body.replace(/@@A4S:[0-9a-f]+:M[^]*?<BR\/>/, "");
  assert.deepEqual(await seen("false", cut), ["unknown", 1, undefined, "pause"]);
  // A refused run that lost it still proves `true`.
  assert.deepEqual(await seen("true", cut), ["no", 0, "true", "revoke"]);
});

test("outside a frame the posted wrapper is the same, byte for byte", () => {
  const nonce = newNonce();
  const posted = (hooks) => wrapScript(INSERT, nonce, {}, undefined, hooks);
  assert.equal(posted({ inFrame: false }), posted({}));
  assert.doesNotMatch(posted({}), /production-unknown/);
  assert.match(posted({ inFrame: true }), /production-unknown/);
});

test("discover through the CLI on an instance that says it is production: exit 3, ran no, one script sent", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const runtime = createRuntime();
  runtime.setProperty(PROP, "true");
  const instance = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime)));
  // Its document is outside discover.v1.json, which has none of the three values (named in FIX-080's Outcome).
  const { exit, json } = await runCli(["discover", "-i", "dev"], { env, fetchImpl: instance.fetchImpl, validate: false });
  assert.deepEqual([exit, json.failure, json.ran, json.precondition?.kind], [3, "precondition", "no", "production"], JSON.stringify(json));
  assert.equal(instance.log().filter((key) => key === "POST sys.scripts.do").length, 1);
});
