// PERF precision (B-272; OD-30 C2 as OD-61 amends it): what bounds a read, the leading wildcards,
// aggregates, and the escalation on a protected instance, which needs a proven row count. The
// corpora are in test/analyzer/corpus/perf/.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PROVEN_SCAN_ROWS } from "../../build/analyzer/rules/perf.js";
import { PERF_BOUND_ROWS } from "../../build/analyzer/rules/records.js";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { jsBlocks, negativeCorpus } from "../support/analyzer-corpus.mjs";
import { assertLinear } from "../support/timing.mjs";

const read = (file) => readFileSync(new URL(`corpus/perf/${file}`, import.meta.url), "utf8");
/** The scripts of a corpus file, by the text of their `// ===` lines. */
const scripts = (file) =>
  read(file)
    .split(/^\/\/ === /m)
    .slice(1)
    .map((part) => ({ name: part.slice(0, part.indexOf("\n")), text: part.slice(part.indexOf("\n") + 1) }));

const PARENTS = { incident: "task", problem: "task", change_request: "task", sc_req_item: "task", sc_request: "task", cmdb_ci_server: "cmdb_ci" };
/** Row counts of a large instance, as B-620's dataset will give them. */
const ROWS = {
  task: 4_000_000,
  incident: 900_000,
  change_request: 200_000,
  cmdb_ci: 800_000,
  cmdb_rel_ci: 3_000_000,
  sys_attachment: 2_000_000,
  sys_journal_field: 30_000_000,
};
const lookup = (table, key) => (Object.hasOwn(table, key) ? table[key] : undefined);
/** The parents of `name`, nearest first. */
const ancestors = (name) => (lookup(PARENTS, name) ? [PARENTS[name], ...ancestors(PARENTS[name])] : []);
/** A knowledge build that knows every table and field: its hierarchy and, with `rows`, its row counts. */
const knowledge = (rows, extra = {}) => ({
  build: "b",
  schema: {
    hasTable: () => true,
    table: (name) => ({ name, label: name, parent: lookup(PARENTS, name) ?? "", scope: "global" }),
    tableNames: () => [],
    ancestors,
    descendants: () => [],
    fields: () => [],
    field: (table, field) => ({ table, field, type: "string", label: field, reference: "" }),
    definedBelow: () => [],
    choices: () => [],
    describe: () => "knowledge built 2026-01-01",
    ...(rows ? { rowCount: (table) => lookup(rows, table) } : {}),
  },
  ...extra,
});

const judge = (text, { kb, isProtected = false, ...flags } = {}) => {
  const verdict = judgeScript(text, {
    flags: { write: false, allow: [], force: false, allowProtected: isProtected, ...(isProtected ? { reason: "r" } : {}), ...flags },
    context: { protected: isProtected },
    all: true,
    ...(kb ? { knowledge: kb } : {}),
  });
  // A script the analyzer failed on has no PERF finding either: that is no pass.
  assert.deepEqual(
    verdict.findings.filter((f) => f.rule === "ANALYZER-INTERNAL" || f.rule === "ES-SYNTAX").map((f) => f.message),
    [],
    text,
  );
  return verdict;
};
const perf = (verdict) => verdict.findings.filter((f) => f.rule.startsWith("PERF-")).map((f) => `${f.rule}:${f.action}`);
const perfBlocks = (verdict) => perf(verdict).filter((f) => f.endsWith(":block"));

const MODES = {
  "no knowledge": {},
  "with knowledge": { kb: knowledge() },
  "protected, no counts": { kb: knowledge(), isProtected: true },
  "protected, proven counts": { kb: knowledge(ROWS), isProtected: true },
};

