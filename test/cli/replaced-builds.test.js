// FIX-032 (OD-62, E2-Q1): a build that a publish replaced and that an older masking version masked
// is deleted, and recorded in deleted-builds.json, by the first asking command once the current
// pointer is more than an hour old, for every instance whose knowledge lock is free. `kb`, `check`,
// `doctor` and the other auto-approved commands never delete it (R-09); `doctor` counts it. The
// clock is the CLI's fake one: the pointer's age is set against it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { acquireLock, claimFile, markFile, processAlive } from "../../build/lock.js";
import { MASK_VERSION } from "../../build/mask/index.js";
import { BUILDS_DIR, CURRENT_FILE, knowledgeDir, lockFile, writeKnowledge } from "../../build/knowledge/store.js";
import { dataDir, FIXED_NOW, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { plausible } from "../support/knowledge.mjs";
import { tempDir } from "../support/tmp.mjs";

const MINUTE = 60_000;
const LOGIN_PAGE = { body: '<form action="login.do"><input name="user_password"></form>' };

const knowledge = (build) =>
  plausible({
    info: {
      instanceName: "x",
      instanceId: "",
      build,
      war: "",
      timeZone: "UTC",
      dateFormat: "",
      timeFormat: "",
      dictCount: -1,
      dictUpdated: "",
      domainSeparated: false,
      sessionDomain: "",
    },
    warnings: [],
    datasets: {
      tables: [["t1", "incident", "Incident", "", "global", "0"]],
      fields: [["incident", "number", "Number", "string", "", "40", "0", "0", "1", "1", "global"]],
    },
  });

/** An env with these instances, a script, a working folder and a home of its own (doctor reads the user's skill folders). */
function setup(...names) {
  const home = tempDir("ai4snow-home-");
  const env = testEnv({ HOME: home, USERPROFILE: home });
  for (const name of names) writeInstance(env, name);
  const script = path.join(tempDir("ai4snow-script-"), "q.js");
  writeFileSync(script, "return 1;");
  return { env, script, cwd: tempDir("ai4snow-cwd-") };
}

const root = (env, name) => knowledgeDir(name, dataDir(env));

/** Sets the age of the current pointer by the CLI's fake clock: the time since the publish. */
function pointerAge(env, name, minutes) {
  const at = new Date(FIXED_NOW - minutes * MINUTE);
  utimesSync(path.join(root(env, name), CURRENT_FILE), at, at);
}

/**
 * Two builds of `name`: the older one masked as before B-250 recorded a version (masking 1, the
 * pre-fix build), then replaced by a publish, which keeps it as the build before. The pointer is
 * `minutes` old.
 */
function replaced(env, name, minutes) {
  const home = dataDir(env);
  const older = writeKnowledge(name, `${name}1.service-now.com`, knowledge("glide-old"), 1, home).buildId;
  const meta = path.join(root(env, name), BUILDS_DIR, older, "meta.json");
  const { masking: _masking, ...unstamped } = JSON.parse(readFileSync(meta, "utf8"));
  writeFileSync(meta, JSON.stringify(unstamped));
  const current = writeKnowledge(name, `${name}1.service-now.com`, knowledge("glide-new"), 1, home).buildId;
  pointerAge(env, name, minutes);
  return { older, current };
}

const builds = (env, name) => readdirSync(path.join(root(env, name), BUILDS_DIR)).sort();
const recorded = (env, name) => {
  const file = path.join(root(env, name), "deleted-builds.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
};
/** The entry an asking command records, at the fake clock's time. */
const entry = (id) => ({ id, reason: "older-masked", masking: 1, at: new Date(FIXED_NOW).toISOString() });
const instance = () => fakeFetch(scriptsBackground(scriptResult(1)));

/** The pid of a process that has already exited. */
function deadPid() {
  const { pid } = spawnSync(process.execPath, ["-e", ""]);
  assert.equal(processAlive(pid), false);
  return pid;
}

test("at 59 minutes the replaced build of an older masking stays; at 61 the first run deletes and records it, and run --kb of it names the masking", async () => {
  const { env, script } = setup("dev");
  const { older, current } = replaced(env, "dev", 59);
  const fake = instance();
  const run = (...flags) => runCli(["run", script, "-i", "dev", ...flags], { env, fetchImpl: fake.fetchImpl });
  assert.equal((await run()).exit, 0);
  assert.deepEqual(builds(env, "dev"), [older, current].sort(), "masking on read covers it for the hour");
  assert.deepEqual(recorded(env, "dev"), []);

  pointerAge(env, "dev", 61);
  assert.equal((await run()).exit, 0);
  assert.deepEqual(builds(env, "dev"), [current]);
  assert.deepEqual(recorded(env, "dev"), [entry(older)]);
  const sent = fake.calls.length;
  const pinned = await run("--kb", older);
  assert.deepEqual([pinned.exit, pinned.json.failure], [64, "knowledge"]);
  assert.equal(
    pinned.json.message,
    `knowledge build ${older} of instance "dev" was deleted because an older version of the masking masked it (masking 1, now ${MASK_VERSION}). Nothing was sent: look the schema up in the current build and pass --kb ${current}`,
  );
  assert.equal(fake.calls.length, sent, "nothing was sent");
});

test("kb, check, doctor and the other commands that do not ask never delete a due replaced build or touch a stale lock; doctor counts it; an asking command takes the lock over with a warning", async () => {
  const { env, script, cwd } = setup("dev");
  const { older, current } = replaced(env, "dev", 59);
  const knowledgeCheck = async () => {
    const { json } = await runCli(["doctor", "-i", "dev"], { env, cwd: () => cwd });
    return json.checks.find((check) => check.check === "knowledge" && check.instance === "dev");
  };
  const waiting = await knowledgeCheck();
  assert.equal(waiting.status, "ok");
  assert.match(
    waiting.detail,
    new RegExp(
      `^build ${current}, discovered .*; 1 replaced build of an older masking version waits for deletion by the first command that asks \\(run, probe, discover\\) after ${new Date(FIXED_NOW + MINUTE).toISOString()}$`,
    ),
  );

  pointerAge(env, "dev", 61);
  // A discover that died on this host while it held the lock, long expired, made as B-022's tests make one:
  // its claim and its lock file stay, and any command that took the lock would take it over at once.
  const lock = lockFile("dev", dataDir(env));
  const { info: holder } = acquireLock(lock, { pid: deadPid(), now: () => Date.parse("2000-01-01T00:00:00.000Z") });
  const beside = () => readdirSync(path.dirname(lock)).filter((name) => name.startsWith(path.basename(lock)));
  const planted = { bytes: readFileSync(lock), beside: beside().sort() };
  const others = [
    ["kb", "status", "-i", "dev"],
    ["kb", "path", "-i", "dev"],
    ["kb", "table", "incident", "-i", "dev"],
    ["kb", "field", "incident.number", "-i", "dev"],
    ["kb", "find", "incident", "-i", "dev"],
    ["kb", "grep", "number", "-i", "dev"],
    ["kb", "page", "index", "-i", "dev"],
    ["kb", "pages", "build", "-i", "dev"],
    ["check", script, "-i", "dev"],
    ["doctor"],
    ["doctor", "-i", "dev"],
    ["doctor", "-i", "dev", "--online"],
    ["instances"],
    ["guide"],
    ["history", "list", "-i", "dev"],
    ["agent", "install", "--dry-run"],
    ["run", "--help"],
  ];
  for (const argv of others) {
    const { exit } = await runCli(argv, { env, cwd: () => cwd, fetchImpl: fakeFetch(scriptsBackground(undefined)).fetchImpl });
    assert.equal(exit, 0, argv.join(" "));
    assert.deepEqual(builds(env, "dev"), [older, current].sort(), argv.join(" "));
    assert.ok(readFileSync(lock).equals(planted.bytes), `${argv.join(" ")} took no lock`);
    assert.deepEqual(beside().sort(), planted.beside, `${argv.join(" ")} claimed no epoch`);
  }
  assert.deepEqual(recorded(env, "dev"), []);
  const due = await knowledgeCheck();
  assert.equal(due.status, "ok");
  assert.match(due.detail, /; 1 replaced build of an older masking version is due for deletion by the next command that asks \(run, probe, discover\)$/);

  // An asking command takes the dead discover's lock over as the next epoch, says so as a discover does, deletes and releases it.
  const asked = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: instance().fetchImpl });
  assert.equal(asked.exit, 0);
  assert.ok(
    asked.stderr
      .split("\n")
      .includes(`ai-4-snow: warning: took over a stale lock of "dev" started ${holder.startedAt} (process ${holder.pid} on ${holder.host})`),
    asked.stderr,
  );
  assert.deepEqual(builds(env, "dev"), [current]);
  assert.deepEqual(recorded(env, "dev"), [entry(older)]);
  assert.equal(existsSync(lock), false, "the lock is released");
  assert.ok(
    existsSync(claimFile(lock, holder.epoch + 1)) && existsSync(markFile(lock, holder.epoch + 1)),
    "the take-over claimed the next epoch and marked it done",
  );
});

