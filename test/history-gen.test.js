// B-038 (OD-56 I4-Q23): the started line of a script the CLI generates keeps the generator's name
// and version, the story and the step, and HMACs of the text and of its canonical input under the
// instance key's history key, never the text, a flag or a value of the input; its finished line keeps
// the outcome's codes, never a message. The text is a fixed body that reads A4S.params, posted with
// the input as its parameters; `regenerate` builds it again from the input, and its HMAC is the one
// the line keeps, as the input's is. The agent's own scripts keep their text, masked (B-276), and carry
// no `generated`. Every generator the evidence POSTs' modules register (B-911, B-916, B-918, B-921)
// is held to the round trip through its golden `sample`, and a registered evidence template without
// a generator of its POST's name fails; until they land, sample generators registered here stand in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { canon, signedText } from "../build/canon.js";
import { configHome } from "../build/config.js";
import {
  appendHistory,
  GENERATED_NOTE,
  generatedFinishedLine,
  generatedInputText,
  generatedLine,
  HISTORY_VERSION,
  historyFile,
  readHistory,
  regenerate,
  registerGenerator,
  scriptGenerators,
} from "../build/history.js";
import { instanceKey } from "../build/identity.js";
import { deriveKey, keyedFingerprint } from "../build/keys.js";
import { attributionTrailer, nonceTag, wrappedParts, wrapScript } from "../build/protocol.js";
import { EVIDENCE_POSTS, evidenceTemplates } from "../build/story/evidence-templates.js";
import { HOOK_FAILURES } from "../build/runner.js";
import { dataDir, runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";
import { SCHEMAS } from "./support/schema.mjs";
import { tempDir } from "./support/tmp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// The evidence POSTs' modules register their generators when loaded: every one of them is in the round trip below.
for (const { module } of EVIDENCE_POSTS) await import(pathToFileURL(path.join(root, module.replace(/^src\//, "build/").replace(/\.ts$/, ".js"))).href);
const REGISTERED = scriptGenerators().length;

const CANARY = "canary-change-set-5821";
const HOST = "dev1.service-now.com";

// Sample generators shaped like the evidence POSTs (B-967): a fixed body that reads its values from
// A4S.params, which wrapScript writes from the input; no value is spliced into the body.
const SAMPLES = [
  {
    name: "sample-apply",
    version: 1,
    generate: () =>
      `for (var i = 0; i < A4S.params.ops.length; i++) {\n  var op = A4S.params.ops[i];\n  var gr = new GlideRecord(op.table);\n  if (gr.get(op.sysId)) { gr.setValue(op.field, op.value); gr.update(); }\n}\n`,
    sample: { ops: [{ table: "x_acme_task", sysId: "a".repeat(32), field: "short_description", value: "golden" }] },
  },
  {
    name: "sample-check",
    version: 2,
    generate: () => `var gr = new GlideRecord(A4S.params.table);\nreturn gr.get(A4S.params.sysId) ? gr.getValue(A4S.params.field) : null;\n`,
    sample: { table: "x_acme_task", sysId: "b".repeat(32), field: "state" },
  },
];
for (const sample of SAMPLES) registerGenerator(sample);

const CHANGE_SET = { ops: [{ table: "x_acme_task", sysId: "c".repeat(32), field: "short_description", value: CANARY }] };

function keyFor(env, host = HOST) {
  const key = deriveKey("history", instanceKey(host), { configDir: configHome(env), dataDir: dataDir(env) });
  assert.ok(key, "a history key");
  return key;
}

const RUN_ID = "00000000-0000-4000-8000-0000000000a1";
const run = (key, extra = {}) => ({
  id: RUN_ID,
  at: "2026-12-15T10:00:00.000Z",
  instance: "dev",
  host: HOST,
  user: "admin",
  cliVersion: "0.0.0-test",
  story: { id: "story-1", step: "s1" },
  key,
  ...extra,
});

/** Every file under `dir`, read whole (the test's own small folders). */
function filesUnder(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(path.join(entry.parentPath, entry.name), "utf8"));
}

/** The sample with its first string leaf changed: another input of the same shape. */
function vary(sample) {
  const copy = structuredClone(sample);
  const walk = (value) => {
    if (value === null || typeof value !== "object") return false;
    for (const key of Object.keys(value)) {
      if (typeof value[key] === "string") {
        value[key] += "-other";
        return true;
      }
      if (walk(value[key])) return true;
    }
    return false;
  };
  assert.ok(walk(copy), "a golden sample holds a string to vary");
  return copy;
}

const nested = (depth) => {
  let value = "leaf";
  for (let i = 0; i < depth; i++) value = [value];
  return value;
};

test("a generated line keeps the generator, the story and both HMACs, never the text, a flag or an input value", () => {
  const env = testEnv();
  const key = keyFor(env);
  const { line, script } = generatedLine({ name: "sample-apply", version: 1 }, CHANGE_SET, run(key, { flags: { [CANARY]: true } }));
  assert.equal(line.v, HISTORY_VERSION);
  assert.equal(line.command, "story");
  assert.deepEqual(line.generated, { name: "sample-apply", version: 1 });
  assert.deepEqual(line.story, { id: "story-1", step: "s1" });
  assert.deepEqual(line.flags, {}, "a generated line keeps no flags");
  const { params } = generatedLine({ name: "sample-apply", version: 1 }, CHANGE_SET, run(key));
  assert.equal(script, regenerate("sample-apply", 1, CHANGE_SET));
  assert.deepEqual(params, CHANGE_SET, "the parameters to post are the canonical input");
  assert.equal(line.scriptHmac, keyedFingerprint(key, script));
  const inputText = `${signedText("generated-input", { name: "sample-apply", version: 1 })}\n${canon(CHANGE_SET)}`;
  assert.equal(generatedInputText({ name: "sample-apply", version: 1 }, CHANGE_SET), inputText);
  assert.equal(line.inputHmac, keyedFingerprint(key, inputText));
  // Bound to the generator: the same input under another generator is another input HMAC.
  assert.notEqual(keyedFingerprint(key, generatedInputText({ name: "sample-apply", version: 2 }, CHANGE_SET)), line.inputHmac);
  for (const name of ["script", "scriptMasked", "scriptSha256", "inputHash"]) assert.equal(name in line, false, `no ${name}`);
  assert.ok(!script.includes(CANARY), "the body splices no value in");
  assert.ok(!JSON.stringify(line).includes(CANARY), "the line does not");
  // Without the history key the line keeps no fingerprint, as every line (B-239), and still no text.
  const bare = generatedLine({ name: "sample-apply", version: 1 }, CHANGE_SET, run(undefined)).line;
  assert.deepEqual(
    ["scriptHmac", "inputHmac", "script"].filter((name) => name in bare),
    [],
  );
});

test("FIX-170: a generated write's line keeps the SHA-256 of its posted text, and only a hash of that shape", () => {
  const env = testEnv();
  const generator = { name: "sample-apply", version: 1 };
  const postedSha256 = "0123456789abcdef".repeat(4);
  assert.deepEqual(generatedLine(generator, CHANGE_SET, run(keyFor(env), { postedSha256 })).line.posted, { sha256: postedSha256 });
  assert.equal("posted" in generatedLine(generator, CHANGE_SET, run(keyFor(env))).line, false);
  for (const bad of ["", postedSha256.toUpperCase(), postedSha256.slice(1), `${postedSha256}0`, `${postedSha256}\n`, CANARY])
    assert.throws(() => generatedLine(generator, CHANGE_SET, run(keyFor(env), { postedSha256: bad })), /history: the hash of a posted text is 64 hex digits/);
});

test("a fake story apply writes its started line before the POST, and the change set's canary reaches no line or history output", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const home = dataDir(env);
  const key = keyFor(env);
  const posted = [];
  const nonce = "0123456789abcdef0123456789abcdef";
  // The engine's order (B-916): the started line through generatedLine, on disk; then the POST of
  // the body it returned, wrapped with the run's own nonce and the input as A4S.params; then the finished line, whose outcome
  // message (an instance error quoting the value) the journal never takes.
  const fakeApply = (changeSet) => {
    const { line, script, params } = generatedLine({ name: "sample-apply", version: 1 }, changeSet, run(key, { nonceTag: nonceTag(nonce) }));
    const file = appendHistory("dev", line, home);
    assert.ok(readFileSync(file, "utf8").includes(line.id), "the started line is on disk before the POST");
    posted.push(wrapScript(script, nonce, params));
    const outcome = { ok: false, ran: "yes", failure: "script", message: `Invalid value ${CANARY} for short_description` };
    appendHistory("dev", generatedFinishedLine(line.id, "2026-12-15T10:00:01.000Z", outcome, { durationMs: 12, historyId: "d".repeat(32) }), home);
    return line;
  };
  const line = fakeApply(CHANGE_SET);
  assert.ok(posted[0].includes(CANARY) && posted[0].includes(nonce), "the POST carries the value, wrapped with the run's own nonce");
  const journal = readFileSync(historyFile("dev", home), "utf8");
  assert.ok(!journal.includes(CANARY), "no history line holds the canary");
  for (const text of filesUnder(path.dirname(historyFile("dev", home)))) assert.ok(!text.includes(CANARY), "no file of the history folder holds it");
  const [record] = readHistory("dev", home);
  assert.deepEqual(record.started.flags, {});
  assert.deepEqual(record.finished.outcome, { ok: false, ran: "yes", failure: "script" });
  assert.ok(!JSON.stringify(record).includes(CANARY));
  assert.deepEqual([record.command, record.generated, record.story, record.note], ["story", line.generated, line.story, GENERATED_NOTE]);
  // history show and list (their schemas checked by runCli) say why the text is missing, and print no value.
  const shown = await runCli(["history", "show", line.id, "-i", "dev"], { env });
  const listed = await runCli(["history", "list", "-i", "dev"], { env });
  for (const out of [shown, listed]) {
    assert.equal(out.exit, 0);
    assert.ok(!out.stdout.includes(CANARY) && !out.stderr.includes(CANARY), "no history output holds the canary");
  }
  assert.equal(shown.json.entry.note, GENERATED_NOTE);
  assert.deepEqual(shown.json.entry.generated, { name: "sample-apply", version: 1 });
  assert.equal("script" in shown.json.entry.started, false);
  assert.equal(listed.json.entries[0].note, GENERATED_NOTE);
  assert.equal(listed.json.entries[0].scriptHmac, keyedFingerprint(key, regenerate("sample-apply", 1, CHANGE_SET)));
});

test("every registered generator regenerates the recorded hash from its golden input, and every evidence POST has one", () => {
  const env = testEnv();
  const key = keyFor(env);
  // An evidence POST's generator is named after its POST: a registered template without one fails.
  // Its body is the one the template posts: the body in the run's literal of the template's text.
  const RUN = { nonce: "0123456789abcdef0123456789abcdef", trailer: attributionTrailer({ version: "0.0.0-test", command: "story", id: RUN_ID }, "evidence") };
  for (const template of evidenceTemplates()) {
    const generator = scriptGenerators().find((candidate) => candidate.name === template.post);
    assert.ok(generator, `the evidence POST ${template.post} registers a history generator`);
    const parts = wrappedParts(template.generate(generator.sample, RUN));
    assert.ok(parts, `${template.post} posts a wrapped script`);
    assert.equal(
      JSON.parse(parts.literal).body,
      regenerate(generator.name, generator.version, generator.sample),
      `${template.post} posts the body its line binds`,
    );
  }
  const generators = scriptGenerators();
  assert.equal(generators.length, REGISTERED + SAMPLES.length);
  for (const generator of generators) {
    const by = { name: generator.name, version: generator.version };
    const { line } = generatedLine(by, generator.sample, run(key));
    // The round trip: the body built again from the input gives the line's script HMAC, and the input its input HMAC.
    assert.equal(keyedFingerprint(key, regenerate(by.name, by.version, generator.sample)), line.scriptHmac, `${by.name} v${by.version}`);
    assert.equal(keyedFingerprint(key, generatedInputText(by, generator.sample)), line.inputHmac);
    // Another value in the same shape is another input HMAC and the same body: the body splices no value in, it reads A4S.params.
    const changed = generatedLine(by, vary(generator.sample), run(key)).line;
    assert.notEqual(changed.inputHmac, line.inputHmac);
    assert.equal(changed.scriptHmac, line.scriptHmac, `${by.name} v${by.version} keeps a fixed body`);
  }
  // The golden sample is a frozen canonical copy: the caller's object changing later does not move it.
  const mine = { table: "x_acme_task", sysId: "e".repeat(32), field: "state" };
  registerGenerator({ ...SAMPLES[1], name: "sample-frozen", sample: mine });
  mine.field = "changed";
  const frozen = scriptGenerators().find((generator) => generator.name === "sample-frozen");
  assert.equal(frozen.sample.field, "state");
  assert.ok(Object.isFrozen(frozen.sample));
  // One canonical form, one text: the input's key order does not matter.
  const reordered = { ops: [{ value: "golden", field: "short_description", sysId: "a".repeat(32), table: "x_acme_task" }] };
  assert.equal(regenerate("sample-apply", 1, reordered), regenerate("sample-apply", 1, SAMPLES[0].sample));
  assert.equal(
    generatedLine({ name: "sample-apply", version: 1 }, reordered, run(key)).line.inputHmac,
    generatedLine({ name: "sample-apply", version: 1 }, SAMPLES[0].sample, run(key)).line.inputHmac,
  );
  // The generator gets the input as its canonical JSON reads back: nothing that canon refuses.
  assert.throws(() => regenerate("sample-check", 2, { table: "x", sysId: "y", field: 1.5 }), /canon/);
  assert.throws(() => regenerate("sample-check", 2, { table: "x", sysId: "y", field: undefined }), /canon/);
});

test("an input at canon's nesting bound gives a line with and without the key, and one past it gives none", () => {
  const key = keyFor(testEnv());
  registerGenerator({ name: "sample-echo", version: 1, generate: () => "return A4S.params;", sample: { a: "b" } });
  // canon.v1 takes 64 levels below the top value (the parameters object): the input HMAC adds none.
  for (const k of [key, undefined]) {
    const { line } = generatedLine({ name: "sample-echo", version: 1 }, { a: nested(63) }, run(k));
    assert.equal("inputHmac" in line, k !== undefined);
    assert.throws(() => generatedLine({ name: "sample-echo", version: 1 }, { a: nested(64) }, run(k)), /nesting deeper than 64/);
  }
  // The input is the POST's parameters: an object.
  for (const input of [["a"], "a", null]) assert.throws(() => regenerate("sample-echo", 1, input), /is an object/);
});

test("regenerate, registerGenerator, generatedLine and generatedFinishedLine refuse what would break the record", () => {
  const key = keyFor(testEnv());
  assert.throws(() => regenerate("sample-apply", 9, {}), /no generator sample-apply v9/);
  assert.throws(() => regenerate("nope", 1, {}), /no generator nope v1/);
  assert.throws(() => registerGenerator(SAMPLES[0]), /registered twice/);
  for (const bad of [
    { ...SAMPLES[0], name: "Bad Name" },
    { ...SAMPLES[0], name: "x", version: 0 },
    { ...SAMPLES[0], name: "x", version: 1.5 },
    { ...SAMPLES[0], name: "x", generate: "text" },
  ])
    assert.throws(() => registerGenerator(bad), TypeError);
  assert.throws(() => registerGenerator({ ...SAMPLES[0], name: "x", sample: { n: 0.5 } }), /canon/);
  registerGenerator({ name: "sample-none", version: 1, generate: () => 1, sample: {} });
  assert.throws(() => regenerate("sample-none", 1, {}), /returned no text/);
  const apply = { name: "sample-apply", version: 1 };
  // The story and step ids, the run id, the time and the nonce tag are held to their fixed forms.
  for (const story of [{ id: "s" }, { id: "Story 1", step: "s1" }, { id: "story-1", step: `step ${CANARY} value` }, { id: "x".repeat(65), step: "s1" }])
    assert.throws(() => generatedLine(apply, CHANGE_SET, run(key, { story })), /story and step/);
  for (const nonceTag of [CANARY, "0123456789abcdeF", "0123"]) assert.throws(() => generatedLine(apply, CHANGE_SET, run(key, { nonceTag })), /nonce tag/);
  assert.throws(() => generatedLine(apply, CHANGE_SET, run(key, { id: CANARY })), /run id/);
  assert.throws(() => generatedLine(apply, CHANGE_SET, run(key, { at: CANARY })), /ISO instant/);
  assert.throws(() => generatedLine({ name: "sample-apply", version: "1" }, CHANGE_SET, run(key)), /positive integer version/);
  // The finished line keeps codes from closed sets only.
  const at = "2026-12-15T10:00:01.000Z";
  for (const outcome of [{ ok: false, failure: CANARY }, { ok: true, ran: "maybe" }, { ok: false, cancel: "x" }, { ok: "yes" }])
    assert.throws(() => generatedFinishedLine(RUN_ID, at, outcome), TypeError);
  // FIX-080: the failures a POST hook may refuse with are codes as well.
  for (const failure of [...HOOK_FAILURES, "precondition"])
    assert.equal(generatedFinishedLine(RUN_ID, at, { ok: false, failure, ran: "no" }).outcome.failure, failure);
  assert.throws(() => generatedFinishedLine(RUN_ID, at, { ok: true }, { historyId: CANARY }), /sys_id/);
  assert.throws(() => generatedFinishedLine(RUN_ID, at, { ok: true }, { durationMs: 1.5 }), /whole milliseconds/);
  assert.throws(() => generatedFinishedLine(CANARY, at, { ok: true }), /run id/);
  assert.deepEqual(generatedFinishedLine(RUN_ID, at, { ok: true, ran: "yes", message: CANARY }), {
    v: HISTORY_VERSION,
    kind: "finished",
    id: RUN_ID,
    at,
    outcome: { ok: true, ran: "yes" },
  });
});

test("an agent's run keeps its masked text and carries no generated (B-276)", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const script = path.join(tempDir("ai4snow-gen-"), "q.js");
  writeFileSync(script, 'var password = "s3cr3t-canary-77";\nreturn 1;');
  const { exit } = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl });
  assert.equal(exit, 0);
  const [record] = readHistory("dev", dataDir(env));
  assert.equal(record.command, "run");
  assert.equal(record.started.scriptMasked, true);
  assert.match(record.started.script, /var password = "\[REDACTED:secret\]";/);
  for (const name of ["generated", "story", "note"]) {
    assert.equal(name in record, false, `no ${name} on the record`);
    assert.equal(name in record.started, false, `no ${name} on the line`);
  }
});

