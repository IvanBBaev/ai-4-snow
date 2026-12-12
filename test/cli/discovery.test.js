import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeKnowledge } from "../../build/knowledge/store.js";
import { runCli, testEnv, writeInstance, dataDir } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { plausible } from "../support/knowledge.mjs";
import { tempDir } from "../support/tmp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const KNOWLEDGE = plausible({
  info: { instanceName: "dev1", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "", discoveredBy: "admin" },
  warnings: [],
  datasets: { tables: [["t1", "incident", "Incident", "", "global", "0"]], fields: [["incident", "number", "Number", "string", "", "40", "0", "0", "1", "1", "global"]] },
});

function setup() {
  const env = testEnv();
  writeInstance(env, "dev");
  const script = path.join(tempDir("ai4snow-disc-"), "q.js");
  writeFileSync(script, "return 1;");
  return { env, script };
}

test("probe makes exactly login, form GET and logout, and reports missing knowledge", async () => {
  const { env } = setup();
  const instance = fakeFetch(scriptsBackground(undefined));
  const { exit, json } = await runCli(["probe", "-i", "dev"], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 0);
  assert.deepEqual(instance.log(), ["POST login.do", "GET sys.scripts.do", "GET logout.do"]);
  assert.equal(json.knowledge.status, "missing");
});

test("the first run without knowledge makes 4 requests and says the knowledge is missing", async () => {
  const { env, script } = setup();
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit, json } = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 0);
  assert.equal(instance.calls.length, 4);
  assert.deepEqual(json.knowledge, {
    status: "missing",
    hint: "Knowledge for dev is missing. Ask the user whether to build it (about 2 minutes of read-only load): ai-4-snow discover -i dev",
  });
  assert.equal(existsSync(path.join(dataDir(env), "knowledge")), false, "nothing was built");
});

test("with knowledge present run carries no knowledge field", async () => {
  const { env, script } = setup();
  writeKnowledge("dev", "dev1.service-now.com", KNOWLEDGE, 1, dataDir(env));
  const { json } = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl });
  assert.ok(!("knowledge" in json));
});

test("--no-discover is a deprecated no-op", async () => {
  const { env, script } = setup();
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit, stderr, json } = await runCli(["run", script, "-i", "dev", "--no-discover"], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 0);
  assert.equal(instance.calls.length, 4);
  assert.match(stderr, /--no-discover is deprecated and has no effect/);
  assert.equal(json.knowledge.status, "missing");
});

test("the knowledge hint never names a flag (the protected refusal is B-011's)", async () => {
  const { env, script } = setup();
  writeInstance(env, "prod", { protected: true });
  for (const argv of [["run", script, "-i", "dev"], ["probe", "-i", "dev"], ["probe", "-i", "prod"]]) {
    const { stdout } = await runCli(argv, { env, fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl });
    assert.ok(!stdout.includes("--allow-protected"), argv.join(" "));
  }
});

test("README and SKILL no longer promise an automatic build on first use", () => {
  for (const file of ["README.md", "agent/SKILL.md"]) {
    const text = readFileSync(path.join(root, file), "utf8");
    assert.doesNotMatch(text, /automatic(ally)? (knowledge )?build|built automatically|on first use/i, file);
  }
});
