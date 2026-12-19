// Correctness and performance rules (SAN-13, SAN-14, ARCH-19): the parts that use the
// knowledge build of the instance (kb-mini plus a script include, through the real access
// layer), the negative corpus with that knowledge, and the policy escalations end to end; and
// the rules' robustness (FIX-026): long names, deep chains, one finding per occurrence.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeScript, createSource, parseSource } from "../../build/analyzer/index.js";
import { MAX_TYPO_WORK, TYPO_UNREAD, editDistance, typoIndex } from "../../build/analyzer/rules/correctness.js";
import { MAX_GLIDE_QUERY_PATHS, MAX_GLIDE_QUERY_STEPS, MAX_QUERIES_PER_RECORD, perfRule } from "../../build/analyzer/rules/perf.js";
import { MAX_RUN_DEPTH, MAX_RUN_POINTS } from "../../build/analyzer/rules/runs.js";
import { MAX_LISTS, MAX_STEPS, MAX_TEXTS, MAX_THINGS, MIN_ALL_STEPS, pointsTo } from "../../build/analyzer/rules/points-to.js";
import { recordEscapes } from "../../build/analyzer/record-escapes.js";
import { analyzeScopes } from "../../build/analyzer/scope.js";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { walk } from "../../build/analyzer/walk.js";
import { openSchema } from "../../build/knowledge/schema.js";
import { writeKnowledge } from "../../build/knowledge/store.js";
import { KB_FIXTURES, negativeCorpus } from "../support/analyzer-corpus.mjs";
import { plausible } from "../support/knowledge.mjs";
import { assertSchema } from "../support/schema.mjs";
import { assertCostRatio, assertLinear } from "../support/timing.mjs";
import { closeBeforeCleanup, tempDir } from "../support/tmp.mjs";

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "build", "bin.js");

/** kb-mini, optionally with script includes, as the CLI hands a build to the analyzer. */
function miniKnowledge(scriptIncludes) {
  const home = tempDir("ai4snow-quality-kb-");
  const extracted = JSON.parse(readFileSync(new URL("extracted.json", KB_FIXTURES), "utf8"));
  if (scriptIncludes)
    extracted.datasets.script_includes = scriptIncludes.map((api, i) => [
      String(i).padStart(32, "0"),
      api,
      "1",
      "0",
      "public",
      "global",
      api.split(".").pop(),
      "",
    ]);
  const meta = writeKnowledge("mini", "example.service-now.com", plausible(extracted), 1, home);
  const schema = openSchema("mini", home);
  closeBeforeCleanup(() => schema.close());
  return { schema, build: meta.buildId };
}

let knowledge;
let withoutIncludes;
before(() => {
  // The instance has the classes the negative corpus uses.
  knowledge = miniKnowledge(["global.CleanupUtil", "global.ChangeRequest", "global.CIUtils", "global.Helper"]);
  withoutIncludes = miniKnowledge();
});

const flags = (extra = {}) => ({ write: false, allow: [], force: false, allowProtected: false, ...extra });
const judge = (script, extra = {}, context = { protected: false }, kb) =>
  judgeScript(script, { flags: flags(extra), context, includeInfo: true, all: true, ...(kb ? { knowledge: kb } : {}) });
const actionOf = (verdict, rule) => verdict.findings.find((f) => f.rule === rule)?.action;
/** The findings whose rule starts with `prefix`, as RULE@line:action, sorted. */
const found = (verdict, prefix) =>
  verdict.findings
    .filter((f) => f.rule.startsWith(prefix))
    .map((f) => `${f.rule}@${f.line}:${f.action}`)
    .sort();

test("CORR-DOTWALK-UNKNOWN: with knowledge, a dot-walk through a field that is not a reference blocks", () => {
  const script = [
    "var gr = new GlideRecord('incident');",
    "if (!gr.get(A4S.params.id)) return null;",
    "var a = gr.short_description.name;", // 3: short_description is a string
    "var b = gr.caller_id.manager.name.toString();", // 4: references all the way
    "var c = gr.u_missing.name;", // 5: no such field: KB-UNKNOWN-FIELD's, not this rule's
    "var d = gr.short_description.getDisplayValue();", // 6: an element method
    "return [String(a), b, String(c), d];",
  ].join("\n");
  assert.deepEqual(found(judge(script, {}, undefined, knowledge), "CORR-DOTWALK"), ["CORR-DOTWALK-UNKNOWN@3:block"]);
  assert.deepEqual(found(judge(script), "CORR-DOTWALK"), []);
  assert.deepEqual(found(judge(script, {}, undefined, { ...knowledge, stale: "older than 30 days" }), "CORR-DOTWALK"), []);
});

test("CORR-UNDEFINED-VAR: with the knowledge's script includes, an unknown capitalised name is reported too", () => {
  const script = "var a = new CleanupUtil();\nvar b = new MissingUtil();\nreturn [a.run(), b.run()];";
  assert.deepEqual(found(judge(script), "CORR-"), []);
  assert.deepEqual(found(judge(script, {}, undefined, knowledge), "CORR-"), ["CORR-UNDEFINED-VAR@2:warn"]);
  // A build without script includes, or a stale one, cannot tell: no finding.
  assert.deepEqual(found(judge(script, {}, undefined, withoutIncludes), "CORR-"), []);
  assert.deepEqual(found(judge(script, {}, undefined, { ...knowledge, stale: "older than 30 days" }), "CORR-"), []);
});

test("CORR-UNDEFINED-VAR: a class named like its variable is not a typo of it; a misspelt variable still is (FIX-007)", () => {
  const idioms =
    "var gr = new GlideRecord('change_request');\nif (!gr.get(A4S.params.id)) return null;\nvar changeRequest = new ChangeRequest(gr);\nvar ciUtils = new CIUtils();\nvar helper = new Helper();\nreturn [changeRequest, ciUtils, helper].length;";
  assert.deepEqual(found(judge(idioms), "CORR-UNDEFINED-VAR"), []);
  assert.deepEqual(found(judge(idioms, {}, undefined, knowledge), "CORR-UNDEFINED-VAR"), []);
  // An instance without the three classes: each is an unknown name, a warning, not a typo.
  assert.deepEqual(found(judge(idioms, {}, undefined, miniKnowledge(["global.CleanupUtil"])), "CORR-UNDEFINED-VAR"), [
    "CORR-UNDEFINED-VAR@3:warn",
    "CORR-UNDEFINED-VAR@4:warn",
    "CORR-UNDEFINED-VAR@5:warn",
  ]);
  // A misspelt variable is still the typo that blocks: a letter dropped, a case slip, a capital on a
  // count, a capitalised misspelling, a case slip of a capitalised name the script declares (beside a
  // variable named like it too).
  for (const [script, declared] of [
    ["var changeRequest = 1;\nreturn changeRequst;", "changeRequest"],
    ["var sysId = 'abc';\nreturn sysID;", "sysId"],
    ["var count = 0;\nCount++;\nreturn count;", "count"],
    ["var changeRequest = 1;\nreturn ChangeRequst;", "changeRequest"],
    ["var Kg = 1;\nreturn KG;", "Kg"],
    ["function KgFix() {}\nreturn new KGFix();", "KgFix"],
    ["function KgFix() {}\nvar kgfix = new KgFix();\nreturn new KGFix();", "KgFix"],
    ["var KGX = 5;\nvar kgx = 1;\nreturn Kgx;", "kgx"],
  ]) {
    const finding = judge(script).findings.find((f) => f.rule === "CORR-UNDEFINED-VAR");
    assert.deepEqual([finding?.action, finding?.suggestions], ["block", [declared]], script);
  }
});

test("PERF rules use the knowledge's table hierarchy: a child of task is a large table", () => {
  const script =
    "var gr = new GlideRecord('incident');\ngr.addQuery('category', 'network');\ngr.orderBy('category');\ngr.setLimit(10);\ngr.query();\nreturn gr.getRowCount();";
  assert.deepEqual(found(judge(script), "PERF-"), ["PERF-GETROWCOUNT@6:warn"]);
  const verdict = judge(script, {}, undefined, knowledge);
  assert.deepEqual(found(verdict, "PERF-"), ["PERF-GETROWCOUNT@6:warn", "PERF-HOT-TABLE-SCAN@5:warn"]);
  assert.match(verdict.findings.find((f) => f.rule === "PERF-GETROWCOUNT").message, /a large table/);
});

test("PERF-GETROWCOUNT is only info on a table the row counts say is small", () => {
  const source = createSource("var gr = new GlideRecord('u_small');\ngr.query();\nreturn gr.getRowCount();");
  const parsed = parseSource(source);
  const findings = walk(parsed.program, [perfRule({ rowCount: () => 40 })], { source }).findings;
  assert.deepEqual(
    findings.map((f) => `${f.rule}:${f.action}`),
    ["PERF-GETROWCOUNT:info"],
  );
});

// FIX-102, FIX-126, FIX-135: a timing test compares the CPU time per unit of a size and of at least
// eight times it on the same runner, so that the machine's speed does not decide it (assertLinear).
const LINEAR = 3;

test("PERF-HUGE-TABLE reads the filters of 64 queries of one variable one by one; past that a query on a huge table blocks (medium), in linear time (FIX-006)", () => {
  assert.equal(MAX_QUERIES_PER_RECORD, 64);
  const window = "gr.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));";
  const script = (queries) =>
    ["var gr = new GlideRecord('syslog');", window, ...Array.from({ length: queries }, () => "gr.query();"), "return gr.next();"].join("\n");
  // The analysis, not the verdict, which groups findings of one rule.
  const heavy = (analysis) => analysis.findings.filter((f) => f.rule === "PERF-HUGE-TABLE").map((f) => `${f.line}:${f.confidence ?? "high"}`);
  assert.deepEqual(heavy(analyzeScript(script(64))), []);
  assert.deepEqual(heavy(analyzeScript(script(66))), ["67:medium", "68:medium"]);
  assert.equal(judge(script(66)).decision, "block");
  const many = assertLinear(analyzeScript, script, [2_500, 20_000], LINEAR, "queries");
  assert.equal(heavy(many).length, 20_000 - 64);
});

