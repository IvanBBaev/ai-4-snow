import { mock, test } from "node:test";
import assert from "node:assert/strict";
import fs, { chmodSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CAPABILITIES_FILE, readCapabilities, recordCapabilities } from "../../build/knowledge/capabilities.js";
import { LIVE_FILE, STALE_FILE } from "../../build/knowledge/identity.js";
import { CONFIRMED_FILE, LINEAGE_FILE } from "../../build/knowledge/lineage.js";
import { knowledgeDir, writeKnowledge } from "../../build/knowledge/store.js";
import { runCli, testEnv, writeInstance, dataDir, FIXED_NOW } from "../support/cli.mjs";
import { fakeFetch, scriptOutput, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { bodyOf, keysetPage, pageRequest, plausible } from "../support/knowledge.mjs";
import { DATASETS } from "../../build/knowledge/extract.js";
import { setSqliteStatus, sqliteStatus } from "../../build/knowledge/index-db.js";
import { tempDir } from "../support/tmp.mjs";
import { createRuntime, scriptsPageAnswer } from "../../eval/fake-glide/index.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const KNOWLEDGE = plausible({
  info: { instanceName: "dev1", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "", discoveredBy: "admin" },
  warnings: [],
  datasets: {
    tables: [["t1", "incident", "Incident", "", "global", "0"]],
    fields: [["incident", "number", "Number", "string", "", "40", "0", "0", "1", "1", "global"]],
  },
});

function setup() {
  const env = testEnv();
  writeInstance(env, "dev");
  const script = path.join(tempDir("ai4snow-disc-"), "q.js");
  writeFileSync(script, "return 1;");
  return { env, script };
}

test("probe makes exactly login, form GET and logout, and reports missing knowledge", async () => {
  const { env } = setup();
  const instance = fakeFetch(scriptsBackground(undefined));
  const { exit, json } = await runCli(["probe", "-i", "dev"], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 0);
  assert.deepEqual(instance.log(), ["POST login.do", "GET sys.scripts.do", "GET logout.do"]);
  assert.equal(json.knowledge.status, "missing");
});

test("the first run without knowledge makes 4 requests and says the knowledge is missing", async () => {
  const { env, script } = setup();
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit, json } = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 0);
  assert.equal(instance.calls.length, 4);
  assert.deepEqual(json.knowledge, {
    status: "missing",
    hint: "Knowledge for dev is missing. Ask the user whether to build it (about 2 minutes of read-only load): ai-4-snow discover -i dev",
  });
  assert.equal(existsSync(path.join(dataDir(env), "knowledge")), false, "nothing was built");
});

test("with knowledge present run carries no knowledge field", async () => {
  const { env, script } = setup();
  writeKnowledge("dev", "dev1.service-now.com", KNOWLEDGE, 1, dataDir(env));
  const { json } = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl });
  assert.ok(!("knowledge" in json));
});

test("--no-discover is a deprecated no-op", async () => {
  const { env, script } = setup();
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit, stderr, json } = await runCli(["run", script, "-i", "dev", "--no-discover"], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 0);
  assert.equal(instance.calls.length, 4);
  assert.match(stderr, /--no-discover is deprecated and has no effect/);
  assert.equal(json.knowledge.status, "missing");
});

test("the knowledge hint never names a flag (the protected refusal is B-011's)", async () => {
  const { env, script } = setup();
  writeInstance(env, "prod", { protected: true });
  for (const argv of [
    ["run", script, "-i", "dev"],
    ["probe", "-i", "dev"],
    ["probe", "-i", "prod"],
  ]) {
    const { stdout } = await runCli(argv, { env, fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl });
    assert.ok(!stdout.includes("--allow-protected"), argv.join(" "));
  }
});

test("README and SKILL no longer promise an automatic build on first use", () => {
  for (const file of ["README.md", "skills/ai-4-snow/SKILL.md"]) {
    const text = readFileSync(path.join(root, file), "utf8");
    assert.doesNotMatch(text, /automatic(ally)? (knowledge )?build|built automatically|on first use/i, file);
  }
});

