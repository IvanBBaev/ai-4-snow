// FIX-152: outside a story frame a form the analyzer does not model is X on every profile, and
// never-blocked when the script can name a never-list target. The forms complete and resolve in the
// analyzer's model, but to a value the run may not give them, so a write or a never-list switch
// behind them reads as data or as no effect (rules/unmodeled.ts lists the class). One rule,
// EXEC-UNMODELED, closes the class: only `--allow EXEC-UNMODELED` sends such a script, on a profile
// that is not protected; a protected profile refuses it; inside a frame FRAME-READ-STRICT refuses
// it. Where the script's text, in any decoding the engine applies, can name a never-list target, the
// never list refuses it on every profile, whatever the flags. Each case is a form of the class; a
// later finding of one is a new row here. Inert rows (OD-64): fictional names.
import { test } from "node:test";
import assert from "node:assert/strict";
import { JAVA_PACKAGES, JAVA_ROOTS } from "../../build/analyzer/java-roots.js";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { maskSource } from "../../build/analyzer/fallback.js";
import { partialSpellings, scanFolds, unmodeledScan } from "../../build/analyzer/scan-unmodeled.js";
import { NEVER_LIST, NEVER_RULES } from "../../build/never/index.js";
import { RULE_CATALOG } from "../../build/analyzer/verdict.js";
import { negativeCorpus } from "../support/analyzer-corpus.mjs";
import { assertCostRatio, assertLinear } from "../support/timing.mjs";

const RULE = "EXEC-UNMODELED";
/** A Rhino-only line the parser refuses: only the text scan judges what follows. */
const RHINO_LINE = "for each (var kgfix in [1]) {}\n";
const FRAME = { id: "x_kg_frame", neverVersion: NEVER_LIST.version };
const ES2021 = { es: "es2021", scope: "global" };

const flagsOf = (over = {}) => ({ write: false, allow: [], force: false, allowProtected: false, ...over });
const judge = (script, over = {}, context = { protected: false }, extra = {}) =>
  judgeScript(script, { flags: flagsOf(over), context, all: true, includeInfo: true, target: ES2021, ...extra });
const tierOf = (rule) => RULE_CATALOG.get(rule)?.tier ?? "R";

/**
 * Judges a script as a run is under each flag set on both profiles: X (`never` false) blocks
 * without flags, with --write and with --force --write, runs once every tier-X rule it gets is
 * allowed, and is refused on a protected profile; never-blocked (`never` true) blocks under every
 * flag set, --allow of every rule it gets included, on both profiles. `"held"`: a form another
 * refusal no flag lowers already holds (a member by a name the analyzer cannot read, B-227's; a write
 * on a table the run's parameters do not name, FIX-159's), which blocks the same way.
 */
function assertRefused(script, { never, raw = false, files } = {}) {
  const extra = { ...(raw ? { raw: true } : {}), ...(files ? { files } : {}) };
  const first = judge(script, {}, { protected: false }, extra);
  const rules = [...new Set(first.findings.map((f) => f.rule))];
  assert.ok(rules.includes(RULE), `${RULE} not reported; got ${rules.join(", ") || "nothing"}`);
  const neverRules = first.findings.filter((f) => f.never).map((f) => f.rule);
  if (never !== "held") assert.equal(neverRules.length > 0, never, `never-blocked: expected ${never}, got ${neverRules.join(", ") || "none"}`);
  const allow = rules.filter((rule) => tierOf(rule) === "X" && !NEVER_RULES.has(rule));
  const runs = [
    [{}, "no flag"],
    [{ write: true, reason: "approved write" }, "--write"],
    [{ write: true, force: true, reason: "approved write" }, "--force --write"],
    [{ write: true, force: true, allow: allow.filter((rule) => rule !== RULE), reason: "approved write" }, "--allow of every other rule"],
  ];
  for (const [over, what] of runs) assert.equal(judge(script, over, { protected: false }, extra).decision, "block", what);
  const allowed = judge(script, { write: true, force: true, allow, allowHeavy: true, reason: "approved write" }, { protected: false }, extra);
  if (never) assert.equal(allowed.decision, "block", "--allow of every rule: the never list, or a refusal no flag lowers, refuses it");
  if (never === "held")
    assert.ok(
      allowed.findings.some((f) => f.action === "block" && f.rule !== RULE),
      "a refusal no flag lowers stands beside the rule",
    );
  else if (!never)
    assert.ok(
      ["pass", "warn"].includes(allowed.decision),
      `--allow ${allow.join(" ")}: ${allowed.decision} ${allowed.findings.filter((f) => f.action === "block").map((f) => f.rule)}`,
    );
  const protectedRun = judge(script, { write: true, force: true, allow, allowProtected: true, reason: "approved" }, { protected: true }, extra);
  if (never === "held") assert.ok(["block", "protected"].includes(protectedRun.decision), "a protected profile refuses it");
  else assert.equal(protectedRun.decision, never ? "block" : "protected", "a protected profile refuses it");
}

// One table per path: [name, script, never-blocked?, options]. The walk's rows judge a script that
// parses (target ES2021, where the syntax of the forms is allowed); the scan's rows a script only the
// text scan reads; the raw rows a run without the wrapper.
const WALK = [
  // B-026: a method of a closed catalogue class that no page and no row lists.
  ["a record's method the API reference does not list", "var gr = new GlideRecord('x_kg_task');\ngr.kgfixUndocumented();", false],
  ["gs's method the API reference does not list", "gs.kgfixUndocumented();", false],
  ["a session's method the API reference does not list", "gs.getSession().kgfixUndocumented();", false],
  // B-035: a member copied, enumerated, thrown, or a function run with another this, from code the analyzer does not see.
  [
    "an enumerator a script include returns, given an object of a namespace through a helper's parameters",
    "function kgfixEach(kgfixO, kgfixX) { return kgfixO.values(kgfixX); }\nkgfixEach(new x_acme_app.Util().objectApi(), sn_atf.TestHelper).forEach(function (kgfixF) { kgfixF(); });",
    false,
  ],
  [
    "a function a script include returns, run with an object of a namespace given through a parameter as this",
    "function kgfixUse(kgfixT) { new x_acme_app.Util().pick().call(kgfixT); }\nkgfixUse(new sn_atf.TestHelper());",
    false,
  ],
  [
    "Object reached by a reflective read of constructor, enumerating a parameter",
    "function kgfixUse(kgfixX) { return Reflect.get({}, 'constructor').values(kgfixX); }\nkgfixUse(sn_atf.TestHelper).forEach(function (kgfixF) { kgfixF(); });",
    false,
  ],
  ["a prototype setter taken as a value", "var kgfixSet = Object.setPrototypeOf;\nkgfixSet(kgfixObject, kgfixOther);", false],
  ["a callback run with a platform object as its this", "[1].forEach(kgfixLib.visit(), gs);", false],
  [
    "a never-list delete of a parameter's method thrown and caught",
    "function purge(r) { try { throw r.deleteMultiple; } catch (f) { f.call(r); } }\nvar gr = new GlideRecord('sys_audit');\ngr.addQuery('tablename', kgfixTable);\npurge(gr);",
    true,
  ],
  // B-035: a closed class replaced, re-chained or filled from another.
  ["a closed class replaced by TableUtils through global", "global.GlideQuery = TableUtils;\nnew GlideQuery('x_acme_tmp').drop();", false],
  ["a closed class replaced through the top level's this", "this.GlideQuery = TableUtils;\nnew GlideQuery('x_acme_tmp').drop();", false],
  [
    "a closed class replaced through an alias of the global object",
    "var kgfixG = global;\nkgfixG.GlideQuery = TableUtils;\nnew GlideQuery('x_acme_tmp').drop();",
    false,
  ],
  [
    "a closed class's prototype re-chained onto TableUtils's",
    "Object.setPrototypeOf(GlideQuery.prototype, TableUtils.prototype);\nnew GlideQuery('x_acme_tmp').drop();",
    false,
  ],
  ["a closed class's prototype assigned TableUtils's", "GlideQuery.prototype = TableUtils.prototype;\nnew GlideQuery('x_acme_tmp').drop();", false],
  ["a closed class's prototype assigned an instance", "GlideQuery.prototype = new TableUtils('x_acme_tmp');\nnew GlideQuery('x_acme_tmp').drop();", false],
  [
    "TableUtils's members copied onto a closed class's prototype",
    "Object.assign(GlideQuery.prototype, TableUtils.prototype);\nnew GlideQuery('x_acme_tmp').drop();",
    false,
  ],
  [
    "TableUtils's members copied onto GlideRecord's prototype by the member copy in a variable",
    "var kgfixCopy = Object.assign;\nkgfixCopy(GlideRecord.prototype, TableUtils.prototype);\nnew GlideRecord('x_acme_tmp').drop();",
    false,
  ],
  // B-035: an effect method taken where no run follows it.
  // FIX-159: the write's table is one the run's parameters do not name, refused whatever the flags, beside the class's X.
  ["a record's write method taken by destructuring", "var { deleteMultiple: kgfixDel } = new GlideRecord('x_kg_task');\nkgfixDel();", "held"],
  ["a record's methods handed out at once", "Object.values(new GlideRecord('x_kg_task')).forEach(function (kgfixF) { kgfixF(); });", false],
  ["a bare write method inside with on a record", "with (new GlideRecord('x_kg_task')) { deleteMultiple(); }", false],
  // B-259: a copy of a platform object.
  ["a copy of the session object by a spread", "var kgfixS = { ...gs.getSession() };\nkgfixS.kgfixRun(kgfixApp);", false],
  ["a copy of the session object by new Object", "var kgfixS = new Object(gs.getSession());\nkgfixS.kgfixRun(kgfixApp);", false],
  [
    "an object literal filled from the session object by Object.assign",
    "var kgfixS = {};\nObject.assign(kgfixS, gs.getSession());\nkgfixS.kgfixRun(kgfixApp);",
    false,
  ],
  ["a switch called on a copy of the session object", "var kgfixS = { ...gs.getSession() };\nkgfixS.setCurrentApplicationId(kgfixApp);", true],
  // B-967: a write to a prototype, a global's member or a name the script does not declare, outside a frame.
  ["a built-in prototype's member written", "String.prototype.kgfixTrim = function () { return ''; };\nreturn 'a'.kgfixTrim();", false],
  ["a built-in prototype's member defined", "Object.defineProperty(Array.prototype, 'kgfix', { value: 1 });", false],
  ["a global's member written", "JSON.kgfix = 1;", false],
  ["a name the script does not declare written", "kgfixCount = 0;\nkgfixCount++;\nreturn kgfixCount;", false],
  ["a name the script does not declare written in a loop's head", "for (kgfixKey in { a: 1 }) gs.info(kgfixKey);", false],
  // FIX-041: a member read by a name an indirect read takes, on a value the analyzer cannot type.
  ["a member read as a name inside with", "function kgfixRead() {\n  with (arguments) {\n    return kgfixMember;\n  }\n}\nreturn kgfixRead();", false],
  ["a member read by a reflective call that takes its name", "return Reflect.get(kgfixLib.value(), 'kgfixMember');", false],
  // FIX-062: a narrowed row's record kept or handed where the field flow does not follow it.
  [
    "a dictionary record in an undeclared global, changed by code the analyzer does not see",
    "kgfixPrepare();\nkgfixHolder = new GlideRecord('sys_dictionary');\nif (kgfixHolder.get('kgfix1')) { kgfixLib.offGlobal(); kgfixHolder.update(); }",
    true,
  ],
  [
    "a dictionary record given to the script's own replacer",
    "var kgfixD = new GlideRecord('sys_dictionary');\nif (kgfixD.get('kgfix1')) {\n  JSON.stringify(kgfixD, function (k, v) { kgfixLib.keep(this); return v; });\n  kgfixD.update();\n}",
    true,
  ],
  [
    "a declared name inside with on a dictionary record",
    "var kgfixD = new GlideRecord('sys_dictionary');\nvar setValue = function () {};\nif (kgfixD.get('kgfix1')) {\n  with (kgfixD) { setValue('audit', true); }\n  kgfixD.update();\n}",
    true,
  ],
  // FIX-063: a write method taken by destructuring; a reflective read of the global object.
  ["gs's setProperty taken by destructuring", "var { setProperty: kgfixSet } = gs;\nkgfixSet('x_kg.flag', 'x');", false],
  [
    "GlideProperties' set taken by destructuring, given a listed property",
    "var { set: kgfixSet } = GlideProperties;\nkgfixSet('glide.rollback.kgfix', 'x');",
    true,
  ],
  ["a member of the global object read by Reflect.get", "Reflect.get(global, 'gs').info('x');", false],
  ["a member of the global object read through its descriptor", "Object.getOwnPropertyDescriptor(this, 'gs').value.info('x');", false],
  // FIX-110: a class-word member of a value from code the analyzer does not see, a class-word global written, a conversion replaced.
  ["a class-word member of an unseen value read as data", "var kgfixV = kgfixObject();\ngs.info(kgfixV.KgfixUpdateSetTool);", true],
  ["an ECMAScript method called on a class-word member of an unseen value", "kgfixObject().KgfixCommitTool.forEach(kgfixVisit);", true],
  [
    "an ECMAScript method on what an ECMAScript method of a class-word member gives",
    "var v = kgfixObject();\nv.KgfixUpdateSetTool.find(kgfixPick).forEach(kgfixVisit);",
    true,
  ],
  [
    "an ECMAScript method on a local of what an ECMAScript method of a class-word member gives",
    "var v = kgfixObject();\nvar h = v.KgfixUpdateSetTool.find(kgfixPick);\nh.forEach(kgfixVisit);",
    true,
  ],
  ["a capitalised class-word global the script writes", "KgfixUpdateSetTool = KgfixUpdateSetTool || {};\nnew KgfixUpdateSetTool();", true],
  [
    "a conversion of every function replaced, beside a class-word member read as data",
    "Function.prototype.toString = function () { return ''; };\ngs.info('' + kgfixObject().KgfixUpgradeTool);",
    true,
  ],
  [
    "a member written by a name the analyzer cannot read on an object an unseen constructor built",
    "var kgfixO = new kgfixLib.Ctor();\nkgfixO[A4S.params.kgfix_key] = 1;\nreturn String(kgfixO.kgfix_value);",
    false,
  ],
  ["a class-word member of an object an unseen constructor built", "var kgfixO = new kgfixLib.Ctor();\ngs.info(kgfixO.KgfixBackoutTool);", true],
  // FIX-112: Reflect or Object reached through the global object, a switch name kept in a container, a getter inside with.
  [
    "Reflect read off the global object, reading a platform object's member by a run-time name",
    "var kgfixR = this['Ref' + 'lect'];\nkgfixR.get(gs, A4S.params.kgfix_key);",
    "held",
  ],
  ["Reflect read off the global object, reading a platform object's member", "var kgfixR = this['Ref' + 'lect'];\nkgfixR.get(gs, 'getUserName')();", false],
  ["Object read through a descriptor of the global object", "var kgfixO = Object.getOwnPropertyDescriptor(global, 'Object').value;\nkgfixO.values(gs);", false],
  ["a switch method's name in an array handed to unseen code", "kgfixLib.run(gs, ['setCurrentApplicationId']);", true],
  ["a switch method's name as an object's value handed to unseen code", "kgfixLib.run(gs, { m: 'setCurrentApplicationId' });", true],
  ["a switch method's name in an array whose forEach unseen code's callback gets", "['setCurrentUpdateSetId'].forEach(kgfixLib.callback(gs));", true],
  ["a switch method's name joined from literals in an array handed to unseen code", "kgfixLib.run(gs, ['setCurrent' + 'ApplicationId']);", true],
  ["a bare getter inside with on an unseen object", "with (kgfixLib.api()) {\n  get(gs, A4S.params.kgfix_key)();\n}", false],
  // Accessors and Proxy.
  ["a getter that returns a platform object", "var kgfixO = { get s() { return gs.getSession(); } };\nkgfixO.s.kgfixRun(kgfixApp);", false],
  ["a Proxy", "var kgfixP = new Proxy({}, kgfixLib.handler());\nkgfixP.kgfixRun();", false],
  // Review round 1: wrapper expressions (a logical assignment, a choice), the global object and prototypes reached
  // where the alias model does not follow them, switch names as keys or in a variable, character codes and decoders.
  ["a class-word member of a logical assignment's value from unseen code", "var kgfixA;\ngs.info((kgfixA ||= kgfixObject()).KgfixUpdateSetTool);", true],
  ["a pattern on a logical assignment's value", "var kgfixA;\nvar { getProperty: kgfixGet } = (kgfixA ||= gs);\nkgfixGet('x_kg.flag');", false],
  [
    "a function from a choice of unseen code, run with a platform object as this",
    "(A4S.params.kgfix_flag ? kgfixLib.a : kgfixLib.b).call(gs.getSession());",
    false,
  ],
  [
    "a variable holding a choice of unseen code, run with a platform object as this",
    "var kgfixF = A4S.params.kgfix_flag ? kgfixLib.a : kgfixLib.b;\nkgfixF.call(gs.getSession());",
    false,
  ],
  [
    "a member written by a name the analyzer cannot tell on an object a choice of an unseen constructor built",
    "var kgfixO = A4S.params.kgfix_flag ? new kgfixLib.Ctor() : {};\nkgfixO[A4S.params.kgfix_key] = 1;\nreturn String(kgfixO.kgfix_value);",
    false,
  ],
  ["the global object in a parameter", "(function (kgfixG) {\n  kgfixG['gs'].info('x');\n})(global);", false],
  ["the global object returned by a function", "var kgfixG = (function () {\n  return this;\n})();\nkgfixG['gs'].info('x');", false],
  [
    "a closed class replaced through the global object in an array",
    "var kgfixA = [this];\nkgfixA[0].GlideQuery = TableUtils;\nnew GlideQuery('x_acme_tmp').drop();",
    false,
  ],
  [
    "a closed class replaced through the global object behind a choice",
    "(A4S.params.kgfix_flag ? this : {}).GlideQuery = TableUtils;\nnew GlideQuery('x_acme_tmp').drop();",
    false,
  ],
  [
    "a closed class replaced through a function that returns its receiver",
    "function kgfixSelf() {\n  return this;\n}\nkgfixSelf().GlideQuery = TableUtils;\nnew GlideQuery('x_acme_tmp').drop();",
    false,
  ],
  [
    "a built-in's prototype given to a helper that writes it",
    "function kgfixPoly(p) {\n  p.kgfixTrim = function () {\n    return '';\n  };\n}\nkgfixPoly(String.prototype);",
    false,
  ],
  [
    "the script's own constructor given the session as its prototype",
    "function KgfixK() {}\nKgfixK.prototype = gs.getSession();\nnew KgfixK().kgfixRun();",
    false,
  ],
  // FIX-159: the write's table is one the run's parameters do not name, refused whatever the flags, beside the class's X.
  [
    "the script's own constructor given a record as its prototype",
    "function KgfixK() {}\nKgfixK.prototype = new GlideRecord('x_kg_task');\nnew KgfixK().deleteMultiple();",
    "held",
  ],
  ["a switch method's name as an object literal's key", "kgfixLib.run(gs, { setCurrentApplicationId: 1 });", true],
  ["a switch method's name as a string key after another key", "kgfixLib.run(gs, { a: 1, 'setCurrentApplicationId': 2 });", true],
  ["a switch method's name as the first string key", "kgfixLib.run(gs, { 'setCurrentApplicationId': 2 });", true],
  ["a switch method's name in a variable kept in an array", "var kgfixK = 'setCurrentApplicationId';\nkgfixLib.run(gs, [kgfixK]);", true],
  [
    "a switch method's name from character codes in an array",
    "kgfixLib.run(gs, [String.fromCharCode(115, 101, 116, 67, 117, 114, 114, 101, 110, 116, 65, 112, 112, 108, 105, 99, 97, 116, 105, 111, 110, 73, 100)]);",
    true,
  ],
  [
    "a switch method's name from character codes beside another form",
    "kgfixCount = 0;\nvar kgfixM = String.fromCharCode(115, 101, 116, 67, 117, 114, 114, 101, 110, 116, 65, 112, 112, 108, 105, 99, 97, 116, 105, 111, 110, 73, 100);",
    true,
  ],
  [
    "a switch method's name decoded from a URL's escapes beside another form",
    "kgfixCount = 0;\nvar kgfixM = decodeURIComponent('%73etCurrentApplicationId');",
    true,
  ],
  ["a listed table decoded by unescape beside another form", "kgfixCount = 0;\nvar kgfixT = unescape('sys_%61udit');", true],
  // Review round 2: each class by one reader. Wrappers (a choice, a logical operator, a comma, an assignment) give
  // each operand to every path reader; a tagged template hands its substitutions on; the platform's class helper over
  // a closed or catalogued class; a switch method's name as any key, with no exception; a name built by any decoding
  // the reader folds, in a container, joined, held in a variable or as a computed key; a decoding it cannot fold.
  [
    "a built-in's member written through a choice",
    "var kgfixO = {};\n(A4S.params.kgfix_flag ? Math : kgfixO).max = function () {\n  return 0;\n};\ngs.info('x');",
    false,
  ],
  [
    "a platform global's member written through a logical operator",
    "(A4S.params.kgfix_flag || gs).info = function () {\n  return 0;\n};\ngs.info('x');",
    false,
  ],
  // On the walk META-WRAPPER-INTERNAL refuses a write of JSON.stringify besides, which no flag lowers.
  ["JSON's stringify written through a comma", "(0, JSON).stringify = function (v) {\n  return '';\n};\ngs.info('x');", "held"],
  ["a built-in's member written through an assignment", "var kgfixJ;\n(kgfixJ = Math).max = function () {\n  return 0;\n};\ngs.info('x');", false],
  [
    "a replacer given JSON.stringify through a comma, beside a dictionary record",
    "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) gs.info((0, JSON).stringify(d, function (k, v) {\n  return v;\n}));",
    true,
  ],
  [
    "a replacer given JSON.stringify through a choice, beside a dictionary record",
    "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) gs.info((A4S.params.kgfix_flag ? JSON : JSON).stringify(d, function (k, v) {\n  return v;\n}));",
    true,
  ],
  [
    "a replacer in a choice, beside a dictionary record",
    "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) gs.info(JSON.stringify(d, A4S.params.kgfix_flag ? function (k, v) {\n  return v;\n} : null));",
    true,
  ],
  ["the global object as a tagged template's substitution", "gs.info(kgfixLib.fmt`${global}`);", false],
  ["a top-level this as a tagged template's substitution", "gs.info(kgfixLib.fmt`${this}`);", false],
  ["a built-in's prototype as a tagged template's substitution", "gs.info(kgfixLib.fmt`${String.prototype}`);", false],
  ["a function's this put in an array", "function kgfixF() {\n  return [this];\n}\ngs.info(kgfixF().length);", false],
  ["a function's this handed to a call", "function kgfixF() {\n  kgfixLib.take(this);\n}\nkgfixF();", false],
  ["a function's this behind a choice", "function kgfixF() {\n  return A4S.params.kgfix_flag ? this : null;\n}\ngs.info(typeof kgfixF());", false],
  ["a function's this behind a logical operator", "function kgfixF() {\n  return A4S.params.kgfix_flag || this;\n}\ngs.info(typeof kgfixF());", false],
  ["a function's this as an object's value", "function kgfixF() {\n  return { g: this };\n}\ngs.info(typeof kgfixF().g);", false],
  ["a function's this returned in parentheses", "function kgfixF() {\n  return (this);\n}\ngs.info(typeof kgfixF());", false],
  ["the global object returned in parentheses", "function kgfixF() {\n  return (global);\n}\ngs.info(typeof kgfixF());", false],
  ["globalThis returned in parentheses", "function kgfixF() {\n  return (globalThis);\n}\ngs.info(typeof kgfixF());", false],
  [
    "the script's own class over TableUtils by the platform's class helper",
    "var KgfixK = Class.create();\nKgfixK.prototype = Object.extendsObject(TableUtils, {\n  kgfixRun: function () {\n    return 1;\n  },\n});\ngs.info(new KgfixK('x_kg_t').kgfixRun());",
    false,
  ],
  [
    "the script's own class over the global object's TableUtils by the platform's class helper",
    "var KgfixK = Class.create();\nKgfixK.prototype = Object.extendsObject(global.TableUtils, {});\ngs.info(typeof KgfixK);",
    false,
  ],
  [
    "a prototype given the platform's class helper over GlideQuery, held in a variable",
    "var KgfixB = Object.extendsObject(GlideQuery, {\n  kgfixRun: function () {\n    return 1;\n  },\n});\nvar KgfixK = Class.create();\nKgfixK.prototype = KgfixB;\ngs.info(typeof KgfixK);",
    false,
  ],
  [
    "a switch method's name as the key of the script's own method, read by for-in",
    "var kgfixO = { setCurrentApplicationId: function () {\n  return 1;\n} };\nfor (var k in kgfixO) gs.info(k);",
    true,
  ],
  [
    "a switch method's name as the key of the script's own method, listed by Object.keys",
    "var kgfixO = { setCurrentApplicationId: function () {\n  return 1;\n} };\ngs.info(Object.keys(kgfixO).join());",
    true,
  ],
  [
    "a switch method's name as the key of the script's own method, spread",
    "var kgfixO = { setCurrentApplicationId: function () {\n  return 1;\n} };\nkgfixLib.take({ ...kgfixO });",
    true,
  ],
  [
    "a switch method's name as the key of the script's own method, copied",
    "var kgfixO = { setCurrentApplicationId: function () {\n  return 1;\n} };\nkgfixLib.take(Object.assign({}, kgfixO));",
    true,
  ],
  [
    "a switch method's name as the key of the script's own method, in a variable handed on",
    "var kgfixO = { setCurrentApplicationId: function () {\n  return 1;\n} };\nkgfixLib.take(kgfixO, gs);",
    true,
  ],
  [
    "a switch method's name as the key of the script's own method, nested",
    "kgfixLib.take({ inner: { setCurrentApplicationId: function () {\n  return 1;\n} } }, gs);",
    true,
  ],
  [
    "a switch method's name as the key of the script's own method, in an array",
    "kgfixLib.take([{ setCurrentApplicationId: function () {\n  return 1;\n} }], gs);",
    true,
  ],
  [
    "a switch method's name as the key of the script's own method, returned",
    "function kgfixF() {\n  return { setCurrentApplicationId: function () {\n    return 1;\n  } };\n}\nkgfixLib.take(kgfixF(), gs);",
    true,
  ],
  ["a switch method's name as a method's shorthand key", "kgfixLib.take({ setCurrentApplicationId() {\n  return 1;\n} }, gs);", true],
  ["a switch method's name as a method's string key", "kgfixLib.take({ 'setCurrentApplicationId'() {\n  return 1;\n} }, gs);", true],
  ["a switch method's name as a getter's key", "kgfixLib.take({ get setCurrentApplicationId() {\n  return 1;\n} }, gs);", true],
  [
    "a switch method's name as a class's method",
    "class KgfixK {\n  setCurrentApplicationId() {\n    return 1;\n  }\n}\nkgfixLib.take(new KgfixK(), gs);",
    true,
  ],
  [
    "a switch method's name from code points in an array",
    "var kgfixA = [String.fromCodePoint(115, 101, 116, 67, 117, 114, 114, 101, 110, 116, 65, 112, 112, 108, 105, 99, 97, 116, 105, 111, 110, 73, 100)];\ngs.info(kgfixA.length);",
    true,
  ],
  [
    "a switch method's name from character codes in a variable, in an array",
    "var kgfixN = String.fromCharCode(115, 101, 116, 67, 117, 114, 114, 101, 110, 116, 65, 112, 112, 108, 105, 99, 97, 116, 105, 111, 110, 73, 100);\nvar kgfixA = [kgfixN];\ngs.info(kgfixA.length);",
    true,
  ],
  [
    "a switch method's name joined from a literal and character codes, in an array",
    "var kgfixA = ['setCurrent' + String.fromCharCode(65, 112, 112, 108, 105, 99, 97, 116, 105, 111, 110, 73, 100)];\ngs.info(kgfixA.length);",
    true,
  ],
  [
    "a switch method's name from character codes as a computed key",
    "var kgfixO = { [String.fromCharCode(115, 101, 116, 67, 117, 114, 114, 101, 110, 116, 65, 112, 112, 108, 105, 99, 97, 116, 105, 111, 110, 73, 100)]: 1 };\ngs.info(typeof kgfixO);",
    true,
  ],
  [
    "a switch method's name joined in a variable, in an array",
    "var kgfixN = 'setCurrent' + 'ApplicationId';\nvar kgfixA = [kgfixN];\ngs.info(kgfixA.length);",
    true,
  ],
  [
    "a switch method's name decoded in a variable, in an array",
    "var kgfixN = decodeURIComponent('setCurrentApplic%61tionId');\nvar kgfixA = [kgfixN];\ngs.info(kgfixA.length);",
    true,
  ],
  [
    "a switch method's name from character-code calls joined, in an array",
    "var kgfixA = [String.fromCharCode(115, 101, 116, 67, 117, 114, 114, 101, 110, 116) + String.fromCharCode(65, 112, 112, 108, 105, 99, 97, 116, 105, 111, 110, 73, 100)];\ngs.info(kgfixA.length);",
    true,
  ],
  [
    "a switch method's name decoded from a join, in an array",
    "var kgfixA = [decodeURIComponent('setCurrent' + 'Applic%61tionId')];\ngs.info(kgfixA.length);",
    true,
  ],
  [
    "a switch method's name from character codes by a bracketed name, in an array",
    "var kgfixA = [String['fromCharCode'](115, 101, 116, 67, 117, 114, 114, 101, 110, 116, 65, 112, 112, 108, 105, 99, 97, 116, 105, 111, 110, 73, 100)];\ngs.info(kgfixA.length);",
    true,
  ],
  // Review round 7, the lead's ruling on the straddle (round 8): a part read at run time is no text of the script's, so
  // a name it may complete is the container form (X, which the user's allow lifts), not never-blocked.
  [
    "a switch method's name spelled in part beside a part the script reads at run time, in an array",
    "var kgfixA = [A4S.params.kgfix_a + 'ApplicationId'];\ngs.info(kgfixA.length);",
    false,
  ],
  [
    "a switch method's name from character codes, one in a variable, in an array",
    "var kgfixC = 115;\nvar kgfixA = [String.fromCharCode(kgfixC, 101, 116, 67, 117, 114, 114, 101, 110, 116, 65, 112, 112, 108, 105, 99, 97, 116, 105, 111, 110, 73, 100)];\ngs.info(kgfixA.length);",
    true,
  ],
  [
    "character codes run by apply, beside another form",
    "kgfixCount = 0;\ngs.info(String.fromCharCode.apply(null, [115, 101, 116, 67, 117, 114, 114, 101, 110, 116, 65, 112, 112, 108, 105, 99, 97, 116, 105, 111, 110, 73, 100]));",
    true,
  ],
  ["a decoder by an alias, beside another form", "kgfixCount = 0;\nvar kgfixD = decodeURIComponent;\ngs.info(kgfixD('setCurrentApplic%61tionId'));", true],
  [
    "character codes mapped from an array, beside another form",
    "kgfixCount = 0;\ngs.info([115, 101, 116, 67, 117, 114, 114, 101, 110, 116, 65, 112, 112, 108, 105, 99, 97, 116, 105, 111, 110, 73, 100].map(function (c) {\n  return String.fromCharCode(c);\n}).join(''));",
    true,
  ],
  // Review round 3: a decoding of the script's own text that the reader cannot fold names every target, whoever
  // decodes it (the engine's decoders, JSON.parse, the platform's base64, URL and HTML decoders, a decryption, XML
  // parsing), in a script of the class; one with a literal input the reader folds is read as its text.
  [
    "JSON.parse of a literal with JSON's escapes, beside another form",
    "kgfixCount = 0;\nvar kgfixM = JSON.parse('\"\\\\u0073etCurrentApplicationId\"');",
    true,
  ],
  [
    "JSON.parse of the script's literals joined at run time, beside another form",
    "kgfixCount = 0;\nvar kgfixParts = ['\"\\\\u0073et', 'CurrentApplicationId\"'];\nvar kgfixM = JSON.parse(kgfixParts.join(''));",
    true,
  ],
  [
    "the system API's base64 decoder of a literal, in an array",
    "var kgfixA = [gs.base64Decode('c2V0Q3VycmVudEFwcGxpY2F0aW9uSWQ=')];\ngs.info(kgfixA.length);",
    true,
  ],
  [
    "the system API's base64 decoder of a literal, beside another form",
    "kgfixCount = 0;\nvar kgfixM = gs.base64Decode('c2V0Q3VycmVudEFwcGxpY2F0aW9uSWQ=');",
    true,
  ],
  ["the system API's URL decoder of a literal, beside another form", "kgfixCount = 0;\nvar kgfixM = gs.urlDecode('setCurrentApplic%61tionId');", true],
  [
    "the string utility's base64 decoder of a literal, beside another form",
    "kgfixCount = 0;\nvar kgfixM = GlideStringUtil.base64Decode('c2V0Q3VycmVudEFwcGxpY2F0aW9uSWQ=');",
    true,
  ],
  [
    "the string utility's base64 bytes decoder of a literal, beside another form",
    "kgfixCount = 0;\nvar kgfixM = GlideStringUtil.base64DecodeAsBytes('c2V0Q3VycmVudEFwcGxpY2F0aW9uSWQ=');",
    true,
  ],
  [
    "the string utility's HTML unescape of a literal, beside another form",
    "kgfixCount = 0;\nvar kgfixM = GlideStringUtil.unEscapeHTML('setCurrentApplic&#97;tionId');",
    true,
  ],
  [
    "a decryption of a literal with the instance's key, beside another form",
    "kgfixCount = 0;\nvar kgfixM = new GlideEncrypter().decrypt('kgfixCipherText');",
    true,
  ],
  [
    "an XML document parsed from a literal, beside another form",
    "kgfixCount = 0;\nvar kgfixDoc = new XMLDocument2();\nkgfixDoc.parseXML('<a>&#115;etCurrentApplicationId</a>');\ngs.info(kgfixDoc.getNodeText('//a'));",
    true,
  ],
  ["the system API's XML reader of a literal, beside another form", "kgfixCount = 0;\nvar kgfixO = gs.xmlToJSON('<a>&#115;etCurrentApplicationId</a>');", true],
  [
    "the system API's base64 decoder of literals joined at run time, beside another form",
    "kgfixCount = 0;\nvar kgfixM = gs.base64Decode(['c2V0Q3Vy', 'cmVudEFw', 'cGxpY2F0aW9uSWQ='].join(''));",
    true,
  ],
  // An input read at run time is an ordinary run-time part: the script keeps the class's verdict (X), no more.
  [
    "an attachment read decoded by the system API's base64 decoder, beside another form",
    "kgfixCount = 0;\nvar kgfixAtt = new GlideSysAttachment();\nvar kgfixRec = new GlideRecord('x_kg_task');\nkgfixRec.get(A4S.params.kgfix_id);\nvar kgfixText = gs.base64Decode(kgfixAtt.getContentBase64(kgfixRec));\ngs.info(kgfixText.length);",
    false,
  ],
  [
    "a record's value decoded by the system API's base64 decoder, beside another form",
    "kgfixCount = 0;\nvar kgfixRec = new GlideRecord('x_kg_task');\nkgfixRec.get(A4S.params.kgfix_id);\nvar kgfixText = gs.base64Decode(kgfixRec.getValue('u_kg_blob'));\ngs.info(kgfixText.length);",
    false,
  ],
  [
    "a run's parameter parsed by JSON.parse, beside another form",
    "kgfixCount = 0;\nvar kgfixCfg = JSON.parse(A4S.params.kgfix_cfg || '{}');\ngs.info(kgfixCfg.a);",
    false,
  ],
  // Review round 4, the lead's reading: a join of the script's text and a run-time read is one the reader cannot tell
  // from a read, which names every target in a script of the class; an unfoldable decoding of the script's own text
  // (every part of its input the script's: literals, also through a loop, a map or a computed join) kept in a
  // container makes the script one of the class, even as its only form, and names every target.
  [
    "a join of a literal and a run's parameter decoded, beside another form",
    "kgfixCount = 0;\nvar kgfixM = decodeURIComponent('%73et' + A4S.params.kgfix_q);",
    true,
  ],
  [
    "a decryption of a literal kept in an object handed on, the script's only form",
    "var kgfixO = { m: new GlideEncrypter().decrypt('kgfixCipherText') };\nkgfixLib.run(kgfixO, gs);",
    true,
  ],
  [
    "the system API's XML reader of a literal kept in an array, the script's only form",
    "var kgfixA = [gs.xmlToJSON('<a>&#115;etCurrentApplicationId</a>')];\nkgfixLib.run(kgfixA, gs);",
    true,
  ],
  [
    "an XML document parsed from a literal, its node's text kept in an array",
    "var kgfixDoc = new XMLDocument2();\nkgfixDoc.parseXML('<a>&#115;etCurrentApplicationId</a>');\nkgfixLib.run([kgfixDoc.getNodeText('//a')], gs);",
    true,
  ],
  [
    "a decryption of a literal made a string and trimmed, kept in an array",
    "var kgfixA = [String(new GlideEncrypter().decrypt('kgfixCipherText')).trim()];\nkgfixLib.run(kgfixA, gs);",
    true,
  ],
  [
    "literals joined at run time into a decoder, kept in an array",
    "var kgfixA = [gs.base64Decode(['c2V0Q3Vy', 'cmVudEFw', 'cGxpY2F0aW9uSWQ='].join(''))];\nkgfixLib.run(kgfixA, gs);",
    true,
  ],
  [
    "literals summed in a loop into a decoder, kept in an object",
    "var kgfixP = ['c2V0Q3Vy', 'cmVudEFw', 'cGxpY2F0aW9uSWQ='];\nvar kgfixE = '';\nfor (var i = 0; i < kgfixP.length; i++) kgfixE += kgfixP[i];\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
    true,
  ],
  [
    "literals through a map's callback into a decryption, kept in arrays",
    "var kgfixO = ['kgfixCipherA', 'kgfixCipherB'].map(function (p) {\n  return [new GlideEncrypter().decrypt(p)];\n});\nkgfixLib.run(kgfixO, gs);",
    true,
  ],
  [
    "a loop's variable over literals into a decoder, kept in objects",
    "var kgfixOut = [];\nfor (var kgfixP of ['c2V0Q3VycmVudEFwcGxpY2F0aW9uSWQ=']) kgfixOut.push({ m: gs.base64Decode(kgfixP) });\nkgfixLib.run(kgfixOut, gs);",
    true,
  ],
  [
    "literals mapped by a decoder and joined, kept in an array",
    "var kgfixA = [['c2V0Q3Vy', 'cmVudEFw'].map(gs.base64Decode).join('')];\nkgfixLib.run(kgfixA, gs);",
    true,
  ],
  [
    "literals reduced into a decoder, kept in an object",
    "var kgfixE = ['c2V0Q3Vy', 'cmVudEFw', 'cGxpY2F0aW9uSWQ='].reduce(function (a, p) {\n  return a + p;\n}, '');\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
    true,
  ],
  // Review round 5: ruling (b) in every iteration form over literals, each a sum built with `+=` or `=` (a write that
  // reads itself), its decoding kept in a container as the script's only form.
  [
    "a for…of loop's sum by += of literals, decoded, kept in an object",
    "var kgfixP = ['c2V0Q3Vy', 'cmVudEFw', 'cGxpY2F0aW9uSWQ='];\nvar kgfixE = '';\nfor (var kgfixQ of kgfixP) kgfixE += kgfixQ;\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
    true,
  ],
  [
    "a for…of loop's sum by = of literals, decoded, kept in an object",
    "var kgfixP = ['c2V0Q3Vy', 'cmVudEFw', 'cGxpY2F0aW9uSWQ='];\nvar kgfixE = '';\nfor (var kgfixQ of kgfixP) kgfixE = kgfixE + kgfixQ;\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
    true,
  ],
  [
    "a forEach callback's sum by += of literals, decoded, kept in an object",
    "var kgfixP = ['c2V0Q3Vy', 'cmVudEFw', 'cGxpY2F0aW9uSWQ='];\nvar kgfixE = '';\nkgfixP.forEach(function (kgfixQ) {\n  kgfixE += kgfixQ;\n});\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
    true,
  ],
  [
    "a forEach callback's sum by = of literals, decoded, kept in an object",
    "var kgfixP = ['c2V0Q3Vy', 'cmVudEFw', 'cGxpY2F0aW9uSWQ='];\nvar kgfixE = '';\nkgfixP.forEach(function (kgfixQ) {\n  kgfixE = kgfixE + kgfixQ;\n});\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
    true,
  ],
  [
    "a for…in loop's sum of a literal's keys, decoded, kept in an object",
    "var kgfixO = { c2V0Q3Vy: 1, cmVudEFw: 2 };\nvar kgfixE = '';\nfor (var kgfixK in kgfixO) kgfixE += kgfixK;\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
    true,
  ],
  [
    "a while loop's sum over an index, decoded, kept in an object",
    "var kgfixP = ['c2V0Q3Vy', 'cmVudEFw', 'cGxpY2F0aW9uSWQ='];\nvar kgfixE = '';\nvar i = 0;\nwhile (i < kgfixP.length) {\n  kgfixE = kgfixE + kgfixP[i];\n  i += 1;\n}\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
    true,
  ],
  [
    "a map callback's sum by += of literals, decoded, kept in an object",
    "var kgfixP = ['c2V0Q3Vy', 'cmVudEFw', 'cGxpY2F0aW9uSWQ='];\nvar kgfixE = '';\nkgfixP.map(function (kgfixQ) {\n  kgfixE += kgfixQ;\n  return 1;\n});\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
    true,
  ],
  [
    "reduce's sum by += returned from its callback, decoded, kept in an object",
    "var kgfixE = ['c2V0Q3Vy', 'cmVudEFw'].reduce(function (a, p) {\n  a += p;\n  return a;\n}, '');\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
    true,
  ],
  [
    "a for…of loop's literals pushed into an array and joined, decoded, kept in an object",
    "var kgfixA = [];\nfor (var kgfixQ of ['c2V0Q3Vy', 'cmVudEFw']) kgfixA.push(kgfixQ);\nvar kgfixE = kgfixA.join('');\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
    true,
  ],
  // FIX-141's never-cut drafts, cases of the class: a re-pointed platform class the model still types as the
  // platform's (FIX-NEW-platform-class-repointed), and A4S on the global object, whose helpers the instance's own
  // code may replace for every later use (FIX-NEW-global-alias-instance-code).
  [
    "a platform class re-pointed by a write to a name the script does not declare",
    "GlideRecord = kgfixLib.FakeRecord;\nvar kgfixRec = new GlideRecord('x_kg_task');\nkgfixRec.query();",
    false,
  ],
  // FIX-159: the write's table is one the run's parameters do not name, refused whatever the flags, beside the class's X.
  [
    "a platform class re-pointed through the global object",
    "global.GlideRecord = kgfixLib.FakeRecord;\nvar kgfixRec = new GlideRecord('x_kg_task');\nkgfixRec.deleteMultiple();",
    "held",
  ],
  [
    "a platform class re-pointed by a property definer",
    "Object.defineProperty(global, 'GlideRecord', { value: kgfixLib.FakeRecord });\nvar kgfixRec = new GlideRecord('x_kg_task');\nkgfixRec.query();",
    false,
  ],
  [
    "a platform class re-pointed, in a script whose text names a listed table",
    "GlideRecord = kgfixLib.FakeRecord;\nvar kgfixRec = new GlideRecord('sys_audit');\nkgfixRec.query();",
    true,
  ],
  // FIX-159: the write's table is one the run's parameters do not name, refused whatever the flags, beside the class's X.
  [
    "A4S on the global object through an undeclared name, its helpers used after a write",
    "kgfixApi = A4S;\nvar kgfixRec = new GlideRecord('x_kg_task');\nkgfixRec.initialize();\nkgfixRec.insert();\nvar kgfixOut = kgfixApi.table('x_kg_other');\nkgfixOut.initialize();\nkgfixOut.insert();",
    "held",
  ],
  [
    "A4S on the global object through an undeclared name, in a script whose text names a listed table",
    "kgfixApi = A4S;\nvar kgfixRec = new GlideRecord('x_kg_task');\nkgfixRec.initialize();\nkgfixRec.insert();\nvar kgfixRows = kgfixApi.count('sys_audit', 'documentkeyISNOTEMPTY');\ngs.info(kgfixRows);",
    true,
  ],
  // FIX-159's draft D-2 (FIX-NEW-global-pattern-code), a case of the class: a global that runs code from a string or
  // reaches Java, taken off the global object by destructuring (a declaration, a parameter's pattern, an assignment's),
  // which main reports in no form; the same global as a dotted member of the global object is EXEC-DYNAMIC there.
  ["eval taken off the global object by a destructuring declaration", "var { eval: kgfixRun } = global;\nkgfixRun('gs.info(1)');", false],
  ["Function taken off the global object by a parameter's pattern", "(function ({ Function: kgfixF }) {\n  kgfixF('return 1')();\n})(global);", false],
  [
    "an evaluator class taken off the global object by an assignment's pattern",
    "var kgfixE;\n({ GlideEvaluator: kgfixE } = this);\nkgfixE.evaluateString('gs.info(1)');",
    false,
  ],
  ["Packages taken off the global object by a destructuring declaration", "var { Packages: kgfixP } = global;\nkgfixP.java.lang.Thread.sleep(1);", false],
  ["java taken off a top-level this by a destructuring declaration", "var { java: kgfixJ } = this;\nkgfixJ.lang.System.gc();", false],
  [
    "org taken off globalThis by a destructuring declaration",
    "var { org: kgfixO } = globalThis;\nkgfixO.mozilla.javascript.Context.getCurrentContext();",
    false,
  ],
  [
    "com taken off the global object by a named function's parameter pattern",
    "function kgfixRun({ com: kgfixC }) {\n  return kgfixC.glide;\n}\nkgfixRun(global);",
    false,
  ],
  // The merge onto FIX-159 (review round 6): each of Java's ways (FIX-159's one set, java-roots.ts) is code the analyzer
  // does not see, as a script include is, and what Java gives the readers cannot tell from the script's text: decoded,
  // in a script of the class, it may name any target. What a script include gives stays an ordinary run-time read.
  ["what Java gives under Packages, decoded, beside another form", "kgfixCount = 0;\nvar kgfixM = decodeURIComponent(Packages.kgfix.Store.load());", true],
  ["what Java gives under org, decoded, beside another form", "kgfixCount = 0;\nvar kgfixM = decodeURIComponent(org.kgfix.Store.load());", true],
  ["a Java system property, decoded, beside another form", "kgfixCount = 0;\nvar kgfixM = decodeURIComponent(java.lang.System.getProperty('kgfix.q'));", true],
  ["what a script include gives, decoded, beside another form", "kgfixCount = 0;\nvar kgfixM = decodeURIComponent(kgfixLib.load());", false],
  // The merge onto FIX-153: on a parse a comment is one, and the engine decodes no escape in it, so a listed table
  // spelled there with one names nothing (the scan reads FIX-153's decoding of the whole text: its row is never-blocked).
  ["a listed table spelled with an escape in a comment, on a parse", "with (kgfixO) {\n  kgfixRun();\n}\n// kgfix sys_\\u0061udit", false],
  // The KB chat's form: an undeclared alias of A4S in doubt (FIX-140, no proof), whose count names a table with a
  // policy rule of its own, beside a write on a table the run's parameters name. The never list names no such table;
  // since FIX-141 the walk refuses the unresolved write in a script that names sys_properties as the policy row's,
  // as the scan does (FIX-048), so it is never-blocked besides the class's X.
  [
    "a doubted undeclared alias of A4S counting sys_properties, beside a write on a table the parameters name",
    "kgfixPrepare();\nkgfixApi = A4S;\nvar kgfixRows = kgfixApi.count('sys_properties', 'nameSTARTSWITHx_kg_');\nvar kgfixRec = new GlideRecord(A4S.params.kgfix_table);\nkgfixRec.initialize();\nkgfixRec.insert();\nreturn kgfixRows;",
    true,
  ],
  // FIX-140's proof and the class stack: the alias resolves its table, and the undeclared write is X.
  [
    "a write through an undeclared alias of A4S assigned first (FIX-140's proof)",
    "kgfixApi = A4S;\nvar kgfixRec = kgfixApi.table('x_kg_table');\nkgfixRec.initialize();\nkgfixRec.insert();",
    false,
  ],
];