test("the PERF corpus: at least 60 reads, 30 of them heavy, with no false block at 10 000 rows", () => {
  const light = scripts("light.js");
  const heavy = scripts("heavy.js");
  assert.ok(heavy.length >= 30 && light.length >= 30, `${light.length} light, ${heavy.length} heavy`);
  assert.equal(PERF_BOUND_ROWS, 10_000);
  for (const [mode, options] of Object.entries(MODES)) {
    for (const { name, text } of light) {
      const verdict = judge(text, options);
      assert.equal(
        verdict.findings.find((f) => f.rule.startsWith("ES-") || f.rule.startsWith("ANALYZER")),
        undefined,
        name,
      );
      assert.deepEqual(perf(verdict), [], `${mode}: ${name}`);
    }
    for (const { name, text } of heavy) {
      const rule = name.split(" | ")[0];
      assert.ok(
        perf(judge(text, options)).some((f) => f.startsWith(`${rule}:`)),
        `${mode}: ${name}`,
      );
    }
  }
});

test("a scan blocks on a protected instance only with a proven count above 1 million", () => {
  assert.equal(PROVEN_SCAN_ROWS, 1_000_000);
  const scan = "return A4S.count('sys_attachment', 'content_type=application/pdf');";
  const action = (options) => perf(judge(scan, options));
  const protectedWith = (rows, extra) => action({ kb: knowledge(rows, extra), isProtected: true });
  assert.deepEqual(action({}), ["PERF-HOT-TABLE-SCAN:warn"]);
  assert.deepEqual(action({ isProtected: true }), ["PERF-HOT-TABLE-SCAN:warn"]);
  assert.deepEqual(protectedWith({ sys_attachment: 1_000_000 }), ["PERF-HOT-TABLE-SCAN:warn"]);
  assert.deepEqual(protectedWith({ sys_attachment: 1_000_001 }), ["PERF-HOT-TABLE-SCAN:block"]);
  assert.deepEqual(action({ kb: knowledge({ sys_attachment: 1_000_001 }) }), ["PERF-HOT-TABLE-SCAN:warn"]);
  // A stale count proves nothing, and neither does an answer that is no number or a lookup that throws.
  assert.deepEqual(protectedWith({ sys_attachment: 5_000_000 }, { stale: "older than 30 days" }), ["PERF-HOT-TABLE-SCAN:warn"]);
  assert.deepEqual(protectedWith({ sys_attachment: "5000000" }), ["PERF-HOT-TABLE-SCAN:warn"]);
  const broken = knowledge();
  broken.schema.rowCount = () => {
    throw new Error("no dataset");
  };
  assert.deepEqual(action({ kb: broken, isProtected: true }), ["PERF-HOT-TABLE-SCAN:warn"]);
  // The mark is the policy's, never printed.
  assert.ok(!JSON.stringify(judge(scan, { isProtected: true })).includes("unproven"));
});

test("a limit that bounds nothing adds a warning, not a block; a read with no limit blocks on protected as before", () => {
  const rows = (limit) =>
    `var gr = new GlideRecord('task');\ngr.addQuery('active', true);\n${limit}gr.query();\nvar n = [];\nwhile (gr.next()) n.push(gr.getUniqueValue());\nreturn n;`;
  const action = (limit, options) => perf(judge(rows(limit), { isProtected: true, ...options }));
  assert.deepEqual(action("gr.setLimit(A4S.params.max);\n"), ["PERF-UNBOUNDED-QUERY:warn"]);
  assert.deepEqual(action("gr.setLimit(A4S.params.max);\n", { kb: knowledge(ROWS) }), ["PERF-UNBOUNDED-QUERY:block"]);
  assert.deepEqual(action(""), ["PERF-UNBOUNDED-QUERY:block"]);
  // The scan's warning does not hide the missing limit.
  const everyTask = rows("").replace("gr.addQuery('active', true);\n", "");
  assert.deepEqual(perf(judge(everyTask, { isProtected: true })), ["PERF-UNBOUNDED-QUERY:block", "PERF-HOT-TABLE-SCAN:warn"]);
  // Elsewhere any limit counts: a page size in a variable is ordinary there.
  assert.deepEqual(perf(judge(rows("gr.setLimit(A4S.params.max);\n").replace("'task'", "'sys_user_group'"))), []);
});

