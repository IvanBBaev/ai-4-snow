// B-947 (OD-53 I4-U20, I4-U3, I4-U4, I4-Q13; OD-42 D6): what is refused inside a story frame. A
// rule of the catalogue with `frame: "never"` is refused like a row of the never list, one with
// `frame: "refuse"` with its own text, and each row of scope `frame` by its rule. The table below is
// rule x frame x flags: each script under every combination of the flags and of every form of the
// suppression comment, on unprotected and protected profiles, in a well-formed frame and in each
// malformed one. A rule marked for a frame without a row in the table fails the first test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decidePrerun } from "../../build/analyzer/policy/prerun.js";
import { judgeScript, nextStep, RULE_CATALOG } from "../../build/analyzer/verdict.js";
import { NEVER_LIST, neverRows, neverRules } from "../../build/never/index.js";
import { allowOf, approvalsFor, approvalsOf } from "../support/approve.mjs";

const VERSION = NEVER_LIST.version;
const FRAME = Object.freeze({ id: "x_acme_frame_0001", neverVersion: VERSION });
/** Frames no caller should build: each one is a frame, never "no frame". */
const MALFORMED = {
  null: null,
  false: false,
  "an empty text": "",
  empty: {},
  "no id": { neverVersion: VERSION },
  "no version": { id: "x_acme_frame_0001" },
  "a version in a string": { id: "x_acme_frame_0001", neverVersion: String(VERSION) },
  "version 0": { id: "x_acme_frame_0001", neverVersion: 0 },
  "a version that is no number": { id: "x_acme_frame_0001", neverVersion: NaN },
};

const flagsOf = (over = {}) => ({ write: false, allow: [], force: false, allowProtected: false, ...over });
const judge = (script, flags = {}, context = {}) =>
  judgeScript(script, { flags: flagsOf(flags), context: { protected: false, ...context }, includeInfo: true, all: true });
const of = (verdict, rule) => verdict.findings.filter((f) => f.rule === rule);

const OPEN = "var gr = new GlideRecord('x_acme_request');\ngr.initialize();\n";