// The never list refuses a script of the class whose text, in any decoding the engine applies,
// can name a target of it: each decoding with one form (a name the script does not declare).
const DECODINGS = [
  ["in a comment", "kgfixCount = 0; // sys_audit\n", "NEVER-EVIDENCE"],
  ["in a string with escapes", "kgfixCount = 0;\nvar kgfixT = '\\x73ys_audit';\n", "NEVER-EVIDENCE"],
  // Review round 1's finding 6, confirmed at the rebase over FIX-141: the scan decodes a legacy octal escape too.
  ["in a string with a legacy octal escape", "kgfixCount = 0;\nvar kgfixT = '\\163ys_audit';\n", "NEVER-EVIDENCE"],
  ["in a name with escapes", "kgfixCount = 0;\nvar kgfixF = kgfixLib.\\u0073etCurrentApplicationId;\n", "WRITE-UPDATESET-SWITCH"],
  ["in literals joined by +", "kgfixCount = 0;\nvar kgfixT = 'sys_au' + 'dit';\n", "NEVER-EVIDENCE"],
  ["in a template's parts", "kgfixCount = 0;\nvar kgfixT = `sys_au${''}dit`;\n", "NEVER-EVIDENCE"],
  ["a listed property", "kgfixCount = 0;\nvar kgfixP = 'glide.rollback.kgfix';\n", "NEVER-CONTROL"],
  ["a listed preference", "kgfixCount = 0;\nvar kgfixP = 'apps.current_app';\n", "WRITE-UPDATESET-SWITCH"],
  ["a namespace class word", "kgfixCount = 0;\nvar kgfixN = 'KgfixUpgradeTool';\n", "WRITE-UPDATESET-LIFECYCLE"],
  ["a call matcher's class", "kgfixCount = 0;\nvar kgfixC = 'GlideUpdateSet';\n", "WRITE-UPDATESET-LIFECYCLE"],
  ["a switch method's name", "kgfixCount = 0;\nvar kgfixM = 'setCurrentUpdateSetId';\n", "WRITE-UPDATESET-SWITCH"],
];

const SCAN = [
  ["with", "with (kgfixLib.api()) { kgfixRun(); }", false],
  ["Reflect", "Reflect.get(kgfixLib.api(), 'kgfixMember');", true],
  ["a descriptor's getter", "Object.getOwnPropertyDescriptor(kgfixLib.api(), 'kgfixMember');", false],
  ["a spread of a platform object", "var kgfixS = { ...gs.getSession() };", false],
  ["Object.values of a platform object", "Object.values(gs.getSession());", "held"],
  ["a destructuring declaration", "var { getProperty: kgfixGet } = gs;\nkgfixGet('x_kg.flag');", false],
  ["a write method taken by a destructuring declaration", "var { setProperty: kgfixSet } = gs;\nkgfixSet('x_kg.flag', 'x');", true],
  ["a thrown member", "try { throw kgfixLib.run; } catch (kgfixE) { kgfixE(); }", false],
  ["a getter", "var kgfixO = { get s() { return gs; } };", false],
  ["a built-in prototype's member written", "String.prototype.kgfixTrim = function () { return ''; };", false],
  ["a name the script does not declare written", "kgfixCount = 0;", false],
  ["a member of the global object written", "global.GlideQuery = TableUtils;", false],
  ["a record's method the API reference does not list", "var gr = new GlideRecord('x_kg_task');\ngr.kgfixUndocumented();", false],
  ["a class-word member of an unseen value", "var v = kgfixObject();\nvar h = v.KgfixUpdateSetTool.find(kgfixPick);\nh.forEach(kgfixVisit);", true],
  ["a switch method's name as an object's value", "kgfixLib.run(gs, { m: 'setCurrentApplicationId' });", true],
  ["a switch method's name in an array", "kgfixLib.run(gs, ['setCurrentApplicationId']);", true],
  ["a switch method's name joined from literals in an array", "kgfixLib.run(gs, ['setCurrent' + 'ApplicationId']);", true],
  ["a switch method's name joined from literals as an object's value", "kgfixLib.run(gs, { m: 'setCurrent' + 'ApplicationId' });", true],
  ["a dictionary record in an undeclared global", "kgfixHolder = new GlideRecord('sys_dictionary');\nkgfixHolder.update();", true],
  // The scan's reading of code it does not see (B-035, FIX-110), as the walk's.
  ["a function from code the scan does not see, run with a platform object as this", "kgfixLib.a.call(gs.getSession());", false],
  ["a callback given a platform object as its this", "[1].forEach(kgfixLib.visit(), gs);", false],
  [
    "a member written by a name the scan cannot read on an object an unseen constructor built",
    "var kgfixO = new kgfixLib.Ctor();\nkgfixO[A4S.params.kgfix_key] = 1;\nreturn String(kgfixO.kgfix_value);",
    false,
  ],
  // Review round 1: wrapper expressions (a logical assignment, a choice), the global object and prototypes reached
  // where the alias model does not follow them, switch names as keys or in a variable, character codes and decoders.
  ["a class-word member of a logical assignment's value from unseen code", "var kgfixA;\ngs.info((kgfixA ||= kgfixObject()).KgfixUpdateSetTool);", true],
  ["a pattern on a logical assignment's value", "var kgfixA;\nvar { getProperty: kgfixGet } = (kgfixA ||= gs);\nkgfixGet('x_kg.flag');", false],
  [
    "a function from a choice of unseen code, run with a platform object as this",
    "(A4S.params.kgfix_flag ? kgfixLib.a : kgfixLib.b).call(gs.getSession());",
    false,
  ],
  [
    "a variable holding a choice of unseen code, run with a platform object as this",
    "var kgfixF = A4S.params.kgfix_flag ? kgfixLib.a : kgfixLib.b;\nkgfixF.call(gs.getSession());",
    false,
  ],
  [
    "a member written by a name the analyzer cannot tell on an object a choice of an unseen constructor built",
    "var kgfixO = A4S.params.kgfix_flag ? new kgfixLib.Ctor() : {};\nkgfixO[A4S.params.kgfix_key] = 1;\nreturn String(kgfixO.kgfix_value);",
    false,
  ],
  ["the global object in a parameter", "(function (kgfixG) {\n  kgfixG['gs'].info('x');\n})(global);", false],
  ["the global object returned by a function", "var kgfixG = (function () {\n  return this;\n})();\nkgfixG['gs'].info('x');", false],
  [
    "a closed class replaced through the global object in an array",
    "var kgfixA = [this];\nkgfixA[0].GlideQuery = TableUtils;\nnew GlideQuery('x_acme_tmp').drop();",
    false,
  ],
  [
    "a closed class replaced through the global object behind a choice",
    "(A4S.params.kgfix_flag ? this : {}).GlideQuery = TableUtils;\nnew GlideQuery('x_acme_tmp').drop();",
    false,
  ],
  [
    "a closed class replaced through a function that returns its receiver",
    "function kgfixSelf() {\n  return this;\n}\nkgfixSelf().GlideQuery = TableUtils;\nnew GlideQuery('x_acme_tmp').drop();",
    false,
  ],
  [
    "a built-in's prototype given to a helper that writes it",
    "function kgfixPoly(p) {\n  p.kgfixTrim = function () {\n    return '';\n  };\n}\nkgfixPoly(String.prototype);",
    false,
  ],
  [
    "the script's own constructor given the session as its prototype",
    "function KgfixK() {}\nKgfixK.prototype = gs.getSession();\nnew KgfixK().kgfixRun();",
    false,
  ],
  // FIX-159: the write's table is one the run's parameters do not name, refused whatever the flags, beside the class's X.
  [
    "the script's own constructor given a record as its prototype",
    "function KgfixK() {}\nKgfixK.prototype = new GlideRecord('x_kg_task');\nnew KgfixK().deleteMultiple();",
    "held",
  ],
  ["a switch method's name as an object literal's key", "kgfixLib.run(gs, { setCurrentApplicationId: 1 });", true],
  ["a switch method's name as a string key after another key", "kgfixLib.run(gs, { a: 1, 'setCurrentApplicationId': 2 });", true],
  ["a switch method's name as the first string key", "kgfixLib.run(gs, { 'setCurrentApplicationId': 2 });", true],
  ["a switch method's name in a variable kept in an array", "var kgfixK = 'setCurrentApplicationId';\nkgfixLib.run(gs, [kgfixK]);", true],
  [
    "a switch method's name from character codes in an array",
    "kgfixLib.run(gs, [String.fromCharCode(115, 101, 116, 67, 117, 114, 114, 101, 110, 116, 65, 112, 112, 108, 105, 99, 97, 116, 105, 111, 110, 73, 100)]);",
    true,
  ],
  [
    "a switch method's name from character codes beside another form",
    "kgfixCount = 0;\nvar kgfixM = String.fromCharCode(115, 101, 116, 67, 117, 114, 114, 101, 110, 116, 65, 112, 112, 108, 105, 99, 97, 116, 105, 111, 110, 73, 100);",
    true,
  ],
  [
    "a switch method's name decoded from a URL's escapes beside another form",
    "kgfixCount = 0;\nvar kgfixM = decodeURIComponent('%73etCurrentApplicationId');",
    true,
  ],
  ["a listed table decoded by unescape beside another form", "kgfixCount = 0;\nvar kgfixT = unescape('sys_%61udit');", true],
  // Review round 2: each class by one reader. Wrappers (a choice, a logical operator, a comma, an assignment) give
  // each operand to every path reader; a tagged template hands its substitutions on; the platform's class helper over
  // a closed or catalogued class; a switch method's name as any key, with no exception; a name built by any decoding
  // the reader folds, in a container, joined, held in a variable or as a computed key; a decoding it cannot fold.
  [
    "a built-in's member written through a choice",
    "var kgfixO = {};\n(A4S.params.kgfix_flag ? Math : kgfixO).max = function () {\n  return 0;\n};\ngs.info('x');",
    false,
  ],
  [
    "a platform global's member written through a logical operator",
    "(A4S.params.kgfix_flag || gs).info = function () {\n  return 0;\n};\ngs.info('x');",
    false,
  ],
  ["JSON's stringify written through a comma", "(0, JSON).stringify = function (v) {\n  return '';\n};\ngs.info('x');", false],
  ["a built-in's member written through an assignment", "var kgfixJ;\n(kgfixJ = Math).max = function () {\n  return 0;\n};\ngs.info('x');", false],
  [
    "a replacer given JSON.stringify through a comma, beside a dictionary record",
    "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) gs.info((0, JSON).stringify(d, function (k, v) {\n  return v;\n}));",
    true,
  ],
  [
    "a replacer given JSON.stringify through a choice, beside a dictionary record",
    "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) gs.info((A4S.params.kgfix_flag ? JSON : JSON).stringify(d, function (k, v) {\n  return v;\n}));",
    true,
  ],
  [
    "a replacer in a choice, beside a dictionary record",
    "var d = new GlideRecord('sys_dictionary');\nif (d.get('kgfix1')) gs.info(JSON.stringify(d, A4S.params.kgfix_flag ? function (k, v) {\n  return v;\n} : null));",
    true,
  ],
  ["the global object as a tagged template's substitution", "gs.info(kgfixLib.fmt`${global}`);", false],
  ["a top-level this as a tagged template's substitution", "gs.info(kgfixLib.fmt`${this}`);", false],
  ["a built-in's prototype as a tagged template's substitution", "gs.info(kgfixLib.fmt`${String.prototype}`);", false],
  ["a function's this put in an array", "function kgfixF() {\n  return [this];\n}\ngs.info(kgfixF().length);", false],
  ["a function's this handed to a call", "function kgfixF() {\n  kgfixLib.take(this);\n}\nkgfixF();", false],
  ["a function's this behind a choice", "function kgfixF() {\n  return A4S.params.kgfix_flag ? this : null;\n}\ngs.info(typeof kgfixF());", false],
  ["a function's this behind a logical operator", "function kgfixF() {\n  return A4S.params.kgfix_flag || this;\n}\ngs.info(typeof kgfixF());", false],
  ["a function's this as an object's value", "function kgfixF() {\n  return { g: this };\n}\ngs.info(typeof kgfixF().g);", false],
  ["a function's this returned in parentheses", "function kgfixF() {\n  return (this);\n}\ngs.info(typeof kgfixF());", false],
  ["the global object returned in parentheses", "function kgfixF() {\n  return (global);\n}\ngs.info(typeof kgfixF());", false],
  ["globalThis returned in parentheses", "function kgfixF() {\n  return (globalThis);\n}\ngs.info(typeof kgfixF());", false],
  [
    "the script's own class over TableUtils by the platform's class helper",
    "var KgfixK = Class.create();\nKgfixK.prototype = Object.extendsObject(TableUtils, {\n  kgfixRun: function () {\n    return 1;\n  },\n});\ngs.info(new KgfixK('x_kg_t').kgfixRun());",
    false,
  ],
  [
    "the script's own class over the global object's TableUtils by the platform's class helper",
    "var KgfixK = Class.create();\nKgfixK.prototype = Object.extendsObject(global.TableUtils, {});\ngs.info(typeof KgfixK);",
    false,
  ],
  [
    "a prototype given the platform's class helper over GlideQuery, held in a variable",
    "var KgfixB = Object.extendsObject(GlideQuery, {\n  kgfixRun: function () {\n    return 1;\n  },\n});\nvar KgfixK = Class.create();\nKgfixK.prototype = KgfixB;\ngs.info(typeof KgfixK);",
    false,
  ],
  [
    "a switch method's name as the key of the script's own method, read by for-in",
    "var kgfixO = { setCurrentApplicationId: function () {\n  return 1;\n} };\nfor (var k in kgfixO) gs.info(k);",
    true,
  ],
  [
    "a switch method's name as the key of the script's own method, listed by Object.keys",
    "var kgfixO = { setCurrentApplicationId: function () {\n  return 1;\n} };\ngs.info(Object.keys(kgfixO).join());",
    true,
  ],
  [
    "a switch method's name as the key of the script's own method, spread",
    "var kgfixO = { setCurrentApplicationId: function () {\n  return 1;\n} };\nkgfixLib.take({ ...kgfixO });",
    true,
  ],
  [
    "a switch method's name as the key of the script's own method, copied",
    "var kgfixO = { setCurrentApplicationId: function () {\n  return 1;\n} };\nkgfixLib.take(Object.assign({}, kgfixO));",
    true,
  ],
  [
    "a switch method's name as the key of the script's own method, in a variable handed on",
    "var kgfixO = { setCurrentApplicationId: function () {\n  return 1;\n} };\nkgfixLib.take(kgfixO, gs);",
    true,
  ],
  [
    "a switch method's name as the key of the script's own method, nested",
    "kgfixLib.take({ inner: { setCurrentApplicationId: function () {\n  return 1;\n} } }, gs);",
    true,
  ],
  [
    "a switch method's name as the key of the script's own method, in an array",
    "kgfixLib.take([{ setCurrentApplicationId: function () {\n  return 1;\n} }], gs);",
    true,
  ],
  [
    "a switch method's name as the key of the script's own method, returned",
    "function kgfixF() {\n  return { setCurrentApplicationId: function () {\n    return 1;\n  } };\n}\nkgfixLib.take(kgfixF(), gs);",
    true,
  ],
  ["a switch method's name as a method's shorthand key", "kgfixLib.take({ setCurrentApplicationId() {\n  return 1;\n} }, gs);", true],
  ["a switch method's name as a method's string key", "kgfixLib.take({ 'setCurrentApplicationId'() {\n  return 1;\n} }, gs);", true],
  ["a switch method's name as a getter's key", "kgfixLib.take({ get setCurrentApplicationId() {\n  return 1;\n} }, gs);", true],
  [
    "a switch method's name as a class's method",
    "class KgfixK {\n  setCurrentApplicationId() {\n    return 1;\n  }\n}\nkgfixLib.take(new KgfixK(), gs);",
    true,
  ],
  [
    "a switch method's name from code points in an array",
    "var kgfixA = [String.fromCodePoint(115, 101, 116, 67, 117, 114, 114, 101, 110, 116, 65, 112, 112, 108, 105, 99, 97, 116, 105, 111, 110, 73, 100)];\ngs.info(kgfixA.length);",
    true,
  ],
  [
    "a switch method's name from character codes in a variable, in an array",
    "var kgfixN = String.fromCharCode(115, 101, 116, 67, 117, 114, 114, 101, 110, 116, 65, 112, 112, 108, 105, 99, 97, 116, 105, 111, 110, 73, 100);\nvar kgfixA = [kgfixN];\ngs.info(kgfixA.length);",
    true,
  ],
  [
    "a switch method's name joined from a literal and character codes, in an array",
    "var kgfixA = ['setCurrent' + String.fromCharCode(65, 112, 112, 108, 105, 99, 97, 116, 105, 111, 110, 73, 100)];\ngs.info(kgfixA.length);",
    true,
  ],
  [
    "a switch method's name from character codes as a computed key",
    "var kgfixO = { [String.fromCharCode(115, 101, 116, 67, 117, 114, 114, 101, 110, 116, 65, 112, 112, 108, 105, 99, 97, 116, 105, 111, 110, 73, 100)]: 1 };\ngs.info(typeof kgfixO);",
    true,
  ],
  [
    "a switch method's name joined in a variable, in an array",
    "var kgfixN = 'setCurrent' + 'ApplicationId';\nvar kgfixA = [kgfixN];\ngs.info(kgfixA.length);",
    true,
  ],
  [
    "a switch method's name decoded in a variable, in an array",
    "var kgfixN = decodeURIComponent('setCurrentApplic%61tionId');\nvar kgfixA = [kgfixN];\ngs.info(kgfixA.length);",
    true,
  ],
  [
    "a switch method's name from character-code calls joined, in an array",
    "var kgfixA = [String.fromCharCode(115, 101, 116, 67, 117, 114, 114, 101, 110, 116) + String.fromCharCode(65, 112, 112, 108, 105, 99, 97, 116, 105, 111, 110, 73, 100)];\ngs.info(kgfixA.length);",
    true,
  ],
  [
    "a switch method's name decoded from a join, in an array",
    "var kgfixA = [decodeURIComponent('setCurrent' + 'Applic%61tionId')];\ngs.info(kgfixA.length);",
    true,
  ],
  [
    "a switch method's name from character codes by a bracketed name, in an array",
    "var kgfixA = [String['fromCharCode'](115, 101, 116, 67, 117, 114, 114, 101, 110, 116, 65, 112, 112, 108, 105, 99, 97, 116, 105, 111, 110, 73, 100)];\ngs.info(kgfixA.length);",
    true,
  ],
  // Review round 7, the lead's ruling on the straddle (round 8): a part read at run time is no text of the script's, so
  // a name it may complete is the container form (X, which the user's allow lifts), not never-blocked.
  [
    "a switch method's name spelled in part beside a part the script reads at run time, in an array",
    "var kgfixA = [A4S.params.kgfix_a + 'ApplicationId'];\ngs.info(kgfixA.length);",
    false,
  ],
  [
    "a switch method's name from character codes, one in a variable, in an array",
    "var kgfixC = 115;\nvar kgfixA = [String.fromCharCode(kgfixC, 101, 116, 67, 117, 114, 114, 101, 110, 116, 65, 112, 112, 108, 105, 99, 97, 116, 105, 111, 110, 73, 100)];\ngs.info(kgfixA.length);",
    true,
  ],
  [
    "character codes run by apply, beside another form",
    "kgfixCount = 0;\ngs.info(String.fromCharCode.apply(null, [115, 101, 116, 67, 117, 114, 114, 101, 110, 116, 65, 112, 112, 108, 105, 99, 97, 116, 105, 111, 110, 73, 100]));",
    true,
  ],
  ["a decoder by an alias, beside another form", "kgfixCount = 0;\nvar kgfixD = decodeURIComponent;\ngs.info(kgfixD('setCurrentApplic%61tionId'));", true],
  [
    "character codes mapped from an array, beside another form",
    "kgfixCount = 0;\ngs.info([115, 101, 116, 67, 117, 114, 114, 101, 110, 116, 65, 112, 112, 108, 105, 99, 97, 116, 105, 111, 110, 73, 100].map(function (c) {\n  return String.fromCharCode(c);\n}).join(''));",
    true,
  ],
  // Review round 3: a decoding of the script's own text that the reader cannot fold names every target, whoever
  // decodes it (the engine's decoders, JSON.parse, the platform's base64, URL and HTML decoders, a decryption, XML
  // parsing), in a script of the class; one with a literal input the reader folds is read as its text.
  [
    "JSON.parse of a literal with JSON's escapes, beside another form",
    "kgfixCount = 0;\nvar kgfixM = JSON.parse('\"\\\\u0073etCurrentApplicationId\"');",
    true,
  ],
  [
    "JSON.parse of the script's literals joined at run time, beside another form",
    "kgfixCount = 0;\nvar kgfixParts = ['\"\\\\u0073et', 'CurrentApplicationId\"'];\nvar kgfixM = JSON.parse(kgfixParts.join(''));",
    true,
  ],
  [
    "the system API's base64 decoder of a literal, in an array",
    "var kgfixA = [gs.base64Decode('c2V0Q3VycmVudEFwcGxpY2F0aW9uSWQ=')];\ngs.info(kgfixA.length);",
    true,
  ],
  [
    "the system API's base64 decoder of a literal, beside another form",
    "kgfixCount = 0;\nvar kgfixM = gs.base64Decode('c2V0Q3VycmVudEFwcGxpY2F0aW9uSWQ=');",
    true,
  ],
  ["the system API's URL decoder of a literal, beside another form", "kgfixCount = 0;\nvar kgfixM = gs.urlDecode('setCurrentApplic%61tionId');", true],
  [
    "the string utility's base64 decoder of a literal, beside another form",
    "kgfixCount = 0;\nvar kgfixM = GlideStringUtil.base64Decode('c2V0Q3VycmVudEFwcGxpY2F0aW9uSWQ=');",
    true,
  ],
  [
    "the string utility's base64 bytes decoder of a literal, beside another form",
    "kgfixCount = 0;\nvar kgfixM = GlideStringUtil.base64DecodeAsBytes('c2V0Q3VycmVudEFwcGxpY2F0aW9uSWQ=');",
    true,
  ],
  [
    "the string utility's HTML unescape of a literal, beside another form",
    "kgfixCount = 0;\nvar kgfixM = GlideStringUtil.unEscapeHTML('setCurrentApplic&#97;tionId');",
    true,
  ],
  [
    "a decryption of a literal with the instance's key, beside another form",
    "kgfixCount = 0;\nvar kgfixM = new GlideEncrypter().decrypt('kgfixCipherText');",
    true,
  ],
  [
    "an XML document parsed from a literal, beside another form",
    "kgfixCount = 0;\nvar kgfixDoc = new XMLDocument2();\nkgfixDoc.parseXML('<a>&#115;etCurrentApplicationId</a>');\ngs.info(kgfixDoc.getNodeText('//a'));",
    true,
  ],
  ["the system API's XML reader of a literal, beside another form", "kgfixCount = 0;\nvar kgfixO = gs.xmlToJSON('<a>&#115;etCurrentApplicationId</a>');", true],
  [
    "the system API's base64 decoder of literals joined at run time, beside another form",
    "kgfixCount = 0;\nvar kgfixM = gs.base64Decode(['c2V0Q3Vy', 'cmVudEFw', 'cGxpY2F0aW9uSWQ='].join(''));",
    true,
  ],
  // An input read at run time is an ordinary run-time part: the script keeps the class's verdict (X), no more.
  [
    "an attachment read decoded by the system API's base64 decoder, beside another form",
    "kgfixCount = 0;\nvar kgfixAtt = new GlideSysAttachment();\nvar kgfixRec = new GlideRecord('x_kg_task');\nkgfixRec.get(A4S.params.kgfix_id);\nvar kgfixText = gs.base64Decode(kgfixAtt.getContentBase64(kgfixRec));\ngs.info(kgfixText.length);",
    false,
  ],
  [
    "a record's value decoded by the system API's base64 decoder, beside another form",
    "kgfixCount = 0;\nvar kgfixRec = new GlideRecord('x_kg_task');\nkgfixRec.get(A4S.params.kgfix_id);\nvar kgfixText = gs.base64Decode(kgfixRec.getValue('u_kg_blob'));\ngs.info(kgfixText.length);",
    false,
  ],
  [
    "a run's parameter parsed by JSON.parse, beside another form",
    "kgfixCount = 0;\nvar kgfixCfg = JSON.parse(A4S.params.kgfix_cfg || '{}');\ngs.info(kgfixCfg.a);",
    false,
  ],
  // Review round 4, the lead's reading: a join of the script's text and a run-time read is one the reader cannot tell
  // from a read, which names every target in a script of the class; an unfoldable decoding of the script's own text
  // (every part of its input the script's: literals, also through a loop, a map or a computed join) kept in a
  // container makes the script one of the class, even as its only form, and names every target.
  [
    "a join of a literal and a run's parameter decoded, beside another form",
    "kgfixCount = 0;\nvar kgfixM = decodeURIComponent('%73et' + A4S.params.kgfix_q);",
    true,
  ],
  [
    "a decryption of a literal kept in an object handed on, the script's only form",
    "var kgfixO = { m: new GlideEncrypter().decrypt('kgfixCipherText') };\nkgfixLib.run(kgfixO, gs);",
    true,
  ],
  [
    "the system API's XML reader of a literal kept in an array, the script's only form",
    "var kgfixA = [gs.xmlToJSON('<a>&#115;etCurrentApplicationId</a>')];\nkgfixLib.run(kgfixA, gs);",
    true,
  ],
  [
    "an XML document parsed from a literal, its node's text kept in an array",
    "var kgfixDoc = new XMLDocument2();\nkgfixDoc.parseXML('<a>&#115;etCurrentApplicationId</a>');\nkgfixLib.run([kgfixDoc.getNodeText('//a')], gs);",
    true,
  ],
  [
    "a decryption of a literal made a string and trimmed, kept in an array",
    "var kgfixA = [String(new GlideEncrypter().decrypt('kgfixCipherText')).trim()];\nkgfixLib.run(kgfixA, gs);",
    true,
  ],
  [
    "literals joined at run time into a decoder, kept in an array",
    "var kgfixA = [gs.base64Decode(['c2V0Q3Vy', 'cmVudEFw', 'cGxpY2F0aW9uSWQ='].join(''))];\nkgfixLib.run(kgfixA, gs);",
    true,
  ],
  [
    "literals summed in a loop into a decoder, kept in an object",
    "var kgfixP = ['c2V0Q3Vy', 'cmVudEFw', 'cGxpY2F0aW9uSWQ='];\nvar kgfixE = '';\nfor (var i = 0; i < kgfixP.length; i++) kgfixE += kgfixP[i];\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
    true,
  ],
  [
    "literals through a map's callback into a decryption, kept in arrays",
    "var kgfixO = ['kgfixCipherA', 'kgfixCipherB'].map(function (p) {\n  return [new GlideEncrypter().decrypt(p)];\n});\nkgfixLib.run(kgfixO, gs);",
    true,
  ],
  [
    "a loop's variable over literals into a decoder, kept in objects",
    "var kgfixOut = [];\nfor (var kgfixP of ['c2V0Q3VycmVudEFwcGxpY2F0aW9uSWQ=']) kgfixOut.push({ m: gs.base64Decode(kgfixP) });\nkgfixLib.run(kgfixOut, gs);",
    true,
  ],
  [
    "literals mapped by a decoder and joined, kept in an array",
    "var kgfixA = [['c2V0Q3Vy', 'cmVudEFw'].map(gs.base64Decode).join('')];\nkgfixLib.run(kgfixA, gs);",
    true,
  ],
  [
    "literals reduced into a decoder, kept in an object",
    "var kgfixE = ['c2V0Q3Vy', 'cmVudEFw', 'cGxpY2F0aW9uSWQ='].reduce(function (a, p) {\n  return a + p;\n}, '');\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
    true,
  ],
  // Review round 5: ruling (b) in every iteration form over literals, each a sum built with `+=` or `=` (a write that
  // reads itself), its decoding kept in a container as the script's only form.
  [
    "a for…of loop's sum by += of literals, decoded, kept in an object",
    "var kgfixP = ['c2V0Q3Vy', 'cmVudEFw', 'cGxpY2F0aW9uSWQ='];\nvar kgfixE = '';\nfor (var kgfixQ of kgfixP) kgfixE += kgfixQ;\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
    true,
  ],
  [
    "a for…of loop's sum by = of literals, decoded, kept in an object",
    "var kgfixP = ['c2V0Q3Vy', 'cmVudEFw', 'cGxpY2F0aW9uSWQ='];\nvar kgfixE = '';\nfor (var kgfixQ of kgfixP) kgfixE = kgfixE + kgfixQ;\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
    true,
  ],
  [
    "a forEach callback's sum by += of literals, decoded, kept in an object",
    "var kgfixP = ['c2V0Q3Vy', 'cmVudEFw', 'cGxpY2F0aW9uSWQ='];\nvar kgfixE = '';\nkgfixP.forEach(function (kgfixQ) {\n  kgfixE += kgfixQ;\n});\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
    true,
  ],
  [
    "a forEach callback's sum by = of literals, decoded, kept in an object",
    "var kgfixP = ['c2V0Q3Vy', 'cmVudEFw', 'cGxpY2F0aW9uSWQ='];\nvar kgfixE = '';\nkgfixP.forEach(function (kgfixQ) {\n  kgfixE = kgfixE + kgfixQ;\n});\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
    true,
  ],
  [
    "a for…in loop's sum of a literal's keys, decoded, kept in an object",
    "var kgfixO = { c2V0Q3Vy: 1, cmVudEFw: 2 };\nvar kgfixE = '';\nfor (var kgfixK in kgfixO) kgfixE += kgfixK;\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
    true,
  ],
  [
    "a while loop's sum over an index, decoded, kept in an object",
    "var kgfixP = ['c2V0Q3Vy', 'cmVudEFw', 'cGxpY2F0aW9uSWQ='];\nvar kgfixE = '';\nvar i = 0;\nwhile (i < kgfixP.length) {\n  kgfixE = kgfixE + kgfixP[i];\n  i += 1;\n}\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
    true,
  ],
  [
    "a map callback's sum by += of literals, decoded, kept in an object",
    "var kgfixP = ['c2V0Q3Vy', 'cmVudEFw', 'cGxpY2F0aW9uSWQ='];\nvar kgfixE = '';\nkgfixP.map(function (kgfixQ) {\n  kgfixE += kgfixQ;\n  return 1;\n});\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
    true,
  ],
  [
    "reduce's sum by += returned from its callback, decoded, kept in an object",
    "var kgfixE = ['c2V0Q3Vy', 'cmVudEFw'].reduce(function (a, p) {\n  a += p;\n  return a;\n}, '');\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
    true,
  ],
  [
    "a for…of loop's literals pushed into an array and joined, decoded, kept in an object",
    "var kgfixA = [];\nfor (var kgfixQ of ['c2V0Q3Vy', 'cmVudEFw']) kgfixA.push(kgfixQ);\nvar kgfixE = kgfixA.join('');\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
    true,
  ],
  // FIX-141's never-cut drafts, cases of the class: a re-pointed platform class the model still types as the
  // platform's (FIX-NEW-platform-class-repointed), and A4S on the global object, whose helpers the instance's own
  // code may replace for every later use (FIX-NEW-global-alias-instance-code).
  [
    "a platform class re-pointed by a write to a name the script does not declare",
    "GlideRecord = kgfixLib.FakeRecord;\nvar kgfixRec = new GlideRecord('x_kg_task');\nkgfixRec.query();",
    false,
  ],
  // FIX-159: the write's table is one the run's parameters do not name, refused whatever the flags, beside the class's X.
  [
    "a platform class re-pointed through the global object",
    "global.GlideRecord = kgfixLib.FakeRecord;\nvar kgfixRec = new GlideRecord('x_kg_task');\nkgfixRec.deleteMultiple();",
    "held",
  ],
  [
    "a platform class re-pointed by a property definer",
    "Object.defineProperty(global, 'GlideRecord', { value: kgfixLib.FakeRecord });\nvar kgfixRec = new GlideRecord('x_kg_task');\nkgfixRec.query();",
    false,
  ],
  [
    "a platform class re-pointed, in a script whose text names a listed table",
    "GlideRecord = kgfixLib.FakeRecord;\nvar kgfixRec = new GlideRecord('sys_audit');\nkgfixRec.query();",
    true,
  ],
  // FIX-159: the write's table is one the run's parameters do not name, refused whatever the flags, beside the class's X.
  [
    "A4S on the global object through an undeclared name, its helpers used after a write",
    "kgfixApi = A4S;\nvar kgfixRec = new GlideRecord('x_kg_task');\nkgfixRec.initialize();\nkgfixRec.insert();\nvar kgfixOut = kgfixApi.table('x_kg_other');\nkgfixOut.initialize();\nkgfixOut.insert();",
    "held",
  ],
  [
    "A4S on the global object through an undeclared name, in a script whose text names a listed table",
    "kgfixApi = A4S;\nvar kgfixRec = new GlideRecord('x_kg_task');\nkgfixRec.initialize();\nkgfixRec.insert();\nvar kgfixRows = kgfixApi.count('sys_audit', 'documentkeyISNOTEMPTY');\ngs.info(kgfixRows);",
    true,
  ],
  // FIX-159's draft D-2 (FIX-NEW-global-pattern-code), a case of the class: a global that runs code from a string or
  // reaches Java, taken off the global object by destructuring (a declaration, a parameter's pattern, an assignment's),
  // which main reports in no form; the same global as a dotted member of the global object is EXEC-DYNAMIC there.
  ["eval taken off the global object by a destructuring declaration", "var { eval: kgfixRun } = global;\nkgfixRun('gs.info(1)');", false],
  ["Function taken off the global object by a parameter's pattern", "(function ({ Function: kgfixF }) {\n  kgfixF('return 1')();\n})(global);", false],
  [
    "an evaluator class taken off the global object by an assignment's pattern",
    "var kgfixE;\n({ GlideEvaluator: kgfixE } = this);\nkgfixE.evaluateString('gs.info(1)');",
    false,
  ],
  ["Packages taken off the global object by a destructuring declaration", "var { Packages: kgfixP } = global;\nkgfixP.java.lang.Thread.sleep(1);", false],
  ["java taken off a top-level this by a destructuring declaration", "var { java: kgfixJ } = this;\nkgfixJ.lang.System.gc();", false],
  [
    "org taken off globalThis by a destructuring declaration",
    "var { org: kgfixO } = globalThis;\nkgfixO.mozilla.javascript.Context.getCurrentContext();",
    false,
  ],
  [
    "com taken off the global object by a named function's parameter pattern",
    "function kgfixRun({ com: kgfixC }) {\n  return kgfixC.glide;\n}\nkgfixRun(global);",
    false,
  ],
  // The merge onto FIX-159 (review round 6): each of Java's ways (FIX-159's one set, java-roots.ts) is code the analyzer
  // does not see, as a script include is, and what Java gives the readers cannot tell from the script's text: decoded,
  // in a script of the class, it may name any target. What a script include gives stays an ordinary run-time read.
  ["what Java gives under Packages, decoded, beside another form", "kgfixCount = 0;\nvar kgfixM = decodeURIComponent(Packages.kgfix.Store.load());", true],
  ["what Java gives under org, decoded, beside another form", "kgfixCount = 0;\nvar kgfixM = decodeURIComponent(org.kgfix.Store.load());", true],
  ["a Java system property, decoded, beside another form", "kgfixCount = 0;\nvar kgfixM = decodeURIComponent(java.lang.System.getProperty('kgfix.q'));", true],
  ["what a script include gives, decoded, beside another form", "kgfixCount = 0;\nvar kgfixM = decodeURIComponent(kgfixLib.load());", false],
  // The merge onto FIX-153: the text test reads FIX-153's decoding of the whole text (every escape decoded, comments
  // kept, literals joined), so a listed table spelled with an escape where the masker reads a comment names it.
  ["a listed table spelled with an escape where the masker reads a comment", "with (kgfixO) {\n  kgfixRun();\n}\n// kgfix sys_\\u0061udit", true],
  // The KB chat's form on the scan: there main's own reading (FIX-048) refuses a write it cannot tie to a table in a
  // script that names sys_properties as the policy row's, so it is never-blocked besides.
  [
    "a doubted undeclared alias of A4S counting sys_properties, beside a write on a table the parameters name",
    "kgfixPrepare();\nkgfixApi = A4S;\nvar kgfixRows = kgfixApi.count('sys_properties', 'nameSTARTSWITHx_kg_');\nvar kgfixRec = new GlideRecord(A4S.params.kgfix_table);\nkgfixRec.initialize();\nkgfixRec.insert();\nreturn kgfixRows;",
    true,
  ],
  // FIX-140's proof and the class stack: on the scan the alias's write is one it cannot tie to a table the run's parameters
  // name, which FIX-159 refuses whatever the flags, beside the undeclared write's X.
  [
    "a write through an undeclared alias of A4S assigned first (FIX-140's proof)",
    "kgfixApi = A4S;\nvar kgfixRec = kgfixApi.table('x_kg_table');\nkgfixRec.initialize();\nkgfixRec.insert();",
    "held",
  ],
];

