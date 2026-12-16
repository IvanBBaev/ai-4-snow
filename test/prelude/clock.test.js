// The clock slot (B-350, RUN-CLOCK; OD-52 I4-Q5, I4-Q8): every wrapped run reports the instance's
// time as the first act of `before()` (T0, before any check and before line 1) and in its meta
// marker (T1); the run's JSON adds the local clock's skew, and the `finished` line keeps T0 and T1.
// Run against the fake Glide runtime as posted, its clock set apart from the CLI's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { createRuntime, scriptsPageAnswer } from "../../eval/fake-glide/index.mjs";
import { readHistory } from "../../build/history.js";
import { instanceMs, instanceTimeOf, withSkew } from "../../build/prelude/clock.js";
import { newNonce, parseOutput, wrapScript } from "../../build/protocol.js";
import { dataDir, FIXED_NOW, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptOutput, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

const STAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const AHEAD_MS = 180_000;
const stamp = (ms) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

/** Wraps and runs `body` on `runtime`; `before` is global-scope text posted ahead of the wrapper, on its first line. */
function runIn(runtime, body, hooks = {}, before = "") {
  const nonce = newNonce();
  return parseOutput(runtime.run(before + wrapScript(body, nonce, {}, undefined, hooks)).output, nonce);
}

test("a run reports t0 <= t1 in the instance's format, read from the instance's clock before line 1 and after the script", () => {
  const runtime = createRuntime({ now: FIXED_NOW + AHEAD_MS });
  const start = stamp(runtime.db.now);
  // Each insert moves the fake platform's clock a second: t1 is read after the script's writes.
  const out = runIn(runtime, "for (var i = 0; i < 3; i++) { var gr = new GlideRecord('incident'); gr.initialize(); gr.insert(); }\nreturn 'ok';");
  assert.equal(out.result, "ok");
  assert.deepEqual(out.instanceTime, { t0: start, t1: stamp(runtime.db.now) });
  assert.match(out.instanceTime.t0, STAMP);
  assert.ok(out.instanceTime.t0 < out.instanceTime.t1, JSON.stringify(out.instanceTime));
});

test("a schema refusal, a compile error, a never-list refusal and a script that throws still report both times", () => {
  const runtime = createRuntime();
  const both = { t0: stamp(runtime.db.now), t1: stamp(runtime.db.now) };
  const schema = runIn(runtime, "return 1;", { schema: { x_acme_missing: ["name"] } });
  assert.equal(schema.refusal.kind, "schema");
  assert.deepEqual(schema.instanceTime, both);
  const compile = runIn(runtime, "return (;");
  assert.equal(compile.refusal.kind, "compile");
  assert.deepEqual(compile.instanceTime, both);
  const never = runIn(runtime, "return 1;", { write: true, targets: { tables: [{ table: "sys_audit", ops: ["delete"] }], properties: [] } });
  assert.equal(never.refusal.kind, "never");
  assert.deepEqual(never.instanceTime, both);
  const thrown = runIn(runtime, "throw new Error('boom');");
  assert.equal(thrown.error.message, "boom");
  assert.deepEqual(thrown.instanceTime, both);
});

test("a run whose time read fails reports neither time, and its outcome is unchanged", () => {
  const runtime = createRuntime();
  const body = "var gr = new GlideRecord('incident');\ngr.query();\nreturn gr.getRowCount();";
  const plain = runIn(runtime, body);
  for (const broken of [
    "GlideDateTime = function () { throw new Error('no clock'); };",
    "GlideDateTime = undefined;",
    "GlideDateTime = function () {}; GlideDateTime.prototype.getValue = function () { return ''; };",
  ]) {
    const out = runIn(runtime, body, {}, broken);
    assert.equal(out.instanceTime, undefined, broken);
    const { instanceTime: _time, ...rest } = plain;
    assert.deepEqual(out, rest, broken);
  }
});

test("a script that replaces GlideDateTime or its prototype's getValue does not change the wrapper's t1", () => {
  const runtime = createRuntime();
  const out = runIn(
    runtime,
    "GlideDateTime = function () { this.getValue = function () { return '1999-01-01 00:00:00'; }; };\nreturn new GlideDateTime().getValue();",
  );
  assert.equal(out.result, "1999-01-01 00:00:00");
  assert.equal(out.instanceTime.t1, stamp(runtime.db.now));
  // Nor does one that replaces the method on GlideDateTime's prototype: the wrapper took it before line 1.
  const forged = runIn(runtime, "GlideDateTime.prototype.getValue = function () { return '2099-01-01 00:00:00'; };\nreturn new GlideDateTime().getValue();");
  assert.equal(forged.result, "2099-01-01 00:00:00");
  assert.deepEqual(forged.instanceTime, { t0: stamp(runtime.db.now), t1: stamp(runtime.db.now) });
});

test("parseOutput keeps t0 and t1 of the format only and drops every other member", () => {
  const nonce = newNonce();
  const meta = (time) =>
    parseOutput(`*** Script: @@A4S:${nonce}:R@@1\n*** Script: @@A4S:${nonce}:M@@${JSON.stringify({ capture: {}, instanceTime: time })}`, nonce).instanceTime;
  assert.deepEqual(meta({ t0: "2026-01-02 03:04:05", t1: "2026-01-02 03:04:06", skewS: 9, extra: "x" }), {
    t0: "2026-01-02 03:04:05",
    t1: "2026-01-02 03:04:06",
  });
  assert.deepEqual(meta({ t0: "2026-02-30 00:00:00", t1: "2026-01-02 03:04:06" }), { t1: "2026-01-02 03:04:06" });
  for (const bad of [
    { t0: "2026-01-02T03:04:05Z" },
    { t1: 1767323045000 },
    { t1: "2026-01-02 24:00:00" },
    { t0: " 2026-01-02 03:04:05" },
    ["2026-01-02 03:04:05"],
    "2026-01-02 03:04:05",
    null,
  ]) {
    assert.equal(meta(bad), undefined, JSON.stringify(bad));
  }
  assert.equal(instanceTimeOf({ t0: "2026-13-01 00:00:00" }), undefined);
  assert.equal(instanceMs("2026-01-02 03:04:05"), Date.parse("2026-01-02T03:04:05Z"));
});

test("skewS is the arrival time minus t1 in whole seconds, and only with t1", () => {
  const t1 = "2026-01-02 03:04:05";
  assert.deepEqual(withSkew({ t0: t1, t1 }, Date.parse("2026-01-02T03:07:05.400Z")), { t0: t1, t1, skewS: 180 });
  assert.deepEqual(withSkew({ t1 }, Date.parse("2026-01-02T03:01:05Z")), { t1, skewS: -180 });
  assert.deepEqual(withSkew({ t0: t1 }, Date.parse("2026-01-02T03:07:05Z")), { t0: t1 });
});

/** A `run` of `script` against `answer` (a fake runtime, or a page's POST answer), with the history's last finished line. */
async function cliRun(answer, argv = [], script = "return 1;", sameEnv) {
  const env = sameEnv ?? testEnv();
  if (!sameEnv) writeInstance(env, "dev");
  const file = path.join(tempDir("ai4snow-clock-"), "q.js");
  writeFileSync(file, script);
  const fetchImpl = fakeFetch(scriptsBackground(typeof answer === "function" ? answer : scriptsPageAnswer(answer))).fetchImpl;
  const out = await runCli(["run", file, "-i", "dev", ...argv], { env, fetchImpl, approve: true });
  return { ...out, finished: readHistory("dev", dataDir(env)).at(-1)?.finished };
}

test("run: the instance's clock 180 s ahead gives skewS near -180; the finished line keeps t0 and t1 without the skew", async () => {
  const runtime = createRuntime({ now: FIXED_NOW + AHEAD_MS });
  const { exit, json, finished } = await cliRun(runtime);
  assert.equal(exit, 0, JSON.stringify(json));
  const { t0, t1, skewS } = json.instanceTime;
  assert.match(t0, STAMP);
  assert.ok(t0 <= t1);
  assert.ok(skewS >= -182 && skewS <= -178, String(skewS));
  assert.deepEqual(finished.instanceTime, { t0, t1 });
});

test("run: a precondition refusal carries the times; --raw carries none", async () => {
  // A compile refusal of the wrapper's `before()`, its clock 30 s behind the CLI's.
  const behind = stamp(FIXED_NOW - 30_000);
  const post = scriptOutput((m) => [
    `${m.precondition}{"kind":"compile","detail":{"message":"syntax error","line":1}}`,
    `${m.meta}{"capture":{},"instanceTime":{"t0":"${behind}","t1":"${behind}"}}`,
  ]);
  const refused = await cliRun(post);
  assert.deepEqual([refused.exit, refused.json.ran, refused.json.error.kind], [1, "no", "compile"]);
  assert.equal(refused.json.instanceTime.skewS, 30);
  assert.deepEqual(refused.finished.instanceTime, { t0: refused.json.instanceTime.t0, t1: refused.json.instanceTime.t1 });
  // --raw runs only where a wrapped run read production as false (FIX-139).
  const prod = createRuntime();
  prod.setProperty("glide.installation.production", "false");
  const wrapped = await cliRun(prod);
  const raw = await cliRun(createRuntime(), ["--raw"], "gs.print('x');", wrapped.env);
  assert.equal(raw.exit, 0, JSON.stringify(raw.json));
  assert.equal(raw.json.instanceTime, undefined);
  assert.equal(raw.finished.instanceTime, undefined);
});

test("run: a spilled document keeps instanceTime on stdout, and history show prints the finished line's times", async () => {
  const runtime = createRuntime({ now: FIXED_NOW + AHEAD_MS });
  const spilled = await cliRun(runtime, ["--out", path.join(tempDir("ai4snow-clock-"), "full.json")]);
  assert.equal(spilled.json.truncated, true);
  assert.equal(spilled.json.instanceTime.skewS, -180);
  const shown = await runCli(["history", "show", spilled.finished.id, "-i", "dev"], { env: spilled.env });
  assert.equal(shown.exit, 0, shown.stdout);
  assert.deepEqual(shown.json.entry.finished.instanceTime, { t0: spilled.json.instanceTime.t0, t1: spilled.json.instanceTime.t1 });
});
