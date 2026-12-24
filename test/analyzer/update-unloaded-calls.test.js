// CORR-UPDATE-UNLOADED across calls, loop turns, methods by an unreadable name and the text scan
// (FIX-252). The bypass suite's UNLOADED_FOLLOWED rows hold the forms the item names; here: their
// variants, the ordinary scripts beside them that stay unreported, the bound of the runs of a method
// bound into its own variable, and the cost.
import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeScript } from "../../build/analyzer/index.js";
import { OWN_BUILT_INS } from "../../build/analyzer/invocations.js";
import { MAX_LIST_RUNS, MAX_SHARED_WORK, MAX_TWINS, MAX_UNBOUND_RUNS } from "../../build/analyzer/rules/correctness.js";
import { MAX_ARGUMENTS } from "../../build/analyzer/rules/own-calls.js";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { assertLinear } from "../support/timing.mjs";

const RULE = "CORR-UPDATE-UNLOADED";
const RECORD = "var gr = new GlideRecord('x_kg_item');\n";
/** Rhino's own loop: the script does not parse, so the text scan judges it. */
const UNPARSED = "for each (var n in [1]) {}\n";
const findingsOf = (script) => analyzeScript(script).findings.filter((f) => f.rule === RULE);
const rows = (n, make) => Array.from({ length: n }, (_, i) => make(i)).join("\n");

const REPORTED = [
  ["alias param", "function s(p){ var q = p; q.update(); }\nvar f = s;\nfunction t(r){ s(r); }\nt(new GlideRecord('x_kg_item'));"],
  ["iife", "(function(p){ p.update(); })(new GlideRecord('x_kg_item'));"],
  ["unchecked get then helper", RECORD + "function s(p){p.deleteRecord();}\ngr.get('a');\ns(gr);"],
  ["one of two calls", RECORD + "function s(p){p.update();}\nif (gr.get('a')) s(gr);\nvar h = new GlideRecord('x_kg_item');\ns(h);"],
  ["param reset before write", RECORD + "function s(p){p.initialize(); p.update();}\nif (gr.get('a')) s(gr);"],
  ["param reset in caller chain", RECORD + "function s(p){p.update();}\nfunction t(p){ p.next(); s(p); }\nif (gr.get('a')) t(gr);"],
  ["mustUpdate in helper", RECORD + "function s(p){A4S.mustUpdate(p);}\ns(gr);"],
  ["param sometimes", RECORD + "function s(p){p.update();}\ns(A4S.params.x ? gr : null);"],
  ["loop reset", RECORD + "function s(p){ for (var i=0;i<2;i++){ p.update(); p.initialize(); } }\nif (gr.get('a')) s(gr);"],
  ["arg order", RECORD + "function s(p){p.update();}\nif (gr.get('a')) s(gr, gr.initialize());"],
  ["helper two levels", RECORD + "function b(p){p.next();}\nfunction a(p){b(p);}\nif (gr.get('a')) { a(gr); gr.update(); }"],
  ["helper via object", RECORD + "var H = { reset: function(p){ p.initialize(); } };\nif (gr.get('a')) { H.reset(gr); gr.update(); }"],
  ["helper via .call", RECORD + "function b(p){p.initialize();}\nif (gr.get('a')) { b.call(null, gr); gr.update(); }"],
  ["helper via .apply", RECORD + "function b(x,p){p.initialize();}\nif (gr.get('a')) { b.apply(null, [1, gr]); gr.update(); }"],
  ["helper this", RECORD + "function b(){this.initialize();}\nif (gr.get('a')) { b.call(gr); gr.update(); }"],
  ["helper arguments", RECORD + "function b(){arguments[0].initialize();}\nif (gr.get('a')) { b(gr); gr.update(); }"],
  ["helper rest", RECORD + "function b(...rs){rs[0].initialize();}\nif (gr.get('a')) { b(gr); gr.update(); }"],
  ["helper wrapped", RECORD + "function b(o){o.r.initialize();}\nif (gr.get('a')) { b({r: gr}); gr.update(); }"],
  ["helper unseen", RECORD + "function b(p){ new KgUtil().touch(p); }\nif (gr.get('a')) { b(gr); gr.update(); }"],
  ["helper alias fn", RECORD + "function b(p){p.initialize();}\nvar c = b;\nif (gr.get('a')) { c(gr); gr.update(); }"],
  ["helper tag", RECORD + "function b(s,p){p.initialize();}\nif (gr.get('a')) { b`${gr}`; gr.update(); }"],
  ["helper bound", RECORD + "function b(p){p.initialize();}\nvar c = b.bind(null, gr);\nif (gr.get('a')) { c(); gr.update(); }"],
  ["helper mutual", RECORD + "function a(p,n){ if (n) b(p,n-1); }\nfunction b(p,n){ a(p,n); p.query(); }\nif (gr.get('a')) { a(gr,2); gr.update(); }"],
  ["helper in own fn", "function a(p,n){ if (!p.get('x')) return; if (n) a(p,n-1); p.update(); }\na(new GlideRecord('x_kg_item'),2);"],
  ["reenter via another", RECORD + "function s(i){ if (!gr.get(i)) return; o(i); gr.update(); }\nfunction o(i){ if (i) s('b'); }\ns('a');"],
  ["reenter forEach", RECORD + "function s(i,k){ if (!gr.get(i)) return; k.forEach(s); gr.update(); }\ns('a',['b']);"],
  ["reenter method", RECORD + "var J = { s: function(i){ if (!gr.get(i)) return; if (i=='a') J.s('b'); gr.update(); } };\nJ.s('a');"],
  ["reenter callee", RECORD + "(function (i){ if (!gr.get(i)) return; if (i=='a') arguments.callee('b'); gr.update(); })('a');"],
  [
    "alias turn callback",
    "var first;\n['a','b'].forEach(function(i){ var gr = new GlideRecord('x_kg_item'); if (!first) first = gr; if (gr.get(i)) first.update(); });",
  ],
  ["alias turn order", "var g;\nfor (var i=0;i<2;i++){ g = gr; var gr = new GlideRecord('x_kg_item'); if (gr.get('a'+i) && g) g.update(); }"],
  ["alias turn after loop", "var g;\nfor (var i=0;i<2;i++){ var gr = new GlideRecord('x_kg_item'); if (i==0) g = gr; }\nif (gr.get('a')) g.update();"],
  ["alias turn load by alias", "var g;\nfor (var i=0;i<2;i++){ var gr = new GlideRecord('x_kg_item'); if (i==0) g = gr; if (g.get('a')) gr.update(); }"],
  [
    "alias handed",
    "function s(p){p.update();}\nvar g;\nfor (var i=0;i<2;i++){ var gr = new GlideRecord('x_kg_item'); if (i==0) g = gr; if (gr.get('a')) s(g); }",
  ],
  ["dyn write", RECORD + "gr.get('a');\ngr[A4S.params.m]();"],
  ["dyn call", RECORD + "gr[A4S.params.m].call(gr);"],
  ["dyn bind", RECORD + "var f = gr[A4S.params.m].bind(gr);\nf();"],
  ["dyn param", "function s(p){ p[A4S.params.m](); }\ns(new GlideRecord('x_kg_item'));"],
  ["dyn bound unload", RECORD + "var f = gr[A4S.params.m].bind(gr);\nif (gr.get('a')) { f(); gr.update(); }"],
  ["bound inline handed", RECORD + "if (gr.get('a')) { [1].forEach(gr.next.bind(gr)); gr.update(); }"],
  ["bound alias handed", RECORD + "var f = gr.next.bind(gr);\nvar h = f;\nif (gr.get('a')) { [1].forEach(h); gr.update(); }"],
  ["thisArg handed", RECORD + "var f = gr.initialize;\nif (gr.get('a')) { [1].forEach(f, gr); gr.update(); }"],
  ["self-bound other", RECORD + "var o = new GlideRecord('x_kg_item');\nvar f = o.initialize;\nf = f.bind(gr);\nif (gr.get('a')) { f(); gr.update(); }"],
  ["scan next paren", UNPARSED + RECORD + "gr.query();\n(gr).next();\ngr.deleteRecord();"],
  ["scan inplace paren", UNPARSED + "(new GlideRecord('x_kg_item')).deleteRecord();"],
  ["scan A4S", UNPARSED + "A4S.table('x_kg_item').update();"],
  ["scan inplace assigned", UNPARSED + "var x = new GlideRecord('x_kg_item').update();"],
];

const LOADED = [
  ["while helper", RECORD + "function s(p){p.x=1; p.update();}\ngr.query();\nwhile (gr.next()) s(gr);"],
  ["if get helper", RECORD + "function s(p){p.update();}\nif (gr.get('a')) s(gr);"],
  ["exit get helper", RECORD + "function s(p){p.update();}\nif (!gr.get('a')) return;\ns(gr);"],
  ["helper chain", RECORD + "function s(p){p.update();}\nfunction t(p){ gs.info(p.number); s(p); }\nif (gr.get('a')) t(gr);"],
  ["helper loads itself", RECORD + "function s(p){ if (!p.get('a')) return; p.update();}\ns(gr);"],
  ["helper loops", "function s(p){ p.query(); while (p.next()) p.update(); }\nvar gr = new GlideRecord('x_kg_item');\ngr.addQuery('a','b');\ns(gr);"],
  [
    "helper reads",
    RECORD + "function r(p){ gs.eventQueue('x', p, '1','2'); gs.info(p); return p.getValue('a') + p.x; }\nif (gr.get('a')) { r(gr); gr.update(); }",
  ],
  ["helper sets, returns", RECORD + "function r(p){ p.setValue('a','b'); return p; }\nif (gr.get('a')) { r(gr); gr.update(); }"],
  ["helper pushes", RECORD + "var out=[];\nfunction r(p){ out.push(p.getUniqueValue()); out.push(p); }\nif (gr.get('a')) { r(gr); gr.update(); }"],
  [
    "helper other rec",
    RECORD + "function lg(p){ var l = new GlideRecord('x_kg_log'); l.initialize(); l.x = p.x; l.insert(); }\nif (gr.get('a')) { lg(gr); gr.update(); }",
  ],
  [
    "helper two params",
    RECORD + "function cp(a,b){ b.initialize(); b.x = a.x; b.insert(); }\nvar t = new GlideRecord('x_kg_b');\nif (gr.get('a')) { cp(gr,t); gr.update(); }",
  ],
  ["helper reset before load", RECORD + "function q(p){ p.addQuery('a','b'); p.query(); }\nq(gr);\nwhile (gr.next()) gr.update();"],
  [
    "helper in options",
    RECORD +
      "function lg(o){ gs.info(o.r.x); var l = new GlideRecord('x_kg_log'); l.initialize(); l.insert(); }\nif (gr.get('a')) { lg({r: gr}); gr.update(); }",
  ],
  ["fields callback", RECORD + "function s(p){ ['a'].forEach(function(f){ p.setValue(f,'x'); }); p.update(); }\nif (gr.get('a')) s(gr);"],
  ["recursion tail", RECORD + "function s(i,k){ if (!gr.get(i)) return; gr.update(); if (k) s(k); }\ns('a','b');"],
  ["recursion local", "function s(i,k){ var gr = new GlideRecord('x_kg_item'); if (!gr.get(i)) return; if (k) s(k); gr.update(); }\ns('a','b');"],
  [
    "recursion local query",
    "function s(i){ var gr = new GlideRecord('x_kg_item'); gr.addQuery('p',i); gr.query(); while (gr.next()) { s(gr.getUniqueValue()); gr.update(); } }\ns('a');",
  ],
  [
    "method named update",
    RECORD + "var J = { update: function(i){ if (!gr.get(i)) return; gr.x=1; gr.update(); }, get: function(i){ return this.update(i); } };\nJ.update('a');",
  ],
  ["alias in loop", "for (var i=0;i<2;i++){ var gr = new GlideRecord('x_kg_item'); var g = gr; if (gr.get('a'+i)) g.update(); if (g.get('b')) gr.update(); }"],
  ["alias outer let loop", "for (var i=0;i<2;i++){ const gr = new GlideRecord('x_kg_item'); let g; if (i) g = gr; if (gr.get('a'+i) && g) g.update(); }"],
  ["alias own load", "var g;\nfor (var i=0;i<2;i++){ var gr = new GlideRecord('x_kg_item'); if (i==0) g = gr; if (g.get('a')) g.update(); }"],
  ["alias in function", "function s(i){ var gr = new GlideRecord('x_kg_item'); var g; if (i) g = gr; if (gr.get(i)) g.update(); }\ns('a');"],
  ["self alias", "function J(){ }\nfunction s(i){ var gr = new GlideRecord('x_kg_item'); var g = gr; if (!g.get(i)) return; gr.update(); }\ns('a');s('b');"],
  ["dyn loaded", RECORD + "if (gr.get('a')) gr[A4S.params.m]();"],
  ["dyn known read", RECORD + "var m = A4S.params.x ? 'addQuery' : 'addEncodedQuery';\ngr[m]('a=b');\ngr.query();\nwhile (gr.next()) gr.update();"],
  ["bound before load", RECORD + "var f = gr.next.bind(gr);\nif (gr.get('a')) gr.update();"],
  ["bound getValue", RECORD + "var f = gr.getValue.bind(gr);\nif (gr.get('a')) { ['x'].map(f); gr.update(); }"],
  ["scan next if", UNPARSED + RECORD + "gr.query();\nif (gr.next()) gr.update();"],
  ["scan next while", UNPARSED + RECORD + "gr.query();\nwhile (gr.next()) { gr.update(); }"],
  ["scan next for", UNPARSED + RECORD + "for (gr.query(); gr.next(); ) { gr.update(); }"],
  ["scan next do", UNPARSED + RECORD + "gr.query();\ndo { gs.info(1); } while (gr.next());\ngr.update();"],
  ["scan next var", UNPARSED + RECORD + "gr.query();\nvar ok = gr.next();\nif (ok) gr.update();"],
  ["scan insert", UNPARSED + "new GlideRecord('x_kg_item').insert();"],
  ["non-record update", "var d = new KgDigest();\nfunction h(x){ x.update('a'); }\nh(d);"],
  ["params record", "function h(x){ x.update(); }\nh(A4S.params.r);"],
  ["valid test in helper", RECORD + "function s(p){ if (p.isValidRecord()) p.update(); }\ngr.get('a');\ns(gr);"],
  ["insert then helper", RECORD + "function s(p){ p.update(); }\ngr.initialize(); gr.insert(); s(gr);"],
  ["and arg", RECORD + "function s(p){ p.update(); }\ngr.get('a') && s(gr);"],
  ["handler table", RECORD + "var H = {a: function(p){ p.x=1; }, b: function(p){ p.y = 2; }};\nif (gr.get('a')) { H[A4S.params.k](gr); gr.update(); }"],
  ["callback param", RECORD + "function each(p, fn){ p.query(); while (p.next()) fn(p); }\neach(gr, function(r){ r.x = 1; r.update(); });"],
];

