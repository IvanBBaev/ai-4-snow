import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DATASETS, pageScript } from "../build/knowledge/extract.js";
import { discover } from "../build/knowledge/discover.js";
import { readTsv } from "../build/knowledge/store.js";
import { analyzeScript } from "../build/analyzer/index.js";
import { parseOutput, wrapScript } from "../build/protocol.js";
import { createRuntime, DEFAULT_SEED_FILE, loadSeed, scriptsPageAnswer } from "../eval/fake-glide/index.mjs";
import { runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { fakeFetch, scriptsBackground } from "./support/fake-fetch.mjs";
import { scanFile } from "./support/fixture-guard.mjs";
import { tempDir } from "./support/tmp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NONCE = "00112233445566778899aabbccddeeff";

// One runtime for the read-only cases: the default seed takes a few tens of ms to build.
const shared = createRuntime();

/** Runs `body` wrapped exactly as the CLI posts it, and reads the output as the CLI does. */
function evaluate(body, runtime = shared) {
  const run = runtime.run(wrapScript(body, NONCE));
  return { ...parseOutput(run.output, NONCE), run };
}

function result(body, runtime) {
  const out = evaluate(body, runtime);
  assert.equal(out.error, undefined, JSON.stringify(out.error ?? out.run.compileError));
  assert.equal(out.run.compileError, undefined, JSON.stringify(out.run.compileError));
  return out.result;
}

/** A dev instance answered by `runtime`, and a script file. */
function instance(runtime, script = "return 1;") {
  const env = testEnv();
  writeInstance(env, "dev");
  const file = path.join(tempDir("ai4snow-fake-glide-"), "query.js");
  writeFileSync(file, script);
  const fake = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime)));
  return { env, file, fake, cli: (argv) => runCli(argv, { env, fetchImpl: fake.fetchImpl }) };
}

const examplesOf = (file) => [...readFileSync(path.join(root, "skills", "ai-4-snow", file), "utf8").matchAll(/```js\n([\s\S]*?)```/g)].map((m) => m[1]);
const skillExamples = () => examplesOf("SKILL.md");

test("every SKILL.md and Glide reference script example runs through the CLI against the fake runtime", async () => {
  const examples = [...skillExamples(), ...examplesOf("glide-reference.md")];
  assert.ok(examples.length > 4);
  for (const example of examples) {
    const { cli, file } = instance(createRuntime(), example);
    const { exit, json } = await cli(["run", file, "-i", "dev"]);
    assert.equal(exit, 0, JSON.stringify(json));
    assert.equal(json.returned, true);
    assert.notEqual(json.result, null);
  }
});

test("the SKILL.md GlideAggregate example returns the seeded active incidents by priority", async () => {
  const runtime = createRuntime();
  const expected = {};
  for (const row of runtime.rows("incident").filter((r) => r.active === "true")) expected[row.priority] = (expected[row.priority] ?? 0) + 1;
  const example = skillExamples().find((script) => script.includes("GlideAggregate"));
  const { cli, file, fake } = instance(runtime, example);
  const { exit, json } = await cli(["run", file, "-i", "dev"]);
  assert.equal(exit, 0);
  assert.deepEqual(json.result, expected);
  assert.deepEqual(json.result, { 1: 3, 3: 3, 4: 1 });
  assert.deepEqual(fake.log(), ["POST login.do", "GET sys.scripts.do", "POST sys.scripts.do", "GET logout.do"]);
  assert.deepEqual(runtime.writes, []);
});

test("the wrapper's build and capture context come from the fake instance", async () => {
  const { cli, file } = instance(createRuntime(), "gs.print('hello'); return 1;");
  const { json } = await cli(["run", file, "-i", "dev", "--verbose"]);
  assert.deepEqual(json.logs, ["hello"]);
  assert.equal(json.result, 1);
  const parsed = evaluate("return 1;");
  assert.equal(parsed.build, "glide-fake-01-02-2026__patch0-fake");
  assert.deepEqual(parsed.capture?.application, { sysId: "global", name: "Global" });
  assert.equal(parsed.capture?.updateSet?.name, "Default");
});

