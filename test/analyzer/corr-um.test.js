// The updateMultiple() traps (B-030; OD-34 Q6): CORR-UM-ASSIGN blocks with resolve "fix", also
// with --write; CORR-UM-LIMIT and CORR-UM-CLEAR warn with their fixes; setValue() plus
// updateMultiple() without a limit gives nothing new. Fictional names only (x_kg_*, kgfix*), beside
// the platform's own API names.
import { test } from "node:test";
import assert from "node:assert/strict";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { flags, RHINO_LINE } from "../support/bypass.mjs";

const judge = (script, over = {}, context = { protected: false }, options = {}) =>
  judgeScript(script, { flags: flags({ reason: "approved write", ...over }), context, all: true, includeInfo: true, ...options });
const um = (verdict) => verdict.findings.filter((f) => f.rule.startsWith("CORR-UM-"));

const PLAIN = "var gr = new GlideRecord('x_kg_item');\ngr.addQuery('active', false);\ngr.setValue('state', 7);\ngr.updateMultiple();\nreturn 1;";
const ASSIGN = PLAIN.replace("gr.setValue('state', 7);", "gr.state = 7;");
const LIMIT = PLAIN.replace("gr.setValue('state', 7);", "gr.setLimit(100);\ngr.setValue('state', 7);");
const WINDOW = PLAIN.replace("gr.setValue('state', 7);", "gr.chooseWindow(0, 100);\ngr.setValue('state', 7);");
const CLEAR = PLAIN.replace("gr.setValue('state', 7);", "gr.setValue('assigned_to', '');");

test("setValue() plus updateMultiple() without a limit gives nothing new", () => {
  for (const over of [{}, { write: true }]) {
    const verdict = judge(PLAIN, over);
    assert.deepEqual(um(verdict), []);
    assert.deepEqual([...new Set(verdict.findings.map((f) => f.rule))].sort(), ["WRITE-BULK", "WRITE-NO-ROLLBACK", "WRITE-UPDATESET"]);
  }
  assert.equal(judge(PLAIN, { write: true }).decision, "warn");
});

test("a direct assignment blocks with --write, resolve fix, its fix names setValue(); --force lowers it", () => {
  const verdict = judge(ASSIGN, { write: true });
  const [finding] = um(verdict);
  assert.deepEqual(
    [verdict.decision, finding.rule, finding.action, finding.resolve, finding.line, finding.unlock],
    ["block", "CORR-UM-ASSIGN", "block", "fix", 3, undefined],
  );
  assert.equal(finding.fix, "Set it with gr.setValue('state', value) before gr.updateMultiple().");
  assert.match(finding.message, /direct assignment before gr\.updateMultiple\(\)/);
  // Without --write the bulk write blocks too; the trap stays a block of its own.
  assert.ok(judge(ASSIGN).findings.some((f) => f.rule === "CORR-UM-ASSIGN" && f.action === "block"));
  // --raw judges it the same way.
  assert.equal(judge(ASSIGN, { write: true }, { protected: false }, { raw: true }).decision, "block");
  const forced = judge(ASSIGN, { write: true, force: true });
  assert.deepEqual([forced.decision, forced.forced], ["warn", ["CORR-UM-ASSIGN"]]);
});

test("a suppression comment with a reason lowers the direct-assignment block, as for the other CORR rules", () => {
  const text = ASSIGN.replace("gr.state = 7;", "// ai4snow-disable-next-line CORR-UM-ASSIGN -- the field is set on purpose\ngr.state = 7;");
  const verdict = judge(text, { write: true });
  assert.deepEqual(um(verdict), []);
  assert.deepEqual(
    verdict.suppressed.map((s) => s.rule),
    ["CORR-UM-ASSIGN"],
  );
});

test("on a protected profile the direct assignment is reported beside the refused write", () => {
  const verdict = judge(ASSIGN, {}, { protected: true });
  assert.ok(["block", "protected"].includes(verdict.decision), verdict.decision);
  assert.ok(um(verdict).some((f) => f.rule === "CORR-UM-ASSIGN" && f.action === "block"));
});