/** A fake instance that pages through KNOWLEDGE and answers `info`; `fail(file, start)` may answer a page with garbage. */
function pagingInstance(fail = () => false, page = {}, info = KNOWLEDGE.info, datasets = KNOWLEDGE.datasets) {
  return fakeFetch(
    scriptsBackground((call) => {
      const script = call.body.get("script");
      if (script.includes("glide.sys.default.tz")) return scriptResult(info)(call);
      const { table, after } = pageRequest(script);
      const { file } = DATASETS.find((d) => d.table === table);
      const rows = datasets[file] ?? [];
      return scriptResult(fail(file, after) ? "not a page" : keysetPage(rows, script, page))(call);
    }),
  );
}

test("discover builds index.db, or keeps to the TSV files and says why (B-602)", async () => {
  for (const status of [undefined, { reason: "not in this Node" }]) {
    if (!status && !sqliteStatus().sqlite) continue;
    setSqliteStatus(status);
    try {
      const { env } = setup();
      const { exit, json } = await runCli(["discover", "-i", "dev"], { env, fetchImpl: pagingInstance().fetchImpl });
      assert.equal(exit, 0);
      assert.equal(existsSync(path.join(json.dir, "index.db")), !status);
      const notices = json.warnings.filter((warning) => warning.includes("index.db"));
      assert.deepEqual(notices, status ? ["index.db was not built: not in this Node. kb reads the TSV files instead, which is slower"] : []);
    } finally {
      setSqliteStatus(undefined);
    }
  }
});

/** A capability record of dev1 as a probe a minute ago left it; returns the profile's knowledge folder. */
function recorded(env, build, instanceName) {
  const folder = knowledgeDir("dev", dataDir(env));
  const at = new Date(FIXED_NOW - 60_000).toISOString();
  recordCapabilities(folder, { at, host: "dev1.service-now.com", build, globalEs: "es2021", live: { instanceName } });
  return folder;
}

test("FIX-005: a discover that reads another build or instance_name voids the recorded capability, also the first one and one that fails later", async () => {
  for (const fail of [undefined, (file) => file === "fields"]) {
    for (const [build, instanceName, kept] of [
      ["glide-test", "dev1", true],
      ["glide-before", "dev1", false],
      ["glide-test", "dev9", false],
    ]) {
      const { env } = setup();
      const folder = recorded(env, build, instanceName);
      const { exit } = await runCli(["discover", "-i", "dev"], { env, fetchImpl: pagingInstance(fail).fetchImpl });
      assert.equal(exit, fail ? 2 : 0);
      assert.equal(readCapabilities(folder) !== undefined, kept, `${build} ${instanceName} ${fail ? "failed" : "completed"}`);
    }
  }
});

test("FIX-005: a record that discover cannot remove is a warning; the knowledge is built and the exit code stays", async () => {
  const { env } = setup();
  const folder = recorded(env, "glide-before", "dev1");
  const file = path.join(folder, CAPABILITIES_FILE);
  const instance = pagingInstance();
  const remove = fs.rmSync;
  const refusing = mock.method(fs, "rmSync", (target, options) => {
    if (target === file) throw Object.assign(new Error(`EPERM: ${target}`), { code: "EPERM" });
    return remove(target, options);
  });
  syncBuiltinESMExports();
  try {
    const { exit, json } = await runCli(["discover", "-i", "dev"], { env, fetchImpl: instance.fetchImpl });
    assert.equal(exit, 0);
    assert.ok(json.warnings.includes("capability record not voided: EPERM"), JSON.stringify(json.warnings));
  } finally {
    refusing.mock.restore();
    syncBuiltinESMExports();
  }
  assert.ok(existsSync(file));
});

