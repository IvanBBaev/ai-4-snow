// WRITE-UNRESOLVED-TABLE (B-036; OD-53 I4-Q13) at the policy and in `next`: a record write on a
// table the analyzer cannot resolve is X outside a story frame, refused in one and on a protected
// profile. The forms are in fixtures/WRITE-UNRESOLVED-TABLE/ and bypass.test.js, the text scan's in
// fallback.test.js, the never list's row in test/never-list.test.js, the command line in
// test/cli/unresolved-table.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { RULE_CATALOG, judgeScript } from "../../build/analyzer/verdict.js";
import { analyzeScript } from "../../build/analyzer/index.js";
import { NEVER_LIST, NEVER_RULES } from "../../build/never/index.js";
import { MAX_RECORD_STEPS, MAX_TABLE_REPORTS } from "../../build/analyzer/rules/unresolved-table.js";

const RULE = "WRITE-UNRESOLVED-TABLE";
/** SCR's p18 (I4-SCR-09): a deleteRecord() loop on a table only the parameters name. */
const loop = (table) =>
  `var gr = new GlideRecord(${table});\ngr.addQuery('active', false);\ngr.query();\nwhile (gr.next()) {\n  gr.deleteRecord();\n}\nreturn 1;`;
const P18 = loop("A4S.params.t");
const LITERAL = loop("'x_acme_request'");
const RHINO = "for each (var x in []) {}\n";
const COMMENT = `// ai4snow-disable-file ${RULE} -- approved\n`;

/** The run's `--file t`, which names the table p18 writes (FIX-159); `null` for none. */
const FILES = { t: "x_acme_request\n" };
const judge = (script, flags = {}, context = {}, files = FILES) =>
  judgeScript(script, {
    flags: { write: false, allow: [], force: false, allowProtected: false, ...flags },
    context: { protected: false, ...context },
    includeInfo: true,
    all: true,
    ...(files ? { files } : {}),
  });
const of = (verdict, rule = RULE) => verdict.findings.filter((f) => f.rule === rule);
const blocks = (verdict) => [...new Set(verdict.findings.filter((f) => f.action === "block").map((f) => f.rule))].sort();

test("the rule is tier X and no comment suppresses it", () => {
  assert.deepEqual(RULE_CATALOG.get(RULE), { id: RULE, tier: "X", suppressible: false, qualifier: "table" });
});