test("on protected, a scan with no limit blocks in every loop form the record's members or its hand-off show", () => {
  const head = "var gr = new GlideRecord('task');\ngr.addQuery('state', 3);\ngr.query();\nvar o = [];\n";
  for (const loop of [
    "while (gr.next() && o.length < 1e9) o.push(1);",
    "while (gr.next() === true) o.push(1);",
    "while (gr.hasNext()) { gr.next(); o.push(1); }",
    "while (true) { if (!gr.next()) break; o.push(1); }",
    "var r = gr;\nwhile (r.next()) o.push(1);",
    "function step() { return gr.next(); }\nwhile (step()) o.push(1);",
    "[1, 2, 3].forEach(function () { gr.next(); o.push(1); });",
    "function each(r) { while (r.next()) o.push(1); }\neach(gr);",
  ]) {
    assert.ok(perfBlocks(judge(`${head}${loop}\nreturn o;`, { isProtected: true })).includes("PERF-UNBOUNDED-QUERY:block"), loop);
  }
  const either = head.replace("new GlideRecord('task')", "A4S.params.s ? new GlideRecordSecure('task') : new GlideRecord('task')");
  assert.deepEqual(perfBlocks(judge(`${either}while (gr.next()) o.push(1);\nreturn o;`, { isProtected: true })), ["PERF-UNBOUNDED-QUERY:block"]);
  // A limit of a later read is not this one's.
  for (const later of ["gr.setLimit(5);", "gr = new GlideRecord('sys_user');\ngr.setLimit(5);\ngr.query();\nwhile (gr.next()) o.push(2);"]) {
    const text = `${head}while (gr.next()) o.push(1);\n${later}\nreturn o;`;
    assert.deepEqual(perfBlocks(judge(text, { isProtected: true })), ["PERF-UNBOUNDED-QUERY:block"], later);
  }
  // The same variable's earlier read of a small table is not the large one's, and hides it neither.
  const reused = (limit) =>
    `var o = [];\nvar gr = new GlideRecord('sys_user_group');\ngr.query();\nwhile (gr.next()) o.push(1);\ngr = new GlideRecord('task');\ngr.addQuery('state', 3);\n${limit}gr.query();\nwhile (gr.next()) o.push(2);\nreturn o;`;
  assert.deepEqual(perfBlocks(judge(reused("gr.setLimit(20);\n"), { isProtected: true })), []);
  const late = judge(reused(""), { isProtected: true }).findings.filter((f) => f.action === "block");
  assert.deepEqual(
    late.map((f) => `${f.rule}@${f.line}`),
    ["PERF-UNBOUNDED-QUERY@3", "PERF-UNBOUNDED-QUERY@7"],
  );
  // One row of it is no looped read.
  assert.deepEqual(perfBlocks(judge(`${head}return gr.next();`, { isProtected: true })), []);
});

