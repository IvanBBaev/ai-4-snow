// WRITE-UNRESOLVED-TABLE (B-036; OD-53 I4-Q13) at the policy and in `next`: a record write on a
// table the analyzer cannot resolve is X outside a story frame, refused in one and on a protected
// profile. The forms are in fixtures/WRITE-UNRESOLVED-TABLE/ and bypass.test.js, the text scan's in
// fallback.test.js, the never list's row in test/never-list.test.js, the command line in
// test/cli/unresolved-table.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RULE_CATALOG, judgeScript } from "../../build/analyzer/verdict.js";
import { analyzeScript } from "../../build/analyzer/index.js";
import { NEVER_LIST } from "../../build/never/index.js";

const RULE = "WRITE-UNRESOLVED-TABLE";
/** SCR's p18 (I4-SCR-09): a deleteRecord() loop on a table only the parameters name. */
const loop = (table) =>
  `var gr = new GlideRecord(${table});\ngr.addQuery('active', false);\ngr.query();\nwhile (gr.next()) {\n  gr.deleteRecord();\n}\nreturn 1;`;
const P18 = loop("A4S.params.t");
const LITERAL = loop("'x_acme_request'");
const RHINO = "for each (var x in []) {}\n";
const COMMENT = `// ai4snow-disable-file ${RULE} -- approved\n`;

const judge = (script, flags = {}, context = {}) =>
  judgeScript(script, {
    flags: { write: false, allow: [], force: false, allowProtected: false, ...flags },
    context: { protected: false, ...context },
    includeInfo: true,
    all: true,
  });
const of = (verdict, rule = RULE) => verdict.findings.filter((f) => f.rule === rule);
const blocks = (verdict) => [...new Set(verdict.findings.filter((f) => f.action === "block").map((f) => f.rule))].sort();

test("the rule is tier X and no comment suppresses it", () => {
  assert.deepEqual(RULE_CATALOG.get(RULE), { id: RULE, tier: "X", suppressible: false });
});

test("p18 under every flag and comment, on unprotected and protected profiles, outside and inside a frame", () => {
  const frame = { id: "x-acme-frame", neverVersion: NEVER_LIST.version };
  for (const write of [false, true]) {
    for (const allow of [false, true]) {
      for (const force of [false, true]) {
        for (const comment of [false, true]) {
          const flags = { write, force, allow: allow ? [RULE] : [], reason: "approved" };
          const script = `${comment ? COMMENT : ""}${P18}`;
          const at = JSON.stringify({ write, allow, force, comment });

          const open = judge(script, flags);
          const [finding] = of(open);
          assert.deepEqual([finding.resolve, finding.unlock, finding.never], ["approve", `--allow ${RULE}`, undefined], at);
          assert.equal(finding.action, allow ? "info" : "block", at);
          // The tier-W finding of the same write stays: the allow does not replace --write.
          assert.deepEqual(
            blocks(open).filter((rule) => rule.startsWith("WRITE-")),
            [...(allow ? [] : [RULE]), ...(write ? [] : ["WRITE-DML", "WRITE-UPDATESET"])].sort(),
            at,
          );
          assert.equal(open.decision, write && allow ? "warn" : "block", at);
          assert.equal(open.mode, "write", at);
          assert.deepEqual([open.forced, open.suppressed], [[], []], at);

          const guarded = judge(script, { ...flags, allowProtected: true }, { protected: true });
          assert.deepEqual([guarded.decision, guarded.writeRefused], ["protected", true], at);
          assert.ok(guarded.refused.includes(RULE), at);
          assert.deepEqual([of(guarded)[0].action, of(guarded)[0].resolve, of(guarded)[0].unlock], ["block", "none", undefined], at);
          assert.ok(!guarded.next.includes("--"), `${at}: ${guarded.next}`);

          for (const isProtected of [false, true]) {
            const framed = judge(script, flags, { protected: isProtected, frame });
            assert.equal(framed.decision, allow ? "usage" : "block", at);
            assert.equal(framed.neverBlocked, true, at);
            assert.deepEqual([of(framed)[0].action, of(framed)[0].resolve, of(framed)[0].unlock, of(framed)[0].never], ["block", "none", undefined, true], at);
          }
        }
      }
    }
  }
});

