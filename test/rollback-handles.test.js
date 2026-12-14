import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRuntime, hashId, scriptsPageAnswer } from "../eval/fake-glide/index.mjs";
import { JOURNAL_FIELDS, readHistory } from "../build/history.js";
import { HISTORY_PROPERTY, ROLLBACK_PROPERTY, HORIZON_DEFAULTS } from "../build/rollback-handles.js";
import { ROLLBACK_SENTENCE, rollbackSentence, writeFailureNext } from "../build/rollback-text.js";
import { analyzeScript } from "../build/analyzer/index.js";
import { dataDir, FIXED_NOW, runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { fakeFetch, scriptsBackground } from "./support/fake-fetch.mjs";

const DAY = 86_400_000;
const AUSTRALIA = "glide-australia-01-02-2026__patch0-fake";
const INSERT_THEN_THROW = [
  "var gr = new GlideRecord('x_test_order');",
  "gr.initialize();",
  "gr.setValue('item', 'Mouse');",
  "gr.insert();",
  "throw new Error('stopped after the first row');",
].join("\n");

async function write(runtime, { extra = [], now = () => FIXED_NOW, script = INSERT_THEN_THROW } = {}) {
  const env = testEnv();
  writeInstance(env, "dev");
  const fake = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime)));
  const argv = ["run", "-", "-i", "dev", "--write", "--reason", "add the order", ...extra];
  const out = await runCli(argv, { env, stdin: script, fetchImpl: fake.fetchImpl, now, approve: true });
  return { ...out, env, log: fake.log?.() ?? [] };
}

const iso = (days, at = FIXED_NOW) => new Date(at + days * DAY).toISOString();

test("a write that throws after its first insert names its history id, rollback context, path and date, and journals them", async () => {
  const runtime = createRuntime();
  runtime.setProperty(ROLLBACK_PROPERTY, "14");
  runtime.setProperty(HISTORY_PROPERTY, "30");
  const { exit, json, env } = await write(runtime);
  const handles = { historyId: hashId("history", 1), reversible: "run", rollbackUntil: iso(14) };
  assert.equal(exit, 1);
  assert.deepEqual(
    [json.historyId, json.rollbackContext, json.reversible, json.rollbackUntil, json.rollbackUntilSource, json.historyExpires, json.historyExpiresSource],
    [handles.historyId, hashId("rollback", 1), "run", iso(14), "property", iso(30), "property"],
  );
  assert.equal(json.next, writeFailureNext(handles));
  assert.ok(json.next.includes(rollbackSentence(handles.historyId, iso(14))));
  const [record] = readHistory("dev", dataDir(env));
  const { finished } = record;
  assert.deepEqual(
    [finished.historyId, finished.rollbackContext, finished.reversible, finished.rollbackUntil, finished.historyExpires],
    [json.historyId, json.rollbackContext, "run", json.rollbackUntil, json.historyExpires],
  );
  const unnamed = Object.keys(finished).filter((key) => !(key in JOURNAL_FIELDS));
  assert.deepEqual(unnamed, [], "a journal field with no named consumer fails here");
});

test("the retention states: set, absent with a family default, absent without one, unreadable", async () => {
  const state = async (setup) => {
    const runtime = createRuntime();
    runtime.setProperty(ROLLBACK_PROPERTY, undefined);
    runtime.setProperty(HISTORY_PROPERTY, undefined);
    setup(runtime);
    return (await write(runtime)).json;
  };
  const set = await state((r) => r.setProperty(ROLLBACK_PROPERTY, "7"));
  assert.deepEqual([set.rollbackUntil, set.rollbackUntilSource], [iso(7), "property"]);
  const [family] = HORIZON_DEFAULTS.filter((entry) => entry.property === ROLLBACK_PROPERTY && entry.family === "australia");
  const defaulted = await state((r) => r.setProperty("glide.buildtag", AUSTRALIA));
  assert.deepEqual([defaulted.rollbackUntil, defaulted.rollbackUntilSource], [iso(family.days), "family-default"]);
  const none = await state(() => {});
  assert.deepEqual([none.rollbackUntil, none.rollbackUntilSource, none.historyExpires], ["unknown", undefined, "unknown"]);
  assert.match(none.next, /rollbackUntil is "unknown"/);
  const unreadable = await state((r) => {
    r.setProperty("glide.buildtag", AUSTRALIA);
    r.unreadable(ROLLBACK_PROPERTY);
  });
  assert.deepEqual([unreadable.rollbackUntil, unreadable.rollbackUntilSource], ["unknown", undefined]);
  assert.match(unreadable.next, /rollbackUntil is "unknown"/);
  // A value that is not a whole number of days is not a date.
  const bad = await state((r) => r.setProperty(ROLLBACK_PROPERTY, "soon"));
  assert.equal(bad.rollbackUntil, "unknown");
});