test("a variable that reads several tables is judged at each read, by that read's own members", () => {
  const read = (table, condition, rest) => `gr = new GlideRecord('${table}');\n${condition}gr.query();\n${rest}\n`;
  const all = "while (gr.next()) o.push(1);";
  const one = "if (gr.next()) o.push(1);";
  const groups = read("sys_user_group", "", all);
  const byNumber = read("task", "gr.addQuery('number', 'x');\n", one);
  const files = read("sys_attachment", "gr.addQuery('content_type', 'x');\n", all);
  const some = read("task", "gr.addQuery('state', 3);\ngr.setLimit(5);\n", all);
  const blocks = (body) =>
    judge(`var o = [];\nvar gr;\n${body}return o;`, { isProtected: true })
      .findings.filter((f) => f.action === "block")
      .map((f) => `${f.rule}@${f.line}`);
  const loop = (body) => `for (var i = 0; i < 3; i++) {\n${body}}\n`;
  const inFunction = (body) => `function go() {\n${body}}\ngo();\n`;
  for (const wrap of [(body) => body, inFunction]) {
    const at = wrap === inFunction ? 1 : 0;
    assert.deepEqual(blocks(wrap(groups + read("task", "gr.addQuery('active', true);\n", one))), [`PERF-UNBOUNDED-QUERY@${4 + at}`]);
    assert.deepEqual(blocks(wrap(byNumber + files)), [`PERF-UNBOUNDED-QUERY@${9 + at}`]);
    assert.deepEqual(blocks(wrap(files + byNumber)), [`PERF-UNBOUNDED-QUERY@${5 + at}`]);
    assert.deepEqual(blocks(wrap(groups + some)), []);
  }
  assert.deepEqual(blocks(loop(groups + some)), []);
  assert.deepEqual(blocks(loop(some + groups)), []);
  assert.deepEqual(blocks(loop(some + files)), ["PERF-UNBOUNDED-QUERY@11"]);
  // The rows of either branch are read after both.
  const branch = (limit) =>
    `if (A4S.params.x) {\ngr = new GlideRecord('sys_attachment');\ngr.addQuery('content_type', 'x');\n${limit}gr.query();\n} else {\ngr = new GlideRecord('sys_user_group');\ngr.setLimit(5);\ngr.query();\n}\n${all}\n`;
  assert.deepEqual(blocks(branch("")), ["PERF-UNBOUNDED-QUERY@6"]);
  assert.deepEqual(blocks(branch("gr.setLimit(5);\n")), []);
  // Where the reads cannot be told apart, the limit may belong to the large table's read.
  const rest = "gr.addQuery('state', 3);\ngr.setLimit(5);\ngr.query();\n" + all + "\n";
  const property = "gr.addQuery('name', 'x');\ngr.query();\n" + one + "\n";
  const setting = read("sys_properties", "gr.addQuery('name', 'x');\n", one);
  for (const body of [
    `function open(t) {\ngr = new GlideRecord(t);\n}\nopen('sys_properties');\n${property}open('task');\n${rest}`,
    `function make() {\ngr = new GlideRecord('task');\n}\n${setting}make();\n${rest}`,
    setting.repeat(65) + some,
    "gr = new GlideRecord('sys_properties');\ngr.setLimit(1);\nfor (var i = 0; i < 3; i++) {\ngr.query();\n" +
      all +
      "\ngr = new GlideRecord('task');\ngr.addQuery('state', 3);\ngr.setLimit(5);\n}\n",
  ]) {
    assert.deepEqual(blocks(body), [], body.slice(0, 200));
  }
});

test("one read of several tables is judged by its proven one, in any order and letter case", () => {
  const options = { kb: knowledge(ROWS), isProtected: true };
  for (const pair of ["'cmdb_ci' : 'sys_journal_field'", "'sys_journal_field' : 'cmdb_ci'"]) {
    const table = `var t = A4S.params.x ? ${pair};\n`;
    for (const text of [
      `${table}return A4S.count(t, 'foo=x');`,
      `${table}var gr = new GlideRecord(t);\ngr.orderBy('foo');\ngr.setLimit(10);\ngr.query();\nreturn gr.next();`,
      `${table}return new GlideQuery(t).where('foo', 'x').count();`,
    ]) {
      assert.deepEqual(perfBlocks(judge(text, options)), ["PERF-HOT-TABLE-SCAN:block"], text);
    }
  }
  assert.deepEqual(perfBlocks(judge("return A4S.count('SYS_ATTACHMENT', 'content_type=x');", options)), ["PERF-HOT-TABLE-SCAN:block"]);
});

test("a GlideQuery constructor counts one path however many tables its choice gives", () => {
  const either = "q = new GlideQuery(A4S.params.x ? 'incident' : 'problem').where('active', true);\n".repeat(8);
  const text = `var q;\n${either}q = new GlideQuery('syslog').where('sys_created_on', '>=', gs.hoursAgoStart(1));\nreturn q.limit(5).select('message').toArray(5);`;
  assert.deepEqual(perfBlocks(judge(text)), []);
  // A huge table that is not the first of the choice is judged.
  assert.deepEqual(perfBlocks(judge("return new GlideQuery(A4S.params.x ? 'incident' : 'syslog').where('active', true).count();")), ["PERF-HUGE-TABLE:block"]);
});

