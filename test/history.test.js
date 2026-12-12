import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { appendHistory, historyFile, prune, readHistory } from "../build/history.js";
import { dataDir, runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";
import { tempDir } from "./support/tmp.mjs";

const CANARY = "canary-value-4711";

function setup(extra = {}) {
  const env = testEnv(extra);
  writeInstance(env, "dev");
  writeInstance(env, "prod", { protected: true });
  const script = path.join(tempDir("ai4snow-hist-"), "q.js");
  writeFileSync(script, "return 1;");
  return { env, script };
}

const started = (id, at) => ({ v: 2, kind: "started", id, at, command: "run", instance: "dev", host: "dev1.service-now.com", user: "admin", cliVersion: "0", flags: {}, reason: null, ticket: null });

test("a run that started and never finished reads back as ran unknown", async () => {
  const { env } = setup();
  appendHistory("dev", started("r1", "2026-01-02T03:04:05.000Z"), dataDir(env), Date.parse("2026-01-02T03:04:05Z"));
  const [record] = readHistory("dev", dataDir(env));
  assert.deepEqual([record.id, record.status, record.ran], ["r1", "incomplete", "unknown"]);
  const { json } = await runCli(["history", "list", "-i", "dev"], { env });
  assert.equal(json.entries[0].status, "incomplete");
  assert.equal(json.entries[0].ran, "unknown");
});

test("by default history keeps the result's shape and hash, never its values", async () => {
  const { env, script } = setup();
  const { json } = await runCli(["run", script, "-i", "dev", "--verbose"], { env, fetchImpl: fakeFetch(scriptsBackground(scriptResult({ secret: CANARY }))).fetchImpl });
  const text = readFileSync(json.historyFile, "utf8");
  assert.ok(!text.includes(CANARY));
  const finished = JSON.parse(text.trim().split("\n").at(-1));
  assert.deepEqual(finished.result.shape, { secret: "string" });
  assert.match(finished.result.sha256, /^[0-9a-f]{64}$/);
  assert.equal(finished.outcome.ran, "yes");
  if (process.platform !== "win32") {
    assert.equal(statSync(json.historyFile).mode & 0o777, 0o600);
    assert.equal(statSync(path.dirname(json.historyFile)).mode & 0o777, 0o700);
  }
});

test("AI4SNOW_HISTORY_RESULTS=full keeps values, but never for a protected instance", async () => {
  const { env, script } = setup({ AI4SNOW_HISTORY_RESULTS: "full" });
  const answers = () => fakeFetch(scriptsBackground(scriptResult({ secret: CANARY }))).fetchImpl;
  await runCli(["run", script, "-i", "dev"], { env, fetchImpl: answers() });
  assert.ok(readFileSync(historyFile("dev", dataDir(env)), "utf8").includes(CANARY));
  await runCli(["run", script, "-i", "prod", "--allow-protected", "--reason", "user confirmed"], { env, fetchImpl: answers() });
  assert.ok(!readFileSync(historyFile("prod", dataDir(env)), "utf8").includes(CANARY));
});

test("retention drops lines older than 90 days, and the oldest beyond the size cap", () => {
  const home = tempDir("ai4snow-ret-");
  const now = Date.parse("2026-06-01T00:00:00Z");
  appendHistory("dev", started("old", "2026-01-01T00:00:00.000Z"), home, Date.parse("2026-01-01T00:00:00Z"));
  appendHistory("dev", started("new", "2026-05-30T00:00:00.000Z"), home, now);
  assert.deepEqual(readHistory("dev", home).map((r) => r.id), ["new"]);
  for (let i = 0; i < 5; i++) appendHistory("dev", started(`n${i}`, "2026-05-31T00:00:00.000Z"), home, now);
  const removed = prune(historyFile("dev", home), now, { days: 90, bytes: 700 });
  assert.ok(removed > 0);
  const ids = readHistory("dev", home).map((r) => r.id);
  assert.equal(ids.at(-1), "n4", "the newest lines stay");
  assert.ok(statSync(historyFile("dev", home)).size <= 700);
});

test("history list prints JSON, newest first, with --limit", async () => {
  const { env, script } = setup();
  for (let i = 0; i < 3; i++) await runCli(["run", script, "-i", "dev"], { env, fetchImpl: fakeFetch(scriptsBackground(scriptResult(i))).fetchImpl });
  const { exit, json } = await runCli(["history", "list", "-i", "dev", "--limit", "2"], { env });
  assert.equal(exit, 0);
  assert.equal(json.total, 3);
  assert.equal(json.entries.length, 2);
  assert.ok(json.entries.every((e) => e.status === "finished" && e.ran === "yes" && e.ok === true));
  const shown = await runCli(["history", "show", json.entries[0].id, "-i", "dev"], { env });
  assert.equal(shown.json.entry.started.script, "return 1;");
  assert.equal((await runCli(["history", "show", "nope", "-i", "dev"], { env })).exit, 64);
});

test("a refused run on a protected instance is recorded as blocked", async () => {
  const { env, script } = setup();
  assert.equal((await runCli(["run", script, "-i", "prod"], { env, fetchImpl: fakeFetch({}).fetchImpl })).exit, 3);
  const { json } = await runCli(["history", "list", "-i", "prod"], { env });
  assert.deepEqual([json.entries[0].status, json.entries[0].decision, json.entries[0].failure, json.entries[0].ran], ["blocked", "blocked", "protected", "no"]);
});

test("discover writes a history entry", async () => {
  const { env } = setup();
  const LOGIN_PAGE = { body: '<form action="login.do"><input name="user_password"></form>' };
  await runCli(["discover", "-i", "dev"], { env, fetchImpl: fakeFetch({ "POST login.do": LOGIN_PAGE, "GET sys.scripts.do": LOGIN_PAGE, "GET logout.do": { body: "" } }).fetchImpl });
  const [record] = readHistory("dev", dataDir(env));
  assert.deepEqual([record.command, record.status, record.ok], ["discover", "finished", false]);
});

test("history purge is human-only, removes everything or only older runs", async () => {
  const { env, script } = setup();
  await runCli(["run", script, "-i", "dev"], { env, fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl });
  const agent = await runCli(["history", "purge", "-i", "dev"], { env });
  assert.equal(agent.exit, 64);
  const older = await runCli(["history", "purge", "-i", "dev", "--before", "2000-01-01"], { env, stdinIsTTY: true });
  assert.deepEqual([older.json.removed, older.json.kept], [0, 2]);
  const all = await runCli(["history", "purge", "-i", "dev"], { env, stdinIsTTY: true });
  assert.deepEqual([all.json.removed, all.json.kept], [2, 0]);
  assert.equal(existsSync(historyFile("dev", dataDir(env))), false);
  assert.equal((await runCli(["history", "purge", "-i", "dev", "--before", "soon"], { env, stdinIsTTY: true })).exit, 64);
});
