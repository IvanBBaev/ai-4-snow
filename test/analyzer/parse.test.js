import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeScript, createSource, parseSource, PARSE_ECMA_VERSION } from "../../build/analyzer/index.js";
import { wrapScript } from "../../build/protocol.js";
import { parse as acornParse } from "../../vendor/acorn/acorn.mjs";

const syntax = (script, options) => {
  const analysis = analyzeScript(script, options);
  assert.equal(analysis.parsed, false, "the script must not parse");
  // B-021: the reader removes a file's own byte-order mark, so a U+FEFF that still reaches the
  // analyzer at the start is sent, and it is reported at line 1, column 1.
  assert.deepEqual(
    analysis.findings.filter((f) => f.rule === "META-HIDDEN-CHAR").map((f) => [f.line, f.column]),
    script.startsWith("\uFEFF") ? [[1, 1]] : [],
  );
  const findings = analysis.findings.filter((f) => f.rule !== "META-HIDDEN-CHAR");
  assert.equal(findings.length, 1);
  return findings[0];
};

const parsesAsProgram = (text) => {
  try {
    acornParse(text, { ecmaVersion: PARSE_ECMA_VERSION });
    return true;
  } catch {
    return false;
  }
};

// Every node's acorn loc, next to the source model's position of the same offsets.
const locations = (source, program) => {
  const pairs = [];
  const visit = (node) => {
    if (!node || typeof node.type !== "string") return;
    pairs.push([
      [node.loc.start.line, node.loc.start.column + 1, node.loc.end.line, node.loc.end.column + 1],
      [source.positionAt(node.start), source.positionAt(node.end)].flatMap((p) => [p.line, p.column]),
    ]);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object" && value !== node.loc) visit(value);
    }
  };
  visit(program);
  return pairs;
};

test("bad input gives one ES-SYNTAX block finding with a 1-based line and column", () => {
  const finding = syntax("var gr = new GlideRecord('incident');\n  gr.addQuery('active', true;\ngr.query();");
  assert.deepEqual(
    { rule: finding.rule, action: finding.action, resolve: finding.resolve, line: finding.line, column: finding.column },
    { rule: "ES-SYNTAX", action: "block", resolve: "fix", line: 2, column: 29 },
  );
  assert.equal(finding.snippet, "gr.addQuery('active', true;");
  assert.match(finding.message, /^Syntax error at line 2, column 29: Unexpected token\.$/);
  assert.ok(finding.fix);

  const first = syntax("}");
  assert.deepEqual([first.line, first.column], [1, 1]);
});

test("an error at the end of the script points just past the last character", () => {
  const finding = syntax("if (a) {\n  b();");
  assert.deepEqual([finding.line, finding.column], [2, 7]);
  assert.equal(finding.snippet, "b();");
});

test("the parse is ES2022 whatever the target, so ES2015+ syntax is not a syntax error", () => {
  for (const es of ["es5", "es2021", undefined]) {
    const analysis = analyzeScript("const rows = [];\nlet f = (x) => `${x}`;\nreturn f(rows?.length ?? 0);", { es });
    assert.equal(analysis.parsed, true, String(es));
    assert.ok(!analysis.findings.some((f) => f.rule === "ES-SYNTAX"), String(es));
    assert.equal(analysis.findings.length === 0, es === "es2021", String(es));
  }
  assert.equal(analyzeScript("").target.es, "es5", "ES5 is the default target (R-22)");
  assert.equal(analyzeScript("", { es: "es2021" }).target.es, "es2021");
});

test("a top-level return is allowed unless the script is sent raw", () => {
  const script = "var n = 1;\nreturn n;";
  assert.equal(analyzeScript(script).parsed, true);
  assert.equal(analyzeScript(script, { raw: false }).parsed, true);
  const finding = syntax(script, { raw: true });
  assert.deepEqual([finding.rule, finding.line, finding.column], ["ES-SYNTAX", 2, 1]);
  assert.match(finding.message, /'return' outside of function/);
  assert.match(finding.fix, /--raw/);
  assert.equal(analyzeScript("var n = 1;\ngs.print(n);", { raw: true }).parsed, true);
});

