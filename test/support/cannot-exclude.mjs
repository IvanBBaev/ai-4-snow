// FIX-112's tables of what the analysis cannot complete or resolve, and the runs each case is judged as (FIX-222 moved
// them out of test/analyzer/bypass.test.js byte-identically, with `export`, so that two files each run half of each
// table; test/split-parts.test.js checks that each row runs once).
import assert from "node:assert/strict";
import { RULE_CATALOG, judgeScript } from "../../build/analyzer/verdict.js";
import { NEVER_RULES } from "../../build/never/index.js";
import { flags, RHINO_LINE, WALK_CRASH } from "./bypass.mjs";
import { approvalsOf } from "./approve.mjs";

/**
 * The runs a case is judged as: no flag, --write, --force --write, --allow of every rule it has
 * (with --force --write --allow-heavy), and a protected profile with --allow-protected and the rest.
 */
function cannotExcludeRuns(script, raw) {
  const judge = (over, isProtected = false) =>
    judgeScript(script, { flags: flags(over), context: { protected: isProtected }, all: true, ...(raw ? { raw: true } : {}) });
  const first = judge({});
  const allow = approvalsOf(first.findings, (f) => RULE_CATALOG.get(f.rule)?.tier === "X" && !NEVER_RULES.has(f.rule));
  const every = { write: true, force: true, allow, reason: "x" };
  return [
    ["no flag", first],
    ["--write", judge({ write: true, reason: "x" })],
    ["--force --write", judge({ write: true, force: true, reason: "x" })],
    [`--allow ${allow.join(" --allow ") || "(no rule)"} --force --write --allow-heavy`, judge({ ...every, allowHeavy: true })],
    ["a protected profile with --allow-protected --force --write --allow", judge({ ...every, allowProtected: true }, true)],
  ];
}

/** Refused in every run: blocked (a protected profile may refuse the write first), each expected finding a block no flag lowers or names. */
export function assertCannotExclude(script, expected, raw = false) {
  for (const [how, verdict] of cannotExcludeRuns(script, raw)) {
    const blocks = verdict.findings.filter((f) => f.action === "block").map((f) => f.rule);
    const refused = verdict.decision === "block" || (how.startsWith("a protected") && verdict.decision === "protected");
    assert.ok(refused, `${how}: ${verdict.decision} (${blocks.join(", ")})`);
    for (const rule of expected) {
      const finding = verdict.findings.find((f) => f.rule === rule && f.action === "block");
      assert.ok(finding, `${how}: ${rule} does not block; got ${verdict.findings.map((f) => `${f.rule}:${f.action}`).join(", ")}`);
      assert.ok(!verdict.forced.includes(rule), `${how}: ${rule} was forced`);
      assert.equal(finding.unlock, undefined, `${how}: ${rule} names a flag`);
      // META-WRAPPER-INTERNAL is certain: nothing lowers it, though its fix is to change the script.
      if (rule !== "META-WRAPPER-INTERNAL") assert.equal(finding.resolve, "none", `${how}: ${rule}`);
    }
  }
}

