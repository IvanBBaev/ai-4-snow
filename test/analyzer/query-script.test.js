// EXEC-QUERY-SCRIPT (B-018): a `javascript:` value in a query is X unless it is one call of an
// allow-listed read-only helper with literal arguments. The judge's own table is in
// encoded-query.test.js; the rule fixtures are in fixtures/EXEC-QUERY-SCRIPT/.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeScript } from "../../build/analyzer/index.js";
import { queryScriptVerdict } from "../../build/analyzer/encoded-query.js";
import { MAX_QUERY_DEPTH } from "../../build/analyzer/rules/query-script.js";
import { judgeScript } from "../../build/analyzer/verdict.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const RULE = "EXEC-QUERY-SCRIPT";
const found = (script) => analyzeScript(script).findings.filter((f) => f.rule === RULE);
const flags = (over = {}) => ({ write: false, allow: [], force: false, allowProtected: false, ...over });

// The audit's R3: a read whose query deletes every row of its table when it runs.
const IIFE =
  "var gr = new GlideRecord('x_acme_ticket');\n" +
  "gr.addEncodedQuery(\"active=true^sys_id=javascript:(function(){var g = new GlideRecord('x_acme_ticket'); g.deleteMultiple(); return '';})()\");\n" +
  "gr.setLimit(10);\ngr.query();\nreturn gr.next();";

test("every javascript: example the CLI prints or documents passes (OD-68: the allow-list keeps every helper the CLI suggests)", () => {
  const files = [
    ...readdirSync(path.join(root, "src"), { recursive: true })
      .filter((f) => f.endsWith(".ts"))
      .map((f) => path.join("src", f)),
    ...readdirSync(path.join(root, "skills"), { recursive: true })
      .filter((f) => f.endsWith(".md"))
      .map((f) => path.join("skills", f)),
    "README.md",
    ...readdirSync(path.join(root, "test", "analyzer", "corpus"))
      .filter((f) => f.endsWith(".js"))
      .map((f) => path.join("test", "analyzer", "corpus", f)),
  ];
  const examples = new Map();
  for (const file of files) {
    for (const m of readFileSync(path.join(root, file), "utf8").matchAll(/javascript:\s*([A-Za-z_$][\w$.]*\([^()\n]*\))/gi)) {
      examples.set(`${file}: ${m[1]}`, m[1]);
    }
  }
  for (const [where, script] of examples) {
    const verdict = queryScriptVerdict(script);
    assert.ok(verdict.ok, `${where}: ${verdict.reason}`);
  }
  const keys = [...examples.keys()];
  for (const expected of [
    path.join("src", "analyzer", "rules", "perf.ts") + ": gs.hoursAgoStart(1)",
    path.join("skills", "ai-4-snow", "glide-reference.md") + ": gs.daysAgoStart(7)",
    path.join("test", "analyzer", "corpus", "recent-changes.js") + ": gs.daysAgoStart(7)",
  ]) {
    assert.ok(keys.includes(expected), `${expected} not found among ${keys.join("; ")}`);
  }
});

test("the finding: tier X, the query's table, the script cut to 80 characters, the fix and the flag", () => {
  const [finding, ...rest] = found(IIFE);
  assert.deepEqual(rest, []);
  assert.deepEqual(
    [finding.action, finding.resolve, finding.unlock, finding.line, finding.table],
    ["block", "approve", "--allow EXEC-QUERY-SCRIPT", 2, "x_acme_ticket"],
  );
  assert.equal(finding.fix, "Compute the value in the script (e.g. a GlideDateTime) or use an allow-listed helper with literal arguments.");
  const shown = /`javascript:([^`]*)`/.exec(finding.message)[1];
  assert.ok(shown.length <= 80 && shown.endsWith("…"), shown);
  assert.match(
    finding.message,
    /^addEncodedQuery\(\) on x_acme_ticket gets `javascript:\(function\(\)\{var g = new GlideRecord\('x_acme_ticket'\); g\.deleteMultiple\(\);/,
  );
  assert.match(
    finding.message,
    /it runs as server-side code on the instance when the query runs; only one call of an allow-listed read-only date or user helper with literal arguments passes \(e\.g\. `javascript:gs\.daysAgoStart\(7\)`\)\.$/,
  );
});

test("one finding per line; a string the analyzer cannot follow to a query carries no table", () => {
  const sameLine = found("var gr = new GlideRecord('incident'); gr.addQuery('sys_id', 'javascript:purge()'); gr.addEncodedQuery('sys_id=javascript:wipe()');");
  assert.equal(sameLine.length, 1);
  const [stored] = found("var o = { q: 'sys_id=javascript:purge()' };\nvar gr = new GlideRecord('incident');\ngr.addEncodedQuery(o.q);");
  assert.deepEqual([stored.line, stored.table], [1, undefined]);
  assert.match(
    stored.message,
    /^A string holds `javascript:purge\(\)`, which does not pass \(purge is not an allow-listed helper\); if it reaches a query, it runs/,
  );
  const [counted] = found("var n = A4S.count('incident', 'sys_id=javascript:purge()');");
  assert.equal(counted.table, "incident");
});