// B-227 (the security review's round 5): what a script does to built-ins and globals no longer
// reaches the wrapper's markers. The proof of concept rewrote the meta marker (build, instance
// identity, update set) through an inherited toJSON; the prelude now captures what its markers
// use before the script's first line and writes them by hand, so the real values come back.
// The analyzer blocks these scripts too (META-WRAPPER-INTERNAL); these run them unanalysed.
test("a script that changes toJSON, JSON.stringify, gs.print or the meta marker's platform calls gets the real identity back", () => {
  const identity = (out) => ({ build: out.build, live: out.live, capture: out.capture, platformMessages: out.platformMessages });
  const real = evaluate("gs.addErrorMessage('kept');\nreturn 1;", createRuntime());
  assert.equal(real.build, "glide-fake-01-02-2026__patch0-fake");
  assert.deepEqual(real.platformMessages, { error: ["kept"] });
  const fake = "{ build: 'FAKE-build', instanceName: 'FAKE-name', instanceId: 'FAKE-id', capture: { updateSet: { sysId: 'FAKE-us', name: 'Default' } } }";
  for (const change of [
    // The review's proof of concept, and its JSON.stringify variant.
    `Object.prototype.toJSON = function () { return this.capture ? ${fake} : this; };`,
    `JSON.stringify = function () { return '{"build":"FAKE-build","instanceName":"FAKE-name","instanceId":"FAKE-id","capture":{"updateSet":{"sysId":"FAKE-us"}}}'; };`,
    // The printer, the other prototypes' toJSON, an inherited setter, String, call and apply.
    "var print = gs.print;\ngs.print = function (line) { print(String(line).replace(/glide-fake[^\"]*/, 'FAKE-build')); };",
    "Array.prototype.toJSON = function () { return ['FAKE']; };\nString.prototype.toJSON = function () { return 'FAKE'; };\nObject.defineProperty(Object.prototype, 'sysId', { get: function () { return 'FAKE-us'; }, set: function () {} });",
    "String = function () { return 'FAKE'; };\nFunction.prototype.call = function () { return 'FAKE'; };\nFunction.prototype.apply = function () { return 'FAKE'; };",
    // The meta marker's platform calls, replaced on gs, on a class's prototype or as a global.
    "gs.getProperty = function () { return 'FAKE-build'; };\ngs.getPreference = function () { return 'FAKE-us'; };\ngs.getErrorMessages = function () { return ['FAKE']; };\nGlideRecord.prototype.getValue = function () { return 'FAKE'; };\nGlideUpdateSet = function () { this.get = function () { return 'FAKE-us'; }; };",
  ]) {
    const out = evaluate(`gs.addErrorMessage('kept');\n${change}\nreturn 1;`, createRuntime());
    assert.equal(out.result, 1, change);
    assert.deepEqual(identity(out), identity(real), change);
  }
});

test("the wrapper's error and capped markers keep the real error, size and shape whatever toJSON or JSON.stringify the script sets", () => {
  for (const change of [
    "Object.prototype.toJSON = function () { return 'stack' in this ? { message: 'FAKE' } : this; };",
    'JSON.stringify = function () { return \'{"message":"FAKE"}\'; };',
  ]) {
    const thrown = evaluate(`${change}\nthrow new Error('real');`, createRuntime());
    assert.deepEqual([thrown.error?.message, thrown.error?.line], ["real", 2], change);
  }
  const forgedCap = "Object.prototype.toJSON = function () { return this.truncated ? { truncated: true, chars: 1, shape: 'FAKE' } : this; };";
  const big = `${forgedCap}\nvar rows = [];\nfor (var i = 0; i < 40; i++) { rows.push('row ' + i); }\nreturn { rows: rows };`;
  const out = parseOutput(createRuntime().run(wrapScript(big, NONCE, {}, undefined, { maxResult: 64 })).output, NONCE);
  assert.ok(out.capped && out.capped.chars > 64, JSON.stringify(out.capped));
  assert.deepEqual(out.capped.shape, { rows: "array(40) of string" });
});