test("a text-index search is selective; a window past the bound is one beside a small limit too; an aggregate() chain is an aggregate", () => {
  assert.deepEqual(perf(judge("return A4S.count('task', '123TEXTQUERY321=vpn');")), []);
  assert.deepEqual(perf(judge("return A4S.count('task', '123TEXTQUERY321=x^ORnumber=y');")), []);
  assert.deepEqual(perf(judge("return A4S.count('task', 'active=true^NQ123TEXTQUERY321=x');")), []);
  assert.deepEqual(perf(judge("return A4S.count('task', '123TEXTQUERY321=');")), ["PERF-HOT-TABLE-SCAN:warn"]);
  const page = (window) =>
    `var gr = new GlideRecord('task');\ngr.addQuery('state', 3);\ngr.setLimit(100);\ngr.chooseWindow(${window});\ngr.query();\nreturn gr.next();`;
  assert.deepEqual(perf(judge(page("0, 1000000"))), ["PERF-HOT-TABLE-SCAN:warn"]);
  assert.deepEqual(perf(judge(page("0, 50"))), []);
  assert.deepEqual(perf(judge("return new GlideQuery('task').where('state', 3).aggregate('count').limit(10).select().toArray(10);")), [
    "PERF-HOT-TABLE-SCAN:warn",
  ]);
});

test("the bound is judged in time linear in the windows", () => {
  const script = (k) =>
    `var gr = new GlideRecord('task');\nvar x = new GlideRecord('incident');\nfunction a() {\n${"gr.chooseWindow(0, 5);\n".repeat(k)}${"gr.setNoCount();\n".repeat(k)}}\nfunction b() { gr.setNoCount(); }\na(); b();\ngr.query();\nreturn gr.next();`;
  assertLinear(judge, script, [1_000, 8_000], 3, "windows");
});

test("setLimit never bounds deleteMultiple()", () => {
  const script = (field) => `var gr = new GlideRecord('sys_attachment');\ngr.addQuery('${field}', 'x');\ngr.setLimit(100);\ngr.deleteMultiple();\nreturn 1;`;
  assert.deepEqual(perf(judge(script("content_type"))), ["PERF-HOT-TABLE-SCAN:warn"]);
  assert.deepEqual(perf(judge(script("table_sys_id"))), []);
  assert.deepEqual(perf(judge(script("foo").replace("'sys_attachment'", "A4S.params.x ? 'cmdb_ci' : 'sys_attachment'"))), ["PERF-HOT-TABLE-SCAN:warn"]);
});

test("a bulk write is judged as the query it runs, in every mode, and no limit bounds it", () => {
  const window = "sys_created_on', '>=', gs.hoursAgoStart(1)";
  for (const options of Object.values(MODES)) {
    for (const table of ["sysevent", "ecc_queue"]) {
      for (const method of ["updateMultiple", "deleteMultiple"]) {
        const record = (filter) => `var gr = new GlideRecord('${table}');\ngr.addQuery('${filter});\ngr.setLimit(5);\ngr.${method}();`;
        const query = (filter) => `new GlideQuery('${table}').where('${filter}).limit(5).${method}({ state: 'x' });`;
        for (const form of [record, query]) {
          const bare = form("name', 'x'");
          assert.deepEqual(perfBlocks(judge(bare, { ...options, write: true })), ["PERF-HUGE-TABLE:block"], bare);
          assert.deepEqual(perfBlocks(judge(form(window), { ...options, write: true })), [], form(window));
        }
      }
    }
  }
  const update = (field) => `var gr = new GlideRecord('sys_attachment');\ngr.addQuery('${field}', 'x');\ngr.setLimit(100);\ngr.updateMultiple();`;
  assert.deepEqual(perf(judge(update("content_type"))), ["PERF-HOT-TABLE-SCAN:warn"]);
  assert.deepEqual(perf(judge(update("table_sys_id"))), []);
  const chain = (field) => `new GlideQuery('sys_attachment').where('${field}', 'x').limit(100).deleteMultiple();`;
  assert.deepEqual(perf(judge(chain("content_type"))), ["PERF-HOT-TABLE-SCAN:warn"]);
  assert.deepEqual(perf(judge(chain("table_sys_id"))), []);
});

