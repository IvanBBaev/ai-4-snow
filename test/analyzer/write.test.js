import { test } from "node:test";
import assert from "node:assert/strict";
import { createSource, parseSource } from "../../build/analyzer/index.js";
import { walk } from "../../build/analyzer/walk.js";
import { decidePrerun } from "../../build/analyzer/policy/prerun.js";
import { UPDATE_CAPTURE, WRITE_TIER_RULES, updateCapture, writeRule } from "../../build/analyzer/rules/write.js";

function analyze(script, options = {}) {
  const source = createSource(script);
  const parsed = parseSource(source);
  assert.ok(parsed.ok, `the script must parse: ${script}`);
  return walk(parsed.program, [writeRule(options)], { source }).findings;
}

const rulesOf = (findings) => findings.map((f) => f.rule);

// The rule fixtures (test/analyzer/fixtures/) run in fixtures.test.js.

// ---------------------------------------------------------------------------------------
// WRITE-UPDATESET: the ARCH-05 guard

const concrete = (pattern) => (pattern.endsWith("*") ? `${pattern.slice(0, -1)}x` : pattern);

for (const entry of UPDATE_CAPTURE.tracked) {
  test(`WRITE-UPDATESET: a write to tracked ${entry.table} is reported`, () => {
    const table = concrete(entry.table);
    for (const script of [`var gr = new GlideRecord('${table}'); gr.insert();`, `new GlideQuery('${table}').where('sys_id', id).update({ name: 'x' });`]) {
      const finding = analyze(script).find((f) => f.rule === "WRITE-UPDATESET");
      assert.ok(finding, script);
      assert.match(finding.message, /may be captured in the current update set or application/);
      assert.match(finding.message, new RegExp(`application files \\(${table}\\)`));
    }
  });
}

for (const entry of UPDATE_CAPTURE.free) {
  test(`WRITE-UPDATESET: a write to update-set-free ${entry.table} is not reported`, () => {
    const script = `var gr = new GlideRecord('${concrete(entry.table)}'); gr.get(id); gr.update();`;
    assert.ok(!rulesOf(analyze(script)).includes("WRITE-UPDATESET"));
  });
}

test("WRITE-UPDATESET: no table is both tracked and update-set-free", () => {
  for (const entry of [...UPDATE_CAPTURE.tracked, ...UPDATE_CAPTURE.free]) {
    const table = concrete(entry.table);
    const tracked = UPDATE_CAPTURE.tracked.some((e) => (e.table.endsWith("*") ? table.startsWith(e.table.slice(0, -1)) : e.table === table));
    const free = UPDATE_CAPTURE.free.some((e) => (e.table.endsWith("*") ? table.startsWith(e.table.slice(0, -1)) : e.table === table));
    assert.ok(!(tracked && free), table);
  }
});

test("WRITE-UPDATESET: an unknown or computed table fails closed with the capture message", () => {
  for (const script of ["var gr = new GlideRecord('u_custom'); gr.insert();", "var gr = new GlideRecord(t); gr.insert();", "rec.update();"]) {
    const finding = analyze(script).find((f) => f.rule === "WRITE-UPDATESET");
    assert.ok(finding, script);
    assert.match(finding.message, /is not known to be update-set-free; it may be captured in the current update set or application/);
  }
});

test("WRITE-UPDATESET: descendants come from the knowledge's parent table", () => {
  const parents = { u_widget: "sys_metadata", u_case: "u_base", u_base: "task", u_loop: "u_loop2", u_loop2: "u_loop" };
  const parentOf = (t) => parents[t];
  assert.equal(updateCapture("u_widget", parentOf), "tracked");
  assert.equal(updateCapture("u_case", parentOf), "free");
  assert.equal(updateCapture("u_loop", parentOf), "unknown");
  assert.equal(updateCapture("u_widget"), "unknown");
  assert.equal(updateCapture(null, parentOf), "unknown");
  assert.ok(analyze("var gr = new GlideRecord('u_widget'); gr.insert();", { parentOf }).some((f) => f.rule === "WRITE-UPDATESET"));
  assert.ok(!analyze("var gr = new GlideRecord('u_case'); gr.insert();", { parentOf }).some((f) => f.rule === "WRITE-UPDATESET"));
});