/** Whether a script gets PERF-HUGE-TABLE, or fails to be analyzed. */
const heavyIn = (script) => {
  const { findings } = analyzeScript(script);
  assert.ok(!findings.some((f) => f.rule === "ANALYZER-INTERNAL"));
  return findings.some((f) => f.rule === "PERF-HUGE-TABLE");
};
const scanOf = (table) => `var kgfixLogs = new GlideRecord(${table});\nkgfixLogs.query();\nreturn kgfixLogs.next();`;

test("PERF-HUGE-TABLE follows a table through any number of helpers (FIX-124)", () => {
  for (const helpers of [31, 32, 1000]) {
    const script = [
      "function h0(t) { var gr = new GlideRecord(t); gr.query(); return gr.next(); }",
      ...Array.from({ length: helpers }, (_, i) => `function h${i + 1}(t) { return h${i}(t); }`),
      `return h${helpers}('syslog');`,
    ].join("\n");
    assert.equal(heavyIn(script), true, `${helpers} helpers`);
  }
});

test("no number of large tables hides a huge one the same argument can take (FIX-124)", () => {
  for (const count of [1, 16, 64, 200]) {
    const large = Array.from({ length: count }, (_, i) => `'cmdb_ci_x${i}'`);
    for (const names of [
      ["'syslog'", ...large],
      [...large, "'syslog'"],
    ]) {
      const each = (body) => `[${names.join(", ")}].forEach(function (t) {\n  ${body}\n});`;
      for (const body of [
        "var gr = new GlideRecord(t);\n  gr.query();",
        "A4S.count(t);",
        "new GlideQuery(t).select('name').toArray(10);",
        "var q = new GlideQuery(A4S.params.a ? t : 'incident');\n  q.select('name').toArray(10);",
      ])
        assert.equal(heavyIn(each(body)), true, `${names[0]} first of ${names.length}: ${body}`);
    }
  }
  // The paths to a GlideQuery's constructor: those to a large table do not count.
  const two = `function read(a, b) {\n  var q = new GlideQuery(a);\n  if (A4S.params.x) q = new GlideQuery(b);\n  return q.select('name').toArray(10);\n}\n${Array.from({ length: 20 }, (_, i) => `read('cmdb_ci_x${i}', 'syslog');`).join("\n")}`;
  assert.equal(heavyIn(two), true);
});

test("an object or a list that grows does not hide a huge table named elsewhere, before it or after it (FIX-124)", () => {
  const scan = "function scan(t) {\n  var gr = new GlideRecord(t);\n  gr.query();\n}\nscan('syslog');";
  for (const line of [
    (i) => `o = { ...o, k${i}: 'v${i}' };`,
    (i) => `o = Object.assign({ k${i}: 'v${i}' }, o);`,
    (i) => `o = Object.assign({}, o, { k${i}: 1 });`,
    (i) => `l = [...l, 'v${i}'];`,
    (i) => `l = l.concat(['v${i}']);`,
    // It takes every step there is: the huge tables the script names are given then.
    (i) => `l = l.map(function (x) { return x + '${i}'; });`,
  ]) {
    for (const count of [25, 60, 400]) {
      const grown = ["var o = {}, l = ['a'];", ...Array.from({ length: count }, (_, i) => line(i))].join("\n");
      for (const script of [`${scan}\n${grown}`, `${grown}\n${scan}`]) assert.equal(heavyIn(script), true, `${count} times ${line(0)}`);
    }
  }
});

test("when the steps run out, a huge table counts however the script spells it (FIX-124)", () => {
  const list = `var ids = [${Array.from({ length: 60 }, (_, i) => `'a${i}'`).join(", ")}];\n`;
  for (const work of ["ids = ids.filter(function (x) { return x !== '0'; });", "ids = ids.map(function (x) { return x + '0'; });"]) {
    const worked = list + `${work}\n`.repeat(200);
    for (const name of ["'syslog'", "`syslog`", "'sys' + 'log'", "p + 'log'", "`${p}log`", "(A4S.params.x ? 'incident' : p + 'log')"]) {
      const scan = `var p = 'sys';\n[${name}, 'incident'].forEach(function (t) {\n  var gr = new GlideRecord(t);\n  gr.query();\n});\n`;
      for (const script of [scan + worked, worked + scan]) assert.equal(heavyIn(script), true, `${name}, ${work}`);
    }
  }
});

test("a script that puts an output or a query together does not run out of steps (FIX-124)", () => {
  // The script names a huge table, so a search that stops early would block the helper's read.
  const start = `var logs = new GlideRecord('syslog');
logs.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
logs.query();
function small(t) {
  var gr = new GlideRecord(t);
  gr.setLimit(5);
  gr.query();
}
small('incident');\n`;
  const list = (n, item) => `[${Array.from({ length: n }, (_, i) => item(i)).join(", ")}]`;
  const word = (i) => `'a${i}'`;
  for (const [name, script] of Object.entries({
    "a recursive dump": (n) =>
      `function dump(o, ind) {\n  var s = '';\n  for (var k in o) {\n    if (typeof o[k] === 'object') s += ind + k + ':\\n' + dump(o[k], ind + '  ');\n    else s += ind + k + ': ' + o[k] + '\\n';\n  }\n  return s;\n}\ngs.info(dump(${list(n, (i) => `{ b: 'x${i}', c: 'y' }`)}, ''));`,
    "padded columns": (n) =>
      `function pad(s, w) {\n  while (s.length < w) s += ' ';\n  return s;\n}\ngs.info(${list(n, (i) => `['n${i}', 'v${i}']`)}.map(function (r) {\n  return r.map(function (c) {\n    return pad(c, 10);\n  }).join(' | ');\n}).join('\\n'));`,
    "a list filtered and added to": (n) =>
      `var l = ${list(n, word)};\n${"l = l.filter(function (x) { return x !== 'a1'; });\nl = l.concat(['z']);\n".repeat(3)}gs.info(l.join(', '));`,
    "a list put in order": (n) => `gs.info(${list(n, word)}.filter(function (x) { return x; }).sort().map(function (x) { return '- ' + x; }).join('\\n'));`,
    "an encoded query": (n) =>
      `var t = new GlideRecord('incident');\nt.addEncodedQuery(${list(n, word)}.map(function (x) { return 'number=' + x; }).join('^OR'));\nt.query();`,
    // More rows than one variable holds one by one: the others keep their columns.
    "rows with a huge table in another column": (n) =>
      `${list(n, (i) => `['u_${i}', 'sys_email']`)}.forEach(function (row) {\n  var [first] = row;\n  var one = new GlideRecord(row[0]);\n  one.query();\n  var two = new GlideRecord(first);\n  two.query();\n});`,
  }))
    for (const n of [3, 10, 30, 64, 200, 1000]) assert.equal(heavyIn(start + script(n)), false, `${name}, ${n}`);
  const last = (row) =>
    `${list(100, (i) => (i === 99 ? row : "['incident', 'x']"))}.forEach(function (row) {\n  var gr = new GlideRecord(row[0]);\n  gr.query();\n});`;
  assert.deepEqual([heavyIn(last("['syslog', 'x']")), heavyIn(last("['x', 'syslog']"))], [true, false]);
});

test("a text too long for a table's name is not built, and a long conditional expression is followed (FIX-124)", () => {
  const long = (n, c = "a") => c.repeat(n);
  for (const name of [
    `'${long(4000)}'.replace(/a/g, "${long(100, "$'")}")`,
    `'${long(4000)}'.replaceAll('a', '${long(200_000, "b")}')`,
    `[${long(1500, "'a',")}].join('${long(400_000, "c")}')`,
    `${long(1000, "A4S.params.a ? 'x' : ")}'y'`,
  ]) {
    const findings = analyzeScript(scanOf(`(${name}) + 'z'`)).findings.map((f) => f.rule);
    assert.ok(!findings.includes("ANALYZER-INTERNAL"), name.slice(0, 40));
  }
});

test("the texts a table's name is built from are bounded (FIX-124)", () => {
  const list = (n, last) => `[${[...Array.from({ length: n - 1 }, (_, i) => `'x${i}'`), `'${last}'`].join(", ")}]`;
  // Texts of one variable: the huge tables are always among them, the parts of a name only within the bound.
  const built = (n) => `var kgfixOut;\n${list(n, "log")}.forEach(function (t) {\n  var gr = new GlideRecord('sys' + t);\n  gr.query();\n});`;
  assert.deepEqual([heavyIn(built(MAX_TEXTS)), heavyIn(built(MAX_TEXTS + 1))], [true, false]);
  const named = (n) => `${list(n, "syslog")}.forEach(function (t) {\n  var gr = new GlideRecord(t);\n  gr.query();\n});`;
  assert.equal(heavyIn(named(5000)), true);
  // Objects that reach one variable: past the bound one stands for all the others.
  const objects = (n, at) =>
    `var l = [];\n${Array.from({ length: n }, (_, i) => `l.push({ t: '${i === at ? "syslog" : "incident"}' });`).join("\n")}\nvar gr = new GlideRecord(l[A4S.params.i].t);\ngr.query();`;
  for (const at of [0, 1, MAX_THINGS, 2 * MAX_THINGS - 1]) assert.equal(heavyIn(objects(2 * MAX_THINGS, at)), true, `object ${at}`);
  // Lists made from one another.
  const lists = (n) => scanOf(`['sys', 'log']${".reverse()".repeat(2 * n)}.join('')`);
  assert.deepEqual([heavyIn(lists((MAX_LISTS - 2) / 2)), heavyIn(lists(MAX_LISTS))], [true, false]);
});

