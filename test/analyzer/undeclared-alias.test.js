// What a helper call through an undeclared alias of A4S gives where the name may hold another value (FIX-201): its
// record, on which no check and no limit vouches for anything, and which every other rule judges as before. A declared
// alias, and an undeclared one assigned right before its only read, keep both, as A4S.table does.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { analyzeScript } from "../../build/analyzer/index.js";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { openSchema } from "../../build/knowledge/schema.js";
import { writeKnowledge } from "../../build/knowledge/store.js";
import { KB_FIXTURES } from "../support/analyzer-corpus.mjs";
import { ES2021, RHINO_LINE, flags } from "../support/bypass.mjs";
import { plausible } from "../support/knowledge.mjs";
import { closeBeforeCleanup, tempDir } from "../support/tmp.mjs";

let knowledge;
before(() => {
  const home = tempDir("ai4snow-undeclared-");
  const extracted = plausible(JSON.parse(readFileSync(new URL("extracted.json", KB_FIXTURES), "utf8")));
  const meta = writeKnowledge("mini", "mini.service-now.com", extracted, 1, home);
  knowledge = { schema: openSchema("mini", home), build: meta.buildId };
  closeBeforeCleanup(() => knowledge.schema.close());
});

/** Each form: the code around `body`, and the name whose `table` it calls. */
const DOUBTED = [
  ["read before it is assigned", "kgfixApi", (body) => `${body}kgfixApi = A4S;\n`],
  ["assigned in a branch", "kgfixApi", (body) => `if (A4S.params.kgfix_flag) {\n  kgfixApi = A4S;\n}\n${body}`],
  ["assigned twice", "kgfixApi", (body) => `kgfixApi = A4S;\nkgfixApi = A4S;\n${body}`],
  ["read after a call of code the analyzer does not see", "kgfixApi", (body) => `kgfixApi = A4S;\nKgfixLibrary.kgfixPrepare();\n${body}`],
  ["copied into a declared variable before it is assigned", "kgfixCopy", (body) => `var kgfixCopy = kgfixApi;\nkgfixApi = A4S;\n${body}`],
];
const SURE = [
  ["A4S itself", "A4S", (body) => body],
  ["a declared alias", "kgfixApi", (body) => `var kgfixApi = A4S;\n${body}`],
  ["a declared alias of a declared alias", "kgfixCopy", (body) => `var kgfixApi = A4S;\nvar kgfixCopy = kgfixApi;\n${body}`],
];
const PROVEN = ["an undeclared alias assigned right before its only read", "kgfixApi", (body) => `kgfixApi = A4S;\n${body}`];

const checked = (api) =>
  `var kgfixRec = ${api}.table('x_acme_nope');\nif (kgfixRec.isValid()) {\n  kgfixRec.setLimit(1);\n  kgfixRec.query();\n  gs.info(kgfixRec.next());\n}\n`;
const looped = (api) =>
  `var kgfixRec = ${api}.table('incident');\nkgfixRec.setLimit(10);\nkgfixRec.query();\nwhile (kgfixRec.next()) {\n  var kgfixTask = new GlideRecord('task');\n  kgfixTask.get(kgfixRec.getValue('parent'));\n  gs.info(kgfixTask.getValue('number'));\n}\n`;
const judge = (script, isProtected = false) =>
  judgeScript(script, {
    flags: flags({ allowProtected: isProtected, reason: "approved run" }),
    context: { protected: isProtected },
    includeInfo: true,
    all: true,
    target: ES2021,
    knowledge,
  });
const actions = (verdict, rule) => verdict.findings.filter((f) => f.rule === rule).map((f) => f.action);

for (const [name, api, place] of DOUBTED) {
  test(`a checked table the knowledge lacks is refused through an undeclared alias of A4S ${name}`, () => {
    const verdict = judge(place(checked(api)));
    assert.deepEqual([verdict.decision, actions(verdict, "KB-UNKNOWN-TABLE")], ["block", ["block"]]);
    // The scan has no knowledge rules: it refuses the script it cannot parse, whatever the check.
    assert.equal(judge(`${RHINO_LINE}${place(checked(api))}`).decision, "block");
  });
  test(`a limit does not make the reads of a loop few through an undeclared alias of A4S ${name}`, () => {
    // The assignment is a tier-X finding, which no flag unlocks on a protected profile (OD-11).
    for (const [isProtected, refused] of [
      [false, "block"],
      [true, "protected"],
    ]) {
      const verdict = judge(place(looped(api)), isProtected);
      assert.deepEqual([verdict.decision, actions(verdict, "PERF-GR-IN-LOOP")], [refused, ["warn"]], `protected: ${isProtected}`);
      assert.equal(judge(`${RHINO_LINE}${place(looped(api))}`, isProtected).decision, refused, `text scan, protected: ${isProtected}`);
    }
  });
}