/** What `declared` declares and `between` runs after a tested load and before the write. */
const between = (what, declared, run) => [what, `${RECORD}${declared}\nif (gr.get('a')) {\n  ${run}\n  gr.update();\n}`];

/** Functions of the script that unload the record between its load and its write, by how the call reaches them. */
const UNLOADED_BETWEEN = [
  // Constructors.
  between("Class.create's initialize", "var S = Class.create();\nS.prototype = { initialize: function (p) { p.next(); }, type: 'S' };", "new S(gr);"),
  between("an initialize written on the prototype", "var S = Class.create();\nS.prototype.initialize = function (p) { p.next(); };", "new S(gr);"),
  between(
    "an initialize inherited by extendsObject",
    "var A = Class.create();\nA.prototype = { initialize: function (p) { p.next(); } };\nvar S = Class.create();\nS.prototype = Object.extendsObject(A, { type: 'S' });",
    "new S(gr);",
  ),
  between("a class kept in an object", "var N = {};\nN.S = Class.create();\nN.S.prototype = { initialize: function (p) { p.next(); } };", "new N.S(gr);"),
  between("a class's constructor", "class S { constructor(p) { p.next(); } }", "new S(gr);"),
  between("a class expression's constructor", "var S = class { constructor(p) { p.next(); } };", "new S(gr);"),
  between("an inherited constructor", "class A { constructor(p) { p.next(); } }\nclass S extends A {}", "new S(gr);"),
  between("a constructor called by super", "class A { constructor(p) { p.next(); } }\nclass S extends A { constructor(p) { super(p); } }", "new S(gr);"),
  between("a function as a constructor", "function S(p) { p.next(); }", "new S(gr);"),
  // Methods.
  between("a class's method", "class H { b(p) { p.next(); } }", "new H().b(gr);"),
  between("a class's field", "class H { b = (p) => { p.next(); }; }", "new H().b(gr);"),
  between("a static method", "class H { static b(p) { p.next(); } }", "H.b(gr);"),
  between("a private method", "class H { #b(p) { p.next(); } t(p) { this.#b(p); } }", "new H().t(gr);"),
  between("a function assigned to a member", "function K() {}\nK.prototype.b = function (p) { p.next(); };", "new K().b(gr);"),
  between("a member by a name the analyzer cannot read", "var H = {};\nH.b = function (p) { p.next(); };", "H[A4S.params.k](gr);"),
  // A function the call does not name.
  between("one of two functions", "function a(p) { p.a = 1; }\nfunction b(p) { p.next(); }", "(A4S.params.x ? a : b)(gr);"),
  between("a list's function", "var F = [function (p) { p.next(); }];", "F[0](gr);"),
  between("a list's function in a loop", "var F = [];\nF.push(function (p) { p.next(); });", "for (var i = 0; i < F.length; i++) F[i](gr);"),
  between("a list's function in a variable", "var F = [function (p) { p.next(); }];\nvar f = F[0];", "f(gr);"),
  between("a returned function", "function mk() { return function (p) { p.next(); }; }", "mk()(gr);"),
  between("a function an arrow returns", "var mk = () => (p) => { p.next(); };", "mk()(gr);"),
  between("a function an IIFE returns", "var z = (function () { return function (p) { p.next(); }; })();", "z(gr);"),
  between("a function a loop takes from a list", "function z(p) { p.next(); }", "for (var f of [z]) f(gr);"),
  between("a function a pattern takes", "var { z } = { z: function (p) { p.next(); } };", "z(gr);"),
  // Arguments.
  between("a bound function called later", "function b(p) { p.next(); }\nvar f = b.bind(null);", "f(gr);"),
  between("a function bound twice", "function b(p) { p.next(); }\nvar f = b.bind(null).bind(null);", "f(gr);"),
  between("a function bound with an argument", "function b(x, p) { p.next(); }\nvar f = b.bind(null, 1);", "f(gr);"),
  between("a list given to apply", "function b(p) { p.next(); }", "b.apply(null, [gr]);"),
  between("a list in a variable given to apply", "function b(p) { p.next(); }\nvar a = [gr];", "b.apply(null, a);"),
  between("a list assigned to a variable, spread", "function b(p) { p.next(); }\nvar a;\na = [gr];", "b(...a);"),
  between("an object in a variable", "function b(o) { o.r.next(); }\nvar o = { r: gr };", "b(o);"),
  between("a rest parameter before the record", "function b(...p) { p[1].next(); }", "b(1, gr);"),
  between("a spread before the record", "function b(x, p) { p.next(); }", "b(...[1], gr);"),
  between("arguments in an arrow function", "function b() { var k = () => arguments[0].next(); k(); }", "b(gr);"),
  between("an unreadable name on a lost value", "function b() { arguments[0][A4S.params.m](); }", "b(gr);"),
  between("a default that is the record", "function b(p = gr) { p.next(); }", "b();"),
  between("a default that is another parameter", "function b(q, p = q) { p.next(); }", "b(gr);"),
  between(
    `an argument past ${MAX_ARGUMENTS}`,
    `function b(${rows(MAX_ARGUMENTS + 2, (i) => `p${i},`)} p) { p.next(); }`,
    `b(${"1, ".repeat(MAX_ARGUMENTS + 2)} gr);`,
  ),
  between("a nested function that unloads the parameter", "function b(p) { function r() { p.next(); } r(); }", "b(gr);"),
  between("a parameter kept by a bound function", "function z(p) { p.next(); }\nfunction b(p) { var c = z.bind(null, p); c(); }", "b(gr);"),
  // Callbacks.
  between("a callback on a list of the record", "", "[gr].forEach(function (p) { p.next(); });"),
  between("a callback given the record", "", "[1].reduce(function (p) { p.next(); return p; }, gr);"),
  between("a callback of code the analyzer does not see", "", "new KgUtil().each(gr, function (p) { p.next(); });"),
  between("a bound method handed on through ||", "var f = gr.next.bind(gr);", "[1].forEach(f || null);"),
  [
    "a callback parameter",
    "function each(f) { var r = new GlideRecord('x_kg_item'); r.query(); while (r.next()) { f(r); r.update(); } }\neach(function (r) { r.next(); });",
  ],
  [
    "a callback that calls the write's function again",
    `${RECORD}function save(id, f) { if (!gr.get(id)) return; if (f) f(); gr.update(); }\nsave('a', function () { save('b'); });`,
  ],
  ["a write behind a nested unload", `${RECORD}function s(p) { function r() { p.next(); } r(); p.update(); }\nif (gr.get('a')) s(gr);`],
  [
    "a write behind a bound unload",
    `${RECORD}function z(p) { p.next(); }\nfunction s(p) { var c = z.bind(null, p); c(); p.update(); }\nif (gr.get('a')) s(gr);`,
  ],
  // One record under two names.
  ["two parameters", `${RECORD}function s(a, b) { a.initialize(); b.update(); }\nif (gr.get('a')) s(gr, gr);`],
  ["two parameters, an alias", `${RECORD}var h = gr;\nfunction s(a, b) { a.next(); b.update(); }\nif (gr.get('a')) s(gr, h);`],
  ["two parameters, further on", `${RECORD}function s(a, b) { a.next(); b.update(); }\nfunction t(c, d) { s(c, d); }\nif (gr.get('a')) t(gr, gr);`],
  [
    `more than ${MAX_TWINS} parameters`,
    `${RECORD}function s(${rows(MAX_TWINS + 1, (i) => `p${i},`)} q) { q.update(); }\nif (gr.get('a')) s(${"gr, ".repeat(MAX_TWINS + 1)} gr);`,
  ],
  ["a parameter and the outer variable", `${RECORD}function s(a) { if (a.get('b')) { gr.initialize(); a.update(); } }\ns(gr);`],
  [
    "a parameter and a function that unloads the outer variable",
    `${RECORD}function k() { gr.next(); }\nfunction s(a) { if (a.get('b')) { k(); a.update(); } }\ns(gr);`,
  ],
  [
    "the function called again with its parameter's record",
    `${RECORD}function s(p, again) { if (!p.get('a')) return; if (again) s(gr, false); p.update(); }\ns(gr, true);`,
  ],
  // A record kept from an earlier call or turn.
  [
    "a parameter kept from an earlier call",
    "var k;\nfunction t(p) { if (!k) { k = p; return; } k.update(); }\nvar a = new GlideRecord('x_kg_item'), b = new GlideRecord('x_kg_item');\nif (a.get('1')) t(a);\na.next();\nif (b.get('2')) t(b);",
  ],
  [
    "a kept parameter handed on",
    "var k;\nfunction s(p) { p.update(); }\nfunction t(p) { if (!k) { k = p; return; } s(k); }\nvar a = new GlideRecord('x_kg_item'), b = new GlideRecord('x_kg_item');\nif (a.get('1')) t(a);\na.next();\nif (b.get('2')) t(b);",
  ],
  [
    "a kept parameter unloaded by another function",
    `${RECORD}var k;\nfunction i(p) { k = p; }\nfunction j() { k.initialize(); }\ni(gr);\nif (gr.get('a')) { j(); gr.update(); }`,
  ],
  ["a loop's own variable", "for (let i = 0, f; i < 2; i++) { let g = new GlideRecord('x_kg_item'); if (!i) f = g; if (g.get('a' + i)) f.update(); }"],
  [
    "an alias written again after its own load",
    "var f;\nfor (var i = 0; i < 2; i++) { var g = new GlideRecord('x_kg_item'); if (f && f.get('a')) { f = g; f.update(); } }",
  ],
];