export const SWITCH = "WRITE-UPDATESET-SWITCH";
/** A getter, its owner or the method that runs it, by a bracketed name that is no literal: a name held in a variable, a joined one, one the analysis cannot read. */
const BRACKETED_NAMES = [
  ["the getter by a name held in a variable", "var kgfixG = 'get'; Reflect[kgfixG](gs, 'setCurrentApplicationId')('kgfix');", SWITCH],
  ["the getter by a joined name", "Reflect['g' + 'et'](gs, 'setCurrentUpdateSetId')('kgfix');", SWITCH],
  ["the getter run by a call method named in a variable", "var kgfixC = 'call'; Reflect.get[kgfixC](null, gs, 'setCurrentApplicationId')('kgfix');", SWITCH],
  [
    "Object's descriptor getter by a name held in a variable",
    "var kgfixD = 'getOwnPropertyDescriptor'; Object[kgfixD](gs, 'setCurrentUpdateSetId').value('kgfix');",
    SWITCH,
  ],
  [
    "Reflect as the global object's member by a name held in a variable",
    "var kgfixR = 'Reflect'; this[kgfixR].get(gs, 'setCurrentApplicationId')('kgfix');",
    SWITCH,
  ],
  ["the getter by a name the analysis cannot read", "Reflect[kgfixG](gs, kgfixName)('kgfix');", "META-WRAPPER-INTERNAL"],
];
/** A member read by reflection: the review's forms of B-259's round 9 and FIX-112's own (B-259's reflective-value-flow draft). */
const REFLECTION = [
  ["Reflect.get", "Reflect.get(gs, 'setCurrentApplicationId')('kgfix');", SWITCH],
  ["Reflect.get of global.gs", "Reflect.get(global.gs, 'setCurrentUpdateSetId')('kgfix');", SWITCH],
  ["a name held in a variable", "var kgfixM = 'setCurrentApplicationId'; Reflect.get(gs, kgfixM)('kgfix');", SWITCH],
  ["a name chosen among literals", "Reflect.get(gs, kgfixPick ? 'setCurrentUpdateSetId' : 'getUserID')('kgfix');", SWITCH],
  [
    "a name the analyzer cannot read, in a script that names a switch method",
    "Reflect.get(gs, kgfixName)('kgfix'); var kgfixNote = 'setCurrentUpdateSetId';",
    SWITCH,
  ],
  ["Reflect.getOwnPropertyDescriptor", "Reflect.getOwnPropertyDescriptor(gs, 'setCurrentApplicationId').value('kgfix');", SWITCH],
  ["Object.getOwnPropertyDescriptor", "Object.getOwnPropertyDescriptor(gs, 'setCurrentUpdateSetId').value('kgfix');", SWITCH],
  ["Reflect.apply of the member", "Reflect.apply(Reflect.get(gs, 'setCurrentApplicationId'), gs, ['kgfix']);", SWITCH],
  ["Reflect.apply of the getter", "Reflect.apply(Reflect.get, null, [gs, 'setCurrentUpdateSetId'])('kgfix');", SWITCH],
  ["the member taken, then run by call", "var kgfixF = Reflect.get(gs, 'setCurrentApplicationId'); kgfixF.call(gs, 'kgfix');", SWITCH],
  ["the getter run by call", "Reflect.get.call(null, gs, 'setCurrentApplicationId')('kgfix');", SWITCH],
  ["the getter run by apply", "Reflect.get.apply(null, [gs, 'setCurrentUpdateSetId'])('kgfix');", SWITCH],
  ["the getter bound", "Reflect.get.bind(null, gs)('setCurrentApplicationId')('kgfix');", SWITCH],
  ["the getter bound, then called later", "var kgfixG = Reflect.get.bind(null, gs); kgfixG('setCurrentApplicationId')('kgfix');", SWITCH],
  ["an alias of Reflect", "var kgfixR = Reflect; kgfixR.get(gs, 'setCurrentApplicationId')('kgfix');", SWITCH],
  ["an alias of an alias", "var kgfixR = Reflect; var kgfixS = kgfixR; kgfixS.get(gs, 'setCurrentApplicationId')('kgfix');", SWITCH],
  ["an alias of the getter", "var kgfixG = Reflect.get; kgfixG(gs, 'setCurrentUpdateSetId')('kgfix');", SWITCH],
  ["the getter destructured", "var { get } = Reflect; get(gs, 'setCurrentApplicationId')('kgfix');", SWITCH],
  ["the getter inside with", "with (Reflect) { get(gs, 'setCurrentApplicationId')('kgfix'); }", SWITCH],
  ["the getter by a name in brackets", "Reflect['get'](gs, 'setCurrentApplicationId')('kgfix');", SWITCH],
  ["the getter through the global object", "this.Reflect.get(gs, 'setCurrentUpdateSetId')('kgfix');", SWITCH],
  ["the getter at the end of a sequence", "(0, Reflect.get)(gs, 'setCurrentApplicationId')('kgfix');", SWITCH],
  ["Reflect at the end of a sequence", "(0, Reflect).get(gs, 'setCurrentUpdateSetId')('kgfix');", SWITCH],
  ["the getter in a branch", "(kgfixPick ? Reflect.get : kgfixOther)(gs, 'setCurrentApplicationId')('kgfix');", SWITCH],
  ["the getter in an array", "[Reflect.get][0](gs, 'setCurrentApplicationId')('kgfix');", SWITCH],
  ["Reflect in an array", "[Reflect][0].get(gs, 'setCurrentUpdateSetId')('kgfix');", SWITCH],
  ["Object in an array", "[Object][0].getOwnPropertyDescriptor(gs, 'setCurrentApplicationId').value('kgfix');", SWITCH],
  ["the getter in an object", "var kgfixO = { g: Reflect.get }; kgfixO.g(gs, 'setCurrentApplicationId')('kgfix');", SWITCH],
  ["the getter returned", "function kgfixG() { return Reflect.get; } kgfixG()(gs, 'setCurrentUpdateSetId')('kgfix');", SWITCH],
  ["the getter handed to a helper", "kgfixLib.wrap(Reflect.get)(gs, 'setCurrentApplicationId')('kgfix');", SWITCH],
  ["the getter run by Function.prototype.call", "Function.prototype.call.call(Reflect.get, null, gs, 'setCurrentApplicationId')('kgfix');", SWITCH],
  ["spread arguments", "Reflect.get(...[gs, 'setCurrentApplicationId'])('kgfix');", SWITCH],
  ["the session user's savePreference", "var kgfixU = gs.getUser(); Reflect.get(kgfixU, 'savePreference')('sys_update_set', 'kgfix');", SWITCH],
  ["B-019's setProperty", "Reflect.get(gs, 'setProperty')('glide.rollback.kgfix', 'x');", "NEVER-CONTROL"],
  ["B-019's setProperty by a descriptor", "Object.getOwnPropertyDescriptor(gs, 'setProperty').value('glide.rollback.kgfix', 'x');", "NEVER-CONTROL"],
  ["a namespace's class word", "function kgfixRun(C) { return new C(); } kgfixRun(Reflect.get(SNC, 'UpdateSetMover'));", "WRITE-UPDATESET-LIFECYCLE"],
  ["a scope's class word, built", "new (Reflect.get(x_kg_app, 'KgfixCommitApi'))();", "WRITE-UPDATESET-LIFECYCLE"],
  ["a getter from code the analyzer does not see, given a switch method's name", "kgfixLib.getter()(gs, 'setCurrentApplicationId')('kgfix');", SWITCH],
  [
    "a getter from code the analyzer does not see, given a switch method's name in a variable",
    "var kgfixM = 'setCurrentUpdateSetId'; kgfixLib.getter()(gs, kgfixM)('kgfix');",
    SWITCH,
  ],
  // Given a name the analyzer cannot read, in a script that names no switch method: a member read by such a name.
  [
    "a getter from code the analyzer does not see, given a name the analyzer cannot read",
    "kgfixLib.getter()(gs, kgfixName)('kgfix');",
    "META-WRAPPER-INTERNAL",
  ],
  // An enumeration of values of anything but a literal hands out its members, by names the analyzer
  // cannot tell: refused as such a member's read (META-WRAPPER-INTERNAL; a switch on a --raw run).
  [
    "the values of a parameter that holds a global",
    "function kgfixAll(o) { return Object.values(o); } kgfixAll(gs).forEach(function (f) { f('kgfix'); });",
    "META-WRAPPER-INTERNAL",
  ],
  ["the values of gs", "Object.values(gs).forEach(function (f) { f('kgfix'); });", "META-WRAPPER-INTERNAL"],
  ["the entries of the global object", "Object.entries(this).forEach(function (e) { kgfixRun(e[1]); });", "META-WRAPPER-INTERNAL"],
  ["the values of the session user", "Object.values(gs.getUser()).forEach(function (f) { f('kgfix'); });", "META-WRAPPER-INTERNAL"],
  // Moved from GAPS (FIX-048's pin): no member and no string names the method.
  ["one of gs's values taken by its index, then called", "var kgfixM = Object.values(gs)[3]; kgfixM('x_kg_flag', 'x');", "META-WRAPPER-INTERNAL"],
  // A getter, its owner or a method that runs it by a bracketed name that is no literal (review
  // round 1): read by the one string the name folds to, else a member by a name the analysis cannot resolve.
  ...BRACKETED_NAMES,
  // Object where the scan does not read the member it uses, and the global object's bracketed member (review round 1).
  ["Object's values by a name in brackets", "Object['values'](gs).forEach(function (f) { f('kgfix'); });", "META-WRAPPER-INTERNAL"],
  ["Object's descriptor getter by a name in brackets", "Object['getOwnPropertyDescriptor'](gs, 'setCurrentApplicationId').value('kgfix');", SWITCH],
  ["Object's values by a name held in a variable", "var kgfixV = 'values'; Object[kgfixV](gs).forEach(function (f) { f('kgfix'); });", "META-WRAPPER-INTERNAL"],
  ["Object in an array, then its values", "[Object][0].values(gs).forEach(function (f) { f('kgfix'); });", "META-WRAPPER-INTERNAL"],
  ["Object at the end of a sequence, then its values", "(0, Object).values(gs).forEach(function (f) { f('kgfix'); });", "META-WRAPPER-INTERNAL"],
  ["Object in a branch, then its values", "(kgfixPick ? Object : kgfixOther).values(gs).forEach(function (f) { f('kgfix'); });", "META-WRAPPER-INTERNAL"],
  [
    "Object handed to the script's own function",
    "function kgfixVals(O) { return O.values(gs); } kgfixVals(Object).forEach(function (f) { f('kgfix'); });",
    "META-WRAPPER-INTERNAL",
  ],
  ["Object's values destructured", "var { values } = Object; values(gs).forEach(function (f) { f('kgfix'); });", "META-WRAPPER-INTERNAL"],
  ["an alias of Object's values", "var kgfixV = Object.values; kgfixV(gs).forEach(function (f) { f('kgfix'); });", "META-WRAPPER-INTERNAL"],
  ["Object's values by its bare name inside with", "with (Object) { values(gs).forEach(function (f) { f('kgfix'); }); }", "META-WRAPPER-INTERNAL"],
  ["Reflect as the global object's member in brackets", "this['Reflect'].get(gs, 'setCurrentUpdateSetId')('kgfix');", SWITCH],
  ["Object as the global object's member in brackets", "global['Object'].values(gs).forEach(function (f) { f('kgfix'); });", "META-WRAPPER-INTERNAL"],
];

