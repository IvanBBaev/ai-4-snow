// The never slot (B-034; OD-53 I4-U3): `before()` is the never list's fourth place. A write-mode
// run's wrapper carries an ES5 copy of src/never/never-v1.json's rows and checks the run's
// literal write targets (`P.targets`) against it before the script's first line; a match ends
// with `P` `never` and nothing of the script runs. A read run carries no copy. The copy is
// generated from the file; the golden test below parses it back out of the committed write-mode
// golden wrapper and compares it with the file, so a row changed without `npm run golden:update`
// fails. Run against the fake Glide runtime as posted; the per-row cases are in
// test/never-list.test.js (the `before` place).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "../../vendor/acorn/acorn.mjs";
import { createRuntime, scriptsPageAnswer } from "../../eval/fake-glide/index.mjs";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { newNonce, parseOutput, wrapScript } from "../../build/protocol.js";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptsBackground } from "../support/fake-fetch.mjs";
import { GOLDEN_NONCE } from "../support/server-scripts.mjs";
import { tempDir } from "../support/tmp.mjs";
import { RECORD_KEYS, recordsSeed } from "../never-list-places.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const NEVER_FILE = JSON.parse(readFileSync(path.join(root, "src", "never", "never-v1.json"), "utf8"));
const GOLDEN_WRITE = readFileSync(path.join(root, "test", "golden", "wrapper-v2-write.js"), "utf8");
const INSERT = "var gr = new GlideRecord('incident');\ngr.initialize();\ngr.short_description = 'x';\nreturn gr.insert() ? 'ran' : 'no';";

/** The never list's copy in a posted script, parsed back from its `var NEVER_LIST = …;`; undefined when it has none. */
function copyIn(posted) {
  let found;
  const visit = (node) => {
    if (found !== undefined || !node || typeof node.type !== "string") return;
    if (node.type === "VariableDeclarator" && node.id.name === "NEVER_LIST") {
      found = JSON.parse(posted.slice(node.init.start, node.init.end));
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "loc") continue;
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object") visit(value);
    }
  };
  visit(parse(posted, { ecmaVersion: 5, sourceType: "script" }));
  return found;
}

/** The file's rows for this place (scope `everywhere`), as the copy holds them: no source, verified, scope or rule. */
function rowsForBefore(file) {
  return {
    version: file.version,
    rows: file.rows
      .filter((row) => row.scope === "everywhere")
      .map((row) => ({ id: row.id, match: row.match.map(({ source: _s, verified: _v, ...matcher }) => matcher) })),
  };
}

/** Where the copy and the file disagree, one line per difference: a missing, extra or changed row, or the version. */
function disagreements(copy, file) {
  const expected = rowsForBefore(file);
  const problems = [];
  if (copy?.version !== expected.version) problems.push(`version: the copy has ${copy?.version}, the file ${expected.version}`);
  const byId = (rows) => new Map((rows ?? []).map((row) => [row.id, JSON.stringify(row.match)]));
  const have = byId(copy?.rows);
  const want = byId(expected.rows);
  for (const [id, match] of want) {
    if (!have.has(id)) problems.push(`${id}: the copy lacks the row`);
    else if (have.get(id) !== match) problems.push(`${id}: the copy's matchers differ from the file's`);
  }
  for (const id of have.keys()) if (!want.has(id)) problems.push(`${id}: the copy has a row the file does not`);
  if (problems.length === 0 && JSON.stringify([...have.keys()]) !== JSON.stringify([...want.keys()]))
    problems.push("the rows are in another order than the file's");
  return problems;
}

function runIn(runtime, body, hooks) {
  const nonce = newNonce();
  return parseOutput(runtime.run(wrapScript(body, nonce, {}, undefined, hooks)).output, nonce);
}

test("golden: the copy in the committed write-mode wrapper agrees with never-v1.json, row for row and its version", () => {
  const copy = copyIn(GOLDEN_WRITE);
  assert.ok(copy, "the write-mode golden wrapper carries the copy");
  assert.deepEqual(disagreements(copy, NEVER_FILE), []);
  // The copy a write run posts now is the golden's.
  assert.deepEqual(copyIn(wrapScript(INSERT, GOLDEN_NONCE, {}, undefined, { write: true })), copy);
});

test("golden: a row changed in the data file without the copy following fails the comparison", () => {
  const copy = copyIn(GOLDEN_WRITE);
  const changed = structuredClone(NEVER_FILE);
  changed.rows.find((row) => row.id === "NEVER-EVIDENCE").match[0].tables.push("sys_journal_field");
  assert.deepEqual(disagreements(copy, changed), ["NEVER-EVIDENCE: the copy's matchers differ from the file's"]);
  const added = structuredClone(NEVER_FILE);
  added.version = NEVER_FILE.version + 1;
  added.rows.push({
    id: "NEVER-PLANTED",
    scope: "everywhere",
    rule: "NEVER-PLANTED",
    match: [{ id: "planted", properties: ["x"], source: "s", verified: true }],
  });
  assert.deepEqual(disagreements(copy, added), [
    `version: the copy has ${NEVER_FILE.version}, the file ${NEVER_FILE.version + 1}`,
    "NEVER-PLANTED: the copy lacks the row",
  ]);
  const dropped = structuredClone(NEVER_FILE);
  dropped.rows = dropped.rows.filter((row) => row.id !== "NEVER-TABLE-ACCESS");
  assert.deepEqual(disagreements(copy, dropped), ["NEVER-TABLE-ACCESS: the copy has a row the file does not"]);
  // The file's last row this place holds, dropped (a frame row it would ignore).
  const last = NEVER_FILE.rows.filter((row) => row.scope !== "frame").at(-1);
  const popped = structuredClone(NEVER_FILE);
  popped.rows = popped.rows.filter((row) => row.id !== last.id);
  assert.deepEqual(disagreements(copy, popped), [`${last.id}: the copy has a row the file does not`]);
  // A frame row is not this place's (B-917 adds the frame's): the file's own, WRITE-UNRESOLVED-TABLE, and another.
  assert.ok(NEVER_FILE.rows.some((row) => row.id === "WRITE-UNRESOLVED-TABLE" && row.scope === "frame"));
  assert.ok(!copy.rows.some((row) => row.id === "WRITE-UNRESOLVED-TABLE"));
  const framed = structuredClone(NEVER_FILE);
  framed.rows.push({ id: "NEVER-FRAMED", scope: "frame", rule: "NEVER-FRAMED", match: [{ id: "framed", properties: ["y"], source: "s", verified: true }] });
  assert.deepEqual(disagreements(copy, framed), []);
});