/** Forms that hold one step of the analysis each: without it the write passes. */
const PINNED = [
  between("one of two functions, the other way round", "function a(p) { p.a = 1; }\nfunction b(p) { p.next(); }", "(A4S.params.x ? b : a)(gr);"),
  between("a bound function bound with an argument", "function b(x, p) { p.next(); }\nvar f = b.bind(null).bind(null, 1);", "f(gr);"),
  between("a function bound with an argument, then bound", "function b(x, p) { p.next(); }\nvar f = b.bind(null, 1).bind(null);", "f(gr);"),
  between("a list's function in two variables", "var F = [function (p) { p.next(); }];\nvar f = F[0];\nvar g = f;", "g(gr);"),
  between("a list's function bound with an argument", "var F = [function (x, p) { p.next(); }];\nvar f = F[0];\nvar g = f.bind(null, 1);", "g(gr);"),
  between(
    "an initialize spread into the prototype",
    "var B = { initialize: function (p) { p.next(); } };\nvar S = Class.create();\nS.prototype = { ...B };",
    "new S(gr);",
  ),
  between("a prototype in a variable", "var S = Class.create();\nvar P = S.prototype;\nP.initialize = function (p) { p.next(); };", "new S(gr);"),
  between("a spread of two before the record", "function b(x, y, p) { p.next(); }", "b(...[1, 2], gr);"),
  between("a gs of the script's own", "global.gs = new KgLog();\nfunction b(p) { gs.info(p); }", "b(gr);"),
  between(
    "a function given to other code's function",
    "function h(p, f) { f(p); }\nfunction each(f) { f(1); }\neach(function (q) { q.a = 1; });",
    "h(gr, KgUtil.touch);",
  ),
  between("another record's method run on it", "var o = new GlideRecord('x_kg_item');\nvar f = o.initialize;", "[1].forEach(f, gr);"),
  ["a write by apply", `${RECORD}function s(p) { p.update(); }\ns.apply(null, [gr]);`],
  ["a write on a parameter with a default", `${RECORD}function s(p = null) { p.update(); }\ns(gr);`],
  [
    "a kept parameter given on to a function that unloads it",
    `${RECORD}var k;\nfunction z(p) { p.next(); }\nfunction i(p) { k = p; }\nfunction j() { z(k); }\ni(gr);\nif (gr.get('a')) { j(); gr.update(); }`,
  ],
  [
    "a record kept in a later turn",
    `${RECORD}var k;\nfunction i(p) { k = p; }\nfunction j() { k.next(); }\nfor (var n = 0; n < 2; n++) { if (gr.get('a')) { j(); gr.update(); } i(gr); }`,
  ],
  [
    "a record kept by another function",
    `${RECORD}var k;\nfunction i(p) { k = p; }\nfunction j() { k.next(); }\nsetup();\nif (gr.get('a')) { j(); gr.update(); }\nfunction setup() { i(gr); }`,
  ],
  [
    "a kept parameter unloaded in the next turn",
    "var k;\nfunction t(p) { if (!k) { k = p; return; } k.update(); }\nvar a = new GlideRecord('x_kg_item'), b = new GlideRecord('x_kg_item');\nfor (;;) { a.initialize(); if (b.get('2')) t(b); if (a.get('1')) t(a); }",
  ],
  [
    "a kept parameter unloaded by another function that gave it",
    "var k;\nfunction t(p) { if (!k) { k = p; return; } k.update(); }\nvar a = new GlideRecord('x_kg_item'), b = new GlideRecord('x_kg_item');\nfunction n() { a.next(); }\nif (a.get('1')) t(a);\nn();\nif (b.get('2')) t(b);",
  ],
  [
    "two parameters, one kept by a bound function",
    `${RECORD}function z(p) { p.next(); }\nfunction s(a, b) { var c = z.bind(null, a); if (b.get('x')) { c(); b.update(); } }\ns(gr, gr);`,
  ],
  [
    "an alias's load in the turn before",
    "var h;\nif (h && h.get('x')) { for (var i = 0; i < 2; i++) { h.update(); var q = new GlideRecord('x_kg_item'); h = q; } }",
  ],
  [
    "a stored result read for the record, then for an older alias",
    "var f;\nfunction t(id) { var g = new GlideRecord('x_kg_item'); if (!f) f = g; var ok = g.get(id); if (ok) g.setValue('a', 1); if (ok) g.update(); if (ok) f.update(); }\nt('a');\nt('b');",
  ],
  [
    "an older alias written again in the loop",
    "var h;\nfunction t(id) { var q = new GlideRecord('x_kg_item'); if (h && h.get(id)) { for (var i = 0; i < 2; i++) { h.update(); h = q; } } }\nt('a');\nt('b');",
  ],
  [
    "a kept parameter that a function gave and the script unloads",
    "var k;\nvar a = new GlideRecord('x_kg_item'), b = new GlideRecord('x_kg_item');\ngo();\na.next();\nif (b.get('2')) t(b);\nfunction t(p) { if (!k) { k = p; return; } k.update(); }\nfunction go() { if (a.get('1')) t(a); }",
  ],
  [
    "a record kept before the function that writes it runs",
    `${RECORD}var k;\nfunction w() { if (gr.get('a')) { j(); gr.update(); } }\nfunction i(p) { k = p; }\nfunction j() { k.next(); }\ni(gr);\nw();`,
  ],
  ["the scan's write in parentheses after a test", `${UNPARSED}${RECORD}if (A4S.params.x) (gr).update();`],
  ["the scan's next() in parentheses after a test", `${UNPARSED}${RECORD}gr.query();\nif (A4S.params.x) (gr).next();\ngr.update();`],
];

/** Their neighbours: the function does not unload the record, or not between the load and the write. */
const KEPT_BETWEEN = [
  between(
    "Class.create's initialize keeps a field",
    "var S = Class.create();\nS.prototype = { initialize: function (p) { this.id = p.getUniqueValue(); }, type: 'S' };",
    "new S(gr);",
  ),
  between(
    "another class's initialize unloads",
    "var A = Class.create();\nA.prototype = { initialize: function (p) { p.next(); } };\nvar S = Class.create();\nS.prototype = { initialize: function (p) { p.a = 1; } };",
    "new S(gr);",
  ),
  between(
    "a class of other code beside one of the script",
    "var A = Class.create();\nA.prototype = { initialize: function (p) { p.next(); } };",
    "new KgUtil(gr);",
  ),
  between("a constructor that reads", "class A { constructor(p) { this.id = p.getUniqueValue(); } }\nclass S extends A {}", "new S(gr);"),
  between("a bound function that reads", "function b(x, p) { p.a = x; }\nvar f = b.bind(null, 1);", "f(gr);"),
  between("a list's function that reads", "var F = [function (p) { p.a = 1; }];", "F[0](gr);"),
  between("a callback that reads the record", "", "[gr].forEach(function (p) { p.a = 1; });"),
  between("a callback that unloads its own record", "", "['b'].forEach(function (id) { var c = new GlideRecord('x_kg_child'); if (c.get(id)) c.update(); });"),
  between("a default that reads", "function b(p = gr) { p.a = 1; }", "b();"),
  between(
    "an iterator of a type the analyzer knows",
    "function b(p) { var c = new GlideRecord('x_kg_child'); c.query(); while (c.next()) c.setValue('a', p.a); }",
    "b(gr);",
  ),
  between(
    "a constructor called by super that reads",
    "class A { constructor(p) { this.id = p.getUniqueValue(); } }\nclass S extends A { constructor(p) { super(p); } }",
    "new S(gr);",
  ),
  between("an iterator of other code", "function b(o) { KgIterator.next(); gs.info(o.r.a); }", "b({ r: gr });"),
  [
    "a parameter given to other code beside the record",
    `${RECORD}function each(f) { f({}); }\neach(function (p) { p.next(); });\nfunction go(r, id) { if (r.get(id)) { new KgUtil().log(r, id); r.update(); } }\ngo(gr, 'a');`,
  ],
  [
    "a new record kept in each turn",
    "var k;\nfunction t(p) { if (!k) { k = p; return; } k.update(); }\nfor (var i = 0; i < 2; i++) { var g = new GlideRecord('x_kg_item'); if (!g.get('a' + i)) continue; t(g); }",
  ],
  [
    "another outer record unloaded in the function",
    `${RECORD}var log = new GlideRecord('x_kg_log');\nfunction dump(p) { gs.info(p.a); }\ndump(log);\nfunction s(p) { log.initialize(); log.insert(); p.update(); }\nif (gr.get('a')) s(gr);`,
  ],
  [
    "a function called again with a record of its own",
    `${RECORD}function tree(p) { var c = new GlideRecord('x_kg_item'); c.addQuery('parent', p.getUniqueValue()); c.query(); while (c.next()) tree(c); p.update(); }\nif (gr.get('a')) tree(gr);`,
  ],
  ["the scan's method of a record made in place, only read", `${UNPARSED}gs.info(typeof new GlideRecord('x_kg_item').update);`],
  [
    "a callback parameter that sets fields",
    "function each(f) { var r = new GlideRecord('x_kg_item'); r.query(); while (r.next()) { f(r); r.update(); } }\neach(function (r) { r.a = 1; });",
  ],
  [
    "two parameters, two records",
    "function s(a, b) { a.next(); b.update(); }\nvar g = new GlideRecord('x_kg_item'), h = new GlideRecord('x_kg_item');\nif (h.get('a')) s(g, h);",
  ],
  ["two parameters that only write", `${RECORD}function s(a, b) { a.x = 1; b.update(); }\nif (gr.get('a')) s(gr, gr);`],
  [
    "an outer variable that another function unloads",
    `${RECORD}function load(id) { return gr.get(id); }\nfunction s(p) { if (p.get('b')) p.update(); }\ns(gr);`,
  ],
  [
    "a kept parameter written by another function",
    `${RECORD}var k;\nfunction start(p) { k = p; }\nfunction save() { k.update(); }\nif (gr.get('a')) { start(gr); save(); }`,
  ],
  ["a record kept after its write", `${RECORD}var k;\nfunction i(p) { k = p; }\nfunction j() { k.initialize(); }\nif (gr.get('a')) gr.update();\ni(gr);\nj();`],
];

/** Correct scripts the rule refuses, as it cannot follow the load; a test of the record at the write lifts each. */
const LIFTED = [
  [
    "loaded by a helper",
    (test) => `${RECORD}function load(p, id) { return p.get(id); }\nfunction save(p) { ${test("p")}p.update(); }\nif (load(gr, 'a')) save(gr);`,
  ],
  [
    "create or update",
    (test) =>
      `${RECORD}function save(p, isNew) { if (isNew) p.insert(); else ${test("p")}p.update(); }\nvar found = gr.get('a');\nif (!found) gr.initialize();\nsave(gr, !found);`,
  ],
  [
    "enriched by code the analyzer does not see",
    (test) => `${RECORD}function enrich(p) { new KgUtil().enrich(p); }\ngr.query();\nwhile (gr.next()) { enrich(gr); ${test("gr")}gr.update(); }`,
  ],
  [
    "kept from the turn before",
    (test) =>
      `var prev;\nfor (var i = 0; i < 3; i++) { var g = new GlideRecord('x_kg_item'); if (!g.get('a' + i)) continue; if (prev) { ${test("prev")}prev.update(); } prev = g; }`,
  ],
  [
    "the first one kept",
    (test) =>
      `var first;\nfor (var i = 0; i < 3; i++) { var g = new GlideRecord('x_kg_item'); if (!g.get('a' + i)) continue; if (!first) { first = g; continue; } ${test("first")}first.update(); }`,
  ],
];