/**
 * A bracketed name the analysis reads only loosely (review round 2): a held name a `with` object
 * from unseen code may shadow, and a destructuring pattern's default, which stands for the value it
 * destructures. Each holds a harmless name, which the run may replace with a getter's.
 */
const LOOSE_NAMES = [
  ["the getter by a held name a with object may shadow", "var kgfixG = 'apply'; with (kgfixLib.scope()) { Reflect[kgfixG](gs, kgfixName)('kgfix'); }"],
  ["the getter by an object pattern's default", "var { kgfixG = 'apply' } = kgfixCfg; Reflect[kgfixG](gs, kgfixName)('kgfix');"],
  ["the getter by an array pattern's default", "var [kgfixG = 'apply'] = kgfixList; Reflect[kgfixG](gs, kgfixName)('kgfix');"],
  ["Object's enumerator by an object pattern's default", "var { kgfixV = 'keys' } = kgfixCfg; Object[kgfixV](gs).forEach(function (f) { f('kgfix'); });"],
  [
    "the global object's member by a held name a with object may shadow",
    "var kgfixR = 'JSON'; with (kgfixLib.scope()) { this[kgfixR].get(gs, kgfixName)('kgfix'); }",
  ],
  [
    "the global object's member by an array pattern's default",
    "var [kgfixO = 'JSON'] = kgfixList; global[kgfixO].values(gs).forEach(function (f) { f('kgfix'); });",
  ],
  // On a variable that holds the global object, as a dotted or literal-bracket member of anything is read (review round 3).
  [
    "an alias of this, by a held name a with object may shadow",
    "var kgfixG = this; var kgfixR = 'JSON'; with (kgfixLib.scope()) { kgfixG[kgfixR].get(gs, kgfixName)('kgfix'); }",
  ],
  ["an alias of this, by an object pattern's default", "var kgfixG = this; var { kgfixR = 'JSON' } = kgfixCfg; kgfixG[kgfixR].get(gs, kgfixName)('kgfix');"],
  [
    "an alias of this, by an array pattern's default",
    "var kgfixG = this; var [kgfixO = 'JSON'] = kgfixList; kgfixG[kgfixO].values(gs).forEach(function (f) { f('kgfix'); });",
  ],
  [
    "an alias of global, by an object pattern's default",
    "var kgfixG = global; var { kgfixO = 'JSON' } = kgfixCfg; kgfixG[kgfixO].values(gs).forEach(function (f) { f('kgfix'); });",
  ],
];