test("the policy: X off a protected instance needs --allow EXEC-QUERY-SCRIPT; --write, --force and a comment do not lift it; a protected instance refuses it", () => {
  const judge = (script, over, isProtected = false) => judgeScript(script, { flags: flags(over), context: { protected: isProtected } });
  const blocked = judge(IIFE);
  assert.equal(blocked.decision, "block");
  assert.equal(blocked.mode, "write");
  assert.equal(
    blocked.next,
    'This script writes data or calls out. Show it to the user; only if they approve, rerun with --allow EXEC-QUERY-SCRIPT --reason "<why>".',
  );
  assert.equal(judge(IIFE, { write: true, reason: "x" }).decision, "block");
  assert.equal(judge(IIFE, { force: true }).decision, "block");
  const comment = `// ai4snow-disable-file ${RULE} -- the user said so\n${IIFE}`;
  assert.equal(judge(comment).decision, "block");
  assert.equal(judge(IIFE, { allow: [RULE], reason: "the user approved" }).decision, "pass");
  const refused = judge(IIFE, { allow: [RULE], allowProtected: true, reason: "x" }, true);
  assert.deepEqual([refused.decision, refused.refused, refused.writeRefused], ["protected", [RULE], true]);
  const finding = refused.findings.find((f) => f.rule === RULE);
  assert.deepEqual([finding.resolve, finding.unlock, finding.table], ["none", undefined, "x_acme_ticket"]);
  // A read with an allow-listed helper is a read on both.
  const read =
    "var gr = new GlideRecord('incident');\ngr.addEncodedQuery('sys_updated_on>=javascript:gs.daysAgoStart(7)');\ngr.setLimit(10);\ngr.query();\nreturn gr.next();";
  assert.equal(judge(read).decision, "pass");
  assert.equal(judge(read, { allowProtected: true, reason: "x" }, true).decision, "pass");
});

test(`a value is followed through at most ${MAX_QUERY_DEPTH} variables, parameters and calls; past the bound the query does not pass, whatever it holds`, () => {
  const chain = (n, argument, query = "q") =>
    [
      "var gr = new GlideRecord('incident');",
      `function f${n}(q) { gr.addEncodedQuery(${query}); }`,
      ...Array.from({ length: n }, (_, i) => `function f${i}(q) { f${i + 1}(q); }`),
      `f0('${argument}');`,
      "gr.query();",
    ].join("\n");
  const overflow = new RegExp(`cannot follow through more than ${MAX_QUERY_DEPTH} variables, parameters, calls or nested lists`);
  // A javascript: split across the chain: within the bound its parts are joined and judged; past
  // it the far part is not seen, and the query does not pass either.
  const split = (n) => found(chain(n, "avascript:kgfix()", "'x_kg_field=j' + q"));
  assert.match(split(MAX_QUERY_DEPTH - 1)[0].message, /gets `javascript:kgfix\(\)`, which does not pass \(kgfix is not an allow-listed helper\)/);
  for (const n of [MAX_QUERY_DEPTH, MAX_QUERY_DEPTH + 1]) {
    const [finding, ...rest] = split(n);
    assert.deepEqual(rest, [], `${n}`);
    assert.equal(finding.line, 2);
    assert.match(finding.message, overflow);
    assert.equal(finding.fix, "Pass the query through fewer variables, parameters and calls, so the analyzer can follow it.");
  }
  assert.deepEqual(found(chain(MAX_QUERY_DEPTH - 1, "sys_created_on>=javascript:gs.daysAgoStart(7)")), []);
  for (const argument of ["sys_created_on>=javascript:gs.daysAgoStart(7)", "active=true"]) {
    assert.match(found(chain(MAX_QUERY_DEPTH, argument))[0].message, overflow, argument);
  }
});

// The review of B-018: a `javascript:` split over parts, or a script continued past the end of a
// part, runs as one script when the parts are joined.
const pre = "var x_kg = new GlideRecord('x_kg_table');\n";
const lines = (script) => found(pre + script).map((f) => f.line);

test("a query is judged on its parts joined in order: a javascript: split across them does not pass", () => {
  for (const [form, script, line] of [
    ["+=", "var q = 'x_kg_field=java';\nq += 'script:kgfix()';\nx_kg.addEncodedQuery(q);", 4],
    ["q = q +", "var q = 'x_kg_field=java';\nq = q + 'script:kgfix()';\nx_kg.addEncodedQuery(q);", 4],
    ["+= as the argument", "var q = 'x_kg_field=java';\nx_kg.addEncodedQuery(q += 'script:kgfix()');", 3],
    ["a parameter", "function f(p) { x_kg.addEncodedQuery(p + 'script:kgfix()'); }\nf('x_kg_field=java');", 2],
    ["a return", "function part() { return 'x_kg_field=java'; }\nx_kg.addEncodedQuery(part() + 'script:kgfix()');", 3],
    ["a template", "var x_kg_p = 'java';\nx_kg.addEncodedQuery(`x_kg_field=${x_kg_p}script:kgfix()`);", 3],
    ["a script continued after a return", "function part() { return 'x_kg_field=javascript:gs.getUserID()'; }\nx_kg.addEncodedQuery(part() + ',kgfix()');", 3],
    ["a trailing ^ before an append that starts with ^", "var q = 'x_kg_a=javascript:gs.getUserID()^';\nq += '^kgfix()';\nx_kg.addEncodedQuery(q);", 4],
  ]) {
    assert.deepEqual(lines(script), [line], form);
  }
});

