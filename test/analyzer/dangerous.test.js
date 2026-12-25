import { test } from "node:test";
import assert from "node:assert/strict";
import { createSource, parseSource } from "../../build/analyzer/index.js";
import { analyzeScopes } from "../../build/analyzer/scope.js";
import { analyzeFailClosed } from "../../build/analyzer/fallback.js";
import { walk } from "../../build/analyzer/walk.js";
import { decidePrerun } from "../../build/analyzer/policy/prerun.js";
import { WRITE_TIER_RULES, writeRule } from "../../build/analyzer/rules/write.js";
import { DANGEROUS_RULES, dangerousRule } from "../../build/analyzer/rules/dangerous.js";
import { DATA_RULES, dataRule } from "../../build/analyzer/rules/data.js";
import { neverRule } from "../../build/analyzer/rules/never.js";
import { correctnessRule } from "../../build/analyzer/rules/correctness.js";

const RULES = new Map([...WRITE_TIER_RULES, ...DANGEROUS_RULES, ...DATA_RULES].map((r) => [r.id, r]));

function analyze(script, options = {}) {
  const source = createSource(script);
  const parsed = parseSource(source);
  assert.ok(parsed.ok, `the script must parse: ${script}`);
  return walk(parsed.program, [writeRule({ rollback: true }), dangerousRule(options), dataRule()], { source }).findings;
}

const rulesOf = (findings) => findings.map((f) => f.rule);

// The rule fixtures (test/analyzer/fixtures/) run in fixtures.test.js.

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