/** A name inside `with` the analysis cannot tie to its object (FIX-063's glideproperties-with). */
const WITH_NAMES = [
  ["set() by its bare name inside with (GlideProperties)", "with (GlideProperties) { set('glide.rollback.kgfix', 'x'); }"],
  ["set() by its bare name inside with (global.GlideProperties)", "with (global.GlideProperties) { set('glide.rollback.kgfix', 'x'); }"],
  ["set() by its bare name inside with on an alias of GlideProperties", "var kgfixP = GlideProperties; with (kgfixP) { set('glide.rollback.kgfix', 'x'); }"],
  ["set() by its bare name, run by call, inside with (GlideProperties)", "with (GlideProperties) { set.call(null, 'glide.rollback.kgfix', 'x'); }"],
  ["set() by its bare name, run by apply, inside with (GlideProperties)", "with (GlideProperties) { set.apply(null, ['glide.rollback.kgfix', 'x']); }"],
  ["set() by its bare name inside with on a value from code the analyzer does not see", "with (kgfixLib.props()) { set('glide.rollback.kgfix', 'x'); }"],
];

/** The same set() run by bind, Reflect.apply, or apply with a list held in a variable: a never row on both paths (WRITE-POLICY-PROPERTY on the walk, FIX-048's; the listed property on the scan). */
const WITH_RUNS = [
  ["set() by its bare name, bound, inside with (GlideProperties)", "with (GlideProperties) { set.bind(null)('glide.rollback.kgfix', 'x'); }"],
  [
    "set() by its bare name, run by Reflect.apply, inside with (GlideProperties)",
    "with (GlideProperties) { Reflect.apply(set, null, ['glide.rollback.kgfix', 'x']); }",
  ],
  [
    "set() by its bare name, run by apply with a list held in a variable, inside with (GlideProperties)",
    "var kgfixA = ['glide.rollback.kgfix', 'x']; with (GlideProperties) { set.apply(null, kgfixA); }",
  ],
];

