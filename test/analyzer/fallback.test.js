import { test } from "node:test";
import assert from "node:assert/strict";
import { ANALYZER_INTERNAL, FALLBACK_RULES, analyzeFailClosed, analyzeScript, createSource, fallbackFindings, maskSource } from "../../build/analyzer/index.js";
import { scanOrRefuse } from "../../build/analyzer/fallback.js";
import { CATALOGUE } from "../../build/analyzer/api.js";
import { decidePrerun } from "../../build/analyzer/policy/prerun.js";
import { scannedNames } from "../../build/analyzer/scan-names.js";
import { RULE_CATALOG, judgeScript, nextStep } from "../../build/analyzer/verdict.js";
import { NEVER_RULES } from "../../build/never/index.js";
import { assertLinear, budgetMs } from "../support/timing.mjs";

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
  assert.deepEqual(rulesAt("/* note\ngr.deleteRecord();"), ["WRITE-DML@2:4", "WRITE-UNRESOLVED-TABLE@2:4"]);
  assert.deepEqual(rulesAt("var s = 'abc\ngr.deleteRecord();"), ["WRITE-DML@2:4", "WRITE-UNRESOLVED-TABLE@2:4"]);
  assert.deepEqual(rulesAt("var r = /abc\ngr.deleteRecord();"), ["WRITE-DML@2:4", "WRITE-UNRESOLVED-TABLE@2:4"]);
  assert.deepEqual(rulesAt("var t = `abc\ngr.deleteRecord();"), ["WRITE-DML@2:4", "WRITE-UNRESOLVED-TABLE@2:4"]);
  assert.deepEqual(rulesAt("var t = `${a}\n`; var u = `abc\ngr.deleteRecord();"), ["WRITE-DML@3:4", "WRITE-UNRESOLVED-TABLE@3:4"]);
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
  assert.deepEqual(rulesAt("gr.deleteRecord.call(gr); gr?.update(); gr.update"), [
    "WRITE-DML@1:4",
    "WRITE-UNRESOLVED-TABLE@1:4",
    "WRITE-DML@1:31",
    "WRITE-UNRESOLVED-TABLE@1:31",
  ]);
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
    /^update\(\) on sys_history_line: updates records of sys_history_line, .*never list \(version 5\), and no flag unlocks it\. The script does not parse/,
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
    /^deleteMultiple\(\): writes in a script whose text names a table matching sys_audit\*, .*the scan cannot tell what it writes; it is on ai-4-snow's never list \(version 5\)/,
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

test("a record write the scan cannot tie to tables it spells is WRITE-UNRESOLVED-TABLE, confidence medium; a tied one carries its table's rules (B-036)", () => {
  const unresolved = (text) => scan(text).filter((f) => f.rule === "WRITE-UNRESOLVED-TABLE");
  const typed = "var gr = new GlideRecord('x_acme_task'); ";
  const param = "var gr = new GlideRecord(A4S.params.t); ";
  for (const text of [
    param + "gr.update();",
    param + "gr['update']();",
    param + "gr?.update?.();",
    param + "gr[m]();",
    "new GlideRecord(t).insert();",
    "(new GlideRecord(t)).insert();",
    "new GlideQuery(t).where('a', 1).deleteMultiple();",
    "var q = GlideQuery.parse(t, 'a=1'); q.where('b', 1).deleteMultiple();",
    "var g = A4S.table(t); A4S.mustUpdate(g);",
    "A4S.mustInsert(x);",
    "new GlideMultipleDelete(t).execute();",
    "var M = GlideMultipleDelete; new M('x_acme_task').execute();",
    "for each (var gr in list) { gr.update(); }",
    // The variable may hold another record than the one created on a literal table.
    typed + "gr = other; gr.update();",
    typed + "[gr] = [other]; gr.update();",
    typed + "var h = gr; h.update();",
    "function f(gr) { gr.update(); } " + typed + "f(other);",
    "var o = { f(gr) { gr.update(); } }; " + typed + "o.f(other);",
    typed + "with (o) { gr.update(); }",
    "var gr = new GlideRecord('x_acme_task') || o; gr.update();",
    "var gr = new GlideRecord('x_acme_task').ref; gr.update();",
    "var GlideRecord = Foo; new GlideRecord('x_acme_task').update();",
    // The method runs on a record given later.
    typed + "gr.update.call(other);",
    typed + "gr['update'].call(other);",
    typed + "var f = gr.update; f.call(other);",
    typed + "var f = gr['deleteRecord'];",
    typed + "var { deleteRecord: d } = gr; d.call(other);",
    typed + "var { update: u } = gr; u();",
    typed + "with (gr) { update(); }",
  ]) {
    const found = unresolved(text);
    assert.equal(found.length, 1, text);
    assert.deepEqual([found[0].action, found[0].resolve, found[0].confidence], ["block", "approve", "medium"], text);
    assert.match(found[0].message, /a table the analyzer cannot resolve to a literal name/);
  }
  for (const text of [
    typed + "gr.query();\nwhile (gr.next()) { gr.update(); }",
    "var gr = new GlideRecord('x_acme_task')\ngr.query()\nif (gr.next()) { gr.update() }",
    typed + "gr.update(); gr = new GlideRecord('x_acme_' + 'item'); gr.deleteRecord();",
    "var t = p ? 'x_acme_a' : 'x_acme_b'; var gr = new GlideRecord(t); gr.update();",
    typed + "gr?.update();",
    typed + "gr.update``;",
    "new GlideRecord('x_acme_task').insert();",
    "var q = new GlideQuery('x_acme_task').where('b', 2); q.where('a', 1).deleteMultiple();",
    "var g = A4S.table('x_acme_task'); g.next(); A4S.mustUpdate(g);",
    "A4S.mustInsert(new GlideRecord('x_acme_task'));",
    "new GlideMultipleDelete('x_acme_task').execute();",
    "if (opts.update) { gs.info('x'); } opts.update = 1; a[0] = 1; " + typed + "gr.update();",
    param + "gr.query(); gs.info(gr.number);",
  ])
    assert.deepEqual(unresolved(text), [], text);
  // The scan's own table rules read a literal only: what it ties by a variable or a helper is reported too.
  for (const text of [
    "var t = 'sys_user_has_role'; var gr = new GlideRecord(t); gr.insert();",
    "var g = A4S.table('sys_user_has_role'); A4S.mustInsert(g);",
    "new GlideRecord('sys_user_has_role').insert();",
  ])
    assert.ok(
      scan(text).some((f) => f.rule === "WRITE-SECURITY-TABLE"),
      text,
    );
});

const isUnresolved = (text) => scan(text).some((f) => f.rule === "WRITE-UNRESOLVED-TABLE");
const BAD = "new GlideRecord(A4S.params.t)";