test("a local alias of a global is matched where it is called, with its table argument", () => {
  const security = analyze("var G = GlideMultipleUpdate;\nvar mu = new G('sys_user');\nmu.execute();").filter((f) => f.rule === "WRITE-SECURITY-TABLE");
  assert.deepEqual(
    security.map((f) => f.line),
    [2],
  );
  const outbound = analyze("var ws = sn_ws;\nvar r = new ws.RESTMessageV2();\nr.execute();");
  assert.ok(outbound.some((f) => f.rule === "SIDE-OUTBOUND" && f.line === 2));
  assert.deepEqual(
    outbound.filter((f) => f.rule !== "SIDE-OUTBOUND"),
    [],
    "r is typed: execute() is not a bulk write",
  );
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
  assert.deepEqual(
    plain.map((f) => [f.action, f.line, f.column]),
    [
      ["info", 1, 13],
      ["info", 2, 13],
    ],
  );
  assert.match(plain[0].message, /if it is a script include, the analyzer does not analyze what it does/);

  const known = new Set(["Cleanup", "Helper"]);
  const kb = analyze(script, { isScriptInclude: (name) => known.has(name) }).filter((f) => f.rule === "CALL-SCRIPT-INCLUDE");
  assert.deepEqual(
    kb.map((f) => [f.line, f.column]),
    [
      [1, 13],
      [3, 1],
    ],
  );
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
const decide = (findings, over, context = { protected: false }) => decidePrerun({ findings, rules: RULES, flags: flags(over), context });

test("policy: --write does not unlock tier X; --allow <RULE> does, one rule at a time", () => {
  const findings = analyze("var gr = new GlideRecord('incident'); gr.deleteMultiple(); gs.setProperty('a', 'b');");
  assert.equal(decide(findings, { write: true, reason: "x" }).decision, "block");
  assert.equal(decide(findings, { write: true, reason: "x", allow: ["WRITE-UNFILTERED-BULK:incident"] }).decision, "block");
  const all = decide(findings, { write: true, reason: "x", allow: ["WRITE-UNFILTERED-BULK:incident", "WRITE-PROPERTY"] });
  assert.equal(all.decision, "pass");
});

test("policy: --force never unlocks tier X", () => {
  const findings = analyze("eval(code);");
  const result = decide(findings, { force: true, write: true, reason: "x" });
  assert.equal(result.decision, "block");
  assert.deepEqual(result.forced, []);
});

test("policy: tier X (and W) on a protected instance is refused even with --allow and --force (R-23, OD-11)", () => {
  const findings = analyze("var r = new GlideRecord('sys_user_has_role'); r.insert();");
  const result = decide(
    findings,
    { write: true, force: true, allowProtected: true, reason: "x", allow: ["WRITE-SECURITY-TABLE:sys_user_has_role"] },
    { protected: true },
  );
  assert.equal(result.decision, "protected");
  assert.deepEqual(result.refused, ["WRITE-DML", "WRITE-SECURITY-TABLE"]);
  assert.equal(result.findings.find((f) => f.rule === "WRITE-SECURITY-TABLE").unlock, undefined);
});

test("policy: CALL-SCRIPT-INCLUDE alone does not block", () => {
  assert.equal(decide(analyze("new x_acme_app.Cleanup().run();"), {}).decision, "pass");
});

// ---------------------------------------------------------------------------------------
// Analyses that start on the first need (FIX-138)

/** The script judged with scopes that fail in `broken`, a function of an analysis; how often it was entered. */
function withFailure(script, broken, rule) {
  const source = createSource(script);
  const parsed = parseSource(source);
  assert.ok(parsed.ok, script);
  const scopes = analyzeScopes(parsed.program);
  let entered = 0;
  const inBroken = () => {
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = Infinity;
    const { stack } = new Error();
    Error.stackTraceLimit = limit;
    return stack.includes(`at ${broken} `);
  };
  const failing = new Proxy(scopes, {
    get(target, name) {
      if (inBroken()) {
        entered++;
        throw new TypeError(`${broken} failed`);
      }
      return target[name];
    },
  });
  const analysis = analyzeFailClosed(source, {}, () => ({
    engine: "x",
    target: { es: "es5" },
    parsed: true,
    findings: walk(parsed.program, [rule], { source, scopes: failing }).findings,
  }));
  return { analysis, entered };
}

for (const [analysis, rule, finds, script] of [
  ["globalAliases", dangerousRule, "EXEC-DYNAMIC-MEMBER", "var g = this;\ng['ev' + x]('1');"],
  ["traceEscapes", dangerousRule, "EXEC-DYNAMIC-MEMBER", "function f() { return this['ev' + x]('1', Object.extendsObject(T, {})); }\nf();"],
  // The namespace a script stores out of the walk's sight, asked for once the walk let a class word pass.
  ["namespaceObjectLike", neverRule, "WRITE-UPDATESET-LIFECYCLE", "var s = SNC;\nkgfixStore([s]);\nreturn kgfixLoad()[0].UpdateSetMover;"],
]) {
  test(`a failure of ${analysis}, which starts when a rule first needs it, still blocks the script`, () => {
    const { analysis: judged, entered } = withFailure(script, analysis, rule());
    assert.equal(entered, 1, "the analysis ran and failed");
    assert.equal(judged.parsed, false);
    assert.equal(judged.internalError.message, `TypeError: ${analysis} failed`);
    const internal = judged.findings.find((f) => f.rule === "ANALYZER-INTERNAL");
    assert.equal(internal.action, "block");
    // Without the failure the rule itself blocks the script.
    const source = createSource(script);
    const { program } = parseSource(source);
    assert.deepEqual(
      walk(program, [rule()], { source }).findings.map((f) => [f.rule, f.action]),
      [[finds, "block"]],
    );
  });
}

/** The script judged by `rule` on a tree whose parent map, which the rules build when they first go up from a node, fails. */
function withFailingParents(script, rule) {
  const source = createSource(script);
  const parsed = parseSource(source);
  assert.ok(parsed.ok, script);
  let entered = 0;
  const inParentMap = () => {
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = Infinity;
    const { stack } = new Error();
    Error.stackTraceLimit = limit;
    return stack.includes("at parentMap ");
  };
  const program = new Proxy(parsed.program, {
    get(target, name) {
      if (inParentMap()) {
        entered++;
        throw new TypeError("parentMap failed");
      }
      return target[name];
    },
  });
  const analysis = analyzeFailClosed(source, {}, () => ({
    engine: "x",
    target: { es: "es5" },
    parsed: true,
    findings: walk(program, [rule], { source }).findings,
  }));
  return { analysis, entered };
}

for (const [user, rule, finds, script] of [
  // A read method taken as a value, bound again: where its value goes is read up the tree.
  [
    "a taken method's uses",
    dataRule,
    "DATA-SECRET-FIELD",
    "var gr = new GlideRecord('x_acme_vault');\ngr.get('abc');\nvar f = gr.getValue;\nf = f.bind(gr, 'u_name');\nreturn f();",
  ],
  // A write after a load in one branch only: what runs between them is read up the tree.
  [
    "the writes to an unloaded record",
    correctnessRule,
    "CORR-UPDATE-UNLOADED",
    "var gr = new GlideRecord('incident');\nif (x) {\n  gr.get('abc');\n} else {\n  gr.initialize();\n}\ngr.update();",
  ],
]) {
  test(`a failure of the parent map, which ${user} build when first needed, still blocks the script (FIX-138)`, () => {
    const { analysis: judged, entered } = withFailingParents(script, rule());
    assert.equal(entered, 1, "the parent map was built and failed");
    assert.equal(judged.parsed, false);
    assert.equal(judged.internalError.message, "TypeError: parentMap failed");
    assert.equal(judged.findings.find((f) => f.rule === "ANALYZER-INTERNAL")?.action, "block");
    // Without the failure the rule reports the script.
    const source = createSource(script);
    const { program } = parseSource(source);
    assert.ok(
      walk(program, [rule()], { source }).findings.some((f) => f.rule === finds),
      finds,
    );
  });
}

test("the aliases of the global object are looked for wherever the script can hold one", () => {
  const dynamic = (script) => analyze(script).filter((f) => f.rule === "EXEC-DYNAMIC-MEMBER").length;
  for (const object of ["this", "global", "globalThis"]) assert.equal(dynamic(`var g = ${object};\ng[k]('1');`), 1, object);
  // A variable of the script with that name is not the global object; a word in a string or a comment is none either.
  assert.equal(dynamic("var global = {};\nvar g = global;\nreturn g[k];"), 0);
  assert.equal(dynamic("// this\nvar g = { a: 'this' };\nreturn g[k];"), 0);
});

test("B-035: a TableUtils drop is WRITE-SCHEMA (X) whose finding carries the table it drops, one finding per table; one the analyzer cannot resolve has none", () => {
  const schema = (script) =>
    analyze(script)
      .filter((f) => f.rule === "WRITE-SCHEMA")
      .map((f) => [f.line, f.table, f.message]);
  const effect = "permanently deletes the table and its data; no rollback context covers DDL";
  assert.deepEqual(schema("new TableUtils('x_acme_tmp').drop();"), [[1, "x_acme_tmp", `TableUtils.drop() on x_acme_tmp ${effect}.`]]);
  // Two tables on one line give two findings, and a table the analyzer cannot resolve a third, without a table.
  assert.deepEqual(schema("new TableUtils().drop(c ? 'x_acme_a' : 'x_acme_b'); new TableUtils(name).dropAndClean();"), [
    [1, "x_acme_a", `TableUtils.drop() on x_acme_a ${effect}.`],
    [1, "x_acme_b", `TableUtils.drop() on x_acme_b ${effect}.`],
    [
      1,
      undefined,
      "TableUtils.dropAndClean() on a table the analyzer cannot resolve permanently deletes the table and its data, and removes the references to it; no rollback context covers DDL.",
    ],
  ]);
  assert.deepEqual(schema("function mk() {\n  return make();\n}\nmk().dropTableAndExtensions('x_acme_tmp');"), [
    [
      4,
      "x_acme_tmp",
      "dropTableAndExtensions() is called on a value whose type the analyzer cannot determine, so it is treated as TableUtils.dropTableAndExtensions() on x_acme_tmp, which permanently deletes the table, every table that extends it and their data, and removes the references to them; no rollback context covers DDL.",
    ],
  ]);
  // A drop method the API page does not list fails closed by the prefix and names no table.
  assert.deepEqual(schema("new TableUtils('x_acme_tmp').dropColumn('u_note');"), [[1, undefined, `TableUtils.dropColumn() ${effect}.`]]);
  const [finding] = analyze("new TableUtils('x_acme_tmp').drop();").filter((f) => f.rule === "WRITE-SCHEMA");
  assert.deepEqual([finding.action, finding.resolve, finding.unlock], ["block", "approve", "--allow WRITE-SCHEMA:x_acme_tmp"]);
});

test("policy (B-035): a TableUtils drop needs --allow WRITE-SCHEMA:<table>, which --write and --force do not give, and a protected instance refuses it whatever the flags", () => {
  const findings = analyze("var t = 'x_acme_tmp';\nnew TableUtils(t).dropTableAndExtensions(t);");
  assert.equal(decide(findings, {}).decision, "block");
  assert.equal(decide(findings, { write: true, force: true, reason: "x" }).decision, "block");
  assert.equal(decide(findings, { allow: ["WRITE-SCHEMA"] }).decision, "block", "the bare rule approves no known table");
  assert.equal(decide(findings, { allow: ["WRITE-SCHEMA:x_acme_other"] }).decision, "block");
  assert.equal(decide(findings, { allow: ["WRITE-SCHEMA:x_acme_tmp"] }).decision, "pass");
  const refused = decide(findings, { write: true, force: true, allowProtected: true, reason: "x", allow: ["WRITE-SCHEMA:x_acme_tmp"] }, { protected: true });
  assert.deepEqual([refused.decision, refused.refused], ["protected", ["WRITE-SCHEMA"]]);
  assert.deepEqual(
    refused.findings.filter((f) => f.rule === "WRITE-SCHEMA").map((f) => [f.resolve, f.unlock, f.table]),
    [["none", undefined, "x_acme_tmp"]],
  );
});