/** FIX-315: a function `b` of the script hands its record to a method of other code, whose name `m` is. */
const OTHERS_METHOD = [
  ["on new", "", (m) => `new KgUtil().${m}(p);`],
  ["on a kept instance", "var u = new KgUtil();", (m) => `u.${m}(p);`],
  ["on an instance made in the function", "", (m) => `var u = new KgUtil(); u.${m}(p);`],
  ["on the class", "", (m) => `KgUtil.${m}(p);`],
  ["on an instance or a list", "var u = A4S.params.x ? [] : new KgUtil();", (m) => `u.${m}(p);`],
  ["on an instance, by a name in brackets", "", (m) => `new KgUtil()['${m}'](p);`],
  ["on an instance, beside the list", "var out = [];", (m) => `new KgUtil().${m}(out, p);`],
  ["on an instance kept in an object", "var o = { u: new KgUtil() };", (m) => `o.u.${m}(p);`],
  ["on an instance kept in an object later", "var o = {}; o.u = new KgUtil();", (m) => `o.u.${m}(p);`],
  ["on an instance kept under a computed key", "var o = {}; o[A4S.params.k] = new KgUtil();", (m) => `o[p.a].${m}(p);`],
  ["on an instance kept in a list", "var o = [new KgUtil()];", (m) => `o[0].${m}(p);`],
  ["on an instance pushed into a list", "var o = []; o.push(new KgUtil());", (m) => `o[0].${m}(p);`],
  ["on an instance pushed by apply", "var o = []; o.push.apply(o, [new KgUtil()]);", (m) => `o[0].${m}(p);`],
  ["on an instance pushed by call", "var o = []; o.push.call(o, new KgUtil());", (m) => `o[0].${m}(p);`],
  ["on an instance spread into a list", "var o = [...[new KgUtil()]];", (m) => `o[0].${m}(p);`],
  ["on an instance put in through an alias", "var o = {}; var q = o; q[A4S.params.k] = new KgUtil();", (m) => `o[p.a].${m}(p);`],
  ["on an instance a helper puts in", "var o = {}; function put(t) { t[A4S.params.k] = new KgUtil(); } put(o);", (m) => `o[p.a].${m}(p);`],
  ["on an element of an object other code fills", "var o = {}; KgUtil.fill(o);", (m) => `o[p.a].${m}(p);`],
  ["on an instance in a concatenated list", "var o = [].concat([new KgUtil()]);", (m) => `o[0].${m}(p);`],
  ["on an instance a function returns", "function mk() { return new KgUtil(); }", (m) => `mk().${m}(p);`],
  ["on a value other code returns", "", (m) => `KgUtil.rows().${m}(p);`],
  ["on a member of other code", "", (m) => `KgUtil.rows.${m}(p);`],
  ["on a member of other code, beside a list of that name", "var o = { rows: [] };", (m) => `KgUtil.rows.${m}(p);`],
  ["on a callback's parameter", "", (m) => `[new KgUtil()].forEach(function (u) { u.${m}(p); });`],
  ["on a member a pattern writes", "var o = {}; [o.u] = KgUtil.all;", (m) => `o.u.${m}(p);`],
  ["on a member a pattern writes, beside a list of that name", "var o = { u: [] }; [o.u] = KgUtil.all;", (m) => `o.u.${m}(p);`],
  ["on a member a loop writes, beside a list of that name", "var o = { u: [] }; for (o.u of KgUtil.all) p0 = 1; var p0;", (m) => `o.u.${m}(p);`],
  ["on a member a getter gives, beside a list of that name", "var q = { u: [] }; var o = { get u() { return KgUtil.all; } };", (m) => `o.u.${m}(p);`],
  ["on an element a pattern writes", "var o = {}; [o[A4S.params.k]] = KgUtil.all;", (m) => `o[p.a].${m}(p);`],
  ["on an element of a list given a spread", "var o = []; o.push(...[new KgUtil()]);", (m) => `o[0].${m}(p);`],
  ["on an element of a member's list", "var o = { u: [] }; o.u.push(new KgUtil());", (m) => `o.u[0].${m}(p);`],
  ["on an element of an object in an object", "var o = { u: {} }; var q = o.u; q[A4S.params.k] = new KgUtil();", (m) => `o.u[p.a].${m}(p);`],
  ["on an element of an object put in another", "var q = {}; var o = {}; o.u = q; o.u[A4S.params.k] = new KgUtil();", (m) => `q[p.a].${m}(p);`],
  ["on an element of an object aliased later", "var q = {}; var o; o = q; o[A4S.params.k] = new KgUtil();", (m) => `q[p.a].${m}(p);`],
  ["on an element of an object a class keeps", "var q = {}; new KgUtil(q);", (m) => `q[p.a].${m}(p);`],
  ["on an element of an object with a copy of another's", "var o = { ...KgUtil.all };", (m) => `o[p.a].${m}(p);`],
  ["on an element of an object with a getter", "var o = { get u() { return KgUtil.all; } };", (m) => `o[p.a].${m}(p);`],
  ["on an element of a list a constructor makes", "var o = new Array(new KgUtil(), 1);", (m) => `o[0].${m}(p);`],
  ["on an element of a list a function of the language makes", "var o = Array(new KgUtil(), 1);", (m) => `o[0].${m}(p);`],
  ["on an element of an element", "var o = [[new KgUtil()]];", (m) => `o[0][0].${m}(p);`],
  ["on an instance concatenated by itself", "var o = [].concat(new KgUtil());", (m) => `o[0].${m}(p);`],
  ["on the result of other code's split", "", (m) => `KgUtil.split(1).${m}(p);`],
  ["on the result of other code's slice", "", (m) => `KgUtil.slice(1).${m}(p);`],
  ["on the result of a list's method not known", "var o = [];", (m) => `o.build().${m}(p);`],
  ["on the result of a function that has two", "function mk() { return []; }\nmk = function () { return new KgUtil(); };", (m) => `mk().${m}(p);`],
  ["on a promise", "async function mk() { return []; }", (m) => `mk().${m}(p);`],
  ["on the script's own class", "class K {}", (m) => `K.${m}(p);`],
  ["on what replaces a class of the language", "this.Array = KgUtil.List;", (m) => `new Array().${m}(p);`],
  ["on a member of an object other code fills", "var o = {}; KgUtil.fill(o);", (m) => `o.u.${m}(p);`],
  ["on an instance in an object, by a computed key", "var o = { u: new KgUtil() };", (m) => `o[p.a].${m}(p);`],
  ["on a callback's parameter by default", "", (m) => `[1].forEach(function (u = new KgUtil()) { u.${m}(p); });`],
  [
    "on an instance another function asked about",
    "var u = KgUtil.all; function a(q) { u.push(q); } a(new GlideRecord('x_kg_b'));",
    (m) => `var l = u || []; l.${m}(p);`,
  ],
  ["on a value caught", "", (m) => `try { p.a = 1; } catch (e) { e.${m}(p); }`],
  ["on a loop's value", "", (m) => `for (var u of KgUtil.all) u.${m}(p);`],
  ["on the result of a filter the script writes itself", "var o = { filter: function () { return new KgUtil(); } };", (m) => `o.filter().${m}(p);`],
  ["on the result of a split in an object other code fills", "var o = {}; KgUtil.fill(o);", (m) => `o.split(',').${m}(p);`],
  ["on the result of a slice under a computed key", "var o = {}; o[A4S.params.k] = KgUtil.slice;", (m) => `o.slice().${m}(p);`],
  ["on an object with a method under a computed key", "var h = {}; h.o = {}; h.o[A4S.params.k] = function (r) { r.next(); };", (m) => `h.o.${m}(p);`],
  ["on an object made with a method under a computed key", "var h = {}; h.o = { [A4S.params.k]: KgUtil.save };", (m) => `h.o.${m}(p);`],
  ["on an object a loop fills under a computed key", "var h = {}; h.o = {}; for (h.o[A4S.params.k] of KgUtil.all) p0 = 1; var p0;", (m) => `h.o.${m}(p);`],
  [
    "on an object a pattern fills under a computed key",
    "var h = {}; h.o = {}; ({ a: h.o[A4S.params.k], ...h.o[A4S.params.j] } = KgUtil.all);",
    (m) => `h.o.${m}(p);`,
  ],
  ["on a list handed to other code", "var h = {}; h.o = []; KgUtil.keep(h.o);", (m) => `h.o.${m}(p);`],
  ["on a list handed on in a list", "var h = {}; h.o = []; KgUtil.keep([h.o]);", (m) => `h.o.${m}(p);`],
  ["on a list handed on by a tag", "var h = {}; h.o = []; KgUtil.tag`${h.o}`;", (m) => `h.o.${m}(p);`],
  ["on a list thrown", "var h = {}; h.o = []; try { throw h.o; } catch (e) { KgUtil.keep(e); }", (m) => `h.o.${m}(p);`],
  ["on a list a generator gives", "var h = {}; h.o = []; function* g() { yield h.o; } KgUtil.keep(g());", (m) => `h.o.${m}(p);`],
  ["on a list other code runs on", "var h = {}; h.o = []; KgUtil.keep.call(h.o);", (m) => `h.o.${m}(p);`],
  ["on a list given a member's own method", "var h = {}; h.o = []; h.o.keep = KgUtil.keep; h.o.keep();", (m) => `h.o.${m}(p);`],
  ["on a list a platform object keeps", "var h = {}; h.o = []; gs.getSession().o = h.o;", (m) => `h.o.${m}(p);`],
  ["on a list a function hands on that other code has", "var h = {}; h.o = []; function mk() { return h.o; } KgUtil.later(mk);", (m) => `h.o.${m}(p);`],
  ["on what JSON.parse gives with a function", "var o = JSON.parse('{}', KgUtil.revive);", (m) => `o.${m}(p);`],
  ["on what JSON.parse gives with the script's function", "var o = JSON.parse('{}', function () { return new KgUtil(); });", (m) => `o.${m}(p);`],
  ["on a list a function gets from JSON.stringify", "var h = { o: [] }; JSON.stringify(h, KgUtil.keep);", (m) => `h.o.${m}(p);`],
  ["on what Object.keys gave, replaced under a computed key", "Object[A4S.params.k] = KgUtil.keys; var h = { o: Object.keys({}) };", (m) => `h.o.${m}(p);`],
  ["on a class kept in an object", "var h = { o: class {} };", (m) => `h.o.${m}(p);`],
  ["on an object a list's pattern fills under a computed key", "var h = {}; h.o = {}; [h.o[A4S.params.k]] = KgUtil.all;", (m) => `h.o.${m}(p);`],
  ["on an object a pattern's rest fills under a computed key", "var h = {}; h.o = {}; ({ ...h.o[A4S.params.k] } = KgUtil.all);", (m) => `h.o.${m}(p);`],
  ["on an object an object's pattern fills under a computed key", "var h = {}; h.o = {}; ({ a: h.o[A4S.params.k] } = KgUtil.all);", (m) => `h.o.${m}(p);`],
  ["on an object a default fills under a computed key", "var h = {}; h.o = {}; ({ a: h.o[A4S.params.k] = 1 } = KgUtil.all);", (m) => `h.o.${m}(p);`],
  [
    "on a member of a class made from the script's own",
    "var B = Class.create(); B.prototype = { type: 'B' }; var K = Class.create(); K.prototype = Object.extendsObject(B, { u: new KgUtil() }); var q = { u: [] };",
    (m) => `new K().u.${m}(p);`,
  ],
  ["on a member a constructor writes", "function K() { this.u = new KgUtil(); } var q = { u: [] };", (m) => `new K().u.${m}(p);`],
  ["on a member of what a constructor returns", "function K() { return KgUtil.all; } var q = { u: [] };", (m) => `new K().u.${m}(p);`],
  ["on an object with a method of that name", "var h = {};", (m) => `h.o = { ${m}: function (r) { KgUtil.keep(r); } }; h.o.${m}(p);`],
  ["on an object given a method of that name", "var h = {}; h.o = [];", (m) => `h.o.${m} = KgUtil.save; h.o.${m}(p);`],
  ["on a list whose prototype has a method of that name", "var h = { o: [] };", (m) => `Array.prototype.${m} = KgUtil.save; h.o.${m}(p);`],
  [
    "on a list a function gets from JSON.stringify, in a spread",
    "var h = { o: [] }; JSON.stringify(...[h, function (k, v) { KgUtil.keep(v); return v; }]);",
    (m) => `h.o.${m}(p);`,
  ],
  ["on a list given an instance by a method of a name not read", "var h = { o: [[]] }; h.o[A4S.params.k](0, 1, new KgUtil());", (m) => `h.o[0].${m}(p);`],
  ["on an instance's holder given by a method of a name not read", "var h = { o: [] }; var l = { a: [] }; l.a[A4S.params.k](h);", (m) => `h.o.${m}(p);`],
  ["on what a method of a name not read gives", "var h = { o: [] };", (m) => `h.o[A4S.params.k]().${m}(p);`],
  ["on a list given to a constructor of a name not read", "var h = { o: [], k: {} }; new h.k[A4S.params.k](h.o);", (m) => `h.o.${m}(p);`],
  ["on a list whose own method is a tag", "var h = { o: [] }; h.o.keep = KgUtil.keep; h.o.keep``;", (m) => `h.o.${m}(p);`],
  ["on what a member of the language's prototype gives", "Array.prototype.first = KgUtil.first; var h = { o: [] };", (m) => `h.o.first().${m}(p);`],
  ["on a member of the language's prototype", "Object.prototype.first = KgUtil.all; var h = { o: [] };", (m) => `h.o.first.${m}(p);`],
  ["on a list a member of the language's prototype runs on", "Array.prototype.keep = KgUtil.keep; var h = { o: [] }; h.o.keep();", (m) => `h.o.${m}(p);`],
  ["on a member a constructor writes by new.target", "function K() { new.target.u = KgUtil.all; } K.u = []; var x = new K();", (m) => `K.u.${m}(p);`],
  ["on a list its object's text method of other code gets", "var h = { o: [] }; h.toString = KgUtil.keep; gs.info('' + h);", (m) => `h.o.${m}(p);`],
  ["on a list its object's number method of other code gets", "var h = { o: [], valueOf: KgUtil.keep }; gs.info(h + 1);", (m) => `h.o.${m}(p);`],
  ["on a list its object's JSON method of other code gets", "var h = { o: [] }; h.toJSON = KgUtil.keep; gs.info(JSON.stringify(h));", (m) => `h.o.${m}(p);`],
  [
    "on a list a declared JSON method hands on",
    "var h = { o: [] }; function f() { KgUtil.keep(this); } h.toJSON = f; gs.info(JSON.stringify([h]));",
    (m) => `h.o.${m}(p);`,
  ],
  [
    "on a list given an instance by a method taken by a name not read",
    "var h = { o: [[]] }; h.o.add = [][A4S.params.k]; h.o.add(new KgUtil());",
    (m) => `h.o[0].${m}(p);`,
  ],
  [
    "on a list given an instance by a method taken by a name not read, in a variable",
    "var h = { o: [[]] }; var f = [][A4S.params.k]; f = A4S.params.x ? f : function () {}; h.o.add = f; h.o.add(new KgUtil());",
    (m) => `h.o[0].${m}(p);`,
  ],
  ["on an element every list has", "Array.prototype[0] = KgUtil.all; var h = { o: [] };", (m) => `h.o[0].${m}(p);`],
  ["on a list handed on off its function", "var h = { o: [] }; function z(a) { KgUtil.keep(z.arguments[0]); } z(h.o);", (m) => `h.o.${m}(p);`],
  ["on what a replaced Object.keys gives", "Object.keys = KgUtil.keys;", (m) => `Object.keys(p).${m}(p);`],
  ["on what an Object.keys replaced under another name gives", "var O = Object; O.keys = KgUtil.keys;", (m) => `Object.keys(p).${m}(p);`],
  ["on what an Object.keys replaced through the global object gives", "global.Object.keys = KgUtil.keys;", (m) => `Object.keys(p).${m}(p);`],
  ["on a member of a name not declared", "found = found || { o: [] };", (m) => `found.o.${m}(p);`],
  ["on an object filled under a computed key in parentheses", "var h = {}; h.o = {}; (h.o[A4S.params.k]) = KgUtil.save;", (m) => `h.o.${m}(p);`],
  ["on what a replaced JSON gives", "this.JSON = KgUtil;", (m) => `JSON.parse('[]').${m}(p);`],
  ["on a member beside a getter", "var o = { u: [], get u() { return new KgUtil(); } };", (m) => `o.u.${m}(p);`],
  ["on a member a setter gets", "var o = { set u(v) { v.keep(); } }; o.u = [];", (m) => `o.u.${m}(p);`],
  ["on a member of an object with another's members", "var q = { u: [] }; var o = { __proto__: KgUtil.all };", (m) => `o.u.${m}(p);`],
  ["on an object with another's members", "var o = { __proto__: KgUtil.all };", (m) => `o.${m}(p);`],
  ["on an object given another's members later", "var h = {}; h.o = {}; h.o.__proto__ = KgUtil.all;", (m) => `h.o.${m}(p);`],
  ["on a list whose prototype is another's", "[].__proto__[A4S.params.k] = KgUtil.save; var h = {}; h.o = [];", (m) => `h.o.${m}(p);`],
  ["on a list whose prototype a key writes", "Array.prototype[A4S.params.k] = KgUtil.save; var h = {}; h.o = [];", (m) => `h.o.${m}(p);`],
  ["on a list whose prototype other code has", "KgUtil.extend(Array.prototype); var h = {}; h.o = [];", (m) => `h.o.${m}(p);`],
  ["on an instance kept as a length", "var o = {}; o.length = new KgUtil();", (m) => `o.length.${m}(p);`],
  ["on the length of an instance", "", (m) => `new KgUtil().length.${m}(p);`],
  ["on a member of the script's class", "class K { constructor() { this.u = new KgUtil(); } } var q = { u: [] };", (m) => `new K().u.${m}(p);`],
  ["on a member a prototype gives", "var K = Class.create(); K.prototype = { u: new KgUtil() }; var q = { u: [] };", (m) => `new K().u.${m}(p);`],
  ["on a member a function's prototype gives", "function K() {} K.prototype.u = new KgUtil(); var q = { u: [] };", (m) => `new K().u.${m}(p);`],
  [
    "on a member of a class made from another's",
    "var K = Class.create(); K.prototype = Object.extendsObject(KgUtil, { type: 'K' }); var q = { u: [] };",
    (m) => `new K().u.${m}(p);`,
  ],
  ["on an element a sort's function gets", "var o = [new KgUtil(), 1];", (m) => `o.sort(function (a, u) { u.${m}(p); });`],
  ["on the list a callback gets", "var o = []; KgUtil.keep(o);", (m) => `o.forEach(function (x, i, l) { l.${m}(p); });`],
  ["on the value a callback has as its this", "", (m) => `[1].forEach(function () { this.${m}(p); }, new KgUtil());`],
  ["on the global object", "", (m) => `this.${m}(p);`],
  ["on what a map gives", "", (m) => `[1].map(function () { return new KgUtil(); })[0].${m}(p);`],
  ["on what a pop gives", "var o = [new KgUtil()];", (m) => `o.pop().${m}(p);`],
  ["on an element of an object's values", "var o = { a: new KgUtil() };", (m) => `Object.values(o)[0].${m}(p);`],
  ["on an object in a concatenated list", "var q = {}; var o = [].concat(q); o[0][A4S.params.k] = new KgUtil();", (m) => `q[p.a].${m}(p);`],
  ["on a member of an object in a concatenated list", "var q = { u: [] }; var o = [].concat(q); o[0].u = new KgUtil();", (m) => `q.u.${m}(p);`],
  ["on a member of a function in a concatenated list", "function q() {} q.u = []; var o = [].concat(q); o[0].u = new KgUtil();", (m) => `q.u.${m}(p);`],
  [
    "on a member of an instance in a concatenated list",
    "function K() { this.u = []; } var q = new K(); var o = [].concat(q); o[0].u = new KgUtil();",
    (m) => `q.u.${m}(p);`,
  ],
  ["on a member by a key, of an object used much", "var q = { u: new KgUtil() }; gs.info(q, q, q, q); var r = q;", (m) => `r[p.a].${m}(p);`],
  [
    "on a member by a key, of an object read much by a key",
    "var r = {}; gs.info(r[1 + A4S.params.x], r[A4S.params.x], r[A4S.params.y]); var q = { u: new KgUtil() }; r = q;",
    (m) => `q[p.a].${m}(p);`,
  ],
  ["on a list in a script with eval", "var h = { o: [] }; eval('');", (m) => `h.o.${m}(p);`],
  ["on a list in a with", "var h = { o: [] };", (m) => `with (KgUtil) { h.o.${m}(p); }`],
  [
    "on a member by a key, of an object that gets another's members in a function",
    "var q, r; function z() { r = q; } q = { u: new KgUtil() }; gs.info(r[A4S.params.k]); z();",
    (m) => `r[p.a].${m}(p);`,
  ],
  ["on what Object.keys gives, replaced under a computed key", "Object[A4S.params.k] = KgUtil.keys;", (m) => `Object.keys(p).${m}(p);`],
  ["on a list handed on in a spread", "var h = { o: [] }; KgUtil.keep(...[h.o]);", (m) => `h.o.${m}(p);`],
  [
    "on an element the callback of its list replaces",
    "var h = { o: [[]] }; h.o.forEach(function (x, i, l) { l[0] = new KgUtil(); });",
    (m) => `h.o[0].${m}(p);`,
  ],
  ["on a list handed on out of a parameter's pattern", "var h = { o: [] }; function z({ o }) { KgUtil.keep(o); } z(h);", (m) => `h.o.${m}(p);`],
  ["on a list handed on out of a variable's pattern", "var h = { o: [] }; var { o } = h; KgUtil.keep(o);", (m) => `h.o.${m}(p);`],
  ["on a list handed on out of an assigned pattern", "var h = { o: [] }; var o; ({ o } = h); KgUtil.keep(o);", (m) => `h.o.${m}(p);`],
  ["on a list handed on out of a loop's pattern", "var h = { o: [] }; for (var { o } of [h]) KgUtil.keep(o);", (m) => `h.o.${m}(p);`],
  ["on an instance an arrow function gives", "var mk = () => new KgUtil();", (m) => `mk().${m}(p);`],
  ["on the second of two values", "", (m) => `([] && KgUtil.all).${m}(p);`],
  ["on a list of an object other code has the heir of", "var q = { o: [] }; var h = { __proto__: q }; KgUtil.keep(h);", (m) => `q.o.${m}(p);`],
  ["on a member a logical assignment writes", "var h = { o: [] }; h.o &&= KgUtil.all;", (m) => `h.o.${m}(p);`],
  ["on a member an object pattern writes, beside a list of that name", "var o = { u: [] }; ({ a: o.u } = KgUtil.all);", (m) => `o.u.${m}(p);`],
  ["on this under another name", "var o = { u: new KgUtil(), run: function (p) { b(p, this); } };", (m) => `var self = o; self.u.${m}(p);`],
].map(([what, declared, run]) => [what, (m) => between(what, `${declared}\nfunction b(p) { ${run(m)} }`, "b(gr);")[1]]);
/** The same with the receiver given to the function. */
const GIVEN_RECEIVER = [
  ["an instance", "b(new KgUtil(), gr);", ""],
  ["an instance, after a list", "b([], gr); b(new KgUtil(), gr);", ""],
  ["a list, where other code has the function too", "b([], gr);", "KgUtil.later(b);"],
  ["an instance by the script's own call, after other calls", "b(gr, []); b(gr, new KgUtil());", "", "p, u"],
  ["what a spread of other code's values holds", "b(gr, ...KgUtil.all);", "", "p, q, u"],
  ["an instance by default", "b(gr);", "", "p, u = new KgUtil()"],
  ["an instance through the arguments", "b([], gr);", "", "u, p", "arguments[0] = new KgUtil();"],
  ["the rest of the arguments", "b(gr, new KgUtil());", "", "p, ...u"],
  ["a list, by a method other code may run", "b([], gr);", "var o = { b: b }; KgUtil.later(o);"],
].map(([what, run, declared, params = "u, p", first = ""]) => [
  `given ${what}`,
  (m) => between(what, `function b(${params}) { ${first} u.${m}(p); }\n${declared}`, run)[1],
]);
GIVEN_RECEIVER.push(
  [
    "given an instance by the function's inner name",
    (m) => between("", `var b = function f(u, p, again) { u.${m}(p); if (again) f(new KgUtil(), p); };`, "b([], gr, true);")[1],
  ],
  [
    "given in the list's place to a method put on the object",
    (m) => between("", `var o = { u: [], b: function (p) { this.u.${m}(p); } };\no.set = function (u) { this.u = u; };`, "o.b(gr);")[1],
  ],
  ["given an instance where the function is written", (m) => between("", "", `(function (u, p) { u.${m}(p); })(new KgUtil(), gr);`)[1]],
  [
    "given an instance where a named function is written",
    (m) => between("", "", `(function f(u, p, again) { u.${m}(p); if (again) f([], p); })(new KgUtil(), gr, true);`)[1],
  ],
  [
    "given in the list's place to a method nothing in the script calls",
    (m) => between("", `var o = { u: [], set: function (u) { this.u = u; }, b: function (p) { this.u.${m}(p); } };`, "o.b(gr);")[1],
  ],
);