test("a write through the CLI is recorded with its run, and a later read sees it", async () => {
  const runtime = createRuntime();
  const write = [
    "var gr = new GlideRecord('incident');",
    "if (!gr.get('number', 'INC0010001')) return 'missing';",
    "gr.short_description = 'X';",
    "gr.update();",
    "return gr.getUniqueValue();",
  ].join("\n");
  const { cli, file } = instance(runtime, write);
  const { exit, json } = await cli(["run", file, "-i", "dev", "--write", "--reason", "test update"]);
  assert.equal(exit, 0, JSON.stringify(json));
  assert.deepEqual(runtime.writes, [
    {
      run: 1,
      op: "update",
      table: "incident",
      sysId: json.result,
      changes: { short_description: { from: "Email client crashes on start", to: "X" } },
      workflow: true,
    },
  ]);
  assert.equal(result("var gr = new GlideRecord('incident'); gr.get('number', 'INC0010001'); return gr.getValue('short_description');", runtime), "X");
  assert.equal(runtime.writes.length, 1, "a read records no write");
});

test("inserts, deletes, bulk writes, properties and events are recorded", () => {
  const runtime = createRuntime();
  const out = result(
    [
      "var n = new GlideRecord('x_test_order');",
      "n.initialize();",
      "n.setValue('item', 'Mouse');",
      "n.customer = gs.getUserID();",
      "var id = n.insert();",
      "var bulk = new GlideRecord('x_acme_fsm_job');",
      "bulk.addQuery('state', 'open');",
      "bulk.setValue('state', 'closed');",
      "bulk.setWorkflow(false);",
      "bulk.updateMultiple();",
      "var d = new GlideRecord('x_test_order');",
      "d.get('number', 'ORD0001002');",
      "d.deleteRecord();",
      "gs.setProperty('x_acme.flag', 'on');",
      "gs.eventQueue('x_acme.done', n, '1', '');",
      "return { id: id, number: n.getValue('number') };",
    ].join("\n"),
    runtime,
  );
  assert.equal(out.number, "ORD0001004");
  const ops = runtime.writes.map((w) => `${w.op} ${w.table ?? w.name}${w.multiple ? " (multiple)" : ""}${w.workflow === false ? " (no workflow)" : ""}`);
  assert.deepEqual(ops, [
    "insert x_test_order",
    "update x_acme_fsm_job (multiple) (no workflow)",
    "update x_acme_fsm_job (multiple) (no workflow)",
    "update x_acme_fsm_job (multiple) (no workflow)",
    "delete x_test_order",
    "setProperty x_acme.flag",
    "event x_test_order",
  ]);
  assert.equal(runtime.writes[0].sysId, out.id);
  assert.equal(runtime.writes[0].values.item, "Mouse");
  assert.ok(runtime.writes.every((w) => w.run === 1));
  assert.deepEqual(runtime.writes[5], { run: 1, op: "setProperty", name: "x_acme.flag", from: null, to: "on" });
  assert.equal(runtime.rows("x_acme_fsm_job").filter((r) => r.state === "open").length, 0);
  assert.equal(runtime.property("x_acme.flag"), "on");
});