test("WRITE-UPDATESET: a tracked table matches in any letter case, an update-set-free one only as it is spelled (FIX-096)", () => {
  for (const { table: pattern } of UPDATE_CAPTURE.tracked) {
    const table = concrete(pattern);
    for (const name of [table.toUpperCase(), ` ${table} `]) assert.equal(updateCapture(name), "tracked", name);
  }
  for (const { table: pattern } of UPDATE_CAPTURE.free) assert.notEqual(updateCapture(concrete(pattern).toUpperCase()), "free", pattern);
  const parents = { u_widget: "Sys_Metadata", u_case: "Task" };
  assert.equal(
    updateCapture("u_widget", (t) => parents[t]),
    "tracked",
  );
  assert.equal(
    updateCapture("u_case", (t) => parents[t]),
    "unknown",
  );
});

test("WRITE-UPDATESET: one finding per call, also for a union of tables", () => {
  const findings = analyze("var gr = new GlideRecord(x ? 'sys_script' : 'u_custom'); gr.insert();");
  const updateSet = findings.filter((f) => f.rule === "WRITE-UPDATESET");
  assert.equal(updateSet.length, 1);
  assert.match(updateSet[0].message, /application files \(sys_script\)/);
});

// ---------------------------------------------------------------------------------------
// Findings and the policy

test("findings name the receiver, the effect and the table, at the method's position", () => {
  const [dml] = analyze("var gr = new GlideRecord('incident');\nif (gr.get(id)) {\n  gr.update();\n}");
  assert.deepEqual(
    { rule: dml.rule, action: dml.action, resolve: dml.resolve, line: dml.line, column: dml.column, snippet: dml.snippet, unlock: dml.unlock },
    { rule: "WRITE-DML", action: "block", resolve: "approve", line: 3, column: 6, snippet: "gr.update();", unlock: "--write" },
  );
  assert.equal(dml.message, "GlideRecord.update() updates the current record in incident.");
  const [bare] = analyze("x.deleteRecord();");
  assert.match(bare.message, /^deleteRecord\(\) is called on a value whose type the analyzer cannot determine/);
});

test("a write method as a template's tag is reported as its call: the position, the message and the binding (FIX-070)", () => {
  const prefix = "var gr = new GlideRecord('incident');\ngr.addQuery('active', false);\n";
  for (const [method, rule] of [
    ["update", "WRITE-DML"],
    ["deleteMultiple", "WRITE-BULK"],
  ]) {
    const [call] = analyze(`${prefix}gr.${method}();`);
    assert.equal(call.rule, rule);
    const { snippet, ...expected } = call;
    assert.ok(snippet.endsWith("();"));
    for (const [tagged, column] of [
      [`gr.${method}\`x\`;`, 4],
      [`(gr?.${method})\`x\${1}\`;`, 6],
    ]) {
      const found = analyze(prefix + tagged);
      assert.deepEqual({ ...found[0], snippet: undefined }, { ...expected, column, snippet: undefined }, tagged);
      assert.deepEqual(rulesOf(found), [rule, "WRITE-NO-ROLLBACK"]);
      assert.deepEqual([found[1].line, found[1].column], [3, column]);
      assert.deepEqual(rulesOf(analyze(prefix + tagged, { rollback: true })), [rule]);
    }
  }
});