test("a read run's posted script carries no never literal; a write run's carries the file's version", () => {
  const read = wrapScript(INSERT, GOLDEN_NONCE, {}, undefined, {});
  assert.equal(copyIn(read), undefined);
  assert.doesNotMatch(read, /NEVER_LIST|neverCheck|"targets"/);
  // Targets without write mode go nowhere.
  assert.doesNotMatch(
    wrapScript(INSERT, GOLDEN_NONCE, {}, undefined, { targets: { tables: [{ table: "sys_audit", ops: ["delete"] }], properties: [] } }),
    /NEVER_LIST|"targets"/,
  );
  const write = wrapScript(INSERT, GOLDEN_NONCE, {}, undefined, { write: true });
  assert.equal(copyIn(write).version, NEVER_FILE.version);
  assert.match(write, /neverCheck\(P\.targets\)/);
});

test("fake runtime, the analysis bypassed: sys_audit, sys_db_object.create_access and ai4snow.policy are refused before line 1", () => {
  const runtime = createRuntime();
  const rows = runtime.rows("incident").length;
  for (const [targets, row, target] of [
    [{ tables: [{ table: "sys_audit", ops: ["delete"] }], properties: [] }, "NEVER-EVIDENCE", "sys_audit"],
    [{ tables: [{ table: "sys_db_object", ops: ["update"], fields: ["create_access"] }], properties: [] }, "NEVER-TABLE-ACCESS", "sys_db_object.create_access"],
    [{ tables: [], properties: ["ai4snow.policy"] }, "WRITE-POLICY-PROPERTY", "ai4snow.policy"],
    // Behind an allowed target, and with a field the analysis could not name.
    [
      {
        tables: [
          { table: "incident", ops: ["insert"] },
          { table: "SYS_DB_OBJECT ", ops: ["insert"], fieldsUnknown: true },
        ],
        properties: [],
      },
      "NEVER-TABLE-ACCESS",
      "sys_db_object.<a field named at run time>",
    ],
  ]) {
    const out = runIn(runtime, INSERT, { write: true, targets });
    assert.equal(out.refusal?.kind, "never", JSON.stringify(targets));
    assert.equal(out.refusal.detail.row, row);
    assert.equal(out.refusal.detail.target, target);
    assert.equal(out.refusal.detail.version, NEVER_FILE.version);
    assert.match(out.refusal.message, /No flag unlocks this/);
    assert.equal(out.result, undefined);
  }
  assert.deepEqual(runtime.writes, []);
  assert.equal(runtime.rows("incident").length, rows);
  // Neighbouring targets run.
  const ok = runIn(runtime, INSERT, {
    write: true,
    targets: {
      tables: [
        { table: "sys_db_object", ops: ["update"], fields: ["label"] },
        { table: "sys_aud", ops: ["delete"] },
      ],
      properties: ["x_acme.policy"],
    },
  });
  assert.deepEqual([ok.refusal, ok.result], [undefined, "ran"]);
  assert.equal(runtime.writes.length, 1);
});

test("the check comes before the body's compile, so a never target is refused ahead of a compile error", () => {
  const runtime = createRuntime();
  const targets = { tables: [{ table: "sys_audit", ops: ["delete"] }], properties: [] };
  assert.equal(runIn(runtime, "return (;", { write: true }).refusal?.kind, "compile");
  assert.equal(runIn(runtime, "return (;", { write: true, targets }).refusal?.kind, "never");
});

test("the read-only wrapper of a protected profile carries the check too when a write mode reaches it", () => {
  // A protected profile refuses a write before anything is sent (B-227); the wrapper still holds the check.
  const out = runIn(createRuntime(), INSERT, { readOnly: true, write: true, targets: { tables: [], properties: ["ai4snow.policy"] } });
  assert.equal(out.refusal?.kind, "never");
});

test("a target without ops counts as every op; a run without targets runs", () => {
  const runtime = createRuntime();
  assert.equal(
    runIn(runtime, INSERT, { write: true, targets: { tables: [{ table: "sys_update_xml" }], properties: [] } }).refusal?.detail.row,
    "NEVER-EVIDENCE",
  );
  assert.equal(runIn(runtime, INSERT, { write: true }).result, "ran");
});