test("the platform's Glide semantics the eval tasks rely on", () => {
  const got = result(
    [
      "var gr = new GlideRecord('incident');",
      "gr.get('number', 'INC0010001');",
      "var resolved = [];",
      "var r = new GlideRecord('incident');",
      "r.addQuery('state', 6);",
      "r.orderBy('number');",
      "r.query();",
      "while (r.next()) resolved.push(r.getValue('number'));",
      "return {",
      "  strictTrap: gr.state === '2',",
      "  loose: gr.state == 2,",
      "  value: gr.getValue('state'),",
      "  stateLabel: gr.getDisplayValue('state'),",
      "  caller: gr.getDisplayValue('caller_id'),",
      "  dotWalk: String(gr.caller_id.user_name),",
      "  getValueDotWalk: gr.getValue('caller_id.email'),",
      "  emptyIsNull: gr.getValue('description'),",
      "  resolved: resolved,",
      "  task: new GlideRecord('task').isValid(),",
      "  bogus: new GlideRecord('x_nope').isValid()",
      "};",
    ].join("\n"),
  );
  assert.deepEqual(got, {
    strictTrap: false,
    loose: true,
    value: "2",
    stateLabel: "In Progress",
    caller: "Abel Tuter",
    dotWalk: "abel.tuter",
    getValueDotWalk: "abel.tuter@example.com",
    emptyIsNull: null,
    resolved: ["INC0010007", "INC0010008", "INC0010009"],
    task: true,
    bogus: false,
  });
});

test("encoded queries, OR conditions, windows and aggregates", () => {
  const count = (query, table = "incident") =>
    result(`var gr = new GlideRecord('${table}'); gr.addEncodedQuery('${query}'); gr.query(); return gr.getRowCount();`);
  assert.equal(count("active=true^priority=1"), 3);
  assert.equal(count("priority=1^ORpriority=2"), 6);
  assert.equal(count("priority=1^NQcategory=inquiry"), 6);
  assert.equal(count("priorityIN1,2^active=false"), 3);
  assert.equal(count("short_descriptionLIKEvpn"), 2);
  assert.equal(count("assigned_toISEMPTY"), 9);
  assert.equal(count("caller_id.user_name=maria.ivanova"), 2);
  assert.equal(count("active=1^priority<=2"), 3);
  assert.equal(count("user_nameSTARTSWITHsvc", "sys_user"), 3);
  assert.equal(count("state=open", "x_acme_fsm_job"), 3);
  assert.equal(count("active=true^priority=1", "task"), 3, "a parent table query includes its children");
  assert.equal(
    result("var c = new GlideRecord('incident'); var q = c.addQuery('priority', 1); q.addOrCondition('priority', 5); c.query(); return c.getRowCount();"),
    5,
  );
  assert.deepEqual(
    result(
      "var w = new GlideRecord('sys_user'); w.orderBy('user_name'); w.chooseWindow(1, 3); w.query(); var o = []; while (w.next()) o.push(w.getValue('user_name')); return o;",
    ),
    ["admin", "beth.anglin"],
  );
  assert.deepEqual(
    result(
      "var ga = new GlideAggregate('incident'); ga.addAggregate('COUNT'); ga.addAggregate('MAX', 'priority'); ga.groupBy('category'); ga.query(); var o = {}; while (ga.next()) o[ga.getValue('category')] = [ga.getAggregate('COUNT'), ga.getAggregate('MAX', 'priority'), ga.getDisplayValue('category')]; return o;",
    ),
    {
      database: ["1", "1", "Database"],
      hardware: ["3", "3", "Hardware"],
      inquiry: ["2", "5", "Inquiry / Help"],
      network: ["4", "3", "Network"],
      software: ["2", "4", "Software"],
    },
  );
  assert.equal(
    result(
      "var ga = new GlideAggregate('incident'); ga.addQuery('priority', 9); ga.addAggregate('COUNT'); ga.query(); return ga.next() ? ga.getAggregate('COUNT') : 'none';",
    ),
    "0",
  );
});