const WANTED = {
  rank: (text) => (text.startsWith("syslog") ? "huge" : text === "task" ? "large" : undefined),
  startsHuge: (text) => text.startsWith("syslog"),
  stringsOf: () => undefined,
};

test("following a table's name stays linear in the script (FIX-124)", () => {
  const lines = (n, line) => Array.from({ length: n }, (_, i) => line(i)).join("\n");
  for (const [name, script] of Object.entries({
    "a join of many elements": (n) => `var a = A4S.params.x ? 'a' : 'b';\n${scanOf(`[${Array.from({ length: n }, () => "a").join(", ")}].join('')`)}`,
    "elements added one by one": (n) => `var p = [];\n${lines(n, (i) => `p.push('a${i}');`)}\n${scanOf("p.join('')")}`,
    "a list joined to itself again and again": (n) => `var a = ['x'];\n${lines(n, () => "a = a.concat(a);")}\n${scanOf("a.join('')")}`,
    "a name that grows": (n) => `var t = 's';\n${lines(n, (i) => `t += 'a${i}';`)}\n${scanOf("t")}`,
    "helpers that call each other": (n) => `${lines(n, (i) => `function f${i}(a) { return f${(i * 7 + 1) % n}(a + '${i}'); }`)}\n${scanOf("f0('s')")}`,
    "functions kept in a list": (n) =>
      `${lines(n, (i) => `function f${i}(a, b) { return a + b; }`)}\nvar l = [${Array.from({ length: n }, (_, i) => `f${i}`).join(", ")}];\n${lines(n, (i) => `l[A4S.params.x](l[A4S.params.y]('a${i}', 'b'), 'c');`)}\n${scanOf("l[0]('sys', 'log')")}`,
    "a pattern of many properties taken apart at many calls": (n) =>
      `function f({ ${Array.from({ length: n }, (_, i) => `p${i}`).join(", ")} }) { return p0; }\n${lines(n, () => "f({});")}\n${scanOf("f({ p0: 'a' })")}`,
    "many parameters given by spread arguments at many calls": (n) =>
      `function f(${Array.from({ length: n }, (_, i) => `p${i}`).join(", ")}) { return p0; }\nvar l = [${Array.from({ length: n }, (_, i) => `'a${i}'`).join(", ")}];\n${lines(n, () => "f(...l);\nf.apply(null, l);")}\n${scanOf("f('a')")}`,
    "objects made from one another": (n) => `var o = {};\n${lines(n, (i) => `o = Object.assign({ k${i}: 'v${i}' }, o);`)}\n${scanOf("o.k0")}`,
  })) {
    // The steps taken are bounded per node of the script, past those that any script may take.
    const prepared = new Map(
      [1000, 2000].map((n) => {
        const { program } = parseSource(createSource(script(n)));
        const constructor = program.body.find((node) => node.declarations?.[0].id.name === "kgfixLogs").declarations[0].init;
        return [n, { program, scopes: analyzeScopes(program), table: constructor.arguments[0] }];
      }),
    );
    const search = (n) => {
      const { program, scopes, table } = prepared.get(n);
      const search = pointsTo(program, scopes, WANTED);
      search.textsOf(table);
      return search.cost();
    };
    // The steps are counted, not timed. One past the bound finishes what it began: a text of many
    // parts, or a call of many arguments.
    for (const n of [1000, 2000]) {
      const { steps, nodes } = search(n);
      assert.ok(steps <= Math.max(MAX_STEPS * nodes, MIN_ALL_STEPS) + 64 * nodes, `${name}: ${steps} steps for ${nodes} nodes`);
    }
  }
});

test("PERF-HUGE-TABLE on a GlideQuery: past 16 paths or the step bound, the read's own table blocks with an unknown filter (FIX-006)", () => {
  assert.deepEqual([MAX_GLIDE_QUERY_PATHS, MAX_GLIDE_QUERY_STEPS], [16, 4096]);
  const heavy = (script) =>
    analyzeScript(script, { es: "es2021" })
      .findings.filter((f) => f.rule === "PERF-HUGE-TABLE")
      .map((f) => f.confidence ?? "high");
  const paths = (windowed) =>
    [
      "var q = new GlideQuery('syslog').where('sys_created_on', '>', gs.hoursAgoStart(1));",
      ...Array.from({ length: windowed }, () => "if (A4S.params.a) q = new GlideQuery('syslog').where('sys_created_on', '>', gs.hoursAgoStart(1));"),
      "q = new GlideQuery('syslog').where('sys_created_on', '>', gs.hoursAgoStart(1));",
      "if (A4S.params.b) q = new GlideQuery('syslog');",
      "return q.select('message').toArray(5);",
    ].join("\n");
  // 15 windowed paths and the open one are read; after 16 windowed ones the open one is cut off.
  assert.deepEqual(heavy(paths(13)), ["high"]);
  assert.deepEqual(heavy(paths(14)), ["medium"]);
  assert.deepEqual(heavy(paths(13).replace("if (A4S.params.b) q = new GlideQuery('syslog');\n", "")), []);
  // The same at the path bound when the table is a helper's argument.
  const helper =
    paths(14)
      .replace("var q", "function g(t) {\nvar q")
      .replace(/GlideQuery\('syslog'\)/g, "GlideQuery(t)") + "\n}\ng('syslog');";
  assert.deepEqual(heavy(helper), ["medium"]);
  // One step for the read's variable and one per definition: 4094 unknown ones and the GlideQuery fill the bound.
  const steps = (unknown) =>
    [
      "var q;",
      ...Array.from({ length: unknown }, () => "if (A4S.params.a) q = make();"),
      "q = new GlideQuery('syslog');",
      "return q.select('message').toArray(5);",
    ].join("\n");
  assert.deepEqual(heavy(steps(MAX_GLIDE_QUERY_STEPS - 2)), ["high"]);
  assert.deepEqual(heavy(steps(MAX_GLIDE_QUERY_STEPS - 1)), ["medium"]);
});

test("PERF-HUGE-TABLE stays linear with many writes of a helper's table and many calls of the helper (FIX-006)", () => {
  const script = (n) =>
    [
      "function h(t) {",
      "  var gr = new GlideRecord(t);",
      ...Array.from({ length: n }, () => "  if (A4S.params.a) gr = new GlideRecord(t);"),
      ...Array.from({ length: 64 }, () => "  gr.query();"),
      "}",
      ...Array.from({ length: n }, () => "h('syslog');"),
    ].join("\n");
  const findings = assertLinear(analyzeScript, script, [1_000, 8_000], LINEAR, "writes and calls").findings.filter((f) => f.rule === "PERF-HUGE-TABLE");
  assert.equal(findings.length, 64);
});

test("PERF-HUGE-TABLE stays linear with many writes in one helper and many calls of it before 64 queries (FIX-006)", () => {
  // Each query asked, for every write, whether its function has run yet: cubic, 38 s at 4,000.
  const script = (n) =>
    [
      "var gr = new GlideRecord('syslog');",
      "function reset() {",
      ...Array.from({ length: n }, () => "  if (A4S.params.a) gr = new GlideRecord('syslog');"),
      "}",
      ...Array.from({ length: 64 }, () => "gr.query();"),
      ...Array.from({ length: n }, () => "reset();"),
    ].join("\n");
  const findings = assertLinear(analyzeScript, script, [500, 4_000], LINEAR, "writes and calls").findings.filter((f) => f.rule === "PERF-HUGE-TABLE");
  assert.equal(findings.length, 64);
});

test("PERF-HUGE-TABLE stays linear with many conditions deep in nested ifs before 64 queries (FIX-006, FIX-102)", () => {
  // Each condition's arms were compared with the query's one by one: 19 s at a depth of 600 with
  // 6,000 conditions. Linear code costs the conditions times the depth whatever the number of
  // queries; the quadratic form costs 64 queries times that.
  const script = (queries) =>
    [
      "var gr = new GlideRecord('syslog');",
      ...Array.from({ length: 600 }, (_, i) => `if (A4S.params.a${i % 5}) {`),
      ...Array.from({ length: 1500 }, () => "gr.addQuery('level', 2);"),
      ...Array.from({ length: queries }, () => "gr.query();"),
      ...Array.from({ length: 600 }, () => "}"),
    ].join("\n");
  const [one, many] = [script(1), script(64)];
  // 1.1 to 1.3 measured for the linear code, 2.7 for a check of every arm.
  const analysis = assertCostRatio(
    () => analyzeScript(one),
    () => analyzeScript(many),
    1.8,
    "64 queries against one",
  );
  assert.equal(analysis.findings.filter((f) => f.rule === "PERF-HUGE-TABLE").length, 64);
});

test("PERF-HUGE-TABLE stays linear with many records, 64 queries each, and many calls of a helper that writes them (FIX-006)", () => {
  // Each query checked every call of the writing helper: 5 s at 100 records and 50,000 calls.
  const script = (records) =>
    [
      ...Array.from(
        { length: records },
        (_, i) => `var g${i} = new GlideRecord('syslog');\ng${i}.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));\n` + `g${i}.query();\n`.repeat(64),
      ),
      "function reset() {",
      ...Array.from({ length: records }, (_, i) => `  if (A4S.params.a) g${i} = new GlideRecord('syslog');`),
      "}",
      ...Array.from({ length: records * 500 }, () => "reset();"),
    ].join("\n");
  const findings = assertLinear(analyzeScript, script, [6, 96], LINEAR, "records and calls").findings.filter((f) => f.rule === "PERF-HUGE-TABLE");
  // Past 16 calls the helper may have run before each query (fail closed).
  assert.equal(findings.length, 96 * 64);
  // A function called 130,000 times is a finding, not an analyzer failure.
  const many = analyzeScript(
    [
      "var gr = new GlideRecord('syslog');",
      "gr.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));",
      "function show() { gr.query(); }",
      "show();\n".repeat(130_000),
    ].join("\n"),
  ).findings;
  assert.deepEqual(
    many.filter((f) => f.rule === "PERF-HUGE-TABLE" || f.rule.startsWith("ANALYZER")).map((f) => `${f.rule}:${f.confidence ?? "high"}`),
    ["PERF-HUGE-TABLE:medium"],
  );
});