test("FIX-005: a resume that stops at a clone voids the recorded capability, without knowledge", async () => {
  const { env } = setup();
  const failed = await runCli(["discover", "-i", "dev"], { env, fetchImpl: pagingInstance((file) => file === "fields").fetchImpl });
  assert.equal(failed.exit, 2);
  const folder = recorded(env, "glide-test", "dev1");
  const clone = { ...KNOWLEDGE.info, instanceName: "dev9" };
  const stopped = await runCli(["discover", "-i", "dev", "--resume"], { env, fetchImpl: pagingInstance(undefined, {}, clone).fetchImpl });
  assert.match(stopped.json.message, /clone or reset suspected/);
  assert.equal(readCapabilities(folder), undefined);
});

test("discover --resume continues an interrupted discover; progress goes to stderr only on a TTY", async () => {
  const { env } = setup();
  const failed = await runCli(["discover", "-i", "dev"], { env, fetchImpl: pagingInstance((file) => file === "fields").fetchImpl });
  assert.equal(failed.exit, 2);
  assert.deepEqual([failed.json.failure, failed.json.resumable, failed.json.hint], ["extract", true, "ai-4-snow discover -i dev --resume"]);
  assert.doesNotMatch(failed.stderr, /building knowledge|tables: \d+/, "no progress on a non-TTY stderr");

  const resumed = await runCli(["discover", "-i", "dev", "--resume"], { env, fetchImpl: pagingInstance().fetchImpl, stderrIsTTY: true });
  assert.equal(resumed.exit, 0, resumed.stdout);
  assert.deepEqual(resumed.json.resumedAt, { dataset: "fields", page: 1 });
  assert.equal(resumed.json.counts.fields, KNOWLEDGE.datasets.fields.length);
  assert.match(resumed.stderr, /building knowledge for "dev"/);
  assert.match(resumed.stderr, /resuming at fields page 1/);
  assert.match(resumed.stderr, /fields: \d+/);

  const help = await runCli(["discover", "--help"], { env });
  assert.match(help.stdout, /--resume\s+Continue an interrupted discover/);
});

test("discover --resume, with or without --incremental, stops at a changed instance identity: exit 2, the staged rows deleted, nothing published, no resume offered", async () => {
  const { env } = setup();
  const updated = { updated: "2026-11-01 10:00:00" };
  const built = await runCli(["discover", "-i", "dev"], { env, fetchImpl: pagingInstance(undefined, updated).fetchImpl });
  assert.equal(built.exit, 0, built.stdout);
  const root = path.join(dataDir(env), "knowledge", "dev");
  const published = () => [readFileSync(path.join(root, "current.txt"), "utf8"), readdirSync(path.join(root, "builds")).sort()];
  for (const flags of [[], ["--incremental"]]) {
    const failed = await runCli(["discover", "-i", "dev", ...flags], { env, fetchImpl: pagingInstance((file) => file === "fields", updated).fetchImpl });
    assert.deepEqual([failed.exit, failed.json.resumable], [2, true], failed.stdout);
    const checkpoint = JSON.parse(readFileSync(path.join(root, "staging", "checkpoint.json"), "utf8"));
    assert.equal(checkpoint.base, flags.length ? built.json.buildId : undefined, "an incremental refresh stages on its base build");
    const before = published();
    const cloned = pagingInstance(undefined, updated, { ...KNOWLEDGE.info, instanceName: "dev-beta" });
    const resumed = await runCli(["discover", "-i", "dev", "--resume", ...flags], { env, fetchImpl: cloned.fetchImpl });
    assert.equal(resumed.exit, 2, resumed.stdout);
    assert.deepEqual([resumed.json.ok, resumed.json.failure, resumed.json.resumable, resumed.json.hint], [false, "extract", undefined, undefined]);
    assert.match(
      resumed.json.message,
      /^cannot resume: the instance behind profile "dev" no longer matches the one the interrupted discover read \(clone or reset suspected\)\. Its staged rows were deleted and nothing was published\..* ai-4-snow discover -i dev$/,
    );
    assert.match(resumed.stderr, /^ai-4-snow: extract: cannot resume: the instance behind profile "dev"/m);
    assert.equal(cloned.calls.filter((call) => call.key === "POST sys.scripts.do").length, 1, "only the instance info was read");
    assert.equal(existsSync(path.join(root, "staging")), false, "the staged rows are deleted");
    assert.deepEqual(published(), before, "no build was published");
  }
});