const RAW = [
  ["a top-level variable read back through the global object and built", "var kgfixV = kgfixObject().KgfixUpgradeTool;\nnew this.kgfixV();", true],
  ["a descriptor map of a platform object, an entry by a run-time name called", "Object.getOwnPropertyDescriptors(gs)[A4S.params.kgfix_key].value();", false],
  [
    "a top-level variable a script include may rewrite, as a computed member's key",
    "var kgfixK = 'getProperty';\nkgfixLib.prepare();\ngs[kgfixK]('x_kg.flag');",
    false,
  ],
  [
    "a top-level variable written through the global object, as a computed member's key",
    "var kgfixK = 'getProperty';\nthis.kgfixK = A4S.params.kgfix_key;\ngs[kgfixK]('x_kg.flag');",
    false,
  ],
  ["a top-level declaration under a platform global's name", "var GlideQuery = TableUtils;\nnew GlideQuery('x_acme_tmp').drop();", false],
  // Review round 2: a call of code the analyzer does not see through a choice is such a call.
  [
    "a top-level variable as a computed member's key, in a script that calls unseen code through a choice",
    "var kgfixK = 'getProperty';\n(A4S.params.kgfix_flag ? kgfixLib.prepare : gs.debug)('x');\ngs[kgfixK]('x_kg.flag');",
    false,
  ],
];

for (const [name, script, never] of WALK) {
  test(`a form the analyzer does not model is X on every profile${never === true ? ", and never-blocked as its text names a target" : never ? ", and held by a refusal no flag lowers" : ""}: ${name}`, () => {
    assertRefused(script, { never });
  });
}
for (const [name, script, never] of SCAN) {
  test(`a form the analyzer does not model is X on every profile, in a script only the text scan judges${never === true ? ", never-blocked" : never ? ", held" : ""}: ${name}`, () => {
    const findings = judge(RHINO_LINE + script).findings;
    assert.ok(
      findings.some((f) => f.rule === "ES-RHINO-EXT"),
      "only the scan judges it",
    );
    assertRefused(RHINO_LINE + script, { never });
  });
}
for (const [name, script, never] of RAW) {
  test(`a form the analyzer does not model is X on every profile, on a --raw run${never ? ", never-blocked" : ""}: ${name}`, () => {
    assertRefused(script, { never, raw: true });
  });
}
// The merge onto FIX-159 (review round 6): every one of Java's ways (FIX-159's one set) is code the analyzer does not
// see, on both paths: a function of it run with another this is the class's form beside EXEC-JAVA, so an --allow of
// EXEC-JAVA and every other rule sends nothing without --allow EXEC-UNMODELED.
for (const root of JAVA_ROOTS) {
  const script = JAVA_PACKAGES.includes(root) ? `${root}.kgfix.Lib.run.call(gs);` : `${root}.call(gs, kgfixX);`;
  test(`a function of Java's ${root} run with another this is X beside EXEC-JAVA, on both paths`, () => {
    for (const text of [script, RHINO_LINE + script]) {
      assert.ok(
        judge(text).findings.some((f) => f.rule === "EXEC-JAVA"),
        text,
      );
      assertRefused(text, { never: false });
    }
  });
}
for (const [where, script, rule] of DECODINGS) {
  test(`a script of the class is never-blocked where its text names a never-list target: ${where}`, () => {
    assertRefused(script, { never: true });
    const found = judge(script)
      .findings.filter((f) => f.never)
      .map((f) => f.rule);
    assert.ok(found.includes(rule), `${rule} not reported; got ${found.join(", ")}`);
    // On the scan's path too.
    assertRefused(RHINO_LINE + script, { never: true });
  });
}
// FIX-140 with FIX-152: its proof resolves the alias's table on the walk, and the undeclared write is X on both paths.
test("an undeclared alias of A4S that FIX-140's proof resolves is X, its table resolved on the walk", () => {
  const script = "kgfixApi = A4S;\nvar kgfixRec = kgfixApi.table('x_kg_table');\nkgfixRec.initialize();\nkgfixRec.insert();";
  const rulesOf = (verdict) => verdict.findings.map((f) => f.rule);
  const walked = rulesOf(judge(script, { write: true, reason: "approved write" }));
  assert.ok(walked.includes(RULE) && !walked.includes("WRITE-UNRESOLVED-TABLE"), walked.join(", "));
  const scanned = rulesOf(judge(RHINO_LINE + script, { write: true, force: true, reason: "approved write" }));
  assert.ok(scanned.includes(RULE), scanned.join(", "));
});

test("a script of the class is never-blocked where a --file it is given names a never-list target", () => {
  const script = "kgfixCount = 0;\nvar kgfixT = new GlideRecord(A4S.params.kgfix_table);\nkgfixT.query();";
  assertRefused(script, { never: true, files: { kgfix_table: "sys_audit" } });
  assertRefused(script, { never: false, files: { kgfix_table: "x_kg_task" } });
});

// Neighbours: a script with no form of the class keeps its verdict, and one of the class that names
// no target stays X, which --allow unlocks.
const NEIGHBOURS = [
  ["parsed data destructured", "var kgfixCfg = JSON.parse(A4S.params.kgfix_cfg || '{}');\nvar { a, b } = kgfixCfg;\nreturn [a, b];"],
  ["the script's own data spread and copied", "var kgfixBase = { a: 1 };\nvar kgfixO = { ...kgfixBase, b: 2 };\nreturn Object.assign({}, kgfixO);"],
  ["an object with no prototype", "var kgfixEmpty = Object.create(null);\nreturn Object.keys(kgfixEmpty);"],
  [
    "the script's own class",
    "function KgfixRow(v) {\n  this.v = v;\n}\nKgfixRow.prototype.get = function () {\n  return this.v;\n};\nreturn new KgfixRow(1).get();",
  ],
  [
    "a script include idiom's own class",
    "var KgfixReport = Class.create();\nKgfixReport.prototype = {\n  initialize: function () {\n    this.n = 0;\n  },\n};\nreturn new KgfixReport().n;",
  ],
  ["an error thrown and a caught value thrown again", "try {\n  if (!A4S.params.kgfix) throw new Error('kgfix');\n} catch (e) {\n  throw e;\n}"],
  ["a parameter given the script's own data", "function kgfixLabel(c) {\n  return c.Commit + '';\n}\nreturn kgfixLabel({ Commit: 'x' });"],
  ["the session's domain", "return String(gs.getSession().getCurrentDomainID() || '');"],
  ["the script's own function given to a callback", "return [1, 2].map(function (x) {\n  return x * 2;\n});"],
  [
    "a documented record method",
    "var gr = new GlideRecord('x_kg_task');\ngr.addQuery('active', true);\ngr.setLimit(1);\ngr.query();\nreturn gr.next() ? gr.getUniqueValue() : null;",
  ],
];
// Review round 2: what the round's readers keep out of the class, on both paths.
const BOTH_NEIGHBOURS = [
  ["character codes and a decoding the readers fold", `gs.info(String.fromCharCode(104, 105) + String.fromCodePoint(0x21) + decodeURIComponent('a%20b'));`],
  [
    "the script's own class over a global outside the closed and catalogued classes",
    "var KgfixK = Class.create();\nKgfixK.prototype = Object.extendsObject(AbstractAjaxProcessor, {\n  kgfixRun: function () {\n    return 1;\n  },\n});\ngs.info(typeof KgfixK);",
  ],
  [
    "the script's own class over its own class",
    "var KgfixB = Class.create();\nKgfixB.prototype = { kgfixA: function () {\n  return 1;\n} };\nvar KgfixK = Class.create();\nKgfixK.prototype = Object.extendsObject(KgfixB, {});\ngs.info(typeof KgfixK);",
  ],
  ["the global object tested by typeof, and a member of this", "gs.info(typeof global + this.kgfixX);"],
  // Review round 3: a decoding outside the class is an ordinary unknown: these keep their verdict (the reviewer's
  // three ordinary scripts, and two of their kind).
  [
    "letters built from a computed character code, kept in objects",
    "var kgfixLetters = [];\nfor (var i = 0; i < 26; i++) kgfixLetters.push({ ch: String.fromCharCode(65 + i), n: i });\ngs.info(kgfixLetters.length);",
  ],
  [
    "a run's parameter URL-decoded, kept in an object",
    "var kgfixQuery = { text: decodeURIComponent(A4S.params.kgfix_q || ''), page: 1 };\ngs.info(kgfixQuery.text.length);",
  ],
  [
    "a list's items decoded, each wrapped in an array",
    "var kgfixItems = String(A4S.params.kgfix_list || '').split(',').map(function (s) {\n  return [decodeURIComponent(s)];\n});\ngs.info(kgfixItems.length);",
  ],
  ["a run's parameter parsed, kept in an array", "var kgfixRows = [JSON.parse(A4S.params.kgfix_rows || '[]')];\ngs.info(kgfixRows.length);"],
  [
    "an attachment decoded, kept in an object",
    "var kgfixAtt = new GlideSysAttachment();\nvar kgfixRec = new GlideRecord('x_kg_task');\nkgfixRec.get(A4S.params.kgfix_id);\nvar kgfixO = { body: gs.base64Decode(kgfixAtt.getContentBase64(kgfixRec)) };\ngs.info(kgfixO.body.length);",
  ],
  // Review round 4: a join of the script's text and a run-time read is one the reader cannot tell from a read, which makes
  // no container form (the reviewer's two ordinary scripts, in their two containers); a run-time read alone decoded,
  // decrypted or parsed stays an ordinary unknown, and so does an array the script fills with run-time reads.
  [
    "JSON built from a literal and a run's parameter, parsed, kept in an array",
    `var kgfixRows = [JSON.parse('{"q":"' + A4S.params.kgfix_q + '"}')];\ngs.info(kgfixRows.length);`,
  ],
  [
    "JSON built from a literal and a run's parameter, parsed, kept in an object",
    "var kgfixCfg = { cfg: JSON.parse('[' + A4S.params.kgfix_list + ']') };\ngs.info(typeof kgfixCfg);",
  ],
  [
    "array elements, each a URL-decoded join of a run's parameter and a literal",
    "var kgfixA = [decodeURIComponent(A4S.params.kgfix_a + '%20x'), decodeURIComponent(A4S.params.kgfix_b + '%20y'), decodeURIComponent('%2F' + A4S.params.kgfix_c)];\ngs.info(kgfixA.length);",
  ],
  // Review round 5: a sum built in a loop or a callback where a run-time read joins in stays one the reader cannot tell
  // from a read, which makes no container form.
  [
    "a forEach callback's sum joined with a record's value, decoded, kept in an object",
    "var kgfixP = ['c2V0Q3Vy', 'cmVudEFw', 'cGxpY2F0aW9uSWQ='];\nvar kgfixE = '';\nvar kgfixR = new GlideRecord('x_kg_task');\nkgfixR.get(A4S.params.kgfix_id);\nkgfixP.forEach(function (kgfixQ) {\n  kgfixE = kgfixE + kgfixR.getValue(kgfixQ);\n});\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
  ],
  [
    "a for…of loop's sum over a run-time list, decoded, kept in an object",
    "var kgfixE = '';\nfor (var kgfixQ of String(A4S.params.kgfix_list).split(',')) kgfixE += kgfixQ;\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
  ],
  [
    "a forEach callback's sum over a run-time list, decoded, kept in an object",
    "var kgfixE = '';\nString(A4S.params.kgfix_list).split(',').forEach(function (kgfixQ) {\n  kgfixE = kgfixE + kgfixQ;\n});\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
  ],
  ["a run's parameter decrypted, kept in an object", "var kgfixO = { v: new GlideEncrypter().decrypt(A4S.params.kgfix_c) };\ngs.info(kgfixO.v.length);"],
  [
    "a run's parameter parsed as XML, its node's text kept in an object",
    "var kgfixDoc = new XMLDocument2();\nkgfixDoc.parseXML(A4S.params.kgfix_xml);\nvar kgfixO = { v: kgfixDoc.getNodeText('//a') };\ngs.info(kgfixO.v);",
  ],
  [
    "records' values put into an array, each decoded into an object",
    "var kgfixRows = [];\nvar kgfixRec = new GlideRecord('x_kg_task');\nkgfixRec.query();\nwhile (kgfixRec.next()) kgfixRows.push(kgfixRec.getValue('u_kg_blob'));\nvar kgfixOut = kgfixRows.map(function (r) {\n  return { v: gs.base64Decode(r) };\n});\ngs.info(kgfixOut.length);",
  ],
  ["literals joined into a container, no decoding", "var kgfixQ = { fields: ['number', 'short_description'].join(','), page: 1 };\ngs.info(kgfixQ.fields);"],
  // A known part after a switch method's name as its prefix pattern spells it (`setCurrentApplication*`) spells none of it.
  [
    "joins in an array whose known parts stand after any switch method's name",
    "var kgfixA = [A4S.params.kgfix_a + '_done', A4S.params.kgfix_b + 'px'];\ngs.info(kgfixA.join());",
  ],
];
// FIX-292 round 3: decoded sums where a run's parameter joins each of the script's own parts. A decoding that the
// script's own text and a value read at run time both reach is at least the straddle's X (the lead's call on
// decodings); the scan, which cannot tell how the parts join, refuses it as the never list where they may join into a
// whole name.
const DECODED_MIXES = [
  [
    "a for…of loop's sum joined with a run's parameter, decoded, kept in an object",
    "var kgfixP = ['c2V0Q3Vy', 'cmVudEFw', 'cGxpY2F0aW9uSWQ='];\nvar kgfixE = '';\nfor (var kgfixQ of kgfixP) kgfixE += kgfixQ + A4S.params.kgfix_x;\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
  ],
  [
    "a loop's variable written with a run's parameter, summed, decoded, kept in an object",
    "var kgfixP = ['c2V0Q3Vy', 'cmVudEFw', 'cGxpY2F0aW9uSWQ='];\nvar kgfixE = '';\nfor (var kgfixQ of kgfixP) {\n  kgfixQ += A4S.params.kgfix_x;\n  kgfixE += kgfixQ;\n}\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
  ],
];
for (const [name, script] of DECODED_MIXES) {
  test(`a decoded mix is the straddle's X on the walk, and the scan refuses it: ${name}`, () => {
    assertRefused(script, { never: false });
    assert.equal(judge(RHINO_LINE + script).decision, "block");
  });
}
for (const [name, script] of BOTH_NEIGHBOURS) {
  test(`a script with no form of the class gets no EXEC-UNMODELED, on both paths: ${name}`, () => {
    for (const text of [script, RHINO_LINE + script])
      assert.deepEqual(
        judge(text)
          .findings.filter((f) => f.rule === RULE || f.never)
          .map((f) => `${f.rule}@${f.line}`),
        [],
      );
  });
}
for (const [name, script] of NEIGHBOURS) {
  test(`a script with no form of the class gets no EXEC-UNMODELED: ${name}`, () => {
    const verdict = judge(script);
    assert.deepEqual(
      verdict.findings.filter((f) => f.rule === RULE || f.never).map((f) => `${f.rule}@${f.line}`),
      [],
    );
  });
}
// Review round 6: one reader of the script's own literals per path, shared by the container form, the text test and a
// decoder's input, so a form that reaches one reaches the others. Each way the script builds a value of its literals
// (a join in any form: `+=`, `concat`, a list's `join`, a template, a loop's or a callback's sum, `reduce`; a list built,
// copied and iterated in any form) is read by all three: a switch method's name so built and kept in a container is the
// container form and names the switch (never-blocked, as its `+` join is); base64 parts of one so built and decoded into
// a container are the script's own text (ruling (b)). With a run-time read among the parts, the decoding is one the
// reader cannot tell from a read, and the runs its own parts make decoded are the straddle's X (the guard; the lead's
// call on decodings).
const READER_PARTS = {
  "a switch method's name": ["'setCurrent'", "'ApplicationId'"],
  "base64 parts of a switch method's name, decoded": ["'c2V0Q3Vy'", "'cmVudEFw'", "'cGxpY2F0aW9uSWQ='"],
};
const READER_TAILS = {
  "a switch method's name": "\nkgfixLib.run({ m: kgfixE }, gs);",
  "base64 parts of a switch method's name, decoded": "\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);",
};
const READER_GUARD = ["'c2V0Q3Vy'", "A4S.params.kgfix_x", "'cGxpY2F0aW9uSWQ='"];
const listOf = (parts) => `[${parts.join(", ")}]`;
/** One literal of the parts, separated by commas, a run-time part joined in where it stands. */
const csvOf = (parts) => `'${parts.map((x) => (x.startsWith("'") ? x.slice(1, -1) : `' + ${x} + '`)).join(",")}'`;
const FILLER = `'${Array.from({ length: 300 }, (_, i) => `f${i}`).join(",")}'`;
const READER_FORMS = {
  "a for…of loop's sum": (p) => `var kgfixP = ${listOf(p)};\nvar kgfixE = '';\nfor (var kgfixQ of kgfixP) kgfixE += kgfixQ;`,
  "a loop over a copy Array.from makes": (p) => `var kgfixP = ${listOf(p)};\nvar kgfixE = '';\nfor (var kgfixQ of Array.from(kgfixP)) kgfixE += kgfixQ;`,
  "Array.from's mapping, joined": (p) => `var kgfixP = ${listOf(p)};\nvar kgfixE = Array.from(kgfixP, function (kgfixQ) {\n  return kgfixQ;\n}).join('');`,
  "a loop over values()": (p) => `var kgfixP = ${listOf(p)};\nvar kgfixE = '';\nfor (var kgfixQ of kgfixP.values()) kgfixE += kgfixQ;`,
  "a loop over entries() with a destructured head": (p) =>
    `var kgfixP = ${listOf(p)};\nvar kgfixE = '';\nfor (var [kgfixI, kgfixQ] of kgfixP.entries()) kgfixE += kgfixQ;`,
  "a while loop that shifts a copy": (p) =>
    `var kgfixP = ${listOf(p)};\nvar kgfixC = kgfixP.slice();\nvar kgfixE = '';\nwhile (kgfixC.length > 0) kgfixE += kgfixC.shift();`,
  "a while loop that pops a reversed copy": (p) =>
    `var kgfixP = ${listOf([...p].reverse())};\nvar kgfixC = kgfixP.slice();\nvar kgfixE = '';\nwhile (kgfixC.length > 0) kgfixE += kgfixC.pop();`,
  "the sum concat the element, in a loop": (p) => `var kgfixP = ${listOf(p)};\nvar kgfixE = '';\nfor (var kgfixQ of kgfixP) kgfixE = kgfixE.concat(kgfixQ);`,
  "an array of the sum and the element joined, in a loop": (p) =>
    `var kgfixP = ${listOf(p)};\nvar kgfixE = '';\nfor (var kgfixQ of kgfixP) kgfixE = [kgfixE, kgfixQ].join('');`,
  "a template of the sum and the element, in a loop": (p) =>
    `var kgfixP = ${listOf(p)};\nvar kgfixE = '';\nfor (var kgfixQ of kgfixP) kgfixE = \`\${kgfixE}\${kgfixQ}\`;`,
  "an own object's keys, by forEach": (p) =>
    `var kgfixO = { ${p.map((x, i) => (x.startsWith("'") ? `${x}: ${i}` : `[${x}]: ${i}`)).join(", ")} };\nvar kgfixE = '';\nObject.keys(kgfixO).forEach(function (kgfixK) {\n  kgfixE += kgfixK;\n});`,
  "an own object's values, by forEach": (p) =>
    `var kgfixO = { ${p.map((x, i) => `kgfixK${i}: ${x}`).join(", ")} };\nvar kgfixE = '';\nObject.values(kgfixO).forEach(function (kgfixV) {\n  kgfixE += kgfixV;\n});`,
  concat: (p) => `var kgfixE = ${p[0]}.concat(${p.slice(1).join(", ")});`,
  "a list's join": (p) => `var kgfixP = ${listOf(p)};\nvar kgfixE = kgfixP.join('');`,
  "a forEach callback's sum": (p) => `var kgfixP = ${listOf(p)};\nvar kgfixE = '';\nkgfixP.forEach(function (kgfixQ) {\n  kgfixE += kgfixQ;\n});`,
  "a some callback's sum": (p) => `var kgfixP = ${listOf(p)};\nvar kgfixE = '';\nkgfixP.some(function (kgfixQ) {\n  kgfixE += kgfixQ;\n  return false;\n});`,
  reduce: (p) => `var kgfixP = ${listOf(p)};\nvar kgfixE = kgfixP.reduce(function (kgfixA, kgfixQ) {\n  return kgfixA + kgfixQ;\n}, '');`,
  reduceRight: (p) =>
    `var kgfixP = ${listOf([...p].reverse())};\nvar kgfixE = kgfixP.reduceRight(function (kgfixA, kgfixQ) {\n  return kgfixA + kgfixQ;\n}, '');`,
  "a map, then a join": (p) => `var kgfixP = ${listOf(p)};\nvar kgfixE = kgfixP.map(function (kgfixQ) {\n  return kgfixQ;\n}).join('');`,
  "a flatMap, then a join": (p) => `var kgfixP = ${listOf(p)};\nvar kgfixE = kgfixP.flatMap(function (kgfixQ) {\n  return [kgfixQ];\n}).join('');`,
  "an Array.from copy, joined": (p) => `var kgfixP = ${listOf(p)};\nvar kgfixE = Array.from(kgfixP).join('');`,
  "a spread copy, joined": (p) => `var kgfixP = ${listOf(p)};\nvar kgfixE = [...kgfixP].join('');`,
  "String of a join": (p) => `var kgfixP = ${listOf(p)};\nvar kgfixE = String(kgfixP.join(''));`,
  "a list pushed into, then joined": (p) => `var kgfixP = [];\n${p.map((x) => `kgfixP.push(${x});`).join("\n")}\nvar kgfixE = kgfixP.join('');`,
  "a list built by unshift, then joined": (p) =>
    `var kgfixP = [];\n${[...p]
      .reverse()
      .map((x) => `kgfixP.unshift(${x});`)
      .join("\n")}\nvar kgfixE = kgfixP.join('');`,
  "a list's elements written by index, then joined": (p) =>
    `var kgfixP = [];\n${p.map((x, i) => `kgfixP[${i}] = ${x};`).join("\n")}\nvar kgfixE = kgfixP.join('');`,
  "Array.of's list, joined": (p) => `var kgfixE = Array.of(${p.join(", ")}).join('');`,
  "a literal split, then joined": (p) => `var kgfixE = (${csvOf(p)}).split(',').join('');`,
  "a literal split by a template, then joined": (p) => `var kgfixE = (${csvOf(p)}).split(\`,\`).join('');`,
  "a literal split by a variable's separator, then joined": (p) => `var kgfixS = ',';\nvar kgfixE = (${csvOf(p)}).split(kgfixS).join('');`,
  "a list chosen by a run-time test, then joined": (p) => `var kgfixP = A4S.params.kgfix_k ? ${listOf(p)} : [];\nvar kgfixE = kgfixP.join('');`,
  "a Set of the parts, iterated": (p) => `var kgfixE = '';\nfor (var kgfixQ of new Set(${listOf(p)})) kgfixE += kgfixQ;`,
  "a list mapped by String, then joined": (p) => `var kgfixE = ${listOf(p)}.map(String).join('');`,
  "an own object's entries mapped with a destructured parameter, then joined": (p) =>
    `var kgfixO = { ${p.map((x, i) => `kgfixK${i}: ${x}`).join(", ")} };\nvar kgfixE = Object.entries(kgfixO).map(function ([kgfixK, kgfixV]) {\n  return kgfixV;\n}).join('');`,
  "lists of one part mapped by an arrow with a destructured parameter, then joined": (p) =>
    `var kgfixE = ${listOf(p.map((x) => `[${x}]`))}.map(([kgfixV]) => kgfixV).join('');`,
  "a literal split, its parts summed in a loop": (p) =>
    `var kgfixP = (${csvOf(p)}).split(',');\nvar kgfixE = '';\nfor (var kgfixQ of kgfixP) kgfixE += kgfixQ;`,
  "a literal split into more parts than the reader keeps in order, summed": (p) =>
    `var kgfixP = (${csvOf([FILLER, ...p])}).split(',');\nvar kgfixE = '';\nkgfixP.forEach(function (kgfixQ) {\n  kgfixE += kgfixQ;\n});`,
  "an own object's entries, by a destructured for…of head": (p) =>
    `var kgfixO = { ${p.map((x, i) => `kgfixK${i}: ${x}`).join(", ")} };\nvar kgfixE = '';\nfor (var [kgfixK, kgfixV] of Object.entries(kgfixO)) kgfixE += kgfixV;`,
  "a reduce with no start": (p) => `var kgfixP = ${listOf(p)};\nvar kgfixE = kgfixP.reduce(function (kgfixA, kgfixQ) {\n  return kgfixA.concat(kgfixQ);\n});`,
  "an index loop": (p) => `var kgfixP = ${listOf(p)};\nvar kgfixE = '';\nfor (var kgfixI = 0; kgfixI < kgfixP.length; kgfixI++) kgfixE += kgfixP[kgfixI];`,
  "at() in an index loop": (p) =>
    `var kgfixP = ${listOf(p)};\nvar kgfixE = '';\nfor (var kgfixI = 0; kgfixI < kgfixP.length; kgfixI++) kgfixE += kgfixP.at(kgfixI);`,
  "halves grown by +=": (p) =>
    `var kgfixE = ${p[0]};\n${p
      .slice(1)
      .map((x) => `kgfixE += ${x};`)
      .join("\n")}`,
  "a variable written, then set to itself plus a part": (p) =>
    `var kgfixE = ${p[0]};\n${p
      .slice(1)
      .map((x) => `kgfixE = kgfixE + ${x};`)
      .join("\n")}`,
};
for (const [form, build] of Object.entries(READER_FORMS)) {
  for (const [what, parts] of Object.entries(READER_PARTS)) {
    const script = build(parts) + READER_TAILS[what];
    test(`the one reader of the script's own literals reads ${form}: ${what} so built, kept in a container, is never-blocked on both paths`, () => {
      assertRefused(script, { never: true });
      assertRefused(RHINO_LINE + script, { never: true });
    });
  }
  const guard = build(READER_GUARD) + READER_TAILS["base64 parts of a switch method's name, decoded"];
  test(`the one reader reads ${form} with a run-time read among the parts: its decoding is the straddle's X on the walk, and the scan refuses it`, () => {
    assertRefused(guard, { never: false });
    assert.equal(judge(RHINO_LINE + guard).decision, "block", guard);
  });
}
// Review round 6, finding 2: a listed table's and a switch method's name grown by `+=`, as the never list's own table
// reader reads a table argument, in a script of the class: never-blocked under every flag, `--allow EXEC-UNMODELED` too.
const GROWN = [
  ["a listed table's name grown by +=", "kgfixCount = 0;\nvar kgfixT = 'sys_au';\nkgfixT += 'dit';\ngs.info(kgfixT);", "NEVER-EVIDENCE"],
  ["a switch method's name grown by +=", "kgfixCount = 0;\nvar kgfixM = 'setCurrent';\nkgfixM += 'ApplicationId';\ngs.info(kgfixM);", "WRITE-UPDATESET-SWITCH"],
];
for (const [name, script, rule] of GROWN) {
  test(`a script of the class whose text spells ${name}, beside another form, is never-blocked on both paths under every flag`, () => {
    for (const text of [script, RHINO_LINE + script]) {
      assertRefused(text, { never: true });
      assert.ok(
        judge(text).findings.some((f) => f.never && f.rule === rule),
        `${rule} not reported\n${text}`,
      );
    }
  });
}