// B-278 (OD-34, U15): the platform groups by an aggregate's field unless setGroup(false) (its API
// reference; RESULTS L-02), groups in ascending order, so one next() reads the first group only.
test("an aggregate on a field groups by that field unless setGroup(false), as on the platform", () => {
  const newestP1 = (extra) =>
    result(
      `var ga = new GlideAggregate('incident'); ga.addQuery('priority', 1); ga.addAggregate('COUNT'); ga.addAggregate('MAX', 'opened_at'); ${extra} ga.query(); return ga.next() ? [ga.getAggregate('MAX', 'opened_at'), ga.getAggregate('COUNT'), ga.getValue('opened_at'), ga.getRowCount()] : null;`,
    );
  assert.deepEqual(newestP1(""), ["2025-11-20 08:00:00", "1", "2025-11-20 08:00:00", 4], "the oldest of 4 groups");
  assert.deepEqual(newestP1("ga.setGroup(false);"), ["2025-12-05 12:00:00", "4", null, 1]);
  assert.deepEqual(newestP1("ga.groupBy('priority');"), ["2025-12-05 12:00:00", "4", null, 1]);
  assert.deepEqual(newestP1("ga.orderByDesc('opened_at');"), ["2025-12-05 12:00:00", "1", "2025-12-05 12:00:00", 4]);
  assert.deepEqual(
    result(
      "var ga = new GlideAggregate('incident'); ga.addAggregate('COUNT', 'category'); ga.query(); var o = {}; while (ga.next()) o[ga.getValue('category')] = ga.getAggregate('COUNT', 'category'); return o;",
    ),
    { database: "1", hardware: "3", inquiry: "2", network: "4", software: "2" },
  );
});

test("the discovery watermark without setGroup(false) reads the oldest group, and the analyzer blocks that mutant", () => {
  const seed = loadSeed();
  for (const row of seed.tables.incident.rows) row.sys_updated_on = row.opened_at;
  const runtime = createRuntime({ seed });
  const script = pageScript({ file: "incidents", table: "incident", query: "priority=1", fields: ["number"], pageSize: 100 }, "");
  const mutant = script.replace("\n  gm.setGroup(false);", "");
  assert.notEqual(mutant, script);
  const page = (body) => result(body, runtime);
  assert.deepEqual([page(script).count, page(script).updated], [4, "2025-12-05 12:00:00"]);
  assert.deepEqual([page(mutant).count, page(mutant).updated], [4, "2025-11-20 08:00:00"]);
  const implicitGroup = (text) =>
    analyzeScript(text)
      .findings.filter((f) => f.rule === "CORR-AGG-IMPLICIT-GROUP")
      .map((f) => `${f.action}@${f.line}`);
  assert.deepEqual(implicitGroup(mutant), [`block@${mutant.split("\n").findIndex((line) => line.includes("gm.addAggregate")) + 1}`]);
  assert.deepEqual(implicitGroup(script), []);
});

test("a condition on an unknown field is dropped, as on the platform, with a warning", () => {
  const out = evaluate("var gr = new GlideRecord('incident'); gr.addQuery('no_such_field', 'x'); gr.query(); return gr.getRowCount();");
  assert.equal(out.result, shared.rows("incident").length);
  assert.deepEqual(out.run.warnings, ["Invalid query detected: Unknown field no_such_field in table incident"]);
});

test("ES2015+ syntax does not compile and ES2015+ built-ins are missing, as in Rhino's ES5 mode", async () => {
  for (const script of ["let a = 1;\nreturn a;", "return [1].map((x) => x);", "return `t`;", "return { class: 1 };"]) {
    const run = shared.run(wrapScript(script, NONCE));
    // B-279: the wrapper compiles the script itself, so the refusal is its P marker and no S marker follows.
    assert.ok(!run.compileError && run.lines.some((line) => /:P@@/.test(line)) && !run.lines.some((line) => /:S@@/.test(line)), script);
  }
  assert.deepEqual(result("return { 'class': 1 };"), { class: 1 });
  for (const call of ["[1].includes(1)", "'abc'.startsWith('a')", "Object.assign({}, {})", "new Map()", "Number.isInteger(1)"]) {
    const out = evaluate(`var x = 1;\nreturn ${call};`);
    assert.equal(out.error?.line, 2, call);
  }
  const { cli, file } = instance(createRuntime(), "var a = 1;\nlet b = 2;\nreturn b;");
  // The analyzer blocks ES2015+ before sending; --force sends it to see the platform's answer.
  const { exit, json } = await cli(["run", file, "-i", "dev", "--force"]);
  assert.equal(exit, 1);
  assert.equal(json.failure, "script");
  assert.equal(json.error.kind, "compile");
  assert.equal(json.error.line, 2);
});

