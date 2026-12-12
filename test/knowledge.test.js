import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DATASETS, extract, pageScript } from "../build/knowledge/extract.js";
import { escapeTsv, readMeta, readTsv, unescapeTsv, writeKnowledge } from "../build/knowledge/store.js";
import { ancestry, loadKnowledge, search, tableView } from "../build/knowledge/view.js";

beforeEach(() => {
  process.env.AI4SNOW_HOME = mkdtempSync(path.join(tmpdir(), "ai4snow-kb-"));
});

const extracted = {
  info: { instanceName: "dev1", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "", discoveredBy: "admin" },
  warnings: [],
  datasets: {
    scopes: [["global", "global", "Global", "", "", "sys_scope", "", "1"], ["s1", "x_app", "App", "1.0", "Acme", "sys_app", "es_latest", "1"]],
    tables: [["t1", "task", "Task", "", "global", "1"], ["t2", "incident", "Incident", "t1", "global", "0"], ["t3", "x_app_ticket", "Ticket", "t1", "s1", "0"]],
    fields: [
      ["task", "number", "Number", "string", "", "40", "0", "1", "1", "1", "global"],
      ["task", "state", "State", "integer", "", "40", "0", "0", "1", "0", "global"],
      ["task", "assigned_to", "Assigned to", "reference", "sys_user", "32", "0", "0", "1", "0", "global"],
      ["incident", "caller_id", "Caller", "reference", "sys_user", "32", "1", "0", "1", "0", "global"],
      ["incident", "state", "Incident State", "integer", "", "40", "0", "0", "1", "0", "global"],
      ["x_app_ticket", "related", "Related incident", "reference", "incident", "32", "0", "0", "1", "0", "s1"],
      ["x_app_ticket", "notes", "Notes\twith tab", "string", "", "4000", "0", "0", "1", "0", "s1"],
    ],
    choices: [["task", "state", "1", "Open", "1"], ["incident", "state", "1", "New", "1"], ["incident", "state", "7", "Closed", "7"]],
    business_rules: [["b1", "incident", "Set caller", "before", "100", "1", "1", "1", "0", "0", "global"], ["b2", "task", "Task audit", "after", "200", "0", "0", "1", "0", "0", "global"]],
    client_scripts: [["c1", "incident", "onLoad caller", "onLoad", "", "desktop", "1", "global"]],
    ui_actions: [["u1", "incident", "Resolve", "resolve", "1", "0", "1", "0", "global"]],
    script_includes: [["si1", "x_app.Util", "1", "0", "public", "s1"]],
  },
};

test("TSV escaping round-trips tabs, newlines and backslashes", () => {
  const value = "a\tb\nc\\d\re";
  assert.equal(unescapeTsv(escapeTsv(value)), value);
  assert.ok(!escapeTsv(value).includes("\t"));
});

test("stored files resolve scopes, parents and booleans, and derive relations", () => {
  writeKnowledge("dev", "dev1.service-now.com", extracted, 10);
  const tables = readTsv("dev", "tables");
  assert.deepEqual(tables.find((t) => t.name === "x_app_ticket"), { name: "x_app_ticket", label: "Ticket", parent: "task", scope: "x_app", extendable: "false" });
  const caller = readTsv("dev", "fields").find((f) => f.field === "caller_id");
  assert.equal(caller.mandatory, "true");
  assert.equal(readTsv("dev", "fields").find((f) => f.field === "notes").label, "Notes\twith tab");
  assert.deepEqual(readTsv("dev", "relations").map((r) => `${r.table}.${r.field}->${r.target}`), ["task.assigned_to->sys_user", "incident.caller_id->sys_user", "x_app_ticket.related->incident"]);
  assert.equal(readTsv("dev", "script_includes")[0].scope, "x_app");
  const meta = readMeta("dev");
  assert.equal(meta.counts.fields, 7);
  assert.equal(meta.info.build, "glide-test");
});

test("a table view shows inherited fields, the closest definition, choices, references and code", () => {
  writeKnowledge("dev", "dev1", extracted, 10);
  const kb = loadKnowledge("dev");
  assert.deepEqual(ancestry(kb, "incident"), ["incident", "task"]);
  const view = tableView(kb, "incident");
  assert.match(view, /extends: task/);
  assert.match(view, /\| caller_id \| Caller \| reference \| sys_user \| mandatory \|  \|/);
  assert.match(view, /\| number \| Number \| string \|  \| read-only display \| task \|/);
  assert.match(view, /\| state \| Incident State \|/);
  assert.ok(!view.includes("| state | State |"), "parent's redefined field is hidden");
  assert.match(view, /- state: 1=New, 7=Closed/);
  assert.match(view, /x_app_ticket\.related/);
  assert.match(view, /before 100 Set caller \[insert\/update\]/);
  assert.match(view, /after 200 Task audit \[update\] \(on task\) inactive/);
  assert.match(view, /onLoad onLoad caller/);
  assert.match(view, /Resolve/);
  assert.equal(tableView(kb, "nope"), undefined);
});

test("search matches names and labels of tables and fields", () => {
  writeKnowledge("dev", "dev1", extracted, 10);
  const out = search(loadKnowledge("dev"), "caller");
  assert.match(out, /incident\.caller_id — Caller · reference→sys_user/);
  assert.match(search(loadKnowledge("dev"), "ticket"), /x_app_ticket — Ticket \(extends task\)/);
});

test("the page script is ES5 and windows the query", () => {
  const script = pageScript(DATASETS.find((d) => d.file === "fields"), 50000);
  assert.match(script, /chooseWindow\(50000, 75000\)/);
  assert.ok(!/=>|\blet\b|\bconst\b|`/.test(script));
  assert.doesNotThrow(() => new Function(script));
});

test("extract pages until a short page and tolerates optional datasets", async () => {
  const posted = [];
  const executor = {
    formFields: [],
    async exec(script) {
      posted.push(script);
      if (script.includes("instance_name")) return { ok: true, result: extracted.info, logs: [] };
      if (script.includes('"opt_table"')) return { ok: true, result: { missing: true, rows: [] }, logs: [] };
      const start = Number(script.match(/chooseWindow\((\d+),/)[1]);
      return { ok: true, result: { rows: start === 0 ? [["a"], ["b"]] : [["c"]] }, logs: [] };
    },
  };
  const specs = [
    { file: "main", table: "main_table", query: "", fields: ["x"], order: [], pageSize: 2 },
    { file: "opt", table: "opt_table", query: "", fields: ["x"], order: [], pageSize: 2, optional: true },
  ];
  const out = await extract(executor, () => undefined, specs);
  assert.deepEqual(out.datasets.main, [["a"], ["b"], ["c"]]);
  assert.equal(out.datasets.opt, undefined);
  assert.match(out.warnings[0], /opt skipped: table opt_table does not exist/);
  assert.equal(posted.length, 4);
});

test("a failing required dataset stops the extraction", async () => {
  const executor = {
    formFields: [],
    async exec(script) {
      if (script.includes("instance_name")) return { ok: true, result: extracted.info, logs: [] };
      return { ok: false, failure: "script", error: { message: "boom" }, logs: [] };
    },
  };
  await assert.rejects(extract(executor, () => undefined, [{ file: "main", table: "t", query: "", fields: ["x"], order: [], pageSize: 2 }]), /main: boom/);
});
