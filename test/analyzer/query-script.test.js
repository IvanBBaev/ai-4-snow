// EXEC-QUERY-SCRIPT (B-018): a `javascript:` value in a query is X unless it is one call of an
// allow-listed read-only helper with literal arguments. The judge's own table is in
// encoded-query.test.js; the rule fixtures are in fixtures/EXEC-QUERY-SCRIPT/.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeScript } from "../../build/analyzer/index.js";
import { queryBodies, queryScriptVerdict } from "../../build/analyzer/encoded-query.js";
import { MAX_QUERY_BODIES, MAX_QUERY_BODY_TEXT, QUERY_BODY_FIX, QUERY_SCAN_FIX, QUERY_UNFOLLOWED_FIX } from "../../build/analyzer/query-body.js";
import { MAX_QUERY_DEPTH } from "../../build/analyzer/rules/query-script.js";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { NEVER_LIST } from "../../build/never/index.js";
import { assertLinear } from "../support/timing.mjs";
import { approvalsFor } from "../support/approve.mjs";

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
    ["block", "approve", "--allow EXEC-QUERY-SCRIPT:x_acme_ticket", 2, "x_acme_ticket"],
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
  // An object handed to other code: its member is not followed to the query (an unchanged one is, FIX-156).
  const [stored] = found("var o = { q: 'sys_id=javascript:purge()' };\nvar gr = new GlideRecord('incident');\nkeep(o);\ngr.addEncodedQuery(o.q);");
  assert.deepEqual([stored.line, stored.table], [1, undefined]);
  assert.match(
    stored.message,
    /^A string holds `javascript:purge\(\)`, which does not pass \(purge is not an allow-listed helper\); if it reaches a query, it runs/,
  );
  const [counted] = found("var n = A4S.count('incident', 'sys_id=javascript:purge()');");
  assert.equal(counted.table, "incident");
});

test("the policy: X off a protected instance needs --allow EXEC-QUERY-SCRIPT:<table>; --write, --force and a comment do not lift it; a protected instance refuses it", () => {
  const judge = (script, over, isProtected = false) => judgeScript(script, { flags: flags(over), context: { protected: isProtected } });
  const blocked = judge(IIFE);
  assert.equal(blocked.decision, "block");
  assert.equal(blocked.mode, "write");
  assert.equal(
    blocked.next,
    'This script writes data or calls out. Show it to the user; only if they approve, rerun with --write --allow EXEC-QUERY-SCRIPT:x_acme_ticket --allow WRITE-UNFILTERED-BULK:x_acme_ticket --reason "<why>".',
  );
  assert.equal(judge(IIFE, { write: true, reason: "x" }).decision, "block");
  assert.equal(judge(IIFE, { force: true }).decision, "block");
  const comment = `// ai4snow-disable-file ${RULE} -- the user said so\n${IIFE}`;
  assert.equal(judge(comment).decision, "block");
  // FIX-266: the query's script is allowed by its own rule, the write in it by --write and the write's own --allow.
  const BULK = "WRITE-UNFILTERED-BULK:x_acme_ticket";
  const reason = "the user approved";
  assert.notEqual(judge(IIFE, { write: true, allow: [`${RULE}:x_acme_ticket`, BULK], reason }).decision, "block");
  assert.equal(judge(IIFE, { allow: [`${RULE}:x_acme_ticket`], reason }).decision, "block");
  assert.equal(judge(IIFE, { allow: [`${RULE}:x_acme_ticket`, BULK], reason }).decision, "block");
  assert.equal(judge(IIFE, { write: true, allow: [`${RULE}:x_acme_ticket`], reason }).decision, "block");
  for (const entry of [RULE, `${RULE}:x_acme_other`]) assert.equal(judge(IIFE, { write: true, allow: [entry, BULK], reason }).decision, "block", entry);
  const refused = judge(IIFE, { allow: [`${RULE}:x_acme_ticket`], allowProtected: true, reason: "x" }, true);
  assert.deepEqual(
    [refused.decision, [...refused.refused].sort(), refused.writeRefused],
    ["protected", [RULE, "WRITE-BULK", "WRITE-UNFILTERED-BULK", "WRITE-UPDATESET"], true],
  );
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
/** Each finding's line and table: one without a table needs its own approval (B-260). */
const places = (script) => found(pre + script).map((f) => [f.line, f.table]);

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
  // The object may go elsewhere: the query's finding does not stand for that use.
  assert.deepEqual(places("var { q } = { q: 'avascript:kgfix()' };\nx_kg.addEncodedQuery('x_kg_field=j' + q);"), [
    [3, "x_kg_table"],
    [2, undefined],
  ]);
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
  assert.deepEqual(places("var o = { getValue: function (k) { return 'x_kg_field=j' + k; } };\nx_kg.addEncodedQuery(o.getValue('avascript:kgfix()'));"), [
    [3, "x_kg_table"],
    [2, undefined],
  ]);
  // A regular expression's pattern is a string the script spells (`.source`).
  assert.deepEqual(lines("x_kg.addEncodedQuery(/x_kg_field=javascript:kgfix()/.source);"), [2]);
  assert.deepEqual(lines("if (/^javascript:/i.test(A4S.params.x_kg)) gs.info('x');"), []);
});

