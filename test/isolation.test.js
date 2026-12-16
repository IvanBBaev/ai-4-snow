// B-307 / KNW-23: two instances whose knowledge differs by one field. Nothing read for one
// instance may show the other's schema, and every answer names the instance it describes.
// The fixtures (test/fixtures/kb-acme-dev, kb-acme-prod) differ only by
// x_acme_wo_order.u_vendor_ref, which exists on acme-dev alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { knowledgeDir, writeKnowledge } from "../build/knowledge/store.js";
import { dataDir, runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";
import { knowledgeFixture } from "./support/knowledge.mjs";
import { tempDir } from "./support/tmp.mjs";

const DEV = { profile: "acme-dev", host: "acme-dev.service-now.com" };
const PROD = { profile: "acme-prod", host: "acme-prod.service-now.com" };
const DEV_ONLY = /u_vendor_ref|Vendor reference/;

function setup() {
  const env = testEnv();
  const builds = {};
  for (const { profile, host } of [DEV, PROD]) {
    writeInstance(env, profile, { host, dataClass: "none" });
    builds[profile] = writeKnowledge(profile, host, knowledgeFixture(profile), 1, dataDir(env)).buildId;
  }
  return { env, builds };
}

// Views whose answer on acme-dev contains the dev-only field, and whose arguments do not name it.
const VIEWS = [
  ["kb", "table", "x_acme_wo_order"],
  ["kb", "table", "x_acme_wo_order", "--all"],
  ["kb", "table", "core_company"],
  ["kb", "page", "tables/x_acme_wo_order"],
  ["kb", "page", "tables/x_acme_wo_order.fields"],
  ["kb", "find", "vendor"],
  ["kb", "find", "vendor", "--kind", "field"],
  ["kb", "search", "vendor"],
  ["kb", "grep", "vendor"],
  ["kb", "grep", "core_company", "--in", "fields,relations"],
];

test("the fixtures differ only by x_acme_wo_order.u_vendor_ref and the instance identity", () => {
  const dev = knowledgeFixture(DEV.profile);
  const prod = knowledgeFixture(PROD.profile);
  const key = (row) => JSON.stringify(row);
  const prodFields = new Set(prod.datasets.fields.map(key));
  assert.deepEqual(
    dev.datasets.fields.filter((row) => !prodFields.has(key(row))).map((row) => `${row[0]}.${row[1]}`),
    ["x_acme_wo_order.u_vendor_ref"],
  );
  assert.equal(prod.datasets.fields.length, dev.datasets.fields.length - 1);
  assert.deepEqual({ ...dev.datasets, fields: [] }, { ...prod.datasets, fields: [] });
  assert.deepEqual([dev.info.instanceName, prod.info.instanceName], [DEV.profile, PROD.profile]);
});

test("kb views of acme-prod never show the dev-only field; the same views of acme-dev do", async () => {
  const { env } = setup();
  for (const argv of VIEWS) {
    const dev = await runCli([...argv, "-i", DEV.profile], { env });
    assert.equal(dev.exit, 0, `${argv.join(" ")} -i acme-dev`);
    assert.match(dev.stdout, DEV_ONLY, `${argv.join(" ")} -i acme-dev shows the field (control)`);
    const prod = await runCli([...argv, "-i", PROD.profile], { env });
    assert.equal(prod.exit, 0, `${argv.join(" ")} -i acme-prod`);
    assert.doesNotMatch(prod.stdout, DEV_ONLY, `${argv.join(" ")} -i acme-prod`);
    assert.ok(!prod.stdout.includes("acme-dev"), `${argv.join(" ")} -i acme-prod names no other instance`);
  }
  const status = await runCli(["kb", "status", "-i", PROD.profile], { env });
  assert.equal(status.exit, 0);
  assert.ok(!status.stdout.includes("acme-dev"));
  assert.equal(status.json.counts.fields + 1, (await runCli(["kb", "status", "-i", DEV.profile], { env })).json.counts.fields);
});

test("asking acme-prod for the dev-only field by name finds nothing", async () => {
  const { env } = setup();
  const field = await runCli(["kb", "field", "x_acme_wo_order.u_vendor_ref", "-i", PROD.profile], { env });
  assert.equal(field.exit, 64);
  assert.equal(field.json.failure, "knowledge");
  assert.match(field.json.message, /field "x_acme_wo_order\.u_vendor_ref" not found in the knowledge of "acme-prod"/);
  assert.equal((await runCli(["kb", "field", "x_acme_wo_order.u_vendor_ref", "-i", DEV.profile], { env })).exit, 0);

  const grep = await runCli(["kb", "grep", "u_vendor_ref|Vendor reference", "-i", PROD.profile], { env });
  assert.equal(grep.exit, 0);
  assert.match(grep.stdout, /— 0 hit\(s\) in \d+ dataset\(s\)/);
  assert.ok(!/^\[[a-z0-9_-]+\] [a-z_]+\.tsv:\d+: /m.test(grep.stdout), "no hit lines");

  const find = await runCli(["kb", "find", "vendor reference", "--kind", "field", "-i", PROD.profile], { env });
  assert.equal(find.exit, 0);
  assert.doesNotMatch(find.stdout, /u_vendor_ref/);
  assert.match((await runCli(["kb", "find", "vendor reference", "--kind", "field", "-i", DEV.profile], { env })).stdout, /u_vendor_ref/);
});

test("every kb output starts with the tag of the instance it describes, whatever the default", async () => {
  const { env, builds } = setup();
  await runCli(["use", DEV.profile], { env });
  for (const target of [DEV, PROD]) {
    const tag = new RegExp(
      `^\\[ai4snow\\] instance=${target.profile} host=${target.host.replace(/\./g, "\\.")} build=${builds[target.profile]} release=xanadu-patch1 stale=no domains=session class=confidential role=undeclared$`,
    );
    for (const argv of [...VIEWS, ["kb", "field", "x_acme_wo_order.u_priority"]]) {
      for (const runEnv of [env, { ...env, AI4SNOW_INSTANCE: target === DEV ? PROD.profile : DEV.profile }]) {
        const { exit, stdout } = await runCli([...argv, "-i", target.profile], { env: runEnv });
        assert.equal(exit, 0, `${argv.join(" ")} -i ${target.profile}`);
        assert.match(stdout.split("\n")[0], tag, `${argv.join(" ")} -i ${target.profile}`);
        assert.equal(stdout.match(/^\[ai4snow\] /gm).length, 1, "exactly one tag line");
        if (argv[1] === "grep") {
          const hits = stdout.split("\n").filter((line) => /^\[[a-z0-9_-]+\] [a-z_]+\.tsv:\d+: /.test(line));
          assert.ok(hits.length > 0 && hits.every((line) => line.startsWith(`[${target.profile}] `)));
        }
      }
    }
    const { json } = await runCli(["kb", "status", "-i", target.profile], { env });
    assert.deepEqual(json.kb, {
      instance: target.profile,
      host: target.host,
      build_id: builds[target.profile],
      release: "xanadu-patch1",
      instanceSource: "flag",
      stale: false,
    });
  }
  // Without -i the default (acme-dev) is read, and the tag says so.
  const implicit = await runCli(["kb", "table", "x_acme_wo_order"], { env });
  assert.match(implicit.stdout.split("\n")[0], /^\[ai4snow\] instance=acme-dev .* source=default domains=session class=confidential role=undeclared$/);
});

test("knowledge copied from acme-dev into acme-prod's folder is refused, not shown", async () => {
  const { env } = setup();
  const prodDir = knowledgeDir(PROD.profile, dataDir(env));
  rmSync(prodDir, { recursive: true, force: true });
  cpSync(knowledgeDir(DEV.profile, dataDir(env)), prodDir, { recursive: true });
  for (const argv of [["kb", "status"], ...VIEWS]) {
    const { exit, json, stdout } = await runCli([...argv, "-i", PROD.profile], { env });
    assert.equal(exit, 64, argv.join(" "));
    assert.equal(json.failure, "config");
    assert.match(
      json.message,
      /knowledge for acme-prod belongs to host acme-dev\.service-now\.com, the profile now points to host acme-prod\.service-now\.com/,
    );
    assert.doesNotMatch(stdout, DEV_ONLY);
  }
});

test("run --kb refuses a build of the other instance before any request", async () => {
  const { env, builds } = setup();
  const script = path.join(tempDir("ai4snow-iso-"), "q.js");
  writeFileSync(script, "return 1;");
  for (const [target, other] of [
    [PROD, DEV],
    [DEV, PROD],
  ]) {
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    const { exit, json } = await runCli(["run", script, "-i", target.profile, "--kb", builds[other.profile]], { env, fetchImpl: instance.fetchImpl });
    assert.equal(exit, 64, `-i ${target.profile} --kb <${other.profile} build>`);
    assert.equal(json.failure, "knowledge");
    assert.match(json.message, new RegExp(`is not a build of instance "${target.profile}"; it is a build of "${other.profile}"\\. Nothing was sent`));
    assert.equal(instance.calls.length, 0);

    const own = await runCli(["run", script, "-i", target.profile, "--kb", builds[target.profile]], {
      env,
      fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl,
    });
    assert.equal(own.exit, 0);
    assert.deepEqual(own.json.kb, { checked: builds[target.profile], current: true, stale: false });
  }
});

test("the analyzer KB preflight warns about x_acme_wo_order.u_vendor_ref on acme-prod, not on acme-dev (B-315)", async () => {
  const { env, builds } = setup();
  await runCli(["use", DEV.profile], { env });
  const script = "var o = new GlideRecord('x_acme_wo_order');\no.addNotNullQuery('u_vendor_ref');\no.setLimit(5);\no.query();\nreturn o.getRowCount();\n";
  const kbFindings = (json) => json.analysis.findings.filter((f) => f.rule.startsWith("KB-"));
  // check and the dry run judge the script against the knowledge of the -i instance, whatever the default.
  for (const argv of [
    ["check", "-"],
    ["run", "-", "--dry-run"],
  ]) {
    const prod = await runCli([...argv, "-i", PROD.profile], { env, stdin: script });
    assert.equal(prod.exit, 0, `${argv.join(" ")} -i acme-prod`);
    assert.deepEqual(prod.json.analysis.knowledge, { build: builds[PROD.profile], stale: false });
    assert.deepEqual(
      kbFindings(prod.json).map((f) => [f.rule, f.action, f.line]),
      [["KB-UNKNOWN-FIELD", "warn", 2]],
    );
    assert.match(kbFindings(prod.json)[0].message, /x_acme_wo_order has no field 'u_vendor_ref'/);
    const dev = await runCli([...argv, "-i", DEV.profile], { env, stdin: script });
    assert.equal(dev.exit, 0, `${argv.join(" ")} -i acme-dev`);
    assert.deepEqual(dev.json.analysis.knowledge, { build: builds[DEV.profile], stale: false });
    assert.deepEqual(kbFindings(dev.json), []);
  }
});
