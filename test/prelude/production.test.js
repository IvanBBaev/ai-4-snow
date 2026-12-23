// The production slot (B-268, PROD-SIGNAL): one parse of glide.installation.production in
// `before()`; `true` refuses with `production` before the script's first line, anything that is
// not `true` runs. Run against the fake Glide runtime as posted.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createRuntime, scriptsPageAnswer } from "../../eval/fake-glide/index.mjs";
import { dataDir, FIXED_NOW, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";
import { INSTANCE_SCRIPT, instanceInfo, ProductionRefused } from "../../build/knowledge/extract.js";
import { EXIT, preconditionExit } from "../../build/errors.js";
import { acquireLock } from "../../build/lock.js";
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
// A story POST also passes the instance policy (B-966): these instances list the key the POST asks with.
const KEY_FP = `SHA256:${"a".repeat(43)}`;
const POLICY = `keys=${KEY_FP}; writes=story-only`;
const STORY = { params: { instancePolicy: { ask: "story", keyFp: KEY_FP, signed: POLICY } }, hooks: { write: true, inFrame: true } };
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
    runtime.setProperty("ai4snow.policy", POLICY);
    const instance = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime)));
    const options = { trailer: "// ai-4-snow test", ...STORY, fetchImpl: instance.fetchImpl };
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
    runtime.setProperty("ai4snow.policy", POLICY);
    const answer = scriptsPageAnswer(runtime);
    const instance = fakeFetch(
      scriptsBackground(async (request) => {
        const page = await answer(request);
        return { ...page, body: cut(page.body) };
      }),
    );
    const out = await runScript(PROFILE, INSERT, { trailer: "// ai-4-snow test", ...STORY, fetchImpl: instance.fetchImpl });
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

// FIX-139: `--raw` has no wrapper, so it runs only where the last wrapped run read the property as `false`.
async function rawSession() {
  const env = testEnv();
  writeInstance(env, "dev");
  const runtime = createRuntime();
  const instance = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime)));
  const file = path.join(tempDir("ai4snow-prod-"), "q.js");
  writeFileSync(file, "gs.print('x');");
  // Each call is later than the last: live.json keeps the newest read of the flag (FIX-195), and a tie keeps a refusal.
  let ticks = 0;
  const now = () => FIXED_NOW + (ticks += 1000);
  const cli = (argv) => runCli(argv, { env, fetchImpl: instance.fetchImpl, validate: false, rawProduction: null, now });
  const posts = () => instance.log().filter((key) => key === "POST sys.scripts.do").length;
  const raw = async () => {
    const before = posts();
    const out = await cli(["run", file, "-i", "dev", "--raw", "--no-history"]);
    return { ...out, sent: posts() - before };
  };
  const wrapped = async (value) => {
    runtime.setProperty(PROP, value);
    return cli(["run", file, "-i", "dev", "--no-history"]);
  };
  return { raw, wrapped, cli, file, posts, runtime, env };
}

test("--raw with no cached production value is refused with zero requests, exit 3", async () => {
  const { raw } = await rawSession();
  const { exit, json, sent } = await raw();
  assert.deepEqual(
    [exit, json.failure, json.ran, json.precondition?.kind, json.needsUserConfirmation, sent],
    [3, "precondition", "no", "production-unknown", false, 0],
    JSON.stringify(json),
  );
});

test("--raw runs only while the last wrapped run read false: true, an unreadable value and a later run that could not tell refuse it", async () => {
  const { raw, wrapped, cli, file, runtime } = await rawSession();
  assert.equal((await wrapped("false")).exit, 0);
  let out = await raw();
  assert.deepEqual([out.exit, out.sent], [0, 1], JSON.stringify(out.json));

  // The instance now says production: the wrapped run is refused, and the cache says so.
  assert.equal((await wrapped("true")).exit, 3);
  out = await raw();
  assert.deepEqual([out.exit, out.json.precondition?.kind, out.sent], [3, "production", 0]);
  // Setting the property back changes nothing until a wrapped run reads it.
  runtime.setProperty(PROP, "false");
  out = await raw();
  assert.deepEqual([out.exit, out.json.precondition?.kind, out.sent], [3, "production", 0]);
  assert.equal((await wrapped("false")).exit, 0);
  assert.equal((await raw()).exit, 0);

  // An answer that is neither true nor false (OD-31's "unknown") is no `false`.
  assert.equal((await wrapped(" maybe ")).exit, 0);
  out = await raw();
  assert.deepEqual([out.exit, out.json.precondition?.kind, out.sent], [3, "production-unknown", 0]);

  // A dry run posts nothing, so the cache does not matter to it.
  const dry = await cli(["run", file, "-i", "dev", "--raw", "--dry-run"]);
  assert.equal(dry.exit, 0, JSON.stringify(dry.json));
});

