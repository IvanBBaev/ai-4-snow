// B-312 / KNW-17: every run's meta marker reports the live identity (build tag, instance_name,
// instance_id); the CLI compares it with the knowledge, sets kb.stale, keeps live.json and
// STALE.md in the instance's knowledge folder, and never sends an extra request for it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { LIVE_FILE, STALE_FILE } from "../../build/knowledge/identity.js";
import { knowledgeDir, writeKnowledge } from "../../build/knowledge/store.js";
import { dataDir, FIXED_NOW, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptOutput, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { plausible } from "../support/knowledge.mjs";
import { tempDir } from "../support/tmp.mjs";

const DAY = 86_400_000;
const BUILD = "glide-xanadu-07-02-2024__patch1-09-25-2024";
const info = {
  instanceName: "dev1",
  instanceId: "id-1",
  build: BUILD,
  war: "",
  timeZone: "UTC",
  dateFormat: "",
  timeFormat: "",
  dictCount: 2,
  dictUpdated: "",
  domainSeparated: false,
  sessionDomain: "",
};
const knowledge = plausible({
  info,
  warnings: [],
  datasets: {
    tables: [["t1", "incident", "Incident", "", "global", "0"]],
    fields: [["incident", "number", "Number", "string", "", "40", "0", "0", "1", "1", "global"]],
  },
});

/** No SN_DATA_CLASS, so confidential, with a valid authorisation record (B-230). */
const CONFIDENTIAL = { dataClass: "none", auth: {} };

function setup() {
  const env = testEnv();
  writeInstance(env, "dev", CONFIDENTIAL);
  const buildId = writeKnowledge("dev", "dev1.service-now.com", knowledge, 1, dataDir(env), { now: () => new Date(FIXED_NOW - DAY) }).buildId;
  const script = path.join(tempDir("ai4snow-live-"), "q.js");
  writeFileSync(script, "return 1;");
  const root = knowledgeDir("dev", dataDir(env));
  return { env, script, buildId, root };
}

/** A fake instance whose meta marker reports `live` (build, instanceName, instanceId). */
const instance = (live) => fakeFetch(scriptsBackground(scriptOutput((m) => [`${m.result}1`, `${m.meta}${JSON.stringify({ capture: {}, ...live })}`])));
const SAME = { build: BUILD, instanceName: "dev1", instanceId: "id-1" };

test("a run whose marker matches the knowledge: kb.stale false, live.json written, no STALE.md, no extra request", async () => {
  const { env, script, buildId, root } = setup();
  const fake = instance(SAME);
  const { exit, json } = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: fake.fetchImpl });
  assert.equal(exit, 0);
  assert.equal(fake.calls.length, 4);
  assert.deepEqual(json.kb, { build_id: buildId, stale: false });
  assert.deepEqual(json.live, { instanceName: "dev1", instanceId: "id-1" });
  assert.equal(json.warnings, undefined);
  const live = JSON.parse(readFileSync(path.join(root, LIVE_FILE), "utf8"));
  assert.deepEqual(live, {
    format: 1,
    at: new Date(FIXED_NOW).toISOString(),
    host: "dev1.service-now.com",
    build: BUILD,
    instanceName: "dev1",
    instanceId: "id-1",
  });
  assert.equal(existsSync(path.join(root, STALE_FILE)), false);
});

test("a simulated clone (instance_id changed): stale identity, a credentials warning, kb exits 64 until a rebuild", async () => {
  const { env, script, buildId, root } = setup();
  const run = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: instance({ ...SAME, instanceId: "id-2" }).fetchImpl });
  assert.equal(run.exit, 0);
  assert.equal(run.json.kb.stale.reason, "identity");
  assert.match(run.json.kb.stale.detail, /instance_id id-2 .*taken from instance_name "dev1", instance_id id-1: a clone or reset is suspected/);
  assert.match(run.json.warnings.join("\n"), /clone or reset suspected.*re-check the profile's credentials and data class/);
  const stale = readFileSync(path.join(root, STALE_FILE), "utf8");
  assert.match(stale, new RegExp(`^\\[ai4snow\\] instance=dev1 host=dev1\\.service-now\\.com build=${buildId} stale=identity$`, "m"));

  const table = await runCli(["kb", "table", "incident", "-i", "dev"], { env });
  assert.equal(table.exit, 64);
  assert.equal(table.json.failure, "knowledge");
  assert.match(table.json.message, /no longer matches the instance/);
  const status = await runCli(["kb", "status", "-i", "dev"], { env });
  assert.equal(status.exit, 0);
  assert.equal(status.json.kb.stale.reason, "identity");
  assert.match(status.json.hints[0], /ai-4-snow discover -i dev/);
  const fake = instance(SAME);
  const pinned = await runCli(["run", script, "-i", "dev", "--kb", buildId], { env, fetchImpl: fake.fetchImpl });
  assert.equal(pinned.exit, 64);
  assert.match(pinned.json.message, /no longer matches instance "dev".*Nothing was sent/);
  assert.equal(fake.calls.length, 0);
  for (const out of [run, table, status, pinned]) assert.ok(!`${out.stdout}${out.stderr}`.includes("--allow-protected"));

  // A rebuild (discover) publishes a fresh build: STALE.md goes, kb works again.
  writeKnowledge("dev", "dev1.service-now.com", plausible({ ...knowledge, info: { ...info, instanceId: "id-2" } }), 1, dataDir(env), {
    now: () => new Date(FIXED_NOW + 60_000),
  });
  assert.equal(existsSync(path.join(root, STALE_FILE)), false);
  const after = await runCli(["kb", "table", "incident", "-i", "dev"], { env, now: () => FIXED_NOW + 120_000 });
  assert.equal(after.exit, 0);
  assert.match(after.stdout.split("\n")[0], / stale=no profile=dev domains=session class=confidential role=undeclared$/);
});

