import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import * as nodeFs from "node:fs";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { appendHistory, HISTORY_KEY_FILE, HISTORY_LOCK_TTL_MS, historyFile, purgeHistory, readHistory, scrubShape } from "../build/history.js";
import { acquireLock, LockLostError } from "../build/lock.js";
import { configHome } from "../build/config.js";
import { dataDir, runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";
import { tempDir } from "./support/tmp.mjs";

const CANARY = "canary-value-4711";
// Values used as keys (B-252): a person's name, e-mail address, phone number, user name, sys_id.
const NAME = "Erika Canarywoman";
const EMAIL = "erika.canarywoman@example.com";
const PHONE = "+1 555 0147";
const USER_NAME = "erika.canarywoman";
const SYS_ID = "a3b4c5d6e7f8091a2b3c4d5e6f708192";
const PERSONAL = [NAME, EMAIL, PHONE, USER_NAME, SYS_ID];
// Results keyed by data: a count per assignee, and a pick from candidates the script names.
const BY_ASSIGNEE = `var counts = {};
var gr = new GlideRecord('incident');
gr.setLimit(200);
gr.query();
while (gr.next()) {
  var user = gr.getValue('assigned_to.user_name');
  counts[user] = (counts[user] || 0) + 1;
}
return counts;
`;
const ADMINS = `function isAdmin(name) {
  var gr = new GlideRecord('sys_user_has_role');
  gr.addQuery('user.user_name', name);
  gr.addQuery('role.name', 'admin');
  gr.setLimit(1);
  gr.query();
  return gr.hasNext();
}
var candidates = ['bwayne', 'ckent', 'dprince', 'tstark'];
var out = {};
for (var i = 0; i < candidates.length; i++) {
  if (isAdmin(candidates[i])) out[candidates[i]] = true;
}
return out;
`;
const COUNT_ROWS = `var rows = [];
var gr = new GlideRecord('incident');
gr.setLimit(5);
gr.query();
while (gr.next()) rows.push({ number: gr.getValue('number') });
return { count: rows.length, rows: rows };
`;
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const parsed = (text) =>
  text
    .trim()
    .split("\n")
    .map((line) => (line.startsWith("{") ? JSON.parse(line) : line));
const lines = (file) => parsed(readFileSync(file, "utf8"));

function setup(extra = {}) {
  const env = testEnv(extra);
  writeInstance(env, "dev");
  writeInstance(env, "prod", { protected: true });
  const script = path.join(tempDir("ai4snow-hist-"), "q.js");
  writeFileSync(script, "return 1;");
  return { env, script };
}

const started = (id, at) => ({
  v: 2,
  kind: "started",
  id,
  at,
  command: "run",
  instance: "dev",
  host: "dev1.service-now.com",
  user: "admin",
  cliVersion: "0",
  flags: {},
  reason: null,
  ticket: null,
});

test("a run that started and never finished reads back as ran unknown", async () => {
  const { env } = setup();
  appendHistory("dev", started("r1", "2026-01-02T03:04:05.000Z"), dataDir(env), { now: Date.parse("2026-01-02T03:04:05Z") });
  const [record] = readHistory("dev", dataDir(env));
  assert.deepEqual([record.id, record.status, record.ran], ["r1", "incomplete", "unknown"]);
  const { json } = await runCli(["history", "list", "-i", "dev"], { env });
  assert.equal(json.entries[0].status, "incomplete");
  assert.equal(json.entries[0].ran, "unknown");
});

test("history keeps the result's shape, size and an HMAC under a key per profile, never its value or a plain hash", async () => {
  const { env, script } = setup();
  const value = { note: CANARY };
  const run = (name, extra = []) =>
    runCli(["run", script, "-i", name, ...extra], { env, fetchImpl: fakeFetch(scriptsBackground(scriptResult(value))).fetchImpl });
  await run("dev");
  await run("dev");
  await run("prod", ["--allow-protected", "--reason", "user confirmed", "--ticket", "CHG1"]);
  const resultJson = JSON.stringify(value);
  const keyFile = path.join(configHome(env), HISTORY_KEY_FILE);
  const secret = Buffer.from(readFileSync(keyFile, "utf8").trim(), "hex");
  const hmac = (profile) =>
    createHmac("sha256", createHmac("sha256", secret).update(`ai-4-snow history v1\0${profile}`).digest())
      .update(resultJson)
      .digest("hex");
  const stored = (name) => ({ returned: true, shape: { "<map>": "string", size: 1 }, bytes: Buffer.byteLength(resultJson), hmac: hmac(name) });
  const results = (name) =>
    lines(historyFile(name, dataDir(env)))
      .filter((line) => line.kind === "finished")
      .map((line) => line.result);
  assert.deepEqual(results("dev"), [stored("dev"), stored("dev")], "one key per profile, the same for every run");
  assert.deepEqual(results("prod"), [stored("prod")]);
  assert.notEqual(hmac("dev"), hmac("prod"), "the same result on two profiles: unrelated fingerprints");
  for (const name of ["dev", "prod"]) {
    const text = readFileSync(historyFile(name, dataDir(env)), "utf8");
    assert.ok(!text.includes(CANARY) && !text.includes("note"), "neither the value nor its key");
    assert.ok(!text.includes(sha256(resultJson)), "no plain hash of the result");
  }
  if (process.platform !== "win32") {
    const file = historyFile("dev", dataDir(env));
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(path.dirname(file)).mode & 0o777, 0o700);
    assert.equal(statSync(keyFile).mode & 0o777, 0o600);
  }
});

