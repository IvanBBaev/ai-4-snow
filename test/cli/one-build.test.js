// FIX-033: `run` and `check` resolve the knowledge build once. A discover that publishes another
// build while the run is on its way changes nothing the run says of its own, and a build that
// the knowledge rules could not use is a warning that names it, never a silent skip.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { LIVE_FILE, STALE_FILE } from "../../build/knowledge/identity.js";
import { LINEAGE_FILE } from "../../build/knowledge/lineage.js";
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

const SCOPES = [["0123456789abcdef0123456789abcdef", "x_acme_app", "Acme App", "1.0.0", "Acme", "sys_app", "es_latest", "true"]];
const base = JSON.parse(readFileSync(new URL("../analyzer/kb-mini/extracted.json", import.meta.url), "utf8"));
const kb = ({ tag = OLD_TAG, fields = [], domainSeparated = false, domains } = {}) =>
  plausible({
    ...base,
    info: { ...base.info, instanceName: "dev1", instanceId: "id-1", build: tag, domainSeparated },
    ...(domains ? { domainNames: true } : {}),
    datasets: { ...base.datasets, scopes: SCOPES, fields: [...base.datasets.fields, ...fields], ...(domains ? { domains } : {}) },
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
function instance(tag, during = () => {}, session = {}) {
  const fake = fakeFetch(
    scriptsBackground(
      scriptOutput((m) => [`${m.result}1`, `${m.meta}${JSON.stringify({ capture: {}, build: tag, instanceName: "dev1", instanceId: "id-1", ...session })}`]),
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

test("a build published during the run does not change the domain the run names", async () => {
  const domain = "d0000000000000000000000000000002";
  const session = { sessionDomain: domain };
  const ctx = setup(kb({ domainSeparated: true }));
  const apart = await run(
    ctx,
    instance(OLD_TAG, () => ctx.write(kb({ tag: NEW_TAG }), FIXED_NOW), session),
  );
  assert.equal(apart.json.domain?.sysId, domain, "the run's own build is domain separated");
  const plain = setup();
  const { json } = await run(
    plain,
    instance(OLD_TAG, () => plain.write(kb({ tag: NEW_TAG, domainSeparated: true }), FIXED_NOW), session),
  );
  assert.equal(json.domain, undefined, "only the build published meanwhile is");
});

test("run --kb: a build published during the run changes neither the checked build's verdict nor its stale", async () => {
  const ctx = setup();
  const fake = instance(OLD_TAG, () => ctx.write(kb({ tag: NEW_TAG, fields: [FRESH] }), FIXED_NOW));
  const { json } = await run(ctx, fake, "--kb", ctx.build);
  assert.deepEqual(json.analysis.knowledge, { build: ctx.build, stale: false });
  assert.deepEqual(json.kb, { checked: ctx.build, current: true, stale: false });
});

const WRITE =
  "var gr = new GlideRecord('incident');\ngr.addQuery('state', '99');\ngr.setLimit(1);\ngr.query();\nwhile (gr.next()) {\n  gr.setValue('u_fresh', 'x');\n  gr.update();\n}\n";
const REASON = ["--write", "--reason", "test"];
const said = (ctx, file, effect) =>
  `knowledge build ${ctx.build} of instance "dev" is not whole (no ${file}.tsv): ${effect}. Ask the user whether to rebuild it: ai-4-snow discover -i dev`;
const SKIPPED = "the checks that need it were skipped";
const PARTLY = `${SKIPPED} for a script that reads; a write may be refused for a table that exists`;
const damaged = (file, extracted) => {
  const ctx = setup(extracted);
  rmSync(path.join(ctx.dir(ctx.build), `${file}.tsv`));
  return ctx;
};
const judge = (ctx, script, ...args) => runCli(["check", "-", "-i", "dev", ...args], { env: ctx.env, stdin: script });

for (const [file, effect, read, write] of [
  // What each build still finds: in READ, the unknown field u_fresh; in WRITE, it and the choice 99 of state.
  ["tables", PARTLY, [], ["KB-UNKNOWN-TABLE"]],
  ["fields", SKIPPED, [], []],
  ["choices", SKIPPED, ["KB-UNKNOWN-FIELD"], ["KB-UNKNOWN-FIELD"]],
  ["scopes", SKIPPED, ["KB-UNKNOWN-FIELD"], ["KB-CHOICE-VALUE", "KB-UNKNOWN-FIELD"]],
]) {
  test(`a build without ${file}.tsv: check, run and the dry run name it, and only the checks that need it are skipped`, async () => {
    const ctx = damaged(file);
    const warning = said(ctx, file, effect);
    const kbRules = (json) => [...new Set(json.analysis.findings.map((f) => f.rule).filter((rule) => rule.startsWith("KB-")))].sort();
    const checked = await check(ctx);
    assert.equal(checked.exit, 0);
    assertSchema(checked.json, 0);
    assert.deepEqual(checked.json.warnings, [warning]);
    assert.deepEqual(kbRules(checked.json), read);
    assert.equal(checked.json.analysis.knowledge.build, ctx.build);
    assert.deepEqual((await run(ctx, instance(OLD_TAG), "--dry-run")).json.warnings, [warning]);
    const ran = (await run(ctx, instance(OLD_TAG))).json;
    assert.deepEqual(ran.warnings, [warning]);
    assert.deepEqual(ran.kb, { build_id: ctx.build, stale: false });
    // A write is judged by all that is left, with --write or as the analyzer finds it.
    for (const args of [[], REASON]) {
      const judged = await judge(ctx, WRITE, "--all", ...args);
      assert.deepEqual(judged.json.warnings, [warning]);
      assert.deepEqual(kbRules(judged.json), write, args.join(" "));
    }
    const sent = await runCli(["run", "-", "-i", "dev", "--dry-run", ...REASON], { env: ctx.env, stdin: WRITE });
    assert.equal(sent.exit, write.length ? 3 : 0, "an unknown name refuses the write, as on a whole build");
  });
}

test("a build without script_includes.tsv is named, and its names are unknown, not missing", async () => {
  const ctx = damaged("script_includes", knowledgeFixture("acme-dev"));
  const { json } = await judge(ctx, "var h = new x_acme_app.Helper();\nreturn h.run();\n");
  assert.deepEqual(json.warnings, [said(ctx, "script_includes", SKIPPED)]);
  assert.equal(json.analysis.knowledge.build, ctx.build);
});

test("a build without tables.tsv: a script that only reads is still refused for its table with --write, as any write", async () => {
  const ctx = damaged("tables");
  assert.deepEqual(rules((await judge(ctx, READ)).json), []);
  const { exit, json } = await judge(ctx, READ, ...REASON);
  assert.equal(exit, 3);
  assert.deepEqual(rules(json), ["KB-UNKNOWN-TABLE"]);
});

test("a build without tables.tsv: a name that no table can have still blocks a script that reads", async () => {
  const ctx = damaged("tables");
  const { exit, json } = await judge(ctx, "var gr = new GlideRecord('Incident Task');\ngr.setLimit(1);\ngr.query();\nreturn gr.next();\n");
  assert.equal(exit, 3);
  assert.deepEqual(rules(json), ["KB-UNKNOWN-TABLE"]);
});

test("check --scope: an unknown scope is refused, also without tables.tsv; without scopes.tsv none is called unknown", async () => {
  for (const [file, exit] of [
    [undefined, 64],
    ["tables", 64],
    ["scopes", 0],
  ]) {
    const ctx = file ? damaged(file) : setup();
    const checked = await judge(ctx, "return 1;\n", "--scope", "x_acme_nowhere");
    assert.equal(checked.exit, exit, file);
    if (exit === 64) assert.match(checked.stderr + JSON.stringify(checked.json ?? ""), /x_acme_nowhere is not in the knowledge/);
    else assert.deepEqual(checked.json.warnings, [said(ctx, file, SKIPPED)]);
  }
});

test("the build current.txt names lost its meta.json or its folder: check says which, and names the older build it took", async () => {
  for (const [lose, why] of [
    [(dir) => rmSync(path.join(dir, "meta.json")), "has no meta.json"],
    [(dir) => rmSync(dir, { recursive: true }), "is gone"],
  ]) {
    const ctx = setup();
    const current = ctx.write(kb({ fields: [FRESH] }), FIXED_NOW);
    lose(ctx.dir(current));
    const lost = `knowledge build ${current} of instance "dev" ${why}: the newest complete build, ${ctx.build}, was taken in its place. Ask the user whether to rebuild it: ai-4-snow discover -i dev`;
    const { json } = await check(ctx);
    assertSchema(json, 0);
    assert.deepEqual(json.warnings, [lost]);
    assert.equal(json.analysis.knowledge.build, ctx.build);
    // The older build is not whole either: both are named.
    rmSync(path.join(ctx.dir(ctx.build), "choices.tsv"));
    assert.deepEqual((await check(ctx)).json.warnings, [lost, said(ctx, "choices", SKIPPED)]);
  }
});

test("the only build without meta.json, or with one that does not read or is of another format: check says that nothing was checked against it", async () => {
  const UNUSABLE = "cannot be used (its meta.json does not read, or another version of ai-4-snow wrote it)";
  for (const [damage, why] of [
    [(file) => rmSync(file), "has no meta.json"],
    [(file) => writeFileSync(file, "{"), UNUSABLE],
    [(file) => writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), format: 99 })), UNUSABLE],
  ]) {
    const ctx = setup();
    damage(path.join(ctx.dir(ctx.build), "meta.json"));
    const { exit, json } = await check(ctx);
    assert.equal(exit, 0);
    assert.equal(json.warnings?.length, 1, why);
    assert.ok(json.warnings[0].startsWith(`knowledge build ${ctx.build} of instance "dev" ${why}: the script was not checked`), json.warnings[0]);
    assert.equal(json.analysis.knowledge, undefined);
  }
});

test("run --kb on a replaced build whose meta.json does not read goes by its line in builds.jsonl; without the line it exits 64 (B-330)", async () => {
  const ctx = setup();
  const current = ctx.write(kb({ tag: NEW_TAG }), FIXED_NOW);
  writeFileSync(path.join(ctx.dir(ctx.build), "meta.json"), "{");
  const { exit, json } = await run(ctx, instance(OLD_TAG), "--kb", ctx.build);
  assert.equal(exit, 0);
  assertSchema(json, 0);
  assert.equal(json.knowledge, undefined);
  // The two builds hold the same rows; the run is judged against the current one, which the instance's tag contradicts.
  const { stale, ...checked } = json.kb;
  assert.deepEqual([checked, stale.reason], [{ checked: ctx.build, current: false, build_id: current, changed: false }, "build"]);
  assert.match(json.warnings[0], new RegExp(`^knowledge build ${ctx.build} is no longer the current one .* ${current}, which holds the same rows`));
  assert.equal(JSON.parse(readFileSync(path.join(ctx.root, LIVE_FILE), "utf8")).build, OLD_TAG);
  assert.match(readFileSync(path.join(ctx.root, STALE_FILE), "utf8"), new RegExp(`build=${current} stale=build`));

  rmSync(path.join(ctx.root, LINEAGE_FILE));
  const fake = instance(OLD_TAG);
  const unproven = await run(ctx, fake, "--kb", ctx.build);
  assert.equal(unproven.exit, 64);
  assert.match(unproven.json.message, new RegExp(`^knowledge build ${ctx.build} is not shown to be of the instance`));
});

test("the approval's input carries the warnings of the knowledge, for check and for run", async () => {
  const ctx = damaged("choices");
  for (const args of [["check"], ["run", "--dry-run"]]) {
    const seen = [];
    await runCli([args[0], "-", "-i", "dev", ...args.slice(1)], { env: ctx.env, stdin: READ, seams: { observeApproval: (input) => seen.push(input) } });
    assert.deepEqual(
      seen.map((input) => input.warnings),
      [[said(ctx, "choices", SKIPPED)]],
      args[0],
    );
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