test("a limit or a window, and an empty string, warn with their fixes", () => {
  for (const [script, method] of [
    [LIMIT, "setLimit"],
    [WINDOW, "chooseWindow"],
  ]) {
    const verdict = judge(script, { write: true });
    const [finding] = um(verdict);
    assert.deepEqual([verdict.decision, finding.rule, finding.action, finding.resolve, finding.line], ["warn", "CORR-UM-LIMIT", "warn", "fix", 3]);
    assert.match(finding.message, new RegExp(`gr\\.${method}\\(\\) does not bound gr\\.updateMultiple\\(\\)`));
    assert.match(finding.fix, /orderBy\('sys_id'\).*update\(\) each record/);
  }
  const verdict = judge(CLEAR, { write: true });
  const [finding] = um(verdict);
  assert.deepEqual([verdict.decision, finding.rule, finding.action, finding.line], ["warn", "CORR-UM-CLEAR", "warn", 3]);
  assert.equal(finding.fix, "gr.setValue('assigned_to', 'NULL');");
});

test("the three traps on one record are reported one by one", () => {
  const text =
    "var gr = new GlideRecord('x_kg_item');\ngr.addQuery('active', false);\ngr.setLimit(10);\ngr.setValue('assigned_to', '');\ngr.state = 7;\ngr.updateMultiple();\nreturn 1;";
  assert.deepEqual(
    um(judge(text, { write: true }))
      .map((f) => `${f.rule}@${f.line}`)
      .sort(),
    ["CORR-UM-ASSIGN@5", "CORR-UM-CLEAR@4", "CORR-UM-LIMIT@3"],
  );
});

test("a helper's record is judged where the script may have replaced the helper", () => {
  const record = "var kgfixApi = A4S.table('x_kg_item');\nkgfixApi.addQuery('active', false);\nkgfixApi.state = 7;\nkgfixApi.updateMultiple();\n";
  for (const doubt of ["", "kgfixApi[A4S.params.field] = A4S.params.value;\n", "A4S.table = A4S.params.other;\n"])
    assert.ok(
      um(judge(`${record}${doubt}return 1;`, { write: true })).some((f) => f.rule === "CORR-UM-ASSIGN" && f.line === 3 && f.action === "block"),
      doubt,
    );
});

test("an assignment to updateMultiple itself is no bulk write", () => {
  const text =
    "var gr = new GlideRecord('x_kg_item');\ngr.setLimit(10);\ngr.setValue('assigned_to', '');\ngr.state = 7;\ngr.updateMultiple = function () {};\nreturn 1;";
  assert.deepEqual(um(judge(text, { write: true })), []);
});

test("a GlideAggregate is not judged; the same script on a GlideRecord is", () => {
  const text = (cls) =>
    `var kgfixRec = new ${cls}('x_kg_item');\nkgfixRec.setLimit(10);\nkgfixRec.setValue('assigned_to', '');\nkgfixRec.state = 7;\nkgfixRec.updateMultiple();\nreturn 1;`;
  assert.deepEqual(um(judge(text("GlideAggregate"), { write: true })), []);
  for (const cls of ["GlideRecord", "GlideRecordSecure"]) assert.equal(um(judge(text(cls), { write: true })).length, 3, cls);
});

test("a chain of plain aliases of any length joins its ends, and a cycle of aliases ends", () => {
  const chain = ["var kgfixA0 = new GlideRecord('x_kg_item');"];
  for (let i = 1; i <= 200; i++) chain.push(`var kgfixA${i} = kgfixA${i - 1};`);
  chain.push("kgfixA0.addQuery('active', false);", "kgfixA200.state = 7;", "kgfixA0.updateMultiple();", "return 1;");
  const found = um(judge(chain.join("\n"), { write: true }));
  assert.deepEqual(
    found.map((f) => `${f.rule}@${f.line}`),
    ["CORR-UM-ASSIGN@203"],
  );
  const cycle = "var kgfixB;\nvar kgfixC = kgfixB;\nkgfixB = kgfixC;\nkgfixC.state = 7;\nkgfixB.updateMultiple();\nreturn 1;";
  assert.ok(Array.isArray(judge(cycle, { write: true }).findings));
});

