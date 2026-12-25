// B-230: the authorisation record (src/mandate.ts): its form, its days, what it allows (level a), the check a story
// frame off `synthetic` makes (level b), and README's template. The commands are in test/cli/mandate.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { classFile, classState, writeClassRecord } from "../build/class-record.js";
import { ConfigError, describeInstances, loadInstance, loadProfileFlags, parseEnvFile } from "../build/config.js";
import { profileCheck } from "../build/doctor.js";
import { classOf } from "../build/flags/add.js";
import { ALLOW_TOKENS, authorisationView, CLEANUP_STEPS, parseAuthRecord, recordOn, STORY_KINDS } from "../build/mandate.js";
import { checkFrameRecord, dataPolicy, RECORD_STATES } from "../build/policy.js";
import { KIND_NAMES } from "../build/story/types.js";
import { cliFiles } from "./support/cli-source.mjs";
import { AUTH, authLines, dataDir, FIXED_NOW, testEnv, writeInstance } from "./support/cli.mjs";

const FILE = path.join("cfg", "instances", "dev.env");
const DOMAIN = "d0000000000000000000000000000001";
const OTHER_DOMAIN = "d0000000000000000000000000000002";
const PROVIDER = "harness-a/provider-a/team";
const parse = (fields = {}) => parseAuthRecord(parseEnvFile(authLines(fields)), FILE);
const at = (day, time = "12:00:00.000") => Date.parse(`${day}T${time}Z`);
/** The ConfigError of a record with `fields`: it names the file, and never repeats a value. */
const refused = (fields, message) =>
  assert.throws(
    () => parse(fields),
    (error) => {
      assert.ok(error instanceof ConfigError, String(error));
      assert.ok(error.message.startsWith(`${FILE}: `), error.message);
      assert.match(error.message, message);
      for (const value of Object.values(fields)) if (value && value.length > 8) assert.ok(!error.message.includes(value), error.message);
      return true;
    },
    JSON.stringify(fields),
  );

test("a profile without an SN_AUTH_ line has no record; a complete one parses, and its id follows its fields, not their spelling", () => {
  assert.equal(parseAuthRecord({ SN_INSTANCE: "dev1", SN_USER: "admin" }, FILE), undefined);
  const record = parse({ SN_AUTH_ALLOWS: `Code, edges,story=data+config,provider=${PROVIDER},domains=${DOMAIN}|${OTHER_DOMAIN} # as approved` });
  const { id, ...fields } = record;
  assert.match(id, /^[0-9a-f]{32}$/, "the form of a frame's authId");
  assert.deepEqual(fields, {
    owner: AUTH.SN_AUTH_OWNER,
    approval: AUTH.SN_AUTH_APPROVAL,
    purpose: AUTH.SN_AUTH_PURPOSE,
    date: "2025-06-01",
    expires: "2026-06-01",
    allows: ["code", "edges"],
    domains: [DOMAIN, OTHER_DOMAIN],
    story: ["config", "data"],
    providers: [PROVIDER],
    cleanup: { steps: ["email-off", "integrations-redirected"], date: "2025-06-02" },
  });
  const reordered = parse({ SN_AUTH_ALLOWS: `edges,code,domains=${OTHER_DOMAIN}|${DOMAIN},provider=${PROVIDER},story=config+data` });
  assert.equal(reordered.id, id);
  for (const key of Object.keys(AUTH)) {
    const other = { SN_AUTH_ALLOWS: "code", SN_AUTH_CLEANUP: "email-off" }[key] ?? (/DATE|EXPIRES/.test(key) ? "2025-12-31" : "another");
    assert.notEqual(parse({ [key]: other }).id, parse().id, key);
  }
});