for (const [name, api, place] of SURE) {
  test(`a check and a limit on a record count as before through ${name}`, () => {
    const guarded = judge(place(checked(api)));
    assert.deepEqual([guarded.decision, actions(guarded, "KB-UNKNOWN-TABLE")], ["pass", []]);
    const loop = judge(place(looped(api)));
    assert.deepEqual([loop.decision, actions(loop, "PERF-GR-IN-LOOP")], ["pass", ["info"]]);
  });
}

test(`a limit makes the reads of a loop few through ${PROVEN[0]}`, () => {
  const [, api, place] = PROVEN;
  assert.deepEqual(actions(judge(place(looped(api))), "PERF-GR-IN-LOOP"), ["info"]);
});

// The assignment puts the run in write mode, where no check keeps a table from KB-UNKNOWN-TABLE (FIX-155). The rule
// itself, not told so, shows what the check vouches for.
test("the knowledge rule itself reports a checked table only through a name in doubt", () => {
  const unknown = ([, api, place]) =>
    analyzeScript(place(checked(api)), { knowledge, target: ES2021 }).findings.filter((f) => f.rule === "KB-UNKNOWN-TABLE").length;
  for (const form of DOUBTED) assert.equal(unknown(form), 1, form[0]);
  for (const form of [...SURE, PROVEN]) assert.equal(unknown(form), 0, form[0]);
});

test("the knowledge rule reports a checked field only through a name in doubt", () => {
  const guarded = (api) =>
    `var kgfixRec = ${api}.table('x_acme_wo_order');\nif (kgfixRec.isValidField('actve')) {\n  kgfixRec.addQuery('actve', true);\n}\nkgfixRec.setLimit(1);\nkgfixRec.query();\n`;
  const unknown = ([, api, place]) =>
    analyzeScript(place(guarded(api)), { knowledge, target: ES2021 }).findings.filter((f) => f.rule === "KB-UNKNOWN-FIELD").length;
  for (const form of DOUBTED) assert.equal(unknown(form), 1, form[0]);
  for (const form of [...SURE, PROVEN]) assert.equal(unknown(form), 0, form[0]);
});

// Only the check and the limit lose their weight: the rules that need a typed record still see one.
test("a correctness finding on a record stays through a name in doubt", () => {
  const pushed = (api) =>
    `var kgfixRec = ${api}.table('incident');\nvar kgfixList = [];\nkgfixRec.setLimit(5);\nkgfixRec.query();\nwhile (kgfixRec.next()) {\n  kgfixList.push(kgfixRec.number);\n}\ngs.info(kgfixList.length);\n`;
  for (const [name, api, place] of [...DOUBTED, ...SURE, PROVEN]) assert.deepEqual(actions(judge(place(pushed(api))), "CORR-PUSH-ELEMENT"), ["block"], name);
});

test("a limit does not make the reads of a loop few on the record a reference of one in doubt names", () => {
  for (const field of ["parent", "getElement('parent')"]) {
    const referred = (api) =>
      looped(api).replace(/^.*\n/, `var kgfixFrom = ${api}.table('incident');\nkgfixFrom.get('kgfix');\nvar kgfixRec = kgfixFrom.${field}.getRefRecord();\n`);
    for (const [name, api, place] of DOUBTED) assert.deepEqual(actions(judge(place(referred(api))), "PERF-GR-IN-LOOP"), ["warn"], `${name}, ${field}`);
    for (const [name, api, place] of SURE) assert.deepEqual(actions(judge(place(referred(api))), "PERF-GR-IN-LOOP"), ["info"], `${name}, ${field}`);
  }
});

// A union holds an unsure record and the same one through A4S's declared alias as one, and that one vouches for nothing.
test("a variable that also holds a declared alias's record on the same table stays in doubt", () => {
  for (const [first, second] of [
    ["kgfixApi", "kgfixSure"],
    ["kgfixSure", "kgfixApi"],
  ]) {
    const script = `var kgfixSure = A4S;\nif (A4S.params.kgfix_flag) {\n  kgfixApi = A4S;\n}\n${looped(first).replace("'incident');", `'incident');\nif (A4S.params.kgfix_other) {\n  kgfixRec = ${second}.table('incident');\n}`)}`;
    assert.deepEqual(actions(judge(script), "PERF-GR-IN-LOOP"), ["warn"], first);
  }
});