test("a build change: stale build, the tag says so with what to do, STALE.md appears and goes when the build matches again", async () => {
  const { env, script, root } = setup();
  const upgraded = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: instance({ ...SAME, build: "glide-yokohama-12-18-2024__patch0" }).fetchImpl });
  assert.equal(upgraded.exit, 0);
  assert.deepEqual(upgraded.json.kb.stale.reason, "build");
  assert.equal(upgraded.json.warnings, undefined);
  assert.match(readFileSync(path.join(root, STALE_FILE), "utf8"), / stale=build$/m);
  const table = await runCli(["kb", "table", "incident", "-i", "dev"], { env });
  assert.equal(table.exit, 0);
  const [tag, advice] = table.stdout.split("\n");
  assert.match(tag, / stale=build profile=dev domains=session class=confidential role=undeclared$/);
  assert.match(advice, /^\[ai4snow\] the instance build changed .*verify critical fields live.*ai-4-snow discover -i dev$/);
  assert.equal((await runCli(["kb", "status", "-i", "dev"], { env })).json.kb.stale.reason, "build");

  const back = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: instance(SAME).fetchImpl, now: () => FIXED_NOW + 1000 });
  assert.equal(back.json.kb.stale, false);
  assert.equal(existsSync(path.join(root, STALE_FILE)), false);
});

test("a run without a marker (e.g. --raw) judges by the last live.json and leaves it alone", async () => {
  const { env, script, root } = setup();
  await runCli(["run", script, "-i", "dev"], { env, fetchImpl: instance({ ...SAME, instanceId: "id-2" }).fetchImpl });
  const before = readFileSync(path.join(root, LIVE_FILE), "utf8");
  const { exit, json } = await runCli(["run", script, "-i", "dev"], {
    env,
    fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl,
    now: () => FIXED_NOW + 1000,
  });
  assert.equal(exit, 0);
  assert.equal(json.kb.stale.reason, "identity");
  assert.equal(readFileSync(path.join(root, LIVE_FILE), "utf8"), before);
});

test("FIX-020: a clone recorded for host A outlives a run against host B; pointed back to A, kb status still says identity", async () => {
  const { env, script, root } = setup();
  const clone = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: instance({ ...SAME, instanceId: "id-2" }).fetchImpl });
  assert.equal(clone.json.kb.stale.reason, "identity");
  const stale = readFileSync(path.join(root, STALE_FILE), "utf8");
  // The profile now points to host B, another instance.
  writeInstance(env, "dev", { ...CONFIDENTIAL, host: "dev2.service-now.com" });
  const other = await runCli(["run", script, "-i", "dev"], {
    env,
    fetchImpl: instance({ build: BUILD, instanceName: "dev2", instanceId: "id-9" }).fetchImpl,
    now: () => FIXED_NOW + 1000,
  });
  assert.equal(other.exit, 0, other.stdout);
  assert.equal(readFileSync(path.join(root, STALE_FILE), "utf8"), stale, "the run against B leaves A's STALE.md");
  // Back to host A: the recorded clone is still in sight.
  writeInstance(env, "dev", CONFIDENTIAL);
  const status = await runCli(["kb", "status", "-i", "dev"], { env, now: () => FIXED_NOW + 2000 });
  assert.equal(status.exit, 0);
  assert.equal(status.json.kb.stale.reason, "identity");
  assert.match(status.json.kb.stale.detail, /instance_id id-2 .*a clone or reset is suspected/);
  assert.equal((await runCli(["kb", "table", "incident", "-i", "dev"], { env })).exit, 64, "kb still refuses to serve it");
});

