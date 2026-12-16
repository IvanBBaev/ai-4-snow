// B-305 / KNW-18: `run --kb <build_id>` checks the knowledge build against the selected
// instance before any request; the domain-separation warning comes from the stored knowledge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { LINEAGE_FILE } from "../../build/knowledge/lineage.js";
import { BUILDS_DIR, knowledgeDir, writeKnowledge } from "../../build/knowledge/store.js";
import { MASK_VERSION } from "../../build/mask/index.js";
import { dataDir, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptOutput, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { knowledgeFixture, plausible } from "../support/knowledge.mjs";
import { tempDir } from "../support/tmp.mjs";

const info = (extra = {}) => ({
  instanceName: "x",
  instanceId: "",
  build: "glide-xanadu-07-02-2024__patch1-09-25-2024",
  war: "",
  timeZone: "UTC",
  dateFormat: "",
  timeFormat: "",
  dictCount: -1,
  dictUpdated: "",
  domainSeparated: false,
  sessionDomain: "",
  ...extra,
});
const knowledge = (extra) =>
  plausible({
    info: info(extra),
    warnings: [],
    datasets: {
      tables: [["t1", "incident", "Incident", "", "global", "0"]],
      fields: [["incident", "number", "Number", "string", "", "40", "0", "0", "1", "1", "global"]],
    },
  });

function setup() {
  const env = testEnv();
  writeInstance(env, "a");
  writeInstance(env, "b");
  const a = writeKnowledge("a", "a1.service-now.com", knowledge(), 1, dataDir(env)).buildId;
  const b = writeKnowledge("b", "b1.service-now.com", knowledge(), 1, dataDir(env)).buildId;
  const script = path.join(tempDir("ai4snow-kb-"), "q.js");
  writeFileSync(script, "return 1;");
  return { env, script, a, b };
}

test("a build id of instance A run with -i B exits 64 before any request and names A", async () => {
  const { env, script, a } = setup();
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit, json, stdout, stderr } = await runCli(["run", script, "-i", "b", "--kb", a], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 64);
  assert.equal(json.failure, "knowledge");
  assert.match(json.message, new RegExp(`knowledge build ${a} is not a build of instance "b"; it is a build of "a"\\. Nothing was sent`));
  assert.match(json.hint, /ai-4-snow kb status -i b/);
  assert.equal(instance.calls.length, 0);
  assert.ok(!`${stdout}${stderr}`.includes("--allow-protected"));
});

test("an id that is no build at all, or not a build id, exits 64 before any request", async () => {
  const { env, script } = setup();
  for (const [id, failure] of [
    ["20200101T000000Z-abcdef", "knowledge"],
    ["latest", "usage"],
    ["../a", "usage"],
  ]) {
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    const { exit, json } = await runCli(["run", script, "-i", "b", "--kb", id], { env, fetchImpl: instance.fetchImpl });
    assert.equal(exit, 64, id);
    assert.equal(json.failure, failure, id);
    assert.equal(instance.calls.length, 0, id);
  }
});

test("the build of the selected instance runs and echoes kb.checked", async () => {
  const { env, script, b } = setup();
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit, json } = await runCli(["run", script, "-i", "b", "--kb", b], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 0);
  assert.deepEqual(json.kb, { checked: b, current: true, stale: false });
  assert.equal(json.warnings, undefined);
  assert.equal(instance.calls.length, 4);
});

test("a kept older build still belongs to the instance, with current false and a warning", async () => {
  const { env, script, b } = setup();
  const { buildId: current } = writeKnowledge("b", "b1.service-now.com", knowledge({ build: "glide-xanadu-07-02-2024__patch2-10-25-2024" }), 1, dataDir(env));
  const { exit, json } = await runCli(["run", script, "-i", "b", "--kb", b], { env, fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl });
  assert.equal(exit, 0);
  assert.deepEqual(json.kb, { checked: b, current: false, build_id: current, changed: false, stale: false });
  assert.match(json.warnings.join("\n"), new RegExp(`knowledge build ${b} is no longer the current one of "b"`));
});

