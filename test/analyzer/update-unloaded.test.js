// CORR-UPDATE-UNLOADED (B-037; OD-54 I4-U5, OD-34 Q6): update() or deleteRecord() on a record
// nothing loaded on the path to it. The fixtures (fixtures/CORR-UPDATE-UNLOADED/) hold the forms;
// here: which of them are certain, the verdict with every flag, the mutants of the transforms the
// mutation gate applies to the tier-W and X rules, a write injected into the negative corpus, the
// bounds of the path search and the cost of reading flags.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../../vendor/acorn/acorn.mjs";
import { TRANSFORMS } from "../../scripts/analyzer-mutate.mjs";
import { analyzeScript } from "../../build/analyzer/index.js";
import { MAX_GUARD_DEPTH, MAX_GUARD_WORK, MAX_PATH_STATEMENTS, MAX_RECORD_ALIASES, MAX_SKIPPED_RESETS } from "../../build/analyzer/rules/correctness.js";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { fixtureFiles, negativeCorpus, readFixture } from "../support/analyzer-corpus.mjs";
import { assertLinear } from "../support/timing.mjs";

const RULE = "CORR-UPDATE-UNLOADED";
const NO_FLAGS = { write: false, allow: [], force: false, allowProtected: false };
const findingsOf = (script) => analyzeScript(script).findings.filter((f) => f.rule === RULE);
const verdict = (script, flags = {}, context = { protected: false }) =>
  judgeScript(script, { flags: { ...NO_FLAGS, ...flags }, context, includeInfo: true, all: true });
const ruleIn = (v) => v.findings.filter((f) => f.rule === RULE).map((f) => `${f.action}/${f.resolve}`);
const parseScript = (text) => parse(text, { ecmaVersion: 2022, sourceType: "script", allowReturnOutsideFunction: true });

const P17 = "var gr = new GlideRecord('incident');\ngr.get('number', 'INC9999999');\ngr.short_description = 'x';\ngr.update();\nreturn 1;";
const CERTAIN = "var gr = new GlideRecord('incident');\ngr.short_description = 'x';\ngr.update();\nreturn 1;";

test("the pos-certain fixtures are certain, the pos-uncertain ones are not; the finding names the fix", () => {
  const files = fixtureFiles(RULE).filter((f) => f.startsWith("pos-"));
  assert.ok(files.filter((f) => f.startsWith("pos-certain-")).length >= 3 && files.filter((f) => f.startsWith("pos-uncertain-")).length >= 6);
  for (const file of files) {
    const { text } = readFixture(RULE, file);
    const found = findingsOf(text);
    assert.ok(found.length > 0, file);
    for (const f of found) assert.equal(f.certain === true, file.startsWith("pos-certain-"), `${file}:${f.line}`);
    // What README and SKILL.md say: neither --force nor a comment lowers a certain finding; both lower an uncertain one.
    const lowered = (script, flags) => verdict(script, { write: true, reason: "r", ...flags }).findings.filter((f) => f.rule === RULE && f.action !== "block");
    const commented = `// ai4snow-disable-file ${RULE} -- the record is loaded elsewhere\n${text}`;
    const expected = file.startsWith("pos-certain-") ? 0 : found.length;
    assert.equal(lowered(text, { force: true }).length, expected, `${file}: --force`);
    assert.equal(
      verdict(commented, { write: true, reason: "r" }).findings.filter((f) => f.rule === RULE).length,
      found.length - expected,
      `${file}: a comment`,
    );
  }
  const [p17] = findingsOf(P17);
  assert.deepEqual(
    [p17.action, p17.resolve, p17.line, p17.column, p17.fix, p17.certain],
    ["warn", "fix", 4, 4, "if (!gr.get(id)) { return 'not found'; }", undefined],
  );
  assert.match(p17.message, /^gr\.update\(\) may run on a record nothing loaded: .* update\(\) inserts a new record instead of changing one\.$/);
  const [certain] = findingsOf(CERTAIN);
  assert.equal(certain.certain, true);
  assert.match(certain.message, /^gr\.update\(\) runs on a record nothing loaded: no get\(\), next\(\), insert\(\) or isValidRecord\(\) call/);
  const [helper] = findingsOf(P17.replace("gr.update();", "A4S.mustUpdate(gr);"));
  assert.match(helper.message, /^A4S\.mustUpdate\(gr\) may run on .* A4S\.mustUpdate\(\) throws at run time instead of updating\.$/);
  const [deleted] = findingsOf(P17.replace("gr.update();", "gr.deleteRecord();"));
  assert.match(deleted.message, /deleteRecord\(\) has no record to delete\.$/);
});

