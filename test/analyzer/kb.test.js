// Knowledge-backed rules (B-315, SAN-17, KNW-19): the KB-* fixtures in test/analyzer/kb-mini/
// (same format as test/analyzer/fixtures/) judged against the mini knowledge build
// kb-mini/extracted.json through the real access layer, the policy around them, and the
// negative corpus with knowledge.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { analyzeScript } from "../../build/analyzer/index.js";
import * as conditionRule from "../../build/analyzer/rules/conditions.js";
import * as kbRule from "../../build/analyzer/rules/kb.js";
import { KB_RULES } from "../../build/analyzer/rules/kb.js";
import { editDistance, suggest } from "../../build/analyzer/suggest.js";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { openSchema } from "../../build/knowledge/schema.js";
import { writeKnowledge } from "../../build/knowledge/store.js";
import { KB_FIXTURES, fixtureFiles, fixtureFolders, negativeCorpus, readFixture } from "../support/analyzer-corpus.mjs";
import { syntheticScript } from "../support/analyzer-synthetic.mjs";
import { plausible } from "../support/knowledge.mjs";
import { assertCostRatio } from "../support/timing.mjs";
import { closeBeforeCleanup, tempDir } from "../support/tmp.mjs";
import { judgeApproved } from "../support/approve.mjs";

let knowledge;
before(() => {
  const home = tempDir("ai4snow-kb-mini-");
  const extracted = plausible(JSON.parse(readFileSync(new URL("extracted.json", KB_FIXTURES), "utf8")));
  const meta = writeKnowledge("mini", "mini.service-now.com", extracted, 1, home);
  knowledge = { schema: openSchema("mini", home), build: meta.buildId };
  closeBeforeCleanup(() => knowledge.schema.close());
});

const flags = (extra = {}) => ({ write: false, allow: [], force: false, allowProtected: false, ...extra });
const judge = (script, { stale, ...options } = {}) =>
  judgeScript(script, {
    flags: flags(options.flags),
    context: { protected: false, ...options.context },
    includeInfo: true,
    all: true,
    ...(options.target ? { target: options.target } : {}),
    knowledge: { ...knowledge, ...(stale ? { stale } : {}) },
  });
const kbFindings = (findings) => findings.filter((f) => f.rule.startsWith("KB-"));

const folders = fixtureFolders(KB_FIXTURES);

test("every KB rule but KB-STALE has a kb-mini fixture folder", () => {
  assert.deepEqual(
    KB_RULES.map((r) => r.id).filter((id) => id !== "KB-STALE" && !folders.includes(id)),
    [],
  );
});

for (const rule of folders) {
  for (const file of fixtureFiles(rule, KB_FIXTURES)) {
    test(`kb-mini fixture ${rule}/${file}`, () => {
      const { text, expected, options, none } = readFixture(rule, file, KB_FIXTURES);
      assert.ok(none || expected.length > 0, "a fixture needs `// expect:` or `// expect-none`");
      const analysis = analyzeScript(text, { ...options, knowledge });
      assert.ok(analysis.parsed, "the fixture must parse");
      const compared = new Set([rule, ...expected.map((e) => e.split("@")[0])]);
      const actual = analysis.findings.filter((f) => compared.has(f.rule)).map((f) => `${f.rule}@${f.line}`);
      assert.deepEqual([...actual].sort(), [...expected].sort());
      if (file.startsWith("neg-")) assert.deepEqual(kbFindings(analysis.findings), [], "a negative fixture has no KB finding of any rule");
    });
  }
}

test("incident.u_missing gives KB-UNKNOWN-FIELD with a did-you-mean, a warning by default and a block with --write", () => {
  const script = "var gr = new GlideRecord('incident');\ngr.addQuery('u_missing', 'x');\ngr.query();\nreturn gr.getRowCount();";
  const read = judge(script);
  const [f] = kbFindings(read.findings);
  assert.equal(f.rule, "KB-UNKNOWN-FIELD");
  assert.deepEqual([f.action, f.resolve, f.line], ["warn", "fix", 2]);
  assert.deepEqual(f.suggestions, ["u_missing_ci"]);
  assert.match(f.message, /incident has no field 'u_missing'.*knowledge built \d{4}-\d{2}-\d{2}, build glide-xanadu/);
  assert.match(f.message, /may match every row/);
  assert.equal(read.decision, "warn");
  assert.deepEqual(read.knowledge, { build: knowledge.build, stale: false });

  const write = judge(script, { flags: { write: true, reason: "r" } });
  assert.equal(write.decision, "block");
  assert.equal(kbFindings(write.findings)[0].action, "block");
  assert.match(write.next, /^Fix the 1 finding\(s\) with resolve=fix/);
});

test("did-you-mean ranks near names, prefix variants, label words and the tables the script uses", () => {
  assert.equal(editDistance("incdient", "incident", 2), 1, "a transposition is one edit");
  assert.equal(editDistance("abc", "xyzabc", 2), 3, "past the cutoff");
  const tables = [
    { name: "incident" },
    { name: "incident_task" },
    { name: "u_vendor", label: "Vendor" },
    { name: "x_acme_wo_order", label: "Work Order" },
    { name: "sys_user" },
  ];
  assert.deepEqual(suggest("incidnt", tables), ["incident"]);
  assert.deepEqual(suggest("vendor", tables), ["u_vendor"]);
  assert.deepEqual(suggest("wo_order", tables), ["x_acme_wo_order"]);
  assert.deepEqual(suggest("u_work_order", tables), ["x_acme_wo_order"]);
  assert.deepEqual(suggest("nothing_alike", tables), []);
  assert.deepEqual(suggest("incident_tsk", tables, { prefer: new Set(["incident"]) }), ["incident_task"]);
  const fields = [{ name: "u_name" }, { name: "u_game" }, { name: "u_same" }];
  assert.deepEqual(suggest("u_xame", fields, { prefer: new Set(["u_same"]) })[0], "u_same");
});

test("a table or field the script would use only on a child table names the child, and the dot-walk path is kept", () => {
  const verdict = judge(
    "var t = new GlideRecord('task');\nt.addQuery('caller_id', '681ccaf9c0a8016400b98a06818d57c7');\nvar i = new GlideRecord('incident');\ni.addQuery('caller_id.u_nick', 'x');",
  );
  const [child, walk] = kbFindings(verdict.findings);
  assert.equal(child.rule, "KB-FIELD-ON-CHILD");
  assert.deepEqual(child.suggestions, ["incident"]);
  assert.match(child.fix, /Query incident instead of task/);
  assert.equal(walk.rule, "KB-UNKNOWN-FIELD");
  assert.match(walk.message, /sys_user \(reached through caller_id\) has no field 'u_nick'/);
});

test("choice labels suggest the stored value; references suggest the display field", () => {
  const verdict = judge("var gr = new GlideRecord('incident');\ngr.addQuery('state', 'Closed');\ngr.addQuery('caller_id', 'Abel Tuter');");
  const [choice, ref] = kbFindings(verdict.findings);
  assert.deepEqual([choice.rule, choice.suggestions, choice.confidence], ["KB-CHOICE-VALUE", ["7"], undefined]);
  assert.deepEqual([ref.rule, ref.suggestions], ["KB-REFERENCE-LITERAL", ["caller_id.name"]]);
});

// B-029 (I3-SCR-02): a choice label or a display value written as the stored value is stored as
// it is given, so the record gets no choice and no reference. In write mode, on current knowledge,
// it blocks before any request, and neither --force nor a suppression comment lowers it; on stale
// or unverified knowledge, and in a script that writes nothing, it warns.
const written = (line) => `var gr = new GlideRecord('incident');\nif (gr.get('number', 'INC0010001')) {\n  ${line}\n  gr.update();\n}`;
const writeFindings = (verdict) => kbFindings(verdict.findings).filter((f) => f.rule !== "KB-STALE");

test("B-029: with current knowledge and --write, a label written into a choice field or a name into a reference blocks with the fix; the stored value and a sys_id pass", () => {
  const label = judge(written("gr.setValue('state', 'Closed');"), writing());
  const [choice] = writeFindings(label);
  assert.deepEqual(
    [label.decision, choice.rule, choice.action, choice.resolve, choice.line, choice.suggestions],
    ["block", "KB-CHOICE-VALUE", "block", "fix", 3, ["7"]],
  );
  assert.equal(choice.fix, "Write the stored value '7'.");
  assert.match(choice.message, /'Closed' is the label of a choice of incident\.state, not its stored value '7'/);
  const name = judge(written("gr.assigned_to = 'Beth Anglin';"), writing());
  const [ref] = writeFindings(name);
  assert.deepEqual([name.decision, ref.rule, ref.action, ref.resolve], ["block", "KB-REFERENCE-LITERAL", "block", "fix"]);
  assert.match(ref.fix, /setDisplayValue\('assigned_to', …\)/);
  assert.match(ref.fix, /sys_id of the sys_user record/);
  for (const line of [
    "gr.setValue('state', '7');",
    "gr.state = 7;",
    "gr.assigned_to = '681ccaf9c0a8016400b98a06818d57c7';",
    "gr.setDisplayValue('state', 'Closed');",
  ]) {
    const verdict = judge(written(line), writing());
    assert.deepEqual([verdict.decision === "block", writeFindings(verdict)], [false, []], line);
  }
  // Each form of the write, and every flag or comment that lowers other KB findings.
  for (const line of [
    "gr.state = 'Closed';",
    "gr['state'] = 'Closed';",
    "gr['st' + 'ate'] = 'Clo' + 'sed';",
    "gr.state.setValue('Closed');",
    "var v = 'Closed';\n  gr.setValue('state', v);",
    "var g = gr;\n  g.state = 'Closed';",
    "gr.state = A4S.params.x ? 'Closed' : '7';",
    "gr.getElement('state').setValue('Closed');",
    "var e = gr.state;\n  e.setValue('Closed');",
    "var e = gr.getElement('state');\n  e.setValue('Closed');",
  ]) {
    for (const over of [{}, { force: true }]) {
      const verdict = judge(written(line), writing(over));
      assert.deepEqual(
        [verdict.decision, writeFindings(verdict).map((f) => `${f.rule}:${f.action}`)],
        ["block", ["KB-CHOICE-VALUE:block"]],
        `${line} ${JSON.stringify(over)}`,
      );
    }
  }
  for (const comment of [
    "// ai4snow-disable-file KB-CHOICE-VALUE -- the user says it is right\n",
    "// ai4snow-disable-next-line KB-REFERENCE-LITERAL -- it is right\n",
  ]) {
    const script = comment + written("gr.setValue('state', 'Closed');").replace("gr.setValue", "gr.assigned_to = 'admin';\n  gr.setValue");
    const verdict = judge(
      comment.includes("next-line") ? script.replace(comment, "").replace("  gr.assigned_to", `  ${comment}  gr.assigned_to`) : script,
      writing(),
    );
    assert.equal(verdict.decision, "block", comment);
    assert.deepEqual(
      writeFindings(verdict).map((f) => f.action),
      ["block", "block"],
      comment,
    );
  }
  // Write mode without --write: a write the analyzer found (B-255).
  const unflagged = judge(written("gr.setValue('state', 'Closed');"));
  assert.deepEqual(
    writeFindings(unflagged).map((f) => `${f.rule}:${f.action}`),
    ["KB-CHOICE-VALUE:block"],
  );
});

test("B-029: the objects GlideQuery writes, a new record's fields and a GlideMultipleUpdate's value block in write mode too", () => {
  for (const script of [
    "new GlideQuery('incident').insert({ state: 'Closed', assigned_to: 'Beth Anglin' });",
    "new GlideQuery('incident').where('sys_id', '0a52d3dcd7011200f2d224837e6103f2').update({ 'state': 'Closed', assigned_to: 'Beth Anglin' });",
    "new GlideQuery('incident').where('active', true).updateMultiple({ state: 'Closed', assigned_to: 'Beth Anglin' });",
    "var gr = new GlideRecord('incident');\ngr.initialize();\ngr.state = 'Closed';\ngr.assigned_to = 'Beth Anglin';\ngr.insert();",
    "var gr = new GlideRecord('incident');\ngr.newRecord();\ngr.setValue('state', 'Closed');\ngr.setValue('assigned_to', 'Beth Anglin');\ngr.insert();",
    "var m = new GlideMultipleUpdate('incident');\nm.addQuery('active', true);\nm.setValue('state', 'Closed');\nm.setValue('assigned_to', 'Beth Anglin');\nm.execute();",
  ]) {
    const verdict = judge(script, writing({ allow: ["WRITE-UNFILTERED-BULK"] }));
    assert.deepEqual(
      [verdict.decision, writeFindings(verdict).map((f) => `${f.rule}:${f.action}`)],
      ["block", ["KB-CHOICE-VALUE:block", "KB-REFERENCE-LITERAL:block"]],
      script,
    );
  }
});

test("B-029: on stale or unverified knowledge, and in a script that writes nothing, both warn; a value that is neither a value nor a label warns with medium confidence", () => {
  const script = written("gr.setValue('state', 'Closed');\n  gr.assigned_to = 'Beth Anglin';");
  for (const options of [
    { ...writing(), stale: "build changed" },
    { ...writing(), context: { kbUnverified: true } },
  ]) {
    const verdict = judge(script, options);
    assert.deepEqual(
      writeFindings(verdict).map((f) => `${f.rule}:${f.action}`),
      ["KB-CHOICE-VALUE:warn", "KB-REFERENCE-LITERAL:warn"],
      JSON.stringify(options),
    );
    assert.notEqual(verdict.decision, "block");
  }
  const unwritten = judge("var gr = new GlideRecord('incident');\ngr.initialize();\ngr.setValue('state', 'Closed');\nreturn gr.getValue('state');");
  assert.deepEqual([unwritten.decision, writeFindings(unwritten).map((f) => `${f.rule}:${f.action}`)], ["warn", ["KB-CHOICE-VALUE:warn"]]);
  const neither = judge(written("gr.category = 'banana';"), writing());
  const [f] = writeFindings(neither);
  assert.deepEqual([neither.decision, f.rule, f.action, f.confidence], ["warn", "KB-CHOICE-VALUE", "warn", "medium"]);
  assert.match(f.message, /'banana' is neither a choice value nor a label of incident\.category/);
  assert.match(f.fix, /^Write a stored value: inquiry \(Inquiry \/ Help\), software/);
  // Stale knowledge lowers the medium one to information, as every uncertain KB finding (B-315).
  assert.deepEqual(
    writeFindings(judge(written("gr.category = 'banana';"), { ...writing(), stale: "build changed" })).map((f) => f.action),
    ["info"],
  );
});

test("B-029: a label or a name the knowledge does not prove wrong warns and says why", () => {
  for (const [script, said] of [
    [written("gr.state = 'closed';"), /It may be stored as it is: it equals a label only in other letter case\./],
    [written("gr.assigned_to = '681CCAF9C0A8016400B98A06818D57C7';"), /It may be stored as it is: it is a sys_id in capitals\./],
    [
      "var s = new GlideRecord('sys_script_include');\nif (s.get('8a4dde73c6112278017a6a4baf547aa7')) {\n  s.sys_scope = 'GLOBAL';\n  s.update();\n}",
      /in other letter case it is the global scope's sys_id 'global'/,
    ],
    [
      "var t = new GlideRecord('sys_db_object');\nif (t.get('8a4dde73c6112278017a6a4baf547aa7')) {\n  t.super_class = 'Task';\n  t.update();\n}",
      /some references to sys_db_object hold a table's name/,
    ],
  ]) {
    const found = writeFindings(judge(script, writing()));
    assert.deepEqual(
      found.map((f) => `${f.action}/${f.confidence}`),
      ["warn/medium"],
      script,
    );
    assert.match(found[0].message, said, script);
  }
  // A record of task may be an incident: a label of incident's list is no proven label of task's.
  const parent = judge("var t = new GlideRecord('task');\nif (t.get('number', 'INC0010001')) {\n  t.state = 'Closed';\n  t.update();\n}", writing());
  assert.deepEqual(
    writeFindings(parent).map((f) => `${f.action}/${f.confidence}`),
    ["warn/medium"],
  );
  // A table name and a table keyed by name are no finding.
  for (const script of [
    "var t = new GlideRecord('sys_db_object');\nif (t.get('8a4dde73c6112278017a6a4baf547aa7')) {\n  t.super_class = 'task';\n  t.update();\n}",
    "var d = new GlideRecord('sys_dictionary');\nif (d.get('8a4dde73c6112278017a6a4baf547aa7')) {\n  d.internal_type = 'string';\n  d.update();\n}",
  ])
    assert.deepEqual(writeFindings(judge(script, writing())), [], script);
});

test("B-029: past MAX_CHOICE_TABLES child tables a label is not proven, so it warns", () => {
  const wide = (n) => {
    const schema = Object.create(knowledge.schema);
    schema.descendants = (table) => (table === "incident" ? Array.from({ length: n }, (_, i) => `x_kg_child_${i}`) : knowledge.schema.descendants(table));
    return { schema, build: knowledge.build };
  };
  const found = (n) =>
    writeFindings(
      judgeScript(written("gr.state = 'Closed';"), {
        flags: flags({ write: true, reason: "r" }),
        context: { protected: false },
        includeInfo: true,
        all: true,
        knowledge: wide(n),
      }),
    );
  assert.deepEqual(
    found(kbRule.MAX_CHOICE_TABLES).map((f) => f.action),
    ["block"],
  );
  const past = found(kbRule.MAX_CHOICE_TABLES + 1);
  assert.deepEqual(
    past.map((f) => f.action),
    ["warn"],
  );
  assert.match(past[0].message, new RegExp(`incident has more than ${kbRule.MAX_CHOICE_TABLES} child tables, whose choices were not read`));
});

test("B-029: checkWriteValue is the one check of a written value (OD-42: the change set reuses it)", () => {
  const check = (table, field, value) => kbRule.checkWriteValue(table, field, value, knowledge.schema);
  assert.deepEqual(check("incident", "state", "Closed"), { kind: "label", sure: true, stored: ["7"] });
  assert.deepEqual(check("incident", "state", "closed"), { kind: "label", sure: false, stored: ["7"], doubt: "it equals a label only in other letter case" });
  assert.deepEqual(check("incident", "assigned_to", "Beth Anglin"), { kind: "display", sure: true, target: "sys_user" });
  assert.equal(check("incident", "category", "banana").kind, "unknown");
  for (const [table, field, value] of [
    ["incident", "state", "7"],
    ["incident", "state", ""],
    ["incident", "state", "NULL"],
    ["incident", "state", "javascript:gs.getProperty('x')"],
    ["incident", "assigned_to", "681ccaf9c0a8016400b98a06818d57c7"],
    ["incident", "short_description", "Closed"],
    ["incident", "u_nothing", "Closed"],
    ["sys_dictionary", "internal_type", "string"],
    ["sys_script_include", "sys_scope", "global"],
  ])
    assert.equal(check(table, field, value), undefined, `${table}.${field}=${value}`);
});

// Forms B-029 leaves open: the record's table or the value is not known where the write is.
const WRITE_VALUE_GAPS = [
  [
    "a record handed to the script's function",
    "function close(r) {\n  r.state = 'Closed';\n  r.update();\n}\nvar gr = new GlideRecord('incident');\nif (gr.get('number', 'INC0010001')) close(gr);",
    "a parameter's record has no literal table",
  ],
  ["a value read from another record", written("gr.state = A4S.params.label;"), "a value the analyzer cannot read is not checked"],
  ["a dot-walked write", written("gr.caller_id.name = 'x';"), "a write through a reference is not checked"],
  [
    "a computed name with several values",
    written("gr[A4S.params.x ? 'state' : 'category'] = 'Closed';"),
    "a name that may be several fields is read for labels only",
  ],
  ["the fields applyEncodedQuery sets", written("gr.applyEncodedQuery('state=Closed');"), "an encoded query's written values are not read"],
  ["a value in an array", written("gr.setValue('state', ['Closed']);"), "only a string or a number is a literal value"],
  [
    "a value built by a method",
    written("gr.state = ['Clo', 'sed'].join('');\n  gr.category = 'Soft'.concat('ware');\n  gr.assigned_to = String.fromCharCode(97, 100, 109, 105, 110);"),
    "the value model does not evaluate join, concat or fromCharCode",
  ],
  [
    "setValue called through call",
    written("gr.setValue.call(gr, 'state', 'Closed');"),
    "a method called through call or apply is not read as a write of its field",
  ],
];
for (const [name, script, why] of WRITE_VALUE_GAPS) {
  test(`known gap of B-029 (not refused): ${name}`, () => {
    const verdict = judge(script, writing());
    assert.ok(!writeFindings(verdict).some((f) => f.action === "block"), why);
  });
}

// FIX-012 (RETRO-718692b, findings 4 and 5): SKILL tells the agent to use `suggestions`. The name
// in other letter case comes first, a short choice code gets no guess at another code, and the
// message says what a negated condition does.
const judgeFixture = (rule, file, options) => judge(readFixture(rule, file, KB_FIXTURES).text, options);

test("did-you-mean offers a name that differs only by letter case first; only the name itself is never offered", () => {
  const tables = [{ name: "incident" }, { name: "incident_task" }, { name: "incidents" }];
  assert.deepEqual(suggest("Incident", tables), ["incident", "incidents", "incident_task"]);
  assert.equal(suggest("INCIDENT", tables, { prefer: new Set(["incidents", "incident_task"]) })[0], "incident", "names the script uses rank after it");
  assert.deepEqual(suggest("incident", tables), ["incidents", "incident_task"]);
});

test("a case-only match is no guess: a short value in other letter case gets its stored value, a short near one gets none", () => {
  const yesNo = [
    { name: "y", label: "Yes" },
    { name: "n", label: "No" },
  ];
  assert.deepEqual(suggest("Y", yesNo, { spellingFrom: 3 }), ["y"]);
  assert.deepEqual(suggest("x", yesNo, { spellingFrom: 3 }), []);
});

test("a table named by a template of the wrapper's helper is checked as its call's, one with ${…} is not (FIX-108)", () => {
  const unknown = (made) =>
    kbFindings(judge(`var gr = ${made};\ngr.setLimit(1);\ngr.query();\nreturn gr.next();`).findings).map((f) => [f.rule, f.line, f.suggestions]);
  assert.deepEqual(unknown("A4S.table`Incident`"), [["KB-UNKNOWN-TABLE", 1, ["incident", "u_incident_view"]]]);
  assert.deepEqual(unknown("A4S.table`Incident`"), unknown("A4S.table('Incident')"));
  assert.deepEqual(unknown("A4S.table`incident`"), []);
  assert.deepEqual(unknown("A4S.table`${'Incident'}`"), []);
});

test("a tag's record is its call's for the KB rules: its query, its filter and its count (FIX-108)", () => {
  const write = { flags: { write: true, reason: "r" }, target: { es: "es2021", scope: "global" } };
  const found = (script) => judge(script, write).findings.map((f) => `${f.rule}:${f.action}`);
  // A read whose query has nothing to do with the bulk write is not blocked for it.
  const read = "\nvar c = new GlideRecord('incident');\nc.addQuery('state', 'DOES NOT CONTAIN', 'Closed');\nc.setLimit(10);\nc.query();";
  const bulk = (made) => `var gr = ${made};\ngr.addQuery('state', '!=', '6');\ngr.deleteMultiple();${read}`;
  assert.deepEqual(found(bulk("A4S.table`incident`")), found(bulk("A4S.table('incident')")));
  assert.equal(judge(bulk("A4S.table`incident`"), write).decision, "warn");
  const unverified = (step) => found(`new GlideQuery('incident')${step}.where('nofield', 1).deleteMultiple();`);
  assert.deepEqual(unverified(".withAcls``"), unverified(".withAcls()"));
  assert.ok(unverified(".withAcls``").some((f) => f.startsWith("WRITE-UNVERIFIED-FILTER")));
  assert.deepEqual(found("return A4S.count`Incident`;"), found("return A4S.count('Incident');"));
  assert.ok(found("return A4S.count`Incident`;").includes("KB-UNKNOWN-TABLE:block"));
});