test("a build taken from another host than the profile now points at exits 64", async () => {
  const { env, script, b } = setup();
  writeInstance(env, "b", { host: "b2.service-now.com" });
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit, json } = await runCli(["run", script, "-i", "b", "--kb", b], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 64);
  assert.equal(json.failure, "knowledge");
  assert.match(json.message, /describes b1\.service-now\.com, but instance "b" now points at b2\.service-now\.com\. Nothing was sent/);
  assert.equal(instance.calls.length, 0);
});

test("the run's build marker differing from the checked build adds a warning, with no extra request", async () => {
  const { env, script, b } = setup();
  const instance = fakeFetch(
    scriptsBackground(
      scriptOutput((markers) => [
        `${markers.result}1`,
        `${markers.meta}${JSON.stringify({ build: "glide-yokohama-12-18-2024__patch0-01-08-2025", capture: {} })}`,
      ]),
    ),
  );
  const { exit, json } = await runCli(["run", script, "-i", "b", "--kb", b], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 0);
  assert.equal(instance.calls.length, 4);
  // FIX-098: the warning names the knowledge build by its id; the tag the instance reported is in `build`, which `untrusted` lists.
  assert.ok(json.warnings.includes(`the instance runs another platform build (see build) than knowledge build ${b} was taken on; verify critical fields live`));
  assert.equal(json.build, "glide-yokohama-12-18-2024__patch0-01-08-2025");
  assert.ok(json.untrusted.includes("build"));
  assert.doesNotMatch(json.warnings.join("\n"), /glide-/);
});

test("kb.checked survives the spill summary", async () => {
  const { env, script, b } = setup();
  const out = path.join(tempDir("ai4snow-kb-out-"), "run.json");
  const { json } = await runCli(["run", script, "-i", "b", "--kb", b, "--out", out], {
    env,
    fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl,
  });
  assert.equal(json.truncated, true);
  assert.deepEqual(json.kb, { checked: b, current: true, stale: false });
  assert.deepEqual(JSON.parse(readFileSync(out, "utf8")).kb, { checked: b, current: true, stale: false });
});

test("a domain-separated instance's run warns that results depend on the session domain", async () => {
  const env = testEnv();
  writeInstance(env, "ds");
  writeKnowledge("ds", "ds1.service-now.com", knowledge({ domainSeparated: true }), 1, dataDir(env));
  const script = path.join(tempDir("ai4snow-kb-"), "q.js");
  writeFileSync(script, "return 1;");
  const { exit, json } = await runCli(["run", script, "-i", "ds"], { env, fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl });
  assert.equal(exit, 0);
  assert.deepEqual(json.warnings, ['instance "ds" is domain separated: results and counts depend on the session\'s domain; say so when reporting them']);
});

/** A fake instance whose meta marker names the session domain `domain`. */
const inDomain = (domain) =>
  fakeFetch(scriptsBackground(scriptOutput((m) => [`${m.result}1`, `${m.meta}${JSON.stringify({ capture: {}, sessionDomain: domain })}`])));

test("an instance that is not domain separated, or not known to be, gets no domain warning and no domain", async () => {
  for (const domainSeparated of [false, null]) {
    const env = testEnv();
    writeInstance(env, "dev");
    writeKnowledge("dev", "dev1.service-now.com", knowledge({ domainSeparated }), 1, dataDir(env));
    const script = path.join(tempDir("ai4snow-kb-"), "q.js");
    writeFileSync(script, "return 1;");
    const { json } = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: inDomain("global").fetchImpl });
    assert.equal(json.warnings, undefined, String(domainSeparated));
    assert.equal(json.domain, undefined, String(domainSeparated));
    const status = await runCli(["kb", "status", "-i", "dev"], { env });
    assert.equal(status.json.sessionDomain, undefined, String(domainSeparated));
  }
});

