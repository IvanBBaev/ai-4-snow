// B-229: the data class as a pure policy, SN_DATA_CLASS parsing, the class proposal, the clone
// decision and the store registry (OD-19 P1, OD-31 C6, C13, Q4, Q5).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { attemptsFile, recordBlockedAttempt, resetAttempts } from "../build/analyzer/attempts.js";
import { classState, RAISE_SKIPPED_MAX, raiseStores, readClassRecord, writeClassRecord } from "../build/class-record.js";
import { ConfigError, describeInstances, loadInstance, loadProfileFlags, parseDataClass, pathsFor } from "../build/config.js";
import { profileCheck } from "../build/doctor.js";
import { HISTORY_KEY_FILE, historyFile, readHistory } from "../build/history.js";
import { CAPABILITIES_FILE } from "../build/knowledge/capabilities.js";
import { LIVE_FILE, STALE_FILE } from "../build/knowledge/identity.js";
import { CONFIRMED_FILE, LINEAGE_FILE } from "../build/knowledge/lineage.js";
import { INDEX_DB_FILE, sqliteStatus } from "../build/knowledge/index-db.js";
import { MANIFEST_FILE, PAGES_DIR } from "../build/knowledge/pages/core.js";
import { CHECKPOINT_FILE, STAGING_DIR } from "../build/knowledge/staging.js";
import {
  BUILDS_DIR,
  CURRENT_FILE,
  currentBuild,
  DELETED_FILE,
  findAcceptedBuild,
  knowledgeDir,
  lockFile,
  RAW_DIR,
  readMeta,
} from "../build/knowledge/store.js";
import { ALLOW_TOKENS } from "../build/mandate.js";
import {
  CELLS,
  cloneDecision,
  DATA_CLASSES,
  dataPolicy,
  ENVIRONMENT_ROLES,
  GATES,
  isPdiHost,
  maskPersonLiterals,
  proposeClass,
  RECORD_STATES,
  sinkPolicy,
  SINKS,
} from "../build/policy.js";
import { acquireLock, claimFile, markFile, takeOverFile } from "../build/lock.js";
import { authFailFile } from "../build/session.js";
import { BINDING_FILE, SALT_FILE, saltFile, bindingFile, storyKey, storyKeyFile } from "../build/keys.js";
import { ownerOf, STORE_IDS, STORES, sweepInstance } from "../build/stores.js";
import { createRuntime, loadSeed, scriptsPageAnswer } from "../eval/fake-glide/index.mjs";
import { dataDir, runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";
import { tempDir } from "./support/tmp.mjs";

const PDI = "dev12345.service-now.com";

// --- The policy table (AC 1) ---

// The class in force × protected × the record as it counts → each cell: on, or the refusal's kind
// (`expired`: the mandate refusal of an expired record). `*`: only `confidential` needs a record.
const TABLE = `
  class        protected record  network discover keptValues code      outline   edges     scopedRuns allDomains domainNames
  synthetic    no        *       on      on       on         on        on        on        on         on         on
  synthetic    yes       *       on      on       on         protected protected protected protected  protected  on
  internal     no        *       on      on       class      class     class     class     on         on         on
  internal     yes       *       on      on       class      protected protected protected protected  protected  on
  confidential no        valid   on      on       class      class     on        on        class      on         class
  confidential no        missing on      mandate  class      class     mandate   mandate   class      mandate    class
  confidential no        void    on      mandate  class      class     mandate   mandate   class      mandate    class
  confidential no        invalid on      mandate  class      class     mandate   mandate   class      mandate    class
  confidential no        expired expired expired  class      expired   expired   expired   expired    expired    class
  confidential yes       valid   on      on       class      protected protected protected protected  protected  class
  confidential yes       missing on      mandate  class      protected protected protected protected  protected  class
  confidential yes       void    on      mandate  class      protected protected protected protected  protected  class
  confidential yes       invalid on      mandate  class      protected protected protected protected  protected  class
  confidential yes       expired expired expired  class      expired   expired   expired   expired    expired    class
`;

const [HEADER, ...ROWS] = TABLE.trim()
  .split("\n")
  .map((line) => line.trim().split(/\s+/));
const EXPECTED = new Map(
  ROWS.map(([cls, prot, record, ...cells]) => [`${cls} ${prot} ${record}`, Object.fromEntries(HEADER.slice(3).map((cell, i) => [cell, cells[i]]))]),
);

// --- The sink table (B-959) ---

// The class in force × protected × whether the masking gate has passed → the cell of each sink, as OD-46 (Q1) and the
// decisions it builds on say it. `spill`: how long, and whether the working folder may have one. `artefacts`,
// `storyJournal`, `images` and `changes`: the values held, and the workspace where it is allowed.
const SINK_TABLE = `
  class        protected gate output        spill             out      history artefacts        storyJournal images changes
  synthetic    no        no   none/shown    purge/workspace   anywhere masked  masked/workspace none         exact  none
  synthetic    no        yes  none/shown    purge/workspace   anywhere masked  masked/workspace none         exact  none
  synthetic    yes       no   pii/by-record purge/workspace   anywhere masked  masked/workspace none         exact  none
  synthetic    yes       yes  pii/by-record purge/workspace   anywhere masked  masked/workspace none         exact  none
  internal     no        no   contacts/shown 7d/workspace     anywhere types   none/workspace   none         none   none
  internal     no        yes  contacts/shown purge/workspace  anywhere masked  masked/workspace none         none   none
  internal     yes       no   pii/by-record 7d/workspace      anywhere types   none/workspace   none         none   none
  internal     yes       yes  pii/by-record purge/workspace   anywhere masked  masked/workspace none         none   none
  confidential no        no   pii/by-record 24h               store    types   none             none         none   none
  confidential no        yes  pii/by-record 24h               store    types   none             none         none   none
  confidential yes       no   pii/by-record 24h               store    types   none             none         none   none
  confidential yes       yes  pii/by-record 24h               store    types   none             none         none   none
`;
const DAY = 24 * 60 * 60_000;
const AGES = { purge: null, "7d": 7 * DAY, "24h": DAY };
const SINK_ROWS = new Map(
  SINK_TABLE.trim()
    .split("\n")
    .slice(1)
    .map((line) => {
      const [cls, prot, gate, output, spill, out, historyValues, ...held] = line.trim().split(/\s+/);
      const [redact, values] = output.split("/");
      const [age, place] = spill.split("/");
      const [storyArtefacts, storyJournal, beforeImages, changeJournal] = held.map((cell) => {
        const [kept, where] = cell.split("/");
        return { values: kept, workingFolder: where === "workspace" };
      });
      const cells = { output: { redact, values }, spill: { maxAgeMs: AGES[age], workingFolder: place === "workspace" }, out, historyValues };
      return [`${cls} ${prot} ${gate}`, { ...cells, storyArtefacts, storyJournal, beforeImages, changeJournal }];
    }),
);

test("B-959 (AC 1): every class × protected × masking gate × sink has exactly one defined cell, and it is the table's", () => {
  assert.equal(SINK_ROWS.size, 12);
  let cells = 0;
  for (const dataClass of DATA_CLASSES)
    for (const prot of [false, true])
      for (const gate of [false, true]) {
        const row = sinkPolicy(dataClass, prot, gate);
        const label = `${dataClass} ${prot ? "yes" : "no"} ${gate ? "yes" : "no"}`;
        assert.deepEqual(Object.keys(row).sort(), [...SINKS].sort(), label);
        for (const sink of SINKS) {
          cells++;
          assert.notEqual(row[sink], undefined, `${label} ${sink}`);
          assert.deepEqual(row[sink], SINK_ROWS.get(label)[sink], `${label} ${sink}`);
        }
      }
  assert.equal(cells, 3 * 2 * 2 * 8);
  for (const unknown of ["public", "", undefined, "constructor", "__proto__"]) assert.throws(() => sinkPolicy(unknown, false, false), TypeError);
});

test("B-959 (AC 1, AC 3): a higher class never gives a looser cell, protection changes the output only, and the gate changes `internal` only", () => {
  const looser = {
    output: ({ redact, values }) => [["pii", "contacts", "none"].indexOf(redact), Number(values === "shown")],
    spill: ({ maxAgeMs, workingFolder }) => [maxAgeMs ?? Infinity, Number(workingFolder)],
    out: (cell) => [Number(cell === "anywhere")],
    historyValues: (cell) => [Number(cell === "masked")],
  };
  const held = ({ values, workingFolder }) => [["none", "masked", "exact"].indexOf(values), Number(workingFolder)];
  for (const gate of [false, true])
    for (const prot of [false, true]) {
      const rows = DATA_CLASSES.map((dataClass) => sinkPolicy(dataClass, prot, gate));
      for (const sink of SINKS) {
        const [low, middle, high] = rows.map((row) => (looser[sink] ?? held)(row[sink]));
        low.forEach((_rank, i) => assert.ok(low[i] >= middle[i] && middle[i] >= high[i], `${sink}: ${JSON.stringify([low, middle, high])}`));
      }
    }
  for (const dataClass of DATA_CLASSES) {
    for (const gate of [false, true]) {
      const { output, ...rest } = sinkPolicy(dataClass, true, gate);
      const { output: _unprotected, ...same } = sinkPolicy(dataClass, false, gate);
      assert.deepEqual(rest, same, `${dataClass}: protection governs writes, not values`);
      assert.deepEqual(output, { redact: "pii", values: "by-record" }, dataClass);
    }
    if (dataClass !== "internal") assert.deepEqual(sinkPolicy(dataClass, false, true), sinkPolicy(dataClass, false, false), dataClass);
  }
  // A caller that changes its copy changes no other's.
  const mine = sinkPolicy("confidential", false, false);
  mine.spill.workingFolder = true;
  mine.storyJournal.values = "masked";
  assert.deepEqual(sinkPolicy("confidential", false, false), SINK_ROWS.get("confidential no no"));
  assert.deepEqual(sinkPolicy("synthetic", false, false), SINK_ROWS.get("synthetic no no"));
});

test("B-959 (AC 2, AC 3): the spill, history and production cells through dataPolicy, with and without an injected gate", () => {
  const sinks = (dataClass, { gate = false, ...input } = {}) =>
    dataPolicy({ profile: "dev", dataClass, protected: false, role: "dev", record: "missing", ...input }, { ...GATES, maskingGate: gate }).sinks;
  assert.deepEqual(sinks("internal").spill, { maxAgeMs: 7 * DAY, workingFolder: true });
  assert.deepEqual(sinks("internal", { gate: true }).spill, { maxAgeMs: null, workingFolder: true }, "OD-15: until a person purges it");
  for (const gate of [false, true]) assert.deepEqual(sinks("confidential", { gate }).spill, { maxAgeMs: DAY, workingFolder: false });
  assert.equal(sinks("synthetic", { protected: true }).historyValues, "masked");
  // A production signal, a suspected clone and domain separation give the confidential cells, also behind a passed gate;
  // a production signal also where a person confirmed a lower class (OD-46, FIX-263).
  for (const signals of [{ production: true }, { production: true, productionConfirmed: true }, { clone: true }, { domainSeparated: true }])
    for (const dataClass of DATA_CLASSES)
      for (const gate of [false, true]) assert.deepEqual(sinks(dataClass, { gate, signals }), SINK_ROWS.get("confidential no no"), JSON.stringify(signals));
  // The confirmation spares only the word at each run: the floor raises the class all the same.
  const base = { profile: "dev", dataClass: "internal", protected: false, role: "dev", record: "missing" };
  const confirmedOver = dataPolicy({ ...base, signals: { production: true, productionConfirmed: true } });
  assert.deepEqual([confirmedOver.dataClass, confirmedOver.raisedBy], ["confidential", ["production"]]);
  assert.ok(!confirmedOver.warnings.some((warning) => warning.includes("says it is production")));
  assert.ok(dataPolicy({ ...base, signals: { production: true } }).warnings.some((warning) => warning.includes("says it is production")));
  for (const production of [false, "unknown"])
    assert.deepEqual(sinks("synthetic", { signals: { production } }), SINK_ROWS.get("synthetic no no"), "the profile decides");
});

test("B-959: the masking gate counts as not passed in the product: only `true` itself opens it, and no source but the table names it", () => {
  assert.equal(GATES.maskingGate, false);
  assert.ok(Object.isFrozen(GATES));
  for (const value of [undefined, null, "true", "false", 1, {}, "passed"])
    assert.deepEqual(sinkPolicy("internal", false, value), SINK_ROWS.get("internal no no"), String(value));
  const sources = readdirSync(path.join(root, "src"), { recursive: true })
    .map(String)
    .filter((name) => name.endsWith(".ts"))
    .map((name) => [name.split(path.sep).join("/"), readFileSync(path.join(root, "src", name), "utf8")]);
  const naming = (text) =>
    sources
      .filter(([, source]) => source.includes(text))
      .map(([name]) => name)
      .sort();
  assert.deepEqual(naming("maskingGate"), ["policy.ts"]);
  // The only caller gives the policy no gates, so GATES counts; the one direct read of the table is out.ts's fallback.
  assert.deepEqual(naming("dataPolicy("), ["class-record.ts", "policy.ts"]);
  const classRecord = sources.find(([name]) => name === "class-record.ts")[1];
  assert.deepEqual(classRecord.match(/dataPolicy\(\{[\s\S]*?\n {2}\}(.*)\n/)?.[1], ");", "no second argument");
  assert.deepEqual(naming("sinkPolicy("), ["flags/out.ts", "policy.ts"]);
  assert.match(sources.find(([name]) => name === "flags/out.ts")[1], /sinkPolicy\("confidential", true, false\)/);
});

/** A record that allows every opt-in and confirms the cleanup (its form is in test/mandate.test.js). */
const ALLOWS_ALL = { cleanedUp: true, authorisation: { allows: [...ALLOW_TOKENS], domains: ["d".repeat(32)], expires: "2027-01-31" } };

const WHAT = {
  network: "access to the instance",
  discover: "discover",
  keptValues: "keeping result values",
  code: "code (discover --code)",
  outline: "the outline of code",
  edges: "the edges of code",
  scopedRuns: "scoped runs (run --scope)",
  allDomains: "discover --all-domains",
  domainNames: "keeping domain names",
};

function assertCell(cell, expected, inForce, label) {
  if (expected === "on") return assert.deepEqual(cell, { on: true }, label);
  assert.equal(cell.on, false, label);
  assert.deepEqual(Object.keys(cell).sort(), ["on", "refusal"], label);
  const { refusal } = cell;
  assert.deepEqual(Object.keys(refusal).sort(), ["exit", "failure", "message", "needsUserConfirmation"], label);
  assert.equal(refusal.exit, 3, label);
  assert.equal(refusal.needsUserConfirmation, false, label);
  assert.equal(refusal.failure, expected === "expired" ? "mandate" : expected, label);
  assert.ok(!refusal.message.includes("--allow-protected"), label);
  const what = WHAT[label.split(" ")[0]];
  if (expected === "class") {
    assert.match(
      refusal.message,
      new RegExp(
        `^${escape(what)} is off because the class is ${inForce}( \\(raised from [a-z]+: [^)]+\\))?; a person changes it with ai-4-snow class -i dev --lower$`,
      ),
      label,
    );
  } else if (expected === "protected") {
    assert.equal(refusal.message, `${what} is off because the instance is protected; no flag unlocks it`, label);
  } else if (expected === "mandate") {
    assert.match(
      refusal.message,
      new RegExp(
        `^${escape(what)} is off because the class is confidential and .*authorisation record( is not valid \\(it is not\\))?; a person changes it with an authorisation record in the profile$`,
      ),
      label,
    );
  } else assert.equal(refusal.message, "mandate expired since 2027-01-31: ai-4-snow forget -i dev", label);
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("the policy table: every combination of class, protection, role, record and live signals has a defined behaviour, and every off cell its refusal", () => {
  assert.equal(EXPECTED.size, 14);
  const signals = [true, false, "unknown"];
  let combinations = 0;
  for (const dataClass of DATA_CLASSES)
    for (const prot of [false, true])
      for (const role of [...ENVIRONMENT_ROLES, "undeclared"])
        for (const record of RECORD_STATES)
          for (const clone of [false, true])
            for (const production of signals)
              for (const domainSeparated of signals)
                for (const smtpActive of signals) {
                  combinations++;
                  const input = {
                    profile: "dev",
                    dataClass,
                    protected: prot,
                    role,
                    record,
                    recordExpired: "2027-01-31",
                    ...(record === "invalid" ? { recordWhy: "it is not" } : {}),
                    ...ALLOWS_ALL,
                    signals: { clone, production, domainSeparated, smtpActive },
                  };
                  const policy = dataPolicy(input);
                  const label = JSON.stringify(input);
                  // Floors raise the class to confidential, never lower it; unknown signals count for nothing.
                  const inForce = clone || production === true || domainSeparated === true ? "confidential" : dataClass;
                  const counts = inForce !== "confidential" ? "*" : clone && record === "valid" ? "void" : record;
                  assert.equal(policy.dataClass, inForce, label);
                  assert.equal(policy.declared, dataClass, label);
                  assert.equal(policy.record, counts === "*" ? "not-needed" : counts, label);
                  const row = EXPECTED.get(`${inForce} ${prot ? "yes" : "no"} ${counts}`);
                  for (const cell of CELLS) assertCell(policy[cell], row[cell], inForce, `${cell} ${label}`);
                  // No masking gate has a record (B-245), so the product reads the rows of one that has not passed (B-959).
                  assert.deepEqual(policy.sinks, SINK_ROWS.get(`${inForce} ${prot ? "yes" : "no"} no`), label);
                  assert.equal(policy.writeWarnings.length, (role === "clone" || clone) && smtpActive === true ? 1 : 0, label);
                }
  assert.equal(combinations, 3 * 2 * 6 * 5 * 2 * 3 * 3 * 3);
});

test("the cells OD-31 enables later are in the table and switched off until their gate opens", () => {
  const cell = (dataClass, name, { gates, ...input } = {}) =>
    dataPolicy({ profile: "dev", dataClass, protected: false, role: "dev", record: "valid", ...ALLOWS_ALL, ...input }, gates)[name];
  const open = Object.fromEntries(Object.keys(GATES).map((gate) => [gate, true]));
  for (const [dataClass, name] of [
    ["internal", "keptValues"],
    ["internal", "code"],
    ["confidential", "code"],
    ["confidential", "scopedRuns"],
  ]) {
    assert.equal(cell(dataClass, name).refusal.failure, "class", `${dataClass} ${name}`);
    assert.deepEqual(cell(dataClass, name, { gates: open }), { on: true }, `${dataClass} ${name}`);
  }
  // Open, they still need a valid record on confidential, and protection still refuses them.
  for (const record of ["missing", "void"]) assert.equal(cell("confidential", "scopedRuns", { gates: open, record }).refusal.failure, "mandate");
  assert.equal(cell("confidential", "code", { gates: open, record: "expired" }).refusal.message, "mandate expired: ai-4-snow forget -i dev");
  assert.equal(cell("confidential", "code", { gates: open, protected: true }).refusal.failure, "protected");
  // Values are never kept on confidential, whatever opens.
  assert.equal(cell("confidential", "keptValues", { gates: open }).refusal.failure, "class");
});

test("what identifies a person is masked on confidential only, a class raised by a suspected clone, the production flag or domain separation and one nobody knows included; protection and the gates change nothing (B-292)", () => {
  const persons = (dataClass, extra = {}, gates = GATES) =>
    dataPolicy({ profile: "dev", dataClass, protected: false, role: "dev", record: "missing", ...extra }, gates).maskPersonLiterals;
  assert.deepEqual(
    DATA_CLASSES.map((dataClass) => [dataClass, persons(dataClass), maskPersonLiterals(dataClass)]),
    [
      ["synthetic", false, false],
      ["internal", false, false],
      ["confidential", true, true],
    ],
  );
  for (const signals of [{ clone: true }, { production: true }, { domainSeparated: true }]) {
    for (const dataClass of ["synthetic", "internal"]) assert.equal(persons(dataClass, { signals }), true, `${dataClass} ${JSON.stringify(signals)}`);
  }
  assert.equal(persons("internal", { protected: true }), false);
  assert.equal(persons("confidential", { record: "valid" }, { ...GATES, maskingGate: true }), true);
  assert.equal(maskPersonLiterals(undefined), true);
});

test("floors raise the class and say why; a void record, a missing one and SMTP on a clone warn", () => {
  const policy = (dataClass, signals, extra = {}) =>
    dataPolicy({ profile: "dev", dataClass, protected: false, role: "dev", record: "missing", signals, ...extra });
  const cloned = policy("synthetic", { clone: true });
  assert.deepEqual(cloned.raisedBy, ["clone"]);
  assert.equal(
    cloned.code.refusal.message,
    "code (discover --code) is off because the class is confidential (raised from synthetic: a suspected clone); a person changes it with ai-4-snow class -i dev --lower",
  );
  assert.deepEqual(cloned.warnings, [
    "dev: a suspected clone makes the class confidential (declared synthetic) until a person confirms the class and role again",
    "dev is confidential and has no valid authorisation record (none): discover and the opt-ins are refused",
  ]);
  assert.deepEqual(policy("internal", { production: true, domainSeparated: true }).raisedBy, ["production", "domain-separation"]);
  // A declared confidential class is not "raised", but a suspected clone still voids its record.
  const voided = policy("confidential", { clone: true }, { record: "valid" });
  assert.deepEqual([voided.raisedBy, voided.record, voided.discover.refusal.failure], [[], "void", "mandate"]);
  assert.match(voided.discover.refusal.message, /a suspected clone voided the authorisation record/);
  assert.match(voided.warnings.join("\n"), /no valid authorisation record \(voided by a suspected clone\)/);
  assert.deepEqual(policy("synthetic", {}).warnings, []);
  assert.deepEqual(policy("internal", { smtpActive: true }, { role: "clone" }).writeWarnings, [
    "outbound e-mail is on (glide.email.smtp.active) on a clone: a write may send e-mail to real people",
  ]);
  assert.deepEqual(policy("internal", { smtpActive: "unknown" }, { role: "clone" }).writeWarnings, []);
  assert.throws(() => policy("public", {}), TypeError);
  assert.throws(() => policy("internal", {}, { role: "prod" }), TypeError);
  assert.throws(() => policy("internal", {}, { record: "pending" }), TypeError);
});

// --- Parsing and the proposal (AC 2) ---

test("SN_DATA_CLASS: missing means confidential with a warning, a bad value is a config error naming the file", () => {
  const file = path.join("cfg", "instances", "dev.env");
  assert.deepEqual(parseDataClass(undefined, file), {
    dataClass: "confidential",
    warning: 'profile "dev" has no SN_DATA_CLASS: it counts as confidential until a person sets its class',
  });
  for (const [raw, dataClass] of [
    ["synthetic", "synthetic"],
    ["Internal # our own dev instance", "internal"],
    [" CONFIDENTIAL ", "confidential"],
  ])
    assert.deepEqual(parseDataClass(raw, file), { dataClass }, raw);
  for (const bad of ["", "public", "none", "low", "# synthetic", "synthetic internal", "synthetic#pdi", "confidential2"]) {
    assert.throws(
      () => parseDataClass(bad, file),
      (error) => error instanceof ConfigError && error.message === `${file}: SN_DATA_CLASS must be synthetic, internal or confidential, not "${bad}"`,
      bad,
    );
  }
});

test("every reader of a profile refuses a bad SN_DATA_CLASS before any request; a missing one loads as confidential", async () => {
  const env = testEnv();
  const file = writeInstance(env, "dev", { dataClass: "none" });
  const loaded = loadInstance("dev", env);
  assert.deepEqual(
    [loaded.dataClass, loaded.dataClassWarning],
    ["confidential", 'profile "dev" has no SN_DATA_CLASS: it counts as confidential until a person sets its class'],
  );
  assert.deepEqual(loadProfileFlags("dev", env), {
    protected: false,
    dataClass: "confidential",
    dataClassWarning: loaded.dataClassWarning,
    role: "undeclared",
  });
  appendFileSync(file, "SN_DATA_CLASS=public\n");
  const refused = (error) => error instanceof ConfigError && error.message.startsWith(`${file}: SN_DATA_CLASS`);
  assert.throws(() => loadInstance("dev", env), refused);
  assert.throws(() => loadProfileFlags("dev", env), refused);
  assert.match(describeInstances(env)[0].problem, /SN_DATA_CLASS must be/);
  assert.equal(describeInstances(env)[0].ready, false);
  assert.equal(profileCheck("dev", env, dataDir(env)).check.status, "fail");
  const instance = fakeFetch({});
  const { exit, json } = await runCli(["probe", "-i", "dev"], { env, fetchImpl: instance.fetchImpl });
  assert.deepEqual([exit, json.failure], [64, "config"]);
  assert.ok(json.message.includes(file));
  assert.equal(instance.calls.length, 0);
});

test("the proposal: production and domain separation propose confidential, only a strict PDI host proposes synthetic", () => {
  const pdi = (digits) => `dev${digits}.service-now.com`;
  for (const host of [pdi("1234"), PDI, pdi("123456")]) assert.equal(isPdiHost(host), true, host);
  for (const host of [
    pdi("123"),
    pdi("1234567"),
    `${PDI}.example.com`,
    `x${PDI}`,
    `${PDI}.`,
    `${PDI}:443`,
    `https://${PDI}`,
    ` ${PDI}`,
    `${PDI}\n`,
    PDI.toUpperCase(),
    pdi("1234a"),
    pdi("１２３４５"),
    "dev12345.servicenowservices.com",
    "dev12345-service-now.com",
    pdi("-12345"),
  ])
    assert.equal(isPdiHost(host), false, JSON.stringify(host));
  assert.deepEqual(proposeClass({ host: PDI }), { dataClass: "synthetic", signal: "pdi-host" });
  assert.deepEqual(proposeClass({ host: PDI, production: "unknown", domainSeparated: false }), { dataClass: "synthetic", signal: "pdi-host" });
  assert.deepEqual(proposeClass({ host: PDI, domainSeparated: true }), { dataClass: "confidential", signal: "domain-separation" });
  assert.deepEqual(proposeClass({ host: "example.service-now.com", production: true, domainSeparated: true }), {
    dataClass: "confidential",
    signal: "production",
  });
  assert.equal(proposeClass({ host: "example.service-now.com", production: "unknown", domainSeparated: "unknown" }), undefined);
  assert.equal(proposeClass({ host: `x${PDI}` }), undefined);
});

// --- The clone decision ---

test("the clone decision: another instance_name or instance_id, a foreign servlet host, a copied production flag", () => {
  const host = PDI;
  const confirmed = { instanceName: "dev12345", instanceId: "id-1", servletUri: `https://${host}/` };
  const signals = (live, known = confirmed) => cloneDecision({ host, confirmed: known, live }).signals;
  assert.deepEqual(cloneDecision({ host, confirmed, live: { ...confirmed, production: false } }), { suspected: false, signals: [] });
  assert.deepEqual(signals({ ...confirmed, instanceName: "acmeprod" }), ["instance-name"]);
  assert.deepEqual(signals({ ...confirmed, instanceId: "id-2" }), ["instance-id"]);
  assert.deepEqual(signals({ instanceName: " DEV12345 ", instanceId: "ID-1" }), [], "case and spaces do not count");
  assert.deepEqual(signals({ instanceName: "", instanceId: undefined }), [], "a missing mark says nothing");
  assert.deepEqual(signals({ instanceName: "acmeprod" }, {}), [], "nothing confirmed yet");
  // The servlet host: the profile's host (any case, a path, a trailing dot) or the confirmed one is fine.
  assert.deepEqual(signals({ servletUri: "https://example.service-now.com/" }), ["servlet-uri"]);
  assert.deepEqual(signals({ servletUri: `HTTPS://${host.toUpperCase()}./nav_to.do` }, {}), []);
  assert.deepEqual(signals({ servletUri: "https://sn.acme.example.com/" }, { servletUri: "https://sn.acme.example.com" }), []);
  assert.deepEqual(signals({ servletUri: "not a url" }, {}), ["servlet-uri"], "an unparsable value never matches a host");
  assert.deepEqual(signals({ servletUri: "not a url" }, { servletUri: "not a url" }), [], "unless a person confirmed it as written");
  // A production flag counts only after an identity change.
  assert.deepEqual(signals({ ...confirmed, instanceId: "id-2", production: true }), ["instance-id", "production-flag"]);
  assert.deepEqual(signals({ ...confirmed, production: true }), []);
  // The suspected clone makes the class in force confidential and voids a valid record.
  const decision = cloneDecision({ host, confirmed, live: { ...confirmed, instanceName: "acmeprod" } });
  const policy = dataPolicy({ profile: "dev", dataClass: "synthetic", protected: false, role: "dev", record: "valid", signals: { clone: decision.suspected } });
  assert.deepEqual([policy.dataClass, policy.record, policy.keptValues.on, policy.discover.on], ["confidential", "void", false, false]);
});

// --- The store registry (AC 3) ---

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Every file and folder below `dir`, as `/`-separated paths, without following links. */
function listTree(dir, skip = () => false, prefix = "") {
  const out = [];
  for (const name of readdirSync(dir)) {
    const relative = prefix ? `${prefix}/${name}` : name;
    const full = path.join(dir, name);
    if (skip(full)) continue;
    const folder = lstatSync(full).isDirectory();
    out.push({ relative, folder });
    if (folder) out.push(...listTree(full, skip, relative));
  }
  return out;
}

/** The owner of every entry; a file must belong to a store, a folder to a store or be a container. */
function inventory(location, dir, skip) {
  return listTree(dir, skip).map(({ relative, folder }) => {
    const owner = ownerOf(location, relative);
    assert.ok(owner, `${location}: no registered store owns ${relative}`);
    if (!folder) assert.ok("store" in owner, `${location}: the file ${relative} belongs to no store`);
    return { relative, folder, owner };
  });
}

const BIG_RESULT = "var a = []; for (var i = 0; i < 2500; i++) { a.push('row ' + i); } return a;";
const WRITES = "var gr = new GlideRecord('incident');\ngr.query();\nwhile (gr.next()) { gr.deleteRecord(); }\n";

/**
 * A fixture flow that writes every store the CLI has today, for `dev` (two discovers of a changing instance, a cached
 * page, a spilled run that deletes the build before, masked by an older version, and records it,
 * a third discover, a blocked script, a run that makes the knowledge stale, the capability probe)
 * and `other` (a run, a blocked script, an interrupted discover, a failed sign-in).
 */
async function fixtureFlow() {
  const env = testEnv();
  writeInstance(env, "dev");
  writeInstance(env, "other");
  const cwd = tempDir("ai4snow-policy-cwd-");
  const scripts = { big: path.join(cwd, "big.js"), one: path.join(cwd, "one.js"), writes: path.join(cwd, "writes.js") };
  writeFileSync(scripts.big, BIG_RESULT);
  writeFileSync(scripts.one, "return 1;");
  writeFileSync(scripts.writes, WRITES);
  const runtime = createRuntime();
  const fake = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime)));
  // A discover that finds nothing new publishes nothing (B-330).
  const change = (name) => runtime.db.edit(runtime.db.rows("sys_script")[0], { name });
  // The real clock: discover stamps its build with it, and a live marker older than the build is ignored.
  const cli = async (argv, fetchImpl = fake.fetchImpl, exit = 0) => {
    const result = await runCli(argv, { env, fetchImpl, cwd: () => cwd, now: () => Date.now() });
    assert.equal(result.exit, exit, `${argv.join(" ")}: ${result.stdout}`);
    return result;
  };
  await cli(["use", "dev"]);
  await cli(["discover", "-i", "dev"]);
  change("Set opened_at again");
  await cli(["discover", "-i", "dev"]);
  // FIX-032: the build before, masked as before B-250 recorded a version, an hour after the publish.
  const knowledge = knowledgeDir("dev", dataDir(env));
  const replaced = readdirSync(path.join(knowledge, BUILDS_DIR)).find((id) => id !== currentBuild("dev", dataDir(env)).id);
  const meta = path.join(knowledge, BUILDS_DIR, replaced, "meta.json");
  const { masking: _masking, ...unstamped } = JSON.parse(readFileSync(meta, "utf8"));
  writeFileSync(meta, JSON.stringify(unstamped));
  const published = new Date(Date.now() - 61 * 60_000);
  utimesSync(path.join(knowledge, CURRENT_FILE), published, published);
  await cli(["kb", "page", "tables/incident", "-i", "dev"]);
  const spilled = await cli(["run", scripts.big, "-i", "dev"]);
  assert.equal(spilled.json.truncated, true);
  assert.equal(existsSync(path.join(knowledge, BUILDS_DIR, replaced)), false, "the run deleted the replaced build");
  assert.ok(existsSync(path.join(knowledge, DELETED_FILE)), "and recorded it");
  // A build before again, for the sweeps below; then a discover that finds it unchanged (confirmed.json).
  change("Set opened_at once more");
  await cli(["discover", "-i", "dev"]);
  assert.equal((await cli(["discover", "-i", "dev"])).json.unchanged, true);
  await cli(["run", scripts.writes, "-i", "dev"], fake.fetchImpl, 3);
  // Another build tag than the knowledge's: the run writes STALE.md.
  const seed = loadSeed();
  seed.properties["glide.buildtag"] = "glide-fake-02-02-2026__patch1-fake";
  // B-025: the meta marker reports an instance_id, which binds dev's instance key (state/dev1/identity.json).
  seed.properties.instance_id = "fake-instance-1";
  const moved = await cli(["run", scripts.one, "-i", "dev"], fakeFetch(scriptsBackground(scriptsPageAnswer(createRuntime({ seed })))).fetchImpl);
  assert.equal(moved.json.kb.stale.reason, "build");
  // After it: a run on another build voids the capability (FIX-005).
  await cli(["probe", "-i", "dev", "--capabilities"]);
  await cli(["run", scripts.one, "-i", "other"]);
  await cli(["run", scripts.writes, "-i", "other"], fake.fetchImpl, 3);
  // A discover whose pages come back malformed after the first: a checkpoint stays to resume.
  let posts = 0;
  const answer = scriptsPageAnswer(createRuntime());
  const failing = fakeFetch(scriptsBackground((call) => (++posts > 2 ? scriptResult("not a page")(call) : answer(call))));
  const interrupted = await cli(["discover", "-i", "other"], failing.fetchImpl, 2);
  assert.equal(interrupted.json.resumable, true, interrupted.stdout);
  const rejected = { body: '<form action="login.do"><input name="user_password"></form>' };
  await cli(["probe", "-i", "other"], fakeFetch(scriptsBackground(undefined, { "POST login.do": rejected, "GET sys.scripts.do": rejected })).fetchImpl, 2);
  // B-025: a story's key, as a story's creation (B-907) makes it; no command creates a story yet.
  assert.ok(storyKey(dataDir(env), "dev1", "story-1"));
  return { env, cwd, ...pathsFor(env) };
}