/** The script's own lists, objects and texts: what `b` puts the record in, or searches it in, is no code. */
const OWN_RECEIVERS = [
  ["a list", "var out = [];", "out.push(p);"],
  ["a list searched", "var out = [];", "if (out.indexOf(p) < 0) out.push(p);"],
  ["a list of its own", "", "var out = []; out.push(p); return out;"],
  ["a list the constructor makes, where a member is written by a computed key", "var out = new Array(); var o = {}; o[A4S.params.k] = 1;", "out.push(p);"],
  ["a list made by a function of the language", "var out = Array(3);", "out.fill(p);"],
  ["a list in an object", "var o = { rows: [] };", "o.rows.push(p);"],
  ["a list written into an object", "var o = {}; o.rows = [];", "o.rows.push(p);"],
  ["a list for each key", "var o = {};", "var k = p.getValue('a'); if (!o[k]) o[k] = []; o[k].push(p);"],
  ["a list for each key, made on the way", "var o = {};", "(o[p.a] = o[p.a] || []).push(p);"],
  ["a list for each key, in a variable", "var o = {};", "var l = o[p.a] || []; l.push(p); o[p.a] = l;"],
  ["a list in an object for each key", "var o = {};", "o[p.a] = o[p.a] || { n: 0, rows: [] }; o[p.a].n++; o[p.a].rows.push(p);"],
  ["a list for each key, printed and returned", "var o = {}; function all() { gs.info(JSON.stringify(o)); return o; } all();", "o[p.a] = []; o[p.a].push(p);"],
  ["a list for each key, filled by a helper", "var o = {}; function add(m, r) { m[r.a] = m[r.a] || []; m[r.a].push(r); }", "add(o, p); o[p.a].push(p);"],
  ["a list written by a logical assignment", "var o = {};", "o.rows ||= []; o.rows.push(p);"],
  ["a list pushed into a list", "var o = [];", "o.push([]); o[0].push(p);"],
  ["a list spread into a push", "var o = [];", "o.push(...[[]]); o[0].push(p);"],
  ["a list spread into a list", "var o = [...[[]]];", "o[0].push(p);"],
  ["a list concatenated into a list", "var o = [].concat([[]]);", "o[0].push(p);"],
  ["a key of an object", "var o = { a: 1 };", "for (var k in o) k.concat(p);"],
  ["the length of a list", "var o = [];", "o.length.toString(p);"],
  ["a list on an object of no name written", "var o = { a: [] };", "o[0] = []; o[p.a].push(p);"],
  ["a list in a list", "var o = [[]];", "o[0].push(p);"],
  ["a list a function returns", "function mk() { return []; }", "mk().push(p);"],
  ["a list a function returns, in a variable", "function mk() { return []; }\nvar out = mk();", "out.push(p);"],
  ["a list made from a list", "var out = [];", "out.slice().concat([1]).push(p);"],
  ["a list a filter gives", "var out = [];", "out.filter(function (x) { return x; }).indexOf(p);"],
  ["a list of a text's parts", "", "'a,b'.split(',').indexOf(p);"],
  ["a text", "", "'a'.indexOf(p);"],
  ["a text built from parts", "", "('a' + p.a).concat(p);"],
  ["a list a callback gets", "", "[[1]].forEach(function (l) { l.push(p); });"],
  [
    "a list for each key, under this by another name",
    "var o = { rows: {}, add: function (p) { var self = this; self.rows[p.a] = []; self.rows[p.a].push(p); } };",
    "o.add(p);",
  ],
  [
    "a list under this, in a callback",
    "var o = { rows: [], add: function (p) { var self = this; ['a'].forEach(function () { self.rows.push(p); }); } };",
    "o.add(p);",
  ],
  [
    "a list under this given to the callback",
    "var o = { rows: [], add: function (p) { [1].forEach(function () { this.rows.push(p); }, this); } };",
    "o.add(p);",
  ],
  ["a list written by an index", "var o = [];", "o[o.length] = 1; o.push(p);"],
  ["a list read by an index", "var o = []; for (var i = 0; i < o.length; i++) gs.info(o[i].getValue('a'));", "o.push(p);"],
  ["lists read by a loop over the keys", "var o = {}; for (var k in o) gs.info(k + o[k].length + o[k].join());", "o[p.a] = o[p.a] || []; o[p.a].push(p);"],
  [
    "lists read by a loop over their object's keys",
    "var o = {}; Object.keys(o).forEach(function (k) { gs.info(o[k].length); });",
    "o[p.a] = o[p.a] || []; o[p.a].push(p);",
  ],
  ["lists read by a loop over a list", "var o = [[], []];", "for (var l of o) l.push(p);"],
  ["lists read by a loop over an object's values", "var o = { a: [] };", "for (const l of Object.values(o)) l.push(p);"],
  ["a list for each key of a key", "var o = {};", "var k = p.a + ''; o[k] = o[k] || {}; o[k][p.b] = o[k][p.b] || []; o[k][p.b].push(p);"],
  ["a list emptied by its length", "var o = []; function flush() { o.length = 0; } flush();", "o.push(p); if (o.length > 100) flush();"],
  ["a list sorted, cut and joined", "var o = []; o.sort(function (a, b) { return a.n - b.n; }); gs.info(o.slice(0, 5).join(', '));", "o.push(p);"],
  ["lists put together", "var o = []; var all = []; all = all.concat(o); all.push(1);", "o.push(p);"],
  ["a list declared nowhere", "found = [];", "found.push(p);"],
  ["a list what map gives", "", "var l = [1].map(function (x) { return x; }); l.push(p);"],
  ["a list beside an object of handlers", "var h = { a: function (x) { KgUtil.save(x); } }; h.a(1); var o = [];", "o.push(p);"],
  [
    "a list printed, beside a member named as a method of the platform",
    "var o = { rows: [], info: 1, keys: [] }; o.keys.push(1);",
    "gs.info(o.rows); Object.keys(o); o.rows.push(p);",
  ],
  ["a list printed with its layout", "var o = { rows: [] }; function out() { gs.info(JSON.stringify(o, null, 2)); } out();", "o.rows.push(p);"],
  ["a list of an object with a method nothing calls", "var o = { rows: [], clear: function () { this.rows = []; } };", "o.rows.push(p);"],
  ["a list beside a member of its name", "var h = { o: [] }; var q = { set: function () { this.h = 1; } }; q.set();", "h.o.push(p);"],
  [
    "a list with its empty values taken out",
    "var o = { rows: [] }; gs.info(o.rows.filter(Boolean).length);",
    "o.rows.push(p); o.rows.filter(Boolean).indexOf(p);",
  ],
  ["a list made to texts", "var o = { rows: [] }; gs.info(o.rows.map(String).join());", "o.rows.push(p); o.rows.map(String).indexOf(p);"],
  [
    "a list in a script that adds a method to every list",
    "Array.prototype.last = function () { return this[this.length - 1]; }; var o = { rows: [] };",
    "o.rows.push(p);",
  ],
  ["a list beside an object read by a key", "var o = { rows: [], n: { a: 1 } }; gs.info(o.n[A4S.params.k]);", "o.rows.push(p);"],
  [
    "a list beside a method run by a name not read",
    "var o = { rows: [] }; var h = { a: function (x) { gs.info(x); } }; h[A4S.params.k](1);",
    "o.rows.push(p);",
  ],
  ["a list on the prototype of a function of the script", "function K() {}\nK.prototype.rows = [];\nvar x = new K();", "x.rows.push(p);"],
  ["a list beside a test for a prototype's member of its name", "var o = { last: [] }; if (!Array.prototype.last) gs.info(1);", "o.last.push(p);"],
  [
    "a list of an object with a text method of the script",
    "var o = { rows: [], toString: function () { return this.rows.join(); } }; gs.info('' + o);",
    "o.rows.push(p);",
  ],
  [
    "a list beside an element run by an index",
    "var o = { rows: [] }; var fs = [function (x) { return x; }]; for (var i = 0; i < fs.length; i++) gs.info(fs[i].name);",
    "o.rows.push(p);",
  ],
  ["a list in a variable a member of the global object has the name of", "var h = { o: [] }; this.h = KgUtil.all;", "h.o.push(p);"],
  ["a list tested by its type", "var o = [];", "if (typeof o === 'object' && o && !o.length) o.push(p);"],
  ["the elements of the language's functions", "", "Object.keys(p); Object.values(p);"],
].map(([what, declared, run]) => between(what, `${declared}\nfunction b(p) { ${run} }`, "b(gr);"));
OWN_RECEIVERS.push(
  between("a list given to the function", "function b(list, p) { list.push(p); }", "b([], gr);"),
  between("a list in a variable given to the function", "var out = [];\nvar b = function (list, p) { list.push(p); };", "b(out, gr);"),
  between("a list by default", "function b(p, list = []) { list.push(p); }", "b(gr);"),
  between("a list given through two functions", "function a(l, p) { l.push(p); }\nfunction b(l, p) { a(l, p); }", "b([], gr);"),
  between(
    "a list given to one of two functions",
    "function b1(l, p, more) { l.push(p); if (more) l.push(more); }\nfunction b2(l, p) { l.push(p); }",
    "(A4S.params.x ? b1 : b2)([], gr);",
  ),
  [
    "a list given to one of two functions written below",
    `${RECORD}if (gr.get('a')) {\n  (A4S.params.x ? b1 : b2)([], gr);\n  gr.update();\n}\nfunction b1(l, p, more) { l.push(p); if (more) l.push(more); }\nfunction b2(l, p) { l.push(p); }`,
  ],
  between(
    "a list given to the script's class",
    "var S = Class.create();\nS.prototype = { initialize: function (rows) { this.rows = rows; }, add: function (p) { this.rows.push(p); } };\nvar s = new S([]);",
    "s.add(gr);",
  ),
  between("a list given to a method of the script", "var o = { put: function (l, p) { l.push(p); } };", "o.put([], gr);"),
  between("a list given to a function where it is written", "", "(function (l, p) { l.push(p); })([], gr);"),
  between("a list given to a function by its inner name", "var b = function f(l, p, n) { l.push(p); if (n) f(l, p, n - 1); };", "b([], gr, 2);"),
  between(
    "a list the script's class keeps",
    "var S = Class.create();\nS.prototype = { initialize: function () { this.rows = []; this.map = {}; }, add: function (p) { this.rows.push(p); this.map[p.a] = []; this.map[p.a].push(p); }, type: 'S' };\nvar s = new S();",
    "s.add(gr);",
  ),
);

