// CORR-UPDATE-UNLOADED across calls, loop turns, methods by an unreadable name and the text scan
// (FIX-252). The bypass suite's UNLOADED_FOLLOWED rows hold the forms the item names; here: their
// variants, the ordinary scripts beside them that stay unreported, the bound of the runs of a method
// bound into its own variable, and the cost.
import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeScript } from "../../build/analyzer/index.js";
import { MAX_LIST_RUNS, MAX_SHARED_WORK, MAX_TWINS, MAX_UNBOUND_RUNS } from "../../build/analyzer/rules/correctness.js";
import { MAX_ARGUMENTS } from "../../build/analyzer/rules/own-calls.js";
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
