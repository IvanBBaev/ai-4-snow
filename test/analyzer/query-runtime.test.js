// FIX-156: a query's condition the analyzer cannot read in full. B-018's `runtime-query-script`
// (a `javascript:` value built at run time runs as a read) and `query-dynamic-operator` (a
// `DYNAMIC` term runs a filter's script), B-967's `glidefilter-condition` (a condition handed to
// `GlideFilter`), FIX-113's `query-script-runtime-never-body` (the never list reads a value's
// script only up to its first part built at run time) and `value-script-outer-trust` (a value's
// script that replaces trusted code). The lead's ruling A on point 1: a `javascript:` value the
// script spells, also from literals through char codes, a decoder or a string method, is judged as
// B-018 judges one (X where text built at run time can begin, end or continue it); any other part
// built at run time is OD-47's info, a warning on a protected or confidential profile. Each form is
// judged as a run is (verdict.ts), parsed and as a script only the text scan judges. Inert BLOCKED
// rows: fictional `kgfix` and `x_kg_` names.
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { CATALOGUE } from "../../build/analyzer/api.js";
import { analyzeScript } from "../../build/analyzer/index.js";
import { MAX_QUERY_BODIES, QUERY_RUNTIME_FIX } from "../../build/analyzer/query-body.js";
import { foldBudget, foldSplitJoin, foldStringMethod, MAX_FOLDED_TEXT } from "../../build/analyzer/text-fold.js";
import { MAX_GROWTH_ALTERNATIVES } from "../../build/analyzer/value-growth.js";
import { CONDITION_METHODS, CONDITIONLESS_CLASSES, QUERY_RUNTIME_RULE } from "../../build/analyzer/rules/query-script.js";
import { RULE_CATALOG, judgeScript } from "../../build/analyzer/verdict.js";
import { NEVER_LIST, NEVER_RULES } from "../../build/never/index.js";
import { assertLinear } from "../support/timing.mjs";
import { approvalsFor, approvalsOf } from "../support/approve.mjs";

test("FIX-156: bounded split and join account for captured groups and explicit limits", () => {
  const budget = { ...foldBudget(), text: 12 };
  assert.deepEqual(foldSplitJoin("aa", [/(a)/], ["-"], budget), { text: "-a--a-", exact: false });
  assert.equal(budget.text, 0);
  assert.equal(foldSplitJoin("aa", [/(a)/], ["-"], { ...foldBudget(), text: 11 }), undefined);
  assert.equal(foldSplitJoin("a".repeat(MAX_FOLDED_TEXT / 2), [/(a)/], [""], foldBudget()), undefined);
  assert.deepEqual(foldSplitJoin("aa", [/(a)/, 2], ["-"], foldBudget()), { text: "-a", exact: false });
  assert.deepEqual(foldSplitJoin("aa", ["a", 0], ["-"], foldBudget()), { text: "", exact: true });
});

test("FIX-156: bounded string methods distinguish numeric padding from omitted and unsupported arguments", () => {
  for (const method of ["padStart", "padEnd"]) {
    for (const args of [[4], [4, 0], [4, 12], [4, "ab"]]) {
      assert.deepEqual(foldStringMethod("x", method, args, foldBudget()), { text: "x"[method](...args), exact: true });
    }
    assert.equal(foldStringMethod("x", method, [4, /a/], foldBudget()), undefined);
  }
  assert.equal(foldStringMethod("x", "normalize", [1], foldBudget()), undefined);
});

