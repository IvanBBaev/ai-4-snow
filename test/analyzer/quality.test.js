// Correctness and performance rules (SAN-13, SAN-14, ARCH-19): the parts that use the
// knowledge build of the instance (kb-mini plus a script include, through the real access
// layer), the negative corpus with that knowledge, and the policy escalations end to end.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSource, parseSource } from "../../build/analyzer/index.js";
import { perfRule } from "../../build/analyzer/rules/perf.js";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { walk } from "../../build/analyzer/walk.js";
import { openSchema } from "../../build/knowledge/schema.js";
import { writeKnowledge } from "../../build/knowledge/store.js";
import { KB_FIXTURES, negativeCorpus } from "../support/analyzer-corpus.mjs";
import { plausible } from "../support/knowledge.mjs";
import { closeBeforeCleanup, tempDir } from "../support/tmp.mjs";

/** kb-mini, optionally with script includes, as the CLI hands a build to the analyzer. */
function miniKnowledge(scriptIncludes) {
  const home = tempDir("ai4snow-quality-kb-");
  const extracted = JSON.parse(readFileSync(new URL("extracted.json", KB_FIXTURES), "utf8"));
  if (scriptIncludes)
    extracted.datasets.script_includes = scriptIncludes.map((api, i) => [
      String(i).padStart(32, "0"),
      api,
      "1",
      "0",
      "public",
      "global",
      api.split(".").pop(),
      "",
    ]);
  const meta = writeKnowledge("mini", "example.service-now.com", plausible(extracted), 1, home);
  const schema = openSchema("mini", home);
  closeBeforeCleanup(() => schema.close());
  return { schema, build: meta.buildId };
}

let knowledge;
let withoutIncludes;
before(() => {
  knowledge = miniKnowledge(["global.CleanupUtil"]);
  withoutIncludes = miniKnowledge();
});

const flags = (extra = {}) => ({ write: false, allow: [], force: false, allowProtected: false, ...extra });
const judge = (script, extra = {}, context = { protected: false }, kb) =>
  judgeScript(script, { flags: flags(extra), context, includeInfo: true, all: true, ...(kb ? { knowledge: kb } : {}) });
const actionOf = (verdict, rule) => verdict.findings.find((f) => f.rule === rule)?.action;
/** The findings whose rule starts with `prefix`, as RULE@line:action, sorted. */
const found = (verdict, prefix) =>
  verdict.findings
    .filter((f) => f.rule.startsWith(prefix))
    .map((f) => `${f.rule}@${f.line}:${f.action}`)
    .sort();

test("CORR-DOTWALK-UNKNOWN: with knowledge, a dot-walk through a field that is not a reference blocks", () => {
  const script = [
    "var gr = new GlideRecord('incident');",
    "if (!gr.get(A4S.params.id)) return null;",
    "var a = gr.short_description.name;", // 3: short_description is a string
    "var b = gr.caller_id.manager.name.toString();", // 4: references all the way
    "var c = gr.u_missing.name;", // 5: no such field: KB-UNKNOWN-FIELD's, not this rule's
    "var d = gr.short_description.getDisplayValue();", // 6: an element method
    "return [String(a), b, String(c), d];",
  ].join("\n");
  assert.deepEqual(found(judge(script, {}, undefined, knowledge), "CORR-DOTWALK"), ["CORR-DOTWALK-UNKNOWN@3:block"]);
  assert.deepEqual(found(judge(script), "CORR-DOTWALK"), []);
  assert.deepEqual(found(judge(script, {}, undefined, { ...knowledge, stale: "older than 30 days" }), "CORR-DOTWALK"), []);
});

test("CORR-UNDEFINED-VAR: with the knowledge's script includes, an unknown capitalised name is reported too", () => {
  const script = "var a = new CleanupUtil();\nvar b = new MissingUtil();\nreturn [a.run(), b.run()];";
  assert.deepEqual(found(judge(script), "CORR-"), []);
  assert.deepEqual(found(judge(script, {}, undefined, knowledge), "CORR-"), ["CORR-UNDEFINED-VAR@2:warn"]);
  // A build without script includes, or a stale one, cannot tell: no finding.
  assert.deepEqual(found(judge(script, {}, undefined, withoutIncludes), "CORR-"), []);
  assert.deepEqual(found(judge(script, {}, undefined, { ...knowledge, stale: "older than 30 days" }), "CORR-"), []);
});