test("PERF-HUGE-TABLE: with --raw a top-level function read through this or global may run there; wrapped it may not (FIX-006)", () => {
  const script = [
    "var gr = new GlideRecord('syslog');",
    "function show() { gr.query(); while (gr.next()) gs.print(gr.getValue('message')); }",
    "this.show();",
    "gr.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));",
    "show();",
  ].join("\n");
  const heavy = (options, text = script) =>
    analyzeScript(text, options)
      .findings.filter((f) => f.rule === "PERF-HUGE-TABLE")
      .map((f) => f.confidence ?? "high");
  // Wrapped, the script's functions are local: `this.show` is another function.
  assert.deepEqual(heavy({}), []);
  assert.deepEqual(heavy({ raw: true }), ["medium"]);
  assert.deepEqual(heavy({ raw: true }, script.replace("this.show()", "global.show()")), ["medium"]);
});

test("PERF-HUGE-TABLE places a function's query at its calls: past 16 calls or 64 callers the window before them no longer counts (FIX-006)", () => {
  assert.deepEqual([MAX_RUN_POINTS, MAX_RUN_DEPTH], [16, 64]);
  const heavy = (script) =>
    analyzeScript(script)
      .findings.filter((f) => f.rule === "PERF-HUGE-TABLE")
      .map((f) => f.confidence ?? "high");
  const window = "var gr = new GlideRecord('syslog');\ngr.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));";
  const calls = (n) => [window, "function show() { gr.query(); }", ...Array.from({ length: n }, () => "show();")].join("\n");
  assert.deepEqual(heavy(calls(16)), []);
  assert.deepEqual(heavy(calls(17)), ["medium"]);
  const callers = (n) =>
    [window, "function h0() { gr.query(); }", ...Array.from({ length: n }, (_, i) => `function h${i + 1}() { h${i}(); }`), `h${n}();`].join("\n");
  assert.deepEqual(heavy(callers(63)), []);
  assert.deepEqual(heavy(callers(64)), ["medium"]);
  // A chain far longer stays a finding, not an analyzer failure.
  const long = analyzeScript(callers(10_000)).findings;
  assert.deepEqual(
    long.filter((f) => f.rule === "PERF-HUGE-TABLE" || f.rule.startsWith("ANALYZER")).map((f) => `${f.rule}:${f.confidence ?? "high"}`),
    ["PERF-HUGE-TABLE:medium"],
  );
});

test("the negative corpus has no CORR/PERF block or warning with knowledge, normal or protected", () => {
  for (const { name, text } of negativeCorpus()) {
    for (const isProtected of [false, true]) {
      const verdict = judge(text, isProtected ? { allowProtected: true, reason: "r" } : {}, { protected: isProtected }, knowledge);
      const hits = verdict.findings.filter((f) => /^(CORR|PERF)-/.test(f.rule) && f.action !== "info");
      assert.deepEqual(
        hits.map((f) => `${f.rule}@${f.line}: ${f.message}`),
        [],
        `${name}, protected: ${isProtected}`,
      );
    }
  }
});

test("an unbounded sys_audit query is refused without --allow-heavy; --force and a comment do not lift it", () => {
  const script = [
    "// ai4snow-disable-file PERF-HUGE-TABLE -- tiny table here",
    "var gr = new GlideRecord('sys_audit');",
    "gr.addQuery('fieldname', 'state');",
    "gr.setLimit(10);",
    "gr.query();",
    "var out = [];",
    "while (gr.next()) out.push(gr.getValue('newvalue'));",
    "return out;",
  ].join("\n");
  for (const extra of [{}, { force: true }]) {
    const verdict = judge(script, extra);
    assert.equal(verdict.decision, "block");
    const huge = verdict.findings.find((f) => f.rule === "PERF-HUGE-TABLE");
    assert.deepEqual([huge.action, huge.resolve, huge.line, huge.unlock], ["block", "fix", 5, "--allow-heavy"]);
    assert.match(huge.fix, /sys_created_on/);
    assert.equal(verdict.next, "Fix the 1 finding(s) with resolve=fix and run again.");
  }
  assert.equal(actionOf(judge(script), "META-SUPPRESS-IGNORED"), "warn");
  const allowed = judge(script, { allowHeavy: true });
  assert.deepEqual([allowed.decision, actionOf(allowed, "PERF-HUGE-TABLE")], ["warn", "warn"]);
  const windowed = judge(script.replace("'fieldname', 'state'", "'sys_created_on', '>=', gs.hoursAgoStart(1)"));
  assert.equal(actionOf(windowed, "PERF-HUGE-TABLE"), undefined);
});

test("escalations: PERF warnings block on a protected instance; runtime-failure CORR blocks a writing script", () => {
  const unbounded =
    "var gr = new GlideRecord('incident');\ngr.addQuery('active', true);\ngr.query();\nvar n = [];\nwhile (gr.next()) n.push(gr.getValue('number'));\nreturn n;";
  assert.equal(actionOf(judge(unbounded), "PERF-UNBOUNDED-QUERY"), "warn");
  assert.equal(actionOf(judge(unbounded, { allowProtected: true, reason: "r" }, { protected: true }), "PERF-UNBOUNDED-QUERY"), "block");

  const read = "var gr = new GlideRecord('incident');\nif (gr.get(A4S.params.id)) gs.info(helper(gr));\nreturn 1;";
  assert.equal(actionOf(judge(read), "CORR-UNDEFINED-VAR"), "warn");
  const write = read.replace("gs.info(helper(gr))", "{ gr.setValue('state', helper(gr)); gr.update(); }");
  const verdict = judge(write, { write: true, reason: "r" });
  assert.deepEqual([verdict.decision, actionOf(verdict, "CORR-UNDEFINED-VAR")], ["block", "block"]);
});

// --- Robustness (FIX-026: the retroactive review of B-612, findings 5, 6, 7 and 10) ----------

test("names longer than 64 characters are never a typo: two 24 000-character names are judged at once, in bounded memory", () => {
  const name = (length, last) => `v${"a".repeat(length - 2)}${last}`;
  const script = (length) => `var ${name(length, "a")} = 1;\nreturn ${name(length, "b")};`;
  // A full distance matrix of these names exhausted any heap: the process died without its JSON.
  const child = spawnSync(process.execPath, ["--max-old-space-size=64", bin, "check", "-"], {
    input: script(24_000),
    encoding: "utf8",
    env: { PATH: process.env.PATH, AI4SNOW_HOME: tempDir("ai4snow-quality-cli-") },
  });
  assert.equal(child.status, 0, child.stderr.slice(0, 500));
  const doc = JSON.parse(child.stdout);
  assertSchema(doc, 0);
  assert.deepEqual(
    doc.analysis.findings.map((f) => `${f.rule}:${f.action}`),
    ["CORR-UNDEFINED-VAR:warn"],
  );
  assert.equal(assertLinear(judge, script, [3_000, 24_000], LINEAR, "two names").decision, "warn");
  // Up to 64 characters a near name is still the typo that blocks.
  assert.equal(actionOf(judge(script(64)), "CORR-UNDEFINED-VAR"), "block");
  assert.equal(actionOf(judge(script(65)), "CORR-UNDEFINED-VAR"), "warn");
});

test("the did-you-mean distance equals the full optimal-string-alignment distance within its cap", () => {
  const full = (a, b) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
    for (let i = 1; i <= a.length; i++)
      for (let j = 1; j <= b.length; j++) {
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    return d[a.length][b.length];
  };
  let seed = 7;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const word = () => Array.from({ length: random(9) }, () => "abc"[random(3)]).join("");
  for (let n = 0; n < 4000; n++) {
    const [a, b, max] = [word(), word(), n % 4];
    assert.equal(editDistance(a, b, max), Math.min(full(a, b), max + 1), `${a} ${b} ${max}`);
  }
  // FIX-308: only the cells near the diagonal are computed, in rows the calls share; names up to 64
  // characters and a few edits apart, and longer ones, which are never within the cap.
  for (let n = 0; n < 3000; n++) {
    const a = Array.from({ length: random(71) }, () => "abAB_1"[random(6)]).join("");
    let b = a;
    for (let edits = random(5); edits > 0; edits--) {
      const at = random(b.length + 1);
      const c = "abAB_1"[random(6)];
      b = [
        b.slice(0, at) + c + b.slice(at),
        b.slice(0, at) + b.slice(at + 1),
        b.slice(0, at) + c + b.slice(at + 1),
        b.slice(0, at) + b.slice(at + 1, at + 2) + b.slice(at, at + 1) + b.slice(at + 2),
      ][random(4)];
    }
    const max = n % 4;
    const expected = a.length > 64 || b.length > 64 ? max + 1 : Math.min(full(a, b), max + 1);
    assert.equal(editDistance(a, b, max), expected, `${a} ${b} ${max}`);
  }
});

// --- FIX-308: the did-you-mean compared each undeclared name with every declared one, in time ------
// quadratic in their number; it looks a name up by length and in a deletion index instead, and a
// script past MAX_TYPO_WORK steps is refused unread.

