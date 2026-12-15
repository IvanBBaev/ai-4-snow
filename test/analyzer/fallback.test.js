import { test } from "node:test";
import assert from "node:assert/strict";
import { ANALYZER_INTERNAL, FALLBACK_RULES, analyzeFailClosed, analyzeScript, createSource, fallbackFindings, maskSource } from "../../build/analyzer/index.js";
import { CATALOGUE } from "../../build/analyzer/api.js";
import { decidePrerun } from "../../build/analyzer/policy/prerun.js";
import { scannedNames } from "../../build/analyzer/scan-names.js";
import { RULE_CATALOG, nextStep } from "../../build/analyzer/verdict.js";
import { NEVER_RULES } from "../../build/never/index.js";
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
    // An entry with `bare: false` (FIX-063) is found on its own class, not on any receiver.
    const receiver = entry.bare ? "x" : entry.class;
    const found = scan(`  ${receiver}.${method}(a);`);
    assert.ok(
      found.some((f) => f.rule === entry.rule && f.line === 1 && f.column === 4 + receiver.length),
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

test("GlideProperties.set in an unparseable script is WRITE-PROPERTY: on the class, and on a receiver the scan cannot type where the script names the class (FIX-063)", () => {
  assert.deepEqual(rulesAt("GlideProperties.set('x_acme.flag', 'v');"), ["WRITE-PROPERTY@1:17"]);
  assert.deepEqual(rulesAt("global.GlideProperties.set('x_acme.flag', 'v');"), ["WRITE-PROPERTY@1:24"]);
  assert.deepEqual(rulesAt("var p = GlideProperties;\np.set('x_acme.flag', 'v');"), ["WRITE-PROPERTY@2:3", "WRITE-UPDATESET@2:3"]);
  assert.deepEqual(rulesAt("var n = 'GlideProperties';\nx.set('x_acme.flag', 'v');"), ["WRITE-PROPERTY@2:3", "WRITE-UPDATESET@2:3"]);
  assert.deepEqual(rulesAt("// GlideProperties\nx.set('x_acme.flag', 'v');"), ["WRITE-UPDATESET@2:3"]);
  assert.deepEqual(rulesAt("return GlideProperties.get('x_acme.flag');"), []);
  // Review round 1: literals joined by `+` name the class; a listed name given to set() on a
  // receiver the scan cannot type is refused in any script.
  assert.deepEqual(rulesAt("var p = global['Glide' + 'Properties'];\np.set('x_acme.flag', 'v');"), ["WRITE-PROPERTY@2:3", "WRITE-UPDATESET@2:3"]);
  assert.deepEqual(rulesAt("x.set('glide.rollback.x', 'v');"), ["NEVER-CONTROL@1:3", "WRITE-UPDATESET@1:3"]);
  // Review round 2: `set` as a member or a key is a property write for the scan's fail-closed
  // check however it is called or taken, so a script that spells a listed property is refused.
  assert.deepEqual(rulesAt("x.set('k', 'v');\nvar n = 'glide.rollback.x';"), ["WRITE-UPDATESET@1:3", "NEVER-CONTROL@1:3"]);
  assert.deepEqual(rulesAt("x.set?.('glide.rollback.x', 'v');"), ["NEVER-CONTROL@1:3"]);
  assert.deepEqual(rulesAt("(x.set)('glide.rollback.x', 'v');"), ["NEVER-CONTROL@1:4"]);
  assert.deepEqual(rulesAt("var { set: s } = x;\ns('glide.rollback.x', 'v');"), ["NEVER-CONTROL@1:7"]);
  assert.deepEqual(rulesAt("x.set`glide.rollback.x`;"), ["WRITE-UPDATESET@1:3", "NEVER-CONTROL@1:3"]);
  assert.deepEqual(rulesAt("x['set']?.('glide.rollback.x', 'v');"), ["NEVER-CONTROL@1:3"]);
  assert.deepEqual(rulesAt("var { 'setProperty': sp } = gs;\nsp('ai4snow.policy', 'v');"), ["WRITE-POLICY-PROPERTY@1:7"]);
  // A case label, a setter and a script that spells no listed property are not refused.
  assert.deepEqual(rulesAt("switch (op) { case 'set': n = 'glide.rollback.x'; }\nvar o = { set v(a) {} };"), []);
  assert.deepEqual(rulesAt("x.set?.('k', 'v');"), []);
});

test("the never list in an unparseable script: literal or joined names, any case; never findings carry never and resolve none (B-019)", () => {
  assert.deepEqual(
    rulesAt("var gr = new GlideRecord('SYS_' + 'AUDIT');\ngr.deleteMultiple();").filter((r) => r.startsWith("NEVER-")),
    ["NEVER-EVIDENCE@2:4"],
  );
  assert.deepEqual(
    rulesAt("var gr = new GlideRecord('sys_audit');\ngr.addQuery('x', 1);\ngr.query();").filter((r) => r.startsWith("NEVER-")),
    [],
  );
  assert.deepEqual(
    rulesAt("var md = new GlideMultipleDelete('syslog');").filter((r) => r.startsWith("NEVER-")),
    ["NEVER-EVIDENCE@1:14"],
  );
  assert.deepEqual(
    rulesAt("gs.setProperty('glide.rollback.' + 'x', 'y'); gs.setProperty('AI4SNOW.policy', 'y');").filter(
      (r) => r.startsWith("NEVER-") || r.startsWith("WRITE-POLICY"),
    ),
    ["NEVER-CONTROL@1:4", "WRITE-POLICY-PROPERTY@1:50"],
  );
  // A sys_properties write in a script whose strings name a listed property; a read names none.
  assert.deepEqual(
    rulesAt("var p = new GlideRecord('sys_properties');\np.addQuery('name', 'glide.installation.production');\np.update();").filter((r) =>
      r.startsWith("NEVER-"),
    ),
    ["NEVER-CONTROL@3:3"],
  );
  assert.deepEqual(
    rulesAt("var v = gs.getProperty('glide.installation.production');").filter((r) => r.startsWith("NEVER-")),
    [],
  );
  // The scan cannot tell which fields a sys_db_object write sets, so it counts (fail closed); a delete does not.
  assert.deepEqual(
    rulesAt("var t = new GlideRecord('sys_db_object');\nt.update();\nt.deleteRecord();").filter((r) => r.startsWith("NEVER-")),
    ["NEVER-TABLE-ACCESS@2:3"],
  );
  const [never] = scan("var gr = new GlideRecord('sys_history_line');\ngr.update();").filter((f) => f.rule === "NEVER-EVIDENCE");
  assert.deepEqual([never.action, never.resolve, never.never, never.unlock, never.confidence], ["block", "none", true, undefined, "medium"]);
  assert.match(
    never.message,
    /^update\(\) on sys_history_line: updates records of sys_history_line, .*never list \(version 1\), and no flag unlocks it\. The script does not parse/,
  );
});

test("a script only the scan judges fails closed on the never list: a write in a script whose text names a listed table or property (B-019)", () => {
  const never = (text) => scan(text).filter((f) => NEVER_RULES.has(f.rule));
  // A table the scan cannot type (a variable, a helper's parameter, a GlideQuery chain, `with`), a
  // tag, a write method taken without a call, a method the scan cannot name, a function run with
  // the record as `this`.
  for (const text of [
    "var t = 'sys_audit';\nvar gr = new GlideRecord(t);\ngr.deleteMultiple();",
    "function purge(r) { r.deleteMultiple(); }\npurge(new GlideRecord('SYS_AUDIT'));",
    "new GlideQuery('sys_audit').where('a', 1).deleteMultiple();",
    "with (new GlideRecord('sys_audit')) { deleteMultiple(); }",
    "var gr = new GlideRecord('sys_' + 'audit_delete');\ngr.deleteMultiple``;",
    "var gr = new GlideRecord('sys_audit');\nvar f = gr.deleteMultiple;\nf.call(gr);",
    "var gr = new GlideRecord('sys_audit');\nvar f = gr['deleteMultiple'];\nf.call(gr);",
    "var gr = new GlideRecord('sys_audit');\ngr[m]();",
    "var gr = new GlideRecord('sys_audit');\ngr['delete' + 'Multiple']();",
    "var gr = new GlideRecord('sys_audit');\npurge.apply(gr, []);",
  ]) {
    const found = never(text);
    assert.ok(found.length > 0, text);
    for (const f of found) assert.deepEqual([f.rule, f.never, f.resolve, f.confidence], ["NEVER-EVIDENCE", true, "none", "medium"], text);
    assert.equal(new Set(found.map((f) => f.line)).size, found.length, `one finding per line: ${text}`);
  }
  const [coarse] = never("var t = 'sys_audit';\nvar gr = new GlideRecord(t);\ngr.deleteMultiple();");
  assert.match(
    coarse.message,
    /^deleteMultiple\(\): writes in a script whose text names a table matching sys_audit\*, .*the scan cannot tell what it writes; it is on ai-4-snow's never list \(version 1\)/,
  );
  // The ops of the write count: syslog's rows refuse an update or a delete, not an insert; a read is no write.
  assert.deepEqual(never("var t = 'syslog';\nvar gr = new GlideRecord(t);\ngr.insert();"), []);
  assert.deepEqual(never("var t = 'syslog';\nvar gr = new GlideRecord(t);\ngr.query();"), []);
  // A property row counts for any write: a record the scan cannot type may be a sys_properties one.
  assert.deepEqual(
    never("var r = new GlideRecord(name);\nr.value = 'glide.rollback.x';\nr.update();").map((f) => f.rule),
    ["NEVER-CONTROL"],
  );
  // A name is a whole word: a longer table name is another table.
  assert.deepEqual(never("var t = 'x_acme_sys_audit';\nvar gr = new GlideRecord(t);\ngr.deleteMultiple();"), []);
});

test("a table argument spelled in parts is read past any operand, any number of values and any depth (FIX-065)", () => {
  const never = (text) => rulesAt(`${text}\ngr.update();`).filter((r) => r.startsWith("NEVER"));
  const both = ["NEVER-EVIDENCE@2:4", "NEVER-PLATFORM-APP@2:4"];
  for (const arg of [
    `f(${"x, ".repeat(400)}y) + '_scope'`,
    "new String(kind) + '_scope'",
    "typeof kind + '_scope'",
    "rec?.kind + '_scope'",
    "(t += '_scope')",
    "(0, kind + '_scope')",
    "o.t = kind + '_scope'",
    "kind ? 'incident' : kind + '_scope'",
    "a instanceof b ? 'incident' : kind + '_scope'",
    "a - b > 1 ? c ? 'incident' : kind + '_scope' : 'problem'",
  ])
    assert.deepEqual(never(`var t = kind; var gr = new GlideRecord(${arg});`), both, arg);
  const values = Array.from({ length: 40 }, (_, i) => `if (k == ${i}) t = 'x_kg_${i}';`).join("\n");
  assert.equal(never(`var t = 'sys_scop' + kind;\n${values}\nvar gr = new GlideRecord(t);`).length, 1);
  const chain = Array.from({ length: 40 }, (_, i) => `var v${i} = v${i + 1};`).join("\n");
  assert.equal(never(`${chain}\nvar v40 = 'sys_scop' + kind;\nvar gr = new GlideRecord(v0);`).length, 1);
  // Written in a way the reader cannot follow, a variable may hold any text besides its known values.
  for (const write of [
    "[t] = list;",
    "({ a: t } = o);",
    "({ a: { b: t } } = o);",
    "for (t in o) {}",
    "for ([t] of list) {}",
    "t++;",
    "function f(a, t) {}",
    "var f = t => 1;",
    "var f = (a, t) => 1;",
    "try {} catch (t) {}",
  ])
    assert.equal(never(`var t = 'x_kg';\n${write}\nt += '_scope';\nvar gr = new GlideRecord(t);`).length, 2, write);
  for (const read of [
    "",
    "if (t) {}",
    "while (f(t)) {}",
    "for each (var x in f(t)) {}",
    "list[t] = 1;",
    "f(t)[0] = 1;",
    "t == 'a';",
    "var o = { t: 1 };",
    "if (a) /\\d+/.test(b);",
    "var f = function () { a = 1; };",
  ])
    assert.deepEqual(never(`var t = 'x_kg';\n${read}\nt += '_scope';\nvar gr = new GlideRecord(t);`), [], read);
});

test("a table argument the scan cannot place counts as listed: past its nesting, under an escaped name (FIX-065)", () => {
  const rules = (arg, before = "") => new Set(rulesAt(`${before}var gr = new GlideRecord(${arg});\ngr.update();`).filter((r) => r.startsWith("NEVER")));
  const nested = (n, open, close) => `${open.repeat(n)}'x_kg' + kind${close.repeat(n)}`;
  for (const [open, close] of [
    ["(", ")"],
    ["`${", "}`"],
  ]) {
    assert.equal(rules(nested(150, open, close)).size, 0, open);
    assert.ok(rules(nested(250, open, close)).size >= 3, `${open} past the bound`);
  }
  assert.ok(rules("t", "var t = 'x_kg';\n\\u0074 += kind;\n").size >= 3);
  assert.equal(rules("t", "var t = 'x_kg';\nt += kind;\n").size, 0);
  // A name no parser starts this way is any text, and no crash.
  assert.deepEqual([...rules("'sys_scop' + \u203fx", "(\u203fx) = 'a';\n")], ["NEVER-PLATFORM-APP@3:4"]);
  // A variable the script declares, also after a comma, holds what the script gives it; another may hold more.
  for (const [declare, count] of [
    ["var a = f(1, 2), t = 'x_kg';", 0],
    ["var a, b = c ? 1 : 2, t = 'x_kg';", 0],
    ["var { a } = o, [b] = l, t = 'x_kg';", 0],
    ["for (var i = 0, t = 'x_kg'; i < 1; i++) {}", 0],
    ["var t; try { t = 'x_kg'; } catch (e) { var u; }", 0],
    ["f(a, t = 'x_kg');", 2],
    ["for (var a in o, t = 'x_kg') {}", 2],
    ["for (let t = 'x_kg'; ;) {}", 2],
    ["function f() { var t = 'x_kg'; }", 2],
    ["function f() { var t; }\nif (c) t = 'x_kg';", 2],
    // One a statement gives a value before any use holds that value, declared or not.
    ["var a = 1; t = 'x_kg';", 0],
    ["f(a)\nt = 'x_kg'", 0],
    ["i++\nt = 'x_kg'", 0],
    ["if (a)\nt = 'x_kg';", 2],
    ["function f() t = 'x_kg';", 2],
    ["function f()\nt = 'x_kg';", 2],
    ["var g = function ()\nt = 'x_kg';", 2],
    ["class A { static { var t = 'x_kg'; } }", 2],
    ["if (a) {} else\nt = 'x_kg';", 2],
    ["a = t; t = 'x_kg';", 2],
    ["t = t ? t : 'x_kg';", 2],
    ["with (o) t = 'x_kg';", 2],
    ["var t = 'x_kg'; with (o) { a = 1; }", 0],
    ["var t = 'x_kg'; with (o) { f(t); }", 2],
  ])
    assert.equal(rules("t", `${declare}\nt += '_scope';\n`).size, count, declare);
});

test("the scan reads a long name, and the space before one, once (FIX-065)", () => {
  const size = 100_000;
  for (const text of [
    "ж".repeat(size),
    `var t = k${"\n".repeat(size)}${"b".repeat(size)}`,
    "var a=".repeat(size / 5),
    "var a,".repeat(size / 5),
    "with(a)".repeat(size / 5),
    "var{a}=".repeat(size / 5),
  ]) {
    const masked = maskSource(`${text}; new GlideRecord(t);`);
    const started = process.cpuUsage();
    scannedNames(masked, [masked.text.lastIndexOf("(") + 1]);
    const elapsed = process.cpuUsage(started).user / 1000;
    assert.ok(elapsed < budgetMs(1500), `${text.slice(0, 12)}: ${Math.round(elapsed)} ms`);
  }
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
  const inputs = ["`${", "/*\n", "'", "/", "a.", "x[", "\\", "${`", "gr.update(", "a = new B(", "new GlideRecord(t); t += 'x' + s; gr.update();\n"];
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
  // FIX-009: the finding says what its next says: report it, and no unlock where no write was found.
  assert.equal(
    thrown.findings[0].message,
    "The analyzer failed on this script (not an Error), so the script was not checked. This is a bug in ai-4-snow, not in the script: report the failure to the user.",
  );
  assert.equal("unlock" in thrown.findings[0], false);
  const failedOn = (script) =>
    analyzeFailClosed(createSource(script), {}, () => {
      throw new Error("boom");
    }).findings;
  const huge = failedOn("var gr = new GlideRecord('syslog');\ngr.query();");
  assert.deepEqual(
    huge.map((f) => [f.rule, f.unlock]),
    [
      [ANALYZER_INTERNAL, undefined],
      ["PERF-HUGE-TABLE", "--allow-heavy"],
    ],
  );
  // Neither is a name of the wrapper's internals, nor a never-list write, which no flag unlocks.
  for (const [rule, script] of [
    ["META-WRAPPER-INTERNAL", "__a4s.emit(1);"],
    ["WRITE-POLICY-PROPERTY", "gs.setProperty('ai4snow.policy', 'x');"],
  ]) {
    const found = failedOn(script);
    assert.ok(
      found.some((f) => f.rule === rule),
      rule,
    );
    assert.equal("unlock" in found[0], false, rule);
  }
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

test("a script that does not parse gets PERF-HUGE-TABLE (medium) when a literal is a huge table's name and no literal holds a sys_created_on window (FIX-006)", () => {
  const heavy = (script) => scan(script).filter((f) => f.rule === "PERF-HUGE-TABLE");
  const [finding] = heavy("var gr = new GlideRecord('incident');\nvar logs = new GlideRecord('syslog_transaction');\nlogs.query();");
  assert.deepEqual(
    [finding.action, finding.resolve, finding.confidence, finding.unlock, finding.line, finding.column],
    ["block", "fix", "medium", "--allow-heavy", 2, 28],
  );
  assert.match(finding.message, /^The script names syslog_transaction, a rotated or huge table, and no sys_created_on window the text scan can read/);
  assert.equal(heavy("var n = A4S.count(`sys_audit`);").length, 1);
  assert.equal(heavy("var gr = new GlideRecord('sys' + 'log');\ngr.query();").length, 1);
  // A window the scan can read: addQuery's field and operator literals, or an encoded condition.
  assert.deepEqual(heavy("var gr = new GlideRecord('syslog');\ngr.addQuery('sys_created_on', '>', x);\ngr.query();"), []);
  assert.deepEqual(heavy("var gr = new GlideRecord('syslog');\ngr.addEncodedQuery('level=2^sys_created_on>=' + x);\ngr.query();"), []);
  // Any other mention of the field is no window: an order, a comment, a non-narrowing operator.
  for (const other of [
    "gr.orderByDesc('sys_created_on');",
    "// sys_created_on",
    "gr.addQuery('sys_created_on', '!=', x);",
    "gr.addEncodedQuery('ORDERBYsys_created_on');",
    "gr.addQuery('sys_created_on', 'GT_FIELD', 'sys_updated_on');",
    "gr.addEncodedQuery('sys_created_onSAMEASsys_updated_on');",
    "gr.addQuery('sys_created_on', 'LIKE', x);",
    "gr.addEncodedQuery('sys_created_on>=');",
    "gr.addEncodedQuery('sys_created_on==' + x);",
    "gr.addQuery('sys_created_on', 'between', x);",
    "gr.addQuery('sys_created_on', '>=', '');",
    "gr.addQuery('sys_created_on', '>=', null);",
    "gr.addEncodedQuery('sys_created_on>=' + '');",
    "gr.addEncodedQuery('sys_created_on=' + '=' + x);",
  ]) {
    assert.equal(heavy(`var gr = new GlideRecord('syslog');\n${other}\ngr.query();`).length, 1, other);
  }
  assert.deepEqual(heavy("var gr = new GlideRecord('incident');\ngr.query();"), []);
  // A comment or a longer string is no table name.
  assert.deepEqual(heavy("// read syslog\nvar s = 'syslog entries';"), []);
  assert.ok(FALLBACK_RULES.some((r) => r.id === "PERF-HUGE-TABLE" && !r.suppressible));
});
