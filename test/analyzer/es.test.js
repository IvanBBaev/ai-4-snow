import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { analyzeScript, createSource, ES_RULE_DEFS, groupFindings } from "../../build/analyzer/index.js";
import { ES_FEATURES } from "../../build/analyzer/api.js";
import { decidePrerun } from "../../build/analyzer/policy/prerun.js";

const { $comment: _, ...FIXTURES } = JSON.parse(readFileSync(new URL("./es-fixtures.json", import.meta.url), "utf8"));

const findings = (script, options) => analyzeScript(script, options).findings;
const ofRule = (script, rule, options) => findings(script, options).filter((f) => f.rule === rule);
const summary = (list) => list.map((f) => `${f.rule}@${f.line}:${f.column}`);
const rank = (level) => (level === "es5" ? 5 : Number(level.slice(2)));

// Applies edits the way `--fix` would: last offset first, so earlier offsets stay valid.
function applyEdits(script, list) {
  const source = createSource(script);
  const edits = list.map((e) => ({ ...e, offset: source.offsetAt(e) })).sort((a, b) => b.offset - a.offset);
  let text = source.text;
  for (const e of edits) text = text.slice(0, e.offset) + e.text + text.slice(e.offset + e.length);
  return text;
}

const allEdits = (script, options) => findings(script, options).flatMap((f) => f.edits ?? []);
const run = (script) => new Function(script)();

// Fixes every finding that offers a safe edit and checks the rewrite behaves the same.
function assertSafeRewrite(script, { remaining = [] } = {}) {
  const edits = allEdits(script);
  assert.ok(edits.length > 0, `no edits for ${script}`);
  assert.ok(edits.every((e) => e.safe));
  const fixed = applyEdits(script, edits);
  assert.deepEqual(run(fixed), run(script), fixed);
  assert.deepEqual(
    summary(findings(fixed)).map((s) => s.split("@")[0]),
    remaining,
    fixed,
  );
  return fixed;
}

for (const feature of ES_FEATURES.syntax) {
  test(`ES-LEVEL coverage: ${feature.id} has a fixture reported at ES5`, () => {
    const script = FIXTURES[feature.id];
    assert.equal(typeof script, "string", `no fixture for ${feature.id} in test/analyzer/es-fixtures.json`);
    const levels = ofRule(script, "ES-LEVEL");
    assert.ok(
      levels.some((f) => f.message.includes(`(${feature.label})`)),
      `${feature.id}: ${levels.map((f) => f.message).join(" | ")}`,
    );
    const at2021 = ofRule(script, "ES-LEVEL", { es: "es2021" }).filter((f) => f.message.includes(`(${feature.label})`));
    assert.equal(at2021.length > 0, rank(feature.since) > 2021, `${feature.id} at ES2021`);
  });
}

test("every fixture names a syntax feature", () => {
  const ids = new Set(ES_FEATURES.syntax.map((f) => f.id));
  assert.deepEqual(
    Object.keys(FIXTURES).filter((id) => !ids.has(id)),
    [],
  );
});

test("with no flags the target is ES5, and ES-LEVEL reports every construct in one pass", () => {
  const script = [
    "const rows = [];", // 1
    "let total = 0;", // 2
    "var f = (x) => `${x}`;", // 3
    "for (const r of rows) total += r;", // 4
    "var o = { rows };", // 5
    "const last = rows?.length ?? 0;", // 6
    "return f(total);", // 7
  ].join("\n");
  const analysis = analyzeScript(script);
  assert.equal(analysis.target.es, "es5");
  assert.equal(analysis.parsed, true);
  assert.ok(analysis.findings.every((f) => f.rule === "ES-LEVEL" && f.action === "block" && f.resolve === "fix"));
  assert.deepEqual(summary(analysis.findings), [
    "ES-LEVEL@1:1",
    "ES-LEVEL@2:1",
    "ES-LEVEL@3:9",
    "ES-LEVEL@3:16",
    "ES-LEVEL@4:1",
    "ES-LEVEL@4:6",
    "ES-LEVEL@5:11",
    "ES-LEVEL@6:1",
    "ES-LEVEL@6:14",
    "ES-LEVEL@6:14",
  ]);
  assert.equal(analysis.findings[0].snippet, "const rows = [];");

  // Grouped per feature: one entry for let/const with every line and every edit.
  const grouped = groupFindings(analysis.findings);
  const letConst = grouped.filter((f) => f.message.includes("(let/const)"));
  assert.equal(letConst.length, 1);
  assert.deepEqual(letConst[0].lines, [1, 2, 4, 6]);
  assert.deepEqual([letConst[0].line, letConst[0].column], [1, 1]);
  assert.equal(grouped.length, 7);
  assert.deepEqual(analyzeScript(script, { es: "es2021" }).findings, []);
});

