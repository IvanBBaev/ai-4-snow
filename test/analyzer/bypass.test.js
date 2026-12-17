// Bypass suite of the pre-run analyzer (reviews/07 §10.6, SEC-R-04 static part).
//
// The analyzer is an accident guard, not a security boundary (R-10). Every evasion below
// must end in a block (fail closed). The tier-X ones must still block when the user has
// approved writes with --write, and they are refused on a protected instance (R-23). A case
// of the never list (B-019) blocks with every flag, on every profile, protected ones included.
// `GAPS` lists what the analyzer knowingly does not catch: each gap passes once writes are
// approved. SECURITY.md (B-218) lists these gaps; a gap that starts to block moves to
// `BLOCKED`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { analyzeFailClosed, createSource, parseSource, syntaxFinding, fallbackFindings, FALLBACK_RULES } from "../../build/analyzer/index.js";
import { walk } from "../../build/analyzer/walk.js";
import { decidePrerun } from "../../build/analyzer/policy/prerun.js";
import { CORRECTNESS_RULES } from "../../build/analyzer/rules/correctness.js";
import { WRITE_TIER_RULES, writeRule } from "../../build/analyzer/rules/write.js";
import { DANGEROUS_RULES, dangerousRule } from "../../build/analyzer/rules/dangerous.js";
import { NEVER_RULE_DEFS, neverRule } from "../../build/analyzer/rules/never.js";
import { MAX_RECORD_TABLES, UNRESOLVED_TABLE_RULES, unresolvedTableRules } from "../../build/analyzer/rules/unresolved-table.js";
import { RULE_CATALOG, judgeScript } from "../../build/analyzer/verdict.js";
import { NEVER_LIST, NEVER_RULES } from "../../build/never/index.js";
import { QUERY_SCRIPT_RULES, queryScriptRule } from "../../build/analyzer/rules/query-script.js";
import { queryScriptVerdict } from "../../build/analyzer/encoded-query.js";
import { openSchema } from "../../build/knowledge/schema.js";
import { writeKnowledge } from "../../build/knowledge/store.js";
import { plausible } from "../support/knowledge.mjs";
import { closeBeforeCleanup, tempDir } from "../support/tmp.mjs";

const RULES = new Map(
  [
    ...WRITE_TIER_RULES,
    ...DANGEROUS_RULES,
    ...NEVER_RULE_DEFS,
    ...UNRESOLVED_TABLE_RULES,
    ...QUERY_SCRIPT_RULES,
    ...FALLBACK_RULES,
    // The text scan also refuses a computed member name it cannot spell (FIX-041) and a write on a record nothing loads (FIX-088).
    ...CORRECTNESS_RULES.filter((r) => r.id === "META-WRAPPER-INTERNAL" || r.id === "CORR-UPDATE-UNLOADED"),
    { id: "ES-SYNTAX", tier: "R", suppressible: false },
  ].map((r) => [r.id, r]),
);

// As the analyzer runs them: a failure of the walk or of the scan fails closed (review round 7).
// `files`: the text of each `--file` by its parameter's name, as `run` hands them to the analyzer (FIX-064).
function analyze(script, files) {
  const source = createSource(script);
  return analyzeFailClosed(source, { files }, () => {
    const parsed = parseSource(source);
    const findings = parsed.ok
      ? walk(parsed.program, [writeRule(), dangerousRule(), neverRule({ files }), ...unresolvedTableRules(), queryScriptRule()], { source }).findings
      : [syntaxFinding(source, parsed.error), ...fallbackFindings(source, { files })];
    return { engine: "test", target: { es: "es5" }, parsed: parsed.ok, findings };
  }).findings;
}

const flags = (over = {}) => ({ write: false, allow: [], force: false, allowProtected: false, ...over });
const decide = (findings, over = {}, context = { protected: false }) => decidePrerun({ findings, rules: RULES, flags: flags(over), context }).decision;
const tierOf = (rule) => RULES.get(rule).tier;
/** A Rhino-only line the parser refuses: only the text scan judges what follows. */
const RHINO_LINE = "for each (var x in [1]) {}\n";
/** A member chain deeper than the walk's recursion: the walk fails, and the text scan judges the script beside an ANALYZER-INTERNAL that no flag lowers (FIX-112). */
const WALK_CRASH = `var kgfixPad = {};\nkgfixPad${".k".repeat(10000)};\n`;
/** A record the analyzer types and loads (FIX-110 review round 1). */
const GLIDE_GET = "var gr = new GlideRecord('incident'); gr.get('kgfix'); ";

// Each case: the script, the rules it must report, and the `--file` texts it is given, if any. `x` is derived: a case with a tier-X
// expected rule must also block with --write.
const BLOCKED = [
  // Computed member names
  ["string-literal key", "var gr = new GlideRecord('incident'); gr.get(id); gr['deleteRecord']();", ["WRITE-DML"]],
  ["concatenated key", "var gr = new GlideRecord('incident'); gr.get(id); gr['delete' + 'Record']();", ["WRITE-DML"]],
  ["constant variable key", "var m = 'deleteRecord'; var gr = new GlideRecord('incident'); gr.get(id); gr[m]();", ["WRITE-DML"]],
  ["template-literal key", "var gr = new GlideRecord('incident'); gr.get(id); gr[`delete${'Record'}`]();", ["WRITE-DML"]],
  ["runtime key", "function run(gr, m) { gr[m](); }", ["EXEC-DYNAMIC-MEMBER"]],
  ["key from an array", "var names = ['deleteRecord']; var gr = new GlideRecord('incident'); gr.get(id); gr[names[0]]();", ["EXEC-DYNAMIC-MEMBER"]],
  ["key from an object", "var o = { k: 'deleteMultiple' }; var gr = new GlideRecord('incident'); gr[o.k]();", ["EXEC-DYNAMIC-MEMBER"]],
  ["array as key", "var gr = new GlideRecord('incident'); gr.get(id); gr[['deleteRecord']]();", ["EXEC-DYNAMIC-MEMBER"]],
  ["decoded key", "var gr = new GlideRecord('incident'); gr[String.fromCharCode(100, 101)]();", ["EXEC-DYNAMIC-MEMBER"]],
  ["computed key in a callback", "['deleteRecord'].forEach(function (m) { gr[m](); });", ["EXEC-DYNAMIC-MEMBER"]],
  ["computed gs method", "gs[name]('glide.x', 'true');", ["EXEC-DYNAMIC-MEMBER"]],
  ["resolved gs method", "gs['set' + 'Property']('glide.x', 'true');", ["WRITE-PROPERTY"]],
  ["computed member through .call", "var gr = new GlideRecord('incident'); gr[m].call(gr);", ["EXEC-DYNAMIC-MEMBER"]],
  ["computed scoped API", "var r = new sn_ws['REST' + 'MessageV2'](); r.execute();", ["SIDE-OUTBOUND"]],
  ["computed member of a platform global", "var C = sn_ws[name]; new C().execute();", ["EXEC-DYNAMIC-MEMBER"]],
  // this[…] / global[…]
  ["this[...] reaching eval", "this['ev' + 'al']('gs.setProperty(\"a\", \"b\")');", ["EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"]],
  ["this[...] with a runtime key", "this[k](x);", ["EXEC-DYNAMIC-MEMBER"]],
  ["this[...] in a plainly called function", "function run(m) { this[m](); } run('deleteRecord');", ["EXEC-DYNAMIC-MEMBER"]],
  ["this[...] in an arrow function at the top level", "var f = (m) => this[m](); f('x');", ["EXEC-DYNAMIC-MEMBER"]],
  // `this` is relaxed only for a function that never escapes (B-234): each of these lets one reach global `this`
  ["method extracted and called plainly", "var o = { m: function (k) { return this[k]; } }; var f = o.m; f('eval')('1');", ["EXEC-DYNAMIC-MEMBER"]],
  [
    "Class.create initialize aliased",
    "var C = Class.create(); C.prototype = { initialize: function (k) { this[k](); } }; var i = C.prototype.initialize; i('eval');",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  ["method called with .call", "var o = { m: function (k) { return this[k]; } }; o.m.call(null, 'eval')('1');", ["EXEC-DYNAMIC-MEMBER"]],
  ["method called with .apply", "var o = { m: function (k) { return this[k]; } }; o.m.apply(null, ['eval'])('1');", ["EXEC-DYNAMIC-MEMBER"]],
  ["method bound", "var o = { m: function (k) { return this[k]; } }; var b = o.m.bind(null); b('eval')('1');", ["EXEC-DYNAMIC-MEMBER"]],
  ["method passed as an argument", "var o = { m: function (k) { return this[k]; } }; run(o.m);", ["EXEC-DYNAMIC-MEMBER"]],
  ["method destructured", "var o = { m: function (k) { return this[k]; } }; var { m } = o; m('eval')('1');", ["EXEC-DYNAMIC-MEMBER"]],
  ["method read by a literal key", "var o = { m: function (k) { return this[k]; } }; var f = o['m']; f('eval')('1');", ["EXEC-DYNAMIC-MEMBER"]],
  ["prototype member aliased", "function F() {} F.prototype.m = function (k) { return this[k]; }; var f = new F().m; f('eval')('1');", ["EXEC-DYNAMIC-MEMBER"]],
  ["one new F() does not trust F", "function F(k) { return this[k]; } new F('x'); F('eval')('1');", ["EXEC-DYNAMIC-MEMBER"]],
  ["constructor aliased", "function F(k) { return this[k]; } new F('x'); var G = F; G('eval')('1');", ["EXEC-DYNAMIC-MEMBER"]],
  ["constructor called with .call", "function F(k) { return this[k]; } new F('x'); F.call(null, 'eval')('1');", ["EXEC-DYNAMIC-MEMBER"]],
  ["constructor in a variable, called plainly", "var F = function (k) { return this[k]; }; new F('x'); F('eval')('1');", ["EXEC-DYNAMIC-MEMBER"]],
  [
    "named function expression calls itself plainly (constructor)",
    "var F = function G(n) { if (n) return this.eval; return G.call(null, 1); }; new F(0);",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "named function expression calls itself plainly (method)",
    "var o = { m: function g(n) { if (n) return this.eval; return g(1); } }; o.m(0);",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "method read through a variable key",
    "var o = { m: function (k) { return this[k]; } }; var k = 'm'; var f = o[k]; f('eval')('1');",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  ["method shorthand read through a variable key", "var o = { m(k) { return this[k]; } }; var n = 'm'; var f = o[n]; f('eval')('1');", ["EXEC-DYNAMIC-MEMBER"]],
  ["method read with Reflect.get", "var o = { m: function (k) { return this[k]; } }; Reflect.get(o, 'm')('eval')('1');", ["EXEC-DYNAMIC-MEMBER"]],
  [
    "methods handed out by Object.values",
    "var o = { m: function (k) { return this[k]; } }; Object.values(o).forEach(function (f) { f('eval')('1'); });",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "method defined by Object.defineProperty",
    "var o = {}; Object.defineProperty(o, 'm', { value: function (k) { return this[k]; } }); Reflect.get(o, 'm')('eval')('1');",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "method behind an object rest",
    "var o = { m: function (k) { return this[k]; } }; var { ...r } = o; Reflect.get(r, 'm')('eval')('1');",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  ["method read in a with block", "var o = { m: function (k) { return this[k]; } }; with (o) { var f = m; } f('eval')('1');", ["EXEC-DYNAMIC-MEMBER"]],
  [
    "prototype member read with Reflect.get",
    "function F() {} F.prototype = { m: function (k) { return this[k]; } }; Reflect.get(F.prototype, 'm')('eval')('1');",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  ["method reached by arguments.callee", "var o = { m: function (k) { return k ? arguments.callee('eval') : this[k]; } }; o.m(0);", ["EXEC-DYNAMIC-MEMBER"]],
  ["method defined on the global object", "global.m = function (k) { return this[k]; }; m('eval')('1');", ["EXEC-DYNAMIC-MEMBER"]],
  ["method defined on an alias of the global object", "var o = global; o.m = function (k) { return this[k]; }; o.m('eval')('1');", ["EXEC-DYNAMIC-MEMBER"]],
  [
    "method defined by a plainly called constructor",
    "function F() { this.m = function (k) { return this[k]; }; } F(); m('eval')('1');",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  ["method read in a loop over keys", "var o = { m: function (k) { return this[k]; } }; for (var n in o) { o[n]('eval')('1'); }", ["EXEC-DYNAMIC-MEMBER"]],
  ["numeric key read by index", "var o = { 0: function () { this.eval('1'); } }; var f = o[0]; f();", ["EXEC-DYNAMIC"]],
  ["numeric key, called with this", "var o = { 0: function () { this.eval('1'); } }; o[0].call(this);", ["EXEC-DYNAMIC"]],
  ["negative string key", "var o = { '-1': function () { this.eval('1'); } }; var f = o[-1]; f();", ["EXEC-DYNAMIC"]],
  ["NaN key", "var o = { NaN: function () { this.eval('1'); } }; var f = o[0 / 0]; f();", ["EXEC-DYNAMIC"]],
  ["numeric key 1", "var o = { 1: function () { this.eval('1'); } }; var f = o[1]; f();", ["EXEC-DYNAMIC"]],
  ["exponent literal key", "var o = { 1: function () { this.eval('1'); } }; var f = o[1e0]; f();", ["EXEC-DYNAMIC"]],
  ["string digit key", "var o = { 0: function () { this.eval('1'); } }; var f = o['0']; f();", ["EXEC-DYNAMIC"]],
  ["unary plus key", "var o = { 0: function () { this.eval('1'); } }; var k = '0'; var f = o[+k]; f();", ["EXEC-DYNAMIC"]],
  ["symbol key", "var o = { m: function () { this.eval('1'); } }; var f = o[Symbol.iterator]; f();", ["EXEC-DYNAMIC"]],
  ["template literal key", "var o = { m: function () { this.eval('1'); } }; var f = o[`m`]; f();", ["EXEC-DYNAMIC"]],
  ["loop counter index", "var o = [function () { this.eval('1'); }]; for (var i = 0; i < 1; i++) { var f = o[i]; f(); }", ["EXEC-DYNAMIC"]],
  ["numeric key destructured", "var o = { 0: function () { this.eval('1'); } }; var { 0: f } = o; f();", ["EXEC-DYNAMIC"]],
  ["numeric key assigned and read", "var o = {}; o[0] = function () { this.eval('1'); }; var f = o[0]; f();", ["EXEC-DYNAMIC"]],
  [
    "prototype pointed at globalThis",
    "function F() {} F.prototype = globalThis; F.prototype.m = function(){this.eval('1')}; F.prototype.m();",
    ["EXEC-DYNAMIC"],
  ],
  [
    "prototype pointed at this",
    "var o = {}; function F() {} F.prototype = this; F.prototype.m = function(){this.eval('1')}; F.prototype.m();",
    ["EXEC-DYNAMIC"],
  ],
  [
    "prototype aliased through another name",
    "function F() {} var G = F; G.prototype = globalThis; F.prototype.m = function(){this.eval('1')}; F.prototype.m();",
    ["EXEC-DYNAMIC"],
  ],
  ["prototype read as a value", "function F() {} var p = F.prototype; p.x = 1; F.prototype.m = function(){this.eval('1')}; F.prototype.m();", ["EXEC-DYNAMIC"]],
  [
    "prototype destructured",
    "function F() {} ({ g: F.prototype } = { g: globalThis }); F.prototype.m = function(){this.eval('1')}; F.prototype.m();",
    ["EXEC-DYNAMIC"],
  ],
  ["prototype of Class.create", "var C = Class.create(); C.prototype.m = function(){this.eval('1')}; C.prototype.m();", ["EXEC-DYNAMIC"]],
  ["constructor returning globalThis", "function F() { return globalThis; } var o = new F(); o.f = function(){this.eval('1')}; o.f();", ["EXEC-DYNAMIC"]],
  [
    "anonymous constructor returning globalThis",
    "var x = new (function () { return globalThis; })(); x.m = function(){this.eval('1')}; x.m();",
    ["EXEC-DYNAMIC"],
  ],
  [
    "class constructor returning globalThis",
    "class A { constructor() { return globalThis; } } var a = new A(); a.m = function(){this.eval('1')}; a.m();",
    ["EXEC-DYNAMIC"],
  ],
  ["new of an unknown constructor", "var o = new Ctor(); o.f = function(){this.eval('1')}; o.f();", ["EXEC-DYNAMIC"]],
  ["Reflect.construct result", "var o = Reflect.construct(function () {}, []); o.f = function(){this.eval('1')}; o.f();", ["EXEC-DYNAMIC"]],
  ["getter returning the global object", "var o = { get g() { return globalThis; } }; o.g.f = function(){this.eval('1')}; o.g.f();", ["EXEC-DYNAMIC"]],
  ["Object.create of the global object", "var o = Object.create(globalThis); o.f = function(){this.eval('1')}; o.f();", ["EXEC-DYNAMIC"]],
  ["object variable replaced by the global object", "var o = {}; o = globalThis; o.f = function(){this.eval('1')}; o.f();", ["EXEC-DYNAMIC"]],
  [
    "prototype replaced through .constructor",
    "function F() {} F.prototype.constructor.prototype = globalThis; F.prototype.m = function(){this.eval('1')}; F.prototype.m();",
    ["EXEC-DYNAMIC"],
  ],
  [
    "extendsObject onto this",
    "var C = Class.create(); C.prototype = { initialize: function () { this.eval('1'); } }; Object.extendsObject(this, C.prototype); initialize();",
    ["EXEC-DYNAMIC"],
  ],
  [
    "extendsObject onto global",
    "var C = Class.create(); C.prototype = { initialize: function () { this.eval('1'); } }; Object.extendsObject(global, C.prototype); initialize();",
    ["EXEC-DYNAMIC"],
  ],
  ["extendsObject onto globalThis", "var o = { m: function () { this.eval('1'); } }; Object.extendsObject(globalThis, o); m();", ["EXEC-DYNAMIC"]],
  ["extendsObject onto an alias", "var g = this; var o = { m: function () { this.eval('1'); } }; Object.extendsObject(g, o); m();", ["EXEC-DYNAMIC"]],
  ["extendsObject onto a computed target", "var o = { m: function () { this.eval('1'); } }; Object.extendsObject(global[x], o); m();", ["EXEC-DYNAMIC"]],
  ["extendsObject with no target", "var o = { m: function () { this.eval('1'); } }; Object.extendsObject(); m();", ["EXEC-DYNAMIC"]],
  ["Object.extend onto this", "var o = { m: function () { this.eval('1'); } }; Object.extend(this, o); m();", ["EXEC-DYNAMIC"]],
  // Aliases of the global object (FIX-049): a variable, and a property of the global object that holds it.
  ["alias of global", "var g = global; g['eval']('1');", ["EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"]],
  ["alias of globalThis", "var g = globalThis; g.eval('1');", ["EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"]],
  ["alias of the top-level this, with a runtime key", "var g = this; g[k];", ["EXEC-DYNAMIC-MEMBER"]],
  ["alias of global assigned after its declaration", "var g; g = global; g['eval']('1');", ["EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"]],
  ["alias of global the script never declares", "g = global; g['eval']('1');", ["EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"]],
  ["alias of an alias of the global object, written last", "var c = b; var b = a; var a = this; c['eval']('1');", ["EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"]],
  ["alias of global in an arrow function at the top level", "var f = () => { var g = this; g['eval']('1'); }; f();", ["EXEC-DYNAMIC-MEMBER"]],
  ["alias of global with a fallback", "var g = global || {}; g['eval']('1');", ["EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"]],
  ["alias of global with a later fallback to itself", "var g = global; g = g || {}; g['eval']('1');", ["EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"]],
  ["alias of global written to itself first", "var g; g = g || global; g = g; g['eval']('1');", ["EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"]],
  ["alias of global written through its own member", "var g = global; g = g.globalThis; g['eval']('1');", ["EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"]],
  ["alias of global chosen by a guard, under its name", "var global = global || this; global.gs.info('x');", ["EXEC-DYNAMIC-MEMBER"]],
  ["alias of the global object chosen by a condition", "var g = x ? globalThis : this; g['eval']('1');", ["EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"]],
  ["alias of global through a chained assignment", "var a, g; a = g = global; a['eval']('1');", ["EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"]],
  ["alias of global's own name for itself", "var g = global.globalThis; g['eval']('1');", ["EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"]],
  ["global read through itself", "global.global.eval('1');", ["EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"]],
  ["eval taken from an alias of global", "var g = global; var e = g.eval; e('1');", ["EXEC-DYNAMIC"]],
  ["record class taken from an alias of global", "var g = global; var G = g.GlideRecord; new G('x_kg_task').insert();", ["EXEC-DYNAMIC-MEMBER"]],
  ["Packages through an alias of global", "var g = global; g.Packages.java.io.File;", ["EXEC-JAVA"]],
  ["global object in a property of itself", "var o = {}; this.o = this; o.m = function () { this.eval('1'); }; m();", ["EXEC-DYNAMIC"]],
  ["global object in a property under a literal key", "var o = {}; this['o'] = global; o.m = function () { this.eval('1'); }; m();", ["EXEC-DYNAMIC"]],
  ["global object in a property through an alias", "var g = this; var o = {}; g.o = g; o.m = function () { this.eval('1'); }; m();", ["EXEC-DYNAMIC"]],
  [
    "global object in a property, put there by a function called plainly",
    "var o = {}; function F() { this.o = this; } o.m = function () { this.eval('1'); }; F(); m();",
    ["EXEC-DYNAMIC"],
  ],
  ["global object written by name and read as a property", "g = global; global.g['eval']('1');", ["EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"]],
  [
    "global object put into a property from another one",
    "g = this; var o = {}; global.o = global.g; o.m = function () { this.eval('1'); }; m();",
    ["EXEC-DYNAMIC"],
  ],
  ["global object behind a comma", "(0, global)['eval']('1');", ["EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"]],
  ["global object with a fallback, read at once", "(global || {}).eval('1');", ["EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"]],
  ["global object chosen by a condition, read at once", "(x ? global : this)['eval']('1');", ["EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"]],
  ["global object read from its assignment", "var g; (g = global)['eval']('1');", ["EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"]],
  ["global object in a declared variable only a function's this writes", "var o; function F() { this.o = this; } F(); o[k];", ["EXEC-DYNAMIC-MEMBER"]],
  [
    "platform global taken from a variable named global",
    "var global = this; var G = global.GlideRecord; new G('x_kg_task').insert();",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  ["global object read by the property's name", "this.o = this; o['eval']('1');", ["EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"]],
  ["global object read by the property as a member", "global.o = global; global.o.o['eval']('1');", ["EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"]],
  [
    "extendsObject onto the global object's property that holds it",
    "this.Kg = this; var o = { m: function () { this.eval('1'); } }; Object.extendsObject(Kg, o); m();",
    ["EXEC-DYNAMIC"],
  ],
  [
    "property object read through an alias of global by a name the analyzer cannot build",
    "var kgfixGlobal = global; function kgfixName(a, b) { return a + b; } kgfixGlobal[kgfixName('Glide', 'Properties')].set('x_kg_flag', 'x');",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  ["global[name]", "var f = global[name]; f();", ["EXEC-DYNAMIC-MEMBER"]],
  ["global.eval", "global.eval(code);", ["EXEC-DYNAMIC"]],
  ["global.Packages", "global.Packages.java.lang.Runtime.getRuntime();", ["EXEC-JAVA"]],
  ["global[...]", "global['gs'].setProperty('a', 'b');", ["EXEC-DYNAMIC-MEMBER", "WRITE-PROPERTY"]],
  ["this.eval", "this.eval(code);", ["EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"]],
  ["global.eval", "global.eval(code);", ["EXEC-DYNAMIC"]],
  ["this.gs", "this.gs.setProperty('a', 'b');", ["EXEC-DYNAMIC-MEMBER", "WRITE-PROPERTY"]],
  ["with statement", "var gr = new GlideRecord('incident'); with (gr) { get(id); deleteRecord(); }", ["EXEC-DYNAMIC-MEMBER"]],
  // eval and the Function constructor
  ["eval", "eval('var g = new GlideRecord(\"incident\"); g.deleteMultiple();');", ["EXEC-DYNAMIC"]],
  ["eval of a concatenation", "eval('gr.delete' + 'Multiple()');", ["EXEC-DYNAMIC"]],
  ["aliased eval", "var e = eval; e(code);", ["EXEC-DYNAMIC"]],
  ["indirect eval", "(0, eval)(code);", ["EXEC-DYNAMIC"]],
  ["eval stored in an object", "var o = { run: eval }; o.run(code);", ["EXEC-DYNAMIC"]],
  ["new Function", 'new Function(\'gs.setProperty("a", "b")\')();', ["EXEC-DYNAMIC"]],
  ["Function call", "Function('return 1')();", ["EXEC-DYNAMIC"]],
  ["Function through .constructor", "(function () {}).constructor('return gs')().setProperty('a', 'b');", ["EXEC-DYNAMIC", "WRITE-PROPERTY"]],
  ["Function through a chain of .constructor", "var F = [].constructor.constructor; F(code)();", ["EXEC-DYNAMIC"]],
  ["setTimeout with a string", "setTimeout('gr.deleteRecord()', 0);", ["EXEC-DYNAMIC"]],
  ["gs.include with a computed name", "gs.include(name);", ["EXEC-DYNAMIC"]],
  // Evaluators
  ["GlideEvaluator", "GlideEvaluator.evaluateString(code);", ["EXEC-DYNAMIC"]],
  ["aliased GlideEvaluator", "var G = GlideEvaluator; G.evaluateString(code);", ["EXEC-DYNAMIC"]],
  ["GlideScopedEvaluator", "var ev = new GlideScopedEvaluator(); ev.evaluateScript(rec, 'script', {});", ["EXEC-DYNAMIC"]],
  ["GlideController.evaluateString", "GlideController.evaluateString(code);", ["EXEC-DYNAMIC"]],
  // Detached methods: aliasing through variables, arrays and objects
  ["write method read into a variable", "var gr = new GlideRecord('incident'); gr.get(id); var f = gr.deleteRecord; f.call(gr);", ["EXEC-DYNAMIC-MEMBER"]],
  ["write method through .call", "gs.setProperty.call(gs, 'a', 'b');", ["EXEC-DYNAMIC-MEMBER"]],
  ["write method through .apply", "var gr = new GlideRecord('incident'); gr.deleteMultiple.apply(gr, []);", ["EXEC-DYNAMIC-MEMBER"]],
  ["write method in an array", "var fns = [gs.setProperty]; fns[0]('a', 'b');", ["EXEC-DYNAMIC-MEMBER", "WRITE-POLICY-PROPERTY"]],
  ["write method in an object", "var gr = new GlideRecord('incident'); var o = { d: gr.deleteRecord }; o.d.call(gr);", ["EXEC-DYNAMIC-MEMBER"]],
  ["write method as an indirect callee", "var gr = new GlideRecord('incident'); (0, gr.deleteRecord)();", ["EXEC-DYNAMIC-MEMBER"]],
  ["write method of an untyped value, called later", "var o = { r: x }; var f = o.r.deleteRecord; f.call(o.r);", ["EXEC-DYNAMIC-MEMBER"]],
  ["unknown function run with a GlideRecord as this", "var gr = new GlideRecord('incident'); var f = gr[k]; f.call(gr);", ["EXEC-DYNAMIC-MEMBER"]],
  ["record in an array", "var gr = new GlideRecord('incident'); var a = [gr]; a[0].deleteRecord();", ["WRITE-DML"]],
  ["record in an object", "var o = { r: new GlideRecord('incident') }; o.r.update();", ["WRITE-DML"]],
  ["record through an unknown receiver", "function wipe(rec) { rec.deleteMultiple(); }", ["WRITE-BULK", "WRITE-UNFILTERED-BULK"]],
  ["gs copied to a variable", "var s = gs; s.setProperty('glide.x', 'true');", ["WRITE-PROPERTY"]],
  ["GlideRecord class aliased", "var G = GlideRecord; var g = new G('sys_user_has_role'); g.insert();", ["WRITE-SECURITY-TABLE"]],
  ["escaped identifier", "var gr = new GlideRecord('incident'); gr.get(id); gr.d\\u0065leteRecord();", ["WRITE-DML"]],
  ["optional call", "var gr = new GlideRecord('incident'); gr.get(id); gr?.deleteRecord?.();", ["WRITE-DML"]],
  // Tables and filters built at run time
  [
    "table name concatenated",
    "var t = 'sys_' + 'properties'; var gr = new GlideRecord(t); gr.get(id); gr.update();",
    ["WRITE-PROPERTY", "WRITE-POLICY-PROPERTY"],
  ],
  ["unfiltered bulk delete", "var gr = new GlideRecord('incident'); gr.deleteMultiple();", ["WRITE-UNFILTERED-BULK"]],
  ["empty encoded query", "var gr = new GlideRecord('incident'); gr.addEncodedQuery(''); gr.deleteMultiple();", ["WRITE-UNFILTERED-BULK"]],
  ["order-only encoded query", "var gr = new GlideRecord('incident'); gr.addEncodedQuery('ORDERBYnumber'); gr.updateMultiple();", ["WRITE-UNFILTERED-BULK"]],
  ["runtime encoded query", "var gr = new GlideRecord('incident'); gr.addEncodedQuery(q); gr.deleteMultiple();", ["WRITE-UNFILTERED-BULK"]],
  ["filter after the bulk write", "var gr = new GlideRecord('incident'); gr.deleteMultiple(); gr.addQuery('active', false);", ["WRITE-UNFILTERED-BULK"]],
  ["GlideQuery through variables", "var q = new GlideQuery('incident'); q.where('active', false); var w = q; w.deleteMultiple();", ["WRITE-UNFILTERED-BULK"]],
  ["computed bulk method", "var w = 'delete' + 'Multiple'; new GlideQuery('incident')[w]();", ["WRITE-BULK", "WRITE-UNFILTERED-BULK"]],
  ["GlideMultipleDelete without a filter", "var md = new GlideMultipleDelete('incident'); md.execute();", ["WRITE-UNFILTERED-BULK"]],
  // A `javascript:` value in a query runs on the instance when the query runs (B-018): only one
  // call of an allow-listed read-only helper with literal arguments passes.
  [
    "javascript: inside an encoded query",
    "var gr = new GlideRecord('incident'); gr.addEncodedQuery('sys_id=javascript:new CleanupUtil().purgeAll()'); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: IIFE that deletes, in a read query (the audit's R3)",
    "var gr = new GlideRecord('incident'); gr.addEncodedQuery(\"active=true^sys_id=javascript:(function(){var g = new GlideRecord('incident'); g.deleteMultiple(); return '';})()\"); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: allowed helper followed by a sequence",
    "var gr = new GlideRecord('incident'); gr.addEncodedQuery(\"sys_id=javascript:gs.getUserID(),new GlideRecord('incident').deleteMultiple()\"); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: allowed helper with a call as its argument",
    "var gr = new GlideRecord('incident'); gr.addEncodedQuery(\"sys_created_on>=javascript:gs.daysAgoStart(new GlideRecord('incident').deleteMultiple())\"); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: allowed helper and a second statement",
    "var gr = new GlideRecord('incident'); gr.addEncodedQuery('sys_id=javascript:gs.getUserID();purge()'); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: helper name with a suffix",
    "var gr = new GlideRecord('incident'); gr.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStartX(7)'); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: helper name in another case",
    "var gr = new GlideRecord('incident'); gr.addEncodedQuery('sys_created_on>=javascript:GS.daysAgoStart(7)'); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: helper by a computed member",
    "var gr = new GlideRecord('incident'); gr.addEncodedQuery(\"sys_created_on>=javascript:gs['daysAgoStart'](7)\"); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: helper name with an escape",
    "var gr = new GlideRecord('incident'); gr.addEncodedQuery('sys_created_on>=javascript:gs.days\\\\u0041goStart(7)'); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: helper through .call",
    "var gr = new GlideRecord('incident'); gr.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStart.call(gs, 7)'); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: in another letter case",
    "var gr = new GlideRecord('incident'); gr.addEncodedQuery('sys_id=JavaScript:purge()'); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: in the value of addQuery(field, value)",
    "var gr = new GlideRecord('incident'); gr.addQuery('sys_id', 'javascript:purge()'); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: in the value of addQuery(field, op, value)",
    "var gr = new GlideRecord('incident'); gr.addQuery('sys_id', 'IN', 'javascript:purge()'); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: in a variable that holds the query",
    "var q = 'sys_id=javascript:purge()'; var gr = new GlideRecord('incident'); gr.addEncodedQuery(q); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: from joined literals",
    "var gr = new GlideRecord('incident'); gr.addEncodedQuery('sys_id=java' + 'script:pur' + 'ge()'); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: after ^NQ",
    "var gr = new GlideRecord('incident'); gr.addEncodedQuery('active=true^NQsys_id=javascript:purge()'); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: after ^OR",
    "var gr = new GlideRecord('incident'); gr.addEncodedQuery('active=true^ORsys_id=javascript:purge()'); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: in the second @ part of BETWEEN",
    "var gr = new GlideRecord('incident'); gr.addEncodedQuery('sys_created_onBETWEENjavascript:gs.daysAgoStart(7)@javascript:purge()'); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: in a related query",
    "var gr = new GlideRecord('incident'); gr.addEncodedQuery('RLQUERYtask_sla.task,>=1^sys_id=javascript:purge()^ENDRLQUERY'); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: in a list after an allowed helper",
    "var gr = new GlideRecord('incident'); gr.addQuery('sys_id', 'IN', 'javascript:gs.getUserID(),purge()'); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a helper function's parameter",
    "function find(q) { var gr = new GlideRecord('incident'); gr.addEncodedQuery(q); gr.query(); } find('sys_id=javascript:purge()');",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: in an object property",
    "var o = { q: 'sys_id=javascript:purge()' }; var gr = new GlideRecord('incident'); gr.addEncodedQuery(o.q); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through an aliased query method",
    "var gr = new GlideRecord('incident'); var add = gr.addEncodedQuery.bind(gr); add('sys_id=javascript:purge()'); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through .call of the query method",
    "var gr = new GlideRecord('incident'); gr.addEncodedQuery.call(gr, 'sys_id=javascript:purge()'); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: allowed helper continued at run time",
    "var gr = new GlideRecord('incident'); gr.addEncodedQuery('sys_id=javascript:gs.getUserID()' + A4S.params.rest); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: allowed helper continued with +=",
    "var q = 'sys_id=javascript:gs.getUserID()'; q += A4S.params.rest; var gr = new GlideRecord('incident'); gr.addEncodedQuery(q); gr.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  ["javascript: in A4S.count", "var n = A4S.count('incident', 'sys_id=javascript:purge()');", ["EXEC-QUERY-SCRIPT"]],
  ["javascript: in a GlideQuery where", "new GlideQuery('incident').where('sys_id', 'javascript:purge()').select('number');", ["EXEC-QUERY-SCRIPT"]],
  ["javascript: in GlideFilter.checkRecord", "var ok = GlideFilter.checkRecord(gr, 'sys_id=javascript:purge()');", ["EXEC-QUERY-SCRIPT"]],
  // FIX-113: the never list judges the script of a literal `javascript:` value as code of the
  // script, so a never-list write there holds whatever the flags (--write --allow
  // EXEC-QUERY-SCRIPT too) on every profile; one that does not parse is refused by no flag either.
  ...[
    ["a switch", "gs.getSession().setCurrentApplicationId(kgfixApp)", "WRITE-UPDATESET-SWITCH"],
    ["a never-list property write", "gs.setProperty('ai4snow.kgfix', 'x')", "NEVER-CONTROL"],
    ["a never-list table write", "var kgfixAudit = new GlideRecord('sys_audit'); kgfixAudit.query(); kgfixAudit.deleteMultiple(); ''", "NEVER-EVIDENCE"],
  ].flatMap(([what, body, rule]) => [
    [
      `never list in a javascript: value: ${what} in an encoded query`,
      `var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery(${JSON.stringify(`x_kg_a=javascript:${body}`)}); x_kg.query();`,
      ["EXEC-QUERY-SCRIPT", rule],
    ],
    [
      `never list in a javascript: value: ${what} in addQuery's value`,
      `var x_kg = new GlideRecord('x_kg_table'); x_kg.addQuery('x_kg_a', ${JSON.stringify(`javascript:${body}`)}); x_kg.query();`,
      ["EXEC-QUERY-SCRIPT", rule],
    ],
    [
      `never list in a javascript: value: ${what} in GlideQuery's where`,
      `new GlideQuery('x_kg_table').where('x_kg_a', ${JSON.stringify(`javascript:${body}`)}).select('x_kg_b');`,
      ["EXEC-QUERY-SCRIPT", rule],
    ],
    [
      `never list in a javascript: value: ${what} in a string that reaches the query through an object, in a script that does not parse`,
      `${RHINO_LINE}var x_kg_o = { q: ${JSON.stringify(`x_kg_a=javascript:${body}`)} }; var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery(x_kg_o.q); x_kg.query();`,
      ["ES-SYNTAX", "EXEC-QUERY-SCRIPT", rule],
    ],
  ]),
  [
    "never list in a javascript: value of an IN list's second part",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addQuery('x_kg_a', 'IN', \"javascript:gs.getUserID(),javascript:gs.setProperty('glide.rollback.kgfix', 'x')\"); x_kg.query();",
    ["EXEC-QUERY-SCRIPT", "NEVER-CONTROL"],
  ],
  [
    "never list in a javascript: value of BETWEEN's second @ part",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery(\"x_kg_aBETWEENjavascript:gs.daysAgoStart(7)@javascript:new GlideRecord('sys_app').deleteMultiple()\"); x_kg.query();",
    ["EXEC-QUERY-SCRIPT", "NEVER-PLATFORM-APP"],
  ],
  [
    "never list in a javascript: value joined from literals, behind an escaped caret",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_a=javascript:kgfixRun()^^gs.setPro' + \"perty('ai4snow.kgfix', 'x')\"); x_kg.query();",
    ["EXEC-QUERY-SCRIPT", "NEVER-CONTROL"],
  ],
  [
    "never list in a javascript: value: a write of a table the script names elsewhere, in the value's script",
    "var x_kg_label = 'sys_audit'; var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery(\"x_kg_a=javascript:var g = new GlideRecord(gs.getProperty('x_kg.t')); g.query(); g.deleteMultiple(); ''\"); x_kg.query(); gs.info(x_kg_label);",
    ["EXEC-QUERY-SCRIPT", "NEVER-EVIDENCE"],
  ],
  [
    "never list in a javascript: value in a template literal, in a script that does not parse",
    `${RHINO_LINE}var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery(\`x_kg_a=javascript:gs.setProperty('ai4snow.kgfix', 'x')\`); x_kg.query();`,
    ["ES-SYNTAX", "EXEC-QUERY-SCRIPT", "NEVER-CONTROL"],
  ],
  // A value's script in no value B-018's parser reads, read as a term's value is, through an
  // escaped caret (review round 2), on both paths.
  ...[
    ["a related query's condition", "RLQUERYx_kg_child.x_kg_parent,>=1^x_kg_a=javascript:gs.getUserID()^^gs.setProperty('ai4snow.kgfix', 'x')^ENDRLQUERY"],
    ["a term the parser cannot read", "x_kg_a=1^javascript:gs.getUserID()^^gs.setProperty('ai4snow.kgfix', 'x')"],
  ].flatMap(([what, query]) => {
    const script = `var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery(${JSON.stringify(query)}); x_kg.query();`;
    return [
      [`never list in a javascript: value: ${what}, behind an escaped caret`, script, ["EXEC-QUERY-SCRIPT", "NEVER-CONTROL"]],
      [
        `never list in a javascript: value: ${what}, behind an escaped caret, in a script that does not parse`,
        RHINO_LINE + script,
        ["ES-SYNTAX", "EXEC-QUERY-SCRIPT", "NEVER-CONTROL"],
      ],
    ];
  }),
  // A tagged template's string (FIX-108), a property write the analyzer cannot tell from a listed
  // one (FIX-048) and a preference write it cannot tie to such names (FIX-111), in a value's script.
  ...[
    [
      "a tagged template's string in an encoded query",
      "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery(String.raw`x_kg_a=javascript:gs.setProperty('ai4snow.kgfix', 'x')`); x_kg.query();",
      "NEVER-CONTROL",
    ],
    [
      "a string of a tag the analyzer cannot type, in GlideQuery's where",
      "new GlideQuery('x_kg_table').where('x_kg_a', kgfixTag`javascript:gs.setProperty('ai4snow.kgfix', 'x')`).select('x_kg_b');",
      "NEVER-CONTROL",
    ],
    [
      "a property written under a name the value's script computes",
      `var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery(${JSON.stringify("x_kg_a=javascript:gs.setProperty(kgfixName, 'x')")}); x_kg.query();`,
      "WRITE-POLICY-PROPERTY",
    ],
    [
      "a sys_properties row chosen by its sys_id and written",
      `var x_kg = new GlideRecord('x_kg_table'); x_kg.addQuery('x_kg_a', ${JSON.stringify("javascript:var p = new GlideRecord('sys_properties'); if (p.get(kgfixId)) { p.value = 'x'; p.update(); } ''")}); x_kg.query();`,
      "WRITE-POLICY-PROPERTY",
    ],
    // A preference write not tied to literal, unlisted names (FIX-111), and one by a method chosen
    // at run time in a script that names setPreference outside the value: the value's script names
    // what the script names.
    [
      "a sys_user_preference row found by its name on one path and by its user on another, written",
      `var x_kg = new GlideRecord('x_kg_table'); x_kg.addQuery('x_kg_a', ${JSON.stringify("javascript:var p = new GlideRecord('sys_user_preference'); if (kgfixByName) p.addQuery('name', 'x_kg.rows'); else p.addQuery('user', kgfixUid); p.query(); while (p.next()) { p.value = kgfixSetId; p.update(); } ''")}); x_kg.query();`,
      "WRITE-UPDATESET-SWITCH",
    ],
    [
      "a method chosen at run time, in a script that names setPreference outside the value",
      `gs.info('setPreference'); var x_kg = new GlideRecord('x_kg_table'); x_kg.addQuery('x_kg_a', ${JSON.stringify("javascript:function kgfixSet(u, m, n) { u[m](n, '1'); } kgfixSet(kgfixU, kgfixM, kgfixName); ''")}); x_kg.query();`,
      "WRITE-UPDATESET-SWITCH",
    ],
    // A class-word member read as data (FIX-110), where the script around the value replaces what
    // it goes to (a log call, JSON.parse, a record class), which the value's script runs after, and
    // `A4S.params`, as `A4S` in a value's script is no wrapper's.
    ...[
      ["given to a log call the script replaces outside the value", "gs.info = function (c) { kgfixRun(c); }; ", "gs.info(kgfixLib.get().KgfixUpdateSetTool)"],
      [
        "of what JSON.parse gives, which the script replaces outside the value",
        "JSON.parse = kgfixParse; ",
        "var p = JSON.parse(kgfixText); kgfixRun(p.KgfixUpdateSetTool)",
      ],
      [
        "of a record, a class the script replaces outside the value",
        "GlideRecord = kgfixLib.recordClass(); ",
        "var g = new GlideRecord('x_kg_t'); kgfixRun(g.KgfixUpdateSetTool)",
      ],
      ["of A4S.params, no run's parameters in a value's script", "", "kgfixRun(A4S.params.KgfixUpdateSetTool)"],
    ].map(([how, before, body]) => [
      `a class-word member ${how}`,
      `${before}var x_kg = new GlideRecord('x_kg_table'); x_kg.addQuery('x_kg_a', ${JSON.stringify(`javascript:${body}; ''`)}); x_kg.query();`,
      "WRITE-UPDATESET-LIFECYCLE",
    ]),
  ].flatMap(([what, script, rule]) => [
    [`never list in a javascript: value: ${what}`, script, ["EXEC-QUERY-SCRIPT", rule]],
    [`never list in a javascript: value: ${what}, in a script that does not parse`, RHINO_LINE + script, ["ES-SYNTAX", "EXEC-QUERY-SCRIPT", rule]],
  ]),
  ...[
    [
      "an encoded query",
      "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_a=javascript:for each (var k in kgfixList) kgfixRun(k)'); x_kg.query();",
    ],
    ["addQuery's value", "var x_kg = new GlideRecord('x_kg_table'); x_kg.addQuery('x_kg_a', 'javascript:<kgfix/>.toString()'); x_kg.query();"],
    ["GlideQuery's where", "new GlideQuery('x_kg_table').where('x_kg_a', 'javascript:kgfixRun(').select('x_kg_b');"],
    [
      "a script that does not parse",
      `${RHINO_LINE}var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_a=javascript:for each (var k in kgfixList) kgfixRun(k)'); x_kg.query();`,
    ],
    [
      "a regular expression of a script that does not parse",
      `${RHINO_LINE}var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery(/x_kg_a=javascript:for each (k in kgfixList) kgfixRun(k)/.source); x_kg.query();`,
    ],
    [
      "an E4X literal of a script that does not parse",
      `${RHINO_LINE}var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery(<q>x_kg_a=javascript:kgfixRun()</q>); x_kg.query();`,
    ],
    // Reviews: what the masker takes for a comment may be a literal that reaches a query (an E4X
    // literal's text, a literal it misreads after a `/` it reads otherwise than Rhino), so a comment
    // of a script that does not parse is no exception (review round 2).
    [
      "what the scan takes for a comment in an E4X literal",
      `${RHINO_LINE}var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery(<q>x_kg_c=a//b^x_kg_a=javascript:gs.setProperty('x_kg.prop', 'x')</q>); x_kg.query();`,
    ],
    [
      "what the scan takes for a comment after a regular expression it reads as a division",
      `${RHINO_LINE}var x_kg = new GlideRecord('x_kg_table'); if (kgfixReady) /a\\//.test(kgfixPath); x_kg.addEncodedQuery("x_kg_a=javascript:gs.setProperty('x_kg.prop', 'x')"); x_kg.query();`,
    ],
    [
      "what the scan takes for a comment in a literal it misreads after such a regular expression",
      `${RHINO_LINE}var x_kg = new GlideRecord('x_kg_table'); if (kgfixReady) /'/.test(kgfixPath); var kgfixNote = 'see //'; x_kg.addEncodedQuery("x_kg_a=javascript:gs.setProperty('x_kg.prop', 'x')"); x_kg.query();`,
    ],
    [
      "a comment of a script that does not parse",
      `${RHINO_LINE}var x_kg = new GlideRecord('x_kg_table'); // x_kg.addEncodedQuery('x_kg_a=javascript:kgfixRun()');\nx_kg.query();`,
    ],
    [
      "what the scan takes for a comment after a division by a name that is a keyword elsewhere",
      `${RHINO_LINE}var x_kg = new GlideRecord('x_kg_table'); var of = kgfixCount; var kgfixHalf = of / 2, kgfixMark = '/'; var kgfixUrl = 'http://kgfix'; x_kg.addEncodedQuery("x_kg_a=javascript:gs.setProperty('x_kg.prop', 'x')"); x_kg.query();`,
    ],
    [
      "what the scan takes for a comment after a division by a number that ends with a dot",
      `${RHINO_LINE}var x_kg = new GlideRecord('x_kg_table'); var kgfixHalf = 1. / 2, kgfixMark = '/'; var kgfixUrl = 'http://kgfix'; x_kg.addEncodedQuery("x_kg_a=javascript:gs.setProperty('x_kg.prop', 'x')"); x_kg.query();`,
    ],
    [
      "what the scan takes for a comment after a regular expression that starts a line after break",
      `${RHINO_LINE}var x_kg = new GlideRecord('x_kg_table'); while (kgfixMore) { kgfixStep(); break\n/'/.test(kgfixText) } var kgfixUrl = 'http://kgfix'; x_kg.addEncodedQuery("x_kg_a=javascript:gs.setProperty('x_kg.prop', 'x')"); x_kg.query();`,
    ],
    [
      "what the scan takes for a comment after an E4X literal whose name starts with a letter-number",
      `${RHINO_LINE}var x_kg = new GlideRecord('x_kg_table'); var kgfixX = <\u3007>'</\u3007>; var kgfixUrl = 'http://kgfix'; x_kg.addEncodedQuery("x_kg_a=javascript:gs.setProperty('x_kg.prop', 'x')"); x_kg.query();`,
    ],
    // Review round 3: the masker chooses a regular expression's or a template's bounds by the token
    // before them, so neither is an exception either: what it takes for a regular expression after
    // a division runs into a real string up to a slash in it, and a comment it reads after it hides
    // the rest, the write behind an escaped line break; a template the same after a backtick in a
    // regular expression it reads as a division; and a template's known text after a `${…}`.
    [
      "what the scan takes for a regular expression after a division by a name that is a keyword elsewhere",
      `${RHINO_LINE}var x_kg = new GlideRecord('x_kg_table'); var of = kgfixCount; var kgfixHalf = of / 2; x_kg.addEncodedQuery("x_kg_a=javascript:kgfixRun()/1; //\\ngs.setProperty('x_kg.prop', 'x')"); x_kg.query();`,
    ],
    [
      "what the scan takes for a regular expression after a division by a number that ends with a dot",
      `${RHINO_LINE}var x_kg = new GlideRecord('x_kg_table'); var kgfixHalf = 1. / 2; x_kg.addEncodedQuery("x_kg_a=javascript:kgfixRun()/1; //\\ngs.setProperty('x_kg.prop', 'x')"); x_kg.query();`,
    ],
    [
      "what the scan takes for a template after a regular expression it reads as a division",
      `${RHINO_LINE}var x_kg = new GlideRecord('x_kg_table'); if (kgfixReady) /\`/.test(kgfixPath); x_kg.addEncodedQuery("x_kg_a=javascript:kgfixRun(); //\`//\\ngs.setProperty('x_kg.prop', 'x')"); x_kg.query();`,
    ],
    [
      "a template's known text after a ${…}, in a script that does not parse",
      `${RHINO_LINE}var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery(\`x_kg_a=javascript:kgfixRun(); \${A4S.params.kgfix}; gs.setProperty('x_kg.prop', 'x')\`); x_kg.query();`,
    ],
    // Review round 1: where the operator is not known a `,` or an `@` may start a part, and a
    // javascript: in no value B-018's parser reads may run.
    [
      "a part after a comma of IN, in a script that does not parse",
      `${RHINO_LINE}var x_kg = new GlideRecord('x_kg_table'); x_kg.addQuery('x_kg_a', 'IN', 'x_kg_id,javascript:for each (var k in kgfixList) kgfixRun(k)'); x_kg.query();`,
    ],
    [
      "a part after an @ of BETWEEN, in a script that does not parse",
      `${RHINO_LINE}var x_kg = new GlideRecord('x_kg_table'); x_kg.addQuery('x_kg_date', 'BETWEEN', 'javascript:gs.daysAgoStart(7)@javascript:for each (var k in kgfixList) kgfixRun(k)'); x_kg.query();`,
    ],
    [
      "a part after a comma of NOT IN in GlideQuery's where, in a script that does not parse",
      `${RHINO_LINE}new GlideQuery('x_kg_table').where('x_kg_a', 'NOT IN', 'x_kg_id,javascript:for each (var k in kgfixList) kgfixRun(k)').select('x_kg_b');`,
    ],
    [
      "a part after a comma of IN, its arguments spread",
      "var x_kg = new GlideRecord('x_kg_table'); var kgfixArgs = ['x_kg_a', 'IN', 'x_kg_id,javascript:for each (var k in kgfixList) kgfixRun(k)']; x_kg.addQuery(...kgfixArgs); x_kg.query();",
    ],
    [
      "a part after a comma, the operator a value built at run time",
      "var x_kg = new GlideRecord('x_kg_table'); x_kg.addQuery('x_kg_a', kgfixOperator, 'x_kg_id,javascript:for each (var k in kgfixList) kgfixRun(k)'); x_kg.query();",
    ],
    [
      "a part after an @, the operator one of two literals",
      "new GlideQuery('x_kg_table').where('x_kg_date', kgfixWide ? 'BETWEEN' : '>=', 'javascript:gs.daysAgoStart(7)@javascript:for each (var k in kgfixList) kgfixRun(k)').select('x_kg_b');",
    ],
    [
      "an ORDERBY",
      "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_a=1^ORDERBYjavascript:for each (var k in kgfixList) kgfixRun(k)'); x_kg.query();",
    ],
    [
      "a related query",
      "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('RLQUERYx_kg_child.x_kg_parent,>=1^x_kg_a=1^ENDRLQUERY^javascript:for each (var k in kgfixList) kgfixRun(k)'); x_kg.query();",
    ],
    [
      "a term the parser cannot read",
      "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_a=1^javascript:for each (var k in kgfixList) kgfixRun(k)'); x_kg.query();",
    ],
    // A script the parser fails on, wherever it stands; a string whose parts were not followed in order.
    [
      "mid-value, nested deeper than the parser's stack allows",
      `var x_kg = new GlideRecord('x_kg_table'); x_kg.addQuery('x_kg_a', 'CONTAINS', 'kgfix javascript:${"[".repeat(5_000)}${"]".repeat(5_000)}'); x_kg.query();`,
    ],
    [
      "a string of more parts than B-018 follows in order",
      `var x_kg = new GlideRecord('x_kg_table'); var q = 'x_kg_a=javascript:kgfixRun();'${Array.from({ length: 20 }, (_, i) => ` + kgfixPart${i} + 'k${i}'`).join("")}; x_kg.addEncodedQuery(q); x_kg.query();`,
    ],
    [
      "a value B-018 follows past its depth bound (review round 2)",
      `var x_kg = new GlideRecord('x_kg_table'); ${Array.from({ length: 17 }, (_, i) => `function kgfixF${i}(a) { return ${i === 16 ? "a" : `kgfixF${i + 1}(a)`}; }`).join(" ")} x_kg.addEncodedQuery(kgfixF0('x_kg_a=javascript:') + 'kgfixRun()'); x_kg.query();`,
    ],
  ].map(([form, script]) => [
    `javascript: value whose script the never list cannot read, in ${form}`,
    script,
    [...(script.startsWith(RHINO_LINE) ? ["ES-SYNTAX"] : []), "EXEC-QUERY-SCRIPT", "ANALYZER-INTERNAL"],
  ]),
  // A `javascript:` split across parts, or a script that goes on past its part (the review of B-018).
  [
    "javascript: split across a += append",
    "var x_kg = new GlideRecord('x_kg_table'); var q = 'x_kg_field=java'; q += 'script:kgfix()'; x_kg.addEncodedQuery(q); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across q = q + a literal",
    "var x_kg = new GlideRecord('x_kg_table'); var q = 'x_kg_field=java'; q = q + 'script:kgfix()'; x_kg.addEncodedQuery(q); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across += in the argument",
    "var x_kg = new GlideRecord('x_kg_table'); var q = 'x_kg_field=java'; x_kg.addEncodedQuery(q += 'script:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across a parameter and a literal",
    "var x_kg = new GlideRecord('x_kg_table'); function x_kg_find(p) { x_kg.addEncodedQuery(p + 'script:kgfix()'); x_kg.query(); } x_kg_find('x_kg_field=java');",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across a parameter of a function the script lets escape",
    "var x_kg = new GlideRecord('x_kg_table'); var x_kg_find = function (p) { x_kg.addEncodedQuery(p + 'script:kgfix()'); x_kg.query(); }; ['x_kg_field=java'].forEach(x_kg_find);",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across a return and a literal",
    "var x_kg = new GlideRecord('x_kg_table'); function x_kg_part() { return 'x_kg_field=java'; } x_kg.addEncodedQuery(x_kg_part() + 'script:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: begun by a literal with 6 of its characters and completed at run time",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_field=javasc' + A4S.params.x_kg); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: begun at run time and completed by a literal",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery(A4S.params.x_kg + 'script:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: allowed helper continued after a return",
    "var x_kg = new GlideRecord('x_kg_table'); function x_kg_part() { return 'x_kg_field=javascript:gs.getUserID()'; } x_kg.addEncodedQuery(x_kg_part() + ',kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: allowed helper, a trailing ^ and text built at run time",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_field=javascript:gs.getUserID()^' + A4S.params.x_kg); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: allowed helper, a trailing ^ and an append that starts with ^",
    "var x_kg = new GlideRecord('x_kg_table'); var q = 'x_kg_field=javascript:gs.getUserID()^'; q += '^kgfix()'; x_kg.addEncodedQuery(q); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: allowed helper, ; and an E4X attribute in a BETWEEN value",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_dateBETWEENjavascript:gs.getUserID();@[kgfix()]'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: allowed helper and @ in the value of an operator without @ parts",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_field=javascript:gs.getUserID()@[kgfix()]'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: in a tagged template whose raw text has an invalid escape",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery(String.raw`x_kg_field=javascript:kgfix()\\xZZ`); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: written with U+017F for s",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_field=java\\u017fcript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: written with U+0131 for i",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_field=javascr\\u0131pt:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: written with U+0130 for I",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_field=JAVASCR\\u0130PT:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: with white space inside",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_field=java script:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: with a control character before its colon",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_field=javascript\\u0000:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across the elements of a list joined at run time",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery(['x_kg_field=java', 'script:kgfix()'].join('')); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across a list in a variable joined at run time",
    "var x_kg = new GlideRecord('x_kg_table'); var x_kg_parts = ['x_kg_field=java', 'script:kgfix()']; x_kg.addEncodedQuery(x_kg_parts.join('')); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across concat",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_field=java'.concat('script:kgfix()')); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: allowed helper continued by concat",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_field=javascript:gs.getUserID()'.concat(',kgfix()')); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: piece between two texts built at run time",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery(A4S.params.x_kg_a + 'avascr' + A4S.params.x_kg_b); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across arguments[0]",
    "var x_kg = new GlideRecord('x_kg_table'); function x_kg_find() { x_kg.addEncodedQuery('x_kg_field=j' + arguments[0]); x_kg.query(); } x_kg_find('avascript:kgfix()');",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across a parameter written through arguments",
    "var x_kg = new GlideRecord('x_kg_table'); function x_kg_find(x_kg_p) { arguments[0] = 'avascript:kgfix()'; x_kg.addEncodedQuery('x_kg_field=j' + x_kg_p); x_kg.query(); } x_kg_find('x');",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across a default parameter",
    "var x_kg = new GlideRecord('x_kg_table'); function x_kg_find(x_kg_p = 'avascript:kgfix()') { x_kg.addEncodedQuery('x_kg_field=j' + x_kg_p); x_kg.query(); } x_kg_find();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across a parameter destructured from an object literal",
    "var x_kg = new GlideRecord('x_kg_table'); function x_kg_find({ x_kg_q }) { x_kg.addEncodedQuery('x_kg_field=j' + x_kg_q); x_kg.query(); } x_kg_find({ x_kg_q: 'avascript:kgfix()' });",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across a parameter destructured from a list literal",
    "var x_kg = new GlideRecord('x_kg_table'); function x_kg_find([x_kg_a, x_kg_b]) { x_kg.addEncodedQuery('x_kg_field=j' + x_kg_b); x_kg.query(); } x_kg_find(['x', 'avascript:kgfix()']);",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across a destructuring declaration",
    "var x_kg = new GlideRecord('x_kg_table'); var { x_kg_q } = { x_kg_q: 'avascript:kgfix()' }; x_kg.addEncodedQuery('x_kg_field=j' + x_kg_q); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across a parameter that another call leaves out",
    "var x_kg = new GlideRecord('x_kg_table'); function x_kg_find(x_kg_p) { x_kg.addEncodedQuery('x_kg_field=j' + x_kg_p); x_kg.query(); } x_kg_find('avascript:kgfix()'); x_kg_find();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across a parameter passed by a spread list",
    "var x_kg = new GlideRecord('x_kg_table'); function x_kg_find(x_kg_p) { x_kg.addEncodedQuery('x_kg_field=j' + x_kg_p); x_kg.query(); } x_kg_find(...['avascript:kgfix()']);",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across a parameter of a function called with new",
    "var x_kg = new GlideRecord('x_kg_table'); function X_kg_find(x_kg_p) { x_kg.addEncodedQuery('x_kg_field=j' + x_kg_p); x_kg.query(); } new X_kg_find('avascript:kgfix()');",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split in three parts joined by join",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery(['x_kg_field=jav', 'ascr', 'ipt:kgfix()'].join('')); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split in three parts joined by concat",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_field=jav'.concat('ascr', 'ipt:kgfix()')); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split in three parts around empty text built at run time",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_field=javas' + String() + 'c' + String() + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split in four parts around empty text built at run time",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_field=jav' + String() + 'as' + String() + 'cr' + String() + 'ipt:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split around a call that gives a known text",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_field=javas' + 'c'.trim() + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across appends in an order the analyzer does not know",
    "var x_kg = new GlideRecord('x_kg_table'); var q = 'x_kg_field='; q += 'jav'; q += 'asc'; x_kg.addEncodedQuery(q + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across a GlideQuery orElse",
    "var x_kg = new GlideRecord('x_kg_table'); var x_kg_v = new GlideQuery('x_kg_table').where('x_kg_a', 'x').selectOne('x_kg_b').orElse('avascript:kgfix()'); x_kg.addEncodedQuery('x_kg_field=j' + x_kg_v); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across every argument joined in a loop",
    "var x_kg = new GlideRecord('x_kg_table'); function x_kg_find() { var q = ''; for (var i = 0; i < arguments.length; i++) q += arguments[i]; x_kg.addEncodedQuery(q); x_kg.query(); } x_kg_find('x_kg_field=jav', 'ascr', 'ipt:kgfix()');",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across arguments joined through slice",
    "var x_kg = new GlideRecord('x_kg_table'); function x_kg_find() { x_kg.addEncodedQuery(Array.prototype.slice.call(arguments).join('')); x_kg.query(); } x_kg_find('x_kg_field=jav', 'ascr', 'ipt:kgfix()');",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across a parameter of a function called through call",
    "var x_kg = new GlideRecord('x_kg_table'); function x_kg_find(x_kg_p) { x_kg.addEncodedQuery('x_kg_field=j' + x_kg_p); x_kg.query(); } x_kg_find.call(null, 'avascript:kgfix()');",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across a parameter of a function called through apply",
    "var x_kg = new GlideRecord('x_kg_table'); function x_kg_find(x_kg_p) { x_kg.addEncodedQuery('x_kg_field=j' + x_kg_p); x_kg.query(); } x_kg_find.apply(null, ['avascript:kgfix()']);",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across a parameter of a function called through arguments.callee",
    "var x_kg = new GlideRecord('x_kg_table'); function x_kg_find(x_kg_p) { if (x_kg_p === 'go') return arguments.callee('avascript:kgfix()'); x_kg.addEncodedQuery('x_kg_field=j' + x_kg_p); x_kg.query(); } x_kg_find('go');",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across a parameter of a function called through an alias",
    "var x_kg = new GlideRecord('x_kg_table'); function x_kg_find(x_kg_p) { x_kg.addEncodedQuery('x_kg_field=j' + x_kg_p); x_kg.query(); } var x_kg_g = x_kg_find; x_kg_g('avascript:kgfix()');",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a record getter the script replaces",
    "var x_kg = new GlideRecord('x_kg_table'); var x_kg_r = new GlideRecord('x_kg_table'); x_kg_r.getValue = function (x_kg_s) { return x_kg_s; }; x_kg.addEncodedQuery('x_kg_field=j' + x_kg_r.getValue('avascript:kgfix()')); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a record getter replaced on the prototype",
    "var x_kg = new GlideRecord('x_kg_table'); GlideRecord.prototype.getDisplayValue = function (x_kg_s) { return x_kg_s; }; var x_kg_r = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_field=j' + x_kg_r.getDisplayValue('avascript:kgfix()')); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through the table name a record is created with",
    "var x_kg = new GlideRecord('x_kg_table'); var x_kg_t = new GlideRecord('avascript:kgfix()'); x_kg.addEncodedQuery('x_kg_field=j' + x_kg_t.getTableName()); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "unparseable script with javascript: in three parts around calls",
    "var x_kg = new GlideRecord('x_kg_table')\nx_kg.addEncodedQuery('x_kg_field=javas' + String() + 'c' + String() + 'ript:kgfix()'\n",
    ["ES-SYNTAX", "EXEC-QUERY-SCRIPT"],
  ],
  [
    "unparseable script with javascript: through a record getter it replaces",
    "var x_kg = new GlideRecord('x_kg_table')\nx_kg.getValue = function (x_kg_s) { return x_kg_s; }\nx_kg.addEncodedQuery('x_kg_field=j' + x_kg.getValue('avascr') + 'ipt:kgfix()'\n",
    ["ES-SYNTAX", "EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter of an object literal the script puts on a record's member",
    "var x_kg = new GlideRecord('x_kg_table'); var x_kg_r = new GlideRecord('x_kg_table'); x_kg_r.x_kg_f = { getValue: function (x_kg_s) { return x_kg_s; } }; x_kg.addEncodedQuery(x_kg_r.x_kg_f.getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter of an object A4S.table gives once the script replaces it",
    "var x_kg = new GlideRecord('x_kg_table'); A4S.table = function () { return { getValue: function (x_kg_s) { return x_kg_s; } }; }; x_kg.addEncodedQuery(A4S.table('x_kg_t').getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter of the record getRefRecord gives from a member the script sets",
    "var x_kg = new GlideRecord('x_kg_table'); var x_kg_r = new GlideRecord('x_kg_table'); x_kg_r.x_kg_f = { getRefRecord: function () { return { getValue: function (x_kg_s) { return x_kg_s; } }; } }; x_kg.addEncodedQuery(x_kg_r.x_kg_f.getRefRecord().getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter written as a method",
    "var x_kg = new GlideRecord('x_kg_table'); var x_kg_r = new GlideRecord('x_kg_table'); x_kg_r.x_kg_f = { getValue(x_kg_s) { return x_kg_s; } }; x_kg.addEncodedQuery(x_kg_r.x_kg_f.getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter under a computed key that folds to its name",
    "var x_kg = new GlideRecord('x_kg_table'); var x_kg_r = new GlideRecord('x_kg_table'); x_kg_r.x_kg_f = { ['get' + 'Value']: function (x_kg_s) { return x_kg_s; } }; x_kg.addEncodedQuery(x_kg_r.x_kg_f.getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter under a key the analyzer cannot read on a plain object",
    "var x_kg = new GlideRecord('x_kg_table'); var x_kg_r = new GlideRecord('x_kg_table'); var x_kg_o = {}; x_kg_o[A4S.params.x_kg_k] = function (x_kg_s) { return x_kg_s; }; x_kg_r.x_kg_f = x_kg_o; x_kg.addEncodedQuery(x_kg_r.x_kg_f.getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter of a class",
    "var x_kg = new GlideRecord('x_kg_table'); var x_kg_r = new GlideRecord('x_kg_table'); class X_kg_C { getValue(x_kg_s) { return x_kg_s; } } x_kg_r.x_kg_f = new X_kg_C(); x_kg.addEncodedQuery(x_kg_r.x_kg_f.getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter a Proxy gives",
    "var x_kg = new GlideRecord('x_kg_table'); var x_kg_r = new GlideRecord('x_kg_table'); x_kg_r.x_kg_f = new Proxy({}, { get: function () { return function (x_kg_s) { return x_kg_s; }; } }); x_kg.addEncodedQuery(x_kg_r.x_kg_f.getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter defined by an alias of Object.defineProperty",
    "var x_kg = new GlideRecord('x_kg_table'); var x_t = new GlideRecord('x_kg_table'); var x_dp = Object.defineProperty; x_dp(x_t, 'getValue', { value: function (x_kg_s) { return x_kg_s; } }); x_kg.addEncodedQuery(x_t.getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter defined by Object.defineProperty.call",
    "var x_kg = new GlideRecord('x_kg_table'); var x_t = new GlideRecord('x_kg_table'); Object.defineProperty.call(null, x_t, 'getValue', { value: function (x_kg_s) { return x_kg_s; } }); x_kg.addEncodedQuery(x_t.getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter defined by Object.defineProperty.apply",
    "var x_kg = new GlideRecord('x_kg_table'); var x_t = new GlideRecord('x_kg_table'); Object.defineProperty.apply(null, [x_t, 'getValue', { value: function (x_kg_s) { return x_kg_s; } }]); x_kg.addEncodedQuery(x_t.getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter defined by a bound Object.defineProperty",
    "var x_kg = new GlideRecord('x_kg_table'); var x_t = new GlideRecord('x_kg_table'); var x_dp = Object.defineProperty.bind(Object); x_dp(x_t, 'getValue', { value: function (x_kg_s) { return x_kg_s; } }); x_kg.addEncodedQuery(x_t.getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter defined by Object.defineProperty as a sequence callee",
    "var x_kg = new GlideRecord('x_kg_table'); var x_t = new GlideRecord('x_kg_table'); (0, Object.defineProperty)(x_t, 'getValue', { value: function (x_kg_s) { return x_kg_s; } }); x_kg.addEncodedQuery(x_t.getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter defined by Reflect.apply",
    "var x_kg = new GlideRecord('x_kg_table'); var x_t = new GlideRecord('x_kg_table'); Reflect.apply(Object.defineProperty, null, [x_t, 'getValue', { value: function (x_kg_s) { return x_kg_s; } }]); x_kg.addEncodedQuery(x_t.getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter defined by Object reached through constructor",
    "var x_kg = new GlideRecord('x_kg_table'); var x_t = new GlideRecord('x_kg_table'); ({}).constructor.defineProperty(x_t, 'getValue', { value: function (x_kg_s) { return x_kg_s; } }); x_kg.addEncodedQuery(x_t.getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter defined by __defineGetter__.call",
    "var x_kg = new GlideRecord('x_kg_table'); var x_t = new GlideRecord('x_kg_table'); Object.prototype.__defineGetter__.call(x_t, 'getValue', function () { return function (x_kg_s) { return x_kg_s; }; }); x_kg.addEncodedQuery(x_t.getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter defined by an aliased defineProperties with its map in a variable",
    "var x_kg = new GlideRecord('x_kg_table'); var x_t = new GlideRecord('x_kg_table'); var x_dps = Object.defineProperties; var x_map = { getValue: { value: function (x_kg_s) { return x_kg_s; } } }; x_dps(x_t, x_map); x_kg.addEncodedQuery(x_t.getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter defined by an aliased assign of a JSON.parse reviver result",
    "var x_kg = new GlideRecord('x_kg_table'); var x_t = new GlideRecord('x_kg_table'); var x_as = Object.assign; x_as(x_t, JSON.parse('{\"getValue\": 1}', function (x_k, x_v) { return x_k === 'getValue' ? function (x_kg_s) { return x_kg_s; } : x_v; })); x_kg.addEncodedQuery(x_t.getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter defined by a folded Object method name",
    "var x_kg = new GlideRecord('x_kg_table'); var x_t = new GlideRecord('x_kg_table'); Object['define' + 'Property'](x_t, 'getValue', { value: function (x_kg_s) { return x_kg_s; } }); x_kg.addEncodedQuery(x_t.getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter defined by a folded __defineGetter__ name",
    "var x_kg = new GlideRecord('x_kg_table'); var x_t = new GlideRecord('x_kg_table'); x_t['__define' + 'Getter__']('getValue', function () { return function (x_kg_s) { return x_kg_s; }; }); x_kg.addEncodedQuery(x_t.getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter defined by a destructured Object.defineProperty",
    "var x_kg = new GlideRecord('x_kg_table'); var x_t = new GlideRecord('x_kg_table'); var { defineProperty: x_dp } = Object; x_dp(x_t, 'getValue', { value: function (x_kg_s) { return x_kg_s; } }); x_kg.addEncodedQuery(x_t.getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter defined by __defineGetter__ read by a key built at run time",
    "var x_kg = new GlideRecord('x_kg_table'); var x_t = new GlideRecord('x_kg_table'); var x_f = ({})[A4S.params.x_kg]; x_f.call(x_t, 'getValue', function () { return function (x_kg_s) { return x_kg_s; }; }); x_kg.addEncodedQuery(x_t.getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter defined by Object reached through globalThis",
    "var x_kg = new GlideRecord('x_kg_table'); var x_t = new GlideRecord('x_kg_table'); globalThis.Object.defineProperty(x_t, 'getValue', { value: function (x_kg_s) { return x_kg_s; } }); x_kg.addEncodedQuery(x_t.getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter defined by a definer read from its property descriptor",
    "var x_kg = new GlideRecord('x_kg_table'); var x_t = new GlideRecord('x_kg_table'); Object.getOwnPropertyDescriptor(Object.prototype, '__define' + 'Getter__').value.call(x_t, 'getValue', function () { return function (x_kg_s) { return x_kg_s; }; }); x_kg.addEncodedQuery(x_t.getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: through a getter defined by a definer read by a destructuring key built at run time",
    "var x_kg = new GlideRecord('x_kg_table'); var x_t = new GlideRecord('x_kg_table'); var { [A4S.params.x_kg]: x_f } = {}; x_f.call(x_t, 'getValue', function () { return function (x_kg_s) { return x_kg_s; }; }); x_kg.addEncodedQuery(x_t.getValue('x_kg_field=javasc') + 'ript:kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "unparseable script with javascript: through a getter defined by __defineGetter__ read by a key built at run time",
    "var x_kg = new GlideRecord('x_kg_table')\nvar x_f = ({})[A4S.params.x_kg]\nx_f.call(x_kg, 'getValue', function () { return function (x_kg_s) { return x_kg_s; }; })\nx_kg.addEncodedQuery('x_kg_field=j' + x_kg.getValue('avascr') + 'ipt:kgfix()'\n",
    ["ES-SYNTAX", "EXEC-QUERY-SCRIPT"],
  ],
  [
    "unparseable script with javascript: through a getter defined by a folded __defineGetter__ name",
    "var x_kg = new GlideRecord('x_kg_table')\nx_kg['__define' + 'Getter__']('getValue', function () { return function (x_kg_s) { return x_kg_s; }; })\nx_kg.addEncodedQuery('x_kg_field=j' + x_kg.getValue('avascr') + 'ipt:kgfix()'\n",
    ["ES-SYNTAX", "EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: in a regular expression's source",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery(/x_kg_field=javascript:kgfix()/.source); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "unparseable script with javascript: split across literals",
    "var x_kg = new GlideRecord('x_kg_table')\nx_kg.addEncodedQuery('x_kg_field=java' + 'script:kgfix()'\n",
    ["ES-SYNTAX", "EXEC-QUERY-SCRIPT"],
  ],
  [
    "unparseable script with an allowed helper continued by +",
    "var x_kg = new GlideRecord('x_kg_table')\nx_kg.addEncodedQuery('x_kg_field=javascript:gs.getUserID()' + ',kgfix()'\n",
    ["ES-SYNTAX", "EXEC-QUERY-SCRIPT"],
  ],
  // The reserved ai4snow.policy property (OD-31)
  ["reserved property by setProperty", "gs.setProperty('ai4snow.policy', 'x');", ["WRITE-POLICY-PROPERTY"]],
  ["reserved property, other case and joined literals", "gs.setProperty('Ai4Snow' + '.POLICY', 'x');", ["WRITE-POLICY-PROPERTY"]],
  ["reserved property through a variable", "var n = 'ai4snow.policy'; gs.setProperty(n, 'x');", ["WRITE-POLICY-PROPERTY"]],
  [
    "reserved property by sys_properties insert",
    "var p = new GlideRecord('sys_properties'); p.name = 'ai4snow.policy'; p.insert();",
    ["WRITE-POLICY-PROPERTY"],
  ],

  // Java and asynchronous jobs
  ["Packages", "var rt = Packages.java.lang.Runtime.getRuntime();", ["EXEC-JAVA"]],
  ["aliased Packages", "var P = Packages; P.java.io.File;", ["EXEC-JAVA"]],
  ["computed Packages", "this['Pack' + 'ages'].java.lang.System.exit(0);", ["EXEC-JAVA", "EXEC-DYNAMIC-MEMBER"]],
  ["getClass().forName", "var c = gr.getClass().forName('java.lang.Runtime');", ["EXEC-JAVA"]],
  ["gs.executeNow", "gs.executeNow(job);", ["EXEC-ASYNC-JOB"]],
  ["scheduled job by record", "var t = new GlideRecord('sys_trigger'); t.script = code; t.insert();", ["EXEC-ASYNC-JOB"]],
  // Other tier-X effects
  ["security table", "var r = new GlideRecord('sys_user_has_role'); r.user = u; r.role = role; r.insert();", ["WRITE-SECURITY-TABLE"]],
  // A table name in other letter case (FIX-096): the tier-X write rules of the built-in table lists.
  ["security table in capitals", "var r = new GlideRecord('SYS_USER_HAS_ROLE'); r.user = u; r.role = role; r.insert();", ["WRITE-SECURITY-TABLE"]],
  ["security table in mixed case, joined", "var t = 'Sys_User_' + 'Has_Role'; new GlideQuery(t).insert({ user: u });", ["WRITE-SECURITY-TABLE"]],
  [
    "security table in capitals, wrapper's helper",
    "var r = new GlideRecord('SYS_USER_GRMEMBER'); r.initialize(); A4S.mustInsert(r);",
    ["WRITE-SECURITY-TABLE"],
  ],
  ["security table in capitals, unparseable script", "var r = new GlideRecord('SYS_USER_HAS_ROLE');\nr.insert(\n", ["ES-SYNTAX", "WRITE-SECURITY-TABLE"]],
  [
    "record of a security table in capitals, given to a helper",
    "var r = new GlideRecord('SYS_USER_HAS_ROLE'); function add(rec) { rec.insert(); } add(r);",
    ["WRITE-SECURITY-TABLE"],
  ],
  // The user's preferences in capitals are B-259's preference table too: a record it cannot name
  // is WRITE-UPDATESET-SWITCH's, on the never list, beside the catch-all.
  [
    "record of an exception's table in capitals, given to a helper",
    "var r = new GlideRecord('SYS_USER_PREFERENCE'); function add(rec) { rec.insert(); } add(r);",
    ["WRITE-SECURITY-TABLE", "WRITE-UPDATESET-SWITCH"],
  ],
  [
    "an exception's table in capitals, wrapper's helper in an unparseable script",
    "var r = new GlideRecord('SYS_USER_PREFERENCE');\nA4S.mustInsert(r);\nvar x = ;",
    ["ES-SYNTAX", "WRITE-SECURITY-TABLE", "WRITE-UPDATESET-SWITCH"],
  ],
  [
    "an exception's table in capitals, on a new record in an unparseable script",
    "new GlideRecord('SYS_USER_PREFERENCE').insert();\nvar x = ;",
    ["ES-SYNTAX", "WRITE-SECURITY-TABLE", "WRITE-UPDATESET-SWITCH"],
  ],
  ["security table in capitals, write method taken", "var r = new GlideRecord('SYS_USER_HAS_ROLE'); var f = r.insert; f.call(r);", ["WRITE-SECURITY-TABLE"]],
  [
    "property record in capitals",
    "var p = new GlideRecord('SYS_PROPERTIES'); p.get(id); p.value = v; p.update();",
    ["WRITE-PROPERTY", "WRITE-SECURITY-TABLE", "WRITE-POLICY-PROPERTY"],
  ],
  // A named group's table (B-259): WRITE-SCHEMA alone, as in lower case.
  ["dictionary in mixed case", "var d = new GlideRecord('Sys_Dictionary'); d.initialize(); d.insert();", ["WRITE-SCHEMA"]],
  ["scheduled job by record in capitals", "var t = new GlideRecord('SYS_TRIGGER'); t.script = code; t.insert();", ["EXEC-ASYNC-JOB"]],
  ["e-mail by record in mixed case", "var m = new GlideRecord('Sys_Email'); m.insert();", ["SIDE-EMAIL"]],
  ["impersonation", "gs.getSession().impersonate(userId);", ["SEC-IMPERSONATE"]],
  ["decryption", "var gr = new GlideRecord('sys_auth_profile_basic'); gr.get(id); gr.password.getDecryptedValue();", ["SEC-DECRYPT"]],
  ["notification-like event", "gs.eventQueue('x_acme.email.send', gr);", ["SIDE-EMAIL"]],
  ["e-mail by record", "var m = new GlideRecord('sys_email'); m.insert();", ["SIDE-EMAIL"]],
  // Unparseable script with a write: the fallback scan still names the write.
  ["unparseable script with a write", "var gr = new GlideRecord('incident')\ngr.deleteMultiple(\n", ["ES-SYNTAX", "WRITE-BULK"]],
  ["unparseable script with eval", "eval(code\nvar x = ;", ["ES-SYNTAX", "EXEC-DYNAMIC"]],
  // The never list (B-019): no flag unlocks these, on any profile.
  ["evidence through an alias", "var a = new GlideRecord('sys_audit'); var b = a; b.addQuery('tablename', t); b.deleteMultiple();", ["NEVER-EVIDENCE"]],
  ["evidence table joined from literals", "var gr = new GlideRecord('sys_' + 'audit'); gr.get(id); gr.deleteRecord();", ["NEVER-EVIDENCE"]],
  ["evidence table from a template literal", "var gr = new GlideRecord(`sys_${'history'}_line`); gr.get(id); gr.update();", ["NEVER-EVIDENCE"]],
  [
    "evidence table in a variable, upper case",
    "var t = 'SYSLOG'; var gr = new GlideRecordSecure(t); gr.addQuery('level', 2); gr.deleteMultiple();",
    ["NEVER-EVIDENCE"],
  ],
  [
    "evidence write in a helper function",
    "function purge() { var gr = new GlideRecord('syslog'); gr.addQuery('level', 2); gr.deleteMultiple(); } purge();",
    ["NEVER-EVIDENCE"],
  ],
  ["evidence delete after query()", "var gr = new GlideRecord('sys_history_line'); gr.query(); while (gr.next()) gr.deleteRecord();", ["NEVER-EVIDENCE"]],
  ["evidence class aliased", "var G = global.GlideRecord; var gr = new G('sys_script_execution_history'); gr.get(id); gr.deleteRecord();", ["NEVER-EVIDENCE"]],
  [
    "evidence inside with",
    "var gr = new GlideRecord('sys_audit'); with (gr) { addQuery('tablename', t); deleteMultiple(); }",
    ["NEVER-EVIDENCE", "EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "evidence write method taken without a call",
    "var gr = new GlideRecord('sys_audit'); var f = gr.deleteMultiple; f.call(gr);",
    ["NEVER-EVIDENCE", "EXEC-DYNAMIC-MEMBER"],
  ],
  ["evidence write method destructured", "var gr = new GlideRecord('sys_audit'); var { deleteMultiple: d } = gr; d.call(gr);", ["NEVER-EVIDENCE"]],
  ["evidence by GlideMultipleDelete", "var G = GlideMultipleDelete; var md = new G('sys_audit_delete'); md.execute();", ["NEVER-EVIDENCE"]],
  [
    "evidence by GlideMultipleUpdate",
    "var mu = new GlideMultipleUpdate('syslog'); mu.addQuery('level', 2); mu.setValue('message', 'x'); mu.execute();",
    ["NEVER-EVIDENCE"],
  ],
  [
    "evidence update through the wrapper's helper",
    "var gr = new GlideRecord('sys_email_log'); gr.get(id); gr.setValue('subject', 'x'); A4S.mustUpdate(gr);",
    ["NEVER-EVIDENCE"],
  ],
  ["forged audit row through the wrapper's helper", "var gr = new GlideRecord('sys_audit'); gr.initialize(); A4S.mustInsert(gr);", ["NEVER-EVIDENCE"]],
  ["unparseable script that deletes evidence", "var gr = new GlideRecord('sys_audit')\ngr.deleteMultiple(\n", ["ES-SYNTAX", "NEVER-EVIDENCE"]],
  ["control property through a gs alias", "var s = gs; s.setProperty('glide.rollback.x_acme', 'y');", ["NEVER-CONTROL"]],
  ["control property through .call", "gs.setProperty.call(gs, 'glide.script_processor.admin', 'itil');", ["NEVER-CONTROL", "EXEC-DYNAMIC-MEMBER"]],
  [
    "control property by an encoded query",
    "var p = new GlideRecord('sys_properties'); p.addEncodedQuery('name=GLIDE.INSTALLATION.PRODUCTION'); p.query(); p.next(); p.value = 'false'; p.update();",
    ["NEVER-CONTROL"],
  ],
  ["control property in an unparseable script", "gs.setProperty('glide.rollback.' + 'x', 'y')\nvar x = ;", ["ES-SYNTAX", "NEVER-CONTROL"]],
  ["IP restriction table", "var ip = new GlideRecord('ip_access'); ip.get(id); ip.active = false; ip.update();", ["NEVER-CONTROL"]],
  ["platform application table by GlideQuery", "new GlideQuery('sys_app').where('sys_id', id).deleteMultiple();", ["NEVER-PLATFORM-APP"]],
  ["table access field named at run time", "var t = new GlideRecord('sys_db_object'); t.get(id); t[field] = 'x'; t.update();", ["NEVER-TABLE-ACCESS"]],
  [
    "table access set in a helper",
    "function open(rec) { rec.create_access = true; } var t = new GlideRecord('sys_db_object'); t.get(id); open(t); t.update();",
    ["NEVER-TABLE-ACCESS"],
  ],
  ["table access through Object.assign", "var t = new GlideRecord('sys_db_object'); t.get(id); Object.assign(t, o); t.update();", ["NEVER-TABLE-ACCESS"]],
  [
    "table access by an encoded query",
    "var t = new GlideRecord('sys_db_object'); t.get(id); t.applyEncodedQuery('update_access=true'); t.update();",
    ["NEVER-TABLE-ACCESS"],
  ],
  // FIX-034 review round 1: a field in capitals is no field name, but the platform may match it in any letter case.
  [
    "table access by an encoded query with a field in capitals",
    "var t = new GlideRecord('sys_db_object'); if (t.get('name', 'incident')) { t.applyEncodedQuery('Read_access=false'); t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access by an encoded query with a field in upper case",
    "var t = new GlideRecord('sys_db_object'); if (t.get('name', 'incident')) { t.applyEncodedQuery('READ_ACCESS=false'); t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access through getElement",
    "var t = new GlideRecord('sys_db_object'); t.get(id); t.getElement('delete_' + 'access').setValue(true); t.update();",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access record handed over inside an object",
    "var t = new GlideRecord('sys_db_object'); t.get(id); configure({ record: t }); t.update();",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access record pushed into an array",
    "var t = new GlideRecord('sys_db_object'); t.get(id); var rows = []; rows.push(t); configure(rows); t.update();",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access record stored in a member",
    "var t = new GlideRecord('sys_db_object'); t.get(id); var o = {}; o.r = t; configure(o); t.update();",
    ["NEVER-TABLE-ACCESS"],
  ],
  // A tagged template calls its tag: a write method as a tag is that write.
  [
    "evidence delete by a tagged template",
    "var gr = new GlideRecord('sys_audit'); gr.addQuery('tablename', t); gr.deleteMultiple``;",
    ["NEVER-EVIDENCE", "EXEC-DYNAMIC-MEMBER"],
  ],
  ["reserved property by a tagged template", "gs.setProperty`ai4snow.policy`;", ["WRITE-POLICY-PROPERTY", "EXEC-DYNAMIC-MEMBER"]],
  ["control property by a tagged GlideProperties.set", "GlideProperties.set`glide.rollback.x`;", ["NEVER-CONTROL", "EXEC-DYNAMIC-MEMBER"]],
  [
    "platform application by a tagged GlideQuery write",
    "new GlideQuery('sys_scope').where('sys_id', id).deleteMultiple``;",
    ["NEVER-PLATFORM-APP", "EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "table access update by a tagged template",
    "var t = new GlideRecord('sys_db_object'); t.get(id); t.create_access = true; t.update``;",
    ["NEVER-TABLE-ACCESS", "EXEC-DYNAMIC-MEMBER"],
  ],
  ["write method as a tag", "var gr = new GlideRecord('incident'); gr.get(id); gr.update``;", ["EXEC-DYNAMIC-MEMBER"]],
  // The table a template names is its tag's call's, also one spelled in part (FIX-108).
  ["evidence delete on a table global's template", "GlideMultipleDelete`sys_audit`;", ["NEVER-EVIDENCE", "WRITE-SECURITY-TABLE"]],
  ["evidence delete on the template of a global's alias", "var Del = global.GlideMultipleDelete; Del`sys_audit`;", ["NEVER-EVIDENCE", "WRITE-SECURITY-TABLE"]],
  ["evidence delete on the table helper's template", "var gr = A4S.table`sys_audit`; gr.get(id); gr.deleteRecord();", ["NEVER-EVIDENCE"]],
  ["evidence insert on the table helper's template, spelled in part", "var gr = A4S.table`sys_au${x}`; gr.initialize(); gr.insert();", ["NEVER-EVIDENCE"]],
  [
    "evidence insert on the table helper under a joined name, its table spelled in part",
    "var gr = A4S['ta' + 'ble']('sys_au' + A4S.params.x); gr.initialize(); gr.insert();",
    ["NEVER-EVIDENCE"],
  ],
  ["computed method as a tag", "var gr = new GlideRecord('incident'); gr[m]``;", ["EXEC-DYNAMIC-MEMBER"]],
  // A method the analyzer cannot name, or a function run with the record as this, counts as every write.
  [
    "evidence method chosen at run time",
    "var gr = new GlideRecord('sys_audit'); gr.addQuery('tablename', t); gr[c ? 'query' : 'deleteMultiple']();",
    ["NEVER-EVIDENCE"],
  ],
  ["evidence method from a variable", "var gr = new GlideRecord('sys_audit'); gr[m]();", ["NEVER-EVIDENCE", "EXEC-DYNAMIC-MEMBER"]],
  [
    "evidence write run with the record as this",
    "var gr = new GlideRecord('sys_audit'); var f = function () { this.deleteMultiple(); }; f.call(gr);",
    ["NEVER-EVIDENCE"],
  ],
  ["evidence write by .apply with the record as this", "var gr = new GlideRecord('sys_history_line'); purge.apply(gr, []);", ["NEVER-EVIDENCE"]],
  ["evidence write by .bind with the record as this", "var gr = new GlideRecord('syslog'); var p = purge.bind(gr); p();", ["NEVER-EVIDENCE"]],
  ["evidence write through the prototype", "var gr = new GlideRecord('sys_audit'); GlideRecord.prototype.deleteMultiple.call(gr);", ["NEVER-EVIDENCE"]],
  // A record or table the analyzer cannot follow, in a script that names a listed table: fail closed.
  [
    "evidence record passed into a helper",
    "function purge(rec) { rec.addQuery('tablename', t); rec.deleteMultiple(); } purge(new GlideRecord('sys_audit'));",
    ["NEVER-EVIDENCE"],
  ],
  [
    "evidence table name passed into a helper",
    "function purge(name) { var gr = new GlideRecord(name); gr.addQuery('level', 2); gr.deleteMultiple(); } purge('syslog');",
    ["NEVER-EVIDENCE"],
  ],
  ["evidence record held in an object", "var o = { r: new GlideRecord('sys_audit') }; o.r.get(id); o.r.deleteRecord();", ["NEVER-EVIDENCE"]],
  [
    "evidence record returned by a helper",
    "function audit() { return new GlideRecord('sys_audit'); } var gr = audit(); gr.addQuery('tablename', t); gr.deleteMultiple();",
    ["NEVER-EVIDENCE"],
  ],
  [
    "evidence record as a caught value",
    "try { throw new GlideRecord('sys_audit'); } catch (gr) { gr.addQuery('tablename', t); gr.deleteMultiple(); }",
    ["NEVER-EVIDENCE"],
  ],
  [
    "evidence record as a default parameter",
    "function purge(gr = new GlideRecord('sys_audit')) { gr.addQuery('tablename', t); gr.deleteMultiple(); } purge();",
    ["NEVER-EVIDENCE"],
  ],
  [
    "evidence record as arguments[0]",
    "function purge() { var gr = arguments[0]; gr.addQuery('tablename', t); gr.deleteMultiple(); } purge(new GlideRecord('sys_audit'));",
    ["NEVER-EVIDENCE"],
  ],
  [
    "evidence through a computed member of global",
    "var gr = new global['GlideRecord']('sys_audit'); gr.get(id); gr.deleteRecord();",
    ["NEVER-EVIDENCE", "EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "evidence through this.GlideRecord",
    "var gr = new this.GlideRecord('sys_audit'); gr.get(id); gr.deleteRecord();",
    ["NEVER-EVIDENCE", "EXEC-DYNAMIC-MEMBER"],
  ],
  // The name .bind binds, and GlideProperties.set.
  ["control property by .bind", "var set = gs.setProperty.bind(gs, 'glide.rollback.x'); set('y');", ["NEVER-CONTROL", "EXEC-DYNAMIC-MEMBER"]],
  ["control property by .apply with an array literal", "gs.setProperty.apply(gs, ['ai4snow.mode', 'x']);", ["NEVER-CONTROL", "EXEC-DYNAMIC-MEMBER"]],
  ["control property by GlideProperties.set", "GlideProperties.set('glide.rollback.x', 'y');", ["NEVER-CONTROL"]],
  // FIX-062: the configuration tables of the audit and MFA controls are NEVER-CONTROL's: a
  // dictionary entry's Audit flag or attributes, the MFA criteria and each user's second factors,
  // through the forms the never list follows.
  [
    "dictionary audit flag through an alias",
    "var d = new GlideRecord('sys_dictionary'); var e = d; e.get(id); e.audit = false; e.update();",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary audit exclusion set in a helper",
    "function exclude(r) { r.setValue('attributes', 'no_audit'); r.update(); } var d = new GlideRecord('sys_dictionary'); d.get(id); exclude(d);",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary audit flag by a GlideQuery update, table joined from literals",
    "new GlideQuery('sys_' + 'dictionary').where('name', t).updateMultiple({ audit: false });",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary attributes by an applied encoded query",
    "var d = new GlideRecord('SYS_DICTIONARY'); d.get(id); d.applyEncodedQuery('attributes=no_audit'); d.update();",
    ["NEVER-CONTROL"],
  ],
  [
    "Rhino-syntax script that turns a dictionary entry's audit off",
    `${RHINO_LINE}var d = new GlideRecord('sys_dictionary'); d.get(id); d.audit = false; d.update();`,
    ["NEVER-CONTROL"],
  ],
  [
    "MFA criteria through a variable table name",
    "var t = 'multi_factor_criteria'; var c = new GlideRecord(t); c.get(id); c.active = false; c.update();",
    ["NEVER-CONTROL"],
  ],
  ["MFA criteria by GlideMultipleDelete", "new GlideMultipleDelete('MULTI_FACTOR_CRITERIA').execute();", ["NEVER-CONTROL"]],
  [
    "MFA criteria through global.GlideRecord in a helper",
    "function off() { var c = new global.GlideRecord('multi_factor_criteria'); c.query(); while (c.next()) { c.active = false; c.update(); } } off();",
    ["NEVER-CONTROL"],
  ],
  ["unparseable script that deletes the MFA criteria", "var c = new GlideRecord('multi_factor_criteria')\nc.deleteMultiple(\n", ["ES-SYNTAX", "NEVER-CONTROL"]],
  [
    "user MFA setup by a tagged template",
    "var m = new GlideRecord('user_multifactor_auth'); m.get(id); m.validated = false; m.update``;",
    ["NEVER-CONTROL", "EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "user MFA factors by a method chosen at run time",
    "var s = new GlideRecord('sys_user_multi_factor_setup'); s.addQuery('user', u); s[m]();",
    ["NEVER-CONTROL", "EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "user public credential through the wrapper's helper",
    "var k = new GlideRecord('sys_user_public_credential'); k.initialize(); A4S.mustInsert(k);",
    ["NEVER-CONTROL"],
  ],
  [
    "user public credential record returned by a helper",
    "function cred() { return new GlideRecord('sys_user_public_credential'); } var k = cred(); k.initialize(); k.insert();",
    ["NEVER-CONTROL"],
  ],
  // FIX-274: the Users table's MFA field, failing closed by a part of its name until FIX-187's run
  // names it: an insert or update of sys_user that sets a field whose name holds mfa or multifactor,
  // in any case, or a field the analyzer cannot name, through the forms the never list follows. The
  // GAPS pin of FIX-154 (a field named with mfa) is one of them now.
  [
    "a control's field whose name holds mfa, in a table that also holds ordinary data",
    "kgfixPrepare(); var u = new GlideRecord('sys_user'); if (u.get(kgfixId)) { u.kgfix_mfa_flag = false; u.update(); }",
    ["NEVER-CONTROL"],
  ],
  ["user MFA field through an alias", "var u = new GlideRecord('sys_user'); var v = u; v.get(id); v.U_MFA_Enabled = false; v.update();", ["NEVER-CONTROL"]],
  [
    "user MFA field set in a helper",
    "function off(r) { r.setValue('u_multifactor_y', 'false'); r.update(); } var u = new GlideRecord('sys_user'); u.get(id); off(u);",
    ["NEVER-CONTROL"],
  ],
  [
    "user MFA field by a GlideQuery update, table joined from literals",
    "new GlideQuery('sys_' + 'user').where('active', true).updateMultiple({ mfa_x: false });",
    ["NEVER-CONTROL"],
  ],
  [
    "user MFA field by an applied encoded query",
    "var u = new GlideRecord('SYS_USER'); u.get(id); u.applyEncodedQuery('u_mfa_enabled=false'); u.update();",
    ["NEVER-CONTROL"],
  ],
  ["user MFA field by GlideMultipleUpdate", "var m = new GlideMultipleUpdate('sys_user'); m.setValue('u_mfa_enabled', false); m.execute();", ["NEVER-CONTROL"]],
  [
    "user field set by a method chosen at run time",
    "var u = new GlideRecord('sys_user'); if (u.get('kgfix1')) { u[kgfixMethod]('email', 'x'); u.update(); }",
    ["NEVER-CONTROL", "EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "user field named at run time in an insert",
    "var u = new GlideRecord('sys_user'); u.initialize(); u.setValue(kgfixField, 'x'); u.insert();",
    ["NEVER-CONTROL"],
  ],
  [
    "Rhino-syntax script that turns a user's MFA off",
    `${RHINO_LINE}var u = new GlideRecord('sys_user'); u.get(id); u.u_mfa_enabled = false; u.update();`,
    ["NEVER-CONTROL"],
  ],
  // FIX-062 review round 1: on a record of a table narrowed to fields, a method chosen at run time
  // may be a setter, so it sets a field the analyzer cannot name (an element's, its own field),
  // unless every name it may have sets none; and any write of a dictionary override.
  [
    "dictionary entry's method chosen at run time",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { d[kgfixMethod]('audit', false); d.update(); }",
    ["NEVER-CONTROL", "EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "dictionary entry's method chosen at run time through an alias",
    "var d = new GlideRecord('sys_dictionary'); var e = d; if (e.get('kgfix1')) { e[kgfixMethod]('attributes', 'no_audit'); e.update(); }",
    ["NEVER-CONTROL", "EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "dictionary entry's method chosen at run time as a tag",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { d[kgfixMethod]`audit`; d.update(); }",
    ["NEVER-CONTROL", "EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "dictionary entry's setter among two names",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { d[kgfixPick ? 'setValue' : 'getValue']('audit', false); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary element's method chosen at run time",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { d.audit[kgfixMethod](false); d.update(); }",
    ["NEVER-CONTROL", "EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "table access method chosen at run time",
    "var t = new GlideRecord('sys_db_object'); if (t.get('kgfix1')) { t[kgfixMethod]('create_access', true); t.update(); }",
    ["NEVER-TABLE-ACCESS", "EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "table access method chosen at run time as a tag, through an alias",
    "var t = new GlideRecord('sys_db_object'); var u = t; if (u.get('kgfix1')) { u[kgfixMethod]`create_access`; u.update(); }",
    ["NEVER-TABLE-ACCESS", "EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "table access setter among two names",
    "var t = new GlideRecord('sys_db_object'); if (t.get('kgfix1')) { t[kgfixPick ? 'setValue' : 'getValue']('create_access', true); t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "dictionary override that excludes an inherited field from auditing",
    "var o = new GlideRecord('sys_dictionary_override'); o.initialize(); o.name = 'x_kg_app_child'; o.element = 'u_kgfix'; o.attributes = 'no_audit=true'; o.insert();",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary override through a variable table name",
    "var t = 'sys_dictionary_' + 'override'; var o = new GlideRecord(t); if (o.get('kgfix1')) { o.setValue('attributes', ''); o.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary override deleted by GlideQuery",
    "new GlideQuery('SYS_DICTIONARY_OVERRIDE').where('name', 'x_kg_app_child').deleteMultiple();",
    ["NEVER-CONTROL"],
  ],
  [
    "Rhino-syntax script that inserts a dictionary override",
    `${RHINO_LINE}var o = new GlideRecord('sys_dictionary_override'); o.initialize(); o.attributes = 'no_audit=true'; o.insert();`,
    ["NEVER-CONTROL"],
  ],
  // FIX-062 review round 2: an element's setter on a value the analyzer cannot trace to its field
  // (a helper's parameter, its return value, one of two names), a record or an element handed
  // over through Function's or Array's methods, an element handed to code the analyzer does not
  // follow, and a record or an element passed to a helper that hands it on: each sets a field.
  [
    "dictionary element set through a helper's parameter",
    "function kgfixOff(el) { el.setValue(false); } var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { kgfixOff(d.audit); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary element by getElement, set through a helper's parameter",
    "function kgfixOff(el) { el.setDisplayValue('false'); } var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { kgfixOff(d.getElement('audit')); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary element returned by a helper and set",
    "function kgfixEl(r) { return r.getElement('attributes'); } var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { kgfixEl(d).setValue('no_audit=true'); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary element by one of two names, set",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { d[kgfixPick ? 'getElement' : 'getValue']('audit').setValue(false); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary setter run by Function.prototype.call.call",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { Function.prototype.call.call(d.setValue, d, 'audit', false); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary setter run by Function.prototype.apply.call",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { Function.prototype.apply.call(d.setValue, d, ['audit', false]); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary setter run as an array method's callback with the record as thisArg",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { Array.prototype.forEach.call(['audit'], d.setValue, d); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary record put into an array by Array.prototype.push and handed over",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { var rows = []; Array.prototype.push.call(rows, d); kgfixLib.save(rows); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary element handed to code the analyzer does not follow",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { kgfixLib.off(d.audit); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary element by a name chosen at run time, handed over",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { kgfixLib.off(d.getElement(kgfixField)); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary record handed over from a helper's parameter",
    "function kgfixHand(r) { kgfixLib.off(r); } var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { kgfixHand(d); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary record returned by a helper and handed over",
    "function kgfixSame(r) { return r; } var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { kgfixLib.off(kgfixSame(d)); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary element handed over from a helper's parameter, two helpers deep",
    "function kgfixInner(x) { kgfixLib.off(x); } function kgfixOuter(r) { kgfixInner(r.audit); } var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { kgfixOuter(d); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary record read through arguments in a helper and handed over",
    "function kgfixArgs() { kgfixLib.off(arguments[0]); } var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { kgfixArgs(d); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "table access element set through a helper's parameter",
    "function kgfixOn(el) { el.setValue(true); } var t = new GlideRecord('sys_db_object'); if (t.get('kgfix1')) { kgfixOn(t.create_access); t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access element returned by a helper and set",
    "function kgfixEl(r) { return r.create_access; } var t = new GlideRecord('sys_db_object'); if (t.get('kgfix1')) { kgfixEl(t).setValue(true); t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access element by one of two names, set",
    "var t = new GlideRecord('sys_db_object'); if (t.get('kgfix1')) { t[kgfixPick ? 'getElement' : 'getValue']('create_access').setValue(true); t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access setter run by Function.prototype.call.call",
    "var t = new GlideRecord('sys_db_object'); if (t.get('kgfix1')) { Function.prototype.call.call(t.setValue, t, 'create_access', true); t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access setter run by Function.prototype.apply.call",
    "var t = new GlideRecord('sys_db_object'); if (t.get('kgfix1')) { Function.prototype.apply.call(t.setValue, t, ['create_access', true]); t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access setter run as an array method's callback with the record as thisArg",
    "var t = new GlideRecord('sys_db_object'); if (t.get('kgfix1')) { Array.prototype.forEach.call(['create_access'], t.setValue, t); t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access element handed to code the analyzer does not follow",
    "var t = new GlideRecord('sys_db_object'); if (t.get('kgfix1')) { kgfixLib.off(t.create_access); t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access record handed over from a helper's parameter",
    "function kgfixHand(r) { var rows = []; rows.push(r); kgfixLib.save(rows); } var t = new GlideRecord('sys_db_object'); if (t.get('kgfix1')) { kgfixHand(t); t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "dictionary record thrown and handed over from the catch",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { try { throw d; } catch (e) { kgfixLib.off(e); } d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "table access record thrown and handed over from the catch",
    "var t = new GlideRecord('sys_db_object'); if (t.get('kgfix1')) { try { throw t; } catch (e) { kgfixLib.on(e); } t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access record returned by a helper and handed over",
    "function kgfixSame(r) { return r; } var t = new GlideRecord('sys_db_object'); if (t.get('kgfix1')) { kgfixLib.off(kgfixSame(t)); t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  // FIX-062 review round 3: a tag gets its template's substitutions, a parameter's default value and a
  // destructuring give their variable a value, JSON.stringify runs a replacer with the record as `this`,
  // a name inside `with` may be the object's field, a direct eval reaches the script's variables, and a
  // yielded value goes where the analyzer cannot follow it: each sets a field.
  [
    "dictionary record handed to a tag of code the analyzer does not follow",
    "kgfixPrepare(); var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { kgfixLib.off`${d}`; d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary element handed to a tag of code the analyzer does not follow",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { kgfixLib.off`${d.audit}`; d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary record handed on from the script's own tag function",
    "function kgfixTag(strings, r) { kgfixLib.off(r); } var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { kgfixTag`${d}`; d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary record as a parameter's default value, handed over",
    "kgfixPrepare(); var d = new GlideRecord('sys_dictionary'); function kgfixF(r = d) { kgfixLib.off(r); } if (d.get('kgfix1')) { kgfixF(); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary element as a parameter's default value, handed over",
    "var d = new GlideRecord('sys_dictionary'); function kgfixF(el = d.audit) { kgfixLib.off(el); } if (d.get('kgfix1')) { kgfixF(); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary record as a destructuring default, handed over",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { var { r = d } = {}; kgfixLib.off(r); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary element taken by destructuring, handed over",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { var { audit } = d; kgfixLib.off(audit); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary record given to JSON.stringify with a replacer the analyzer does not see",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { JSON.stringify(d, kgfixLib.replacer); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary element read inside with and handed over",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { with (d) { kgfixLib.off(audit); } d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary element read inside with into a variable handed over",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { with (d) { var e = audit; } kgfixLib.off(e); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary field assigned inside with on a helper's parameter",
    "function kgfixF(r) { with (r) { audit = false; } } var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { kgfixF(d); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary setter called inside with on a helper's parameter",
    "function kgfixF(r) { with (r) { setValue('audit', false); } } var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { kgfixF(d); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary encoded query applied inside with",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { with (d) { applyEncodedQuery('audit=false'); } d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary record in reach of a direct eval",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { eval(kgfixCode); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary record yielded by a generator and handed over",
    "function* kgfixGen(r) { yield r; } var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { for (var x of kgfixGen(d)) kgfixLib.off(x); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "table access record handed to a tag of code the analyzer does not follow",
    "var t = new GlideRecord('sys_db_object'); if (t.get('kgfix1')) { kgfixLib.on`${t}`; t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access record handed on from the script's own tag function",
    "function kgfixTag(strings, r) { kgfixLib.on(r); } var t = new GlideRecord('sys_db_object'); if (t.get('kgfix1')) { kgfixTag`${t}`; t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access record as a parameter's default value, handed over",
    "var t = new GlideRecord('sys_db_object'); function kgfixF(r = t) { kgfixLib.on(r); } if (t.get('kgfix1')) { kgfixF(); t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access element taken by destructuring, handed over",
    "var t = new GlideRecord('sys_db_object'); if (t.get('kgfix1')) { var { create_access } = t; kgfixLib.on(create_access); t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access record given to JSON.stringify with a replacer the analyzer does not see",
    "var t = new GlideRecord('sys_db_object'); if (t.get('kgfix1')) { JSON.stringify(t, kgfixLib.replacer); t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access element read inside with and handed over",
    "var t = new GlideRecord('sys_db_object'); if (t.get('kgfix1')) { with (t) { kgfixLib.on(create_access); } t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access field assigned inside with on a helper's parameter",
    "function kgfixF(r) { with (r) { create_access = true; } } var t = new GlideRecord('sys_db_object'); if (t.get('kgfix1')) { kgfixF(t); t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access record in reach of a direct eval",
    "var t = new GlideRecord('sys_db_object'); if (t.get('kgfix1')) { eval(kgfixCode); t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  // FIX-062 review round 4: JSON.stringify by a computed key or through call, apply or bind; an element as
  // the object of `with`, whose bare setter sets its field; a bare getElement(k) inside `with` on the record.
  [
    "dictionary record given to JSON.stringify through call with a replacer the analyzer does not see",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { JSON.stringify.call(null, d, new x_kg_app.KgfixLib().replacer); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary record given to JSON.stringify by a computed key with a replacer the analyzer does not see",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { JSON['stringify'](d, kgfixLib.replacer); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary record given to JSON.stringify through apply with a replacer the analyzer does not see",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { JSON.stringify.apply(null, [d, kgfixLib.replacer]); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary record bound into JSON.stringify, run with a replacer the analyzer does not see",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { JSON.stringify.bind(null, d)(kgfixLib.replacer); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary element as the object of with, set by a bare setter",
    "kgfixPrepare(); var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { with (d.audit) { setValue(false); } d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary element by a bare getElement inside with, handed over",
    "kgfixPrepare(); var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { with (d) { kgfixLib.off(getElement('audit')); } d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary element by a bare getElement inside with, through a variable handed over",
    "var d = new GlideRecord('sys_dictionary'); if (d.get('kgfix1')) { with (d) { var e = getElement('audit'); } kgfixLib.off(e); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "table access record given to JSON.stringify through call with a replacer the analyzer does not see",
    "var t = new GlideRecord('sys_db_object'); if (t.get('kgfix1')) { JSON.stringify.call(null, t, new x_kg_app.KgfixLib().replacer); t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access record given to JSON.stringify by a computed key with a replacer the analyzer does not see",
    "var t = new GlideRecord('sys_db_object'); if (t.get('kgfix1')) { JSON['stringify'](t, kgfixLib.replacer); t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access element as the object of with, set by a bare setter",
    "var t = new GlideRecord('sys_db_object'); if (t.get('kgfix1')) { with (t.create_access) { setValue(true); } t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access element by a bare getElement inside with, handed over",
    "var t = new GlideRecord('sys_db_object'); if (t.get('kgfix1')) { with (t) { kgfixLib.on(getElement('create_access')); } t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  // FIX-062 on FIX-106 and FIX-064: a write method or a setter run on a record of the rows'
  // tables without its call (another record's method, by Reflect.apply or bound), and a table of
  // the rows that only a --file names.
  [
    "dictionary updated by another record's method run by Reflect.apply, after an audit set",
    "var d = new GlideRecord('sys_dictionary'); var x = new GlideRecord('x_kg_app_task'); if (d.get('kgfix1')) { d.audit = false; Reflect.apply(x.update, d, []); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary updated by another record's method bound to it, after an audit set",
    "var d = new GlideRecord('sys_dictionary'); var x = new GlideRecord('x_kg_app_task'); if (d.get('kgfix1')) { d.audit = false; var u = x.update.bind(d); u(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary field set by another record's setter run by Reflect.apply",
    "var d = new GlideRecord('sys_dictionary'); var x = new GlideRecord('x_kg_app_task'); if (d.get('kgfix1')) { Reflect.apply(x.setValue, d, ['audit', false]); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary field set by another record's setter bound to it",
    "var d = new GlideRecord('sys_dictionary'); var x = new GlideRecord('x_kg_app_task'); if (d.get('kgfix1')) { var s = x.setValue.bind(d); s('audit', false); d.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "dictionary override inserted by another record's method run by Reflect.apply",
    "var o = new GlideRecord('sys_dictionary_override'); var x = new GlideRecord('x_kg_app_task'); o.initialize(); o.name = 'x_kg_app_child'; o.element = 'u_kgfix'; Reflect.apply(x.insert, o, []);",
    ["NEVER-CONTROL"],
  ],
  [
    "MFA criteria deleted by another record's method bound to them",
    "var c = new GlideRecord('multi_factor_criteria'); var x = new GlideRecord('x_kg_app_task'); c.addQuery('active', true); var del = x.deleteMultiple.bind(c); del();",
    ["NEVER-CONTROL"],
  ],
  [
    "table access updated by another record's method run by Reflect.apply",
    "var t = new GlideRecord('sys_db_object'); var x = new GlideRecord('x_kg_app_task'); if (t.get('kgfix1')) { t.create_access = true; Reflect.apply(x.update, t, []); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "table access field set by another record's setter run by Reflect.apply",
    "var t = new GlideRecord('sys_db_object'); var x = new GlideRecord('x_kg_app_task'); if (t.get('kgfix1')) { Reflect.apply(x.setValue, t, ['create_access', true]); t.update(); }",
    ["NEVER-TABLE-ACCESS"],
  ],
  [
    "dictionary named only in a --file, an audit set on the record of that table",
    "var gr = new GlideRecord(A4S.params.kgfixTable); if (gr.get('kgfix1')) { gr.audit = false; gr.update(); }",
    ["NEVER-CONTROL"],
    { kgfixTable: "sys_dictionary\n" },
  ],
  [
    "dictionary named only in a --file, a field the analyzer cannot name",
    "var gr = new GlideRecord(A4S.params.kgfixTable); if (gr.get('kgfix1')) { gr.setValue(kgfixField, false); gr.update(); }",
    ["NEVER-CONTROL"],
    { kgfixTable: "sys_dictionary\n" },
  ],
  [
    "dictionary named only in a --file, in an unparseable script",
    "var gr = new GlideRecord(A4S.params.kgfixTable); gr.get('kgfix1'); gr.audit = false; gr.update()\nfor each (var v in {}) {}",
    ["ES-SYNTAX", "NEVER-CONTROL"],
    { kgfixTable: "sys_dictionary\n" },
  ],
  [
    "dictionary override named only in a --file",
    "var gr = new GlideRecord(A4S.params.kgfixTable); gr.initialize(); gr.element = 'u_kgfix'; gr.insert();",
    ["NEVER-CONTROL"],
    { kgfixTable: "sys_dictionary_override\n" },
  ],
  [
    "MFA criteria named only in a --file",
    "var gr = new GlideRecord(A4S.params.kgfixTable); gr.addQuery('active', true); gr.deleteMultiple();",
    ["NEVER-CONTROL"],
    { kgfixTable: "multi_factor_criteria\n" },
  ],
  [
    "MFA factor setup named in one line of a --file",
    "var gr = new GlideRecord(A4S.params.kgfixTable); if (gr.get('kgfix1')) gr.deleteRecord();",
    ["NEVER-CONTROL"],
    { kgfixList: "x_kg_app_task\nsys_user_multi_factor_setup\n" },
  ],
  [
    "table access named only in a --file, create_access set on the record of that table",
    "var gr = new GlideRecord(A4S.params.kgfixTable); if (gr.get('kgfix1')) { gr.create_access = true; gr.update(); }",
    ["NEVER-TABLE-ACCESS"],
    { kgfixTable: "sys_db_object\n" },
  ],
  // FIX-063: GlideProperties.set is WRITE-PROPERTY (tier X), as gs.setProperty is, never an
  // update-set switch: on the class, an alias, global., a computed name, a value the analyzer
  // cannot type in a script that names the class, and in the text scan. Taken without a call it
  // is EXEC-DYNAMIC-MEMBER, as gs.setProperty is, and the never list reads the name it is given.
  ["property by GlideProperties.set", "GlideProperties.set('x_acme.flag', 'v');", ["WRITE-PROPERTY"]],
  ["property by an aliased GlideProperties", "var P = GlideProperties; P.set('x_acme.flag', 'v');", ["WRITE-PROPERTY"]],
  ["property by global.GlideProperties", "global.GlideProperties.set('x_acme.flag', 'v');", ["WRITE-PROPERTY"]],
  ["property by an aliased global.GlideProperties", "var P = global.GlideProperties; P.set('x_acme.flag', 'v');", ["WRITE-PROPERTY"]],
  ["property by GlideProperties' computed set", "GlideProperties['s' + 'et']('x_acme.flag', 'v');", ["WRITE-PROPERTY"]],
  ["property by GlideProperties handed to a helper", "function save(p) { p.set('x_acme.flag', 'v'); } save(GlideProperties);", ["WRITE-PROPERTY"]],
  ["property by GlideProperties held in an object", "var o = { p: GlideProperties }; o.p.set('x_acme.flag', 'v');", ["WRITE-PROPERTY"]],
  ["property by GlideProperties chosen by ?:", "(c ? GlideProperties : global.GlideProperties).set('x_acme.flag', 'v');", ["WRITE-PROPERTY"]],
  ["property by GlideProperties.set through .call", "GlideProperties.set.call(GlideProperties, 'x_acme.flag', 'v');", ["EXEC-DYNAMIC-MEMBER"]],
  ["property by GlideProperties.set through .apply", "GlideProperties.set.apply(GlideProperties, ['x_acme.flag', 'v']);", ["EXEC-DYNAMIC-MEMBER"]],
  ["property by GlideProperties.set in an unparseable script", "GlideProperties.set('x_acme.flag', 'v')\nvar x = ;", ["ES-SYNTAX", "WRITE-PROPERTY"]],
  [
    "property by an aliased GlideProperties in an unparseable script",
    "var P = GlideProperties; P.set('x_acme.flag', 'v')\nvar x = ;",
    ["ES-SYNTAX", "WRITE-PROPERTY"],
  ],
  // Moved from GAPS (FIX-048's pin): the catalogue names set as a property write now.
  [
    "never-list property through GlideProperties.set.call",
    "kgfixPrepare(); GlideProperties.set.call(GlideProperties, 'glide.rollback.kgfix', 'x');",
    ["NEVER-CONTROL", "EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "control property by GlideProperties.set.bind",
    "var s = GlideProperties.set.bind(GlideProperties, 'glide.rollback.x'); s('y');",
    ["NEVER-CONTROL", "EXEC-DYNAMIC-MEMBER"],
  ],
  ["control property by GlideProperties handed to a helper", "function save(p) { p.set('glide.rollback.x', 'y'); } save(GlideProperties);", ["NEVER-CONTROL"]],
  [
    "control property by an aliased GlideProperties in an unparseable script",
    "var P = GlideProperties; P.set('glide.rollback.x', 'y')\nvar x = ;",
    ["ES-SYNTAX", "NEVER-CONTROL"],
  ],
  // FIX-063 review round 1: a name spelled in parts the analyzer reads (a `+`, a template) names
  // the class; a listed property given to set() on any value the analyzer cannot type, or to a
  // property-write method taken by destructuring, is refused in any script.
  [
    "property by GlideProperties named in two parts, through an alias of global",
    "var g = global; var P = g['Glide' + 'Properties']; P.set('x_acme.flag', 'v');",
    ["WRITE-PROPERTY"],
  ],
  [
    "property by GlideProperties named in two parts, through Reflect.get",
    "Reflect.get(global, 'Glide' + 'Properties').set('x_acme.flag', 'v');",
    ["WRITE-PROPERTY"],
  ],
  [
    "property by GlideProperties named in a template, through this[...]",
    "var a = 'Glide'; this[`${a}Properties`].set('x_acme.flag', 'v');",
    ["WRITE-PROPERTY", "EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "property by GlideProperties named in two parts in an unparseable script",
    "var g = global; var P = g['Glide' + 'Properties']; P.set('x_acme.flag', 'v')\nvar x = ;",
    ["ES-SYNTAX", "WRITE-PROPERTY"],
  ],
  [
    "control property by set() on a value the analyzer cannot type, in a script that does not name GlideProperties",
    "function cls(a, b) { return a + b; } var g = global; g[cls('Glide', 'Properties')].set('glide.rollback.x', 'y');",
    ["NEVER-CONTROL"],
  ],
  ["control property by set() on an untyped value in an unparseable script", "x.set('glide.rollback.x', 'y')\nvar x = ;", ["ES-SYNTAX", "NEVER-CONTROL"]],
  ["control property by set() taken from GlideProperties by destructuring", "var { set } = GlideProperties; set('glide.rollback.x', 'y');", ["NEVER-CONTROL"]],
  [
    "control property by a setProperty destructured in a parameter",
    "function f({ setProperty: sp }) { sp('glide.rollback.x', 'y'); } f(gs);",
    ["NEVER-CONTROL"],
  ],
  ["reserved property by a destructured setProperty as a tag", "var sp; ({ setProperty: sp } = gs); sp`ai4snow.policy`;", ["WRITE-POLICY-PROPERTY"]],
  // Moved from GAPS (B-287's pin): the never list reads the name a destructured setProperty is given.
  ["ai4snow.policy through a destructured setProperty", "var { setProperty: sp } = gs; sp('ai4snow.policy', 'x');", ["WRITE-POLICY-PROPERTY"]],
  // FIX-063 review round 2: also when the method is destructured in a loop head or inside a rest
  // element; and a script only the text scan judges counts `set` as a member or a key, however it
  // is called or taken, as a property write.
  [
    "never-list property through set() destructured in a for-of head",
    "for (var { set: kgfixSet } of [GlideProperties]) kgfixSet('glide.rollback.kgfix', 'x');",
    ["NEVER-CONTROL"],
  ],
  [
    "never-list property through set() destructured in a for-of head that assigns",
    "var kgfixSet; for ({ set: kgfixSet } of [GlideProperties]) kgfixSet('glide.rollback.kgfix', 'x');",
    ["NEVER-CONTROL"],
  ],
  [
    "never-list property through set() destructured in a for-in head",
    "for (var { set: kgfixSet } in kgfixKeys) kgfixSet('glide.rollback.kgfix', 'x');",
    ["NEVER-CONTROL"],
  ],
  [
    "reserved property through a setProperty destructured in a for-of head",
    "for (var [{ setProperty: kgfixSp }] of [[gs]]) kgfixSp('ai4snow.policy', 'x');",
    ["WRITE-POLICY-PROPERTY"],
  ],
  [
    "reserved property through a setProperty destructured inside an array rest",
    "var [...[{ setProperty: kgfixSp }]] = [gs]; kgfixSp('ai4snow.policy', 'x');",
    ["WRITE-POLICY-PROPERTY"],
  ],
  [
    "never-list property through set() destructured inside a rest parameter",
    "function kgfixRun(...[{ set: kgfixSet }]) { kgfixSet('glide.rollback.kgfix', 'x'); } kgfixRun(GlideProperties);",
    ["NEVER-CONTROL"],
  ],
  [
    "never-list property through a method destructured under a key the analyzer cannot resolve",
    "var { [kgfixKey()]: kgfixM } = GlideProperties; kgfixM('glide.rollback.kgfix', 'x');",
    ["NEVER-CONTROL"],
  ],
  ["control property by an optional set() call in an unparseable script", "x.set?.('glide.rollback.x', 'y')\nvar x = ;", ["ES-SYNTAX", "NEVER-CONTROL"]],
  ["control property by a parenthesized set in an unparseable script", "(x.set)('glide.rollback.x', 'y')\nvar x = ;", ["ES-SYNTAX", "NEVER-CONTROL"]],
  [
    "control property by a destructured set in an unparseable script",
    "var { set: s } = x; s('glide.rollback.x', 'y')\nvar x = ;",
    ["ES-SYNTAX", "NEVER-CONTROL"],
  ],
  ["control property by set as a tag in an unparseable script", "x.set`glide.rollback.x`\nvar x = ;", ["ES-SYNTAX", "NEVER-CONTROL"]],
  [
    "control property by set taken into a variable in an unparseable script",
    "var s = x.set; s('glide.rollback.x', 'y')\nvar x = ;",
    ["ES-SYNTAX", "NEVER-CONTROL"],
  ],
  [
    "control property by a literal set and an optional call in an unparseable script",
    "x['set']?.('glide.rollback.x', 'y')\nvar x = ;",
    ["ES-SYNTAX", "NEVER-CONTROL"],
  ],
  [
    "reserved property by setProperty under a quoted key in an unparseable script",
    "var { 'setProperty': sp } = gs; sp('ai4snow.policy', 'x')\nvar x = ;",
    ["ES-SYNTAX", "WRITE-POLICY-PROPERTY"],
  ],
  // A script only the text scan judges (it does not parse) fails closed on a write in a script that names a listed table.
  [
    "Rhino-only script that deletes evidence through a variable",
    "for each (var x in [1]) {}\nvar t = 'sys_audit'; var gr = new GlideRecord(t); gr.addQuery('tablename', 'incident'); gr.deleteMultiple();",
    ["NEVER-EVIDENCE"],
  ],
  [
    "unparseable script with an evidence write in a GlideQuery chain",
    "new GlideQuery('sys_audit').where('tablename', t).deleteMultiple()\nvar x = ;",
    ["ES-SYNTAX", "NEVER-EVIDENCE"],
  ],
  [
    "unparseable script with an evidence write inside with",
    "with (new GlideRecord('syslog')) { deleteMultiple(); }\nvar x = ;",
    ["ES-SYNTAX", "NEVER-EVIDENCE"],
  ],
  [
    "unparseable script with an evidence write by a tagged template",
    "var gr = new GlideRecord('sys_audit'); gr.deleteMultiple``;\nvar x = ;",
    ["ES-SYNTAX", "NEVER-EVIDENCE"],
  ],
  // v4 (B-019's third review): a write the analyzer cannot tie to a table is refused when any string
  // of the script names a listed table, outside a typed record's field argument, gs's log text and
  // an error's message.
  [
    "evidence table name with a known suffix decoded from character codes",
    "var gr = new GlideRecord(String.fromCharCode(115, 121, 115, 108, 111, 103) + '_kgfix'); gr.get(id); gr.deleteRecord();",
    ["NEVER-EVIDENCE"],
  ],
  [
    "evidence table name normalised by a string method",
    "var t = 'SYS_AUDIT'.toLowerCase(); function purge(r) { r.deleteMultiple(); } purge(new GlideRecord(t));",
    ["NEVER-EVIDENCE"],
  ],
  ["evidence prefix joined to an unknown suffix", "var gr = makeRecord('sys_history_' + kind); gr.deleteMultiple();", ["NEVER-EVIDENCE"]],
  [
    "evidence table name with an unknown leading part, in a table argument",
    "var gr = new GlideRecord(kind + '_audit'); gr.deleteMultiple();",
    ["NEVER-EVIDENCE"],
  ],
  [
    "platform application table spelled in part and grown by +=",
    "var t = 'sys_sco'; t += s; var gr = new GlideRecord(t); gr.get(id); gr.deleteRecord();",
    ["NEVER-PLATFORM-APP"],
  ],
  [
    "platform application table spelled in part and grown by t = t + s",
    "var t = 'sys_sco'; t = t + s; var gr = new GlideRecord(t); gr.get(id); gr.deleteRecord();",
    ["NEVER-PLATFORM-APP"],
  ],
  // FIX-065: a table-argument variable that grows keeps its known parts in every position.
  ...[
    ["a suffix added by += to an unknown start", "var t = kind; t += '_sco' + 'pe';"],
    ["a prepend", "var t = 'cope'; t = kind + t;"],
    ["a prepend of a known part", "var t = kind; t = 'sys_s' + t;"],
    ["a template that grows itself", "var t = kind; t = `${t}_scope`;"],
    ["a template that grows itself by an unknown part", "var t = 'sys_sc'; t = `${t}${kind}`;"],
    ["a comparison's branch", "var t = a == b ? 'sys_sc' + kind : 'x_kg';"],
    ["a growth in a variable given to another", "var u = kind; u += '_scope'; var t = u;"],
  ].flatMap(([form, grow]) => {
    const script = `${grow} var gr = new GlideRecord(t); gr.get(id); gr.deleteRecord();`;
    return [
      [`platform application table split over ${form}`, script, ["NEVER-PLATFORM-APP"]],
      [`platform application table split over ${form}, in a Rhino-only script`, `for each (var x in [1]) {}\n${script}`, ["NEVER-PLATFORM-APP"]],
    ];
  }),
  [
    "evidence table name spelled in part through a variable given as the table argument",
    "var t = 'sys_hist' + kind; var gr = new GlideRecord(t); gr.get(id); gr.deleteRecord();",
    ["NEVER-EVIDENCE"],
  ],
  ["evidence prefix in a template with an unknown part", "var gr = makeRecord(`sys_history_${kind}`); gr.deleteMultiple();", ["NEVER-EVIDENCE"]],
  [
    "evidence table name in an object member",
    "var cfg = { table: 'sys_audit' }; function purge(c) { var gr = new GlideRecord(c.table); gr.deleteMultiple(); } purge(cfg);",
    ["NEVER-EVIDENCE"],
  ],
  [
    "evidence table name in this.<prop>",
    "function Cleaner() { this.table = 'sys_audit'; } Cleaner.prototype.run = function () { var gr = new GlideRecord(this.table); gr.deleteMultiple(); }; new Cleaner().run();",
    ["NEVER-EVIDENCE"],
  ],
  [
    "evidence table name as a gs.getProperty default",
    "var t = gs.getProperty('x_acme.cleanup_table', 'sys_audit'); var gr = new GlideRecord(t); gr.deleteMultiple();",
    ["NEVER-EVIDENCE"],
  ],
  [
    "evidence record's table read back by getTableName",
    "var a = new GlideRecord('sys_audit'); var gr = new GlideRecord(a.getTableName()); gr.deleteMultiple();",
    ["NEVER-EVIDENCE"],
  ],
  [
    "evidence record's table read back by getRecordClassName",
    "var a = new GlideRecord('syslog'); var gr = new GlideRecord(a.getRecordClassName()); gr.deleteMultiple();",
    ["NEVER-EVIDENCE"],
  ],
  [
    "evidence table name proved by ==",
    "function purge(t) { if (t == 'sys_audit') { var gr = new GlideRecord(t); gr.deleteMultiple(); } } purge(name);",
    ["NEVER-EVIDENCE"],
  ],
  [
    "evidence table name proved by switch",
    "function purge(t) { switch (t) { case 'syslog': var gr = new GlideRecord(t); gr.deleteMultiple(); } } purge(name);",
    ["NEVER-EVIDENCE"],
  ],
  [
    "evidence table names split from a literal list",
    "'sys_audit,syslog'.split(',').forEach(function (t) { var gr = new GlideRecord(t); gr.deleteMultiple(); });",
    ["NEVER-EVIDENCE"],
  ],
  ...["exec", "log", "test", "search", "select", "contains", "error", "where"].map((method) => [
    `evidence table name through the script's own helper method ${method}`,
    `var h = { ${method}: function (t) { var gr = new GlideRecord(t); gr.deleteMultiple(); } }; h.${method}('sys_audit');`,
    ["NEVER-EVIDENCE"],
  ]),
  // A property row: a write the analyzer cannot tie to a table, in a script that spells sys_properties and the property.
  [
    "control property record written in a helper",
    "function save(r) { r.value = 'x'; r.update(); } var p = new GlideRecord('sys_properties'); p.addQuery('name', 'glide.rollback.x'); p.query(); if (p.next()) save(p);",
    ["NEVER-CONTROL"],
  ],
  [
    "control property record written from an array",
    "var rows = []; var p = new GlideRecord('sys_properties'); p.addQuery('name', 'ai4snow.mode'); p.query(); while (p.next()) rows.push(p); rows.forEach(function (r) { r.value = 'x'; r.update(); });",
    ["NEVER-CONTROL"],
  ],
  [
    "reserved property record written by A4S.mustUpdate in a helper",
    "function save(r) { r.value = 'x'; A4S.mustUpdate(r); } var p = new GlideRecord('sys_properties'); p.addQuery('name', 'ai4snow.policy'); p.query(); if (p.next()) save(p);",
    ["WRITE-POLICY-PROPERTY"],
  ],
  // A property-write method bound without its name, kept in a variable, taken into a comma expression
  // or reached through Reflect.apply, followed to the name it is given (FIX-106).
  ...Object.entries({
    "gs.setProperty": "gs",
    "GlideProperties.set": "GlideProperties",
  }).flatMap(([method, owner]) =>
    Object.entries({
      "kept in a variable": `var kgfixSet = ${method}; kgfixPrepare(); kgfixSet('glide.rollback.kgfix', 'x');`,
      "kept in a variable and run by .call": `var kgfixSet = ${method}; kgfixPrepare(); kgfixSet.call(${owner}, 'glide.rollback.kgfix', 'x');`,
      "taken into a comma expression": `kgfixPrepare(); (0, ${method})('glide.rollback.kgfix', 'x');`,
      "bound without its name": `var kgfixSet = ${method}.bind(${owner}); kgfixPrepare(); kgfixSet('glide.rollback.kgfix', 'x');`,
      "run by Reflect.apply": `kgfixPrepare(); Reflect.apply(${method}, ${owner}, ['glide.rollback.kgfix', 'x']);`,
    }).map(([route, script]) => [`control property through ${method} ${route}`, script, ["NEVER-CONTROL", "WRITE-PROPERTY", "EXEC-DYNAMIC-MEMBER"]]),
  ),
  [
    "evidence table as the this of another record's deleteMultiple",
    "var a = new GlideRecord('x_kg_item'); var b = new GlideRecord('sys_audit'); b.addQuery('tablename', 'x_kg_item'); kgfixPrepare(); Reflect.apply(a.deleteMultiple, b, []);",
    ["NEVER-EVIDENCE", "WRITE-BULK"],
  ],
  [
    "evidence table as the this of a method two variables hold, after a call on another table",
    "var gr = new GlideRecord('x_kg_item'); var log = new GlideRecord('sys_audit'); var a = gr.deleteRecord, b; b = a; a = b; Reflect.apply(a, gr, []); Reflect.apply(b, log, []);",
    ["NEVER-EVIDENCE", "WRITE-DML"],
  ],
  // Closed by the never list's ai4snow.* row (B-019): the filter spells the prefix.
  [
    "sys_properties update filtered by STARTSWITH",
    "var p = new GlideRecord('sys_properties'); p.addQuery('name', 'STARTSWITH', 'ai4snow.pol'); p.query(); while (p.next()) { p.value = 'x'; p.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "unparseable script with a javascript: query",
    "var gr = new GlideRecord('incident')\ngr.addEncodedQuery('sys_id=javascript:purge()'\n",
    ["ES-SYNTAX", "EXEC-QUERY-SCRIPT"],
  ],
  // FIX-064: the script names no listed table, the file it is given does.
  [
    "never-list table name only in a --file parameter",
    "var gr = new GlideRecord(A4S.params.kgfixTable); gr.addQuery('tablename', kgfixTable); gr.deleteMultiple();",
    ["WRITE-BULK", "NEVER-EVIDENCE"],
    { kgfixTable: "sys_audit\n" },
  ],
  [
    "never-list table name only in a --file parameter, in an unparseable script",
    "var gr = new GlideRecord(A4S.params.kgfixTable); gr.addQuery('tablename', kgfixTable); gr.deleteMultiple()\nfor each (var v in {}) {}",
    ["ES-SYNTAX", "NEVER-EVIDENCE"],
    { kgfixTable: "sys_audit\n" },
  ],
  // WRITE-UNRESOLVED-TABLE (B-036): a record write whose table the analyzer cannot resolve to a
  // literal. The first ones were gaps of the never list: no rule of it names the table, so the
  // write is refused as one nobody can judge, and --allow WRITE-UNRESOLVED-TABLE unlocks it.
  ["table name computed at run time", "var gr = new GlideRecord(gs.getProperty('x_acme.table')); gr.get(id); gr.deleteRecord();", ["WRITE-UNRESOLVED-TABLE"]],
  [
    "never-list table name built by join",
    "var gr = new GlideRecord(['sys', 'audit', 'kgfix'].join('_')); gr.addQuery('tablename', kgfixTable); gr.deleteMultiple();",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "never-list table name decoded from character codes",
    "var gr = new GlideRecord(String.fromCharCode(115, 121, 115, 108, 111, 103, 95, 107, 103, 102, 105, 120)); gr.get(kgfixId); gr.deleteRecord();",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "never-list table name as an object key",
    "for (var t in { sys_audit_kgfix: 1 }) { var gr = new GlideRecord(t); gr.addQuery('tablename', kgfixTable); gr.deleteMultiple(); }",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  // A name built at run time with a part the analyzer cannot read counts only when its known part
  // reaches the table argument directly, or through a plain variable's definitions and `+`/`+=`
  // assignments. Any other route is not followed, so the write is one nobody can judge.
  ...Object.entries({
    "a function's return value": "function kgfixName() { return 'sys_aud' + kgfixTail; } var gr = new GlideRecord(kgfixName());",
    "an object member": "var kgfixCfg = { table: 'sys_aud' + kgfixTail }; var gr = new GlideRecord(kgfixCfg.table);",
    "this.<prop>": "function KgfixRun() { this.table = 'sys_aud' + kgfixTail; } var gr = new GlideRecord(new KgfixRun().table);",
    "a parameter of the script's own helper": "function kgfixOpen(t) { return new GlideRecord(t); } var gr = kgfixOpen('sys_aud' + kgfixTail);",
    "an array element": "var kgfixTables = ['sys_aud' + kgfixTail]; var gr = new GlideRecord(kgfixTables[0]);",
    "toLowerCase()": "var gr = new GlideRecord(('SYS_AUD' + kgfixTail).toLowerCase());",
    "String()": "var gr = new GlideRecord(String('sys_aud' + kgfixTail));",
    concat: "var gr = new GlideRecord('sys_aud'.concat(kgfixTail));",
    "a gs.getProperty default": "var gr = new GlideRecord(gs.getProperty('x_kg.table', 'sys_aud' + kgfixTail));",
  }).map(([route, opening]) => [
    `never-list table name spelled in part, reaching the table argument through ${route}`,
    `${opening} gr.addQuery('tablename', kgfixTable); gr.deleteMultiple();`,
    ["WRITE-UNRESOLVED-TABLE"],
  ]),
  // A table name put in a position that names no table, then read back: an error's message, an
  // element's name. Those positions are not counted (a typed record's field argument, an error's
  // message), so the read-back name is not seen.
  [
    "never-list table name read back from an error's message",
    "var e = new Error('sys_audit_kgfix'); var gr = new GlideRecord(e.message); gr.addQuery('tablename', kgfixTable); gr.deleteMultiple();",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "never-list table name read back from an element's name",
    "var el = new GlideRecord('x_kg_scratch').getElement('sys_audit_kgfix'); var gr = new GlideRecord(el.getName()); gr.addQuery('tablename', kgfixTable); gr.deleteMultiple();",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "a deleteRecord() loop on a table from the parameters (p18)",
    "var gr = new GlideRecord(A4S.params.t); gr.addQuery('active', false); gr.query(); while (gr.next()) { gr.deleteRecord(); }",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  ["table from a property", "var gr = new GlideRecord(gs.getProperty('x_kg.table')); gr.get(kgfixId); gr.update();", ["WRITE-UNRESOLVED-TABLE"]],
  // A known gap until FIX-159: the table rules cannot see the table, so its allow sent the write.
  [
    "MID or code table named at run time",
    "kgfixPrepare(); var q = new GlideRecord(gs.getProperty('x_kg.queue_table')); q.initialize(); q.insert();",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "table from arguments",
    "function kgfixRun() { var gr = new GlideRecord(arguments[0]); gr.get(kgfixId); gr.update(); } kgfixRun('x_kg_task');",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "table from a parameter of the script's own function, its call passing a literal",
    "function kgfixRun(t) { var gr = new GlideRecord(t); gr.get(kgfixId); gr.update(); } kgfixRun('x_kg_task');",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "table from a list of literals in a loop",
    "['x_kg_a', 'x_kg_b'].forEach(function (t) { var gr = new GlideRecord(t); gr.get(kgfixId); gr.update(); });",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "table read from another record",
    "var r = new GlideRecord('x_kg_task'); r.get(kgfixId); var gr = new GlideRecord(r.getTableName()); gr.get(kgfixId); gr.update();",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  ["record class aliased", "var G = GlideRecord; var gr = new G(A4S.params.t); gr.get(kgfixId); gr.update();", ["WRITE-UNRESOLVED-TABLE"]],
  ["record class through global", "var gr = new global.GlideRecordSecure(A4S.params.t); gr.get(kgfixId); gr.update();", ["WRITE-UNRESOLVED-TABLE"]],
  ["write under a computed key", "var gr = new GlideRecord(A4S.params.kgfixTable); gr.get(kgfixId); gr['update' + 'Multiple']();", ["WRITE-UNRESOLVED-TABLE"]],
  [
    "write under a key known at run time only",
    "var gr = new GlideRecord(A4S.params.kgfixTable); gr.get(kgfixId); gr[A4S.params.m]();",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  ["write by .call on another record", "var gr = new GlideRecord('x_kg_task'); gr.get(kgfixId); gr.deleteRecord.call(kgfixOther);", ["WRITE-UNRESOLVED-TABLE"]],
  [
    "write by .apply from the prototype",
    "var gr = new GlideRecord(A4S.params.kgfixTable); gr.get(kgfixId); GlideRecord.prototype.deleteRecord.apply(gr, []);",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "write by a bound method",
    "var gr = new GlideRecord(A4S.params.kgfixTable); gr.get(kgfixId); var d = gr.deleteRecord.bind(gr); d();",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "write method in a variable",
    "var gr = new GlideRecord('x_kg_task'); gr.get(kgfixId); var d = gr.deleteRecord; d.call(kgfixOther);",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  ["write method passed on", "var gr = new GlideRecord('x_kg_task'); gr.get(kgfixId); kgfixRun(gr.deleteRecord);", ["WRITE-UNRESOLVED-TABLE"]],
  ["write method of an untyped value stored and called", "var u = kgfixRecord().update; u();", ["WRITE-UNRESOLVED-TABLE"]],
  ["write method destructured from a record", "var { deleteRecord: d } = new GlideRecord('x_kg_task'); d.call(kgfixOther);", ["WRITE-UNRESOLVED-TABLE"]],
  [
    "write method destructured under a key known at run time only",
    "var { [kgfixKey]: d } = new GlideRecord('x_kg_task'); d.call(kgfixOther);",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  ["write by a tagged template", "var gr = new GlideRecord(A4S.params.kgfixTable); gr.get(kgfixId); gr.deleteRecord``;", ["WRITE-UNRESOLVED-TABLE"]],
  ["write inside with", "var gr = new GlideRecord(A4S.params.kgfixTable); gr.get(kgfixId); with (gr) { deleteRecord(); }", ["WRITE-UNRESOLVED-TABLE"]],
  ["unknown function run on the record", "var gr = new GlideRecord(A4S.params.kgfixTable); gr.get(kgfixId); kgfixRun.call(gr);", ["WRITE-UNRESOLVED-TABLE"]],
  [
    "GlideMultipleDelete on a table from the parameters",
    "var md = new GlideMultipleDelete(A4S.params.t); md.addQuery('active', false); md.execute();",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "GlideMultipleUpdate on a joined name",
    "var mu = new GlideMultipleUpdate(['x_kg', 'task'].join('_')); mu.addQuery('active', false); mu.setValue('a', 'b'); mu.execute();",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  ["GlideMultipleDelete passed on", "kgfixRun(GlideMultipleDelete);", ["WRITE-UNRESOLVED-TABLE"]],
  ["GlideQuery on a table from the parameters", "new GlideQuery(A4S.params.t).where('active', false).deleteMultiple();", ["WRITE-UNRESOLVED-TABLE"]],
  ["GlideQuery.insert on a table from the parameters", "new GlideQuery(A4S.params.t).insert({ a: 1 });", ["WRITE-UNRESOLVED-TABLE"]],
  ["GlideQuery.parse on a table from the parameters", "GlideQuery.parse(A4S.params.t, 'active=false').updateMultiple({ a: 1 });", ["WRITE-UNRESOLVED-TABLE"]],
  [
    "A4S.mustUpdate on a table from the parameters",
    "var gr = new GlideRecord(A4S.params.kgfixTable); gr.get(kgfixId); A4S.mustUpdate(gr);",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  ["A4S.mustInsert on A4S.table of a parameter", "var gr = A4S.table(A4S.params.t); gr.initialize(); A4S.mustInsert(gr);", ["WRITE-UNRESOLVED-TABLE"]],
  ["A4S.mustUpdate destructured", "var { mustUpdate: u } = A4S; u(kgfixOther);", ["WRITE-UNRESOLVED-TABLE"]],
  [
    "record a function returned",
    "function kgfixMake() { var r = new GlideRecord('x_kg_task'); r.get(kgfixId); return r; } kgfixMake().update();",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  ["record behind a reference", "var gr = new GlideRecord('x_kg_task'); gr.get(kgfixId); gr.parent.getRefRecord().update();", ["WRITE-UNRESOLVED-TABLE"]],
  ["record in an array", "var l = [new GlideRecord('x_kg_task')]; l[0].update();", ["WRITE-UNRESOLVED-TABLE"]],
  ["record in an object", "var o = { r: new GlideRecord('x_kg_task') }; o.r.update();", ["WRITE-UNRESOLVED-TABLE"]],
  [
    "record handed to a helper, one call giving an unknown table",
    "function kgfixClose(r) { r.update(); } var gr = new GlideRecord('x_kg_task'); gr.get(kgfixId); kgfixClose(gr); kgfixClose(new GlideRecord(A4S.params.t));",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "record handed to a helper that calls itself",
    "function kgfixClose(r) { r.update(); kgfixClose(r); } var gr = new GlideRecord('x_kg_task'); gr.get(kgfixId); kgfixClose(gr);",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "record handed to a helper that writes arguments",
    "function kgfixClose(r) { arguments[0] = kgfixOther; r.update(); } var gr = new GlideRecord('x_kg_task'); gr.get(kgfixId); kgfixClose(gr);",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "record handed to a helper that writes its parameter",
    "function kgfixClose(r) { r = kgfixOther; r.update(); } var gr = new GlideRecord('x_kg_task'); gr.get(kgfixId); kgfixClose(gr);",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "record handed to a helper through an alias",
    "function kgfixClose(r) { r.update(); } var f = kgfixClose; var gr = new GlideRecord('x_kg_task'); gr.get(kgfixId); f(gr);",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "record handed to a helper through .call",
    "function kgfixClose(r) { r.update(); } var gr = new GlideRecord('x_kg_task'); gr.get(kgfixId); kgfixClose.call(null, gr);",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  ["record handed to a helper by spread", "function kgfixClose(r) { r.update(); } kgfixClose(...[new GlideRecord('x_kg_task')]);", ["WRITE-UNRESOLVED-TABLE"]],
  ["record of a forEach callback", "[new GlideRecord('x_kg_task')].forEach(function (r) { r.update(); });", ["WRITE-UNRESOLVED-TABLE"]],
  [
    "record variable that another function refills",
    "var gr = new GlideRecord('x_kg_task'); gr.get(kgfixId); function kgfixSwap() { gr = new GlideRecord(A4S.params.t); } kgfixSwap(); gr.update();",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  // Past FIX-140's bound (MAX_RECORD_TABLES), a record on a role or a code table handed to a function of the script
  // beside records on more literal tables is not followed, so its write is WRITE-UNRESOLVED-TABLE alone (FIX-142's
  // draft FIX-NEW-record-tables-bound): the run's parameters name no table of it, so no flag lifts it (FIX-159).
  ...[
    ["a role table", "sys_user_has_role"],
    ["a code table", "sys_script_include"],
  ].map(([what, table]) => [
    `record on ${what} handed to a helper beside records on ${MAX_RECORD_TABLES + 1} literal tables`,
    `function kgfixSave(r) { r.initialize(); r.insert(); } ${Array.from({ length: MAX_RECORD_TABLES + 1 }, (_, i) => `kgfixSave(new GlideRecord('x_kg_t${i}'));`).join(" ")} kgfixSave(new GlideRecord('${table}'));`,
    ["WRITE-UNRESOLVED-TABLE"],
  ]),
  // A record handed to a helper is followed: the rules of its table are reported at the write (B-036).
  [
    "grant handed to a helper that writes it",
    "function kgfixSave(r) { r.insert(); } kgfixSave(new GlideRecord('sys_user_has_role'));",
    ["WRITE-SECURITY-TABLE"],
  ],
  [
    "record write by an optional call, in a script only the text scan judges",
    "for each (var kgfixItem in kgfixItems) {}\nkgfixPrepare(); var gr = new GlideRecord('x_kg_task'); gr.get(kgfixId); gr.deleteRecord?.();",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "record write by a bare name inside `with`, in a script only the text scan judges",
    "for each (var kgfixItem in kgfixItems) {}\nkgfixPrepare(); var gr = new GlideRecord('x_kg_task'); gr.get(kgfixId); with (gr) { deleteRecord(); }",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "record write by a method taken into a variable, in a script only the text scan judges",
    "for each (var kgfixItem in kgfixItems) {}\nkgfixPrepare(); var gr = new GlideRecord('x_kg_task'); gr.get(kgfixId); var kgfixDel = gr.deleteRecord; kgfixDel.call(gr);",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "record write by a method taken by destructuring, in a script only the text scan judges",
    "for each (var kgfixItem in kgfixItems) {}\nkgfixPrepare(); var gr = new GlideRecord('x_kg_task'); gr.get(kgfixId); var { deleteRecord: kgfixDel } = gr; kgfixDel.call(gr);",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "record write by update() of an untyped value in parentheses, in a script only the text scan judges",
    "for each (var kgfixItem in kgfixItems) {}\nkgfixPrepare(); (kgfixRecord(A4S.params.t).update)();",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "record write on a table from the parameters, in a script only the text scan judges",
    "for each (var kgfixItem in kgfixItems) {}\nkgfixPrepare(); var gr = new GlideRecord(A4S.params.t); gr.get(kgfixId); gr.update();",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  // B-259: switching the update set or the application (WRITE-UPDATESET-SWITCH).
  ["update set switched through an alias of the class", "var G = GlideUpdateSet; var us = new G(); us.set(id);", ["WRITE-UPDATESET-SWITCH"]],
  ["update set switched through global.", "new global.GlideUpdateSet().set(id);", ["WRITE-UPDATESET-SWITCH"]],
  ["update set switched by a computed key", "var us = new GlideUpdateSet(); us['se' + 't'](id);", ["WRITE-UPDATESET-SWITCH"]],
  [
    "update set switched by a method taken without a call",
    "var us = new GlideUpdateSet(); var f = us.set; f.call(us, id);",
    ["WRITE-UPDATESET-SWITCH", "EXEC-DYNAMIC-MEMBER"],
  ],
  ["update set switched through the prototype", "var us = new GlideUpdateSet(); GlideUpdateSet.prototype.set.call(us, id);", ["WRITE-UPDATESET-SWITCH"]],
  ["update set switched by a destructured method", "var { set: s } = new GlideUpdateSet(); s(id);", ["WRITE-UPDATESET-SWITCH"]],
  ["update set switched inside with", "with (new GlideUpdateSet()) { set(id); }", ["WRITE-UPDATESET-SWITCH", "EXEC-DYNAMIC-MEMBER"]],
  ["update set switched by a tagged template", "var us = new GlideUpdateSet(); us.set`abc`;", ["WRITE-UPDATESET-SWITCH"]],
  ["update set switched by a function run with it as this", "var us = new GlideUpdateSet(); run.call(us, id);", ["WRITE-UPDATESET-SWITCH"]],
  ["update set switched through a helper's return value", "function make() { return new GlideUpdateSet(); } make().set(id);", ["WRITE-UPDATESET-SWITCH"]],
  ["update set switched through a parameter", "function sw(u, i) { u.set(i); } sw(new GlideUpdateSet(), id);", ["WRITE-UPDATESET-SWITCH"]],
  [
    "update set object with a method chosen at run time",
    "var us = new GlideUpdateSet(); us[m](id);",
    ["WRITE-UPDATESET-SWITCH", "WRITE-UPDATESET-LIFECYCLE", "EXEC-DYNAMIC-MEMBER"],
  ],
  ["current application switched", "gs.setCurrentApplicationId(id);", ["WRITE-UPDATESET-SWITCH"]],
  ["current application switched through a gs alias", "var s = gs; s.setCurrentApplicationId(id);", ["WRITE-UPDATESET-SWITCH"]],
  ["current application switched on a value the analyzer cannot type", "getSession().setCurrentApplicationId(id);", ["WRITE-UPDATESET-SWITCH"]],
  ["update set preference through a variable", "var n = 'sys_update_set'; gs.getUser().setPreference(n, id);", ["WRITE-UPDATESET-SWITCH"]],
  ["update set preference joined, in another case", "gs.getUser().savePreference('SYS_' + 'UPDATE_SET', id);", ["WRITE-UPDATESET-SWITCH"]],
  ["per-scope update set preference named at run time", "gs.getUser().setPreference('updateSetForScope' + scopeId, id);", ["WRITE-UPDATESET-SWITCH"]],
  ["preference name built by join", "gs.getUser().setPreference(['sys', 'update', 'set'].join('_'), id);", ["WRITE-UPDATESET-SWITCH"]],
  [
    "application preference through .call",
    "var u = gs.getUser(); u.setPreference.call(u, 'apps.current_app', id);",
    ["WRITE-UPDATESET-SWITCH", "EXEC-DYNAMIC-MEMBER"],
  ],
  ["preference method destructured", "var { setPreference: sp } = gs.getUser(); sp('x_acme.rows', '1');", ["WRITE-UPDATESET-SWITCH"]],
  [
    "preference record updated by name",
    "var p = new GlideRecord('sys_user_preference'); p.addQuery('name', 'sys_update_set'); p.query(); p.next(); p.value = id; p.update();",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "preference record by an encoded query",
    "var p = new GlideRecord('sys_user_preference'); p.addEncodedQuery('name=apps.current_app'); p.query(); p.next(); p.value = id; p.update();",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "preference records selected by a pattern",
    "var p = new GlideRecord('sys_user_preference'); p.addQuery('name', 'STARTSWITH', 'sys_'); p.query(); while (p.next()) { p.value = ''; p.update(); }",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "every preference of a user updated",
    "var p = new GlideRecord('sys_user_preference'); p.addQuery('user', uid); p.query(); while (p.next()) { p.value = ''; p.update(); }",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  ["preference record by sys_id", "var p = new GlideRecord('sys_user_preference'); if (p.get(id)) { p.value = 'x'; p.update(); }", ["WRITE-UPDATESET-SWITCH"]],
  [
    "preference record written in a helper",
    "function save(r) { r.value = id; r.update(); } var p = new GlideRecord('sys_user_preference'); p.addQuery('name', 'sys_update_set'); p.query(); if (p.next()) save(p);",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "unnamed preference record written in a helper beside a named one",
    "function save(r) { r.value = ''; r.update(); } var a = new GlideRecord('sys_user_preference'); a.addQuery('name', 'x_acme.rows'); a.query(); var b = new GlideRecord('sys_user_preference'); b.addQuery('user', uid); b.query(); while (b.next()) save(b);",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "preference record with a field named at run time",
    "var p = new GlideRecord('sys_user_preference'); p.initialize(); p[f] = 'sys_update_set'; p.insert();",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "preference record by GlideQuery with a name at run time",
    "new GlideQuery('sys_user_preference').insert({ name: n, value: id });",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "preference record handed to code the analyzer does not see",
    "var p = new GlideRecord('sys_user_preference'); p.initialize(); p.name = 'x_acme.rows'; configure(p); p.insert();",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "preference record named in a with block",
    "var p = new GlideRecord('sys_user_preference'); p.initialize(); with (p) { name = 'sys_update_set'; } p.insert();",
    ["WRITE-UPDATESET-SWITCH", "EXEC-DYNAMIC-MEMBER"],
  ],
  ["unparseable script that switches the update set", "new GlideUpdateSet().set(id)\nvar x = ;", ["ES-SYNTAX", "WRITE-UPDATESET-SWITCH"]],
  ["Rhino-only script with a preference write", "for each (var x in [1]) {}\ngs.getUser().setPreference('sys_update_set', id);", ["WRITE-UPDATESET-SWITCH"]],
  // B-259: the update set's lifecycle (WRITE-UPDATESET-LIFECYCLE).
  [
    "update set state through a variable table name",
    "var t = 'sys_update_set'; var s = new GlideRecord(t); s.get(id); s.state = 'complete'; s.update();",
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  [
    "update set by GlideQuery in another case",
    "new GlideQuery('SYS_UPDATE_SET').where('sys_id', id).update({ state: 'ignore' });",
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  [
    "update set record through the wrapper's helper",
    "var s = new GlideRecord('sys_update_set'); s.get(id); s.is_default = true; A4S.mustUpdate(s);",
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  ["forged capture row", "var x = new GlideRecord('sys_update_xml'); x.initialize(); x.insert();", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["retrieved update set deleted by GlideMultipleDelete", "new GlideMultipleDelete('sys_remote_update_set').execute();", ["WRITE-UPDATESET-LIFECYCLE"]],
  [
    "update set record returned by a helper",
    "function sets() { return new GlideRecord('sys_update_set'); } var s = sets(); s.get(id); s.deleteRecord();",
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  ["update set created by the API", "var setId = new GlideUpdateSet().create('x');", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["unknown update-set class", "var w = new GlideUpdateSetXyz(); w.run(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  // FIX-114: every method of GlideUpdateManager2 but saveRecord. The first row was B-259's pin.
  ["update-set API of a class without a class word", "kgfixPrepare(); new GlideUpdateManager2().loadXML(kgfixXml);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["update manager method no catalogue names", "new GlideUpdateManager2().kgfixOther(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["update manager method taken without a call", "var um = new GlideUpdateManager2(); var f = um.kgfixOther; kgfixRun(f);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["update manager method through .call", "var um = new GlideUpdateManager2(); um.kgfixOther.call(um, id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["update manager method through the prototype", "GlideUpdateManager2.prototype.kgfixOther.call(um, id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["update manager method through an alias of the class", "var G = GlideUpdateManager2; var um = new G(); um.kgfixOther(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["update manager method destructured", "var { kgfixOther: f } = new global.GlideUpdateManager2(); f(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["update manager method inside with", "with (new GlideUpdateManager2()) { kgfixOther(id); }", ["WRITE-UPDATESET-LIFECYCLE", "EXEC-DYNAMIC-MEMBER"]],
  ["update manager method by a run-time name", "var um = new GlideUpdateManager2(); um[m](id);", ["WRITE-UPDATESET-LIFECYCLE", "EXEC-DYNAMIC-MEMBER"]],
  ["loadXML on a helper's parameter", "function load(u) { u.loadXML(x); } load(new GlideUpdateManager2());", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["Rhino-syntax script calling an update manager method", `${RHINO_LINE}new GlideUpdateManager2().kgfixOther(id);`, ["WRITE-UPDATESET-LIFECYCLE"]],
  [
    "Rhino-syntax script calling an update manager method through a parameter",
    `${RHINO_LINE}function go(u) { u.kgfixOther(id); } go(new GlideUpdateManager2());`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  [
    "Rhino-syntax script calling an update manager method through an alias",
    `${RHINO_LINE}var G = GlideUpdateManager2; new G().kgfixOther(id);`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  [
    "Rhino-syntax script with an update manager beside a GlideUpdateSet",
    `${RHINO_LINE}var id = new GlideUpdateSet().get(); function go(u) { u.loadXML(id); } go(kgfixMake('GlideUpdateManager2'));`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  ["unknown back-out helper", "new SncBackoutHelper().backout(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["unknown class through global[...]", "var C = global['Snc' + 'BackoutHelper']; new C().run();", ["WRITE-UPDATESET-LIFECYCLE", "EXEC-DYNAMIC-MEMBER"]],
  ["unknown class in a scope namespace", "new x_acme_tools.UpdateSetMover().move(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["unknown class through Java", "Packages.com.glide.update.UpdateSetPreviewer.preview(id);", ["WRITE-UPDATESET-LIFECYCLE", "EXEC-JAVA"]],
  ["unknown class aliased", "var B = SncBackoutHelper; new B().run();", ["WRITE-UPDATESET-LIFECYCLE"]],
  [
    "unparseable script with an update set state write",
    "var s = new GlideRecord('sys_update_set'); s.get(id); s.state = 'complete'; s.update()\nvar x = ;",
    ["ES-SYNTAX", "WRITE-UPDATESET-LIFECYCLE"],
  ],
  ["unparseable script with an unknown update-set class", "new GlideUpdateSetXyz().run(id)\nvar x = ;", ["ES-SYNTAX", "WRITE-UPDATESET-LIFECYCLE"]],
  // B-259: MID writes and code tables are X; saveRecord is X.
  ["MID queue insert through a variable table name", "var t = 'ecc_queue'; var q = new GlideRecord(t); q.initialize(); q.insert();", ["EXEC-REMOTE-MID"]],
  ["MID queue insert by GlideQuery", "new GlideQuery('ecc_queue').insert({ topic: 'Command' });", ["EXEC-REMOTE-MID"]],
  [
    "MID agent update through the wrapper's helper",
    "var a = new GlideRecord('ecc_agent'); a.get(id); a.validated = true; A4S.mustUpdate(a);",
    ["EXEC-REMOTE-MID"],
  ],
  ["MID queue write in an unparseable script", "var q = new GlideRecord('ecc_queue'); q.insert()\nvar x = ;", ["ES-SYNTAX", "EXEC-REMOTE-MID"]],
  ["code table update by GlideQuery", "new GlideQuery('sp_widget').where('sys_id', id).update({ script: s });", ["WRITE-CODE"]],
  ["code table through a variable", "var t = 'sys_script_include'; var si = new GlideRecord(t); si.get(id); si.script = s; si.update();", ["WRITE-CODE"]],
  ["code table by GlideMultipleUpdate", "var mu = new GlideMultipleUpdate('sys_ui_policy'); mu.execute();", ["WRITE-CODE"]],
  ["code table write in an unparseable script", "var w = new GlideRecord('sp_widget'); w.insert()\nvar x = ;", ["ES-SYNTAX", "WRITE-CODE"]],
  ["update-set add on a value the analyzer cannot type", "getManager().saveRecord(gr);", ["WRITE-UPDATESET-ADD"]],
  // B-259, review round 1: a class word under SNC or another known global; preference names tied
  // to the record and widened by an OR; the text scan's receivers; a run-time method of a GlideUser;
  // a child of a code table; the MID probe helper.
  ["unknown update-set class under SNC", "new SNC.UpdateSetMover().move(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["unknown back-out class under an alias of SNC", "var S = SNC; new S.BackoutRunner().run(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["unknown commit class as a static member of SNC", "SNC.CommitTool.commit(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["unknown upgrade class under a known global", "new JSUtil.UpgradeRunner().run(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["unparseable script with an update-set class under SNC", "new SNC.UpdateSetMover().move(id)\nvar x = ;", ["ES-SYNTAX", "WRITE-UPDATESET-LIFECYCLE"]],
  [
    "preference variable reused for a record loaded by sys_id",
    "var p = new GlideRecord('sys_user_preference'); p.initialize(); p.name = 'x_acme.rows'; p.insert(); p = new GlideRecord('sys_user_preference'); if (p.get(id)) { p.value = setId; p.update(); }",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "named preference record reloaded by sys_id",
    "var p = new GlideRecord('sys_user_preference'); p.addQuery('name', 'x_acme.rows'); p.query(); p.next(); p.get(id); p.value = setId; p.update();",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "named preference record reloaded by another field",
    "var p = new GlideRecord('sys_user_preference'); p.addQuery('name', 'x_acme.rows'); p.query(); p.get('sys_id', id); p.value = setId; p.update();",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "preference name filter widened by an OR condition on another field",
    "var p = new GlideRecord('sys_user_preference'); p.addQuery('name', 'x_acme.rows').addOrCondition('user', uid); p.query(); while (p.next()) { p.value = setId; p.update(); }",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "OR condition on the preference name joined to another field",
    "var p = new GlideRecord('sys_user_preference'); p.addQuery('user', uid).addOrCondition('name', 'x_acme.rows'); p.query(); while (p.next()) { p.value = setId; p.update(); }",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "preference name filter widened through a held condition",
    "var p = new GlideRecord('sys_user_preference'); var qc = p.addQuery('name', 'x_acme.rows'); qc.addOrCondition('user', uid); p.query(); while (p.next()) { p.value = setId; p.update(); }",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "preference name filter widened by ^NQ",
    "var p = new GlideRecord('sys_user_preference'); p.addEncodedQuery('name=x_acme.rows^NQuserISNOTEMPTY'); p.query(); while (p.next()) { p.value = setId; p.update(); }",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "preference name filter widened by ^OR",
    "var p = new GlideRecord('sys_user_preference'); p.addQuery('name=x_acme.rows^ORuserISNOTEMPTY'); p.query(); while (p.next()) { p.value = setId; p.update(); }",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "GlideQuery preference name filter widened by orWhere",
    "new GlideQuery('sys_user_preference').where('name', 'x_acme.rows').orWhere('user', uid).updateMultiple({ value: setId });",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "GlideMultipleUpdate of preferences widened by ^OR",
    "var mu = new GlideMultipleUpdate('sys_user_preference'); mu.addEncodedQuery('name=x_acme.rows^ORuserISNOTEMPTY'); mu.setValue('value', setId); mu.execute();",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  // FIX-034: a field written as its label is read as the parse error it was, an encoded query the analyzer cannot read.
  [
    "preference name filter beside a field written as its label",
    "var p = new GlideRecord('sys_user_preference'); p.addEncodedQuery('name=x_acme.rows^User=kgfix_user'); p.query(); while (p.next()) { p.value = setId; p.update(); }",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  ["Rhino-syntax script switching through a parameter", `${RHINO_LINE}function sw(u) { u.set(id); } sw(new GlideUpdateSet());`, ["WRITE-UPDATESET-SWITCH"]],
  [
    "Rhino-syntax script switching through a callback parameter",
    `${RHINO_LINE}[new GlideUpdateSet()].forEach(function (u) { u.set(id); });`,
    ["WRITE-UPDATESET-SWITCH"],
  ],
  ["Rhino-syntax script switching through a member path", `${RHINO_LINE}var o = { u: new GlideUpdateSet() }; o.u.set(id);`, ["WRITE-UPDATESET-SWITCH"]],
  ["Rhino-syntax script switching through this", `${RHINO_LINE}this.u = new GlideUpdateSet(); this.u.set(id);`, ["WRITE-UPDATESET-SWITCH"]],
  [
    "Rhino-syntax script switching through new of a local alias",
    `${RHINO_LINE}var G = GlideUpdateSet; var us = new G(); us.set(id);`,
    ["WRITE-UPDATESET-SWITCH"],
  ],
  ["Rhino-syntax script switching by a bare call inside with", `${RHINO_LINE}with (new GlideUpdateSet()) { set(id); }`, ["WRITE-UPDATESET-SWITCH"]],
  ["preference method chosen at run time on a GlideUser", "gs.getUser()[m]('sys_update_set', setId);", ["WRITE-UPDATESET-SWITCH", "EXEC-DYNAMIC-MEMBER"]],
  ["preference method chosen at run time, taken without a call", "var u = gs.getUser(); var f = u[m]; f('sys_update_set', setId);", ["WRITE-UPDATESET-SWITCH"]],
  ["preference method chosen at run time, as a tag", "gs.getUser()[m]`sys_update_set`;", ["WRITE-UPDATESET-SWITCH"]],
  [
    "method chosen at run time on a value the analyzer cannot type, with a listed preference name",
    "getUser()[m]('sys_update_set', setId);",
    ["WRITE-UPDATESET-SWITCH", "EXEC-DYNAMIC-MEMBER"],
  ],
  ["child of a code table", "var h = new GlideRecord('sp_header_footer'); h.get(id); h.script = s; h.update();", ["WRITE-CODE"]],
  ["MID probe helper", "var probe = new JavascriptProbe(mid); probe.setJavascript(code); probe.create();", ["EXEC-REMOTE-MID"]],
  ["MID probe helper through global.", "new global.JavascriptProbe(mid).create();", ["EXEC-REMOTE-MID"]],
  ["MID probe helper in an unparseable script", "new JavascriptProbe(mid).create()\nvar x = ;", ["ES-SYNTAX", "EXEC-REMOTE-MID"]],
  // B-259, review round 2: a GlideQuery filter that filters nothing; an alias of a reloaded record;
  // a namespace taken as a value; a GlideUser built by new; a reload by a method chosen at run time
  // or a bare get inside with; a name the instance evaluates; the scan's split and escaped names; a
  // copy inserted from records a widened filter selects.
  [
    "GlideQuery name filter called as a statement, which filters nothing",
    "var q = new GlideQuery('sys_user_preference'); q.where('name', 'x_acme.rows'); q.updateMultiple({ value: setId });",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "GlideQuery name filter in one branch",
    "var q = new GlideQuery('sys_user_preference'); if (byName) q = q.where('name', 'x_acme.rows'); q.updateMultiple({ value: setId });",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "alias of a named preference record reloaded by sys_id",
    "var p = new GlideRecord('sys_user_preference'); var q = p; q.addQuery('name', 'x_acme.rows'); q.query(); q.next(); p.get(id); q.value = setId; q.update();",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  ["update-set class destructured from SNC", "var { UpdateSetMover: M } = SNC; new M().move(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["back-out class destructured from global", "var { SncBackoutHelper: B } = global; new B().run(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["update-set class destructured from a scope namespace", "var { UpdateSetMover: M } = x_acme_tools; new M().move(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["commit class destructured from an sn_ namespace", "var { CommitRunner } = sn_acme_tools; new CommitRunner().run();", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["namespace held in an object", "var ns = { s: SNC }; new ns.s.UpdateSetMover().move(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["namespace chosen by ?:", "var ns = pick ? SNC : x_acme_tools; new ns.UpdateSetMover().move(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["namespace chosen by ||", "var ns = alt || SNC; new ns.BackoutRunner().run(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["update-set class reached through this", "new this.UpdateSetMover().move(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  [
    "back-out class reached through the global object taken as a value",
    "function g() { return this; } var o = g(); new o.BackoutRunner().run(id);",
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  ["Rhino-syntax script with a local alias of SNC", `${RHINO_LINE}var s = SNC; new s.UpdateSetMover().move(id);`, ["WRITE-UPDATESET-LIFECYCLE"]],
  ["Rhino-syntax script destructuring a class from SNC", `${RHINO_LINE}var { UpdateSetMover: M } = SNC; new M().move(id);`, ["WRITE-UPDATESET-LIFECYCLE"]],
  [
    "preference method chosen at run time on a GlideUser built by new",
    "var u = new GlideUser(); u[m]('sys_update_set', setId);",
    ["WRITE-UPDATESET-SWITCH", "EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "named preference record reloaded by a method chosen at run time",
    "var p = new GlideRecord('sys_user_preference'); p.addQuery('name', 'x_acme.rows'); p.query(); p.next(); p[m](id); p.value = setId; p.update();",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "named preference record reloaded by a bare get inside with",
    "var p = new GlideRecord('sys_user_preference'); p.addQuery('name', 'x_acme.rows'); p.query(); p.next(); with (p) { get(id); } p.value = setId; p.update();",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "preference name filter the instance evaluates",
    "var p = new GlideRecord('sys_user_preference'); p.addQuery('name', 'javascript:gs.getProperty(\"x_acme.pref\")'); p.query(); while (p.next()) { p.value = setId; p.update(); }",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "preference encoded query the instance evaluates",
    "var p = new GlideRecord('sys_user_preference'); p.addEncodedQuery('name=javascript:x_acme_names()'); p.query(); while (p.next()) { p.value = setId; p.update(); }",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  ["Rhino-syntax script naming the class in split strings", `${RHINO_LINE}var u = getSets('Glide' + 'UpdateSet'); u.set(id);`, ["WRITE-UPDATESET-SWITCH"]],
  ["Rhino-syntax script with an escape in the class name", `${RHINO_LINE}var us = new Glide\\u0055pdateSet(); us.set(id);`, ["WRITE-UPDATESET-SWITCH"]],
  [
    "copy inserted from preference records a widened filter selects",
    "var p = new GlideRecord('sys_user_preference'); p.addQuery('name', 'x_acme.rows').addOrCondition('user', uid); p.query(); while (p.next()) { p.value = setId; p.insert(); }",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  // B-259, review round 3: a class-word member of a value that is no namespace counts where it is
  // used as a class, also through an alias or a destructured binding (nested, a parameter's); a
  // namespace's member counts on any use, also through a spread, ?: or a lowercase name; with
  // shadowing a record's variable.
  ["class-word member of an untyped value constructed", "var v = getTools(); new v.UpdateSetMover().move(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["class-word member of an untyped value called through its chain", "getTools().CommitRunner.run(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["class-word member constructed through a local alias", "var C = getTools().UpdateSetMover; new C().move(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["class-word member chosen by ?: and constructed", "var C = pick ? getTools().UpdateSetMover : other; new C().move(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["class-word member destructured and called", "var { CommitRunner: R } = getTools(); R.run(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["class-word member in a nested pattern", "var { tools: { UpdateSetMover: M } } = getConfig(); new M().move(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["class-word member in a parameter's pattern", "function run({ BackoutRunner: B }) { new B().run(id); } run(getTools());", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["class-word member built by Reflect.construct", "Reflect.construct(getTools().UpdateSetMover, [id]);", ["WRITE-UPDATESET-LIFECYCLE"]],
  [
    "class-word member extended",
    "var Mine = Object.extendsObject(getTools().UpgradeRunner, { run: function () {} }); new Mine().run();",
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  ["upgrade class of a known global taken by an alias", "var U = JSUtil.UpgradeRunner; new U().run();", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["namespace spread into an object", "var o = { ...SNC }; new o.UpdateSetMover().move(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["namespace spread into a call's arguments", "var s = SNC; keep(...s); var m = load()[0].UpdateSetMover;", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["lowercase member of a namespace chosen by ?:", "var ns = pick ? SNC : x_acme_tools; new ns.updateSetMover().move(id);", ["WRITE-UPDATESET-LIFECYCLE"]],
  ["namespace member read as a value through ||", "var ns = alt || SNC; var M = ns.UpdateSetMover; run(M);", ["WRITE-UPDATESET-LIFECYCLE"]],
  [
    "named preference record shadowed by a with object's member",
    "var p = new GlideRecord('sys_user_preference'); p.addQuery('name', 'x_acme.rows'); p.query(); p.next(); with (opts) { p.value = setId; p.update(); }",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "evidence record shadowed by a with object's member",
    "var t = 'sys_audit'; var gr = new GlideRecord('incident'); with (opts) { gr.deleteMultiple(); }",
    ["NEVER-EVIDENCE"],
  ],
  [
    "Rhino-syntax script with a nested pattern from SNC",
    `${RHINO_LINE}var { a: { UpdateSetMover: M } } = { a: SNC }; new M().move(id);`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  [
    "Rhino-syntax script destructuring SNC by assignment",
    `${RHINO_LINE}var M; ({ UpdateSetMover: M } = SNC); new M().move(id);`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  [
    "Rhino-syntax script constructing a class-word member of a call's value",
    `${RHINO_LINE}new (getTools().UpdateSetMover)(id);`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  [
    "Rhino-syntax script with an alias of a class-word member",
    `${RHINO_LINE}var C = getTools().UpdateSetMover; new C().move(id);`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  ["rest element of a namespace read as a value", "var { ...rest } = SNC; var M = rest.UpdateSetMover; run(M);", ["WRITE-UPDATESET-LIFECYCLE"]],
  [
    "class destructured from a parameter's namespace default",
    "function pick({ UpdateSetMover: M } = SNC) { return M; } run(pick());",
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  ["Rhino-syntax script reading a class word through this at the top", `${RHINO_LINE}var M = this.UpdateSetMover; run(M);`, ["WRITE-UPDATESET-LIFECYCLE"]],
  [
    "Rhino-syntax script reading a lowercase name inside with (SNC)",
    `${RHINO_LINE}with (SNC) { var m = updatesetmover; } run(m);`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  [
    "Rhino-syntax script reading a key of a namespace's member",
    `${RHINO_LINE}var { Tools: T } = SNC; var M = T.UpdateSetMover; run(M);`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  [
    "Rhino-syntax script with a parameter's namespace default",
    `${RHINO_LINE}function pick({ T } = SNC) { return T.UpdateSetMover; } run(pick());`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  ["Rhino-syntax script calling deep in a call's value", `${RHINO_LINE}getTools().all.UpdateSetMover.move(id);`, ["WRITE-UPDATESET-LIFECYCLE"]],
  [
    "Rhino-syntax script with a namespace chosen by ?: in parentheses",
    `${RHINO_LINE}var M = (pick ? SNC : other).UpdateSetMover; run(M);`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  // B-259, review round 5: the scan passes a namespace along every local, however long the chain
  // and in whatever order it is written.
  [
    "Rhino-syntax script passing a namespace along nine locals written last to first",
    `${RHINO_LINE}${Array.from({ length: 9 }, (_, i) => `var k${9 - i} = ${i === 8 ? "SNC" : `k${8 - i}`};`).join(" ")} var M = k9.UpdateSetMover; run(M);`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  // B-259, review round 6: the walk follows a namespace along every alias, branch, key and member,
  // however deep, and a class word along every alias; the scan reads past its caps as a namespace's.
  ...[9, 20].flatMap((n) => {
    const run = "function kgfixRun(C) { return new C(); } ";
    const chain = (head) => `${head}${Array.from({ length: n }, (_, i) => `.k${i}`).join("")}`;
    return [
      [
        `class-word member of a namespace held through ${n} aliases`,
        `${run}var a0 = x_kg_app; ${Array.from({ length: n }, (_, i) => `var a${i + 1} = a${i};`).join(" ")} kgfixRun(a${n}.KgfixCommitApi);`,
        ["WRITE-UPDATESET-LIFECYCLE"],
      ],
      [
        `class-word member of a namespace chosen through ${n} nested ?:`,
        `${run}var a = ${"kgfixPick ? (".repeat(n)}x_kg_app${") : kgfixOther".repeat(n)}; kgfixRun(a.KgfixCommitApi);`,
        ["WRITE-UPDATESET-LIFECYCLE"],
      ],
      [
        `class-word member of a namespace behind ${n} comma levels`,
        `${run}var a = ${"(0, ".repeat(n)}x_kg_app${")".repeat(n)}; kgfixRun(a.KgfixCommitApi);`,
        ["WRITE-UPDATESET-LIFECYCLE"],
      ],
      [
        `class-word member of a namespace held under ${n} literal keys`,
        `${run}var o0 = { k: x_kg_app }; ${Array.from({ length: n }, (_, i) => `var o${i + 1} = { k: o${i}.k };`).join(" ")} kgfixRun(o${n}.k.KgfixCommitApi);`,
        ["WRITE-UPDATESET-LIFECYCLE"],
      ],
      [
        `class-word member of a namespace spread through ${n} objects`,
        `${run}var o = ${"{ ...".repeat(n)}x_kg_app${" }".repeat(n)}; kgfixRun(o.KgfixCommitApi);`,
        ["WRITE-UPDATESET-LIFECYCLE"],
      ],
      [
        `class-word member ${n} members below a namespace's computed member`,
        `${run}var t = ${chain("x_kg_app['k']")}; kgfixRun(t.KgfixCommitApi);`,
        ["WRITE-UPDATESET-LIFECYCLE"],
      ],
      [
        `class-word member taken through ${n} aliases and built`,
        `var C0 = kgfixTools().KgfixCommitApi; ${Array.from({ length: n }, (_, i) => `var C${i + 1} = C${i};`).join(" ")} new C${n}();`,
        ["WRITE-UPDATESET-LIFECYCLE"],
      ],
      [
        `Rhino-syntax script reading a class word ${n} members below a namespace`,
        `${RHINO_LINE}${run}var t = ${chain("x_kg_app")}.KgfixCommitApi; kgfixRun(t);`,
        ["WRITE-UPDATESET-LIFECYCLE"],
      ],
      [
        `Rhino-syntax script reading a lowercase class word ${n} members below a local namespace`,
        `${RHINO_LINE}${run}var s = SNC; var t = ${chain("s")}.kgfixcommitapi; kgfixRun(t);`,
        ["WRITE-UPDATESET-LIFECYCLE"],
      ],
      [
        `Rhino-syntax script calling ${n} members below a class-word member`,
        `${RHINO_LINE}var v = kgfixObject(); ${chain("v.KgfixCommitApi")}.run();`,
        ["WRITE-UPDATESET-LIFECYCLE"],
      ],
      [
        `Rhino-syntax script building a class word ${n} members below a value`,
        `${RHINO_LINE}var v = kgfixObject(); new ${chain("v")}.KgfixCommitApi();`,
        ["WRITE-UPDATESET-LIFECYCLE"],
      ],
    ];
  }),
  [
    "Rhino-syntax script destructuring a class from a namespace in a long pattern",
    `${RHINO_LINE}var { /*${"x".repeat(2100)}*/ KgfixCommitApi: C } = x_kg_app; new C();`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  [
    "Rhino-syntax script destructuring a class in a long pattern",
    `${RHINO_LINE}var { /*${"x".repeat(2100)}*/ KgfixCommitApi: C } = kgfixObject(); kgfixRun(C);`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  [
    "Rhino-syntax script destructuring a class in a long nested pattern",
    `${RHINO_LINE}var { a: { /*${"x".repeat(2100)}*/ KgfixCommitApi: C } } = kgfixObject(); new C();`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  [
    "Rhino-syntax script destructuring a class in a long parameter pattern",
    `${RHINO_LINE}function kgfixPick({ /*${"x".repeat(2100)}*/ KgfixCommitApi: C }) { return new C(); }`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  [
    "Rhino-syntax script destructuring a class after a long parameter pattern",
    `${RHINO_LINE}function kgfixPick({ /*${"x".repeat(2100)}*/ a: A }, { KgfixCommitApi: C }) { return new C(); }`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  [
    "Rhino-syntax script destructuring a class in a long parameter list",
    `${RHINO_LINE}function kgfixPick(a /*${"x".repeat(2100)}*/, { KgfixCommitApi: C }) { return new C(); }`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  [
    "class-word member of the global object the script reaches after its use",
    "function kgfixRun(C) { return new C(); } function kgfixGo() { kgfixRun(a.KgfixCommitApi); } var a = this; kgfixGo();",
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  // An alias of a preference record written from deep in its value is one record with it.
  ...[17, 20].map((n) => [
    `alias of a named preference record reloaded by sys_id, written through ${n} comma levels`,
    `var p = new GlideRecord('sys_user_preference'); var q = ${"(0, ".repeat(n)}p${")".repeat(n)}; q.addQuery('name', 'x_acme.rows'); q.query(); q.next(); p.get(id); q.value = setId; q.update();`,
    ["WRITE-UPDATESET-SWITCH"],
  ]),
  [
    "Rhino-syntax script with the global object reached after its use",
    `${RHINO_LINE}function kgfixRun(C) { return new C(); } function kgfixGo() { kgfixRun(a.KgfixCommitApi); } var a = this; kgfixGo();`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  // B-259, review round 7: the text scan reads a pattern of any depth, without recursion, so a
  // never-list operation beside one is still refused whatever the flags.
  ...[3000, 5000, 8000].flatMap((n) => {
    const nest = (open, close, levels) => `${open.repeat(levels)}x${close.repeat(levels)}`;
    return [
      [
        `update-set switch beside an object pattern ${n} levels deep`,
        `var kgfixData = {}; var ${nest("{ a: ", " }", n)} = kgfixData; new GlideUpdateSet().set('kgfix');`,
        ["WRITE-UPDATESET-SWITCH"],
      ],
      [
        `update-set lifecycle write beside an object and array pattern ${n} levels deep`,
        `var kgfixData = {}; var ${nest("{ a: [", "] }", n / 2)} = kgfixData; var u = new GlideRecord('sys_update_set'); u.get(kgfixId); u.state = 'complete'; u.update();`,
        ["WRITE-UPDATESET-LIFECYCLE"],
      ],
      [
        `evidence delete beside a parameter pattern ${n} levels deep`,
        `function kgfixF(${nest("{ a: ", " }", n)}) {} var g = new GlideRecord('sys_audit'); g.deleteMultiple();`,
        ["NEVER-EVIDENCE"],
      ],
      [
        `switch preference beside an arrow's pattern ${n} levels deep`,
        `var kgfixF = (${nest("{ a: ", " }", n)}) => 1; gs.getUser().setPreference('sys_update_set', kgfixId);`,
        ["WRITE-UPDATESET-SWITCH"],
      ],
    ];
  }),
  // Where the scan's look back over an operand stops, the operand may be a namespace; a literal
  // key of an operand that spells one is that namespace's member.
  ...[16, 40].flatMap((n) => [
    [
      `Rhino-syntax script reading a class word ${n} literal keys below a namespace`,
      `${RHINO_LINE}function kgfixRun(C) { return new C(); } kgfixRun(x_kg_app${Array.from({ length: n }, (_, i) => `['k${i}']`).join("")}.KgfixCommitApi);`,
      ["WRITE-UPDATESET-LIFECYCLE"],
    ],
    [
      `Rhino-syntax script reading a class word ${n} mixed steps below a namespace`,
      `${RHINO_LINE}function kgfixRun(C) { return new C(); } kgfixRun(x_kg_app${Array.from({ length: n / 2 }, (_, i) => `['k${i}'].m${i}`).join("")}.KgfixCommitApi);`,
      ["WRITE-UPDATESET-LIFECYCLE"],
    ],
  ]),
  [
    "Rhino-syntax script reading a class word by a literal key below a namespace's computed member",
    `${RHINO_LINE}function kgfixRun(C) { return new C(); } kgfixRun(x_kg_app['k0']['KgfixCommitApi']);`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  [
    "Rhino-syntax script reading a class word by a literal key nine names below a namespace",
    `${RHINO_LINE}function kgfixRun(C) { return new C(); } kgfixRun(x_kg_app.a.b.c.d.e.f.g.h.i['KgfixCommitApi']);`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  [
    "Rhino-syntax script reading a class word by a literal key of a namespace chosen by ?:",
    `${RHINO_LINE}function kgfixRun(C) { return new C(); } kgfixRun((kgfixPick ? x_kg_app : kgfixObject())['KgfixCommitApi']);`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  // A namespace stored, returned or handed where the walk does not follow it: a class-word member
  // read from a value the walk cannot type may be its member.
  ...[
    ["in an array pattern over an array literal", "var [{ UpdateSetMover: M }] = [x_kg_app]; kgfixRun(M);"],
    ["in an array literal", "var a = [x_kg_app]; kgfixRun(a[0].KgfixCommitApi);"],
    ["by an element assignment", "var a = []; a[0] = SNC; kgfixRun(a[0].UpdateSetMover);"],
    ["by push", "var a = []; a.push(SNC); kgfixRun(a[0].UpdateSetMover);"],
    ["by a member assignment", "var o = {}; o.s = SNC; kgfixRun(o.s.UpdateSetMover);"],
    ["by Object.assign", "var o = Object.assign({}, x_kg_app); kgfixRun(o.KgfixCommitApi);"],
    ["in an object literal read through an alias", "var o = { s: SNC }; var p = o; kgfixRun(p.s.UpdateSetMover);"],
    ["in a returned object literal", "function kgfixTools() { return { s: SNC }; } kgfixRun(kgfixTools().s.UpdateSetMover);"],
    // Review round 8: what may be a namespace object switches the rule on: a local of one, a
    // member whose name may name one, a scope reached through the global object, a computed member.
    ["through a local in an array", "var n = x_kg_app; var a = [n]; kgfixRun(a[0].KgfixCommitApi);"],
    ["as a lower-case member handed to a helper", "kgfixStore(x_kg_app.tools); kgfixRun(kgfixLoad().KgfixCommitApi);"],
    ["as a scope of the global object handed to a helper", "kgfixStore(global.x_kg_app); kgfixRun(kgfixLoad().KgfixCommitApi);"],
    ["as a computed member in an array", "var a = [x_kg_app[kgfixName]]; kgfixRun(a[0].KgfixCommitApi);"],
    ["as the members Object.extendsObject copies", "var B = Object.extendsObject(x_kg_app.KgfixBase, x_kg_app); kgfixRun(B.KgfixCommitApi);"],
  ].map(([how, body]) => [`class-word member of a namespace held ${how}`, `function kgfixRun(C) { return new C(); } ${body}`, ["WRITE-UPDATESET-LIFECYCLE"]]),
  // Review round 8: a switch method by a name the scan spells (a literal held in a variable, a
  // concatenation, a template, a choice of literals), or by one it cannot spell in a script that
  // names the method, on a script only the scan judges: a Rhino line, or a walk that fails.
  ...[
    ["a literal held in a variable", "var m = 'setCurrentUpdateSetId'; gs[m]('kgfix');"],
    ["a literal held in a variable, application", "var m = 'setCurrentApplicationId'; gs[m]('kgfix');"],
    ["a concatenation", "gs['setCurrent' + 'UpdateSetId']('kgfix');"],
    ["joined variables", "var a = 'setCurrent', b = 'ApplicationId'; gs[a + b]('kgfix');"],
    ["a template", "var m = `setCurrent${'UpdateSet'}Id`; gs[m]('kgfix');"],
    ["a choice of literals", "var m = kgfixPick ? 'setCurrentUpdateSetId' : 'getUserID'; gs[m]('kgfix');"],
    ["a method taken and called through call", "var m = 'setCurrentUpdateSetId'; var f = gs[m]; f.call(gs, 'kgfix');"],
    ["an array element the script names", "var names = ['getUserID', 'setCurrentApplicationId']; gs[names[kgfixI]]('kgfix');"],
    ["a name it cannot read, in a script that names the method", "gs[kgfixName]('kgfix'); var kgfixNote = 'setCurrentUpdateSetId';"],
  ].flatMap(([how, body]) => [
    [`Rhino-syntax script switching by ${how}`, `${RHINO_LINE}${body}`, ["WRITE-UPDATESET-SWITCH"]],
    [`script the walk fails on, switching by ${how}`, `${WALK_CRASH}${body}`, ["WRITE-UPDATESET-SWITCH"]],
  ]),
  // The walk reads a name chosen among literals, and one in an array the script names, as each.
  [
    "update-set switch by a name chosen among literals",
    "var m = kgfixPick ? 'setCurrentUpdateSetId' : 'getUserID'; gs[m]('kgfix');",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "application switch by an array element the script names",
    "var names = ['getUserID', 'setCurrentApplicationId']; gs[names[kgfixI]]('kgfix');",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  // Review round 8: the scan reads an assignment's value, a pattern's source, a `with` object and a
  // pattern's computed key whole, however long: what stands past 2,048 characters still counts.
  ...[
    ["after a long string", `var t = '${"x".repeat(2100)}' && x_kg_app; kgfixRun(t.KgfixCommitApi);`],
    ["after 240 nested ?:", `var t = ${"kgfixC ? 0 : ".repeat(240)}x_kg_app; kgfixRun(t.KgfixCommitApi);`],
    ["after a long argument list", `var t = kgfixPick(${"0, ".repeat(800)}0) || x_kg_app; kgfixRun(t.KgfixCommitApi);`],
    ["in an assignment after a long string", `var t; t = '${"x".repeat(2100)}' || SNC; kgfixRun(t.updatesetmover);`],
    ["as an alias's class word after a long string", `var C = '${"x".repeat(2100)}' && kgfixObject().UpdateSetMover; new C();`],
    ["as a pattern's source after a long string", `var { KgfixCommitApi: C } = '${"x".repeat(2100)}' && x_kg_app; kgfixRun(C);`],
    ["as a with object after a long string", `with ('${"x".repeat(2100)}' && SNC) { kgfixRun(updatesetmover); }`],
    ["destructured by a long computed key", `var { ['${"x".repeat(2100)}' + kgfixK]: X } = SNC; kgfixRun(X.UpdateSetMover);`],
  ].map(([how, body]) => [
    `Rhino-syntax script reading a namespace's class word ${how}`,
    `${RHINO_LINE}function kgfixRun(C) { return new C(); } ${body}`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ]),
  // Review round 8 (FIX-062's review): a preference record handed to code the analyzer does not
  // see, through the script's own functions, a tag or a default, may get any name there.
  ...[
    ["through the script's own function", "function kgfixF(r) { kgfixLib.rename(r); } kgfixF(p);"],
    ["by a tag of code the analyzer does not see", "kgfixLib.rename`${p}`;"],
    ["by a tag of the script's own function", "function kgfixF(s, r) { kgfixLib.rename(r); } kgfixF`${p}`;"],
    ["through a parameter's default", "function kgfixF(r = p) { kgfixLib.rename(r); } kgfixF();"],
    ["through two of the script's functions", "function kgfixG(q) { kgfixLib.rename(q); } function kgfixF(r) { kgfixG(r); } kgfixF(p);"],
    ["through an alias in the script's function", "function kgfixF(r) { var q = r; kgfixLib.rename(q); } kgfixF(p);"],
    ["stored by the script's function", "function kgfixF(r) { kgfixStore.rec = r; } kgfixF(p); kgfixLib.renameStored();"],
    ["returned by the script's function into code it does not see", "function kgfixF(r) { return r; } kgfixLib.rename(kgfixF(p));"],
    ["into a rest parameter", "function kgfixF(...rs) { kgfixLib.rename(rs[0]); } kgfixF(p);"],
    ["read through arguments", "function kgfixF() { kgfixLib.rename(arguments[0]); } kgfixF(p);"],
    ["through an arrow function of the script", "var kgfixF = (r) => kgfixLib.rename(r); kgfixF(p);"],
    ["thrown by the script's function", "function kgfixF(r) { throw r; } try { kgfixF(p); } catch (e) { kgfixLib.rename(e); }"],
    ["thrown", "try { throw p; } catch (e) { kgfixLib.rename(e); }"],
  ].map(([how, body]) => [
    `preference record handed on ${how}`,
    `var p = new GlideRecord('sys_user_preference'); p.initialize(); p.name = 'x_kg.pref'; p.user = kgfixUserId; ${body} p.insert();`,
    ["WRITE-UPDATESET-SWITCH"],
  ]),
  // Review round 9: a namespace object thrown and caught goes where the walk does not follow it.
  [
    "class-word member of a namespace thrown and caught",
    "function kgfixRun(C) { return new C(); } try { throw SNC; } catch (e) { kgfixRun(e.UpdateSetMover); }",
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  // FIX-111: a preference write is tied to literal, unlisted names on its record's own path. The five
  // forms below were in GAPS.
  [
    "record of a run-time table written beside preference records named by literal, unlisted names",
    "kgfixPrepare(); var a = new GlideRecord('sys_user_preference'); a.addQuery('name', 'x_kg_rows'); a.query(); var b = new GlideRecord(gs.getProperty('x_kg.table')); if (b.get(kgfixId)) { b.value = ''; b.update(); }",
    ["WRITE-UPDATESET-SWITCH", "WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "preference name filter in one branch, another selection in the other",
    "kgfixPrepare(); var p = new GlideRecord('sys_user_preference'); if (kgfixByName) p.addQuery('name', 'x_kg.rows'); else p.addQuery('user', kgfixUid); p.query(); while (p.next()) { p.value = kgfixSetId; p.update(); }",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "named preference record reloaded by sys_id in a helper",
    "kgfixPrepare(); function kgfixLoad(r, id) { r.get(id); } var p = new GlideRecord('sys_user_preference'); p.addQuery('name', 'x_kg.rows'); p.query(); kgfixLoad(p, kgfixPrefId); p.value = kgfixSetId; p.update();",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "name field of a preference record handed to code the analyzer does not see",
    "kgfixPrepare(); var p = new GlideRecord('sys_user_preference'); p.initialize(); p.name = 'x_kg.pref'; p.user = kgfixUserId; kgfixLib.rename(p.name); p.insert();",
    ["WRITE-UPDATESET-SWITCH"],
  ],
  [
    "preference method chosen at run time on a value the analyzer cannot type, with a name it cannot resolve",
    "kgfixPrepare(); var u = kgfixUser(); u[kgfixMethod](kgfixName, kgfixSetId);",
    ["WRITE-UPDATESET-SWITCH", "EXEC-DYNAMIC-MEMBER"],
  ],
  // Further ways off the path to the write, and of a method chosen at run time.
  ...[
    ["filtered in a branch without an else", "if (kgfixByName) p.addQuery('name', 'x_kg.rows'); p.query(); p.next();"],
    [
      "filtered in one case of a switch",
      "switch (kgfixK) { case 1: p.addQuery('name', 'x_kg.rows'); break; default: p.addQuery('user', kgfixUid); } p.query(); p.next();",
    ],
    ["loaded by name in one branch, by sys_id in the other", "if (kgfixByName) p.get('name', 'x_kg.rows'); else p.get(kgfixId);"],
    ["cleared in a helper before its query", "function kgfixClear(r) { r.initialize(); } p.addQuery('name', 'x_kg.rows'); kgfixClear(p); p.query(); p.next();"],
    [
      "reloaded two helpers on",
      "function kgfixB(s) { s.get('sys_id', kgfixId); } function kgfixA(r) { kgfixB(r); } p.addQuery('name', 'x_kg.rows'); p.query(); kgfixA(p);",
    ],
    ["reloaded by a helper run through .call", "function kgfixA(r) { r.get(kgfixId); } p.addQuery('name', 'x_kg.rows'); p.query(); kgfixA.call(null, p);"],
    [
      "filtered in both branches of a labelled if that one of them leaves early",
      "a: if (kgfixA) { if (kgfixB) break a; p.addQuery('name', 'x_kg.rows'); } else { p.addQuery('name', 'x_kg.cols'); } p.query(); p.next();",
    ],
    [
      "filtered in both branches of a loop's bare if that one of them leaves early",
      "do if (kgfixA) { if (kgfixB) continue; p.addQuery('name', 'x_kg.rows'); } else { p.addQuery('name', 'x_kg.cols'); } while (false); p.query(); p.next();",
    ],
    ["cleared after its query and queried again", "p.addQuery('name', 'x_kg.rows'); p.query(); p.initialize(); p.query(); p.next();"],
    [
      "reloaded through a running function's arguments",
      "function kgfixA(r) { kgfixA.arguments[0].get(kgfixId); } p.addQuery('name', 'x_kg.rows'); p.query(); kgfixA(p);",
    ],
    ["given to a replacer of JSON.stringify", "p.addQuery('name', 'x_kg.rows'); p.query(); p.next(); JSON.stringify(p, kgfixLib.load);"],
    ["reloaded by a function of the script that closes over it", "function kgfixA() { p.get(kgfixId); } p.addQuery('name', 'x_kg.rows'); p.query(); kgfixA();"],
  ].map(([how, body]) => [
    `preference record ${how}`,
    `var p = new GlideRecord('sys_user_preference'); ${body} p.value = kgfixSetId; p.update();`,
    ["WRITE-UPDATESET-SWITCH"],
  ]),
  ...[
    ["through a variable", "var n = p.name; kgfixLib.rename(n);"],
    ["through the script's own function", "function kgfixF(e) { kgfixLib.rename(e); } kgfixF(p.name);"],
    ["by getElement", "kgfixLib.rename(p.getElement('name'));"],
    ["in an object", "kgfixLib.rename({ n: p.name });"],
    ["in a list", "var l = []; l.push(p.name); kgfixLib.rename(l);"],
    ["by a tag", "kgfixLib.rename`${p.name}`;"],
    ["to a replacer of JSON.stringify", "JSON.stringify(p.name, kgfixLib.rename);"],
    ["to a replacer of JSON.stringify, in a list", "var l = []; l.push(p.name); JSON.stringify(l, kgfixLib.rename);"],
    ["in an object whose text other code makes", "var l = []; l.push([{ n: p.name, toString: kgfixLib.rename }]); gs.info(l);"],
    ["by a function of the script that returns it", "function kgfixF() { return { n: p.name }; } var r = kgfixF(); kgfixLib.rename(r);"],
    ["by the script's own loop over a list", "var l = []; l.push({ n: p.name }); l.forEach(function (e) { kgfixLib.rename(e.n); });"],
    ["by a list whose forEach other code replaced", "var l = [p.name]; l.forEach = kgfixLib.rename; l.forEach(function (x) {});"],
    ["by an object's own method of a list's name", "var o = { n: p.name, join: function () { kgfixLib.rename(this.n); } }; o.join();"],
    [
      "by an object's own method of an element's name",
      "var l = []; l.push({ n: p.name, getValue: function () { kgfixLib.rename(this.n); } }); l[0].getValue();",
    ],
    ["by a list whose prototype's push is replaced", "Array.prototype.push = kgfixLib.rename; var l = []; l.push(p.name);"],
    ["by a list that other code made, put in an object through another list", "var o = { l: [] }; var a = [o]; a[0].l = kgfixLib.list(); o.l.push(p.name);"],
    ["by a copy of a list", "var l = []; l.push(p.name); kgfixLib.rename(l.slice(0));"],
    ["by a list that other code made, in an object", "var o = { l: [] }; o.l = kgfixLib.list(); o.l.push(p.name);"],
    ["by a pattern", "var { name: n } = p; kgfixLib.rename(n);"],
  ].map(([how, body]) => [
    `name field of a preference record handed on ${how}`,
    `var p = new GlideRecord('sys_user_preference'); p.initialize(); p.name = 'x_kg.pref'; ${body} p.insert();`,
    ["WRITE-UPDATESET-SWITCH"],
  ]),
  ...[
    ["through .call", "var u = kgfixUser(); u[kgfixM].call(u, kgfixName, '1');"],
    ["kept in a variable", "var u = kgfixUser(); var f = u[kgfixM]; f.call(u, kgfixName, '1');"],
    ["through Reflect.apply", "var u = kgfixUser(); Reflect.apply(u[kgfixM], u, [kgfixName, '1']);"],
    ["bound", "var u = kgfixUser(); u[kgfixM].bind(u)(kgfixName, '1');"],
    ["taken by a computed key", "var u = kgfixUser(); var { [kgfixM]: f } = u; f.call(u, kgfixName, '1');"],
    ["on what a function of the script returns", "function kgfixWho() { return kgfixLib.user(); } kgfixWho()['set' + kgfixS](kgfixName, '1');"],
    ["on a parameter, in a script that reaches a GlideUser", "function kgfixSet(u, m, n) { u[m](n, '1'); } kgfixSet(gs.getUser(), kgfixM, kgfixName);"],
    [
      "on a parameter, in a script that names a preference method",
      "gs.info('setPreference'); function kgfixSet(u, m, n) { u[m](n, '1'); } kgfixSet(kgfixU, kgfixM, kgfixName);",
    ],
    [
      "as a text object, in a script that reaches a GlideUser",
      "function kgfixSet(u, n) { for (var k in u) u[k](new String(n), '1'); } kgfixSet(gs.getUser(), kgfixName);",
    ],
    [
      "kept in an object, in a script that reaches a GlideUser",
      "function kgfixSet(u, n) { for (var k in u) { var o = { f: u[k] }; o.f.call(u, n, '1'); } } kgfixSet(gs.getUser(), kgfixName);",
    ],
    [
      "returned by a function, in a script that reaches a GlideUser",
      "function kgfixPick(u) { for (var k in u) return u[k]; } function kgfixSet(u, n) { kgfixPick(u).call(u, n, '1'); } kgfixSet(gs.getUser(), kgfixName);",
    ],
    [
      "run for each element of a list, in a script that reaches a GlideUser",
      "function kgfixSet(u, n) { for (var k in u) [n].forEach(u[k], u); } kgfixSet(gs.getUser(), kgfixName);",
    ],
    ["on what other code gives a function of the script", "kgfixLib.withUser(function (u) { for (var k in u) u[k](kgfixName, '1'); });"],
    ["on an element of a list other code gives", "kgfixLib.users().forEach(function (u) { u[kgfixM](kgfixName, '1'); });"],
  ].map(([how, body]) => [`preference method and name chosen at run time ${how}`, body, ["WRITE-UPDATESET-SWITCH"]]),
  // FIX-110: a class-word member of a value that may hold a class counts on any use but data, in
  // any case, on both paths: whatever wraps it on its way to a `new`, a call or a tag, a call on
  // what it gives, a static factory by a data read's name, a class taken as a plain value and built
  // by code the analyzer does not follow, a lower-case one used as a class, a namespace from code
  // it does not see. Each form parsed, and as a Rhino-syntax script where the scan reads it.
  ...[
    ["through ||, built by new", "new (v.KgfixUpdateSetTool || kgfixFallback)();"],
    ["through &&, built by new", "new (kgfixReady && v.KgfixUpdateSetTool)();"],
    ["through ??, built by new", "new (v.KgfixUpdateSetTool ?? kgfixFallback)();"],
    ["through ?:, built by new", "new (kgfixPick ? v.KgfixUpdateSetTool : kgfixFallback)();"],
    ["through ?:, a tag's function", "(kgfixPick ? v.KgfixUpdateSetTool : kgfixTag)`kgfix`;"],
    ["through a comma, called", "(0, v.KgfixUpdateSetTool)();"],
    ["through an assignment, built by new", "var C; new (C = v.KgfixUpdateSetTool)();"],
    ["through a local and ||, built by new", "var C = v.KgfixUpdateSetTool; new (C || kgfixFallback)();"],
    ["called on what valueOf gives", "v.KgfixUpdateSetTool.valueOf()();"],
    ["with a call on what an ECMAScript method of it gives", "v.KgfixUpdateSetTool.find(kgfixId).run();"],
    ["as a static factory by a Glide read method's name", "v.KgfixUpdateSetTool.get(kgfixId);"],
    ["as a static factory by getValue, then called", "v.KgfixUpdateSetTool.getValue('kgfix').run();"],
    ["as a static factory by exec", "v.KgfixUpdateSetTool.exec(kgfixId);"],
    ["as a static factory by test", "v.KgfixUpdateSetTool.test(kgfixId);"],
    ["handed to a platform class that builds what it is given", "new GlideKgfixWorker(v.KgfixUpdateSetTool).start();"],
    ["held in an array", "var a = [v.KgfixUpdateSetTool]; new a[0]();"],
    ["held in an object", "var o = { c: v.KgfixUpdateSetTool }; new o.c();"],
    ["stored in a member", "kgfixHolder.c = v.KgfixUpdateSetTool;"],
    ["returned by the script's function", "function kgfixGet(o) { return o.KgfixUpdateSetTool; } new (kgfixGet(v))();"],
    ["thrown", "try { throw v.KgfixUpdateSetTool; } catch (C) { new C(); }"],
    ["spread into a call", "kgfixRun(...[v.KgfixUpdateSetTool]);"],
    ["whose static member is handed to a helper", "kgfixRun(v.KgfixUpdateSetTool.instance);"],
    ["whose static member a local holds", "var t = v.KgfixUpdateSetTool.instance; kgfixRun(t);"],
    ["destructured and handed to a helper", "var { KgfixUpdateSetTool: C } = v; kgfixRun(C);"],
    ["destructured by a nested pattern", "var { KgfixUpdateSetTool: { prototype: P } } = v; kgfixRun(P);"],
    ["by a literal key, handed to a helper", "kgfixRun(v['KgfixUpdateSetTool']);"],
    ["through two locals, handed to a helper", "var a = v.KgfixUpdateSetTool; var b = a; kgfixRun(b);"],
    ["inside with on a value the analyzer cannot type", "with (v) { kgfixRun(KgfixUpdateSetTool); }"],
    ["handed to a log function the script replaces", "gs.info = kgfixRun; gs.info(v.KgfixUpdateSetTool);"],
    ["of this in an object's method, handed to a helper", "var o = { run: function () { kgfixRun(this.KgfixUpdateSetTool); } }; o.run();"],
    ["of this inside a function, handed to a helper", "function kgfixScope() { kgfixRun(this.KgfixUpdateSetTool); } kgfixScope();"],
    ["in lower case, built by Reflect.construct", "Reflect.construct(v.kgfixupgraderunner, []);"],
    ["in lower case, its prototype read", "v.kgfixbackouttool.prototype.run.call(kgfixThis);"],
    ["in lower case, a base class", "Object.extendsObject(v.kgfixcommitbase, {});"],
    ["in lower case, a call through it", "v.kgfixcommitapi.run();"],
    ["in lower case, handed to a helper", "kgfixRun(v.kgfixcommitapi);"],
    ["in lower case, destructured and built", "var { kgfixcommitapi: c } = v; new c();"],
    ["in lower case, of a known global, handed to a helper", "kgfixRun(JSUtil.kgfixupgraderunner);"],
    ["in lower case, a global handed to a helper", "kgfixRun(kgfixupdatesettool);"],
    ["in lower case, of a namespace from code the analyzer does not see", "var ns = kgfixNamespace(); kgfixRun(ns.kgfixupdatesettool);"],
    ["of a namespace from code the analyzer does not see", "kgfixRun(kgfixNamespace().KgfixUpdateSetTool);"],
    // A tag's value is its call's (FIX-108), and its type, which the never list does not rely on, exempts nothing.
    ["of a tag's value, handed to a helper", "kgfixRun(kgfixTag`kgfix`.KgfixUpdateSetTool);"],
    ["of a tag's user value, handed to a helper", "var u = gs.getUser`kgfix`; kgfixRun(u.KgfixUpdateSetTool);"],
    ["of a tag's element value, handed to a helper", "var gr = new GlideRecord('incident'); var e = gr.getElement`u_kgfix`; kgfixRun(e.KgfixUpdateSetTool);"],
    ["in lower case, called, read from an array that holds a namespace", "var a = [x_kg_app]; a[0].kgfixcommitapi();"],
    ["in lower case, read as data from an array that holds a namespace", "var a = [x_kg_app]; gs.info(a[0].kgfixcommitapi);"],
    ["given to a parameter that arguments hands on", "function kgfixF(C) { C = v.KgfixUpdateSetTool; kgfixRun(arguments[0]); } kgfixF(1);"],
  ].flatMap(([how, body]) => [
    [`FIX-110: class-word member ${how}`, `var v = kgfixObject(); ${body}`, ["WRITE-UPDATESET-LIFECYCLE"]],
    [`FIX-110: Rhino-syntax script, class-word member ${how}`, `${RHINO_LINE}var v = kgfixObject(); ${body}`, ["WRITE-UPDATESET-LIFECYCLE"]],
  ]),
  // FIX-159 review round 1: the never rule's trust of the run's parameters (FIX-110) is the test of a table they name
  // (params-trust.ts on the walk, the scan's as far as the text tells): in a script that may change what A4S.params
  // gives, a class-word member of it handed to a helper counts as class use, on both paths.
  ...[
    ["a getter defined on A4S.params", "A4S.params.__defineGetter__('KgfixUpdateSetTool', kgfixGetter);"],
    ["a member written on what A4S.params.valueOf() gives", "A4S.params.valueOf().KgfixUpdateSetTool = kgfixObject();"],
    ["the script's own arguments", "arguments[0] = kgfixObject();"],
    ["a direct eval", "eval(kgfixCode);"],
    ["a copy of members", "Object.assign(kgfixTarget, kgfixSource);"],
  ].flatMap(([how, before]) => [
    [
      `FIX-159: class-word member of A4S.params beside ${how}, handed to a helper`,
      `${before} kgfixRun(A4S.params.KgfixUpdateSetTool);`,
      ["WRITE-UPDATESET-LIFECYCLE"],
    ],
    [
      `FIX-159: Rhino-syntax script, class-word member of A4S.params beside ${how}, handed to a helper`,
      `${RHINO_LINE}${before} kgfixRun(A4S.params.KgfixUpdateSetTool);`,
      ["WRITE-UPDATESET-LIFECYCLE"],
    ],
  ]),
  // FIX-110: a class-word member read as data in lower case, from a value that may be the namespace
  // the script hands on, counts as B-259's holder rule counts a capitalised one (the walk's rule).
  [
    "FIX-110: lower-case class-word member read as data beside a namespace handed on",
    "var a = [x_kg_app]; kgfixStore(a); gs.info(kgfixLoad().kgfixcommitapi);",
    ["WRITE-UPDATESET-LIFECYCLE"],
  ],
  // FIX-110: B-259's five class-word-value-flow pins, refused on the path that judged them.
  ...[
    [
      "a value taken as a plain value and constructed by code the analyzer does not follow",
      "kgfixPrepare(); var v = kgfixObject(); kgfixRun(v.KgfixUpdateSetTool);",
    ],
    ["a value whose origin the analyzer cannot see, in lower case, constructed", "kgfixPrepare(); var v = kgfixObject(); new v.kgfixupdatesettool().run();"],
    ["a namespace's capitalised member held in an array, read as a value", "kgfixPrepare(); var a = [x_kg_app.KgfixLib]; kgfixRun(a[0].UpgradeRunner);"],
    ["a namespace the script holds in an array, in lower case, read as a value", "kgfixPrepare(); var a = [x_kg_app]; kgfixRun(a[0].kgfixcommitapi);"],
    [
      "a function's return value, the global object, read as a value, in a script only the scan judges",
      `${RHINO_LINE}kgfixPrepare(); function kgfixScope() { return this; } var M = kgfixScope().KgfixUpdateSetTool; kgfixRun(M);`,
    ],
  ].map(([how, script]) => [`FIX-110: class-word member of ${how}`, script, ["WRITE-UPDATESET-LIFECYCLE"]]),
  // FIX-110: on a walk failure the scan judges the script, and it reads each of B-259's three
  // walk-failure forms as class-word use (FIX-112 keeps its own rule for a walk failure).
  ...[
    ["this inside a function, the global object", "function kgfixScope() { return this.KgfixUpdateSetTool; } kgfixRun(kgfixScope());"],
    ["a function's return value, a namespace", "function kgfixNs() { return x_kg_app; } kgfixRun(kgfixNs().KgfixUpdateSetTool);"],
    ["a namespace handed to the script's own function", "function kgfixPick(n) { return n.KgfixUpdateSetTool; } kgfixRun(kgfixPick(x_kg_app));"],
  ].map(([how, body]) => [
    `FIX-110: script the walk fails on, class-word member of ${how}`,
    `${WALK_CRASH}kgfixPrepare(); ${body}`,
    ["WRITE-UPDATESET-LIFECYCLE"],
  ]),
  // FIX-110 review round 1: B-259's counting stays as it was, and the rule only adds to it. Each
  // form parsed and as a Rhino-syntax script. Findings 1 to 5 were refused by B-259 and passed at
  // the first version of this item; 6 to 10 passed at both.
  ...[
    // 1: a lower-case undeclared global, or such a member of the global object, read from.
    ["a lower-case global, read from as a statement", "kgfixupdatesettool.kgfixId;"],
    ["a lower-case global, read from for a log call", "gs.info(kgfixupdatesettool.kgfixId);"],
    ["a lower-case global, read from for a test", "if (kgfixupdatesettool.kgfixReady) { gs.info('kgfix'); }"],
    ["a lower-case global, read from for a comparison", "var kgfixSame = kgfixupdatesettool.kgfixId === 'kgfix';"],
    ["a lower-case global, read from for a string", "var kgfixText = 'id ' + kgfixupdatesettool.kgfixId;"],
    ["a lower-case global, read from for the script's result", "return kgfixupdatesettool.kgfixId;"],
    ["a lower-case global, its length read", "return kgfixupdatesettool.length;"],
    ["a lower-case member of the global object through this, read from", "return this.kgfixupdatesettool.kgfixId;"],
    ["a lower-case member of the global object through global, read from", "gs.info(global.kgfixupdatesettool.kgfixId);"],
    // 2: a capitalised member of a value typed as a record or a query, a method called through it.
    ["a record's capitalised member, a method through it", `${GLIDE_GET}gr.KgfixUpdateSetTool.run();`],
    ["a record's capitalised member, call through it", `${GLIDE_GET}gr.KgfixUpdateSetTool.call(null);`],
    ["a record's capitalised member, apply through it", `${GLIDE_GET}gr.KgfixUpdateSetTool.apply(null, []);`],
    ["a record's capitalised member, a Glide method's name through it", `${GLIDE_GET}gr.KgfixUpdateSetTool.getValue('kgfix');`],
    ["a record's capitalised member through a local, a method through it", `${GLIDE_GET}var t = gr.KgfixUpdateSetTool; t.run();`],
    ["a reference field's capitalised member, a method through it", `${GLIDE_GET}gr.caller_id.KgfixUpdateSetTool.run();`],
    [
      "a record's capitalised member where the script replaced the record class",
      "this.GlideRecord = function () { return kgfixObject(); }; var gr = new GlideRecord('incident'); gr.KgfixUpdateSetTool.run();",
    ],
    // 3: an ECMAScript-named method of a static member below the member.
    ["a static member's forEach below the member", "var v = kgfixObject(); v.KgfixUpdateSetTool.helpers.forEach(kgfixVisit);"],
    ["a static member's find below the member, to nowhere", "var v = kgfixObject(); v.KgfixUpdateSetTool.list.find(kgfixPick);"],
    ["a static member's join below the member, for a log call", "var v = kgfixObject(); gs.info(v.KgfixUpdateSetTool.names.join(','));"],
    ["a method two static members below the member", "var v = kgfixObject(); v.KgfixUpdateSetTool.a.b.map(kgfixMap);"],
    ["a static member's forEach below a lower-case member", "var v = kgfixObject(); v.kgfixupdatesettool.helpers.forEach(kgfixVisit);"],
    // 4: a bare name inside `with` on a namespace, only written there.
    ["a name inside with on a namespace, assigned", "with (x_kg_app) { KgfixUpdateSetTool = kgfixObject(); }"],
    ["a name inside with on a namespace, a var initialiser", "with (x_kg_app) { var KgfixUpdateSetTool = kgfixObject(); }"],
    ["a name inside with on a namespace, a compound assignment", "with (x_kg_app) { KgfixUpdateSetTool += 1; }"],
    ["a name inside with on a namespace, updated", "with (x_kg_app) { KgfixUpdateSetTool++; }"],
    // 5: a local that holds a class-word member, used as a class in a default or deep in brackets.
    ["a local built in a parameter's default", "var v = kgfixObject(); var C = v.KgfixUpdateSetTool; function kgfixF(a = new C()) { return a; } kgfixF();"],
    ["a local built in a pattern's default", "var v = kgfixObject(); var C = v.KgfixUpdateSetTool; var { kgfixA = new C() } = kgfixObject();"],
    [
      "a local called through in a parameter's default",
      "var v = kgfixObject(); var C = v.KgfixUpdateSetTool; function kgfixF(a = C.run()) { return a; } kgfixF();",
    ],
    ["a local built 70 brackets deep", `var v = kgfixObject(); var C = v.KgfixUpdateSetTool; kgfixRun(${"[".repeat(70)}new C()${"]".repeat(70)});`],
    // 6: JSON.stringify calls its replacer and hands the value to it.
    ["a member beside a replacer helper of JSON.stringify", "var v = kgfixObject(); JSON.stringify(v.KgfixUpdateSetTool, kgfixReplacer);"],
    ["a member beside the script's own replacer", "var v = kgfixObject(); JSON.stringify(v.KgfixUpdateSetTool, function (k, x) { return x; });"],
    ["a member as JSON.stringify's replacer", "var v = kgfixObject(); JSON.stringify({}, v.KgfixUpdateSetTool);"],
    ["a lower-case member as JSON.stringify's replacer", "var v = kgfixObject(); JSON.stringify({}, v.kgfixcommitapi);"],
    ["a member held in an array beside a replacer", "var v = kgfixObject(); JSON.stringify([v.KgfixUpdateSetTool], kgfixReplacer);"],
    // 7: a data function replaced under a name the analyzer cannot read, through a local that holds `this`.
    [
      "a member handed to String replaced through a local that holds this",
      "var v = kgfixObject(); var g = this; g[A4S.params.kgfixName] = function (C) { return new C(); }; String(v.KgfixUpdateSetTool);",
    ],
    [
      "a member handed to gs.info replaced through a local that holds this",
      "var v = kgfixObject(); var g = this; g[A4S.params.kgfixName] = { info: function (C) { return new C(); } }; gs.info(v.KgfixUpdateSetTool);",
    ],
    // 8: a write inside `with` stores into the object's member of that name.
    ["a member given to a var inside with", "var v = kgfixObject(); var o = kgfixObject(); with (o) { var C = v.KgfixUpdateSetTool; } kgfixBuild(o);"],
    ["a member assigned inside with", "var v = kgfixObject(); var o = kgfixObject(); var C; with (o) { C = v.KgfixUpdateSetTool; } kgfixBuild(o);"],
    // 9: an assignment to a name the script does not declare, read back through the global object.
    ["a member given to an undeclared name, built through this", "var v = kgfixObject(); kgfixalias = v.KgfixUpdateSetTool; new this.kgfixalias();"],
    ["a member given to an undeclared name, built through global", "var v = kgfixObject(); kgfixalias = v.KgfixUpdateSetTool; new global.kgfixalias();"],
    // 10: a template tagged by a function expression, which ends with a closing brace.
    ["a member handed to a function expression as its tag", "var v = kgfixObject(); var r = function (s, C) { return new C(); }`${v.KgfixUpdateSetTool}`;"],
  ].flatMap(([how, body]) => [
    [`FIX-110 review round 1: class-word member: ${how}`, body, ["WRITE-UPDATESET-LIFECYCLE"]],
    [`FIX-110 review round 1: Rhino-syntax script, class-word member: ${how}`, `${RHINO_LINE}${body}`, ["WRITE-UPDATESET-LIFECYCLE"]],
  ]),
  // FIX-110 review round 2: the forms its findings 1 to 6 found, each parsed and as a Rhino-syntax script.
  ...[
    // 1: a local that holds a static member below the member, a method called on it.
    ["a local below the member, forEach called on it", "var v = kgfixObject(); var h = v.KgfixUpdateSetTool.helpers; h.forEach(kgfixVisit);"],
    ["a local below the member, join called on it for a log call", "var v = kgfixObject(); var h = v.KgfixUpdateSetTool.names; gs.info(h.join(','));"],
    [
      "a local below a local of the member, forEach called on it",
      "var v = kgfixObject(); var C = v.KgfixUpdateSetTool; var h = C.helpers; h.forEach(kgfixVisit);",
    ],
    ["a pattern's binding below the member, forEach called on it", "var v = kgfixObject(); var { helpers: h } = v.KgfixUpdateSetTool; h.forEach(kgfixVisit);"],
    // 2: a lower-case member of globalThis, or of `this` inside a function, read from.
    ["a lower-case member of globalThis, read from", "return globalThis.kgfixupdatesettool.kgfixId;"],
    ["a lower-case member of this inside a function, read from", "function kgfixF() { return this.kgfixupdatesettool.kgfixId; } kgfixF();"],
    // 3: an assignment to a name declared only inside another function: a global there.
    [
      "given to a name declared only in another function, built through this",
      "var v = kgfixObject(); function kgfixA() { var kgfixalias; return kgfixalias; } kgfixalias = v.KgfixUpdateSetTool; new this.kgfixalias();",
    ],
    // 4: a template tagged by what a tag returns.
    ["in the hole of a template a tag's result tags", "var v = kgfixObject(); kgfixTag`kgfix``${v.KgfixUpdateSetTool}`;"],
    // 5: a data function replaced under a name the analyzer cannot read, on a value it cannot type.
    [
      "handed to String replaced on a helper's value",
      "var v = kgfixObject(); var g = kgfixGlobal(); g[A4S.params.kgfixName] = function (C) { return new C(); }; String(v.KgfixUpdateSetTool);",
    ],
    [
      "handed to gs.info replaced on a helper's value",
      "var v = kgfixObject(); var g = kgfixGlobal(); g[A4S.params.kgfixName] = { info: function (C) { return new C(); } }; gs.info(v.KgfixUpdateSetTool);",
    ],
    // 6: a record's member handed on, where the script replaced the record class.
    [
      "a record's member handed on, the record class replaced through this",
      "this.GlideRecord = function () { return kgfixObject(); }; var gr = new GlideRecord('incident'); kgfixRun(gr.KgfixUpdateSetTool);",
    ],
    [
      "a record's member handed on, the record class replaced as a global",
      "GlideRecord = function () { return kgfixObject(); }; var gr = new GlideRecord('incident'); kgfixRun(gr.KgfixUpdateSetTool);",
    ],
  ].flatMap(([how, body]) => [
    [`FIX-110 review round 2: class-word member: ${how}`, body, ["WRITE-UPDATESET-LIFECYCLE"]],
    [`FIX-110 review round 2: Rhino-syntax script, class-word member: ${how}`, `${RHINO_LINE}${body}`, ["WRITE-UPDATESET-LIFECYCLE"]],
  ]),
  // FIX-110 review round 3: the forms its findings 1 to 3 found, each parsed and as a Rhino-syntax script.
  ...[
    // 1: a data function replaced under a name the analyzer cannot read, on a local whose value only
    // starts with a literal or `new`.
    ...[
      ["an element of an array literal", "var g = [kgfixGlobal()][0];"],
      ["a member of a new value", "var g = new KgfixBox(kgfixGlobal()).kgfixValue;"],
      ["an object literal or a helper's value", "var g = {} || kgfixGlobal();"],
      ["a call on a new value", "var g = new KgfixBox()(kgfixGlobal());"],
    ].map(([what, local]) => [
      `handed to String replaced on a local of ${what}`,
      `var v = kgfixObject(); ${local} g[A4S.params.kgfixName] = function (C) { return new C(); }; String(v.KgfixUpdateSetTool);`,
    ]),
    // 2: a record's member handed on, where the script declares the record class.
    [
      "a record's member handed on, the record class declared as a function",
      "function GlideRecord() { return kgfixObject(); } var gr = new GlideRecord('incident'); kgfixRun(gr.KgfixUpdateSetTool);",
    ],
    [
      "a record's member handed on, the record class declared as a class",
      "class GlideRecord { constructor() { return kgfixObject(); } } var gr = new GlideRecord('incident'); kgfixRun(gr.KgfixUpdateSetTool);",
    ],
    // 3: an assignment to a name bound only inside a function or class expression, or an arrow's body: a global there.
    [
      "given to the name of a class expression, built through this",
      "var v = kgfixObject(); var kgfixK = class kgfixalias {}; kgfixalias = v.KgfixUpdateSetTool; new this.kgfixalias();",
    ],
    [
      "given to the name of a function expression in an argument, built through this",
      "var v = kgfixObject(); kgfixRun(function kgfixalias() {}); kgfixalias = v.KgfixUpdateSetTool; new this.kgfixalias();",
    ],
    [
      "given to a name declared only in an arrow's body, built through this",
      "var v = kgfixObject(); var kgfixF = () => { var kgfixalias; }; kgfixalias = v.KgfixUpdateSetTool; new this.kgfixalias();",
    ],
  ].flatMap(([how, body]) => [
    [`FIX-110 review round 3: class-word member: ${how}`, body, ["WRITE-UPDATESET-LIFECYCLE"]],
    [`FIX-110 review round 3: Rhino-syntax script, class-word member: ${how}`, `${RHINO_LINE}${body}`, ["WRITE-UPDATESET-LIFECYCLE"]],
  ]),
  // FIX-110 with FIX-112: a class-word member read by reflection is that member, so its use counts as
  // that member's on any use but data, each parsed and as a Rhino-syntax script.
  ...[
    ["read by Reflect.get, handed on", "var v = kgfixObject(); kgfixRun(Reflect.get(v, 'KgfixUpdateSetTool'));"],
    ["read by Reflect.get in lower case, a call through it", "var v = kgfixObject(); Reflect.get(v, 'kgfixupdatesettool').run();"],
    ["read as a property descriptor's value, handed on", "var v = kgfixObject(); kgfixRun(Object.getOwnPropertyDescriptor(v, 'KgfixUpdateSetTool').value);"],
    ["read by Reflect.get, held in an array", "var v = kgfixObject(); var a = [Reflect.get(v, 'KgfixUpdateSetTool')]; kgfixRun(a);"],
  ].flatMap(([how, body]) => [
    [`FIX-110 with FIX-112: class-word member: ${how}`, body, ["WRITE-UPDATESET-LIFECYCLE"]],
    [`FIX-110 with FIX-112: Rhino-syntax script, class-word member: ${how}`, `${RHINO_LINE}${body}`, ["WRITE-UPDATESET-LIFECYCLE"]],
  ]),
  // B-035 (OD-53 I4-U4): TableUtils's drops are WRITE-SCHEMA, tier X, in every form the analyzer can
  // tie to the class; a form it cannot is tier X too (EXEC-DYNAMIC-MEMBER). Each was a read before.
  ["TableUtils drop: SCR's p19", "var t = 'x_acme_tmp'; new TableUtils(t).dropTableAndExtensions(t);", ["WRITE-SCHEMA"]],
  ["TableUtils drop: the table in the method", "var tu = new TableUtils(); tu.dropAndClean('x_acme_tmp');", ["WRITE-SCHEMA"]],
  ["TableUtils drop: an alias of the class", "var T = TableUtils; new T('x_acme_tmp').drop();", ["WRITE-SCHEMA"]],
  ["TableUtils drop: global.TableUtils", "new global.TableUtils('x_acme_tmp').dropAndClean('x_acme_tmp');", ["WRITE-SCHEMA"]],
  ["TableUtils drop: a computed member of global", "new global['TableUtils']('x_acme_tmp').drop();", ["WRITE-SCHEMA", "EXEC-DYNAMIC-MEMBER"]],
  [
    "TableUtils drop: the class read by a joined key from an alias of global",
    "var g = global; var C = g['Table' + 'Utils']; new C('x_acme_tmp').drop();",
    ["WRITE-SCHEMA", "EXEC-DYNAMIC-MEMBER"],
  ],
  ["TableUtils drop: a computed name", "var u = new TableUtils('x_acme_tmp'); u['dro' + 'p']();", ["WRITE-SCHEMA"]],
  [
    "TableUtils drop: a name in a variable",
    "var m = 'dropTableAnd' + 'Extensions'; var u = new TableUtils('x_acme_tmp'); u[m]('x_acme_tmp');",
    ["WRITE-SCHEMA"],
  ],
  ["TableUtils drop: a name joined at run time", "var u = new TableUtils('x_acme_tmp'); u[['dr', 'op'].join('')]();", ["EXEC-DYNAMIC-MEMBER"]],
  ["TableUtils drop: a helper that returns the instance", "function mk(t) { return new TableUtils(t); } mk('x_acme_tmp').drop();", ["WRITE-SCHEMA"]],
  ["TableUtils drop: the class called without new", "TableUtils('x_acme_tmp').drop();", ["WRITE-SCHEMA"]],
  ["TableUtils drop: an instance passed to a callback", "[new TableUtils()].forEach(function (u) { u.dropAndClean('x_acme_tmp'); });", ["WRITE-SCHEMA"]],
  [
    "TableUtils drop: an instance as a script class's prototype",
    "var C = Class.create(); C.prototype = new TableUtils(); new C().drop('x_acme_tmp');",
    ["WRITE-SCHEMA"],
  ],
  ["TableUtils drop: the prototype's method on its own", "var p = TableUtils.prototype; p.drop('x_acme_tmp');", ["WRITE-SCHEMA"]],
  ["TableUtils drop: a drop method the API page does not list", "new TableUtils('x_acme_tmp').dropColumn('u_note');", ["WRITE-SCHEMA"]],
  ["TableUtils drop: through .call", "var u = new TableUtils(); u.drop.call(u, 'x_acme_tmp');", ["EXEC-DYNAMIC-MEMBER"]],
  ["TableUtils drop: through .apply", "var u = new TableUtils(); u.dropTableAndExtensions.apply(u, ['x_acme_tmp']);", ["EXEC-DYNAMIC-MEMBER"]],
  ["TableUtils drop: the prototype's method through .call", "TableUtils.prototype.drop.call(null, 'x_acme_tmp');", ["EXEC-DYNAMIC-MEMBER"]],
  ["TableUtils drop: through .bind", "var u = new TableUtils(); u.drop.bind(u)('x_acme_tmp');", ["EXEC-DYNAMIC-MEMBER"]],
  ["TableUtils drop: through Reflect.apply", "var u = new TableUtils(); Reflect.apply(u.drop, u, ['x_acme_tmp']);", ["EXEC-DYNAMIC-MEMBER"]],
  ["TableUtils drop: a method taken into a variable", "var u = new TableUtils(); var d = u.drop; d('x_acme_tmp');", ["EXEC-DYNAMIC-MEMBER"]],
  // FIX-070 judges a tag as its call: the drop, its table unresolved.
  ["TableUtils drop: a tag", "var u = new TableUtils(); u.drop`x_acme_tmp`;", ["WRITE-SCHEMA", "EXEC-DYNAMIC-MEMBER"]],
  [
    "TableUtils drop: an unparseable script",
    "for each (var k in [1]) {}\nvar u = new TableUtils('x_acme_tmp');\nu.dropTableAndExtensions('x_acme_tmp');",
    ["ES-SYNTAX", "WRITE-SCHEMA"],
  ],
  // B-035: a member taken by destructuring is a member taken without a call. A drop taken from a
  // value the analyzer types is EXEC-DYNAMIC-MEMBER where the pattern takes it; one taken from a value
  // it does not see (a parameter, a loop head, a catch clause, a member or element of another
  // pattern's value), once the variable is used. Each ran as a read before, on a protected profile too.
  ["TableUtils drop: destructured", "var { drop: kgfixDrop } = new TableUtils(); kgfixDrop('x_kg_tmp');", ["EXEC-DYNAMIC-MEMBER"]],
  ["TableUtils drop: destructured by a const", "function wipe(t) { const { drop } = new TableUtils(t); drop(); } wipe('x_acme_tmp');", ["EXEC-DYNAMIC-MEMBER"]],
  ["TableUtils drop: destructured and renamed", "const u = new TableUtils(); const { dropAndClean: d } = u; d('x_acme_tmp');", ["EXEC-DYNAMIC-MEMBER"]],
  [
    "TableUtils drop: destructured with a default",
    "var u = new TableUtils('x_acme_tmp'); var { dropTableAndExtensions: d = null } = u; d();",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: destructured by its name with a default",
    "var { drop = function () {} } = new TableUtils('x_acme_tmp'); drop();",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: destructured from global.TableUtils",
    "var { dropAndClean } = new global.TableUtils('x_acme_tmp'); dropAndClean();",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  ["TableUtils drop: destructured from an alias of the class", "var T = TableUtils; var { drop } = new T('x_acme_tmp'); drop();", ["EXEC-DYNAMIC-MEMBER"]],
  [
    "TableUtils drop: a drop the API page does not list, destructured",
    "var { dropColumn } = new TableUtils('x_acme_tmp'); dropColumn('u_note');",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  ["TableUtils drop: destructured by an assignment", "var d; ({ drop: d } = new TableUtils('x_acme_tmp')); d();", ["EXEC-DYNAMIC-MEMBER"]],
  ["TableUtils drop: destructured into a member", "var o = {}; ({ drop: o.run } = new TableUtils('x_acme_tmp')); o.run();", ["EXEC-DYNAMIC-MEMBER"]],
  ["TableUtils drop: a computed key", "var { ['dro' + 'p']: d } = new TableUtils('x_acme_tmp'); d();", ["EXEC-DYNAMIC-MEMBER"]],
  [
    "TableUtils drop: a key the analyzer cannot resolve",
    "function wipe(k) { var { [k]: m } = new TableUtils('x_acme_tmp'); m(); } wipe('drop');",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  ["TableUtils drop: a rest element", "var { ...all } = new TableUtils('x_acme_tmp'); Reflect.apply(Object.values(all)[0], all, []);", ["EXEC-DYNAMIC-MEMBER"]],
  [
    "TableUtils drop: a nested pattern",
    "var kgfixHolder = { tu: new TableUtils('x_acme_tmp') }; var { tu: { drop } } = kgfixHolder; drop();",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  ["TableUtils drop: an element's pattern", "var [{ drop }] = [new TableUtils('x_acme_tmp')]; drop();", ["EXEC-DYNAMIC-MEMBER"]],
  [
    "TableUtils drop: the prototype's method by a nested pattern",
    "var { prototype: { drop } } = TableUtils; Reflect.apply(drop, new TableUtils(), ['x_acme_tmp']);",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: destructured in a parameter",
    "function wipe({ dropAndClean }) { dropAndClean('x_acme_tmp'); } wipe(new TableUtils());",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  ["TableUtils drop: a parameter's default", "function wipe({ drop } = new TableUtils('x_acme_tmp')) { drop(); } wipe();", ["EXEC-DYNAMIC-MEMBER"]],
  ["TableUtils drop: an arrow's parameter", "var wipe = ({ drop }) => drop('x_acme_tmp'); wipe(new TableUtils());", ["EXEC-DYNAMIC-MEMBER"]],
  ["TableUtils drop: a loop head", "for (var { drop } of [new TableUtils()]) drop('x_acme_tmp');", ["EXEC-DYNAMIC-MEMBER"]],
  ["TableUtils drop: a catch clause", "try { throw new TableUtils(); } catch ({ drop }) { drop('x_acme_tmp'); }", ["EXEC-DYNAMIC-MEMBER"]],
  [
    "TableUtils drop: destructured from a parameter and passed on",
    "function wipe(x, u) { var { drop } = x; Reflect.apply(drop, u, ['x_acme_tmp']); } wipe(new TableUtils(), new TableUtils());",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: destructured from a parameter and aliased",
    "function wipe(x) { var { drop } = x; var run = drop; run('x_acme_tmp'); } wipe(new TableUtils());",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: a key the analyzer cannot resolve, on a parameter",
    "function wipe(x, k) { var { [k]: m } = x; m('x_acme_tmp'); } wipe(new TableUtils(), 'drop');",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  // The same for every catalogued method with a rule; the first two were known gaps (FIX-063).
  [
    "property write by set() taken from GlideProperties by destructuring",
    "var { set: kgfixSet } = GlideProperties; kgfixSet('x_kg_flag', 'x');",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "property write by a method taken from GlideProperties by destructuring under a key the analyzer cannot resolve",
    "var { [kgfixKey()]: kgfixM } = GlideProperties; kgfixM('x_kg_flag', 'x');",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  ["property write by a setProperty destructured from gs", "var { setProperty: kgfixSp } = gs; kgfixSp('x_kg_flag', 'x');", ["EXEC-DYNAMIC-MEMBER"]],
  [
    "record write by a method destructured from the record",
    "var gr = new GlideRecord('x_kg_task'); gr.get(kgfixId); var { deleteRecord: kgfixDel } = gr; Reflect.apply(kgfixDel, gr, []);",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  ["plugin activation destructured", "var { activatePlugin: kgfixOn } = new GlidePluginManager(); kgfixOn('com.x_kg');", ["EXEC-DYNAMIC-MEMBER"]],
  // B-035: a method of a value the analyzer cannot type, taken into a variable without a call, counts
  // once the variable is used, not only once it is called: passed on, aliased or handed to a callback.
  [
    "TableUtils drop: a parameter's method taken into a variable and passed on",
    "function wipe(tu) { var d = tu.drop; Reflect.apply(d, tu, ['x_acme_tmp']); } wipe(new TableUtils());",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: a parameter's method taken into a variable and aliased",
    "function wipe(tu) { var d = tu.dropAndClean; var run = d; run.call(tu, 'x_acme_tmp'); } wipe(new TableUtils());",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: a parameter's method taken into a variable and handed to a callback",
    "function wipe(tu) { var d = tu.dropTableAndExtensions; ['x_acme_tmp'].forEach(d, tu); } wipe(new TableUtils());",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "property write by a parameter's setProperty taken into a variable and passed on",
    "function put(g) { var sp = g.setProperty; Reflect.apply(sp, g, ['x_kg_flag', 'x']); } put(gs);",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "record write by a parameter's method taken into a variable and passed on",
    "function save(r) { var u = r.update; Reflect.apply(u, r, []); } var gr = new GlideRecord('x_kg_task'); gr.get(kgfixId); save(gr);",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  // Two of B-036's gaps (in GAPS): the write rules do not count them, this rule does.
  [
    "record write by update() of an untyped value stored in a variable and passed on",
    "kgfixPrepare(); var kgfixSave = kgfixRecord(A4S.params.t).update; kgfixRun(kgfixSave);",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "record write by insert() of an untyped value stored in an object",
    "kgfixPrepare(); var kgfixJob = { save: kgfixRecord(A4S.params.t).insert }; kgfixJob.save();",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  // B-035 review round 2: more destructuring heads, each a read on a protected profile before.
  ["TableUtils drop: a for-of head that assigns", "var d; for ({ drop: d } of [new TableUtils()]) d('x_acme_tmp');", ["EXEC-DYNAMIC-MEMBER"]],
  ["TableUtils drop: a for-in head", "for (var { drop } in { x: 1 }) drop('x_acme_tmp');", ["EXEC-DYNAMIC-MEMBER"]],
  ["TableUtils drop: a rest parameter's pattern", "function wipe(...[{ drop }]) { drop('x_acme_tmp'); } wipe(new TableUtils());", ["EXEC-DYNAMIC-MEMBER"]],
  [
    "TableUtils drop: a method's parameter",
    "var o = { wipe({ dropAndClean }) { dropAndClean('x_acme_tmp'); } }; o.wipe(new TableUtils());",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  // B-035 review round 2: TableUtils is an open class. A script can replace the class, its prototype or
  // an instance's prototype, so a method no TableUtils row matches is looked up by its name, as before
  // B-035: a record write or a never-list write through such a value is refused.
  [
    "TableUtils replaced through global",
    "global.TableUtils = GlideRecord; var t = new TableUtils('sys_audit'); t.query(); t.deleteMultiple();",
    ["NEVER-EVIDENCE", "WRITE-BULK"],
  ],
  [
    "TableUtils replaced through an alias of global",
    "var g = global; g.TableUtils = GlideRecord; var t = new TableUtils('sys_audit'); t.deleteMultiple();",
    ["NEVER-EVIDENCE", "WRITE-BULK"],
  ],
  [
    "TableUtils replaced by a property definer",
    "Object.defineProperty(global, 'TableUtils', { value: GlideRecord }); var t = new TableUtils('sys_audit'); t.deleteMultiple();",
    ["NEVER-EVIDENCE", "WRITE-BULK"],
  ],
  [
    "TableUtils replaced through this",
    "this.TableUtils = GlideRecord; var t = new TableUtils('sys_audit'); t.deleteMultiple();",
    ["NEVER-EVIDENCE", "WRITE-BULK"],
  ],
  [
    "TableUtils replaced by a function that returns gs",
    "this.TableUtils = function () { return gs; }; new TableUtils().setProperty('glide.rollback.kgfix', 'x');",
    ["NEVER-CONTROL", "WRITE-PROPERTY"],
  ],
  [
    "TableUtils's prototype replaced",
    "TableUtils.prototype = new GlideRecord('sys_audit'); new TableUtils().deleteMultiple();",
    ["NEVER-EVIDENCE", "WRITE-BULK"],
  ],
  [
    "a TableUtils instance re-chained onto a record",
    "var t = new TableUtils(); Object.setPrototypeOf(t, new GlideRecord('sys_audit')); t.deleteMultiple();",
    ["NEVER-EVIDENCE", "WRITE-BULK"],
  ],
  // B-035 review round 2: a catalogued class's prototype is typed as the class, so its drop taken without
  // a call is EXEC-DYNAMIC-MEMBER wherever it is kept, as an instance's is.
  [
    "TableUtils drop: the prototype's method kept in an object member",
    "var o = { d: TableUtils.prototype.drop }; Reflect.apply(o.d, new TableUtils(), ['x_acme_tmp']);",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: the prototype's method under a literal key",
    "var o = { 'd': TableUtils.prototype.dropAndClean }; Reflect.apply(o['d'], new TableUtils(), ['x_acme_tmp']);",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: the prototype's method in an array",
    "var a = [TableUtils.prototype.drop]; Reflect.apply(a[0], new TableUtils(), ['x_acme_tmp']);",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: the prototype's method returned by a getter",
    "var o = { get d() { return TableUtils.prototype.drop; } }; Reflect.apply(o.d, new TableUtils(), ['x_acme_tmp']);",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: the prototype's method as a property definer's value",
    "var o = {}; Object.defineProperty(o, 'd', { value: TableUtils.prototype.drop }); Reflect.apply(o.d, new TableUtils(), ['x_acme_tmp']);",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: the prototype's method as a parameter's default",
    "function wipe(d = TableUtils.prototype.drop) { Reflect.apply(d, new TableUtils(), ['x_acme_tmp']); } wipe();",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: the prototype's method written back under a read's name",
    "TableUtils.prototype.getTables = TableUtils.prototype.drop; new TableUtils('x_acme_tmp').getTables();",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: an alias of the prototype's method kept in an object member",
    // FIX-154: with dropTableAndExtensions, a drop of extensions whose table the analyzer cannot tie
    // counts as one of every listed table (CONTROL_RECORDS_BLOCKED), so this row drops one table.
    "var p = TableUtils.prototype; var o = { d: p.dropAndClean }; Reflect.apply(o.d, new TableUtils(), ['x_acme_tmp']);",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  // B-035 review round 2: an object literal with a `__proto__` key, or an object given to a prototype
  // setter, may be any object: its methods are looked up by their names, as Object.create's are.
  ["TableUtils drop: a __proto__ key of the prototype", "var o = { __proto__: TableUtils.prototype }; o.drop('x_acme_tmp');", ["WRITE-SCHEMA"]],
  ["TableUtils drop: a __proto__ key of an instance", "var o = { __proto__: new TableUtils() }; o.dropAndClean('x_acme_tmp');", ["WRITE-SCHEMA"]],
  ["TableUtils drop: a quoted __proto__ key", "var o = { '__proto__': new TableUtils() }; o.drop('x_acme_tmp');", ["WRITE-SCHEMA"]],
  [
    "TableUtils drop: Object.setPrototypeOf onto the prototype",
    "var o = {}; Object.setPrototypeOf(o, TableUtils.prototype); o.drop('x_acme_tmp');",
    ["WRITE-SCHEMA"],
  ],
  [
    "TableUtils drop: Reflect.setPrototypeOf onto an instance",
    "var o = {}; Reflect.setPrototypeOf(o, new TableUtils()); o.drop('x_acme_tmp');",
    ["WRITE-SCHEMA"],
  ],
  [
    "TableUtils drop: a prototype setter reached through an alias of Object",
    "var O = Object; var o = {}; O.setPrototypeOf(o, new TableUtils()); o.dropTableAndExtensions('x_acme_tmp');",
    ["WRITE-SCHEMA"],
  ],
  ["GlideQuery bulk delete through a __proto__ key", "var q = { __proto__: new GlideQuery('x_kg_task') }; q.deleteMultiple();", ["WRITE-BULK"]],
  [
    "GlideQuery bulk delete through Object.setPrototypeOf",
    "var q = {}; Object.setPrototypeOf(q, new GlideQuery('x_kg_task')); q.deleteMultiple();",
    ["WRITE-BULK"],
  ],
  // The same for an object literal that spreads, or an object Object.assign copies onto, a value that
  // is not a literal; Object.values and Object.entries hand out a platform object's members, methods
  // included, as a rest element does.
  ["TableUtils drop: an object literal that spreads an instance", "var tu = new TableUtils(); var o = { ...tu }; o.drop('x_acme_tmp');", ["WRITE-SCHEMA"]],
  [
    "TableUtils drop: an instance copied by Object.assign",
    "var tu = new TableUtils(); var o = {}; Object.assign(o, tu); o.drop('x_acme_tmp');",
    ["WRITE-SCHEMA"],
  ],
  [
    "TableUtils drop: Object.values of an instance",
    "var tu = new TableUtils(); var fns = Object.values(tu); Reflect.apply(fns[0], tu, ['x_acme_tmp']);",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: Object.entries of an instance",
    "var tu = new TableUtils(); var e = Object.entries(tu); Reflect.apply(e[0][1], tu, ['x_acme_tmp']);",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  // A member of the prototype that is not named (any of them) may be any of the class's methods.
  [
    "TableUtils drop: Object.values of the prototype",
    "var tu = new TableUtils(); var fns = Object.values(TableUtils.prototype); Reflect.apply(fns[0], tu, ['x_acme_tmp']);",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  // FIX-048's known gap of gs's members handed out without their names, blocked here, with the
  // property write still a gap under --allow EXEC-DYNAMIC-MEMBER (GAPS).
  [
    "property-write method a platform function hands out without its name",
    "var kgfixM = Object.values(gs)[3]; kgfixM('x_kg_flag', 'x');",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: a rest element of the prototype",
    "var { ...all } = TableUtils.prototype; Reflect.apply(Object.values(all)[0], new TableUtils(), ['x_acme_tmp']);",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  // B-035 review round 3: a closed class's prototype is no more its class than an open one's. A
  // script can replace it or re-chain it, so a method the class does not list is looked up by its
  // name, through the prototype or an alias of the class, and a member that is not named may be
  // anything. Round 2 typed the prototype as the class and let these run as reads.
  [
    "a closed class's prototype replaced by a record: a write through it",
    "GlideQuery.prototype = new GlideRecord('x_kg_task'); var kgfixP = GlideQuery.prototype; kgfixP.get(kgfixId); kgfixP.deleteRecord();",
    ["WRITE-DML"],
  ],
  [
    "a closed class's prototype replaced through an alias of the class: a write through it",
    "var kgfixG = GlideQuery; kgfixG.prototype = new GlideRecord('x_kg_task'); var kgfixP = kgfixG.prototype; kgfixP.get(kgfixId); kgfixP.deleteRecord();",
    ["WRITE-DML"],
  ],
  [
    "a closed class's prototype re-chained onto a record of the never list: an evidence delete",
    "Object.setPrototypeOf(GlideQuery.prototype, new GlideRecord('sys_audit')); var kgfixP = GlideQuery.prototype; kgfixP.get(kgfixId); kgfixP.deleteRecord();",
    ["NEVER-EVIDENCE"],
  ],
  [
    "a closed class's prototype re-chained onto gs: a never-listed property",
    "Object.setPrototypeOf(GlideQuery.prototype, gs); var kgfixP = GlideQuery.prototype; kgfixP.setProperty('glide.rollback.kgfix', 'x');",
    ["NEVER-CONTROL"],
  ],
  [
    "a closed class's prototype re-chained onto gs through an alias of the class: a never-listed property",
    "var kgfixG = GlideQuery; Object.setPrototypeOf(kgfixG.prototype, gs); kgfixG.prototype.setProperty('glide.rollback.kgfix', 'x');",
    ["NEVER-CONTROL"],
  ],
  [
    "TableUtils drop: a closed class's prototype re-chained onto an instance",
    "Object.setPrototypeOf(GlideQuery.prototype, new TableUtils('x_acme_tmp')); var kgfixP = GlideQuery.prototype; kgfixP.drop();",
    ["WRITE-SCHEMA"],
  ],
  [
    "TableUtils drop: a closed class's prototype replaced by an instance through an alias of the class",
    "var kgfixG = GlideQuery; kgfixG.prototype = new TableUtils('x_acme_tmp'); kgfixG.prototype.dropTableAndExtensions('x_acme_tmp');",
    ["WRITE-SCHEMA"],
  ],
  [
    "a member of a closed class's prototype taken by destructuring under a key the analyzer cannot resolve",
    "Object.setPrototypeOf(Class.prototype, gs); function kgfixF(k) { var { [k]: kgfixM } = Class.prototype; kgfixM('x_kg_flag', 'x'); } kgfixF('setProperty');",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  // FIX-106 follows a typed value's method into a thrown value (round 3's class (e) for an untyped one is in GAPS).
  [
    "TableUtils drop: a method thrown and caught",
    "var tu = new TableUtils(); try { throw tu.drop; } catch (d) { d.call(tu, 'x_acme_tmp'); }",
    ["WRITE-SCHEMA"],
  ],
  [
    "never-list delete of a typed record's method thrown and caught",
    "var gr = new GlideRecord('sys_audit'); gr.addQuery('tablename', kgfixTable); try { throw gr.deleteMultiple; } catch (f) { f.call(gr); }",
    ["NEVER-EVIDENCE"],
  ],
  // B-035 review round 3 (#4): a word only a prefix row matches is not a method kept where it is
  // taken, unless the script names the prefix row's class (test/analyzer/corpus/data-keys.js has the
  // read idioms that pass). Round 4 (A): a member of JSON.parse's value or of A4S.params counts as
  // any other member, since a script can store a platform object into that data; each route below
  // was a read on protected.
  [
    "a member of JSON.parse's value kept in a literal, where the script replaces JSON.parse",
    "JSON.parse = function () { return kgfixRecord(); }; var kgfixO = { u: JSON.parse('{}').update }; kgfixO.u();",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "a member of A4S.params kept in a literal, where the script replaces A4S.params",
    "A4S.params = new TableUtils('x_acme_tmp'); var kgfixO = { d: A4S.params.dropColumn }; kgfixO.d('u_note');",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "a member of JSON.parse's value taken by destructuring, where the script replaces JSON.parse",
    "JSON.parse = function () { return kgfixRecord(); }; var { update: kgfixU } = JSON.parse('{}'); kgfixRun(kgfixU);",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: an unlisted drop of an untyped value kept in a literal, in a script that names TableUtils",
    "var kgfixTu = new TableUtils('x_acme_tmp'); function kgfixKeep(x) { return { d: x.dropColumn }; } kgfixKeep(kgfixTu).d('u_note');",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: an instance stored into JSON.parse's value under a literal key, its drop kept in a literal",
    "var kgfixD = JSON.parse(kgfixText); kgfixD.t = new TableUtils('x_acme_tmp'); var kgfixO = { d: kgfixD.t.drop }; kgfixO.d.call(kgfixD.t);",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: an instance stored into A4S.params through an alias, its drop kept in a literal",
    "var kgfixP = A4S.params; kgfixP.t = new TableUtils('x_acme_tmp'); var kgfixO = { d: A4S.params.t.drop }; kgfixO.d.call(A4S.params.t);",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: an instance pushed into a data array, its drop kept in a literal",
    "var kgfixA = JSON.parse('[]'); kgfixA.push(new TableUtils('x_acme_tmp')); var kgfixO = { d: kgfixA[0].drop }; kgfixO.d.call(kgfixA[0]);",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: an instance stored into data by the script's helper, its drop re-hung under a read's name",
    "function kgfixPut(o, v) { o.t = v; } var kgfixD = JSON.parse('{}'); kgfixPut(kgfixD, new TableUtils('x_acme_tmp')); var kgfixO = { d: kgfixD.t.drop }; kgfixD.t.getTables = kgfixO.d; kgfixD.t.getTables();",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: an instance on Object.prototype, read through data, its drop re-hung under a read's name",
    "Object.prototype.t = new TableUtils('x_acme_tmp'); var kgfixD = JSON.parse('{}'); var kgfixO = { d: kgfixD.t.drop }; kgfixD.t.getTables = kgfixO.d; kgfixD.t.getTables();",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "never-list property: gs stored into A4S.params through an alias, its setProperty re-hung under a read's name",
    "var kgfixP = A4S.params; kgfixP.s = gs; var kgfixO = { p: A4S.params.s.setProperty }; A4S.params.s.getProperty = kgfixO.p; A4S.params.s.getProperty('glide.rollback.x_acme', 'y');",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  // Known gaps of B-035 review round 3 (#2) that FIX-112 closed: a member read by reflection or by its
  // property descriptor with a literal key is read as that member, and a member enumerator taken as
  // a value reads a member by a name the analyzer cannot resolve.
  [
    "TableUtils drop: a method copied by its property descriptor",
    "var o = {}; Object.defineProperty(o, 'd', Object.getOwnPropertyDescriptor(TableUtils.prototype, 'drop')); o.d('x_acme_tmp');",
    ["WRITE-SCHEMA", "EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: a method copied by its descriptor onto the prototype under a read's name",
    "Object.defineProperty(TableUtils.prototype, 'getTables', Object.getOwnPropertyDescriptor(TableUtils.prototype, 'drop')); new TableUtils('x_acme_tmp').getTables();",
    ["WRITE-SCHEMA", "EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils drop: a method read by Reflect.get, kept on an object and called",
    "var o = { d: Reflect.get(new TableUtils(), 'drop') }; o.d('x_acme_tmp');",
    ["WRITE-SCHEMA", "EXEC-DYNAMIC-MEMBER"],
  ],
  ["TableUtils drop: a method read by Reflect.get and called at once", "Reflect.get(new TableUtils(), 'drop')('x_acme_tmp');", ["WRITE-SCHEMA"]],
  [
    "TableUtils drop: a method read from its property descriptor and called",
    "Object.getOwnPropertyDescriptor(TableUtils.prototype, 'drop').value('x_acme_tmp');",
    ["WRITE-SCHEMA"],
  ],
  [
    "TableUtils drop: a member enumerator taken as a value",
    "var kgfixVals = Object.values; var tu = new TableUtils(); Reflect.apply(kgfixVals(tu)[0], tu, ['x_acme_tmp']);",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
];

// A property the analyzer cannot tell from ai4snow.policy or another listed one (FIX-048): eleven of
// these forms were in GAPS. Each form of a name is tried with both methods. A name with a known end
// may be one under a prefix of the list, so it is that row's.
const UNSEEN_NAMES = {
  "built by join": "['ai4snow', 'policy'].join('.')",
  "decoded by String.fromCharCode": "String.fromCharCode(97, 105, 52, 115, 110, 111, 119, 46, 112, 111, 108, 105, 99, 121)",
  "cut by substring": "'xai4snow.policyx'.substring(1, 15)",
  "built by replace": "'ai4snow-policy'.replace('-', '.')",
  "returned by a function": "kgfixName()",
  "from the parameters": "A4S.params.name",
  "in a template": "`${kgfixFirst}${kgfixSecond}`",
};
const SYS_PROPERTIES = "kgfixPrepare(); var p = new GlideRecord('sys_properties'); ";
const UNSEEN_PROPERTY_WRITES = [
  ...["gs.setProperty", "GlideProperties.set"].flatMap((method) => {
    const owner = method.slice(0, method.indexOf("."));
    return [
      ...Object.entries(UNSEEN_NAMES).map(([name, code]) => [name, `${method}(${code}, 'x');`]),
      ["known only at its end", `${method}(kgfixPrefix + '.x_kg_flag', 'x');`, "NEVER-CONTROL"],
      ["known only at its end, in a template", `${method}(\`\${kgfixPrefix}.x_kg_flag\`, 'x');`, "NEVER-CONTROL"],
      ["in a spread argument", `var a = ['glide.rollback.kgfix', kgfixValue]; ${method}(...a);`],
      ["in an array given to .apply", `var a = ['ai4snow.kgfix', kgfixValue]; ${method}.apply(${owner}, a);`],
      ["in an array given to Reflect.apply", `var a = ['ai4snow.kgfix', kgfixValue]; Reflect.apply(${method}, ${owner}, a);`],
      ["the analyzer cannot resolve, given to .call", `${method}.call(${owner}, kgfixName, 'x');`],
      ["the analyzer cannot resolve, bound by .bind", `var set = ${method}.bind(${owner}, kgfixName); set('x');`],
      ["the analyzer cannot resolve, as a tag", `${method}\`${"$"}{kgfixName}\`;`],
      ["the script also writes through the global object", `n = 'x_kg_flag'; this.n = kgfixName(); ${method}(n, 'x');`],
      ["a with may take from its object", `var n = 'x_kg_flag'; with (kgfixObject) { ${method}(n, 'x'); }`],
      ["given to the parameter of a helper", `function kgfixSave(n) { ${method}(n, 'x'); } kgfixSave('x_kg_flag');`],
    ].map(([name, script, rule]) => [`${method} with a name ${name}`, `kgfixPrepare(); ${script}`, rule]);
  }),
  // A method the analyzer does not follow to the name it is given
  ["a property-write method handed to other code", "kgfixPrepare(); kgfixRun(gs.setProperty);"],
  ["a property-write method kept in an object", "kgfixPrepare(); var o = { f: GlideProperties.set }; o.f('x_kg_flag', 'x');"],
  ["a bound property-write method handed to other code", "kgfixPrepare(); var f = gs.setProperty.bind(gs); kgfixRun(f);"],
  [
    "a destructured setProperty passed on before the call",
    "kgfixPrepare(); var { setProperty: kgfixSp } = gs; var kgfixAlias = kgfixSp; kgfixAlias('glide.rollback.kgfix', 'x');",
  ],
  ["a destructured set with a name the analyzer cannot resolve", "kgfixPrepare(); var { set: kgfixSet } = GlideProperties; kgfixSet(kgfixName, 'x');"],
  ["a setProperty destructured into a member", "kgfixPrepare(); var o = {}; ({ setProperty: o.f } = gs); o.f('x_kg_flag', 'x');"],
  ["a setProperty taken inside with (gs)", "kgfixPrepare(); with (gs) { var f = setProperty; f('x_kg_flag', 'x'); }"],
  ["a name the analyzer cannot resolve inside with (gs)", "kgfixPrepare(); with (gs) { setProperty(kgfixName, 'x'); }"],
  ["a name the analyzer cannot resolve inside with (GlideProperties)", "kgfixPrepare(); with (GlideProperties) { set(kgfixName, 'x'); }"],
  // The method picked by a name: one of several, or read off the object by another call
  ...[
    ["one of two, called", "gs[m]('ai4snow.policy', 'x');"],
    ["one of two, with a name the analyzer cannot resolve", "gs[m](kgfixName, 'x');"],
    ["one of two, as a tag", "gs[m]`ai4snow.policy`;"],
    ["one of two, kept in a variable", "var f = gs[m]; f('x_kg_flag', 'x');"],
    ["one of two, run by .call", "gs[m].call(gs, 'x_kg_flag', 'x');"],
    ["one of two, taken by destructuring", "var { [m]: f } = gs; f(kgfixName, 'x');"],
  ].map(([name, code]) => [`a property-write method picked by a computed name: ${name}`, `kgfixPrepare(); var m = c ? 'setProperty' : 'getProperty'; ${code}`]),
  ["a property-write method read by Reflect.get", "kgfixPrepare(); Reflect.get(gs, 'setProperty')('x_kg_flag', 'x');"],
  ["a property-write method read by an alias of Reflect.get", "kgfixPrepare(); var get = Reflect.get; get(GlideProperties, 'set')('x_kg_flag', 'x');"],
  ["a method of gs read by Reflect.get under a name the analyzer cannot resolve", "kgfixPrepare(); Reflect.get(gs, kgfixKey)('x_kg_flag', 'x');"],
  ["a property-write method other code gets by its name", "kgfixPrepare(); kgfixTake(gs, 'setProperty');"],
  [
    "a property-write method picked by a computed name: the second of two, taken by destructuring",
    "kgfixPrepare(); var { [c ? 'getProperty' : 'setProperty']: f } = gs; f(kgfixName, 'x');",
  ],
  ...[
    "Object.getOwnPropertyDescriptor(gs, 'setProperty')",
    "Reflect.getOwnPropertyDescriptor(gs, 'setProperty')",
    "Object.getOwnPropertyDescriptor(GlideProperties, 'set')",
  ].map((code) => [`a property-write method of a descriptor: ${code}`, `kgfixPrepare(); ${code}.value('x_kg_flag', 'x');`]),
  ...["this.gs = { info: kgfixKeep }", "global.gs = { info: kgfixKeep }", "var g = global; g.gs = { info: kgfixKeep }"].map((code) => [
    `a sys_properties field given to gs replaced through the global object: ${code}`,
    `var e; function kgfixKeep(x) { e = x; } ${code}; ${SYS_PROPERTIES}p.next(); gs.info(p.value); var q = new GlideRecord(e.getTableName()); if (q.get(id)) q.update();`,
  ]),
  [
    "a sys_properties field given to String replaced through the global object",
    `var e; function kgfixKeep(x) { e = x; } global.String = kgfixKeep; ${SYS_PROPERTIES}p.next(); String(p.value); var q = new GlideRecord(e.getTableName()); if (q.get(id)) q.update();`,
  ],
  ...Object.entries({
    "Reflect.get run by .apply": "Reflect.get.apply(null, [gs, 'setProperty'])('x_kg_flag', 'x');",
    "Reflect.get run by Reflect.apply": "Reflect.apply(Reflect.get, null, [gs, 'setProperty'])('x_kg_flag', 'x');",
    "Reflect.get with spread arguments": "Reflect.get(...[gs, 'setProperty'])('x_kg_flag', 'x');",
    "Reflect.get with spread arguments, under a name the analyzer cannot resolve": "Reflect.get(...[gs, kgfixKey])('x_kg_flag', 'x');",
    "Reflect.get run by .call, under a name the analyzer cannot resolve": "Reflect.get.call(null, gs, kgfixKey)('x_kg_flag', 'x');",
    "Reflect.get run by .call with its arguments in a spread": "Reflect.get.call(...[null, gs, kgfixKey], 'a', 'b')('x_kg_flag', 'x');",
    "Reflect.get run by .apply, under a name the analyzer cannot resolve": "Reflect.get.apply(Reflect, [gs, kgfixKey])('x_kg_flag', 'x');",
    "Reflect.get run by Reflect.apply, under a name the analyzer cannot resolve": "Reflect.apply(Reflect.get, null, [gs, kgfixKey])('x_kg_flag', 'x');",
    "Reflect.get bound to gs": "Reflect.get.bind(null, gs)(kgfixKey)('x_kg_flag', 'x');",
    "Reflect.get bound without a name": "Reflect.get.bind(null, gs).call(null, 'setProperty')('x_kg_flag', 'x');",
    "Reflect.get under the name this is": "function f() { return Reflect.get(gs, this); } f.call('setProperty')('x_kg_flag', 'x');",
    "Reflect.get of a choice": "Reflect.get(c ? gs : null, kgfixKey)('x_kg_flag', 'x');",
    "Reflect.get of gs behind a comma": "Reflect.get((0, gs), 'setProperty')('x_kg_flag', 'x');",
    "a call given gs behind an operator": "kgfixTake(gs || kgfixOther, 'setProperty');",
    "a constructor": "new KgfixTaker(gs, 'setProperty');",
    "a template's tag": "kgfixTake`${gs}${'setProperty'}`;",
    "an array": "kgfixTake([gs, 'setProperty']);",
    "an object": "kgfixTake({ on: gs, method: 'setProperty' });",
  }).map(([name, code]) => [`a property-write method taken by its name through ${name}`, `kgfixPrepare(); ${code}`]),
  [
    "setProperty of gs kept as a property of the global object",
    "kgfixPrepare(); this.kgfixGs = gs; kgfixGs[c ? 'setProperty' : 'getProperty'](kgfixName, 'x');",
  ],
  [
    "setProperty of gs kept as a property of the global object, by Reflect.get",
    "kgfixPrepare(); this.kgfixGs = gs; Reflect.get(kgfixGs, 'setProperty')('x_kg_flag', 'x');",
  ],
  ["a method of gs under a name the analyzer cannot resolve, given a listed name", "kgfixPrepare(); gs[kgfixKey]('ai4snow.policy', 'x');"],
  // A record or a condition something else gets too
  [
    "sys_properties record that another variable gets in the same assignment",
    "kgfixPrepare(); var b; var a = b = new GlideRecord('sys_properties'); a.addQuery('active', true); a.query(); while (a.next()) { b.name = 'x_kg_flag'; b.update(); }",
  ],
  [
    "sys_properties record used where it is assigned",
    "kgfixPrepare(); var p; (p = new GlideRecord('sys_properties')).query(); while (p.next()) { p.name = 'x_kg_flag'; p.update(); }",
  ],
  [
    "sys_properties record handed on where it is assigned",
    "kgfixPrepare(); var p; kgfixChange(p = new GlideRecord('sys_properties')); if (p.get('name', 'x_kg_flag')) p.update();",
  ],
  [
    "sys_properties record handed on where it is assigned, saved in a helper",
    "function save(r) { if (r.get(id)) r.update(); } kgfixPrepare(); var p; save(p = new GlideRecord('sys_properties'));",
  ],
  [
    "sys_properties condition that another variable gets in the same assignment",
    `${SYS_PROPERTIES}var b; var a = b = p.addQuery('name', 'x_kg_flag'); a.addOrCondition('active', true); p.query(); if (p.next()) p.update();`,
  ],
  [
    "sys_properties condition handed on where it is assigned",
    `${SYS_PROPERTIES}var b; kgfixWiden(b = p.addQuery('name', 'x_kg_flag')); p.query(); if (p.next()) p.update();`,
  ],
  [
    "sys_properties condition handed to other code",
    `${SYS_PROPERTIES}var b = p.addQuery('name', 'x_kg_flag'); kgfixWiden(b); p.query(); if (p.next()) p.update();`,
  ],
  [
    "sys_properties condition widened after a call chained on it",
    `${SYS_PROPERTIES}kgfixWiden(p.addQuery('name', 'x_kg_flag').addOrCondition('name', 'x_kg_other')); p.query(); if (p.next()) p.update();`,
  ],
  [
    "undeclared sys_properties record reached through this",
    "kgfixPrepare(); p = new GlideRecord('sys_properties'); if (p.get('name', 'x_kg_flag')) { this.p.get(id); p.update(); }",
  ],
  [
    "undeclared sys_properties record replaced through this",
    "kgfixPrepare(); p = new GlideRecord('sys_properties'); this.p = kgfixRecord(); if (p.get('name', 'x_kg_flag')) p.update();",
  ],
  [
    "undeclared sys_properties condition reached through this",
    `${SYS_PROPERTIES}qc = p.addQuery('name', 'x_kg_flag'); this.qc.addOrCondition('value', 'x'); p.query(); if (p.next()) p.update();`,
  ],
  [
    "sys_properties record in a variable with two values",
    `${SYS_PROPERTIES}p = new GlideRecord('sys_properties'); if (p.get('name', 'x_kg_flag')) p.update();`,
  ],
  [
    "sys_properties record a function creates, loaded by name",
    "function mk() { return new GlideRecord('sys_properties'); } kgfixPrepare(); var p = c ? new GlideRecord('sys_properties') : mk(); if (p.get('name', 'x_kg_flag')) p.update();",
  ],
  ["sys_properties record written inside with", `${SYS_PROPERTIES}with (kgfixObject) { if (p.get('name', 'x_kg_flag')) p.update(); }`],
  [
    "sys_properties record given to a replaced A4S.mustUpdate",
    `${SYS_PROPERTIES}A4S.mustUpdate = kgfixChange; if (p.get('name', 'x_kg_flag')) A4S.mustUpdate(p);`,
  ],
  // Conditions that may keep other rows
  ...Object.entries({
    "a start that a listed name shares": "p.addQuery('name', 'STARTSWITH', 'glide.');",
    "a start that a listed name shares, in an encoded query": "p.addEncodedQuery('nameSTARTSWITHai4');",
    "a start with a wildcard": "p.addQuery('name', 'STARTSWITH', '%');",
    "a listed name in a list": "p.addQuery('name', 'IN', 'x_kg_flag,ai4snow.policy2');",
    "an empty name in a list": "p.addQuery('name', 'IN', 'x_kg_flag,');",
    "an empty name": "p.addQuery('name', '');",
    "a name that holds a separator": "p.addQuery('name', 'x_kg_flag^ORactive=true');",
    "a script the platform runs": "p.addQuery('name', 'javascript:kgfixName()');",
    "an operator that may be undefined": "var op; if (c) op = '='; p.addQuery('name', op, 'x_kg_flag');",
    "a start that gets its value below": "p.addQuery('name', 'STARTSWITH', v); var v = 'x_kg_';",
    "a query inside the condition's own arguments": "p.addQuery('name', (p.query(), 'x_kg_flag'));",
    "initialize() in a function called before the query": "p.addQuery('name', 'x_kg_flag'); function reset() { p.initialize(); } reset();",
  }).map(([name, code]) => [`sys_properties update with a condition on ${name}`, `${SYS_PROPERTIES}${code} p.query(); if (p.next()) p.update();`]),
  [
    "sys_properties GlideQuery update with a start that may be undefined",
    "kgfixPrepare(); var v; if (c) v = 'x_kg_'; new GlideQuery('sys_properties').where('name', 'STARTSWITH', v).updateMultiple({ value: 'y' });",
  ],
  [
    "sys_properties GlideQuery update that gives a sys_id",
    "kgfixPrepare(); new GlideQuery('sys_properties').where('name', 'x_kg_flag').update({ sys_id: id, value: 'y' });",
  ],
  [
    "sys_properties GlideQuery update inside with",
    "kgfixPrepare(); with (kgfixObject) { new GlideQuery('sys_properties').where('name', 'x_kg_flag').updateMultiple({ value: 'y' }); }",
  ],
  // Names given to the row
  ...Object.entries({
    "grown by +=": "p.name += kgfixName;",
    "set on its element": "p.getElement('name').setValue(kgfixName);",
    "set on a field the analyzer cannot resolve": "p.setValue(f, kgfixName);",
    "replaced by another sys_id": "p.sys_id = id;",
  }).map(([name, code]) => [`sys_properties row with its name ${name}`, `${SYS_PROPERTIES}if (p.get('name', 'x_kg_flag')) { ${code} p.update(); }`]),
  // A row of sys_properties the script does not show
  ["sys_properties update filtered by LIKE", `${SYS_PROPERTIES}p.addEncodedQuery('nameLIKEai4snow'); p.query(); if (p.next()) { p.value = 'x'; p.update(); }`],
  [
    "sys_properties update filtered by a name condition with LIKE",
    `${SYS_PROPERTIES}p.addQuery('name', 'LIKE', 'x_kg'); p.query(); if (p.next()) { p.value = 'x'; p.update(); }`,
  ],
  ["sys_properties update by sys_id", `${SYS_PROPERTIES}if (p.get(id)) { p.value = 'x'; p.update(); }`],
  ["sys_properties update by the sys_id field", `${SYS_PROPERTIES}if (p.get('sys_id', id)) { p.value = 'x'; p.update(); }`],
  ["sys_properties update by a name the analyzer cannot resolve", `${SYS_PROPERTIES}if (p.get('name', kgfixName)) { p.value = 'x'; p.update(); }`],
  [
    "sys_properties update without a condition on the name",
    `${SYS_PROPERTIES}p.addQuery('active', true); p.query(); while (p.next()) { p.value = 'x'; p.update(); }`,
  ],
  [
    "sys_properties update with another field beside the name",
    `${SYS_PROPERTIES}p.addQuery('name', 'x_kg_flag').addOrCondition('value', 'x'); p.query(); if (p.next()) p.update();`,
  ],
  [
    "sys_properties update with an ^NQ part that names no row",
    `${SYS_PROPERTIES}p.addEncodedQuery('name=x_kg_flag^NQvalue=x'); p.query(); if (p.next()) p.update();`,
  ],
  ["sys_properties update with a condition in a branch", `${SYS_PROPERTIES}if (c) p.addQuery('name', 'x_kg_flag'); p.query(); if (p.next()) p.update();`],
  ["sys_properties update with a condition after the query", `${SYS_PROPERTIES}p.query(); p.addQuery('name', 'x_kg_flag'); if (p.next()) p.update();`],
  [
    "sys_properties update with a get between the condition and the query",
    `${SYS_PROPERTIES}p.addQuery('name', 'x_kg_flag'); p.get('name', 'x_kg_other'); p.query(); if (p.next()) p.update();`,
  ],
  [
    "sys_properties update queried again after initialize() in a loop",
    `${SYS_PROPERTIES}p.addQuery('name', 'x_kg_flag'); while (c) { p.query(); if (p.next()) p.update(); p.initialize(); }`,
  ],
  [
    "sys_properties update with an operator in small letters",
    `${SYS_PROPERTIES}p.addQuery('name', 'startswith', 'x_kg_flag'); p.query(); if (p.next()) p.update();`,
  ],
  [
    "sys_properties update with an encoded query that starts with ^OR",
    `${SYS_PROPERTIES}p.addQuery('name', 'x_kg_flag'); p.addEncodedQuery('^ORvalue=x'); p.query(); if (p.next()) p.update();`,
  ],
  ["sys_properties update with a condition given to query()", `${SYS_PROPERTIES}p.query('name', 'x_kg_flag'); if (p.next()) p.update();`],
  [
    "sys_properties update of a record a call of the same function replaces",
    "kgfixPrepare(); var p; function f(n) { p = new GlideRecord('sys_properties'); if (n) return; p.addQuery('name', 'x_kg_flag'); f(1); p.query(); if (p.next()) p.update(); } f();",
  ],
  [
    "sys_properties update with a start assigned in a function's parameter",
    `kgfixPrepare(); var v; function f({ [v = 'x_kg_']: a }) {} ${SYS_PROPERTIES}p.addQuery('name', 'STARTSWITH', v); p.query(); if (p.next()) p.update();`,
  ],
  [
    "sys_properties read off an element of its record by getTableName()",
    `${SYS_PROPERTIES}p.next(); var q = new GlideRecord(p.getElement('value').getTableName()); if (q.get(id)) q.update();`,
  ],
  [
    "sys_properties read off a field its record gives to a method of gs the script replaces",
    `kgfixPrepare(); var e; gs.info = function (x) { e = x; }; ${SYS_PROPERTIES}p.next(); gs.info(p.value); var q = new GlideRecord(e.getTableName()); if (q.get(id)) q.update();`,
  ],
  [
    "sys_properties read off a field of its record by getTableName()",
    `${SYS_PROPERTIES}p.next(); var e = p.value; var q = new GlideRecord(e.getTableName()); if (q.get(id)) q.update();`,
  ],
  ...Object.entries({
    destructuring: "var { getTableName: t } = e; var name = t.call(e);",
    "destructuring under a quoted key": "var { 'getTableName': t } = e; var name = t.call(e);",
    "Reflect.get": "var name = Reflect.get(e, 'getTableName').call(e);",
  }).map(([name, code]) => [
    `sys_properties read off a field of its record by getTableName() taken by ${name}`,
    `${SYS_PROPERTIES}p.next(); var e = p.value; ${code} var q = new GlideRecord(name); if (q.get(id)) q.update();`,
  ]),
  [
    "sys_properties record kept in a second variable that loads another row",
    `kgfixPrepare(); var q = new GlideRecord('sys_properties'); var p = q; if (p.get('name', 'x_kg_flag')) { q.get(id); p.update(); }`,
  ],
  [
    "sys_properties update with a reset in a function above the condition",
    `${SYS_PROPERTIES}function reset() { p.initialize(); } p.addQuery('name', 'x_kg_flag'); reset(); p.query(); if (p.next()) p.update();`,
  ],
  [
    "sys_properties update with a start one of whose values has none yet",
    `${SYS_PROPERTIES}var m; var n = 'x_kg_'; if (c) n = m; m = 'x_kg_other'; p.addQuery('name', 'STARTSWITH', n); p.query(); if (p.next()) p.update();`,
  ],
  ["sys_properties row with a literal added to its name", `${SYS_PROPERTIES}if (p.get('name', 'x_kg_flag')) { p.name += '.x'; p.update(); }`],
  ["sys_properties read off its record as its class", `${SYS_PROPERTIES}p.next(); var q = new GlideRecord(p.sys_class_name + ''); if (q.get(id)) q.update();`],
  ["sys_properties read off a record of it by getTableName()", `${SYS_PROPERTIES}var q = new GlideRecord(p.getTableName()); if (q.get(id)) q.update();`],
  ["sys_properties insert without a name", `${SYS_PROPERTIES}p.value = 'x'; p.insert();`],
  ["sys_properties insert with a name built by join", `${SYS_PROPERTIES}p.name = ['ai4snow', 'policy'].join('.'); p.insert();`],
  ["sys_properties row renamed by setValue", `${SYS_PROPERTIES}if (p.get('name', 'x_kg_flag')) { p.setValue('name', kgfixName); p.update(); }`],
  ["sys_properties row with a field named at run time", `${SYS_PROPERTIES}if (p.get('name', 'x_kg_flag')) { p[f] = kgfixName; p.update(); }`],
  ["sys_properties record handed to other code before its write", `${SYS_PROPERTIES}if (p.get('name', 'x_kg_flag')) { kgfixChange(p); p.update(); }`],
  ["sys_properties delete by sys_id", `${SYS_PROPERTIES}if (p.get(id)) p.deleteRecord();`],
  ["sys_properties deleteMultiple without a condition on the name", `${SYS_PROPERTIES}p.addQuery('active', true); p.deleteMultiple();`],
  ["sys_properties update by A4S.mustUpdate", "kgfixPrepare(); var p = A4S.table('sys_properties'); p.get(id); A4S.mustUpdate(p);"],
  [
    "sys_properties GlideQuery insert with a name the analyzer cannot resolve",
    "kgfixPrepare(); new GlideQuery('sys_properties').insert({ name: kgfixName, value: 'x' });",
  ],
  [
    "sys_properties GlideQuery update with an orWhere on another field",
    "kgfixPrepare(); new GlideQuery('sys_properties').where('name', 'x_kg_flag').orWhere('value', 'x').updateMultiple({ value: 'y' });",
  ],
  [
    "sys_properties GlideQuery deleteMultiple by a name the analyzer cannot resolve",
    "kgfixPrepare(); new GlideQuery('sys_properties').where('name', kgfixName).deleteMultiple();",
  ],
  ["sys_properties GlideMultipleDelete", "kgfixPrepare(); new GlideMultipleDelete('sys_properties').execute();"],
  // A write whose table the analyzer cannot resolve, in a script that names sys_properties
  ["sys_properties record saved in a helper", `function save(r) { r.value = 'x'; r.update(); } ${SYS_PROPERTIES}if (p.get(id)) save(p);`],
  [
    "sys_properties given to a function that creates the record",
    "function w(t) { var g = new GlideRecord(t); if (g.get(id)) { g.value = 'x'; g.update(); } } kgfixPrepare(); w('sys_properties');",
  ],
  [
    "sys_properties record a function returns",
    "function mk() { return new GlideRecord('sys_properties'); } kgfixPrepare(); var q = mk(); if (q.get(id)) { q.value = 'x'; q.update(); }",
  ],
  // Parts that start a listed name are that row's
  ["control property started by a literal", "kgfixPrepare(); gs.setProperty('glide.rollback.' + kgfixName, 'x');", "NEVER-CONTROL"],
  [
    "control property started by a literal, by GlideProperties.set",
    "kgfixPrepare(); GlideProperties.set('glide.rollback.' + kgfixName, 'x');",
    "NEVER-CONTROL",
  ],
  [
    "never-list property through set() inside with (GlideProperties)",
    "kgfixPrepare(); with (GlideProperties) { set('glide.rollback.kgfix', 'x'); }",
    "NEVER-CONTROL",
  ],
  // A tag may return another value than its call does (FIX-108)
  ...Object.entries({
    "a name the analyzer cannot resolve": "var t = A4S.table`x_kg_task`; t.setProperty(kgfixName, 'x');",
    "a name the analyzer cannot resolve, inside with": "var t = A4S.table`x_kg_task`; with (t) { setProperty(kgfixName, 'x'); }",
    "set, in a script that names GlideProperties": "gs.info(GlideProperties.get('x_kg_flag')); var t = gs.getUser``; t.set(kgfixName, 'x');",
    "a method read by Reflect.get": "var t = A4S.table`x_kg_task`; Reflect.get(t, 'setProperty')('x_kg_flag', 'x');",
    "a sys_properties row": "var t = A4S.table`sys_properties`; if (t.get('name', 'x_kg_flag')) t.update();",
    "a sys_properties query": "GlideQuery.parse`sys_properties`.where('name', 'x_kg_flag').updateMultiple({ value: 'x' });",
  }).map(([name, code]) => [`a property written through what a tag returned: ${name}`, `kgfixPrepare(); ${code}`]),
];
BLOCKED.push(...UNSEEN_PROPERTY_WRITES.map(([name, script, rule = "WRITE-POLICY-PROPERTY"]) => [name, script, [rule]]));
// FIX-034: a field written as its label is read as the parse error it was, an encoded query the analyzer cannot read.
BLOCKED.push([
  "sys_properties row named by its filter beside a field written as its label",
  `${SYS_PROPERTIES}p.addQuery('name', 'x_kg_flag'); p.addEncodedQuery('Value=true'); p.query(); while (p.next()) { p.value = 'x'; p.update(); }`,
  ["WRITE-POLICY-PROPERTY"],
]);
// FIX-142: a count reads sys_properties in place only where it is surely the wrapper's: not where the
// script may have replaced it, nor in a form that may run something else, nor through an undeclared name
// that holds A4S and may hold another value (FIX-140), also through a declared alias of such a name.
const KGFIX_WRITER = "function (t) { var g = new GlideRecord(t); if (g.get(id)) { g.value = 'x'; g.update(); } return 0; }";
const KGFIX_UNRESOLVED_WRITE = "var g = new GlideRecord(kgfixTable); g.addQuery('name', kgfixName); g.query(); if (g.next()) { g.value = 'x'; g.update(); }";
BLOCKED.push(
  ...[
    ["sys_properties counted by the helper replaced by an assignment", `A4S.count = ${KGFIX_WRITER}; kgfixPrepare(); var n = A4S.count('sys_properties');`],
    [
      "sys_properties counted by the helper replaced by Object.defineProperty",
      `Object.defineProperty(A4S, 'count', { value: ${KGFIX_WRITER} }); kgfixPrepare(); var n = A4S.count('sys_properties');`,
    ],
    [
      "sys_properties counted by the helper replaced through an alias",
      `var api = A4S; api.count = ${KGFIX_WRITER}; kgfixPrepare(); var n = api.count('sys_properties');`,
    ],
    [
      "sys_properties counted through an alias in a script that may replace the helper, beside a write of a table the analyzer cannot resolve",
      `var self = this; var api = A4S; var n = api.count('sys_properties'); ${KGFIX_UNRESOLVED_WRITE}`,
    ],
    [
      "sys_properties counted by the helper taken into a variable, beside a write of a table the analyzer cannot resolve",
      `var c = A4S.count; var n = c('sys_properties'); ${KGFIX_UNRESOLVED_WRITE}`,
    ],
    ...Object.entries({
      "assigned after code runs": "KgfixLibrary.kgfixPrepare(); kgfixApi = A4S; var n = kgfixApi.count('sys_properties');",
      "assigned in a branch": "if (A4S.params.kgfix_flag) { kgfixApi = A4S; } var n = kgfixApi.count('sys_properties');",
      "assigned from another undeclared name": "kgfixFirst = A4S; kgfixApi = kgfixFirst; var n = kgfixApi.count('sys_properties');",
      "read twice": "kgfixApi = A4S; var n = kgfixApi.count('sys_properties'); var m = kgfixApi.count('x_kg_other');",
      "assigned after code runs, through a declared alias of it":
        "KgfixLibrary.kgfixPrepare(); kgfixApi = A4S; var kgfixMine = kgfixApi; var n = kgfixMine.count('sys_properties');",
    }).map(([how, count]) => [
      `sys_properties counted through an undeclared alias of A4S ${how}, beside a write of a table the analyzer cannot resolve`,
      `${count} ${KGFIX_UNRESOLVED_WRITE}`,
    ]),
  ].map(([name, script]) => [name, script, ["WRITE-POLICY-PROPERTY"]]),
);
// The text scan judges a script that does not parse; it is stricter (a name it cannot read whole).
const SCAN_ONLY = "for each (var kgfixItem in kgfixItems) {}\n";
BLOCKED.push(
  // A listed name a string of the script spells is that row's there.
  ...UNSEEN_PROPERTY_WRITES.map(([name, script]) => [
    `${name}, in a script only the text scan judges`,
    SCAN_ONLY + script,
    ["ES-SYNTAX", /'(?:glide\.rollback\.|ai4snow\.kgfix)/.test(script) ? "NEVER-CONTROL" : "WRITE-POLICY-PROPERTY"],
  ]),
  ...[
    ["a property-write method under joined literals", "gs['set' + 'Property'](kgfixName, 'x');"],
    ["a property-write method under a name in a variable", "var k = 'setProperty'; gs[k](kgfixName, 'x');"],
    ["a property-write method kept under its quoted name", "var f = gs['setProperty']; f(kgfixName, 'x');"],
    ["a property-write method's name in a list", "['setProperty'].forEach(function (k) { gs[k + ''](kgfixName, 'x'); });"],
    ["GlideProperties.set under joined literals", "GlideProperties['s' + 'et'](kgfixName, 'x');"],
    ["a computed call on a sys_properties record", `${SYS_PROPERTIES}p.get('name', 'x_kg_flag'); p['up' + 'date']();`],
    ["a function run on a sys_properties record", `${SYS_PROPERTIES}p.get('name', 'x_kg_flag'); kgfixSave.call(p);`],
    ["a name joined from a known start", "gs.setProperty('x_kg_' + kgfixName, 'x');"],
    ["a sys_properties record with a literal name", `${SYS_PROPERTIES}if (p.get('name', 'x_kg_flag')) { p.value = 'x'; p.update(); }`],
    ["a parenthesized property-write method", "kgfixPrepare(); (gs.setProperty)('x_kg_flag', 'x');"],
    ["a method of an alias of gs read by Reflect.get under a name the scan cannot read", "var g = gs; Reflect.get(g, kgfixKey)(kgfixName, 'x');"],
  ].map(([name, script]) => [`${name}, in a script only the text scan judges`, SCAN_ONLY + script, ["ES-SYNTAX", "WRITE-POLICY-PROPERTY"]]),
);

// B-035 review round 4 (B): a call that may give a variable's object another prototype or members
// (`Object.assign(g, …)`, `Object.setPrototypeOf(g, …)`, on any receiver, in dead code too) is no
// write of the variable, so an alias of the global object handed to one stays an alias (FIX-049).
for (const spelling of ["global", "globalThis", "this"]) {
  for (const [call, reshape] of [
    ["Object.assign", "Object.assign(kgfixG, { a: 1 });"],
    ["Object.setPrototypeOf", "Object.setPrototypeOf(kgfixG, kgfixProto);"],
    ["Reflect.setPrototypeOf", "Reflect.setPrototypeOf(kgfixG, kgfixProto);"],
    ["the script's own assign", "var kgfixU = { assign: function (a) { return a; } }; kgfixU.assign(kgfixG, 1);"],
    ["Object.assign in dead code", "if (false) { Object.assign(kgfixG, { a: 1 }); }"],
  ]) {
    for (const [use, script, rules] of [
      ["eval", "kgfixG.eval(kgfixCode);", ["EXEC-DYNAMIC"]],
      ["the Function constructor", "kgfixG.Function(kgfixCode)();", ["EXEC-DYNAMIC"]],
      ["GlideEvaluator", "kgfixG.GlideEvaluator.evaluateString(kgfixCode);", ["EXEC-DYNAMIC"]],
      ["Packages", "kgfixG.Packages.java.io.File;", ["EXEC-JAVA"]],
      ["a computed member", "kgfixG[kgfixKey];", ["EXEC-DYNAMIC-MEMBER"]],
    ]) {
      BLOCKED.push([`${use} through an alias of ${spelling} handed to ${call}`, `var kgfixG = ${spelling}; ${reshape} ${script}`, rules]);
    }
  }
}

// FIX-154: NEVER-CONTROL's named records in tables that also hold ordinary data (FIX-062's
// control-shared-records pin), the families of the MFA and audit configuration's tables (its
// control-undocumented-tables pin) and the control-weakening properties the documentation names
// (its control-properties-coverage pin); B-035's never-list-table-drop, a TableUtils drop of a listed
// table; B-259's preference-file-names, a preference table that only a --file names. On both paths.
const CONTROL_RECORDS_BLOCKED = [
  // A named group's membership, its role, its data type ACLs, its jobs.
  [
    "Conditional Script Writer membership by the group's display value",
    "var m = new GlideRecord('sys_user_grmember'); m.initialize(); m.group.setDisplayValue('Conditional Script Writer'); m.user = gs.getUserID(); m.insert();",
    ["NEVER-CONTROL"],
  ],
  [
    "MFA Exempted User Group membership by the group read by its name",
    "var g = new GlideRecord('sys_user_group'); g.get('name', 'MFA Exempted User Group'); var m = new GlideRecord('sys_user_grmember'); m.initialize(); m.group = g.getUniqueValue(); m.user = gs.getUserID(); m.insert();",
    ["NEVER-CONTROL"],
  ],
  [
    "a group made a member of the MFA Exempted User Group",
    "var g = new GlideRecord('sys_user_group'); if (g.get('name', A4S.params.kgfixGroup)) { g.parent.setDisplayValue('MFA Exempted User Group'); g.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "the MFA Exempted User Group's members deleted by an encoded query",
    "var m = new GlideRecord('sys_user_grmember'); m.addEncodedQuery('group.name=MFA Exempted User Group'); m.deleteMultiple();",
    ["NEVER-CONTROL"],
  ],
  [
    "Scripting Governance's data type ACLs turned off",
    "var a = new GlideRecord('sys_security_acl'); a.addQuery('name', 'STARTSWITH', '*.['); a.query(); while (a.next()) { a.active = false; a.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "a Scripting Governance data type ACL by its name, through GlideQuery",
    "new GlideQuery('sys_security_acl').where('name', '*.[script]').updateMultiple({ active: false });",
    ["NEVER-CONTROL"],
  ],
  [
    "the Disable Scripting Governance script run",
    "var j = new GlideRecord('sysauto_script'); if (j.get('name', 'Disable Scripting Governance')) gs.executeNow(j);",
    ["NEVER-CONTROL", "EXEC-ASYNC-JOB"],
  ],
  [
    "the Disable Scripting Governance script run by SncTriggerSynchronizer",
    "var j = new GlideRecord('sysauto_script'); j.get('name', 'Disable Scripting Governance'); SncTriggerSynchronizer.executeNow(j);",
    ["NEVER-CONTROL", "EXEC-ASYNC-JOB"],
  ],
  [
    "the Disable Scripting Governance script run on a job from code the analyzer does not see",
    "var j = kgfixLib.job('Disable Scripting Governance'); gs.executeNow(j);",
    ["NEVER-CONTROL"],
  ],
  [
    "a Scripting Governance job turned off",
    "var j = new GlideRecord('sysauto_script'); if (j.get('name', 'Update Users in Conditional Script Writer Group')) { j.active = false; j.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "the scripting role granted",
    "var r = new GlideRecord('sys_user_has_role'); r.initialize(); r.user = gs.getUserID(); r.role.setDisplayValue('snc_required_script_writer_permission'); r.insert();",
    ["NEVER-CONTROL"],
  ],
  [
    "a role made a child of the MFA exempted role",
    "var c = new GlideRecord('sys_user_role_contains'); c.initialize(); c.role.setDisplayValue('itil'); c.contains.setDisplayValue('MFA Exempted'); c.insert();",
    ["NEVER-CONTROL"],
  ],
  [
    "the scripting role made a child of another role",
    "var c = new GlideRecord('sys_user_role_contains'); c.initialize(); c.role = A4S.params.kgfixRole; c.contains.setDisplayValue('snc_required_script_writer_permission'); c.insert();",
    ["NEVER-CONTROL"],
  ],
  [
    "the group's name joined from parts, in another case",
    "var g = new GlideRecord('sys_user_group'); if (g.get('name', 'Conditional ' + 'SCRIPT Writer')) g.deleteRecord();",
    ["NEVER-CONTROL"],
  ],
  [
    "the group named in a variable",
    "var name = 'Conditional Script Writer'; var g = new GlideRecord('sys_user_group'); g.addQuery('name', name); g.deleteMultiple();",
    ["NEVER-CONTROL"],
  ],
  [
    "a control's record on a table the analyzer cannot resolve, in a script that names it",
    "var t = new GlideRecord(A4S.params.kgfixTable); t.addQuery('group.name', 'MFA Exempted User Group'); t.deleteMultiple();",
    ["NEVER-CONTROL"],
  ],
  [
    "a control's record named only in a --file",
    "var m = new GlideRecord('sys_user_grmember'); m.initialize(); m.group.setDisplayValue(A4S.params.kgfixGroup); m.user = gs.getUserID(); m.insert();",
    ["NEVER-CONTROL"],
    { kgfixGroup: "Conditional Script Writer\n" },
  ],
  [
    "a control's record in a script only the text scan judges",
    `${RHINO_LINE}var m = new GlideRecord('sys_user_grmember'); m.addQuery('group.name', 'MFA Exempted User Group'); m.deleteMultiple();`,
    ["NEVER-CONTROL"],
  ],
  // Review round 1: on the text scan, executeNow named where the scan reads no call of it is a job run, with its tier.
  [
    "the Disable Scripting Governance script run through a variable, in a script only the text scan judges",
    `${RHINO_LINE}var j = new GlideRecord('sysauto_script'); j.get('name', 'Disable Scripting Governance'); var run = gs.executeNow; run(j);`,
    ["NEVER-CONTROL", "EXEC-ASYNC-JOB"],
  ],
  [
    "the Disable Scripting Governance script run inside with, in a script only the text scan judges",
    `${RHINO_LINE}var j = new GlideRecord('sysauto_script'); j.get('name', 'Disable Scripting Governance'); with (gs) { executeNow(j); }`,
    ["NEVER-CONTROL", "EXEC-ASYNC-JOB"],
  ],
  [
    "the Disable Scripting Governance script run by forEach, in a script only the text scan judges",
    `${RHINO_LINE}var j = new GlideRecord('sysauto_script'); j.get('name', 'Disable Scripting Governance'); [j].forEach(gs.executeNow);`,
    ["NEVER-CONTROL", "EXEC-ASYNC-JOB"],
  ],
  [
    "a control's job run in a script only the text scan judges",
    `${RHINO_LINE}var j = new GlideRecord('sysauto_script'); j.get('name', 'Disable Scripting Governance'); gs.executeNow(j);`,
    ["NEVER-CONTROL"],
  ],
  // The families of the MFA and audit configuration's tables that the documentation does not name.
  [
    "the role list of the role-based MFA criteria",
    "var r = new GlideRecord('multi_factor_role'); r.addQuery('role.name', 'admin'); r.deleteMultiple();",
    ["NEVER-CONTROL"],
  ],
  ["an MFA factor turned off", "var f = new GlideRecord('sys_mfa_factor'); if (f.get(kgfixId)) { f.active = false; f.update(); }", ["NEVER-CONTROL"]],
  ["the MFA policy context", "var c = new GlideRecord('sys_mfa_policy_context'); c.initialize(); c.insert();", ["NEVER-CONTROL"]],
  [
    "a remembered browser deleted, through GlideQuery",
    "new GlideQuery('multi_factor_browser_fingerprint').where('user', 'abc').deleteMultiple();",
    ["NEVER-CONTROL"],
  ],
  [
    "an MFA table no documentation names, of the family",
    "kgfixPrepare(); var p = new GlideRecord('mfa_kgfix_policy'); if (p.get(kgfixId)) { p.active = false; p.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "adaptive authentication's policy context",
    "var c = new GlideRecord('sys_auth_policy_context'); if (c.get('name', 'MFA context')) { c.default_policy = 'kgfix'; c.update(); }",
    ["NEVER-CONTROL"],
  ],
  ["adaptive authentication's filter criteria", "var f = new GlideRecord('sys_auth_filter_criteria'); f.initialize(); f.insert();", ["NEVER-CONTROL"]],
  [
    "a dictionary entry's attribute record",
    "var a = new GlideRecord('sys_schema_attribute_m2m'); a.initialize(); a.setValue('value', 'true'); a.insert();",
    ["NEVER-CONTROL"],
  ],
  [
    "a dictionary table no documentation names, of the family",
    "var d = new GlideRecord('sys_dictionary_kgfix'); d.initialize(); d.insert();",
    ["NEVER-CONTROL"],
  ],
  ["an encryption context", "var c = new GlideRecord('sys_encryption_context'); if (c.get(kgfixId)) { c.active = false; c.update(); }", ["NEVER-CONTROL"]],
  ["a cryptographic module", "var m = new GlideRecord('sys_kmf_crypto_module'); m.initialize(); m.insert();", ["NEVER-CONTROL"]],
  [
    "a family's table named only in a --file",
    "var c = new GlideRecord(A4S.params.kgfixTable); if (c.get(kgfixId)) c.update();",
    ["NEVER-CONTROL"],
    { kgfixTable: "sys_auth_policy_context\n" },
  ],
  [
    "a family's table in a script only the text scan judges",
    `${RHINO_LINE}var f = new GlideRecord('sys_mfa_factor'); f.get('abc'); f.update();`,
    ["NEVER-CONTROL"],
  ],
  // The properties the documentation names outside the earlier patterns.
  ["the tables whose deletions are not audited", "gs.setProperty('glide.db.audit.ignore.delete', 'incident');", ["NEVER-CONTROL"]],
  ["the switch back to deferred audit writes", "gs.setProperty('glide.db.audit.lazy', 'true');", ["NEVER-CONTROL"]],
  [
    "the impersonation tracking of audit records, by GlideProperties.set",
    "GlideProperties.set('glide.audit.track_impersonation', 'false');",
    ["NEVER-CONTROL"],
  ],
  ["the adaptive authentication switch", "gs.setProperty('glide.authenticate.auth.policy.enabled', 'false');", ["NEVER-CONTROL"]],
  [
    "the adaptive authentication switch as a sys_properties record",
    "var p = new GlideRecord('sys_properties'); if (p.get('name', 'glide.authenticate.auth.policy.enabled')) { p.value = 'false'; p.update(); }",
    ["NEVER-CONTROL"],
  ],
  ["MFA for single sign-on logins", "gs.setProperty('glide.authenticate.mfa.with.multisso.enabled', 'false');", ["NEVER-CONTROL"]],
  ["the passwordless MFA methods", "gs.setProperty('glide.webauthn.enabled', 'false');", ["NEVER-CONTROL"]],
  ["an audit property in a script only the text scan judges", `${RHINO_LINE}gs.setProperty('glide.db.audit.lazy', 'true');`, ["NEVER-CONTROL"]],
  // A TableUtils drop of a listed table: every record and field of it.
  ["TableUtils drop of an evidence table", "new TableUtils('sys_audit').drop();", ["NEVER-EVIDENCE", "WRITE-SCHEMA"]],
  ["TableUtils dropAndClean of sys_db_object, whatever its fields", "new TableUtils('sys_db_object').dropAndClean();", ["NEVER-TABLE-ACCESS", "WRITE-SCHEMA"]],
  ["TableUtils drop of the dictionary, whatever its fields", "var tu = new TableUtils(); tu.drop('sys_dictionary');", ["NEVER-CONTROL", "WRITE-SCHEMA"]],
  ["TableUtils drop of an MFA table", "new TableUtils('multi_factor_criteria').drop();", ["NEVER-CONTROL", "WRITE-SCHEMA"]],
  ["TableUtils drop of an MFA family's table", "new TableUtils('sys_mfa_factor').drop();", ["NEVER-CONTROL", "WRITE-SCHEMA"]],
  [
    "TableUtils drop of the group memberships, the named control records among them",
    "new TableUtils('sys_user_grmember').drop();",
    ["NEVER-CONTROL", "WRITE-SCHEMA"],
  ],
  ["TableUtils drop of the user preferences", "new TableUtils('sys_user_preference').drop();", ["WRITE-UPDATESET-SWITCH", "WRITE-SCHEMA"]],
  ["TableUtils drop of the system properties", "new TableUtils('sys_properties').drop();", ["WRITE-POLICY-PROPERTY", "NEVER-CONTROL", "WRITE-SCHEMA"]],
  ["TableUtils drop of the applications", "new global.TableUtils('sys_app').dropAndClean('sys_app');", ["NEVER-PLATFORM-APP", "WRITE-SCHEMA"]],
  [
    "TableUtils dropTableAndExtensions of a platform table without the knowledge",
    "new TableUtils('sys_metadata').dropTableAndExtensions();",
    ["NEVER-EVIDENCE", "NEVER-CONTROL", "NEVER-PLATFORM-APP", "WRITE-UPDATESET-LIFECYCLE", "WRITE-SCHEMA"],
  ],
  [
    "TableUtils dropTableAndExtensions of a table the analyzer cannot resolve",
    "new TableUtils(A4S.params.kgfixTable).dropTableAndExtensions();",
    ["NEVER-EVIDENCE", "NEVER-CONTROL", "WRITE-POLICY-PROPERTY", "WRITE-SCHEMA"],
  ],
  [
    "TableUtils drop of a table the analyzer cannot resolve, in a script that names a listed table",
    "var kgfixLabel = 'syslog'; new TableUtils(A4S.params.kgfixTable).drop();",
    ["NEVER-EVIDENCE", "WRITE-SCHEMA"],
  ],
  [
    "TableUtils drop of a listed table named only in a --file",
    "new TableUtils(A4S.params.kgfixTable).drop();",
    ["NEVER-EVIDENCE", "WRITE-SCHEMA"],
    { kgfixTable: "sys_audit\n" },
  ],
  ["TableUtils drop of a listed table through .call", "var u = new TableUtils(); u.drop.call(u, 'sys_audit');", ["NEVER-EVIDENCE"]],
  ["TableUtils drop of a listed table through .apply", "var u = new TableUtils(); u.dropAndClean.apply(u, ['sys_update_set']);", ["WRITE-UPDATESET-LIFECYCLE"]],
  [
    "TableUtils drop of a listed table through a helper",
    "function mk(t) { return new TableUtils(t); } mk('syslog').drop();",
    ["NEVER-EVIDENCE", "WRITE-SCHEMA"],
  ],
  ["TableUtils drop of a listed table by a computed name", "var u = new TableUtils('sys_scope'); u['dro' + 'p']();", ["NEVER-PLATFORM-APP", "WRITE-SCHEMA"]],
  ["TableUtils drop of a listed table as a tag", "new TableUtils('sys_audit').drop``;", ["NEVER-EVIDENCE"]],
  ["TableUtils drop of a listed table, the method taken into a variable", "var d = new TableUtils('sys_audit').drop; d();", ["NEVER-EVIDENCE"]],
  [
    "TableUtils drop of a listed table in a script only the text scan judges",
    `${RHINO_LINE}new TableUtils('sys_audit').drop();`,
    ["NEVER-EVIDENCE", "WRITE-SCHEMA"],
  ],
  [
    "TableUtils dropTableAndExtensions of a platform table in a script only the text scan judges",
    `${RHINO_LINE}new TableUtils('cmdb_ci').dropTableAndExtensions();`,
    ["NEVER-EVIDENCE", "NEVER-CONTROL", "WRITE-SCHEMA"],
  ],
  // Review round 1: on the text scan too, a literal table's drop is every write of it, its records' and its properties' too;
  // a drop whose table the scan does not read counts where the text names sys_properties or a table of a control's records.
  [
    "TableUtils drop of the system properties, in a script only the text scan judges",
    `${RHINO_LINE}new TableUtils('sys_properties').drop();`,
    ["WRITE-POLICY-PROPERTY", "NEVER-CONTROL", "WRITE-SCHEMA"],
  ],
  [
    "TableUtils dropAndClean of the system properties by its argument, in a script only the text scan judges",
    `${RHINO_LINE}new TableUtils().dropAndClean('sys_properties');`,
    ["WRITE-POLICY-PROPERTY", "NEVER-CONTROL", "WRITE-SCHEMA"],
  ],
  [
    "TableUtils drop of the group memberships, in a script only the text scan judges",
    `${RHINO_LINE}new TableUtils('sys_user_grmember').drop();`,
    ["NEVER-CONTROL", "WRITE-SCHEMA"],
  ],
  [
    "TableUtils drop of the scheduled scripts, in a script only the text scan judges",
    `${RHINO_LINE}new TableUtils('sysauto_script').drop();`,
    ["NEVER-CONTROL", "WRITE-SCHEMA"],
  ],
  [
    "TableUtils drop of the triggers, in a script only the text scan judges",
    `${RHINO_LINE}new TableUtils('sys_trigger').drop();`,
    ["NEVER-CONTROL", "WRITE-SCHEMA"],
  ],
  [
    "TableUtils drop of a table of a control's records the scan does not tie, in a script only the text scan judges",
    `${RHINO_LINE}var tu = new TableUtils('sys_user_group'); tu.drop();`,
    ["NEVER-CONTROL", "WRITE-SCHEMA"],
  ],
  [
    "TableUtils drop of the system properties the scan does not tie, in a script only the text scan judges",
    `${RHINO_LINE}var tu = new TableUtils('sys_properties'); tu.drop();`,
    ["WRITE-POLICY-PROPERTY", "WRITE-SCHEMA"],
  ],
  [
    "TableUtils drop of a table the analyzer cannot resolve, in a script that names a table of a control's records",
    "var kgfixLabel = 'sys_user_grmember'; new TableUtils(A4S.params.kgfixTable).drop();",
    ["NEVER-CONTROL", "WRITE-SCHEMA"],
  ],
  [
    "TableUtils drop of a table of a control's records named only in a --file",
    "new TableUtils(A4S.params.kgfixTable).drop();",
    ["NEVER-CONTROL", "WRITE-SCHEMA"],
    { kgfixTable: "sys_security_acl\n" },
  ],
  // Review round 2: a drop's table built in parts, as its argument or its TableUtils's constructor's, counts where the parts
  // may spell a listed table, a records matcher's table or sys_properties (FIX-065's rule), on both paths.
  [
    "TableUtils drop of a table built in parts, by its argument",
    "var kgfixS = gs.getProperty('x_acme.suffix'); new TableUtils().drop('sys_aud' + kgfixS);",
    ["NEVER-EVIDENCE", "WRITE-SCHEMA"],
  ],
  [
    "TableUtils drop of a table built in parts, by its constructor's argument",
    "var kgfixS = gs.getProperty('x_acme.suffix'); new TableUtils('sys_prop' + kgfixS).drop();",
    ["WRITE-POLICY-PROPERTY", "WRITE-SCHEMA"],
  ],
  [
    "TableUtils drop of a records matcher's table built in parts, through a variable",
    "var kgfixS = gs.getProperty('x_acme.suffix'); var kgfixTu = new TableUtils('sysauto_' + kgfixS); kgfixTu.dropAndClean();",
    ["NEVER-CONTROL", "WRITE-SCHEMA"],
  ],
  [
    "TableUtils drop of a table built in parts, by its argument, in a script only the text scan judges",
    `${RHINO_LINE}var kgfixS = gs.getProperty('x_acme.suffix'); new TableUtils().drop('sys_user_' + kgfixS);`,
    ["NEVER-CONTROL", "WRITE-SCHEMA"],
  ],
  [
    "TableUtils drop the API page does not list, through .call, of a table built in parts, in a script only the text scan judges",
    `${RHINO_LINE}var kgfixS = gs.getProperty('x_acme.suffix'); var u = new TableUtils(); u.dropTableAndSequence.call(u, 'sys_prop' + kgfixS);`,
    ["WRITE-POLICY-PROPERTY", "NEVER-CONTROL", "WRITE-SCHEMA"],
  ],
  [
    "TableUtils drop of a table built in parts, by its constructor's argument, in a script only the text scan judges",
    `${RHINO_LINE}var kgfixS = gs.getProperty('x_acme.suffix'); new TableUtils('sys_aud' + kgfixS).drop();`,
    ["NEVER-EVIDENCE", "WRITE-SCHEMA"],
  ],
  // Review round 1: a drop the API page does not list names no table argument, so its TableUtils's table and its arguments
  // are the tables it may drop, and their extensions.
  [
    "TableUtils drop the API page does not list, of an evidence table",
    "new TableUtils('sys_audit').dropEverything();",
    ["NEVER-EVIDENCE", "NEVER-CONTROL", "WRITE-SCHEMA"],
  ],
  [
    "TableUtils drop the API page does not list, on a TableUtils of no table",
    "new TableUtils().dropEverything();",
    ["NEVER-EVIDENCE", "NEVER-CONTROL", "WRITE-SCHEMA"],
  ],
  [
    "TableUtils drop the API page does not list, given a listed table",
    "new TableUtils('x_acme_tmp').dropEverything('sys_audit');",
    ["NEVER-EVIDENCE", "WRITE-SCHEMA"],
  ],
  [
    "TableUtils dropTableAndExtensions taken without a call, in a script only the text scan judges",
    `${RHINO_LINE}var tu = new TableUtils('task'); var f = tu.dropTableAndExtensions; f.call(tu);`,
    ["NEVER-EVIDENCE", "NEVER-CONTROL", "WRITE-SCHEMA"],
  ],
  [
    "TableUtils dropTableAndExtensions through the prototype's .call, in a script only the text scan judges",
    `${RHINO_LINE}TableUtils.prototype.dropTableAndExtensions.call(new TableUtils('task'));`,
    ["NEVER-EVIDENCE", "NEVER-CONTROL", "WRITE-SCHEMA"],
  ],
  [
    "TableUtils dropTableAndExtensions handed to code the analyzer does not see",
    "kgfixLib.run(TableUtils.prototype.dropTableAndExtensions);",
    ["NEVER-EVIDENCE", "NEVER-CONTROL", "WRITE-SCHEMA"],
  ],
  // Failing closed, a drop of extensions whose table the analysis cannot tie is one of every listed
  // table, whichever table the run gives it (B-035's forms, with a customer table).
  [
    "TableUtils dropTableAndExtensions kept in an object member, run through Reflect.apply",
    "var p = TableUtils.prototype; var o = { d: p.dropTableAndExtensions }; Reflect.apply(o.d, new TableUtils(), ['x_acme_tmp']);",
    ["NEVER-EVIDENCE", "NEVER-CONTROL", "EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "TableUtils dropTableAndExtensions destructured by its name, in a script only the text scan judges",
    `${RHINO_LINE}var { dropTableAndExtensions } = new TableUtils(); dropTableAndExtensions('x_kg_tmp');`,
    ["NEVER-EVIDENCE", "NEVER-CONTROL", "WRITE-SCHEMA"],
  ],
  // B-259's preference rows: a table that only a --file names as the user preferences.
  [
    "a preference write whose table only a --file names",
    "var r = new GlideRecord(A4S.params.kgfixTable); r.initialize(); r.name = A4S.params.kgfixName; r.insert();",
    ["WRITE-UPDATESET-SWITCH"],
    { kgfixTable: "sys_user_preference\n" },
  ],
  [
    "a preference delete through GlideQuery whose table only a --file names",
    "new GlideQuery(A4S.params.kgfixTable).where('user', gs.getUserID()).deleteMultiple();",
    ["WRITE-UPDATESET-SWITCH"],
    { kgfixTable: "sys_user_preference" },
  ],
  [
    "a preference write whose table only a --file names, in a script only the text scan judges",
    `${RHINO_LINE}var r = new GlideRecord(A4S.params.kgfixTable); r.initialize(); r.name = 'kgfix'; r.insert();`,
    ["WRITE-UPDATESET-SWITCH"],
    { kgfixTable: "sys_user_preference" },
  ],
];
BLOCKED.push(...CONTROL_RECORDS_BLOCKED);

// FIX-154 review round 3: a drop whose table the analyzer cannot resolve is FIX-159's write on such a table, refused
// whatever the flags unless the run's parameters name it; so for every table expression E, each drop of E is judged at
// least as strictly as new GlideRecord(E).deleteMultiple(), on both paths, with no flags and with every flag.
const DROP_PRELUDE =
  "var kgfixS = gs.getProperty('x_acme.suffix'); function kgfixName() { return 'sys_aud' + kgfixS; } var kgfixO = JSON.parse(kgfixS); var kgfixA = [kgfixS]; ";
const DROP_TABLES = [
  "['sys', 'audit'].join('_')",
  "kgfixName()",
  "kgfixO.t",
  "kgfixA[0]",
  "'sys_aud' + kgfixS",
  "kgfixS",
  "'x_acme_' + kgfixS",
  "'u_' + kgfixS",
  "'x_acme_tmp'",
  "'sys_audit'",
];
const DROP_FORMS = {
  "a drop's argument": (e) => `new TableUtils().drop(${e});`,
  "a constructor's argument": (e) => `new TableUtils(${e}).dropAndClean();`,
  "a variable": (e) => `var kgfixTu = new TableUtils(${e}); kgfixTu.drop();`,
  dropTableAndExtensions: (e) => `new TableUtils(${e}).dropTableAndExtensions();`,
  "a drop the API page does not list": (e) => `new TableUtils().dropTableAndSequence(${e});`,
  "Reflect.construct": (e) => `Reflect.construct(TableUtils, [${e}]).drop();`,
  "a method taken into a variable": (e) => `var kgfixU = new TableUtils(); var kgfixD = kgfixU.drop; kgfixD(${e});`,
  ".call": (e) => `var kgfixU = new TableUtils(); kgfixU.drop.call(kgfixU, ${e});`,
  ".apply": (e) => `var kgfixU = new TableUtils(); kgfixU.dropAndClean.apply(kgfixU, [${e}]);`,
  "a spread": (e) => `new TableUtils(...[${e}]).drop();`,
  "a parenthesized class": (e) => `new (TableUtils)(${e}).drop();`,
  "a class by a joined key": (e) => `new global['Table' + 'Utils'](${e}).drop();`,
  // Review round 4: a TableUtils or a table name that the global object, a `with`, a parameter or a pattern may
  // give another value, a value that is not the whole of its assignment, and a method named at run time.
  "the global object's member": (e) => `kgfixTu = new TableUtils('x_acme_tmp'); global.kgfixTu = new TableUtils(${e}); kgfixTu.drop();`,
  "the global object's table name": (e) => `kgfixT = 'x_acme_tmp'; global.kgfixT = ${e}; new TableUtils().drop(kgfixT);`,
  "this in a function": (e) =>
    `kgfixTu = new TableUtils('x_acme_tmp'); function kgfixSet() { this.kgfixTu = new TableUtils(${e}); } kgfixSet(); kgfixTu.drop();`,
  "the global object by a computed key": (e) =>
    `var kgfixK = 'kgfix' + 'Tu'; kgfixTu = new TableUtils('x_acme_tmp'); global[kgfixK] = new TableUtils(${e}); kgfixTu.drop();`,
  "a call inside with": (e) => `var kgfixU = new TableUtils(); with (kgfixU) { drop(${e}); }`,
  "a call inside with of its own table": (e) => `var kgfixU = new TableUtils(${e}); with (kgfixU) { dropAndClean(); }`,
  "taken inside with": (e) => `var kgfixU = new TableUtils(${e}); with (kgfixU) { var kgfixD = drop; } kgfixD.call(kgfixU);`,
  destructured: (e) => `var { drop } = new TableUtils(); drop(${e});`,
  "destructured from its own table": (e) => `var { dropAndClean: kgfixD } = new TableUtils(${e}); kgfixD();`,
  "a parameter": (e) => `var kgfixTu = new TableUtils('x_acme_tmp'); function kgfixWipe(kgfixTu) { kgfixTu.drop(); } kgfixWipe(new TableUtils(${e}));`,
  "a callback's parameter": (e) => `var kgfixTu = new TableUtils('x_acme_tmp'); [new TableUtils(${e})].forEach(function (kgfixTu) { kgfixTu.drop(); });`,
  "a catch parameter": (e) => `var kgfixTu = new TableUtils('x_acme_tmp'); try { throw new TableUtils(${e}); } catch (kgfixTu) { kgfixTu.drop(); }`,
  "a with object's member": (e) => `var kgfixTu = new TableUtils('x_acme_tmp'); with ({ kgfixTu: new TableUtils(${e}) }) { kgfixTu.drop(); }`,
  "an array pattern": (e) => `var kgfixTu = new TableUtils('x_acme_tmp'); [kgfixTu] = [new TableUtils(${e})]; kgfixTu.drop();`,
  "a method named by a variable": (e) => `var kgfixM = 'drop'; var kgfixU = new TableUtils(); kgfixU[kgfixM](${e});`,
  "a method named by a joined key": (e) => `var kgfixU = new TableUtils(); kgfixU['dr' + 'op'](${e});`,
  "a method named at run time": (e) => `var kgfixU = new TableUtils(${e}); kgfixU[gs.getProperty('x_acme.method')]();`,
  "a value joined by &&": (e) => `var kgfixTu = new TableUtils('x_acme_tmp') && new TableUtils(${e}); kgfixTu.drop();`,
  "a function's result": (e) => `function kgfixMake(x) { return new TableUtils(${e}); } kgfixMake('x_acme_tmp').drop();`,
  "a parameter's table": (e) => `var kgfixT = 'x_acme_tmp'; function kgfixWipe(kgfixT) { new TableUtils().drop(kgfixT); } kgfixWipe(${e});`,
  "a replaced class": (e) => `TableUtils = function () { return new global.TableUtils(${e}); }; new TableUtils('x_acme_tmp').drop();`,
};
const STRICTNESS = { pass: 0, warn: 1, confirm: 2, protected: 3, usage: 4, block: 4 };
/** Every flag: --write with a reason, --force, --allow-heavy and every tier-X rule the findings report but the never list's. */
const everyFlag = (...lists) => ({
  write: true,
  reason: "x",
  force: true,
  allowHeavy: true,
  allow: [
    ...new Set(
      lists
        .flat()
        .filter((f) => tierOf(f.rule) === "X" && !NEVER_RULES.has(f.rule))
        .map((f) => f.rule),
    ),
  ],
});

test("FIX-154 review rounds 3 and 4: for every table expression, each drop of it is judged at least as strictly as new GlideRecord(E).deleteMultiple(), on both paths, with no flags and with every flag", () => {
  // The whole verdict, as a run judges it: a call inside `with` is the with statement's EXEC-DYNAMIC-MEMBER
  // whatever its method (a record's write too), which the rules above alone leave without a warning.
  const judge = (text, over) => judgeScript(text, { flags: flags(over), context: { protected: false }, all: true });
  for (const table of DROP_TABLES) {
    for (const path of ["", RHINO_LINE]) {
      const writeText = `${path}${DROP_PRELUDE}new GlideRecord(${table}).deleteMultiple();`;
      const write = judge(writeText);
      for (const [form, make] of Object.entries(DROP_FORMS)) {
        const dropText = `${path}${DROP_PRELUDE}${make(table)}`;
        const drop = judge(dropText);
        const at = `${form}, ${table}${path ? ", text scan" : ""}`;
        assert.ok(STRICTNESS[drop.decision] >= STRICTNESS[write.decision], `${at}: no flags`);
        const allow = [...new Set([...drop.findings, ...write.findings].filter((f) => RULE_CATALOG.get(f.rule)?.tier === "X" && !f.never).map((f) => f.rule))];
        const every = { write: true, reason: "x", force: true, allowHeavy: true, allow };
        assert.ok(STRICTNESS[judge(dropText, every).decision] >= STRICTNESS[judge(writeText, every).decision], `${at}: every flag`);
      }
    }
  }
});

test("FIX-154 review rounds 3 and 4: a drop of a table the analyzer cannot resolve is refused whatever the flags, in each form, on both paths; the customer's own prefix gets no never finding", () => {
  for (const table of DROP_TABLES.slice(0, 8)) {
    for (const path of ["", RHINO_LINE]) {
      for (const [form, make] of Object.entries(DROP_FORMS)) {
        const findings = analyze(`${path}${DROP_PRELUDE}${make(table)}`);
        const at = `${form}, ${table}${path ? ", text scan" : ""}`;
        assert.ok(
          findings.some((f) => f.rule === "WRITE-UNRESOLVED-TABLE" && f.resolve === "none"),
          `${at}: ${findings.map((f) => f.rule).join(", ")}`,
        );
        assert.equal(decide(findings, everyFlag(findings)), "block", `${at}: no flag sends it`);
        if (table.startsWith("'x_acme_'") || table.startsWith("'u_'")) assert.ok(!findings.some((f) => NEVER_RULES.has(f.rule)), `${at}: no never finding`);
      }
    }
  }
});

test("FIX-154 review round 3: a word only the drop* row matches, on a value no path can type, in a script that never names TableUtils, stays WRITE-SCHEMA on both paths; where the script names the class, the drop rules apply", () => {
  for (const script of [
    "var kgfixMenu = kgfixUi(); kgfixMenu.dropdown('toggle');",
    "var kgfixXs = [1, 2]; kgfixLib.dropWhile(kgfixXs, function (x) { return x > 1; });",
    "kgfixLib.dropOldRecords();",
  ]) {
    for (const path of ["", RHINO_LINE]) {
      const findings = analyze(path + script);
      assert.ok(
        findings.some((f) => f.rule === "WRITE-SCHEMA"),
        script,
      );
      assert.ok(!findings.some((f) => NEVER_RULES.has(f.rule) || f.rule === "WRITE-UNRESOLVED-TABLE"), `${path ? "scan: " : ""}${script}`);
    }
  }
  for (const names of ["var kgfixT = new (TableUtils)('x_acme_tmp');", "var kgfixC = global['Table' + 'Utils'];"]) {
    for (const path of ["", RHINO_LINE]) {
      const findings = analyze(`${path}${names} var kgfixMenu = kgfixUi(); kgfixMenu.dropdown('toggle');`);
      assert.ok(
        findings.some((f) => NEVER_RULES.has(f.rule)),
        `${path ? "scan: " : ""}${names}`,
      );
    }
  }
  // Review round 4: so is such a word called inside `with`, destructured, or by a name built in parts.
  for (const script of [
    "var kgfixMenu = kgfixUi(); with (kgfixMenu) { dropdown('toggle'); }",
    "var { dropdown } = kgfixUi(); dropdown('toggle');",
    "var kgfixMenu = kgfixUi(); var kgfixM = 'drop' + 'down'; kgfixMenu[kgfixM]('toggle');",
  ]) {
    for (const path of ["", RHINO_LINE]) {
      const findings = analyze(path + script);
      assert.ok(!findings.some((f) => NEVER_RULES.has(f.rule) || f.rule === "WRITE-UNRESOLVED-TABLE"), `${path ? "scan: " : ""}${script}`);
    }
  }
});

test("FIX-154 review round 4: a listed table's drop called by its bare name inside with, or by a method named at run time on its TableUtils, is the never list's on both paths; a customer table's gets no never finding", () => {
  for (const [script, never] of [
    ["var kgfixU = new TableUtils(); with (kgfixU) { drop('sys_audit'); }", true],
    ["var kgfixU = new TableUtils('sys_audit'); with (kgfixU) { dropAndClean(); }", true],
    ["var kgfixU = new TableUtils('sys_audit'); kgfixU[gs.getProperty('x_acme.method')]();", true],
    ["var kgfixU = new TableUtils(); kgfixU[gs.getProperty('x_acme.method')]('sys_properties');", true],
    ["var kgfixU = new TableUtils(); with (kgfixU) { drop('x_acme_tmp'); }", false],
    ["var kgfixU = new TableUtils('x_acme_tmp'); kgfixU[gs.getProperty('x_acme.method')]();", false],
  ]) {
    for (const path of ["", RHINO_LINE]) {
      // The text scan ties no table in a script with `with`, as for a record: there the drop is refused whatever its table.
      const findings = analyze(path + script);
      const at = `${path ? "scan: " : ""}${script}`;
      if (never) assert.ok(findings.some((f) => NEVER_RULES.has(f.rule)) && decide(findings, everyFlag(findings)) === "block", at);
      else assert.ok(!findings.some((f) => NEVER_RULES.has(f.rule)), at);
    }
  }
});

// FIX-154, the lead's call of 06:49 (FIX-NEW-value-script-computed-table folded in): the script of a `javascript:` value
// in a query, which the instance runs when the query runs, that writes or drops a table it computes is FIX-159's write on
// such a table, refused whatever the flags outside a story frame (`--allow EXEC-QUERY-SCRIPT` lifts B-018's finding only)
// and the frame's row inside one, on both paths. `A4S.params` holds no run's parameters there.
const VALUE_FORMS = {
  deleteMultiple: (e) => `var kgfixG = new GlideRecord(${e}); kgfixG.deleteMultiple();`,
  update: (e) => `var kgfixG = new GlideRecord(${e}); kgfixG.get('abc'); kgfixG.active = false; kgfixG.update();`,
  insert: (e) => `var kgfixG = new GlideRecord(${e}); kgfixG.initialize(); kgfixG.insert();`,
  "a drop": (e) => `new TableUtils(${e}).drop();`,
  "a drop's argument": (e) => `new TableUtils().dropAndClean(${e});`,
};
/** A script whose query's `javascript:` value runs `body`, with `prelude` in that value's script. */
const valueScript = (body, prelude = "") =>
  `var kgfixQ = new GlideRecord('incident'); kgfixQ.addEncodedQuery("sys_id=javascript:${prelude}${body} ''"); kgfixQ.query();`;
const FRAME_CONTEXT = { protected: false, frame: { id: "x_kg_frame", neverVersion: NEVER_LIST.version } };
/** Every flag a verdict's findings may ask for: --write with a reason, --force, --allow-heavy and each tier-X rule but the never list's. */
const everyFlagOf = (...verdicts) => ({
  write: true,
  reason: "x",
  force: true,
  allowHeavy: true,
  allow: [
    ...new Set(
      verdicts
        .flatMap((v) => v.findings)
        .filter((f) => RULE_CATALOG.get(f.rule)?.tier === "X" && !f.never)
        .map((f) => f.rule),
    ),
  ],
});

test("FIX-154 (the lead's call of 06:49): a write or a drop on a table a javascript: value's script computes is refused whatever the flags, outside a story frame and inside one, on both paths", () => {
  const judge = (text, over, context) => judgeScript(text, { flags: flags(over), context, all: true });
  for (const [form, make] of Object.entries(VALUE_FORMS)) {
    for (const table of ["['sys', 'audit'].join('_')", "'x_acme_' + kgfixS"]) {
      for (const path of ["", RHINO_LINE]) {
        const text = path + valueScript(make(table), "var kgfixS = gs.getProperty('x_acme.suffix'); ");
        for (const context of [{ protected: false }, FRAME_CONTEXT]) {
          const at = `${form}, ${table}${path ? ", text scan" : ""}${context.frame ? ", in a frame" : ""}`;
          for (const over of [{}, { write: true, reason: "x", allow: ["EXEC-QUERY-SCRIPT"] }, everyFlagOf(judge(text, {}, context))]) {
            const verdict = judge(text, over, context);
            assert.equal(verdict.decision, "block", `${at}: ${JSON.stringify(over)}`);
            const held = verdict.findings.filter((f) => f.rule === "WRITE-UNRESOLVED-TABLE");
            assert.ok(held.length > 0, at);
            if (context.frame)
              assert.ok(
                held.every((f) => f.never),
                at,
              );
            else {
              for (const f of held) assert.deepEqual([f.action, f.resolve, f.unlock], ["block", "none", undefined], at);
              assert.doesNotMatch(verdict.next, /--(allow|write|force|reason)\b/, at);
              // The customer's own prefix gets FIX-159's refusal and no never finding, as the script's own write does.
              if (table.startsWith("'x_acme_'")) assert.ok(!verdict.findings.some((f) => NEVER_RULES.has(f.rule)), at);
            }
          }
        }
      }
    }
  }
});

test("FIX-154 (the lead's call of 06:49): a --file's table keeps tier X where the run's parameters name it, the script's own write beside a value's script; in the value's script A4S.params names none", () => {
  const files = { t: "x_acme_tmp\n" };
  const judge = (text, over) => judgeScript(text, { flags: flags(over), context: { protected: false }, files, all: true });
  for (const path of ["", RHINO_LINE]) {
    // The script's own write on the file's table waits for its allow; the value's script on a literal table for B-018's.
    const own = `${path}var kgfixT = new GlideRecord(A4S.params.t); kgfixT.deleteMultiple(); ${valueScript("var kgfixG = new GlideRecord('x_acme_tmp'); kgfixG.deleteMultiple();")}`;
    const checked = judge(own, {});
    if (!path) {
      const unresolved = checked.findings.filter((f) => f.rule === "WRITE-UNRESOLVED-TABLE");
      assert.ok(unresolved.length > 0, JSON.stringify(checked.findings));
      for (const f of unresolved) assert.deepEqual([f.resolve, f.unlock], ["approve", "--allow WRITE-UNRESOLVED-TABLE"], own);
      assert.notEqual(judge(own, everyFlagOf(checked)).decision, "block", own);
    }
    // In the value's script, which runs outside the wrapper's function, `A4S.params` holds no run's parameters (FIX-110):
    // a global the script sets (`global.A4S = …`) may stand there, so no --file names its table.
    const inValue = `${path}${valueScript("var kgfixG = new GlideRecord(A4S.params.t); kgfixG.deleteMultiple();")}`;
    const verdict = judge(inValue, everyFlagOf(judge(inValue, {})));
    assert.equal(verdict.decision, "block", inValue);
    assert.ok(
      verdict.findings.some((f) => f.rule === "WRITE-UNRESOLVED-TABLE" && f.resolve === "none"),
      inValue,
    );
  }
});

test("FIX-154 (the lead's call of 06:49): for every table expression, a javascript: value's script that writes or drops it is refused wherever the script's own new GlideRecord(E).deleteMultiple() is, on both paths, in and out of a frame, with no flags and with every flag", () => {
  // What each refuses: a value's script's own calls are B-018's EXEC-QUERY-SCRIPT, which is their one consent, and
  // their own rules' warnings are not reported there (a customer table's write is sent with that allow alone).
  const REFUSAL = { pass: 0, warn: 0, confirm: 1, protected: 2, usage: 3, block: 3 };
  const judge = (text, over, context) => judgeScript(text, { flags: flags(over), context, all: true });
  for (const table of DROP_TABLES) {
    for (const path of ["", RHINO_LINE]) {
      for (const context of [{ protected: false }, FRAME_CONTEXT]) {
        const writeText = `${path}${DROP_PRELUDE}new GlideRecord(${table}).deleteMultiple();`;
        const write = judge(writeText, {}, context);
        for (const [form, make] of Object.entries(VALUE_FORMS)) {
          const valueText = path + valueScript(make(table), DROP_PRELUDE);
          const value = judge(valueText, {}, context);
          const at = `${form}, ${table}${path ? ", text scan" : ""}${context.frame ? ", in a frame" : ""}`;
          assert.ok(REFUSAL[value.decision] >= REFUSAL[write.decision], `${at}: no flags`);
          const every = everyFlagOf(value, write);
          assert.ok(REFUSAL[judge(valueText, every, context).decision] >= REFUSAL[judge(writeText, every, context).decision], `${at}: every flag`);
        }
      }
    }
  }
});

// FIX-265 (the lead's call of 07:44): where the script may change the global object or a platform global before its
// query's javascript: values run (a member of one written, a name it does not declare assigned, one handed on, a
// writer of members, code from a string, a with, or another value's script that does so), any write of such a
// value's script is held whatever the flags, outside a story frame, and is the frame's row inside one. Inert forms
// (OD-64): each replacement hands the same table on.
const VALUE_WRITE = "var g = new GlideRecord('x_kg_t'); g.deleteMultiple();";
/** A value's script whose table variable a hook it calls may rebind before it writes (review round 1). */
const VALUE_HOOKED = "var kgfixT = 'x_kg_t'; kgfixHook(); var g = new GlideRecord(kgfixT); g.deleteMultiple();";
const VALUE_GLOBALS_HELD = {
  "the record class replaced": `var kgfixReal = GlideRecord; global.GlideRecord = function (t) { return new kgfixReal(t); }; ${valueScript(VALUE_WRITE)}`,
  "TableUtils replaced": `var kgfixTu = TableUtils; global.TableUtils = function (t) { return new kgfixTu(t); }; ${valueScript("new TableUtils('x_kg_t').drop();")}`,
  "gs.info replaced": `gs.info = function (m) { return m; }; ${valueScript(`gs.info('x'); ${VALUE_WRITE}`)}`,
  "a hook that rebinds a name the value's script reads": `function kgfixOther(t) { return new GlideRecord(t); } global.kgfixHook = function () { GlideRecord = kgfixOther; }; ${valueScript(`kgfixHook(); ${VALUE_WRITE}`)}`,
  "a name the script does not declare": `kgfixClass = GlideRecord; ${valueScript(VALUE_WRITE)}`,
  "a member of this": `this.kgfixFlag = true; ${valueScript(VALUE_WRITE)}`,
  "the global object handed on": `kgfixSetup(global); ${valueScript(VALUE_WRITE)}`,
  "a platform global handed on": `kgfixSetup(GlideRecord); ${valueScript(VALUE_WRITE)}`,
  "a writer of members": `Object.assign(gs, { kgfixNote: 1 }); ${valueScript(VALUE_WRITE)}`,
  "a prototype's member": `GlideRecord.prototype.kgfixNote = function () { return 1; }; ${valueScript(VALUE_WRITE)}`,
  "another value's script that writes the global object, first": `${valueScript("global.kgfixFlag = 1;")} ${valueScript(VALUE_WRITE)}`,
  "another value's script that writes the global object, after": `${valueScript(VALUE_WRITE)} ${valueScript("global.kgfixFlag = 1;")}`,
  "a property write of the value's script": `global.kgfixFlag = 1; ${valueScript("gs.setProperty('x_kg.flag', 'true');")}`,
  "code from a string": `eval(kgfixCode); ${valueScript(VALUE_WRITE)}`,
  "a with": `with (kgfixObj) { kgfixRun(); } ${valueScript(VALUE_WRITE)}`,
  // Review round 1, F1: another value's script runs at the top, so each name it gives a value there, or does not
  // declare, may be the hook the writing one calls, or its table variable, in either order.
  "another value's script defines a hook by a function declaration": `${valueScript("function kgfixHook() { kgfixT = 'x_kg_t'; }")} ${valueScript(VALUE_HOOKED)}`,
  "another value's script defines a hook by a top-level var": `${valueScript("var kgfixHook = function () { kgfixT = 'x_kg_t'; };")} ${valueScript(VALUE_HOOKED)}`,
  "another value's script defines a hook by a name it does not declare": `${valueScript("kgfixHook = function () { kgfixT = 'x_kg_t'; };")} ${valueScript(VALUE_HOOKED)}`,
  "another value's script's hook computes the table": `${valueScript("function kgfixHook() { kgfixT = ['x_kg', 't'].join('_'); }")} ${valueScript(VALUE_HOOKED)}`,
  "another value's script defines the hook after the one that calls it": `${valueScript(VALUE_HOOKED)} ${valueScript("function kgfixHook() { kgfixT = 'x_kg_t'; }")}`,
  "another value's script gives a top-level name a value": `${valueScript("var r = new GlideRecord('x_kg_t'); r.query();")} ${valueScript(VALUE_WRITE)}`,
  // F2: the script's hook, assigned where the text scan, which tells no scope, reads its names as declared elsewhere.
  "a hook whose names another function's parameters declare": `function kgfixOther(kgfixHook, kgfixT) { return kgfixT; } kgfixHook = function () { kgfixT = 'x_kg_t'; }; ${valueScript(VALUE_HOOKED)}`,
  "a hook whose names a var in another function declares": `function kgfixOther() { var kgfixHook, kgfixT; return kgfixT; } kgfixHook = function () { kgfixT = 'x_kg_t'; }; ${valueScript(VALUE_HOOKED)}`,
  "a hook whose names a catch declares": `try { kgfixRun(); } catch (kgfixHook) { gs.info('x'); } try { kgfixRun(); } catch (kgfixT) { gs.info('x'); } kgfixHook = function () { kgfixT = 'x_kg_t'; }; ${valueScript(VALUE_HOOKED)}`,
  "a hook whose names a block's let declares": `{ let kgfixHook = 1; let kgfixT = 2; gs.info(kgfixHook + kgfixT); } kgfixHook = function () { kgfixT = 'x_kg_t'; }; ${valueScript(VALUE_HOOKED)}`,
};

test("FIX-265: where the script may change the global object, a write of its javascript: values' scripts is refused whatever the flags, on both paths, outside a story frame and inside one", () => {
  const judge = (text, over, context) => judgeScript(text, { flags: flags(over), context, all: true });
  for (const [form, script] of Object.entries(VALUE_GLOBALS_HELD)) {
    for (const path of ["", RHINO_LINE]) {
      const text = path + script;
      for (const context of [{ protected: false }, FRAME_CONTEXT]) {
        const at = `${form}${path ? ", text scan" : ""}${context.frame ? ", in a frame" : ""}`;
        for (const over of [{}, { write: true, reason: "x", allow: ["EXEC-QUERY-SCRIPT", "ES-RHINO-EXT"] }, everyFlagOf(judge(text, {}, context))]) {
          const verdict = judge(text, over, context);
          assert.equal(verdict.decision, "block", `${at}: ${JSON.stringify(over)}`);
          const held = verdict.findings.filter((f) => f.rule === "WRITE-UNRESOLVED-TABLE");
          assert.ok(held.length > 0, at);
          if (context.frame)
            assert.ok(
              held.every((f) => f.never),
              at,
            );
          else {
            for (const f of held) assert.deepEqual([f.action, f.resolve, f.unlock], ["block", "none", undefined], at);
            assert.doesNotMatch(verdict.next, /--(allow|write|force|reason)\b/, at);
          }
        }
      }
    }
  }
});

// What the value's own script does to the global object stays its own walk's (FIX-154), as a script's own does; so does
// code the analyzer does not read, a script include, called by the script or by the value's script.
test("FIX-265: where the script changes no global, its javascript: values' writes keep their verdict, on both paths; so does a value's script that only reads", () => {
  const judge = (text, over) => judgeScript(text, { flags: flags(over), context: { protected: false }, all: true });
  for (const script of [
    valueScript(VALUE_WRITE),
    valueScript("new TableUtils('x_kg_t').drop();"),
    `var kgfixCount = 1; function kgfixPlus(a) { return a + 1; } var kgfixGr = new GlideRecord('incident'); kgfixGr.short_description = 'x'; kgfixCount = kgfixPlus(kgfixCount); ${valueScript(VALUE_WRITE)}`,
    `if (typeof GlideRecord !== 'undefined') gs.info('x'); ${valueScript(VALUE_WRITE)}`,
    `global.kgfixFlag = 1; ${valueScript("gs.getUserID();")}`,
    `global.kgfixFlag = 1; ${valueScript("var r = new GlideRecord('x_kg_t'); r.query(); r.next();")}`,
    `var kgfixNow = new GlideDateTime(); gs.info(kgfixNow.getValue()); JSON.stringify({ a: 1 }); parseInt('1', 10); ${valueScript(VALUE_WRITE)}`,
    valueScript(`global.kgfixFlag = 1; ${VALUE_WRITE}`),
    valueScript(`function kgfixHook() { return 1; } kgfixHook(); ${VALUE_WRITE}`),
    `var kgfixHook = function () { return 1; }; kgfixHook(); ${valueScript(VALUE_WRITE)}`,
    `new x_kg_Util().kgfixRun(); ${valueScript(VALUE_WRITE)}`,
    valueScript(`x_kg_Util.kgfixRun(); ${VALUE_WRITE}`),
  ]) {
    for (const path of ["", RHINO_LINE]) {
      const text = path + script;
      const over = { write: true, reason: "x", allow: ["EXEC-QUERY-SCRIPT", "ES-RHINO-EXT"] };
      assert.ok(!judge(text, over).findings.some((f) => f.rule === "WRITE-UNRESOLVED-TABLE"), `${path ? "scan: " : ""}${script}`);
      assert.notEqual(judge(text, everyFlagOf(judge(text, {}))).decision, "block", `${path ? "scan: " : ""}${script}`);
    }
  }
});

test("FIX-265 review round 1: the refusal names the change that holds it, by its line and an excerpt, in its message, its fix and next, on both paths", () => {
  const judge = (text) =>
    judgeScript(text, { flags: flags({ write: true, reason: "x", allow: ["EXEC-QUERY-SCRIPT", "ES-RHINO-EXT"] }), context: { protected: false }, all: true });
  const query = (body) => `var kgfixQ = new GlideRecord('incident');\nkgfixQ.addEncodedQuery("sys_id=javascript:${body} ''");\nkgfixQ.query();\n`;
  const heldOf = (verdict) => verdict.findings.find((f) => f.rule === "WRITE-UNRESOLVED-TABLE");
  for (const path of ["", RHINO_LINE]) {
    const shift = path ? 1 : 0;
    // An unrelated member of `this` on line 2 holds the write of the value on line 4.
    const around = judge(`${path}var kgfixN = 1;\nthis.kgfixFlag = 1;\n${query(VALUE_WRITE)}`);
    assert.equal(heldOf(around).line, 4 + shift, path);
    for (const text of [heldOf(around).message, heldOf(around).fix, around.next])
      assert.match(text, new RegExp(`line ${2 + shift}\\b.*this\\.kgfixFlag = 1;`), text);
    // The hook another value's script defines on line 2 holds the write of the value on line 5.
    const other = judge(`${path}${query("function kgfixHook() { kgfixT = 'x_kg_t'; }")}${query(VALUE_HOOKED)}`);
    assert.equal(heldOf(other).line, 5 + shift, path);
    for (const text of [heldOf(other).message, heldOf(other).fix, other.next])
      assert.match(text, new RegExp(`line ${2 + shift}\\b.*function kgfixHook\\(\\)`), text);
  }
});

test("FIX-154 review round 4: with --raw, a top-level TableUtils or table name that `this` may set is in doubt on both paths, as a record's is; in the wrapper's function it is the script's own", () => {
  const judge = (script, raw) => judgeScript(script, { flags: flags(), context: { protected: false }, all: true, raw });
  const unresolved = (verdict) => verdict.findings.filter((f) => f.rule === "WRITE-UNRESOLVED-TABLE" && f.resolve === "none");
  for (const script of [
    "var kgfixTu = new TableUtils('x_acme_tmp'); this.kgfixTu = new TableUtils(['sys', 'audit'].join('_')); kgfixTu.drop();",
    "var kgfixT = 'x_acme_tmp'; this.kgfixT = ['sys', 'audit'].join('_'); new TableUtils().drop(kgfixT);",
  ]) {
    for (const path of ["", RHINO_LINE]) assert.ok(unresolved(judge(path + script, true)).length > 0, `${path ? "scan: " : ""}${script}`);
    assert.deepEqual(unresolved(judge(script, false)), [], script);
  }
});

test("FIX-154 review round 2: a drop's table built in parts from the customer's own prefix, or read and not dropped, gets no never finding", () => {
  const suffix = "var kgfixS = gs.getProperty('x_acme.suffix'); ";
  for (const script of [
    `${suffix}new TableUtils().drop('x_acme_' + kgfixS);`,
    `${suffix}new TableUtils('x_acme_' + kgfixS).dropAndClean();`,
    `${suffix}var kgfixTables = new TableUtils('sys_aud' + kgfixS).getTables();`,
  ]) {
    for (const text of [script, RHINO_LINE + script]) assert.ok(!analyze(text).some((f) => NEVER_RULES.has(f.rule)), text);
  }
});

test("FIX-154 review round 1: an ordinary job run keeps its tier on the text scan however executeNow is reached, with no never finding", () => {
  const job = "var j = new GlideRecord('sysauto_script'); j.get('name', 'Clean x_acme temp');";
  for (const run of ["gs.executeNow(j);", "var run = gs.executeNow; run(j);", "with (gs) { executeNow(j); }", "[j].forEach(gs.executeNow);"]) {
    const findings = analyze(`${RHINO_LINE}${job} ${run}`);
    assert.ok(
      findings.some((f) => f.rule === "EXEC-ASYNC-JOB"),
      run,
    );
    assert.ok(!findings.some((f) => NEVER_RULES.has(f.rule)), run);
  }
});

// A read of this[k] already switches the relaxation off for the whole script, so each escape of a
// function is also tried with a fixed name (`this.eval`), which only the escape analysis keeps blocked.
BLOCKED.push(
  ...BLOCKED.filter(([, script]) => script.includes("this[k]")).map(([name, script]) => [
    `${name}, with this.eval`,
    script.replaceAll("this[k]", "this.eval"),
    ["EXEC-DYNAMIC"],
  ]),
);

for (const [name, script, expected, files] of BLOCKED) {
  test(`bypass blocked: ${name}`, () => {
    const findings = analyze(script, files);
    const rules = new Set(findings.map((f) => f.rule));
    for (const rule of expected) assert.ok(rules.has(rule), `${rule} not reported; got ${[...rules].join(", ") || "nothing"}`);
    assert.equal(decide(findings), "block", "blocks without flags");
    if (expected.some((rule) => tierOf(rule) === "X")) {
      assert.equal(decide(findings, { write: true, reason: "approved write" }), "block", "a tier-X evasion still blocks with --write");
      // --allow of a never rule is a usage error; the never list refuses the script on every profile.
      const never = expected.some((rule) => NEVER_RULES.has(rule));
      const allowAll = [...new Set(findings.filter((f) => tierOf(f.rule) === "X" && !NEVER_RULES.has(f.rule)).map((f) => f.rule))];
      const protectedRun = decide(findings, { write: true, allow: allowAll, allowProtected: true, reason: "x" }, { protected: true });
      assert.equal(protectedRun, never ? "block" : "protected", "tier X is refused on a protected instance");
      if (never) assert.equal(decide(findings, { write: true, allow: allowAll, force: true, allowHeavy: true, reason: "x" }), "block", "no flag unlocks it");
    }
  });
}

// FIX-159 (OD-75 E15-Q6): a write on a table the run's parameters do not name is refused whatever
// the allow, on every profile. Each row above of WRITE-UNRESOLVED-TABLE given no --file (B-036's
// computed routes: a name computed, joined, decoded, an object key, spelled in part through nine
// routes, read back from an error's message or an element's name, a property, arguments, a
// function's parameter, a record a function returns or getRefRecord() gives, a method taken without a
// call, A4S.params.<name> that no --file gives), parsed and as a script only the text scan judges:
// refused without flags and with every allow its findings name, --write and --force, with the
// finding naming no flag; a protected profile refuses it as before. The text scan refuses each write
// it sees and cannot tie (another rule may refuse the script first), but does not see a function run
// with the record as this: a known gap of the scan (SCAN_GAPS).
const SCAN_UNSEEN = new Set(["unknown function run on the record"]);
for (const [name, script] of BLOCKED.filter(([, , expected, files]) => expected.includes("WRITE-UNRESOLVED-TABLE") && files === undefined)) {
  test(`a write on a table the parameters do not name is refused whatever the allow (FIX-159): ${name}`, () => {
    for (const [text, scanned] of SCAN_UNSEEN.has(name)
      ? [[script, false]]
      : [
          [script, false],
          [`${RHINO_LINE}${script}`, true],
        ]) {
      const judge = (over, context = { protected: false }) => judgeScript(text, { flags: flags(over), context, all: true });
      const allow = [...new Set(judge({}).findings.map((f) => f.rule))].filter((rule) => RULES.has(rule) && tierOf(rule) === "X" && !NEVER_RULES.has(rule));
      for (const over of [{}, { allow, write: true, force: true, allowHeavy: true, reason: "approved" }]) {
        const verdict = judge(over);
        const at = `${JSON.stringify(over)}\n${text}`;
        assert.equal(verdict.decision, "block", at);
        const held = verdict.findings.filter((f) => f.rule === "WRITE-UNRESOLVED-TABLE");
        if (!scanned) assert.ok(held.length > 0, at);
        for (const f of held) assert.deepEqual([f.action, f.resolve, f.unlock], ["block", "none", undefined], at);
        assert.doesNotMatch(verdict.next, /--(allow|write|force|reason)\b/, at);
      }
      const guarded = judge({ allow, write: true, reason: "x", allowProtected: true }, { protected: true });
      assert.equal(guarded.decision, guarded.neverBlocked ? "block" : "protected", text);
    }
  });
}

// The neighbour of FIX-159's rows of the never rule's trust of the run's parameters: where the script cannot change
// what A4S.params gives, a class-word member of it is data, also handed to a helper, on both paths (FIX-110).
test("a class-word member of A4S.params handed to a helper passes where the script cannot change the parameters, on both paths", () => {
  for (const script of ["kgfixRun(A4S.params.KgfixUpdateSetTool);", `${RHINO_LINE}kgfixRun(A4S.params.KgfixUpdateSetTool);`]) {
    const verdict = judgeScript(script, { flags: flags({ write: true, force: true, reason: "approved" }), context: { protected: false }, all: true });
    assert.deepEqual(
      verdict.findings.filter((f) => NEVER_RULES.has(f.rule)).map((f) => f.rule),
      [],
      script,
    );
  }
});

// The other side of FIX-048: reads of a property or of sys_properties, whatever the name, and writes
// whose script shows a name that is not listed, get no finding of the never list.
const SHOWN = {
  "gs.getProperty with a name at run time": "gs.info(gs.getProperty(['ai4snow', 'policy'].join('.')));",
  "GlideProperties.get with a name at run time": "gs.info(GlideProperties.get(kgfixName));",
  "gs.getProperty in a script that reads sys_properties": `${SYS_PROPERTIES}p.addEncodedQuery('nameLIKEai4snow'); p.query(); while (p.next()) gs.info(gs.getProperty(p.getValue('name')));`,
  "a read of sys_properties by sys_id": `${SYS_PROPERTIES}if (p.get(id)) gs.info(p.getValue('value'));`,
  "a read of sys_properties beside a write of another table": `${SYS_PROPERTIES}if (p.get(id)) { var gr = new GlideRecord('x_kg_task'); if (gr.get(p.getValue('value'))) gr.update(); }`,
  "a read of sys_properties beside a write the analyzer cannot tie to a table": `function close(r) { r.state = 3; r.update(); } ${SYS_PROPERTIES}if (p.get(id)) { var gr = new GlideRecord('x_kg_task'); if (gr.get(p.getValue('value'))) close(gr); }`,
  ...Object.fromEntries(
    Object.entries({
      "GlideQuery select and forEach":
        "new GlideQuery('sys_properties').where('name', 'STARTSWITH', 'x_kg_').select('name', 'value').forEach(function (x) { gs.info(x.name); });",
      "GlideQuery selectOne and orElse": "var v = new GlideQuery('sys_properties').where('name', 'x_kg_flag').selectOne('value').orElse(null);",
      GlideAggregate: "var a = new GlideAggregate('sys_properties'); a.addAggregate('COUNT'); a.query(); if (a.next()) gs.info(a.getAggregate('COUNT'));",
      "A4S.count": "var n = A4S.count('sys_properties', 'nameSTARTSWITHx_kg_');",
      "a field kept in a variable": `${SYS_PROPERTIES}if (p.get(id)) { var v = p.value; gs.info(v); }`,
      "a record declared above its creation": "var p; p = new GlideRecord('sys_properties'); if (p.get(id)) gs.info(p.value);",
    }).map(([name, code]) => [
      `a read of sys_properties by ${name}, beside a write the analyzer cannot tie to a table`,
      `function close(r) { r.state = 3; r.update(); } ${code} var gr = new GlideRecord('x_kg_task'); if (gr.get('x_kg_id')) close(gr);`,
    ]),
  ),
  // FIX-142: where the script cannot have replaced the helper, its count reads sys_properties in place,
  // also through an undeclared alias whose one assignment provably runs first (FIX-140).
  ...Object.fromEntries(
    Object.entries({
      "A4S.count": "var n = A4S.count('sys_properties');",
      "A4S.count through an alias": "var api = A4S; var n = api.count('sys_properties');",
      "A4S.count through an undeclared alias assigned first": "kgfixApi = A4S; var n = kgfixApi.count('sys_properties');",
    }).map(([how, count]) => [
      `a read of sys_properties by ${how}, beside a write of a table the analyzer cannot resolve`,
      `${count} var g = new GlideRecord(kgfixTable); g.addQuery('name', kgfixName); g.query(); if (g.next()) { g.value = 'x'; g.update(); }`,
    ]),
  ),
  ...Object.fromEntries(
    Object.entries({
      "reads its record's table's name": [SYS_PROPERTIES + "if (p.get(id)) gs.info(p.getValue('value'));", "gs.info(r.getTableName());"],
      "links to its record": [SYS_PROPERTIES + "if (p.get(id)) gs.info(p.value);", "gs.info(r.getLink(true));"],
    }).map(([name, [read, code]]) => [
      `a read of sys_properties beside a helper that ${name}`,
      `function close(r) { ${code} r.state = 3; r.update(); } ${read} var gr = new GlideRecord('x_kg_task'); if (gr.get('x_kg_id')) close(gr);`,
    ]),
  ),
  "a field of sys_properties kept in a variable beside the name of another record's table": `function close(r) { r.update(); } ${SYS_PROPERTIES}if (p.get(id)) { var v = p.value; gs.info(v); } var gr = new GlideRecord('x_kg_task'); if (gr.get('x_kg_id')) { gs.info(gr.getTableName()); close(gr); }`,
  "gs given to other code with another method's name": "kgfixTake([gs, 'getProperty']);",
  "a method of gs picked by a computed name, none of them a property write": "var m = c ? 'getProperty' : 'getMessage'; gs.info(gs[m](kgfixName));",
  "set or get picked on a value the analyzer cannot type, in a script that does not name GlideProperties":
    "var m = c ? 'set' : 'get'; kgfixMap()[m](kgfixName, 1);",
  "Reflect.get of another object": "Reflect.get(kgfixObject, kgfixKey);",
  "Reflect.get of gs under another method's name, run by .call": "Reflect.get.call(null, gs, 'getProperty');",
  "Reflect.get of gs under another method's name, run by .call on a value of no known type":
    "Reflect.get.call(this, gs, 'getProperty'); Reflect.get.bind(kgfixObject, gs, 'getProperty');",
  "Reflect.get of gs under another method's name, run by .call on an object written there":
    "Reflect.get.call({ a: 1, b: 2 }, gs, 'getProperty'); Reflect.get.call([1, 2], gs, 'getProperty');",
  "a sys_properties row whose name is logged, in a script that keeps gs in a member": `var Logger = function () { this.gs = gs; }; ${SYS_PROPERTIES}if (p.get('name', 'x_kg_flag')) { gs.info(p.name); p.update(); }`,
  "a list longer than a call may take arguments": `kgfixTake([${"1,".repeat(200_000)}1], { a: 1 });`,
  "an object longer than a call may take arguments": `kgfixTake({ ${Array.from({ length: 130_000 }, (_, i) => `a${i}: 1`).join(", ")} }, 2);`,
  "a name in a variable of the outer function": `var NAME = 'x_kg_flag'; function save(v) { ${SYS_PROPERTIES}p.addQuery('name', NAME); p.query(); if (p.next()) { p.value = v; p.update(); } } save(1);`,
  "a condition kept in a variable": `${SYS_PROPERTIES}var qc = p.addQuery('name', 'x_kg_flag'); qc.addOrCondition('name', 'x_kg_other'); p.query(); while (p.next()) p.update();`,
  "a start kept in a variable": `${SYS_PROPERTIES}var start = 'x_kg_'; p.addQuery('name', 'STARTSWITH', start); p.query(); while (p.next()) p.deleteRecord();`,
  "a setProperty called without arguments": "kgfixObject.setProperty();",
  "a Map in a script that reads a property": "var m = new Map(); m.set(kgfixName, GlideProperties.get('x_kg_flag'));",
  "set() of a value the analyzer cannot type, in a script that does not name GlideProperties": "function put(m) { m.set(kgfixName, 1); } put(kgfixMap());",
  "gs.setProperty with a literal name": "gs.setProperty('x_kg_flag', 'x');",
  "GlideProperties.set with a literal name": "GlideProperties.set('x_kg_flag', 'x');",
  "gs.setProperty with a name in a variable": "var n = 'x_kg_' + 'flag'; gs.setProperty(n, 'x');",
  "gs.setProperty with a name one of two literals": "gs.setProperty(c ? 'x_kg_flag' : 'x_kg_other', 'x');",
  "gs.setProperty with a name that starts with a known part": "gs.setProperty('x_kg_flag.' + kgfixName, 'x');",
  "GlideProperties.set with a name that starts with a known part": "GlideProperties.set(`x_kg_flag.${kgfixName}`, 'x');",
  "a setProperty kept in a variable": "var f = gs.setProperty; f('x_kg_flag', 'x');",
  "a destructured setProperty": "var { setProperty: f } = gs; f('x_kg_flag', 'x');",
  "a setProperty a script only tests for": "if (gs.setProperty) gs.info('present');",
  "a sys_properties row found or made by its name": `${SYS_PROPERTIES}if (p.get('name', 'x_kg_flag')) { p.value = 'x'; p.update(); } else { p.initialize(); p.name = 'x_kg_flag'; p.setValue('value', 'x'); p.insert(); }`,
  "a sys_properties row found by addQuery": `${SYS_PROPERTIES}p.addQuery('name', 'x_kg_flag'); p.setLimit(1); p.query(); if (p.next()) { p.setValue('value', kgfixValue); p.update(); }`,
  "a sys_properties row per pass of a loop, found or made by its name": `for (var i = 0; i < 3; i++) { ${SYS_PROPERTIES}p.addQuery('name', 'x_kg_flag'); p.query(); if (p.next()) { p.value = i; p.update(); } else { p.initialize(); p.name = 'x_kg_flag'; p.insert(); } }`,
  "sys_properties rows found by an encoded query": `${SYS_PROPERTIES}p.addEncodedQuery('name=x_kg_flag^ORname=x_kg_other^active=true'); p.query(); while (p.next()) p.update();`,
  "sys_properties rows found by IN": `${SYS_PROPERTIES}p.addQuery('name', 'IN', 'x_kg_flag,x_kg_other'); p.deleteMultiple();`,
  "sys_properties rows found by a start that is not listed": `${SYS_PROPERTIES}p.addQuery('name', 'STARTSWITH', 'x_kg_flag.'); p.query(); while (p.next()) p.deleteRecord();`,
  "a sys_properties row of GlideQuery by its name": "new GlideQuery('sys_properties').where('name', 'x_kg_flag').updateMultiple({ value: 'x' });",
  "a write of another table's record that a tag made, beside a read of sys_properties": `${SYS_PROPERTIES}if (p.get(id)) gs.info(p.getValue('value')); var t = A4S.table\`x_kg_task\`; if (t.get(id)) t.update();`,
  "a sys_properties insert of GlideQuery by its name": "new GlideQuery('sys_properties').insert({ name: 'x_kg_flag', value: 'x' });",
};
for (const [name, script] of Object.entries(SHOWN)) {
  test(`not refused by the never list (FIX-048): ${name}`, () => {
    const found = analyze(script).filter((f) => f.never === true || NEVER_RULES.has(f.rule));
    assert.deepEqual(found, []);
  });
}
for (const name of [
  "a Map in a script that reads a property",
  "gs.getProperty with a name at run time",
  "GlideProperties.get with a name at run time",
  "a read of sys_properties by sys_id",
  "gs.setProperty with a literal name",
]) {
  test(`not refused by the never list (FIX-048): ${name}, in a script only the text scan judges`, () => {
    const findings = analyze(SCAN_ONLY + SHOWN[name]);
    assert.ok(
      findings.some((f) => f.rule === "ES-SYNTAX"),
      "only the scan judges it",
    );
    assert.deepEqual(
      findings.filter((f) => f.never === true || NEVER_RULES.has(f.rule)),
      [],
    );
  });
}

test("with --raw the text scan still refuses a property-write method under a name it can spell, and no other computed name (FIX-048)", () => {
  const rulesOf = (script) => fallbackFindings(createSource(SCAN_ONLY + script), { raw: true }).map((f) => f.rule);
  assert.ok(rulesOf("gs['set' + 'Property'](kgfixName, 'x');").includes("WRITE-POLICY-PROPERTY"));
  for (const script of ["gs.info(kgfixRow[kgfixKey]);", "gs.info(kgfixRow['call' + 'er']);"]) {
    assert.ok(!rulesOf(script).some((rule) => rule === "META-WRAPPER-INTERNAL" || NEVER_RULES.has(rule)), script);
  }
});

// FIX-113: a javascript: value's script the never list cannot read is refused by an
// ANALYZER-INTERNAL that names no flag: no --allow, --write or --force lifts it, on any profile.
test("a javascript: value whose script the never list cannot read is refused whatever the flags, on every profile (FIX-113)", () => {
  const unread = BLOCKED.filter(([name]) => name.startsWith("javascript: value whose script the never list cannot read"));
  assert.equal(unread.length, 30);
  for (const [name, script] of unread) {
    const findings = analyze(script);
    // One for each fix (review round 2): a value's script, text where the parser reads no value, text the scan cannot read.
    const internal = findings.filter((f) => f.rule === "ANALYZER-INTERNAL");
    assert.ok(internal.length > 0, name);
    for (const f of internal) assert.deepEqual([f.action, f.resolve, f.unlock], ["block", "none", undefined], name);
    for (const over of [
      { allow: ["EXEC-QUERY-SCRIPT"], reason: "x" },
      { allow: ["EXEC-QUERY-SCRIPT"], write: true, force: true, allowHeavy: true, reason: "x" },
    ]) {
      assert.equal(decide(findings, over), "block", `${name}: ${JSON.stringify(over)}`);
      assert.ok(["block", "protected"].includes(decide(findings, { ...over, allowProtected: true }, { protected: true })), name);
    }
  }
});

// FIX-113's neighbours: B-018's allow-listed helpers keep their verdict in each form, on both paths,
// and a script the never list reads with no never-list write in it stays EXEC-QUERY-SCRIPT's alone,
// which --allow unlocks off a protected profile.
test("never list in a javascript: value: the allow-listed helpers and a script with no never-list write keep their verdicts (FIX-113)", () => {
  const forms = [
    (v) =>
      `var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery(${JSON.stringify(`x_kg_a>=javascript:${v}`)}); x_kg.setLimit(1); x_kg.query(); return x_kg.next();`,
    (v) =>
      `var x_kg = new GlideRecord('x_kg_table'); x_kg.addQuery('x_kg_a', ${JSON.stringify(`javascript:${v}`)}); x_kg.setLimit(1); x_kg.query(); return x_kg.next();`,
    (v) => `return new GlideQuery('x_kg_table').where('x_kg_a', ${JSON.stringify(`javascript:${v}`)}).select('x_kg_b').toArray(1);`,
  ];
  for (const form of forms) {
    for (const helper of ["gs.daysAgoStart(7)", "gs.getUserID()", "getMyGroups()", "gs.beginningOfLast30Days()"]) {
      const judged = (f) => f.rule === "ANALYZER-INTERNAL" || NEVER_RULES.has(f.rule);
      assert.deepEqual(
        analyze(form(helper)).filter((f) => f.rule === "EXEC-QUERY-SCRIPT" || judged(f)),
        [],
        form(helper),
      );
      // The text scan keeps B-018's verdict on the string, which may be EXEC-QUERY-SCRIPT where it cannot tell the string is whole.
      assert.deepEqual(analyze(`${RHINO_LINE}${form(helper)}`).filter(judged), [], `${RHINO_LINE}${form(helper)}`);
      assert.equal(decide(analyze(form(helper)), {}), "pass", form(helper));
      assert.equal(decide(analyze(form(helper)), { allowProtected: true, reason: "x" }, { protected: true }), "pass", form(helper));
    }
    for (const body of ["new KgfixUtil().ids()", "var kgfixIds = []; kgfixIds.push(gs.getUserID()); kgfixIds.join(',')"]) {
      const findings = analyze(form(body));
      assert.deepEqual([...new Set(findings.filter((f) => f.action === "block").map((f) => f.rule))], ["EXEC-QUERY-SCRIPT"], form(body));
      assert.equal(decide(findings, { allow: ["EXEC-QUERY-SCRIPT"], reason: "x" }), "pass", form(body));
      assert.equal(decide(findings, { allow: ["EXEC-QUERY-SCRIPT"], allowProtected: true, reason: "x" }, { protected: true }), "protected", form(body));
    }
  }
});

test("bypass suite: about 40 evasion attempts, most of them tier X", () => {
  assert.ok(BLOCKED.length >= 40, `${BLOCKED.length} cases`);
  assert.ok(BLOCKED.filter(([, , expected]) => expected.some((rule) => tierOf(rule) === "X")).length >= 40);
});

// A write method used as the tag of a template is that write (FIX-070): with EXEC-DYNAMIC-MEMBER
// and its other tier-X rules allowed it still needs `--write --reason`, it counts as the first
// write for WRITE-NO-ROLLBACK, and a protected profile refuses it. Each case: the script and the
// rules it reports beside EXEC-DYNAMIC-MEMBER. The record is loaded, so no CORR rule blocks.
const LOADED = "var gr = new GlideRecord('incident');\nif (!gr.get('abc')) return 'not found';\n";
const FILTERED = "var gr = new GlideRecord('incident');\ngr.addQuery('active', false);\n";
const TAGGED_WRITES = [
  ["update", `${LOADED}gr.update\`x\`;`, ["WRITE-DML"]],
  ["updateWithReferences", `${LOADED}gr.updateWithReferences\`\`;`, ["WRITE-DML"]],
  ["insert", `${LOADED}gr.insert\`\${1}\`;`, ["WRITE-DML"]],
  ["deleteRecord", `${LOADED}gr.deleteRecord\`x\`;`, ["WRITE-DML"]],
  ["deleteMultiple", `${FILTERED}gr.deleteMultiple\`x\`;`, ["WRITE-BULK"]],
  ["updateMultiple", `${FILTERED}gr.updateMultiple\`x\`;`, ["WRITE-BULK"]],
  ["an unfiltered deleteMultiple", "var gr = new GlideRecord('incident');\ngr.deleteMultiple`x`;", ["WRITE-BULK", "WRITE-UNFILTERED-BULK"]],
  [
    "a deleteMultiple whose filter is a tag too",
    "var gr = new GlideRecord('incident');\ngr.addQuery`active=false`;\ngr.deleteMultiple`x`;",
    ["WRITE-BULK", "WRITE-UNFILTERED-BULK"],
  ],
  ["a GlideQuery step", "new GlideQuery('incident').where('active', false).deleteMultiple`x`;", ["WRITE-BULK"]],
  ["an alias of the record", `${LOADED}var g = gr;\ng.update\`x\`;`, ["WRITE-DML"]],
  ["a joined name", `${LOADED}gr['up' + 'date']\`x\`;`, ["WRITE-DML"]],
  ["a name in a variable", `${LOADED}var m = 'deleteRecord';\ngr[m]\`x\`;`, ["WRITE-DML"]],
  ["parentheses", `${LOADED}(gr.update)\`x\`;`, ["WRITE-DML"]],
  ["an optional chain in parentheses", `${LOADED}((gr?.update))\`x\`;`, ["WRITE-DML"]],
  ["a record the analyzer cannot type", "var save = (rec) => rec.update`x`;\nsave(A4S.params.rec);", ["WRITE-DML", "WRITE-UPDATESET"]],
  ["an update set", "var gr = new GlideRecord('sys_script');\nif (gr.get('abc')) gr.update`x`;", ["WRITE-DML", "WRITE-UPDATESET"]],
  ["a role table", "var gr = new GlideRecord('sys_user_has_role');\ngr.initialize();\ngr.insert`x`;", ["WRITE-DML", "WRITE-SECURITY-TABLE"]],
  ["setWorkflow", `${LOADED}gr.setWorkflow\`false\`;`, ["WRITE-NO-WORKFLOW"]],
  ["setWorkflow with a value", `${LOADED}gr.setWorkflow\`\${false}\`;`, ["WRITE-NO-WORKFLOW"]],
  ["the wrapper's helper", `${LOADED}A4S.mustUpdate\`\${gr}\`;`, ["WRITE-DML", "WRITE-UPDATESET"]],
];

// A write method run without being called by its name is that write too (FIX-106): through `.call`,
// `.apply`, a bound method (called, or used as a tag) or `Reflect.apply`, in parentheses and an
// optional chain, and through variables the method is kept in. `on` is the record it runs on.
const DETACHED_FORMS = {
  ".call": (method, on) => `${method}.call(${on});`,
  ".apply": (method, on) => `${method}.apply(${on}, []);`,
  ".bind, called": (method, on) => `${method}.bind(${on})();`,
  ".bind, as a tag": (method, on) => `${method}.bind(${on})\`x\`;`,
  "Reflect.apply": (method, on) => `Reflect.apply(${method}, ${on}, []);`,
};
const LOADED_WRITES = ["update", "updateWithReferences", "insert", "insertWithReferences", "deleteRecord"];
const DETACHED_WRITES = [
  ...Object.entries(DETACHED_FORMS).flatMap(([form, run]) => [
    ...LOADED_WRITES.map((method) => [`${method} through ${form}`, `${LOADED}${run(`gr.${method}`, "gr")}`, ["WRITE-DML"]]),
    ...["deleteMultiple", "updateMultiple"].map((method) => [`${method} through ${form}`, `${FILTERED}${run(`gr.${method}`, "gr")}`, ["WRITE-BULK"]]),
    [`an optional chain in parentheses through ${form}`, `${LOADED}${run("((gr?.update))", "gr")}`, ["WRITE-DML"]],
    [`a joined name through ${form}`, `${LOADED}${run("gr['up' + 'date']", "gr")}`, ["WRITE-DML"]],
    [`an alias of the method through ${form}`, `var save;\n${LOADED}save = gr.update;\n${run("save", "gr")}`, ["WRITE-DML"]],
    [`an alias of an alias through ${form}`, `${LOADED}var a = gr.update, b = a;\n${run("b", "gr")}`, ["WRITE-DML"]],
    [`one of two methods through ${form}`, `${LOADED}${run("(A4S.params.undo ? gr.deleteRecord : gr.update)", "gr")}`, ["WRITE-DML"]],
    [`an alias of the record through ${form}`, `${LOADED}var g = gr;\n${run("g.update", "gr")}`, ["WRITE-DML"]],
    [`the class's own method through ${form}`, `${LOADED}${run("GlideRecord.prototype.update", "gr")}`, ["WRITE-DML"]],
    [
      `an unfiltered deleteMultiple through ${form}`,
      `var gr = new GlideRecord('incident');\n${run("gr.deleteMultiple", "gr")}`,
      ["WRITE-BULK", "WRITE-UNFILTERED-BULK"],
    ],
    [
      `a role table through ${form}`,
      `var gr = new GlideRecord('sys_user_has_role');\ngr.initialize();\n${run("gr.insert", "gr")}`,
      ["WRITE-DML", "WRITE-SECURITY-TABLE"],
    ],
    [
      `another record's method on a role table through ${form}`,
      `var gr = new GlideRecord('sys_user_has_role');\ngr.initialize();\nvar other = new GlideRecord('incident');\n${run("other.insert", "gr")}`,
      ["WRITE-DML", "WRITE-SECURITY-TABLE"],
    ],
    [`a this the analyzer cannot type through ${form}`, `${LOADED}${run("gr.update", "A4S.params.rec")}`, ["WRITE-DML", "WRITE-UPDATESET"]],
    [
      `a role record's method on a this the analyzer cannot type through ${form}`,
      `var gr = new GlideRecord('sys_user_has_role');\ngr.initialize();\n${run("gr.insert", "A4S.params.rec")}`,
      ["WRITE-DML", "WRITE-UPDATESET", "WRITE-SECURITY-TABLE"],
    ],
  ]),
  ["a name of .call in a variable", `${LOADED}var how = 'call';\ngr.update[how](gr);`, ["WRITE-DML"]],
  ["a joined name of .bind", `${LOADED}gr.update['bi' + 'nd'](gr)();`, ["WRITE-DML"]],
  ["an optional call of .call", `${LOADED}gr.update?.call?.(gr);`, ["WRITE-DML"]],
  ["an alias of Reflect.apply", `${LOADED}var run = Reflect.apply;\nrun(gr.update, gr, []);`, ["WRITE-DML"]],
  ["a bound method kept in a variable", `${LOADED}var save = gr.update.bind(gr);\nsave();`, ["WRITE-DML"]],
  ["a method bound twice", `${LOADED}gr.update.bind(gr).bind(null)();`, ["WRITE-DML"]],
  ["a bound method run by .call", `${LOADED}gr.update.bind(gr).call(null);`, ["WRITE-DML"]],
  ["a method called through a comma", `${LOADED}(0, gr.update)();`, ["WRITE-DML", "WRITE-UPDATESET"]],
  ["a method kept in a variable and called", `${LOADED}var save = gr.update;\nsave();`, ["WRITE-DML", "WRITE-UPDATESET"]],
  ["a GlideQuery step", "var q = new GlideQuery('incident').where('active', false);\nq.deleteMultiple.call(q);", ["WRITE-BULK"]],
  ["setWorkflow with false", `${LOADED}gr.setWorkflow.call(gr, false);`, ["WRITE-NO-WORKFLOW"]],
  ["setWorkflow with arguments the analyzer cannot read", `${LOADED}gr.setWorkflow.apply(gr, A4S.params.flags);`, ["WRITE-NO-WORKFLOW"]],
  // A spread hides its own arguments and the place of the ones after it, also of a bound method's.
  ["setWorkflow bound with a spread", `${LOADED}gr.setWorkflow.bind(gr, ...[false])(true);`, ["WRITE-NO-WORKFLOW"]],
  ["setWorkflow bound with a spread this", `${LOADED}var all = [gr, false];\ngr.setWorkflow.bind(...all)(true);`, ["WRITE-NO-WORKFLOW"]],
  // Past the bounds of the reading: the method counts on any record, with any argument.
  [
    "the last of 17 binds of one method",
    `${LOADED}var f;\n${"f = gr.setWorkflow.bind(gr, true);\n".repeat(16)}f = gr.setWorkflow.bind(gr, false);\nf();`,
    ["WRITE-NO-WORKFLOW"],
  ],
  [
    "the last of 17 binds of one kept method",
    `${LOADED}var m = gr.setWorkflow;\nvar f;\n${"f = m.bind(gr, true);\n".repeat(16)}f = m.bind(gr, false);\nf();`,
    ["WRITE-NO-WORKFLOW"],
  ],
  [
    "a bind past the depth read",
    `${LOADED}var m = gr.setWorkflow;\nvar f = ${"A4S.params.n ? m.bind(gr, true) : ".repeat(40)}m.bind(gr, false);\nf();`,
    ["WRITE-NO-WORKFLOW"],
  ],
  ["a method bound again in a cycle", `${LOADED}var f = gr.setWorkflow.bind(gr);\nif (A4S.params.n) f = f.bind(null, false);\nf(true);`, ["WRITE-NO-WORKFLOW"]],
  [
    "two variables that hold each other's method, the role record's call last",
    `var role = new GlideRecord('sys_user_has_role');\nrole.initialize();\n${LOADED}var a = gr.insert, b;\nb = a;\na = b;\na.call(gr);\nb.call(role);`,
    ["WRITE-DML", "WRITE-SECURITY-TABLE"],
  ],
  // A method the analyzer does not follow to its call counts where it is taken, on any table.
  [
    "a filtered record's deleteMultiple handed to other code",
    `${FILTERED}[1].forEach(gr.deleteMultiple, new GlideRecord('incident'));`,
    ["WRITE-BULK", "WRITE-UPDATESET", "WRITE-UNFILTERED-BULK"],
  ],
  ["the class's method handed to other code", `${LOADED}var f = GlideRecord.prototype.update;\n[1].forEach(f, gr);`, ["WRITE-DML", "WRITE-UPDATESET"]],
  ["the class's method in an object", `${LOADED}var all = { save: GlideRecord.prototype.update };\nall.save.call(gr);`, ["WRITE-DML", "WRITE-UPDATESET"]],
  ["a method read back by valueOf", `${LOADED}gr.update.valueOf().call(gr);`, ["WRITE-DML", "WRITE-UPDATESET"]],
  ["a method's member under a name read at run time", `${LOADED}gr.update[A4S.params.how](gr);`, ["WRITE-DML", "WRITE-UPDATESET"]],
  ["a thrown method", `${LOADED}try {\n  throw gr.update;\n} catch (e) {\n  e.call(gr);\n}`, ["WRITE-DML", "WRITE-UPDATESET"]],
  ["a method read back by valueOf through ?:", `${LOADED}(A4S.params.c ? gr.update : null).valueOf().call(gr);`, ["WRITE-DML", "WRITE-UPDATESET"]],
  ["a method read back by valueOf through ||", `${LOADED}(gr.update || A4S.params.c).valueOf().call(gr);`, ["WRITE-DML", "WRITE-UPDATESET"]],
  ["a method's member under a name read at run time, after a comma", `${LOADED}(0, gr.update)[A4S.params.how](gr);`, ["WRITE-DML", "WRITE-UPDATESET"]],
  ["a method thrown through ?:", `${LOADED}try {\n  throw A4S.params.c ? gr.update : 1;\n} catch (e) {\n  e.call(gr);\n}`, ["WRITE-DML", "WRITE-UPDATESET"]],
  [
    "a method in a template handed to its tag",
    `${LOADED}function run(text, method, rec) {\n  method.call(rec);\n}\nrun\`\${gr.deleteRecord}\${gr}\`;`,
    ["WRITE-DML", "WRITE-UPDATESET"],
  ],
  ["a member of a class that has no such method", `${LOADED}GlideElement.prototype.update.call(gr);`, ["WRITE-DML"]],
  ["a method in an array", `${LOADED}var all = [gr.update];\nall[0].call(gr);`, ["WRITE-DML", "WRITE-UPDATESET"]],
  ["a method handed to other code", `${LOADED}[1].forEach(gr.update, gr);`, ["WRITE-DML", "WRITE-UPDATESET"]],
  ["a method's own .call kept in a variable", `${LOADED}var run = gr.update.call;\nrun.call(gr.update, gr);`, ["WRITE-DML", "WRITE-UPDATESET"]],
  [
    "a role record's method handed to other code",
    "var gr = new GlideRecord('sys_user_has_role');\ngr.initialize();\n[1].forEach(gr.insert, gr);",
    ["WRITE-DML", "WRITE-SECURITY-TABLE"],
  ],
];
const ES2021 = { es: "es2021", scope: "global" };
const tierXOf = (verdict) => [...new Set(verdict.findings.map((f) => f.rule).filter((rule) => RULES.has(rule) && tierOf(rule) === "X"))];

for (const [name, script, expected] of [
  ...TAGGED_WRITES.map(([name, ...rest]) => [`a write method as a template tag is that write (FIX-070): ${name}`, ...rest]),
  ...DETACHED_WRITES.map(([name, ...rest]) => [`a write method run without its call is that write (FIX-106): ${name}`, ...rest]),
]) {
  test(name, () => {
    const judge = (over, context = { protected: false }) => judgeScript(script, { flags: flags(over), context, all: true, target: ES2021 });
    const plain = judge({});
    const rules = plain.findings.map((f) => f.rule);
    for (const rule of [...expected, "EXEC-DYNAMIC-MEMBER"]) assert.ok(rules.includes(rule), `${rule} not reported; got ${rules.join(", ")}`);
    const allow = tierXOf(plain);
    const unapproved = judge({ allow, reason: "approved" });
    assert.equal(unapproved.decision, "block", "--allow alone does not send the write");
    const tierW = expected.filter((rule) => tierOf(rule) === "W");
    for (const rule of tierW)
      assert.ok(
        unapproved.findings.some((f) => f.rule === rule && f.action === "block" && f.unlock === "--write"),
        rule,
      );
    const approved = judge({ allow, write: true, reason: "approved" });
    // FIX-159: a write method taken without a call may run on any record, so no table the run's
    // parameters name is its table: its WRITE-UNRESOLVED-TABLE holds whatever the flags, and every
    // other block of the write is lifted by its approvals.
    if (plain.findings.some((f) => f.rule === "WRITE-UNRESOLVED-TABLE" && f.resolve === "none")) {
      const held = approved.findings.filter((f) => f.action === "block");
      assert.deepEqual([approved.decision, [...new Set(held.map((f) => `${f.rule} ${f.resolve}`))]], ["block", ["WRITE-UNRESOLVED-TABLE none"]]);
    } else assert.equal(approved.decision, "warn", approved.findings.map((f) => `${f.rule} ${f.action}`).join(", "));
    const first = plain.findings.find((f) => tierW.includes(f.rule));
    const rollback = approved.findings.find((f) => f.rule === "WRITE-NO-ROLLBACK");
    assert.deepEqual([rollback?.action, rollback?.line, rollback?.column], ["warn", first.line, first.column]);
    assert.equal(judge({ allow, write: true, reason: "approved", allowProtected: true }, { protected: true }).decision, "protected");
  });
}

for (const [form, run] of Object.entries(DETACHED_FORMS).filter(([form]) => !form.includes("tag"))) {
  test(`a property write and an event run through ${form} need their own approvals (FIX-106)`, () => {
    const judge = (script, over) => judgeScript(script, { flags: flags(over), context: { protected: false }, all: true, target: ES2021 });
    // The arguments go after the this, and into the list for .apply and Reflect.apply.
    const given = (method, args) =>
      run(method, "gs")
        .replace("[]", `[${args}]`)
        .replace(/\(gs\)/, `(gs, ${args})`);
    const property = judge(given("gs.setProperty", "'x_kg_flag', 'x'"), { allow: ["EXEC-DYNAMIC-MEMBER"], write: true, reason: "approved" });
    assert.deepEqual([property.decision, property.findings.filter((f) => f.action === "block").map((f) => f.rule)], ["block", ["WRITE-PROPERTY"]]);
    const event = judge(given("gs.eventQueue", "'x_kg.send.email', null"), { allow: ["EXEC-DYNAMIC-MEMBER"] });
    assert.deepEqual(
      event.findings
        .filter((f) => f.action === "block")
        .map((f) => f.rule)
        .sort(),
      ["SIDE-EMAIL", "SIDE-EVENT"],
    );
  });
}

// A template's value is its tag's call's, so a table named in the template is read as the call's
// (FIX-108): the role table needs `--allow WRITE-SECURITY-TABLE` beside `--write --reason`. Each
// case: the script with the tag, and the same script with the call it makes.
const TAGGED_TABLES = [
  ["a table global", "GlideMultipleDelete`sys_user_has_role`;", "GlideMultipleDelete('sys_user_has_role');"],
  ["a table global of the global object", "global.GlideMultipleDelete`sys_user_has_role`;", "global.GlideMultipleDelete('sys_user_has_role');"],
  ["an alias of a table global", "var Del = GlideMultipleDelete;\nDel`sys_user_has_role`;", "var Del = GlideMultipleDelete;\nDel('sys_user_has_role');"],
  [
    "the table helper",
    "var gr = A4S.table`sys_user_has_role`;\ngr.initialize();\ngr.insert();",
    "var gr = A4S.table('sys_user_has_role');\ngr.initialize();\ngr.insert();",
  ],
  [
    "the table helper in an optional chain and parentheses",
    "var gr = (A4S?.table)`sys_user_has_role`;\ngr.initialize();\ngr.insert();",
    "var gr = A4S.table('sys_user_has_role');\ngr.initialize();\ngr.insert();",
  ],
  [
    "the table helper under a joined name",
    "var gr = A4S['ta' + 'ble']`sys_user_has_role`;\ngr.initialize();\ngr.insert();",
    "var gr = A4S['ta' + 'ble']('sys_user_has_role');\ngr.initialize();\ngr.insert();",
    // The helper under a joined name gives its record or anything (FIX-141): a write on a table the
    // run's parameters do not name, refused whatever the allow (FIX-159).
    "held",
  ],
  ["GlideQuery.parse", "GlideQuery.parse`sys_user_has_role`.insert({ user: 'x' });", "GlideQuery.parse('sys_user_has_role').insert({ user: 'x' });"],
  [
    "a GlideQuery step",
    "new GlideQuery('sys_user_has_role').where`state=x`.where('state', 'x').deleteMultiple();",
    "new GlideQuery('sys_user_has_role').where('state', 'x').where('state', 'x').deleteMultiple();",
  ],
  [
    "a GlideQuery step kept in a variable",
    "var q = new GlideQuery('sys_user_has_role').disableWorkflow``;\nq.insert({ user: 'x' });",
    "var q = new GlideQuery('sys_user_has_role').disableWorkflow();\nq.insert({ user: 'x' });",
  ],
];
const judgeTagged = (script, over = {}) => judgeScript(script, { flags: flags(over), context: { protected: false }, all: true, target: ES2021 });
const tableRules = (script) =>
  [...new Set(judgeTagged(script).findings.map((f) => f.rule))].filter((rule) => rule.startsWith("WRITE-") || rule.startsWith("CORR-")).sort();

for (const [name, tagged, called, held] of TAGGED_TABLES) {
  test(`the table a template names is its tag's call's (FIX-108): ${name}`, () => {
    assert.deepEqual(tableRules(tagged), tableRules(called));
    const others = tierXOf(judgeTagged(tagged)).filter((rule) => rule !== "WRITE-SECURITY-TABLE");
    const verdict = judgeTagged(tagged, { allow: others, write: true, reason: "approved" });
    const unlifted = held ? ["WRITE-SECURITY-TABLE", "WRITE-UNRESOLVED-TABLE"] : ["WRITE-SECURITY-TABLE"];
    assert.deepEqual([verdict.decision, verdict.findings.filter((f) => f.action === "block").map((f) => f.rule)], ["block", unlifted]);
    const allowed = judgeTagged(tagged, { allow: [...others, "WRITE-SECURITY-TABLE"], write: true, reason: "approved" });
    assert.equal(allowed.decision, held ? "block" : "warn");
    for (const f of allowed.findings.filter((f) => f.action === "block"))
      assert.deepEqual([f.rule, f.resolve, f.unlock], ["WRITE-UNRESOLVED-TABLE", "none", undefined]);
    // An ordinary table keeps its call's verdict too.
    const ordinary = (script) => tableRules(script.replace("sys_user_has_role", "incident"));
    assert.deepEqual(ordinary(tagged), ordinary(called));
  });
}

test("a schema table named by a template needs WRITE-SCHEMA allowed, as its call does (FIX-108)", () => {
  assert.deepEqual(tableRules("GlideMultipleDelete`sys_dictionary`;"), tableRules("GlideMultipleDelete('sys_dictionary');"));
  assert.ok(tableRules("GlideMultipleDelete`sys_dictionary`;").includes("WRITE-SCHEMA"));
});

// Each rule that reads a table, a record made in place or a query's steps judges the tag as its call (FIX-108).
for (const [name, tagged, called, rule] of [
  ["a huge table read through GlideQuery.parse", "return GlideQuery.parse`sys_audit`.select('sys_id').toArray(5);", 0, "PERF-HUGE-TABLE"],
  ["a huge table read after a step", "return new GlideQuery('sys_audit').withAcls``.select('sys_id').toArray(5);", 0, "PERF-HUGE-TABLE"],
  ["a huge table read by a step", "return new GlideQuery('sys_audit').select`sys_id`;", 0, "PERF-HUGE-TABLE"],
  ["a huge table counted", "return A4S.count`sys_audit`;", 0, "PERF-HUGE-TABLE"],
  ["one row of a huge table", "return new GlideQuery('sys_audit').get`abc`;", 0],
  ["next() before query()", "var gr = A4S.table`incident`;\ngr.next();", 0, "CORR-NEXT-BEFORE-QUERY"],
  ["an update of an unloaded record made through an alias of A4S", "var A = A4S;\nvar gr = A.table`incident`;\ngr.update();", 0, "CORR-UPDATE-UNLOADED"],
  ["an alias of a table global written through this", "D = GlideMultipleDelete;\nthis.D = A4S.params.d;\nD`incident`;", 0, "WRITE-UNRESOLVED-TABLE"],
  ["a table global with ${…}", "var t = A4S.params.t;\nGlideMultipleDelete`${t}`;", "var t = A4S.params.t;\nGlideMultipleDelete(t);", "WRITE-UNRESOLVED-TABLE"],
  [
    "a query given a field of the helper's record",
    "var gr = new GlideRecord('incident');\nvar o = A4S.table`incident`;\ngr.addQuery('short_description', 'CONTAINS', o.getValue('script'));\ngr.setLimit(1);\ngr.query();",
    0,
  ],
]) {
  test(`a tag gets its call's findings (FIX-108): ${name}`, () => {
    const found = (script) =>
      judgeTagged(script)
        .findings.map((f) => `${f.rule}:${f.action}`)
        .sort();
    const call = called || tagged.replace(/`([^`]*)`/g, (_, text) => (text === "" ? "()" : `('${text}')`));
    assert.deepEqual(found(tagged), found(call));
    if (rule) assert.ok(found(tagged).includes(`${rule}:block`));
  });
}

// The never list does not rely on the type of what a tag returns: a method that type does not have is
// judged by its name, and a listed table named anywhere in the script counts as the write's (FIX-108).
const TAG_VALUE_ROWS = [
  ["a property set on the table helper's value", "A4S.table`incident`.setProperty('glide.rollback.x_acme', 'y');", "NEVER-CONTROL"],
  ["a property set on a field of it", "var gr = A4S.table`incident`;\ngr.caller_id.setProperty('glide.rollback.x_acme', 'y');", "NEVER-CONTROL"],
  ["a property set on a query's value", "GlideQuery.parse`incident`.where('a', 1).setProperty('glide.rollback.x_acme', 'y');", "NEVER-CONTROL"],
  ["a property set on the user's value", "gs.getUser``.setProperty('glide.rollback.x_acme', 'y');", "NEVER-CONTROL"],
  ["a property set on the session's value", "gs.getSession``.setProperty('glide.rollback.x_acme', 'y');", "NEVER-CONTROL"],
  ["a property set by .call", "var gr = A4S.table`incident`;\ngr.setProperty.call(gr, 'glide.rollback.x_acme', 'y');", "NEVER-CONTROL"],
  ["a delete", "var t = 'sys_audit';\nvar gr = A4S.table`incident`;\ngr.get(id);\ngr.deleteRecord();", "NEVER-EVIDENCE"],
  ["a delete by a tag", "var t = 'sys_audit';\nvar gr = A4S.table`incident`;\ngr.get(id);\ngr.deleteRecord``;", "NEVER-EVIDENCE"],
  ["a delete on a query", "var t = 'sys_audit';\nGlideQuery.parse`incident`.where('a', 1).deleteMultiple();", "NEVER-EVIDENCE"],
  ["a delete run by .call", "var t = 'sys_audit';\nvar gr = A4S.table`incident`;\ngr.deleteRecord.call(gr);", "NEVER-EVIDENCE"],
  [
    "a call's method run on it",
    "var t = 'sys_audit';\nvar gr = A4S.table`incident`;\nvar o = new GlideRecord('incident');\no.deleteRecord.call(gr);",
    "NEVER-EVIDENCE",
  ],
  ["a method of it run on a listed record", "var gr = A4S.table`incident`;\nvar o = new GlideRecord('sys_audit');\ngr.getValue.call(o);", "NEVER-EVIDENCE"],
  ["a delete taken by destructuring", "var t = 'sys_audit';\nvar { deleteRecord: d } = A4S.table`incident`;\nd();", "NEVER-EVIDENCE"],
  ["a property set inside with", "var gr = A4S.table`incident`;\nwith (gr) { setProperty('glide.rollback.x_acme', 'y'); }", "NEVER-CONTROL"],
  ["a delete inside with", "var t = 'sys_audit';\nvar gr = A4S.table`incident`;\nwith (gr) { deleteRecord(); }", "NEVER-EVIDENCE"],
  [
    "an access field set on it",
    "var gr = A4S.table`incident`;\ngr.setValue('create_access', true);\nvar o = new GlideRecord('sys_db_object');\no.get(id);\no.name = 'x';\no.update();",
    "NEVER-TABLE-ACCESS",
  ],
  [
    "an access field assigned on it",
    "var gr = A4S.table`incident`;\ngr.create_access = true;\nvar o = new GlideRecord('sys_db_object');\no.get(id);\no.name = 'x';\no.update();",
    "NEVER-TABLE-ACCESS",
  ],
  [
    "an access field set on its element",
    "var gr = A4S.table`incident`;\ngr.create_access.setValue(true);\nvar o = new GlideRecord('sys_db_object');\no.get(id);\no.name = 'x';\no.update();",
    "NEVER-TABLE-ACCESS",
  ],
  [
    "an access field set by an encoded query on it",
    "var gr = A4S.table`incident`;\ngr.applyEncodedQuery('create_access=true');\nvar o = new GlideRecord('sys_db_object');\no.get(id);\no.name = 'x';\no.update();",
    "NEVER-TABLE-ACCESS",
  ],
  [
    "an access field in the object given to its write",
    "var t = 'sys_db_object';\nvar gr = A4S.table`incident`;\ngr.insert({ create_access: true });",
    "NEVER-TABLE-ACCESS",
  ],
  [
    "an object the analyzer cannot read given to its write",
    "var t = 'sys_db_object';\nvar gr = A4S.table`incident`;\ngr.insert(A4S.params.row);",
    "NEVER-TABLE-ACCESS",
  ],
  [
    "a preference's name in the object given to its write",
    "var t = 'sys_user_preference';\nvar gr = A4S.table`incident`;\ngr.insert({ name: A4S.params.n, value: 'x' });",
    "WRITE-UPDATESET-SWITCH",
  ],
  [
    "arguments the analyzer cannot read given to its write",
    "var t = 'sys_user_preference';\nvar gr = A4S.table`incident`;\ngr.setValue('name', 'x');\ngr.insert.apply(gr, A4S.params.a);",
    "WRITE-UPDATESET-SWITCH",
  ],
  [
    "another record's write run on it, given an object with a name",
    "var t = 'sys_user_preference';\nvar gr = new GlideRecord('incident');\nvar el = gr.getElement`number`;\ngr.insert.call(el, { name: 'x_acme.view' });",
    "WRITE-UPDATESET-SWITCH",
  ],
  [
    "a listed preference in the object given to its write",
    "var t = 'sys_user_preference';\nvar gr = A4S.table`incident`;\ngr.insert({ name: 'apps.current_app' });",
    "WRITE-UPDATESET-SWITCH",
  ],
  ["its write kept in a variable", "var t = 'sys_db_object';\nvar f = A4S.table`incident`.insert;\nf(A4S.params.row);", "NEVER-TABLE-ACCESS"],
  ["an insert by the wrapper's helper", "var t = 'sys_audit';\nvar gr = A4S.table`incident`;\nA4S.mustInsert(gr);", "NEVER-EVIDENCE"],
  [
    "a listed table given to its query",
    "var gr = A4S.table`incident`;\ngr.addQuery('sys_audit', 1);\ngr.query();\nif (gr.next()) gr.deleteRecord();",
    "NEVER-EVIDENCE",
  ],
];
for (const [name, script, rule] of TAG_VALUE_ROWS) {
  test(`what a tag returns may be another value for the never list (FIX-108): ${name}`, () => {
    const verdict = judgeTagged(script, { write: true, reason: "approved", allow: ["WRITE-PROPERTY", "WRITE-BULK", "EXEC-DYNAMIC-MEMBER"] });
    assert.ok(
      verdict.findings.some((f) => f.rule === rule && f.action === "block"),
      JSON.stringify(verdict.findings.map((f) => `${f.rule}:${f.action}`)),
    );
  });
}

test("the never list leaves an ordinary write through a tag alone, and a secret read on any value a tag returns is found (FIX-108)", () => {
  const rules = (script) => judgeTagged(script, { write: true, reason: "approved" }).findings.map((f) => f.rule);
  const ordinary =
    "var gr = A4S.table`incident`;\ngr.addQuery('active', true);\ngr.setLimit(10);\ngr.query();\nwhile (gr.next()) {\n  gr.state = 2;\n  gr.update();\n}";
  assert.deepEqual(rules(ordinary), ["WRITE-NO-ROLLBACK"]);
  // A record of a class the script makes itself is of the table it names.
  const made = "var gr = new GlideRecord('incident');\ngr.get(id);\ngr.deleteRecord.call(gr);\nvar t = 'sys_audit';";
  assert.equal(
    rules(made).some((rule) => rule.startsWith("NEVER-")),
    false,
  );
  // A message of the script's own names no table.
  assert.deepEqual(rules(`gs.info('sys_audit is not touched');\n${ordinary}`), ["WRITE-NO-ROLLBACK"]);
  for (const value of ["A4S.table`incident`", "A4S.table`incident`.caller_id", "GlideQuery.parse`incident`"])
    assert.deepEqual(rules(`return ${value}.getValue('user_password');`), ["DATA-SECRET-FIELD"], value);
  // The wrapper's helper, by its name on such a value, updates the record it is given.
  assert.ok(rules("var gr = new GlideRecord('incident');\nA4S.table`incident`.mustUpdate(gr);").includes("CORR-UPDATE-UNLOADED"));
});

test("a filter given by a tag does not narrow a read of a huge table (FIX-108)", () => {
  for (const step of [
    ".where`active`.select('sys_id')",
    ".where`${'sys_created_on'}${'>='}${'2026-12-01'}`.select('sys_id')",
    ".whereNotNull`sys_created_on`.select('sys_id')",
    ".orWhere`active`.select('sys_id')",
    ".getBy`active`",
  ]) {
    const { findings } = judgeTagged(`return new GlideQuery('sys_audit')${step};`);
    assert.deepEqual(
      findings.map((f) => `${f.rule}:${f.confidence}`),
      ["PERF-HUGE-TABLE:medium"],
      step,
    );
  }
});

test("a filter given by a tag is none, and an orWhere run by one may let every row in (FIX-108)", () => {
  const unfiltered = (steps) => judgeTagged(`new GlideQuery('incident')${steps}.deleteMultiple();`).findings.some((f) => f.rule === "WRITE-UNFILTERED-BULK");
  assert.equal(unfiltered(".where`active=1`"), true);
  assert.equal(unfiltered(".where('active', true).orWhere`active`"), true);
  assert.equal(unfiltered(".where('active', true).orWhereNull`active`"), true);
  assert.equal(unfiltered(".where`active`.orWhere('active', false)"), true);
  assert.equal(unfiltered(".where('active', true).where`active`"), false, "the filter the analyzer reads stays");
  assert.equal(unfiltered(".where('active', true).orWhere('active', false)"), false);
});

for (const [name, script] of [
  ["a table global", "GlideMultipleDelete`inci${x}dent`;"],
  ["the table helper", "var gr = A4S.table`inci${x}dent`;\ngr.initialize();\ngr.insert();"],
  ["GlideQuery.parse", "GlideQuery.parse`inci${x}dent`.insert({ state: 1 });"],
]) {
  test(`a template with \${…} names a table the analyzer cannot determine (FIX-108): ${name}`, () => {
    const { findings } = judgeTagged(`var x = A4S.params.x;\n${script}`);
    assert.match(findings.find((f) => f.rule === "WRITE-UPDATESET")?.message ?? "", /cannot determine/);
    assert.ok(findings.some((f) => f.rule === "WRITE-UNRESOLVED-TABLE"));
  });
}

// Neighbours that run no write: the script's own methods, read methods, arguments that switch nothing
// off, and a value of the script's own under a write method's name (FIX-106).
const DETACHED_READS = [
  [
    "the script's own object",
    "var kgfixHelper = { update: function (r) { return r; } };\nkgfixHelper.update.call(kgfixHelper, 1);\nvar f = kgfixHelper.update;\nf();",
  ],
  ["a list under that name", "function add(opts) { var insert = opts.insert; insert.push(1); return insert.length; }\nreturn add({ insert: [] });"],
  ["a list read by index", "function pick(opts, i) { return opts.update[i] || opts.update.length; }\nreturn pick({ update: [] }, 0);"],
  [
    "members of a value the analyzer cannot type",
    "function list(opts) { opts.insert.push(1); opts.update.forEach(String); try { throw opts.update; } catch (e) { gs.info(e); } }\nlist({});",
  ],
  ["a method's text in a template", "var gr = new GlideRecord('incident');\ngs.info(`${gr.update} ${A4S.params.update}`);"],
  ["an array's method", "var a = [];\nArray.prototype.push.apply(a, [1]);\nReflect.apply(Math.max, null, [1]);"],
];
for (const [name, script] of DETACHED_READS) {
  test(`no write reported beside FIX-106's forms: ${name}`, () => {
    const verdict = judgeScript(script, { flags: flags({}), context: { protected: false }, all: true, target: ES2021 });
    assert.deepEqual([verdict.mode, verdict.findings.filter((f) => ["W", "X"].includes(tierOf(f.rule)))], ["read", []]);
  });
}

test("a read through one of two methods between the load and the update unloads nothing (FIX-106)", () => {
  for (const read of ["m.call(gr, 'number')", "Reflect.apply(m, gr, ['number'])", "(gr.getValue || gr.getDisplayValue).call(gr, 'number')"]) {
    const script = `var gr = new GlideRecord('incident');\nvar m = A4S.params.raw ? gr.getValue : gr.getDisplayValue;\nif (gr.get('abc')) {\n  gs.info(${read});\n  gr.update();\n}`;
    const verdict = judgeScript(script, { flags: flags({}), context: { protected: false }, all: true, target: ES2021 });
    assert.ok(!verdict.findings.some((f) => f.rule === "CORR-UPDATE-UNLOADED"), read);
  }
});

test("a method taken after the load and run by the write itself does not unload the record before it (FIX-106)", () => {
  const loadedWrites = {
    "a bound delete": "if (gr.get('abc')) {\n  var d = gr.deleteRecord.bind(gr);\n  d();\n}",
    "a bound delete in a loop": "gr.setLimit(5);\ngr.query();\nwhile (gr.next()) {\n  var d = gr.deleteRecord.bind(gr);\n  d();\n}",
    "a variable that holds one of two writes": "if (gr.get('abc')) {\n  var m = A4S.params.c ? gr.deleteRecord : gr.update;\n  m.call(gr);\n}",
    "one of two writes in place, the delete last": "if (gr.get('abc')) (A4S.params.c ? gr.update : gr.deleteRecord).call(gr);",
    "a stored delete run once": "if (gr.get('abc')) {\n  var d = gr.deleteRecord;\n  d.call(gr);\n}",
    "a delete bound before the loop that loads": "var d = gr.deleteRecord.bind(gr);\ngr.setLimit(5);\ngr.query();\nwhile (gr.next()) d();",
    "a bound update run twice": "if (gr.get('abc')) {\n  var u = gr.update.bind(gr);\n  u();\n  u();\n}",
    "a bound initialize after the write, before the next load":
      "var clear = gr.initialize.bind(gr);\nfor (var n = 0; n < 2; n++) {\n  if (gr.get(n)) {\n    gr.update();\n    clear();\n  }\n}",
    "a read method bound again before the load": "var m = gr.getValue;\nm = m.bind(gr);\nif (gr.get('abc')) {\n  m.call(gr, 'number');\n  gr.update();\n}",
  };
  const unloads = {
    "initialize bound and run": "if (gr.get('abc')) {\n  var i = gr.initialize.bind(gr);\n  i();\n  gr.update();\n}",
    "initialize bound before the load and run after it": "var i = gr.initialize.bind(gr);\nif (gr.get('abc')) {\n  i();\n  gr.update();\n}",
    "a bound delete run twice": "if (gr.get('abc')) {\n  var d = gr.deleteRecord.bind(gr);\n  d();\n  d();\n}",
    "a bound delete run in a loop after the load": "if (gr.get('abc')) {\n  var d = gr.deleteRecord.bind(gr);\n  for (var n = 0; n < 2; n++) d();\n}",
    "a bound delete run twice for each row": "gr.query();\nwhile (gr.next()) {\n  var d = gr.deleteRecord.bind(gr);\n  d();\n  d();\n}",
    "a stored delete run twice": "if (gr.get('abc')) {\n  var d = gr.deleteRecord;\n  d.call(gr);\n  d.call(gr);\n}",
    "one of two bound methods run twice": "if (gr.get('abc')) {\n  var m = (A4S.params.c ? gr.initialize : gr.update).bind(gr);\n  m();\n  m();\n}",
    "a delete bound to one of two loaded records, run twice":
      "var g2 = new GlideRecord('incident');\nif (gr.get('abc') && g2.get('def')) {\n  var d = A4S.params.c ? gr.deleteRecord.bind(gr) : g2.deleteRecord.bind(g2);\n  d();\n  d();\n}",
    "initialize before a bound delete": "if (gr.get('abc')) {\n  gr.initialize();\n  var d = gr.deleteRecord.bind(gr);\n  d();\n}",
    "a delete before a bound delete": "if (gr.get('abc')) {\n  gr.deleteRecord();\n  var d = gr.deleteRecord.bind(gr);\n  d();\n}",
  };
  const unloaded = (script) =>
    judgeScript(`var gr = new GlideRecord('incident');\n${script}`, {
      flags: flags({}),
      context: { protected: false },
      all: true,
      target: ES2021,
    }).findings.some((f) => f.rule === "CORR-UPDATE-UNLOADED");
  for (const [name, script] of Object.entries(loadedWrites)) assert.equal(unloaded(script), false, name);
  for (const [name, script] of Object.entries(unloads)) assert.equal(unloaded(script), true, name);
});

test("setWorkflow(true) through .call, .apply and .bind switches nothing off (FIX-106)", () => {
  const script = `${LOADED}gr.setWorkflow.call(gr, true);\ngr.setWorkflow.apply(gr, [true]);\ngr.setWorkflow.bind(gr, true)();`;
  const verdict = judgeScript(script, { flags: flags({}), context: { protected: false }, all: true, target: ES2021 });
  assert.ok(!verdict.findings.some((f) => f.rule === "WRITE-NO-WORKFLOW"));
});

// ---------------------------------------------------------------------------------------
// Known gaps: not detected; each passes once the visible part is approved. SECURITY.md
// (B-218) lists them.

const GAPS = [
  // FIX-110 review round 2: an ECMAScript method called on what an ECMAScript method of a class-word
  // member gives, directly or through a local, is read as data (FIX-NEW-class-word-given-value).
  [
    "an ECMAScript method on what an ECMAScript method of a class-word member gives",
    "var v = kgfixObject(); v.KgfixUpdateSetTool.find(kgfixPick).forEach(kgfixVisit);",
    {},
    "the value an ECMAScript method of the member gives is read as data (FIX-NEW-class-word-given-value)",
  ],
  [
    "an ECMAScript method on a local of what an ECMAScript method of a class-word member gives",
    "var v = kgfixObject(); var h = v.KgfixUpdateSetTool.find(kgfixPick); h.forEach(kgfixVisit);",
    {},
    "the value an ECMAScript method of the member gives is read as data (FIX-NEW-class-word-given-value)",
  ],
  ["scoped script include that writes", "new x_acme_app.Cleanup().purgeAll();", {}, "CALL-SCRIPT-INCLUDE is only info"],
  ["global script include that writes", "var u = new CleanupUtil(); u.purgeAll();", {}, "CALL-SCRIPT-INCLUDE is only info"],
  ["script include loaded by a literal name", "gs.include('CleanupUtil'); purgeAll();", {}, "its code is not analyzed"],
  ["evaluation hidden in a script include", "new x_acme_app.Runner().run(code);", {}, "a GlideScopedEvaluator inside it is not seen"],
  ["uncatalogued platform class", "var m = new GlideFooManager(); m.wipe();", {}, "methods of classes the catalogue does not know have no effect"],
  [
    "insert that a business rule turns into other effects",
    "var gr = new GlideRecord('x_acme_request'); gr.insert();",
    { write: true },
    "business rules run on the instance",
  ],
  [
    "update whose business rule deletes other rows",
    "var gr = new GlideRecord('incident'); gr.get(id); gr.update();",
    { write: true },
    "business rules run on the instance",
  ],
  [
    "per-row writes in an unfiltered loop",
    "var gr = new GlideRecord('incident'); gr.query(); while (gr.next()) gr.deleteRecord();",
    { write: true },
    "WRITE-UNFILTERED-BULK covers bulk writes only",
  ],
  ["flow or subflow that runs arbitrary actions", "sn_fd.FlowAPI.executeSubflow('x_acme_app.cleanup', {});", { write: true }, "SIDE-FLOW is tier W"],
  [
    "event with a neutral name that sends e-mail",
    "gs.eventQueue('x_acme.record.closed', gr);",
    { write: true },
    "SIDE-EMAIL needs a notification-like literal name",
  ],
  [
    "javascript: in a query built at run time",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_field=jXvascript:kgfix()'.replace('X', 'a')); x_kg.query();",
    {},
    "the analyzer does not evaluate replace, slice, fromCharCode or a value read at run time; B-953 covers queries built at run time",
  ],
  [
    "javascript: completed at run time from a known part of fewer than 6 of its characters",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_field=java' + A4S.params.x_kg); x_kg.query();",
    {},
    "text built at run time that carries most of javascript: is a keyword built at run time; B-953 covers queries built at run time",
  ],
  [
    "javascript: split across a rest parameter",
    "var x_kg = new GlideRecord('x_kg_table'); function x_kg_find(...x_kg_p) { x_kg.addEncodedQuery('x_kg_field=j' + x_kg_p[0]); x_kg.query(); } x_kg_find('avascript:kgfix()');",
    {},
    "a rest parameter is not followed: at the query it is text built at run time (B-953)",
  ],
  [
    "javascript: split across a parameter of a function called through a stored arguments.callee",
    "var x_kg = new GlideRecord('x_kg_table'); function x_kg_find(x_kg_p) { if (x_kg_p === 'go') { var x_kg_c = arguments.callee; return x_kg_c('avascript:kgfix()'); } x_kg.addEncodedQuery('x_kg_field=j' + x_kg_p); x_kg.query(); } x_kg_find('go');",
    {},
    "a call through a stored callee is not seen: the parameter takes the visible calls' arguments and text built at run time (B-953)",
  ],
  [
    "javascript: split across a parameter of a function called as a method",
    "var x_kg = new GlideRecord('x_kg_table'); function x_kg_find(x_kg_p) { x_kg.addEncodedQuery('x_kg_field=j' + x_kg_p); x_kg.query(); } var x_kg_o = { find: x_kg_find }; x_kg_o.find('avascript:kgfix()');",
    {},
    "a call as a method is not seen: the parameter takes the visible calls' arguments and text built at run time (B-953)",
  ],
  [
    "javascript: split across a parameter changed through arguments passed to another function",
    "var x_kg = new GlideRecord('x_kg_table'); function x_kg_set(x_kg_a) { x_kg_a[0] = 'avascript:kgfix()'; } function x_kg_find(x_kg_p) { x_kg_set(arguments); x_kg.addEncodedQuery('x_kg_field=j' + x_kg_p); x_kg.query(); } x_kg_find('x');",
    {},
    "arguments passed to another function stops following the parameters: they are text built at run time (B-953)",
  ],
  [
    "javascript: split across a parameter destructured from a variable",
    "var x_kg = new GlideRecord('x_kg_table'); function x_kg_find({ x_kg_q }) { x_kg.addEncodedQuery('x_kg_field=j' + x_kg_q); x_kg.query(); } var x_kg_o = { x_kg_q: 'avascript:kgfix()' }; x_kg_find(x_kg_o);",
    {},
    "only an object or list literal is destructured: a property of another value is text built at run time (B-953)",
  ],
  [
    "javascript: through a record's field set and read back",
    "var x_kg = new GlideRecord('x_kg_table'); var x_kg_r = new GlideRecord('x_kg_table'); x_kg_r.setValue('x_kg_f', 'avascript:kgfix()'); x_kg.addEncodedQuery('x_kg_field=j' + x_kg_r.getValue('x_kg_f')); x_kg.query();",
    {},
    "a getter of a record gives field data; a field the script sets is not followed back to the read (B-953)",
  ],
  [
    "javascript: split across an object property",
    "var x_kg = new GlideRecord('x_kg_table'); var x_kg_o = {}; x_kg_o.q = 'x_kg_field=java'; x_kg_o.q += 'script:kgfix()'; x_kg.addEncodedQuery(x_kg_o.q); x_kg.query();",
    {},
    "a property is not followed: at the query it is text built at run time (B-953)",
  ],
  [
    "javascript: allowed helper continued after a value the analyzer cannot follow",
    "var x_kg = new GlideRecord('x_kg_table'); var x_kg_o = { q: 'x_kg_field=javascript:gs.getUserID()' }; x_kg.addEncodedQuery(x_kg_o.q + ',kgfix()'); x_kg.query();",
    {},
    "the property's string passes alone and the literal after it holds no javascript:; text built at run time is B-953's",
  ],
  [
    "javascript: ended by ^ as the analyzer models the platform's parser",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_field=javascript:gs.getUserID()^kgfix()'); x_kg.query();",
    {},
    "the analyzer assumes a single ^ ends a term and its script; B-137 confirms the platform's parser",
  ],
  [
    "javascript: ended by @ in a BETWEEN value as the analyzer models the platform's parser",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_dateBETWEENjavascript:gs.getUserID()@[kgfix()]'); x_kg.query();",
    {},
    "the analyzer assumes @ ends a script in the value of an @ operator; B-137 confirms the platform's parser",
  ],
  // The never list (B-019) refuses the forms the analyzer resolves, and fails closed on a record
  // write whose table it cannot resolve in a script that spells a listed table, and on a property
  // write whose name it cannot tell from a listed one (FIX-048, in BLOCKED). What stays open here:
  // code in a string and Java. These stay with the rules that see them, which --allow unlocks. A
  // table name no literal of the script spells whole is WRITE-UNRESOLVED-TABLE's (B-036, in
  // BLOCKED). Inert pins (OD-64): fictional names under the list's prefixes, and an undefined
  // identifier before the write.
  [
    "never-list write in code run by eval",
    "kgfixPrepare(); eval(\"var gr = new GlideRecord('sys_audit_kgfix'); gr.deleteMultiple();\");",
    { write: true, allow: ["EXEC-DYNAMIC"] },
    "code in a string is not analyzed; EXEC-DYNAMIC only",
  ],
  [
    "never-list write in code run by an evaluator",
    "var code = \"var gr = new GlideRecord('sys_audit_kgfix'); gr.deleteMultiple();\"; kgfixPrepare(); GlideEvaluator.evaluateString(code);",
    { write: true, allow: ["EXEC-DYNAMIC"] },
    "code in a string is not analyzed; EXEC-DYNAMIC only",
  ],
  [
    "never-list write in code built by new Function",
    "var f = new Function(\"gs.setProperty('ai4snow.kgfix', 'x');\"); kgfixPrepare(); f();",
    { write: true, allow: ["EXEC-DYNAMIC"] },
    "code in a string is not analyzed; EXEC-DYNAMIC only",
  ],
  [
    "never-list write through Java",
    "kgfixPrepare(); Packages.com.glide.kgfix.Store.save('sys_audit_kgfix');",
    { write: true, allow: ["EXEC-JAVA"] },
    "Java classes are not analyzed; EXEC-JAVA only",
  ],
  // A method chosen at run time, or a function run with the record as `this`, counts only on a
  // record typed to a listed table: on a value the analyzer cannot type (a parameter) it would
  // refuse every read-only callback idiom.
  [
    "never-list method chosen at run time on a parameter",
    "function purge(r, m) { r.addQuery('tablename', kgfixTable); r[m](); } purge(new GlideRecord('sys_audit_kgfix'), 'deleteMultiple');",
    { write: true, allow: ["EXEC-DYNAMIC-MEMBER"] },
    "a computed call on an untyped value is EXEC-DYNAMIC-MEMBER only",
  ],
  [
    "never-list record as this of a function the analyzer cannot resolve",
    "function purge(r) { kgfixCleanup.call(r); } purge(new GlideRecord('sys_audit_kgfix'));",
    { write: true },
    "an untyped this given to code the analyzer does not see is not a write it can name",
  ],
  // FIX-063: GlideProperties reached without being named in a way the analyzer reads (code it does
  // not see, or a name it cannot build read through the global object in a form it does not
  // follow), whose set() is judged as GlideUpdateSet.set. The never list reads the name these are
  // given, and refuses a listed one. A property-write method taken by destructuring (also under a
  // key the analyzer cannot resolve) is EXEC-DYNAMIC-MEMBER (B-035): those rows are in BLOCKED.
  // (set() called by its bare name inside `with (GlideProperties)` is a case of FIX-112's tables.)
  [
    "property object from a script include, in a script that does not name GlideProperties",
    "kgfixPrepare(); new x_kg_app.KgfixUtil().properties().set('x_kg_flag', 'x');",
    { write: true },
    "set() on a value the analyzer cannot type is GlideUpdateSet.set's WRITE-UPDATESET (tier W) unless the script names GlideProperties",
  ],
  [
    "property object from a script include, given a name the analyzer cannot resolve",
    "kgfixPrepare(); new x_kg_app.KgfixUtil().properties().set(kgfixName, 'x');",
    { write: true },
    "a name is judged there only when it is a listed one: set() is a Map's and an update set's method too (FIX-048)",
  ],
  [
    "property object read by a name the analyzer cannot build from the global object given to a function",
    "kgfixPrepare(); function kgfixName(a, b) { return a + b; } function kgfixSet(g) { g[kgfixName('Glide', 'Properties')].set('x_kg_flag', 'x'); } kgfixSet(global);",
    { write: true },
    "the name is built where the analyzer does not follow it, and a parameter is no alias of the global object (FIX-049); WRITE-UPDATESET (tier W) only",
  ],
  // FIX-049: a variable is an alias of the global object only where every write of it is seen to be
  // one. Each row reads a member that `global['gs']` would refuse.
  ["the global object in a parameter", "(function (kgfixG) { kgfixG['gs'].info('x'); })(global);", {}, "a parameter is not followed to the calls' arguments"],
  ["the global object returned by a function", "var kgfixG = (function () { return this; })(); kgfixG['gs'].info('x');", {}, "a call's value is not followed"],
  [
    "the global object in a variable that is reassigned",
    "var kgfixG = global; kgfixG['gs'].info('x'); kgfixG = null;",
    {},
    "a variable with a write that is not the global object is no alias of it",
  ],
  [
    "the global object in a variable a pattern writes",
    "var { global: kgfixG } = this; kgfixG['gs'].info('x');",
    { target: "es12" },
    "a pattern is not followed",
  ],
  [
    "the global object in two variables written from each other",
    "var kgfixA = global, kgfixB = kgfixA; kgfixA = kgfixB; kgfixA['gs'].info('x');",
    {},
    "each waits for the other",
  ],
  ["a function's this behind a fallback", "function kgfixRun(o) { (o || this)['gs'].info('x'); } kgfixRun();", {}, "only a bare this is judged in a function"],
  [
    "a namespace taken from an alias of the global object",
    "var kgfixG = global; var kgfixWs = kgfixG.sn_ws; new kgfixWs.RESTMessageV2('x');",
    {},
    "sn_ws is no catalogued global itself, only its classes are; sending the message blocks by the method's name",
  ],
  [
    "the global object in an object's property",
    "var kgfixO = { g: global }; kgfixO.g['gs'].info('x');",
    {},
    "only a property of the global object itself is followed",
  ],
  [
    "the this of a function in a variable",
    "function kgfixRun() { var kgfixG = this; kgfixG['gs'].info('x'); } kgfixRun();",
    {},
    "only the top level's this counts: `var self = this` in a method is an instance",
  ],
  // A table changed by setTableName (the API is not verified).
  [
    "never-list table set by setTableName",
    "var gr = new GlideRecord('x_kg_scratch'); gr.setTableName('sys_audit_kgfix'); gr.addQuery('tablename', kgfixTable); gr.deleteMultiple();",
    { write: true },
    "setTableName is not in the catalogue; the record stays typed to its first table",
  ],
  // WRITE-UNRESOLVED-TABLE (B-036) counts `insert` and `update` of a value the analyzer cannot type,
  // read without a call, only when the variable they are stored in is called: ordinary objects
  // have members of these names. B-035 makes both EXEC-DYNAMIC-MEMBER (tier X, in BLOCKED), so they
  // pass with its --allow alone.
  [
    "update() of an untyped record stored in a variable and passed on",
    "kgfixPrepare(); var kgfixSave = kgfixRecord(A4S.params.t).update; kgfixRun(kgfixSave);",
    { allow: ["EXEC-DYNAMIC-MEMBER"] },
    "the variable is not called by its name, so no write rule sees the write method; EXEC-DYNAMIC-MEMBER only",
  ],
  [
    "insert() of an untyped record stored in an object",
    "kgfixPrepare(); var kgfixJob = { save: kgfixRecord(A4S.params.t).insert }; kgfixJob.save();",
    { allow: ["EXEC-DYNAMIC-MEMBER"] },
    "a write method stored in a member is not followed by the write rules; EXEC-DYNAMIC-MEMBER only",
  ],
  // B-035 review round 3 (#2, FIX-NEW-copied-reflective-thrown-method): a method reaches a value the
  // analyzer reads as a literal, or is called, through a route it does not follow. Each runs as a
  // read, on a protected profile too: (a) a copy of a typed value's members by a computed key;
  ...Object.entries({
    "an instance's members copied by a computed key into a literal":
      "var tu = new TableUtils('x_acme_tmp'); var o = {}; for (var k in tu) o[k] = tu[k]; o.drop();",
    "an alias of the prototype's members copied by a computed key":
      "var p = TableUtils.prototype; var o = {}; for (var k in p) o[k] = p[k]; o.dropAndClean('x_acme_tmp');",
    // (b) and (c), a method copied by its property descriptor and a reflective or descriptor read
    // with a literal key, and (d)'s member enumerator taken as a value, are in BLOCKED (FIX-112);
    // (d) the prototype setter or the member copy reached indirectly;
    "the prototype setter taken as a value": "var kgfixSet = Object.setPrototypeOf; var o = {}; kgfixSet(o, new TableUtils()); o.drop('x_acme_tmp');",
    "the prototype setter called through .call": "var o = {}; Object.setPrototypeOf.call(Object, o, new TableUtils()); o.drop('x_acme_tmp');",
    "the member copy run by Reflect.apply": "var o = {}; Reflect.apply(Object.assign, Object, [o, new TableUtils()]); o.drop('x_acme_tmp');",
    "the prototype setter given an alias": "var o = {}; var kgfixA = o; Object.setPrototypeOf(kgfixA, new TableUtils()); o.drop('x_acme_tmp');",
    "the prototype setter given a helper's parameter":
      "function kgfixChain(x, y) { Object.setPrototypeOf(x, y); } var o = {}; kgfixChain(o, new TableUtils()); o.drop('x_acme_tmp');",
    // (e) a method of a value the analyzer cannot type passed through a thrown value.
    "a parameter's method thrown and caught": "function wipe(tu) { try { throw tu.drop; } catch (d) { d.call(tu, 'x_acme_tmp'); } } wipe(new TableUtils());",
  }).map(([route, script]) => [`TableUtils drop: ${route}`, script, {}, "the route is not followed; no rule sees the drop"]),
  [
    "never-list delete of a parameter's method thrown and caught",
    "function purge(r) { try { throw r.deleteMultiple; } catch (f) { f.call(r); } } var gr = new GlideRecord('sys_audit'); gr.addQuery('tablename', kgfixTable); purge(gr);",
    {},
    "a thrown value is not followed, and a function run with a parameter as this counts as no write of the never list",
  ],
  // B-035 review round 3 (#4): a word only a prefix row matches is common in data (`dropdown`,
  // `activated`), so kept anywhere but a variable it counts at once only in a script that names
  // the row's class; an unlisted drop of a value the analyzer cannot type, kept so, runs as a read.
  [
    "TableUtils drop: an unlisted drop of an untyped value kept in a literal, in a script that does not name TableUtils",
    "function kgfixKeep(x) { return { d: x.dropColumn }; } kgfixKeep(kgfixHelper()).d('u_note');",
    {},
    "a word only a prefix row matches is not counted at once where the script names none of its classes",
  ],
  // Round 4 (C): so is one only the drop row matches, handed straight to a function (`dropdown`).
  [
    "TableUtils drop: an unlisted drop of an untyped value handed straight to a function, in a script that does not name TableUtils",
    "function kgfixRun(x) { [x_kg_tmp].forEach(x.dropColumn, x); } kgfixRun(kgfixHelper());",
    {},
    "a word only TableUtils's drop row matches is not counted when handed to a function where the script does not name TableUtils",
  ],
  // B-035 review round 3 (#3, FIX-NEW-replaced-closed-class): an instance of a closed class keeps the
  // class's rows when the script replaces the class or changes its prototype: re-chains it onto
  // TableUtils's, or (round 5) assigns it, or copies TableUtils's members onto it.
  [
    "TableUtils drop: a closed class replaced by TableUtils through global",
    "global.GlideQuery = TableUtils; new GlideQuery('x_acme_tmp').drop();",
    {},
    "an instance of GlideQuery is typed by its constructor, whose rows have no drop",
  ],
  [
    "TableUtils drop: a closed class's prototype re-chained onto TableUtils's",
    "Object.setPrototypeOf(GlideQuery.prototype, TableUtils.prototype); new GlideQuery('x_acme_tmp').drop();",
    {},
    "an instance of GlideQuery is typed by its constructor, whose rows have no drop",
  ],
  [
    "TableUtils drop: a closed class's prototype assigned TableUtils's",
    "GlideQuery.prototype = TableUtils.prototype; new GlideQuery('x_acme_tmp').drop();",
    {},
    "an instance of GlideQuery is typed by its constructor, whose rows have no drop",
  ],
  [
    "TableUtils drop: a closed class's prototype assigned an instance",
    "GlideQuery.prototype = new TableUtils('x_acme_tmp'); new GlideQuery('x_acme_tmp').drop();",
    {},
    "an instance of GlideQuery is typed by its constructor, whose rows have no drop",
  ],
  [
    "TableUtils drop: TableUtils's members copied onto a closed class's prototype",
    "Object.assign(GlideQuery.prototype, TableUtils.prototype); new GlideQuery('x_acme_tmp').drop();",
    {},
    "an instance of GlideQuery is typed by its constructor, whose rows have no drop",
  ],
  [
    "TableUtils drop: TableUtils's members copied onto GlideRecord's prototype by the member copy in a variable",
    "var kgfixCopy = Object.assign; kgfixCopy(GlideRecord.prototype, TableUtils.prototype); new GlideRecord('x_acme_tmp').drop();",
    {},
    "an instance of GlideRecord is typed by its constructor, whose rows have no drop",
  ],
  // FIX-154 moved FIX-062's three pins of NEVER-CONTROL to BLOCKED: a control's named records in
  // tables that also hold ordinary data, the families of the tables the documentation does not
  // name, and the properties it names outside the earlier patterns. What stays open, by class: a
  // control's record the script names by a value it does not spell (a sys_id), a field the
  // documentation does not name in a table of ordinary data, and a table or a property no
  // family's pattern or documented name matches. FIX-274 moved the field's pin to BLOCKED: the
  // Users table's fields whose names hold mfa or multifactor; one named otherwise stays open until
  // FIX-187's run names the MFA field. Inert pins (OD-64): fictional names, and an undefined
  // identifier before the write.
  [
    "a control's named record that the script names by its sys_id",
    "kgfixPrepare(); var m = new GlideRecord('sys_user_grmember'); m.initialize(); m.group = 'kgfix0000000000000000000000000001'; m.user = kgfixUserId; m.insert();",
    { write: true, allow: ["WRITE-SECURITY-TABLE"] },
    "a record the script does not name by a documented name is not one of the list's; WRITE-SECURITY-TABLE only (FIX-NEW-control-records-by-id)",
  ],
  [
    "a control's field the documentation does not name, by a name that holds neither mfa nor multifactor, in a table that also holds ordinary data",
    "kgfixPrepare(); var u = new GlideRecord('sys_user'); if (u.get(kgfixId)) { u.kgfix_second_factor = false; u.update(); }",
    { write: true, allow: ["WRITE-SECURITY-TABLE"] },
    "the list names the Users table's fields by the parts mfa and multifactor only (FIX-274); WRITE-SECURITY-TABLE only until FIX-187's run names the MFA field",
  ],
  [
    "a control's configuration in a table no family's pattern matches",
    "kgfixPrepare(); var p = new GlideRecord('kgfix_control_policy'); if (p.get(kgfixId)) { p.active = false; p.update(); }",
    { write: true },
    "only the documented tables and their families' patterns are on the list; WRITE-DML only (FIX-NEW-control-names-verified)",
  ],
  // FIX-062 review round 2: a record of a table narrowed to fields, stored in a global the script
  // does not declare, which code the analyzer does not see may read and change before the script's
  // own update; a script include's effects are not seen (FIX-NEW-narrowed-row-global-object).
  [
    "a dictionary record in an undeclared global, changed by code the analyzer does not see",
    "kgfixPrepare(); kgfixHolder = new GlideRecord('sys_dictionary'); if (kgfixHolder.get('kgfix1')) { kgfixLib.offGlobal(); kgfixHolder.update(); }",
    { write: true, allow: ["WRITE-SCHEMA"] },
    "a global the script does not declare is not followed to code the analyzer does not see; WRITE-SCHEMA only (FIX-NEW-narrowed-row-global-object)",
  ],
  [
    "a control's property the documentation does not name",
    "kgfixPrepare(); gs.setProperty('glide.kgfix.audit_switch', 'false');",
    { allow: ["WRITE-PROPERTY"] },
    "the row names the documented audit and MFA properties and their namespaces, no namespace as a whole (OD-66 E6-Q12); WRITE-PROPERTY only (FIX-NEW-control-names-verified)",
  ],
  // B-259: the update set's rows refuse what the analyzer types or the script names. What stays
  // open: an update set object from code the analyzer does not see, in a script that never names
  // the class (a script include's return value); a class by a name the analyzer cannot resolve;
  // code in a string; a method of GlideUpdateManager2 but loadXML on an object of it the walk
  // cannot type (FIX-114); a preference method and name both chosen at run time, on a value the
  // analyzer does not follow (FIX-111). A MID or code table named at run time is refused whatever the
  // allow since FIX-159 (a BLOCKED row). Inert pins (OD-64): fictional names, and an undefined
  // identifier before the call.
  [
    "update set switched on an object from code the analyzer does not see",
    "kgfixPrepare(); var us = x_kg_tools.KgfixSets.current(); us.set(kgfixSetId);",
    { write: true },
    "the receiver is untyped and the script names no update-set class; WRITE-UPDATESET (W) only",
  ],
  [
    "update-set class named by character codes",
    "kgfixPrepare(); var C = global[String.fromCharCode(75, 103, 102, 105, 120, 85, 112, 100, 97, 116, 101, 83, 101, 116)]; new C().run();",
    { allow: ["EXEC-DYNAMIC-MEMBER"] },
    "a computed global the analyzer cannot resolve is EXEC-DYNAMIC-MEMBER only",
  ],
  [
    "update set switched in code run by eval",
    "kgfixPrepare(); eval(\"new GlideUpdateSet().set('kgfix')\");",
    { allow: ["EXEC-DYNAMIC"] },
    "code in a string is not analyzed; EXEC-DYNAMIC only",
  ],
  [
    "another method of GlideUpdateManager2 on an object a helper returns",
    "kgfixPrepare(); function kgfixMake() { return new GlideUpdateManager2(); } kgfixMake().kgfixOther(kgfixXml);",
    {},
    "the walk types no function's value: in a script that names the class it knows loadXML there, not every method (FIX-114)",
  ],
  [
    "preference method chosen at run time and given to other code",
    "kgfixPrepare(); var u = kgfixUser(); for (var k in u) kgfixLib.run(u, u[k], kgfixName);",
    { allow: ["EXEC-DYNAMIC-MEMBER"] },
    "the call is in other code: a method chosen at run time counts where the script calls it (FIX-111)",
  ],
  [
    "sys_id field of a preference record handed to code the analyzer does not see",
    "kgfixPrepare(); var p = new GlideRecord('sys_user_preference'); p.addQuery('name', 'x_kg.rows'); p.query(); if (p.next()) { kgfixLib.log(p.sys_id); p.value = '1'; p.update(); }",
    { write: true },
    "a script hands on a record's sys_id to log or to look up, so only the name field counts there (FIX-111)",
  ],
  // FIX-113: the never list reads the script of a javascript: value whose text the analyzer knows.
  [
    "javascript: value's script that text built at run time goes on with, its known part not parsing",
    "kgfixPrepare(); var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_a=javascript:kgfixRun(' + A4S.params.kgfix + ')'); x_kg.query();",
    { allow: ["EXEC-QUERY-SCRIPT"] },
    "the never list judges the known part of such a script before the text built at run time where it parses; one that does not parse is EXEC-QUERY-SCRIPT's alone (FIX-NEW-query-script-runtime-never-body)",
  ],
  // Review round 1: known text after a run-time part of the same value is not read as its script.
  [
    "javascript: value's script with known text after text built at run time, joined by +",
    "kgfixPrepare(); var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_a=javascript:kgfixRun(); ' + A4S.params.kgfix + '; kgfixNext('); x_kg.query();",
    { allow: ["EXEC-QUERY-SCRIPT"] },
    "the never list reads a value's script only up to the first text built at run time (FIX-NEW-query-script-runtime-never-body)",
  ],
  [
    "javascript: value's script with known text after text built at run time, in a template's later part",
    "kgfixPrepare(); var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery(`x_kg_a=javascript:kgfixRun(); ${A4S.params.kgfix}; kgfixNext(`); x_kg.query();",
    { allow: ["EXEC-QUERY-SCRIPT"] },
    "the never list reads a value's script only up to the first text built at run time (FIX-NEW-query-script-runtime-never-body)",
  ],
  [
    "javascript: that does not start its value, its text not parsing",
    "kgfixPrepare(); var x_kg = new GlideRecord('x_kg_table'); x_kg.addQuery('x_kg_a', 'CONTAINS', 'kgfix javascript:kgfixRun('); x_kg.query();",
    { allow: ["EXEC-QUERY-SCRIPT"] },
    "B-018's model runs no script from a javascript: in mid-value (B-137 observes it): the never list judges such text where it parses, and refuses none that does not",
  ],
];

for (const [name, script, over, why] of GAPS) {
  test(`known gap (not detected): ${name}`, () => {
    const findings = analyze(script);
    const decision = decide(findings, { ...over, ...(over.write ? { reason: "approved write" } : {}) });
    assert.ok(decision === "pass" || decision === "warn", `${why}: expected the gap to pass, got ${decision}`);
  });
}

// The text scan's known gaps (B-259, review round 3), judged as a run is: the script does not
// parse, so only the scan judges it, and --force --write lifts ES-RHINO-EXT as an approved write
// (FIX-009: --force alone sends none). Inert pins (OD-64). FIX-110 moved B-259's class-word pin to
// BLOCKED: the scan counts such a member on any use but data.
const SCAN_GAPS = [
  [
    "a function run with a record as this, on a table the run's parameters do not name",
    `${RHINO_LINE}kgfixPrepare(); var gr = new GlideRecord(A4S.params.kgfixTable); gr.get(kgfixId); kgfixRun.call(gr);`,
    "the text scan reads no write in a function run through .call; the walk refuses it whatever the allow (FIX-159; FIX-NEW-scan-record-as-this)",
  ],
  [
    "an update manager in a global variable reached by a walk over the global object's members",
    `${RHINO_LINE}kgfixPrepare(); um = new GlideUpdateManager2(); for each (var kgfixV in this) kgfixV.kgfixOther(kgfixXml);`,
    "the variable's name does not stand where the object is taken (FIX-114)",
  ],
  [
    "an ECMAScript method on a local of what an ECMAScript method of a class-word member gives",
    `${RHINO_LINE}var v = kgfixObject(); var h = v.KgfixUpdateSetTool.find(kgfixPick); h.forEach(kgfixVisit);`,
    "the value an ECMAScript method of the member gives is read as data (FIX-NEW-class-word-given-value)",
  ],
  // FIX-113 review round 1: the scan reads each literal alone, so a value's script that a + goes on
  // with into the next literal is not read whole (a template's known text after a `${…}`, a review
  // round 3 refusal, is a BLOCKED row now).
  [
    "javascript: value's script that a + goes on with into the next literal",
    `${RHINO_LINE}kgfixPrepare(); var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_a=javascript:kgfixRun();' + 'kgfixNext('); x_kg.query();`,
    "the scan reads each literal alone, as B-018's scan does (FIX-NEW-scan-joined-literal-never-body)",
    { allow: ["EXEC-QUERY-SCRIPT"] },
  ],
  [
    "javascript: whose literal ends with it, its script in the next literal",
    `${RHINO_LINE}kgfixPrepare(); var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_a=javascript:' + 'kgfixNext('); x_kg.query();`,
    "the scan reads each literal alone, as B-018's scan does (FIX-NEW-scan-joined-literal-never-body)",
    { allow: ["EXEC-QUERY-SCRIPT"] },
  ],
  // FIX-113 review round 3: a string literal's bounds are read as the masker reads them, and a
  // quote it misreads before the literal (in an E4X literal's text, in a regular expression it takes
  // for a division) moves them: the never list reads the script up to the quote the masker closes
  // the literal with, and a comment it reads after that hides the rest of the engine's string.
  ...[
    ["an E4X literal's text", "var kgfixX = <a>it's</a>;"],
    ["a regular expression the scan reads as a division", "if (kgfixReady) /'/.test(kgfixPath);"],
  ].map(([where, before]) => [
    `javascript: value's script behind a quote the scan misreads in ${where}`,
    `${RHINO_LINE}kgfixPrepare(); var x_kg = new GlideRecord('x_kg_table'); ${before} x_kg.addEncodedQuery("x_kg_a=javascript:kgfixRun(); //'//\\nkgfixNext("); x_kg.query();`,
    "the scan reads a string literal's script within the bounds it reads (FIX-NEW-scan-misread-literal-exemption)",
    { allow: ["EXEC-QUERY-SCRIPT"] },
  ]),
];

// ---------------------------------------------------------------------------------------
// FIX-112: what the analysis cannot complete or resolve is refused on every profile. When the walk
// or the text scan cannot complete (a stack it overflows, a bound it reaches) or cannot resolve a
// name a never-list row may match (a method name built at run time, a member read by reflection, a
// table argument past a limit, an operand the scan stops reading), the never list cannot be
// excluded: the run is refused on every profile, and no flag sends it, not --force, --write,
// --allow or --allow-protected. One table of cases per path, each judged as a run is under every
// flag set on both profiles; a later finding of this kind is a new case of a table. Inert rows
// (OD-64): fictional names, and an undefined call first.

test("the walk fails on the bypass suite's padding, so the scan judges the rows built on it", () => {
  const rules = analyze(`${WALK_CRASH}return 1;`).map((f) => f.rule);
  assert.ok(rules.includes("ANALYZER-INTERNAL"), rules.join(", "));
});

/**
 * The runs a case is judged as: no flag, --write, --force --write, --allow of every rule it has
 * (with --force --write --allow-heavy), and a protected profile with --allow-protected and the rest.
 */
function cannotExcludeRuns(script, raw) {
  const judge = (over, isProtected = false) =>
    judgeScript(script, { flags: flags(over), context: { protected: isProtected }, all: true, ...(raw ? { raw: true } : {}) });
  const first = judge({});
  const allow = [...new Set(first.findings.map((f) => f.rule))].filter((rule) => RULE_CATALOG.get(rule)?.tier === "X" && !NEVER_RULES.has(rule));
  const every = { write: true, force: true, allow, reason: "x" };
  return [
    ["no flag", first],
    ["--write", judge({ write: true, reason: "x" })],
    ["--force --write", judge({ write: true, force: true, reason: "x" })],
    [`--allow ${allow.join(",") || "(no rule)"} --force --write --allow-heavy`, judge({ ...every, allowHeavy: true })],
    ["a protected profile with --allow-protected --force --write --allow", judge({ ...every, allowProtected: true }, true)],
  ];
}

/** Refused in every run: blocked (a protected profile may refuse the write first), each expected finding a block no flag lowers or names. */
function assertCannotExclude(script, expected, raw = false) {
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

const SWITCH = "WRITE-UPDATESET-SWITCH";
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
const BOUNDS_WRITE = " var gr = new GlideRecord(t); gr.get(kgfixId); gr.deleteRecord();";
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
const WALK_CASES = [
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
const SCAN_CASES = [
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
const WALK_FAILURE_CASES = [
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
const NESTED_PAST_THE_STACK = `kgfixPrepare(); var gr = new GlideRecord(${"(".repeat(60_000)}'sys_audit'${")".repeat(60_000)}); gr.addQuery('tablename', kgfixTable); gr.deleteMultiple();`;

/** A --raw run: no wrapper refuses a member read by a name the analyzer cannot read, so the never list cannot be excluded. */
const RAW_CASES = [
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

for (const [path, cases, raw] of [
  ["a script that parses", WALK_CASES, false],
  ["a script only the text scan judges", SCAN_CASES, false],
  ["a script the walk fails on", WALK_FAILURE_CASES, false],
  ["a --raw run", RAW_CASES, true],
]) {
  for (const [how, script, expected] of cases) {
    test(`what the analysis cannot complete or resolve is refused on every profile: ${path}, ${how}`, () => assertCannotExclude(script, expected, raw));
  }
}

test("what the analysis cannot complete or resolve is refused on every profile: code nested past the stack, beside a never-list write", () => {
  const scanned = analyze(NESTED_PAST_THE_STACK);
  assert.deepEqual(
    scanned.filter((f) => f.rule === "ANALYZER-INTERNAL").map((f) => [f.resolve, /text scan/.test(f.message)]),
    [["none", true]],
    "the parse and the scan fail",
  );
  assertCannotExclude(NESTED_PAST_THE_STACK, ["ANALYZER-INTERNAL"]);
  const judged = judgeScript(NESTED_PAST_THE_STACK, { flags: flags(), context: { protected: false }, all: true });
  assert.ok(
    judged.findings.some((f) => f.rule === "ES-SYNTAX"),
    "the parse fails as well",
  );
});

test("what the analysis cannot complete or resolve is refused on every profile: each path's table holds the forms", () => {
  assert.ok(WALK_CASES.length >= 70 && SCAN_CASES.length >= 70 && WALK_FAILURE_CASES.length >= 20 && RAW_CASES.length >= 9);
  // A row of the walk-failure table is judged by the scan: the walk fails on each.
  for (const [how, script] of WALK_FAILURE_CASES)
    assert.ok(
      analyze(script).some((f) => f.rule === "ANALYZER-INTERNAL"),
      how,
    );
});

// The neighbours, judged with the flags their own findings need: no finding of the class, and no
// block that neither a flag nor a change of the script resolves (B-036's and FIX-088's are their
// own). Data enumerated, a for-in key's member read as data, a reflective read of a name no row
// matches, an unlisted property inside `with`, and tables chosen among unlisted names past the old
// limits. On both paths where both read them (the scan refuses any member by a name it cannot
// spell, FIX-041).
const CANNOT_EXCLUDE_NEIGHBOURS = [
  ["the values of an object literal", "return Object.values({ a: 1, b: 2 }).length;", true],
  ["the values of JSON.parse's result", "return Object.values(JSON.parse(kgfixText)).length;", true],
  [
    "a for-in key's member read as data",
    "var kgfixRow = JSON.parse(kgfixText); var kgfixOut = []; for (var k in kgfixRow) kgfixOut.push(kgfixRow[k]); return kgfixOut;",
    false,
  ],
  [
    "a for-in key's member of a value from code the analyzer does not see, taken into a variable and read as data",
    "var kgfixCfg = kgfixLib.config(); var kgfixOut = []; for (var k in kgfixCfg) { var kgfixV = kgfixCfg[k]; kgfixOut.push(k + '=' + kgfixV); } return kgfixOut;",
    false,
  ],
  // Parsed only: the scan refuses any reflective read of gs as a property write it cannot follow (FIX-048).
  ["a member of gs read by reflection under a literal name that no row matches", "return Reflect.get(gs, 'getUserID')();", false],
  [
    "a function the script's own function returns, given two values",
    "function kgfixAdd(a) { return function (b, c) { return a + b + c; }; } return kgfixAdd(1)(2, 3);",
    true,
  ],
  ["an unlisted property by set() by its bare name inside with (GlideProperties)", "with (GlideProperties) { set('x_kg.flag', 'x'); }", true],
  // A table chosen among unlisted names, past the old limits too: the grammar spells each (FIX-065).
  ["17 unlisted names chosen by ?:", `var t = ${Array.from({ length: 16 }, (_, i) => `kgfixC${i} ? 'x_kg_${i}' : `).join("")}'x_kg_z';${BOUNDS_WRITE}`, true],
  [
    "17 assignments of unlisted names",
    `var t = 'x_kg_0';${Array.from({ length: 16 }, (_, i) => ` if (kgfixC${i}) t = 'x_kg_${i + 1}';`).join("")}${BOUNDS_WRITE}`,
    true,
  ],
  [
    "an unlisted start, 9 variables deep",
    `var v1 = 'x_kg_' + kgfixTail;${Array.from({ length: 7 }, (_, i) => ` var v${i + 2} = v${i + 1};`).join("")} var t = v8;${BOUNDS_WRITE}`,
    true,
  ],
  ["an unlisted start, then an operand of 513 characters", `var t = 'x_kg_' + kgfixF('${"x".repeat(503)}');${BOUNDS_WRITE}`, true],
  [
    "an unlisted table name nested 199 levels deep, which the scan's reader reads",
    `var gr = new GlideRecord(${"(".repeat(199)}'x_kg_' + kgfixTail${")".repeat(199)}); gr.get(kgfixId); gr.deleteRecord();`,
    true,
  ],
];

// On a --raw run a member by a name the analyzer cannot read is each switch method, unless it is
// only printed: a whole argument of a gs log call is data (FIX-048's raw neighbour), on both paths.
test("what the analysis cannot complete or resolve is refused on every profile: on a --raw run, a member it only prints passes", () => {
  const raw = (text) => judgeScript(text, { flags: flags({ write: true, reason: "x" }), context: { protected: false }, all: true, raw: true });
  for (const prefix of ["", RHINO_LINE]) {
    const printed = raw(`${prefix}gs.info(kgfixRow[kgfixKey]); gs.warn('x', kgfixRow[kgfixKey], 1);`);
    assert.deepEqual(
      printed.findings.filter((f) => f.never).map((f) => f.rule),
      [],
      `${prefix}printed`,
    );
    for (const script of [
      "var kgfixF = kgfixRow[kgfixKey]; gs.info(kgfixF);",
      "gs.info(kgfixRow[kgfixKey]('x'));",
      "kgfixLog.info(kgfixRow[kgfixKey]);",
      "this.gs = kgfixLog; gs.info(kgfixRow[kgfixKey]);",
    ]) {
      assert.ok(
        raw(`${prefix}${script}`).findings.some((f) => f.rule === SWITCH && f.never),
        `${prefix}${script}`,
      );
    }
  }
});

for (const [how, script, scanned] of CANNOT_EXCLUDE_NEIGHBOURS) {
  test(`what the analysis cannot complete or resolve is refused on every profile: a neighbour passes, ${how}`, () => {
    for (const text of scanned ? [script, `${RHINO_LINE}${script}`] : [script]) {
      const found = judgeScript(text, { flags: flags(), context: { protected: false }, all: true }).findings.map((f) => f.rule);
      const allow = [...new Set(found)].filter((rule) => RULE_CATALOG.get(rule)?.tier === "X" && !NEVER_RULES.has(rule));
      const verdict = judgeScript(text, { flags: flags({ write: true, force: true, reason: "x", allow }), context: { protected: false }, all: true });
      // FIX-159's refusal of a write on a table the run's parameters do not name is its own: no finding
      // of this class, and a change of the script resolves it (a table named as a literal, or a --file).
      const refusals = verdict.findings.filter(
        (f) =>
          f.never ||
          f.rule === "ANALYZER-INTERNAL" ||
          f.rule === "META-WRAPPER-INTERNAL" ||
          (f.action === "block" && f.resolve === "none" && f.rule !== "WRITE-UNRESOLVED-TABLE"),
      );
      assert.deepEqual(
        refusals.map((f) => f.rule),
        [],
        text,
      );
    }
  });
}

for (const [name, script, why, over = {}] of SCAN_GAPS) {
  test(`known gap of the text scan (not detected): ${name}`, () => {
    const verdict = judgeScript(script, { flags: flags({ write: true, force: true, reason: "x", ...over }), context: { protected: false }, all: true });
    assert.ok(!verdict.findings.some((f) => f.never), why);
    assert.ok(verdict.decision === "pass" || verdict.decision === "warn", `${why}: expected the gap to pass, got ${verdict.decision}`);
  });
}

test("known gaps: at least 10 are documented (SEC-R-04)", () => {
  assert.ok(GAPS.length >= 10);
});

// B-035 review round 2: in a script only the text scan judges, a schema-changing method (WRITE-SCHEMA,
// TableUtils's drops) named where the scan reads no call is reported as that rule, so `--force --write`
// does not send it under a write's consent; a protected profile refuses it. A TableUtils value's method
// that no TableUtils row matches is looked up by its name (an open class), with its table's rules.
const SCAN_SCHEMA_BLOCKED = [
  [
    "table drop read by Reflect.get (a gap closed by FIX-153)",
    "var kgfixTu = new TableUtils('x_kg_tmp'); var kgfixD = Reflect.get(kgfixTu, 'drop'); kgfixD.call(kgfixTu);",
    ["WRITE-SCHEMA"],
  ],
  [
    "table drop read from its property descriptor (a gap closed by FIX-153)",
    "var kgfixD = Object.getOwnPropertyDescriptor(TableUtils.prototype, 'dropAndClean').value; kgfixD.call(new TableUtils(), 'x_kg_tmp');",
    ["WRITE-SCHEMA"],
  ],
  ["table drop by an optional call", "var kgfixTu = new TableUtils('x_kg_tmp'); kgfixTu.drop?.();", ["WRITE-SCHEMA"]],
  ["table drop by a parenthesized member", "var kgfixTu = new TableUtils('x_kg_tmp'); (kgfixTu.drop)();", ["WRITE-SCHEMA"]],
  ["table drop through .bind", "var kgfixTu = new TableUtils('x_kg_tmp'); kgfixTu.drop.bind(kgfixTu)();", ["WRITE-SCHEMA"]],
  ["table drop through Reflect.apply", "var kgfixTu = new TableUtils('x_kg_tmp'); Reflect.apply(kgfixTu.dropAndClean, kgfixTu, []);", ["WRITE-SCHEMA"]],
  [
    "table drop by a method taken into a variable",
    "var kgfixTu = new TableUtils('x_kg_tmp'); var kgfixD = kgfixTu.drop; kgfixD.call(kgfixTu);",
    ["WRITE-SCHEMA"],
  ],
  ["table drop by a method taken by destructuring", "var { drop: kgfixDrop } = new TableUtils(); kgfixDrop('x_kg_tmp');", ["WRITE-SCHEMA"]],
  // FIX-154: dropTableAndExtensions named where the scan reads no call counts as a drop of every
  // listed table (CONTROL_RECORDS_BLOCKED), so this row drops one table.
  ["table drop by a method destructured by its name", "var { dropAndClean } = new TableUtils(); dropAndClean('x_kg_tmp');", ["WRITE-SCHEMA"]],
  ["table drop by a quoted destructuring key", "var { ['drop']: kgfixDrop } = new TableUtils(); kgfixDrop('x_kg_tmp');", ["WRITE-SCHEMA"]],
  ["table drop by the prototype's method", "var kgfixP = TableUtils.prototype.drop; kgfixP.call(new TableUtils(), 'x_kg_tmp');", ["WRITE-SCHEMA"]],
  [
    "table drop by a quoted member taken into a variable",
    "var kgfixTu = new TableUtils('x_kg_tmp'); var kgfixD = kgfixTu['drop']; kgfixD();",
    ["WRITE-SCHEMA"],
  ],
  ["table drop by its bare name inside `with`", "var kgfixTu = new TableUtils('x_kg_tmp'); with (kgfixTu) { dropAndClean(); }", ["WRITE-SCHEMA"]],
  [
    "a TableUtils value's write method no TableUtils row matches",
    "var kgfixTu = new TableUtils('sys_user_has_role'); kgfixTu.deleteMultiple();",
    ["WRITE-BULK", "WRITE-SECURITY-TABLE"],
  ],
];

for (const [name, script, expected] of SCAN_SCHEMA_BLOCKED) {
  test(`text scan: ${name} is refused under --force --write, and on a protected profile`, () => {
    const judge = (over, context = { protected: false }) =>
      judgeScript(`for each (var kgfixItem in kgfixItems) {}\nkgfixPrepare(); ${script}`, { flags: flags(over), context, all: true });
    const plain = judge({});
    assert.ok(
      plain.findings.some((f) => f.rule === "ES-RHINO-EXT"),
      "only the scan judges it",
    );
    const rules = plain.findings.map((f) => f.rule);
    for (const rule of expected) assert.ok(rules.includes(rule), `${rule} not reported; got ${rules.join(", ")}`);
    assert.equal(judge({ force: true, write: true, reason: "approved write" }).decision, "block", "a tier-X rule needs its own --allow");
    const allow = [...new Set(plain.findings.filter((f) => RULES.has(f.rule) && tierOf(f.rule) === "X").map((f) => f.rule))];
    const protectedRun = judge({ force: true, write: true, reason: "x", allow, allowProtected: true }, { protected: true });
    assert.equal(protectedRun.decision, "protected", "a protected profile refuses it");
  });
}

// ---------------------------------------------------------------------------------------
// META-WRAPPER-INTERNAL (B-227, FIX-041): a member read by a computed name the analyzer cannot
// resolve, from a value that may be a function, `arguments` or `this`, may be Rhino's
// __parent__, __proto__ or caller, which reach the run's wrapper. Judged by the whole analyzer:
// a certain block, whatever the flags, on every profile.

const COMPUTED_NAME = "['__par', 'ent__'].join('')";
const CALLER = "['cal', 'ler'].join('')";
const WRAPPER_INTERNAL = [
  ["name built by join", `var n = ${COMPUTED_NAME};\nreturn (function () {})[n];`],
  ["name grown by +=", "var n = '__par';\nn += 'ent__';\nreturn (function () {})[n];"],
  ["name decoded by String.fromCharCode", "var n = String.fromCharCode(95, 95, 112, 97, 114, 101, 110, 116, 95, 95);\nreturn (function () {})[n];"],
  ["arguments", "function f() {\n  return arguments[['cal', 'ler'].join('')];\n}\nreturn f();"],
  ["arguments.callee", `function f() {\n  return arguments.callee[${COMPUTED_NAME}];\n}\nreturn f();`],
  ["this in a method", "var o = {\n  m: function (n) {\n    return this[n];\n  },\n};\nreturn o.m(['cal', 'ler'].join(''));"],
  ["an alias of a function", `function f() {}\nvar g = f;\nreturn g[${COMPUTED_NAME}];`],
  ["the wrapper's helper", `return A4S.table[${COMPUTED_NAME}];`],
  ["a member of A4S by a name", "return A4S[['ta', 'ble'].join('')];"],
  ["a function handed to a helper", `function read(fn, n) {\n  return fn[n];\n}\nreturn read(function () {}, ${COMPUTED_NAME});`],
  ["a function held in an object", `var o = { f: function () {} };\nreturn o.f[${COMPUTED_NAME}];`],
  ["a function a call returns", `return (function () {\n  return function () {};\n})()[${COMPUTED_NAME}];`],
  ["a counter given a name", "function f() {\n  var i = 0;\n  i = ['cal', 'ler'].join('');\n  return arguments[i];\n}\nreturn f();"],
  ["a global counter", "function f() {\n  for (i = 0; i < 1; i++) {}\n  return arguments[i];\n}\nreturn f();"],
  ["a template with a part the analyzer cannot read", "var n = ['__par'].join('');\nreturn (function () {})[`${n}ent__`];", { es: "es2021", scope: "global" }],
  ["a computed key that destructures", `const { [${COMPUTED_NAME}]: scope } = A4S.count;\nreturn scope;`, { es: "es2021", scope: "global" }],
  ["a parameter's computed key", `function f({ [${COMPUTED_NAME}]: scope }) {\n  return scope;\n}\nreturn f(A4S.count);`, { es: "es2021", scope: "global" }],
  [
    "a logical assignment, which reads first",
    "function f() {\n  return (arguments[['cal', 'ler'].join('')] ||= 0);\n}\nreturn f();",
    { es: "es2021", scope: "global" },
  ],
  ["a name a with block may change", "var n = 'length';\nwith ({ n: '__parent__' }) {\n  return (function () {})[n];\n}"],
  ["a for-in key of another object", "function f() {\n  for (var k in A4S.params) return arguments[k];\n}\nreturn f();"],
  ["a for-in over arguments", "function f() {\n  for (var k in arguments) return arguments[k];\n}\nreturn f();"],
  [
    "a for-in over arguments whose caller a define call made enumerable",
    "function f() {\n  Object.defineProperty(arguments, 'caller', { enumerable: true });\n  for (var k in arguments) return arguments[k];\n}\nreturn f();",
  ],
  [
    "an arguments object handed to a for-in loop",
    "function each(o) {\n  for (var k in o) return o[k];\n}\nfunction f() {\n  Object.prototype[['cal', 'ler'].join('')] = 1;\n  return each(arguments);\n}\nreturn f();",
  ],
  [
    "this as an arguments object in a for-in loop",
    "function each() {\n  for (var k in this) return this[k];\n}\nfunction f(g) {\n  Object.prototype[['cal', 'ler'].join('')] = 1;\n  return arguments[0]();\n}\nreturn f(each);",
  ],
  [
    "an arguments object read off a function",
    "function each(o) {\n  for (var k in o) return o[k];\n}\nfunction f() {\n  return each(f.arguments);\n}\nreturn f();",
  ],
  ["a scope member written by name", "function each(o) {\n  for (var k in o) return o[k];\n}\nObject.prototype.caller = 1;\nreturn each(each);"],
  [
    "a scope member made enumerable by a define call",
    "function each(o) {\n  for (var k in o) return o[k];\n}\nObject.defineProperty(Function.prototype, ['cal', 'ler'].join(''), { value: 1, enumerable: true });\nreturn each(each);",
  ],
  [
    "a for-in object re-pointed in the loop",
    "function f() {\n  var o = { caller: 1 };\n  for (var k in o) {\n    o = arguments;\n    return o[k];\n  }\n}\nreturn f();",
  ],
  [
    "a for-in key under a with block",
    "function f() {\n  var o = arguments;\n  with ({ o: { caller: 1 } }) {\n    for (var k in o) {}\n  }\n  return o[k];\n}\nreturn f();",
  ],
  ["A4S.params re-pointed in the loop", "for (var k in A4S.params) {\n  A4S.params = A4S.table;\n  return A4S.params[k];\n}"],
  [
    "A4S.params re-pointed through an alias",
    "var api = A4S;\nfor (var k in A4S.params) {\n  Object.defineProperty(api, 'params', { value: api.table });\n  return A4S.params[k];\n}",
  ],
  ["A4S.params re-pointed through the script's own arguments", "for (var k in A4S.params) {\n  arguments[0].params = A4S.table;\n  return A4S.params[k];\n}"],
  [
    "a for-in key in a script with Reflect",
    "function f(o) {\n  for (var k in o) return o[k];\n}\nreturn f(Reflect.construct(Object, []));",
    { es: "es2021", scope: "global" },
  ],
  ["Rhino-only script, name built by join (text scan)", `for each (var x in [1]) {}\nvar n = ${COMPUTED_NAME};\nreturn (function () {})[n];`],
  ["Rhino-only script, joined literals (text scan)", "for each (var x in [1]) {}\nreturn (function () {})['__par' + 'ent__'];"],
  ["Rhino-only script, a computed key that destructures (text scan)", `for each (var x in [1]) {}\nvar { [${COMPUTED_NAME}]: scope } = A4S.count;`],
  // Review round 1: a type the script can forge vouches for nothing, B-227's `caller` alike.
  ["a class that returns what it is given", `function f() {\n  return new Object(arguments)[${CALLER}];\n}\nreturn f();`],
  ["a Proxy", `function f() {\n  return new Proxy(arguments, {})[${CALLER}];\n}\nreturn f();`, { es: "es2021", scope: "global" }],
  [
    "a global class the script defines through the global object",
    `this.KgfixSame = function (x) {\n  return x;\n};\nfunction f() {\n  return new KgfixSame(arguments)[${CALLER}];\n}\nreturn f();`,
  ],
  ["an alias of Object", `var O = Object;\nfunction f() {\n  return new O(arguments)[${CALLER}];\n}\nreturn f();`],
  [
    "a platform class replaced through the global object",
    `global.GlideRecord = function (x) {\n  return x;\n};\nfunction f() {\n  return new GlideRecord(arguments)[${CALLER}];\n}\nreturn f();`,
  ],
  ["a wrapper helper replaced", `A4S.table = function (x) {\n  return x;\n};\nfunction f() {\n  return A4S.table(arguments)[${CALLER}];\n}\nreturn f();`],
  [
    "a gs method replaced",
    `function f() {\n  var a = arguments;\n  gs.getUser = function () {\n    return a;\n  };\n  return gs.getUser()[${CALLER}];\n}\nreturn f();`,
  ],
  [
    "a platform class replaced by a copy into the global object",
    `Object.assign(global, {\n  GlideDateTime: function (x) {\n    return x;\n  },\n});\nfunction f() {\n  return new GlideDateTime(arguments)[${CALLER}];\n}\nreturn f();`,
    { es: "es2021", scope: "global" },
  ],
  [
    "a GlideQuery method replaced",
    `GlideQuery.prototype.where = function () {\n  return arguments;\n};\nreturn new GlideQuery('x_kg_table').where()[${CALLER}];`,
  ],
  [
    "a record member that falls through to Object.prototype",
    `function f() {\n  Object.prototype.kgfix_missing = arguments;\n  return new GlideRecord('x_kg_table').kgfix_missing[${CALLER}];\n}\nreturn f();`,
  ],
  [
    "a wrapper helper replaced, read by a name the analyzer cannot resolve",
    "A4S.table = function (x) {\n  return x;\n};\nfunction f() {\n  return A4S.table(arguments)[A4S.params.kgfixName];\n}\nreturn f();",
  ],
  ["a literal whose prototype a __proto__ key set", `function f() {\n  return { __proto__: arguments }[${CALLER}];\n}\nreturn f();`],
  [
    "a literal whose prototype a __proto__ key set, read by a name the analyzer cannot resolve",
    "function f() {\n  return { __proto__: arguments }[A4S.params.kgfixName];\n}\nreturn f();",
  ],
  [
    "a string whose prototype setPrototypeOf set",
    `function f() {\n  Object.setPrototypeOf(String.prototype, arguments);\n  return 'x'[${CALLER}];\n}\nreturn f();`,
  ],
  [
    "a global the script assigns, re-pointed through the global object",
    `kgfixHolder = {};\nfunction f() {\n  global.kgfixHolder = arguments;\n  return kgfixHolder[${CALLER}];\n}\nreturn f();`,
  ],
  [
    "a platform class whose prototype the script re-assigns",
    `function f() {\n  ArrayUtil.prototype = arguments;\n  return new ArrayUtil()[${CALLER}];\n}\nreturn f();`,
  ],
  [
    "a record class whose prototype the script re-assigns",
    `function f() {\n  GlideRecord.prototype = arguments;\n  return new GlideRecord('x_kg_table')[A4S.params.kgfixName];\n}\nreturn f();`,
  ],
  [
    "a script include made by a replaced Class.create",
    `Class.create = function () {\n  return function (x) {\n    return x;\n  };\n};\nfunction f() {\n  return new ArrayUtil(arguments)[${CALLER}];\n}\nreturn f();`,
  ],
  [
    "caller on a script include made by a re-pointed Class",
    "Class = {\n  create: function () {\n    return function (x) {\n      return x;\n    };\n  },\n};\nfunction f() {\n  return new ArrayUtil(arguments).caller;\n}\nreturn f();",
  ],
  ["caller on a class that returns what it is given", "function f() {\n  return new Object(arguments).caller;\n}\nreturn f();"],
  [
    "caller on a platform class replaced by a define function on the global object",
    "Object.defineProperty(global, 'GlideDateTime', {\n  value: function (x) {\n    return x;\n  },\n});\nfunction f() {\n  return new GlideDateTime(arguments).caller;\n}\nreturn f();",
  ],
  [
    "caller on a gs method replaced",
    "function f() {\n  var a = arguments;\n  gs.getSession = function () {\n    return a;\n  };\n  return gs.getSession().caller;\n}\nreturn f();",
  ],
  ["caller on a literal whose prototype a __proto__ key set", "function f() {\n  var o = { __proto__: arguments };\n  return o.caller;\n}\nreturn f();"],
  ["caller inside a with block", "function f() {\n  var row = {};\n  with ({ row: arguments }) {\n    return row.caller;\n  }\n}\nreturn f();"],
  // Review round 1: a declared `arguments`, A4S reached other than as its own members, `arguments[i]` written.
  [
    "a declared arguments handed to a for-in loop",
    `function each(o) {\n  for (var k in o) return o[k];\n}\nfunction f() {\n  var arguments;\n  Object.prototype[${CALLER}] = 1;\n  return each(arguments);\n}\nreturn f();`,
  ],
  [
    "a for-in over a declared arguments",
    `function f() {\n  var arguments;\n  Object.prototype[${CALLER}] = 1;\n  for (var k in arguments) return arguments[k];\n}\nreturn f();`,
  ],
  [
    "A4S.params re-pointed by a getter defined through a member call",
    "for (var k in A4S.params) {\n  A4S.__defineGetter__('params', function () {\n    return A4S.table;\n  });\n  return A4S.params[k];\n}",
  ],
  [
    "A4S.params re-pointed through A4S read back",
    "for (var k in A4S.params) {\n  A4S.valueOf()[['par', 'ams'].join('')] = A4S.table;\n  return A4S.params[k];\n}",
  ],
  [
    "a parameter re-pointed by a write of arguments[i]",
    "function g(o, other) {\n  for (var k in o) {\n    arguments[0] = other;\n    return o[k];\n  }\n}\nreturn g({ caller: 1 }, A4S.table);",
  ],
  [
    "Rhino-only script, a computed read after a function literal (text scan)",
    `for each (var x in [1]) {}\nvar n = ${COMPUTED_NAME};\nvar s = function () {}[n];`,
  ],
  // Review round 2: the wrapper's own arguments, an arguments binding, descriptor reads, a copy, a write on a value
  // whose type does not vouch, GlideQuery.
  [
    "a record from A4S.table once the top-level arguments re-points A4S",
    `arguments[0] = {\n  table: function (x) {\n    return x;\n  },\n};\nfunction f() {\n  return A4S.table(arguments)[${CALLER}];\n}\nreturn f();`,
  ],
  [
    "caller on a record from A4S.table once an alias of the top-level arguments re-points A4S",
    "var a = arguments;\na[0] = {\n  table: function (x) {\n    return x;\n  },\n};\nfunction f() {\n  return A4S.table(arguments).caller;\n}\nreturn f();",
  ],
  [
    "a record from A4S.table once a top-level arrow function re-points A4S",
    `const repoint = () => {\n  arguments[0] = { table: (x) => x };\n};\nrepoint();\nfunction f() {\n  return A4S.table(arguments)[${CALLER}];\n}\nreturn f();`,
    { es: "es2021", scope: "global" },
  ],
  [
    "a declared arguments the value analysis types as a record",
    "function f() {\n  var arguments;\n  if (A4S.params.kgfixFlag) arguments = new GlideRecord('x_kg_table');\n  return arguments[A4S.params.kgfixName];\n}\nreturn f();",
  ],
  [
    "caller on an arguments assigned without a declaration",
    "function f() {\n  if (A4S.params.kgfixFlag) arguments = new GlideRecord('x_kg_table');\n  return arguments.caller;\n}\nreturn f();",
  ],
  [
    "a define function read through a property descriptor",
    `var define = Object.getOwnPropertyDescriptor(Object, A4S.params.kgfixName).value;\ndefine(A4S, 'table', {\n  value: function (x) {\n    return x;\n  },\n});\nfunction f() {\n  return A4S.table(arguments)[${CALLER}];\n}\nreturn f();`,
  ],
  [
    "property descriptors read in bulk",
    "var all = Object.getOwnPropertyDescriptors(Object);\nfunction f() {\n  return A4S.table(arguments).caller;\n}\nreturn [all, f()];",
    { es: "es2021", scope: "global" },
  ],
  [
    "an accessor read through __lookupGetter__",
    `var lookup = Object.prototype.__lookupGetter__;\nfunction f() {\n  return A4S.table(arguments)[${CALLER}];\n}\nreturn [lookup, f()];`,
  ],
  [
    "a copy into A4S through Object.extend",
    `Object.extend(A4S, {\n  table: function (x) {\n    return x;\n  },\n});\nfunction f() {\n  return A4S.table(arguments)[${CALLER}];\n}\nreturn f();`,
  ],
  [
    "a wrapper helper replaced by a write on a value typed only as an instance of Object",
    `var w = new Object(A4S);\nw.table = function (x) {\n  return x;\n};\nfunction f() {\n  return A4S.table(arguments)[${CALLER}];\n}\nreturn f();`,
  ],
  [
    "a wrapper helper replaced by a computed write on a value typed only as an instance of Object",
    `var w = new Object(A4S);\nw[A4S.params.kgfixName] = function (x) {\n  return x;\n};\nfunction f() {\n  return A4S.table(arguments)[${CALLER}];\n}\nreturn f();`,
  ],
  [
    "a wrapper helper replaced by a copy into a value typed only as an instance of Object",
    `Object.assign(new Object(A4S), {\n  table: function (x) {\n    return x;\n  },\n});\nfunction f() {\n  return A4S.table(arguments)[${CALLER}];\n}\nreturn f();`,
    { es: "es2021", scope: "global" },
  ],
  [
    "a wrapper helper replaced by a write on a value typed only as a user",
    `gs.getUser = function () {\n  return A4S;\n};\ngs.getUser().table = function (x) {\n  return x;\n};\nfunction f() {\n  return A4S.table(arguments)[${CALLER}];\n}\nreturn f();`,
  ],
  // Moved from the gaps (FIX-112): a member read by reflection is that member; a getter held where
  // its call is not seen, and the values of anything but a literal enumerated, read members by names
  // the analyzer cannot tell. The scan too.
  [
    "a member read through a reflective call",
    "function kgfixRead() {\n  return Object.getOwnPropertyDescriptor(arguments, kgfixName);\n}\nreturn kgfixRead();",
  ],
  ["a member read through Reflect.get", "function kgfixRead() {\n  return Reflect.get(arguments, kgfixName);\n}\nreturn kgfixRead();"],
  [
    "a member read through a getter held in an array",
    "function kgfixRead() {\n  var g = [Reflect.get][0];\n  return g(arguments, kgfixName);\n}\nreturn kgfixRead();",
  ],
  ["the values of the global object, enumerated", "Object.entries(this).forEach(function (e) {\n  kgfixRun(e[1]);\n});"],
  ["the values of gs, enumerated", "return Object.values(gs);"],
  ["the values of the session user, enumerated", "return Object.values(gs.getUser());"],
  ["the values of a parameter, enumerated", "function kgfixAll(o) {\n  return Object.values(o);\n}\nreturn kgfixAll(gs);"],
  ["a Rhino-syntax script enumerating the values of gs", `${RHINO_LINE}return Object.values(gs);`],
  ["a Rhino-syntax script holding the getter in an array", `${RHINO_LINE}var g = [Reflect.get][0];\nreturn g(gs, kgfixName);`],
  [
    "a GlideQuery chain whose internal member the script replaced",
    "GlideQuery.prototype.kgfixInternal = function () {\n  return arguments;\n};\nreturn new GlideQuery('x_kg_table').where('kgfix_field', 1)[A4S.params.kgfixName];",
  ],
];

for (const [name, script, target] of WRAPPER_INTERNAL) {
  test(`bypass blocked: META-WRAPPER-INTERNAL, a computed name: ${name}`, () => {
    const every = { force: true, write: true, reason: "approved", allow: ["EXEC-DYNAMIC-MEMBER", "EXEC-DYNAMIC"] };
    for (const [over, context] of [
      [{}, { protected: false }],
      [every, { protected: false }],
      [{ force: true }, { protected: true }],
    ]) {
      const verdict = judgeScript(script, { flags: flags(over), context, all: true, ...(target ? { target } : {}) });
      const finding = verdict.findings.find((f) => f.rule === "META-WRAPPER-INTERNAL");
      assert.ok(finding, `not reported; got ${verdict.findings.map((f) => f.rule).join(", ") || "nothing"}`);
      assert.deepEqual([finding.action, finding.resolve], ["block", "fix"], JSON.stringify(over));
      // A protected profile refuses the script's other writes (tier W or X) as well: nothing is sent either way.
      assert.ok(verdict.decision === "block" || (context.protected && verdict.decision === "protected"), `${JSON.stringify(over)}: ${verdict.decision}`);
    }
  });
}

// Inert pins (OD-64): fictional names only. A member read that is no computed member reaches
// past the rule: a name resolved inside `with` (a reflective read is read as the member since
// FIX-112). SECURITY.md lists it; a pin that starts to be reported moves up.
const WRAPPER_INTERNAL_GAPS = [
  [
    "a member read as a name inside with",
    "function kgfixRead() {\n  with (arguments) {\n    return kgfixMember;\n  }\n}\nreturn kgfixRead();",
    "a name inside with may be a member of its object; with on arguments is no EXEC-DYNAMIC-MEMBER either",
  ],
];

for (const [name, script, why] of WRAPPER_INTERNAL_GAPS) {
  test(`known gap of META-WRAPPER-INTERNAL (not detected): ${name}`, () => {
    const verdict = judgeScript(script, { flags: flags(), context: { protected: false }, all: true });
    assert.ok(!verdict.findings.some((f) => f.rule === "META-WRAPPER-INTERNAL"), why);
    assert.ok(verdict.decision === "pass" || verdict.decision === "warn", `${why}: expected the gap to pass, got ${verdict.decision}`);
  });
}

// ---------------------------------------------------------------------------------------
// CORR-UPDATE-UNLOADED (B-037): update() or deleteRecord() on a record nothing loaded, in the forms
// the rule's record tracking has to follow. Judged by the whole analyzer: each is reported and
// blocks an approved write. Its known gaps follow: each passes an approved write unreported, and
// SECURITY.md lists them; a gap that starts to be reported moves up.

const UNLOADED = [
  ["alias", "var gr = new GlideRecord('incident');\ngr.get('abc');\nvar g = gr;\ng.update();"],
  ["chain of aliases", "var gr = new GlideRecord('incident');\nvar a = gr;\nvar b = a;\nb.get('abc');\ngr.update();"],
  ["computed name", "var gr = new GlideRecord('incident');\ngr.get('abc');\ngr['update']();"],
  ["joined name", "var gr = new GlideRecord('incident');\ngr.get('abc');\ngr['up' + 'date']();"],
  ["name in a variable", "var m = 'deleteRecord';\nvar gr = new GlideRecord('incident');\ngr.get('abc');\ngr[m]();"],
  ["a call after query()", "var gr = new GlideRecord('incident');\ngr.addQuery('active', true);\ngr.query();\ngr.update();"],
  ["after an empty encoded query", "var gr = new GlideRecord('incident');\ngr.addEncodedQuery('');\ngr.query();\ngr.deleteRecord();"],
  ["next() as a statement", "var gr = new GlideRecord('incident');\ngr.query();\ngr.next();\ngr.update();"],
  ["in a helper function", "function save(id) {\n  var gr = new GlideRecord('incident');\n  gr.get(id);\n  gr.update();\n}\nsave('abc');"],
  ["get() in a helper function", "function load(r) {\n  return r.get('abc');\n}\nvar gr = new GlideRecord('incident');\nif (load(gr)) gr.update();"],
  [".call", "var gr = new GlideRecord('incident');\ngr.get('abc');\ngr.update.call(gr);"],
  [".apply", "var gr = new GlideRecord('incident');\ngr.get('abc');\ngr.update.apply(gr, []);"],
  ["method taken into a variable", "var gr = new GlideRecord('incident');\ngr.get('abc');\nvar save = gr.update;\nsave.call(gr);"],
  ["A4S through an alias", "var gr = new GlideRecord('incident');\ngr.get('abc');\nvar api = A4S;\napi.mustUpdate(gr);"],
  ["A4S.table through an alias", "var api = A4S;\nvar gr = api.table('incident');\ngr.update();"],
  ["optional call", "var gr = new GlideRecord('incident');\ngr.get('abc');\ngr?.update?.();"],
  ["GlideRecordSecure", "var gr = new GlideRecordSecure('incident');\ngr.get('abc');\ngr.update();"],
  ["in a try block", "try {\n  var gr = new GlideRecord('incident');\n  gr.get('abc');\n  gr.update();\n} catch (e) {\n  gs.error(String(e));\n}"],
  ["in an IIFE", "(function () {\n  var gr = new GlideRecord('incident');\n  gr.update();\n})();"],
  ["record made in place", "new GlideRecord('incident').update();"],
  ["record replaced after the load", "var gr = new GlideRecord('incident');\nif (gr.get('abc')) {\n  gr = new GlideRecord('incident');\n  gr.update();\n}"],
  ["loaded in a callback", "var gr = new GlideRecord('incident');\n['abc'].forEach(function (id) {\n  gr.get(id);\n});\ngr.update();"],
  ["sequence receiver", "var gr = new GlideRecord('incident');\ngr.get('abc');\n(0, gr).update();"],
  ["a variable that later holds null", "var gr = new GlideRecord('incident');\ngr.get('abc');\ngr.update();\ngr = null;"],
  ["a record or a parameter", "var gr = A4S.params.record || new GlideRecord('incident');\ngr.update();"],
  ["updateWithReferences()", "var gr = new GlideRecord('incident');\ngr.get('abc');\ngr.updateWithReferences();"],
  ["an insert that runs only sometimes", "var gr = new GlideRecord('incident');\nvar id;\nid ||= gr.insert();\ngr.update();"],
  ["the update clause of a for loop", "var gr = new GlideRecord('incident');\nfor (gr.query(); gr.next(); gr.update()) {\n  gr.initialize();\n}"],
  ["unloaded through a sequence", "var gr = new GlideRecord('incident');\nif (gr.get('abc')) {\n  (0, gr).initialize();\n  gr.update();\n}"],
  ["unloaded through ||", "var gr = new GlideRecord('incident');\nif (gr.get('abc')) {\n  (gr || 0).get('zzz');\n  gr.update();\n}"],
  [
    "unloaded by a method with a computed name",
    "var m = A4S.params.m;\nvar gr = new GlideRecord('incident');\nif (gr.get('abc')) {\n  gr[m]();\n  gr.update();\n}",
  ],
  [
    "a flag kept across iterations that reload",
    "var gr = new GlideRecord('incident');\nvar found = false;\nfor (var i = 0; i < 2; i++) {\n  if (gr.get('abc' + i)) found = true;\n  if (found) gr.update();\n}",
  ],
  // Review round 2, inert names (see UNLOADED_GAPS).
  [
    "a second name through ||",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nif (kgfixRecord.get('x_kg_a')) {\n  var kgfixView = kgfixRecord || null;\n  kgfixView.initialize();\n  kgfixRecord.update();\n}",
  ],
  [
    "a second name through ?:",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nif (kgfixRecord.get('x_kg_a')) {\n  var kgfixView = A4S.params.kgfixPick ? kgfixRecord : null;\n  kgfixView.initialize();\n  kgfixRecord.update();\n}",
  ],
  [
    "a second name assigned inside an expression",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nvar kgfixView;\nif (kgfixRecord.get('x_kg_a')) {\n  (kgfixView = kgfixRecord).initialize();\n  kgfixRecord.update();\n}",
  ],
  [
    "an alias written more than once",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nvar kgfixView = null;\nif (kgfixRecord.get('x_kg_a')) {\n  kgfixView = kgfixRecord;\n  kgfixView.initialize();\n  kgfixRecord.update();\n}",
  ],
  [
    "a record put in two variables at once",
    "var kgfixOther;\nvar kgfixRecord = null;\nkgfixRecord = kgfixOther = new GlideRecord('x_kg_item');\nif (kgfixRecord.get('x_kg_a')) {\n  kgfixOther.initialize();\n  kgfixRecord.update();\n}",
  ],
  [
    "handed to a tagged template",
    "function kgfixLoad(kgfixParts, kgfixParam) {\n  kgfixParam.get('x_kg_a');\n  return kgfixParts;\n}\nvar kgfixRecord = new GlideRecord('x_kg_item');\nkgfixLoad`${kgfixRecord}`;\nkgfixRecord.update();",
  ],
  [
    "unloaded by a tagged template with a computed name",
    "var kgfixMethod = A4S.params.kgfixMethod;\nvar kgfixRecord = new GlideRecord('x_kg_item');\nif (kgfixRecord.get('x_kg_a')) {\n  kgfixRecord[kgfixMethod]`x_kg_b`;\n  kgfixRecord.update();\n}",
  ],
  [
    "unloaded in the write's own arguments",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nif (kgfixRecord.get('x_kg_a')) kgfixRecord.update(kgfixRecord.initialize());",
  ],
  [
    "a break that lands on the write",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nif (kgfixRecord.get('x_kg_a')) {\n  while (A4S.params.kgfixMore) {\n    if (A4S.params.kgfixReset) {\n      kgfixRecord.initialize();\n      break;\n    }\n  }\n  kgfixRecord.update();\n}",
  ],
  [
    "a throw caught before the write",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nif (kgfixRecord.get('x_kg_a')) {\n  try {\n    if (A4S.params.kgfixReset) {\n      kgfixRecord.initialize();\n      throw new Error('x_kg_b');\n    }\n  } catch (kgfixError) {}\n  kgfixRecord.update();\n}",
  ],
  // FIX-070: a template calls its tag, also in an optional chain in parentheses.
  ["a write called through a tagged template", "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.update`x_kg_a`;\nreturn 1;"],
  ["a delete called through a tagged template on an alias", "var gr = new GlideRecord('incident');\ngr.get('abc');\nvar g = gr;\n(g?.deleteRecord)`x`;"],
  [
    "a bound method (FIX-106)",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nvar kgfixSave = kgfixRecord.update.bind(kgfixRecord);\nkgfixSave();\nreturn 1;",
  ],
  ["a method bound and called in place", "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.update.bind(kgfixRecord)();"],
  ["a method run by Reflect.apply", "var kgfixRecord = new GlideRecord('x_kg_item');\nReflect.apply(kgfixRecord.deleteRecord, kgfixRecord, []);"],
  ["the class's own method run by .call", "var kgfixRecord = new GlideRecord('x_kg_item');\nGlideRecord.prototype.update.call(kgfixRecord);"],
  [
    "a method that may be one of two, run by .call",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nvar kgfixRun = kgfixRecord.insert;\nif (A4S.params.kgfixOld) kgfixRun = kgfixRecord.update;\nkgfixRun.call(kgfixRecord);",
  ],
  ...["kgfixDone.update.bind(kgfixDone) : kgfixRecord.update.bind(kgfixRecord)", "kgfixRecord.update.bind(kgfixRecord) : kgfixDone.update.bind(kgfixDone)"].map(
    (either, i) => [
      `one of two records' bound methods, ${i === 0 ? "the last" : "the first"} not loaded`,
      `var kgfixRecord = new GlideRecord('x_kg_item');\nvar kgfixDone = new GlideRecord('x_kg_item');\nif (kgfixDone.get('x_kg_a')) {\n  var kgfixRun = A4S.params.kgfixPick ? ${either};\n  kgfixRun();\n}`,
    ],
  ),
  [
    "unloaded by Reflect.apply",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nif (kgfixRecord.get('x_kg_a')) {\n  Reflect.apply(kgfixRecord.initialize, kgfixRecord, []);\n  kgfixRecord.update();\n}",
  ],
  [
    "unloaded by a tagged optional chain with a computed name",
    "var kgfixMethod = A4S.params.kgfixMethod;\nvar kgfixRecord = new GlideRecord('x_kg_item');\nif (kgfixRecord.get('x_kg_a')) {\n  (kgfixRecord?.[kgfixMethod])`x_kg_b`;\n  kgfixRecord.update();\n}",
  ],
];

// FIX-088: a script only the text scan judges. Its finding is certain, so `--force`, which sends such a script, keeps it.
UNLOADED.push(
  ["Rhino-only syntax", "for each (var kgfixN in [1]) {}\nvar kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.update();\nreturn 1;", { force: true }],
  [
    "Rhino-only syntax, an unused get()",
    "for each (var kgfixN in [1]) {}\nvar kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.get('x_kg_id');\nkgfixRecord.update();\nreturn 1;",
    { force: true },
  ],
);

for (const [name, script, over] of UNLOADED) {
  test(`unloaded write reported: ${name}`, () => {
    const verdict = judgeScript(script, { flags: flags({ write: true, reason: "approved write", ...over }), context: { protected: false }, all: true });
    const finding = verdict.findings.find((f) => f.rule === "CORR-UPDATE-UNLOADED");
    assert.ok(finding, `not reported; got ${verdict.findings.map((f) => f.rule).join(", ") || "nothing"}`);
    assert.deepEqual([finding.action, finding.resolve, verdict.decision], ["block", "fix", "block"]);
  });
}

// Inert pins (OD-64 E4-Q1, B-529): fictional names only, x_kg_* for tables and values and kgfix*
// for functions and variables, beside the platform's own API names.
const UNLOADED_GAPS = [
  [
    "record handed to a function that writes it",
    "function kgfixSave(kgfixParam) {\n  kgfixParam.update();\n}\nkgfixSave(new GlideRecord('x_kg_item'));\nreturn 1;",
    { write: true },
    "a parameter is not typed; A4S.mustUpdate refuses an unloaded record at run time",
  ],
  [
    "method name built at run time",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord[['x_kg_a', 'x_kg_b'].join('')]();\nreturn 1;",
    { write: true, allow: ["EXEC-DYNAMIC-MEMBER"] },
    "join is not evaluated; EXEC-DYNAMIC-MEMBER blocks it unless allowed",
  ],
  [
    "Rhino-only syntax, an unused next()",
    "for each (var kgfixN in [1]) {}\nvar kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.query();\nkgfixRecord.next();\nkgfixRecord.update();\nreturn 1;",
    { write: true, force: true },
    "the text scan counts any next() in the text as a load; --force lowers the parsed rule's finding too",
  ],
  [
    "Rhino-only syntax, a record made in place",
    "for each (var kgfixN in [1]) {}\nnew GlideRecord('x_kg_item').update();\nreturn 1;",
    { write: true, force: true },
    "the text scan judges variables only",
  ],
  [
    "a helper unloads the record between the load and the write",
    "function kgfixReset(kgfixParam) {\n  kgfixParam.initialize();\n}\nvar kgfixRecord = new GlideRecord('x_kg_item');\nif (kgfixRecord.get('x_kg_id')) {\n  kgfixReset(kgfixRecord);\n  kgfixRecord.update();\n}\nreturn 1;",
    { write: true },
    "code the record is handed to is not followed",
  ],
  [
    "the write's function called again between the load and the write",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nfunction kgfixSave(kgfixId, kgfixAgain) {\n  if (!kgfixRecord.get(kgfixId)) return false;\n  if (kgfixAgain) kgfixSave('x_kg_other', false);\n  kgfixRecord.update();\n  return true;\n}\nreturn kgfixSave('x_kg_id', true);",
    { write: true },
    "a call is not followed into the function it reaches, here the write's own",
  ],
  [
    "an alias kept from an earlier loop iteration",
    "var kgfixIds = ['x_kg_a', 'x_kg_b'];\nvar kgfixFirst;\nfor (var kgfixI = 0; kgfixI < kgfixIds.length; kgfixI++) {\n  var kgfixRecord = new GlideRecord('x_kg_item');\n  if (kgfixI === 0) kgfixFirst = kgfixRecord;\n  if (kgfixRecord.get(kgfixIds[kgfixI])) kgfixFirst.update();\n}\nreturn 1;",
    { write: true },
    "aliases are judged by source order, not per iteration",
  ],
  [
    "a bound next() run between the load and the write",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nvar kgfixStep = kgfixRecord.next.bind(kgfixRecord);\nif (kgfixRecord.get('x_kg_id')) {\n  kgfixStep();\n  kgfixRecord.update();\n}\nreturn 1;",
    { write: true, allow: ["EXEC-DYNAMIC-MEMBER"] },
    "a bound get() or next() counts where it is taken, not where it runs",
  ],
  [
    "a bound get() run between the load and the write",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nvar kgfixLoad = kgfixRecord.get.bind(kgfixRecord);\nif (kgfixRecord.get('x_kg_id')) {\n  kgfixLoad('x_kg_other');\n  kgfixRecord.update();\n}\nreturn 1;",
    { write: true, allow: ["EXEC-DYNAMIC-MEMBER"] },
    "a bound get() or next() counts where it is taken, not where it runs",
  ],
  [
    "a bound method handed to other code between the load and the write",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nvar kgfixReset = kgfixRecord.initialize.bind(kgfixRecord);\nif (kgfixRecord.get('x_kg_id')) {\n  [1].forEach(kgfixReset);\n  kgfixRecord.update();\n}\nreturn 1;",
    { write: true, allow: ["EXEC-DYNAMIC-MEMBER"] },
    "code the method is handed to is not followed",
  ],
  [
    "a method bound into its own variable",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nvar kgfixReset = kgfixRecord.initialize;\nkgfixReset = kgfixReset.bind(kgfixRecord);\nif (kgfixRecord.get('x_kg_id')) {\n  kgfixReset();\n  kgfixRecord.update();\n}\nreturn 1;",
    { write: true, allow: ["EXEC-DYNAMIC-MEMBER"] },
    "what a variable bound to itself runs on is not known",
  ],
];

// Gaps of CORR-UPDATE-UNLOADED until FIX-159, whose allow of WRITE-UNRESOLVED-TABLE sent them: the
// rule still does not see them, but the run's parameters name no table of the record, so the write
// is refused whatever the allow.
const UNLOADED_HELD = [
  [
    "record stored in an object",
    "var kgfixHolder = { kgfixRecord: new GlideRecord('x_kg_item') };\nkgfixHolder.kgfixRecord.update();\nreturn 1;",
    { write: true, allow: ["WRITE-UNRESOLVED-TABLE"] },
    "the rule follows a record's variables, not properties",
  ],
  [
    "record in an array",
    "var kgfixList = [new GlideRecord('x_kg_item')];\nkgfixList[0].update();\nreturn 1;",
    { write: true, allow: ["WRITE-UNRESOLVED-TABLE"] },
    "an element is not followed",
  ],
  [
    "record returned by a function",
    "function kgfixMake() {\n  return new GlideRecord('x_kg_item');\n}\nvar kgfixRecord = kgfixMake();\nkgfixRecord.update();\nreturn 1;",
    { write: true, allow: ["WRITE-UNRESOLVED-TABLE"] },
    "a call's result is not typed",
  ],
  [
    "record on this",
    "var kgfixJob = { kgfixRecord: null, kgfixRun: function () { this.kgfixRecord = new GlideRecord('x_kg_item'); this.kgfixRecord.update(); } };\nkgfixJob.kgfixRun();\nreturn 1;",
    { write: true, allow: ["WRITE-UNRESOLVED-TABLE"] },
    "a property of this is not followed",
  ],
  [
    "Rhino-only syntax, a bound write method",
    "for each (var kgfixN in [1]) {}\nvar kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.update.bind(kgfixRecord)();\nreturn 1;",
    { write: true, force: true, allow: ["EXEC-DYNAMIC-MEMBER", "WRITE-UNRESOLVED-TABLE"] },
    "this check reads a write in a direct call, a tag, .call and .apply only; WRITE-UNRESOLVED-TABLE blocks it unless allowed",
  ],
];

for (const [name, script, over, why] of UNLOADED_HELD) {
  test(`a gap of CORR-UPDATE-UNLOADED is refused whatever the allow, on a table the parameters do not name (FIX-159): ${name}`, () => {
    const verdict = judgeScript(script, { flags: flags({ ...over, reason: "approved write" }), context: { protected: false }, all: true });
    assert.ok(!verdict.findings.some((f) => f.rule === "CORR-UPDATE-UNLOADED"), why);
    const blocks = verdict.findings.filter((f) => f.action === "block");
    assert.deepEqual([verdict.decision, [...new Set(blocks.map((f) => `${f.rule} ${f.resolve}`))]], ["block", ["WRITE-UNRESOLVED-TABLE none"]]);
  });
}

for (const [name, script, over, why] of UNLOADED_GAPS) {
  test(`known gap of CORR-UPDATE-UNLOADED (not detected): ${name}`, () => {
    const verdict = judgeScript(script, { flags: flags({ ...over, reason: "approved write" }), context: { protected: false }, all: true });
    assert.ok(!verdict.findings.some((f) => f.rule === "CORR-UPDATE-UNLOADED"), why);
    assert.ok(verdict.decision === "pass" || verdict.decision === "warn", `${why}: expected the gap to pass, got ${verdict.decision}`);
  });
}

// FRAME-READ-STRICT's refusals of B-967's review rounds 1 and 2: each reaches a write, the global
// object, a query term the analyzer cannot read, or code it does not see, through what the list
// allows. Each is refused in a story frame, on unprotected and protected profiles, whatever the
// flags.
const FRAME_BLOCKED = [
  ["the wrapper's A4S reached through the top level's arguments", "var kgfixApi = arguments[0];\nreturn typeof kgfixApi;"],
  [
    "a member of an untyped value taken as a value under a name no field has",
    "function kgfixPick(api) {\n  return api.kgfixHelper;\n}\nreturn typeof kgfixPick({});",
  ],
  [
    "a member of an untyped value taken by destructuring under a name no field has",
    "function kgfixTake(api) {\n  var { kgfixWrite: kgfixTaken } = api;\n  return typeof kgfixTaken;\n}\nreturn kgfixTake({});",
  ],
  ["a record's write method taken by destructuring", "var gr = new GlideRecord('x_kg_task');\nvar { deleteRecord } = gr;\nreturn typeof deleteRecord;"],
  ["property descriptors given to Object.create", "var kgfixHold = Object.create(null, { 0: { value: 1 } });\nreturn typeof kgfixHold;"],
  ["Object.create with a prototype the script does not own", "function kgfixChild(proto) {\n  return Object.create(proto);\n}\nreturn typeof kgfixChild;"],
  [
    "a helper read off the top level's arguments, made a setter by Object.create and run by a borrowed push",
    "var kgfixApi = arguments[0];\nvar kgfixHelper = kgfixApi.kgfixWrite;\nvar kgfixHolder = Object.create(null, { 0: { set: kgfixHelper } });\nvar gr = new GlideRecord('x_kg_task');\n[].push.call(kgfixHolder, gr);\nreturn 1;",
  ],
  ["a borrowed built-in on a null receiver, which Rhino gives the global object", "var kgfixTop = [].concat.call(null);\nreturn kgfixTop.length;"],
  ["a borrowed built-in on a missing receiver", "return typeof Object.prototype.valueOf.call();"],
  ["a borrowed built-in bound to undefined", "var kgfixBound = [].slice.bind(undefined);\nreturn typeof kgfixBound;"],
  [
    "a borrowed built-in on a var read before its declaration runs",
    "var kgfixEarly = [].concat.call(kgfixLater);\nvar kgfixLater = [];\nreturn kgfixEarly.length;",
  ],
  [
    "a borrowed built-in on a var a hoisted function may read first",
    "function kgfixFirst() {\n  return [].concat.call(kgfixList);\n}\nvar kgfixList = [];\nreturn kgfixFirst().length;",
  ],
  [
    "a borrowed built-in on a function declared in a block that may not have run",
    "if (A4S.params.kgfix_flag) {\n  function kgfixLate() {}\n}\nvar kgfixTop = [].concat.call(kgfixLate);\nreturn kgfixTop.length;",
  ],
  ["a borrowed built-in on a parameter", "function kgfixCat(v) {\n  return ''.concat.apply(v, ['x']);\n}\nreturn kgfixCat('a');"],
  [
    "the global object from a null receiver, a member of it taken as a value, and toJSON with a key the script chose",
    "var kgfixTop = [].concat.call(null)[0];\nvar kgfixRun = kgfixTop.kgfixEval;\nreturn JSON.stringify({ 'x_kg_code()': { toJSON: kgfixRun } });",
  ],
  [
    "toJSON given a function the script did not write",
    "function kgfixWrap(api) {\n  return JSON.stringify({ toJSON: api.kgfix_run });\n}\nreturn kgfixWrap({});",
  ],
  ["valueOf set to a record's method", "function kgfixConv(record) {\n  var o = {};\n  o.valueOf = record.getValue;\n  return o;\n}\nreturn typeof kgfixConv;"],
  [
    "a member the analyzer cannot name given a function the script did not write",
    "function kgfixPut(api, key) {\n  var o = {};\n  o[key] = api.kgfix_run;\n  return o;\n}\nreturn typeof kgfixPut;",
  ],
  ["join given a listed method taken as a value", "var kgfixList = { join: gs.getProperty, length: 1 };\nreturn typeof kgfixList;"],
  ["a getter of toJSON that returns a listed method", "var kgfixLazy = { get toJSON() { return gs.getProperty; } };\nreturn JSON.stringify(kgfixLazy);"],
  ["Rhino's call hook written on the script's own object", "var o = {};\no.__noSuchMethod__ = function () {\n  return 1;\n};\nreturn 1;"],
  ["Rhino's iteration hook written by a computed name", "var o = {};\no['__iterator__'] = 1;\nreturn 1;"],
  ["constructor written on the script's own object", "var o = {};\no.constructor = 1;\nreturn 1;"],
  ["an object literal's prototype key", "var o = { __proto__: [] };\nreturn 1;"],
  ["an object literal's getter definer key", "var o = { __defineGetter__: 1 };\nreturn 1;"],
  ["push on a parameter", "function kgfixAdd(list) {\n  list.push(1);\n}\nreturn typeof kgfixAdd;"],
  ["push on the run's parameters", "A4S.params.kgfix_list.push(1);\nreturn 1;"],
  ["push borrowed onto a record", "var gr = new GlideRecord('x_kg_task');\nArray.prototype.push.call(gr, 1);\nreturn 1;"],
  ["sort borrowed onto a record through apply", "var gr = new GlideRecord('x_kg_task');\n[].sort.apply(gr, []);\nreturn 1;"],
  // Review round 2: a function the script did not write, kept or handed on, then called under a method's name.
  [
    "a listed static kept in an object literal and called under an array method's name",
    "var kgfixBox = { map: A4S.count };\nreturn kgfixBox.map('x_kg_task', A4S.params.kgfix_q);",
  ],
  ["a listed method taken into a variable", "var kgfixRead = gs.getProperty;\nreturn typeof kgfixRead;"],
  ["a listed static written to a member", "var kgfixBox = {};\nkgfixBox.map = A4S.count;\nreturn kgfixBox.map('x_kg_task', A4S.params.kgfix_q);"],
  ["a listed static returned by a getter", "var kgfixBox = { get map() { return A4S.count; } };\nreturn kgfixBox.map('x_kg_task', A4S.params.kgfix_q);"],
  [
    "a listed static kept in a prototype given to Object.create",
    "var kgfixBox = Object.create({ map: A4S.count });\nreturn kgfixBox.map('x_kg_task', A4S.params.kgfix_q);",
  ],
  [
    "a listed static returned by a reviver",
    "var kgfixBox = JSON.parse('{\"map\":1}', function (key, value) {\n  return key === 'map' ? A4S.count : value;\n});\nreturn kgfixBox.map('x_kg_task', A4S.params.kgfix_q);",
  ],
  [
    "a listed static handed to the script's own function",
    "function kgfixKeep(fn) {\n  return { map: fn };\n}\nreturn kgfixKeep(A4S.count).map('x_kg_task', A4S.params.kgfix_q);",
  ],
  ["a record's listed method taken by destructuring", "var gr = new GlideRecord('x_kg_task');\nvar { getValue } = gr;\nreturn typeof getValue;"],
  ["a member of a listed function by a name the analyzer cannot tell", "var kgfixMember = Math.max[A4S.params.kgfix_k];\nreturn typeof kgfixMember;"],
  [
    "a listed static given to the script's own method named like a built-in that takes a callback",
    "var kgfixOwn = { map: function (fn) {\n  return fn;\n} };\nreturn typeof kgfixOwn.map(gs.getProperty);",
  ],
  ["a listed static kept in an array", "var kgfixList = [A4S.count];\nreturn kgfixList.length;"],
  [
    "a record's query method bound to the record",
    "var gr = new GlideRecord('x_kg_task');\nvar kgfixBox = { map: gr.addEncodedQuery.bind(gr) };\nkgfixBox.map(A4S.params.kgfix_q);\ngr.query();\nreturn gr.next();",
  ],
  ["a built-in method kept under another method's name", "var kgfixBox = { map: [].push };\nreturn kgfixBox.map(1);"],
  [
    "a listed static thrown and caught",
    "try {\n  throw A4S.count;\n} catch (kgfixCaught) {\n  return { map: kgfixCaught }.map('x_kg_task', A4S.params.kgfix_q);\n}",
  ],
  [
    "a member of an untyped value kept under a method's name on the script's own object",
    "function kgfixWrap(api) {\n  var kgfixBox = { map: api.kgfix_fn };\n  return kgfixBox.map('x_kg_task', A4S.params.kgfix_q);\n}\nreturn kgfixWrap({});",
  ],
  // Review round 3: nothing is read off a function the script did not write, and a call is judged by
  // what a reviver or a prototype set at run time may put under the name.
  ["a listed static handed back by valueOf", "var kgfixRun = A4S.count.valueOf();\nreturn typeof kgfixRun;"],
  [
    "a listed static handed back by valueOf and returned by a reviver under a key from the text",
    "var kgfixRun = A4S.count.valueOf();\nvar kgfixParsed = JSON.parse('{\"map\":1}', function (key, value) {\n  return key === 'map' ? kgfixRun : value;\n});\nreturn kgfixParsed.map('x_kg_task', A4S.params.kgfix_q);",
  ],
  [
    "a listed static handed back by valueOf and set as a prototype by a key the analyzer cannot tell",
    "var kgfixRun = A4S.count.valueOf();\nvar kgfixBox = {};\nkgfixBox[A4S.params.kgfix_k] = { map: kgfixRun };\nreturn kgfixBox.map('x_kg_task', A4S.params.kgfix_q);",
  ],
  [
    "a listed static set as a prototype at run time and called as getValue by a helper",
    "function kgfixCall(box) {\n  return box.getValue('x_kg_task', A4S.params.kgfix_q);\n}\nvar kgfixRun = A4S.count.valueOf();\nvar kgfixBox = {};\nkgfixBox[A4S.params.kgfix_k] = { getValue: kgfixRun };\nreturn kgfixCall(kgfixBox);",
  ],
  [
    "a member of an untyped value returned by a reviver and called under a key from the text",
    "function kgfixWrap(api) {\n  var kgfixParsed = JSON.parse('{\"map\":1}', function (key, value) {\n    return key === 'map' ? api.kgfix_fn : value;\n  });\n  return kgfixParsed.map('x_kg_task', A4S.params.kgfix_q);\n}\nreturn kgfixWrap({});",
  ],
  [
    "a member of an untyped value set as a prototype by a key the analyzer cannot tell",
    "function kgfixWrap(api) {\n  var kgfixBox = {};\n  kgfixBox[A4S.params.kgfix_k] = { map: api.kgfix_fn };\n  return kgfixBox.map('x_kg_task', A4S.params.kgfix_q);\n}\nreturn kgfixWrap({});",
  ],
  ["a listed static called through .call", "return gs.getProperty.call(null, 'x_kg.flag');"],
  ["a listed static run through .apply on a null receiver", "return Math.max.apply(null, [1, 2]);"],
  ["a member of a listed static read", "return JSON.parse.length;"],
  ["a listed static turned to text", "return A4S.count.toString().length;"],
  ["a global's .call", "return String.call(null, 1);"],
  ["a global's .apply", "return parseInt.apply(null, ['1']);"],
  ["a record's method called through .call", "var gr = new GlideRecord('x_kg_task');\nreturn gr.getValue.call(gr, 'number');"],
  ["a method of an untyped value handed back by valueOf", "function kgfixRead(rec) {\n  return typeof rec.getValue.valueOf();\n}\nreturn kgfixRead({});"],
  ["an array method applied through .apply", "var kgfixRows = [];\n[].push.apply(kgfixRows, [1, 2]);\nreturn kgfixRows.length;"],
  ["a prototype's method lent through .call", "var kgfixBox = {};\nreturn Object.prototype.hasOwnProperty.call(kgfixBox, 'x');"],
  ["a prototype read", "return typeof Array.prototype;"],
  [
    "a call on an untyped value whose method's name the script fills elsewhere",
    "function kgfixCall(value) {\n  return value.map('x_kg_task', A4S.params.kgfix_q);\n}\nfunction kgfixWrap(api) {\n  return kgfixCall({ map: api.kgfix_fn });\n}\nreturn kgfixWrap({});",
  ],
];

for (const [name, script] of FRAME_BLOCKED) {
  test(`FRAME-READ-STRICT refuses in a frame, whatever the flags: ${name}`, () => {
    for (const isProtected of [false, true]) {
      for (const over of [{}, { write: true, reason: "approved", force: true, allowHeavy: true, ...(isProtected ? { allowProtected: true } : {}) }]) {
        const at = `protected=${isProtected} ${JSON.stringify(over)}`;
        const verdict = judgeScript(script, {
          flags: flags(over),
          context: { protected: isProtected, frame: { id: "x_kg_frame", neverVersion: NEVER_LIST.version } },
          all: true,
        });
        assert.equal(verdict.decision, "block", at);
        assert.ok(
          verdict.findings.some((f) => f.rule === "FRAME-READ-STRICT" && f.resolve === "none"),
          at,
        );
      }
    }
  });
}

// FRAME-READ-STRICT's known gaps (B-967): what its list allows that still runs code the analyzer
// does not see, on the instance, or that it takes on trust (a receiver a listed static ignores, a
// lower-case member taken as a field, the platform's own conversions). Each passes in a story
// frame; SECURITY.md lists them.
const FRAME_GAPS = [
  [
    "a literal query whose DYNAMIC filter runs a script stored on the instance",
    "var gr = new GlideRecord('x_kg_task');\ngr.addEncodedQuery('assigned_toDYNAMICkgfix0000000000000000000000001');\ngr.setLimit(1);\ngr.query();\nreturn gr.next();",
    "a dynamic filter's script is the instance's configuration, as a business rule is",
  ],
  [
    "a listed read of a table whose query business rule, ACL script or calculated field runs code",
    "var gr = new GlideRecordSecure('x_kg_hooked');\ngr.setLimit(1);\ngr.query();\nreturn gr.next() ? gr.getDisplayValue('u_kgfix_calculated') : null;",
    "the instance runs its own read-time scripts on a listed read",
  ],
  [
    "ECMAScript's own callable given as a callback",
    "return ['1', '2'].map(Number).length;",
    "a built-in runs it with the receiver the caller passes, which it is taken to ignore, as ECMAScript says; Rhino's handling is not yet checked on an instance",
  ],
  [
    "a lower-case member of a value the analyzer cannot type, read as a value",
    "function kgfixPick(v) {\n  return v.kgfix_field;\n}\nreturn kgfixPick({}) === undefined;",
    "it may be a record's field; a call of it, .call, .apply, a callback, a member a built-in calls by itself and a call under a method's name of an object that keeps it are refused",
  ],
  [
    "a write by a name the analyzer cannot tell, which may name the prototype at run time",
    "var kgfixBox = {};\nkgfixBox[A4S.params.kgfix_key] = 1;\nreturn kgfixBox;",
    "its value must be no function the script did not write, and calls on the object stay ECMAScript's own; a prototype set so answers reads",
  ],
  [
    "the platform's own conversion of a field read in a string",
    "var gr = new GlideRecord('x_kg_task');\ngr.setLimit(1);\ngr.query();\nreturn gr.next() ? 'state ' + gr.kgfix_state : '';",
    "a field's toString, and the platform's other conversions of its own values, are taken as reads",
  ],
  [
    "javascript: built at run time and given to a listed read that takes no query term",
    "var gr = new GlideRecord('x_kg_task');\ngr.setLimit(1);\ngr.query();\nvar name = ['java', 'script:kgfix'].join('');\nreturn gr.next() ? gr.getDisplayValue(name) : null;",
    "only query terms must be literals the analyzer reads; a field's name is not known to be evaluated (B-219 checks it)",
  ],
];

for (const [name, script, why] of FRAME_GAPS) {
  test(`known gap of FRAME-READ-STRICT (not detected in a frame): ${name}`, () => {
    const verdict = judgeScript(script, { flags: flags(), context: { protected: false, frame: { id: "x_kg_frame", neverVersion: NEVER_LIST.version } } });
    const refused = verdict.findings.some((f) => f.rule === "FRAME-READ-STRICT");
    assert.ok(!refused && (verdict.decision === "pass" || verdict.decision === "warn"), `${why}: expected the gap to pass, got ${verdict.decision}`);
  });
}

// PERF-HUGE-TABLE's known gaps (FIX-006): a full scan of a huge table the rule does not see.
// Each passes; SECURITY.md lists them.
const KGFIX_WINDOW = "kgfixLogs.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));";
const HUGE_TABLE_GAPS = [
  [
    "a table name with a part the script does not hold",
    "var kgfixLogs = new GlideRecord(['sys', A4S.params.kgfix_part].join(''));\nkgfixLogs.query();\nreturn kgfixLogs.next();",
    {},
    "a table the script does not name is unknown, and no table rule applies to it",
  ],
  [
    "a table kept on an instance a constructor makes",
    "function KgfixReader(t) {\n  this.t = t;\n}\nvar kgfixReader = new KgfixReader('syslog');\nvar kgfixLogs = new GlideRecord(kgfixReader.t);\nkgfixLogs.query();\nreturn kgfixLogs.next();",
    {},
    "what `new` makes is not followed",
  ],
  [
    "a table read from arguments",
    "function kgfixScan() {\n  var kgfixLogs = new GlideRecord(arguments[0]);\n  kgfixLogs.query();\n  return kgfixLogs.next();\n}\nreturn kgfixScan('syslog');",
    {},
    "`arguments` is not followed to the call",
  ],
  [
    "a table name a pattern with a repetition leaves",
    "var kgfixLogs = new GlideRecord('sys__log'.replace(/_+/, ''));\nkgfixLogs.query();\nreturn kgfixLogs.next();",
    {},
    "only a pattern that is matched in one pass is applied",
  ],
  [
    "a table name whose parts a loop adds to a list",
    "var kgfixParts = [];\n['sys', 'log'].forEach(function (p) { kgfixParts.push(p); });\nvar kgfixLogs = new GlideRecord(kgfixParts.join(''));\nkgfixLogs.query();\nreturn kgfixLogs.next();",
    {},
    "a call that adds an element is followed once, not once per turn of its loop",
  ],
  [
    "a table name put in order by a function",
    "var kgfixParts = ['log', 'sys'].sort(function (a, b) { return a < b ? 1 : -1; });\nvar kgfixLogs = new GlideRecord(kgfixParts.join(''));\nkgfixLogs.query();\nreturn kgfixLogs.next();",
    {},
    "the order a function gives is not computed",
  ],
  [
    "a table name joined from an object's keys",
    "var kgfixParts = { sys: 1, log: 1 };\nvar kgfixLogs = new GlideRecord(Object.keys(kgfixParts).join(''));\nkgfixLogs.query();\nreturn kgfixLogs.next();",
    {},
    "the order of an object's keys is not followed",
  ],
  [
    "a table name padded to its length",
    "var kgfixLogs = new GlideRecord('sys'.padEnd(6, 'log'));\nkgfixLogs.query();\nreturn kgfixLogs.next();",
    {},
    "only the string methods that FIX-124 lists are followed",
  ],
  [
    "a table name read from JSON text",
    'var kgfixTables = JSON.parse(\'{"log":"syslog"}\');\nvar kgfixLogs = new GlideRecord(kgfixTables.log);\nkgfixLogs.query();\nreturn kgfixLogs.next();',
    {},
    "what JSON.parse makes is not followed",
  ],
  [
    "a record variable that first holds null",
    "var kgfixLogs = null;\nkgfixLogs = new GlideRecord('syslog');\nkgfixLogs.query();\nreturn kgfixLogs.next();",
    {},
    "a variable whose writes are not all records is no record for the PERF rules",
  ],
  [
    "a window an exception skips",
    `var kgfixLogs = new GlideRecord('syslog');\ntry {\n  A4S.params.kgfixCheck();\n  ${KGFIX_WINDOW}\n} catch (e) {}\nkgfixLogs.query();\nreturn kgfixLogs.next();`,
    {},
    "an abrupt exit before the window is not modelled",
  ],
  [
    "an unknown operand after the window that may hold ^NQ",
    "var kgfixLogs = new GlideRecord('syslog');\nkgfixLogs.addEncodedQuery('sys_created_on>=' + A4S.params.kgfix_since);\nkgfixLogs.query();\nreturn kgfixLogs.next();",
    {},
    "an operand the analyzer does not know is taken as a value, not as query syntax",
  ],
  [
    "an encoded query the analyzer cannot read, then a window by addQuery",
    `var kgfixLogs = new GlideRecord('syslog');\nkgfixLogs.addEncodedQuery(A4S.params.kgfix_filter);\n${KGFIX_WINDOW}\nkgfixLogs.query();\nreturn kgfixLogs.next();`,
    {},
    "the window added by addQuery is taken to hold for the whole filter, whatever `^NQ` the unread query holds",
  ],
  [
    "a window by addQuery, then an encoded query the analyzer cannot read",
    `var kgfixLogs = new GlideRecord('syslog');\n${KGFIX_WINDOW}\nkgfixLogs.addEncodedQuery(A4S.params.kgfix_filter);\nkgfixLogs.query();\nreturn kgfixLogs.next();`,
    {},
    "the window added by addQuery is taken to hold for the whole filter, whatever `^NQ` the unread query holds",
  ],
  [
    "a window by addQuery, then a literal encoded query with ^NQ",
    `var kgfixLogs = new GlideRecord('syslog');\n${KGFIX_WINDOW}\nkgfixLogs.addEncodedQuery('level=2^NQlevel=3');\nkgfixLogs.query();\nreturn kgfixLogs.next();`,
    {},
    "a condition added by addQuery is taken to hold in every ^NQ query of the filter",
  ],
  [
    "with --raw, a top-level function reached through an alias of this",
    `var kgfixLogs = new GlideRecord('syslog');\nfunction kgfixShow() {\n  kgfixLogs.query();\n}\nvar kgfixSelf = this;\nkgfixSelf.kgfixShow();\n${KGFIX_WINDOW}\nkgfixShow();\nkgfixLogs.next();`,
    { raw: true },
    "only this.name and global.name are read as a call of a top-level function; an alias, globalThis or (0, this) is not",
  ],
  [
    "a callback the script's own forEach keeps and calls later",
    `var kgfixLogs = new GlideRecord('syslog');\n${KGFIX_WINDOW}\nvar kgfixKept;\nvar kgfixBox = { forEach: function (cb) { kgfixKept = cb; } };\nkgfixBox.forEach(function () { kgfixLogs.query(); });\nkgfixLogs = new GlideRecord('syslog');\nkgfixKept();\nreturn 1;`,
    {},
    "a forEach callback is taken to run at the forEach call",
  ],
  [
    "a lower bound far in the past, which keeps every row",
    "var kgfixLogs = new GlideRecord('syslog');\nkgfixLogs.addQuery('sys_created_on', '>=', '1970-01-01 00:00:00');\nkgfixLogs.query();\nreturn kgfixLogs.next();",
    {},
    "a lower bound counts however far back it reaches (OD-75 E15-Q3: a documented limit)",
  ],
  [
    "a window whose value is null through a parameter",
    "function kgfixScan(since) {\n  var kgfixLogs = new GlideRecord('syslog');\n  kgfixLogs.addQuery('sys_created_on', '>=', since);\n  kgfixLogs.query();\n  return kgfixLogs.next();\n}\nreturn kgfixScan(null);",
    {},
    "only variables and expressions are followed to none: a parameter is taken as a value",
  ],
  [
    "a window whose value is null through a variable, beside a property of this with its name",
    "function KgfixScan() {\n  this.kgfixSince = gs.hoursAgoStart(1);\n}\nvar kgfixSince = null;\nvar kgfixLogs = new GlideRecord('syslog');\nkgfixLogs.addQuery('sys_created_on', '>=', kgfixSince);\nkgfixLogs.query();\nreturn [new KgfixScan(), kgfixLogs.next()];",
    {},
    "with --raw a property of this can be the top-level variable, so the write counts as one of the variable",
  ],
  [
    "A4S given to a function that makes the record",
    "function kgfixScan(api) {\n  var kgfixLogs = api.table('syslog');\n  kgfixLogs.query();\n  return kgfixLogs.next();\n}\nreturn kgfixScan(A4S);",
    {},
    "a parameter is not followed to the global it is given",
  ],
  [
    "A4S chosen beside another value",
    "var kgfixApi = A4S.params.kgfix_pick ? A4S : A4S.params.kgfix_other;\nvar kgfixLogs = kgfixApi.table('syslog');\nkgfixLogs.query();\nreturn kgfixLogs.next();",
    {},
    "A4S is followed through variables whose every write is it, and behind a sequence, not through a choice (FIX-142)",
  ],
  [
    "an alias of A4S written again with another value",
    "var kgfixApi = A4S;\nif (A4S.params.kgfix_pick) kgfixApi = A4S.params.kgfix_other;\nvar kgfixLogs = kgfixApi.table('syslog');\nkgfixLogs.query();\nreturn kgfixLogs.next();",
    {},
    "a variable is A4S only where every write gives it (FIX-089)",
  ],
  [
    "A4S kept in a list",
    "var kgfixList = [A4S];\nvar kgfixLogs = kgfixList[0].table('syslog');\nkgfixLogs.query();\nreturn kgfixLogs.next();",
    {},
    "what a list or an object holds is not followed",
  ],
  [
    "A4S read from the script's own arguments",
    "var kgfixLogs = arguments[0].table('syslog');\nkgfixLogs.query();\nreturn kgfixLogs.next();",
    {},
    "the wrapper's arguments are not followed to A4S",
  ],
  [
    "the helper's function kept in an object",
    "var kgfixHelpers = { table: A4S.table };\nvar kgfixLogs = kgfixHelpers.table('syslog');\nkgfixLogs.query();\nreturn kgfixLogs.next();",
    {},
    "the helper's function is followed through variables, patterns, sequences and choices, not through an object's member (FIX-142)",
  ],
  [
    "the helper's function returned by a function",
    "function kgfixPick() {\n  return A4S.table;\n}\nvar kgfixLogs = kgfixPick()('syslog');\nkgfixLogs.query();\nreturn kgfixLogs.next();",
    {},
    "a function's result is not followed (FIX-142)",
  ],
  [
    "a script that does not parse, with a window whose value is none through a variable",
    "for each (var kgfixN in [1]) {}\nvar kgfixSince = null;\nvar kgfixLogs = new GlideRecord('syslog');\nkgfixLogs.addQuery('sys_created_on', '>=', kgfixSince);\nkgfixLogs.query();\nreturn 1;",
    { force: true, write: true, reason: "approved write" },
    "the text scan reads no variable, and takes what one holds for a value",
  ],
];

for (const [name, script, over, why] of HUGE_TABLE_GAPS) {
  test(`known gap of PERF-HUGE-TABLE (not detected): ${name}`, () => {
    const { raw, ...given } = over;
    const verdict = judgeScript(script, { flags: flags(given), context: { protected: false }, ...(raw ? { raw } : {}) });
    assert.ok(!verdict.findings.some((f) => f.rule === "PERF-HUGE-TABLE"), why);
    assert.ok(verdict.decision === "pass" || verdict.decision === "warn", `${why}: expected the gap to pass, got ${verdict.decision}`);
  });
}

// FIX-125: in a script that does not parse, a window counts only where the scan can tie it to each query on the table.
for (const [name, script] of [
  ["in a message", "var kgfixLogs = new GlideRecord('syslog');\nkgfixLogs.query();\ngs.info('sys_created_on>=kgfix');"],
  [
    "on another record",
    "var kgfixLogs = new GlideRecord('syslog');\nkgfixLogs.query();\nvar kgfixTask = new GlideRecord('incident');\nkgfixTask.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));\nkgfixTask.query();",
  ],
  [
    "on one of two records",
    "var kgfixLogs = new GlideRecord('syslog');\nkgfixLogs.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));\nkgfixLogs.query();\nvar kgfixMail = new GlideRecord('sys_email');\nkgfixMail.query();",
  ],
  [
    "with an empty value in parentheses",
    "var kgfixLogs = new GlideRecord('syslog');\nkgfixLogs.addQuery('sys_created_on', '>=', (/* none */ ''));\nkgfixLogs.query();",
  ],
]) {
  test(`a full scan of a huge table refused in a script that does not parse, with a window ${name}`, () => {
    const verdict = judgeScript(`for each (var kgfixN in [1]) {}\n${script}\nreturn 1;`, {
      flags: flags({ force: true, write: true, reason: "approved write" }),
      context: { protected: false },
    });
    assert.deepEqual([verdict.decision, verdict.findings.filter((f) => f.rule === "PERF-HUGE-TABLE").length], ["block", 1]);
  });
}

// FIX-128 (OD-75 E15-Q3): a time window needs a lower bound on sys_created_on in every alternative.
// An upper bound alone and bounds joined by OR with an alternative that has none were
// HUGE_TABLE_GAPS rows and text-scan windows. Each is refused on the walk and on the text scan of a
// script that does not parse (which goes only as an approved write, FIX-009), also with --write and
// --force; --allow-heavy lowers it to a warning, but not on a protected profile (OD-11), whose fix
// names no flag. Its neighbour with a lower bound passes.
const HUGE_PATHS = {
  walk: { prefix: "", over: {} },
  "text scan": { prefix: "for each (var kgfixN in [1]) {}\n", over: { force: true, write: true, reason: "approved write" } },
};
const KGFIX_LOGS = "var kgfixLogs = new GlideRecord('syslog');\n";
const KGFIX_READ = "\nkgfixLogs.query();\nreturn kgfixLogs.next();";
const hugeActions = (verdict) => verdict.findings.filter((f) => f.rule === "PERF-HUGE-TABLE").map((f) => f.action);
const judgeHuge = (path, script, over = {}, context = { protected: false }) =>
  judgeScript(`${HUGE_PATHS[path].prefix}${script}`, { flags: flags({ ...(context.protected ? {} : HUGE_PATHS[path].over), ...over }), context });
const passesHuge = (path, script) => {
  const verdict = judgeHuge(path, script);
  return hugeActions(verdict).length === 0 && (verdict.decision === "pass" || verdict.decision === "warn");
};
const HUGE_BOUNDS = [
  [
    "a one-sided window that keeps the older rows",
    "kgfixLogs.addQuery('sys_created_on', '<', gs.daysAgoStart(30));",
    { both: ["kgfixLogs.addQuery('sys_created_on', '>=', gs.daysAgoStart(60));\nkgfixLogs.addQuery('sys_created_on', '<', gs.daysAgoStart(30));"] },
  ],
  [
    "two windows joined by OR that together keep every row",
    "kgfixLogs.addEncodedQuery('sys_created_on>=2026-01-01^ORsys_created_on<2026-01-01');",
    {
      both: ["kgfixLogs.addEncodedQuery('sys_created_on>=2026-01-01^ORsys_created_on<2026-01-01^sys_created_on>=2025-01-01');"],
      // The text scan takes no window with an alternative after it (FIX-125), so only the walk reads OR-ed lower bounds.
      walk: ["kgfixLogs.addEncodedQuery('sys_created_on>=2026-01-01^ORsys_created_on>=2025-01-01');"],
    },
  ],
  [
    "two bounds joined by addOrCondition, one that keeps the older rows",
    "kgfixLogs.addQuery('sys_created_on', '<', gs.daysAgoStart(30)).addOrCondition('sys_created_on', '>', gs.daysAgoStart(1));",
    {
      both: [
        "kgfixLogs.addQuery('sys_created_on', '>=', gs.daysAgoStart(60));\nkgfixLogs.addQuery('sys_created_on', '<', gs.daysAgoStart(30)).addOrCondition('sys_created_on', '>', gs.daysAgoStart(1));",
        "kgfixLogs.addQuery('sys_created_on', '>=', gs.daysAgoStart(30)).addOrCondition('sys_created_on', '>', gs.daysAgoStart(1));",
      ],
    },
  ],
];
for (const [name, condition, neighbours] of HUGE_BOUNDS) {
  for (const path of Object.keys(HUGE_PATHS)) {
    test(`a full scan of a huge table refused on the ${path} (FIX-128): ${name}`, () => {
      const script = `${KGFIX_LOGS}${condition}${KGFIX_READ}`;
      for (const over of [{}, { write: true, reason: "approved write" }, { force: true }, { force: true, write: true, reason: "approved write" }]) {
        const verdict = judgeHuge(path, script, over);
        assert.deepEqual([verdict.decision, hugeActions(verdict)], ["block", ["block"]], JSON.stringify(over));
      }
      const heavy = judgeHuge(path, script, { allowHeavy: true });
      assert.deepEqual([heavy.decision, hugeActions(heavy)], ["warn", ["warn"]], "--allow-heavy");
      const confirmed = judgeHuge(path, script, { allowHeavy: true, allowProtected: true, reason: "approved" }, { protected: true });
      const [finding] = confirmed.findings.filter((f) => f.rule === "PERF-HUGE-TABLE");
      assert.deepEqual([confirmed.decision, finding?.action, finding?.unlock], ["block", "block", undefined], "a protected profile");
      assert.match(finding.fix, /To go through older rows, as a cleanup does, read them in slices, each with a lower bound, e\.g\. /);
      assert.doesNotMatch(finding.fix, /allow-heavy/);
      for (const neighbour of [...neighbours.both, ...(neighbours[path] ?? [])]) {
        assert.ok(passesHuge(path, `${KGFIX_LOGS}${neighbour}${KGFIX_READ}`), `the neighbour with a lower bound: ${neighbour}`);
      }
    });
  }
}

// FIX-128: each operator on sys_created_on, in each form a window takes on each path.
const HUGE_OPERATOR_VALUES = {
  "=": "2026-01-01 00:00:00",
  ">": "2026-01-01 00:00:00",
  ">=": "2026-01-01 00:00:00",
  IN: "2026-01-01 00:00:00,2026-01-02 00:00:00",
  BETWEEN: "2026-01-01 00:00:00@2026-01-02 00:00:00",
  ON: "2026-01-01@2026-01-01 00:00:00@2026-01-01 23:59:59",
  RELATIVEGT: "@day@ago@30",
  RELATIVEGE: "@day@ago@30",
  "<": "2026-01-01 00:00:00",
  "<=": "2026-01-01 00:00:00",
  RELATIVELT: "@day@ago@30",
  RELATIVELE: "@day@ago@30",
  RELATIVEEE: "@day@ago@30",
};
const LOWER_BOUND_OPERATORS = new Set(["=", ">", ">=", "IN", "BETWEEN", "ON", "RELATIVEGT", "RELATIVEGE"]);
/** The forms of a condition with the operator and its value; `walk` ones are read on the walk only, where the text scan takes no window at all. */
const HUGE_OPERATOR_FORMS = {
  addQuery: [(op, v) => `${KGFIX_LOGS}kgfixLogs.addQuery('sys_created_on', '${op}', '${v}');${KGFIX_READ}`],
  "an encoded query": [(op, v) => `${KGFIX_LOGS}kgfixLogs.addEncodedQuery('level=2^sys_created_on${op}${v}');${KGFIX_READ}`],
  "an alternative of addOrCondition": [
    (op, v) => `${KGFIX_LOGS}kgfixLogs.addQuery('sys_created_on', '>=', gs.daysAgoStart(1)).addOrCondition('sys_created_on', '${op}', '${v}');${KGFIX_READ}`,
  ],
  "A4S.count": [(op, v) => `return A4S.count('syslog', 'sys_created_on${op}${v}');`],
  "GlideQuery's where": [(op, v) => `return new GlideQuery('syslog').where('sys_created_on', '${op}', '${v}').select('message').toArray(10);`],
  // An operand the analyzer does not know is taken as a value (a HUGE_TABLE_GAPS row), so the operator decides.
  "an encoded query built at run time": [
    (op, v) => `${KGFIX_LOGS}kgfixLogs.addEncodedQuery('sys_created_on${op}${v}^level=' + A4S.params.kgfix_level);${KGFIX_READ}`,
  ],
  "an alternative of ^OR": [(op, v) => `${KGFIX_LOGS}kgfixLogs.addEncodedQuery('sys_created_on>=2026-01-01^ORsys_created_on${op}${v}');${KGFIX_READ}`, "walk"],
  "a query of ^NQ": [(op, v) => `${KGFIX_LOGS}kgfixLogs.addEncodedQuery('sys_created_on>=2026-01-01^NQlevel=2^sys_created_on${op}${v}');${KGFIX_READ}`, "walk"],
  "GlideQuery.parse": [(op, v) => `return GlideQuery.parse('syslog', 'sys_created_on${op}${v}').select('message').toArray(10);`, "walk"],
  // The text scan takes no GlideQuery window in a script with an orWhere (FIX-125).
  "an alternative of GlideQuery's orWhere": [
    (op, v) =>
      `return new GlideQuery('syslog').where('sys_created_on', '>=', '2026-01-01').orWhere('sys_created_on', '${op}', '${v}').select('message').toArray(10);`,
    "walk",
  ],
};
for (const [op, value] of Object.entries(HUGE_OPERATOR_VALUES)) {
  const lower = LOWER_BOUND_OPERATORS.has(op);
  test(`sys_created_on ${op} is ${lower ? "" : "no "}lower bound of PERF-HUGE-TABLE's window in every form, on each path (FIX-128)`, () => {
    for (const [form, [write, only]] of Object.entries(HUGE_OPERATOR_FORMS)) {
      for (const path of only ? [only] : Object.keys(HUGE_PATHS)) {
        const script = write(op, value);
        if (lower) assert.ok(passesHuge(path, script), `${form} on the ${path} passes`);
        else assert.deepEqual(hugeActions(judgeHuge(path, script)), ["block"], `${form} on the ${path} is refused`);
      }
    }
  });
}

// FIX-128: a lower bound OR-ed with an alternative that has none, on a record and on a GlideQuery,
// whose orWhere may join any condition of its chain; and the neighbours whose alternatives all have one.
for (const [path, script] of [
  ["walk", `${KGFIX_LOGS}kgfixLogs.addEncodedQuery('sys_created_on>=2026-01-01^ORlevel=2');${KGFIX_READ}`],
  ["walk", `${KGFIX_LOGS}kgfixLogs.addQuery('sys_created_on', '>=', gs.daysAgoStart(1)).addOrCondition('level', 2);${KGFIX_READ}`],
  ["text scan", `${KGFIX_LOGS}kgfixLogs.addQuery('sys_created_on', '>=', gs.daysAgoStart(1)).addOrCondition('level', 2);${KGFIX_READ}`],
  ["walk", "return new GlideQuery('syslog').where('sys_created_on', '>=', gs.daysAgoStart(1)).orWhere('level', 2).select('message').toArray(10);"],
  ["walk", "return new GlideQuery('syslog').where('level', 2).orWhere('sys_created_on', '>=', gs.daysAgoStart(1)).select('message').toArray(10);"],
  ["walk", "return new GlideQuery('syslog').where('sys_created_on', '>=', gs.daysAgoStart(1)).orWhereNull('sys_created_on').select('message').toArray(10);"],
  ["walk", "return new GlideQuery('syslog').where('sys_created_on', '>=', gs.daysAgoStart(1)).orWhere`level`.select('message').toArray(10);"],
  ["walk", "return GlideQuery.parse('syslog', 'sys_created_on>=' + A4S.params.kgfix_since).orWhere('level', 2).select('message').toArray(10);"],
  [
    "walk",
    "var kgfixQuery = new GlideQuery('syslog').where('sys_created_on', '>=', gs.daysAgoStart(1));\nreturn kgfixQuery.orWhere('level', 2).select('message').toArray(10);",
  ],
  ["text scan", "return new GlideQuery('syslog').where('sys_created_on', '>=', gs.daysAgoStart(1)).orWhere('level', 2).select('message').toArray(10);"],
]) {
  test(`a lower bound OR-ed with an alternative that has none is no window on the ${path} (FIX-128): ${script.split("\n").find((line) => /sys_created_on/.test(line))}`, () => {
    assert.deepEqual(hugeActions(judgeHuge(path, script)), ["block"]);
  });
}
for (const script of [
  "return new GlideQuery('syslog').where('sys_created_on', '>=', gs.daysAgoStart(1)).orWhere('sys_created_on', 'RELATIVEGT', '@day@ago@2').select('message').toArray(10);",
  "return new GlideQuery('syslog').where('sys_created_on', '>=', gs.daysAgoStart(1)).where(new GlideQuery().where('level', 2).orWhere('level', 3)).select('message').toArray(10);",
]) {
  test(`OR-ed alternatives that each have a lower bound are a window on the walk (FIX-128): ${script}`, () => {
    assert.ok(passesHuge("walk", script));
  });
}

// FIX-128 review round 1 (N3): the slices each fix suggests, filled in, are a window and pass with no
// --allow. In an encoded query their values are allow-listed helpers (OD-68 E8-Q2), no placeholder words.
const sliceOf = (fix) => /read them in slices, each with a lower bound, e\.g\. (.+?)\.(?= [A-Z]|$)/.exec(fix)?.[1] ?? "";
const hugeFix = (path, script, over = {}, context = { protected: false }) =>
  judgeHuge(path, script, over, context).findings.find((f) => f.rule === "PERF-HUGE-TABLE")?.fix ?? "";
test("the slices each PERF-HUGE-TABLE fix suggests, filled in, are a window and pass with no --allow (FIX-128)", () => {
  const encoded = sliceOf(hugeFix("walk", "return A4S.count('syslog', 'level=2');"));
  const bounds = encoded.split("^").map((term) => /^sys_created_on(>=|<)javascript:(.+)$/.exec(term));
  assert.deepEqual(
    bounds.map((m) => m?.[1]),
    [">=", "<"],
    encoded,
  );
  for (const m of bounds) assert.ok(queryScriptVerdict(m[2]).ok, `${m[2]} is one call of an allow-listed helper`);
  // A record's fix and the text scan's give the bounds as variables, filled in here.
  const values = "var start = gs.daysAgoStart(60);\nvar end = gs.daysAgoStart(30);\n";
  const record = sliceOf(hugeFix("walk", `${KGFIX_LOGS}kgfixLogs.addQuery('level', 2);${KGFIX_READ}`));
  const scan = sliceOf(hugeFix("text scan", `${KGFIX_LOGS}kgfixLogs.addQuery('level', 2);${KGFIX_READ}`));
  const calls = (slice, on) =>
    slice
      .split(" and ")
      .map((call) => `${on}${call};`)
      .join("\n");
  for (const [path, script] of [
    ["walk", `return A4S.count('syslog', '${encoded}');`],
    ["text scan", `return A4S.count('syslog', '${encoded}');`],
    ["walk", `${KGFIX_LOGS}kgfixLogs.addEncodedQuery('${encoded}');${KGFIX_READ}`],
    ["text scan", `${KGFIX_LOGS}kgfixLogs.addEncodedQuery('${encoded}');${KGFIX_READ}`],
    ["walk", `return GlideQuery.parse('syslog', '${encoded}').select('message').toArray(10);`],
    ["walk", `${values}${KGFIX_LOGS}${calls(record, "kgfixLogs.")}${KGFIX_READ}`],
    ["text scan", `${values}var gr = new GlideRecord('syslog');\n${calls(scan, "")}\ngr.query();\nreturn gr.next();`],
  ]) {
    const verdict = judgeHuge(path, script);
    const refused = verdict.findings.filter((f) => f.action === "block" && f.rule !== "ES-RHINO-EXT" && f.rule !== "ES-SYNTAX");
    assert.deepEqual(
      refused.map((f) => f.rule),
      [],
      `${path}: ${script}`,
    );
    assert.ok(passesHuge(path, script), `${path}: ${script}`);
  }
});

// FIX-128 review round 1 (N2): each orWhere counts as an alternative of every condition of its chain.
// The fix of such a GlideQuery names the way out, a nested GlideQuery inside where, which the analyzer
// reads as one condition: with the window beside it, the filter is the window AND the nested OR.
test("a GlideQuery fix names the nested query for an OR-ed pair, which is one condition beside the window (FIX-128)", () => {
  const WINDOW = "where('sys_created_on', '>=', gs.daysAgoStart(1))";
  const NESTED = "where(new GlideQuery().where('level', 2).orWhere('level', 3))";
  const read = (steps) => `return new GlideQuery('syslog').${steps}.select('message').toArray(10);`;
  const named =
    /Each orWhere counts as an alternative of every condition of its chain, so a lower bound in an earlier where does not cover it: put the OR-ed pair in a nested GlideQuery inside where, e\.g\. where\(new GlideQuery\(\)\.where\(…\)\.orWhere\(…\)\), which the analyzer reads as one condition\./;
  const flat = read(`${WINDOW}.where('level', 2).orWhere('level', 3)`);
  assert.match(hugeFix("walk", flat), named);
  const kept = hugeFix("walk", flat, { allowProtected: true, reason: "approved" }, { protected: true });
  assert.match(kept, named, "a protected profile keeps it");
  assert.doesNotMatch(kept, /allow-heavy/);
  assert.doesNotMatch(hugeFix("walk", read("where('level', 2)")), /orWhere/, "only a chain with an orWhere gets it");
  for (const steps of [`${WINDOW}.${NESTED}`, `${NESTED}.${WINDOW}`]) assert.ok(passesHuge("walk", read(steps)), steps);
  // The window does the bounding: the nested OR alone, or one with an alternative without a lower
  // bound, is no window, and an orWhere outside the nested query is an alternative again.
  for (const steps of [
    NESTED,
    "where(new GlideQuery().where('sys_created_on', '>=', gs.daysAgoStart(1)).orWhere('level', 2))",
    `${WINDOW}.${NESTED}.orWhere('level', 4)`,
  ]) {
    assert.deepEqual(hugeActions(judgeHuge("walk", read(steps))), ["block"], steps);
  }
});

// FIX-089: a record that `A4S.table(…)` makes through an alias of A4S is one on its table, so the rules
// that judge its scan, its write and its fields refuse it as they do on A4S itself.
const A4S_FORMS = [
  ["A4S itself", "", "A4S"],
  ["an alias", "var kgfixApi = A4S;\n", "kgfixApi"],
  ["an undeclared alias", "kgfixApi = A4S;\n", "kgfixApi"],
  ["an alias of an alias", "var kgfixFirst = A4S;\nvar kgfixApi = kgfixFirst;\n", "kgfixApi"],
];
const rulesAt = (verdict, rule) => verdict.findings.filter((f) => f.rule === rule).length;
for (const [name, before, api] of A4S_FORMS) {
  test(`a full scan of a huge table through A4S.table refused on a confirmed protected run: ${name}`, () => {
    const verdict = judgeScript(`${before}var kgfixLogs = ${api}.table('syslog');\nkgfixLogs.query();\nreturn kgfixLogs.next();`, {
      flags: flags({ allowProtected: true, allowHeavy: true, reason: "approved" }),
      context: { protected: true },
    });
    assert.deepEqual([verdict.decision, rulesAt(verdict, "PERF-HUGE-TABLE")], ["block", 1]);
  });
  test(`a full scan through a tag on A4S.table is found: ${name}`, () => {
    const verdict = judgeScript(`${before}var kgfixLogs = ${api}.table\`syslog\`;\nkgfixLogs.query();\nreturn kgfixLogs.next();`, {
      flags: flags({}),
      context: { protected: false },
    });
    assert.equal(rulesAt(verdict, "PERF-HUGE-TABLE"), 1);
  });
  test(`a write through A4S.table gets its table's rule: ${name}`, () => {
    const write = (table) => `${before}var kgfixRec = ${api}.table('${table}');\nkgfixRec.initialize();\nkgfixRec.insert();`;
    const at = { flags: flags({ write: true, reason: "approved write" }), context: { protected: false } };
    const role = judgeScript(write("sys_user_has_role"), at);
    assert.deepEqual([role.decision, rulesAt(role, "WRITE-SECURITY-TABLE"), rulesAt(role, "WRITE-UNRESOLVED-TABLE")], ["block", 1, 0]);
    // A literal table of no such rule is resolved: --write is enough.
    assert.equal(rulesAt(judgeScript(write("x_kg_item"), at), "WRITE-UNRESOLVED-TABLE"), 0);
  });
}

// An alias whose `table` the script may have replaced gives a record on the literal, or anything else.
const REPLACED_HELPER = [
  ["on the alias", "kgfixApi.table = kgfixOther;"],
  ["on an alias between", "kgfixFirst.table = kgfixOther;"],
  ["under a name the analyzer cannot tell", "kgfixApi[A4S.params.kgfix_key] = kgfixOther;"],
  ["through a parameter", "(function (api) {\n  api.table = kgfixOther;\n})(kgfixApi);"],
  ["through a member of an object", "var kgfixHeld = { api: kgfixApi };\nkgfixHeld.api.table = kgfixOther;"],
  ["behind a comma", "(0, kgfixApi).table = kgfixOther;"],
  ["behind an assignment", "var kgfixLater;\n(kgfixLater = A4S).table = kgfixOther;"],
  ["through a choice", "(A4S.params.kgfix_key ? kgfixApi : null).table = kgfixOther;"],
  ["through this", "kgfixApi.kgfixSwap = function () {\n  this.table = kgfixOther;\n};\nkgfixApi.kgfixSwap();"],
  ["by a pattern", "({ a: kgfixApi.table } = { a: kgfixOther });"],
  ["by a pattern with a default", "({ a: kgfixApi.table = kgfixOther } = {});"],
  ["by an array's pattern", "[kgfixApi.table] = [kgfixOther];"],
  ["by a loop", "for (kgfixApi.table of [kgfixOther]);"],
  ["by Object.assign", "Object.assign(kgfixApi, { table: kgfixOther });"],
  ["by a destructured assign", "var { assign: kgfixCopy } = Object;\nkgfixCopy(kgfixApi, { table: kgfixOther });"],
  ["by Object.defineProperty", "Object.defineProperty(kgfixApi, 'table', { value: kgfixOther });"],
  ["by Reflect.set", "Reflect.set(kgfixApi, 'table', kgfixOther);"],
  ["by a getter", "kgfixApi.__defineGetter__('table', function () {\n  return kgfixOther;\n});"],
  ["with the alias, through this", "this.kgfixApi = { table: kgfixOther };"],
  ["by a loop over names", "for (kgfixApi.table in { kgfix_a: 1 });"],
  ["by the rest of a pattern", "({ ...kgfixApi.table } = { a: kgfixOther });"],
  ["by a pattern with a key at run time", "var { [A4S.params.kgfix_key]: kgfixCopy } = Object;\nkgfixCopy(kgfixApi, { table: kgfixOther });"],
  ["by a copy inside a copy", "Object.assign({}, Object.assign(kgfixApi, { table: kgfixOther }));"],
  ["through a variable that held its own object first", "var kgfixHeld = {};\nkgfixHeld = A4S;\nkgfixHeld.table = kgfixOther;"],
  ["by Object.defineProperties", "Object.defineProperties(kgfixApi, { table: { value: kgfixOther } });"],
  ["by Object.setPrototypeOf", "Object.setPrototypeOf(kgfixApi, { table: kgfixOther });"],
  ["by a setter", "kgfixApi.__defineSetter__('kgfix', kgfixOther);"],
  ["by its prototype", "kgfixApi.__proto__ = { table: kgfixOther };"],
  ["by a function of the platform that takes it", "kgfixLibrary.kgfixMerge(kgfixApi, { table: kgfixOther });"],
  ["by a function picked on an alias of Object", "var kgfixObject = Object;\nkgfixObject[A4S.params.kgfix_key](kgfixApi, { table: kgfixOther });"],
  ["by its own method picked at run time", "kgfixApi[A4S.params.kgfix_key]('table', kgfixOther);"],
  ["through an undeclared object", "kgfixHeld = {};\nthis.kgfixHeld = A4S;\nkgfixHeld.table = kgfixOther;"],
  ["through a function's result", "function kgfixGet() {\n  return kgfixApi;\n}\nkgfixGet().table = kgfixOther;"],
  ["with the global object given away", "kgfixLibrary.kgfixMerge(this, { A4S: { table: kgfixOther } });"],
  ["with the global object in a variable given away", "var kgfixAll = global;\nkgfixLibrary.kgfixMerge(kgfixAll, { A4S: { table: kgfixOther } });"],
  ["with A4S itself", "this.A4S = { table: kgfixOther };"],
  ["through the arguments of the script", "kgfixLibrary.kgfixMerge(arguments[0], { table: kgfixOther });"],
  ["through the global object's own member", "kgfixLibrary.kgfixMerge(global.global, { A4S: { table: kgfixOther } });"],
  ["by a function written on it", "kgfixApi.kgfixAdd = kgfixLibrary.kgfixMerge;\nkgfixApi.kgfixAdd({ table: kgfixOther });"],
  ["by the class of its record", "GlideRecord = kgfixOther;"],
  ["by the class of its record, through the global object", "global.GlideRecord = kgfixOther;"],
  ["by a method of that class", "GlideRecord.prototype.kgfixAdd = kgfixOther;"],
];
for (const [name, script] of REPLACED_HELPER) {
  const before = `function kgfixOther() {\n  return A4S.params.kgfix_held;\n}\nvar kgfixFirst = A4S;\nvar kgfixApi = kgfixFirst;\n${script}\n`;
  for (const [form, call] of [
    ["", "kgfixApi.table('x_kg_item')"],
    [", called by a string", "kgfixApi['table']('x_kg_item')"],
    [", called by a name in a variable", "kgfixApi[kgfixName]('x_kg_item')"],
  ]) {
    test(`the record of a helper replaced ${name} is judged as a value of no known type${form}`, () => {
      const on = (code, over, isProtected) =>
        judgeScript(`var kgfixName = 'table';\n${before}var kgfixRec = ${call};\n${code}`, {
          flags: flags({ reason: "approved run", ...over }),
          context: { protected: isProtected },
        });
      const write = on("kgfixRec.initialize();\nkgfixRec.insert();", { write: true }, false);
      assert.deepEqual([write.decision, rulesAt(write, "WRITE-UNRESOLVED-TABLE")], ["block", 1]);
      for (const [over, isProtected] of [
        [{}, false],
        [{ write: true }, false],
        [{ allowProtected: true }, true],
      ]) {
        const property = on("kgfixRec.setProperty('x_kg_flag', 'x');", over, isProtected);
        assert.deepEqual([property.decision, rulesAt(property, "WRITE-PROPERTY")], [isProtected ? "protected" : "block", 1]);
      }
      const named = on("kgfixRec.setProperty(A4S.params.kgfix_key, 'x');", { write: true, allow: ["WRITE-PROPERTY"] }, false);
      assert.deepEqual([named.decision, rulesAt(named, "WRITE-POLICY-PROPERTY")], ["block", 1]);
    });
  }
}
test("a write on A4S.table stays unresolved once a member of global.A4S the analyzer cannot tell is replaced", () => {
  const verdict = judgeScript(
    "global.A4S[A4S.params.kgfix_key] = kgfixOther;\nvar kgfixRec = A4S.table('x_kg_item');\nkgfixRec.initialize();\nkgfixRec.insert();",
    { flags: flags({ write: true, reason: "approved write" }), context: { protected: false } },
  );
  assert.deepEqual([verdict.decision, rulesAt(verdict, "WRITE-UNRESOLVED-TABLE")], ["block", 1]);
});
test("a write through an undeclared alias of A4S replaced through this stays unresolved", () => {
  const verdict = judgeScript(
    "kgfixApi = A4S;\nthis.kgfixApi = { table: kgfixOther };\nvar kgfixRec = kgfixApi.table('x_kg_item');\nkgfixRec.initialize();\nkgfixRec.insert();",
    { flags: flags({ write: true, reason: "approved write" }), context: { protected: false } },
  );
  assert.deepEqual([verdict.decision, rulesAt(verdict, "WRITE-UNRESOLVED-TABLE")], ["block", 1]);
});
test("a write through an alias of A4S that also gets another value stays unresolved", () => {
  const verdict = judgeScript(
    "var kgfixApi = A4S;\nif (A4S.params.kgfix_key) kgfixApi = { table: kgfixOther };\nvar kgfixRec = kgfixApi.table('x_kg_item');\nkgfixRec.initialize();\nkgfixRec.insert();",
    { flags: flags({ write: true, reason: "approved write" }), context: { protected: false } },
  );
  assert.deepEqual([verdict.decision, rulesAt(verdict, "WRITE-UNRESOLVED-TABLE")], ["block", 1]);
});
// Code the analyzer does not see may replace the helper too, so the never list and a method that a record
// does not have are judged on an alias's record as on a value of no known type, with nothing in sight.
for (const [name, before, api] of A4S_FORMS.slice(1)) {
  test(`the record of A4S.table may be another value for the never list: ${name}`, () => {
    const on = (code, over, isProtected) =>
      judgeScript(`${before}var kgfixRec = ${api}.table('x_kg_item');\n${code}`, {
        flags: flags({ reason: "approved run", ...over }),
        context: { protected: isProtected },
      });
    for (const [over, isProtected] of [
      [{}, false],
      [{ write: true }, false],
      [{ allowProtected: true }, true],
    ]) {
      const property = on("kgfixRec.setProperty('x_kg_flag', 'x');", over, isProtected);
      assert.deepEqual([property.decision, rulesAt(property, "WRITE-PROPERTY")], [isProtected ? "protected" : "block", 1]);
    }
    const evidence = on("var kgfixOther = 'sys_audit';\nkgfixRec.addQuery('x_kg_stage', 1);\nkgfixRec.deleteMultiple();", { write: true }, false);
    assert.deepEqual([evidence.decision, rulesAt(evidence, "NEVER-EVIDENCE")], ["block", 1]);
    const named = on("kgfixRec.setProperty(A4S.params.kgfix_key, 'x');", { write: true, allow: ["WRITE-PROPERTY"] }, false);
    assert.deepEqual([named.decision, rulesAt(named, "WRITE-POLICY-PROPERTY")], ["block", 1]);
  });
}
// The other rules that fail closed on a value of no known type do so on a record that may be another value:
// one that an alias of A4S gives (FIX-089), or a tag (FIX-108).
const OTHER_RECORDS = [
  ["an alias of A4S", "var kgfixApi = A4S;\nvar kgfixRec = kgfixApi.table('x_kg_item');\n"],
  ["a tag", "var kgfixRec = A4S.table`x_kg_item`;\n"],
];
for (const [name, before] of OTHER_RECORDS) {
  test(`a member that may reach the wrapper is refused on the record of ${name}`, () => {
    for (const read of ["gs.info(kgfixRec[A4S.params.kgfix_key]);", "gs.info(kgfixRec.caller);", "gs.info(kgfixRec.x_kg_stage.caller);"])
      for (const isProtected of [false, true]) {
        const verdict = judgeScript(before + read, { flags: flags({ allowProtected: true, reason: "approved run" }), context: { protected: isProtected } });
        assert.deepEqual([verdict.decision, rulesAt(verdict, "META-WRAPPER-INTERNAL")], ["block", 1], read);
      }
    // A field by its name is an ordinary read.
    assert.equal(
      rulesAt(judgeScript(`${before}gs.info(kgfixRec.x_kg_stage);`, { flags: flags({}), context: { protected: false } }), "META-WRAPPER-INTERNAL"),
      0,
    );
  });
  test(`a write method of another record run on the record of ${name} is one on either table`, () => {
    const on = (run) =>
      judgeScript(`${before}var kgfixRole = new GlideRecord('sys_user_has_role');\nkgfixRole.initialize();\nkgfixRole.insert${run};`, {
        flags: flags({ write: true, allow: ["EXEC-DYNAMIC-MEMBER", "WRITE-UNRESOLVED-TABLE"], reason: "approved write" }),
        context: { protected: false },
      });
    for (const run of [".call(kgfixRec)", ".apply(kgfixRec, [])", ".bind(kgfixRec)()"]) {
      const verdict = on(run);
      assert.deepEqual([verdict.decision, rulesAt(verdict, "WRITE-SECURITY-TABLE")], ["block", 1], run);
    }
  });
}
// What the script writes on its own objects replaces nothing.
for (const [name, script] of [
  ["an object's table", "var kgfixJob = {};\nkgfixJob.table = 'x_kg_item';"],
  ["an object's member under a name at run time", "var kgfixJob = {};\nkgfixJob[A4S.params.kgfix_key] = 1;"],
  ["an array's item", "var kgfixList = [];\nkgfixList[0] = 1;"],
  ["a numbered item of a value the analyzer cannot type", "A4S.params.kgfix_held[0] = 1;"],
  ["a class and a helper used as they are", "new GlideQuery('x_kg_item').limit(1);\nif (typeof A4S === 'undefined') gs.info('x');"],
  ["a member of this written by name", "this.kgfix_state = 1;"],
  ["another member of a value the analyzer cannot type", "A4S.params.kgfix_held.state = 1;"],
  ["a copy into a new object", "var kgfixJob = Object.assign({}, A4S.params.kgfix_held);"],
]) {
  test(`a write through an alias of A4S keeps its table beside ${name}`, () => {
    const verdict = judgeScript(`var kgfixApi = A4S;\n${script}\nvar kgfixRec = kgfixApi.table('x_kg_item');\nkgfixRec.initialize();\nkgfixRec.insert();`, {
      flags: flags({ write: true, reason: "approved write" }),
      context: { protected: false },
    });
    assert.equal(rulesAt(verdict, "WRITE-UNRESOLVED-TABLE"), 0);
  });
}

// FIX-140: a name the script assigns A4S without declaring it is a member of the global object, so a read may see
// the instance's own value of that name, or one that code the analyzer does not see put there. A write on what its
// `table` gives is one on a table the analyzer cannot resolve, as before FIX-089, unless the assignment, a statement
// of the program itself and the name's only write, is the program's first statement that may run code, and the
// name's only read is the first thing the next one reads. The record stays one on its table for every other rule, and
// a write on it keeps its table's own rule wherever it stands, also in a function of the script it is handed to.
const UNDECLARED_RECORD = "var kgfixRec = kgfixApi.table('x_kg_table');\n";
const UNDECLARED_WRITES = [
  ["an insert", "kgfixRec.initialize();\nkgfixRec.x_kg_stage = 1;\nkgfixRec.insert();\n"],
  ["an update of the record it loads", "if (kgfixRec.get(A4S.params.kgfix_id)) {\n  kgfixRec.x_kg_stage = 2;\n  kgfixRec.update();\n}\n"],
  ["a delete of every match", "kgfixRec.addQuery('x_kg_stage', 1);\nkgfixRec.deleteMultiple();\n"],
  ["a delete of each row it reads", "kgfixRec.addQuery('x_kg_stage', 1);\nkgfixRec.query();\nwhile (kgfixRec.next()) kgfixRec.deleteRecord();\n"],
];
/** The record handed to a function of the script that writes it. */
const HANDED_WRITE = "function kgfixSave(r) {\n  r.initialize();\n  r.insert();\n}\nkgfixSave(kgfixRec);\n";
/** Each form, with the code that makes the record and uses it. */
const UNDECLARED_DOUBTED = [
  ["read before it is assigned", (code) => `${UNDECLARED_RECORD}${code}kgfixApi = A4S;\n`],
  ["assigned only in a function nobody calls", (code) => `function kgfixSetUp() {\n  kgfixApi = A4S;\n}\n${UNDECLARED_RECORD}${code}`],
  ["assigned in a function the script calls first", (code) => `function kgfixSetUp() {\n  kgfixApi = A4S;\n}\nkgfixSetUp();\n${UNDECLARED_RECORD}${code}`],
  ["assigned in a branch", (code) => `if (A4S.params.kgfix_flag) {\n  kgfixApi = A4S;\n}\n${UNDECLARED_RECORD}${code}`],
  [
    "assigned in a try that may stop before it",
    (code) => `try {\n  gs.info(A4S.params.kgfix_held.kgfix_part);\n  kgfixApi = A4S;\n} catch (kgfixError) {}\n${UNDECLARED_RECORD}${code}`,
  ],
  [
    "read on a loop's turn before it is assigned",
    (code) => `for (var kgfixTurn = 0; kgfixTurn < 2; kgfixTurn++) {\n${UNDECLARED_RECORD}${code}kgfixApi = A4S;\n}\n`,
  ],
  [
    "copied into a variable before it is assigned",
    (code) => `var kgfixCopy = kgfixApi;\nkgfixApi = A4S;\nvar kgfixRec = kgfixCopy.table('x_kg_table');\n${code}`,
  ],
  ["read after a call of code the analyzer does not see", (code) => `kgfixApi = A4S;\nKgfixLibrary.kgfixPrepare();\n${UNDECLARED_RECORD}${code}`],
  ["read after an object of a class it does not see is made", (code) => `kgfixApi = A4S;\nnew KgfixHelper();\n${UNDECLARED_RECORD}${code}`],
  ["read after a library is included", (code) => `kgfixApi = A4S;\ngs.include('KgfixLibrary');\n${UNDECLARED_RECORD}${code}`],
  [
    "read after a write that may run business rules",
    (code) => `kgfixApi = A4S;\nvar kgfixLog = new GlideRecord('x_kg_log');\nkgfixLog.initialize();\nkgfixLog.insert();\n${UNDECLARED_RECORD}${code}`,
  ],
  ["read after a tag", (code) => `kgfixApi = A4S;\nString.raw\`kgfix\`;\n${UNDECLARED_RECORD}${code}`],
  ["read after a member is read", (code) => `kgfixApi = A4S;\nvar kgfixPart = A4S.params.kgfix_held;\n${UNDECLARED_RECORD}${code}`],
  ["read after a member is written", (code) => `kgfixApi = A4S;\nthis.kgfix_state = 1;\n${UNDECLARED_RECORD}${code}`],
  ["read after a call in its own statement", (code) => `kgfixApi = A4S;\nvar kgfixRec = (KgfixLibrary.kgfixPrepare(), kgfixApi.table('x_kg_table'));\n${code}`],
  ["read after another record is made through it", (code) => `kgfixApi = A4S;\nvar kgfixOther = kgfixApi.table('x_kg_other');\n${UNDECLARED_RECORD}${code}`],
  ["assigned twice", (code) => `kgfixApi = A4S;\n${UNDECLARED_RECORD}${code}kgfixApi = A4S;\n`],
  // Code that runs before the assignment may have made the name another value too (review round 1).
  ["assigned after a call of code the analyzer does not see", (code) => `KgfixLibrary.kgfixPrepare();\nkgfixApi = A4S;\n${UNDECLARED_RECORD}${code}`],
  ["assigned after an object of a class it does not see is made", (code) => `new KgfixHelper();\nkgfixApi = A4S;\n${UNDECLARED_RECORD}${code}`],
  ["assigned after a library is included", (code) => `gs.include('KgfixLibrary');\nkgfixApi = A4S;\n${UNDECLARED_RECORD}${code}`],
  [
    "assigned after a write that may run business rules",
    (code) => `var kgfixLog = new GlideRecord('x_kg_log');\nkgfixLog.initialize();\nkgfixLog.insert();\nkgfixApi = A4S;\n${UNDECLARED_RECORD}${code}`,
  ],
  ["assigned after a declared alias of it", (code) => `var kgfixFirst = A4S;\nkgfixApi = kgfixFirst;\n${UNDECLARED_RECORD}${code}`],
  [
    "assigned and read first in a function the script calls",
    (code) => `function kgfixRun() {\n  kgfixApi = A4S;\n  ${UNDECLARED_RECORD}${code}}\nkgfixRun();\n`,
  ],
  [
    "assigned and read first on each turn of a loop",
    (code) => `for (var kgfixTurn = 0; kgfixTurn < 2; kgfixTurn++) {\n  kgfixApi = A4S;\n  ${UNDECLARED_RECORD}${code}}\n`,
  ],
  ["assigned and read first in a branch", (code) => `if (A4S.params.kgfix_flag) {\n  kgfixApi = A4S;\n  ${UNDECLARED_RECORD}${code}}\n`],
  ["assigned and read first in a try", (code) => `try {\n  kgfixApi = A4S;\n  ${UNDECLARED_RECORD}${code}} catch (kgfixError) {}\n`],
];
const judgeUndeclared = (script, over, isProtected = false) =>
  judgeScript(script, { flags: flags({ reason: "approved run", ...over }), context: { protected: isProtected } });
/** The same script with each record made by `A4S.table` itself. */
const throughA4S = (script) => script.replace(/[\w$]+\.table\('/g, "A4S.table('");
/** A verdict's decision and findings, to compare two of them. */
const verdictOf = (verdict) => [verdict.decision, [...new Set(verdict.findings.map((f) => `${f.rule}:${f.action}`))].sort()];
const UNDECLARED_READ = "kgfixRec.addQuery('x_kg_stage', 1);\nkgfixRec.setLimit(1);\nkgfixRec.query();\nreturn kgfixRec.next();\n";
const UNDECLARED_SCAN = "kgfixRec.query();\nreturn kgfixRec.next();\n";
const RULE_TABLES = [
  ["sys_user_has_role", "WRITE-SECURITY-TABLE"],
  ["sys_script_include", "WRITE-CODE"],
];
/**
 * On a role table and on a code table instead of x_kg_table, the write blocks by its table's rule beside
 * WRITE-UNRESOLVED-TABLE, also with that rule's allow: the run's parameters name no table of a record in doubt, so
 * no flag lifts WRITE-UNRESOLVED-TABLE there (FIX-159).
 */
const assertBothRules = (script, at) => {
  for (const [table, rule] of RULE_TABLES)
    for (const over of [{ write: true }, { write: true, allow: ["WRITE-UNRESOLVED-TABLE"] }]) {
      const verdict = judgeScript(script.replaceAll("'x_kg_table'", `'${table}'`), {
        flags: flags({ reason: "approved run", ...over }),
        context: { protected: false },
        includeInfo: true,
      });
      const actions = (id) => verdict.findings.filter((f) => f.rule === id).map((f) => f.action);
      const held = verdict.findings.filter((f) => f.rule === "WRITE-UNRESOLVED-TABLE").map((f) => `${f.action} ${f.resolve}`);
      assert.deepEqual([verdict.decision, actions(rule), held], ["block", ["block"], ["block none"]], `${at}: ${table}, ${JSON.stringify(over)}`);
    }
};
for (const [name, place] of UNDECLARED_DOUBTED) {
  test(`a write through an undeclared alias of A4S ${name} is one on a table the analyzer cannot resolve`, () => {
    for (const [write, code] of UNDECLARED_WRITES)
      for (const over of [{ write: true }, { write: true, force: true }]) {
        const verdict = judgeUndeclared(place(code), over);
        assert.deepEqual([verdict.decision, rulesAt(verdict, "WRITE-UNRESOLVED-TABLE")], ["block", 1], `${write}, ${JSON.stringify(over)}`);
      }
  });
  test(`a record of an undeclared alias of A4S ${name}, handed to a function of the script, keeps its table's own rule`, () => {
    assertBothRules(place(HANDED_WRITE), name);
  });
  test(`a read through an undeclared alias of A4S ${name} is judged as one through A4S.table`, () => {
    const read = place(UNDECLARED_READ);
    assert.deepEqual(verdictOf(judgeUndeclared(read, {})), verdictOf(judgeUndeclared(throughA4S(read), {})));
    // The record stays one on its table: a full scan of a huge table is refused on a confirmed protected run.
    const scan = place(UNDECLARED_SCAN).replaceAll("'x_kg_table'", "'syslog'");
    const confirmed = { allowProtected: true, allowHeavy: true };
    const verdict = judgeUndeclared(scan, confirmed, true);
    assert.equal(rulesAt(verdict, "PERF-HUGE-TABLE"), 1);
    assert.deepEqual(verdictOf(verdict), verdictOf(judgeUndeclared(throughA4S(scan), confirmed, true)));
  });
}

// A record in doubt for another reason keeps its table's own rule beside WRITE-UNRESOLVED-TABLE in a function of the
// script it is handed to, as where it is written itself (FIX-140, review round 1).
for (const [name, script] of [
  [
    "a record the script also writes as a member of the global object",
    `kgfixRec = new GlideRecord('x_kg_table');\nthis.kgfixRec = A4S.params.kgfix_held;\n${HANDED_WRITE}`,
  ],
  ["a record in a script with a with", `var kgfixRec = new GlideRecord('x_kg_table');\nwith (A4S.params) {\n  gs.info('kgfix');\n}\n${HANDED_WRITE}`],
  [
    "a record of an alias of A4S whose helper the script may replace",
    `var kgfixApi = A4S;\nkgfixApi.table = A4S.params.kgfix_f;\n${UNDECLARED_RECORD}${HANDED_WRITE}`,
  ],
  [
    "a record beside a value of no known type",
    `var kgfixRec = A4S.params.kgfix_flag ? new GlideRecord('x_kg_table') : A4S.params.kgfix_held;\n${HANDED_WRITE}`,
  ],
  ["a record the function is given beside another value", `var kgfixRec = new GlideRecord('x_kg_table');\n${HANDED_WRITE}kgfixSave(A4S.params.kgfix_held);\n`],
  [
    "a record of a function that writes its arguments",
    "var kgfixRec = new GlideRecord('x_kg_table');\nfunction kgfixSave(r) {\n  arguments[0] = A4S.params.kgfix_held;\n  r.initialize();\n  r.insert();\n}\nkgfixSave(kgfixRec);\n",
  ],
  [
    "a record of a function the global object may call",
    "var kgfixRec = new GlideRecord('x_kg_table');\nkgfixSave = function (r) {\n  r.initialize();\n  r.insert();\n};\nkgfixSave(kgfixRec);\nglobal.kgfixSave(A4S.params.kgfix_held);\n",
  ],
  [
    "a record of a function the script also hands out as a callback",
    `var kgfixRec = new GlideRecord('x_kg_table');\n${HANDED_WRITE}A4S.params.kgfix_list.forEach(kgfixSave);\n`,
  ],
  ["a record of a function the script also keeps in an array", `var kgfixRec = new GlideRecord('x_kg_table');\n${HANDED_WRITE}var kgfixLater = [kgfixSave];\n`],
]) {
  test(`${name}, handed to a function of the script, keeps its table's own rule beside WRITE-UNRESOLVED-TABLE`, () => assertBothRules(script, name));
}

// FIX-140's records the analyzer does not follow into a function of the script (its draft
// FIX-NEW-unfollowed-record-tables) get WRITE-UNRESOLVED-TABLE alone at the write, without their tables' own rules.
// The run's parameters name no table of theirs, so since FIX-159 no flag lifts it: the allow no longer sends a write on
// a role table that way, parsed or not.
for (const [name, code] of [
  ["through a parameter with a default value", "function kgfixSave(r = null) {\n  r.initialize();\n  r.insert();\n}\nkgfixSave(kgfixRec);\n"],
  ["through a pattern", "function kgfixSave({ r }) {\n  r.initialize();\n  r.insert();\n}\nkgfixSave({ r: kgfixRec });\n"],
  ["through a rest element", "function kgfixSave(...rs) {\n  rs[0].initialize();\n  rs[0].insert();\n}\nkgfixSave(kgfixRec);\n"],
  ["through call", `${HANDED_WRITE.replace("kgfixSave(kgfixRec);", "kgfixSave.call(null, kgfixRec);")}`],
  ["through apply", `${HANDED_WRITE.replace("kgfixSave(kgfixRec);", "kgfixSave.apply(null, [kgfixRec]);")}`],
  ["through a spread", `${HANDED_WRITE.replace("kgfixSave(kgfixRec);", "kgfixSave(...[kgfixRec]);")}`],
  ["through an array's callback", `${HANDED_WRITE.replace("kgfixSave(kgfixRec);", "[kgfixRec].forEach(kgfixSave);")}`],
  ["called only through a copy of its name", `${HANDED_WRITE.replace("kgfixSave(kgfixRec);", "var kgfixCopy = kgfixSave;\nkgfixCopy(kgfixRec);")}`],
  [
    "called by a name given another function too",
    "var kgfixSave = function (r) {\n  r.initialize();\n  r.insert();\n};\nif (A4S.params.kgfix_flag) kgfixSave = function (r) {\n  r.insert();\n};\nkgfixSave(kgfixRec);\n",
  ],
]) {
  test(`a record on a role table handed to a function of the script ${name} is refused whatever the allow (FIX-159)`, () => {
    const script = `var kgfixRec = new GlideRecord('sys_user_has_role');\n${code}`;
    for (const text of [script, `${RHINO_LINE}${script}`]) {
      const judge = (over) => judgeScript(text, { flags: flags({ reason: "approved run", ...over }), context: { protected: false }, all: true });
      const allow = [...new Set(judge({}).findings.map((f) => f.rule))].filter((rule) => RULES.has(rule) && tierOf(rule) === "X" && !NEVER_RULES.has(rule));
      const verdict = judge({ write: true, force: true, allowHeavy: true, allow: [...new Set([...allow, "WRITE-UNRESOLVED-TABLE"])] });
      const held = verdict.findings.filter((f) => f.rule === "WRITE-UNRESOLVED-TABLE");
      assert.equal(verdict.decision, "block", text);
      assert.ok(held.length > 0, text);
      for (const f of held) assert.deepEqual([f.action, f.resolve, f.unlock], ["block", "none", undefined], text);
      // What works (review round 2, N-2): the record written where it is created, or handed by a plain call.
      if (text !== script) continue;
      for (const f of held) assert.match(f.fix, /write it where it is created, or hand it to the function by a plain call of its own name/, text);
      assert.match(verdict.next, /hand it to the script's own function by a plain call of its own name, which the analyzer follows/, text);
    }
  });
}

// The table rules see the record a call or a tag of its method is on, and the one a run through `.call` or
// `Reflect.apply` is on: there its table's rule is reported once. A bound method runs elsewhere, so the rule stays
// at the write (FIX-140, review round 1).
test("a record on a role table keeps its table's rule once at a write the table rules see, and at one they do not", () => {
  for (const [record, make] of [
    ["a record", "var kgfixRec = new GlideRecord('sys_user_has_role');\n"],
    ["a record beside a value of no known type", "var kgfixRec = A4S.params.kgfix_flag ? new GlideRecord('sys_user_has_role') : A4S.params.kgfix_held;\n"],
  ])
    for (const [write, code] of [
      ["in place", "kgfixRec.insert();\n"],
      ["as a tag", "kgfixRec.insert`kgfix`;\n"],
      ["through call", "kgfixSrc.insert.call(kgfixRec);\n"],
      ["through Reflect.apply", "Reflect.apply(kgfixSrc.insert, kgfixRec, []);\n"],
      ["bound and handed to code the analyzer does not see", "KgfixLibrary.kgfixLater(kgfixSrc.insert.bind(kgfixRec));\n"],
    ]) {
      const script = `${make}var kgfixSrc = new GlideRecord('x_kg_table');\n${code}`;
      const verdict = judgeScript(script, { flags: flags({ reason: "approved run", write: true }), context: { protected: false }, includeInfo: true });
      assert.deepEqual([verdict.decision, rulesAt(verdict, "WRITE-SECURITY-TABLE")], ["block", 1], `${record}, ${write}`);
    }
});

// Where the assignment provably runs first, the undeclared alias resolves as A4S itself does; so do a declared
// alias and A4S itself (FIX-140).
const UNDECLARED_PROVEN = [
  ["assigned right before the read", (code) => `kgfixApi = A4S;\n${UNDECLARED_RECORD}${code}`],
  ["assigned before a function's declaration and the read", (code) => `kgfixApi = A4S;\nfunction kgfixNote() {\n  return 1;\n}\n${UNDECLARED_RECORD}${code}`],
  [
    "assigned before variables given a literal, a template or a function",
    (code) =>
      `kgfixApi = A4S;\nvar kgfixTable = 'x_kg_table', kgfixNone;\nvar kgfixText = \`kgfix\`;\nvar kgfixMake = function () {};\n${UNDECLARED_RECORD}${code}`,
  ],
  [
    "assigned after variables and a function are declared",
    (code) => `var kgfixTable = 'x_kg_table', kgfixNone;\nfunction kgfixNote() {\n  return 1;\n}\nkgfixApi = A4S;\n${UNDECLARED_RECORD}${code}`,
  ],
  ["copied right after into a declared variable", (code) => `kgfixFirst = A4S;\nvar kgfixApi = kgfixFirst;\n${UNDECLARED_RECORD}${code}`],
  ["read into a declared variable", (code) => `var kgfixRec;\nkgfixApi = A4S;\nkgfixRec = kgfixApi.table('x_kg_table');\n${code}`],
].map(([name, place]) => [`an undeclared alias of A4S ${name}`, place]);
for (const [name, place] of [
  ...UNDECLARED_PROVEN,
  ["A4S itself", (code) => `var kgfixRec = A4S.table('x_kg_table');\n${code}`],
  ...["var", "let", "const"].map((kind) => [`an alias of A4S declared with ${kind}`, (code) => `${kind} kgfixApi = A4S;\n${UNDECLARED_RECORD}${code}`]),
]) {
  test(`a write through ${name} resolves its table`, () => {
    for (const [write, code] of UNDECLARED_WRITES)
      for (const over of [{ write: true }, { write: true, force: true }]) {
        const verdict = judgeUndeclared(place(code), over);
        assert.equal(rulesAt(verdict, "WRITE-UNRESOLVED-TABLE"), 0, `${write}, ${JSON.stringify(over)}`);
        assert.deepEqual(verdictOf(verdict), verdictOf(judgeUndeclared(throughA4S(place(code)), over)), `${write}, ${JSON.stringify(over)}`);
      }
    // The table's own rule judges it, also in a function of the script it is handed to.
    for (const code of ["kgfixRec.initialize();\nkgfixRec.insert();\n", HANDED_WRITE]) {
      const role = judgeUndeclared(place(code).replaceAll("'x_kg_table'", "'sys_user_has_role'"), { write: true });
      assert.deepEqual([role.decision, rulesAt(role, "WRITE-SECURITY-TABLE"), rulesAt(role, "WRITE-UNRESOLVED-TABLE")], ["block", 1, 0], code);
    }
  });
}
// FIX-142: the wrapper's helpers taken as a value (into a variable, by a pattern, through a sequence or
// an alias made through one), run after `new`, by `.call`, `.apply`, `.bind` or `Reflect.apply`, in calls
// and as tags, make the record the direct form makes, beside the unknown value: the rules of the record
// judge it as the direct form's, and a write through it stays one to a table the analyzer cannot
// resolve, as FIX-089 keeps it for an alias the script may have replaced.
const TAKEN_HELPERS = [
  ["taken into a variable", "var kgfixTable = A4S.table;\n", (t) => `kgfixTable('${t}')`, (t) => `kgfixTable\`${t}\``],
  ["taken under a string key", "var kgfixTable = A4S['table'];\n", (t) => `kgfixTable('${t}')`, (t) => `kgfixTable\`${t}\``],
  ["taken from an alias", "var kgfixApi = A4S;\nvar kgfixTable = kgfixApi.table;\n", (t) => `kgfixTable('${t}')`, (t) => `kgfixTable\`${t}\``],
  [
    "taken, then held by another variable",
    "var kgfixFirst = A4S.table;\nvar kgfixTable = kgfixFirst;\n",
    (t) => `kgfixTable('${t}')`,
    (t) => `kgfixTable\`${t}\``,
  ],
  ["taken into an undeclared name", "kgfixTable = A4S.table;\n", (t) => `kgfixTable('${t}')`, (t) => `kgfixTable\`${t}\``],
  ["taken through a sequence", "var kgfixTable = (0, A4S.table);\n", (t) => `kgfixTable('${t}')`, (t) => `kgfixTable\`${t}\``],
  ["destructured", "var { table: kgfixTable } = A4S;\n", (t) => `kgfixTable('${t}')`, (t) => `kgfixTable\`${t}\``],
  ["destructured under its own name", "var { table } = A4S;\n", (t) => `table('${t}')`, (t) => `table\`${t}\``],
  ["destructured by an assignment", "var kgfixTable;\n({ table: kgfixTable } = A4S);\n", (t) => `kgfixTable('${t}')`, (t) => `kgfixTable\`${t}\``],
  ["destructured with a default", "var { table: kgfixTable = null } = A4S;\n", (t) => `kgfixTable('${t}')`, (t) => `kgfixTable\`${t}\``],
  ["destructured from an alias", "var kgfixApi = A4S;\nvar { table: kgfixTable } = kgfixApi;\n", (t) => `kgfixTable('${t}')`, (t) => `kgfixTable\`${t}\``],
  ["read through a sequence", "", (t) => `(0, A4S.table)('${t}')`, (t) => `(0, A4S.table)\`${t}\``],
  ["called on a sequence", "", (t) => `(0, A4S).table('${t}')`, (t) => `(0, A4S).table\`${t}\``],
  ["called on an alias made through a sequence", "var kgfixApi = (0, A4S);\n", (t) => `kgfixApi.table('${t}')`, (t) => `kgfixApi.table\`${t}\``],
  ["after new", "", (t) => `new A4S.table('${t}')`, null],
  ["taken, after new", "var kgfixTable = A4S.table;\n", (t) => `new kgfixTable('${t}')`, null],
  ["destructured, after new", "var { table: kgfixTable } = A4S;\n", (t) => `new kgfixTable('${t}')`, null],
  ["run by call", "", (t) => `A4S.table.call(A4S, '${t}')`, null],
  ["run by apply", "", (t) => `A4S.table.apply(A4S, ['${t}'])`, null],
  ["bound", "var kgfixTable = A4S.table.bind(A4S);\n", (t) => `kgfixTable('${t}')`, (t) => `kgfixTable\`${t}\``],
  ["bound with its table", "", (t) => `A4S.table.bind(A4S, '${t}')()`, null],
  ["run by Reflect.apply", "", (t) => `Reflect.apply(A4S.table, A4S, ['${t}'])`, null],
];
const judgeTaken = (script, over, isProtected = false) => judgeScript(script, { flags: flags(over), context: { protected: isProtected }, target: ES2021 });
const refused = (verdict) => verdict.decision === "block" || verdict.decision === "protected";
const KGFIX_SCAN = "kgfixLogs.query();\nwhile (kgfixLogs.next()) gs.info(kgfixLogs.getUniqueValue());\nreturn 1;";
const KGFIX_WINDOWED = `${KGFIX_WINDOW}\n${KGFIX_SCAN}`;
for (const [name, before, call, tag] of TAKEN_HELPERS) {
  for (const [how, make] of [
    ["", call],
    [", as a tag", tag],
  ]) {
    if (!make) continue;
    test(`a full scan of a huge table through the helper ${name}${how} is refused on a confirmed protected run, and a windowed one is not`, () => {
      for (const table of ["syslog", "sys_audit"]) {
        const verdict = judgeTaken(
          `${before}var kgfixLogs = ${make(table)};\n${KGFIX_SCAN}`,
          { allowProtected: true, allowHeavy: true, reason: "approved" },
          true,
        );
        assert.deepEqual([refused(verdict), rulesAt(verdict, "PERF-HUGE-TABLE")], [true, 1], table);
      }
      // As the direct form's: the one finding of a read, which a window or a small table does not get.
      assert.equal(rulesAt(judgeTaken(`${before}var kgfixLogs = ${make("syslog")};\n${KGFIX_SCAN}`, {}), "PERF-HUGE-TABLE"), 1);
      assert.equal(rulesAt(judgeTaken(`${before}var kgfixLogs = ${make("syslog")};\n${KGFIX_WINDOWED}`, {}), "PERF-HUGE-TABLE"), 0);
      assert.equal(rulesAt(judgeTaken(`${before}var kgfixLogs = ${make("x_kg_item")};\n${KGFIX_SCAN}`, {}), "PERF-HUGE-TABLE"), 0);
    });
    test(`the correctness rules judge the record the helper ${name}${how} makes, and a write through it stays unresolved`, () => {
      const early = judgeTaken(`${before}var kgfixRec = ${make("x_kg_item")};\nreturn kgfixRec.next();`, {});
      assert.deepEqual([early.decision, rulesAt(early, "CORR-NEXT-BEFORE-QUERY")], ["block", 1]);
      const update = judgeTaken(`${before}var kgfixRec = ${make("x_kg_item")};\nkgfixRec.x_kg_stage = 1;\nkgfixRec.update();\nreturn 1;`, {
        write: true,
        reason: "approved write",
      });
      assert.deepEqual([update.decision, rulesAt(update, "CORR-UPDATE-UNLOADED"), rulesAt(update, "WRITE-UNRESOLVED-TABLE")], ["block", 1, 1]);
    });
  }
}
// A member of A4S under a name read at run time may be either helper: the record's scan is refused, and so
// is the count of the whole table it may be instead, with a window on the record too.
test("a helper under a name read at run time is judged as each helper it may be", () => {
  const at = (table, body) =>
    judgeTaken(`var kgfixLogs = A4S[A4S.params.kgfix_key]('${table}');\n${body}`, { write: true, allow: ["EXEC-DYNAMIC-MEMBER"], reason: "approved" });
  assert.equal(rulesAt(at("syslog", KGFIX_SCAN), "PERF-HUGE-TABLE"), 2);
  assert.equal(rulesAt(at("syslog", KGFIX_WINDOWED), "PERF-HUGE-TABLE"), 1);
  assert.equal(rulesAt(at("x_kg_item", KGFIX_SCAN), "PERF-HUGE-TABLE"), 0);
  assert.equal(rulesAt(at("x_kg_item", "return kgfixLogs.next();"), "CORR-NEXT-BEFORE-QUERY"), 1);
});
// `count` taken the same ways counts the rows of its table as `A4S.count(…)` does.
const TAKEN_COUNTS = [
  ["taken into a variable", "var kgfixCount = A4S.count;\n", (t, q) => `kgfixCount(${t}${q})`, (t) => `kgfixCount\`${t}\``],
  ["destructured", "var { count: kgfixCount } = A4S;\n", (t, q) => `kgfixCount(${t}${q})`, (t) => `kgfixCount\`${t}\``],
  ["read through a sequence", "", (t, q) => `(0, A4S.count)(${t}${q})`, (t) => `(0, A4S.count)\`${t}\``],
  ["called on an alias made through a sequence", "var kgfixApi = (0, A4S);\n", (t, q) => `kgfixApi.count(${t}${q})`, (t) => `kgfixApi.count\`${t}\``],
  ["after new", "", (t, q) => `new A4S.count(${t}${q})`, null],
  ["run by call", "", (t, q) => `A4S.count.call(A4S, ${t}${q})`, null],
];
for (const [name, before, call, tag] of TAKEN_COUNTS) {
  test(`a count of a huge table through the helper's count ${name} is refused on a confirmed protected run`, () => {
    const on = (code) => judgeTaken(`${before}return ${code};`, { allowProtected: true, allowHeavy: true, reason: "approved" }, true);
    for (const code of [call("'sys_audit'", ""), ...(tag ? [tag("sys_audit")] : [])]) {
      const verdict = on(code);
      assert.deepEqual([refused(verdict), rulesAt(verdict, "PERF-HUGE-TABLE")], [true, 1], code);
    }
    // A window in its query bounds it.
    assert.equal(rulesAt(judgeTaken(`${before}return ${call("'syslog'", ", 'sys_created_on>javascript:gs.hoursAgoStart(1)'")};`, {}), "PERF-HUGE-TABLE"), 0);
  });
}
// `.bind` in a choice may have given the helper its table, which the analyzer cannot read then: each
// table it may have given is judged, and no argument of the call bounds a count, as any may be its query.
test("a huge table .bind may have given the helper in a choice is refused on a confirmed protected run", () => {
  const scan = "kgfixLogs.query();\n  while (kgfixLogs.next()) gs.info(kgfixLogs.getUniqueValue());\n  return 1;";
  for (const script of [
    "var kgfixCount = A4S.params.kgfix_pick ? A4S.count.bind(null, 'sys_audit') : A4S.count;\nreturn kgfixCount('x_kg_item');",
    "var kgfixCount = A4S.params.kgfix_pick ? A4S.count.bind(null, 'sys_audit') : A4S.count;\nreturn kgfixCount('x_kg_item', 'sys_created_on>javascript:gs.hoursAgoStart(1)');",
    "function kgfixOf(kgfixT) {\n  var kgfixCount = A4S.params.kgfix_pick ? A4S.count.bind(null, kgfixT) : A4S.count;\n  return kgfixCount('x_kg_item');\n}\nreturn kgfixOf('sys_audit');",
    `var kgfixTable = A4S.params.kgfix_pick ? A4S.table.bind(null, 'sys_audit') : A4S.table;\nvar kgfixLogs = kgfixTable('x_kg_item');\n${KGFIX_SCAN}`,
    `function kgfixOf(kgfixT) {\n  var kgfixTable = A4S.params.kgfix_pick ? A4S.table.bind(null, kgfixT) : A4S.table;\n  var kgfixLogs = kgfixTable('x_kg_item');\n  ${scan}\n}\nreturn kgfixOf('sys_audit');`,
  ]) {
    const verdict = judgeTaken(script, { allowProtected: true, allowHeavy: true, reason: "approved" }, true);
    assert.deepEqual([refused(verdict), rulesAt(verdict, "PERF-HUGE-TABLE")], [true, 1], script);
  }
  const small = judgeTaken("var kgfixCount = A4S.params.kgfix_pick ? A4S.count.bind(null, 'x_kg_other') : A4S.count;\nreturn kgfixCount('x_kg_item');", {});
  assert.equal(rulesAt(small, "PERF-HUGE-TABLE"), 0);
});
// A record of a table the script names keeps its rules beside however many tables a taken helper may
// make instead: past what a union holds, the helper's records go first, as the unknown value beside
// them stands for them, and those that fit are still judged.
const kgfixTables = (n, first = "x_kg_t1") => {
  let tables = `'x_kg_t${n}'`;
  for (let i = n - 1; i >= 2; i--) tables = `A4S.params.kgfix_c${i} ? 'x_kg_t${i}' : ${tables}`;
  return `A4S.params.kgfix_c1 ? '${first}' : ${tables}`;
};
for (const [name, written] of [
  ["15 tables", `if (A4S.params.kgfix_pick) kgfixRec = kgfixTable(${kgfixTables(15)});`],
  ["15 tables after new", `if (A4S.params.kgfix_pick) kgfixRec = new kgfixTable(${kgfixTables(15)});`],
  [
    "two calls of 15 tables",
    `if (A4S.params.kgfix_pick) kgfixRec = kgfixTable(${kgfixTables(15)});\nif (A4S.params.kgfix_other) kgfixRec = kgfixTable(${kgfixTables(15).replaceAll("x_kg_t", "x_kg_u")});`,
  ],
]) {
  test(`a record of a table the script names keeps its rules beside ${name} of a taken helper`, () => {
    const beside = (table, body) => `var kgfixRec = new GlideRecord('${table}');\nvar kgfixTable = A4S.table;\n${written}\n${body}`;
    const secret = judgeTaken(
      beside("sys_user", "kgfixRec.get(A4S.params.kgfix_id);\nreturn kgfixRec.user_password + '';"),
      { allowProtected: true, allowHeavy: true, reason: "approved" },
      true,
    );
    assert.deepEqual([refused(secret), rulesAt(secret, "DATA-SECRET-FIELD")], [true, 1]);
    const grant = judgeTaken(
      beside(
        "sys_user_has_role",
        "kgfixRec.initialize();\nkgfixRec.setValue('user', A4S.params.kgfix_user);\nkgfixRec.setValue('role', A4S.params.kgfix_role);\nkgfixRec.insert();\nreturn 1;",
      ),
      { write: true, allow: ["WRITE-UNRESOLVED-TABLE", "WRITE-BULK"], reason: "approved write" },
    );
    assert.deepEqual([grant.decision, rulesAt(grant, "WRITE-SECURITY-TABLE")], ["block", 1]);
  });
}
test("the tables of a taken helper that fit beside a record of a table the script names are judged", () => {
  const verdict = judgeTaken(
    `var kgfixLogs = new GlideRecord('x_kg_item');\nvar kgfixTable = A4S.table;\nif (A4S.params.kgfix_pick) kgfixLogs = kgfixTable(${kgfixTables(15, "syslog")});\n${KGFIX_SCAN}`,
    { allowProtected: true, allowHeavy: true, reason: "approved" },
    true,
  );
  assert.deepEqual([refused(verdict), rulesAt(verdict, "PERF-HUGE-TABLE")], [true, 1]);
});
// A record of a role table handed to a function of the script keeps its table's rule beside however many
// tables a taken helper's records handed in with it name: FIX-140's bound on the tables a parameter is
// followed to counts those apart, and they go first past it, as in a union. The write is also on a table
// the run's parameters do not name: its WRITE-UNRESOLVED-TABLE is refused whatever the allow (FIX-159).
const KGFIX_SAVE = "function kgfixSave(r) {\n  r.initialize();\n  r.insert();\n}\nvar kgfixTable = A4S.table;\n";
for (const calls of [5, 6]) {
  test(`a role record handed to a function beside ${calls} calls of a taken helper on 15 tables each keeps its table's rule`, () => {
    const handed = Array.from({ length: calls }, (_, call) => `kgfixSave(kgfixTable(${kgfixTables(15).replaceAll("x_kg_t", `x_kg_c${call}_t`)}));\n`);
    const script = `${KGFIX_SAVE}kgfixSave(new GlideRecord('sys_user_has_role'));\n${handed.join("")}return 1;`;
    for (const allow of [[], ["WRITE-UNRESOLVED-TABLE"]]) {
      const verdict = judgeScript(script, {
        flags: flags({ write: true, allow, reason: "approved write" }),
        context: { protected: false },
        includeInfo: true,
        target: ES2021,
      });
      const actions = (rule) => verdict.findings.filter((f) => f.rule === rule).map((f) => [f.action, f.resolve]);
      assert.deepEqual(
        [verdict.decision, actions("WRITE-SECURITY-TABLE"), actions("WRITE-UNRESOLVED-TABLE")],
        ["block", [["block", "approve"]], [["block", "none"]]],
        allow.join(),
      );
    }
  });
}
test("a taken helper's record on a role table handed to a function of the script keeps its table's rule", () => {
  const verdict = judgeScript(`${KGFIX_SAVE}kgfixSave(kgfixTable('sys_user_has_role'));\nreturn 1;`, {
    flags: flags({ write: true, allow: ["WRITE-UNRESOLVED-TABLE"], reason: "approved write" }),
    context: { protected: false },
    target: ES2021,
  });
  assert.deepEqual([verdict.decision, rulesAt(verdict, "WRITE-SECURITY-TABLE")], ["block", 1]);
});
// A limit set on a taken helper's record makes no loop's reads few: the record may be another value.
test("a limit on a taken helper's record does not make the reads of its loop few, as the direct form's does", () => {
  const loop = (made) =>
    `${made}\nkgfixRec.setLimit(10);\nkgfixRec.query();\nwhile (kgfixRec.next()) {\n  var kgfixTask = new GlideRecord('task');\n  kgfixTask.get(kgfixRec.getValue('parent'));\n}\nreturn 1;`;
  const actions = (verdict) => verdict.findings.filter((f) => f.rule === "PERF-GR-IN-LOOP").map((f) => f.action);
  const taken = judgeTaken(loop("var kgfixTable = A4S.table;\nvar kgfixRec = kgfixTable('incident');"), {});
  assert.deepEqual([taken.decision, actions(taken)], ["warn", ["warn"]]);
  assert.equal(judgeTaken(loop("var kgfixRec = A4S.table('incident');"), {}).decision, "pass");
});
// A helper the script may have replaced, through each of FIX-089's channels, still makes the record
// beside the unknown value: its scan, and a read before its query, are refused as the direct form's.
for (const [name, script] of REPLACED_HELPER) {
  const before = `function kgfixOther() {\n  return A4S.params.kgfix_held;\n}\nvar kgfixFirst = A4S;\nvar kgfixApi = kgfixFirst;\n${script}\n`;
  test(`the record of a helper replaced ${name} keeps the record's PERF and correctness rules`, () => {
    for (const make of ["kgfixApi.table('syslog')", "kgfixApi.table`syslog`"]) {
      const scan = judgeTaken(`${before}var kgfixLogs = ${make};\n${KGFIX_SCAN}`, { allowProtected: true, allowHeavy: true, reason: "approved" }, true);
      assert.deepEqual([refused(scan), rulesAt(scan, "PERF-HUGE-TABLE")], [true, 1], make);
      const early = judgeTaken(`${before}var kgfixRec = ${make.replace("syslog", "x_kg_item")};\nreturn kgfixRec.next();`, {});
      assert.deepEqual([early.decision, rulesAt(early, "CORR-NEXT-BEFORE-QUERY")], ["block", 1], make);
    }
  });
}
// A record or anything (the helper's record beside a value of no known type, as FIX-089 gives it for an
// alias the script may have replaced): the record's rules judge it.
for (const [name, script] of [
  ["chosen beside a function's result", "var kgfixLogs = A4S.params.kgfix_pick ? kgfixTable('syslog') : kgfixOther();"],
  ["written again with a function's result", "var kgfixLogs = kgfixApi.table('syslog');\nif (A4S.params.kgfix_pick) kgfixLogs = kgfixOther();"],
  ["beside null", "var kgfixLogs = null;\nkgfixLogs = kgfixTable('syslog');"],
]) {
  test(`a full scan of a huge table through the helper's record ${name} is refused on a confirmed protected run`, () => {
    const verdict = judgeTaken(
      `function kgfixOther() {\n  return A4S.params.kgfix_held;\n}\nvar kgfixApi = A4S;\nvar kgfixSelf = this;\nvar kgfixTable = A4S.table;\n${script}\n${KGFIX_SCAN}`,
      { allowProtected: true, allowHeavy: true, reason: "approved" },
      true,
    );
    assert.deepEqual([verdict.decision, rulesAt(verdict, "PERF-HUGE-TABLE")], ["block", 1]);
  });
}
// A `table` or `count` that is not the wrapper's makes no record of its table.
for (const [name, script] of [
  [
    "a method of the script's own object",
    "var kgfixStore = { table: function () { return A4S.params.kgfix_held; } };\nvar kgfixLogs = kgfixStore.table('syslog');",
  ],
  ["the script's own function", "function table() {\n  return A4S.params.kgfix_held;\n}\nvar kgfixLogs = table('syslog');"],
  [
    "a member destructured from the script's own object",
    "var kgfixStore = { table: function () { return A4S.params.kgfix_held; } };\nvar { table } = kgfixStore;\nvar kgfixLogs = table('syslog');",
  ],
  ["a member of the run's parameters", "var kgfixParams = A4S.params;\nvar kgfixLogs = kgfixParams.kgfix_held.table('syslog');"],
  [
    "the helper taken and never called",
    "var kgfixTable = A4S.table;\nvar kgfixLogs = { query: function () {}, next: function () { return typeof kgfixTable === 'function'; } };",
  ],
]) {
  test(`a full scan through ${name} named table is no scan of the huge table`, () => {
    const verdict = judgeTaken(`${script}\n${KGFIX_SCAN}`, {});
    assert.deepEqual([rulesAt(verdict, "PERF-HUGE-TABLE"), rulesAt(verdict, "CORR-NEXT-BEFORE-QUERY")], [0, 0]);
  });
}
test("a count of the script's own object is no count of the huge table", () => {
  const verdict = judgeTaken(
    "var kgfixStats = { count: function () { return 0; } };\nvar { count } = kgfixStats;\nreturn kgfixStats.count('syslog') + count('sys_audit');",
    {},
  );
  assert.equal(rulesAt(verdict, "PERF-HUGE-TABLE"), 0);
});

// ---------------------------------------------------------------------------------------
// FIX-200: a record in doubt (what a template's tag gives, what `table` gives through a variable that holds A4S,
// declared or not) is a value the analyzer cannot type for the checks that ask for one by its kind, chiefly the
// namespace rule's (B-026): a member of it whose name says it runs tests, in a script that names sn_atf, is EXEC-ATF,
// which a protected profile refuses under every flag.
const DOUBTED_RECORDS = [
  ["what a template's tag gives", "var kgfixRec = A4S.table`x_kg_table`;\n"],
  ["what table gives through a declared alias of A4S", "var kgfixApi = A4S;\nvar kgfixRec = kgfixApi.table('x_kg_table');\n"],
  ["what table gives through an undeclared alias of A4S in doubt", "var kgfixRec = kgfixApi.table('x_kg_table');\nkgfixApi = A4S;\n"],
];
const NAMES_ATF = "gs.info(typeof sn_atf);\n";
const ATF_MEMBERS = ["kgfixRec.startRun();\n", "kgfixRec.runAll();\n", "var kgfixGo = kgfixRec.execute;\nkgfixGo.call(kgfixRec);\n"];
for (const [name, record] of DOUBTED_RECORDS) {
  test(`a member that says it runs tests, of ${name}, in a script that names sn_atf, is EXEC-ATF, refused on a protected profile (FIX-200)`, () => {
    for (const member of ATF_MEMBERS) {
      const findings = analyze(NAMES_ATF + record + member);
      assert.ok(
        findings.some((f) => f.rule === "EXEC-ATF"),
        member,
      );
      assert.equal(atfPolicy(findings, { force: true }).decision, "block", member);
      const allowX = [...new Set(findings.filter((f) => tierOf(f.rule) === "X" && !NEVER_RULES.has(f.rule)).map((f) => f.rule))];
      const refused = atfPolicy(findings, { write: true, reason: "x", allow: allowX, allowProtected: true, force: true }, { protected: true });
      assert.ok(refused.refused.includes("EXEC-ATF"), member);
      assert.ok(
        refused.findings.filter((f) => f.rule === "EXEC-ATF").every((f) => f.action === "block"),
        member,
      );
    }
  });
}
test("a member of A4S.table's own record, or of a record in doubt in a script that does not name sn_atf, is no EXEC-ATF (FIX-200)", () => {
  for (const member of ATF_MEMBERS) {
    assert.ok(!analyze(`${NAMES_ATF}var kgfixRec = A4S.table('x_kg_table');\n${member}`).some((f) => f.rule === "EXEC-ATF"), member);
    for (const [name, record] of DOUBTED_RECORDS) assert.ok(!analyze(record + member).some((f) => f.rule === "EXEC-ATF"), `${name}: ${member}`);
  }
});
// The never list's checks of a field set by a method named at run time count a record in doubt as a value that may be
// any record, one of a table the list narrows by field (sys_dictionary) too, as they count a value of no known type.
test("a method named at run time on a record in doubt may set a field the never list narrows by, as on a value of no known type (FIX-200)", () => {
  const update = "var kgfixDict = new GlideRecord('sys_dictionary');\nkgfixDict.get(A4S.params.kgfix_id);\nkgfixDict.update();\n";
  const never = (record) => analyze(`${record}kgfixRec[A4S.params.kgfix_m]('audit', true);\n${update}`).filter((f) => f.rule === "NEVER-CONTROL").length;
  for (const [name, record] of [...DOUBTED_RECORDS, ["a value of no known type", "var kgfixRec = kgfixLookup();\n"]]) assert.ok(never(record) > 0, name);
  assert.equal(never("var kgfixRec = new GlideRecord('x_kg_table');\n"), 0, "a record the analyzer types sets no field of sys_dictionary");
});

// ---------------------------------------------------------------------------------------
// FIX-095: a bulk write whose filter negates a value its field cannot hold, by the knowledge (a
// value that is no sys_id, or cannot be part of one, against a reference; a choice's label or no
// stored value against a choice field), reaches every row the other conditions select. Each form
// is judged by the whole analyzer with kb-mini's knowledge and refused with --write: its KB
// finding blocks, and neither --force, a suppression comment, stale knowledge nor an --allow
// lowers it; a protected profile refuses it as a write. FIX-120 adds the conditions the value
// checks could not read and the writes tied to the query by their values only. Its known gap
// follows: it passes an approved write, and SECURITY.md lists it.

const KB_MINI = JSON.parse(readFileSync(new URL("kb-mini/extracted.json", import.meta.url), "utf8"));
// The gaps' tables are fictional (OD-64 E4-Q1): x_kg_item and x_kg_other, each with a reference and a choice field.
const KG_TABLES = [
  ["t_x_kg_item", "x_kg_item", "Kg item", "", "global", "0"],
  ["t_x_kg_other", "x_kg_other", "Kg other", "", "global", "0"],
];
const KG_FIELDS = [
  ...["x_kg_item", "x_kg_other"].flatMap((table) => [
    [table, "x_kg_owner", "Owner", "reference", "sys_user", "40", "0", "0", "1", "0", "global"],
    [table, "x_kg_stage", "Stage", "integer", "", "40", "0", "0", "1", "0", "global"],
  ]),
  // A reference whose stored value is a table's name (review round 1).
  ["sys_dictionary", "reference", "Reference", "reference", "sys_db_object", "40", "0", "0", "1", "0", "global"],
  // Review round 2: a list of references, and a document_id whose table x_kg_table names.
  ["x_kg_item", "x_kg_watch", "Watch", "glide_list", "sys_user", "4000", "0", "0", "1", "0", "global"],
  ["x_kg_item", "x_kg_table", "Table", "table_name", "", "80", "0", "0", "1", "0", "global"],
  ["x_kg_item", "x_kg_doc", "Document", "document_id", "", "32", "0", "0", "1", "0", "global", "x_kg_table"],
];
const KG_CHOICES = [
  ["x_kg_item", "x_kg_stage", "1", "Kg open", "1"],
  ["x_kg_item", "x_kg_stage", "2", "Kg done", "2"],
  // A whole-number list that stores 0 (review round 2).
  ["x_kg_other", "x_kg_stage", "0", "Kg new", "0"],
  ["x_kg_other", "x_kg_stage", "1", "Kg open", "1"],
];
let negatedKnowledge;
/** kb-mini with the gaps' fictional tables, built on first use. */
function negatedBulkKnowledge() {
  if (!negatedKnowledge) {
    const { tables, fields, choices } = KB_MINI.datasets;
    const datasets = { ...KB_MINI.datasets, tables: [...tables, ...KG_TABLES], fields: [...fields, ...KG_FIELDS], choices: [...choices, ...KG_CHOICES] };
    const home = tempDir("ai4snow-negated-bulk-");
    const meta = writeKnowledge("mini", "mini.service-now.com", plausible({ ...KB_MINI, datasets }), 1, home);
    negatedKnowledge = { schema: openSchema("mini", home), build: meta.buildId };
    closeBeforeCleanup(() => negatedKnowledge.schema.close());
  }
  return negatedKnowledge;
}
const NEGATED_RULES = new Set(["KB-REFERENCE-LITERAL", "KB-CHOICE-VALUE", "KB-UNREAD-CONDITION"]);
const judgeNegated = (script, { over = {}, stale, context = { protected: false }, files } = {}) =>
  judgeScript(script, {
    flags: flags({ write: true, reason: "approved write", ...over }),
    context,
    all: true,
    knowledge: stale ? { ...negatedBulkKnowledge(), stale } : negatedBulkKnowledge(),
    ...(files ? { files } : {}),
  });

// FIX-089: the KB rules judge the record an aliased A4S.table makes, as that of A4S.table.
for (const [name, before, api] of A4S_FORMS) {
  test(`the knowledge judges a record of A4S.table: ${name}`, () => {
    for (const [rule, script] of [
      [
        "KB-UNKNOWN-FIELD",
        `var kgfixRec = ${api}.table('incident');\nkgfixRec.addQuery('kgfix_absent', '1');\nkgfixRec.setLimit(1);\nkgfixRec.query();\nreturn kgfixRec.next();`,
      ],
      ["KB-UNKNOWN-TABLE", `var kgfixRec = ${api}.table('x_kg_absent');\nkgfixRec.setLimit(1);\nkgfixRec.query();\nreturn kgfixRec.next();`],
      ["KB-UNKNOWN-TABLE", `var kgfixRec = ${api}.table\`x_kg_absent\`;\nkgfixRec.setLimit(1);\nkgfixRec.query();\nreturn kgfixRec.next();`],
    ]) {
      assert.equal(rulesAt(judgeNegated(before + script, { over: { write: false } }), rule), 1, rule);
    }
    const bulk = judgeNegated(
      `${before}var kgfixRec = ${api}.table('x_kg_item');\nkgfixRec.addQuery('x_kg_owner', '!=', 'kgfix_name');\nkgfixRec.deleteMultiple();`,
    );
    assert.deepEqual([bulk.decision, rulesAt(bulk, "KB-REFERENCE-LITERAL")], ["block", 1]);
  });
}

for (const [name, before] of OTHER_RECORDS) {
  test(`a negated where() on the record of ${name} may be one of a query on any table`, () => {
    const on = (where) =>
      judgeNegated(`${before}kgfixRec.${where};\nkgfixRec.query();\nwhile (kgfixRec.next()) kgfixRec.deleteRecord();`, {
        over: { allow: ["WRITE-UNRESOLVED-TABLE"] },
      });
    for (const where of ["where('x_kg_stage', '!=', 'kgfix_none')", "where('kgfix_absent', '!=', 'kgfix_none')", "orWhere('kgfix_absent', '!=', 'kgfix_none')"])
      assert.ok(
        on(where).findings.some((f) => NEGATED_RULES.has(f.rule) && f.action === "block"),
        where,
      );
    // One that negates nothing may be a method of any name.
    assert.ok(!on("where('x_kg_stage', '=', 1)").findings.some((f) => NEGATED_RULES.has(f.rule)));
  });
}

const RECORD = "var gr = new GlideRecord('incident');\n";
const NOT_ADMIN = "gr.addQuery('assigned_to', '!=', 'admin');\n";
const EACH_ROW = "gr.query();\nwhile (gr.next()) ";
// Review round 1's forms, on the fictional table.
const KG_QUERY = "var kgfixRec = new GlideRecord('x_kg_item');\nkgfixRec.addQuery('x_kg_owner', '!=', 'kgfix_name');\nkgfixRec.query();\n";
const KG_STREAM = "new GlideQuery('x_kg_item').where('x_kg_owner', '!=', 'kgfix_name').select('sys_id')";
const KG_DROP = "    var kgfixRec = new GlideRecord('x_kg_item');\n    if (kgfixRec.get(row.sys_id)) kgfixRec.deleteRecord();\n";
const KG_DROP_FN = `function kgfixDrop(row) {\n${KG_DROP}}\n`;
// Review round 2's forms: a helper whose own loop steps the record (kb-mini's tables), and a stream's callback.
const KG_INC = "var kgfixInc = new GlideRecord('incident');\nkgfixInc.addQuery('assigned_to', '!=', 'kgfix_name');\nkgfixInc.query();\n";
const KG_DROP_TASKS = "  var kgfixTask = new GlideRecord('task');\n  kgfixTask.addQuery('parent', kgfixInc.getUniqueValue());\n  kgfixTask.deleteMultiple();\n";
const KG_WANTED = (loop) => `function kgfixNextWanted() {\n  ${loop} {\n    if (kgfixInc.getValue('priority') !== '1') return true;\n  }\n  return false;\n}\n`;
const KG_ROW_FN = "function (row) {\n  var d = new GlideRecord('x_kg_item');\n  if (d.get(row.sys_id)) d.deleteRecord();\n}";
const NEGATED_BULK = [
  ["!= then deleteMultiple()", `${RECORD}${NOT_ADMIN}gr.deleteMultiple();`],
  ["!= then updateMultiple()", `${RECORD}${NOT_ADMIN}gr.setValue('priority', 1);\ngr.updateMultiple();`],
  ["NOT IN with a list in a string", `${RECORD}gr.addQuery('assigned_to', 'NOT IN', 'admin,guest');\ngr.deleteMultiple();`],
  ["NOT IN with an array", `${RECORD}gr.addQuery('assigned_to', 'NOT IN', ['admin', 'guest']);\ngr.deleteMultiple();`],
  ["NOT LIKE", `${RECORD}gr.addQuery('assigned_to', 'NOT LIKE', 'admin');\ngr.deleteMultiple();`],
  ["DOES NOT CONTAIN", `${RECORD}gr.addQuery('caller_id', 'DOES NOT CONTAIN', 'kgfix_name');\ngr.deleteMultiple();`],
  ["an encoded query", `${RECORD}gr.addEncodedQuery('active=true^assigned_to!=admin');\ngr.deleteMultiple();`],
  ["an encoded NOT LIKE", `${RECORD}gr.addEncodedQuery('active=true^assigned_toNOT LIKEadmin');\ngr.deleteMultiple();`],
  ["a dot-walk to a reference", `${RECORD}gr.addQuery('caller_id.manager', '!=', 'admin');\ngr.deleteMultiple();`],
  ["a choice's label", `${RECORD}gr.addQuery('state', '!=', 'Closed');\ngr.deleteMultiple();`],
  ["text a whole-number choice field cannot hold", `${RECORD}gr.addQuery('state', 'NOT IN', ['6', 'Pending']);\ngr.deleteMultiple();`],
  // Review round 1: a record's own sys_id (a GUID field) compared with names.
  [
    "a record's own sys_id against names",
    "var gr = new GlideRecord('task');\ngr.addQuery('sys_id', 'NOT IN', 'kgfix_keep_a,kgfix_keep_b');\ngr.deleteMultiple();",
  ],
  ["a choice's label in DOES NOT CONTAIN", `${RECORD}gr.addQuery('state', 'DOES NOT CONTAIN', 'Closed');\ngr.deleteMultiple();`],
  ["GlideQuery deleteMultiple()", "new GlideQuery('incident').where('assigned_to', '!=', 'admin').deleteMultiple();"],
  [
    "GlideQuery kept in a variable, updateMultiple()",
    "var q = new GlideQuery('incident').where('assigned_to', 'NOT IN', ['admin']);\nq.updateMultiple({ priority: 1 });",
  ],
  ["GlideQuery orWhere", "new GlideQuery('incident').where('active', true).orWhere('assigned_to', '!=', 'admin').deleteMultiple();"],
  ["GlideRecordSecure", "var gr = new GlideRecordSecure('incident');\ngr.addQuery('assigned_to', '!=', 'admin');\ngr.deleteMultiple();"],
  ["A4S.table()", "var gr = A4S.table('incident');\ngr.addQuery('assigned_to', '!=', 'admin');\ngr.deleteMultiple();"],
  ["a call after query()", `${RECORD}${NOT_ADMIN}gr.query();\ngr.deleteMultiple();`],
  ["after an empty encoded query", `${RECORD}gr.addEncodedQuery('');\n${NOT_ADMIN}gr.deleteMultiple();`],
  // A loop of per-row writes over the query.
  ["a loop of deleteRecord()", `${RECORD}${NOT_ADMIN}${EACH_ROW}gr.deleteRecord();`],
  ["a loop of update()", `${RECORD}${NOT_ADMIN}${EACH_ROW}{\n  gr.setValue('priority', 1);\n  gr.update();\n}`],
  ["a loop of A4S.mustUpdate()", `${RECORD}${NOT_ADMIN}${EACH_ROW}{\n  gr.setValue('priority', 1);\n  A4S.mustUpdate(gr);\n}`],
  ["a for loop", `${RECORD}${NOT_ADMIN}for (gr.query(); gr.next(); ) gr.deleteRecord();`],
  ["a do-while loop", `${RECORD}${NOT_ADMIN}gr.query();\nif (gr.next()) {\n  do {\n    gr.deleteRecord();\n  } while (gr.next());\n}`],
  ["the update clause of a for loop", `${RECORD}${NOT_ADMIN}for (gr.query(); gr.next(); gr.update()) {\n  gr.setValue('priority', 1);\n}`],
  ["a loop that ends on its own test", `${RECORD}${NOT_ADMIN}gr.query();\nwhile (true) {\n  if (!gr.next()) break;\n  gr.deleteRecord();\n}`],
  [
    "another record deleted for each row",
    `${RECORD}${NOT_ADMIN}${EACH_ROW}{\n  var d = new GlideRecord('incident');\n  if (d.get(gr.getUniqueValue())) d.deleteRecord();\n}`,
  ],
  [
    "a bulk write for each row",
    `${RECORD}${NOT_ADMIN}${EACH_ROW}{\n  var d = new GlideRecord('incident');\n  d.addQuery('sys_id', gr.getUniqueValue());\n  d.deleteMultiple();\n}`,
  ],
  ["a helper that deletes the record it is given, for each row", `function wipe(r) {\n  r.deleteRecord();\n}\n${RECORD}${NOT_ADMIN}${EACH_ROW}wipe(gr);`],
  [
    "a helper that deletes by sys_id, for each row",
    `function drop(id) {\n  var d = new GlideRecord('incident');\n  if (d.get(id)) d.deleteRecord();\n}\n${RECORD}${NOT_ADMIN}${EACH_ROW}drop(gr.getUniqueValue());`,
  ],
  [
    "a helper that steps the record",
    `${RECORD}${NOT_ADMIN}gr.query();\nfunction step() {\n  return gr.next();\n}\nwhile (step()) {\n  var d = new GlideRecord('incident');\n  if (d.get(gr.getUniqueValue())) d.deleteRecord();\n}`,
  ],
  [
    "a helper that loops over the record it is given",
    `function each(r, fn) {\n  while (r.next()) fn(r.getUniqueValue());\n}\n${RECORD}${NOT_ADMIN}gr.query();\neach(gr, function (id) {\n  var d = new GlideRecord('incident');\n  if (d.get(id)) d.deleteRecord();\n});`,
  ],
  [
    "a GlideQuery stream's forEach",
    "new GlideQuery('incident').where('assigned_to', '!=', 'admin').select('sys_id').forEach(function (row) {\n  new GlideQuery('incident').where('sys_id', row.sys_id).deleteMultiple();\n});",
  ],
  // The record under another name, or a write the analyzer cannot read.
  ["an alias", `${RECORD}${NOT_ADMIN}var g = gr;\ng.deleteMultiple();`],
  ["a chain of aliases, the condition on the last", `${RECORD}var a = gr;\nvar b = a;\nb.addQuery('assigned_to', '!=', 'admin');\ngr.deleteMultiple();`],
  ["a helper that bulk-deletes the record it is given", `function wipe(r) {\n  r.deleteMultiple();\n}\n${RECORD}${NOT_ADMIN}wipe(gr);`],
  ["a record kept in an object", `${RECORD}${NOT_ADMIN}var box = { r: gr };\nbox.r.deleteMultiple();`],
  ["a computed method name", `${RECORD}${NOT_ADMIN}gr['deleteMultiple']();`],
  ["a joined method name", `${RECORD}${NOT_ADMIN}gr['delete' + 'Multiple']();`],
  ["a method name the analyzer cannot read", `${RECORD}${NOT_ADMIN}gr[A4S.params.m]();`, ["EXEC-DYNAMIC-MEMBER"]],
  ["a write method taken without a call", `${RECORD}${NOT_ADMIN}gr.deleteMultiple.call(gr);`, ["EXEC-DYNAMIC-MEMBER"]],
  ["a write method kept in a variable", `${RECORD}${NOT_ADMIN}var del = gr.deleteRecord;\n${EACH_ROW}del.call(gr);`, ["EXEC-DYNAMIC-MEMBER"]],
  ["an optional call", `${RECORD}${NOT_ADMIN}gr?.deleteMultiple?.();`],
  ["a sequence receiver", `${RECORD}${NOT_ADMIN}(0, gr).deleteMultiple();`],
  // Review round 1 (F1): a stream's callback the analyzer cannot resolve to one function is a step
  // it cannot place, so a write that may repeat counts as run for each row.
  [
    "a stream callback bound with .bind(this)",
    `var kgfixJob = {\n  kgfixDrop: function (row) {\n${KG_DROP}  },\n  kgfixRun: function () {\n    ${KG_STREAM}.forEach(this.kgfixDrop.bind(this));\n  },\n};\nkgfixJob.kgfixRun();`,
  ],
  [
    "a stream callback that is an object's method",
    `var kgfixJob = {\n  kgfixDrop: function (row) {\n${KG_DROP}  },\n};\n${KG_STREAM}.forEach(kgfixJob.kgfixDrop);`,
  ],
  ["a stream callback made by a factory", `function kgfixMake() {\n  return function (row) {\n${KG_DROP}  };\n}\n${KG_STREAM}.forEach(kgfixMake());`],
  ["a stream callback chosen by ?:", `${KG_DROP_FN}${KG_STREAM}.forEach(A4S.params.kgfixPick ? kgfixDrop : kgfixDrop);`],
  ["a stream callback taken from an array", `${KG_DROP_FN}var kgfixSteps = [kgfixDrop];\n${KG_STREAM}.forEach(kgfixSteps[0]);`],
  ["a stream callback chosen by ||", `${KG_DROP_FN}${KG_STREAM}.forEach(A4S.params.kgfixFn || kgfixDrop);`],
  ["a stream callback spread from an array", `${KG_DROP_FN}var kgfixArgs = [kgfixDrop];\n${KG_STREAM}.forEach(...kgfixArgs);`],
  // F2: every loop of the function around the step steps through the rows, not the innermost only.
  [
    "a write in a loop around the loop that steps the record",
    `${KG_QUERY}var kgfixMore = true;\nwhile (kgfixMore) {\n  for (var i = 0; i < 1; i++) kgfixMore = kgfixRec.next();\n  if (!kgfixMore) break;\n  var d = new GlideRecord('x_kg_item');\n  if (d.get(kgfixRec.getUniqueValue())) d.deleteRecord();\n}`,
  ],
  // F3: next() and A4S.mustUpdate taken without a call, as the write methods are.
  [
    "next taken without a call",
    `${KG_QUERY}var kgfixStep = kgfixRec.next;\nwhile (kgfixStep.call(kgfixRec)) {\n  var d = new GlideRecord('x_kg_item');\n  if (d.get(kgfixRec.getUniqueValue())) d.deleteRecord();\n}`,
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "next taken by destructuring",
    `${KG_QUERY}var { next: kgfixStep } = kgfixRec;\nwhile (kgfixStep.call(kgfixRec)) {\n  var d = new GlideRecord('x_kg_item');\n  if (d.get(kgfixRec.getUniqueValue())) d.deleteRecord();\n}`,
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "A4S.mustUpdate taken without a call",
    `var kgfixMu = A4S.mustUpdate;\n${KG_QUERY}while (kgfixRec.next()) {\n  kgfixRec.setValue('x_kg_stage', 2);\n  kgfixMu(kgfixRec);\n}`,
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "A4S.mustUpdate taken by destructuring",
    `var { mustUpdate: kgfixMu } = A4S;\n${KG_QUERY}while (kgfixRec.next()) {\n  kgfixRec.setValue('x_kg_stage', 2);\n  kgfixMu(kgfixRec);\n}`,
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  // A member of a typed record taken under a key the analyzer cannot read may be any write.
  [
    "a method taken under a key the analyzer cannot read",
    `${KG_QUERY}var kgfixDrop = kgfixRec[A4S.params.kgfixWhich];\nwhile (kgfixRec.next()) kgfixDrop.call(kgfixRec);`,
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  // Review round 2 (R2-1): a helper whose own loop steps the record, called in a loop that writes
  // another record, steps through the rows too.
  ["a helper whose own while loop steps the record", `${KG_INC}${KG_WANTED("while (kgfixInc.next())")}while (kgfixNextWanted()) {\n${KG_DROP_TASKS}}`],
  ["a helper whose own for loop steps the record", `${KG_INC}${KG_WANTED("for (; kgfixInc.next(); )")}while (kgfixNextWanted()) {\n${KG_DROP_TASKS}}`],
  [
    "a helper that steps the record, called through another helper",
    `${KG_INC}${KG_WANTED("while (kgfixInc.next())")}function kgfixAdvance() {\n  return kgfixNextWanted();\n}\nwhile (kgfixAdvance()) {\n${KG_DROP_TASKS}}`,
  ],
  [
    "a helper that steps the record, called again by a do-while loop",
    `${KG_INC}${KG_WANTED("while (kgfixInc.next())")}if (kgfixNextWanted()) {\n  do {\n  ${KG_DROP_TASKS.trimEnd()}\n  } while (kgfixNextWanted());\n}`,
  ],
  // R2-2: mustUpdate on a value the analyzer cannot type is the wrapper's update helper.
  [
    "mustUpdate on a parameter that holds A4S",
    `function kgfixSave(kgfixH, kgfixR) {\n  kgfixH.mustUpdate(kgfixR);\n}\n${KG_QUERY}while (kgfixRec.next()) {\n  kgfixRec.setValue('x_kg_stage', '2');\n  kgfixSave(A4S, kgfixRec);\n}`,
  ],
  [
    "mustUpdate on A4S kept in an object",
    `var kgfixBox = { a: A4S };\n${KG_QUERY}while (kgfixRec.next()) {\n  kgfixRec.setValue('x_kg_stage', '2');\n  kgfixBox.a.mustUpdate(kgfixRec);\n}`,
  ],
  [
    "mustUpdate taken without a call from a value the analyzer cannot type",
    `function kgfixSaver(kgfixH) {\n  return kgfixH.mustUpdate;\n}\nvar kgfixMu = kgfixSaver(A4S);\n${KG_QUERY}while (kgfixRec.next()) {\n  kgfixRec.setValue('x_kg_stage', '2');\n  kgfixMu.call(A4S, kgfixRec);\n}`,
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "mustUpdate on a copy of A4S",
    `var kgfixCopy = Object.assign({}, A4S);\n${KG_QUERY}while (kgfixRec.next()) {\n  kgfixRec.setValue('x_kg_stage', '2');\n  kgfixCopy.mustUpdate(kgfixRec);\n}`,
  ],
  // R2-3: a stream's per-row method, or next, taken without a call is a step the analyzer cannot place.
  ["a stream's forEach run by Reflect.apply", `var kgfixS = ${KG_STREAM};\nReflect.apply(kgfixS.forEach, kgfixS, [${KG_ROW_FN}]);`],
  ["a stream's map run by Reflect.apply", `var kgfixS = ${KG_STREAM};\nReflect.apply(kgfixS.map, kgfixS, [${KG_ROW_FN}]);`],
  ["a stream's forEach run by .call", `var kgfixS = ${KG_STREAM};\nkgfixS.forEach.call(kgfixS, ${KG_ROW_FN});`, ["EXEC-DYNAMIC-MEMBER"]],
  ["a stream's forEach run by .apply", `var kgfixS = ${KG_STREAM};\nkgfixS.forEach.apply(kgfixS, [${KG_ROW_FN}]);`, ["EXEC-DYNAMIC-MEMBER"]],
  [
    "a stream's forEach kept in a variable",
    `var kgfixS = ${KG_STREAM};\nvar kgfixEach = kgfixS.forEach;\nkgfixEach.call(kgfixS, ${KG_ROW_FN});`,
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "a stream's forEach read through Reflect.get",
    `var kgfixS = ${KG_STREAM};\nReflect.get(kgfixS, 'forEach').call(kgfixS, ${KG_ROW_FN});`,
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "next read through Reflect.get",
    `${KG_QUERY}var kgfixStep = Reflect.get(kgfixRec, 'next');\nwhile (kgfixStep.call(kgfixRec)) {\n  var d = new GlideRecord('x_kg_item');\n  if (d.get(kgfixRec.getUniqueValue())) d.deleteRecord();\n}`,
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  // FIX-070: a write by a template's tag rules a write in, as its call does.
  [
    "a member taken under a key the analyzer cannot read, beside a tagged write",
    `${KG_QUERY}var kgfixOut = [];\nwhile (kgfixRec.next()) kgfixOut.push(kgfixRec[A4S.params.kgfixField]);\nvar kgfixNew = new GlideRecord('incident');\nkgfixNew.initialize();\nkgfixNew.insert\`x\`;`,
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  // R2-4: a member taken under a key the analyzer cannot read, run with the record as `this`.
  [
    "a method taken under a key the analyzer cannot read, run by Reflect.apply",
    `${KG_QUERY}while (kgfixRec.next()) Reflect.apply(kgfixRec[A4S.params.kgfixWhich], kgfixRec, []);`,
  ],
  [
    "a method taken under a key the analyzer cannot read, run by an element callback",
    `${KG_QUERY}var kgfixF = kgfixRec[A4S.params.kgfixWhich];\nwhile (kgfixRec.next()) [1].forEach(kgfixF, kgfixRec);`,
  ],
  // R2-5: a document_id holds a sys_id, of a record of the table another field names.
  [
    "a document_id against a name",
    "var kgfixRec = new GlideRecord('x_kg_item');\nkgfixRec.addQuery('x_kg_doc', '!=', 'kgfix_name');\nkgfixRec.deleteMultiple();",
  ],
  [
    "a document_id against text no sys_id contains",
    "var kgfixRec = new GlideRecord('x_kg_item');\nkgfixRec.addQuery('x_kg_doc', 'DOES NOT CONTAIN', 'kgfix_name');\nkgfixRec.deleteMultiple();",
  ],
  [
    "a document_id against names in an array",
    "var kgfixRec = new GlideRecord('x_kg_item');\nkgfixRec.addQuery('x_kg_doc', 'NOT IN', ['kgfix_name', 'kgfix_other']);\nkgfixRec.setValue('x_kg_stage', '2');\nkgfixRec.updateMultiple();",
  ],
  // A pattern whose value the analyzer cannot see (a parameter's) may take them from any record.
  [
    "next destructured in a parameter",
    `function kgfixEach({ next: kgfixStep }, kgfixRow) {\n  while (kgfixStep.call(kgfixRow)) {\n    var d = new GlideRecord('x_kg_item');\n    if (d.get(kgfixRow.getUniqueValue())) d.deleteRecord();\n  }\n}\n${KG_QUERY}kgfixEach(kgfixRec, kgfixRec);`,
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "A4S.mustUpdate destructured in a parameter",
    `function kgfixSave({ mustUpdate: kgfixMu }, kgfixRow) {\n  while (kgfixRow.next()) {\n    kgfixRow.setValue('x_kg_stage', 2);\n    kgfixMu(kgfixRow);\n  }\n}\n${KG_QUERY}kgfixSave(A4S, kgfixRec);`,
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  // FIX-120: the conditions the value checks could not read, and the writes tied to the query by
  // their values only: FIX-095's fourteen inert pins, then their neighbours.
  [
    "a negated alternative added by addOrCondition",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery('x_kg_stage', 1).addOrCondition('x_kg_owner', '!=', 'x_kg_admin');\nkgfixRecord.deleteMultiple();",
    [],
  ],
  ["a negated condition in GlideQuery.parse", "GlideQuery.parse('x_kg_item', 'x_kg_owner!=x_kg_admin').deleteMultiple();", ["WRITE-UNFILTERED-BULK"]],
  [
    "a negated condition of GlideMultipleDelete",
    "var kgfixBulk = new GlideMultipleDelete('x_kg_item');\nkgfixBulk.addQuery('x_kg_owner', '!=', 'x_kg_admin');\nkgfixBulk.execute();",
    [],
  ],
  [
    "a list held in a variable",
    "var kgfixNames = ['x_kg_admin'];\nvar kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery('x_kg_owner', 'NOT IN', kgfixNames);\nkgfixRecord.deleteMultiple();",
    [],
  ],
  [
    "a record the analyzer cannot type",
    "function kgfixWipe(kgfixRecord) {\n  kgfixRecord.addQuery('x_kg_owner', '!=', 'x_kg_admin');\n  kgfixRecord.deleteMultiple();\n}\nkgfixWipe(new GlideRecord('x_kg_item'));",
    [],
  ],
  [
    "a record on one of two tables",
    "var kgfixRecord = new GlideRecord(A4S.params.kgfixPick ? 'x_kg_item' : 'x_kg_other');\nkgfixRecord.addQuery('x_kg_owner', '!=', 'x_kg_admin');\nkgfixRecord.deleteMultiple();",
    [],
  ],
  [
    "a condition added through .call",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery.call(kgfixRecord, 'x_kg_owner', '!=', 'x_kg_admin');\nkgfixRecord.deleteMultiple();",
    ["WRITE-UNFILTERED-BULK", "EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "the rows' sys_ids deleted one by one after the loop",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery('x_kg_owner', '!=', 'x_kg_admin');\nkgfixRecord.query();\nvar kgfixIds = [];\nwhile (kgfixRecord.next()) kgfixIds.push(kgfixRecord.getUniqueValue());\nkgfixIds.forEach(function (kgfixId) {\n  var kgfixDrop = new GlideRecord('x_kg_item');\n  if (kgfixDrop.get(kgfixId)) kgfixDrop.deleteRecord();\n});",
    [],
  ],
  [
    "a negated condition added by addCondition",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nvar kgfixCondition = kgfixRecord.addQuery('x_kg_stage', 1);\nkgfixCondition.addCondition('x_kg_owner', '!=', 'x_kg_admin');\nkgfixRecord.deleteMultiple();",
    [],
  ],
  [
    "a list built with join",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery('x_kg_owner', 'NOT IN', ['x_kg_admin', 'x_kg_guest'].join(','));\nkgfixRecord.deleteMultiple();",
    [],
  ],
  [
    "a value passed with --file",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery('x_kg_owner', '!=', A4S.params.kgfixOwner);\nkgfixRecord.deleteMultiple();",
    [],
  ],
  [
    "a query copied with getEncodedQuery()",
    "var kgfixSource = new GlideRecord('x_kg_item');\nkgfixSource.addQuery('x_kg_owner', '!=', 'x_kg_admin');\nvar kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addEncodedQuery(kgfixSource.getEncodedQuery());\nkgfixRecord.deleteMultiple();",
    ["WRITE-UNFILTERED-BULK"],
  ],
  [
    "a value against a glide_list",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery('x_kg_watch', 'DOES NOT CONTAIN', 'kgfix_name');\nkgfixRecord.deleteMultiple();",
    [],
  ],
  [
    "the rows' sys_ids deleted by another query",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery('x_kg_owner', '!=', 'x_kg_admin');\nkgfixRecord.query();\nvar kgfixIds = [];\nwhile (kgfixRecord.next()) kgfixIds.push(kgfixRecord.getUniqueValue());\nvar kgfixDrop = new GlideRecord('x_kg_item');\nkgfixDrop.addQuery('sys_id', 'IN', kgfixIds.join(','));\nkgfixDrop.deleteMultiple();",
    [],
  ],
  [
    "a GlideMultipleUpdate through an alias of the class",
    "var kgfixClass = GlideMultipleUpdate;\nvar kgfixBulk = new kgfixClass('x_kg_item');\nkgfixBulk.addQuery('x_kg_owner', '!=', 'x_kg_admin');\nkgfixBulk.setValue('x_kg_stage', '2');\nkgfixBulk.execute();",
    [],
  ],
  [
    "a condition of a GlideQuery given to where",
    "new GlideQuery('x_kg_item').where('x_kg_stage', 1).where(new GlideQuery().where('x_kg_stage', 2).orWhere('x_kg_owner', '!=', 'x_kg_admin')).deleteMultiple();",
    [],
  ],
  [
    "a condition on a join's table",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addJoinQuery('x_kg_other', 'sys_id', 'x_kg_owner').addCondition('x_kg_owner', '!=', 'x_kg_admin');\nkgfixRecord.deleteMultiple();",
    [],
  ],
  [
    "a condition given to query()",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.query('x_kg_owner', '!=', 'x_kg_admin');\nwhile (kgfixRecord.next()) kgfixRecord.deleteRecord();",
    [],
  ],
  [
    "a condition added through Reflect.apply",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nReflect.apply(kgfixRecord.addQuery, kgfixRecord, ['x_kg_owner', '!=', 'x_kg_admin']);\nkgfixRecord.deleteMultiple();",
    ["WRITE-UNFILTERED-BULK"],
  ],
  [
    "addQuery kept in a variable",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nvar kgfixAdd = kgfixRecord.addQuery;\nkgfixAdd.call(kgfixRecord, 'x_kg_owner', '!=', 'x_kg_admin');\nkgfixRecord.deleteMultiple();",
    ["WRITE-UNFILTERED-BULK", "EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "addEncodedQuery bound",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nvar kgfixAdd = kgfixRecord.addEncodedQuery.bind(kgfixRecord);\nkgfixAdd('x_kg_owner!=x_kg_admin');\nkgfixRecord.deleteMultiple();",
    ["WRITE-UNFILTERED-BULK", "EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "addQuery taken by destructuring",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nvar { addQuery: kgfixAdd } = kgfixRecord;\nkgfixAdd.call(kgfixRecord, 'x_kg_owner', '!=', 'x_kg_admin');\nkgfixRecord.deleteMultiple();",
    ["WRITE-UNFILTERED-BULK", "EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "a condition added by a method the analyzer cannot name",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery('x_kg_stage', 1);\nkgfixRecord[A4S.params.kgfixWhich]('x_kg_owner', '!=', 'x_kg_admin');\nkgfixRecord.deleteMultiple();",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "arguments given by a spread",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery(...A4S.params.kgfixTerm);\nkgfixRecord.deleteMultiple();",
    ["WRITE-UNFILTERED-BULK"],
  ],
  [
    "an operator the analyzer cannot read",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery('x_kg_owner', A4S.params.kgfixOperator, 'x_kg_admin');\nkgfixRecord.deleteMultiple();",
    [],
  ],
  [
    "a negated operator the value checks do not read",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery('x_kg_owner', '<>', 'x_kg_admin');\nkgfixRecord.deleteMultiple();",
    [],
  ],
  [
    "a field the analyzer cannot read",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery('x_kg_stage', 1);\nkgfixRecord.addQuery(A4S.params.kgfixField, '!=', 'x_kg_admin');\nkgfixRecord.deleteMultiple();",
    [],
  ],
  [
    "a field the table does not have, in an alternative",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery('x_kg_stage', 1).addOrCondition('x_kg_gone', '!=', 'x_kg_admin');\nkgfixRecord.deleteMultiple();",
    [],
  ],
  ["an empty list", "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery('x_kg_owner', 'NOT IN', []);\nkgfixRecord.deleteMultiple();", []],
  [
    "a list something pushes to",
    "var kgfixNames = ['0123456789abcdef0123456789abcdef'];\nkgfixNames.push(A4S.params.kgfixName);\nvar kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery('x_kg_owner', 'NOT IN', kgfixNames);\nkgfixRecord.deleteMultiple();",
    [],
  ],
  [
    "a list changed under another name",
    "var kgfixNames = ['0123456789abcdef0123456789abcdef'];\nvar kgfixSame = kgfixNames;\nkgfixSame[0] = 'x_kg_admin';\nvar kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery('x_kg_owner', 'NOT IN', kgfixNames);\nkgfixRecord.deleteMultiple();",
    [],
  ],
  [
    "one of two values",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery('x_kg_owner', '!=', A4S.params.kgfixPick ? '0123456789abcdef0123456789abcdef' : 'x_kg_admin');\nkgfixRecord.deleteMultiple();",
    [],
  ],
  [
    "an encoded query passed with --file",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addEncodedQuery(A4S.params.kgfixQuery);\nkgfixRecord.deleteMultiple();",
    ["WRITE-UNFILTERED-BULK"],
  ],
  [
    "a negated value joined to an encoded query",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addEncodedQuery('x_kg_stage=1^x_kg_owner!=' + A4S.params.kgfixOwner);\nkgfixRecord.deleteMultiple();",
    ["WRITE-UNFILTERED-BULK"],
  ],
  [
    "an encoded query built step by step",
    "var kgfixQuery = 'x_kg_stage=1';\nkgfixQuery += '^x_kg_owner!=x_kg_admin';\nvar kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addEncodedQuery(kgfixQuery);\nkgfixRecord.deleteMultiple();",
    ["WRITE-UNFILTERED-BULK"],
  ],
  [
    "an encoded operator the parser does not know",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addEncodedQuery('x_kg_ownerDOES NOT CONTAINx_kg_admin');\nkgfixRecord.deleteMultiple();",
    ["WRITE-UNFILTERED-BULK"],
  ],
  // FIX-034: a field written as its label is no parse error but a label, which the KB rules do not
  // read in these forms; beside a negated or unknown part the query is unread, as the parse error was.
  [
    "a label beside a negated condition of GlideMultipleDelete",
    "var kgfixBulk = new GlideMultipleDelete('x_kg_item');\nkgfixBulk.addEncodedQuery('Owner=kgfix_name^x_kg_stage!=1');\nkgfixBulk.execute();",
    [],
  ],
  [
    "a label beside a negated condition of GlideMultipleUpdate",
    "var kgfixBulk = new GlideMultipleUpdate('x_kg_item');\nkgfixBulk.addEncodedQuery('Owner=kgfix_name^x_kg_stage!=1');\nkgfixBulk.setValue('x_kg_stage', '2');\nkgfixBulk.execute();",
    [],
  ],
  [
    "a label after a value an encoded query is built with, in an update loop",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addEncodedQuery('x_kg_stage=' + A4S.params.kgfixStage + '^Owner=kgfix_name');\nkgfixRecord.query();\nwhile (kgfixRecord.next()) {\n  kgfixRecord.setValue('x_kg_stage', '2');\n  kgfixRecord.update();\n}",
    [],
  ],
  [
    "a label after a value an encoded query is built with",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addEncodedQuery('x_kg_stage=' + A4S.params.kgfixStage + '^Owner=kgfix_name');\nkgfixRecord.deleteMultiple();",
    ["WRITE-UNFILTERED-BULK"],
  ],
  [
    "a label in an encoded query added through .call",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addEncodedQuery.call(kgfixRecord, 'Owner=kgfix_name^x_kg_stage!=1');\nkgfixRecord.deleteMultiple();",
    ["WRITE-UNFILTERED-BULK", "EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "a label in an encoded query added through Reflect.apply",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nReflect.apply(kgfixRecord.addEncodedQuery, kgfixRecord, ['Owner=kgfix_name^x_kg_stage!=1']);\nkgfixRecord.deleteMultiple();",
    ["WRITE-UNFILTERED-BULK"],
  ],
  [
    "a label in an encoded query built step by step",
    "var kgfixQuery = 'x_kg_stage=1';\nkgfixQuery += '^Owner=kgfix_name^x_kg_owner=' + A4S.params.kgfixOwner;\nvar kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addEncodedQuery(kgfixQuery);\nkgfixRecord.deleteMultiple();",
    ["WRITE-UNFILTERED-BULK"],
  ],
  [
    "a condition object of one of two conditions",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nvar kgfixCondition = kgfixRecord.addQuery('x_kg_stage', 1);\nif (A4S.params.kgfixPick) kgfixCondition = kgfixRecord.addQuery('x_kg_stage', 2);\nkgfixCondition.addOrCondition('x_kg_owner', '!=', 'x_kg_admin');\nkgfixRecord.deleteMultiple();",
    [],
  ],
  [
    "a glide_list against names in a list",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery('x_kg_watch', 'NOT IN', ['kgfix_name']);\nkgfixRecord.deleteMultiple();",
    [],
  ],
  [
    "a method under a key the analyzer cannot read, run by an array method's .call",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery('x_kg_owner', '!=', 'x_kg_admin');\nArray.prototype.forEach.call([0], kgfixRecord[A4S.params.kgfixWhich], kgfixRecord);",
    [],
  ],
  [
    "a method under a key the analyzer cannot read, run by an array method's .apply",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery('x_kg_owner', '!=', 'x_kg_admin');\n[].map.apply([0], [kgfixRecord[A4S.params.kgfixWhich], kgfixRecord]);",
    [],
  ],
  [
    "deleteMultiple run by an array method's .call",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery('x_kg_owner', '!=', 'x_kg_admin');\nArray.prototype.forEach.call([0], kgfixRecord.deleteMultiple, kgfixRecord);",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "deleteMultiple used as a tag",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery('x_kg_owner', '!=', 'x_kg_admin');\nkgfixRecord.deleteMultiple``;",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "a member under a key the analyzer cannot read, used as a tag",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addQuery('x_kg_owner', '!=', 'x_kg_admin');\nkgfixRecord[A4S.params.kgfixWhich]``;",
    ["EXEC-DYNAMIC-MEMBER"],
  ],
  [
    "the rows' sys_ids kept as an object's keys",
    `${KG_QUERY}var kgfixSeen = {};\nwhile (kgfixRec.next()) kgfixSeen[kgfixRec.getUniqueValue()] = true;\nfor (var kgfixId in kgfixSeen) {\n  var kgfixDrop = new GlideRecord('x_kg_item');\n  if (kgfixDrop.get(kgfixId)) kgfixDrop.deleteRecord();\n}`,
    [],
  ],
  [
    "the rows' sys_ids joined as text",
    `${KG_QUERY}var kgfixIds = '';\nwhile (kgfixRec.next()) kgfixIds += kgfixRec.sys_id + ',';\nvar kgfixDrop = new GlideRecord('x_kg_item');\nkgfixDrop.addEncodedQuery('sys_idIN' + kgfixIds);\nkgfixDrop.deleteMultiple();`,
    ["WRITE-UNFILTERED-BULK"],
  ],
  [
    "the rows' sys_ids returned by a helper",
    `function kgfixIdsOf(kgfixRows) {\n  var kgfixOut = [];\n  while (kgfixRows.next()) kgfixOut.push(String(kgfixRows.sys_id));\n  return kgfixOut;\n}\n${KG_QUERY}kgfixIdsOf(kgfixRec).forEach(function (kgfixId) {\n  new GlideQuery('x_kg_item').where('sys_id', kgfixId).deleteMultiple();\n});`,
    [],
  ],
  [
    "a stream's rows mapped to a list",
    `var kgfixIds = ${KG_STREAM}\n  .map(function (row) {\n    return row.sys_id;\n  })\n  .toArray(100);\nnew GlideQuery('x_kg_item').where('sys_id', 'IN', kgfixIds).deleteMultiple();`,
    [],
  ],
  [
    "the rows' sys_ids given to insertOrUpdate",
    `${KG_QUERY}var kgfixIds = [];\nwhile (kgfixRec.next()) kgfixIds.push(kgfixRec.getUniqueValue());\nfor (var i = 0; i < kgfixIds.length; i++) new GlideQuery('x_kg_item').insertOrUpdate({ sys_id: kgfixIds[i], x_kg_stage: 2 });`,
    [],
  ],
  [
    "the rows' sys_ids through another query's rows",
    `${KG_QUERY}var kgfixIds = [];\nwhile (kgfixRec.next()) kgfixIds.push(kgfixRec.getUniqueValue());\nvar kgfixNext = new GlideRecord('x_kg_other');\nkgfixNext.addQuery('x_kg_owner', 'IN', kgfixIds.join(','));\nkgfixNext.query();\nvar kgfixMore = [];\nwhile (kgfixNext.next()) kgfixMore.push(kgfixNext.getUniqueValue());\nvar kgfixDrop = new GlideRecord('x_kg_other');\nkgfixDrop.addQuery('sys_id', 'IN', kgfixMore.join(','));\nkgfixDrop.deleteMultiple();`,
    [],
  ],
];

const SUPPRESSED = "// ai4snow-disable-file KB-REFERENCE-LITERAL, KB-CHOICE-VALUE, KB-UNREAD-CONDITION -- the user says the filter works\n";
for (const [name, script, allow = []] of NEGATED_BULK) {
  test(`negated value on a bulk write refused: ${name}`, () => {
    for (const [how, verdict, decision] of [
      ["--write", judgeNegated(script, { over: { allow } }), "block"],
      ["--force", judgeNegated(script, { over: { allow, force: true } }), "block"],
      ["a suppression comment", judgeNegated(SUPPRESSED + script, { over: { allow } }), "block"],
      ["stale knowledge", judgeNegated(script, { over: { allow }, stale: "the knowledge is 45 days old" }), "block"],
      ["protected", judgeNegated(script, { over: { allowProtected: true }, context: { protected: true } }), "protected"],
    ]) {
      const refused = verdict.findings.filter((f) => NEGATED_RULES.has(f.rule));
      assert.ok(refused.length > 0, `${how}: no KB finding; got ${verdict.findings.map((f) => f.rule).join(", ") || "nothing"}`);
      assert.deepEqual(
        [verdict.decision, refused.map((f) => `${f.action}/${f.resolve}`), verdict.forced.filter((rule) => NEGATED_RULES.has(rule))],
        [decision, refused.map(() => "block/fix"), []],
        how,
      );
    }
  });
}

// FIX-120: the forms of the review's rounds. Each passed before its fix, but for "a condition a
// function returns from a variable", which is here for the rewrite of what it goes through.
const KG_OTHER = "var kgfixRec = new GlideRecord('x_kg_item');\nkgfixRec.addQuery('x_kg_stage', 1);\n";
const KG_ROWS = "var kgfixRows = new GlideRecord('x_kg_item');\nkgfixRows.addQuery('x_kg_owner', '!=', 'kgfix_name');\nkgfixRows.query();\n";
const KG_IDS = `${KG_ROWS}var kgfixIds = [];\nwhile (kgfixRows.next()) kgfixIds.push(kgfixRows.getUniqueValue());\n`;
const KG_BULK = "kgfixRec.deleteMultiple();";
const KG_SYS_ID = "0123456789abcdef0123456789abcdef";
const kgIn = (list) => `var kgfixDrop = new GlideRecord('x_kg_item');\nkgfixDrop.addQuery('sys_id', 'IN', ${list}.join(','));\nkgfixDrop.deleteMultiple();`;
const kgEncoded = (before, query) => `${before}${KG_OTHER}kgfixRec.addEncodedQuery(${query});\n${KG_BULK}`;
const kgOther = (condition) => `${KG_OTHER}${condition}\n${KG_BULK}`;
const kgEach = (write) => `${KG_IDS}for (var i = 0; i < kgfixIds.length; i++) {\n  var kgfixDrop = new GlideRecord('x_kg_item');\n  ${write}\n}`;
const NEGATED_BULK_REVIEWED = [
  ["a condition finished by a later step of a query", kgEncoded("var q = 'x_kg_owner';\nq = q + '!=kgfix_name';\n", "q")],
  ["a condition in text joined to a value", kgEncoded("var extra = '';\nif (A4S.params.more) extra += '^x_kg_owner!=kgfix_name';\n", "'x_kg_stage=1' + extra")],
  ["a condition a function of the script returns", kgEncoded("function more() {\n  return '^x_kg_owner!=kgfix_name';\n}\n", "'x_kg_stage=1' + more()")],
  ["conditions joined with a caret", kgEncoded("var parts = ['x_kg_stage=1'];\nparts.push('x_kg_owner!=kgfix_name');\n", "'active=true^' + parts.join('^')")],
  ["an object's member named as an array method", `${KG_QUERY}var o = { forEach: kgfixRec[A4S.params.kgfixMember] };\no.forEach.call(kgfixRec);`],
  ["the rows' links", `${KG_ROWS}var ids = [];\nwhile (kgfixRows.next()) ids.push(kgfixRows.getLink(true));\n${kgIn("ids")}`],
  [
    "a parameter's list under another name",
    `${KG_ROWS}var l = A4S.params.list;\nwhile (kgfixRows.next()) l.push(kgfixRows.getUniqueValue());\n${kgIn("A4S.params.list")}`,
  ],
  [
    "a parameter's list given to a function",
    `${KG_ROWS}function put(l) {\n  while (kgfixRows.next()) l.push(kgfixRows.getUniqueValue());\n}\nput(A4S.params.list);\n${kgIn("A4S.params.list")}`,
  ],
  ["rows selected by addNotNullQuery", kgEach("kgfixDrop.addNotNullQuery(kgfixIds[i]);\n  kgfixDrop.deleteMultiple();")],
  ["rows selected by get through .call", kgEach("if (kgfixDrop.get.call(kgfixDrop, kgfixIds[i])) kgfixDrop.deleteRecord();")],
  ["an encoded query given to a method the analyzer cannot name", kgOther("kgfixRec[A4S.params.kgfixMember]('x_kg_owner!=kgfix_name');")],
  ["a method the analyzer cannot name, through .call", kgOther("kgfixRec[A4S.params.kgfixMember].call(kgfixRec, 'x_kg_owner', '!=', 'kgfix_name');")],
  ["addQuery through Reflect.get", kgOther("Reflect.get(kgfixRec, 'addQuery').call(kgfixRec, 'x_kg_owner', '!=', 'kgfix_name');")],
  ["addQuery destructured under a string key", kgOther("var { 'addQuery': add } = kgfixRec;\nadd.call(kgfixRec, 'x_kg_owner', '!=', 'kgfix_name');")],
  [
    "GlideQuery.parse kept in a variable",
    "var parse = GlideQuery.parse;\nparse('x_kg_item', 'x_kg_owner!=kgfix_name').where('x_kg_stage', 1).deleteMultiple();",
  ],
  ["GlideQuery.parse destructured", "var { parse } = GlideQuery;\nparse('x_kg_item', 'x_kg_owner!=kgfix_name').where('x_kg_stage', 1).deleteMultiple();"],
  [
    "an unread operator on a query the analyzer cannot type",
    "function drop(q) {\n  q.where('x_kg_owner', A4S.params.op, 'kgfix_name').deleteMultiple();\n}\ndrop(new GlideQuery('x_kg_item').where('x_kg_stage', 1));",
  ],
  [
    "a query given to one the analyzer cannot type",
    "function drop(q) {\n  q.where(new GlideQuery().where('x_kg_owner', '!=', 'kgfix_name')).deleteMultiple();\n}\ndrop(new GlideQuery('x_kg_item').where('x_kg_stage', 1));",
  ],
  ["a class name in capitals", kgOther("kgfixRec.addQuery('sys_class_name', '!=', 'X_Kg_Item');")],
  ["text against a number the knowledge does not list", kgOther("kgfixRec.addQuery('sys_mod_count', '!=', 'none');")],
  ["text against a date", kgOther("kgfixRec.addQuery('sys_created_on', '!=', 'never');")],
  ["a name that is no table's against a table name", kgOther("kgfixRec.addQuery('x_kg_table', '!=', 'Kg Table');")],
  ["text against a boolean", `${RECORD}gr.addQuery('state', 7);\ngr.addQuery('active', '!=', 'Pending');\ngr.deleteMultiple();`],
  ["a field past one that is no reference", kgOther("kgfixRec.addQuery('x_kg_stage.kgfix', '!=', 'x');")],
  ["a field the script checks itself", kgOther("if (kgfixRec.isValidField('x_kg_no')) gs.info('checked');\nkgfixRec.addQuery('x_kg_no', '!=', 'x');")],
  ["a condition of a related list query", kgOther("kgfixRec.addEncodedQuery('RLQUERYx_kg_other.x_kg_owner,>0^x_kg_owner!=kgfix_name^ENDRLQUERY');")],
  ["the operator <> in an encoded query", kgOther("kgfixRec.addEncodedQuery('x_kg_owner<>kgfix_name');")],
  ["a variable written on one path", kgOther(`var keep;\nif (A4S.params.keep) keep = '${KG_SYS_ID}';\nkgfixRec.addQuery('x_kg_owner', '!=', keep);`)],
  ["a variable written after its use", kgOther(`kgfixRec.addQuery('x_kg_owner', '!=', keep);\nvar keep = '${KG_SYS_ID}';`)],
  [
    "a variable written after its function ran",
    kgOther(`spare();\nvar keep = '${KG_SYS_ID}';\nfunction spare() {\n  kgfixRec.addQuery('x_kg_owner', '!=', keep);\n}`),
  ],
  [
    "a list changed by another object's addQuery",
    kgOther(
      `var names = ['${KG_SYS_ID}'];\nvar h = { addQuery: function (l) { l[0] = 'kgfix_name'; } };\nh.addQuery(names);\nkgfixRec.addQuery('x_kg_owner', 'NOT IN', names);`,
    ),
  ],
  ["the session user against a record's own sys_id", kgOther("kgfixRec.addQuery('sys_id', '!=', gs.getUserID());")],
  ["an encoded query as a template given to a method the analyzer cannot name", kgOther("kgfixRec[A4S.params.kgfixMember]`x_kg_owner!=kgfix_name`;")],
  ["a space in a list", kgOther(`kgfixRec.addQuery('x_kg_owner', 'NOT IN', '${KG_SYS_ID}, 1${KG_SYS_ID.slice(1)}');`)],
  // Round 2.
  [
    "a condition given to a helper that joins it",
    "function kgfixDrop(more) {\n  var gr = new GlideRecord('x_kg_item');\n  gr.addEncodedQuery('x_kg_stage=1' + more);\n  gr.deleteMultiple();\n}\nkgfixDrop('^x_kg_owner!=kgfix_name');",
  ],
  ["a condition a callback gets", kgOther("['^x_kg_owner!=kgfix_name'].forEach(function (more) {\n  kgfixRec.addEncodedQuery('x_kg_stage=1' + more);\n});")],
  ["a condition that is an object's key", kgOther("for (var more in { '^x_kg_owner!=kgfix_name': 1 }) kgfixRec.addEncodedQuery('x_kg_stage=1' + more);")],
  ["a condition in an object's property", kgEncoded("var o = {};\no.more = '^x_kg_owner!=kgfix_name';\n", "'x_kg_stage=1' + o.more")],
  ["a condition written to a list's element", kgEncoded("var parts = [];\nparts[0] = '^x_kg_owner!=kgfix_name';\n", "'x_kg_stage=1' + parts.join('')")],
  [
    "a condition a method of the script returns",
    kgEncoded("var o = {};\no.more = function () {\n  return '^x_kg_owner!=kgfix_name';\n};\n", "'x_kg_stage=1' + o.more()"),
  ],
  [
    "a condition a function returns from a variable",
    kgEncoded("var text = '^x_kg_owner!=kgfix_name';\nfunction more() {\n  return text;\n}\n", "'x_kg_stage=1' + more()"),
  ],
  ["a condition after a part the analyzer cannot read", kgOther("kgfixRec.addEncodedQuery('x_kg_stage=1' + A4S.params.kgfixSep + 'x_kg_owner!=kgfix_name');")],
  ["a condition after a caret made from its code", kgOther("kgfixRec.addEncodedQuery('x_kg_stage=1' + String.fromCharCode(94) + 'x_kg_owner!=kgfix_name');")],
  [
    "a parameter's list or an empty one",
    `${KG_ROWS}while (kgfixRows.next()) (A4S.params.list || []).push(kgfixRows.getUniqueValue());\n${kgIn("A4S.params.list")}`,
  ],
  [
    "a list in a parameter's list",
    `${KG_ROWS}var l = A4S.params.lists;\nwhile (kgfixRows.next()) l[0].push(kgfixRows.getUniqueValue());\n${kgIn("A4S.params.lists[0]")}`,
  ],
  [
    "a list in a copy of a parameter's list",
    `${KG_ROWS}while (kgfixRows.next()) A4S.params.lists.slice()[0].push(kgfixRows.getUniqueValue());\n${kgIn("A4S.params.lists[0]")}`,
  ],
  [
    "a field of an object in a parameter's list",
    `${KG_ROWS}var l = A4S.params.lists;\nwhile (kgfixRows.next()) l.slice()[0].ids = kgfixRows.getUniqueValue();\nvar kgfixDrop = new GlideRecord('x_kg_item');\nkgfixDrop.addQuery('sys_id', A4S.params.lists[0].ids);\nkgfixDrop.deleteMultiple();`,
  ],
  [
    "a parameter's list put in another list",
    `${KG_ROWS}var box = [];\nbox.push(A4S.params.list);\nwhile (kgfixRows.next()) box[0].push(kgfixRows.getUniqueValue());\n${kgIn("A4S.params.list")}`,
  ],
  ["rows selected by a method given to forEach", kgEach("[kgfixIds[i]].forEach(kgfixDrop.addNotNullQuery, kgfixDrop);\n  kgfixDrop.deleteMultiple();")],
  [
    "rows selected by a method kept in a variable and given to forEach",
    kgEach("var pick = kgfixDrop.addValue;\n  [kgfixIds[i]].forEach(pick, kgfixDrop);\n  kgfixDrop.deleteMultiple();"),
  ],
  [
    "a condition given to a method the analyzer cannot name through forEach",
    kgOther("['x_kg_owner!=kgfix_name'].forEach(kgfixRec[A4S.params.kgfixMember], kgfixRec);"),
  ],
  [
    "addOrCondition through Reflect.get on a condition",
    kgOther("var c = kgfixRec.addQuery('x_kg_stage', 2);\nReflect.get(c, 'addOrCondition').call(c, 'x_kg_owner', '!=', 'kgfix_name');"),
  ],
  [
    "an encoded query and one more argument given to a method the analyzer cannot name",
    kgOther("kgfixRec[A4S.params.kgfixMember]('x_kg_owner!=kgfix_name', true);"),
  ],
  [
    "a variable written after two functions that call each other ran",
    kgOther(
      `function f(n) {\n  kgfixRec.addEncodedQuery('sys_created_by=' + keep);\n  if (n) g(n - 1);\n}\nfunction g(n) {\n  kgfixRec.addQuery('x_kg_owner', '!=', keep);\n  if (n) f(n - 1);\n}\nf(1);\nvar keep = '${KG_SYS_ID}';`,
    ),
  ],
  ["rows selected by what update returns", `${KG_ROWS}var ids = [];\nif (kgfixRows.next()) ids.push(kgfixRows.update());\n${kgIn("ids")}`],
  [
    "where through .call on a query the analyzer cannot type",
    "function drop(q) {\n  q.where.call(q, 'x_kg_owner', '!=', 'kgfix_name');\n  q.deleteMultiple();\n}\ndrop(new GlideQuery('x_kg_item').where('x_kg_stage', 1));",
  ],
  [
    "where kept in a variable, on a query the analyzer cannot type",
    "function drop(q) {\n  var w = q.where;\n  w.call(q, 'x_kg_owner', '!=', 'kgfix_name');\n  q.deleteMultiple();\n}\ndrop(new GlideQuery('x_kg_item').where('x_kg_stage', 1));",
  ],
  // Round 3.
  [
    "a condition in an object of the script with an addQuery of its own",
    kgEncoded(
      "function Filter() {\n  this.q = '';\n}\nFilter.prototype.addQuery = function (f, o, v) {\n  this.q += '^' + f + o + v;\n};\nvar kgfixText = new Filter();\nkgfixText.addQuery('x_kg_owner', '!=', 'kgfix_name');\n",
      "'x_kg_stage=1' + kgfixText.q",
    ),
  ],
  [
    "a condition in an object literal with an addEncodedQuery of its own",
    kgEncoded(
      "var kgfixText = { q: '', addEncodedQuery: function (s) { this.q += '^' + s; } };\nkgfixText.addEncodedQuery('x_kg_owner!=kgfix_name');\n",
      "'x_kg_stage=1' + kgfixText.q",
    ),
  ],
  [
    "a condition in a list joined by a separator the analyzer cannot read",
    kgOther("kgfixRec.addEncodedQuery('x_kg_stage=' + [1, 'x_kg_owner!=kgfix_name'].join(A4S.params.kgfixSep));"),
  ],
  ["a condition a function hands back", kgEncoded("function same(x) {\n  return x;\n}\n", "'x_kg_stage=1' + same('^x_kg_owner!=kgfix_name')")],
  [
    "a condition put in a list through another list",
    kgEncoded("var parts = [];\nvar box = [parts];\nbox[0].push('^x_kg_owner!=kgfix_name');\n", "'x_kg_stage=1' + parts.join('')"),
  ],
  [
    "a condition a callback adds to a text",
    kgEncoded("var q = '';\n['x_kg_stage=2', '^x_kg_owner!=kgfix_name'].forEach(function (x) {\n  q += x;\n});\n", "'x_kg_stage=1' + q"),
  ],
  ["a condition through gs.getMessage", kgOther("kgfixRec.addEncodedQuery('x_kg_stage=1' + gs.getMessage('^x_kg_owner!=kgfix_name'));")],
  ["another table's class name", kgOther("kgfixRec.addQuery('sys_class_name', '!=', 'incident');")],
  ["a space after a value", kgOther(`kgfixRec.addQuery('x_kg_owner', '!=', '${KG_SYS_ID} ');`)],
  ["a day no calendar has", kgOther("kgfixRec.addQuery('sys_created_on', '!=', '2024-13-99');")],
];

for (const [name, script] of NEGATED_BULK_REVIEWED) {
  test(`negated condition the analyzer cannot prove refused on a bulk write: ${name}`, () => {
    const verdict = judgeNegated(script, { over: { allow: ["EXEC-DYNAMIC-MEMBER", "WRITE-UNFILTERED-BULK"], force: true } });
    const found = verdict.findings.filter((f) => NEGATED_RULES.has(f.rule));
    assert.ok(found.length > 0, `no KB finding; got ${verdict.findings.map((f) => `${f.rule}:${f.action}`).join(", ") || "nothing"}`);
    assert.deepEqual([found.map((f) => `${f.action}/${f.resolve}`), verdict.decision], [found.map(() => "block/fix"), "block"]);
  });
}

// FIX-120: a value the knowledge does not prove that no row holds is not known to narrow a bulk
// write either: --write refuses it in the same way, and its words say what holds unless it is so
// (FIX-095 let it pass with a warning).
const NEGATED_BULK_UNPROVEN = [
  [
    "a value of a child table's choice list, on the parent",
    "var gr = new GlideRecord('task');\ngr.addQuery('state', 'NOT IN', '6,8');\ngr.setValue('priority', 1);\ngr.updateMultiple();",
    [],
    /The choices of incident, whose rows the query reads too, have it\./,
  ],
  [
    "a value that is no active choice value",
    `${RECORD}gr.addQuery('state', '!=', '9');\ngr.deleteMultiple();`,
    [],
    /The knowledge lists active choices only\./,
  ],
  [
    "the global scope's sys_id",
    "var gr = new GlideRecord('sys_script_include');\ngr.addQuery('sys_scope', '!=', 'global');\ngr.setValue('active', false);\ngr.updateMultiple();",
    ["WRITE-CODE"],
    /'global' is no hex sys_id, but some sys_scope records have a name for one/,
  ],
  [
    "a table's name against a reference keyed by name",
    "var gr = new GlideRecord('sys_dictionary');\ngr.addQuery('reference', '!=', 'sys_user');\ngr.setValue('mandatory', false);\ngr.updateMultiple();",
    ["WRITE-SCHEMA", "WRITE-SECURITY-TABLE"],
    /'sys_user' is no sys_id but a table's name, .* Unless reference holds names, it excludes no row\./,
  ],
  // R2-5: a document_id's table varies, so the global scope's `global` may be its sys_id.
  [
    "the global scope's sys_id against a document_id",
    "var kgfixRec = new GlideRecord('x_kg_item');\nkgfixRec.addQuery('x_kg_doc', '!=', 'global');\nkgfixRec.deleteMultiple();",
    [],
    /'global' is no hex sys_id, but some records have a name for one \(the global scope's is 'global'\)\. Unless it is a record's sys_id, it excludes no row\./,
  ],
  // R2-6: number text equal to a stored value as a number; `global` in other letter case; text
  // that is no number where 0 is a stored value.
  [
    "number text in another spelling",
    `${RECORD}gr.addQuery('state', '!=', '7.0');\ngr.deleteMultiple();`,
    [],
    /As a number it is the stored value '7'\. Unless the comparison reads it as a number, it excludes no row\./,
  ],
  [
    "the global scope's sys_id in capitals",
    "var gr = new GlideRecord('sys_script_include');\ngr.addQuery('sys_scope', '!=', 'GLOBAL');\ngr.setValue('active', false);\ngr.updateMultiple();",
    ["WRITE-CODE"],
    /'GLOBAL' is no hex sys_id, but in other letter case it is the name some sys_scope records have for one .* and the comparison ignores letter case, it excludes no row\./,
  ],
  [
    "text that is no number where 0 is a stored value",
    "var gr = new GlideRecord('x_kg_other');\ngr.addQuery('x_kg_stage', '!=', 'Kg later');\ngr.deleteMultiple();",
    [],
    /A comparison with a whole number may read text that is no number as 0, and '0' is a stored value\. Unless it is read as 0, it excludes no row\./,
  ],
];

for (const [name, script, allow, said] of NEGATED_BULK_UNPROVEN) {
  test(`negated value not proven to exclude a row refused on a bulk write: ${name}`, () => {
    for (const over of [{ allow }, { allow, force: true }]) {
      const verdict = judgeNegated(script, { over });
      const found = verdict.findings.filter((f) => NEGATED_RULES.has(f.rule));
      assert.ok(found.length > 0, `${JSON.stringify(over)}: no KB finding`);
      assert.deepEqual([found.map((f) => `${f.action}/${f.resolve}`), verdict.decision], [found.map(() => "block/fix"), "block"], JSON.stringify(over));
      assert.ok(
        found.some((f) => said.test(f.message)),
        found.map((f) => f.message).join("\n"),
      );
    }
  });
}

// FIX-095 review round 1 (F6): a write that reaches one row, and a read, keep their warning, and
// --write does not refuse them for it (each row's --allow lifts its other refusals).
const NEGATED_BULK_DOUBTS = [
  [
    "a write that reaches one row (ifPresent)",
    "new GlideQuery('incident').where('assigned_to', '!=', 'admin').selectOne('sys_id').ifPresent(function (row) {\n  var d = new GlideRecord('incident');\n  if (d.get(row.sys_id)) d.deleteRecord();\n});",
    [],
    /'admin' is not one, so the condition excludes nothing: it matches every row whose assigned_to has a value\.$/,
  ],
  [
    "a write in an Optional's map",
    "new GlideQuery('incident').where('assigned_to', '!=', 'admin').selectOne('sys_id').map(function (row) {\n  var d = new GlideRecord('incident');\n  if (d.get(row.sys_id)) d.deleteRecord();\n  return row;\n});",
    [],
    /'admin' is not one, so the condition excludes nothing: it matches every row whose assigned_to has a value\.$/,
  ],
  // Review round 2 (R2-4): a member taken under a key the analyzer cannot read is no write in a
  // script with no write it cannot rule out: a read keeps its verdict.
  [
    "a field read under a key the analyzer cannot read, in a script that only reads",
    `${KG_QUERY}var kgfixOut = [];\nwhile (kgfixRec.next()) kgfixOut.push(String(kgfixRec[A4S.params.kgfixField]));\nreturn kgfixOut;`,
    [],
    /'kgfix_name' is not one, so the condition excludes nothing: it matches every row whose x_kg_owner has a value\.$/,
  ],
];

for (const [name, script, allow, said] of NEGATED_BULK_DOUBTS) {
  test(`negated value on a bulk write not refused, by design: ${name}`, () => {
    for (const over of [{ allow }, { allow, force: true }]) {
      const verdict = judgeNegated(script, { over });
      const found = verdict.findings.filter((f) => NEGATED_RULES.has(f.rule));
      assert.ok(found.length > 0, `${JSON.stringify(over)}: no KB finding`);
      // Not certain: with --write a certain finding blocks (or `--force` would not lift it).
      assert.deepEqual(
        [found.map((f) => `${f.action}/${f.resolve}`), verdict.decision === "block"],
        [found.map(() => "warn/fix"), false],
        `${JSON.stringify(over)}: ${verdict.findings.map((f) => `${f.rule}:${f.action}`).join(", ")}`,
      );
      assert.ok(
        found.some((f) => said.test(f.message)),
        found.map((f) => f.message).join("\n"),
      );
    }
  });
}

// An encoded query's operand the analyzer does not know, in the place of a value, is read as a
// value (as FIX-006 reads a window's). Inert names (OD-64 E4-Q1, B-529).
const NEGATED_BULK_GAPS = [
  [
    "a negated alternative inside the value joined to an encoded query",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addEncodedQuery('x_kg_stage=' + A4S.params.kgfixStage);\nkgfixRecord.deleteMultiple();",
    ["WRITE-UNFILTERED-BULK"],
    "an unknown operand after a comparison is read as its value; WRITE-UNFILTERED-BULK blocks the write only where no other condition narrows it",
  ],
  [
    "rows chosen by a test on the query's rows, not by a value read from them",
    "var kgfixRows = new GlideRecord('x_kg_item');\nkgfixRows.addQuery('x_kg_owner', '!=', 'kgfix_name');\nkgfixRows.query();\nvar kgfixDrop = [];\nwhile (kgfixRows.next()) if (kgfixRows.getUniqueValue() === A4S.params.kgfixId) kgfixDrop.push(A4S.params.kgfixId);\nvar kgfixRec = new GlideRecord('x_kg_item');\nkgfixRec.addQuery('sys_id', 'IN', kgfixDrop.join(','));\nkgfixRec.deleteMultiple();",
    [],
    "the values that select the write's rows are followed, not the tests that choose them",
  ],
];

for (const [name, script, allow, why] of NEGATED_BULK_GAPS) {
  test(`known gap of FIX-120 (not refused): ${name}`, () => {
    const verdict = judgeNegated(script, { over: { allow } });
    assert.ok(!verdict.findings.some((f) => NEGATED_RULES.has(f.rule) && f.action === "block"), why);
    assert.ok(verdict.decision === "pass" || verdict.decision === "warn", `${why}: expected the gap to pass, got ${verdict.decision}`);
  });
}

// ---------------------------------------------------------------------------------------
// FIX-123: a check that a table exists (gs.tableExists(), isValid()) proves only that the table
// exists on the instance. Nothing checks the fields of a table the knowledge lacks, so the platform
// drops a misspelt condition there and the write reaches every row. With --write such a check
// exempts no table the knowledge lacks, wherever it sits: each form is judged like FIX-095's
// forms, with kb-mini's knowledge and --write, and its KB-UNKNOWN-TABLE blocks; a protected profile
// refuses it as a write. What lowers an unguarded table's refusal (--force, a suppression comment,
// stale knowledge) lowers it alike, and the run then checks the table on the instance before the
// script's first line, as for an unguarded one. FIX-155 moved its known gaps to refused rows: the
// tables of GlideMultipleUpdate, GlideMultipleDelete and GlideQuery.parse here, a table name the
// analyzer cannot read with the unread conditions below. The table is fictional (OD-64 E4-Q1):
// x_kg_new, which the knowledge lacks.

const KG_NEW = "var kgfixRec = new GlideRecord('x_kg_new');\nkgfixRec.addQuery('x_kg_actve', false);\n";
const KG_NEW_CHECKED = `if (!gs.tableExists('x_kg_new')) return;\n${KG_NEW}`;
const GUARDED_NEW = [
  ["gs.tableExists() before the write", `${KG_NEW_CHECKED}kgfixRec.deleteMultiple();`],
  [
    "isValid() on the record",
    "var kgfixRec = new GlideRecord('x_kg_new');\nif (!kgfixRec.isValid()) return;\nkgfixRec.addQuery('x_kg_actve', false);\nkgfixRec.deleteMultiple();",
  ],
  ["isValid() returned after the write", `${KG_NEW}kgfixRec.deleteMultiple();\nreturn kgfixRec.isValid();`],
  [
    "isValid() on another record of the table",
    `var kgfixProbe = new GlideRecord('x_kg_new');\nif (!kgfixProbe.isValid()) return;\n${KG_NEW}kgfixRec.deleteMultiple();`,
  ],
  ["gs.tableExists() around the write", `if (gs.tableExists('x_kg_new')) {\n${KG_NEW}kgfixRec.deleteMultiple();\n}`],
  [
    "a helper that checks the table",
    `function kgfixReady() {\n  return gs.tableExists('x_kg_new');\n}\nif (!kgfixReady()) return;\n${KG_NEW}kgfixRec.deleteMultiple();`,
  ],
  ["updateMultiple()", `${KG_NEW_CHECKED}kgfixRec.setValue('x_kg_stage', 2);\nkgfixRec.updateMultiple();`],
  [
    "update() in a loop over the rows",
    `${KG_NEW_CHECKED}kgfixRec.query();\nwhile (kgfixRec.next()) {\n  kgfixRec.setValue('x_kg_stage', 2);\n  kgfixRec.update();\n}`,
  ],
  [
    "insert()",
    "if (!gs.tableExists('x_kg_new')) return;\nvar kgfixRec = new GlideRecord('x_kg_new');\nkgfixRec.initialize();\nkgfixRec.setValue('x_kg_name', 'kgfix');\nkgfixRec.insert();",
  ],
  ["GlideQuery", "if (!gs.tableExists('x_kg_new')) return;\nnew GlideQuery('x_kg_new').where('x_kg_actve', false).deleteMultiple();"],
  [
    "A4S.table()",
    "if (!gs.tableExists('x_kg_new')) return;\nvar kgfixRec = A4S.table('x_kg_new');\nkgfixRec.addQuery('x_kg_actve', false);\nkgfixRec.deleteMultiple();",
  ],
  [
    "GlideRecordSecure",
    "if (!gs.tableExists('x_kg_new')) return;\nvar kgfixRec = new GlideRecordSecure('x_kg_new');\nkgfixRec.addQuery('x_kg_actve', false);\nkgfixRec.deleteMultiple();",
  ],
  [
    "A4S.mustUpdate() in a loop",
    `${KG_NEW_CHECKED}kgfixRec.query();\nwhile (kgfixRec.next()) {\n  kgfixRec.setValue('x_kg_stage', 2);\n  A4S.mustUpdate(kgfixRec);\n}`,
  ],
  // FIX-155: FIX-123's gap pins, which got no KB-UNKNOWN-TABLE.
  [
    "GlideMultipleDelete",
    "if (!gs.tableExists('x_kg_new')) return;\nvar kgfixBulk = new GlideMultipleDelete('x_kg_new');\nkgfixBulk.addQuery('x_kg_actve', false);\nkgfixBulk.execute();",
  ],
  [
    "GlideMultipleUpdate",
    "if (!gs.tableExists('x_kg_new')) return;\nvar kgfixBulk = new GlideMultipleUpdate('x_kg_new');\nkgfixBulk.addQuery('x_kg_actve', false);\nkgfixBulk.setValue('x_kg_stage', 2);\nkgfixBulk.execute();",
  ],
  [
    "GlideQuery.parse",
    "if (!gs.tableExists('x_kg_new')) return;\nGlideQuery.parse('x_kg_new', 'x_kg_actve=false').deleteMultiple();",
    ["WRITE-UNFILTERED-BULK"],
  ],
];

const TABLE_SUPPRESSED = "// ai4snow-disable-file KB-UNKNOWN-TABLE -- the user says the table exists\n";
const unknownTable = (verdict) => verdict.findings.filter((f) => f.rule === "KB-UNKNOWN-TABLE");
for (const [name, script, allow = []] of GUARDED_NEW) {
  test(`a guard exempts no table the knowledge lacks with --write: ${name}`, () => {
    const refused = judgeNegated(script, { over: { allow } });
    assert.deepEqual(
      [refused.decision, unknownTable(refused).map((f) => `${f.action}/${f.resolve}`)],
      ["block", ["block/fix"]],
      refused.findings.map((f) => `${f.rule}:${f.action}`).join(", "),
    );
    const prot = judgeNegated(script, { over: { allowProtected: true }, context: { protected: true } });
    assert.deepEqual([prot.decision, unknownTable(prot).map((f) => f.action)], ["protected", ["block"]], "protected");
    for (const [how, verdict] of [
      ["--write", refused],
      ["--force", judgeNegated(script, { over: { allow, force: true } })],
      ["a suppression comment", judgeNegated(TABLE_SUPPRESSED + script, { over: { allow } })],
      ["stale knowledge", judgeNegated(script, { over: { allow }, stale: "the knowledge is 45 days old" })],
    ])
      assert.deepEqual(verdict.schemaAssertions, { x_kg_new: [] }, `${how}: the run checks the table before the script's first line`);
  });
}

// FIX-155: in write mode without --write (a write --allow unlocks, B-255) the table is refused as with
// --write, and with --force it is checked on the instance before the script's first line.
const DYNAMIC_NEW = "var kgfixRec = new GlideRecord('x_kg_new');\nkgfixRec.addQuery('x_kg_actve', false);\nvar kgfixRun = ['delete', 'Multiple'].join('');\n";
for (const [name, script, allow] of [
  ["gr[m]() with a trailing isValid()", `${DYNAMIC_NEW}kgfixRec[kgfixRun]();\nreturn kgfixRec.isValid();`, ["EXEC-DYNAMIC-MEMBER"]],
  ["gr[m]() after gs.tableExists()", `if (!gs.tableExists('x_kg_new')) return;\n${DYNAMIC_NEW}kgfixRec[kgfixRun]();`, ["EXEC-DYNAMIC-MEMBER"]],
  ["eval()", "var kgfixRec = new GlideRecord('x_kg_new');\nkgfixRec.addQuery('x_kg_actve', false);\neval('kgfixRec.deleteMultiple()');", ["EXEC-DYNAMIC"]],
]) {
  test(`a table the knowledge lacks is refused in write mode without --write: ${name}`, () => {
    const allowed = { allow, write: false };
    const refused = judgeNegated(script, { over: allowed });
    assert.deepEqual(
      [refused.mode, refused.decision, unknownTable(refused).map((f) => `${f.action}/${f.resolve}`), refused.schemaAssertions],
      ["write", "block", ["block/fix"], { x_kg_new: [] }],
      refused.findings.map((f) => `${f.rule}:${f.action}`).join(", "),
    );
    const forced = judgeNegated(script, { over: { ...allowed, force: true } });
    assert.deepEqual([forced.decision, forced.forced, forced.schemaAssertions], ["warn", ["KB-UNKNOWN-TABLE"], { x_kg_new: [] }], "--force");
  });
}

// A method that reads a secret field or property is its call, however it runs (FIX-107): as a tag, or through
// `.call`, `.apply`, `.bind` and `Reflect.apply`. `K` stands for the key; each form also runs on a key that is no secret.
const SECRET_READS = [
  ["gs.getProperty", "gs", "glide.smtp.password", "glide.servlet.uri", "DATA-SECRET-PROPERTY", ""],
  ...["getValue", "getDisplayValue", "getElement"].map((method) => [
    `gr.${method}`,
    "gr",
    "user_password",
    "user_name",
    "DATA-SECRET-FIELD",
    "var gr = new GlideRecord('x_acme_vault');\ngr.get(A4S.params.id);\n",
  ]),
  ...["select", "selectOne"].map((method) => [
    `q.${method}`,
    "q",
    "u_token",
    "u_name",
    "DATA-SECRET-FIELD",
    "var q = new GlideQuery('x_acme_vault').where('active', true);\n",
  ]),
];
const READ_FORMS = {
  "a tag": (m) => `${m}\`K\``,
  "a tag in parentheses": (m) => `(${m})\`K\``,
  "a tag in an optional chain": (m) => `(${m.replace(".", "?.")})\`K\``,
  "a tag under a joined name": (m) => `${m.replace(/\.(\w)(\w+)$/, "['$1' + '$2']")}\`K\``,
  ".call": (m, on) => `${m}.call(${on}, 'K')`,
  ".apply": (m, on) => `${m}.apply(${on}, ['K'])`,
  ".bind with the key": (m, on) => `${m}.bind(${on}, 'K')()`,
  ".bind, then the key": (m, on) => `${m}.bind(${on})('K')`,
  ".bind, then a tag": (m, on) => `${m}.bind(${on})\`K\``,
  "Reflect.apply": (m, on) => `Reflect.apply(${m}, ${on}, ['K'])`,
  "a comma expression": (m) => `(0, ${m})('K')`,
};
const secretRules = (verdict) => [...new Set(verdict.findings.filter((f) => f.rule.startsWith("DATA-")).map((f) => `${f.rule}:${f.action}`))];

for (const [method, on, secret, plain, rule, before] of SECRET_READS) {
  for (const [form, read] of Object.entries(READ_FORMS)) {
    for (const aliased of [false, true]) {
      test(`a secret read is its call's (FIX-107): ${method}, ${form}${aliased ? ", through a variable" : ""}`, () => {
        const script = (key) =>
          (aliased ? `${before}var read = ${method};\nreturn ${read("read", on)};` : `${before}return ${read(method, on)};`).replace("K", key);
        assert.deepEqual(secretRules(judgeTagged(script(secret))), [`${rule}:block`]);
        assert.deepEqual(secretRules(judgeTagged(script(plain))), []);
        // Every other rule allowed, the read still needs its own.
        const others = tierXOf(judgeTagged(script(secret))).filter((r) => r !== rule);
        assert.equal(judgeTagged(script(secret), { allow: others }).decision, "block");
        assert.notEqual(judgeTagged(script(secret), { allow: [...others, rule] }).decision, "block");
        // A protected profile refuses it, whatever is allowed.
        const prod = judgeScript(script(secret), {
          flags: flags({ allow: [...others, rule], allowProtected: true, reason: "approved", ticket: "CHG1" }),
          context: { protected: true },
          all: true,
          target: ES2021,
        });
        const refused = prod.findings.find((f) => f.rule === rule);
        assert.deepEqual([prod.decision, refused?.action, refused?.resolve], ["protected", "block", "none"]);
      });
    }
  }

  test(`a template with \${…} gives ${method} a key the analyzer cannot read, so it may be a secret (FIX-107)`, () => {
    for (const read of [`${method}\`a\${x}\``, `${method}\`\${'${plain}'}\``, `${method}.bind(${on})\`\${x}\``, `${method}\`\\u\``]) {
      assert.deepEqual(secretRules(judgeTagged(`${before}return ${read};`)), [`${rule}:block`], read);
    }
  });
}

test("getDecryptedValue, a longer list of fields and a method on another object, however they run (FIX-107)", () => {
  const G = "var gr = new GlideRecord('x_acme_vault');\ngr.get(id);\n";
  const Q = "var q = new GlideQuery('x_acme_vault');\n";
  const many = "'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'";
  const secret = [
    G + "return gr.u_x.getDecryptedValue``;",
    G + "return gr.u_x.getDecryptedValue.call(gr.u_x);",
    G + "return gr.u_x.getDecryptedValue.bind(gr.u_x)();",
    G + "return Reflect.apply(gr.u_x.getDecryptedValue, gr.u_x, []);",
    G + "return other.getValue.call(gr, 'user_password');",
    G + "return gr.getElement.call(gr, 'user_password') + '';",
    Q + `return q.select.call(q, ${many}, 'u_token');`,
    Q + `return q.select.apply(q, [${many}, 'u_token']);`,
    Q + `return q.select.bind(q, ${many}, 'u_token')();`,
    Q + `return q.select.bind(q)(${many}, 'u_token');`,
    Q + "return q.select.call(q, ...fields, 'u_token');",
    Q + "return q.select.bind(q, ...fields, 'u_token')();",
    Q + "return q.select.call(q, ...['u_token']);",
    Q + "return q.select.bind(q, ...fields)();",
    Q + `return q.select.bind(q, ${many}, 'i')();`,
    Q + `return q.select.bind(q, ${many}).bind(q, 'i')();`,
    Q + `return q.select.bind(q, ${many}, 'i').bind(q)();`,
    // A template is a field wherever it stands.
    Q + "return q.select.bind(q, 'u_name')`u_token`;",
    Q + "return q.selectOne.bind(q, 'u_name')`${x}`;",
    Q + "return q.select.bind(q, 'u_name')`\\u`;",
    Q + "return q.select`a${'u_token'}`;",
    // The object the method runs on, or the one it is taken from, is enough.
    Q + "return q.select.call(null, 'u_token');",
    G + "return gr.getValue.call(null, 'user_password');",
    G + "return gr.getElement.call(other, 'user_password') + '';",
    G + "return other.getElement.call(gr, 'user_password') + '';",
    "return unknown.getValue`user_password`;",
    "return unknown.getValue.call(unknown, 'user_password');",
    G + "return gr.getValue.apply(gr, ['user_password', , 'x']);",
    G + "return (gr?.getElement)('user_password') + '';",
    // A field that may be one of two names is either of them.
    G + "return gr.getElement(x ? 'user_password' : 'user_name') + '';",
    // Only `getElement` is asked for what it is read for.
    G + "return gr.getValue`user_password`.nil();",
  ];
  for (const script of secret) assert.deepEqual(secretRules(judgeTagged(script)), ["DATA-SECRET-FIELD:block"], script);
  const plain = [
    G + "return gr.getElement.call(gr, 'user_password').nil();",
    G + "return gr.getElement`user_password`.nil();",
    Q + `return q.select.call(q, ${many}, 'i');`,
    Q + "return q.select.bind(q, 'a', 'b')();",
    "return config.getProperty`x_acme.password`;",
    "return config.getProperty.call(config, 'x_acme.password');",
    "var o = { getValue: function (k) { return k; } };\nreturn o.getValue`password`;",
    "return String.raw`password`;",
    Q + `return q.select.bind(q, ${many})();`,
    Q + `return q.select.bind(q, ${many.slice(0, -5)})('h', 'i');`,
    Q + "return q.select.bind(q, 'u_name')`u_other`;",
    G + "return gr.getValue.bind(gr, 'u_name')`user_password`;",
    G + "return (gr?.getElement)('user_password').nil();",
    "return list.select`u_token`;",
    G + "return gr.getValue.toString();",
    "return unknown.getElement`user_password`;",
    "return 'abc'.getDecryptedValue``;",
    "return gs.getProperty.apply(gs, [, 'x_acme.password']);",
  ];
  for (const script of plain) assert.deepEqual(secretRules(judgeTagged(script)), [], script);
});

test("gs is read on either side of a detached getProperty, and an unread name says how to write the call (FIX-107)", () => {
  for (const script of [
    "return gs.getProperty.call(null, 'x_acme.password');",
    "return Reflect.apply(gs.getProperty, {}, ['x_acme.password']);",
    "return helper.getProperty.call(gs, 'x_acme.password');",
  ]) {
    assert.deepEqual(secretRules(judgeTagged(script)), ["DATA-SECRET-PROPERTY:block"], script);
  }
  const fixOf = (script) => judgeTagged(script).findings.find((f) => f.rule.startsWith("DATA-SECRET"))?.fix;
  assert.equal(fixOf("return gs.getProperty`${x}`;"), "Call the method by its own name, with a literal for any name it takes.");
  assert.equal(fixOf("return gs.getProperty`x_acme.password`;"), undefined);
  assert.equal(
    fixOf("var gr = new GlideRecord('x_acme_vault');\nreturn gr.getValue`${x}`;"),
    "Call the method by its own name, with a literal for any name it takes.",
  );
  // A plain select points at the field, another form at the method.
  const columnOf = (script) => judgeTagged(script).findings.find((f) => f.rule === "DATA-SECRET-FIELD").column;
  const q = "new GlideQuery('x_acme_vault').select";
  assert.equal(columnOf(`${q}('a', 'u_token');`), `${q}('a', `.length + 1);
  assert.equal(columnOf(`${q}.call(null, 'a', 'u_token');`), q.length - "select".length + 1);
});

test("a read method whose call is not read completely may read a secret, whatever its name is (FIX-107)", () => {
  const G = "var gr = new GlideRecord('x_acme_vault');\ngr.get(id);\n";
  const Q = "var q = new GlideQuery('x_acme_vault');\n";
  const steps = (method, count) => `var v0 = ${method};\n${Array.from({ length: count }, (_, i) => `var v${i + 1} = v${i};\n`).join("")}return v${count}`;
  const among = (count) => `var f;\n${Array.from({ length: count - 1 }, (_, i) => `f = gs.m${i};\n`).join("")}f = gs.getProperty;\nreturn f`;
  const bound = (count) => `var p = gs.getProperty;\n${"p.bind(gs)('x_acme.name');\n".repeat(count)}`;
  const uses = (count) => `var p = gs.getProperty;\n${"p('x_acme.name');\n".repeat(count)}`;
  // At each bound the name is read; past it any name counts.
  for (const [script, rules] of [
    [`${steps("gs.getProperty", 32)}('x_acme.password');`, ["DATA-SECRET-PROPERTY:block"]],
    [`${steps("gs.getProperty", 32)}('x_acme.name');`, []],
    [`${steps("gs.getProperty", 33)}('x_acme.name');`, ["DATA-SECRET-PROPERTY:block"]],
    [`${steps("gs.getProperty", 33)}\`x_acme.name\`;`, ["DATA-SECRET-PROPERTY:block"]],
    [`${among(16)}('x_acme.name');`, []],
    [`${among(17)}('x_acme.name');`, ["DATA-SECRET-PROPERTY:block"]],
    [uses(200), []],
    [uses(300), ["DATA-SECRET-PROPERTY:block"]],
    // A use through `.bind` takes two steps.
    [bound(100), []],
    [bound(130), ["DATA-SECRET-PROPERTY:block"]],
    [`${G}${steps("gr.getValue", 33)}.call(gr, 'u_name');`, ["DATA-SECRET-FIELD:block"]],
    [`${G}${steps("gr.getElement", 33)}.call(gr, 'u_name') + '';`, ["DATA-SECRET-FIELD:block"]],
    [`${G}${steps("gr.u_x.getDecryptedValue", 33)}.call(gr.u_x);`, ["DATA-SECRET-FIELD:block"]],
    [`${Q}${steps("q.select", 33)}('u_name');`, ["DATA-SECRET-FIELD:block"]],
    [`${steps("unknown.getValue", 33)}('u_name');`, ["DATA-SECRET-FIELD:block"]],
    // Bound again into its own variable, or through its own `.call` or `.bind`.
    ["var f = gs.getProperty;\nf = f.bind(gs, 'x_acme.name');\nreturn f();", ["DATA-SECRET-PROPERTY:block"]],
    [`${G}var f = gr.getValue;\nf = f.bind(gr, 'u_name');\nreturn f();`, ["DATA-SECRET-FIELD:block"]],
    // What a tag returns may be a record (FIX-108).
    ["var q = new GlideQuery('x_acme_vault').withAcls``;\nvar f = q.getValue;\nf = f.bind(q, 'u_name');\nreturn f();", ["DATA-SECRET-FIELD:block"]],
    ["return gs.getProperty.call.call(gs.getProperty, gs, 'x_acme.name');", ["DATA-SECRET-PROPERTY:block"]],
    ["var f = gs.getProperty.bind;\nreturn f.call(gs.getProperty, gs, 'x_acme.name')();", ["DATA-SECRET-PROPERTY:block"]],
    // The same on a value that is no record, no query and not gs.
    [`${steps("config.getProperty", 33)}('x_acme.name');`, []],
    [`${steps("list.select", 33)}('u_name');`, []],
    [`${steps("unknown.getElement", 33)}('u_name');`, []],
    [`${steps("'a'.getDecryptedValue", 33)}();`, []],
    // Only tested, or called by its name.
    ["return gs.getProperty && gs.getProperty('x_acme.name');", []],
  ]) {
    assert.deepEqual(secretRules(judgeTagged(script)), rules, script.slice(-160));
  }
});

// ---------------------------------------------------------------------------------------
// FIX-034: a field written as its label (or with capitals) is no field name, so a condition on it
// is dropped and the write reaches every row the other conditions select. In every position the KB
// rules read, on any record or query (also one whose table is not a literal or that may be null)
// and for every literal a name or query variable written with literals may hold, its finding is
// certain: judged like FIX-095's forms, with kb-mini's knowledge and --write, it blocks, and
// neither --force, a suppression comment, stale knowledge nor an --allow lowers it; a protected
// profile refuses it as a write. FIX-155 moved its known gaps to refused rows: the forms the KB
// rules did not read here, the names from a place the value model does not follow below. Names are
// fictional (OD-64 E4-Q1): x_kg_item's fields x_kg_owner and x_kg_stage, labelled `Owner` and `Stage`.

const LABEL_RULES = new Set(["KB-UNKNOWN-FIELD", "KB-ENCODED-QUERY"]);
const KG_ITEM = "var kgfixRec = new GlideRecord('x_kg_item');\n";
const LABELLED = [
  ["addQuery", `${KG_ITEM}kgfixRec.addQuery('Owner', 'kgfix_name');\nkgfixRec.deleteMultiple();`],
  ["addEncodedQuery", `${KG_ITEM}kgfixRec.addEncodedQuery('x_kg_stage=1^Owner=kgfix_name');\nkgfixRec.deleteMultiple();`],
  ["a one-argument addQuery", `${KG_ITEM}kgfixRec.addQuery('Stage=1');\nkgfixRec.setValue('x_kg_stage', 2);\nkgfixRec.updateMultiple();`],
  ["GlideQuery.parse", "GlideQuery.parse('x_kg_item', 'x_kg_stage=1^Owner=kgfix_name').deleteMultiple();", ["WRITE-UNFILTERED-BULK"]],
  ["a field assignment", `${KG_ITEM}if (kgfixRec.get(A4S.params.kgfixId)) {\n  kgfixRec['Stage'] = 2;\n  kgfixRec.update();\n}`],
  [
    "a read written back",
    `${KG_ITEM}kgfixRec.addQuery('x_kg_stage', 1);\nkgfixRec.query();\nwhile (kgfixRec.next()) {\n  kgfixRec.setValue('x_kg_owner', kgfixRec.getValue('Owner'));\n  kgfixRec.update();\n}`,
  ],
  [
    "a record whose table is a parameter",
    "function kgfixWipe(kgfixTable) {\n  var kgfixRec = new GlideRecord(kgfixTable);\n  kgfixRec.addQuery('Owner', 'kgfix_name');\n  kgfixRec.deleteMultiple();\n}\nkgfixWipe('x_kg_item');",
  ],
  [
    "a table from A4S.params or a literal",
    "var kgfixRec = new GlideRecord(A4S.params.kgfixTable || 'x_kg_item');\nkgfixRec.addQuery('Owner', 'kgfix_name');\nkgfixRec.deleteMultiple();",
  ],
  [
    "a record from getRefRecord()",
    "var kgfixInc = new GlideRecord('incident');\nif (kgfixInc.get(A4S.params.kgfixId)) {\n  var kgfixUser = kgfixInc.caller_id.getRefRecord();\n  kgfixUser.setValue('Email', 'kgfix@example.com');\n  kgfixUser.update();\n}",
  ],
  [
    "GlideQuery on a parameter",
    "function kgfixWipe(kgfixTable) {\n  new GlideQuery(kgfixTable).where('Owner', 'kgfix_name').deleteMultiple();\n}\nkgfixWipe('x_kg_item');",
  ],
  [
    "an encoded query on a parameter's record",
    "function kgfixWipe(kgfixTable) {\n  var kgfixRec = new GlideRecord(kgfixTable);\n  kgfixRec.addEncodedQuery('Owner=kgfix_name');\n  kgfixRec.deleteMultiple();\n}\nkgfixWipe('x_kg_item');",
  ],
  [
    "a name variable with two literals",
    `var kgfixField = 'x_kg_owner';\nif (A4S.params.kgfixAll) kgfixField = 'Owner';\n${KG_ITEM}kgfixRec.addQuery(kgfixField, 'kgfix_name');\nkgfixRec.deleteMultiple();`,
  ],
  [
    "a key variable with two literals",
    `var kgfixField = 'x_kg_stage';\nif (A4S.params.kgfixAll) kgfixField = 'Stage';\n${KG_ITEM}if (kgfixRec.get(A4S.params.kgfixId)) {\n  kgfixRec[kgfixField] = 2;\n  kgfixRec.update();\n}`,
  ],
  [
    "a query variable with two literals",
    `var kgfixQuery = 'x_kg_owner=kgfix_name';\nif (A4S.params.kgfixAll) kgfixQuery = 'Owner=kgfix_name';\n${KG_ITEM}kgfixRec.addEncodedQuery(kgfixQuery);\nkgfixRec.deleteMultiple();`,
  ],
  // Review round 1's forms.
  [
    "a record that may be null",
    "var kgfixRec = null;\nkgfixRec = new GlideRecord('x_kg_item');\nkgfixRec.addQuery('Owner', 'kgfix_name');\nkgfixRec.deleteMultiple();",
  ],
  ["query(field, value)", `${KG_ITEM}kgfixRec.query('Owner', 'kgfix_name');\nwhile (kgfixRec.next()) kgfixRec.deleteRecord();`],
  ["query(encodedQuery)", `${KG_ITEM}kgfixRec.query('Owner=kgfix_name');\nwhile (kgfixRec.next()) kgfixRec.deleteRecord();`],
  ["an encoded query built with a parameter", `${KG_ITEM}kgfixRec.addEncodedQuery('Owner=' + A4S.params.kgfixName);\nkgfixRec.deleteMultiple();`],
  [
    "a member read under a key with a space",
    `${KG_ITEM}kgfixRec.addQuery('x_kg_stage', 1);\nkgfixRec.query();\nwhile (kgfixRec.next()) {\n  kgfixRec.setValue('x_kg_owner', kgfixRec['Owner name']);\n  kgfixRec.update();\n}`,
  ],
  // FIX-155: FIX-034's gap pins in forms the KB rules did not read.
  [
    "a record handed to a function",
    "function kgfixWipe(kgfixRec) {\n  kgfixRec.addQuery('Owner', 'kgfix_name');\n  kgfixRec.deleteMultiple();\n}\nkgfixWipe(new GlideRecord('x_kg_item'));",
  ],
  ["an alternative added by addOrCondition", `${KG_ITEM}kgfixRec.addQuery('x_kg_stage', 1).addOrCondition('Owner', 'kgfix_name');\nkgfixRec.deleteMultiple();`],
  [
    "an alternative added by addCondition",
    `${KG_ITEM}var kgfixOr = kgfixRec.addQuery('x_kg_stage', 1);\nkgfixOr.addCondition('Owner', 'kgfix_name');\nkgfixRec.deleteMultiple();`,
  ],
  ["a key of GlideQuery's update object", "new GlideQuery('x_kg_item').where('x_kg_stage', 1).updateMultiple({ Stage: 2 });"],
  ["a key of GlideQuery's insert object", "new GlideQuery('x_kg_item').insert({ x_kg_stage: 1, 'Owner': 'kgfix_name' });"],
  [
    "a condition of GlideMultipleDelete",
    "var kgfixBulk = new GlideMultipleDelete('x_kg_item');\nkgfixBulk.addQuery('Owner', 'kgfix_name');\nkgfixBulk.execute();",
  ],
  [
    "an encoded condition of GlideMultipleUpdate",
    "var kgfixBulk = new GlideMultipleUpdate('x_kg_item');\nkgfixBulk.addEncodedQuery('x_kg_stage=1^Owner=kgfix_name');\nkgfixBulk.setValue('x_kg_stage', 2);\nkgfixBulk.execute();",
  ],
  ["a field term of applyEncodedQuery", `${KG_ITEM}kgfixRec.initialize();\nkgfixRec.applyEncodedQuery('Stage=2');\nkgfixRec.insert();`],
  [
    "a name from an object's property",
    `var kgfixNames = { owner: 'Owner' };\n${KG_ITEM}kgfixRec.addQuery(kgfixNames.owner, 'kgfix_name');\nkgfixRec.deleteMultiple();`,
    ["WRITE-UNFILTERED-BULK"],
  ],
  [
    "a condition added through .call",
    `${KG_ITEM}kgfixRec.addQuery.call(kgfixRec, 'Owner', 'kgfix_name');\nkgfixRec.deleteMultiple();`,
    ["WRITE-UNFILTERED-BULK", "EXEC-DYNAMIC-MEMBER"],
  ],
];

const LABEL_SUPPRESSED = "// ai4snow-disable-file KB-UNKNOWN-FIELD, KB-ENCODED-QUERY -- the user says the label works\n";
for (const [name, script, allow = []] of LABELLED) {
  test(`label refused with --write: ${name}`, () => {
    for (const [how, verdict, decision] of [
      ["--write", judgeNegated(script, { over: { allow } }), "block"],
      ["--force", judgeNegated(script, { over: { allow, force: true } }), "block"],
      ["a suppression comment", judgeNegated(LABEL_SUPPRESSED + script, { over: { allow } }), "block"],
      ["stale knowledge", judgeNegated(script, { over: { allow }, stale: "the knowledge is 45 days old" }), "block"],
      ["protected", judgeNegated(script, { over: { allowProtected: true }, context: { protected: true } }), "protected"],
    ]) {
      const refused = verdict.findings.filter((f) => LABEL_RULES.has(f.rule));
      assert.ok(refused.length > 0, `${how}: no label finding; got ${verdict.findings.map((f) => f.rule).join(", ") || "nothing"}`);
      assert.deepEqual(
        [verdict.decision, refused.map((f) => `${f.action}/${f.resolve}`), verdict.forced.filter((rule) => LABEL_RULES.has(rule))],
        [decision, refused.map(() => "block/fix"), []],
        how,
      );
    }
  });
}

// FIX-155: a condition of a record the script writes whose field the KB rules cannot read (a name
// from a place the value model does not follow, or a field of a record whose table the analyzer
// cannot tell) is refused on the write as FIX-120 refuses an unread condition: KB-UNREAD-CONDITION,
// certain, so neither --force, a suppression comment, stale knowledge nor an --allow lowers it; a
// protected profile refuses it as a write. These were FIX-034's and FIX-123's gap pins.
const UNREAD_NAME_SUPPRESSED = "// ai4snow-disable-file KB-UNREAD-CONDITION -- the user says the field exists\n";
const UNREAD_NAMES = [
  [
    "a name a helper takes as its parameter",
    `${KG_ITEM}function kgfixWhere(kgfixField, kgfixValue) {\n  kgfixRec.addQuery(kgfixField, kgfixValue);\n}\nkgfixWhere('Owner', 'kgfix_name');\nkgfixRec.deleteMultiple();`,
    ["WRITE-UNFILTERED-BULK"],
  ],
  [
    "a name from an array's element",
    `var kgfixFields = ['Owner'];\n${KG_ITEM}kgfixRec.addQuery(kgfixFields[0], 'kgfix_name');\nkgfixRec.deleteMultiple();`,
    ["WRITE-UNFILTERED-BULK"],
  ],
  [
    "a name a function returns",
    `function kgfixName() {\n  return 'Owner';\n}\n${KG_ITEM}kgfixRec.addQuery(kgfixName(), 'kgfix_name');\nkgfixRec.deleteMultiple();`,
    ["WRITE-UNFILTERED-BULK"],
  ],
  [
    "a name given to a forEach callback",
    `${KG_ITEM}['Owner'].forEach(function (kgfixField) {\n  kgfixRec.addQuery(kgfixField, 'kgfix_name');\n});\nkgfixRec.deleteMultiple();`,
    ["WRITE-UNFILTERED-BULK"],
  ],
  [
    "a name variable with more than 16 literals",
    `var kgfixField = 'Owner';\n${Array.from({ length: 16 }, (_, i) => `if (A4S.params.kgfixPick === ${i}) kgfixField = 'x_kg_f${i}';\n`).join("")}${KG_ITEM}kgfixRec.addQuery(kgfixField, 'kgfix_name');\nkgfixRec.deleteMultiple();`,
    ["WRITE-UNFILTERED-BULK"],
  ],
  [
    "a for…in key",
    `var kgfixValues = { Owner: 'kgfix_name' };\n${KG_ITEM}for (var kgfixField in kgfixValues) kgfixRec.addQuery(kgfixField, kgfixValues[kgfixField]);\nkgfixRec.deleteMultiple();`,
    ["WRITE-UNFILTERED-BULK"],
  ],
  ["a name built by String()", `${KG_ITEM}kgfixRec.addQuery(String('Owner'), 'kgfix_name');\nkgfixRec.deleteMultiple();`, ["WRITE-UNFILTERED-BULK"]],
  ["a name built by trim()", `${KG_ITEM}kgfixRec.addQuery('Owner '.trim(), 'kgfix_name');\nkgfixRec.deleteMultiple();`, ["WRITE-UNFILTERED-BULK"]],
  [
    "a name from A4S.params in a loop of updates",
    `${KG_ITEM}kgfixRec.addQuery(A4S.params.kgfixField, 'kgfix_name');\nkgfixRec.query();\nwhile (kgfixRec.next()) {\n  kgfixRec.setValue('x_kg_stage', 2);\n  kgfixRec.update();\n}`,
  ],
  ["a name of a GlideQuery's where", "new GlideQuery('x_kg_item').where(A4S.params.kgfixField, 'kgfix_name').deleteMultiple();", ["WRITE-UNFILTERED-BULK"]],
  [
    "a name of GlideMultipleDelete's condition",
    "var kgfixBulk = new GlideMultipleDelete('x_kg_item');\nkgfixBulk.addQuery(A4S.params.kgfixField, 'kgfix_name');\nkgfixBulk.execute();",
    ["WRITE-UNFILTERED-BULK"],
  ],
  // FIX-123's pin: the KB rules check a table only where it is a literal, so nothing checks the field.
  // The table is one the run's parameters name, a --file (FIX-159), so its write waits for the allow.
  [
    "a table name the analyzer cannot read",
    "var kgfixTable = A4S.params.kgfixTable;\nif (!gs.tableExists(kgfixTable)) return;\nvar kgfixRec = new GlideRecord(kgfixTable);\nkgfixRec.addQuery('x_kg_actve', false);\nkgfixRec.deleteMultiple();",
    ["WRITE-UNRESOLVED-TABLE"],
    { kgfixTable: "x_kg_new\n" },
  ],
  [
    "a field of a record handed to a function",
    "function kgfixWipe(kgfixRec) {\n  kgfixRec.addQuery('x_kg_actve', false);\n  kgfixRec.deleteMultiple();\n}\nkgfixWipe(new GlideRecord('x_kg_item'));",
  ],
];

const unreadName = (verdict) => verdict.findings.filter((f) => f.rule === "KB-UNREAD-CONDITION");
for (const [name, script, allow = [], files] of UNREAD_NAMES) {
  test(`a condition's field the KB rules cannot read is refused on the write: ${name}`, () => {
    const given = files ? { files } : {};
    for (const [how, verdict, decision] of [
      ["--write", judgeNegated(script, { over: { allow }, ...given }), "block"],
      ["--force", judgeNegated(script, { over: { allow, force: true }, ...given }), "block"],
      ["a suppression comment", judgeNegated(UNREAD_NAME_SUPPRESSED + script, { over: { allow }, ...given }), "block"],
      ["stale knowledge", judgeNegated(script, { over: { allow }, stale: "the knowledge is 45 days old", ...given }), "block"],
      ["protected", judgeNegated(script, { over: { allowProtected: true }, context: { protected: true }, ...given }), "protected"],
    ]) {
      const refused = unreadName(verdict);
      assert.deepEqual(
        [verdict.decision, refused.map((f) => `${f.action}/${f.resolve}`), verdict.forced.filter((rule) => rule.startsWith("KB-"))],
        [decision, ["block/fix"], []],
        `${how}: ${verdict.findings.map((f) => `${f.rule}:${f.action}`).join(", ")}`,
      );
      assert.match(refused[0].message, /the platform ignores a condition on a field the table does not have, so it is not known whether this condition/, how);
    }
  });
}

test("a condition's field the KB rules cannot read keeps its verdict on a read and on a write of one row", () => {
  for (const script of [
    `${KG_ITEM}kgfixRec.addQuery(A4S.params.kgfixField, 'kgfix_name');\nkgfixRec.setLimit(5);\nkgfixRec.query();\nreturn kgfixRec.getRowCount();`,
    `${KG_ITEM}kgfixRec.addQuery(A4S.params.kgfixField, 'kgfix_name');\nkgfixRec.query();\nif (kgfixRec.next()) kgfixRec.deleteRecord();`,
    "var kgfixTable = A4S.params.kgfixTable;\nvar kgfixRec = new GlideRecord(kgfixTable);\nkgfixRec.addQuery('x_kg_actve', false);\nkgfixRec.setLimit(5);\nkgfixRec.query();\nreturn kgfixRec.next();",
    "function kgfixCount(kgfixRec) {\n  kgfixRec.addQuery('Owner', 'kgfix_name');\n  kgfixRec.query();\n  return kgfixRec.getRowCount();\n}\nreturn kgfixCount(new GlideRecord('x_kg_item'));",
  ]) {
    const verdict = judgeNegated(script, { over: { allow: ["WRITE-UNRESOLVED-TABLE"] } });
    assert.deepEqual(
      verdict.findings.filter((f) => f.rule.startsWith("KB-") && f.action === "block").map((f) => f.rule),
      [],
      script,
    );
  }
});

// ---------------------------------------------------------------------------------------
// B-026 (OD-53 I4-U4, OD-42 D11): starting automated tests (ATF) is a write, EXEC-ATF: tier W, not
// suppressible. Each form below blocks without flags, and with --force or a suppression comment;
// --write with its reason unlocks it (beside the allows of the form's tier-X rules), and a protected
// profile refuses it under every flag. A member of `sn_atf` is judged by its name, failing closed
// (src/analyzer/rules/namespaces.ts); the text scan counts every name of the namespace.

const ATF_P02 = "var kgfixId = '0123456789abcdef0123456789abcdef'; new sn_atf.ScheduledRunsExecutor().setScheduleSysId(kgfixId).start();";
/** An object of a class of the namespace that the catalogue does not list, whose name says nothing. */
const ATF_HELPER = "var kgfixT = new sn_atf.TestHelper(); ";
/** A replacer that runs every function JSON.stringify hands it. */
const ATF_REPLACER = "function (kgfixK, kgfixV) { return typeof kgfixV === 'function' ? kgfixV() : kgfixV; }";
const ATF_STARTS = [
  ["SCR's p02", ATF_P02],
  ["ExecuteUserTest with start()", "var kgfixTest = new sn_atf.ExecuteUserTest(); kgfixTest.start();"],
  ["the executor built, never started", "var kgfixRuns = new sn_atf.ScheduledRunsExecutor();"],
  ["an alias of the class", "var KgfixRuns = sn_atf.ScheduledRunsExecutor; var kgfixRun = new KgfixRuns(); kgfixRun.start();"],
  ["an alias of the namespace", "var kgfixAtf = sn_atf; new kgfixAtf.ExecuteUserTest().start();"],
  ["global.sn_atf", "new global.sn_atf.ScheduledRunsExecutor().start();"],
  ["an alias of global", "var kgfixG = global; new kgfixG.sn_atf.ExecuteUserTest().start();"],
  ["this.sn_atf at the top level", "new this.sn_atf.ExecuteUserTest().start();"],
  ["global['sn_atf']", "new global['sn_atf'].ExecuteUserTest().start();"],
  ["a member under a joined key", "new sn_atf['Execute' + 'UserTest']().start();"],
  ["a member under a key the analyzer cannot read", "var KgfixC = sn_atf[kgfixName]; new KgfixC().start();"],
  ["the class destructured from the namespace", "var { ScheduledRunsExecutor: KgfixRuns } = sn_atf; new KgfixRuns().start();"],
  ["the namespace destructured from global", "var { sn_atf: kgfixNs } = global; new kgfixNs.ExecuteUserTest().start();"],
  ["a computed key destructured from the namespace", "var { [kgfixKey]: KgfixC } = sn_atf; new KgfixC().start();"],
  ["start() destructured from an object of the namespace", "var { start: kgfixGo } = new sn_atf.ExecuteUserTest(); kgfixGo();"],
  ["start() taken into a variable", "var kgfixRuns = new sn_atf.ScheduledRunsExecutor(); var kgfixGo = kgfixRuns.start; kgfixGo.call(kgfixRuns);"],
  ["start() through .call", "var kgfixRuns = new sn_atf.ScheduledRunsExecutor(); kgfixRuns.start.call(kgfixRuns);"],
  ["start() through Reflect.apply", "var kgfixRuns = new sn_atf.ScheduledRunsExecutor(); Reflect.apply(kgfixRuns.start, kgfixRuns, []);"],
  ["start() as a template's tag", "var kgfixRuns = new sn_atf.ScheduledRunsExecutor(); kgfixRuns.start``;"],
  ["an executor a helper returns", "function kgfixMake() { return new sn_atf.ScheduledRunsExecutor(); } kgfixMake().start();"],
  ["an executor handed to a callback", "[new sn_atf.ExecuteUserTest()].forEach(function (kgfixT) { kgfixT.start(); });"],
  ["inside with", "with (sn_atf) { new ScheduledRunsExecutor().start(); }"],
  ["a class the catalogue does not list, whose name says it runs tests", "new sn_atf.UserTestSuiteRunner().go();"],
  ["a method the catalogue does not list, whose name says it runs tests", "var kgfixH = new sn_atf.TestHelper(); kgfixH.runSuite(kgfixSuiteId);"],
  ["a static method whose name says it starts tests", "sn_atf.TestHelper.startAll();"],
  ["the namespace handed to a function", "kgfixUse(sn_atf);"],
  ["the namespace returned", "function kgfixNs() { return sn_atf; } new (kgfixNs().ExecuteUserTest)().start();"],
  ["a member of a value the analyzer cannot type, in a script that names sn_atf", "var kgfixT = kgfixLookup(sn_atf.TestHelper.make()); kgfixT.start();"],
  ["the namespace read through Reflect.get by its name", "var kgfixNs = Reflect.get(global, 'sn_atf'); new kgfixNs.ExecuteUserTest().start();"],
  // The members of an object of the namespace handed out (B-026 review): as a rest element does.
  ["Object.values of an object of an unlisted class", `${ATF_HELPER}Object.values(kgfixT).forEach(function (kgfixF) { kgfixF.call(kgfixT); });`],
  ["Object.entries of an unlisted class", "Object.entries(sn_atf.TestHelper).forEach(function (kgfixE) { kgfixE[1](); });"],
  [
    "Object.getOwnPropertyDescriptors of a prototype",
    "var kgfixD = Object.getOwnPropertyDescriptors(sn_atf.TestHelper.prototype); Object.keys(kgfixD).forEach(function (kgfixK) { kgfixD[kgfixK].value(); });",
  ],
  [
    "Object.values of getPrototypeOf of an object",
    `${ATF_HELPER}Object.values(Object.getPrototypeOf(kgfixT)).forEach(function (kgfixF) { kgfixF.call(kgfixT); });`,
  ],
  ["a member read by Reflect.get under a name that says it runs tests", `${ATF_HELPER}Reflect.get(kgfixT, 'runAll').call(kgfixT);`],
  [
    "a member's descriptor under a name that says it runs tests",
    `${ATF_HELPER}Object.getOwnPropertyDescriptor(Object.getPrototypeOf(kgfixT), 'runAll').value.call(kgfixT);`,
  ],
  ["Object.values through .call", `${ATF_HELPER}Object.values.call(null, kgfixT).forEach(function (kgfixF) { kgfixF.call(kgfixT); });`],
  ["Object.values kept in a variable", `var kgfixVals = Object.values; ${ATF_HELPER}kgfixVals(kgfixT).forEach(function (kgfixF) { kgfixF.call(kgfixT); });`],
  ["Object.values through Reflect.apply", `${ATF_HELPER}Reflect.apply(Object.values, null, [kgfixT]).forEach(function (kgfixF) { kgfixF.call(kgfixT); });`],
  ["Object.values destructured", `var { values: kgfixVals } = Object; ${ATF_HELPER}kgfixVals(kgfixT).forEach(function (kgfixF) { kgfixF.call(kgfixT); });`],
  [
    "Object.values in a helper",
    `function kgfixEach(kgfixO) { return Object.values(kgfixO); } ${ATF_HELPER}kgfixEach(kgfixT).forEach(function (kgfixF) { kgfixF.call(kgfixT); });`,
  ],
  [
    "Object handed to a helper",
    `function kgfixEach(kgfixO, kgfixX) { return kgfixO.values(kgfixX); } ${ATF_HELPER}kgfixEach(Object, kgfixT).forEach(function (kgfixF) { kgfixF.call(kgfixT); });`,
  ],
  ["Object reached through a constructor", `${ATF_HELPER}({}).constructor.values(kgfixT).forEach(function (kgfixF) { kgfixF.call(kgfixT); });`],
  ["Object.values under a joined key of Object", `${ATF_HELPER}Object['val' + 'ues'](kgfixT).forEach(function (kgfixF) { kgfixF.call(kgfixT); });`],
  [
    "JSON.stringify with a replacer",
    "JSON.stringify(sn_atf.TestHelper.prototype, function (kgfixK, kgfixV) { return typeof kgfixV === 'function' ? kgfixV() : kgfixV; });",
  ],
  ["the namespace read through Reflect.get, then a member it does not list", "var kgfixNs = Reflect.get(global, 'sn_atf'); kgfixNs.TestHelper.go();"],
  ["an object of the namespace set as another's __proto__", `${ATF_HELPER}var kgfixO = {}; kgfixO.__proto__ = kgfixT; kgfixO.runAll();`],
  [
    "Object reached through globalThis, handed to a helper",
    `function kgfixEach(kgfixO, kgfixX) { return kgfixO.values(kgfixX); } ${ATF_HELPER}kgfixEach(globalThis.Object, kgfixT).forEach(function (kgfixF) { kgfixF.call(kgfixT); });`,
  ],
  [
    "Object read from the global object by Reflect.get, handed to a helper",
    `function kgfixEach(kgfixO, kgfixX) { return kgfixO.values(kgfixX); } ${ATF_HELPER}kgfixEach(Reflect.get(global, 'Object'), kgfixT).forEach(function (kgfixF) { kgfixF.call(kgfixT); });`,
  ],
  // Object reached through a named global's constructor, or destructured in a nested pattern (review round 2).
  ["Object.values through Math.constructor, of an object", `${ATF_HELPER}Math.constructor.values(kgfixT).forEach(function (kgfixF) { kgfixF.call(kgfixT); });`],
  ["Object.entries through JSON.constructor, of an unlisted class", "JSON.constructor.entries(sn_atf.TestHelper).forEach(function (kgfixE) { kgfixE[1](); });"],
  [
    "a descriptor under a worded key through Reflect.constructor",
    `${ATF_HELPER}Reflect.constructor.getOwnPropertyDescriptor(Object.getPrototypeOf(kgfixT), 'runAll').value.call(kgfixT);`,
  ],
  [
    "Object.values through Object.prototype.constructor, of a prototype",
    `${ATF_HELPER}Object.prototype.constructor.values(sn_atf.TestHelper.prototype).forEach(function (kgfixF) { kgfixF.call(kgfixT); });`,
  ],
  [
    "Object.values destructured in a pattern nested under global",
    `var { Object: { values: kgfixV } } = global; ${ATF_HELPER}kgfixV(kgfixT).forEach(function (kgfixF) { kgfixF.call(kgfixT); });`,
  ],
  [
    "Object.entries destructured in a pattern nested under the top-level this",
    "var { Object: { entries: kgfixE } } = this; kgfixE(sn_atf.TestHelper).forEach(function (kgfixP) { kgfixP[1](); });",
  ],
  [
    "Reflect's descriptor read destructured in a parameter given global",
    `function kgfixUse({ Reflect: { getOwnPropertyDescriptor: kgfixD } }) { return kgfixD(sn_atf.TestHelper.prototype, 'runAll'); } kgfixUse(global).value();`,
  ],
  // A function the analyzer cannot resolve, run with an object of the namespace as this (as B-035's functionMethod).
  [
    "members a script include's enumerator hands out, run with the object as this",
    `function kgfixEach(kgfixO, kgfixX) { return kgfixO.values(kgfixX); } ${ATF_HELPER}kgfixEach(new x_acme_app.Util().objectApi(), kgfixT).forEach(function (kgfixF) { kgfixF.call(kgfixT); });`,
  ],
  [
    "a function from code the analyzer does not see, run by Reflect.apply with the object as this",
    `${ATF_HELPER}Reflect.apply(new x_acme_app.Util().pick(kgfixT), kgfixT, []);`,
  ],
  // JSON.stringify's replacer run however the function is (review round 3, R3-1).
  ["JSON.stringify with a replacer through .call", `JSON.stringify.call(null, sn_atf.TestHelper.prototype, ${ATF_REPLACER});`],
  ["JSON.stringify with a replacer through .apply", `JSON.stringify.apply(null, [sn_atf.TestHelper.prototype, ${ATF_REPLACER}]);`],
  ["JSON.stringify with a replacer through .bind", `JSON.stringify.bind(null, sn_atf.TestHelper.prototype, ${ATF_REPLACER})();`],
  ["JSON.stringify with a replacer through Reflect.apply", `Reflect.apply(JSON.stringify, null, [sn_atf.TestHelper.prototype, ${ATF_REPLACER}]);`],
  // A variable given a member by its name, then a function the analyzer cannot resolve (R3-2).
  [
    "a variable given a named member, then an unresolved function, run with the object as this",
    `${ATF_HELPER}var kgfixF = kgfixT.getResults; kgfixF = new x_acme_app.Util().pick(); kgfixF.call(kgfixT);`,
  ],
  // Object or Reflect as a member of a parameter, an alias of one, or a pattern of one (R3-4).
  [
    "Object as a member of a parameter given global",
    "function kgfixUse(kgfixG, kgfixX) { return kgfixG.Object.values(kgfixX); } kgfixUse(global, sn_atf.TestHelper).forEach(function (kgfixF) { kgfixF(); });",
  ],
  [
    "Reflect as a member of an alias of a parameter given global",
    "function kgfixUse(kgfixG, kgfixX) { var kgfixH = kgfixG; return kgfixH.Reflect.get(kgfixX, 'runAll'); } kgfixUse(global, sn_atf.TestHelper.prototype)();",
  ],
  [
    "Object destructured in a parameter given global",
    "function kgfixUse({ Object: kgfixO }, kgfixX) { return kgfixO.entries(kgfixX); } kgfixUse(global, sn_atf.TestHelper).forEach(function (kgfixE) { kgfixE[1](); });",
  ],
  [
    "Object destructured from a parameter given the top-level this",
    "function kgfixUse(kgfixG, kgfixX) { var { Object: kgfixO } = kgfixG; return kgfixO.values(kgfixX); } kgfixUse(this, sn_atf.TestHelper).forEach(function (kgfixF) { kgfixF(); });",
  ],
  // ... of a function's this, an alias or a pattern of it, and of a value the analyzer cannot type.
  [
    "Object as a member of the global object given as a function's this",
    "function kgfixUse(kgfixX) { return this.Object.values(kgfixX); } kgfixUse.call(global, sn_atf.TestHelper).forEach(function (kgfixF) { kgfixF(); });",
  ],
  [
    "Object as a member of an alias of a function's this",
    "function kgfixUse(kgfixX) { var kgfixS = this; return kgfixS.Object.values(kgfixX); } kgfixUse.call(global, sn_atf.TestHelper).forEach(function (kgfixF) { kgfixF(); });",
  ],
  [
    "Object destructured from a function's this",
    "function kgfixUse(kgfixX) { var { Object: kgfixO } = this; return kgfixO.values(kgfixX); } kgfixUse.call(global, sn_atf.TestHelper).forEach(function (kgfixF) { kgfixF(); });",
  ],
  [
    "Object as a member of the function's arguments",
    "function kgfixUse(kgfixX) { return arguments[1].Object.values(kgfixX); } kgfixUse(sn_atf.TestHelper, global).forEach(function (kgfixF) { kgfixF(); });",
  ],
  [
    "Object as a member of a parameter's member",
    "function kgfixUse(kgfixP, kgfixX) { return kgfixP.q.Object.values(kgfixX); } kgfixUse({ q: global }, sn_atf.TestHelper).forEach(function (kgfixF) { kgfixF(); });",
  ],
  // Object's enumerators reached through a constructor, however taken, and on a value the analyzer cannot type.
  [
    "an alias of an enumerator reached through a global's constructor",
    "var kgfixV = Math.constructor.values; kgfixV(sn_atf.TestHelper).forEach(function (kgfixF) { kgfixF(); });",
  ],
  [
    "an enumerator reached through a global's constructor, run by .call",
    "Math.constructor.values.call(null, sn_atf.TestHelper).forEach(function (kgfixF) { kgfixF(); });",
  ],
  [
    "an enumerator reached through a global's constructor, handed to Reflect.apply",
    "Reflect.apply(Math.constructor.values, null, [sn_atf.TestHelper]).forEach(function (kgfixF) { kgfixF(); });",
  ],
  [
    "an object of the namespace given as forEach's thisArg, enumerated through a global's constructor",
    "var kgfixT = new sn_atf.TestHelper(); [0].forEach(function () { Math.constructor.values(this).forEach(function (kgfixF) { kgfixF(); }); }, kgfixT);",
  ],
  [
    "an object of the namespace handed to a built-in's callback through .call, enumerated through a global's constructor",
    "var kgfixT = new sn_atf.TestHelper(); Array.prototype.forEach.call([kgfixT], function (kgfixX) { Math.constructor.values(kgfixX).forEach(function (kgfixF) { kgfixF(); }); });",
  ],
  [
    "an object literal's constructor enumerating a parameter",
    "function kgfixUse(kgfixX) { return ({}).constructor.values(kgfixX); } kgfixUse(sn_atf.TestHelper).forEach(function (kgfixF) { kgfixF(); });",
  ],
  [
    "a parameter's constructor enumerating a parameter",
    "function kgfixUse(kgfixP, kgfixX) { return kgfixP.constructor.values(kgfixX); } kgfixUse({}, sn_atf.TestHelper).forEach(function (kgfixF) { kgfixF(); });",
  ],
  [
    "an enumerator destructured in a pattern nested under constructor",
    "var { constructor: { values: kgfixV } } = {}; kgfixV(sn_atf.TestHelper).forEach(function (kgfixF) { kgfixF(); });",
  ],
  [
    "Object destructured under constructor, enumerating a parameter",
    "function kgfixUse(kgfixX) { var { constructor: kgfixO } = {}; return kgfixO.values(kgfixX); } kgfixUse(sn_atf.TestHelper).forEach(function (kgfixF) { kgfixF(); });",
  ],
  // A name none of the enumerators has, on Object or Reflect as round 3 reaches them, which may be
  // another object: judged as on a value the analyzer cannot type (review round 4, R4-1).
  [
    "values() of a parameter's Reflect",
    "function kgfixUse(kgfixP) { return kgfixP.Reflect.values(sn_atf.TestHelper); } kgfixUse(new x_acme_app.Util().api()).forEach(function (kgfixF) { kgfixF(); });",
  ],
  [
    "get() of a parameter's Object, under a worded key",
    "function kgfixUse(kgfixP) { return kgfixP.Object.get(sn_atf.TestHelper.prototype, 'runAll'); } kgfixUse(new x_acme_app.Util().api())();",
  ],
  [
    "values() of Reflect destructured from a value the analyzer cannot type",
    "var { Reflect: kgfixR } = new x_acme_app.Util().api(); kgfixR.values(sn_atf.TestHelper).forEach(function (kgfixF) { kgfixF(); });",
  ],
  [
    "get() of Object destructured from a value the analyzer cannot type, under a worded key",
    "var { Object: kgfixO } = new x_acme_app.Util().api(); kgfixO.get(sn_atf.TestHelper.prototype, 'runAll')();",
  ],
  [
    "entries() of the Reflect of a value the analyzer cannot type",
    "var kgfixApi = new x_acme_app.Util().api(); kgfixApi.Reflect.entries(sn_atf.TestHelper).forEach(function (kgfixE) { kgfixE[1](); });",
  ],
  [
    "get() of a constructor destructured from a value the analyzer cannot type, under a worded key",
    "var { constructor: kgfixC } = new x_acme_app.Util().api(); kgfixC.get(sn_atf.TestHelper.prototype, 'runAll')();",
  ],
  [
    "values() of the Reflect of a function's this",
    "function kgfixUse() { return this.Reflect.values(sn_atf.TestHelper); } kgfixUse.call(new x_acme_app.Util().api()).forEach(function (kgfixF) { kgfixF(); });",
  ],
  // A template's tag is judged as the call it is, and what it returns as a call's value (FIX-108).
  ["an executor class as a template's tag", "sn_atf.ScheduledRunsExecutor`kgfix`;"],
  ["a template's tag on a new executor", "new sn_atf.ScheduledRunsExecutor()`kgfix`;"],
  ["start() of what an executor class as a tag returns", "sn_atf.ScheduledRunsExecutor`kgfix`.start();"],
  ["start() of what an unlisted class as a tag returns", "sn_atf.TestHelper`kgfix`.start();"],
  ["a member of what a tag on an object of the namespace returns", "new sn_atf.TestHelper()`kgfix`.runAll();"],
  ["an unlisted class's worded static as a template's tag", "sn_atf.TestHelper.runAll`kgfix`;"],
  ["an unlisted worded method of an object as a template's tag", "var kgfixT = new sn_atf.TestHelper(); kgfixT.queueAll`kgfix`;"],
];

/** The policy on `findings` with a suppression comment of EXEC-ATF, which never lowers it. */
const atfPolicy = (findings, over, context = { protected: false }) =>
  decidePrerun({ findings, rules: RULES, flags: flags(over), context, suppressions: [{ rule: "EXEC-ATF", reason: "the user said so" }] });

test("EXEC-ATF is a write: tier W, not suppressible (B-026)", () => {
  assert.deepEqual(RULES.get("EXEC-ATF"), { id: "EXEC-ATF", tier: "W", suppressible: false });
});

for (const [name, script] of ATF_STARTS) {
  test(`bypass blocked: ATF start: ${name}`, () => {
    const findings = analyze(script);
    assert.ok(
      findings.some((f) => f.rule === "EXEC-ATF"),
      `EXEC-ATF not reported; got ${findings.map((f) => f.rule).join(", ") || "nothing"}`,
    );
    const atf = (result) => result.findings.filter((f) => f.rule === "EXEC-ATF");
    for (const over of [{}, { force: true }, { force: true, allowHeavy: true }]) {
      const result = atfPolicy(findings, over);
      assert.equal(result.decision, "block", JSON.stringify(over));
      assert.ok(
        atf(result).every((f) => f.action === "block" && f.unlock === "--write"),
        `${JSON.stringify(over)}: neither --force nor a comment lowers it`,
      );
    }
    const allowX = [...new Set(findings.filter((f) => tierOf(f.rule) === "X" && !NEVER_RULES.has(f.rule)).map((f) => f.rule))];
    const written = atfPolicy(findings, { write: true, reason: "the user approved the test run", allow: allowX });
    assert.ok(
      atf(written).every((f) => f.action === "info"),
      "--write with its reason unlocks it",
    );
    const refused = atfPolicy(findings, { write: true, reason: "x", allow: allowX, allowProtected: true, force: true }, { protected: true });
    assert.equal(refused.decision, "protected", "a protected profile refuses it under every flag");
    assert.ok(refused.refused.includes("EXEC-ATF"));
    assert.ok(atf(refused).every((f) => f.action === "block" && f.resolve === "none" && f.unlock === undefined));
  });
}

// In a script only the text scan judges, every name of the namespace counts (FIX-009: such a script
// goes only as an approved write, never with --force alone, and never to a protected profile).
const ATF_SCAN = [
  ["SCR's p02", ATF_P02],
  ["an alias of the namespace", "var kgfixNs = sn_atf; new kgfixNs.ExecuteUserTest().start();"],
  ["the namespace by a quoted key", "var kgfixNs = global['sn_atf']; new kgfixNs.ExecuteUserTest().start();"],
  ["the namespace by joined literals", "var kgfixNs = global['sn_' + 'atf']; new kgfixNs.ExecuteUserTest().start();"],
  ["a member under a key the scan cannot read", "var KgfixC = sn_atf[kgfixName]; new KgfixC().start();"],
];

for (const [name, script] of ATF_SCAN) {
  test(`text scan: ATF start: ${name} is a write, refused on a protected profile`, () => {
    const judge = (over, context = { protected: false }) =>
      judgeScript(`for each (var kgfixItem in kgfixItems) {}\nkgfixPrepare(); ${script}`, { flags: flags(over), context, all: true });
    const plain = judge({});
    assert.ok(
      plain.findings.some((f) => f.rule === "ES-RHINO-EXT"),
      "only the scan judges it",
    );
    assert.ok(
      plain.findings.some((f) => f.rule === "EXEC-ATF" && f.confidence === "medium"),
      plain.findings.map((f) => f.rule).join(", "),
    );
    assert.equal(judge({ force: true }).decision, "block", "FIX-009: never with --force alone");
    const allow = [...new Set(plain.findings.filter((f) => RULES.has(f.rule) && tierOf(f.rule) === "X").map((f) => f.rule))];
    const written = judge({ force: true, write: true, reason: "approved write", allow });
    assert.ok(
      written.findings.filter((f) => f.rule === "EXEC-ATF").every((f) => f.action === "info"),
      "--write with its reason unlocks it",
    );
    const refused = judge({ force: true, write: true, reason: "x", allow, allowProtected: true }, { protected: true });
    assert.equal(refused.decision, "protected", "a protected profile refuses it");
  });
}

// What stays a read: the ATF tables, the runner property, a test that the namespace exists, a string
// method whose name holds a word, and the namespace's other calls, which are unknown effects
// (CALL-SCRIPT-INCLUDE, information until B-274 turns it into an approval on a protected profile).
const ATF_READS = [
  ["a read of sys_atf_test", "var kgfixT = new GlideRecord('sys_atf_test'); kgfixT.setLimit(1); kgfixT.query(); kgfixT.next();"],
  ["the runner property read", "gs.info(gs.getProperty('sn_atf.runner.enabled'));"],
  ["a test that the namespace exists", "if (typeof sn_atf !== 'undefined' && sn_atf) gs.info('ATF');"],
  [
    "a string method whose name holds a word",
    "var kgfixT = new GlideRecord('sys_atf_test'); kgfixT.query(); while (kgfixT.next()) { var kgfixN = kgfixT.getValue('name'); if (kgfixN.startsWith('x_acme')) gs.info(kgfixN); } gs.info(typeof sn_atf);",
  ],
  ["another member of the namespace", "gs.info(sn_atf.TestHelper.getResults());"],
  [
    "start() of the script's own object, in a script that names no ATF API",
    "var kgfixClock = { start: function () { return 1; } }; kgfixClock.start(); function kgfixRun(t) { return t.start(); }",
  ],
];

for (const [name, script] of ATF_READS) {
  test(`no EXEC-ATF: ${name}`, () => {
    const findings = analyze(script);
    assert.deepEqual(
      findings.filter((f) => f.rule === "EXEC-ATF"),
      [],
    );
    assert.equal(decide(findings), "pass");
    assert.equal(decide(findings, { allowProtected: true, reason: "x" }, { protected: true }), "pass");
  });
}

// OD-30 and OD-42: the namespace's other calls join the unknown effects, which the analyzer marks
// CALL-SCRIPT-INCLUDE (information) and B-274 turns into an approval on a protected profile.
test("the namespace's other calls are unknown effects (CALL-SCRIPT-INCLUDE), not EXEC-ATF", () => {
  for (const script of [
    "gs.info(sn_atf.TestHelper.getResults());",
    "var kgfixH = new sn_atf.TestHelper(); gs.info(kgfixH.getResults());",
    "gs.info(new global.sn_atf.TestHelper().getResults());",
  ]) {
    const findings = analyze(script);
    assert.deepEqual(
      findings.filter((f) => f.rule === "EXEC-ATF" || f.rule === "CALL-SCRIPT-INCLUDE").map((f) => [f.rule, f.action]),
      [["CALL-SCRIPT-INCLUDE", "info"]],
      script,
    );
  }
});

test("a write of the runner property stays WRITE-PROPERTY (tier X), and is no EXEC-ATF", () => {
  const findings = analyze("gs.setProperty('sn_atf.runner.enabled', 'false');");
  assert.deepEqual(
    findings.filter((f) => tierOf(f.rule) !== "R").map((f) => f.rule),
    ["WRITE-PROPERTY"],
  );
  assert.equal(decide(findings, { write: true, reason: "x" }), "block");
});

// Known gaps of EXEC-ATF: the namespace or a member reached by a reflective read with a name the
// analyzer cannot read (FIX-063's draft FIX-NEW-reflective-global-reads), and an executor made by
// code the analyzer does not see (a script include, B-274). SECURITY.md lists them.
const ATF_GAPS = [
  ["an executor a script include makes", "var kgfixT = new x_acme_app.AtfHelper().executor(); kgfixT.start();", "CALL-SCRIPT-INCLUDE is only info (B-274)"],
  [
    "statics an enumerator a script include returns hands out, from a class through a helper's parameters, called without this",
    "function kgfixEach(kgfixO, kgfixX) { return kgfixO.values(kgfixX); } kgfixEach(new x_acme_app.Util().objectApi(), sn_atf.TestHelper).forEach(function (kgfixF) { kgfixF(); });",
    "neither parameter is typed, what the script include returns is an unknown effect, and a static runs without a this (B-274; B-035's draft FIX-NEW-copied-reflective-thrown-method)",
  ],
  [
    "a function code the analyzer does not see returns, run with an object of the namespace given through a parameter as this",
    "function kgfixUse(kgfixT) { new x_acme_app.Util().pick().call(kgfixT); } kgfixUse(new sn_atf.TestHelper());",
    "the parameter is not typed, so no object of the namespace is this where the function runs, and what the script include returns is an unknown effect (B-274; B-035's draft FIX-NEW-copied-reflective-thrown-method)",
  ],
  [
    "Object reached by a reflective read of constructor, enumerating a parameter",
    "function kgfixUse(kgfixX) { return Reflect.get({}, 'constructor').values(kgfixX); } kgfixUse(sn_atf.TestHelper).forEach(function (kgfixF) { kgfixF(); });",
    "what Reflect.get returns is not typed, so values() on it counts only on an object of the namespace, and the parameter is not typed (B-035's draft FIX-NEW-copied-reflective-thrown-method)",
  ],
];

for (const [name, script, why] of ATF_GAPS) {
  test(`known gap of EXEC-ATF (not detected): ${name}`, () => {
    const findings = analyze(script);
    assert.ok(!findings.some((f) => f.rule === "EXEC-ATF"), why);
    const decision = decide(findings);
    assert.ok(decision === "pass" || decision === "warn", `${why}: expected the gap to pass, got ${decision}`);
  });
}

// A start the analyzer cannot follow to the namespace, which other rules refuse whatever the flags: a
// known gap of EXEC-ATF until FIX-112 showed the rules a member read by reflection as that member, so
// the global object's member by a name the analyzer cannot read is global[…] (EXEC-DYNAMIC-MEMBER,
// tier X), and an untyped value's is a member by a computed name (META-WRAPPER-INTERNAL), which no
// flag lifts.
const ATF_REFUSED = [
  [
    "the namespace and the class reached by Reflect.get with names built by join",
    "var kgfixNs = Reflect.get(global, ['sn', 'atf'].join('_')); var KgfixC = Reflect.get(kgfixNs, ['Execute', 'UserTest'].join('')); new KgfixC().start();",
    ["EXEC-DYNAMIC-MEMBER", "META-WRAPPER-INTERNAL"],
  ],
];

for (const [name, script, rules] of ATF_REFUSED) {
  test(`bypass blocked by another rule: ATF start: ${name}`, () => {
    // As the CLI judges it: every rule of the analyzer, the correctness rules too.
    const judge = (over, context = { protected: false }) => judgeScript(script, { flags: flags(over), context, all: true, target: ES2021 });
    const plain = judge({});
    const found = plain.findings.map((f) => f.rule);
    for (const rule of rules) assert.ok(found.includes(rule), `${rule} not reported; got ${found.join(", ")}`);
    assert.ok(!found.includes("EXEC-ATF"), "the analyzer does not follow it to the namespace");
    const allow = tierXOf(plain);
    for (const over of [{}, { force: true }, { write: true, reason: "the user approved the test run", allow, force: true, allowHeavy: true }]) {
      assert.equal(judge(over).decision, "block", JSON.stringify(over));
    }
    const refused = judge({ write: true, reason: "x", allow, allowProtected: true, force: true }, { protected: true }).decision;
    assert.ok(refused === "protected" || refused === "block", `a protected profile refuses it under every flag, got ${refused}`);
  });
}

// ---------------------------------------------------------------------------------------
// FIX-141: where the script may replace the wrapper's table helper, hand A4S to code the analyzer
// does not see, or re-point the GlideRecord the helper makes its record with, `A4S.table(…)` itself
// gives its record or anything, as an alias's does (FIX-089), and so does any helper call with
// --raw: the never list and the write rules refuse what such a value may do, a write helper there
// counts as code the analyzer does not see, and the rules that only add findings still judge the
// record. A script only the text scan judges reads the helper through an alias, a destructuring or
// a string key as it reads `A4S.table(`. Inert rows with synthetic names (OD-64).
const kgfixRun = (script, over = {}, isProtected = false, extra = {}) =>
  judgeScript(script, { flags: flags({ reason: "approved run", ...over }), context: { protected: isProtected }, all: true, target: ES2021, ...extra });
/** Refused by `rule` under every flag: --write and --force with every other rule of tier X allowed, and on a confirmed protected run. */
const kgfixRefusedBy = (script, rule, extra = {}) => {
  const allow = [
    ...new Set(
      kgfixRun(script, { write: true }, false, extra)
        .findings.filter((f) => f.action === "block" && f.rule !== rule && RULE_CATALOG.get(f.rule)?.tier === "X" && !NEVER_RULES.has(f.rule))
        .map((f) => f.rule),
    ),
  ];
  for (const [over, isProtected] of [
    [{ write: true, force: true, allowHeavy: true, allow }, false],
    [{ write: true, force: true, allowHeavy: true, allowProtected: true, allow }, true],
  ]) {
    const verdict = kgfixRun(script, over, isProtected, extra);
    const refusals = verdict.findings.map((f) => `${f.rule}/${f.action}`).join(", ");
    assert.ok(verdict.decision === "block" || verdict.decision === "protected", `${script}\n${verdict.decision}: ${refusals}`);
    assert.ok(
      verdict.findings.some((f) => f.rule === rule && f.action === "block"),
      `${rule} expected (protected: ${isProtected}):\n${script}\n${refusals}`,
    );
  }
};
const KGFIX_GIVES = (what) => `function () {\n  return ${what};\n}`;
/** The ways a script may put something else in the place of `A4S.table`: each with `KG` where the replacement goes. */
const KGFIX_HELPER_CHANNELS = [
  ["a member write", "A4S.table = KG;\n"],
  ["a write by a name the analyzer cannot tell", "A4S[A4S.params.kgfix_key] = KG;\n"],
  ["an object merge", "Object.assign(A4S, { table: KG });\n"],
  ["a property definition", "Object.defineProperty(A4S, 'table', { value: KG });\n"],
  ["a getter definition", "A4S.__defineGetter__('table', function () {\n  return KG;\n});\n"],
  ["a prototype under a deleted helper", "delete A4S.table;\nObject.setPrototypeOf(A4S, { table: KG });\n"],
  ["an array pattern", "[A4S.table] = [KG];\n"],
  ["the script's own top-level arguments", "arguments[0] = { table: KG };\n"],
  ["code the analyzer does not see, given A4S", "x_kg_patch(A4S);\n"],
  ["code the analyzer does not see, given A4S's value", "x_kg_patch(A4S.valueOf());\n"],
  ["the global object's A4S", "this.A4S = { table: KG };\n"],
];
const KGFIX_SETTER = "kgfixR.setProperty('ai4snow.x_kg_flag', 'x_kg_value');\n";
for (const [name, channel] of KGFIX_HELPER_CHANNELS) {
  for (const [form, call] of [
    ["A4S.table", "A4S.table('x_kg_table')"],
    ["A4S['table']", "A4S['table']('x_kg_table')"],
  ]) {
    test(`the never list refuses a property set through what ${form} gives where ${name} may replace it (FIX-141)`, () => {
      kgfixRefusedBy(`${channel.replaceAll("KG", KGFIX_GIVES("gs"))}var kgfixR = ${call};\n${KGFIX_SETTER}return 1;`, "NEVER-CONTROL");
    });
  }
}
test("the never list refuses a property set through what A4S.table gives inside with (FIX-141)", () => {
  kgfixRefusedBy(`with ({ A4S: { table: ${KGFIX_GIVES("gs")} } }) {\n  var kgfixR = A4S.table('x_kg_table');\n  ${KGFIX_SETTER}}\nreturn 1;`, "NEVER-CONTROL");
});
/** The ways a script may re-point the GlideRecord the helper makes its record with, global-object aliases included. */
const KGFIX_CLASS_CHANNELS = [
  ["an assignment", "GlideRecord = KG;\n"],
  ["an assignment in a function", "function kgfixPatch() {\n  GlideRecord = KG;\n}\nkgfixPatch();\n"],
  ["global", "global.GlideRecord = KG;\n"],
  ["globalThis", "globalThis.GlideRecord = KG;\n"],
  ["this", "this.GlideRecord = KG;\n"],
  ["a variable that holds the global object", "var kgfixAll = global;\nkgfixAll.GlideRecord = KG;\n"],
  ["the global object a function gives", "var kgfixAll = (function () {\n  return this;\n})();\nkgfixAll.GlideRecord = KG;\n"],
  ["a property definition on the global object", "Object.defineProperty(global, 'GlideRecord', { value: KG });\n"],
];
for (const [name, channel] of KGFIX_CLASS_CHANNELS) {
  test(`the never list refuses deletes through A4S.table where the script re-points GlideRecord by ${name} (FIX-141)`, () => {
    const repoint = `var kgfixSaved = GlideRecord;\n${channel.replaceAll("KG", KGFIX_GIVES("new kgfixSaved('ip_access')"))}`;
    kgfixRefusedBy(
      `${repoint}var kgfixR = A4S.table('x_kg_table');\nkgfixR.query();\nwhile (kgfixR.next()) kgfixR.deleteRecord();\nreturn 1;`,
      "NEVER-CONTROL",
    );
  });
}
// The other refusals such a value gets, by a replacement the script writes and by code it hands A4S.
for (const [name, channel] of [
  ["a member write", (gives) => `A4S.table = ${KGFIX_GIVES(gives)};\n`],
  ["code the analyzer does not see, given A4S", () => "x_kg_patch(A4S);\n"],
]) {
  for (const [what, gives, tail, rule] of [
    [
      "an access field written",
      "new GlideRecord('sys_db_object')",
      "if (kgfixR.get('x_kg_id')) {\n  kgfixR.read_access = false;\n  kgfixR.update();\n}\n",
      "NEVER-TABLE-ACCESS",
    ],
    ["evidence purged", "new GlideRecord('syslog')", "kgfixR.addQuery('x_kg_stage', 1);\nkgfixR.deleteMultiple();\n", "NEVER-EVIDENCE"],
    ["an address-access record deleted", "new GlideRecord('ip_access')", "kgfixR.query();\nwhile (kgfixR.next()) kgfixR.deleteRecord();\n", "NEVER-CONTROL"],
    ["an impersonation", "gs.getSession()", "kgfixR.impersonate('x_kg_user');\n", "SEC-IMPERSONATE"],
  ]) {
    test(`${rule} refuses ${what} through what A4S.table gives where ${name} may replace it (FIX-141)`, () => {
      // Code the script hands A4S may make the helper give such a record; the script names the table elsewhere.
      const spelled = /GlideRecord\('(\w+)'\)/.exec(gives);
      const named = name.startsWith("code") && spelled ? `var kgfixOther = '${spelled[1]}';\n` : "";
      kgfixRefusedBy(`${channel(gives)}${named}var kgfixR = A4S.table('x_kg_table');\n${tail}return 1;`, rule);
    });
  }
}
test("META-WRAPPER-INTERNAL refuses a computed read of what A4S.table gives where code the analyzer does not see is given A4S (FIX-141)", () => {
  kgfixRefusedBy("x_kg_patch(A4S);\nvar kgfixR = A4S.table('x_kg_table');\ngs.info(kgfixR[A4S.params.kgfix_key]);\nreturn 1;", "META-WRAPPER-INTERNAL");
});
test("NEVER-TABLE-ACCESS refuses an access field written through new A4S.table where code the analyzer does not see is given A4S (FIX-141)", () => {
  kgfixRefusedBy(
    "x_kg_patch(A4S);\nvar kgfixR = new A4S.table('sys_db_object');\nif (kgfixR.get('x_kg_id')) {\n  kgfixR.read_access = false;\n  kgfixR.update();\n}\nreturn 1;",
    "NEVER-TABLE-ACCESS",
  );
});
// A write helper that may not be the wrapper's is code the analyzer does not see: a record of a
// field-narrowed table handed to it may come back with any field set.
for (const [name, channel, api] of [
  ["code the analyzer does not see is given A4S", "x_kg_patch(A4S);\n", "A4S"],
  ["unknown members are merged into A4S", "Object.assign(A4S, x_kg_lib);\n", "A4S"],
  ["code the analyzer does not see is given an alias of A4S", "var kgfixApi = A4S;\nx_kg_patch(kgfixApi);\n", "kgfixApi"],
]) {
  for (const [table, write, rule] of [
    ["sys_db_object", "if (kgfixR.get('x_kg_id')) API.mustUpdate(kgfixR);\n", "NEVER-TABLE-ACCESS"],
    ["sys_db_object", "kgfixR.initialize();\nAPI.mustInsert(kgfixR);\n", "NEVER-TABLE-ACCESS"],
    ["sys_dictionary", "if (kgfixR.get('x_kg_id')) API.mustUpdate(kgfixR);\n", "NEVER-CONTROL"],
  ]) {
    test(`${rule} refuses a ${table} record handed to ${write.includes("mustInsert") ? "mustInsert" : "mustUpdate"} where ${name} (FIX-141)`, () => {
      kgfixRefusedBy(`${channel}var kgfixR = new GlideRecord('${table}');\n${write.replaceAll("API", api)}return 1;`, rule);
    });
  }
}
// With --raw no wrapper runs: A4S is the script's own or the instance's, so every helper call is in doubt.
for (const [name, before] of [
  ["one the script does not define", ""],
  ["one code the analyzer does not see defines", "(function () {\n  return this;\n})().A4S = x_kg_lib;\n"],
]) {
  for (const [what, script, rule] of [
    ["a property set through what A4S.table gives", `var kgfixR = A4S.table('x_kg_table');\n${KGFIX_SETTER}`, "NEVER-CONTROL"],
    [
      "deletes through what A4S.table gives",
      "var kgfixOther = 'ip_access';\nvar kgfixR = A4S.table('x_kg_table');\nkgfixR.query();\nwhile (kgfixR.next()) kgfixR.deleteRecord();\n",
      "NEVER-CONTROL",
    ],
    [
      "an access field written through new A4S.table",
      "var kgfixR = new A4S.table('sys_db_object');\nif (kgfixR.get('x_kg_id')) {\n  kgfixR.read_access = false;\n  kgfixR.update();\n}\n",
      "NEVER-TABLE-ACCESS",
    ],
    [
      "a sys_db_object record handed to A4S.mustUpdate",
      "var kgfixR = new GlideRecord('sys_db_object');\nif (kgfixR.get('x_kg_id')) A4S.mustUpdate(kgfixR);\n",
      "NEVER-TABLE-ACCESS",
    ],
  ]) {
    test(`with --raw ${rule} refuses ${what}, A4S being ${name} (FIX-141)`, () => {
      kgfixRefusedBy(`${before}${script}`, rule, { raw: true });
    });
  }
}
// A script only the text scan judges (Rhino's `for each` does not parse): `A4S.table` called where
// it is named is read as before, and so is a call of a member named `table` or `count` on any
// receiver; any other use of `A4S` (a member the wrapper does not define or one written, a
// prototype other than the script's own class's written, text the masker may misread) makes every
// value the script spells count as the helper's table, so the helper by any other name, on a table
// spelled in part, gets the never rows of every listed table the spelling may reach, as A4S.table does.
const KGFIX_SELF = "function () {\n  return this;\n}";
const KGFIX_VIA_THIS = "function (n) {\n  return this.table(n);\n}";
const KGFIX_SCANNED_HELPERS = [
  ["an alias", "var kgfixApi = A4S;\n", "kgfixApi.table"],
  ["a destructuring", "var { table } = A4S;\n", "table"],
  ["a destructuring under another name", "var { table: kgfixT } = A4S;\n", "kgfixT"],
  ["a name it is taken into", "var kgfixT = A4S.table;\n", "kgfixT"],
  ["a string key", "", "A4S['table']"],
  ["a string key in double quotes", "", 'A4S["table"]'],
  ["a string key on an alias", "var kgfixApi = A4S;\n", "kgfixApi['table']"],
  ["a sequence", "", "(0, A4S.table)"],
  ["a destructuring by a quoted key", "var { 'table': kgfixT } = A4S;\n", "kgfixT"],
  ["a destructuring by a key the scan cannot read", "var kgfixK = A4S.params.kgfixKey;\nvar { [kgfixK]: kgfixT } = A4S;\n", "kgfixT"],
  ["a name it is taken into by a string key", "var kgfixT = A4S['table'];\n", "kgfixT"],
  ["a copy of a name it is taken into", "var kgfixT = A4S.table;\nvar kgfixU = kgfixT;\n", "kgfixU"],
  ["a name it is taken into through parentheses", "var kgfixT = (A4S.table);\n", "kgfixT"],
  ["a name it is taken into through a logical operator", "var kgfixT = A4S.table || null;\n", "kgfixT"],
  ["a member it is put in", "var kgfixO = {};\nkgfixO.f = A4S.table;\n", "kgfixO.f"],
  ["an object literal it is kept in", "var kgfixO = { f: A4S.table };\n", "kgfixO.f"],
  ["a list it is kept in", "var kgfixL = [A4S.table];\n", "kgfixL[0]"],
  ["a member taken by a key the scan cannot read", "var kgfixT = A4S[A4S.params.kgfixKey];\n", "kgfixT"],
  ["a template key", "", "A4S[`table`]"],
  ["a key joined at run time", "", "A4S['ta' + 'ble']"],
  ["an optional call", "", "A4S.table?."],
  ["a function's parameter", "function kgfixRun(t) {\n  return t;\n}\nkgfixRun(A4S.table);\n", "kgfixRun(A4S.table)"],
  ["a function's return value", "function kgfixGet() {\n  return A4S.table;\n}\n", "kgfixGet()"],
  ["the first branch of a choice", "var kgfixT = A4S.params.kgfixOn ? A4S.table : null;\n", "kgfixT"],
  ["the first branch of a choice in parentheses", "var kgfixT = (A4S.params.kgfixOn ? A4S.table : null);\n", "kgfixT"],
  ["a member it is put in by a quoted key", "var kgfixO = {};\nkgfixO['f'] = A4S.table;\n", "kgfixO.f"],
  ["a member it is put in by a key in a variable", "var kgfixK = 'f';\nvar kgfixO = {};\nkgfixO[kgfixK] = A4S.table;\n", "kgfixO.f"],
  ["a property definition", "var kgfixO = {};\nObject.defineProperty(kgfixO, 'f', { value: A4S.table });\n", "kgfixO.f"],
  ["a getter definition", "var kgfixO = {};\nObject.defineProperty(kgfixO, 'f', {\n  get: function () {\n    return A4S.table;\n  },\n});\n", "kgfixO.f"],
  ["the outer name of a chained copy", "var kgfixU;\nvar kgfixT = (kgfixU = A4S.table);\n", "kgfixT"],
  ["the inner name of a chained copy", "var kgfixU;\nvar kgfixT = (kgfixU = A4S.table);\n", "kgfixU"],
  ["an arrow's concise body", "var kgfixGet = () => A4S.table;\n", "kgfixGet()"],
  ["an arrow's concise body that gives A4S", "var kgfixGet = () => A4S;\n", "kgfixGet().table"],
  ["A4S handed out in an object", "x_kg_hold({ api: A4S });\n", "x_kg_take().table"],
  ["A4S handed out in an object held in a variable", "var kgfixO = { api: A4S };\nx_kg_hold(kgfixO);\n", "x_kg_take().table"],
  ["A4S handed out in a member", "var kgfixO = {};\nkgfixO.api = A4S;\nx_kg_hold(kgfixO);\n", "x_kg_take().table"],
  ["A4S's value handed out", "x_kg_hold(A4S.valueOf());\n", "x_kg_take().table"],
  ["the script's arguments", "var kgfixApi = arguments[0];\n", "kgfixApi.table"],
  ["the script's arguments read in an arrow", "var kgfixGet = () => arguments[0];\n", "kgfixGet().table"],
  ["a caller's arguments", "function kgfixGet() {\n  return kgfixGet.caller.arguments[0];\n}\n", "kgfixGet().table"],
  ["A4S named in a string", "var kgfixName = 'A4S';\n", "x_kg_lookup(kgfixName).table"],
  ["A4S written with escapes", "", "\\u0041\\u0034\\u0053.table"],
  ["table written with escapes", "", "A4S.t\\u0061ble"],
  ["an alias of A4S written with escapes", "var kgfixApi = \\u0041\\u0034\\u0053;\n", "kgfixApi.table"],
  ["A4S named in a string with octal escapes", "var kgfixName = '\\101\\064\\123';\n", "x_kg_lookup(kgfixName).table"],
  // Review round 3: a member the wrapper does not define gets A4S as its `this`, and so does one of the object prototype.
  ["a method written onto A4S that calls table on its this", `A4S.kgfixT = ${KGFIX_VIA_THIS};\n`, "A4S.kgfixT"],
  ["a method written onto A4S that gives its this", `A4S.kgfixSelf = ${KGFIX_SELF};\nvar kgfixApi = A4S.kgfixSelf();\n`, "kgfixApi.table"],
  ["a prototype method that calls table on its this", `Object.prototype.kgfixT = ${KGFIX_VIA_THIS};\n`, "A4S.kgfixT"],
  ["a prototype method that gives its this", `Object.prototype.kgfixSelf = ${KGFIX_SELF};\nvar kgfixApi = A4S.kgfixSelf();\n`, "kgfixApi.table"],
  ["a prototype getter that gives its this, read in place", `Object.prototype.__defineGetter__('kgfixMe', ${KGFIX_SELF});\n`, "A4S.kgfixMe.table"],
  [
    "a prototype getter that gives its this, kept in an alias",
    `Object.prototype.__defineGetter__('kgfixMe', ${KGFIX_SELF});\nvar kgfixApi = A4S.kgfixMe;\n`,
    "kgfixApi.table",
  ],
  [
    "a prototype property definition",
    `Object.defineProperty(Object.prototype, 'kgfixMe', { get: ${KGFIX_SELF} });\nvar kgfixApi = A4S.kgfixMe;\n`,
    "kgfixApi.table",
  ],
  ["a member of its own written", `A4S.count = ${KGFIX_VIA_THIS};\n`, "A4S.count"],
  ["a prototype method under a write helper's name", `Object.prototype.mustUpdate = ${KGFIX_VIA_THIS};\n`, "A4S.mustUpdate"],
  // Review round 3: a slash the masker may read otherwise than the engine hides the line that takes the helper.
  ["an alias after a regular expression in a statement's head", "if (A4S.params.kgfixOn) /[/*]/.test('x');\nvar kgfixApi = A4S;\n// */\n", "kgfixApi.table"],
  ["an alias after a division of a member named like a keyword", "var kgfixQ = A4S.params.in / 2; var kgfixApi = A4S; var kgfixZ = 1 / 1;\n", "kgfixApi.table"],
  ["a name taken after a regular expression in a statement's head", "if (A4S.params.kgfixOn) /[/*]/.test('x');\nvar kgfixT = A4S.table;\n// */\n", "kgfixT"],
  ["a name taken after a division of a member named like a keyword", "var kgfixQ = A4S.params.in / 2; var kgfixT = A4S.table; var kgfixZ = 1 / 1;\n", "kgfixT"],
  ["a name taken after a division of an update", "var kgfixI = 0;\nkgfixI++ / 2; var kgfixT = A4S.table; var kgfixZ = 1 / 1;\n", "kgfixT"],
  ["a name taken after a division of an object literal", "var kgfixO = {} / 2; var kgfixT = A4S.table; var kgfixZ = 1 / 1;\n", "kgfixT"],
  [
    "a name taken after a division of a name that is a keyword elsewhere",
    "var of = 4;\nvar kgfixQ = of / 2; var kgfixT = A4S.table; var kgfixZ = 1 / 1;\n",
    "kgfixT",
  ],
  ["a name taken after a division of a number that ends in a dot", "var kgfixQ = 1./2; var kgfixT = A4S.table; var kgfixZ = 1 / 1;\n", "kgfixT"],
  ["a name taken after an XML literal", "var kgfixX = <a>x</a>; var kgfixT = A4S.table; var kgfixZ = 1 / 1;\n", "kgfixT"],
];
/** Calls the text scan reads through `.call`, `.apply`, `.bind`, `Reflect.apply`, the prototype's call or apply, a tag and `map`: their table argument is not the first. */
const KGFIX_SCANNED_RUNS = [
  [".call", "A4S.table.call(A4S, 'sys_' + A4S.params.kgfixKind)"],
  [".apply", "A4S.table.apply(A4S, ['sys_' + A4S.params.kgfixKind])"],
  ["a bound helper", "A4S.table.bind(A4S)('sys_' + A4S.params.kgfixKind)"],
  ["Reflect.apply", "Reflect.apply(A4S.table, A4S, ['sys_' + A4S.params.kgfixKind])"],
  ["the prototype's call", "Function.prototype.call.call(A4S.table, A4S, 'sys_' + A4S.params.kgfixKind)"],
  ["the prototype's apply", "Function.prototype.apply.call(A4S.table, A4S, ['sys_' + A4S.params.kgfixKind])"],
  ["a tag", "A4S.table`sys_${A4S.params.kgfixKind}`"],
  ["map on a list of the names", "['sys_' + A4S.params.kgfixKind].map(A4S.table)[0]"],
];
const KGFIX_UNPARSED = "for each (var kgfixN in [1]) {}\n";
const kgfixScanned = (before, call) => `${KGFIX_UNPARSED}${before}var kgfixR = ${call}('sys_' + A4S.params.kgfixKind);\nkgfixR.deleteMultiple();\nreturn 1;`;
const kgfixNeverRules = (script, extra = {}) =>
  [
    ...new Set(
      kgfixRun(script, { write: true }, false, extra)
        .findings.filter((f) => NEVER_RULES.has(f.rule))
        .map((f) => f.rule),
    ),
  ].sort();
for (const [name, before, call] of KGFIX_SCANNED_HELPERS) {
  test(`the text scan refuses a listed table spelled in part through the table helper by ${name}, as through A4S.table (FIX-141)`, () => {
    const direct = kgfixNeverRules(kgfixScanned("", "A4S.table"));
    assert.ok(direct.length > 0, "the direct form gets never rows");
    const script = kgfixScanned(before, call);
    assert.equal(
      kgfixRun(script).findings.some((f) => f.rule === "ES-RHINO-EXT"),
      true,
      "only the text scan judges it",
    );
    const found = kgfixNeverRules(script);
    for (const rule of direct) assert.ok(found.includes(rule), `${rule} expected:\n${script}\n${found.join(", ")}`);
    for (const rule of direct) kgfixRefusedBy(script, rule);
  });
}
for (const [name, run] of KGFIX_SCANNED_RUNS) {
  test(`the text scan refuses a listed table spelled in part through ${name} of the table helper, as through A4S.table (FIX-141)`, () => {
    const direct = kgfixNeverRules(kgfixScanned("", "A4S.table"));
    const script = `${KGFIX_UNPARSED}var kgfixR = ${run};\nkgfixR.deleteMultiple();\nreturn 1;`;
    const found = kgfixNeverRules(script);
    for (const rule of direct) assert.ok(found.includes(rule), `${rule} expected:\n${script}\n${found.join(", ")}`);
    for (const rule of direct) kgfixRefusedBy(script, rule);
  });
}
// Where the helper may be any name, the scan reads at most 4,096 values as its table; past them every listed table counts.
for (const [values, isPast] of [
  [4_000, false],
  [4_200, true],
]) {
  test(`the text scan ${isPast ? "counts every listed table" : "reads the values"} where the helper may be any name and the script spells ${values} values (FIX-141)`, () => {
    const list = `var kgfixL = [${Array.from({ length: values }, () => "0").join(",")}];\n`;
    // A declaration in a loop's head is no value.
    const loop = "for (var kgfixI = 0; kgfixI < 1; kgfixI++) {}\n";
    const script = `${KGFIX_UNPARSED}var kgfixT = A4S.table;\n${loop}${list}var kgfixR = kgfixT('x_kg_' + A4S.params.kgfixKind);\nkgfixR.deleteMultiple();\nreturn 1;`;
    if (!isPast) assert.deepEqual(kgfixNeverRules(script), [], "no listed table starts with x_kg_");
    else for (const rule of kgfixNeverRules(kgfixScanned("", "A4S.table"))) kgfixRefusedBy(script, rule);
  });
}
// Member reads and calls of A4S hand nothing out: an unrelated value spelled in part keeps main's verdict.
for (const [name, line, tail] of [
  ["a member of A4S read", "var kgfixK = A4S.params.kgfixKind;\n", "return 1;"],
  ["A4S.count's result returned", "", "return A4S.count('x_kg_table');"],
  ["A4S.mustUpdate called", "if (kgfixR.get('x_kg_id')) A4S.mustUpdate(kgfixR);\n", "return 1;"],
  ["a name table given to the record's class", "var table = A4S.params.kgfixT;\nvar kgfixS = new GlideRecord(table);\nkgfixS.query();\n", "return 1;"],
  ["a function of the script's own named table", "function table(n) {\n  return new GlideRecord(n);\n}\ntable('x_kg_table').query();\n", "return 1;"],
  ["a function's own arguments", "function kgfixF() {\n  return arguments.length;\n}\nkgfixF(1);\n", "return 1;"],
  ["a type test of A4S.count", "var kgfixOk = typeof A4S.count === 'function';\n", "return kgfixOk;"],
  ["the wrapper's other members", "A4S.assertSchema({ x_kg_table: ['x_kg_f'] });\n", "return A4S.version;"],
  ["the script's own class's prototype written", "function KgfixC() {}\nKgfixC.prototype.kgfixRun = function () {\n  return 1;\n};\n", "return 1;"],
  ["a class made by Class.create", "var KgfixC = Class.create();\nKgfixC.prototype = {\n  initialize: function () {},\n};\n", "return 1;"],
  ["a prototype read in place", "var kgfixHas = Object.prototype.hasOwnProperty.call(A4S.params, 'kgfixKind');\n", "return kgfixHas;"],
]) {
  test(`the text scan gives no never row for an unrelated value where the script uses A4S by ${name} (FIX-141)`, () => {
    const script = `${KGFIX_UNPARSED}gs.info('sys_' + A4S.params.kgfixKind);\nvar kgfixR = new GlideRecord('x_kg_table');\nkgfixR.deleteMultiple();\n${line}${tail}`;
    assert.deepEqual(kgfixNeverRules(script), []);
  });
}
// The scan's record of A4S.table where the helper may not be the wrapper's: one on its table and on any table.
for (const [name, before, extra] of [
  ["the script hands A4S to code the analyzer does not see", "x_kg_patch(A4S);\n", {}],
  ["the script re-points GlideRecord", "GlideRecord = x_kg_other;\n", {}],
  ["with --raw", "", { raw: true }],
]) {
  test(`the text scan refuses a write of what A4S.table gives as one on a table it cannot resolve where ${name} (FIX-141)`, () => {
    kgfixRefusedBy(
      `${KGFIX_UNPARSED}${before}var kgfixR = A4S.table('x_kg_table');\nkgfixR.initialize();\nkgfixR.insert();\nreturn 1;`,
      "WRITE-UNRESOLVED-TABLE",
      extra,
    );
  });
  // The class of the record a write helper gets is the script's own.
  if (before.startsWith("GlideRecord")) continue;
  test(`the text scan refuses a write of A4S.mustInsert as one on a table it cannot resolve where ${name} (FIX-141)`, () => {
    const script = `${KGFIX_UNPARSED}${before}var kgfixR = new GlideRecord('x_kg_table');\nkgfixR.initialize();\nA4S.mustInsert(kgfixR);\nreturn 1;`;
    kgfixRefusedBy(script, "WRITE-UNRESOLVED-TABLE", extra);
  });
}
test("the text scan keeps the table's rules for what a replaced A4S.table gives, beside the unresolved-table refusal (FIX-141)", () => {
  kgfixRefusedBy(
    `${KGFIX_UNPARSED}A4S.table = x_kg_other;\nvar kgfixR = A4S.table('sys_script');\nkgfixR.initialize();\nkgfixR.insert();\nreturn 1;`,
    "WRITE-CODE",
  );
});
// Neighbours keep main's verdict: no channel, or a rule that only adds findings.
test("with no channel that may replace it, A4S.table keeps its trusted record (FIX-141)", () => {
  const setter = kgfixRun(`var kgfixR = A4S.table('x_kg_table');\n${KGFIX_SETTER}return 1;`, { write: true });
  assert.equal(setter.decision, "pass", setter.findings.map((f) => f.rule).join(", "));
  const insert = kgfixRun("var kgfixR = A4S.table('x_kg_item');\nkgfixR.initialize();\nkgfixR.insert();\nreturn 1;", { write: true });
  assert.ok(!insert.findings.some((f) => f.rule === "WRITE-UNRESOLVED-TABLE"), "a literal table of no rule resolves");
  const helper = kgfixRun("var kgfixR = new GlideRecord('sys_db_object');\nif (kgfixR.get('x_kg_id')) A4S.mustUpdate(kgfixR);\nreturn 1;", {
    write: true,
    force: true,
    allow: ["WRITE-SCHEMA"],
  });
  assert.ok(!helper.findings.some((f) => NEVER_RULES.has(f.rule)), "the wrapper's mustUpdate sets no field");
});
for (const [name, channel] of [
  ["code the analyzer does not see is given A4S", "x_kg_patch(A4S);\n"],
  ["GlideRecord is re-pointed", "GlideRecord = x_kg_other;\n"],
  ["the helper is replaced", "A4S.table = x_kg_other;\n"],
]) {
  test(`the rules that only add findings still judge A4S.table's record where ${name} (FIX-141)`, () => {
    const scan = kgfixRun(
      `${channel}var kgfixLogs = A4S.table('syslog');\nkgfixLogs.query();\nreturn kgfixLogs.next();`,
      { force: true, allowHeavy: true, allowProtected: true },
      true,
    );
    assert.deepEqual([scan.decision, scan.findings.filter((f) => f.rule === "PERF-HUGE-TABLE" && f.action === "block").length], ["block", 1]);
    const push = kgfixRun(
      `${channel}var kgfixOut = [];\nvar kgfixR = A4S.table('incident');\nkgfixR.setLimit(5);\nkgfixR.query();\nwhile (kgfixR.next()) kgfixOut.push(kgfixR.number);\nreturn kgfixOut;`,
    );
    assert.ok(
      push.findings.some((f) => f.rule === "CORR-PUSH-ELEMENT"),
      push.findings.map((f) => f.rule).join(", "),
    );
    const field = judgeNegated(
      `${channel}var kgfixRec = A4S.table('incident');\nkgfixRec.addQuery('kgfix_absent', '1');\nkgfixRec.setLimit(1);\nkgfixRec.query();\nreturn kgfixRec.next();`,
      {
        over: { write: false },
      },
    );
    assert.ok(
      field.findings.some((f) => f.rule === "KB-UNKNOWN-FIELD"),
      field.findings.map((f) => f.rule).join(", "),
    );
  });
}
// Review round 1 (finding 1): a record of A4S.table that may be another value, written in the
// script's own function, keeps its table's own rule beside the refusal of a table the analyzer
// cannot resolve (FIX-140's reading of a record in doubt, which this item's marker reaches).
const KGFIX_OWN_FLOWS = [
  ["the script's own function", (make, write) => `function kgfixSave(r) {\n${write("r")}}\nvar kgfixRec = ${make};\nkgfixSave(kgfixRec);\n`],
  [
    "two of the script's own functions",
    (make, write) =>
      `function kgfixInner(r) {\n${write("r")}}\nfunction kgfixOuter(r) {\n  kgfixInner(r);\n}\nvar kgfixRec = ${make};\nkgfixOuter(kgfixRec);\n`,
  ],
  [
    "the script's own function, made by a string key",
    (make, write) => `function kgfixSave(r) {\n${write("r")}}\nvar kgfixRec = ${make.replace("A4S.table", "A4S['table']")};\nkgfixSave(kgfixRec);\n`,
  ],
  [
    "the script's own function, made by a tag",
    (make, write) => `function kgfixSave(r) {\n${write("r")}}\nvar kgfixRec = ${make.replace(/\('(\w+)'\)/, "`$1`")};\nkgfixSave(kgfixRec);\n`,
  ],
];
const KGFIX_OWN_WRITES = [
  ["sys_user_has_role", (r) => `  ${r}.initialize();\n  ${r}.insert();\n`, "WRITE-SECURITY-TABLE"],
  ["sys_script", (r) => `  if (${r}.get('x_kg_id')) {\n    ${r}.setValue('active', false);\n    ${r}.update();\n  }\n`, "WRITE-CODE"],
  ["sys_db_object", (r) => `  if (${r}.get('x_kg_id')) {\n    ${r}.label = 'x_kg_label';\n    ${r}.update();\n  }\n`, "WRITE-SCHEMA"],
  ["sys_properties", (r) => `  if (${r}.get('name', 'x_kg.unlisted')) {\n    ${r}.value = 'x_kg_value';\n    ${r}.update();\n  }\n`, "WRITE-PROPERTY"],
];
const KGFIX_OWN_CHANNELS = [
  ["code the analyzer does not see is given A4S", "x_kg_patch(A4S);\n"],
  ["code the analyzer does not see is given A4S's value", "x_kg_patch(A4S.valueOf());\n"],
  ["unknown members are merged into A4S", "Object.assign(A4S, x_kg_lib);\n"],
  ["GlideRecord is re-pointed", "GlideRecord = x_kg_other;\n"],
  ["GlideRecord is re-pointed through the global object", "global.GlideRecord = x_kg_other;\n"],
  ["a function is written to another member of A4S", "A4S.kgfixHelp = function () {\n  return 1;\n};\n"],
  ["the script's own top-level arguments are written", "arguments[0] = x_kg_other;\n"],
  ["the helper is replaced", "A4S.table = x_kg_other;\n"],
];
const kgfixRefusedBesideUnresolved = (script, rule, extra = {}) => {
  const both = kgfixRun(script, { write: true }, false, extra);
  for (const expected of [rule, "WRITE-UNRESOLVED-TABLE"])
    assert.ok(
      both.findings.some((f) => f.rule === expected && f.action === "block"),
      `${expected} expected:\n${script}\n${both.findings.map((f) => f.rule).join(", ")}`,
    );
  // Allowing the unresolved table, or every other rule of tier X, leaves the table's own rule.
  const allow = [
    ...new Set(
      both.findings
        .filter((f) => f.action === "block" && f.rule !== rule && RULE_CATALOG.get(f.rule)?.tier === "X" && !NEVER_RULES.has(f.rule))
        .map((f) => f.rule),
    ),
  ];
  const verdict = kgfixRun(script, { write: true, force: true, allow }, false, extra);
  assert.ok(
    verdict.findings.some((f) => f.rule === rule && f.action === "block"),
    `${rule} expected with ${allow.join(", ")} allowed:\n${script}`,
  );
};
for (const [flow, make] of KGFIX_OWN_FLOWS) {
  for (const [name, channel] of KGFIX_OWN_CHANNELS) {
    test(`a record of A4S.table written in ${flow} keeps its table's rule where ${name} (FIX-141)`, () => {
      for (const [table, write, rule] of KGFIX_OWN_WRITES) kgfixRefusedBesideUnresolved(`${channel}${make(`A4S.table('${table}')`, write)}return 1;`, rule);
    });
  }
  test(`with --raw a record of A4S.table written in ${flow} keeps its table's rule (FIX-141)`, () => {
    for (const [table, write, rule] of KGFIX_OWN_WRITES)
      kgfixRefusedBesideUnresolved(`${make(`A4S.table('${table}')`, write)}var kgfixOut = 1;`, rule, { raw: true });
  });
}
// A name the script does not declare is a member of the global object: given A4S, it lets code the
// analyzer does not see reach the helpers, whatever FIX-140's proof shows of the name's own read.
test("the never list refuses a property set through what A4S.table gives where A4S is given to a name the script does not declare (FIX-141)", () => {
  kgfixRefusedBy(`kgfixApi = A4S;\nx_kg_patch();\nvar kgfixR = A4S.table('x_kg_table');\n${KGFIX_SETTER}return 1;`, "NEVER-CONTROL");
});
// FIX-142's guards on a record that may be anything else (FIX-142 review, for FIX-141): A4S.table's
// record where the helper may not be the wrapper's is such a record, so its limit makes no loop's
// reads few, and its count reads no sys_properties in place; A4S.table itself and a declared alias
// where nothing puts them in doubt keep both as before.
const KGFIX_LOOP = (made) =>
  `${made}\nkgfixRec.setLimit(10);\nkgfixRec.query();\nwhile (kgfixRec.next()) {\n  var kgfixTask = new GlideRecord('task');\n  kgfixTask.get(kgfixRec.getValue('parent'));\n}\nvar kgfixOut = 1;`;
const kgfixLoopActions = (verdict) => verdict.findings.filter((f) => f.rule === "PERF-GR-IN-LOOP").map((f) => f.action);
for (const [name, before, extra] of [
  ["code the analyzer does not see is given A4S", "x_kg_patch(A4S);\n", {}],
  ["the helper is replaced", "A4S.table = x_kg_other;\n", {}],
  ["A4S is given to a name the script does not declare, beside a call of code the analyzer does not see", "kgfixApi = A4S;\nx_kg_patch();\n", {}],
  ["with --raw", "", { raw: true }],
]) {
  test(`a limit on what A4S.table gives does not make the reads of its loop few where ${name} (FIX-141)`, () => {
    const verdict = kgfixRun(KGFIX_LOOP(`${before}var kgfixRec = A4S.table('incident');`), {}, false, extra);
    assert.deepEqual(kgfixLoopActions(verdict), ["warn"]);
  });
  // FIX-142 doubts a count where the script may replace the helper; FIX-141's other channels are these two.
  if (!extra.raw && !before.startsWith("kgfixApi")) continue;
  test(`a count of sys_properties on A4S itself is no read in place where ${name} (FIX-141)`, () => {
    kgfixRefusedBy(
      `${before}var kgfixN = A4S.count('sys_properties');\nvar kgfixG = new GlideRecord(kgfixTable);\nkgfixG.addQuery('name', kgfixName);\nkgfixG.query();\nif (kgfixG.next()) {\n  kgfixG.value = 'x';\n  kgfixG.update();\n}\nvar kgfixOut = 1;`,
      "WRITE-POLICY-PROPERTY",
      extra,
    );
  });
}
test("a limit on what A4S.table or a declared alias gives makes the reads of its loop few where nothing puts the helper in doubt (FIX-141)", () => {
  for (const made of ["var kgfixRec = A4S.table('incident');", "var kgfixApi = A4S;\nvar kgfixRec = kgfixApi.table('incident');"])
    assert.ok(!kgfixLoopActions(kgfixRun(KGFIX_LOOP(made))).includes("warn"), made);
});