/** The flow runs once, inside the first test that needs it (a temp folder outlives no test file). */
let flowRun;
const theFlow = () => (flowRun ??= fixtureFlow());

test("every file the CLI writes into the data and config folders belongs to a registered store, and every store is written", async () => {
  const flow = await theFlow();
  const data = inventory("data", flow.dataDir);
  // With AI4SNOW_HOME the data folder sits inside the config folder.
  const config = inventory("config", flow.configDir, (full) => full === flow.dataDir);
  const seen = new Set([...data, ...config].filter(({ owner }) => "store" in owner).map(({ owner }) => owner.store));
  // The locks are released, but the claims and marks of their last epochs stay beside them (B-022).
  const expected = STORE_IDS.filter((id) => id !== "index-db" || sqliteStatus().sqlite);
  assert.deepEqual([...seen].sort(), [...expected].sort());
  // Both instances' parts are told apart; the shared files belong to no instance.
  const instances = new Set(data.map(({ owner }) => owner.instance).filter(Boolean));
  // The salt, the identity binding and the story keys are kept per instance key (B-025): dev1 and other1, the profiles' hosts.
  assert.deepEqual([...instances].sort(), ["dev", "dev1", "other", "other1"]);
  const shared = data.filter(({ owner, folder }) => "store" in owner && !owner.instance && !folder).map(({ relative }) => relative);
  // The guard's lock (FIX-046) is free, with the claims and marks of its epochs beside it.
  const locks = shared.filter((relative) => ownerOf("data", relative).store === "locks");
  assert.ok(locks.length > 0 && locks.every((relative) => /^state\/attempts\.json\.lock\.[er]\d+$/.test(relative)), locks.join(", "));
  assert.deepEqual(shared.filter((relative) => !locks.includes(relative)).sort(), ["history/.legacy-scrubbed", "state/attempts.json"]);
});