test("inputs that would escape the wrapper are rejected", () => {
  // Wrapped, each of these is a valid program that runs evil() outside the user function.
  const escapes = [
    "}); evil(); (function () {",
    "}()); evil(); (function () {",
    "return 1; }); evil(); (function () {",
    "}); } finally { evil(); } try { (function () {",
  ];
  for (const script of escapes) {
    assert.ok(parsesAsProgram(wrapScript(script, "0".repeat(32))), `really escapes: ${script}`);
    assert.equal(syntax(script).rule, "ES-SYNTAX", script);
  }
  // Wrapped, these no longer compile, so the wrapper's markers would never print.
  for (const script of ["}})(); evil(); (function(){{", "return 1;\n/*", "return `", "return '"]) {
    assert.equal(syntax(script).rule, "ES-SYNTAX", script);
  }
});

test("a script that parses on its own still parses once wrapped", () => {
  const scripts = [
    "return 1",
    "var a = 1 // trailing comment",
    "var s = '}})(); evil(); (function(){{';\nreturn s;",
    "'use strict';\nvar x = /}/.test('}');\nreturn x;",
    "<!-- html comment\nreturn 2;",
  ];
  for (const script of scripts) {
    assert.equal(analyzeScript(script).parsed, true, script);
    assert.ok(parsesAsProgram(wrapScript(script, "0".repeat(32))), script);
  }
});

test("CRLF and a BOM do not shift positions", () => {
  const lf = "var a = 'Иван';\nvar b = ;\n";
  const expected = syntax(lf);
  assert.deepEqual([expected.line, expected.column], [2, 9]);
  for (const variant of ["\uFEFF" + lf, lf.replace(/\n/g, "\r\n"), "\uFEFF" + lf.replace(/\n/g, "\r\n")]) {
    assert.deepEqual(syntax(variant), expected, JSON.stringify(variant));
  }
  const source = createSource("\uFEFFa;\r\nb;");
  assert.equal(source.text, "a;\nb;");
  assert.deepEqual(source.positionAt(source.text.indexOf("b")), { line: 2, column: 1 });
});

test("a UTF-16 input decoded like B-008 yields the same positions as its UTF-8 twin", () => {
  const script = "var who = 'Иван';\r\nvar gr = new GlideRecord('incident');\r\ngr.addQuery('caller', who;\r\n";
  const utf8 = new TextDecoder("utf-8").decode(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(script, "utf8")]));
  const utf16le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(script, "utf16le")]);
  const utf16be = Buffer.from(utf16le).swap16();
  const decoded = [
    new TextDecoder("utf-16le").decode(utf16le),
    new TextDecoder("utf-16le", { ignoreBOM: true }).decode(utf16le),
    new TextDecoder("utf-16be").decode(utf16be),
    new TextDecoder("utf-16le").decode(Buffer.from(script, "utf16le")),
  ];
  const expected = syntax(utf8);
  assert.deepEqual([expected.line, expected.column], [3, 26]);
  for (const text of decoded) assert.deepEqual(syntax(text), expected);

  const fixed = (text) => text.replace("who;", "who);");
  const reference = createSource(fixed(utf8));
  const want = parseSource(reference);
  assert.equal(want.ok, true);
  for (const text of decoded) {
    const source = createSource(fixed(text));
    const got = parseSource(source);
    assert.equal(got.ok, true);
    assert.deepEqual(locations(source, got.program), locations(reference, want.program));
  }
});

test("the source model agrees with acorn on every node, across all line terminators", () => {
  const source = createSource("var a = 1;\r\nvar b = 2;\rvar c = 3;\u2028var d = 'é';\u2029var e = [a,\n  b];\nreturn e;");
  const parsed = parseSource(source);
  assert.equal(parsed.ok, true);
  for (const [acorn, model] of locations(source, parsed.program)) assert.deepEqual(model, acorn);
  assert.equal(source.lineCount, 7);
  assert.equal(source.lineText(3), "var c = 3;");
  assert.equal(source.lineText(6), "  b];");
  assert.equal(source.lineText(99), "");
  for (let offset = 0; offset <= source.text.length; offset++) {
    assert.equal(source.offsetAt(source.positionAt(offset)), offset);
  }
});

test("comments are collected for later passes", () => {
  const parsed = parseSource(createSource("// a\nvar x = 1; /* b */\nreturn x;"));
  assert.equal(parsed.ok, true);
  assert.deepEqual(
    parsed.comments.map((c) => [c.type, c.value]),
    [
      ["Line", " a"],
      ["Block", " b "],
    ],
  );
});

test("a long line is windowed around the error column", () => {
  const filler = "x" + ",x".repeat(150);
  const finding = syntax(`  var a = [${filler}];\nvar b = [${filler} ;`);
  assert.equal(finding.line, 2);
  assert.ok(finding.snippet.length <= 122, finding.snippet);
  assert.match(finding.snippet, /^….* ;$/);
});