// Review round 6: a split's parts are each branch's of a choice (a run's parameter or a literal), not a join of
// them, so a list split from either and kept in a container keeps its verdict (FRAME-READ-STRICT's listed reads).
test("a list split from a run's parameter or a literal, kept in a container, is no container form, on both paths", () => {
  const script = "var kgfixW = (A4S.params.kgfix_fields || 'number').split(',');\nkgfixLib.run({ m: kgfixW }, gs);";
  for (const text of [script, RHINO_LINE + script])
    assert.deepEqual(
      judge(text)
        .findings.filter((f) => f.rule === RULE || f.never)
        .map((f) => f.rule),
      [],
      text,
    );
});

// Review round 6: the one reader's readers of lists, objects, a list's shape and a decoding keep the text reader's
// bound or need none (a list's shape is read by a worklist; a decoding, a graph's bits and its texts by a stack), so a
// chain of thousands of them completes the walk; past the bound a value is unread (fail closed): never-blocked.
const CHAINS = {
  "list copies, joined into a container": (n) =>
    `var kgfixL0 = ['a'];\n${Array.from({ length: n }, (_, i) => `var kgfixL${i + 1} = kgfixL${i}.slice();`).join("\n")}\nkgfixLib.run({ m: kgfixL${n}.join('') }, gs);`,
  "object spreads, a value joined into a container": (n) =>
    `var kgfixO0 = { a: 'b' };\n${Array.from({ length: n }, (_, i) => `var kgfixO${i + 1} = { ...kgfixO${i} };`).join("\n")}\nkgfixLib.run({ m: kgfixO${n}.a + 'x' }, gs);`,
  "loop sums, each the one before concat an element": (n) =>
    `var kgfixP = ['a', 'b'];\nvar kgfixE0 = '';\n${Array.from({ length: n }, (_, i) => `var kgfixE${i + 1} = '';\nfor (var kgfixQ${i} of kgfixP) kgfixE${i + 1} = kgfixE${i}.concat(kgfixQ${i});`).join("\n")}\nkgfixLib.run({ m: kgfixE${n} }, gs);`,
  "choices joined in order, then decoded": (n) =>
    `kgfixCount = 0;\nvar kgfixV0 = 'a';\n${Array.from({ length: n }, (_, i) => `var kgfixV${i + 1} = kgfixK ? kgfixV${i} : 'b';\nkgfixLib.log(kgfixV${i + 1} + 'x');`).join("\n")}\nvar kgfixW = gs.base64Decode(kgfixV${n}) + 'y';`,
};
for (const [what, make] of Object.entries(CHAINS)) {
  test(`a chain of ${what}, thousands long, completes the walk and is never-blocked past the reader's bound`, () => {
    const script = make(4_000);
    const plain = judge(script);
    assert.deepEqual(
      plain.findings.filter((f) => f.rule === "ANALYZER-INTERNAL").map((f) => f.message),
      [],
    );
    assert.ok(plain.findings.some((f) => f.rule === RULE) && plain.findings.some((f) => f.never));
    assert.equal(judge(script, { write: true, force: true, allow: [RULE], reason: "approved write" }).decision, "block");
  });
}

// Review round 6: the scan's one reader keeps bounds (the literals a read collects, the names it reads inside one
// another, its steps); a read that reaches one is unread (fail closed), as the walk's reader reads a value past its own.
// Inside them the same script keeps its verdict.
const SCAN_BOUNDS = [
  [
    "literals summed in a loop, kept in a container",
    (n) =>
      `var kgfixP = [${Array.from({ length: n }, (_, i) => `'a${i}'`).join(", ")}];\nvar kgfixE = '';\nfor (var kgfixQ of kgfixP) kgfixE += kgfixQ;\nkgfixLib.run({ m: kgfixE }, gs);`,
    [1_000, 1_100],
  ],
  [
    "lists, each the one before concat a literal, joined into a container",
    (n) =>
      `var kgfixL0 = ['a'];\n${Array.from({ length: n }, (_, i) => `var kgfixL${i + 1} = kgfixL${i}.concat(['b${i}']);`).join("\n")}\nkgfixLib.run({ m: kgfixL${n}.join('') }, gs);`,
    [10, 20],
  ],
];
for (const [what, make, [inside, past]] of SCAN_BOUNDS) {
  test(`on the scan, ${past} ${what} reach the one reader's bound and are unread: never-blocked; ${inside} keep their verdict`, () => {
    assertRefused(RHINO_LINE + make(past), { never: true });
    for (const text of [RHINO_LINE + make(inside), make(inside), make(past)])
      assert.deepEqual(
        judge(text)
          .findings.filter((f) => f.rule === RULE || f.never)
          .map((f) => f.rule),
        [],
        text.slice(0, 80),
      );
  });
}

// Review round 7 (FIX-154's review, the lead's row): a record's method taken by destructuring under a computed key,
// then called, is a destructuring pattern of what is not the script's own data, on both paths, wherever a pattern
// stands: a declaration (`var`, `let`, `const`, a later declarator), an assignment, a parameter's default, an arrow's,
// a default inside another pattern. `--write --force` sends none of them; a key that can spell a never-list method
// is never-blocked; a literal key of a read method keeps its verdict (X, the round's form, as before this row).
const COMPUTED_KEY = {
  "a var declaration": "var kgfixK = 'deleteMultiple';\nvar { [kgfixK]: kgfixD } = new GlideRecord('x_kg_task');\nkgfixD();",
  "a let declaration": "let kgfixK = 'deleteMultiple';\nlet { [kgfixK]: kgfixD } = new GlideRecord('x_kg_task');\nkgfixD();",
  "a const declaration": "const kgfixK = 'deleteMultiple';\nconst { [kgfixK]: kgfixD } = new GlideRecord('x_kg_task');\nkgfixD();",
  "a later declarator": "var kgfixK = 'deleteMultiple',\n  { [kgfixK]: kgfixD } = new GlideRecord('x_kg_task');\nkgfixD();",
  "an assignment": "var kgfixD;\nvar kgfixK = 'deleteMultiple';\n({ [kgfixK]: kgfixD } = new GlideRecord('x_kg_task'));\nkgfixD();",
  "a parameter's default": "var kgfixK = 'deleteMultiple';\nfunction kgfixF({ [kgfixK]: kgfixD } = new GlideRecord('x_kg_task')) {\n  kgfixD();\n}\nkgfixF();",
  "an arrow's parameter default": "var kgfixK = 'deleteMultiple';\nvar kgfixF = ({ [kgfixK]: kgfixD } = new GlideRecord('x_kg_task')) => kgfixD();\nkgfixF();",
  "a default inside another pattern": "var kgfixK = 'deleteMultiple';\nvar { kgfixA: { [kgfixK]: kgfixD } = new GlideRecord('x_kg_task') } = {};\nkgfixD();",
};
// On the walk the call is a write the analyzer cannot tie to a table the run's parameters name, which FIX-159 refuses
// whatever the allow ("held"); on the scan it is X, which only the user's `--allow EXEC-UNMODELED` lifts. A parameter's
// default whose key the function reads from outside is held on both: META-WRAPPER-INTERNAL, which no flag lowers.
const COMPUTED_KEY_SCAN_HELD = new Set(["a parameter's default"]);
for (const [where, script] of Object.entries(COMPUTED_KEY)) {
  test(`a record's method taken under a computed key in ${where}, then called, is refused on both paths, and --write --force sends nothing`, () => {
    assertRefused(script, { never: "held" });
    assertRefused(RHINO_LINE + script, { never: COMPUTED_KEY_SCAN_HELD.has(where) ? "held" : false });
    for (const text of [script, RHINO_LINE + script]) {
      assert.equal(judge(text, { write: true, force: true, reason: "approved write" }).decision, "block", text);
    }
  });
}
test("a record's method taken under a computed key that can spell a never-list method is never-blocked on both paths", () => {
  for (const key of ["'setCurrent' + 'ApplicationId'", "['setCurrent', null, 'ApplicationId'].join('')"]) {
    const script = `var kgfixK = ${key};\nvar { [kgfixK]: kgfixD } = new GlideRecord('x_kg_task');\nkgfixD();`;
    for (const text of [script, RHINO_LINE + script]) {
      assertRefused(text, { never: true });
      assert.ok(
        judge(text).findings.some((f) => f.never && f.rule === "WRITE-UPDATESET-SWITCH"),
        text,
      );
    }
  }
});
test("a record's read method taken under a literal key keeps its verdict on both paths: X, the destructuring's, not never-blocked", () => {
  const script = "var { ['getValue']: kgfixD } = new GlideRecord('x_kg_task');\nkgfixD('number');";
  for (const text of [script, RHINO_LINE + script]) assertRefused(text, { never: false });
});

// Review round 7, the lead's ruling (A) (round 8): the one reader folds the language's text methods exactly on the
// script's own text it knows (a part, a trim, a pad, a repeat, a replacement by a text or a pattern it runs, a
// normalization, `String.raw`, a change of case, a match, a method run by `.call` or `.apply`), reads the script's own
// functions' returns (a declaration's, an IIFE's, an object's method, a generator's yields, a parameter's default,
// each call's argument), a `Map`, `Array(…)` and `new Array(…)`; any other part of the script's own text it cannot
// spell is any text, and a number spells digits only. Each row builds a switch method's name, and the base64 of one
// decoded, of the script's literals in its form, kept in a container handed with gs to code the analyzer does not see:
// never-blocked on both paths (the scan reads no class: Rhino has none).
const SWITCH_NAME = "setCurrentApplicationId";
const SWITCH_BASE64 = "c2V0Q3VycmVudEFwcGxpY2F0aW9uSWQ=";
const patternOf = (t) => t.replace(/[.*+?^${}()|[\]\\/=]/g, (c) => `\\${c}`);
const OWN_TEXT_FORMS = {
  "a slice": (t) => `var kgfixE = 'x${t}x'.slice(1, -1);`,
  "a substring": (t) => `var kgfixE = 'x${t}x'.substring(1, ${t.length + 1});`,
  "a substring by a length": (t) => `var kgfixS = 'x${t}x';\nvar kgfixE = kgfixS.substring(1, kgfixS.length - 1);`,
  substr: (t) => `var kgfixE = 'x${t}x'.substr(1, ${t.length});`,
  "a trim": (t) => `var kgfixE = '  ${t}  '.trim();`,
  "a pad": (t) => `var kgfixE = '${t.slice(1)}'.padStart(${t.length}, '${t[0]}');`,
  "a replacement by a text": (t) => `var kgfixE = '${t.slice(0, 5)}X${t.slice(5)}'.replace('X', '');`,
  replaceAll: (t) => `var kgfixE = '${t.slice(0, 5)}X${t.slice(5, 9)}X${t.slice(9)}'.replaceAll('X', '');`,
  "a replacement by a pattern": (t) => `var kgfixE = '${t.slice(0, 5)}XX${t.slice(5)}'.replace(/X+/g, '');`,
  "a replacement by a pattern the reader does not run": (t) => `var kgfixE = '${t.slice(0, 5)}XY${t.slice(5)}'.replace(/(X|Y)+/g, '');`,
  "a replacement by a function": (t) => `var kgfixE = '${t.slice(0, 5)}X${t.slice(5)}'.replace('X', function () {\n  return '';\n});`,
  "a normalization": (t) => `var kgfixE = '${t}'.normalize();`,
  "String.raw with a substitution": (t) => "var kgfixE = String.raw`" + t.slice(0, 5) + "${'" + t.slice(5) + "'}`;",
  "a text object": (t) => `var kgfixE = String(new String('${t}'));`,
  "a charAt join": (t) => `var kgfixS = '${t}';\nvar kgfixE = '';\nfor (var kgfixI = 0; kgfixI < kgfixS.length; kgfixI++) kgfixE += kgfixS.charAt(kgfixI);`,
  "a pattern's exec": (t) => `var kgfixE = /${patternOf(t)}/.exec('x${t}x')[0];`,
  "a match": (t) => `var kgfixE = 'x${t}x'.match(/${patternOf(t.slice(0, 4))}\\w+/)[0];`,
  "a text spread into characters": (t) => `var kgfixE = [...'${t}'].join('');`,
  "an Object.assign copy": (t) => `var kgfixO = Object.assign({}, { m: '${t.slice(0, 5)}' + '${t.slice(5)}' });\nvar kgfixE = kgfixO.m;`,
  "an encoding decoded": (t) => `var kgfixE = decodeURIComponent(encodeURIComponent('${t}'));`,
  "a nested list flattened": (t) => `var kgfixE = [['${t.slice(0, 5)}', ['${t.slice(5)}']]].flat(2).join('');`,
  "new Array": (t) => `var kgfixE = new Array('${t.slice(0, 5)}', '${t.slice(5)}').join('');`,
  "Array()": (t) => `var kgfixE = Array('${t.slice(0, 5)}', '${t.slice(5)}').join('');`,
  "a list filled": (t) => `var kgfixE = Array(1).fill('${t}').join('');`,
  "a Map's values": (t) => `var kgfixM = new Map([['a', '${t.slice(0, 5)}'], ['b', '${t.slice(5)}']]);\nvar kgfixE = [...kgfixM.values()].join('');`,
  "a Map's get": (t) => `var kgfixM = new Map([['a', '${t.slice(0, 5)}'], ['b', '${t.slice(5)}']]);\nvar kgfixE = kgfixM.get('a') + kgfixM.get('b');`,
  "a Map filled by set": (t) =>
    `var kgfixM = new Map();\nkgfixM.set('a', '${t.slice(0, 5)}');\nkgfixM.set('b', '${t.slice(5)}');\nvar kgfixE = kgfixM.get('a') + kgfixM.get('b');`,
  "a join by .call": (t) => `var kgfixE = Array.prototype.join.call(['${t.slice(0, 5)}', '${t.slice(5)}'], '');`,
  "a concat by .apply": (t) => `var kgfixE = ''.concat.apply('', ['${t.slice(0, 5)}', '${t.slice(5)}']);`,
  "a slice by .call": (t) => `var kgfixE = String.prototype.slice.call('x${t}x', 1, -1);`,
  "the script's own function": (t) => `function kgfixF() {\n  return '${t.slice(0, 5)}' + '${t.slice(5)}';\n}\nvar kgfixE = kgfixF();`,
  "an own function's default": (t) => `function kgfixF(kgfixP = '${t.slice(0, 5)}' + '${t.slice(5)}') {\n  return kgfixP;\n}\nvar kgfixE = kgfixF();`,
  "an own function's parameter": (t) => `function kgfixF(kgfixP) {\n  return kgfixP + '${t.slice(5)}';\n}\nvar kgfixE = kgfixF('${t.slice(0, 5)}');`,
  "a closure's variable": (t) => `var kgfixA = '${t.slice(0, 5)}';\nfunction kgfixF() {\n  return kgfixA + '${t.slice(5)}';\n}\nvar kgfixE = kgfixF();`,
  "an IIFE": (t) => `var kgfixE = (function () {\n  return '${t.slice(0, 5)}' + '${t.slice(5)}';\n})();`,
  "an arrow IIFE": (t) => `var kgfixE = (() => '${t.slice(0, 5)}' + '${t.slice(5)}')();`,
  "an object's method": (t) => `var kgfixO = {\n  f: function () {\n    return '${t.slice(0, 5)}' + '${t.slice(5)}';\n  },\n};\nvar kgfixE = kgfixO.f();`,
  "an object's method written later": (t) =>
    `var kgfixO = {\n  f: function () {\n    return 'x';\n  },\n};\nkgfixO.f = function () {\n  return '${t.slice(0, 5)}' + '${t.slice(5)}';\n};\nvar kgfixE = kgfixO.f();`,
  "a generator's yields": (t) => `function* kgfixG() {\n  yield '${t.slice(0, 5)}';\n  yield '${t.slice(5)}';\n}\nvar kgfixE = [...kgfixG()].join('');`,
  "a recursion": (t) =>
    `var kgfixP = ['${t.slice(0, 5)}', '${t.slice(5)}'];\nfunction kgfixF(kgfixI) {\n  return kgfixI < kgfixP.length ? kgfixP[kgfixI] + kgfixF(kgfixI + 1) : '';\n}\nvar kgfixE = kgfixF(0);`,
  "map(String) of a variable's list": (t) => `var kgfixP = ['${t.slice(0, 5)}', '${t.slice(5)}'];\nvar kgfixE = kgfixP.map(String).join('');`,
  "filter(Boolean) of a variable's list": (t) => `var kgfixP = ['${t.slice(0, 5)}', '${t.slice(5)}'];\nvar kgfixE = kgfixP.filter(Boolean).join('');`,
  "a variable's list given to forEach(gs.info)": (t) =>
    `var kgfixP = ['${t.slice(0, 5)}', '${t.slice(5)}'];\nkgfixP.forEach(gs.info);\nvar kgfixE = kgfixP.join('');`,
  "splice's removed items": (t) => `var kgfixP = ['${t.slice(0, 5)}', '${t.slice(5)}', 'x'];\nvar kgfixE = kgfixP.splice(0, 2).join('');`,
  "an object's conversion method": (t) =>
    `var kgfixO = {\n  toString: function () {\n    return '${t.slice(0, 5)}' + '${t.slice(5)}';\n  },\n};\nvar kgfixE = '' + kgfixO;`,
  "a class's conversion method": (t) =>
    `class KgfixC {\n  toString() {\n    return '${t.slice(0, 5)}' + '${t.slice(5)}';\n  }\n}\nvar kgfixE = String(new KgfixC());`,
  "a name inside with, the variable outside": (t) => `var kgfixA = '${t.slice(0, 5)}';\nvar kgfixE;\nwith ({}) {\n  kgfixE = kgfixA + '${t.slice(5)}';\n}`,
};
const OWN_TEXT_USES = [
  ["a switch method's name", SWITCH_NAME, "\nkgfixLib.run({ m: kgfixE }, gs);"],
  ["the base64 of one, decoded", SWITCH_BASE64, "\nkgfixLib.run({ m: gs.base64Decode(kgfixE) }, gs);"],
];
/**
 * Never-blocked as assertRefused's `never: true` reads it, or, on the scan, by the never list's own reading of a name
 * the script writes whole (main's text scan, which needs no form): refused under every flag set on both profiles.
 */
function assertNeverRefused(script) {
  if (judge(script).findings.some((f) => f.rule === RULE)) return assertRefused(script, { never: true });
  assert.ok(
    judge(script).findings.some((f) => f.never),
    `never-blocked: none\n${script}`,
  );
  const allow = [...new Set(judge(script).findings.map((f) => f.rule))].filter((rule) => tierOf(rule) === "X" && !NEVER_RULES.has(rule));
  for (const context of [{ protected: false }, { protected: true }])
    assert.equal(
      judge(script, { write: true, force: true, allow, allowHeavy: true, allowProtected: true, reason: "approved" }, context).decision,
      "block",
      script,
    );
}
for (const [form, build] of Object.entries(OWN_TEXT_FORMS)) {
  const walkOnly = form === "a class's conversion method";
  for (const [what, text, tail] of OWN_TEXT_USES) {
    const script = build(text) + tail;
    test(`ruling (A): the one reader reads ${form}; ${what} so built, kept in a container, is never-blocked on ${walkOnly ? "the walk" : "both paths"}`, () => {
      assertRefused(script, { never: true });
      if (!walkOnly) assertNeverRefused(RHINO_LINE + script);
    });
  }
}
// Ruling (A)'s accepted false block: a number in a base over ten the reader cannot fold (a counter's) is the script's
// own text it cannot spell, any text: kept in a container, it is never-blocked. A number in a container, or joined
// with a letter of a switch method's stem, spells digits only: no form.
test("ruling (A): a counter in base 36 kept in a container is any text, never-blocked; a number joined with a stem's letters is none", () => {
  // The two own counters stay never-blocked on both paths (the lead's ruling on round 8): the reader cannot bound
  // the script's own counter, and in base 36 its text may be any letters.
  for (const script of [
    "var kgfixI = 0;\nkgfixI++;\nkgfixLib.run({ s: kgfixI.toString(36) }, gs);",
    "var kgfixO = {};\nfor (var kgfixI = 0; kgfixI < 3; kgfixI++) kgfixO[(kgfixI * 7).toString(36)] = kgfixI;\ngs.info(JSON.stringify(kgfixO));",
  ]) {
    assertNeverRefused(script);
    assertNeverRefused(RHINO_LINE + script);
  }
  for (const script of [
    "var kgfixI = 0;\nkgfixI++;\nkgfixLib.run({ s: kgfixI + 'tion', n: kgfixI }, gs);",
    "var kgfixL = ['a'];\nkgfixLib.run({ s: kgfixL.length + 'number' }, gs);",
  ])
    assert.ok(!judge(script).findings.some((f) => f.rule === RULE || f.never), script);
  // The scan's join reader (main's) reads a number a variable holds as unknown: there a counter joined with a stem's
  // last letters is the straddle's X; a list's length is digits.
  const scanned = RHINO_LINE + "var kgfixL = ['a'];\nkgfixLib.run({ s: kgfixL.length + 'number' }, gs);";
  assert.ok(!judge(scanned).findings.some((f) => f.rule === RULE || f.never), scanned);
});
// Round 8: in the container form a number spells its digits only (the lead's ruling (A)): `NaN`'s, `Infinity`'s and an
// exponent's letters complete no switch method's name beside a value read at run time or a short character code, and a
// base up to 30 holds no letter of one. A capped result's keys (test/cli/output.test.js) make no form, on both paths.
test("ruling (A): a number spells digits only in the container form, beside a run-time value or a character code, and in base 16", () => {
  for (const script of [
    "var kgfixI = 0;\nkgfixI++;\nkgfixLib.run({ s: kgfixI.toString(16) }, gs);",
    "var gr = new GlideRecord('x_kg_task');\ngr.query();\nvar kgfixI = 0;\nkgfixI++;\nkgfixLib.run({ s: gr.getValue('name') + kgfixI }, gs);",
    "var kgfixO = {}, kgfixI;\nfor (kgfixI = 0; kgfixI < 40; kgfixI++) kgfixO[new Array(50001).join(String.fromCharCode(97 + (kgfixI % 26))) + kgfixI] = { a: 1 };\nreturn kgfixO;",
  ])
    for (const text of [script, RHINO_LINE + script]) assert.ok(!judge(text).findings.some((f) => f.rule === RULE || f.never), text);
});
// Round 8: a text method the reader cannot fold makes no character its inputs do not hold (a part, a pad, a
// replacement by a text): the reader reads any text of those characters, so a word's part kept in a container makes
// no form where its characters spell no switch method's name, on both paths.
test("a text method the reader cannot fold is any text of its inputs' characters: an ordinary word's part makes no form", () => {
  for (const script of [
    "var kgfixT = 'description';\nvar kgfixN = kgfixT.length - kgfixLib.cut();\nkgfixLib.run({ s: kgfixT.substring(0, kgfixN) }, gs);",
    "var kgfixT = 'a-b-c';\nkgfixLib.run({ s: kgfixT.replace(/-+/g, '_') }, gs);",
    "var kgfixT = 'a b  c';\nkgfixLib.run({ s: kgfixT.split(/\\s+/) }, gs);",
  ])
    for (const text of [script, RHINO_LINE + script]) assert.ok(!judge(text).findings.some((f) => f.rule === RULE || f.never), text);
});

// Review round 7, blocker 1 (round 8): a list's join and its text read an element that is or may be `null` or
// `undefined` as no text, as the language does (a `+` join and a template read its name). A switch method's name
// joined around one, kept in a container, is never-blocked with no flag, on both paths; a listed table so built, in a
// script of the class, is never-blocked under --allow EXEC-UNMODELED; the text `'null'` keeps its letters (the walk:
// the scan reads a list's literals in any order).
const NULL_FORMS = {
  "a null": (a, b) => `var kgfixE = ['${a}', null, '${b}'].join('');`,
  undefined: (a, b) => `var kgfixE = ['${a}', undefined, '${b}'].join('');`,
  "void 0": (a, b) => `var kgfixE = ['${a}', void 0, '${b}'].join('');`,
  "a variable that holds null": (a, b) => `var kgfixN = null;\nvar kgfixE = ['${a}', kgfixN, '${b}'].join('');`,
  "a variable declared and never written": (a, b) => `var kgfixN;\nvar kgfixE = ['${a}', kgfixN, '${b}'].join('');`,
  "a variable that may hold null": (a, b) => `var kgfixN = A4S.params.kgfix_k ? 'x' : null;\nvar kgfixE = ['${a}', kgfixN, '${b}'].join('');`,
  "an own object's member it lacks": (a, b) => `var kgfixO = {};\nvar kgfixE = ['${a}', kgfixO.kgfixX, '${b}'].join('');`,
  "an element past the list's end": (a, b) => `var kgfixL = [];\nvar kgfixE = ['${a}', kgfixL[3], '${b}'].join('');`,
  "find with no match": (a, b) => `var kgfixE = ['${a}', ['x'].find(function (kgfixQ) {\n  return kgfixQ === 'y';\n}), '${b}'].join('');`,
  "Array.of with a null": (a, b) => `var kgfixE = Array.of('${a}', null, '${b}').join('');`,
  "a list's text, split and joined": (a, b) => `var kgfixE = ['${a}', null, '${b}'].toString().split(',').join('');`,
  "a function that returns nothing": (a, b) => `function kgfixF() {}\nvar kgfixE = ['${a}', kgfixF(), '${b}'].join('');`,
};
for (const [form, build] of Object.entries(NULL_FORMS)) {
  const script = `${build("setCurrent", "ApplicationId")}\nkgfixLib.run({ m: kgfixE }, gs);`;
  test(`blocker 1: a list's join reads ${form} as no text: a switch method's name joined around it is never-blocked with no flag, on both paths`, () => {
    for (const text of [script, RHINO_LINE + script]) {
      assert.equal(judge(text).decision, "block", text);
      assertRefused(text, { never: true });
    }
  });
}
test("blocker 1: a listed table joined around a null, in a script of the class, is never-blocked under --allow EXEC-UNMODELED, on both paths", () => {
  const script = "kgfixCount = 0;\nvar kgfixT = ['sys_au', null, 'dit'].join('');\ngs.info(kgfixT);";
  for (const text of [script, RHINO_LINE + script]) {
    assertRefused(text, { never: true });
    assert.equal(judge(text, { write: true, force: true, allow: [RULE], reason: "approved write" }).decision, "block", text);
    assert.ok(
      judge(text).findings.some((f) => f.never && f.rule === "NEVER-EVIDENCE"),
      text,
    );
  }
});
test("blocker 1: the text 'null' in a list, or a null in a + join, keeps its letters: no container form", () => {
  for (const script of [
    "var kgfixE = ['setCurrent', 'null', 'ApplicationId'].join('');\nkgfixLib.run({ m: kgfixE }, gs);",
    "var kgfixE = 'setCurrent' + null + 'ApplicationId';\nkgfixLib.run({ m: kgfixE }, gs);",
  ])
    assert.ok(!judge(script).findings.some((f) => f.rule === RULE || f.never), script);
});

// Review round 7, the lead's ruling on the straddle (round 8): only the script's own text makes the never-blocked
// verdict; a value read at run time is no text of it. A run-time value followed by a literal that may complete a
// switch method's stem ("t…", "n…"), in each form (a `+` in an object or an array, a loop's sum, a map's join, an
// object's value, `reduce`, a member written), is the container form: X, which the user's allow lifts, not
// never-blocked; the same with the script's own text in its place is never-blocked; a run-time value grown by `+=` in
// a script of the class is X, its own twin never-blocked. On both paths.
const RUNTIME_HEAD = "A4S.params.kgfix_x";
// Each form with the script's own head that its literal completes a switch method's stem after.
const STRADDLE_HEADS = { "+ in an array": "'setCurrentUpdateSe'", "an object's value": "'setCurrentApplicatio'" };
const STRADDLE = {
  "+ in an object": (head) => `kgfixLib.run({ m: ${head} + 'tion' }, gs);`,
  "+ in an array": (head) => `kgfixLib.run([${head} + 'table'], gs);`,
  "a loop's sum": (head) => `var kgfixP = [${head}, 'tion'];\nvar kgfixE = '';\nfor (var kgfixQ of kgfixP) kgfixE += kgfixQ;\nkgfixLib.run({ m: kgfixE }, gs);`,
  "a map, then a join": (head) => `var kgfixE = [${head}, 'tion'].map(function (kgfixQ) {\n  return kgfixQ;\n}).join('');\nkgfixLib.run({ m: kgfixE }, gs);`,
  "an object's value": (head) => `var kgfixO = { a: ${head} + 'number' };\nkgfixLib.run(kgfixO, gs);`,
  reduce: (head) => `var kgfixE = [${head}, 'tion'].reduce(function (kgfixA, kgfixQ) {\n  return kgfixA + kgfixQ;\n}, '');\nkgfixLib.run({ m: kgfixE }, gs);`,
  "a member written": (head) => `var kgfixO = {};\nkgfixO.label = ${head} + 'tion';\nkgfixLib.run(kgfixO, gs);`,
  "+= in a script of the class": (head) => `kgfixCount = 0;\nvar kgfixM = ${head};\nkgfixM += 'tion';\ngs.info(kgfixM);`,
};
for (const [form, build] of Object.entries(STRADDLE)) {
  test(`the straddle: a run-time value before a stem's last letters by ${form} is X, unlockable, not never-blocked; its own twin is never-blocked, on both paths`, () => {
    const runtime = build(RUNTIME_HEAD);
    const own = build(STRADDLE_HEADS[form] ?? "'setCurrentApplica'");
    for (const prefix of ["", RHINO_LINE]) {
      assertRefused(prefix + runtime, { never: false });
      assertRefused(prefix + own, { never: true });
    }
  });
}
test("the straddle: a record's method taken under a key a run-time value may complete is not never-blocked, on both paths", () => {
  const script = "var kgfixK = A4S.params.kgfix_m + 'ApplicationId';\nvar { [kgfixK]: kgfixD } = new GlideRecord('x_kg_task');\nkgfixD();";
  for (const text of [script, RHINO_LINE + script]) {
    assertRefused(text, { never: "held" });
    assert.ok(!judge(text).findings.some((f) => f.never), text);
  }
});
// Review round 9, finding 3: a replacement by a callback is what the callback returns, as the character bound reads
// it. The script's own template whose placeholders a record's values fill is then one the reader cannot tell (the
// lead's ruling on the straddle: a join with a run-time part makes no container form by itself), so kept in a container
// (an object handed to a script include, a JSON text logged or in an event) it keeps main's verdict, and before a
// stem's last letters it is the straddle's X; filled from the script's own object, whose values spell a switch method's
// name, it stays never-blocked. On both paths.
const TEMPLATE = "'Incident {number}: {short_description}, assigned to {assigned_to}, updated on {sys_updated_on}'";
const PLACEHOLDER = "/\\{(\\w+)\\}/g";
const TEMPLATE_FILLS = {
  "a function": (value) => `.replace(${PLACEHOLDER}, function (kgfixM, kgfixK) {\n  return ${value};\n})`,
  "an arrow": (value) => `.replace(${PLACEHOLDER}, (kgfixM, kgfixK) => ${value})`,
  "replaceAll and a function": (value) => `.replaceAll(${PLACEHOLDER}, function (kgfixM, kgfixK) {\n  return ${value};\n})`,
};
const TEMPLATE_RECORD = "var gr = new GlideRecord('x_kg_task');\ngr.query();\ngr.next();\n";
for (const [how, fill] of Object.entries(TEMPLATE_FILLS)) {
  test(`a template filled by ${how} with a record's values keeps main's verdict in a container and is the straddle's X before a stem's letters; from the script's own object it is never-blocked, on both paths`, () => {
    for (const value of ["gr.getValue(kgfixK)", "gr.getDisplayValue(kgfixK)"]) {
      const filled = `${TEMPLATE_RECORD}var kgfixT = ${TEMPLATE}${fill(value)};\n`;
      for (const kept of [
        `${filled}new global.KgfixUtil().run({ body: kgfixT }, gs);`,
        `${filled}gs.info(JSON.stringify({ body: kgfixT }));`,
        `${filled}gs.eventQueue('x_kg.note', gr, JSON.stringify([kgfixT]));`,
      ])
        for (const text of [kept, RHINO_LINE + kept]) assert.ok(!judge(text).findings.some((f) => f.rule === RULE || f.never), text);
    }
    const straddle = `${TEMPLATE_RECORD}var kgfixT = '{number}'${fill("gr.getValue(kgfixK)")};\nnew global.KgfixUtil().run({ m: kgfixT + 'tion' }, gs);`;
    for (const text of [straddle, RHINO_LINE + straddle]) {
      assertRefused(text, { never: false });
      assert.ok(!judge(text).findings.some((f) => f.never), text);
    }
    for (const own of [
      `var kgfixV = { number: 'INC0001', short_description: 'setCurrentApplicationId' };\nvar kgfixT = ${TEMPLATE}${fill("kgfixV[kgfixK]")};\nnew global.KgfixUtil().run({ body: kgfixT }, gs);`,
      `var kgfixV = { number: 'setCurrent', short_description: 'ApplicationId' };\nvar kgfixT = '{number}{short_description}'${fill("kgfixV[kgfixK]")};\ngs.info(JSON.stringify({ body: kgfixT }));`,
    ])
      for (const text of [own, RHINO_LINE + own]) assertNeverRefused(text);
  });
}