test("the same loop over a literal table keeps its verdict: WRITE-DML, which --write unlocks", () => {
  assert.deepEqual(blocks(judge(LITERAL)), ["WRITE-DML", "WRITE-UPDATESET"]);
  assert.equal(judge(LITERAL, { write: true, reason: "approved" }).decision, "warn");
  assert.deepEqual(of(judge(LITERAL)), []);
});

test("next asks for the read-only count first and, with --write given, names no flag but the bare allow", () => {
  const { next } = judge(P18, { write: true, reason: "approved" });
  assert.equal(
    next,
    "The analyzer cannot tell which table this script writes. First run a read-only script that prints, for each table its parameters name, " +
      "A4S.count(table, query) with the write's own query, and show the user the tables and the counts. " +
      "Naming the table as a literal where the record is created removes WRITE-UNRESOLVED-TABLE instead. " +
      'This script writes data or calls out. Show it to the user; only if they approve, rerun with --allow WRITE-UNRESOLVED-TABLE --reason "<why>".',
  );
  // Never --force for a script that parsed, also when --force was given.
  for (const flags of [{}, { force: true }, { write: true, reason: "approved", force: true }]) {
    const verdict = judge(P18, flags);
    assert.match(verdict.next, /A4S\.count\(table, query\)/);
    assert.doesNotMatch(verdict.next, /--force/);
  }
  assert.match(judge(P18).next, /rerun with --write --allow WRITE-UNRESOLVED-TABLE --reason/);
  // Without the finding, or once the user allowed it, nothing asks for the count.
  assert.doesNotMatch(judge(LITERAL).next, /A4S\.count/);
  assert.doesNotMatch(judge(P18, { allow: [RULE] }).next, /A4S\.count/);
  // The count itself is a read the analyzer passes.
  const count = judge("return { table: A4S.params.t, rows: A4S.count(A4S.params.t, 'active=false') };");
  assert.deepEqual([count.mode, blocks(count)], ["read", []]);
});

test("a script that does not parse: the scan reports it, and --force --write sends it only with the allow (FIX-009)", () => {
  const script = RHINO + P18.replace("\nreturn 1;", "");
  const flags = { write: true, force: true, reason: "approved" };
  const refused = judge(script, flags);
  assert.deepEqual([refused.decision, blocks(refused)], ["block", [RULE]]);
  assert.equal(of(refused)[0].confidence, "medium");
  assert.match(refused.next, /A4S\.count\(table, query\).*rerun with --allow WRITE-UNRESOLVED-TABLE --reason/);
  assert.equal(judge(script, { ...flags, allow: [RULE] }).decision, "warn");
  assert.equal(judge(script, { force: true, allow: [RULE] }).decision, "block");
  assert.equal(judge(script, { ...flags, allow: [RULE], allowProtected: true }, { protected: true }).decision, "protected");
  assert.equal(judge(RHINO + LITERAL.replace("\nreturn 1;", ""), flags).decision, "warn");
});

test("one finding per write, beside its tier-W one; the message names the write and what it does, never a flag", () => {
  const verdict = judge("var gr = new GlideRecord(A4S.params.t);\nif (gr.get('abc')) {\n  gr.update();\n  gr.deleteRecord();\n}");
  assert.deepEqual(
    of(verdict).map((f) => [f.line, f.message]),
    [
      [3, "GlideRecord.update() updates records of a table the analyzer cannot resolve to a literal name, so no rule can tell which table it changes."],
      [4, "GlideRecord.deleteRecord() deletes records of a table the analyzer cannot resolve to a literal name, so no rule can tell which table it changes."],
    ],
  );
  assert.deepEqual(
    of(verdict, "WRITE-DML").map((f) => f.line),
    [3, 4],
  );
  // A method taken as a value has no table of its own: the fix is to call it on the record.
  const [taken] = of(judge("var gr = new GlideRecord('x_acme_request');\nvar f = gr.deleteRecord;\nf.call(A4S.params.r);"));
  assert.match(taken.fix, /^Call the method on the record itself/);
});