/**
 * A listed table's name spelled in part past each limit B-019's plain spelling had (at and past it),
 * and the forms FIX-065's review round 2 found where a read stopped before its expression's end, a
 * default was not read as a value, or an arrow's parameter list held a call: refused on both paths
 * since FIX-065's grammar of a table argument; pinned here as cases of the class (the bare-comparison
 * `?:` is pinned in BLOCKED).
 */
const assigned = (n) =>
  `var t = 'x_kg_0';${Array.from({ length: n - 2 }, (_, i) => ` if (kgfixC${i}) t = 'x_kg_${i + 1}';`).join("")} if (kgfixC) t = 'sys_aud' + kgfixTail;`;
const chosen = (n) => `var t = ${Array.from({ length: n - 1 }, (_, i) => `kgfixC${i} ? 'x_kg_${i}' : `).join("")}'sys_aud' + kgfixTail;`;
const chained = (n) => `var v1 = 'sys_aud' + kgfixTail;${Array.from({ length: n - 2 }, (_, i) => ` var v${i + 2} = v${i + 1};`).join("")} var t = v${n - 1};`;
const longOperand = (n) => `var t = kgfixF('${"x".repeat(n - 10)}') + 'sys_aud' + kgfixTail;`;
const BOUNDS = [
  ["16 spellings, at the old limit", chosen(16)],
  ["17 spellings, past it", chosen(17)],
  ["16 assignments, at the old limit", assigned(16)],
  ["17 assignments, past it", assigned(17)],
  ["8 variables deep, at the old limit", chained(8)],
  ["9 variables deep, past it", chained(9)],
  ["an operand of 512 characters, at the old limit", longOperand(512)],
  ["an operand of 513 characters, past it", longOperand(513)],
  ["a prepend after a member of a parenthesised value", "var t = 'scope'; t = (kgfixP || 'SYS_').toLowerCase() + t;"],
  ["a prepend under a ?: whose test reads a member of a literal", "var t = '_scope'; t = 'x'.length ? gs.getProperty('x_acme.prefix') + t : t;"],
  ["a prepend under a ?: whose test is a comparison", "var t = '_scope'; t = kgfixA == kgfixB ? gs.getProperty('x_acme.prefix') + t : t;"],
  ["a prepend in the last expression of a sequence", "var t = '_scope'; t = (kgfixRun(), gs.getProperty('x_acme.prefix') + t);"],
  [
    "a growth read through a sequence in the argument",
    "var t = gs.getProperty('x_acme.prefix'); t += '_scope'; var gr = new GlideRecord((0, t)); gr.get(kgfixId); gr.deleteRecord();",
  ],
  ["a prepend to a destructuring default", "var { t = '_scope' } = kgfixCfg; t = gs.getProperty('x_acme.prefix') + t;"],
  [
    "a prepend to a parameter's default",
    "function kgfixOpen(t = '_scope') { t = gs.getProperty('x_acme.prefix') + t; var gr = new GlideRecord(t); gr.get(kgfixId); gr.deleteRecord(); } kgfixOpen(kind);",
  ],
  ["a destructuring default spelled in part", "var { t = 'sys_sco' + kgfixTail } = kgfixCfg;"],
  [
    "a parameter's default spelled in part",
    "function kgfixOpen(t = 'sys_sco' + kgfixTail) { var gr = new GlideRecord(t); gr.get(kgfixId); gr.deleteRecord(); } kgfixOpen();",
  ],
  [
    "a suffix added by += to an arrow's parameter, in a list that holds a call",
    "var kgfixOpen = (t = 'x_kg_', u = kgfixD()) => { t += '_scope'; var gr = new GlideRecord(t); gr.get(kgfixId); gr.deleteRecord(); }; kgfixOpen(kind);",
  ],
  [
    "a suffix added by += to a function's parameter, after a default that holds a call",
    "function kgfixOpen(u = kgfixD(1), t) { t += '_scope'; var gr = new GlideRecord(t); gr.get(kgfixId); gr.deleteRecord(); } var t = 'x_kg_'; kgfixOpen(1, kind);",
  ],
];
export const BOUNDS_WRITE = " var gr = new GlideRecord(t); gr.get(kgfixId); gr.deleteRecord();";
/** The listed rows a name spelled `sys_aud…` or `sys_sco…` in part may be. */
const boundRule = (opening) => (opening.includes("'sys_aud'") ? "NEVER-EVIDENCE" : "NEVER-PLATFORM-APP");
const boundScript = (opening) => `kgfixPrepare(); ${opening.includes("new GlideRecord") ? opening : `${opening}${BOUNDS_WRITE}`}`;