const RULE = "EXEC-QUERY-SCRIPT";
/** A Rhino-only line the parser refuses: only the text scan judges what follows. */
const RHINO = "for each (var kgfixK in []) {}\n";
const REASON = { reason: "the user approved" };
const flags = (over = {}) => ({ write: false, allow: [], force: false, allowProtected: false, ...over });
const FRAME = { id: "x_kg_frame", neverVersion: NEVER_LIST.version };
/** A template or a spread is ES2015's, an optional chain ES2020's: the scripts with one are judged for an instance at ES2021 (B-012). */
const targetOf = (script) => (/`|\?\.|\.\.\./.test(script) ? { target: { es: "es2021", scope: "global" } } : {});
const judge = (script, over = {}, context = { protected: false }, files) =>
  judgeScript(script, { flags: flags(over), context, all: true, includeInfo: true, ...targetOf(script), ...(files ? { files } : {}) });
const rules = (verdict) => verdict.findings.map((f) => `${f.rule}:${f.action}`).join(", ") || "nothing";
const pre = "var x_kg = new GlideRecord('x_kg_table'); ";
const post = " x_kg.query(); gs.info(x_kg.next());";

/**
 * X off a protected profile: refused without flags and with --write, sent with --allow
 * EXEC-QUERY-SCRIPT, refused on a protected profile whatever the flags; in a story frame refused
 * whatever the flags. On the text scan only --force --write sends a script, and --allow
 * EXEC-QUERY-SCRIPT besides.
 */
function assertX(script, files) {
  const scan = script.startsWith(RHINO);
  const base = scan ? { force: true, write: true, ...REASON } : {};
  const plain = judge(script, base, undefined, files);
  assert.equal(plain.decision, "block", `blocks: ${rules(plain)}`);
  assert.ok(
    plain.findings.some((f) => f.rule === RULE && f.action === "block" && f.resolve === "approve"),
    `EXEC-QUERY-SCRIPT: ${rules(plain)}`,
  );
  assert.ok(!plain.findings.some((f) => f.never), `no never-list row: ${rules(plain)}`);
  if (!scan) assert.equal(judge(script, { write: true, ...REASON }, undefined, files).decision, "block", "--write does not lift it");
  // The form's other tier-X rules (a reflective call's), allowed beside: EXEC-QUERY-SCRIPT alone still blocks.
  const others = approvalsOf(plain.findings, (f) => f.rule !== RULE && RULE_CATALOG.get(f.rule)?.tier === "X");
  const own = approvalsFor(plain.findings, RULE);
  if (others.length > 0) assert.equal(judge(script, { ...base, allow: others, ...REASON }, undefined, files).decision, "block", "the others' --allow");
  const allowed = judge(script, { ...base, write: true, allow: [...own, ...others], ...REASON }, undefined, files);
  assert.ok(allowed.decision === "pass" || allowed.decision === "warn", `--allow ${RULE} lifts it: ${rules(allowed)}`);
  const refused = judge(script, { ...base, write: true, allow: [...own, ...others], allowProtected: true, ...REASON }, { protected: true }, files);
  assert.ok(refused.decision === "protected" || refused.decision === "block", `a protected profile refuses it: ${refused.decision}`);
  if (!scan) {
    for (const over of [{}, { write: true, force: true, allowHeavy: true, ...REASON }]) {
      assert.equal(judge(script, over, { protected: false, frame: FRAME }, files).decision, "block", `in a frame: ${JSON.stringify(over)}`);
    }
  }
}

/** Never-blocked: a row of the never list (`rule`) refuses it on every profile, whatever the flags. */
function assertNever(script, rule, files) {
  const scan = script.startsWith(RHINO);
  for (const isProtected of [false, true]) {
    for (const over of [{}, { write: true, force: true, allow: [RULE], allowHeavy: true, ...(isProtected ? { allowProtected: true } : {}), ...REASON }]) {
      if (scan && Object.keys(over).length === 0) continue;
      const verdict = judge(script, over, { protected: isProtected }, files);
      const at = `protected=${isProtected} ${JSON.stringify(over)}`;
      assert.equal(verdict.decision, "block", `${at}: ${rules(verdict)}`);
      assert.equal(verdict.neverBlocked, true, at);
      assert.ok(
        verdict.findings.some((f) => f.rule === rule && f.never && f.resolve === "none"),
        `${at}: ${rule} not reported; ${rules(verdict)}`,
      );
    }
  }
}

/** Passes as a read, with no EXEC-QUERY-SCRIPT and no part built at run time, off and on a protected profile; on the text scan with --force --write. */
function assertRead(script, files) {
  const scan = script.startsWith(RHINO);
  for (const isProtected of scan ? [false] : [false, true]) {
    const over = scan ? { force: true, write: true, ...REASON } : isProtected ? { allowProtected: true, ...REASON } : {};
    const verdict = judge(script, over, { protected: isProtected }, files);
    assert.ok(!verdict.findings.some((f) => f.rule === RULE || f.rule === QUERY_RUNTIME_RULE), `protected=${isProtected}: ${rules(verdict)}`);
    assert.ok(verdict.decision === "pass" || verdict.decision === "warn", `protected=${isProtected}: ${verdict.decision}, ${rules(verdict)}`);
  }
}

/**
 * OD-47 (Q5): a part built at run time that spells no javascript: is info; on a protected or
 * confidential profile a warning, which names the risk, and nothing refuses the read for it. On
 * the text scan a protected profile refuses the script anyway, as one that does not parse.
 */
function assertUnverified(script, files) {
  const scan = script.startsWith(RHINO);
  const base = scan ? { force: true, write: true, ...REASON } : {};
  const contexts = [
    ["plain", base, { protected: false }, "info"],
    ["confidential", base, { protected: false, confidential: true }, "warn"],
    ...(scan ? [] : [["protected", { allowProtected: true, ...REASON }, { protected: true }, "warn"]]),
  ];
  for (const [at, over, context, action] of contexts) {
    const verdict = judge(script, over, context, files);
    assert.ok(!verdict.findings.some((f) => f.rule === RULE || f.never), `${at}: ${rules(verdict)}`);
    const finding = verdict.findings.find((f) => f.rule === QUERY_RUNTIME_RULE);
    assert.equal(finding?.action, action, `${at}: ${rules(verdict)}`);
    assert.match(finding.message, /may be a javascript: value: the instance runs such a value's script when the query runs/);
    // The form's own other rules (a reflective call's, a bulk write's) may refuse it; this one does not.
    if (!scan && !verdict.findings.some((f) => f.action === "block"))
      assert.equal(verdict.decision, action === "info" ? "pass" : "warn", `${at}: ${rules(verdict)}`);
  }
}

// 1. Ruling A: a part built at run time that spells no javascript: is OD-47's info and warning.
const UNVERIFIED = [
  ["a run's parameter without its --file", `${pre}x_kg.addEncodedQuery(A4S.params.kgfix_q);${post}`],
  ["a property", `${pre}x_kg.addEncodedQuery(gs.getProperty('x_kg.filter'));${post}`],
  ["a property after known terms", `${pre}x_kg.addEncodedQuery('active=true^' + gs.getProperty('x_kg.filter'));${post}`],
  [
    "a field of another record",
    `${pre}var kgfixO = new GlideRecord('x_kg_other'); kgfixO.get('x_kg_one'); x_kg.addQuery('x_kg_ref', kgfixO.getValue('x_kg_ref'));${post}`,
  ],
  ["a field read as a member", `${pre}var kgfixO = new GlideRecord('x_kg_other'); kgfixO.get('x_kg_one'); x_kg.addQuery('x_kg_ref', kgfixO.x_kg_ref);${post}`],
  [
    "a parameter of a function called as a method",
    `${pre}function kgfixFind(p) { x_kg.addEncodedQuery(p); } var kgfixO = { find: kgfixFind }; kgfixO.find('active=true');${post}`,
  ],
  [
    "a value of GlideQuery's where",
    `new GlideQuery('x_kg_table').where('x_kg_a', gs.getProperty('x_kg.v')).select('x_kg_b').forEach(function (r) { gs.info(r.x_kg_b); });`,
  ],
  ["a field name read at run time", `${pre}x_kg.addQuery(gs.getProperty('x_kg.field'), 'x_kg_value');${post}`],
  [
    "a list the script hands on",
    `${pre}function kgfixFill(l) { l.push(gs.getProperty('x_kg.id')); } var kgfixIds = []; kgfixFill(kgfixIds); x_kg.addQuery('sys_id', 'IN', kgfixIds.join(','));${post}`,
  ],
  [
    "a list with a value read at run time pushed",
    `${pre}var kgfixIds = ['x_kg_one']; kgfixIds.push(gs.getProperty('x_kg.id')); x_kg.addQuery('sys_id', 'IN', kgfixIds.join(','));${post}`,
  ],
  [
    "an object's member the script changes",
    `${pre}var kgfixO = { q: 'active=true' }; kgfixO.q = gs.getProperty('x_kg.filter'); x_kg.addEncodedQuery(kgfixO.q);${post}`,
  ],
  [
    "a record's sys_id the script sets",
    `${pre}var kgfixO = new GlideRecord('x_kg_other'); kgfixO.setNewGuidValue(gs.getProperty('x_kg.id')); x_kg.addQuery('x_kg_ref', kgfixO.getUniqueValue());${post}`,
  ],
  ["a query method run through Reflect.apply", `${pre}Reflect.apply(x_kg.addEncodedQuery, x_kg, [gs.getProperty('x_kg.filter')]);${post}`],
  ["a query method bound", `${pre}x_kg.addEncodedQuery.bind(x_kg)(gs.getProperty('x_kg.filter'));${post}`],
  ["a query method kept in a variable", `${pre}var kgfixAdd = x_kg.addEncodedQuery; kgfixAdd.call(x_kg, gs.getProperty('x_kg.filter'));${post}`],
  [
    "a query method's arguments in a list the analyzer cannot read",
    `${pre}function kgfixAdd(kgfixArgs) { x_kg.addQuery.apply(x_kg, kgfixArgs); } kgfixAdd(JSON.parse(A4S.params.kgfix_args));${post}`,
  ],
  ["GlideFilter.checkRecord's condition", `${pre}x_kg.get('x_kg_one'); gs.info(GlideFilter.checkRecord(x_kg, gs.getProperty('x_kg.condition')));`],
  ["GlideFilter.checkRecord's condition through call", `${pre}x_kg.get('x_kg_one'); gs.info(GlideFilter.checkRecord.call(null, x_kg, A4S.params.kgfix_c));`],
  ["new GlideFilter's condition", `${pre}x_kg.get('x_kg_one'); gs.info(new GlideFilter(A4S.params.kgfix_c, 'x_kg_filter').match(x_kg, true));`],
  [
    "GlideFilter built by Reflect.construct",
    `${pre}x_kg.get('x_kg_one'); gs.info(Reflect.construct(GlideFilter, [A4S.params.kgfix_c, 'x_kg_filter']).match(x_kg, true));`,
  ],
  ["a count's query", `gs.info(A4S.count('x_kg_table', gs.getProperty('x_kg.filter')));`],
  ["GlideQuery.parse's query", `GlideQuery.parse('x_kg_table', A4S.params.kgfix_q).select('x_kg_b').forEach(function (r) { gs.info(r.x_kg_b); });`],
  [
    "a platform object's method named like a query's, where the script replaces the object",
    `${pre}this.GlideProperties = x_kg; GlideProperties.get(A4S.params.kgfix_id);${post}`,
  ],
];

// Review round 1, on both paths: a record's sys_id the script writes otherwise (B2), a bulk write's
// condition (B3), a condition's evaluator kept elsewhere and called there, or a method of the name
// of a platform object's written on Object's prototype (B4), an allow-listed helper given text
// built at run time (M7), a date built from such text (m8): each such part is text built at run
// time, the info and the warning, with no javascript: the script spells beside it.
const ROUND_1 = [
  [
    "a record's sys_id the script writes as a member",
    `${pre}var kgfixO = new GlideRecord('x_kg_other'); kgfixO.get('x_kg_one'); kgfixO.sys_id = gs.getProperty('x_kg.id'); x_kg.addQuery('x_kg_ref', kgfixO.getUniqueValue());${post}`,
  ],
  [
    "a record's sys_id the script sets through the element's own setter",
    `${pre}var kgfixO = new GlideRecord('x_kg_other'); kgfixO.get('x_kg_one'); kgfixO.sys_id.setValue(gs.getProperty('x_kg.id')); x_kg.addQuery('x_kg_ref', kgfixO.getValue('sys_id'));${post}`,
  ],
  [
    "a record's sys_id the script sets through the element it gets by name",
    `${pre}var kgfixO = new GlideRecord('x_kg_other'); kgfixO.get('x_kg_one'); kgfixO.getElement('sys_id').setValue(gs.getProperty('x_kg.id')); x_kg.addQuery('x_kg_ref', kgfixO.sys_id);${post}`,
  ],
  [
    "a bulk update's condition",
    `var kgfixM = new GlideMultipleUpdate('x_kg_table'); kgfixM.addQuery('x_kg_a', gs.getProperty('x_kg.v')); kgfixM.setValue('x_kg_b', 'y'); kgfixM.execute();`,
  ],
  [
    "GlideFilter.checkRecord kept in an object's member",
    `${pre}x_kg.get('x_kg_one'); var kgfixF = { check: GlideFilter.checkRecord }; gs.info(kgfixF.check(x_kg, gs.getProperty('x_kg.c')));`,
  ],
  ["A4S.count kept in an object's member", `var kgfixA = { count: A4S.count }; gs.info(kgfixA.count('x_kg_table', gs.getProperty('x_kg.q')));`],
  ["A4S.count kept in a variable", `var kgfixC = A4S.count; gs.info(kgfixC('x_kg_table', gs.getProperty('x_kg.q')));`],
  ["a query method kept in an object's member", `${pre}var kgfixQ = { add: x_kg.addEncodedQuery }; kgfixQ.add.call(x_kg, gs.getProperty('x_kg.q'));${post}`],
  [
    "a platform object's method of a name the script writes on Object's prototype",
    `${pre}x_kg.get('x_kg_one'); Object.prototype.get = GlideFilter.checkRecord; gs.info(JSUtil.get(x_kg, gs.getProperty('x_kg.c')));`,
  ],
  [
    "an allow-listed helper given text built at run time",
    `${pre}x_kg.addQuery('sys_created_on', '>', gs.dateGenerate(gs.getProperty('x_kg.d'), '00:00:00'));${post}`,
  ],
  ["a date built from text built at run time", `${pre}x_kg.addQuery('sys_created_on', '>', new GlideDateTime(gs.getProperty('x_kg.d')));${post}`],
];

for (const [name, script] of [...UNVERIFIED, ...ROUND_1]) {
  test(`FIX-156 (OD-47): a condition with ${name} is info, a warning on a protected or confidential profile`, () => assertUnverified(script));
}
for (const [name, script] of ROUND_1) {
  test(`FIX-156 (OD-47), in a script only the text scan judges: a condition with ${name} is info, a warning on a confidential profile (review round 1)`, () =>
    assertUnverified(RHINO + script));
}
// Review rounds 2 and 3: a fold whose text the instance's engine or the platform may give otherwise
// only raises (a locale's case conversion, char codes given as texts, the platform's base64
// decoders, a replace by a pattern, a trim), and a fold the analyzer does not run (a pattern with
// alternation, a fold past the script's budget) is text built at run time too.
const ROUND_3 = [
  ["a locale's case conversion of a literal", `${pre}x_kg.addEncodedQuery('X_KG_A=TRUE'.toLocaleLowerCase());${post}`],
  ["char codes given as texts", `${pre}x_kg.addQuery('x_kg_a', String.fromCharCode('106', '97'));${post}`],
  ["the platform's base64 decoder", `${pre}x_kg.addQuery('x_kg_a', gs.base64Decode('a2dmaXg='));${post}`],
  ["a replace by a pattern", `${pre}x_kg.addEncodedQuery('X_KG_A=TRUE'.replace(/TRUE/, 'true'));${post}`],
  ["a trim", `${pre}x_kg.addEncodedQuery(' x_kg_a=true '.trim());${post}`],
  ["a replace by a pattern with alternation", `${pre}x_kg.addEncodedQuery('X_KG_A=TRUE'.replace(/TRUE|FALSE/, 'true'));${post}`],
  ["a fold past the script's budget", `${pre}x_kg.addEncodedQuery('${"X".repeat(70_000)}'.toLowerCase());${post}`],
];
for (const [name, script] of ROUND_3) {
  test(`FIX-156 (OD-47): a condition with ${name} is info, a warning on a protected or confidential profile (review rounds 2 and 3)`, () =>
    assertUnverified(script));
  test(`FIX-156 (OD-47), in a script only the text scan judges: a condition with ${name} is info (review rounds 2 and 3)`, () =>
    assertUnverified(RHINO + script));
}

// Ruling A: a javascript: the script spells from literals, by char codes, a decoder or a string
// method, which B-018 did not read, is judged as B-018 judges one; and a condition's evaluator
// taken as a value, in a script that spells one, may get it beside text built at run time (B4).
const KNOWN = [
  [
    "a javascript: spelled by char codes of literal numbers",
    `${pre}x_kg.addEncodedQuery('x_kg_a=' + String.fromCharCode(106, 97, 118, 97, 115, 99, 114, 105, 112, 116, 58) + 'kgfixRun()');${post}`,
  ],
  [
    "a javascript: spelled by char codes through apply",
    `${pre}x_kg.addEncodedQuery('x_kg_a=' + String.fromCharCode.apply(null, [106, 97, 118, 97, 115, 99, 114, 105, 112, 116, 58]) + 'kgfixRun()');${post}`,
  ],
  ["a javascript: decoded by unescape", `${pre}x_kg.addEncodedQuery('x_kg_a=' + unescape('%6Aavascript:kgfixRun()'));${post}`],
  ["a javascript: decoded by decodeURIComponent", `${pre}x_kg.addEncodedQuery('x_kg_a=' + decodeURIComponent('%6Aavascript%3AkgfixRun()'));${post}`],
  ["a javascript: built by replace", `${pre}x_kg.addEncodedQuery('x_kg_a=jXvascript:kgfixRun()'.replace('X', 'a'));${post}`],
  ["a javascript: built by a chain of string methods", `${pre}x_kg.addEncodedQuery('X_KG_A=JAVASCRIPT:KGFIX'.toLowerCase().concat('Run()'));${post}`],
  [
    "a javascript: spelled by char codes beside a run's parameter",
    `${pre}x_kg.addEncodedQuery('x_kg_a=' + String.fromCharCode(106, 97, 118, 97, 115, 99, 114, 105, 112, 116, 58) + A4S.params.kgfix_code);${post}`,
  ],
  [
    "an allowed value kept in a variable, beside a property, through GlideFilter.checkRecord kept in an object's member",
    `${pre}x_kg.get('x_kg_one'); var kgfixD = 'sys_created_on>=javascript:gs.daysAgoStart(7)'; var kgfixF = { check: GlideFilter.checkRecord }; gs.info(kgfixF.check(x_kg, kgfixD + '^' + gs.getProperty('x_kg.c')));`,
  ],
  [
    "an allowed value kept in a variable, beside a property, through A4S.count kept in an object's member",
    `var kgfixD = 'sys_created_on>=javascript:gs.daysAgoStart(7)'; var kgfixA = { count: A4S.count }; gs.info(kgfixA.count('x_kg_table', kgfixD + '^' + gs.getProperty('x_kg.q')));`,
  ],
  [
    "an allowed value kept in a variable, beside a property, through a query method kept in an object's member",
    `${pre}var kgfixD = 'sys_created_on>=javascript:gs.daysAgoStart(7)'; var kgfixQ = { add: x_kg.addEncodedQuery }; kgfixQ.add.call(x_kg, kgfixD + '^' + gs.getProperty('x_kg.q'));${post}`,
  ],
];

// Review round 2: one fold for both paths (text-fold.ts), in every form either reads: char codes
// through `call`, a spread, an alias and numeric strings, the platform's base64 decoders, a
// computed name, the global object, a string method on a variable that holds a literal, and a
// case conversion of a text with a dotted capital I, whose text the instance's locale decides.
const CODES = "106, 97, 118, 97, 115, 99, 114, 105, 112, 116, 58";
KNOWN.push(
  ["char codes through call", `${pre}x_kg.addEncodedQuery('x_kg_a=' + String.fromCharCode.call(null, ${CODES}) + 'kgfixRun()');${post}`],
  ["char codes in a spread list", `${pre}x_kg.addEncodedQuery('x_kg_a=' + String.fromCharCode(...[${CODES}]) + 'kgfixRun()');${post}`],
  [
    "char codes through an alias of the function",
    `${pre}var kgfixC = String.fromCharCode; x_kg.addEncodedQuery('x_kg_a=' + kgfixC(${CODES}) + 'kgfixRun()');${post}`,
  ],
  [
    "char codes as numeric strings, which the engine converts",
    `${pre}x_kg.addEncodedQuery('x_kg_a=' + String.fromCharCode('106', '0x61', '118', '97', '115', '99', '114', '105', '112', '116', '58') + 'kgfixRun()');${post}`,
  ],
  ["the system object's base64 decoder", `${pre}x_kg.addEncodedQuery('x_kg_a=' + gs.base64Decode('amF2YXNjcmlwdDprZ2ZpeFJ1bigp'));${post}`],
  ["the string utility's base64 decoder", `${pre}x_kg.addEncodedQuery('x_kg_a=' + GlideStringUtil.base64Decode('amF2YXNjcmlwdDprZ2ZpeFJ1bigp'));${post}`],
  ["a decoder by a computed name", `${pre}x_kg.addEncodedQuery('x_kg_a=' + String['fromCharCode'](${CODES}) + 'kgfixRun()');${post}`],
  ["a decoder through the global object", `${pre}x_kg.addEncodedQuery('x_kg_a=' + this['unescape']('%6Aavascript:kgfixRun()'));${post}`],
  [
    "a string method on a variable that holds a literal",
    `${pre}var kgfixS = 'x_kg_a=jXvascript:kgfixRun()'; x_kg.addEncodedQuery(kgfixS.replace('X', 'a'));${post}`,
  ],
  ["a case conversion of a text with a dotted capital I", `${pre}x_kg.addEncodedQuery('X_KG_A=JAVASCR\u0130PT:KGFIXRUN()'.toLowerCase());${post}`],
);

// FIX-152 beside it: on the text scan every spread is a form of EXEC-UNMODELED's class, and a decoding there that the
// scan cannot fold names every target of the never list, so that row is refused whatever the flags, beside the X.
const SCAN_UNMODELED = new Set(["char codes in a spread list"]);

for (const [name, script] of KNOWN) {
  test(`FIX-156 BLOCKED (X): a condition with ${name}`, () => assertX(script));
  test(`FIX-156 BLOCKED (X), in a script only the text scan judges: a condition with ${name}`, () => {
    if (!SCAN_UNMODELED.has(name)) return assertX(RHINO + script);
    assert.ok(
      judge(RHINO + script).findings.some((f) => f.rule === RULE && f.action === "block"),
      "EXEC-QUERY-SCRIPT",
    );
    assertNever(RHINO + script, "WRITE-UPDATESET-SWITCH");
  });
}

test("FIX-156 (OD-47): a plain run-time query still only warns on a protected and on a confidential profile, and the warning names the risk", () => {
  const script = `${pre}x_kg.addEncodedQuery(gs.getProperty('x_kg.filter'));${post}`;
  for (const [over, context] of [
    [{ allowProtected: true, ...REASON }, { protected: true }],
    [{}, { protected: false, confidential: true }],
  ]) {
    const verdict = judge(script, over, context);
    assert.equal(verdict.decision, "warn", rules(verdict));
    const [warning, ...rest] = verdict.findings.filter((f) => f.action === "warn");
    assert.deepEqual(rest, [], rules(verdict));
    assert.equal(warning.rule, QUERY_RUNTIME_RULE);
    assert.match(
      warning.message,
      /^addEncodedQuery\(\) on x_kg_table gets a part built at run time .*which may be a javascript: value: the instance runs such a value's script when the query runs/,
    );
  }
  assert.equal(judge(script).decision, "pass");
});

// On the scan: a part of a condition the scan does not read, as a variable it does not follow.
const SCAN_RUNTIME = [
  ["a run's parameter without its --file", `${pre}x_kg.addEncodedQuery(A4S.params.kgfix_q);${post}`],
  ["a property after known terms", `${pre}x_kg.addEncodedQuery('active=true^' + gs.getProperty('x_kg.filter'));${post}`],
  ["a field of another record", `${pre}var kgfixO = new GlideRecord('x_kg_other'); x_kg.addQuery('x_kg_ref', kgfixO.getValue('x_kg_ref'));${post}`],
  [
    "a variable written twice, once at run time",
    `${pre}var q = 'active=true'; if (kgfixWide) q = gs.getProperty('x_kg.filter'); x_kg.addEncodedQuery(q);${post}`,
  ],
  ["a parameter", `${pre}function kgfixFind(p) { x_kg.addEncodedQuery(p); } kgfixFind('active=true');${post}`],
  ["a value of GlideQuery's where", `new GlideQuery('x_kg_table').where('x_kg_a', gs.getProperty('x_kg.v')).select('x_kg_b');`],
  ["GlideFilter.checkRecord's condition", `${pre}gs.info(GlideFilter.checkRecord(x_kg, gs.getProperty('x_kg.condition')));`],
  ["new GlideFilter's condition", `${pre}gs.info(new GlideFilter(A4S.params.kgfix_c, 'x_kg_filter').match(x_kg, true));`],
  ["a query method's arguments through call", `${pre}x_kg.addQuery.call(x_kg, 'x_kg_a', gs.getProperty('x_kg.v'));${post}`],
  [
    "an optional call's arguments",
    `${pre}x_kg.addQuery?.('x_kg_a', gs.getProperty('x_kg.v')); x_kg.addEncodedQuery?.call(x_kg, gs.getProperty('x_kg.q'));${post}`,
  ],
  ["a count's query", `gs.info(A4S.count('x_kg_table', gs.getProperty('x_kg.filter')));`],
  [
    "a platform object's method named like a query's, where the script replaces the object",
    `${pre}GlideProperties = x_kg; GlideProperties.get(A4S.params.kgfix_id);${post}`,
  ],
];

// Review round 1 (B6): the scan reads no operator in a member's name, nor in a text it may misread,
// and `undefined` holds text where the script declares it.
const SCAN_ROUND_1 = [
  ["a member named like the membership operator", `${pre}var kgfixCfg = kgfixLoad(); x_kg.addEncodedQuery(kgfixCfg.in);${post}`],
  ["an E4X literal that holds text built at run time", `${pre}var kgfixV = gs.getProperty('x_kg.q'); x_kg.addEncodedQuery(<q>{kgfixV}</q>.toString());${post}`],
  ["a value before an HTML-like comment", `${pre}var kgfixQ = gs.getProperty('x_kg.q'); x_kg.addEncodedQuery(kgfixQ <!--\n);${post}`],
  ["a parameter named undefined", `${pre}function kgfixF(undefined) { x_kg.addEncodedQuery(undefined); } kgfixF(gs.getProperty('x_kg.q'));${post}`],
];

for (const [name, script] of [...SCAN_RUNTIME, ...SCAN_ROUND_1]) {
  test(`FIX-156 (OD-47), in a script only the text scan judges: a condition with ${name} is info, a warning on a confidential profile`, () =>
    assertUnverified(RHINO + script));
}

test("FIX-156: the info of a condition built at run time names its table and its line once, and a string's own refusal on the line stands", () => {
  const unverified = (script) => analyzeScript(script).findings.filter((f) => f.rule === QUERY_RUNTIME_RULE);
  const [finding, ...rest] = unverified(`${pre}\nx_kg.addEncodedQuery(gs.getProperty('x_kg.filter') + gs.getProperty('x_kg.more'));`);
  assert.deepEqual(rest, []);
  assert.deepEqual([finding.line, finding.table, finding.action, finding.resolve, finding.unlock], [2, "x_kg_table", "info", "fix", undefined]);
  // B-018's refusal of a string the line holds stands alone.
  assert.deepEqual(unverified(`${pre}\nx_kg.addEncodedQuery('x_kg_a=javascript:kgfixRun()^' + gs.getProperty('x_kg.filter'));`), []);
  const [scanned] = unverified(`${RHINO}${pre}\nx_kg.addEncodedQuery(gs.getProperty('x_kg.filter'));`);
  assert.deepEqual([scanned.line, scanned.action, scanned.confidence], [3, "info", "medium"]);
});

// What holds no script passes, built at run time or not: an allowed read-only helper, a --file's
// text without javascript:, numbers, flags, a record's own sys_id, an allow-listed helper's date or
// user, a date, a list of them, an unchanged literal's member, and what String or toString gives of one.
const READS = [
  ["an allowed read-only helper", `${pre}x_kg.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStart(7)^active=true');${post}`],
  ["literals joined", `${pre}var q = 'active=true'; q += '^x_kg_state=2'; x_kg.addEncodedQuery(q);${post}`],
  [
    "a number and a flag",
    `${pre}var kgfixN = 5; x_kg.addQuery('priority', kgfixN); x_kg.addQuery('x_kg_size', '>', kgfixN * 2); x_kg.addQuery('active', true);${post}`,
  ],
  [
    "a record's own sys_id",
    `${pre}var kgfixO = new GlideRecord('x_kg_other'); kgfixO.get('name', 'x_kg_one'); x_kg.addQuery('x_kg_ref', kgfixO.getUniqueValue()); x_kg.addQuery('x_kg_ref2', kgfixO.sys_id); x_kg.addQuery('x_kg_ref3', kgfixO.getValue('sys_id'));${post}`,
  ],
  [
    "an allow-listed helper's date and user",
    `${pre}x_kg.addQuery('sys_created_on', '>', gs.daysAgoStart(30)); x_kg.addQuery('assigned_to', gs.getUserID());${post}`,
  ],
  [
    "a date",
    `${pre}var kgfixD = new GlideDateTime(); kgfixD.addDaysUTC(-7); x_kg.addQuery('sys_created_on', '>', kgfixD); x_kg.addQuery('sys_updated_on', '>', kgfixD.getValue());${post}`,
  ],
  [
    "a list of pushed ids",
    `${pre}var kgfixIds = []; var kgfixO = new GlideRecord('x_kg_other'); kgfixO.setLimit(10); kgfixO.query(); while (kgfixO.next()) kgfixIds.push(kgfixO.getUniqueValue()); x_kg.addQuery('sys_id', 'IN', kgfixIds.join(','));${post}`,
  ],
  [
    "a literal list's element",
    `${pre}var kgfixIds = ['x_kg_a', 'x_kg_b']; for (var i = 0; i < kgfixIds.length; i++) x_kg.addQuery('x_kg_name', kgfixIds[i]);${post}`,
  ],
  [
    "an unchanged object literal's member",
    `${pre}var kgfixCfg = { q: 'active=true', field: 'x_kg_name' }; x_kg.addEncodedQuery(kgfixCfg.q); x_kg.addQuery(kgfixCfg.field, 'x_kg_one');${post}`,
  ],
  [
    "String and toString of a sys_id",
    `${pre}var kgfixO = new GlideRecord('x_kg_other'); kgfixO.get('name', 'x_kg_one'); x_kg.addQuery('x_kg_ref', String(kgfixO.sys_id)); x_kg.addQuery('x_kg_ref2', kgfixO.sys_id.toString());${post}`,
  ],
  ["ordering and a limit read at run time", `${pre}x_kg.orderBy(gs.getProperty('x_kg.field')); x_kg.setLimit(gs.getProperty('x_kg.limit'));${post}`],
  ["char codes of literal numbers that spell no javascript:", `${pre}x_kg.addQuery('x_kg_a', String.fromCharCode(106, 97));${post}`],
  // Review round 3: the folds the language's specification fixes lower.
  ["a text the engine's unescape decodes", `${pre}x_kg.addEncodedQuery(unescape('%78_kg_a=true'));${post}`],
  ["a replace of a text by a text", `${pre}x_kg.addEncodedQuery('X_KG_A=TRUE'.replace('TRUE', 'true'));${post}`],
  ["a platform object's own method named like a query's", `gs.info(GlideProperties.get(A4S.params.kgfix_name));`],
  // Review round 1's neighbours.
  [
    "a record's own sys_id beside another field's setter",
    `${pre}var kgfixO = new GlideRecord('x_kg_other'); kgfixO.get('x_kg_one'); kgfixO.short_description.setValue(gs.getProperty('x_kg.d')); x_kg.addQuery('x_kg_ref', kgfixO.getUniqueValue());${post}`,
  ],
  ["A4S.count kept in a variable, with a literal query", `var kgfixC = A4S.count; gs.info(kgfixC('x_kg_table', 'active=true'));`],
  ["an allow-listed helper given a number", `${pre}var kgfixN = 30; x_kg.addQuery('sys_created_on', '>', gs.daysAgoStart(kgfixN));${post}`],
  ["a date built from a literal", `${pre}x_kg.addQuery('sys_created_on', '>', new GlideDateTime('2026-01-01 00:00:00'));${post}`],
  [
    "an optional call of a condition method, in a script that spells an allowed javascript: value",
    `${pre}x_kg.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStart(7)'); x_kg.addQuery?.('x_kg_a', 'x_kg_b');${post}`,
  ],
  // Review round 2's neighbours.
  [
    "a record's own sys_id beside an encoded query applied that names no sys_id",
    `${pre}var kgfixO = new GlideRecord('x_kg_other'); kgfixO.applyEncodedQuery('active=true'); x_kg.addQuery('x_kg_ref', kgfixO.getUniqueValue());${post}`,
  ],
  ["a case conversion of a literal", `${pre}x_kg.addEncodedQuery('X_KG_A=TRUE'.toLowerCase());${post}`],
  ["char codes that spell no javascript:, through an alias", `${pre}var kgfixC = String.fromCharCode; x_kg.addQuery('x_kg_a', kgfixC(106, 97));${post}`],
];

