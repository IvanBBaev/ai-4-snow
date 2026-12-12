// Knowledge-backed rules (B-315, SAN-17, KNW-19): the KB-* fixtures in test/analyzer/kb-mini/
// (same format as test/analyzer/fixtures/) judged against the mini knowledge build
// kb-mini/extracted.json through the real access layer, the policy around them, and the
// negative corpus with knowledge.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { analyzeScript } from "../../build/analyzer/index.js";
import { KB_RULES } from "../../build/analyzer/rules/kb.js";
import { editDistance, suggest } from "../../build/analyzer/suggest.js";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { openSchema } from "../../build/knowledge/schema.js";
import { writeKnowledge } from "../../build/knowledge/store.js";
import { KB_FIXTURES, fixtureFiles, fixtureFolders, negativeCorpus, readFixture } from "../support/analyzer-corpus.mjs";
import { syntheticScript } from "../support/analyzer-synthetic.mjs";
import { plausible } from "../support/knowledge.mjs";
import { budgetMs } from "../support/timing.mjs";
import { closeBeforeCleanup, tempDir } from "../support/tmp.mjs";

let knowledge;
before(() => {
  const home = tempDir("ai4snow-kb-mini-");
  const extracted = plausible(JSON.parse(readFileSync(new URL("extracted.json", KB_FIXTURES), "utf8")));
  const meta = writeKnowledge("mini", "mini.service-now.com", extracted, 1, home);
  knowledge = { schema: openSchema("mini", home), build: meta.buildId };
  closeBeforeCleanup(() => knowledge.schema.close());
});

const flags = (extra = {}) => ({ write: false, allow: [], force: false, allowProtected: false, ...extra });
const judge = (script, { stale, ...options } = {}) =>
  judgeScript(script, {
    flags: flags(options.flags),
    context: { protected: false, ...options.context },
    includeInfo: true,
    all: true,
    knowledge: { ...knowledge, ...(stale ? { stale } : {}) },
  });
const kbFindings = (findings) => findings.filter((f) => f.rule.startsWith("KB-"));

const folders = fixtureFolders(KB_FIXTURES);

test("every KB rule but KB-STALE has a kb-mini fixture folder", () => {
  assert.deepEqual(
    KB_RULES.map((r) => r.id).filter((id) => id !== "KB-STALE" && !folders.includes(id)),
    [],
  );
});

for (const rule of folders) {
  for (const file of fixtureFiles(rule, KB_FIXTURES)) {
    test(`kb-mini fixture ${rule}/${file}`, () => {
      const { text, expected, options, none } = readFixture(rule, file, KB_FIXTURES);
      assert.ok(none || expected.length > 0, "a fixture needs `// expect:` or `// expect-none`");
      const analysis = analyzeScript(text, { ...options, knowledge });
      assert.ok(analysis.parsed, "the fixture must parse");
      const compared = new Set([rule, ...expected.map((e) => e.split("@")[0])]);
      const actual = analysis.findings.filter((f) => compared.has(f.rule)).map((f) => `${f.rule}@${f.line}`);
      assert.deepEqual([...actual].sort(), [...expected].sort());
      if (file.startsWith("neg-")) assert.deepEqual(kbFindings(analysis.findings), [], "a negative fixture has no KB finding of any rule");
    });
  }
}

test("incident.u_missing gives KB-UNKNOWN-FIELD with a did-you-mean, a warning by default and a block with --write", () => {
  const script = "var gr = new GlideRecord('incident');\ngr.addQuery('u_missing', 'x');\ngr.query();\nreturn gr.getRowCount();";
  const read = judge(script);
  const [f] = kbFindings(read.findings);
  assert.equal(f.rule, "KB-UNKNOWN-FIELD");
  assert.deepEqual([f.action, f.resolve, f.line], ["warn", "fix", 2]);
  assert.deepEqual(f.suggestions, ["u_missing_ci"]);
  assert.match(f.message, /incident has no field 'u_missing'.*knowledge built \d{4}-\d{2}-\d{2}, build glide-xanadu/);
  assert.match(f.message, /may match every row/);
  assert.equal(read.decision, "warn");
  assert.deepEqual(read.knowledge, { build: knowledge.build, stale: false });

  const write = judge(script, { flags: { write: true, reason: "r" } });
  assert.equal(write.decision, "block");
  assert.equal(kbFindings(write.findings)[0].action, "block");
  assert.match(write.next, /^Fix the 1 finding\(s\) with resolve=fix/);
});

test("did-you-mean ranks near names, prefix variants, label words and the tables the script uses", () => {
  assert.equal(editDistance("incdient", "incident", 2), 1, "a transposition is one edit");
  assert.equal(editDistance("abc", "xyzabc", 2), 3, "past the cutoff");
  const tables = [
    { name: "incident" },
    { name: "incident_task" },
    { name: "u_vendor", label: "Vendor" },
    { name: "x_acme_wo_order", label: "Work Order" },
    { name: "sys_user" },
  ];
  assert.deepEqual(suggest("incidnt", tables), ["incident"]);
  assert.deepEqual(suggest("vendor", tables), ["u_vendor"]);
  assert.deepEqual(suggest("wo_order", tables), ["x_acme_wo_order"]);
  assert.deepEqual(suggest("u_work_order", tables), ["x_acme_wo_order"]);
  assert.deepEqual(suggest("nothing_alike", tables), []);
  assert.deepEqual(suggest("incident_tsk", tables, { prefer: new Set(["incident"]) }), ["incident_task"]);
  const fields = [{ name: "u_name" }, { name: "u_game" }, { name: "u_same" }];
  assert.deepEqual(suggest("u_xame", fields, { prefer: new Set(["u_same"]) })[0], "u_same");
});

