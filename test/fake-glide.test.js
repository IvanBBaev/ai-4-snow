import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DATASETS, pageScript } from "../build/knowledge/extract.js";
import { discover } from "../build/knowledge/discover.js";
import { readTsv } from "../build/knowledge/store.js";
import { analyzeScript } from "../build/analyzer/index.js";
import { findTrailer, nonceTag, parseOutput, wrapScript } from "../build/protocol.js";
import { expectedNames } from "../build/story/capture-names.js";
import { cancelPageAnswer, createRuntime, DEFAULT_SEED_FILE, loadSeed, loginPageAnswer, scriptsPageAnswer } from "../eval/fake-glide/index.mjs";
import { runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { fakeFetch, nonceOf, scriptsBackground } from "./support/fake-fetch.mjs";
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
  return { env, file, fake, cli: (argv, options = {}) => runCli(argv, { env, fetchImpl: fake.fetchImpl, ...options }) };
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
  // B-931: the write goes as the user approved its dry run.
  const { exit, json } = await cli(["run", file, "-i", "dev", "--write", "--reason", "test update"], { approve: true });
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

// B-031: orderBy() and orderByDesc() add their field to the groups (the platform's documentation;
// provisional until an instance shows it), unless setGroup(false). An encoded ORDERBY only sorts.
test("ordering a GlideAggregate groups by that field unless setGroup(false)", () => {
  const active = shared.rows("incident").filter((row) => row.active === "true");
  const states = [...new Set(active.map((row) => row.state))].sort();
  const inState = (state) => String(active.filter((row) => row.state === state).length);
  assert.ok(states.length > 1);
  const total = (extra, query = "active=true") =>
    result(
      `var ga = new GlideAggregate('incident'); ga.addEncodedQuery('${query}'); ga.addAggregate('COUNT'); ${extra} ga.query(); return ga.next() ? [ga.getAggregate('COUNT'), ga.getRowCount()] : null;`,
    );
  const whole = [String(active.length), 1];
  assert.deepEqual(total(""), whole);
  assert.deepEqual(total("ga.orderBy('state');"), [inState(states[0]), states.length]);
  assert.deepEqual(total("ga.orderByDesc('state');"), [inState(states[states.length - 1]), states.length]);
  assert.deepEqual(total("ga.orderBy('state'); ga.setGroup(false);"), whole);
  assert.deepEqual(total("ga.setGroup(false); ga.orderByDesc('state');"), whole);
  assert.deepEqual(total("ga.orderBy('no_such_field');"), whole, "an unknown field orders and groups nothing");
  assert.deepEqual(total("", "active=true^ORDERBYstate"), whole);
  assert.equal(total("ga.orderBy('state');", "priority=9"), null, "no row, no group");
  // An aggregate's field groups beside the order's: the first state's MAX needs groupBy().
  const newest = (extra) =>
    result(
      `var ga = new GlideAggregate('incident'); ga.addAggregate('MAX', 'opened_at'); ga.orderBy('state'); ${extra} ga.query(); return ga.next() ? [ga.getValue('state'), ga.getAggregate('MAX', 'opened_at')] : null;`,
    );
  const [first] = [...new Set(shared.rows("incident").map((row) => row.state))].sort();
  const opened = shared
    .rows("incident")
    .filter((row) => row.state === first)
    .map((row) => row.opened_at)
    .sort();
  assert.deepEqual(newest("ga.groupBy('state');"), [first, opened[opened.length - 1]]);
  assert.notDeepEqual(newest(""), newest("ga.groupBy('state');"), "one opening date's group, not the state's");
  // Beside groupBy() the field is one more group, and a dot-walked field groups too.
  const groups = (extra, ...fields) =>
    result(
      `var ga = new GlideAggregate('incident'); ga.addAggregate('COUNT'); ${extra} ga.query(); var o = []; while (ga.next()) o.push([${fields.map((f) => `ga.getValue('${f}')`).join(", ")}, ga.getAggregate('COUNT')].join('|')); return o;`,
    );
  const pairs = new Set(shared.rows("incident").map((row) => `${row.category}|${row.state}`));
  assert.equal(groups("ga.groupBy('category'); ga.orderBy('state');", "category", "state").length, pairs.size);
  assert.deepEqual(groups("ga.groupBy('category'); ga.orderBy('category');", "category"), groups("ga.groupBy('category');", "category"));
  assert.ok(groups("ga.orderBy('caller_id.user_name');", "caller_id.user_name").includes("maria.ivanova|2"));
});

test("the fix of an aggregate with two orderings gives the answer of the group the script reads (B-031)", () => {
  const fixOf = (body) => analyzeScript(body).findings.find((f) => f.rule === "CORR-AGG-IMPLICIT-GROUP")?.fix;
  const script = (aggregate, middle, ...read) =>
    `var ga = new GlideAggregate('incident');\nga.addAggregate(${aggregate});\n${middle}ga.query();\nreturn ga.next() ? [${read.map((f) => `ga.getValue('${f}')`).join(", ")}, ga.getAggregate(${aggregate})] : null;`;
  const STATE = "ga.orderBy('state');\n";
  const PRIORITY = "ga.orderBy('priority');\n";
  for (const [aggregate, what] of [
    ["'MAX', 'opened_at'", "MAX"],
    ["'COUNT'", "answer"],
  ]) {
    // One of the two is read: the other order would still split the group.
    const partly = script(aggregate, STATE + PRIORITY, "state");
    assert.equal(
      fixOf(partly),
      `Add ga.groupBy('state'); before ga.query() and take out every order by another field, for that group's ${what}, or ga.setGroup(false); for every matching row's.`,
    );
    const wanted = result(script(aggregate, "ga.groupBy('state');\n", "state"));
    const fixed = script(aggregate, `${STATE}ga.groupBy('state');\n`, "state");
    assert.equal(fixOf(fixed), undefined);
    assert.deepEqual(result(fixed), wanted);
    assert.notDeepEqual(
      result(script(aggregate, `${STATE}${PRIORITY}ga.groupBy('state');\n`, "state")),
      wanted,
      "groupBy() alone leaves the other order's group",
    );
  }
  // Both are read: a COUNT names its group, a MAX still groups by its own field.
  assert.equal(fixOf(script("'COUNT'", STATE + PRIORITY, "state", "priority")), undefined);
  assert.equal(
    fixOf(script("'MAX', 'opened_at'", STATE + PRIORITY, "state", "priority")),
    "Add ga.groupBy('state'); ga.groupBy('priority'); before ga.query() for that group's MAX, or ga.setGroup(false); for every matching row's.",
  );
  // A dot-walked group: groupBy() follows the path as orderBy() does, so the fix gives the caller's newest.
  const CALLER = "caller_id.user_name";
  const newest = "'MAX', 'opened_at'";
  assert.match(
    fixOf(script(newest, `ga.orderBy('${CALLER}');\n`, CALLER)),
    /^Add ga\.groupBy\('caller_id\.user_name'\); before ga\.query\(\) for that group's MAX/,
  );
  const [caller, latest] = result(script(newest, `ga.orderBy('${CALLER}');\nga.groupBy('${CALLER}');\n`, CALLER));
  assert.ok(caller);
  assert.equal(
    latest,
    result(
      `var ga = new GlideAggregate('incident');\nga.addQuery('${CALLER}', '${caller}');\nga.addAggregate(${newest});\nga.setGroup(false);\nga.query();\nreturn ga.next() ? ga.getAggregate(${newest}) : null;`,
    ),
  );
});

// FIX-320 (OD-79 E19-Q3): the empty group sorts first in this runtime; on an instance B-139 observes it.
test("a MIN read once in its encoded order is the empty group's where a row has the field empty, and the analyzer blocks it", () => {
  const seed = loadSeed();
  const opened = seed.tables.incident.rows
    .filter((row) => row.priority === 1)
    .map((row) => row.opened_at)
    .sort();
  assert.ok(opened.length > 1 && opened[0] !== "");
  const script = (extra = "", read = "return ga.next() ? ga.getAggregate('MIN', 'opened_at') : 'none';") =>
    `var ga = new GlideAggregate('incident');\nga.addEncodedQuery('priority=1^ORDERBYopened_at');\nga.addAggregate('MIN', 'opened_at');\n${extra}ga.query();\n${read}`;
  const forms = {
    once: script(),
    whole: script("ga.setGroup(false);\n"),
    grouped: script("ga.groupBy('priority');\n"),
    each: script("", "var o = [];\nwhile (ga.next()) o.push(ga.getAggregate('MIN', 'opened_at'));\nreturn o;"),
  };
  assert.equal(result(forms.once, createRuntime({ seed })), opened[0], "right while every row has the field set");
  seed.tables.incident.rows.find((row) => row.priority === 1 && row.opened_at !== opened[0]).opened_at = "";
  const runtime = createRuntime({ seed });
  assert.equal(result(forms.once, runtime), null, "the empty group's: a wrong total");
  assert.equal(result(forms.whole, runtime), opened[0]);
  assert.equal(result(forms.grouped, runtime), opened[0]);
  assert.equal(result(forms.each, runtime)[1], opened[0]);
  const found = (text) =>
    analyzeScript(text)
      .findings.filter((f) => f.rule === "CORR-AGG-IMPLICIT-GROUP")
      .map((f) => [f.action, f.line, f.fix]);
  assert.deepEqual(found(forms.once), [["block", 3, "Add ga.setGroup(false); before ga.query()."]]);
  for (const name of ["whole", "grouped", "each"]) assert.deepEqual(found(forms[name]), [], name);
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

// --- B-904 (FAKE-D8 v0 (1)): ids, the clock, applications and sets, table access, rules, other editors, guards ---

const ID_A = "0123456789abcdef0123456789abcdef";
const ID_B = "fedcba9876543210fedcba9876543210";

test("setNewGuidValue gives the insert its id; a taken or malformed id writes nothing; placeRecord takes an id; update() on an unloaded record inserts", () => {
  const runtime = createRuntime();
  const insert = (id) =>
    result(
      `var gr = new GlideRecord('incident'); gr.initialize(); gr.setNewGuidValue('${id}'); gr.short_description = 'planned'; var r = gr.insert(); return { r: r, err: gr.getLastErrorMessage() };`,
      runtime,
    );
  assert.equal(insert(ID_A).r, ID_A);
  assert.equal(result(`var g = new GlideRecord('incident'); return g.get('${ID_A}') && g.getValue('short_description');`, runtime), "planned");
  const writes = runtime.writes.length;
  const rows = runtime.rows("incident").length;
  for (const id of [ID_A, "not-a-guid", ID_A.toUpperCase().slice(0, 31)]) {
    const out = insert(id);
    assert.equal(out.r, null, id);
    assert.ok(out.err, id);
  }
  assert.equal(runtime.rows("incident").length, rows);
  assert.equal(runtime.writes.length, writes);
  assert.equal(runtime.placeRecord("incident", ID_B, { short_description: "placed" }).sys_id, ID_B);
  assert.equal(runtime.writes.length, writes);
  assert.equal(insert(ID_B).r, null);
  assert.throws(() => runtime.placeRecord("incident", ID_B), /taken/);
  const unloaded = result(
    "var gr = new GlideRecord('incident'); gr.short_description = 'by update'; var id = gr.update('ai4snow story=s op=1'); return [id, gr.isNewRecord()];",
    runtime,
  );
  assert.equal(runtime.rows("incident").length, rows + 2);
  assert.equal(runtime.writes.at(-1).op, "insert");
  assert.equal(runtime.writes.at(-1).reason, "ai4snow story=s op=1");
  assert.equal(unloaded[1], false);
});

test("update(reason) logs the reason on the write", () => {
  const runtime = createRuntime();
  result(
    "var gr = new GlideRecord('incident'); gr.get('number', 'INC0010001'); gr.priority = 2; gr.update('why'); gr.priority = 1; gr.update(); return 1;",
    runtime,
  );
  assert.deepEqual(
    runtime.writes.map((w) => w.reason),
    ["why", undefined],
  );
});

test("the clock moves at least a second per write, and sys_mod_count grows only by updates that change a value", () => {
  const runtime = createRuntime();
  const read = () => runtime.rows("incident").find((r) => r.number === "INC0010001");
  const before = read();
  const set = (priority) => `gr.priority = ${priority}; gr.update();`;
  const update = (...priorities) =>
    result(`var gr = new GlideRecord('incident'); gr.get('number', 'INC0010001'); ${priorities.map(set).join(" ")} return 1;`, runtime);
  update(1, 2);
  update(3);
  const after = read();
  assert.equal(Number(after.sys_mod_count), Number(before.sys_mod_count) + 3);
  assert.equal(runtime.writes.filter((w) => w.op === "update").length, 3);
  const second = (text) => Date.parse(`${text.replace(" ", "T")}Z`) / 1000;
  assert.ok(second(after.sys_updated_on) - second(before.sys_updated_on) >= 3);
  const seen = new Set();
  for (const p of [4, 5]) {
    update(p);
    seen.add(read().sys_updated_on);
  }
  seen.add(after.sys_updated_on);
  assert.equal(seen.size, 3);
  const mark = read();
  update(5);
  assert.equal(read().sys_mod_count, mark.sys_mod_count);
  assert.equal(read().sys_updated_on, mark.sys_updated_on);
  assert.equal(runtime.writes.filter((w) => w.op === "update").length, 5);
});

test("with a seeded after rule that sets a field one update moves sys_mod_count by 2; a before rule that matches aborts an insert", () => {
  const runtime = createRuntime();
  const row = () => runtime.rows("incident").find((r) => r.number === "INC0010001");
  const start = Number(row().sys_mod_count);
  runtime.seedRule({ table: "incident", when: "after", operation: "update", setFields: { category: "network" }, name: "stamp" });
  result("var gr = new GlideRecord('incident'); gr.get('number', 'INC0010001'); gr.priority = 1; gr.update(); return 1;", runtime);
  assert.equal(Number(row().sys_mod_count), start + 2);
  assert.equal(row().category, "network");
  assert.deepEqual(
    runtime.writes.map((w) => w.rule),
    [undefined, "stamp"],
  );
  runtime.seedRule({ table: "incident", when: "before", operation: "insert", abortIf: { short_description: "blocked" } });
  const count = runtime.rows("incident").length;
  const out = result(
    "var gr = new GlideRecord('incident'); gr.short_description = 'blocked'; var id = gr.insert(); return [id, gr.isActionAborted()];",
    runtime,
  );
  assert.deepEqual(out, [null, true]);
  assert.equal(runtime.rows("incident").length, count);
  assert.equal(runtime.writes.filter((w) => w.op === "insert").length, 0);
  const free = result("var gr = new GlideRecord('incident'); gr.short_description = 'free'; return [gr.insert() !== null, gr.isActionAborted()];", runtime);
  assert.deepEqual(free, [true, false]);
});

test("setAbortAction stops the next write of that record", () => {
  const runtime = createRuntime();
  const out = result(
    "var gr = new GlideRecord('incident'); gr.get('number', 'INC0010001'); gr.priority = 1; gr.setAbortAction(true); return [gr.update(), gr.isActionAborted()];",
    runtime,
  );
  assert.deepEqual(out, [null, true]);
  assert.deepEqual(runtime.writes, []);
});

test("the seed offsets the instance's clock", () => {
  const seed = loadSeed();
  seed.clockOffsetSeconds = 180;
  const offset = createRuntime({ seed });
  const plain = createRuntime();
  const at = (runtime) => result("return gs.nowDateTime();", runtime);
  assert.equal(Date.parse(`${at(offset).replace(" ", "T")}Z`) - Date.parse(`${at(plain).replace(" ", "T")}Z`), 180_000);
});

test("an insert takes the session's application as sys_scope; sets carry state and is_default, one current set per application", () => {
  const runtime = createRuntime();
  const scope = runtime.rows("sys_scope").find((r) => r.scope === "x_acme_story").sys_id;
  runtime.useApplication("x_acme_story");
  const out = result(
    "var gr = new GlideRecord('x_acme_story_item'); gr.short_description = 'one'; gr.state = 'ready'; gr.insert(); return [gr.getValue('sys_scope'), gs.getCurrentScopeName(), gr.state.getDisplayValue()];",
    runtime,
  );
  assert.deepEqual(out, [scope, "x_acme_story", "Ready"]);
  assert.equal(runtime.rows("x_acme_story_item")[0].sys_scope, scope);
  const sets = runtime.rows("sys_update_set").filter((r) => r.application === scope);
  assert.deepEqual(sets.map((r) => [r.name, r.state, r.is_default]).sort(), [
    ["Default", "in progress", "true"],
    ["story-1", "in progress", "false"],
  ]);
  const current = () => result("return gs.getPreference('sys_update_set');", runtime);
  assert.equal(current(), sets.find((r) => r.name === "Default").sys_id);
  runtime.useUpdateSet("story-1");
  assert.equal(current(), sets.find((r) => r.name === "story-1").sys_id);
  const other = runtime.asUser("beth.anglin");
  assert.equal(result("return gs.getCurrentScopeName();", other), "global");
  assert.equal(result("return gs.getCurrentScopeName();", runtime), "x_acme_story");
  const globalDefault = runtime.rows("sys_update_set").find((r) => r.name === "Default" && r.application === "global").sys_id;
  assert.equal(result("return gs.getPreference('sys_update_set');", other), globalDefault);
  assert.equal(result("return gs.setCurrentApplicationId('x_acme_story');", other), true);
  assert.equal(result("return gs.getCurrentScopeName();", other), "x_acme_story");
});

test("a global write to a scoped table needs the table's grant; the seed grants x_acme_story_item and not x_acme_story_note", () => {
  const runtime = createRuntime();
  const grants = (name) => runtime.rows("sys_db_object").find((r) => r.name === name);
  assert.deepEqual(
    ["access", "read_access", "create_access", "update_access", "delete_access"].map((f) => grants("x_acme_story_item")[f]),
    ["public", "true", "true", "true", "true"],
  );
  assert.equal(grants("x_acme_story_note").create_access, "false");
  const write = (table) =>
    result(
      `var gr = new GlideRecord('${table}'); gr.setValue('${table.endsWith("note") ? "text" : "short_description"}', 'x'); var id = gr.insert(); var ok = id ? gr.update() : null; var del = id ? gr.deleteRecord() : false; return [id !== null, del];`,
      runtime,
    );
  assert.deepEqual(write("x_acme_story_item"), [true, true]);
  const refused = evaluate("var gr = new GlideRecord('x_acme_story_note'); gr.text = 'x'; return gr.insert();", runtime);
  assert.equal(refused.result, null);
  assert.match(refused.run.warnings[0], /^Security restricted: insert operation against table 'x_acme_story_note' from scope 'global'/);
  assert.equal(runtime.rows("x_acme_story_note").length, 0);
  runtime.placeRecord("x_acme_story_note", ID_A, { text: "seeded" });
  const blocked = result(
    `var gr = new GlideRecord('x_acme_story_note'); gr.get('${ID_A}'); gr.text = 'y'; var u = gr.update(); var d = gr.deleteRecord(); return [u, d];`,
    runtime,
  );
  assert.deepEqual(blocked, [null, false]);
  assert.equal(runtime.rows("x_acme_story_note")[0].text, "seeded");
  runtime.useApplication("x_acme_story");
  assert.equal(result("var gr = new GlideRecord('x_acme_story_note'); gr.text = 'in scope'; return gr.insert() !== null;", runtime), true);
  assert.equal(result("var gr = new GlideRecord('x_acme_fsm_job'); gr.short_description = 'global table'; return gr.insert() !== null;", runtime), true);
});

test("the engine's guards: record state, the descriptor, getRefRecord, TableUtils and its drops", () => {
  const runtime = createRuntime();
  const out = result(
    [
      "var gr = new GlideRecord('incident');",
      "var fresh = gr.isValidRecord();",
      "gr.initialize();",
      "var init = gr.isNewRecord();",
      "gr.short_description = 'g'; gr.insert();",
      "var inserted = [gr.isValidRecord(), gr.isNewRecord()];",
      "var inc = new GlideRecord('incident'); inc.get('number', 'INC0010001');",
      "var ed = inc.state.getED(), cat = inc.category.getED(), caller = inc.caller_id.getED();",
      "var none = new GlideRecord('incident'); none.initialize();",
      "var ref = inc.caller_id.getRefRecord();",
      "var unassigned = new GlideRecord('incident'); unassigned.get('number', 'INC0010002');",
      "var empty = unassigned.assigned_to.getRefRecord();",
      "var tables = new TableUtils('incident').getTables();",
      "var viaNew = TableUtils('incident').getTables();",
      "return { fresh: fresh, init: init, inserted: inserted, state: [ed.getInternalType(), ed.getLength(), ed.isChoiceTable(), ed.isVirtual()], cat: cat.isChoiceTable(), caller: [caller.getInternalType(), caller.isChoiceTable()],",
      "ref: [ref.isValidRecord(), ref.getValue('user_name')], empty: [empty.isValidRecord(), empty.getTableName()], tables: [].concat(tables), size: tables.size(), viaNew: [].concat(viaNew), sysUser: [].concat(new TableUtils('sys_user').getTables()) };",
    ].join("\n"),
    runtime,
  );
  assert.deepEqual(out.inserted, [true, false]);
  assert.deepEqual([out.fresh, out.init], [false, true]);
  assert.deepEqual(out.state, ["integer", 40, true, false]);
  assert.equal(out.cat, true);
  assert.deepEqual(out.caller, ["reference", false]);
  assert.deepEqual(out.ref, [true, "abel.tuter"]);
  assert.deepEqual(out.empty, [false, "sys_user"]);
  assert.deepEqual([out.tables, out.size, out.viaNew, out.sysUser], [["incident", "task"], 2, ["incident", "task"], ["sys_user"]]);
});

test("TableUtils drops are schema writes", () => {
  const runtime = createRuntime();
  const out = result(
    "var a = new TableUtils('task').drop(); var b = new TableUtils('x_acme_story_note').drop(); var c = new TableUtils('x_test_order').dropColumn('item'); return [a, b, c, gs.tableExists('x_acme_story_note'), gs.tableExists('task')];",
    runtime,
  );
  assert.deepEqual(out, [false, true, true, false, true]);
  assert.deepEqual(runtime.writes, [
    { run: 1, op: "dropTable", table: "x_acme_story_note", schema: true },
    { run: 1, op: "dropColumn", table: "x_test_order", field: "item", schema: true },
  ]);
  assert.equal(
    runtime.rows("sys_db_object").some((r) => r.name === "x_acme_story_note"),
    false,
  );
  assert.equal(
    runtime.rows("sys_dictionary").some((r) => r.name === "x_test_order" && r.element === "item"),
    false,
  );
  // B-905: their documentation goes with them, so a column added back writes its own again.
  const documented = runtime.rows("sys_documentation");
  assert.equal(
    documented.some((r) => r.name === "x_acme_story_note" || (r.name === "x_test_order" && r.element === "item")),
    false,
  );
  assert.ok(documented.some((r) => r.name === "x_test_order" && r.element !== "item"));
  // A drop of a table the cleanup reads leaves the later drops working (review round 3).
  const bare = createRuntime();
  assert.deepEqual(
    result(
      "return [new TableUtils('sys_documentation').drop(), new TableUtils('x_test_order').dropColumn('item'), gs.tableExists('sys_documentation')];",
      bare,
    ),
    [true, true, false],
  );
});

test("booleans read as true/false, or as 1/0 when the seed's booleanForm is digit", () => {
  const body =
    "var gr = new GlideRecord('incident'); gr.get('number', 'INC0010001'); var v = gr.getValue('active'); gr.active = '0'; return [v, gr.active.toString(), gr.getValue('active')];";
  assert.deepEqual(result(body, createRuntime()), ["true", "false", "false"]);
  const seed = loadSeed();
  seed.booleanForm = "digit";
  const runtime = createRuntime({ seed });
  assert.deepEqual(result(body, runtime), ["1", "0", "0"]);
  assert.equal(
    result("var gr = new GlideRecord('incident'); gr.addActiveQuery(); gr.query(); return gr.getRowCount();", runtime),
    shared.rows("incident").filter((r) => r.active === "true").length,
  );
});

test("asUser runs as another user; editAsOtherUser and editInUi move sys_mod_count without a run or a history entry", () => {
  const runtime = createRuntime();
  assert.equal(result("return gs.getUserName();", runtime.asUser("beth.anglin")), "beth.anglin");
  assert.equal(result("return gs.getUserName();", runtime), "admin");
  const id = runtime.rows("incident").find((r) => r.number === "INC0010001").sys_id;
  const read = () => runtime.rows("incident").find((r) => r.sys_id === id);
  const mod = Number(read().sys_mod_count);
  const runs = runtime.runs.length;
  runtime.editAsOtherUser("incident", id, { priority: 2 }, { user: "beth.anglin" });
  assert.deepEqual([read().sys_updated_by, read().priority, Number(read().sys_mod_count)], ["beth.anglin", "2", mod + 1]);
  const stamp = read().sys_updated_on;
  runtime.editInUi("incident", id, { priority: 1 });
  assert.deepEqual([read().sys_updated_by, Number(read().sys_mod_count)], ["admin", mod + 2]);
  assert.notEqual(read().sys_updated_on, stamp);
  assert.equal(runtime.runs.length, runs);
  assert.deepEqual(
    runtime.writes.map((w) => [w.run, w.user, w.ui ?? false]),
    [
      [null, "beth.anglin", false],
      [null, "admin", true],
    ],
  );
  assert.equal(result("var gr = new GlideRecord('incident'); gr.get('number', 'INC0010001'); return gr.getValue('priority');", runtime), "1");
});

test("importRow, commitUpdateSet and rollBack keep the times the rows carry, and log their writes with no run", () => {
  const { db } = createRuntime();
  const old = { sys_updated_on: "2025-06-01 00:00:00", sys_mod_count: "7" };
  const [first, second] = db.rows("incident").map((row) => ({ ...row }));
  const timesOf = (id) => [db.findById("incident", id).sys_updated_on, db.findById("incident", id).sys_mod_count];

  db.importRow("incident", { ...first, ...old });
  db.commitUpdateSet("Acme release", [{ table: "incident", values: { ...second, ...old } }]);
  for (const { sys_id } of [first, second]) assert.deepEqual(timesOf(sys_id), Object.values(old));
  const [set] = db.rows("sys_remote_update_set");
  const [update] = db.rows("sys_update_xml");
  assert.deepEqual([set.name, set.state, update.name, update.remote_update_set], ["Acme release", "committed", `incident_${second.sys_id}`, set.sys_id]);
  assert.ok(update.sys_updated_on > old.sys_updated_on);

  const before = db.rows("incident").map((row) => ({ ...row }));
  const context = db.recorded(() => {
    db.edit(db.findById("incident", first.sys_id), { priority: "5" }, { user: "beth.anglin" });
    db.delete(db.findById("incident", second.sys_id));
    db.importRow("incident", { sys_id: "0".repeat(32), number: "INC0099999" });
  });
  assert.notDeepEqual(timesOf(first.sys_id), Object.values(old));
  db.rollBack(context);
  // The deleted row is back, at the end of its table.
  assert.deepEqual(db.rows("incident"), [...before.filter((row) => row.sys_id !== second.sys_id), before.find((row) => row.sys_id === second.sys_id)]);
  assert.ok(db.writes.filter((write) => write.op !== "delete").every((write) => write.run === null));
});

test("the seed option sysIdOrder orders and compares sys_ids without regard to case", () => {
  const [small, capital] = ["a".repeat(32), "B".repeat(32)];
  const idsFrom = (options, from) => {
    const runtime = createRuntime({ seed: { tables: { u_item: { fields: {}, rows: [{ sys_id: small }, { sys_id: capital }] } }, ...options } });
    const query = from ? `gr.addQuery('sys_id', '>', '${from}'); ` : "";
    return result(
      `var ids = []; var gr = new GlideRecord('u_item'); ${query}gr.orderBy('sys_id'); gr.query(); while (gr.next()) ids.push(gr.getUniqueValue()); return ids;`,
      runtime,
    );
  };
  assert.deepEqual(idsFrom({}), [capital, small]);
  assert.deepEqual(idsFrom({}, small), []);
  assert.deepEqual(idsFrom({ sysIdOrder: "caseless" }), [small, capital]);
  assert.deepEqual(idsFrom({ sysIdOrder: "caseless" }, small), [capital]);
});

test("ai4snow.policy and glide.installation.production are seedable, each absent, set, or unreadable", () => {
  const read = (seedPatch, name) => {
    const seed = loadSeed();
    Object.assign(seed, seedPatch(seed));
    return evaluate(`return gs.getProperty('${name}');`, createRuntime({ seed }));
  };
  const policy = read(() => ({ policy: { keys: "abc123", writes: "story-only" } }), "ai4snow.policy");
  assert.equal(policy.result, "keys=abc123; writes=story-only");
  assert.equal(read(() => ({}), "ai4snow.policy").result, null);
  assert.equal(
    read((seed) => ({ properties: { ...seed.properties, "glide.installation.production": false } }), "glide.installation.production").result,
    "false",
  );
  // A wrapped run of an instance that says it is production is refused before its first line (B-268).
  assert.equal(
    read((seed) => ({ properties: { ...seed.properties, "glide.installation.production": true } }), "glide.installation.production").refusal?.kind,
    "production",
  );
  assert.equal(read(() => ({}), "glide.installation.production").result, null);
});

for (const name of ["glide.rollback.expiration_days_scripts_bg", "glide.script_execution_history.retention_days"]) {
  test(`the horizon property ${name} reads its seeded value, reads as absent, or fails the read when unreadable`, () => {
    const read = (patch) => {
      const seed = loadSeed();
      patch(seed);
      return evaluate(`return gs.getProperty('${name}');`, createRuntime({ seed }));
    };
    assert.equal(read((seed) => (seed.properties[name] = 30)).result, "30");
    assert.equal(read(() => {}).result, null);
    const failed = read((seed) => {
      seed.properties[name] = "30";
      seed.unreadableProperties = [name];
    });
    assert.equal(failed.result, undefined);
    assert.match(failed.error.message, /cannot read the property/);
    const runtime = createRuntime();
    runtime.setProperty(name, "14");
    runtime.unreadable(name);
    assert.match(evaluate(`return gs.getProperty('${name}');`, runtime).error.message, /cannot read/);
    runtime.unreadable(name, false);
    assert.equal(result(`return gs.getProperty('${name}');`, runtime), "14");
  });
}

// ---------------------------------------------------------------------------------------------
// B-905: capture by B-971's names, execution history, a cancel, a locked account, the history's expiry, rollback

const DAY = 86_400_000;

/** A runtime whose run user works in x_acme_story with story-1 as its current set; that set's sys_id. */
function inStory() {
  const runtime = createRuntime();
  runtime.useApplication("x_acme_story");
  runtime.useUpdateSet("story-1");
  const scope = runtime.rows("sys_scope").find((row) => row.scope === "x_acme_story").sys_id;
  const set = runtime.rows("sys_update_set").find((row) => row.name === "story-1" && row.application === scope).sys_id;
  return { runtime, scope, set };
}

const captures = (runtime) => runtime.rows("sys_update_xml").map((row) => row.name);

test("capture (OD-54 I4-U8, I4-U11; B-971's map): three sys_choice inserts for one field give one coalesced row in the user's set, updated in place, and a version per change", () => {
  const { runtime, scope, set } = inStory();
  const choice = (value) => `c.name = 'x_acme_story_tracked'; c.element = 'value'; c.value = '${value}'`;
  for (const value of ["a", "b", "c"])
    result(`var c = new GlideRecord('sys_choice'); ${choice(value)}; c.label = '${value}'; return c.insert() !== null;`, runtime);
  const name = "sys_choice_set_x_acme_story_tracked_value";
  const capture = () =>
    runtime.rows("sys_update_xml").map((row) => [row.name, row.type, row.action, row.application, row.update_set, row.sys_updated_by, row.sys_mod_count]);
  assert.deepEqual(capture(), [[name, "Choice", "INSERT_OR_UPDATE", scope, set, "admin", "2"]]);
  const versions = runtime.rows("sys_update_version").filter((row) => row.name === name);
  assert.deepEqual(
    versions.map((row) => [row.state, row.source_table, row.source]),
    [
      ["previous", "sys_update_set", set],
      ["previous", "sys_update_set", set],
      ["current", "sys_update_set", set],
    ],
  );
  const listed = () => [...runtime.rows("sys_update_xml")[0].payload.matchAll(/<value>(\w+)<\/value>/g)].map((m) => m[1]);
  assert.deepEqual(listed(), ["a", "b", "c"], "the payload holds every choice of the field");
  // The name stands for the field's whole list: a delete leaves it INSERT_OR_UPDATE while a choice is left, DELETE once the last goes.
  const remove = (where) =>
    `var c = new GlideRecord('sys_choice'); c.addQuery('name', 'x_acme_story_tracked'); c.addQuery('element', 'value'); ${where}c.query(); c.deleteMultiple(); return true;`;
  result(remove("c.addQuery('value', 'b'); "), runtime);
  assert.deepEqual(capture(), [[name, "Choice", "INSERT_OR_UPDATE", scope, set, "admin", "3"]]);
  assert.deepEqual(listed(), ["a", "c"]);
  result(remove(""), runtime);
  assert.deepEqual(capture(), [[name, "Choice", "DELETE", scope, set, "admin", "5"]]);
  assert.equal(runtime.rows("sys_update_version").filter((row) => row.name === name).length, 6, "a version per change: three inserts, three deletes");
});

test("a sys_dictionary insert writes its documentation companion, and each captures under B-971's names (OD-54 I4-U11: FAKE-D8 writes the companions)", () => {
  const { runtime } = inStory();
  const id = result(
    "var d = new GlideRecord('sys_dictionary'); d.name = 'x_acme_story_item'; d.element = 'u_extra'; d.column_label = 'Extra'; d.internal_type = 'string'; return d.insert();",
    runtime,
  );
  const documentation = (element) => runtime.rows("sys_documentation").filter((row) => row.name === "x_acme_story_item" && row.element === element);
  assert.deepEqual(
    documentation("u_extra").map((row) => [row.label, row.language]),
    [["Extra", "en"]],
  );
  const expected = expectedNames(
    [{ op: "insert", table: "sys_dictionary", sysId: id, fields: { name: "x_acme_story_item", element: "u_extra" } }],
    [{ table: "sys_dictionary" }],
  );
  assert.deepEqual(
    captures(runtime),
    expected.expected.map((entry) => entry.name),
  );
  assert.deepEqual(captures(runtime), ["sys_dictionary_x_acme_story_item_u_extra", "sys_documentation_x_acme_story_item_u_extra_en"]);
  assert.deepEqual(
    runtime.writes.map((write) => [write.op, write.table, write.companion ?? false]),
    [
      ["insert", "sys_dictionary", false],
      ["insert", "sys_documentation", true],
    ],
  );
  // An existing field has its documentation already: an update of its entry captures it again and writes nothing more.
  assert.deepEqual(
    documentation("short_description").map((row) => [row.label, row.language]),
    [["Short description", "en"]],
  );
  const writes = runtime.writes.length;
  result(
    "var d = new GlideRecord('sys_dictionary'); d.addQuery('name', 'x_acme_story_item'); d.addQuery('element', 'short_description'); d.query(); d.next(); d.max_length = 200; return d.update() !== null;",
    runtime,
  );
  assert.deepEqual(
    runtime.writes.slice(writes).map((write) => [write.op, write.table]),
    [["update", "sys_dictionary"]],
  );
  assert.deepEqual(captures(runtime).slice(2), [
    "sys_dictionary_x_acme_story_item_short_description",
    "sys_documentation_x_acme_story_item_short_description_en",
  ]);
});

test("a write to a table of a special handler outside v1, or to one that extends it, throws and changes nothing (B-972): its capture is not known", () => {
  const seed = loadSeed();
  const row = { sys_id: "5".repeat(32), name: "one" };
  seed.tables.sys_ui_section = { label: "Form Section", fields: { name: {} }, rows: [{ ...row }] };
  seed.tables.x_acme_section = { label: "Acme Section", extends: "sys_ui_section", fields: {}, rows: [] };
  seed.tables.sys_ui_list = { label: "List", fields: { name: {} }, rows: [] };
  const runtime = createRuntime({ seed });
  const error = /capture: \w+ is not modelled \(special handler outside v1\)/;
  const before = runtime.rows("sys_ui_section").map((r) => ({ ...r }));
  for (const table of ["sys_ui_section", "x_acme_section", "sys_ui_list"])
    assert.match(evaluate(`var r = new GlideRecord('${table}'); r.name = 'two'; return r.insert();`, runtime).error.message, error, table);
  const loaded = (call) =>
    evaluate(`var r = new GlideRecord('sys_ui_section'); r.get('${row.sys_id}'); r.name = 'two'; return r.${call}();`, runtime).error.message;
  assert.match(loaded("update"), error);
  assert.match(loaded("deleteRecord"), error);
  assert.throws(() => runtime.editInUi("sys_ui_section", row.sys_id, { name: "two" }), error);
  const caught = runtime.run("var r = new GlideRecord('sys_ui_section'); try { r.insert(); } catch (e) {} gs.print('done');");
  assert.match(caught.error.message, error, "a script that catches the throw still ends with the error");
  assert.equal(runtime.run("gs.print('next');").error, undefined, "the next run starts clean");
  assert.deepEqual(runtime.rows("sys_ui_section"), before);
  assert.deepEqual([runtime.rows("sys_ui_list"), captures(runtime), runtime.writes], [[], [], []]);
});

test("a table is tracked by its collection's attributes, never by its kind (OD-51 I4-Q2, OD-43 D5): x_acme_story_item captures nothing, x_acme_story_tracked (update_synch) captures as <table>_<sys_id>", () => {
  const { runtime, set } = inStory();
  const id = result(
    "var a = new GlideRecord('x_acme_story_item'); a.short_description = 'data'; a.insert(); var t = new GlideRecord('x_acme_story_tracked'); t.name = 'one'; return t.insert();",
    runtime,
  );
  assert.deepEqual(captures(runtime), [`x_acme_story_tracked_${id}`]);
  assert.equal(runtime.rows("sys_update_xml")[0].update_set, set);
  // The attributes are the dictionary's, as a script reads them: seeded from update-capture.json for the platform's
  // tables, never for the update-set and history tables themselves.
  assert.equal(
    result(
      "var out = []; var d = new GlideRecord('sys_dictionary'); d.addQuery('element', ''); d.addQuery('name', 'IN', 'x_acme_story_item,x_acme_story_tracked,sys_script,sys_update_xml,sys_script_execution_history'); d.orderBy('name'); d.query(); while (d.next()) out.push(d.getValue('name') + '=' + d.getValue('attributes')); return out.join(' ');",
      runtime,
    ),
    "sys_script=update_synch=true sys_script_execution_history=null sys_update_xml=null x_acme_story_item=null x_acme_story_tracked=update_synch=true",
  );
  const seed = loadSeed();
  seed.tables.x_acme_story_tracked.attributes = { update_synch: false };
  const off = createRuntime({ seed });
  off.useApplication("x_acme_story");
  result("var t = new GlideRecord('x_acme_story_tracked'); t.name = 'two'; return t.insert() !== null;", off);
  assert.deepEqual(captures(off), []);
});

test("a tracked write after a drop of the dictionary or of a capture table stands, logged, and the table stays gone (review round 4)", () => {
  for (const dropped of ["sys_dictionary", "sys_update_xml", "sys_update_version"]) {
    const { runtime } = inStory();
    const [gone, id, exists] = result(
      `var gone = new TableUtils('${dropped}').drop(); var t = new GlideRecord('x_acme_story_tracked'); t.name = 'one'; return [gone, t.insert(), gs.tableExists('${dropped}')];`,
      runtime,
    );
    assert.equal(gone, true, dropped);
    assert.match(id, /^[0-9a-f]{32}$/, dropped);
    assert.equal(exists, false, dropped);
    assert.ok(
      runtime.rows("x_acme_story_tracked").some((row) => row.sys_id === id),
      dropped,
    );
    assert.deepEqual(
      runtime.writes.map((write) => [write.op, write.table]),
      [
        ["dropTable", dropped],
        ["insert", "x_acme_story_tracked"],
      ],
      dropped,
    );
  }
});

test("a UI edit captures like a script's write, in the editor's current set (OD-54 I4-U8: a row from the UI by the same account)", () => {
  const { runtime, scope, set } = inStory();
  const id = result("var t = new GlideRecord('x_acme_story_tracked'); t.name = 'one'; return t.insert();", runtime);
  const name = `x_acme_story_tracked_${id}`;
  runtime.editInUi("x_acme_story_tracked", id, { value: "edited in the form" });
  const [row] = runtime.rows("sys_update_xml");
  assert.deepEqual([row.name, row.update_set, row.sys_updated_by, row.sys_mod_count], [name, set, "admin", "1"]);
  assert.equal(runtime.rows("sys_update_version").filter((version) => version.name === name).length, 2);
  // Another user's edit lands in that user's current set of the record's application: a second row of the same name.
  runtime.editAsOtherUser("x_acme_story_tracked", id, { value: "edited by beth" }, { user: "beth.anglin" });
  const other = runtime.rows("sys_update_set").find((candidate) => candidate.application === scope && candidate.is_default === "true").sys_id;
  assert.deepEqual(
    runtime.rows("sys_update_xml").map((candidate) => [candidate.name, candidate.update_set, candidate.sys_updated_by]),
    [
      [name, set, "admin"],
      [name, other, "beth.anglin"],
    ],
  );
});

test("no script reads a capture's payload, nor queries by it (OD-54: the response never carries payload)", () => {
  const { runtime } = inStory();
  result("var t = new GlideRecord('x_acme_story_tracked'); t.name = 'one'; return t.insert() !== null;", runtime);
  assert.match(runtime.rows("sys_update_xml")[0].payload, /<x_acme_story_tracked action="INSERT_OR_UPDATE">.*<name>one<\/name>/);
  for (const body of [
    "var u = new GlideRecord('sys_update_xml'); u.query(); u.next(); return u.getValue('payload');",
    "var u = new GlideRecord('sys_update_xml'); u.query(); u.next(); return String(u.payload);",
    "var u = new GlideRecord('sys_update_xml'); u.addQuery('payload', 'CONTAINS', 'one'); u.query(); return u.getRowCount();",
    "var v = new GlideRecord('sys_update_version'); v.query(); v.next(); return v.getValue('payload');",
  ]) {
    const out = evaluate(body, runtime);
    assert.equal(out.result, undefined, body);
    assert.match(out.error.message, /^Security restricted: the payload of sys_update_(xml|version) cannot be read$/, body);
  }
  assert.equal(result("var u = new GlideRecord('sys_update_xml'); u.query(); u.next(); return u.getValue('name');", runtime), captures(runtime)[0]);
});

test("every POST leaves an execution-history row with its trailer, result, start and end; runOutOfBand one without a trailer (OD-54 I4-U8)", async () => {
  const runtime = createRuntime();
  const { cli, file } = instance(runtime, "gs.print('hello'); return 1;");
  const { exit, json } = await cli(["run", file, "-i", "dev"]);
  assert.equal(exit, 0, JSON.stringify(json));
  const posted = runtime.rows("sys_script_execution_history");
  assert.deepEqual(
    posted.map((row) => row.script),
    runtime.runs.map((run) => run.script),
  );
  for (const row of posted) {
    assert.ok(findTrailer(row.script, nonceTag(nonceOf(row.script))), "the CLI's trailer is in the posted script");
    assert.deepEqual([row.executed_by, row.state, row.rollback_context, row.started <= row.finished], ["admin", "complete", "", true]);
    assert.match(row.started, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  }
  const row = posted.find((candidate) => /hello/.test(candidate.result));
  assert.ok(row, posted.map((candidate) => candidate.result).join(" | "));

  const byHand = "gs.print('by hand');";
  runtime.runOutOfBand(byHand);
  const outside = runtime.rows("sys_script_execution_history").at(-1);
  assert.deepEqual([outside.script, outside.executed_by, outside.result], [byHand, "admin", "*** Script: by hand"]);
  assert.equal(findTrailer(outside.script, nonceTag(nonceOf(row.script))), undefined);
  assert.deepEqual(runtime.runs.at(-1), { run: posted.length + 1, script: byHand, outOfBand: true });
});

test("execution-history rows past the retention are gone: 7 days (provisional), or the property's days when set (OD-54 I4-U8: the history's expiry by the clock)", () => {
  const runtime = createRuntime();
  const count = () => runtime.rows("sys_script_execution_history").length;
  runtime.run("gs.print(1);");
  runtime.advanceClock(7 * DAY);
  assert.equal(count(), 1, "a row exactly at the retention stays");
  runtime.advanceClock(1000);
  assert.equal(count(), 0);
  runtime.setProperty("glide.script_execution_history.retention_days", "30");
  runtime.run("gs.print(2);");
  runtime.db.now += 29 * DAY;
  assert.equal(
    result("var h = new GlideRecord('sys_script_execution_history'); h.query(); return h.getRowCount();", runtime),
    1,
    "a script's query sees it too",
  );
  runtime.db.now += 2 * DAY;
  assert.equal(count(), 1, "only the row of the script that counted them");
});

test("a cancel during a hanging POST keeps the writes so far and marks its row cancelled (OD-54 I4-U8; P13, provisional)", async () => {
  const runtime = createRuntime();
  const answer = scriptsPageAnswer(runtime);
  const body = (bodyText) => new URLSearchParams({ script: wrapScript(bodyText, NONCE) });
  const twoInserts = body(
    "var a = new GlideRecord('incident'); a.short_description = 'first'; a.insert(); var b = new GlideRecord('incident'); b.short_description = 'second'; b.insert(); return 1;",
  );
  const written = () =>
    runtime
      .rows("incident")
      .filter((row) => ["first", "second"].includes(row.short_description))
      .map((row) => row.short_description);
  const history = () => runtime.rows("sys_script_execution_history").at(-1);

  runtime.hangAfter(1);
  const pending = answer({ body: twoInserts });
  let settled = false;
  pending.then(() => (settled = true));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false, "the POST hangs");
  assert.deepEqual([history().state, history().finished], ["running", ""]);
  assert.deepEqual(written(), ["first"]);
  assert.equal(cancelPageAnswer(runtime)().status, 200);
  const page = await pending;
  assert.equal(page.status, 200);
  assert.doesNotMatch(page.body, /\*\*\* Script/);
  assert.equal(history().state, "cancelled");
  assert.match(history().finished, /^\d{4}-/);
  assert.deepEqual(written(), ["first"], "the cancel kept the first write, and the second never happened");
  assert.equal(runtime.cancel(), false, "nothing hangs any more");

  // hangAfter arms one run: a run that writes no more than its count ends as usual and uses it up. An aborted request
  // fails as fetch does, and its run hangs until a cancel.
  assert.equal(runtime.run(wrapScript("return 2;", NONCE)).hung, undefined);
  runtime.hangAfter(1);
  const insert = (text) => `var r = new GlideRecord('incident'); r.short_description = '${text}'; r.insert(); `;
  assert.equal(runtime.run(wrapScript(`${insert("within")}return 4;`, NONCE)).hung, undefined, "one write is not past the point");
  assert.equal(runtime.run(wrapScript(`${insert("after one")}${insert("after two")}return 5;`, NONCE)).hung, undefined, "the hang was used up");
  runtime.hangAfter(0);
  const controller = new AbortController();
  const aborted = answer({
    body: body("var c = new GlideRecord('incident'); c.short_description = 'third'; c.insert(); return 3;"),
    signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(aborted, { name: "AbortError" });
  assert.equal(history().state, "running");
  assert.equal(runtime.cancel(), true);
  assert.deepEqual(written(), ["first"]);
});

test("a locked account fails every sign-in; the CLI reads it as locked and posts nothing (OD-54 I4-U8: a switch that locks the account)", async () => {
  const runtime = createRuntime();
  const signIn = async () => {
    const env = testEnv();
    writeInstance(env, "dev");
    const file = path.join(tempDir("ai4snow-fake-glide-"), "query.js");
    writeFileSync(file, "return 1;");
    const fake = fakeFetch({ ...scriptsBackground(scriptsPageAnswer(runtime)), "POST login.do": loginPageAnswer(runtime) });
    return { ...(await runCli(["run", file, "-i", "dev"], { env, fetchImpl: fake.fetchImpl })), log: fake.log() };
  };
  runtime.lockAccount();
  const locked = await signIn();
  assert.deepEqual([locked.json.failure, locked.json.reason], ["auth", "locked"], JSON.stringify(locked.json));
  assert.ok(!locked.log.includes("POST sys.scripts.do"), locked.log.join(", "));
  assert.equal(runtime.runs.length, 0);
  runtime.lockAccount(false);
  const open = await signIn();
  assert.equal(open.exit, 0, JSON.stringify(open.json));
  assert.equal(runtime.runs.length, 1);
});

test("rollback restores a run's context newest first, skips a record changed later, and lists what it cannot take back (OD-54 I4-U8; P7)", () => {
  const runtime = createRuntime();
  const [one, two] = runtime.rows("incident");
  const out = runtime.run(
    wrapScript(
      `var x = new GlideRecord('incident'); x.get('${one.sys_id}'); x.priority = 5; x.update(); ` +
        `var y = new GlideRecord('incident'); y.get('${two.sys_id}'); y.priority = 5; y.update(); ` +
        "var n = new GlideRecord('incident'); n.short_description = 'put in'; var added = n.insert(); " +
        "gs.eventQueue('x.event', x); gs.setProperty('x.flag', 'on'); return added;",
      NONCE,
    ),
    { rollback: true },
  );
  const added = parseOutput(out.output, NONCE).result;
  const context = runtime.rows("sys_script_execution_history").at(-1).rollback_context;
  assert.match(context, /^[0-9a-f]{32}$/);
  runtime.editInUi("incident", two.sys_id, { priority: 1 });
  const writes = runtime.writes.length;

  assert.deepEqual(runtime.rollback(context), {
    restored: [
      { op: "setProperty", name: "x.flag" },
      { op: "insert", table: "incident", sysId: added },
      { op: "update", table: "incident", sysId: one.sys_id },
    ],
    skipped: [{ table: "incident", sysId: two.sys_id }],
    notReversible: [{ op: "event", name: "x.event", table: "incident", sysId: one.sys_id, reason: "deferred" }],
  });
  const read = (id) => runtime.rows("incident").find((row) => row.sys_id === id);
  assert.deepEqual(read(one.sys_id), one, "back as it was, its time and sys_mod_count included");
  assert.equal(read(two.sys_id).priority, "1", "the later edit stays");
  assert.equal(read(added), undefined);
  assert.equal(runtime.property("x.flag"), null);
  assert.deepEqual(
    runtime.writes.slice(writes).map((write) => [write.op, write.run, write.rollback]),
    [
      ["setProperty", null, context],
      ["delete", null, context],
      ["update", null, context],
    ],
  );
  assert.throws(() => runtime.rollback(context), /was rolled back already/);
  const plain = runtime.run(wrapScript("return 1;", NONCE));
  assert.equal(runtime.rows("sys_script_execution_history").find((row) => row.sys_id === plain.history).rollback_context, "");
  assert.throws(() => runtime.rollback("f".repeat(32)), /no finished rollback context/);
});

test("every row of the README's behaviour table has a source and a status", () => {
  const readme = readFileSync(path.join(root, "eval", "fake-glide", "README.md"), "utf8");
  const section = readme.split("## Story behaviours (B-904, B-905)")[1]?.split(/\n## /)[0] ?? "";
  const rows = section
    .split("\n")
    .filter((line) => line.startsWith("|") && !/^\|[-| ]+\|$/.test(line))
    .slice(1);
  assert.ok(rows.length >= 20, `rows: ${rows.length}`);
  for (const row of rows) {
    const [behaviour, source, status] = row
      .split("|")
      .slice(1, 4)
      .map((cell) => cell.trim());
    assert.ok(behaviour && source, row);
    assert.match(status, /^(documented|provisional|invented)\b/, row);
  }
});
