import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runCli, writeInstance } from "./support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";
import { plausible } from "./support/knowledge.mjs";
import { tempDir } from "./support/tmp.mjs";
import { DATASETS, extract, pageScript } from "../build/knowledge/extract.js";
import { discover } from "../build/knowledge/discover.js";
import { escapeTsv, knowledgeDir, readMeta, readTsv, unescapeTsv, writeKnowledge } from "../build/knowledge/store.js";
import { ancestry, loadKnowledge, search, tableView } from "../build/knowledge/view.js";

beforeEach(() => {
  process.env.AI4SNOW_HOME = tempDir("ai4snow-kb-");
});

const extracted = plausible({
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
});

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
  assert.equal(meta.counts.fields, extracted.datasets.fields.length);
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

test("the page script is ES5 and windows the query; only the first page counts rows", () => {
  const spec = DATASETS.find((d) => d.file === "fields");
  const script = pageScript(spec, 50000);
  assert.match(script, /chooseWindow\(50000, 75000\)/);
  assert.ok(!script.includes("GlideAggregate"));
  const first = pageScript(spec, 0);
  assert.match(first, /new GlideAggregate\(T\)/);
  assert.match(first, /return \{ rows: rows, count: count \};/);
  for (const each of [script, first]) {
    assert.ok(!/=>|\blet\b|\bconst\b|`/.test(each));
    assert.doesNotThrow(() => new Function(each));
  }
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

// --- B-015: discovery integrity ---

const PROFILE = { name: "dev", baseUrl: "https://dev1.service-now.com", user: "admin", password: "pw", protected: false, file: "" };
const ONE = [{ file: "main", table: "main_table", query: "", fields: ["x"], order: [], pageSize: 2 }];

/** A fake executor: `page(start, script)` answers each page script, `info` the instance script. */
function executorFor(page, ...infoOverride) {
  const info = infoOverride.length ? infoOverride[0] : extracted.info;
  const posted = [];
  return {
    posted,
    formFields: [],
    async exec(script) {
      posted.push(script);
      if (script.includes("instance_name")) return { ok: true, result: info, logs: [] };
      return { ok: true, result: page(Number(script.match(/chooseWindow\((\d+),/)[1]), script), logs: [] };
    },
  };
}

/** A fake instance that pages through `kb`; `answer(file, start, value)` may replace a page's answer. */
function fakeInstance(kb, answer = (_file, _start, value) => scriptResult(value)) {
  return fakeFetch(
    scriptsBackground((call) => {
      const script = call.body.get("script");
      if (script.includes("instance_name")) return answer("info", 0, kb.info)(call);
      const spec = DATASETS.find((d) => d.table === script.match(/var T = "([^"]+)"/)[1]);
      const [from, to] = script.match(/chooseWindow\((\d+), (\d+)\)/).slice(1).map(Number);
      const rows = kb.datasets[spec.file];
      const value = rows ? { rows: rows.slice(from, to), ...(from === 0 ? { count: rows.length } : {}) } : { missing: true, rows: [] };
      return answer(spec.file, from, value)(call);
    }),
  );
}

const small = (pageSize) => DATASETS.map((spec) => ({ ...spec, pageSize }));
const kbParent = () => path.dirname(knowledgeDir("dev"));

test("instance info that is missing or of the wrong shape fails the extraction before any page", async () => {
  const bad = [undefined, null, "glide", [], { instanceName: "dev1" }, { ...extracted.info, build: "" }, { ...extracted.info, build: 7 }];
  for (const info of bad) {
    const executor = executorFor(() => ({ rows: [] }), info);
    await assert.rejects(extract(executor, () => undefined, ONE), /instance info is malformed/, JSON.stringify(info));
    assert.equal(executor.posted.length, 1);
  }
});

test("a page without rows or with rows of the wrong arity fails a required dataset, never ends it", async () => {
  const bad = [undefined, null, {}, { rows: "a,b" }, { rows: [["a", "b"]] }, { rows: [[1]] }, { rows: ["a"] }];
  for (const value of bad) {
    await assert.rejects(extract(executorFor(() => value), () => undefined, ONE), /main: page 1 is malformed/, JSON.stringify(value));
  }
  const second = executorFor((start) => (start === 0 ? { rows: [["a"], ["b"]] } : { count: 0 }));
  await assert.rejects(extract(second, () => undefined, ONE), /main: page 2 is malformed: rows is not an array/);
  const optional = await extract(executorFor(() => ({})), () => undefined, [{ ...ONE[0], optional: true }]);
  assert.equal(optional.datasets.main, undefined);
  assert.match(optional.warnings[0], /main skipped: page 1 is malformed/);
});

test("a table that ignores chooseWindow stops at the repeated page", async () => {
  const executor = executorFor(() => ({ rows: [["a"], ["b"]], count: 1000 }));
  await assert.rejects(extract(executor, () => undefined, ONE), /main: page 2 repeats an earlier page/);
  assert.equal(executor.posted.length, 3);
});

test("paging stops at the row count plus 10 %, or at the fixed cap without a count", async () => {
  const growing = executorFor((start) => ({ rows: [[`a${start}`], [`b${start}`]], ...(start === 0 ? { count: 4 } : {}) }));
  await assert.rejects(extract(growing, () => undefined, ONE), /main: more than 3 pages of 2 rows/);
  assert.equal(growing.posted.length, 1 + 3);
  const uncounted = executorFor((start) => ({ rows: [[`a${start}`], [`b${start}`]] }));
  await assert.rejects(extract(uncounted, () => undefined, ONE), /main: more than 400 pages/);
  assert.equal(uncounted.posted.length, 1 + 400);
});

test("rows repeated across pages are dropped on the natural key, with a warning", async () => {
  const spec = { file: "fields", table: "sys_dictionary", query: "", fields: ["t", "e", "l"], order: [], pageSize: 2, key: [0, 1] };
  const pages = { 0: [["task", "a", "A"], ["task", "b", "B"]], 2: [["task", "b", "B2"], ["task", "c", "C"]], 4: [] };
  const out = await extract(executorFor((start) => ({ rows: pages[start] })), () => undefined, [spec]);
  assert.deepEqual(out.datasets.fields, [["task", "a", "A"], ["task", "b", "B"], ["task", "c", "C"]]);
  assert.match(out.warnings[0], /fields: 1 duplicate rows dropped/);
});

test("knowledge that breaks an invariant is refused and the previous knowledge stays", () => {
  const previous = writeKnowledge("dev", "dev1", extracted, 10);
  const broken = {
    "0 tables": { ...extracted, datasets: { ...extracted.datasets, tables: [] } },
    "no sys_user": { ...extracted, datasets: { ...extracted.datasets, tables: extracted.datasets.tables.filter((r) => r[1] !== "sys_user") } },
    "few tables": { ...extracted, datasets: { ...extracted.datasets, tables: extracted.datasets.tables.slice(0, 99) } },
    "fields < tables": { ...extracted, datasets: { ...extracted.datasets, fields: extracted.datasets.fields.slice(0, 50) } },
    "empty build": { ...extracted, info: { ...extracted.info, build: " " } },
  };
  for (const [name, value] of Object.entries(broken)) {
    assert.throws(() => writeKnowledge("dev", "dev1", value, 10), /implausible/, name);
    assert.equal(readMeta("dev").discoveredAt, previous.discoveredAt, name);
    assert.deepEqual(readdirSync(kbParent()), ["dev"], name);
  }
  assert.throws(() => writeKnowledge("fresh", "dev1", broken["0 tables"], 10), /0 tables \(expected at least 100\)/);
  assert.equal(existsSync(knowledgeDir("fresh")), false);
});

test("discover builds plausible knowledge through the pages of a fake instance", async () => {
  const result = await discover(PROFILE, { fetchImpl: fakeInstance(extracted).fetchImpl, datasets: small(25) });
  assert.equal(result.ok, true, result.message);
  assert.equal(result.meta.counts.tables, 100);
  assert.equal(readMeta("dev").info.build, "glide-test");
});

test("a required dataset failing after 3 pages keeps the previous knowledge and leaves no staging", async () => {
  const previous = writeKnowledge("dev", "dev1", extracted, 10);
  const failing = (file, start, value) => (file === "fields" && start === 75 ? scriptResult("not a page") : scriptResult(value));
  const result = await discover(PROFILE, { fetchImpl: fakeInstance(extracted, failing).fetchImpl, datasets: small(25) });
  assert.deepEqual([result.ok, result.failure], [false, "extract"]);
  assert.match(result.message, /fields: page 4 is malformed/);
  assert.equal(readMeta("dev").discoveredAt, previous.discoveredAt);
  assert.deepEqual(readdirSync(kbParent()), ["dev"]);
});

test("discover against an instance that ignores chooseWindow ends with extract within the guard", async () => {
  const ignoring = (file, start, value) => (file === "tables" ? scriptResult({ rows: extracted.datasets.tables.slice(0, 25), count: 100 }) : scriptResult(value));
  const instance = fakeInstance(extracted, ignoring);
  const result = await discover(PROFILE, { fetchImpl: instance.fetchImpl, datasets: small(25) });
  assert.deepEqual([result.ok, result.failure], [false, "extract"]);
  assert.match(result.message, /tables: page 2 repeats an earlier page/);
  assert.equal(readMeta("dev"), undefined);
});

test("CLI discover of implausible knowledge exits 2 with failure extract and keeps the previous knowledge", async () => {
  const env = { AI4SNOW_HOME: process.env.AI4SNOW_HOME };
  writeInstance(env, "dev");
  const previous = writeKnowledge("dev", "dev1", extracted, 10);
  const noUser = { ...extracted, datasets: { ...extracted.datasets, tables: extracted.datasets.tables.filter((r) => r[1] !== "sys_user") } };
  const { exit, json } = await runCli(["discover", "-i", "dev"], { env, fetchImpl: fakeInstance(noUser).fetchImpl });
  assert.equal(exit, 2);
  assert.equal(json.failure, "extract");
  assert.match(json.message, /sys_user not among the tables/);
  assert.equal(readMeta("dev").discoveredAt, previous.discoveredAt);
});

test("kb status reports a knowledge base of another format, or an implausible one, as missing with a rebuild hint", async () => {
  const env = { AI4SNOW_HOME: process.env.AI4SNOW_HOME };
  writeKnowledge("dev", "dev1", extracted, 10);
  const file = path.join(knowledgeDir("dev"), "meta.json");
  const meta = JSON.parse(readFileSync(file, "utf8"));
  const stale = [
    { ...meta, format: meta.format + 1 },
    { ...meta, counts: { ...meta.counts, tables: 0, fields: 0 }, info: { ...meta.info, build: undefined } },
  ];
  for (const variant of stale) {
    writeFileSync(file, JSON.stringify(variant));
    const { exit, json } = await runCli(["kb", "status", "-i", "dev"], { env });
    assert.equal(exit, 0);
    assert.equal(json.status, "missing");
    assert.deepEqual(json.hints, ["ai-4-snow discover -i dev"]);
  }
});
