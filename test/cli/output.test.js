import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptError, scriptOutput, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { SCHEMAS } from "../support/schema.mjs";
import { tempDir } from "../support/tmp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function setup() {
  const env = testEnv();
  writeInstance(env, "dev");
  const script = path.join(tempDir("ai4snow-out-"), "q.js");
  writeFileSync(script, "return 1;");
  return { env, script };
}

async function run(post, extraArgs = []) {
  const { env, script } = setup();
  return runCli(["run", script, "-i", "dev", "--no-history", ...extraArgs], { env, fetchImpl: fakeFetch(scriptsBackground(post)).fetchImpl });
}

const stable = (stdout) => stdout.replace(/"durationMs":\d+/, '"durationMs":0');

test("snapshot: a successful run", async () => {
  const { exit, stdout } = await run(scriptResult({ n: 3 }, ["hi"]));
  assert.equal(exit, 0);
  assert.equal(stable(stdout), '{"v":1,"command":"run","ok":true,"instance":"dev","ran":"yes","returned":true,"result":{"n":3},"logs":["hi"],"knowledge":{"status":"missing","hint":"Knowledge for dev is missing. Ask the user whether to build it (about 2 minutes of read-only load): ai-4-snow discover -i dev"},"durationMs":0}\n');
});

test("snapshot: a script failure", async () => {
  const { exit, stdout } = await run(scriptError({ message: "bad", line: 2 }));
  assert.equal(exit, 1);
  assert.equal(
    stable(stdout),
    '{"v":1,"command":"run","ok":false,"failure":"script","instance":"dev","ran":"yes","returned":false,"error":{"message":"bad","line":2},"logs":[],"knowledge":{"status":"missing","hint":"Knowledge for dev is missing. Ask the user whether to build it (about 2 minutes of read-only load): ai-4-snow discover -i dev"},"durationMs":0}\n',
  );
});

test("returned separates 'returned nothing' from 'returned null'", async () => {
  const nothing = await run(scriptOutput(() => ["only a log"]));
  assert.equal(nothing.json.returned, false);
  assert.ok(!("result" in nothing.json));
  const nil = await run(scriptResult(null));
  assert.equal(nil.json.returned, true);
  assert.equal(nil.json.result, null);
});

test("output is one compact line by default and indented with --pretty", async () => {
  const compact = await run(scriptResult({ a: [1, 2] }));
  assert.equal(compact.stdout.split("\n").length, 2);
  const pretty = await run(scriptResult({ a: [1, 2] }), ["--pretty"]);
  assert.match(pretty.stdout, /^\{\n {2}"v": 1,\n {2}"command": "run",/);
  assert.deepEqual(pretty.json, compact.json.durationMs === pretty.json.durationMs ? compact.json : { ...compact.json, durationMs: pretty.json.durationMs });
});

test("host, scope, historyId and historyFile appear only with --verbose", async () => {
  const post = scriptOutput((markers) => [`${markers.result}1`]);
  const quiet = await run(post);
  for (const key of ["host", "scope", "historyId", "historyFile"]) assert.ok(!(key in quiet.json), key);
  const verbose = await run(post, ["--verbose"]);
  assert.equal(verbose.json.host, "dev1.service-now.com");
  assert.equal(verbose.json.scope, "global");
  assert.deepEqual(Object.keys(verbose.json).slice(0, 3), ["v", "command", "ok"]);
});

test("every non-run command emits its typed document", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const expectations = [
    [["instances"], "instances", ["v", "command", "ok", "dir", "instances"]],
    [["add", "qa", "--host", "qa1", "--user", "a"], "add", ["v", "command", "ok", "instance", "file", "next"]],
    [["use", "dev"], "use", ["v", "command", "ok", "instance"]],
    [["kb", "status", "-i", "dev"], "kb status", ["v", "command", "ok", "instance", "status", "hints"]],
    [["kb", "table", "x", "-i", "dev"], "kb table", ["v", "command", "ok", "failure", "message", "hint"]],
  ];
  for (const [argv, command, keys] of expectations) {
    const { json } = await runCli(argv, { env });
    assert.equal(json.command, command);
    assert.deepEqual(Object.keys(json), keys, argv.join(" "));
  }
});

test("the schemas are strict: an unknown field or a missing v fails validation", () => {
  const ok = { v: 1, command: "use", ok: true, instance: "dev" };
  assert.equal(SCHEMAS.use(ok), true);
  assert.equal(SCHEMAS.use({ ...ok, extra: 1 }), false);
  assert.equal(SCHEMAS.use({ ...ok, v: undefined }), false);
  assert.equal(SCHEMAS.run({ v: 1, command: "run", ok: true, instance: "d", returned: false, result: 1, logs: [], durationMs: 1 }), false, "result without returned");
});

test("npm pack ships schemas/", { skip: !process.env.npm_execpath && "needs npm_execpath (run via npm test)" }, () => {
  const packed = spawnSync(process.execPath, [process.env.npm_execpath, "pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: root, encoding: "utf8" });
  assert.equal(packed.status, 0, packed.stderr);
  const files = JSON.parse(packed.stdout)[0].files.map((f) => f.path);
  for (const name of Object.keys(SCHEMAS)) assert.ok(files.includes(`schemas/${name}.v1.json`), name);
});
