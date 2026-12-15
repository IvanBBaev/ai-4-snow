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
  assert.equal(
    judged(withLabel).findings.some((f) => f.never),
    false,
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