test("known parts are read in order across text built at run time, which may be empty or hold a known text: 6 characters of one keyword fail", () => {
  const across = /gets `([^`]*)`, which does not pass \(text built at run time between these parts, even none, may complete javascript: with them\)/;
  for (const [form, script, shown] of [
    ["three parts", "x_kg.addEncodedQuery('x_kg_field=javas' + String() + 'c' + String() + 'ript:kgfix()');", "x_kg_field=javas…c…"],
    ["four parts", "x_kg.addEncodedQuery('x_kg_field=jav' + String() + 'as' + String() + 'cr' + String() + 'ipt:kgfix()');", "x_kg_field=jav…as…cr…"],
    // A string method the analyzer works out gives its text, read whole (FIX-156, query-runtime.test.js).
    ["a call that gives a known text", "x_kg.addEncodedQuery('x_kg_field=javas' + 'c'.x_kg_text() + 'ript:kgfix()');", "x_kg_field=javas…"],
    ["known texts in calls only", "x_kg.addEncodedQuery('x_kg_field=j' + 'ava'.x_kg_text() + 'sc' + 'rip'.x_kg_text() + 't:kgfix()');", "x_kg_field=j…sc…"],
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
    [
      "the return of a function called through an alias",
      "function part() { return 'avascript:kgfix()'; }\nvar g = part;\nx_kg.addEncodedQuery('x_kg_field=j' + g());",
    ],
  ]) {
    assert.equal(lines(script).length, 1, form);
  }
  // An argument handed on this way may also go elsewhere: a second finding, without a table.
  for (const [form, script] of [
    ["call", "function f(p) { x_kg.addEncodedQuery('x_kg_field=j' + p); }\nf.call(null, 'avascript:kgfix()');"],
    ["apply", "function f(p) { x_kg.addEncodedQuery('x_kg_field=j' + p); }\nf.apply(null, ['avascript:kgfix()']);"],
    ["a call through an alias", "function f(p) { x_kg.addEncodedQuery('x_kg_field=j' + p); }\nvar g = f;\ng.call(null, 'avascript:kgfix()');"],
  ]) {
    assert.deepEqual(
      places(script).map(([, table]) => table),
      ["x_kg_table", undefined],
      form,
    );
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
    found(script).map((f) => [f.line, f.table]),
    [
      [2, "incident"],
      [4, undefined],
    ],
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

// ---------------------------------------------------------------------------------------
// FIX-113: the never list judges the script of a literal javascript: value as code of the script

const NEVER_FLAGS = [{}, { write: true, reason: "approved", allow: [RULE] }, { write: true, reason: "approved", allow: [RULE], force: true }];
const verdictOf = (script, over = {}, context = { protected: false }) => judgeScript(script, { flags: flags(over), context, includeInfo: true, all: true });

test("the scripts of a string's javascript: values, whole, as B-018 ends them: per term and operator, in a value, or both (FIX-113)", () => {
  const bodies = (...args) => queryBodies(...args)?.map((b) => `${b.body}|${b.runs ? "runs" : "-"}|${b.open ? "open" : "-"}`);
  assert.deepEqual(bodies("a=javascript:kgfix(1)^b=x", "query"), ["kgfix(1)|runs|-"]);
  // `^^` is an escaped caret, read as `^` in the value; a script is not cut at 256 characters.
  assert.deepEqual(bodies("a=javascript:x()^^y()", "query"), ["x()^y()|runs|-"]);
  assert.deepEqual(bodies(`a=javascript:${"k".repeat(300)}`, "query")[0].length, 300 + "|runs|-".length);
  // `@` parts of an `@` operator, `,` parts of IN; a javascript: in mid-value of a known operator does not run as a script.
  assert.deepEqual(bodies("aBETWEENjavascript:x()@javascript:y()", "query"), ["x()|runs|-", "y()|runs|-"]);
  assert.deepEqual(bodies("aINjavascript:x(),javascript:y()", "query"), ["x(),javascript:y()|runs|-", "y()|runs|-"]);
  assert.deepEqual(bodies("aLIKEsee javascript:x()", "query"), ["x()|-|-"]);
  assert.deepEqual(bodies("javascript:x()^a=1", "value"), ["x()^a=1|runs|-"]);
  assert.deepEqual(bodies("x,javascript:y()", "value", "IN"), ["y()|runs|-"]);
  assert.deepEqual(bodies("x,javascript:y()", "value"), ["y()|-|-"]);
  assert.deepEqual(bodies("a=javascript:x()", "either"), ["x()|runs|-", "x()|-|-"]);
  // Review round 1: one in no value the parser reads (a related query, ORDERBY, a term it cannot
  // read) may run, to the next `^`; where the operator is not known (null: a call names one the
  // analyzer cannot read; a string whose role is not known), a `,` or an `@` may start a part,
  // and a script runs to the value's end or to the next `@`.
  assert.deepEqual(bodies("javascript:x()^a=1", "query"), ["x()|runs|-"]);
  assert.deepEqual(bodies("a=1^ORDERBYjavascript:x(", "query"), ["x(|runs|-"]);
  assert.deepEqual(bodies("x,javascript:y()", "value", null), ["y()|runs|-"]);
  assert.deepEqual(bodies("x,javascript:y()", "either"), ["y()|runs|-", "y()|runs|-"]);
  assert.deepEqual(bodies("javascript:x()@javascript:y()", "value", null), ["x()@javascript:y()|runs|-", "x()|runs|-", "y()|runs|-"]);
  assert.deepEqual(bodies("see javascript:x()", "value", null), ["x()|-|-"]);
  assert.deepEqual(bodies("javascript:x()@y", "value", null, "any"), ["x()@y|runs|open", "x()|runs|-"]);
  // Review round 2: one in no value is read to the next `^` as written and as a term's value is
  // read, through an escaped caret to the next single `^`, where the two differ.
  assert.deepEqual(bodies("a=1^javascript:x()^^y()^b=2", "query"), ["x()|runs|-", "x()^y()|runs|-"]);
  assert.deepEqual(bodies("RLQUERYc.p,>=1^a=javascript:x()^^y()^ENDRLQUERY", "query"), ["x()|runs|-", "x()^y()|runs|-"]);
  assert.deepEqual(bodies("a=1^javascript:x()^^", "query", undefined, "any"), ["x()|runs|-", "x()^|runs|open"]);
  // Text built at run time after the string: open where the script runs to its end.
  assert.deepEqual(bodies("a=javascript:x(", "query", undefined, "any"), ["x(|runs|open"]);
  assert.deepEqual(bodies("a=javascript:x()^b=", "query", undefined, "any"), ["x()|runs|-"]);
  assert.deepEqual(bodies("a=javascript:x()", "query", undefined, "term"), ["x()|runs|-"]);
  assert.deepEqual(bodies("a=javascript:x()^", "query", undefined, "term"), ["x()|runs|open"]);
  assert.deepEqual(bodies("javascript:x()@", "value", "BETWEEN", "any"), ["x()|runs|-"]);
  assert.deepEqual(bodies("no keyword", "either"), []);
  assert.equal(queryBodies("javascript:x(),".repeat(65), "value"), undefined);
});

test("a never-list write in a javascript: value's script is the never list's, at the string, whatever the flags (FIX-113)", () => {
  const script = `${pre}x_kg.addQuery('x_kg_a', "javascript:var g = new GlideRecord('sys_app'); g.query(); g.deleteMultiple(); ''");\nx_kg.query();`;
  for (const over of NEVER_FLAGS) {
    for (const context of [{ protected: false }, { protected: true }]) {
      const verdict = verdictOf(script, context.protected ? { ...over, allowProtected: true, reason: "x" } : over, context);
      assert.deepEqual([verdict.decision, verdict.neverBlocked], ["block", true], JSON.stringify([over, context]));
      const never = verdict.findings.filter((f) => f.never);
      assert.deepEqual(
        never.map((f) => [f.rule, f.line, f.column, f.action, f.resolve, f.unlock, f.table]),
        [["NEVER-PLATFORM-APP", 2, 25, "block", "none", undefined, "sys_app"]],
      );
      assert.match(
        never[0].message,
        /^In the script of the javascript: value `javascript:var g = new GlideRecord\('sys_app'\); g\.query\(\); g\.deleteMultiple\(\); ''`, which the instance runs when the query runs: GlideRecord\.deleteMultiple\(\) deletes records of sys_app/,
      );
      assert.match(verdict.next, /NEVER-PLATFORM-APP is on ai-4-snow's never list/);
    }
  }
  // B-018's finding stays beside it, and an allow-listed helper is not read.
  assert.ok(verdictOf(script).findings.some((f) => f.rule === RULE));
  assert.deepEqual(found(`${pre}x_kg.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStart(7)');`), []);
});

