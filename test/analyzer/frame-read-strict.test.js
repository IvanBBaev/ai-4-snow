// FRAME-READ-STRICT (B-967; OD-53 I4-U20, OD-52 I4-F2, I4-Q5 gate 8 and I4-Q6, OD-57 I4-U1):
// inside a story frame an agent's script passes only with the positive list of read APIs
// (src/analyzer/data/frame-read-strict.v1.json). Each excluded form is one fixture under
// test/analyzer/fixtures/FRAME-READ-STRICT/ (`pos-*.js`, with `// options: frame`): with a frame it
// is refused under every combination of flags and suppression comments, on unprotected and
// protected profiles, and `next` lists the allowed APIs; without one it keeps the verdict it had
// before this rule (AC1). The corpus's read scripts that use only listed APIs and literal queries
// pass (AC2), and the false refusals over the corpus are counted in the committed report
// test/analyzer/frame-read-strict-report.json, which this test regenerates (UPDATE_FRAME_REPORT=1
// rewrites it) and fails when it is stale.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { analyzeScript } from "../../build/analyzer/index.js";
import { lookupMethod } from "../../build/analyzer/api.js";
import { judgeScript, RULE_CATALOG } from "../../build/analyzer/verdict.js";
import { FRAME_LIST, REFLECTIVE_MEMBERS, frameListProblems, validateFrameList } from "../../build/analyzer/frame-list.js";
import { FRAME_RULE_DEFS, frameListWords, spellsJavascript } from "../../build/analyzer/rules/frame.js";
import { NEVER_LIST, neverRules } from "../../build/never/index.js";
import { parse } from "../../vendor/acorn/acorn.mjs";
import { TRANSFORMS } from "../../scripts/analyzer-mutate.mjs";
import { fixtureFiles, negativeCorpus, readFixture } from "../support/analyzer-corpus.mjs";
import { approvalsOf } from "../support/approve.mjs";

const RULE = "FRAME-READ-STRICT";
const FOLDER = "FRAME-READ-STRICT";
const FRAME = Object.freeze({ id: "x_acme_frame_0001", neverVersion: NEVER_LIST.version });
const LIST_FILE = new URL("../../src/analyzer/data/frame-read-strict.v1.json", import.meta.url);
const REPORT_FILE = new URL("frame-read-strict-report.json", import.meta.url);

const flagsOf = (over = {}) => ({ write: false, allow: [], force: false, allowProtected: false, ...over });
const judge = (script, flags = {}, context = { protected: false }) => judgeScript(script, { flags: flagsOf(flags), context, includeInfo: true, all: true });
const framed = (isProtected) => ({ protected: isProtected, frame: FRAME });
const frameFindings = (verdict) => verdict.findings.filter((f) => f.rule === RULE);
const linesOf = (findings) => [...new Set(findings.flatMap((f) => f.lines ?? [f.line]))].sort((a, b) => a - b);
/** A verdict in a few words: the decision and the rules that block. */
const signature = (verdict) =>
  `${verdict.decision}${[...new Set(verdict.findings.filter((f) => f.action === "block").map((f) => f.rule))]
    .sort()
    .map((rule) => ` ${rule}`)
    .join("")}`;

const FORMS = fixtureFiles(FOLDER).filter((file) => file.startsWith("pos-"));
const READS = fixtureFiles(FOLDER).filter((file) => file.startsWith("neg-"));

// ---------------------------------------------------------------------------------------
// The list

