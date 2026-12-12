import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

function setup() {
  const env = testEnv();
  writeInstance(env, "dev");
  const script = path.join(tempDir("ai4snow-outcome-"), "q.js");
  writeFileSync(script, "return 1;");
  return { env, script };
}

async function run(answers, extra = []) {
  const { env, script } = setup();
  const instance = fakeFetch(answers);
  const out = await runCli(["run", script, "-i", "dev", "--no-history", ...extra], { env, fetchImpl: instance.fetchImpl });
  return { ...out, instance };
}

test("a POST rejected with an undici header timeout exits 4 with failure timeout", async () => {
  const { exit, json } = await run(
    scriptsBackground(() => {
      throw new TypeError("fetch failed", { cause: { code: "UND_ERR_HEADERS_TIMEOUT" } });
    }),
  );
  assert.equal(exit, 4);
  assert.equal(json.failure, "timeout");
  assert.equal(json.ran, "unknown");
});

test("a lost POST answer exits 4 with failure unknown; a failed login exits 2 with ran no", async () => {
  const lost = await run(scriptsBackground({ status: 504, body: "<html>Gateway Timeout</html>" }));
  assert.equal(lost.exit, 4);
  assert.deepEqual([lost.json.failure, lost.json.ran], ["unknown", "unknown"]);
  assert.match(lost.json.message, /may have run \(partially\)/);
  const login = await run(scriptsBackground(scriptResult(1), { "POST login.do": { status: 401, body: "" } }));
  assert.equal(login.exit, 2);
  assert.deepEqual([login.json.failure, login.json.ran], ["auth", "no"]);
});

test("--timeout accepts 1-3600 seconds and defaults to 110", async () => {
  for (const bad of ["3000000", "3601", "0", "0.5", "-1", "abc"]) {
    const { exit, json, instance } = await run({}, ["--timeout", bad]);
    assert.equal(exit, 64, bad);
    assert.equal(json.failure, "usage");
    assert.deepEqual(instance.calls, []);
  }
  assert.equal((await run(scriptsBackground(scriptResult(1)), ["--timeout", "3600"])).exit, 0);
  const help = await runCli(["--help"]);
  assert.match(help.stdout, /default 110, 1-3600/);
});

test("a TLS failure exits 2 with a schema-valid cause; a plain network error has none", async () => {
  const tls = await run({
    "POST login.do": () => {
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("self-signed certificate in certificate chain"), { code: "SELF_SIGNED_CERT_IN_CHAIN" }),
      });
    },
  });
  assert.equal(tls.exit, 2);
  assert.deepEqual([tls.json.failure, tls.json.ran, tls.json.cause.code], ["transport", "no", "SELF_SIGNED_CERT_IN_CHAIN"]);
  assert.match(tls.json.cause.hint, /NODE_EXTRA_CA_CERTS/);
  const plain = await run({
    "POST login.do": () => {
      throw new Error("socket hang up");
    },
  });
  assert.equal(plain.exit, 2);
  assert.ok(!("cause" in plain.json));
});