// A record handed to the script's own function: resolved when every way the function is entered
// gives a record on a literal table.
const GR = "var gr = new GlideRecord('x_acme_request');\nif (!gr.get('abc')) return 0;\n";
const RESOLVED = {
  "one call": `function f(r) { r.update(); }\n${GR}f(gr);`,
  "a function expression in a variable": `var f = function (r) { r.update(); };\n${GR}f(gr);`,
  "called in place": `${GR}(function (r) { r.update(); })(gr);`,
  "the second parameter": `function f(n, r) { r.setValue('n', n); r.update(); }\n${GR}f(1, gr);`,
  "two calls on two tables": `function f(r) { r.update(); }\n${GR}f(gr);\nvar t = new GlideRecord('x_acme_task');\nif (t.get('abc')) f(t);`,
  "through another helper": `function g(r) { r.update(); }\nfunction f(r) { g(r); }\n${GR}f(gr);`,
  "through a variable of the helper": `function f(r) { var q = r; q.update(); }\n${GR}f(gr);`,
  "inside a function of the helper": `function f(r) { [1].forEach(function () { r.update(); }); }\n${GR}f(gr);`,
  "A4S.mustUpdate in the helper": `function f(r) { A4S.mustUpdate(r); }\n${GR}f(gr);`,
  "A4S.table's record": "function f(r) { r.insert(); }\nvar t = A4S.table('x_acme_task');\nt.initialize();\nf(t);",
};
const UNRESOLVED = {
  "never called": "function f(r) { r.update(); }",
  "no argument": "function f(r) { r.update(); }\nf();",
  "an unknown value at one call": `function f(r) { r.update(); }\n${GR}f(gr);\nf(A4S.params.r);`,
  "an unknown table at one call": `function f(r) { r.update(); }\n${GR}f(gr);\nf(new GlideRecord(A4S.params.t));`,
  "a spread argument": `function f(n, r) { r.update(); }\n${GR}f(...[1, gr]);`,
  "a default value": `function f(r = A4S.params.r) { r.update(); }\n${GR}f(gr);`,
  "a pattern": `function f([r]) { r.update(); }\n${GR}f([gr]);`,
  "a rest parameter": `function f(...r) { r[0].update(); }\n${GR}f(gr);`,
  "arguments read": `function f(r) { arguments[0] = A4S.params.r; r.update(); }\n${GR}f(gr);`,
  "arguments read by an arrow function of the helper": `function f(r) { var a = () => arguments; a()[0] = A4S.params.r; r.update(); }\n${GR}f(gr);`,
  "the parameter written": `function f(r) { if (!r.active) r = A4S.params.r; r.update(); }\n${GR}f(gr);`,
  recursion: `function f(r) { r.update(); f(r); }\n${GR}f(gr);`,
  "handed out as a value": `function f(r) { r.update(); }\n${GR}f(gr);\nA4S.params.run(f);`,
  ".call": `function f(r) { r.update(); }\n${GR}f.call(null, gr);`,
  "a constructor": `function F(r) { r.update(); }\n${GR}new F(gr);`,
  "a method of an object": `var o = { f: function (r) { r.update(); } };\n${GR}o.f(gr);`,
  "a forEach callback": `function f(r) { r.update(); }\n${GR}[gr].forEach(f);`,
  "the function replaced": `function f(r) { r.update(); }\n${GR}f(gr);\nf = A4S.params.f;`,
  "with in the script": `function f(r) { r.update(); }\n${GR}with (A4S.params) { f(gr); }`,
};

test("a record handed to a local function is followed to its table when every call is seen and gives one; anything else is unresolved", () => {
  for (const [name, script] of Object.entries(RESOLVED)) assert.deepEqual(of(judge(script)), [], name);
  for (const [name, script] of Object.entries(UNRESOLVED)) assert.equal(of(judge(script)).length, 1, name);
});

test("a chain of helpers is followed for 16 steps; past that the table is unresolved", () => {
  const chain = (n) =>
    [
      ...Array.from({ length: n }, (_, i) => `function f${i}(r) { f${i + 1}(r); }`),
      `function f${n}(r) { r.update(); }`,
      "f0(new GlideRecord('x_acme_request'));",
    ].join("\n");
  assert.deepEqual(of(judge(chain(15))), []);
  assert.equal(of(judge(chain(16))).length, 1);
});

