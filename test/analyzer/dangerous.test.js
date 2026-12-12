import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createSource, parseSource } from "../../build/analyzer/index.js";
import { walk } from "../../build/analyzer/walk.js";
import { decidePrerun } from "../../build/analyzer/policy/prerun.js";
import { WRITE_TIER_RULES, writeRule } from "../../build/analyzer/rules/write.js";
import { DANGEROUS_RULES, dangerousRule } from "../../build/analyzer/rules/dangerous.js";

const FIXTURES = new URL("./fixtures/", import.meta.url);
const RULES = new Map([...WRITE_TIER_RULES, ...DANGEROUS_RULES].map((r) => [r.id, r]));

function analyze(script, options = {}) {
  const source = createSource(script);
  const parsed = parseSource(source);
  assert.ok(parsed.ok, `the script must parse: ${script}`);
  return walk(parsed.program, [writeRule({ rollback: true }), dangerousRule(options)], { source }).findings;
}

const rulesOf = (findings) => findings.map((f) => f.rule);

// Fixture format as in write.test.js (reviews/07 §10.1): `// expect: RULE@+1 [RULE@+1 …]`
// names findings on the next line, `// expect-none` says the folder's rule does not fire.
// The rules compared are the folder's rule plus every rule named.
function readFixture(rule, file) {
  const text = readFileSync(new URL(`${rule}/${file}`, FIXTURES), "utf8");
  const expected = [];
  text.split("\n").forEach((line, index) => {
    const expect = /^\s*\/\/ expect: (.+)$/.exec(line);
    if (!expect) return;
    for (const item of expect[1].trim().split(/\s+/)) {
      const m = /^([A-Z][A-Z0-9-]+)@\+(\d+)$/.exec(item);
      assert.ok(m, `${rule}/${file}:${index + 1}: bad expectation ${item}`);
      expected.push(`${m[1]}@${index + 1 + Number(m[2])}`);
    }
  });
  return { text, expected, none: /^\s*\/\/ expect-none\s*$/m.test(text) };
}

for (const { id: rule } of DANGEROUS_RULES) {
  const files = readdirSync(new URL(`${rule}/`, FIXTURES)).filter((f) => f.endsWith(".js")).sort();

  test(`${rule}: has positive and negative fixtures`, () => {
    assert.ok(files.some((f) => f.startsWith("pos-") || f === "pos.js"), `no pos fixture for ${rule}`);
    assert.ok(files.some((f) => f.startsWith("neg-") || f === "neg.js"), `no neg fixture for ${rule}`);
  });

  for (const file of files) {
    test(`fixture ${rule}/${file}`, () => {
      const { text, expected, none } = readFixture(rule, file);
      assert.ok(none || expected.length > 0, "a fixture needs `// expect:` or `// expect-none`");
      const compared = new Set([rule, ...expected.map((e) => e.split("@")[0])]);
      const actual = analyze(text)
        .filter((f) => compared.has(f.rule))
        .map((f) => `${f.rule}@${f.line}`);
      assert.deepEqual([...actual].sort(), [...expected].sort());
    });
  }
}

// ---------------------------------------------------------------------------------------
// Findings

test("tier-X findings block, are approved by the user, and name their --allow flag", () => {
  const [finding] = analyze("gs.setProperty('x_acme.flag', 'true');").filter((f) => f.rule === "WRITE-PROPERTY");
  assert.deepEqual(
    { action: finding.action, resolve: finding.resolve, line: finding.line, column: finding.column, unlock: finding.unlock },
    { action: "block", resolve: "approve", line: 1, column: 4, unlock: "--allow WRITE-PROPERTY" },
  );
  assert.equal(finding.message, "gs.setProperty() changes a system property for the whole instance.");
  assert.equal(finding.snippet, "gs.setProperty('x_acme.flag', 'true');");
});

test("WRITE-UNFILTERED-BULK carries the binding of the bulk write's record", () => {
  const findings = analyze("var gr = new GlideRecord('incident');\ngr.deleteMultiple();");
  const bulk = findings.find((f) => f.rule === "WRITE-BULK");
  const unfiltered = findings.find((f) => f.rule === "WRITE-UNFILTERED-BULK");
  assert.equal(typeof unfiltered.binding, "number");
  assert.equal(unfiltered.binding, bulk.binding);
  assert.match(unfiltered.message, /acts on every record in incident\.$/);
  assert.match(unfiltered.fix, /addQuery/);
});