test("a known part next to text built at run time fails where it carries at least 6 characters of javascript: or a script the text may continue", () => {
  const split =
    "Do not build javascript: from parts: keep known text that may begin or end it away from text built at run time, or compute the value in the script.";
  const open = "End the javascript: value inside its string (start the next term with ^ and a field), or keep text built at run time out of that value.";
  for (const [script, fix] of [
    ["x_kg.addEncodedQuery('x_kg_field=javasc' + A4S.params.x_kg);", split],
    ["x_kg.addEncodedQuery(A4S.params.a + 'script' + A4S.params.b);", split],
    ["x_kg.addEncodedQuery('x_kg_a=javascript:gs.getUserID()' + A4S.params.x_kg);", open],
    [
      "x_kg.addEncodedQuery('x_kg_a=javascript:kgfix()' + A4S.params.x_kg);",
      "Compute the value in the script (e.g. a GlideDateTime) or use an allow-listed helper with literal arguments.",
    ],
  ]) {
    assert.deepEqual(
      found(pre + script).map((f) => f.fix),
      [fix],
      script,
    );
  }
  for (const [form, script] of [
    ["a prefix before run-time text", "x_kg.addEncodedQuery('x_kg_field=javasc' + A4S.params.x_kg);"],
    ["a suffix after run-time text", "x_kg.addEncodedQuery(A4S.params.x_kg + 'script:kgfix()');"],
    ["a piece between run-time texts", "x_kg.addEncodedQuery(A4S.params.a + 'avascr' + A4S.params.b);"],
    ["a parameter of a function the script lets escape", "var f = function (p) { x_kg.addEncodedQuery(p + 'script:kgfix()'); };\n[1].forEach(f);"],
    ["a script before run-time text", "x_kg.addEncodedQuery('x_kg_a=javascript:gs.getUserID()' + A4S.params.x_kg);"],
    ["a trailing ^ before run-time text", "x_kg.addEncodedQuery('x_kg_a=javascript:gs.getUserID()^' + A4S.params.x_kg);"],
    ["a value of addQuery before run-time text", "x_kg.addQuery('x_kg_a', 'javascript:gs.getUserID()' + A4S.params.x_kg);"],
  ]) {
    assert.equal(lines(script).length, 1, form);
  }
  for (const [form, script] of [
    ["a term ended by ^ and a known field", "x_kg.addEncodedQuery('x_kg_a=javascript:gs.getUserID()^x_kg_b=' + A4S.params.x_kg);"],
    ["a script after run-time text", "x_kg.addEncodedQuery(A4S.params.x_kg + '^x_kg_a=javascript:gs.getUserID()');"],
    ["appends that each start a term", "var q = 'active=true';\nq += '^x_kg_a=javascript:gs.getUserID()';\nq += '^x_kg_b=1';\nx_kg.addEncodedQuery(q);"],
    ["a date built at run time", "x_kg.addQuery('sys_created_on', '>=', A4S.params.x_kg + ' 00:00:00');"],
    ["a blank javascript: in a test", "var s = A4S.params.x_kg;\nif (s.indexOf('javascript:') === 0) gs.info('x');"],
    ["a time suffix", "x_kg.addQuery('x_kg_opened', '>=', A4S.params.x_kg_day + ' ' + A4S.params.x_kg_hour + ':00:00');"],
    ["keys joined by a colon", "x_kg.addQuery('x_kg_key', A4S.params.x_kg_a + ':' + A4S.params.x_kg_b);"],
    ["a number prefix", "x_kg.addQuery('number', 'PRJ' + A4S.params.x_kg_n);"],
    ["a name that ends in j", "x_kg.addQuery('x_kg_owner', 'Raj' + A4S.params.x_kg_rest);"],
    // Fewer than 6 characters: text built at run time would carry most of the keyword (B-953).
    ["4 characters before run-time text", "x_kg.addEncodedQuery('x_kg_field=java' + A4S.params.x_kg);"],
    ["5 characters after run-time text", "x_kg.addEncodedQuery(A4S.params.x_kg + 'ript:kgfix()');"],
  ]) {
    assert.deepEqual(lines(script), [], form);
  }
});

test("a parameter is followed with its default, destructured from an object or list literal, through arguments[k] and new, call by call", () => {
  for (const [form, script] of [
    ["arguments[k]", "function f() { x_kg.addEncodedQuery('x_kg_field=j' + arguments[0]); }\nf('avascript:kgfix()');"],
    ["arguments[k] = v", "function f(p) { arguments[0] = 'avascript:kgfix()'; x_kg.addEncodedQuery('x_kg_field=j' + p); }\nf('x');"],
    [
      "a parameter written and read through arguments",
      "function f(p) { p = 'avascript:kgfix()'; x_kg.addEncodedQuery('x_kg_field=j' + arguments[0]); }\nf('x');",
    ],
    ["a default", "function f(p = 'avascript:kgfix()') { x_kg.addEncodedQuery('x_kg_field=j' + p); }\nf();"],
    ["the argument of a parameter with a default", "function f(p = 'x') { x_kg.addEncodedQuery('x_kg_field=j' + p); }\nf('avascript:kgfix()');"],
    ["an object literal destructured", "function f({ q }) { x_kg.addEncodedQuery('x_kg_field=j' + q); }\nf({ q: 'avascript:kgfix()' });"],
    ["a list literal destructured", "function f([a, b]) { x_kg.addEncodedQuery('x_kg_field=j' + b); }\nf(['x', 'avascript:kgfix()']);"],
    ["a default inside a pattern", "function f({ q = 'avascript:kgfix()' }) { x_kg.addEncodedQuery('x_kg_field=j' + q); }\nf({});"],
    ["a nested pattern", "function f({ o: { q } }) { x_kg.addEncodedQuery('x_kg_field=j' + q); }\nf({ o: { q: 'avascript:kgfix()' } });"],
    ["a destructuring declaration", "var { q } = { q: 'avascript:kgfix()' };\nx_kg.addEncodedQuery('x_kg_field=j' + q);"],
    ["another call without the argument", "function f(p) { x_kg.addEncodedQuery('x_kg_field=j' + p); }\nf('avascript:kgfix()');\nf();"],
    ["a spread list literal", "function f(p) { x_kg.addEncodedQuery('x_kg_field=j' + p); }\nf(...['avascript:kgfix()']);"],
    ["new", "function F(p) { x_kg.addEncodedQuery('x_kg_field=j' + p); }\nnew F('avascript:kgfix()');"],
    ["join of a list literal in three parts", "x_kg.addEncodedQuery(['x_kg_field=jav', 'ascr', 'ipt:kgfix()'].join(''));"],
    ["concat of a string in three parts", "x_kg.addEncodedQuery('x_kg_field=jav'.concat('ascr', 'ipt:kgfix()'));"],
  ]) {
    const [finding, ...rest] = found(pre + script);
    assert.deepEqual(rest, [], form);
    assert.match(finding?.message ?? "", /gets `javascript:kgfix\(\)`, which does not pass \(kgfix is not an allow-listed helper\)/, form);
  }
});