// B-611 / ARCH-09 on the synthetic domain-separated fixture (test/fixtures/kb-acme-ds).
test("a domain-separated instance: kb status names the discovering session's domain, a run reports its session domain", async () => {
  const env = testEnv();
  // B-340: names are kept and shown only on synthetic and internal profiles, by builds that say so.
  writeInstance(env, "ds", { dataClass: "synthetic" });
  const fixture = { ...knowledgeFixture("acme-ds"), domainNames: true };
  const [, acme, beta] = fixture.datasets.domains.map(([sysId]) => sysId);
  writeKnowledge("ds", "ds1.service-now.com", fixture, 1, dataDir(env));
  const status = await runCli(["kb", "status", "-i", "ds"], { env });
  assert.equal(status.json.domainSeparated, true);
  assert.deepEqual(status.json.sessionDomain, { sysId: acme, name: "ACME" });

  const script = path.join(tempDir("ai4snow-kb-"), "q.js");
  writeFileSync(script, "return 1;");
  const run = await runCli(["run", script, "-i", "ds"], { env, fetchImpl: inDomain(beta).fetchImpl });
  assert.equal(run.exit, 0);
  assert.deepEqual(run.json.domain, { sysId: beta, name: "ACME Beta" });
  assert.ok(run.json.untrusted.includes("domain"), "the domain name is instance text");
  assert.match(run.json.warnings.join("\n"), /is domain separated: results and counts depend on the session's domain/);
  const unknown = await runCli(["run", script, "-i", "ds"], { env, fetchImpl: inDomain("0123456789abcdef0123456789abcdef").fetchImpl });
  assert.deepEqual(unknown.json.domain, { sysId: "0123456789abcdef0123456789abcdef" }, "a domain the knowledge does not list keeps its sys_id only");
});

// --- B-330: `--kb` of a build that is not the current one ---

const SYS_ID = "0123456789abcdef0123456789abcdef";

/** knowledge() of an instance that reports an instance_id, with these choices of `state` on these tables. */
const withChoices = (choices, extra = {}) => {
  const extracted = knowledge({ instanceId: SYS_ID, ...extra });
  return { ...extracted, datasets: { ...extracted.datasets, choices: choices.map(([table, label]) => [table, "state", "1", label, "0", "en", "0"]) } };
};

/** Builds of `instances[name]`, oldest first, and what `run --kb id -i name` gives, with the requests it made. */
function replacing(instances, hosts = {}) {
  const env = testEnv();
  const ids = {};
  const write = (name, extracted, host = hosts[name] ?? `${name}1.service-now.com`) => writeKnowledge(name, host, extracted, 1, dataDir(env)).buildId;
  for (const [name, builds] of Object.entries(instances)) {
    writeInstance(env, name, hosts[name] ? { host: hosts[name] } : {});
    ids[name] = builds.map((extracted) => write(name, extracted));
  }
  const script = path.join(tempDir("ai4snow-kb-"), "q.js");
  writeFileSync(script, "return 1;");
  return {
    env,
    ids,
    write,
    root: (name) => knowledgeDir(name, dataDir(env)),
    async run(name, id, ...flags) {
      const instance = fakeFetch(scriptsBackground(scriptResult(1)));
      const result = await runCli(["run", script, "-i", name, "--kb", id, ...flags], { env, fetchImpl: instance.fetchImpl });
      return { ...result, requests: instance.calls.length };
    },
    /** A refusal: exit 64 `knowledge` before any request; returns its message. */
    async refused(name, id) {
      const { exit, json, requests } = await this.run(name, id);
      assert.deepEqual([exit, json.failure, requests], [64, "knowledge", 0], JSON.stringify(json));
      assert.match(json.message, /Nothing was sent/);
      return json.message;
    },
  };
}

const NEW_OPEN = [["incident", "New"], ["task", "Open"]]; // prettier-ignore

test("after two refreshes, `--kb <first id>` runs against the current build, with the changed tables in the warning and in kb.changed (B-330)", async () => {
  const at = replacing({
    b: [withChoices(NEW_OPEN), withChoices([["incident", "Newer"], NEW_OPEN[1]]), withChoices([["incident", "Newer"], ["task", "Opened"]])], // prettier-ignore
  });
  const [first, second, current] = at.ids.b;
  assert.equal(existsSync(path.join(at.root("b"), BUILDS_DIR, first)), false, "the first build was pruned");
  const { exit, json, requests } = await at.run("b", first);
  assert.deepEqual([exit, requests], [0, 4], JSON.stringify(json));
  assert.deepEqual(json.kb, {
    checked: first,
    current: false,
    build_id: current,
    changed: { datasets: ["choices"], tables: ["incident", "task"] },
    stale: false,
  });
  assert.deepEqual(json.warnings, [
    `knowledge build ${first} is no longer the current one of "b"; the run goes by the current build, ${current}. Changed since: the tables incident, task; the datasets choices. Re-read them, or a table that extends one of them, before relying on it`,
  ]);
  assert.ok(json.untrusted.includes("kb"), "table names come from the instance");
  assert.deepEqual((await at.run("b", second)).json.kb.changed, { datasets: ["choices"], tables: ["task"] });
  // A dry run says the same and sends nothing.
  const dry = await at.run("b", first, "--dry-run");
  assert.deepEqual([dry.exit, dry.requests], [0, 0]);
  assert.deepEqual(dry.json.warnings, json.warnings);
  assert.deepEqual(dry.json.kb, { checked: first, current: false, build_id: current, changed: json.kb.changed });
});

test("a replaced build with the rows of the current one is `unchanged`; one whose changes no line tells is `unknown` (B-330)", async () => {
  const at = replacing({ b: [withChoices(NEW_OPEN), withChoices([["incident", "Newer"]]), withChoices(NEW_OPEN)] });
  const same = await at.run("b", at.ids.b[0]);
  assert.deepEqual([same.exit, same.json.kb.changed], [0, false]);
  assert.match(same.json.warnings.join("\n"), /, which holds the same rows \(unchanged\)$/);
  assert.ok(!(same.json.untrusted ?? []).includes("kb"));
  // The line in between is lost: the first id is still known, what changed since is not.
  const at2 = replacing({ b: [withChoices(NEW_OPEN), withChoices([["incident", "Newer"]]), withChoices([["incident", "Newest"]])] });
  const file = path.join(at2.root("b"), LINEAGE_FILE);
  const lines = readFileSync(file, "utf8").split("\n");
  writeFileSync(file, lines.toSpliced(1, 1).join("\n"));
  const unknown = await at2.run("b", at2.ids.b[0]);
  assert.deepEqual([unknown.exit, unknown.json.kb.changed], [0, "unknown"]);
  assert.match(unknown.json.warnings.join("\n"), /\. What changed since is not known: re-read the knowledge before relying on it$/);
});

test("the script is judged by the current build: a table that only the replaced one had is not known (B-330)", async () => {
  const extracted = withChoices(NEW_OPEN);
  const { tables, fields } = extracted.datasets;
  const more = {
    ...extracted,
    datasets: {
      ...extracted.datasets,
      tables: [...tables, ["t9", "x_acme_order", "Order", "", "global", "0"]],
      fields: [...fields, fields[0].with(0, "x_acme_order")],
    },
  };
  const at = replacing({ b: [more, extracted] });
  const script = path.join(tempDir("ai4snow-kb-"), "q.js");
  writeFileSync(script, 'var gr = new GlideRecord("x_acme_order");\ngr.query();\nreturn gr.getRowCount();');
  const run = async (...kb) => {
    const { json } = await runCli(["run", script, "-i", "b", "--dry-run", ...kb], { env: at.env });
    return json.analysis;
  };
  assert.deepEqual(await run("--kb", at.ids.b[0]), await run());
  assert.match(JSON.stringify(await run()), /x_acme_order/);
});

test("an id that no knowledge holds and a build of another instance exit 64 with their own messages and no request (B-330)", async () => {
  const at = replacing({ a: [withChoices(NEW_OPEN, { instanceId: "a".repeat(32) })], b: [withChoices(NEW_OPEN)] });
  const unknown = await at.refused("b", "20200101T000000Z-abcdef");
  const other = await at.refused("b", at.ids.a[0]);
  assert.match(
    unknown,
    /^no knowledge build 20200101T000000Z-abcdef is known for instance "b"\. Nothing was sent: look the schema up in its current knowledge$/,
  );
  assert.match(other, new RegExp(`^knowledge build ${at.ids.a[0]} is not a build of instance "b"; it is a build of "a"\\. Nothing was sent`));
  // The same once the other instance pruned it: its list still says whose it was.
  at.write("a", withChoices([["incident", "x"]], { instanceId: "a".repeat(32) }));
  at.write("a", withChoices([["incident", "y"]], { instanceId: "a".repeat(32) }));
  assert.equal(await at.refused("b", at.ids.a[0]), other);
  // Nothing shows whose a build is when the current one's meta.json does not read.
  const at2 = replacing({ b: [withChoices(NEW_OPEN), withChoices(NEW_OPEN)] });
  writeFileSync(path.join(at2.root("b"), BUILDS_DIR, at2.ids.b[1], "meta.json"), "{");
  await at2.refused("b", at2.ids.b[0]);
});

test("a replaced build of a clone, or one that is not shown to be of this instance, exits 64 (B-330)", async () => {
  const CLONE = { instanceId: "f".repeat(32) };
  for (const [what, before, after] of [
    ["another instance_id on the same host: a clone or a reset", {}, CLONE],
    ["another instance_name", { instanceName: "y" }, {}],
    ["the build before did not record an instance_id", { instanceId: "" }, {}],
    ["the current build does not record one", {}, { instanceId: "" }],
  ]) {
    const at = replacing({ b: [withChoices(NEW_OPEN, before), withChoices(NEW_OPEN, after)] });
    assert.match(await at.refused("b", at.ids.b[0]), /is not shown to be of the instance that the current knowledge of "b" describes/, what);
  }
  // Neither build records an instance_id: the host's key and the instance_name decide.
  const at = replacing({ b: [withChoices(NEW_OPEN, { instanceId: "" }), withChoices(NEW_OPEN, { instanceId: "" })] });
  assert.equal((await at.run("b", at.ids.b[0])).exit, 0);
});

test("identity decides, not the profile: another profile's build of the same instance runs, one's own build of another host does not (B-330)", async () => {
  const HOST = "dev1.service-now.com";
  const at = replacing({ a: [withChoices(NEW_OPEN)], b: [withChoices(NEW_OPEN)] }, { a: HOST, b: HOST });
  const { exit, json } = await at.run("b", at.ids.a[0]);
  assert.deepEqual([exit, json.kb.build_id, json.kb.changed], [0, at.ids.b[0], false]);

  const moved = replacing({ b: [withChoices(NEW_OPEN)] });
  writeInstance(moved.env, "b", { host: "b2.service-now.com" });
  moved.write("b", withChoices(NEW_OPEN), "b2.service-now.com");
  assert.match(await moved.refused("b", moved.ids.b[0]), /describes b1\.service-now\.com, but instance "b" now points at b2\.service-now\.com/);
});

test("a replaced build from before the list of builds: known while it is on disk, unknown once it is gone (B-330)", async () => {
  const at = replacing({ b: [withChoices(NEW_OPEN), withChoices([["incident", "Newer"]])] });
  const [older] = at.ids.b;
  // As versions before B-330 left it: no list, and a meta.json without contentHash and lineage.
  rmSync(path.join(at.root("b"), LINEAGE_FILE));
  for (const id of at.ids.b) {
    const file = path.join(at.root("b"), BUILDS_DIR, id, "meta.json");
    const { contentHash: _hash, lineage: _lineage, ...meta } = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify(meta));
  }
  const kept = await at.run("b", older);
  assert.deepEqual([kept.exit, kept.json.kb.changed], [0, "unknown"]);
  rmSync(path.join(at.root("b"), BUILDS_DIR, older), { recursive: true });
  assert.match(await at.refused("b", older), /^no knowledge build/);
  // The old flat layout has no id that --kb could name.
  assert.equal((await at.run("b", "legacy")).json.failure, "usage");
});