for (const [name, script] of READS) {
  test(`FIX-156: passes, ${name}`, () => assertRead(script));
}

test("FIX-156: a run's parameter named like a query's method is its text, not a method taken without a call, on both paths", () => {
  const script = `${pre}x_kg.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStart(7)'); x_kg.addEncodedQuery(A4S.params.query);${post}`;
  assertUnverified(script);
  assertUnverified(RHINO + script);
  assertRead(script, { query: "active=true" });
  // Where the script writes A4S, the member may be anything.
  assertX(`A4S.params = x_kg; ${script}`);
});

const SCAN_READS = [
  ["an allowed read-only helper", `${pre}x_kg.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStart(7)^active=true');${post}`],
  ["a variable of literals", `${pre}var q = 'active=true'; x_kg.addEncodedQuery(q);${post}`],
  [
    "a number and a flag",
    `${pre}var kgfixN = 5; x_kg.addQuery('priority', kgfixN); x_kg.addQuery('x_kg_size', '>', kgfixN * 2); x_kg.addQuery('active', true);${post}`,
  ],
  [
    "a record's own sys_id",
    `${pre}var kgfixO = new GlideRecord('x_kg_other'); kgfixO.get('name', 'x_kg_one'); var kgfixId = kgfixO.getUniqueValue(); x_kg.addQuery('x_kg_ref', kgfixId); x_kg.addQuery('x_kg_ref2', kgfixO.sys_id);${post}`,
  ],
  [
    "an allow-listed helper's date and user",
    `${pre}x_kg.addQuery('sys_created_on', '>', gs.daysAgoStart(30)); x_kg.addQuery('assigned_to', gs.getUserID());${post}`,
  ],
  [
    "a date",
    `${pre}var kgfixD = new GlideDateTime(); x_kg.addQuery('sys_created_on', '>', kgfixD); x_kg.addQuery('sys_updated_on', '>', kgfixD.getValue());${post}`,
  ],
  ["a platform object's own method named like a query's", `gs.info(GlideProperties.get(A4S.params.kgfix_name));`],
  // Review round 1's neighbours.
  ["undefined the script does not declare, and a product", `${pre}x_kg.addQuery('x_kg_a', undefined); x_kg.addQuery('priority', '>', 5 * 2);${post}`],
  ["a date built from a literal", `${pre}x_kg.addQuery('sys_created_on', '>', new GlideDateTime('2026-01-01 00:00:00'));${post}`],
  [
    "an optional call of a condition method, in a script that spells an allowed javascript: value",
    `${pre}x_kg.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStart(7)'); x_kg.addQuery?.('x_kg_a', 'x_kg_b'); x_kg.addQuery?.call(x_kg, 'x_kg_c', 'x_kg_d');${post}`,
  ],
  // Review round 2's neighbours.
  ["number literals", `${pre}x_kg.addQuery('priority', 5); x_kg.addQuery('x_kg_size', '>', 1.5e3); x_kg.addQuery('x_kg_mask', 0x1F);${post}`],
  [
    "a record's own sys_id beside an encoded query applied that names no sys_id",
    `${pre}var kgfixO = new GlideRecord('x_kg_other'); kgfixO.get('name', 'x_kg_one'); kgfixO.applyEncodedQuery('active=true'); x_kg.addQuery('x_kg_ref', kgfixO.sys_id);${post}`,
  ],
  ["a case conversion of a variable that holds a literal", `${pre}var kgfixS = 'X_KG_A=TRUE'; x_kg.addEncodedQuery(kgfixS.toLowerCase());${post}`],
];

