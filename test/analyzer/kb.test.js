// Knowledge-backed rules (B-315, SAN-17, KNW-19): the KB-* fixtures in test/analyzer/kb-mini/
// (same format as test/analyzer/fixtures/) judged against the mini knowledge build
// kb-mini/extracted.json through the real access layer, the policy around them, and the
// negative corpus with knowledge.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { analyzeScript } from "../../build/analyzer/index.js";
import * as kbRule from "../../build/analyzer/rules/kb.js";
import { KB_RULES } from "../../build/analyzer/rules/kb.js";
import { editDistance, suggest } from "../../build/analyzer/suggest.js";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { openSchema } from "../../build/knowledge/schema.js";
import { writeKnowledge } from "../../build/knowledge/store.js";
import { KB_FIXTURES, fixtureFiles, fixtureFolders, negativeCorpus, readFixture } from "../support/analyzer-corpus.mjs";
import { syntheticScript } from "../support/analyzer-synthetic.mjs";
import { plausible } from "../support/knowledge.mjs";
import { budgetMs } from "../support/timing.mjs";
import { closeBeforeCleanup, tempDir } from "../support/tmp.mjs";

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
        // Without --write the bulk write itself waits for --write, and the finding warns.
        assert.deepEqual([...new Set(shape(judge(script)))], [`warn@${line}`], script);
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

test("FIX-095: a value the field can hold is no finding on a bulk write; one the knowledge proves no row holds is refused, and one it does not prove void warns", () => {
  const bulk = (condition) => judge(`var gr = new GlideRecord('incident');\n${condition}\ngr.deleteMultiple();`, writing());
  const kb = (verdict) => kbFindings(verdict.findings).map((f) => `${f.rule}:${f.action}`);
  for (const [held, empty, doubt] of [
    ["gr.addQuery('assigned_to', 'NOT LIKE', 'abc');", "gr.addQuery('assigned_to', 'NOT LIKE', 'abcg');", "gr.addQuery('assigned_to', 'NOT LIKE', 'abc_');"],
    [
      "gr.addQuery('assigned_to', 'DOES NOT CONTAIN', '0123456789ABCDEFabcdef');",
      "gr.addQuery('assigned_to', 'DOES NOT CONTAIN', '0123456789abcdef0123456789abcdef0');",
      "gr.addQuery('assigned_to', 'DOES NOT CONTAIN', '0123456789abcdef%0123456789abcdef');",
    ],
    // Whether `%` and `_` are wildcards is not known: a value that matches only through them warns.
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
    // Not certain: with --write a certain finding blocks, and this one warns.
    const warned = bulk(doubt);
    assert.deepEqual([warned.decision, kbFindings(warned.findings).map((f) => f.action)], ["warn", kbFindings(warned.findings).map(() => "warn")], doubt);
    assert.ok(kbFindings(warned.findings).length > 0, doubt);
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
    "var p = new GlideRecord('problem');\np.addQuery('active', true);\np.query();\nwhile (p.next()) {\n  p.setValue('state', 4);\n  p.update();\n}\n";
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

// FIX-095 review round 1 (F5): a value the knowledge does not prove that no row holds is no
// certain miss. Its finding warns with --write, and says what holds unless it is so.
test("FIX-095: a value that may be held after all warns on a bulk write, and says when it excludes no row", () => {
  // The message from the compared value on: after the reference's subject, or after `addQuery(…): `.
  const from = (m) => (m.includes("; '") ? m.slice(m.indexOf("; '") + 2) : m.slice(m.indexOf("): ") + 3));
  // With --write a certain finding blocks: `warn` says it is no certain miss.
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
      said.map((m) => ["warn", m]),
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
    assert.deepEqual([verdict.decision, kb(verdict)], ["block", ["KB-REFERENCE-LITERAL:block"]], write);
    assert.match(
      verdict.findings.find((f) => f.rule === "KB-REFERENCE-LITERAL").message,
      /So gr\[…\]\(\) on line \d+ may reach every row the other conditions select\.$/,
      write,
    );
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
    "KB-CHOICE-VALUE kb-mini/KB-CHOICE-VALUE/pos-negated-bulk.js:25",
    "KB-CHOICE-VALUE kb-mini/KB-CHOICE-VALUE/pos-negated-bulk.js:25",
    "KB-CHOICE-VALUE kb-mini/KB-CHOICE-VALUE/pos-negated-bulk.js:28",
    "KB-CHOICE-VALUE kb-mini/KB-CHOICE-VALUE/pos-negated-bulk.js:8",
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
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-capitals.js:20",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-capitals.js:22",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-capitals.js:5",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-capitals.js:7",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-label.js:10",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-label.js:14",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-label.js:16",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-label.js:6",
    "KB-UNKNOWN-FIELD kb-mini/KB-UNKNOWN-FIELD/pos-label.js:8",
  ]);
});

test("FIX-095: past MAX_CHOICE_TABLES child tables, their choices are not read and a label is no certain miss", () => {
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
  assert.deepEqual(
    past.map((f) => f.action),
    ["warn"],
  );
  assert.match(
    past[0].message,
    new RegExp(`incident has more than ${kbRule.MAX_CHOICE_TABLES} child tables, whose choices were not read\\. Unless a row holds it`),
  );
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

test("a field name with capitals is looked up in lower case and reported against that field", () => {
  const script = "var gr = new GlideRecord('incident');\ngr.setLimit(1);\ngr.query();\nreturn gr.next() ? gr.getValue('Active') : null;";
  const read = judge(script);
  const [f] = kbFindings(read.findings);
  assert.deepEqual([f.rule, f.action, f.line, f.suggestions], ["KB-UNKNOWN-FIELD", "warn", 4, ["active"]]);
  assert.match(f.message, /^getValue\('Active'\): incident has no field 'Active': field names are lower case, and its field is 'active'\. /);
  assert.equal(f.fix, "Use active: field names are lower case.");
  assert.deepEqual([read.schemaAssertions, read.schemaSuggestions], [{ incident: ["Active"] }, { "incident.Active": ["incident.active"] }]);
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

test("the KB rules add at most 20 ms to a 500-line script (KNW-19)", (t) => {
  const script = syntheticScript(500);
  const best = (options) => {
    let ms = Infinity;
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      judgeScript(script, { flags: flags(), context: { protected: false }, ...options });
      ms = Math.min(ms, performance.now() - t0);
    }
    return ms;
  };
  const without = best({});
  const withKb = best({ knowledge });
  t.diagnostic(`500 lines: ${without.toFixed(1)} ms without knowledge, ${withKb.toFixed(1)} ms with`);
  assert.ok(withKb - without < budgetMs(20), `${(withKb - without).toFixed(1)} ms`);
});
