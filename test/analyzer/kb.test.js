// Knowledge-backed rules (B-315, SAN-17, KNW-19): the KB-* fixtures in test/analyzer/kb-mini/
// (same format as test/analyzer/fixtures/) judged against the mini knowledge build
// kb-mini/extracted.json through the real access layer, the policy around them, and the
// negative corpus with knowledge.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { analyzeScript } from "../../build/analyzer/index.js";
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