test("a method run through .call, .apply, .bind or Reflect.apply writes the record given there (FIX-106)", () => {
  const LIT = "var gr = new GlideRecord('x_acme_request');\n";
  const BAD = "var bad = new GlideRecord(A4S.params.t);\n";
  const forms = (record) => [
    `gr.update.call(${record});`,
    `gr.update.apply(${record}, []);`,
    `gr.update.bind(${record})();`,
    `Reflect.apply(gr.update, ${record}, []);`,
    `var R = Reflect; R.apply(gr.deleteRecord, ${record}, []);`,
    `var run = Reflect.apply; run(gr.deleteRecord, ${record}, []);`,
  ];
  for (const form of forms("gr")) assert.equal(of(judge(LIT + form)).length, 0, form);
  for (const form of forms("bad")) assert.equal(of(judge(LIT + BAD + form)).length, 1, form);
  for (const form of [
    "Reflect.apply(gr.update, ...[gr, []]);",
    "Reflect.apply(gr.update);",
    "Reflect.apply(run, null, [gr.update]);",
    "my.apply(gr.update, gr, []);",
    "var Reflect = my; Reflect.apply(gr.update, gr, []);",
  ])
    assert.equal(of(judge(LIT + form)).length, 1, form);
});

test("a sensitive table handed to a helper is reported at the write, under that table's own rules", () => {
  const helper = (table) => `function save(r) {\n  r.update();\n}\nvar gr = new GlideRecord('${table}');\nif (gr.get('abc')) save(gr);`;
  for (const [table, rule] of [
    ["sys_user_has_role", "WRITE-SECURITY-TABLE"],
    ["SYS_USER_HAS_ROLE", "WRITE-SECURITY-TABLE"],
    ["sys_db_object", "WRITE-SCHEMA"],
  ]) {
    const verdict = judge(helper(table), { write: true, reason: "approved" });
    assert.deepEqual(of(verdict), [], table);
    assert.deepEqual(
      of(verdict, rule).map((f) => [f.line, f.action, f.unlock]),
      [[2, "block", `--allow ${rule}`]],
      table,
    );
  }
  assert.equal(judge(helper("x_acme_request"), { write: true, reason: "approved" }).decision, "warn");
});

// -------------------------------------------------------------------------------------
// Ways around the two things above: a function reached by more than its name, a `with`, the global object

const BAD = "new GlideRecord(A4S.params.t)";
const WRITER = "function (gr) { gr.update(); }";
const unresolvedIn = (scripts, flags) => {
  for (const [name, script] of Object.entries(scripts)) assert.ok(of(judge(script, flags)).length > 0, name);
};
const resolvedIn = (scripts, flags) => {
  for (const [name, script] of Object.entries(scripts)) assert.deepEqual(of(judge(script, flags)), [], name);
};

test("a function expression is followed only when its value goes to one name: not when the assignment's own value, or a named one, is handed on", () => {
  unresolvedIn({
    "a member and a variable": `var close, api = {};\napi.close = close = ${WRITER};\n${GR}close(gr);\napi.close(${BAD});`,
    "two variables": `var x, y;\nx = y = ${WRITER};\n${GR}y(gr);\nx(${BAD});`,
    "a variable whose value is another assignment": `var f;\nvar g = f = ${WRITER};\n${GR}f(gr);\ng(${BAD});`,
    "the assignment called in place": `var f;\n(f = ${WRITER})(${BAD});\n${GR}f(gr);`,
    "the assignment returned": `var f;\nfunction make() { return f = ${WRITER}; }\nmake()(${BAD});\n${GR}f(gr);`,
    "the assignment behind &&": `var f;\n(true && (f = ${WRITER}))(${BAD});\n${GR}f(gr);`,
    "the assignment passed on": `var f;\nA4S.params.run(f = ${WRITER});\n${GR}f(gr);`,
    "a named function in an object": `${GR}var api = { close: function close(gr, again) { gr.update(); if (again) close(new GlideRecord('x_acme_request')); } };\napi.close(${BAD}, true);`,
    "a named function on a prototype": `function K() {}\nK.prototype.close = function close(gr, again) { gr.update(); if (again) close(new GlideRecord('x_acme_request')); };\nnew K().close(${BAD}, true);`,
    "a named function after new": `new (function Close(gr, again) { gr.update(); if (again) Close(new GlideRecord('x_acme_request')); })(${BAD}, true);`,
    "a named function as a callback": `A4S.params.each(function each(gr, again) { gr.update(); if (again) each(new GlideRecord('x_acme_request')); });`,
  });
  resolvedIn({
    "an assignment of its own": `var f;\nf = ${WRITER};\n${GR}f(gr);`,
    "a named function in a variable": `var f = function g(gr) { gr.update(); };\n${GR}f(gr);`,
    "a named function called in place": `${GR}(function g(gr) { gr.update(); })(gr);`,
  });
  // The tables' own rules are not lost with it: nothing passes with --write alone.
  const role = `var f, api = {};\napi.f = f = ${WRITER};\nf(new GlideRecord('x_acme_request'));\napi.f(new GlideRecord('sys_user_has_role'));`;
  assert.equal(judge(role, { write: true, reason: "approved" }).decision, "block");
});