test("each bulk write of a reused variable is judged by its own table and filter", () => {
  const two = (first, second) =>
    [first, second].map(([table, filter]) => `gr = new GlideRecord('${table}');\ngr.addQuery('${filter});\ngr.deleteMultiple();\n`).join("");
  const window = "sys_created_on', '>=', gs.hoursAgoStart(1)";
  const script = (first, second) => `var gr;\n${two(first, second)}`;
  assert.deepEqual(perf(judge(script(["sysevent", window], ["ecc_queue", "state', 'x'"]))), ["PERF-HUGE-TABLE:block"]);
  assert.deepEqual(perf(judge(script(["sysevent", window], ["ecc_queue", window]))), []);
  assert.deepEqual(perf(judge(script(["incident", "sys_id', 'x'"], ["sys_attachment", "foo', 'x'"]))), ["PERF-HOT-TABLE-SCAN:warn"]);
  assert.deepEqual(perf(judge(script(["sys_attachment", "table_sys_id', 'x'"], ["incident", "sys_id', 'x'"]))), []);
});

test("a getRowCount() is exempt by the read it counts, on a protected instance too", () => {
  const counted = (body, table = "incident") =>
    perfBlocks(judge(`var gr = new GlideRecord('${table}');\n${body}\nreturn gr.getRowCount();`, { isProtected: true }));
  const block = ["PERF-GETROWCOUNT:block"];
  const next = "gr = new GlideRecord('incident');\n";
  for (const [body, expected, table] of [
    ["gr.addQuery('sys_id', 'x');\ngr.query();", []],
    ["gr.addQuery('number', 'IN', 'x,y');\ngr.query();", []],
    ["gr.setLimit(10);\ngr.query();", []],
    ["gr.get('x');", []],
    [`gr.query();\n${next}gr.setLimit(1);\ngr.query();`, []],
    ["gr.addQuery('active', true);\ngr.query();", block],
    ["gr.query();\ngr.setLimit(10);", block],
    ["gr.query();\ngr.addQuery('sys_id', 'x');", block],
    [`gr.setLimit(1);\ngr.query();\n${next}gr.query();`, block],
    // On a large table the limit in force at the last query before the count, not at the first.
    ["gr.setLimit(1);\ngr.query();\ngr.setLimit(1000000);\ngr.query();", block, "task"],
    ["gr.setLimit(1);\ngr.query();\ngr.setLimit(5);\ngr.query();", []],
    // A query or a limit of another function: which of the two runs first is not known.
    ["[1].forEach(function () { gr.query(); });\ngr.setLimit(1);", block],
    ["function late() { gr.setLimit(10); }\ngr.query();", block],
    ["gr.setLimit(10);\nfunction more() { gr.setLimit(1000000); }\nmore();\ngr.query();", block, "task"],
    // Other code may query a record it is handed; the limit stays the record's.
    ["function all(r) { r.query(); }\ngr.get('x');\nall(gr);", block],
    ["gr.setLimit(10);\ngr.query();\nA4S.log(gr);", []],
    ["gr.addQuery('sys_id', 'IN', '');\ngr.query();", block],
  ]) {
    assert.deepEqual(
      counted(body, table).filter((f) => f.startsWith("PERF-GETROWCOUNT")),
      expected,
      body,
    );
  }
  // In a loop the count of the next turn is of the query after it.
  for (const [table, body, expected] of [
    ["incident", "gr.get('x');\nfor (var i = 0; i < 2; i++) { n += gr.getRowCount(); gr.query(); }", block],
    ["task", "gr.setLimit(1);\ngr.query();\nfor (var i = 0; i < 2; i++) { n += gr.getRowCount(); gr.setLimit(1000000); gr.query(); }", block],
    ["task", "for (var i = 0; i < 2; i++) { gr.setLimit(1); gr.query(); n += gr.getRowCount(); }", []],
    ["incident", "gr.get('x');\nfor (var i = 0; i < 2; i++) n += gr.getRowCount();\nfor (i = 0; i < 2; i++) gr.query();", []],
  ]) {
    const looped = judge(`var n = 0;\nvar gr = new GlideRecord('${table}');\n${body}\nreturn n;`, { isProtected: true });
    assert.deepEqual(perfBlocks(looped), expected, body);
  }
  // A table chosen at run time: a limit bounds the count on every table it may name.
  const chosen = (n) => `var gr = new GlideRecord(A4S.params.x ? 'incident' : 'task');\ngr.setLimit(${n});\ngr.query();\nreturn gr.getRowCount();`;
  assert.deepEqual(perfBlocks(judge(chosen(1_000_000), { isProtected: true })), block);
  assert.deepEqual(perfBlocks(judge(chosen(10), { isProtected: true })), []);
  // A record that may not be the helper's is judged, but no exemption relies on it.
  const doubted = "var t = A4S.params.x ? A4S.table : A4S.params.y;\nvar gr = t('incident');\ngr.setLimit(1);\ngr.query();\nreturn gr.getRowCount();";
  assert.deepEqual(perfBlocks(judge(doubted, { isProtected: true })), block);
});