// FIX-142: the helper taken as a value, destructured, through a sequence or after `new`, `count` too,
// and an alias the script may have replaced, are checked as the direct form is: the table, and the
// fields of the record beside the value of no known type such a form may give instead.
const TAKEN_HELPERS = [
  ["taken", "var t = A4S.table;\n", (x) => `t(${x})`],
  ["destructured", "var { table } = A4S;\n", (x) => `table(${x})`],
  ["read through a sequence", "", (x) => `(0, A4S.table)(${x})`],
  ["on an alias made through a sequence", "var api = (0, A4S);\n", (x) => `api.table(${x})`],
  ["after new", "", (x) => `new A4S.table(${x})`],
  ["bound", "var t = A4S.table.bind(A4S);\n", (x) => `t(${x})`],
  ["taken, as a tag", "var t = A4S.table;\n", (x) => `t\`${x.slice(1, -1)}\``],
  ["on an alias the script may have replaced", "var api = A4S;\nvar self = this;\n", (x) => `api.table(${x})`],
  ["on an alias the script may have replaced, as a tag", "var api = A4S;\nvar self = this;\n", (x) => `api.table\`${x.slice(1, -1)}\``],
];
const writeRun = { flags: { write: true, reason: "r" }, target: { es: "es2021", scope: "global" } };
const kbOf = (script, options = writeRun) => kbFindings(judge(script, options).findings).map((f) => `${f.rule}:${f.action}@${f.line}`);
/** The direct form, as many lines down as `before` puts the taken one. */
const direct = (before, body) => `${"// the direct form\n".repeat(before.split("\n").length - 1)}${body}`;

test("the table and the fields of a taken or doubted helper's record are checked as the direct form's (FIX-142)", () => {
  const table = (x) => `var gr = ${x};\ngr.setLimit(1);\ngr.query();\nreturn gr.next();`;
  const fields = (x) => `var gr = ${x};\ngr.addQuery('u_nope', 'x');\ngr.setLimit(1);\ngr.query();\nreturn gr.next() ? gr.u_also_nope + '' : '';`;
  for (const [name, before, make] of TAKEN_HELPERS) {
    for (const [what, body, on, expected] of [
      ["an unknown table", table, "'x_acme_nope'", ["KB-UNKNOWN-TABLE:block"]],
      ["unknown fields", fields, "'incident'", ["KB-UNKNOWN-FIELD:block", "KB-UNKNOWN-FIELD:block"]],
    ]) {
      const taken = kbOf(`${before}${body(make(on))}`);
      assert.deepEqual(taken, kbOf(direct(before, body(`A4S.table(${on})`))), `${name}, ${what}`);
      assert.deepEqual(
        taken.map((f) => f.split("@")[0]),
        expected,
        `${name}, ${what}`,
      );
    }
  }
});

test("a check on a taken or doubted helper's record vouches for no table (FIX-142)", () => {
  // isValid() keeps a table the knowledge lacks from KB-UNKNOWN-TABLE on a read of the direct form only (FIX-123).
  const guarded = (x) => `var gr = ${x};\nif (!gr.isValid()) return 'no table';\ngr.setLimit(1);\ngr.query();\nreturn gr.next();`;
  const read = { target: { es: "es2021", scope: "global" } };
  assert.deepEqual(kbOf(guarded("A4S.table('x_acme_nope')"), read), []);
  for (const [name, before, make] of TAKEN_HELPERS.slice(0, 6)) {
    // The bound helper is EXEC-DYNAMIC-MEMBER (tier X), so that run is in write mode, which refuses the table (FIX-155).
    const action = name === "bound" ? "block" : "warn";
    assert.deepEqual(kbOf(`${before}${guarded(make("'x_acme_nope'"))}`, read), [`KB-UNKNOWN-TABLE:${action}@${before.split("\n").length}`], name);
  }
});

// FIX-141: where the wrapper's helpers may not be its own, A4S.table itself gives its record or
// anything, as FIX-142's doubted forms do: a check of it vouches for no table, and A4S.table and a
// declared alias where nothing puts them in doubt vouch as before.
test("a check on A4S.table's record where the helper may not be the wrapper's vouches for no table (FIX-141)", () => {
  const guarded = (x) => `var gr = ${x};\nif (!gr.isValid()) return 'no table';\ngr.setLimit(1);\ngr.query();\nreturn gr.next();`;
  const read = { target: { es: "es2021", scope: "global" } };
  // A write to a platform global or to a name the script does not declare is EXEC-UNMODELED's (FIX-152), a tier-X
  // finding: the run is in write mode (B-255), where the KB refusals hold as with --write (FIX-155).
  for (const [name, before, action] of [
    ["code the analyzer does not see is given A4S", "x_kg_patch(A4S);\n", "warn"],
    ["the helper is replaced", "A4S.table = x_kg_other;\n", "warn"],
    ["GlideRecord is re-pointed", "GlideRecord = x_kg_other;\n", "block"],
    ["A4S is given to a name the script does not declare, beside a call of code the analyzer does not see", "kgfixApi = A4S;\nx_kg_patch();\n", "block"],
  ]) {
    assert.deepEqual(kbOf(`${before}${guarded("A4S.table('x_acme_nope')")}`, read), [`KB-UNKNOWN-TABLE:${action}@${before.split("\n").length}`], name);
  }
  const raw = judgeScript(
    guarded("A4S.table('x_acme_nope')").replace("return 'no table';", "gs.info('no table');").replace("return gr.next();", "gs.info(gr.next());"),
    {
      flags: flags(),
      context: { protected: false },
      includeInfo: true,
      all: true,
      target: read.target,
      knowledge,
      raw: true,
    },
  );
  assert.deepEqual(
    kbFindings(raw.findings).map((f) => `${f.rule}:${f.action}@${f.line}`),
    ["KB-UNKNOWN-TABLE:warn@1"],
    "with --raw",
  );
  assert.deepEqual(kbOf(guarded("A4S.table('x_acme_nope')"), read), []);
  assert.deepEqual(kbOf(`var api = A4S;\n${guarded("api.table('x_acme_nope')")}`, read), []);
});

// FIX-227: there a declared alias of A4S vouches for nothing either, in every form the value model follows.
const HANDED_ALIASES = [
  ["var", "var api = A4S;\n"],
  ["a second declaration", "var api = A4S;\nvar api = A4S;\n"],
  ["an assignment", "var api;\napi = A4S;\n"],
  ["a chain of aliases", "var first = A4S;\nvar api = first;\n"],
];
test("a check on a declared alias's record vouches for no table or field where A4S is given to an undeclared name and unseen code runs (FIX-227)", () => {
  const read = { target: { es: "es2021", scope: "global" } };
  const valid = "var gr = api.table('x_acme_nope');\nif (!gr.isValid()) return 'no table';\ngr.setLimit(1);\ngr.query();\nreturn gr.next();";
  const byKey = valid.replace("var gr", "var check = 'isValid';\nvar gr").replace("gr.isValid()", "gr[check]()");
  const field = "var gr = api.table('incident');\nif (gr.isValidField('u_nope')) gr.addQuery('u_nope', '1');\ngr.setLimit(1);\ngr.query();\nreturn gr.next();";
  // The analysis of a read: a write to an undeclared name is EXEC-UNMODELED's, so a judged run is in write mode, where isValid() exempts no table at all (FIX-123).
  const rules = (script) => [...new Set(kbFindings(analyzeScript(script, { knowledge }).findings).map((f) => f.rule))];
  for (const [name, alias] of HANDED_ALIASES) {
    for (const [body, finding] of [
      [valid, "KB-UNKNOWN-TABLE"],
      [byKey, "KB-UNKNOWN-TABLE"],
      [field, "KB-UNKNOWN-FIELD"],
    ]) {
      assert.deepEqual(rules(`kgfixApi = A4S;\nx_kg_patch();\n${alias}${body}`), [finding], `${name}\n${body}`);
      // Without the hand-off, or without the unseen call, the check exempts as before.
      for (const before of ["", "x_kg_patch();\n", "kgfixApi = A4S;\n"]) assert.deepEqual(rules(`${before}${alias}${body}`), [], `${name}, ${before}\n${body}`);
    }
    // The judged run's finding no longer names the check as one the script relies on, and an unknown field stays refused.
    const handed = kbFindings(judge(`kgfixApi = A4S;\nx_kg_patch();\n${alias}${valid}`, read).findings);
    assert.deepEqual(
      handed.map((f) => [f.rule, f.action, /The script checks that it exists/.test(f.message)]),
      [["KB-UNKNOWN-TABLE", "block", false]],
      name,
    );
    assert.deepEqual(kbOf(`kgfixApi = A4S;\n${alias}${field}`, read), [], name);
    assert.equal(kbOf(`kgfixApi = A4S;\nx_kg_patch();\n${alias}${field}`, read)[0]?.split("@")[0], "KB-UNKNOWN-FIELD:block", name);
  }
});

test("a count through a taken or destructured helper is checked as A4S.count's (FIX-142)", () => {
  for (const [name, before, count] of [
    ["taken", "var c = A4S.count;\n", "c"],
    ["destructured", "var { count: c } = A4S;\n", "c"],
    ["read through a sequence", "", "(0, A4S.count)"],
    ["after new", "", "new A4S.count"],
  ]) {
    for (const args of ["'x_acme_nope'", "'incident', 'active=true^Assignment group=network'"]) {
      const taken = kbOf(`${before}return ${count}(${args});`);
      assert.deepEqual(taken, kbOf(direct(before, `return A4S.count(${args});`)), `${name}: ${args}`);
      assert.ok(taken.length > 0, `${name}: ${args}`);
    }
  }
});

test("a table .bind may have given either helper in a choice is checked as its call's (FIX-142)", () => {
  const table =
    "var t = A4S.params.p ? A4S.table.bind(null, 'x_acme_nope') : A4S.table;\nvar gr = t('incident');\ngr.setLimit(1);\ngr.query();\nreturn gr.next();";
  assert.deepEqual(kbOf(table), ["KB-UNKNOWN-TABLE:block@1"]);
  assert.deepEqual(kbOf("var c = A4S.params.p ? A4S.count.bind(null, 'x_acme_nope') : A4S.count;\nreturn c('incident');"), ["KB-UNKNOWN-TABLE:block@1"]);
});

test("what a function given to a stream's map by a tag returns is not followed, as its call's (FIX-108)", () => {
  // The rows deleted are the first query's, whose negated condition the analyzer cannot read.
  const mapped = (map) =>
    judge(
      `var last;\nnew GlideQuery('incident').where('assigned_to', '!=', A4S.params.u).select('sys_id').forEach(function (r) { last = r.sys_id; });\n` +
        `var kept = new GlideQuery('sys_user').where('active', true).select('sys_id')${map}.toArray(100);\n` +
        "new GlideQuery('problem').where('sys_id', 'IN', kept).deleteMultiple();",
      { flags: { write: true, reason: "r" }, target: { es: "es2021", scope: "global" } },
    ).findings.some((f) => f.rule === "KB-UNREAD-CONDITION" && f.action === "block");
  assert.equal(mapped(".map`${function (row) { return last; }}`"), true);
  assert.equal(mapped(".map(function (row) { return last; })"), true);
  assert.equal(mapped(""), false);
});

test("a table named in other letter case gets that table as its first suggestion, and is still checked and refused with --write", () => {
  const verdict = judgeFixture("KB-UNKNOWN-TABLE", "pos-case.js");
  const findings = kbFindings(verdict.findings);
  assert.deepEqual(
    findings.map((f) => [f.rule, f.action, f.line, f.suggestions]),
    [
      ["KB-UNKNOWN-TABLE", "warn", 4, ["incident", "u_incident_view"]],
      ["KB-UNKNOWN-TABLE", "warn", 8, ["sys_user", "sys_user_role", "sys_user_group"]],
      ["KB-UNKNOWN-TABLE", "warn", 10, ["incident", "u_incident_view"]],
    ],
  );
  assert.match(findings[0].fix, /^Did you mean incident or u_incident_view\? /);
  assert.deepEqual(verdict.schemaAssertions, { INCIDENT: [], Incident: [], Sys_User: [] });
  assert.deepEqual(verdict.schemaSuggestions.Incident, ["incident", "u_incident_view"]);
  const write = judge("var gr = new GlideRecord('Incident');\ngr.addQuery('active', false);\ngr.deleteMultiple();", { flags: { write: true, reason: "r" } });
  assert.deepEqual([write.decision, kbFindings(write.findings).map((f) => `${f.rule}:${f.action}`)], ["block", ["KB-UNKNOWN-TABLE:block"]]);
});

test("an unknown short choice code gets no guess at another code; a longer value keeps its case, spelling and label matches", () => {
  const findings = kbFindings(judgeFixture("KB-CHOICE-VALUE", "pos-unknown-value.js").findings);
  assert.deepEqual(
    findings.map((f) => [f.rule, f.action, f.line, f.suggestions]),
    [
      ["KB-CHOICE-VALUE", "warn", 7, undefined],
      ["KB-CHOICE-VALUE", "warn", 9, undefined],
      ["KB-CHOICE-VALUE", "warn", 11, undefined],
      ["KB-CHOICE-VALUE", "warn", 13, ["inquiry"]],
      ["KB-CHOICE-VALUE", "warn", 15, ["software"]],
      ["KB-CHOICE-VALUE", "warn", 17, ["2"]],
    ],
  );
  assert.match(findings[0].message, /'9' is not a choice value of incident\.state/);
  // The fix still lists the stored values with their labels, to choose from.
  assert.equal(findings[0].fix, "Use a stored value: 1 (New), 2 (In Progress), 3 (On Hold), 6 (Resolved), 7 (Closed), 8 (Canceled).");
});

test("FIX-029: a read of a parent table takes a child table's choice value; its fix says the listed values are the parent's own", () => {
  const found = (script) => kbFindings(judge(script).findings);
  // The child's value alone, with its table named, negated, in a list and in GlideQuery.
  for (const script of [
    "var ga = new GlideAggregate('task');\nga.addEncodedQuery('sys_class_name=incident^state=6');\nga.addAggregate('COUNT');\nga.query();",
    "var gr = new GlideRecord('task');\ngr.addQuery('state', '6');\ngr.query();",
    "var gr = new GlideRecord('task');\ngr.addQuery('state', '!=', '6');\ngr.query();",
    "var gr = new GlideRecord('task');\ngr.addQuery('state', 'IN', '3,6,7');\ngr.query();",
    "new GlideQuery('task').where('state', 6).count();",
  ])
    assert.deepEqual(found(script), [], script);
  const [none, ...more] = found("var gr = new GlideRecord('task');\ngr.addQuery('state', 'IN', '6,99');\ngr.query();");
  assert.deepEqual([none.rule, none.action, more.length], ["KB-CHOICE-VALUE", "warn", 0]);
  assert.match(none.message, /'99' is not a choice value of task\.state/);
  assert.equal(none.fix, "Use a stored value: 1 (New), 2 (Work in Progress), 3 (Closed Complete). Those are task's own: its child tables may have others.");
  // A child's own list is still the whole list of that child.
  assert.equal(found("var gr = new GlideRecord('incident');\ngr.addQuery('state', '99');\ngr.query();")[0].fix.includes("child tables"), false);
  // A bulk write behind the value itself reads the child's rows too; its own verdict stands. A negated one keeps its warning.
  const bulk = (op) => judge(`var gr = new GlideRecord('task');\ngr.addQuery('state', '${op}', '6');\ngr.query();\ngr.deleteMultiple();`);
  assert.deepEqual([bulk("=").decision, kbFindings(bulk("=").findings)], ["block", []]);
  assert.deepEqual([bulk("!=").decision, kbFindings(bulk("!=").findings).map((f) => f.rule)], ["block", ["KB-CHOICE-VALUE"]]);
  // A parent's label is still a label.
  assert.deepEqual(found("var gr = new GlideRecord('task');\ngr.addQuery('state', 'Work in Progress');\ngr.query();")[0].suggestions, ["2"]);
});

test("FIX-029: a read of a reference that may hold names is told it may match no record; sys_dictionary.reference takes a table's name", () => {
  const found = (table, query) =>
    kbFindings(judge(`var gr = new GlideRecord('${table}');\ngr.addEncodedQuery('${query}');\ngr.query();`).findings).map((f) => [
      f.rule,
      f.action,
      f.message.slice(f.message.indexOf("; '") + 2),
      f.fix,
      f.suggestions,
    ]);
  assert.deepEqual(found("sys_dictionary", "internal_type=reference^reference=sys_user"), []);
  assert.deepEqual(found("sys_dictionary", "reference!=sys_user"), []);
  assert.deepEqual(found("sys_dictionary", "referenceINsys_user,incident"), []);
  const byName = "Compare with the table's name.";
  assert.deepEqual(found("sys_dictionary", "reference=User"), [
    ["KB-REFERENCE-LITERAL", "warn", "'User' is no table's name in the knowledge, so it may match no record.", byName, undefined],
  ]);
  assert.deepEqual(found("sys_dictionary", "reference=Sys_User"), [
    [
      "KB-REFERENCE-LITERAL",
      "warn",
      "'Sys_User' is the table name 'sys_user' in other letter case, so it may match no record.",
      "Compare with the table's name 'sys_user'.",
      undefined,
    ],
  ]);
  // Which of the two another reference to sys_db_object holds, the knowledge does not tell.
  const either = "If super_class holds table names, compare the table's name; otherwise look the record up and use its sys_id.";
  assert.deepEqual(found("sys_db_object", "super_class=task"), [
    ["KB-REFERENCE-LITERAL", "warn", "'task' is a table's name, so it may match no record.", either, ["super_class.name"]],
  ]);
  assert.deepEqual(found("sys_db_object", "super_class!=Tables"), [
    ["KB-REFERENCE-LITERAL", "warn", "'Tables' is neither, so it may exclude no row.", either, ["super_class.name"]],
  ]);
  assert.equal(found("sys_db_object", "super_class=Task")[0][2], "'Task' is the table name 'task' in other letter case, so it may match no record.");
  // A sys_id in capitals is still told as one.
  assert.match(found("sys_db_object", "super_class=0123456789ABCDEF0123456789ABCDEF")[0][2], /is one in capitals/);
});

test("KB-REFERENCE-LITERAL says what a value that is no sys_id does to its condition: a negated one excludes nothing", () => {
  const said = (f) => [f.rule, f.action, f.line, f.suggestions, f.message.slice(f.message.indexOf("; '") + 2)];
  const everyRow = (path) => `so the condition excludes nothing: it matches every row whose ${path} has a value.`;
  assert.deepEqual(kbFindings(judgeFixture("KB-REFERENCE-LITERAL", "pos-negated.js").findings).map(said), [
    ["KB-REFERENCE-LITERAL", "warn", 6, ["assigned_to.name"], `'admin' is not one, ${everyRow("assigned_to")}`],
    ["KB-REFERENCE-LITERAL", "warn", 8, ["assigned_to.name"], `'admin' is not one, ${everyRow("assigned_to")}`],
    ["KB-REFERENCE-LITERAL", "warn", 8, ["assigned_to.name"], `'guest' is not one, ${everyRow("assigned_to")}`],
    ["KB-REFERENCE-LITERAL", "warn", 10, ["assigned_to.name"], "'admin' is not one, so it excludes no row."],
    ["KB-REFERENCE-LITERAL", "warn", 12, ["assigned_to.name"], "'admin' is not one, so no record matches it."],
    ["KB-REFERENCE-LITERAL", "warn", 16, ["caller_id.manager.name"], `'admin' is not one, ${everyRow("caller_id.manager")}`],
  ]);
  // `=`, and a list of display values only, still match no record.
  const eq = "var gr = new GlideRecord('incident');\ngr.addQuery('assigned_to', 'admin');\ngr.addEncodedQuery('assigned_toINadmin,guest');";
  assert.deepEqual(
    kbFindings(judge(eq).findings).map((f) => f.message.slice(f.message.indexOf("; '") + 2)),
    [
      "'admin' is not one, so the condition matches no record.",
      "'admin' is not one, so the condition matches no record.",
      "'guest' is not one, so the condition matches no record.",
    ],
  );
});

test("KB-REFERENCE-LITERAL: a list value left unchecked (empty, NULL, javascript:) may match, so only the display value beside it is void", () => {
  const script = [
    "var gr = new GlideRecord('incident');",
    "gr.addQuery('assigned_to', 'NOT IN', 'admin,javascript:gs.getUserID()');",
    "gr.addQuery('assigned_to', 'NOT IN', 'guest,NULL');",
    "gr.addQuery('assigned_to', 'IN', 'admin,');",
    "gr.setLimit(1);",
    "gr.query();",
    "return gr.next();",
  ].join("\n");
  assert.deepEqual(
    kbFindings(judge(script).findings).map((f) => [f.rule, f.line, f.message.slice(f.message.indexOf("; '") + 2)]),
    [
      ["KB-REFERENCE-LITERAL", 2, "'admin' is not one, so it excludes no row."],
      ["KB-REFERENCE-LITERAL", 3, "'guest' is not one, so it excludes no row."],
      ["KB-REFERENCE-LITERAL", 4, "'admin' is not one, so no record matches it."],
    ],
  );
});

test("a value's script's bulk write on an unknown field is WRITE-UNVERIFIED-FILTER too, never joined to another script's record (FIX-266)", () => {
  const purge = (field) => `var gr = new GlideRecord('incident'); gr.addQuery('${field}', 1); gr.deleteMultiple();`;
  const inValue = (body) =>
    `var q = new GlideRecord('incident'); q.addQuery('caller_id', ${JSON.stringify(`javascript:${body}`)}); q.setLimit(1); q.query(); q.next();`;
  const unverified = (script) =>
    judge(script, { flags: { write: true, reason: "r", allow: ["EXEC-QUERY-SCRIPT:incident"] } }).findings.filter((f) => f.rule === "WRITE-UNVERIFIED-FILTER");
  assert.equal(unverified(inValue(purge("u_typo"))).length, 1);
  assert.equal(unverified(inValue(purge("active"))).length, 0);
  // The two scripts' records may have the same key: one's unknown field says nothing of the other's write.
  const reads = "var gr = new GlideRecord('incident'); gr.addQuery('u_typo', 1); gr.setLimit(1); gr.query(); gr.next();";
  assert.equal(unverified(`${inValue(purge("active"))}\n${reads}`).length, 0);
  assert.equal(unverified(`${inValue(reads)}\n${purge("active")}`).length, 0);
});

test("an unknown filter field on a bulk write's binding adds WRITE-UNVERIFIED-FILTER", () => {
  for (const filter of ["gr.addQuery('u_typo', 1);", "gr.addEncodedQuery('category=software');"]) {
    const table = filter.includes("category") ? "task" : "incident";
    const verdict = judge(`var gr = new GlideRecord('${table}');\n${filter}\ngr.deleteMultiple();`, { flags: { write: true, reason: "r" } });
    assert.ok(
      verdict.findings.some((f) => f.rule === "WRITE-UNVERIFIED-FILTER" && f.line === 3),
      filter,
    );
  }
});

// FIX-095 (FIX-012's negated-literal-bulk-write draft): a negated condition whose value its field
// cannot hold, by the knowledge, excludes nothing, so a bulk write over it reaches every row the
// other conditions select. --write refuses it as FIX-008's literal, and --force does not lift it;
// without knowledge of the field the rule stays as it is.
const writing = (extra = {}) => ({ flags: { write: true, reason: "r", ...extra } });
const unknowing = (script, extra = {}) =>
  judgeScript(script, { flags: flags({ write: true, reason: "r", ...extra }), context: { protected: false }, includeInfo: true, all: true });