/** Each rule: how a frame refuses it (`row`: by a row of scope `frame`), what the refusal says, and the scripts. */
const TABLE = {
  "WRITE-AUTOSYSFIELDS": {
    kind: "never",
    text: /never list/,
    scripts: [
      `${OPEN}gr.autoSysFields(false);\ngr.insert();`,
      // An argument the analyzer does not resolve counts as false.
      `${OPEN}gr.autoSysFields(A4S.params.keep);\ngr.insert();`,
      `${OPEN}gr.autoSysFields();\ngr.insert();`,
      `${OPEN}var again = gr;\nagain['auto' + 'SysFields'](false);\ngr.insert();`,
      `${OPEN}gr.autoSysFields.call(gr, false);\ngr.insert();`,
      `${OPEN}function quiet(r) {\n  r.autoSysFields(false);\n}\nquiet(gr);\ngr.insert();`,
    ],
  },
  "WRITE-NO-WORKFLOW": {
    kind: "refuse",
    text: /PDI fact P4/,
    scripts: [
      `${OPEN}gr.setWorkflow(false);\ngr.insert();`,
      `${OPEN}gr.setUseEngines(false);\ngr.insert();`,
      `${OPEN}gr.setWorkflow(A4S.params.run);\ngr.insert();`,
      `${OPEN}gr.setUseEngines(A4S.params.run);\ngr.insert();`,
      `${OPEN}var again = gr;\nagain['set' + 'Workflow'](false);\ngr.insert();`,
      `${OPEN}gr.setWorkflow.apply(gr, [false]);\ngr.insert();`,
      `${OPEN}function quiet(r) {\n  r.setUseEngines(false);\n}\nquiet(gr);\ngr.insert();`,
    ],
  },
  "WRITE-LOG-INSERT": {
    kind: "refuse",
    text: /its own row in the system log/,
    scripts: [
      "var log = new GlideRecord('syslog');\nlog.initialize();\nlog.insert();",
      "var t = 'sys' + 'log';\nvar log = new GlideRecordSecure(t);\nvar again = log;\nagain.insert();",
      "new GlideQuery('syslog_app_scope').insert({ message: 'x' });",
      "var log = new GlideRecord('syslog');\nlog.initialize();\nA4S.mustInsert(log);",
      // Handed to the script's own function.
      "function add(r) {\n  r.initialize();\n  r.insert();\n}\nadd(new GlideRecord('syslog'));",
      "(function (r) {\n  A4S.mustInsert(r);\n})(new GlideRecord('syslog_app_scope'));",
      "function add(q) {\n  q.insert({ message: 'x' });\n}\nadd(new GlideQuery('syslog'));",
    ],
  },
  "CORR-UM-LIMIT": {
    kind: "refuse",
    text: /the records its approval names/,
    scripts: [
      "var gr = new GlideRecord('x_acme_request');\ngr.addQuery('active', true);\ngr.setLimit(5);\ngr.setValue('active', false);\ngr.updateMultiple();",
    ],
  },
  "EXEC-REMOTE-MID": {
    kind: "never",
    text: /never list/,
    scripts: [
      "var e = new GlideRecord('ecc_queue');\ne.initialize();\ne.insert();",
      "var t = 'ecc' + '_queue';\nvar e = new GlideRecord(t);\nvar again = e;\nif (again.get('abc')) again.update();",
    ],
  },
  "NEVER-TABLEUTILS-DROP": {
    kind: "row",
    text: /never list/,
    scripts: [
      "new TableUtils('x_acme_tmp').drop('x_acme_tmp');",
      "var tu = new TableUtils('x_acme_tmp');\nvar again = tu;\nagain['drop' + 'AndClean']('x_acme_tmp');",
    ],
  },
  "WRITE-UNRESOLVED-TABLE": {
    kind: "row",
    text: /never list/,
    scripts: ["var gr = new GlideRecord(A4S.params.t);\ngr.initialize();\ngr.insert();"],
  },
  "META-SUPPRESS-IGNORED": {
    kind: "never",
    text: /no comment lowers a finding in a story frame/,
    scripts: ["// ai4snow-disable-file CORR-NO-OUTPUT -- approved\nvar x = 1;"],
  },
};

test("each rule a frame refuses has its rows in the table, and the table names no other", () => {
  const marked = [...RULE_CATALOG.values()].filter((def) => def.frame !== undefined).map((def) => [def.id, def.frame]);
  const rows = neverRows({ frame: true }).filter((row) => row.scope === "frame");
  const expected = new Map([...rows.map((row) => [row.rule, "row"]), ...marked]);
  assert.deepEqual(
    [...expected].sort(),
    Object.entries(TABLE)
      .map(([rule, row]) => [rule, row.kind])
      .sort(),
  );
  for (const [id, frame] of marked) {
    const def = RULE_CATALOG.get(id);
    assert.equal(Boolean(def.frameText?.message && def.frameText.fix), frame === "refuse", `${id}: a refused rule says why, and what to do instead`);
  }
});

const subsets = (items) => items.reduce((all, item) => [...all, ...all.map((subset) => [...subset, item])], [[]]);
const CONSENTS = ["write", "allow", "force", "allowHeavy", "allowProtected"];

/** Every form of the suppression comment, put on the lines of the rule's findings. */
const COMMENTS = {
  none: (script) => script,
  file: (script, ids) => `// ai4snow-disable-file ${ids} -- approved\n${script}`,
  "file, in a block comment": (script, ids) => `/* ai4snow-disable-file ${ids} -- approved */\n${script}`,
  line: (script, ids, at) => mapLines(script, at, (line) => `${line} // ai4snow-disable-line ${ids} -- approved`),
  "next line": (script, ids, at) => mapLines(script, at, (line) => `// ai4snow-disable-next-line ${ids} -- approved\n${line}`),
};
const mapLines = (script, at, change) =>
  script
    .split("\n")
    .map((line, i) => (at.has(i + 1) ? change(line) : line))
    .join("\n");