test("the registry's names are the owning modules' names", async () => {
  const home = (await theFlow()).dataDir;
  const rel = (file) => path.relative(home, file).split(path.sep).join("/");
  const build = currentBuild("dev", home);
  const knowledge = rel(knowledgeDir("dev", home));
  const cases = [
    [rel(historyFile("dev", home)), "journal"],
    [`${rel(historyFile("dev", home))}.lock`, "locks"],
    [rel(lockFile("dev", home)), "locks"],
    ...[lockFile("dev", home), `${historyFile("dev", home)}.lock`].flatMap((lock) => [
      [rel(claimFile(lock, 12)), "locks"],
      [rel(markFile(lock, 12)), "locks"],
      [rel(takeOverFile(lock, 13, "0123456789abcdef")), "locks"],
    ]),
    [`${knowledge}/${CURRENT_FILE}`, "builds"],
    [`${knowledge}/${STALE_FILE}`, "builds"],
    [`${knowledge}/${STAGING_DIR}/${CHECKPOINT_FILE}`, "builds"],
    [`${knowledge}/${LIVE_FILE}`, "live"],
    [`${knowledge}/${CAPABILITIES_FILE}`, "capabilities"],
    [`${knowledge}/${DELETED_FILE}`, "deleted-builds"],
    [`${knowledge}/${LINEAGE_FILE}`, "lineage"],
    [`${knowledge}/.${LINEAGE_FILE}.0123456789abcdef.tmp`, "lineage"],
    [`${knowledge}/${CONFIRMED_FILE}`, "builds"],
    [`${knowledge}/.${CONFIRMED_FILE}.0123456789abcdef.tmp`, "builds"],
    [`${rel(build.dir)}/meta.json`, "builds"],
    [`${rel(build.dir)}/${RAW_DIR}/tables.tsv`, "raw"],
    [`${rel(build.dir)}/${INDEX_DB_FILE}`, "index-db"],
    [`${rel(build.dir)}/${PAGES_DIR}/${MANIFEST_FILE}`, "pages"],
    [rel(authFailFile(home, "dev")), "auth-backoff"],
  ];
  assert.ok(build.dir.startsWith(path.join(knowledgeDir("dev", home), BUILDS_DIR)));
  for (const [relative, store] of cases) assert.deepEqual(ownerOf("data", relative), { store, instance: "dev" }, relative);
  // B-025: what src/keys.ts keeps per instance key, and the names it writes them under first.
  assert.equal(path.basename(saltFile(home, "dev1")), SALT_FILE);
  assert.equal(path.basename(bindingFile(home, "dev1")), BINDING_FILE);
  for (const [relative, store] of [
    [rel(saltFile(home, "dev1")), "instance-salt"],
    ["state/dev1/.keys.salt.0123456789abcdef.tmp", "instance-salt"],
    [rel(bindingFile(home, "dev1")), "store-identity"],
    ["state/dev1/.identity.json.0123456789abcdef.tmp", "store-identity"],
    ["state/dev1/class.json", "data-class"],
    ["state/dev1/.class.json.0123456789abcdef.tmp", "data-class"],
    ["state/dev1/class.json.lock", "locks"],
    ["state/dev1/class.json.lock.e12", "locks"],
    [rel(storyKeyFile(home, "dev1", "story-1")), "story-key"],
    ["stories/dev1/story-1/.story.key.0123456789abcdef.tmp", "story-key"],
  ])
    assert.deepEqual(ownerOf("data", relative), { store, instance: "dev1" }, relative);
  for (const relative of ["state/dev1/keys.salt.bak", "stories/dev1/story-1/journal.jsonl", "stories/dev1/story-1/x/story.key", "stories/dev1/../story.key"])
    assert.equal(ownerOf("data", relative), undefined, relative);
  assert.deepEqual(ownerOf("data", rel(attemptsFile(home))), { store: "attempts" });
  assert.deepEqual(ownerOf("data", `${rel(attemptsFile(home))}.4711.tmp`), { store: "attempts" });
  const guardLock = `${attemptsFile(home)}.lock`;
  for (const file of [guardLock, claimFile(guardLock, 12), markFile(guardLock, 12), takeOverFile(guardLock, 13, "0123456789abcdef")])
    assert.deepEqual(ownerOf("data", rel(file)), { store: "locks" }, file);
  assert.deepEqual(ownerOf("config", HISTORY_KEY_FILE), { store: "history-key" });
  assert.deepEqual(ownerOf("config", "instances/dev.env"), { store: "profile", instance: "dev" });
  assert.deepEqual(ownerOf("config", "instances/.dev.env.0123456789abcdef.tmp"), { store: "profile", instance: "dev" });
  // What no store owns is reported, not guessed: another store must register first.
  for (const relative of [
    "history/dev/objects/a.json",
    `${knowledge}/code/versions.jsonl`,
    `${knowledge}/notes.txt`,
    "out/notes.txt",
    "cache/x",
    "state/dev/slots.json",
    "state/dev/class.json.bak",
    "state/dev/class.json.lock.x1",
    "state/attempts.json.lock.e0",
    "state/attempts.json.lock.x1",
    "state/attempts.json.locked",
    `${knowledge}/lock.e0`,
    `${knowledge}/lock.x1`,
    "history/dev.jsonl.lock.e01",
    "history/dev.jsonl.lock.s1-xyz",
  ])
    assert.equal(ownerOf("data", relative), undefined, relative);
});

