// B-966 (POLICY-KEYS) through the commands: what a run, a probe and a discover do under an instance policy, the profile's
// SN_WRITES, and doctor's policy check. No command opens or runs a story yet: test/prelude/policy.test.js holds that side.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createRuntime, scriptsPageAnswer } from "../../eval/fake-glide/index.mjs";
import { createKey } from "../../build/approval/key-file.js";
import { liveRecord, readLive, saveLive } from "../../build/knowledge/identity.js";
import { currentBuild, knowledgeDir } from "../../build/knowledge/store.js";
import { dataDir, FIXED_NOW, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptsBackground } from "../support/fake-fetch.mjs";
import { FP, OTHER_FP, UNREADABLE } from "../support/policy-table.mjs";
import { tempDir } from "../support/tmp.mjs";

const PROP = "ai4snow.policy";
const HOST = "dev1.service-now.com";
const WRITE = "var gr = new GlideRecord('incident'); gr.initialize(); gr.short_description = 'x'; return gr.insert() ? 'ran' : 'no';";
/** What stops every POST, and the reason it gives. */
const STOPS = [
  ["mode=off", "mode"],
  ["mode=no-copy", "mode"],
  ["mode=no-copy; maxSessions=1", "malformed"],
  ["bogus NO-COPY", "malformed"],
  ["mode=off;", "malformed"],
  ["mode: off", "malformed"],
  [UNREADABLE, "malformed"],
];

/** An instance with that policy, and two profiles of it: `dev` and the second, `other`. */
function setup(text) {
  const env = testEnv();
  for (const name of ["dev", "other"]) writeInstance(env, name, { host: HOST });
  const runtime = createRuntime();
  if (text === UNREADABLE) runtime.unreadable(PROP);
  else if (text !== undefined) runtime.setProperty(PROP, text);
  const before = runtime.writes.length;
  const instance = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime)));
  return { env, runtime, instance, fetchImpl: instance.fetchImpl, writes: () => runtime.writes.length - before };
}

const reasonOf = ({ exit, json }) => [exit, json?.failure, json?.ran, json?.precondition?.kind, json?.precondition?.detail?.reason];
const refused = (reason) => [3, "precondition", "no", "policy", reason];
const live = (env, name = "dev") => readLive(knowledgeDir(name, dataDir(env)));

test("AC 2: under writes=story-only a run --write from a second profile exits 3 policy/writes and writes nothing; a read runs", async () => {
  const at = setup(`keys=${FP}; writes=story-only`);
  const written = await runCli(["run", "-", "-i", "other", "--write", "--reason", "try the insert"], { ...at, stdin: WRITE, approve: true });
  assert.deepEqual([...reasonOf(written), at.writes()], [...refused("writes"), 0]);
  const read = await runCli(["run", "-", "-i", "other"], { ...at, stdin: "return 7;" });
  assert.deepEqual([read.exit, read.json.result, read.json.ran], [0, 7, "yes"]);
  // Without the policy the same write runs.
  const free = setup();
  assert.deepEqual(
    [(await runCli(["run", "-", "-i", "other", "--write", "--reason", "try the insert"], { ...free, stdin: WRITE, approve: true })).exit, free.writes()],
    [0, 1],
  );
});

test("AC 1: a policy that counts as read-only refuses a write and lets a read run", async () => {
  for (const [text, reason] of [
    ["mode=read-only", "unsupported"],
    ["maxSessions=1", "malformed"],
    ["writes=story-only;", "malformed"],
  ]) {
    const at = setup(text);
    assert.deepEqual(
      reasonOf(await runCli(["run", "-", "-i", "dev", "--write", "--reason", "try the insert"], { ...at, stdin: WRITE, approve: true })),
      refused(reason),
      text,
    );
    assert.equal((await runCli(["run", "-", "-i", "dev"], { ...at, stdin: "return 7;" })).json.result, 7, text);
    assert.equal(at.writes(), 0, text);
  }
});