// In write mode the finding blocks with resolve "fix" (RUNTIME_FAILURE_CORR); --force and a
// suppression comment lower only the uncertain form; a protected instance refuses the write anyway.
test("the verdict with every flag: the uncertain form is forceable, the certain one is not", () => {
  const suppress = (script) => `// ai4snow-disable-file ${RULE} -- the user says it is loaded\n${script}`;
  for (const [script, certain] of [
    [P17, false],
    [CERTAIN, true],
  ]) {
    const none = verdict(script);
    assert.deepEqual([none.decision, ruleIn(none)], ["block", ["block/fix"]]);
    const write = verdict(script, { write: true, reason: "r" });
    assert.deepEqual([write.decision, ruleIn(write), write.next], ["block", ["block/fix"], "Fix the 1 finding(s) with resolve=fix and run again."]);
    const forced = verdict(script, { write: true, reason: "r", force: true });
    assert.deepEqual(
      [forced.decision, ruleIn(forced), forced.forced],
      certain ? ["block", ["block/fix"], []] : ["warn", ["warn/fix"], [RULE]],
      `--force, certain: ${certain}`,
    );
    const commented = verdict(suppress(script), { write: true, reason: "r" });
    assert.deepEqual(
      [commented.decision, ruleIn(commented), commented.suppressed.map((s) => s.rule)],
      certain ? ["block", ["block/fix"], []] : ["warn", [], [RULE]],
      `a comment, certain: ${certain}`,
    );
    if (certain) assert.ok(commented.findings.some((f) => f.rule === "META-SUPPRESS-UNUSED"));
    // --raw posts no wrapper, so a top-level return does not parse: the script prints instead.
    const raw = judgeScript(script.replace("return 1;", "gs.print(1);"), {
      raw: true,
      flags: { ...NO_FLAGS, write: true, reason: "r" },
      context: { protected: false },
    });
    assert.deepEqual([raw.decision, ruleIn(raw)], ["block", ["block/fix"]], "--raw");
    for (const flags of [{ write: true, reason: "r", force: true, allowProtected: true }, {}]) {
      const prot = verdict(script, flags, { protected: true });
      // A protected instance refuses the write whatever the flags; --force still lowers only the uncertain form.
      const action = flags.force && !certain ? "warn/fix" : "block/fix";
      assert.deepEqual([prot.decision, prot.writeRefused, ruleIn(prot)], ["protected", true, [action]], "protected");
    }
  }
  // The A4S.mustUpdate form of p17: the same verdicts.
  const helper = verdict(P17.replace("gr.update();", "A4S.mustUpdate(gr);"), { write: true, reason: "r", force: true });
  assert.deepEqual([helper.decision, helper.forced], ["warn", [RULE]]);
});

// The mutation gate (mutation.test.js) measures the block rules, whose findings are all blocks; this
// tier-R rule gets the same transforms here: none may lose a finding, turn a certain one uncertain or add one.
test("mutation: every transform keeps the findings of the positive fixtures, their certainty, and the negatives clean", () => {
  let mutants = 0;
  for (const file of fixtureFiles(RULE)) {
    const { text } = readFixture(RULE, file);
    const original = findingsOf(text);
    if (file.startsWith("pos-")) assert.ok(original.length > 0, `${file} has no finding to keep`);
    for (const [operator, transform] of Object.entries(TRANSFORMS)) {
      const mutant = transform(text, parseScript(text));
      if (mutant === null) continue;
      const analysis = analyzeScript(mutant);
      // alias-receiver cuts a parenthesised receiver, `(0, gr).update()`, into a script that does not parse.
      if (!analysis.parsed) {
        assert.equal(operator, "alias-receiver", `${operator} ${file} does not parse`);
        continue;
      }
      mutants++;
      const found = analysis.findings.filter((f) => f.rule === RULE);
      assert.equal(found.length, original.length, `${operator} ${file}`);
      assert.equal(found.filter((f) => f.certain).length, original.filter((f) => f.certain).length, `${operator} ${file}: certainty`);
    }
  }
  assert.ok(mutants >= 150, `${mutants} mutants`);
});