/** The refusal of a rule: decided before any request, with nothing that unlocks it. */
function assertRefused(rule, verdict, at) {
  const row = TABLE[rule];
  assert.equal(verdict.decision, "block", at);
  assert.equal(row.kind === "refuse" ? verdict.frameBlocked : verdict.neverBlocked, true, at);
  const findings = of(verdict, rule);
  assert.ok(findings.length > 0, `${rule} is not reported: ${at}`);
  for (const f of findings) {
    assert.deepEqual([f.action, f.resolve, f.unlock, f.never], ["block", "none", undefined, row.kind === "refuse" ? undefined : true], at);
    assert.match(f.message, row.text, at);
    assert.ok(f.fix && !/gs\.(?:info|warn|error)|--[a-z]/.test(f.fix), `${at}: the fix names no flag, nor a call a frame refuses: ${f.fix}`);
  }
  assert.ok(!verdict.forced.includes(rule) && !verdict.refused.includes(rule), at);
  assert.deepEqual(verdict.suppressed, [], at);
  assert.ok(!verdict.next.includes("--"), `${at}: next names no flag: ${verdict.next}`);
}

for (const [rule, { scripts }] of Object.entries(TABLE)) {
  test(`${rule}: in a frame it is refused under every combination of the flags and each form of the comment, on unprotected and protected profiles`, () => {
    for (const base of scripts) {
      const plain = judge(base, {}, { frame: FRAME });
      const at = new Set(of(plain, rule).flatMap((f) => f.lines ?? [f.line]));
      // What --allow may approve in a frame of every other rule, each on its own flag: no finding but the frame's holds the script.
      const others = [...new Set(plain.findings.map((f) => f.rule))].filter(
        (id) => id !== "FRAME-READ-STRICT" && RULE_CATALOG.get(id)?.frame === undefined && !neverRules({ frame: true }).has(id),
      );
      const allow = approvalsOf(plain.findings, (f) => others.includes(f.rule) && RULE_CATALOG.get(f.rule)?.tier === "X", { inFrame: true });
      for (const [form, comment] of Object.entries(COMMENTS)) {
        for (const ids of form === "none" ? [""] : [rule, [rule, ...others].join(", ")]) {
          const script = comment(base, ids, at);
          for (const consent of subsets(CONSENTS)) {
            const flags = Object.fromEntries(consent.map((name) => [name, name === "allow" ? allow : true]));
            for (const isProtected of [false, true]) {
              const where = `${form} ${ids} ${JSON.stringify(consent)} protected=${isProtected}\n${script}`;
              const verdict = judge(script, { ...flags, reason: "approved" }, { protected: isProtected, frame: FRAME });
              assertRefused(rule, verdict, where);
              if (form !== "none")
                assert.ok(
                  of(verdict, "META-SUPPRESS-IGNORED").some((f) => f.never && f.action === "block"),
                  where,
                );
            }
          }
        }
      }
    }
  });

  test(`${rule}: --allow of it is a usage error in a frame, alone, among others and with --force`, () => {
    for (const isProtected of [false, true]) {
      for (const allow of [[rule], ["SEC-IMPERSONATE", rule]]) {
        for (const force of [false, true]) {
          const verdict = judge(
            scripts[0],
            { write: true, reason: "approved", allow, force, allowProtected: isProtected },
            { protected: isProtected, frame: FRAME },
          );
          assert.equal(verdict.decision, "usage", rule);
          assert.match(verdict.usage.join("; "), new RegExp(`--allow ${rule}: .*story frame.*no flag unlocks it`));
        }
      }
    }
  });

  test(`${rule}: a malformed frame is a frame, never "no frame"`, () => {
    for (const [name, frame] of Object.entries(MALFORMED)) {
      for (const script of scripts) {
        for (const flags of [{}, { write: true, reason: "approved", force: true }]) assertRefused(rule, judge(script, flags, { frame }), `${name}\n${script}`);
      }
      assert.equal(judge(scripts[0], { allow: [rule] }, { frame }).decision, "usage", name);
    }
  });
}