/** main's did-you-mean before FIX-308: every declared name compared, the first nearest kept. */
const closestByComparing = (name, bindings, classLike) => {
  if (name.length > 64) return undefined;
  const max = name.length <= 4 ? 1 : 2;
  const folded = name.toLowerCase();
  let best;
  let [variableTwin, classTwin] = [false, false];
  for (const binding of bindings) {
    if (binding.kind === "implicit" || binding.name === name) continue;
    if (classLike && binding.name.length === name.length && binding.name.toLowerCase() === folded) {
      if (/^[a-z]/.test(binding.name)) variableTwin = true;
      else classTwin = true;
    }
    const distance = editDistance(name, binding.name, max);
    if (distance <= max && (!best || distance < best.distance)) best = { name: binding.name, distance };
  }
  return variableTwin && !classTwin ? undefined : best?.name;
};

test("the did-you-mean's index answers what comparing every declared name answers: the nearest, the first declared of the nearest, the class-like reading (FIX-308)", () => {
  let seed = 308;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const pick = (list) => list[random(list.length)];
  const flip = (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase());
  // Insertions, deletions, substitutions, transpositions and a letter's case, one to three of them.
  const near = (word, alphabet) => {
    let s = word;
    for (let edits = 1 + random(3); edits > 0; edits--) {
      const at = random(s.length);
      s = [
        s.slice(0, at) + pick(alphabet) + s.slice(at),
        s.length > 1 ? s.slice(0, at) + s.slice(at + 1) : s,
        s.slice(0, at) + pick(alphabet) + s.slice(at + 1),
        s.slice(0, at) + s.slice(at + 1, at + 2) + s.slice(at, at + 1) + s.slice(at + 2),
        s.slice(0, at) + flip(s[at]) + s.slice(at + 1),
      ][random(5)];
    }
    return s;
  };
  const caseOf = (word) => [...word].map((c) => (random(2) ? c.toUpperCase() : c)).join("");
  const [byDistance, indexed, long] = [new Map(), [], { asked: 0, twins: 0 }];
  for (let round = 0; round < 20; round++) {
    const alphabet = pick(["abc", "aAbB_", "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789$", "kKİiß"]);
    // A few lengths, so that a length holds the names its index needs; some past 64 characters.
    const lengths = Array.from({ length: 1 + random(3) }, () => (random(5) === 0 ? 60 + random(11) : 1 + random(24)));
    const prefix = random(2) ? Array.from({ length: random(16) }, () => pick(alphabet)).join("") : "";
    const bindings = [];
    for (let i = 200 + random(200); i > 0; i--) {
      const length = Math.max(1, pick(lengths) + random(5) - 2);
      let name = (prefix + Array.from({ length }, () => pick(alphabet)).join("")).slice(-length);
      if (bindings.length && random(8) === 0) name = random(2) ? pick(bindings).name : near(pick(bindings).name, alphabet);
      bindings.push({ kind: random(10) === 0 ? "implicit" : pick(["var", "let", "function", "param", "class"]), name });
    }
    // Many letter-case variants of one word, declared and read: the class-like reading's twins.
    const family = round % 2 ? Array.from({ length: 3 + random(14) }, () => "abcdefghijklmnopqrstuvwxyz"[random(26)]).join("") : "";
    if (family) for (let i = 20 + random(200); i > 0; i--) bindings.push({ kind: random(10) === 0 ? "implicit" : "var", name: caseOf(family) });
    const index = typoIndex(bindings);
    for (let q = 200 + random(200); q > 0; q--) {
      const declared = pick(bindings).name;
      const name =
        family && random(3) === 0
          ? caseOf(family)
          : [near(declared, alphabet), declared, flip(declared[0]) + declared.slice(1), near(declared, alphabet).repeat(1 + random(3))][random(4)];
      if (name.length > 64) long.asked++;
      if (closestByComparing(name, bindings, true) === undefined && closestByComparing(name, bindings, false) !== undefined) long.twins++;
      for (const classLike of [/^[A-Z]/.test(name), false, true]) {
        const expected = closestByComparing(name, bindings, classLike);
        assert.equal(index.closest(name, classLike), expected, `round ${round}: ${name} (${classLike})`);
        if (expected === undefined) continue;
        const distance = editDistance(name, expected, 2);
        byDistance.set(distance, (byDistance.get(distance) ?? 0) + 1);
      }
    }
    indexed.push(index.indexed().length);
    assert.ok(index.spent() < MAX_TYPO_WORK);
  }
  // The lookups went through the deletion index, found typos one and two edits away, asked names past
  // 64 characters, and read names as classes named like their variables.
  assert.ok(indexed.filter((n) => n > 0).length >= 10, `${indexed}`);
  assert.ok(byDistance.get(1) > 1000 && byDistance.get(2) > 1000, JSON.stringify([...byDistance]));
  assert.ok(long.asked > 50 && long.twins > 100, JSON.stringify(long));
});

test("a typo within distance 2 of a declared name is still named through the deletion index, whatever the edit and wherever it is (FIX-308)", () => {
  const declared = [
    ...Array.from({ length: 64 }, (_, i) => `kgfixRecord${String(i).padStart(2, "0")}Field`),
    ...Array.from({ length: 64 }, (_, i) => `kgfixRecord${String(i).padStart(2, "0")}Fields`),
    ...Array.from({ length: 64 }, (_, i) => `kgfixRecord${String(i).padStart(2, "0")}Fieldss`),
    ...Array.from({ length: 64 }, (_, i) => `kg${String(i).padStart(2, "0")}`),
    "kgfixRecordFieldTwin",
    "kgfixRecordFieldTwim",
    "helper",
    // A capitalised name and a variable of the same letters: a capitalised misspelling is the class's typo.
    "KgfixTwinClass",
    "kgfixTwinClass",
    // The length edges: 64 characters, and 65, which is never a typo's.
    `kgfixLong${"x".repeat(51)}Name`,
    `kgfixWide${"y".repeat(52)}Name`,
  ];
  const bindings = declared.map((name) => ({ kind: "var", name }));
  bindings.push({ kind: "implicit", name: "kgfixRecord07Fielt" });
  const index = typoIndex(bindings);
  // Lookups that find nothing, until every length has its index.
  for (let i = 0; i < 200; i++) assert.equal(index.closest(`zz${i}`.padEnd(18 + (i % 3), "q"), false), undefined);
  for (let i = 0; i < 100; i++) assert.equal(index.closest(`zq${i}`.padEnd(4, "y"), false), undefined);
  assert.deepEqual(
    index.indexed().sort((a, b) => a - b),
    [4, 18, 19, 20],
  );
  for (const [name, expected, classLike = /^[A-Z]/.test(name)] of [
    ["kgfixRecord07Fiel", "kgfixRecord07Field"], // a character deleted at the end
    ["kgfixRecord07Fieldd", "kgfixRecord07Field"], // one inserted at the end: one edit from kgfixRecord07Fields too, declared later
    ["kgfixRecrod07Field", "kgfixRecord07Field"], // a transposition within the key's first twelve characters
    ["kgfixRecord07Fiedl", "kgfixRecord07Field"], // a transposition past them
    ["gkfixRecord07Field", "kgfixRecord07Field"], // a transposition at the start
    ["xgfixRecord07Field", "kgfixRecord07Field"], // a substitution at the start
    ["kgfixRecord0xField", "kgfixRecord00Field"], // ten names one edit away: the first declared
    ["gfixRecord07Fiel", "kgfixRecord07Field"], // two deletions, at both ends
    ["kgfixRecord07FieldsXY", "kgfixRecord07Fields"], // two insertions; two from kgfixRecord07Fieldss too, declared later
    ["KgfixRecord07Fieldz", "kgfixRecord07Field"], // a capital and a substitution
    ["KgfixRecord07Fieldss", undefined], // a class named like its variable (FIX-007)
    ["KgfixRecord07Fieldss", "kgfixRecord07Fieldss", false], // unless the name is assigned or counted
    ["kgfixRecord07Fielt", "kgfixRecord07Field"], // a name only assigned is no declared name
    ["kgfixRecord07Field", "kgfixRecord00Field"], // a declared name is compared with the others only
    ["kgfixRecordFieldTwio", "kgfixRecordFieldTwin"],
    ["kg7", "kg07"], // up to four characters, one edit
    ["kgx07", "kg07"], // five characters: two edits
    ["kq07", "kg07"],
    ["kq0x", undefined], // two edits on four characters
    ["KgfixTwinclass", "KgfixTwinClass"],
    [`kgfixLong${"x".repeat(51)}Nmae`, `kgfixLong${"x".repeat(51)}Name`], // 64 characters, a transposition
    [`kgfixLong${"x".repeat(50)}Name`, `kgfixLong${"x".repeat(51)}Name`], // 63
    [`kgfixLong${"x".repeat(52)}Name`, undefined], // 65: never a typo
    [`kgfixWide${"y".repeat(51)}Name`, undefined], // a typo of a 65-character name only
    ["kgfixRecord07Fxxxd", undefined],
    ["kgRecord07Field", undefined],
    ["q07", undefined],
    ["kgfixRecordFieldTwinXyz", undefined],
    ["Helper", undefined],
    ["Helper", "helper", false],
  ]) {
    assert.equal(closestByComparing(name, bindings, classLike), expected, `${name}: the expectation`);
    assert.equal(index.closest(name, classLike), expected, name);
  }
});

