// B-315: the analyzer's KB rules are the schema preflight of `check` and `run`. They use the
// knowledge build of the selected instance only (B-302), warn by default, refuse with --write
// (exit 3), and are only information while the knowledge is stale, except on a protected instance.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { writeKnowledge } from "../../build/knowledge/store.js";
import { dataDir, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { knowledgeFixture, plausible } from "../support/knowledge.mjs";

const MINI = plausible(JSON.parse(readFileSync(new URL("../analyzer/kb-mini/extracted.json", import.meta.url), "utf8")));
const TAKEN = Date.parse("2026-01-01T00:00:00.000Z");
const DAY = 86_400_000;
const READ = "var gr = new GlideRecord('incident');\ngr.addQuery('u_missing', 'x');\ngr.setLimit(5);\ngr.query();\nreturn gr.getRowCount();\n";
const WRITE = "var gr = new GlideRecord('incident');\ngr.get('number', 'INC0010001');\ngr.u_missing = 'x';\ngr.update();\n";

function setup({ protected: isProtected = false, stale = false } = {}) {
  const env = testEnv();
  writeInstance(env, "dev", { protected: isProtected });
  const build = writeKnowledge("dev", "dev1.service-now.com", MINI, 1, dataDir(env), { now: () => new Date(TAKEN) }).buildId;
  // Stale by contradiction (OD-16): a later run reported another build tag than the knowledge's.
  if (stale)
    writeFileSync(
      path.join(dataDir(env), "knowledge", "dev", "live.json"),
      JSON.stringify({ format: 1, at: new Date(TAKEN + DAY).toISOString(), host: "dev1.service-now.com", build: "glide-upgraded" }),
    );
  return { env, build };
}

const kbFinding = (json) => json.analysis.findings.find((f) => f.rule.startsWith("KB-") && f.rule !== "KB-STALE");

test("check -i: incident.u_missing is a KB-UNKNOWN-FIELD warning with a did-you-mean, judged against the instance's build", async () => {
  const { env, build } = setup();
  const { exit, json } = await runCli(["check", "-", "-i", "dev"], { env, stdin: READ, now: () => TAKEN + DAY });
  assert.equal(exit, 0);
  assert.equal(json.decision, "warn");
  const f = kbFinding(json);
  assert.deepEqual([f.rule, f.action, f.line, f.suggestions], ["KB-UNKNOWN-FIELD", "warn", 2, ["u_missing_ci"]]);
  assert.deepEqual(json.analysis.knowledge, { build, stale: false });
});

test("with --write a KB unknown field refuses the script: check and run exit 3 and nothing is sent", async () => {
  const { env } = setup();
  const checked = await runCli(["check", "-", "-i", "dev", "--write", "--reason", "fix data"], { env, stdin: WRITE, now: () => TAKEN + DAY });
  assert.equal(checked.exit, 3);
  assert.equal(kbFinding(checked.json).action, "block");
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit, json } = await runCli(["run", "-", "-i", "dev", "--write", "--reason", "fix data"], {
    env,
    stdin: WRITE,
    fetchImpl: instance.fetchImpl,
    now: () => TAKEN + DAY,
  });
  assert.equal(exit, 3);
  assert.equal(json.failure, "blocked");
  assert.match(json.next, /^Fix the 1 finding\(s\) with resolve=fix/);
  assert.equal(kbFinding(json).rule, "KB-UNKNOWN-FIELD");
  assert.equal(instance.calls.length, 0);
});

test("a read-only run with a KB warning is sent and reports the warning", async () => {
  const { env, build } = setup();
  const instance = fakeFetch(scriptsBackground(scriptResult(3)));
  const { exit, json } = await runCli(["run", "-", "-i", "dev"], { env, stdin: READ, fetchImpl: instance.fetchImpl, now: () => TAKEN + DAY });
  assert.equal(exit, 0);
  assert.equal(kbFinding(json).rule, "KB-UNKNOWN-FIELD");
  assert.deepEqual(json.analysis.knowledge, { build, stale: false });
});

test("run --kb judges the script against the named build of the instance, not the current one", async () => {
  const { env, build } = setup();
  const withField = {
    ...MINI,
    datasets: { ...MINI.datasets, fields: [...MINI.datasets.fields, ["incident", "u_missing", "Missing", "string", "", "40", "0", "0", "1", "0", "global"]] },
  };
  const current = writeKnowledge("dev", "dev1.service-now.com", withField, 1, dataDir(env), { now: () => new Date(TAKEN + DAY) }).buildId;
  const now = () => TAKEN + 2 * DAY;
  const checked = await runCli(["check", "-", "-i", "dev"], { env, stdin: READ, now });
  assert.deepEqual([checked.json.analysis.knowledge.build, kbFinding(checked.json)], [current, undefined]);
  const { exit, json } = await runCli(["run", "-", "-i", "dev", "--kb", build], {
    env,
    stdin: READ,
    fetchImpl: fakeFetch(scriptsBackground(scriptResult(3))).fetchImpl,
    now,
  });
  assert.equal(exit, 0);
  assert.equal(json.analysis.knowledge.build, build);
  assert.equal(kbFinding(json).rule, "KB-UNKNOWN-FIELD");
});