const record = "gr = new GlideRecord('x_kg_item');";
const set = "gr.state = 7;";
const bulk = "gr.updateMultiple();";
const assignLines = (text) =>
  um(judge(text, { write: true }))
    .filter((f) => f.rule === "CORR-UM-ASSIGN")
    .map((f) => f.line);

test("an assignment on a path that cannot lead to the updateMultiple() is not reported", () => {
  for (const [name, text] of [
    ["the other branch of an if", `var ${record}\nif (kgfixA) { ${set} gr.update(); } else { ${bulk} }`],
    ["the other branch of a ?:", `var ${record}\nkgfixA ? (gr.state = 7) : gr.updateMultiple();`],
    ["a case that ends in break", `var ${record}\nswitch (kgfixA) { case 1: ${set} gr.update(); break; default: ${bulk} }`],
    ["a case that ends in return", `var ${record}\nswitch (kgfixA) { case 1: { ${set} return gr.update(); } case 2: ${bulk} }`],
    ["an if that ends in return", `var ${record}\nif (kgfixA) { ${set} gr.update(); return; }\n${bulk}`],
    ["an if that ends in return, two deep", `var ${record}\nif (kgfixA) { if (kgfixB) { ${set} } gr.update(); return; }\n${bulk}`],
    ["an else that ends in throw", `function f() { var ${record}\nif (kgfixA) { gr.query(); } else { ${set} throw gr.update(); }\n${bulk} }\nf();`],
    ["a new record that always comes between", `var ${record}\n${set}\n${record}\n${bulk}`],
    ["a new record in the updateMultiple()'s own branch", `var ${record}\n${set}\nif (kgfixA) { ${record} ${bulk} }`],
    ["an if that ends in return inside another if", `var ${record}\nif (kgfixA) { if (kgfixB) { ${set} return 1; } }\n${bulk}`],
    ["a return before the updateMultiple() of one branch", `var ${record}\nif (kgfixA) { if (kgfixB) { ${set} return 1; } ${bulk} return 2; }`],
    ["a function that makes its record on each run", `function f(m) { var ${record}\nif (m) { ${set} gr.update(); return; } ${bulk} }\nf(1); f(0);`],
    ["a function that makes its record later on each run", `function f(m) { var gr; ${record}\nif (m) { ${set} } else { ${bulk} } }\nf(1); f(0);`],
    ["a function that makes the outer record new first", `var gr;\nfunction f(m) { ${record} if (m) { ${set} } else { ${bulk} } }\nf(1); f(0);`],
    ["a function that makes the outer record new last", `var ${record}\nfunction f(m) { if (m) { ${set} } else { ${bulk} } ${record} }\nf(1); f(0);`],
    [
      "a local record made in both branches, on the next run",
      `function f(m) { var gr; if (kgfixA) { ${record} } else { ${record} } if (m) { ${set} gr.insert(); return; } ${bulk} }\nf(1); f(0);`,
    ],
    ["a loop that makes its record on each pass", `while (kgfixA) { var ${record}\nif (kgfixB) { ${set} gr.update(); } else { ${bulk} } }`],
    [
      "a loop that makes its record at the end of each pass",
      `var ${record}\nwhile (kgfixA) { if (kgfixB) { ${set} gr.update(); } else { ${bulk} } ${record} }`,
    ],
    ["a new record after a break of another loop", `var ${record}\n${set}\nwhile (kgfixA) { if (kgfixB) break; }\n${record}\n${bulk}`],
    ["a new record in the same try", `var ${record}\ntry { ${set} gr.update(); ${record} ${bulk} } catch (e) { gs.print(e); }`],
    ["a new record in the assignment's own branch", `var ${record}\nif (kgfixA) { ${set} gr.update(); ${record} }\n${bulk}`],
  ])
    assert.deepEqual(assignLines(`${text}\nreturn 1;`), [], name);
});