test("no key name reaches the history, on protected and unprotected profiles: not from the data, not from the script (B-252)", async () => {
  // AI4SNOW_HISTORY_RESULTS=full used to keep values on unprotected profiles: it is ignored now.
  const { env } = setup({ AI4SNOW_HISTORY_RESULTS: "full" });
  const dir = tempDir("ai4snow-hist-");
  const scripts = { byAssignee: BY_ASSIGNEE, admins: ADMINS, countRows: COUNT_ROWS };
  for (const [name, text] of Object.entries(scripts)) writeFileSync(path.join(dir, `${name}.js`), text);
  const cases = [
    // User names and an employee id from the data, then names, e-mail addresses and phone numbers.
    ["byAssignee", { jsmith: 3, adoe: 5, e123456: 2 }, { "<map>": "number", size: 3 }],
    ["byAssignee", { [NAME]: 3, [EMAIL]: 2, [PHONE]: 1 }, { "<map>": "number", size: 3 }],
    // The script names every candidate: the keys would tell which of them the data picked.
    ["admins", { ckent: true, tstark: true }, { "<map>": "boolean", size: 2 }],
    ["countRows", { count: 2, rows: [{ number: "INC0000001" }, { number: "INC0000002" }] }, { "<map>": "array|number", size: 2 }],
  ];
  for (const [name, extra] of [
    ["dev", []],
    ["prod", ["--allow-protected", "--reason", "user confirmed", "--ticket", "CHG1"]],
  ]) {
    for (const [script, value] of cases) {
      const run = await runCli(["run", path.join(dir, `${script}.js`), "-i", name, ...extra], {
        env,
        fetchImpl: fakeFetch(scriptsBackground(scriptResult(value))).fetchImpl,
      });
      assert.equal(run.exit, 0, run.stdout);
    }
    const file = historyFile(name, dataDir(env));
    const text = readFileSync(file, "utf8");
    for (const canary of [...PERSONAL, "jsmith", "adoe", "e123456", "INC0000001"]) assert.ok(!text.includes(canary), `${name} history holds ${canary}`);
    const finished = lines(file).filter((line) => line.kind === "finished");
    assert.deepEqual(
      finished.map((line) => [line.result.shape, "value" in line.result]),
      cases.map(([, , shape]) => [shape, false]),
      name,
    );
    assert.ok(!/ckent|tstark|count|rows/.test(JSON.stringify(finished)), "no key the script wrote either");
    const shown = await runCli(["history", "show", readHistory(name, dataDir(env)).at(-1).id, "-i", name], { env });
    assert.deepEqual(shown.json.entry.finished.result.shape, { "<map>": "array|number", size: 2 });
    for (const canary of [...PERSONAL, "jsmith", "INC0000001"]) assert.ok(!shown.stdout.includes(canary), `history show on ${name} prints ${canary}`);
  }
});