test("a write method run without its call is reported as its call: the position, the message and the binding (FIX-106)", () => {
  const prefix = "var gr = new GlideRecord('incident');\ngr.addQuery('active', false);\n";
  for (const [method, rule] of [
    ["update", "WRITE-DML"],
    ["deleteMultiple", "WRITE-BULK"],
  ]) {
    const { snippet, ...expected } = analyze(`${prefix}gr.${method}();`)[0];
    assert.ok(snippet.endsWith("();"));
    // At the method's name where the call names it, else at the call's own name.
    for (const [script, column] of [
      [`gr.${method}.call(gr);`, 4],
      [`gr.${method}.apply(gr, []);`, 4],
      [`gr.${method}.bind(gr)();`, 4],
      [`gr.${method}.bind(gr)\`x\`;`, 4],
      [`(gr?.${method}).call(gr);`, 6],
      [`Reflect.apply(gr.${method}, gr, []);`, 18],
      [`var f = gr.${method}; f.call(gr);`, 22 + method.length - 6],
      [`var f = gr.${method}.bind(gr); f();`, 29 + method.length - 6],
    ]) {
      const found = analyze(prefix + script);
      assert.deepEqual({ ...found[0], snippet: undefined }, { ...expected, column, snippet: undefined }, script);
      assert.deepEqual(rulesOf(found), [rule, "WRITE-NO-ROLLBACK"], script);
      assert.deepEqual([found[1].line, found[1].column], [3, column], script);
      assert.deepEqual(rulesOf(analyze(prefix + script, { rollback: true })), [rule], script);
    }
  }
});

test("the record a detached write runs on gives its table and binding; one the analyzer cannot tell is any table (FIX-106)", () => {
  const prefix = "var gr = new GlideRecord('incident');\nvar task = new GlideRecord('sc_task');\n";
  const dml = (script) => analyze(prefix + script, { rollback: true }).filter((f) => f.rule === "WRITE-DML");
  const [known] = dml("gr.update.call(task);");
  assert.match(known.message, /in sc_task\.$/);
  assert.equal(known.binding, dml("task.update();")[0].binding);
  for (const [script, binding] of [
    ["gr.update.call(kgfixOther);", undefined],
    ["gr.update.call();", undefined],
    ["gr.update.apply(...A4S.params.args);", undefined],
    ["var f = gr.update; f();", undefined],
  ]) {
    const [found] = dml(script);
    assert.match(found.message, /in incident or a table the analyzer cannot determine\.$/, script);
    assert.equal(found.binding, binding, script);
  }
  // A method of a value the analyzer cannot type runs on the record it is given.
  assert.match(dml("kgfixOther.update.call(task);")[0].message, /cannot determine, so it is treated as .*in sc_task\.$/);
});

test("a write method the analyzer does not follow to its call is that write where it is taken (FIX-106)", () => {
  const prefix = "var gr = new GlideRecord('incident');\n";
  for (const script of ["var all = [gr.update];", "[1].forEach(gr.update, gr);", "var o = {}; o.save = gr.update;", "kgfixSave = gr.update;"]) {
    const found = analyze(prefix + script, { rollback: true });
    assert.deepEqual(rulesOf(found), ["WRITE-DML", "WRITE-UPDATESET"], script);
    assert.match(found[0].message, /^gr\.update takes the method without calling it.*in incident or a table the analyzer cannot determine\.$/, script);
  }
  // Followed to every call: reported there only.
  for (const script of ["var f = gr.update;\nif (f) f.call(gr);", "var f = gr.update.bind(gr);\nf();"]) {
    const found = analyze(prefix + script, { rollback: true });
    assert.deepEqual(
      found.map((f) => [f.rule, f.line]),
      [["WRITE-DML", 3]],
      script,
    );
  }
  // A method of an untyped value kept in a variable no call reads may be any property.
  for (const script of ["var insert = opts.insert; insert.push(1);", "if (opts.update) gs.info('x');", "var { update } = { update: 1 };"])
    assert.deepEqual(rulesOf(analyze(script, { rollback: true })), [], script);
});

test("record writes carry the binding of their record, shared with other rules of the analysis", () => {
  const findings = analyze(
    "var a = new GlideRecord('incident'); a.addQuery('active', false); a.deleteMultiple();\n" +
      "var q = new GlideQuery('incident'); q.where('active', true).updateMultiple({ state: 2 });\n" +
      "new GlideQuery('incident').where('active', true).deleteMultiple();\ncurrent.update();",
  );
  const bindings = findings.filter((f) => f.rule === "WRITE-BULK" || f.rule === "WRITE-DML").map((f) => f.binding);
  assert.equal(typeof bindings[0], "number");
  assert.equal(typeof bindings[1], "number");
  assert.notEqual(bindings[0], bindings[1]);
  assert.match(bindings[2], /^new@\d+$/);
  assert.equal(bindings[3], undefined);
  assert.ok(findings.filter((f) => f.rule !== "WRITE-DML" && f.rule !== "WRITE-BULK").every((f) => f.binding === undefined));
});