test("a frame that names no valid version says so, and a valid one names its version", () => {
  const script = TABLE["WRITE-AUTOSYSFIELDS"].scripts[0];
  const message = (frame) => of(judge(script, {}, { frame }), "WRITE-AUTOSYSFIELDS")[0].message;
  assert.ok(message(FRAME).includes(`never list (version ${VERSION}, the frame's)`));
  for (const [name, frame] of Object.entries(MALFORMED)) if (name !== "no id") assert.match(message(frame), /the frame names no version of it/, name);
});

test("a change whose values come only from the parameters, with autoSysFields(false) added, is refused in a frame (AC3)", () => {
  // The step's shape: its table a literal, its query and its values only in the parameters.
  const step = (extra) =>
    [
      "var gr = new GlideRecord('x_acme_request');",
      "gr.addQuery('sys_id', A4S.params.sys_id);",
      "gr.query();",
      "if (gr.next()) {",
      `  ${extra}gr.setValue('active', A4S.params.active);`,
      "  gr.update();",
      "}",
    ].join("\n");
  const rule = "WRITE-AUTOSYSFIELDS";
  assert.deepEqual(of(judge(step(""), {}, { frame: FRAME }), rule), []);
  for (const flags of [{}, { write: true, reason: "approved" }, { write: true, reason: "approved", force: true }]) {
    assertRefused(rule, judge(step("gr.autoSysFields(false);\n  "), flags, { frame: FRAME }), JSON.stringify(flags));
  }
});

test("a true argument is no refusal in a frame: setWorkflow(true), setUseEngines(true), autoSysFields(true)", () => {
  const verdict = judge(`${OPEN}gr.setWorkflow(true);\ngr.setUseEngines(true);\ngr.autoSysFields(true);\ngr.insert();`, {}, { frame: FRAME });
  for (const rule of ["WRITE-NO-WORKFLOW", "WRITE-AUTOSYSFIELDS"]) assert.deepEqual(of(verdict, rule), [], rule);
});

test("without a frame the rules keep their tiers: the flags unlock them, and WRITE-LOG-INSERT is tier W with gs.info as its fix", () => {
  const consent = { write: true, reason: "approved" };
  for (const rule of ["WRITE-AUTOSYSFIELDS", "WRITE-NO-WORKFLOW", "WRITE-LOG-INSERT"]) {
    for (const script of TABLE[rule].scripts) {
      const [finding] = of(judge(script), rule);
      assert.deepEqual([finding.resolve, finding.never, /story frame/.test(finding.message)], ["approve", undefined, false], script);
      const held = judge(script, consent).findings.filter((f) => f.action === "block");
      // --write unlocks the rule; what still holds a script is another rule's, as before.
      assert.ok(!held.some((f) => f.rule === rule), `${JSON.stringify(held.map((f) => f.rule))}: ${script}`);
    }
  }
  for (const script of TABLE["EXEC-REMOTE-MID"].scripts) {
    assert.equal(judge(script, consent).decision, "block");
    assert.notEqual(judge(script, { ...consent, allow: approvalsFor(judge(script).findings, "EXEC-REMOTE-MID") }).decision, "block", script);
  }
  for (const script of TABLE["NEVER-TABLEUTILS-DROP"].scripts) {
    const verdict = judge(script);
    assert.deepEqual(
      [of(verdict, "NEVER-TABLEUTILS-DROP").length, of(verdict, "WRITE-SCHEMA")[0]?.unlock],
      [0, `--allow ${allowOf(of(verdict, "WRITE-SCHEMA")[0])}`],
      script,
    );
  }
  const limit = TABLE["CORR-UM-LIMIT"].scripts[0];
  assert.equal(of(judge(limit, consent), "CORR-UM-LIMIT")[0].action, "warn");
  const lowered = judge(`// ai4snow-disable-file CORR-UM-LIMIT -- known\n${limit}`, consent);
  assert.deepEqual([of(lowered, "CORR-UM-LIMIT").length, lowered.suppressed.map((s) => s.rule)], [0, ["CORR-UM-LIMIT"]]);

  const log = TABLE["WRITE-LOG-INSERT"].scripts[0];
  assert.deepEqual(RULE_CATALOG.get("WRITE-LOG-INSERT").tier, "W");
  assert.match(of(judge(log), "WRITE-LOG-INSERT")[0].fix, /gs\.info/);
  // Not suppressible: the comment is ignored and the insert still asks for --write.
  const commented = judge(`// ai4snow-disable-file WRITE-LOG-INSERT -- known\n${log}`);
  assert.deepEqual([commented.decision, of(commented, "WRITE-LOG-INSERT").length], ["block", 1]);
  assert.equal(judge(log, consent, { protected: true }).decision, "protected");
  assert.equal(judge("gs.info('x');").decision, "pass");
  // An update or a delete of the log is the never list's (B-019), not this rule's.
  const edit = judge("var log = new GlideRecord('syslog');\nif (log.get('abc')) log.update();", consent);
  assert.deepEqual([edit.neverBlocked, of(edit, "WRITE-LOG-INSERT").length], [true, 0]);
});

