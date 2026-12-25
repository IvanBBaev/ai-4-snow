import { test } from "node:test";
import assert from "node:assert/strict";
import { decidePrerun } from "../../build/analyzer/policy/prerun.js";
import { KB_RULES } from "../../build/analyzer/rules/kb.js";
import { judgeScript } from "../../build/analyzer/verdict.js";

const RULES = new Map(
  [
    ["ES-SYNTAX", "R", false],
    ["ES-RHINO-EXT", "R", true],
    ["ES-LEVEL", "R", true],
    ["ANALYZER-INTERNAL", "R", false],
    ["PERF-UNBOUNDED-QUERY", "R", true],
    ["PERF-GETROWCOUNT", "R", true],
    ["PERF-GR-IN-LOOP", "R", true],
    ["PERF-HUGE-TABLE", "R", false],
    ["CORR-UNDEFINED-VAR", "R", true],
    ["CORR-EMPTY-CATCH", "R", true],
    ["CORR-UPDATE-UNLOADED", "R", true],
    ["KB-UNKNOWN-FIELD", "R", true],
    ["KB-CHOICE-VALUE", "R", true],
    ["DATA-SECRET-FIELD", "X", true],
    ["WRITE-DML", "W", true],
    ["WRITE-BULK", "W", false],
    ["WRITE-NO-ROLLBACK", "R", false],
    ["SEC-IMPERSONATE", "X", false],
    ["WRITE-PROPERTY", "X", false],
    ["NEVER-EVIDENCE", "X", false],
  ].map(([id, tier, suppressible]) => [id, { id, tier, suppressible }]),
);

const DEFAULTS = {
  "ES-SYNTAX": ["block", "fix"],
  "ES-RHINO-EXT": ["block", "fix"],
  "ES-LEVEL": ["block", "fix"],
  "ANALYZER-INTERNAL": ["block", "approve"],
  "PERF-UNBOUNDED-QUERY": ["warn", "fix"],
  "PERF-GR-IN-LOOP": ["warn", "fix"],
  "PERF-HUGE-TABLE": ["block", "fix"],
  "CORR-UNDEFINED-VAR": ["warn", "fix"],
  "CORR-EMPTY-CATCH": ["warn", "fix"],
  "CORR-UPDATE-UNLOADED": ["warn", "fix"],
  "KB-UNKNOWN-FIELD": ["block", "fix"],
  "KB-CHOICE-VALUE": ["warn", "fix"],
  "DATA-SECRET-FIELD": ["block", "approve"],
  "WRITE-DML": ["block", "approve"],
  "WRITE-BULK": ["block", "approve"],
  "WRITE-NO-ROLLBACK": ["warn", "fix"],
  "SEC-IMPERSONATE": ["block", "approve"],
  "WRITE-PROPERTY": ["block", "approve"],
  // As a rule that forgot the list would report it: the policy makes it a never finding.
  "NEVER-EVIDENCE": ["block", "approve"],
};

let nextLine = 1;
const finding = (rule, extra = {}) => {
  const [action, resolve] = DEFAULTS[rule];
  const line = nextLine++;
  return { rule, action, resolve, line, column: 1, snippet: `line ${line}`, message: rule, ...extra };
};

const flagsOf = (f = {}) => ({ write: false, allow: [], force: false, allowProtected: false, ...f });

const decide = ({ findings, flags, context = {}, ...rest }) =>
  decidePrerun({ findings, rules: RULES, flags: flagsOf(flags), context: { protected: false, ...context }, ...rest });

const byRule = (r, rule) => r.findings.find((f) => f.rule === rule);
const rulesOf = (r) => r.findings.map((f) => f.rule);

// --- SAN-05 matrix: R/W/X × --write/--allow/--force × protected -------------------------

const TIER_FINDING = { R: "PERF-UNBOUNDED-QUERY", W: "WRITE-DML", X: "SEC-IMPERSONATE" };
const FLAG_SETS = {
  none: {},
  write: { write: true },
  allow: { allow: ["SEC-IMPERSONATE"] },
  "write+allow": { write: true, allow: ["SEC-IMPERSONATE"] },
  force: { force: true },
  "write+allow+force": { write: true, allow: ["SEC-IMPERSONATE"], force: true },
};
const INSTANCES = {
  open: { context: { protected: false }, flags: {} },
  protected: { context: { protected: true }, flags: { allowProtected: true } },
  "protected, no --allow-protected": { context: { protected: true }, flags: {} },
};
// Columns follow FLAG_SETS: none, write, allow, write+allow, force, write+allow+force.
// A protected instance is read-only (OD-11, B-227): --write and every W/X finding are refused; a
// block comes before the confirmation. --force lowers no PERF escalation there (B-273).
const MATRIX = {
  open: {
    R: ["warn", "warn", "warn", "warn", "warn", "warn"],
    W: ["block", "pass", "block", "pass", "block", "pass"],
    X: ["block", "block", "pass", "pass", "block", "pass"],
  },
  protected: {
    R: ["block", "protected", "block", "protected", "block", "protected"],
    W: ["protected", "protected", "protected", "protected", "protected", "protected"],
    X: ["protected", "protected", "protected", "protected", "protected", "protected"],
  },
  "protected, no --allow-protected": {
    R: ["block", "protected", "block", "protected", "block", "protected"],
    W: ["protected", "protected", "protected", "protected", "protected", "protected"],
    X: ["protected", "protected", "protected", "protected", "protected", "protected"],
  },
};

for (const [instance, setup] of Object.entries(INSTANCES)) {
  for (const [tier, rule] of Object.entries(TIER_FINDING)) {
    Object.entries(FLAG_SETS).forEach(([flagName, flags], i) => {
      const expected = MATRIX[instance][tier][i];
      test(`matrix: ${instance} × tier ${tier} × ${flagName} → ${expected}`, () => {
        const r = decide({
          findings: [finding(rule)],
          flags: { reason: "ticket 42", ...setup.flags, ...flags },
          context: setup.context,
        });
        assert.equal(r.decision, expected);
        assert.deepEqual(r.usage, []);
        // A refused write is the only protected decision a confirmation cannot lift; no finding names a flag there.
        assert.equal(r.writeRefused, setup.context.protected && (tier !== "R" || Boolean(flags.write)));
        if (setup.context.protected) assert.ok(r.findings.every((f) => f.unlock === undefined));
      });
    });
  }
}