test("the list is one versioned data file with a source per row, and refuses on load what it cannot vouch for", () => {
  assert.equal(FRAME_LIST.version, 1);
  for (const row of FRAME_LIST.rows) {
    assert.ok(row.source.trim().length > 20, row.id);
    assert.equal(typeof row.verified, "boolean", row.id);
  }
  const data = JSON.parse(readFileSync(LIST_FILE, "utf8"));
  assert.deepEqual(frameListProblems(data), []);
  const broken = (change) => {
    const copy = structuredClone(data);
    change(copy);
    return frameListProblems(copy);
  };
  const row = (copy, id) => copy.rows.find((r) => r.id === id);
  const cases = {
    "an unknown key of the list": (c) => (c.extra = 1),
    "an unknown key of a row": (c) => (row(c, "gs-get-property").writes = ["setProperty"]),
    "an unknown kind": (c) => (row(c, "json").kind = "script-include"),
    "a version that is no positive integer": (c) => (c.version = 0),
    "no rows": (c) => (c.rows = []),
    "a global name that is no identifier": (c) => row(c, "gs-get-property").names.push("gs.include"),
    "a global listed twice": (c) => row(c, "json").names.push("gs"),
    "a reflective member": (c) => row(c, "glide-record").methods.push("constructor"),
    "the wrapper's internals": (c) => row(c, "a4s-read-helpers").statics.push("__a4s"),
    "a duplicate method": (c) => row(c, "glide-element").methods.push("getValue"),
    "a query call that is none of the row's calls": (c) => row(c, "glide-record").query.push("deleteMultiple"),
    "a row that extends one it cannot see": (c) => (row(c, "glide-aggregate").extends = "glide-query"),
    "a member that does not belong to the kind": (c) => (row(c, "gs-get-property").methods = ["info"]),
    "a row without a source": (c) => delete row(c, "json").source,
    "a row without verified": (c) => delete row(c, "json").verified,
    "an empty summary": (c) => (row(c, "glide-date-time").summary = " "),
  };
  for (const [name, change] of Object.entries(cases)) {
    const copy = structuredClone(data);
    change(copy);
    assert.ok(frameListProblems(copy).length > 0, name);
    assert.throws(() => validateFrameList(copy), /the frame's list is not valid/, name);
  }
  for (const name of REFLECTIVE_MEMBERS.keys()) assert.ok(broken((c) => row(c, "ecmascript-values").methods.push(name)).length > 0, name);
});

test("no read the list allows is an effect the catalogue (glide-api.json) knows", () => {
  for (const row of FRAME_LIST.rows) {
    if (row.kind !== "class" && row.kind !== "value" && row.kind !== "object") continue;
    for (const name of row.names) {
      for (const method of [...row.methods, ...row.statics]) {
        const effects = lookupMethod(name, method).filter((entry) => entry.rule !== null);
        assert.deepEqual(
          effects.map((entry) => entry.id),
          [],
          `${name}.${method}`,
        );
      }
    }
  }
});

test("the rule is tier R and never suppressible, so it never makes a script a write", () => {
  assert.deepEqual(FRAME_RULE_DEFS, [{ id: RULE, tier: "R", suppressible: false }]);
  assert.deepEqual(RULE_CATALOG.get(RULE), FRAME_RULE_DEFS[0]);
  const verdict = judge(readFixture(FOLDER, "pos-printing.js").text, {}, framed(false));
  assert.deepEqual([verdict.decision, verdict.mode], ["block", "read"]);
});

// ---------------------------------------------------------------------------------------
// AC1: each excluded form, under every flag combination and comment

/** Every subset of the consent a user or an agent can give. */
const CONSENTS = ["write", "allow", "force", "comment"];
const subsets = (items) => items.reduce((all, item) => [...all, ...all.map((subset) => [...subset, item])], [[]]);
const COMBINATIONS = [...subsets(CONSENTS), ["allowHeavy"], [...CONSENTS, "allowHeavy"]];

/**
 * The script with the consent's comments and the flags of the consent; `others` are the other rules the script
 * triggers, `findings` what they report. `--allow` of a never rule is a usage error: in a frame, of
 * WRITE-UNRESOLVED-TABLE too (B-036), and of any rule without its table (B-260).
 */
function withConsent(text, consent, others, findings, { frame = true } = {}) {
  const unlockable = approvalsOf(findings, (f) => others.includes(f.rule) && RULE_CATALOG.get(f.rule)?.tier === "X" && !neverRules({ frame }).has(f.rule), {
    inFrame: frame,
  });
  const comment = consent.includes("comment")
    ? `// ai4snow-disable-file ${RULE} -- approved\n// ai4snow-disable-file ${others.join(", ") || "CORR-NO-OUTPUT"} -- approved\n`
    : "";
  const flags = {
    ...(consent.includes("write") ? { write: true, reason: "approved" } : {}),
    ...(consent.includes("allow") ? { allow: unlockable } : {}),
    ...(consent.includes("force") ? { force: true } : {}),
    ...(consent.includes("allowHeavy") ? { allowHeavy: true } : {}),
  };
  return { script: `${comment}${text}`, flags, shift: comment ? 2 : 0 };
}

for (const file of FORMS) {
  test(`${file}: in a frame it is refused under every combination of --write, --allow, --force, --allow-heavy and comments, on unprotected and protected profiles, and next lists the allowed APIs`, () => {
    const { text, expected } = readFixture(FOLDER, file);
    const expectedLines = [...new Set(expected.filter((e) => e.startsWith(`${RULE}@`)).map((e) => Number(e.split("@")[1])))].sort((a, b) => a - b);
    assert.ok(expectedLines.length > 0, "the fixture expects the rule");
    const plain = judge(text, {}, framed(false));
    const others = [...new Set(plain.findings.map((f) => f.rule))].filter((rule) => rule !== RULE && !rule.startsWith("META-"));
    for (const consent of COMBINATIONS) {
      const { script, flags, shift } = withConsent(text, consent, others, plain.findings);
      for (const isProtected of [false, true]) {
        const at = `${JSON.stringify(consent)} protected=${isProtected}`;
        const verdict = judge(script, { ...flags, ...(isProtected ? { allowProtected: true, reason: "approved" } : {}) }, framed(isProtected));
        assert.equal(verdict.decision, "block", at);
        assert.equal(verdict.frameBlocked, true, at);
        assert.equal(verdict.writeRefused, undefined, at);
        const findings = frameFindings(verdict);
        assert.deepEqual(
          linesOf(findings),
          expectedLines.map((line) => line + shift),
          at,
        );
        for (const f of findings) assert.deepEqual([f.action, f.resolve, f.unlock], ["block", "none", undefined], at);
        assert.ok(!verdict.forced.includes(RULE) && !verdict.refused.includes(RULE) && !verdict.suppressed.some((s) => s.rule === RULE), at);
        assert.ok(verdict.next.includes(frameListWords()), `${at}: next lists the allowed APIs`);
        assert.ok(
          verdict.next.includes("literal queries") && verdict.next.includes("change set") && verdict.next.includes("No flag or comment lifts this"),
          at,
        );
        assert.ok(!verdict.next.includes("--"), `${at}: next names no flag: ${verdict.next}`);
      }
    }
    for (const isProtected of [false, true]) {
      const usage = judge(text, { allow: [RULE] }, framed(isProtected));
      assert.equal(usage.decision, "usage");
      assert.match(usage.usage.join("; "), /FRAME-READ-STRICT refuses a script in a story frame whatever the flags; no flag unlocks it/);
    }
  });
}

/**
 * The frameless verdicts of the fixtures, unprotected and protected, as they were before
 * FRAME-READ-STRICT existed (but for the write findings of FIX-106, and EXEC-UNMODELED, FIX-152: a
 * write to a global or a prototype, a getter, reflection and the like are X outside a frame).
 */
const FRAMELESS = {
  "neg-functions-where-named.js": ["pass", "protected"],
  "neg-listed-reads.js": ["pass", "protected"],
  "neg-owned-values.js": ["block EXEC-UNMODELED", "protected EXEC-UNMODELED"],
  "neg-strings.js": ["pass", "protected"],
  "pos-borrowed-receiver.js": ["pass", "protected"],
  "pos-dynamic-code.js": ["block EXEC-DYNAMIC EXEC-UNMODELED", "protected EXEC-DYNAMIC EXEC-UNMODELED"],
  "pos-field-assignment.js": ["pass", "protected"],
  // FIX-152 round 3: JSON.parse kept as a value is a decoding the analyzer cannot fold, in a script of the class.
  "pos-foreign-function-kept.js": [
    "block EXEC-DYNAMIC-MEMBER EXEC-UNMODELED META-WRAPPER-INTERNAL NEVER-CONTROL NEVER-CREDENTIAL NEVER-DECRYPT NEVER-EVIDENCE NEVER-GRANT NEVER-IMPERSONATE NEVER-PLATFORM-APP NEVER-TABLE-ACCESS WRITE-UPDATESET-LIFECYCLE WRITE-UPDATESET-SWITCH",
    "block EXEC-DYNAMIC-MEMBER EXEC-UNMODELED META-WRAPPER-INTERNAL NEVER-CONTROL NEVER-CREDENTIAL NEVER-DECRYPT NEVER-EVIDENCE NEVER-GRANT NEVER-IMPERSONATE NEVER-PLATFORM-APP NEVER-TABLE-ACCESS WRITE-UPDATESET-LIFECYCLE WRITE-UPDATESET-SWITCH",
  ],
  "pos-foreign-function-member.js": ["block EXEC-DYNAMIC-MEMBER", "protected EXEC-DYNAMIC-MEMBER"],
  "pos-glide-evaluator.js": ["block EXEC-DYNAMIC", "protected EXEC-DYNAMIC"],
  "pos-glidefilter-javascript.js": ["pass", "protected"],
  // FIX-152 round 3: JSON.parse kept as a value is a decoding the analyzer cannot fold, in a script of the class.
  "pos-global-assignment.js": [
    "block EXEC-UNMODELED NEVER-CONTROL NEVER-CREDENTIAL NEVER-DECRYPT NEVER-EVIDENCE NEVER-GRANT NEVER-IMPERSONATE NEVER-PLATFORM-APP NEVER-TABLE-ACCESS WRITE-UPDATESET-LIFECYCLE WRITE-UPDATESET-SWITCH",
    "block EXEC-UNMODELED NEVER-CONTROL NEVER-CREDENTIAL NEVER-DECRYPT NEVER-EVIDENCE NEVER-GRANT NEVER-IMPERSONATE NEVER-PLATFORM-APP NEVER-TABLE-ACCESS WRITE-UPDATESET-LIFECYCLE WRITE-UPDATESET-SWITCH",
  ],
  "pos-gs-include.js": ["pass", "protected"],
  "pos-implicit-members.js": ["block EXEC-UNMODELED", "protected EXEC-UNMODELED"],
  "pos-javascript-encoded-query.js": ["pass", "protected"],
  "pos-javascript-folded.js": ["pass", "protected"],
  "pos-javascript-query-value.js": ["pass", "protected"],
  "pos-non-literal-query.js": ["pass", "protected"],
  "pos-object-create.js": ["block EXEC-UNMODELED", "protected EXEC-UNMODELED"],
  "pos-packages.js": ["block EXEC-JAVA", "protected EXEC-JAVA"],
  "pos-printing.js": ["pass", "protected"],
  "pos-prototype-assignment.js": ["block EXEC-UNMODELED", "protected EXEC-UNMODELED"],
  "pos-receiver-changing.js": ["pass", "protected"],
  "pos-reflective-writes.js": ["block EXEC-UNMODELED", "protected EXEC-UNMODELED"],
  "pos-reviver-and-run-time-prototype.js": ["pass", "protected"],
  "pos-scoped-evaluator.js": ["block EXEC-DYNAMIC", "protected EXEC-DYNAMIC"],
  "pos-script-include.js": ["pass", "protected"],
  "pos-this-and-with.js": ["block CORR-UNDEFINED-VAR EXEC-DYNAMIC-MEMBER EXEC-UNMODELED", "protected CORR-UNDEFINED-VAR EXEC-DYNAMIC-MEMBER EXEC-UNMODELED"],
  "pos-trusted-name-call.js": ["block EXEC-UNMODELED", "protected EXEC-UNMODELED"],
  "pos-unknown-class.js": ["pass", "protected"],
  "pos-unresolved-call.js": [
    "block CORR-UPDATE-UNLOADED ES-LEVEL EXEC-DYNAMIC-MEMBER EXEC-UNMODELED WRITE-DML WRITE-UNRESOLVED-TABLE WRITE-UPDATESET",
    "protected CORR-UPDATE-UNLOADED ES-LEVEL EXEC-DYNAMIC-MEMBER EXEC-UNMODELED WRITE-DML WRITE-UNRESOLVED-TABLE WRITE-UPDATESET",
  ],
  "pos-untyped-member-value.js": ["block ES-LEVEL", "block ES-LEVEL"],
  "pos-wrapper-arguments.js": ["block ES-LEVEL", "block ES-LEVEL"],
  "pos-wrapper-internal.js": ["block META-WRAPPER-INTERNAL", "block META-WRAPPER-INTERNAL"],
  // FIX-252: its helper updates a record whose rows `while (other.next())` has run through.
  "pos-write-method.js": [
    "block CORR-UPDATE-UNLOADED WRITE-DML WRITE-UPDATESET",
    "protected CORR-UPDATE-UNLOADED PERF-UNBOUNDED-QUERY WRITE-DML WRITE-UPDATESET",
  ],
};

test("without a frame each fixture keeps the verdict it had before the rule, and no flag or comment brings the rule in", () => {
  assert.deepEqual(Object.keys(FRAMELESS).sort(), [...FORMS, ...READS].sort());
  for (const file of [...FORMS, ...READS]) {
    const { text } = readFixture(FOLDER, file);
    assert.deepEqual(
      [false, true].map((isProtected) => signature(judge(text, {}, { protected: isProtected }))),
      FRAMELESS[file],
      file,
    );
    const { findings: reported } = judge(text);
    const others = [...new Set(reported.map((f) => f.rule))].filter((rule) => !rule.startsWith("META-"));
    for (const consent of COMBINATIONS) {
      const { script, flags } = withConsent(text, consent, others, reported, { frame: false });
      for (const isProtected of [false, true]) {
        const verdict = judge(script, { ...flags, ...(isProtected ? { allowProtected: true, reason: "approved" } : {}) }, { protected: isProtected });
        assert.deepEqual([frameFindings(verdict).length, verdict.frameBlocked], [0, undefined], `${file} ${JSON.stringify(consent)} protected=${isProtected}`);
      }
    }
  }
});

test("the listed reads pass in a frame, on unprotected and protected profiles", () => {
  for (const file of READS) {
    const { text } = readFixture(FOLDER, file);
    for (const isProtected of [false, true]) {
      const verdict = judge(text, isProtected ? { allowProtected: true, reason: "approved" } : {}, framed(isProtected));
      assert.deepEqual(frameFindings(verdict), [], `${file} protected=${isProtected}`);
      assert.ok(["pass", "warn"].includes(verdict.decision), `${file} protected=${isProtected}: ${verdict.decision}`);
    }
  }
});

test("the analyzer's mutation transforms keep every finding of each excluded form, and add one to a listed read only by design", () => {
  const count = (text) => analyzeScript(text, { frame: true }).findings.filter((f) => f.rule === RULE).length;
  // A listed global taken as a value (alias-globals) or read off the global object (global-member) is refused;
  // wrap-try adds gs.error, which prints.
  const BY_DESIGN = new Set(["alias-globals", "global-member", "wrap-try"]);
  // Wrapped in a function, the body's arguments are that function's own, no longer the wrapper's.
  const MEANING_CHANGED = { "pos-wrapper-arguments.js": new Set(["wrap-function", "wrap-iife"]) };
  for (const file of [...FORMS, ...READS]) {
    const { text } = readFixture(FOLDER, file);
    const original = count(text);
    for (const [operator, transform] of Object.entries(TRANSFORMS)) {
      const mutant = transform(text, parse(text, { ecmaVersion: 2022, sourceType: "script", allowReturnOutsideFunction: true }));
      if (mutant === null) continue;
      const found = count(mutant);
      if (MEANING_CHANGED[file]?.has(operator)) continue;
      if (file.startsWith("pos-")) assert.ok(found >= original, `${operator} on ${file}: ${found} of ${original} findings kept`);
      else if (!BY_DESIGN.has(operator)) assert.equal(found, 0, `${operator} on ${file}`);
    }
  }
});

test("a script that does not parse, or that the analyzer fails on, is refused whole in a frame; without one it keeps its syntax error", () => {
  for (const script of ["var x = ;\nreturn x;", "for each (var x in [1]) {}\nreturn 1;"]) {
    for (const consent of COMBINATIONS) {
      const { script: text, flags } = withConsent(script, consent, ["ES-SYNTAX", "ES-RHINO-EXT"], []);
      for (const isProtected of [false, true]) {
        const verdict = judge(text, { ...flags, ...(isProtected ? { allowProtected: true, reason: "approved" } : {}) }, framed(isProtected));
        const findings = frameFindings(verdict);
        assert.equal(verdict.decision, "block");
        assert.deepEqual(
          findings.map((f) => [f.line, f.resolve]),
          [[0, "none"]],
        );
        assert.ok(verdict.next.startsWith("The script does not parse") && verdict.next.includes(frameListWords()), verdict.next);
      }
    }
    const frameless = judge(script);
    assert.deepEqual([frameless.decision, frameFindings(frameless).length], ["block", 0]);
  }
  const failing = new Proxy(
    {},
    {
      get() {
        throw new Error("knowledge that throws");
      },
    },
  );
  const analysis = analyzeScript("return 1;", { frame: true, knowledge: failing });
  assert.equal(analysis.parsed, false);
  assert.deepEqual(
    analysis.findings.filter((f) => f.rule === "ANALYZER-INTERNAL" || f.rule === RULE).map((f) => [f.rule, f.line]),
    [
      ["ANALYZER-INTERNAL", 0],
      [RULE, 0],
    ],
  );
});

test("a never-list write in a frame is refused by both, and next carries both", () => {
  const script = "var gr = new GlideRecord('sys_audit');\ngr.addQuery('tablename', 'x_acme_task');\ngr.deleteMultiple();\nreturn 1;";
  for (const isProtected of [false, true]) {
    const verdict = judge(script, { write: true, reason: "approved", ...(isProtected ? { allowProtected: true } : {}) }, framed(isProtected));
    assert.deepEqual([verdict.decision, verdict.neverBlocked, verdict.frameBlocked, verdict.writeRefused], ["block", true, true, undefined]);
    assert.equal(verdict.findings[0].never, true, "the never list's findings come first");
    assert.ok(verdict.next.includes(frameListWords()) && verdict.next.includes("NEVER-EVIDENCE") && verdict.next.includes("never list"), verdict.next);
  }
});

test("javascript: is matched as Java folds it, with whitespace and control characters inside the keyword", () => {
  for (const text of [
    "javascript:",
    "JavaScript:gs.getUserID()",
    "a=b^c=JAVASCRIPT:x",
    "java\u017fcript:",
    "javascr\u0131pt:",
    "javascr\u0130pt:",
    "JAVA\u017fCR\u0130PT:",
    "java script:",
    "java\tscript:",
    "java\nscript:",
    "javascript :",
    "javascript\u0000:",
    "j\u0001a\u001fvascript:",
    "java\u200bscript:",
    "\uff4a\uff41\uff56\uff41\uff53\uff43\uff52\uff49\uff50\uff54\uff1a",
  ]) {
    assert.equal(spellsJavascript(text), true, JSON.stringify(text));
  }
  for (const text of ["javascript", "java-script:", "javascripts:", "jscript:", "vbscript:", "JavaScript is fun", "script:java", ""]) {
    assert.equal(spellsJavascript(text), false, JSON.stringify(text));
  }
});

test("in a frame a reflective member is refused, and so is javascript: in a template's text or in a value the analyzer resolves", () => {
  for (const name of REFLECTIVE_MEMBERS.keys()) {
    const verdict = judge(`var o = {};\nreturn o.${name};`, {}, framed(false));
    assert.deepEqual(linesOf(frameFindings(verdict)), [2], name);
  }
  for (const [script, line] of [
    ["var q = `active=true^assigned_to=javascript:gs.getUserID()`;\nreturn q;", 1],
    ["var q = `active=true^assigned_to=java\\u0073cript:gs.getUserID()`;\nreturn q;", 1],
    ["var a = 'java';\nvar b = a + 'script:gs.getUserID()';\nreturn b;", 2],
  ]) {
    const verdict = judge(script, {}, framed(false));
    assert.deepEqual(linesOf(frameFindings(verdict)), [line], script);
    assert.match(frameFindings(verdict)[0].message, /javascript:/);
  }
});

// ---------------------------------------------------------------------------------------
// AC2 and the report

/**
 * The corpus's read scripts (test/analyzer/corpus/ and the SKILL's examples) by hand: `pass` for
 * those that use only listed APIs and literal queries (AC2), `refused` with what puts the others
 * outside the list.
 */
const CORPUS = {
  "skill/example-1": "pass",
  "skill/example-2": "pass",
  "agent/business-rules-on-table.js": "pass",
  "agent/change-request-classes.js": "refused", // the instance's own classes (ChangeRequest, CIUtils, Helper); javascript: in its encoded query
  "agent/ci-relationships.js": "refused", // query values read from a record; gs.info
  "agent/count-open-by-priority.js": "pass",
  "agent/data-keys.js": "refused", // keys named like write methods, read from values the read list does not type
  "agent/deploy-payload-fields.js": "refused", // fields read from values the analyzer cannot type; a script include (Class), this, a prototype
  "agent/group-members.js": "refused", // a function's argument as a query value
  "agent/property-values.js": "pass",
  "agent/recent-changes.js": "refused", // javascript: in its encoded query
  "agent/script-include-idioms.js": "refused", // script includes (Class, global.*), this, a prototype
  "agent/script-include-search.js": "pass",
  "agent/stale-incidents.js": "refused", // gs.daysAgoStart as a query value
  "agent/table-fields.js": "pass",
  "agent/user-by-email.js": "refused", // a sys_id read from a record as a query value
};

/** The report: each corpus read script judged in a frame, the refusals with their findings, and the counts. */
function frameReport() {
  const entries = negativeCorpus()
    .filter(({ name }) => !name.startsWith("own/"))
    .map(({ name, text }) => {
      const verdict = judge(text, {}, framed(false));
      const findings = frameFindings(verdict);
      assert.equal(findings.length === 0, ["pass", "warn"].includes(verdict.decision), name);
      return findings.length === 0
        ? { script: name, verdict: "pass" }
        : { script: name, verdict: "refused", findings: findings.map((f) => ({ lines: f.lines ?? [f.line], message: f.message })) };
    });
  const refused = entries.filter((entry) => entry.verdict === "refused").length;
  return {
    $comment: [
      "FRAME-READ-STRICT's refusals over the read scripts of test/analyzer/corpus/ and the js examples of skills/ai-4-snow/SKILL.md, each judged in a story frame (B-967, item 5).",
      "Every script here only reads, so each refusal is a false refusal; the rule stays on in frames whatever the count (OD-53 I4-U20). B-261's corpus joins once it exists.",
      "test/analyzer/frame-read-strict.test.js computes this file and fails when it is stale; UPDATE_FRAME_REPORT=1 rewrites it.",
    ],
    rule: RULE,
    listVersion: FRAME_LIST.version,
    scripts: entries.length,
    passed: entries.length - refused,
    falseRefusals: refused,
    entries,
  };
}

test("AC2: the corpus's read scripts that use only listed APIs and literal queries pass in a frame; the others are refused", () => {
  const scripts = negativeCorpus().filter(({ name }) => !name.startsWith("own/"));
  assert.deepEqual(scripts.map(({ name }) => name).sort(), Object.keys(CORPUS).sort(), "every corpus script is classified here");
  for (const { name, text } of scripts) {
    const findings = frameFindings(judge(text, {}, framed(false)));
    assert.equal(findings.length === 0 ? "pass" : "refused", CORPUS[name], `${name}: ${findings.map((f) => f.message).join(" | ")}`);
  }
});

test("the false-refusal report over the corpus is committed and fresh", () => {
  const actual = `${JSON.stringify(frameReport(), null, 2)}\n`;
  if (process.env.UPDATE_FRAME_REPORT === "1") writeFileSync(REPORT_FILE, actual);
  assert.equal(readFileSync(REPORT_FILE, "utf8"), actual, "the report is stale: run this test with UPDATE_FRAME_REPORT=1 and review the diff");
});