test("each instance's own knowledge decides: the field of acme-dev is unknown on acme-prod", async () => {
  const env = testEnv();
  for (const name of ["acme-dev", "acme-prod"]) {
    writeInstance(env, name, { host: `${name}.service-now.com` });
    writeKnowledge(name, `${name}.service-now.com`, knowledgeFixture(name), 1, dataDir(env));
  }
  const script = "var o = new GlideRecord('x_acme_wo_order');\no.addNotNullQuery('u_vendor_ref');\no.setLimit(5);\no.query();\nreturn o.getRowCount();\n";
  const dev = await runCli(["check", "-", "-i", "acme-dev"], { env, stdin: script });
  assert.equal(dev.json.analysis.findings.filter((f) => f.rule.startsWith("KB-")).length, 0);
  const prod = await runCli(["check", "-", "-i", "acme-prod"], { env, stdin: script });
  assert.equal(kbFinding(prod.json).rule, "KB-UNKNOWN-FIELD");
  assert.match(kbFinding(prod.json).message, /x_acme_wo_order has no field 'u_vendor_ref'/);
});

test("knowledge of another host than the profile now points to is not used, and without -i check has no KB rules", async () => {
  const { env } = setup();
  writeInstance(env, "dev", { host: "dev2.service-now.com" });
  const moved = await runCli(["check", "-", "-i", "dev"], { env, stdin: READ });
  assert.equal(moved.exit, 0);
  assert.equal(moved.json.analysis.knowledge, undefined);
  assert.equal(kbFinding(moved.json), undefined);
  const none = await runCli(["check", "-"], { env, stdin: READ });
  assert.equal(none.json.analysis.knowledge, undefined);
});

test("stale knowledge turns KB findings into information, except on a protected instance", async () => {
  const later = () => TAKEN + 2 * DAY;
  const open = setup({ stale: true });
  const stale = await runCli(["check", "-", "-i", "dev", "--write", "--reason", "fix data"], { env: open.env, stdin: WRITE, now: later });
  assert.equal(stale.exit, 0);
  assert.deepEqual(stale.json.analysis.knowledge, { build: open.build, stale: true });
  assert.equal(kbFinding(stale.json).action, "info");
  assert.ok(stale.json.analysis.findings.some((f) => f.rule === "KB-STALE" && f.action === "info"));

  const prot = setup({ protected: true, stale: true });
  const refused = await runCli(["check", "-", "-i", "dev", "--write", "--reason", "fix data", "--allow-protected"], {
    env: prot.env,
    stdin: WRITE,
    now: later,
  });
  assert.equal(refused.exit, 3);
  assert.equal(kbFinding(refused.json).action, "block");
});

// B-613 (SAN-20): stale knowledge no longer blocks, so the wrapper asserts the unconfirmed names first.
test("stale knowledge: the run asserts the names the knowledge does not know before the script's first line", async () => {
  const { createRuntime, scriptsPageAnswer } = await import("../../eval/fake-glide/index.mjs");
  const { env } = setup({ stale: true });
  const later = () => TAKEN + 2 * DAY;
  const dry = await runCli(["run", "-", "-i", "dev", "--dry-run"], { env, stdin: READ, now: later });
  assert.deepEqual(dry.json.analysis.asserted, ["incident.u_missing"]);
  assert.match(dry.json.wrapped, /"schema":\{"incident":\["u_missing"\]\}/);
  const runtime = createRuntime();
  const { exit, json } = await runCli(["run", "-", "-i", "dev", "--no-history"], {
    env,
    stdin: READ,
    fetchImpl: fakeFetch(scriptsBackground(scriptsPageAnswer(runtime))).fetchImpl,
    now: later,
  });
  assert.equal(exit, 1);
  assert.equal(json.failure, "script");
  assert.match(json.error.message, /^A4S_SCHEMA: incident\.u_missing does not exist on this instance \(checked before the script, so none of it ran/);
  assert.equal(json.error.line, undefined);
  // Current knowledge (old, but not contradicted: OD-16): the finding is a warning and nothing is asserted.
  const current = await runCli(["run", "-", "-i", "dev", "--dry-run"], { env: setup().env, stdin: READ, now: () => TAKEN + 400 * DAY });
  assert.equal(current.json.analysis.asserted, undefined);
  assert.doesNotMatch(current.json.wrapped, /"schema":/);
});