test("the history schemas take both line shapes, and a reader names a generator only when its line is well formed", () => {
  const env = testEnv();
  const home = dataDir(env);
  const key = keyFor(env);
  const { line } = generatedLine({ name: "sample-check", version: 2 }, SAMPLES[1].sample, run(key));
  appendHistory("dev", line, home);
  // An edited line: a generator that is no generator is not shown as one.
  appendHistory("dev", { ...line, id: "edited", generated: { name: "Bad Name", version: -1 }, story: "s" }, home);
  appendHistory("dev", { ...line, id: "no-story", story: { id: "", step: "s1" } }, home);
  // A line that keeps a script (an agent's run, or a story line edited to hold one) is never shown as generated: no false "text not kept".
  appendHistory("dev", { ...line, id: "agent", command: "run", script: "return 1;" }, home);
  appendHistory("dev", { ...line, id: "story-script", script: "return 1;" }, home);
  const records = readHistory("dev", home);
  const byId = Object.fromEntries(records.map((record) => [record.id, record]));
  assert.deepEqual(byId[line.id].generated, { name: "sample-check", version: 2 });
  assert.equal("generated" in byId.edited, false);
  assert.equal("note" in byId.edited, false);
  assert.deepEqual(byId["no-story"].generated, { name: "sample-check", version: 2 });
  assert.equal("story" in byId["no-story"], false);
  for (const id of ["agent", "story-script"]) assert.deepEqual([byId[id].generated, byId[id].story, byId[id].note], [undefined, undefined, undefined], id);
  for (const record of records) {
    const shown = { v: 1, command: "history show", ok: true, instance: "dev", entry: record };
    assert.ok(SCHEMAS["history-show"](shown), JSON.stringify(SCHEMAS["history-show"].errors));
    const { started: _s, finished: _f, blocked: _b, legacy: _l, ...summary } = record;
    assert.ok(
      SCHEMAS["history-list"]({ v: 1, command: "history list", ok: true, instance: "dev", total: records.length, entries: [summary] }),
      JSON.stringify(SCHEMAS["history-list"].errors),
    );
  }
  // The schema holds the note to its one text, the generator to its form, and each to the other.
  const { note: _note, ...withoutNote } = byId[line.id];
  assert.equal(SCHEMAS["history-show"]({ v: 1, command: "history show", ok: true, instance: "dev", entry: withoutNote }), false);
  assert.equal(SCHEMAS["history-show"]({ v: 1, command: "history show", ok: true, instance: "dev", entry: { ...byId.agent, note: GENERATED_NOTE } }), false);
  const generated = { ...byId[line.id], note: "text kept" };
  assert.equal(SCHEMAS["history-show"]({ v: 1, command: "history show", ok: true, instance: "dev", entry: generated }), false);
  assert.equal(
    SCHEMAS["history-show"]({ v: 1, command: "history show", ok: true, instance: "dev", entry: { ...byId[line.id], generated: { name: "x", version: 0 } } }),
    false,
  );
});