test("an assignment on a path that may lead to the updateMultiple() is reported", () => {
  for (const [name, text, line = 2] of [
    ["a new record made only sometimes", `var ${record}\n${set}\nif (kgfixA) ${record}\n${bulk}`],
    ["a new record in the other branch", `var ${record}\nif (kgfixA) {\n${set} } else { ${record} }\n${bulk}`, 3],
    ["a case that falls through", `var ${record}\nswitch (kgfixA) { case 1:\n${set} case 2: ${bulk} }`, 3],
    ["a case that sometimes ends", `var ${record}\nswitch (kgfixA) { case 1:\n${set} if (kgfixB) break; case 2: ${bulk} }`, 3],
    ["after a case that ends in break", `var ${record}\nswitch (kgfixA) { case 1:\n${set} break; }\n${bulk}`, 3],
    ["in the branch that ends in return", `var ${record}\nif (kgfixA) {\n${set} ${bulk} return; }`, 3],
    ["a branch that sometimes returns", `var ${record}\nif (kgfixA) {\n${set} if (kgfixB) return; }\n${bulk}`, 3],
    ["a return with a finally", `var ${record}\ntry { if (kgfixA) {\n${set} return; } } finally { ${bulk} }`, 3],
    ["a throw with a catch", `var ${record}\ntry { if (kgfixA) {\n${set} throw 1; } } catch (e) { ${bulk} }`, 3],
    ["a break out of a loop before the return", `var ${record}\nwhile (kgfixA) { if (kgfixB) {\n${set} if (kgfixC) break; return; } }\n${bulk}`, 3],
    ["the inner of two ifs in one branch", `var ${record}\nif (kgfixA) { if (kgfixB) {\n${set} } ${bulk} } else { gr.query(); }`, 3],
    ["a callback run again on an outer record", `var ${record}\n[1, 2].forEach(function (m) { if (m === 1) {\n${set} return; } ${bulk} });`, 3],
    ["a function run again on an outer record", `var ${record}\nfunction f(m) { if (m) {\n${set} gr.update(); return; } ${bulk} }\nf(1); f(0);`, 3],
    [
      "a local variable of outer records, on the next run",
      `var kgfixR = new GlideRecord('x_kg_item'), kgfixS = new GlideRecord('x_kg_item');\nfunction f(m) { var gr; if (kgfixA) gr = kgfixR; else gr = kgfixS; if (m) {\n${set} return; } ${bulk} }\nf(1); f(0);`,
      3,
    ],
    ["another case on the next run", `var ${record}\nfunction f(m) { switch (m) { case 1:\n${set} break; case 2: ${bulk} break; } }\nf(1); f(2);`, 3],
    ["the other branch on the next run", `var ${record}\nfunction f(m) { if (m) {\n${set} } else { ${bulk} } }\nf(1); f(0);`, 3],
    ["the next run of an inner function", `function g() { var ${record} function f(m) { if (m) {\n${set} } else { ${bulk} } } f(1); f(0); }\ng();`],
    [
      "the next run after a return before the new record",
      `var ${record}\nfunction f(m) { if (m) {\n${set} if (kgfixA) return; ${record} } ${bulk} }\nf(1); f(0);`,
      3,
    ],
    ["the other branch on the next pass", `var ${record}\nwhile (kgfixA) { if (kgfixB) {\n${set} } else { ${bulk} } }`, 3],
    ["the other branch on the next pass, a record made in the for's init", `for (var ${record} kgfixA;) { if (kgfixB) {\n${set} } else { ${bulk} } }`],
    ["another case on the next pass", `var ${record}\nwhile (kgfixA) { switch (kgfixB) { case 1:\n${set} break; default: ${bulk} } }`, 3],
    ["a break before the new record", `var ${record}\nwhile (kgfixA) {\n${set} if (kgfixB) break; ${record} }\n${bulk}`, 3],
    ["a continue before the new record", `var ${record}\nwhile (kgfixA) { if (kgfixC) {\n${set} if (kgfixB) continue; ${record} } ${bulk} }`, 3],
    ["a break of a label before the new record", `var ${record}\n${set}\nkgfixL: { if (kgfixA) break kgfixL; ${record} }\n${bulk}`],
    ["a break of a do-while before the new record", `var ${record}\n${set}\ndo { if (kgfixA) break; ${record} } while (kgfixB);\n${bulk}`],
    ["a try that may not reach the new record", `var ${record}\n${set}\ntry { kgfixF(); ${record} } catch (e) {}\n${bulk}`],
    ["a new record only for none", `var ${record}\n${set}\ngr ||= new GlideRecord('x_kg_item');\n${bulk}`],
    [
      "a function whose second updateMultiple() has no value of its own",
      `var ${record}\nfunction f() {\n${set} }\nfunction g() { if (kgfixA) { ${record} ${bulk} } ${bulk} }\nf(); g();`,
      3,
    ],
    [
      "another function that sometimes makes its own",
      `var gr;\nfunction f() { if (kgfixA) ${record}\n${set} }\nfunction g() { ${record} f(); ${bulk} }\ng();`,
      3,
    ],
  ])
    assert.deepEqual(assignLines(`${text}\nreturn 1;`), [line], name);
});