const NEGATED_BULK = {
  "KB-REFERENCE-LITERAL": [
    ["!=", "gr.addQuery('assigned_to', '!=', 'admin');"],
    ["NOT IN, a string list", "gr.addQuery('assigned_to', 'NOT IN', 'admin,guest');"],
    ["NOT IN, an array", "gr.addQuery('assigned_to', 'NOT IN', ['admin', 'guest']);"],
    ["NOT LIKE", "gr.addQuery('assigned_to', 'NOT LIKE', 'admin');"],
    ["DOES NOT CONTAIN", "gr.addQuery('assigned_to', 'DOES NOT CONTAIN', 'admin');"],
    ["encoded !=", "gr.addEncodedQuery('active=true^assigned_to!=admin');"],
    ["encoded NOT IN", "gr.addEncodedQuery('active=true^assigned_toNOT INadmin,guest');"],
    ["encoded NOT LIKE", "gr.addEncodedQuery('active=true^assigned_toNOT LIKEadmin');"],
    ["encoded NOTLIKE", "gr.addEncodedQuery('active=true^assigned_toNOTLIKEadmin');"],
    ["GlideQuery !=", ".where('assigned_to', '!=', 'admin')"],
    ["GlideQuery NOT IN, an array", ".where('assigned_to', 'NOT IN', ['admin', 'guest'])"],
    ["GlideQuery DOES NOT CONTAIN", ".where('assigned_to', 'DOES NOT CONTAIN', 'admin')"],
  ],
  "KB-CHOICE-VALUE": [
    ["!=", "gr.addQuery('state', '!=', 'Closed');"],
    ["!=, text a whole number cannot hold", "gr.addQuery('state', '!=', 'Pending');"],
    ["NOT IN, a string list", "gr.addQuery('state', 'NOT IN', 'Closed,Canceled');"],
    ["NOT IN, an array", "gr.addQuery('state', 'NOT IN', ['Closed', 'Canceled']);"],
    ["NOT LIKE", "gr.addQuery('state', 'NOT LIKE', 'Closed');"],
    ["DOES NOT CONTAIN", "gr.addQuery('state', 'DOES NOT CONTAIN', 'Closed');"],
    ["encoded !=", "gr.addEncodedQuery('active=true^state!=Closed');"],
    ["encoded NOT IN", "gr.addEncodedQuery('active=true^stateNOT INClosed,Canceled');"],
    ["encoded NOT LIKE", "gr.addEncodedQuery('active=true^stateNOT LIKEClosed');"],
    ["encoded NOTLIKE", "gr.addEncodedQuery('active=true^stateNOTLIKEClosed');"],
    ["GlideQuery !=", ".where('state', '!=', 'Closed')"],
    ["GlideQuery NOT IN, an array", ".where('state', 'NOT IN', ['Closed', 'Canceled'])"],
    ["GlideQuery DOES NOT CONTAIN", ".where('state', 'DOES NOT CONTAIN', 'Closed')"],
  ],
};
/** The condition on line 2 of a GlideRecord script (1 of a GlideQuery one), then deleteMultiple() or updateMultiple(). */
const bulkScripts = (condition) =>
  condition.startsWith(".")
    ? [
        `var q = new GlideQuery('incident')${condition};\nq.deleteMultiple();`,
        `var q = new GlideQuery('incident')${condition};\nq.updateMultiple({ priority: 1 });`,
      ]
    : [
        `var gr = new GlideRecord('incident');\n${condition}\ngr.deleteMultiple();`,
        `var gr = new GlideRecord('incident');\n${condition}\ngr.setValue('priority', 1);\ngr.updateMultiple();`,
      ];

for (const [rule, forms] of Object.entries(NEGATED_BULK)) {
  for (const [form, condition] of forms) {
    test(`FIX-095: ${rule}, ${form}: with knowledge --write refuses deleteMultiple() and updateMultiple(), --force too; without, the rule stays as it is`, () => {
      const line = condition.startsWith(".") ? 1 : 2;
      for (const script of bulkScripts(condition)) {
        const shape = (verdict) => verdict.findings.filter((f) => f.rule === rule).map((f) => `${f.action}@${f.line}`);
        for (const extra of [{}, { force: true }]) {
          const verdict = judge(script, writing(extra));
          const found = verdict.findings.filter((f) => f.rule === rule);
          assert.ok(found.length > 0, `${script} ${JSON.stringify(extra)}: no ${rule}`);
          assert.deepEqual(
            [verdict.decision, verdict.forced, [...new Set(shape(verdict))]],
            ["block", [], [`block@${line}`]],
            `${script} ${JSON.stringify(extra)}`,
          );
          for (const f of found) assert.match(f.message, / reaches every row the other conditions select\.$/, script);
        }
        // Without --write the bulk write waits for --write, and the run is in write mode all the
        // same (B-255): the finding is refused there too (FIX-155).
        assert.deepEqual([...new Set(shape(judge(script)))], [`block@${line}`], script);
        const unknown = unknowing(script);
        assert.deepEqual([shape(unknown), unknown.decision === "block"], [[], false], `${script}, without knowledge`);
      }
    });
  }
}

test("FIX-095: with knowledge assigned_to != 'admin' blocks deleteMultiple() and updateMultiple(); the same filter with a sys_id passes, and = keeps today's warning", () => {
  const filter = (op, value) => `var gr = new GlideRecord('incident');\ngr.addQuery('assigned_to', '${op}', '${value}');\n`;
  const writes = ["gr.deleteMultiple();", "gr.setValue('priority', 1);\ngr.updateMultiple();"];
  const kb = (verdict) => kbFindings(verdict.findings).map((f) => `${f.rule}:${f.action}`);
  for (const bulk of writes) {
    const refused = judge(filter("!=", "admin") + bulk, writing());
    assert.deepEqual([refused.decision, kb(refused)], ["block", ["KB-REFERENCE-LITERAL:block"]], bulk);
    assert.match(refused.next, /^Fix the 1 finding\(s\) with resolve=fix/);
    const sysId = judge(filter("!=", "681ccaf9c0a8016400b98a06818d57c7") + bulk, writing());
    assert.deepEqual([sysId.decision, kb(sysId)], ["warn", []], bulk);
    // `=` with a display value matches no record: the write is narrower, as today.
    for (const op of ["=", "IN"]) {
      const narrower = judge(filter(op, "admin") + bulk, writing());
      assert.deepEqual([narrower.decision, kb(narrower)], ["warn", ["KB-REFERENCE-LITERAL:warn"]], `${op} ${bulk}`);
      assert.match(narrower.findings.find((f) => f.rule === "KB-REFERENCE-LITERAL").message, /so the condition matches no record\.$/);
    }
  }
});

test("FIX-095: a value the field can hold is no finding on a bulk write; one the knowledge proves no row holds, or does not prove that one holds (FIX-120), is refused", () => {
  const bulk = (condition) => judge(`var gr = new GlideRecord('incident');\n${condition}\ngr.deleteMultiple();`, writing());
  const kb = (verdict) => kbFindings(verdict.findings).map((f) => `${f.rule}:${f.action}`);
  for (const [held, empty, doubt] of [
    ["gr.addQuery('assigned_to', 'NOT LIKE', 'abc');", "gr.addQuery('assigned_to', 'NOT LIKE', 'abcg');", "gr.addQuery('assigned_to', 'NOT LIKE', 'abc_');"],
    [
      "gr.addQuery('assigned_to', 'DOES NOT CONTAIN', '0123456789ABCDEFabcdef');",
      "gr.addQuery('assigned_to', 'DOES NOT CONTAIN', '0123456789abcdef0123456789abcdef0');",
      "gr.addQuery('assigned_to', 'DOES NOT CONTAIN', '0123456789abcdef%0123456789abcdef');",
    ],
    // Whether `%` and `_` are wildcards is not known: a value that matches only through them may exclude no row.
    [
      "gr.addQuery('assigned_to', 'NOT LIKE', '0123456789abcdef');",
      "gr.addQuery('assigned_to', 'NOT LIKE', 'admin%');",
      "gr.addQuery('assigned_to', 'NOT LIKE', '0123%');",
    ],
    [
      "gr.addQuery('category', 'NOT LIKE', 'SOFT');",
      "gr.addQuery('category', 'NOT LIKE', 'Inquiry / Help');",
      "gr.addQuery('category', 'NOT LIKE', 'soft ware');",
    ],
    [
      "gr.addQuery('category', 'DOES NOT CONTAIN', 'TWOR');",
      "gr.addQuery('category', 'DOES NOT CONTAIN', 'Inquiry / Help');",
      "gr.addQuery('category', 'DOES NOT CONTAIN', 'net_ork');",
    ],
    ["gr.addQuery('state', 'NOT IN', ['6', '7']);", "gr.addQuery('state', 'NOT IN', ['6', 'Closed']);", "gr.addQuery('state', 'NOT IN', ['6', '9']);"],
    // A whole-number field holds no other text; a number it holds may be an inactive choice.
    ["gr.addQuery('state', '!=', 7);", "gr.addQuery('state', '!=', 'Pending');", "gr.addQuery('state', '!=', 77);"],
    ["gr.addQuery('state', 'NOT LIKE', '7');", "gr.addQuery('state', 'NOT LIKE', '7.0');", "gr.addQuery('state', 'NOT LIKE', '9');"],
    ["gr.addQuery('state', '!=', '7');", "gr.addQuery('state', '!=', '7 days');", "gr.addQuery('state', '!=', '7.0');"],
  ]) {
    assert.deepEqual([bulk(held).decision, kb(bulk(held))], ["warn", []], held);
    assert.deepEqual([bulk(empty).decision, [...new Set(kb(bulk(empty)))].length], ["block", 1], empty);
    // Not proven to exclude a row: refused too (FIX-120), in words that say so.
    const unproven = bulk(doubt);
    assert.deepEqual([unproven.decision, [...new Set(kb(unproven))].length], ["block", 1], doubt);
    for (const f of kbFindings(unproven.findings)) assert.match(f.message, /\. Unless .*, it excludes no row\. If so, /, doubt);
  }
});

test("FIX-095: a read and a single-row write keep today's verdict; a write in a loop over the same query is refused", () => {
  const query =
    "var gr = new GlideRecord('incident');\ngr.addQuery('assigned_to', '!=', 'admin');\ngr.addQuery('category', 'DOES NOT CONTAIN', 'Inquiry / Help');\ngr.query();\n";
  const kb = (verdict) => kbFindings(verdict.findings).map((f) => `${f.rule}:${f.action}@${f.line}`);
  // A read: != warns as before FIX-095, and a text match gets no finding, as before.
  const read = judge(`${query}return gr.next();`, writing());
  assert.deepEqual([read.decision, kb(read)], ["warn", ["KB-REFERENCE-LITERAL:warn@2"]]);
  for (const single of [
    "if (gr.next()) gr.update();",
    "if (gr.next()) A4S.mustUpdate(gr);",
    "if (gr.next()) {\n  gr.setValue('priority', 1);\n  gr.update();\n}",
  ]) {
    const verdict = judge(query + single, writing());
    assert.deepEqual([verdict.decision, kb(verdict)], ["warn", ["KB-REFERENCE-LITERAL:warn@2"]], single);
  }
  // An Optional calls its function once at most: a single-row write (review round 1). Through a
  // variable that may hold a stream, it counts as run for each row.
  const drop = "(function (row) {\n  var d = new GlideRecord('incident');\n  if (d.get(row.sys_id)) d.deleteRecord();\n  return true;\n});";
  const one = "new GlideQuery('incident').where('assigned_to', '!=', 'admin').selectOne('sys_id')";
  for (const [script, decision] of [
    [`${one}.ifPresent${drop}`, "warn"],
    [`${one}.map${drop}`, "warn"],
    [`var o = ${one};\no.filter${drop}`, "warn"],
    [`var o = ${one};\nif (A4S.params.all) o = new GlideQuery('incident').where('assigned_to', '!=', 'admin').select('sys_id');\no.map${drop}`, "block"],
  ]) {
    const verdict = judge(script, writing());
    assert.deepEqual([verdict.decision, kb(verdict)], [decision, [`KB-REFERENCE-LITERAL:${decision}@1`]], script);
  }
  // A member of a value that is no record, under a key the analyzer cannot read, is no write.
  const listed = judge(`${query}var names = ['a', 'b'];\nvar out = [];\nwhile (gr.next()) out.push(names[out.length % 2]);\nreturn out;`, writing());
  assert.deepEqual([listed.decision, kb(listed)], ["warn", ["KB-REFERENCE-LITERAL:warn@2"]]);
  // Another query's writes do not reach this one's rows.
  const other =
    "var p = new GlideRecord('problem');\np.addQuery('active', true);\np.query();\nwhile (p.next()) {\n  p.setValue('state', 3);\n  p.update();\n}\n";
  const apart = judge(`${query}${other}var n = new GlideRecord('task');\nn.addQuery('active', false);\nn.deleteMultiple();\nreturn gr.next();`, writing());
  assert.deepEqual([apart.decision, kb(apart)], ["warn", ["KB-REFERENCE-LITERAL:warn@2"]]);
  for (const loop of ["while (gr.next()) gr.deleteRecord();", "while (gr.next()) A4S.mustUpdate(gr);"]) {
    const verdict = judge(query + loop, writing());
    assert.deepEqual([verdict.decision, kb(verdict)], ["block", ["KB-REFERENCE-LITERAL:block@2", "KB-CHOICE-VALUE:block@3"]], loop);
  }
});

test("FIX-095: the finding names the write and what it reaches: every row, or the rows a value was to exclude; `may` where the analyzer cannot tell", () => {
  const said = (script) => kbFindings(judge(script, writing()).findings).map((f) => f.message.slice(f.message.indexOf("; '") + 2));
  assert.deepEqual(
    said("var gr = new GlideRecord('incident');\ngr.addQuery('assigned_to', 'NOT IN', '681ccaf9c0a8016400b98a06818d57c7,admin');\ngr.deleteMultiple();"),
    ["'admin' is not one, so it excludes no row. So deleteMultiple() on line 3 also reaches the rows 'admin' was to exclude."],
  );
  assert.deepEqual(
    said("var gr = new GlideRecord('incident');\ngr.addQuery('assigned_to', 'NOT LIKE', 'admin');\ngr.query();\nwhile (gr.next()) gr.deleteRecord();"),
    [
      "'admin' cannot be part of one, so compared with the stored value the condition excludes nothing: it matches every row whose assigned_to has a value. So deleteRecord() on line 4, run for each row, reaches every row the other conditions select.",
    ],
  );
  assert.deepEqual(
    said("function wipe(r) {\n  r.deleteMultiple();\n}\nvar gr = new GlideRecord('incident');\ngr.addQuery('assigned_to', '!=', 'admin');\nwipe(gr);"),
    [
      "'admin' is not one, so the condition excludes nothing: it matches every row whose assigned_to has a value. So deleteMultiple() on line 2 may reach every row the other conditions select.",
    ],
  );
  const choice = kbFindings(
    judge("var gr = new GlideRecord('incident');\ngr.addQuery('state', 'NOT IN', ['6', 'Closed']);\ngr.deleteMultiple();", writing()).findings,
  );
  assert.deepEqual(
    choice.map((f) => [f.rule, f.message, f.suggestions]),
    [
      [
        "KB-CHOICE-VALUE",
        "addQuery('state'): 'Closed' is the label of a choice of incident.state; the stored value is '7'. Compared with the stored values, 'Closed' excludes no row, so deleteMultiple() on line 3 also reaches the rows 'Closed' was to exclude.",
        ["7"],
      ],
    ],
  );
  assert.match(
    kbFindings(judge("var gr = new GlideRecord('incident');\ngr.addQuery('state', '!=', 'Pending');\ngr.deleteMultiple();", writing()).findings)[0].message,
    /^addQuery\('state'\): 'Pending' is not a choice value of incident\.state in the knowledge \(.*\)\. Compared with the stored values, the condition excludes nothing, so deleteMultiple\(\) on line 3 reaches every row the other conditions select\.$/,
  );
  // mustUpdate on a value the analyzer cannot type is the wrapper's helper, as the write rule counts it (review round 2).
  assert.deepEqual(
    said(
      "function save(h, r) {\n  h.mustUpdate(r);\n}\nvar gr = new GlideRecord('incident');\ngr.addQuery('assigned_to', '!=', 'admin');\ngr.query();\nwhile (gr.next()) {\n  gr.setValue('priority', 1);\n  save(A4S, gr);\n}",
    ),
    [
      "'admin' is not one, so the condition excludes nothing: it matches every row whose assigned_to has a value. So h.mustUpdate() on line 2, run for each row, may reach every row the other conditions select.",
    ],
  );
  // So is one on what a tag returned, called or taken without a call (FIX-108).
  const rows = "var gr = new GlideRecord('incident');\ngr.addQuery('assigned_to', '!=', 'admin');\ngr.query();\nvar h = A4S.table`incident`;\n";
  for (const loop of ["while (gr.next()) h.mustUpdate(gr);", "var save = h.mustUpdate;\nwhile (gr.next()) save(gr);"])
    assert.ok(
      said(`${rows}${loop}`).some((message) => message.includes("mustUpdate() on line")),
      loop,
    );
  // A stream's callback the analyzer cannot resolve is a step it cannot place (review round 1).
  assert.deepEqual(
    said(
      "var job = {\n  drop: function (row) {\n    var d = new GlideRecord('incident');\n    if (d.get(row.sys_id)) d.deleteRecord();\n  },\n  run: function () {\n    new GlideQuery('incident').where('assigned_to', '!=', 'admin').select('sys_id').forEach(this.drop.bind(this));\n  },\n};\njob.run();",
    ),
    [
      "'admin' is not one, so the condition excludes nothing: it matches every row whose assigned_to has a value. So deleteRecord() on line 4, run for each row, may reach every row the other conditions select.",
    ],
  );
});

// FIX-095 review round 1 (F5): a value the knowledge does not prove that no row holds says what
// holds unless it is so. It is not proven to exclude a row either, so --write refuses it (FIX-120).
test("FIX-120: a value that may be held after all is refused on a bulk write, and says when it excludes no row", () => {
  // The message from the compared value on: after the reference's subject, or after `addQuery(…): `.
  const from = (m) => (m.includes("; '") ? m.slice(m.indexOf("; '") + 2) : m.slice(m.indexOf("): ") + 3));
  const tail = (script) => kbFindings(judge(script, writing()).findings).map((f) => [f.action, from(f.message)]);
  const bulk = (table, condition, write = "gr.deleteMultiple();") => `var gr = new GlideRecord('${table}');\n${condition}\n${write}`;
  const update = "gr.setValue('name', 'x');\ngr.updateMultiple();";
  const cases = [
    // A query on a parent reads its children's rows: their choice lists count.
    [
      bulk("task", "gr.addQuery('state', 'NOT IN', '6,8');", "gr.setValue('priority', 1);\ngr.updateMultiple();"),
      ["6", "8"].map(
        (v) =>
          `'${v}' is not a choice value of task.state in the knowledge (${knowledge.schema.describe()}). The choices of incident, whose rows the query reads too, have it. Unless a row of incident holds it, it excludes no row. If so, updateMultiple() on line 4 also reaches the rows '${v}' was to exclude.`,
      ),
    ],
    [
      bulk("incident", "gr.addQuery('state', '!=', '9');"),
      [
        `'9' is not a choice value of incident.state in the knowledge (${knowledge.schema.describe()}). The knowledge lists active choices only. Unless a row holds it as an inactive choice, it excludes no row. If so, deleteMultiple() on line 3 also reaches the rows '9' was to exclude.`,
      ],
    ],
    [
      bulk("incident", "gr.addQuery('category', '!=', 'Software');"),
      [
        "'Software' is the label of a choice of incident.category; the stored value is 'software'. A stored value differs from it only in letter case. Unless the comparison ignores letter case, it excludes no row. If so, deleteMultiple() on line 3 also reaches the rows 'Software' was to exclude.",
      ],
    ],
    [
      bulk("incident", "gr.addQuery('category', 'DOES NOT CONTAIN', 'net_ork');"),
      [
        `'net_ork' is part of no choice value of incident.category in the knowledge (${knowledge.schema.describe()}). A stored value holds it only if the platform reads % and _ in it as wildcards. Unless it does, it excludes no row. If so, deleteMultiple() on line 3 also reaches the rows 'net_ork' was to exclude.`,
      ],
    ],
    // A reference to sys_db_object may hold a table's name (sys_dictionary.reference does).
    [
      bulk("sys_db_object", "gr.addQuery('super_class', '!=', 'task');", update),
      [
        "'task' is no sys_id but a table's name, which some references to sys_db_object hold (sys_dictionary.reference does). Unless super_class holds names, it excludes no row. If so, updateMultiple() on line 4 also reaches the rows 'task' was to exclude.",
      ],
    ],
    [
      bulk("sys_db_object", "gr.addQuery('super_class', '!=', 'Task');", update),
      [
        "'Task' is no sys_id but a table's name in other letter case, which some references to sys_db_object hold (sys_dictionary.reference does). Unless super_class holds names and the comparison ignores letter case, it excludes no row. If so, updateMultiple() on line 4 also reaches the rows 'Task' was to exclude.",
      ],
    ],
    // The global scope's sys_id is `global`.
    [
      bulk("sys_script_include", "gr.addQuery('sys_scope', '!=', 'global');", update),
      [
        "'global' is no hex sys_id, but some sys_scope records have a name for one (the global scope's is 'global'). Unless it is a sys_scope record's sys_id, it excludes no row. If so, updateMultiple() on line 4 also reaches the rows 'global' was to exclude.",
      ],
    ],
    [
      bulk("incident", "gr.addQuery('assigned_to', '!=', '0123456789ABCDEF0123456789ABCDEF');"),
      [
        "'0123456789ABCDEF0123456789ABCDEF' is one in capitals, and a sys_id is stored in lower case. Unless the comparison ignores letter case, it excludes no row. If so, deleteMultiple() on line 3 also reaches the rows '0123456789ABCDEF0123456789ABCDEF' was to exclude.",
      ],
    ],
    // Review round 2: number text in another spelling equals a stored value as a number, and
    // `global` in other letter case may be the global scope's sys_id.
    [
      bulk("incident", "gr.addQuery('state', '!=', '+7');"),
      [
        `'+7' is not a choice value of incident.state in the knowledge (${knowledge.schema.describe()}). As a number it is the stored value '7'. Unless the comparison reads it as a number, it excludes no row. If so, deleteMultiple() on line 3 also reaches the rows '+7' was to exclude.`,
      ],
    ],
    [
      bulk("sys_script_include", "gr.addQuery('sys_scope', '!=', 'GLOBAL');", update),
      [
        "'GLOBAL' is no hex sys_id, but in other letter case it is the name some sys_scope records have for one (the global scope's is 'global'). Unless it is a sys_scope record's sys_id and the comparison ignores letter case, it excludes no row. If so, updateMultiple() on line 4 also reaches the rows 'GLOBAL' was to exclude.",
      ],
    ],
    [
      bulk("incident", "gr.addQuery('assigned_to', 'NOT LIKE', '0123%');"),
      [
        "'0123%' can be part of one only if the platform reads % and _ in it as wildcards. Unless it does, it excludes no row. If so, deleteMultiple() on line 3 also reaches the rows '0123%' was to exclude.",
      ],
    ],
  ];
  for (const [script, said] of cases)
    assert.deepEqual(
      tail(script),
      said.map((m) => ["block", m]),
      script,
    );
  // A name that is no table's is neither a sys_id nor a name: certain, and the fix covers both keys.
  const neither = kbFindings(judge(bulk("sys_db_object", "gr.addQuery('super_class', '!=', 'Tables');", update), writing()).findings);
  assert.deepEqual(
    neither.map((f) => [f.action, f.fix]),
    [["block", "If super_class holds table names, compare the table's name; otherwise look the record up and use its sys_id."]],
  );
  assert.match(
    neither[0].message,
    /'Tables' is neither, so the condition excludes nothing: it matches every row whose super_class has a value\. So updateMultiple\(\) on line 4 reaches every row/,
  );
  // A read keeps its verdict; `global` is worded as a doubt there too (FIX-012's sys-id-not-hex).
  const read = kbFindings(
    judge("var gr = new GlideRecord('sys_script_include');\ngr.addQuery('sys_scope', 'global');\ngr.setLimit(1);\ngr.query();", writing()).findings,
  );
  assert.deepEqual(
    read.map((f) => [f.action, f.message.slice(f.message.indexOf("; '") + 2)]),
    [
      [
        "warn",
        "'global' is no hex sys_id, but some sys_scope records have a name for one (the global scope's is 'global'). Unless it is a sys_scope record's sys_id, no record matches it.",
      ],
    ],
  );
});