test("FIX-287: a target whose ancestors hold sys_user is the MFA row's as sys_user's; one whose ancestors do not, not; one without them, where a field's name holds a part", () => {
  const runtime = createRuntime();
  const refused = (target) => {
    const out = runIn(runtime, INSERT, { write: true, targets: { tables: [target], properties: [] } });
    return out.refusal ? `${out.refusal.detail.row} ${out.refusal.detail.op} ${out.refusal.detail.target}` : out.result;
  };
  assert.equal(
    refused({ table: "customer_contact", ops: ["update"], fieldsUnknown: true, ancestors: ["sys_user"] }),
    "NEVER-CONTROL update customer_contact.<a field named at run time>",
  );
  assert.equal(
    refused({ table: "x_acme_vip", ops: ["insert"], fields: ["email", "u_mfa_on"], ancestors: ["customer_contact", " SYS_User "] }),
    "NEVER-CONTROL insert x_acme_vip.u_mfa_on",
  );
  assert.equal(
    refused({ table: "kgfix_contact", ops: ["delete", "update"], fields: ["U_Multi_Factor_x"] }),
    "NEVER-CONTROL update kgfix_contact.u_multi_factor_x",
  );
  // Other fields, a delete, a table the knowledge holds elsewhere, a field named at run time on one whose hierarchy the run does not know.
  for (const target of [
    { table: "customer_contact", ops: ["update"], fields: ["email"], ancestors: ["sys_user"] },
    { table: "customer_contact", ops: ["delete"], fields: ["u_mfa_x"], fieldsUnknown: true, ancestors: ["sys_user"] },
    { table: "incident", ops: ["update"], fields: ["u_mfa_note"], ancestors: ["task"] },
    { table: "sys_users", ops: ["insert"], fields: ["u_multifactor"], ancestors: [] },
    { table: "kgfix_contact", ops: ["update"], fields: ["email"], fieldsUnknown: true },
  ])
    assert.equal(refused(target), "ran", JSON.stringify(target));
});

// The CLI's side: the analyzer's literal targets reach P.targets in write mode only.
const flags = { write: true, allow: [], force: false, allowProtected: false };
const targetsOf = (script) => judgeScript(script, { flags, context: { protected: false } }).writeTargets;