test("the exemptions of a getRowCount() are judged in time linear in the counts", () => {
  const read = "gr = new GlideRecord('incident');\ngr.setLimit(1);\ngr.query();\nn += gr.getRowCount();\n";
  assertLinear(judge, (k) => `var gr, n = 0;\n${read.repeat(k)}return n;`, [500, 4_000], 3, "reused variable");
  assertLinear(judge, (k) => `var gr, n = 0;\n${read}${"n += gr.getRowCount();\n".repeat(k)}return n;`, [1_000, 8_000], 3, "one read");
  // Many counts of many reads that share their members: about what the script costs without its counts.
  const shared = (counts) => (k) =>
    `var n = 0;\nvar gr = new GlideRecord('incident');\ngr = new GlideRecord('incident');\n${"gr.setLimit(1);\n".repeat(k)}${`gr.query();\n${counts}`.repeat(62)}return n;`;
  const cost = (script) => {
    const times = [1, 2, 3].map(() => {
      const start = process.cpuUsage();
      judge(script);
      return process.cpuUsage(start).user;
    });
    return Math.min(...times);
  };
  const [with_, without] = [shared("n += gr.getRowCount();\n")(4_000), shared("")(4_000)].map(cost);
  assert.ok(with_ < without * 4, `shared reads: ${with_} against ${without} µs`);
});

