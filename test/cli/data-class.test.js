// The data class and role of a profile (B-271; OD-31 C6, C13): `add` records them, `class --lower` is a person's,
// a hand edit never lowers the class in force, a suspected clone or the production flag raises it, and every
// listed output shows both. The raise of every registered store is in test/policy.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { classFile, observeInstance, readClassRecord, writeClassRecord } from "../../build/class-record.js";
import { addCommand, syncClasses } from "../../build/flags/add.js";
import { readHistory } from "../../build/history.js";
import { discover } from "../../build/knowledge/discover.js";
import { CHECKPOINT_FILE, stagingDir } from "../../build/knowledge/staging.js";
import { knowledgeDir, lockFile, writeKnowledge } from "../../build/knowledge/store.js";
import { acquireLock } from "../../build/lock.js";
import { createRuntime, loadSeed, scriptsPageAnswer } from "../../eval/fake-glide/index.mjs";
import { authLines, dataDir, FIXED_NOW, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptOutput, scriptsBackground } from "../support/fake-fetch.mjs";
import { knowledgeFixture } from "../support/knowledge.mjs";
import { tempDir } from "../support/tmp.mjs";

const PDI = "dev12345.service-now.com";
const OTHER = "example.service-now.com";
const TTY = { stdinIsTTY: true };

const profileOf = (env, name) => readFileSync(path.join(env.AI4SNOW_HOME, "instances", `${name}.env`), "utf8");
const exists = (env, name) => existsSync(path.join(env.AI4SNOW_HOME, "instances", `${name}.env`));
const recordOf = (env, name) => readClassRecord(dataDir(env), name).record;
const add = (env, host, extra = [], options = {}) => runCli(["add", "qa", "--host", host, "--user", "admin", ...extra], { env, ...options });
/** What `instances` shows of one profile: the class and role in force. */
const shown = async (env, name) => {
  const { json } = await runCli(["instances"], { env });
  const { dataClass, role } = json.instances.find((instance) => instance.name === name);
  return { dataClass, role, warnings: json.warnings ?? [] };
};
/** A run whose meta marker reports `live`. */
const reporting = (live) => fakeFetch(scriptsBackground(scriptOutput((m) => [`${m.result}1`, `${m.meta}${JSON.stringify({ capture: {}, ...live })}`])));
const runOn = (env, name, live) => runCli(["run", "-", "-i", name], { env, stdin: "return 1;", fetchImpl: reporting(live).fetchImpl });

test("add without a terminal and without --data-class records confidential with a warning; with it, that class (AC 1)", async () => {
  const env = testEnv();
  const { exit, json } = await add(env, PDI);
  assert.equal(exit, 0);
  assert.deepEqual([json.dataClass, json.role], ["confidential", "undeclared"], "a PDI host is only a proposal, for a person");
  assert.deepEqual(json.warnings, ['no --data-class was given, so "qa" is confidential; a person lowers it with ai-4-snow class -i qa --lower']);
  assert.match(profileOf(env, "qa"), /^SN_PROTECTED=true\nSN_DATA_CLASS=confidential\n$/m);
  for (const dataClass of ["synthetic", "internal", "confidential"]) {
    const given = testEnv();
    const out = await add(given, OTHER, ["--data-class", dataClass, "--env", "dev"]);
    assert.deepEqual([out.exit, out.json.dataClass, out.json.role, out.json.warnings], [0, dataClass, "dev", undefined]);
    assert.match(profileOf(given, "qa"), new RegExp(`SN_DATA_CLASS=${dataClass}\nSN_ENVIRONMENT=dev\n$`));
    const at = new Date(FIXED_NOW).toISOString();
    assert.deepEqual(recordOf(given, "qa"), { v: 1, dataClass, role: "dev", confirmedAt: at, confirmedBy: "add", applied: dataClass });
    assert.deepEqual(await shown(given, "qa"), { dataClass, role: "dev", warnings: [] });
  }
});