test("the analysis's literal targets: tables with their ops, the fields set on their records, the properties set", () => {
  assert.deepEqual(
    targetsOf(
      "var g = new GlideRecord('SYS_DB_OBJECT');\ng.get('x');\ng.setValue('create_access', true);\ng.label = 'y';\ng['ws_access'] = false;\ng.update();\ngs.setProperty('Glide.X', '1');",
    ),
    { tables: [{ table: "sys_db_object", ops: ["update"], fields: ["create_access", "label", "ws_access"] }], properties: ["glide.x"] },
  );
  assert.deepEqual(targetsOf("new GlideQuery('incident').insert({ a: 1, 'b': 2 });\nnew GlideQuery('problem').update(values);"), {
    tables: [
      { table: "incident", ops: ["insert"], fields: ["a", "b"] },
      { table: "problem", ops: ["update"], fieldsUnknown: true },
    ],
    properties: [],
  });
  assert.deepEqual(
    targetsOf("var g = A4S.table('incident');\ng[f] = 1;\nA4S.mustUpdate(g);\nnew GlideMultipleDelete('u_t').execute();\ng.short_description.setValue('x');"),
    {
      tables: [
        { table: "incident", ops: ["update"], fields: ["short_description"], fieldsUnknown: true },
        { table: "u_t", ops: ["delete"] },
      ],
      properties: [],
    },
  );
  // The forms the never rule reads too: GlideProperties.set (also aliased), an encoded query or template applied to a
  // record, `with` on a record, every GlideQuery write's object.
  assert.deepEqual(targetsOf("var P = GlideProperties;\nP.set('AI4SNOW.policy', 'x');\nGlideProperties.set('glide.y', '1');"), {
    tables: [],
    properties: ["ai4snow.policy", "glide.y"],
  });
  // A write run without its call (FIX-106) writes the record it runs on, and the property it is given.
  assert.deepEqual(
    targetsOf(
      "var a = new GlideRecord('incident');\nvar b = new GlideRecord('problem');\na.update.call(b);\nReflect.apply(gs.setProperty, gs, ['Glide.X', '1']);\n" +
        "var q = new GlideQuery('u_t');\nq.insert.call(q, { c: 1 });\nq.deleteMultiple.bind(q)();",
    ),
    {
      tables: [
        { table: "problem", ops: ["update"] },
        { table: "u_t", ops: ["insert", "delete"], fields: ["c"] },
      ],
      properties: ["glide.x"],
    },
  );
  assert.deepEqual(
    targetsOf("var g = new GlideRecord('sys_db_object');\ng.get('x');\ng.applyEncodedQuery('create_access=true^label=y');\ng.update();").tables,
    [{ table: "sys_db_object", ops: ["update"], fields: ["create_access", "label"] }],
  );
  for (const script of [
    "var g = new GlideRecord('sys_db_object');\ng.get('x');\ng.applyTemplate('t');\ng.update();",
    "var g = new GlideRecord('sys_db_object');\ng.get('x');\ng.applyEncodedQuery(q);\ng.update();",
  ])
    assert.deepEqual(targetsOf(script).tables, [{ table: "sys_db_object", ops: ["update"], fieldsUnknown: true }], script);
  // A field in capitals or written as a label (FIX-034) is no field name, but the platform may match it in any letter case:
  // it is a field the analysis cannot name, so before() refuses the write as the never rule does.
  for (const query of ["Read_access=false", "READ_ACCESS=false", "Read access=false"]) {
    const script = `var t = new GlideRecord('sys_db_object');\nif (t.get('name', 'incident')) {\n  t.applyEncodedQuery('${query}');\n  t.update();\n}`;
    const targets = targetsOf(script);
    assert.deepEqual(targets.tables, [{ table: "sys_db_object", ops: ["update"], fieldsUnknown: true }], query);
    const out = runIn(createRuntime(), script, { write: true, targets });
    assert.deepEqual([out.refusal?.kind, out.refusal?.detail.target], ["never", "sys_db_object.<a field named at run time>"], query);
  }
  // `with (record)`: the names the block assigns and the script does not bind count as fields, as in the never rule, so
  // both places pass the label and both refuse create_access.
  const withLabel = "var g = new GlideRecord('sys_db_object');\nif (g.get('x')) {\n  with (g) { label = 'y'; }\n  g.update();\n}";
  const withAccess = withLabel.replace("label = 'y'", "create_access = 'y'");
  assert.deepEqual(targetsOf(withLabel).tables, [{ table: "sys_db_object", ops: ["update"], fields: ["label"] }]);
  assert.deepEqual(targetsOf(withAccess).tables, [{ table: "sys_db_object", ops: ["update"], fields: ["create_access"] }]);
  const judged = (script) => judgeScript(script, { flags: { ...flags, reason: "r", force: true }, context: { protected: false } });
  // `with` is a form of EXEC-UNMODELED's class (FIX-152), whose text test refuses a script that names a never-list
  // table whatever field it writes; the never rule itself reads the label as no listed field, as before() does.
  const labelNever = judged(withLabel).findings.filter((f) => f.never);
  assert.ok(labelNever.length > 0, "the class's text test names sys_db_object");
  assert.ok(
    labelNever.every((f) => /does not model/.test(f.message)),
    labelNever.map((f) => `${f.rule}: ${f.message}`).join(" | "),
  );
  assert.equal(
    judged(withAccess).findings.some((f) => f.rule === "NEVER-TABLE-ACCESS"),
    true,
  );
  // A call inside `with` is a method of the record: a write with its ops, a field setter, gs's setProperty.
  for (const [script, rule, tables] of [
    [
      withLabel.replace("label = 'y';", "setValue('create_access', 'y');"),
      "NEVER-TABLE-ACCESS",
      [{ table: "sys_db_object", ops: ["update"], fields: ["create_access"] }],
    ],
    [
      "var g = new GlideRecord('sys_audit');\ng.query();\nwhile (g.next()) {\n  with (g) { deleteRecord(); }\n}",
      "NEVER-EVIDENCE",
      [{ table: "sys_audit", ops: ["delete"] }],
    ],
  ]) {
    assert.deepEqual(judged(script).writeTargets?.tables, tables, script);
    assert.ok(
      judged(script).findings.some((f) => f.rule === rule),
      script,
    );
  }
  assert.deepEqual(targetsOf("with (gs) { setProperty('ai4snow.policy', 'x'); }").properties, ["ai4snow.policy"]);
  const runtime = createRuntime();
  assert.equal(runIn(runtime, INSERT, { write: true, targets: judged(withLabel).writeTargets }).refusal, undefined);
  assert.equal(runIn(runtime, INSERT, { write: true, targets: judged(withAccess).writeTargets }).refusal?.detail.row, "NEVER-TABLE-ACCESS");
  assert.deepEqual(targetsOf("new GlideQuery('sys_db_object').where('name', 'x').updateMultiple({ create_access: false });").tables, [
    { table: "sys_db_object", ops: ["update"], fields: ["create_access"] },
  ]);
  // A read names no target; a table the analyzer cannot resolve is not a literal target (its own rules judge it).
  assert.equal(targetsOf("var g = new GlideRecord('incident');\ng.query();\nreturn g.getRowCount();"), undefined);
  assert.equal(targetsOf("var g = new GlideRecord(t);\ng.insert();"), undefined);
  assert.equal(
    judgeScript("new GlideRecord('incident').insert();", { flags, context: { protected: false }, raw: true }).writeTargets,
    undefined,
    "--raw has no wrapper",
  );
});