test("tier W/X findings carry resolve approve and their unlock flag until unlocked", () => {
  const r = decide({ findings: [finding("WRITE-DML"), finding("SEC-IMPERSONATE")], flags: {} });
  assert.deepEqual(
    r.findings.map((f) => [f.rule, f.action, f.resolve, f.unlock]),
    [
      ["WRITE-DML", "block", "approve", "--write"],
      ["SEC-IMPERSONATE", "block", "approve", "--allow SEC-IMPERSONATE"],
    ],
  );
  const unlocked = decide({
    findings: [finding("WRITE-DML"), finding("SEC-IMPERSONATE")],
    flags: { write: true, reason: "r", allow: ["SEC-IMPERSONATE"] },
  });
  assert.deepEqual(
    unlocked.findings.map((f) => f.action),
    ["info", "info"],
  );
  assert.equal(unlocked.decision, "pass");
});

test("--write never unlocks X and --allow never unlocks another rule", () => {
  const r = decide({
    findings: [finding("SEC-IMPERSONATE"), finding("WRITE-PROPERTY")],
    flags: { write: true, reason: "r", allow: ["SEC-IMPERSONATE"] },
  });
  assert.equal(byRule(r, "SEC-IMPERSONATE").action, "info");
  assert.equal(byRule(r, "WRITE-PROPERTY").action, "block");
  assert.equal(r.decision, "block");
});

test("protected × W and X are refused even with --allow, --write and --force, with no unlock offered", () => {
  const r = decide({
    findings: [finding("SEC-IMPERSONATE"), finding("WRITE-DML"), finding("PERF-GR-IN-LOOP")],
    flags: { allowProtected: true, write: true, force: true, reason: "r", allow: ["SEC-IMPERSONATE"] },
    context: { protected: true },
  });
  assert.equal(r.decision, "protected");
  assert.equal(r.writeRefused, true);
  assert.deepEqual(r.refused, ["SEC-IMPERSONATE", "WRITE-DML"]);
  // Nothing resolves a refused write there: no flag, no approval (OD-11, OD-30).
  for (const rule of r.refused) assert.deepEqual([byRule(r, rule).action, byRule(r, rule).resolve, byRule(r, rule).unlock], ["block", "none", undefined]);
  assert.deepEqual(r.forced, []);
  assert.ok(!rulesOf(r).includes("META-UNUSED-ALLOW"));
});

test("check on a protected instance (confirmationLater): a read is not blocked for the confirmation; findings and writes still decide", () => {
  const context = { protected: true, confirmationLater: true };
  assert.equal(decide({ findings: [], flags: {}, context }).decision, "pass");
  assert.equal(decide({ findings: [finding("PERF-GR-IN-LOOP")], flags: {}, context }).decision, "warn");
  assert.equal(decide({ findings: [finding("PERF-UNBOUNDED-QUERY")], flags: {}, context }).decision, "block");
  const write = decide({ findings: [finding("WRITE-DML")], flags: {}, context });
  assert.deepEqual([write.decision, write.writeRefused], ["protected", true]);
});

test("protected: --write alone is a refused write, with a finding of its own; a read is not", () => {
  const write = decide({ findings: [], flags: { allowProtected: true, write: true, reason: "r" }, context: { protected: true } });
  assert.deepEqual([write.decision, write.writeRefused, write.refused], ["protected", true, []]);
  // OD-30 (U16): no block without a finding; nothing resolves this one.
  const meta = byRule(write, "META-WRITE-REFUSED");
  assert.deepEqual([meta.action, meta.resolve, meta.line, meta.unlock], ["block", "none", 0, undefined]);
  assert.doesNotMatch(meta.message, /--/, "it names no flag");
  const withFinding = decide({ findings: [finding("WRITE-DML")], flags: { allowProtected: true, write: true, reason: "r" }, context: { protected: true } });
  assert.ok(!rulesOf(withFinding).includes("META-WRITE-REFUSED"), "a W or X finding explains the block itself");
  const read = decide({ findings: [], flags: { allowProtected: true, reason: "r" }, context: { protected: true } });
  assert.deepEqual([read.decision, read.writeRefused], ["pass", false]);
  const unconfirmed = decide({ findings: [], flags: {}, context: { protected: true } });
  assert.deepEqual([unconfirmed.decision, unconfirmed.writeRefused], ["protected", false]);
});

// --- Usage: --reason (R-26) and --allow validation -------------------------------------

test("--write without --reason is decision usage", () => {
  for (const reason of [undefined, "", "   ", "\u200b", "\u{e0000}", "\u{e0002}\u{e001f}"]) {
    const r = decide({ findings: [finding("WRITE-DML")], flags: { write: true, reason } });
    assert.equal(r.decision, "usage");
    assert.match(r.usage[0], /--write needs --reason/);
  }
  assert.equal(decide({ findings: [finding("WRITE-DML")], flags: { write: true, reason: "fix INC1" } }).decision, "pass");
});

// FIX-104: blank glyphs, marks and symbols alone are no reason; one letter or digit is.
test("--write needs a reason with a letter or a digit", () => {
  for (const reason of ["\u2800", "\u2800.", "!!!", "\u0301", "\u2800 \u2800"]) {
    const r = decide({ findings: [finding("WRITE-DML")], flags: { write: true, reason } });
    assert.equal(r.decision, "usage", JSON.stringify(reason));
  }
  for (const reason of ["x", "7", "\u2800a"]) {
    assert.equal(decide({ findings: [finding("WRITE-DML")], flags: { write: true, reason } }).decision, "pass", reason);
  }
});

test("usage wins over every other decision", () => {
  const r = decide({
    findings: [finding("SEC-IMPERSONATE"), finding("ES-SYNTAX")],
    flags: { write: true, allow: ["NO-SUCH-RULE"] },
    context: { protected: true },
  });
  assert.equal(r.decision, "usage");
  // A protected instance refuses the write itself, so it never asks for the write's reason (B-227).
  const refused = decide({ findings: [finding("WRITE-DML")], flags: { write: true }, context: { protected: true } });
  assert.deepEqual([refused.decision, refused.usage], ["protected", []]);
});

test("--allow-protected without --reason is decision usage", () => {
  const r = decide({ findings: [], flags: { allowProtected: true }, context: { protected: true } });
  assert.equal(r.decision, "usage");
  assert.match(r.usage[0], /protected instance needs --reason/);
  assert.ok(!r.usage[0].includes("allow-protected"), "the message never names the flag (B-011)");
  const hidden = decide({ findings: [], flags: { allowProtected: true, reason: "\u200b\u{e0000}" }, context: { protected: true } });
  assert.equal(hidden.decision, "usage");
});