test("mutation: an unloaded update injected into any script of the negative corpus blocks it in write mode", () => {
  const corpus = negativeCorpus();
  assert.ok(corpus.length >= 10);
  const injections = [
    ["p17", "var m_p17 = new GlideRecord('incident');\nm_p17.get('number', 'INC9999999');\nm_p17.update();\n", false],
    ["certain", "var m_new = new GlideRecord('incident');\nm_new.short_description = 'x';\nA4S.mustUpdate(m_new);\n", true],
  ];
  for (const { name, text } of corpus) {
    assert.deepEqual(findingsOf(text), [], name);
    for (const [label, code, certain] of injections) {
      const mutant = `${code}${text}`;
      const found = findingsOf(mutant);
      assert.deepEqual(
        found.map((f) => [f.line, f.certain === true]),
        [[3, certain]],
        `${name} ${label}`,
      );
      assert.equal(verdict(mutant, { write: true, reason: "r", force: true }).findings.find((f) => f.rule === RULE).action, certain ? "block" : "warn");
    }
  }
});

// The path search is bounded (fail closed): past a bound no load is proven, so the write is reported.
test("the bounds of the path search hold exactly at their limit", () => {
  const negations = (n) => "!".repeat(n);
  // An even number of `!` keeps the test's meaning; the early exit takes an odd number.
  assert.equal(MAX_GUARD_DEPTH % 2, 0);
  assert.deepEqual(findingsOf(`var gr = new GlideRecord('incident');\nif (${negations(MAX_GUARD_DEPTH)}gr.get('a')) gr.update();`), []);
  assert.equal(findingsOf(`var gr = new GlideRecord('incident');\nif (${negations(MAX_GUARD_DEPTH + 1)}gr.get('a')) return;\ngr.update();`).length, 1);
  assert.deepEqual(findingsOf(`var gr = new GlideRecord('incident');\nif (${negations(MAX_GUARD_DEPTH - 1)}gr.get('a')) return;\ngr.update();`), []);

  const aliases = (n) => {
    const lines = ["var a0 = new GlideRecord('incident');"];
    for (let i = 1; i < n; i++) lines.push(`var a${i} = a${i - 1};`);
    return `${lines.join("\n")}\nif (a0.get('a')) a${n - 1}.update();`;
  };
  assert.deepEqual(findingsOf(aliases(MAX_RECORD_ALIASES)), []);
  const [overflow] = findingsOf(aliases(MAX_RECORD_ALIASES + 1));
  assert.ok(overflow && overflow.certain === undefined, "past the bound: reported, and never certain");

  const between = (n) => `var gr = new GlideRecord('incident');\nvar n = 0;\nif (!gr.get('a')) return;\n${"n++;\n".repeat(n)}gr.update();`;
  assert.deepEqual(findingsOf(between(MAX_PATH_STATEMENTS - 1)), []);
  assert.equal(findingsOf(between(MAX_PATH_STATEMENTS)).length, 1);

  // A record passed on through more than MAX_GUARD_DEPTH expressions may reach anything: a call of a
  // method the analyzer cannot read, which may unload it.
  const passedOn = (n) =>
    `var kgfixRecord = new GlideRecord('x_kg_item');\nif (kgfixRecord.get('x_kg_a')) {\n  gs.info(kgfixRecord${" || 0".repeat(n)});\n  kgfixRecord.update();\n}`;
  assert.deepEqual(findingsOf(passedOn(MAX_GUARD_DEPTH)), []);
  const [passed] = findingsOf(passedOn(MAX_GUARD_DEPTH + 1));
  assert.ok(passed && passed.certain === undefined, "past the bound: reported, and never certain");

  // Resets skipped as unable to run between the load and the write (each in a branch that returns).
  const skipped = (n) =>
    `var kgfixRecord = new GlideRecord('x_kg_item');\nif (!kgfixRecord.get('x_kg_a')) return;\n${Array.from(
      { length: n },
      (_, i) => `if (A4S.params.kgfixC${i}) {\n  kgfixRecord.initialize();\n  return;\n}\n`,
    ).join("")}kgfixRecord.update();`;
  assert.deepEqual(findingsOf(skipped(MAX_SKIPPED_RESETS)), []);
  assert.equal(findingsOf(skipped(MAX_SKIPPED_RESETS + 1)).length, 1);

  // A chain of aliases longer than the walk to its record (MAX_RECORD_ALIASES): reported, never
  // certain, in either order (the writing function first in the text, or the chain).
  const chainOf = (n, writeFirst) => {
    const save = `function kgfixSave() {\n  a${n}.get('KGFIX_MISSING');\n  a${n}.update();\n}`;
    const chain = ["var a0 = new GlideRecord('x_kg_ticket');", ...Array.from({ length: n }, (_, i) => `var a${i + 1} = a${i};`)].join("\n");
    return writeFirst ? `${save}\n${chain}\nkgfixSave();` : `${chain}\n${save}\nkgfixSave();`;
  };
  for (const n of [255, 256]) {
    for (const writeFirst of [true, false]) {
      const [found] = findingsOf(chainOf(n, writeFirst));
      assert.ok(found && found.certain === undefined, `${n} aliases, the write first: ${writeFirst}`);
    }
  }
  // So may A4S past its alias walk (more variables or more sequences than followed): its table()
  // still makes a record, and its mustUpdate() is still a write; its mustInsert() is not taken for
  // a load.
  const apiChain = (n) => ["var kgfixApi0 = A4S;", ...Array.from({ length: n }, (_, i) => `var kgfixApi${i + 1} = kgfixApi${i};`)].join("\n");
  const viaApi = (api, setup) => `${setup}\nvar kgfixRecord = ${api}.table('x_kg_ticket');\nkgfixRecord.get('KGFIX_MISSING');\nkgfixRecord.update();`;
  for (const n of [MAX_RECORD_ALIASES - 1, MAX_RECORD_ALIASES]) {
    const [found] = findingsOf(viaApi(`kgfixApi${n}`, apiChain(n)));
    assert.ok(found && found.certain === undefined, `${n} aliases of A4S`);
  }
  for (const n of [MAX_GUARD_DEPTH, MAX_GUARD_DEPTH + 1]) {
    const [found] = findingsOf(viaApi("kgfixApi", `var kgfixApi = ${"(0, ".repeat(n)}A4S${")".repeat(n)};`));
    assert.ok(found && found.certain === undefined, `${n} sequences around A4S`);
  }
  // With no load at all the write is certain up to the bound only: past it the record's maker is unknown (FIX-091).
  const unread = (api, setup) => [
    `${setup}\nvar kgfixRecord = ${api}.table('x_kg_ticket');\nkgfixRecord.update();`,
    `${setup}\n${api}.table('x_kg_ticket').update();`,
  ];
  const certainty = (scripts) => scripts.map((script) => findingsOf(script).map((f) => f.certain));
  for (const [n, certain] of [
    [MAX_RECORD_ALIASES - 1, true],
    [MAX_RECORD_ALIASES, undefined],
    [4 * MAX_RECORD_ALIASES, undefined],
  ]) {
    assert.deepEqual(certainty(unread(`kgfixApi${n}`, apiChain(n))), [[certain], [certain]], `${n} aliases of A4S, no get()`);
  }
  for (const [n, certain] of [
    [MAX_GUARD_DEPTH, true],
    [MAX_GUARD_DEPTH + 1, undefined],
  ]) {
    const inSequences = `${"(0, ".repeat(n)}A4S${")".repeat(n)}`;
    assert.deepEqual(certainty(unread(inSequences, "")), [[certain], [certain]], `${n} sequences around A4S, no get()`);
    assert.deepEqual(certainty(unread("kgfixApi", `var kgfixApi = ${inSequences};`)), [[certain], [certain]], `an alias of ${n} sequences, no get()`);
  }
  // A table taken from A4S itself is known however many variables pass it on, so its record stays a certain one.
  const taken = apiChain(4 * MAX_RECORD_ALIASES).replace("A4S", "A4S.table");
  assert.ok(taken.includes("A4S.table"));
  assert.deepEqual(certainty([`${taken}\nkgfixApi${4 * MAX_RECORD_ALIASES}.call(null, 'x_kg_ticket').update();`]), [[true]], "a passed-on A4S.table, .call()");
  // --force lowers the finding past a bound, and only there.
  const forced = (script) => ruleIn(verdict(script, { write: true, reason: "r", force: true }));
  for (const [n, action] of [
    [MAX_RECORD_ALIASES - 1, "block/fix"],
    [MAX_RECORD_ALIASES, "warn/fix"],
  ]) {
    for (const script of unread(`kgfixApi${n}`, apiChain(n))) assert.deepEqual(forced(script), [action], `${n} aliases of A4S, --force`);
  }
  for (const [n, action] of [
    [MAX_GUARD_DEPTH, "block/fix"],
    [MAX_GUARD_DEPTH + 1, "warn/fix"],
  ]) {
    for (const script of unread(`${"(0, ".repeat(n)}A4S${")".repeat(n)}`, "")) assert.deepEqual(forced(script), [action], `${n} sequences around A4S, --force`);
  }
  const helper = (method) =>
    `var kgfixRecord = new GlideRecord('x_kg_ticket');\nkgfixRecord.get('KGFIX_MISSING');\n${apiChain(MAX_RECORD_ALIASES)}\nkgfixApi${MAX_RECORD_ALIASES}.${method}(kgfixRecord);\nkgfixRecord.update();`;
  const named = (script) => findingsOf(script).map((f) => f.message.split(" ")[0]);
  assert.deepEqual(named(helper("mustUpdate")), ["A4S.mustUpdate(kgfixRecord)"], "mustUpdate is still a write");
  assert.deepEqual(named(helper("mustInsert")), ["kgfixRecord.update()"], "a mustInsert is not taken for a load");
});