test("the 30 ordinary counts: at most 3 blocks on a protected instance, each with a proven count", () => {
  const counts = read("counts.js")
    .split("\n")
    .filter((line) => line.startsWith("return "));
  assert.equal(counts.length, 30);
  const blocked = (options) => counts.filter((text) => judge(text, options).findings.some((f) => f.action === "block"));
  assert.deepEqual(blocked({}), []);
  assert.deepEqual(blocked({ kb: knowledge() }), []);
  assert.deepEqual(blocked({ kb: knowledge(), isProtected: true }), []);
  const proven = blocked({ kb: knowledge(ROWS), isProtected: true });
  assert.ok(proven.length > 0 && proven.length <= 3, proven.join("\n"));
  for (const text of proven) assert.ok(ROWS[/count\('(\w+)'/.exec(text)[1]] > PROVEN_SCAN_ROWS, text);
});

test("the SKILL and guide examples give no PERF block in any mode, nor do the negative corpus' scripts", () => {
  const guide = readFileSync(new URL("../../skills/ai-4-snow/glide-reference.md", import.meta.url), "utf8");
  const examples = [...negativeCorpus(), ...jsBlocks(guide).map((text, i) => ({ name: `guide/example-${i + 1}`, text }))];
  assert.ok(examples.some(({ name }) => name.startsWith("guide/")) && examples.some(({ name }) => name.startsWith("skill/")));
  for (const [mode, options] of Object.entries(MODES)) {
    for (const { name, text } of examples) assert.deepEqual(perfBlocks(judge(text, options)), [], `${mode}: ${name}`);
  }
});

test("a question on a protected instance with knowledge passes without --force", () => {
  // "Which priorities do the open incidents have, and which are the newest five?"
  const text = [
    "var ga = new GlideAggregate('incident');",
    "ga.addQuery('active', true);",
    "ga.addAggregate('COUNT');",
    "ga.groupBy('priority');",
    "ga.query();",
    "var out = { byPriority: {}, newest: [] };",
    "while (ga.next()) out.byPriority[ga.getValue('priority')] = ga.getAggregate('COUNT');",
    "var gr = new GlideRecord('incident');",
    "gr.addQuery('active', true);",
    "gr.orderByDesc('sys_created_on');",
    "gr.setLimit(5);",
    "gr.query();",
    "while (gr.next()) out.newest.push(gr.getValue('number'));",
    "return out;",
  ].join("\n");
  const verdict = judge(text, { kb: knowledge(ROWS), isProtected: true });
  assert.deepEqual([verdict.decision, perf(verdict), verdict.forced], ["pass", [], []]);
});

test("next and the order of the blocks put KB and CORR fixes before PERF ones; the PERF fixes keep the question", () => {
  const verdict = judge("var gr = new GlideRecord('syslog');\ngr.addQuery('level', 2);\ngr.query();\nvar count = 0;\nif (gr.next()) count++;\nreturn cuont;");
  assert.deepEqual(
    verdict.findings.filter((f) => f.action === "block").map((f) => f.rule),
    ["CORR-UNDEFINED-VAR", "PERF-HUGE-TABLE"],
  );
  assert.equal(verdict.next, "Fix the 2 finding(s) with resolve=fix, the KB and CORR ones before the PERF ones, and run again.");
  assert.match(verdict.findings.find((f) => f.rule === "PERF-HUGE-TABLE").fix, /Take the window from the question, or ask the user for one/);
  assert.match(judge("return A4S.count('task');").findings[0].fix, /Never narrow the question/);
});

// FIX-228 drops the groups of a filter past 64 queries of ^NQ: a limit must not hide a condition that was in them.
test("past 64 queries of ^NQ a limit hides neither a condition that matches inside a value nor a missing bound", () => {
  const states = (n, first) => [first, ...Array.from({ length: n - 1 }, (_, i) => `state=${i}`)].join("^NQ");
  const read = (limit, ...queries) =>
    `var gr = new GlideRecord('task');\n${queries.map((q) => `gr.addEncodedQuery('${q}');\n`).join("")}gr.setLimit(${limit});\ngr.query();\nwhile (gr.next()) A4S.log(gr.getUniqueValue());`;
  const LIKE = "short_descriptionLIKEvpn";
  const scan = (text, options) => perf(judge(text, options)).filter((f) => f.startsWith("PERF-HOT-TABLE-SCAN"));
  const proven = { kb: knowledge(ROWS), isProtected: true };
  assert.ok(ROWS.task > PROVEN_SCAN_ROWS);
  for (const [name, text] of [
    ["64 queries", read(5, states(64, LIKE))],
    ["65 queries", read(5, states(65, LIKE))],
    ["the last of 65", read(5, states(65, "state=x").replace("state=63", LIKE))],
    ["8 x 9, in the first", read(5, states(8, LIKE), states(9, "active=true"))],
    ["8 x 9, in the second", read(5, states(8, "active=true"), states(9, LIKE))],
    ["beside 65 queries", read(5, states(65, "active=true"), LIKE)],
    ["GlideQuery", `return GlideQuery.parse('task', '${states(65, LIKE)}').limit(5).select('number').toArray(5);`],
  ]) {
    assert.deepEqual(scan(text, { isProtected: true }), ["PERF-HOT-TABLE-SCAN:warn"], name);
    assert.deepEqual(scan(text, proven), ["PERF-HOT-TABLE-SCAN:block"], name);
  }
  for (const n of [64, 65]) {
    assert.deepEqual(perf(judge(read(5, states(n, "active=true")), proven)), [], `${n} queries without one, bounded`);
    assert.deepEqual(scan(read(500000, states(n, "active=true")), { isProtected: true }), ["PERF-HOT-TABLE-SCAN:warn"], `${n} queries, a limit past the bound`);
  }
});
