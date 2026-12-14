// Correctness and performance rules (SAN-13, SAN-14, ARCH-19): the parts that use the
// knowledge build of the instance (kb-mini plus a script include, through the real access
// layer), the negative corpus with that knowledge, and the policy escalations end to end; and
// the rules' robustness (FIX-026): long names, deep chains, one finding per occurrence.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createSource, parseSource } from "../../build/analyzer/index.js";
import { editDistance } from "../../build/analyzer/rules/correctness.js";
import { perfRule } from "../../build/analyzer/rules/perf.js";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { walk } from "../../build/analyzer/walk.js";
import { openSchema } from "../../build/knowledge/schema.js";
import { writeKnowledge } from "../../build/knowledge/store.js";
import { KB_FIXTURES, negativeCorpus } from "../support/analyzer-corpus.mjs";
import { plausible } from "../support/knowledge.mjs";
import { assertSchema } from "../support/schema.mjs";
import { budgetMs } from "../support/timing.mjs";
import { closeBeforeCleanup, tempDir } from "../support/tmp.mjs";

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "build", "bin.js");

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
  // The instance has the classes the negative corpus uses.
  knowledge = miniKnowledge(["global.CleanupUtil", "global.ChangeRequest", "global.CIUtils", "global.Helper"]);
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