test("PERF rules use the knowledge's table hierarchy: a child of task is a large table", () => {
  const script =
    "var gr = new GlideRecord('incident');\ngr.addQuery('category', 'network');\ngr.orderBy('category');\ngr.setLimit(10);\ngr.query();\nreturn gr.getRowCount();";
  assert.deepEqual(found(judge(script), "PERF-"), ["PERF-GETROWCOUNT@6:warn"]);
  const verdict = judge(script, {}, undefined, knowledge);
  assert.deepEqual(found(verdict, "PERF-"), ["PERF-GETROWCOUNT@6:warn", "PERF-HOT-TABLE-SCAN@5:warn"]);
  assert.match(verdict.findings.find((f) => f.rule === "PERF-GETROWCOUNT").message, /a large table/);
});

test("PERF-GETROWCOUNT is only info on a table the row counts say is small", () => {
  const source = createSource("var gr = new GlideRecord('u_small');\ngr.query();\nreturn gr.getRowCount();");
  const parsed = parseSource(source);
  const findings = walk(parsed.program, [perfRule({ rowCount: () => 40 })], { source }).findings;
  assert.deepEqual(
    findings.map((f) => `${f.rule}:${f.action}`),
    ["PERF-GETROWCOUNT:info"],
  );
});

test("the negative corpus has no CORR/PERF block or warning with knowledge, normal or protected", () => {
  for (const { name, text } of negativeCorpus()) {
    for (const isProtected of [false, true]) {
      const verdict = judge(text, isProtected ? { allowProtected: true, reason: "r" } : {}, { protected: isProtected }, knowledge);
      const hits = verdict.findings.filter((f) => /^(CORR|PERF)-/.test(f.rule) && f.action !== "info");
      assert.deepEqual(
        hits.map((f) => `${f.rule}@${f.line}: ${f.message}`),
        [],
        `${name}, protected: ${isProtected}`,
      );
    }
  }
});

test("an unbounded sys_audit query is refused without --allow-heavy; --force and a comment do not lift it", () => {
  const script = [
    "// ai4snow-disable-file PERF-HUGE-TABLE -- tiny table here",
    "var gr = new GlideRecord('sys_audit');",
    "gr.addQuery('fieldname', 'state');",
    "gr.setLimit(10);",
    "gr.query();",
    "var out = [];",
    "while (gr.next()) out.push(gr.getValue('newvalue'));",
    "return out;",
  ].join("\n");
  for (const extra of [{}, { force: true }]) {
    const verdict = judge(script, extra);
    assert.equal(verdict.decision, "block");
    const huge = verdict.findings.find((f) => f.rule === "PERF-HUGE-TABLE");
    assert.deepEqual([huge.action, huge.resolve, huge.line, huge.unlock], ["block", "fix", 5, "--allow-heavy"]);
    assert.match(huge.fix, /sys_created_on/);
    assert.equal(verdict.next, "Fix the 1 finding(s) with resolve=fix and run again.");
  }
  assert.equal(actionOf(judge(script), "META-SUPPRESS-IGNORED"), "warn");
  const allowed = judge(script, { allowHeavy: true });
  assert.deepEqual([allowed.decision, actionOf(allowed, "PERF-HUGE-TABLE")], ["warn", "warn"]);
  const windowed = judge(script.replace("'fieldname', 'state'", "'sys_created_on', '>=', gs.hoursAgoStart(1)"));
  assert.equal(actionOf(windowed, "PERF-HUGE-TABLE"), undefined);
});

test("escalations: PERF warnings block on a protected instance; runtime-failure CORR blocks a writing script", () => {
  const unbounded =
    "var gr = new GlideRecord('incident');\ngr.addQuery('active', true);\ngr.query();\nvar n = [];\nwhile (gr.next()) n.push(gr.getValue('number'));\nreturn n;";
  assert.equal(actionOf(judge(unbounded), "PERF-UNBOUNDED-QUERY"), "warn");
  assert.equal(actionOf(judge(unbounded, { allowProtected: true, reason: "r" }, { protected: true }), "PERF-UNBOUNDED-QUERY"), "block");

  const read = "var gr = new GlideRecord('incident');\nif (gr.get(A4S.params.id)) gs.info(helper(gr));\nreturn 1;";
  assert.equal(actionOf(judge(read), "CORR-UNDEFINED-VAR"), "warn");
  const write = read.replace("gs.info(helper(gr))", "{ gr.setValue('state', helper(gr)); gr.update(); }");
  const verdict = judge(write, { write: true, reason: "r" });
  assert.deepEqual([verdict.decision, actionOf(verdict, "CORR-UNDEFINED-VAR")], ["block", "block"]);
});