// Forms the rules do not follow (reported as open points of B-030): each passes without its
// finding. The bulk write itself still needs --write.
const UM_GAPS = [
  [
    "a field set later in a loop than the updateMultiple()",
    "var gr = new GlideRecord('x_kg_item');\ngr.addQuery('active', false);\nfor (var i = 0; i < 2; i++) {\n  if (i === 1) gr.updateMultiple();\n  gr.state = 7;\n}\nreturn 1;",
    "CORR-UM-ASSIGN",
    "only an earlier place in the text of one function counts",
  ],
  [
    "a field set in a function the record is handed to",
    "function kgfixFill(kgfixParam) {\n  kgfixParam.state = 7;\n}\nvar gr = new GlideRecord('x_kg_item');\ngr.addQuery('active', false);\nkgfixFill(gr);\ngr.updateMultiple();\nreturn 1;",
    "CORR-UM-ASSIGN",
    "a parameter is not typed as the caller's record",
  ],
  [
    "a field set through an element",
    "var gr = new GlideRecord('x_kg_item');\ngr.addQuery('active', false);\ngr.getElement('assigned_to').setValue('');\ngr.updateMultiple();\nreturn 1;",
    "CORR-UM-CLEAR",
    "only the record's own setValue() is read",
  ],
  [
    "an empty string handed by setValue.call",
    "var gr = new GlideRecord('x_kg_item');\ngr.addQuery('active', false);\ngr.setValue.call(gr, 'assigned_to', '');\ngr.updateMultiple();\nreturn 1;",
    "CORR-UM-CLEAR",
    "the arguments of a method run another way are not read",
  ],
  [
    "a field set through an alias of a variable that is written again",
    "var gr = new GlideRecord('x_kg_item');\nvar kgfixSame = gr;\nkgfixSame.addQuery('active', false);\nkgfixSame.state = 7;\ngr.updateMultiple();\ngr = null;\nreturn 1;",
    "CORR-UM-ASSIGN",
    "an alias of a variable written more than once may hold another record",
  ],
  [
    "a record whose variable is given its own value again",
    "var gr = new GlideRecord('x_kg_item');\ngr.addQuery('active', false);\ngr.state = 7;\ngr = gr || new GlideRecord('x_kg_item');\ngr.updateMultiple();\nreturn 1;",
    "CORR-UM-ASSIGN",
    "such a variable is not typed as a record",
  ],
  [
    "a record kept in an object",
    "var kgfixHolder = { r: new GlideRecord('x_kg_item') };\nkgfixHolder.r.addQuery('active', false);\nkgfixHolder.r.state = 7;\nkgfixHolder.r.updateMultiple();\nreturn 1;",
    "CORR-UM-ASSIGN",
    "the record tracker follows variables only",
  ],
  [
    "a record a function returns",
    "function kgfixMake() {\n  return new GlideRecord('x_kg_item');\n}\nvar gr = kgfixMake();\ngr.addQuery('active', false);\ngr.state = 7;\ngr.updateMultiple();\nreturn 1;",
    "CORR-UM-ASSIGN",
    "a function's result is not typed as a record",
  ],
  [
    "an empty string set on the field's element",
    "var gr = new GlideRecord('x_kg_item');\ngr.addQuery('active', false);\ngr.assigned_to.setValue('');\ngr.updateMultiple();\nreturn 1;",
    "CORR-UM-CLEAR",
    "only the record's own setValue() is read",
  ],
  [
    "a field set through a variable that is no plain alias",
    "var gr = new GlideRecord('x_kg_item');\ngr.addQuery('active', false);\nvar kgfixSame = gr || null;\nkgfixSame.state = 7;\ngr.updateMultiple();\nreturn 1;",
    "CORR-UM-ASSIGN",
    "only a plain alias is joined to its record",
  ],
  [
    "fields set by Object.assign",
    "var gr = new GlideRecord('x_kg_item');\ngr.addQuery('active', false);\nObject.assign(gr, { state: 7 });\ngr.updateMultiple();\nreturn 1;",
    "CORR-UM-ASSIGN",
    "only an assignment to a member is read",
  ],
  [
    "a script only the text scan judges",
    `${RHINO_LINE}var gr = new GlideRecord('x_kg_item');\ngr.addQuery('active', false);\ngr.state = 7;\ngr.updateMultiple();\nreturn 1;`,
    "CORR-UM-ASSIGN",
    "the CORR-UM rules run on the parsed path only",
  ],
];