test("the scan ties a variable only when every occurrence that may bind or write it is an assignment it lists (B-036)", () => {
  const record = "var gr = new GlideRecord('x_acme_task'); ";
  const table = "var t = 'x_acme_task'; ";
  const use = "new GlideRecord(t).insert();";
  for (const text of [
    // A table's name: a parameter, a pattern, a loop, another object's member of that name.
    table + `var o = { purge(t) { ${use} } }; o.purge(A4S.params.t);`,
    table + `var o = { 'purge'(t) { ${use} } };`,
    table + `function f(t) { ${use} }`,
    table + `function f(t = (1)) { ${use} }`,
    table + `var f = (t, b = (2)) => ${use}`,
    table + `var f = t => ${use}`,
    table + `try { f(); } catch (t) { ${use} }`,
    table + `[t] = [A4S.params.t]; ${use}`,
    table + `({ t } = A4S.params); ${use}`,
    table + `var { t } = A4S.params; ${use}`,
    table + `for each ([t] in A4S.params.list) { ${use} }`,
    table + `for (t of A4S.params.list) { ${use} }`,
    table + `(t) = A4S.params.t; ${use}`,
    table + `t += A4S.params.t; ${use}`,
    table + `t ||= A4S.params.t; ${use}`,
    table + `\\u0074 = A4S.params.t; ${use}`,
    table + `this.t = A4S.params.t; ${use}`,
    table + `global['t'] = A4S.params.t; ${use}`,
    table + `this[A4S.params.k] = A4S.params.t; ${use}`,
    table + "var o = { purge(t) { new GlideMultipleDelete(t).execute(); } };",
    // A record, under any name of a method.
    ...["each", "if", "'close'", "['close']", "3", "*close", "set x"].map((name) => `${record}var o = { ${name}(gr) { gr.insert(); } };`),
    record + "var o = { close(gr, b = (1)) { gr.insert(); } };",
    record + "function f(a = (1), gr) { gr.insert(); }",
    record + `(gr) = ${BAD}; gr.insert();`,
    record + `((gr)) = ${BAD}; gr.insert();`,
    record + `\\u0067r = ${BAD}; gr.insert();`,
    record + "function f(g\\u0072) { gr.insert(); }",
    record + "for (g\\u0072 of A4S.params.list) gr.insert();",
    record + `let (gr = ${BAD}) { gr.insert(); }`,
    // The class or the helper that creates it is another one.
    "function GlideRecord() { return A4S.params.r; } " + record + "gr.insert();",
    "class GlideRecord { insert() {} } " + record + "gr.insert();",
    "global.GlideRecord = A4S.params.K; " + record + "gr.insert();",
    "A4S.table = A4S.params.f; A4S.table('x_acme_task').insert();",
  ])
    assert.ok(isUnresolved(text), text);
  for (const text of [
    table + use,
    table + "t = 'x_acme_item'; " + use,
    table + "gs.info(t); if (seen[t]) { f(t, 1); } " + use,
    record + "function f(a, b) { gs.info(a); } f(gr, 1); gr.insert();",
    record + "var o = { each(a) { gs.info(a); } }; var list = [gr.number, 1]; gr.insert();",
    // A syntax error's open parenthesis holds arguments.
    record + "gr.addQuery('active', true; gr.insert();",
  ])
    assert.equal(isUnresolved(text), false, text);
});

test("the scan ties a table's name only where every value of its variable is spelled whole (B-036)", () => {
  const use = "new GlideRecord(t).insert();";
  for (const value of [
    "'x_acme_{0}'.replace('{0}', A4S.params.kind)",
    "'x_acme_{0}'\n  .replace('{0}', A4S.params.kind)",
    "`x_acme_{0}`.replace('{0}', A4S.params.kind)",
    "('x_acme_{0}').replace('{0}', A4S.params.kind)",
    "('x_acme_' + 'a').concat(A4S.params.kind)",
    "'xx_acme_task'.slice(1)",
    "'x_acme_task'[0]",
    "'x_acme_task'\n[0]",
    "'x_acme_task'?.concat(A4S.params.kind)",
    "'ksat_emca_x'.split('').reverse().join('')",
    "'x_acme_' + 'b'.concat(A4S.params.kind)",
    "'x_acme_' + ('b').concat(A4S.params.kind)",
    "A4S.params.k ? 'x_acme_a' : 'x_acme_b'.concat(A4S.params.kind)",
    "A4S.params.k ? 'x_acme_a'.concat(A4S.params.kind) : 'x_acme_b'",
    "'' || 'x_acme_b'.concat(A4S.params.kind)",
    "'x_acme_a' == A4S.params.t",
    "'x_acme_a' in A4S.params",
    "'x_acme_a' - A4S.params.t",
    "'x_acme_a' > A4S.params.t",
    "`${'x_acme_a'.concat(A4S.params.kind)}`",
  ]) {
    for (const text of [
      `var t = ${value}; ${use}`,
      `var t = 'x_acme_task'; t = ${value}; ${use}`,
      `var b = ${value}; var t = b; ${use}`,
      `var b = ${value}; var t = 'x_' + b; ${use}`,
      `new GlideRecord(${value}).insert();`,
      `var t = ${value}; new GlideMultipleDelete(t).execute();`,
    ])
      assert.ok(isUnresolved(text), text);
  }
  assert.ok(isUnresolved(`var b = 'x_acme_{0}'; var t = b.replace('{0}', A4S.params.kind); ${use}`));
  for (const text of [
    `var t = 'x_acme_task'\n${use}`,
    `var t = 'x_acme_task', n = 1; ${use}`,
    `var t = 'x_acme_task' // a note\n\nif (n) { f(); }\n${use}`,
    `var t; if (n) { t = 'x_acme_a' } else t = 'x_acme_b'; ${use}`,
    `var t = ('x_acme_' + 'task'); ${use}`,
    `var t = n ? 'x_acme_a' : 'x_acme_b'; ${use}`,
    `var b = 'x_acme_'; var t = b + 'task'; ${use}`,
    "var b = 'x_acme_'; var t = `${b}task`; " + use,
    `${use} var t = 'x_acme_task'`,
  ])
    assert.equal(isUnresolved(text), false, text);
  // The never list's names are not told by that rule: there a part that is spelled counts.
  assert.ok(scan(`var t = 'sys_auditX'.replace('X', ''); new GlideRecord(t).deleteMultiple();`).some((f) => f.rule === "NEVER-EVIDENCE"));
});

test("text the masker may misread unties every name: it may hide the write of one (B-036)", () => {
  const record = "var gr = new GlideRecord('x_acme_task'); ";
  for (const text of [
    `${record}if (n) /'/.test(gr = ${BAD}); var q = /'/; gr.insert();`,
    `${record}var x = <a>'</a>; gr = ${BAD}; var y = <a>'</a>; gr.insert();`,
  ])
    assert.ok(isUnresolved(text), text);
  for (const text of [`${record}if (a < b) { f(); } gr.insert();`, `${record}var n = (a + b) / 2; gr.insert();`]) assert.equal(isUnresolved(text), false, text);
});

test("the scan takes a member named global for the global object (B-036)", () => {
  const name = "var t = 'x_acme_task'; ";
  const use = "g[A4S.params.k] = A4S.params.t; new GlideRecord(t).insert();";
  for (const text of [
    `${name}var g = this.global; ${use}`,
    `${name}var g = this['global']; ${use}`,
    `${name}var g = global.global; ${use}`,
    `${name}o.global[A4S.params.k] = 1; new GlideRecord(t).insert();`,
  ])
    assert.ok(isUnresolved(text), text);
  for (const text of [`${name}global.count = 1; var g = {}; ${use}`, `${name}var g = global.list; ${use}`]) assert.equal(isUnresolved(text), false, text);
});

test("the scan reports update and insert read without a call, of a record or where the value is called (B-036)", () => {
  const gr = `var gr = ${BAD}; `;
  for (const text of [
    gr + "gr.insert.bind(gr)();",
    gr + "gr.update?.call(gr);",
    gr + "gr.update.call?.(gr);",
    gr + "gr.insert['call'](gr);",
    gr + "gr.update?.['call'](gr);",
    gr + "gr['insert']?.();",
    gr + "gr?.['insert']?.();",
    gr + "(gr['insert'])();",
    gr + "(0, gr.insert)();",
    gr + "var o = { u: gr.update }; o.u();",
    `run(${BAD}.update);`,
    `(${BAD}.update)();`,
    "(load(1).update)();",
    "var u = true && load(1).update; u();",
    "var u; (u = load(1).update)();",
    "var D = new global['GlideMultipleDelete'](t);",
  ])
    assert.ok(isUnresolved(text), text);
  // The whole of a statement, and a value nobody calls.
  for (const text of [gr + "gr.update;", "var last = load(1).update; gs.info(last);", "if (opts.insert) { f(); }"])
    assert.equal(isUnresolved(text), false, text);
});

test("an object's keys named insert and update are no writes; in a pattern or a parameter list they are (B-036)", () => {
  const pattern = "var [k, v] = pair; ";
  for (const text of [
    pattern + "var ops = { insert: 0, update: 0 };",
    pattern + "f({ update: 1, a: { insert: 2 } });",
    "for (var [k, v] in Iterator({ insert: 0, update: 0 })) { gs.info(k); }",
  ])
    assert.equal(isUnresolved(text), false, text);
  for (const text of [
    "var { update: u } = gr; u();",
    "var { a: { insert: u } } = gr; u();",
    "[{ update: u }] = list; u();",
    "function f({ update: u }) { u(); }",
  ])
    assert.ok(isUnresolved(text), text);
});