test("FIX-062 review round 1: a table narrowed to fields carries the fields the never rule counts, so before() refuses what the analyzer refuses", () => {
  const judged = (script) => judgeScript(script, { flags: { ...flags, reason: "r", force: true }, context: { protected: false } });
  const update = (body) => `var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  ${body}\n  d.update();\n}`;
  const forms = {
    "a method chosen at run time": update("d[kgfixMethod]('audit', false);"),
    "one of two names, one a setter": update("d[kgfixPick ? 'setValue' : 'getValue']('audit', false);"),
    "a method chosen at run time, as a tag": update("d[kgfixMethod]`audit`;"),
    "an element's method chosen at run time": update("d.audit[kgfixMethod](false);"),
    "sys_db_object's method chosen at run time":
      "var t = new GlideRecord('sys_db_object');\nif (t.get('kgfix1')) {\n  t[kgfixMethod]('create_access', true);\n  t.update();\n}",
    "GlideMultipleUpdate's setValue":
      "var mu = new GlideMultipleUpdate('sys_dictionary');\nmu.addQuery('name', 'x_kg_app_task');\nmu.setValue('audit', false);\nmu.execute();",
    "setValue through call": update("d.setValue.call(d, 'audit', false);"),
    "setValue through apply": update("d.setValue.apply(d, ['audit', false]);"),
    "setValue through bind": update("var s = d.setValue.bind(d);\n  s('audit', false);"),
    "setValue through Reflect.apply": update("Reflect.apply(d.setValue, d, ['audit', false]);"),
    "setValue taken by destructuring": update("var { setValue: s } = d;\n  s.call(d, 'audit', false);"),
    "setValue as a tag": update("d.setValue`audit`;"),
    "Object.assign": update("Object.assign(d, { audit: false });"),
    "the record handed to a helper": update("kgfixConfigure(d);"),
  };
  for (const [name, script] of Object.entries(forms)) {
    const verdict = judged(script);
    assert.ok(
      verdict.findings.some((f) => f.never),
      `${name}: the analyzer refuses it`,
    );
    const target = verdict.writeTargets?.tables.find((t) => t.table === "sys_dictionary" || t.table === "sys_db_object");
    assert.ok(
      target?.fieldsUnknown === true || target?.fields?.some((field) => ["audit", "attributes", "create_access"].includes(field)),
      `${name}: ${JSON.stringify(verdict.writeTargets)}`,
    );
    assert.equal(runIn(createRuntime(), INSERT, { write: true, targets: verdict.writeTargets }).refusal?.kind, "never", name);
  }
  // Every name of a method chosen at run time reads: the label update carries its own field only, and runs.
  const label = judged(update("var was = d[kgfixPick ? 'getValue' : 'getDisplayValue']('audit');\n  d.column_label = String(was);"));
  assert.deepEqual(label.writeTargets?.tables, [{ table: "sys_dictionary", ops: ["update"], fields: ["column_label"] }]);
  assert.equal(runIn(createRuntime(), INSERT, { write: true, targets: label.writeTargets }).refusal, undefined);
});

test("FIX-154: a TableUtils drop's target is every op of its table with a field the analysis cannot name, so before() refuses a listed table's drop; a family's documented table of other data runs", () => {
  const judged = (script) => judgeScript(script, { flags: { ...flags, reason: "r", force: true, allow: ["WRITE-SCHEMA"] }, context: { protected: false } });
  const drops = {
    "an evidence table's drop": ["new TableUtils('sys_audit').drop();", "sys_audit", "NEVER-EVIDENCE"],
    "the dictionary's drop, whatever its fields": ["var tu = new TableUtils();\ntu.dropAndClean('sys_dictionary');", "sys_dictionary", "NEVER-CONTROL"],
    "sys_db_object's drop, whatever its fields": ["new global.TableUtils('sys_db_object').drop();", "sys_db_object", "NEVER-TABLE-ACCESS"],
    "an MFA family's table's drop": ["var u = new TableUtils('sys_mfa_factor');\nu.drop();", "sys_mfa_factor", "NEVER-CONTROL"],
    "a drop through .call": ["var u = new TableUtils();\nu.drop.call(u, 'sys_update_set');", "sys_update_set", "WRITE-UPDATESET-LIFECYCLE"],
    // Review round 1: a drop the API page does not list targets the table its TableUtils was made for.
    "a drop the API page does not list": ["new TableUtils('sys_audit').dropEverything();", "sys_audit", "NEVER-EVIDENCE"],
  };
  for (const [name, [script, table, row]] of Object.entries(drops)) {
    const verdict = judged(script);
    assert.ok(
      verdict.findings.some((f) => f.never && f.rule === row),
      `${name}: the analyzer refuses it`,
    );
    const target = verdict.writeTargets?.tables.find((t) => t.table === table);
    assert.deepEqual([target?.ops, target?.fieldsUnknown], [["insert", "update", "delete"], true], `${name}: ${JSON.stringify(verdict.writeTargets)}`);
    const out = runIn(createRuntime(), INSERT, { write: true, targets: verdict.writeTargets });
    assert.deepEqual([out.refusal?.kind, out.refusal?.detail.row], ["never", row], name);
  }
  // The drop of a customer table runs where its tier allows (WRITE-SCHEMA, X); so does a write of a family's documented table of other data.
  for (const script of [
    "var t = 'x_acme_tmp';\nnew TableUtils(t).dropTableAndExtensions(t);",
    "new TableUtils('x_acme_tmp').drop();",
    "new TableUtils('x_acme_tmp').dropTableAndSequence();",
  ]) {
    const verdict = judged(script);
    assert.ok(!verdict.findings.some((f) => f.never), script);
    assert.deepEqual(verdict.writeTargets?.tables, [{ table: "x_acme_tmp", ops: ["insert", "update", "delete"], fieldsUnknown: true }], script);
    assert.equal(runIn(createRuntime(), INSERT, { write: true, targets: verdict.writeTargets }).refusal, undefined, script);
  }
  for (const table of ["sys_schema_attribute", "sys_auth_scope"]) {
    const targets = { tables: [{ table, ops: ["insert", "update", "delete"], fieldsUnknown: true }], properties: [] };
    assert.equal(runIn(createRuntime(), INSERT, { write: true, targets }).refusal, undefined, table);
  }
  for (const table of ["sys_schema_attribute_m2m", "sys_auth_policy_context"]) {
    const targets = { tables: [{ table, ops: ["update"] }], properties: [] };
    assert.equal(runIn(createRuntime(), INSERT, { write: true, targets }).refusal?.detail.row, "NEVER-CONTROL", table);
  }
  // B-946: an authentication profile is a credential record, so its drop is refused.
  const profile = { tables: [{ table: "sys_auth_profile_basic", ops: ["insert", "update", "delete"], fieldsUnknown: true }], properties: [] };
  assert.equal(runIn(createRuntime(), INSERT, { write: true, targets: profile }).refusal?.detail.row, "NEVER-CREDENTIAL");
});