test("a table or field the script would use only on a child table names the child, and the dot-walk path is kept", () => {
  const verdict = judge(
    "var t = new GlideRecord('task');\nt.addQuery('caller_id', '681ccaf9c0a8016400b98a06818d57c7');\nvar i = new GlideRecord('incident');\ni.addQuery('caller_id.u_nick', 'x');",
  );
  const [child, walk] = kbFindings(verdict.findings);
  assert.equal(child.rule, "KB-FIELD-ON-CHILD");
  assert.deepEqual(child.suggestions, ["incident"]);
  assert.match(child.fix, /Query incident instead of task/);
  assert.equal(walk.rule, "KB-UNKNOWN-FIELD");
  assert.match(walk.message, /sys_user \(reached through caller_id\) has no field 'u_nick'/);
});

test("choice labels suggest the stored value; references suggest the display field", () => {
  const verdict = judge("var gr = new GlideRecord('incident');\ngr.addQuery('state', 'Closed');\ngr.addQuery('caller_id', 'Abel Tuter');");
  const [choice, ref] = kbFindings(verdict.findings);
  assert.deepEqual([choice.rule, choice.suggestions, choice.confidence], ["KB-CHOICE-VALUE", ["7"], undefined]);
  assert.deepEqual([ref.rule, ref.suggestions], ["KB-REFERENCE-LITERAL", ["caller_id.name"]]);
});

test("an unknown filter field on a bulk write's binding adds WRITE-UNVERIFIED-FILTER", () => {
  for (const filter of ["gr.addQuery('u_typo', 1);", "gr.addEncodedQuery('category=software');"]) {
    const table = filter.includes("category") ? "task" : "incident";
    const verdict = judge(`var gr = new GlideRecord('${table}');\n${filter}\ngr.deleteMultiple();`, { flags: { write: true, reason: "r" } });
    assert.ok(
      verdict.findings.some((f) => f.rule === "WRITE-UNVERIFIED-FILTER" && f.line === 3),
      filter,
    );
  }
});

test("stale knowledge lowers the KB findings to info and says so, except on a protected instance", () => {
  // setLimit: a limited read is no PERF-HOT-TABLE-SCAN, which blocks on a protected instance.
  const script = "var gr = new GlideRecord('incident');\ngr.addQuery('u_missing', 'x');\ngr.setLimit(1);\ngr.query();";
  const stale = judge(script, { stale: "the knowledge is 45 days old", flags: { write: true, reason: "r" } });
  assert.deepEqual(
    kbFindings(stale.findings).map((f) => `${f.rule}:${f.action}`),
    ["KB-STALE:info", "KB-UNKNOWN-FIELD:info"],
  );
  assert.match(stale.findings.find((f) => f.rule === "KB-STALE").message, /stale \(the knowledge is 45 days old\)/);
  assert.deepEqual(stale.knowledge, { build: knowledge.build, stale: true });
  assert.notEqual(stale.decision, "block");

  const prot = judge(script, {
    stale: "the knowledge is 45 days old",
    flags: { write: true, reason: "r", allowProtected: true },
    context: { protected: true },
  });
  assert.equal(kbFindings(prot.findings).find((f) => f.rule === "KB-UNKNOWN-FIELD").action, "block");
  assert.equal(judge(script, { stale: "old", flags: { allowProtected: true, reason: "r" }, context: { protected: true } }).decision, "warn");
});

test("without knowledge no KB rule runs", () => {
  const analysis = analyzeScript("var gr = new GlideRecord('incidnt');\ngr.addQuery('u_missing', 'Closed');");
  assert.deepEqual(kbFindings(analysis.findings), []);
});

test("a knowledge lookup that throws skips the KB checks instead of failing the analysis", () => {
  const broken = {
    ...knowledge.schema,
    hasTable: () => true,
    table: () => ({ kind: "table" }),
    fields: () => {
      throw new Error("EIO");
    },
    describe: () => "",
  };
  const analysis = analyzeScript("var gr = new GlideRecord('incident');\ngr.addQuery('u_missing', 1);", { knowledge: { schema: broken, build: "b" } });
  assert.equal(analysis.parsed, true);
  assert.deepEqual(kbFindings(analysis.findings), []);
});

const corpus = negativeCorpus();

test("the typical agent queries of the negative corpus get no KB finding against kb-mini", () => {
  for (const { name, text } of corpus.filter((s) => s.name.startsWith("agent/"))) {
    assert.deepEqual(
      kbFindings(judge(text).findings).map((f) => `${f.rule}@${f.line}: ${f.message}`),
      [],
      name,
    );
  }
});

test("the negative corpus stays free of blocks with knowledge, normal or protected", () => {
  for (const { name, text } of corpus) {
    for (const isProtected of [false, true]) {
      const verdict = judge(text, { flags: { allowProtected: isProtected, reason: "r" }, context: { protected: isProtected } });
      assert.deepEqual(
        verdict.findings.filter((f) => f.action === "block").map((f) => `${f.rule}@${f.line}`),
        [],
        `${name}, protected: ${isProtected}`,
      );
    }
  }
});

test("the KB rules add at most 20 ms to a 500-line script (KNW-19)", (t) => {
  const script = syntheticScript(500);
  const best = (options) => {
    let ms = Infinity;
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      judgeScript(script, { flags: flags(), context: { protected: false }, ...options });
      ms = Math.min(ms, performance.now() - t0);
    }
    return ms;
  };
  const without = best({});
  const withKb = best({ knowledge });
  t.diagnostic(`500 lines: ${without.toFixed(1)} ms without knowledge, ${withKb.toFixed(1)} ms with`);
  assert.ok(withKb - without < budgetMs(20), `${(withKb - without).toFixed(1)} ms`);
});