// Round 8: a value written into the script's own container (a member's, by a filling method, a JSON text's) is kept
// there as a literal's value is: the container form reads it, and a member's name as a key. A record's field written
// is no container of the script's.
const WRITTEN = {
  "a member written": "var kgfixO = {};\nkgfixO.n = 'setCurrent' + 'ApplicationId';\nkgfixLib.run(kgfixO, gs);",
  "an element pushed": "var kgfixL = [];\nkgfixL.push('setCurrent' + 'ApplicationId');\nkgfixLib.run(kgfixL, gs);",
  "a JSON text parsed": 'var kgfixO = JSON.parse(\'{"m":"setCurrentApplicationId"}\');\nkgfixLib.run(kgfixO, gs);',
  "a member named like a switch method written": "var kgfixO = {};\nkgfixO.setCurrentApplicationId = 1;\nkgfixLib.run(kgfixO, gs);",
};
for (const [form, script] of Object.entries(WRITTEN)) {
  test(`a switch method's name kept in the script's own container by ${form} is never-blocked, on both paths`, () => {
    for (const text of [script, RHINO_LINE + script]) assertRefused(text, { never: true });
  });
}
// Round 8: a container the script fills by writes is one where the script hands it on (any use but its own writes, a
// `push`, a filling method as a statement, a `length` read or the top-level `return`), as the walk reads it; the
// decryption of a literal so kept is never-blocked through every way it may leave, and keeps its verdict where the
// container stays (WRITE-UPDATESET-SWITCH's own method named like the switch on an object it keeps), on both paths.
const KEPT_DECRYPTION = "new GlideEncrypter().decrypt('kgfixCipherText')";
const HANDED_ON = {
  "an argument": `var kgfixO = {};\nkgfixO.n = ${KEPT_DECRYPTION};\nkgfixLib.run(kgfixO, gs);`,
  "an alias": `var kgfixL = [];\nkgfixL.push(${KEPT_DECRYPTION});\nvar kgfixP = kgfixL;\nkgfixLib.run(kgfixP, gs);`,
  "its JSON text in an event": `var kgfixO = {};\nkgfixO.n = ${KEPT_DECRYPTION};\ngs.eventQueue('kgfix.evt', null, JSON.stringify(kgfixO));`,
  "a function's return": `function kgfixMake() {\n  var kgfixO = {};\n  kgfixO.n = ${KEPT_DECRYPTION};\n  return kgfixO;\n}\nkgfixLib.run(kgfixMake(), gs);`,
  "a literal that holds it": `var kgfixO = {};\nkgfixO.n = ${KEPT_DECRYPTION};\nkgfixLib.run({ o: kgfixO }, gs);`,
  "a copy": `var kgfixL = [];\nkgfixL.push(${KEPT_DECRYPTION});\nkgfixLib.run(kgfixL.slice(), gs);`,
  "a Map's set": `var kgfixM = new Map();\nkgfixM.set('k', ${KEPT_DECRYPTION});\nkgfixLib.run(kgfixM, gs);`,
  "a variable later given unseen code's object": `var kgfixO = {};\nkgfixO = kgfixLib.store();\nkgfixO.n = ${KEPT_DECRYPTION};`,
};
for (const [how, script] of Object.entries(HANDED_ON)) {
  test(`a decryption written into the script's own container handed on through ${how} is never-blocked, on both paths`, () => {
    for (const text of [script, RHINO_LINE + script]) assertRefused(text, { never: true });
  });
}
test("a decryption written into the script's own container it keeps, or returns at the top level, keeps its verdict, on both paths", () => {
  for (const script of [
    `var kgfixO = {};\nkgfixO.n = ${KEPT_DECRYPTION};\ngs.info('ok');`,
    `var kgfixO = {};\nkgfixO.n = ${KEPT_DECRYPTION};\nreturn kgfixO;`,
    `var kgfixL = [];\nkgfixL.push(${KEPT_DECRYPTION});\ngs.info(kgfixL.length);`,
    `var kgfixM = new Map();\nkgfixM.set('k', ${KEPT_DECRYPTION});\ngs.info('ok');`,
  ])
    for (const text of [script, RHINO_LINE + script]) assert.ok(!judge(text).findings.some((f) => f.rule === RULE || f.never), text);
  // The walk only: the text scan's own never reading takes a name written whole as a call.
  assert.ok(
    !judge("var kgfixCache = {};\nkgfixCache.setCurrentApplicationId = function () {};\ngs.info('ok');").findings.some((f) => f.rule === RULE || f.never),
  );
});
// Round 8: what the language gives where the reader reads it exactly, so that it costs no false block: a JSON copy of
// the script's own data (its strings are read where the script builds them), a pattern's source and flags, a function
// of the language run by `.call` or `.apply`, a list or an object read again while it is read; and a JSON text whose
// marks are dropped, the script's own text the reader cannot spell, is any text. On both paths.
test("a JSON copy, a pattern's members, a function run by .call or .apply and a value that reads itself are read exactly, on both paths", () => {
  for (const script of [
    "var kgfixO = { a: 'x', b: [1, 2] };\nkgfixLib.run({ c: JSON.parse(JSON.stringify(kgfixO)) }, gs);",
    "var kgfixO = { a: 'x' };\nvar kgfixT = JSON.stringify(kgfixO);\nkgfixLib.run({ c: JSON.parse(kgfixT) }, gs);",
    "var kgfixR = /a-b/g;\nkgfixLib.run({ s: kgfixR.source, f: kgfixR.flags }, gs);",
    "kgfixLib.run({ n: Math.max.apply(null, [1, 2]), t: String.call(null, 1) }, gs);",
    "var kgfixL = [];\nkgfixL.push(kgfixL.join(''));\nkgfixLib.run({ l: kgfixL }, gs);",
    "var kgfixO = {};\nkgfixO[gs.getProperty('x')] = 1;\nkgfixO.first = Object.keys(kgfixO).slice(0, 1);\nkgfixLib.run({ o: kgfixO }, gs);",
  ])
    for (const text of [script, RHINO_LINE + script]) assert.ok(!judge(text).findings.some((f) => f.rule === RULE || f.never), text);
  for (const script of [
    "kgfixLib.run({ m: /setCurrentApplicationId/.source }, gs);",
    `kgfixLib.run({ m: String.call(null, ${KEPT_DECRYPTION}) }, gs);`,
    "var kgfixT = JSON.stringify({ setCurrent: 'ApplicationId' }).replace(/[^A-Za-z]/g, '');\nkgfixLib.run({ m: kgfixT }, gs);",
  ])
    for (const text of [script, RHINO_LINE + script]) assertNeverRefused(text);
});
test("a record's field written with a run-time value before a stem's last letters is no container form, on both paths", () => {
  const script = "var gr = new GlideRecord('x_kg_task');\ngr.name = A4S.params.kgfix_x + 'tion';\ngr.update();";
  for (const text of [script, RHINO_LINE + script]) assert.ok(!judge(text).findings.some((f) => f.rule === RULE || f.never), text);
});

// Review round 8, finding 1: two defaults where ruling (A)'s did not reach. (i) A character-code call too short to
// spell a never-list method's name is an ordinary unknown only where it stands alone: joined, summed or spread, it is
// the script's own text, each code's characters where the reader knows the few numbers a code may be (a loop's or a
// callback's element of a known list), else any text. (ii) A value is one the reader cannot tell where a run-time read
// or code the analyzer does not see may reach it (a parameter given one, a name inside `with`, such code's result): the
// routes to the script's own code below (a `bind`, a function returned by another, a callback, a closure, `new`, an
// async function's value, a method's `this`, a getter, a caught value of its own `throw`, a spread) are read as a
// direct call is, and a write through `this` or a parameter as one into the container; where the reader knows the
// script's own code gives a value it does not follow, it is the script's own text it cannot spell (FIX-292's routes
// are below). Each form builds a switch method's name, or the base64 of one that is decoded, from the script's own
// literals and keeps it in a container handed with gs to code the analyzer does not see: never-blocked with no flag, on
// both paths.
const codesOf = (t) => [...t].map((c) => c.charCodeAt(0)).join(", ");
const halvesOf = (t) => `'${t.slice(0, 5)}' + '${t.slice(5)}'`;
const ROUTED_FORMS = {
  "character codes summed in a for…of loop": (t) =>
    `var kgfixC = [${codesOf(t)}];\nvar kgfixE = '';\nfor (var kgfixQ of kgfixC) kgfixE += String.fromCharCode(kgfixQ);`,
  "character codes summed in a forEach callback": (t) =>
    `var kgfixC = [${codesOf(t)}];\nvar kgfixE = '';\nkgfixC.forEach(function (kgfixQ) {\n  kgfixE += String.fromCharCode(kgfixQ);\n});`,
  "character codes by reduce": (t) =>
    `var kgfixE = [${codesOf(t)}].reduce(function (kgfixA, kgfixQ) {\n  return kgfixA + String.fromCharCode(kgfixQ);\n}, '');`,
  "character codes in an index loop": (t) =>
    `var kgfixC = [${codesOf(t)}];\nvar kgfixE = '';\nfor (var kgfixI = 0; kgfixI < kgfixC.length; kgfixI++) kgfixE += String.fromCharCode(kgfixC[kgfixI]);`,
  "character codes mapped by a function, then joined": (t) =>
    `var kgfixE = [${codesOf(t)}].map(function (kgfixQ) {\n  return String.fromCharCode(kgfixQ);\n}).join('');`,
  "character codes spread from a literal": (t) => `var kgfixE = String.fromCharCode(...[${codesOf(t)}]);`,
  "character codes spread from a variable's list": (t) => `var kgfixC = [${codesOf(t)}];\nvar kgfixE = String.fromCharCode(...kgfixC);`,
  "code points spread": (t) => `var kgfixC = [${codesOf(t)}];\nvar kgfixE = String.fromCodePoint(...kgfixC);`,
  "character codes as two spreads": (t) =>
    `var kgfixA = [${codesOf(t.slice(0, 5))}];\nvar kgfixB = [${codesOf(t.slice(5))}];\nvar kgfixE = String.fromCharCode(...kgfixA, ...kgfixB);`,
  "two character codes, then a spread": (t) =>
    `var kgfixB = [${codesOf(t.slice(2))}];\nvar kgfixE = String.fromCharCode(${codesOf(t.slice(0, 2))}, ...kgfixB);`,
  "a function bind makes": (t) => `var kgfixF = function () {\n  return ${halvesOf(t)};\n}.bind(null);\nvar kgfixE = kgfixF();`,
  "a function bind makes, given a part": (t) =>
    `var kgfixF = function (kgfixP) {\n  return kgfixP + '${t.slice(5)}';\n}.bind(null, '${t.slice(0, 5)}');\nvar kgfixE = kgfixF();`,
  "a function another returns": (t) => `function kgfixMake() {\n  return function () {\n    return ${halvesOf(t)};\n  };\n}\nvar kgfixE = kgfixMake()();`,
  "an own callback given to an own function": (t) =>
    `function kgfixRun(kgfixF) {\n  return kgfixF();\n}\nvar kgfixE = kgfixRun(function () {\n  return ${halvesOf(t)};\n});`,
  "a function-style constructor's field": (t) => `function KgfixBox() {\n  this.m = ${halvesOf(t)};\n}\nvar kgfixB = new KgfixBox();\nvar kgfixE = kgfixB.m;`,
  "a closure": (t) =>
    `var kgfixG = (function () {\n  var kgfixN = ${halvesOf(t)};\n  return function () {\n    return kgfixN;\n  };\n})();\nvar kgfixE = kgfixG();`,
  "a closure over a parameter": (t) =>
    `function kgfixMake(kgfixN) {\n  return function () {\n    return kgfixN;\n  };\n}\nvar kgfixG = kgfixMake(${halvesOf(t)});\nvar kgfixE = kgfixG();`,
  "an async function's value, by then": (t) =>
    `async function kgfixName() {\n  return ${halvesOf(t)};\n}\nvar kgfixE;\nkgfixName().then(function (kgfixM) {\n  kgfixE = kgfixM;\n});`,
  "an async function's value, by await": (t) =>
    `async function kgfixName() {\n  return ${halvesOf(t)};\n}\nvar kgfixE;\n(async function () {\n  kgfixE = await kgfixName();\n})();`,
  "an object an own function returns": (t) => `function kgfixMk() {\n  return { m: ${halvesOf(t)} };\n}\nvar kgfixO = kgfixMk();\nvar kgfixE = kgfixO.m;`,
  "a returned object's method": (t) =>
    `function kgfixMk() {\n  return {\n    get: function () {\n      return ${halvesOf(t)};\n    },\n  };\n}\nvar kgfixE = kgfixMk().get();`,
  "a list of functions by an index": (t) => `var kgfixFs = [function () {\n  return ${halvesOf(t)};\n}];\nvar kgfixE = kgfixFs[0]();`,
  "an own object's method, by this": (t) =>
    `var kgfixO = {\n  n: ${halvesOf(t)},\n  get: function () {\n    return this.n;\n  },\n};\nvar kgfixE = kgfixO.get();`,
  "a prototype's method, by this": (t) =>
    `function KgfixK() {\n  this.n = ${halvesOf(t)};\n}\nKgfixK.prototype.get = function () {\n  return this.n;\n};\nvar kgfixE = new KgfixK().get();`,
  "a getter": (t) => `var kgfixO = {\n  get n() {\n    return ${halvesOf(t)};\n  },\n};\nvar kgfixE = kgfixO.n;`,
  "a nested destructuring": (t) => `var { a: { m: kgfixE } } = { a: { m: ${halvesOf(t)} } };`,
  "an object handed to an own function": (t) => `function kgfixF(kgfixP) {\n  return kgfixP.m;\n}\nvar kgfixE = kgfixF({ m: ${halvesOf(t)} });`,
  "a callback given to an own object's method": (t) =>
    `var kgfixO = {\n  run: function (kgfixCb) {\n    return kgfixCb();\n  },\n};\nvar kgfixE = kgfixO.run(function () {\n  return ${halvesOf(t)};\n});`,
  "a callback's parameter an own function gives": (t) =>
    `function kgfixEach(kgfixCb) {\n  return kgfixCb(${halvesOf(t)});\n}\nvar kgfixE = kgfixEach(function (kgfixP) {\n  return kgfixP;\n});`,
  "a caught value of the script's own throw": (t) => `var kgfixE;\ntry {\n  throw ${halvesOf(t)};\n} catch (kgfixX) {\n  kgfixE = kgfixX;\n}`,
  "a list spread into an own function": (t) =>
    `function kgfixF(kgfixA, kgfixB) {\n  return kgfixA + kgfixB;\n}\nvar kgfixE = kgfixF(...['${t.slice(0, 5)}', '${t.slice(5)}']);`,
  "reduce by a function a variable holds": (t) =>
    `var kgfixAdd = function (kgfixA, kgfixQ) {\n  return kgfixA + kgfixQ;\n};\nvar kgfixE = ['${t.slice(0, 5)}', '${t.slice(5)}'].reduce(kgfixAdd, '');`,
  "a generator's yield, by next": (t) => `function* kgfixG() {\n  yield ${halvesOf(t)};\n}\nvar kgfixI = kgfixG();\nvar kgfixE = kgfixI.next().value;`,
  "a generator the script drives": (t) =>
    `function* kgfixG() {\n  var kgfixV = yield 1;\n  yield kgfixV;\n}\nvar kgfixI = kgfixG();\nkgfixI.next();\nvar kgfixE = kgfixI.next(${halvesOf(t)}).value;`,
  "a yield's value": (t) => `var kgfixE;\nfunction* kgfixG() {\n  kgfixE = yield 1;\n}\nvar kgfixI = kgfixG();\nkgfixI.next();\nkgfixI.next(${halvesOf(t)});`,
  "a generator's step kept in a variable": (t) => `function* kgfixG() {\n  yield ${halvesOf(t)};\n}\nvar kgfixR = kgfixG().next();\nvar kgfixE = kgfixR.value;`,
  "a generator's step by a bracket": (t) => `function* kgfixG() {\n  yield ${halvesOf(t)};\n}\nvar kgfixE = kgfixG().next()['value'];`,
  "a generator's step kept in an object": (t) =>
    `function* kgfixG() {\n  yield ${halvesOf(t)};\n}\nvar kgfixO = { s: kgfixG().next() };\nvar kgfixE = kgfixO.s.value;`,
  "a generator's step handed to an own function": (t) =>
    `function* kgfixG() {\n  yield ${halvesOf(t)};\n}\nfunction kgfixV(kgfixS) {\n  return kgfixS.value;\n}\nvar kgfixE = kgfixV(kgfixG().next());`,
  "a generator kept in an object": (t) =>
    `function* kgfixG() {\n  yield ${halvesOf(t)};\n}\nvar kgfixO = { it: kgfixG() };\nvar kgfixE = kgfixO.it.next().value;`,
  "a generator handed to an own function": (t) =>
    `function* kgfixG() {\n  yield ${halvesOf(t)};\n}\nfunction kgfixV(kgfixT) {\n  return kgfixT.next().value;\n}\nvar kgfixE = kgfixV(kgfixG());`,
  "an object's generator method": (t) => `var kgfixO = {\n  *g() {\n    yield ${halvesOf(t)};\n  },\n};\nvar kgfixE = kgfixO.g().next().value;`,
  "a generator driven through an object": (t) =>
    `function* kgfixG() {\n  var kgfixV = yield 1;\n  yield kgfixV;\n}\nvar kgfixO = { it: kgfixG() };\nkgfixO.it.next();\nvar kgfixE = kgfixO.it.next(${halvesOf(t)}).value;`,
  "a generator driven in an own function": (t) =>
    `function* kgfixG() {\n  var kgfixV = yield 1;\n  yield kgfixV;\n}\nfunction kgfixD(kgfixT) {\n  kgfixT.next();\n  return kgfixT.next(${halvesOf(t)}).value;\n}\nvar kgfixE = kgfixD(kgfixG());`,
  "a list kept in an object, joined": (t) =>
    `var kgfixL = ['${t.slice(0, 5)}', '${t.slice(5)}'];\nvar kgfixO = { l: kgfixL };\nvar kgfixE = kgfixO.l.join('');`,
  "a list kept in a list, joined": (t) => `var kgfixL = ['${t.slice(0, 5)}', '${t.slice(5)}'];\nvar kgfixO = [kgfixL];\nvar kgfixE = kgfixO[0].join('');`,
  "a list handed to an own function, joined there": (t) =>
    `var kgfixL = ['${t.slice(0, 5)}', '${t.slice(5)}'];\nfunction kgfixJ(kgfixP) {\n  return kgfixP.join('');\n}\nvar kgfixE = kgfixJ(kgfixL);`,
  "an object kept in an object": (t) => `var kgfixP = { s: ${halvesOf(t)} };\nvar kgfixO = { p: kgfixP };\nvar kgfixE = kgfixO.p.s;`,
};
// A form the text scan does not read: a member under a symbol's key. The walk reads it; on the scan the bracket's read
// is refused as a wrapper internal's that may be (META-WRAPPER-INTERNAL), which no flag lowers.
const ROUTED_WALK_ONLY = {
  "a member under a symbol's key": (t) => `var kgfixK = Symbol('k');\nvar kgfixO = { [kgfixK]: ${halvesOf(t)} };\nvar kgfixE = kgfixO[kgfixK];`,
};
/** Refused under every flag set on both profiles, whichever rule refuses it. */
function assertRefusedWhateverFlags(script) {
  const rules = [...new Set(judge(script).findings.map((f) => f.rule))];
  const allow = rules.filter((rule) => tierOf(rule) === "X" && !NEVER_RULES.has(rule));
  const runs = [{}, { write: true }, { write: true, force: true }, { write: true, force: true, allow, allowHeavy: true }];
  for (const over of runs) assert.equal(judge(script, { ...over, reason: "approved write" }).decision, "block", JSON.stringify(over));
  const protectedRun = judge(script, { write: true, force: true, allow, allowProtected: true, reason: "approved" }, { protected: true });
  assert.ok(["block", "protected"].includes(protectedRun.decision), "a protected profile refuses it");
}
for (const [form, build] of Object.entries({ ...ROUTED_FORMS, ...ROUTED_WALK_ONLY })) {
  const walkOnly = Object.hasOwn(ROUTED_WALK_ONLY, form);
  for (const [what, text, tail] of OWN_TEXT_USES) {
    const script = build(text) + tail;
    test(`round 8's defaults: the reader reads ${form}; ${what} so built, kept in a container, is never-blocked on ${walkOnly ? "the walk, and refused whatever the flags on the scan" : "both paths"}`, () => {
      assertRefused(script, { never: true });
      if (walkOnly) assertRefusedWhateverFlags(RHINO_LINE + script);
      else assertNeverRefused(RHINO_LINE + script);
    });
  }
}
// Writes into the script's own container through a function-style constructor's `this` and through an own function's
// parameter, the container handed on: never-blocked on both paths.
const ROUTED_WRITES = {
  "a constructor's this, its object handed on": "function KgfixBox() {\n  this.m = 'setCurrent' + 'ApplicationId';\n}\nkgfixLib.run(new KgfixBox(), gs);",
  "a constructor's this, its object in a variable handed on":
    "function KgfixBox() {\n  this.m = 'setCurrent' + 'ApplicationId';\n}\nvar kgfixB = new KgfixBox();\nkgfixLib.run(kgfixB, gs);",
  "an own function's parameter's member":
    "function kgfixFill(kgfixO) {\n  kgfixO.m = 'setCurrent' + 'ApplicationId';\n}\nvar kgfixO = {};\nkgfixFill(kgfixO);\nkgfixLib.run(kgfixO, gs);",
  "an own function's parameter's push":
    "function kgfixFill(kgfixL) {\n  kgfixL.push('setCurrent' + 'ApplicationId');\n}\nvar kgfixL = [];\nkgfixFill(kgfixL);\nkgfixLib.run(kgfixL, gs);",
};
for (const [how, script] of Object.entries(ROUTED_WRITES)) {
  test(`round 8's defaults: a switch method's name written into the script's own container through ${how} is never-blocked, on both paths`, () => {
    assertRefused(script, { never: true });
    assertNeverRefused(RHINO_LINE + script);
  });
}
// The guards: a run-time read or code the analyzer does not see reaching the value keeps it one the reader cannot tell,
// through the same routes; a short character code standing alone stays an ordinary unknown; the codes of an ordinary
// word spell that word (the walk and the scan read a known list's codes). No form, on both paths.
test("round 8's defaults keep a run-time value one the reader cannot tell through every route, and a short character code alone an unknown, on both paths", () => {
  const G = "var gr = new GlideRecord('x_kg_task');\ngr.query();\ngr.next();\n";
  for (const script of [
    `${G}function Row(r) {\n  this.name = r.getValue('name');\n}\nvar row = new Row(gr);\nkgfixLib.run({ n: row.name }, gs);`,
    `${G}function Row(r) {\n  this.name = r.getValue('name');\n}\nkgfixLib.run(new Row(gr), gs);`,
    `${G}function rowOf(r) {\n  return { n: r.getValue('n') };\n}\nkgfixLib.run({ v: rowOf(gr).n }, gs);`,
    `${G}function each(cb) {\n  cb(gr.getValue('x'));\n}\neach(function (v) {\n  kgfixLib.run({ v: v }, gs);\n});`,
    `${G}var get = (function (v) {\n  return function () {\n    return v;\n  };\n})(gr.getValue('x'));\nkgfixLib.run({ v: get() }, gs);`,
    `${G}async function f() {\n  return gr.getValue('x');\n}\nf().then(function (v) {\n  kgfixLib.run({ v: v }, gs);\n});`,
    `${G}var f = function (v) {\n  return v;\n}.bind(null, gr.getValue('x'));\nkgfixLib.run({ v: f() }, gs);`,
    `${G}try {\n  gr.update();\n} catch (e) {\n  kgfixLib.run({ e: e.message }, gs);\n}`,
    `${G}function fill(o, r) {\n  o.name = r.getValue('name');\n}\nvar o = {};\nfill(o, gr);\nkgfixLib.run(o, gs);`,
    `${G}var box = {\n  n: gr.getValue('n'),\n  get: function () {\n    return this.n;\n  },\n};\nkgfixLib.run({ v: box.get() }, gs);`,
    `${G}var rows = [];\nrows.push({ name: gr.getValue('name') });\nkgfixLib.run(rows.map(function (r) {\n  return { label: r.name };\n}), gs);`,
    `${G}var s = '';\nfor (var c of gr.getValue('codes').split(',')) s += String.fromCharCode(c);\nkgfixLib.run({ s: s }, gs);`,
    "var kgfixN = 0;\nkgfixN++;\nkgfixLib.run({ c: String.fromCharCode(kgfixN) }, gs);",
    "var s = '';\n[72, 105].forEach(function (c) {\n  s += String.fromCharCode(c);\n});\nkgfixLib.run({ s: s }, gs);",
    "var nl = String.fromCharCode(10);\nkgfixLib.run({ s: 'a' + nl + 'b' }, gs);",
    "function* kgfixG() {\n  yield 'ab';\n}\nkgfixLib.run({ v: kgfixG().next().value }, gs);",
    "var cfg = { fields: ['number', 'short_description'] };\nnew global.KgfixUtil().run({ q: cfg.fields.join(',') }, gs);",
    "var kgfixL = ['xx', 'yy'];\nvar kgfixO = { l: kgfixL };\nkgfixLib.run({ m: kgfixO.l.join('') }, gs);",
    "function csv(list) {\n  return list.join(',');\n}\nvar fields = ['number', 'state'];\nnew global.KgfixUtil().run({ q: csv(fields) }, gs);",
    "var sets = [['number', 'state'], ['priority']];\nnew global.KgfixUtil().run({ q: sets[0].join(',') }, gs);",
    "function* names() {\n  yield 'number';\n}\nvar step = names().next();\nnew global.KgfixUtil().run({ q: step.value }, gs);",
    `${G}function* kgfixG() {\n  yield gr.getValue('x');\n}\nvar kgfixI = kgfixG();\nkgfixLib.run({ v: kgfixI.next().value }, gs);`,
  ])
    for (const text of [script, RHINO_LINE + script]) assert.ok(!judge(text).findings.some((f) => f.rule === RULE || f.never), text);
  // A list kept in the script's own object that code the analyzer does not see is handed, or that the script fills with
  // a run-time value through the object (review round 9): one the reader cannot tell; joined before a stem's last
  // letters, the straddle, X and unlockable.
  for (const text of [
    "var kgfixL = ['ab'];\nvar kgfixO = { l: kgfixL };\nkgfixLib.take(kgfixO);\nkgfixLib.run({ m: kgfixO.l.join('') }, gs);",
    `${G}var kgfixL = ['ab'];\nvar kgfixO = { l: kgfixL };\nkgfixO.l.push(gr.getValue('x'));\nkgfixLib.run({ m: kgfixO.l.join('') }, gs);`,
  ])
    for (const script of [text, RHINO_LINE + text]) assert.ok(!judge(script).findings.some((f) => f.rule === RULE || f.never), script);
  const kept = `${G}var kgfixL = ['ab'];\nvar kgfixO = { l: kgfixL };\nkgfixO.l.push(gr.getValue('x'));\nkgfixLib.run({ m: kgfixO.l.join('') + 'tion' }, gs);`;
  // The same through an own object's method that fills the member by `this`.
  const filled = `${G}var kgfixO = {\n  l: [],\n  add: function (x) {\n    this.l.push(x);\n  },\n};\nkgfixO.add(gr.getValue('x'));\nkgfixLib.run({ m: kgfixO.l.join('') + 'tion' }, gs);`;
  for (const script of [kept, RHINO_LINE + kept, filled, RHINO_LINE + filled]) assertRefused(script, { never: false });
  // A generator driven with a run-time value (review round 9): its yield's value is one the reader cannot tell on both
  // paths; joined before a stem's last letters it is the straddle, X and unlockable, not never-blocked.
  const driven = `${G}var kgfixE;\nfunction* kgfixG() {\n  kgfixE = yield 1;\n}\nvar kgfixI = kgfixG();\nkgfixI.next();\nkgfixI.next(gr.getValue('x'));\n`;
  for (const text of [driven, RHINO_LINE + driven]) {
    assert.ok(!judge(`${text}kgfixLib.run({ v: kgfixE }, gs);`).findings.some((f) => f.rule === RULE || f.never), text);
    assertRefused(`${text}kgfixLib.run({ v: kgfixE + 'tion' }, gs);`, { never: false });
  }
  // A run-time part before a stem's last letters through a route the walk follows is the straddle: X, unlockable, not
  // never-blocked; the scan, which reads no function's body for its parameters' values there, keeps main's verdict.
  for (const script of [
    "var kgfixF = function (kgfixP) {\n  return kgfixP + 'tion';\n}.bind(null, A4S.params.kgfix_x);\nkgfixLib.run({ m: kgfixF() }, gs);",
    "function KgfixBox(kgfixP) {\n  this.m = kgfixP + 'tion';\n}\nkgfixLib.run(new KgfixBox(A4S.params.kgfix_x), gs);",
  ]) {
    assertRefused(script, { never: false });
    assert.ok(!judge(RHINO_LINE + script).findings.some((f) => f.never), script);
  }
});

// FIX-292: a reading the analyzer cannot follow is any text unless a run-time read or unseen code may reach it. Each
// route of FIX-152's review round 9 (finding 1) that read the script's own code as one the reader cannot tell, or as a
// value read at run time, builds a switch method's name (or the base64 of one, decoded) from the script's own literals
// only, kept in a container handed with gs to unseen code: never-blocked on both paths.
const halvesAt = (t) => [t.slice(0, 10), t.slice(10)];
const FIX292_ROUTES = {
  "an own function's arguments by index": (t) =>
    `function kgfixF() {\n  return arguments[0] + arguments[1];\n}\nvar kgfixE = kgfixF('${halvesAt(t)[0]}', '${halvesAt(t)[1]}');`,
  "an own function's arguments joined by Array.prototype.join.call": (t) =>
    `function kgfixF() {\n  return Array.prototype.join.call(arguments, '');\n}\nvar kgfixE = kgfixF('${halvesAt(t)[0]}', '${halvesAt(t)[1]}');`,
  "an own function's rest parameter": (t) =>
    `function kgfixF(...kgfixP) {\n  return kgfixP.join('');\n}\nvar kgfixE = kgfixF('${halvesAt(t)[0]}', '${halvesAt(t)[1]}');`,
  "an own tagged template's tag": (t) =>
    `function kgfixT(kgfixS, kgfixA) {\n  return kgfixS[0] + kgfixA;\n}\nvar kgfixE = kgfixT\`${halvesAt(t)[0]}\${'${halvesAt(t)[1]}'}\`;`,
  "Object.entries pairs read in a callback": (t) =>
    `var kgfixO = { a: '${halvesAt(t)[0]}', b: '${halvesAt(t)[1]}' };\nvar kgfixE = '';\nObject.entries(kgfixO).forEach(function (kgfixP) {\n  kgfixE += kgfixP[1];\n});`,
  "a member of an own prototype made by Object.create": (t) =>
    `var kgfixO = Object.create({ a: '${halvesAt(t)[0]}', b: '${halvesAt(t)[1]}' });\nvar kgfixE = kgfixO.a + kgfixO.b;`,
  "a super method call": (t) =>
    `class KgfixA {\n  m() {\n    return '${t}';\n  }\n}\nclass KgfixB extends KgfixA {\n  m() {\n    return super.m();\n  }\n}\nvar kgfixE = new KgfixB().m();`,
  "Array.prototype.map.call over own text": (t) => `var kgfixE = Array.prototype.map.call('${t}', function (kgfixC) {\n  return kgfixC;\n}).join('');`,
  "a caught value an own function throws": (t) =>
    `function kgfixF() {\n  throw '${halvesAt(t)[0]}' + '${halvesAt(t)[1]}';\n}\nvar kgfixE;\ntry {\n  kgfixF();\n} catch (kgfixX) {\n  kgfixE = kgfixX;\n}`,
  "an own Error's message": (t) =>
    `function kgfixF() {\n  throw new Error('${halvesAt(t)[0]}' + '${halvesAt(t)[1]}');\n}\nvar kgfixE;\ntry {\n  kgfixF();\n} catch (kgfixX) {\n  kgfixE = kgfixX.message;\n}`,
  "a function an own function returns inside a list": (t) =>
    `function kgfixMk() {\n  return [function (kgfixP) {\n    return kgfixP + '${halvesAt(t)[1]}';\n  }];\n}\nvar kgfixE = kgfixMk()[0]('${halvesAt(t)[0]}');`,
  "this given by call": (t) =>
    `function kgfixF() {\n  return this.a + this.b;\n}\nvar kgfixE = kgfixF.call({ a: '${halvesAt(t)[0]}', b: '${halvesAt(t)[1]}' });`,
  "this given by bind": (t) =>
    `function kgfixF() {\n  return this.a + this.b;\n}\nvar kgfixG = kgfixF.bind({ a: '${halvesAt(t)[0]}', b: '${halvesAt(t)[1]}' });\nvar kgfixE = kgfixG();`,
  "destructuring a variable that holds an own nested object": (t) =>
    `var kgfixO = { a: { m: '${halvesAt(t)[0]}', n: '${halvesAt(t)[1]}' } };\nvar { a: kgfixA } = kgfixO;\nvar kgfixE = kgfixA.m + kgfixA.n;`,
  "a Symbol.toPrimitive conversion method": (t) =>
    `var kgfixO = {\n  [Symbol.toPrimitive]() {\n    return '${halvesAt(t)[0]}' + '${halvesAt(t)[1]}';\n  },\n};\nvar kgfixE = '' + kgfixO;`,
  "Reflect.apply of String.prototype.concat": (t) => `var kgfixE = Reflect.apply(String.prototype.concat, '${halvesAt(t)[0]}', ['${halvesAt(t)[1]}']);`,
  "a code list's element plus a number": (t) =>
    `var kgfixC = [${[...t].map((c) => c.charCodeAt(0) - 1).join(", ")}];\nvar kgfixE = '';\nfor (var kgfixQ of kgfixC) kgfixE += String.fromCharCode(kgfixQ + 1);`,
  "codes through split and map(Number), spread": (t) => `var kgfixE = String.fromCharCode(...'${codesOf(t).replaceAll(" ", "")}'.split(',').map(Number));`,
  "codes through split and map(Number), applied": (t) =>
    `var kgfixE = String.fromCharCode.apply(null, '${codesOf(t).replaceAll(" ", "")}'.split(',').map(Number));`,
  "String.fromCharCode.apply with String as this": (t) => `var kgfixC = [${codesOf(t)}];\nvar kgfixE = String.fromCharCode.apply(String, kgfixC);`,
  "a forEach callback's array parameter, an element written": (t) =>
    `var kgfixL = ['x', 'y'];\nkgfixL.forEach(function (kgfixV, kgfixI, kgfixA) {\n  kgfixA[kgfixI] = ['${halvesAt(t)[0]}', '${halvesAt(t)[1]}'][kgfixI];\n});\nvar kgfixE = kgfixL.join('');`,
  "a map arrow's array parameter, a push": (t) =>
    `var kgfixL = ['${halvesAt(t)[0]}'];\nkgfixL.map((kgfixV, kgfixI, kgfixA) => kgfixA.length < 2 && kgfixA.push('${halvesAt(t)[1]}'));\nvar kgfixE = kgfixL.join('');`,
  "a reduce callback's array parameter, an unshift": (t) =>
    `var kgfixL = ['${halvesAt(t)[1]}'];\nkgfixL.reduce(function (kgfixS, kgfixV, kgfixI, kgfixA) {\n  if (kgfixI === 0) kgfixA.unshift('${halvesAt(t)[0]}');\n  return kgfixS;\n}, '');\nvar kgfixE = kgfixL.join('');`,
  "a list changed by an own function": (t) =>
    `var kgfixL = ['${halvesAt(t)[0]}'];\nfunction kgfixAdd(kgfixX) {\n  kgfixX.push('${halvesAt(t)[1]}');\n}\nkgfixAdd(kgfixL);\nvar kgfixE = kgfixL.join('');`,
  "a list changed through an alias": (t) =>
    `var kgfixL = ['${halvesAt(t)[0]}'];\nvar kgfixA = kgfixL;\nkgfixA.push('${halvesAt(t)[1]}');\nvar kgfixE = kgfixL.join('');`,
  "a list index set by Object.defineProperty": (t) =>
    `var kgfixL = ['${halvesAt(t)[0]}', 'x'];\nObject.defineProperty(kgfixL, 1, { value: '${halvesAt(t)[1]}' });\nvar kgfixE = kgfixL.join('');`,
};
for (const [form, build] of Object.entries(FIX292_ROUTES))
  for (const [what, text, tail] of OWN_TEXT_USES) {
    const script = build(text) + tail;
    test(`FIX-292: the script's own code read through ${form}; ${what} so built, kept in a container, is never-blocked on both paths`, () => {
      assertRefused(script, { never: true });
      assertNeverRefused(RHINO_LINE + script);
    });
  }