test("the same feature on one line twice is still grouped", () => {
  const grouped = groupFindings(findings("var a = `x`, b = `y`;\nreturn a + b;"));
  assert.equal(grouped.length, 1);
  assert.deepEqual(grouped[0].lines, [1]);
  assert.equal(grouped[0].edits.length, 2);
});

test("ES-RESERVED-KEY: unquoted keys and dotted members in an ES5 target, with safe edits", () => {
  const script = "var o = { class: 'a', 'default': 1 };\no.delete = 2;\no\n  .new = 3;\nvar n = o?.default;\nreturn [o['class'], o['delete'], o['new'], n];";
  const reserved = ofRule(script, "ES-RESERVED-KEY");
  assert.deepEqual(summary(reserved), ["ES-RESERVED-KEY@1:11", "ES-RESERVED-KEY@2:3", "ES-RESERVED-KEY@4:4", "ES-RESERVED-KEY@5:12"]);
  assert.match(reserved[0].message, /'class' is a reserved word.*unquoted property key/);
  assert.match(reserved[1].message, /dotted member/);
  assert.ok(reserved.every((f) => f.action === "block" && f.resolve === "fix" && f.edits?.length === 1));
  assert.deepEqual(reserved[1].edits, [{ line: 2, column: 2, length: 7, text: '["delete"]', safe: true }]);
  assert.deepEqual(reserved[3].edits[0].text, '?.["default"]');
  assertSafeRewrite(script, { remaining: ["ES-LEVEL"] });
  assert.deepEqual(ofRule(script, "ES-RESERVED-KEY", { es: "es2021" }), []);
  assert.deepEqual(ofRule("var o = { name: 1 };\no.value = o['class'];", "ES-RESERVED-KEY"), []);
});

test("ES-BUILTIN-API: ES2015+ library calls warn in an ES5 target", () => {
  const script = [
    "var a = Array.from(list);",
    "if (name.includes('x') || name.startsWith('y')) gs.info(Object.assign({}, a));",
    "var m = new Map();",
    "if (typeof Set !== 'undefined') gs.info(1);",
    "var Promise = function () {};",
    "new Promise();",
    "var keys = Object.keys(a);",
  ].join("\n");
  const api = ofRule(script, "ES-BUILTIN-API");
  assert.deepEqual(summary(api), ["ES-BUILTIN-API@1:9", "ES-BUILTIN-API@2:10", "ES-BUILTIN-API@2:32", "ES-BUILTIN-API@2:57", "ES-BUILTIN-API@3:13"]);
  assert.ok(api.every((f) => f.action === "warn" && f.resolve === "fix" && f.fix));
  assert.match(api[0].message, /^Array\.from is not defined on an ES5 target/);
  assert.match(api[1].message, /^\.includes\(\)/);
  assert.match(api[1].fix, /indexOf/);
  assert.deepEqual(ofRule(script, "ES-BUILTIN-API", { es: "es2021" }), []);
});