/** A copy of the flow's folders to sweep. */
async function copyOfFlow() {
  const flow = await theFlow();
  const home = tempDir("ai4snow-policy-sweep-");
  cpSync(flow.env.AI4SNOW_HOME, home, { recursive: true });
  const env = { AI4SNOW_HOME: home };
  return { env, cwd: flow.cwd, ...pathsFor(env) };
}

const filesOf = (dir, instance) =>
  listTree(dir)
    .filter(({ folder }) => !folder)
    .map(({ relative }) => ({ relative, owner: ownerOf("data", relative) }))
    .filter(({ owner }) => owner && "store" in owner && owner.instance === instance)
    .map(({ relative, owner }) => `${owner.store} ${relative}`)
    .sort();

test("forget sweeps every store of one instance, touches no other instance, and can run again", async () => {
  const { cwd: _cwd, ...copy } = await copyOfFlow();
  const other = filesOf(copy.dataDir, "other");
  const lock = lockFile("dev", copy.dataDir);
  writeFileSync(lock, "{}");
  const dry = sweepInstance("dev", { ...copy, reason: "forget", dryRun: true });
  assert.ok(filesOf(copy.dataDir, "dev").length > 10, "a dry run deletes nothing");
  const receipt = sweepInstance("DEV", { ...copy, reason: "forget" });
  assert.deepEqual(receipt.swept, dry.swept);
  assert.deepEqual([receipt.complete, receipt.skipped], [true, []]);
  const removed = Object.fromEntries(receipt.swept.map(({ store, files, entries }) => [store, entries ?? files]));
  for (const store of ["journal", "spill", "pages", "raw", "builds", "deleted-builds", "lineage", "live", "capabilities", "attempts"])
    assert.ok(removed[store] > 0, store);
  assert.deepEqual(
    receipt.kept.map(({ store }) => store),
    ["data-class", "profile", "locks"],
  );
  const left = filesOf(copy.dataDir, "dev");
  assert.ok(left.includes("locks knowledge/dev/lock"), "the caller's lock stays");
  assert.deepEqual(
    left.filter((line) => !/^locks (knowledge\/dev\/(lock|live\.json\.lock)|history\/dev\.jsonl\.lock|state\/dev\/class\.json\.lock)\.[er]\d+$/.test(line)),
    ["data-class state/dev/class.json", "locks knowledge/dev/lock"],
    "only the confirmed class (B-271) and the locks stay: the caller's, and the claims and marks of the last epochs of the instance's locks (B-022)",
  );
  assert.deepEqual(filesOf(copy.dataDir, "other"), other);
  assert.deepEqual(
    Object.keys(JSON.parse(readFileSync(attemptsFile(copy.dataDir), "utf8"))).map((key) => key.split("\n")[0]),
    ["other"],
  );
  assert.ok(existsSync(path.join(copy.configDir, "instances", "dev.env")) && existsSync(path.join(copy.configDir, HISTORY_KEY_FILE)));
  // After an interruption it simply runs again; nothing is left to remove.
  assert.ok(sweepInstance("dev", { ...copy, reason: "forget" }).swept.every(({ files, entries }) => files === 0 && !entries));
  // --profile also removes the profile and the default that names it.
  const withProfile = sweepInstance("dev", { ...copy, reason: "forget", profile: true });
  assert.deepEqual(withProfile.swept.find(({ store }) => store === "profile").files, 2);
  assert.ok(!existsSync(path.join(copy.configDir, "instances", "dev.env")) && !existsSync(path.join(copy.configDir, "default")));
  assert.ok(existsSync(path.join(copy.configDir, "instances", "other.env")));
});

test("forget of an instance key sweeps its salt, its identity binding and its story keys; raising the class keeps them (B-025)", async () => {
  const { cwd: _cwd, ...copy } = await copyOfFlow();
  const other = filesOf(copy.dataDir, "other1");
  assert.deepEqual(filesOf(copy.dataDir, "dev1"), [
    "instance-salt state/dev1/keys.salt",
    "store-identity state/dev1/identity.json",
    "story-key stories/dev1/story-1/story.key",
  ]);
  const raised = sweepInstance("dev1", { ...copy, reason: "raise" });
  assert.equal(raised.complete, true);
  assert.equal(filesOf(copy.dataDir, "dev1").length, 3, "raising the class keeps the keys and the binding");
  const receipt = sweepInstance("dev1", { ...copy, reason: "forget" });
  assert.deepEqual([receipt.complete, receipt.skipped], [true, []]);
  const removed = Object.fromEntries(receipt.swept.map(({ store, files }) => [store, files]));
  assert.deepEqual([removed["instance-salt"], removed["store-identity"], removed["story-key"]], [1, 1, 1]);
  assert.deepEqual(filesOf(copy.dataDir, "dev1"), []);
  assert.deepEqual(filesOf(copy.dataDir, "other1"), other, "another instance keeps its salt");
  assert.ok(existsSync(path.join(copy.configDir, HISTORY_KEY_FILE)), "the installation key is shared and stays");
});

test("raising the class sweeps knowledge, spill files and markers, and keeps the journal, live.json (FIX-263), the guards and the key", async () => {
  const { cwd, ...copy } = await copyOfFlow();
  const before = filesOf(copy.dataDir, "dev");
  const receipt = sweepInstance("dev", { ...copy, reason: "raise" });
  assert.equal(receipt.complete, true);
  assert.deepEqual(
    receipt.swept.map(({ store }) => store),
    STORES.filter((store) => store.raise.sweep).map((store) => store.id),
  );
  assert.deepEqual(
    receipt.kept.map(({ store }) => store),
    [
      "journal",
      "deleted-builds",
      "live",
      "attempts",
      "auth-backoff",
      "history-key",
      "instance-salt",
      "store-identity",
      "data-class",
      "story-key",
      "profile",
      "locks",
    ],
  );
  const kept = new Set(["journal", "deleted-builds", "live", "attempts", "auth-backoff", "data-class", "locks"]);
  assert.deepEqual(
    filesOf(copy.dataDir, "dev"),
    before.filter((line) => kept.has(line.split(" ")[0])),
  );
  assert.ok(filesOf(copy.dataDir, "dev").some((line) => line.startsWith("journal ")));
  assert.equal(JSON.parse(readFileSync(attemptsFile(copy.dataDir), "utf8"))[`dev\n${path.join(cwd, "writes.js")}`]?.count, 1);
});

/**
 * B-271 (AC 3): what a raise does to each registered store. A store registered without a line here fails the test
 * below, as one the fixture flow does not write fails the inventory above.
 */
const RAISED = {
  journal: "kept",
  spill: "swept",
  pages: "swept",
  raw: "swept",
  "index-db": "swept",
  builds: "swept",
  "deleted-builds": "kept",
  lineage: "swept",
  // FIX-263: the identity and production answer a raise rests on, no instance data.
  live: "kept",
  capabilities: "swept",
  attempts: "kept",
  "auth-backoff": "kept",
  "history-key": "kept",
  "instance-salt": "kept",
  "store-identity": "kept",
  "data-class": "kept",
  "story-key": "kept",
  profile: "kept",
  locks: "kept",
};