test("each asking command deletes a due replaced build: run, probe, discover and a person's command", async () => {
  const asking = [
    { argv: (script) => ["run", script, "-i", "dev"] },
    { argv: () => ["probe", "-i", "dev"] },
    // A discover deletes the replaced builds before it signs in, also when the sign-in then fails.
    {
      argv: () => ["discover", "-i", "dev"],
      answers: scriptsBackground(undefined, { "POST login.do": LOGIN_PAGE, "GET sys.scripts.do": LOGIN_PAGE }),
      exit: 2,
    },
    { argv: () => ["add", "qa", "--host", "qa1", "--user", "admin"] },
    { argv: () => ["use", "dev"] },
    { argv: () => ["migrate"] },
    { argv: () => ["history", "purge", "-i", "dev"], stdinIsTTY: true },
  ];
  for (const { argv, answers = scriptsBackground(scriptResult(1)), stdinIsTTY = false, exit = 0 } of asking) {
    const { env, script, cwd } = setup("dev");
    const { older, current } = replaced(env, "dev", 61);
    const args = argv(script);
    assert.equal((await runCli(args, { env, cwd: () => cwd, fetchImpl: fakeFetch(answers).fetchImpl, stdinIsTTY })).exit, exit, args.join(" "));
    assert.deepEqual(builds(env, "dev"), [current], args.join(" "));
    assert.deepEqual(recorded(env, "dev"), [entry(older)], args.join(" "));
  }
});