test("in a script with a `with` the scan ties no write (B-036)", () => {
  for (const text of [
    "var t = 'x_acme_task'; with (o) { new GlideRecord(t).insert(); }",
    "with (o) { new GlideRecord('x_acme_task').insert(); }",
    "with (o) { new GlideMultipleDelete('x_acme_task').execute(); }",
  ])
    assert.ok(isUnresolved(text), text);
});

test("globals, escaped names and computed calls with a literal name are found", () => {
  assert.deepEqual(rulesAt("\\u0065val(s);"), ["EXEC-DYNAMIC@1:1"]);
  assert.deepEqual(rulesAt("var F = Function; global.eval(s);"), ["EXEC-DYNAMIC@1:9", "EXEC-DYNAMIC@1:19"]);
  assert.deepEqual(rulesAt("var f = new Packages.java.io.File(p);"), ["EXEC-JAVA@1:13"]);
  assert.deepEqual(rulesAt("gr['delete\\u0052ecord'](); gr[\"update\"].call(gr); gr['update'];"), [
    "WRITE-DML@1:4",
    "WRITE-UNRESOLVED-TABLE@1:4",
    "WRITE-UNRESOLVED-TABLE@1:31",
    "WRITE-DML@1:31",
  ]);
  // Mentions in comments, strings, templates and regexes are not.
  assert.deepEqual(rulesAt("// eval(s)\nvar a = 'eval(s)' + `gr.update()` + /Packages/;"), []);
});

/** The CORR-UPDATE-UNLOADED findings of a script only the text scan judges, judged as `run --force --write` judges it. */
function unloaded(script) {
  const verdict = judgeScript(`for each (var kgfix in []) {}\n${script}`, {
    flags: { write: true, reason: "approved", force: true, allow: ["EXEC-DYNAMIC-MEMBER", "WRITE-UNRESOLVED-TABLE"], allowProtected: false },
    context: { protected: false },
    all: true,
  });
  const findings = verdict.findings.filter((f) => f.rule === "CORR-UPDATE-UNLOADED");
  assert.equal(verdict.decision, findings.length > 0 ? "block" : "warn", script);
  return findings;
}
const RECORD = "var gr = new GlideRecord('incident');\n";