test("FIX-095: a record's own sys_id (a GUID field) compared with names is refused on a bulk write; a read and `=` keep today's verdict", () => {
  const kb = (verdict) => kbFindings(verdict.findings).map((f) => `${f.rule}:${f.action}`);
  const refused = judge("var gr = new GlideRecord('task');\ngr.addQuery('sys_id', 'NOT IN', 'keep_a,keep_b');\ngr.deleteMultiple();", writing());
  assert.deepEqual([refused.decision, kb(refused)], ["block", ["KB-REFERENCE-LITERAL:block", "KB-REFERENCE-LITERAL:block"]]);
  assert.match(
    refused.findings.find((f) => f.rule === "KB-REFERENCE-LITERAL").message,
    /^addQuery\('sys_id'\): sys_id holds the task record's sys_id; 'keep_a' is not one, so the condition excludes nothing: it matches every row whose sys_id has a value\. So deleteMultiple\(\) on line 3 reaches every row the other conditions select\.$/,
  );
  const dotted = judge("var gr = new GlideRecord('incident');\ngr.addQuery('caller_id.sys_id', '!=', 'someone');\ngr.deleteMultiple();", writing());
  assert.deepEqual([dotted.decision, kb(dotted)], ["block", ["KB-REFERENCE-LITERAL:block"]]);
  for (const script of [
    "var gr = new GlideRecord('task');\ngr.addQuery('sys_id', 'NOT IN', 'keep_a,keep_b');\ngr.setLimit(5);\ngr.query();",
    "var gr = new GlideRecord('task');\ngr.addQuery('sys_id', 'keep_a');\ngr.deleteMultiple();",
    "var gr = new GlideRecord('task');\ngr.addQuery('sys_id', '!=', '0123456789abcdef0123456789abcdef');\ngr.deleteMultiple();",
  ]) {
    assert.deepEqual(kb(judge(script, writing())), [], script);
  }
});

test("FIX-095: a member taken under a key the analyzer cannot read counts as a write only in a script with a write it cannot rule out: a read keeps its verdict", () => {
  const query = "var gr = new GlideRecord('incident');\ngr.addQuery('assigned_to', '!=', 'admin');\ngr.setLimit(5);\ngr.query();\nvar out = [];\n";
  const read = `${query}while (gr.next()) {\n  var v = gr[A4S.params.field];\n  out.push(String(v), String(gr[A4S.params.other]));\n}\nreturn out;`;
  const kb = (verdict) => kbFindings(verdict.findings).map((f) => `${f.rule}:${f.action}`);
  // As before FIX-095: a warning without the write's words, which stale knowledge lowers, a comment suppresses and --write does not refuse.
  const plain = judge(read);
  assert.deepEqual([plain.decision, kb(plain)], ["warn", ["KB-REFERENCE-LITERAL:warn"]]);
  assert.match(plain.findings.find((f) => f.rule === "KB-REFERENCE-LITERAL").message, /it matches every row whose assigned_to has a value\.$/);
  const stale = judge(read, { stale: "the knowledge is 45 days old" });
  assert.deepEqual([stale.decision, kb(stale)], ["pass", ["KB-STALE:info", "KB-REFERENCE-LITERAL:info"]]);
  const suppressed = judge(`// ai4snow-disable-file KB-REFERENCE-LITERAL -- the user says the filter works\n${read}`);
  assert.deepEqual(
    [suppressed.decision, suppressed.suppressed.map((f) => f.rule), suppressed.findings.some((f) => f.rule === "META-SUPPRESS-UNUSED")],
    ["pass", ["KB-REFERENCE-LITERAL"], false],
  );
  assert.deepEqual(kb(judge(read, writing())), ["KB-REFERENCE-LITERAL:warn"]);
  // A write the analyzer cannot rule out: the member may be a write method of the record (fail closed).
  for (const write of [
    "while (gr.next()) Reflect.apply(gr[A4S.params.method], gr, []);",
    "var f = gr[A4S.params.method];\nwhile (gr.next()) f.call(gr);",
    "var f = gr[A4S.params.method];\nwhile (gr.next()) [1].forEach(f, gr);",
    "var n = new GlideRecord('problem');\nn.insert();\nwhile (gr.next()) out.push(String(gr[A4S.params.field]));",
  ]) {
    const verdict = judge(query + write, writing());
    // Given to forEach, the member runs with the list's elements, so it may add a condition too (FIX-120).
    const adds = write.includes("forEach") ? ["KB-UNREAD-CONDITION:block"] : [];
    assert.deepEqual([verdict.decision, kb(verdict)], ["block", ["KB-REFERENCE-LITERAL:block", ...adds]], write);
    assert.match(
      verdict.findings.find((f) => f.rule === "KB-REFERENCE-LITERAL").message,
      /So gr\[…\]\(\) on line \d+ may reach every row the other conditions select\.$/,
      write,
    );
  }
});

test("FIX-121: a call whose `this` is no record is no write: a read with one keeps its verdict", () => {
  const query = "var gr = new GlideRecord('incident');\ngr.addQuery('assigned_to', '!=', 'admin');\ngr.setLimit(5);\ngr.query();\nvar out = [];\n";
  const read = "while (gr.next()) out.push(String(gr[A4S.params.field]));\n";
  const kb = (verdict) => kbFindings(verdict.findings).map((f) => `${f.rule}:${f.action}`);
  const name = "KB-REFERENCE-LITERAL";
  const taken = "var f = gr[A4S.params.f];\n";
  const held = "var h = { each: Array.prototype.forEach, from: Array.from, set: Object.setPrototypeOf };\n";
  const reads = {
    "an arguments copy": "function copy() { return Array.prototype.slice.call(arguments); }\ncopy(1);",
    "an arguments copy by a list's method": "function copy() { return [].slice.call(arguments); }\ncopy(1);",
    null: `${taken}f.call(null, 'x');`,
    undefined: `${taken}f.apply(undefined, ['x']);`,
    "void 0": `${taken}f.call(void 0, 'x');`,
    "no this": `${taken}f.call();`,
    "a literal": `${taken}f.call('x');`,
    "a method bound to its own object": "var o = { n: 1, m: A4S.params.m };\nvar m = o.m.bind(o);",
    "a list's callback with a context": `${taken}var ctx = { n: 1 };\n[1, 2].forEach(f, ctx);`,
    "a list's callback run by call": `${taken}var ctx = { n: 1 };\nArray.prototype.forEach.call([1, 2], f, ctx);`,
    "a literal in place": `${taken}[1, 2].map(f, {});`,
    "Reflect.apply": `${taken}Reflect.apply(f, null, []);`,
    "Array.from": `${taken}Array.from([1], f, { n: 1 });`,
    "another primitive": `${taken}f.call(-1);\nf.call(!f);\nf.call('a' + 1);`,
    "a list in a variable with a context": `${taken}var l = [1];\nvar ctx = { n: 1 };\nl.forEach(f, ctx);`,
    // Review round 2: a call the analyzer resolves is not the one let pass, so nothing else of the script counts against it.
    "a callback of the script, beside a call given two values":
      "function fn(v) { return v; }\nArray.prototype.forEach.call(out, fn);\n[1].map(String, null);\nshow(out, A4S.params.z);",
    // Review round 3: members read of the literal, and of the record into another.
    "a literal whose member is read": `${taken}var ctx = { n: 1 };\n[1, 2].forEach(f, ctx);\nif (ctx.n > 1) gs.info(ctx.n);`,
    "a record's member put in a literal": `${taken}f.call(null);\nvar row = { id: gr.sys_id };\nrow.n = 1;`,
    "a list tested and copied": `${taken}f.call(null);\nif (out instanceof Array) gs.info(Array.from(out).length + Array.isArray(out) + new Array(3).length);`,
    "a call given one value": `${taken}f.call(null, out);\ngs.info('x{0}{1}', out, f);`,
    // Review round 6: a function that hands on no record, and the record under another name.
    "a helper that throws": `${taken}f.call(null);\nfunction must(v) { if (!v) throw new Error('no value'); return String(v); }\ngs.info(must(gr.number));`,
    "a count kept by a key it cannot read": `${taken}f.call(null);\nvar counts = {};\ncounts[A4S.params.k] = 1;\ncounts[A4S.params.k] += 1;\ngs.info(counts.x);`,
    "a helper that returns a text": `${taken}f.call(null);\nfunction text(v) { return String(v); }\ngs.info(text(gr.number));`,
    "a helper that returns a field": `${taken}f.call(null);\nfunction id() { return gr.getValue('number'); }\ngs.info(id());`,
    "a helper that returns a list as text": `${taken}f.call(null);\nfunction all() { return out.join(','); }\ngs.info(all());`,
    // Review round 7: what an operator chooses between is text too, and a class field of another name changes nothing.
    "a helper that returns a text or another": `${taken}f.call(null);\nfunction id(v) { return gr.getValue('number') || String(v).trim() || ''; }\ngs.info(id(1));`,
    "a helper that returns text, beside a class field": `${taken}f.call(null);\nclass J { n = 1; }\nfunction text(v) { return v.toString(); }\ngs.info(text(new J()));`,
    "the record in another variable": `${taken}f.call(null);\nvar r = gr;\ngs.info(r.number);`,
  };
  for (const [what, call] of Object.entries(reads)) {
    const script = `${query}${read}${call}`;
    for (const options of [{}, writing()]) assert.ok(kb(judge(script, options)).includes(`${name}:warn`), what);
    assert.ok(kb(judge(script, { stale: "the knowledge is 45 days old" })).includes(`${name}:info`), what);
    const suppressed = judge(`// ai4snow-disable-file ${name} -- the user says the filter works\n${script}`);
    assert.ok(suppressed.suppressed.some((f) => f.rule === name) && !kb(suppressed).some((k) => k.startsWith(name)), what);
  }
  // A `this` that may be a record: the call may run a write method of it.
  const writes = {
    "the record": `${taken}f.call(gr);`,
    "an untyped value": `${taken}f.call(A4S.params.o);`,
    "a function's parameter": `${taken}function run(o) { f.call(o); }\nrun(gr);`,
    "a method bound to a parameter": "function run(o) { return o.m.bind(o); }\nrun(gr);",
    "a variable that held a literal": `${taken}var o = {};\no = gr;\nf.call(o);`,
    "a variable that takes a value in a pattern": `${taken}var o = {};\n[o] = [gr];\nf.call(o);`,
    "a variable that a loop writes": `${taken}var o = {};\nfor (o of [gr]) f.call(o);`,
    "a choice": `${taken}f.call(A4S.params.x ? null : gr);`,
    "a literal with a prototype": `${taken}f.call({ __proto__: gr });`,
    "a literal given a prototype": `${taken}var o = {};\no.__proto__ = gr;\nf.call(o);`,
    "a literal given a prototype by a key": `${taken}var o = {};\no[A4S.params.k] = gr;\nf.call(o);`,
    "a literal given a prototype by a call": `${taken}var o = {};\nObject.setPrototypeOf(o, gr);\nf.call(o);`,
    "a variable written through the global object": `${taken}var o = {};\nthis.o = gr;\nf.call(o);`,
    "a spread": `${taken}f.call(...[gr]);`,
    "a callback's spread": `${taken}[1].forEach(f, ...[gr]);`,
    "a callback's record": `${taken}[1].forEach(f, gr);`,
    "a callback's record, run by call": `${taken}Array.prototype.forEach.call([1], f, gr);`,
    "Array.from": `${taken}Array.from([1], f, gr);`,
    "Reflect.apply": `${taken}Reflect.apply(f, gr, []);`,
    "call run by call": "Function.prototype.call.call(gr[A4S.params.m], gr);",
    "call run by apply": "Function.prototype.call.apply(gr[A4S.params.m], [gr]);",
    // Review round 1: a `this` that is no record as written, where other code of the script may give one to the call.
    "a held runner given the member and the record": `${taken}${held}h.each.call([1], f, gr);`,
    "a held runner given both in a list": `${taken}${held}h.each.apply([1], [f, gr]);`,
    "a held runner given a list in a variable": `${taken}${held}var l = [f, gr];\nh.each.apply([1], l);`,
    "a held runner given a spread list": `${taken}${held}var l = [f, gr];\nh.each.call([1], ...l);`,
    "a held runner given the function's arguments": `${taken}${held}function run() { h.each.apply([1], arguments); }\nrun(f, gr);`,
    "a held runner bound with both": `${taken}${held}h.each.bind([1], f, gr)();`,
    "a held runner bound, then called with both": `${taken}${held}h.each.bind([1])(f, gr);`,
    "a held runner bound in a variable": `${taken}${held}var m = h.each.bind([1]);\nm(f, gr);`,
    "a held runner bound with one, given the other": `${taken}${held}var m = h.each.bind([1], f);\nm(gr);`,
    "a held runner bound, run by a sort": `${taken}${held}[f, gr].sort(h.each.bind([1]));`,
    "a held runner bound, run over a map": `${taken}${held}new Map([[gr, f]]).forEach(h.each.bind([1]));`,
    "a held runner bound, run by a tag": `${taken}${held}var m = h.from.bind(null, [1]);\nm\`${"$"}{f}${"$"}{gr}\`;`,
    "Array.from held": `${taken}${held}h.from.call(null, [1], f, gr);`,
    "Reflect.apply of a list's method": `${taken}Reflect.apply([].forEach, [1], [f, gr]);`,
    "Reflect.apply with a list in a variable": `${taken}${held}var l = [f, gr];\nReflect.apply(h.each, [1], l);`,
    "a member of Reflect under a key": `${taken}Reflect[A4S.params.k].call(null, f, gr, []);`,
    "a prototype set by a held function": `${taken}${held}var o = {};\nh.set(o, gr);\nf.call(o);`,
    "a prototype set by a held function, run by call": `${taken}${held}var o = {};\nh.set.call(null, o, gr);\nf.call(o);`,
    "a text's prototype": `${taken}Object.setPrototypeOf(String.prototype, gr);\nf.call('x');`,
    // Review round 2: the values come together in a function of the script, in a list, or under a key.
    ...Object.fromEntries(
      Object.entries({
        "run by a reduce": "[f, gr].reduce(t);",
        "run by a reduce with a start": "[gr].reduce(t, f);",
        "run by a reduceRight": "[f, gr].reduceRight(t);",
        "run by a toSorted": "[f, gr].toSorted(t);",
        "run by a sort": "l.sort(t);",
        "run by an apply": "t.apply(null, l);",
        "run by a Reflect.apply": "Reflect.apply(t, null, l);",
        "bound with one": "t.bind(null, f)(gr);",
        "bound with one in a variable": "var b = t.bind(null, f);\nb(gr);",
        "run over a map of a list": "new Map(m).forEach(t);",
      }).map(([what, run]) => [
        `a function that gives a held runner its arguments, ${what}`,
        `${taken}${held}var l = [f, gr];\nvar m = [[gr, f]];\nfunction t() { h.each.apply([1], arguments); }\n${run}`,
      ]),
    ),
    "a held runner's apply under a key": `${taken}${held}var l = [f, gr];\nvar k = 'apply';\nf.call(null);\nh.each[k]([1], l);`,
    "a held runner's apply under a joined key": `${taken}${held}var l = [f, gr];\nf.call(null);\nh.each['app' + 'ly']([1], l);`,
    "a member named as a list's method": `${taken}var h = { each: [].forEach, map: Reflect.apply };\nvar l = [f, gr];\nf.call(null);\nh.map(h.each, [1], l);`,
    "a resolved function given a list in a variable": `${taken}var l = [f, gr];\nf.call(null);\nReflect.apply(Array.prototype.forEach, [1], l);`,
    "a resolved function applied to a list in a variable": `${taken}var l = [f, gr];\nf.call(null);\nArray.from.apply(null, l);`,
    "a held runner bound, run over a map of a list": `${taken}${held}var l = [[gr, f]];\nnew Map(l).forEach(h.each.bind([1]));`,
    "a prototype set on the function's arguments": `${taken}${held}function run() { h.set(arguments, gr); }\nrun(1);\nf.call(null);`,
    "a held reduce bound to a list in a variable": `${taken}${held}h.r = [].reduce;\nvar l = [f, gr];\nh.r.bind(l)(h.each.bind([1]));`,
    "a held reduce bound to an object filled by members": `${taken}${held}h.r = [].reduce;\nvar o = { length: 2 };\no[0] = f;\no[1] = gr;\nh.r.bind(o)(h.each.bind([1]));`,
    "a method of the list prototype bound with one": `${taken}f.call(null);\nvar b = Array.prototype.forEach.bind([1], f);\nb(gr);`,
    // Review round 3: a getter, an object filled on another way, a prototype written in place, a function stored on a record.
    ...Object.fromEntries(
      Object.entries({
        "an object with getters": "h.each.call([1], f);\nh.r.bind({ length: 2, get 0() { return f; }, get 1() { return gr; } })(h.each.bind([1]));",
        "an object with getters in a variable": "var o = { length: 2, get 0() { return f; }, get 1() { return gr; } };\nh.r.bind(o)(h.each.bind([1]));",
        "a resolved reduce bound to a list": "f.call(null);\nvar l = [f, gr];\n[].reduce.bind(l)(h.each.bind([1]));",
        "an object with an iterator": "new Map({ [Symbol.iterator]: function* () { yield [gr, f]; } }).forEach(h.each.bind([1]));",
        "an object filled by its own method": "var o = { length: 0, push: [].push };\no.push(f);\no.push(gr);\nh.r.bind(o)(h.each.bind([1]));",
        "an object filled by another name": "var o = { length: 2 };\nvar p = o;\np[0] = f;\np[1] = gr;\nh.r.bind(o)(h.each.bind([1]));",
        "an object filled by a helper": "var o = { length: 2 };\nfunction s(x) { x[0] = f; x[1] = gr; }\ns(o);\nh.r.bind(o)(h.each.bind([1]));",
        "an object filled by a held push": "var o = { length: 0 };\nh.push.call(o, f);\nh.push.call(o, gr);\nh.r.call(o, h.each.bind([1]));",
        "an object filled by a bound push": "var o = { length: 0 };\nvar q = h.push.bind(o);\nq(f);\nq(gr);\nh.r.call(o, h.each.bind([1]));",
        "an object filled by a list's callback": "var o = { length: 0 };\n[f].forEach(h.push, o);\n[gr].forEach(h.push, o);\nh.r.call(o, h.each.bind([1]));",
        "an object filled in a function that runs again":
          "var o = { length: 0 };\nfunction go(l, k) { l.forEach(k, o); }\ngo([f], h.push);\ngo([gr], h.push);\ngo([h.each.bind([1])], h.r);",
        "a prototype's member": "Object.prototype.a = f;\nf.call(null);",
        "a prototype in a variable": "var p = Object.prototype;\np[0] = f;\nf.call(null);",
        "a prototype asked for": "var p = Object.getPrototypeOf({});\np[0] = f;\nf.call(null);",
        "a list's own method replaced": "var l = [1];\nvar o = {};\nl.map = Object.setPrototypeOf;\nl.map(o, gr);\nf.call(o);",
        "a function stored on the record": "f.call(null);\ngr.x = f;\ngr.x();",
        "a function stored on the record by a pattern": "f.call(null);\n[gr.x] = [f];\ngr.x();",
        "a function stored on gs": "f.call(null);\ngs.x = h.each;\ngs.x(f);",
        "a function stored on another": "f.call(null);\nfunction t() {}\nt.c = f;\nt.c(gr);",
        "a function stored by a class's field": "f.call(null);\nclass K { constructor() { return gr; } }\nclass L extends K { x = f; }\nnew L().x();",
        // Review round 4: a `Map` through the global object, and what a class with a parent runs on its parent's value.
        "a map of the global object": "var l = [[gr, f]];\nnew globalThis.Map(l).forEach(h.each.bind([1]));",
        "a map of the script's global scope": "var l = [[gr, f]];\nnew global.Map(l.slice()).forEach(h.each.bind([1]));",
        "a map's subclass": "var l = [[gr, f]];\nclass K extends Map { constructor() { super(l); } }\nnew K().forEach(h.each.bind([1]));",
        "a map's subclass in an expression":
          "var l = [[gr, f]];\nvar K = class extends Map { constructor() { super(l); } };\nnew K().forEach(h.each.bind([1]));",
        "a parent's getter":
          "f.call(null);\nclass K { constructor() { return gr; } get x() { return f; } }\nclass L extends K { constructor() { super(); super.x(); } }\nnew L();",
        "a class's private getter":
          "f.call(null);\nclass K { constructor() { return gr; } }\nclass L extends K { get #x() { return f; } constructor() { super(); this.#x(); } }\nnew L();",
        // Review round 5: a constructor under another name, and a list whose result a function of the script makes.
        "a map by its prototype's constructor": "var l = [[gr, f]];\nnew Map.prototype.constructor(l).forEach(h.each.bind([1]));",
        "a map by a constructor of the global object": "var l = [[gr, f]];\nnew globalThis.Map.prototype.constructor(l).forEach(h.each.bind([1]));",
        "a list made by a function": "f.call(null);\nArray.of.call(function () { return gr; }, f);\ngr[0]();",
        "a list made by a function, run by apply": "f.call(null);\nfunction make() { return gr; }\nArray.of.apply(make, [f]);\ngr[0]();",
        "a list copied by a function": "f.call(null);\nArray.from.call(function () { return gr; }, [f]);\ngr[0]();",
        "a list copied with a callback": "f.call(null);\nArray.from.call(function () { return gr; }, [1], function () { return f; });\ngr[0]();",
        "a list copied by a class, with a callback":
          "f.call(null);\nArray.from.call(class { constructor() { return gr; } }, [1], function () { return f; });\ngr[0]();",
        "a list copied by a class, bound":
          "f.call(null);\nvar { from: c } = Array;\nc.bind(class { constructor() { return gr; } })([1], function () { return f; });\ngr[0]();",
        "a list with a species": "f.call(null);\nvar a = [f];\na.constructor = { [Symbol.species]: function () { return gr; } };\na.slice();\ngr[0]();",
        "a list with a species in a class":
          "f.call(null);\nvar a = [f];\na.constructor = class { static get [Symbol.species]() { return function () { return gr; }; } };\na.map(String);\ngr[0]();",
        "a species taken from Symbol":
          "f.call(null);\nvar { species: s } = Symbol;\nvar a = [f];\na.constructor = { [s]: function () { return gr; } };\na.slice();\ngr[0]();",
        "a species of the global object":
          "f.call(null);\nvar S = globalThis.Symbol;\nvar a = [f];\na.constructor = { [S[A4S.params.s]]: function () { return gr; } };\na.slice();\ngr[0]();",
        // Review round 6: whatever the way, the record is handed on as a value.
        "a species found among the symbols of a class":
          "f.call(null);\nvar a = [f];\na.constructor = { [Object.getOwnPropertySymbols(RegExp)[0]]: function () { return gr; } };\na.slice();\ngr[0]();",
        "a species set under a key":
          "f.call(null);\nvar a = [f];\na['constructor'] = { [Object.getOwnPropertySymbols(RegExp)[0]]: function () { return gr; } };\na.slice();\ngr[0]();",
        ...Object.fromEntries(
          Object.entries({
            call: "Array.prototype.constructor.from.call(mk, [1], fn);",
            apply: "Array.prototype.constructor.from.apply(mk, [[1], fn]);",
            bind: "Array.prototype.constructor.from.bind(mk)([1], fn);",
            "call, in variables": "var A = Array.prototype.constructor;\nvar c = A.from;\nc.call(mk, [1], fn);",
          }).map(([way, run]) => [
            `a list copied by the constructor of the list prototype, run by ${way}`,
            `f.call(null);\nfunction mk() { return gr; }\nfunction fn() { return f; }\n${run}\ngr[0]();`,
          ]),
        ),
        "a record of a script include, returned": "f.call(null);\nfunction mk() { return tool.rec(); }\nmk();",
        "a record of a reference, returned": "f.call(null);\nfunction mk() { return gr.assigned_to.getRefRecord(); }\nmk();",
        // Review round 7: a returned value behind an operator, one given by a way with no call, and a text method of the script's own.
        ...Object.fromEntries(
          Object.entries({
            "with ||": "return this.gr || null;",
            "with &&": "return 1 && tool.rec();",
            "with ??": "return null ?? tool.rec();",
            "by a choice": "return A4S.params.x ? 0 : tool.rec();",
            "last of a sequence": "return (0, tool.rec());",
            "of an assignment": "var r;\nreturn (r = tool.rec());",
            "of a variable": "var r = tool.rec();\nreturn r || null;",
            "of a list's element": "var l = [tool.rec()];\nreturn l[0] || null;",
            "of a tagged template": "return tool.rec`a`;",
            "caught from a throw": "try { throw tool.rec() || null; } catch (e) { }",
          }).map(([how, body]) => [`a record the script never names, returned: ${how}`, `f.call(null);\nfunction mk() { ${body} }\nmk();`]),
        ),
        "a record the script never names, returned by an arrow": "f.call(null);\nvar mk = () => tool.rec() || null;",
        "a record the script never names, given by a generator": "f.call(null);\nfunction* mk() { yield tool.rec() || null; }",
        "a class field named as a text method": "f.call(null);\nclass J { trim = tool.rec }\nfunction mk() { return new J().trim(); }",
        "a class's own field named as a text method": "f.call(null);\nclass J { static trim = tool.rec }\nfunction mk() { return J.trim(); }",
        "a class field under a key": "f.call(null);\nclass J { static [A4S.params.k] = tool.rec }\nfunction mk() { return J.trim(); }",
        "a text method's name under a key": "f.call(null);\nvar o = {};\no[A4S.params.k] = tool.rec;\nfunction mk() { return o.trim(); }",
        "a text method's name among entries": "f.call(null);\nvar o = Object.fromEntries([['trim', tool.rec]]);\nfunction mk() { return o.trim(); }",
        "a text method's name among entries, by a kept Object":
          "f.call(null);\nvar O = Object;\nvar o = O[A4S.params.k]([['trim', tool.rec]]);\nfunction mk() { return o.trim(); }",
        "the record tested by a class": "f.call(null);\nvar C = A4S.params.c;\ngr instanceof C;",
        "the record in a list": "f.call(null);\nvar all = [gr];",
        "the record in an object": "f.call(null);\nvar all = { r: gr };",
        "the record thrown": "f.call(null);\ntry { throw gr; } catch (e) { e.x(); }",
      }).map(([what, run]) => [what, `${taken}${held}h.r = [].reduce;\nh.push = [].push;\n${run}`]),
    ),
    ...Object.fromEntries(
      Object.entries({
        // Review round 8: the function that makes the list comes from outside the script, which holds no other list builtin (`h.from` would count by itself).
        "a list made by a function from outside":
          "f.call(null);\nvar c = {};\nc[Object.getOwnPropertySymbols(RegExp)[0]] = tool.rec;\nvar a = [f];\na.constructor = c;\na.slice()[0]();",
        "a list made by a function from outside, by a literal key":
          "f.call(null);\nvar a = Object.assign([f], { constructor: { [Object.getOwnPropertySymbols(RegExp)[0]]: tool.rec } });\na.slice()[0]();",
        "a list made by a function from outside, by keys it cannot read":
          "f.call(null);\nvar c = {};\nc[A4S.params.s] = tool.rec;\nvar a = [f];\na[A4S.params.k] = c;\na.slice()[0]();",
        // Review round 9: a logical assignment stores its right side as well.
        ...Object.fromEntries(
          ["||=", "&&=", "??="].map((sign) => [
            `a list made by a function from outside, kept by ${sign}`,
            `f.call(null);\nvar c = {};\nc[A4S.params.s] ${sign} tool.rec;\nvar a = [f];\na[A4S.params.k] = c;\na.slice()[0]();`,
          ]),
        ),
        "a list made by a function from outside, by a class field":
          "f.call(null);\nvar a = [f];\na[A4S.params.k] = class { static [A4S.params.s] = tool.rec; };\na.slice()[0]();",
        "a list made by a function from outside, by a pattern":
          "f.call(null);\nvar c = {};\n[c[A4S.params.s]] = [tool.rec];\nvar a = [f];\na[A4S.params.k] = c;\na.slice()[0]();",
      }).map(([what, run]) => [what, `${taken}${run}`]),
    ),
    "the global object's prototype": `${taken}this.__proto__ = gr;\nf.call(null);`,
  };
  for (const [what, call] of Object.entries(writes)) {
    const script = `${query}${read}${call}`;
    assert.ok(kb(judge(script, writing())).includes(`${name}:block`), what);
    assert.ok(kb(judge(script, { stale: "the knowledge is 45 days old", ...writing() })).includes(`${name}:block`), what);
    // On an instance that runs ES2021, where no ES-LEVEL finding of the call's own syntax stands beside it.
    assert.ok(kb(judge(script, { target: { es: "es2021", scope: "global" }, ...writing() })).includes(`${name}:block`), `${what}, ES2021`);
  }
});

