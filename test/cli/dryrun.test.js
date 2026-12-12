import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

const WRITE = "var gr = new GlideRecord('incident');\ngr.get('number', 'INC1');\ngr.update();\nreturn 1;";

function setup() {
  const env = testEnv();
  writeInstance(env, "dev");
  writeInstance(env, "prod", { protected: true });
  const file = path.join(tempDir("ai4snow-dry-"), "q.js");
  writeFileSync(file, WRITE);
  return { env, file };
}

test("--dry-run contacts nothing and shows target, mode, verdict, wrapped script and a stable hash", async () => {
  const { env, file } = setup();
  const runs = [];
  for (let i = 0; i < 2; i++) {
    const instance = fakeFetch({});
    const out = await runCli(["run", file, "-i", "dev", "--dry-run"], { env, fetchImpl: instance.fetchImpl });
    assert.equal(out.exit, 0);
    assert.deepEqual(instance.calls, []);
    runs.push(out.json);
  }
  const [a, b] = runs;
  assert.equal(a.scriptHash, b.scriptHash);
  assert.equal(a.scriptHash, createHash("sha256").update(WRITE).digest("hex"));
  assert.deepEqual([a.dryRun, a.ran, a.mode, a.ok], [true, "no", "write", true]);
  assert.deepEqual(a.target, { host: "dev1.service-now.com", scope: "global", es: "es5", protected: false, rollback: false });
  assert.equal(a.analysis.decision, "block");
  assert.ok(a.wrapped.includes("gr.update();"), "the exact posted text");
  assert.ok(a.wrapped.startsWith("(function") || a.wrapped.includes(WRITE.split("\n")[0]));
  const approved = await runCli(["run", file, "-i", "dev", "--dry-run", "--write", "--reason", "x"], { env, fetchImpl: fakeFetch({}).fetchImpl });
  assert.deepEqual([approved.json.target.rollback, approved.json.analysis.decision], [true, "pass"]);
});

test("--dry-run works on a protected instance without the confirmation and sends nothing", async () => {
  const { env, file } = setup();
  const instance = fakeFetch({});
  const { exit, json } = await runCli(["run", file, "-i", "prod", "--dry-run"], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 0);
  assert.equal(json.target.protected, true);
  assert.deepEqual(instance.calls, []);
});