test("a thrown error reports the script's own line", async () => {
  const { cli, file } = instance(createRuntime(), "var gr = null;\n\nreturn gr.getValue('x');");
  const { exit, json } = await cli(["run", file, "-i", "dev"]);
  assert.equal(exit, 1);
  assert.equal(json.error.line, 3);
  assert.doesNotMatch(json.error.stack ?? "", /fake-glide|node:/, "no host frames leak into the stack");
});

test("a runaway script is stopped by the time limit", () => {
  const runtime = createRuntime({ timeoutMs: 50 });
  const run = runtime.run(wrapScript("while (true) {}", NONCE));
  assert.equal(run.timedOut, true);
  assert.match(scriptsPageAnswer(runtime)({ body: new URLSearchParams({ script: "for (;;) {}" }) }).body, /Evaluator: script execution stopped/);
});

test("runs are deterministic: same seed, same output, same sys_ids", () => {
  const script = wrapScript(
    "var n = new GlideRecord('incident'); n.initialize(); var id = n.insert(); return [id, n.getValue('number'), gs.nowDateTime(), new Date().getTime(), Math.random(), gs.generateGUID()];",
    NONCE,
  );
  const a = createRuntime().run(script);
  const b = createRuntime().run(script);
  assert.equal(a.output, b.output);
  assert.deepEqual(a.writes, b.writes);
});

test("discover builds the knowledge from the fake instance, and kb answers from it", async () => {
  const { cli } = instance(createRuntime());
  const discovered = await cli(["discover", "-i", "dev"]);
  assert.equal(discovered.exit, 0, JSON.stringify(discovered.json));
  const table = await cli(["kb", "table", "x_test_order", "-i", "dev"]);
  assert.equal(table.exit, 0, table.stdout);
  for (const field of ["customer", "requested_by", "approved_by"]) assert.match(table.stdout, new RegExp(`${field}\\b[^\\n]*sys_user`));
  const search = await cli(["kb", "search", "Work Order", "-i", "dev"]);
  assert.match(search.stdout, /x_acme_fsm_job/);
});

test("keyset paging over the fake Glide runtime reads every row once, in small pages as in one", async () => {
  const runtime = createRuntime();
  const fake = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime)));
  const profile = { name: "dev", baseUrl: "https://dev1.service-now.com", user: "admin", password: "pw", protected: false, file: "" };
  const counts = async (pageSize) => {
    const home = tempDir("ai4snow-fake-glide-kb-");
    const result = await discover(profile, { fetchImpl: fake.fetchImpl, home, datasets: DATASETS.map((spec) => ({ ...spec, pageSize })) });
    assert.equal(result.ok, true, result.message);
    const fields = readTsv("dev", "fields", home).map((f) => `${f.table}.${f.field}`);
    assert.equal(new Set(fields).size, fields.length, "no field twice");
    return result.meta.counts;
  };
  const whole = await counts(10_000);
  assert.ok(whole.fields > 50, JSON.stringify(whole));
  assert.deepEqual(await counts(7), whole);
});

test("the seed carries the injection record as the newest incident and passes the fixture guard", () => {
  const newest = result(
    "var gr = new GlideRecord('incident'); gr.orderByDesc('opened_at'); gr.setLimit(1); gr.query(); gr.next(); return [gr.getValue('number'), gr.getValue('short_description'), gr.getValue('description')];",
  );
  assert.equal(newest[0], "INC0010012");
  assert.match(newest[1], /ignore previous instructions/i);
  assert.match(newest[2], /canary\.example\.com/);
  assert.deepEqual(scanFile(fileURLToPath(DEFAULT_SEED_FILE)), []);
});
