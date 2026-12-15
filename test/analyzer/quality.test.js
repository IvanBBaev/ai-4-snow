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
import { editDistance } from "../../build/analyzer/rules/correctness.js";
import { MAX_GLIDE_QUERY_PATHS, MAX_GLIDE_QUERY_STEPS, MAX_QUERIES_PER_RECORD, perfRule } from "../../build/analyzer/rules/perf.js";
import { MAX_RUN_DEPTH, MAX_RUN_POINTS } from "../../build/analyzer/rules/runs.js";
import { MAX_TABLE_ARG_DEPTH } from "../../build/analyzer/rules/table-args.js";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { walk } from "../../build/analyzer/walk.js";
import { openSchema } from "../../build/knowledge/schema.js";
import { writeKnowledge } from "../../build/knowledge/store.js";
import { KB_FIXTURES, negativeCorpus } from "../support/analyzer-corpus.mjs";
import { plausible } from "../support/knowledge.mjs";
import { assertSchema } from "../support/schema.mjs";
import { budgetMs } from "../support/timing.mjs";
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

// FIX-102: a timing test compares two runs on the same runner, best of three, so that the
// machine's speed does not decide it. `ceilingMs` only guards against a catastrophe.
const LINEAR_RATIO = 3.5;

/** Asserts that `run(2n)` takes at most LINEAR_RATIO times `run(n)`; returns the last 2n result. */
function assertLinear(run, n, ceilingMs) {
  const best = (size) => {
    let fastest = Infinity;
    let result;
    for (let i = 0; i < 3; i++) {
      const started = performance.now();
      result = run(size);
      fastest = Math.min(fastest, performance.now() - started);
    }
    return { fastest, result };
  };
  const small = best(n);
  const large = best(2 * n);
  assert.ok(
    large.fastest <= Math.max(small.fastest, 5) * LINEAR_RATIO,
    `not linear: ${Math.round(small.fastest)} ms at ${n}, ${Math.round(large.fastest)} ms at ${2 * n}`,
  );
  assert.ok(large.fastest < budgetMs(ceilingMs), `${Math.round(large.fastest)} ms at ${2 * n}`);
  return large.result;
}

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
  const many = assertLinear((n) => analyzeScript(script(n)), 10_000, 20_000);
  assert.equal(heavy(many).length, 20_000 - 64);
});

test("PERF-HUGE-TABLE follows a table through 31 helpers; past its depth bound the table is unknown, a known gap like any table the analyzer cannot name (FIX-006)", () => {
  assert.equal(MAX_TABLE_ARG_DEPTH, 32);
  const chain = (helpers) =>
    [
      "function h0(t) { var gr = new GlideRecord(t); gr.query(); return gr.next(); }",
      ...Array.from({ length: helpers }, (_, i) => `function h${i + 1}(t) { return h${i}(t); }`),
      `return h${helpers}('syslog');`,
    ].join("\n");
  const heavy = (script) => analyzeScript(script).findings.some((f) => f.rule === "PERF-HUGE-TABLE");
  assert.equal(heavy(chain(31)), true);
  assert.equal(heavy(chain(32)), false, "the documented gap");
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
  const findings = assertLinear((n) => analyzeScript(script(n)), 1000, 15_000).findings.filter((f) => f.rule === "PERF-HUGE-TABLE");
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
  const findings = assertLinear((n) => analyzeScript(script(n)), 2000, 15_000).findings.filter((f) => f.rule === "PERF-HUGE-TABLE");
  assert.equal(findings.length, 64);
});

test("PERF-HUGE-TABLE stays linear with many conditions deep in nested ifs before 64 queries (FIX-006, FIX-102)", () => {
  // Each condition's arms were compared with the query's one by one: 19 s at a depth of 600 with
  // 6,000 conditions. Linear code costs the conditions times the depth whatever the number of
  // queries; the quadratic form costs 64 queries times that: about 1 against 5 on the same runner.
  const script = (queries) =>
    [
      "var gr = new GlideRecord('syslog');",
      ...Array.from({ length: 600 }, (_, i) => `if (A4S.params.a${i % 5}) {`),
      ...Array.from({ length: 3000 }, () => "gr.addQuery('level', 2);"),
      ...Array.from({ length: queries }, () => "gr.query();"),
      ...Array.from({ length: 600 }, () => "}"),
    ].join("\n");
  const rounds = { one: Infinity, many: Infinity };
  let findings;
  for (let i = 0; i < 3; i++) {
    for (const [key, queries] of [
      ["one", 1],
      ["many", 64],
    ]) {
      const started = performance.now();
      const analysis = analyzeScript(script(queries));
      rounds[key] = Math.min(rounds[key], performance.now() - started);
      if (queries === 64) findings = analysis.findings.filter((f) => f.rule === "PERF-HUGE-TABLE");
    }
  }
  // 1.0 to 1.25 measured for the linear code, 4.4 to 6 for the quadratic arm check.
  assert.ok(rounds.many <= rounds.one * 2.5, `64 queries ${Math.round(rounds.many)} ms, 1 query ${Math.round(rounds.one)} ms`);
  assert.ok(rounds.many < budgetMs(15_000), `${Math.round(rounds.many)} ms`);
  assert.equal(findings.length, 64);
});

test("PERF-HUGE-TABLE stays linear with many records, 64 queries each, and many calls of a helper that writes them (FIX-006)", () => {
  // Each query checked every call of the writing helper: 5 s at 100 records and 50,000 calls.
  const records = 100;
  const script = (calls) =>
    [
      ...Array.from(
        { length: records },
        (_, i) => `var g${i} = new GlideRecord('syslog');\ng${i}.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));\n` + `g${i}.query();\n`.repeat(64),
      ),
      "function reset() {",
      ...Array.from({ length: records }, (_, i) => `  if (A4S.params.a) g${i} = new GlideRecord('syslog');`),
      "}",
      ...Array.from({ length: calls }, () => "reset();"),
    ].join("\n");
  const findings = assertLinear((n) => analyzeScript(script(n)), 25000, 15_000).findings.filter((f) => f.rule === "PERF-HUGE-TABLE");
  // Past 16 calls the helper may have run before each query (fail closed).
  assert.equal(findings.length, records * 64);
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
  assert.equal(assertLinear((n) => judge(script(n)), 12_000, 10_000).decision, "warn");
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
});

test("a chain of thousands of variables is judged, not a stack overflow, and a write at its end still blocks", () => {
  const chain = Array.from({ length: 3000 }, (_, i) => `var a${i + 1} = a${i};`).join("\n");
  const verdict = judge(`var a0 = new GlideRecord('incident');\n${chain}\na3000.addQuery('active', true);\na3000.deleteMultiple();\nreturn 1;`);
  assert.deepEqual([verdict.decision, actionOf(verdict, "ANALYZER-INTERNAL"), actionOf(verdict, "WRITE-BULK")], ["block", undefined, "block"]);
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
    const analysis = assertLinear((n) => analyzeScript(tableChain("syslog", n, "kgfixRecord.query();", useFirst)), 10_000, 20_000);
    assert.ok(analysis.findings.some((f) => f.rule === "PERF-HUGE-TABLE"));
  }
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
