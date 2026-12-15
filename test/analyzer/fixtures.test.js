// Analyzer quality gates (reviews/07 §10.1, §10.4; SAN-21).
//
// 1. Rule fixtures: every folder test/analyzer/fixtures/<RULE>/ holds `pos-*.js` and
//    `neg-*.js` (or `pos.js`/`neg.js`) scripts with inline expectations, run through the
//    whole analyzer:
//      // expect: RULE@+1 [RULE@+N …]   findings on the line N below this comment
//      // expect-none                   the folder's rule does not fire
//      // target: es5|es2021 global|scoped  the target ES level and scope (header)
//      // options: rollback raw frame write   analyzer options (header); frame: inside a story frame
//                                           (B-967); write: a run in write mode (FIX-123)
//    The rules compared are the folder's rule plus every rule named in an expectation.
// 2. Negative corpus (test/support/analyzer-corpus.mjs): no block of any kind, on a normal or
//    a protected instance, and at most 1 warning per 200 lines.
import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeScript } from "../../build/analyzer/index.js";
import { RULE_CATALOG, judgeScript } from "../../build/analyzer/verdict.js";
import { WRITE_TIER_RULES } from "../../build/analyzer/rules/write.js";
import { DANGEROUS_RULES } from "../../build/analyzer/rules/dangerous.js";
import { DATA_RULES } from "../../build/analyzer/rules/data.js";
import { QUERY_SCRIPT_RULES } from "../../build/analyzer/rules/query-script.js";
import { fixtureFolders, fixtureFiles, negativeCorpus, readFixture } from "../support/analyzer-corpus.mjs";

const folders = fixtureFolders();

test("every write-tier and dangerous rule has a fixture folder, and every folder names a known rule", () => {
  const missing = [...WRITE_TIER_RULES, ...DANGEROUS_RULES, ...QUERY_SCRIPT_RULES, ...DATA_RULES].map((r) => r.id).filter((id) => !folders.includes(id));
  assert.deepEqual(missing, []);
  assert.deepEqual(
    folders.filter((name) => !RULE_CATALOG.has(name)),
    [],
  );
});

for (const rule of folders) {
  const files = fixtureFiles(rule);

  test(`${rule}: has positive and negative fixtures`, () => {
    assert.ok(
      files.some((f) => f.startsWith("pos-") || f === "pos.js"),
      `no pos fixture for ${rule}`,
    );
    assert.ok(
      files.some((f) => f.startsWith("neg-") || f === "neg.js"),
      `no neg fixture for ${rule}`,
    );
  });

  for (const file of files) {
    test(`fixture ${rule}/${file}`, () => {
      const { text, expected, options, none } = readFixture(rule, file);
      assert.ok(none || expected.length > 0, "a fixture needs `// expect:` or `// expect-none`");
      assert.ok(!(none && expected.some((e) => e.startsWith(`${rule}@`))), "`// expect-none` and an expectation of the folder's rule");
      const analysis = analyzeScript(text, options);
      assert.ok(analysis.parsed, "the fixture must parse");
      const compared = new Set([rule, ...expected.map((e) => e.split("@")[0])]);
      const actual = analysis.findings.filter((f) => compared.has(f.rule)).map((f) => `${f.rule}@${f.line}`);
      assert.deepEqual([...actual].sort(), [...expected].sort());
    });
  }
}

const flags = { write: false, allow: [], force: false, allowProtected: false };
const corpus = negativeCorpus();

test("the negative corpus has ai-4-snow's own scripts, the SKILL.md examples and the typical agent queries", () => {
  const kinds = new Set(corpus.map((s) => s.name.split("/")[0]));
  assert.deepEqual([...kinds].sort(), ["agent", "own", "skill"]);
  assert.ok(corpus.filter((s) => s.name.startsWith("agent/")).length >= 10);
});

for (const { name, text } of corpus) {
  test(`negative corpus ${name}: no block, normal or protected`, () => {
    for (const isProtected of [false, true]) {
      const verdict = judgeScript(text, { flags, context: { protected: isProtected }, includeInfo: true, all: true });
      const blocks = verdict.findings.filter((f) => f.action === "block").map((f) => `${f.rule}@${f.line}: ${f.message}`);
      assert.deepEqual(blocks, [], `protected: ${isProtected}`);
      if (!isProtected) assert.ok(["pass", "warn"].includes(verdict.decision), verdict.decision);
    }
  });
}

test("the negative corpus has at most 1 warning per 200 lines", (t) => {
  let lines = 0;
  let warnings = 0;
  for (const { text } of corpus) {
    lines += text.split("\n").length;
    const verdict = judgeScript(text, { flags, context: { protected: false }, all: true });
    for (const f of verdict.findings) if (f.action === "warn") warnings += f.lines?.length ?? 1;
  }
  t.diagnostic(`${warnings} warning(s) in ${lines} lines of ${corpus.length} scripts`);
  assert.ok(warnings * 200 <= lines, `${warnings} warnings in ${lines} lines`);
});