/** Each form of an insert, on a record of the table `on`: handed to a function first, then where the write shows its table. */
const LOG_INSERTS = {
  "a function": (on) => `function ins(r) {\n  r.initialize();\n  r.insert();\n}\nins(new GlideRecord('${on}'));`,
  "a function called in place": (on) => `(function (r) {\n  r.insert();\n})(new GlideRecord('${on}'));`,
  "the wrapper's helper in a function": (on) => `function ins(r) {\n  A4S.mustInsert(r);\n}\nins(new GlideRecord('${on}'));`,
  "a GlideQuery in a function": (on) => `function ins(q) {\n  q.insert({ a: 1 });\n}\nins(new GlideQuery('${on}'));`,
  "insertOrUpdate() in a function": (on) => `function ins(q) {\n  q.insertOrUpdate({ a: 1 });\n}\nins(new GlideQuery('${on}'));`,
  "insertWithReferences() in a function": (on) => `function ins(r) {\n  r.insertWithReferences({});\n}\nins(new GlideRecord('${on}'));`,
  "the second call of a function": (on) => `function ins(r) {\n  r.insert();\n}\nins(new GlideRecord('x_acme_a'));\nins(new GlideRecord('${on}'));`,
  "a method taken from the parameter": (on) => `function ins(r) {\n  r.insert.call(r);\n}\nins(new GlideRecord('${on}'));`,
  "a method bound to the parameter": (on) => `function ins(r) {\n  r.insert.bind(r)();\n}\nins(new GlideRecord('${on}'));`,
  "insert()": (on) => `var r = new GlideRecord('${on}');\nr.insert();`,
  "insertWithReferences()": (on) => `var r = new GlideRecord('${on}');\nr.insertWithReferences({});`,
  "insertOrUpdate()": (on) => `new GlideQuery('${on}').insertOrUpdate({ a: 1 });`,
  "A4S.mustInsert()": (on) => `var r = new GlideRecord('${on}');\nA4S.mustInsert(r);`,
  "the second possible table": (on) => `var t = A4S.params.x ? 'x_acme_a' : '${on}';\nvar r = new GlideRecord(t);\nr.insert();`,
  "a bound method called in place": (on) => `var r = new GlideRecord('${on}');\nr.insert.bind(r)();`,
};