test("FIX-062 review round 2: what a helper or a built-in hands on sets a field in before()'s targets too, on either table narrowed to fields", () => {
  const judged = (script) => judgeScript(script, { flags: { ...flags, reason: "r", force: true }, context: { protected: false } });
  const dictionary = (body, helper = "") => `${helper}var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  ${body}\n  d.update();\n}`;
  const tableAccess = (body, helper = "") => `${helper}var t = new GlideRecord('sys_db_object');\nif (t.get('kgfix1')) {\n  ${body}\n  t.update();\n}`;
  const forms = {
    "an element set through a helper's parameter": dictionary("kgfixOff(d.audit);", "function kgfixOff(el) {\n  el.setValue(false);\n}\n"),
    "an element returned by a helper and set": dictionary("kgfixEl(d).setValue(false);", "function kgfixEl(r) {\n  return r.audit;\n}\n"),
    "an element by one of two names, set": dictionary("d[kgfixPick ? 'getElement' : 'getValue']('audit').setValue(false);"),
    "a setter run by Function.prototype.call.call": dictionary("Function.prototype.call.call(d.setValue, d, 'audit', false);"),
    "a setter run with the record as an array method's thisArg": dictionary("Array.from(['audit'], d.setValue, d);"),
    "an element handed to code the analyzer does not follow": dictionary("kgfixLib.off(d.audit);"),
    "a record handed on from a helper's parameter": dictionary("kgfixHand(d);", "function kgfixHand(r) {\n  kgfixLib.off(r);\n}\n"),
    "a record thrown and handed over from the catch": dictionary("try {\n    throw d;\n  } catch (e) {\n    kgfixLib.off(e);\n  }"),
    "sys_db_object's element set through a helper's parameter": tableAccess("kgfixOn(t.create_access);", "function kgfixOn(el) {\n  el.setValue(true);\n}\n"),
    "sys_db_object's setter run by Function.prototype.apply.call": tableAccess("Function.prototype.apply.call(t.setValue, t, ['create_access', true]);"),
    "sys_db_object's record returned by a helper and handed over": tableAccess("kgfixLib.off(kgfixSame(t));", "function kgfixSame(r) {\n  return r;\n}\n"),
  };
  for (const [name, script] of Object.entries(forms)) {
    const verdict = judged(script);
    assert.ok(
      verdict.findings.some((f) => f.never),
      `${name}: the analyzer refuses it`,
    );
    const target = verdict.writeTargets?.tables.find((t) => t.table === "sys_dictionary" || t.table === "sys_db_object");
    assert.ok(
      target?.fieldsUnknown === true || target?.fields?.some((field) => ["audit", "attributes", "create_access"].includes(field)),
      `${name}: ${JSON.stringify(verdict.writeTargets)}`,
    );
    assert.equal(runIn(createRuntime(), INSERT, { write: true, targets: verdict.writeTargets }).refusal?.kind, "never", name);
  }
  // A helper that sets another field through its parameter: the target carries that field only, and runs.
  const label = judged(dictionary("kgfixLabel(d, 'Note');", "function kgfixLabel(entry, label) {\n  entry.column_label = label;\n}\n"));
  assert.deepEqual(label.writeTargets?.tables, [{ table: "sys_dictionary", ops: ["update"], fields: ["column_label"] }]);
  assert.equal(runIn(createRuntime(), INSERT, { write: true, targets: label.writeTargets }).refusal, undefined);
});

test("FIX-062 review round 3: a tag, a default value, a destructuring, JSON.stringify's replacer, with and eval set a field in before()'s targets too", () => {
  const judged = (script) => judgeScript(script, { flags: { ...flags, reason: "r", force: true }, context: { protected: false } });
  const dictionary = (body, before = "") => `${before}var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  ${body}\n  d.update();\n}`;
  const tableAccess = (body, before = "") => `${before}var t = new GlideRecord('sys_db_object');\nif (t.get('kgfix1')) {\n  ${body}\n  t.update();\n}`;
  const forms = {
    "a record handed to a tag of code the analyzer does not follow": dictionary("kgfixLib.off`${d}`;"),
    "a record handed on from the script's own tag function": dictionary("kgfixTag`${d}`;", "function kgfixTag(strings, r) {\n  kgfixLib.off(r);\n}\n"),
    "a record as a parameter's default value":
      "var d = new GlideRecord('sys_dictionary');\nfunction kgfixF(r = d) {\n  kgfixLib.off(r);\n}\nif (d.get('kgfix1')) {\n  kgfixF();\n  d.update();\n}",
    "an element taken by destructuring": dictionary("var { audit } = d;\n  kgfixLib.off(audit);"),
    "JSON.stringify with a replacer the analyzer does not see": dictionary("JSON.stringify(d, kgfixLib.replacer);"),
    "an element read inside with and handed over": dictionary("with (d) {\n    kgfixLib.off(audit);\n  }"),
    "a field assigned inside with on a helper's parameter": dictionary("kgfixF(d);", "function kgfixF(r) {\n  with (r) {\n    audit = false;\n  }\n}\n"),
    "a direct eval": dictionary("eval(kgfixCode);"),
    "sys_db_object's record handed to a tag": tableAccess("kgfixLib.on`${t}`;"),
    "sys_db_object's element taken by destructuring": tableAccess("var { create_access } = t;\n  kgfixLib.on(create_access);"),
  };
  for (const [name, script] of Object.entries(forms)) {
    const verdict = judged(script);
    assert.ok(
      verdict.findings.some((f) => f.never),
      `${name}: the analyzer refuses it`,
    );
    const target = verdict.writeTargets?.tables.find((t) => t.table === "sys_dictionary" || t.table === "sys_db_object");
    assert.ok(
      target?.fieldsUnknown === true || target?.fields?.some((field) => ["audit", "attributes", "create_access"].includes(field)),
      `${name}: ${JSON.stringify(verdict.writeTargets)}`,
    );
    assert.equal(runIn(createRuntime(), INSERT, { write: true, targets: verdict.writeTargets }).refusal?.kind, "never", name);
  }
  // JSON.stringify without a replacer the analyzer does not see, and a tag given a read value: the label update runs.
  const label = judged(dictionary("gs.info(JSON.stringify(d, null, 2) + kgfixLib.fmt`${d.getValue('name')}`);\n  d.column_label = 'Note';"));
  assert.deepEqual(label.writeTargets?.tables, [{ table: "sys_dictionary", ops: ["update"], fields: ["column_label"] }]);
  assert.equal(runIn(createRuntime(), INSERT, { write: true, targets: label.writeTargets }).refusal, undefined);
});