// Reading the variables a write's guards test is memoised (per write, and shared by the writes that
// see the same code before them) and bounded by MAX_GUARD_WORK steps per write (fail closed).
// Before, a tree of flags tested two by two doubled the work at each level.
test("reading flags is linear in the flags, and bounded per write", () => {
  const tree = (levels, loaded) => {
    const lines = ["var kgfixRecord = new GlideRecord('x_kg_item');", "kgfixRecord.get('x_kg_a');", "var kgfixN = 0;"];
    for (let i = 0; i < 600; i++) lines.push("kgfixN++;");
    lines.push(
      "var kgfixA0 = false, kgfixB0 = false;",
      `if (${loaded ? "kgfixRecord.get('x_kg_b')" : "kgfixN > 0"}) {`,
      "  kgfixA0 = true;",
      "  kgfixB0 = true;",
      "}",
    );
    for (let k = 1; k <= levels; k++) {
      lines.push(`var kgfixA${k} = false, kgfixB${k} = false;`);
      lines.push(`if (kgfixA${k - 1} && kgfixB${k - 1}) kgfixA${k} = true;`);
      lines.push(`if (kgfixA${k - 1} && kgfixB${k - 1}) kgfixB${k} = true;`);
    }
    lines.push(`if (kgfixA${levels} && kgfixB${levels}) kgfixRecord.update();`);
    return lines.join("\n");
  };
  for (const [levels, loaded, expected] of [
    [14, true, 0],
    [14, false, 1],
    [40, false, 1],
  ]) {
    const found = assertLinear(findingsOf, (n) => tree(n, loaded), [10, levels], 3, `${levels} levels`);
    assert.equal(found.length, expected, `${levels} levels, leaves loaded: ${loaded}`);
    assert.ok(
      found.every((f) => f.certain === undefined),
      "uncertain",
    );
  }

  // A flag set in n places costs about n²/2 steps (each place searches back to the get()): its cost is held in update-unloaded.perf.js.
  const setAt = (n, writes = 1) => {
    const lines = ["var kgfixRecord = new GlideRecord('x_kg_item');", "if (kgfixRecord.get('x_kg_a')) {", "  var kgfixOk = false;"];
    for (let i = 0; i < n; i++) lines.push(`  if (A4S.params.kgfixC${i}) kgfixOk = true;`);
    lines.push("}");
    for (let i = 0; i < writes; i++) lines.push("if (kgfixOk) kgfixRecord.update();");
    return lines.join("\n");
  };
  const within = Math.floor(Math.sqrt(MAX_GUARD_WORK));
  assert.deepEqual(findingsOf(setAt(within, 1000)), [], "read once for a thousand writes");
  const [past] = findingsOf(setAt(Math.ceil(Math.sqrt(4 * MAX_GUARD_WORK))));
  assert.ok(past && past.certain === undefined, "past the budget: reported, and never certain");
});

test("a load or a write whose method is read in parentheses is judged as its plain call (FIX-109)", () => {
  const places = (script) => findingsOf(script).map((f) => [f.line, f.certain]);
  let wrapped = 0;
  for (const file of fixtureFiles(RULE)) {
    const { text } = readFixture(RULE, file);
    // Only a method read from a name at the start of an expression: `new`, a longer chain and a comment keep their form.
    const inParentheses = text.replace(/(\bnew |[\w$.)\]?]|\/\/.*)?\b([A-Za-z_$][\w$]*\.[A-Za-z_]\w*)\(/g, (whole, before, member) =>
      before === undefined ? (wrapped++, `(${member})(`) : whole,
    );
    if (inParentheses === text) continue;
    parseScript(inParentheses);
    assert.deepEqual(places(inParentheses), places(text), file);
  }
  assert.ok(wrapped > 200, `${wrapped} calls in parentheses`);
});
