import { test } from "node:test";
import assert from "node:assert/strict";
import { writeKnowledge } from "../build/knowledge/store.js";
import { stem, tokens } from "../build/knowledge/find.js";
import { writeSnapshot, HOST } from "../scripts/gen-snapshot.mjs";
import { dataDir, runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { plausible } from "./support/knowledge.mjs";

const tokensOf = (text) => Math.ceil(text.length / 3.6);
const info = { instanceName: "acme1", build: "glide-x", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "", discoveredBy: "admin" };
const t = (sysId, name, label, parent = "", scope = "global") => [sysId, name, label, parent, scope, "0"];
const f = (table, name, label, type = "string", reference = "") => [table, name, label, type, reference, "40", "0", "0", "1", "0", "global"];

function setup() {
  const env = testEnv();
  writeInstance(env, "dev", { host: "acme1.service-now.com" });
  const tables = [
    t("tk", "task", "Task"),
    t("s1", "x_acme_wo", "Work Orders App"),
    t("a", "x_acme_wo_order", "Work Order", "tk", "s1"),
    t("b", "wm_order", "Work Order", "tk"),
    t("c", "x_acme_wo_task", "Work Order Task", "tk", "s1"),
    t("d", "wm_task", "Work Order Task", "tk"),
    t("e", "sys_work_order_m2m", "Work Order M2M"),
    t("g", "x_acme_order_import", "Work Order Import"),
    t("h", "u_order_work_log", "Order Work Log"),
  ];
  const fields = [
    f("task", "number", "Number"),
    f("task", "state", "State", "integer"),
    f("task", "short_description", "Short description"),
    ...Array.from({ length: 30 }, (_, i) => f("task", `u_task_extra_${i}`, `Task extra ${i}`)),
    f("x_acme_wo_order", "u_vendor_ref", "Vendor reference", "reference", "core_company"),
    f("x_acme_wo_task", "order", "Work order", "reference", "x_acme_wo_order"),
    f("sc_req_item", "u_work_order", "Work order", "reference", "wm_order"),
    ...tables.map((row) => f(row[1], "u_own", "Own field")),
  ];
  const choices = [
    ["task", "state", "1", "Open", "1"],
    ["task", "state", "3", "Closed", "3"],
  ];
  writeKnowledge("dev", "acme1.service-now.com", plausible({ info, warnings: [], datasets: { tables, fields, choices } }), 1, dataDir(env));
  return env;
}

const ranked = (stdout) =>
  stdout
    .split("\n")
    .filter((line) => /^\d+\. /.test(line))
    .map((line) => line.replace(/^\d+\. (\S+).*/, "$1"));

test("stemming and tokens: plural and word order do not matter", () => {
  assert.equal(stem("orders"), "order");
  assert.equal(stem("categories"), "category");
  assert.equal(stem("class"), "class");
  assert.equal(stem("status"), "status");
  assert.deepEqual(tokens("Work Orders"), ["work", "order"]);
});

test('"work order", "order work" and "work orders" give the same top 3, exact label first, collisions flagged', async () => {
  const env = setup();
  const answers = [];
  for (const query of ["work order", "order work", "work orders"]) {
    const { exit, stdout } = await runCli(["kb", "find", query, "-i", "dev"], { env });
    assert.equal(exit, 0);
    answers.push(ranked(stdout).slice(0, 3));
    assert.match(stdout, /⚠ label "Work Order" is shared by 2 tables \(1, 2\)/);
    assert.ok(tokensOf(stdout) <= 600, `${tokensOf(stdout)} tokens`);
  }
  assert.deepEqual(answers[1], answers[0]);
  assert.deepEqual(answers[2], answers[0]);
  assert.deepEqual(answers[0].slice(0, 2), ["x_acme_wo_order", "wm_order"], "exact label, custom scope first");
  const all = ranked((await runCli(["kb", "find", "work order", "-i", "dev", "--limit", "20"], { env })).stdout);
  assert.ok(all.indexOf("sys_work_order_m2m") > all.indexOf("wm_task"), "m2m tables rank low");
  assert.ok(all.indexOf("x_acme_order_import") > all.indexOf("wm_task"), "import tables rank low");
});

test("find names matching fields and the next command; --kind field lists only fields", async () => {
  const env = setup();
  const { stdout } = await runCli(["kb", "find", "work order", "-i", "dev"], { env });
  assert.match(stdout, /fields \(\d+\): .*x_acme_wo_task\.order \(→x_acme_wo_order\)/);
  assert.match(stdout, /next: ai-4-snow kb table x_acme_wo_order -i dev/);
  const fieldsOnly = await runCli(["kb", "find", "vendor reference", "-i", "dev", "--kind", "field"], { env });
  assert.deepEqual(ranked(fieldsOnly.stdout), []);
  assert.match(fieldsOnly.stdout, /x_acme_wo_order\.u_vendor_ref/);
  assert.equal((await runCli(["kb", "find", "x", "-i", "dev", "--kind", "page"], { env })).exit, 64);
});

test("kb field: one field within 300 tokens; unknown fields exit 64", async () => {
  const env = setup();
  const { exit, stdout } = await runCli(["kb", "field", "x_acme_wo_order.state", "-i", "dev"], { env });
  assert.equal(exit, 0);
  assert.match(stdout, /# x_acme_wo_order\.state — State/);
  assert.match(stdout, /defined on: task \(inherited\)/);
  assert.match(stdout, /choices \(2, on task\): 1=Open, 3=Closed/);
  assert.ok(tokensOf(stdout) <= 300);
  const missing = await runCli(["kb", "field", "x_acme_wo_order.nope", "-i", "dev"], { env });
  assert.equal(missing.exit, 64);
  assert.equal((await runCli(["kb", "field", "nodot", "-i", "dev"], { env })).exit, 64);
});

test("kb table prints the card, --part one of its parts, --all every field's detail in one document", async () => {
  const env = setup();
  const card = await runCli(["kb", "table", "x_acme_wo_order", "-i", "dev"], { env });
  assert.equal(card.exit, 0);
  assert.match(card.stdout, /\nown: u_own · u_vendor_ref→core_company\ntask: number · short_description · state:int\[2\] · u_task_extra_0 ·/);
  assert.match(card.stdout, /\nParts: fields · read one with: kb table x_acme_wo_order --part <part>\[-<n>\]\n/);
  const fields = await runCli(["kb", "table", "x_acme_wo_order", "-i", "dev", "--part", "fields"], { env });
  assert.equal(fields.exit, 0);
  assert.match(
    fields.stdout,
    /# x_acme_wo_order — fields\ncard: x_acme_wo_order\.md\n\n## Own fields \(2\)\n\n\| field \|[^\n]*\n\|---[^\n]*\n\| u_own \| Own field \|/,
  );
  const full = (await runCli(["kb", "table", "x_acme_wo_order", "-i", "dev", "--all"], { env })).stdout;
  assert.match(full, /\| u_task_extra_1 \|/);

  const missing = await runCli(["kb", "table", "x_acme_wo_order", "-i", "dev", "--part", "logic"], { env });
  assert.equal(missing.exit, 64);
  assert.equal(missing.json.failure, "knowledge");
  assert.match(missing.json.hint, /--part <part> -i dev, where <part> is one of: fields$/);
  for (const argv of [
    ["--part", "tables"],
    ["--part", "fields-0"],
    ["--part", "fields", "--all"],
  ]) {
    const bad = await runCli(["kb", "table", "x_acme_wo_order", "-i", "dev", ...argv], { env });
    assert.equal(bad.exit, 64, argv.join(" "));
    assert.equal(bad.json.failure, "usage");
  }
});

test("kb table incident on the synthetic snapshot stays within 4k tokens", async () => {
  const env = testEnv();
  writeInstance(env, "syn", { host: HOST, customDomain: true });
  writeSnapshot({ seed: 1, scale: 1, home: dataDir(env), instance: "syn" });
  const { exit, stdout } = await runCli(["kb", "table", "incident", "-i", "syn"], { env });
  assert.equal(exit, 0);
  assert.ok(tokensOf(stdout) <= 4000, `${tokensOf(stdout)} tokens`);
});