function findLive(env) {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(path.join(dir, entry.name));
      else if (entry.name === "live.json") files.push(path.join(dir, entry.name));
    }
  };
  walk(dataDir(env));
  assert.equal(files.length, 1);
  return files[0];
}

test("FIX-211: a production read that cannot be recorded leaves a mark: --raw is refused with zero requests, and a later run merges it", async () => {
  const { raw, wrapped, env } = await rawSession();
  assert.equal((await wrapped("false")).exit, 0);
  assert.equal((await raw()).exit, 0);
  const root = path.dirname(findLive(env));
  const held = acquireLock(path.join(root, "live.json.lock"), { ttlMs: 60_000 });
  try {
    // The refused wrapped run reads true and waits out the lock (3 s): its refusal is kept as a mark beside live.json.
    const refused = await wrapped("true");
    assert.equal(refused.exit, 3);
    assert.match(refused.json.warnings?.join(" ") ?? "", /left as a mark/);
    assert.equal(JSON.parse(readFileSync(path.join(root, "live.json"), "utf8")).production, "false");
    assert.equal(readdirSync(root).filter((name) => name.startsWith("live.json.mark-")).length, 1);
    const out = await raw();
    assert.deepEqual([out.exit, out.json.precondition?.kind, out.sent], [3, "production", 0]);
  } finally {
    held.release();
  }
  assert.equal((await wrapped("false")).exit, 0);
  assert.deepEqual(
    readdirSync(root).filter((name) => name.startsWith("live.json.mark-")),
    [],
  );
  assert.equal(existsSync(path.join(root, "live.json")), true);
  assert.equal((await raw()).exit, 0);
});

test("a live.json that holds another value for production reads as none: --raw is refused, the identity is kept", async () => {
  const { raw, wrapped, env } = await rawSession();
  assert.equal((await wrapped("false")).exit, 0);
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(path.join(dir, entry.name));
      else if (entry.name === "live.json") files.push(path.join(dir, entry.name));
    }
  };
  walk(dataDir(env));
  assert.equal(files.length, 1);
  const record = JSON.parse(readFileSync(files[0], "utf8"));
  assert.equal(record.production, "false");
  for (const value of ["maybe", "False", true, null, 0]) {
    writeFileSync(files[0], JSON.stringify({ ...record, production: value }));
    const out = await raw();
    assert.deepEqual([out.exit, out.json.precondition?.kind, out.sent], [3, "production-unknown", 0], String(value));
  }
});

test("FIX-139: probe --capabilities on a production instance is refused after the one script POST and records no capabilities", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const rt = createRuntime();
  rt.setProperty("glide.installation.production", "true");
  const inst = fakeFetch(scriptsBackground(scriptsPageAnswer(rt)));
  const out = await runCli(["probe", "-i", "dev", "--capabilities", "--no-history"], { env, fetchImpl: inst.fetchImpl, validate: false });
  assert.equal(out.exit, EXIT.notSent);
  assert.equal(out.json.failure, "precondition");
  assert.equal(out.json.precondition.kind, "production");
  assert.equal(out.json.ran, "no");
  assert.equal(out.json.capabilities, undefined);
  assert.equal(inst.log().filter((l) => l.startsWith("POST sys.scripts")).length, 1);
});

// FIX-162: a refusal of production by discover or probe is kept for `--raw`, as a wrapped run's is.
for (const [what, argv] of [
  ["discover", ["discover", "-i", "dev"]],
  ["probe --capabilities", ["probe", "-i", "dev", "--capabilities", "--no-history"]],
]) {
  test(`FIX-162: ${what} refused on production turns a cached false into true for --raw`, async () => {
    const { raw, wrapped, cli, runtime } = await rawSession();
    assert.equal((await wrapped("false")).exit, 0);
    assert.equal((await raw()).exit, 0);

    runtime.setProperty(PROP, "true");
    assert.equal((await cli(argv)).exit, 3);
    const out = await raw();
    assert.deepEqual([out.exit, out.json.precondition?.kind, out.sent], [3, "production", 0], JSON.stringify(out.json));
  });
}
