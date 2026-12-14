import { test } from "node:test";
import assert from "node:assert/strict";
import { ANALYZER_INTERNAL, FALLBACK_RULES, analyzeFailClosed, analyzeScript, createSource, fallbackFindings, maskSource } from "../../build/analyzer/index.js";
import { CATALOGUE } from "../../build/analyzer/api.js";
import { decidePrerun } from "../../build/analyzer/policy/prerun.js";
import { RULE_CATALOG, nextStep } from "../../build/analyzer/verdict.js";
import { budgetMs } from "../support/timing.mjs";

// Every script below ends in an unclosed `if (`, so acorn rejects it.
const BROKEN = "\nif (";
const scan = (script) => fallbackFindings(createSource(script + BROKEN));
const rulesAt = (script) => scan(script).map((f) => `${f.rule}@${f.line}:${f.column}`);

test("masking blanks comments and literal contents with equal-length spaces and keeps code and line breaks", () => {
  const text = [
    "// gr.deleteRecord()",
    'var a = \'gr.update()\', b = "x\\"y"; /* eval(',
    "   still a comment */ var c = `t ${ gr.insert() } \\` u",
    "v`; var re = /gr.update()[/]/g, q = n / 2 / k;",
    "x = '\u00e9\ud83d\ude00';",
  ].join("\n");
  const masked = maskSource(text);
  assert.equal(masked.text.length, text.length);
  assert.equal(
    masked.text,
    [
      "                    ",
      "var a = '           ', b = \"    \";         ",
      "                      var c = `  ${ gr.insert() }     ",
      " `; var re = /              /g, q = n / 2 / k;",
      "x = '   ';",
    ].join("\n"),
  );
  assert.deepEqual(
    masked.strings.map((s) => s.value),
    ["gr.update()", 'x"y', "\u00e9\ud83d\ude00"],
  );
});

test("an unterminated comment, string, regex or template masks only to its line break", () => {
  assert.deepEqual(rulesAt("/* note\ngr.deleteRecord();"), ["WRITE-DML@2:4"]);
  assert.deepEqual(rulesAt("var s = 'abc\ngr.deleteRecord();"), ["WRITE-DML@2:4"]);
  assert.deepEqual(rulesAt("var r = /abc\ngr.deleteRecord();"), ["WRITE-DML@2:4"]);
  assert.deepEqual(rulesAt("var t = `abc\ngr.deleteRecord();"), ["WRITE-DML@2:4"]);
  assert.deepEqual(rulesAt("var t = `${a}\n`; var u = `abc\ngr.deleteRecord();"), ["WRITE-DML@3:4"]);
  // A closed multi-line template stays masked.
  assert.deepEqual(rulesAt("var t = `abc\ngr.deleteRecord();`;"), []);
});

test("an unparseable script reports ES-SYNTAX and the safety rules at their exact lines", () => {
  const script = [
    "var gr = new GlideRecord('incident');",
    "gr.addQuery('active', true;",
    "gr.query();",
    "while (gr.next()) {",
    "  gr.deleteRecord(); // gr.update()",
    "}",
  ].join("\n");
  const analysis = analyzeScript(script);
  assert.equal(analysis.parsed, false);
  assert.deepEqual(
    analysis.findings.map((f) => [f.rule, f.line, f.column]),
    [
      ["ES-SYNTAX", 2, 27],
      ["WRITE-DML", 5, 6],
    ],
  );
  const write = analysis.findings[1];
  assert.deepEqual([write.action, write.resolve, write.confidence], ["block", "approve", "medium"]);
  assert.equal(write.snippet, "gr.deleteRecord(); // gr.update()");
  assert.match(write.message, /^deleteRecord\(\): deletes the current record\. The script does not parse/);

  // BOM and CRLF do not move the positions. B-021: the reader removes a file's own byte-order
  // mark, so a U+FEFF that still reaches the analyzer at the start is sent, and it is reported.
  const variant = analyzeScript("\ufeff" + script.replace(/\n/g, "\r\n"));
  assert.deepEqual(
    variant.findings.filter((f) => f.rule !== "META-HIDDEN-CHAR"),
    analysis.findings,
  );
  assert.deepEqual(
    variant.findings.filter((f) => f.rule === "META-HIDDEN-CHAR").map((f) => [f.line, f.column]),
    [[1, 1]],
  );
});

test("every catalogue method and global with a rule is found in an unparseable script", () => {
  for (const entry of CATALOGUE.methods) {
    if (!entry.rule) continue;
    const method = entry.method.replace(/\*$/, "Name");
    const found = scan(`  x.${method}(a);`);
    assert.ok(
      found.some((f) => f.rule === entry.rule && f.line === 1 && f.column === 5),
      `${entry.id}: ${JSON.stringify(found)}`,
    );
  }
  for (const entry of CATALOGUE.globals) {
    if (!entry.rule) continue;
    const found = scan(`  var y = new ${entry.name}(a);`);
    assert.ok(
      found.some((f) => f.rule === entry.rule && f.line === 1 && f.column === 15),
      `${entry.id}: ${JSON.stringify(found)}`,
    );
  }
});