test("discover --incremental reports how the rows were read and what became of the cached pages", async () => {
  const { env } = setup();
  const live = (datasets) => pagingInstance(undefined, { updated: "2026-11-01 10:00:00" }, undefined, datasets).fetchImpl;
  const first = await runCli(["discover", "-i", "dev", "--incremental"], { env, fetchImpl: live() });
  assert.equal(first.exit, 0, first.stdout);
  assert.deepEqual(first.json.refresh, { mode: "full", reason: "there is no knowledge to refresh yet" });
  assert.equal(first.json.pages, undefined);
  assert.equal((await runCli(["kb", "table", "incident", "-i", "dev"], { env })).exit, 0);

  const another = { ...KNOWLEDGE.datasets, rest_messages: [["", "Another message", "https://example.com/api", "", "global"]] };
  const next = await runCli(["discover", "-i", "dev", "--incremental"], { env, fetchImpl: live(another) });
  assert.equal(next.exit, 0, next.stdout);
  assert.deepEqual([next.json.published, next.json.unchanged], [true, undefined]);
  assert.equal(next.json.refresh.mode, "incremental");
  assert.equal(next.json.refresh.base, first.json.buildId);
  assert.ok(
    next.json.refresh.readInFull.some(({ dataset }) => dataset === "business_rules"),
    "code metadata is read in full (B-328)",
  );
  assert.deepEqual(next.json.pages, { copied: 2, rendered: 0, dropped: 0 });
  assert.deepEqual(next.json.counts, { ...first.json.counts, rest_messages: 1 });

  const help = await runCli(["discover", "--help"], { env });
  assert.match(help.stdout, /--incremental\s+Read only the rows changed since the current build, and code metadata in full .*AI4SNOW_KB_FULL_EVERY_DAYS/);
});

test("discover --incremental names in refresh.fallback, which the schema takes, the dataset it read again because its count diverged (B-329)", async () => {
  const { env } = setup();
  const live = (datasets) => pagingInstance(undefined, { updated: "2026-11-01 10:00:00" }, undefined, datasets).fetchImpl;
  const extra = ["incident", "u_extra", "Extra", "string", "", "40", "0", "0", "1", "0", "global"];
  const first = await runCli(["discover", "-i", "dev"], { env, fetchImpl: live({ ...KNOWLEDGE.datasets, fields: [...KNOWLEDGE.datasets.fields, extra] }) });
  assert.equal(first.exit, 0, first.stdout);
  const next = await runCli(["discover", "-i", "dev", "--incremental"], { env, fetchImpl: live() });
  assert.equal(next.exit, 0, next.stdout);
  assert.deepEqual([next.json.refresh.mode, next.json.refresh.fallback?.map(({ dataset }) => dataset)], ["incremental", ["fields"]]);
  assert.match(next.json.refresh.fallback[0].reason, /^diverged: \d+ rows on the instance, \d+ after merging the changed ones/);
  assert.equal(next.json.counts.fields, KNOWLEDGE.datasets.fields.length);
});