test("a write on a record nothing loaded is reported through calls, loop turns, unreadable names and the scan", () => {
  for (const [what, script] of [...REPORTED, ...UNLOADED_BETWEEN, ...PINNED]) {
    const found = findingsOf(script);
    assert.ok(found.length > 0, what);
    assert.ok(
      found.every((f) => f.resolve === "fix"),
      what,
    );
  }
});

test("a method by an unreadable name is never certain, and each record given to a function is judged", () => {
  const [found] = findingsOf(`${RECORD}gr[A4S.params.m]();`);
  assert.equal(found.certain, undefined);
  const [, script] = PINNED.find(([what]) => what.startsWith("a stored result"));
  assert.deepEqual(
    findingsOf(script).map((f) => f.message.split(" ")[0]),
    ["f.update()"],
  );
  const each = (n) =>
    `var g${n} = new GlideRecord('x_kg_item');\nfunction b${n}(o) { o.r.next(); }\nif (g${n}.get('a')) { b${n}({ r: g${n} }); g${n}.update(); }`;
  assert.equal(findingsOf([1, 2, 3].map(each).join("\n")).length, 3);
});

test("the ordinary scripts beside them are not reported", () => {
  for (const [what, script] of [...LOADED, ...KEPT_BETWEEN]) assert.deepEqual(findingsOf(script), [], what);
});

// A method bound into its own variable runs on any record it may be bound to; the calls read are
// bounded, and past the bound no load is proven.
test("a record handed to other code's method is reported whatever the method is called (FIX-315)", () => {
  for (const [what, script] of [...OTHERS_METHOD, ...GIVEN_RECEIVER]) {
    const verdict = (method) => findingsOf(script(method)).map((f) => [f.action, f.resolve, f.certain, f.line, f.message]);
    const touched = verdict("touch");
    assert.equal(touched.length, 1, what);
    for (const name of OWN_BUILT_INS) assert.deepEqual(verdict(name), touched, `${what}: ${name}`);
  }
});

/** What a value of other code goes through before the record is given to its method: each takes how it is written and gives how it is read, with what stands before. */
const CARRIERS = [
  (v, i) => [`var v${i} = ${v};`, `v${i}`],
  (v, i) => [`var o${i} = { rows: ${v} };`, `o${i}.rows`],
  (v, i) => [`var o${i} = { rows: [] };\nvar q${i} = o${i};\nq${i}.rows = ${v};`, `o${i}.rows`],
  (v, i) => [`var o${i} = {};\no${i}[A4S.params.k] = ${v};`, `o${i}[A4S.params.j]`],
  (v, i) => [`var l${i} = [];\nl${i}.push(${v});`, `l${i}[0]`],
  (v, i) => [`var l${i} = [[]].concat([${v}]);`, `l${i}.slice(1)[0]`],
  (v, i) => [`function f${i}() { return ${v}; }`, `f${i}()`],
  (v, i) => [`function f${i}(x) { return x || []; }`, `f${i}(${v})`],
  (v, i) => [`var o${i} = { rows: [], set: function (x) { var self = this; self.rows = x; } };\no${i}.set(${v});`, `o${i}.rows`],
  (v, i) => [`var r${i} = [];\nfor (var x${i} of [${v}]) r${i} = x${i};`, `r${i}`],
  (v, i) => [`var o${i} = { rows: [] };\n[${v}].forEach(function (x) { o${i}.rows = x; });`, `o${i}.rows`],
  (v, i) => [`var S${i} = Class.create();\nS${i}.prototype = { initialize: function (x) { this.rows = x; } };`, `new S${i}(${v}).rows`],
  (v) => ["", `(A4S.params.x ? [] : ${v})`],
];

