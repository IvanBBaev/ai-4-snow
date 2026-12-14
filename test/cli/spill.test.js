import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { resultShape } from "../../build/output.js";
import { runCli, testEnv, writeInstance, dataDir } from "../support/cli.mjs";
import { fakeFetch, scriptOutput, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

const BIG = { rows: Array.from({ length: 2000 }, (_, i) => ({ number: `INC${String(i).padStart(7, "0")}`, state: i % 7, short_description: "x".repeat(60) })) };

function setup() {
  const env = testEnv();
  writeInstance(env, "dev");
  const dir = tempDir("ai4snow-spill-");
  const script = path.join(dir, "q.js");
  writeFileSync(script, "return 1;");
  return { env, script, cwd: dir };
}

async function run(value, extra = [], { env, script, cwd } = setup(), deps = {}) {
  return runCli(["run", script, "-i", "dev", "--no-history", ...extra], {
    env,
    fetchImpl: fakeFetch(scriptsBackground(scriptResult(value))).fetchImpl,
    cwd: () => cwd,
    ...deps,
  });
}

test("a 200 KB result: stdout under 4 KB, the spill file round-trips", async () => {
  assert.ok(JSON.stringify(BIG).length > 200_000);
  const ctx = setup();
  const { exit, stdout, json } = await run(BIG, [], ctx);
  assert.equal(exit, 0);
  assert.ok(Buffer.byteLength(stdout) < 4096, `stdout is ${Buffer.byteLength(stdout)} bytes`);
  assert.equal(json.truncated, true);
  assert.equal(path.dirname(json.out), path.join(dataDir(ctx.env), "out"));
  assert.deepEqual(json.resultShape, { rows: "array(2000) of {number,state,short_description}" });
  assert.equal(json.preview.rows.length, 5);
  assert.equal(json.hint, "Narrow the query, aggregate, or read the file in parts.");
  const full = JSON.parse(readFileSync(json.out, "utf8"));
  assert.deepEqual(full.result, BIG);
  assert.equal(full.v, 1);
  assert.equal(json.bytes, Buffer.byteLength(readFileSync(json.out)));
  if (process.platform !== "win32") assert.equal(statSync(json.out).mode & 0o777, 0o600);
});

test("output under the limit is the normal document", async () => {
  const { json } = await run({ n: 1 });
  assert.deepEqual(json.result, { n: 1 });
  assert.ok(!("truncated" in json));
});

test("--out always writes the full document and prints the summary", async () => {
  const ctx = setup();
  const { json } = await run({ n: 1 }, ["--out", "result.json"], ctx);
  assert.equal(json.truncated, true);
  assert.equal(json.out, path.join(ctx.cwd, "result.json"));
  assert.deepEqual(JSON.parse(readFileSync(json.out, "utf8")).result, { n: 1 });
  assert.deepEqual(json.resultShape, { n: "number" });
});

test("--max-stdout and AI4SNOW_MAX_STDOUT set the budget; bad values exit 64 before any request", async () => {
  const small = await run({ text: "y".repeat(3000) }, ["--max-stdout", "2048"]);
  assert.equal(small.json.truncated, true);
  const ctx = setup();
  ctx.env.AI4SNOW_MAX_STDOUT = "2048";
  assert.equal((await run({ text: "y".repeat(3000) }, [], ctx)).json.truncated, true);
  for (const [extra, envValue, failure] of [
    [["--max-stdout", "10"], undefined, "usage"],
    [["--max-stdout", "1.5k"], undefined, "usage"],
    [[], "lots", "config"],
  ]) {
    const c = setup();
    if (envValue) c.env.AI4SNOW_MAX_STDOUT = envValue;
    const instance = fakeFetch({});
    const out = await runCli(["run", c.script, "-i", "dev", ...extra], { env: c.env, fetchImpl: instance.fetchImpl });
    assert.equal(out.exit, 64);
    assert.equal(out.json.failure, failure);
    assert.deepEqual(instance.calls, []);
  }
});

test("an unwritable data folder spills to ./.ai4snow/out with a warning", async () => {
  const ctx = setup();
  mkdirSync(dataDir(ctx.env), { recursive: true });
  writeFileSync(path.join(dataDir(ctx.env), "out"), "a file where the folder should be");
  const { exit, json, stderr } = await run(BIG, [], ctx);
  assert.equal(exit, 0);
  assert.equal(path.dirname(json.out), path.join(ctx.cwd, ".ai4snow", "out"));
  assert.match(json.warnings[0], /not writable .*spilled to/);
  assert.match(stderr, /warning: .*spilled to/);
  assert.equal(readdirSync(path.join(ctx.cwd, ".ai4snow", "out")).length, 1);
});

test("resultShape is deterministic and two levels deep", () => {
  assert.deepEqual(resultShape(BIG), resultShape(structuredClone(BIG)));
  assert.equal(resultShape([1, 2]), "array(2) of number");
  assert.equal(resultShape([]), "array(0)");
  assert.equal(resultShape("s"), "string");
  assert.equal(resultShape(null), "null");
  assert.deepEqual(resultShape({ a: { b: { c: 1 } }, list: [[1]] }), { a: "object {b}", list: "array(1) of array(1)" });
});

test("a compile error: kind compile, at most 5 source lines, no script echo in logs", async () => {
  const ctx = setup();
  // Parses for the analyzer (so it is sent); the fake platform answers with a compile error on line 3.
  const lines = ["var a = 1;", "var b = 2;", "var c = a + b;", "var d = 4;", "var e = 5;", "var f = 6;", "return a;"];
  writeFileSync(ctx.script, lines.join("\n"));
  const post = scriptOutput((m) => [`${m.precondition}{"kind":"compile","detail":{"message":"syntax error","line":3}}`, `${m.meta}{"capture":{}}`]);
  const { exit, json } = await runCli(["run", ctx.script, "-i", "dev", "--no-history"], {
    env: ctx.env,
    fetchImpl: fakeFetch(scriptsBackground(post)).fetchImpl,
  });
  assert.equal(exit, 1);
  assert.equal(json.ran, "no");
  assert.deepEqual(json.error, {
    kind: "compile",
    message: "syntax error",
    line: 3,
    source: lines.slice(0, 5),
  });
  assert.deepEqual(json.logs, []);
  assert.ok(!("platformError" in json));
});

test("B-238: --out never overwrites: an existing file, folder or link is refused with exit 64 and no request", async (t) => {
  const ctx = setup();
  const target = path.join(ctx.cwd, "existing.json");
  writeFileSync(target, "keep");
  const sent = [];
  const record = fakeFetch(scriptsBackground(scriptResult(1)));
  const deps = { fetchImpl: (...args) => (sent.push(args), record.fetchImpl(...args)) };
  const refused = await run(1, ["--out", "existing.json"], ctx, deps);
  assert.equal(refused.exit, 64);
  assert.equal(sent.length, 0);
  assert.equal(readFileSync(target, "utf8"), "keep");
  mkdirSync(path.join(ctx.cwd, "dir.json"));
  assert.equal((await run(1, ["--out", "dir.json"], ctx, deps)).exit, 64);
  try {
    symlinkSync(path.join(ctx.cwd, "nowhere"), path.join(ctx.cwd, "dangling.json"));
    symlinkSync(ctx.cwd, path.join(ctx.cwd, "linked"));
  } catch {
    t.diagnostic("links cannot be created here");
    return;
  }
  assert.equal((await run(1, ["--out", "dangling.json"], ctx, deps)).exit, 64);
  assert.equal((await run(1, ["--out", "linked/new.json"], ctx, deps)).exit, 64);
  assert.equal(sent.length, 0);
});

test("B-238: a new --out file is written with wx; a fallback spill leaves .ai4snow/.gitignore as `*`, an existing one untouched", async () => {
  const ctx = setup();
  const done = await run(1, ["--out", "fresh.json"], ctx);
  assert.equal(done.exit, 0);
  assert.ok(readFileSync(path.join(ctx.cwd, "fresh.json"), "utf8").includes('"ok"'));
  const inside = await run(1, ["--out", ".ai4snow/result.json"], ctx);
  assert.equal(inside.exit, 0);
  assert.equal(readFileSync(path.join(ctx.cwd, ".ai4snow", ".gitignore"), "utf8"), "*\n");
  const kept = setup();
  mkdirSync(path.join(kept.cwd, ".ai4snow"));
  writeFileSync(path.join(kept.cwd, ".ai4snow", ".gitignore"), "mine\n");
  const { writeRunFile } = await import("../../build/flags/out.js");
  const home = path.join(kept.cwd, "no-such", "file");
  writeFileSync(path.join(kept.cwd, "no-such"), "x");
  const { file } = writeRunFile({ values: {}, deps: { env: kept.env, now: () => 0, cwd: () => kept.cwd }, home }, "dev", "{}");
  assert.equal(path.dirname(file), path.join(kept.cwd, ".ai4snow", "out"));
  assert.equal(readFileSync(path.join(kept.cwd, ".ai4snow", ".gitignore"), "utf8"), "mine\n");
});

test("B-238: a file that appears between the check and the write is kept; the document goes to .ai4snow/out/ with a warning naming both", async () => {
  const ctx = setup();
  const { writeRunFile } = await import("../../build/flags/out.js");
  const target = path.join(ctx.cwd, "late.json");
  writeFileSync(target, "theirs");
  const { file, warnings } = writeRunFile(
    { values: { out: "late.json" }, deps: { env: ctx.env, now: () => 0, cwd: () => ctx.cwd }, home: ctx.cwd },
    "dev",
    "{}",
  );
  assert.equal(readFileSync(target, "utf8"), "theirs");
  assert.equal(path.dirname(file), path.join(ctx.cwd, ".ai4snow", "out"));
  assert.ok(warnings.some((w) => w.includes("late.json") && w.includes(file)));
  assert.equal(readFileSync(path.join(ctx.cwd, ".ai4snow", ".gitignore"), "utf8"), "*\n");
});
