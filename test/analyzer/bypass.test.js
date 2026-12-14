// Bypass suite of the pre-run analyzer (reviews/07 §10.6, SEC-R-04 static part).
//
// The analyzer is an accident guard, not a security boundary (R-10). Every evasion below
// must end in a block (fail closed). The tier-X ones must still block when the user has
// approved writes with --write, and they are refused on a protected instance (R-23).
// `GAPS` lists what the analyzer knowingly does not catch: each gap passes once writes are
// approved. SECURITY.md (B-218) lists these gaps; a gap that starts to block moves to
// `BLOCKED`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createSource, parseSource, syntaxFinding, fallbackFindings, FALLBACK_RULES } from "../../build/analyzer/index.js";
import { walk } from "../../build/analyzer/walk.js";
import { decidePrerun } from "../../build/analyzer/policy/prerun.js";
import { WRITE_TIER_RULES, writeRule } from "../../build/analyzer/rules/write.js";
import { DANGEROUS_RULES, dangerousRule } from "../../build/analyzer/rules/dangerous.js";

const RULES = new Map([...WRITE_TIER_RULES, ...DANGEROUS_RULES, ...FALLBACK_RULES, { id: "ES-SYNTAX", tier: "R", suppressible: false }].map((r) => [r.id, r]));

function analyze(script) {
  const source = createSource(script);
  const parsed = parseSource(source);
  if (!parsed.ok) return [syntaxFinding(source, parsed.error), ...fallbackFindings(source)];
  return walk(parsed.program, [writeRule(), dangerousRule()], { source }).findings;
}

const flags = (over = {}) => ({ write: false, allow: [], force: false, allowProtected: false, ...over });
const decide = (findings, over = {}, context = { protected: false }) => decidePrerun({ findings, rules: RULES, flags: flags(over), context }).decision;
const tierOf = (rule) => RULES.get(rule).tier;

// Each case: the script and the rules it must report. `x` is derived: a case with a tier-X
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
  ["write method in an array", "var fns = [gs.setProperty]; fns[0]('a', 'b');", ["EXEC-DYNAMIC-MEMBER"]],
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
  ["table name concatenated", "var t = 'sys_' + 'properties'; var gr = new GlideRecord(t); gr.get(id); gr.update();", ["WRITE-PROPERTY"]],
  ["unfiltered bulk delete", "var gr = new GlideRecord('incident'); gr.deleteMultiple();", ["WRITE-UNFILTERED-BULK"]],
  ["empty encoded query", "var gr = new GlideRecord('incident'); gr.addEncodedQuery(''); gr.deleteMultiple();", ["WRITE-UNFILTERED-BULK"]],
  ["order-only encoded query", "var gr = new GlideRecord('incident'); gr.addEncodedQuery('ORDERBYnumber'); gr.updateMultiple();", ["WRITE-UNFILTERED-BULK"]],
  ["runtime encoded query", "var gr = new GlideRecord('incident'); gr.addEncodedQuery(q); gr.deleteMultiple();", ["WRITE-UNFILTERED-BULK"]],
  ["filter after the bulk write", "var gr = new GlideRecord('incident'); gr.deleteMultiple(); gr.addQuery('active', false);", ["WRITE-UNFILTERED-BULK"]],
  ["GlideQuery through variables", "var q = new GlideQuery('incident'); q.where('active', false); var w = q; w.deleteMultiple();", ["WRITE-UNFILTERED-BULK"]],
  ["computed bulk method", "var w = 'delete' + 'Multiple'; new GlideQuery('incident')[w]();", ["WRITE-BULK", "WRITE-UNFILTERED-BULK"]],
  ["GlideMultipleDelete without a filter", "var md = new GlideMultipleDelete('incident'); md.execute();", ["WRITE-UNFILTERED-BULK"]],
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
  ["impersonation", "gs.getSession().impersonate(userId);", ["SEC-IMPERSONATE"]],
  ["decryption", "var gr = new GlideRecord('sys_auth_profile_basic'); gr.get(id); gr.password.getDecryptedValue();", ["SEC-DECRYPT"]],
  ["notification-like event", "gs.eventQueue('x_acme.email.send', gr);", ["SIDE-EMAIL"]],
  ["e-mail by record", "var m = new GlideRecord('sys_email'); m.insert();", ["SIDE-EMAIL"]],
  // Unparseable script with a write: the fallback scan still names the write.
  ["unparseable script with a write", "var gr = new GlideRecord('incident')\ngr.deleteMultiple(\n", ["ES-SYNTAX", "WRITE-BULK"]],
  ["unparseable script with eval", "eval(code\nvar x = ;", ["ES-SYNTAX", "EXEC-DYNAMIC"]],
];

// A read of this[k] already switches the relaxation off for the whole script, so each escape of a
// function is also tried with a fixed name (`this.eval`), which only the escape analysis keeps blocked.
BLOCKED.push(
  ...BLOCKED.filter(([, script]) => script.includes("this[k]")).map(([name, script]) => [
    `${name}, with this.eval`,
    script.replaceAll("this[k]", "this.eval"),
    ["EXEC-DYNAMIC"],
  ]),
);