/** Moved from GAPS (FIX-111's pins): a for-in member called, of a value made of other code's class or read through `arguments`. */
const FOR_IN_MOVED = [
  [
    "a member by a for-in key, called, of an object the script made of other code's class",
    "var u = new x_kg_tools.KgfixUser(); for (var k in u) u[k](kgfixName, kgfixSetId);",
  ],
  [
    "a member by a for-in key, called, of a value read through arguments",
    "function kgfixSet() { var u = arguments[0]; for (var k in u) u[k](kgfixName, kgfixSetId); } kgfixSet(kgfixUser());",
  ],
];

/** A script that parses, judged by the walk. */
export const WALK_CASES = [
  ...REFLECTION.map(([how, body, rule]) => [`a member read by reflection: ${how}`, `kgfixPrepare(); ${body}`, [rule]]),
  ...WITH_NAMES.map(([how, body]) => [`a never-list property written by ${how}`, `kgfixPrepare(); ${body}`, ["NEVER-CONTROL"]]),
  ...WITH_RUNS.map(([how, body]) => [`a never-list property written by ${how}`, `kgfixPrepare(); ${body}`, ["WRITE-POLICY-PROPERTY"]]),
  ...LOOSE_NAMES.map(([how, body]) => [`a member read by reflection: ${how}`, `kgfixPrepare(); ${body}`, ["META-WRAPPER-INTERNAL"]]),
  ...BOUNDS.map(([how, opening]) => [`a listed table's name spelled in part: ${how}`, boundScript(opening), [boundRule(opening)]]),
  [
    "a member by a for-in key, called, of a parameter that holds a global",
    "kgfixPrepare(); function kgfixEach(o) { for (var k in o) o[k]('kgfix'); } kgfixEach(gs);",
    [SWITCH],
  ],
  [
    "a member by a for-in key, taken into a variable, then called",
    "kgfixPrepare(); function kgfixEach(o) { for (var k in o) { var kgfixF = o[k]; kgfixF.call(o, 'kgfix'); } } kgfixEach(gs);",
    [SWITCH],
  ],
  ...FOR_IN_MOVED.map(([how, body]) => [how, `kgfixPrepare(); ${body}`, [SWITCH]]),
];