test("AI4SNOW_KB_FULL_EVERY_DAYS and its old name set the full re-read interval; the old one warns once; kb status shows the interval and its end (B-328)", async (t) => {
  const { env } = setup();
  const live = () => pagingInstance(undefined, { updated: "2026-11-01 10:00:00" }).fetchImpl;
  const built = await runCli(["discover", "-i", "dev"], { env: { ...env, AI4SNOW_KB_MAX_AGE_DAYS: "7" }, fetchImpl: live() });
  assert.equal(built.exit, 0, built.stdout);
  const told = ({ json }) => (json.warnings ?? []).filter((warning) => warning.includes("AI4SNOW_KB_MAX_AGE_DAYS"));
  assert.deepEqual(told(built), [], "a plain discover reads everything, whatever the interval");
  // The build is two days old.
  const file = path.join(built.json.dir, "meta.json");
  const meta = JSON.parse(readFileSync(file, "utf8"));
  const fullAt = new Date(FIXED_NOW - 2 * 86_400_000);
  writeFileSync(file, JSON.stringify({ ...meta, discoveredAt: fullAt.toISOString() }));
  const until = (days) => new Date(fullAt.getTime() + days * 86_400_000).toISOString();

  const renamed = /^AI4SNOW_KB_MAX_AGE_DAYS is now AI4SNOW_KB_FULL_EVERY_DAYS/;
  const ignored = /^AI4SNOW_KB_MAX_AGE_DAYS is ignored/;
  for (const [vars, days, warning] of [
    [{}, 30],
    [{ AI4SNOW_KB_FULL_EVERY_DAYS: "7" }, 7],
    [{ AI4SNOW_KB_MAX_AGE_DAYS: "7" }, 7, renamed],
    [{ AI4SNOW_KB_MAX_AGE_DAYS: "1", AI4SNOW_KB_FULL_EVERY_DAYS: "7" }, 7, ignored],
    [{ AI4SNOW_KB_FULL_EVERY_DAYS: "0" }, 30],
  ]) {
    const status = await runCli(["kb", "status", "-i", "dev"], { env: { ...env, ...vars } });
    const label = JSON.stringify(vars);
    assert.equal(status.exit, 0, status.stdout);
    assert.deepEqual([status.json.fullEveryDays, status.json.nextFullReadAt], [days, until(days)], label);
    assert.equal(told(status).length, warning ? 1 : 0, label);
    if (warning) assert.match(told(status)[0], warning);
  }
  const far = await runCli(["kb", "status", "-i", "dev"], { env: { ...env, AI4SNOW_KB_FULL_EVERY_DAYS: "1e9" } });
  assert.deepEqual([far.exit, far.json.fullEveryDays, far.json.nextFullReadAt], [0, 1e9, undefined]);

  // The refreshes: each starts from the same build, two days after its full discover, and has a warning of its own.
  setSqliteStatus({ reason: "not in this Node" });
  t.after(() => setSqliteStatus(undefined));
  for (const [vars, reason, warning] of [
    [{ AI4SNOW_KB_FULL_EVERY_DAYS: "1" }, /\(limit 1, AI4SNOW_KB_FULL_EVERY_DAYS\)$/],
    [{ AI4SNOW_KB_MAX_AGE_DAYS: "1" }, /\(limit 1, AI4SNOW_KB_FULL_EVERY_DAYS\)$/, renamed],
    [{ AI4SNOW_KB_MAX_AGE_DAYS: "1", AI4SNOW_KB_FULL_EVERY_DAYS: "7" }, undefined, ignored],
  ]) {
    writeFileSync(path.join(path.dirname(path.dirname(built.json.dir)), "current.txt"), `${built.json.buildId}\n`);
    const label = JSON.stringify(vars);
    const refreshed = await runCli(["discover", "-i", "dev", "--incremental"], { env: { ...env, ...vars }, fetchImpl: live() });
    assert.equal(refreshed.exit, 0, refreshed.stdout);
    assert.equal(refreshed.json.refresh.mode, reason ? "full" : "incremental", label);
    if (reason) assert.match(refreshed.json.refresh.reason, reason);
    assert.equal(told(refreshed).length, warning ? 1 : 0, label);
    assert.ok(
      refreshed.json.warnings.some((text) => text.startsWith("index.db was not built")),
      "the other warnings stay",
    );
    if (warning) {
      assert.match(told(refreshed)[0], warning);
      assert.equal(refreshed.stderr.split("AI4SNOW_KB_MAX_AGE_DAYS").length - 1, 1, "once on stderr too");
    }
  }
  // A refresh keeps the date of the full discover it started from.
  const status = await runCli(["kb", "status", "-i", "dev"], { env });
  assert.equal(status.json.nextFullReadAt, until(30));
  // A refresh that fails gives the warning too.
  const malformed = pagingInstance((file) => file === "business_rules", { updated: "2026-11-01 10:00:00" }).fetchImpl;
  const failed = await runCli(["discover", "-i", "dev", "--incremental"], { env: { ...env, AI4SNOW_KB_MAX_AGE_DAYS: "7" }, fetchImpl: malformed });
  assert.equal(failed.exit, 2, failed.stdout);
  assert.equal(told(failed).length, 1);
});