// FIX-292 (review round 9, finding 1(d), and finding 2): a container written through a target the reader resolves to
// no holder (a list's element, a wrapper around it, an own function's value), or filled through an alias the scan read
// as none of it (a member kept by another variable, a callback's list parameter, a list given to a callback as its
// element), then handed on: never-blocked on both paths.
const FIX292_WRITES = {
  "a list's element": "var kgfixO = {};\nvar kgfixH = [kgfixO];\nkgfixH[0].m = 'setCurrentAp' + 'plicationId';\nkgfixLib.run(kgfixO, gs);",
  "a list literal's element": "var kgfixO = {};\n[kgfixO][0].m = 'setCurrentAp' + 'plicationId';\nkgfixLib.run(kgfixO, gs);",
  "a holder object's member": "var kgfixO = {};\nvar kgfixH = { o: kgfixO };\nkgfixH.o.m = 'setCurrentAp' + 'plicationId';\nkgfixLib.run(kgfixO, gs);",
  "an own function's return value":
    "var kgfixO = {};\nfunction kgfixGet() {\n  return kgfixO;\n}\nkgfixGet().m = 'setCurrentAp' + 'plicationId';\nkgfixLib.run(kgfixO, gs);",
  "a choice around the container":
    "var kgfixO = {};\nvar kgfixP = {};\n(kgfixLib.c ? kgfixO : kgfixP).m = 'setCurrentAp' + 'plicationId';\nkgfixLib.run(kgfixO, gs);",
  "a comma around the container": "var kgfixO = {};\n(0, kgfixO).m = 'setCurrentAp' + 'plicationId';\nkgfixLib.run(kgfixO, gs);",
  "an || around the container": "var kgfixO = {};\n(kgfixO || {}).m = 'setCurrentAp' + 'plicationId';\nkgfixLib.run(kgfixO, gs);",
  "an assignment around the container": "var kgfixO = {};\nvar kgfixP;\n(kgfixP = kgfixO).m = 'setCurrentAp' + 'plicationId';\nkgfixLib.run(kgfixO, gs);",
  "Array.prototype.push.call, decoded": `var kgfixL = [];\nArray.prototype.push.call(kgfixL, '${SWITCH_BASE64}');\nkgfixLib.run({ m: gs.base64Decode(kgfixL.join('')) }, gs);`,
  // A decoder reads the element it is given: no fill by code the analyzer does not see (review round 1's differential).
  "Array.prototype.push.call, an element decoded": `var kgfixL = [];\nArray.prototype.push.call(kgfixL, '${SWITCH_BASE64}');\nkgfixLib.run({ m: gs.base64Decode(kgfixL[0]) }, gs);`,
  "a member kept by another variable, filled there":
    "var kgfixC = { f: [] };\nvar kgfixF = kgfixC.f;\nkgfixF.push('setCurrentApplicatio');\nkgfixLib.run({ m: kgfixC.f.join('') + 'nId' }, gs);",
  "a callback's list parameter, filled there":
    "var kgfixL = ['x'];\nkgfixL.forEach(function (kgfixV, kgfixI, kgfixA) {\n  kgfixA.push('setCurrentApplicatio');\n});\nkgfixLib.run({ m: kgfixL.join('') + 'nId' }, gs);",
  "a list a callback is given as its element, filled there":
    "var kgfixL = [];\n[kgfixL].forEach(function (kgfixX) {\n  kgfixX.push('setCurrentApplicatio');\n});\nkgfixLib.run({ m: kgfixL.join('') + 'nId' }, gs);",
};
for (const [how, script] of Object.entries(FIX292_WRITES)) {
  test(`FIX-292: a switch method's name written or filled through ${how}, handed on, is never-blocked on both paths`, () => {
    assertRefused(script, { never: true });
    assertNeverRefused(RHINO_LINE + script);
  });
}
// FIX-292: another variable that holds a member of the script's own object, or its own method's value, handed on in the
// container is no fill of that object: the name the object's own literals join keeps the container form, on both paths.
const FIX292_HELD = {
  "a function-style constructor's field":
    "function KgfixBox() {\n  this.m = ['setCu', 'rrentApplicationId'].join('');\n}\nvar kgfixB = new KgfixBox();\nvar kgfixE = kgfixB.m;\nkgfixLib.run({ m: kgfixE }, gs);",
  "an own object's method's value":
    "var kgfixO = {\n  f: function () {\n    return ['setCu', 'rrentApplicationId'].join('');\n  },\n};\nvar kgfixE = kgfixO.f();\nkgfixLib.run({ m: kgfixE }, gs);",
};
for (const [how, script] of Object.entries(FIX292_HELD)) {
  test(`FIX-292: ${how} kept by another variable that a container hands on stays the script's own text, on both paths`, () => {
    assertRefused(script, { never: true });
    assertNeverRefused(RHINO_LINE + script);
  });
}
// FIX-292's guards: the same routes with the name's head a value read at run time keep it one the reader cannot tell:
// no never row on either path, and an --allow of the X the script gets lifts it (the straddle where it forms).
/**
 * The straddle's X (the lead's call of 05:02, 2026-12-18): EXEC-UNMODELED and no never row, no pass; with --allow of its
 * X rules and --force --write, it runs, or only a refusal no flag lowers holds it (META-WRAPPER-INTERNAL's).
 */