/** A script only the text scan judges: a Rhino-only line first. */
export const SCAN_CASES = [
  ...REFLECTION.map(([how, body, rule]) => [`a member read by reflection: ${how}`, `${RHINO_LINE}kgfixPrepare(); ${body}`, [rule]]),
  ...WITH_NAMES.map(([how, body]) => [`a never-list property written by ${how}`, `${RHINO_LINE}kgfixPrepare(); ${body}`, ["NEVER-CONTROL"]]),
  ...WITH_RUNS.map(([how, body]) => [`a never-list property written by ${how}`, `${RHINO_LINE}kgfixPrepare(); ${body}`, ["NEVER-CONTROL"]]),
  ...LOOSE_NAMES.map(([how, body]) => [`a member read by reflection: ${how}`, `${RHINO_LINE}kgfixPrepare(); ${body}`, ["META-WRAPPER-INTERNAL"]]),
  ...BOUNDS.map(([how, opening]) => [`a listed table's name spelled in part: ${how}`, `${RHINO_LINE}${boundScript(opening)}`, [boundRule(opening)]]),
  // Past the scan's reader (FIX-065: 200 levels of nesting), any name counts as listed, an unlisted one too.
  [
    "a table argument nested 200 levels deep, past the scan's reader: an unlisted name counts as listed",
    `${RHINO_LINE}kgfixPrepare(); var gr = new GlideRecord(${"(".repeat(200)}'x_kg_' + kgfixTail${")".repeat(200)}); gr.get(kgfixId); gr.deleteRecord();`,
    ["NEVER-EVIDENCE"],
  ],
  [
    "a member by a for-in key, called, of a parameter that holds a global",
    `${RHINO_LINE}kgfixPrepare(); function kgfixEach(o) { for (var k in o) o[k]('kgfix'); } kgfixEach(gs);`,
    ["META-WRAPPER-INTERNAL"],
  ],
  [
    "a member by a for-in key, taken into a variable, then called",
    `${RHINO_LINE}kgfixPrepare(); function kgfixEach(o) { for (var k in o) { var kgfixF = o[k]; kgfixF.call(o, 'kgfix'); } } kgfixEach(gs);`,
    ["META-WRAPPER-INTERNAL"],
  ],
  ...FOR_IN_MOVED.map(([how, body]) => [how, `${RHINO_LINE}kgfixPrepare(); ${body}`, [SWITCH]]),
];

/** A script the walk fails on (a nesting deeper than its recursion): the scan judges it beside an ANALYZER-INTERNAL that no flag lowers. */
export const WALK_FAILURE_CASES = [
  ["the walk failure alone", `${WALK_CRASH}return 1;`, []],
  // Moved from CRASH_GAPS (B-259 review round 8): what only the walk refused; FIX-110's scan refuses
  // them too (its BLOCKED rows).
  [
    "class-word member of this inside a function, the global object",
    `${WALK_CRASH}kgfixPrepare(); function kgfixScope() { return this.KgfixUpdateSetTool; } kgfixRun(kgfixScope());`,
    [],
  ],
  [
    "class-word member of a function's return value, a namespace",
    `${WALK_CRASH}kgfixPrepare(); function kgfixNs() { return x_kg_app; } kgfixRun(kgfixNs().KgfixUpdateSetTool);`,
    [],
  ],
  [
    "class-word member of a namespace handed to the script's own function",
    `${WALK_CRASH}kgfixPrepare(); function kgfixPick(n) { return n.KgfixUpdateSetTool; } kgfixRun(kgfixPick(x_kg_app));`,
    [],
  ],
  // The negative corpus's own-class read (deploy-payload-fields.js) passes where the walk completes; not where it fails.
  [
    "a class-word member read as data in the script's own class",
    `${WALK_CRASH}kgfixPrepare(); var KgfixRun = Class.create(); KgfixRun.prototype = { initialize: function () { this.UpgradeMode = 'none'; }, mode: function () { return this.UpgradeMode; } };`,
    [],
  ],
  [
    "a never-list write beside it",
    `${WALK_CRASH}kgfixPrepare(); var gr = new GlideRecord('sys_audit'); gr.addQuery('tablename', kgfixTable); gr.deleteMultiple();`,
    ["NEVER-EVIDENCE"],
  ],
  // The scan reads a member by reflection there too (one form of each kind; the other path's tables hold them all).
  ...REFLECTION.filter((_, i) => i % 4 === 0).map(([how, body, rule]) => [
    `a member read by reflection: ${how}`,
    `${WALK_CRASH}kgfixPrepare(); ${body}`,
    [rule],
  ]),
  ...BRACKETED_NAMES.map(([how, body, rule]) => [`a member read by reflection: ${how}`, `${WALK_CRASH}kgfixPrepare(); ${body}`, [rule]]),
  ...BOUNDS.filter((_, i) => i % 4 === 1).map(([how, opening]) => [
    `a listed table's name spelled in part: ${how}`,
    `${WALK_CRASH}${boundScript(opening)}`,
    [boundRule(opening)],
  ]),
].map(([how, script, expected]) => [how, script, ["ANALYZER-INTERNAL", ...expected]]);