test("an array callback and a spread do not give a parameter the argument in its place", () => {
  unresolvedIn({
    "the array's thisArg is not the second parameter": "[1].forEach(function (a, r) { r.insert(); }, new GlideRecord('x_a_b'));",
    "a spread before the record": "function f(a, r) { r.insert(); }\nvar lit = new GlideRecord('x_a_b');\nf(...[1, A4S.params.r], lit);",
  });
  resolvedIn({ "a spread after the record": "function f(r) { r.insert(); }\nf(new GlideRecord('x_a_b'), ...A4S.params.list);" });
});

test("in a script with a `with`, a write the value model types on a literal table is unresolved too", () => {
  const T = "A4S.params.t";
  unresolvedIn({
    "the table's name is a member of the object": `var t = 'x_acme_request';\nwith ({ t: ${T} }) { var gr = new GlideRecord(t); gr.get('abc'); gr.deleteRecord(); }`,
    "the record is a member of the object": `${GR}with ({ gr: ${BAD} }) { gr.deleteRecord(); }`,
    "a write helper": `${GR}with ({ gr: ${BAD} }) { A4S.mustUpdate(gr); }`,
    "a bulk class": `var t = 'x_acme_request';\nwith ({ t: ${T} }) { new GlideMultipleDelete(t).execute(); }`,
    "a query": `var t = 'x_acme_request';\nwith ({ t: ${T} }) { new GlideQuery(t).where('a', 1).deleteMultiple(); }`,
    "a bare name in a second with": `${GR}with ({ update: A4S.params.f }) { with (gr) { update(); } }`,
    "a bare name on a record created inside a with": `var t = 'x_acme_request', gr;\nwith ({ t: ${T} }) { gr = new GlideRecord(t); gr.get('abc'); }\nwith (gr) { update(); }`,
  });
  const [finding] = of(judge(`${GR}with ({ gr: ${BAD} }) { gr.deleteRecord(); }`));
  assert.match(finding.fix, /without `with`/);
  // A bare name on a record on a literal table keeps its verdict.
  resolvedIn({ "a bare name on a record": `${GR}with (gr) { update(); }` });
});