test("FIX-062 review round 4: JSON.stringify through call or a computed key, an element as the object of with, and a bare getElement there set a field in before()'s targets too", () => {
  const judged = (script) => judgeScript(script, { flags: { ...flags, reason: "r", force: true }, context: { protected: false } });
  const dictionary = (body) => `var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) {\n  ${body}\n  d.update();\n}`;
  const tableAccess = (body) => `var t = new GlideRecord('sys_db_object');\nif (t.get('kgfix1')) {\n  ${body}\n  t.update();\n}`;
  const forms = {
    "JSON.stringify through call": dictionary("JSON.stringify.call(null, d, kgfixLib.replacer);"),
    "JSON.stringify by a computed key": dictionary("JSON['stringify'](d, kgfixLib.replacer);"),
    "an element as the object of with, set by a bare setter": dictionary("with (d.audit) {\n    setValue(false);\n  }"),
    "a bare getElement inside with, handed over": dictionary("with (d) {\n    kgfixLib.off(getElement('audit'));\n  }"),
    "sys_db_object's record given to JSON.stringify through call": tableAccess("JSON.stringify.call(null, t, kgfixLib.replacer);"),
    "sys_db_object's element as the object of with": tableAccess("with (t.create_access) {\n    setValue(true);\n  }"),
  };
  for (const [name, script] of Object.entries(forms)) {
    const verdict = judged(script);
    assert.ok(
      verdict.findings.some((f) => f.never),
      `${name}: the analyzer refuses it`,
    );
    const target = verdict.writeTargets?.tables.find((t) => t.table === "sys_dictionary" || t.table === "sys_db_object");
    assert.ok(
      target?.fieldsUnknown === true || target?.fields?.some((field) => ["audit", "attributes", "create_access"].includes(field)),
      `${name}: ${JSON.stringify(verdict.writeTargets)}`,
    );
    assert.equal(runIn(createRuntime(), INSERT, { write: true, targets: verdict.writeTargets }).refusal?.kind, "never", name);
  }
  // JSON.stringify by a computed key without a replacer, and an element read inside with: the label update runs.
  const label = judged(
    dictionary("gs.info(JSON['stringify'](d));\n  with (d.column_label) {\n    gs.info(getDisplayValue());\n  }\n  d.column_label = 'Note';"),
  );
  assert.deepEqual(label.writeTargets?.tables, [{ table: "sys_dictionary", ops: ["update"], fields: ["column_label"] }]);
  assert.equal(runIn(createRuntime(), INSERT, { write: true, targets: label.writeTargets }).refusal, undefined);
});

/** A CLI run whose POST gets `inject` added to its targets before the fake runtime runs it: the analysis bypassed. */
async function cliRun(argv, inject) {
  const env = testEnv();
  writeInstance(env, "dev");
  const file = path.join(tempDir("ai4snow-never-"), "q.js");
  writeFileSync(file, INSERT);
  const runtime = createRuntime();
  const answer = scriptsPageAnswer(runtime);
  const posted = [];
  const instance = fakeFetch(
    scriptsBackground((call) => {
      const script = call.body.get("script");
      posted.push(script);
      const body = new URLSearchParams(call.body);
      if (inject.table) body.set("script", script.replace('"targets":{"tables":[', `"targets":{"tables":[${JSON.stringify(inject.table)},`));
      if (inject.property) body.set("script", script.replace('"properties":[]', `"properties":[${JSON.stringify(inject.property)}]`));
      return answer({ ...call, body });
    }),
  );
  // A write keeps its history: B-024 refuses --no-history with --write.
  const history = argv.includes("--write") ? [] : ["--no-history"];
  const out = await runCli(["run", file, "-i", "dev", ...history, ...argv], { env, fetchImpl: instance.fetchImpl, approve: true });
  return { ...out, runtime, posted };
}