test("a discover that finds nothing new publishes nothing: published false, unchanged, the build's own id and date; kb status has when it was confirmed (B-330)", async () => {
  const { env, script } = setup();
  const live = (info = KNOWLEDGE.info) => pagingInstance(undefined, { updated: "2026-11-01 10:00:00" }, info).fetchImpl;
  const discover = async (...argv) => {
    const { exit, json } = await runCli(["discover", "-i", "dev", ...argv], { env, fetchImpl: live() });
    assert.equal(exit, 0, json.message);
    return json;
  };
  const status = async () => (await runCli(["kb", "status", "-i", "dev"], { env })).json;
  const built = await discover();
  assert.deepEqual([built.published, built.unchanged], [true, undefined]);
  // The full discover was 20 days ago, its pages are cached, and a run has found another platform build since.
  const file = path.join(built.dir, "meta.json");
  const meta = JSON.parse(readFileSync(file, "utf8"));
  const before = new Date(FIXED_NOW - 20 * 86_400_000).toISOString();
  writeFileSync(file, JSON.stringify({ ...meta, discoveredAt: before }));
  writeFileSync(path.join(built.dir, "INDEX.md"), readFileSync(path.join(built.dir, "INDEX.md"), "utf8").replace(built.discoveredAt, before));
  assert.equal((await runCli(["kb", "table", "incident", "-i", "dev"], { env })).exit, 0);
  const pages = readdirSync(path.join(built.dir, "pages"), { recursive: true }).sort();
  const root = knowledgeDir("dev", dataDir(env));
  const first = await status();
  assert.deepEqual([first.confirmedAt, first.discoveredAt], [undefined, before]);
  const until = (at) => new Date(Date.parse(at) + 30 * 86_400_000).toISOString();
  assert.equal(first.nextFullReadAt, until(before));
  writeFileSync(path.join(root, STALE_FILE), "stale\n");

  const refreshed = await discover("--incremental");
  assert.deepEqual([refreshed.published, refreshed.unchanged, refreshed.refresh.mode], [false, true, "incremental"]);
  assert.deepEqual([refreshed.buildId, refreshed.dir, refreshed.discoveredAt, refreshed.pages], [built.buildId, built.dir, before, undefined]);
  assert.deepEqual(refreshed.counts, built.counts);
  assert.deepEqual(readdirSync(path.join(built.dir, "pages"), { recursive: true }).sort(), pages, "the cached pages stay");
  assert.equal(existsSync(path.join(root, STALE_FILE)), false, "the identity just read fits the build");
  assert.equal(existsSync(path.join(root, LIVE_FILE)), true);
  assert.equal(existsSync(path.join(root, "staging")), false, "nothing is left to resume");
  const second = await status();
  assert.equal(second.confirmedAt, JSON.parse(readFileSync(path.join(root, CONFIRMED_FILE), "utf8")).at);
  assert.deepEqual([second.discoveredAt, second.nextFullReadAt], [before, until(before)], "a refresh is no full read");

  const full = await discover();
  assert.deepEqual([full.published, full.refresh.mode, full.buildId], [false, "full", built.buildId]);
  const third = await status();
  assert.deepEqual([third.discoveredAt, third.nextFullReadAt], [before, until(third.confirmedAt)], "a full read is");
  assert.equal(readFileSync(path.join(root, LINEAGE_FILE), "utf8").split("\n").length, 2, "one build, one line");
  // The id from before both still is the current one.
  const run = await runCli(["run", script, "-i", "dev", "--kb", built.buildId], { env, fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl });
  assert.deepEqual([run.exit, run.json.kb.current], [0, true]);
});

