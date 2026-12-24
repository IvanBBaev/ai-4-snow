import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs, { chmodSync, copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { runCli, writeInstance } from "./support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";
import { keysetPage, pageRequest, plausible } from "./support/knowledge.mjs";
import { tempDir } from "./support/tmp.mjs";
import { ConfigError } from "../build/errors.js";
import { sharedKey } from "../build/identity.js";
import { DATASETS } from "../build/knowledge/extract.js";
import {
  IDENTITY_FILE,
  LIVE_FILE,
  LIVE_LOCK_FILE,
  STALE_FILE,
  assessStaleness,
  buildIdentity,
  dropCopiedFalse,
  identityHint,
  instanceKey,
  kbFullEveryDays,
  kbMaxAgeWarning,
  knowledgeAgeDays,
  nextFullReadAt,
  liveFor,
  liveRecord,
  parseIdentity,
  readLive,
  recordLive,
  recordProduction,
  saveLive,
  staleAdvice,
  staleMarkdown,
} from "../build/knowledge/identity.js";
import { acquireLock } from "../build/lock.js";
import { rawProductionRefusal } from "../build/raw-gate.js";
import { LINEAGE_FILE } from "../build/knowledge/lineage.js";
import { BUILDS_DIR, CURRENT_FILE, currentBuild, knowledgeDir, readIdentity, readMeta, writeKnowledge } from "../build/knowledge/store.js";

beforeEach(() => {
  process.env.AI4SNOW_HOME = tempDir("ai4snow-id-");
});

const env = () => ({ AI4SNOW_HOME: process.env.AI4SNOW_HOME });

const extracted = plausible({
  info: { instanceName: "acme_dev", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "", discoveredBy: "admin" },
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

// --- instanceKey: reviews/08 §2.2 (with §2.4 N1/N4) ---

const KEYS = [
  ["acme-dev.service-now.com", "acme-dev", "a ServiceNow host gives its label"],
  ["snow.acme.example", "snow-acme-example", "a custom domain gives the full host with dots as dashes"],
  ["ACME-Dev.Service-Now.COM", "acme-dev", "lowercased"],
  ["acme-dev.service-now.com.", "acme-dev", "a trailing root dot is ignored"],
  ["https://acme-dev.service-now.com", "acme-dev", "an origin gives its host"],
  ["acme-dev.service-now.com:443", "acme-dev", "a port is ignored"],
  ["eu.acme.service-now.com", "eu-acme-service-now-com", "only a single label before service-now.com is shortened"],
  ["acme.servicenowservices.com", "acme-servicenowservices-com", "other ServiceNow domains keep the full host"],
  ["kb.acme-corp.co.uk", "kb-acme-corp-co-uk", "custom domain with a multi-part TLD"],
  ["xn--bcher-kva.example", "xn--bcher-kva-example", "existing dash runs (punycode) are kept, so hosts stay distinct"],
  ["snow_dev.acme.example", "snow-dev-acme-example", "other characters become dashes"],
  ["con.service-now.com", "_con", "a Windows device name gets a leading _"],
  ["COM1.service-now.com", "_com1", "device names match case-insensitively"],
  ["lpt9.service-now.com", "_lpt9", "lpt0-9 are reserved"],
  ["aux.example", "aux-example", "only a whole key is checked against device names"],
  ["console.service-now.com", "console", "a device-name prefix is not reserved"],
];

for (const [host, key, why] of KEYS) {
  test(`instanceKey(${host}) = ${key}: ${why}`, () => {
    assert.equal(instanceKey(host), key);
  });
}

test("a key longer than 40 characters keeps its head plus --<hash6> of the host, deterministically", () => {
  const a = "platform-engineering-sandbox.eu-west.snow.example-corporation.example";
  const b = "platform-engineering-sandbox.eu-west.snow.example-corporation.example.org";
  const key = instanceKey(a);
  assert.equal(key.length <= 40, true);
  assert.match(key, /^platform-engineering-sandbox-eu--[0-9a-f]{6}$/);
  assert.equal(instanceKey(a), key);
  assert.notEqual(instanceKey(b), key, "hosts sharing the first 40 characters stay apart");
  const label = `${"a".repeat(50)}.service-now.com`;
  assert.match(instanceKey(label), /^a{32}--[0-9a-f]{6}$/);
});

test("every key is limited to [a-z0-9-] (with the reserved _ prefix) and at most 40 characters", () => {
  for (const host of [...KEYS.map(([h]) => h), "a".repeat(80) + ".example", "x-.-y.example"]) {
    const key = instanceKey(host);
    assert.match(key, /^_?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, host);
    assert.ok(key.length <= 40, host);
  }
});

test("a host without any usable character is a config error", () => {
  for (const host of ["", "  ", "...", "-.-"]) assert.throws(() => instanceKey(host), ConfigError, JSON.stringify(host));
});

test("FIX-245: sharedKey finds two hosts that differ but share an instance key; the same host twice is no clash", () => {
  for (const [first, second, key] of [
    ["[2001:db8::1]", "[2001:db8:1::]", "2001-db8-1"],
    ["dev.example.com", "dev-example.com", "dev-example-com"],
  ]) {
    assert.equal(instanceKey(first), instanceKey(second), "the key alone does not tell the two hosts apart");
    const profiles = [
      { name: "a", host: first },
      { name: "c", host: "other.example.com" },
      { name: "b", host: second },
    ];
    assert.deepEqual(sharedKey(profiles), { key, first: profiles[0], second: profiles[2] });
  }
  assert.equal(
    sharedKey([
      { name: "a", host: "dev.example.com" },
      { name: "b", host: "DEV.example.com." },
      { name: "c", host: "dev.example.com:443" },
    ]),
    undefined,
    "the same host, as the key and its binding read it",
  );
  assert.equal(
    sharedKey([
      { name: "a", host: "..." },
      { name: "b", host: "-.-" },
      { name: "c", host: "dev.example.com" },
    ]),
    undefined,
    "a host without a key is left out",
  );
});

// --- instance.json ---

const identityOf = (instance = "dev") => JSON.parse(readFileSync(path.join(currentBuild(instance).dir, IDENTITY_FILE), "utf8"));

test("writeKnowledge writes instance.json into the build: key, host, profile, created/updated and the fingerprint", () => {
  const meta = writeKnowledge("dev", "acme-dev.service-now.com", extracted, 10);
  const identity = identityOf();
  assert.deepEqual(identity, {
    format: 1,
    key: "acme-dev",
    host: "acme-dev.service-now.com",
    profiles: ["dev"],
    created: meta.discoveredAt,
    updated: meta.discoveredAt,
    fingerprint: { instanceName: "acme_dev", build: "glide-test", dictionaryCount: meta.counts.fields },
  });
  assert.equal("instanceId" in identity.fingerprint, false, "unverified properties stay absent");
  assert.deepEqual(readIdentity("dev"), identity);
  assert.deepEqual(
    readdirSync(knowledgeDir("dev")).sort(),
    [BUILDS_DIR, LINEAGE_FILE, CURRENT_FILE],
    "the folder stays named by profile; no build file at its root",
  );
});

test("a rebuild keeps created, moves updated and the fingerprint, and keeps the profiles seen", () => {
  const first = writeKnowledge("dev", "acme-dev.service-now.com", extracted, 10);
  const file = path.join(currentBuild("dev").dir, IDENTITY_FILE);
  writeFileSync(file, JSON.stringify({ ...identityOf(), profiles: ["dev-ro"], created: "2026-01-01T00:00:00.000Z" }));
  const second = writeKnowledge("dev", "acme-dev.service-now.com", { ...extracted, info: { ...extracted.info, build: "glide-next" } }, 10);
  const identity = identityOf();
  assert.equal(identity.created, "2026-01-01T00:00:00.000Z");
  assert.equal(identity.updated, second.discoveredAt);
  assert.deepEqual(identity.profiles, ["dev", "dev-ro"]);
  assert.equal(identity.fingerprint.build, "glide-next");
  assert.ok(Date.parse(second.discoveredAt) >= Date.parse(first.discoveredAt));
});

test("a profile re-pointed at another host starts a new identity", () => {
  writeKnowledge("dev", "acme-dev.service-now.com", extracted, 10);
  const file = path.join(currentBuild("dev").dir, IDENTITY_FILE);
  writeFileSync(file, JSON.stringify({ ...identityOf(), profiles: ["other"], created: "2026-01-01T00:00:00.000Z" }));
  const meta = writeKnowledge("dev", "snow.acme.example", extracted, 10);
  const identity = identityOf();
  assert.equal(identity.key, "snow-acme-example");
  assert.deepEqual(identity.profiles, ["dev"]);
  assert.equal(identity.created, meta.discoveredAt);
});

test("instance.json is published atomically with its build: a crash before publish keeps the previous identity", () => {
  writeKnowledge("dev", "acme-dev.service-now.com", extracted, 10);
  const before = readFileSync(path.join(currentBuild("dev").dir, IDENTITY_FILE), "utf8");
  let staged;
  assert.throws(
    () =>
      writeKnowledge("dev", "snow.acme.example", extracted, 10, undefined, {
        beforePublish: (id) => {
          staged = JSON.parse(readFileSync(path.join(knowledgeDir("dev"), BUILDS_DIR, id, IDENTITY_FILE), "utf8"));
          assert.equal(readIdentity("dev").key, "acme-dev", "readers still see the previous build's identity");
          throw new Error("simulated crash");
        },
      }),
    /simulated crash/,
  );
  assert.equal(staged.key, "snow-acme-example", "the new build carried its own instance.json");
  assert.equal(readFileSync(path.join(currentBuild("dev").dir, IDENTITY_FILE), "utf8"), before);
});

test("a missing, corrupt or unknown-format instance.json reads as no identity", () => {
  writeKnowledge("dev", "acme-dev.service-now.com", extracted, 10);
  const file = path.join(currentBuild("dev").dir, IDENTITY_FILE);
  const good = readFileSync(file, "utf8");
  for (const body of [
    "{",
    "[]",
    JSON.stringify({ ...JSON.parse(good), format: 2 }),
    JSON.stringify({ ...JSON.parse(good), profiles: "dev" }),
    JSON.stringify({ ...JSON.parse(good), fingerprint: { build: "x" } }),
    JSON.stringify({ ...JSON.parse(good), key: "" }),
    JSON.stringify({ ...JSON.parse(good), updated: 1 }),
    JSON.stringify({ ...JSON.parse(good), fingerprint: { ...JSON.parse(good).fingerprint, instanceId: 7 } }),
  ]) {
    writeFileSync(file, body);
    assert.equal(readIdentity("dev"), undefined, body);
    assert.equal(parseIdentity(body), undefined, body);
  }
  rmSync(file);
  assert.equal(readIdentity("dev"), undefined);
  assert.ok(readMeta("dev"), "the knowledge itself stays usable");
});

test("kb status of old knowledge without instance.json is ready, with a rebuild hint", async () => {
  writeKnowledge("dev", "acme-dev.service-now.com", extracted, 10);
  rmSync(path.join(currentBuild("dev").dir, IDENTITY_FILE));
  writeInstance(env(), "dev", { host: "acme-dev.service-now.com" });
  const { exit, json } = await runCli(["kb", "status", "-i", "dev"], { env: env() });
  assert.equal(exit, 0);
  assert.equal(json.status, "ready");
  assert.equal("identity" in json, false);
  assert.deepEqual(json.hints, [identityHint("dev")]);
  assert.match(json.hints[0], /ai-4-snow discover -i dev$/);
  const table = await runCli(["kb", "table", "incident", "-i", "dev"], { env: env() });
  assert.equal(table.exit, 0, "the Markdown views keep working");
});

test("old flat knowledge moved into a build is tolerated without instance.json", async () => {
  writeKnowledge("dev", "acme-dev.service-now.com", extracted, 10);
  const root = knowledgeDir("dev");
  const build = currentBuild("dev").dir;
  for (const name of readdirSync(build).filter((n) => n !== IDENTITY_FILE)) copyFileSync(path.join(build, name), path.join(root, name));
  rmSync(path.join(root, BUILDS_DIR), { recursive: true });
  rmSync(path.join(root, CURRENT_FILE));
  writeInstance(env(), "dev", { host: "acme-dev.service-now.com" });
  const { exit, json } = await runCli(["kb", "status", "-i", "dev"], { env: env() });
  assert.equal(exit, 0);
  assert.equal(json.status, "ready");
  assert.deepEqual(json.hints, [identityHint("dev")]);
});

test("kb status reports the identity of the current build", async () => {
  writeKnowledge("dev", "acme-dev.service-now.com", extracted, 10);
  writeInstance(env(), "dev", { host: "acme-dev.service-now.com" });
  const { exit, json } = await runCli(["kb", "status", "-i", "dev"], { env: env() });
  assert.equal(exit, 0);
  const { format, ...identity } = identityOf();
  assert.equal(format, 1);
  assert.deepEqual(json.identity, identity);
  assert.equal("hints" in json, false);
});

function fakeInstance(kb) {
  return fakeFetch(
    scriptsBackground((call) => {
      const script = call.body.get("script");
      if (script.includes("glide.sys.default.tz")) return scriptResult(kb.info)(call);
      const spec = DATASETS.find((d) => d.table === pageRequest(script).table);
      const rows = kb.datasets[spec.file];
      return scriptResult(rows ? keysetPage(rows, script) : { missing: true, rows: [] })(call);
    }),
  );
}

test("discover writes instance.json at discover time and reports the identity", async () => {
  writeInstance(env(), "dev", { host: "acme-dev.service-now.com" });
  const { exit, json } = await runCli(["discover", "-i", "dev"], { env: env(), fetchImpl: fakeInstance(extracted).fetchImpl });
  assert.equal(exit, 0, JSON.stringify(json));
  assert.equal(json.identity.key, "acme-dev");
  assert.equal(json.identity.host, "acme-dev.service-now.com");
  assert.deepEqual(json.identity.profiles, ["dev"]);
  assert.equal(json.identity.fingerprint.instanceName, "acme_dev");
  assert.deepEqual(readIdentity("dev").key, "acme-dev");
  assert.ok(readdirSync(json.dir).includes(IDENTITY_FILE));
});

test("buildIdentity is pure: profiles are de-duplicated in code-point order", () => {
  const previous = buildIdentity({
    profile: "b",
    host: "acme-dev.service-now.com",
    info: extracted.info,
    counts: { fields: 3 },
    now: "2026-01-01T00:00:00.000Z",
  });
  const next = buildIdentity({
    profile: "B",
    host: "ACME-DEV.service-now.com",
    info: extracted.info,
    counts: { fields: 4 },
    now: "2026-02-01T00:00:00.000Z",
    previous: { ...previous, profiles: ["b", "a"] },
  });
  assert.deepEqual(next.profiles, ["B", "a", "b"]);
  assert.equal(next.created, "2026-01-01T00:00:00.000Z");
  assert.equal(next.host, "acme-dev.service-now.com");
  assert.equal(next.fingerprint.dictionaryCount, 4);
});

// B-312: staleness of a build against the last live identity marker and its age.
const DAY = 86_400_000;
const TAKEN = Date.parse("2026-01-01T00:00:00.000Z");
const snapshot = {
  buildId: "20260101T000000Z-abcdef",
  host: "acme1.service-now.com",
  discoveredAt: new Date(TAKEN).toISOString(),
  platformBuild: "glide-a",
  identity: { instanceName: "acme_dev", instanceId: "id1" },
};
const seen = (extra = {}, at = TAKEN + 1000) => ({
  format: 1,
  at: new Date(at).toISOString(),
  host: "acme1.service-now.com",
  build: "glide-a",
  instanceName: "acme_dev",
  instanceId: "id1",
  ...extra,
});
const judge = (live, { now = TAKEN + DAY, meta = snapshot } = {}) => assessStaleness({ meta, live, now });

test("staleness: identity before build; a matching or absent marker is fresh", () => {
  assert.equal(judge(undefined), false);
  assert.equal(judge(seen()), false);
  assert.equal(judge(seen({ instanceName: "ACME_DEV" })), false, "instance_name compares case-insensitively");
  assert.equal(judge(seen({ instanceId: "id2" })).reason, "identity");
  assert.equal(judge(seen({ instanceName: "acme_prod", instanceId: undefined })).reason, "identity");
  assert.equal(judge(seen({ build: "glide-b" })).reason, "build");
  assert.equal(judge(seen({ build: "glide-b", instanceId: "id2" })).reason, "identity");
  assert.equal(judge(seen({ build: "glide-b" }), { now: TAKEN + 90 * DAY }).reason, "build");
  assert.equal(judge(seen(), { now: TAKEN + 365 * DAY }), false, "age alone is never stale (OD-16)");
});

test("staleness ignores a marker older than the build, from another host, or a value the build does not know", () => {
  assert.equal(judge(seen({ instanceId: "id2" }, TAKEN - 1000)), false);
  assert.equal(judge(seen({ instanceId: "id2", host: "acme2.service-now.com" })), false);
  assert.equal(judge(seen({ instanceId: "id2" }), { meta: { ...snapshot, identity: { instanceName: "acme_dev" } } }), false);
  assert.equal(judge(seen({ instanceId: "id1" }), { meta: { ...snapshot, host: "acme1" } }), false, "a bare stored host is the same instance");
});

test("a build without a date is never stale and has no age; one without an id is still named in the detail", () => {
  const clone = seen({ instanceId: "id2" });
  assert.equal(judge(clone, { meta: { ...snapshot, discoveredAt: "unknown" } }), false);
  assert.equal(knowledgeAgeDays("unknown", TAKEN), undefined);
  assert.equal(knowledgeAgeDays(snapshot.discoveredAt, TAKEN + 2.5 * DAY), 2);
  assert.match(judge(clone, { meta: { ...snapshot, buildId: "" } }).detail, /; knowledge the build was taken from instance_name "acme_dev", instance_id id1:/);
});

test("staleAdvice: only a changed instance says stop; a changed dictionary asks for a rebuild", () => {
  assert.match(staleAdvice("identity", "acme"), /: stop, tell the user .*ai-4-snow discover -i acme$/);
  assert.match(staleAdvice("schema", "acme"), /^the instance's dictionary changed .*: ask the user whether to rebuild it: ai-4-snow discover -i acme$/);
});

test("kbFullEveryDays: a positive number under either name, else 30; the new name counts when both are set", () => {
  assert.equal(kbFullEveryDays({}), 30);
  for (const name of ["AI4SNOW_KB_FULL_EVERY_DAYS", "AI4SNOW_KB_MAX_AGE_DAYS"]) {
    assert.equal(kbFullEveryDays({ [name]: "7" }), 7, name);
    assert.equal(kbFullEveryDays({ [name]: " 0.5 " }), 0.5, name);
    for (const bad of ["", " ", "0", "-1", "soon", "Infinity"]) assert.equal(kbFullEveryDays({ [name]: bad }), 30, `${name}=${bad}`);
  }
  const both = (days) => kbFullEveryDays({ AI4SNOW_KB_FULL_EVERY_DAYS: days, AI4SNOW_KB_MAX_AGE_DAYS: "7" });
  assert.equal(both("14"), 14);
  for (const bad of ["0", "-1", "soon"]) assert.equal(both(bad), 30, `${bad}: never the old name's value`);
  for (const empty of ["", " "]) assert.equal(both(empty), 7, "an empty variable is not set");
});

test("kbMaxAgeWarning: only for a set old name, and it says whether the old name counts", () => {
  for (const env of [{}, { AI4SNOW_KB_FULL_EVERY_DAYS: "7" }, { AI4SNOW_KB_MAX_AGE_DAYS: " " }]) assert.equal(kbMaxAgeWarning(env), undefined);
  for (const value of ["7", "soon"])
    assert.match(kbMaxAgeWarning({ AI4SNOW_KB_MAX_AGE_DAYS: value }), /is now AI4SNOW_KB_FULL_EVERY_DAYS: the old name still works/);
  assert.match(kbMaxAgeWarning({ AI4SNOW_KB_MAX_AGE_DAYS: "7", AI4SNOW_KB_FULL_EVERY_DAYS: "soon" }), /^AI4SNOW_KB_MAX_AGE_DAYS is ignored/);
  assert.match(kbMaxAgeWarning({ AI4SNOW_KB_MAX_AGE_DAYS: "7", AI4SNOW_KB_FULL_EVERY_DAYS: "" }), /the old name still works/);
});

test("nextFullReadAt counts from the last full discover, not from a refresh; undefined for a date that cannot be written", () => {
  const discoveredAt = "2026-12-10T10:00:00.000Z";
  assert.equal(nextFullReadAt({ discoveredAt }, 30), "2027-01-09T10:00:00.000Z");
  assert.equal(nextFullReadAt({ discoveredAt, refresh: { mode: "full", datasets: {} } }, 0.5), "2026-12-10T22:00:00.000Z");
  const refreshed = { discoveredAt, refresh: { mode: "incremental", fullAt: "2026-12-01T10:00:00.000Z", datasets: {} } };
  assert.equal(nextFullReadAt(refreshed, 30), "2026-12-31T10:00:00.000Z");
  assert.equal(nextFullReadAt({ discoveredAt }, 1e9), undefined);
  assert.equal(nextFullReadAt({ discoveredAt: "9999-12-30T10:00:00.000Z" }, 1), "9999-12-31T10:00:00.000Z");
  assert.equal(nextFullReadAt({ discoveredAt: "9999-12-30T10:00:00.000Z" }, 2), undefined, "a year of five digits");
  assert.equal(nextFullReadAt({ discoveredAt: "unknown" }, 30), undefined);
});

test("liveRecord needs an identity in the marker; recordLive keeps the build untouched and STALE.md in step", () => {
  assert.equal(liveRecord("Acme1.service-now.com", TAKEN, undefined, undefined), undefined);
  const live = liveRecord("Acme1.service-now.com", TAKEN, "glide-a", { instanceName: "acme_dev", sessionDomain: "d" });
  assert.deepEqual(live, { format: 1, at: new Date(TAKEN).toISOString(), host: "acme1.service-now.com", build: "glide-a", instanceName: "acme_dev" });
  writeKnowledge("acme", "acme1.service-now.com", extracted, 1);
  const build = currentBuild("acme");
  const files = readdirSync(build.dir).sort();
  const root = knowledgeDir("acme");
  const text = staleMarkdown("acme", "acme1", "acme1.service-now.com", build.id, { reason: "build", detail: "the instance runs glide-\u202eb" });
  assert.match(text, /stale=build/);
  assert.doesNotMatch(text, /[^\x20-\x7e\n]/, "ASCII only");
  recordLive(root, live, text);
  assert.deepEqual(readLive(root), live);
  assert.equal(readFileSync(path.join(root, STALE_FILE), "utf8"), text);
  recordLive(root, undefined, undefined);
  assert.equal(readdirSync(root).includes(STALE_FILE), false);
  assert.deepEqual(readLive(root), live, "no marker leaves live.json alone");
  assert.deepEqual(readdirSync(build.dir).sort(), files, "the build stays immutable");
  writeFileSync(path.join(root, LIVE_FILE), "{bad");
  assert.equal(readLive(root), undefined);
});

// FIX-020: live.json keeps the last record of each instance; a run against another host never clears one.
const other = (extra = {}, at = TAKEN + 2000) => seen({ host: "acme2.service-now.com", instanceName: "acme_test", instanceId: "id9", ...extra }, at);

test("FIX-020: each build is judged by its own instance's record, wherever live.json keeps it, never by another's", () => {
  assert.equal(judge({ ...other(), others: [seen({ instanceId: "id2" })] }).reason, "identity", "its own record, kept under others");
  assert.equal(judge({ ...other(), others: [seen()] }), false, "its own record, matching");
  assert.equal(judge(other()), false, "only another instance's record says nothing about it");
  const otherBuild = { ...snapshot, host: "acme2.service-now.com", identity: { instanceName: "acme_test", instanceId: "id9" } };
  assert.equal(
    judge({ ...seen({ instanceId: "id2" }), others: [other({ instanceId: "id8" })] }, { meta: otherBuild }).reason,
    "identity",
    "acme2's by acme2's",
  );
  assert.equal(judge({ ...seen({ instanceId: "id2" }), others: [other()] }, { meta: otherBuild }), false, "acme1's clone never makes acme2's build stale");
});

test("a live.json record whose host gives no key is no instance's, and does not hide the one kept beside it", () => {
  const live = { ...seen({ host: "---" }), others: [seen({ instanceId: "id2" })] };
  assert.equal(liveFor(live, snapshot.host), live.others[0]);
  assert.equal(liveFor(live, "---"), undefined);
  assert.equal(judge(live).reason, "identity");
});

test("a live.json record of another shape reads as none; among others it alone is dropped", () => {
  const root = tempDir("ai4snow-live-");
  const reads = (value) => (writeFileSync(path.join(root, LIVE_FILE), JSON.stringify(value)), readLive(root));
  for (const bad of [{ format: 2 }, { at: 1 }, { at: "soon" }, { host: null }, { build: 1 }, { instanceId: {} }]) {
    assert.equal(reads(seen(bad)), undefined, JSON.stringify(bad));
    assert.deepEqual(reads({ ...seen(), others: [seen(bad), other()] }), { ...seen(), others: [other()] }, JSON.stringify(bad));
  }
  assert.equal(reads([seen()]), undefined);
  // A time that does not parse is dropped, and the flag it stood beside stays.
  assert.deepEqual(reads(seen({ production: "true", productionAt: "soon", productionAnsweredAt: "soon" })), seen({ production: "true" }));
});

test("a mark changes the record of its own host only, and a true without a request time gives none", () => {
  const root = tempDir("ai4snow-mark-");
  const flag = { production: "false", productionAt: seen().at };
  writeFileSync(path.join(root, LIVE_FILE), JSON.stringify({ ...seen(flag), others: [other(flag)] }));
  const mark = { format: 1, host: "acme2.service-now.com", production: "true", at: new Date(TAKEN + 5000).toISOString() };
  writeFileSync(path.join(root, `${LIVE_FILE}.mark-0123456789abcdef`), JSON.stringify(mark));
  assert.deepEqual(readLive(root), { ...seen(flag), others: [other({ production: "true", productionAnsweredAt: mark.at })] });
});

test("a mark that is no regular file counts as unknown for every host, so --raw stays refused (FIX-318)", () => {
  const root = tempDir("ai4snow-mark-");
  const flag = { production: "false", productionAt: seen().at };
  writeFileSync(path.join(root, LIVE_FILE), JSON.stringify({ ...seen(flag), others: [other(flag)] }));
  assert.equal(rawProductionRefusal(readLive(root), snapshot.host, "dev"), undefined);
  mkdirSync(path.join(root, `${LIVE_FILE}.mark-0123456789abcdef`));
  const live = readLive(root);
  assert.deepEqual([live.production, live.others[0].production], [undefined, undefined]);
  for (const { host } of [live, live.others[0]]) assert.equal(rawProductionRefusal(live, host, "dev")?.details?.precondition?.kind, "production-unknown", host);
});

test("a folder whose marks cannot be listed: a stored false reads as unknown, so --raw stays refused", () => {
  const root = tempDir("ai4snow-mark-");
  saveLive(root, seen({ production: "false", productionAt: seen().at }));
  assert.equal(readLive(root).production, "false");
  const { readdirSync: realList } = fs;
  fs.readdirSync = function (name, ...rest) {
    if (name === root) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    return realList.call(this, name, ...rest);
  };
  syncBuiltinESMExports();
  try {
    assert.deepEqual(readLive(root), seen({ productionAnsweredAt: seen().at }));
    assert.equal(rawProductionRefusal(readLive(root), snapshot.host, "dev")?.details?.precondition?.kind, "production-unknown");
  } finally {
    fs.readdirSync = realList;
    syncBuiltinESMExports();
  }
});

test("a reading without a flag keeps a stored true that names no read time, at the time of its record", () => {
  const root = tempDir("ai4snow-live-");
  writeFileSync(path.join(root, LIVE_FILE), JSON.stringify(seen({ production: "true" })));
  const next = seen({}, TAKEN + 9000);
  saveLive(root, next, undefined, true);
  assert.deepEqual(readLive(root), { ...next, production: "true", productionAt: seen().at, productionAnsweredAt: seen().at });
});

test("FIX-020: an old single-record live.json reads for its own host only; a run against another host keeps it and its STALE.md", () => {
  writeKnowledge("acme", "acme1.service-now.com", extracted, 1);
  const root = knowledgeDir("acme");
  // live.json as a version before FIX-020 wrote it: one record, here a clone a run reported for acme1.
  const clone = seen({ instanceId: "id2" });
  writeFileSync(path.join(root, LIVE_FILE), JSON.stringify(clone));
  assert.deepEqual(readLive(root), clone);
  assert.equal(judge(readLive(root)).reason, "identity");
  assert.equal(judge(readLive(root), { meta: { ...snapshot, host: "acme2.service-now.com" } }), false, "it counts for its own host only");
  const text = staleMarkdown("acme", "acme1", "acme1.service-now.com", snapshot.buildId, judge(clone));
  writeFileSync(path.join(root, STALE_FILE), text);

  // A run against acme2 has nothing to say about acme1's build.
  const live = other();
  recordLive(root, live, undefined);
  assert.deepEqual(readLive(root), { ...live, others: [clone] });
  assert.equal(readFileSync(path.join(root, STALE_FILE), "utf8"), text, "STALE.md stays");
  assert.equal(judge(readLive(root)).reason, "identity", "acme1's build is still judged by acme1's record");

  // A run against acme1 that finds the build current again replaces acme1's record and clears STALE.md.
  const back = seen({}, TAKEN + 3000);
  recordLive(root, back, undefined);
  assert.deepEqual(readLive(root), { ...back, others: [live] });
  assert.equal(readdirSync(root).includes(STALE_FILE), false);
});

test("FIX-020: recordLive never removes a STALE.md it could not read", () => {
  writeKnowledge("acme", "acme1.service-now.com", extracted, 1);
  const root = knowledgeDir("acme");
  const file = path.join(root, STALE_FILE);
  writeFileSync(file, staleMarkdown("acme", "acme1", "acme1.service-now.com", snapshot.buildId, judge(seen({ instanceId: "id2" }))));
  // The knowledge's files are opened, then read by their handle (FIX-318).
  const { openSync: realOpen } = fs;
  fs.openSync = function (name, ...rest) {
    if (name === file) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    return realOpen.call(this, name, ...rest);
  };
  syncBuiltinESMExports();
  try {
    recordLive(root, seen({}, TAKEN + 3000), undefined);
  } finally {
    fs.openSync = realOpen;
    syncBuiltinESMExports();
  }
  assert.ok(readdirSync(root).includes(STALE_FILE));
});

test("FIX-020: live.json keeps one record per instance, the newest first, eight at most", () => {
  const root = tempDir("ai4snow-live-");
  const record = (n, at) => seen({ host: `acme${n}.service-now.com` }, TAKEN + at);
  for (let n = 1; n <= 10; n++) recordLive(root, record(n, n), undefined);
  recordLive(root, record(5, 11), undefined);
  const kept = readLive(root);
  assert.deepEqual(
    [kept, ...kept.others].map((r) => r.host),
    [5, 10, 9, 8, 7, 6, 4, 3].map((n) => `acme${n}.service-now.com`),
  );
});

test("a discover clears STALE.md: a fresh build matches the instance it was read from", () => {
  writeKnowledge("acme", "acme1.service-now.com", extracted, 1);
  const root = knowledgeDir("acme");
  writeFileSync(path.join(root, STALE_FILE), "stale");
  writeKnowledge("acme", "acme1.service-now.com", extracted, 1);
  assert.equal(readdirSync(root).includes(STALE_FILE), false);
  assert.match(readFileSync(path.join(currentBuild("acme").dir, "INDEX.md"), "utf8"), /If `STALE\.md` exists in the instance folder/);
});

test("FIX-221: a discover's reading drops the host's false unless it shows the same instance: the same instance_id, no other instance_name", () => {
  const HOST = "dev1.service-now.com";
  const at = (seconds) => Date.parse("2026-01-01T10:00:00Z") + seconds * 1000;
  const dev1 = { instanceName: "dev1", instanceId: "id-1" };
  const clone = { instanceName: "dev1-clone", instanceId: "id-2" };
  // What a wrapped run read before, and what a discover's info read reads after it.
  const stored = (production, identity) => liveRecord(HOST, at(9), "glide-a", identity, production, at(8));
  const read = (identity) => liveRecord(HOST, at(20), "glide-b", identity);
  const kind = (root) => rawProductionRefusal(readLive(root), HOST, "dev")?.details?.precondition?.kind;
  for (const [label, before, reading, drops] of [
    ["another instance_name", stored("false", dev1), read({ ...dev1, instanceName: "dev1-clone" }), true],
    ["another instance_id", stored("false", dev1), read({ ...dev1, instanceId: "id-2" }), true],
    ["a reading without instance_id", stored("false", dev1), read({ instanceName: "dev1" }), true],
    ["a record without instance_id", stored("false", { instanceName: "dev1" }), read(dev1), true],
    ["a record that names no instance", stored("false", undefined), read(dev1), true],
    ["the same instance, spelled another way", stored("false", dev1), read({ instanceName: " DEV1", instanceId: "ID-1 " }), false],
    ["the same instance_id, and no instance_name read", stored("false", dev1), read({ instanceId: "id-1" }), false],
    ["a true of another instance", stored("true", dev1), read(clone), false],
    ["a true with no instance_id on either side", stored("true", { instanceName: "dev1" }), read({ instanceName: "dev1" }), false],
    ["no flag", stored(undefined, dev1), read(clone), false],
  ]) {
    const root = tempDir("ai4snow-copied-");
    saveLive(root, before);
    saveLive(root, liveRecord("dev2.service-now.com", at(10), "glide-a", dev1, "false", at(10)));
    const file = readFileSync(path.join(root, LIVE_FILE), "utf8");
    const files = readdirSync(root).sort();
    assert.equal(dropCopiedFalse(root, reading), drops, label);
    const live = readLive(root);
    assert.equal(liveFor(live, "dev2.service-now.com")?.production, "false", `${label}: another host's record stays`);
    if (!drops) {
      assert.equal(readFileSync(path.join(root, LIVE_FILE), "utf8"), file, label);
      assert.deepEqual(readdirSync(root).sort(), files, `${label}: no lock is taken`);
      continue;
    }
    const { others: _others, ...own } = liveFor(live, HOST);
    assert.deepEqual(own, reading, label);
    assert.equal(kind(root), "production-unknown", label);
  }

  // Wrapped runs that read false on the instance before, and write after the drop, give way to it (FIX-195), every one of
  // them: the one that gave way leaves the drop's time, under the lock and through a mark alike.
  for (const path_ of ["the lock", "a mark"]) {
    const root = tempDir("ai4snow-copied-");
    saveLive(root, stored("false", dev1));
    if (path_ === "the lock") assert.equal(dropCopiedFalse(root, read(clone)), true);
    else {
      const busy = acquireLock(path.join(root, LIVE_LOCK_FILE));
      try {
        assert.equal(dropCopiedFalse(root, read(clone), { waitMs: 0 }), true);
      } finally {
        busy.release();
      }
    }
    saveLive(root, liveRecord(HOST, at(15), "glide-a", dev1, "false", at(14)));
    assert.equal(kind(root), "production-unknown", path_);
    saveLive(root, liveRecord(HOST, at(17), "glide-a", dev1, "false", at(16)));
    assert.equal(kind(root), "production-unknown", `${path_}: a second one gives way too`);
    // An unknown read answered before the drop, merged later as a mark, and a writer that read no flag, dated before it,
    // keep the drop's time too.
    const busy = acquireLock(path.join(root, LIVE_LOCK_FILE));
    try {
      assert.throws(() => saveLive(root, liveRecord(HOST, at(17), "glide-a", dev1, undefined), { waitMs: 0 }), /left as a mark/);
    } finally {
      busy.release();
    }
    saveLive(root, liveRecord(HOST, at(19), "glide-a", dev1, "false", at(18)));
    assert.equal(kind(root), "production-unknown", `${path_}: after an older unknown mark`);
    saveLive(root, liveRecord(HOST, at(16), "glide-a", dev1, undefined));
    saveLive(root, liveRecord(HOST, at(22), "glide-a", dev1, "false", at(19)));
    assert.equal(kind(root), "production-unknown", `${path_}: after a writer that read no flag`);
    // A refusal answered before the drop and left as a mark keeps the drop's time: a false sent before it gives way.
    const refusing = acquireLock(path.join(root, LIVE_LOCK_FILE));
    try {
      assert.throws(() => recordProduction(root, HOST, at(17), { waitMs: 0 }), /left as a mark/);
    } finally {
      refusing.release();
    }
    saveLive(root, liveRecord(HOST, at(23), "glide-a", dev1, "false", at(18)));
    assert.equal(kind(root), "production", `${path_}: after a refusal left as a mark`);
    saveLive(root, liveRecord(HOST, at(31), "glide-b", clone, "false", at(30)));
    assert.equal(kind(root), undefined, `${path_}: a wrapped run on the clone reads false`);
  }

  // The lock holder looks again: a refusal that lands between the first look and the lock stays (FIX-162).
  const raced = tempDir("ai4snow-copied-");
  saveLive(raced, stored("false", dev1));
  let landed = false;
  const between = () => {
    if (landed) return;
    landed = true;
    recordProduction(raced, HOST, at(19));
  };
  assert.equal(dropCopiedFalse(raced, read(clone), { afterJudging: between }), false);
  assert.equal(landed, true);
  assert.equal(kind(raced), "production");

  // A refusal that arrives as a mark between the first look and the lock is written in, never removed with the mark (FIX-211).
  const marks = (root) => readdirSync(root).filter((name) => name.startsWith("live.json.mark-"));
  const merged = tempDir("ai4snow-copied-");
  saveLive(merged, stored("false", dev1));
  let left = false;
  const leaveTrue = () => {
    if (left) return;
    left = true;
    const busy = acquireLock(path.join(merged, LIVE_LOCK_FILE));
    try {
      assert.throws(() => recordProduction(merged, HOST, at(19), { waitMs: 0 }), /left as a mark/);
    } finally {
      busy.release();
    }
  };
  assert.equal(dropCopiedFalse(merged, read(clone), { afterJudging: leaveTrue }), false);
  assert.equal(left, true);
  assert.deepEqual(marks(merged), []);
  assert.equal(JSON.parse(readFileSync(path.join(merged, LIVE_FILE), "utf8")).production, "true");

  // No live.json: nothing is written, no lock is taken. A held lock: the drop is left as an unknown mark that --raw honors,
  // live.json waits for the next writer, which merges it.
  const none = tempDir("ai4snow-copied-");
  assert.equal(dropCopiedFalse(none, read(clone)), false);
  assert.deepEqual(readdirSync(none), []);
  const held = tempDir("ai4snow-copied-");
  saveLive(held, stored("false", dev1));
  const file = readFileSync(path.join(held, LIVE_FILE), "utf8");
  const lock = acquireLock(path.join(held, LIVE_LOCK_FILE));
  try {
    assert.equal(dropCopiedFalse(held, read(clone), { waitMs: 0 }), true);
  } finally {
    lock.release();
  }
  assert.equal(readFileSync(path.join(held, LIVE_FILE), "utf8"), file);
  assert.equal(marks(held).length, 1);
  assert.equal(kind(held), "production-unknown");
  saveLive(held, liveRecord(HOST, at(15), "glide-a", dev1, "false", at(14)));
  assert.equal(kind(held), "production-unknown", "a false of the earlier instance, sent before the reading, gives way to the mark");
  assert.deepEqual(marks(held), []);
  saveLive(held, liveRecord(HOST, at(31), "glide-b", clone, "false", at(30)));
  assert.equal(kind(held), undefined, "a wrapped run on the clone reads false");

  // A live.json that is there but cannot be read is not taken for none: the drop throws (the discover gives a note).
  if (process.platform !== "win32" && process.getuid?.() !== 0) {
    const unreadable = tempDir("ai4snow-copied-");
    saveLive(unreadable, stored("false", dev1));
    chmodSync(path.join(unreadable, LIVE_FILE), 0);
    try {
      assert.throws(() => dropCopiedFalse(unreadable, read(clone)), { code: "EACCES" });
    } finally {
      chmodSync(path.join(unreadable, LIVE_FILE), 0o600);
    }
  }
});