test("an asking command handles every instance with a due build; one whose knowledge lock is held is skipped, and a later asking command handles it", async () => {
  const { env, script } = setup("a", "b", "c");
  const built = Object.fromEntries(["a", "b", "c"].map((name) => [name, replaced(env, name, 61)]));
  // A discover of c holds its knowledge lock.
  const held = acquireLock(lockFile("c", dataDir(env)));
  try {
    assert.equal((await runCli(["run", script, "-i", "a"], { env, fetchImpl: instance().fetchImpl })).exit, 0);
    for (const name of ["a", "b"]) {
      assert.deepEqual(builds(env, name), [built[name].current], name);
      assert.deepEqual(recorded(env, name), [entry(built[name].older)], name);
    }
    assert.deepEqual(builds(env, "c"), [built.c.older, built.c.current].sort(), "c's lock is held: skipped");
    assert.deepEqual(recorded(env, "c"), []);
  } finally {
    held.release();
  }
  assert.equal((await runCli(["probe", "-i", "a"], { env, fetchImpl: fakeFetch(scriptsBackground(undefined)).fetchImpl })).exit, 0);
  assert.deepEqual(builds(env, "c"), [built.c.current]);
  assert.deepEqual(recorded(env, "c"), [entry(built.c.older)]);
  assert.equal(existsSync(lockFile("c", dataDir(env))), false, "the lock is released");
});