/** The flow's folders with `dev` recorded and declared as `from`, then declared as `to` by hand, and what each store of `dev` holds. */
async function raisedByHand(from, to) {
  const copy = await copyOfFlow();
  const file = path.join(copy.configDir, "instances", "dev.env");
  const declared = readFileSync(file, "utf8");
  const { record } = readClassRecord(copy.dataDir, "dev");
  writeClassRecord(copy.dataDir, "dev", { ...record, dataClass: from, applied: from });
  writeFileSync(file, declared.replace("=synthetic", `=${to}`), { mode: 0o600 });
  const held = () => {
    const stores = {};
    for (const line of filesOf(copy.dataDir, "dev")) stores[line.split(" ")[0]] = (stores[line.split(" ")[0]] ?? 0) + 1;
    return stores;
  };
  const use = () => runCli(["use", "dev"], { env: copy.env, cwd: () => copy.cwd });
  return { ...copy, held, use, before: held(), classLines: () => readHistory("dev", copy.dataDir).filter(({ command }) => command === "class") };
}

/** The stores of `dev` in the data folder: only `kept` ones may hold a file after a raise, and each keeps what it held. */
function assertRaised(before, after) {
  for (const [store, rule] of Object.entries(RAISED)) {
    if (rule === "swept") assert.equal(after[store], undefined, `${store} is swept`);
    else if (store !== "locks" && store in before) assert.equal(after[store], before[store], `${store} is kept`);
  }
}

test("B-271 (AC 3): raising synthetic to internal and to confidential leaves only what the policy allows, and the receipt counts each store", async () => {
  assert.deepEqual(Object.keys(RAISED).sort(), [...STORE_IDS].sort(), "every registered store has its case");
  for (const to of ["internal", "confidential"]) {
    const raise = await raisedByHand("synthetic", to);
    const { dataDir: data, before } = raise;
    for (const [store, rule] of Object.entries(RAISED))
      if (rule === "swept" && (store !== "index-db" || sqliteStatus().sqlite)) assert.ok(before[store] > 0, `the fixture fills ${store}`);
    const other = filesOf(data, "other");
    const { exit, stderr } = await raise.use();
    assert.equal(exit, 0);
    assert.match(stderr, new RegExp(`the class of "dev" went up from synthetic to ${to}: \\d+ local file\\(s\\) it does not allow were removed`));
    assertRaised(before, raise.held());
    assert.deepEqual(filesOf(data, "other"), other, "another instance keeps its stores");
    const { record } = readClassRecord(data, "dev");
    assert.deepEqual([record.applied, record.raise, record.dataClass], [to, undefined, to], "the class a person raised in the profile is the confirmed one");
    const [line] = raise.classLines();
    assert.equal(raise.classLines().length, 1);
    assert.deepEqual([line.class.from, line.class.to, line.class.why], ["synthetic", to, ["profile"]]);
    const swept = Object.keys(RAISED).filter((store) => RAISED[store] === "swept");
    assert.deepEqual(line.class.stores.map(({ store }) => store).sort(), swept.sort());
    for (const { store, files, bytes } of line.class.stores) {
      assert.equal(files, before[store] ?? 0, `${store}: the files it held`);
      assert.equal(bytes > 0, files > 0, store);
    }
    assert.deepEqual([(await raise.use()).stderr, raise.classLines().length], ["", 1], "once");
  }
});

test("B-271 (AC 3): a raise killed at any store goes on at the next asking command, with one journal line and the counts of the whole raise", async () => {
  const total = Object.values((await raisedByHand("synthetic", "internal")).before).reduce((sum, files) => sum + files, 0);
  let interrupted = 0;
  for (const after of [0, 1, 3, 10, 25, 60]) {
    if (after > total) continue;
    const raise = await raisedByHand("synthetic", "internal");
    const state = classState({ name: "dev", dataClass: "internal", role: "undeclared", protected: false }, raise.dataDir);
    assert.equal(state.due, true);
    let left = after;
    const options = {
      dataDir: raise.dataDir,
      configDir: raise.configDir,
      cwd: raise.cwd,
      now: () => 0,
      newId: () => "raise-1",
      journal: () => assert.fail("an unfinished raise has no line"),
      beforeRemove: () => {
        if (left-- === 0) throw new Error("killed");
      },
    };
    assert.throws(() => raiseStores(state, "dev", options), /killed/);
    interrupted++;
    const { record } = readClassRecord(raise.dataDir, "dev");
    assert.deepEqual([record.applied, record.raise.id, record.raise.to], ["synthetic", "raise-1", "internal"], "the intent is on disk");
    assert.deepEqual(raise.classLines(), []);
    // Lowering the profile again does not call the raise off.
    const file = path.join(raise.configDir, "instances", "dev.env");
    if (after === 1) writeFileSync(file, readFileSync(file, "utf8").replace("=internal", "=synthetic"), { mode: 0o600 });
    const { exit } = await raise.use();
    assert.equal(exit, 0);
    assertRaised(raise.before, raise.held());
    const [line, ...more] = raise.classLines();
    assert.deepEqual([line.id, more], ["raise-1", []]);
    for (const { store, files } of line.class.stores) assert.equal(files, raise.before[store] ?? 0, `killed after ${after}: ${store}`);
    const done = readClassRecord(raise.dataDir, "dev").record;
    assert.deepEqual([done.applied, done.raise], ["internal", undefined]);
  }
  assert.ok(interrupted > 3);
});

test("B-271: a raise that cannot cover a path stays open and says where, until the path is gone", async () => {
  const raise = await raisedByHand("synthetic", "confidential");
  const stray = path.join(knowledgeDir("dev", raise.dataDir), "notes.txt");
  writeFileSync(stray, "kept by hand");
  const first = await raise.use();
  assert.match(first.stderr, /raising the class of "dev" to confidential is not finished: what it does not allow is still at knowledge\/dev\/notes\.txt/);
  assert.deepEqual([readClassRecord(raise.dataDir, "dev").record.applied, raise.classLines()], ["synthetic", []]);
  assert.equal(existsSync(stray), true, "no store owns it: never deleted");
  // What is kept since is kept under the new class: the next attempts try the stray path alone.
  const since = path.join(knowledgeDir("dev", raise.dataDir), "capabilities.json");
  writeFileSync(since, "{}");
  assert.match((await raise.use()).stderr, /is not finished: .* knowledge\/dev\/notes\.txt/);
  assert.equal(existsSync(since), true);
  rmSync(stray);
  assert.match((await raise.use()).stderr, /went up from synthetic to confidential/);
  assert.equal(existsSync(since), true);
  rmSync(since);
  assert.equal(raise.classLines().length, 1);
  assertRaised(raise.before, raise.held());
});

test("B-271: what no store owns in a shared folder, and an operating system's own files, do not keep a raise open", async () => {
  const raise = await raisedByHand("synthetic", "internal");
  const strays = [
    path.join(raise.cwd, ".ai4snow", "x.js"),
    path.join(raise.dataDir, "knowledge", ".DS_Store"),
    path.join(raise.dataDir, "history", "notes.txt"),
    path.join(knowledgeDir("dev", raise.dataDir), ".DS_Store"),
  ];
  for (const file of strays) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "1");
  }
  assert.match((await raise.use()).stderr, /went up from synthetic to internal/);
  assert.equal(raise.classLines().length, 1);
  for (const file of strays) assert.equal(existsSync(file), true, file);
  assert.equal((await raise.use()).stderr, "", "once");
});

test("B-271: with more uncovered paths than the record lists, a raise stays open until all are gone", async () => {
  const raise = await raisedByHand("synthetic", "internal");
  const strays = Array.from({ length: RAISE_SKIPPED_MAX + 5 }, (_, i) => path.join(knowledgeDir("dev", raise.dataDir), `note-${i}.txt`));
  for (const file of strays) writeFileSync(file, "1");
  await raise.use();
  assert.equal(readClassRecord(raise.dataDir, "dev").record.raise.skipped.length, RAISE_SKIPPED_MAX);
  // One that the record does not name is found again all the same.
  const named = new Set(readClassRecord(raise.dataDir, "dev").record.raise.skipped.map((skip) => path.basename(skip.path)));
  const unnamed = strays.find((file) => !named.has(path.basename(file)));
  for (const file of strays) if (file !== unnamed) rmSync(file);
  assert.match((await raise.use()).stderr, /is not finished/);
  rmSync(unnamed);
  assert.match((await raise.use()).stderr, /went up from synthetic to internal/);
});

