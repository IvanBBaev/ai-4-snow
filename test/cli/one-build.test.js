// FIX-033: `run` and `check` resolve the knowledge build once. A discover that publishes another
// build while the run is on its way changes nothing the run says of its own, and a build that
// the knowledge rules could not use is a warning that names it, never a silent skip.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { LIVE_FILE, STALE_FILE } from "../../build/knowledge/identity.js";
import { BUILDS_DIR, CURRENT_FILE, knowledgeDir, writeKnowledge } from "../../build/knowledge/store.js";
import { assertSchema } from "../support/schema.mjs";
import { dataDir, FIXED_NOW, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptOutput, scriptsBackground } from "../support/fake-fetch.mjs";
import { knowledgeFixture, plausible } from "../support/knowledge.mjs";

const DAY = 86_400_000;
const OLD_TAG = "glide-xanadu-07-02-2024__patch1-09-25-2024";
const NEW_TAG = "glide-yokohama-12-18-2024__patch2-03-01-2025";
const HOST = "dev1.service-now.com";
const READ = "var gr = new GlideRecord('incident');\ngr.addQuery('u_fresh', 'x');\ngr.setLimit(1);\ngr.query();\nreturn gr.getRowCount();\n";

const base = JSON.parse(readFileSync(new URL("../analyzer/kb-mini/extracted.json", import.meta.url), "utf8"));
const kb = ({ tag = OLD_TAG, fields = [], domainSeparated = false, domains } = {}) =>
  plausible({
    ...base,
    info: { ...base.info, instanceName: "dev1", instanceId: "id-1", build: tag, domainSeparated },
    ...(domains ? { domainNames: true } : {}),
    datasets: { ...base.datasets, fields: [...base.datasets.fields, ...fields], ...(domains ? { domains } : {}) },
  });
const FRESH = ["incident", "u_fresh", "Fresh", "string", "", "40", "0", "0", "1", "0", "global"];

function setup(extracted = kb()) {
  const env = testEnv();
  writeInstance(env, "dev");
  const home = dataDir(env);
  const write = (what, at, host = HOST) => writeKnowledge("dev", host, what, 1, home, { now: () => new Date(at) }).buildId;
  const build = write(extracted, FIXED_NOW - DAY);
  const root = knowledgeDir("dev", home);
  return { env, write, build, root, dir: (id) => path.join(root, BUILDS_DIR, id) };
}

/** An instance on `tag`; `during` runs once, when the first request of the run arrives. */
function instance(tag, during = () => {}) {
  const fake = fakeFetch(
    scriptsBackground(
      scriptOutput((m) => [`${m.result}1`, `${m.meta}${JSON.stringify({ capture: {}, build: tag, instanceName: "dev1", instanceId: "id-1" })}`]),
    ),
  );
  let done = false;
  return {
    ...fake,
    fetchImpl: (...args) => {
      if (!done) {
        done = true;
        during();
      }
      return fake.fetchImpl(...args);
    },
  };
}

const run = (ctx, fake, ...args) => runCli(["run", "-", "-i", "dev", ...args], { env: ctx.env, stdin: READ, fetchImpl: fake.fetchImpl });
const check = (ctx, ...args) => runCli(["check", "-", "-i", "dev", ...args], { env: ctx.env, stdin: READ });
const rules = (json) => json.analysis.findings.map((f) => f.rule).filter((rule) => rule.startsWith("KB-UNKNOWN"));

test("a build published during the run: the verdict, kb.build_id, stale and the warnings describe the build the run started with", async () => {
  const ctx = setup();
  let published;
  const fake = instance(NEW_TAG, () => (published = ctx.write(kb({ tag: NEW_TAG, fields: [FRESH], domainSeparated: true }), FIXED_NOW)));
  const { exit, json } = await run(ctx, fake);
  assert.equal(exit, 0);
  assert.notEqual(published, ctx.build);
  assert.equal(readFileSync(path.join(ctx.root, CURRENT_FILE), "utf8").trim(), published);
  // u_fresh is a field of the new build only.
  assert.deepEqual(rules(json), ["KB-UNKNOWN-FIELD"]);
  assert.deepEqual(json.analysis.knowledge, { build: ctx.build, stale: false });
  assert.equal(json.kb.build_id, ctx.build);
  assert.equal(json.kb.stale.reason, "build");
  assert.ok(!(json.warnings ?? []).some((line) => line.includes("domain separated")), "the new build's domain separation is not this run's");
  // STALE.md is about the build on disk, which this instance does not contradict; live.json is the instance's.
  assert.equal(existsSync(path.join(ctx.root, STALE_FILE)), false);
  assert.equal(JSON.parse(readFileSync(path.join(ctx.root, LIVE_FILE), "utf8")).build, NEW_TAG);
});

test("a build published during the run that the instance contradicts gets its own STALE.md; the run's kb stays about its build", async () => {
  const ctx = setup();
  let published;
  const fake = instance(OLD_TAG, () => (published = ctx.write(kb({ tag: NEW_TAG }), FIXED_NOW)));
  const { json } = await run(ctx, fake);
  assert.deepEqual(json.kb, { build_id: ctx.build, stale: false });
  assert.match(readFileSync(path.join(ctx.root, STALE_FILE), "utf8"), new RegExp(`build=${published} stale=build`));
});