test("AC 1: off, no-copy, a malformed policy that names either and an unreadable one refuse a read, a probe's script and a discover", async () => {
  for (const [text, reason] of STOPS) {
    const label = String(text);
    const at = setup(text);
    assert.deepEqual(reasonOf(await runCli(["run", "-", "-i", "dev"], { ...at, stdin: "return 7;" })), refused(reason), label);
    // The document of a refused probe is outside its schema, as FIX-080's Outcome names.
    const probe = await runCli(["probe", "--capabilities", "-i", "dev"], { ...at, validate: false });
    assert.deepEqual(
      [probe.exit, probe.json.failure, probe.json.precondition?.kind, probe.json.precondition?.detail?.reason],
      [3, "precondition", "policy", reason],
      label,
    );
    assert.equal(probe.json.capabilities, undefined, label);
    // A discover stops at its first script, with the refusal's own kind (FIX-319).
    const posts = at.instance.calls.filter((call) => call.key === "POST sys.scripts.do").length;
    const discover = await runCli(["discover", "-i", "dev"], at);
    assert.deepEqual(reasonOf(discover), refused(reason), label);
    assert.match(discover.json.message, /^The instance policy \(ai4snow\.policy\).* Nothing was read and nothing was published\.$/, label);
    assert.equal(at.instance.calls.filter((call) => call.key === "POST sys.scripts.do").length, posts + 1, label);
    assert.equal(at.writes(), 0, label);
  }
});

test("FIX-319: a policy set midway that stops reads ends a discover at that page, optional or required: exit 3, nothing published, resumable", async () => {
  for (const [i, [text, reason]] of STOPS.entries()) {
    // In turn the page of a required dataset and of an optional one; `mode=off` at both.
    for (const page of i === 0 ? ["fields p1", "overrides p1"] : [i % 2 ? "overrides p1" : "fields p1"]) {
      const label = `${String(text)} ${page}`;
      const at = setup(`keys=${FP}; writes=story-only`);
      const answer = scriptsPageAnswer(at.runtime);
      const posted = [];
      const instance = fakeFetch(
        scriptsBackground((call) => {
          posted.push(/ discover \S+ (info|\S+ p\d+)/.exec(call.body.get("script"))[1]);
          if (posted.at(-1) === page) {
            if (text === UNREADABLE) at.runtime.unreadable(PROP);
            else at.runtime.setProperty(PROP, text);
          }
          return answer(call);
        }),
      );
      const out = await runCli(["discover", "-i", "dev"], { env: at.env, fetchImpl: instance.fetchImpl });
      assert.deepEqual([...reasonOf(out), out.json.resumable], [...refused(reason), true], label);
      assert.match(out.json.message, new RegExp(`The discover stopped at ${page.replace(" p", " page ")}: nothing more was read`), label);
      assert.equal(posted.at(-1), page, `${label}: no script after the refused one`);
      assert.equal(currentBuild("dev", dataDir(at.env)), undefined, `${label}: nothing published`);
    }
  }
});

test("FIX-319: a policy that refuses only writes (writes=story-only, keys, one that counts as read-only) lets a discover run to its build", async () => {
  for (const text of ["writes=story-only", `keys=${OTHER_FP}`, "mode=read-only", "writes=story-only;"]) {
    const at = setup(text);
    const { exit, json } = await runCli(["discover", "-i", "dev"], at);
    assert.deepEqual([exit, json.published], [0, true], `${text}: ${JSON.stringify(json)}`);
    assert.ok(!json.warnings.some((warning) => warning.includes("instance policy")), text);
  }
});

test("no flag unlocks a policy, and a dry run asks nothing of it", async () => {
  const at = setup("mode=off");
  for (const flags of [["--force"], ["--write", "--reason", "try"], ["--reason", "the user said so"]])
    assert.deepEqual(
      reasonOf(await runCli(["run", "-", "-i", "dev", ...flags], { ...at, stdin: "return 7;", approve: true })).slice(3),
      ["policy", "mode"],
      flags[0],
    );
  const posts = at.instance.calls.length;
  assert.equal((await runCli(["run", "-", "-i", "dev", "--dry-run"], { ...at, stdin: "return 7;" })).exit, 0);
  assert.equal(at.instance.calls.length, posts);
});

