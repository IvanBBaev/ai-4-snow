// B-025 (HISTORY-KEY-V2): one instance key for every store, fingerprint keys per instance key with a
// salt that `forget` destroys, a key per story, the identity binding, `doctor`'s key line and the
// old layouts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { cpSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  bindIdentity,
  bindingFile,
  compareFingerprints,
  deriveKey,
  destroySalt,
  destroyStoryKey,
  INSTALL_KEY_FILE,
  inventoryKeys,
  keyedFingerprint,
  readBinding,
  saltFile,
  storeKey,
  storyKey,
  storyKeyFile,
} from "../build/keys.js";
import { historyFile, readHistory } from "../build/history.js";
import { configHome } from "../build/config.js";
import { dataDir, runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { fakeFetch, scriptOutput, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";
import { keysetPage, pageRequest, plausible } from "./support/knowledge.mjs";
import { DATASETS } from "../build/knowledge/extract.js";
import { tempDir } from "./support/tmp.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const OLD_LAYOUT = path.join(here, "fixtures", "old-layouts", "data");
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();
const posix = process.platform !== "win32";

/** RFC 5869 by hand, so the vector does not lean on the implementation's own call. */
function hkdf(ikm, salt, info, length = 32) {
  const prk = hmac(salt, ikm);
  let block = Buffer.alloc(0);
  const out = [];
  for (let i = 1; Buffer.concat(out).length < length; i++) {
    block = hmac(prk, Buffer.concat([block, Buffer.from(info, "utf8"), Buffer.from([i])]));
    out.push(block);
  }
  return Buffer.concat(out).subarray(0, length);
}

function folders() {
  const root = tempDir("ai4snow-keys-");
  return { configDir: path.join(root, "config"), dataDir: path.join(root, "data") };
}

const INSTALL = "11".repeat(32);
const SALT = "22".repeat(32);

function seeded() {
  const dirs = folders();
  mkdirSync(dirs.configDir, { recursive: true });
  mkdirSync(path.join(dirs.dataDir, "state", "dev1"), { recursive: true });
  writeFileSync(path.join(dirs.configDir, INSTALL_KEY_FILE), `${INSTALL}\n`, { mode: 0o600 });
  writeFileSync(saltFile(dirs.dataDir, "dev1"), `${SALT}\n`, { mode: 0o600 });
  return dirs;
}

// --- Derivation ---

test("deriveKey is HKDF-SHA256 of the installation key with the key's salt and the info `ai-4-snow <purpose> v2\\0<key>`", () => {
  const dirs = seeded();
  const derived = deriveKey("history", "dev1", dirs, false);
  const expected = hkdf(Buffer.from(INSTALL, "hex"), Buffer.from(SALT, "hex"), "ai-4-snow history v2\0dev1");
  assert.deepEqual(derived.key, expected);
  assert.equal(derived.id, sha256(expected).slice(0, 8));
  // A fixed vector: a change of the derivation fails here even if the hand-written HKDF moved with it.
  assert.deepEqual([derived.key.toString("hex"), derived.id], ["ad11f18801e0290d88436096a27f8fe3268a1bc323fd8019efbfb1c8d5b924dd", "e669b58d"]);
  assert.equal(keyedFingerprint(derived, "1"), `${derived.id}:${hmac(expected, "1").toString("hex")}`);
  // Another purpose or another key: another derived key and id.
  assert.notEqual(deriveKey("journal", "dev1", dirs, false).id, derived.id);
  assert.throws(() => deriveKey("History v3", "dev1", dirs), /not a key purpose/);
  assert.throws(() => deriveKey("history", "../dev1", dirs), /not an instance key/);
});

test("storeKey is the instance key of the profile's host, never its name: aliases share it", () => {
  assert.equal(storeKey({ baseUrl: "https://dev1.service-now.com" }), "dev1");
  assert.equal(storeKey({ baseUrl: "https://DEV1.service-now.com/" }), "dev1");
  assert.equal(storeKey({ baseUrl: "https://sn.acme.example.com" }), "sn-acme-example-com");
});

test("without the installation key or the salt, nothing is derived unless asked to create them; created, both are 0600 in 0700 folders", () => {
  const dirs = folders();
  assert.equal(deriveKey("history", "dev1", dirs, false), undefined);
  assert.equal(existsSync(path.join(dirs.configDir, INSTALL_KEY_FILE)), false, "a read creates nothing");
  assert.equal(existsSync(saltFile(dirs.dataDir, "dev1")), false);
  mkdirSync(dirs.configDir, { recursive: true });
  const first = deriveKey("history", "dev1", dirs);
  assert.ok(first);
  assert.deepEqual(deriveKey("history", "dev1", dirs, false), first, "read back: the same key");
  assert.match(readFileSync(saltFile(dirs.dataDir, "dev1"), "utf8"), /^[0-9a-f]{64}\n$/);
  assert.deepEqual(readdirSync(path.dirname(saltFile(dirs.dataDir, "dev1"))), ["keys.salt"], "no temporary file stays");
  if (posix) {
    assert.equal(statSync(saltFile(dirs.dataDir, "dev1")).mode & 0o777, 0o600);
    assert.equal(statSync(path.dirname(saltFile(dirs.dataDir, "dev1"))).mode & 0o777, 0o700);
    assert.equal(statSync(path.join(dirs.configDir, INSTALL_KEY_FILE)).mode & 0o777, 0o600);
  }
  // Another instance key: its own salt, so an unrelated key and id.
  assert.notEqual(deriveKey("history", "prod1", dirs).id, first.id);
});

test("concurrent first uses create one installation key and one salt: every process derives the same key", async () => {
  for (let round = 0; round < 3; round++) {
    const dirs = folders();
    mkdirSync(dirs.configDir, { recursive: true });
    // A file URL: on Windows import() does not take an absolute path.
    const module = pathToFileURL(path.join(here, "..", "build", "keys.js")).href;
    // Every process waits for one moment, then creates the installation key and the salt at once.
    const start = Date.now() + 400;
    const code = `import(${JSON.stringify(module)}).then((k) => { while (Date.now() < ${start}); const d = k.deriveKey("history", "dev1", ${JSON.stringify(dirs)}); process.stdout.write(d ? d.id : "none"); });`;
    const ids = await Promise.all(
      Array.from(
        { length: 8 },
        () =>
          new Promise((resolve) => {
            const child = spawn(process.execPath, ["-e", code]);
            let out = "";
            let err = "";
            child.stdout.on("data", (chunk) => (out += chunk));
            child.stderr.on("data", (chunk) => (err += chunk));
            child.on("close", () => resolve(out || `error: ${err}`));
          }),
      ),
    );
    const seen = new Set(ids);
    assert.equal(seen.size, 1, [...seen].join(","));
    assert.match([...seen][0], /^[0-9a-f]{8}$/, "every process derived a key");
    assert.deepEqual(readdirSync(path.dirname(saltFile(dirs.dataDir, "dev1"))), ["keys.salt"], "no temporary name stays");
    assert.deepEqual(readdirSync(dirs.configDir), [INSTALL_KEY_FILE]);
  }
});

test("a creator killed between its link and its clean-up leaves a second link: the next read removes it and the salt still reads", () => {
  const dirs = seeded();
  const file = saltFile(dirs.dataDir, "dev1");
  const before = deriveKey("history", "dev1", dirs, false);
  const leftover = path.join(path.dirname(file), ".keys.salt.0123456789abcdef.tmp");
  linkSync(file, leftover);
  assert.deepEqual(inventoryKeys(dirs).badSalts, 1, "doctor writes nothing, so it sees the second link");
  assert.deepEqual(deriveKey("history", "dev1", dirs, false), before);
  assert.equal(existsSync(leftover), false);
  // A temporary name that is another file is never removed by a read; destroySalt removes every one.
  writeFileSync(leftover, `${SALT}\n`);
  deriveKey("history", "dev1", dirs, false);
  assert.equal(existsSync(leftover), true);
  linkSync(file, path.join(path.dirname(file), ".keys.salt.fedcba9876543210.tmp"));
  assert.equal(destroySalt(dirs.dataDir, "dev1"), true);
  assert.deepEqual(readdirSync(path.dirname(file)), [], "no copy of the destroyed salt stays");
});

test("the installation key is read as the salt is: a link, a FIFO or a folder gives no key and never blocks", (t) => {
  if (!posix) return t.skip("links and FIFOs as POSIX makes them");
  for (const plant of [
    (file) => (writeFileSync(`${file}.real`, `${INSTALL}\n`), symlinkSync(`${file}.real`, file)),
    (file) => spawnSync("mkfifo", [file]),
    (file) => mkdirSync(file),
  ]) {
    const dirs = seeded();
    const file = path.join(dirs.configDir, INSTALL_KEY_FILE);
    rmSync(file);
    plant(file);
    assert.equal(deriveKey("history", "dev1", dirs), undefined);
    assert.equal(inventoryKeys(dirs).install, "bad");
  }
});

test("a salt that is a link, a hard link, a FIFO, a folder or not 64 hex digits gives no key, and is never replaced", (t) => {
  const cases = [
    ["not hex", (file) => writeFileSync(file, "zz".repeat(32))],
    ["short", (file) => writeFileSync(file, "ab")],
    ["empty", (file) => writeFileSync(file, "")],
    ["a folder", (file) => mkdirSync(file)],
  ];
  if (posix) {
    cases.push(
      [
        "a symlink",
        (file) => {
          const target = path.join(path.dirname(file), "elsewhere");
          writeFileSync(target, `${SALT}\n`);
          symlinkSync(target, file);
        },
      ],
      [
        "a hard link",
        (file) => {
          const target = path.join(path.dirname(path.dirname(file)), "elsewhere");
          writeFileSync(target, `${SALT}\n`);
          linkSync(target, file);
        },
      ],
      [
        "a FIFO",
        (file) => {
          const made = spawnSync("mkfifo", [file]);
          if (made.status !== 0) t.diagnostic("mkfifo unavailable");
        },
      ],
    );
  }
  for (const [name, plant] of cases) {
    const dirs = seeded();
    const file = saltFile(dirs.dataDir, "dev1");
    if (existsSync(file)) renameSync(file, `${file}.gone`);
    plant(file);
    assert.equal(deriveKey("history", "dev1", dirs), undefined, name);
    assert.equal(inventoryKeys(dirs).badSalts, existsSync(file) || name === "a symlink" ? 1 : 0, name);
  }
});

// --- Fingerprints ---

test("fingerprints compare same or changed only under one key id; other ids, old per-profile HMACs and gaps are unknown", () => {
  const a = `0123abcd:${"a".repeat(64)}`;
  const b = `0123abcd:${"b".repeat(64)}`;
  const other = `89abcdef:${"a".repeat(64)}`;
  assert.equal(compareFingerprints(a, a), "same");
  assert.equal(compareFingerprints(a, b), "changed");
  assert.equal(compareFingerprints(a, other), "unknown", "never changed across keys");
  assert.equal(compareFingerprints("a".repeat(64), a), "unknown", "a B-252 per-profile HMAC");
  assert.equal(compareFingerprints("a".repeat(64), "a".repeat(64)), "unknown", "even two equal old ones");
  for (const gap of [undefined, null, "", "0123abcd:", "0123abcd:xyz", 7]) assert.equal(compareFingerprints(a, gap), "unknown", String(gap));
});

test("destroySalt: the same result fingerprints under a new key id, the old one compares unknown, other instance keys keep theirs", () => {
  const dirs = folders();
  mkdirSync(dirs.configDir, { recursive: true });
  const before = deriveKey("history", "dev1", dirs);
  const otherSalt = (deriveKey("history", "prod1", dirs), readFileSync(saltFile(dirs.dataDir, "prod1")));
  const old = keyedFingerprint(before, '{"n":1}');
  assert.equal(destroySalt(dirs.dataDir, "dev1"), true);
  assert.equal(destroySalt(dirs.dataDir, "dev1"), false, "nothing left to destroy");
  assert.equal(deriveKey("history", "dev1", dirs, false), undefined, "no key until a new salt is made");
  const after = deriveKey("history", "dev1", dirs);
  const fresh = keyedFingerprint(after, '{"n":1}');
  assert.notEqual(after.id, before.id);
  assert.equal(compareFingerprints(old, fresh), "unknown");
  assert.notEqual(old.split(":")[1], fresh.split(":")[1], "nothing links them");
  assert.deepEqual(readFileSync(saltFile(dirs.dataDir, "prod1")), otherSalt);
  if (posix) {
    // A link in the salt's place: only the link goes, never what it points to.
    const target = path.join(dirs.dataDir, "target");
    writeFileSync(target, "keep");
    destroySalt(dirs.dataDir, "dev1");
    symlinkSync(target, saltFile(dirs.dataDir, "dev1"));
    assert.equal(destroySalt(dirs.dataDir, "dev1"), true);
    assert.equal(readFileSync(target, "utf8"), "keep");
  }
});

// --- Story keys ---

test("a story key is 0600, created once, and gone with destroyStoryKey: its hashes cannot be made again", () => {
  const dirs = folders();
  const key = storyKey(dirs.dataDir, "dev1", "story-1");
  assert.equal(key.length, 32);
  const file = storyKeyFile(dirs.dataDir, "dev1", "story-1");
  const { ino, mtimeMs } = statSync(file);
  assert.deepEqual(storyKey(dirs.dataDir, "dev1", "story-1"), key, "created once, then read");
  assert.deepEqual([statSync(file).ino, statSync(file).mtimeMs], [ino, mtimeMs], "never rewritten");
  if (posix) {
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(path.dirname(file)).mode & 0o777, 0o700);
  }
  assert.notDeepEqual(storyKey(dirs.dataDir, "dev1", "story-2"), key, "a key per story");
  const valueHash = hmac(key, '"true"').toString("hex");
  assert.equal(destroyStoryKey(dirs.dataDir, "dev1", "story-1"), true);
  assert.equal(existsSync(file), false);
  assert.equal(storyKey(dirs.dataDir, "dev1", "story-1", false), undefined, "nothing to recompute the hashes with");
  const next = storyKey(dirs.dataDir, "dev1", "story-1");
  assert.notEqual(hmac(next, '"true"').toString("hex"), valueHash, "a new key makes unrelated hashes");
  assert.throws(() => storyKey(dirs.dataDir, "dev1", "../x"), /not a story id/);
  assert.throws(() => storyKey(dirs.dataDir, "dev1/..", "x"), /not an instance key/);
});

// --- The identity binding ---

test("the key is bound to the first instance_id; another one or another host behind the key is stale=identity; a full discover rebinds", () => {
  const { dataDir: home } = folders();
  const seen = (extra) => bindIdentity(home, "dev1", { host: "dev1.service-now.com", profile: "dev", now: () => Date.parse("2026-01-02T00:00:00Z"), ...extra });
  assert.deepEqual(seen({}), { stale: false });
  assert.deepEqual(
    readBinding(home, "dev1"),
    { v: 1, key: "dev1", host: "dev1.service-now.com", at: "2026-01-02T00:00:00.000Z", profiles: ["dev"] },
    "the host is bound before any instance_id",
  );
  assert.deepEqual(seen({ instanceId: "id-1" }), { stale: false });
  assert.deepEqual(
    readBinding(home, "dev1"),
    {
      v: 1,
      key: "dev1",
      host: "dev1.service-now.com",
      instanceId: "id-1",
      at: "2026-01-02T00:00:00.000Z",
      profiles: ["dev"],
    },
    "the first instance_id fills the binding in",
  );
  assert.deepEqual(
    seen({ instanceId: " ID-1 ", profile: "alias", host: "DEV1.service-now.com." }),
    { stale: false },
    "case, spaces and a trailing dot do not count",
  );
  assert.deepEqual(readBinding(home, "dev1").profiles, ["alias", "dev"], "the alias is recorded");
  const clone = seen({ instanceId: "id-2" });
  assert.equal(clone.stale.reason, "identity");
  assert.match(clone.stale.detail, /instance key "dev1" were bound at 2026-01-02T00:00:00.000Z to host dev1.service-now.com.*another instance_id/);
  assert.ok(!clone.stale.detail.includes("id-2") && !clone.stale.detail.includes("id-1"), "no instance_id value is echoed");
  assert.equal(readBinding(home, "dev1").instanceId, "id-1", "the first one stays");
  // Two hosts that give one key (the key keeps [a-z0-9-] only).
  const elsewhere = bindIdentity(home, "dev1", { host: "dev1-service-now.com", profile: "x", now: () => 0 });
  assert.match(elsewhere.stale.detail, /now reaches host dev1-service-now\.com/);
  // A full discover moves the binding, says so and destroys the salt: the new instance gets a new key id.
  mkdirSync(path.dirname(saltFile(home, "dev1")), { recursive: true });
  writeFileSync(saltFile(home, "dev1"), `${SALT}\n`);
  assert.deepEqual(seen({ instanceId: "id-2", rebind: true }), { stale: false, rebound: true });
  assert.equal(readBinding(home, "dev1").instanceId, "id-2");
  assert.equal(existsSync(saltFile(home, "dev1")), false);
  assert.deepEqual(seen({ instanceId: "id-2" }), { stale: false });
  // Two hosts that give one key, before any instance_id: the second host is stale too.
  const { dataDir: other } = folders();
  bindIdentity(other, "dev1", { host: "dev1.service-now.com", profile: "a", now: () => 0 });
  assert.equal(bindIdentity(other, "dev1", { host: "dev1-service-now.com", profile: "b", now: () => 0 }).stale.reason, "identity");
});

test("an instance_id that is no id is never stored or compared, and says so; a record that does not read is bound again with a note", () => {
  const { dataDir: home } = folders();
  const seen = (instanceId) => bindIdentity(home, "dev1", { host: "dev1.service-now.com", instanceId, profile: "dev", now: () => 0 });
  for (const bad of ["x".repeat(129), "id 1", "id\u202e1", "id\n1"]) {
    const result = seen(bad);
    assert.equal(result.stale, false);
    assert.match(result.notes[0], /reported an instance_id that is no id: the stores of instance key "dev1" were not checked against it/);
    assert.equal(readBinding(home, "dev1").instanceId, undefined);
  }
  assert.deepEqual(seen("x".repeat(128)), { stale: false }, "128 printable characters are an id");
  writeFileSync(
    bindingFile(home, "dev1"),
    JSON.stringify({ v: 1, key: "dev1", host: "dev1.service-now.com", instanceId: "x".repeat(20_000), at: "t", profiles: [] }),
  );
  mkdirSync(path.dirname(saltFile(home, "dev1")), { recursive: true });
  writeFileSync(saltFile(home, "dev1"), `${SALT}\n`);
  const again = seen("id-2");
  assert.match(again.notes[0], /identity record of instance key "dev1" did not read: it is bound again/);
  assert.match(again.notes[1], /fingerprint key of instance key "dev1" was replaced: its earlier fingerprints now compare as unknown/);
  assert.equal(readBinding(home, "dev1").instanceId, "id-2");
  assert.equal(existsSync(saltFile(home, "dev1")), false, "a salt of unknown origin goes with the record");
  // A record with a host or a time that holds a control character does not read either.
  writeFileSync(bindingFile(home, "dev1"), JSON.stringify({ ...readBinding(home, "dev1"), host: "dev1\u001b[2J" }));
  assert.equal(readBinding(home, "dev1"), undefined);
});

test("the binding names at most 32 profiles, is never written through a link, and an unreadable one is bound again", () => {
  const { dataDir: home } = folders();
  for (let i = 0; i < 40; i++)
    bindIdentity(home, "dev1", { host: "dev1.service-now.com", instanceId: "id-1", profile: `p${String(i).padStart(2, "0")}`, now: () => 0 });
  const profiles = readBinding(home, "dev1").profiles;
  assert.deepEqual(
    profiles,
    Array.from({ length: 32 }, (_, i) => `p${String(i).padStart(2, "0")}`),
    "the first 32, none evicted",
  );
  const { mtimeMs } = statSync(bindingFile(home, "dev1"));
  bindIdentity(home, "dev1", { host: "dev1.service-now.com", instanceId: "id-1", profile: "a-late-alias", now: () => 0 });
  assert.equal(statSync(bindingFile(home, "dev1")).mtimeMs, mtimeMs, "a full list is not rewritten");
  writeFileSync(bindingFile(home, "dev1"), "{not json");
  assert.equal(bindIdentity(home, "dev1", { host: "dev1.service-now.com", instanceId: "id-9", profile: "dev", now: () => 0 }).stale, false);
  assert.equal(readBinding(home, "dev1").instanceId, "id-9");
  if (posix) {
    const target = path.join(home, "target.json");
    writeFileSync(target, "keep");
    const file = bindingFile(home, "dev2");
    mkdirSync(path.dirname(file), { recursive: true });
    symlinkSync(target, file);
    assert.throws(() => bindIdentity(home, "dev2", { host: "dev2.service-now.com", instanceId: "id-1", profile: "dev", now: () => 0 }), {
      name: "LocalIoError",
    });
    assert.equal(readFileSync(target, "utf8"), "keep");
  }
});

// --- Through the CLI ---

/** A fake instance whose run returns `value` and whose meta marker reports `live`. */
const instance = (value, live = {}) =>
  fakeFetch(scriptsBackground(scriptOutput((m) => [`${m.result}${JSON.stringify(value)}`, `${m.meta}${JSON.stringify({ capture: {}, ...live })}`])));

const KNOWLEDGE = plausible({
  info: { instanceName: "a1", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "", discoveredBy: "admin" },
  warnings: [],
  datasets: {
    tables: [["t1", "incident", "Incident", "", "global", "0"]],
    fields: [["incident", "number", "Number", "string", "", "40", "0", "0", "1", "1", "global"]],
  },
});

/** A fake instance a discover reads, reporting `instanceId`; every row carries one update time, so an incremental refresh stays incremental. */
function pagingInstance(instanceId) {
  return fakeFetch(
    scriptsBackground((call) => {
      const script = call.body.get("script");
      if (script.includes("glide.sys.default.tz")) return scriptResult({ ...KNOWLEDGE.info, instanceId })(call);
      const { table } = pageRequest(script);
      const { file } = DATASETS.find((d) => d.table === table);
      return scriptResult(keysetPage(KNOWLEDGE.datasets[file] ?? [], script, { updated: "2026-11-01 10:00:00" }))(call);
    }),
  );
}

function cliSetup(profile = {}) {
  const env = testEnv();
  writeInstance(env, "a", profile);
  writeInstance(env, "b", { ...profile, host: "a1.service-now.com" });
  writeInstance(env, "c", { ...profile, host: "b1.service-now.com" });
  const script = path.join(tempDir("ai4snow-keys-cli-"), "q.js");
  writeFileSync(script, "return 1;");
  return { env, script };
}

const lastHmac = (env, name) =>
  readFileSync(historyFile(name, dataDir(env)), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((line) => line.kind === "finished")
    .at(-1).result.hmac;

test("two profiles on one host share one key and one salt, two hosts have two; a renamed profile keeps its key (AC 1)", async () => {
  const { env, script } = cliSetup();
  for (const name of ["a", "b", "c"]) assert.equal((await runCli(["run", script, "-i", name], { env, fetchImpl: instance({ n: 1 }).fetchImpl })).exit, 0);
  const salted = readdirSync(path.join(dataDir(env), "state")).filter((key) => existsSync(path.join(dataDir(env), "state", key, "keys.salt")));
  assert.deepEqual(salted.sort(), ["a1", "b1"]);
  assert.equal(lastHmac(env, "a"), lastHmac(env, "b"), "aliases: one key");
  assert.match(lastHmac(env, "a"), /^[0-9a-f]{8}:[0-9a-f]{64}$/);
  assert.equal(compareFingerprints(lastHmac(env, "a"), lastHmac(env, "c")), "unknown", "two hosts: two keys");
  const instances = path.join(configHome(env), "instances");
  renameSync(path.join(instances, "a.env"), path.join(instances, "renamed.env"));
  await runCli(["run", script, "-i", "renamed"], { env, fetchImpl: instance({ n: 1 }).fetchImpl });
  assert.equal(compareFingerprints(lastHmac(env, "renamed"), lastHmac(env, "b")), "same", "a renamed profile keeps its key");
});

test("a run reporting another instance_id for the key warns stale=identity and keeps the binding (AC 1)", async () => {
  // Confidential with its record (B-230): a suspected clone raises no class here, so no run says that one went up.
  const { env, script } = cliSetup({ dataClass: "none", auth: {} });
  const first = await runCli(["run", script, "-i", "a"], { env, fetchImpl: instance(1, { instanceId: "id-1" }).fetchImpl });
  assert.equal(first.json.warnings, undefined);
  const alias = await runCli(["run", script, "-i", "b"], { env, fetchImpl: instance(1, { instanceId: "id-1" }).fetchImpl });
  assert.equal(alias.json.warnings, undefined, "an alias of the same instance");
  const clone = await runCli(["run", script, "-i", "b"], { env, fetchImpl: instance(1, { instanceId: "id-2" }).fetchImpl });
  assert.equal(clone.exit, 0);
  const warning = clone.json.warnings.find((w) => w.startsWith("stale=identity: "));
  assert.match(warning, /stores of instance key "a1" were bound .* profile "b" now reaches another instance_id.*clone or reset suspected/);
  assert.equal(readBinding(dataDir(env), "a1").instanceId, "id-1");
  assert.deepEqual(readBinding(dataDir(env), "a1").profiles, ["a", "b"]);
  // Another host keeps its own binding.
  const other = await runCli(["run", script, "-i", "c"], { env, fetchImpl: instance(1, { instanceId: "id-2" }).fetchImpl });
  assert.equal(other.json.warnings, undefined);
});

test("while the key is stale a run's result gets no fingerprint; a full discover rebinds it under a new key id, an incremental one does not (M2)", async () => {
  const { env, script } = cliSetup();
  const run = (id) => runCli(["run", script, "-i", "a"], { env, fetchImpl: instance({ n: 1 }, { instanceId: id }).fetchImpl });
  await run("id-1");
  const before = lastHmac(env, "a");
  assert.match(before, /^[0-9a-f]{8}:/);
  const clone = await run("id-2");
  assert.ok(clone.json.warnings.some((w) => w.startsWith("stale=identity: ")));
  assert.equal(lastHmac(env, "a"), undefined, "no fingerprint under the other instance's key");
  // The suspected clone raised the class to confidential, where discover needs an authorisation record (B-230): a person confirms it first.
  const refused = await runCli(["discover", "-i", "a"], { env });
  assert.deepEqual([refused.exit, refused.json.failure], [3, "mandate"]);
  const confirmed = await runCli(["class", "-i", "a", "--lower", "--data-class", "synthetic"], { env, stdinIsTTY: true, stdin: "a\n" });
  assert.equal(confirmed.exit, 0, confirmed.stdout);
  const discover = (flags = []) => runCli(["discover", "-i", "a", ...flags], { env, fetchImpl: pagingInstance("id-2").fetchImpl });
  const full = await discover();
  assert.equal(full.exit, 0, full.stdout);
  assert.ok(full.json.warnings.some((w) => /bound the stores of instance key "a1" to the instance it read, under a new fingerprint key/.test(w)));
  assert.equal(readBinding(dataDir(env), "a1").instanceId, "id-2");
  await run("id-2");
  const after = lastHmac(env, "a");
  assert.match(after, /^[0-9a-f]{8}:/);
  assert.equal(compareFingerprints(before, after), "unknown", "the instances before and after are not linked");
  // An incremental discover against a binding of another instance (the knowledge itself is current): stale, no rebind.
  const file = bindingFile(dataDir(env), "a1");
  writeFileSync(file, JSON.stringify({ ...readBinding(dataDir(env), "a1"), instanceId: "id-0" }));
  const incremental = await discover(["--incremental"]);
  assert.equal(incremental.exit, 0, incremental.stdout);
  assert.equal(incremental.json.refresh.mode, "incremental");
  assert.ok(incremental.json.warnings.some((w) => w.startsWith("stale=identity: ")));
  assert.equal(readBinding(dataDir(env), "a1").instanceId, "id-0", "an incremental discover never rebinds");
});

test("the knowledge's own identity warning stands in for the store's: one warning, not two", async () => {
  const { env, script } = cliSetup();
  assert.equal((await runCli(["discover", "-i", "a"], { env, fetchImpl: pagingInstance("id-1").fetchImpl, now: () => Date.now() })).exit, 0);
  const clone = await runCli(["run", script, "-i", "a"], {
    env,
    fetchImpl: instance(1, { instanceId: "id-2", instanceName: "a1", build: "glide-test" }).fetchImpl,
    now: () => Date.now() + 1000,
  });
  assert.equal(clone.json.kb.stale.reason, "identity");
  assert.equal(clone.json.warnings.filter((w) => /clone or reset suspected/.test(w)).length, 1, clone.json.warnings.join("\n"));
  assert.ok(!clone.json.warnings.some((w) => w.startsWith("stale=identity: ")));
});

test("no key byte reaches a POST, stdout, stderr or any other file; doctor reports the key and the counts, never a value (AC 3, AC 4)", async () => {
  const { env, script } = cliSetup();
  const story = storyKey(dataDir(env), "a1", "story-1");
  const fakes = [];
  const outputs = [];
  for (const name of ["a", "c"]) {
    const fake = instance({ secret: "x" }, { instanceId: `id-${name}` });
    fakes.push(fake);
    const run = await runCli(["run", script, "-i", name], { env, fetchImpl: fake.fetchImpl });
    outputs.push(run.stdout, run.stderr);
  }
  const history = await runCli(["history", "list", "-i", "a"], { env });
  outputs.push(history.stdout);
  const doctor = await runCli(["doctor"], { env });
  outputs.push(doctor.stdout, doctor.stderr);
  const keys = doctor.json.checks.find((c) => c.check === "keys");
  assert.deepEqual([keys.status, keys.detail], ["ok", "the installation key is present; 2 instance salt(s), 1 story key(s)"]);
  // Every secret, and every key derived from them, in hex and in base64.
  const install = Buffer.from(readFileSync(path.join(configHome(env), INSTALL_KEY_FILE), "utf8").trim(), "hex");
  const salts = ["a1", "b1"].map((key) => Buffer.from(readFileSync(saltFile(dataDir(env), key), "utf8").trim(), "hex"));
  const derived = ["a1", "b1"].map((key) => deriveKey("history", key, { configDir: configHome(env), dataDir: dataDir(env) }, false).key);
  const secrets = [install, story, ...salts, ...derived].flatMap((bytes) => [bytes.toString("hex"), bytes.toString("base64")]);
  const bodies = fakes.flatMap((fake) => fake.calls.map((call) => call.body?.toString() ?? ""));
  const keyFiles = new Set([
    path.join(configHome(env), INSTALL_KEY_FILE),
    storyKeyFile(dataDir(env), "a1", "story-1"),
    ...["a1", "b1"].map((k) => saltFile(dataDir(env), k)),
  ]);
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (!keyFiles.has(full)) files.push(readFileSync(full, "utf8"));
    }
  };
  walk(env.AI4SNOW_HOME);
  for (const secret of secrets)
    for (const [where, texts] of [
      ["a POST", bodies],
      ["the output", outputs],
      ["a file", files],
    ])
      assert.ok(!texts.some((text) => text.includes(secret)), `a key byte in ${where}`);
});