test("a replaced build that an older masking masked is refused, also when only its line is left (FIX-040, B-330)", async () => {
  const at = replacing({ b: [withChoices(NEW_OPEN), withChoices([["incident", "Newer"]])] });
  const [older, current] = at.ids.b;
  const file = path.join(at.root("b"), LINEAGE_FILE);
  writeFileSync(file, readFileSync(file, "utf8").replace(`"masking":${MASK_VERSION}`, `"masking":${MASK_VERSION - 1}`));
  rmSync(path.join(at.root("b"), BUILDS_DIR, older), { recursive: true });
  assert.match(
    await at.refused("b", older),
    new RegExp(`an older version of the masking masked it \\(masking ${MASK_VERSION - 1}, now ${MASK_VERSION}\\)\\. .* pass --kb ${current}$`),
  );
});

test("the warning names at most 20 tables and says how many more there are (B-330)", async () => {
  const many = Array.from({ length: 30 }, (_, n) => [`u_filler_${n + 1}`, "x"]);
  const at = replacing({ b: [withChoices(NEW_OPEN), withChoices([...NEW_OPEN, ...many])] });
  const { json } = await at.run("b", at.ids.b[0]);
  assert.equal(json.kb.changed.tables.length, 30);
  assert.match(json.warnings.join("\n"), /Changed since: the tables (u_filler_\d+, ){19}u_filler_\d+ and 10 more; the datasets choices\./);
});