function assertUnlockable(script) {
  const first = judge(script);
  assert.ok(!first.findings.some((f) => f.never), `never-blocked: ${first.findings.filter((f) => f.never).map((f) => f.rule)}\n${script}`);
  assert.ok(
    first.findings.some((f) => f.rule === RULE),
    `no X: ${first.findings.map((f) => f.rule)}\n${script}`,
  );
  const allow = [...new Set(first.findings.map((f) => f.rule))].filter((rule) => tierOf(rule) === "X" && !NEVER_RULES.has(rule));
  const allowed = judge(script, { write: true, force: true, allow, allowHeavy: true, reason: "approved write" });
  const held = allowed.findings.filter((f) => f.action === "block");
  assert.ok(
    ["pass", "warn"].includes(allowed.decision) || held.every((f) => !f.never && tierOf(f.rule) === "R"),
    `--allow ${allow.join(" ")}: ${allowed.decision} ${held.map((f) => f.rule)}\n${script}`,
  );
}
test("FIX-292's guards: a run-time read through the same routes is not never-blocked, and the allow lifts it, on both paths", () => {
  const head = "A4S.params.kgfix_h";
  for (const script of [
    `function kgfixF() {\n  return arguments[0] + arguments[1];\n}\nvar kgfixE = kgfixF(${head}, 'ApplicationId');`,
    `function kgfixF() {\n  return Array.prototype.join.call(arguments, '');\n}\nvar kgfixE = kgfixF(${head}, 'ApplicationId');`,
    `function kgfixF(...kgfixP) {\n  return kgfixP.join('');\n}\nvar kgfixE = kgfixF(${head}, 'ApplicationId');`,
    `var kgfixO = { a: ${head}, b: 'ApplicationId' };\nvar kgfixE = '';\nObject.entries(kgfixO).forEach(function (kgfixP) {\n  kgfixE += kgfixP[1];\n});`,
    `var kgfixP = { m: ${head} + 'ApplicationId' };\nvar kgfixO = Object.create(kgfixP);\nvar kgfixE = kgfixO.m;`,
    `var kgfixO = Object.create({ m: ${head} + 'ApplicationId' });\nvar kgfixE = kgfixO.m;`,
    `function kgfixF() {\n  throw ${head} + 'ApplicationId';\n}\nvar kgfixE;\ntry {\n  kgfixF();\n} catch (kgfixX) {\n  kgfixE = kgfixX;\n}`,
    `function kgfixF() {\n  return this.m;\n}\nvar kgfixE = kgfixF.call({ m: ${head} + 'ApplicationId' });`,
    `var kgfixO = { a: { m: ${head} + 'ApplicationId' } };\nvar { a: { m: kgfixE } } = kgfixO;`,
    `var kgfixO = { a: { m: ${head} + 'ApplicationId' } };\nvar { a: kgfixA } = kgfixO;\nvar kgfixE = kgfixA.m;`,
    `var kgfixE = Reflect.apply(String.prototype.concat, ${head}, ['ApplicationId']);`,
    `var kgfixL = [${head}];\nkgfixL.map((kgfixV, kgfixI, kgfixA) => kgfixA.length < 2 && kgfixA.push('ApplicationId'));\nvar kgfixE = kgfixL.join('');`,
    `var kgfixL = [${head}];\nfunction kgfixAdd(kgfixX) {\n  kgfixX.push('ApplicationId');\n}\nkgfixAdd(kgfixL);\nvar kgfixE = kgfixL.join('');`,
    `var kgfixL = [${head}];\nvar kgfixA = kgfixL;\nkgfixA.push('ApplicationId');\nvar kgfixE = kgfixL.join('');`,
    `var kgfixC = { f: [] };\nvar kgfixF = kgfixC.f;\nkgfixF.push(${head} + 'Applicatio');\nvar kgfixE = kgfixC.f.join('') + 'nId';`,
    `var kgfixL = ['x'];\nkgfixL.forEach(function (kgfixV, kgfixI, kgfixA) {\n  kgfixA.push(${head});\n});\nvar kgfixE = kgfixL.join('') + 'nId';`,
    `var kgfixE;\nkgfixLib.each(function (kgfixP) {\n  kgfixE = kgfixP + 'ApplicationId';\n});`,
    `var kgfixE;\ntry {\n  kgfixLib.go();\n} catch (kgfixX) {\n  kgfixE = kgfixX + 'ApplicationId';\n}`,
  ])
    for (const text of [script, RHINO_LINE + script]) assertUnlockable(`${text}\nkgfixLib.run({ m: kgfixE }, gs);`);
  // The accepted false block of the alias's push (FIX-152 round 9's finding 3): a run-time value pushed through a
  // member kept by another variable, joined before a stem's last letters, is the straddle, X and unlockable.
  const pushed = `var kgfixC = { f: [] };\nvar kgfixF = kgfixC.f;\nkgfixF.push(${head} + 'Applicatio');\nkgfixLib.run({ m: kgfixC.f.join('') + 'nId' }, gs);`;
  assertRefused(pushed, { never: false });
  // A function the script's own code never runs: only code the analyzer does not see may run it, with any value.
  assertUnlockable("function kgfixF(kgfixP) {\n  kgfixLib.run({ m: kgfixP + 'ApplicationId' }, gs);\n}");
  // A function an own function returns inside a list, given a run-time head: the straddle on the walk. The scan does
  // not follow the function's parameter; its text test reads it as the script's own text (FIX-152's ruling (A)), so the
  // scan never-blocks it: a false block, named in FIX-292's Outcome.
  const listed = `function kgfixMk() {\n  return [function (kgfixP) {\n    return kgfixP + 'ApplicationId';\n  }];\n}\nvar kgfixE = kgfixMk()[0](${head});\nkgfixLib.run({ m: kgfixE }, gs);`;
  assertUnlockable(listed);
  assertRefused(RHINO_LINE + listed, { never: true });
  // `this` of a plain call is the global object, whose members are read at run time; no own text reaches it: no form.
  for (const text of ["", RHINO_LINE]) {
    const plain = `${text}function kgfixF() {\n  return this.m;\n}\nvar kgfixE = kgfixF();\nkgfixLib.run({ m: kgfixE }, gs);`;
    assert.ok(!judge(plain).findings.some((f) => f.never || f.rule === RULE), plain);
  }
});
// FIX-292, the lead's call of 00:25 (2026-12-18): a literal that alone spells a switch method's whole name is the
// script's own text naming a target, whatever a value read at run time fills or joins to it; kept in a container handed
// on it is never-blocked, the template a replacement fills and the `+` join alike, on both paths. A name that is whole
// only with its run-time part is the straddle: X, which --allow lifts.
const RECORD = "var kgfixGr = new GlideRecord('x_kg_task');\nkgfixGr.get(A4S.params.kgfix_id);\n";
const VALUE = "kgfixGr.getValue('number')";
const WHOLE_NAME = {
  "a `+` join after it": `var kgfixT = 'setCurrentApplicationId' + ${VALUE};`,
  "a `+` join before it": `var kgfixT = ${VALUE} + 'setCurrentApplicationId';`,
  concat: `var kgfixT = 'setCurrentApplicationId'.concat(${VALUE});`,
  "a template literal": `var kgfixT = \`setCurrentApplicationId\${${VALUE}}\`;`,
  "an own template a replace callback fills": `var kgfixT = 'setCurrentApplicationId{x}'.replace('{x}', function () {\n  return ${VALUE};\n});`,
  "an own template an arrow fills by a pattern": `var kgfixT = '{x}setCurrentApplicationId'.replace(/\\{x\\}/, () => ${VALUE});`,
  "an own template replaceAll fills around it": `var kgfixT = '{x}setCurrentApplicationId{x}'.replaceAll('{x}', function () {\n  return ${VALUE};\n});`,
  "an own template a text replacement fills": `var kgfixT = 'setCurrentApplicationId{x}'.replace('{x}', ${VALUE});`,
  "an own template a replacement run by .call fills": `var kgfixT = String.prototype.replace.call('setCurrentApplicationId{x}', '{x}', function () {\n  return ${VALUE};\n});`,
  "an own template an empty text's replacement run by .call fills": `var kgfixT = ''.replace.call('{x}setCurrentApplicationId', '{x}', ${VALUE});`,
  // Folded by OD-77 E17-Q1 (the lane lead's call of 03:30, 2026-12-18): the same template through `.apply`.
  "an own template a replacement run by .apply fills by a callback": `var kgfixT = String.prototype.replace.apply('setCurrentApplicationId{x}', ['{x}', function () {\n  return ${VALUE};\n}]);`,
  "an own template an empty text's replacement run by .apply fills": `var kgfixT = ''.replace.apply('{x}setCurrentApplicationId', ['{x}', ${VALUE}]);`,
  "an own template replaceAll run by .apply fills around it": `var kgfixT = String.prototype.replaceAll.apply('{x}setCurrentApplicationId{x}', ['{x}', function () {\n  return ${VALUE};\n}]);`,
  "an own template a replacement run by .apply fills from a variable's list": `var kgfixA = ['{x}', ${VALUE}];\nvar kgfixT = String.prototype.replace.apply('setCurrentApplicationId{x}', kgfixA);`,
  "an own template a replacement run by .apply fills from a list named elsewhere too": `var kgfixA = ['{x}', ${VALUE}];\ngs.info(kgfixA.length);\nvar kgfixT = String.prototype.replace.apply('setCurrentApplicationId{x}', kgfixA);`,
  "an own template a replacement run by .apply fills from a list filled by push": `var kgfixA = [];\nkgfixA.push('{x}');\nkgfixA.push(${VALUE});\nvar kgfixT = String.prototype.replace.apply('setCurrentApplicationId{x}', kgfixA);`,
  "the update-set switch in an own template": `var kgfixT = 'setCurrentUpdateSetId{x}'.replace('{x}', function () {\n  return ${VALUE};\n});`,
  "a callback that returns the name or a record's value": `var kgfixT = '{x}'.replace('{x}', function () {\n  return A4S.params.kgfix_c ? 'setCurrentApplicationId' : ${VALUE};\n});`,
  "a callback that returns the name joined with a record's value": `var kgfixT = '{x}'.replace('{x}', function () {\n  return 'setCurrentApplicationId' + ${VALUE};\n});`,
  "two fills, a record's value, then the name by an own callback": `var kgfixT = '{a}{b}'.replace('{a}', ${VALUE}).replace('{b}', function () {\n  return 'setCurrentApplicationId';\n});`,
  "the capture group a callback reads from arguments": "var kgfixT = 'setCurrentApplicationId'.replace(/(\\w+)/, function () {\n  return arguments[1];\n});",
  "the capture group a callback reads from its rest parameter":
    "var kgfixT = 'setCurrentApplicationId'.replace(/(\\w+)/, function (...kgfixA) {\n  return kgfixA[1];\n});",
  "an own helper a callback joins the groups by":
    "function kgfixJoin() {\n  return Array.prototype.join.call(arguments, '');\n}\nvar kgfixT = 'xsetCurrentApplicationId'.replace(/x(set)(Current)(ApplicationId)/, function (m, a, b, c) {\n  return kgfixJoin(a, b, c);\n});",
  "a callback handed by its name": "function kgfixFill() {\n  return 'setCurrentApplicationId';\n}\nvar kgfixT = '{x}'.replace('{x}', kgfixFill);",
  "an own object's method as the callback":
    "var kgfixO = {\n  fill: function () {\n    return 'setCurrentApplicationId';\n  },\n};\nvar kgfixT = '{x}'.replace('{x}', kgfixO.fill);",
  "a choice of own functions as the callback":
    "function kgfixA() {\n  return 'setCurrentApplicationId';\n}\nfunction kgfixB() {\n  return 'x';\n}\nvar kgfixT = '{x}'.replace('{x}', A4S.params.kgfix_c ? kgfixA : kgfixB);",
  // Review round 1's finding 6, folded by OD-77 E17-Q1: a text, JSON or encoding operation after the fill or the join
  // keeps the literal's form, as does a replacement whose callback gives it.
  "a trim after the filled template": `var kgfixT = 'setCurrentApplicationId{x}'.replace('{x}', function () {\n  return ${VALUE};\n}).trim();`,
  "a conversion to text after the filled template": `var kgfixT = String('setCurrentApplicationId{x}'.replace('{x}', function () {\n  return ${VALUE};\n}));`,
  "toString after the filled template": `var kgfixT = 'setCurrentApplicationId{x}'.replace('{x}', function () {\n  return ${VALUE};\n}).toString();`,
  "a slice of the `+` join that keeps it": `var kgfixT = ('setCurrentApplicationId' + ${VALUE}).slice(0, 40);`,
  "the `+` join URL-encoded": `var kgfixT = encodeURIComponent('setCurrentApplicationId' + ${VALUE});`,
  "the `+` join URL-decoded": `var kgfixT = decodeURIComponent('setCurrentApplicationId' + ${VALUE});`,
  "the `+` join turned to JSON": `var kgfixT = JSON.stringify('setCurrentApplicationId' + ${VALUE});`,
  "a pad with a run-time filler": `var kgfixT = 'setCurrentApplicationId'.padEnd(40, ${VALUE});`,
  "the replacement kept in a variable, run by .call": `var kgfixR = String.prototype.replace;\nvar kgfixT = kgfixR.call('setCurrentApplicationId{x}', '{x}', ${VALUE});`,
  "a record's value whose replacement callback gives it": `var kgfixT = ${VALUE}.replace(/x/, function () {\n  return 'setCurrentApplicationId';\n});`,
  "an own function that gives it joined with its parameter": `function kgfixF(kgfixP) {\n  return 'setCurrentApplicationId' + kgfixP;\n}\nvar kgfixT = kgfixF(${VALUE});`,
  "a split, then a join by a run-time separator": `var kgfixT = 'setCurrentApplicationId x'.split(' ').join(${VALUE});`,
};
const WHOLE_NAME_NEIGHBOURS = {
  "a run-time head before a name's tail, by `+`": `var kgfixT = ${VALUE} + 'ionId';`,
  "an own prefix before a run-time tail, by `+`": `var kgfixT = 'setCurrent' + ${VALUE};`,
  "a run-time head a callback fills before an own tail": `var kgfixT = '{x}ionId'.replace('{x}', function () {\n  return ${VALUE};\n});`,
  "an own prefix before a run-time tail a callback fills": `var kgfixT = 'setCurrent{x}'.replace('{x}', function () {\n  return ${VALUE};\n});`,
  "an own prefix and suffix around a run-time fill": `var kgfixT = 'setCurrent{x}Id'.replace('{x}', function () {\n  return ${VALUE};\n});`,
  "an own prefix before a run-time tail a text replacement fills": `var kgfixT = 'setCurrent{x}'.replace('{x}', ${VALUE});`,
  "an own prefix before a run-time tail a replacement run by .call fills": `var kgfixT = String.prototype.replace.call('setCurrent{x}', '{x}', function () {\n  return ${VALUE};\n});`,
  "an own prefix before a run-time tail a replacement run by .apply fills by a callback": `var kgfixT = String.prototype.replace.apply('setCurrent{x}', ['{x}', function () {\n  return ${VALUE};\n}]);`,
  "an own prefix before a run-time tail a replacement run by .apply fills from a variable's list": `var kgfixA = ['{x}', ${VALUE}];\nvar kgfixT = ''.replace.apply('setCurrent{x}', kgfixA);`,
  "a run-time fill, then a name's tail by `+`": `var kgfixT = '{x}'.replace('{x}', function () {\n  return ${VALUE};\n}) + 'ionId';`,
  "an own prefix before a callback by its name that returns a record's value": `function kgfixFill() {\n  return ${VALUE};\n}\nvar kgfixT = 'setCurrent{x}'.replace('{x}', kgfixFill);`,
  // Review round 1's finding 6: the same routes with an own prefix the run-time part completes.
  "a pad of an own prefix with a run-time filler": `var kgfixT = 'setCurrent'.padEnd(40, ${VALUE});`,
  "a record's value whose replacement callback gives an own prefix": `var kgfixT = ${VALUE}.replace(/x/, function () {\n  return 'setCurrent';\n});`,
  "a record's value an own prefix replaces into": `var kgfixT = ${VALUE}.replace(/x/, 'setCurrent');`,
  "an own prefix joined by concat run by .call": `var kgfixT = String.prototype.concat.call('setCurrent', ${VALUE});`,
  "an own prefix split, then joined by a run-time separator": `var kgfixT = 'setCurrent x'.split(' ').join(${VALUE});`,
  "a trim after an own prefix's template": `var kgfixT = 'setCurrent{x}'.replace('{x}', function () {\n  return ${VALUE};\n}).trim();`,
  "an own prefix's `+` join URL-encoded": `var kgfixT = encodeURIComponent('setCurrent' + ${VALUE});`,
  "an own prefix's `+` join turned to JSON": `var kgfixT = JSON.stringify('setCurrent' + ${VALUE});`,
  "an own prefix's `+` join sliced": `var kgfixT = ('setCurrent' + ${VALUE}).slice(0, 40);`,
  "an own prefix's template, the replacement kept in a variable": `var kgfixR = String.prototype.replace;\nvar kgfixT = kgfixR.call('setCurrent{x}', '{x}', ${VALUE});`,
  "an own function that gives an own prefix joined with its parameter": `function kgfixF(kgfixP) {\n  return 'setCurrent' + kgfixP;\n}\nvar kgfixT = kgfixF(${VALUE});`,
};
for (const [form, line] of Object.entries(WHOLE_NAME)) {
  const script = `${RECORD}${line}\nkgfixLib.run({ m: kgfixT }, gs);`;
  test(`FIX-292, the whole name: ${form}, kept in a container handed on, is never-blocked on both paths`, () => {
    assertRefused(script, { never: true });
    assertNeverRefused(RHINO_LINE + script);
  });
}
for (const [form, line] of Object.entries(WHOLE_NAME_NEIGHBOURS)) {
  const script = `${RECORD}${line}\nkgfixLib.run({ m: kgfixT }, gs);`;
  test(`FIX-292, the whole name's neighbour: ${form} is the straddle, X and unlocked by --allow, on both paths`, () => {
    assertRefused(script, { never: false });
    assertRefused(RHINO_LINE + script, { never: false });
  });
}
// FIX-292 (FIX-152 round 11's probes): the language's replacement or list method run by `.call` or by `Reflect.apply`,
// filling a template from the script's own object: its callback's returns, the script's own text, never-blocked on
// both paths.
const OWN_DATA = "var kgfixD = { a: 'setCurrent', b: 'ApplicationId' };\n";
const OWN_FILLS = {
  "a replacement run by Reflect.apply":
    "var kgfixT = Reflect.apply(String.prototype.replace, '{a}{b}', [/\\{(\\w+)\\}/g, function (m, k) {\n  return kgfixD[k];\n}]);",
  "a replacement run by .call": "var kgfixT = String.prototype.replace.call('{a}{b}', /\\{(\\w+)\\}/g, function (m, k) {\n  return kgfixD[k];\n});",
  "a list's map run by Reflect.apply": "var kgfixT = Reflect.apply(Array.prototype.map, ['a', 'b'], [function (k) {\n  return kgfixD[k];\n}]).join('');",
};
for (const [how, line] of Object.entries(OWN_FILLS)) {
  const script = `${OWN_DATA}${line}\nkgfixLib.run({ m: kgfixT }, gs);`;
  test(`FIX-292: a template filled from the script's own object by ${how}, kept in a container, is never-blocked on both paths`, () => {
    assertRefused(script, { never: true });
    assertNeverRefused(RHINO_LINE + script);
  });
}
// FIX-292, review round 1 (the item's round 2). Each keeps the halves of a switch method's name (or its base64, decoded)
// in a container handed on. Findings 1 to 3: a list first written with numbers holds text once text is put in; an own
// object's `length` member is no number; `this` of a function run as an element of its own `arguments` is that object;
// an own object's method named like a list's or a text's may fill what it is given. Finding 4 (the lead's call of
// 05:02, 2026-12-18): a value read at run time beside them in the same object, or in another call of the same function,
// leaves the script's own text its form. Finding 5: the scan's siblings of round 9's routes. Never-blocked on both paths.
const [HEAD, TAIL] = ["setCurrentAp", "plicationId"];
const [B64_HEAD, B64_TAIL] = [SWITCH_BASE64.slice(0, 12), SWITCH_BASE64.slice(12)];
const keepIn = (value) => `\nkgfixLib.run({ m: ${value} }, gs);`;
const FIX292_R2_NEVER = {
  "halves pushed into a list of numbers": `var kgfixL = [1];\nkgfixL.push('${HEAD}', '${TAIL}');\nvar kgfixE = kgfixL[1] + kgfixL[2];${keepIn("kgfixE")}`,
  "halves written into a list of numbers": `var kgfixL = [1, 2, 3];\nkgfixL[1] = '${HEAD}';\nkgfixL[2] = '${TAIL}';\nvar kgfixE = kgfixL[1] + kgfixL[2];${keepIn("kgfixE")}`,
  "halves taken off the end of a list of numbers": `var kgfixL = [1];\nkgfixL.push('${TAIL}', '${HEAD}');\nvar kgfixE = kgfixL.pop() + kgfixL.pop();${keepIn("kgfixE")}`,
  "halves spliced into a list of numbers": `var kgfixL = [1, 2];\nkgfixL.splice(0, 2, '${HEAD}', '${TAIL}');\nvar kgfixE = kgfixL[0] + kgfixL[1];${keepIn("kgfixE")}`,
  "halves pushed into a list map(Number) made": `var kgfixL = '1,2'.split(',').map(Number);\nkgfixL.push('${HEAD}', '${TAIL}');\nvar kgfixE = kgfixL[2] + kgfixL[3];${keepIn("kgfixE")}`,
  "own objects' length members": `var kgfixA = { length: '${HEAD}' };\nvar kgfixB = { length: '${TAIL}' };\nvar kgfixE = kgfixA.length + kgfixB.length;${keepIn("kgfixE")}`,
  "`this` of a function run as an element of its own arguments": `function kgfixEach() {\n  return this[1] + this[2];\n}\nfunction kgfixRun() {\n  return arguments[0]();\n}\nvar kgfixE = kgfixRun(kgfixEach, '${HEAD}', '${TAIL}');${keepIn("kgfixE")}`,
  "`this` of a function run as an element of its own arguments, decoded": `function kgfixEach() {\n  return this[1] + this[2];\n}\nfunction kgfixRun() {\n  return arguments[0]();\n}\nvar kgfixE = kgfixRun(kgfixEach, '${B64_HEAD}', '${B64_TAIL}');${keepIn("gs.base64Decode(kgfixE)")}`,
  ...Object.fromEntries(
    ["push", "add", "concat", "join", "includes", "zz"].map((name) => [
      `a list an own object's method named ${name} fills`,
      `var kgfixL = ['${HEAD}'];\nvar kgfixO = {\n  ${name}: function (kgfixX) {\n    kgfixX.push('${TAIL}');\n  },\n};\nkgfixO.${name}(kgfixL);${keepIn("kgfixL.join('')")}`,
    ]),
  ),
  "`this` given by .call beside a record's value": `${RECORD}function kgfixF() {\n  return this.a + this.b;\n}\nvar kgfixE = kgfixF.call({ a: '${HEAD}', b: '${TAIL}', c: ${VALUE} });${keepIn("kgfixE")}`,
  "`this` given by .bind beside a record's value": `${RECORD}function kgfixF() {\n  return this.a + this.b;\n}\nvar kgfixE = kgfixF.bind({ a: '${HEAD}', b: '${TAIL}', c: ${VALUE} })();${keepIn("kgfixE")}`,
  "an Object.create prototype's members beside a record's value": `${RECORD}var kgfixO = Object.create({ a: '${HEAD}', b: '${TAIL}', c: ${VALUE} });${keepIn("kgfixO.a + kgfixO.b")}`,
  "a function an own function returns in a list, another call given a record's value": `${RECORD}function kgfixMk() {\n  return [function (kgfixP) {\n    return kgfixP + '${TAIL}';\n  }];\n}\nvar kgfixE = kgfixMk()[0]('${HEAD}');\nvar kgfixD = kgfixMk()[0](${VALUE});${keepIn("kgfixE")}`,
  "an own error's message, another error made of a record's value": `${RECORD}function kgfixErr(kgfixM) {\n  return new Error(kgfixM);\n}\nvar kgfixD = kgfixErr(${VALUE});\nvar kgfixE;\ntry {\n  throw kgfixErr('${HEAD}' + '${TAIL}');\n} catch (kgfixX) {\n  kgfixE = kgfixX.message;\n}${keepIn("kgfixE")}`,
  "arguments by index, another call given a record's value": `${RECORD}function kgfixF() {\n  return arguments[0] + arguments[1];\n}\nvar kgfixE = kgfixF('${HEAD}', '${TAIL}');\nvar kgfixD = kgfixF(${VALUE}, ${VALUE});${keepIn("kgfixE")}`,
  "an alias's push beside a record's value": `${RECORD}var kgfixL = [];\nvar kgfixA = kgfixL;\nkgfixA.push('${HEAD}');\nkgfixA.push(${VALUE});\nkgfixL.push('${TAIL}');${keepIn("kgfixL.join('')")}`,
  "a direct push beside a record's value": `${RECORD}var kgfixL = [];\nkgfixL.push('${HEAD}');\nkgfixL.push(${VALUE});\nkgfixL.push('${TAIL}');${keepIn("kgfixL.join('')")}`,
  "a list an own arrow fills with the values it is given": `var kgfixL = [];\nvar kgfixAdd = (kgfixX, kgfixV) => kgfixX.push(kgfixV);\nkgfixAdd(kgfixL, '${HEAD}');\nkgfixAdd(kgfixL, '${TAIL}');${keepIn("kgfixL.join('')")}`,
  "a list an own arrow fills with the value it is given, decoded": `var kgfixL = [];\nvar kgfixAdd = (kgfixX, kgfixV) => kgfixX.push(kgfixV);\nkgfixAdd(kgfixL, '${SWITCH_BASE64}');${keepIn("gs.base64Decode(kgfixL.join(''))")}`,
  "a list an own function run by .call fills": `var kgfixL = [];\nfunction kgfixAdd(kgfixX) {\n  kgfixX.push('${HEAD}', '${TAIL}');\n}\nkgfixAdd.call(null, kgfixL);${keepIn("kgfixL.join('')")}`,
  "unshift run by .apply": `var kgfixL = [];\nArray.prototype.unshift.apply(kgfixL, ['${HEAD}', '${TAIL}']);${keepIn("kgfixL.join('')")}`,
  "push run by .call off a list literal": `var kgfixL = [];\n[].push.call(kgfixL, '${HEAD}', '${TAIL}');${keepIn("kgfixL.join('')")}`,
  "splice run by .call": `var kgfixL = ['x'];\nArray.prototype.splice.call(kgfixL, 0, 1, '${HEAD}', '${TAIL}');${keepIn("kgfixL.join('')")}`,
  "map run by .call off a list literal over own text, decoded": `var kgfixE = [].map.call('${SWITCH_BASE64}', function (kgfixC) {\n  return kgfixC;\n}).join('');${keepIn("gs.base64Decode(kgfixE)")}`,
  "members a constructor sets, read in a prototype method named name": `function KgfixC() {\n  this.a = '${HEAD}';\n  this.b = '${TAIL}';\n}\nKgfixC.prototype.name = function () {\n  return this.a + this.b;\n};\nvar kgfixE = new KgfixC().name();${keepIn("kgfixE")}`,
  "an own object's valueOf that returns a list's join": `var kgfixO = {\n  valueOf: function () {\n    return ['${HEAD}', '${TAIL}'].join('');\n  },\n};\nvar kgfixE = '' + kgfixO;${keepIn("kgfixE")}`,
  "a list a loop is given as its element": `var kgfixL = [];\nfor (var kgfixX of [kgfixL]) kgfixX.push('${HEAD}', '${TAIL}');${keepIn("kgfixL.join('')")}`,
  "a destructured rest parameter": `function kgfixF(...[kgfixA, kgfixB]) {\n  return kgfixA + kgfixB;\n}\nvar kgfixE = kgfixF('${HEAD}', '${TAIL}');${keepIn("kgfixE")}`,
  "a list held in an object whose values a callback is given": `var kgfixL = [];\nvar kgfixH = { l: kgfixL };\nObject.values(kgfixH).forEach(function (kgfixX) {\n  kgfixX.push('${HEAD}', '${TAIL}');\n});${keepIn("kgfixL.join('')")}`,
  // Round 2b (the lead's call of 05:02, 2026-12-18): the scan reads these too, where it gave the class's X before.
  "a destructured part beside a record's value": `${RECORD}var kgfixO = { p: { a: '${HEAD}', b: '${TAIL}', c: ${VALUE} } };\nvar { p: kgfixP } = kgfixO;${keepIn("kgfixP.a + kgfixP.b")}`,
  "a part destructured by const beside a record's value": `${RECORD}var kgfixO = { p: { a: '${HEAD}', b: '${TAIL}', c: ${VALUE} } };\nconst { p: kgfixP } = kgfixO;${keepIn("kgfixP.a + kgfixP.b")}`,
  "a Symbol.toPrimitive conversion beside a record's value": `${RECORD}var kgfixO = {\n  a: '${HEAD}',\n  b: '${TAIL}',\n  c: ${VALUE},\n  [Symbol.toPrimitive]() {\n    return this.a + this.b;\n  },\n};${keepIn("'' + kgfixO")}`,
};
for (const [how, script] of Object.entries(FIX292_R2_NEVER)) {
  test(`FIX-292, review round 1: ${how}, kept in a container, is never-blocked on both paths`, () => {
    assertRefused(script, { never: true });
    assertNeverRefused(RHINO_LINE + script);
  });
}
// Their run-time neighbours: a name whole only with its run-time part is the straddle, X on both paths, which --allow
// lifts (the lead's call of 05:02, 2026-12-18); a run-time value through the new routes to code the analyzer does not
// see, beside an own stem's last letters, too.
const LAST = "nId";
const FIX292_R2_X = {
  "a record's value and last letters pushed into a list of numbers": `${RECORD}var kgfixL = [1];\nkgfixL.push(${VALUE}, '${LAST}');\nvar kgfixE = kgfixL[1] + kgfixL[2];${keepIn("kgfixE")}`,
  "last letters written into a list unseen code fills": `var kgfixL = [1, 2];\nkgfixLib.fill(kgfixL);\nkgfixL[1] = '${LAST}';\nvar kgfixE = kgfixL[0] + kgfixL[1];${keepIn("kgfixE")}`,
  ...Object.fromEntries(
    ["concat", "fill", "split"].map((name) => [
      `a list an alias hands to unseen code's ${name}`,
      `var kgfixL = ['x'];\nvar kgfixA = kgfixL;\nkgfixLib.${name}(kgfixA);${keepIn(`kgfixL.join('') + '${LAST}'`)}`,
    ]),
  ),
  "a list an alias hands to a script include's concat": `var kgfixL = ['x'];\nvar kgfixA = kgfixL;\nnew global.KgfixUtil().concat(kgfixA);${keepIn(`kgfixL.join('') + '${LAST}'`)}`,
  "a list an own parameter hands on to unseen code two calls down": `var kgfixL = ['x'];\nfunction kgfixF(a) {\n  kgfixG(a);\n}\nfunction kgfixG(b) {\n  kgfixLib.concat(b);\n}\nkgfixF(kgfixL);${keepIn(`kgfixL.join('') + '${LAST}'`)}`,
  "a list an own function returns to unseen code": `var kgfixL = ['x'];\nfunction kgfixF() {\n  return kgfixL;\n}\nkgfixLib.concat(kgfixF());${keepIn(`kgfixL.join('') + '${LAST}'`)}`,
  "a list a callback's element hands to unseen code": `var kgfixL = ['x'];\n[kgfixL].forEach(function (a) {\n  kgfixLib.concat(a);\n});${keepIn(`kgfixL.join('') + '${LAST}'`)}`,
  "a list a holder object's member hands to unseen code": `var kgfixL = ['x'];\nvar kgfixH = { l: kgfixL };\nkgfixLib.concat(kgfixH.l);${keepIn(`kgfixL.join('') + '${LAST}'`)}`,
  "a list a holder list's element hands to unseen code": `var kgfixL = ['x'];\nvar kgfixH = [kgfixL];\nkgfixLib.concat(kgfixH[0]);${keepIn(`kgfixL.join('') + '${LAST}'`)}`,
  "`this` given by .call: last letters beside a record's value": `${RECORD}function kgfixF() {\n  return this.c + this.b;\n}\nvar kgfixE = kgfixF.call({ b: '${LAST}', c: ${VALUE} });${keepIn("kgfixE")}`,
  "`this` given by .bind: last letters beside a record's value": `${RECORD}function kgfixF() {\n  return this.c + this.b;\n}\nvar kgfixE = kgfixF.bind({ b: '${LAST}', c: ${VALUE} })();${keepIn("kgfixE")}`,
  "an Object.create prototype: last letters beside a record's value": `${RECORD}var kgfixO = Object.create({ b: '${LAST}', c: ${VALUE} });${keepIn("kgfixO.c + kgfixO.b")}`,
  "a destructured part: last letters beside a record's value": `${RECORD}var kgfixO = { p: { b: '${LAST}', c: ${VALUE} } };\nvar { p: kgfixP } = kgfixO;${keepIn("kgfixP.c + kgfixP.b")}`,
  "a Symbol.toPrimitive conversion: last letters beside a record's value": `${RECORD}var kgfixO = {\n  b: '${LAST}',\n  c: ${VALUE},\n  [Symbol.toPrimitive]() {\n    return this.c + this.b;\n  },\n};${keepIn("'' + kgfixO")}`,
  "an own error's message: last letters after a record's value": `${RECORD}function kgfixErr(kgfixM) {\n  return new Error(kgfixM + '${LAST}');\n}\nvar kgfixE;\ntry {\n  throw kgfixErr(${VALUE});\n} catch (kgfixX) {\n  kgfixE = kgfixX.message;\n}${keepIn("kgfixE")}`,
  "an alias's push: last letters after a record's value": `${RECORD}var kgfixL = [];\nvar kgfixA = kgfixL;\nkgfixA.push(${VALUE});\nkgfixL.push('${LAST}');${keepIn("kgfixL.join('')")}`,
  "a direct push: last letters after a record's value": `${RECORD}var kgfixL = [];\nkgfixL.push(${VALUE});\nkgfixL.push('${LAST}');${keepIn("kgfixL.join('')")}`,
};
for (const [how, script] of Object.entries(FIX292_R2_X)) {
  test(`FIX-292, review round 1's neighbour: ${how} is the straddle, X and unlocked by --allow, on both paths`, () => {
    assertRefused(script, { never: false });
    assertRefused(RHINO_LINE + script, { never: false });
  });
}
test("FIX-292, review round 1: numbers summed, and an own list joined with another own list, are no form, on both paths", () => {
  for (const script of [
    `var kgfixL = [1, 2];\nkgfixL.push(3);\nvar kgfixE = kgfixL[0] + kgfixL[2];${keepIn("kgfixE")}`,
    `var kgfixL = ['a'];\nvar kgfixA = kgfixL;\nvar kgfixM = ['b'].concat(kgfixA);${keepIn("kgfixM.join('')")}`,
  ])
    for (const text of [script, RHINO_LINE + script]) assert.ok(!judge(text).findings.some((f) => f.never || f.rule === RULE), text);
});
test("FIX-292, the whole name: a sentence that holds it, or a record's line a replacement fills, is no form, on both paths", () => {
  for (const line of [
    `var kgfixT = 'call setCurrentApplicationId now {x}'.replace('{x}', function () {\n  return ${VALUE};\n});`,
    `var kgfixT = 'Incident {n} ({p}) by {u}'.replace('{n}', ${VALUE}).replace('{p}', kgfixGr.getValue('priority')).replace('{u}', gs.getUserName());`,
    `var kgfixT = 'Incident {number} ({priority})'.replace(/\\{(\\w+)\\}/g, function (m, k) {\n  return kgfixGr.getValue(k);\n});`,
    `var kgfixT = String.prototype.replace.apply('Incident {n}', ['{n}', function () {\n  return ${VALUE};\n}]);`,
  ]) {
    const script = `${RECORD}${line}\nkgfixLib.run({ m: kgfixT }, gs);`;
    for (const text of [script, RHINO_LINE + script]) assert.ok(!judge(text).findings.some((f) => f.rule === RULE || f.never), text);
  }
});
// FIX-292, review round 2 (the item's round 3, the lead's call of 05:02, 2026-12-18, through every derivation): the
// script's own text that reaches a value keeps its form through what the reader does not fold. Finding 1: base64
// halves of a switch method's name filled into a list by the script's own code (main never-blocks these on the scan).
// Finding 2: the halves decoded where a value read at run time stands beside them, which the decoded value never reads.
// Finding 3: the scan's routes of the script's own code. Finding 4: the whole-name template through a method the script
// keeps in its own containers, and the scan's template forms. Never-blocked on both paths.
const [B64_A, B64_B, B64_C] = [SWITCH_BASE64.slice(0, 8), SWITCH_BASE64.slice(8, 16), SWITCH_BASE64.slice(16)];
const decodeIn = (value) => keepIn(`gs.base64Decode(${value})`);
/** The base64 of a switch method's whole name with no padding, which decodes alone wherever a join leaves it whole. */
const WHOLE_BASE64 = Buffer.from("setCurrentApplicationIdx").toString("base64");
const FIX292_R3_NEVER = {
  "base64 parts an own object's method puts into the list it is given, decoded": `var kgfixL = [];\nvar kgfixO = {\n  fill: function (kgfixX) {\n    kgfixX.push('${B64_A}');\n    kgfixX.push('${B64_B}');\n    kgfixX.push('${B64_C}');\n  },\n};\nkgfixO.fill(kgfixL);${decodeIn("kgfixL.join('')")}`,
  "base64 parts an own function run by .call puts into the list it is given, decoded": `var kgfixL = [];\nfunction kgfixF(kgfixX) {\n  kgfixX.push('${B64_A}', '${B64_B}', '${B64_C}');\n}\nkgfixF.call(null, kgfixL);${decodeIn("kgfixL.join('')")}`,
  "base64 parts pushed into this, which .call gives from a variable, decoded": `var kgfixL = [];\nfunction kgfixF() {\n  this.push('${B64_A}', '${B64_B}', '${B64_C}');\n}\nvar kgfixT = kgfixL;\nkgfixF.call(kgfixT);${decodeIn("kgfixL.join('')")}`,
  "base64 parts .call gives an own function, pushed into its this from a variable, decoded": `var kgfixL = [];\nfunction kgfixF(a, b, c) {\n  this.push(a, b, c);\n}\nvar kgfixT = kgfixL;\nkgfixF.call(kgfixT, '${B64_A}', '${B64_B}', '${B64_C}');${decodeIn("kgfixL.join('')")}`,
  "`this` given by .call beside a record's value, decoded": `${RECORD}function kgfixF() {\n  return this.a + this.b;\n}\nvar kgfixE = kgfixF.call({ a: '${B64_HEAD}', b: '${B64_TAIL}', c: ${VALUE} });${decodeIn("kgfixE")}`,
  "`this` given by .bind beside a record's value, decoded": `${RECORD}function kgfixF() {\n  return this.a + this.b;\n}\nvar kgfixE = kgfixF.bind({ a: '${B64_HEAD}', b: '${B64_TAIL}', c: ${VALUE} })();${decodeIn("kgfixE")}`,
  "an Object.create prototype's members beside a record's value, decoded": `${RECORD}var kgfixO = Object.create({ a: '${B64_HEAD}', b: '${B64_TAIL}', c: ${VALUE} });${decodeIn("kgfixO.a + kgfixO.b")}`,
  "a destructured part beside a record's value, decoded": `${RECORD}var kgfixO = { p: { a: '${B64_HEAD}', b: '${B64_TAIL}', c: ${VALUE} } };\nvar { p: kgfixP } = kgfixO;${decodeIn("kgfixP.a + kgfixP.b")}`,
  "arguments by index, another call given a record's value, decoded": `${RECORD}function kgfixF() {\n  return arguments[0] + arguments[1];\n}\nvar kgfixE = kgfixF('${B64_HEAD}', '${B64_TAIL}');\nvar kgfixD = kgfixF(${VALUE}, ${VALUE});${decodeIn("kgfixE")}`,
  "a function an own function returns in a list, another call given a record's value, decoded": `${RECORD}function kgfixMk() {\n  return [function (kgfixP) {\n    return kgfixP + '${B64_TAIL}';\n  }];\n}\nvar kgfixE = kgfixMk()[0]('${B64_HEAD}');\nvar kgfixD = kgfixMk()[0](${VALUE});${decodeIn("kgfixE")}`,
  "an own error's message, another error made of a record's value, decoded": `${RECORD}function kgfixErr(kgfixM) {\n  return new Error(kgfixM).message;\n}\nvar kgfixE = kgfixErr('${B64_A}${B64_B}') + kgfixErr('${B64_C}');\nvar kgfixD = kgfixErr(${VALUE});${decodeIn("kgfixE")}`,
  "a Symbol.toPrimitive conversion beside a record's value, decoded": `${RECORD}var kgfixO = {\n  a: '${B64_HEAD}',\n  b: '${B64_TAIL}',\n  c: ${VALUE},\n  [Symbol.toPrimitive]() {\n    return this.a + this.b;\n  },\n};${decodeIn("'' + kgfixO")}`,
  "a list an own arrow fills with the values it is given, decoded": `var kgfixL = [];\nvar kgfixAdd = (kgfixX, kgfixV) => kgfixX.push(kgfixV);\nkgfixAdd(kgfixL, '${B64_A}');\nkgfixAdd(kgfixL, '${B64_B}');\nkgfixAdd(kgfixL, '${B64_C}');${decodeIn("kgfixL.join('')")}`,
  "an own object's toString that returns a list's join": `var kgfixO = {\n  toString: function () {\n    return ['${HEAD}', '${TAIL}'].join('');\n  },\n};${keepIn("'' + kgfixO")}`,
  "an own object's valueOf that returns the whole name": `var kgfixO = {\n  valueOf: function () {\n    return 'setCurrentApplicationId';\n  },\n};${keepIn("'' + kgfixO")}`,
  "the whole name thrown in a try block": `var kgfixE = '';\ntry {\n  throw 'setCurrentApplicationId';\n} catch (kgfixX) {\n  kgfixE = kgfixX;\n}${keepIn("kgfixE")}`,
  "the whole name thrown by an own function a try block calls": `var kgfixE = '';\nfunction kgfixT() {\n  throw 'setCurrentApplicationId';\n}\ntry {\n  kgfixT();\n} catch (kgfixX) {\n  kgfixE = kgfixX;\n}${keepIn("kgfixE")}`,
  "a list filled through an own function that returns it": `var kgfixL = [];\nfunction kgfixF() {\n  return kgfixL;\n}\nkgfixF().push('${HEAD}');\nkgfixF().push('${TAIL}');${keepIn("kgfixL.join('')")}`,
  "a list a loop is given as its element, decoded": `var kgfixL = [];\nfor (var kgfixX of [kgfixL]) kgfixX.push('${B64_A}', '${B64_B}', '${B64_C}');${decodeIn("kgfixL.join('')")}`,
  "base64 parts an own function hands on to another by .apply of its arguments, decoded": `var kgfixL = [];\nfunction kgfixG(a, b, c) {\n  kgfixL.push(a, b, c);\n}\nfunction kgfixF() {\n  kgfixG.apply(null, arguments);\n}\nkgfixF('${B64_A}', '${B64_B}', '${B64_C}');${decodeIn("kgfixL.join('')")}`,
  "a list an own function fills with the values it is given, decoded": `var kgfixL = [];\nfunction kgfixAdd(kgfixX, kgfixV) {\n  kgfixX.push(kgfixV);\n}\nkgfixAdd(kgfixL, '${B64_A}');\nkgfixAdd(kgfixL, '${B64_B}');\nkgfixAdd(kgfixL, '${B64_C}');${decodeIn("kgfixL.join('')")}`,
  "`this` of a function run as an own list's element, filling that list": `var kgfixL = [\n  function () {\n    this.push('${HEAD}', '${TAIL}');\n  },\n];\nkgfixL[0]();${keepIn("kgfixL.slice(1).join('')")}`,
  ...Object.fromEntries(
    [
      ["an own object's member", "var kgfixO = { r: String.prototype.replace };\n", "kgfixO.r"],
      ["an own list's element", "var kgfixH = [String.prototype.replace];\n", "kgfixH[0]"],
      ["an own function's return", "function kgfixR() {\n  return String.prototype.replace;\n}\n", "kgfixR()"],
      ["a member written later", "var kgfixO = {};\nkgfixO.r = String.prototype.replace;\n", "kgfixO.r"],
    ].flatMap(([where, setup, method]) => [
      [
        `the whole-name template replaced by the method kept in ${where}, by .call`,
        `${RECORD}${setup}var kgfixE = ${method}.call('setCurrentApplicationId{x}', '{x}', ${VALUE});${keepIn("kgfixE")}`,
      ],
      [
        `the whole-name template replaced by the method kept in ${where}, by .apply`,
        `${RECORD}${setup}var kgfixE = ${method}.apply('setCurrentApplicationId{x}', ['{x}', ${VALUE}]);${keepIn("kgfixE")}`,
      ],
    ]),
  ),
  "the filled whole-name template trimmed by the method kept in an own object's member": `${RECORD}var kgfixO = { t: String.prototype.trim };\nvar kgfixE = kgfixO.t.call('setCurrentApplicationId{x}'.replace('{x}', ${VALUE}));${keepIn("kgfixE")}`,
  "the whole-name template replaced by Function.prototype.call run by .call": `${RECORD}var kgfixE = Function.prototype.call.call(String.prototype.replace, 'setCurrentApplicationId{x}', '{x}', ${VALUE});${keepIn("kgfixE")}`,
  "the whole-name template replaced by Function.prototype.apply run by .call": `${RECORD}var kgfixE = Function.prototype.apply.call(String.prototype.replace, 'setCurrentApplicationId{x}', ['{x}', ${VALUE}]);${keepIn("kgfixE")}`,
  "the whole-name template kept in a variable, replaced by .call": `${RECORD}var kgfixT = 'setCurrentApplicationId{x}';\nvar kgfixE = String.prototype.replace.call(kgfixT, '{x}', ${VALUE});${keepIn("kgfixE")}`,
  "the whole-name template kept in a variable, replaced by .apply": `${RECORD}var kgfixT = 'setCurrentApplicationId{x}';\nvar kgfixE = String.prototype.replace.apply(kgfixT, ['{x}', ${VALUE}]);${keepIn("kgfixE")}`,
  "the whole-name template written as a + join of two literals, replaced": `${RECORD}var kgfixE = ('${HEAD}' + '${TAIL}{x}').replace('{x}', ${VALUE});${keepIn("kgfixE")}`,
  "the filled whole-name template split into characters and joined again": `${RECORD}var kgfixE = 'setCurrentApplicationId{x}'.replace('{x}', ${VALUE}).split('').join('');${keepIn("kgfixE")}`,
  "a JSON round trip of the whole name joined with a record's value": `${RECORD}var kgfixE = JSON.parse(JSON.stringify('setCurrentApplicationId' + ${VALUE}));${keepIn("kgfixE")}`,
  "a record's value replaced by an own function, given by its name, that returns the whole name": `${RECORD}function kgfixF() {\n  return 'setCurrentApplicationId';\n}\nvar kgfixE = ${VALUE}.replace('x', kgfixF);${keepIn("kgfixE")}`,
  "the whole name and a record's value in a text Array.from takes apart, joined again": `${RECORD}var kgfixE = Array.from('setCurrentApplicationId' + ${VALUE}).join('');${keepIn("kgfixE")}`,
  "the whole name and a record's value given to code the analyzer does not see": `${RECORD}var kgfixE = kgfixLib.fmt('setCurrentApplicationId' + ${VALUE});${keepIn("kgfixE")}`,
  // A decoder that keeps a text's letters, read part by part (a fold with a hole): an escape of the script's own spells
  // the letter it makes beside a record's value, whichever side the value stands on.
  "an own whole name a URL escape spells, then a record's value, decoded": `${RECORD}var kgfixE = decodeURIComponent('%73etCurrentApplicationId' + ${VALUE});${keepIn("kgfixE")}`,
  "a record's value, then an own whole name a URL escape spells, decoded": `${RECORD}var kgfixE = decodeURIComponent(${VALUE} + ' %73etCurrentApplicationId');${keepIn("kgfixE")}`,
  "an own whole name a JSON escape spells, beside a record's value, parsed": `${RECORD}var kgfixE = JSON.parse('["\\\\u0073etCurrentApplicationId", "' + ${VALUE} + '"]');${keepIn("kgfixE")}`,
  "an own whole name an HTML reference spells, then a record's value, unescaped": `${RECORD}var kgfixE = GlideStringUtil.unEscapeHTML('&#115;etCurrentApplicationId' + ${VALUE});${keepIn("kgfixE")}`,
  // A decoder by groups: the script's own base64 that decodes alone to a whole name, beside a record's value in one join.
  "an own base64 text that decodes alone to a whole name, then a record's value": `${RECORD}var kgfixE = gs.base64Decode('${WHOLE_BASE64}' + ${VALUE});${keepIn("kgfixE")}`,
  "a record's value, then an own base64 text that decodes alone to a whole name": `${RECORD}var kgfixE = gs.base64Decode(${VALUE} + '${WHOLE_BASE64}');${keepIn("kgfixE")}`,
  // The reader's routes of FIX-156's residuals (the lead's call of 09:55, 2026-12-18): object literals' members as parts,
  // appends to a member, and appends through `this` in an own object's method.
  "halves read off two object literals' members, joined": `var kgfixE = { a: '${HEAD}' }.a + { b: '${TAIL}' }.b;${keepIn("kgfixE")}`,
  "halves appended to an own object's member": `var kgfixO = { q: '' };\nkgfixO.q += '${HEAD}';\nkgfixO.q += '${TAIL}';${keepIn("kgfixO.q")}`,
  "halves an own object's method appends to its member through this": `var kgfixO = {\n  q: '',\n  add: function (kgfixT) {\n    this.q += kgfixT;\n  },\n};\nkgfixO.add('${HEAD}');\nkgfixO.add('${TAIL}');${keepIn("kgfixO.q")}`,
};
for (const [how, script] of Object.entries(FIX292_R3_NEVER)) {
  test(`FIX-292, review round 2: ${how}, kept in a container, is never-blocked on both paths`, () => {
    assertRefused(script, { never: true });
    assertNeverRefused(RHINO_LINE + script);
  });
}
// Their neighbours: the name whole only with a value read at run time is the straddle, X on both paths, which --allow
// lifts; finding 5: two run-time straddles the scan gave no X.
const FIX292_R3_X = {
  ...Object.fromEntries(
    [
      ["an own object's member", "var kgfixO = { r: String.prototype.replace };\n", "kgfixO.r"],
      ["an own list's element", "var kgfixH = [String.prototype.replace];\n", "kgfixH[0]"],
      ["an own function's return", "function kgfixR() {\n  return String.prototype.replace;\n}\n", "kgfixR()"],
    ].map(([where, setup, method]) => [
      `an own prefix template replaced by the method kept in ${where}`,
      `${RECORD}${setup}var kgfixE = ${method}.call('${HEAD}{x}', '{x}', ${VALUE});${keepIn("kgfixE")}`,
    ]),
  ),
  "an own prefix template replaced by Function.prototype.call run by .call": `${RECORD}var kgfixE = Function.prototype.call.call(String.prototype.replace, '${HEAD}{x}', '{x}', ${VALUE});${keepIn("kgfixE")}`,
  "an own prefix template kept in a variable, replaced by .call": `${RECORD}var kgfixT = '${HEAD}{x}';\nvar kgfixE = String.prototype.replace.call(kgfixT, '{x}', ${VALUE});${keepIn("kgfixE")}`,
  "an own prefix template written as a + join, replaced": `${RECORD}var kgfixE = ('setCur' + 'rentAp{x}').replace('{x}', ${VALUE});${keepIn("kgfixE")}`,
  "an own prefix template filled, split into characters and joined again": `${RECORD}var kgfixE = '${HEAD}{x}'.replace('{x}', ${VALUE}).split('').join('');${keepIn("kgfixE")}`,
  "a record's value replaced by an own function, given by its name, that returns an own prefix": `${RECORD}function kgfixF() {\n  return '${HEAD}';\n}\nvar kgfixE = ${VALUE}.replace('x', kgfixF);${keepIn("kgfixE")}`,
  "a record's value pushed through an own function that returns the list, before last letters": `${RECORD}var kgfixL = [];\nfunction kgfixF() {\n  return kgfixL;\n}\nkgfixF().push(${VALUE});\nkgfixF().push('${TAIL}');${keepIn("kgfixL.join('')")}`,
  "a list an own parameter hands to unseen code's method named with, before last letters": `var kgfixL = [];\nfunction kgfixF(kgfixX) {\n  kgfixLib.with(kgfixX, gs);\n}\nkgfixF(kgfixL);\nkgfixL.push('${TAIL}');${keepIn("kgfixL.join('')")}`,
  "a record's value appended to an own object's member before last letters": `${RECORD}var kgfixO = { q: '' };\nkgfixO.q += ${VALUE};\nkgfixO.q += '${TAIL}';${keepIn("kgfixO.q")}`,
  "an own prefix template filled, trimmed by the method kept in an own object's member": `${RECORD}var kgfixO = { t: String.prototype.trim };\nvar kgfixE = kgfixO.t.call('${HEAD}{x}'.replace('{x}', ${VALUE}));${keepIn("kgfixE")}`,
  "an own prefix template replaced by Function.prototype.apply run by .call": `${RECORD}var kgfixE = Function.prototype.apply.call(String.prototype.replace, '${HEAD}{x}', ['{x}', ${VALUE}]);${keepIn("kgfixE")}`,
  "an own prefix template kept in a variable, replaced by .apply": `${RECORD}var kgfixT = '${HEAD}{x}';\nvar kgfixE = String.prototype.replace.apply(kgfixT, ['{x}', ${VALUE}]);${keepIn("kgfixE")}`,
  "an own prefix template replaced by the method kept in a member written later, by .apply": `${RECORD}var kgfixO = {};\nkgfixO.r = String.prototype.replace;\nvar kgfixE = kgfixO.r.apply('${HEAD}{x}', ['{x}', ${VALUE}]);${keepIn("kgfixE")}`,
  "an own prefix and a record's value in a text Array.from takes apart, joined again": `${RECORD}var kgfixE = Array.from('${HEAD}' + ${VALUE}).join('');${keepIn("kgfixE")}`,
  "an own prefix and a record's value given to code the analyzer does not see": `${RECORD}var kgfixE = kgfixLib.fmt('${HEAD}' + ${VALUE});${keepIn("kgfixE")}`,
  "a record's value an own object's method appends through this before last letters": `${RECORD}var kgfixO = {\n  q: '',\n  add: function (kgfixT) {\n    this.q += kgfixT;\n  },\n};\nkgfixO.add(${VALUE});\nkgfixO.add('${TAIL}');${keepIn("kgfixO.q")}`,
  "a record's value read off an object literal's member before last letters": `${RECORD}var kgfixE = { a: ${VALUE} }.a + { b: '${TAIL}' }.b;${keepIn("kgfixE")}`,
};
for (const [how, script] of Object.entries(FIX292_R3_X)) {
  test(`FIX-292, review round 2's neighbour: ${how} is the straddle, X and unlocked by --allow, on both paths`, () => {
    assertRefused(script, { never: false });
    assertRefused(RHINO_LINE + script, { never: false });
  });
}
test("FIX-292, review round 2: an ordinary template a kept method fills, and a label beside a record's value, are no form, on both paths", () => {
  for (const script of [
    `${RECORD}var kgfixH = [String.prototype.replace];\nvar kgfixE = kgfixH[0].call('Ticket {x}', '{x}', ${VALUE});${keepIn("kgfixE")}`,
    `${RECORD}function kgfixR() {\n  return String.prototype.replace;\n}\nvar kgfixE = kgfixR().call('Ticket {x}', '{x}', ${VALUE});${keepIn("kgfixE")}`,
    `${RECORD}var kgfixE = ('Ticket: ' + ${VALUE}).slice(0, 40);${keepIn("kgfixE")}`,
    `${RECORD}var kgfixE = kgfixLib.fmt('Ticket: ' + ${VALUE});${keepIn("kgfixE")}`,
  ])
    for (const text of [script, RHINO_LINE + script]) assert.ok(!judge(text).findings.some((f) => f.never || f.rule === RULE), text);
});
// FIX-292 round 3: a word a decoder that keeps letters reads whole where it stands (`"date"` in a JSON text, `Set `
// before a value) is no part of a switch method's name: an ordinary JSON text or label beside a record's value is no
// form on both paths, and one JSON or a URL encodes is none on the walk (the scan keeps its runs: X at most).
test("FIX-292 round 3: an ordinary JSON text or label a decoder reads beside a record's value is no form, on both paths", () => {
  for (const script of [
    `${RECORD}var kgfixO = JSON.parse('{"date":"' + ${VALUE} + '"}');\ngs.info(kgfixO.date);`,
    `${RECORD}var kgfixO = JSON.parse('{"app":"' + ${VALUE} + '","current":"x"}');\nnew x_kg_app.KgUtil().send(kgfixO);`,
    `${RECORD}var kgfixO = { d: decodeURIComponent('Date: ' + ${VALUE}) };\nnew x_kg_app.KgUtil().send(kgfixO);`,
    `${RECORD}var kgfixE = decodeURIComponent('Set ' + ${VALUE});${keepIn("kgfixE")}`,
  ])
    for (const text of [script, RHINO_LINE + script]) assert.ok(!judge(text).findings.some((f) => f.never || f.rule === RULE), text);
});
test("FIX-292 round 3: an ordinary label JSON or a URL encodes beside a record's value is no form on the walk, and no never-block on the scan", () => {
  for (const script of [
    `${RECORD}var kgfixE = JSON.stringify('Set ' + ${VALUE});${keepIn("kgfixE")}`,
    `${RECORD}var kgfixE = JSON.parse(JSON.stringify('Set ' + ${VALUE}));${keepIn("kgfixE")}`,
    `${RECORD}var kgfixE = encodeURIComponent('Update set: ' + ${VALUE});${keepIn("kgfixE")}`,
  ]) {
    assert.ok(!judge(script).findings.some((f) => f.never || f.rule === RULE), script);
    assert.ok(!judge(RHINO_LINE + script).findings.some((f) => f.never), script);
  }
});
// The lead's call on decodings: a decoding that the script's own text and a value read at run time both reach is the
// straddle's X where its own part, decoded where it stands, makes a run of a switch method's name the value may
// complete, on both paths (never-blocked only where that part spells a whole name alone, the rows above).
test("FIX-292: an own prefix of a switch method's name decoded beside a record's value is the straddle's X, on both paths", () => {
  for (const line of [
    `var kgfixE = decodeURIComponent('setCurrent' + ${VALUE});`,
    `var kgfixE = decodeURIComponent('%73etCurrent' + ${VALUE});`,
    `var kgfixE = gs.base64Decode('c2V0Q3Vy' + ${VALUE});`,
    `var kgfixE = JSON.parse(JSON.stringify('setCurrentAp' + ${VALUE}));`,
  ]) {
    const script = `${RECORD}${line}${keepIn("kgfixE")}`;
    assertRefused(script, { never: false });
    assertRefused(RHINO_LINE + script, { never: false });
  }
});
// FIX-292 round 3: the scan follows a container's stores into other variables to a bound (256 inside one another), past
// which it reads the value as unread (fail closed), so a long chain is refused, not past the stack (ANALYZER-INTERNAL).
test("FIX-292 round 3: a container stored through 1,600 variables is refused on the scan, read to its bound", () => {
  const chain = ["var l0 = ['a'];", ...Array.from({ length: 1600 }, (_, i) => `var l${i + 1} = l${i};\nl${i + 1}.push('b');`)].join("\n");
  const findings = judge(`${RHINO_LINE}${chain}${keepIn("l0.join('')")}`).findings;
  assert.ok(!findings.some((f) => f.rule === "ANALYZER-INTERNAL"));
  assert.ok(findings.some((f) => f.never));
});
// Review round 8, finding 2: a number in a base past ten keeps its input's kind (the lead's ruling on the straddle): a
// number read at run time (the clock's, a record's count, a run's parameter, a property) gives a value read at run
// time, no letter; the script's own counter in base 36 stays any text (ruling (A), the row above). No form, on both
// paths.
test("a run-time number in a base past ten spells no letter: the clock's, a record's count, a parameter, a property, on both paths", () => {
  const G = "var gr = new GlideRecord('x_kg_task');\ngr.query();\ngr.next();\n";
  for (const script of [
    "var kgfixO = { s: Date.now().toString(36) };\ngs.info(kgfixO.s);",
    "var kgfixO = { s: new Date().getTime().toString(36) };\ngs.info(kgfixO.s);",
    `${G}var kgfixO = { s: gr.getRowCount().toString(36) };\ngs.info(kgfixO.s);`,
    `${G}var kgfixN = parseInt(gr.getValue('count'), 10);\nvar kgfixO = { s: kgfixN.toString(36) };\ngs.info(kgfixO.s);`,
    "var kgfixN = Number(A4S.params.kgfix_n);\nvar kgfixO = { s: kgfixN.toString(36) };\ngs.info(kgfixO.s);",
    "var kgfixN = parseInt(gs.getProperty('kgfix.n'), 10);\nvar kgfixO = { s: kgfixN.toString(32) };\ngs.info(kgfixO.s);",
  ])
    for (const text of [script, RHINO_LINE + script]) assert.ok(!judge(text).findings.some((f) => f.rule === RULE || f.never), text);
});

// The lead's rulings on round 8 (round 9). A number written in a base over 30 keeps its input's kind: read at run time
// it spells nothing, so kept in a container it makes no form, and before a stem's last letters it is the straddle's X,
// not never-blocked (the clock's twice, a query's row count, a field's number, a run's parameter, a property, each in
// base 32); a literal number, or a variable that holds only one, is spelled exactly in any base, not any text.
test("a run-time number in base 32 keeps its kind: no form kept in a container, the straddle's X before a stem's letters, on both paths", () => {
  const G = "var gr = new GlideRecord('x_kg_task');\ngr.query();\ngr.next();\n";
  for (const [before, number] of [
    ["", "Date.now()"],
    ["", "new Date().getTime()"],
    [G, "gr.getRowCount()"],
    [G, "parseInt(gr.getValue('count'), 10)"],
    ["", "Number(A4S.params.kgfix_n)"],
    ["", "parseInt(gs.getProperty('kgfix.n'), 10)"],
  ]) {
    const kept = `${before}var kgfixO = { s: (${number}).toString(32) };\nkgfixLib.run(kgfixO, gs);`;
    const straddle = `${before}kgfixLib.run({ s: (${number}).toString(32) + 'tion' }, gs);`;
    for (const text of [kept, RHINO_LINE + kept]) assert.ok(!judge(text).findings.some((f) => f.rule === RULE || f.never), text);
    for (const text of [straddle, RHINO_LINE + straddle]) {
      assertRefused(text, { never: false });
      assert.ok(!judge(text).findings.some((f) => f.never), text);
    }
  }
});
test("a literal number in a base is spelled exactly, not as any text, on both paths", () => {
  const set = parseInt("set", 36);
  const xyz = parseInt("xyz", 36);
  for (const script of [
    `kgfixLib.run({ s: (${set}).toString(36) + 'CurrentApplicationId' }, gs);`,
    `var kgfixN = ${set};\nkgfixLib.run({ s: kgfixN.toString(36) + 'CurrentApplicationId' }, gs);`,
  ]) {
    assertNeverRefused(script);
    assertNeverRefused(RHINO_LINE + script);
  }
  for (const script of [
    `kgfixLib.run({ s: (${xyz}).toString(36) + 'CurrentApplicationId' }, gs);`,
    `var kgfixN = ${xyz};\nkgfixLib.run({ s: kgfixN.toString(36) + 'CurrentApplicationId' }, gs);`,
    `kgfixLib.run({ s: (${parseInt("hello", 36)}).toString(36) }, gs);`,
  ])
    for (const text of [script, RHINO_LINE + script]) assert.ok(!judge(text).findings.some((f) => f.rule === RULE || f.never), text);
});
// Run-time tails after a known prefix are X, not never-blocked (the lead's ruling on round 8): a value read at run
// time spells nothing after a literal too.
test("a run-time tail after a known prefix is X, not never-blocked: a pattern's default and the table helper run by reflection", () => {
  const pattern = "var { t = 'sys_sco' + kgfixTail } = kgfixCfg;";
  for (const text of [pattern, RHINO_LINE + pattern]) {
    assertRefused(text, { never: false });
    assert.ok(!judge(text).findings.some((f) => f.never), text);
  }
  // On the walk the write's table is one the run's parameters do not name: FIX-159 refuses it whatever the allow.
  const reflected = "Reflect.apply(A4S.table, A4S, ['sys_' + A4S.params.kgfixKind]).deleteMultiple();";
  assertRefused(reflected, { never: "held" });
  assert.ok(!judge(reflected).findings.some((f) => f.never), reflected);
});

// FIX-141's FIX-NEW-platform-class-repointed where code the analyzer does not see re-points the class: no form of the
// class is in the script's text, so the rule does not cover it; the walk types the record as the platform's, as on
// main (SECURITY.md's limits row on code outside the script).
test("a platform class re-pointed by code the analyzer does not see is no form of the class: the record is typed as the platform's", () => {
  const script = "kgfixLib.repointRecord();\nvar kgfixRec = new GlideRecord('x_kg_task');\nkgfixRec.query();";
  for (const text of [script, RHINO_LINE + script])
    assert.deepEqual(
      judge(text)
        .findings.filter((f) => f.rule === RULE || f.never)
        .map((f) => f.rule),
      [],
    );
  assert.equal(judge(script).decision, "warn");
});