test("add at a terminal asks for the class, and the proposal follows the host and the role (AC 1)", async () => {
  const cases = [
    [PDI, [], "\n", "synthetic", /Class \[synthetic, a personal developer instance\]:/],
    [PDI, [], "internal\n", "internal", /Class \[synthetic/],
    [PDI, ["--env", "clone"], "\n", "confidential", /Class \[confidential, as its role is clone\]:/],
    [OTHER, [], "\npublic\nInternal\r\n", "internal", /Class:/],
    [OTHER, ["--env", "staging"], "\n", "confidential", /as its role is staging/],
  ];
  for (const [host, extra, stdin, dataClass, prompt] of cases) {
    const env = testEnv();
    const { exit, json, stderr, stdout } = await add(env, host, extra, { ...TTY, stdin });
    assert.deepEqual([exit, json.dataClass, json.warnings], [0, dataClass, undefined], stdin);
    assert.match(stderr, prompt);
    assert.doesNotMatch(stdout, /Class:|Class \[/, "the question is on stderr: stdout holds one JSON document");
  }
  // No question when the class is given.
  const given = await add(testEnv(), PDI, ["--data-class", "internal"], TTY);
  assert.deepEqual([given.exit, given.json.dataClass, given.stderr], [0, "internal", ""]);
  // No answer, or three that are no class: nothing is written.
  for (const [stdin, message] of [
    ["", /the input ended before an answer/],
    ["a\nb\nc\nsynthetic\n", /no class was chosen/],
    [`${"x".repeat(5000)}\n`, /the answer is too long/],
  ]) {
    const env = testEnv();
    const { exit, json } = await add(env, OTHER, [], { ...TTY, stdin });
    assert.deepEqual([exit, json.failure], [64, "usage"]);
    assert.match(json.message, message);
    assert.deepEqual([exists(env, "qa"), existsSync(dataDir(env))], [false, false]);
  }
});

test("add refuses a bad class or role, and --unprotected for UAT or staging with real data", async () => {
  for (const [extra, message] of [
    [["--data-class", "public"], '--data-class takes synthetic, internal, confidential, not "public"'],
    [["--env", "production"], '--env takes dev, test, uat, staging, clone, not "production"'],
    [["--env", "uat", "--unprotected"], "a uat instance with real data is protected: drop --unprotected"],
    [["--env", "staging", "--unprotected", "--data-class", "confidential"], "a staging instance with real data is protected: drop --unprotected"],
  ]) {
    const env = testEnv();
    const { exit, json } = await add(env, OTHER, extra);
    assert.deepEqual([exit, json.message], [64, message]);
    assert.equal(exists(env, "qa"), false);
  }
  // Without real data UAT may be writable, and a dev instance refreshed from production is writable and confidential.
  const uat = testEnv();
  assert.equal((await add(uat, OTHER, ["--env", "uat", "--unprotected", "--data-class", "internal"])).exit, 0);
  const dev = testEnv();
  assert.deepEqual((await add(dev, OTHER, ["--env", "dev", "--unprotected"])).json.dataClass, "confidential");
  assert.match(profileOf(dev, "qa"), /SN_PROTECTED=false\nSN_DATA_CLASS=confidential\nSN_ENVIRONMENT=dev\n/);
});

test("add --writes refuses not-built until B-948 switches it on; then story-only writes the line and another value exits 64 (AC 5)", async () => {
  const env = testEnv();
  const { exit, json } = await add(env, OTHER, ["--writes", "story-only"]);
  assert.deepEqual([exit, json.reason, json.notBuilt], [3, "not-built", "B-948"]);
  assert.match(json.message, /add --writes/);
  assert.equal(exists(env, "qa"), false);
  const ctx = (writes) => ({
    args: ["qa"],
    values: { host: OTHER, user: "admin", "data-class": "synthetic", writes },
    deps: { env, now: () => FIXED_NOW },
    io: { stdin: [], stdinIsTTY: false, stderr: { write: () => undefined } },
    home: dataDir(env),
  });
  for (const bad of ["all", "", "STORY-ONLY"]) await assert.rejects(addCommand(ctx(bad), { writes: true }), (error) => error.exit === 64, bad);
  assert.equal(exists(env, "qa"), false);
  await addCommand(ctx("story-only"), { writes: true });
  assert.match(profileOf(env, "qa"), /\nSN_WRITES=story-only\n$/);
});

test("add over the record an earlier profile of the name left keeps its higher class without a person, and what it left is still to sweep", async () => {
  const env = testEnv();
  await add(env, OTHER, ["--data-class", "confidential"]);
  rmSync(path.join(env.AI4SNOW_HOME, "instances", "qa.env"));
  const again = await add(env, OTHER, ["--data-class", "synthetic"]);
  assert.equal(again.json.dataClass, "confidential");
  assert.match(again.json.warnings[0], /an earlier profile "qa" was confirmed as confidential, which stays/);
  rmSync(path.join(env.AI4SNOW_HOME, "instances", "qa.env"));
  const person = await add(env, OTHER, [], { ...TTY, stdin: "synthetic\n" });
  assert.equal(person.json.dataClass, "synthetic");
  rmSync(path.join(env.AI4SNOW_HOME, "instances", "qa.env"));
  await add(env, OTHER, ["--data-class", "confidential"]);
  assert.equal(recordOf(env, "qa").applied, "synthetic", "what the synthetic profile kept is removed by the next asking command");
});

test("add without a terminal never ends a suspected clone or a production flag an earlier profile's record holds", async () => {
  for (const seen of [{ clone: { at: "x", signals: ["instance-id"], marks: { instanceId: "b" } } }, { production: "x" }]) {
    const env = testEnv();
    writeClassRecord(dataDir(env), "qa", { v: 1, dataClass: "synthetic", role: "dev", confirmedAt: "x", confirmedBy: "add", applied: "synthetic", ...seen });
    const { json } = await add(env, OTHER, ["--data-class", "synthetic"]);
    assert.equal(json.dataClass, "confidential");
    assert.deepEqual([recordOf(env, "qa").dataClass, recordOf(env, "qa").applied], ["confidential", "synthetic"]);
  }
});

test("a hand edit that lowers the class leaves the confirmed class in force, with a warning (AC 2)", async () => {
  const env = testEnv();
  const file = writeInstance(env, "dev", { dataClass: "confidential" });
  assert.equal((await runOn(env, "dev", {})).exit, 0);
  assert.deepEqual([recordOf(env, "dev").dataClass, recordOf(env, "dev").confirmedBy], ["confidential", "profile"], "the first run records the declared class");
  writeFileSync(file, readFileSync(file, "utf8").replace("=confidential", "=synthetic"), { mode: 0o600 });
  const warning =
    "dev: the profile says synthetic, lower than the confirmed class confidential, which counts: a person lowers it with ai-4-snow class -i dev --lower";
  assert.deepEqual(await shown(env, "dev"), { dataClass: "confidential", role: "undeclared", warnings: [warning] });
  const run = await runOn(env, "dev", {});
  const noRecord = "dev is confidential and has no valid authorisation record (none): discover and the opt-ins are refused";
  assert.deepEqual(run.json.warnings, [warning, noRecord]);
  const dry = await runCli(["run", "-", "-i", "dev", "--dry-run"], { env, stdin: "return 1;" });
  assert.equal(dry.json.target.dataClass, "confidential");
  const { json } = await runCli(["doctor", "-i", "dev"], { env });
  const profile = json.checks.find(({ check }) => check === "profile");
  assert.deepEqual([profile.status, profile.dataClass, profile.role], ["warn", "confidential", "undeclared"]);
  assert.ok(profile.detail.endsWith(warning));
  assert.equal(readHistory("dev", dataDir(env)).at(-1).started.dataClass, "confidential");
});

test("class --lower is a person's: no terminal, another name or a higher class exits 64 and changes nothing (AC 2)", async () => {
  const env = testEnv();
  writeInstance(env, "dev", { dataClass: "internal" });
  const before = profileOf(env, "dev");
  for (const [argv, options, message] of [
    [["class", "-i", "dev", "--lower"], {}, /for a person at a terminal/],
    [["class", "-i", "dev", "--lower", "--data-class", "synthetic"], { stdin: "dev\n" }, /for a person at a terminal/],
    [["class", "-i", "dev"], TTY, /^usage: class/],
    [
      ["class", "-i", "dev", "--lower", "--data-class", "confidential"],
      { ...TTY, stdin: "dev\n" },
      /^confidential is higher than the class in force \(internal\)/,
    ],
    [["class", "-i", "dev", "--lower", "--data-class", "synthetic"], { ...TTY, stdin: "dev1\n" }, /the name does not match: nothing was changed/],
    [["class", "-i", "dev", "--lower", "--data-class", "synthetic"], { ...TTY, stdin: "y\n" }, /the name does not match/],
    [["class", "-i", "dev", "--lower"], { ...TTY, stdin: "confidential\nconfidential\nconfidential\ndev\n" }, /no class was chosen \(synthetic, internal\)/],
  ]) {
    const { exit, json } = await runCli(argv, { env, ...options });
    assert.deepEqual([exit, json.failure], [64, "usage"], argv.join(" "));
    assert.match(json.message, message);
  }
  assert.equal(profileOf(env, "dev"), before);
  assert.equal(recordOf(env, "dev"), undefined);
  assert.deepEqual(readHistory("dev", dataDir(env)), []);
});

test("class --lower changes the two lines of the profile and the record, and the journal says so", async () => {
  const env = testEnv();
  const file = writeInstance(env, "dev", { dataClass: "confidential" });
  const text = `# my notes\r\nSN_INSTANCE=dev1.service-now.com\r\nSN_USER=admin\r\nSN_PASSWORD=p=w "x" # not a comment\r\n SN_DATA_CLASS = confidential # since May\r\nSN_PROTECTED=false`;
  writeFileSync(file, text, { mode: 0o600 });
  await runOn(env, "dev", {});
  const { exit, json, stderr } = await runCli(["class", "-i", "dev", "--lower", "--env", "test"], { env, ...TTY, stdin: "internal\ndev\n" });
  assert.deepEqual(
    [exit, json],
    [
      0,
      {
        v: 1,
        command: "class",
        ok: true,
        instance: "dev",
        dataClass: "internal",
        role: "test",
        previous: { dataClass: "confidential", role: "undeclared" },
      },
    ],
  );
  assert.match(stderr, /dev \(dev1\.service-now\.com\): the class goes from confidential down to internal .*the role is test\. Type the profile's name/);
  assert.equal(profileOf(env, "dev"), `${text.replace(" SN_DATA_CLASS = confidential # since May", "SN_DATA_CLASS=internal")}\r\nSN_ENVIRONMENT=test\r\n`);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(await shown(env, "dev"), { dataClass: "internal", role: "test", warnings: [] });
  const entry = readHistory("dev", dataDir(env)).at(-1);
  assert.deepEqual([entry.command, entry.status, entry.ran], ["class", "finished", "no"]);
  const { id, at, ...line } = entry.class;
  assert.deepEqual(line, { v: 3, kind: "class", instance: "dev", from: "confidential", to: "internal", role: "test", why: ["confirmed"] });
  const list = await runCli(["history", "list", "-i", "dev"], { env });
  assert.deepEqual(list.json.entries[0], { id, at, command: "class", status: "finished", ok: true, ran: "no" });
  const show = await runCli(["history", "show", id, "-i", "dev"], { env });
  assert.deepEqual(show.json.entry.class, entry.class);
});

test("a run that raises the class: its `started` line was written before, so it keeps the e-mail address and is shown without it; the next run keeps none (B-292)", async () => {
  const env = testEnv();
  writeInstance(env, "dev", { dataClass: "internal" });
  const script = "return 'jane@example.com'.length;";
  const run = (instanceId) => runCli(["run", "-", "-i", "dev"], { env, stdin: script, fetchImpl: reporting({ instanceName: "dev1", instanceId }).fetchImpl });
  await run("a".repeat(32));
  for (let n = 0; n < 2; n += 1) assert.equal((await run("b".repeat(32))).exit, 0);
  const entries = readHistory("dev", dataDir(env));
  const kept = entries.filter((entry) => entry.command === "run").map((entry) => [entry.started.dataClass, entry.started.script, entry.started.scriptNote]);
  const asWritten = ["internal", script, undefined];
  assert.deepEqual(kept.sort(), [["confidential", "return '<email>'.length;", "masked: not to be run verbatim"], asWritten, asWritten].sort());
  for (const { id } of entries) {
    const { stdout } = await runCli(["history", "show", id, "-i", "dev"], { env });
    assert.doesNotMatch(stdout, /jane@/);
  }
});

test("another instance behind the profile, or a production flag, makes the class confidential until a person confirms again", async () => {
  const env = testEnv();
  writeInstance(env, "dev", { dataClass: "synthetic" });
  const first = await runOn(env, "dev", { instanceName: "dev1", instanceId: "a".repeat(32) });
  assert.equal(first.json.warnings, undefined);
  assert.deepEqual(recordOf(env, "dev").marks, { instanceName: "dev1", instanceId: "a".repeat(32) });
  const clone = await runOn(env, "dev", { instanceName: "dev1", instanceId: "b".repeat(32) });
  assert.equal(clone.exit, 0, "the run itself is done: its outcome does not change");
  const suspected = "dev: a suspected clone makes the class confidential (declared synthetic) until a person confirms the class and role again";
  assert.ok(clone.json.warnings.includes(suspected), clone.json.warnings.join("\n"));
  assert.equal((await shown(env, "dev")).dataClass, "confidential");
  const scoped = await runCli(["run", "-", "-i", "dev", "--scope", "x_acme_app"], { env, stdin: "return 1;" });
  assert.match(scoped.json.message, /is off because the class is confidential \(raised from synthetic: a suspected clone\)/);
  // Seeing the first instance again does not end the suspicion: only a person does, and confirms what the clone reported.
  await runOn(env, "dev", { instanceName: "dev1", instanceId: "a".repeat(32) });
  assert.equal((await shown(env, "dev")).dataClass, "confidential");
  const confirmed = await runCli(["class", "-i", "dev", "--lower"], { env, ...TTY, stdin: "\ndev\n" });
  assert.match(confirmed.stderr, /Class \[synthetic, as confirmed before\]/);
  assert.deepEqual([confirmed.exit, confirmed.json.dataClass, recordOf(env, "dev").marks.instanceId], [0, "synthetic", "b".repeat(32)]);
  assert.equal((await runOn(env, "dev", { instanceName: "dev1", instanceId: "b".repeat(32) })).json.warnings?.includes(suspected) ?? false, false);
  assert.equal((await shown(env, "dev")).dataClass, "synthetic");
  // The production flag.
  const production = await runOn(env, "dev", { instanceName: "dev1", instanceId: "b".repeat(32), production: "true" });
  assert.ok(production.json.warnings.includes("dev: the instance says it is production, so the class is confidential (declared synthetic)"));
  assert.equal((await shown(env, "dev")).dataClass, "confidential");
});

test("a record that is damaged, a link or of another form makes the class confidential; a person confirms it again", async () => {
  const env = testEnv();
  writeInstance(env, "dev", { dataClass: "synthetic" });
  await runOn(env, "dev", {});
  const file = classFile(dataDir(env), "dev");
  const good = JSON.parse(readFileSync(file, "utf8"));
  for (const bad of [
    "",
    "{",
    "[]",
    JSON.stringify({ ...good, v: 2 }),
    JSON.stringify({ ...good, dataClass: "public" }),
    JSON.stringify({ ...good, marks: 1 }),
    JSON.stringify({ ...good, ...openRaise([{ location: "working", path: ".ai4snow/out/x", why: "y", folder: "relative" }]) }),
    " ".repeat(300 * 1024),
    () => symlinkSync(path.join(tempDir("ai4snow-record-"), "class.json"), file),
    () => {
      const target = path.join(tempDir("ai4snow-record-"), "class.json");
      writeFileSync(target, JSON.stringify(good));
      symlinkSync(target, file);
    },
  ]) {
    if (typeof bad === "function" && process.platform === "win32") continue; // a link needs a privilege there
    rmSync(file, { force: true });
    if (typeof bad === "function") bad();
    else writeFileSync(file, bad);
    const { dataClass, warnings } = await shown(env, "dev");
    assert.equal(dataClass, "confidential", String(bad).slice(0, 60));
    assert.match(warnings[0], /^dev: the record of its confirmed class is not usable \(.+\), so the class is confidential/);
  }
  assert.equal((await runOn(env, "dev", {})).exit, 0, "a run goes on, and does not replace the damaged record");
  assert.equal(readClassRecord(dataDir(env), "dev").state, "bad");
  const confirm = () => runCli(["class", "-i", "dev", "--lower", "--data-class", "synthetic"], { env, ...TTY, stdin: "dev\n" });
  if (process.platform !== "win32") {
    const { exit, json } = await confirm();
    assert.deepEqual([exit, json.failure], [64, "config"], "a link is never written through or replaced");
    assert.match(json.hint, /the file named here not a link/);
    assert.equal((await shown(env, "dev")).dataClass, "confidential");
    rmSync(file);
    writeFileSync(file, "{");
  }
  assert.equal((await confirm()).exit, 0);
  assert.deepEqual(await shown(env, "dev"), { dataClass: "synthetic", role: "undeclared", warnings: [] });
});

test("kb's tag line and kb status show the class and role in force, and kb never sweeps or writes the record (R-09)", async () => {
  const env = testEnv();
  const file = writeInstance(env, "acme-dev", { host: "acme-dev.service-now.com", dataClass: "synthetic" });
  const missing = await runCli(["kb", "status", "-i", "acme-dev"], { env });
  assert.deepEqual([missing.json.status, missing.json.dataClass, missing.json.role], ["missing", "synthetic", "undeclared"]);
  writeKnowledge("acme-dev", "acme-dev.service-now.com", knowledgeFixture("acme-dev"), 1, dataDir(env));
  writeClassRecord(dataDir(env), "acme-dev", { v: 1, dataClass: "synthetic", role: "dev", confirmedAt: "x", confirmedBy: "add", applied: "synthetic" });
  writeFileSync(file, readFileSync(file, "utf8").replace("=synthetic", "=confidential"), { mode: 0o600 });
  const record = readFileSync(classFile(dataDir(env), "acme-dev"), "utf8");
  const due = /the class went up to confidential, and what it does not allow is still on this machine/;
  const status = await runCli(["kb", "status", "-i", "acme-dev"], { env });
  assert.deepEqual([status.json.status, status.json.dataClass, status.json.role], ["ready", "confidential", "dev"]);
  assert.ok(status.json.warnings.some((warning) => due.test(warning)));
  const table = await runCli(["kb", "table", "x_acme_wo_order", "-i", "acme-dev"], { env });
  const lines = table.stdout.split("\n");
  assert.match(lines[0], / class=confidential role=dev$/);
  assert.ok(lines.some((line) => line.startsWith("[ai4snow] acme-dev: ") && due.test(line)));
  assert.equal(readFileSync(classFile(dataDir(env), "acme-dev"), "utf8"), record, "kb writes nothing");
  // The next asking command removes the knowledge.
  const use = await runCli(["use", "acme-dev"], { env });
  assert.match(use.stderr, /the class of "acme-dev" went up from synthetic to confidential: \d+ local file\(s\) it does not allow were removed/);
  assert.equal((await runCli(["kb", "status", "-i", "acme-dev"], { env })).json.status, "missing");
});

test("while a discover holds the instance's lock a raise waits for the next command, and class --lower exits 3 busy", async () => {
  const env = testEnv();
  const file = writeInstance(env, "dev", { dataClass: "synthetic" });
  await runOn(env, "dev", {});
  writeFileSync(file, readFileSync(file, "utf8").replace("=synthetic", "=internal"), { mode: 0o600 });
  const lock = acquireLock(lockFile("dev", dataDir(env)), { root: dataDir(env) });
  try {
    const use = await runCli(["use", "dev"], { env });
    assert.equal(use.exit, 0);
    assert.match(use.stderr, /the data class of "dev" is not brought up to date \(another command holds its lock\)/);
    assert.equal(recordOf(env, "dev").applied, "synthetic");
    const lower = await runCli(["class", "-i", "dev", "--lower", "--data-class", "synthetic"], { env, ...TTY, stdin: "dev\n" });
    assert.deepEqual([lower.exit, lower.json.failure], [3, "busy"]);
    assert.match(profileOf(env, "dev"), /SN_DATA_CLASS=internal/);
  } finally {
    lock.release();
  }
  assert.match((await runCli(["use", "dev"], { env })).stderr, /went up from synthetic to internal/);
  assert.equal(recordOf(env, "dev").applied, "internal");
  assert.equal((await runCli(["use", "dev"], { env })).stderr, "", "once");
});

test("a discover of another instance than the confirmed one raises the class too, though it rebinds the stores", async () => {
  const env = testEnv();
  writeInstance(env, "dev", { dataClass: "synthetic" });
  await runOn(env, "dev", { instanceName: "another", instanceId: "a".repeat(32) });
  const fetchImpl = fakeFetch(scriptsBackground(scriptsPageAnswer(createRuntime()))).fetchImpl;
  const { exit, json } = await runCli(["discover", "-i", "dev"], { env, fetchImpl, now: () => Date.now() });
  assert.equal(exit, 0);
  assert.ok(
    json.warnings.some((warning) => warning.startsWith("dev: a suspected clone makes the class confidential")),
    json.warnings.join("\n"),
  );
  assert.equal((await shown(env, "dev")).dataClass, "confidential");
});

test("class --lower refuses a profile that is a link, before it asks", { skip: process.platform === "win32" }, async () => {
  const env = testEnv();
  const file = writeInstance(env, "dev", { dataClass: "internal" });
  const target = path.join(tempDir("ai4snow-link-"), "real.env");
  renameSync(file, target);
  symlinkSync(target, file);
  const { exit, json, stderr } = await runCli(["class", "-i", "dev", "--lower"], { env, ...TTY, stdin: "synthetic\ndev\n" });
  assert.deepEqual([exit, json.failure], [64, "config"]);
  assert.match(json.message, /is a link, which is never written through/);
  assert.doesNotMatch(stderr, /Class/);
});

test("observeInstance adds a mark the confirmation did not have, and changes nothing otherwise", () => {
  const home = tempDir("ai4snow-observe-");
  const base = { v: 1, dataClass: "internal", role: "dev", confirmedAt: "2026-01-01T00:00:00.000Z", confirmedBy: "add", applied: "internal" };
  assert.equal(observeInstance(home, "dev", OTHER, { instanceId: "a" }, FIXED_NOW), undefined, "no record, nothing to compare with");
  writeClassRecord(home, "dev", base);
  assert.deepEqual(observeInstance(home, "dev", OTHER, { instanceName: "n" }, FIXED_NOW).marks, { instanceName: "n" });
  assert.deepEqual(observeInstance(home, "dev", OTHER, { instanceName: "N ", instanceId: "a" }, FIXED_NOW).marks, { instanceName: "n", instanceId: "a" });
  assert.equal(observeInstance(home, "dev", OTHER, { instanceName: "n", instanceId: "a", production: "false" }, FIXED_NOW), undefined);
  const copied = observeInstance(home, "dev", OTHER, { instanceName: "other", instanceId: "a", production: "true" }, FIXED_NOW);
  assert.deepEqual(copied.clone.signals, ["instance-name", "production-flag"]);
  assert.deepEqual(readdirSync(path.join(home, "state", "dev")), ["class.json"], "no temporary file is left");
});

// --- what a raise and a confirmation must not lose -----------------------------------------------------------

/** A profile `dev` with a record, and knowledge its class allows. */
function stored(env, dataClass, record = {}) {
  const file = writeInstance(env, "dev", { dataClass });
  if (record)
    writeClassRecord(dataDir(env), "dev", { v: 1, dataClass, role: "undeclared", confirmedAt: "x", confirmedBy: "add", applied: dataClass, ...record });
  learn(env);
  return file;
}
const learn = (env) => writeKnowledge("dev", "dev1.service-now.com", knowledgeFixture("acme-dev"), 1, dataDir(env));
const declare = (file, dataClass) =>
  writeFileSync(file, readFileSync(file, "utf8").replace(/SN_DATA_CLASS=\w+/, `SN_DATA_CLASS=${dataClass}`), { mode: 0o600 });
const knows = async (env) => (await runCli(["kb", "status", "-i", "dev"], { env })).json.status === "ready";
/** A person's answer, before which every write in `folder` starts to fail; `end` undoes it. */
function failWrites(folder) {
  return {
    stdin: (async function* () {
      chmodSync(folder, 0o500);
      yield "dev\n";
    })(),
    end: () => chmodSync(folder, 0o700),
  };
}
const lower = (env, extra, stdin = "dev\n") => runCli(["class", "-i", "dev", "--lower", ...extra], { env, ...TTY, stdin });
const CLONE = { clone: { at: "2026-01-01T00:00:00.000Z", signals: ["instance-id"], marks: { instanceId: "b" } } };

test("a class raised in the profile is confirmed by the next asking command: a hand edit does not lower it, and the sweep is in the run's warnings", async () => {
  const env = testEnv();
  const file = stored(env, "synthetic");
  declare(file, "confidential");
  const run = await runOn(env, "dev", {});
  assert.ok(
    run.json.warnings.some((warning) => /^the class of "dev" went up from synthetic to confidential: \d+ local file/.test(warning)),
    run.stdout,
  );
  assert.deepEqual([recordOf(env, "dev").dataClass, recordOf(env, "dev").confirmedBy], ["confidential", "profile"]);
  declare(file, "synthetic");
  const { dataClass, warnings } = await shown(env, "dev");
  assert.equal(dataClass, "confidential");
  assert.match(warnings[0], /lower than the confirmed class confidential, which counts/);
  // Also where the stores were swept for the higher class already, as after a suspected clone.
  const cloned = testEnv();
  const profile = stored(cloned, "synthetic", { ...CLONE, applied: "confidential" });
  declare(profile, "internal");
  await runCli(["use", "dev"], { env: cloned });
  assert.deepEqual([recordOf(cloned, "dev").dataClass, await knows(cloned)], ["internal", true]);
});

test("probe and discover record the declared class before their first request", async () => {
  const fetchImpl = fakeFetch(scriptsBackground(scriptsPageAnswer(createRuntime()))).fetchImpl;
  for (const argv of [["probe"], ["probe", "--capabilities"], ["discover"]]) {
    const env = testEnv();
    writeInstance(env, "dev", { dataClass: "internal" });
    const seen = [];
    const { exit } = await runCli([...argv, "-i", "dev"], {
      env,
      now: () => Date.now(),
      fetchImpl: (...request) => {
        seen.push(recordOf(env, "dev")?.dataClass);
        return fetchImpl(...request);
      },
    });
    assert.equal(exit, 0, argv.join(" "));
    assert.equal(seen[0], "internal", argv.join(" "));
  }
});

test("doctor, instances, check and kb sweep nothing and write nothing while a raise is due (R-09)", async () => {
  const env = testEnv();
  declare(stored(env, "synthetic"), "confidential");
  const script = path.join(tempDir("ai4snow-check-"), "x.js");
  writeFileSync(script, "return 1;");
  const held = () => readdirSync(dataDir(env), { recursive: true }).sort();
  const before = [held(), readFileSync(classFile(dataDir(env), "dev"), "utf8")];
  for (const argv of [["doctor", "-i", "dev"], ["instances"], ["check", script, "-i", "dev"], ["kb", "search", "order", "-i", "dev"]]) {
    await runCli(argv, { env });
    assert.deepEqual([held(), readFileSync(classFile(dataDir(env), "dev"), "utf8")], before, argv[0]);
  }
});

test("class shows a suspected clone and the production flag on a profile that is confidential anyway", async () => {
  const env = testEnv();
  stored(env, "confidential", { ...CLONE, production: "2026-01-01T00:00:00.000Z" });
  const { warnings } = await shown(env, "dev");
  assert.equal(warnings.length, 1, warnings.join("\n"));
  assert.match(warnings[0], /^dev: a suspected clone: it is not the instance whose class was confirmed: a person confirms the class and role again/);
  const { exit, stderr } = await lower(env, ["--data-class", "synthetic"]);
  assert.equal(exit, 0);
  assert.match(stderr, /a suspected clone: .*\n(.*\n)?.*dev: the instance says it is production\n.*Type the profile's name/);
  assert.doesNotMatch(stderr, /authorisation record/);
});

test("class says that a voided authorisation record counts again, before the question; only after a suspected clone", async () => {
  for (const [clone, told] of [
    [CLONE, true],
    [{}, false],
  ]) {
    const env = testEnv();
    appendFileSync(stored(env, "confidential", clone), authLines());
    const { exit, stderr } = await lower(env, ["--data-class", "confidential"]);
    assert.equal(exit, 0);
    assert.equal(
      /authorisation record counts again once you confirm: .*the cleanup was done again after the clone\n.*Type the profile's name/.test(stderr),
      told,
    );
  }
});

test("class changes nothing when the profile, its host or what a run saw changed while the question waited", async () => {
  for (const change of [
    (env, file) => writeFileSync(file, readFileSync(file, "utf8").replace("dev1.service-now.com", OTHER), { mode: 0o600 }),
    (env, file) => writeFileSync(file, readFileSync(file, "utf8").replace("SN_PROTECTED=false", "SN_PROTECTED=true"), { mode: 0o600 }),
    (env) => writeClassRecord(dataDir(env), "dev", { ...recordOf(env, "dev"), production: "x" }),
    (env) => writeClassRecord(dataDir(env), "dev", { ...recordOf(env, "dev"), ...CLONE }),
  ]) {
    const env = testEnv();
    const file = stored(env, "confidential");
    async function* typed() {
      change(env, file);
      yield "dev\n";
    }
    const { exit, json } = await lower(env, ["--data-class", "synthetic"], typed());
    assert.equal(exit, 64, String(change));
    assert.match(json.message, /^the class of "dev" changed meanwhile: nothing was changed$/);
    assert.equal(recordOf(env, "dev").dataClass, "confidential");
    assert.match(profileOf(env, "dev"), /SN_DATA_CLASS=confidential/);
  }
});

test("FIX-263: on an instance that says it is production the class in force stays confidential, also over a lower class a person confirmed; class shows both, and the runs after it say nothing of it", async () => {
  const env = testEnv();
  stored(env, "internal");
  const production = { instanceName: "dev1", instanceId: "a".repeat(32), production: "true" };
  await runOn(env, "dev", production);
  assert.equal((await shown(env, "dev")).dataClass, "confidential");
  const lowered = await lower(env, ["--data-class", "internal"]);
  assert.equal(lowered.exit, 0);
  assert.match(
    lowered.stderr,
    /goes from confidential down to internal .*; while the instance says it is production, the class in force stays confidential, the role is/,
  );
  assert.equal(lowered.json.dataClass, "internal");
  assert.match(
    lowered.json.warnings.join("\n"),
    /the confirmed class is internal, but the instance says it is production, so the class in force stays confidential/,
  );
  assert.equal(recordOf(env, "dev").dataClass, "internal");
  await runOn(env, "dev", production);
  assert.deepEqual(await shown(env, "dev"), { dataClass: "confidential", role: "undeclared", warnings: [] });
  // The step up ran as any raise does, at the start of that run, for the production flag.
  const raised = readHistory("dev", dataDir(env)).filter(({ command }) => command === "class");
  assert.deepEqual([raised.at(-1).class.to, raised.at(-1).class.why], ["confidential", ["production"]]);
  // Another instance's answer ends nothing: it is a suspected clone, and the confirmed instance's flag stays.
  await runOn(env, "dev", { ...production, instanceId: "b".repeat(32), production: "false" });
  assert.equal(recordOf(env, "dev").confirmedProduction, true);
  assert.equal((await shown(env, "dev")).dataClass, "confidential");
});

test("FIX-263: the confirmed instance's own run that reads false lets the confirmed class count again; a later true raises it again, unconfirmed", async () => {
  const env = testEnv();
  stored(env, "internal");
  const live = { instanceName: "dev1", instanceId: "a".repeat(32) };
  await runOn(env, "dev", { ...live, production: "true" });
  assert.equal((await lower(env, ["--data-class", "internal"])).exit, 0);
  assert.equal((await shown(env, "dev")).dataClass, "confidential");
  // A clone its admin set to false: the person's confirmed class counts again.
  await runOn(env, "dev", { ...live, production: "false" });
  assert.equal(recordOf(env, "dev").confirmedProduction, undefined);
  assert.deepEqual(await shown(env, "dev"), { dataClass: "internal", role: "undeclared", warnings: [] });
  // What is kept under it meanwhile goes when the floor comes back: a raise, as from any lower class.
  learn(env);
  // Production again: the floor is back, unconfirmed, and says so at each run until a person confirms again.
  await runOn(env, "dev", { ...live, production: "true" });
  const again = await shown(env, "dev");
  assert.equal(again.dataClass, "confidential");
  assert.ok(
    again.warnings.some((warning) => warning.includes("the instance says it is production, so the class is confidential (declared internal)")),
    again.warnings.join("\n"),
  );
  await runCli(["use", "dev"], { env });
  assert.equal(await knows(env), false, "the knowledge kept under internal is removed");
  const raises = readHistory("dev", dataDir(env)).filter(({ command }) => command === "class");
  assert.deepEqual([raises.at(-1).class.from, raises.at(-1).class.to, raises.at(-1).class.why], ["internal", "confidential", ["production"]]);
});

test("FIX-263: the confirmed instance's false ends only a floor a person confirmed: an unconfirmed flag waits for a person, and a record that holds a clone keeps it", async () => {
  const live = { instanceName: "dev1", instanceId: "a".repeat(32) };
  const env = testEnv();
  stored(env, "internal");
  await runOn(env, "dev", { ...live, production: "true" });
  await runOn(env, "dev", { ...live, production: "false" });
  assert.equal(typeof recordOf(env, "dev").production, "string", "the unconfirmed flag stays");
  const kept = await shown(env, "dev");
  assert.equal(kept.dataClass, "confidential");
  assert.ok(
    kept.warnings.some((warning) => warning.includes("the instance says it is production, so the class is confidential")),
    kept.warnings.join("\n"),
  );
  const cloned = testEnv();
  stored(cloned, "internal", { marks: live, confirmedProduction: true, ...CLONE });
  await runOn(cloned, "dev", { ...live, production: "false" });
  assert.equal(recordOf(cloned, "dev").confirmedProduction, true, "under a clone the confirmation stays");
});

test("FIX-263: a run, a probe --capabilities or a discover the wrapper refuses as production makes the class record take the flag, and the next command starts from confidential", async () => {
  const seed = loadSeed();
  const marks = { instanceName: "fakeglide", instanceId: "a".repeat(32) };
  const production = { ...seed, properties: { ...seed.properties, instance_id: marks.instanceId, "glide.installation.production": true } };
  for (const argv of [
    ["run", "-", "-i", "dev"],
    // probe reads the flag where it posts a script.
    ["probe", "--capabilities", "-i", "dev"],
    ["discover", "-i", "dev"],
  ]) {
    const env = testEnv();
    stored(env, "internal");
    const fetchImpl = fakeFetch(scriptsBackground(scriptsPageAnswer(createRuntime({ seed: production })))).fetchImpl;
    // A refused probe's and discover's documents are outside their schemas, as FIX-080's Outcome names.
    const refused = await runCli(argv, { env, stdin: "return 1;", fetchImpl, now: () => Date.now(), validate: argv[0] === "run" });
    assert.deepEqual([refused.exit, refused.json.failure], [3, "precondition"], argv[0]);
    assert.equal(typeof recordOf(env, "dev").production, "string", `${argv[0]}: the record takes the refusal's flag`);
    assert.deepEqual(recordOf(env, "dev").marks, marks, `${argv[0]}: and the identity the refusal reported`);
    if (argv[0] === "discover") assert.equal(refused.json.live, undefined, "discover's document does not print it");
    assert.equal((await shown(env, "dev")).dataClass, "confidential", argv[0]);
    await runCli(["use", "dev"], { env });
    assert.equal(await knows(env), false, `${argv[0]}: the next asking command raises the stores`);
  }
});

test("FIX-263: over a floor that only a refusal recorded, a person's confirmation ends only at the refused instance's own false: another instance's is a suspected clone", async () => {
  const seed = loadSeed();
  const marks = { instanceName: "fakeglide", instanceId: "a".repeat(32) };
  const production = { ...seed, properties: { ...seed.properties, instance_id: marks.instanceId, "glide.installation.production": true } };
  for (const [answer, ends] of [
    [{ instanceName: "otherinst", instanceId: "c".repeat(32) }, false],
    [marks, true],
  ]) {
    const env = testEnv();
    stored(env, "internal");
    const fetchImpl = fakeFetch(scriptsBackground(scriptsPageAnswer(createRuntime({ seed: production })))).fetchImpl;
    assert.equal((await runCli(["run", "-", "-i", "dev"], { env, stdin: "return 1;", fetchImpl, now: () => Date.now() })).exit, 3);
    assert.equal((await lower(env, ["--data-class", "internal"])).exit, 0);
    assert.deepEqual([recordOf(env, "dev").confirmedProduction, recordOf(env, "dev").marks], [true, marks]);
    await runOn(env, "dev", { ...answer, production: "false" });
    const record = recordOf(env, "dev");
    assert.deepEqual(
      [record.confirmedProduction, record.clone?.signals],
      ends ? [undefined, undefined] : [true, ["instance-name", "instance-id"]],
      answer.instanceName,
    );
    assert.equal((await shown(env, "dev")).dataClass, ends ? "internal" : "confidential", answer.instanceName);
  }
});

test("FIX-263: add over the record an earlier profile of the name left keeps its production flag: shown and confirmed at a terminal, as it was without one", async () => {
  const left = { v: 1, dataClass: "internal", role: "dev", confirmedAt: "x", confirmedBy: "add", applied: "internal", production: "2026-01-01T00:00:00.000Z" };
  const env = testEnv();
  writeClassRecord(dataDir(env), "qa", left);
  const person = await add(env, OTHER, ["--data-class", "internal"], TTY);
  assert.equal(person.exit, 0, person.stdout);
  assert.match(
    person.stderr,
    /qa: an earlier profile of this name met an instance that says it is production; while it says so, the class in force stays at least confidential/,
  );
  assert.match(person.json.warnings.join("\n"), /the confirmed class is internal, but the instance an earlier profile of this name met says it is production/);
  assert.deepEqual([recordOf(env, "qa").dataClass, recordOf(env, "qa").confirmedProduction], ["internal", true]);
  assert.equal((await shown(env, "qa")).dataClass, "confidential");
  const script = testEnv();
  writeClassRecord(dataDir(script), "qa", left);
  assert.equal((await add(script, OTHER, ["--data-class", "internal"])).exit, 0);
  assert.deepEqual([recordOf(script, "qa").production, recordOf(script, "qa").confirmedProduction], [left.production, undefined]);
  assert.equal((await shown(script, "qa")).dataClass, "confidential");
});

test("what was stored under a record that cannot be read is swept once a class above synthetic is confirmed", async () => {
  const env = testEnv();
  stored(env, "synthetic");
  writeFileSync(classFile(dataDir(env), "dev"), "{");
  const { warnings } = await shown(env, "dev");
  assert.match(warnings[0], /what is stored was kept under a class nobody knows: .* the next run, probe or discover then removes what is stored/);
  await runCli(["use", "dev"], { env });
  assert.equal(await knows(env), true, "nothing is removed before a person confirms");
  assert.equal((await lower(env, ["--data-class", "confidential"])).exit, 0);
  await runCli(["use", "dev"], { env });
  assert.equal(await knows(env), false);
  // The same for a profile added over such a record.
  const added = testEnv();
  await add(added, OTHER, ["--data-class", "synthetic"]);
  writeFileSync(classFile(dataDir(added), "qa"), "{");
  rmSync(path.join(added.AI4SNOW_HOME, "instances", "qa.env"));
  const { json } = await add(added, OTHER, ["--data-class", "internal"]);
  assert.deepEqual([json.dataClass, recordOf(added, "qa").applied], ["confidential", "synthetic"]);
});

test("FIX-270: at a terminal, add over a class record that cannot be read shows it before the question and replaces it only once the profile's name is typed, as class --lower asks", async () => {
  /** An earlier profile "qa" whose record can no longer be read, and whose knowledge stays. */
  const left = async () => {
    const env = testEnv();
    await add(env, OTHER, ["--data-class", "synthetic"]);
    writeKnowledge("qa", OTHER, knowledgeFixture("acme-dev"), 1, dataDir(env));
    writeFileSync(classFile(dataDir(env), "qa"), "{");
    rmSync(path.join(env.AI4SNOW_HOME, "instances", "qa.env"));
    return env;
  };
  const profile = (env) => path.join(env.AI4SNOW_HOME, "instances", "qa.env");
  const status = async (env) => (await runCli(["kb", "status", "-i", "qa"], { env })).json.status;
  // A name that does not match, or input that ends, changes nothing: the record still counts as confidential.
  for (const stdin of ["internal\nqb\n", "internal\n"]) {
    const env = await left();
    const { exit, json, stderr } = await add(env, OTHER, [], { ...TTY, stdin });
    assert.equal(exit, 64, stdin);
    assert.match(json.message, /nothing was changed$/, stdin);
    assert.match(
      stderr,
      /qa: the record of its confirmed class is not usable \(it is not JSON\), so the class is confidential, .*: the class you confirm replaces it, with anything it held, such as a production flag or a suspected clone, .*\n.*The data class says/,
      stdin,
    );
    assert.equal(readFileSync(classFile(dataDir(env), "qa"), "utf8"), "{", stdin);
    assert.equal(existsSync(profile(env)), false, stdin);
  }
  // Typed, with the class given by --data-class: the record is replaced, and what was stored under a class nobody knows
  // goes at the next asking command, as after class --lower.
  const env = await left();
  const { exit, json, stderr } = await add(env, OTHER, ["--data-class", "internal"], { ...TTY, stdin: "qa\n" });
  assert.equal(exit, 0, stderr);
  assert.match(
    stderr,
    /not usable .*\n.*qa \([^)]+\): the class goes from confidential down to internal \(.*\), the role is undeclared\. Type the profile's name to confirm:/,
  );
  assert.deepEqual([json.dataClass, recordOf(env, "qa").dataClass, recordOf(env, "qa").applied], ["internal", "internal", "synthetic"]);
  assert.equal(await status(env), "ready");
  await runCli(["use", "qa"], { env });
  assert.notEqual(await status(env), "ready", "what was kept under a class nobody knows is removed");
  // A record that changed while the person answered is not the one they confirmed a class over.
  const raced = await left();
  async function* typed() {
    writeClassRecord(dataDir(raced), "qa", {
      v: 1,
      dataClass: "internal",
      role: "undeclared",
      confirmedAt: "x",
      confirmedBy: "add",
      applied: "internal",
      production: "2026-01-01T00:00:00.000Z",
    });
    yield "qa\n";
  }
  const changed = await add(raced, OTHER, ["--data-class", "internal"], { ...TTY, stdin: typed() });
  assert.equal(changed.exit, 64);
  assert.match(changed.json.message, /^the class record of "qa" changed meanwhile: nothing was changed$/);
  assert.equal(recordOf(raced, "qa").production, "2026-01-01T00:00:00.000Z");
  assert.equal(existsSync(profile(raced)), false);
  // From a record that can be read too: one that gained a production flag while the person answered was not shown it.
  const readable = testEnv();
  await add(readable, OTHER, ["--data-class", "internal"]);
  rmSync(profile(readable));
  async function* answered() {
    writeClassRecord(dataDir(readable), "qa", { ...recordOf(readable, "qa"), production: "2026-01-01T00:00:00.000Z" });
    yield "internal\n";
  }
  const gained = await add(readable, OTHER, [], { ...TTY, stdin: answered() });
  assert.equal(gained.exit, 64);
  assert.match(gained.json.message, /^the class record of "qa" changed meanwhile: nothing was changed$/);
  assert.deepEqual([recordOf(readable, "qa").production, recordOf(readable, "qa").confirmedProduction], ["2026-01-01T00:00:00.000Z", undefined]);
  assert.equal(existsSync(profile(readable)), false);
});

test("FIX-270: at a terminal, add over a record that holds a suspected clone shows it before the question and ends it only once the profile's name is typed, as class --lower does", async () => {
  // Confirmed for A, then B's answer raised the suspicion: a later answer of A changes nothing of it.
  const confirmed = { instanceName: "acme", instanceId: "a".repeat(32) };
  const suspected = { instanceName: "acme", instanceId: "b".repeat(32) };
  const left = () => {
    const env = testEnv();
    writeClassRecord(dataDir(env), "qa", {
      v: 1,
      dataClass: "synthetic",
      role: "undeclared",
      confirmedAt: "x",
      confirmedBy: "add",
      applied: "synthetic",
      marks: confirmed,
      clone: { at: "2026-01-01T00:00:00.000Z", signals: ["instance-id"], marks: suspected },
    });
    return env;
  };
  const line =
    /qa: a suspected clone: it is not the instance whose class was confirmed: the class you confirm is for the instance whose answer raised the suspicion, .*\n.*Type the profile's name to confirm:/;
  // A wrong name changes nothing: the suspicion stays, and the class in force with it.
  const refused = left();
  const before = readFileSync(classFile(dataDir(refused), "qa"), "utf8");
  const wrong = await add(refused, OTHER, ["--data-class", "synthetic"], { ...TTY, stdin: "qb\n" });
  assert.equal(wrong.exit, 64);
  assert.match(wrong.stderr, line);
  assert.equal(readFileSync(classFile(dataDir(refused), "qa"), "utf8"), before);
  assert.equal(existsSync(path.join(refused.AI4SNOW_HOME, "instances", "qa.env")), false);
  // Typed: the person's class, and the marks the clone reported, of the answer that raised the suspicion, are the confirmed ones.
  const env = left();
  const { exit, json, stderr } = await add(env, OTHER, ["--data-class", "synthetic"], { ...TTY, stdin: "qa\n" });
  assert.equal(exit, 0, stderr);
  assert.match(stderr, line);
  assert.deepEqual([json.dataClass, recordOf(env, "qa").clone, recordOf(env, "qa").marks], ["synthetic", undefined, suspected]);
  // So the instance confirmed before is another one now: a suspected clone again, and the class in force confidential.
  observeInstance(dataDir(env), "qa", OTHER, confirmed, Date.now());
  assert.deepEqual(recordOf(env, "qa").clone?.signals, ["instance-id"]);
  assert.equal((await shown(env, "qa")).dataClass, "confidential");
});

test("FIX-270: add without a terminal over a record that holds a suspected clone keeps it with its marks, and its warning names what keeps the class, so class --lower shows the clone", async () => {
  const env = testEnv();
  const marks = { instanceName: "acme", instanceId: "a".repeat(32) };
  const clone = { at: "2026-01-01T00:00:00.000Z", signals: ["instance-id"], marks: { instanceName: "acme", instanceId: "b".repeat(32) } };
  writeClassRecord(dataDir(env), "qa", {
    v: 1,
    dataClass: "synthetic",
    role: "undeclared",
    confirmedAt: "x",
    confirmedBy: "add",
    applied: "synthetic",
    marks,
    clone,
  });
  const { exit, json } = await add(env, OTHER, ["--data-class", "synthetic"]);
  assert.equal(exit, 0);
  assert.deepEqual([json.dataClass, recordOf(env, "qa").clone, recordOf(env, "qa").marks], ["confidential", clone, marks]);
  assert.deepEqual(json.warnings, [
    'an earlier profile "qa" met a suspected clone, so the class is confidential, which stays: a person lowers it with ai-4-snow class -i qa --lower',
  ]);
  const lowered = await runCli(["class", "-i", "qa", "--lower", "--data-class", "synthetic"], { env, ...TTY, stdin: "qa\n" });
  assert.equal(lowered.exit, 0, lowered.stderr);
  assert.match(lowered.stderr, /qa: a suspected clone: it is not the instance whose class was confirmed/);
  assert.deepEqual([recordOf(env, "qa").clone, recordOf(env, "qa").marks], [undefined, clone.marks]);
  // The warning names what keeps the class for the production flag and a record that cannot be read too.
  for (const [leave, why] of [
    [
      (other) =>
        writeClassRecord(dataDir(other), "qa", {
          v: 1,
          dataClass: "synthetic",
          role: "undeclared",
          confirmedAt: "x",
          confirmedBy: "add",
          applied: "synthetic",
          production: "x",
        }),
      "met an instance that says it is production",
    ],
    [
      (other) => {
        mkdirSync(path.dirname(classFile(dataDir(other), "qa")), { recursive: true, mode: 0o700 });
        writeFileSync(classFile(dataDir(other), "qa"), "{", { mode: 0o600 });
      },
      "left a class record that is not usable",
    ],
  ]) {
    const other = testEnv();
    leave(other);
    const { json: out } = await add(other, OTHER, ["--data-class", "synthetic"]);
    assert.deepEqual(out.warnings, [
      `an earlier profile "qa" ${why}, so the class is confidential, which stays: a person lowers it with ai-4-snow class -i qa --lower`,
    ]);
  }
});

test("a class that is lowered before its raise was carried out still has the sweep of the class it is lowered to", async () => {
  const env = testEnv();
  declare(stored(env, "synthetic"), "confidential");
  assert.equal((await lower(env, ["--data-class", "internal"], "no\n")).exit, 64);
  assert.equal(await knows(env), true, "class itself sweeps nothing for a class the person is about to change");
  assert.equal((await lower(env, ["--data-class", "internal"])).exit, 0);
  assert.deepEqual([recordOf(env, "dev").applied, await knows(env)], ["synthetic", true]);
  assert.match((await runCli(["use", "dev"], { env })).stderr, /went up from synthetic to internal/);
  assert.equal(await knows(env), false);
});

/** An open raise to `confidential`, as a killed command leaves it. */
const openRaise = (skipped = []) => ({
  raise: { id: "raise-1", at: "2026-01-01T00:00:00.000Z", from: "synthetic", to: "confidential", why: ["profile"], stores: [], skipped },
});

test("class finishes a raise that was interrupted, and add keeps the one of an earlier profile", async () => {
  const env = testEnv();
  stored(env, "confidential", { applied: "synthetic", ...openRaise() });
  assert.equal((await lower(env, ["--data-class", "internal"])).exit, 0);
  const lines = readHistory("dev", dataDir(env)).filter(({ command }) => command === "class");
  assert.deepEqual(
    lines.map(({ class: line }) => [line.from, line.to, line.why[0]]),
    [
      ["synthetic", "confidential", "profile"],
      ["confidential", "internal", "confirmed"],
    ],
  );
  assert.equal(lines[0].id, "raise-1");
  assert.deepEqual([recordOf(env, "dev").raise, recordOf(env, "dev").applied, await knows(env)], [undefined, "internal", false]);

  const left = testEnv();
  const record = { v: 1, dataClass: "confidential", role: "undeclared", confirmedAt: "x", confirmedBy: "add", applied: "synthetic", ...openRaise() };
  writeClassRecord(dataDir(left), "qa", record);
  await add(left, OTHER, ["--data-class", "confidential"]);
  assert.equal(recordOf(left, "qa").raise.id, "raise-1");
});

test("a path that a raise could not cover does not keep a person from confirming the class", async () => {
  for (const [to, open] of [
    ["synthetic", false],
    ["internal", true],
  ]) {
    const env = testEnv();
    stored(env, "confidential", { applied: "synthetic", ...openRaise() });
    writeFileSync(path.join(dataDir(env), "knowledge", "dev", "notes.txt"), "1");
    assert.equal((await lower(env, ["--data-class", to])).exit, 0);
    const { dataClass, raise } = recordOf(env, "dev");
    assert.deepEqual([dataClass, raise?.to], [to, open ? to : undefined]);
    assert.equal(readHistory("dev", dataDir(env)).filter(({ command }) => command === "class").length, open ? 1 : 2, "a raise that ends has its line");
  }
});

test("class that cannot write its journal line has changed the class all the same, and says so", async () => {
  const env = testEnv();
  stored(env, "confidential");
  writeFileSync(path.join(dataDir(env), "history"), "a file where the folder should be");
  const { exit, json } = await lower(env, ["--data-class", "synthetic"]);
  assert.deepEqual([exit, json.ok, json.dataClass], [0, true, "synthetic"]);
  assert.match(json.warnings[0], /^history not written: E[A-Z]+$/);
  assert.equal((await shown(env, "dev")).dataClass, "synthetic");
});

test("a data folder that cannot be written is the person's to fix: exit 64, and neither add nor class leaves a half", async () => {
  const env = testEnv();
  writeInstance(env, "dev", { dataClass: "internal" });
  mkdirSync(dataDir(env), { recursive: true });
  writeFileSync(path.join(dataDir(env), "state"), "a file where the folder should be");
  const added = await add(env, OTHER, ["--data-class", "internal"]);
  assert.deepEqual([added.exit, added.json.failure, exists(env, "qa")], [64, "config", false]);
  assert.match(added.json.message, /^"qa" was not added: /);
  const before = profileOf(env, "dev");
  const changed = await lower(env, ["--data-class", "synthetic"]);
  assert.deepEqual([changed.exit, changed.json.failure, profileOf(env, "dev")], [64, "config", before]);
  rmSync(path.join(dataDir(env), "state"));
  assert.equal((await add(env, OTHER, ["--data-class", "internal"])).exit, 0, "the same command works once it is fixed");
});

test(
  "class that cannot write the profile or the record lowers nothing, then or at the next command",
  { skip: process.platform === "win32" || process.getuid?.() === 0 ? "POSIX modes, not as root" : false },
  async () => {
    const instances = (env) => path.join(env.AI4SNOW_HOME, "instances");
    const state = (env) => path.dirname(classFile(dataDir(env), "dev"));
    for (const [folder, record] of [
      [instances, CLONE],
      [state, CLONE],
      [instances, null], // a profile without a record
    ]) {
      const env = testEnv();
      stored(env, "confidential", record);
      const before = recordOf(env, "dev");
      const failing = failWrites(folder(env));
      const { exit, json } = await lower(env, ["--data-class", "synthetic"], failing.stdin);
      failing.end();
      assert.deepEqual([exit, json.failure], [64, "config"], json.message);
      assert.match(json.message, /^the class of "dev" was not changed: /);
      assert.equal((await shown(env, "dev")).dataClass, "confidential");
      if (before) assert.deepEqual(recordOf(env, "dev"), before, "what the record knows stays, a suspected clone too");
      assert.equal((await runCli(["use", "dev"], { env })).stderr.includes("went up"), false);
      assert.equal((await shown(env, "dev")).dataClass, "confidential");
      assert.equal(await knows(env), true, "nothing is swept");
    }
  },
);

test("UAT and staging with real data are protected, whatever made the class confidential", async () => {
  const env = testEnv();
  await add(env, OTHER, ["--data-class", "confidential"]);
  rmSync(path.join(env.AI4SNOW_HOME, "instances", "qa.env"));
  const added = await add(env, OTHER, ["--data-class", "internal", "--env", "uat", "--unprotected"]);
  assert.deepEqual([added.exit, exists(env, "qa")], [64, false]);
  assert.match(added.json.message, /^a uat instance with real data is protected: drop --unprotected$/);
  const file = stored(env, "confidential");
  const { exit, json } = await lower(env, ["--data-class", "confidential", "--env", "staging"]);
  assert.equal(exit, 64);
  assert.match(json.message, /^a staging instance with real data is protected: set SN_PROTECTED=true in the profile/);
  writeFileSync(file, readFileSync(file, "utf8").replace("SN_PROTECTED=false", "SN_PROTECTED=true"), { mode: 0o600 });
  assert.equal((await lower(env, ["--data-class", "confidential", "--env", "staging"])).exit, 0);
});

test("the journal line of a refused scoped run keeps a scope's name, never other text", async () => {
  const env = testEnv();
  stored(env, "confidential");
  for (const [scope, kept] of [
    ["x_acme_app", "x_acme_app"],
    ["password=Zq7canary4711", null],
  ]) {
    assert.equal((await runCli(["run", "-", "-i", "dev", "--scope", scope], { env, stdin: "return 1;" })).exit, 3);
    assert.equal(readHistory("dev", dataDir(env)).at(-1).blocked.flags.scope, kept);
  }
  assert.ok(!readFileSync(path.join(dataDir(env), "history", "dev.jsonl"), "utf8").includes("Zq7canary4711"));
});

test("class finds the profile's lines as its reader does: after a byte-order mark, with export, between blank lines", async () => {
  for (const [text, after] of [
    ["\uFEFFSN_DATA_CLASS=confidential\nREST", "\uFEFFSN_DATA_CLASS=internal\nREST"],
    ["REST\n\n\n\texport  SN_DATA_CLASS = confidential\n\n", "REST\n\n\nSN_DATA_CLASS=internal\n\n"],
  ]) {
    const env = testEnv();
    const file = writeInstance(env, "dev");
    const rest = "SN_INSTANCE=dev1.service-now.com\nSN_USER=admin\nSN_PASSWORD=x\nSN_PROTECTED=false";
    writeFileSync(file, text.replace("REST", rest), { mode: 0o600 });
    assert.equal((await lower(env, ["--data-class", "internal"])).exit, 0);
    assert.equal(profileOf(env, "dev"), after.replace("REST", rest));
    assert.equal((await shown(env, "dev")).dataClass, "internal");
  }
});

test("a class confirmed above an open raise's own has every store swept again for it", async () => {
  const env = testEnv();
  const file = stored(env, "synthetic");
  const stray = path.join(dataDir(env), "knowledge", "dev", "notes.txt");
  writeFileSync(stray, "1");
  declare(file, "internal");
  assert.match((await runCli(["use", "dev"], { env })).stderr, /is not finished/);
  learn(env); // which internal allows
  declare(file, "confidential");
  assert.equal((await lower(env, ["--data-class", "confidential"])).exit, 0);
  assert.deepEqual([recordOf(env, "dev").raise.to, recordOf(env, "dev").dataClass], ["internal", "confidential"]);
  rmSync(stray);
  assert.match((await runCli(["use", "dev"], { env })).stderr, /went up from synthetic to confidential/);
  assert.deepEqual([recordOf(env, "dev").applied, await knows(env)], ["confidential", false]);
});

test("add at a terminal over an open raise: a later raise of the new profile sweeps", async () => {
  const env = testEnv();
  const file = stored(env, "confidential", { applied: "synthetic", ...openRaise() });
  rmSync(file);
  const added = await runCli(["add", "dev", "--host", OTHER, "--user", "admin", "--data-class", "synthetic", "--unprotected"], { env, ...TTY });
  assert.equal(added.exit, 0, added.stdout);
  await runCli(["use", "dev"], { env });
  assert.deepEqual([recordOf(env, "dev").raise, recordOf(env, "dev").applied], [undefined, "synthetic"]);
  learn(env);
  declare(file, "confidential");
  assert.match((await runCli(["use", "dev"], { env })).stderr, /went up from synthetic to confidential/);
  assert.equal(await knows(env), false);
});

test("class and add say what a person can do when a lock is held or a folder cannot be written, never exit 70", async () => {
  const env = testEnv();
  stored(env, "confidential", { applied: "synthetic", ...openRaise() });
  const journal = path.join(dataDir(env), "history", "dev.jsonl");
  mkdirSync(path.dirname(journal), { recursive: true });
  const held = acquireLock(`${journal}.lock`, { pid: process.ppid });
  const before = profileOf(env, "dev");
  const { exit, json } = await runCli(["class", "-i", "dev", "--lower", "--data-class", "internal"], {
    env,
    ...TTY,
    stdin: "dev\n",
    seams: { historyLock: { waitMs: 50 } },
  });
  assert.deepEqual([exit, json.failure, profileOf(env, "dev")], [3, "busy", before]);
  assert.match(json.message, /^another command is working on "dev" \(since .+\): the class of "dev" was not changed$/);
  held.release();
  assert.equal((await lower(env, ["--data-class", "internal"])).exit, 0, "the same command works once the lock is free");

  if (process.platform === "win32" || process.getuid?.() === 0) return;
  const folder = path.join(env.AI4SNOW_HOME, "instances");
  chmodSync(folder, 0o500);
  try {
    const added = await add(env, OTHER, ["--data-class", "internal"]);
    assert.deepEqual([added.exit, added.json.failure, added.json.message], [64, "config", '"qa" was not added: open qa.env: EACCES']);
  } finally {
    chmodSync(folder, 0o700);
  }
});

test("add removes its new profile when the record cannot be written, and a refused add leaves no folder", async () => {
  const env = testEnv();
  // A folder in the record's place: the lock beside it can be taken, the record cannot be written.
  mkdirSync(path.join(classFile(dataDir(env), "qa"), "x"), { recursive: true });
  const { exit, json } = await add(env, OTHER, ["--data-class", "internal"]);
  assert.deepEqual([exit, json.failure, exists(env, "qa")], [64, "config", false], json.message);
  const refused = testEnv();
  const uat = await add(refused, OTHER, ["--data-class", "confidential", "--env", "uat", "--unprotected"]);
  assert.equal(uat.exit, 64);
  assert.equal(existsSync(path.join(dataDir(refused), "state", "qa")), false);
});

test("a dry run has the sweep's notice in its warnings", async () => {
  const env = testEnv();
  declare(stored(env, "synthetic"), "confidential");
  const { exit, json } = await runCli(["run", "-", "-i", "dev", "--dry-run"], { env, stdin: "return 1;" });
  assert.equal(exit, 0);
  assert.ok(json.warnings.some((warning) => /went up from synthetic to confidential/.test(warning)));
});

test("production that a person confirmed is shown at every later confirmation, stays confirmed, and keeps the class in force confidential (FIX-263)", async () => {
  const env = testEnv();
  stored(env, "confidential", { production: "2026-01-01T00:00:00.000Z" });
  assert.equal((await lower(env, ["--data-class", "confidential"])).exit, 0);
  for (const to of ["internal", "synthetic"]) {
    const { exit, stderr } = await lower(env, ["--data-class", to]);
    assert.equal(exit, 0);
    assert.match(stderr, /dev: the instance says it is production, which was shown when the class was confirmed last/);
  }
  await runOn(env, "dev", { instanceName: "dev1", instanceId: "a".repeat(32), production: "true" });
  // OD-46: the confirmed class is synthetic, the class in force confidential while the instance says it is production.
  assert.deepEqual([recordOf(env, "dev").dataClass, (await shown(env, "dev")).dataClass], ["synthetic", "confidential"]);
});

test("a long raise keeps the instance's and the record's lock renewed", (t) => {
  const env = testEnv();
  declare(stored(env, "synthetic"), "confidential");
  const ttl = (file) => {
    const { startedAt, expiresAt } = JSON.parse(readFileSync(file, "utf8"));
    return Date.parse(expiresAt) - Date.parse(startedAt);
  };
  const other = acquireLock(path.join(tempDir("ai4snow-ttl-"), "lock"));
  const fresh = ttl(other.file);
  let renewed;
  // Every look at the clock finds it ten seconds later.
  let clock = Date.now();
  t.mock.method(Date, "now", () => (clock += 10_000));
  const warnings = syncClasses(env, {
    dataDir: dataDir(env),
    configDir: env.AI4SNOW_HOME,
    cwd: () => tempDir("ai4snow-cwd-"),
    now: () => 0,
    journal: () => (renewed = [lockFile("dev", dataDir(env)), `${classFile(dataDir(env), "dev")}.lock`].map(ttl)),
  });
  assert.match(warnings[0], /went up from synthetic to confidential/);
  for (const held of renewed) assert.ok(held > fresh + 60_000, `${held} is no more than ${fresh}`);
});

test("FIX-054: a discover that meets a raise of the class holding the instance lock waits a few seconds, then is busy with its message and sends nothing", async () => {
  const env = testEnv();
  declare(stored(env, "synthetic"), "confidential");
  const profile = { name: "dev", baseUrl: "https://dev1.service-now.com", user: "admin", password: "pw", protected: false, file: "" };
  const fake = fakeFetch({});
  const slept = [];
  let held;
  let met;
  // While the raise journals what it removed, under the lock, a discover starts.
  const warnings = syncClasses(env, {
    dataDir: dataDir(env),
    configDir: env.AI4SNOW_HOME,
    cwd: () => tempDir("ai4snow-cwd-"),
    now: () => 0,
    journal: () => {
      held = JSON.parse(readFileSync(lockFile("dev", dataDir(env)), "utf8"));
      met = discover(profile, { home: dataDir(env), fetchImpl: fake.fetchImpl, lock: { sleep: (ms) => slept.push(ms) } });
    },
  });
  assert.match(warnings[0], /went up from synthetic to confidential/);
  assert.equal(held.purpose, "class");
  const result = await met;
  assert.deepEqual([result.ok, result.failure, result.startedAt], [false, "busy", held.startedAt]);
  assert.equal(
    result.message,
    `another ai-4-snow command (process ${process.pid}) has held the knowledge lock of "dev" since ${held.startedAt} and is changing its data class; nothing was sent. Run the discover again in a moment.`,
  );
  assert.equal(
    slept.reduce((sum, ms) => sum + ms, 0),
    5000,
    "it waited a few seconds for the raise first",
  );
  assert.deepEqual(fake.calls, [], "nothing was sent");
});

// FIX-282: a change of the data class that takes a stale knowledge lock over warns, as a discover and a purge do.

/** A stale knowledge lock of `dev`, as a dead holder with this purpose left it (none: a discover's, as before FIX-054); its start. */
function staleLock(env, purpose) {
  const startedAt = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
  mkdirSync(knowledgeDir("dev", dataDir(env)), { recursive: true });
  writeFileSync(lockFile("dev", dataDir(env)), JSON.stringify({ pid: process.pid, host: "elsewhere", startedAt, ...(purpose ? { purpose } : {}) }));
  return startedAt;
}
/** Pages a dead discover of `dev` staged: a checkpoint that `--resume` continues from (`base`: an incremental refresh's). */
function stagedPages(env, base) {
  const dir = stagingDir(knowledgeDir("dev", dataDir(env)));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, CHECKPOINT_FILE), JSON.stringify({ format: 1, datasets: {}, ...(base ? { base } : {}) }));
  return dir;
}
const classSteps = (env) => ({
  dataDir: dataDir(env),
  configDir: env.AI4SNOW_HOME,
  cwd: () => tempDir("ai4snow-cwd-"),
  now: () => 0,
  journal: () => undefined,
});
const took = (holder) => `changing the data class of "dev" took over a stale knowledge lock of ${holder}`;

test("FIX-282: a raise that takes a dead discover's knowledge lock over warns, naming the discover and that its staged pages went with the builds", () => {
  const env = testEnv();
  declare(stored(env, "synthetic"), "confidential");
  const startedAt = staleLock(env);
  const staging = stagedPages(env);
  const warnings = syncClasses(env, classSteps(env));
  assert.equal(
    warnings[0],
    `${took(`a discover started ${startedAt} (process ${process.pid} on elsewhere)`)}; the pages it staged were removed with the builds, so the next discover of "dev" reads from the first page`,
  );
  assert.match(warnings[1], /^the class of "dev" went up from synthetic to confidential/);
  assert.equal(existsSync(staging), false, "the raise swept discover's staging");
  assert.equal(existsSync(lockFile("dev", dataDir(env))), false, "the lock is released");
});

test("FIX-282: a raise over a dead purge's, class change's or page-less discover's knowledge lock names that holder and no staged pages, and no text planted in the lock file; one that takes no lock over warns of none", () => {
  const planted = {
    pid: process.ppid,
    host: "planted host",
    startedAt: "2026-01-01 (planted text)",
    purpose: "Planted",
    expiresAt: "2026-01-01T00:00:00.000Z",
    epoch: 1,
    token: "planted",
  };
  const of = (holder, startedAt) => took(`${holder} started ${startedAt} (process ${process.pid} on elsewhere)`);
  for (const [what, lock, staged, told] of [
    ["a purge", "purge", true, (startedAt) => of("a purge of builds masked by an older version", startedAt)],
    ["a change of the class", "class", true, (startedAt) => of("a change of the data class", startedAt)],
    // A dead discover that left no checkpoint: no word on pages.
    ["a discover without pages", "discover", false, (startedAt) => of("a discover", startedAt)],
    // FIX-076: the lock file's fields are read as namedHolder reads them; a purpose this version does not know is a discover's.
    ["a planted lock", planted, false, () => took(`a discover (process ${process.ppid})`)],
    ["no lock", undefined, true, undefined],
  ]) {
    const env = testEnv();
    declare(stored(env, "synthetic"), "confidential");
    let startedAt;
    if (typeof lock === "string") startedAt = staleLock(env, lock);
    else if (lock) writeFileSync(lockFile("dev", dataDir(env)), JSON.stringify(lock));
    // Staged pages are a discover's: a dead purge or class change left none of its own.
    if (staged) stagedPages(env);
    const warnings = syncClasses(env, classSteps(env));
    assert.deepEqual(
      warnings.filter((warning) => warning.includes("took over")),
      told ? [told(startedAt)] : [],
      what,
    );
    assert.match(warnings.at(-1), /^the class of "dev" went up from synthetic to confidential/, what);
    assert.ok(!warnings.join("\n").includes("planted"), what);
  }
});

test("FIX-282: class --lower over a dead discover's knowledge lock warns first, naming the discover and that its staged pages are kept for --resume; a lower that takes no lock over warns of none", async () => {
  const env = testEnv();
  stored(env, "internal");
  // FIX-263: an instance that says it is production, so the lower has a warning of its own, after the takeover's.
  await runOn(env, "dev", { instanceName: "dev1", instanceId: "a".repeat(32), production: "true" });
  const startedAt = staleLock(env);
  const staging = stagedPages(env, "20260101T000000Z-abcdef");
  const lowered = await lower(env, ["--data-class", "internal"]);
  assert.equal(lowered.exit, 0, lowered.stdout);
  assert.equal(lowered.json.warnings.length, 2, lowered.stdout);
  assert.equal(
    lowered.json.warnings[0],
    `${took(`a discover started ${startedAt} (process ${process.pid} on elsewhere)`)}; the pages it staged are kept for ai-4-snow discover -i dev --resume --incremental, which continues them if it can, else says why`,
  );
  assert.match(lowered.json.warnings[1], /the instance says it is production, so the class in force stays confidential/);
  assert.ok(existsSync(path.join(staging, CHECKPOINT_FILE)), "a lower sweeps nothing");
  assert.equal(existsSync(lockFile("dev", dataDir(env))), false, "the lock is released");
  const again = await lower(env, ["--data-class", "internal"]);
  assert.equal(again.exit, 0, again.stdout);
  assert.deepEqual(
    (again.json.warnings ?? []).filter((warning) => warning.includes("took over")),
    [],
  );
});

test("FIX-282: a raise that fails after taking a dead discover's knowledge lock over names the takeover before its own line", () => {
  const env = testEnv();
  declare(stored(env, "synthetic"), "confidential");
  const startedAt = staleLock(env);
  stagedPages(env);
  const warnings = syncClasses(env, {
    ...classSteps(env),
    journal: () => {
      throw new Error("the journal is not writable");
    },
  });
  assert.deepEqual(warnings, [
    `${took(`a discover started ${startedAt} (process ${process.pid} on elsewhere)`)}; the pages it staged were removed with the builds, so the next discover of "dev" reads from the first page`,
    `the data class of "dev" is not brought up to date (the journal is not writable): the next run, probe or discover tries again`,
  ]);
});

test("FIX-282: a raise that lost the knowledge lock it took over names the takeover without a word on the staged pages, which may be the new holder's", () => {
  const env = testEnv();
  declare(stored(env, "synthetic"), "confidential");
  const startedAt = staleLock(env);
  stagedPages(env);
  let taker;
  const warnings = syncClasses(env, {
    ...classSteps(env),
    // While the raise runs, a discover takes its lock over (as after a pause past its TTL) and stages pages of its own.
    cwd: () => {
      if (!taker) {
        taker = acquireLock(lockFile("dev", dataDir(env)), { root: dataDir(env), now: () => Date.now() + 10 * 60_000, pid: process.ppid, purpose: "discover" });
        stagedPages(env, "20260101T000000Z-abcdef");
      }
      return tempDir("ai4snow-cwd-");
    },
  });
  try {
    assert.ok(taker, "the new holder took the lock over");
    assert.equal(warnings[0], took(`a discover started ${startedAt} (process ${process.pid} on elsewhere)`));
    assert.equal(JSON.parse(readFileSync(lockFile("dev", dataDir(env)), "utf8")).pid, process.ppid, "the new holder keeps its lock");
  } finally {
    taker?.release();
  }
});
test(
  "class that fails to write leaves the class of before recorded, so a later raise sweeps: over an open raise, and after a raise by hand",
  { skip: process.platform === "win32" || process.getuid?.() === 0 ? "POSIX modes, not as root" : false },
  async () => {
    const failed = async (env, to) => {
      const { stdin, end } = failWrites(path.join(env.AI4SNOW_HOME, "instances"));
      const { exit } = await lower(env, ["--data-class", to], stdin);
      end();
      assert.equal(exit, 64);
    };
    // An open raise above the class in force, as `add` at a terminal leaves one.
    const env = testEnv();
    const file = stored(env, "internal", { applied: "synthetic", ...openRaise() });
    await failed(env, "synthetic");
    assert.deepEqual([recordOf(env, "dev").dataClass, recordOf(env, "dev").applied], ["internal", "internal"]);
    learn(env);
    declare(file, "confidential");
    await runCli(["use", "dev"], { env });
    assert.equal(await knows(env), false);
    // A class the profile raised, which no command has confirmed yet.
    const byHand = testEnv();
    declare(stored(byHand, "synthetic"), "confidential");
    await failed(byHand, "synthetic");
    assert.deepEqual([recordOf(byHand, "dev").dataClass, recordOf(byHand, "dev").applied], ["confidential", "synthetic"]);
  },
);

test("class whose lock was lost while it finished a raise exits 3 busy and changes nothing", async (t) => {
  const env = testEnv();
  stored(env, "confidential", { applied: "synthetic", ...openRaise() });
  // Every look at the clock finds it three hours later: past the time a lock lasts.
  let clock = Date.now();
  t.mock.method(Date, "now", () => (clock += 3 * 60 * 60_000));
  const { exit, json } = await lower(env, ["--data-class", "internal"]);
  assert.deepEqual([exit, json.failure], [3, "busy"], json.message);
  assert.equal(recordOf(env, "dev").dataClass, "confidential");
  assert.match(profileOf(env, "dev"), /SN_DATA_CLASS=confidential/);
});