test("B-271: a path that a raise could not cover stays its matter when a folder above it becomes a link", { skip: process.platform === "win32" }, async () => {
  const raise = await raisedByHand("synthetic", "internal");
  const stray = path.join(knowledgeDir("dev", raise.dataDir), "notes.txt");
  writeFileSync(stray, "1");
  await raise.use();
  const since = path.join(knowledgeDir("dev", raise.dataDir), "capabilities.json");
  writeFileSync(since, "{}");
  const knowledge = path.join(raise.dataDir, "knowledge");
  const moved = path.join(tempDir("ai4snow-moved-"), "knowledge");
  renameSync(knowledge, moved);
  symlinkSync(moved, knowledge);
  assert.match((await raise.use()).stderr, /is not finished: .*knowledge\/dev\/notes\.txt \(knowledge: a link, never followed/);
  rmSync(knowledge);
  renameSync(moved, knowledge);
  assert.match((await raise.use()).stderr, /is not finished: .*knowledge\/dev\/notes\.txt \(no registered store owns it/);
  assert.equal(existsSync(since), true, "the folder itself is never swept again");
  rmSync(stray);
  assert.match((await raise.use()).stderr, /went up from synthetic to internal/);
});

test(
  "B-271: a spill file that could not be removed is tried again in its own working folder, whatever folder a command runs in",
  { skip: process.platform === "win32" || process.getuid?.() === 0 ? "POSIX modes, not as root" : false },
  async () => {
    const raise = await raisedByHand("synthetic", "internal");
    const out = path.join(raise.cwd, ".ai4snow", "out");
    const spills = () => readdirSync(out).filter((name) => name.startsWith("dev-"));
    mkdirSync(out, { recursive: true });
    writeFileSync(path.join(out, "dev-2026-01-02T03-04-05-678Z.json"), "{}");
    const elsewhere = tempDir("ai4snow-cwd-");
    const from = (cwd) => runCli(["use", "dev"], { env: raise.env, cwd: () => cwd });
    chmodSync(out, 0o500);
    try {
      assert.match((await raise.use()).stderr, /is not finished/);
      const { stderr } = await from(elsewhere);
      assert.ok(stderr.includes("is not finished") && stderr.includes(`${raise.cwd}/.ai4snow/out/`), stderr);
    } finally {
      chmodSync(out, 0o700);
    }
    // Only the recorded file: one that was kept there since is kept under the new class.
    const since = "dev-2026-02-03T03-04-05-678Z.json";
    writeFileSync(path.join(out, since), "{}");
    assert.match((await from(elsewhere)).stderr, /went up from synthetic to internal/);
    assert.deepEqual(spills(), [since]);
    // The copies of the flow share this folder.
    rmSync(path.join(out, since));
  },
);

test(
  "B-271: a spill file of another working folder stays recorded with more than 20 other paths, and while a higher class is swept for",
  { skip: process.platform === "win32" || process.getuid?.() === 0 ? "POSIX modes, not as root" : false },
  async () => {
    const raise = await raisedByHand("synthetic", "internal");
    const out = path.join(raise.cwd, ".ai4snow", "out");
    mkdirSync(out, { recursive: true });
    const spill = path.join(out, "dev-2026-01-02T03-04-05-678Z.json");
    writeFileSync(spill, "{}");
    const strays = Array.from({ length: RAISE_SKIPPED_MAX + 5 }, (_, i) => path.join(knowledgeDir("dev", raise.dataDir), `note-${i}.txt`));
    for (const file of strays) writeFileSync(file, "1");
    const recorded = () =>
      (readClassRecord(raise.dataDir, "dev").record.raise?.skipped ?? []).some((skip) => skip.folder === raise.cwd && skip.path.endsWith(path.basename(spill)));
    const elsewhere = tempDir("ai4snow-cwd-");
    chmodSync(out, 0o500);
    try {
      await raise.use();
      assert.equal(recorded(), true);
      for (const file of strays) rmSync(file);
      // The class goes up again, and the new sweep stops after its first store.
      let stores = 0;
      const renew = () => {
        if (!existsSync(path.join(knowledgeDir("dev", raise.dataDir), "staging")) && ++stores > 2) throw new Error("stopped");
      };
      assert.throws(() => raiseStores(internal(raise.dataDir, "confidential"), "dev", stepped(raise, [], { renew, cwd: elsewhere })), /stopped/);
      assert.equal(readClassRecord(raise.dataDir, "dev").record.raise.to, "confidential");
      assert.equal(recorded(), true);
    } finally {
      chmodSync(out, 0o700);
    }
    const since = path.join(out, "dev-2026-02-03T03-04-05-678Z.json");
    writeFileSync(since, "{}");
    // Once more from the class before, now in one go: what was tried and went leaves the record.
    const { record } = readClassRecord(raise.dataDir, "dev");
    writeClassRecord(raise.dataDir, "dev", { ...record, raise: { ...record.raise, to: "internal" } });
    const { complete, receipt } = raiseStores(internal(raise.dataDir, "confidential"), "dev", stepped(raise, [], { cwd: elsewhere }));
    assert.deepEqual([complete, receipt.skipped], [true, undefined]);
    assert.deepEqual([existsSync(spill), existsSync(since)], [false, true], "only what the record names");
  },
);

test(
  "B-271: build files and spill files that could not be removed, together more than the record lists, are all gone before a raise ends",
  { skip: process.platform === "win32" || process.getuid?.() === 0 ? "POSIX modes, not as root" : false },
  async () => {
    const raise = await raisedByHand("synthetic", "internal");
    const out = path.join(raise.cwd, ".ai4snow", "out");
    mkdirSync(out, { recursive: true });
    const spills = Array.from({ length: RAISE_SKIPPED_MAX - 2 }, (_, i) => path.join(out, `dev-2026-01-02T03-04-${10 + i}-678Z.json`));
    for (const file of spills) writeFileSync(file, "{}");
    const buildFiles = () => filesOf(raise.dataDir, "dev").filter((line) => line.startsWith("builds "));
    // One build, whose files of that store alone would fit the record.
    const build = buildFiles()
      .map((line) => path.dirname(line.slice("builds ".length)))
      .find((folder) => folder.includes("/builds/"));
    const held = buildFiles().filter((line) => path.dirname(line.slice("builds ".length)) === build);
    assert.ok(held.length > 2 && held.length < RAISE_SKIPPED_MAX, build);
    const folders = [out, path.join(raise.dataDir, build)];
    for (const folder of folders) chmodSync(folder, 0o500);
    try {
      assert.match((await raise.use()).stderr, /is not finished/);
      const { skipped, stores } = readClassRecord(raise.dataDir, "dev").record.raise;
      assert.equal(skipped.length, RAISE_SKIPPED_MAX);
      assert.deepEqual(buildFiles(), held);
      assert.deepEqual([...new Set(stores.map(({ done }) => done))], [false], "the next command sweeps every store again");
    } finally {
      for (const folder of folders) chmodSync(folder, 0o700);
    }
    assert.match((await runCli(["use", "dev"], { env: raise.env, cwd: () => tempDir("ai4snow-cwd-") })).stderr, /went up from synthetic to internal/);
    assert.deepEqual([buildFiles(), spills.filter((file) => existsSync(file))], [[], []]);
  },
);

test("B-271: a raise of a class that was confirmed lower meanwhile ends at the class in force, so a later raise sweeps again", async () => {
  const raise = await raisedByHand("synthetic", "internal");
  const { record } = readClassRecord(raise.dataDir, "dev");
  const open = { id: "raise-1", at: "2026-01-01T00:00:00.000Z", from: "synthetic", to: "confidential", why: ["profile"], stores: [] };
  writeClassRecord(raise.dataDir, "dev", { ...record, dataClass: "internal", raise: open });
  await raise.use();
  const after = readClassRecord(raise.dataDir, "dev").record;
  assert.deepEqual([after.dataClass, after.applied, after.raise], ["internal", "internal", undefined]);
});

/** What a test's raise is given, with the order of what it does in `steps`. */
function stepped(raise, steps, given = {}) {
  return {
    dataDir: raise.dataDir,
    configDir: raise.configDir,
    cwd: raise.cwd,
    now: () => 0,
    newId: () => "raise-1",
    renew: () => steps.push("renew"),
    beforeRemove: (file) => steps.push(file),
    journal: () => steps.push("journal"),
    ...given,
  };
}
const internal = (dataDir, dataClass = "internal") => classState({ name: "dev", dataClass, role: "undeclared", protected: false }, dataDir);

test("B-271: a raise makes the builds unreadable first, and renews its locks before each store and each removal", async () => {
  const raise = await raisedByHand("synthetic", "internal");
  const steps = [];
  assert.equal(raiseStores(internal(raise.dataDir), "dev", stepped(raise, steps)).complete, true);
  const removed = steps.filter((step) => step !== "renew" && step !== "journal");
  assert.equal(path.basename(removed[0]), "current.txt");
  for (const [i, step] of steps.entries()) if (step !== "renew" && step !== "journal") assert.equal(steps[i - 1], "renew", step);
  assert.equal(steps.filter((step) => step === "renew").length - removed.length, STORES.filter((store) => store.raise.sweep).length);
  assert.equal(steps.at(-1), "journal");
  // A lock that was lost stops it there.
  const lost = await raisedByHand("synthetic", "internal");
  const renew = () => {
    throw new Error("lost");
  };
  assert.throws(() => raiseStores(internal(lost.dataDir), "dev", stepped(lost, [], { renew, journal: () => assert.fail("no line") })), /lost/);
  assert.equal(readClassRecord(lost.dataDir, "dev").record.raise.to, "internal");
  assert.deepEqual(lost.held(), lost.before);
});

test("B-271: a raise whose journal line cannot be written stays open, and the next attempt writes the line without another sweep", async () => {
  const raise = await raisedByHand("synthetic", "internal");
  const journal = () => {
    throw new Error("no journal");
  };
  assert.throws(() => raiseStores(internal(raise.dataDir), "dev", stepped(raise, [], { journal })), /no journal/);
  assert.equal(readClassRecord(raise.dataDir, "dev").record.raise.id, "raise-1");
  const since = path.join(knowledgeDir("dev", raise.dataDir), "capabilities.json");
  mkdirSync(path.dirname(since), { recursive: true });
  writeFileSync(since, "{}");
  assert.match((await raise.use()).stderr, /went up from synthetic to internal/);
  assert.equal(existsSync(since), true);
  assert.deepEqual(
    raise.classLines().map(({ id }) => id),
    ["raise-1"],
  );
});

test("B-271: a class that goes up again while a raise is open sweeps every store again, for the higher class", async () => {
  const raise = await raisedByHand("synthetic", "internal");
  const stray = path.join(knowledgeDir("dev", raise.dataDir), "notes.txt");
  writeFileSync(stray, "1");
  assert.equal(raiseStores(internal(raise.dataDir), "dev", stepped(raise, [])).complete, false);
  const since = path.join(knowledgeDir("dev", raise.dataDir), "capabilities.json");
  writeFileSync(since, "{}");
  rmSync(stray);
  const { receipt, complete, resumed } = raiseStores(internal(raise.dataDir, "confidential"), "dev", stepped(raise, []));
  assert.deepEqual([receipt.id, receipt.from, receipt.to, complete, resumed], ["raise-1", "synthetic", "confidential", true, true]);
  assert.equal(existsSync(since), false);
  const { record } = readClassRecord(raise.dataDir, "dev");
  assert.deepEqual([record.applied, record.dataClass, record.raise], ["confidential", "confidential", undefined]);
});

test("a spill file in a working folder belongs to the spill store and is swept with the instance", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const cwd = tempDir("ai4snow-policy-cwd-");
  writeFileSync(path.join(cwd, "big.js"), BIG_RESULT);
  mkdirSync(dataDir(env), { recursive: true });
  writeFileSync(path.join(dataDir(env), "out"), "a file where the folder should be");
  const fake = fakeFetch(scriptsBackground(scriptsPageAnswer(createRuntime())));
  const { exit, json } = await runCli(["run", path.join(cwd, "big.js"), "-i", "dev", "--no-history"], { env, fetchImpl: fake.fetchImpl, cwd: () => cwd });
  assert.equal(exit, 0);
  const relative = path.relative(cwd, json.out).split(path.sep).join("/");
  assert.deepEqual(ownerOf("working", relative), { store: "spill", instance: "dev" });
  for (const { relative: entry } of listTree(path.join(cwd, ".ai4snow"), () => false, ".ai4snow")) assert.ok(ownerOf("working", entry), entry);
  const receipt = sweepInstance("dev", { ...pathsFor(env), cwd, reason: "raise" });
  assert.deepEqual([receipt.swept.find(({ store }) => store === "spill").files, receipt.complete], [1, true]);
  assert.equal(existsSync(json.out), false);
  assert.equal(ownerOf("working", "big.js"), undefined);
});

/** A folder link: a junction on Windows (no privilege needed), a symbolic link elsewhere. */
const linkFolder = (target, link) => symlinkSync(target, link, "junction");

test("a sweep never follows a link: a linked store folder is reported, a link the instance owns goes, its target stays", async () => {
  const { cwd: _cwd, ...copy } = await copyOfFlow();
  const outside = tempDir("ai4snow-policy-outside-");
  renameSync(path.join(copy.dataDir, "history"), path.join(outside, "history"));
  linkFolder(path.join(outside, "history"), path.join(copy.dataDir, "history"));
  const builds = path.join(knowledgeDir("dev", copy.dataDir), BUILDS_DIR);
  const previous = readdirSync(builds).find((id) => id !== currentBuild("dev", copy.dataDir).id);
  renameSync(path.join(builds, previous), path.join(outside, previous));
  linkFolder(path.join(outside, previous), path.join(builds, previous));
  const receipt = sweepInstance("dev", { ...copy, reason: "forget" });
  assert.equal(receipt.complete, false);
  assert.deepEqual(receipt.skipped, [
    { location: "data", path: "history", why: "a link, never followed: nothing below it is swept" },
    {
      location: "data",
      path: `knowledge/dev/builds/${previous}`,
      why: "a link, never followed: the sweep removes the link only, not what it points to",
    },
  ]);
  assert.ok(existsSync(path.join(outside, "history", "dev.jsonl")), "the journal behind the link is untouched");
  assert.ok(existsSync(path.join(outside, previous, "meta.json")), "the build behind the link is untouched");
  assert.equal(existsSync(path.join(builds, previous)), false, "the link is gone");
  assert.equal(currentBuild("dev", copy.dataDir), undefined);
});

test(
  "a folder the sweep cannot read is reported, not passed over; once readable, a second run finishes",
  { skip: process.platform === "win32" || process.getuid?.() === 0 ? "POSIX modes, not as root" : false },
  async () => {
    const { cwd: _cwd, ...copy } = await copyOfFlow();
    const pages = path.join(currentBuild("dev", copy.dataDir).dir, PAGES_DIR);
    chmodSync(pages, 0o000);
    let receipt;
    try {
      receipt = sweepInstance("dev", { ...copy, reason: "forget" });
    } finally {
      chmodSync(pages, 0o700);
    }
    assert.equal(receipt.complete, false);
    assert.deepEqual(receipt.skipped, [
      {
        location: "data",
        path: path.relative(copy.dataDir, pages).split(path.sep).join("/"),
        why: "cannot list it (EACCES): nothing below it is swept",
      },
    ]);
    assert.ok(readdirSync(pages).length > 0, "the pages are still there");
    const again = sweepInstance("dev", { ...copy, reason: "forget" });
    assert.deepEqual([again.complete, existsSync(pages)], [true, false]);
  },
);

test("an interrupted sweep never leaves a half-deleted build that reads as whole", async () => {
  // Stopped right after the first phase: no build, flat layout or checkpoint is readable any more.
  const { cwd: _cwd, ...copy } = await copyOfFlow();
  const root = knowledgeDir("dev", copy.dataDir);
  mkdirSync(path.join(root, STAGING_DIR));
  writeFileSync(path.join(root, STAGING_DIR, CHECKPOINT_FILE), "{}");
  const ids = readdirSync(path.join(root, BUILDS_DIR));
  const rel = (file) => path.relative(root, file).split(path.sep).join("/");
  const markers = [CURRENT_FILE, ...ids.map((id) => `${BUILDS_DIR}/${id}/meta.json`), `${STAGING_DIR}/${CHECKPOINT_FILE}`];
  const removed = [];
  const stopAfterMarkers = (file) => {
    if (!markers.includes(rel(file))) throw new Error("interrupted");
    removed.push(rel(file));
  };
  assert.throws(() => sweepInstance("dev", { ...copy, reason: "raise", beforeRemove: stopAfterMarkers }), /interrupted/);
  assert.equal(removed[0], CURRENT_FILE);
  assert.deepEqual([...removed].sort(), [...markers].sort());
  assert.equal(currentBuild("dev", copy.dataDir), undefined);
  for (const id of ids) assert.equal(findAcceptedBuild("dev", id, copy.dataDir), undefined, id);
  assert.equal(readMeta("dev", copy.dataDir), undefined);
  assert.ok(existsSync(path.join(root, BUILDS_DIR, ids[0], "tables.tsv")), "only the markers went");
  assert.equal(sweepInstance("dev", { ...copy, reason: "raise" }).complete, true, "a second run finishes");
  assert.equal(existsSync(path.join(root, BUILDS_DIR)), false);

  // Stopped inside the first phase: a build that still has its meta.json is whole.
  const { cwd: _cwd2, ...second } = await copyOfFlow();
  const builds = path.join(knowledgeDir("dev", second.dataDir), BUILDS_DIR);
  const before = Object.fromEntries(readdirSync(builds).map((id) => [id, listTree(path.join(builds, id))]));
  let calls = 0;
  const stopAtThird = () => {
    if (++calls === 3) throw new Error("interrupted");
  };
  assert.throws(() => sweepInstance("dev", { ...second, reason: "raise", beforeRemove: stopAtThird }), /interrupted/);
  const readable = readdirSync(builds).filter((id) => findAcceptedBuild("dev", id, second.dataDir));
  assert.equal(readable.length, 1);
  assert.equal(currentBuild("dev", second.dataDir).id, readable[0]);
  assert.deepEqual(listTree(path.join(builds, readable[0])), before[readable[0]]);
});

test("the attempt guard's file is never read or rewritten through a link, and its rewrite never reuses a file", async () => {
  const { cwd: _cwd, ...copy } = await copyOfFlow();
  const outside = tempDir("ai4snow-policy-outside-");
  renameSync(path.join(copy.dataDir, "state"), path.join(outside, "state"));
  linkFolder(path.join(outside, "state"), path.join(copy.dataDir, "state"));
  const guard = readFileSync(path.join(outside, "state", "attempts.json"), "utf8");
  const linked = sweepInstance("dev", { ...copy, reason: "forget" });
  assert.equal(linked.swept.find(({ store }) => store === "attempts").entries, 0);
  assert.deepEqual(linked.skipped, [{ location: "data", path: "state", why: "a link, never followed: nothing below it is swept" }]);
  assert.equal(readFileSync(path.join(outside, "state", "attempts.json"), "utf8"), guard);

  // A stale file at the rewrite's temporary name is replaced, not a reason to skip.
  const { cwd: _cwd2, ...second } = await copyOfFlow();
  const temp = `${attemptsFile(second.dataDir)}.${process.pid}.tmp`;
  writeFileSync(temp, "planted");
  const planted = sweepInstance("dev", { ...second, reason: "forget" });
  assert.ok(planted.swept.find(({ store }) => store === "attempts").entries > 0);
  assert.equal(planted.complete, true);
  assert.equal(existsSync(temp), false);
  assert.equal(
    Object.keys(JSON.parse(readFileSync(attemptsFile(second.dataDir), "utf8"))).some((key) => key.startsWith("dev\n")),
    false,
  );

  // A link at that name is removed as a link; what it points to is untouched.
  const { cwd: _cwd3, ...third } = await copyOfFlow();
  const target = path.join(tempDir("ai4snow-policy-outside-"), "target");
  writeFileSync(target, "theirs");
  symlinkSync(target, `${attemptsFile(third.dataDir)}.${process.pid}.tmp`);
  const behind = sweepInstance("dev", { ...third, reason: "forget" });
  assert.deepEqual(behind.skipped, [
    {
      location: "data",
      path: `state/attempts.json.${process.pid}.tmp`,
      why: "a link, never followed: the sweep removes the link only, not what it points to",
    },
  ]);
  assert.deepEqual([behind.swept.find(({ store }) => store === "attempts").files, behind.swept.find(({ store }) => store === "attempts").bytes], [1, 0]);
  assert.equal(existsSync(`${attemptsFile(third.dataDir)}.${process.pid}.tmp`), false);
  assert.equal(readFileSync(target, "utf8"), "theirs");
});

test(
  "an attempt guard file that cannot be read is reported as not swept, not as complete",
  { skip: process.platform === "win32" || process.getuid?.() === 0 ? "POSIX modes, not as root" : false },
  async () => {
    const { cwd: _cwd, ...copy } = await copyOfFlow();
    const file = attemptsFile(copy.dataDir);
    chmodSync(file, 0o000);
    let receipt;
    try {
      receipt = sweepInstance("dev", { ...copy, reason: "forget" });
    } finally {
      chmodSync(file, 0o600);
    }
    assert.equal(receipt.complete, false);
    assert.deepEqual(receipt.skipped, [
      { location: "data", path: "state/attempts.json", why: "cannot read it (EACCES): the attempt guard's entries are not swept" },
    ]);
  },
);

test("a rewrite that cannot replace a stale temporary name is reported, not thrown", async () => {
  const { cwd: _cwd, ...copy } = await copyOfFlow();
  const temp = `${attemptsFile(copy.dataDir)}.${process.pid}.tmp`;
  mkdirSync(temp); // cannot be replaced by a file
  const receipt = sweepInstance("dev", { ...copy, reason: "forget" });
  assert.equal(receipt.complete, false);
  assert.equal(receipt.skipped[0].path, `state/${path.basename(temp)}`);
});

/** The attempt guard's counts by key, as its file holds them. */
const guardCounts = (home) => Object.fromEntries(Object.entries(JSON.parse(readFileSync(attemptsFile(home), "utf8"))).map(([key, { count }]) => [key, count]));

test("a save of another process during the sweep is not lost, nor one of two writers (FIX-046)", { timeout: 120_000 }, async () => {
  const home = tempDir("ai4snow-policy-guard-");
  const url = (...parts) => JSON.stringify(pathToFileURL(path.join(root, "build", ...parts)).href);
  const SAVES = 40;
  const go = path.join(home, "go");
  // Only this process changes its key, so each attempt is one more than its last saved one; a lower
  // number means that a save was lost. An attempt that was not saved, as another command held the lock,
  // took at least the 2 seconds of the wait: the one after it may have the same number.
  const script = `import { existsSync, writeFileSync } from "node:fs";
import { recordBlockedAttempt } from ${url("analyzer", "attempts.js")};
const [home, name] = process.argv.slice(1);
writeFileSync(home + "/ready-" + name, "");
while (!existsSync(home + "/go")) await new Promise((resolve) => setTimeout(resolve, 5));
for (let saved = 0; saved < ${SAVES}; ) {
  const start = performance.now();
  const { attempt } = recordBlockedAttempt(home, name + "\\nstdin", "h", 1);
  if (attempt <= saved) process.exit(9);
  saved = performance.now() - start < 1900 ? attempt : attempt - 1;
}`;
  const names = ["other", "third"];
  const children = names.map((name) => spawn(process.execPath, ["--input-type=module", "-e", script, home, name], { stdio: ["ignore", "ignore", "inherit"] }));
  const writers = children.map((child) => new Promise((resolve) => child.on("close", resolve)));
  let done = false;
  const all = Promise.all(writers).finally(() => (done = true));
  try {
    while (!done && !names.every((name) => existsSync(path.join(home, `ready-${name}`)))) await new Promise((resolve) => setTimeout(resolve, 5));
    writeFileSync(go, "");
    for (let sweeps = 0; !done || sweeps < 5; sweeps++) {
      recordBlockedAttempt(home, "dev\nstdin", "h", 1);
      // The writers that paused for this attempt are saving again when the sweep starts.
      await new Promise((resolve) => setTimeout(resolve, 5 * (sweeps % 8)));
      const receipt = sweepInstance("dev", { dataDir: home, configDir: home, reason: "forget" });
      for (const { why } of receipt.skipped) assert.equal(why, "another command holds its lock: the attempt guard's entries are not swept");
      if (receipt.complete) assert.ok(!Object.keys(guardCounts(home)).includes("dev\nstdin"));
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.deepEqual(await all, [0, 0]);
  } finally {
    for (const child of children) child.kill(); // a failure above would leave them waiting
    await all;
  }
  const counts = guardCounts(home);
  for (const name of names) assert.ok(counts[`${name}\nstdin`] >= SAVES, JSON.stringify(counts));
});

test("while another command holds the guard's lock the sweep says that the entries stay, and a blocked attempt is told its number but not saved (FIX-046)", () => {
  const home = tempDir("ai4snow-policy-guard-");
  recordBlockedAttempt(home, "dev\nstdin", "h", 1);
  const before = readFileSync(attemptsFile(home), "utf8");
  const lock = acquireLock(`${attemptsFile(home)}.lock`);
  try {
    const dry = sweepInstance("dev", { dataDir: home, configDir: home, reason: "forget", dryRun: true });
    assert.deepEqual([dry.complete, dry.swept.find(({ store }) => store === "attempts").entries], [true, 1], "a dry run takes no lock");
    const receipt = sweepInstance("dev", { dataDir: home, configDir: home, reason: "forget" });
    assert.deepEqual(receipt.skipped, [
      { location: "data", path: "state/attempts.json", why: "another command holds its lock: the attempt guard's entries are not swept" },
    ]);
    assert.equal(receipt.swept.find(({ store }) => store === "attempts").entries, 0);
    assert.deepEqual(recordBlockedAttempt(home, "dev\nstdin", "h", 1), { attempt: 2, repeat: true, stopRetrying: false });
    assert.throws(() => resetAttempts(home, "dev\nstdin", 1), { name: "LockBusyError" });
    resetAttempts(home, "other\nstdin", 1); // nothing to reset: no lock
  } finally {
    lock.release();
  }
  assert.equal(readFileSync(attemptsFile(home), "utf8"), before);
  resetAttempts(home, "dev\nstdin", 1);
  assert.deepEqual(guardCounts(home), {});
});

test(
  "a lock that this process may not read is not passed over: the attempt is told its number but not saved (FIX-046)",
  { skip: (process.platform === "win32" || process.getuid?.() === 0) && "needs a file mode that refuses this user" },
  () => {
    const home = tempDir("ai4snow-policy-guard-");
    recordBlockedAttempt(home, "dev\nstdin", "h", 1);
    const before = readFileSync(attemptsFile(home), "utf8");
    const lock = `${attemptsFile(home)}.lock`;
    writeFileSync(lock, "{}", { mode: 0o000 });
    assert.equal(recordBlockedAttempt(home, "dev\nstdin", "h", 1).attempt, 2);
    assert.throws(() => resetAttempts(home, "dev\nstdin", 1), { code: "EACCES" });
    assert.equal(readFileSync(attemptsFile(home), "utf8"), before);
  },
);

test("what a crashed writer of the guard left is removed and counted, also without attempts.json; a folder in its place is reported (FIX-046)", () => {
  const home = tempDir("ai4snow-policy-guard-");
  const state = path.join(home, "state");
  mkdirSync(state);
  const stray = path.join(state, "attempts.json.4711.tmp");
  const text = JSON.stringify({ "dev\nstdin": { count: 1, at: 1, hash: "h" } });
  const forget = (more = {}) => sweepInstance("dev", { dataDir: home, configDir: home, reason: "forget", ...more });
  const attempts = (receipt) => receipt.swept.find(({ store }) => store === "attempts");
  writeFileSync(stray, text);
  const expected = { store: "attempts", files: 1, bytes: text.length, entries: 0 };
  assert.deepEqual(attempts(forget({ dryRun: true })), expected);
  assert.ok(existsSync(stray));
  const receipt = forget();
  assert.deepEqual([receipt.complete, attempts(receipt)], [true, expected]);
  assert.equal(existsSync(stray), false);
  assert.deepEqual(attempts(forget()), { ...expected, files: 0, bytes: 0 });
  // Raising the class keeps the guard, and what its writers left.
  writeFileSync(stray, text);
  assert.equal(forget({ reason: "raise" }).complete, true);
  assert.ok(existsSync(stray));
  rmSync(stray);
  mkdirSync(stray);
  assert.deepEqual(forget().skipped, [{ location: "data", path: "state/attempts.json.4711.tmp", why: "not a file: not swept" }]);
});

test("a reset keeps the counts of every other script and instance (FIX-046)", () => {
  const home = tempDir("ai4snow-policy-guard-");
  for (const key of ["dev\nstdin", "dev\n/a.js", "other\nstdin"]) recordBlockedAttempt(home, key, "h", 1);
  resetAttempts(home, "dev\nstdin", 1);
  assert.deepEqual(guardCounts(home), { "dev\n/a.js": 1, "other\nstdin": 1 });
});

/**
 * Runs `act` as if this process was suspended for two minutes, past its lock's time, right after the
 * first call of node:fs's `name` for which `when` holds. The lock keeps the clock it starts with.
 */
function suspendedAfter(name, when, act) {
  const { [name]: call } = fs;
  const now = Date.now;
  let ahead = 0;
  Date.now = () => now() + ahead;
  fs[name] = (file, ...rest) => {
    const answer = call(file, ...rest);
    if (when(String(file))) ahead = 120_000;
    return answer;
  };
  syncBuiltinESMExports();
  try {
    return act();
  } finally {
    Date.now = now;
    fs[name] = call;
    syncBuiltinESMExports();
  }
}
const losingTheLock = (act) => suspendedAfter("writeFileSync", (file) => /attempts\.json\.\d+\.tmp$/.test(file), act);

test("a writer that lost the guard's lock renames nothing and leaves no temporary file: the guard and the sweep (FIX-046)", () => {
  const home = tempDir("ai4snow-policy-guard-");
  for (const key of ["dev\nstdin", "other\nstdin"]) recordBlockedAttempt(home, key, "h", 1);
  const before = readFileSync(attemptsFile(home), "utf8");
  const temps = () => readdirSync(path.join(home, "state")).filter((name) => name.endsWith(".tmp"));
  assert.equal(losingTheLock(() => recordBlockedAttempt(home, "dev\nstdin", "h", 1)).attempt, 2);
  assert.deepEqual([readFileSync(attemptsFile(home), "utf8"), temps()], [before, []]);
  // The lost lock stays until its time is over: the sweep gets a fresh one.
  for (const name of readdirSync(path.join(home, "state"))) if (name.startsWith("attempts.json.lock")) rmSync(path.join(home, "state", name));
  const receipt = losingTheLock(() => sweepInstance("dev", { dataDir: home, configDir: home, reason: "forget" }));
  assert.deepEqual(receipt.skipped, [
    { location: "data", path: "state/attempts.json", why: "cannot rewrite it (ELOCKLOST): the attempt guard's entries are not swept" },
  ]);
  assert.deepEqual([readFileSync(attemptsFile(home), "utf8"), temps()], [before, []]);
});

test("a sweep that lost the guard's lock removes no temporary file: it may be the next holder's (FIX-046)", () => {
  const home = tempDir("ai4snow-policy-guard-");
  recordBlockedAttempt(home, "dev\nstdin", "h", 1);
  const theirs = `${attemptsFile(home)}.99.tmp`;
  writeFileSync(theirs, "{}");
  const locked = () => existsSync(`${attemptsFile(home)}.lock`);
  const receipt = suspendedAfter(
    "lstatSync",
    (file) => file === theirs && locked(),
    () => sweepInstance("dev", { dataDir: home, configDir: home, reason: "forget" }),
  );
  assert.ok(existsSync(theirs));
  assert.deepEqual(receipt.skipped[0], { location: "data", path: "state/attempts.json.99.tmp", why: "cannot remove it (ELOCKLOST): not swept" });
});

test("a guard's file that is no JSON object goes whole, as the instance's keys may be in it (FIX-046)", () => {
  for (const text of ['{"dev\\nstdin":{"count":1,', '["dev\\nstdin"]']) {
    const home = tempDir("ai4snow-policy-guard-");
    mkdirSync(path.join(home, "state"));
    writeFileSync(attemptsFile(home), text);
    const forget = (dryRun) => sweepInstance("dev", { dataDir: home, configDir: home, reason: "forget", dryRun });
    const expected = { store: "attempts", files: 1, bytes: text.length, entries: 0 };
    for (const dryRun of [true, false]) {
      const receipt = forget(dryRun);
      assert.deepEqual([receipt.complete, receipt.swept.find(({ store }) => store === "attempts")], [true, expected]);
      assert.equal(existsSync(attemptsFile(home)), dryRun);
    }
  }
});

test(
  "the guard never writes through a link at its temporary name (FIX-046)",
  { skip: process.platform === "win32" ? "needs the right to create links" : false },
  () => {
    const home = tempDir("ai4snow-policy-guard-");
    mkdirSync(path.join(home, "state"));
    const target = path.join(tempDir("ai4snow-policy-outside-"), "target");
    writeFileSync(target, "theirs");
    symlinkSync(target, `${attemptsFile(home)}.${process.pid}.tmp`);
    recordBlockedAttempt(home, "dev\nstdin", "h", 1);
    assert.equal(readFileSync(target, "utf8"), "theirs");
    assert.ok(lstatSync(attemptsFile(home)).isFile());
  },
);

test("the receipt counts what was removed, not what was planned (FIX-046)", async () => {
  const { cwd: _cwd, ...copy } = await copyOfFlow();
  const spill = path.join(copy.dataDir, "out");
  const files = readdirSync(spill).filter((name) => name.startsWith("dev-"));
  assert.ok(files.length > 0);
  const count = (receipt) => receipt.swept.find(({ store }) => store === "spill");
  const planned = count(sweepInstance("dev", { ...copy, reason: "forget", dryRun: true }));
  assert.equal(planned.files, files.length);
  // One file is gone before its turn, as another command's clean-up would leave it, and one has grown.
  const gone = path.join(spill, files[0]);
  const size = statSync(gone).size;
  const live = path.join(knowledgeDir("dev", copy.dataDir), LIVE_FILE);
  const grown = statSync(live).size + 5;
  const change = (file) => {
    if (file === gone) rmSync(gone);
    if (file === live) appendFileSync(live, "12345");
  };
  const receipt = sweepInstance("dev", { ...copy, reason: "forget", beforeRemove: change });
  assert.equal(receipt.complete, true, JSON.stringify(receipt.skipped));
  assert.deepEqual(count(receipt), { store: "spill", files: planned.files - 1, bytes: planned.bytes - size });
  assert.equal(receipt.swept.find(({ store }) => store === "live").bytes, grown);
});

test(
  "a file that turned into a link since the plan is removed as a link, and the receipt says so (FIX-046)",
  { skip: process.platform === "win32" && "creating a link needs a privilege" },
  async () => {
    const { cwd: _cwd, ...copy } = await copyOfFlow();
    const live = path.join(knowledgeDir("dev", copy.dataDir), LIVE_FILE);
    const target = path.join(tempDir("ai4snow-policy-target-"), "kept.json");
    writeFileSync(target, "{}");
    const turn = (file) => {
      if (file !== live) return;
      rmSync(live);
      symlinkSync(target, live);
    };
    const receipt = sweepInstance("dev", { ...copy, reason: "forget", beforeRemove: turn });
    assert.equal(receipt.complete, false);
    assert.ok(receipt.skipped.some(({ path: p, why }) => p.endsWith(`/${LIVE_FILE}`) && why.startsWith("a link, never followed")));
    assert.equal(lstatSync(live, { throwIfNoEntry: false }), undefined);
    assert.equal(readFileSync(target, "utf8"), "{}");
  },
);

test("a file that could not be removed is skipped and not counted (FIX-046)", async () => {
  const { cwd: _cwd, ...copy } = await copyOfFlow();
  const live = path.join(knowledgeDir("dev", copy.dataDir), LIVE_FILE);
  // A folder with a file in its place when its turn comes: unlink refuses it.
  const block = (file) => {
    if (file !== live) return;
    rmSync(live);
    mkdirSync(live);
    writeFileSync(path.join(live, "x"), "x");
  };
  const receipt = sweepInstance("dev", { ...copy, reason: "forget", beforeRemove: block });
  assert.equal(receipt.complete, false);
  assert.ok(receipt.skipped.some(({ path: p, why }) => p.endsWith(`/${LIVE_FILE}`) && why.startsWith("cannot remove it")));
  assert.deepEqual(
    receipt.swept.find(({ store }) => store === "live"),
    { store: "live", files: 0, bytes: 0 },
  );
});

test("the registry is deeply frozen", () => {
  const frozen = (value) => Object.isFrozen(value) && Object.values(value).every((inner) => typeof inner !== "object" || inner === null || frozen(inner));
  assert.ok(frozen(STORES) && frozen(STORE_IDS));
  assert.throws(() => (STORES[0].raise.sweep = true), TypeError);
  assert.throws(() => STORES.find(({ id }) => id === "spill").locations.push("config"), TypeError);
  assert.throws(() => STORE_IDS.push("x"), TypeError);
});

test("temporary suffixes of flat files and the history key are owned; unowned names in shared folders are reported", async () => {
  assert.deepEqual(ownerOf("data", "knowledge/dev/meta.json.tmp-12"), { store: "builds", instance: "dev" });
  assert.deepEqual(ownerOf("data", "knowledge/dev/tables.tsv.tmp-12"), { store: "builds", instance: "dev" });
  assert.deepEqual(ownerOf("data", "knowledge/dev/INDEX.md.tmp-12"), { store: "builds", instance: "dev" });
  assert.deepEqual(ownerOf("data", `knowledge/dev/${DELETED_FILE}.tmp-12`), { store: "deleted-builds", instance: "dev" });
  assert.deepEqual(ownerOf("config", "history.key.tmp-12"), { store: "history-key" });
  const { cwd: _cwd, ...copy } = await copyOfFlow();
  writeFileSync(path.join(copy.dataDir, "history", "stray.txt"), "x");
  const receipt = sweepInstance("dev", { ...copy, reason: "forget" });
  assert.equal(receipt.complete, false);
  assert.deepEqual(
    receipt.skipped.map(({ path: p }) => p),
    ["history/stray.txt"],
  );
  assert.equal(
    receipt.swept.some(({ store }) => store === "history-key"),
    false,
  );
});

test("a folder swapped for a link after the plan is not swept through", async () => {
  const { cwd: _cwd, ...copy } = await copyOfFlow();
  const outside = tempDir("ai4snow-policy-outside-");
  const builds = path.join(knowledgeDir("dev", copy.dataDir), BUILDS_DIR);
  const moved = path.join(outside, BUILDS_DIR);
  let swappedOnce = false;
  const swap = (file) => {
    if (swappedOnce || !file.startsWith(`${builds}${path.sep}`)) return;
    swappedOnce = true;
    renameSync(builds, moved);
    linkFolder(moved, builds);
  };
  const receipt = sweepInstance("dev", { ...copy, reason: "forget", beforeRemove: swap });
  assert.equal(receipt.complete, false);
  assert.ok(receipt.skipped.some(({ why }) => why.startsWith("a folder above it")));
  assert.ok(listTree(moved).length > 0, "what the link points to is untouched");
});

test("policy.js and stores.js are leaves: no command, network, session or runner module in their imports", () => {
  const build = path.join(root, "build");
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const text = readFileSync(file, "utf8");
    assert.doesNotMatch(text, /["']node:(https?|http2|net|tls|dgram|child_process|module)["']/, file);
    for (const match of text.matchAll(/\b(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)) visit(path.resolve(path.dirname(file), match[1]));
  };
  visit(path.join(build, "policy.js"));
  visit(path.join(build, "stores.js"));
  const modules = [...seen].map((file) => path.relative(build, file).split(path.sep).join("/")).sort();
  assert.deepEqual(modules, ["analyzer/attempts.js", "errors.js", "fs/errors.js", "fs/ops.js", "lock.js", "policy.js", "stores.js"]);
});