test("CORR-UNDEFINED-VAR: a class named like its variable is not a typo of it; a misspelt variable still is (FIX-007)", () => {
  const idioms =
    "var gr = new GlideRecord('change_request');\nif (!gr.get(A4S.params.id)) return null;\nvar changeRequest = new ChangeRequest(gr);\nvar ciUtils = new CIUtils();\nvar helper = new Helper();\nreturn [changeRequest, ciUtils, helper].length;";
  assert.deepEqual(found(judge(idioms), "CORR-UNDEFINED-VAR"), []);
  assert.deepEqual(found(judge(idioms, {}, undefined, knowledge), "CORR-UNDEFINED-VAR"), []);
  // An instance without the three classes: each is an unknown name, a warning, not a typo.
  assert.deepEqual(found(judge(idioms, {}, undefined, miniKnowledge(["global.CleanupUtil"])), "CORR-UNDEFINED-VAR"), [
    "CORR-UNDEFINED-VAR@3:warn",
    "CORR-UNDEFINED-VAR@4:warn",
    "CORR-UNDEFINED-VAR@5:warn",
  ]);
  // A misspelt variable is still the typo that blocks: a letter dropped, a case slip, a capital on a
  // count, a capitalised misspelling, a case slip of a capitalised name the script declares (beside a
  // variable named like it too).
  for (const [script, declared] of [
    ["var changeRequest = 1;\nreturn changeRequst;", "changeRequest"],
    ["var sysId = 'abc';\nreturn sysID;", "sysId"],
    ["var count = 0;\nCount++;\nreturn count;", "count"],
    ["var changeRequest = 1;\nreturn ChangeRequst;", "changeRequest"],
    ["var Kg = 1;\nreturn KG;", "Kg"],
    ["function KgFix() {}\nreturn new KGFix();", "KgFix"],
    ["function KgFix() {}\nvar kgfix = new KgFix();\nreturn new KGFix();", "KgFix"],
    ["var KGX = 5;\nvar kgx = 1;\nreturn Kgx;", "kgx"],
  ]) {
    const finding = judge(script).findings.find((f) => f.rule === "CORR-UNDEFINED-VAR");
    assert.deepEqual([finding?.action, finding?.suggestions], ["block", [declared]], script);
  }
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

// --- Robustness (FIX-026: the retroactive review of B-612, findings 5, 6, 7 and 10) ----------

test("names longer than 64 characters are never a typo: two 24 000-character names are judged at once, in bounded memory", () => {
  const name = (length, last) => `v${"a".repeat(length - 2)}${last}`;
  const script = (length) => `var ${name(length, "a")} = 1;\nreturn ${name(length, "b")};`;
  // A full distance matrix of these names exhausted any heap: the process died without its JSON.
  const child = spawnSync(process.execPath, ["--max-old-space-size=64", bin, "check", "-"], {
    input: script(24_000),
    encoding: "utf8",
    env: { PATH: process.env.PATH, AI4SNOW_HOME: tempDir("ai4snow-quality-cli-") },
  });
  assert.equal(child.status, 0, child.stderr.slice(0, 500));
  const doc = JSON.parse(child.stdout);
  assertSchema(doc, 0);
  assert.deepEqual(
    doc.analysis.findings.map((f) => `${f.rule}:${f.action}`),
    ["CORR-UNDEFINED-VAR:warn"],
  );
  const started = performance.now();
  assert.equal(judge(script(24_000)).decision, "warn");
  assert.ok(performance.now() - started < budgetMs(1000), `${Math.round(performance.now() - started)} ms`);
  // Up to 64 characters a near name is still the typo that blocks.
  assert.equal(actionOf(judge(script(64)), "CORR-UNDEFINED-VAR"), "block");
  assert.equal(actionOf(judge(script(65)), "CORR-UNDEFINED-VAR"), "warn");
});

test("the did-you-mean distance equals the full optimal-string-alignment distance within its cap", () => {
  const full = (a, b) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
    for (let i = 1; i <= a.length; i++)
      for (let j = 1; j <= b.length; j++) {
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    return d[a.length][b.length];
  };
  let seed = 7;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const word = () => Array.from({ length: random(9) }, () => "abc"[random(3)]).join("");
  for (let n = 0; n < 4000; n++) {
    const [a, b, max] = [word(), word(), n % 4];
    assert.equal(editDistance(a, b, max), Math.min(full(a, b), max + 1), `${a} ${b} ${max}`);
  }
});

test("a chain of thousands of variables is judged, not a stack overflow, and a write at its end still blocks", () => {
  const chain = Array.from({ length: 3000 }, (_, i) => `var a${i + 1} = a${i};`).join("\n");
  const verdict = judge(`var a0 = new GlideRecord('incident');\n${chain}\na3000.addQuery('active', true);\na3000.deleteMultiple();\nreturn 1;`);
  assert.deepEqual([verdict.decision, actionOf(verdict, "ANALYZER-INTERNAL"), actionOf(verdict, "WRITE-BULK")], ["block", undefined, "block"]);
});

test("an alias chain too long to follow still blocks a change of the print path", () => {
  const chain = Array.from({ length: 3000 }, (_, i) => `var a${i + 1} = a${i};`).join("\n");
  const verdict = judge(`var a0 = JSON;\n${chain}\nObject.defineProperty(a3000, 'stringify', { value: function () { return ''; } });\nreturn 1;`);
  assert.deepEqual([verdict.decision, actionOf(verdict, "ANALYZER-INTERNAL"), actionOf(verdict, "META-WRAPPER-INTERNAL")], ["block", undefined, "block"]);
});

test("an alias chain from the define function still blocks a change of the print path", () => {
  const chain = Array.from({ length: 3000 }, (_, i) => `var o${i + 1} = o${i};`).join("\n");
  const verdict = judge(`var o0 = Object;\n${chain}\no3000.defineProperty(JSON, 'stringify', { value: function () { return ''; } });\nreturn 1;`);
  assert.deepEqual([verdict.decision, actionOf(verdict, "ANALYZER-INTERNAL"), actionOf(verdict, "META-WRAPPER-INTERNAL")], ["block", undefined, "block"]);
});

test("a block is never hidden by an earlier finding of its rule on the same line", () => {
  const loops = judge("var n = 0; for (var i = 0; i < 200000; i++) { n++; } while (true) { n++; } return n;");
  assert.deepEqual(found(loops, "PERF-LONG-LOOP"), ["PERF-LONG-LOOP@1:block", "PERF-LONG-LOOP@1:warn"]);
  assert.equal(loops.decision, "block");
  const names = judge("var total = 0; total = helper(totl); return total;");
  assert.deepEqual(found(names, "CORR-UNDEFINED-VAR"), ["CORR-UNDEFINED-VAR@1:block", "CORR-UNDEFINED-VAR@1:warn"]);
  assert.deepEqual([names.decision, names.findings[0].suggestions], ["block", ["total"]]);
});

test("CORR-STRICT-EQ-ELEMENT's fix reads the element's own field", () => {
  const fixOf = (condition) =>
    judge(`var gr = new GlideRecord('incident');\ngr.setLimit(1);\ngr.query();\nif (gr.next() && ${condition}) return 'yes';\nreturn 'no';`).findings.find(
      (f) => f.rule === "CORR-STRICT-EQ-ELEMENT",
    )?.fix;
  assert.equal(fixOf("gr.getElement('state') === '6'"), "Compare the value: gr.getValue('state') === …");
  assert.equal(fixOf("gr.getElement('caller_id.manager') !== ''"), "Compare the value: gr.getValue('caller_id.manager') !== …");
  assert.equal(fixOf("gr['state'] === '6'"), "Compare the value: gr.getValue('state') === …");
  assert.equal(fixOf("gr.caller_id.manager === ''"), "Compare the value: gr.getValue('caller_id.manager') === …");
});