for (const [name, script] of SCAN_READS) {
  test(`FIX-156: passes in a script only the text scan judges, ${name}`, () => assertRead(RHINO + script));
}

test("FIX-156: a --file's text is read as the run's parameter: a query built from one without javascript: passes, one with a script is judged", () => {
  const script = `${pre}x_kg.addEncodedQuery(A4S.params.kgfix_q); x_kg.addQuery('x_kg_ref', A4S.params.kgfix_id);${post}`;
  assertRead(script, { kgfix_q: "active=true^x_kg_state=2", kgfix_id: "x_kg_one" });
  assertRead(script, { kgfix_q: "sys_created_on>=javascript:gs.daysAgoStart(7)", kgfix_id: "x_kg_one" });
  assertX(script, { kgfix_q: "x_kg_a=javascript:kgfixRun()", kgfix_id: "x_kg_one" });
  // A parameter the run does not have is none; a script that writes A4S has no run's parameters.
  assertRead(`${pre}x_kg.addEncodedQuery('active=true^x_kg_a=' + A4S.params.kgfix_missing);${post}`, { kgfix_q: "active=true" });
  assertUnverified(`A4S.params.kgfix_q = gs.getProperty('x_kg.filter'); ${script}`, { kgfix_q: "active=true", kgfix_id: "x_kg_one" });
});