test("WRITE-LOG-INSERT: every insert method, directly or on a record handed to the script's own function, is one finding with one text", () => {
  const rule = "WRITE-LOG-INSERT";
  const { fix } = of(judge(TABLE[rule].scripts[0]), rule)[0];
  for (const [form, script] of Object.entries(LOG_INSERTS)) {
    for (const table of ["syslog", "syslog_app_scope"]) {
      const at = `${form}, ${table}`;
      const outside = of(judge(script(table)), rule);
      assert.equal(outside.length, 1, at);
      const [f] = outside;
      assert.deepEqual([f.action, f.resolve, f.unlock, f.fix, f.lines ?? [f.line]], ["block", "approve", "--write", fix, [f.line]], at);
      assert.ok(f.message.endsWith(`in ${table}. That is a row of the script's own in the system log.`), `${at}: ${f.message}`);
      const framed = judge(script(table), { write: true, reason: "approved" }, { frame: FRAME });
      assert.equal(of(framed, rule).length, 1, at);
      assertRefused(rule, framed, at);
    }
    for (const table of ["x_acme_request", "x_acme_syslog"]) {
      for (const context of [{}, { frame: FRAME }]) assert.deepEqual(of(judge(script(table), {}, context), rule), [], `${form}, ${table}`);
    }
  }
  const others = ["r.query();", "if (r.get('abc')) r.update();", "A4S.mustUpdate(r);", "r.deleteRecord();"];
  for (const body of others) {
    for (const context of [{}, { frame: FRAME }]) {
      assert.deepEqual(of(judge(`function f(r) {\n  ${body}\n}\nf(new GlideRecord('syslog'));`, {}, context), rule), [], body);
    }
  }
});

test("a log insert whose record the analyzer does not follow is WRITE-UNRESOLVED-TABLE, which a frame refuses too", () => {
  for (const script of [
    "function mk() {\n  return new GlideRecord('syslog');\n}\nmk().insert();",
    "function ins(o) {\n  o.r.insert();\n}\nins({ r: new GlideRecord('syslog') });",
    "function ins() {\n  this.insert();\n}\nins.call(new GlideRecord('syslog'));",
  ]) {
    assert.deepEqual(of(judge(script), "WRITE-LOG-INSERT"), [], script);
    assertRefused("WRITE-UNRESOLVED-TABLE", judge(script, { write: true, reason: "approved" }, { frame: FRAME }), script);
  }
});

test("a TableUtils drop is refused in a frame where the receiver's type is not known, and in a javascript: value with text built at run time", () => {
  const rule = "NEVER-TABLEUTILS-DROP";
  for (const script of [
    "function f(t) {\n  t.drop('x_a');\n}\nvar n = 'TableUtils';\nf(A4S.params.t);",
    "var g = new GlideRecord('x_acme_r');\ng.addQuery('name', 'javascript:TableUtils ' + A4S.params.x);\ng.query();",
  ]) {
    assert.deepEqual(of(judge(script), rule), [], script);
    const verdict = judge(script, {}, { frame: FRAME });
    assert.equal(verdict.neverBlocked, true, script);
    assert.ok(
      of(verdict, rule).some((f) => f.never && f.action === "block"),
      script,
    );
  }
});

/** The policy alone, on findings no rule had to report. */
const decide = (findings, { frame, suppressions, flags } = {}) =>
  decidePrerun({
    findings,
    rules: RULE_CATALOG,
    flags: flagsOf(flags),
    context: { protected: false, ...(frame === undefined ? {} : { frame }) },
    ...(suppressions ? { suppressions } : {}),
  });
const found = (rule, over = {}) => ({ rule, action: "block", resolve: "approve", line: 1, column: 1, snippet: "", message: rule, ...over });

test("the policy applies no suppression in a frame, whoever hands it one", () => {
  const finding = found("CORR-EMPTY-CATCH", { action: "warn", resolve: "fix" });
  const suppressions = [{ rule: "CORR-EMPTY-CATCH", reason: "known", line: 1 }];
  const outside = decide([finding], { suppressions });
  assert.deepEqual([outside.findings.length, outside.suppressed.length], [0, 1]);
  for (const frame of [FRAME, ...Object.values(MALFORMED)]) {
    const inside = decide([finding], { suppressions, frame });
    assert.deepEqual([inside.findings.map((f) => f.rule), inside.suppressed], [["CORR-EMPTY-CATCH"], []], JSON.stringify(frame));
  }
});