// FIX-095 review round 2 (R2-7): the certain findings the KB rules emit over every fixture, pinned
// beside the policy's list of the rules it refuses by name: a rule that starts or stops emitting
// one fails here until someone decides.
test("the certain KB findings over the fixtures are pinned", () => {
  const found = [];
  for (const [corpus, root, options] of [
    ["kb-mini", KB_FIXTURES, { knowledge }],
    ["fixtures", undefined, {}],
  ]) {
    for (const rule of fixtureFolders(root).filter((folder) => folder.startsWith("KB-"))) {
      for (const file of fixtureFiles(rule, root)) {
        for (const f of analyzeScript(readFixture(rule, file, root).text, options).findings) {
          if (f.certain && f.rule.startsWith("KB-")) found.push(`${f.rule} ${corpus}/${rule}/${file}:${f.line}`);
        }
      }
    }
  }
  assert.deepEqual(found.sort(), [
    "KB-CHOICE-VALUE kb-mini/KB-CHOICE-VALUE/pos-negated-bulk.js:12",
    "KB-CHOICE-VALUE kb-mini/KB-CHOICE-VALUE/pos-negated-bulk.js:17",
    "KB-CHOICE-VALUE kb-mini/KB-CHOICE-VALUE/pos-negated-bulk.js:25",
    "KB-CHOICE-VALUE kb-mini/KB-CHOICE-VALUE/pos-negated-bulk.js:25",
    "KB-CHOICE-VALUE kb-mini/KB-CHOICE-VALUE/pos-negated-bulk.js:28",
    "KB-CHOICE-VALUE kb-mini/KB-CHOICE-VALUE/pos-negated-bulk.js:8",
    "KB-ENCODED-QUERY kb-mini/KB-ENCODED-QUERY/pos-label.js:13",
    "KB-ENCODED-QUERY kb-mini/KB-ENCODED-QUERY/pos-label.js:15",
    "KB-ENCODED-QUERY kb-mini/KB-ENCODED-QUERY/pos-label.js:19",
    "KB-ENCODED-QUERY kb-mini/KB-ENCODED-QUERY/pos-label.js:28",
    "KB-ENCODED-QUERY kb-mini/KB-ENCODED-QUERY/pos-label.js:5",
    "KB-ENCODED-QUERY kb-mini/KB-ENCODED-QUERY/pos-label.js:7",
    "KB-ENCODED-QUERY kb-mini/KB-ENCODED-QUERY/pos-label.js:9",
    "KB-REFERENCE-LITERAL kb-mini/KB-REFERENCE-LITERAL/pos-negated-bulk.js:11",
    "KB-REFERENCE-LITERAL kb-mini/KB-REFERENCE-LITERAL/pos-negated-bulk.js:11",
    "KB-REFERENCE-LITERAL kb-mini/KB-REFERENCE-LITERAL/pos-negated-bulk.js:16",
    "KB-REFERENCE-LITERAL kb-mini/KB-REFERENCE-LITERAL/pos-negated-bulk.js:20",
    "KB-REFERENCE-LITERAL kb-mini/KB-REFERENCE-LITERAL/pos-negated-bulk.js:25",
    "KB-REFERENCE-LITERAL kb-mini/KB-REFERENCE-LITERAL/pos-negated-bulk.js:25",
    "KB-REFERENCE-LITERAL kb-mini/KB-REFERENCE-LITERAL/pos-negated-bulk.js:25",
    "KB-REFERENCE-LITERAL kb-mini/KB-REFERENCE-LITERAL/pos-negated-bulk.js:25",
    "KB-REFERENCE-LITERAL kb-mini/KB-REFERENCE-LITERAL/pos-negated-bulk.js:28",
    "KB-REFERENCE-LITERAL kb-mini/KB-REFERENCE-LITERAL/pos-negated-bulk.js:30",
    "KB-REFERENCE-LITERAL kb-mini/KB-REFERENCE-LITERAL/pos-negated-bulk.js:34",
    "KB-REFERENCE-LITERAL kb-mini/KB-REFERENCE-LITERAL/pos-negated-bulk.js:34",
    "KB-REFERENCE-LITERAL kb-mini/KB-REFERENCE-LITERAL/pos-negated-bulk.js:7",
    "KB-UNKNOWN-FIELD fixtures/KB-UNKNOWN-FIELD/pos-label.js:11",
    "KB-UNKNOWN-FIELD fixtures/KB-UNKNOWN-FIELD/pos-label.js:13",
    "KB-UNKNOWN-FIELD fixtures/KB-UNKNOWN-FIELD/pos-label.js:17",
    "KB-UNKNOWN-FIELD fixtures/KB-UNKNOWN-FIELD/pos-label.js:19",
    "KB-UNKNOWN-FIELD fixtures/KB-UNKNOWN-FIELD/pos-label.js:24",
    "KB-UNKNOWN-FIELD fixtures/KB-UNKNOWN-FIELD/pos-label.js:7",
    "KB-UNKNOWN-FIELD fixtures/KB-UNKNOWN-FIELD/pos-label.js:9",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-capitals.js:13",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-capitals.js:20",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-capitals.js:22",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-capitals.js:5",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-capitals.js:7",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-label-open.js:10",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-label-open.js:17",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-label-open.js:23",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-label-open.js:28",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-label-open.js:35",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-label-open.js:35",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-label-open.js:6",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-label-read.js:10",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-label-read.js:12",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-label-read.js:14",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-label-read.js:18",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-label.js:10",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-label.js:14",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-label.js:16",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-label.js:6",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-label.js:8",
    "KB-UNREAD-CONDITION kb-mini/KB-UNREAD-CONDITION/pos-unread-name.js:11",
    "KB-UNREAD-CONDITION kb-mini/KB-UNREAD-CONDITION/pos-unread-name.js:16",
    "KB-UNREAD-CONDITION kb-mini/KB-UNREAD-CONDITION/pos-unread-name.js:20",
    "KB-UNREAD-CONDITION kb-mini/KB-UNREAD-CONDITION/pos-unread-name.js:26",
    "KB-UNREAD-CONDITION kb-mini/KB-UNREAD-CONDITION/pos-unread-name.js:31",
    "KB-UNREAD-CONDITION kb-mini/KB-UNREAD-CONDITION/pos-unread-name.js:35",
    "KB-UNREAD-CONDITION kb-mini/KB-UNREAD-CONDITION/pos-unread-name.js:6",
    "KB-UNREAD-CONDITION kb-mini/KB-UNREAD-CONDITION/pos-unread.js:10",
    "KB-UNREAD-CONDITION kb-mini/KB-UNREAD-CONDITION/pos-unread.js:12",
    "KB-UNREAD-CONDITION kb-mini/KB-UNREAD-CONDITION/pos-unread.js:16",
    "KB-UNREAD-CONDITION kb-mini/KB-UNREAD-CONDITION/pos-unread.js:18",
    "KB-UNREAD-CONDITION kb-mini/KB-UNREAD-CONDITION/pos-unread.js:22",
    "KB-UNREAD-CONDITION kb-mini/KB-UNREAD-CONDITION/pos-unread.js:26",
    "KB-UNREAD-CONDITION kb-mini/KB-UNREAD-CONDITION/pos-unread.js:31",
    "KB-UNREAD-CONDITION kb-mini/KB-UNREAD-CONDITION/pos-unread.js:6",
    "KB-UNREAD-CONDITION kb-mini/KB-UNREAD-CONDITION/pos-unread.js:8",
  ]);
});

test("FIX-095: past MAX_CHOICE_TABLES child tables, their choices are not read, and the finding of a label says so", () => {
  const wide = (n) => {
    const schema = Object.create(knowledge.schema);
    schema.descendants = (table) => (table === "incident" ? Array.from({ length: n }, (_, i) => `x_kg_child_${i}`) : knowledge.schema.descendants(table));
    return { schema, build: knowledge.build };
  };
  const script = "var gr = new GlideRecord('incident');\ngr.addQuery('category', '!=', 'Inquiry / Help');\ngr.deleteMultiple();";
  const found = (n) =>
    kbFindings(
      judgeScript(script, { flags: flags({ write: true, reason: "r" }), context: { protected: false }, includeInfo: true, all: true, knowledge: wide(n) })
        .findings,
    );
  assert.deepEqual(
    found(kbRule.MAX_CHOICE_TABLES).map((f) => f.action),
    ["block"],
  );
  const past = found(kbRule.MAX_CHOICE_TABLES + 1);
  // Not read, so not proven: refused all the same (FIX-120).
  assert.deepEqual(
    past.map((f) => f.action),
    ["block"],
  );
  assert.match(
    past[0].message,
    new RegExp(`incident has more than ${kbRule.MAX_CHOICE_TABLES} child tables, whose choices were not read\\. Unless a row holds it`),
  );
  // A read past it keeps its warning, and says so too (FIX-029).
  const read = judgeScript("var gr = new GlideRecord('incident');\ngr.addQuery('category', 'zzz');\ngr.query();", {
    flags: flags({}),
    context: { protected: false },
    includeInfo: true,
    all: true,
    knowledge: wide(kbRule.MAX_CHOICE_TABLES + 1),
  });
  assert.match(kbFindings(read.findings)[0].message, new RegExp(`more than ${kbRule.MAX_CHOICE_TABLES} child tables, whose choices were not read\\.$`));
});

test("FIX-095: a record followed past MAX_RECORD_STEPS variables is unknown, so its bulk write counts against the negated query (fail closed)", () => {
  const chain = (n) => {
    const lines = ["var gr = new GlideRecord('incident');", "gr.addQuery('assigned_to', '!=', 'admin');", "var a0 = new GlideRecord('problem');"];
    for (let i = 1; i <= n; i++) lines.push(`var a${i} = a${i - 1};`);
    lines.push(`a${n}.addQuery('active', false);`, `a${n}.deleteMultiple();`, "gr.setLimit(1);", "gr.query();", "return gr.next();");
    return lines.join("\n");
  };
  const actions = (n) => kbFindings(judge(chain(n), writing()).findings).map((f) => `${f.action}@${f.line}`);
  // a<n> … a0 and the record made in place: n + 2 steps.
  assert.deepEqual(actions(kbRule.MAX_RECORD_STEPS - 2), ["warn@2"]);
  assert.deepEqual(actions(kbRule.MAX_RECORD_STEPS - 1), ["block@2"]);
});

const incident = (conditions, then = "gr.deleteMultiple();") => `var gr = new GlideRecord('incident');\n${conditions}\n${then}`;
const unread = (script, options = writing()) => judge(script, options).findings.filter((f) => f.rule === "KB-UNREAD-CONDITION");

test("FIX-120: a negated condition the analyzer cannot read says what it cannot read, which write it is, and how to write it", () => {
  const said = (script) => unread(script).map((f) => f.message);
  const tail = (negates, write = "deleteMultiple() on line 3") =>
    `, so it is not known whether this condition, which ${negates ? "excludes" : "may exclude"} rows, narrows the write. So ${write} may reach the rows it was to spare.`;
  for (const [condition, message] of [
    ["gr.addQuery('assigned_to', '!=', A4S.params.user);", `addQuery('assigned_to'): the analyzer cannot read the condition's value${tail(true)}`],
    ["gr.addQuery('state', A4S.params.op, '7');", `addQuery('state'): the analyzer cannot read the condition's operator${tail(false)}`],
    ["gr.addQuery(A4S.params.field, '!=', '7');", `addQuery(): the analyzer cannot read the condition's field${tail(true)}`],
    ["gr.addEncodedQuery(A4S.params.query);", `addEncodedQuery(): the analyzer cannot read the whole encoded query${tail(false)}`],
    [
      "gr.addEncodedQuery('state=7' + (function () { return '^priority!=1'; })());",
      `addEncodedQuery(): the analyzer cannot read the whole encoded query, and a part of it may hold the text on line 2, which negates a condition (if it is a value, give it to addQuery as its own argument)${tail(false)}`,
    ],
    ["gr.addEncodedQuery('state!=' + A4S.params.state);", `addEncodedQuery() field 'state': the analyzer cannot read the condition's value${tail(true)}`],
  ])
    assert.deepEqual(said(incident(condition)), [message], condition);
  const [f] = unread(incident("gr.addQuery('assigned_to', '!=', A4S.params.user);"));
  assert.deepEqual([f.action, f.resolve, f.line], ["block", "fix", 2]);
  assert.match(
    f.fix,
    /addQuery with a literal field, operator and value \(a sys_id for a reference, looked up in a read first; the stored value for a choice\)/,
  );
  // The same condition on a query that is only read, or writes one row, is no finding.
  const read = "gr.addQuery('assigned_to', '!=', A4S.params.user);\ngr.setLimit(5);\ngr.query();";
  for (const then of ["return gr.next();", "if (gr.next()) gr.deleteRecord();"]) assert.deepEqual(unread(incident(read, then)), [], then);
});