test("the verdict on a value of other code is the same whatever the method is called, through any two ways it goes (FIX-315)", () => {
  const names = [...OWN_BUILT_INS];
  let at = 0;
  for (const source of ["new KgUtil()", "KgUtil.all", "KgUtil.rows()"])
    for (const first of CARRIERS)
      for (const second of CARRIERS) {
        const [before, once] = first(source, 1);
        const [after, twice] = second(once, 2);
        const verdict = (method) => findingsOf(between("", `${before}\n${after}\nfunction b(p) { ${twice}.${method}(p); }`, "b(gr);")[1]);
        const touched = verdict("touch");
        assert.equal(touched.length, 1, `${before}\n${after}\n${twice}`);
        for (const method of ["push", names[at++ % names.length], names[at++ % names.length]])
          assert.deepEqual(verdict(method), touched, `${before}\n${after}\n${twice}.${method}`);
      }
});

test("without the wrapper a variable of the top level is the global object's, which any code writes (FIX-315)", () => {
  const judged = (script, raw) => analyzeScript(script, { raw }).findings.filter((f) => f.rule === RULE).length;
  const top = (declared, run) => between("", `${declared}\nfunction b(p) { ${run} }`, "b(gr);")[1];
  for (const [declared, run] of [
    ["var h = { o: [] };", (m) => `h.o.${m}(p);`],
    ["var h = { o: [] };\nKgUtil.run();", (m) => `h.o.${m}(p);`],
    ["var g = this;\nvar h = { o: [] };\ng.h = KgUtil.all;", (m) => `h.o.${m}(p);`],
    ["let h = { o: {} };", (m) => `var k = p.a; h.o[k] = h.o[k] || []; h.o[k].${m}(p);`],
    ["function mk() { return []; }", (m) => `mk().${m}(p);`],
  ]) {
    for (const name of ["touch", ...OWN_BUILT_INS]) assert.equal(judged(top(declared, run(name)), true), 1, `raw: ${declared} ${run(name)}`);
    assert.equal(judged(top(declared, run("push")), false), 0, `wrapped: ${declared}`);
  }
  // Nor does an outer list or object lend the language's methods to another list for sure.
  const lent = (name, raw) =>
    judgeScript(`var o = {};\n(function () {\n${RECORD}gr.get('a');\nvar rows = [];\no.${name}.call(rows, gr);\n})();`, {
      flags: { write: false, allow: ["EXEC-UNMODELED"], force: false, allowProtected: false },
      raw,
      context: { protected: false },
    }).findings.filter((f) => f.rule === "WRITE-DML").length;
  for (const name of ["touch", ...OWN_BUILT_INS]) assert.equal(lent(name, true), 1, name);
  assert.equal(lent("concat", false), 0);
  // A variable of a function is no member of the global object.
  const inside = (run) => `(function () {\nvar h = { o: [] };\n${top("", run)}\n})();`;
  assert.equal(judged(inside("h.o.push(p);"), true), 0);
  assert.equal(judged(inside("h.o.touch(p);"), true), 1);
});

test("a record put in, or searched in, a list of the script's own is not handed out (FIX-315)", () => {
  for (const [what, script] of OWN_RECEIVERS) assert.deepEqual(findingsOf(script), [], what);
});

test("what other code's method run on a list may put into it does not depend on its name (FIX-315)", () => {
  const flags = { write: false, allow: ["EXEC-UNMODELED"], force: false, allowProtected: false };
  const judge = (run) => judgeScript(`${RECORD}gr.get('a');\nvar rows = [];\n${run}`, { flags, context: { protected: false } });
  for (const run of [
    (m) => `KgUtil.${m}.call(rows, gr);`,
    (m) => `KgUtil.${m}.apply(rows, [gr]);`,
    (m) => `new KgUtil().${m}.call(rows, gr);`,
    (m) => `KgUtil.prototype.${m}.call(rows, gr);`,
    (m) => `var o = { ${m}: KgUtil.save };\no.${m}.call(rows, gr);`,
    (m) => `var o = {};\nKgUtil.fill(o);\no.${m}.call(rows, gr);`,
    (m) => `var o = {};\nvar all = [];\nArray.prototype.push.call(all, o);\nKgUtil.fill(all);\no.${m}.call(rows, gr);`,
    (m) => `var q = {};\nKgUtil.fill(q);\nvar o = q;\no.${m}.call(rows, gr);`,
    (m) => `var o = {};\nKgUtil.fill(Object.freeze(o));\no.${m}.call(rows, gr);`,
    (m) => `var o = {};\nvar q = o;\nKgUtil.fill(q);\no.${m}.call(rows, gr);`,
    (m) => `var o = {};\nvar q;\nq = o;\nKgUtil.fill(q);\no.${m}.call(rows, gr);`,
    ...[
      "KgUtil.fill(o.reverse());",
      "KgUtil.fill(o.sort());",
      "KgUtil.fill(o.fill(1));",
      "function g() { return o.valueOf(); }\nKgUtil.later(g);",
      "KgUtil.fill(o.copyWithin(0, 1));",
      "KgUtil.fill(o.reverse.call(o));",
      "var q = o.sort().reverse();\nKgUtil.fill(q);",
      "o.save = KgUtil.fill;\no.save();",
      "o.save = KgUtil.fill;\n(o.save)();",
      "o.save = KgUtil.fill;\no.save``;",
      "o.save = function () { KgUtil.fill(this); };\no.save();",
      "o[A4S.params.k]();",
      "o.join = KgUtil.fill;\no.join();",
      "o.forEach(function (x, i, l) { KgUtil.fill(l); });",
      "o.forEach(function (x, ...l) { KgUtil.fill(l); });",
      "o.forEach(function () { KgUtil.fill(arguments); });",
      "function f(x, i, l) { KgUtil.fill(l); }\no.forEach(f);",
      "var f = function (x) { gs.info(x); };\nf = KgUtil.fill;\no.forEach(f);",
      "o.map(KgUtil.fill);",
      "o.flatMap(KgUtil.fill);",
      "o.map(fill);",
      "function each(f) { o.forEach(f); }\neach(KgUtil.fill);",
      "function each(f, a, b) { o.forEach(f); }\neach(KgUtil.fill, 1, 2);",
      "try { throw KgUtil.fill; } catch (f) { o.forEach(f); }",
      "class F {}\no.forEach(F);",
      "this.Boolean = KgUtil.fill;\no.filter(Boolean);",
      "o.filter(KgUtil.fill);",
      "o.reduce(function (a, x, i, l) { KgUtil.fill(l); }, 0);",
      "KgUtil.extend(o.__proto__);",
      "KgUtil.extend(o.constructor.prototype);",
      "o.toString = function () { KgUtil.fill(this); };\ngs.info('' + o);",
    ].map((use) => (m) => `var o = [];\n${use}\no.${m}.call(rows, gr);`),
    (m) => `var o = { get a() { return this; } };\nKgUtil.fill(o.a);\no.${m}.call(rows, gr);`,
    (m) => `var o = {};\nJSON.stringify(o, KgUtil.fill);\no.${m}.call(rows, gr);`,
    (m) => `var o = {};\nKgUtil.fill.call(o);\no.${m}.call(rows, gr);`,
    (m) => `var o = {};\no[A4S.params.k] = KgUtil.save;\no.${m}.call(rows, gr);`,
    (m) => `({ [A4S.params.k]: KgUtil.save }).${m}.call(rows, gr);`,
    (m) => `({ ...KgUtil.all }).${m}.call(rows, gr);`,
    (m) => `var o = { ...KgUtil.all };\no.${m}.call(rows, gr);`,
    (m) => `KgUtil.save.call(rows);\nrows.${m}.call(rows, gr);`,
    (m) => `KgUtil.save.call(rows);\nrows.${m}.apply(rows, [gr]);`,
    (m) => `KgUtil.save.call(rows);\nrows.${m}(gr);`,
  ]) {
    for (const name of ["touch", ...OWN_BUILT_INS]) {
      const verdict = judge(run(name));
      assert.equal(verdict.decision, "block", run(name));
      assert.ok(
        verdict.findings.some((f) => f.rule === "WRITE-DML" || f.rule === "WRITE-UNRESOLVED-TABLE"),
        run(name),
      );
    }
  }
  // A list keeps its own method where that runs on the list itself, also after other code had the list.
  const more = judge("KgUtil.fill(rows);\nrows.push.apply(rows, [1]);\nKgUtil.see(gr);");
  assert.deepEqual(
    more.findings.filter((f) => f.rule.startsWith("WRITE-")),
    [],
  );
  // A list's own method puts in only what it is made to.
  for (const run of [
    "[].concat.call(rows, gr);",
    "Array.prototype.indexOf.call(rows, gr);",
    "[].splice.call(rows, gr);",
    "var o = {}; o.concat.call(rows, gr);",
    "var o = {}; JSON.stringify(o, null, 2); Object.keys(o); for (var k in o); o.concat.call(rows, gr);",
    ...[
      "o.push(1); o.pop(); gs.info(o.length + o.join() + o.indexOf(1));",
      "o.sort(function (a, b) { return a - b; });",
      "o.sort().reverse(); gs.info(o.sort().join());",
      "o.forEach(function (x, i) { gs.info(i + x); });",
      "o.map((x) => x.a).forEach((x) => gs.info(x));",
      "function f(x) { gs.info(x); } o.forEach(f);",
      "var f = function (x) { gs.info(x); }; o.forEach(f);",
      "var f; f = function (x) { gs.info(x); }; o.forEach(f);",
      "gs.info(o.filter(Boolean).length + o.map(String).join());",
      "gs.info(o.reduce(function (a, x) { return a + x; }, 0));",
      "o.push.apply(o, [1, 2]); o[o.length - 1] === 1;",
      "function g() { return arguments.length; } g(1); o.forEach(function (x) { gs.info(x); });",
    ].map((use) => `var o = [];\n${use}\no.concat.call(rows, gr);`),
  ]) {
    const dml = (more) => judge(run + more).findings.filter((f) => f.rule === "WRITE-DML").length;
    assert.deepEqual([dml("\nKgUtil.save.call(rows);"), dml("")], [0, 0], run);
  }
});

test("the runs of a method bound into its own variable are bounded, fail closed", () => {
  const script = (calls) =>
    `${RECORD}var o = new GlideRecord('x_kg_item');\nvar f = o.initialize;\nf = f.bind(gr);\nif (gr.get('a')) gr.update();\n${rows(calls, () => "f();")}`;
  assert.deepEqual(findingsOf(script(MAX_UNBOUND_RUNS)), []);
  const past = findingsOf(script(MAX_UNBOUND_RUNS + 1));
  assert.equal(past.length, 1);
  assert.equal(past[0].certain, undefined);
});

test("a test of the record at the write lifts the finding of a correct script, as the message says", () => {
  for (const [what, make] of LIFTED) {
    const [found, ...more] = findingsOf(make(() => ""));
    assert.ok(found && more.length === 0 && found.certain === undefined, what);
    assert.match(found.message, /test \w+\.isValidRecord\(\) right before the call: that counts as a load\.$/, what);
    assert.deepEqual(findingsOf(make((name) => `if (${name}.isValidRecord()) `)), [], what);
  }
  // Where another function may unload the record at any time no test is proven, so none is named.
  const other = findingsOf(`${RECORD}function load(id) { return gr.get(id); }\nfunction save(p) { p.update(); }\nif (load('a')) gr.update();\nsave(gr);`).find(
    (f) => f.message.startsWith("gr."),
  );
  assert.doesNotMatch(other.message, /right before the call/);
});

test("the calls given a list the record is kept in are bounded, fail closed", () => {
  const script = (calls) => `${RECORD}function z(p) { p.next(); }\nvar a = [gr];\nif (gr.get('a')) gr.update();\n${rows(calls, () => "z.apply(null, a);")}`;
  assert.deepEqual(findingsOf(script(MAX_LIST_RUNS)), []);
  assert.equal(findingsOf(script(MAX_LIST_RUNS + 1)).length, 1);
});