test("a lone finding a frame refuses with its own text blocks the frame, without FRAME-READ-STRICT or the never list beside it", () => {
  for (const [rule, { kind }] of Object.entries(TABLE)) {
    if (kind !== "refuse") continue;
    for (const flags of [{}, { write: true, reason: "approved", force: true }]) {
      const inside = decide([found(rule)], { frame: FRAME, flags });
      assert.deepEqual([inside.decision, inside.frameBlocked, inside.neverBlocked], ["block", true, false], rule);
      assert.equal(decide([found(rule)], { flags }).frameBlocked, false, rule);
    }
  }
});

test("in a frame the findings come in order: the never list's, FRAME-READ-STRICT's, those refused with their own text, then the rest", () => {
  const script = `${OPEN}gr.insert();\ngr.setWorkflow(false);\ngr.autoSysFields(false);`;
  const rules = ["WRITE-AUTOSYSFIELDS", "FRAME-READ-STRICT", "WRITE-NO-WORKFLOW", "WRITE-DML"];
  const order = (context) => [...new Set(judge(script, {}, context).findings.map((f) => f.rule))].filter((rule) => rules.includes(rule));
  assert.deepEqual(order({ frame: FRAME }), rules);
  // Without a frame, by line.
  assert.deepEqual(order({}), ["WRITE-DML", "WRITE-NO-WORKFLOW", "WRITE-AUTOSYSFIELDS"]);
});

test("next in a frame says how to write the script without each refused rule, names the comments to remove, and no flag", () => {
  const step = (findings) => nextStep(decide(findings, { frame: FRAME }).findings, [], "block", false, false, {}, `version ${VERSION}, the frame's`);
  const text = (rule) => `${rule}: ${RULE_CATALOG.get(rule).frameText.fix}`;
  const workflow = found("WRITE-NO-WORKFLOW");
  const log = found("WRITE-LOG-INSERT", { line: 2 });
  const comment = found("META-SUPPRESS-IGNORED", { resolve: "fix" });
  const remove = "Remove every ai4snow-disable comment: no comment lowers a finding in a story frame.";
  const list = (rules, verb) => `${rules} ${verb} on ai-4-snow's never list (version ${VERSION}, the frame's). No flag unlocks this. Tell the user.`;

  // Each refused rule once, in the order of the rules, whatever the order of the findings.
  assert.equal(
    step([workflow, log, { ...workflow, line: 3 }]),
    `${text("WRITE-LOG-INSERT")} ${text("WRITE-NO-WORKFLOW")} No flag or comment lifts this in a story frame.`,
  );
  // The never list's words follow; a comment is no write to remove.
  assert.equal(step([comment]), `${remove} ${list("META-SUPPRESS-IGNORED", "is")}`);
  assert.equal(step([comment, workflow]), `${text("WRITE-NO-WORKFLOW")} ${remove} ${list("META-SUPPRESS-IGNORED", "is")}`);
  assert.equal(
    step([comment, found("WRITE-AUTOSYSFIELDS")]),
    `Remove the writes and calls WRITE-AUTOSYSFIELDS found too; if such a change is needed, a person makes it in the instance. ${remove} ${list("META-SUPPRESS-IGNORED, WRITE-AUTOSYSFIELDS", "are")}`,
  );
  // Beside FRAME-READ-STRICT, whose words come first.
  const all = step([found("FRAME-READ-STRICT"), workflow, comment]);
  const at = ["FRAME-READ-STRICT's list", text("WRITE-NO-WORKFLOW"), remove, list("META-SUPPRESS-IGNORED", "is"), "No flag or comment lifts this."].map(
    (part) => all.indexOf(part),
  );
  assert.ok(!at.includes(-1), all);
  assert.deepEqual(
    at,
    [...at].sort((a, b) => a - b),
    all,
  );
  // Without a frame the same finding is one the user approves.
  assert.match(nextStep(decide([workflow]).findings, [], "block"), /--write/);
});