test("the history keeps every entry: nothing expires by age or size (OD-15)", () => {
  const home = tempDir("ai4snow-ret-");
  const now = Date.parse("2026-06-01T00:00:00Z");
  appendHistory("dev", started("old", "2024-01-01T00:00:00.000Z"), home, { now: Date.parse("2024-01-01T00:00:00Z") });
  for (let i = 0; i < 5; i++) appendHistory("dev", { ...started(`n${i}`, "2026-05-31T00:00:00.000Z"), script: "x".repeat(200_000) }, home, { now });
  assert.deepEqual(
    readHistory("dev", home).map((r) => r.id),
    ["old", "n0", "n1", "n2", "n3", "n4"],
  );
  assert.ok(statSync(historyFile("dev", home)).size > 1_000_000);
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
  await runCli(["discover", "-i", "dev"], {
    env,
    fetchImpl: fakeFetch({ "POST login.do": LOGIN_PAGE, "GET sys.scripts.do": LOGIN_PAGE, "GET logout.do": { body: "" } }).fetchImpl,
  });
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

// B-252: lines written before the fix, as 0.1 and B-211 wrote them.
function oldLines() {
  const legacy = {
    at: "2026-01-01T00:00:00.000Z",
    options: { scope: "global" },
    script: "return byAssignee();",
    result: { ok: true, instance: "dev", ran: "yes", result: { [NAME]: 3, [EMAIL]: 2 }, logs: [`call ${PHONE}`], durationMs: 5 },
  };
  const finished = (id, at, result) => ({ v: 2, kind: "finished", id, at, outcome: { ok: true, ran: "yes" }, result, durationMs: 9 });
  return [
    legacy,
    started("r1", "2026-01-02T00:00:00.000Z"),
    finished("r1", "2026-01-02T00:00:01.000Z", {
      returned: true,
      shape: { [NAME]: "number", [EMAIL]: "number", [PHONE]: "number" },
      bytes: 70,
      sha256: sha256("r1"),
      value: { [NAME]: 3, [EMAIL]: 2, [PHONE]: 1 },
    }),
    started("r2", "2026-01-03T00:00:00.000Z"),
    finished("r2", "2026-01-03T00:00:01.000Z", {
      returned: true,
      shape: { rows: `array(2) of {${EMAIL},state}`, byUser: `object {${USER_NAME},${SYS_ID}}`, n: "number" },
      bytes: 120,
      sha256: sha256("r2"),
    }),
    {
      v: 2,
      kind: "blocked",
      id: "b1",
      at: "2026-01-04T00:00:00.000Z",
      command: "run",
      instance: "dev",
      decision: "blocked",
      failure: "protected",
      message: "m",
      flags: {},
    },
  ]
    .map((line) => JSON.stringify(line))
    .concat("not json {", BROKEN);
}

// A finished line cut short in its value (a full disk, a power loss), with the next write glued on.
const BROKEN = `{"v":2,"kind":"finished","id":"r3","at":"2026-01-05T00:00:01.000Z","outcome":{"ok":true,"ran":"yes"},"result":{"returned":true,"bytes":9,"value":{"${NAME}":3,${JSON.stringify(started("r4", "2026-01-06T00:00:00.000Z"))}`;
const SCRUBBED_BROKEN = {
  v: 2,
  kind: "finished",
  id: "r3",
  at: "2026-01-05T00:00:01.000Z",
  outcome: { ok: true, ran: "yes" },
  result: { unreadable: Buffer.byteLength(BROKEN) },
};

function writeOld(file) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${oldLines().join("\n")}\n`);
}

const legacyBytes = Buffer.byteLength(JSON.stringify({ [NAME]: 3, [EMAIL]: 2 }));
const SCRUBBED_LEGACY = { ok: true, instance: "dev", ran: "yes", durationMs: 5, returned: true, shape: { "<map>": "number", size: 2 }, bytes: legacyBytes };
const SCRUBBED_R1 = { returned: true, shape: { "<map>": "number", size: 3 }, bytes: 70 };
// An old shape keeps no key name, not even one a script may have written.
const SCRUBBED_R2 = { returned: true, shape: { "<map>": "array|number|object", size: 3 }, bytes: 120 };

test("the first history read rewrites old lines once: values, plain hashes and key names go, every entry stays", async () => {
  const { env, script } = setup();
  const file = historyFile("dev", dataDir(env));
  writeOld(file);
  const old = oldLines();
  const shown = await Promise.all(["r1", "r2", "legacy-1"].map((id) => runCli(["history", "show", id, "-i", "dev"], { env })));
  assert.deepEqual(
    shown.map(({ json }) => json.entry.finished?.result ?? json.entry.legacy.result),
    [SCRUBBED_R1, SCRUBBED_R2, SCRUBBED_LEGACY],
  );
  for (const { stdout } of shown) for (const canary of PERSONAL) assert.ok(!stdout.includes(canary), canary);
  const text = readFileSync(file, "utf8");
  for (const canary of PERSONAL) assert.ok(!text.includes(canary), canary);
  const [marker, ...rest] = text.trim().split("\n");
  assert.deepEqual(JSON.parse(marker), { v: 2, kind: "scrubbed", at: "2026-01-02T03:04:05.000Z", scrub: 1 });
  assert.equal(rest.length, old.length, "every entry kept");
  assert.deepEqual(
    [rest[1], rest[3], rest[5], rest[6]],
    [old[1], old[3], old[5], old[6]],
    "started and blocked lines, and a line that is no history line, unchanged",
  );
  assert.deepEqual(JSON.parse(rest[7]), SCRUBBED_BROKEN, "a broken finished line keeps only what its start holds");
  assert.deepEqual(
    [rest[0], rest[2], rest[4]].map((line) => JSON.parse(line).result),
    [SCRUBBED_LEGACY, SCRUBBED_R1, SCRUBBED_R2],
  );
  assert.deepEqual(Object.keys(JSON.parse(rest[0])), ["at", "options", "script", "result"]);
  // Once: later commands only append.
  assert.equal((await runCli(["run", script, "-i", "dev"], { env, fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl })).exit, 0);
  assert.ok(readFileSync(file, "utf8").startsWith(text));
  assert.deepEqual(scrubShape(SCRUBBED_R2.shape), SCRUBBED_R2.shape, "a scrubbed shape scrubs to itself");
});

test("the sweep scrubs every history file, an instance nobody uses again and the old layout's folder included", async () => {
  const { env } = setup();
  const other = historyFile("gone", dataDir(env));
  const legacy = path.join(env.AI4SNOW_HOME, "history", "dev.jsonl");
  writeOld(other);
  writeOld(legacy);
  const blocker = path.join(dataDir(env), "history", "busy.jsonl");
  mkdirSync(blocker);
  // A file that cannot be scrubbed warns, and the next command tries again.
  const first = await runCli(["history", "list", "-i", "dev"], { env });
  assert.equal(first.exit, 0);
  assert.match(first.stderr, /warning: history file .*busy\.jsonl not scrubbed yet \(tried again next time\)/);
  for (const file of [other, legacy]) {
    const text = readFileSync(file, "utf8");
    for (const canary of PERSONAL) assert.ok(!text.includes(canary), `${file} holds ${canary}`);
    assert.equal(lines(file)[0].kind, "scrubbed");
    assert.equal(lines(file).length, oldLines().length + 1);
  }
  // The old layout's folder, which ai-4-snow no longer writes, is swept until one sweep completes.
  assert.equal(JSON.parse(readFileSync(path.join(dataDir(env), "history", ".legacy-scrubbed"), "utf8")).scrub, 1);
  rmSync(blocker, { recursive: true });
  const second = await runCli(["history", "list", "-i", "dev"], { env });
  assert.doesNotMatch(second.stderr, /not scrubbed/);
});

test("an old file restored from a backup is scrubbed by the next history command, for any instance", async () => {
  const { env, script } = setup();
  assert.equal((await runCli(["run", script, "-i", "dev"], { env, fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl })).exit, 0);
  const restored = historyFile("prod", dataDir(env));
  writeOld(restored);
  await runCli(["history", "list", "-i", "dev"], { env });
  const text = readFileSync(restored, "utf8");
  for (const canary of PERSONAL) assert.ok(!text.includes(canary), canary);
  assert.equal(lines(restored)[0].kind, "scrubbed");
});

test("a full purge that fails leaves its file to the next history command, which scrubs it", () => {
  const home = tempDir("ai4snow-hpurge-");
  const file = historyFile("dev", home);
  writeOld(file);
  // The purge's own sweep leaves the file it is about to delete alone; then the lock wait fails.
  writeFileSync(`${file}.lock`, JSON.stringify({ pid: process.ppid, host: hostname(), startedAt: new Date().toISOString() }));
  assert.throws(() => purgeHistory("dev", home, undefined, { lockWaitMs: 50 }), /locked by another ai-4-snow process/);
  assert.equal(readFileSync(file, "utf8"), `${oldLines().join("\n")}\n`);
  rmSync(`${file}.lock`);
  readHistory("prod", home);
  const text = readFileSync(file, "utf8");
  for (const canary of PERSONAL) assert.ok(!text.includes(canary), canary);
  assert.equal(lines(file)[0].kind, "scrubbed");
});

test("history purge --before keeps the newer entries, scrubbed", async () => {
  const { env } = setup();
  const file = historyFile("dev", dataDir(env));
  writeOld(file);
  const purge = await runCli(["history", "purge", "-i", "dev", "--before", "2026-01-03"], { env, stdinIsTTY: true });
  assert.deepEqual([purge.json.removed, purge.json.kept], [3, 5]);
  const text = readFileSync(file, "utf8");
  for (const canary of PERSONAL) assert.ok(!text.includes(canary), canary);
  assert.deepEqual(
    lines(file).map((line) => line.kind ?? line),
    ["scrubbed", "started", "finished", "blocked", "not json {", "finished"],
  );
});

test("a file read in chunks: lines longer than a chunk keep their exact text, values still go", () => {
  const home = tempDir("ai4snow-hchunk-");
  const file = historyFile("dev", home);
  mkdirSync(path.dirname(file), { recursive: true });
  // Three scripts and three values of 100-200 KB, across the reader's 64 KiB chunks, in UTF-8 that takes 2 bytes a character.
  const script = (i) => `return '${String(i).repeat(20)}${"ж".repeat(50_000)}';`;
  const input = [0, 1, 2].flatMap((i) => [
    JSON.stringify({ ...started(`c${i}`, "2026-01-01T00:00:00.000Z"), script: script(i) }),
    JSON.stringify({
      v: 2,
      kind: "finished",
      id: `c${i}`,
      at: "2026-01-01T00:00:01.000Z",
      outcome: { ok: true },
      result: { returned: true, shape: "string", bytes: 9, sha256: sha256(`${i}`), value: `${CANARY}${"x".repeat(200_000)}` },
    }),
  ]);
  writeFileSync(file, `${input.join("\n")}\n`);
  assert.ok(statSync(file).size > 3 * 64 * 1024);
  appendHistory("dev", started("next", "2026-01-02T00:00:00.000Z"), home);
  const after = readFileSync(file, "utf8").trim().split("\n");
  assert.equal(after.length, input.length + 2);
  assert.deepEqual([after[1], after[3], after[5]], [input[0], input[2], input[4]], "the long started lines are byte for byte the same");
  assert.ok(!after.join("\n").includes(CANARY));
  assert.deepEqual(JSON.parse(after[2]).result, { returned: true, shape: "string", bytes: 9 });
  assert.deepEqual(
    readHistory("dev", home).map((record) => [record.id, record.status]),
    [
      ["c0", "finished"],
      ["c1", "finished"],
      ["c2", "finished"],
      ["next", "incomplete"],
    ],
  );
});

test("lines over the reader's limit are never built: a finished line becomes a placeholder, others are copied; a full purge still works", () => {
  const home = tempDir("ai4snow-hbig-");
  const file = historyFile("dev", home);
  mkdirSync(path.dirname(file), { recursive: true });
  const maxLine = 300; // stands in for the 64 MiB limit
  const longStarted = JSON.stringify({ ...started("big", "2026-01-01T00:00:00.000Z"), script: `return '${"s".repeat(2000)}';` });
  const longFinished = JSON.stringify({
    v: 2,
    kind: "finished",
    id: "big",
    at: "2026-01-01T00:00:01.000Z",
    outcome: { ok: true, ran: "yes" },
    result: { returned: true, shape: { [EMAIL]: "string" }, bytes: 5000, sha256: sha256("big"), value: { [EMAIL]: `${CANARY}${"v".repeat(5000)}` } },
    durationMs: 3,
  });
  const longLegacy = JSON.stringify({
    at: "2025-12-31T00:00:00.000Z",
    options: { raw: false },
    script: "return all();",
    result: { ok: true, result: CANARY.repeat(500), logs: [PHONE] },
  });
  writeFileSync(file, `${longLegacy}\n${longStarted}\n${longFinished}\n`);
  appendHistory("dev", started("next", "2026-01-02T00:00:00.000Z"), home, { maxLine });
  const after = readFileSync(file, "utf8").trim().split("\n");
  assert.equal(after.length, 5);
  assert.ok(!after.join("\n").includes(CANARY) && !after.join("\n").includes(PHONE) && !after.join("\n").includes(EMAIL));
  assert.deepEqual(JSON.parse(after[1]), {
    at: "2025-12-31T00:00:00.000Z",
    options: { raw: false },
    script: "return all();",
    result: { oversized: Buffer.byteLength(longLegacy) },
  });
  assert.equal(after[2], longStarted, "a started line over the limit is copied as it is");
  assert.deepEqual(JSON.parse(after[3]), {
    v: 2,
    kind: "finished",
    id: "big",
    at: "2026-01-01T00:00:01.000Z",
    outcome: { ok: true, ran: "yes" },
    result: { oversized: Buffer.byteLength(longFinished) },
  });
  assert.deepEqual(
    readHistory("dev", home, { maxLine }).map((record) => [record.id, record.status, record.ok]),
    [
      ["legacy-1", "legacy", undefined],
      ["big", "finished", true],
      ["next", "incomplete", undefined],
    ],
  );
  assert.deepEqual(purgeHistory("dev", home, undefined, { maxLine }), { removed: 4, kept: 0 });
  assert.equal(existsSync(file), false);
});

test("an append to a file not yet scrubbed waits for the history lock; it fails rather than race a rewrite", () => {
  const home = tempDir("ai4snow-hlock-");
  const file = historyFile("dev", home);
  writeOld(file);
  writeFileSync(`${file}.lock`, JSON.stringify({ pid: process.ppid, host: hostname(), startedAt: new Date().toISOString() }));
  const warnings = [];
  assert.throws(
    () => appendHistory("dev", started("new", "2026-01-05T00:00:00.000Z"), home, { lockWaitMs: 50, warn: (w) => warnings.push(w) }),
    /locked by another ai-4-snow process/,
  );
  assert.equal(readFileSync(file, "utf8"), `${oldLines().join("\n")}\n`);
  assert.match(warnings[0], /dev\.jsonl not scrubbed yet/);
  // Reading still shows no old value: the lines are scrubbed in memory.
  const records = readHistory("dev", home, { lockWaitMs: 50 });
  assert.deepEqual(
    records.filter((record) => record.finished).map((record) => record.finished.result),
    [SCRUBBED_R1, SCRUBBED_R2],
  );
});

test("B-022: a purge whose lock was taken over refuses the write it fences: the file stays as it was", () => {
  for (const before of [Date.parse("2026-01-03T00:00:00.000Z"), undefined]) {
    const home = tempDir("ai4snow-hfence-");
    const file = historyFile("dev", home);
    for (const [id, at] of [
      ["a", "2026-01-02T00:00:00.000Z"],
      ["b", "2026-01-04T00:00:00.000Z"],
    ])
      appendHistory("dev", started(id, at), home);
    const text = readFileSync(file, "utf8");
    // The fence before the rename (or the removal) renews the lock: as it opens the lock file,
    // another process whose clock is past the lock's TTL takes it over.
    let taker;
    const racing = {
      ...nodeFs,
      openSync: (name, flags, mode) => {
        if (name === `${file}.lock` && (flags & nodeFs.constants.O_RDWR) === nodeFs.constants.O_RDWR && !taker) {
          taker = acquireLock(`${file}.lock`, { now: () => Date.now() + HISTORY_LOCK_TTL_MS + 1000, pid: process.ppid });
        }
        return nodeFs.openSync(name, flags, mode);
      },
    };
    assert.throws(() => purgeHistory("dev", home, before, { lock: { fs: racing } }), LockLostError);
    assert.equal(readFileSync(file, "utf8"), text, "the file is as it was");
    assert.deepEqual(
      readdirSync(path.dirname(file)).filter((name) => name.includes(".tmp-")),
      [],
      "no temporary file is left",
    );
    assert.equal(taker.held(), true, "the purge that lost the lock left the new holder's lock alone");
    taker.release();
  }
});

test("writers that arrive during the one-time scrub wait for it: no line is lost", async () => {
  const home = tempDir("ai4snow-hscrub-");
  const file = historyFile("dev", home);
  mkdirSync(path.dirname(file), { recursive: true });
  const finished = (i) => ({
    v: 2,
    kind: "finished",
    id: `old${i}`,
    at: "2026-01-01T00:00:00.000Z",
    outcome: { ok: true },
    result: { returned: true, shape: { [EMAIL]: "number" }, bytes: 9, sha256: sha256(`${i}`), value: { [EMAIL]: i } },
  });
  writeFileSync(file, `${Array.from({ length: 5000 }, (_, i) => JSON.stringify(finished(i))).join("\n")}\n`);
  const module = new URL("../build/history.js", import.meta.url).href;
  const base = started("x", "2026-01-02T00:00:00.000Z");
  const writer = (n) =>
    new Promise((resolve, reject) => {
      const code = `const { appendHistory } = await import(${JSON.stringify(module)});
for (let i = 0; i < 25; i++) appendHistory("dev", { ...${JSON.stringify(base)}, id: "w${n}-" + i }, ${JSON.stringify(home)});`;
      const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "ignore", "pipe"] });
      let stderr = "";
      child.stderr.on("data", (chunk) => (stderr += chunk));
      child.on("error", reject);
      child.on("exit", (status) => (status === 0 ? resolve() : reject(new Error(`writer ${n} exited ${status}: ${stderr}`))));
    });
  await Promise.all([0, 1, 2, 3].map(writer));
  const after = lines(file);
  assert.equal(after[0].kind, "scrubbed");
  assert.equal(after.filter((line) => line.kind === "scrubbed").length, 1);
  assert.deepEqual(
    after.filter((line) => line.kind === "finished").map((line) => line.id),
    Array.from({ length: 5000 }, (_, i) => `old${i}`),
  );
  assert.ok(after.every((line) => line.kind !== "finished" || !("value" in line.result || "sha256" in line.result)));
  assert.deepEqual(
    after
      .filter((line) => line.kind === "started")
      .map((line) => line.id)
      .sort(),
    [0, 1, 2, 3].flatMap((n) => Array.from({ length: 25 }, (_, i) => `w${n}-${i}`)).sort(),
  );
});