// 2. A dynamic filter runs a script the instance keeps, as a script include's call does.
test("FIX-156: a DYNAMIC term gets CALL-SCRIPT-INCLUDE's finding, as an encoded query and as an operator, on both paths", () => {
  const dynamic = (script) => analyzeScript(script).findings.filter((f) => f.rule === "CALL-SCRIPT-INCLUDE");
  for (const body of [
    `${pre}x_kg.addEncodedQuery('active=true^assigned_toDYNAMICkgfix0000000000000000000000001');${post}`,
    `${pre}x_kg.addQuery('assigned_to', 'DYNAMIC', 'kgfix0000000000000000000000001');${post}`,
    `new GlideQuery('x_kg_table').where('assigned_to', 'DYNAMIC', 'kgfix0000000000000000000000001').select('x_kg_b');`,
    `${pre}x_kg.get('x_kg_one'); gs.info(GlideFilter.checkRecord(x_kg, 'assigned_toDYNAMICkgfix0000000000000000000000001'));`,
  ]) {
    for (const script of [body, RHINO + body]) {
      const [finding, ...rest] = dynamic(script);
      assert.deepEqual(rest, [], script);
      assert.deepEqual([finding?.action, finding?.resolve], ["info", "fix"], script);
      assert.match(finding.message, /names a dynamic filter \(the DYNAMIC operator\), whose script the instance runs when the query runs/);
    }
  }
  assert.deepEqual(dynamic(`${pre}x_kg.addEncodedQuery('active=true^x_kg_noteLIKEDYNAMIC');${post}`), []);
});

// 3. GlideFilter's condition methods are in the effect catalogue, and the query rule reads them there.
test("FIX-156: GlideFilter's condition methods are catalogue rows that name their condition, judged as an encoded query on both paths", () => {
  assert.equal(CATALOGUE.classes.find((c) => c.name === "GlideFilter")?.queryArg, 0);
  const rows = new Map(CATALOGUE.methods.filter((m) => m.class === "GlideFilter").map((m) => [m.method, m]));
  assert.deepEqual([rows.get("checkRecord")?.queryArg, rows.get("checkRecord")?.rule, rows.get("match")?.rule], [1, null, null]);
  for (const body of [
    `${pre}x_kg.get('x_kg_one'); gs.info(GlideFilter.checkRecord(x_kg, 'active=true^x_kg_a=javascript:kgfixRun()'));`,
    `${pre}x_kg.get('x_kg_one'); gs.info(new GlideFilter('x_kg_a=javascript:kgfixRun()', 'x_kg_filter').match(x_kg, true));`,
    `${pre}x_kg.get('x_kg_one'); gs.info(GlideFilter.checkRecord.call(null, x_kg, 'x_kg_a=javascript:kgfixRun()'));`,
    `${pre}x_kg.get('x_kg_one'); var kgfixF = GlideFilter; gs.info(kgfixF.checkRecord(x_kg, 'x_kg_a=javascript:kgfixRun()'));`,
  ]) {
    assertX(body);
    if (!body.includes(".call(") && !body.includes("kgfixF")) assertX(RHINO + body);
  }
  assertRead(`${pre}x_kg.get('x_kg_one'); gs.info(GlideFilter.checkRecord(x_kg, 'active=true^assigned_to=javascript:gs.getUserID()'));`);
  assertRead(`${RHINO}${pre}gs.info(GlideFilter.checkRecord(x_kg, 'active=true^assigned_to=javascript:gs.getUserID()'));`);
  // With FIX-152 (round 10's merge) the class is a closed catalogue class: a method that neither a row nor the API
  // reference lists for it is EXEC-UNMODELED, and one the reference lists is not, on both paths.
  const filter = (method) =>
    `${pre}x_kg.get('x_kg_one'); var kgfixF = new GlideFilter('active=true', 'x_kg_filter'); kgfixF.${method}(); gs.info(kgfixF.match(x_kg, true));`;
  for (const path of ["", RHINO]) {
    const unlisted = judge(path + filter("kgfixOther"));
    assert.ok(
      unlisted.findings.some((f) => f.rule === "EXEC-UNMODELED" && f.action === "block"),
      `${path ? "scan: " : ""}${rules(unlisted)}`,
    );
    const listed = judge(path + filter("setCaseSensitive"));
    assert.ok(!listed.findings.some((f) => f.rule === "EXEC-UNMODELED"), `${path ? "scan: " : ""}${rules(listed)}`);
  }
});

// 4. The never list reads a value's whole known text, also after a part built at run time: one
// that can name a never-list target is never-blocked.
const NAMED = [
  [
    "a listed table in the known text after text built at run time",
    `${pre}x_kg.addEncodedQuery('x_kg_a=javascript:kgfixRun(' + gs.getProperty('x_kg.v') + '); new GlideRecord("sys_scope").deleteMultiple()');${post}`,
    "NEVER-PLATFORM-APP",
  ],
  [
    "a listed table in the known part before text built at run time",
    `${pre}x_kg.addEncodedQuery('x_kg_a=javascript:new GlideRecord("sys_app").get("' + gs.getProperty('x_kg.id') + '")');${post}`,
    "NEVER-PLATFORM-APP",
  ],
  [
    "a listed table spelled with text built at run time",
    `${pre}x_kg.addEncodedQuery('x_kg_a=javascript:new GlideRecord("sys_sco' + gs.getProperty('x_kg.t') + '").deleteMultiple()');${post}`,
    "NEVER-PLATFORM-APP",
  ],
  [
    "a listed property in a template's later part",
    `${pre}x_kg.addEncodedQuery(\`x_kg_a=javascript:kgfixRun(); \${gs.getProperty('x_kg.v')}; gs.setProperty('ai4snow.kgfix', 'x')\`);${post}`,
    "NEVER-CONTROL",
  ],
  [
    "a switch of every receiver in known code after text built at run time",
    `${pre}x_kg.addEncodedQuery('x_kg_a=javascript:' + gs.getProperty('x_kg.v') + ';gs.getSession().setCurrentApplicationId("x_kg_app")');${post}`,
    "WRITE-UPDATESET-SWITCH",
  ],
  [
    "a listed table after a value that may start the script",
    `${pre}x_kg.addEncodedQuery(gs.getProperty('x_kg.prefix') + 'new GlideRecord("sys_scope").deleteMultiple()');${post}`,
    "NEVER-PLATFORM-APP",
  ],
  [
    "a listed table after a caret the text built at run time may escape",
    `${pre}x_kg.addEncodedQuery('x_kg_a=javascript:' + gs.getProperty('x_kg.v') + '^new GlideRecord("sys_update_set").deleteMultiple()');${post}`,
    "WRITE-UPDATESET-LIFECYCLE",
  ],
  // Review round 1: every known text of a condition with text built at run time, by name, also
  // what a call built at run time takes (B5), past B-018's bounds (B5), and on a bulk delete (B3).
  [
    "a listed table in what a call built at run time takes",
    `${pre}x_kg.addEncodedQuery(gs.getProperty('x_kg.q').replace('x', 'new GlideRecord("sys_scope").deleteMultiple()'));${post}`,
    "NEVER-PLATFORM-APP",
  ],
  [
    "a listed table in a condition of more parts than B-018 follows in order",
    `${pre}var kgfixP = gs.getProperty('x_kg.p'); x_kg.addEncodedQuery(${Array.from({ length: 40 }, (_, i) => `kgfixP + 'x_kg_${i}'`).join(" + ")} + 'new GlideRecord("sys_scope").deleteMultiple()');${post}`,
    "NEVER-PLATFORM-APP",
  ],
  [
    "a listed table after a value that may start the script, on a bulk delete",
    `var kgfixM = new GlideMultipleDelete('x_kg_table'); kgfixM.addEncodedQuery(gs.getProperty('x_kg.prefix') + 'new GlideRecord("sys_scope").deleteMultiple()'); kgfixM.execute();`,
    "NEVER-PLATFORM-APP",
  ],
  // Review round 1: a sys_id the script set (B2), what an allow-listed helper (M7) or a date (m8)
  // gives of text built at run time, is such text too, beside a listed table.
  [
    "a listed table after a record's sys_id the script writes as a member",
    `${pre}var kgfixO = new GlideRecord('x_kg_other'); kgfixO.get('x_kg_one'); kgfixO.sys_id = gs.getProperty('x_kg.id'); x_kg.addEncodedQuery(kgfixO.getUniqueValue() + 'new GlideRecord("sys_scope").deleteMultiple()');${post}`,
    "NEVER-PLATFORM-APP",
  ],
  [
    "a listed table after a record's sys_id the script sets through its element's own setter",
    `${pre}var kgfixO = new GlideRecord('x_kg_other'); kgfixO.get('x_kg_one'); kgfixO.sys_id.setValue(gs.getProperty('x_kg.id')); x_kg.addEncodedQuery(kgfixO.getValue('sys_id') + 'new GlideRecord("sys_scope").deleteMultiple()');${post}`,
    "NEVER-PLATFORM-APP",
  ],
  [
    "a listed table after a record's sys_id the script sets through the element it gets by name",
    `${pre}var kgfixO = new GlideRecord('x_kg_other'); kgfixO.get('x_kg_one'); kgfixO.getElement('sys_id').setValue(gs.getProperty('x_kg.id')); x_kg.addEncodedQuery(kgfixO.sys_id + 'new GlideRecord("sys_scope").deleteMultiple()');${post}`,
    "NEVER-PLATFORM-APP",
  ],
  [
    "a listed table after an allow-listed helper given text built at run time",
    `${pre}x_kg.addEncodedQuery(gs.dateGenerate(gs.getProperty('x_kg.d'), '00:00:00') + 'new GlideRecord("sys_scope").deleteMultiple()');${post}`,
    "NEVER-PLATFORM-APP",
  ],
  [
    "a listed table after a date built from text built at run time",
    `${pre}x_kg.addEncodedQuery(new GlideDateTime(gs.getProperty('x_kg.d')) + 'new GlideRecord("sys_scope").deleteMultiple()');${post}`,
    "NEVER-PLATFORM-APP",
  ],
];