/** Code nested past the stack (FIX-065's analysis-stack-never): the parse and the text scan both fail on a table argument 60,000 parentheses deep. */
export const NESTED_PAST_THE_STACK = `kgfixPrepare(); var gr = new GlideRecord(${"(".repeat(60_000)}'sys_audit'${")".repeat(60_000)}); gr.addQuery('tablename', kgfixTable); gr.deleteMultiple();`;

/** A --raw run: no wrapper refuses a member read by a name the analyzer cannot read, so the never list cannot be excluded. */
export const RAW_CASES = [
  // Moved from the raw-run pin (B-259 review rounds 8 and 9).
  [
    "a switch method by a name built at run time, in a script that does not parse",
    `${RHINO_LINE}kgfixPrepare(); var kgfixM = 'setCurrent' + kgfixSuffix; gs[kgfixM]('kgfix');`,
    [SWITCH],
  ],
  [
    "a switch method by a name built at run time, in a script that parses",
    "var kgfixGo = false;\nif (kgfixGo) gs[String.fromCharCode(115, 101, 116, 67, 117, 114, 114, 101, 110, 116, 65, 112, 112)]('kgfix');",
    [SWITCH],
  ],
  ["a member of gs read by reflection under a name the analyzer cannot read", "kgfixPrepare(); Reflect.get(gs, kgfixName)('kgfix');", [SWITCH]],
  ["the same in a script that does not parse", `${RHINO_LINE}kgfixPrepare(); Reflect.get(gs, kgfixName)('kgfix');`, [SWITCH]],
  [
    "the values of a parameter that holds a global",
    "kgfixPrepare(); function kgfixAll(o) { return Object.values(o); } kgfixAll(gs).forEach(function (f) { f('kgfix'); });",
    [SWITCH],
  ],
  [
    "the same in a script that does not parse",
    `${RHINO_LINE}kgfixPrepare(); function kgfixAll(o) { return Object.values(o); } kgfixAll(gs).forEach(function (f) { f('kgfix'); });`,
    [SWITCH],
  ],
  ["a getter from code the analyzer does not see, given a name it cannot read", "kgfixPrepare(); kgfixLib.getter()(gs, kgfixName)('kgfix');", [SWITCH]],
  ["the same in a script that does not parse", `${RHINO_LINE}kgfixPrepare(); kgfixLib.getter()(gs, kgfixName)('kgfix');`, [SWITCH]],
  ["a member by a for-in key, in a script that does not parse", `${RHINO_LINE}kgfixPrepare(); for (var k in gs) gs[k]('kgfix');`, [SWITCH]],
  // A getter or the method that runs it by a bracketed name that is no literal (review round 1), given a name the analysis cannot read.
  ...[
    ["the getter by a name held in a variable", "var kgfixG = 'get'; Reflect[kgfixG](gs, kgfixName)('kgfix');"],
    ["the getter by a joined name", "Reflect['g' + 'et'](gs, kgfixName)('kgfix');"],
    ["the getter run by a call method named in a variable", "var kgfixC = 'call'; Reflect.get[kgfixC](null, gs, kgfixName)('kgfix');"],
  ].flatMap(([how, body]) => [
    [how, `kgfixPrepare(); ${body}`, [SWITCH]],
    [`${how}, in a script that does not parse`, `${RHINO_LINE}kgfixPrepare(); ${body}`, [SWITCH]],
  ]),
];

/** FIX-112's tables by the path each is judged on, which their tests' titles name, and whether their rows are --raw runs. */
export const CANNOT_EXCLUDE_TABLES = [
  ["a script that parses", WALK_CASES, false],
  ["a script only the text scan judges", SCAN_CASES, false],
  ["a script the walk fails on", WALK_FAILURE_CASES, false],
  ["a --raw run", RAW_CASES, true],
];

/** The rows of a table that part `part` of two runs: every other row, from the `part`-th (FIX-222). */
export const half = (rows, part) => rows.filter((_, i) => i % 2 === part - 1);