test("ES-UNSUPPORTED: features the platform disallows in an ES2021 target", () => {
  const script = [
    "async function load() { await fetchIt(); }",
    "function* gen() { yield 1; }",
    "var p = Promise.any([]);",
    "var e = new AggregateError([]);",
    "var ok = Promise.resolve(1);",
  ].join("\n");
  const unsupported = ofRule(script, "ES-UNSUPPORTED", { es: "es2021" });
  assert.deepEqual(summary(unsupported), ["ES-UNSUPPORTED@1:25", "ES-UNSUPPORTED@2:19", "ES-UNSUPPORTED@3:9", "ES-UNSUPPORTED@4:13"]);
  assert.ok(unsupported.every((f) => f.action === "warn" && f.resolve === "fix"));
  assert.match(unsupported[2].message, /Promise\.any is not supported by the platform at ES2021/);
  assert.deepEqual(ofRule(script, "ES-LEVEL", { es: "es2021" }), []);
  // At ES5 the same constructs are ES-LEVEL and ES-BUILTIN-API findings instead.
  assert.deepEqual(ofRule(script, "ES-UNSUPPORTED"), []);
  assert.ok(ofRule(script, "ES-LEVEL").some((f) => f.message.includes("(async functions)")));
});

test("ES-RHINO-EXT: Rhino-only syntax replaces the syntax error, and --force may send it only with --write", () => {
  const forEach = analyzeScript("var o = { a: 1 };\nfor each (var v in o) {\n  gs.info(v);\n}");
  assert.equal(forEach.parsed, false);
  assert.deepEqual(summary(forEach.findings), ["ES-RHINO-EXT@2:1"]);
  assert.equal(forEach.findings[0].action, "block");
  assert.equal(forEach.findings[0].resolve, "fix");
  assert.match(forEach.findings[0].message, /for each/);

  assert.deepEqual(summary(analyzeScript("var x = <root><a/></root>;\nreturn x.@id;").findings), ["ES-RHINO-EXT@1:9", "ES-RHINO-EXT@2:9"]);
  assert.deepEqual(summary(analyzeScript("var items = doc..item;").findings), ["ES-RHINO-EXT@1:16"]);

  // Text inside strings and comments, or a real error on another line, stays ES-SYNTAX.
  assert.deepEqual(summary(analyzeScript("// for each (x in y)\nvar s = 'for each (';\nvar = 1;").findings), ["ES-SYNTAX@3:5"]);
  assert.deepEqual(
    summary(analyzeScript("var s = '<a/>';\nif (a < b > c) {").findings).map((s) => s.split("@")[0]),
    ["ES-SYNTAX"],
  );

  const rules = new Map(ES_RULE_DEFS.map((def) => [def.id, def]));
  const forceAlone = { write: false, allow: [], force: true, allowProtected: false };
  assert.equal(decidePrerun({ findings: forEach.findings, rules, flags: forceAlone, context: { protected: false } }).decision, "block");
  const flags = { ...forceAlone, write: true, reason: "r" };
  const forced = decidePrerun({ findings: forEach.findings, rules, flags, context: { protected: false } });
  assert.equal(forced.decision, "warn");
  assert.deepEqual(forced.forced, ["ES-RHINO-EXT"]);
  const syntax = decidePrerun({ findings: analyzeScript("var = 1;").findings, rules, flags, context: { protected: false } });
  assert.equal(syntax.decision, "block");
});

test("the policy knows every ES rule as tier R; only ES-SYNTAX is not suppressible", () => {
  assert.deepEqual(
    ES_RULE_DEFS.map((d) => [d.id, d.tier, d.suppressible]),
    [
      ["ES-SYNTAX", "R", false],
      ["ES-LEVEL", "R", true],
      ["ES-RESERVED-KEY", "R", true],
      ["ES-BUILTIN-API", "R", true],
      ["ES-UNSUPPORTED", "R", true],
      ["ES-RHINO-EXT", "R", true],
    ],
  );
  const rules = new Map(ES_RULE_DEFS.map((def) => [def.id, def]));
  const result = decidePrerun({
    findings: findings("let a = [1].includes(1);\nvar o = { class: 1 };\nreturn a;"),
    rules,
    flags: { write: false, allow: [], force: false, allowProtected: false },
    context: { protected: false },
  });
  assert.equal(result.decision, "block");
});