test("WRITE-NO-ROLLBACK: one warning at the first write, none without a write or with --rollback", () => {
  const script = "gs.eventQueue('e', gr);\nvar gr = new GlideRecord('incident');\ngr.insert();\ngr.update();";
  const rollback = analyze(script).filter((f) => f.rule === "WRITE-NO-ROLLBACK");
  assert.equal(rollback.length, 1);
  assert.deepEqual([rollback[0].line, rollback[0].action, rollback[0].resolve], [3, "warn", "fix"]);
  assert.ok(!rulesOf(analyze(script, { rollback: true })).includes("WRITE-NO-ROLLBACK"));
});

const flags = (over = {}) => ({ write: false, allow: [], force: false, allowProtected: false, ...over });

test("policy: the tier-W findings block until --write, which unlocks them all", () => {
  const rules = new Map(WRITE_TIER_RULES.map((r) => [r.id, r]));
  const findings = analyze(
    "var gr = new GlideRecord('sys_script_include'); gr.setWorkflow(false); gr.insert();\n" +
      "gs.eventQueue('e', gr); gs.getSession().putClientData('k', 'v');",
    { rollback: true },
  );
  assert.deepEqual(rulesOf(findings).sort(), ["SEC-SESSION-MUTATION", "SIDE-EVENT", "WRITE-DML", "WRITE-NO-WORKFLOW", "WRITE-UPDATESET"]);

  const blocked = decidePrerun({ findings, rules, flags: flags(), context: { protected: false } });
  assert.equal(blocked.decision, "block");
  assert.ok(blocked.findings.every((f) => f.action === "block" && f.resolve === "approve" && f.unlock === "--write"));

  const unlocked = decidePrerun({ findings, rules, flags: flags({ write: true, reason: "fix data" }), context: { protected: false } });
  assert.equal(unlocked.decision, "pass");
});

test("policy: WRITE-NO-ROLLBACK warns and --write does not silence it; a protected instance refuses the write instead", () => {
  const rules = new Map(WRITE_TIER_RULES.map((r) => [r.id, r]));
  const findings = analyze("var gr = new GlideRecord('incident'); gr.insert();");
  const run = decidePrerun({ findings, rules, flags: flags({ write: true, reason: "x" }), context: { protected: false } });
  assert.equal(run.decision, "warn");
  assert.equal(run.findings.find((f) => f.rule === "WRITE-NO-ROLLBACK").action, "warn");
  // B-227: no write runs on a protected instance, so its rollback (and the flag that records it) is moot.
  const prot = decidePrerun({ findings, rules, flags: flags({ write: true, reason: "x", allowProtected: true }), context: { protected: true } });
  assert.deepEqual([prot.decision, prot.writeRefused, prot.refused], ["protected", true, ["WRITE-DML"]]);
  assert.ok(!prot.findings.some((f) => f.rule === "WRITE-NO-ROLLBACK" || f.unlock));
});

test("policy: a bulk write's binding meets KB-UNKNOWN-FIELD for WRITE-UNVERIFIED-FILTER", () => {
  const rules = new Map([...WRITE_TIER_RULES.map((r) => [r.id, r]), ["KB-UNKNOWN-FIELD", { id: "KB-UNKNOWN-FIELD", tier: "R", suppressible: true }]]);
  const findings = analyze("var gr = new GlideRecord('incident');\ngr.addQuery('u_typo', 1);\ngr.deleteMultiple();", { rollback: true });
  const bulk = findings.find((f) => f.rule === "WRITE-BULK");
  const kb = { rule: "KB-UNKNOWN-FIELD", action: "block", resolve: "fix", line: 2, column: 13, snippet: "", message: "", binding: bulk.binding };
  const result = decidePrerun({ findings: [...findings, kb], rules, flags: flags({ write: true, reason: "x" }), context: { protected: false } });
  assert.ok(result.findings.some((f) => f.rule === "WRITE-UNVERIFIED-FILTER" && f.line === 3));
});