test("every token of the grammar parses; an unknown, malformed or repeated one is a config error that does not repeat it", () => {
  for (const token of ALLOW_TOKENS) assert.deepEqual(parse({ SN_AUTH_ALLOWS: token }).allows, [token]);
  assert.deepEqual(STORY_KINDS, KIND_NAMES);
  for (const kind of KIND_NAMES) assert.deepEqual(parse({ SN_AUTH_ALLOWS: `story=${kind}` }).story, [kind]);
  assert.deepEqual(parse({ SN_AUTH_ALLOWS: `provider=a/b/c,provider=${PROVIDER}` }).providers, ["a/b/c", PROVIDER]);
  for (const bad of [
    "everything",
    "*",
    "code outline",
    "code,",
    ",code",
    "code,,edges",
    "code,code",
    "code=yes",
    "runs",
    "runs:global",
    "story",
    "story=",
    "story=data+",
    "story=data+data",
    "story=never",
    "story=*",
    "story=data,story=config",
    "domains",
    "domains=",
    "domains=all",
    "domains=global",
    `domains=${DOMAIN.slice(1)}`,
    `domains=${DOMAIN}0`,
    `domains=0${DOMAIN}`,
    `domains=${DOMAIN}|${DOMAIN}`,
    `domains=${DOMAIN},domains=${OTHER_DOMAIN}`,
    "provider=",
    "provider=harness-a",
    "provider=harness-a/provider-a",
    "provider=harness-a/provider-a/",
    "provider=harness-a//team",
    "provider=harness-a/provider-a/team/more",
    "provider=harness-a/*/team",
    "provider=harness a/provider-a/team",
    `provider=${"a".repeat(41)}/b/c`,
    `provider=${PROVIDER},provider=${PROVIDER}`,
  ])
    refused({ SN_AUTH_ALLOWS: bad }, /SN_AUTH_ALLOWS/);
  refused({ SN_AUTH_ALLOWS: Array.from({ length: 300 }, (_, i) => `provider=a/b/c${i}`).join(",") }, /SN_AUTH_ALLOWS is longer than 2000/);
});

test("a record that lacks a field, has an unknown one, a placeholder or an over-long text is a config error; an empty SN_AUTH_ALLOWS allows no opt-in", () => {
  for (const key of ["SN_AUTH_OWNER", "SN_AUTH_APPROVAL", "SN_AUTH_PURPOSE", "SN_AUTH_DATE", "SN_AUTH_EXPIRES"])
    for (const value of [undefined, "", '"  "', "# later"]) refused({ [key]: value }, new RegExp(`not complete: ${key} missing or empty`));
  refused({ SN_AUTH_ALLOWS: undefined }, /not complete: SN_AUTH_ALLOWS/);
  for (const value of ["", "# none yet"]) {
    const { allows, domains, story, providers } = parse({ SN_AUTH_ALLOWS: value });
    assert.deepEqual([allows, domains, story, providers], [[], [], [], []]);
  }
  for (const key of ["SN_AUTH_EXPIRE", "SN_AUTH_ALLOW", "sn_auth_owner", "SN_AUTH_"]) refused({ [key]: "1" }, /is not a field of the authorisation record/);
  // A name that cannot be a mistyped field may be a pasted value: it is not repeated.
  for (const tail of ["Xk29vQ7", "ABCDEFGHIJKLMNOPQ"])
    assert.throws(
      () => parse({ [`SN_AUTH_${tail}`]: "1" }),
      (error) => /a line that starts with SN_AUTH_ is not a field/.test(error.message) && !`${error.message} ${error.hint}`.includes(tail),
    );
  for (const key of ["SN_AUTH_OWNER", "SN_AUTH_APPROVAL", "SN_AUTH_PURPOSE"]) {
    assert.equal(parse({ [key]: "x".repeat(200) }).id.length, 32);
    // The template's placeholder counts as unfilled wherever it stands in the value.
    const unfilled = ["<who owns the instance>", "<who owns the instance> # fill in", "the owner: <who>", '"<who>"', "<>"];
    for (const value of ["x".repeat(201), ...unfilled, "two\u0085lines"]) refused({ [key]: value }, new RegExp(`${key} must be one plain line`));
  }
  // The cleanup: both lines or none, known steps only.
  assert.equal(parse({ SN_AUTH_CLEANUP: undefined, SN_AUTH_CLEANUP_DATE: undefined }).cleanup, undefined);
  for (const fields of [
    { SN_AUTH_CLEANUP: undefined },
    { SN_AUTH_CLEANUP_DATE: undefined },
    { SN_AUTH_CLEANUP: "all" },
    { SN_AUTH_CLEANUP: "email-off,email-off" },
    { SN_AUTH_CLEANUP_DATE: "2025-02-29" },
  ])
    refused(fields, /SN_AUTH_CLEANUP/);
});