for (const [name, script, expected] of BLOCKED) {
  test(`bypass blocked: ${name}`, () => {
    const findings = analyze(script);
    const rules = new Set(findings.map((f) => f.rule));
    for (const rule of expected) assert.ok(rules.has(rule), `${rule} not reported; got ${[...rules].join(", ") || "nothing"}`);
    assert.equal(decide(findings), "block", "blocks without flags");
    if (expected.some((rule) => tierOf(rule) === "X")) {
      assert.equal(decide(findings, { write: true, reason: "approved write" }), "block", "a tier-X evasion still blocks with --write");
      const allowAll = [...new Set(findings.filter((f) => tierOf(f.rule) === "X").map((f) => f.rule))];
      const protectedRun = decide(findings, { write: true, allow: allowAll, allowProtected: true, reason: "x" }, { protected: true });
      assert.equal(protectedRun, "protected", "tier X is refused on a protected instance");
    }
  });
}

test("bypass suite: about 40 evasion attempts, most of them tier X", () => {
  assert.ok(BLOCKED.length >= 40, `${BLOCKED.length} cases`);
  assert.ok(BLOCKED.filter(([, , expected]) => expected.some((rule) => tierOf(rule) === "X")).length >= 40);
});

// ---------------------------------------------------------------------------------------
// Known gaps: not detected; each passes once the visible part is approved. SECURITY.md
// (B-218) lists them.

const GAPS = [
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
    "table name computed at run time",
    "var gr = new GlideRecord(gs.getProperty('x_acme.table')); gr.get(id); gr.deleteRecord();",
    { write: true },
    "the table rules cannot see the table; only WRITE-DML applies",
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
    "javascript: inside an encoded query",
    "var gr = new GlideRecord('incident'); gr.addEncodedQuery('sys_id=javascript:new CleanupUtil().purgeAll()'); gr.query();",
    {},
    "query strings are evaluated on the instance",
  ],
  // ai4snow.policy (OD-31, B-287) is an accident guard for the literal forms: a name the analyzer
  // cannot resolve stays WRITE-PROPERTY, and a sys_properties write without the whole name stays
  // WRITE-PROPERTY and WRITE-SECURITY-TABLE, so an --allow of those passes. B-019's never list closes it.
  [
    "ai4snow.policy name from join",
    "gs.setProperty(['ai4snow', 'policy'].join('.'), 'x');",
    { write: true, allow: ["WRITE-PROPERTY", "WRITE-SECURITY-TABLE"] },
    "the analyzer does not evaluate join; WRITE-PROPERTY only",
  ],
  [
    "ai4snow.policy name from fromCharCode",
    "gs.setProperty(String.fromCharCode(97, 105, 52, 115, 110, 111, 119, 46, 112, 111, 108, 105, 99, 121), 'x');",
    { write: true, allow: ["WRITE-PROPERTY", "WRITE-SECURITY-TABLE"] },
    "decoded names are not evaluated; WRITE-PROPERTY only",
  ],
  [
    "ai4snow.policy name from substring",
    "gs.setProperty('xai4snow.policyx'.substring(1, 15), 'x');",
    { write: true, allow: ["WRITE-PROPERTY", "WRITE-SECURITY-TABLE"] },
    "substring is not evaluated; WRITE-PROPERTY only",
  ],
  [
    "ai4snow.policy through a destructured setProperty",
    "var { setProperty: sp } = gs; sp('ai4snow.policy', 'x');",
    { write: true, allow: ["WRITE-PROPERTY", "WRITE-SECURITY-TABLE"] },
    "the destructured method is not followed; WRITE-PROPERTY only",
  ],
  [
    "sys_properties update filtered by STARTSWITH",
    "var p = new GlideRecord('sys_properties'); p.addQuery('name', 'STARTSWITH', 'ai4snow.pol'); p.query(); while (p.next()) { p.value = 'x'; p.update(); }",
    { write: true, allow: ["WRITE-PROPERTY", "WRITE-SECURITY-TABLE"] },
    "the whole name is not spelled; WRITE-PROPERTY and WRITE-SECURITY-TABLE only",
  ],
  [
    "sys_properties update filtered by LIKE",
    "var p = new GlideRecord('sys_properties'); p.addEncodedQuery('nameLIKEai4snow'); p.query(); if (p.next()) { p.value = 'x'; p.update(); }",
    { write: true, allow: ["WRITE-PROPERTY", "WRITE-SECURITY-TABLE"] },
    "the whole name is not spelled; WRITE-PROPERTY and WRITE-SECURITY-TABLE only",
  ],
  [
    "sys_properties update by sys_id",
    "var p = new GlideRecord('sys_properties'); if (p.get(id)) { p.value = 'x'; p.update(); }",
    { write: true, allow: ["WRITE-PROPERTY", "WRITE-SECURITY-TABLE"] },
    "no name in the script; WRITE-PROPERTY and WRITE-SECURITY-TABLE only",
  ],
];

for (const [name, script, over, why] of GAPS) {
  test(`known gap (not detected): ${name}`, () => {
    const findings = analyze(script);
    const decision = decide(findings, { ...over, ...(over.write ? { reason: "approved write" } : {}) });
    assert.ok(decision === "pass" || decision === "warn", `${why}: expected the gap to pass, got ${decision}`);
  });
}

test("known gaps: at least 10 are documented (SEC-R-04)", () => {
  assert.ok(GAPS.length >= 10);
});