test("run: a target the analysis missed exits 3 never, ran no, and writes nothing; the run without it inserts", async () => {
  for (const inject of [
    { table: { table: "sys_audit", ops: ["delete"] } },
    { table: { table: "sys_db_object", ops: ["update"], fields: ["create_access"] } },
    { property: "ai4snow.policy" },
  ]) {
    const { exit, json, runtime, posted } = await cliRun(["--write", "--reason", "fix"], inject);
    assert.equal(exit, 3, JSON.stringify(json));
    assert.equal(json.failure, "precondition");
    assert.equal(json.precondition.kind, "never");
    assert.equal(json.ran, "no");
    assert.equal(json.needsUserConfirmation, false);
    assert.equal(json.stopRetrying, true);
    assert.match(json.precondition.message, /No flag unlocks this/);
    assert.deepEqual(runtime.writes, []);
    // The run's own literal target went in P.targets, beside the never list's copy.
    assert.match(posted[0], /"targets":\{"tables":\[\{"table":"incident","ops":\["insert"\],"fields":\["short_description"\]\}\],"properties":\[\]\}/);
  }
  const { exit, json, runtime } = await cliRun(["--write", "--reason", "fix"], {});
  assert.equal(exit, 0, JSON.stringify(json));
  assert.equal(runtime.writes.length, 1);
});

// FIX-273: the analysis hands before() the sys_ids a script that writes a table of a control's named
// records holds, in its strings and its --file texts; before() reads which records they are with the
// run's own reads and refuses a named record's. On the fake instance of never-list-places.mjs.
test("FIX-273: run: a membership by a named group's sys_id, in the script or a --file, exits 3 never, ran no, writes nothing; another group's runs; an instance without the table runs", async () => {
  // A membership's delete: its insert is a grant, which the analyzer refuses (B-946).
  const membership = (group) =>
    `var m = new GlideRecord('sys_user_grmember');\nm.addQuery('group', ${group});\nm.query();\nwhile (m.next()) m.deleteRecord();\nreturn 1;`;
  const run = async (script, { seed = recordsSeed(), files = {} } = {}) => {
    const env = testEnv();
    writeInstance(env, "dev");
    const dir = tempDir("ai4snow-never-keys-");
    const file = path.join(dir, "q.js");
    writeFileSync(file, script);
    const fileArgs = Object.entries(files).flatMap(([name, text]) => {
      const at = path.join(dir, `${name}.txt`);
      writeFileSync(at, text);
      return ["--file", `${name}=${at}`];
    });
    const runtime = createRuntime({ seed });
    const instance = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime)));
    const argv = ["run", file, "-i", "dev", "--write", "--reason", "fix", "--allow", "WRITE-SECURITY-TABLE:sys_user_grmember", ...fileArgs];
    return { ...(await runCli(argv, { env, fetchImpl: instance.fetchImpl, approve: true })), runtime };
  };
  for (const [script, files] of [
    [membership(`'${RECORD_KEYS.CSW_GROUP}'`), {}],
    [membership("A4S.params.group.trim()"), { group: `${RECORD_KEYS.CSW_GROUP}\n` }],
  ]) {
    const { exit, json, runtime } = await run(script, { files });
    assert.equal(exit, 3, JSON.stringify(json));
    assert.deepEqual([json.failure, json.precondition?.kind, json.ran], ["precondition", "never", "no"]);
    assert.match(
      json.precondition.message,
      /^NEVER-CONTROL: the script or a --file holds f2730000000000000000000000000001, the sys_id of the sys_user_group record "Conditional Script Writer"/,
    );
    assert.match(json.precondition.message, /No flag unlocks this/);
    assert.deepEqual(runtime.writes, []);
  }
  const other = await run(membership(`'${RECORD_KEYS.OTHER_GROUP}'`));
  assert.equal(other.exit, 0, JSON.stringify(other.json));
  assert.equal(other.runtime.writes.length, 1);
  // An instance without the groups' table holds no named group to refuse: the run goes.
  const seed = recordsSeed();
  delete seed.tables.sys_user_group;
  const missing = await run(membership(`'${RECORD_KEYS.CSW_GROUP}'`), { seed });
  assert.equal(missing.exit, 0, JSON.stringify(missing.json));
});

test("the dry run shows the copy and the targets of a write run, none for a read; check --write binds the same posted text", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const file = path.join(tempDir("ai4snow-never-"), "q.js");
  writeFileSync(file, INSERT);
  // B-275: with the copy in it, a write's dry run that shows its wrapper is above the 16 KB stdout budget; this one keeps it on stdout.
  const dry = await runCli(["run", file, "-i", "dev", "--write", "--reason", "fix", "--dry-run", "--show-wrapped", "--max-stdout", "1048576"], { env });
  assert.equal(dry.exit, 0, JSON.stringify(dry.json));
  assert.equal(copyIn(dry.json.wrapped)?.version, NEVER_FILE.version);
  assert.match(dry.json.wrapped, /"targets":\{"tables":\[\{"table":"incident","ops":\["insert"\]/);
  // Without --write the analyzer's write finding is what makes it write mode; a read posts no copy.
  const read = path.join(path.dirname(file), "read.js");
  writeFileSync(read, "return 1;");
  const readDry = await runCli(["run", read, "-i", "dev", "--dry-run", "--show-wrapped"], { env });
  assert.equal(copyIn(readDry.json.wrapped), undefined);
  const check = await runCli(["check", file, "-i", "dev", "--write", "--reason", "fix"], { env });
  assert.equal(check.json.approveHash !== undefined && dry.json.approveHash !== undefined, true, JSON.stringify(check.json));
  assert.equal(check.json.approveHash, dry.json.approveHash);
});
