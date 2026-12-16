// B-305: instance info v2 (identity, dictionary fingerprint, domain separation), meta.json v2
// (buildId, platformBuild, release, identity, domainSeparated, datasetHashes) and v1 compatibility.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runCli, writeInstance } from "./support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";
import { keysetPage, pageRequest, plausible } from "./support/knowledge.mjs";
import { tempDir } from "./support/tmp.mjs";
import { DATASETS, checkInfo } from "../build/knowledge/extract.js";
import { IDENTITY_FILE, releaseOf } from "../build/knowledge/identity.js";
import { CURRENT_FILE, FORMAT_VERSION, currentBuild, knowledgeDir, metaHint, readMeta, writeKnowledge } from "../build/knowledge/store.js";

beforeEach(() => {
  process.env.AI4SNOW_HOME = tempDir("ai4snow-meta-");
});

const env = () => ({ AI4SNOW_HOME: process.env.AI4SNOW_HOME });
const HOST = "acme-dev.service-now.com";
const SYS_ID = "0123456789abcdef0123456789abcdef";

const INFO = {
  instanceName: "acme_dev",
  instanceId: SYS_ID,
  build: "glide-xanadu-07-02-2024__patch1-hotfix1-09-25-2024",
  war: "glide-xanadu-07-02-2024__patch1-hotfix1-09-25-2024.zip",
  timeZone: "UTC",
  dateFormat: "yyyy-MM-dd",
  timeFormat: "HH:mm:ss",
  dictCount: 285000,
  dictUpdated: "2026-11-30 10:11:12",
  domainSeparated: true,
  sessionDomain: "c90d4b084a362312013398f051272c0d",
  clock: "2026-12-01 08:00:00",
};

const extracted = plausible({
  info: INFO,
  warnings: [],
  datasets: {
    scopes: [["global", "global", "Global", "", "", "sys_scope", "", "1"]],
    tables: [["t1", "incident", "Incident", "", "global", "0"]],
    fields: [["incident", "number", "Number", "string", "", "40", "0", "0", "1", "1", "global"]],
    choices: [],
    script_includes: [],
    business_rules: [],
    client_scripts: [],
    ui_actions: [],
  },
});

// --- instance info ---

test("instance info v2 keeps identity, dictionary and domain separation fields and drops the user", () => {
  assert.deepEqual(checkInfo({ ...INFO, discoveredBy: "admin" }), INFO);
});

test("a provisional field the platform did not answer defaults; a wrong type is malformed", () => {
  const core = { instanceName: "dev1", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "" };
  assert.deepEqual(checkInfo(core), { ...core, instanceId: "", dictCount: -1, dictUpdated: "", domainSeparated: null, sessionDomain: "", clock: "" });
  assert.equal(checkInfo({ ...core, domainSeparated: null }).domainSeparated, null);
  for (const [key, value] of [
    ["instanceId", 7],
    ["dictCount", "285000"],
    ["dictCount", 1.5],
    ["dictCount", -2],
    ["dictUpdated", null],
    ["domainSeparated", "true"],
    ["sessionDomain", false],
    ["clock", 1],
  ]) {
    assert.equal(checkInfo({ ...core, [key]: value }), `${key} of the wrong type`, `${key}=${JSON.stringify(value)}`);
  }
});

test("release is family plus patch and hotfix, parsed from real build-tag shapes", () => {
  const shapes = [
    ["glide-washingtondc-12-20-2023__patch4-05-15-2024", "washingtondc-patch4"],
    ["glide-xanadu-07-02-2024__patch1-hotfix1-09-25-2024", "xanadu-patch1-hotfix1"],
    ["glide-yokohama-12-18-2024__patch0-01-08-2025", "yokohama-patch0"],
    ["glide-zurich-07-01-2025", "zurich"],
    ["glide-tokyo-06-21-2022__patch10-hotfix2b-07-19-2023", "tokyo-patch10-hotfix2b"],
    ["glide-vancouver-07-06-2023__patch7a-03-13-2024", "vancouver-patch7a"],
  ];
  for (const [tag, release] of shapes) assert.equal(releaseOf(tag), release, tag);
  assert.equal(releaseOf("custom", "glide-utah-12-21-2022__patch2-04-26-2023.zip"), "utah-patch2", "the war file when the tag does not parse");
  assert.equal(releaseOf("glide-test"), "");
});

// --- meta.json v2 ---

test("meta.json v2 records buildId, platformBuild, release, identity, domainSeparated and dataset hashes", () => {
  const meta = writeKnowledge("dev", HOST, extracted, 10);
  const build = currentBuild("dev");
  const stored = JSON.parse(readFileSync(path.join(build.dir, "meta.json"), "utf8"));
  assert.deepEqual(stored, meta);
  assert.equal(meta.format, 2);
  assert.equal(FORMAT_VERSION, 2);
  assert.equal(meta.buildId, build.id);
  assert.equal(readFileSync(path.join(knowledgeDir("dev"), CURRENT_FILE), "utf8").trim(), meta.buildId);
  assert.equal(meta.platformBuild, INFO.build);
  assert.equal(meta.release, "xanadu-patch1-hotfix1");
  assert.deepEqual(meta.identity, { key: "acme-dev", instanceName: "acme_dev", instanceId: SYS_ID });
  assert.equal(meta.domainSeparated, true);
  assert.ok(!("discoveredBy" in meta.info));
  assert.deepEqual(Object.keys(meta.datasetHashes).sort(), Object.keys(meta.counts).sort());
  for (const [file, hash] of Object.entries(meta.datasetHashes)) {
    assert.equal(
      hash,
      createHash("sha256")
        .update(readFileSync(path.join(build.dir, `${file}.tsv`)))
        .digest("hex"),
      file,
    );
  }
  assert.match(
    readFileSync(path.join(build.dir, "INDEX.md"), "utf8"),
    new RegExp(`Build \`${meta.buildId}\`.*\\(xanadu-patch1-hotfix1\\)[\\s\\S]*domain separated: yes`),
  );
});