test("safe edits: templates become concatenation with the same value", () => {
  const fixed = assertSafeRewrite(
    "var a = 1, b = 2, o = { n: 'x' };\nvar s = `${a}${b}`;\nvar t = `sum: ${a + b}!`.length;\nvar u = `${o.n}-${a ? 'y' : 'z'}`;\nvar m = `line1\nline2 \\u0041 \"q\"`;\nreturn [s, t, u, m, 'k' + `${a}` + b];",
  );
  assert.match(fixed, /var s = "" \+ a \+ b;/);
  assert.match(fixed, /var t = \("sum: " \+ \(a \+ b\) \+ "!"\)\.length;/);
  assert.match(fixed, /var m = "line1\\nline2 A \\"q\\"";/);
});

test("safe edits: arrows without this or arguments become function expressions", () => {
  const fixed = assertSafeRewrite(
    "var xs = [1, 2, 3];\nvar d = xs.map(x => x * 2);\nvar e = xs.map((x, i) => ({ x: x, i: i }));\nvar f = xs.filter(() => true);\nvar g = xs.map((x) => { return x + 1; });\nreturn [d, e, f, g];",
  );
  assert.match(fixed, /xs\.map\(function \(x\) \{ return x \* 2; \}\)/);
  assert.match(fixed, /xs\.map\(function \(x, i\) \{ return \(\{ x: x, i: i \}\); \}\)/);
  assert.match(fixed, /xs\.filter\(function \(\) \{ return true; \}\)/);
  assert.match(fixed, /xs\.map\(function \(x\) \{ return x \+ 1; \}\)/);
});

test("safe edits: let/const, shorthand, methods, trailing commas and nested constructs", () => {
  const fixed = assertSafeRewrite(
    "const a = 1;\nlet b = a + 1;\nif (b) { let c = b * 2; b = c; }\nvar o = { a, get() { return a; } };\nvar f = (x) => `v${x}`;\nreturn [b, o.a, o.get(), f(1,), Math.max(a, b,)];",
  );
  assert.match(fixed, /^var a = 1;\nvar b/);
  assert.match(fixed, /var o = \{ a: a, get: function\(\) \{ return a; \} \};/);
  assert.match(fixed, /var f = function \(x\) \{ return "v" \+ x; \};/);
});

test("no edit where the rewrite could change behaviour", () => {
  const editsOf = (script, label) =>
    ofRule(script, "ES-LEVEL")
      .filter((f) => f.message.includes(`(${label})`))
      .map((f) => f.edits ?? null);
  // let/const → var: a loop closure, an uninitialised let in a loop, a clash, an outer name, a reassigned const.
  assert.deepEqual(editsOf("var fs = [];\nfor (let i = 0; i < 3; i++) fs.push(function () { return i; });", "let/const"), [null]);
  assert.deepEqual(editsOf("var fs = [];\nfor (var i = 0; i < 3; i++) { const j = i; fs.push(() => j); }", "let/const"), [null]);
  assert.deepEqual(editsOf("for (var i = 0; i < 3; i++) { let y; if (i) y = i; }", "let/const"), [null]);
  assert.deepEqual(editsOf("var x = 1;\nif (a) { let x = 2; }", "let/const"), [null]);
  assert.deepEqual(editsOf("if (a) { let x = 2; }\nif (b) { let x = 3; }", "let/const"), [null, null]);
  assert.deepEqual(editsOf("function f(x) { if (x) { let x = 1; } }", "let/const"), [null]);
  assert.deepEqual(editsOf("if (a) { let gs = 1; }\ngs.info(1);", "let/const"), [null]);
  assert.deepEqual(editsOf("const c = 1;\nc = 2;", "let/const"), [null]);
  assert.equal(editsOf("for (var i = 0; i < 3; i++) { let y = i; gs.info(y); }", "let/const")[0].length, 1);
  // Arrows using this or arguments, async arrows, arrows starting a statement.
  assert.deepEqual(editsOf("var o = { f: () => this.a, g: () => arguments[0], h: async () => 1 };", "arrow functions"), [null, null, null]);
  assert.deepEqual(editsOf("(x) => x;", "arrow functions"), [null]);
  assert.equal(editsOf("var f = () => function () { return this; };", "arrow functions")[0].length, 3);
  // Tagged templates, and a template nested in one that already has an edit.
  assert.deepEqual(editsOf("var t = tag`a${b}`;", "template literals"), [null]);
  const nested = editsOf("var s = `a${`b${c}`}`;", "template literals");
  assert.equal(nested.length, 2);
  assert.equal(nested[0].length, 1);
  assert.equal(nested[1], null);
  // A method using super.
  assert.deepEqual(editsOf("var o = { m() { return super.m(); } };", "method definitions"), [null]);
});