test("doctor warns about an unusable salt or story key and a loose installation key, by count only", async (t) => {
  const { env, script } = cliSetup();
  await runCli(["run", script, "-i", "a"], { env, fetchImpl: instance(1).fetchImpl });
  writeFileSync(saltFile(dataDir(env), "a1"), "damaged");
  mkdirSync(path.dirname(storyKeyFile(dataDir(env), "a1", "s")), { recursive: true });
  writeFileSync(storyKeyFile(dataDir(env), "a1", "s"), "x");
  const { json } = await runCli(["doctor"], { env });
  const keys = json.checks.find((c) => c.check === "keys");
  assert.equal(keys.status, "warn");
  assert.match(keys.detail, /0 instance salt\(s\), 0 story key\(s\); 1 salt\(s\) unusable.*; 1 story key\(s\) unusable/);
  assert.ok(!keys.detail.includes("damaged"));
  if (!posix) return t.diagnostic("modes are POSIX only");
  const env2 = cliSetup().env;
  await runCli(["run", script, "-i", "a"], { env: env2, fetchImpl: instance(1).fetchImpl });
  const { chmodSync } = await import("node:fs");
  chmodSync(path.join(configHome(env2), INSTALL_KEY_FILE), 0o644);
  const loose = (await runCli(["doctor"], { env: env2 })).json.checks.find((c) => c.check === "keys");
  assert.equal(loose.status, "warn");
  assert.match(loose.detail, /readable or writable by others/);
  assert.match(loose.hint, /chmod 600/);
});