test("known false finding: a field set in a function made after the updateMultiple()", () => {
  assert.deepEqual(assignLines(`var ${record}\n${bulk}\nvar kgfixLog = function () { ${set} };\nkgfixLog();\nreturn 1;`), [3]);
});

test("known false finding: the other branch of a function that runs once on an outer record", () => {
  assert.deepEqual(assignLines(`var ${record}\n(function () { if (kgfixA) { ${set} gr.update(); } else { ${bulk} } })();\nreturn 1;`), [2]);
});

test("known false finding: a branch that ends in continue, in a loop that makes its record on each pass", () => {
  assert.deepEqual(assignLines(`while (kgfixA) { var ${record}\nif (kgfixB) { ${set} gr.insert(); continue; }\n${bulk} }\nreturn 1;`), [2]);
});

test("known false finding: an outer record made in both branches of an if on each run", () => {
  const made = `if (kgfixA) { ${record} } else { ${record} }`;
  assert.deepEqual(assignLines(`var gr;\nfunction f(m) { ${made} if (m) {\n${set} gr.insert(); return; } ${bulk} }\nf(1); f(0);\nreturn 1;`), [3]);
});

test("known false finding: a new record in a do-while body or in a try that nothing leaves", () => {
  assert.deepEqual(assignLines(`var ${record}\n${set}\ndo { ${record} } while (kgfixA);\n${bulk}\nreturn 1;`), [2]);
  assert.deepEqual(assignLines(`var ${record}\n${set}\ntry { ${record} } catch (e) {}\n${bulk}\nreturn 1;`), [2]);
});

test("only the first 64 new values are looked at: past them the assignment counts", () => {
  const script = (skipped) => `var ${record}\nif (kgfixA) {\n${set}\n${`try { ${record} } catch (e) {}\n`.repeat(skipped)}${record} }\n${bulk}\nreturn 1;`;
  assert.deepEqual(assignLines(script(63)), []);
  assert.deepEqual(assignLines(script(64)), [3]);
});

for (const [name, script, rule, why] of UM_GAPS) {
  test(`known gap of ${rule} (not detected): ${name}`, () => {
    const verdict = judge(script, { write: true, force: true });
    assert.ok(!verdict.findings.some((f) => f.rule === rule), why);
    assert.ok(!judge(script).findings.some((f) => f.rule === rule), why);
  });
}