// Review round 1 (B6), on the scan: an operand it read as a number or a flag (a member named like an
// operator, a text it may misread, `undefined` the script declares) is text built at run time there.
const SCAN_NAMED = [
  [
    "a member named like the membership operator",
    `${pre}var kgfixCfg = kgfixLoad(); x_kg.addEncodedQuery(kgfixCfg.in + 'new GlideRecord("sys_scope").deleteMultiple()');${post}`,
  ],
  [
    "an E4X literal that holds text built at run time",
    `${pre}var kgfixV = gs.getProperty('x_kg.q'); x_kg.addEncodedQuery(<q>{kgfixV}</q>.toString() + 'new GlideRecord("sys_scope").deleteMultiple()');${post}`,
  ],
  [
    "a value before an HTML-like comment",
    `${pre}var kgfixQ = gs.getProperty('x_kg.q'); x_kg.addEncodedQuery(kgfixQ <!--\n+ 'new GlideRecord("sys_scope").deleteMultiple()');${post}`,
  ],
  [
    "a parameter named undefined",
    `${pre}function kgfixF(undefined) { x_kg.addEncodedQuery(undefined + 'new GlideRecord("sys_scope").deleteMultiple()'); } kgfixF(gs.getProperty('x_kg.q'));${post}`,
  ],
];

// Review round 2 (B6): a member read on a number literal is no number, and inside `with` a bare
// name may be the object's member.
SCAN_NAMED.push(
  ["a member read on a number literal", `${pre}x_kg.addEncodedQuery(5..x_kg_v + 'new GlideRecord("sys_scope").deleteMultiple()');${post}`],
  ["a member read on a hexadecimal literal", `${pre}x_kg.addEncodedQuery(0x1F.x_kg_v + 'new GlideRecord("sys_scope").deleteMultiple()');${post}`],
);

for (const [name, script] of SCAN_NAMED) {
  test(`FIX-156 BLOCKED (never), in a script only the text scan judges: a listed table after ${name} (review rounds 1 and 2)`, () =>
    assertNever(RHINO + script, "NEVER-PLATFORM-APP"));
}

// Review round 2: a record's sys_id the script sets by applying an encoded query built at run time
// or a template (B2); a name the instance's `with` object may give (B6); every literal of the
// condition's expression, a callback's inside it included, and on the scan the literals of a
// variable's writes and of a parameter's calls (B5).
NAMED.push(
  [
    "a listed table after a record's sys_id the script sets by applying an encoded query built at run time",
    `${pre}var kgfixO = new GlideRecord('x_kg_other'); kgfixO.get('x_kg_one'); kgfixO.applyEncodedQuery(gs.getProperty('x_kg.q')); x_kg.addEncodedQuery(kgfixO.getUniqueValue() + 'new GlideRecord("sys_scope").deleteMultiple()');${post}`,
    "NEVER-PLATFORM-APP",
  ],
  [
    "a listed table after a record's sys_id the script sets by applying a template",
    `${pre}var kgfixO = new GlideRecord('x_kg_other'); kgfixO.get('x_kg_one'); kgfixO.applyTemplate(gs.getProperty('x_kg.t')); x_kg.addEncodedQuery(kgfixO.sys_id + 'new GlideRecord("sys_scope").deleteMultiple()');${post}`,
    "NEVER-PLATFORM-APP",
  ],
  [
    "a listed table after undefined read inside with",
    `${pre}with (kgfixObject()) { x_kg.addEncodedQuery(undefined + 'new GlideRecord("sys_scope").deleteMultiple()'); }${post}`,
    "NEVER-PLATFORM-APP",
  ],
  // Review round 3 (B6): in a script with `with`, every part a bare name roots holds any text.
  [
    "a listed table after a variable read inside with",
    `${pre}var kgfixQ = 'active=true'; with (kgfixObject()) { x_kg.addEncodedQuery(kgfixQ + 'new GlideRecord("sys_scope").deleteMultiple()'); }${post}`,
    "NEVER-PLATFORM-APP",
  ],
  [
    "a listed table after an unchanged literal's member read inside with",
    `${pre}var kgfixCfg = { q: 'active=true' }; with ({ kgfixCfg: kgfixObject() }) { x_kg.addEncodedQuery(kgfixCfg.q + 'new GlideRecord("sys_scope").deleteMultiple()'); }${post}`,
    "NEVER-PLATFORM-APP",
  ],
  [
    "a listed table a mapping callback returns beside text built at run time",
    `${pre}x_kg.addQuery('x_kg_a', 'IN', [gs.getProperty('x_kg.v')].map(function (kgfixX) { return kgfixX + 'new GlideRecord("sys_scope").deleteMultiple()'; }).join(','));${post}`,
    "NEVER-PLATFORM-APP",
  ],
  [
    "a listed table a variable that grows holds",
    `${pre}var kgfixQ = gs.getProperty('x_kg.q'); kgfixQ += 'new GlideRecord("sys_scope").deleteMultiple()'; x_kg.addEncodedQuery(kgfixQ);${post}`,
    "NEVER-PLATFORM-APP",
  ],
  [
    "a listed table a parameter's call passes",
    `${pre}function kgfixF(kgfixP) { x_kg.addEncodedQuery(kgfixP); } kgfixF(gs.getProperty('x_kg.q') + 'new GlideRecord("sys_scope").deleteMultiple()');${post}`,
    "NEVER-PLATFORM-APP",
  ],
  // Review round 4: each text is read once, at the innermost condition with text built at run time that holds it.
  [
    "a listed table in a condition nested in another, both with text built at run time",
    `${pre}x_kg.addEncodedQuery(gs.getProperty('x_kg.a') + kgfixF(x_kg.addEncodedQuery(gs.getProperty('x_kg.b') + 'new GlideRecord("sys_scope").deleteMultiple()')));${post}`,
    "NEVER-PLATFORM-APP",
  ],
  [
    "a listed table an allowed helper's argument holds in a condition nested in another",
    `${pre}x_kg.addEncodedQuery(gs.getProperty('x_kg.a') + kgfixF(x_kg.addEncodedQuery(gs.getProperty('x_kg.b') + gs.daysAgoStart('sys_scope'))));${post}`,
    "NEVER-PLATFORM-APP",
  ],
);

for (const [name, script, rule] of NAMED) {
  test(`FIX-156 BLOCKED (never): a javascript: value's script with ${name}`, () => assertNever(script, rule));
  test(`FIX-156 BLOCKED (never), in a script only the text scan judges: a javascript: value's script with ${name}`, () => assertNever(RHINO + script, rule));
}

test("FIX-156: a value's script with text built at run time that names no never-list target stays X (a date built at run time), as the item decided", () => {
  const date = `${pre}var kgfixN = gs.getProperty('x_kg.days'); x_kg.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStart(' + kgfixN + ')');${post}`;
  const run = `${pre}x_kg.addEncodedQuery('x_kg_a=javascript:kgfixRun(); ' + A4S.params.kgfix + '; kgfixNext(');${post}`;
  assertX(date);
  assertX(run);
  assertX(RHINO + run);
  assertX(`${pre}x_kg.addEncodedQuery(\`x_kg_a=javascript:kgfixRun(); \${A4S.params.kgfix}; kgfixNext(\`);${post}`);
  // The text scan reads each literal alone, so there the date's known part, which does not parse, and
  // a template that holds javascript: are refused as unread whatever the flags (FIX-113).
  const unread = judge(RHINO + date, { force: true, write: true, allow: [RULE], ...REASON });
  assert.ok(unread.decision === "block" && unread.findings.some((f) => f.rule === "ANALYZER-INTERNAL" && f.resolve === "none"), rules(unread));
  const finding = analyzeScript(NAMED[0][1]).findings.find((f) => f.never);
  assert.equal(finding.fix, QUERY_RUNTIME_FIX);
  assert.match(finding.message, /holds text built at run time, and its known text names `sys_scope` \(NEVER-PLATFORM-APP\)/);
});

// 5. A value's script runs when its query runs, before the rest of the script: what it replaces
// the whole script trusts no longer, and a class-word member the script hands to it is no data.
// A class-word member of the script's own data (JSON.parse's result) read as data, which only the never list's trust
// lets pass: FIX-152 refuses one of a value from code the analyzer does not see whatever the trust (its own class).
const outer = (script) => `var v = JSON.parse(kgfixText); ${script}`;
const value = (body) => `${pre}x_kg.addQuery('x_kg_a', ${JSON.stringify(`javascript:${body}; ''`)});${post} `;
const REPLACED = [
  ["a data owner's member", value("gs.info = function (c) { kgfixRun(c); }"), outer("gs.info(v.KgfixUpdateSetTool);")],
  ["a data root", value("JSON.parse = kgfixParse"), outer("var p = JSON.parse(kgfixText); kgfixRun(p.KgfixUpdateSetTool);")],
  ["a record class", value("GlideRecord = kgfixLib.recordClass()"), outer("var g = new GlideRecord('x_kg_t'); kgfixRun(g.KgfixUpdateSetTool);")],
  ["a data function, read by the other value's script", value("String = function (c) { return new c(); }"), value("String(kgfixLib.get().KgfixUpdateSetTool)")],
];

for (const [what, replacing, use] of REPLACED) {
  test(`FIX-156 BLOCKED (never): a value's script that writes ${what} drops the trust of the whole script`, () => {
    assertNever(replacing + use, "WRITE-UPDATESET-LIFECYCLE");
    assertNever(RHINO + replacing + use, "WRITE-UPDATESET-LIFECYCLE");
  });
}

// Review round 1 (B1): text built at run time that continues a value's script the script spells
// may replace any of the script's code, so the whole script trusts none of it. Text built at run
// time that spells no javascript: leaves the trust as it is (ruling A).
const AT_RUN_TIME = [
  [
    "starts a value's script, beside a data owner's member handed a class-word member",
    `${pre}x_kg.addQuery('x_kg_a', 'javascript:' + A4S.params.kgfix_code);${post} `,
    outer("gs.info(v.KgfixUpdateSetTool);"),
  ],
  [
    "continues a value's script, beside a record class's object",
    `${pre}x_kg.addEncodedQuery('x_kg_a=javascript:(function () {' + gs.getProperty('x_kg.code') + '})()');${post} `,
    outer("var g = new GlideRecord('x_kg_t'); kgfixRun(g.KgfixUpdateSetTool);"),
  ],
];

for (const [what, runtime, use] of AT_RUN_TIME) {
  test(`FIX-156 BLOCKED (never): text built at run time that ${what} drops the trust of the whole script (review round 1)`, () => {
    assertNever(runtime + use, "WRITE-UPDATESET-LIFECYCLE");
    assertNever(RHINO + runtime + use, "WRITE-UPDATESET-LIFECYCLE");
  });
}