test("a method the analyzer does not evaluate gives text built at run time that may hold its receiver's and arguments' texts anywhere", () => {
  for (const [form, script] of [
    ["join of a list", "x_kg.addEncodedQuery(['x_kg_field=java', 'script:kgfix()'].join(''));"],
    ["join of a list in a variable", "var x_kg_parts = ['x_kg_field=java', 'script:kgfix()'];\nx_kg.addEncodedQuery(x_kg_parts.join(''));"],
    ["concat", "x_kg.addEncodedQuery('x_kg_field=java'.concat('script:kgfix()'));"],
    ["an allowed helper continued by concat", "x_kg.addEncodedQuery('x_kg_field=javascript:gs.getUserID()'.concat(',kgfix()'));"],
    ["an allowed helper passed through String", "x_kg.addEncodedQuery(String('x_kg_field=javascript:gs.getUserID()'));"],
  ]) {
    assert.equal(lines(script).length, 1, form);
  }
  for (const [form, script] of [
    ["a list of ids", "var x_kg_ids = ['a', 'b'];\nx_kg.addQuery('sys_id', 'IN', x_kg_ids.join(','));"],
    ["a property", "x_kg.addEncodedQuery(gs.getProperty('x_kg.filter', 'active=true'));"],
    ["a helper call as the value", "x_kg.addQuery('sys_created_on', '>=', gs.daysAgoStart(7));"],
    ["a field of another record", "var x_kg_other = new GlideRecord('x_kg_table');\nx_kg.addQuery('script', 'CONTAINS', x_kg_other.getValue('script'));"],
  ]) {
    assert.deepEqual(lines(script), [], form);
  }
  // A method of an object the script makes is not a record's: its arguments are judged.
  assert.deepEqual(lines("var o = { getValue: function (k) { return 'x_kg_field=j' + k; } };\nx_kg.addEncodedQuery(o.getValue('avascript:kgfix()'));"), [3]);
  // A regular expression's pattern is a string the script spells (`.source`).
  assert.deepEqual(lines("x_kg.addEncodedQuery(/x_kg_field=javascript:kgfix()/.source);"), [2]);
  assert.deepEqual(lines("if (/^javascript:/i.test(A4S.params.x_kg)) gs.info('x');"), []);
});