test("FIX-020: runs against host B, with or without a marker, never relabel or clear A's STALE.md; a matching run on A clears it", async () => {
  const { env, script, root } = setup();
  await runCli(["run", script, "-i", "dev"], { env, fetchImpl: instance({ ...SAME, instanceId: "id-2" }).fetchImpl });
  const stale = readFileSync(path.join(root, STALE_FILE), "utf8");
  assert.match(stale, /^\[ai4snow\] instance=dev1 host=dev1\.service-now\.com /m);
  writeInstance(env, "dev", { ...CONFIDENTIAL, host: "dev2.service-now.com" });
  // No marker (as with --raw): judged by A's stored record, which still names A.
  const raw = await runCli(["run", script, "-i", "dev"], {
    env,
    fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl,
    now: () => FIXED_NOW + 1000,
  });
  assert.equal(raw.exit, 0, raw.stdout);
  assert.equal(readFileSync(path.join(root, STALE_FILE), "utf8"), stale);
  // B's marker: the run's kb.stale judges A's build by A's record, B's record joining live.json.
  const marked = await runCli(["run", script, "-i", "dev"], {
    env,
    fetchImpl: instance({ build: BUILD, instanceName: "dev2", instanceId: "id-9" }).fetchImpl,
    now: () => FIXED_NOW + 2000,
  });
  assert.equal(marked.json.kb.stale.reason, "identity");
  assert.equal(readFileSync(path.join(root, STALE_FILE), "utf8"), stale);
  // Back to A: a run whose marker matches the build again clears it.
  writeInstance(env, "dev", CONFIDENTIAL);
  const back = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: instance(SAME).fetchImpl, now: () => FIXED_NOW + 3000 });
  assert.equal(back.json.kb.stale, false);
  assert.equal(existsSync(path.join(root, STALE_FILE)), false);
});

test("FIX-020: a STALE.md about host A left by a publish of host B's build goes at the first run that finds B's build current", async () => {
  const { env, script, root } = setup();
  await runCli(["run", script, "-i", "dev"], { env, fetchImpl: instance({ ...SAME, instanceId: "id-2" }).fetchImpl });
  const stale = readFileSync(path.join(root, STALE_FILE), "utf8");
  // The profile points to host B and B's build is published; the old STALE.md stays, as when an open handle kept it.
  writeInstance(env, "dev", { ...CONFIDENTIAL, host: "dev2.service-now.com" });
  const other = { instanceName: "dev2", instanceId: "id-9" };
  writeKnowledge("dev", "dev2.service-now.com", plausible({ ...knowledge, info: { ...info, ...other } }), 1, dataDir(env), {
    now: () => new Date(FIXED_NOW - DAY / 2),
  });
  writeFileSync(path.join(root, STALE_FILE), stale);
  const current = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: instance({ build: BUILD, ...other }).fetchImpl, now: () => FIXED_NOW + 1000 });
  assert.equal(current.json.kb.stale, false);
  assert.equal(existsSync(path.join(root, STALE_FILE)), false);
});

test("age alone never makes knowledge stale; kb status reports it as ageDays (OD-16)", async () => {
  const { env } = setup();
  const later = () => FIXED_NOW + 400 * DAY;
  const status = await runCli(["kb", "status", "-i", "dev"], { env, now: later });
  assert.equal(status.json.kb.stale, false);
  assert.ok(status.json.ageDays >= 400);
  assert.match(
    (await runCli(["kb", "search", "incident", "-i", "dev"], { env, now: later })).stdout.split("\n")[0],
    / stale=no profile=dev domains=session class=confidential role=undeclared$/,
  );
});

test("a knowledge marker that cannot be written is a warning, never the outcome", async () => {
  const { env, script, root } = setup();
  mkdirSync(path.join(root, LIVE_FILE, "blocked"), { recursive: true });
  const { exit, json } = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: instance(SAME).fetchImpl });
  assert.equal(exit, 0);
  assert.equal(json.kb.stale, false);
  assert.match(json.warnings.join("\n"), /^knowledge marker not written: /m);
});

test("no knowledge: the run carries knowledge.missing and no kb object, and keeps only the live marker (FIX-139)", async () => {
  const env = testEnv();
  writeInstance(env, "dev", CONFIDENTIAL);
  const script = path.join(tempDir("ai4snow-live-"), "q.js");
  writeFileSync(script, "return 1;");
  const { json } = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: instance(SAME).fetchImpl });
  assert.equal(json.knowledge.status, "missing");
  assert.equal(json.kb, undefined);
  const root = knowledgeDir("dev", dataDir(env));
  // The lock's own claims and marks (FIX-195) stay beside it.
  assert.deepEqual(
    readdirSync(root).filter((name) => !name.startsWith(`${LIVE_FILE}.lock`)),
    [LIVE_FILE],
  );
});