test("a value's script that does not parse, where the instance runs it, is refused by no flag; text built at run time or in mid-value is B-018's alone (FIX-113)", () => {
  const unread = `${pre}x_kg.addEncodedQuery('x_kg_a=javascript:for each (var k in kgfixList) kgfixRun(k)');\nx_kg.query();`;
  for (const over of NEVER_FLAGS) {
    const verdict = verdictOf(unread, over);
    assert.equal(verdict.decision, "block", JSON.stringify(over));
    const [internal, ...rest] = verdict.findings.filter((f) => f.rule === "ANALYZER-INTERNAL");
    assert.deepEqual(rest, []);
    assert.deepEqual([internal.line, internal.action, internal.resolve, internal.unlock, internal.never], [2, "block", "none", undefined, undefined]);
    assert.equal(internal.fix, QUERY_BODY_FIX);
    assert.match(
      internal.message,
      /^The script of the javascript: value `javascript:for each \(var k in kgfixList\) kgfixRun\(k\)` cannot be read by the never list: it does not parse/,
    );
    assert.equal(
      verdict.next,
      "A javascript: value in a query holds a script the never list cannot read, and no flag sends this script: " +
        "write the value as one call of an allow-listed read-only helper with literal arguments, or compute the value in the script.",
    );
  }
  const refused = verdictOf(unread, { allow: [RULE], allowProtected: true, reason: "x" }, { protected: true });
  assert.equal(refused.decision, "protected");
  assert.ok(refused.findings.some((f) => f.rule === "ANALYZER-INTERNAL" && f.resolve === "none"));
  for (const script of [
    `${pre}x_kg.addEncodedQuery('x_kg_a=javascript:kgfixRun(' + A4S.params.x_kg + ')');\nx_kg.query();`,
    `${pre}x_kg.addQuery('x_kg_a', 'CONTAINS', 'kgfix javascript:kgfixRun(');\nx_kg.query();`,
    `${pre}var x_kg_note = 'x_kg_a=see javascript:kgfixRun(';\nreturn x_kg_note;`,
  ]) {
    const verdict = verdictOf(script, { allow: approvalsFor(verdictOf(script).findings, RULE), reason: "x" });
    assert.ok(["pass", "warn"].includes(verdict.decision), `${script}: ${verdict.decision}`);
    assert.ok(!verdict.findings.some((f) => f.rule === "ANALYZER-INTERNAL" || f.never), script);
  }
  // A term the parser cannot read (markup, prose) may run as an encoded query, as B-018 cannot tell
  // whether it does (review round 1).
  const markup = verdictOf(`${pre}var x_kg_link = '<a href="javascript:void(0)">kgfix</a>';\nreturn x_kg_link;`, { allow: [RULE], reason: "x" });
  assert.equal(markup.decision, "block");
  assert.ok(markup.findings.some((f) => f.rule === "ANALYZER-INTERNAL" && f.resolve === "none"));
  // Its next asks to reword text that is no query, not to compute a value (review round 2).
  assert.match(
    markup.next,
    /^A string holds javascript: where the query parser reads no value, .*: if the string is not a query \(a message, markup\), reword it/,
  );
  assert.doesNotMatch(markup.next, /compute the value/);
});