test("a first build published during the run is not the run's: its knowledge was missing", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const fake = instance(OLD_TAG, () => writeKnowledge("dev", HOST, kb(), 1, dataDir(env), { now: () => new Date(FIXED_NOW) }));
  const { json } = await run({ env }, fake);
  assert.equal(json.knowledge.status, "missing");
  assert.equal(json.kb, undefined);
  assert.equal(json.warnings, undefined);
});

test("run --kb: a build published during the run changes neither the checked build's verdict nor its stale", async () => {
  const ctx = setup();
  const fake = instance(OLD_TAG, () => ctx.write(kb({ tag: NEW_TAG, fields: [FRESH] }), FIXED_NOW));
  const { json } = await run(ctx, fake, "--kb", ctx.build);
  assert.deepEqual(json.analysis.knowledge, { build: ctx.build, stale: false });
  assert.deepEqual(json.kb, { checked: ctx.build, current: true, stale: false });
});

for (const file of ["tables", "fields", "choices"]) {
  test(`a build without ${file}.tsv: check, run and the dry run name it in a warning and judge without its rules`, async () => {
    const ctx = setup(kb({ fields: [FRESH] }));
    rmSync(path.join(ctx.dir(ctx.build), `${file}.tsv`));
    const said = `knowledge build ${ctx.build} of instance "dev" is partly deleted or damaged (no ${file}.tsv): the script was not checked against the instance's knowledge. Ask the user whether to rebuild it: ai-4-snow discover -i dev`;
    const checked = await check(ctx);
    assert.equal(checked.exit, 0);
    assertSchema(checked.json, 0);
    assert.deepEqual(checked.json.warnings, [said]);
    assert.equal(checked.json.analysis.knowledge, undefined);
    assert.deepEqual(rules(checked.json), [], "no rule takes the missing rows for missing names");
    assert.deepEqual((await run(ctx, instance(OLD_TAG), "--dry-run")).json.warnings, [said]);
    const ran = (await run(ctx, instance(OLD_TAG))).json;
    assert.deepEqual(ran.warnings, [said]);
    assert.deepEqual(ran.kb, { build_id: ctx.build, stale: false });
  });
}

test("the current build without meta.json: check names it, and the older build it used instead", async () => {
  const ctx = setup();
  const current = ctx.write(kb({ fields: [FRESH] }), FIXED_NOW);
  rmSync(path.join(ctx.dir(current), "meta.json"));
  const { json } = await check(ctx);
  assertSchema(json, 0);
  assert.equal(json.warnings.length, 1);
  assert.ok(
    json.warnings[0].startsWith(
      `knowledge build ${current} of instance "dev" is partly deleted or damaged (no meta.json): build ${ctx.build} was used in its place.`,
    ),
  );
  assert.equal(json.analysis.knowledge.build, ctx.build);
});

test("the only build without meta.json, or with one that does not read: check names it and says that nothing was checked against it", async () => {
  for (const [damage, gone] of [
    [(file) => rmSync(file), "no meta.json"],
    [(file) => writeFileSync(file, "{"), "its meta.json is missing or not usable"],
  ]) {
    const ctx = setup();
    damage(path.join(ctx.dir(ctx.build), "meta.json"));
    const { exit, json } = await check(ctx);
    assert.equal(exit, 0);
    assert.deepEqual(json.warnings?.length, 1, gone);
    assert.ok(json.warnings[0].includes(`${ctx.build} of instance "dev" is partly deleted or damaged (${gone}): the script was not checked`), json.warnings[0]);
  }
});

test("check says why a whole build was not used: another host, or an instance it no longer matches", async () => {
  const other = setup();
  const moved = other.write(kb(), FIXED_NOW, "dev2.service-now.com");
  assert.match(
    (await check(other)).json.warnings[0],
    new RegExp(`^knowledge build ${moved} .* describes another host than the profile points at: the script was not checked`),
  );
  const clone = setup();
  writeFileSync(
    path.join(clone.root, LIVE_FILE),
    JSON.stringify({ format: 1, at: new Date(FIXED_NOW).toISOString(), host: HOST, build: OLD_TAG, instanceName: "dev1", instanceId: "id-2" }),
  );
  assert.match((await check(clone)).json.warnings[0], new RegExp(`^knowledge build ${clone.build} .* no longer matches the instance`));
});

test("no warning without a build, with a whole one, or for another build's leftovers; check writes nothing", async () => {
  const none = testEnv();
  writeInstance(none, "dev");
  assert.equal((await check({ env: none })).json.warnings, undefined);
  const ctx = setup(knowledgeFixture("acme-dev"));
  const files = () => readdirSync(ctx.root, { recursive: true }).map(String).sort();
  // A build whose deletion began, beside the current one (prune).
  mkdirSync(ctx.dir("20200101T000000Z-abcdef"));
  const before = files();
  assert.equal((await check(ctx)).json.warnings, undefined);
  assert.deepEqual(files(), before);
});
