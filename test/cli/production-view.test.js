// FIX-158 (B-268's steps 5 to 7): `production` in `instances`, `doctor` and every `target`, and the warning of a write on a
// confidential instance while outbound e-mail is on or unknown. runCli checks every document against its schema.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { classFile, readClassRecord, writeClassRecord } from "../../build/class-record.js";
import { liveRecord, saveLive } from "../../build/knowledge/identity.js";
import { knowledgeDir } from "../../build/knowledge/store.js";
import { productionView, smtpWriteWarning } from "../../build/production-view.js";
import { createRuntime, loadSeed, scriptsPageAnswer } from "../../eval/fake-glide/index.mjs";
import { dataDir, FIXED_NOW, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptOutput, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

const PRODUCTION = "glide.installation.production";
const SMTP = "glide.email.smtp.active";
const HOST = "dev1.service-now.com";
const INSERT = "var gr = new GlideRecord('incident');\ngr.initialize();\ngr.short_description = 'x';\nreturn gr.insert() ? 'ran' : 'no';";
const WAIVER = "Jane Roe (platform owner), until the change tool is back";
const ON = /outbound e-mail is on \(glide\.email\.smtp\.active is true\)/;
const UNKNOWN = /did not learn whether outbound e-mail is on \(glide\.email\.smtp\.active\)/;

/** A run of `body` on the fake instance, whose properties are `properties`. */
async function run(env, properties, argv, body, { page = scriptsPageAnswer } = {}) {
  const file = path.join(tempDir("ai4snow-view-"), "q.js");
  writeFileSync(file, body);
  const runtime = createRuntime();
  for (const [name, value] of Object.entries(properties)) runtime.setProperty(name, value);
  const { fetchImpl } = fakeFetch(scriptsBackground(page(runtime)));
  const out = await runCli(["run", file, "-i", "dev", ...argv], { env, fetchImpl, approve: true });
  return { ...out, runtime };
}

const mailWarnings = (json) => (json.warnings ?? []).filter((warning) => warning.includes(SMTP));

/** The three outputs: `instances`, `doctor`'s profile check and the dry run's `target`. */
async function shown(env) {
  const instances = await runCli(["instances"], { env });
  const doctor = await runCli(["doctor", "-i", "dev"], { env });
  const dry = await runCli(["run", "-", "-i", "dev", "--dry-run"], { env, stdin: "return 1;" });
  return [
    instances.json.instances.find(({ name }) => name === "dev").production,
    doctor.json.checks.find(({ check, instance }) => check === "profile" && instance === "dev").production,
    dry.json.target.production,
  ];
}

const all = (value) => [value, value, value];

test("a write on a confidential instance warns while outbound e-mail is on or unknown, and is never refused", async () => {
  for (const [value, expected] of [
    ["true", ON],
    [" TRUE ", ON],
    ["1", UNKNOWN],
    [undefined, UNKNOWN],
    ["false", undefined],
  ]) {
    const env = testEnv();
    writeInstance(env, "dev", { dataClass: "confidential", role: "dev" });
    const { exit, json, runtime } = await run(env, { [PRODUCTION]: "false", [SMTP]: value }, ["--write", "--reason", "fix"], INSERT);
    assert.deepEqual([exit, json.ran, runtime.writes.length], [0, "yes", 1], JSON.stringify(json));
    const mail = mailWarnings(json);
    assert.equal(mail.length, expected ? 1 : 0, `${value}: ${mail}`);
    if (expected) assert.match(mail[0], expected);
    assert.ok(!("smtp" in json) && !("production" in json), "the values themselves are not the run's result");
  }
});

test("the e-mail warning follows the role: dev, test and clone warn, a profile without a role does not", async () => {
  for (const role of ["dev", "test", "clone", undefined]) {
    const env = testEnv();
    writeInstance(env, "dev", { dataClass: "confidential", role });
    const { json } = await run(env, { [PRODUCTION]: "false", [SMTP]: "true" }, ["--write", "--reason", "fix"], INSERT);
    assert.equal(mailWarnings(json).length, role ? 1 : 0, String(role));
  }
  for (const role of ["uat", "staging", "undeclared"]) assert.equal(smtpWriteWarning({ dataClass: "confidential", role }, "true"), undefined, role);
});

test("no e-mail warning on a read, on synthetic or internal, or where the instance refused the run", async () => {
  for (const [dataClass, argv, body, production] of [
    ["confidential", [], "return 1;", "false"],
    ["synthetic", ["--write", "--reason", "fix"], INSERT, "false"],
    ["internal", ["--write", "--reason", "fix"], INSERT, "false"],
    ["confidential", ["--write", "--reason", "fix"], INSERT, "true"],
  ]) {
    const env = testEnv();
    writeInstance(env, "dev", { dataClass, role: "dev" });
    const { json } = await run(env, { [PRODUCTION]: production, [SMTP]: "true" }, argv, body);
    assert.equal(json.ran, production === "true" ? "no" : "yes");
    assert.deepEqual(mailWarnings(json), [], `${dataClass} ${argv}`);
  }
});

test("a write that lost its answer warns too: the CLI did not learn whether e-mail is on", async () => {
  const env = testEnv();
  writeInstance(env, "dev", { dataClass: "confidential", role: "dev" });
  const lost = (runtime) => {
    const answer = scriptsPageAnswer(runtime);
    return (...args) => {
      answer(...args);
      return "<html><body>gone</body></html>";
    };
  };
  const { json } = await run(env, { [PRODUCTION]: "false", [SMTP]: "true" }, ["--write", "--reason", "fix"], INSERT, { page: lost });
  assert.equal(json.ran, "unknown", JSON.stringify(json));
  assert.equal(mailWarnings(json).length, 1);
  assert.match(mailWarnings(json)[0], UNKNOWN);
});

test("a class that the write itself raises counts, also when no class record holds the raise", async () => {
  for (const lost of [false, true]) {
    const env = testEnv();
    writeInstance(env, "dev", { dataClass: "internal", role: "dev" });
    const file = path.join(tempDir("ai4snow-view-"), "q.js");
    const answer = async (live, during, argv) => {
      const page = scriptOutput((m) => [`${m.result}1`, `${m.meta}${JSON.stringify({ capture: {}, production: "false", ...live })}`]);
      const post = (call) => {
        during?.();
        return page(call);
      };
      const { json } = await runCli(["run", file, "-i", "dev", ...argv], { env, fetchImpl: fakeFetch(scriptsBackground(post)).fetchImpl, approve: true });
      assert.equal(json.ran, "yes", JSON.stringify(json));
      return json;
    };
    writeFileSync(file, "return 1;");
    await answer({ instanceName: "dev1" }, undefined, []);
    writeFileSync(file, INSERT);
    const write = ["--write", "--reason", "fix"];
    assert.deepEqual(mailWarnings(await answer({ instanceName: "dev1", smtp: "true" }, undefined, write)), [], "still internal");
    const during = lost ? () => rmSync(classFile(dataDir(env), "dev")) : undefined;
    const json = await answer({ instanceName: "acmeprod", smtp: "true" }, during, write);
    assert.equal(
      json.warnings.some((one) => one.includes("its class record does not hold that")),
      lost,
      JSON.stringify(json.warnings),
    );
    assert.equal(mailWarnings(json).length, 1, `lost ${lost}: ${JSON.stringify(json.warnings)}`);
    assert.match(mailWarnings(json)[0], ON);
  }
});

test("instances, doctor and the dry run's target show what the last run read of the production property", async () => {
  for (const [value, expected] of [
    ["false", "false"],
    ["0", "unknown"],
    [undefined, "unknown"],
    ["true", "true"],
  ]) {
    const env = testEnv();
    writeInstance(env, "dev");
    assert.deepEqual(await shown(env), all("unknown"), "no run yet");
    await run(env, { [PRODUCTION]: value }, [], "return 1;");
    assert.deepEqual(await shown(env), all(expected), String(value));
  }
});

test("the class function reads the flag: an instance that says it is production is confidential in every output", async () => {
  const env = testEnv();
  writeInstance(env, "dev", { dataClass: "synthetic", role: "dev" });
  await run(env, { [PRODUCTION]: "true" }, [], "return 1;");
  const { json } = await runCli(["instances"], { env });
  assert.deepEqual([json.instances[0].dataClass, json.instances[0].production], ["confidential", "true"]);
});

test("a flag the class record keeps shows true over a later false, as the class in force does; one a person confirmed too", () => {
  const home = tempDir("ai4snow-view-");
  const root = knowledgeDir("dev", home);
  mkdirSync(root, { recursive: true });
  saveLive(root, liveRecord(HOST, FIXED_NOW, "b", undefined, "false"));
  assert.equal(productionView(home, "dev", HOST), "false");
  assert.equal(productionView(home, "dev", "other.service-now.com"), "unknown", "another host's record says nothing");
  assert.equal(productionView(home, "dev", ""), "unknown", "a profile without a usable host");
  assert.equal(productionView(home, "dev", HOST, "unknown"), "unknown", "the run's own read over the stored one");
  const record = { v: 1, dataClass: "internal", role: "dev", confirmedAt: new Date(FIXED_NOW).toISOString(), confirmedBy: "add", applied: "internal" };
  for (const kept of [{ production: new Date(FIXED_NOW).toISOString() }, { confirmedProduction: true }]) {
    writeClassRecord(home, "dev", { ...record, ...kept });
    assert.equal(readClassRecord(home, "dev").state, "ok");
    assert.equal(productionView(home, "dev", HOST), "true");
    assert.equal(productionView(home, "dev", HOST, "false"), "true");
  }
  writeFileSync(classFile(home, "dev"), "not json");
  assert.equal(productionView(home, "dev", HOST), "unknown", "a record that cannot be read may hold the flag");
  rmSync(classFile(home, "dev"));
  assert.equal(productionView(home, "dev", HOST, "true"), "true");
});

test("a profile that cannot be used shows production too", async () => {
  const env = testEnv();
  appendFileSync(writeInstance(env, "dev"), "SN_PROTECTED=maybe\n");
  const { json } = await runCli(["instances"], { env });
  assert.ok(json.instances[0].problem);
  assert.equal(json.instances[0].production, "unknown");
});

test("the target of a run, a probe and a discover on a protected instance shows what the answer said, not what was known before", async () => {
  const seed = loadSeed();
  for (const argv of [["run", "-"], ["probe", "--capabilities"], ["discover"]]) {
    for (const production of ["true", "false"]) {
      const env = testEnv();
      appendFileSync(writeInstance(env, "dev", { protected: true }), `SN_TICKET_WAIVER="${WAIVER}"\n`);
      const runtime = createRuntime({ seed: { ...seed, properties: { ...seed.properties, [PRODUCTION]: production } } });
      const { fetchImpl } = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime)));
      // A refused probe's and discover's documents are outside their schemas, as FIX-080's Outcome names.
      const validate = argv[0] === "run" || production === "false";
      const { json } = await runCli([...argv, "-i", "dev", "--allow-protected", "--reason", "the user confirmed"], {
        env,
        stdin: "return 1;",
        fetchImpl,
        now: () => Date.now(),
        validate,
      });
      assert.equal(json.target?.ticketWaiver, WAIVER, JSON.stringify(json).slice(0, 600));
      // Only a run records a "false" (run --raw goes by it): a probe or a discover that ran leaves what was known.
      const expected = production === "false" && argv[0] !== "run" ? "unknown" : production;
      assert.equal(json.target.production, expected, `${argv[0]} ${production}: ${JSON.stringify(json).slice(0, 600)}`);
    }
  }
});