test("past MAX_TYPO_WORK steps the did-you-mean stops, and the script is refused unread: a certain block that no flag or comment lowers (FIX-308)", () => {
  assert.equal(MAX_TYPO_WORK, 32_000_000);
  // The unit: past its budget every new name is unread; a name answered before keeps its answer.
  const bindings = Array.from({ length: 300 }, (_, i) => ({ kind: "var", name: `kgfixName${i}` }));
  const small = typoIndex(bindings, 20_000);
  assert.equal(small.closest("kgfixNamf7", false), "kgfixName7");
  let unreadAt = -1;
  for (let i = 0; i < 100 && unreadAt < 0; i++) if (small.closest(`kgfixNome${i}`, false) === TYPO_UNREAD) unreadAt = i;
  assert.ok(unreadAt > 0, `${unreadAt}`);
  assert.ok(small.spent() <= 20_000);
  assert.equal(small.closest("kgfixNamf7", false), "kgfixName7");
  assert.equal(small.closest("kgfixNamf8", false), TYPO_UNREAD);
  assert.equal(small.closest(`k${"a".repeat(64)}`, false), undefined, "a name longer than 64 characters is never a typo");
  // Every key of the deletion index in one slot (review round 1): building it still costs a step per
  // key, a lookup pays for each key it walks past, the answers stay, and the bound refuses.
  const kept = Array.from({ length: 200 }, (_, i) => ({ kind: "var", name: `kgfix${String(i).padStart(3, "0")}` }));
  const reads = Array.from({ length: 60 }, (_, i) => `kgfixQ${String(i).padStart(2, "0")}`);
  const [spread, crowded] = [typoIndex(kept), typoIndex(kept, MAX_TYPO_WORK, () => 0)];
  for (const name of reads) assert.equal(crowded.closest(name, false), spread.closest(name, false), name);
  assert.deepEqual([spread.indexed(), crowded.indexed()], [[8], [8]]);
  assert.ok(crowded.spent() > 20 * spread.spent(), `${crowded.spent()} against ${spread.spent()}`);
  const refused = typoIndex(kept, crowded.spent() / 2, () => 0);
  assert.ok(reads.map((name) => refused.closest(name, false)).includes(TYPO_UNREAD));

  // The script: 1,000 declared names of 64 characters that share their first twelve, so that every
  // lookup meets every one of them through each of its keys, and undeclared names like them, three
  // edits from any.
  const named = (letters, i) => `kgfixbcdehjm${letters}${String(i).padStart(4, "0")}${"x".repeat(46)}`;
  const script = (uses) =>
    [
      ...Array.from({ length: 1000 }, (_, i) => `var ${named("dd", i)} = ${i};`),
      ...Array.from({ length: uses }, (_, i) => `gs.info(${named("uu", 5000 + i)});`),
    ].join("\n");
  const undeclared = (verdict) => verdict.findings.filter((f) => f.rule === "CORR-UNDEFINED-VAR");
  const bound = (verdict) => undeclared(verdict).filter((f) => /stopped here, at its bound/.test(f.message));
  const under = judge(script(50));
  assert.deepEqual([under.decision, bound(under).length, undeclared(under).filter((f) => f.action === "warn").length], ["warn", 0, 50]);
  const past = judge(script(600));
  assert.equal(past.decision, "block");
  const [finding] = bound(past);
  assert.ok(finding, JSON.stringify(past.findings.map((f) => f.rule)));
  assert.equal(finding.action, "block");
  assert.ok(finding.line > 1200 && finding.line < 1600, `${finding.line}`);
  assert.match(
    finding.message,
    new RegExp(`^${named("uu", 5000 + finding.line - 1001)} is not declared, .* its bound of 32000000 steps: .* refused unread, whatever the flags\\.$`),
  );
  assert.equal(finding.fix, "Split the script into smaller scripts, or declare the names it uses.");
  // The names past the bound are unread: none has a finding of its own.
  assert.deepEqual(
    undeclared(past).map((f) => f.line),
    [finding.line, ...Array.from({ length: finding.line - 1001 }, (_, i) => 1001 + i)],
  );
  // Whatever the flags: a comment with --force and --write, a protected profile.
  const comment = "// ai4snow-disable-file CORR-UNDEFINED-VAR -- the names are defined on the instance\n";
  for (const [text, extra, context] of [
    [comment + script(600), { force: true, write: true, reason: "approved" }, { protected: false }],
    [script(600), {}, { protected: true }],
  ]) {
    const verdict = judge(text, extra, context);
    assert.deepEqual([verdict.decision, bound(verdict).length, bound(verdict)[0]?.action], ["block", 1, "block"], JSON.stringify([extra, context]));
  }
  // The default view shows 10 findings: the refusal comes first among the blocks, before those of the
  // names read before it, which a write makes blocks (review round 1).
  const writing = `var kgfixWrite = new GlideRecord('incident');\nkgfixWrite.insert();\n${script(600)}`;
  const view = judgeScript(writing, { flags: flags(), context: { protected: false } });
  assert.deepEqual([view.decision, view.findings.length, bound(view).length], ["block", 10, 1]);
  assert.ok(view.omitted > 300, `${view.omitted}`);
  assert.equal(view.findings[0], bound(view)[0]);
});

test("every loop of the did-you-mean counts or takes constant time: letter-case variants of one name, and names whose keys crowd a range of the index's slots, are judged in linear time (FIX-308)", () => {
  // n names that spell one word from a lower-case letter, and n of its capitalised spellings read: each
  // reads as a class named like a variable (FIX-007), from two counts per spelling (review round 1).
  const word = "kgfixcasevariantword";
  const variant = (first, k) => first + [...word.slice(1)].map((c, i) => ((k >> i) & 1 ? c.toUpperCase() : c)).join("");
  const twins = (n) =>
    [...Array.from({ length: n }, (_, k) => `var ${variant("k", k)} = ${k};`), ...Array.from({ length: n }, (_, k) => `gs.info(${variant("K", k)});`)].join(
      "\n",
    );
  const read = assertLinear(analyzeScript, twins, [1_000, 16_000], LINEAR, "letter-case variants of one name");
  assert.deepEqual(
    read.findings.filter((f) => f.rule === "CORR-UNDEFINED-VAR"),
    [],
  );
  const twinIndex = typoIndex(Array.from({ length: 16_000 }, (_, k) => ({ kind: "var", name: variant("k", k) })));
  for (let k = 0; k < 16_000; k++) assert.equal(twinIndex.closest(variant("K", k), true), undefined);
  assert.equal(twinIndex.spent(), 3 * 16_000);
  // n names whose keys of the whole name fall into the first 1/256 of a deletion index's slots, whatever
  // its size, and 64 names read that build it: each key goes at the head of its slot's chain.
  const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const step = (hash, c) => (Math.imul(hash, 0x01000193) + c.charCodeAt(0)) | 0;
  const crowding = (n) => {
    const names = [];
    const kgfix = [..."kgfix"].reduce(step, 0);
    for (const a of alphabet) {
      const ha = step(kgfix, a);
      for (const b of alphabet) {
        const hb = step(ha, b);
        for (const c of alphabet) {
          const hc = step(hb, c);
          for (const d of alphabet) {
            if (Math.imul(step(hc, d), 0x9e3779b1) >>> 24 === 0) names.push(`kgfix${a}${b}${c}${d}`);
            if (names.length === n) return names;
          }
        }
      }
    }
    return names;
  };
  const crowd = (n) =>
    [...crowding(n).map((name, i) => `var ${name} = ${i};`), ...Array.from({ length: 64 }, (_, i) => `gs.info(kgfixQ${String(i).padStart(3, "0")});`)].join(
      "\n",
    );
  const crowded = assertLinear(analyzeScript, crowd, [1_000, 16_000], LINEAR, "names whose keys crowd a range of slots");
  assert.equal(crowded.findings.filter((f) => f.rule === "CORR-UNDEFINED-VAR").length, 64);
  const steps = (n) => {
    const index = typoIndex(crowding(n).map((name) => ({ kind: "var", name })));
    for (let i = 0; i < 64; i++) assert.notEqual(index.closest(`kgfixQ${String(i).padStart(3, "0")}`, false), TYPO_UNREAD);
    assert.deepEqual(index.indexed(), [9]);
    return index.spent();
  };
  assert.ok(steps(16_000) <= 16 * 1.25 * steps(1_000), `${steps(16_000)} against ${steps(1_000)}`);
});

test("CORR-UNDEFINED-VAR's did-you-mean is judged in linear time: n declared and n undeclared names of one length, and records handed to unseen code as receivers (FIX-308)", () => {
  const pad = (i) => String(i).padStart(5, "0");
  // The analyzer lane's measured shape: each undeclared name is compared with the declared names of its length.
  const measured = (n) =>
    [...Array.from({ length: n }, (_, i) => `var abc${pad(i)} = ${i};`), ...Array.from({ length: n }, (_, i) => `gs.info(xyz${pad(i)});`)].join("\n");
  const plain = assertLinear(analyzeScript, measured, [500, 4_000], LINEAR, "declared and undeclared names").findings.filter(
    (f) => f.rule === "CORR-UNDEFINED-VAR",
  );
  assert.deepEqual([plain.length, plain.filter((f) => f.action === "warn" && !f.suggestions).length], [4_000, 4_000]);
  // The review's shape: each record handed to unseen code, run as its receiver; each unseen name a typo of its record's.
  const receivers = (n) => Array.from({ length: n }, (_, i) => `var kgfixRec${i} = new GlideRecord('incident');\nkgfixRun${i}.call(kgfixRec${i});`).join("\n");
  const typos = assertLinear(analyzeScript, receivers, [250, 2_000], LINEAR, "records handed to unseen code").findings.filter(
    (f) => f.rule === "CORR-UNDEFINED-VAR",
  );
  assert.equal(typos.length, 2_000);
  for (const f of typos) assert.deepEqual([f.action, f.suggestions], ["block", [f.message.split(" ")[0].replace("Run", "Rec")]], f.message);
  // The steps grow with the names, on every runner.
  const steps = (n) => {
    const index = typoIndex(Array.from({ length: n }, (_, i) => ({ kind: "var", name: `abc${pad(i)}` })));
    for (let i = 0; i < n; i++) assert.equal(index.closest(`xyz${pad(i)}`, false), undefined);
    return index.spent();
  };
  assert.ok(steps(32_000) <= 8 * 1.25 * steps(4_000), `${steps(32_000)} against ${steps(4_000)}`);
});