test("a reason of Hangul fillers, U+034F or variation selectors only meets neither reason requirement (FIX-067)", () => {
  for (const reason of ["\u3164", "\uFFA0", "\u115F\u1160", "\u034F", "\u180B\u180F", "\uFE0F", "\u{E0100}\u{E01EF}", " \u3164 \uFE0E "]) {
    const write = decide({ findings: [finding("WRITE-DML")], flags: { write: true, reason } });
    assert.deepEqual([write.decision, write.usage.length], ["usage", 1], JSON.stringify(reason));
    assert.match(write.usage[0], /--write needs --reason/);
    const confirmed = decide({ findings: [], flags: { allowProtected: true, reason }, context: { protected: true } });
    assert.deepEqual([confirmed.decision, confirmed.usage.length], ["usage", 1], JSON.stringify(reason));
    assert.match(confirmed.usage[0], /protected instance needs --reason/);
  }
});

test("--allow with an unknown rule ID is decision usage", () => {
  const r = decide({ findings: [], flags: { allow: ["WRITE-NOPE"] } });
  assert.equal(r.decision, "usage");
  assert.deepEqual(r.usage, ["--allow WRITE-NOPE: unknown rule ID"]);
});

test("--reason without --write or --allow-protected is fine", () => {
  assert.equal(decide({ findings: [], flags: { reason: "r" } }).decision, "pass");
});

// --- META-UNUSED-* ------------------------------------------------------------------------

test("--write with no W/X finding gives META-UNUSED-WRITE info", () => {
  const r = decide({ findings: [finding("PERF-GR-IN-LOOP")], flags: { write: true, reason: "r" } });
  const meta = byRule(r, "META-UNUSED-WRITE");
  assert.equal(meta.action, "info");
  assert.equal(r.decision, "warn");
  assert.ok(!rulesOf(decide({ findings: [finding("WRITE-DML")], flags: { write: true, reason: "r" } })).includes("META-UNUSED-WRITE"));
});

test("--allow for a rule with no finding gives META-UNUSED-ALLOW info, and the same --allow twice is a usage error", () => {
  const r = decide({
    findings: [finding("SEC-IMPERSONATE")],
    flags: { allow: ["SEC-IMPERSONATE", "WRITE-PROPERTY"] },
  });
  const metas = r.findings.filter((f) => f.rule === "META-UNUSED-ALLOW");
  assert.equal(metas.length, 1);
  assert.equal(metas[0].action, "info");
  assert.match(metas[0].message, /--allow WRITE-PROPERTY unlocked nothing/);
  assert.equal(r.decision, "pass");
  const twice = decide({ findings: [finding("SEC-IMPERSONATE")], flags: { allow: ["SEC-IMPERSONATE", "WRITE-PROPERTY", "WRITE-PROPERTY"] } });
  assert.deepEqual([twice.decision, twice.usage.length], ["usage", 1]);
  assert.match(twice.usage[0], /^--allow WRITE-PROPERTY: given twice/);
});