test("a file of the knowledge that cannot be read or written never fails a discover: a build that is not whole is replaced, anything beside it is a warning (B-330)", async (t) => {
  if (process.platform === "win32" || process.getuid?.() === 0) return t.skip("chmod refuses nothing here");
  // By file: whether the discover that meets it publishes. The root's own files are not the build.
  const files = {
    "build/fields.tsv": true,
    "build/raw/fields.tsv": true,
    "build/raw": true,
    "build/INDEX.md": true,
    "build/instance.json": true,
    "build/meta.json": true,
    "builds.jsonl": false,
    "confirmed.json": false,
    "live.json": false,
    "STALE.md": false,
  };
  if (sqliteStatus().sqlite) files["build/index.db"] = true;
  for (const [name, publishes] of Object.entries(files)) {
    for (const flags of [[], ["--incremental"], ["--resume"]]) {
      // The rows a refresh merges into are read before anything is compared: it fails there, as it did before B-330.
      if (name === "build/raw/fields.tsv" && flags.includes("--incremental")) continue;
      const { env } = setup();
      const live = () => pagingInstance(undefined, { updated: "2026-11-01 10:00:00" }).fetchImpl;
      const discover = (...argv) => runCli(["discover", "-i", "dev", ...argv], { env, fetchImpl: live() });
      await discover();
      const { json: before } = await discover();
      assert.equal(before.unchanged, true);
      const root = knowledgeDir("dev", dataDir(env));
      writeFileSync(path.join(root, STALE_FILE), "stale\n");
      const file = name.startsWith("build/") ? path.join(before.dir, name.slice("build/".length)) : path.join(root, name);
      const mode = statSync(file).mode & 0o777;
      chmodSync(file, 0);
      const { exit, json } = await discover(...flags);
      const label = `${name} ${flags}: ${json.message ?? JSON.stringify(json.warnings)}`;
      if (existsSync(file)) chmodSync(file, mode);
      assert.deepEqual([exit, json.published], [0, publishes], label);
      assert.doesNotMatch(JSON.stringify(json.warnings ?? []), new RegExp(root), label);
    }
  }
});

test("a current.txt that is lost, torn or names a build without meta.json is written again by the next discover, which publishes (B-330)", async () => {
  for (const [what, breakIt] of [
    ["lost", ({ pointer }) => rmSync(pointer)],
    ["torn", ({ pointer }) => writeFileSync(pointer, readFileSync(pointer, "utf8").slice(0, 12))],
    ["of a build that is not there", ({ pointer }) => writeFileSync(pointer, "20260101T000000Z-abcdef\n")],
    ["of a build without meta.json", ({ dir }) => rmSync(path.join(dir, "meta.json"))],
  ]) {
    const { env } = setup();
    const discover = async (instance = pagingInstance()) => (await runCli(["discover", "-i", "dev"], { env, fetchImpl: instance.fetchImpl })).json;
    // Readers fall back to a build that holds just what the next discover reads: the only one, or the one before.
    let { dir, buildId } = await discover();
    if (what === "of a build without meta.json")
      ({ dir, buildId } = await discover(pagingInstance(undefined, {}, { ...KNOWLEDGE.info, timeZone: "Europe/Sofia" })));
    const pointer = path.join(knowledgeDir("dev", dataDir(env)), "current.txt");
    breakIt({ pointer, dir });
    const next = await discover();
    assert.equal(next.published, true, what);
    assert.notEqual(next.buildId, buildId, what);
    assert.equal(readFileSync(pointer, "utf8").trim(), next.buildId, what);
    assert.equal((await discover()).unchanged, true, `${what}: the pointer is whole again`);
  }
});