test("days: an impossible one, an expiry before the approval or more than 12 months after it are config errors", () => {
  for (const key of ["SN_AUTH_DATE", "SN_AUTH_EXPIRES"])
    for (const day of ["2025-02-29", "2025-13-01", "2025-06-31", "2025-6-1", "01.06.2025", "2025-06-01T00:00:00Z", "+02025-06-01", "tomorrow"])
      refused({ [key]: day }, new RegExp(`${key} must be a calendar day`));
  const span = (date, expires) => parse({ SN_AUTH_DATE: date, SN_AUTH_EXPIRES: expires });
  for (const [date, expires] of [
    ["2025-06-01", "2025-06-01"],
    ["2025-06-01", "2026-06-01"],
    ["2027-03-01", "2028-03-01"],
    ["2028-02-29", "2029-02-28"],
  ])
    assert.equal(span(date, expires).expires, expires);
  for (const [date, expires] of [
    ["2025-06-01", "2026-06-02"],
    ["2025-06-01", "2125-06-01"],
    ["2027-02-28", "2028-02-29"],
    ["2028-02-29", "2029-03-01"],
    ["9999-01-01", "9999-12-31"],
  ])
    refused({ SN_AUTH_DATE: date, SN_AUTH_EXPIRES: expires }, /more than 12 months after/);
  refused({ SN_AUTH_DATE: "2025-06-02", SN_AUTH_EXPIRES: "2025-06-01" }, /is before SN_AUTH_DATE/);
});