test("typed receivers, tables, argument conditions and plain built-ins", () => {
  assert.deepEqual(rulesAt("var gr = new GlideRecord('sys_user_has_role');\ngr.insert();"), ["WRITE-DML@2:4", "WRITE-SECURITY-TABLE@2:4"]);
  // A catalogued class has no effect for a method the catalogue does not list.
  assert.deepEqual(rulesAt("var gr = new GlideRecord('incident');\ngr.set(1); gs.info('x');"), []);
  assert.deepEqual(rulesAt("x.set(1);"), ["WRITE-UPDATESET@1:3"]);
  assert.deepEqual(rulesAt("Object.create(null); JSON.parse(s).update;"), []);
  assert.deepEqual(rulesAt("gr.setWorkflow(true); gr.setWorkflow(false); gr.setWorkflow(flag);"), ["WRITE-NO-WORKFLOW@1:26", "WRITE-NO-WORKFLOW@1:49"]);
  assert.deepEqual(rulesAt("gs.include('Fixed'); gs.include(name);"), ["EXEC-DYNAMIC@1:25"]);
  assert.deepEqual(rulesAt("gr.deleteRecord.call(gr); gr?.update(); gr.update"), ["WRITE-DML@1:4", "WRITE-DML@1:31"]);
});

test("globals, escaped names and computed calls with a literal name are found", () => {
  assert.deepEqual(rulesAt("\\u0065val(s);"), ["EXEC-DYNAMIC@1:1"]);
  assert.deepEqual(rulesAt("var F = Function; global.eval(s);"), ["EXEC-DYNAMIC@1:9", "EXEC-DYNAMIC@1:19"]);
  assert.deepEqual(rulesAt("var f = new Packages.java.io.File(p);"), ["EXEC-JAVA@1:13"]);
  assert.deepEqual(rulesAt("gr['delete\\u0052ecord'](); gr[\"update\"].call(gr); gr['update'];"), ["WRITE-DML@1:4", "WRITE-DML@1:31"]);
  // Mentions in comments, strings, templates and regexes are not.
  assert.deepEqual(rulesAt("// eval(s)\nvar a = 'eval(s)' + `gr.update()` + /Packages/;"), []);
});

test("the scan is linear on adversarial input", () => {
  const size = 200_000;
  const inputs = ["`${", "/*\n", "'", "/", "a.", "x[", "\\", "${`", "gr.update(", "a = new B("];
  const tables = Array.from({ length: size / 40 }, (_, i) => `g = new GlideRecord('t${i}'); g.update();`).join("\n");
  for (const unit of [...inputs, tables]) {
    const text = unit.length > 100 ? unit : unit.repeat(Math.ceil(size / unit.length));
    const started = performance.now();
    fallbackFindings(createSource(text));
    const elapsed = performance.now() - started;
    assert.ok(elapsed < budgetMs(3000), `${JSON.stringify(unit)}: ${Math.round(elapsed)} ms`);
  }
});

test("an analyzer crash fails closed with ANALYZER-INTERNAL, the fallback findings and the stack", () => {
  const source = createSource("var gr = new GlideRecord('incident');\ngr.deleteMultiple();");
  const analysis = analyzeFailClosed(source, {}, () => {
    throw new TypeError("boom");
  });
  assert.equal(analysis.parsed, false);
  assert.equal(analysis.target.es, "es5");
  assert.deepEqual(
    analysis.findings.map((f) => [f.rule, f.action, f.resolve, f.line]),
    [
      [ANALYZER_INTERNAL, "block", "approve", 0],
      ["WRITE-BULK", "block", "approve", 2],
    ],
  );
  assert.match(analysis.findings[0].message, /TypeError: boom/);
  assert.equal(analysis.findings[0].unlock, "--force --write");
  assert.equal(analysis.internalError.message, "TypeError: boom");
  assert.match(analysis.internalError.stack, /TypeError: boom\n\s+at /);

  const thrown = analyzeFailClosed(createSource(""), { es: "es2021" }, () => {
    throw "not an Error";
  });
  assert.deepEqual(thrown.internalError, { message: "not an Error" });
  assert.equal(thrown.target.es, "es2021");

  const ok = { engine: "x", target: { es: "es5" }, parsed: true, findings: [] };
  assert.equal(
    analyzeFailClosed(source, {}, () => ok),
    ok,
  );
});

test("the policy sends an ANALYZER-INTERNAL script only with --force and --write", () => {
  const rules = new Map(FALLBACK_RULES.map((r) => [r.id, r]));
  const findings = analyzeFailClosed(createSource("x();"), {}, () => {
    throw new Error("boom");
  }).findings;
  const decide = (flags) =>
    decidePrerun({ findings, rules, flags: { write: false, allow: [], force: false, allowProtected: false, ...flags }, context: { protected: false } })
      .decision;
  assert.equal(decide({}), "block");
  assert.equal(decide({ force: true }), "block");
  assert.equal(decide({ write: true, reason: "r" }), "block");
  assert.equal(decide({ force: true, write: true, reason: "r" }), "warn");
});

test("an analyzer failure's next says to report it and names --force --write only for a script that writes", () => {
  const failed = (script, flags = {}) => {
    const { findings } = analyzeFailClosed(createSource(script), {}, () => {
      throw new RangeError("Maximum call stack size exceeded");
    });
    const policy = decidePrerun({
      findings,
      rules: RULE_CATALOG,
      flags: { write: false, allow: [], force: false, allowProtected: false, ...flags },
      context: { protected: false },
    });
    return [policy.decision, nextStep(policy.findings, policy.refused, policy.decision)];
  };
  const report = "The analyzer failed on this script (a bug in ai-4-snow), so it was not checked and not sent. Report the failure to the user.";
  assert.deepEqual(failed("var gr = new GlideRecord('incident');\ngr.query();\nreturn gr.getRowCount();"), ["block", report]);
  // Only the user may send a script that writes unchecked (--write with --force).
  const unchecked = `${report} This script writes data or calls out. Show it to the user; only if they approve, rerun with --force --write --reason "<why>".`;
  const write = "var gr = new GlideRecord('incident');\ngr.deleteMultiple();";
  assert.deepEqual(failed(write), ["block", unchecked]);
  assert.deepEqual(failed(write, { write: true, reason: "r" }), ["block", unchecked]);
});