test("a blank scope cannot select a target even with an explicit ES level (FIX-019)", async () => {
  const { resolveTarget } = await import("../../build/analyzer/target.js");
  for (const scope of ["", " \t "]) {
    assert.deepEqual(resolveTarget({ scope, es: "es2021" }), { ok: false, message: "--scope requires a non-empty value" });
  }
});

// B-613 (SAN-18): target resolution, §3.3 order: --es, the scope's js_level, the global probe, es5.
test("the target ES level resolves in order: --es, the scope's js_level, the global capability probe, es5", async () => {
  const { resolveTarget, esForJsLevel } = await import("../../build/analyzer/target.js");
  const probe = { globalEs: "es2021", build: "glide-x" };
  const es = (input) => {
    const r = resolveTarget(input);
    return r.ok ? `${r.target.es}/${r.target.source}` : `refused${r.rule ? ` ${r.rule}` : ""}`;
  };
  assert.deepEqual(["es_latest", "helsinki_es5", "traditional", "", "ES_LATEST", "es_next"].map(esForJsLevel), [
    "es2021",
    "es5",
    "es5",
    "es5",
    "es2021",
    "es5",
  ]);
  assert.equal(es({}), "es5/default");
  assert.equal(es({ capability: probe }), "es2021/probe");
  assert.equal(es({ capability: { globalEs: "es5", build: "" } }), "es5/probe");
  assert.equal(es({ es: "es5", capability: probe }), "es5/flag");
  assert.equal(es({ es: "es2021" }), "refused", "R-22: es2021 in global needs a probe");
  assert.equal(es({ es: "es2021", capability: probe }), "es2021/flag");
  assert.equal(es({ es: "es2015" }), "refused");
  assert.equal(es({ scope: "x_acme_wo", lookup: { known: true, jsLevel: "es_latest" } }), "es2021/scope");
  assert.equal(es({ scope: "x_acme_wo", lookup: { known: true, jsLevel: "helsinki_es5" }, capability: probe }), "es5/scope");
  assert.equal(es({ scope: "x_acme_wo", es: "es2021" }), "es2021/flag", "the probe binds the global scope only");
  assert.equal(es({ scope: "x_nope", lookup: { known: false, stale: false, built: "knowledge built 2026-01-01" } }), "refused KB-UNKNOWN-SCOPE");
  assert.equal(es({ scope: "x_nope", lookup: { known: false, stale: true, built: "" } }), "es5/default");
  assert.equal(es({ scope: "x_nope" }), "es5/default", "no knowledge: nothing to check against");
});

test("let/const stay reported in the global scope at es2021; the capability probe script is tier R", async () => {
  const { ES_PROBE_SCRIPT } = await import("../../build/analyzer/target.js");
  const { judgeScript, RULE_CATALOG } = await import("../../build/analyzer/verdict.js");
  const script = "const n = 1;\nvar f = () => `${n}`;\nreturn f();";
  assert.deepEqual(summary(findings(script, { es: "es2021", scope: "global" })), ["ES-LEVEL@1:1"]);
  assert.match(findings(script, { es: "es2021", scope: "global" })[0].message, /legacy semantics/);
  assert.deepEqual(findings(script, { es: "es2021", scope: "x_acme_wo" }), []);
  const verdict = judgeScript(ES_PROBE_SCRIPT, {
    flags: { write: false, allow: [], force: false, allowProtected: false },
    context: { protected: false },
    target: { es: "es2021", scope: "global" },
    all: true,
  });
  assert.equal(verdict.mode, "read");
  assert.ok(
    verdict.findings.every((f) => RULE_CATALOG.get(f.rule)?.tier === "R"),
    JSON.stringify(verdict.findings),
  );
});