test("CALL-SCRIPT-INCLUDE is information, and uses the knowledge when it is given", () => {
  const script = "var a = new Cleanup();\nvar b = new x_acme_app.Mapper();\nHelper.run();";
  const plain = analyze(script).filter((f) => f.rule === "CALL-SCRIPT-INCLUDE");
  assert.deepEqual(plain.map((f) => [f.action, f.line, f.column]), [["info", 1, 13], ["info", 2, 13]]);
  assert.match(plain[0].message, /if it is a script include, the analyzer does not analyze what it does/);

  const known = new Set(["Cleanup", "Helper"]);
  const kb = analyze(script, { isScriptInclude: (name) => known.has(name) }).filter((f) => f.rule === "CALL-SCRIPT-INCLUDE");
  assert.deepEqual(kb.map((f) => [f.line, f.column]), [[1, 13], [3, 1]]);
  assert.equal(kb[0].message, "Cleanup is a script include; the analyzer does not analyze what it does.");
  assert.ok(kb.every((f) => f.action === "info" && f.unlock === undefined));
});

test("a typical read-only script has no tier-X or dynamic-access finding", () => {
  const script = [
    "var gr = new GlideRecord('incident');",
    "gr.addEncodedQuery('active=true^priority<=2');",
    "gr.setLimit(50);",
    "gr.query();",
    "var out = [];",
    "while (gr.next()) {",
    "  out.push({ number: gr.getValue('number'), caller: gr.caller_id.getDisplayValue(), state: gr[stateField] + '' });",
    "}",
    "var agg = new GlideAggregate('incident');",
    "agg.addAggregate('COUNT');",
    "agg.query();",
    "gs.info(JSON.stringify(out));",
  ].join("\n");
  assert.deepEqual(rulesOf(analyze(script)), []);
});

test("no message names the protected-instance confirmation flag", () => {
  const script = [
    "gs.setProperty('a', 'b'); eval(x); new GlideRecord('sys_user_has_role').insert();",
    "var gr = new GlideRecord('incident'); gr.deleteMultiple(); gr[m](); this[k]; new Cleanup();",
  ].join("\n");
  for (const f of analyze(script)) {
    for (const text of [f.message, f.fix ?? "", f.unlock ?? ""]) assert.ok(!text.includes("--allow-protected"), `${f.rule}: ${text}`);
  }
});

// ---------------------------------------------------------------------------------------
// Policy

const flags = (over = {}) => ({ write: false, allow: [], force: false, allowProtected: false, ...over });
const decide = (findings, over, context = { protected: false }) =>
  decidePrerun({ findings, rules: RULES, flags: flags(over), context });

test("policy: --write does not unlock tier X; --allow <RULE> does, one rule at a time", () => {
  const findings = analyze("var gr = new GlideRecord('incident'); gr.deleteMultiple(); gs.setProperty('a', 'b');");
  assert.equal(decide(findings, { write: true, reason: "x" }).decision, "block");
  assert.equal(decide(findings, { write: true, reason: "x", allow: ["WRITE-UNFILTERED-BULK"] }).decision, "block");
  const all = decide(findings, { write: true, reason: "x", allow: ["WRITE-UNFILTERED-BULK", "WRITE-PROPERTY"] });
  assert.equal(all.decision, "pass");
});

test("policy: --force never unlocks tier X", () => {
  const findings = analyze("eval(code);");
  const result = decide(findings, { force: true, write: true, reason: "x" });
  assert.equal(result.decision, "block");
  assert.deepEqual(result.forced, []);
});

test("policy: tier X on a protected instance is refused even with --allow and --force (R-23)", () => {
  const findings = analyze("var r = new GlideRecord('sys_user_has_role'); r.insert();");
  const result = decide(
    findings,
    { write: true, force: true, allowProtected: true, reason: "x", allow: ["WRITE-SECURITY-TABLE"] },
    { protected: true },
  );
  assert.equal(result.decision, "protected");
  assert.deepEqual(result.refused, ["WRITE-SECURITY-TABLE"]);
  assert.equal(result.findings.find((f) => f.rule === "WRITE-SECURITY-TABLE").unlock, undefined);
});

test("policy: CALL-SCRIPT-INCLUDE alone does not block", () => {
  assert.equal(decide(analyze("new x_acme_app.Cleanup().run();"), {}).decision, "pass");
});
