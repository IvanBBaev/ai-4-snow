import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createSource, parseSource } from "../../build/analyzer/index.js";
import { walk } from "../../build/analyzer/walk.js";
import { decidePrerun } from "../../build/analyzer/policy/prerun.js";
import { UPDATE_CAPTURE, WRITE_TIER_RULES, updateCapture, writeRule } from "../../build/analyzer/rules/write.js";

const FIXTURES = new URL("./fixtures/", import.meta.url);

function analyze(script, options = {}) {
  const source = createSource(script);
  const parsed = parseSource(source);
  assert.ok(parsed.ok, `the script must parse: ${script}`);
  return walk(parsed.program, [writeRule(options)], { source }).findings;
}

const rulesOf = (findings) => findings.map((f) => f.rule);

// Fixture format (reviews/07 §10.1): `// expect: RULE@+1 [RULE@+1 …]` names findings on the
// next line, `// expect-none` says the folder's rule does not fire, `// options: rollback`
// sets the rule options. The rules compared are the folder's rule plus every rule named.
function readFixture(rule, file) {
  const text = readFileSync(new URL(`${rule}/${file}`, FIXTURES), "utf8");
  const lines = text.split("\n");
  const expected = [];
  const options = {};
  lines.forEach((line, index) => {
    const expect = /^\s*\/\/ expect: (.+)$/.exec(line);
    if (expect) {
      for (const item of expect[1].trim().split(/\s+/)) {
        const m = /^([A-Z][A-Z0-9-]+)@\+(\d+)$/.exec(item);
        assert.ok(m, `${rule}/${file}:${index + 1}: bad expectation ${item}`);
        expected.push(`${m[1]}@${index + 1 + Number(m[2])}`);
      }
    }
    const opts = /^\s*\/\/ options: (.+)$/.exec(line);
    if (opts) for (const name of opts[1].trim().split(/\s+/)) options[name] = true;
  });
  return { text, expected, options, none: /^\s*\/\/ expect-none\s*$/m.test(text) };
}

const ruleIds = WRITE_TIER_RULES.map((r) => r.id);

for (const rule of ruleIds) {
  const files = readdirSync(new URL(`${rule}/`, FIXTURES)).filter((f) => f.endsWith(".js")).sort();

  test(`${rule}: has positive and negative fixtures`, () => {
    assert.ok(files.some((f) => f.startsWith("pos-") || f === "pos.js"), `no pos fixture for ${rule}`);
    assert.ok(files.some((f) => f.startsWith("neg-") || f === "neg.js"), `no neg fixture for ${rule}`);
  });

  for (const file of files) {
    test(`fixture ${rule}/${file}`, () => {
      const { text, expected, options, none } = readFixture(rule, file);
      assert.ok(none || expected.length > 0, "a fixture needs `// expect:` or `// expect-none`");
      const compared = new Set([rule, ...expected.map((e) => e.split("@")[0])]);
      const actual = analyze(text, options)
        .filter((f) => compared.has(f.rule))
        .map((f) => `${f.rule}@${f.line}`);
      assert.deepEqual([...actual].sort(), [...expected].sort());
    });
  }
}

// ---------------------------------------------------------------------------------------
// WRITE-UPDATESET: the ARCH-05 guard

const concrete = (pattern) => (pattern.endsWith("*") ? `${pattern.slice(0, -1)}x` : pattern);

for (const entry of UPDATE_CAPTURE.tracked) {
  test(`WRITE-UPDATESET: a write to tracked ${entry.table} is reported`, () => {
    const table = concrete(entry.table);
    for (const script of [
      `var gr = new GlideRecord('${table}'); gr.insert();`,
      `new GlideQuery('${table}').where('sys_id', id).update({ name: 'x' });`,
    ]) {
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

test("policy: WRITE-NO-ROLLBACK warns, --write does not silence it, and it blocks on a protected instance", () => {
  const rules = new Map(WRITE_TIER_RULES.map((r) => [r.id, r]));
  const findings = analyze("var gr = new GlideRecord('incident'); gr.insert();");
  const run = decidePrerun({ findings, rules, flags: flags({ write: true, reason: "x" }), context: { protected: false } });
  assert.equal(run.decision, "warn");
  assert.equal(run.findings.find((f) => f.rule === "WRITE-NO-ROLLBACK").action, "warn");
  const prot = decidePrerun({ findings, rules, flags: flags({ write: true, reason: "x", allowProtected: true }), context: { protected: true } });
  const rollback = prot.findings.find((f) => f.rule === "WRITE-NO-ROLLBACK");
  assert.deepEqual([rollback.action, rollback.unlock], ["block", "--rollback"]);
});

test("policy: a bulk write's binding meets KB-UNKNOWN-FIELD for WRITE-UNVERIFIED-FILTER", () => {
  const rules = new Map([...WRITE_TIER_RULES.map((r) => [r.id, r]), ["KB-UNKNOWN-FIELD", { id: "KB-UNKNOWN-FIELD", tier: "R", suppressible: true }]]);
  const findings = analyze("var gr = new GlideRecord('incident');\ngr.addQuery('u_typo', 1);\ngr.deleteMultiple();", { rollback: true });
  const bulk = findings.find((f) => f.rule === "WRITE-BULK");
  const kb = { rule: "KB-UNKNOWN-FIELD", action: "block", resolve: "fix", line: 2, column: 13, snippet: "", message: "", binding: bulk.binding };
  const result = decidePrerun({ findings: [...findings, kb], rules, flags: flags({ write: true, reason: "x" }), context: { protected: false } });
  assert.ok(result.findings.some((f) => f.rule === "WRITE-UNVERIFIED-FILTER" && f.line === 3));
});