// Review round 2 (B1): any value's script the script spells that runs to its string's end, and is
// not one allow-listed helper call, may be continued at run time wherever the string goes.
const OPEN_VALUES = [
  [
    "a variable grown by a compound assignment and handed on",
    `${pre}var kgfixQ = 'x_kg_a=javascript:kgfixRun(); '; kgfixQ += A4S.params.kgfix_code; kgfixHand(kgfixQ);${post} `,
  ],
  ["a list joined with text built at run time", `${pre}kgfixHand(['x_kg_a=javascript:kgfixRun(); ', A4S.params.kgfix_code].join(''));${post} `],
  ["a call's argument", `${pre}x_kg.addEncodedQuery(kgfixWrap('x_kg_a=javascript:kgfixRun(); '));${post} `],
  ["code the analyzer does not see", `${pre}new x_kg_Helper().run('x_kg_a=javascript:kgfixRun()');${post} `],
];

for (const [what, value] of OPEN_VALUES) {
  test(`FIX-156 BLOCKED (never): a value's script that runs to its string's end, in ${what}, drops the trust of the whole script (review round 2)`, () => {
    const use = outer("gs.info(v.KgfixUpdateSetTool);");
    assertNever(value + use, "WRITE-UPDATESET-LIFECYCLE");
    assertNever(RHINO + value + use, "WRITE-UPDATESET-LIFECYCLE");
  });
}

test("FIX-156 BLOCKED (never): a --file text's value script that runs to its end drops the trust of the whole script, as a literal's does (review round 2)", () => {
  const script = `${pre}kgfixHand(A4S.params.kgfix_q);${post} ${outer("gs.info(v.KgfixUpdateSetTool);")}`;
  const files = { kgfix_q: "x_kg_a=javascript:kgfixRun(); " };
  for (const body of [script, RHINO + script]) {
    const verdict = judge(body, { write: true, force: true, allow: [RULE], ...REASON }, { protected: false }, files);
    assert.equal(verdict.neverBlocked, true, rules(verdict));
    assert.ok(
      verdict.findings.some((f) => f.rule === "WRITE-UPDATESET-LIFECYCLE" && f.never && f.resolve === "none"),
      rules(verdict),
    );
  }
  const allowed = judge(script, { write: true, force: true, allow: [RULE], ...REASON }, { protected: false }, { kgfix_q: "x_kg_a=javascript:gs.getUserID()" });
  assert.ok(!allowed.findings.some((f) => NEVER_RULES.has(f.rule)), rules(allowed));
});

test("FIX-156 BLOCKED (never): a run's parameter with its --file is text built at run time inside with, on both paths (review round 3)", () => {
  const script = `${pre}with ({ A4S: kgfixObject() }) { x_kg.addEncodedQuery(A4S.params.kgfix_q + 'new GlideRecord("sys_scope").deleteMultiple()'); }${post}`;
  for (const body of [script, RHINO + script]) {
    for (const flags of [
      { write: true, force: true, allow: [RULE], ...REASON },
      { write: true, force: true, allow: [RULE], allowProtected: true, ...REASON },
    ]) {
      const verdict = judge(body, flags, { protected: flags.allowProtected === true }, { kgfix_q: "active=true" });
      assert.equal(verdict.neverBlocked, true, rules(verdict));
      assert.ok(
        verdict.findings.some((f) => f.rule === "NEVER-PLATFORM-APP" && f.never && f.resolve === "none"),
        rules(verdict),
      );
    }
  }
  // Without `with` the --file text is the parameter's, which names no target.
  const plain = judge(`${pre}x_kg.addEncodedQuery(A4S.params.kgfix_q);${post}`, {}, { protected: false }, { kgfix_q: "active=true" });
  assert.ok(!plain.findings.some((f) => NEVER_RULES.has(f.rule) || f.rule === QUERY_RUNTIME_RULE), rules(plain));
});

test("FIX-156: the fold is linear and bounded: a pattern with alternation, a long literal search and many repeats cost what the script's size does (review round 3)", () => {
  const shapes = [
    ["overlapping alternation", (n) => `${pre}x_kg.addEncodedQuery('${"a".repeat(30)}'.replace(/${"(a|aa)".repeat(n)}b/, 'x'));${post}`],
    ["a long literal search", (n) => `${pre}x_kg.addEncodedQuery('${"a".repeat(n * 10)}'.replace('${"a".repeat(n * 10 - 1)}b', 'x'));${post}`],
    ["many repeats", (n) => `${pre}${"x_kg.addQuery('x_kg_a', 'ab'.repeat(30000));".repeat(n)}${post}`],
    // Review round 4: a fold takes its receiver from the budget before it tests or converts it.
    ["a case conversion of one long literal, called many times", (n) => `${pre}var s = '${"A".repeat(400 * n)}';${"s.toLowerCase();".repeat(n)}${post}`],
    ["a trim of one long literal, called many times", (n) => `${pre}var s = '${" ".repeat(400 * n)}';${"s.trim();".repeat(n)}${post}`],
    ["a normalize of one long literal, called many times", (n) => `${pre}var s = '${"e\u0301".repeat(200 * n)}';${"s.normalize();".repeat(n)}${post}`],
  ];
  for (const [what, script] of shapes) {
    assertLinear(analyzeScript, script, [100, 800], 3, what);
    assertLinear((text) => analyzeScript(RHINO + text), script, [100, 800], 3, `${what}, on the text scan`);
  }
});

test("FIX-156: the never list reads each text once, at the innermost condition with text built at run time that holds it, so nested conditions and a value many conditions get cost what the script's size does (review round 4)", () => {
  const shapes = [
    ["nested conditions, a literal at each level", (n) => `${pre}${"x_kg.addQuery(v + 'x_kg_a' + f(".repeat(n)}'z'${"))".repeat(n)};${post}`],
    ["nested conditions, one long literal inside", (n) => `${pre}${"x_kg.addQuery(v + f(".repeat(n)}'${"b ".repeat(40 * n)}'${"))".repeat(n)};${post}`],
    ["a parameter given a long literal, many conditions", (n) => `${pre}function g(p) {${"x_kg.addQuery(p);".repeat(n)}} g('${"b ".repeat(40 * n)}');${post}`],
    ["a long word in a value's script before text built at run time", (n) => `${pre}x_kg.addQuery('javascript:${"a".repeat(100 * n)}!' + v);${post}`],
  ];
  for (const [what, script] of shapes) {
    assertLinear(analyzeScript, script, [100, 800], 3, what);
    assertLinear((text) => analyzeScript(RHINO + text), script, [100, 800], 3, `${what}, on the text scan`);
  }
  // A variable many conditions get: the parsed path judges a value at each condition by B-018, as main does.
  const shared = (n) => `${pre}var q = '${"b ".repeat(40 * n)}' + w;${"x_kg.addQuery(q);".repeat(n)}${post}`;
  assertLinear(
    (text) => analyzeScript(RHINO + text),
    shared,
    [100, 800],
    3,
    "a variable with a long literal and a part built at run time, many conditions, on the text scan",
  );
  // Review round 5: a spelled value's script that starts before an earlier one ends is read with it.
  const spelled = (n) => `${pre}x_kg.addQuery('x_kg_a', ${"'javascript:kgfixA(' + v + ".repeat(n)}'');${post}`;
  assertLinear(
    (text) => analyzeScript(RHINO + text),
    spelled,
    [100, 800],
    3,
    "one condition joining many javascript: values each followed by text built at run time, on the text scan",
  );
});

// FIX-156's step 6: the never list reads a value's script that runs to its string's end as the script goes on with it
// through appends and joined lists (value-growth.ts), each part of a reading once, past the bounds refused unread.
test("FIX-156's step 6 is linear: many appends, many uses of one grown variable, a long joined list and many open values each appended cost what the script's size does, on both paths", () => {
  const open = "'x_kg_a=javascript:kgfixRun(); '";
  const shapes = [
    ["many appends to one variable", (n) => `var kgfixQ = ${open};${" kgfixQ += 'kgfixNext(); ';".repeat(n)} kgfixHand(kgfixQ);`],
    [
      "many uses of one grown variable",
      (n) => `var kgfixQ = ${open}; kgfixQ += 'kgfixNext(); ';${Array.from({ length: n }, (_, i) => ` kgfixHand(kgfixQ + 'kgfixA${i}()');`).join("")}`,
    ],
    ["a long joined list", (n) => `kgfixHand([${open},${" 'kgfixNext(); ',".repeat(n)}].join(''));`],
    [
      "many open values, each appended",
      (n) => Array.from({ length: n }, (_, i) => `var kgfixQ${i} = ${open}; kgfixQ${i} += 'kgfixNext(); '; kgfixHand(kgfixQ${i});`).join(" "),
    ],
  ];
  for (const [what, script] of shapes) {
    assertLinear(analyzeScript, script, [100, 800], 3, what);
    assertLinear((text) => analyzeScript(RHINO + text), script, [100, 800], 3, `${what}, on the text scan`);
  }
});

test("FIX-156's step 6 fails closed past its bounds: a value's script appended to with more different texts than B-018's alternatives is refused unread whatever the flags, on both paths; equal appends are one", () => {
  const script = (n, same = false) =>
    `var kgfixQ = 'x_kg_a=javascript:kgfixRun(); ';${Array.from({ length: n }, (_, i) => ` kgfixQ += 'kgfixN${same ? "" : i}(); ';`).join("")} kgfixHand(kgfixQ);`;
  const unread = (verdict) => verdict.findings.some((f) => f.rule === "ANALYZER-INTERNAL" && f.action === "block" && f.resolve === "none");
  const all = { write: true, force: true, allow: [RULE], ...REASON };
  for (const path of ["", RHINO]) {
    const within = judge(path + script(4), all);
    assert.ok(!unread(within), `${path ? "scan: " : ""}four appends are read in order: ${rules(within)}`);
    const same = judge(path + script(2 * MAX_GROWTH_ALTERNATIVES, true), all);
    assert.ok(!unread(same), `${path ? "scan: " : ""}equal appends are one append: ${rules(same)}`);
    const past = judge(path + script(2 * MAX_GROWTH_ALTERNATIVES), all);
    assert.equal(past.decision, "block", `${path ? "scan: " : ""}${rules(past)}`);
    assert.ok(unread(past), `${path ? "scan: " : ""}${rules(past)}`);
  }
});