test("without instance.json the host in meta.json decides: a profile that points elsewhere runs neither the current nor a replaced build (B-330)", async () => {
  const at = replacing({ b: [withChoices(NEW_OPEN), withChoices([["incident", "Newer"]])] });
  const [older, current] = at.ids.b;
  const dir = path.join(at.root("b"), BUILDS_DIR, current);
  rmSync(path.join(dir, "instance.json"));
  assert.equal((await at.run("b", older)).exit, 0, "the same host: it stays usable");
  assert.equal((await at.run("b", current)).exit, 0);
  writeInstance(at.env, "b", { host: "b2.service-now.com" });
  for (const id of [older, current])
    assert.match(await at.refused("b", id), /describes b1\.service-now\.com, but instance "b" now points at b2\.service-now\.com/);
  // An instance.json that names another host than meta.json is enough to refuse too.
  const kept = JSON.parse(readFileSync(path.join(at.root("b"), BUILDS_DIR, older, "instance.json"), "utf8"));
  writeInstance(at.env, "b");
  writeFileSync(path.join(dir, "instance.json"), JSON.stringify({ ...kept, key: "b2", host: "b2.service-now.com" }));
  for (const id of [older, current])
    assert.match(await at.refused("b", id), /describes b2\.service-now\.com, but instance "b" now points at b1\.service-now\.com/);
  rmSync(path.join(dir, "instance.json"));
  // With no host at all nothing shows whose the current build is.
  const file = path.join(dir, "meta.json");
  const { host: _host, identity: _identity, ...meta } = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...meta, host: "b1.service-now.com", identity: { key: "b1", instanceName: 7 } }));
  assert.match(await at.refused("b", older), /is not shown to be of the instance/, "a name that is no text is no failure");
  writeFileSync(file, JSON.stringify(meta));
  assert.match(await at.refused("b", older), /is not shown to be of the instance/);
  const own = await at.run("b", current);
  assert.deepEqual([own.exit, own.json.analysis?.knowledge], [0, undefined], "the current id runs as before, without the KB rules");
  assert.match(own.json.warnings.join("\n"), /the script was not checked against/);
});

test("with a current build whose tables are lost, no warning says that the script was checked (B-330)", async () => {
  const at = replacing({ b: [withChoices(NEW_OPEN), withChoices([["incident", "Newer"]])] });
  rmSync(path.join(at.root("b"), BUILDS_DIR, at.ids.b[1], "tables.tsv"));
  const { json } = await at.run("b", at.ids.b[0]);
  assert.match(json.warnings.join("\n"), /the run goes by the current build/);
  assert.doesNotMatch(json.warnings.join("\n"), /was checked against/);
});

test("a build from before a clone and the way back runs, and what changed since is unknown (B-330)", async () => {
  const CLONE = { instanceId: "f".repeat(32) };
  const builds = [withChoices(NEW_OPEN), withChoices([["incident", "x"]], CLONE), withChoices([["incident", "y"]]), withChoices([["incident", "z"]])];
  const at = replacing({ b: builds });
  const { exit, json } = await at.run("b", at.ids.b[0]);
  assert.deepEqual([exit, json.kb.changed], [0, "unknown"]);
});