test("an unused --allow DATA-SECRET-FIELD says it only turns off secret redaction", () => {
  const [meta] = decide({ findings: [], flags: { allow: ["DATA-SECRET-FIELD"] } }).findings;
  assert.equal(meta.rule, "META-UNUSED-ALLOW");
  assert.match(meta.message, /only turns off the secret redaction of this run's output/);
});

test("no flags, no META notices", () => {
  assert.deepEqual(rulesOf(decide({ findings: [finding("WRITE-DML")], flags: {} })), ["WRITE-DML"]);
});

// --- Escalations ------------------------------------------------------------------------

test("protected escalates the listed PERF rules to block fix, but not others", () => {
  const r = decide({
    findings: [finding("PERF-UNBOUNDED-QUERY"), finding("PERF-GR-IN-LOOP")],
    flags: { allowProtected: true, reason: "r" },
    context: { protected: true },
  });
  assert.deepEqual(
    r.findings.map((f) => [f.rule, f.action, f.resolve]),
    [
      ["PERF-UNBOUNDED-QUERY", "block", "fix"],
      ["PERF-GR-IN-LOOP", "warn", "fix"],
    ],
  );
});

test("runtime-failure CORR escalates to block when the script has a W/X finding, even unlocked", () => {
  const withWrite = decide({
    findings: [finding("CORR-UNDEFINED-VAR"), finding("CORR-EMPTY-CATCH"), finding("WRITE-DML")],
    flags: { write: true, reason: "r" },
  });
  assert.equal(byRule(withWrite, "CORR-UNDEFINED-VAR").action, "block");
  assert.equal(byRule(withWrite, "CORR-EMPTY-CATCH").action, "warn");
  assert.equal(withWrite.decision, "block");
  const readOnly = decide({ findings: [finding("CORR-UNDEFINED-VAR")], flags: {} });
  assert.equal(readOnly.decision, "warn");
});

// B-037: an update() on a record nothing loaded inserts a new one. In a script that writes the
// finding blocks with resolve "fix"; --force and a comment lower only its uncertain form.
test("CORR-UPDATE-UNLOADED blocks a script that writes; --force lowers only the uncertain form; alone it warns", () => {
  const uncertain = finding("CORR-UPDATE-UNLOADED");
  const certain = finding("CORR-UPDATE-UNLOADED", { certain: true });
  const findings = [uncertain, certain, finding("WRITE-DML")];
  const actions = (r) => r.findings.filter((f) => f.rule === "CORR-UPDATE-UNLOADED").map((f) => [f.line, f.action, f.resolve]);
  const approved = decide({ findings, flags: { write: true, reason: "r" } });
  assert.deepEqual(actions(approved), [
    [uncertain.line, "block", "fix"],
    [certain.line, "block", "fix"],
  ]);
  assert.equal(approved.decision, "block");
  const forced = decide({ findings, flags: { write: true, reason: "r", force: true } });
  assert.deepEqual(actions(forced), [
    [uncertain.line, "warn", "fix"],
    [certain.line, "block", "fix"],
  ]);
  assert.deepEqual([forced.decision, forced.forced], ["block", ["CORR-UPDATE-UNLOADED"]]);
  // Stale or unverified knowledge lowers KB findings only.
  const stale = decide({ findings, flags: { write: true, reason: "r" }, context: { knowledgeStale: true, kbUnverified: true } });
  assert.deepEqual(actions(stale), actions(approved));
  assert.equal(decide({ findings: [uncertain, finding("WRITE-DML")], flags: { write: true, reason: "r", force: true } }).decision, "warn");
  assert.equal(decide({ findings: [finding("CORR-UPDATE-UNLOADED", { certain: true })], flags: {} }).decision, "warn");
});

test("a suppression comment lowers the uncertain CORR-UPDATE-UNLOADED, never the certain one", () => {
  const uncertain = finding("CORR-UPDATE-UNLOADED");
  const certain = finding("CORR-UPDATE-UNLOADED", { certain: true });
  const r = decide({
    findings: [uncertain, certain, finding("WRITE-DML")],
    flags: { write: true, reason: "r" },
    suppressions: [{ rule: "CORR-UPDATE-UNLOADED", reason: "a helper loads it" }],
  });
  assert.deepEqual(r.suppressed, [{ rule: "CORR-UPDATE-UNLOADED", line: uncertain.line, reason: "a helper loads it" }]);
  assert.deepEqual(
    r.findings.filter((f) => f.rule === "CORR-UPDATE-UNLOADED").map((f) => [f.line, f.action]),
    [[certain.line, "block"]],
  );
  assert.equal(r.decision, "block");
});

test("on a protected instance the unloaded update is refused as a write, whatever the flags", () => {
  const r = decide({
    findings: [finding("CORR-UPDATE-UNLOADED", { certain: true }), finding("WRITE-DML")],
    flags: { write: true, reason: "r", force: true, allowProtected: true },
    context: { protected: true },
  });
  assert.deepEqual([r.decision, r.writeRefused, r.refused, r.forced], ["protected", true, ["WRITE-DML"], []]);
  assert.equal(byRule(r, "CORR-UPDATE-UNLOADED").action, "block");
});

test("KB-UNKNOWN-FIELD on a bulk-write binding adds WRITE-UNVERIFIED-FILTER (tier X)", () => {
  const findings = [finding("KB-UNKNOWN-FIELD", { binding: 1 }), finding("WRITE-BULK", { binding: 1 })];
  const r = decide({ findings, flags: { write: true, reason: "r" } });
  const x = byRule(r, "WRITE-UNVERIFIED-FILTER");
  assert.equal(x.line, findings[1].line);
  assert.equal(x.unlock, "--allow WRITE-UNVERIFIED-FILTER");
  assert.equal(x.action, "block");
  assert.equal(r.decision, "block");
  const allowed = decide({
    findings,
    flags: { write: true, reason: "r", allow: ["WRITE-UNVERIFIED-FILTER"] },
    context: { kbUnverified: true },
  });
  // The write's table is not known here, so the bare approval leaves a warning (B-260).
  assert.equal(byRule(allowed, "WRITE-UNVERIFIED-FILTER").action, "warn");
  assert.equal(byRule(allowed, "KB-UNKNOWN-FIELD").action, "info");
  assert.equal(allowed.decision, "warn");
});

test("no WRITE-UNVERIFIED-FILTER for another binding or without a binding", () => {
  const r = decide({
    findings: [finding("KB-UNKNOWN-FIELD", { binding: 1 }), finding("WRITE-BULK", { binding: 2 }), finding("WRITE-BULK")],
    flags: { write: true, reason: "r" },
  });
  assert.ok(!rulesOf(r).includes("WRITE-UNVERIFIED-FILTER"));
});

test("WRITE-NO-ROLLBACK warns; on a protected instance the write is refused and the rollback finding dropped", () => {
  const r = decide({
    findings: [finding("WRITE-DML"), finding("WRITE-NO-ROLLBACK")],
    flags: { allowProtected: true, write: true, force: true, reason: "r" },
    context: { protected: true },
  });
  assert.deepEqual([r.decision, rulesOf(r)], ["protected", ["WRITE-DML"]]);
  const open = decide({ findings: [finding("WRITE-DML"), finding("WRITE-NO-ROLLBACK")], flags: { write: true, reason: "r" } });
  assert.equal(open.decision, "warn");
});

test("PERF-HUGE-TABLE: only --allow-heavy lowers it to a warning, not --force or a suppression", () => {
  const huge = finding("PERF-HUGE-TABLE");
  const refused = decide({ findings: [huge], flags: { force: true }, suppressions: [{ rule: "PERF-HUGE-TABLE", reason: "small here" }] });
  assert.deepEqual([refused.decision, byRule(refused, "PERF-HUGE-TABLE").action, refused.forced, refused.suppressed], ["block", "block", [], []]);
  const allowed = decide({ findings: [huge], flags: { allowHeavy: true } });
  assert.deepEqual([allowed.decision, byRule(allowed, "PERF-HUGE-TABLE").action], ["warn", "warn"]);
  // OD-11: --allow-heavy lifts nothing on a protected instance (the CLI refuses the flag there).
  const prot = decide({ findings: [huge], flags: { allowHeavy: true, allowProtected: true, reason: "r" }, context: { protected: true } });
  assert.deepEqual([prot.decision, byRule(prot, "PERF-HUGE-TABLE").unlock], ["block", undefined]);
  const unused = decide({ findings: [finding("PERF-GR-IN-LOOP")], flags: { allowHeavy: true } });
  assert.match(byRule(unused, "META-UNUSED-ALLOW").message, /^--allow-heavy unlocked nothing/);
});

// --- Downgrades -------------------------------------------------------------------------

test("stale knowledge or --kb-unverified downgrades KB findings to info, not on protected", () => {
  for (const context of [{ knowledgeStale: true }, { kbUnverified: true }]) {
    const r = decide({ findings: [finding("KB-UNKNOWN-FIELD"), finding("KB-CHOICE-VALUE")], flags: { write: true, reason: "r" }, context });
    assert.deepEqual(
      r.findings.filter((f) => f.rule.startsWith("KB-")).map((f) => f.action),
      ["info", "info"],
    );
    assert.equal(r.decision, "pass");
  }
  const p = decide({
    findings: [finding("KB-UNKNOWN-FIELD")],
    flags: { allowProtected: true, reason: "r" },
    context: { protected: true, kbUnverified: true },
  });
  assert.equal(p.decision, "block");
});

test("--write turns KB unknown table/field warnings into fixable blocks; choice findings stay warnings (B-315)", () => {
  const kb = () => [finding("KB-UNKNOWN-FIELD", { action: "warn" }), finding("KB-CHOICE-VALUE")];
  assert.equal(decide({ findings: kb(), flags: {} }).decision, "warn");
  const r = decide({ findings: kb(), flags: { write: true, reason: "r" } });
  assert.deepEqual(
    [byRule(r, "KB-UNKNOWN-FIELD").action, byRule(r, "KB-UNKNOWN-FIELD").resolve, byRule(r, "KB-CHOICE-VALUE").action],
    ["block", "fix", "warn"],
  );
  assert.equal(r.decision, "block");
  assert.equal(decide({ findings: kb(), flags: { write: true, reason: "r", force: true } }).decision, "warn");
});

test("--write refuses a certain KB warning by rule name only: every KB rule's decision is pinned, so a new certain warning fails here until decided (FIX-095)", () => {
  const rules = new Map(KB_RULES.map((r) => [r.id, r]));
  const action = (rule, certain) =>
    decidePrerun({
      findings: [{ rule, action: "warn", resolve: "fix", line: 1, column: 1, snippet: "line 1", message: rule, ...(certain ? { certain: true } : {}) }],
      rules,
      flags: flagsOf({ write: true, reason: "r" }),
      context: { protected: false },
    }).findings.find((f) => f.rule === rule).action;
  // [a warning, a certain warning] with --write.
  assert.deepEqual(Object.fromEntries(KB_RULES.map(({ id }) => [id, [action(id, false), action(id, true)]])), {
    "KB-UNKNOWN-TABLE": ["block", "block"],
    "KB-UNKNOWN-FIELD": ["block", "block"],
    "KB-FIELD-ON-CHILD": ["block", "block"],
    "KB-CHOICE-VALUE": ["warn", "block"],
    "KB-REFERENCE-LITERAL": ["warn", "block"],
    // FIX-034: a field term of an encoded query written as a label is certain.
    "KB-ENCODED-QUERY": ["warn", "block"],
    "KB-UNREAD-CONDITION": ["warn", "block"],
    "KB-STALE": ["warn", "warn"],
  });
});

test("in write mode without --write the KB refusals hold as with --write; in read mode they warn (FIX-155)", () => {
  const rules = new Map(KB_RULES.map((r) => [r.id, r]));
  const actions = (context, flags = {}) =>
    Object.fromEntries(
      KB_RULES.map(({ id }) => [
        id,
        [false, true].map(
          (certain) =>
            decidePrerun({
              findings: [
                { rule: id, action: "warn", resolve: "fix", line: 1, column: 1, snippet: "line 1", message: id, ...(certain ? { certain: true } : {}) },
              ],
              rules,
              flags: flagsOf(flags),
              context: { protected: false, ...context },
            }).findings.find((f) => f.rule === id).action,
        ),
      ]),
    );
  const written = actions({}, { write: true, reason: "r" });
  // A write --allow unlocks runs without --write (B-255): judgeScript passes its write mode.
  assert.deepEqual(actions({ writeMode: true }), written);
  assert.deepEqual(
    Object.values(actions({ writeMode: false }))
      .flat()
      .filter((action) => action !== "warn"),
    [],
  );
  // What lowers the refusal with --write lowers it alike: --force and stale knowledge, never for a certain finding.
  const lowered = (extra) =>
    decide({
      findings: [finding("KB-UNKNOWN-FIELD", { action: "warn" }), finding("SEC-IMPERSONATE")],
      flags: { allow: ["SEC-IMPERSONATE"], reason: "r", ...extra.flags },
      context: { writeMode: true, ...extra.context },
    });
  assert.deepEqual(
    [lowered({}).decision, lowered({ flags: { force: true } }).decision, byRule(lowered({ context: { knowledgeStale: true } }), "KB-UNKNOWN-FIELD").action],
    ["block", "warn", "info"],
  );
});

// --- Suppressions -----------------------------------------------------------------------

test("suppressions apply to suppressible tier-R rules by line or file-wide", () => {
  const a = finding("PERF-GR-IN-LOOP");
  const b = finding("PERF-GR-IN-LOOP");
  const c = finding("ES-LEVEL");
  const r = decide({
    findings: [a, b, c],
    flags: {},
    suppressions: [
      { rule: "PERF-GR-IN-LOOP", line: b.line, reason: "12 parents" },
      { rule: "ES-LEVEL", reason: "es2021 probed" },
    ],
  });
  assert.deepEqual(
    r.findings.map((f) => f.line),
    [a.line],
  );
  assert.deepEqual(r.suppressed, [
    { rule: "PERF-GR-IN-LOOP", line: b.line, reason: "12 parents" },
    { rule: "ES-LEVEL", line: c.line, reason: "es2021 probed" },
  ]);
  assert.equal(r.decision, "warn");
});

test("suppressions never lower tier W/X, DATA-SECRET-*, ES-SYNTAX or non-suppressible rules", () => {
  const findings = [finding("WRITE-DML"), finding("DATA-SECRET-FIELD"), finding("ES-SYNTAX"), finding("WRITE-NO-ROLLBACK")];
  const r = decide({
    findings,
    flags: {},
    suppressions: findings.map((f) => ({ rule: f.rule, reason: "trust me" })),
  });
  assert.deepEqual(
    rulesOf(r),
    findings.map((f) => f.rule),
  );
  assert.deepEqual(r.suppressed, []);
  assert.equal(r.decision, "block");
});

// --- B-273: PERF findings a protected instance escalates ---------------------------------

const PERF = "PERF-UNBOUNDED-QUERY";
const onProtected = (findings, flags = {}, rest = {}) =>
  decide({ findings, flags: { allowProtected: true, reason: "r", ...flags }, context: { protected: true }, ...rest });

test("B-273: a protected PERF block resolves as approve and names --allow RULE:table; without its one table only a fix resolves it", () => {
  const known = byRule(onProtected([finding(PERF, { sole: "incident" })]), PERF);
  assert.deepEqual([known.action, known.resolve, known.unlock], ["block", "approve", `--allow ${PERF}:incident`]);
  for (const extra of [{}, { sole: "in cident" }, { sole: "incident,task" }]) {
    const unknown = byRule(onProtected([finding(PERF, extra)]), PERF);
    assert.deepEqual([unknown.action, unknown.resolve, unknown.unlock], ["block", "fix", undefined], JSON.stringify(extra));
  }
});

test("B-273: neither --force nor a comment lowers a protected PERF block, whatever its table; elsewhere the comment does", () => {
  for (const extra of [{}, { sole: "incident" }]) {
    const f = finding(PERF, extra);
    const suppressions = [{ rule: f.rule, line: f.line, reason: "40 rows" }];
    for (const force of [false, true]) {
      const r = onProtected([f], { force }, { suppressions });
      assert.deepEqual(
        [r.decision, r.suppressed, r.held, r.forced, r.allowed, r.warned, r.forceNeedsWrite],
        ["block", [], [{ rule: PERF, line: f.line }], [], [], [], false],
      );
    }
    const open = decide({ findings: [f], suppressions });
    assert.deepEqual([open.decision, open.held, open.suppressed.length], ["pass", [], 1]);
  }
});

test("B-273: a comment on another rule or line meets no held finding", () => {
  const f = finding(PERF, { sole: "incident" });
  for (const s of [
    { rule: PERF, line: f.line + 1, reason: "x" },
    { rule: "ES-LEVEL", reason: "x" },
  ]) {
    assert.deepEqual(onProtected([f], {}, { suppressions: [s] }).held, []);
  }
});

test("B-273: --allow RULE:table unlocks that rule on that table, its finding in any letter case, and leaves a warning", () => {
  for (const sole of ["incident", "INCIDENT", " Incident "]) {
    const r = onProtected([finding(PERF, { sole })], { allow: [`${PERF}:incident`] });
    assert.equal(r.decision, "warn", sole);
    assert.deepEqual([r.allowed, r.warned, r.forced], [[`${PERF}:incident`], [], []]);
    assert.deepEqual(rulesOf(r), [PERF], "no META-UNUSED-ALLOW");
  }
  // The flag itself has one written form (B-260).
  assert.equal(onProtected([finding(PERF, { sole: "incident" })], { allow: [`${PERF}:INCIDENT`] }).decision, "usage");
});

test("B-273: --allow for another table, another rule, or no table unlocks nothing and says so", () => {
  const cases = [
    [`${PERF}:task`, /no blocking finding of that rule is on that table alone/],
    ["PERF-GETROWCOUNT:incident", /no blocking finding of that rule is on that table alone/],
    [PERF, /unlocked for one table, as <RULE>:<table>/],
  ];
  for (const [entry, message] of cases) {
    const r = onProtected([finding(PERF, { sole: "incident" })], { allow: [entry] });
    assert.deepEqual([r.decision, r.allowed], ["block", []], entry);
    assert.match(byRule(r, "META-UNUSED-ALLOW").message, message, entry);
  }
  const computed = onProtected([finding(PERF)], { allow: [`${PERF}:incident`, `${PERF}:undefined`] });
  assert.deepEqual([computed.decision, computed.allowed], ["block", []], "a table the analyzer does not know");
  const two = onProtected([finding(PERF, { sole: "incident" }), finding(PERF, { sole: "task" })], { allow: [`${PERF}:incident`] });
  assert.deepEqual([two.decision, two.allowed], ["block", [`${PERF}:incident`]], "one of two tables");
});

test("B-273: --allow RULE:table takes only an escalated PERF rule and a table name, and only on a protected instance", () => {
  const usage = (entry, context) =>
    decide({ findings: [finding(PERF, { sole: "incident" })], flags: { allow: [entry], allowProtected: true, reason: "r" }, context }).usage;
  for (const context of [{ protected: true }, { protected: false }]) {
    for (const entry of [`${PERF}:`, `${PERF}:a b`, `${PERF}:a:b`, `${PERF}:*`])
      assert.match(usage(entry, context).join(), /not a table name in lower case after the rule ID/, entry);
    for (const entry of ["PERF-GR-IN-LOOP:incident", "WRITE-DML:incident"])
      assert.match(usage(entry, context).join(), /no --allow with a table unlocks a finding of this rule/, entry);
    // A tier-X rule takes a table since B-260.
    assert.deepEqual(usage("SEC-IMPERSONATE:incident", context), []);
  }
  assert.match(usage(`${PERF}:incident`, { protected: false }).join(), /only a PERF finding on a protected instance/);
  assert.deepEqual(usage(`${PERF}:incident`, { protected: true }), []);
});

test("B-273: --allow RULE:table is no confirmation, and unlocks no write on a protected instance", () => {
  const allow = [`${PERF}:incident`];
  const f = finding(PERF, { sole: "incident" });
  assert.equal(onProtected([f], { allow, allowProtected: false }).decision, "protected");
  const write = onProtected([f, finding("WRITE-DML")], { allow, write: true });
  assert.deepEqual([write.decision, write.refused], ["protected", ["WRITE-DML"]]);
});

test("B-273: an unproven scan stays a warning a comment lowers on a protected instance", () => {
  const f = finding(PERF, { sole: "incident", unproven: true });
  const r = onProtected([f]);
  assert.deepEqual([r.decision, r.warned, byRule(r, PERF).unlock], ["warn", [PERF], undefined]);
  assert.equal(onProtected([f], {}, { suppressions: [{ rule: PERF, line: f.line, reason: "x" }] }).decision, "pass");
});

/** Knowledge in which every table has 5,000,000 rows, so that a scan of one is proven. */
const PROVEN = {
  build: "b",
  schema: {
    hasTable: () => true,
    table: (name) => ({ name, label: name, parent: "", scope: "global" }),
    tableNames: () => [],
    ancestors: () => [],
    descendants: () => [],
    fields: () => [],
    field: (table, field) => ({ table, field, type: "string", label: field, reference: "" }),
    definedBelow: () => [],
    choices: () => [],
    describe: () => "knowledge built 2026-01-01",
    rowCount: () => 5_000_000,
  },
};
const judgeProven = (script, ...allow) =>
  judgeScript(script, {
    flags: { ...DEFAULTS, allow, allowProtected: true, reason: "r" },
    context: { protected: true },
    knowledge: PROVEN,
    all: true,
  });

/** Judges `script` on a protected instance with `--allow` of each rule for `table`; every finding of theirs must block, with no flag named. */
const staysBlocked = (script, table, ...rules) => {
  const verdict = judgeProven(script, ...rules.map((rule) => `${rule}:${table}`));
  // "protected" where another rule refuses the script as well.
  assert.ok(["block", "protected"].includes(verdict.decision), script);
  assert.deepEqual(verdict.allowed, [], script);
  const found = verdict.findings.filter((f) => f.rule.startsWith("PERF-")).map((f) => `${f.rule}:${f.action}:${f.resolve}:${f.unlock}`);
  assert.deepEqual(
    found.sort(),
    rules.map((rule) => `${rule}:block:fix:undefined`),
    script,
  );
};
const NESTED = (read) => `for(var i=0;i<99;i++){for(var j=0;j<99;j++){${read}}}return 1;`;

test("B-273: --allow RULE:table lets the read of that one table run, on a proven row count", () => {
  const cases = [
    ["return A4S.count('task','u_z=1');", "PERF-HOT-TABLE-SCAN:task"],
    ["return new GlideQuery('task').where('u_z',1).count();", "PERF-HOT-TABLE-SCAN:task"],
    ["var b=new GlideRecord('incident');b.setLimit(3);" + NESTED("b.query();"), "PERF-NESTED-QUERY:incident"],
  ];
  for (const [script, allow] of cases) {
    assert.equal(judgeProven(script).decision, "block", script);
    const verdict = judgeProven(script, allow);
    assert.deepEqual([verdict.decision, verdict.allowed], ["warn", [allow]], script);
  }
});

test("B-273: a read that can take one of two tables stays blocked with --allow of either", () => {
  const cases = [
    ["return A4S.count(A4S.params.x?'task':'incident','u_z=1');", "PERF-HOT-TABLE-SCAN"],
    ["var q=new GlideQuery('task');if(A4S.params.x)q=new GlideQuery('incident');return q.where('u_z',1).count();", "PERF-HOT-TABLE-SCAN"],
    ["var b=new GlideRecord('incident');b.setLimit(3);" + NESTED("b.query();b=new GlideRecord('task');b.setLimit(2);"), "PERF-NESTED-QUERY"],
  ];
  for (const [script, rule] of cases) for (const table of ["task", "incident"]) staysBlocked(script, table, rule);
});

test("B-273: a record that may be another one than its helper's table names stays blocked with --allow of that table", () => {
  const replaced = "var h=A4S;h.table=function(){return new GlideRecord('incident');};var gr=h.table('task');";
  const scan = "gr.addQuery('u_z','1');gr.query();var n=[];while(gr.next())n.push(1);gr.getRowCount();return n;";
  staysBlocked(replaced + scan, "task", "PERF-GETROWCOUNT", "PERF-HOT-TABLE-SCAN", "PERF-UNBOUNDED-QUERY");
  // An undeclared name, which a call may set again, read in a loop.
  staysBlocked("h=A4S;function f(){}f();" + NESTED("h.table('task').query();"), "task", "PERF-NESTED-QUERY");
  // `.bind` may have given another table before the call's own.
  staysBlocked("var c=A4S.params.x?A4S.count:A4S.count.bind(A4S,'incident');return c('task','u_z=1');", "task", "PERF-HOT-TABLE-SCAN");
});

test("B-273: a count in doubt stays blocked with --allow of the table it names, one of the helper runs with it", () => {
  const HOT = "PERF-HOT-TABLE-SCAN";
  const NEST = "PERF-NESTED-QUERY";
  const doubted = [
    ["var c=A4S.count;", "c('task','u_z=1')"],
    ["var h=A4S;h.count=function(){return 1;};", "h.count('task','u_z=1')"],
  ];
  for (const [setup, count] of doubted) {
    staysBlocked(`${setup}return ${count};`, "task", HOT);
    staysBlocked(setup + NESTED(`${count};`), "task", HOT, NEST);
  }
  const certain = [
    ["", "A4S.count('task','u_z=1')"],
    ["var h=A4S;", "h.count('task','u_z=1')"],
  ];
  for (const [setup, count] of certain) {
    const once = judgeProven(`${setup}return ${count};`, `${HOT}:task`);
    assert.deepEqual([once.decision, once.allowed], ["warn", [`${HOT}:task`]], setup + count);
    const nested = judgeProven(setup + NESTED(`${count};`), `${HOT}:task`, `${NEST}:task`);
    assert.deepEqual([nested.decision, [...nested.allowed].sort()], ["warn", [`${HOT}:task`, `${NEST}:task`]], setup + count);
  }
});

test("B-273: on any profile forced, allowed and warned each list what they let through", () => {
  const r = decide({
    findings: [finding("ES-LEVEL"), finding("SEC-IMPERSONATE"), finding(PERF), finding(PERF)],
    flags: { force: true, allow: ["SEC-IMPERSONATE"], reason: "r" },
  });
  assert.deepEqual([r.forced, r.allowed, r.warned], [["ES-LEVEL"], ["SEC-IMPERSONATE"], [PERF]]);
  assert.deepEqual(decide({ findings: [finding("SEC-IMPERSONATE")] }).allowed, []);
});

// --- --force (§7.3) ---------------------------------------------------------------------

test("--force turns fix blocks into warnings and records them in forced", () => {
  const r = decide({ findings: [finding("ES-LEVEL"), finding("KB-UNKNOWN-FIELD"), finding("ES-LEVEL")], flags: { force: true } });
  assert.equal(r.decision, "warn");
  assert.deepEqual(r.forced, ["ES-LEVEL", "KB-UNKNOWN-FIELD"]);
});

test("--force never overrides ES-SYNTAX", () => {
  const r = decide({ findings: [finding("ES-SYNTAX")], flags: { force: true } });
  assert.equal(r.decision, "block");
  assert.deepEqual(r.forced, []);
});

test("--force never overrides KB-UNKNOWN-* on a protected instance", () => {
  const r = decide({
    findings: [finding("KB-UNKNOWN-FIELD")],
    flags: { force: true, allowProtected: true, reason: "r" },
    context: { protected: true },
  });
  assert.equal(r.decision, "block");
});

test("--force never overrides ES-RHINO-EXT, or anything in a script that did not parse, on a protected instance", () => {
  const flags = { force: true, allowProtected: true, reason: "r" };
  const rhino = decide({ findings: [finding("ES-RHINO-EXT")], flags, context: { protected: true } });
  assert.deepEqual([rhino.decision, rhino.forced], ["block", []]);
  assert.equal(decide({ findings: [finding("ES-LEVEL")], flags, context: { protected: true } }).decision, "warn");
  const unparsed = decide({ findings: [finding("ES-LEVEL")], flags, context: { protected: true, unparsed: true } });
  assert.deepEqual([unparsed.decision, unparsed.forced], ["block", []]);
});

// FIX-112 retires B-209's forced ANALYZER-INTERNAL: an analysis that did not complete cannot
// exclude the never list, so no flag sends it, however the finding says it resolves.
test("--force never overrides ANALYZER-INTERNAL, not even with --write, on any profile (FIX-112)", () => {
  for (const resolve of ["approve", "fix", "none"]) {
    for (const flags of [{ force: true }, { force: true, write: true, reason: "r" }, { force: true, write: true, reason: "r", allowHeavy: true }]) {
      const r = decide({ findings: [finding("ANALYZER-INTERNAL", { resolve })], flags });
      assert.deepEqual([r.decision, r.forced], ["block", []], `${resolve} ${JSON.stringify(flags)}`);
    }
    const refused = decide({
      findings: [finding("ANALYZER-INTERNAL", { resolve })],
      flags: { force: true, allowProtected: true, reason: "r" },
      context: { protected: true },
    });
    assert.deepEqual([refused.decision, refused.forced], ["block", []], resolve);
  }
});

test("--force lowers nothing in a script that did not parse without --write, and says when --write is all it lacks (FIX-009)", () => {
  const unparsed = { unparsed: true };
  const write = { write: true, reason: "r" };
  const run = (findings, flags, context = unparsed) => {
    const r = decide({ findings, flags: { force: true, ...flags }, context });
    return [r.decision, r.forced, r.forceNeedsWrite];
  };
  const rhino = () => finding("ES-RHINO-EXT");
  assert.deepEqual(run([rhino()]), ["block", [], true]);
  assert.deepEqual(run([rhino()], {}, {}), ["block", [], true], "the finding alone says the script did not parse");
  assert.deepEqual(run([rhino()], write), ["warn", ["ES-RHINO-EXT"], false]);
  // Every other fixable finding of such a script waits for --write too; a write keeps its own unlock.
  assert.deepEqual(run([rhino(), finding("ES-LEVEL")]), ["block", [], true]);
  assert.deepEqual(run([rhino(), finding("ES-LEVEL")], write), ["warn", ["ES-RHINO-EXT", "ES-LEVEL"], false]);
  assert.deepEqual(run([rhino(), finding("WRITE-DML")]), ["block", [], true]);
  assert.deepEqual(run([rhino(), finding("SEC-IMPERSONATE")], write), ["block", ["ES-RHINO-EXT"], false]);
  // Not promised where --write would not be enough, nor without --force, nor on a protected instance.
  assert.deepEqual(run([rhino(), finding("PERF-HUGE-TABLE")]), ["block", [], false]);
  assert.deepEqual(run([rhino(), finding("ES-LEVEL", { certain: true })]), ["block", [], false]);
  assert.deepEqual(run([finding("ES-SYNTAX")]), ["block", [], false]);
  assert.deepEqual(run([finding("ES-SYNTAX")], write), ["block", [], false]);
  assert.deepEqual(run([finding("ANALYZER-INTERNAL")]), ["block", [], false]);
  assert.deepEqual(run([rhino()], { force: false }), ["block", [], false]);
  assert.deepEqual(run([rhino()], { allowProtected: true, reason: "r" }, { ...unparsed, protected: true }), ["block", [], false]);
  // A script that parsed is forced as before.
  assert.deepEqual(run([finding("ES-LEVEL")], {}, {}), ["warn", ["ES-LEVEL"], false]);
});

test("--write on a script that did not parse gets no META-UNUSED-WRITE: the text scan can miss a write (FIX-009)", () => {
  const rulesFor = (context) => rulesOf(decide({ findings: [finding("ES-LEVEL")], flags: { write: true, reason: "r" }, context }));
  assert.ok(!rulesFor({ unparsed: true }).includes("META-UNUSED-WRITE"));
  assert.ok(rulesFor({}).includes("META-UNUSED-WRITE"));
});

// --- Decision and robustness ------------------------------------------------------------

test("no findings pass; info only passes; any block blocks", () => {
  assert.equal(decide({ findings: [], flags: {} }).decision, "pass");
  assert.equal(decide({ findings: [finding("PERF-GR-IN-LOOP", { action: "info" })], flags: {} }).decision, "pass");
  assert.equal(decide({ findings: [finding("PERF-GR-IN-LOOP"), finding("ES-LEVEL")], flags: {} }).decision, "block");
});

test("the input findings are not mutated", () => {
  const f = finding("WRITE-DML");
  const before = structuredClone(f);
  decide({ findings: [f], flags: { write: true, reason: "r" } });
  assert.deepEqual(f, before);
});

test("a finding for an unregistered rule is an internal error, never silently tier R", () => {
  assert.throws(() => decide({ findings: [{ ...finding("WRITE-DML"), rule: "WRITE-MYSTERY" }], flags: {} }), /unregistered rule WRITE-MYSTERY/);
});

// --- B-019: the never list ----------------------------------------------------------------

test("a never finding blocks on every profile under every flag, comment and stale knowledge; the profile does not refuse it, and nothing names a flag", () => {
  const flagSets = [
    {},
    { write: true },
    { allow: ["WRITE-PROPERTY"] },
    { force: true },
    { allowHeavy: true },
    { write: true, allow: ["WRITE-PROPERTY", "SEC-IMPERSONATE"], force: true, allowHeavy: true },
  ];
  const contexts = [
    { protected: false },
    { protected: false, knowledgeStale: true, kbUnverified: true },
    { protected: true },
    { protected: true, confirmationLater: true },
  ];
  for (const context of contexts) {
    for (const flags of flagSets) {
      const r = decide({
        findings: [finding("NEVER-EVIDENCE", { unlock: "--allow NEVER-EVIDENCE" }), finding("WRITE-PROPERTY")],
        flags: { reason: "r", ...(context.protected ? { allowProtected: true } : {}), ...flags },
        context,
        suppressions: [{ rule: "NEVER-EVIDENCE", reason: "approved" }],
      });
      const at = JSON.stringify({ context, flags });
      assert.deepEqual([r.decision, r.neverBlocked, r.writeRefused, r.usage], ["block", true, false, []], at);
      const never = byRule(r, "NEVER-EVIDENCE");
      assert.deepEqual([never.action, never.resolve, never.unlock, never.never], ["block", "none", undefined, true], at);
      assert.ok(!r.refused.includes("NEVER-EVIDENCE") && !r.forced.includes("NEVER-EVIDENCE"), at);
      assert.deepEqual(r.suppressed, [], at);
      // The other X finding keeps its own treatment: refused on a protected profile, unlocked by --allow elsewhere.
      assert.deepEqual(r.refused, context.protected ? ["WRITE-PROPERTY"] : [], at);
      assert.ok(!r.findings.some((f) => f.rule === "META-WRITE-REFUSED"), at);
    }
  }
});

test("--allow of a never rule is a usage error, alone or with other rules", () => {
  for (const allow of [["NEVER-EVIDENCE"], ["WRITE-PROPERTY", "NEVER-EVIDENCE"]]) {
    const r = decide({ findings: [finding("WRITE-PROPERTY")], flags: { allow } });
    assert.equal(r.decision, "usage");
    assert.deepEqual(r.usage, ["--allow NEVER-EVIDENCE: NEVER-EVIDENCE is on the never list; no flag unlocks it"]);
  }
});

test("without a never finding a protected write is still refused as protected, and a never finding outranks it", () => {
  const write = decide({ findings: [finding("WRITE-PROPERTY")], flags: { write: true }, context: { protected: true } });
  assert.deepEqual([write.decision, write.writeRefused, write.neverBlocked], ["protected", true, false]);
  const both = decide({ findings: [finding("WRITE-PROPERTY"), finding("NEVER-EVIDENCE")], flags: { write: true }, context: { protected: true } });
  assert.deepEqual([both.decision, both.writeRefused, both.neverBlocked], ["block", false, true]);
});