test("the search for a parameter's record under other names is bounded, fail closed", () => {
  // Every record is unloaded by a function of its own and may go to every parameter.
  const script = (n) =>
    `${rows(n, (i) => `var g${i} = new GlideRecord('x_kg_item');\nfunction u${i}() { g${i}.next(); }\nfunction s${i}(p) { if (p.get('a')) p.update(); }`)}\nvar H = {${rows(n, (i) => `m${i}: s${i},`)}};\n${rows(n, (i) => `H[A4S.params.k](g${i});`)}`;
  assert.deepEqual(findingsOf(script(20)), []);
  const n = Math.ceil(Math.sqrt(MAX_SHARED_WORK));
  assert.ok(findingsOf(script(n)).length > 0);
});

/** What grows, how many findings it has, and the script. */
const GROWING = [
  [
    "names of one function by the arguments of its call",
    () => 1,
    (n) => RECORD + "function s0(p){p.a=1;}\n" + rows(n, (i) => `var s${i + 1}=s${i};`) + `\ns${n}(${"gr,".repeat(n)} gr);\ngr.update();`,
  ],
  [
    "names of one function by its parameters",
    () => 1,
    (n) =>
      RECORD +
      `function s0(${rows(n, (i) => `p${i},`)} q){q.a=1;}\n` +
      rows(n, (i) => `var s${i + 1}=s${i};`) +
      `\ns${n}(${"gr,".repeat(n)} gr);\ngr.update();`,
  ],
  [
    "methods by the arguments of a call of any",
    () => 1,
    (n) => RECORD + `var H = {${rows(n, (i) => `m${i}: function(p){p.a=1;},`)}};\nH[A4S.params.k](${"gr,".repeat(n)} gr);\ngr.update();`,
  ],
  [
    "functions of a list by the calls of any",
    () => 0,
    (n) => RECORD + `var F = [${"function(p){p.a=1;},".repeat(n)}];\nif (gr.get('a')) { ${rows(n, (i) => `F[${i}](gr),`)} 0; gr.update(); }`,
  ],
  [
    "callbacks by the functions that run them",
    () => 0,
    (n) => RECORD + rows(n, (i) => `function w${i}(f, p){f(p, gr);}\nw${i}(function(q){q.a=1;}, gr);`) + "\nif (gr.get('a')) gr.update();",
  ],
  [
    "pairs of parameters through a chain of functions",
    () => 1,
    (n) => RECORD + rows(n, (i) => `function s${i}(a,b){s${i + 1}(a,b);}`) + `\nfunction s${n}(a,b){a.next();b.update();}\nif (gr.get('a')) s0(gr,gr);`,
  ],
  [
    "classes made one from another",
    () => 1,
    (n) =>
      RECORD +
      "var S0=Class.create();\nS0.prototype={initialize:function(p){p.next();}};\n" +
      rows(n, (i) => `var S${i + 1}=Class.create();\nS${i + 1}.prototype=Object.extendsObject(S${i},{});`) +
      `\nif (gr.get('a')) { new S${n}(gr); gr.update(); }`,
  ],
  [
    "functions bound one from another",
    () => 1,
    (n) => RECORD + "function s0(a,p){p.next();}\n" + rows(n, (i) => `var s${i + 1}=s${i}.bind(null,1);`) + `\nif (gr.get('a')) { s${n}(gr); gr.update(); }`,
  ],
  [
    "binds of one function in one expression",
    undefined,
    (n) => RECORD + `function b(p){p.next();}\nif (gr.get('a')) { b${".bind(null)".repeat(n)}(gr); gr.update(); }`,
  ],
  [
    "records in one list by its calls",
    (n) => n,
    (n) => RECORD + `function z(p){p.next();}\nvar a=[${"gr,".repeat(n)}];\n` + rows(n, () => "if (gr.get('a')) { z.apply(null,a); gr.update(); }"),
  ],
  [
    "records kept by a function and unloaded later",
    () => 1,
    (n) =>
      "var k;\nfunction t(p){if(!k){k=p;return;} k.update();}\n" +
      rows(n, (i) => `var g${i}=new GlideRecord('x_kg_item');\nif (g${i}.get('a')) t(g${i});\ng${i}.next();`),
  ],
  ["functions", () => 0, (n) => RECORD + rows(n, (i) => `function s${i}(p){p.update();}\nif (gr.get('a')) s${i}(gr);`)],
  ["calls of one function", () => 0, (n) => RECORD + "function s(p){p.update();}\n" + rows(n, (i) => `if (gr.get('a${i}')) s(gr);`)],
  [
    "records given to one function",
    () => 0,
    (n) => "function s(p){p.update();}\n" + rows(n, (i) => `var g${i} = new GlideRecord('x_kg_item');\nif (g${i}.get('a')) s(g${i});`),
  ],
  [
    "a chain of functions that ends in a write",
    () => 0,
    (n) => RECORD + rows(n, (i) => `function s${i}(p){s${i + 1}(p);}`) + `\nfunction s${n}(p){p.update();}\nif (gr.get('a')) s0(gr);`,
  ],
  [
    "a chain of functions that ends in an unload",
    () => 1,
    (n) => RECORD + rows(n, (i) => `function s${i}(p){s${i + 1}(p);}`) + `\nfunction s${n}(p){p.initialize();}\nif (gr.get('a')) { s0(gr); gr.update(); }`,
  ],
  [
    "unloading calls between loads and writes",
    () => 0,
    (n) => RECORD + "function z(p){p.initialize();}\n" + rows(n, () => `if (gr.get('a')) { gr.update(); z(gr); }`),
  ],
  [
    "functions that call each other in a ring",
    (n) => n,
    (n) => RECORD + rows(n, (i) => `function s${i}(k){ if (!gr.get(k)) return; s${(i + 1) % n}(k); gr.update(); }`) + "\ns0('a');",
  ],
  [
    "calls of the write's own function",
    (n) => n,
    (n) => RECORD + `function s(k){ if (!gr.get(k)) return;\n${rows(n, (i) => `s('b${i}');\ngr.update();`)} }\ns('a');`,
  ],
  [
    "aliases kept from an earlier turn",
    (n) => n,
    (n) =>
      "var a0;\n" +
      rows(n, (i) => `var a${i};`) +
      "\nfor (var i=0;i<2;i++){ var gr = new GlideRecord('x_kg_item');\n" +
      rows(n, (i) => `if (i==${i}) a${i} = gr;\nif (gr.get('a')) a${i}.update();`) +
      "}",
  ],
  [
    "writes on one such alias",
    (n) => n,
    (n) => "var a;\nfor (var i=0;i<2;i++){ var gr = new GlideRecord('x_kg_item'); if (i==0) a = gr;\n" + rows(n, () => `if (gr.get('a')) a.update();`) + "}",
  ],
  ["calls of a bound method", (n) => n, (n) => RECORD + "var f = gr.next.bind(gr);\n" + rows(n, () => `if (gr.get('a')) { f(); gr.update(); }`)],
  ["bound methods", (n) => n, (n) => RECORD + rows(n, (i) => `var f${i} = gr.next.bind(gr);\nif (gr.get('a')) { f${i}(); gr.update(); }`)],
  ["bound methods handed on", (n) => n, (n) => RECORD + rows(n, () => `if (gr.get('a')) { [1].forEach(gr.next.bind(gr)); gr.update(); }`)],
  ["methods by an unreadable name", (n) => n, (n) => RECORD + rows(n, () => `if (gr.get('a')) { gr[A4S.params.m](); gr.update(); }`)],
  [
    "calls that may run each of many functions",
    () => 0,
    (n) => RECORD + "var H = {" + rows(n, (i) => `m${i}: function(p){p.update();},`) + "};\n" + rows(n, () => `if (gr.get('a')) H[A4S.params.k](gr);`),
  ],
  ["parameters", () => 1, (n) => RECORD + `function s(${rows(n, (i) => `p${i},`)} q){q.update();}\n` + `s(${rows(n, () => "gr,")} gr);`],
  [
    "a chain of names of one function",
    () => 0,
    (n) => RECORD + "function s0(p){p.update();}\n" + rows(n, (i) => `var s${i + 1} = s${i};`) + `\nif (gr.get('a')) s${n}(gr);`,
  ],
  [
    "a conditional argument, past the depth read (fail closed)",
    () => 1,
    (n) => RECORD + "function s(p){p.update();}\n" + `if (gr.get('a')) s(${"c ? gr : ".repeat(n)}gr);`,
  ],
  [
    "calls nested in each other",
    undefined,
    (n) => RECORD + "function s(p){p.x=1; return p;}\n" + `if (gr.get('a')) { ${"s(".repeat(n)}gr${")".repeat(n)}; gr.update(); }`,
  ],
  ["functions nested in each other", undefined, (n) => RECORD + "if (gr.get('a')) {" + "(function(p){".repeat(n) + "p.update();" + "})(gr);".repeat(n) + "}"],
  // FIX-315: what a receiver may be is read once, whatever asks for it.
  [
    "lists by key, each an alias of the one before",
    () => 0,
    (n) =>
      between(
        "",
        "var o0 = {};\n" +
          rows(n, (i) => `var o${i + 1} = o${i}; o${i + 1}[A4S.params.k] = [];`) +
          "\nfunction b(p) { " +
          rows(n, (i) => `o${i}[p.a].push(p);`) +
          " }",
        "b(gr);",
      )[1],
  ],
  [
    "lists by key, each put in and read many times",
    () => 0,
    (n) => between("", "var o = {};\nfunction b(p) {\n" + rows(n, () => "o[p.a] = o[p.a] || []; o[p.a].push(p);") + "\n}", "b(gr);")[1],
  ],
  [
    "lists under one name, on many objects",
    () => 0,
    (n) =>
      between(
        "",
        rows(n, (i) => `var o${i} = { rows: [] }; function b${i}(p) { o${i}.rows.push(p); }`),
        "b0(gr);",
      )[1],
  ],
  [
    "a list given through many functions",
    () => 0,
    (n) => between("", "function b0(l, p) { l.push(p); }\n" + rows(n, (i) => `function b${i + 1}(l, p) { b${i}(l, p); l.push(p); }`), `b${n}([], gr);`)[1],
  ],
  [
    "a list given by many calls, with many arguments",
    undefined,
    (n) => between("", `function b(l, p, ${rows(n, (i) => `q${i},`)} z) { l.push(p); }`, rows(n, () => "b([], gr);") + `\nb([], gr, ${"1,".repeat(n)} 1);`)[1],
  ],
  [
    "lists each made from the one before",
    () => 0,
    (n) =>
      between(
        "",
        "var o = { r0: [] };\n" +
          rows(n, (i) => `o.r${i + 1} = o.r${i}.concat(o.r${i}, [1]);`) +
          "\nfunction b(p) { " +
          rows(n, (i) => `o.r${i}.push(p);`) +
          " }",
        "b(gr);",
      )[1],
  ],
  [
    "objects of many members that may be one",
    () => 0,
    (n) =>
      between(
        "",
        "var q = {};\n" + rows(n, (i) => `var o${i} = { a${i}: [] }; q.x = o${i};`) + "\nfunction b(p) { " + rows(n, (i) => `q.x.a${i}.push(p);`) + " }",
        "b(gr);",
      )[1],
  ],
  [
    "the methods of many lists run on one",
    () => 0,
    (n) => between("", "var l = [];\n" + rows(n, (i) => `var o${i} = []; o${i}.concat.call(l, 1); l.concat(1);`) + "\nKgUtil.save.call(l);", "")[1],
  ],
  ["the scan's loads and writes", (n) => n, (n) => UNPARSED + RECORD + rows(n, () => `gr.query();\n(gr).next();\ngr.update();`)],
  ["the scan's writes on records made in place", (n) => n, (n) => UNPARSED + rows(n, () => `new GlideRecord('x_kg_item').deleteRecord();`)],
  ["parentheses on the scan", () => 1, (n) => UNPARSED + "(".repeat(n) + "new GlideRecord('x_kg_item')" + ")".repeat(n) + ".deleteRecord();"],
  ["makers never closed, on the scan", () => 0, (n) => UNPARSED + rows(n, () => `new GlideRecord(`)],
];

test("following them is linear in the script, and deep nesting is safe", () => {
  for (const [what, count, make] of GROWING) {
    const [small, large] = [100, 1_600];
    const result = assertLinear(findingsOf, make, [small, large], 8, what);
    if (count) assert.equal(result.length, count(large), what);
  }
});