test("a data folder in the old layouts reads without an error, and its per-profile fingerprints compare unknown (AC 4)", async () => {
  const env = testEnv();
  writeInstance(env, "dev", { host: "example.service-now.com" });
  cpSync(OLD_LAYOUT, dataDir(env), { recursive: true });
  const oldId = "00000000-0000-4000-8000-000000000001";
  const list = await runCli(["history", "list", "-i", "dev"], { env });
  assert.equal(list.exit, 0, list.stdout);
  assert.deepEqual(
    list.json.entries.map((entry) => entry.id),
    [oldId],
  );
  const shown = await runCli(["history", "show", oldId, "-i", "dev"], { env });
  assert.equal(shown.exit, 0, shown.stdout);
  const old = shown.json.entry.finished.result.hmac;
  assert.match(old, /^[0-9a-f]{64}$/, "kept as it was: not migrated");
  const status = await runCli(["kb", "status", "-i", "dev"], { env });
  assert.notEqual(status.exit, 70, status.stdout);
  const doctor = await runCli(["doctor", "-i", "dev"], { env });
  assert.deepEqual(doctor.json.checks.find((c) => c.check === "keys").status, "ok");
  const script = path.join(tempDir("ai4snow-keys-old-"), "q.js");
  writeFileSync(script, "return {note: 'x'};");
  const run = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: instance({ note: "x" }).fetchImpl });
  assert.equal(run.exit, 0, run.stdout);
  const fresh = lastHmac(env, "dev");
  assert.match(fresh, /^[0-9a-f]{8}:[0-9a-f]{64}$/);
  assert.equal(compareFingerprints(old, fresh), "unknown");
  const after = await runCli(["history", "list", "-i", "dev"], { env });
  assert.deepEqual(after.json.entries.map((entry) => entry.id).includes(oldId), true, "every old entry is kept");
  assert.ok(existsSync(path.join(dataDir(env), "stories", "example", "story-1", "journal.jsonl")), "an old story folder is left as it is");
});