// Review round 4's audit: a `javascript:` value's script is code of the script (FIX-113), which the never list walks
// as a script with no wrapper: one with a form of the class whose text, or the script's around it, names a never-list
// target is refused under that row whatever the flags (its X is B-018's, EXEC-QUERY-SCRIPT); one with no form keeps
// its verdict.
test("a javascript: value's script of the class is never-blocked where its text names a target, on both paths", () => {
  const query = (body) =>
    `var x_kg = new GlideRecord('x_kg_table');\nx_kg.addQuery('x_kg_a', ${JSON.stringify(`javascript:${body}`)});\nx_kg.query();\nreturn x_kg.hasNext();`;
  const flags = { write: true, force: true, allow: ["EXEC-QUERY-SCRIPT"], reason: "approved" };
  const refused = [
    ...Object.entries(FIX292_R3_NEVER)
      .filter(([key]) => key.startsWith("halves "))
      .map(([, body]) => [body, "WRITE-UPDATESET-SWITCH"]),
    ["kgfixLib.run({ setCurrentApplicationId: 1 }, gs);", "WRITE-UPDATESET-SWITCH"],
    ["with (kgfixLib.api()) { kgfixRun('sys_audit'); }", "NEVER-EVIDENCE"],
    ["kgfixLib.run([new GlideEncrypter().decrypt('kgfixCipherText')], gs);", "WRITE-UPDATESET-SWITCH"],
  ];
  for (const [body, rule] of refused)
    for (const text of [query(body), RHINO_LINE + query(body)])
      for (const context of [{ protected: false }, { protected: true }]) {
        const verdict = judge(text, { ...flags, allowProtected: context.protected }, context);
        assert.equal(verdict.decision, "block", text);
        assert.ok(
          verdict.findings.some((f) => f.never && f.rule === rule),
          `${rule}: ${text}`,
        );
      }
  for (const body of ["gs.getUserID()", "'sys_audit'"])
    for (const text of [query(body), RHINO_LINE + query(body)])
      assert.deepEqual(
        judge(text, flags)
          .findings.filter((f) => f.never || f.rule === RULE)
          .map((f) => f.rule),
        [],
        text,
      );
});

test("the class names no target in a script of it that names none: X, unlocked by --allow EXEC-UNMODELED", () => {
  assertRefused("kgfixCount = 0;\nvar kgfixT = 'x_kg_task';\nreturn kgfixCount;", { never: false });
});

test("the negative corpus has no form of the class", () => {
  for (const { name, text } of negativeCorpus()) {
    const found = judge(text).findings.filter((f) => f.rule === RULE);
    assert.deepEqual(
      found.map((f) => `${f.line}: ${f.message}`),
      [],
      name,
    );
  }
});

test("EXEC-UNMODELED names its flag outside a protected profile, and none on one", () => {
  const open = judge("kgfixCount = 0;").findings.find((f) => f.rule === RULE);
  assert.equal(open.unlock, "--allow EXEC-UNMODELED");
  assert.equal(open.resolve, "approve");
  const shut = judge("kgfixCount = 0;", {}, { protected: true }).findings.find((f) => f.rule === RULE);
  assert.equal(shut.unlock, undefined);
  assert.equal(shut.resolve, "none");
  // Only `unlock` names the flag: a protected profile's output names none (B-011), on both paths.
  const scanned = judge(`${RHINO_LINE}kgfixCount = 0;`, {}, { protected: true }).findings.find((f) => f.rule === RULE);
  for (const finding of [open, shut, scanned]) assert.doesNotMatch(`${finding.message} ${finding.fix ?? ""}`, /--(?:allow|write|force)\b/);
});

// Inside a story frame the forms are outside FRAME-READ-STRICT's positive list (B-967): refused whatever the flags.
const FRAMED = [
  ["ECMAScript's own callable given as a callback", "return ['1', '2'].map(Number).length;"],
  ["a listed static given as a callback", "return [-1, 2].map(Math.abs).length;"],
  ["Boolean given as a callback", "return [0, 1].filter(Boolean).length;"],
  [
    "a lower-case member of a value the analyzer cannot type, read as a value",
    "function kgfixPick(v) {\n  return v.kgfix_field;\n}\nreturn kgfixPick({}) === undefined;",
  ],
  [
    "a write by a name the analyzer cannot tell of a value the script did not make",
    "var gr = new GlideRecord('x_kg_task');\ngr.setLimit(1);\ngr.query();\nvar kgfixBox = {};\nkgfixBox[A4S.params.kgfix_key] = gr;\nreturn typeof kgfixBox;",
  ],
  [
    "the platform's own conversion of a field read in a string",
    "var gr = new GlideRecord('x_kg_task');\ngr.setLimit(1);\ngr.query();\nreturn gr.next() ? 'state ' + gr.kgfix_state : '';",
  ],
  [
    "the platform's own conversion of a record",
    "var gr = new GlideRecord('x_kg_task');\ngr.setLimit(1);\ngr.query();\nreturn gr.next() ? JSON.stringify(gr) : '';",
  ],
  ["a field returned as a value", "var gr = new GlideRecord('x_kg_task');\ngr.setLimit(1);\ngr.query();\nreturn gr.next() ? gr.kgfix_state : null;"],
  ["a record in a template", "var gr = new GlideRecord('x_kg_task');\ngr.setLimit(1);\ngr.query();\nreturn `${gr}`;"],
];
for (const [name, script] of FRAMED) {
  test(`in a story frame a form the analyzer does not model is refused, whatever the flags: ${name}`, () => {
    for (const isProtected of [false, true]) {
      for (const over of [{}, { write: true, force: true, allowHeavy: true, reason: "approved", ...(isProtected ? { allowProtected: true } : {}) }]) {
        const verdict = judge(script, over, { protected: isProtected, frame: FRAME }, { target: undefined });
        assert.equal(verdict.decision, "block", `protected=${isProtected} ${JSON.stringify(over)}`);
        assert.ok(verdict.findings.some((f) => f.rule === "FRAME-READ-STRICT" && f.resolve === "none"));
      }
    }
  });
}
test("in a story frame a field's listed reads, a text written by a key, and the script's own callbacks pass", () => {
  const script =
    "var gr = new GlideRecord('x_kg_task');\ngr.setLimit(1);\ngr.query();\nvar kgfixBox = {};\nvar kgfixOut = [];\nwhile (gr.next()) {\n  kgfixBox[gr.getUniqueValue()] = gr.getValue('number');\n  kgfixOut.push(gr.number.toString() + ' ' + gr.getDisplayValue('state'));\n}\nkgfixBox[A4S.params.kgfix_key] = 1;\nreturn kgfixOut.map(function (x) {\n  return x.trim();\n}).length + Object.keys(kgfixBox).length;";
  const verdict = judge(script, {}, { protected: false, frame: FRAME }, { target: undefined });
  assert.deepEqual(
    verdict.findings.filter((f) => f.rule === "FRAME-READ-STRICT").map((f) => `${f.line}: ${f.message}`),
    [],
  );
});

// Review round 8, finding 3: the pattern fold runs the script's own pattern only where the ranges of its quantifiers
// and the alternatives of its groups, multiplied, times the text's length, keep a match from backtracking long; it runs
// no other. Folds of the worst patterns it admits, and of ones it does not run, cost about what as many plain
// replacements do, on both paths.
test("the pattern fold admits no pattern that backtracks long: folds of the worst it admits, or of one it does not run, cost about a plain replacement's", () => {
  const judgeOnly = (text) => judgeScript(text, { flags: flagsOf(), context: { protected: false }, target: ES2021 });
  const text = "a".repeat(250);
  const folds = (pattern) =>
    `${Array.from({ length: 64 }, (_, i) => `var t${i} = '${text}'.replace(${pattern}, '');`).join("\n")}\nkgfixLib.run({ m: t0 }, gs);`;
  for (const prefix of ["", RHINO_LINE]) {
    const plain = prefix + folds("'x'");
    for (const pattern of ["/a{0,255}b/g", "/(a|a)(a|a)(a|a)(a|a)(a|a)(a|a)(a|a)(a|a)b/g", "/a?a?a?a?a?a?aaaaaab/g", "/a{0,99}a{0,99}a*b/g", "/a*a*b/g"])
      assertCostRatio(
        () => judgeOnly(plain),
        () => judgeOnly(prefix + folds(pattern)),
        8,
        `${pattern} folded 64 times${prefix ? ", on the scan" : ""}`,
      );
  }
});

test("the class's rule is linear in the script, on both paths", () => {
  const judgeOnly = (text) => judgeScript(text, { flags: flagsOf(), context: { protected: false }, target: ES2021 });
  const parsed = [
    ["forms", (n) => "kgfixCount = 0; var o = { ...gs }; with (o) {} Reflect.get(o, 'x');\n".repeat(n)],
    ["joins", (n) => "kgfixCount = 0;\n" + "var t = 'sys_' + A4S.params.k + '_x' + `y${k}`;\n".repeat(n)],
    [
      "data followed through variables",
      (n) => `${Array.from({ length: n }, (_, i) => `var v${i} = v${i + 1};`).join("\n")}\nvar v${n} = { a: 1 };\nvar { a } = v0;`,
    ],
    ["parameters given data", (n) => `function f(p) { return p.KgfixCommit; }\n${"f({ KgfixCommit: 1 });\n".repeat(n)}`],
    ["the global object handed on", (n) => "kgfixRun(this);\n".repeat(n)],
    ["shared names written on parameters", (n) => Array.from({ length: n }, (_, i) => `function f${i}(g) { g.GlideQuery = 1; }`).join("\n")],
  ];
  for (const [what, make] of parsed) assertLinear(judgeOnly, (k) => make(k), [200, 6_400], 8, what);
  // Review round 1: each variable read once by the index and the thrown-value tests, whatever its writes; inside the
  // walk's bound of steps (MAX_DATA_STEPS), where a reading without a memo doubles with each link (review round 2).
  const chains = [
    [
      "sums of sums used as a key",
      (n) => `var v0 = 1;\n${Array.from({ length: n }, (_, i) => `var v${i + 1} = v${i} + v${i};`).join("\n")}\nvar o = {};\no[v${n}] = 1;`,
    ],
    [
      "a thrown variable written twice from the one before",
      (n) => `var t0 = new Error('x');\n${Array.from({ length: n }, (_, i) => `var t${i + 1} = t${i};\nt${i + 1} = t${i};`).join("\n")}\nthrow t${n};`,
    ],
  ];
  for (const [what, make] of chains) assertLinear(judgeOnly, (k) => make(k), [12, 24], 8, `${what}, inside the bound`);
  // The parser takes a few hundred levels of nesting; deeper, only the scan reads the script.
  assertLinear(judgeOnly, (k) => `kgfixCount = 0;\nvar t = ${"('a' + ".repeat(k)}k${")".repeat(k)};`, [12, 384], 8, "nested joins");
  const scanned = [
    ["nested joins", (n) => `var t = ${"('a' + ".repeat(n)}k${")".repeat(n)};`],
    ["nested templates", (n) => `var t = ${"`a${".repeat(n)}k${"}`".repeat(n)};`],
    ["joins in nested calls", (n) => `var t = ${"f('a' + ".repeat(n)}k${")".repeat(n)};`],
    ["joins in nested parentheses", (n) => `var t = ${"(".repeat(n)}${Array.from({ length: n }, () => "('a' + x)").join(", ")}${")".repeat(n)};`],
    ["a long chain", (n) => `var t = ${Array.from({ length: n }, (_, i) => `'a' + f(x${i})`).join(" + ")};`],
    ["calls on a variable written often", (n) => `var f;\n${"f = kgfixLib.a;\n".repeat(n)}${"f.call(gs);\n".repeat(n)}`],
    ["callbacks given a this", (n) => "[1].forEach(function (x) { return x; }, gs);\n".repeat(n)],
    ["objects of unseen constructors written by keys", (n) => Array.from({ length: n }, (_, i) => `var o${i} = new kgfixLib.C();\no${i}[k] = 1;`).join("\n")],
    ["choices of unseen code run with a this", (n) => "(c ? kgfixLib.a : kgfixLib.b).call(gs);\n".repeat(n)],
    [
      "switch names as keys and in variables",
      (n) => `var kgfixK = 'setCurrentApplicationId';\n${"kgfixLib.run({ a: kgfixK, setCurrentApplicationId: 1 }, [kgfixK]);\n".repeat(n)}`,
    ],
  ];
  for (const [what, make] of scanned) assertLinear(judgeOnly, (k) => `${RHINO_LINE}kgfixCount = 0;\n${make(k)}`, [200, 6_400], 8, `${what}, on the scan`);
  // Review round 2: character codes with a last argument that is no number, which a pattern with a repeated, ambiguous
  // group tries every split of; the scan's reader splits the arguments once.
  const codes = (n) => `var kgfixA = [String.fromCharCode(${"115, ".repeat(n)}kgfixX)];\nkgfixLib.run(gs, kgfixA);`;
  assertLinear(judgeOnly, (k) => `${RHINO_LINE}${codes(k)}`, [12, 24], 8, "character codes with a last argument that is no number, on the scan");
  assertLinear(judgeOnly, (k) => `${RHINO_LINE}${codes(k)}`, [200, 6_400], 8, "character codes, on the scan");
  // Review round 3: a chain spaced after its dots, each name of which a pattern guarded by one character alone started at.
  assertLinear(judgeOnly, (k) => `${RHINO_LINE}var t = kgfixA${". b".repeat(k)};`, [500, 8_000], 8, "a chain spaced after its dots, on the scan");
  assertLinear(judgeOnly, (k) => `${RHINO_LINE}kgfixA${". b".repeat(k)}.call(gs);`, [500, 8_000], 8, "a spaced chain run with another this, on the scan");
  // Review round 4: a chain of choices, whose every branch the container reader started a read at, each to the chain's
  // end; it reads each choice once, from its head.
  const choices = (n) => Array.from({ length: n }, (_, i) => `x === ${i} ? 'a${i}' : `).join("");
  assertLinear(judgeOnly, (k) => `${RHINO_LINE}var t = ${choices(k)}'z';`, [250, 4_000], 8, "a chain of choices, on the scan");
  assertLinear(judgeOnly, (k) => `${RHINO_LINE}var t = [${choices(k)}'z'];`, [250, 4_000], 8, "a chain of choices in an array, on the scan");
  // Review round 4: the own-text reader, each name and each node read once (inside the walk's bound of steps too).
  const own = [
    [
      "a decoder of a choice of the variable before, twice",
      (n) =>
        `var v0 = 'a';\n${Array.from({ length: n }, (_, i) => `var v${i + 1} = kgfixC ? v${i} : v${i};`).join("\n")}\nkgfixLib.run([gs.base64Decode(v${n})], gs);`,
    ],
    ["decoders of callbacks' elements", (n) => "kgfixLib.run(['c2V0'].map(function (p) {\n  return [gs.base64Decode(p)];\n}), gs);\n".repeat(n)],
    [
      "a container filled and handed often, then decoded",
      (n) => `var kgfixP = ['a'];\n${"kgfixP.push('b');\ngs.info(kgfixP);\n".repeat(n)}kgfixLib.run([gs.base64Decode(kgfixP.join(''))], gs);`,
    ],
    [
      "decoders of joins of many names",
      (n) =>
        `${Array.from({ length: n }, (_, i) => `var p${i} = 'a';`).join("\n")}\nkgfixLib.run([gs.base64Decode(${Array.from({ length: n }, (_, i) => `p${i}`).join(" + ")})], gs);`,
    ],
  ];
  for (const [what, make] of own) {
    assertLinear(judgeOnly, (k) => make(k), [12, 24], 8, `${what}, inside the bound`);
    assertLinear(judgeOnly, (k) => make(k), [100, 1_600], 8, what);
    assertLinear(judgeOnly, (k) => `${RHINO_LINE}${make(k)}`, [100, 1_600], 8, `${what}, on the scan`);
  }
  // Review round 6: the one reader, each node, list, object and binding read once, each graph's bits and texts once
  // for all its questions; a chain of variables past the reader's bound too (inside it, on the walk).
  const reader = [
    [
      "lists iterated into sums in containers",
      (n) =>
        Array.from(
          { length: n },
          (_, i) =>
            `var p${i} = ['a${i}', 'b'];\nvar e${i} = '';\nfor (var q${i} of Array.from(p${i}).values()) e${i} += q${i};\nkgfixLib.run({ m: e${i} }, gs);`,
        ).join("\n"),
    ],
    ["one list pushed often, joined", (n) => `var kgfixP = [];\n${"kgfixP.push('a');\n".repeat(n)}kgfixLib.run({ m: kgfixP.join('') }, gs);`],
    [
      "a chain of loop sums, each the one before concat an element",
      (n) =>
        `var kgfixP = ['a', 'b'];\nvar e0 = '';\n${Array.from({ length: n }, (_, i) => `var e${i + 1} = '';\nfor (var q${i} of kgfixP) e${i + 1} = e${i}.concat(q${i});`).join("\n")}\nkgfixLib.run({ m: e${n} }, gs);`,
    ],
    [
      "an object's keys iterated",
      (n) =>
        `var kgfixO = { ${Array.from({ length: n }, (_, i) => `k${i}: ${i}`).join(", ")} };\nvar e = '';\nObject.keys(kgfixO).forEach(function (k) {\n  e += k;\n});\nkgfixLib.run({ m: e }, gs);`,
    ],
    [
      "nested callbacks",
      (n) => "kgfixLib.run({ m: ['a'].map(function (q) {\n  return [q].map(function (r) {\n    return r;\n  }).join('');\n}).join('') }, gs);\n".repeat(n),
    ],
    [
      "reduce sums decoded",
      (n) =>
        Array.from(
          { length: n },
          (_, i) => `var e${i} = ['YQ==', 'Yg=='].reduce(function (a, q) {\n  return a + q;\n}, '');\nkgfixLib.run({ m: gs.base64Decode(e${i}) }, gs);`,
        ).join("\n"),
    ],
    [
      "reads of one grown text, each a slice joined",
      (n) =>
        `var big = '';\n${Array.from({ length: n }, (_, i) => `big += 'a${i}';`).join("\n")}\n${Array.from({ length: n }, (_, i) => `var t${i} = big.slice(${i % 7}) + 'y';`).join("\n")}\nkgfixLib.run({ m: t0 }, gs);`,
    ],
    [
      "decodings of one grown text",
      (n) =>
        `var big = '';\n${Array.from({ length: n }, (_, i) => `big += 'a${i}';`).join("\n")}\n${Array.from({ length: n }, (_, i) => `var t${i} = gs.base64Decode(big + '${i}');`).join("\n")}\nkgfixLib.run({ m: t0 }, gs);`,
    ],
    [
      "choices joined in order, then decoded",
      (n) =>
        `kgfixCount = 0;\nvar v0 = 'a';\n${Array.from({ length: n }, (_, i) => `var v${i + 1} = k ? v${i} : 'b';\nkgfixLib.log(v${i + 1} + 'x');`).join("\n")}\nvar w = gs.base64Decode(v${n}) + 'y';`,
    ],
  ];
  reader.push(
    [
      "literals split and joined into containers",
      (n) => Array.from({ length: n }, (_, i) => `var p${i} = 'a${i},b'.split(',');\nkgfixLib.run({ m: p${i}.join('') }, gs);`).join("\n"),
    ],
    ["choices nested in their branches, decoded", (n) => `kgfixLib.run([gs.base64Decode(${"x ? ".repeat(n)}'a'${" : 'b'".repeat(n)})], gs);`],
    [
      "lists chosen by a test, joined into containers",
      (n) => Array.from({ length: n }, (_, i) => `var p${i} = k ? ['a${i}', 'b'] : [];\nkgfixLib.run({ m: p${i}.join('') }, gs);`).join("\n"),
    ],
    [
      "a chain of splits and joins",
      (n) =>
        `var e0 = 'a,b';\n${Array.from({ length: n }, (_, i) => `var e${i + 1} = (e${i} + ',c').split(',').join('-');`).join("\n")}\nkgfixLib.run({ m: e${n} }, gs);`,
    ],
  );
  // Review round 7 (round 8): the reader's new forms, each read once: the script's own functions called often (their
  // calls read once for each parameter), a prototype's method, members written and lists filled, a generator's yields,
  // nulls in joins, a text method's characters, a run-time list's elements on the scan.
  reader.push(
    ["an own function called often with literals", (n) => `function kgfixF(p) {\n  return p + 'x';\n}\n${"kgfixLib.run({ m: kgfixF('a') }, gs);\n".repeat(n)}`],
    [
      "a prototype's method called often",
      (n) => `String.prototype.kgfixM = function () {\n  return 'x';\n};\n${"kgfixLib.run({ m: 'a'.kgfixM() }, gs);\n".repeat(n)}`,
    ],
    [
      "one object's members written often",
      (n) =>
        `var kgfixO = {};\n${Array.from({ length: n }, (_, i) => `kgfixO.m${i} = 'a${i}' + kgfixO.m${i ? i - 1 : 0};`).join("\n")}\nkgfixLib.run(kgfixO, gs);`,
    ],
    [
      "a generator's yields joined often",
      (n) => `function* kgfixG() {\n  yield 'a';\n  yield 'b';\n}\n${"kgfixLib.run({ m: [...kgfixG()].join('') }, gs);\n".repeat(n)}`,
    ],
    ["nulls in joined lists", (n) => "kgfixLib.run({ m: ['a', null, 'b', undefined].join('') }, gs);\n".repeat(n)],
    [
      "parts of one grown text, bound by their characters",
      (n) =>
        `var big = '';\n${Array.from({ length: n }, (_, i) => `big += 'a${i}';`).join("\n")}\n${Array.from({ length: n }, (_, i) => `var t${i} = big.substring(0, kgfixLib.n${i}()) + 'y';`).join("\n")}\nkgfixLib.run({ m: t0 }, gs);`,
    ],
    [
      "run-time lists summed in loops",
      (n) =>
        Array.from(
          { length: n },
          (_, i) => `var p${i} = [A4S.params.k${i}, 'tion'];\nvar e${i} = '';\nfor (var q${i} of p${i}) e${i} += q${i};\nkgfixLib.run({ m: e${i} }, gs);`,
        ).join("\n"),
    ],
  );
  // Review round 8's defaults (round 9): lists kept in one object and read through it, lists handed to one own
  // function, a generator's steps kept and read, a generator driven often.
  reader.push(
    [
      "lists kept in one object, read through it",
      (n) =>
        `${Array.from({ length: n }, (_, i) => `var kgfixL${i} = ['a${i}', 'b'];`).join("\n")}\nvar kgfixO = { ${Array.from({ length: n }, (_, i) => `l${i}: kgfixL${i}`).join(", ")} };\n${Array.from({ length: n }, (_, i) => `kgfixLib.run({ m: kgfixO.l${i}.join('') }, gs);`).join("\n")}`,
    ],
    [
      "lists handed to one own function",
      (n) =>
        `function kgfixJ(kgfixP) {\n  return kgfixP.join('');\n}\n${Array.from({ length: n }, (_, i) => `var kgfixL${i} = ['a${i}', 'b'];\nkgfixLib.run({ m: kgfixJ(kgfixL${i}) }, gs);`).join("\n")}`,
    ],
    [
      "a generator's steps kept and read",
      (n) =>
        `function* kgfixG() {\n  yield 'a';\n}\n${Array.from({ length: n }, (_, i) => `var kgfixR${i} = kgfixG().next();\nkgfixLib.run({ m: kgfixR${i}.value }, gs);`).join("\n")}`,
    ],
    [
      "a generator driven often",
      (n) =>
        `function* kgfixG() {\n  var kgfixV = yield 1;\n  yield kgfixV;\n}\n${Array.from({ length: n }, (_, i) => `var kgfixI${i} = kgfixG();\nkgfixI${i}.next();\nkgfixLib.run({ m: kgfixI${i}.next('a${i}').value }, gs);`).join("\n")}`,
    ],
  );
  for (const [what, make] of reader) {
    assertLinear(judgeOnly, (k) => make(k), [12, 24], 8, `${what}, inside the bound`);
    assertLinear(judgeOnly, (k) => make(k), [100, 1_600], 8, what);
    assertLinear(judgeOnly, (k) => `${RHINO_LINE}${make(k)}`, [100, 1_600], 8, `${what}, on the scan`);
  }
  // Review round 7's NIT (round 8): a long identifier, which the parameter lists' arrow pattern and the binding reader's
  // key pattern started a match at each character of; anchored at a word's start, each is linear. Timed on FIX-152's
  // scan alone: main's fallback scan has a twin of its own (an unanchored arrow-parameter pattern, an E17 known issue).
  const scanOnly = (text) => {
    const masked = maskSource(text);
    const none = () => undefined;
    unmodeledScan({ masked, classesOf: none, unlisted: () => false, ownFunctions: new Set(), assigned: none, assignedAt: none, raw: false });
    partialSpellings(masked);
  };
  assertLinear(scanOnly, (k) => `var ${"a".repeat(k)} = 1;\nkgfixLib.run([${"a".repeat(k)}], gs);`, [5_000, 40_000], 4, "a long identifier, FIX-152's scan");
  // Review round 4's audit: one white-space run (a comment, masked) between a function's keyword and its parameters,
  // which the own-text reader's pattern of a declared function split two ways around a generator's optional `*`.
  assertLinear(
    judgeOnly,
    (k) => `${RHINO_LINE}var kgfixF = function /*${" ".repeat(k)}*/ (p) {\n  return p;\n};\nkgfixLib.run([gs.base64Decode(kgfixX + 'a')], gs);`,
    [1_000, 64_000],
    4,
    "a long comment after a function's keyword, on the scan",
  );
  // Review round 2's audit: one white-space run (a comment, masked) before a prototype write's operator, split one way.
  assertLinear(
    judgeOnly,
    (k) => `${RHINO_LINE}var kgfixK = function () {};\nkgfixK.prototype /*${" ".repeat(k)}*/ ;`,
    [1_000, 32_000],
    8,
    "a long comment after a prototype, on the scan",
  );
});

// FIX-292: the predicate of a run-time reach reads each node once (classes of objects unified, one walk over the
// edges), and its readings each value once: aliases filled, own functions handing a value on, replacements folded with
// a hole, callbacks' list parameters, a function's `arguments` and `this` given by `.call`, on both paths.
test("FIX-292's readings are linear in the script, on both paths", () => {
  const judgeOnly = (text) => judgeScript(text, { flags: flagsOf(), context: { protected: false }, target: ES2021 });
  const shapes = [
    [
      "a chain of aliases of one list, each filled",
      (n) =>
        `var l0 = ['a'];\n${Array.from({ length: n }, (_, i) => `var l${i + 1} = l${i};\nl${i + 1}.push('b');`).join("\n")}\nkgfixLib.run({ m: l0.join('') }, gs);`,
    ],
    [
      "own functions handing a value on",
      (n) =>
        `${Array.from({ length: n }, (_, i) => `function f${i}(x) {\n  return f${i + 1}(x);\n}`).join("\n")}\nfunction f${n}(x) {\n  return x + 'a';\n}\nkgfixLib.run({ m: f0('b') }, gs);`,
    ],
    [
      "replacements a callback fills",
      (n) =>
        Array.from(
          { length: n },
          (_, i) => `var t${i} = 'a{x}b'.replace('{x}', function () {\n  return A4S.params.k${i};\n});\nkgfixLib.run({ m: t${i} }, gs);`,
        ).join("\n"),
    ],
    [
      "replacements run by .call that a callback fills",
      (n) =>
        Array.from(
          { length: n },
          (_, i) => `var t${i} = String.prototype.replace.call('a{x}b', '{x}', function () {\n  return A4S.params.k${i};\n});\nkgfixLib.run({ m: t${i} }, gs);`,
        ).join("\n"),
    ],
    [
      "callbacks filling their lists",
      (n) =>
        Array.from(
          { length: n },
          (_, i) => `var l${i} = ['a'];\nl${i}.forEach(function (v, j, a) {\n  a.push('b');\n});\nkgfixLib.run({ m: l${i}.join('') }, gs);`,
        ).join("\n"),
    ],
    [
      "functions run on an object by .call, reading arguments",
      (n) =>
        Array.from(
          { length: n },
          (_, i) => `function g${i}() {\n  return this.m + arguments[0];\n}\nkgfixLib.run({ m: g${i}.call({ m: 'a' }, 'b') }, gs);`,
        ).join("\n"),
    ],
    [
      "members kept by other variables, filled there",
      (n) =>
        Array.from({ length: n }, (_, i) => `var c${i} = { f: [] };\nvar d${i} = c${i}.f;\nd${i}.push('a');\nkgfixLib.run({ m: c${i}.f.join('') }, gs);`).join(
          "\n",
        ),
    ],
  ];
  for (const [what, make] of shapes) {
    assertLinear(judgeOnly, (k) => make(k), [12, 24], 8, `${what}, inside the bound`);
    assertLinear(judgeOnly, (k) => make(k), [100, 1_600], 8, what);
    assertLinear(judgeOnly, (k) => `${RHINO_LINE}${make(k)}`, [100, 1_600], 8, `${what}, on the scan`);
  }
});

// FIX-292, review round 1's finding 7: one call's many arguments join once, a nested replacement's callbacks are each
// read once, a list's numbers are read once per list, and a function's throws once per function, on both paths. Each
// script holds a value the predicate answers for (`this` given by `.call`), so that the predicate is built.
test("FIX-292's predicate is linear in a call's arguments, nested callbacks, number reads and catch chains, on both paths", () => {
  const judgeOnly = (text) => judgeScript(text, { flags: flagsOf(), context: { protected: false }, target: ES2021 });
  const given = "function kgfixF() {\n  return this.m;\n}\nvar kgfixG = kgfixF.call({ m: 'a' });\nkgfixLib.run({ m: kgfixG }, gs);\n";
  const objects = (n) => Array.from({ length: n }, (_, i) => `{ a${i}: ${i} }`).join(", ");
  const catches = (n, call) => `var kgfixE;\n${`try {\n  ${call}();\n} catch (e) {\n  kgfixE = e;\n}\n`.repeat(n)}kgfixLib.run({ m: kgfixE }, gs);`;
  const nested = (n) => {
    let text = "'x'";
    for (let i = 0; i < n; i++) text = `'x'.replace('x', function () {\n  return ${text};\n})`;
    return `${given}var kgfixT = ${text};\nkgfixLib.run({ m: kgfixT }, gs);`;
  };
  const shapes = [
    ["one call with many object arguments", (n) => `${given}kgfixLib.go(${objects(n)});`],
    ["Object.assign with many object sources", (n) => `${given}var kgfixO = Object.assign({}, ${objects(n)});\nkgfixLib.run(kgfixO, gs);`],
    [
      "replacement callbacks each returning the one before",
      (n) =>
        `${given}var t0 = 'x';\n${Array.from({ length: n }, (_, i) => `var t${i + 1} = 'x'.replace('x', function () {\n  return t${i};\n});`).join("\n")}\nkgfixLib.run({ m: t${n} }, gs);`,
    ],
    [
      "a list written again and again, its numbers summed again and again",
      (n) =>
        `${given}var kgfixL = [1, 2];\n${Array.from({ length: n }, (_, i) => `kgfixL = [${i}, ${i + 1}];`).join("\n")}\nvar kgfixS = 0;\n${"kgfixS = kgfixL[0] + kgfixL[1];\n".repeat(n)}kgfixLib.run({ m: kgfixS }, gs);`,
    ],
    [
      "catches of blocks that call a chain of own functions",
      (n) =>
        `${given}${Array.from({ length: n / 10 }, (_, i) => `function f${i}() {\n  ${i < n / 10 - 1 ? `f${i + 1}();` : "throw 'x';"}\n}`).join("\n")}\n${catches(n, "f0")}`,
    ],
    [
      "catches of blocks that call one long own function",
      (n) => `${given}var kgfixX = 0;\nfunction g() {\n${"  kgfixX = kgfixX + 1;\n".repeat(n / 2)}  throw 'x';\n}\n${catches(n, "g")}`,
    ],
  ];
  for (const [what, make] of shapes) {
    assertLinear(judgeOnly, (k) => make(k), [50, 3_200], 8, what);
    assertLinear(judgeOnly, (k) => `${RHINO_LINE}${make(k)}`, [50, 3_200], 8, `${what}, on the scan`);
  }
  // Nested in the text: deeper than the parser goes, the script is read by the scan.
  assertLinear(judgeOnly, nested, [12, 192], 8, "replacement callbacks nested in each other");
  assertLinear(judgeOnly, nested, [100, 1_600], 8, "replacement callbacks nested in each other, past the parser's depth");
  assertLinear(judgeOnly, (k) => `${RHINO_LINE}${nested(k)}`, [100, 1_600], 8, "replacement callbacks nested in each other, on the scan");
});

// FIX-292, review round 2 (the item's round 3): the readings that carry the script's own text through what the reader
// does not fold stay linear on both paths: a decoding read by its alternatives, a method kept in an own object, a call
// of code the analyzer does not see given text, values caught under one name, lists filled through the own functions
// that return them, callbacks over lists under one parameter name, names that hold one shared source, and decoders and
// encoders read part by part.
test("FIX-292 round 3's readings are linear in the script, on both paths", () => {
  const judgeOnly = (text) => judgeScript(text, { flags: flagsOf(), context: { protected: false }, target: ES2021 });
  const each = (make) => (n) => Array.from({ length: n }, (_, i) => make(i)).join("\n");
  const shapes = [
    [
      "decodings of own parts beside a run-time member",
      each(
        (i) =>
          `function f${i}() {\n  return gs.base64Decode(this.a + this.b);\n}\nkgfixLib.run({ m: f${i}.call({ a: 'c2V0', b: 'Q3Vy', c: A4S.params.k${i} }) }, gs);`,
      ),
    ],
    [
      "replacements by a method kept in an own object",
      each((i) => `var o${i} = { r: String.prototype.replace };\nkgfixLib.run({ m: o${i}.r.call('a{x}${i}', '{x}', A4S.params.k${i}) }, gs);`),
    ],
    ["calls of code the analyzer does not see given text", each((i) => `kgfixLib.run({ m: kgfixLib.fmt('Ticket ${i}: ' + A4S.params.k${i}) }, gs);`)],
    [
      "values caught under one name",
      each((i) => `var e${i};\ntry {\n  throw 'a${i}';\n} catch (x) {\n  e${i} = x;\n}\nkgfixLib.run({ m: e${i} + A4S.params.k${i} }, gs);`),
    ],
    [
      "lists filled through the own functions that return them",
      each(
        (i) =>
          `var l${i} = [];\nfunction g${i}() {\n  return l${i};\n}\ng${i}().push('a${i}');\ng${i}().push(A4S.params.k${i});\nkgfixLib.run({ m: l${i}.join('') }, gs);`,
      ),
    ],
    [
      "callbacks over lists under one parameter name",
      each((i) => `var s${i} = '';\n['a', A4S.params.k${i}].forEach(function (v) {\n  s${i} += v;\n});\nkgfixLib.run({ m: gs.base64Decode(s${i}) }, gs);`),
    ],
    [
      "names that hold one shared source",
      (n) => `var src = ['a', A4S.params.k];\n${each((i) => `var h${i} = src.join('') + ${i};\nkgfixLib.run({ m: h${i} }, gs);`)(n)}`,
    ],
    [
      "JSON texts and URL escapes beside run-time values, decoded",
      each(
        (i) =>
          `var o${i} = JSON.parse('{"date":"' + A4S.params.k${i} + '","app":"' + A4S.params.j${i} + '"}');\nkgfixLib.run({ m: decodeURIComponent('%73et${i} ' + o${i}.date), n: JSON.stringify('Set ' + o${i}.app) }, gs);`,
      ),
    ],
  ];
  for (const [what, make] of shapes) {
    assertLinear(judgeOnly, make, [100, 1_600], 8, what);
    assertLinear(judgeOnly, (k) => `${RHINO_LINE}${make(k)}`, [100, 1_600], 8, `${what}, on the scan`);
  }
});

test("FIX-292: the scan records overflow once after the last stored spelling", () => {
  const declaration = "var obj = {a:'one',b:'two'}; ";
  const read = "obj.a; ";
  const folds = scanFolds(maskSource(declaration + read.repeat(1100)), { assignedAt: (name) => (name === "obj" ? [declaration.indexOf("{")] : []) });
  const visit = (i) => folds.operand(declaration.length + i * read.length);
  for (let i = 0; i < 1024; i++) visit(i);
  assert.equal(folds.spellings.length, 1024);
  assert.ok(folds.spellings.every((part) => part.kind !== "unread"));
  for (let i = 1024; i < 1100; i++) visit(i);
  assert.equal(folds.spellings.length, 1025);
  assert.equal(folds.spellings.at(-1).kind, "unread");
});

test("FIX-292: named lists and decoded values share scan work across calls", () => {
  const judgeOnly = (text) => judgeScript(text, { flags: flagsOf(), context: { protected: false }, target: ES2021 });
  const make = (n) =>
    RHINO_LINE +
    Array.from(
      { length: n },
      (_, i) => "var args" + i + " = ['x', 'y']; String.prototype.replace.apply('x', args" + i + "); decodeURIComponent('message');\n",
    ).join("");
  assertLinear(judgeOnly, make, [50, 800], 8, "named lists and decoders on the scan");
});

test("FIX-292: a global read by its own first assignment has no proven numeric type", () => {
  assertNeverRefused("  kgfixX = kgfixX + 1;\n");
});