test("a name the script never declares is the global object's too: written or called as a member, it is not resolved", () => {
  const CLOSE = "close = function (gr) { gr.update(); };\n";
  unresolvedIn({
    "called on global": `${CLOSE}${GR}close(gr);\nglobal.close(${BAD});`,
    "called on this": `${CLOSE}${GR}close(gr);\nthis.close(${BAD});`,
    "called on a variable that holds it": `${CLOSE}${GR}close(gr);\nvar self = this;\nself.close(${BAD});`,
    "called by a name the analyzer cannot tell": `${CLOSE}${GR}close(gr);\nthis[A4S.params.k](${BAD});`,
    read: `${CLOSE}${GR}close(gr);\nvar c = global.close;\nc(${BAD});`,
    "taken by destructuring": `${CLOSE}${GR}close(gr);\nvar { close: c } = global;\nc(${BAD});`,
    "a table's name on this": "t = 'x_acme_request';\nthis.t = A4S.params.t;\nvar gr = new GlideRecord(t);\ngr.insert();",
    "a table's name on global": "t = 'x_acme_request';\nglobal.t = A4S.params.t;\nvar gr = new GlideRecord(t);\ngr.insert();",
    "a table's name by a quoted key": "t = 'x_acme_request';\nglobal['t'] = A4S.params.t;\nvar gr = new GlideRecord(t);\ngr.insert();",
    "a table's name by a key the analyzer cannot tell": "t = 'x_acme_request';\nthis[A4S.params.k] = A4S.params.t;\nvar gr = new GlideRecord(t);\ngr.insert();",
    "a table's name by a pattern": "t = 'x_acme_request';\n[this.t] = [A4S.params.t];\nvar gr = new GlideRecord(t);\ngr.insert();",
    "a table's name updated": "t = 'x_acme_request';\nthis.t += A4S.params.t;\nvar gr = new GlideRecord(t);\ngr.insert();",
    "a record on this": `gr = new GlideRecord('x_acme_request');\nthis.gr = ${BAD};\ngr.insert();`,
    "a record a declared variable is read from": `g = new GlideRecord('x_acme_request');\nthis.g = ${BAD};\nvar gr = g;\ngr.insert();`,
    "the record class": "global.GlideRecord = A4S.params.K;\nvar gr = new GlideRecord('x_acme_request');\ngr.insert();",
    "the wrapper's table helper": "A4S.table = A4S.params.f;\nvar gr = A4S.table('x_acme_request');\ngr.insert();",
  });
  // Each way to name the helper, as a call and as a tag (FIX-108).
  const replaced = {};
  for (const [set, helper] of [
    ["A4S.table = A4S.params.f;", "A4S.table"],
    ["A4S.table = A4S.params.f;", "(A4S?.table)"],
    ["A4S.table = A4S.params.f;", "A4S['table']"],
    ["A4S.table = A4S.params.f;", "A4S['ta' + 'ble']"],
    ["A4S['table'] = A4S.params.f;", "A4S.table"],
    ["var A = A4S;\nA.table = A4S.params.f;", "A4S.table"],
    ["[A4S.table] = [A4S.params.f];", "A4S.table"],
    ["delete A4S.table;", "A4S.table"],
  ]) {
    for (const given of ["('x_acme_request')", "`x_acme_request`"]) {
      replaced[`${set} ${helper}${given}`] = `${set}\nvar gr = ${helper}${given};\ngr.insert();`;
      replaced[`${set} ${helper}${given}, inserted by the wrapper`] = `${set}\nA4S.mustInsert(${helper}${given});`;
    }
  }
  for (const parse of ["GlideQuery.parse", "(GlideQuery?.parse)", "GlideQuery['parse']"]) {
    for (const given of ["('x_acme_request', '')", "`x_acme_request`"]) {
      replaced[`replaced ${parse}${given}`] = `GlideQuery.parse = A4S.params.f;\n${parse}${given}.insert({ a: 1 });`;
    }
  }
  unresolvedIn(replaced);
  resolvedIn({
    "a tag on the helper": "var gr = A4S.table`x_acme_request`;\ngr.insert();",
    "a tag on the helper in an optional chain": "var gr = (A4S?.table)`x_acme_request`;\ngr.insert();",
    "a tag on GlideQuery.parse": "GlideQuery.parse`x_acme_request`.insert({ a: 1 });",
    "another member replaced": "A4S.kg = 1;\nvar gr = A4S.table`x_acme_request`;\ngr.insert();",
  });
  const [finding] = of(judge(`gr = new GlideRecord('x_acme_request');\nthis.gr = ${BAD};\ngr.insert();`));
  assert.match(finding.fix, /Declare the variable with var/);
  // A sloppy assignment is common, and so is calling a member of the variable's own name on another value.
  resolvedIn({
    "no declaration": "gr = new GlideRecord('incident');\ngr.get('abc');\ngr.update();",
    "no declaration, in a loop": "gr = new GlideRecord('incident');\ngr.query();\nwhile (gr.next()) { gr.active = false; gr.update(); }",
    "no declaration of the name or the function":
      "t = 'x_acme_request';\nclose = function (r) { r.update(); };\ngr = new GlideRecord(t);\ngr.get('abc');\nclose(gr);",
    "a member of another name on this": "gr = new GlideRecord('incident');\nthis.count = 1;\ngr.insert();",
    "a computed member of a list": "gr = new GlideRecord('incident');\nvar seen = {};\nseen[gr.number] = 1;\ngr.insert();",
    "a declared variable": `${GR}this.gr = 1;\ngr.update();`,
  });
});