test("a run recorded without rollback has no context and says so; no output tells the user to add --rollback", async () => {
  // --write always records rollback (--no-rollback is refused with it, B-024): a write the analyzer found, run without
  // --write, records none.
  const env = testEnv();
  writeInstance(env, "dev");
  const fake = fakeFetch(scriptsBackground(scriptsPageAnswer(createRuntime())));
  const { json } = await runCli(["run", "-", "-i", "dev", "--allow", "WRITE-PROPERTY", "--reason", "turn the flag on"], {
    env,
    stdin: "gs.setProperty('x_acme.flag', 'on');\nthrow new Error('stopped after the property');",
    fetchImpl: fake.fetchImpl,
    approve: true,
  });
  assert.deepEqual([json.reversible, json.rollbackContext, json.historyId], ["none", undefined, hashId("history", 1)]);
  assert.match(json.next, /No rollback context was recorded/);
  assert.doesNotMatch(JSON.stringify(json), /Add --rollback/);
  const finding = analyzeScript("var gr = new GlideRecord('incident');\ngr.deleteMultiple();").findings.find((f) => f.rule === "WRITE-NO-ROLLBACK");
  assert.doesNotMatch(finding?.fix ?? "", /Add --rollback/);
});

test("the injected clock moves the date", async () => {
  const dates = [];
  for (const at of [FIXED_NOW, FIXED_NOW + 3 * DAY]) {
    const runtime = createRuntime();
    runtime.setProperty(ROLLBACK_PROPERTY, "10");
    dates.push((await write(runtime, { now: () => at })).json.rollbackUntil);
  }
  assert.deepEqual(dates, [iso(10), iso(13)]);
});

test("the follow-up is one extra run in the same session, and writes nothing", async () => {
  const runtime = createRuntime();
  const { json } = await write(runtime);
  assert.equal(json.reversible, "run");
  assert.equal(runtime.runs.length, 2);
  assert.deepEqual(
    runtime.writes.map((w) => `${w.op} ${w.table}`),
    ["insert x_test_order"],
  );
});

test("every family default cites a register row and is marked unverified until B-145 observes it", () => {
  const register = readFileSync(new URL("../docs/verification/platform-facts.md", import.meta.url), "utf8");
  assert.ok(HORIZON_DEFAULTS.length > 0);
  for (const entry of HORIZON_DEFAULTS) {
    assert.match(entry.register, /^PF-[a-d]-[1-9]\d*$/);
    assert.ok(register.includes(`| ${entry.register} |`) || register.includes(entry.register), `${entry.register} is not in the register`);
    assert.equal(entry.verified, false);
    assert.ok(Number.isInteger(entry.days) && entry.days > 0 && entry.source.length > 0);
  }
});

test("README, SKILL.md and SECURITY.md carry the rollback sentence from rollback-text, and none says Add --rollback", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  for (const file of ["README.md", "skills/ai-4-snow/SKILL.md", "SECURITY.md"]) {
    const text = readFileSync(path.join(root, file), "utf8").replace(/\s+/g, " ");
    assert.ok(text.includes(ROLLBACK_SENTENCE), `${file} does not carry: ${ROLLBACK_SENTENCE}`);
    assert.doesNotMatch(text, /Add --rollback/);
  }
});