test("a discover that publishes nothing keeps the production flag --raw goes by: the false a wrapped run read, and a refusal until a wrapped run reads false (B-330)", async () => {
  // Confidential with an authorisation record, so the refusal's production flag raises no class (FIX-263): the build stays.
  const env = testEnv();
  writeInstance(env, "dev", { dataClass: "confidential", auth: {} });
  const script = path.join(tempDir("ai4snow-disc-"), "print.js");
  writeFileSync(script, "gs.print('x');");
  // Both readings name the instance_id, which shows them to be of one instance (FIX-221).
  const identity = { instanceName: KNOWLEDGE.info.instanceName, instanceId: "id-1" };
  // On an instance that says it is production, the wrapper refuses every script before its first line. Its refusal reports
  // the same instance, whose identity the class record keeps with the flag (FIX-263).
  const production = createRuntime();
  production.setProperty("glide.installation.production", "true");
  production.setProperty("instance_name", identity.instanceName);
  production.setProperty("instance_id", identity.instanceId);
  let refuses = false;
  const instance = fakeFetch(
    scriptsBackground((call) => {
      const posted = call.body.get("script");
      // A raw script has no wrapper, so no markers come back.
      if (!posted.includes('"nonce":"')) return { body: "Script completed in scope global: script<PRE>*** Script: x<BR/></PRE>" };
      if (refuses) return scriptsPageAnswer(production)(call);
      if (posted.includes("glide.sys.default.tz")) return scriptResult({ ...KNOWLEDGE.info, ...identity })(call);
      if (/var T = "/.test(bodyOf(posted))) {
        const { file } = DATASETS.find((d) => d.table === pageRequest(posted).table);
        return scriptResult(keysetPage(KNOWLEDGE.datasets[file] ?? [], posted, { updated: "2026-11-01 10:00:00" }))(call);
      }
      const meta = { capture: {}, production: "false", build: KNOWLEDGE.info.build, ...identity };
      return scriptOutput((markers) => [`${markers.result}1`, `${markers.meta}${JSON.stringify(meta)}`])(call);
    }),
  );
  let ticks = 0;
  const now = () => FIXED_NOW + (ticks += 1000);
  const cli = (...argv) => runCli([...argv, "-i", "dev"], { env, fetchImpl: instance.fetchImpl, validate: false, rawProduction: null, now });
  const posts = () => instance.log().filter((key) => key === "POST sys.scripts.do").length;
  const raw = async () => {
    const before = posts();
    const { exit, json } = await cli("run", script, "--raw", "--no-history");
    return [exit, json.precondition?.kind, posts() - before];
  };
  const unchanged = async () => {
    const { exit, json } = await cli("discover");
    assert.deepEqual([exit, json.published, json.unchanged], [0, false, true], JSON.stringify(json));
  };
  assert.equal((await cli("discover")).json.published, true);
  assert.equal((await cli("run", script, "--no-history")).exit, 0);
  assert.deepEqual(await raw(), [0, undefined, 1]);
  await unchanged();
  assert.deepEqual(await raw(), [0, undefined, 1], "the false a wrapped run read stays");

  refuses = true;
  assert.equal((await cli("discover")).exit, 3);
  refuses = false;
  await unchanged();
  assert.deepEqual(await raw(), [3, "production", 0], "a refusal stays until a wrapped run reads false");
  assert.equal((await cli("run", script, "--no-history")).exit, 0);
  assert.deepEqual(await raw(), [0, undefined, 1]);
});