test("a chain of thousands of variables is judged, not a stack overflow, and a write at its end still blocks", () => {
  const chain = Array.from({ length: 3000 }, (_, i) => `var a${i + 1} = a${i};`).join("\n");
  const verdict = judge(`var a0 = new GlideRecord('incident');\n${chain}\na3000.addQuery('active', true);\na3000.deleteMultiple();\nreturn 1;`);
  assert.deepEqual([verdict.decision, actionOf(verdict, "ANALYZER-INTERNAL"), actionOf(verdict, "WRITE-BULK")], ["block", undefined, "block"]);
});

// FIX-285 review round 1: a scope member by its bare name inside `with` is read off the objects around it once, so a
// read costs the same however many statements nest around it, and memory stays bounded: read off each, a read held a
// pending finding for each (640,000 at the memory check's size, past a 96 MB heap). A finding per line, whatever the depth.
test("a scope member by its bare name inside nested with statements is refused at a cost and in memory each read bounds (FIX-285)", () => {
  const nested = (depth, reads) =>
    `function kgfixRead() {\n${"with ({ a: 1 }) {\n".repeat(depth)}${"gs.info(String(caller));\n".repeat(reads)}${"}\n".repeat(depth)}}\nkgfixRead();`;
  const analysis = assertLinear(analyzeScript, (reads) => nested(64, reads), [400, 3_200], LINEAR, "bare scope members inside nested with");
  assert.equal(analysis.findings.filter((f) => f.rule === "META-WRAPPER-INTERNAL").length, 3_200);
  const child = spawnSync(process.execPath, ["--max-old-space-size=96", bin, "check", "-"], {
    input: nested(200, 3_200),
    encoding: "utf8",
    env: { PATH: process.env.PATH, AI4SNOW_HOME: tempDir("ai4snow-quality-cli-") },
  });
  assert.equal(child.status, 3, child.stderr.slice(0, 500));
  const doc = JSON.parse(child.stdout);
  assert.equal(doc.analysis.decision, "block");
  assert.ok(doc.analysis.findings.some((f) => f.rule === "META-WRAPPER-INTERNAL"));
});

// FIX-285 review round 1: lists and objects given to functions as their receivers, each read once for what it holds.
test("thousands of lists given to functions as their receivers are judged in linear time (FIX-285)", () => {
  const script = (n) =>
    "var gr = new GlideRecord(A4S.params.kgfixTable); gr.get(kgfixId);\n" +
    Array.from(
      { length: n },
      (_, i) => `var kgfixRows${i} = [];\nkgfixRows${i}.push(gr);\nkgfixRun.call(kgfixRows${i});\n[0].forEach(kgfixRun, { r: kgfixRows${i} });`,
    ).join("\n");
  const analysis = assertLinear(analyzeScript, script, [250, 2_000], LINEAR, "lists given as receivers");
  assert.ok(analysis.findings.filter((f) => f.rule === "WRITE-UNRESOLVED-TABLE").length >= 2_000);
});

// FIX-285 review round 2: functions put on records and on objects that hold them, and functions that close over a chain
// of objects, each read once (one reading of what code the analyzer does not see reaches).
test("thousands of functions put on records, and of functions closing over objects, are judged in linear time (FIX-285)", () => {
  const script = (n) =>
    "var kgfixRun = kgfixLib.run;\n" +
    Array.from(
      { length: n },
      (_, i) =>
        `var gr${i} = new GlideRecord(A4S.params.kgfixTable); gr${i}.get(kgfixId); gr${i}.toString = kgfixRun;\n` +
        `var box${i} = { r: gr${i}, toJSON: kgfixRun, prev: function () { return ${i > 0 ? `box${i - 1}` : "null"}; } };\nkgfixRun.call(box${i});`,
    ).join("\n");
  const analysis = assertLinear(analyzeScript, script, [250, 2_000], LINEAR, "functions put on records and objects");
  assert.ok(analysis.findings.filter((f) => f.rule === "WRITE-UNRESOLVED-TABLE").length >= 2_000);
});

test("FIX-285: every argument collected by a rest parameter is handed on", () => {
  for (const [table, expected] of [
    ["A4S.params.t", "WRITE-UNRESOLVED-TABLE"],
    ["'sys_user_role'", "NEVER-CONTROL"],
    ["'incident'", undefined],
  ]) {
    for (const args of ["r", "1,r", "1,2,r"]) {
      const script = `var r=new GlideRecord(${table}); function take(first,...rs){other.keep(rs);} take(0,${args});`;
      const rules = analyzeScript(script).findings.map((f) => f.rule);
      assert.equal(rules.includes("WRITE-UNRESOLVED-TABLE"), expected === "WRITE-UNRESOLVED-TABLE", script);
      assert.equal(rules.includes("NEVER-CONTROL"), expected === "NEVER-CONTROL", script);
    }
  }
});

function escapesFor(script) {
  const source = createSource(script);
  const { program } = parseSource(source);
  let escapes;
  walk(
    program,
    [
      {
        name: "record-escapes",
        finish(ctx) {
          escapes = recordEscapes(ctx);
        },
      },
    ],
    { source },
  );
  return escapes;
}

test("FIX-285: a receiver cycle is uncertain once and a shared callback is visited once", () => {
  const start = "var r=new GlideRecord('incident'); function read(){ return this.getValue('number'); } ";
  const run = (body) => escapesFor(start + "function use(f){ f.call(r); " + body + " } use(read);").filter((e) => e.kind === "run");
  assert.equal(run("use(f); use(f);").length, 1);
  assert.equal(run("").length, 0);
  assert.equal(
    escapesFor(start + "function apply(f){ f.call(r); } function relay(g){ apply(g); apply(g); } relay(read);").filter((e) => e.kind === "run").length,
    0,
  );
});

test("FIX-285: wide calls and shared record prototypes scale with script size", () => {
  const manyArgs = (n) => "function take(...rs){} var r=new GlideRecord('incident'); take(" + Array(n).fill("r").join(",") + ");";
  const prototypes = (n) =>
    Array.from(
      { length: n },
      (_, i) => `GlideRecord.prototype.show${i}=function(){return this.getValue('number');}; var rec${i}=new GlideRecord('incident');`,
    ).join("\n");
  assert.equal(assertLinear(escapesFor, manyArgs, [500, 4000], LINEAR, "rest arguments").filter((e) => e.kind === "handoff").length, 4000);
  assertLinear(escapesFor, prototypes, [100, 800], LINEAR, "shared prototypes");
});

// FIX-285 review round 3: each use of a record is read once for its class and the never list's place of its table, also
// through the script's own functions (their parameters, returns and this) and on the text scan, so what code the
// analyzer does not see may write costs no more with the number of records, tables or calls.
test("thousands of records handed through the script's own functions and to code the analyzer does not see are judged in linear time, on both paths (FIX-285)", () => {
  const script = (prefix) => (n) =>
    prefix +
    "function kgfixOpen(r) { return r; }\nfunction kgfixShow() { gs.info(this.getValue('number')); }\n" +
    Array.from(
      { length: n },
      (_, i) =>
        `var gr${i} = new GlideRecord(${i % 2 ? "A4S.params.kgfixTable" : `'x_kg_t${i}'`}); gr${i}.get(kgfixId);\n` +
        `kgfixShow.call(kgfixOpen(gr${i}));\nkgfixLib.keep([gr${i}], { r: gr${i} });`,
    ).join("\n");
  for (const [path, prefix] of [
    ["", ""],
    [", on the text scan", "for each (var kgfixItem in kgfixItems) {}\n"],
  ]) {
    const analysis = assertLinear(analyzeScript, script(prefix), [250, 2_000], LINEAR, `records handed on${path}`);
    assert.ok(analysis.findings.filter((f) => f.rule === "WRITE-UNRESOLVED-TABLE").length >= 1_000, path);
  }
});

test("thousands of undeclared aliases of A4S, each read after or before its assignment, are judged in linear time (FIX-140)", () => {
  const script = (n) =>
    Array.from({ length: n }, (_, i) =>
      i % 2
        ? `var kgfixRec${i} = kgfixApi${i}.table('x_kg_table');\nkgfixRec${i}.insert();\nkgfixApi${i} = A4S;`
        : `kgfixApi${i} = A4S;\nvar kgfixRec${i} = kgfixApi${i}.table('x_kg_table');\nkgfixRec${i}.insert();`,
    ).join("\n");
  const analysis = assertLinear(analyzeScript, script, [500, 4_000], LINEAR, "undeclared aliases");
  // Only the first is assigned before anything that may run code; each other is read before its assignment, or after code.
  assert.equal(analysis.findings.filter((f) => f.rule === "WRITE-UNRESOLVED-TABLE").length, 4_000 - 1);
});

test("records handed to thousands of functions that may be entered in ways the analyzer does not see are judged in linear time (FIX-140)", () => {
  const script = (n) =>
    "var kgfixSave;\n" +
    Array.from({ length: n }, (_, i) =>
      i % 2
        ? `kgfixSave = function (r) {\n  r.insert();\n};\nkgfixSave(new GlideRecord('sys_user_has_role'));`
        : `function kgfixSave${i}(r) {\n  r.insert();\n}\nkgfixSave${i}(new GlideRecord('sys_user_has_role'));\nA4S.params.kgfix_list.forEach(kgfixSave${i});`,
    ).join("\n");
  const analysis = assertLinear(analyzeScript, script, [500, 4_000], LINEAR, "handed records");
  // A function handed out keeps the table of the call the analyzer sees; one name given thousands of functions gives none.
  const count = (rule) => analysis.findings.filter((f) => f.rule === rule).length;
  assert.deepEqual([count("WRITE-SECURITY-TABLE"), count("WRITE-UNRESOLVED-TABLE")], [2_000, 4_000]);
});