test("the global object handed on, by a variable too, may be any value the analyzer cannot type", () => {
  const T = "t = 'x_acme_request';\n";
  const W = "\nnew GlideRecord(t).insert();";
  const SET = "function set(o, k, v) { o[k] = v; }\n";
  const P = "A4S.params.t";
  unresolvedIn({
    "this as an argument": `${T}${SET}set(this, 't', ${P});${W}`,
    "global as an argument": `${T}${SET}set(global, 't', ${P});${W}`,
    "this.global as an argument": `${T}${SET}set(this.global, 't', ${P});${W}`,
    "this['global'] in a variable": `${T}var g = this['global'];\ng[A4S.params.k] = ${P};${W}`,
    "a variable as an argument": `${T}var g = this;\n${SET}set(g, 't', ${P});${W}`,
    "a variable of a variable as an argument": `${T}var g = this, h = g;\n${SET}set(h, 't', ${P});${W}`,
    "a variable behind ||": `${T}var g = this;\n${SET}set(g || {}, 't', ${P});${W}`,
    "a variable to a copy of members": `${T}var root = global;\nfunction ext(a, b) { for (var k in b) a[k] = b[k]; }\next(root, A4S.params);${W}`,
    "a variable to a function called in place": `${T}var g = this;\n(function (root) { root[A4S.params.k] = ${P}; })(g);${W}`,
    "a variable returned": `${T}function G() { var g = this; return g; }\nG()[A4S.params.k] = ${P};${W}`,
    "an assignment returned": `${T}var g;\nfunction G() { return g = this; }\nG()[A4S.params.k] = ${P};${W}`,
    "a variable in an object": `${T}var g = global;\nvar o = { g: g };\no.g[A4S.params.k] = ${P};${W}`,
    "a variable in an array": `${T}var a = [], g = this;\na.push(g);\na[0][A4S.params.k] = ${P};${W}`,
    "a member and a variable": `${T}var o = {}, g;\no.g = g = this;\no.g[A4S.params.k] = ${P};${W}`,
    "a function called through it": `d = ${WRITER};\nd(new GlideRecord('x_acme_request'));\nvar g = global, o = { g: g };\nvar h = o.g[A4S.params.k];\nh(${BAD});`,
  });
  const list = "\nvar seen = A4S.params.seen;\nseen[A4S.params.k] = 1;";
  resolvedIn({
    "self for its members": `${T}var self = this;\nself.count = 1;\nself.run();${list}${W}`,
    "self in a variable, a test and a comparison": `${T}var self = this, me = self;\nif (self && me === self && typeof self !== 'undefined' && !me) gs.info(1);${list}${W}`,
    "self chosen by a test": `${T}var self = this ? this : global;\nself.count = 1;${list}${W}`,
    "another variable handed on": `${T}var self = this, o = {};\nA4S.params.f(o);\nself.count = 1;${list}${W}`,
    "handed on, with every member named": `${T}var self = this;\nA4S.params.f(self);${W}`,
  });
});

test("with --raw the script's top-level variables are the global object's, so the same test applies to them", () => {
  const raw = (script) => of(judgeScript(script, { flags: { write: false, allow: [], force: false }, context: { protected: false }, all: true, raw: true }));
  const named = "var t = 'x_acme_request';\nthis.t = A4S.params.t;\nvar gr = new GlideRecord(t);\ngr.insert();";
  const called = `function close(gr) { gr.update(); }\nclose(new GlideRecord('x_acme_request'));\nthis.close(${BAD});`;
  assert.equal(raw(named).length, 1);
  assert.equal(raw(called).length, 1);
  assert.deepEqual(raw("var t = 'x_acme_request';\nvar gr = new GlideRecord(t);\ngr.insert();"), []);
  // In the wrapper's function they are its own.
  assert.deepEqual(of(judge(named)), []);
});

test("update of a value the analyzer cannot type counts when a variable it reaches is called, through what passes a value on", () => {
  unresolvedIn({
    "||": "var u = load(1).update || 0;\nu();",
    "&&": "var u = A4S.params.k && load(1).update;\nu();",
    "?:": "var u = A4S.params.k ? load(1).update : null;\nu();",
    "a comma": "var u = (0, load(1).update);\nu();",
    parentheses: "var u = ((load(1)).update);\nu();",
    "a chained assignment": "var v;\nvar u = v = load(1).update;\nv();",
    "called in place": "(load(1).update || load(2).update)();",
  });
  resolvedIn({
    "never called": "var u = load(1).update || 0;\nreturn u;",
    "only tested": "var u = load(1).update ? 1 : 0;\nu();",
    "not the comma's value": "var u = (load(1).update, A4S.params.f);\nu();",
  });
});