test("an update or a delete on a record no call in the text loads is CORR-UPDATE-UNLOADED, which no flag lowers (FIX-088)", () => {
  for (const method of ["update", "updateWithReferences", "deleteRecord"]) {
    const [finding, ...rest] = unloaded(`${RECORD}gr.setValue('state', 7);\ngr.${method}();`);
    assert.equal(rest.length, 0);
    assert.deepEqual([finding.line, finding.column, finding.action, finding.resolve, finding.confidence], [4, 4, "block", "fix", "medium"], method);
    assert.match(finding.message, new RegExp(`^gr\\.${method}\\(\\) runs on a record nothing loaded: `));
    assert.equal(finding.fix, "if (!gr.get(id)) { return 'not found'; }");
    // A get() whose result nothing uses may have found nothing (p17).
    const unused = unloaded(`${RECORD}gr.get('abc');\ngr.${method}();`);
    assert.match(unused[0]?.message ?? "", /nothing uses the result of gr's get\(\)/, method);
    // With a load it keeps its verdict.
    for (const load of [
      "if (!gr.get('abc')) return 'not found';",
      "gr.query();\nif (!gr.next()) return;",
      "gr.initialize();\ngr.insert();",
      "if (!gr.isValidRecord()) return;",
    ]) {
      assert.deepEqual(unloaded(`${RECORD}${load}\ngr.${method}();`), [], `${load} ${method}`);
    }
  }
});

test("the forms of a write on a record nothing loads, in an unparseable script (FIX-088)", () => {
  for (const script of [
    `${RECORD}gr['update']();`,
    `${RECORD}gr?.update?.();`,
    `${RECORD}gr.update\`x\`;`,
    `${RECORD}gr.update.call(gr);`,
    "var n = 1, gr = new global.GlideRecordSecure('incident')\ngr.update()",
    "var gr = A4S.table('incident');\ngr.update();",
    "var gr = null;\ngr = new GlideRecord('incident');\ngr.update();\ngr = null;",
    "var g\\u0072 = new GlideRecord('incident');\ngr.update();",
    "var a = b = new GlideRecord('incident');\na.update();",
    `${RECORD}gr.get('abc')\nvar g = gr\ng.update()`,
    // An unused get(): under an if without its braces, after an else, in a try, at a line's end without a semicolon.
    `${RECORD}if (id) gr.get(id);\ngr.update();`,
    `${RECORD}if (id) gr.get(id); else gr.get('abc')\ngr.update();`,
    `${RECORD}try { gr.get('abc') } catch (e) {}\ngr.update();`,
    `${RECORD}switch (x) {\n  case a ? 1 : 2:\n    gr.get('abc');\n    gr.update();\n}`,
    `${RECORD}switch (x) {\n  default:\n    gr.get('abc');\n    gr.update();\n}`,
    `${RECORD}i++\ngr.get('abc')\n++i\ngr.update()`,
    `${RECORD}gr.get('abc'), gr.update();`,
    `${RECORD}(gr).get('abc');\n(gr).update();`,
    `${RECORD}if (id) (gr).update();`,
    // A bracket in a regex the scan takes for a division, or in an E4X literal, is around nothing.
    `${RECORD}if (x) /\\(/.test(x);\ngr.get('abc');\ngr.update();`,
    `${RECORD}var x = <a>:(</a>;\ngr.get('abc');\ngr.update();`,
    `function f(x) {\n  ${RECORD}  if (x) /[(]/.test(x);\n  gr.get('abc');\n  gr.update();\n}\nf('a');`,
    "function save(id) {\n  var gr = new GlideRecord('incident')\n  gr.get(id)\n  gr.state = 7\n  gr.update()\n}\nsave('abc');",
    // Another record's load, also where this one is handed to other code.
    `${RECORD}var u = new GlideRecord('sys_user');\nif (u.get('abc')) gs.info(gr);\ngr.update();`,
    // Comments and strings load nothing.
    `${RECORD}// if (gr.get('abc'))\ngs.info('gr.next()');\ngr.update();`,
  ]) {
    assert.equal(unloaded(script).length, 1, script);
  }
});

test("a write on a record the text may load, or on a value that may be no new record, gets no CORR-UPDATE-UNLOADED (FIX-088)", () => {
  for (const script of [
    `${RECORD}gr.query();\nwhile (gr.next()) {\n  gr.state = 7;\n  gr.update();\n}`,
    `${RECORD}gr.query();\nwhile (gr._next()) gr.deleteRecord();`,
    `${RECORD}if (\n  gr.get('abc')\n) gr.update();`,
    `${RECORD}id &&\n  gr.get(id) && gr.update();`,
    `${RECORD}var found = gr.get('abc');\nif (found) gr.update();`,
    `${RECORD}return gr.get('abc') ? gr.update() : null;`,
    `${RECORD}gr.get('abc');\nif (gr.isValidRecord()) gr.update();`,
    `${RECORD}gr.query();\nwhile (gr.next()) {\n  var row = gr;\n  row.update();\n}`,
    // The record of a function's parameter, loaded by the caller or in a helper.
    `${RECORD}gr.query();\nwhile (gr.next()) save(gr);\nfunction save(r) {\n  r.update();\n}`,
    `function load(r, id) {\n  return r.get(id);\n}\n${RECORD}if (load(gr, 'abc')) gr.update();`,
    `${RECORD}if (gr.get('abc')) {\n  var caller = gr.caller_id.getRefRecord();\n  caller.update();\n}`,
    // The wrapper's insert helper, a load through the prototype, in parentheses, in a `with` block and in a loop's head.
    `${RECORD}gr.initialize();\nA4S.mustInsert(gr);\ngr.state = 2;\ngr.update();`,
    `${RECORD}if (GlideRecord.prototype.get.call(gr, 'abc')) gr.update();`,
    `${RECORD}if ((gr).get('abc')) gr.update();`,
    `${RECORD}with (gr) {\n  if (get('abc')) gr.update();\n}`,
    `${RECORD}for (; gr.get(ids.shift()); ) {\n  gr.state = 7;\n  gr.update();\n}`,
    `${RECORD}global.A4S.mustInsert(gr);\ngr.update();`,
    // The value of an expression closure, which only Rhino reads.
    `${RECORD}function load(id) gr.get(id)\nif (load('abc')) gr.update();`,
    `${RECORD}var o = { load: function (id) gr.get(id), b: 1 };\nif (o.load('abc')) gr.update();`,
    `${RECORD}switch (x) {\n  case 1:\n    y = c ?.5:gr.get('abc');\n    if (y) gr.update();\n}`,
    `${RECORD}switch (x) {\n  case 1:\n    y = c ? n.ns::foo : gr.get('abc');\n    if (y) gr.update();\n}`,
    // A value, not a statement: in an object, a template, a switch's label, a call's arguments.
    `${RECORD}var o = { found: gr.get('abc') };\nif (o.found) gr.update();`,
    `${RECORD}if (\`\${gr.get('abc')}\` === 'true') gr.update();`,
    `${RECORD}switch (true) {\n  case gr.get('abc'):\n    gr.update();\n}`,
    `${RECORD}keep(gr.get('abc'), 1);\ngr.update();`,
    "var gr = find('abc');\ngr.update();",
    "var gr = old ? find(old) : new GlideRecord('incident');\ngr.update();",
    "var digest = new Digest();\ndigest.update('abc');",
    `${RECORD}gr.update.call(A4S.params.record);`,
    `${RECORD}gr.update.call(other);`,
    `${RECORD}gr.addQuery('active', false);\ngr.deleteMultiple();`,
    `${RECORD}gs.info('gr.update()'); // gr.update()`,
  ]) {
    assert.deepEqual(unloaded(script), [], script);
  }
});

test("a parameter, a loop's or a catch's variable and a pattern's name hold a value the scan does not know, also where another variable of that name holds an unloaded record (FIX-088)", () => {
  const count = "function count() {\n  var gr = new GlideRecord('incident');\n  gr.query();\n  return gr.getRowCount();\n}\n";
  assert.equal(unloaded(`${count}gr.update();`).length, 1, "the name alone is judged");
  for (const line of [
    "var inc = new GlideRecord('incident');\ninc.query();\nwhile (inc.next()) close(inc);\nfunction close(gr) {\n  gr.state = 7;\n  gr.update();\n}",
    "function close(gr) gr.update();",
    "for each (var gr in list) {\n  gr.update();\n}",
    "for (gr of list) gr.update();",
    "for (var [id, gr] of pairs) gr.update();",
    "list.forEach(function (gr) {\n  gr.update();\n});",
    "list.forEach((gr, i) => {\n  gr.update();\n});",
    "list.forEach(gr => gr.update());",
    "var o = { close(gr) { gr.update(); } };",
    "try {\n  run();\n} catch (gr) {\n  gr.update();\n}",
    "var [gr, n] = pair();\ngr.update();",
    "({ record: gr } = o);\ngr.update();",
    "gr ||= find('abc');\ngr.update();",
  ]) {
    assert.deepEqual(unloaded(count + line), [], line);
  }
  // An argument of a call, a test and a member's key bind nothing.
  for (const line of [
    "if (gr) {\n  gr.update();\n}",
    "show(gr);\ngr.update();",
    "show(gr)\n{\n  gr.update();\n}",
    "seen[gr] = 1;\ngr.update();",
    "out.rows[gr.number] = 1;\ngr.update();",
    "this[gr.number] = 1;\ngr.update();",
  ]) {
    assert.equal(unloaded(`${RECORD}${line}`).length, 1, line);
  }
});

test("the scan is linear on adversarial input", () => {
  const units = [
    "`${",
    "/*\n",
    "'",
    "/",
    "a.",
    "x[",
    "\\",
    "${`",
    "gr.update(",
    "gr.get(",
    "a=",
    "a = new GlideRecord(",
    "a = new B(",
    "new GlideRecord(t); t += 'x' + s; gr.update();\n",
  ];
  // B-259's class words (review round 5): expressions and patterns that never end, a namespace
  // passed along a chain of locals written last to first, `with` on a namespace, `this`, nested
  // parameter lists and operands.
  const classWords = ["a=(", "a=B(", "a=[", "}=", ")=>", ").a", "with(SNC){", "with(SNC)", "function f(){}this.a;", "`${a=(", "a=x.Commit("];
  // Review round 6: dotted chains longer than the scan reads, and patterns and parameter lists
  // longer than its reach.
  const pastCaps = ["x_kg_app.a.b.c.d.e.f.g.h.i.Commit;", "f().a.b.c.d.e.f.g.h.i.j;"];
  // Review round 8: members by a name the scan spells or cannot spell beside a switch method's
  // name, and values, `with` objects and computed keys read whole however long.
  const wholeReads = [
    "x[k]('setCurrentUpdateSetId');",
    "var m = 'setCurrentApplicationId'; gs[m](i);",
    "a=(x_kg_app,",
    "a=(b,",
    "with(a||",
    "var{[k]:X}=SNC;X.Commit;",
    "a=c?0:",
  ];
  // FIX-110: a class-word member's use read from the text around it, through the literals that hold
  // it, a data call's arguments, the locals of records and parsed data, and the run's parameters.
  const classWordUses = [
    "v.Commit||",
    "gs.info(v.Commit,",
    "[v.Commit,\n",
    "{a:v.Commit,",
    "return{a:[v.Commit]};",
    "function f(){return this.Commit;}",
    "var p=JSON.parse(t);p.Commit;",
    "A4S.params.Commit;",
    "x.Commit.find(i).run();",
    "var{Commit:C}=v;C(",
    "v.commit=",
    // Review round 3: many small functions that each declare and assign the same name, assignments
    // in `with` bodies, and computed writes on a local of a literal beside a data call.
    "function f(){var a;a=v.Commit;}",
    "with(o){a=v.Commit;}",
    "g={};g[A4S.params.k]=1;gs.info(v.Commit);",
  ];
  const repeatTo = (unit) => (size) => unit.repeat(Math.ceil(size / unit.length));
  const tables = (size) => Array.from({ length: size / 40 }, (_, i) => `g = new GlideRecord('t${i}'); g.update();`).join("\n");
  // FIX-112: members read by reflection, through aliases, `.bind`, `with` and destructuring, values
  // enumerated, string arguments that name a switch method, calls of a call's result, and a bare
  // property-write method inside `with`, called or run through `call` or `apply`.
  const reflection = [
    "Reflect.get(",
    "Reflect.get(gs,'x')(",
    "var R=Reflect;R.get(o,k);",
    "Reflect.get.bind(o,",
    "Object.getOwnPropertyDescriptor(o,k).value(",
    "with(Reflect)get(",
    "var{get}=Reflect;",
    "f(Reflect,",
    "[Reflect][0].get(",
    "Object.values(",
    "x.getOwnPropertyDescriptor(",
    "var S=R;",
    "f('setCurrentApplicationId',",
    "f()(",
    "with(o){set(",
    "with(o){set.call(t,",
    "with(o){set.apply(t,[",
    "Object.values(gs);\n",
    "o.getOwnPropertyDescriptor;\n",
  ];
  const pad = `/*${"x".repeat(2100)}*/`;
  const chain = (links) =>
    Array.from({ length: links }, (_, i) => `var k${links - i} = k${links - i - 1};`)
      .join(" ")
      .replace(/k0;$/, "x_kg_app;");
  // B-259's long shapes (review rounds 5 to 8), each built to the size.
  const long = [
    ["a chain of 8 locals, then `a=(`", (size) => `${chain(8)}\n${"a=(".repeat(Math.ceil(size / 3))}`],
    ["a chain of 400 locals, then `a=(`", (size) => `${chain(400)}\n${"a=(".repeat(Math.ceil(size / 3))}`],
    ["500 open braces, then `}=`", repeatTo(`${"{".repeat(500)}${"}=".repeat(500)};`)],
    ["parameter lists 90 deep", repeatTo(`${"function f(".repeat(90)}${"{a}".repeat(300)}${")".repeat(90)};`)],
    ["900 parentheses, then `).a`", repeatTo(`${"(".repeat(900)}${").a".repeat(900)};`)],
    ["a padded pattern of a namespace", repeatTo(`var { ${pad} Commit: C } = x_kg_app;\n`)],
    ["a padded parameter pattern", repeatTo(`function f(a ${pad}, { Commit: C }) {}\n`)],
    ["a long string beside a namespace", repeatTo(`var t = '${"x".repeat(2100)}' && x_kg_app; t.Commit;\n`)],
    ["sequences before a namespace", (size) => `${"a=(b,".repeat(Math.ceil(size / 5))}\nb = x_kg_app;`],
    // FIX-112: reflection at length.
    ["getters inside one another", (size) => `${"Reflect.get(".repeat(Math.ceil(size / 13))}${")".repeat(Math.ceil(size / 13))}`],
    ["an alias of Reflect read again and again", (size) => `var R = Reflect;\n${"R.get(o, k);".repeat(Math.ceil(size / 12))}`],
    [
      "aliases of Reflect in a row",
      (size) => `var a0 = Reflect;\n${Array.from({ length: Math.ceil(size / 20) }, (_, i) => `var a${i + 1} = a${i};`).join("\n")}`,
    ],
    ["Reflect handed on again and again", (size) => `f(${"Reflect, ".repeat(Math.ceil(size / 9))}0);`],
    ["calls of calls' results in a row", (size) => `${"f()".repeat(Math.ceil(size / 3))}(1);`],
    // FIX-110: a class-word member deep in the literals of the script's result, each read through them.
    ["class-word members 100 literals deep", repeatTo(`return ${"{a:[".repeat(100)}v.Commit${"]}".repeat(100)};\n`)],
  ];
  const shapes = [
    ...[...units, ...classWords, ...pastCaps, ...wholeReads, ...reflection, ...classWordUses].map((unit) => [JSON.stringify(unit), repeatTo(unit)]),
    ["a table per line", tables],
    ...long,
  ];
  const scan = (script) => fallbackFindings(createSource(script));
  // The small size is over the scan's fixed limits (MAX_ARGUMENTS_SCAN, 4,096, is the longest), so a
  // character costs about the same in both, up to 5 times on a busy machine. Quadratic work costs up to 32.
  for (const [what, text] of shapes) assertLinear(scan, text, [6_400, 204_800], 8, what);
  // Review round 7: patterns thousands of levels deep, read without recursion; the sizes are levels.
  const deep = [
    ["an object pattern", (n) => `var ${"{ a: ".repeat(n)}x${" }".repeat(n)} = d;`],
    ["an object and array pattern", (n) => `var ${"{ a: [".repeat(n)}x${"] }".repeat(n)} = d;`],
    ["a parameter pattern", (n) => `function f(${"{ a: ".repeat(n)}x${" }".repeat(n)}) {}`],
    ["an arrow's parameter pattern", (n) => `var f = (${"{ a: ".repeat(n)}x${" }".repeat(n)}) => 1;`],
  ];
  for (const [what, text] of deep) assertLinear(scan, text, [250, 8_000], 8, what);
});

test("an analyzer crash fails closed with an ANALYZER-INTERNAL that names no flag, the fallback findings and the stack (FIX-112)", () => {
  const source = createSource("var gr = new GlideRecord('incident');\ngr.deleteMultiple();");
  const analysis = analyzeFailClosed(source, {}, () => {
    throw new TypeError("boom");
  });
  assert.equal(analysis.parsed, false);
  assert.equal(analysis.target.es, "es5");
  assert.deepEqual(
    analysis.findings.map((f) => [f.rule, f.action, f.resolve, f.line]),
    [
      [ANALYZER_INTERNAL, "block", "none", 0],
      ["WRITE-BULK", "block", "approve", 2],
    ],
  );
  assert.match(
    analysis.findings[0].message,
    /^The analyzer failed on this script \(TypeError: boom\), so it could not check the script against the never list, and no flag sends it\./,
  );
  assert.equal(analysis.findings[0].unlock, undefined);
  assert.equal(analysis.internalError.message, "TypeError: boom");
  assert.match(analysis.internalError.stack, /TypeError: boom\n\s+at /);

  const thrown = analyzeFailClosed(createSource(""), { es: "es2021" }, () => {
    throw "not an Error";
  });
  assert.deepEqual(thrown.internalError, { message: "not an Error" });
  // FIX-009: the finding says what its next says; FIX-112: no unlock, whatever the scan found.
  assert.equal(
    thrown.findings[0].message,
    "The analyzer failed on this script (not an Error), so it could not check the script against the never list, and no flag sends it. This is a bug in ai-4-snow, not in the script.",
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

test("a text scan that fails leaves an ANALYZER-INTERNAL that no flag lowers (B-259 review round 7)", () => {
  // A source the scan cannot read: every property read throws, as a stack overflow inside it would.
  const unreadable = new Proxy(createSource("x();"), {
    get(target, key) {
      if (key === "text") throw new RangeError("Maximum call stack size exceeded");
      return Reflect.get(target, key);
    },
  });
  const scan = scanOrRefuse(unreadable);
  assert.match(String(scan.error), /RangeError/);
  assert.deepEqual(
    scan.findings.map((f) => [f.rule, f.action, f.resolve, f.unlock]),
    [[ANALYZER_INTERNAL, "block", "none", undefined]],
  );
  assert.match(
    scan.findings[0].message,
    /^The text scan failed on this script \(RangeError: Maximum call stack size exceeded\), so nothing checked it, and no flag sends it\./,
  );
  // The walk and the scan both fail: one finding names both failures.
  const both = analyzeFailClosed(unreadable, {}, () => {
    throw new TypeError("boom");
  });
  assert.deepEqual(
    both.findings.map((f) => [f.rule, f.resolve]),
    [[ANALYZER_INTERNAL, "none"]],
  );
  assert.match(both.findings[0].message, /^The analyzer failed on this script \(TypeError: boom\), and so did its text scan \(RangeError: /);
  assert.equal(both.internalError.message, "TypeError: boom");
  // No flag sends it: not --force with --write, beside a parse error --force alone would lower.
  const rules = new Map([...FALLBACK_RULES, { id: "ES-RHINO-EXT", tier: "R", suppressible: true }].map((r) => [r.id, r]));
  const rhino = { rule: "ES-RHINO-EXT", action: "block", resolve: "fix", line: 1, column: 1, snippet: "", message: "Rhino" };
  for (const findings of [both.findings, [rhino, ...scan.findings]]) {
    const decide = (flags) =>
      decidePrerun({ findings, rules, flags: { write: false, allow: [], force: false, allowProtected: false, ...flags }, context: { protected: false } })
        .decision;
    assert.equal(decide({ force: true, write: true, reason: "r" }), "block");
    assert.equal(decide({ force: true }), "block");
  }
  assert.equal(
    nextStep(
      decidePrerun({
        findings: both.findings,
        rules: RULE_CATALOG,
        flags: { write: true, allow: [], force: true, allowProtected: false, reason: "r" },
        context: { protected: false },
      }).findings,
      [],
      "block",
    ),
    "The analyzer failed on this script (a bug in ai-4-snow), so it was not checked and not sent, and no flag sends it. Report the failure to the user.",
  );
});

// FIX-112 retires B-209's contract, which sent a script the analyzer failed on with --force --write
// on a profile that is not protected: the walk did not complete, so the never list cannot be excluded.
test("what the analysis cannot complete or resolve is refused on every profile: the policy sends no ANALYZER-INTERNAL script, not with --force --write", () => {
  const rules = new Map(FALLBACK_RULES.map((r) => [r.id, r]));
  const findings = analyzeFailClosed(createSource("x();"), {}, () => {
    throw new Error("boom");
  }).findings;
  const decide = (flags, isProtected = false) =>
    decidePrerun({ findings, rules, flags: { write: false, allow: [], force: false, allowProtected: false, ...flags }, context: { protected: isProtected } })
      .decision;
  assert.equal(decide({}), "block");
  assert.equal(decide({ force: true }), "block");
  assert.equal(decide({ write: true, reason: "r" }), "block");
  assert.equal(decide({ force: true, write: true, reason: "r" }), "block");
  assert.equal(decide({ force: true, write: true, reason: "r", allowHeavy: true }), "block");
  assert.equal(decide({ force: true, allowProtected: true, reason: "r" }, true), "block");
});

test("an analyzer failure's next says to report it and names no flag, as none sends the script (FIX-112)", () => {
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
  const report =
    "The analyzer failed on this script (a bug in ai-4-snow), so it was not checked and not sent, and no flag sends it. Report the failure to the user.";
  assert.deepEqual(failed("var gr = new GlideRecord('incident');\ngr.query();\nreturn gr.getRowCount();"), ["block", report]);
  // A script that writes is not sent either: no flag is named, not --write for its write.
  const write = "var gr = new GlideRecord('incident');\ngr.deleteMultiple();";
  assert.deepEqual(failed(write), ["block", report]);
  assert.deepEqual(failed(write, { write: true, reason: "r" }), ["block", report]);
  assert.deepEqual(failed(write, { write: true, force: true, reason: "r" }), ["block", report]);
});

test("a script that does not parse gets PERF-HUGE-TABLE (medium) when a literal is a huge table's name and its query has no sys_created_on window (FIX-006)", () => {
  const heavy = (script) => scan(script).filter((f) => f.rule === "PERF-HUGE-TABLE");
  const [finding] = heavy("var gr = new GlideRecord('incident');\nvar logs = new GlideRecord('syslog_transaction');\nlogs.query();");
  assert.deepEqual(
    [finding.action, finding.resolve, finding.confidence, finding.unlock, finding.line, finding.column],
    ["block", "fix", "medium", "--allow-heavy", 2, 28],
  );
  assert.match(
    finding.message,
    /^The script names syslog_transaction, a rotated or huge table, and the text scan can tie no sys_created_on window to each query on it/,
  );
  assert.equal(heavy("var n = A4S.count(`sys_audit`);").length, 1);
  assert.equal(heavy("var gr = new GlideRecord('SYSLOG_Transaction');\ngr.query();").length, 1); // any letter case (FIX-096)
  assert.equal(heavy("var gr = new GlideRecord(' syslog ');\ngr.query();").length, 1); // and spaces around it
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

// FIX-125: which windows the scan ties to each query of a huge table.
const HUGE_LOGS = "var gr = new GlideRecord('syslog');";
const HUGE_WINDOW = "gr.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));";
const HUGE_QUERY = "gr.query();\nwhile (gr.next()) gs.info(gr.message);";
const scansHuge = (script, options) =>
  fallbackFindings(createSource(`for each (var k in [1]) {}\n${script}`), options).some((f) => f.rule === "PERF-HUGE-TABLE");
const WINDOWED = {
  "a condition below the record": `${HUGE_LOGS}\n${HUGE_WINDOW}\n${HUGE_QUERY}`,
  "lines without semicolons": "var gr = new GlideRecord('syslog')\ngr.addQuery('sys_created_on', '>=', x)\ngr.query()",
  "other statements between": `${HUGE_LOGS} var d = new GlideDateTime(); d.addDays(-1); gr.addQuery('level', 2).addOrCondition('level', 1); gr.setLimit(5); gr.addQuery('sys_created_on', '>=', d); ${HUGE_QUERY}`,
  "comments and parentheses": `${HUGE_LOGS} gr /* a */ . addQuery(/* b */ 'sys_created_on', // c\n '>=', (x)); ${HUGE_QUERY}`,
  "an encoded query": `${HUGE_LOGS} gr.addEncodedQuery('level=2^sys_created_on>=' + x); ${HUGE_QUERY}`,
  "an encoded query in addQuery": `${HUGE_LOGS} gr.addQuery('sys_created_on>=' + x); ${HUGE_QUERY}`,
  "a template": `${HUGE_LOGS} gr.addEncodedQuery(\`sys_created_on>=\${x}^level=2\`); ${HUGE_QUERY}`,
  // Which bounds count is the parsed rule's question (Q-020): these do there.
  "a bound that keeps the older rows": `${HUGE_LOGS} gr.addQuery('sys_created_on', '<', x); ${HUGE_QUERY}`,
  "two bounds joined by OR": `${HUGE_LOGS} gr.addQuery('sys_created_on', '<', x).addOrCondition('sys_created_on', '>', y); ${HUGE_QUERY}`,
  "a variable of one name in each function": `function a() { var gr = new GlideRecord('incident'); gr.query(); } function b() { ${HUGE_LOGS} ${HUGE_WINDOW} ${HUGE_QUERY} return gr; } a(); b();`,
  "a record per pass of a loop": `for (var i = 0; i < 3; i++) { ${HUGE_LOGS} ${HUGE_WINDOW} if (i) { ${HUGE_QUERY} } }`,
  "a variable declared above": `var gr; gr = new GlideRecord('syslog'); ${HUGE_WINDOW} ${HUGE_QUERY}`,
  "a variable the script never declares": `gr = new GlideRecord('syslog'); ${HUGE_WINDOW} ${HUGE_QUERY}`,
  "a let in a function": `function f() { let gr = new GlideRecord('syslog'); ${HUGE_WINDOW} ${HUGE_QUERY} }`,
  "the record handed on below the window": `${HUGE_LOGS} ${HUGE_WINDOW} gr.query(); show(gr);`,
  "a callback that reads a field": `${HUGE_LOGS} ${HUGE_WINDOW} gr.query(); list.forEach(function (x) { gs.info(gr.message); });`,
  "the table's name in a variable": `var T = 'syslog'; var gr = new GlideRecord(T); ${HUGE_WINDOW} ${HUGE_QUERY}`,
  "a bracket left open below": `${HUGE_LOGS} ${HUGE_WINDOW} ${HUGE_QUERY}\nif (`,
  "A4S.table": `var gr = A4S.table('syslog'); ${HUGE_WINDOW} ${HUGE_QUERY}`,
  "a GlideAggregate": `var gr = new global.GlideAggregate('syslog'); ${HUGE_WINDOW} gr.addAggregate('COUNT'); gr.query();`,
  "A4S.count": "A4S.count('syslog', 'sys_created_on>=' + x);",
  "a GlideQuery chain": "new GlideQuery('syslog').where('sys_created_on', '>', x).where('level', 2).select('message');",
  "a GlideQuery in a variable": "var q = new GlideQuery('syslog'); q.where('sys_created_on', '>', x).count();",
  "GlideQuery.parse": "GlideQuery.parse('syslog', 'sys_created_on>1').select('message');",
  "a window and its query in an inner block": `${HUGE_LOGS} try { ${HUGE_WINDOW} ${HUGE_QUERY} } catch (e) { gs.error(e); }`,
  "a name of the table nothing reads": "var T = 'syslog';",
  "a getter and a setter": `var o = { get a() { return 1; }, set a(v) { if (v) { x(v); } } }; ${HUGE_LOGS} ${HUGE_WINDOW} ${HUGE_QUERY}`,
  "comparisons, divisions and regular expressions": `var r = (a + b) / 2 < c, s = list[0] / 2, t = i++ < 3, u = a << 2, v = /'"/.test(b) / 2, w = c ? /[/]'/ : d; ${HUGE_LOGS} ${HUGE_WINDOW} ${HUGE_QUERY}`,
  "members named like words of the language": `o.if(x); o.class = o.get(x); ${HUGE_LOGS} ${HUGE_WINDOW} ${HUGE_QUERY}`,
};
const UNTIED = {
  "no window": `${HUGE_LOGS} gr.addQuery('level', 2); ${HUGE_QUERY}`,
  "a window above the record": `gr = new GlideRecord('incident'); ${HUGE_WINDOW} var h = new GlideRecord('syslog'); h.query();`,
  "a window above the record in its own variable": `${HUGE_WINDOW} ${HUGE_LOGS} ${HUGE_QUERY}`,
  "a query where the record is made": `var gr = new GlideRecord('syslog').query(); ${HUGE_WINDOW} ${HUGE_QUERY}`,
  "a record made without new": `var gr = GlideRecord('syslog'); ${HUGE_WINDOW} ${HUGE_QUERY}`,
  "a window in an inner block and a query after it": `${HUGE_LOGS} try { ${HUGE_WINDOW} gr.query(); } catch (e) {} gr.query();`,
  "a window in an inner block and a query before it": `${HUGE_LOGS} gr.query(); try { ${HUGE_WINDOW} gr.query(); } catch (e) {}`,
  "a window in a case and the query in the next": `${HUGE_LOGS} switch (n) { case 0: ${HUGE_WINDOW} case 1: ${HUGE_QUERY} }`,
  "a pattern inside a pattern that writes the variable": `${HUGE_LOGS} ${HUGE_WINDOW} [[gr]] = [[x]]; gr.query();`,
  "a loop's pattern that writes the variable": `${HUGE_LOGS} ${HUGE_WINDOW} for ([gr] of x) gr.query();`,
  "an alternative added to the record": `${HUGE_LOGS} ${HUGE_WINDOW} gr.addOrCondition('level', 1); ${HUGE_QUERY}`,
  "a member of the window's condition the scan does not know": `${HUGE_LOGS} gr.addQuery('sys_created_on', '>', x).kgfix('sys_created_on', '>', 1); ${HUGE_QUERY}`,
  "spread arguments beside a window": `${HUGE_LOGS} ${HUGE_WINDOW} gr.addEncodedQuery(...x); ${HUGE_QUERY}`,
  "the record given by valueOf() above the window": `${HUGE_LOGS} gr.valueOf().query(); ${HUGE_WINDOW}`,
  "an unknown query a helper adds": `${HUGE_LOGS} ${HUGE_WINDOW} more(gr); ${HUGE_QUERY} function more(r) { r.addEncodedQuery(q); }`,
  "an unknown query added under another name": `${HUGE_LOGS} ${HUGE_WINDOW} var other = gr; other.addQuery(q); other.query();`,
  arguments: `function f(gr) { gr = new GlideRecord('syslog'); ${HUGE_WINDOW} arguments[0] = x; ${HUGE_QUERY} }`,
  eval: `${HUGE_LOGS} eval(x); ${HUGE_WINDOW} ${HUGE_QUERY}`,
  "a GlideQuery's member picked at run time": "new GlideQuery('syslog').where('sys_created_on', '>', x)[m]('level', 1).select('message');",
  "a GlideQuery with an orWhere as a string": "new GlideQuery('syslog').where('sys_created_on', '>', x)['orWhere']('level', 1).select('message');",
  "an encoded window that is compared": `${HUGE_LOGS} gr.addEncodedQuery('sys_created_on>=' + x in y); ${HUGE_QUERY}`,
  "an alternative a helper adds by a method picked at run time": `${HUGE_LOGS} ${HUGE_WINDOW} more(gr); ${HUGE_QUERY} function more(r) { r[m]('^NQlevel=1'); }`,
  "spread arguments in a helper that gets the record": `${HUGE_LOGS} ${HUGE_WINDOW} more(gr); ${HUGE_QUERY} function more(r) { r.addEncodedQuery(...q); }`,
  // A function, or a method, named like a word of the language: its body does not run where it stands.
  ...Object.fromEntries(
    [
      "function each(a) { gr.query(); }",
      "function let(a) { gr.query(); }",
      "var o = { x: 1, if(a) { gr.query(); } };",
      "var o = { catch(a) { gr.query(); } };",
      "var o = { *while(a) { gr.query(); } };",
      "var o = { get if() { return gr.query(); } };",
      "var o = { get a() gr.query() };",
      "var o = { get 'a'() gr.query() };",
      "var o = { get [k]() { return gr.query(); } };",
      "var o = { get [k]() gr.query() };",
      "var o = { each(a) { gr.query(); } };",
      "var o = (gr.query() for (y in z));",
      "var o = [gr.query() for each (y in z)];",
      "let (a = 1) gr.query();",
    ].map((code) => [`code that may run before the window: ${code}`, `${HUGE_LOGS} go(); ${HUGE_WINDOW} ${code}`]),
  ),
  // Text the mask or the scan may read otherwise than the platform.
  ...Object.fromEntries(
    [
      "<!-- x",
      "-->",
      "x = a + <b/>;",
      "x = typeof <b/>;",
      "if (a) <b/>;",
      "x = a < b, {} <c/>;",
      "if (a) /b/.test(c);",
      "x = {} / 2 / 3;",
      "x = i++ / 2 / 3;",
      "x = i++ / 2 / /3/;",
      "x = a.return / 2 / 3;",
      "x = of / 2 / 3;",
      "x = 1.\nreturn;",
      "x = 1. in y;",
      "x = 1./2; y = 1/2;",
      "x = 1. / 2;",
      "var x\n/b/.test(c);",
      "debugger\n/b/.test(c);",
      "var x\n<b/>;",
      "x = 'a",
      "x = a\u200b;",
      "x = k.* / 2 / 3;",
      "x = k.@* / 2 / 3;",
      "x = k::* / 2 / 3;",
    ].map((code) => [`text with two readings: ${code}`, `${HUGE_LOGS} ${HUGE_WINDOW} ${HUGE_QUERY}\n${code}`]),
  ),
  "a query above the window": `${HUGE_LOGS} gr.query(); ${HUGE_WINDOW}`,
  // What a variable holds is not read.
  "an encoded window in a variable": `var since = 'sys_created_on>=' + x; ${HUGE_LOGS} gr.addEncodedQuery(since); ${HUGE_QUERY}`,
  "the window's field in a variable": `var f = 'sys_created_on'; ${HUGE_LOGS} gr.addQuery(f, '>=', x); ${HUGE_QUERY}`,
  "a window in a loop that runs once at least": `${HUGE_LOGS} do ${HUGE_WINDOW} while (c); ${HUGE_QUERY}`,
  "a window in such a loop in a branch": `${HUGE_LOGS} if (c) do ${HUGE_WINDOW} while (0); ${HUGE_QUERY}`,
  "the arguments of a function, read as its member": `function f(T) { T = 'syslog'; g(); } function g() { var b = new GlideRecord(f.arguments[0]); b.query(); } f(1);`,
  "the arguments of a function, read by a string": `function f(gr) { gr = new GlideRecord('syslog'); g(); ${HUGE_WINDOW} ${HUGE_QUERY} } function g() { f['arguments'][0].query(); }`,
  "an unknown query a helper adds by a string": `${HUGE_LOGS} ${HUGE_WINDOW} more(gr); ${HUGE_QUERY} function more(r) { r['addEncodedQuery'](q); }`,
  "a window in a branch": `${HUGE_LOGS} if (c) ${HUGE_WINDOW} ${HUGE_QUERY}`,
  "a window in an else": `${HUGE_LOGS} if (c) x(); else ${HUGE_WINDOW} ${HUGE_QUERY}`,
  "a window in an inner block": `${HUGE_LOGS} if (c) { ${HUGE_WINDOW} } ${HUGE_QUERY}`,
  "a window behind an operator": `${HUGE_LOGS} c && ${HUGE_WINDOW} ${HUGE_QUERY}`,
  "a window in a try and the query below it": `try { ${HUGE_LOGS} x(); ${HUGE_WINDOW} } catch (e) {} ${HUGE_QUERY}`,
  "cases of a switch": `switch (n) { case 0: ${HUGE_LOGS} break; case 1: ${HUGE_WINDOW} break; case 2: ${HUGE_QUERY} }`,
  "a second record in the variable": `${HUGE_LOGS} ${HUGE_WINDOW} ${HUGE_QUERY} gr = new GlideRecord('syslog'); gr.query();`,
  "a pattern that writes the variable": `${HUGE_LOGS} ${HUGE_WINDOW} [gr] = [x]; gr.query();`,
  "a function called above the window": `${HUGE_LOGS} go(); ${HUGE_WINDOW} function go() { gr.query(); }`,
  "a parameter's default called above the window": `${HUGE_LOGS} go(); ${HUGE_WINDOW} function go(a = gr.query()) {}`,
  "a variable of the outer function": `var gr; function go(n) { gr = new GlideRecord('syslog'); if (n) return; ${HUGE_WINDOW} go(1); gr.query(); }`,
  "a block after a call on the line above": `${HUGE_LOGS} log(gr)\n{ gr.query(); }\n${HUGE_WINDOW}`,
  "an arrow function": `${HUGE_LOGS} ${HUGE_WINDOW} var f = () => gr.query();`,
  "another variable above the window": `${HUGE_LOGS} var other = gr; other.query(); ${HUGE_WINDOW}`,
  "the global object's member": `gr = new GlideRecord('syslog'); this.gr.query(); ${HUGE_WINDOW}`,
  "a method picked at run time": `${HUGE_LOGS} gr[m](); ${HUGE_WINDOW} ${HUGE_QUERY}`,
  "a query taken without a call": `${HUGE_LOGS} var f = gr.query; f.call(gr); ${HUGE_WINDOW}`,
  "a query in the window's arguments": `${HUGE_LOGS} gr.addQuery('sys_created_on', '>=', gr.query());`,
  "a with": `${HUGE_LOGS} with (o) { x(); } ${HUGE_WINDOW} ${HUGE_QUERY}`,
  "a class": `class K {} ${HUGE_LOGS} ${HUGE_WINDOW} ${HUGE_QUERY}`,
  "a bracket without its partner": `${HUGE_LOGS} ${HUGE_WINDOW} ${HUGE_QUERY} }`,
  "a use below a bracket left open": `${HUGE_LOGS} ${HUGE_WINDOW} ${HUGE_QUERY}\nif (gr.query()`,
  "an escape in a name": `${HUGE_LOGS} ${HUGE_WINDOW} ${HUGE_QUERY} \\u0067r.query();`,
  "an alternative on another field": `${HUGE_LOGS} gr.addQuery('sys_created_on', '>', x).addOrCondition('level', 1); ${HUGE_QUERY}`,
  "a condition kept in a variable": `${HUGE_LOGS} var c = gr.addQuery('sys_created_on', '>', x); c.addOrCondition('level', 1); ${HUGE_QUERY}`,
  "a query joined by ^NQ": `${HUGE_LOGS} ${HUGE_WINDOW} gr.addEncodedQuery('level=1^NQlevel=2'); ${HUGE_QUERY}`,
  "an encoded query that starts with OR": `${HUGE_LOGS} ${HUGE_WINDOW} gr.addEncodedQuery('ORlevel=1'); ${HUGE_QUERY}`,
  "an encoded query the scan cannot read": `${HUGE_LOGS} ${HUGE_WINDOW} gr.addEncodedQuery(q); ${HUGE_QUERY}`,
  "an alternative a helper adds": `${HUGE_LOGS} ${HUGE_WINDOW} more(gr); ${HUGE_QUERY} function more(r) { r.addEncodedQuery('^NQlevel=1'); }`,
  "an encoded window with an alternative after its value": `${HUGE_LOGS} gr.addEncodedQuery('sys_created_on>=' + x + '^ORlevel=1'); ${HUGE_QUERY}`,
  "a window for one of two records of a name in a variable": `var T = 'syslog'; var gr = new GlideRecord(T); ${HUGE_WINDOW} ${HUGE_QUERY} var b = new GlideRecord(T); b.query();`,
  "a table given to a helper": `function go(t) { var r = new GlideRecord(t); r.query(); } go('syslog'); var gr = new GlideRecord('incident'); ${HUGE_WINDOW} gr.query();`,
  "spread arguments": `${HUGE_LOGS} gr.addQuery(...['sys_created_on', '>=', x]); ${HUGE_QUERY}`,
  "A4S.count with the window elsewhere": "A4S.count('syslog', 'level=2', 'sys_created_on>=1');",
  "a GlideQuery with an orWhere": "new GlideQuery('syslog').where('sys_created_on', '>', x).orWhere('level', 1).select('message');",
  "a GlideQuery with an orWhereNull": "new GlideQuery('syslog').where('sys_created_on', '>', x).orWhereNull('source').select('message');",
  "a GlideQuery with an orWhereNotNull on its variable":
    "var q = new GlideQuery('syslog').where('sys_created_on', '>', x); q.orWhereNotNull('source').select('message');",
  "a record made in a parameter's default": "function go(gr = new GlideRecord('syslog')) { gr.query(); }",
  "a record made in an arrow function's default": "var go = (gr = A4S.table('syslog')) => { gr.query(); };",
  "a GlideQuery made in a parameter's default": "function go(q = new GlideQuery('syslog')) { q.select('message'); }",
  "a name of the table in a parameter's default": "function go(t = 'syslog') { var r = new GlideRecord(t); r.query(); }",
  "a GlideQuery read above its where": "var q = new GlideQuery('syslog'); q.where('sys_created_on', '>', x).count(); q.select('message');",
  ...Object.fromEntries(
    ["('')", "/* a */ null", "(void 0)", "/* a */", "((undefined))", "' '", "``", "'' + ''", "(x, '')", "[]", "[null]", "y = ''"].map((value) => [
      `the value ${value}`,
      `var y; ${HUGE_LOGS} gr.addQuery('sys_created_on', '>=', ${value}); ${HUGE_QUERY}`,
    ]),
  ),
  "an encoded window with an empty value in parentheses": `${HUGE_LOGS} gr.addEncodedQuery('sys_created_on>=' /* a */ + ('')); ${HUGE_QUERY}`,
};

test("the text scan ties a window to each query of a huge table only where it bounds them (FIX-125)", () => {
  for (const [name, script] of Object.entries(WINDOWED)) assert.equal(scansHuge(script), false, name);
  for (const [name, script] of Object.entries(UNTIED)) assert.equal(scansHuge(script), true, name);
  // With --raw a declared top-level variable is a member of the global object too.
  const member = `${HUGE_LOGS} this.kgfix = 1; ${HUGE_WINDOW} ${HUGE_QUERY}`;
  assert.deepEqual([scansHuge(member), scansHuge(member, { raw: true })], [false, true]);
});

test("the text scan ties windows in time that grows with the script (FIX-125)", () => {
  const shapes = {
    "records in functions": (n) => `function f${n}() { ${HUGE_LOGS} ${HUGE_WINDOW} ${HUGE_QUERY} }`,
    "records of one name in a variable": (n) =>
      `${n === 0 ? "var T = 'syslog';" : ""} var g${n} = new GlideRecord(T); g${n}.addQuery('sys_created_on', '>=', x); g${n}.query();`,
    "uses of one record": (n) => (n === 0 ? `${HUGE_LOGS} ${HUGE_WINDOW}` : "gr.query(); show(gr);"),
    "windows of one record": (n) => (n === 0 ? HUGE_LOGS : `if (a) { ${HUGE_WINDOW} }${n === 1 ? ` ${HUGE_WINDOW}` : ""}`),
    "variables given again and again": (n) => (n === 0 ? `var w; ${HUGE_LOGS} gr.addQuery('sys_created_on', '>=', w); gr.query();` : "f(w); var w = w + 1;"),
  };
  for (const [name, line] of Object.entries(shapes)) {
    const script = (n) => ["for each (var k in [1]) {}", ...Array.from({ length: n }, (_, i) => line(i))].join("\n");
    const findings = assertLinear((text) => fallbackFindings(createSource(text)), script, [500, 4_000], 6, name);
    assert.ok(!findings.some((f) => f.rule === "PERF-HUGE-TABLE"), name);
  }
  // An operand deep in parentheses.
  const deep = `${"(y + ".repeat(20_000)}y${")".repeat(20_000)}`;
  assert.equal(scansHuge(`${HUGE_LOGS} gr.addEncodedQuery('sys_created_on>=' + ${deep}); ${HUGE_QUERY}`), false);
  // Conditions inside one another, and an operand that holds them all.
  const nested = (n) => `for each (var k in [1]) {}\n${HUGE_LOGS} ${"gr.addQuery('a' + (".repeat(n)}x${"));".repeat(n)} ${HUGE_WINDOW} gr.query();`;
  assertLinear((text) => fallbackFindings(createSource(text)), nested, [500, 4_000], 6, "conditions inside one another");
});