test("instance.json takes the instance id and the instance's own dictionary fingerprint", () => {
  writeKnowledge("dev", HOST, extracted, 10);
  const identity = JSON.parse(readFileSync(path.join(currentBuild("dev").dir, IDENTITY_FILE), "utf8"));
  assert.deepEqual(identity.fingerprint, {
    instanceName: "acme_dev",
    instanceId: SYS_ID,
    build: INFO.build,
    dictionaryCount: 285000,
    dictionaryUpdated: INFO.dictUpdated,
  });
});

test("domain separation that could not be detected is recorded as null", () => {
  const meta = writeKnowledge("dev", HOST, { ...extracted, info: { ...INFO, domainSeparated: null } }, 10);
  assert.equal(meta.domainSeparated, null);
});

/** Rewrites the current build's meta.json as a v1 build wrote it (before B-305). */
function downgradeToV1() {
  const file = path.join(currentBuild("dev").dir, "meta.json");
  const {
    buildId: _b,
    platformBuild: _p,
    release: _r,
    identity: _i,
    domainSeparated: _d,
    datasetHashes: _h,
    info,
    ...rest
  } = JSON.parse(readFileSync(file, "utf8"));
  const { instanceId: _id, dictCount: _c, dictUpdated: _u, domainSeparated: _ds, sessionDomain: _s, ...v1Info } = info;
  writeFileSync(file, JSON.stringify({ ...rest, format: 1, info: { ...v1Info, discoveredBy: "admin" } }));
}

test("meta v1 knowledge still loads: the folder's build id, the release from its tag, nothing guessed", () => {
  writeKnowledge("dev", HOST, extracted, 10);
  downgradeToV1();
  const build = currentBuild("dev");
  const meta = readMeta("dev");
  assert.equal(meta.format, 1);
  assert.equal(meta.buildId, build.id);
  assert.equal(meta.platformBuild, INFO.build);
  assert.equal(meta.release, "xanadu-patch1-hotfix1");
  assert.equal(meta.domainSeparated, null);
  assert.equal(meta.info.dictCount, -1);
  assert.ok(!("discoveredBy" in meta.info));
});

test("kb status of meta v1 knowledge is ready, with a rebuild hint and no domainSeparated", async () => {
  writeInstance(env(), "dev", { host: HOST });
  writeKnowledge("dev", HOST, extracted, 10);
  downgradeToV1();
  const { exit, json } = await runCli(["kb", "status", "-i", "dev"], { env: env() });
  assert.equal(exit, 0);
  assert.equal(json.status, "ready");
  assert.equal(json.buildId, currentBuild("dev").id);
  assert.equal(json.release, "xanadu-patch1-hotfix1");
  assert.ok(!("domainSeparated" in json));
  assert.deepEqual(json.hints, [metaHint("dev")]);
  assert.match(metaHint("dev"), /ai-4-snow discover -i dev$/);
});

test("kb status of v2 knowledge reports buildId, release and domainSeparated without hints", async () => {
  writeInstance(env(), "dev", { host: HOST });
  const meta = writeKnowledge("dev", HOST, extracted, 10);
  const { json } = await runCli(["kb", "status", "-i", "dev"], { env: env() });
  assert.equal(json.buildId, meta.buildId);
  assert.equal(json.release, "xanadu-patch1-hotfix1");
  assert.equal(json.domainSeparated, true);
  assert.ok(!("hints" in json));
  assert.equal(json.kb.build_id, meta.buildId, "the kb object and meta v2 agree");
  assert.equal(json.kb.release, json.release);
});

test("discover records the info script's answer in meta v2 and reports buildId and domainSeparated", async () => {
  writeInstance(env(), "dev", { host: HOST });
  const instance = fakeFetch(
    scriptsBackground((call) => {
      const script = call.body.get("script");
      if (script.includes("glide.sys.default.tz")) return scriptResult({ ...INFO, domainSeparated: false })(call);
      const spec = DATASETS.find((d) => d.table === pageRequest(script).table);
      const rows = extracted.datasets[spec.file];
      return scriptResult(rows ? keysetPage(rows, script) : { missing: true, rows: [] })(call);
    }),
  );
  const { exit, json } = await runCli(["discover", "-i", "dev"], { env: env(), fetchImpl: instance.fetchImpl });
  assert.equal(exit, 0, JSON.stringify(json));
  const meta = readMeta("dev");
  assert.equal(json.buildId, meta.buildId);
  assert.equal(json.release, "xanadu-patch1-hotfix1");
  assert.equal(json.domainSeparated, false);
  assert.equal(meta.info.dictCount, 285000);
  assert.equal(meta.identity.instanceId, SYS_ID);
});