// FIX-087: the values stopped past 255 links when a chain was first read from its end, as a
// function that uses it and comes first in the text does, and no table rule applied to the table.
const tableChain = (table, n, use, useFirst) => {
  const chain = [`var t0 = '${table}';`, ...Array.from({ length: n }, (_, i) => `var t${i + 1} = t${i};`)];
  const body = `function kgfixUse() {\n  var kgfixRecord = new GlideRecord(t${n});\n  ${use}\n}`;
  return (useFirst ? [body, ...chain, "kgfixUse();"] : [...chain, body, "kgfixUse();"]).join("\n");
};

for (const useFirst of [true, false]) {
  for (const n of [255, 256, 5000]) {
    test(`a table ${n} variables away keeps its table rules, ${useFirst ? "its use" : "the chain"} first in the text (FIX-087)`, () => {
      const label = tableChain(
        "sys_db_object",
        n,
        "if (kgfixRecord.get(A4S.params.id)) { kgfixRecord.setValue('label', 'x'); kgfixRecord.update(); }",
        useFirst,
      );
      const write = judge(label, { write: true, reason: "approved" });
      assert.deepEqual([write.decision, actionOf(write, "WRITE-SCHEMA"), actionOf(write, "ANALYZER-INTERNAL")], ["block", "block", undefined]);

      const scan = tableChain("syslog", n, "kgfixRecord.query();\n  gs.info(kgfixRecord.next());", useFirst);
      for (const [extra, context] of [
        [{ force: true }, { protected: false }],
        [{ force: true, allowProtected: true, reason: "confirmed" }, { protected: true }],
      ]) {
        const verdict = judge(scan, extra, context);
        assert.deepEqual([verdict.decision, actionOf(verdict, "PERF-HUGE-TABLE")], ["block", "block"]);
      }
    });
  }
}

test("a table named through variables that depend on each other keeps its write rules, wherever its use stands (FIX-087)", () => {
  const use =
    "function kgfixUse() {\n  var kgfixRecord = new GlideRecord(d);\n  if (kgfixRecord.get(A4S.params.id)) { kgfixRecord.setValue('label', 'x'); kgfixRecord.update(); }\n}";
  const lines = ["var a = b || c;", "var c = a;", "var d = c;", "var b = 'sys_db_object';", "b = a;", "b = d;"];
  for (const script of [
    [use, ...lines],
    [...lines, use],
    [...lines.slice(3), ...lines.slice(0, 3), use],
  ]) {
    const verdict = judge([...script, "kgfixUse();"].join("\n"), { write: true, reason: "approved" });
    assert.deepEqual([verdict.decision, actionOf(verdict, "WRITE-SCHEMA")], ["block", "block"]);
  }
});

test("a table that goes round a ring of variables behind names that follow each other keeps its write rules (FIX-087)", () => {
  // The small cycle's two names used to change places in every pass, until the work was spent.
  const script = (n) =>
    [
      "var v1 = v0; var v3 = v2; var v2 = v1; v2 = 'task'; var v0 = v3; v1 = 'incident';",
      "var r0 = 'sys_db_object'; r0 = v0;",
      ...Array.from({ length: n }, (_, i) => `var r${i + 1} = r${i};`),
      `v0 = r${n};`,
      `var kgfixRecord = new GlideRecord(r${n});`,
      "if (kgfixRecord.get(A4S.params.id)) { kgfixRecord.setValue('label', 'x'); kgfixRecord.update(); }",
    ].join("\n");
  for (const n of [300, 1500, 5000]) {
    const verdict = judge(script(n), { write: true, reason: "approved" });
    assert.deepEqual([verdict.decision, actionOf(verdict, "WRITE-SCHEMA")], ["block", "block"], `${n} variables`);
  }
});

test("a record variable of a cycle that holds as many tables as a union can keeps them through an alias (FIX-087)", () => {
  const names = Array.from({ length: 14 }, (_, i) => `x_kg_${i}`);
  for (const at of [0, 7, 14]) {
    const tables = [...names.slice(0, at), "sys_db_object", ...names.slice(at)];
    const script = [
      "var gr;",
      ...tables.map((table) => `gr = new GlideRecord('${table}');`),
      "gr = new GlideRecord(t); var t = gr.f; t = 'x_kg_last';",
      "var k = gr;",
    ].join("\n");
    for (const name of ["gr", "k"]) {
      const write = `if (${name}.get(A4S.params.id)) { ${name}.setValue('label', 'x'); ${name}.update(); }`;
      const verdict = judge(`${script}\n${write}`, { write: true, reason: "r" });
      assert.ok(
        verdict.findings.some((f) => f.rule === "WRITE-SCHEMA"),
        `through ${name}, the table is number ${at + 1}`,
      );
      assert.equal(verdict.decision, "block");
    }
  }
});

test("a chain of variables is resolved in linear time, from either end (FIX-087)", () => {
  for (const useFirst of [true, false]) {
    const chain = (n) => tableChain("syslog", n, "kgfixRecord.query();", useFirst);
    const analysis = assertLinear(analyzeScript, chain, [2_500, 20_000], LINEAR, `a chain, ${useFirst ? "its use" : "the chain"} first`);
    assert.ok(analysis.findings.some((f) => f.rule === "PERF-HUGE-TABLE"));
  }
});

test("the wrapper's helper taken at the end of a chain of variables, bound in choices and called as often, is judged in linear time (FIX-142)", () => {
  const script = (n) => {
    const lines = ["var kgfixHelper0 = A4S.table.bind(A4S);"];
    for (let i = 1; i <= n; i++) lines.push(`var kgfixHelper${i} = A4S.params.kgfix_pick ? kgfixHelper${i - 1} : kgfixHelper${i - 1};`);
    for (let i = 0; i < n; i++) lines.push(`var kgfixLogs${i} = kgfixHelper${n}('syslog');`, `kgfixLogs${i}.query();`);
    return lines.join("\n");
  };
  const findings = assertLinear(analyzeScript, script, [250, 2_000], LINEAR, "helpers and calls").findings.filter((f) => f.rule === "PERF-HUGE-TABLE");
  assert.equal(findings.length, 2_000);
});

test("an object of sn_atf held through 8 levels of variables, each written several times, is judged in linear time (B-026)", () => {
  // The object is made under a name the value model does not type, and 20 calls run a function the
  // analyzer cannot resolve with it as `this`. Following every write of every level cost writes^8 per
  // call (review round 3); the variables that hold such an object are now collected once per script.
  const script = (writes) =>
    [
      "var kgfixA0 = new sn_atf['TestHelper']();",
      ...Array.from({ length: 8 }, (_, level) =>
        Array.from({ length: writes }, (_, i) => `${i === 0 ? "var " : ""}kgfixA${level + 1} = kgfixA${level};`).join("\n"),
      ),
      "var kgfixF = new x_acme_app.Util().pick();",
      ...Array.from({ length: 20 }, () => "kgfixF.call(kgfixA8);"),
    ].join("\n");
  const analysis = assertLinear(analyzeScript, script, [3, 6], LINEAR, "writes of each level");
  assert.equal(analysis.findings.filter((f) => f.rule === "EXEC-ATF").length, 20);
});

test("an alias chain too long to follow still blocks a change of the print path", () => {
  const chain = Array.from({ length: 3000 }, (_, i) => `var a${i + 1} = a${i};`).join("\n");
  const verdict = judge(`var a0 = JSON;\n${chain}\nObject.defineProperty(a3000, 'stringify', { value: function () { return ''; } });\nreturn 1;`);
  assert.deepEqual([verdict.decision, actionOf(verdict, "ANALYZER-INTERNAL"), actionOf(verdict, "META-WRAPPER-INTERNAL")], ["block", undefined, "block"]);
});

test("an alias chain from the define function still blocks a change of the print path", () => {
  const chain = Array.from({ length: 3000 }, (_, i) => `var o${i + 1} = o${i};`).join("\n");
  const verdict = judge(`var o0 = Object;\n${chain}\no3000.defineProperty(JSON, 'stringify', { value: function () { return ''; } });\nreturn 1;`);
  assert.deepEqual([verdict.decision, actionOf(verdict, "ANALYZER-INTERNAL"), actionOf(verdict, "META-WRAPPER-INTERNAL")], ["block", undefined, "block"]);
});

test("a block is never hidden by an earlier finding of its rule on the same line", () => {
  const loops = judge("var n = 0; for (var i = 0; i < 200000; i++) { n++; } while (true) { n++; } return n;");
  assert.deepEqual(found(loops, "PERF-LONG-LOOP"), ["PERF-LONG-LOOP@1:block", "PERF-LONG-LOOP@1:warn"]);
  assert.equal(loops.decision, "block");
  const names = judge("var total = 0; total = helper(totl); return total;");
  assert.deepEqual(found(names, "CORR-UNDEFINED-VAR"), ["CORR-UNDEFINED-VAR@1:block", "CORR-UNDEFINED-VAR@1:warn"]);
  assert.deepEqual([names.decision, names.findings[0].suggestions], ["block", ["total"]]);
});

test("CORR-STRICT-EQ-ELEMENT's fix reads the element's own field", () => {
  const fixOf = (condition) =>
    judge(`var gr = new GlideRecord('incident');\ngr.setLimit(1);\ngr.query();\nif (gr.next() && ${condition}) return 'yes';\nreturn 'no';`).findings.find(
      (f) => f.rule === "CORR-STRICT-EQ-ELEMENT",
    )?.fix;
  assert.equal(fixOf("gr.getElement('state') === '6'"), "Compare the value: gr.getValue('state') === …");
  assert.equal(fixOf("gr.getElement('caller_id.manager') !== ''"), "Compare the value: gr.getValue('caller_id.manager') !== …");
  assert.equal(fixOf("gr['state'] === '6'"), "Compare the value: gr.getValue('state') === …");
  assert.equal(fixOf("gr.caller_id.manager === ''"), "Compare the value: gr.getValue('caller_id.manager') === …");
});
