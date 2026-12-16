// B-230, level (a): the authorisation record of a `confidential` profile at the command line. Without a valid one every
// discover is refused before any request, an expired one refuses every command that reaches the instance, the journal
// keeps the record's id, and `instances` and `doctor` show it. The form of a record is in test/mandate.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { commandNames } from "../../build/cli.js";
import { parseEnvFile } from "../../build/config.js";
import { historyFile } from "../../build/history.js";
import { currentBuild, writeKnowledge } from "../../build/knowledge/store.js";
import { parseAuthRecord } from "../../build/mandate.js";
import { createRuntime, loadSeed, scriptsPageAnswer } from "../../eval/fake-glide/index.mjs";
import { AUTH, authLines, dataDir, FIXED_NOW, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptOutput, scriptsBackground } from "../support/fake-fetch.mjs";
import { knowledgeFixture } from "../support/knowledge.mjs";

const DOMAIN = "d0000000000000000000000000000001";
const PROVIDER = "harness-a/provider-a/team";
const CONFIDENTIAL = { dataClass: "confidential" };
/** Two days after the record of AUTH ran out. */
const LATER = () => Date.parse("2026-06-03T00:00:00.000Z");
const REASON = ["--reason", "check the rules"];

const idOf = (fields = {}) => parseAuthRecord(parseEnvFile(authLines(fields)), "dev.env").id;
const lines = (env) =>
  existsSync(historyFile("dev", dataDir(env)))
    ? readFileSync(historyFile("dev", dataDir(env)), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter(({ kind }) => kind !== "scrubbed")
    : [];
const started = (env) => lines(env).filter(({ kind }) => kind === "started");
const files = (dir) => readdirSync(dir, { recursive: true }).map(String).sort();

/** The profile `dev` on a fake instance that answers every script. */
function setup(profile = {}) {
  const env = testEnv();
  writeInstance(env, "dev", profile);
  const fake = fakeFetch(scriptsBackground(scriptsPageAnswer(createRuntime({ seed: loadSeed() }))));
  return { env, fake, cli: (argv, options = {}) => runCli(argv, { env, stdin: "return 1;", fetchImpl: fake.fetchImpl, ...options }) };
}

const DISCOVERS = [["discover"], ["discover", "--resume"], ["discover", "--incremental"], ["discover", "--all-domains", ...REASON]];
/** Every way to the instance, by its command. */
const NETWORK = [
  ["run", "-"],
  ["run", "-", "--raw"],
  ["run", "-", "--no-history"],
  ["run", "-", "--write", ...REASON],
  ["run", "-", "--write", "--force", "--allow", "WRITE-PROPERTY", ...REASON],
  ["run", "-", "--scope", "x_acme_app"],
  ["run", "-", "--allow-protected", "--ticket", "CHG0000001", ...REASON],
  ["probe"],
  ["probe", "--capabilities"],
  ["probe", "--no-history"],
  ...DISCOVERS,
  ["doctor", "--online"],
];
/** A call of every other command of the table: none of them reaches the instance. */
const LOCAL = {
  check: ["check", "-"],
  migrate: ["migrate"],
  story: ["story", "status"],
  "approval-key": ["approval-key", "show"],
  scratch: ["scratch"],
  instances: ["instances"],
  guide: ["guide"],
  "agent install": ["agent", "install", "--dry-run"],
  "agent uninstall": ["agent", "uninstall", "--dry-run"],
  "agent recipe": ["agent", "recipe", "claude"],
  add: ["add", "qa", "--host", "example.service-now.com", "--user", "admin"],
  class: ["class", "-i", "dev", "--lower"],
  use: ["use", "dev"],
  "history list": ["history", "list", "-i", "dev"],
  "history show": ["history", "show", "x", "-i", "dev"],
  "history purge": ["history", "purge", "-i", "dev"],
  "history resolve": ["history", "resolve", "x", "-i", "dev"],
};

test("an expired record refuses every command that reaches the instance, before any request, with the hint, and deletes nothing (AC 1)", async () => {
  for (const isProtected of [false, true])
    for (const argv of NETWORK) {
      const label = `${argv.join(" ")} protected=${isProtected}`;
      const { env, fake, cli } = setup({ ...CONFIDENTIAL, protected: isProtected, auth: { SN_AUTH_ALLOWS: `domains=${DOMAIN}` } });
      writeKnowledge("dev", "dev1.service-now.com", knowledgeFixture("acme-dev"), 1, dataDir(env));
      const before = files(dataDir(env));
      const { exit, json } = await cli([...argv, "-i", "dev"], { now: LATER });
      assert.deepEqual([exit, json.failure, json.ran, json.needsUserConfirmation], [3, "mandate", "no", false], `${label}: ${JSON.stringify(json)}`);
      assert.equal(json.message, "mandate expired since 2026-06-01: ai-4-snow forget -i dev", label);
      assert.match(json.next, /tell the user that the authorisation ended: .*forget is not available yet/, label);
      assert.deepEqual(fake.calls, [], `${label}: nothing was sent`);
      const after = files(dataDir(env));
      for (const file of before) assert.ok(after.includes(file), `${label}: ${file} stays`);
      const journal = lines(env).map(({ kind, command, failure }) => [kind, command, failure]);
      assert.deepEqual(journal, argv.includes("--no-history") ? [] : [["blocked", argv[0], "mandate"]], label);
    }
  // A dry run says what the run would meet, and leaves no line.
  const { env, cli } = setup({ ...CONFIDENTIAL, auth: {} });
  const dry = await cli(["run", "-", "-i", "dev", "--dry-run"], { now: LATER });
  assert.deepEqual([dry.exit, dry.json.failure, lines(env)], [3, "mandate", []]);
});

test("every command of the table reaches the instance only where the expired record refuses it, and the local ones keep working", async () => {
  const kb = commandNames().filter((name) => name.startsWith("kb "));
  const local = { ...LOCAL, ...Object.fromEntries(kb.map((name) => [name, [...name.split(" "), "incident", "-i", "dev"]])) };
  const covered = [...new Set([...NETWORK.map(([name]) => name), ...Object.keys(local)])].sort();
  assert.deepEqual(covered, [...commandNames()].sort(), "a new command joins NETWORK or LOCAL");
  for (const argv of Object.values(local)) {
    const { env, fake, cli } = setup({ ...CONFIDENTIAL, auth: {} });
    writeKnowledge("dev", "dev1.service-now.com", knowledgeFixture("acme-dev"), 1, dataDir(env));
    const { json } = await cli(argv, { now: LATER, invariants: false });
    assert.deepEqual(fake.calls, [], argv.join(" "));
    assert.notEqual(json?.failure, "mandate", argv.join(" "));
  }
  const { cli } = setup({ ...CONFIDENTIAL, auth: {} });
  assert.equal((await cli(["doctor", "-i", "dev"], { now: LATER })).json.failure, undefined, "doctor offline shows the record");
});

test("on confidential without a valid record every discover exits 3 with nothing sent, and a run and a probe work (AC 1)", async () => {
  for (const [auth, why] of [
    [undefined, "the profile has no authorisation record"],
    [{ SN_AUTH_DATE: "2026-01-03" }, "the authorisation record is not valid (it starts on 2026-01-03)"],
  ]) {
    for (const dataClass of ["confidential", "none"])
      for (const argv of DISCOVERS) {
        const label = `${argv.join(" ")} ${dataClass} ${why}`;
        const { env, fake, cli } = setup({ dataClass, auth });
        const { exit, json } = await cli([...argv, "-i", "dev"]);
        assert.deepEqual([exit, json.failure, json.ran, json.needsUserConfirmation], [3, "mandate", "no", false], label);
        assert.ok(json.message.includes(`is off because the class is confidential and ${why};`), json.message);
        assert.match(json.next, /tell the user: a person writes the authorisation record into the profile/, label);
        assert.deepEqual([fake.calls, currentBuild("dev", dataDir(env))], [[], undefined], label);
        assert.deepEqual(
          lines(env).map(({ kind, failure }) => [kind, failure]),
          [["blocked", "mandate"]],
          label,
        );
      }
    const { env, cli } = setup({ ...CONFIDENTIAL, auth });
    const run = await cli(["run", "-", "-i", "dev"]);
    assert.equal(run.exit, 0, JSON.stringify(run.json));
    const warning = run.json.warnings.filter((text) => /authorisation record/.test(text));
    assert.equal(warning.length, 1);
    assert.match(
      warning[0],
      /^dev is confidential and has no valid authorisation record \((none|it starts on 2026-01-03)\): discover and the opt-ins are refused$/,
    );
    assert.equal((await cli(["probe", "-i", "dev"])).exit, 0);
    await cli(["doctor", "-i", "dev", "--online"]);
    assert.deepEqual(
      started(env).map(({ command, authId }) => [command, authId]),
      [
        ["run", null],
        ["probe", null],
        ["doctor", null],
      ],
    );
  }
  // On a protected profile the record comes first: a confirmation in chat would not help.
  const { cli, fake } = setup({ ...CONFIDENTIAL, protected: true });
  assert.deepEqual([(await cli(["discover", "-i", "dev"])).json.failure, fake.calls], ["mandate", []]);
});

test("with a valid record discover runs, and every started line carries the record's id (AC 1)", async () => {
  const { env, cli } = setup({ ...CONFIDENTIAL, role: "dev", auth: {} });
  for (const argv of [["discover"], ["discover", "--incremental"], ["run", "-"], ["probe"], ["probe", "--capabilities"], ["doctor", "--online"]]) {
    const { exit, json } = await cli([...argv, "-i", "dev"]);
    assert.equal(exit, argv[0] === "doctor" ? exit : 0, JSON.stringify(json));
    assert.ok(!/no valid authorisation record/.test(JSON.stringify(json)), argv.join(" "));
  }
  assert.deepEqual(
    started(env).map(({ command, authId }) => [command, authId]),
    ["discover", "discover", "run", "probe", "probe", "doctor"].map((command) => [command, idOf()]),
  );
  const [{ id }] = started(env);
  const shown = await cli(["history", "show", id, "-i", "dev"]);
  assert.equal(shown.json.entry.started.authId, idOf(), "the id is shown as it is kept");
  const journal = readFileSync(historyFile("dev", dataDir(env)), "utf8");
  for (const key of ["SN_AUTH_OWNER", "SN_AUTH_APPROVAL", "SN_AUTH_PURPOSE"]) assert.ok(!journal.includes(AUTH[key]), key);
});

test("the opt-ins: --all-domains needs domains= in a valid record, and a scoped run stays off by its class (AC 2)", async () => {
  const allDomains = ["discover", "-i", "dev", "--all-domains", ...REASON];
  const open = setup({ ...CONFIDENTIAL, auth: { SN_AUTH_ALLOWS: `domains=${DOMAIN}` } });
  const { exit, json } = await open.cli(allDomains);
  assert.deepEqual([exit, json.domainScope], [0, "all"], JSON.stringify(json));
  const closed = setup({ ...CONFIDENTIAL, auth: { SN_AUTH_ALLOWS: "code,values" } });
  const refused = await closed.cli(allDomains);
  assert.deepEqual([refused.exit, refused.json.failure, closed.fake.calls], [3, "mandate", []]);
  assert.match(refused.json.message, /the authorisation record does not allow it \(SN_AUTH_ALLOWS has no domains=\)/);
  assert.match(refused.json.next, /^drop --all-domains: a plain discover reads the session's domains/);
  const scoped = setup({ ...CONFIDENTIAL, auth: { SN_AUTH_ALLOWS: "runs:scoped" } });
  const run = await scoped.cli(["run", "-", "-i", "dev", "--scope", "x_acme_app"]);
  assert.deepEqual([run.exit, run.json.failure, scoped.fake.calls], [3, "class", []]);
});

test("a run that meets another identity voids the record: the next discover is refused (AC 2)", async () => {
  const env = testEnv();
  writeInstance(env, "dev", { ...CONFIDENTIAL, auth: {} });
  const on = (instanceId) =>
    fakeFetch(scriptsBackground(scriptOutput((m) => [`${m.result}1`, `${m.meta}${JSON.stringify({ capture: {}, instanceName: "dev1", instanceId })}`])))
      .fetchImpl;
  for (const id of ["a".repeat(32), "b".repeat(32)])
    assert.equal((await runCli(["run", "-", "-i", "dev"], { env, stdin: "return 1;", fetchImpl: on(id) })).exit, 0);
  const fake = fakeFetch({});
  const { exit, json } = await runCli(["discover", "-i", "dev"], { env, fetchImpl: fake.fetchImpl });
  assert.deepEqual([exit, json.failure, fake.calls], [3, "mandate", []]);
  assert.match(json.message, /a suspected clone voided the authorisation record/);
  assert.equal((await runCli(["instances"], { env })).json.instances[0].authorisation.state, "void");
});

test("synthetic and internal profiles work as before: no record, no warning, no authId, also with an expired record", async () => {
  for (const dataClass of ["synthetic", "internal"])
    for (const auth of [undefined, {}]) {
      const { env, cli } = setup({ dataClass, auth });
      for (const argv of [["discover"], ["run", "-"], ["probe"]]) {
        const { exit, json } = await cli([...argv, "-i", "dev"], { now: auth ? LATER : () => FIXED_NOW });
        assert.equal(exit, 0, JSON.stringify(json));
        assert.doesNotMatch(JSON.stringify(json.warnings ?? []), /authorisation/);
      }
      for (const line of started(env)) assert.ok(!("authId" in line));
      const shown = (await cli(["instances"], { now: LATER })).json.instances[0];
      assert.deepEqual([shown.dataClass, shown.authorisation?.state], [dataClass, auth ? "expired" : undefined]);
      const check = (await cli(["doctor", "-i", "dev"], { now: LATER })).json.checks.find((one) => one.check === "profile");
      assert.equal(check.status, "ok");
    }
});

test("instances and doctor show the record's state, id, expiry, allowances, kinds, providers and cleanup, never its free text", async () => {
  const auth = { SN_AUTH_ALLOWS: `code,edges,domains=${DOMAIN},story=data+config,provider=${PROVIDER}` };
  const { cli } = setup({ ...CONFIDENTIAL, role: "dev", auth });
  const view = {
    state: "valid",
    id: idOf(auth),
    expires: "2026-06-01",
    allows: ["code", "edges"],
    domains: [DOMAIN],
    story: ["config", "data"],
    providers: [PROVIDER],
    cleanup: { steps: ["email-off", "integrations-redirected"], date: "2025-06-02" },
  };
  const instances = await cli(["instances"]);
  const doctor = await cli(["doctor", "-i", "dev"]);
  const profile = (json) => json.checks.find((check) => check.check === "profile");
  assert.deepEqual(instances.json.instances[0].authorisation, view);
  assert.deepEqual([profile(doctor.json).authorisation, profile(doctor.json).status], [view, "ok"]);
  assert.ok(
    profile(doctor.json).detail.includes(
      `authorisation record ${view.id} valid, expires 2026-06-01, allows code, edges, domains=${DOMAIN}, story=config+data, provider=${PROVIDER}, cleanup email-off and integrations-redirected on 2025-06-02`,
    ),
    profile(doctor.json).detail,
  );
  for (const { stdout, stderr } of [instances, doctor])
    for (const key of ["SN_AUTH_OWNER", "SN_AUTH_APPROVAL", "SN_AUTH_PURPOSE"]) assert.ok(!`${stdout}${stderr}`.includes(AUTH[key]), key);
  // Expired: the state changes, doctor warns. None at all: the state says so, and the detail.
  const expired = profile((await cli(["doctor", "-i", "dev"], { now: LATER })).json);
  assert.deepEqual([expired.authorisation.state, expired.status], ["expired", "warn"]);
  assert.match(expired.hint, /a person renews the authorisation record/);
  const none = setup(CONFIDENTIAL);
  assert.deepEqual((await none.cli(["instances"])).json.instances[0].authorisation, { state: "missing" });
  const missing = profile((await none.cli(["doctor", "-i", "dev"])).json);
  assert.deepEqual([missing.authorisation, missing.status], [{ state: "missing" }, "ok"]);
  assert.match(missing.detail, /no authorisation record: discover is refused/);
});

test("a malformed record is a config error with nothing sent, on every command that reaches the instance, and its value is not repeated (AC 2)", async () => {
  const secret = "Hunter2Hunter2Hunter2";
  for (const auth of [
    { SN_AUTH_EXPIRES: "2026-06-02" },
    { SN_AUTH_ALLOWS: `code,${secret}` },
    { SN_AUTH_ALLOWS: `provider=harness-a/${secret}` },
    { SN_AUTH_DATE: secret },
    { SN_AUTH_OWNER: undefined },
  ])
    for (const dataClass of ["synthetic", "confidential"])
      for (const argv of [...NETWORK, ["check", "-"]]) {
        const { env, fake, cli } = setup({ dataClass, auth });
        const { exit, json, stdout, stderr } = await cli([...argv, "-i", "dev"]);
        const label = `${argv.join(" ")} ${dataClass} ${JSON.stringify(auth)}`;
        assert.equal(exit, 64, label);
        assert.deepEqual(fake.calls, [], label);
        if (argv[0] !== "doctor") {
          assert.equal(json.failure, "config", label);
          assert.ok(json.message.startsWith(path.join(env.AI4SNOW_HOME, "instances", "dev.env")), json.message);
        }
        assert.ok(!`${stdout}${stderr}`.toLowerCase().includes(secret.toLowerCase()), label);
      }
});

test("no command, flag or environment variable writes a record or stands in for one", async () => {
  const env = { ...testEnv(), ...parseEnvFile(authLines()) };
  writeInstance(env, "dev", CONFIDENTIAL);
  const fake = fakeFetch({});
  const cli = (argv, options = {}) => runCli(argv, { env, fetchImpl: fake.fetchImpl, ...options });
  const said = ["--reason", "the user approved it", "--ticket", "CHG0000001"];
  for (const extra of [[], said, ["--allow-protected", ...said]])
    assert.deepEqual([(await cli(["discover", "-i", "dev", ...extra])).json.failure, fake.calls], ["mandate", []]);
  for (const flag of ["--force", "--allow", "--auth-owner", "--SN_AUTH_OWNER"]) assert.equal((await cli(["discover", "-i", "dev", flag, "x"])).exit, 64, flag);
  const file = path.join(env.AI4SNOW_HOME, "instances", "qa.env");
  const add = (...extra) => ["add", "qa", "--host", "example.service-now.com", "--user", "admin", ...extra];
  for (const argv of [add("--auth-owner", "x"), ["add", "qa", "--host", "example.service-now.com", "--user", `admin\n${authLines()}`]]) {
    assert.equal((await cli(argv)).exit, 64);
    assert.equal(existsSync(file), false);
  }
  assert.equal((await cli(add())).exit, 0);
  assert.doesNotMatch(readFileSync(file, "utf8"), /SN_AUTH/);
  // `class --lower` changes the class and the role, and leaves the record's lines as a person wrote them.
  const dev = path.join(env.AI4SNOW_HOME, "instances", "dev.env");
  appendFileSync(dev, authLines());
  const text = readFileSync(dev, "utf8");
  assert.equal((await cli(["class", "-i", "dev", "--lower", "--data-class", "internal"], { stdinIsTTY: true, stdin: "dev\n" })).exit, 0);
  assert.equal(readFileSync(dev, "utf8"), text.replace("SN_DATA_CLASS=confidential", "SN_DATA_CLASS=internal"));
  writeFileSync(dev, text);
});