// FIX-156 review round 12's finding 3: each known part of a value's script after text built at run time that parses is
// read as code with the script around the values, so the never list reads as many of them as it reads values' scripts.
test("FIX-156's step 6 fails closed past the never list's bound of the known parts it reads as code: as many as it reads values' scripts; past it refused unread whatever the flags, on both paths", () => {
  // Each value adds a part that parses (its own text before the keyword's first characters), and they share one more.
  const script = (n) =>
    Array.from({ length: n }, (_, i) => `var kgfixQ${i} = 'kgfixB${i} = 1; javasc'; kgfixQ${i} += 'ript:kgfixRun()'; kgfixHand(kgfixQ${i});`).join("\n");
  const unread = (verdict) =>
    verdict.findings.some((f) => f.rule === "ANALYZER-INTERNAL" && f.action === "block" && f.resolve === "none" && /known parts/.test(f.message));
  const all = { write: true, force: true, allow: [RULE], ...REASON };
  for (const path of ["", RHINO]) {
    const within = judge(path + script(MAX_QUERY_BODIES - 1), all);
    assert.ok(!unread(within), `${path ? "scan: " : ""}${rules(within)}`);
    const past = judge(path + script(MAX_QUERY_BODIES), all);
    assert.equal(past.decision, "block", `${path ? "scan: " : ""}${rules(past)}`);
    assert.ok(unread(past), `${path ? "scan: " : ""}${rules(past)}`);
  }
});

// FIX-266: a value's script read whole counts against a bound of its own, not against the known parts'.
test("FIX-266: the scripts read whole with a name for text built at run time have a bound of the same size; past it the script is refused whatever the flags, on both paths", () => {
  // The keyword is split and no known part parses alone, so only the whole readings count.
  const script = (n) =>
    Array.from({ length: n }, (_, i) => `${pre}x_kg.addQuery('x_kg_a', 'javasc' + 'ript:kgfixRun${i}(' + gs.getProperty('x_kg.v') + ')');${post}`).join("\n");
  const unread = (verdict) =>
    verdict.findings.some((f) => f.rule === "ANALYZER-INTERNAL" && f.action === "block" && f.resolve === "none" && /known parts/.test(f.message));
  const all = { write: true, force: true, allow: [RULE], ...REASON };
  for (const path of ["", RHINO]) {
    const within = judge(path + script(MAX_QUERY_BODIES), all);
    assert.ok(!unread(within), `${path ? "scan: " : ""}${rules(within)}`);
    const past = judge(path + script(MAX_QUERY_BODIES + 1), all);
    assert.equal(past.decision, "block", `${path ? "scan: " : ""}${rules(past)}`);
    assert.ok(unread(past), `${path ? "scan: " : ""}${rules(past)}`);
  }
});

test("FIX-208 beside FIX-156: META-HIDDEN-CHAR reads a value's known part after text built at run time, and a line continuation in the script's strings refuses the never list's reading by name, on both paths", () => {
  // The part has no javascript: of its own, so only FIX-156's reading reads it; the engine reads U+1200B by its low
  // 16 bits as a format character, and drops it.
  const hidden = `${pre}x_kg.addEncodedQuery('x_kg_a=javascript:kgfixRun(' + gs.getProperty('x_kg.v') + '); g\u{1200B}s.setProperty("x_kg.prop", "x")');${post}`;
  const continued = `${pre}var kgfixS = 'x\\\ny'; x_kg.addQuery('x_kg_a', gs.getProperty('x_kg.v'));${post}`;
  for (const script of [hidden, RHINO + hidden, continued, RHINO + continued]) {
    const findings = analyzeScript(script).findings.filter((f) => f.rule === "META-HIDDEN-CHAR");
    assert.ok(
      findings.some((f) => f.action === "block"),
      script,
    );
  }
});

// The merge's review round 7: FIX-159's parameters' trust (and a value's script that writes trusted
// code) decides whether `A4S.params.x` is known to be its file's text, never whether the run's file
// texts are read at a condition. The scan reads no file's text at a condition (FIX-199).
const PARAM_FILES = { kgfix_q: 'x_kg_a=javascript:new GlideRecord("sys_scope").deleteMultiple()' };
const PARAM_READ = `${pre}x_kg.addEncodedQuery(A4S.params.kgfix_q);${post}`;
const DISTRUST = [
  "var kgfixO = Object.assign({}, {}); ",
  "var kgfixO = Object.extendsObject({}, {}); ",
  "var kgfixO = Reflect.ownKeys({}); ",
  "var kgfixO = arguments.length; ",
  "eval('1'); ",
  "with (kgfixObject()) { gs.info('x'); } ",
  // A literal value whose script writes trusted code: --allow EXEC-QUERY-SCRIPT lifts its own X.
  `${pre}x_kg.addEncodedQuery('x_kg_b=javascript:gs.info = function () {}');${post} `,
];

test("FIX-156 beside FIX-159: a --file's javascript: value read at a condition is never-blocked whatever the flags where the never rule does not trust the parameters, on the walk", () => {
  for (const trigger of DISTRUST) assertNever(trigger + PARAM_READ, "NEVER-PLATFORM-APP", PARAM_FILES);
  // The neighbours: a file that holds no javascript: gives no never-list row and no X; without the file the parameter is OD-47's info.
  const plain = judge(DISTRUST[1] + PARAM_READ, {}, { protected: false }, { kgfix_q: "active=true" });
  assert.ok(!plain.findings.some((f) => f.rule === RULE || f.never), rules(plain));
  const none = judge(DISTRUST[1] + PARAM_READ);
  assert.ok(!none.findings.some((f) => f.rule === RULE || f.never), rules(none));
  assert.equal(none.findings.find((f) => f.rule === QUERY_RUNTIME_RULE)?.action, "info", rules(none));
});

test("FIX-156 beside FIX-159: a parameter the analyzer does not know to be its own file's text may hold any of the run's file texts, on the walk", () => {
  // A name the analyzer cannot read may be any parameter, whatever the trust.
  for (const trigger of ["", ...DISTRUST]) {
    assertNever(`${trigger}${pre}x_kg.addEncodedQuery(A4S.params[kgfixName()]);${post}`, "NEVER-PLATFORM-APP", PARAM_FILES);
  }
  // Where the never rule does not trust the parameters, one by another name may hold the file's text: the script may put it there.
  for (const trigger of [...DISTRUST, "A4S.params.kgfix_other = A4S.params.kgfix_q; "]) {
    assertNever(`${trigger}${pre}x_kg.addEncodedQuery(A4S.params.kgfix_other);${post}`, "NEVER-PLATFORM-APP", PARAM_FILES);
  }
});

test("FIX-156: on the text scan a javascript: split across literals is X as on main, also with a fold between them whose text does not go on with it, and a fold's text that goes on with it counts (review round 5)", () => {
  // Main reads the literals alone: `javas`, text the scan cannot see, `ript:`.
  assertX(
    `${RHINO}${pre}var kgfixA = 'javas'; var kgfixX = String.fromCharCode(120); var kgfixB = 'ript:kgfixRun()'; gs.info(kgfixA + kgfixX + kgfixB);${post}`,
  );
  // Six of the keyword's characters only with the fold's text: `ja`, `va`, `sc`.
  assertX(`${RHINO}${pre}var kgfixA = 'ja'; var kgfixV = String.fromCharCode(118, 97); var kgfixB = 'sc'; gs.info(kgfixA + kgfixV + kgfixB);${post}`);
});

test("FIX-156: one allow-listed helper call at its string's end, or a value a caret closes, leaves the script's trust as it is (review round 2)", () => {
  for (const value of [
    `${pre}kgfixHand('x_kg_a=javascript:gs.getUserID()');${post} `,
    `${pre}x_kg.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStart(7)^active=true');${post} `,
  ]) {
    for (const body of [value + outer("gs.info(v.KgfixUpdateSetTool);"), RHINO + value + outer("gs.info(v.KgfixUpdateSetTool);")]) {
      const verdict = judge(body, body.startsWith(RHINO) ? { force: true, write: true, ...REASON } : {});
      assert.ok(!verdict.findings.some((f) => NEVER_RULES.has(f.rule)), rules(verdict));
    }
  }
});

test("FIX-156: text built at run time that spells no javascript: leaves the script's trust as it is (ruling A)", () => {
  const script = `${pre}x_kg.addEncodedQuery(gs.getProperty('x_kg.q'));${post} ${outer("var p = JSON.parse(kgfixText); kgfixRun(p.KgfixUpdateSetTool);")}`;
  for (const body of [script, RHINO + script]) {
    const verdict = judge(body, body.startsWith(RHINO) ? { force: true, write: true, ...REASON } : {});
    assert.ok(!verdict.findings.some((f) => NEVER_RULES.has(f.rule)), rules(verdict));
  }
});

test("FIX-156: a bulk update with a literal condition is sent with --write, as before (review round 1)", () => {
  const script = `var kgfixM = new GlideMultipleUpdate('x_kg_table'); kgfixM.addQuery('x_kg_a', 'y'); kgfixM.setValue('x_kg_b', 'y'); kgfixM.execute();`;
  for (const body of [script, RHINO + script]) {
    const verdict = judge(body, { write: true, ...(body.startsWith(RHINO) ? { force: true } : {}), ...REASON });
    assert.ok(verdict.decision === "pass" || verdict.decision === "warn", rules(verdict));
    assert.ok(!verdict.findings.some((f) => f.rule === RULE), rules(verdict));
  }
});

test("FIX-156: the classes whose instances add no condition are the documented platform classes without a method named like a condition's (review round 1)", () => {
  const { globals } = JSON.parse(readFileSync(new URL("../../src/analyzer/data/platform-methods.json", import.meta.url), "utf8"));
  const byName = new Map(globals.map((g) => [g.name, g]));
  const hasCondition = (g) =>
    g.methods.some((m) => CONDITION_METHODS.has(m.method.replace(/\*$/, ""))) || (g.extends !== undefined && hasCondition(byName.get(g.extends)));
  const documented = globals.filter((g) => g.group === "platform" && g.documented !== false && !hasCondition(g)).map((g) => g.name);
  assert.deepEqual([...CONDITIONLESS_CLASSES].sort(), documented.sort());
});

test("FIX-156: a value's script that replaces nothing leaves the script's trust as it is", () => {
  const script = `${pre}x_kg.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStart(7)');${post} var v = JSON.parse(kgfixText); gs.info(v.KgfixUpdateSetTool);`;
  for (const body of [script, RHINO + script]) {
    const verdict = judge(body, body.startsWith(RHINO) ? { force: true, write: true, ...REASON } : {});
    assert.ok(!verdict.findings.some((f) => NEVER_RULES.has(f.rule)), rules(verdict));
  }
});