test("a deleted identity record never carries the old salt over to the instance seen next: its key id changes", () => {
  const dirs = seeded();
  const seen = (instanceId) => bindIdentity(dirs.dataDir, "dev1", { host: "dev1.service-now.com", instanceId, profile: "dev", now: () => 0 });
  seen("id-1");
  const before = deriveKey("history", "dev1", dirs).id;
  rmSync(bindingFile(dirs.dataDir, "dev1"));
  assert.equal(seen("id-2").stale, false);
  const after = deriveKey("history", "dev1", dirs).id;
  assert.notEqual(after, before);
  assert.equal(seen("id-2").notes, undefined, "once bound, nothing more is replaced");
  assert.equal(deriveKey("history", "dev1", dirs).id, after);
});

test("FIX-161: a run reporting another instance_id records staleIdentity with it, and reads unknown in both its lines", async () => {
  const { env, script } = cliSetup({ dataClass: "none", auth: {} });
  const run = (id) => runCli(["run", script, "-i", "a"], { env, fetchImpl: instance(1, { instanceId: id }).fetchImpl });
  await run("id-1");
  await run("id-2");
  const [own, clone] = readHistory("a", dataDir(env));
  assert.match(own.started.scriptHmac, /^[0-9a-f]{8}:[0-9a-f]{64}$/);
  assert.equal(own.finished.staleIdentity, undefined);
  assert.deepEqual(clone.finished.staleIdentity, { instanceId: "id-2" });
  assert.equal(clone.started.scriptHmac, undefined);
  assert.equal(clone.scriptHmac, undefined);
  assert.equal(compareFingerprints(own.started.scriptHmac, clone.started.scriptHmac), "unknown");
  const raw = readFileSync(historyFile("a", dataDir(env)), "utf8");
  assert.match(raw, /"scriptHmac":"[0-9a-f]{8}:[0-9a-f]{64}"/, "the clone's started line keeps its fingerprint on disk");
  const shown = await runCli(["history", "show", clone.id, "-i", "a"], { env });
  assert.equal(JSON.stringify(shown.json).includes("scriptHmac"), false);
});
