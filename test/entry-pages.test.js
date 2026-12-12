// Entry pages (src/knowledge/pages/{overview,scope,domain,glossary,entry}.ts, reviews/08 §3.3,
// §3.5, §3.9, §3.10, §7.3, KNW-10): INDEX, overview, domain packs, scope pages with the global
// namespace on one page (N9), glossary shards with shared labels flagged, and the core set.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { estimateTokens, pageContext, parsePage, readManifest, TOKEN_BUDGETS } from "../build/knowledge/pages/core.js";
import { carryPages } from "../build/knowledge/pages/cache.js";
import { buildCoreSet, renderEntryPages, withEntryModel } from "../build/knowledge/pages/entry.js";
import { DOMAIN_PACKS, validatePacks } from "../build/knowledge/pages/entry-model.js";
import { currentBuild, readIdentity, readMeta, writeKnowledge } from "../build/knowledge/store.js";
import { writeSnapshot } from "../scripts/gen-snapshot.mjs";
import { dataDir, runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { plausible } from "./support/knowledge.mjs";
import { tempDir } from "./support/tmp.mjs";

const NAME = "acme-dev";
const HOST = "acme-dev.service-now.com";
const APP_ONE = "0123456789ab0123456789ab01234567";
const APP_TWO = "fedcba9876543210fedcba9876543210";
const EMAIL = /[\w.+-]+@[\w-]+\.[a-z]{2,}/i;

const table = (sysId, name, label, parent = "", scope = "global") => [sysId, name, label, parent, scope, "1"];
const field = (tableName, name, label, type = "string", reference = "", scope = "global") => [
  tableName,
  name,
  label,
  type,
  reference,
  "40",
  "0",
  "0",
  "1",
  "0",
  scope,
];

function extracted() {
  const inventory = Array.from({ length: 45 }, (_, i) => table(`t_inv${i}`, `x_acme_inv_t${String(i).padStart(2, "0")}`, `Inventory ${i}`, "", "s_inv"));
  return plausible({
    info: {
      instanceName: "acme-dev",
      build: "glide-xanadu-07-02-2024__patch1-09-25-2024",
      war: "",
      timeZone: "UTC",
      dateFormat: "yyyy-MM-dd",
      timeFormat: "",
      discoveredBy: "someone@example.com",
    },
    warnings: [],
    datasets: {
      scopes: [
        ["global", "global", "Global", "", "", "sys_scope", "helsinki_es5", "1"],
        [APP_ONE, "global", "Global App One", "1.0", "ServiceNow", "sys_app", "helsinki_es5", "1"],
        [APP_TWO, "global", "Global App Two", "2.1", "Acme", "sys_app", "helsinki_es5", "1"],
        ["s_wo", "x_acme_wo", "Work Orders", "1.0.0", "Acme", "sys_app", "es_latest", "1"],
        ["s_inv", "x_acme_inv", "Inventory", "1.2.0", "Acme", "sys_app", "helsinki_es5", "1"],
        ["s_itsm", "sn_itsm_ext", "ITSM extension", "1.0", "ServiceNow", "sys_store_app", "es_latest", "1"],
      ],
      tables: [
        table("t_task", "task", "Task"),
        table("t_inc", "incident", "Incident", "t_task"),
        table("t_wm", "wm_order", "Work Order", "t_task"),
        table("t_wo", "x_acme_wo_order", "Work Order", "t_task", "s_wo"),
        table("t_user", "sys_user", "User"),
        ...inventory,
      ],
      fields: [
        field("task", "state", "State", "integer"),
        field("incident", "caller_id", "Caller", "reference", "sys_user"),
        field("incident", "u_caller", "Caller"),
        field("x_acme_wo_order", "asset", "Asset", "reference", "x_acme_inv_t00", "s_wo"),
        field("x_acme_wo_order", "number", "Number", "string", "", "s_wo"),
        ...inventory.map((t) => field(t[1], "name", "Name", "string", "", "s_inv")),
      ],
      choices: [
        ["task", "state", "1", "New", "1"],
        ["task", "state", "2", "Done", "2"],
      ],
      script_includes: [["si1", "x_acme_wo.OrderAjax", "1", "1", "public", "s_wo", "OrderAjax", ""]],
      rest_apis: [["api1", "Orders", "/api/x_acme_wo/v1/orders", "1", "s_wo"]],
    },
  });
}

function setup() {
  const env = testEnv();
  writeInstance(env, NAME, { host: HOST });
  writeKnowledge(NAME, HOST, extracted(), 1, dataDir(env));
  return env;
}

const kb = (env, ...argv) => runCli(["kb", ...argv, "-i", NAME], { env });
const pageFile = (pages, id) => readFileSync(path.join(pages, `${id}.md`), "utf8");

test("kb page serves the entry pages, rendered together on first use and read from the cache after", async () => {
  const env = setup();
  const pages = (await kb(env, "path")).json.pages;
  const index = await kb(env, "page", "index");
  assert.equal(index.exit, 0);
  assert.match(index.stdout, /^\[ai4snow\] instance=acme-dev /);
  assert.match(index.stdout, /# Knowledge of acme-dev — start here/);
  const ids = Object.keys(readManifest(pages).pages);
  for (const id of [
    "index",
    "overview",
    "domains/index",
    "domains/itsm",
    "domains/people",
    "domains/vendor-x_acme",
    "domains/global-custom",
    "scopes/index",
    "scopes/index-custom",
    "scopes/index-servicenow",
    "scopes/global",
    "scopes/x_acme_wo",
    "scopes/x_acme_inv",
    "scopes/x_acme_inv.tables",
    "scopes/sn_itsm_ext",
    "glossary/index",
    "glossary/itsm",
    "glossary/x_acme_wo",
    "glossary/x_acme_inv",
  ]) {
    assert.ok(ids.includes(id), id);
  }
  assert.ok(!ids.some((id) => id.startsWith("domains/cmdb") || id.startsWith("domains/hr")), "a pack without its tables has no page");
  assert.ok(!ids.includes("glossary/sn_itsm_ext"), "ServiceNow applications have no glossary shard");

  // INDEX v2 (§3.10): within 1.2k tokens and without an e-mail address.
  const text = pageFile(pages, "index");
  assert.ok(estimateTokens(text) <= 1200, `${estimateTokens(text)} tokens`);
  assert.doesNotMatch(text, EMAIL);
  assert.doesNotMatch(pageFile(pages, "overview"), EMAIL);
  assert.match(text, /\| scopes\/index-custom \| the 2 custom applications \|/);

  const overview = await kb(env, "page", "overview.md");
  assert.equal(overview.exit, 0);
  const build = path.dirname(pages);
  for (const file of ["tables.tsv", "fields.tsv", "scopes.tsv"]) rmSync(path.join(build, file));
  assert.equal((await kb(env, "page", "overview")).stdout, overview.stdout, "served from the cache");

  const missing = await kb(env, "page", "scopes/x_nope");
  assert.deepEqual([missing.exit, missing.json.failure], [64, "knowledge"]);
  const part = await kb(env, "page", "overview", "--part", "fields");
  assert.deepEqual([part.exit, part.json.failure], [64, "usage"]);
});

test("N9: scopes/global covers every sys_scope row with scope global; global applications are keyed by slug--sysid12", async () => {
  const env = setup();
  const global = await kb(env, "page", "scopes/global");
  assert.equal(global.exit, 0);
  assert.match(global.stdout, /\| sys_scope rows \| 3: global and 2 global applications \(scope = global\) \|/);
  assert.match(global.stdout, /### global-app-one--0123456789ab\nName Global App One · version 1\.0 · vendor ServiceNow/);
  assert.match(global.stdout, /### global-app-two--fedcba987654\n/);
  const index = (await kb(env, "page", "scopes/index")).stdout;
  assert.match(index, /\| global namespace \| 1 \(\+2 global applications\) \|/);
  assert.match(index, /\| custom \(vendor other than ServiceNow\) \| 2 \| 46 \|/);
  const servicenow = (await kb(env, "page", "scopes/index-servicenow")).stdout;
  assert.match(servicenow, /\| sn_itsm_ext \| ITSM extension \| 1\.0 \| 0 \| scopes\/sn_itsm_ext \|/);
  assert.doesNotMatch(servicenow, /\| global \|/);
});

test("glossaries flag labels that several tables share across the instance, or several fields share on one table", async () => {
  const env = setup();
  const itsm = (await kb(env, "page", "glossary/itsm")).stdout;
  assert.match(itsm, /\| Work Order \| wm_order \| table \| extends task — \*\*label shared with x_acme_wo_order\*\* \|/);
  assert.match(itsm, /\| Work Order \| x_acme_wo_order \| table \| extends task — \*\*label shared with wm_order\*\* \|/);
  assert.match(itsm, /\| Caller \| incident\.caller_id \| field \| →sys_user — \*\*same label as u_caller\*\* \|/);
  assert.match(itsm, /\| Incident \| incident \| table \| extends task \|/);
  const app = (await kb(env, "page", "glossary/x_acme_wo")).stdout;
  assert.match(app, /\*\*label shared with wm_order\*\*/);
  const index = (await kb(env, "page", "glossary/index")).stdout;
  assert.match(index, /\| itsm \| domain \| \d+ \| 4 \| glossary\/itsm \|/);
});

test("scope pages: facts, dependencies, entry points; over 40 tables continue in <scope>.tables", async () => {
  const env = setup();
  const wo = (await kb(env, "page", "scopes/x_acme_wo")).stdout;
  assert.match(wo, /# x_acme_wo — Work Orders/);
  assert.match(wo, /\| js_level \| es_latest: the application's own scripts may use ES2021\+; `run` scripts stay ES5/);
  assert.match(wo, /\| Tables \| 1 own · extends task \(1\) \|/);
  assert.match(wo, /\| Depends on scopes \| x_acme_inv \(via references\) · referenced by: none \|/);
  assert.match(wo, /\| x_acme_wo_order \| Work Order \| task \| 2 \| x_acme_inv_t00 \| state\[2\] \|/);
  assert.match(wo, /Edges inside the application: none|No references between/);
  assert.match(wo, /REST: \/api\/x_acme_wo\/v1\/orders\nClient-callable script includes: x_acme_wo\.OrderAjax/);
  const inv = (await kb(env, "page", "scopes/x_acme_inv")).stdout;
  assert.equal((inv.match(/^\| x_acme_inv_t\d\d \|/gm) ?? []).length, 40);
  assert.match(inv, /\+5 more rows: ai-4-snow kb page scopes\/x_acme_inv\.tables\n/);
  const part = await kb(env, "page", "scopes/x_acme_inv.tables");
  assert.equal(part.exit, 0);
  assert.equal((part.stdout.match(/^\| x_acme_inv_t4[0-4] \|/gm) ?? []).length, 5);
});

test("domain packs: the shipped packs are valid; a pack appears when its tables exist; vendor and global-custom domains are derived", () => {
  assert.ok(DOMAIN_PACKS.some((p) => p.id === "itsm" && p.roots.includes("task")));
  for (const bad of [
    [{ id: "index", title: "x", roots: [], core: [], scopes: [], depth: 0 }],
    [{ id: "a-b", title: "x", roots: [], core: [], scopes: [], depth: 0 }],
    [{ id: "a", title: "x", roots: [], core: [1], scopes: [], depth: 0 }],
    [{ id: "a", title: "x", roots: [], core: [], scopes: [], depth: 9 }],
  ]) {
    assert.throws(() => validatePacks(bad), /domain packs/);
  }
  const home = tempDir("ai4snow-entry-");
  writeKnowledge(NAME, HOST, extracted(), 1, home);
  const build = currentBuild(NAME, home);
  const meta = readMeta(NAME, home, build);
  const model = withEntryModel({ instance: NAME, home, build }, meta, (m) => m);
  assert.deepEqual(
    model.domains.map((d) => d.id),
    ["itsm", "people", "vendor-x_acme", "global-custom"],
  );
  const itsm = model.domains[0];
  assert.deepEqual(itsm.core, ["task", "incident"]);
  assert.deepEqual(itsm.tables, ["incident", "task", "wm_order", "x_acme_wo_order"]);
  assert.deepEqual(model.domains[2].scopes, ["x_acme_inv", "x_acme_wo"]);
  assert.deepEqual(model.domains[3].customised, [{ table: "incident", fields: 1 }]);
});

test("kb pages build: the entry pages and the domain packs' core cards; a second build rewrites nothing", async () => {
  const env = setup();
  const first = await kb(env, "pages", "build");
  assert.equal(first.exit, 0);
  assert.deepEqual([first.json.set, first.json.tables, first.json.rendered], ["core", 3, 3]);
  assert.ok(first.json.entryPages.pages > 15);
  assert.equal(first.json.entryPages.rendered, first.json.entryPages.pages);
  const ids = Object.keys(readManifest(first.json.dir).pages);
  for (const id of ["tables/task", "tables/incident", "tables/sys_user", "index"]) assert.ok(ids.includes(id), id);
  assert.ok(!ids.includes("tables/x_acme_wo_order"), "custom applications' cards stay lazy");
  const again = await kb(env, "pages", "build");
  assert.deepEqual(
    [again.json.rendered, again.json.cached, again.json.entryPages.rendered, again.json.entryPages.cached],
    [0, 3, 0, first.json.entryPages.pages],
  );
});

test("a new build does not carry entry pages forward (their inputs are not tracked); kb page renders them again", async () => {
  const env = setup();
  const home = dataDir(env);
  await kb(env, "pages", "build");
  const source = (build) => ({ instance: NAME, home, build, context: pageContext(readMeta(NAME, home, build), readIdentity(NAME, home, build)) });
  const previous = source(currentBuild(NAME, home));
  writeKnowledge(NAME, HOST, extracted(), 1, home);
  const next = source(currentBuild(NAME, home));
  assert.notEqual(next.build.id, previous.build.id);
  const carried = carryPages(previous, next);
  assert.ok(carried.dropped.includes("index") && carried.dropped.includes("scopes/global"));
  assert.ok(carried.copied.includes("tables/task"));
  assert.ok(!Object.keys(readManifest(path.join(next.build.dir, "pages")).pages).some((id) => !id.startsWith("tables/")));
  const index = await kb(env, "page", "index");
  assert.equal(index.exit, 0);
  assert.match(index.stdout, new RegExp(`build=${next.build.id} `));
});

test("an entry page over its hard cap is cut at its soft target with a note; the other pages still render", async () => {
  const env = testEnv();
  writeInstance(env, NAME, { host: HOST });
  const hidden = "\u200b".repeat(200);
  const knowledge = extracted();
  for (let i = 0; i < 15; i++) knowledge.datasets.scopes.push([`s_odd${i}`, `x_odd_app${i}`, hidden, hidden, "Odd", "sys_app", hidden, "1"]);
  writeKnowledge(NAME, HOST, knowledge, 1, dataDir(env));
  const built = await kb(env, "pages", "build");
  assert.equal(built.exit, 0);
  assert.equal(built.json.entryPages.oversized, 1);
  const overview = await kb(env, "page", "overview");
  assert.equal(overview.exit, 0);
  assert.match(overview.stdout, /This page was cut at its token cap\./);
  assert.equal((await kb(env, "page", "index")).exit, 0);
});

// The KNW-10 budget (30 s on the TSV path) is measured by `npm run bench`; here, among test files
// running in parallel on shared CI runners, only an order-of-magnitude regression fails.
test("the core set of the B-309 snapshot builds well within budget, inside every token cap, byte for byte twice", () => {
  const home = tempDir("ai4snow-entry-syn-");
  const { instance } = writeSnapshot({ seed: 1, scale: 1, home, instance: "syn" });
  const build = currentBuild(instance, home);
  const meta = readMeta(instance, home, build);
  const source = { instance, home, build, context: pageContext(meta, readIdentity(instance, home, build)) };
  const started = performance.now();
  const built = buildCoreSet(source, meta, "core");
  const ms = performance.now() - started;
  assert.ok(ms <= 120_000, `${Math.round(ms)} ms (budget 30 s, checked by npm run bench)`);
  assert.ok(built.tables > 10 && built.entryPages.pages > 100, JSON.stringify(built));
  const render = () => withEntryModel(source, meta, (model) => renderEntryPages(source.context, model));
  const pages = render();
  assert.deepEqual(
    render().map((p) => p.text),
    pages.map((p) => p.text),
  );
  for (const page of pages) {
    const type = parsePage(page.text).fields.page_type;
    assert.ok(page.tokens <= TOKEN_BUDGETS[type].hard, `${page.id}: ${page.tokens}`);
  }
  assert.ok(pages.find((p) => p.id === "index").tokens <= 1200);
});
