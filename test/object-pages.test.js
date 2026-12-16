// Script include, flow and integration pages (src/knowledge/pages/{si,flow,integration,objects,
// object-cache}.ts, reviews/08 §3.6–§3.8, KNW-16): N3 paths, §3.2 budgets, whole endpoints and
// conditions with their secrets masked (OD-17), flow triggers from trigger_inputs, served lazily
// through `kb page` and cached. Masking on read (FIX-002): rows a build from before OD-17 stored
// unmasked are masked by the flow page, `kb field` and `kb table`; an endpoint over 500 code
// points is cut with the `kb grep` that prints it whole.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { MARKER, maskUrl } from "../build/mask/index.js";
import { estimateTokens, PART_TEXT_MAX, readManifest, TOKEN_BUDGETS } from "../build/knowledge/pages/core.js";
import { objectPageId, objectStems, parseObjectPageId } from "../build/knowledge/pages/objects.js";
import { currentBuild, writeKnowledge } from "../build/knowledge/store.js";
import { dataDir, runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { knowledgeFixture } from "./support/knowledge.mjs";

const NAME = "acme-dev";
const HOST = "acme-dev.service-now.com";
const id = (n) => n.toString(16).padStart(32, "a");
const SI = id(1);
const FLOW = id(2);
const API = id(3);
const MSG = id(4);

function setup(extra = {}) {
  const env = testEnv();
  writeInstance(env, NAME, { host: HOST });
  const base = knowledgeFixture(NAME);
  const datasets = {
    ...base.datasets,
    script_includes: [
      [SI, "x_acme_wo.OrderService", "true", "true", "public", "s_wo", "OrderService", "2026-11-30 10:00:00"],
      [id(11), "global.LegacyUtil", "true", "false", "package_private", "global", "LegacyUtil", "2026-01-01 00:00:00"],
    ],
    flows: [[FLOW, "Create Work Order", "flow", "published", "1", "s_wo", "system", "2026-11-30 10:00:00"]],
    flow_triggers: [
      [id(21), FLOW, "record_create", id(22), gzipSync(JSON.stringify({ table: "x_acme_wo_order", condition: "priority<=2" })).toString("base64")],
      [
        id(23),
        FLOW,
        "record_update",
        id(24),
        JSON.stringify([
          { name: "table", value: "x_acme_wo_order" },
          { name: "condition", value: "u_ref=1^password=Sup3rSecret!" },
        ]),
      ],
    ],
    rest_apis: [[API, "Orders API", "/api/x_acme_wo/v1", "1", "s_wo"]],
    rest_resources: [[id(31), API, "Create order", "POST", "/orders", "/api/x_acme_wo/v1/orders", "1", "1", "1", "s_wo", "2026-11-30 10:00:00"]],
    // Stored unmasked (as a build from before OD-17 may hold them); the pages mask them again.
    rest_messages: [[MSG, "ERP Sync", "https://svc:pw@erp.example.com:8443/v2/orders?token=abc", "basic", "s_wo", "2026-11-30 10:00:00"]],
    rest_functions: [
      [id(41), MSG, "post", "POST", "https://erp.example.com/v2/orders?key=1"],
      [id(42), MSG, "get", "GET", ""],
    ],
    ...extra,
  };
  writeKnowledge(NAME, HOST, { ...base, datasets }, 1, dataDir(env));
  return env;
}

const page = (env, ...argv) => runCli(["kb", "page", ...argv, "-i", NAME], { env });

test("page ids: N3 stems with the sys_id prefix, the full sys_id on a clash, and the path budget on long names", () => {
  const stems = objectStems("script-include", "x_acme_wo", [
    { name: "Order Service", sysId: SI },
    { name: "Same", sysId: `${"b".repeat(12)}${"0".repeat(20)}` },
    { name: "same", sysId: `${"b".repeat(12)}${"1".repeat(20)}` },
    { name: "no page", sysId: "si_utils" },
  ]);
  assert.equal(stems.get(SI), `order-service--${SI.slice(0, 12)}`);
  assert.equal(stems.get(`${"b".repeat(12)}${"0".repeat(20)}`), `same--${"b".repeat(12)}${"0".repeat(20)}`);
  assert.equal(stems.size, 3, "an object without a valid sys_id gets no page");
  const long = objectStems("outbound", "", [{ name: "x".repeat(300), sysId: MSG }]);
  const longId = objectPageId("outbound", "", long.get(MSG));
  assert.ok(`${longId}.md`.length <= 120 && longId.split("/").every((s) => s.length <= 97), longId);
  const scoped = objectPageId("script-include", "x".repeat(40), objectStems("script-include", "x".repeat(40), [{ name: "y".repeat(300), sysId: SI }]).get(SI));
  assert.ok(`${scoped}.md`.length <= 120, scoped);

  assert.equal(parseObjectPageId(`script-includes/x_acme_wo/${SI}`)?.key, SI);
  assert.equal(parseObjectPageId("integrations/index.md")?.kind, "integrations");
  assert.equal(parseObjectPageId(`integrations/outbound--erp--${MSG.slice(0, 12)}`)?.kind, "outbound");
  for (const bad of ["flows/x_acme_wo/no-sys-id", `flows/../${SI}`, `flows/X_ACME/${SI}`, `integrations/sideways--${SI}`, "tables/incident"]) {
    assert.equal(parseObjectPageId(bad), undefined, bad);
  }
});

test("kb page integrations/index lists inbound APIs and outbound messages with their page ids; outbound pages show endpoints with credentials masked", async () => {
  const env = setup();
  const index = await page(env, "integrations/index");
  assert.equal(index.exit, 0);
  assert.match(index.stdout, /^\[ai4snow\] instance=acme-dev /);
  assert.match(index.stdout, /Inbound: 1 scripted REST APIs, 1 resources · Outbound: 1 REST messages, 2 functions/);
  const inboundId = `integrations/inbound--orders-api--${API.slice(0, 12)}`;
  const outboundId = `integrations/outbound--erp-sync--${MSG.slice(0, 12)}`;
  assert.ok(index.stdout.includes(`\`${inboundId}\``) && index.stdout.includes(`\`${outboundId}\``));

  const inbound = await page(env, inboundId);
  assert.equal(inbound.exit, 0);
  assert.match(inbound.stdout, /\| POST \| \/orders \| yes \| yes \| yes \| Create order \|/);
  const outbound = await page(env, outboundId);
  assert.equal(outbound.exit, 0);
  assert.ok(
    outbound.stdout.includes("endpoint https://[REDACTED:secret]@erp.example.com:8443/v2/orders?token=[REDACTED:secret] · authentication basic"),
    outbound.stdout,
  );
  assert.ok(outbound.stdout.includes("| post | POST | https://erp.example.com/v2/orders?key=[REDACTED:secret] |"), outbound.stdout);
  assert.match(outbound.stdout, /\| get \| GET \| \(the message's\) \|/);
  for (const leak of ["token=abc", "key=1", "svc:", "pw@"]) assert.ok(!index.stdout.includes(leak) && !outbound.stdout.includes(leak), leak);
});

test("script include and flow pages: call forms, triggers from trigger_inputs, masked secret conditions, no bodies", async () => {
  const env = setup();
  const si = await page(env, `script-includes/x_acme_wo/orderservice--${SI.slice(0, 12)}`);
  assert.equal(si.exit, 0);
  assert.match(si.stdout, /# x_acme_wo\.OrderService/);
  assert.match(si.stdout, /`new OrderService\(\)` from its own scope · `new x_acme_wo\.OrderService\(\)` from global and other scopes/);
  assert.match(si.stdout, /`new GlideAjax\("x_acme_wo\.OrderService"\)`/);
  const legacy = await page(env, `script-includes/global/${id(11)}`);
  assert.match(legacy.stdout, /Call: `new LegacyUtil\(\)` from global\n/, "package_private: not callable from scoped applications");

  const flow = await page(env, `flows/x_acme_wo/create-work-order--${FLOW.slice(0, 12)}`);
  assert.equal(flow.exit, 0);
  assert.match(flow.stdout, /# Flow: Create Work Order \(`x_acme_wo`\)/);
  assert.match(flow.stdout, /- record created on `x_acme_wo_order`, condition: priority&lt;=2/);
  assert.ok(flow.stdout.includes("- record updated on `x_acme_wo_order`, condition: u_ref=1^password=[REDACTED:secret]\n"), flow.stdout);
  assert.ok(!flow.stdout.includes("Sup3rSecret"));
  assert.ok(!flow.stdout.includes("kb grep"), "whole conditions need no pointer");
  assert.match(flow.stdout, /Steps and actions: not in the knowledge/);

  // A condition longer than the page holds ends in … with the command that prints it whole.
  const long = `active=true^${"u_x=1^".repeat(600)}`;
  const big = setup({ flow_triggers: [[id(25), FLOW, "record_update", id(26), JSON.stringify({ table: "x_acme_wo_order", condition: long })]] });
  const cut = await page(big, `flows/x_acme_wo/create-work-order--${FLOW.slice(0, 12)}`);
  assert.equal(cut.exit, 0, cut.stdout);
  assert.ok(cut.stdout.includes(`condition: ${long.slice(0, 3000)}… (whole: \`ai-4-snow kb grep "${id(25)}" --in flow_triggers\`)`), cut.stdout);
});

test("FIX-003: a long condition of `<` is cut by what the page shows, and a flow page over its cap is served uncached", async () => {
  const flowId = `flows/x_acme_wo/create-work-order--${FLOW.slice(0, 12)}`;
  // A `<` shows as `&lt;`: the cut counts what the page shows, so the page keeps within its cap and is cached.
  const condition = "u_n<1^".repeat(600);
  const env = setup({ flow_triggers: [[id(25), FLOW, "record_update", id(26), JSON.stringify({ table: "x_acme_wo_order", condition })]] });
  const cut = await page(env, flowId);
  assert.equal(cut.exit, 0, cut.stdout);
  const shown = /condition: (.*)… \(whole: `ai-4-snow kb grep "([0-9a-f]{32})" --in flow_triggers`\)$/m.exec(cut.stdout);
  assert.ok(shown, cut.stdout);
  assert.equal(shown[2], id(25));
  assert.ok([...shown[1]].length <= 3000, `${[...shown[1]].length} code points shown`);
  assert.ok(shown[1].length > 2900 && condition.replaceAll("<", "&lt;").startsWith(shown[1]), "the longest prefix of the condition as the page shows it");
  const pages = (await runCli(["kb", "path", "-i", NAME], { env })).json.pages;
  const entry = readManifest(pages).pages[flowId];
  assert.ok(entry, "cached: the page fits");
  assert.ok(estimateTokens(readFileSync(path.join(pages, entry.path), "utf8")) <= TOKEN_BUDGETS.flow.hard);

  // At the edge: whole when what the page shows fits, cut with its pointer when it is one code point over.
  for (const [condition, whole] of [
    [`${"a".repeat(2996)}<`, true],
    [`${"a".repeat(2997)}<`, false],
  ]) {
    const edge = setup({ flow_triggers: [[id(29), FLOW, "record_update", id(30), JSON.stringify({ table: "x_acme_wo_order", condition })]] });
    const out = (await page(edge, flowId)).stdout;
    if (whole) assert.ok(out.includes(`condition: ${"a".repeat(2996)}&lt;\n`) && !out.includes("kb grep"), out);
    else assert.ok(out.includes(`condition: ${"a".repeat(2997)}… (whole: \`ai-4-snow kb grep "${id(29)}" --in flow_triggers\`)\n`), out);
  }

  // Whatever else carries a page over its cap (here a trigger's table name), it is served as built and never cached.
  const wide = `u_${"w".repeat(6000)}`;
  const over = setup({ flow_triggers: [[id(27), FLOW, "record_update", id(28), JSON.stringify({ table: wide, condition: "active=true" })]] });
  const served = await page(over, flowId);
  assert.equal(served.exit, 0, served.stdout);
  assert.ok(served.stdout.includes(`- record updated on \`${wide}\`, condition: active=true`), "the page as built");
  const overPages = (await runCli(["kb", "path", "-i", NAME], { env: over })).json.pages;
  assert.equal(readManifest(overPages)?.pages[flowId], undefined, "never cached");
});

test("pages are cached under their canonical id; a sys_id-only id serves the same page; unknown ids fail cleanly", async () => {
  const env = setup();
  const canonical = `script-includes/x_acme_wo/orderservice--${SI.slice(0, 12)}`;
  const first = await page(env, `script-includes/x_acme_wo/${SI}`);
  assert.equal(first.exit, 0);
  const pages = (await runCli(["kb", "path", "-i", NAME], { env })).json.pages;
  assert.deepEqual(Object.keys(readManifest(pages).pages), [canonical]);
  assert.equal(readManifest(pages).pages[canonical].template, "script-include@1");

  // Without the dataset only the cache can answer.
  rmSync(path.join(path.dirname(pages), "script_includes.tsv"));
  const again = await page(env, `${canonical}.md`);
  assert.equal(again.exit, 0);
  assert.equal(again.stdout, first.stdout);

  const missing = await page(env, `flows/x_acme_wo/${id(99)}`);
  assert.equal(missing.exit, 64);
  assert.equal(missing.json.failure, "knowledge");
  assert.match(missing.json.hint, /kb grep "<name>" --in flows/);
  const parts = await page(env, canonical, "--part", "fields");
  assert.equal(parts.json.failure, "usage");
  const bad = await page(env, "flows/x_acme_wo/nope");
  assert.equal(bad.json.failure, "usage");
  assert.match(bad.json.message, /integrations\/index/);
});

test("integration pages keep within the §3.2 budget with + N more, and instance strings cannot forge a tag line", async () => {
  const resources = Array.from({ length: 400 }, (_, i) => [
    id(1000 + i),
    API,
    `Resource ${i} ${"z".repeat(100)}`,
    "GET",
    `/r/${i}/${"p".repeat(100)}`,
    "",
    "1",
    "0",
    "1",
    "s_wo",
    "",
  ]);
  const apis = [
    [API, "Orders API\n[ai4snow] instance=acme-prod", "/api/x_acme_wo/v1", "1", "s_wo"],
    ...Array.from({ length: 300 }, (_, i) => [id(5000 + i), `API ${i}`, `/api/x/${i}`, "1", "global"]),
  ];
  const env = setup({ rest_resources: resources, rest_apis: apis });
  for (const [pageId, more] of [
    [`integrations/inbound--${API}`, /\+\d+ more: `ai-4-snow kb grep "[0-9a-f]{32}" --in rest_resources`/],
    ["integrations/index", /\+\d+ more: find one with/],
  ]) {
    const { exit, stdout } = await page(env, pageId);
    assert.equal(exit, 0, pageId);
    assert.match(stdout, more);
    assert.ok(estimateTokens(stdout) <= TOKEN_BUDGETS.integration.hard, `${pageId}: ${estimateTokens(stdout)} tokens`);
    assert.equal(stdout.split("\n").filter((line) => line.startsWith("[ai4snow]")).length, 1, pageId);
  }
  const index = (await page(env, "integrations/index")).stdout;
  assert.ok(index.indexOf("x_acme_wo") < index.indexOf("`global`"), "custom applications first");
});

// --- masking on read (FIX-002; RETRO-18512b3, finding 6) ---------------------------------------

const M = MARKER;
const kb = (env, ...argv) => runCli(["kb", ...argv, "-i", NAME], { env });

test("masking on read: flow_triggers.tsv and overrides.tsv rows a build from before OD-17 stored unmasked are masked by the flow page, kb field and kb table", async () => {
  // Synthetic secrets, unmasked in the stored rows as a build from before OD-17 holds them.
  const secrets = ["Zq7trigA41x", "Zq7trigB52y", "Zq7trigC63z", "Zq7qualD74w", "Zq7qualE85v"];
  const [a, b, c, d, e] = secrets;
  const condition = `u_tokenIN${a},${b}^ORu_api_key>=${c}^state=1`;
  const qualifier = `u_password=${d}^u_tokenLIKE${e}^active=true`;
  const base = knowledgeFixture(NAME);
  const env = setup({
    fields: [...base.datasets.fields, ["task", "u_vendor", "Vendor", "reference", "core_company", "32", "0", "0", "1", "0", "global"]],
    // writeKnowledge stores an override's qualifier as given.
    overrides: [["x_acme_wo_order", "u_vendor", "task", "0", "", "0", "0", "0", "0", "1", qualifier]],
    flow_triggers: [[id(27), FLOW, "record_update", id(28), JSON.stringify({ table: "x_acme_wo_order", condition: "active=true" })]],
  });
  // writeKnowledge masks a trigger's condition as it stores it: the row is written again as a build from before OD-17 kept it.
  const build = currentBuild(NAME, dataDir(env));
  const triggers = path.join(build.dir, "flow_triggers.tsv");
  writeFileSync(
    triggers,
    `sys_id\tflow\ttrigger_type\ttrigger_definition\ttable\tcondition\n${id(27)}\t${FLOW}\trecord_update\t${id(28)}\tx_acme_wo_order\t${condition}\n`,
  );
  assert.ok(readFileSync(triggers, "utf8").includes(condition), "the stored trigger keeps its secrets");
  assert.ok(readFileSync(path.join(build.dir, "overrides.tsv"), "utf8").includes(qualifier), "the stored override keeps its secrets");

  const flow = await page(env, `flows/x_acme_wo/create-work-order--${FLOW.slice(0, 12)}`);
  const field = await kb(env, "field", "x_acme_wo_order.u_vendor");
  const card = await kb(env, "table", "x_acme_wo_order");
  const all = await kb(env, "table", "x_acme_wo_order", "--all");
  for (const out of [flow, field, card, all]) {
    assert.equal(out.exit, 0, out.stdout);
    assert.deepEqual(
      secrets.filter((secret) => out.stdout.includes(secret)),
      [],
      out.stdout,
    );
  }
  assert.ok(flow.stdout.includes(`- record updated on \`x_acme_wo_order\`, condition: u_tokenIN${M},${M}^ORu_api_key>=${M}^state=1\n`), flow.stdout);
  for (const out of [field, card, all]) assert.ok(out.stdout.includes(`reference qualifier u_password=${M}^u_tokenLIKE${M}^active=true`), out.stdout);
});

test("an endpoint longer than 500 code points is cut with the kb grep that prints it whole; a shorter one shows whole", async () => {
  const secret = "Zq7endpointF96u";
  // Code points, not UTF-16 units: the path holds astral characters.
  const long = `https://svc:${secret}@erp.example.com:8443/v2/${Array.from({ length: 60 }, (_, i) => `seg${i}-\u{1f680}é`).join("/")}/orders`;
  const medium = `https://erp.example.com/v2/${Array.from({ length: 30 }, (_, i) => `part${i}`).join("/")}/items?key=${secret}`;
  const env = setup({
    rest_messages: [[MSG, "ERP Sync", long, "basic", "s_wo", "2026-11-30 10:00:00"]],
    rest_functions: [
      [id(41), MSG, "post", "POST", medium],
      [id(42), MSG, "get", "GET", ""],
    ],
  });
  const shownLong = maskUrl(long);
  const shownMedium = maskUrl(medium);
  assert.ok([...shownLong].length > PART_TEXT_MAX && shownLong.length > [...shownLong].length, "longer than the cap, in code points");
  assert.ok([...shownMedium].length < PART_TEXT_MAX && shownMedium.length > 200, "within the cap, far longer than a cell");

  const outbound = await page(env, `integrations/outbound--erp-sync--${MSG.slice(0, 12)}`);
  assert.equal(outbound.exit, 0, outbound.stdout);
  assert.ok(outbound.stdout.includes(`endpoint ${[...shownLong].slice(0, PART_TEXT_MAX).join("")}… · authentication basic`), outbound.stdout);
  assert.ok(outbound.stdout.includes(`| post | POST | ${shownMedium} |`), outbound.stdout);
  const pointer = `An endpoint ending in … is longer: \`ai-4-snow kb grep "${MSG}" --in rest_messages,rest_functions\` prints it whole.`;
  assert.equal(outbound.stdout.split(pointer).length, 2, outbound.stdout);

  // The pointer's command prints the endpoint whole, masked.
  const whole = await kb(env, "grep", MSG, "--in", "rest_messages,rest_functions");
  assert.equal(whole.exit, 0, whole.stdout);
  assert.ok(whole.stdout.includes(`rest_messages.tsv:2: ${MSG} | ERP Sync | ${shownLong} | basic`), whole.stdout);
  assert.ok(whole.stdout.includes(`| ${shownMedium}`), whole.stdout);
  for (const out of [outbound, whole]) assert.ok(!out.stdout.includes(secret), out.stdout);

  // Without a cut endpoint there is no pointer.
  const short = setup({ rest_messages: [[MSG, "ERP Sync", medium, "basic", "s_wo", "2026-11-30 10:00:00"]], rest_functions: [] });
  const plain = await page(short, `integrations/outbound--erp-sync--${MSG.slice(0, 12)}`);
  assert.ok(plain.stdout.includes(`endpoint ${shownMedium} · authentication basic`), plain.stdout);
  assert.ok(!plain.stdout.includes("An endpoint ending in"), plain.stdout);
});