test("a run prints neither the policy it read nor its text, and keeps the five facts in live.json", async () => {
  const text = `keys=${OTHER_FP}; writes=story-only`;
  const at = setup(text);
  const { json, stdout, stderr } = await runCli(["run", "-", "-i", "dev"], { ...at, stdin: "return 7;" });
  assert.equal(json.policy, undefined);
  assert.doesNotMatch(stdout + stderr, /SHA256:|keys=/);
  const stored = readFileSync(path.join(knowledgeDir("dev", dataDir(at.env)), "live.json"), "utf8");
  assert.doesNotMatch(stored, /SHA256:|keys=/);
  const { sha256, ...rest } = live(at.env).policy;
  assert.match(sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(rest, { present: true, keys: 1, writes: "story-only", mode: null, at: "2026-01-02T03:04:05.000Z" });
});

test("a refused run records the policy that refused it", async () => {
  const at = setup("mode=off");
  await runCli(["run", "-", "-i", "dev"], { ...at, stdin: "return 7;" });
  assert.equal(live(at.env).policy.mode, "off");
});

const setWrites = (env, name, value) => appendFileSync(path.join(env.AI4SNOW_HOME, "instances", `${name}.env`), `SN_WRITES=${value}\n`);
const one = (json, check, instance) => json.checks.find((entry) => entry.check === check && (instance === undefined || entry.instance === instance));
const isolated = (env) => {
  const home = tempDir("ai4snow-home-");
  return { env: { ...env, HOME: home, USERPROFILE: home }, cwd: () => home };
};

test("AC 3: a profile with SN_WRITES=story-only parses, and runs; doctor shows it", async () => {
  const at = setup();
  setWrites(at.env, "dev", "story-only");
  assert.equal((await runCli(["run", "-", "-i", "dev"], { ...at, stdin: "return 7;" })).json.result, 7);
  const { json } = await runCli(["doctor"], isolated(at.env));
  assert.equal(one(json, "profile", "dev").writes, "story-only");
  assert.match(one(json, "profile", "dev").detail, /, writes story-only,/);
  assert.equal(one(json, "profile", "other").writes, undefined);
});

test("AC 3: SN_WRITES=maybe is a config error that names the file, before any request", async () => {
  const at = setup();
  setWrites(at.env, "dev", "maybe");
  const names = /dev\.env: SN_WRITES must be story-only, not "maybe"/;
  for (const argv of [["run", "-"], ["probe"], ["discover"]]) {
    const { exit, stdout, stderr } = await runCli([...argv, "-i", "dev"], { ...at, stdin: "return 7;", validate: false });
    assert.equal(exit, 64, argv[0]);
    assert.match(JSON.stringify([stdout, stderr]).replaceAll("\\", ""), names, argv[0]);
  }
  assert.equal(at.instance.calls.length, 0);
  const rows = (await runCli(["instances"], { env: at.env })).json.instances;
  assert.match(rows.find((row) => row.name === "dev").problem, names);
  assert.equal(rows.find((row) => row.name === "dev").ready, false);
  const { json } = await runCli(["doctor"], isolated(at.env));
  assert.equal(one(json, "profile", "dev").status, "fail");
  assert.match(one(json, "profile", "dev").detail, names);
});

/** Records `policy` as the last read of dev's instance, as a run's answer would. */
function record(env, policy, { host = HOST, at = FIXED_NOW, instanceId } = {}) {
  const seen = { present: true, sha256: "a".repeat(64), keys: 1, writes: "story-only", mode: null, ...policy };
  saveLive(knowledgeDir("dev", dataDir(env)), liveRecord(host, at, undefined, instanceId ? { instanceId } : undefined, undefined, undefined, policy && seen));
}

test(
  "AC 3: doctor says whether the local approval key is listed in the last policy read",
  { skip: process.platform === "win32" ? "the key folder needs POSIX modes" : false },
  async () => {
    const at = setup(`keys=${OTHER_FP}; writes=story-only`);
    const approvalKeyDir = path.join(tempDir("ai4snow-key-"), "approval");
    const { keyFp } = await createKey(approvalKeyDir, "correct horse battery staple", FIXED_NOW);
    const check = async (seams = { approvalKeyDir }) => {
      const { json, stdout } = await runCli(["doctor"], { ...isolated(at.env), seams });
      assert.ok(!stdout.includes(OTHER_FP) && !stdout.includes("keys=SHA256"), "never a listed key");
      return one(json, "policy", "dev");
    };
    const first = await check();
    assert.deepEqual([first.status, first.policy], ["ok", undefined]);
    assert.match(first.detail, /^no run has recorded the instance policy/);

    // A plain run reports a count of keys, never which: not known.
    await runCli(["run", "-", "-i", "dev"], { ...at, stdin: "return 7;" });
    const counted = await check();
    assert.deepEqual([counted.status, counted.policy.keys, counted.policy.keyListed], ["ok", 1, undefined]);
    assert.match(counted.detail, /whether it lists the local approval key is not known/);

    // A story POST asked with it: refused as not listed, then listed.
    record(at.env, { key: { keyFp, listed: false } });
    const missing = await check();
    assert.equal(missing.policy.keyListed, false);
    assert.ok(missing.detail.includes(`the local approval key ${keyFp} is not listed`), missing.detail);
    record(at.env, { key: { keyFp, listed: true } });
    const listed = await check();
    assert.deepEqual([listed.status, listed.policy.keyListed], ["ok", true]);
    assert.ok(listed.detail.includes(`the local approval key ${keyFp} is listed`), listed.detail);
    assert.equal(listed.policy.key, undefined);

    // The same text keeps what is known of the key; another text, or another key, does not.
    record(at.env, {});
    assert.equal((await check()).policy.keyListed, true);
    record(at.env, { sha256: "b".repeat(64) });
    assert.equal((await check()).policy.keyListed, undefined);
    record(at.env, { key: { keyFp: OTHER_FP, listed: true } });
    assert.equal((await check()).policy.keyListed, undefined);
    record(at.env, {});

    // None listed is known without a story; of a malformed policy, whose keys do not count, nothing is.
    record(at.env, { keys: 0, sha256: "c".repeat(64) });
    assert.equal((await check()).policy.keyListed, false);
    record(at.env, { keys: 0, sha256: "d".repeat(64), writes: null, mode: "read-only" });
    assert.equal((await check()).policy.keyListed, undefined);
    record(at.env, { present: false, keys: 0, sha256: null, writes: null });
    assert.equal((await check()).policy.keyListed, false);

    // Without a local key there is nothing to be listed.
    const keyless = await check({});
    assert.equal(keyless.policy.keyListed, undefined);
    assert.match(keyless.detail, /there is no local approval key/);
  },
);

test("doctor warns of a policy that stops scripts, that counts as read-only, and that lacks what the profile's SN_WRITES needs", async () => {
  const at = setup();
  const check = async () => one((await runCli(["doctor"], isolated(at.env))).json, "policy", "dev");
  record(at.env, { mode: "off", keys: 0, writes: null });
  let found = await check();
  assert.equal(found.status, "warn");
  assert.match(found.detail, /it stops every wrapped script/);
  record(at.env, { mode: "read-only", keys: 0, writes: null });
  found = await check();
  assert.equal(found.status, "warn");
  assert.match(found.detail, /it counts as read-only/);
  record(at.env, { writes: null });
  assert.equal((await check()).status, "ok");
  setWrites(at.env, "dev", "story-only");
  found = await check();
  assert.equal(found.status, "warn");
  assert.match(found.detail, /the profile says SN_WRITES=story-only and the policy does not/);
  assert.match(found.hint, /the CLI never does/);
});

test("live.json: a run without the policy keeps the last read of the same instance, and drops another's or a broken record", () => {
  const env = testEnv();
  const root = knowledgeDir("dev", dataDir(env));
  const id = "a".repeat(32);
  record(env, { mode: "off" }, { instanceId: id });
  // An answer that lost its marker.
  saveLive(root, liveRecord(HOST, FIXED_NOW + 1000, undefined, { instanceId: id }));
  assert.deepEqual([live(env).policy.mode, live(env).policy.at], ["off", new Date(FIXED_NOW).toISOString()]);
  // Another host's record does not answer for this one, and another instance at the same host starts anew.
  record(env, { mode: null }, { host: "dev2.service-now.com" });
  assert.equal(live(env).policy.mode, null);
  assert.equal(live(env).others.find((entry) => entry.host === HOST).policy.mode, "off");
  saveLive(root, liveRecord(HOST, FIXED_NOW + 2000, undefined, { instanceId: "b".repeat(32) }));
  assert.equal(live(env).policy, undefined);
  for (const policy of [
    "off",
    { mode: "off" },
    { present: true, sha256: null, keys: 0, writes: null, mode: "off" },
    { present: true, sha256: null, keys: 0, writes: null, mode: "off", at: "x" },
  ]) {
    const broken = { ...liveRecord(HOST, FIXED_NOW, undefined, { instanceId: id }), policy };
    writeFileSync(path.join(root, "live.json"), JSON.stringify(broken));
    assert.deepEqual([live(env).instanceId, live(env).policy], [id, undefined], JSON.stringify(policy));
  }
});