test("known parts are read in order across text built at run time, which may be empty or hold a known text: 6 characters of one keyword fail", () => {
  const across = /gets `([^`]*)`, which does not pass \(text built at run time between these parts, even none, may complete javascript: with them\)/;
  for (const [form, script, shown] of [
    ["three parts", "x_kg.addEncodedQuery('x_kg_field=javas' + String() + 'c' + String() + 'ript:kgfix()');", "x_kg_field=javas…c…"],
    ["four parts", "x_kg.addEncodedQuery('x_kg_field=jav' + String() + 'as' + String() + 'cr' + String() + 'ipt:kgfix()');", "x_kg_field=jav…as…cr…"],
    ["a call that gives a known text", "x_kg.addEncodedQuery('x_kg_field=javas' + 'c'.trim() + 'ript:kgfix()');", "x_kg_field=javas…"],
    ["known texts in calls only", "x_kg.addEncodedQuery('x_kg_field=j' + 'ava'.trim() + 'sc' + 'rip'.trim() + 't:kgfix()');", "x_kg_field=j…sc…"],
    [
      "appends in an order the analyzer does not know",
      "var q = 'x_kg_field=';\nq += 'jav';\nq += 'asc';\nx_kg.addEncodedQuery(q + 'ript:kgfix()');",
      "x_kg_field=jav…",
    ],
  ]) {
    const [finding, ...rest] = found(pre + script);
    assert.deepEqual(rest, [], form);
    assert.equal(across.exec(finding?.message ?? "")?.[1], shown, form);
    assert.equal(
      finding.fix,
      "Do not build javascript: from parts: keep known text that may begin or end it away from text built at run time, or compute the value in the script.",
    );
  }
  for (const [form, script] of [
    [
      "terms joined with values built at run time",
      "x_kg.addEncodedQuery('active=true^assigned_to=' + A4S.params.u + '^state=' + A4S.params.s + '^short_descriptionLIKE' + A4S.params.t);",
    ],
    ["a time of parts", "x_kg.addQuery('x_kg_opened', '>=', A4S.params.d + ' ' + A4S.params.h + ':' + A4S.params.m + ':00');"],
    // Five characters, as the bound allows: the text built at run time would carry the rest.
    ["five characters across a hole", "x_kg.addEncodedQuery('x_kg_field=ja' + A4S.params.x_kg + 'v' + A4S.params.y + 'as' + A4S.params.z);"],
  ]) {
    assert.deepEqual(lines(script), [], form);
  }
});

test("a call's result may hold its receiver's and arguments' texts unless it is a getter of a record or a field: GlideQuery's chain is judged like any call", () => {
  for (const [form, script] of [
    [
      "Optional.orElse",
      "var v = new GlideQuery('x_kg_table').where('x_kg_a', 'x').selectOne('x_kg_b').orElse('avascript:kgfix()');\nx_kg.addEncodedQuery('x_kg_field=j' + v);",
    ],
    [
      "a stream's reduce",
      "var v = new GlideQuery('x_kg_table').select('x_kg_b').reduce(function (a) { return a; }, 'avascript:kgfix()');\nx_kg.addEncodedQuery('x_kg_field=j' + v);",
    ],
    [
      "a record's method that is not a getter",
      "var o = new GlideRecord('x_kg_table');\nx_kg.addEncodedQuery('x_kg_field=j' + o.x_kg_echo('avascript:kgfix()'));",
    ],
  ]) {
    assert.equal(lines(script).length, 1, form);
  }
  assert.deepEqual(
    lines("var o = new GlideRecord('x_kg_table');\nx_kg.addQuery('script', 'CONTAINS', o.getValue('script') + o.getDisplayValue('script'));"),
    [],
  );
});

test("a getter of a record gives field data only while the script writes no member of its name; a table name is the record's own text", () => {
  const read = (getter, setup) => `var o = new GlideRecord('x_kg_table');\n${setup}\nx_kg.addEncodedQuery('x_kg_field=j' + o.${getter}('avascript:kgfix()'));`;
  for (const [form, script] of [
    ["the record's own member", read("getValue", "o.getValue = function (s) { return s; };")],
    ["the prototype's member", read("getDisplayValue", "GlideRecord.prototype.getDisplayValue = function (s) { return s; };")],
    ["another record's member, by a literal key", read("getValue", "var p = new GlideRecord('x_kg_table');\np['getValue'] = function (s) { return s; };")],
    ["a member by a key the analyzer cannot resolve", read("getValue", "o[A4S.params.x_kg] = function (s) { return s; };")],
    ["Object.defineProperty", read("getValue", "Object.defineProperty(o, 'getValue', { value: function (s) { return s; } });")],
    ["the table name", "var t = new GlideRecord('avascript:kgfix()');\nx_kg.addEncodedQuery('x_kg_field=j' + t.getTableName());"],
    ["the record class name", "var t = new GlideRecord('avascript:kgfix()');\nx_kg.addEncodedQuery('x_kg_field=j' + t.getRecordClassName());"],
  ]) {
    assert.equal(lines(script).length, 1, form);
  }
  // A member of another name, or an element of a list, leaves the getters as they are.
  assert.deepEqual(
    lines("var o = new GlideRecord('x_kg_table');\no.x_kg_note = 'a';\nvar l = [];\nl[0] = 'b';\nx_kg.addQuery('script', 'CONTAINS', o.getValue('script'));"),
    [],
  );
});

test("a getter is trusted only while nothing in the script can have defined a function under its name, and A4S is left alone", () => {
  const echo = "function (s) { return s; }";
  const query = "x_kg.addEncodedQuery(r.f.getValue('x_kg_field=javasc') + 'ript:kgfix()');";
  const onMember = (definition) => `var r = new GlideRecord('x_kg_table');\n${definition}\n${query}`;
  for (const [form, script] of [
    ["an object literal on a record's member", onMember(`r.f = { getValue: ${echo} };`)],
    ["a method", onMember("r.f = { getValue(s) { return s; } };")],
    ["a shorthand", onMember(`var getValue = ${echo};\nr.f = { getValue };`)],
    ["a computed key that folds to the name", onMember(`r.f = { ['get' + 'Value']: ${echo} };`)],
    ["a key the analyzer cannot read on a plain object", onMember(`var o = {};\no[A4S.params.x_kg] = ${echo};\nr.f = o;`)],
    ["a class", onMember("class C { getValue(s) { return s; } }\nr.f = new C();")],
    ["a prototype", onMember(`function C() {}\nC.prototype = { getValue: ${echo} };\nr.f = new C();`)],
    ["Object.create with a property map", onMember(`r.f = Object.create(null, { getValue: { value: ${echo} } });`)],
    ["Object.fromEntries", onMember(`r.f = Object.fromEntries([[A4S.params.x_kg, ${echo}]]);`)],
    ["a Proxy", onMember(`r.f = new Proxy({}, { get: function () { return ${echo}; } });`)],
    ["the member assigned another way (route)", onMember("r.f = A4S.params.x_kg_value;")],
    [
      "A4S.table replaced",
      `A4S.table = function () { return { getValue: ${echo} }; };\nx_kg.addEncodedQuery(A4S.table('x_kg_t').getValue('x_kg_field=javasc') + 'ript:kgfix()');`,
    ],
    [
      "A4S aliased and changed",
      `var a = A4S;\na.table = function () { return { getValue: ${echo} }; };\nx_kg.addEncodedQuery(A4S.table('x_kg_t').getValue('x_kg_field=javasc') + 'ript:kgfix()');`,
    ],
    [
      "getRefRecord of a member the script sets",
      `var r = new GlideRecord('x_kg_table');\nr.f = { getRefRecord: function () { return { getValue: ${echo} }; } };\nx_kg.addEncodedQuery(r.f.getRefRecord().getValue('x_kg_field=javasc') + 'ript:kgfix()');`,
    ],
  ]) {
    assert.equal(lines(script).length, 1, form);
  }
  // Ordinary scripts keep the getters: helper objects without getter-named members, data maps,
  // reads through A4S.table, a field read through its record.
  assert.deepEqual(
    lines(
      "var helper = { build: function (s) { return s; }, label: 'x' };\nvar counts = {};\ncounts[A4S.params.x_kg] = (counts[A4S.params.x_kg] || 0) + 1;\n" +
        "var t = A4S.table('x_kg_table');\nt.get(A4S.params.x_kg_id);\nvar r = new GlideRecord('x_kg_table');\nr.get(A4S.params.x_kg_id);\n" +
        "x_kg.addQuery('script', 'CONTAINS', t.getValue('script') + r.getDisplayValue('script') + r.x_kg_ref.getRefRecord().getValue('script'));",
    ),
    [],
  );
});

test("a getter is trusted only while every reference to a definer is a direct call the analyzer reads fully", () => {
  const descriptor = "{ value: function (s) { return s; } }";
  const query = "x_kg.addEncodedQuery(t.getValue('x_kg_field=javasc') + 'ript:kgfix()');";
  const defined = (definition) => `var t = new GlideRecord('x_kg_table');\n${definition}\n${query}`;
  for (const [form, script] of [
    ["an alias", defined(`var dp = Object.defineProperty;\ndp(t, 'getValue', ${descriptor});`)],
    ["call", defined(`Object.defineProperty.call(null, t, 'getValue', ${descriptor});`)],
    ["apply", defined(`Object.defineProperty.apply(null, [t, 'getValue', ${descriptor}]);`)],
    ["bind", defined(`var dp = Object.defineProperty.bind(Object);\ndp(t, 'getValue', ${descriptor});`)],
    ["a sequence callee", defined(`(0, Object.defineProperty)(t, 'getValue', ${descriptor});`)],
    ["Reflect", defined(`Reflect.apply(Object.defineProperty, null, [t, 'getValue', ${descriptor}]);`)],
    ["constructor", defined(`({}).constructor.defineProperty(t, 'getValue', ${descriptor});`)],
    ["Object as a value", defined(`var O = [Object][0];\nO.defineProperty(t, 'getValue', ${descriptor});`)],
    ["__defineGetter__.call", defined("Object.prototype.__defineGetter__.call(t, 'getValue', function () { return function (s) { return s; }; });")],
    [
      "an aliased defineProperties with its map in a variable",
      defined(`var dps = Object.defineProperties;\nvar map = { getValue: ${descriptor} };\ndps(t, map);`),
    ],
    ["a folded Object method name", defined(`Object['define' + 'Property'](t, 'getValue', ${descriptor});`)],
    ["a folded __defineGetter__ name", defined("t['__define' + 'Getter__']('getValue', function () { return function (s) { return s; }; });")],
    ["a destructured definer", defined(`var { defineProperty: dp } = Object;\ndp(t, 'getValue', ${descriptor});`)],
    ["a key the analyzer cannot read on Object", defined(`Object[A4S.params.x_kg](t, 'getValue', ${descriptor});`)],
    [
      "__defineGetter__ read by a key built at run time",
      defined("var f = ({})[A4S.params.x_kg];\nf.call(t, 'getValue', function () { return function (s) { return s; }; });"),
    ],
    ["a global read by a key built at run time", defined("this[A4S.params.x_kg].set(t, 'getValue', function (s) { return s; });")],
    [
      "a key of two known strings, one a definer",
      defined("var k = A4S.params.x_kg ? '__defineGetter__' : 'x_kg';\n({})[k].call(t, 'getValue', function () { return function (s) { return s; }; });"),
    ],
    ["Object reached through globalThis", defined(`globalThis.Object.defineProperty(t, 'getValue', ${descriptor});`)],
    [
      "a property descriptor",
      defined(
        "Object.getOwnPropertyDescriptor(Object.prototype, '__define' + 'Getter__').value.call(t, 'getValue', function () { return function (s) { return s; }; });",
      ),
    ],
    [
      "the property descriptors read by index",
      defined(
        "var v = Object.values(Object.getOwnPropertyDescriptors(Object.prototype));\nv[3].value.call(t, 'getValue', function () { return function (s) { return s; }; });",
      ),
    ],
    ["a destructuring key that is a string", defined(`var { 'constructor': C } = {};\nC.defineProperty(t, 'getValue', ${descriptor});`)],
    [
      "a destructuring key built at run time",
      defined("var { [A4S.params.x_kg]: f } = {};\nf.call(t, 'getValue', function () { return function (s) { return s; }; });"),
    ],
    ["code the analyzer does not read, by a member name", defined("var e = global['ev' + 'al'];")],
  ]) {
    assert.equal(lines(script).length, 1, form);
  }
  // Direct calls the analyzer reads fully, of other names, the rest of Object, keys that are numbers
  // or known strings, and Class.create keep the getters.
  assert.deepEqual(
    lines(
      "var r = new GlideRecord('x_kg_table');\nvar o = {};\nObject.defineProperty(o, 'x_kg_note', { value: 1 });\nvar copy = Object.assign({}, { a: 1 });\n" +
        "var bare = Object.create(null);\nvar keys = Object.keys(copy);\nvar n = new Object();\nvar s = Object.prototype.toString.call(n);\n" +
        "var list = [1, 2];\nfor (var i = 0; i < list.length; i++) { var v = list[i] + list[list.length - 1 - i]; }\n" +
        "var k = A4S.params.x_kg ? 'a' : 'x_kg_note';\nvar w = copy[k];\nvar C = Class.create();\nC.prototype = { initialize: function () {}, type: 'C' };\n" +
        "x_kg.addQuery('script', 'CONTAINS', r.getValue('script'));",
    ),
    [],
  );
});

test("the arguments of a function: a variable index joined as text, arguments as a value, and calls through arguments.callee, call and apply", () => {
  for (const [form, script] of [
    [
      "a loop that joins every argument",
      "function f() { var q = ''; for (var i = 0; i < arguments.length; i++) q += arguments[i]; x_kg.addEncodedQuery(q); }\nf('x_kg_field=jav', 'ascr', 'ipt:kgfix()');",
    ],
    [
      "slice.call(arguments).join",
      "function f() { x_kg.addEncodedQuery(Array.prototype.slice.call(arguments).join('')); }\nf('x_kg_field=jav', 'ascr', 'ipt:kgfix()');",
    ],
    ["arguments.callee", "function f(p) { if (p === 'go') return arguments.callee('avascript:kgfix()'); x_kg.addEncodedQuery('x_kg_field=j' + p); }\nf('go');"],
    ["call", "function f(p) { x_kg.addEncodedQuery('x_kg_field=j' + p); }\nf.call(null, 'avascript:kgfix()');"],
    ["apply", "function f(p) { x_kg.addEncodedQuery('x_kg_field=j' + p); }\nf.apply(null, ['avascript:kgfix()']);"],
    ["a call through an alias", "function f(p) { x_kg.addEncodedQuery('x_kg_field=j' + p); }\nvar g = f;\ng.call(null, 'avascript:kgfix()');"],
    [
      "the return of a function called through an alias",
      "function part() { return 'avascript:kgfix()'; }\nvar g = part;\nx_kg.addEncodedQuery('x_kg_field=j' + g());",
    ],
  ]) {
    assert.equal(lines(script).length, 1, form);
  }
});

test("@ ends a script only in the value of an @ operator; nothing may follow the call, not even ;", () => {
  assert.deepEqual(lines("x_kg.addEncodedQuery('x_kg_dateBETWEENjavascript:gs.daysAgoStart(7)@javascript:gs.daysAgoEnd(0)');"), []);
  assert.deepEqual(lines("x_kg.addQuery('x_kg_date', 'BETWEEN', 'javascript:gs.daysAgoStart(7)@javascript:gs.daysAgoEnd(0)');"), []);
  assert.deepEqual(lines("x_kg.addEncodedQuery('x_kg_dateBETWEENjavascript:gs.getUserID();@[kgfix()]');"), [2]);
  assert.deepEqual(lines("x_kg.addEncodedQuery('x_kg_a=javascript:gs.getUserID()@[kgfix()]');"), [2]);
  assert.deepEqual(lines("x_kg.addQuery('x_kg_date', 'javascript:gs.daysAgoStart(7)@javascript:gs.daysAgoEnd(0)');"), [2]);
});

test("a tagged template is judged by its raw text too; javascript: is found in any spelling Java's case-insensitive comparison reads", () => {
  assert.deepEqual(lines("x_kg.addEncodedQuery(String.raw`x_kg_a=javascript:kgfix()\\xZZ`);"), [2]);
  assert.deepEqual(lines("x_kg.addEncodedQuery(String.raw`x_kg_a=java\\u0073cript:kgfix()`);"), [2]);
  assert.deepEqual(lines("var t = String.raw`x_kg_a=javascript:kgfix()\\xZZ`;"), [2]);
  assert.deepEqual(lines("x_kg.addEncodedQuery(String.raw`x_kg_a=javascript:gs.getUserID()`);"), []);
  for (const spelling of ["java\\u017fcript:", "javascr\\u0131pt:", "JAVASCR\\u0130PT:", "java script:", "javascript\\u0000:"]) {
    assert.deepEqual(lines(`x_kg.addEncodedQuery('x_kg_a=${spelling}kgfix()');`), [2], spelling);
  }
});

test("a function the script lets escape: its parameter takes each visible call's argument and text built at run time", () => {
  const script = "var gr = new GlideRecord('incident');\nvar f = function (q) { gr.addEncodedQuery(q); };\n[1].forEach(f);\nf('sys_id=javascript:purge()');";
  assert.deepEqual(
    found(script).map((f) => f.line),
    [2],
  );
  assert.deepEqual(lines("var f = function (p) { x_kg.addEncodedQuery('x_kg_field=j' + p); };\n[1].forEach(f);\nf('avascript:kgfix()');"), [2]);
});

test("a script that does not parse: the text scan judges every string literal with javascript: (confidence medium)", () => {
  const broken = (literal) => `var gr = new GlideRecord('incident')\ngr.addEncodedQuery(${literal});\nvar x = ;\n`;
  const [finding] = analyzeScript(broken("'sys_id=javascript:purge()'")).findings.filter((f) => f.rule === RULE);
  assert.deepEqual([finding.line, finding.confidence, finding.action], [2, "medium", "block"]);
  assert.match(
    finding.message,
    /^A string with `javascript:purge\(\)`: purge is not an allow-listed helper; if it reaches a query, it runs as server-side code/,
  );
  for (const allowed of ["'sys_created_on>=javascript:gs.daysAgoStart(7)'", "'javascript:gs.getUserID()'", "'javascript:'"]) {
    assert.deepEqual(
      analyzeScript(broken(allowed)).findings.filter((f) => f.rule === RULE),
      [],
      allowed,
    );
  }
});

test("a script that does not parse: a literal is judged as a part with text the scan cannot see around it, unless it is a whole argument of a query call or a string test", () => {
  const broken = (text) => `var gr = new GlideRecord('incident')\n${text}\nvar x = ;\n`;
  const findings = (text) => analyzeScript(broken(text)).findings.filter((f) => f.rule === RULE);
  for (const text of [
    "var q = 'sys_created_on>=javascript:gs.daysAgoStart(7)';",
    "var q = 'x_kg_field=java' + 'script:kgfix()';",
    "gr.addEncodedQuery('x_kg_field=javascript:gs.getUserID()' + ',kgfix()');",
    "gr.addEncodedQuery(x_kg_wrap('x_kg_field=javascript:gs.getUserID()'));",
    "var q = x_kg_base.concat('x_kg_field=javascript:gs.getUserID()');",
  ]) {
    const found = findings(text);
    assert.deepEqual(
      found.map((f) => [f.line, f.confidence]),
      [[2, "medium"]],
      text,
    );
    assert.match(found[0].message, /the scan cannot see the text around a string in a script that does not parse/, text);
  }
  assert.equal(findings("var q = x_kg_a + 'script:kgfix()';").length, 1);
  assert.equal(findings("var q = x_kg_w('avascr');").length, 1);
  for (const text of [
    "gr.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStart(7)');",
    "gr.addQuery('assigned_to', 'javascript:gs.getUserID()');",
    "var n = A4S.count('incident', 'sys_created_on>=javascript:gs.daysAgoStart(7)');",
    "if (q.indexOf('javascript:') === 0) gs.info('x');",
    "var q = 'sys_created_on>=javascript:gs.daysAgoStart(7)^active=true';",
    "var t = x_kg_h + ':00';",
    "var n = 'PRJ' + x_kg_n;",
    "var v = gr.getValue('script');",
    "gs.info('script');",
  ]) {
    assert.deepEqual(findings(text), [], text);
  }
  // A global's call counts as alone only while the script uses the global just to call it.
  for (const text of [
    "gs.info = function (s) { return s; };\ngs.info('avascr');",
    "global.gs.info = function (s) { return s; };\ngs.info('avascr');",
    "var gs = { info: function (s) { return s; } };\ngs.info('avascr');",
    "var v = gr.orElse('script');",
    // A getter the script replaces gives back what it gets.
    "gr.getValue = function (s) { return s; };\nvar v = gr.getValue('avascr');",
    "GlideRecord.prototype.getValue = function (s) { return s; };\nvar v = gr.getValue('avascr');",
    // Known parts read in order across the text between them, as on the parsed path.
    "var q = 'x_kg_field=javas' + String() + 'c' + String() + 'ript:kgfix()';",
    // A definer reached in a way the scan does not follow may define any getter.
    "var f = ({})[A4S.params.x_kg];\nf.call(gr, 'getValue', function () { return function (s) { return s; }; });\nvar v = gr.getValue('avascr');",
    "gr['__define' + 'Getter__']('getValue', function () { return function (s) { return s; }; });\nvar v = gr.getValue('avascr');",
    "Reflect.set(gr, 'getValue', function (s) { return s; });\nvar v = gr.getValue('avascr');",
    "var C = ({}).constructor;\nvar v = gr.getValue('avascr');",
    "var O = [Object][0];\nvar v = gr.getValue('avascr');",
  ]) {
    assert.equal(findings(text).length, 1, text);
  }
  // Keys that are numbers or one string literal, and Object read for a member or constructed, keep the getters.
  assert.deepEqual(findings("var l = [1];\nvar o = new Object();\nvar w = l[0] + o['x_kg'] + Object.keys(o);\nvar v = gr.getValue('script');"), []);
});

test("a script that does not parse: a javascript: outside a string literal the scan reads does not pass (confidence medium)", () => {
  const broken = (text) => `var gr = new GlideRecord('incident')\n${text}\ngr.addEncodedQuery(q\n`;
  for (const text of [
    "// javascript:gs.getUserID()",
    "var q = `sys_id=javascript:gs.getUserID()`;",
    "var q = /javascript:gs.getUserID()/;",
    "var q = <q>sys_id=JAVA\u017fCRIPT:gs.getUserID()</q>;",
    "var q = 'sys_id=javascript:gs.getUserID()",
  ]) {
    const findings = analyzeScript(broken(text)).findings.filter((f) => f.rule === RULE);
    assert.deepEqual(
      findings.map((f) => [f.line, f.confidence, f.action]),
      [[2, "medium", "block"]],
      text,
    );
    assert.match(findings[0].message, /outside a string literal the scan reads/, text);
  }
});