test("FIX-120: a write of other rows selected by values read from the query's rows is tied to the query, and the message says so", () => {
  const two = (value) =>
    `${incident(`gr.addQuery('assigned_to', '!=', '${value}');\ngr.query();\nvar ids = [];`, "while (gr.next()) ids.push(gr.getUniqueValue());")}\nvar d = new GlideRecord('incident');\nd.addQuery('sys_id', 'IN', ids.join(','));\nd.deleteMultiple();`;
  const [f, ...more] = kbFindings(judge(two("admin"), writing()).findings);
  assert.deepEqual([f.rule, f.action, f.line, more], ["KB-REFERENCE-LITERAL", "block", 2, []]);
  assert.match(f.message, /So deleteMultiple\(\) on line 8, whose rows may be selected by values read from this query's rows, may reach every row/);
  // With a sys_id the filter narrows, and nothing is reported.
  assert.deepEqual(kbFindings(judge(two("681ccaf9c0a8016400b98a06818d57c7"), writing()).findings), []);
});

test("FIX-120: a condition the analyzer reads keeps its verdict on a bulk write", () => {
  const id = "681ccaf9c0a8016400b98a06818d57c7";
  const VALUE = "gr.addEncodedQuery('active=true');\ngr.addQuery('assigned_to', A4S.params.user);";
  const JOINED = "gr.addEncodedQuery('active=true^assigned_to=' + A4S.params.user);";
  const joined = [];
  for (const script of [
    incident("gr.addQuery('state', A4S.params.state);"),
    incident("gr.addQuery('state', 'IN', ['6', '7']);"),
    incident(`var keep = ['${id}'];\ngr.addQuery('assigned_to', 'NOT IN', keep.join(','));`),
    incident(`gr.addQuery('assigned_to', '!=', '${id}');`),
    incident("gr.addQuery('assigned_to', '!=', gs.getUserID());"),
    incident("gr.addEncodedQuery('active=true^assigned_to!=javascript:gs.getUserID()');"),
    incident("gr.addQuery('assigned_to', '!=', '');\ngr.addNotNullQuery('category');"),
    incident("gr.addQuery('short_description', 'DOES NOT CONTAIN', 'keep');"),
    "new GlideQuery('incident').where('active', false).where(new GlideQuery().where('state', 6).orWhere('state', '!=', 7)).deleteMultiple();",
    "var part = new GlideQuery().where('state', '!=', 7);\nnew GlideQuery('incident').where('active', false).where(part).deleteMultiple();",
    // Review round 2: constants of an object, a list joined with `^`, a list also written out, and text that no query gets.
    incident("var STATE = { CLOSED: '7', NEW: '1' };\ngr.addQuery('state', '!=', STATE.CLOSED);"),
    incident("gr.addEncodedQuery(['active=true', 'state!=7'].join('^'));"),
    incident("var parts = ['active=true', 'state!=7'];\ngr.addEncodedQuery(parts.join('^'));"),
    incident("var skip = ['6', '7'];\ngs.info(JSON.stringify(skip));\ngr.addQuery('state', 'NOT IN', skip);"),
    incident(`gs.info('Rows with state != 7 stay.');\n${VALUE}`),
    incident("gr.addQuery('sys_class_name', '!=', 'incident');\ngr.addQuery('sys_created_on', '!=', '2024-02-29 10:00:00');"),
    // The text goes into a query that is only read, and into a log.
    `var q = 'active=true^state!=7';\ngs.info('query: ' + q);\nvar r = new GlideRecord('incident');\nr.addEncodedQuery(q);\nr.setLimit(5);\nr.query();\n${incident(VALUE)}`,
    // Review round 3: text that negates a condition and never gets into the write's query.
    incident(`gs.info(A4S.count('incident', 'state!=7'));\n${VALUE}`),
    incident(`if (!A4S.params.user) throw new Error('user != set');\n${VALUE}`),
    incident(`gs.info(gs.getMessage('DOES NOT exist'));\n${VALUE}`),
    incident(`A4S.emit({ note: 'Rows were NOT IN scope' });\n${VALUE}`),
    incident(`var q = 'state!=7';\ngs.info(JSON.stringify({ q: q }));\n${VALUE}`),
    incident(`gs.eventQueue('x_kg.kgfix', gr, 'state != 7', '');\n${VALUE}`),
    incident(`function log(m) {\n  gs.info('kgfix: ' + m);\n}\nlog('state != 7 stays');\n${VALUE}`),
    incident(`var lines = [];\nlines.push('state != 7: ' + A4S.params.user);\ngs.info(lines.join(', '));\n${VALUE}`),
    incident(
      `function count(q) {\n  var a = new GlideAggregate('incident');\n  a.addEncodedQuery(q);\n  a.addAggregate('COUNT');\n  a.query();\n  return a.next() ? a.getAggregate('COUNT') : 0;\n}\ngs.info(count('active=true^state!=7'));\n${VALUE}`,
    ),
    incident(`['state!=7', 'priority=1'].forEach(function (q) {\n  gs.info(A4S.count('incident', q));\n});\n${VALUE}`),
    "var q = 'state!=7';\ngs.info(A4S.count('incident', q));\nvar gr = new GlideRecord('incident');\ngr.addEncodedQuery(q);\ngr.addQuery('assigned_to', A4S.params.user);\ngr.deleteMultiple();",
    // The script only reads the parameters' list, its elements too.
    `${incident("gr.addQuery('assigned_to', '!=', A4S.params.user);\ngr.setLimit(5);\ngr.query();", "while (gr.next()) gs.info(gr.getValue('number'));")}\nvar ids = A4S.params.ids || [];\nfor (var i = 0; i < ids.length; i++) {\n  var id = ids[i];\n  gs.info(id);\n}\nvar d = new GlideRecord('problem');\nd.addQuery('sys_id', 'IN', ids.slice(0, 10).join(','));\nd.deleteMultiple();`,
    // One of two names the analyzer reads, neither of which writes or adds a condition.
    `${incident("gr.addQuery('assigned_to', '!=', A4S.params.user);\ngr.setLimit(5);\ngr.query();\nvar get = A4S.params.label ? 'getDisplayValue' : 'getValue';", "while (gr.next()) gs.info(gr[get]('number'));")}\nvar d = new GlideRecord('problem');\nd.addQuery('active', false);\nd.deleteMultiple();`,
    // Rows of the negated query are read, and the write's rows are selected by others'.
    `${incident("gr.addQuery('assigned_to', '!=', A4S.params.user);\ngr.setLimit(5);\ngr.query();", "while (gr.next()) gs.info(gr.getValue('number'));")}\nvar d = new GlideRecord('problem');\nd.addQuery('active', false);\nd.deleteMultiple();`,
  ]) {
    if (script.includes(VALUE)) joined.push(script.replace(VALUE, JOINED));
    const verdict = judgeApproved((flags) => judge(script, writing(flags)), { allow: ["EXEC-DYNAMIC-MEMBER", "WRITE-UNFILTERED-BULK", "SIDE-EVENT"] });
    assert.deepEqual([kbFindings(verdict.findings).map((f) => f.message), verdict.decision === "block"], [[], false], script);
  }
  // FIX-253: the value joined to the encoded query instead may hold a condition of its own. That is the only finding, and
  // it names no text of the script: none of those texts gets into the write's query.
  joined.push(
    "var q = 'state!=7^assigned_to=' + A4S.params.user;\ngs.info(A4S.count('incident', q));\nvar gr = new GlideRecord('incident');\ngr.addEncodedQuery(q);\ngr.deleteMultiple();",
  );
  assert.equal(joined.length, 13);
  for (const script of joined) {
    const found = kbFindings(judge(script, writing({ allow: ["EXEC-DYNAMIC-MEMBER", "WRITE-UNFILTERED-BULK", "SIDE-EVENT"] })).findings);
    assert.deepEqual(
      found.map((f) => [f.rule, f.action]),
      [["KB-UNREAD-CONDITION", "block"]],
      script,
    );
    assert.doesNotMatch(found[0].message, /text on line/, script);
  }
});

test("FIX-120: conditions copied from query to query reach the last one's write, in a circle too, on every table they get to", () => {
  const record = (name, table = "incident") => `var ${name} = new GlideRecord('${table}');`;
  const copy = (to, from) => `${to}.addEncodedQuery(${from}.getEncodedQuery());`;
  for (const [first, second] of [
    ["a", "b"],
    ["b", "a"],
  ]) {
    const script = [
      record("a"),
      record("b"),
      record("c"),
      `${first}.addQuery('state', '!=', A4S.params.one);`,
      `${second}.addQuery('category', '!=', A4S.params.two);`,
      copy("a", "b"),
      copy("b", "a"),
      copy("c", "a"),
      "c.deleteMultiple();",
    ].join("\n");
    assert.deepEqual(
      unread(script).map((f) => [f.action, f.line]),
      [
        ["block", 4],
        ["block", 5],
      ],
      script,
    );
  }
  // `a` reads only: its value is checked on the table of the query that writes.
  const other = [record("a", "task"), record("c"), "a.addQuery('state', '!=', 'Closed');", copy("c", "a"), "c.deleteMultiple();"].join("\n");
  const found = kbFindings(judge(other, writing()).findings);
  assert.ok(
    found.some((f) => f.rule === "KB-CHOICE-VALUE" && f.action === "block" && f.message.includes("incident.state")),
    found.map((f) => f.message).join("\n"),
  );
});

test("FIX-120: past MAX_READ_DEPTH variables a value is unread, and past MAX_SOURCE_STEPS the source of a write's rows is unknown (fail closed)", () => {
  const chain = (n) =>
    incident([`var v0 = 7;`, ...Array.from({ length: n }, (_, i) => `var v${i + 1} = v${i};`), `gr.addQuery('state', '!=', v${n});`].join("\n"));
  assert.equal(unread(chain(conditionRule.MAX_READ_DEPTH - 1)).length, 0);
  assert.equal(unread(chain(conditionRule.MAX_READ_DEPTH)).length, 1);
  // The rows read are handed to nothing: only a write whose selection is not followed to its end counts.
  const steps = (n) =>
    `${incident("gr.addQuery('assigned_to', '!=', A4S.params.user);\ngr.setLimit(5);\ngr.query();", "while (gr.next()) gs.info(gr.getValue('number'));")}\nvar names = [${Array.from({ length: n }, (_, i) => `'n${i}'`).join(", ")}];\nvar d = new GlideRecord('problem');\nd.addQuery('number', 'IN', names);\nd.deleteMultiple();`;
  assert.equal(unread(steps(conditionRule.MAX_SOURCE_STEPS - 100)).length, 0);
  assert.equal(unread(steps(conditionRule.MAX_SOURCE_STEPS)).length, 1);
});

test("FIX-120: variables that hold each other twice are read once, not once per path", () => {
  // Read once per path, 30 of them would be read 2^30 times.
  const twice = (first) => [`var v0 = ${first};`, ...Array.from({ length: 30 }, (_, i) => `var v${i + 1} = A4S.params.c ? v${i} : v${i};`)].join("\n");
  assert.deepEqual(kbFindings(judge(incident(`${twice("7")}\ngr.addQuery('state', '!=', v30);`), writing()).findings), []);
  const onRecord = `${twice("new GlideRecord('incident')")}\nv30.addQuery('state', '!=', 'Closed');\nv30.deleteMultiple();`;
  assert.ok(kbFindings(judge(onRecord, writing()).findings).every((f) => f.action === "block"));
  // A value written from itself ends as unread.
  assert.equal(unread(incident("var v = 7;\nv = A4S.params.c ? v : v;\ngr.addQuery('state', '!=', v);")).length, 1);
});

test("stale knowledge lowers the KB findings to info and says so, except on a protected instance", () => {
  // setLimit: a limited read is no PERF-HOT-TABLE-SCAN, which blocks on a protected instance.
  const script = "var gr = new GlideRecord('incident');\ngr.addQuery('u_missing', 'x');\ngr.setLimit(1);\ngr.query();";
  const stale = judge(script, { stale: "the knowledge is 45 days old", flags: { write: true, reason: "r" } });
  assert.deepEqual(
    kbFindings(stale.findings).map((f) => `${f.rule}:${f.action}`),
    ["KB-STALE:info", "KB-UNKNOWN-FIELD:info"],
  );
  assert.match(stale.findings.find((f) => f.rule === "KB-STALE").message, /stale \(the knowledge is 45 days old\)/);
  assert.deepEqual(stale.knowledge, { build: knowledge.build, stale: true });
  assert.notEqual(stale.decision, "block");

  const prot = judge(script, {
    stale: "the knowledge is 45 days old",
    flags: { write: true, reason: "r", allowProtected: true },
    context: { protected: true },
  });
  assert.equal(kbFindings(prot.findings).find((f) => f.rule === "KB-UNKNOWN-FIELD").action, "block");
  assert.equal(judge(script, { stale: "old", flags: { allowProtected: true, reason: "r" }, context: { protected: true } }).decision, "warn");
});

// B-259: a script field in the knowledge makes a table a code table; stale knowledge only adds the rule, it never lowers it.
test("a table whose knowledge has a script field is WRITE-CODE (X), current or stale, and names the table", () => {
  const script = "var r = new GlideRecord('x_acme_wo_rule');\nr.initialize();\nr.u_name = 'Route';\nr.insert();";
  for (const stale of [undefined, "the knowledge is 45 days old"]) {
    const verdict = judge(script, { stale, flags: { write: true, reason: "r" } });
    const code = verdict.findings.find((f) => f.rule === "WRITE-CODE");
    assert.deepEqual(
      [code?.action, code?.unlock, code?.table, verdict.decision],
      ["block", "--allow WRITE-CODE:x_acme_wo_rule", "x_acme_wo_rule", "block"],
      String(stale),
    );
  }
  assert.equal(judge(script, { flags: { write: true, reason: "r", allow: ["WRITE-CODE"] } }).decision, "block", "the bare rule");
  assert.equal(judge(script, { flags: { write: true, reason: "r", allow: ["WRITE-CODE:x_acme_wo_rule"] } }).decision, "warn");
  const order = judge(script.replace("x_acme_wo_rule", "x_acme_wo_order").replace("u_name = 'Route'", "u_priority = 2"), {
    flags: { write: true, reason: "r" },
  });
  assert.deepEqual([order.decision, order.findings.some((f) => f.rule === "WRITE-CODE")], ["warn", false]);
});

// FIX-255: knowledge that cannot give a table's fields cannot clear the table of a script field.
test("a write is WRITE-CODE where the build's fields are unread or their lookup throws; a read is judged as before", () => {
  const insert = (table) => `var r = new GlideRecord('${table}');\nr.initialize();\nr.setValue('sys_id', 'x');\nr.insert();`;
  const read = "var r = new GlideRecord('x_acme_wo_rule');\nr.setLimit(1);\nr.query();\nreturn r.next();";
  const throwing = Object.assign(Object.create(knowledge.schema), {
    fields: () => {
      throw new Error("EIO");
    },
  });
  const judged = (script, extra, write = true) =>
    judgeScript(script, { flags: flags(write ? { write: true, reason: "r" } : {}), context: { protected: false }, knowledge: { ...knowledge, ...extra } });
  for (const extra of [{ fieldsUnread: true }, { schema: throwing }]) {
    for (const table of ["x_acme_wo_rule", "x_acme_wo_order", "X_ACME_WO_ORDER"]) {
      const verdict = judged(insert(table), extra);
      const code = verdict.findings.filter((f) => f.rule === "WRITE-CODE");
      assert.deepEqual([verdict.decision, code.map((f) => [f.action, f.table])], ["block", [["block", table]]]);
      assert.match(code[0].message, /could not be read\. Ask the user whether to rebuild it with ai-4-snow discover\.$/);
    }
    assert.deepEqual(judged(read, extra, false).findings, judged(read, {}, false).findings);
  }
  assert.equal(judged(insert("x_acme_wo_order"), {}).decision, "warn");
});

test("a write is WRITE-CODE where the instance's knowledge is unread, with a build and without one; a read is judged as before (FIX-318)", () => {
  const insert = "var r = new GlideRecord('x_acme_wo_order');\nr.initialize();\nr.setValue('sys_id', 'x');\nr.insert();";
  const read = "var r = new GlideRecord('x_acme_wo_rule');\nr.setLimit(1);\nr.query();\nreturn r.next();";
  const judged = (script, extra, write = true) =>
    judgeScript(script, { flags: flags(write ? { write: true, reason: "r" } : {}), context: { protected: false }, ...extra });
  for (const base of [{}, { knowledge }, { knowledge: { ...knowledge, stale: "older" } }]) {
    assert.deepEqual(
      judged(insert, base).findings.filter((f) => f.rule === "WRITE-CODE"),
      [],
    );
    for (const [unread, end] of [
      [{ why: "the file" }, /could not be read \(the file\)\. Ask the user whether to rebuild it with ai-4-snow discover\.$/],
      [{ why: "the file", newer: true }, /could not be read \(the file\)\. Ask the user to upgrade ai-4-snow first, or else .* with ai-4-snow discover\.$/],
    ]) {
      const verdict = judged(insert, { ...base, unread });
      const code = verdict.findings.filter((f) => f.rule === "WRITE-CODE");
      assert.deepEqual([verdict.decision, code.map((f) => [f.action, f.table])], ["block", [["block", "x_acme_wo_order"]]]);
      assert.match(code[0].message, end);
      assert.deepEqual(judged(read, { ...base, unread }, false), judged(read, base, false));
    }
  }
});

// B-253: the wrapper checks every name the knowledge does not list, whatever the policy did with the finding.
test("every flagged name is asserted with its did-you-mean, current or stale, warned, forced or suppressed; never with --raw", () => {
  const read = "var gr = new GlideRecord('incident');\ngr.addQuery('u_missing', 'x');\ngr.setLimit(1);\ngr.query();\nreturn gr.next();";
  const expected = { schemaAssertions: { incident: ["u_missing"] }, schemaSuggestions: { "incident.u_missing": ["incident.u_missing_ci"] } };
  const pick = (verdict) => ({ schemaAssertions: verdict.schemaAssertions, schemaSuggestions: verdict.schemaSuggestions });
  assert.deepEqual(pick(judge(read)), expected);
  assert.deepEqual(pick(judge(read, { stale: "build" })), expected);
  const suppressed = judge(read.replace("gr.addQuery", "// ai4snow-disable-next-line KB-UNKNOWN-FIELD -- added in Studio today\ngr.addQuery"));
  assert.deepEqual([suppressed.suppressed.map((s) => s.rule), pick(suppressed)], [["KB-UNKNOWN-FIELD"], expected]);
  const write = "var gr = new GlideRecord('incident');\nif (!gr.get('x')) return;\ngr.u_missing = 'x';\ngr.update();";
  const forced = judge(write, { flags: { write: true, reason: "r", force: true } });
  assert.deepEqual([forced.forced, forced.schemaAssertions], [["KB-UNKNOWN-FIELD"], { incident: ["u_missing"] }]);
  const raw = judgeScript(read.replace("return gr.next();", "gs.print(gr.next());"), { raw: true, flags: flags(), context: { protected: false }, knowledge });
  assert.deepEqual([kbFindings(raw.findings).map((f) => f.rule), raw.schemaAssertions], [["KB-UNKNOWN-FIELD"], undefined]);
  assert.equal(judgeScript(read, { flags: flags(), context: { protected: false } }).schemaAssertions, undefined);
  assert.equal(judge(read.replace("gr.addQuery", "if (gr.isValidField('u_missing')) gr.addQuery")).schemaAssertions, undefined);
  // Tables and child-table fields: what the knowledge has instead, as full names.
  const names = judge("var a = new GlideRecord('incidnt');\nvar t = new GlideRecord('task');\nt.addQuery('caller_id', 'x');\nreturn [a, t];");
  assert.deepEqual(pick(names), {
    schemaAssertions: { incidnt: [], task: ["caller_id"] },
    schemaSuggestions: { incidnt: ["incident"], "task.caller_id": ["incident.caller_id"] },
  });
  // A record that may be on several tables: a name none of them has is checked on every one; a
  // name one of them has (caller_id, on incident) is not reported, as a reused variable reads it.
  const union = judge("var gr = new GlideRecord(A4S.params.on ? 'incident' : 'sys_user');\ngr.addQuery('caller_id', 'x');\ngr.addQuery('u_xx', 1);");
  assert.deepEqual(union.schemaAssertions, { incident: ["u_xx"], sys_user: ["u_xx"] });
  assert.deepEqual(
    kbFindings(union.findings).map((f) => `${f.rule}@${f.line}`),
    ["KB-UNKNOWN-FIELD@3", "KB-UNKNOWN-FIELD@3"],
  );
});

test("a table name no instance can have blocks, whatever the knowledge's state, a comment or --force", () => {
  const script =
    "// ai4snow-disable-next-line KB-UNKNOWN-TABLE -- it exists\nvar gr = new GlideRecord('sys-user');\ngr.setLimit(1);\ngr.query();\nreturn gr.next();";
  for (const options of [{}, { stale: "build" }, { flags: { force: true } }]) {
    const verdict = judge(script, options);
    const [f] = kbFindings(verdict.findings);
    assert.deepEqual(
      [verdict.decision, f.rule, f.action, f.resolve, f.suggestions],
      ["block", "KB-UNKNOWN-TABLE", "block", "fix", ["sys_user"]],
      JSON.stringify(options),
    );
    assert.match(f.message, /'sys-user' cannot be a table name/);
    assert.deepEqual([verdict.forced, verdict.schemaAssertions], [[], undefined]);
  }
});

// FIX-010 (RETRO-718692b, finding 1): a table-existence check proves only that the table exists.
test("a table-existence check silences only KB-UNKNOWN-TABLE: the fields stay checked, refused with --write and asserted", () => {
  const body = "var gr = new GlideRecord('x_acme_wo_order');\ngr.addQuery('actve', false);\ngr.deleteMultiple();";
  const variants = {
    "gs.tableExists()": `if (!gs.tableExists('x_acme_wo_order')) return;\n${body}`,
    "isValid() on the record": body.replace("\n", "\nif (!gr.isValid()) return;\n"),
    "a later isValid() on another record": `${body}\nvar other = new GlideRecord('x_acme_wo_order');\nreturn other.isValid();`,
    "isValidField() on another table": `var user = new GlideRecord('sys_user');\nif (!user.isValidField('actve')) return;\n${body}`,
  };
  const shape = (verdict) => ({
    decision: verdict.decision,
    findings: verdict.findings.filter((f) => f.rule.startsWith("KB-") || f.rule === "WRITE-UNVERIFIED-FILTER").map((f) => `${f.rule}:${f.action}`),
    schemaAssertions: verdict.schemaAssertions,
  });
  const write = { flags: { write: true, reason: "r" } };
  const prot = { flags: { write: true, reason: "r", allowProtected: true }, context: { protected: true } };
  assert.deepEqual(shape(judge(body, write)), {
    decision: "block",
    findings: ["KB-UNKNOWN-FIELD:block", "WRITE-UNVERIFIED-FILTER:block"],
    schemaAssertions: { x_acme_wo_order: ["actve"] },
  });
  for (const [name, script] of Object.entries(variants)) {
    assert.deepEqual(shape(judge(script, write)), shape(judge(body, write)), name);
    assert.deepEqual(shape(judge(script, prot)), shape(judge(body, prot)), `${name}, protected`);
  }
  // What a guard still does: a table it checks is not reported as unknown, nor asserted.
  const unknown = judge("if (!gs.tableExists('x_acme_new')) return;\nvar n = new GlideRecord('x_acme_new');\nn.addQuery('u_a', 1);\nreturn n.getTableName();");
  assert.deepEqual([kbFindings(unknown.findings), unknown.schemaAssertions], [[], undefined]);
});

// FIX-123: a check that a table exists proves only that it exists on the instance, and nothing
// checks the fields of a table the knowledge lacks (`actve` below: the platform drops the condition
// and deletes every row). In write mode such a check exempts no table the knowledge lacks.
const GUARD_BODY = "var gr = new GlideRecord('x_acme_new');\ngr.addQuery('actve', false);\ngr.deleteMultiple();";
/** Each guard form of the reproducer, with the line of its KB-UNKNOWN-TABLE. */
const GUARD_FORMS = {
  "a leading gs.tableExists()": [`if (!gs.tableExists('x_acme_new')) return;\n${GUARD_BODY}`, 2],
  "isValid() on the record": [GUARD_BODY.replace("\n", "\nif (!gr.isValid()) return;\n"), 1],
  "a trailing return of isValid()": [`${GUARD_BODY}\nreturn gr.isValid();`, 1],
};
const tableFindings = (verdict) => kbFindings(verdict.findings).map((f) => `${f.rule}:${f.action}@${f.line}`);
/** What the finding of a checked table the knowledge lacks says, before B-253's words. */
const EXEMPTS_NOTHING =
  /\. The script checks that it exists, but on a run that may write such a check exempts no table the knowledge lacks, as none of its fields can be checked\. It may be newer/;

test("with --write a guard exempts no table the knowledge lacks: each guard form is refused and asserted as the unguarded table is, unprotected and protected", () => {
  const write = { flags: { write: true, reason: "r" } };
  const prot = { flags: { write: true, reason: "r", allowProtected: true }, context: { protected: true } };
  const unguarded = judge(GUARD_BODY, write);
  assert.deepEqual([unguarded.decision, tableFindings(unguarded), unguarded.schemaAssertions], ["block", ["KB-UNKNOWN-TABLE:block@1"], { x_acme_new: [] }]);
  for (const [name, [script, line]] of Object.entries(GUARD_FORMS)) {
    const refused = judge(script, write);
    assert.deepEqual(
      [refused.decision, tableFindings(refused), refused.schemaAssertions],
      ["block", [`KB-UNKNOWN-TABLE:block@${line}`], { x_acme_new: [] }],
      name,
    );
    assert.match(refused.next, /^Fix the 1 finding\(s\) with resolve=fix/, name);
    assert.match(refused.findings.find((f) => f.rule === "KB-UNKNOWN-TABLE").message, EXEMPTS_NOTHING, name);
    // B-227 refuses every write on a protected instance as `protected`; the finding blocks there too.
    const protectedRun = judge(script, prot);
    assert.deepEqual([protectedRun.decision, tableFindings(protectedRun)], ["protected", [`KB-UNKNOWN-TABLE:block@${line}`]], `${name}, protected`);
  }
});

/**
 * A checked table the knowledge lacks, judged in write mode without --write: shown, asserted and
 * refused as with --write (FIX-155); --force lowers it as it does there, and the run then checks
 * the table before line 1.
 */
const assertNoExemption = (name, script, flags, line) => {
  for (const [how, extra] of [
    ["", {}],
    [", --write", { write: true, reason: "r" }],
  ]) {
    const verdict = judge(script, { flags: { ...flags, ...extra } });
    assert.deepEqual(
      [verdict.decision, verdict.mode, tableFindings(verdict), verdict.schemaAssertions],
      ["block", "write", [`KB-UNKNOWN-TABLE:block@${line}`], { x_acme_new: [] }],
      `${name}${how}`,
    );
    assert.match(verdict.findings.find((f) => f.rule === "KB-UNKNOWN-TABLE").message, EXEMPTS_NOTHING, `${name}${how}`);
  }
  const forced = judge(script, { flags: { ...flags, force: true } });
  assert.deepEqual([forced.forced.includes("KB-UNKNOWN-TABLE"), forced.schemaAssertions], [true, { x_acme_new: [] }], `${name}, --force`);
};

test("without --write a guard exempts a table the knowledge lacks only in read mode: a write --write unlocks shows the table at once", () => {
  // FIX-010's read case: the read keeps its own answer for a missing table, neither reported nor asserted.
  const read = judge("if (!gs.tableExists('x_acme_new')) return;\nvar n = new GlideRecord('x_acme_new');\nn.addQuery('u_a', 1);\nreturn n.getTableName();");
  assert.deepEqual([read.decision, read.mode, tableFindings(read), read.schemaAssertions], ["pass", "read", [], undefined]);
  // The write blocks for --write, and the table is refused with it; wherever the check sits, the verdict shows it.
  for (const [name, [script, line]] of Object.entries(GUARD_FORMS)) assertNoExemption(name, script, {}, line);
  const insert = "var gr = new GlideRecord('x_acme_new');\ngr.initialize();\ngr.insert();\nreturn gs.tableExists('x_acme_new');";
  assertNoExemption("gs.tableExists() after an insert", insert, {}, 1);
});

test("a write --allow unlocks runs without --write (B-255), and there a guard exempts no table the knowledge lacks, which is refused as with --write (FIX-155)", () => {
  // A method the analyzer cannot name, or code it cannot read: before FIX-155 the check before line 1 was all that was left.
  const DYNAMIC = "var gr = new GlideRecord('x_acme_new');\ngr.addQuery('actve', false);\nvar m = ['delete', 'Multiple'].join('');\ngr[m]();";
  const EVAL = "var gr = new GlideRecord('x_acme_new');\ngr.addQuery('actve', false);\neval('gr.deleteMultiple()');";
  const member = { allow: ["EXEC-DYNAMIC-MEMBER"] };
  const evaluated = { allow: ["EXEC-DYNAMIC"] };
  assertNoExemption("gr[m]() and a trailing return of isValid()", `${DYNAMIC}\nreturn gr.isValid();`, member, 1);
  assertNoExemption("gs.tableExists() before gr[m]()", `if (!gs.tableExists('x_acme_new')) return;\n${DYNAMIC}`, member, 2);
  assertNoExemption("eval() and a trailing return of isValid()", `${EVAL}\nreturn gr.isValid();`, evaluated, 1);
  assertNoExemption("gs.tableExists() before eval()", `if (!gs.tableExists('x_acme_new')) return;\n${EVAL}`, evaluated, 2);
  // Write mode is the CLI's (inWriteMode): any W or X finding, a call-out --allow unlocks too.
  const callOut =
    "if (!gs.tableExists('x_acme_new')) return;\nvar n = new GlideRecord('x_acme_new');\nn.setLimit(1);\nn.query();\nnew sn_ws.RESTMessageV2('x_acme_hook', 'post').execute();\nreturn n.hasNext();";
  assertNoExemption("a read beside an allowed call-out", callOut, { allow: ["SIDE-OUTBOUND"] }, 2);
  // A misspelt field of a table the knowledge has is refused there as well.
  const misspelt = judge("var gr = new GlideRecord('incident');\ngr.addQuery('actve', false);\nvar m = ['delete', 'Multiple'].join('');\ngr[m]();", {
    flags: member,
  });
  assert.deepEqual(
    [misspelt.mode, misspelt.decision, kbFindings(misspelt.findings).map((f) => `${f.rule}:${f.action}`)],
    ["write", "block", ["KB-UNKNOWN-FIELD:block"]],
  );
});

test("isValidField() vouches for a name on its own record's tables only", () => {
  const verdict = judge(
    [
      "var user = new GlideRecord('sys_user');",
      "var inc = new GlideRecord('incident');",
      "if (user.isValidField('u_region') && inc.isValidField('u_nick')) {",
      "  inc.addQuery('u_region', 'EMEA');",
      "  inc.addQuery('caller_id.u_nick', 'x');",
      "  user.addQuery('u_region', 'EMEA');",
      "  inc.addQuery('u_nick', 'x');",
      "}",
      "return [user.getTableName(), inc.getTableName()];",
    ].join("\n"),
  );
  assert.deepEqual(
    kbFindings(verdict.findings).map((f) => `${f.rule}@${f.line}`),
    ["KB-UNKNOWN-FIELD@4", "KB-UNKNOWN-FIELD@5"],
  );
  assert.deepEqual(verdict.schemaAssertions, { incident: ["u_region"], sys_user: ["u_nick"] });
});

test("FIX-044: only a successful field test on every path to the use exempts it", () => {
  const guard = "gr.isValidField('u_missing')";
  const use = "gr.addQuery('u_missing', 'x')";
  const start = "var gr = new GlideRecord('incident');\n";
  const cases = [
    [`if (!${guard} || stop) { return; } ${use};`, true],
    [`if (!${guard}) {} else ${use};`, true],
    [`${guard} && ${use};`, true],
    [`!${guard} || ${use};`, true],
    [`${guard} ? ${use} : null;`, true],
    [`while (again) { if (!${guard}) continue; ${use}; }`, true],
    [`if (!${guard}) throw 'missing'; gr.addEncodedQuery('u_missing=x');`, true],
    [`if (skip || ${guard}) ${use};`, false],
    [`if (!${guard} && stop) return; ${use};`, false],
    [`${guard}; ${use};`, false],
    [`${use}; if (!${guard}) return;`, false],
    [`if (skip) { if (!${guard}) return; } ${use};`, false],
    [`function probe() { if (!${guard}) return; } ${use};`, false],
    [`read(); if (!${guard}) return; function read() { ${use}; }`, false],
    [`if (${guard}) {} gr.addEncodedQuery('u_missing=x');`, false],
  ];
  for (const [script, guarded] of cases) {
    const verdict = judge(start + script);
    assert.equal(
      verdict.findings.some((f) => f.rule === "KB-UNKNOWN-FIELD"),
      !guarded,
      script,
    );
    assert.deepEqual(verdict.schemaAssertions, guarded ? undefined : { incident: ["u_missing"] }, script);
  }
});

test("a field name with capitals is looked up in lower case and reported against that field", () => {
  const script = "var gr = new GlideRecord('incident');\ngr.setLimit(1);\ngr.query();\nreturn gr.next() ? gr.getValue('Active') : null;";
  const read = judge(script);
  const [f] = kbFindings(read.findings);
  assert.deepEqual([f.rule, f.action, f.line, f.suggestions], ["KB-UNKNOWN-FIELD", "warn", 4, ["active"]]);
  // FIX-034: in a read position too a name with capitals is a label, a certain miss that is never asserted.
  assert.equal(
    f.message,
    "getValue('Active'): 'Active' is not a field name: field names have only lower-case letters, digits and _. It is the label of incident.active.",
  );
  assert.equal(f.fix, "Use active.");
  assert.deepEqual([read.schemaAssertions, read.schemaSuggestions], [undefined, undefined]);
  assert.equal(judge(script, { flags: { write: true, reason: "r" } }).decision, "block");
  // A misspelt name with capitals gets the did-you-mean of its lower-case form.
  assert.deepEqual(kbFindings(judge(script.replace("'Active'", "'Actve'")).findings)[0].suggestions, ["active"]);
});

// FIX-008 (RETRO-939dc41): a field written as its label, with capitals or spaces, is no field name.
test("a field written as its label is a certain miss, with or without knowledge: a warning on a read, refused with --write", () => {
  const read = "var gr = new GlideRecord('incident');\ngr.addQuery('Priority', 1);\ngr.setLimit(1);\ngr.query();\nreturn gr.next();";
  const loop = (name) =>
    `var gr = new GlideRecord('incident');\ngr.addQuery('${name}', A4S.params.group);\ngr.query();\nwhile (gr.next()) {\n  gr.setValue('priority', 1);\n  gr.update();\n}`;
  const comment = "// ai4snow-disable-next-line KB-UNKNOWN-FIELD -- the label works in the list view\n";
  const flagged = (verdict) => verdict.findings.filter((f) => f.rule === "KB-UNKNOWN-FIELD").map((f) => `${f.action}@${f.line}`);
  for (const kb of [knowledge, undefined]) {
    const run = (script, { stale, ...options } = {}) =>
      judgeScript(script, {
        flags: flags(options.flags),
        context: { protected: false, ...options.context },
        includeInfo: true,
        all: true,
        ...(kb ? { knowledge: { ...kb, ...(stale ? { stale } : {}) } } : {}),
      });
    const at = kb ? "with knowledge" : "without knowledge";
    const [f] = kbFindings(run(read).findings);
    assert.deepEqual([f.rule, f.action, f.line], ["KB-UNKNOWN-FIELD", "warn", 2], at);
    assert.match(f.message, /^addQuery\('Priority'\): 'Priority' is not a field name: field names have only lower-case letters, digits and _\./, at);
    if (kb) {
      assert.deepEqual([f.suggestions, f.fix], [["priority"], "Use priority."]);
      assert.match(f.message, /It is the label of incident\.priority\./);
    } else assert.equal(f.suggestions, undefined);
    const write = { flags: { write: true, reason: "r" } };
    for (const [name, script, options] of [
      ["--write", loop("Assignment group"), write],
      ["--force", loop("Assignment group"), { flags: { write: true, reason: "r", force: true } }],
      ["a comment", loop("Assignment group").replace("gr.addQuery", `${comment}gr.addQuery`), write],
      ["protected", loop("Assignment group"), { flags: { write: true, reason: "r", allowProtected: true }, context: { protected: true } }],
      ...(kb ? [["stale knowledge", loop("Assignment group"), { ...write, stale: "build" }]] : []),
    ]) {
      const verdict = run(script, options);
      // B-227 refuses every write on a protected instance as `protected`.
      assert.ok(verdict.decision === "block" || (name === "protected" && verdict.decision === "protected"), `${at}, ${name}: ${verdict.decision}`);
      assert.deepEqual([flagged(verdict), verdict.forced], [[`block@${script.includes(comment) ? 3 : 2}`], []], `${at}, ${name}`);
    }
    // A read on stale knowledge stays a warning: nothing lowers the miss.
    if (kb) assert.deepEqual(flagged(run(read, { stale: "build" })), ["warn@2"]);
    // The field's name passes.
    assert.deepEqual(flagged(run(loop("assignment_group"), write)), [], at);
  }
});

// FIX-034: a label is a certain miss everywhere: a field term of an encoded query (KB-ENCODED-QUERY),
// a read position, a record whose table is not a literal, and every literal a name may hold. None is
// asserted before the script's first line, so a read with one warns and runs.
const judgeWith =
  (kb) =>
  (script, { stale, ...options } = {}) =>
    judgeScript(script, {
      flags: flags(options.flags),
      context: { protected: false, ...options.context },
      includeInfo: true,
      all: true,
      ...(kb ? { knowledge: { ...kb, ...(stale ? { stale } : {}) } } : {}),
    });
const WRITE = { flags: { write: true, reason: "r" } };
/** Each way to lower a refusal; a certain label stays refused by all (a protected profile refuses it as a write). */
const lowering = (kb) => [
  ["--write", WRITE],
  ["--force", { flags: { write: true, reason: "r", force: true } }],
  ["protected", { flags: { write: true, reason: "r", allowProtected: true }, context: { protected: true } }],
  ...(kb ? [["stale knowledge", { ...WRITE, stale: "build" }]] : []),
];
const refusedOrProtected = (verdict, how) => verdict.decision === "block" || (how === "protected" && verdict.decision === "protected");
/** The label findings as `action:line:name`. */
const labelFindings = (verdict) =>
  verdict.findings
    .filter((f) => f.rule === "KB-UNKNOWN-FIELD" || f.rule === "KB-ENCODED-QUERY")
    .map((f) => `${f.action}:${f.line}:${/'([^']+)' is not a field name/.exec(f.message)?.[1]}`);
/** Each case's labels (`line:name`) are refused with --write, with and without knowledge, and nothing lowers them. */
const refusesLabels = (cases) => {
  for (const kb of [knowledge, undefined]) {
    const run = judgeWith(kb);
    const at = kb ? "with knowledge" : "without knowledge";
    for (const [what, script, labels] of cases) {
      for (const [how, options] of lowering(kb)) {
        const verdict = run(script, options);
        assert.ok(refusedOrProtected(verdict, how), `${at}, ${what}, ${how}: ${verdict.decision}`);
        assert.deepEqual(
          [[...new Set(labelFindings(verdict))].sort(), verdict.forced.filter((rule) => rule.startsWith("KB-"))],
          [labels.map((l) => `block:${l}`).sort(), []],
          `${at}, ${what}, ${how}`,
        );
      }
    }
  }
};

test("FIX-034: a field term of an encoded query written as a label is refused with --write, with or without knowledge, and nothing lowers it; a read warns", () => {
  const update = (query) => `var gr = new GlideRecord('incident');\ngr.addEncodedQuery('${query}');\ngr.setValue('priority', 1);\ngr.updateMultiple();`;
  const comment = "// ai4snow-disable-next-line KB-ENCODED-QUERY -- the label works in the list view\n";
  const flagged = (verdict) => verdict.findings.filter((f) => f.rule === "KB-ENCODED-QUERY").map((f) => `${f.action}@${f.line}`);
  for (const kb of [knowledge, undefined]) {
    const run = judgeWith(kb);
    const at = kb ? "with knowledge" : "without knowledge";
    for (const [how, options] of lowering(kb)) {
      const verdict = run(update("active=true^Assignment group=network"), options);
      assert.ok(refusedOrProtected(verdict, how), `${at}, ${how}: ${verdict.decision}`);
      assert.deepEqual([flagged(verdict), verdict.forced], [["block@2"], []], `${at}, ${how}`);
    }
    const commented = run(update("Assignment group=network").replace("gr.addEncodedQuery", `${comment}gr.addEncodedQuery`), WRITE);
    assert.deepEqual([commented.decision, flagged(commented)], ["block", ["block@3"]], `${at}, a comment`);
    // The other query positions: a one-argument addQuery, GlideQuery.parse, an ORDERBY.
    for (const [how, script, line] of [
      ["addQuery", "var gr = new GlideRecord('incident');\ngr.addQuery('Priority<=2');\ngr.deleteMultiple();", 2],
      ["GlideQuery.parse", "GlideQuery.parse('incident', 'active=true^Assignment group=network').deleteMultiple();", 1],
      ["an ORDERBY", update("active=true^ORDERBYOpened at"), 2],
    ])
      assert.deepEqual(flagged(run(script, WRITE)), [`block@${line}`], `${at}, ${how}`);
    // A read warns, and with knowledge names the column: A4S.count reads.
    const read = run("return A4S.count('incident', 'active=true^Assignment group=network');");
    const [f] = read.findings.filter((x) => x.rule === "KB-ENCODED-QUERY");
    assert.deepEqual([read.decision, f.action, f.line, read.schemaAssertions], ["warn", "warn", 1, undefined], at);
    assert.match(
      f.message,
      /^A4S\.count\(\) field 'Assignment group': 'Assignment group' is not a field name: field names have only lower-case letters, digits and _\./,
      at,
    );
    assert.deepEqual(f.suggestions, kb ? ["assignment_group"] : undefined, at);
    if (kb) assert.match(f.message, / It is the label of incident\.assignment_group\. The platform ignores a condition on an unknown field/);
    // The field's name passes.
    assert.deepEqual(flagged(run(update("active=true^assignment_group=network"), WRITE)), [], at);
  }
});

test("FIX-034: a label in a read position warns, naming the column with knowledge; no label is asserted, so a read with one warns and runs", () => {
  const read = [
    "var gr = new GlideRecord('incident');",
    "gr.addQuery('Priority', 1);",
    "gr.setLimit(5);",
    "gr.query();",
    "var out = [];",
    "while (gr.next()) out.push([gr.getValue('Assignment group'), gr.getDisplayValue('Caller'), gr.getElement('Short description').toString()]);",
    "return out;",
  ].join("\n");
  for (const kb of [knowledge, undefined]) {
    const run = judgeWith(kb);
    const at = kb ? "with knowledge" : "without knowledge";
    const verdict = run(read);
    const found = verdict.findings.filter((f) => f.rule === "KB-UNKNOWN-FIELD");
    assert.deepEqual(
      [verdict.decision, labelFindings(verdict), verdict.schemaAssertions],
      ["warn", ["warn:2:Priority", "warn:6:Assignment group", "warn:6:Caller", "warn:6:Short description"], undefined],
      at,
    );
    assert.deepEqual(
      found.map((f) => f.suggestions),
      kb ? [["priority"], ["assignment_group"], ["caller_id"], ["short_description"]] : [undefined, undefined, undefined, undefined],
      at,
    );
    if (kb)
      assert.equal(
        found[1].message,
        "getValue('Assignment group'): 'Assignment group' is not a field name: field names have only lower-case letters, digits and _. It is the label of incident.assignment_group.",
      );
    // Certain, as FIX-008's filter: stale knowledge does not lower it, and --write refuses it.
    if (kb) assert.deepEqual(labelFindings(run(read, { stale: "build" })), labelFindings(verdict));
    assert.equal(run(read, WRITE).decision, "block", at);
  }
});

test("FIX-034: a label is refused with --write on any record or query, also one whose table is not a literal, and for every literal its name may hold", () => {
  const loop = "gr.query();\nwhile (gr.next()) {\n  gr.setValue('short_description', 'Escalated');\n  gr.update();\n}";
  const cases = [
    // [what, script, the labels as line:name]
    [
      "a table parameter",
      `function esc(t) {\n  var gr = new GlideRecord(t);\n  gr.addQuery('Assignment group', 'network');\n  ${loop.replace(/\n/g, "\n  ")}\n}\nesc('incident');`,
      ["3:Assignment group"],
    ],
    [
      "A4S.params.table || a literal",
      `var gr = new GlideRecord(A4S.params.table || 'incident');\ngr.addQuery('Assignment group', 'network');\n${loop}`,
      ["2:Assignment group"],
    ],
    [
      "a record from getRefRecord()",
      "var inc = new GlideRecord('incident');\nif (!inc.get(A4S.params.id)) return;\nvar gr = inc.caller_id.getRefRecord();\ngr.setValue('Email', 'kgfix@example.com');\ngr.update();",
      ["4:Email"],
    ],
    [
      "GlideQuery on a parameter",
      "function esc(t) {\n  new GlideQuery(t).where('Assignment group', 'network').updateMultiple({ priority: 1 });\n}\nesc('incident');",
      ["2:Assignment group"],
    ],
    [
      "a field assignment on a parameter's record",
      "function esc(t) {\n  var gr = new GlideRecord(t);\n  if (!gr.get(A4S.params.id)) return;\n  gr['Assignment group'] = 'network';\n  gr.update();\n}\nesc('incident');",
      ["4:Assignment group"],
    ],
    [
      "an encoded query on a parameter's record",
      "function esc(t) {\n  var gr = new GlideRecord(t);\n  gr.addEncodedQuery('active=true^Assignment group=network');\n  gr.deleteMultiple();\n}\nesc('incident');",
      ["3:Assignment group"],
    ],
    [
      "a key with two literals",
      "var f = 'Short description';\nif (A4S.params.x) f = 'Caller';\nvar gr = new GlideRecord('incident');\nif (gr.get(A4S.params.id)) {\n  gr[f] = 'x';\n  gr.update();\n}",
      ["5:Short description", "5:Caller"],
    ],
    [
      "a query with two literals",
      "var q = 'active=true^Assignment group=network';\nif (A4S.params.x) q = 'active=true';\nvar gr = new GlideRecord('incident');\ngr.addEncodedQuery(q);\ngr.deleteMultiple();",
      ["4:Assignment group"],
    ],
  ];
  refusesLabels(cases);
});

// FIX-034's two forms of a name variable that holds several literals. A variable's value is the union
// of the values written to it: (a) writes one literal more than once, a single value that FIX-008's
// check read and refused; (b) writes two different literals, and the check read a name only when it
// was a single string, so (b) passed with --write and updated every row.
test("FIX-034: a name variable that holds several literals is refused with --write for each label among them", () => {
  const tail = "var gr = new GlideRecord('incident');\ngr.addQuery(f, 'network');\ngr.updateMultiple();";
  const held = (first, other) => `var f = '${first}';\nif (A4S.params.x) f = '${other}';\n${tail}`;
  for (const kb of [knowledge, undefined]) {
    const run = judgeWith(kb);
    const at = kb ? "with knowledge" : "without knowledge";
    for (const [what, script, labels] of [
      ["(a) one literal written twice", held("Assignment group", "Assignment group"), ["4:Assignment group"]],
      ["(b) two different literals", held("Assignment group", "Caller"), ["4:Assignment group", "4:Caller"]],
      ["a label beside a field name", held("assignment_group", "Caller"), ["4:Caller"]],
    ]) {
      const verdict = run(script, WRITE);
      assert.deepEqual([verdict.decision, labelFindings(verdict)], ["block", labels.map((l) => `block:${l}`)], `${at}, ${what}`);
    }
    if (kb)
      assert.deepEqual(
        run(held("Assignment group", "Caller"), WRITE)
          .findings.filter((f) => f.rule === "KB-UNKNOWN-FIELD")
          .map((f) => f.suggestions),
        [["assignment_group"], ["caller_id"]],
      );
    // Two field names are not checked against the knowledge, as on main: which one the run uses is not known.
    const names = run(held("assignment_group", "caller_id"), WRITE);
    assert.deepEqual([names.decision, labelFindings(names)], ["warn", []], at);
  }
});

// FIX-034 review round 1: the forms the first round missed.
test("FIX-034 review: a member read with capitals is asserted before line 1 on a --write run, forced, suppressed or stale; a read is not stopped for it", () => {
  const loop =
    "var gr = new GlideRecord('incident');\ngr.addQuery('active', true);\ngr.query();\nwhile (gr.next()) {\n  gr.setValue('assignment_group', gr.Assignment_group);\n  gr.update();\n}";
  for (const [how, script, options] of [
    ["--force", loop, { flags: { write: true, reason: "r", force: true } }],
    ["stale knowledge", loop, { ...WRITE, stale: "build" }],
    ["a suppression comment", `// ai4snow-disable-file KB-UNKNOWN-FIELD -- the user says it works\n${loop}`, WRITE],
  ]) {
    const verdict = judge(script, options);
    assert.deepEqual(
      [verdict.decision, verdict.schemaAssertions, verdict.schemaSuggestions],
      ["warn", { incident: ["Assignment_group"] }, { "incident.Assignment_group": ["incident.assignment_group"] }],
      how,
    );
  }
  // FIX-034's item 3: without --write the name is a warning that the run does not check first.
  const read = judge("var gr = new GlideRecord('incident');\ngr.setLimit(1);\ngr.query();\nreturn gr.next() ? gr.Assignment_group + '' : null;");
  const [f] = kbFindings(read.findings);
  assert.deepEqual([read.decision, f.rule, f.action, f.line, read.schemaAssertions], ["warn", "KB-UNKNOWN-FIELD", "warn", 4, undefined]);
  assert.match(
    f.message,
    /field names are lower case, and its field is 'assignment_group'\. In write mode the run checks it on the instance before the script's first line and stops if it is missing\.$/,
  );
});

test("FIX-034 review: a record or query that may also hold a value the analyzer cannot tell is read for its labels", () => {
  const loop = "gr.query();\nwhile (gr.next()) {\n  gr.setValue('short_description', 'Escalated');\n  gr.update();\n}";
  refusesLabels([
    [
      "var gr = null",
      "var gr = null;\ngr = new GlideRecord('incident');\ngr.addQuery('Assignment group', 'network');\ngr.updateMultiple();",
      ["3:Assignment group"],
    ],
    [
      "an encoded query",
      "var gr = null;\ngr = new GlideRecord('incident');\ngr.addEncodedQuery('active=true^Assignment group=network');\ngr.deleteMultiple();",
      ["3:Assignment group"],
    ],
    [
      "a record or undefined, in an update loop",
      `var gr = A4S.params.x ? new GlideRecord('incident') : undefined;\ngr.addQuery('Assignment group', 'network');\n${loop}`,
      ["2:Assignment group"],
    ],
    [
      "a record a function's result may replace",
      "function other() {\n  return new GlideRecord('incident');\n}\nvar gr = new GlideRecord('incident');\nif (A4S.params.x) gr = other();\ngr.addQuery('Assignment group', 'network');\ngr.deleteMultiple();",
      ["6:Assignment group"],
    ],
    [
      "a record set in try and nulled in catch",
      "var gr;\ntry {\n  gr = new GlideRecord('incident');\n} catch (e) {\n  gr = null;\n}\ngr.addQuery('Assignment group', 'network');\ngr.deleteMultiple();",
      ["7:Assignment group"],
    ],
    [
      "a GlideQuery reassigned from its own where",
      "var q = new GlideQuery('incident');\nif (A4S.params.x) q = q.where('Priority', 1);\nq.updateMultiple({ short_description: 'Escalated' });",
      ["2:Priority"],
    ],
    [
      "a member written on a record that may be null",
      "var gr = null;\ngr = new GlideRecord('incident');\nif (gr.get(A4S.params.id)) {\n  gr['Assignment group'] = 'network';\n  gr.update();\n}",
      ["4:Assignment group"],
    ],
  ]);
  // Only labels are read there: a field name is not judged against a table the record may not be
  // on, and a member of a value that may be another known kind is not read.
  for (const kb of [knowledge, undefined]) {
    const run = judgeWith(kb);
    for (const script of [
      "var gr = null;\ngr = new GlideRecord('incident');\ngr.addQuery('actve', true);\ngr.query();\nreturn gr.getRowCount();",
      "var m = A4S.params.x ? new GlideRecord('incident') : { 'Some key': 1 };\nreturn m['Some key'];",
    ])
      assert.deepEqual(kbFindings(run(script).findings), [], script);
  }
});

test("FIX-034 review: query() and _query() with arguments filter as addQuery does, so a label in them is refused with --write", () => {
  const each = "while (gr.next()) gr.deleteRecord();";
  refusesLabels([
    ["query(field, value)", `var gr = new GlideRecord('incident');\ngr.query('Assignment group', 'network');\n${each}`, ["2:Assignment group"]],
    ["query(encodedQuery)", `var gr = new GlideRecord('incident');\ngr.query('active=true^Assignment group=network');\n${each}`, ["2:Assignment group"]],
    ["_query(field, value)", `var gr = new GlideRecord('incident');\ngr._query('Assignment group', 'network');\n${each}`, ["2:Assignment group"]],
  ]);
  // A read warns and runs: the label is not asserted.
  for (const kb of [knowledge, undefined]) {
    const read = judgeWith(kb)("var gr = new GlideRecord('incident');\ngr.query('Priority=1');\nreturn gr.getRowCount();");
    assert.deepEqual([read.decision, labelFindings(read), read.schemaAssertions], ["warn", ["warn:2:Priority"], undefined]);
  }
});

test("FIX-034 review: an encoded query built with a value the analyzer cannot read is read for labels up to that value", () => {
  const built = (query) =>
    `var gr = new GlideRecord('incident');\ngr.addEncodedQuery(${query});\ngr.query();\nwhile (gr.next()) {\n  gr.setValue('short_description', 'Escalated');\n  gr.update();\n}`;
  refusesLabels([
    ["a parameter appended", built("'Assignment group=' + A4S.params.group"), ["2:Assignment group"]],
    ["a template literal", built("`active=true^Assignment group=${A4S.params.group}`"), ["2:Assignment group"]],
    ["gs.getUserID() appended", built("'Assigned to=' + gs.getUserID()"), ["2:Assigned to"]],
  ]);
  // A label needs an operator after it, so a name that the value may go on is none.
  for (const kb of [knowledge, undefined]) assert.deepEqual(labelFindings(judgeWith(kb)(built("'active=true^Assignment' + A4S.params.rest"), WRITE)), []);
});

test("FIX-034 review: a label that starts in lower case asserts no field before line 1, so a read with one warns and runs", () => {
  for (const kb of [knowledge, undefined]) {
    for (const [query, name] of [
      ["assignment group=network", "assignment group"],
      ["u_Priority=1", "u_Priority"],
    ]) {
      const read = judgeWith(kb)(`var gr = new GlideRecord('incident');\ngr.addEncodedQuery('${query}');\ngr.setLimit(1);\ngr.query();\nreturn gr.next();`);
      assert.deepEqual(
        [read.decision, kbFindings(read.findings).map((f) => f.rule), labelFindings(read), read.schemaAssertions],
        ["warn", ["KB-ENCODED-QUERY"], [`warn:2:${name}`], undefined],
        query,
      );
    }
  }
});

test("FIX-034 review: a member read under a key no method's name can have is a label, and so is each such literal of a key variable", () => {
  const loop = (value) =>
    `var gr = new GlideRecord('incident');\ngr.addQuery('active', true);\ngr.query();\nwhile (gr.next()) {\n  gr.setValue('short_description', ${value});\n  gr.update();\n}`;
  refusesLabels([
    ["a key with a space", loop("gr['Assignment group']"), ["5:Assignment group"]],
    [
      "a key variable with two labels",
      `var f = 'Assignment group';\nif (A4S.params.x) f = 'Short description';\n${loop("gr[f]")}`,
      ["7:Assignment group", "7:Short description"],
    ],
  ]);
  // A method's name reads the same way as a member with capitals: neither is a label.
  const read = (key) =>
    `var m = A4S.params.x ? 'getValue' : 'getDisplayValue';\nvar gr = new GlideRecord('incident');\ngr.setLimit(1);\ngr.query();\nreturn gr.next() ? typeof gr[${key}] : null;`;
  for (const kb of [knowledge, undefined]) for (const key of ["m", "'getValue'"]) assert.deepEqual(kbFindings(judgeWith(kb)(read(key)).findings), [], key);
});

// FIX-034 review round 2: what the first round's fixes took from main.
test("FIX-034 review: an encoded query with a label beside a negated or unknown part is an unread condition on a bulk write, as its parse error was", () => {
  const each = "gr.query();\nwhile (gr.next()) {\n  gr.setValue('short_description', 'Escalated');\n  gr.update();\n}";
  for (const [what, script] of [
    ["GlideMultipleDelete", "var m = new GlideMultipleDelete('incident');\nm.addEncodedQuery('Priority=1^state!=7');\nm.execute();"],
    [
      "GlideMultipleUpdate",
      "var m = new GlideMultipleUpdate('incident');\nm.addEncodedQuery('Priority=1^state!=7');\nm.setValue('short_description', 'Escalated');\nm.execute();",
    ],
    ["a label after a value built at run time", `var gr = new GlideRecord('incident');\ngr.addEncodedQuery('state=' + A4S.params.s + '^Priority=1');\n${each}`],
  ]) {
    const verdict = judge(script, WRITE);
    const unread = verdict.findings.filter((f) => f.rule === "KB-UNREAD-CONDITION");
    assert.deepEqual([verdict.decision, unread.map((f) => f.action)], ["block", ["block"]], what);
  }
});

test("FIX-034 review: in write mode without --write (an allowed tier-X operation) a label and a member read with capitals are refused as with --write and checked before line 1 (FIX-155)", () => {
  const allowed = { flags: { allow: ["EXEC-DYNAMIC-MEMBER"], reason: "r" } };
  const loop = (filter, body) =>
    `var gr = new GlideRecord('incident');\ngr.addQuery(${filter}, true);\ngr.query();\nwhile (gr.next()) {\n  ${body}gr[A4S.params.m]();\n}`;
  for (const [what, script, asserted, forced] of [
    ["a member read with capitals", loop("'active'", "gr.setValue('assignment_group', gr.Assignment_group);\n  "), { incident: ["Assignment_group"] }, "warn"],
    // A label is certain: --force does not lower it.
    ["a label in a filter", loop("'Priority'", ""), { incident: ["Priority"] }, "block"],
  ]) {
    const verdict = judge(script, allowed);
    assert.deepEqual([verdict.mode, verdict.decision, verdict.schemaAssertions], ["write", "block", asserted], what);
    const lowered = judge(script, { flags: { ...allowed.flags, force: true } });
    assert.deepEqual([lowered.decision, lowered.schemaAssertions], [forced, asserted], `${what}, --force`);
    // In read mode the same name is not checked first: a read with one warns and runs.
    const read = judge(script.replace("gr[A4S.params.m]();", "gs.info(gr.getUniqueValue());"));
    assert.deepEqual([read.mode, read.decision, read.schemaAssertions], ["read", "warn", undefined], what);
  }
});

test("FIX-034 review: a term that starts with a character no field has is a label whatever operator follows it", () => {
  const update = (query) =>
    `var gr = new GlideRecord('incident');\ngr.addEncodedQuery('${query}');\ngr.setValue('short_description', 'Escalated');\ngr.updateMultiple();`;
  refusesLabels([
    ["IN after a capital", update("Sys IDINabc,def"), ["2:Sys ID"]],
    ["ISEMPTY after a capital", update("Caller IDISEMPTY"), ["2:Caller ID"]],
    ["a label in capitals", update("PRIORITYIN1,2"), ["2:PRIORITY"]],
  ]);
});

test("with --raw no wrapper checks a name the knowledge lacks: a write on one stays refused with stale knowledge", () => {
  const write = "var gr = new GlideRecord('incident');\ngr.get('x');\ngr.u_missing = 'x';\ngr.update();";
  const judgeRaw = (raw) =>
    judgeScript(write, {
      raw,
      flags: flags({ write: true, reason: "r" }),
      context: { protected: false },
      includeInfo: true,
      knowledge: { ...knowledge, stale: "build" },
    });
  const actionOf = (verdict) => verdict.findings.find((f) => f.rule === "KB-UNKNOWN-FIELD").action;
  assert.deepEqual([actionOf(judgeRaw(false)), actionOf(judgeRaw(true))], ["info", "block"]);
});

test("without knowledge the KB rules check no name, but report a field written as its label (FIX-008)", () => {
  const analysis = analyzeScript("var gr = new GlideRecord('incidnt');\ngr.addQuery('u_missing', 'Closed');");
  assert.deepEqual(kbFindings(analysis.findings), []);
});

test("a knowledge lookup that throws skips the KB checks instead of failing the analysis", () => {
  const broken = {
    ...knowledge.schema,
    hasTable: () => true,
    table: () => ({ kind: "table" }),
    fields: () => {
      throw new Error("EIO");
    },
    describe: () => "",
  };
  const analysis = analyzeScript("var gr = new GlideRecord('incident');\ngr.addQuery('u_missing', 1);", { knowledge: { schema: broken, build: "b" } });
  assert.equal(analysis.parsed, true);
  assert.deepEqual(kbFindings(analysis.findings), []);
  // FIX-008: a field written as its label needs no knowledge; the failing read only loses what it means.
  const label = analyzeScript("var gr = new GlideRecord('incident');\ngr.addQuery('Assignment group', 1);", { knowledge: { schema: broken, build: "b" } });
  assert.deepEqual(
    kbFindings(label.findings).map((f) => [f.rule, f.certain, f.suggestions]),
    [["KB-UNKNOWN-FIELD", true, undefined]],
  );
});

test("FIX-120: when the knowledge cannot be read, a bulk write with conditions the analyzer did not check is refused", () => {
  const schema = Object.create(knowledge.schema);
  schema.field = () => {
    throw new Error("EIO");
  };
  const failing = (script) =>
    judgeScript(script, { flags: flags({ write: true, reason: "r" }), context: { protected: false }, knowledge: { schema, build: knowledge.build } });
  const refused = failing(incident("gr.addQuery('state', '!=', '7');"));
  assert.deepEqual([refused.decision, refused.findings.filter((f) => f.rule.startsWith("KB-")).map((f) => f.rule)], ["block", ["KB-UNREAD-CONDITION"]]);
  assert.match(refused.findings.find((f) => f.rule === "KB-UNREAD-CONDITION").message, /the check of the script's conditions failed/);
  assert.notEqual(failing(incident("gr.addQuery('state', '!=', '7');", "gr.query();\nreturn gr.next();")).decision, "block");
});

// FIX-155: the tables of GlideMultipleUpdate, GlideMultipleDelete and GlideQuery.parse are table
// uses, and their conditions (and an update's values) field uses, as a GlideRecord's are.
test("FIX-155: the table of GlideMultipleUpdate, GlideMultipleDelete or GlideQuery.parse is reported, asserted and refused in write mode", () => {
  for (const [how, script] of [
    ["new GlideMultipleDelete", "var m = new GlideMultipleDelete('x_acme_new');\nm.addQuery('active', false);\nm.execute();"],
    ["new GlideMultipleUpdate", "var m = new GlideMultipleUpdate('x_acme_new');\nm.addQuery('active', false);\nm.setValue('state', 7);\nm.execute();"],
    ["GlideQuery.parse", "GlideQuery.parse('x_acme_new', 'active=false').deleteMultiple();"],
  ]) {
    for (const extra of [{}, { write: true, reason: "r" }]) {
      const verdict = judge(script, { flags: { allow: ["WRITE-UNFILTERED-BULK"], ...extra } });
      assert.deepEqual(
        [verdict.decision, tableFindings(verdict), verdict.schemaAssertions],
        ["block", ["KB-UNKNOWN-TABLE:block@1"], { x_acme_new: [] }],
        `${how} ${JSON.stringify(extra)}`,
      );
      assert.match(
        verdict.findings.find((f) => f.rule === "KB-UNKNOWN-TABLE").message,
        new RegExp(`^${how.replace(".", "\\.")}\\('x_acme_new'\\): the table x_acme_new is not in the knowledge`),
      );
    }
  }
  // A read of GlideQuery.parse warns and is asserted; a table the knowledge has is no finding, and a typo gets its suggestion.
  const read = judge("return GlideQuery.parse('x_acme_new', 'active=true').select('number').toArray(5);");
  assert.deepEqual([read.decision, tableFindings(read), read.schemaAssertions], ["warn", ["KB-UNKNOWN-TABLE:warn@1"], { x_acme_new: [] }]);
  const typo = judge("var m = new GlideMultipleDelete('incidnet');\nm.addQuery('active', false);\nm.execute();", WRITE);
  assert.deepEqual(typo.findings.find((f) => f.rule === "KB-UNKNOWN-TABLE").suggestions, ["incident"]);
  assert.deepEqual(tableFindings(judge("var m = new GlideMultipleDelete('incident');\nm.addQuery('active', false);\nm.execute();", WRITE)), []);
});

test("FIX-155: the conditions of GlideMultipleUpdate and GlideMultipleDelete, an update's values and GlideQuery.parse's query are field uses", () => {
  const multiple = (cls, condition, value = "") => `var m = new ${cls}('incident');\n${condition}\n${value}m.execute();`;
  for (const [what, script, asserted] of [
    ["addQuery", multiple("GlideMultipleDelete", "m.addQuery('actve', false);"), { incident: ["actve"] }],
    ["addEncodedQuery", multiple("GlideMultipleDelete", "m.addEncodedQuery('active=false^categry=software');"), { incident: ["categry"] }],
    ["addNullQuery", multiple("GlideMultipleUpdate", "m.addNullQuery('assigned_too');", "m.setValue('state', 7);\n"), { incident: ["assigned_too"] }],
    ["setValue", multiple("GlideMultipleUpdate", "m.addQuery('active', false);", "m.setValue('stat', 7);\n"), { incident: ["stat"] }],
    ["GlideQuery.parse", "GlideQuery.parse('incident', 'actve=false').deleteMultiple();", { incident: ["actve"] }],
  ]) {
    const verdict = judge(script, { flags: { write: true, reason: "r", allow: ["WRITE-UNFILTERED-BULK", "WRITE-UNVERIFIED-FILTER"] } });
    const fields = verdict.findings.filter((f) => f.rule === "KB-UNKNOWN-FIELD");
    assert.deepEqual([verdict.decision, fields.map((f) => f.action), verdict.schemaAssertions], ["block", ["block"], asserted], what);
    // --force lowers it as a GlideRecord's, and the run checks the name before the script's first line.
    const forced = judge(script, { flags: { write: true, reason: "r", force: true, allow: ["WRITE-UNFILTERED-BULK", "WRITE-UNVERIFIED-FILTER"] } });
    assert.deepEqual([forced.forced, forced.schemaAssertions], [["KB-UNKNOWN-FIELD"], asserted], `${what}, --force`);
  }
  // A filter on a field the knowledge cannot verify makes the bulk write WRITE-UNVERIFIED-FILTER, as on a GlideRecord.
  assert.ok(judge(multiple("GlideMultipleDelete", "m.addQuery('actve', false);"), WRITE).findings.some((f) => f.rule === "WRITE-UNVERIFIED-FILTER"));
  // Their labels are certain misses with or without knowledge, as GlideQuery's write objects' keys and applyEncodedQuery's fields are.
  refusesLabels([
    ["a condition of GlideMultipleDelete", multiple("GlideMultipleDelete", "m.addQuery('Assignment group', 'network');"), ["2:Assignment group"]],
    [
      "a value of GlideMultipleUpdate",
      multiple("GlideMultipleUpdate", "m.addQuery('active', false);", "m.setValue('Short description', 'x');\n"),
      ["3:Short description"],
    ],
    [
      "a key of GlideQuery's updateMultiple",
      "new GlideQuery('incident').where('active', false).updateMultiple({ 'Short description': 'x' });",
      ["1:Short description"],
    ],
    ["a key of GlideQuery's insert", "new GlideQuery('incident').insert({ short_description: 'x', Priority: 1 });", ["1:Priority"]],
    [
      "a field of applyEncodedQuery",
      "var gr = new GlideRecord('incident');\ngr.initialize();\ngr.applyEncodedQuery('Priority=1');\ngr.insert();",
      ["3:Priority"],
    ],
  ]);
  // The fields they name that the table has are no finding, nor the keys of a GlideQuery whose table is not a literal.
  for (const script of [
    multiple("GlideMultipleUpdate", "m.addEncodedQuery('active=false^category=software');", "m.setValue('state', 7);\n"),
    "new GlideQuery('incident').where('active', false).updateMultiple({ short_description: 'x', state: 7 });",
    "function up(t) {\n  new GlideQuery(t).updateMultiple({ u_other: 1 });\n}\nup(A4S.params.table);",
    "var gr = new GlideRecord('incident');\ngr.initialize();\ngr.applyEncodedQuery('priority=1^short_description=x');\ngr.insert();",
  ])
    assert.deepEqual(kbFindings(judge(script, WRITE).findings), [], script);
});

// FIX-155: with knowledge, a condition of a record the script writes whose field the KB rules
// cannot read is refused on the write, as FIX-120 refuses an unread condition (KB-UNREAD-CONDITION).
test("FIX-155: a condition's field the KB rules cannot read says so on the write it reaches, of one row too (FIX-198); a read keeps its verdict", () => {
  const tail = (write = "deleteMultiple() on line 3") =>
    `, and the platform ignores a condition on a field the table does not have, so it is not known whether this condition, which may exclude rows, narrows the write. So ${write} may reach the rows it was to spare.`;
  for (const [what, script, message] of [
    ["a name from A4S.params", incident("gr.addQuery(A4S.params.field, false);"), `addQuery(): the analyzer cannot read the condition's field${tail()}`],
    [
      "an array's element",
      incident("var fields = ['active'];\ngr.addQuery(fields[0], false);", "gr.deleteMultiple();"),
      `addQuery(): the analyzer cannot read the condition's field${tail("deleteMultiple() on line 4")}`,
    ],
    [
      "a table the analyzer cannot read",
      "var gr = new GlideRecord(A4S.params.table);\ngr.addQuery('active', false);\ngr.deleteMultiple();",
      `addQuery('active'): the analyzer cannot tell which table the record is on${tail()}`,
    ],
    [
      "an encoded query on a record handed to a function",
      "function wipe(gr) {\n  gr.addEncodedQuery('active=false');\n  gr.deleteMultiple();\n}\nwipe(new GlideRecord('incident'));",
      `addEncodedQuery() field 'active': the analyzer cannot tell which table the record is on${tail()}`,
    ],
  ]) {
    const found = unread(script, writing({ allow: ["WRITE-UNFILTERED-BULK", "WRITE-UNRESOLVED-TABLE"] }));
    assert.deepEqual([found.map((f) => f.message), found.map((f) => `${f.action}/${f.resolve}`)], [[message], ["block/fix"]], what);
  }
  const name = "gr.addQuery(A4S.params.field, false);\ngr.setLimit(5);\ngr.query();";
  assert.deepEqual(unread(incident(name, "return gr.next();")), []);
  // FIX-198's step 6: the platform may drop that condition too, so the write takes another row.
  assert.match(
    unread(incident(name, "if (gr.next()) gr.deleteRecord();"))[0]?.message ?? "",
    /So deleteRecord\(\) on line 5 may write another row than the one it was to select\.$/,
  );
  // A field the record's table has, or one of several names the analyzer reads, keeps its verdict on the write.
  for (const script of [
    incident("var f = A4S.params.mine ? 'assigned_to' : 'caller_id';\ngr.addQuery(f, gs.getUserID());"),
    incident("gr.addQuery('active', false).addOrCondition('state', 7);"),
  ])
    assert.deepEqual(kbFindings(judge(script, writing()).findings), [], script);
});

test("FIX-155: a label or a misspelt name in a condition form the KB rules read only on a written record is reported there", () => {
  const allow = ["WRITE-UNFILTERED-BULK", "WRITE-UNVERIFIED-FILTER", "EXEC-DYNAMIC-MEMBER"];
  for (const [what, script, forced, asserted] of [
    // A label is certain: --force does not lower it, and a name with a space is not asserted.
    ["a label added by addOrCondition", incident("gr.addQuery('active', false).addOrCondition('Assigned to', A4S.params.user);"), "block", undefined],
    [
      "a label on a record handed to a function",
      "function wipe(gr) {\n  gr.addQuery('Assigned to', A4S.params.user);\n  gr.deleteMultiple();\n}\nwipe(new GlideRecord('incident'));",
      "block",
      undefined,
    ],
    // A name the analyzer reads on the record's table is checked as addQuery's is: --force lowers it, and the run checks it first.
    ["a misspelt name added by addOrCondition", incident("gr.addQuery('active', false).addOrCondition('stat', 7);"), "warn", { incident: ["stat"] }],
    ["a misspelt name added by .call", incident("gr.addQuery.call(gr, 'actve', false);"), "warn", { incident: ["actve"] }],
  ]) {
    const verdict = judge(script, writing({ allow }));
    assert.deepEqual(
      [verdict.decision, kbFindings(verdict.findings).map((f) => `${f.rule}:${f.action}`), verdict.schemaAssertions],
      ["block", ["KB-UNKNOWN-FIELD:block"], asserted],
      what,
    );
    const lowered = judge(script, writing({ allow, force: true }));
    assert.deepEqual([kbFindings(lowered.findings).map((f) => f.action), lowered.schemaAssertions], [[forced], asserted], `${what}, --force`);
    // On a read it is not reported: the KB rules do not read the form there.
    const read = judge(script.replace(/gr\.deleteMultiple\(\);/, "gr.query();"));
    assert.deepEqual(kbFindings(read.findings), [], `${what}, a read`);
  }
});

test("FIX-155: what stands for the conditions before a step of a query, or copied from another, is no field of a written record", () => {
  for (const script of [
    // cmdb_rel_ci has no `active` field: a stand-in on it would be reported as one.
    "var src = new GlideRecord('cmdb_rel_ci');\nsrc.addQuery('parent', A4S.params.id);\nvar gr = new GlideRecord('cmdb_rel_ci');\ngr.addEncodedQuery(src.getEncodedQuery());\ngr.deleteMultiple();",
    "var q = 'parent=681ccaf9c0a8016400b98a06818d57c7';\nq += '^type=681ccaf9c0a8016400b98a06818d57c7';\nvar gr = new GlideRecord('cmdb_rel_ci');\ngr.addEncodedQuery(q);\ngr.deleteMultiple();",
    "var gr = new GlideRecord('cmdb_rel_ci');\ngr.addEncodedQuery('^child=681ccaf9c0a8016400b98a06818d57c7');\ngr.deleteMultiple();",
  ])
    assert.deepEqual(kbFindings(judge(script, writing({ allow: ["WRITE-UNFILTERED-BULK"] })).findings), [], script);
});

const corpus = negativeCorpus();

test("the typical agent queries of the negative corpus get no KB finding against kb-mini", () => {
  for (const { name, text } of corpus.filter((s) => s.name.startsWith("agent/"))) {
    assert.deepEqual(
      kbFindings(judge(text).findings).map((f) => `${f.rule}@${f.line}: ${f.message}`),
      [],
      name,
    );
  }
});

test("the negative corpus stays free of blocks with knowledge, normal or protected", () => {
  for (const { name, text } of corpus) {
    for (const isProtected of [false, true]) {
      const verdict = judge(text, { flags: { allowProtected: isProtected, reason: "r" }, context: { protected: isProtected } });
      assert.deepEqual(
        verdict.findings.filter((f) => f.action === "block").map((f) => `${f.rule}@${f.line}`),
        [],
        `${name}, protected: ${isProtected}`,
      );
    }
  }
});

test("B-029: the negative corpus in write mode gets no finding of a written value", () => {
  for (const { name, text } of corpus) {
    const verdict = judge(text, writing());
    assert.deepEqual(
      verdict.findings
        .filter(
          (f) => (f.rule === "KB-CHOICE-VALUE" || f.rule === "KB-REFERENCE-LITERAL") && /the write |is neither a choice value nor a label/.test(f.message),
        )
        .map((f) => `${f.rule}@${f.line}`),
      [],
      name,
    );
  }
});

test("the KB rules cost at most 2.5 times as much on a 500-line script (KNW-19)", () => {
  const script = syntheticScript(500);
  const judged = (options) => () => judgeScript(script, { flags: flags(), context: { protected: false }, ...options });
  // A ratio on one runner, not milliseconds (FIX-151): the cost with the rules against the cost without.
  assertCostRatio(judged({}), judged({ knowledge }), 2.5, "500 lines with knowledge against without");
});
