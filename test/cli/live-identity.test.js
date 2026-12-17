// B-312 / KNW-17: every run's meta marker reports the live identity (build tag, instance_name,
// instance_id); the CLI compares it with the knowledge, sets kb.stale, keeps live.json and
// STALE.md in the instance's knowledge folder, and never sends an extra request for it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DATASETS } from "../../build/knowledge/extract.js";
import { LIVE_FILE, LIVE_LOCK_FILE, readLive, STALE_FILE } from "../../build/knowledge/identity.js";
import { acquireLock } from "../../build/lock.js";
import { rawProductionRefusal } from "../../build/raw-gate.js";
import { knowledgeDir, writeKnowledge } from "../../build/knowledge/store.js";
import { dataDir, FIXED_NOW, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptOutput, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { bodyOf, keysetPage, pageRequest, plausible } from "../support/knowledge.mjs";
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

/**
 * FIX-221: a fake instance for discover, wrapped runs and raw runs. Every reading reports `state.identity`, a wrapped run
 * reads production `state.production` (none: unknown), `state.fail(file)` answers that dataset's pages with garbage, and `state.atPage` runs once,
 * on the next page request. Confidential already, so a clone raises no class and sweeps nothing: live.json stays.
 */
function readingSession({ realClock = false } = {}) {
  const env = testEnv();
  // A discover dates its build by the real clock: `realClock` dates the runs by it too, a millisecond apart, so a record can
  // be newer than a build, with an authorisation record that is valid then.
  const day = (offset) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
  const valid = { SN_AUTH_DATE: day(-30), SN_AUTH_CLEANUP_DATE: day(-29), SN_AUTH_EXPIRES: day(300) };
  writeInstance(env, "dev", realClock ? { ...CONFIDENTIAL, auth: valid } : CONFIDENTIAL);
  const script = path.join(tempDir("ai4snow-live-"), "print.js");
  writeFileSync(script, "gs.print('x');");
  const state = {
    identity: { instanceName: "dev1", instanceId: "id-1" },
    production: "false",
    datasets: knowledge.datasets,
    fail: () => false,
    atPage: undefined,
  };
  const fake = fakeFetch(
    scriptsBackground((call) => {
      const posted = call.body.get("script");
      // A raw script has no wrapper, so no markers come back.
      if (!posted.includes('"nonce":"')) return { body: "Script completed in scope global: script<PRE>*** Script: x<BR/></PRE>" };
      if (posted.includes("glide.sys.default.tz")) return scriptResult({ ...info, ...state.identity })(call);
      if (/var T = "/.test(bodyOf(posted))) {
        const atPage = state.atPage;
        state.atPage = undefined;
        atPage?.();
        const { file } = DATASETS.find((d) => d.table === pageRequest(posted).table);
        if (state.fail(file)) return scriptResult("not a page")(call);
        return scriptResult(keysetPage(state.datasets[file] ?? [], posted, { updated: "2026-11-01 10:00:00" }))(call);
      }
      const meta = { capture: {}, ...(state.production ? { production: state.production } : {}), build: BUILD, ...state.identity };
      return scriptOutput((m) => [`${m.result}1`, `${m.meta}${JSON.stringify(meta)}`])(call);
    }),
  );
  // Each call is later than the last, as live.json's newest read needs (FIX-195).
  let ticks = 0;
  let last = 0;
  // On the real clock: strictly increasing, and never ahead of it by more than the calls of one millisecond.
  const now = realClock ? () => (last = Math.max(Date.now(), last + 1)) : () => FIXED_NOW + (ticks += 1000);
  const cli = (...argv) => runCli([...argv, "-i", "dev"], { env, fetchImpl: fake.fetchImpl, validate: false, rawProduction: null, now });
  const posts = () => fake.log().filter((key) => key === "POST sys.scripts.do").length;
  const root = knowledgeDir("dev", dataDir(env));
  return {
    state,
    cli,
    root,
    script,
    wrapped: async () => assert.equal((await cli("run", script, "--no-history")).exit, 0),
    raw: async () => {
      const before = posts();
      const { exit, json } = await cli("run", script, "--raw", "--no-history");
      return [exit, json.precondition?.kind, posts() - before];
    },
    // What `--raw` would answer now, by the record it goes by.
    gate: () => rawProductionRefusal(readLive(root), "dev1.service-now.com", "dev")?.details?.precondition?.kind,
    publish: async () => {
      const { exit, json } = await cli("discover");
      assert.deepEqual([exit, json.published], [0, true], JSON.stringify(json));
      return json;
    },
    live: () => JSON.parse(readFileSync(path.join(root, LIVE_FILE), "utf8")),
  };
}
const CLONE = { instanceName: "dev1-clone", instanceId: "id-2" };

test("FIX-221: a discover that publishes a clone's build drops the false read before it at its info read, so --raw waits for a wrapped run there; the same instance keeps it", async () => {
  const { state, raw, wrapped, gate, publish, live } = readingSession();
  await publish();
  await wrapped();
  assert.deepEqual(await raw(), [0, undefined, 1]);

  state.datasets = { ...knowledge.datasets, rest_messages: [["", "Another message", "https://example.com/api", "", "global"]] };
  await publish();
  assert.deepEqual(await raw(), [0, undefined, 1], "a build of the same instance keeps the false");

  state.identity = CLONE;
  let during;
  state.atPage = () => (during = gate());
  await publish();
  assert.equal(during, "production-unknown", "while the discover reads, --raw is refused already");
  assert.deepEqual(await raw(), [3, "production-unknown", 0], "no wrapped run read the flag on the clone");
  assert.deepEqual([live().instanceName, live().instanceId, live().production], ["dev1-clone", "id-2", undefined]);
  await wrapped();
  assert.deepEqual(await raw(), [0, undefined, 1], "a wrapped run on the clone read false");
});

test("FIX-221: a clone stop with no build yet drops the false too: wrapped runs, an interrupted first discover, a clone, then discover --resume", async () => {
  const { state, cli, raw, wrapped } = readingSession();
  // Without knowledge a wrapped run keeps what it read of the flag (FIX-139).
  await wrapped();
  assert.deepEqual(await raw(), [0, undefined, 1]);
  state.fail = (file) => file === "fields";
  const first = await cli("discover");
  assert.deepEqual([first.exit === 0, first.json.resumable], [false, true], JSON.stringify(first.json));
  assert.deepEqual(await raw(), [0, undefined, 1], "a discover of the same instance that failed keeps the false");

  state.identity = CLONE;
  state.fail = () => false;
  const resumed = await cli("discover", "--resume");
  assert.equal(resumed.exit === 0, false);
  assert.match(resumed.json.message, /cannot resume: .*clone or reset suspected/);
  assert.deepEqual(await raw(), [3, "production-unknown", 0], "the clone stop wrote no record, the info read dropped the false");
});

test("FIX-221: a discover that fails after its info read drops the false of another instance, and keeps one of the same", async () => {
  const { state, cli, raw, wrapped, publish, live } = readingSession();
  await publish();
  await wrapped();
  state.fail = (file) => file === "fields";
  assert.notEqual((await cli("discover")).exit, 0);
  assert.deepEqual(await raw(), [0, undefined, 1], "the same instance keeps its false");

  const read = live().productionAt;
  state.identity = CLONE;
  assert.notEqual((await cli("discover")).exit, 0);
  const dropped = live();
  assert.deepEqual([dropped.instanceId, dropped.production], ["id-2", undefined]);
  // Stamped at the info read, after the wrapped run that read the earlier instance's false, so that one gives way (FIX-195).
  assert.ok(Date.parse(dropped.at) > Date.parse(read), `${dropped.at} after ${read}`);
  assert.deepEqual(await raw(), [3, "production-unknown", 0], "the clone's reading dropped the false before the discover failed");
});

test("FIX-221: a drop that cannot take live.json's lock leaves a mark that --raw honors (FIX-211); the discover still publishes", async () => {
  const { state, raw, wrapped, publish, live, root } = readingSession();
  await publish();
  await wrapped();
  assert.deepEqual(await raw(), [0, undefined, 1]);
  state.identity = CLONE;
  const held = acquireLock(path.join(root, LIVE_LOCK_FILE));
  let json;
  try {
    json = await publish();
  } finally {
    held.release();
  }
  assert.ok(!(json.warnings ?? []).some((warning) => /production flag/.test(warning)), JSON.stringify(json.warnings));
  assert.deepEqual([live().instanceName, live().production], ["dev1", "false"], "live.json itself waits for the next writer");
  assert.equal(readdirSync(root).filter((name) => name.startsWith("live.json.mark-")).length, 1);
  assert.deepEqual(await raw(), [3, "production-unknown", 0], "--raw honors the mark");
  await wrapped();
  assert.deepEqual(await raw(), [0, undefined, 1], "a wrapped run on the clone merged the mark and read false");
});

test("FIX-221: an unknown read left as a mark never makes an older record look newer than a build discovered after it: kb and run --kb are not refused as stale", async () => {
  const { state, cli, wrapped, publish, root, script } = readingSession({ realClock: true });
  // The wrapped runs read no flag, so the host's record holds no false that a discover would drop.
  state.production = undefined;
  await publish();
  await wrapped();
  state.identity = CLONE;
  const built = await publish();
  // A wrapped run on the clone reads unknown while live.json's lock is busy: the read is left as a mark (FIX-211).
  const held = acquireLock(path.join(root, LIVE_LOCK_FILE));
  try {
    await wrapped();
  } finally {
    held.release();
  }
  assert.equal(readdirSync(root).filter((name) => name.startsWith("live.json.mark-")).length, 1);
  const table = await cli("kb", "table", "incident");
  assert.equal(table.exit, 0, table.stdout);
  const status = await cli("kb", "status");
  assert.equal(status.json.kb.stale, false, JSON.stringify(status.json.kb));
  const pinned = await cli("run", script, "--kb", built.buildId, "--no-history");
  assert.equal(pinned.exit, 0, pinned.stdout);
});