test("past its bounds the never list reads no more javascript: values' scripts, and the script is refused (FIX-113)", () => {
  const sites = (n, body = (i) => `kgfixRun(${i})`) =>
    `${pre}${Array.from({ length: n }, (_, i) => `x_kg.addEncodedQuery('x_kg_a=javascript:${body(i)}');`).join("\n")}\nx_kg.query();`;
  const internal = (script) => analyzeScript(script).findings.filter((f) => f.rule === "ANALYZER-INTERNAL");
  assert.equal(MAX_QUERY_BODIES, 64);
  assert.deepEqual(internal(sites(MAX_QUERY_BODIES)), []);
  const [past] = internal(sites(MAX_QUERY_BODIES + 1));
  assert.deepEqual([past.line, past.resolve], [MAX_QUERY_BODIES + 2, "none"]);
  assert.match(past.message, /more javascript: values in strings than the never list reads \(64 scripts of 65536 characters in all\)/);
  // The same script in many places is read once.
  assert.deepEqual(internal(sites(200, () => "kgfixRun()")), []);
  assert.equal(MAX_QUERY_BODY_TEXT, 65_536);
  const long = (n) => `kgfixRun("${"k".repeat(n)}")`;
  assert.deepEqual(internal(sites(1, () => long(MAX_QUERY_BODY_TEXT - 12))), []);
  assert.equal(internal(sites(1, () => long(MAX_QUERY_BODY_TEXT - 11))).length, 1);
  const many = internal(`${pre}x_kg.addQuery('x_kg_a', 'IN', '${"javascript:kgfixRun(),".repeat(65)}');`);
  assert.match(many[0]?.message ?? "", /^A string holds more than 64 javascript: values, so the never list does not read the scripts/);
  // A value's script the walk fails on is refused, whatever B-018's model says of its place.
  const deep = `kgfixPad${".k".repeat(10_000)}`;
  for (const script of [sites(1, () => deep), `${pre}x_kg.addQuery('x_kg_a', 'CONTAINS', 'kgfix javascript:${deep}');`]) {
    const [failed] = internal(script);
    assert.match(failed?.message ?? "", /cannot be read by the never list: the never list failed on it \(RangeError/, script.slice(0, 120));
  }
  // So is one the parser fails on, which it reports as a syntax error of its own (review round 1).
  const nested = `${"[".repeat(5_000)}${"]".repeat(5_000)}`;
  for (const script of [sites(1, () => nested), `${pre}x_kg.addQuery('x_kg_a', 'CONTAINS', 'kgfix javascript:${nested}');`]) {
    const [failed] = internal(script);
    assert.match(
      failed?.message ?? "",
      /cannot be read by the never list: the parser failed on it \(SyntaxError: Not enough stack space/,
      script.slice(0, 120),
    );
  }
  // And a string whose parts B-018 stopped following in order: a script may go on into another
  // part. Fifteen joins make 31 parts, sixteen 33, past the 32 it follows.
  const parts = (n) =>
    `${pre}var q = 'x_kg_a=javascript:kgfixRun();'${Array.from({ length: n }, (_, i) => ` + kgfixPart${i} + 'k${i}'`).join("")};\nx_kg.addEncodedQuery(q);`;
  assert.deepEqual(internal(parts(15)), []);
  const [unfollowed] = internal(parts(16));
  assert.match(
    unfollowed?.message ?? "",
    /^The analyzer stopped following the parts of a string that holds javascript: in order \(more than 128 alternatives or 32 parts\)/,
  );
  assert.equal(unfollowed.resolve, "none");
  // Neither stopped refusal is a value's script to rewrite: its own fix and next (review round 3).
  const stopped = (script) => {
    const verdict = verdictOf(script, { write: true, force: true, allow: [RULE], reason: "x" });
    assert.equal(verdict.decision, "block");
    assert.match(
      verdict.next,
      /^The analyzer stopped following a query's value .*: build the value with fewer nested calls, variables, parts or alternatives\.$/,
    );
    assert.doesNotMatch(verdict.next, /allow-listed helper|compute the value/);
  };
  assert.equal(unfollowed.fix, QUERY_UNFOLLOWED_FIX);
  stopped(parts(16));
  // And a value followed past the depth bound, in a script that holds javascript: (review round 2):
  // sixteen functions that hand it on stay inside it, seventeen pass it.
  const calls = (n) =>
    `${pre}${Array.from({ length: n }, (_, i) => `function kgfixF${i}(a) { return ${i === n - 1 ? "a" : `kgfixF${i + 1}(a)`}; }`).join("\n")}\nx_kg.addEncodedQuery(kgfixF0('x_kg_a=javascript:') + 'kgfixRun()');`;
  assert.deepEqual(internal(calls(16)), []);
  const [deeper] = internal(calls(17));
  assert.match(
    deeper?.message ?? "",
    /^The analyzer stopped following the value addEncodedQuery\(\) on x_kg_table gets past 32 variables, parameters, calls or nested lists, in a script that holds javascript:/,
  );
  assert.equal(deeper.resolve, "none");
  assert.equal(deeper.fix, QUERY_UNFOLLOWED_FIX);
  stopped(calls(17));
});

test("a value's script counts the script's names, not its own text twice; its literal write targets reach before() (FIX-113)", () => {
  const body = "var g = new GlideRecord(gs.getProperty('x_kg.t')); g.query(); g.deleteMultiple(); ''";
  const query = `x_kg.addEncodedQuery("x_kg_a=javascript:${body}");`;
  const rules = (script) =>
    verdictOf(script, NEVER_FLAGS[2])
      .findings.filter((f) => f.never)
      .map((f) => [f.rule, f.confidence]);
  assert.deepEqual(rules(`${pre}var x_kg_t = 'sys_audit';\n${query}\nreturn x_kg_t;`), [["NEVER-EVIDENCE", "medium"]]);
  assert.deepEqual(rules(`${pre}${query}\nreturn 1;`), []);
  // A listed name the value's own script puts where the never list does not count it stays uncounted.
  const logged = `x_kg.addEncodedQuery("x_kg_a=javascript:function f(r) { r.update(); } var i = new GlideRecord('incident'); if (i.get('abc')) f(i); gs.info('see the syslog'); ''");`;
  assert.deepEqual(rules(`${pre}${logged}\nreturn 1;`), []);
  const targets = verdictOf(
    `${pre}x_kg.addQuery('x_kg_a', "javascript:gs.setProperty('x_kg.flag', 'x'); var g = new GlideRecord('x_kg_log'); g.insert(); ''");\nx_kg.query();`,
    {
      allow: [RULE],
      write: true,
      reason: "x",
    },
  ).writeTargets;
  assert.deepEqual(targets, { tables: [{ table: "x_kg_log", ops: ["insert"] }], properties: ["x_kg.flag"] });
});

test("in a story frame a value's script is judged by the frame's row of the never list too (FIX-113)", () => {
  const frame = { id: "x-acme-frame", neverVersion: NEVER_LIST.version };
  const script = `${pre}x_kg.addEncodedQuery("x_kg_a=javascript:var g = new GlideRecord(gs.getProperty('x_kg.t')); g.initialize(); g.insert(); ''");\nx_kg.query();\nreturn x_kg.next();`;
  const verdict = verdictOf(script, {}, { protected: false, frame });
  assert.ok(
    verdict.findings.some((f) => f.rule === "WRITE-UNRESOLVED-TABLE" && f.never && f.line === 2),
    JSON.stringify(verdict.findings),
  );
  assert.ok(!verdictOf(script, { allow: [RULE, "WRITE-UNRESOLVED-TABLE"], reason: "x" }).findings.some((f) => f.never));
});

test("a script that does not parse: the never list reads a string literal's javascript: values, and refuses one anywhere else, a template's and a regular expression's judged too (FIX-113)", () => {
  const broken = (text) => `for each (var kgfixItem in kgfixItems) {}\n${pre}${text}\nx_kg.query();`;
  const judged = (text) =>
    verdictOf(broken(text), { ...NEVER_FLAGS[2] })
      .findings.filter((f) => f.never || f.rule === "ANALYZER-INTERNAL")
      .map((f) => [f.rule, f.line, f.confidence]);
  const fixes = (text) =>
    verdictOf(broken(text), { ...NEVER_FLAGS[2] })
      .findings.filter((f) => f.rule === "ANALYZER-INTERNAL")
      .map((f) => f.fix);
  assert.deepEqual(judged("x_kg.addEncodedQuery(\"x_kg_a=javascript:gs.setProperty('ai4snow.kgfix', 'x')\");"), [["NEVER-CONTROL", 3, "medium"]]);
  assert.deepEqual(judged("x_kg.addEncodedQuery('x_kg_a=javascript:for each (var k in kgfixList) kgfixRun(k)');"), [["ANALYZER-INTERNAL", 3, "medium"]]);
  assert.deepEqual(fixes("x_kg.addEncodedQuery('x_kg_a=javascript:for each (var k in kgfixList) kgfixRun(k)');"), [QUERY_BODY_FIX]);
  // A template's parts and a regular expression's pattern (read as `.source` gives it) are judged,
  // and refused as text the scan cannot read: the scan takes their bounds by the token before them,
  // and no list of Rhino's forms rules out a misread (review round 3).
  const template = "x_kg.addEncodedQuery(`x_kg_a=javascript:gs.setProperty('ai4snow.kgfix', 'x')`);";
  assert.deepEqual(judged(template), [
    ["NEVER-CONTROL", 3, "medium"],
    ["ANALYZER-INTERNAL", 3, "medium"],
  ]);
  assert.deepEqual(fixes(template), [QUERY_SCAN_FIX]);
  assert.deepEqual(judged("x_kg.addEncodedQuery(/x_kg_a=javascript:gs.setProperty('ai4snow.kgfix', 'x')/.source);"), [
    ["NEVER-CONTROL", 3, "medium"],
    ["ANALYZER-INTERNAL", 3, "medium"],
  ]);
  assert.deepEqual(fixes("x_kg.addEncodedQuery(/x_kg_a=javascript:for each (k in kgfixList) kgfixRun(k)/.source);"), [QUERY_BODY_FIX, QUERY_SCAN_FIX]);
  assert.deepEqual(judged("if (/^javascript:/i.test(A4S.params.x_kg)) gs.info('x');"), [["ANALYZER-INTERNAL", 3, "medium"]]);
  assert.deepEqual(judged("x_kg.addEncodedQuery(`x_kg_a>=javascript:gs.daysAgoStart(7)`);"), [["ANALYZER-INTERNAL", 3, "medium"]]);
  // What the masker took for a regular expression after `of` or a number that ends with a dot runs
  // into a real string (review round 3).
  assert.deepEqual(judged("var of = kgfixCount; var kgfixHalf = of / 2; x_kg.addEncodedQuery('x_kg_a=javascript:kgfixRun()/1');"), [
    ["ANALYZER-INTERNAL", 3, "medium"],
  ]);
  assert.deepEqual(judged("var kgfixHalf = 1. / 2; x_kg.addEncodedQuery('x_kg_a=javascript:kgfixRun()/1');"), [["ANALYZER-INTERNAL", 3, "medium"]]);
  assert.deepEqual(judged("var x_kg_q = <q>x_kg_a=javascript:kgfixRun()</q>;"), [["ANALYZER-INTERNAL", 3, "medium"]]);
  // What the masker takes for a comment may be a literal it misread, which no list of Rhino's forms
  // rules out: a javascript: in a comment is refused as well (review round 2).
  assert.deepEqual(judged("// javascript:kgfixRun("), [["ANALYZER-INTERNAL", 3, "medium"]]);
  assert.deepEqual(judged("var x_kg_x = <a>1</a>;\n// javascript:kgfixRun("), [["ANALYZER-INTERNAL", 4, "medium"]]);
  assert.deepEqual(judged("if (x_kg) /a\\//.test(x_kg_p); x_kg.addEncodedQuery('x_kg_a=javascript:kgfixRun()');"), [["ANALYZER-INTERNAL", 3, "medium"]]);
  // A template's part a `${…}` follows may go on with text built at run time; the template is
  // refused as text the scan cannot read all the same.
  assert.deepEqual(judged("x_kg.addEncodedQuery(`x_kg_a=javascript:kgfixRun(${x_kg_n})`);"), [["ANALYZER-INTERNAL", 3, "medium"]]);
  assert.deepEqual(fixes("x_kg.addEncodedQuery(`x_kg_a=javascript:kgfixRun(${x_kg_n})`);"), [QUERY_SCAN_FIX]);
  // One allow-listed helper call in a string literal is not read.
  assert.deepEqual(judged("x_kg.addEncodedQuery('x_kg_a>=javascript:gs.daysAgoStart(7)');"), []);
});

test("the never list reads each javascript: value's script once, in time linear in the script's size (FIX-113)", () => {
  const script = (n) =>
    `${pre}${Array.from({ length: n }, (_, i) => `x_kg.addEncodedQuery("x_kg_a${i}=javascript:new KgfixUtil().run(${i % 32})^x_kg_b=javascript:gs.setProperty('x_kg.flag', ${i % 16})");`).join("\n")}\nx_kg.query();`;
  const many = assertLinear(analyzeScript, script, [250, 2_000], 3, "javascript: values");
  assert.equal(many.findings.filter((f) => f.rule === "ANALYZER-INTERNAL").length, 0);
});