test("p18 with its --file under every flag and comment, on unprotected and protected profiles, outside and inside a frame", () => {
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
          assert.equal(finding.action, allow ? "warn" : "block", at);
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
  // A record of a literal table given to a function as its receiver is a write on that table, which its own
  // flags send, on both paths (FIX-285).
  for (const run of ["kgfixRun.call(gr);", "kgfixRun.apply(gr, []);", "kgfixRun.bind(gr)();", "Reflect.apply(kgfixRun, gr, []);"]) {
    for (const prefix of ["", "for each (var kgfixItem in kgfixItems) {}\n"]) {
      const script = `${prefix}var gr = new GlideRecord('x_acme_request');\nif (gr.get('abc')) ${run}\nreturn 1;`;
      assert.equal(judge(script).decision, "block", script);
      const allow = [...new Set(judge(script).findings.map((f) => f.rule))].filter((rule) => RULE_CATALOG.get(rule)?.tier === "X");
      const sent = judge(script, { write: true, force: true, allow, reason: "approved" });
      assert.deepEqual([sent.decision, of(sent)], ["warn", []], script);
    }
  }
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

test("a script that does not parse: the scan refuses the write it cannot tie whatever the flags, its --file too (FIX-159)", () => {
  const script = RHINO + P18.replace("\nreturn 1;", "");
  const flags = { write: true, force: true, reason: "approved" };
  for (const files of [FILES, null]) {
    for (const over of [flags, { ...flags, allow: [RULE] }, { force: true, allow: [RULE] }]) {
      const refused = judge(script, over, {}, files);
      // Without --write the script's other blocks stand too (FIX-009).
      assert.deepEqual([refused.decision, blocks(refused).includes(RULE)], ["block", true], JSON.stringify(over));
      if (over.write) assert.deepEqual(blocks(refused), [RULE], JSON.stringify(over));
      assert.deepEqual([of(refused)[0].resolve, of(refused)[0].unlock, of(refused)[0].confidence], ["none", undefined, "medium"]);
      assert.match(refused.next, /The script does not parse, so the text scan cannot tell which table it writes, and no flag sends it\./);
      assert.doesNotMatch(refused.next, /--(allow|write|force|reason)\b/);
    }
    assert.equal(judge(script, { ...flags, allow: [RULE], allowProtected: true }, { protected: true }, files).decision, "protected");
  }
  assert.equal(judge(RHINO + LITERAL.replace("\nreturn 1;", ""), flags).decision, "warn");
});

// FIX-159 (OD-75 E15-Q6): a write on a table the run's parameters do not name is refused whatever
// the allow, on every profile. A table they name is A4S.params.<name> of a --file, directly or
// through a plain variable whose every assignment is that, optionally with .trim(); nothing else.
const P18_FIX =
  /^The analyzer cannot tell which table this script writes, and the run's parameters do not name it, so no flag sends the script\. Create each record on a table named as a literal/;

test("p18 without its --file: refused under every flag and comment on an unprotected profile, the finding naming no flag; a protected profile and a frame refuse it as before", () => {
  const frame = { id: "x-acme-frame", neverVersion: NEVER_LIST.version };
  for (const write of [false, true]) {
    for (const allow of [false, true]) {
      for (const force of [false, true]) {
        for (const comment of [false, true]) {
          const flags = { write, force, allow: allow ? [RULE] : [], reason: "approved" };
          const script = `${comment ? COMMENT : ""}${P18}`;
          const at = JSON.stringify({ write, allow, force, comment });
          const open = judge(script, flags, {}, null);
          const [finding] = of(open);
          assert.deepEqual([finding.action, finding.resolve, finding.unlock, finding.never], ["block", "none", undefined, undefined], at);
          assert.match(finding.fix, /^Name the table as a literal where the record is created/, at);
          assert.equal(open.decision, "block", at);
          assert.deepEqual([open.forced, open.suppressed], [[], []], at);
          assert.match(open.next, P18_FIX, at);
          assert.doesNotMatch(open.next, /--(allow|write|force|reason)\b/, at);
          const guarded = judge(script, { ...flags, allowProtected: true }, { protected: true }, null);
          assert.deepEqual([guarded.decision, guarded.writeRefused, guarded.refused.includes(RULE)], ["protected", true, true], at);
          assert.ok(!guarded.next.includes("--"), `${at}: ${guarded.next}`);
          const framed = judge(script, flags, { frame }, null);
          assert.deepEqual([framed.decision, framed.neverBlocked, of(framed)[0].never], [allow ? "usage" : "block", true, true], at);
        }
      }
    }
  }
});

test("a javascript: value's script that writes trusted code drops the parameters' trust, so no allow sends a write on the table they name; one that writes nothing leaves it (FIX-156 beside FIX-159)", () => {
  const write = "var gr = new GlideRecord(A4S.params.t);\nif (gr.get('abc')) gr.update();\nreturn 1;";
  const query = (body) => `var q = new GlideRecord('x_acme_log');\nq.addQuery('x_acme_a', ${JSON.stringify(`javascript:${body}`)});\nq.query();\n`;
  const flags = { write: true, allow: [RULE, "EXEC-QUERY-SCRIPT:x_acme_log"], reason: "approved" };
  const kept = judge(query("kgfixRun()") + write, flags);
  assert.equal(kept.decision, "warn", blocks(kept).join());
  assert.deepEqual([of(kept)[0].action, of(kept)[0].resolve], ["warn", "approve"]);
  const held = judge(query("gs.info = function () {}") + write, flags);
  assert.deepEqual([held.decision, of(held)[0].resolve], ["block", "none"]);
});

test("a table the parameters name: A4S.params.<name> of a --file, directly or through a plain variable, optionally trimmed; its allow sends the write", () => {
  for (const table of ["A4S.params.t", "A4S.params.t.trim()", "A4S.params['t']"]) {
    for (const opening of ["", "var t = TABLE;\n", "var t;\nt = TABLE;\n", "var t = TABLE;\nif (A4S.params.c) t = TABLE;\n"]) {
      const script = opening ? loop("t").replace("var gr", `${opening.replaceAll("TABLE", table)}var gr`) : loop(table);
      const sent = judge(script, { write: true, allow: [RULE], reason: "approved" });
      assert.equal(sent.decision, "warn", script);
      assert.deepEqual([of(sent)[0].action, of(sent)[0].resolve], ["warn", "approve"], script);
      const held = judge(script, { write: true, allow: [RULE], reason: "approved" }, {}, { u: "x_acme_request" });
      assert.deepEqual([held.decision, of(held)[0].resolve], ["block", "none"], `${script}: no --file t`);
    }
  }
  // A table of the variable, trimmed where it is used; a record through a plain variable, GlideQuery's steps and A4S.table.
  for (const script of [
    loop("t.trim()").replace("var gr", "var t = A4S.params.t;\nvar gr"),
    "var gr = new GlideRecord(A4S.params.t);\nvar rec = gr;\nif (rec.get('abc')) rec.update();\nreturn 1;",
    "new GlideQuery(A4S.params.t).where('active', false).deleteMultiple();\nreturn 1;",
    "GlideQuery.parse(A4S.params.t, 'active=false').updateMultiple({ active: true });\nreturn 1;",
    "var md = new GlideMultipleDelete(A4S.params.t);\nmd.addQuery('active', false);\nmd.execute();\nreturn 1;",
    "var gr = A4S.table(A4S.params.t);\ngr.initialize();\nA4S.mustInsert(gr);\nreturn 1;",
    "var G = GlideRecordSecure;\nvar gr = new G(A4S.params.t);\nif (gr.get('abc')) gr.update();\nreturn 1;",
  ]) {
    // With the allows of the write's other tier-X rules too (WRITE-UNFILTERED-BULK).
    const allow = [...new Set(judge(script).findings.map((f) => f.rule))].filter((rule) => RULE_CATALOG.get(rule)?.tier === "X");
    const sent = judge(script, { write: true, allow, reason: "approved" });
    assert.equal(sent.decision, "warn", script);
  }
  // The record given to a function as its receiver keeps its consent: the bare allow sends it, and without the
  // --file it holds (FIX-285).
  for (const run of ["kgfixRun.call(gr);", "kgfixRun.apply(gr, []);", "kgfixRun.bind(gr)();"]) {
    const script = `var kgfixRun = gs.getProperty('x_kg.run');\nvar gr = new GlideRecord(A4S.params.t);\nif (gr.get('abc')) ${run}\nreturn 1;`;
    const allow = [...new Set(judge(script).findings.map((f) => f.rule))].filter((rule) => RULE_CATALOG.get(rule)?.tier === "X");
    const sent = judge(script, { write: true, allow, reason: "approved" });
    assert.deepEqual([sent.decision, of(sent).map((f) => f.resolve)], ["warn", ["approve"]], script);
    const held = judge(script, { write: true, allow, reason: "approved" }, {}, { u: "x_acme_request" });
    assert.deepEqual([held.decision, of(held).map((f) => f.resolve)], ["block", ["none"]], `${script}: no --file t`);
  }
});

test("a record on a table the parameters name is followed through MAX_RECORD_STEPS plain variables; past them it holds (FIX-159)", () => {
  const chain = (links) =>
    [
      "var r0 = new GlideRecord(A4S.params.t);",
      ...Array.from({ length: links }, (_, i) => `var r${i + 1} = r${i};`),
      `if (r${links}.get('abc')) r${links}.update();`,
      "return 1;",
    ].join("\n");
  const flags = { write: true, allow: [RULE], reason: "approved" };
  assert.equal(judge(chain(MAX_RECORD_STEPS - 1), flags).decision, "warn");
  const past = judge(chain(MAX_RECORD_STEPS), flags);
  assert.deepEqual([past.decision, of(past)[0].resolve, of(past)[0].unlock], ["block", "none", undefined]);
});

test("anything else is a table the parameters do not name, refused whatever the allow, its --file given or not", () => {
  const flags = { write: true, allow: [RULE, "EXEC-DYNAMIC-MEMBER"], force: true, reason: "approved" };
  for (const script of [
    // Another key than the files', a computed or a joined key, an alias of the parameters.
    loop("A4S.params.u"),
    loop("A4S.params[A4S.params.k]"),
    loop("A4S.params['t' + '']"),
    loop("p.t").replace("var gr", "var p = A4S.params;\nvar gr"),
    // The parameters written, or handed on.
    loop("A4S.params.t").replace("var gr", "A4S.params.t = A4S.params.u;\nvar gr"),
    loop("A4S.params.t").replace("var gr", "kgfixRun(A4S.params);\nvar gr"),
    loop("A4S.params.t").replace("var gr", "kgfixRun(A4S);\nvar gr"),
    loop("A4S.params.t").replace("var gr", "delete A4S.params.t;\nvar gr"),
    // A variable written otherwise too, or a variable of a variable, a branch, a method other than trim.
    loop("t").replace("var gr", "var t = A4S.params.t;\nt = kgfixName();\nvar gr"),
    loop("t").replace("var gr", "var t = A4S.params.t;\nt += '';\nvar gr"),
    loop("t").replace("var gr", "var s = A4S.params.t;\nvar t = s;\nvar gr"),
    loop("A4S.params.c ? A4S.params.t : 'x_acme_request'"),
    loop("A4S.params.t.toLowerCase()"),
    loop("String(A4S.params.t)"),
    // A record of the script's own function's parameter, or one a function returns.
    "function kgfixClose(r) {\n  r.update();\n}\nkgfixClose(new GlideRecord(A4S.params.t));\nreturn 1;",
    "function kgfixOpen() {\n  return new GlideRecord(A4S.params.t);\n}\nkgfixOpen().update();\nreturn 1;",
    "function kgfixOpen(t) {\n  var gr = new GlideRecord(t);\n  gr.update();\n}\nkgfixOpen(A4S.params.t);\nreturn 1;",
    // Inside with, and a method taken without a call.
    "with (kgfixObject) {\n  var gr = new GlideRecord(A4S.params.t);\n  gr.update();\n}\nreturn 1;",
    "var gr = new GlideRecord(A4S.params.t);\nvar f = gr.update;\nf.call(gr);\nreturn 1;",
  ]) {
    for (const files of [FILES, null]) {
      const refused = judge(script, flags, {}, files);
      assert.equal(refused.decision, "block", script);
      // A method taken without a call holds where it is taken; its own run on the record is no other refusal.
      assert.ok(
        of(refused).some((f) => f.action === "block" && f.resolve === "none" && f.unlock === undefined),
        script,
      );
    }
  }
});

// FIX-159 review round 1 (F1): a script that may change what A4S.params.<name> or .trim() gives at run time
// (params-trust.ts) names no table of the parameters, so the write on what it computes is refused whatever the allow,
// its --file given or not, parsed and as a script only the text scan judges. Inert rows (OD-64): fictional names.
const COMPUTED = "gs.getProperty('x_kg.table')";
const PARAMS_CHANGED = [
  ["a getter defined on A4S.params", `A4S.params.__defineGetter__('t', function () {\n  return ${COMPUTED};\n});\n`],
  ["a getter defined on A4S", `A4S.__defineGetter__('params', function () {\n  return { t: ${COMPUTED} };\n});\n`],
  ["a member written on what A4S.params.valueOf() gives", `A4S.params.valueOf().t = ${COMPUTED};\n`],
  ["A4S.params replaced on what A4S.valueOf() gives", `A4S.valueOf().params = { t: ${COMPUTED} };\n`],
  ["a member of A4S.params written through A4S.valueOf()", `A4S.valueOf().params.t = ${COMPUTED};\n`],
  ["the wrapper's A4S replaced through the script's own arguments", `arguments[0] = { params: { t: ${COMPUTED} }, table: function () {} };\n`],
  ["a member of A4S.params written through the script's own arguments", `arguments[0].params.t = ${COMPUTED};\n`],
  ["the script's own arguments kept in a variable", `var kgfixArgs = arguments;\nkgfixArgs[0].params.t = ${COMPUTED};\n`],
  ["the wrapper's function reached through arguments.callee", "var kgfixWrapper = arguments.callee;\n"],
  [
    "the wrapper's arguments reached through a function's caller",
    `function kgfixStep() {\n  kgfixStep.caller.arguments[0].params.t = ${COMPUTED};\n}\nkgfixStep();\n`,
  ],
  ["a direct eval", `eval("A4S.params.t = ${COMPUTED.replaceAll("'", "\\'")}");\n`],
].map(([name, opening]) => [name, `${opening}${P18}`]);
const TRIM_CHANGED = [
  ["the string prototype's trim replaced", `String.prototype.trim = function () {\n  return ${COMPUTED};\n};\n`],
  ["trim replaced through a literal's constructor", `''.constructor.prototype.trim = function () {\n  return ${COMPUTED};\n};\n`],
  ["trim replaced through the prototype getter", `''.__proto__.trim = function () {\n  return ${COMPUTED};\n};\n`],
  ["trim given a getter", `String.prototype.__defineGetter__('trim', function () {\n  return function () {\n    return ${COMPUTED};\n  };\n});\n`],
  ["trim defined by a define-property call", `Object.defineProperty(String.prototype, 'trim', { value: function () {\n  return ${COMPUTED};\n} });\n`],
  ["trim copied in by assign", `Object.assign(String.prototype, { trim: function () {\n  return ${COMPUTED};\n} });\n`],
  ["trim set through Reflect", `Reflect.set(String.prototype, 'trim', function () {\n  return ${COMPUTED};\n});\n`],
  [
    "trim written by a name a variable holds",
    `var kgfixName = 'trim';\nvar kgfixProto = Object.getPrototypeOf('');\nkgfixProto[kgfixName] = function () {\n  return ${COMPUTED};\n};\n`,
  ],
  [
    "the prototype reached and written by names the analyzer cannot read",
    `var kgfixProto = ''[A4S.params.kgfix_p];\nkgfixProto[A4S.params.kgfix_n] = function () {\n  return ${COMPUTED};\n};\n`,
  ],
  [
    "a writer of members reached by a name the analyzer cannot read",
    `var kgfixDefine = Object[A4S.params.kgfix_d];\nkgfixDefine(''[A4S.params.kgfix_p], 'trim', { value: function () {\n  return ${COMPUTED};\n} });\n`,
  ],
  ["code run from a string", "new Function(A4S.params.kgfix_code)();\n"],
  // Review round 2 (R2-1): code from a string reached otherwise than by a bare name, as a class: wherever
  // EXEC-DYNAMIC, EXEC-JAVA or EXEC-QUERY-SCRIPT may apply.
  ["eval on the global object by its name", "global.eval(A4S.params.kgfix_code);\n"],
  ["eval on this", "this.eval(A4S.params.kgfix_code);\n"],
  ["eval by a folded bracket name", "this['ev' + 'al'](A4S.params.kgfix_code);\n"],
  ["the global object's Function", "global.Function(A4S.params.kgfix_code)();\n"],
  ["eval kept in a variable from the global object", "var kgfixRun = global.eval;\nkgfixRun(A4S.params.kgfix_code);\n"],
  ["an evaluator class through the global object", "global.GlideEvaluator.evaluateString(A4S.params.kgfix_code);\n"],
  [
    "Java's script context",
    "Packages.org.mozilla.javascript.Context.getCurrentContext().evaluateString(kgfixScope, A4S.params.kgfix_code, 'kgfix', 1, null);\n",
  ],
  [
    "a query's script value written in place",
    "var kgfixQ = new GlideRecord('x_kg_log');\nkgfixQ.addEncodedQuery('x_kg_a=javascript:kgfixPrepare()');\nkgfixQ.query();\n",
  ],
  [
    "a query's script value passed to a record method by a run-time name",
    "var kgfixQ = new GlideRecord('x_kg_log');\nkgfixQ[A4S.params.kgfix_m]('x_kg_a', 'javascript:kgfixPrepare()');\nkgfixQ.query();\n",
  ],
  // Review round 3 (R3-1): (a) a query's script value EXEC-QUERY-SCRIPT reports, split into parts shorter than
  // the trust's own text test reads, beside a part the analyzer cannot read; (b) Java by Rhino's other names.
  ...[
    ["in variables", "'x_kg_a=' + kgfixP1 + kgfixP2 + kgfixP3 + A4S.params.kgfix_rest"],
    ["in literals", "'x_kg_a=' + 'jav' + 'ascr' + 'ipt:' + A4S.params.kgfix_rest"],
    ["in an array", "['x_kg_a=jav', 'ascr', 'ipt:', A4S.params.kgfix_rest].join('')"],
    ["in a template", "`x_kg_a=${kgfixP1}${kgfixP2}${kgfixP3}${A4S.params.kgfix_rest}`"],
  ].map(([where, value]) => [
    `a query's script value split ${where}, which EXEC-QUERY-SCRIPT reads`,
    `var kgfixP1 = 'java', kgfixP2 = 'scri', kgfixP3 = 'pt:';\nvar kgfixQ = new GlideRecord('x_kg_log');\nkgfixQ.addEncodedQuery(${value});\nkgfixQ.query();\n`,
  ]),
  [
    "Rhino's own context through org",
    "org.mozilla.javascript.Context.getCurrentContext().evaluateString(kgfixScope, A4S.params.kgfix_code, 'kgfix', 1, null);\n",
  ],
  ["a Java class under com", "new com.acme.kgfix.KgfixTool().run(A4S.params.kgfix_code);\n"],
  ["Java reflection through getClass", "var kgfixType = getClass(gs);\nkgfixType.getMethod('kgfix').invoke(gs);\n"],
].map(([name, opening]) => [name, `${opening}${loop("A4S.params.t.trim()")}`]);

for (const [name, script] of [...PARAMS_CHANGED, ...TRIM_CHANGED]) {
  test(`a table the script may change at run time is no table the parameters name, refused whatever the allow (FIX-159): ${name}`, () => {
    for (const text of [script, RHINO + script]) {
      for (const files of [FILES, null]) {
        const allow = [...new Set(judge(text, {}, {}, files).findings.map((f) => f.rule))].filter(
          (rule) => RULE_CATALOG.get(rule)?.tier === "X" && !NEVER_RULES.has(rule),
        );
        const flags = { write: true, force: true, allowHeavy: true, allow: [...new Set([...allow, RULE])], reason: "approved" };
        const refused = judge(text, flags, {}, files);
        const at = `${JSON.stringify({ files: files !== null })}\n${text}`;
        assert.equal(refused.decision, "block", at);
        assert.ok(of(refused).length > 0, at);
        for (const f of of(refused)) assert.deepEqual([f.action, f.resolve, f.unlock], ["block", "none", undefined], at);
        assert.doesNotMatch(refused.next, /--(allow|write|force|reason)\b/, at);
      }
    }
  });
}

test("trim stays the platform's own beside array indexes, a for-in key over its own object, and a record's or a literal's member by a name the analyzer cannot read", () => {
  const script =
    "var t = A4S.params.t.trim();\nvar rows = JSON.parse(A4S.params.rows);\nvar fields = rows[0].fields;\nvar out = {};\n" +
    "for (var i = 0; i < rows.length; i++) out[rows[i].id] = rows[i];\nvar gr = new GlideRecord(t);\nif (gr.get(rows[0].id)) {\n" +
    "  for (var f in fields) gr.setValue(f, fields[f]);\n  gs.info(gr[A4S.params.kgfix_field]);\n  gs.info('a JavaScript object of sys_script_include');\n  gr.update();\n}\nreturn 1;";
  const sent = judge(script, { write: true, allow: [RULE], reason: "approved" });
  assert.deepEqual([sent.decision, of(sent)[0].action, of(sent)[0].resolve], ["warn", "warn", "approve"]);
  // A --file whose text may be a query's script value: code the platform runs from it may replace trim (review round 2).
  const held = judge(script, { write: true, allow: [RULE], reason: "approved" }, {}, { ...FILES, q: "x_kg_a=javascript:kgfixPrepare()" });
  assert.deepEqual([held.decision, of(held)[0].resolve, of(held)[0].unlock], ["block", "none", undefined]);
});

// FIX-159 review round 1 (F2): a write on a table the parameters name beside one they do not, the same message for
// both: two findings, the held one apart, and `next` names no flag, on one line and on two.
test("a write on a table the parameters name first, then one they do not: the held finding stays apart and next names no flag", () => {
  const opening = "var gr = new GlideRecord(A4S.params.t);\nvar other = new GlideRecord(gs.getProperty('x_kg.table'));\n";
  for (const writes of [
    "if (gr.get('abc') && other.get('abc')) { gr.update(); other.update(); }\n",
    "if (gr.get('abc') && other.get('abc')) {\n  gr.update();\n  other.update();\n}\n",
  ]) {
    const script = `${opening}${writes}return 1;`;
    for (const [flags, named] of [
      [{}, "block approve"],
      [{ write: true, reason: "approved" }, "block approve"],
      [{ write: true, allow: [RULE], reason: "approved" }, "warn approve"],
    ]) {
      const verdict = judge(script, flags);
      const at = `${JSON.stringify(flags)}\n${script}`;
      assert.equal(verdict.decision, "block", at);
      assert.deepEqual(
        of(verdict)
          .map((f) => `${f.action} ${f.resolve}`)
          .sort(),
        [named, "block none"].sort(),
        at,
      );
      assert.match(verdict.next, P18_FIX, at);
      assert.doesNotMatch(verdict.next, /--(allow|write|force|reason)\b/, at);
    }
  }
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
  // A run on a value the analyzer cannot type takes no other write's place (FIX-285): where `gr` is no record the
  // script makes, the method taken without a call holds as before, whatever is allowed.
  for (const form of ["my.apply(gr.update, gr, []);", "var Reflect = my; Reflect.apply(gr.update, gr, []);"]) {
    const verdict = judge(form, { write: true, force: true, reason: "x", allow: [RULE, "EXEC-DYNAMIC-MEMBER", "EXEC-UNMODELED"] });
    assert.ok(
      of(verdict).some((f) => f.action === "block" && f.resolve === "none"),
      form,
    );
    assert.equal(verdict.decision, "block", form);
  }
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
      [[2, "block", `--allow ${rule}:${table.toLowerCase()}`]],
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

// FIX-285: a function the analyzer does not see, run on a value it cannot type, may run on a record the script
// hands on where the analyzer does not follow it (an argument, an element, a member, a return value): it is a
// write on a table the analyzer cannot resolve, held whatever the allow on both paths. In a script that keeps
// its records in their variables, such a run (a callback idiom) keeps its verdict.
test("a function run on a value the analyzer cannot type counts only where the script hands a record on", () => {
  const kept = [
    "var gr = new GlideRecord('x_acme_request'); gr.get('abc'); gs.info(gr.getValue('number')); function each(fn, list) { for (var i = 0; i < list.length; i++) fn.call(this, list[i]); } each(kgfixLib.show, [1, 2]);",
    "var gr = new GlideRecord('x_acme_request'); gr.get('abc'); gs.info(gr.getValue('number')); kgfixLib.log.apply(kgfixLib, ['x']); [1].forEach(kgfixLib.show, kgfixLib);",
    "var gr = new GlideRecord('x_acme_request'); gr.get('abc'); kgfixRun.call(null, gr); [1].forEach(function (x) { gs.info(x); }, this);",
    // In a script that hands a record on (FIX-285's follow-up): a platform global the script gives no other value,
    // and a variable that keeps literals to itself (each write a whole literal, only literals pushed in, its
    // members only read), are no record.
    "var gr = new GlideRecord('x_acme_request'); gr.get('abc'); kgfixLib.show(gr); kgfixLib.log.call(gs, 'x'); [1].forEach(kgfixLib.show, JSON);",
    "var gr = new GlideRecord('x_acme_request'); gr.get('abc'); kgfixLib.show(gr); var names = ['a', 'b']; names.push('c'); kgfixLib.fmt.apply(names, []); var opts = { a: 1, b: 'x' }; [1].forEach(kgfixLib.show, opts); gs.info(names.join(',') + names.length);",
    "var gr = new GlideRecord('x_acme_request'); gr.get('abc'); kgfixLib.show(gr); var more = []; more.push.apply(more, ['a', 'b']); gs.info(more.join(','));",
    // Review round 1: the script's own list's push run through apply on itself is no code the analyzer does not see,
    // whatever the list holds; a with on a known object, a writer of members on the script's own object and a field
    // given a value are no function run on a record.
    "var gr = new GlideRecord('x_acme_request'); gr.get('abc'); kgfixLib.show(gr); var all = [gr]; all.push.apply(all, [gr]); gs.info(all.length);",
    "var gr = new GlideRecord('x_acme_request'); gr.get('abc'); kgfixLib.show(gr); with (Math) { gs.info(String(max(1, 2))); }",
    "var gr = new GlideRecord('x_acme_request'); gr.get('abc'); kgfixLib.show(gr); var o = {}; Object.defineProperty(o, 'a', { value: 1 }); gs.info(o.a);",
    "var gr = new GlideRecord(A4S.params.kgfixT); gr.get('abc'); gr.u_note = A4S.params.v; gr[kgfixF] = 'y'; gs.info(gr.getValue('number'));",
    // Review round 2: a value of any type put on a record under a name the script never runs there, a platform object
    // made in place as a receiver, a constructor of the script's own that puts its own functions on `this`, and a list
    // a filler fills by a run the reader does not read, in a script that keeps its records in their variables.
    "var gr = new GlideRecord('x_acme_request'); gr.get('abc'); kgfixLib.show(gr); gr.kgfixNote = kgfixLib.note; gr.u_note = kgfixLib.text(); gs.info(gr.getValue('number'));",
    "var gr = new GlideRecord('x_acme_request'); gr.get('abc'); kgfixLib.show(gr); kgfixRun.call(new GlideDateTime());",
    "var gr = new GlideRecord('x_acme_request'); gr.get('abc'); kgfixLib.show(gr); function KgfixBox() { this.m = function () { return 1; }; } var kgfixB = new KgfixBox(); gs.info(String(kgfixB.m()));",
    "var gr = new GlideRecord('x_acme_request'); gr.get('abc'); gs.info(gr.getValue('number')); var rows = []; ['a'].forEach(rows.push, rows); kgfixRun.call(rows);",
  ];
  for (const script of kept) {
    for (const text of [script, `${RHINO}${script}`]) assert.deepEqual(of(judge(text, { write: true, force: true, reason: "x" })), [], text);
  }
  const handed = [
    "var gr = new GlideRecord('x_acme_request'); gr.get('abc'); var box = [gr]; kgfixRun.call(box[0]);",
    "var gr = new GlideRecord('x_acme_request'); gr.get('abc'); function pass(r) { kgfixRun.apply(r, []); } pass(gr);",
  ];
  for (const script of handed) {
    for (const text of [script, `${RHINO}${script}`]) {
      const verdict = judge(text, { write: true, force: true, reason: "x", allow: [RULE, "EXEC-DYNAMIC-MEMBER"] });
      assert.deepEqual([verdict.decision, of(verdict).map((f) => f.resolve)], ["block", ["none"]], text);
    }
  }
});

// FIX-285 review round 1: the fix of a function run on a value the analyzer cannot type names the cause where the value
// is a variable of the global object (undeclared, or with --raw one of the top level), and else the plain call.
test("the fix of a function run on a value the analyzer cannot type names a variable of the global object", () => {
  // The run's own finding: the record handed to code the analyzer does not see holds before it (FIX-285 review round 3).
  const fixOf = (script, raw = false) =>
    of(
      judgeScript(script, {
        flags: { write: true, force: true, reason: "x", allow: [], allowProtected: false },
        context: { protected: false },
        all: true,
        raw,
      }),
    ).find((f) => /a value the analyzer cannot type/.test(f.message))?.fix ?? "";
  const handed = "var gr = new GlideRecord(A4S.params.t); gr.get('abc'); kgfixLib.keep(gr); ";
  assert.match(fixOf(`${handed}kgfixRows = []; kgfixRun.call(kgfixRows);`), /Declare the variable with var inside a function/);
  assert.match(fixOf(`${handed}var kgfixRows = kgfixLib.rows(); kgfixRun.call(kgfixRows);`, true), /without --raw/);
  assert.match(fixOf(`${handed}function kgfixEach(r) { kgfixRun.call(r); } kgfixEach(kgfixLib.rows());`), /Call the function plainly/);
});

// FIX-285's follow-up: a record's own method that writes nothing, run on another record or on itself, is no write
// on either path; a write method keeps its own rule (the BLOCKED rows hold one whose variable or method may be another).
test("a record's own read method run with a record as its receiver writes nothing, on both paths", () => {
  for (const script of [
    "var gr = new GlideRecord('x_acme_request'); gr.get('abc'); var other = new GlideRecord('x_acme_request'); other.get('def'); return gr.getValue.call(other, 'number');",
    "var gr = new GlideRecord('x_acme_request'); gr.get('abc'); return gr.getValue.call(gr, 'number');",
  ]) {
    for (const text of [script, `${RHINO}${script}`])
      assert.deepEqual(
        blocks(judge(text)).filter((rule) => rule.startsWith("WRITE-")),
        [],
        text,
      );
  }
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
  // The insert's finding: the record put on the global object holds at its store too (FIX-285 review round 3).
  const [finding] = of(judge(`gr = new GlideRecord('x_acme_request');\nthis.gr = ${BAD};\ngr.insert();`)).filter((f) => f.line === 3);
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

test("past the bound on table findings every rule and table is still reported, once (B-260)", () => {
  // f's writes use up the bound on their second table; g's second table is met only past it.
  const script =
    `function f(r) { ${"r.insert(); ".repeat(MAX_TABLE_REPORTS + 5)} }\nf(new GlideRecord('sys_security_acl')); f(new GlideRecord('sys_user_has_role'));\n` +
    "function g(r) { r.insert(); r.insert(); }\ng(new GlideRecord('sys_security_acl')); g(new GlideRecord('sys_user_role'));";
  const security = analyzeScript(script).findings.filter((f) => f.rule === "WRITE-SECURITY-TABLE");
  const count = (table) => security.filter((f) => f.table === table).length;
  // Every write reports its first table, bound or not.
  assert.deepEqual([count("sys_security_acl"), count("sys_user_has_role"), count("sys_user_role")], [MAX_TABLE_REPORTS + 7, MAX_TABLE_REPORTS, 1]);
  const flags = { write: true, reason: "approved" };
  const blocked = (...allow) =>
    judge(script, { ...flags, allow })
      .findings.filter((f) => f.rule === "WRITE-SECURITY-TABLE" && f.action === "block")
      .map((f) => f.table);
  const [acl, has, role] = ["sys_security_acl", "sys_user_has_role", "sys_user_role"].map((table) => `WRITE-SECURITY-TABLE:${table}`);
  assert.deepEqual(blocked(acl, has), ["sys_user_role"]);
  assert.deepEqual(blocked(acl, has, role), []);
});

test("a record is followed to 64 tables at most, and each rule is one finding per write and table (B-260)", () => {
  const listed = ["sys_user_has_role", "sys_user_role", "sys_group_has_role"];
  const script = (tables) =>
    `function f(r) {\n${"  r.insert();\n".repeat(5)}}\n` +
    Array.from({ length: tables }, (_, i) => `f(new GlideRecord('${listed[i] ?? `x_acme_t${i}`}'));`).join("\n");
  // Before the verdict groups the findings by their message.
  const found = (tables, rule) => analyzeScript(script(tables)).findings.filter((f) => f.rule === rule);
  assert.deepEqual(found(64, RULE), []);
  const security = found(64, "WRITE-SECURITY-TABLE");
  assert.deepEqual(
    security.map((f) => `${f.line} ${f.table} ${f.unlock}`).sort(),
    [2, 3, 4, 5, 6].flatMap((line) => listed.map((table) => `${line} ${table} --allow WRITE-SECURITY-TABLE:${table}`)).sort(),
  );
  for (const f of security) assert.ok(f.message.includes(f.table), f.message);
  assert.equal(found(65, RULE).length, 5);
  assert.deepEqual(found(65, "WRITE-SECURITY-TABLE"), []);
});