// -------------------------------------------------------------------------------------
// The cost: counted as calls of the built-ins the rules are made of, so the machine's load does not matter

const COUNTED = [
  [Map.prototype, ["get", "has", "set"]],
  [Set.prototype, ["has", "add"]],
  [WeakMap.prototype, ["get", "has", "set"]],
  [String.prototype, ["slice", "split", "startsWith", "toLowerCase", "charCodeAt"]],
  [Array.prototype, ["push", "some", "every", "filter", "map", "flatMap", "includes"]],
  [RegExp.prototype, ["exec", "test"]],
];

/** How many of those calls `run` makes. */
function work(run) {
  let calls = 0;
  const originals = [];
  for (const [prototype, names] of COUNTED) {
    for (const name of names) {
      const original = prototype[name];
      originals.push([prototype, name, Object.getOwnPropertyDescriptor(prototype, name)]);
      prototype[name] = function (...args) {
        calls++;
        return Reflect.apply(original, this, args);
      };
    }
  }
  try {
    run();
  } finally {
    for (const [prototype, name, descriptor] of originals) Object.defineProperty(prototype, name, descriptor);
  }
  return calls;
}

/** Asserts that twice the input costs about twice the work (2.0 is linear, 4 quadratic, 8 cubic). */
function assertLinear(name, script, n) {
  judge(script(8));
  const [small, large] = [n, 2 * n].map((size) => work(() => judge(script(size))));
  assert.ok(large < 2.5 * small, `${name}: ${small} calls at ${n}, ${large} at ${2 * n}`);
}

test("the rule's cost grows with the script, not with its square", () => {
  const G = "G = GlideMultipleDelete;";
  assertLinear("assignments of a bulk class", (n) => G.repeat(n), 200);
  assertLinear("assignments and calls of a bulk class", (n) => G.repeat(n) + "new G('x_acme_task');".repeat(n), 200);
  const calls = (n) => Array.from({ length: n }, (_, i) => `f(new GlideRecord('sys_user_role${i}'));`).join("");
  assertLinear("writes of a helper called with as many tables", (n) => `function f(a){${"a.insert();".repeat(n)}}${calls(n)}`, 100);
  // What is bounded: the tables of one record, and the calls chained on one creation.
  const helper = (tables) => work(() => judge(`function f(a){${"a.insert();".repeat(400)}}${calls(tables)}`));
  const [few, many] = [helper(10), helper(60)];
  assert.ok(many < 1.5 * few, `400 writes of a helper: ${few} calls with 10 tables, ${many} with 60`);
  const chain = (n) => work(() => judge(`${RHINO}new GlideRecord(${"'a' + ".repeat(2000)}'b')${".insert()".repeat(n)}`));
  const [one, seventeen] = [chain(1), chain(17)];
  assert.ok(seventeen < 1.5 * one, `a long table name: ${one} calls with one write, ${seventeen} with 17 chained`);
});

test("a record is followed to 64 tables at most, and each rule of them is one finding per write", () => {
  const listed = ["sys_user_has_role", "sys_user_role", "sys_group_has_role"];
  const script = (tables) =>
    `function f(r) {\n${"  r.insert();\n".repeat(5)}}\n` +
    Array.from({ length: tables }, (_, i) => `f(new GlideRecord('${listed[i] ?? `x_acme_t${i}`}'));`).join("\n");
  // Before the verdict groups the findings by their message.
  const found = (tables, rule) => analyzeScript(script(tables)).findings.filter((f) => f.rule === rule);
  assert.deepEqual(found(64, RULE), []);
  const security = found(64, "WRITE-SECURITY-TABLE");
  assert.deepEqual(
    security.map((f) => f.line),
    [2, 3, 4, 5, 6],
  );
  assert.match(security[0].message, /sys_user_has_role and 2 more such tables/);
  assert.equal(found(65, RULE).length, 5);
  assert.deepEqual(found(65, "WRITE-SECURITY-TABLE"), []);
});
