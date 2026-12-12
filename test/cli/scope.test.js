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