test("the state of a day: valid from the approval's day to the end of the expiry day, by UTC in every time zone", () => {
  const record = parse();
  const state = (now) => recordOn(record, () => now).record;
  const zone = process.env.TZ;
  try {
    for (const tz of ["UTC", "Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
      process.env.TZ = tz;
      assert.equal(state(at("2025-05-31", "23:59:59.999")), "invalid", tz);
      assert.equal(state(at("2025-06-01", "00:00:00.000")), "valid", tz);
      assert.equal(state(at("2026-06-01", "23:59:59.999")), "valid", tz);
      assert.equal(state(at("2026-06-02", "00:00:00.000")), "expired", tz);
    }
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
  assert.equal(recordOn(record, () => at("2025-05-01")).recordWhy, "it starts on 2025-06-01");
  assert.equal(recordOn(record, () => at("2027-01-01")).recordExpired, "2026-06-01");
  assert.deepEqual(
    recordOn(undefined, () => FIXED_NOW),
    { record: "missing" },
  );
});

/** A `confidential` profile's policy with a record of `fields` at `now`. */
const policyOf = (fields, { now = FIXED_NOW, gates, ...input } = {}) =>
  dataPolicy({ profile: "dev", dataClass: "confidential", protected: false, role: "undeclared", ...recordOn(parse(fields), () => now), ...input }, gates);

test("level (a): each opt-in needs its own line; edges without code opens the names and keeps the bodies off (AC 2, AC 4)", () => {
  const gates = { maskingGate: true, codeOnInternal: true, codeOnConfidential: true, scopedRunsOnConfidential: true };
  const cells = { code: "code", outline: "outline", edges: "edges", scopedRuns: "runs:scoped", allDomains: `domains=${DOMAIN}` };
  for (const [cell, token] of Object.entries(cells)) {
    const policy = policyOf({ SN_AUTH_ALLOWS: token }, { gates });
    for (const other of Object.keys(cells)) assert.equal(policy[other].on, other === cell, `${token}: ${other}`);
    const without = Object.values(cells).filter((one) => one !== token);
    const { refusal } = policyOf({ SN_AUTH_ALLOWS: without.join(",") }, { gates })[cell];
    assert.deepEqual([refusal.failure, refusal.exit, refusal.needsUserConfirmation], ["mandate", 3, false], cell);
    const lacks = token.replace(/=.*/, "=");
    assert.ok(refusal.message.includes(`the authorisation record does not allow it (SN_AUTH_ALLOWS has no ${lacks});`), refusal.message);
    assert.equal(policyOf({ SN_AUTH_ALLOWS: token }, { gates, protected: true })[cell].refusal.failure, "protected");
  }
  const names = policyOf({ SN_AUTH_ALLOWS: "edges" });
  assert.deepEqual([names.edges.on, names.code.on, names.outline.on, names.discover.on], [true, false, false, true]);
  // As built: the code and scoped-run cells stay the class's whatever the record allows (OD-61), and nothing keeps a value.
  const all = policyOf({ SN_AUTH_ALLOWS: `${ALLOW_TOKENS.join(",")},domains=${DOMAIN}` });
  for (const cell of ["code", "scopedRuns", "keptValues"]) assert.equal(all[cell].refusal.failure, "class", cell);
  assert.equal(policyOf({ SN_AUTH_ALLOWS: "values" }, { gates }).keptValues.refusal.failure, "class");
});

test("on confidential a dev, test or clone profile needs both cleanup steps, done by that day; the other roles and classes do not", () => {
  const steps = [
    [{}, true],
    [{ SN_AUTH_CLEANUP: "email-off" }, false],
    [{ SN_AUTH_CLEANUP: undefined, SN_AUTH_CLEANUP_DATE: undefined }, false],
    [{ SN_AUTH_CLEANUP_DATE: "2026-01-03" }, false],
    [{ SN_AUTH_CLEANUP_DATE: "2026-01-02" }, true],
  ];
  for (const [fields, done] of steps) {
    for (const role of ["dev", "test", "clone", "uat", "staging", "undeclared"]) {
      const valid = done || !["dev", "test", "clone"].includes(role);
      const { record, discover, authorisation } = policyOf(fields, { role });
      assert.deepEqual([record, discover.on], [valid ? "valid" : "invalid", valid], `${role} ${JSON.stringify(fields)}`);
      if (!valid) assert.match(discover.refusal.message, /is not valid \(it does not confirm the cleanup after a clone, which the role \w+ needs\)/);
      assert.equal(authorisation.state, record);
    }
    assert.equal(policyOf(fields, { role: "dev", dataClass: "internal" }).authorisation.state, "valid");
  }
});

test("a suspected clone, and a class record that cannot be read, void the record; an expired one stays expired (AC 2)", () => {
  const env = testEnv();
  const home = dataDir(env);
  writeInstance(env, "dev", { dataClass: "confidential", auth: {} });
  const state = (now = FIXED_NOW) => classOf("dev", env, home, () => now).policy;
  assert.equal(state().record, "valid");
  const base = { v: 1, dataClass: "confidential", role: "undeclared", confirmedAt: "2026-01-01T00:00:00.000Z", confirmedBy: "class", applied: "confidential" };
  const clone = { at: "2026-01-01T00:00:00.000Z", signals: ["instance-id"], marks: { instanceId: "other" } };
  writeClassRecord(home, "dev", { ...base, clone });
  assert.deepEqual([state().record, state().discover.on, state().network.on], ["void", false, true]);
  assert.equal(state(at("2026-07-01")).record, "expired");
  assert.equal(state(at("2026-07-01")).network.on, false);
  writeFileSync(classFile(home, "dev"), "{");
  assert.deepEqual([state().record, state().discover.on], ["invalid", false]);
  assert.match(state().discover.refusal.message, /the record of the confirmed class cannot be read/);
  assert.deepEqual([state(at("2026-07-01")).record, state(at("2026-07-01")).network.on], ["expired", false]);
  // A raised internal profile needs a record like a declared confidential one.
  writeInstance(env, "qa", { dataClass: "internal" });
  writeClassRecord(home, "qa", { ...base, dataClass: "internal", applied: "internal", production: base.confirmedAt });
  assert.equal(classOf("qa", env, home, () => FIXED_NOW).policy.discover.refusal.failure, "mandate");
});

test("every reader of a profile refuses a malformed record, on every class; instances then shows it as protected and confidential", () => {
  for (const dataClass of ["synthetic", "internal", "confidential"]) {
    const env = testEnv();
    const file = writeInstance(env, "dev", { dataClass });
    appendFileSync(file, "SN_AUTH_EXPIRES=2099-01-01\n");
    for (const read of [loadInstance, loadProfileFlags])
      assert.throws(
        () => read("dev", env),
        (error) => error instanceof ConfigError && error.message.startsWith(`${file}: the authorisation record is not complete`),
      );
    const [shown] = describeInstances(env);
    assert.deepEqual([shown.protected, shown.dataClass, shown.ready], [true, "confidential", false]);
    assert.match(shown.problem, /authorisation record is not complete/);
    assert.equal(profileCheck("dev", env, dataDir(env)).check.status, "fail");
    // A key defined twice is refused before either value is read.
    writeFileSync(file, `${readFileSync(file, "utf8").replace(/^SN_AUTH.*\n/m, "")}${authLines()}SN_AUTH_EXPIRES=2026-05-01\n`);
    assert.throws(() => loadProfileFlags("dev", env), /SN_AUTH_EXPIRES is defined more than once/);
  }
});

test("checkFrameRecord: synthetic needs nothing; off it a valid record whose story= and provider= cover the frame (AC 3)", () => {
  const env = testEnv();
  const home = dataDir(env);
  let n = 0;
  const profile = ({ dataClass = "internal", role, auth, record, now = FIXED_NOW }) => {
    const name = `p${n++}`;
    writeInstance(env, name, { dataClass, ...(role ? { role } : {}), ...(auth ? { auth } : {}) });
    if (record)
      writeClassRecord(home, name, {
        v: 1,
        dataClass,
        role: "undeclared",
        confirmedAt: "2026-01-01T00:00:00.000Z",
        confirmedBy: "class",
        applied: dataClass,
        ...record,
      });
    return { name, policy: classOf(name, env, home, () => now).policy };
  };
  const covers = { SN_AUTH_ALLOWS: `story=data,provider=${PROVIDER}` };
  const frame = { kinds: ["data"], provider: PROVIDER };
  const clone = { at: "2026-01-01T00:00:00.000Z", signals: ["instance-id"], marks: {} };
  const rows = [
    ["synthetic", { dataClass: "synthetic" }, { kinds: ["config"], provider: null }, undefined],
    ["synthetic that says it is production", { dataClass: "synthetic", record: { production: "2026-01-01T00:00:00.000Z" } }, frame, "story"],
    ["internal without a record", {}, frame, "story"],
    ["internal, covered", { auth: covers }, frame, undefined],
    ["internal, the provider in another case", { auth: covers }, { ...frame, provider: PROVIDER.toUpperCase() }, undefined],
    ["confidential, covered", { dataClass: "confidential", auth: covers }, frame, undefined],
    ["confidential dev without the cleanup", { dataClass: "confidential", role: "dev", auth: { ...covers, SN_AUTH_CLEANUP: "email-off" } }, frame, "story"],
    ["internal dev without the cleanup", { role: "dev", auth: { ...covers, SN_AUTH_CLEANUP: "email-off" } }, frame, undefined],
    ["a config frame", { auth: covers }, { ...frame, kinds: ["config"] }, "story"],
    ["one kind of two", { auth: covers }, { ...frame, kinds: ["data", "config"] }, "story"],
    ["no kind at all", { auth: covers }, { ...frame, kinds: [] }, "story"],
    ["a record without story=", { auth: { SN_AUTH_ALLOWS: `provider=${PROVIDER}` } }, frame, "story"],
    ["another provider", { auth: covers }, { ...frame, provider: "harness-a/provider-b/personal" }, "provider"],
    ["the start of the provider", { auth: covers }, { ...frame, provider: "harness-a/provider-a" }, "provider"],
    ["no declared provider", { auth: covers }, { kinds: ["data"], provider: null }, "provider"],
    ["a record without provider=", { auth: { SN_AUTH_ALLOWS: "story=data" } }, frame, "provider"],
    ["an expired record", { auth: covers, now: at("2026-06-02") }, frame, "story"],
    ["a record of a later day", { auth: covers, now: at("2025-05-31") }, frame, "story"],
    ["a suspected clone", { auth: covers, record: { clone } }, frame, "story"],
  ];
  for (const [what, given, asked, kind] of rows) {
    const cell = checkFrameRecord(profile(given), asked);
    if (kind === undefined) {
      assert.deepEqual(cell, { on: true }, what);
      continue;
    }
    assert.equal(cell.on, false, what);
    const { failure, exit, needsUserConfirmation, message } = cell.refusal;
    assert.deepEqual([failure, cell.refusal.kind, exit, needsUserConfirmation], ["mandate", kind, 3, false], what);
    assert.match(message, /^a story frame on p\d+ is off because the class is (internal|confidential) and .*; a person changes it/, what);
  }
});

test("the view of a record never holds its owner, approval or purpose", () => {
  const env = testEnv();
  writeInstance(env, "dev", { dataClass: "confidential", auth: { SN_AUTH_ALLOWS: `code,story=data,provider=${PROVIDER}` } });
  const view = authorisationView(classOf("dev", env, dataDir(env), () => FIXED_NOW).policy);
  assert.deepEqual(Object.keys(view).sort(), ["allows", "cleanup", "domains", "expires", "id", "providers", "state", "story"]);
  for (const key of ["SN_AUTH_OWNER", "SN_AUTH_APPROVAL", "SN_AUTH_PURPOSE"]) assert.ok(!JSON.stringify(view).includes(AUTH[key]));
  assert.equal(
    authorisationView(classState({ name: "x", dataClass: "internal", role: "dev", protected: false }, dataDir(env), () => FIXED_NOW).policy),
    undefined,
  );
  // The schemas name the same states, tokens, kinds and steps.
  const schema = (file) => JSON.parse(readFileSync(path.join(import.meta.dirname, "..", "schemas", `${file}.v1.json`), "utf8")).properties;
  for (const { properties } of [schema("instances").instances, schema("doctor").checks].map((list) => list.items.properties.authorisation)) {
    const { state, allows, story, cleanup } = properties;
    const named = [state.enum, allows.items.enum, story.items.enum, cleanup.properties.steps.items.enum];
    assert.deepEqual(named, [[...RECORD_STATES], [...ALLOW_TOKENS], [...KIND_NAMES], [...CLEANUP_STEPS]]);
  }
});

test("README's template is the parser's grammar, is refused until it is filled in, and says that values are never stored (AC 5)", () => {
  const root = path.join(import.meta.dirname, "..");
  const read = (file) => readFileSync(path.join(root, file), "utf8");
  const section = read("README.md").split("### The authorisation record\n")[1].split("\n### ")[0];
  const template = /```ini\n([\s\S]*?)```/.exec(section)[1];
  const values = parseEnvFile(template);
  assert.deepEqual(Object.keys(values).sort(), Object.keys(AUTH).sort());
  assert.throws(() => parseAuthRecord(values, FILE), ConfigError);
  const rows = [...section.matchAll(/^\| `([^`]+)` \| (.*) \|$/gm)].map(([, token, says]) => [token.replace(/=.*/, "="), says]).slice(1);
  assert.deepEqual(
    rows.map(([token]) => token),
    [...ALLOW_TOKENS, "domains=", "story=", "provider="],
  );
  assert.equal(Object.fromEntries(rows).values, "values in output (masked; never stored)");
  const schemas = readdirSync(path.join(root, "schemas")).map((file) => `schemas/${file}`);
  for (const file of [
    "README.md",
    "SECURITY.md",
    "CHANGELOG.md",
    "docs/threat-model.md",
    "skills/ai-4-snow/SKILL.md",
    ...cliFiles(),
    "src/mandate.ts",
    ...schemas,
  ])
    for (const sentence of read(file)
      .replace(/\s+/g, " ")
      .split(/(?<=[.;:|]) /))
      if (/authorisation record|SN_AUTH_/i.test(sentence))
        assert.doesNotMatch(sentence, /\b(?:kept|stored|keeps|stores) (?:result )?values\b/i, `${file}: ${sentence}`);
});
