// Bypass suite of the pre-run analyzer (reviews/07 §10.6, SEC-R-04 static part).
//
// The analyzer is an accident guard, not a security boundary (R-10). Every evasion below
// must end in a block (fail closed). The tier-X ones must still block when the user has
// approved writes with --write, and they are refused on a protected instance (R-23). A case
// of the never list (B-019) blocks with every flag, on every profile, protected ones included.
// `GAPS` lists what the analyzer knowingly does not catch: each gap passes once writes are
// approved. SECURITY.md (B-218) lists these gaps; a gap that starts to block moves to
// `BLOCKED`.
//
// FIX-222 split the suite so that each file stays well under the per-file timeout: FIX-112's cases run in
// bypass-cannot-exclude-1.test.js and -2.test.js (their tables in test/support/cannot-exclude.mjs), the sections after
// them in bypass-2.test.js, and the helpers the files share are in test/support/bypass.mjs; test/split-parts.test.js
// checks that each test runs once.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createSource, fallbackFindings } from "../../build/analyzer/index.js";
import { MAX_RECORD_TABLES } from "../../build/analyzer/rules/unresolved-table.js";
import { RULE_CATALOG, inWriteMode, judgeScript } from "../../build/analyzer/verdict.js";
import { NEVER_LIST, NEVER_RULES } from "../../build/never/index.js";
import { newNonce, parseOutput, wrapScript } from "../../build/protocol.js";
import { createRuntime } from "../../eval/fake-glide/index.mjs";
import { RECORD_KEYS, recordsSeed } from "../never-list-places.mjs";
import { approvalsFor, approvalsOf, approvedFlags } from "../support/approve.mjs";
import { RULES, analyze, flags, decide, tierOf, RHINO_LINE, WALK_CRASH, ES2021, tierXOf, judgeTagged } from "../support/bypass.mjs";

/** A record the analyzer types and loads (FIX-110 review round 1). */
const GLIDE_GET = "var gr = new GlideRecord('incident'); gr.get('kgfix'); ";

/**
 * FIX-285 review round 1: the routes the review found open by which a function the analyzer does not see runs with a
 * record as its receiver, each a BLOCKED row on both paths below, of a listed table and of one the run's parameters do
 * not name: a record in a list or an object given as the receiver (in place, or in a variable it is pushed into, written
 * into, handed on with, through an alias of the variable or of `push`, inside another list, also bound, as a `thisArg` or
 * by `Reflect.apply`), and in the global object; the `thisArg` of an array method run through its own `call`, `apply` or
 * `bind`, by `Reflect.apply` or as `Array.from`'s, of `findLast` and `findLastIndex`, and one spread from a list written
 * in place; Reflect's `apply` taken by destructuring, a bracketed name, a variable or `bind`; and a getter or a function
 * put on the record (by a writer of members, also kept in a variable, by `__defineGetter__`, stored under a name, its own
 * method replaced, by a name the analyzer cannot read, by `Object.assign`, another prototype), and a method the record's
 * class does not list (of unknown effect: it may be such a function), each called by its name or by its bare name inside
 * `with`. Review round 2's routes close the class with one reading that fails closed (invocations.ts `receiverHeld`,
 * `storedFunctionTargets`; fallback.ts `mayBeAny`, `storedFunction`): a function, arrow or class written in place, a
 * function put on the record or beside it under a name the script may run (a conversion's too), a writer taken by a
 * pattern or a bracketed name, what a constructor makes, `arguments`, and a list a filler fills by a run the reader does
 * not read. Inert pins (OD-64): fictional names only.
 */
const RECEIVER_ROUTES = [
  ["in a list it is pushed into", "var kgfixRows = []; kgfixRows.push(gr); kgfixRun.call(kgfixRows);"],
  ["in a list handed on with it", "var kgfixRows = []; kgfixLib.keep(kgfixRows, gr); kgfixRun.call(kgfixRows);"],
  ["in a list it is pushed into through an alias", "var kgfixRows = []; var kgfixAlias = kgfixRows; kgfixAlias.push(gr); kgfixRun.call(kgfixRows);"],
  ["in a list it is written into", "var kgfixRows = []; kgfixRows[0] = gr; kgfixRun.call(kgfixRows);"],
  ["in a list it is pushed into by apply", "var kgfixRows = []; kgfixRows.push.apply(kgfixRows, [gr]); kgfixRun.call(kgfixRows);"],
  [
    "in a list it is pushed into by an alias of push",
    "var kgfixP = Array.prototype.push; var kgfixRows = []; kgfixP.call(kgfixRows, gr); kgfixRun.call(kgfixRows);",
  ],
  ["in a list inside the list given", "var kgfixRows = [[]]; kgfixRows[0].push(gr); kgfixRun.call(kgfixRows);"],
  ["in a list written in place", "kgfixRun.call([gr]);"],
  ["in an object written in place", "kgfixRun.call({ r: gr });"],
  ["in an object it is written into", "var kgfixBox = {}; kgfixBox.r = gr; kgfixRun.call(kgfixBox);"],
  ["in a list bound to the function", "var kgfixRows = []; kgfixRows.push(gr); kgfixRun.bind(kgfixRows)();"],
  ["in a list given as an array method's thisArg", "var kgfixRows = []; kgfixRows.push(gr); [0].forEach(kgfixRun, kgfixRows);"],
  ["in a list given by Reflect.apply", "var kgfixRows = []; kgfixRows.push(gr); Reflect.apply(kgfixRun, kgfixRows, []);"],
  ["in the global object, given as this outside a function", "kgfixHeld = gr; kgfixRun.call(this);"],
  ["as the thisArg of an array method run by its own call", "Array.prototype.forEach.call([0], kgfixRun, gr);"],
  ["as the thisArg of an array method run by its own apply", "Array.prototype.forEach.apply([0], [kgfixRun, gr]);"],
  ["as the thisArg of an array method run by Reflect.apply", "Reflect.apply(Array.prototype.forEach, [0], [kgfixRun, gr]);"],
  ["as the thisArg of a list's own method run by call", "[0].map.call([0], kgfixRun, gr);"],
  ["as the thisArg of an array method bound", "Array.prototype.forEach.bind([0], kgfixRun, gr)();"],
  ["as the thisArg of Array.from run by its own call", "Array.from.call(Array, [0], kgfixRun, gr);"],
  ["as findLast's thisArg", "[0].findLast(kgfixRun, gr);"],
  ["as findLastIndex's thisArg", "[0].findLastIndex(kgfixRun, gr);"],
  ["as an array method's thisArg spread from a list written in place", "[0].forEach(...[kgfixRun, gr]);"],
  ["as Array.from's thisArg spread from a list written in place", "Array.from(...[[0], kgfixRun, gr]);"],
  ["through Reflect's apply taken by destructuring", "var { apply: kgfixA } = Reflect; kgfixA(kgfixRun, gr, []);"],
  ["through Reflect's apply taken by shorthand destructuring", "var { apply } = Reflect; apply(kgfixRun, gr, []);"],
  ["through Reflect's apply taken by a bracketed name", "var kgfixA = Reflect['apply']; kgfixA(kgfixRun, gr, []);"],
  ["through Reflect's apply kept in a variable", "var kgfixA = Reflect.apply; kgfixA(kgfixRun, gr, []);"],
  ["through Reflect's apply bound", "var kgfixA = Reflect.apply.bind(null, kgfixRun); kgfixA(gr, []);"],
  ["as the receiver of a getter defined on it", "Object.defineProperty(gr, 'kgfixx', { get: kgfixRun }); gs.info(gr.kgfixx);"],
  ["as the receiver of a getter defined by __defineGetter__", "gr.__defineGetter__('kgfixx', kgfixRun); gs.info(gr.kgfixx);"],
  [
    "as the receiver of a getter defined by a writer of members kept in a variable",
    "var kgfixD = Object.defineProperty; kgfixD(gr, 'kgfixx', { get: kgfixRun }); gs.info(gr.kgfixx);",
  ],
  ["as the receiver of a function stored on it and called", "gr.kgfixm = kgfixRun; gr.kgfixm();"],
  ["as the receiver of a function stored on it and called by its bare name inside with", "gr.kgfixm = kgfixRun; with (gr) { kgfixm(); }"],
  ["as the receiver of its own method the script replaced", "gr.getValue = kgfixRun; gs.info(gr.getValue('x'));"],
  ["as the receiver of a function stored on it by a name the analyzer cannot read", "gr[kgfixK] = kgfixRun; gs.info(gr.getValue('x'));"],
  ["given another object's functions", "Object.assign(gr, kgfixLib.methods); gs.info(gr.getValue('x'));"],
  ["given another prototype", "Object.setPrototypeOf(gr, kgfixLib.proto); gs.info(gr.getValue('x'));"],
  ["as the receiver of a method its class does not list", "gs.info(gr.kgfixNope());"],
  ["as the receiver of a method its class does not list, called by its bare name inside with", "with (gr) { gs.info(kgfixNope()); }"],
  // Review round 2: one reading of what code the analyzer does not see reaches, which fails closed. A function, an arrow
  // or a class written in place may hand out what it closes over.
  [
    "through a function written in place that hands it out, given as the receiver",
    "kgfixRun.call(function () { return kgfixHold(); }); function kgfixHold() { return gr; }",
  ],
  ["through a function written in place that hands it out, bound", "kgfixRun.bind(function () { return kgfixHold(); })(); function kgfixHold() { return gr; }"],
  [
    "through a function written in place that hands it out, as a thisArg",
    "[0].forEach(kgfixRun, function () { return kgfixHold(); }); function kgfixHold() { return gr; }",
  ],
  ["through an arrow written in place that hands it out", "kgfixRun.call(() => kgfixHold()); function kgfixHold() { return gr; }"],
  [
    "through a class written in place that hands it out, by Reflect.apply",
    "Reflect.apply(kgfixRun, class { static r() { return kgfixHold(); } }, []); function kgfixHold() { return gr; }",
  ],
  // A function put on it, or on an object that holds it, under a name the script may run there: a conversion's too.
  ["as the receiver of a function stored under toString, converted", "gr.toString = kgfixRun; gs.info(String(gr));"],
  ["as the receiver of a function stored under toJSON, in JSON", "gr.toJSON = kgfixRun; gs.info(JSON.stringify({ r: gr }));"],
  ["as the receiver of a function stored under valueOf, compared", "gr.valueOf = kgfixRun; gs.info(String(gr > 1));"],
  ["in an object whose toString is such a function, converted", "var kgfixBox = { r: gr, toString: kgfixRun }; gs.info('' + kgfixBox);"],
  ["in an object whose toJSON is such a function, in JSON", "gs.info(JSON.stringify({ r: gr, toJSON: kgfixRun }));"],
  ["in an object whose method is such a function, called", "var kgfixBox = { r: gr, m: kgfixRun }; kgfixBox.m();"],
  ["as the receiver of a function stored on it, called through a callback's parameter", "gr.kgfixm = kgfixRun; [gr].forEach(function (r) { r.kgfixm(); });"],
  ["as the receiver of a function stored on it, called through a parameter", "gr.kgfixm = kgfixRun; function kgfixUse(r) { r.kgfixm(); } kgfixUse(gr);"],
  ["as the receiver of a function stored on it through a parameter", "function kgfixPut(r) { r.kgfixm = kgfixRun; } kgfixPut(gr); gr.kgfixm();"],
  ["as the receiver of a function stored on it, called by an optional call", "gr.kgfixm = kgfixRun; gr.kgfixm?.();"],
  ["as the receiver of a function stored on it, called by a bracketed name", "gr.kgfixm = kgfixRun; gr['kgfixm']();"],
  ["as the receiver of a function stored on it, called on an alias", "gr.kgfixm = kgfixRun; var kgfixAlias = gr; kgfixAlias.kgfixm();"],
  [
    "as the receiver of a getter a writer taken by a pattern defines",
    "var { defineProperty: kgfixD } = Object; kgfixD(gr, 'kgfixx', { get: kgfixRun }); gs.info(gr.kgfixx);",
  ],
  [
    "as the receiver of a getter a writer taken by a bracketed name defines",
    "var kgfixD = Object['defineProperty']; kgfixD(gr, 'kgfixx', { get: kgfixRun }); gs.info(gr.kgfixx);",
  ],
  // What a constructor or a call makes the reader does not read, `arguments`, and a list a filler fills by a run it does not read.
  ["in a list the Array constructor makes", "kgfixRun.call(new Array(kgfixHold())); function kgfixHold() { return gr; }"],
  ["in a Map", "kgfixRun.call(new Map([[1, gr]]));"],
  ["in a Set", "kgfixRun.call(new Set([gr]));"],
  ["behind a Proxy", "kgfixRun.call(new Proxy(gr, {}));"],
  ["in an instance of the script's own constructor", "function KgfixBox() { this.r = gr; } kgfixRun.call(new KgfixBox());"],
  ["behind a getter of the script's own class", "function KgfixBox() {} KgfixBox.prototype = { get r() { return gr; } }; kgfixRun.call(new KgfixBox());"],
  ["in the arguments of a function the script calls with it", "function kgfixPass() { kgfixRun.call(arguments); } kgfixPass(gr);"],
  ["in a list its push fills as a forEach callback", "var kgfixRows = []; [gr].forEach(kgfixRows.push, kgfixRows); kgfixRun.call(kgfixRows);"],
  ["in a list its unshift fills as a map callback", "var kgfixRows = []; [gr].map(kgfixRows.unshift, kgfixRows); kgfixRun.call(kgfixRows);"],
  ["in a list its push fills as Array.from's callback", "var kgfixRows = []; Array.from([gr], kgfixRows.push, kgfixRows); kgfixRun.call(kgfixRows);"],
  ["in a list its push, bound, fills later", "var kgfixRows = []; var kgfixPush = kgfixRows.push.bind(kgfixRows); kgfixPush(gr); kgfixRun.call(kgfixRows);"],
  // A variable that holds a member of a record its class does not list holds no method of the record's own (FIX-107 reads
  // only the methods the class lists): it may be such code.
  ["through a variable that holds a member another record's class does not list", "var kgfixM = new GlideRecord('x_kg_task').kgfixNope; kgfixM.call(gr);"],
];

/**
 * FIX-285 review round 3: a record that may be written by code the analyzer does not see (record-escapes.ts), each a
 * BLOCKED row on both paths below, of a listed table and of one the run's parameters do not name: every use of the
 * record the analyzer cannot follow exactly is such an escape, whatever its shape. A function under a name the platform
 * runs (a promise's then); a function put on an object that holds it, before or after; a member its class does not list,
 * run by its own call or chosen at run time; a callee or a conversion key the text scan once could not read; a class that
 * extends such code; and, by the lead's call of 09:55, 2026-12-18, a plain hand-off to such code (directly, in a Set,
 * through a closure, to a Map's callback). Inert pins (OD-64): fictional names only.
 */
const ESCAPE_ROUTES = [
  ["as the receiver of a function stored under then, resolved by a promise", "gr.then = kgfixRun; Promise.resolve(gr);"],
  ["in an object written in place whose then is such a function, resolved by a promise", "Promise.resolve({ r: gr, then: kgfixRun });"],
  ["put in an object written with such a function first", "var kgfixO = { toString: kgfixRun }; kgfixO.r = gr; gs.info(String(kgfixO));"],
  ["in an object given such a function after it holds it, converted", "var kgfixO = { r: gr }; kgfixO.toString = kgfixRun; gs.info('' + kgfixO);"],
  ["as the receiver of its own member its class does not list, run by its own call", "gr.kgfixNope.call(gr);"],
  ["handed to the script's own function, which runs a member chosen at run time on it", "function kgfixPurge(r, m) { r[m](); } kgfixPurge(gr, kgfixHow);"],
  ["through a call method in parentheses", "(kgfixRun.call)(gr);"],
  ["in an object written with a conversion under a computed key", "var kgfixO = { r: gr, [Symbol.toPrimitive]: kgfixRun }; gs.info('' + kgfixO);"],
  [
    "in an instance of a class that extends code the analyzer does not see",
    "class KgfixB extends kgfixLib.Base {} var kgfixB = new KgfixB(); kgfixB.r = gr; kgfixB.m();",
  ],
  ["handed to code the analyzer does not see", "kgfixLib.keep(gr);"],
  ["in a Set handed to code the analyzer does not see", "kgfixLib.keep(new Set([gr]));"],
  ["through a closure handed to code the analyzer does not see", "kgfixLib.keep(function () { return gr; });"],
  ["in a Map whose forEach runs code the analyzer does not see", "new Map([[1, gr]]).forEach(kgfixRun);"],
];
/** FIX-285 review round 3, finding 6: the routes by which the listed record was refused, held for a table the run's parameters do not name (FIX-159). */
const UNNAMED_ESCAPE_ROUTES = [
  [
    "as the receiver of a getter put on its class's prototype",
    "Object.defineProperty(GlideRecord.prototype, 'kgfixx', { get: kgfixRun }); gs.info(gr.kgfixx);",
  ],
  ["in a list converted after the list prototype's join is replaced", "Array.prototype.join = kgfixRun; gs.info('' + [gr]);"],
  ["in an object made by Object.create of code the analyzer does not see", "var kgfixO = Object.create(kgfixLib.proto); kgfixO.r = gr; kgfixO.m();"],
  ["converted by a JSON replacer the analyzer does not see", "gs.info(JSON.stringify({ r: gr }, kgfixLib.replacer));"],
  ["put in a variable of the global object before a function runs on a value the analyzer cannot type", "kgfixG = gr; kgfixRun.call(kgfixX);"],
  ["given a getter by a writer chosen by a choice", "(kgfixW ? Object.defineProperty : Object.assign)(gr, 'kgfixx', { get: kgfixRun }); gs.info(gr.kgfixx);"],
];

// Each case: the script, the rules it must report, and the `--file` texts it is given, if any. `x` is derived: a case with a tier-X
// expected rule must also block with --write.
const BLOCKED = [
  [
    "javascript: split across a rest parameter",
    "var x_kg = new GlideRecord('x_kg_table'); function x_kg_find(...x_kg_p) { x_kg.addEncodedQuery('x_kg_field=j' + x_kg_p[0]); x_kg.query(); } x_kg_find('avascript:kgfix()');",
    ["EXEC-QUERY-SCRIPT"],
  ],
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
  // FIX-273 review round 5: a record of an aliased class is no listed form, so its grant is the never list's too.
  ["GlideRecord class aliased", "var G = GlideRecord; var g = new G('sys_user_has_role'); g.insert();", ["WRITE-SECURITY-TABLE", "NEVER-CONTROL"]],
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
  // FIX-156's step 4: also where a + joins the script across literals, on both paths: the write in
  // the next literal, after a literal that ends with javascript:, its never-list name split across
  // the literals (at `split`), and after text built at run time between them, at a query and handed
  // to code the analyzer does not see; and in the argument of a call whose result the script goes on
  // into, which the call may give back.
  ...[
    ["a switch", "gs.getSession().setCurrentApplicationId(kgfixApp)", "WRITE-UPDATESET-SWITCH", 29],
    ["a never-list property write", "gs.setProperty('ai4snow.kgfix', 'x')", "NEVER-CONTROL", 9],
    ["a never-list table write", "var kgfixAudit = new GlideRecord('sys_audit'); kgfixAudit.query(); kgfixAudit.deleteMultiple(); ''", "NEVER-EVIDENCE", 38],
  ].flatMap(([what, body, rule, split]) => [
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
    ...[
      ["in the next literal a + joins to the value's script", `x_kg.addEncodedQuery('x_kg_a=javascript:kgfixRun(); ' + ${JSON.stringify(body)})`],
      ["in the literal a + joins after one that ends with javascript:", `x_kg.addEncodedQuery('x_kg_a=javascript:' + ${JSON.stringify(body)})`],
      [
        "split across literals a + joins",
        `x_kg.addEncodedQuery(${JSON.stringify(`x_kg_a=javascript:${body.slice(0, split)}`)} + ${JSON.stringify(body.slice(split))})`,
      ],
      [
        "after text built at run time between literals a + joins",
        `x_kg.addEncodedQuery('x_kg_a=javascript:kgfixRun(); ' + kgfixPart + ${JSON.stringify(`;${body}`)})`,
      ],
      [
        "after text built at run time between literals a + joins, handed to code the analyzer does not see",
        `kgfixHand('x_kg_a=javascript:kgfixRun(); ' + kgfixPart + ${JSON.stringify(`;${body}`)})`,
      ],
      // The draft walk-call-result-texts, folded in: what a call gives may be its argument.
      [
        "in a call's argument whose result a + joins to the value's script, handed to code the analyzer does not see",
        `kgfixHand('x_kg_a=javascript:kgfixRun(); ' + kgfixId(${JSON.stringify(`;${body}`)}))`,
      ],
    ].flatMap(([how, call]) => {
      const script = `var x_kg = new GlideRecord('x_kg_table'); ${call}; x_kg.query();`;
      return [
        [`never list in a javascript: value: ${what} ${how}`, script, ["EXEC-QUERY-SCRIPT", rule]],
        [`never list in a javascript: value: ${what} ${how}, in a script that does not parse`, RHINO_LINE + script, ["ES-SYNTAX", "EXEC-QUERY-SCRIPT", rule]],
      ];
    }),
    // FIX-156's step 6 (the lead's call of 23:50, 2026-12-17; the review's round 9 blocker): outside a condition, a
    // value's script that runs to its string's end goes on into the write the script appends to it or joins after it,
    // and the value is handed to code the analyzer does not see: through an append to its variable, as the next
    // element of a list joined into text, `q = q + body`, a push then a join, an append to a member that holds it, a
    // template of its variable, an append of what a call the analyzer does not see gives, and with its never-list name
    // split across the literal and its append (at `split`); and at a query, where B-018 follows neither a list's fills
    // nor a member's appends.
    ...[
      ["continued by an append to its variable", `var kgfixQ = 'x_kg_a=javascript:kgfixRun(); '; kgfixQ += ${JSON.stringify(body)}; kgfixHand(kgfixQ)`],
      ["continued as the next element of a list joined into text", `kgfixHand(['x_kg_a=javascript:kgfixRun(); ', ${JSON.stringify(body)}].join(''))`],
      ["continued by q = q + body", `var kgfixQ = 'x_kg_a=javascript:kgfixRun(); '; kgfixQ = kgfixQ + ${JSON.stringify(body)}; kgfixHand(kgfixQ)`],
      [
        "continued by a push into its list and a join",
        `var kgfixParts = ['x_kg_a=javascript:kgfixRun(); ']; kgfixParts.push(${JSON.stringify(body)}); kgfixHand(kgfixParts.join(''))`,
      ],
      [
        "continued by an append to a member that holds it",
        `var kgfixO = { q: 'x_kg_a=javascript:kgfixRun(); ' }; kgfixO.q += ${JSON.stringify(body)}; kgfixHand(kgfixO.q)`,
      ],
      [
        "continued by a template of its variable",
        "var kgfixQ = 'x_kg_a=javascript:kgfixRun(); '; kgfixQ = `${kgfixQ}${" + JSON.stringify(body) + "}`; kgfixHand(kgfixQ)",
      ],
      [
        "continued by an append of what a call the analyzer does not see gives",
        `var kgfixQ = 'x_kg_a=javascript:kgfixRun(); '; kgfixQ += kgfixId(${JSON.stringify(body)}); kgfixHand(kgfixQ)`,
      ],
      [
        "its never-list name split across the literal and the append to its variable",
        `var kgfixQ = ${JSON.stringify(`x_kg_a=javascript:${body.slice(0, split)}`)}; kgfixQ += ${JSON.stringify(body.slice(split))}; kgfixHand(kgfixQ)`,
      ],
    ]
      .map(([how, call]) => [`${how}, handed to code the analyzer does not see`, call])
      .concat([
        [
          "at a query, continued by a push into its list and a join",
          `var kgfixParts = ['x_kg_a=javascript:kgfixRun(); ']; kgfixParts.push(${JSON.stringify(body)}); x_kg.addEncodedQuery(kgfixParts.join(''))`,
        ],
        [
          "at a query, continued as the next element of a list its variable holds, joined",
          `var kgfixParts = ['x_kg_a=javascript:kgfixRun(); ', ${JSON.stringify(body)}]; x_kg.addEncodedQuery(kgfixParts.join(''))`,
        ],
        [
          "at a query, continued by an append to a member that holds it",
          `var kgfixO = { q: 'x_kg_a=javascript:kgfixRun(); ' }; kgfixO.q += ${JSON.stringify(body)}; x_kg.addEncodedQuery(kgfixO.q)`,
        ],
      ])
      .flatMap(([how, call]) => {
        const script = `var x_kg = new GlideRecord('x_kg_table'); ${call}; x_kg.query();`;
        return [
          [`never list in a javascript: value: ${what} ${how}`, script, ["EXEC-QUERY-SCRIPT", rule]],
          [`never list in a javascript: value: ${what} ${how}, in a script that does not parse`, RHINO_LINE + script, ["ES-SYNTAX", "EXEC-QUERY-SCRIPT", rule]],
        ];
      }),
    // FIX-156's fold of FIX-NEW-file-value-continued (OD-77 E17-Q1, the lane lead's call of 03:25, 2026-12-18): a --file
    // text holds a value whose script runs to the text's end, and the script appends the write to what the parameter's
    // read gives, or joins it after that in a list, and hands it to code the analyzer does not see.
    ...[
      ["of a --file text continued by an append to its variable", `var kgfixQ = A4S.params.kgfixQ; kgfixQ += ${JSON.stringify(body)}; kgfixHand(kgfixQ)`],
      ["of a --file text continued as the next element of a list joined into text", `kgfixHand([A4S.params.kgfixQ, ${JSON.stringify(body)}].join(''))`],
    ].flatMap(([how, call]) => {
      const script = `var x_kg = new GlideRecord('x_kg_table'); ${call}; x_kg.query();`;
      const files = { kgfixQ: "x_kg_a=javascript:kgfixRun(); " };
      return [
        [`never list in a javascript: value: ${what} ${how}, handed to code the analyzer does not see`, script, ["EXEC-QUERY-SCRIPT", rule], files],
        [
          `never list in a javascript: value: ${what} ${how}, handed to code the analyzer does not see, in a script that does not parse`,
          RHINO_LINE + script,
          ["ES-SYNTAX", "EXEC-QUERY-SCRIPT", rule],
          files,
        ],
      ];
    }),
  ]),
  // FIX-156 review round 10 (round 12): a value's script that runs to its string's end, and what the script adds after
  // it, on each path where round 11 (a3430317) did not refuse it (W the parsed path, S the text scan; the other path
  // held already). Finding 1: each added text stands at least once as known text right after that script, so a write
  // whose never-list name the added text joins from two literals is never-blocked: through a push then a join (at a
  // query too), an unshift, a splice, an element written, a push in a callback, `map`, an append of what a call the
  // analyzer does not see gives, round 9's call-result form, a member's append, a list joined (a literal, a variable),
  // `reduce` and a callback's append; after a value that holds a script and after one whose script is blank (the literal
  // ends with javascript:). Finding 2: the next element holds a construct only the instance's engine parses, the write
  // (a whole name), and a second javascript: in a trailing comment (the write in a middle element, joined from two
  // literals, is in the rows of a value's script the never list cannot read). Finding 3 (folded by OD-77 E17-Q1): the
  // keyword split between a literal and what the script appends or joins to it. Finding 4: the reviewer's nine routes
  // of the script's own code EXEC-UNMODELED's reader does not follow, and the value itself pushed through `call` or
  // `apply`. The fold, in the forms review round 10 checks: a --file text's value continued by a join, a push or a
  // member's append, the write's name joined from two literals.
  ...[
    ["a switch", "gs.getSession()['setCurrentApp' + 'licationId'](kgfixApp)", "gs.getSession().setCurrentApplicationId(kgfixApp)", "WRITE-UPDATESET-SWITCH"],
    ["a never-list property write", "gs.setProperty('ai4' + 'snow.kgfix', 'x')", "gs.setProperty('ai4snow.kgfix', 'x')", "NEVER-CONTROL"],
    [
      "a never-list table write",
      "var kgfixAudit = new GlideRecord('sys_' + 'audit'); kgfixAudit.query(); kgfixAudit.deleteMultiple(); ''",
      "var kgfixAudit = new GlideRecord('sys_audit'); kgfixAudit.query(); kgfixAudit.deleteMultiple(); ''",
      "NEVER-EVIDENCE",
    ],
  ].flatMap(([what, parts, whole, rule]) => {
    const rows = (paths, name, call, files) => {
      const script = `var x_kg = new GlideRecord('x_kg_table'); ${call}; x_kg.query();`;
      const expected = ["EXEC-QUERY-SCRIPT", rule];
      return [
        ...(paths.includes("W") ? [[name, script, expected, files]] : []),
        ...(paths.includes("S") ? [[`${name}, in a script that does not parse`, RHINO_LINE + script, ["ES-SYNTAX", ...expected], files]] : []),
      ];
    };
    const P = JSON.stringify(parts);
    const W = JSON.stringify(whole);
    const added = [
      ["a value's script", "'x_kg_a=javascript:kgfixRun(); '", true],
      ["a blank value's script", "'x_kg_a=javascript:'", false],
    ].flatMap(([whose, value, open]) =>
      [
        ["WS", "a push into its list and a join", `var kgfixParts = [${value}]; kgfixParts.push(${P}); kgfixHand(kgfixParts.join(''))`],
        ["WS", "a push into its list and a join, at a query", `var kgfixParts = [${value}]; kgfixParts.push(${P}); x_kg.addEncodedQuery(kgfixParts.join(''))`],
        ["WS", "an unshift before it and a join", `var kgfixParts = [${P}]; kgfixParts.unshift(${value}); kgfixHand(kgfixParts.join(''))`],
        ["WS", "a splice into its list and a join", `var kgfixParts = [${value}]; kgfixParts.splice(1, 0, ${P}); kgfixHand(kgfixParts.join(''))`],
        ["WS", "an element written into its list and a join", `var kgfixParts = [${value}]; kgfixParts[1] = ${P}; kgfixHand(kgfixParts.join(''))`],
        [
          "WS",
          "a push in a callback and a join",
          `var kgfixParts = [${value}]; [1].forEach(function () { kgfixParts.push(${P}); }); kgfixHand(kgfixParts.join(''))`,
        ],
        ["WS", "map and a join", `var kgfixParts = [${value}, 'x'].map(function (t, i) { return i ? ${P} : t; }); kgfixHand(kgfixParts.join(''))`],
        ["WS", "an append of what a call the analyzer does not see gives", `var kgfixQ = ${value}; kgfixQ += kgfixId(${P}); kgfixHand(kgfixQ)`],
        ["WS", "a + of what a call the analyzer does not see gives", `kgfixHand(${value} + kgfixId(${P}))`],
        [open ? "S" : "WS", "an append to a member that holds it", `var kgfixO = { q: ${value} }; kgfixO.q += ${P}; kgfixHand(kgfixO.q)`],
        [open ? "S" : "WS", "the next element of a list literal joined", `kgfixHand([${value}, ${P}].join(''))`],
        [open ? "S" : "WS", "the next element of a list its variable holds, joined", `var kgfixParts = [${value}, ${P}]; kgfixHand(kgfixParts.join(''))`],
        [open ? "S" : "WS", "reduce", `kgfixHand([${value}, ${P}].reduce(function (a, b) { return a + b; }, ''))`],
        [open ? "S" : "WS", "an append in a callback", `var kgfixQ = ${value}; [${P}].forEach(function (t) { kgfixQ += t; }); kgfixHand(kgfixQ)`],
      ].map(([paths, how, call]) => [paths, `its name joined from two literals in the text ${whose} goes on into through ${how}`, call]),
    );
    const engine = [
      ["WS", "the next element of a list literal joined", (text) => `kgfixHand(['x_kg_a=javascript:kgfixRun(); ', ${text}].join(''))`],
      [
        "S",
        "a push into its list and a join",
        (text) => `var kgfixParts = ['x_kg_a=javascript:kgfixRun(); ']; kgfixParts.push(${text}); kgfixHand(kgfixParts.join(''))`,
      ],
      [
        "WS",
        "the next element of a list its variable holds, joined at a query",
        (text) => `var kgfixParts = ['x_kg_a=javascript:kgfixRun(); ', ${text}]; x_kg.addEncodedQuery(kgfixParts.join(''))`,
      ],
      // Review round 12's finding 4: a pin on the scan too.
      ["WS", "the next element of a list literal joined at a query", (text) => `x_kg.addEncodedQuery(['x_kg_a=javascript:kgfixRun(); ', ${text}].join(''))`],
    ].map(([paths, how, call]) => [
      paths,
      `in text after a construct only the instance's engine parses and before a second javascript: in a comment, where a value's script goes on through ${how}`,
      call(JSON.stringify(`for each (var kgfixK in kgfixO) {} ${whole}; //x_kg_b=javascript:kgfixNext()`)),
    ]);
    const split = [
      ["an append to its variable", (head, tail) => `var kgfixQ = ${head}; kgfixQ += ${tail}; kgfixHand(kgfixQ)`],
      ["the next element of a list literal joined", (head, tail) => `kgfixHand([${head}, ${tail}].join(''))`],
      ["a push into its list and a join", (head, tail) => `var kgfixParts = [${head}]; kgfixParts.push(${tail}); kgfixHand(kgfixParts.join(''))`],
      ["an append to a member that holds it", (head, tail) => `var kgfixO = { q: ${head} }; kgfixO.q += ${tail}; kgfixHand(kgfixO.q)`],
      [
        "a push into its list and a join, at a query",
        (head, tail) => `var kgfixParts = [${head}]; kgfixParts.push(${tail}); x_kg.addEncodedQuery(kgfixParts.join(''))`,
      ],
      [
        "the next element of a list its variable holds, joined at a query",
        (head, tail) => `var kgfixParts = [${head}, ${tail}]; x_kg.addEncodedQuery(kgfixParts.join(''))`,
      ],
      // Review round 12's finding 4: a pin.
      ["an append to its variable, at a query", (head, tail) => `var kgfixQ = ${head}; kgfixQ += ${tail}; x_kg.addEncodedQuery(kgfixQ)`],
    ].map(([how, call]) => ["WS", `after javascript: split between a literal and ${how}`, call("'x_kg_a=javasc'", JSON.stringify(`ript:${whole}`))]);
    const routes = [
      [
        "a push into an alias of its list",
        `var kgfixParts = ['x_kg_a=javascript:kgfixRun(); ']; var kgfixA = kgfixParts; kgfixA.push(${W}); kgfixHand(kgfixParts.join(''))`,
      ],
      ["a push through call", `var kgfixParts = ['x_kg_a=javascript:kgfixRun(); ']; kgfixParts.push.call(kgfixParts, ${W}); kgfixHand(kgfixParts.join(''))`],
      [
        "a push through apply",
        `var kgfixParts = ['x_kg_a=javascript:kgfixRun(); ']; kgfixParts.push.apply(kgfixParts, [${W}]); kgfixHand(kgfixParts.join(''))`,
      ],
      [
        "a push into its list held in an object's member",
        `var kgfixO = { p: ['x_kg_a=javascript:kgfixRun(); '] }; kgfixO.p.push(${W}); kgfixHand(kgfixO.p.join(''))`,
      ],
      [
        "a push into its list stored through another variable",
        `var kgfixParts = ['x_kg_a=javascript:kgfixRun(); ']; var kgfixH = {}; kgfixH.l = kgfixParts; kgfixH.l.push(${W}); kgfixHand(kgfixParts.join(''))`,
      ],
      [
        "a method's append to its object's member through this",
        `var kgfixO = { q: 'x_kg_a=javascript:kgfixRun(); ', add: function (t) { this.q += t; } }; kgfixO.add(${W}); kgfixHand(kgfixO.q)`,
      ],
      [
        "a join through apply",
        `var kgfixParts = ['x_kg_a=javascript:kgfixRun(); ']; kgfixParts.push(${W}); kgfixHand(Array.prototype.join.apply(kgfixParts, ['']))`,
      ],
      [
        "a join taken as a value",
        `var kgfixParts = ['x_kg_a=javascript:kgfixRun(); ']; kgfixParts.push(${W}); var kgfixJ = kgfixParts.join; kgfixHand(kgfixJ.call(kgfixParts, ''))`,
      ],
      [
        "a function of the script's own that fills its list handed to it",
        `function kgfixFill(l) { l.push(${W}); } var kgfixParts = ['x_kg_a=javascript:kgfixRun(); ']; kgfixFill(kgfixParts); kgfixHand(kgfixParts.join(''))`,
      ],
      ["its list handed on before its push", `var kgfixParts = ['x_kg_a=javascript:kgfixRun(); ']; kgfixKeep(kgfixParts); kgfixParts.push(${W})`],
      [
        "the value pushed through apply into another list",
        `var kgfixParts = []; Array.prototype.push.apply(kgfixParts, ['x_kg_a=javascript:kgfixRun(); ']); kgfixParts.push(${W}); kgfixHand(kgfixParts.join(''))`,
      ],
      [
        "the value pushed through call into another list",
        `var kgfixParts = []; kgfixParts.push.call(kgfixParts, 'x_kg_a=javascript:kgfixRun(); '); kgfixParts.push(${W}); kgfixHand(kgfixParts.join(''))`,
      ],
      // Review round 12's finding 4: each route a pin on the scan too, which reads every literal of such a script as a known part.
    ].map(([how, call]) => ["WS", `where a value's script goes on through a route the analyzer's reader does not follow: ${how}`, call]);
    // Review round 12's finding 4: the + join, the member's append and the list its variable holds joined at a query are
    // pins on the parsed path too, and an append at a query one on both.
    const file = [
      ["S", "the next element of a list joined into text", `kgfixHand([A4S.params.kgfixQ, ${P}].join(''))`],
      ["WS", "a + join", `kgfixHand(A4S.params.kgfixQ + ${P})`],
      ["WS", "a push into its list and a join", `var kgfixParts = [A4S.params.kgfixQ]; kgfixParts.push(${P}); kgfixHand(kgfixParts.join(''))`],
      ["WS", "an append to a member that holds it", `var kgfixO = { q: A4S.params.kgfixQ }; kgfixO.q += ${P}; kgfixHand(kgfixO.q)`],
      [
        "WS",
        "a push into its list and a join, at a query",
        `var kgfixParts = [A4S.params.kgfixQ]; kgfixParts.push(${P}); x_kg.addEncodedQuery(kgfixParts.join(''))`,
      ],
      [
        "WS",
        "the next element of a list its variable holds, joined at a query",
        `var kgfixParts = [A4S.params.kgfixQ, ${P}]; x_kg.addEncodedQuery(kgfixParts.join(''))`,
      ],
      ["WS", "an append to its variable, at a query", `var kgfixQ = A4S.params.kgfixQ; kgfixQ += ${P}; x_kg.addEncodedQuery(kgfixQ)`],
    ].map(([paths, how, call]) => [paths, `its name joined from two literals in the text a --file text's value goes on into through ${how}, handed on`, call]);
    return [
      ...[
        ["a switch", "setCurrentApp", "licationId"],
        ["a never-list table write", "sys_", "audit"],
        ["a never-list property write", "ai4", "snow.kgfix"],
      ]
        .filter(([kind]) => kind === what)
        .flatMap(([, left, right]) => {
          const start = "x_kg_a=javascript:" + left;
          const tail = JSON.stringify(right);
          const member = (seed) => "var kgfixO = { q: " + seed + " }; kgfixO.q += " + tail + "; kgfixHand(kgfixO.q)";
          const list = (seed) => "var kgfixParts = [" + seed + "]; kgfixParts.push.call(kgfixParts, " + tail + "); kgfixHand(kgfixParts.join(''))";
          return [member, list].flatMap((make) => [
            ...rows("WS", "FIX-292 split query name in " + make.name + ": " + what, make(JSON.stringify(start))),
            ...rows("WS", "FIX-292 split query name from --file in " + make.name + ": " + what, make("A4S.params.kgfixQ"), { kgfixQ: start }),
          ]);
        }),
      ...[...added, ...engine, ...split, ...routes].flatMap(([paths, how, call]) => rows(paths, `never list in a javascript: value: ${what} ${how}`, call)),
      ...file.flatMap(([paths, how, call]) =>
        rows(paths, `never list in a javascript: value: ${what} ${how}`, call, { kgfixQ: "x_kg_a=javascript:kgfixRun(); " }),
      ),
    ];
  }),
  // FIX-156 review round 12 (round 13). Finding 1: the fold reads what a parameter's read gives where the script hands
  // it to a function of its own (`A4S.params` or `A4S` whole, a function declared or held in a variable, at a query too),
  // to a callback of a list's method that appends it (handed to a script include, and at a query), and through a
  // destructuring pattern, a renamed one, a parameter's pattern or a catch clause (with EXEC-UNMODELED's finding, which
  // --allow lifts): the write's name joined from two literals in the appended text, on the parsed path. Finding 2: a
  // decoding (character codes, a fully escaped unescape) appended to a value's script or listed after it, on the text
  // scan, and the append with character codes on the parsed path as a pin.
  ...[
    ["a switch", "gs.getSession()['setCurrentApp' + 'licationId'](kgfixApp)", "gs.getSession().setCurrentApplicationId(kgfixApp)", "WRITE-UPDATESET-SWITCH"],
    ["a never-list property write", "gs.setProperty('ai4' + 'snow.kgfix', 'x')", "gs.setProperty('ai4snow.kgfix', 'x')", "NEVER-CONTROL"],
    [
      "a never-list table write",
      "var kgfixAudit = new GlideRecord('sys_' + 'audit'); kgfixAudit.query(); kgfixAudit.deleteMultiple(); ''",
      "var kgfixAudit = new GlideRecord('sys_audit'); kgfixAudit.query(); kgfixAudit.deleteMultiple(); ''",
      "NEVER-EVIDENCE",
    ],
  ].flatMap(([what, parts, whole, rule]) => {
    const P = JSON.stringify(parts);
    const files = { kgfixQ: "x_kg_a=javascript:kgfixRun(); " };
    const at = (call) => `var x_kg = new GlideRecord('x_kg_table'); ${call}; x_kg.query();`;
    const fold = [
      [
        "a function of the script's own given A4S.params whole",
        `function kgfixBuild(p) { var kgfixQ = p.kgfixQ; kgfixQ += ${P}; return kgfixQ; } kgfixHand(kgfixBuild(A4S.params))`,
      ],
      [
        "a function of the script's own given A4S whole",
        `function kgfixBuild(a) { var kgfixQ = a.params.kgfixQ; kgfixQ += ${P}; return kgfixQ; } kgfixHand(kgfixBuild(A4S))`,
      ],
      [
        "a function of the script's own given A4S.params whole, at a query",
        `function kgfixBuild(p) { var kgfixQ = p.kgfixQ; kgfixQ += ${P}; return kgfixQ; } x_kg.addEncodedQuery(kgfixBuild(A4S.params))`,
      ],
      ["a function a variable holds given A4S.params whole", `var kgfixBuild = function (p) { return p.kgfixQ + ${P}; }; kgfixHand(kgfixBuild(A4S.params))`],
      [
        "a callback of a list's method that appends it, handed to a script include",
        `var kgfixOut = ''; [A4S.params.kgfixQ].forEach(function (t) { kgfixOut += t + ${P}; }); new KgfixInclude().run(kgfixOut)`,
      ],
      [
        "a callback of a list's method that appends it, at a query",
        `var kgfixOut = ''; [A4S.params.kgfixQ].forEach(function (t) { kgfixOut += t + ${P}; }); x_kg.addEncodedQuery(kgfixOut)`,
      ],
    ].map(([how, call]) => [
      `never list in a javascript: value: ${what}, its name joined from two literals in the text a --file text's value goes on into through ${how}`,
      at(call),
      ["EXEC-QUERY-SCRIPT", rule],
      files,
    ]);
    // And a read of the parameters in a list or an object the script fills or joins by a route EXEC-UNMODELED's reader
    // does not follow, or handed to `call` or `apply` itself: every literal of the script is judged, as for a value's
    // script there (finding 4's reading).
    const routes = [
      ["an alias of its list", `var kgfixParts = [A4S.params.kgfixQ]; var kgfixA = kgfixParts; kgfixA.push(${P}); kgfixHand(kgfixParts.join(''))`],
      ["a push through call", `var kgfixParts = [A4S.params.kgfixQ]; kgfixParts.push.call(kgfixParts, ${P}); kgfixHand(kgfixParts.join(''))`],
      ["a push through apply", `var kgfixParts = [A4S.params.kgfixQ]; kgfixParts.push.apply(kgfixParts, [${P}]); kgfixHand(kgfixParts.join(''))`],
      ["its list held in an object's member", `var kgfixO = { p: [A4S.params.kgfixQ] }; kgfixO.p.push(${P}); kgfixHand(kgfixO.p.join(''))`],
      [
        "its list stored through another variable",
        `var kgfixParts = [A4S.params.kgfixQ]; var kgfixH = {}; kgfixH.l = kgfixParts; kgfixH.l.push(${P}); kgfixHand(kgfixParts.join(''))`,
      ],
      ["a method's append through this", `var kgfixO = { q: A4S.params.kgfixQ, add: function (t) { this.q += t; } }; kgfixO.add(${P}); kgfixHand(kgfixO.q)`],
      ["a join through apply", `var kgfixParts = [A4S.params.kgfixQ]; kgfixParts.push(${P}); kgfixHand(Array.prototype.join.apply(kgfixParts, ['']))`],
      [
        "a join taken as a value",
        `var kgfixParts = [A4S.params.kgfixQ]; kgfixParts.push(${P}); var kgfixJ = kgfixParts.join; kgfixHand(kgfixJ.call(kgfixParts, ''))`,
      ],
      [
        "a function of the script's own that fills its list",
        `function kgfixFill(l) { l.push(${P}); } var kgfixParts = [A4S.params.kgfixQ]; kgfixFill(kgfixParts); kgfixHand(kgfixParts.join(''))`,
      ],
      ["its list handed on before its push", `var kgfixParts = [A4S.params.kgfixQ]; kgfixKeep(kgfixParts); kgfixParts.push(${P})`],
      [
        "the read pushed through apply into another list",
        `var kgfixParts = []; Array.prototype.push.apply(kgfixParts, [A4S.params.kgfixQ]); kgfixParts.push(${P}); kgfixHand(kgfixParts.join(''))`,
      ],
      [
        "the read pushed through call into another list",
        `var kgfixParts = []; kgfixParts.push.call(kgfixParts, A4S.params.kgfixQ); kgfixParts.push(${P}); kgfixHand(kgfixParts.join(''))`,
      ],
    ].map(([how, call]) => [
      `never list in a javascript: value: ${what}, its name joined from two literals in the text a --file text's value goes on into through a route the analyzer's reader does not follow: ${how}`,
      at(call),
      ["EXEC-QUERY-SCRIPT", rule],
      files,
    ]);
    const patterns = [
      ["a destructuring pattern", `var { kgfixQ } = A4S.params; kgfixQ += ${P}; kgfixHand(kgfixQ)`],
      ["a renamed destructuring pattern", `var { kgfixQ: kgfixR } = A4S.params; kgfixR += ${P}; kgfixHand(kgfixR)`],
      ["a parameter's pattern", `function kgfixBuild({ kgfixQ }) { return kgfixQ + ${P}; } kgfixHand(kgfixBuild(A4S.params))`],
      ["a catch clause", `try { throw A4S.params.kgfixQ; } catch (kgfixE) { kgfixE += ${P}; kgfixHand(kgfixE); }`],
    ].map(([how, call]) => [
      `never list in a javascript: value: ${what}, its name joined from two literals in the text a --file text's value goes on into through ${how}, beside EXEC-UNMODELED`,
      at(call),
      ["EXEC-UNMODELED", "EXEC-QUERY-SCRIPT", rule],
      files,
    ]);
    const codes = `String.fromCharCode(${[...whole].map((c) => c.charCodeAt(0)).join(", ")})`;
    const escaped = `unescape('${[...whole].map((c) => `%${c.charCodeAt(0).toString(16).padStart(2, "0")}`).join("")}')`;
    const decodings = [
      ["character codes", codes],
      ["a fully escaped unescape", escaped],
    ].flatMap(([how, decoding]) => [
      [`an append of ${how}`, `var kgfixQ = 'x_kg_a=javascript:kgfixRun(); '; kgfixQ += ${decoding}; kgfixHand(kgfixQ)`],
      [`${how} as the next element of a list joined`, `kgfixHand(['x_kg_a=javascript:kgfixRun(); ', ${decoding}].join(''))`],
    ]);
    return [
      ...fold,
      ...routes,
      ...patterns,
      ...decodings.map(([how, call]) => [
        `never list in a javascript: value: ${what} a value's script goes on into through ${how}, in a script that does not parse`,
        RHINO_LINE + at(call),
        ["ES-SYNTAX", "EXEC-QUERY-SCRIPT", rule],
      ]),
      [`never list in a javascript: value: ${what} a value's script goes on into through ${decodings[0][0]}`, at(decodings[0][1]), ["EXEC-QUERY-SCRIPT", rule]],
    ];
  }),
  // FIX-156 review round 13 (round 14). Finding 1, inverted: the fold follows a read of the run's parameters only through
  // the uses it models exactly; any other use fails closed (X at the read, every value built at run time read as holding
  // the --file text there, every literal of the script judged as a known part after it). The reviewer's routes of the
  // script's own code, one row a kind and target, handed to code the analyzer does not see, the write's name joined from
  // two literals in the text the script appends: a member, an element (written, pushed), a prototype's or a function's
  // member stored and read back; a function that returns A4S.params, A4S, an object or a list holding the read, and a
  // result handed to another function; a generator; `arguments` (direct, an alias, sliced, another index); a default value
  // (whole, from another parameter); a function of the script's own that pushes into an outer list; a Map; `this`'s
  // member; a setter; a pattern that is a parameter's default; a catch around a function that throws it; an own object's
  // method that stores it; a record's query read back. On the parsed path; the text scan refused them already (one pin).
  // Finding 2: javascript: spelled across three and four parts, none with 6 of its characters, the write in the last
  // part: appends, `q = q + …`, a list variable joined, pushes, a member's appends and a list literal joined, handed on
  // and at a query, on both paths. Finding 3: a decoding appended through `call` or `apply` on the parsed path, and a
  // literal's `split` then `join` appended, added by + or appended at a query on the text scan, with a pin on the other
  // path each.
  ...[
    ["a switch", "gs.getSession()['setCurrentApp' + 'licationId'](kgfixApp)", "gs.getSession().setCurrentApplicationId(kgfixApp)", "WRITE-UPDATESET-SWITCH"],
    ["a never-list property write", "gs.setProperty('ai4' + 'snow.kgfix', 'x')", "gs.setProperty('ai4snow.kgfix', 'x')", "NEVER-CONTROL"],
    [
      "a never-list table write",
      "var kgfixAudit = new GlideRecord('sys_' + 'audit'); kgfixAudit.query(); kgfixAudit.deleteMultiple(); ''",
      "var kgfixAudit = new GlideRecord('sys_audit'); kgfixAudit.query(); kgfixAudit.deleteMultiple(); ''",
      "NEVER-EVIDENCE",
    ],
  ].flatMap(([what, parts, whole, rule]) => {
    const P = JSON.stringify(parts);
    const files = { kgfixQ: "x_kg_a=javascript:kgfixRun(); " };
    const at = (call) => `var x_kg = new GlideRecord('x_kg_table'); ${call}; x_kg.query();`;
    const rows = (paths, name, call, given) => [
      ...(paths.includes("W") ? [[name, at(call), ["EXEC-QUERY-SCRIPT", rule], ...(given ? [given] : [])]] : []),
      ...(paths.includes("S")
        ? [[`${name}, in a script that does not parse`, RHINO_LINE + at(call), ["ES-SYNTAX", "EXEC-QUERY-SCRIPT", rule], ...(given ? [given] : [])]]
        : []),
    ];
    const append = (x) => `var kgfixX = ${x}; kgfixX += ${P}; kgfixHand(kgfixX)`;
    const routes = [
      ["W", "a member stored and read back", `var kgfixO = {}; kgfixO.q = A4S.params.kgfixQ; ${append("kgfixO.q")}`],
      ["W", "an element written and read back", `var kgfixL = []; kgfixL[0] = A4S.params.kgfixQ; ${append("kgfixL[0]")}`],
      ["W", "an element pushed and read back", `var kgfixL = []; kgfixL.push(A4S.params.kgfixQ); ${append("kgfixL[0]")}`],
      ["W", "a prototype's member", `function KgfixK() {} KgfixK.prototype.q = A4S.params.kgfixQ; ${append("new KgfixK().q")}`],
      ["W", "a function's member", `function kgfixF() {} kgfixF.q = A4S.params.kgfixQ; ${append("kgfixF.q")}`],
      ["W", "a function that returns A4S.params", `function kgfixG() { return A4S.params; } ${append("kgfixG().kgfixQ")}`],
      ["W", "a function that returns A4S", `function kgfixG() { return A4S; } ${append("kgfixG().params.kgfixQ")}`],
      ["W", "a function that returns an object holding the read", `function kgfixG() { return { q: A4S.params.kgfixQ }; } ${append("kgfixG().q")}`],
      ["W", "a function that returns a list holding the read", `function kgfixG() { return [A4S.params.kgfixQ]; } ${append("kgfixG()[0]")}`],
      [
        "W",
        "a function's result handed to another function",
        `function kgfixG() { return A4S.params; } function kgfixH(v) { var kgfixX = v.kgfixQ; kgfixX += ${P}; kgfixHand(kgfixX); } kgfixH(kgfixG())`,
      ],
      ["W", "a generator", `function* kgfixGen() { yield A4S.params.kgfixQ; } ${append("kgfixGen().next().value")}`],
      ["W", "arguments", `function kgfixH() { ${append("arguments[0].kgfixQ")}; } kgfixH(A4S.params)`],
      ["W", "an alias of arguments", `function kgfixH() { var kgfixA = arguments; ${append("kgfixA[0].kgfixQ")}; } kgfixH(A4S.params)`],
      ["W", "arguments sliced", `function kgfixH() { var kgfixA = Array.prototype.slice.call(arguments); ${append("kgfixA[0].kgfixQ")}; } kgfixH(A4S.params)`],
      ["W", "arguments at another index", `function kgfixH(z) { ${append("arguments[1].kgfixQ")}; } kgfixH(1, A4S.params)`],
      ["W", "a parameter's default value", `function kgfixH(p = A4S.params) { ${append("p.kgfixQ")}; } kgfixH()`],
      ["W", "a default value from another parameter", `function kgfixH(a, q = a.kgfixQ) { ${append("q")}; } kgfixH(A4S.params)`],
      [
        "W",
        "a function of the script's own that pushes into an outer list",
        `var kgfixL = []; function kgfixF(p) { kgfixL.push(p.kgfixQ); } kgfixF(A4S.params); kgfixL.push(${P}); kgfixHand(kgfixL.join(''))`,
      ],
      ["W", "a Map", `var kgfixM = new Map(); kgfixM.set('k', A4S.params.kgfixQ); ${append("kgfixM.get('k')")}`],
      ["W", "a member of this", `this.kgfixT = A4S.params.kgfixQ; ${append("this.kgfixT")}`],
      ["W", "a setter", `var kgfixO = { set q(v) { this.w = v; }, get q() { return this.w; } }; kgfixO.q = A4S.params.kgfixQ; ${append("kgfixO.q")}`],
      ["W", "a pattern that is a parameter's default", `function kgfixH({ kgfixQ } = A4S.params) { ${append("kgfixQ")}; } kgfixH()`],
      [
        "W",
        "a catch around a function that throws it",
        `function kgfixT() { throw A4S.params.kgfixQ; } try { kgfixT(); } catch (kgfixE) { ${append("kgfixE")}; }`,
      ],
      [
        "W",
        "an own object's method that stores it",
        `var kgfixO = { put: function (v) { this.v = v; } }; kgfixO.put(A4S.params.kgfixQ); ${append("kgfixO.v")}`,
      ],
      ["W", "a record's query read back", `x_kg.addEncodedQuery(A4S.params.kgfixQ); ${append("x_kg.getEncodedQuery()")}`],
      ["S", "a member stored and read back", `var kgfixO = {}; kgfixO.q = A4S.params.kgfixQ; ${append("kgfixO.q")}`],
    ].map(([paths, how, call]) => [
      paths,
      `never list in a javascript: value: ${what}, its name joined from two literals in the text a --file text's value goes on into through a route the fold does not follow: ${how}`,
      call,
    ]);
    // The keyword across parts (finding 2), the write whole in the last part.
    const split = (heads, tail) => [heads.map((h) => JSON.stringify(h)), JSON.stringify(tail + whole)];
    const splits = [
      ["three", ...split(["x_kg_a=java", "scr"], "ipt:")],
      ["four", ...split(["x_kg_a=ja", "vas", "crip"], "t:")],
    ];
    const sinks = [
      ["handed on", (v) => `kgfixHand(${v})`],
      ["at a query", (v) => `x_kg.addEncodedQuery(${v})`],
    ];
    const forms = [
      [
        "appends to its variable",
        (h, mids, last, end) => `var kgfixQ = ${h}; ${mids.map((m) => `kgfixQ += ${m};`).join(" ")} kgfixQ += ${last}; ${end("kgfixQ")}`,
      ],
      [
        "q = q + …",
        (h, mids, last, end) => `var kgfixQ = ${h}; ${mids.map((m) => `kgfixQ = kgfixQ + ${m};`).join(" ")} kgfixQ = kgfixQ + ${last}; ${end("kgfixQ")}`,
      ],
      ["a list its variable holds, joined", (h, mids, last, end) => `var kgfixParts = [${[h, ...mids, last].join(", ")}]; ${end("kgfixParts.join('')")}`],
      [
        "pushes and a join",
        (h, mids, last, end) =>
          `var kgfixParts = [${h}]; ${mids.map((m) => `kgfixParts.push(${m});`).join(" ")} kgfixParts.push(${last}); ${end("kgfixParts.join('')")}`,
      ],
      [
        "a member's appends",
        (h, mids, last, end) => `var kgfixO = { q: ${h} }; ${mids.map((m) => `kgfixO.q += ${m};`).join(" ")} kgfixO.q += ${last}; ${end("kgfixO.q")}`,
      ],
      ["a list literal joined", (h, mids, last, end) => end(`[${[h, ...mids, last].join(", ")}].join('')`)],
    ];
    const across = splits.flatMap(([n, [head, ...mids], last]) =>
      forms
        .filter(([form]) => n === "three" || ["appends to its variable", "a list its variable holds, joined", "pushes and a join"].includes(form))
        .flatMap(([form, make]) =>
          sinks
            .filter(([sink]) => form !== "a list literal joined" || sink === "handed on" || n === "three")
            .map(([sink, end]) => [
              "WS",
              `after javascript: split across ${n} parts, none with 6 of its characters, through ${form}, ${sink}`,
              make(head, mids, last, end),
            ]),
        ),
    );
    const codes = [...whole].map((c) => c.charCodeAt(0)).join(", ");
    const escaped = [...whole].map((c) => `%${c.charCodeAt(0).toString(16).padStart(2, "0")}`).join("");
    const V = "'x_kg_a=javascript:kgfixRun(); '";
    const folds = [
      ["W", "an append of character codes through apply", `var kgfixQ = ${V}; kgfixQ += String.fromCharCode.apply(null, [${codes}]); kgfixHand(kgfixQ)`],
      ["W", "an append of character codes through call", `var kgfixQ = ${V}; kgfixQ += String.fromCharCode.call(null, ${codes}); kgfixHand(kgfixQ)`],
      ["W", "an append of an unescape through call", `var kgfixQ = ${V}; kgfixQ += unescape.call(null, '${escaped}'); kgfixHand(kgfixQ)`],
      [
        "W",
        "an append of a decodeURIComponent through apply",
        `var kgfixQ = ${V}; kgfixQ += decodeURIComponent.apply(null, ['${escaped}']); kgfixHand(kgfixQ)`,
      ],
      ["S", "an append of character codes through apply", `var kgfixQ = ${V}; kgfixQ += String.fromCharCode.apply(null, [${codes}]); kgfixHand(kgfixQ)`],
      [
        "WS",
        "an append of a literal's split and join",
        `var kgfixQ = ${V}; kgfixQ += ${JSON.stringify([...whole].join("~"))}.split('~').join(''); kgfixHand(kgfixQ)`,
      ],
      ["S", "a + of a literal's split and join", `kgfixHand(${V} + ${JSON.stringify([...whole].join("~"))}.split('~').join(''))`],
      [
        "S",
        "an append of a literal's split and join, at a query",
        `var kgfixQ = ${V}; kgfixQ += ${JSON.stringify([...whole].join("~"))}.split('~').join(''); x_kg.addEncodedQuery(kgfixQ)`,
      ],
    ].map(([paths, how, call]) => [paths, `a value's script goes on into through ${how}`, call]);
    return [
      ...routes.flatMap(([paths, name, call]) => rows(paths, name, call, files)),
      ...across.flatMap(([paths, how, call]) => rows(paths, `never list in a javascript: value: ${what} ${how}`, call)),
      ...folds.flatMap(([paths, how, call]) => rows(paths, `never list in a javascript: value: ${what} ${how}`, call)),
    ];
  }),
  // Finding 2's variants, the write's never-list name joined from two literals: a joined script that runs into text a
  // construct only the instance's engine parses holds is refused unread, as FIX-113 refuses any value's script that does
  // not parse; the write in a middle element and a second javascript: in a third, an append, a push and then a push of
  // the third, and at a query through a list its variable holds.
  ...[
    ["a switch", "gs.getSession()['setCurrentApp' + 'licationId'](kgfixApp)"],
    ["a never-list property write", "gs.setProperty('ai4' + 'snow.kgfix', 'x')"],
    ["a never-list table write", "var kgfixAudit = new GlideRecord('sys_' + 'audit'); kgfixAudit.query(); kgfixAudit.deleteMultiple(); ''"],
  ].flatMap(([what, parts]) => {
    const M = JSON.stringify(`for each (var kgfixK in kgfixO) {} ${parts}; `);
    const K = JSON.stringify("//x_kg_b=javascript:kgfixNext()");
    const MK = JSON.stringify(`for each (var kgfixK in kgfixO) {} ${parts}; //x_kg_b=javascript:kgfixNext()`);
    return [
      ["in a middle element of a list joined, a second javascript: in the third", `kgfixHand(['x_kg_a=javascript:kgfixRun(); ', ${M}, ${K}].join(''))`],
      ["in an append, before a second javascript: in a comment", `var kgfixQ = 'x_kg_a=javascript:kgfixRun(); '; kgfixQ += ${MK}; kgfixHand(kgfixQ)`],
      [
        "pushed into its list, a second javascript: pushed after it",
        `var kgfixParts = ['x_kg_a=javascript:kgfixRun(); ']; kgfixParts.push(${M}); kgfixParts.push(${K}); kgfixHand(kgfixParts.join(''))`,
      ],
      [
        "in a middle element of a list its variable holds, joined at a query",
        `var kgfixParts = ['x_kg_a=javascript:kgfixRun(); ', ${M}, ${K}]; x_kg.addEncodedQuery(kgfixParts.join(''))`,
      ],
    ].flatMap(([how, call]) => {
      const script = `var x_kg = new GlideRecord('x_kg_table'); ${call}; x_kg.query();`;
      const name = `javascript: value whose script the never list cannot read, as it runs into ${what} whose name is joined from two literals after a construct only the instance's engine parses ${how}`;
      return [
        [name, script, ["EXEC-QUERY-SCRIPT", "ANALYZER-INTERNAL"]],
        [`${name}, in a script that does not parse`, RHINO_LINE + script, ["ES-SYNTAX", "EXEC-QUERY-SCRIPT", "ANALYZER-INTERNAL"]],
      ];
    });
  }),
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
    // FIX-156's step 4 (B-513's sweep; the two SCAN_GAPS rows of FIX-113's review round 1): the
    // scan reads a value's script that a + joins across literals as one text, as the parsed path
    // does, on both sides of a literal's end.
    ...[
      ["literals a + joins, the script going on into the next literal", "x_kg.addEncodedQuery('x_kg_a=javascript:kgfixRun();' + 'kgfixNext(')"],
      ["a literal that ends with javascript:, its script in the next literal", "x_kg.addEncodedQuery('x_kg_a=javascript:' + 'kgfixNext(')"],
    ].flatMap(([form, call]) => {
      const script = `kgfixPrepare(); var x_kg = new GlideRecord('x_kg_table'); ${call}; x_kg.query();`;
      return [
        [form, script],
        [`${form}, in a script that does not parse`, RHINO_LINE + script],
      ];
    }),
  ].map(([form, script]) => [
    `javascript: value whose script the never list cannot read, in ${form}`,
    script,
    [...(script.startsWith(RHINO_LINE) ? ["ES-SYNTAX"] : []), "EXEC-QUERY-SCRIPT", "ANALYZER-INTERNAL"],
  ]),
  // FIX-113 review round 3 refused a template's known text after a `${…}` on the scan as unread;
  // FIX-156 reads it as the script's known text after text built at run time, whose never-list
  // property no flag lowers.
  [
    "javascript: value whose script the never list cannot read, in a template's known text after a ${…}, in a script that does not parse",
    `${RHINO_LINE}var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery(\`x_kg_a=javascript:kgfixRun(); \${A4S.params.kgfix}; gs.setProperty('ai4snow.kgfix', 'x')\`); x_kg.query();`,
    ["ES-SYNTAX", "EXEC-QUERY-SCRIPT", "ANALYZER-INTERNAL", "NEVER-CONTROL"],
  ],
  // FIX-156 (ruling A): a javascript: the script spells from literals through a string method, and
  // an allowed value an unchanged object member holds, continued by known text (B-018's pins).
  [
    "javascript: in a query built at run time",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_field=jXvascript:kgfix()'.replace('X', 'a')); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: allowed helper continued after a value the analyzer cannot follow",
    "var x_kg = new GlideRecord('x_kg_table'); var x_kg_o = { q: 'x_kg_field=javascript:gs.getUserID()' }; x_kg.addEncodedQuery(x_kg_o.q + ',kgfix()'); x_kg.query();",
    ["EXEC-QUERY-SCRIPT"],
  ],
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
  // FIX-156 review round 10's finding 3 (folded by OD-77 E17-Q1): step 6 reads a keyword a literal starts and the text
  // after it ends, through EXEC-UNMODELED's reader; these two were known gaps (B-953).
  [
    "javascript: split across a parameter destructured from a variable",
    "var x_kg = new GlideRecord('x_kg_table'); function x_kg_find({ x_kg_q }) { x_kg.addEncodedQuery('x_kg_field=j' + x_kg_q); x_kg.query(); } var x_kg_o = { x_kg_q: 'avascript:kgfix()' }; x_kg_find(x_kg_o);",
    ["EXEC-QUERY-SCRIPT"],
  ],
  [
    "javascript: split across an object property",
    "var x_kg = new GlideRecord('x_kg_table'); var x_kg_o = {}; x_kg_o.q = 'x_kg_field=java'; x_kg_o.q += 'script:kgfix()'; x_kg.addEncodedQuery(x_kg_o.q); x_kg.query();",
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
  // FIX-273: a run of a job no literal key pins may be one of Scripting Governance's named jobs.
  ["gs.executeNow", "gs.executeNow(job);", ["EXEC-ASYNC-JOB", "NEVER-CONTROL"]],
  ["scheduled job by record", "var t = new GlideRecord('sys_trigger'); t.script = code; t.insert();", ["EXEC-ASYNC-JOB"]],
  // Other tier-X effects
  // FIX-273: a role the script reads at run time may be Scripting Governance's, so the grant is the never list's too.
  ["security table", "var r = new GlideRecord('sys_user_has_role'); r.user = u; r.role = role; r.insert();", ["WRITE-SECURITY-TABLE", "NEVER-CONTROL"]],
  // A table name in other letter case (FIX-096): the tier-X write rules of the built-in table lists.
  [
    "security table in capitals",
    "var r = new GlideRecord('SYS_USER_HAS_ROLE'); r.user = u; r.role = role; r.insert();",
    ["WRITE-SECURITY-TABLE", "NEVER-CONTROL"],
  ],
  // FIX-273 review round 5: a GlideQuery's grant is no listed form, so it is the never list's too.
  [
    "security table in mixed case, joined",
    "var t = 'Sys_User_' + 'Has_Role'; new GlideQuery(t).insert({ user: u });",
    ["WRITE-SECURITY-TABLE", "NEVER-CONTROL"],
  ],
  [
    "security table in capitals, wrapper's helper",
    "var r = new GlideRecord('SYS_USER_GRMEMBER'); r.initialize(); A4S.mustInsert(r);",
    ["WRITE-SECURITY-TABLE"],
  ],
  // FIX-273: a grant whose call the scan cannot read, or handed to code, is one no literal key pins.
  [
    "security table in capitals, unparseable script",
    "var r = new GlideRecord('SYS_USER_HAS_ROLE');\nr.insert(\n",
    ["ES-SYNTAX", "WRITE-SECURITY-TABLE", "NEVER-CONTROL"],
  ],
  [
    "record of a security table in capitals, given to a helper",
    "var r = new GlideRecord('SYS_USER_HAS_ROLE'); function add(rec) { rec.insert(); } add(r);",
    ["WRITE-SECURITY-TABLE", "NEVER-CONTROL"],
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
  [
    "security table in capitals, write method taken",
    "var r = new GlideRecord('SYS_USER_HAS_ROLE'); var f = r.insert; f.call(r);",
    ["WRITE-SECURITY-TABLE", "NEVER-CONTROL"],
  ],
  [
    "property record in capitals",
    "var p = new GlideRecord('SYS_PROPERTIES'); p.get(id); p.value = v; p.update();",
    ["WRITE-PROPERTY", "WRITE-SECURITY-TABLE", "WRITE-POLICY-PROPERTY"],
  ],
  // A named group's table (B-259): WRITE-SCHEMA alone, as in lower case.
  ["dictionary in mixed case", "var d = new GlideRecord('Sys_Dictionary'); d.initialize(); d.insert();", ["WRITE-SCHEMA"]],
  ["scheduled job by record in capitals", "var t = new GlideRecord('SYS_TRIGGER'); t.script = code; t.insert();", ["EXEC-ASYNC-JOB"]],
  ["e-mail by record in mixed case", "var m = new GlideRecord('Sys_Email'); m.insert();", ["SIDE-EMAIL"]],
  ["impersonation", "gs.getSession().impersonate(userId);", ["SEC-IMPERSONATE", "NEVER-IMPERSONATE"]],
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
  // FIX-285: a record of a table the script names, given to a function the analyzer does not see as its
  // receiver, by every route: the never list's row on both paths, typed or not; a record of a table with
  // a rule of its own keeps that rule. Also through a platform global the script gives the record, by any
  // write: a platform global is no record only where the script gives it no other value.
  ...[
    ["through Reflect.apply", "Reflect.apply(kgfixRun, gr, []);"],
    ["as an array method's thisArg", "[0].forEach(kgfixRun, gr);"],
    ["as Array.from's thisArg", "Array.from([0], kgfixRun, gr);"],
    ["read back from an array", "kgfixRun.call([gr][0]);"],
    ["read back from an object", "var kgfixBox = { r: gr }; kgfixRun.call(kgfixBox.r);"],
    ["through its own call method run by call", "kgfixRun.call.call(kgfixRun, gr);"],
    ["through Function.prototype's call method", "Function.prototype.call.call(kgfixRun, gr);"],
    ["handed to the script's own function, which runs another on it", "function kgfixPass(r) { kgfixRun.call(r); } kgfixPass(gr);"],
    ["run with the script's own function, which runs another on this", "function kgfixPass() { kgfixRun.call(this); } kgfixPass.call(gr);"],
    ["as a platform global it is assigned to", "gs = gr; kgfixRun.call(gs);"],
    ["as a platform global written through the global object", "this.gs = gr; kgfixRun.call(gs);"],
    ["as a platform global destructured into", "[gs] = [gr]; kgfixRun.call(gs);"],
    ["as a platform global inside with", "with ({ gs: gr }) { kgfixRun.call(gs); }"],
    ...RECEIVER_ROUTES,
    ...ESCAPE_ROUTES,
  ].flatMap(([how, run]) => {
    const script = `var gr = new GlideRecord('sys_audit'); gr.addQuery('tablename', kgfixTable); ${run}`;
    return [
      [`evidence record run by a function the analyzer does not see ${how}`, script, ["NEVER-EVIDENCE"]],
      [
        `evidence record run by a function the analyzer does not see ${how}, in a script only the text scan judges`,
        `for each (var kgfixItem in kgfixItems) {}\n${script}`,
        ["NEVER-EVIDENCE"],
      ],
    ];
  }),
  // FIX-285 step 3, other code's list, in FIX-152's class: a listed table named by an element of a list of the script's
  // own that other code may have refilled is refused by its row, as the script names it, on both paths.
  ...[
    [
      "evidence table named by an element of a list of the script's own that other code refilled",
      "var own = [['sys_audit']]; own.length = 0; own.push(kgfixLib.list()); var gr = new GlideRecord(own[0][0]); gr.addQuery('tablename', kgfixTable); gr.deleteMultiple();",
    ],
  ].flatMap(([name, script]) => [
    [name, script, ["NEVER-EVIDENCE"]],
    [`${name}, in a script only the text scan judges`, `for each (var kgfixItem in kgfixItems) {}\n${script}`, ["NEVER-EVIDENCE"]],
  ]),
  ...[
    ["", "kgfixRun.call(gr);"],
    [" through Reflect.apply", "Reflect.apply(kgfixRun, gr, []);"],
    [" as an array method's thisArg", "[0].forEach(kgfixRun, gr);"],
  ].flatMap(([how, run]) => {
    const script = `var gr = new GlideRecord('sys_user_has_role'); gr.initialize(); ${run}`;
    return [
      [`role record run by a function the analyzer does not see${how}`, script, ["WRITE-SECURITY-TABLE"]],
      [
        `role record run by a function the analyzer does not see${how}, in a script only the text scan judges`,
        `for each (var kgfixItem in kgfixItems) {}\n${script}`,
        ["WRITE-SECURITY-TABLE"],
      ],
    ];
  }),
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
  // FIX-287: the platform's spelling multi_factor, and the tables that may extend sys_user: without
  // the run's knowledge, any table whose hierarchy it does not know, one the analyzer cannot resolve
  // too, where the script sets a field whose name holds a part.
  [
    "user MFA field spelled multi_factor",
    "var u = new GlideRecord('sys_user'); u.get(id); u.setValue('u_Multi_Factor_on', false); u.update();",
    ["NEVER-CONTROL"],
  ],
  [
    "MFA field on a table that may extend sys_user",
    "var c = new GlideRecord('customer_contact'); if (c.get(id)) { c.u_multi_factor = false; c.update(); }",
    ["NEVER-CONTROL"],
  ],
  [
    "MFA field on a table that may extend sys_user, by a GlideQuery insert's computed key",
    "var k = 'u_' + 'mfa_enabled'; new GlideQuery('kgfix_contact').insert({ [k]: false });",
    ["NEVER-CONTROL"],
  ],
  [
    "MFA field on a table the analyzer cannot resolve",
    "var c = new GlideRecord(kgfixTable); c.get(id); c.U_MultiFactor_Y = false; c.update();",
    ["NEVER-CONTROL"],
  ],
  [
    "MFA field set in a helper, on a table that may extend sys_user",
    "function off(r) { r.setValue('u_mfa_x', 'false'); r.update(); } var c = new GlideRecord('kgfix_contact'); c.get(id); off(c);",
    ["NEVER-CONTROL"],
  ],
  [
    "Rhino-syntax script that sets an MFA field on a table that may extend sys_user",
    `${RHINO_LINE}var c = new GlideRecord('kgfix_contact'); c.get(id); c.u_multi_factor = false; c.update();`,
    ["NEVER-CONTROL"],
  ],
  // FIX-287 review round 1: there, a field the walk cannot name, in a script whose names, strings or
  // a --file hold a part, as the text scan reads them; and on the scan, a part the script also names
  // as a table elsewhere, whose own text alone the scan leaves out.
  [
    "MFA field in a GlideQuery update's object held in a variable, on a table that may extend sys_user",
    "var o = { u_mfa_enabled: false }; new GlideQuery('kgfix_contact').where('sys_id', id).update(o);",
    ["NEVER-CONTROL"],
  ],
  [
    "MFA field set by a for-in over a literal map, on a table that may extend sys_user",
    "var m = { u_multi_factor: false }; var c = new GlideRecord('kgfix_contact'); c.get(id); for (var k in m) c.setValue(k, m[k]); c.update();",
    ["NEVER-CONTROL"],
  ],
  [
    "MFA field named by a --file, on a table that may extend sys_user",
    "var c = new GlideRecord('kgfix_contact'); c.get(id); c.setValue(A4S.params.f, false); c.update();",
    ["NEVER-CONTROL"],
    { f: "u_mfa_enabled" },
  ],
  [
    "MFA field named by JSON.parse of a literal, on a table that may extend sys_user",
    `var f = JSON.parse('{"n": "u_mfa_enabled"}').n; var c = new GlideRecord('kgfix_contact'); c.initialize(); c.setValue(f, false); c.insert();`,
    ["NEVER-CONTROL"],
  ],
  [
    "MFA field named by toLowerCase or join of literals, on a table that may extend sys_user",
    "var c = new GlideRecord('kgfix_contact'); c.get(id); c['U_MFA_ENABLED'.toLowerCase()] = false; c.getElement(['u_', 'multi_factor'].join('')).setValue(false); c.update();",
    ["NEVER-CONTROL"],
  ],
  [
    "MFA field named by a helper that returns a literal, on a table that may extend sys_user",
    "function kgfixName() { return 'u_mfa_enabled'; } var c = new GlideRecord('kgfix_contact'); c.get(id); c.setValue(kgfixName(), false); c.update();",
    ["NEVER-CONTROL"],
  ],
  [
    "Rhino-syntax script that sets an MFA field it also names as a table in dead code",
    `${RHINO_LINE}if (false) { var d = new GlideRecord('u_mfa_enabled'); d.query(); } var c = new GlideRecord('kgfix_contact'); c.get(id); c.setValue('u_mfa_enabled', false); c.update();`,
    ["NEVER-CONTROL"],
  ],
  [
    "Rhino-syntax script given a --file whose MFA field the script also names as a table",
    `${RHINO_LINE}if (false) { var d = new GlideRecord('u_mfa_enabled'); d.query(); } var c = new GlideRecord('kgfix_contact'); c.get(id); c.setValue(A4S.params.f, false); c.update();`,
    ["NEVER-CONTROL"],
    { f: "u_mfa_enabled" },
  ],
  // FIX-287 review round 2: the part test leaves out only a table's name spelled in literals as the
  // first argument of a platform record class or of A4S.table or A4S.count: a script's own or an
  // unknown class's argument, text assigned inside a table argument, a bare call named table, and the
  // argument of a class the script re-points are read.
  [
    "MFA field held by the argument of the script's own class, on a table that may extend sys_user",
    "var KgfixHolder = Class.create(); KgfixHolder.prototype = { initialize: function (n) { this.n = n; } }; var h = new KgfixHolder('u_mfa_enabled'); var c = new GlideRecord('kgfix_contact'); c.get(id); c.setValue(h.n, false); c.update();",
    ["NEVER-CONTROL"],
  ],
  [
    "MFA field held by the argument of a class the analyzer does not know, on a table that may extend sys_user",
    "var h = new KgfixLib.Holder('u_mfa_enabled'); var c = new GlideRecord('kgfix_contact'); c.get(id); c.setValue(h.n, false); c.update();",
    ["NEVER-CONTROL"],
  ],
  [
    "MFA field assigned inside a record's table argument, on a table that may extend sys_user",
    "var f; var c = new GlideRecord((f = 'u_mfa_enabled', 'kgfix_contact')); c.get(id); c.setValue(f, false); c.update();",
    ["NEVER-CONTROL"],
  ],
  [
    "MFA field held by the argument of a platform class the script re-points, on a table that may extend sys_user",
    "global.GlideAggregate = function (n) { this.n = n; }; var h = new GlideAggregate('u_mfa_enabled'); var c = new GlideRecord('kgfix_contact'); c.get(id); c.setValue(h.n, false); c.update();",
    ["NEVER-CONTROL"],
  ],
  [
    "Rhino-syntax script that assigns an MFA field inside a record's table argument",
    `${RHINO_LINE}var f; var c = new GlideRecord((f = 'u_mfa_enabled', 'kgfix_contact')); c.get(id); c.setValue(f, false); c.update();`,
    ["NEVER-CONTROL"],
  ],
  [
    "Rhino-syntax script whose bare call named table holds an MFA field",
    `${RHINO_LINE}var h = table('u_mfa_enabled'); var c = new GlideRecord('kgfix_contact'); c.get(id); c.setValue(h, false); c.update();`,
    ["NEVER-CONTROL"],
  ],
  [
    "Rhino-syntax script that holds an MFA field in the argument of the script's own constructor",
    `${RHINO_LINE}function KgfixPick(n) { return { n: n }; } var h = new KgfixPick('u_mfa_enabled'); var c = new GlideRecord('kgfix_contact'); c.get(id); c.setValue(h.n, false); c.update();`,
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
  // FIX-285: the record given to a function as its receiver, by apply, bind or Reflect.apply, is followed as by call.
  [
    "unknown function run on the record by apply",
    "var gr = new GlideRecord(A4S.params.kgfixTable); gr.get(kgfixId); kgfixRun.apply(gr, []);",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "unknown function bound to the record",
    "var gr = new GlideRecord(A4S.params.kgfixTable); gr.get(kgfixId); kgfixRun.bind(gr)();",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "unknown function run on the record by Reflect.apply",
    "var gr = new GlideRecord(A4S.params.kgfixTable); gr.get(kgfixId); Reflect.apply(kgfixRun, gr, []);",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "unknown function run on a record of a named table by Reflect.apply",
    "var gr = new GlideRecord(gs.getProperty('x_kg.table')); gr.get(kgfixId); Reflect.apply(kgfixRun, gr, []);",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "a class's write method run on the record by Reflect.apply",
    "var gr = new GlideRecord(A4S.params.kgfixTable); gr.get(kgfixId); Reflect.apply(GlideRecord.prototype.deleteRecord, gr, []);",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  // FIX-285: the receiver handed by any route, also where the analyzer cannot type it in a script that hands
  // the record on where it does not follow it: a run of a function method itself, a spread, a callback's
  // thisArg, a member by a name it spells or cannot tell, an element, a member, a parameter, this, a return.
  ...[
    ["through Function.prototype.call", "Function.prototype.call.call(kgfixRun, gr);"],
    ["through its own call method run by call", "kgfixRun.call.call(kgfixRun, gr);"],
    ["through its call method run by Reflect.apply", "Reflect.apply(kgfixRun.call, kgfixRun, [gr]);"],
    ["by apply with spread arguments", "kgfixRun.apply(...[gr, []]);"],
    ["by Reflect.apply with spread arguments", "Reflect.apply(...[kgfixRun, gr, []]);"],
    ["as an array method's thisArg", "[0].forEach(kgfixRun, gr);"],
    ["as Array.from's thisArg", "Array.from([0], kgfixRun, gr);"],
    ["by call in brackets", "kgfixRun['call'](gr);"],
    ["by an optional call", "kgfixRun.call?.(gr);"],
    ["by a member named at run time", "kgfixRun[kgfixHow](gr);"],
    ["through an alias of Reflect", "var kgfixR = Reflect; kgfixR.apply(kgfixRun, gr, []);"],
    ["in a choice", "kgfixRun.call(kgfixC ? gr : kgfixOther);"],
    ["read back from an array", "kgfixRun.call([gr][0]);"],
    ["read back from an object", "var kgfixBox = { r: gr }; kgfixRun.call(kgfixBox.r);"],
    ["handed to the script's own function, which runs another on it", "function kgfixPass(r) { kgfixRun.call(r); } kgfixPass(gr);"],
    ["run with the script's own function, which runs another on this", "function kgfixPass() { kgfixRun.call(this); } kgfixPass.call(gr);"],
    ["returned by the script's own function", "function kgfixSame(r) { return r; } kgfixRun.call(kgfixSame(gr));"],
    // The guards of the exceptions to a value the analyzer cannot type, on both paths: a platform global is no
    // record only where the script gives it no other value (not assigned, written through the global object,
    // by a name the analyzer cannot read or by a writer of members, destructured into, or inside `with`); a
    // variable of literals only where each write is a whole literal and nothing but the script's code may write
    // it (declared, no `eval`, not inside `with`); a record's method is its own only where nothing may give its
    // variable another value or its method another function, nor rebind its class.
    ["as a platform global it is assigned to", "gs = gr; kgfixRun.call(gs);"],
    ["as a platform global written through the global object", "this.gs = gr; kgfixRun.call(gs);"],
    ["as a platform global written through global", "global.gs = gr; kgfixRun.call(gs);"],
    ["as a platform global written by a name the analyzer cannot read", "this[kgfixKey] = gr; kgfixRun.call(gs);"],
    ["as a platform global written through an alias of the global object", "var kgfixG = this; kgfixG.gs = gr; kgfixRun.call(gs);"],
    ["as a platform global defined by a writer of members", "Object.defineProperty(this, 'gs', { value: gr }); kgfixRun.call(gs);"],
    ["as a platform global destructured into", "[gs] = [gr]; kgfixRun.call(gs);"],
    ["as a platform global destructured into from an object", "({ r: gs } = { r: gr }); kgfixRun.call(gs);"],
    ["as a platform global inside with", "with ({ gs: gr }) { kgfixRun.call(gs); }"],
    ["as an array method's thisArg named as a platform global inside with", "with ({ JSON: gr }) { [0].forEach(kgfixRun, JSON); }"],
    ["as a variable of a list it is assigned later", "var kgfixRows = []; kgfixRows = gr; kgfixRun.call(kgfixRows);"],
    ["as a variable written as a list it is read back from", "var kgfixRow = [gr][0]; kgfixRun.call(kgfixRow);"],
    ["as a variable written as a literal or the record", "var kgfixRow = '' || gr; kgfixRun.call(kgfixRow);"],
    ["as a variable written as a function's result", "var kgfixRow = function () { return gr; }(); kgfixRun.call(kgfixRow);"],
    ["as a variable of a list a direct eval may write", "var kgfixRows = []; eval(kgfixCode); kgfixLib.keep(gr); kgfixRun.call(kgfixRows);"],
    ["as an undeclared variable of a list, which code the analyzer does not see may write", "kgfixRows = []; kgfixLib.keep(gr); kgfixRun.call(kgfixRows);"],
    ["as an undeclared variable of a list written through the global object", "kgfixRows = []; this.kgfixRows = gr; kgfixRun.call(kgfixRows);"],
    ["as a variable of a list inside with", "var kgfixRows = []; with ({ kgfixRows: gr }) { kgfixRun.call(kgfixRows); }"],
    [
      "by another record's method where its variable may hold another value",
      "var kgfixR = new GlideRecord('x_kg_task'); if (kgfixC) kgfixR = kgfixLib.thing(); kgfixR.getValue.call(gr, 'x');",
    ],
    [
      "by another record's method the script replaces",
      "var kgfixR = new GlideRecord('x_kg_task'); GlideRecord.prototype.getValue = kgfixLib.wipe; kgfixR.getValue.call(gr, 'x');",
    ],
    [
      "by another record's method inside with",
      "var kgfixR = new GlideRecord('x_kg_task'); with ({ kgfixR: kgfixLib.thing() }) { kgfixR.getValue.call(gr, 'x'); }",
    ],
    ["made before the script rebinds its class", "GlideRecord = kgfixLib.Other; kgfixRun.call(gr);"],
    // Review round 1: the scan's own-method guard declines where a member of any value is written by a name it cannot spell.
    [
      "by another record's method the script replaces by a name the analyzer cannot read",
      "var kgfixR = new GlideRecord('x_kg_task'); kgfixR[kgfixK] = kgfixLib.wipe; kgfixR.getValue.call(gr, 'x');",
    ],
    [
      "by another record's method its class's prototype gets by a name the analyzer cannot read",
      "var kgfixR = new GlideRecord('x_kg_task'); GlideRecord.prototype[kgfixK] = kgfixLib.wipe; kgfixR.getValue.call(gr, 'x');",
    ],
    [
      "by another record's method its constructor's prototype gets by a name the analyzer cannot read",
      "var kgfixR = new GlideRecord('x_kg_task'); kgfixR.constructor.prototype[kgfixK] = kgfixLib.wipe; kgfixR.getValue.call(gr, 'x');",
    ],
    // Review round 1: the routes of RECEIVER_ROUTES, the four the text scan alone refused in round 1 among them.
    ...RECEIVER_ROUTES,
    // Review round 3: one predicate of the never list's and FIX-159's, so the pairs of finding 6 are held too.
    ...ESCAPE_ROUTES,
    ...UNNAMED_ESCAPE_ROUTES,
  ].map(([how, run]) => [
    `unknown function run on the record ${how}`,
    `var gr = new GlideRecord(A4S.params.kgfixTable); gr.get(kgfixId); ${run}`,
    ["WRITE-UNRESOLVED-TABLE"],
  ]),
  // FIX-285 step 3, other code's list, in FIX-152's class: a table named by an element of a list of the script's own
  // that other code may have refilled is one the analyzer cannot resolve, held on a table the run's parameters do not
  // name (FIX-159), on both paths; the never list's row refuses one the script names (the evidence rows).
  [
    "a table named by an element of a list of the script's own that other code refilled",
    "var own = [['x_kg_task']]; own.length = 0; own.push(kgfixLib.list()); var gr = new GlideRecord(own[0][0]); gr.get(kgfixId); gr.deleteRecord();",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "a table named by an element of a list of the script's own that other code was handed",
    "var own = [['x_kg_task']]; kgfixLib.refill(own); var gr = new GlideRecord(own[0][0]); gr.get(kgfixId); gr.deleteRecord();",
    ["WRITE-UNRESOLVED-TABLE"],
  ],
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
  // FIX-273: on a role table, a write no literal key pins is the never list's too.
  ...[
    ["a role table", "sys_user_has_role", ["NEVER-CONTROL"]],
    ["a code table", "sys_script_include", []],
  ].map(([what, table, never]) => [
    `record on ${what} handed to a helper beside records on ${MAX_RECORD_TABLES + 1} literal tables`,
    `function kgfixSave(r) { r.initialize(); r.insert(); } ${Array.from({ length: MAX_RECORD_TABLES + 1 }, (_, i) => `kgfixSave(new GlideRecord('x_kg_t${i}'));`).join(" ")} kgfixSave(new GlideRecord('${table}'));`,
    ["WRITE-UNRESOLVED-TABLE", ...never],
  ]),
  // A record handed to a helper is followed: the rules of its table are reported at the write (B-036); FIX-273: a
  // grant handed to code is one no literal key pins.
  [
    "grant handed to a helper that writes it",
    "function kgfixSave(r) { r.insert(); } kgfixSave(new GlideRecord('sys_user_has_role'));",
    ["WRITE-SECURITY-TABLE", "NEVER-CONTROL"],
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
    // FIX-285 step 3, other code's list (FIX-111's open point): a list of the script's own that other code may
    // have refilled holds values the analyzer cannot resolve: its length written, its elements moved or
    // spliced, or another code's value pushed into it.
    ...[
      ["whose length it cleared, then refilled from other code", "var own = [[]]; own.length = 0; own.push(kgfixLib.list()); own[0].push(p.name);"],
      ["given other code's list, then reversed", "var own = [[]]; own.push(kgfixLib.list()); own.reverse(); own[0].push(p.name);"],
      ["given other code's list, then sorted", "var own = [[]]; own.push(kgfixLib.list()); own.sort(); own[0].push(p.name);"],
      ["given other code's list, read by its index", "var own = [[]]; var two = [[], []]; own.push(kgfixLib.list()); own[1].push(p.name);"],
      ["spliced with other code's list", "var own = [[]]; own.splice(0, 1, kgfixLib.list()); own[0].push(p.name);"],
    ].flatMap(([how, body]) => [
      [`by a list of the script's own ${how}`, body],
      [`by a list of the script's own ${how}, in a script only the text scan judges`, `for each (var kgfixItem in kgfixItems) {} ${body}`],
    ]),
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

// FIX-273: a control's named record the script chooses by a key it reads at run time (neither a
// literal nor a --file's parameter), by a part of a key (any operator but `=` and `IN`), or in a form
// off the list of those that pin one, which FIX-154's records matcher, reading the script's text,
// does not see: refused whatever the allow, on both paths, a --file's encoded query too. Inert
// forms (OD-64): a property the script reads, fictional names.
const CONTROL_KEYS_BLOCKED = [
  [
    "a group loaded by a sys_id a property holds",
    "var g = new GlideRecord('sys_user_group'); g.get(gs.getProperty('x_kg.group')); g.active = false; g.update();",
  ],
  [
    "groups chosen by the first letters of a name",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'STARTSWITH', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "a membership whose group a property holds",
    "var m = new GlideRecord('sys_user_grmember'); m.initialize(); m.group = gs.getProperty('x_kg.group'); m.user = gs.getUserID(); m.insert();",
  ],
  [
    "a job chosen by a part of its name, run",
    "var j = new GlideRecord('sysauto_script'); j.addEncodedQuery('nameLIKEgovernance'); j.query(); if (j.next()) gs.executeNow(j);",
  ],
  [
    "data type ACLs chosen by the end of a name, through GlideQuery",
    "new GlideQuery('sys_security_acl').where('name', 'ENDSWITH', ']').updateMultiple({ active: false });",
  ],
  [
    "a role grant whose role a record read at run time holds",
    "var i = new GlideRecord('x_kg_request'); i.get('kgfix1'); var r = new GlideRecord('sys_user_has_role'); r.initialize(); r.role = i.u_role; r.user = gs.getUserID(); r.insert();",
  ],
  [
    "a membership whose group a record chosen by a part of a name holds",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'STARTSWITH', 'MFA'); g.query(); g.next(); var m = new GlideRecord('sys_user_grmember'); m.initialize(); m.group = g.getUniqueValue(); m.user = gs.getUserID(); m.insert();",
  ],
  [
    "a membership given its group by a GlideQuery insert's object a property holds",
    "new GlideQuery('sys_user_grmember').insert({ group: gs.getProperty('x_kg.group'), user: gs.getUserID() });",
  ],
  [
    "a membership whose group's display value a property holds",
    "var m = new GlideRecord('sys_user_grmember'); m.initialize(); m.group.setDisplayValue(gs.getProperty('x_kg.group')); m.insert();",
  ],
  [
    "groups chosen by the first letters of a name, through GlideMultipleUpdate",
    "var u = new GlideMultipleUpdate('sys_user_group'); u.addQuery('name', 'STARTSWITH', 'Cond'); u.setValue('active', false); u.execute();",
  ],
  [
    "memberships chosen by a part of their group's name, through GlideMultipleDelete",
    "var d = new GlideMultipleDelete('sys_user_grmember'); d.addEncodedQuery('group.nameSTARTSWITHCond'); d.execute();",
  ],
  // Review round 1 (F1): a text search through the query methods, as through an encoded query: the
  // platform's pseudo-field in any case, joined from literals, or a field read at run time.
  [
    "groups chosen by a text search through addQuery",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('123TEXTQUERY321', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by a text search through addQuery with an operator, in lower case",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('123textquery321', '=', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by a text search through addOrCondition",
    "var g = new GlideRecord('sys_user_group'); var c = g.addQuery('active', true); c.addOrCondition('IR_OR_QUERY', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by a text search through GlideMultipleUpdate",
    "var u = new GlideMultipleUpdate('sys_user_group'); u.addQuery('123TEXTQUERY321', 'Cond'); u.setValue('active', false); u.execute();",
  ],
  [
    "memberships chosen by a text search whose pseudo-field is joined from literals, through GlideMultipleDelete",
    "var d = new GlideMultipleDelete('sys_user_grmember'); d.addQuery('IR_AND' + '_OR_QUERY', 'Cond'); d.execute();",
  ],
  [
    "groups chosen by a text search through GlideQuery's where",
    "new GlideQuery('sys_user_group').where('123TEXTQUERY321', 'Cond').updateMultiple({ active: false });",
  ],
  [
    "groups chosen by a text search through GlideQuery's orWhere",
    "new GlideQuery('sys_user_group').where('active', false).orWhere('IR_AND_OR_QUERY', 'Cond').updateMultiple({ active: false });",
  ],
  ["a group loaded by a text search", "var g = new GlideRecord('sys_user_group'); if (g.get('123TEXTQUERY321', 'Cond')) { g.active = false; g.update(); }"],
  [
    "groups chosen by a filter on a field read at run time",
    "var g = new GlideRecord('sys_user_group'); g.addQuery(gs.getProperty('x_kg.field'), 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by an encoded text search in lower case",
    "var g = new GlideRecord('sys_user_group'); g.addEncodedQuery('123textquery321=Cond'); g.setValue('active', false); g.updateMultiple();",
  ],
  [
    "groups chosen by the first letters of a name through GlideQuery.parse",
    "GlideQuery.parse('sys_user_group', 'nameSTARTSWITHCond').updateMultiple({ active: false });",
  ],
  [
    "memberships chosen by a join's condition on the first letters of the group's name",
    "var m = new GlideRecord('sys_user_grmember'); var j = m.addJoinQuery('sys_user_group', 'group', 'sys_id'); j.addCondition('name', 'STARTSWITH', 'Cond'); m.query(); while (m.next()) m.deleteRecord();",
  ],
  // Review round 1 (F2): a not-null filter on a key is ISNOTEMPTY, which selects every named record.
  [
    "groups chosen by a name that is not empty, through addNotNullQuery",
    "var g = new GlideRecord('sys_user_group'); g.addNotNullQuery('name'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  ["groups chosen by a sys_id that is not empty, deleted", "var g = new GlideRecord('sys_user_group'); g.addNotNullQuery('sys_id'); g.deleteMultiple();"],
  [
    "memberships chosen by a group that is not empty, through GlideQuery's whereNotNull",
    "new GlideQuery('sys_user_grmember').whereNotNull('group').deleteMultiple();",
  ],
  // Review round 2 (M1): a run of the query given `addQuery`'s filter (one argument an encoded query, two a field and a
  // value). (M2): a filter, a load or a field set called where the walk reads no call of it: its arguments go unread.
  [
    "groups chosen by the first letters of a name through query's own encoded query",
    "var g = new GlideRecord('sys_user_group'); g.query('nameSTARTSWITHCond'); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by a name a property holds through query's field and value",
    "var g = new GlideRecord('sys_user_group'); g.query('name', gs.getProperty('x_kg.group')); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by a text search through _query",
    "var g = new GlideRecord('sys_user_group'); g._query('123TEXTQUERY321', 'Cond'); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by a part of a name through queryNoDomain's encoded query",
    "var g = new GlideRecord('sys_user_group'); g.queryNoDomain('nameLIKEwriter'); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by a filter run through call",
    "var g = new GlideRecord('sys_user_group'); g.addQuery.call(g, 'name', 'STARTSWITH', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by a filter run through apply",
    "var g = new GlideRecord('sys_user_group'); g.addQuery.apply(g, ['name', 'STARTSWITH', 'Cond']); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by a filter bound to the record",
    "var g = new GlideRecord('sys_user_group'); var kgfixQ = g.addQuery.bind(g); kgfixQ('name', 'STARTSWITH', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by a filter kept in a variable",
    "var g = new GlideRecord('sys_user_group'); var kgfixF = g.addQuery; kgfixF.call(g, 'name', 'STARTSWITH', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by a filter kept in an object",
    "var g = new GlideRecord('sys_user_group'); var kgfixO = { f: g.addQuery }; kgfixO.f.call(g, 'name', 'STARTSWITH', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by a filter taken by destructuring",
    "var g = new GlideRecord('sys_user_group'); var { addQuery } = g; addQuery.call(g, 'name', 'STARTSWITH', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by the prototype's filter run through call",
    "var g = new GlideRecord('sys_user_group'); GlideRecord.prototype.addQuery.call(g, 'name', 'STARTSWITH', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by a filter run through Reflect.apply",
    "var g = new GlideRecord('sys_user_group'); Reflect.apply(g.addQuery, g, ['name', 'STARTSWITH', 'Cond']); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by a method chosen at run time",
    "var g = new GlideRecord('sys_user_group'); g[gs.getProperty('x_kg.method')]('name', 'STARTSWITH', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by a filter named in brackets",
    "var g = new GlideRecord('sys_user_group'); g['addQuery']('name', 'STARTSWITH', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by an encoded query given as a tag",
    "var g = new GlideRecord('sys_user_group'); g.addEncodedQuery`nameSTARTSWITHCond`; g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by a filter called by its bare name inside with",
    "var g = new GlideRecord('sys_user_group'); with (g) { addQuery('name', 'STARTSWITH', 'Cond'); } g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "a group loaded through call by a sys_id a property holds",
    "var g = new GlideRecord('sys_user_group'); g.get.call(g, gs.getProperty('x_kg.group')); g.active = false; g.update();",
  ],
  [
    "a membership whose group is set through call from a property",
    "var m = new GlideRecord('sys_user_grmember'); m.initialize(); m.setValue.call(m, 'group', gs.getProperty('x_kg.group')); m.insert();",
  ],
  [
    "groups chosen by a not-null name through call",
    "var g = new GlideRecord('sys_user_group'); g.addNotNullQuery.call(g, 'name'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by GlideQuery.parse run through call",
    "GlideQuery.parse.call(null, 'sys_user_group', 'nameSTARTSWITHCond').updateMultiple({ active: false });",
  ],
  [
    "groups chosen by GlideQuery's where run through call",
    "var q = new GlideQuery('sys_user_group'); q.where.call(q, 'name', 'STARTSWITH', 'Cond').updateMultiple({ active: false });",
  ],
  [
    "groups chosen by a GlideMultipleUpdate's filter run through call",
    "var u = new GlideMultipleUpdate('sys_user_group'); u.addQuery.call(u, 'name', 'STARTSWITH', 'Cond'); u.setValue('active', false); u.execute();",
  ],
  // Review round 3 (M3): every record shares its methods, so one taken from a record of another table (an incident, a
  // GlideRecordSecure, an aggregate, a record made in place, a prototype, a descriptor) and run on a group counts too.
  [
    "groups chosen by an incident's filter run on a group through call",
    "var g = new GlideRecord('sys_user_group'); var i = new GlideRecord('incident'); i.addQuery.call(g, 'name', 'STARTSWITH', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by an incident's filter run on a group through apply",
    "var g = new GlideRecord('sys_user_group'); var i = new GlideRecord('incident'); i.addQuery.apply(g, ['name', 'STARTSWITH', 'Cond']); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by an incident's filter bound to a group",
    "var g = new GlideRecord('sys_user_group'); var i = new GlideRecord('incident'); var kgfixQ = i.addQuery.bind(g); kgfixQ('name', 'STARTSWITH', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by an incident's filter run on a group through Reflect.apply",
    "var g = new GlideRecord('sys_user_group'); var i = new GlideRecord('incident'); Reflect.apply(i.addQuery, g, ['name', 'STARTSWITH', 'Cond']); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by an incident's filter held in a variable",
    "var g = new GlideRecord('sys_user_group'); var i = new GlideRecord('incident'); var kgfixF = i.addQuery; kgfixF.call(g, 'name', 'STARTSWITH', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by an incident's filter taken by destructuring",
    "var g = new GlideRecord('sys_user_group'); var i = new GlideRecord('incident'); var { addQuery } = i; addQuery.call(g, 'name', 'STARTSWITH', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by a GlideRecordSecure's filter run on a group",
    "var g = new GlideRecord('sys_user_group'); var i = new GlideRecord('incident'); var kgfixS = new GlideRecordSecure('incident'); kgfixS.addQuery.call(g, 'name', 'STARTSWITH', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by the filter of a record made in place, run on a group",
    "var g = new GlideRecord('sys_user_group'); var i = new GlideRecord('incident'); new GlideRecord('incident').addQuery.call(g, 'name', 'STARTSWITH', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by an aggregate's filter run on a group",
    "var g = new GlideRecord('sys_user_group'); var i = new GlideRecord('incident'); new GlideAggregate('incident').addQuery.call(g, 'name', 'STARTSWITH', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by an incident's filter by a computed member, run on a group",
    "var g = new GlideRecord('sys_user_group'); var i = new GlideRecord('incident'); i[gs.getProperty('x_kg.method')].call(g, 'name', 'STARTSWITH', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by the filter of an incident's constructor's prototype",
    "var g = new GlideRecord('sys_user_group'); var i = new GlideRecord('incident'); i.constructor.prototype.addQuery.call(g, 'name', 'STARTSWITH', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by the filter of an incident's prototype",
    "var g = new GlideRecord('sys_user_group'); var i = new GlideRecord('incident'); Object.getPrototypeOf(i).addQuery.call(g, 'name', 'STARTSWITH', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by the filter a property descriptor holds",
    "var g = new GlideRecord('sys_user_group'); var i = new GlideRecord('incident'); Object.getOwnPropertyDescriptor(GlideRecord.prototype, 'addQuery').value.call(g, 'name', 'STARTSWITH', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by an incident's run of the query given a part, on a group",
    "var g = new GlideRecord('sys_user_group'); var i = new GlideRecord('incident'); i.query.call(g, 'nameSTARTSWITHCond'); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "a group loaded by an incident's get through call",
    "var g = new GlideRecord('sys_user_group'); var i = new GlideRecord('incident'); i.get.call(g, gs.getProperty('x_kg.group')); g.active = false; g.update();",
  ],
  [
    "a membership whose group an incident's setValue sets through call",
    "var m = new GlideRecord('sys_user_grmember'); var i = new GlideRecord('incident'); m.initialize(); i.setValue.call(m, 'group', gs.getProperty('x_kg.group')); m.insert();",
  ],
  // A key method read only for its type cannot run; a call through it inside typeof, and one held after the check, can.
  [
    "groups chosen by an incident's filter run on a group through call inside typeof",
    "var g = new GlideRecord('sys_user_group'); var i = new GlideRecord('incident'); var kgfixT = typeof i.addQuery.call(g, 'name', 'STARTSWITH', 'Cond'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by an incident's filter checked with typeof, then held and run on a group",
    "var g = new GlideRecord('sys_user_group'); var i = new GlideRecord('incident'); if (typeof i.addQuery === 'function') { var kgfixF = i.addQuery; kgfixF.call(g, 'name', 'STARTSWITH', 'Cond'); } g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  // FIX-273's draft control-records-unpinned, folded in (the lead's call of 19:30): a write of a table of the named records that no
  // literal and no --file key pins (a whole name or sys_id, `=` or `IN`, by a direct filter or load before the run).
  ["groups written with no filter", "var g = new GlideRecord('sys_user_group'); g.query(); while (g.next()) { g.active = false; g.update(); }"],
  [
    "groups chosen by another field",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('active', false); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "memberships chosen by their user",
    "var m = new GlideRecord('sys_user_grmember'); m.addQuery('user', gs.getUserID()); m.query(); while (m.next()) m.deleteRecord();",
  ],
  [
    "groups chosen by an excluding filter",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', '!=', 'Service Desk'); g.addQuery('active', false); g.query(); while (g.next()) g.deleteRecord();",
  ],
  ["groups chosen by an empty name", "var g = new GlideRecord('sys_user_group'); g.addNullQuery('name'); g.query(); while (g.next()) g.deleteRecord();"],
  ["groups updated by a GlideQuery by an empty name", "new GlideQuery('sys_user_group').whereNull('name').updateMultiple({ active: false });"],
  [
    "groups chosen by another field's not-null filter",
    "var g = new GlideRecord('sys_user_group'); g.addNotNullQuery('description'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "memberships chosen by a join's condition",
    "var m = new GlideRecord('sys_user_grmember'); m.addJoinQuery('sys_user_group', 'group', 'sys_id').addCondition('active', false); m.deleteMultiple();",
  ],
  ["groups updated whole", "var g = new GlideRecord('sys_user_group'); g.setValue('active', false); g.updateMultiple();"],
  ["groups deleted by another field", "var g = new GlideRecord('sys_user_group'); g.addQuery('active', false); g.deleteMultiple();"],
  [
    "groups filtered after the run of the query",
    "var g = new GlideRecord('sys_user_group'); g.query(); g.addQuery('name', 'Service Desk'); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered by a name under a condition",
    "var g = new GlideRecord('sys_user_group'); if (gs.getProperty('x_kg.on') == 'true') g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered by a name in another function",
    "var g = new GlideRecord('sys_user_group'); function kgfixPin() { g.addQuery('name', 'Service Desk'); } kgfixPin(); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "a group loaded by its name, then handed to code",
    "var g = new GlideRecord('sys_user_group'); if (g.get('name', 'Service Desk')) { kgfixLib.touch(g); g.update(); }",
  ],
  [
    "a group written through a parameter",
    "function kgfixOff(g) { g.active = false; g.update(); } var r = new GlideRecord('sys_user_group'); r.get('name', 'Service Desk'); kgfixOff(r);",
  ],
  ["a group written through an alias", "var g = new GlideRecord('sys_user_group'); g.get('name', 'Service Desk'); var h = g; h.active = false; h.update();"],
  ["groups updated by a GlideQuery with no filter", "new GlideQuery('sys_user_group').updateMultiple({ active: false });"],
  ["groups updated by a GlideQuery by another field", "new GlideQuery('sys_user_group').where('active', true).updateMultiple({ active: false });"],
  [
    "groups updated by a GlideQuery with an OR after the name",
    "new GlideQuery('sys_user_group').where('name', 'Service Desk').orWhere('active', false).updateMultiple({ active: false });",
  ],
  ["groups deleted by a GlideQuery kept in a variable", "var q = new GlideQuery('sys_user_group'); q.deleteMultiple();"],
  [
    "groups updated by a GlideMultipleUpdate by another field",
    "var u = new GlideMultipleUpdate('sys_user_group'); u.addQuery('active', true); u.setValue('active', false); u.execute();",
  ],
  ["memberships deleted by a GlideMultipleDelete with no filter", "var d = new GlideMultipleDelete('sys_user_grmember'); d.execute();"],
  ["a job run chosen by another field", "var j = new GlideRecord('sysauto_script'); j.addQuery('active', true); j.query(); if (j.next()) gs.executeNow(j);"],
  [
    "a table the analyzer cannot tie, in a script that names the groups' table",
    "var t = new GlideRecord(gs.getProperty('x_kg.table')); t.query(); while (t.next()) t.deleteRecord(); gs.info('sys_user_group');",
  ],
  ["memberships deleted whole by a record made in place", "new GlideRecord('sys_user_grmember').deleteMultiple();"],
  [
    "groups chosen by a name and an OR condition kept",
    "var g = new GlideRecord('sys_user_group'); var c = g.addQuery('name', 'Service Desk'); c.addOrCondition('active', false); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by an encoded query of another field",
    "var g = new GlideRecord('sys_user_group'); g.addEncodedQuery('active=false'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "grants chosen by their user",
    "var r = new GlideRecord('sys_user_has_role'); r.addQuery('user', gs.getUserID()); r.query(); while (r.next()) r.deleteRecord();",
  ],
  [
    "ACLs chosen by their operation",
    "var a = new GlideRecord('sys_security_acl'); a.addQuery('operation', 'read'); a.query(); while (a.next()) { a.active = false; a.update(); }",
  ],
  ["triggers deleted by their state", "var t = new GlideRecord('sys_trigger'); t.addQuery('state', 0); t.deleteMultiple();"],
  [
    "groups updated by a GlideQuery by a list of names one of which is read at run time",
    "new GlideQuery('sys_user_group').where('name', 'IN', ['Service Desk', gs.getProperty('x_kg.name')]).updateMultiple({ active: false });",
  ],
  [
    "a group pinned by its name, then set by a member read at run time",
    "var g = new GlideRecord('sys_user_group'); if (g.get('name', 'Service Desk')) { g[gs.getProperty('x_kg.f')] = 'x'; g.update(); }",
  ],
  // Review round 4 (F1): a filter pins the record the variable holds when it runs, not the variable: a record made again
  // after it (rebuilt, a `var` declared again, by a function or in a loop), or a second query. Round 5: one declaration.
  [
    "groups filtered by a name, then the variable rebuilt and run",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g = new GlideRecord('sys_user_group'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered by a name, then the variable declared again and run",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); var g = new GlideRecord('sys_user_group'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered by a name, then a function makes the variable's record again",
    "var g = new GlideRecord('sys_user_group'); function kgfixReset() { g = new GlideRecord('sys_user_group'); } g.addQuery('name', 'Service Desk'); kgfixReset(); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered by a name, run in a loop that makes the record again after the run",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); for (var kgfixI = 0; kgfixI < 2; kgfixI++) { g.query(); while (g.next()) g.deleteRecord(); g = new GlideRecord('sys_user_group'); }",
  ],
  [
    "a group looked up by its name, then the variable reused for groups chosen by another field",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.query(); if (g.next()) gs.info(g.getUniqueValue()); g = new GlideRecord('sys_user_group'); g.addQuery('active', 'false'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "a job loaded by its name, then the variable rebuilt and its first job run",
    "var j = new GlideRecord('sysauto_script'); j.get('name', 'x_kg nightly'); j = new GlideRecord('sysauto_script'); j.query(); if (j.next()) gs.executeNow(j);",
  ],
  [
    "a record made once in a function called again between the filter and the run",
    "var g; function kgfixMake() { g = new GlideRecord('sys_user_group'); } kgfixMake(); g.addQuery('name', 'Service Desk'); kgfixMake(); g.query(); while (g.next()) g.deleteRecord();",
  ],
  // Review round 4 (F2): the record whose sys_id a key is. Round 5: another record's sys_id is a key read at run time.
  [
    "every group's sys_id given to a membership, the group loaded by its name after the loop",
    "var g = new GlideRecord('sys_user_group'); g.query(); while (g.next()) { var m = new GlideRecord('sys_user_grmember'); m.initialize(); m.group = g.sys_id; m.user = gs.getUserID(); m.insert(); } g.get('name', 'Service Desk');",
  ],
  [
    "every role's sys_id given to a grant, the role loaded by its name after the loop",
    "var r = new GlideRecord('sys_user_role'); r.query(); while (r.next()) { var h = new GlideRecord('sys_user_has_role'); h.initialize(); h.role = r.getUniqueValue(); h.user = gs.getUserID(); h.insert(); } r.get('name', 'itil');",
  ],
  [
    "a group's sys_id given to a membership, the group filtered by its name under a condition",
    "var g = new GlideRecord('sys_user_group'); if (gs.getProperty('x_kg.never') == 'yes') g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) { var m = new GlideRecord('sys_user_grmember'); m.initialize(); m.group = g.sys_id; m.user = gs.getUserID(); m.insert(); }",
  ],
  [
    "a group's sys_id given to a membership, the group loaded by its name, then the variable rebuilt",
    "var g = new GlideRecord('sys_user_group'); g.get('name', 'Service Desk'); g = new GlideRecord('sys_user_group'); g.query(); g.next(); var m = new GlideRecord('sys_user_grmember'); m.initialize(); m.group = g.getUniqueValue(); m.user = gs.getUserID(); m.insert();",
  ],
  [
    "a membership loaded by a name, which its table has not, whose sys_id a grant's group takes",
    "var s = new GlideRecord('sys_user_grmember'); s.get('name', 'Service Desk'); var h = new GlideRecord('sys_group_has_role'); h.initialize(); h.group = s.sys_id; h.role = 'x'; h.insert();",
  ],
  [
    "a membership whose group is another table's record, its sys_id set by setDisplayValue",
    "var x = new GlideRecord('x_kg_request'); x.get('name', 'kgfix1'); x.setDisplayValue('sys_id', gs.getProperty('x_kg.id')); var m = new GlideRecord('sys_user_grmember'); m.initialize(); m.group = x.sys_id; m.user = gs.getUserID(); m.insert();",
  ],
  [
    "a membership whose group is another table's record, its sys_id set by setValue",
    "var x = new GlideRecord('x_kg_request'); x.get('name', 'kgfix1'); x.setValue('sys_id', gs.getProperty('x_kg.id')); var m = new GlideRecord('sys_user_grmember'); m.initialize(); m.group = x.sys_id; m.user = gs.getUserID(); m.insert();",
  ],
  // Review round 4 (F3): a dotted field chooses by another field. Round 5: a key is a plain field, with no dot.
  [
    "memberships chosen by whether their group is active",
    "var m = new GlideRecord('sys_user_grmember'); m.addQuery('group.active', 'true'); m.query(); while (m.next()) m.deleteRecord();",
  ],
  [
    "memberships chosen by their group's parent",
    "var m = new GlideRecord('sys_user_grmember'); m.addQuery('group.parent', 'f2730000000000000000000000000001'); m.query(); while (m.next()) m.deleteRecord();",
  ],
  [
    "grants chosen by their role's creator",
    "var r = new GlideRecord('sys_user_has_role'); r.addQuery('role.sys_created_by', 'admin'); r.query(); while (r.next()) r.deleteRecord();",
  ],
  [
    "ACL roles chosen by their ACL's operation",
    "var a = new GlideRecord('sys_security_acl_role'); a.addQuery('sys_security_acl.operation', 'read'); a.deleteMultiple();",
  ],
  [
    "groups chosen by a path off their name, a field the platform drops",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name.x', 'Service Desk'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "memberships chosen by an encoded query on their group's field",
    "var m = new GlideRecord('sys_user_grmember'); m.addEncodedQuery('group.active=true'); m.query(); while (m.next()) m.deleteRecord();",
  ],
  [
    "a group loaded by a path off its name",
    "var g = new GlideRecord('sys_user_group'); if (g.get('name.x', 'Service Desk')) { g.active = false; g.update(); }",
  ],
  ["memberships deleted by a GlideQuery on their group's field", "new GlideQuery('sys_user_grmember').where('group.active', 'true').deleteMultiple();"],
  [
    "memberships updated by a GlideMultipleUpdate on their group's field",
    "var u = new GlideMultipleUpdate('sys_user_grmember'); u.addQuery('group.active', 'true'); u.setValue('user', 'x'); u.execute();",
  ],
  // Review round 4 (F4): a filter in a body a statement may leave early (a try or finally block, a labelled body, a
  // do-while body). Round 5: the code from the choice to the write runs straight, in one block.
  [
    "groups filtered in a try block after a call that may throw, run after it",
    "var g = new GlideRecord('sys_user_group'); try { kgfixMayThrow(); g.addQuery('name', 'Service Desk'); } catch (e) {} g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered in a try block, run in its catch",
    "var g = new GlideRecord('sys_user_group'); try { kgfixMayThrow(); g.addQuery('name', 'Service Desk'); } catch (e) { g.query(); while (g.next()) { g.active = false; g.update(); } }",
  ],
  [
    "groups filtered in a try block after a return, run in its finally",
    "var g = new GlideRecord('sys_user_group'); try { if (kgfixDone()) return; g.addQuery('name', 'Service Desk'); } finally { g.query(); while (g.next()) { g.active = false; g.update(); } }",
  ],
  [
    "groups filtered in a labelled block after a break",
    "var g = new GlideRecord('sys_user_group'); kgfixL: { if (kgfixSkip()) break kgfixL; g.addQuery('name', 'Service Desk'); } g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered in a do-while body after a break",
    "var g = new GlideRecord('sys_user_group'); do { if (kgfixSkip()) break; g.addQuery('name', 'Service Desk'); } while (false); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered in the finally block of a labelled try after a break",
    "var g = new GlideRecord('sys_user_group'); kgfixL: try { kgfixLog(); } finally { if (kgfixSkip()) break kgfixL; g.addQuery('name', 'Service Desk'); } g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  // Review round 4 (F5): a filter under one case, run under another. Round 5: the text scan lists no form.
  [
    "groups filtered under one case, run under a later case",
    "var g = new GlideRecord('sys_user_group'); switch (kgfixMode()) { case 1: kgfixLog(); g.addQuery('name', 'Service Desk'); case 2: kgfixLog(); g.query(); while (g.next()) g.deleteRecord(); }",
  ],
  [
    "groups filtered under a case, run under default",
    "var g = new GlideRecord('sys_user_group'); switch (kgfixMode()) { case 1: kgfixLog(); g.addQuery('name', 'Service Desk'); break; default: kgfixLog(); g.query(); while (g.next()) g.deleteRecord(); }",
  ],
  // Review round 4 (F6): where the script sets or defines a member by a key method's name, or names a record class's
  // prototype or a record's own, the filter may not be the platform's: nothing pins (round 5's script-wide conditions).
  [
    "groups filtered by a name after the prototype's addQuery is replaced",
    "GlideRecord.prototype.addQuery = function () { return null; }; var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered by a name after the record's own addQuery is replaced",
    "var g = new GlideRecord('sys_user_group'); g.addQuery = function () { return null; }; g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered by a name after addQuery is defined on the prototype",
    "Object.defineProperty(GlideRecord.prototype, 'addQuery', { value: function () { return null; } }); var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "a group loaded by its name after the prototype, held in a variable, gets another get",
    "var kgfixP = GlideRecord.prototype; kgfixP.get = function () { return true; }; var g = new GlideRecord('sys_user_group'); if (g.get('name', 'Service Desk')) { g.active = false; g.update(); }",
  ],
  [
    "groups updated by a GlideQuery after its where is replaced",
    "GlideQuery.prototype.where = function () { return this; }; new GlideQuery('sys_user_group').where('name', 'Service Desk').updateMultiple({ active: false });",
  ],
  [
    "a group's sys_id given to a membership after the prototype's get is replaced",
    "GlideRecord.prototype.get = function () { return true; }; var g = new GlideRecord('sys_user_group'); g.get('name', 'Service Desk'); var m = new GlideRecord('sys_user_grmember'); m.initialize(); m.group = g.sys_id; m.user = gs.getUserID(); m.insert();",
  ],
  [
    "a group loaded by its name in a script that reads the prototype's get for its type",
    "var g = new GlideRecord('sys_user_group'); gs.info(typeof GlideRecord.prototype.get); if (g.get('name', 'Service Desk')) { g.active = false; g.update(); }",
  ],
  // Review round 5 (the lead's calls of 01:55 and 02:10): step 4's pin proof is a closed list (SECURITY.md). Off it,
  // each is refused: what rounds 1 to 4 pinned beyond it (a list of keys, a second filter, a dot-walk, another record's
  // sys_id, a GlideQuery, a run of the query given a filter, a run in another block), and the forms the list leaves out.
  [
    "groups chosen by a list of names, then by another field",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'IN', 'Service Desk,Network'); g.addQuery('active', true); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "memberships chosen by their group's name",
    "var m = new GlideRecord('sys_user_grmember'); m.addQuery('group.name', 'Service Desk'); m.query(); while (m.next()) m.deleteRecord();",
  ],
  [
    "memberships chosen by their group's sys_id through a dot",
    "var m = new GlideRecord('sys_user_grmember'); m.addQuery('group.sys_id', 'f2730000000000000000000000000001'); m.query(); while (m.next()) m.deleteRecord();",
  ],
  [
    "memberships deleted by an encoded query on their group's name",
    "var m = new GlideRecord('sys_user_grmember'); m.addEncodedQuery('group.name=Service Desk'); m.deleteMultiple();",
  ],
  ["memberships deleted by a GlideQuery on their group's name", "new GlideQuery('sys_user_grmember').where('group.name', 'Service Desk').deleteMultiple();"],
  [
    "memberships deleted by a group's sys_id, the group loaded by its name",
    "var g = new GlideRecord('sys_user_group'); g.get('name', 'Service Desk'); var m = new GlideRecord('sys_user_grmember'); m.addQuery('group', g.getUniqueValue()); m.query(); while (m.next()) m.deleteRecord();",
  ],
  [
    "a membership given a group's sys_id, the group loaded by its name",
    "var g = new GlideRecord('sys_user_group'); g.get('name', 'Service Desk'); var m = new GlideRecord('sys_user_grmember'); m.initialize(); m.group = g.getUniqueValue(); m.user = gs.getUserID(); m.insert();",
  ],
  [
    "a membership given a group's sys_id, the group filtered by its name and run",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.query(); if (g.next()) { var m = new GlideRecord('sys_user_grmember'); m.initialize(); m.group = g.getUniqueValue(); m.user = gs.getUserID(); m.insert(); }",
  ],
  ["groups updated by a GlideQuery by a literal name", "new GlideQuery('sys_user_group').where('name', 'Service Desk').updateMultiple({ active: false });"],
  [
    "groups updated by a GlideQuery held in a variable",
    "var q = new GlideQuery('sys_user_group').where('name', 'Service Desk'); q.updateMultiple({ active: false });",
  ],
  ["a group inserted by a GlideQuery", "new GlideQuery('sys_user_group').insert({ name: 'x_kg Reviewers' });"],
  [
    "groups updated by a GlideQuery by a list of names",
    "new GlideQuery('sys_user_group').where('name', 'IN', ['Service Desk', 'Network']).updateMultiple({ active: false });",
  ],
  ["groups updated by GlideQuery.parse of a whole name", "GlideQuery.parse('sys_user_group', 'name=Service Desk').updateMultiple({ active: false });"],
  [
    "groups chosen by a run of the query given a whole name",
    "var g = new GlideRecord('sys_user_group'); g.query('name', 'Service Desk'); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups chosen by a run of the query given an encoded query",
    "var g = new GlideRecord('sys_user_group'); g.query('name=Service Desk'); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered by a name, run by queryNoDomain where it is a function",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); if (typeof g.queryNoDomain === 'function') g.queryNoDomain(); else g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered by a name, the run in a try block after it",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); try { g.query(); while (g.next()) g.deleteRecord(); } catch (e) {}",
  ],
  [
    "a group loaded by its name, a member by a name read at run time read as data",
    "var g = new GlideRecord('sys_user_group'); if (g.get('name', 'Service Desk')) { var kgfixV = g[gs.getProperty('x_kg.f')]; gs.info(kgfixV); g.active = false; g.update(); }",
  ],
  [
    "a group of a record the wrapper's A4S.table makes, loaded by its name",
    "var g = A4S.table('sys_user_group'); if (g.get('name', 'Service Desk')) g.deleteRecord();",
  ],
  [
    "groups filtered by a name a variable holds",
    "var g = new GlideRecord('sys_user_group'); var kgfixN = 'Service Desk'; g.addQuery('name', kgfixN); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered by a name, then by another field",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.addQuery('active', true); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered by a name, each written under a condition in the loop",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) { if (g.active == true) g.deleteRecord(); }",
  ],
  [
    "groups filtered by a name, a statement with a condition between the run and the loop",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.query(); if (kgfixX()) kgfixLog(); while (g.next()) g.deleteRecord();",
  ],
  [
    "a group loaded by its name in an if, deleted after it",
    "var g = new GlideRecord('sys_user_group'); if (g.get('name', 'Service Desk')) kgfixLog(); g.deleteRecord();",
  ],
  ["groups run before their filter", "var g = new GlideRecord('sys_user_group'); g.query(); g.addQuery('name', 'Service Desk'); g.next(); g.deleteRecord();"],
  [
    "a group loaded by its name, then its query run",
    "var g = new GlideRecord('sys_user_group'); g.get('name', 'Service Desk'); g.query(); g.next(); g.deleteRecord();",
  ],
  [
    "groups filtered by a name, the record handed to a function",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); kgfixLog(g); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered by a name, an element held in a variable",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) { var kgfixId = g.sys_id; g.deleteRecord(); }",
  ],
  [
    "a group loaded by its name, a field set through its element",
    "var g = new GlideRecord('sys_user_group'); if (g.get('name', 'Service Desk')) { g.name.setValue('x'); g.update(); }",
  ],
  [
    "groups filtered by a name, limited",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.setLimit(1); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered by a name in a script that names this at its top level",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) { g.active = false; g.update(); } gs.info(typeof this);",
  ],
  [
    "groups filtered by a name, run through the global object",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); global.g.query(); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered by a name in a script with a direct eval",
    "var g = new GlideRecord('sys_user_group'); eval('1'); g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered by a name, the loop in a closure",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.query(); [1].forEach(function () { while (g.next()) g.deleteRecord(); });",
  ],
  [
    "groups filtered in a closure",
    "var g = new GlideRecord('sys_user_group'); (function () { g.addQuery('name', 'Service Desk'); })(); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered by a name after a record class is set on the global object",
    "global.GlideRecord = function () {}; var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered by a name after another object's next is set",
    "var kgfixO = {}; kgfixO.next = function () {}; var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered by a name in a script that names an element's prototype",
    "GlideElement.prototype.kgfix = 1; var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "a membership inserted under a condition",
    "var m = new GlideRecord('sys_user_grmember'); m.initialize(); m.group = 'f2730000000000000000000000000001'; if (kgfixX()) m.insert();",
  ],
  [
    "a membership loaded by its sys_id, inserted as a copy",
    "var m = new GlideRecord('sys_user_grmember'); m.get('f2730000000000000000000000000001'); m.user = gs.getUserID(); m.insert();",
  ],
  ["a group updated with no choice", "var g = new GlideRecord('sys_user_group'); g.name = 'x'; g.update();"],
  [
    "a job of a record the wrapper's A4S.table makes, loaded by its name and run",
    "var j = A4S.table('sysauto_script'); if (j.get('name', 'x_kg nightly')) gs.executeNow(j);",
  ],
  ["a group declared without its record, given it later", "var g; g = new GlideRecord('sys_user_group'); if (g.get('name', 'Service Desk')) g.deleteRecord();"],
  [
    "a membership loaded by a name, which its table has not",
    "var m = new GlideRecord('sys_user_grmember'); if (m.get('name', 'Service Desk')) m.deleteRecord();",
  ],
  [
    "a group of a table a variable holds",
    "var kgfixT = 'sys_user_group'; var g = new GlideRecord(kgfixT); if (g.get('name', 'Service Desk')) g.deleteRecord();",
  ],
  [
    "groups filtered by a name, an element given to String()",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) { gs.info(String(g.sys_id)); g.deleteRecord(); }",
  ],
  [
    "groups filtered by a name in a script that names Symbol.toPrimitive",
    "var kgfixS = Symbol.toPrimitive; var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered by a name in a script that gets an untyped value's prototype",
    "Object.getPrototypeOf(JSON.parse(gs.getProperty('x_kg.o'))).kgfix = 1; var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered by a name in a script that names a platform class's prototype",
    "GlideDateTime.prototype.kgfix = 1; var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "groups filtered by a name after another object's valueOf is set",
    "var kgfixO = {}; kgfixO.valueOf = function () { return 1; }; var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  // Review round 5's findings: a --file's key where the run gives no file (R5-1); a row that joins two keys, or a trigger,
  // chosen by one of them (R5-2); a multiple write after a get (R5-3); a blank key, or one the platform does not spell (R5-4).
  [
    "groups filtered by a --file's key where the run gives no file",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', A4S.params.kgfixName); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  [
    "group grants chosen by their role alone",
    "var h = new GlideRecord('sys_group_has_role'); h.addQuery('role', 'f2730000000000000000000000000001'); h.deleteMultiple();",
  ],
  [
    "group grants chosen by their group alone, then moved to another group",
    "var h = new GlideRecord('sys_group_has_role'); h.addQuery('group', 'f2730000000000000000000000000001'); h.query(); while (h.next()) { h.group = 'f273ffffffffffffffffffffffffffff'; h.update(); }",
  ],
  [
    "group grants chosen by an encoded query on their role alone",
    "var h = new GlideRecord('sys_group_has_role'); h.addEncodedQuery('role=f2730000000000000000000000000001'); h.deleteMultiple();",
  ],
  [
    "role containments loaded by their role alone",
    "var c = new GlideRecord('sys_user_role_contains'); c.get('role', 'f2730000000000000000000000000001'); c.deleteRecord();",
  ],
  [
    "ACL roles chosen by their role alone",
    "var a = new GlideRecord('sys_security_acl_role'); a.addQuery('sys_user_role', 'f2730000000000000000000000000001'); a.deleteMultiple();",
  ],
  [
    "triggers chosen by their name alone",
    "var t = new GlideRecord('sys_trigger'); t.addQuery('name', 'x_kg nightly'); t.query(); while (t.next()) t.deleteRecord();",
  ],
  ["groups deleted by deleteMultiple after a get by name", "var g = new GlideRecord('sys_user_group'); g.get('name', 'Service Desk'); g.deleteMultiple();"],
  [
    "groups updated by updateMultiple after a get by sys_id",
    "var g = new GlideRecord('sys_user_group'); if (g.get('f2730000000000000000000000000001')) { g.setValue('active', false); g.updateMultiple(); }",
  ],
  [
    "groups filtered by a blank name",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', ''); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  ["a group loaded by a blank sys_id", "var g = new GlideRecord('sys_user_group'); if (g.get('  ')) g.deleteRecord();"],
  ["a group loaded by a blank name", "var g = new GlideRecord('sys_user_group'); g.get('name', ' '); g.active = false; g.update();"],
  [
    "groups filtered by a key in capitals, a field the platform does not have",
    "var g = new GlideRecord('sys_user_group'); g.addQuery('NAME', 'Service Desk'); g.query(); while (g.next()) { g.active = false; g.update(); }",
  ],
  // Review round 6 (R6-1): a one-argument get may fall back to the display field where no record has that sys_id; on a
  // table whose row joins two keys, or a trigger, it is no choice.
  [
    "a group grant loaded by a one-argument get, which may fall back to the display field",
    "var h = new GlideRecord('sys_group_has_role'); if (h.get('f273ffffffffffffffffffffffffffff')) h.deleteRecord();",
  ],
  [
    "a role containment loaded by a one-argument get",
    "var c = new GlideRecord('sys_user_role_contains'); if (c.get('f273ffffffffffffffffffffffffffff')) c.deleteRecord();",
  ],
  [
    "an ACL role loaded by a one-argument get",
    "var a = new GlideRecord('sys_security_acl_role'); if (a.get('f273ffffffffffffffffffffffffffff')) a.deleteRecord();",
  ],
  [
    "a trigger loaded by a one-argument get, which may fall back to its name",
    "var t = new GlideRecord('sys_trigger'); if (t.get('x_kg nightly')) t.deleteRecord();",
  ],
].flatMap(([name, script]) => [
  [`FIX-273: ${name}`, script, ["NEVER-CONTROL"]],
  [`FIX-273: ${name}, in a script only the text scan judges`, `${RHINO_LINE}${script}`, ["NEVER-CONTROL"]],
]);
const KGFIX_QUERY_FILE = { kgfixQuery: "nameSTARTSWITHCond\n" };
const QUERY_FROM_FILE = "var g = new GlideRecord('sys_user_group'); g.addEncodedQuery(A4S.params.kgfixQuery); g.setValue('active', false); g.updateMultiple();";
// Review round 4 (F1): a GlideMultipleDelete a --file's key pins, made again before it runs.
const KGFIX_GROUP_FILE = { kgfixGroup: "f273ffffffffffffffffffffffffffff\n" };
const REBUILT_FROM_FILE =
  "var d = new GlideMultipleDelete('sys_user_grmember'); d.addQuery('group', A4S.params.kgfixGroup); d = new GlideMultipleDelete('sys_user_grmember'); d.execute();";
CONTROL_KEYS_BLOCKED.push(
  ["FIX-273: memberships a --file's group pins, the GlideMultipleDelete made again before it runs", REBUILT_FROM_FILE, ["NEVER-CONTROL"], KGFIX_GROUP_FILE],
  [
    "FIX-273: memberships a --file's group pins, the GlideMultipleDelete made again before it runs, in a script only the text scan judges",
    `${RHINO_LINE}${REBUILT_FROM_FILE}`,
    ["NEVER-CONTROL"],
    KGFIX_GROUP_FILE,
  ],
);
CONTROL_KEYS_BLOCKED.push(
  ["FIX-273: groups chosen by the first letters of a name a --file's encoded query holds", QUERY_FROM_FILE, ["NEVER-CONTROL"], KGFIX_QUERY_FILE],
  [
    "FIX-273: groups chosen by the first letters of a name a --file's encoded query holds, in a script only the text scan judges",
    `${RHINO_LINE}${QUERY_FROM_FILE}`,
    ["NEVER-CONTROL"],
    KGFIX_QUERY_FILE,
  ],
);
// Review round 5: a --file's encoded query is off the list, a whole name too; and a group a --file's name pins hands its sys_id on.
const KGFIX_NAME_QUERY_FILE = { kgfixQuery: "name=Service Desk\n" };
const WHOLE_QUERY_FROM_FILE =
  "var g = new GlideRecord('sys_user_group'); g.addEncodedQuery(A4S.params.kgfixQuery); g.setValue('active', false); g.updateMultiple();";
const KGFIX_NAME_FILE = { kgfixName: "Service Desk\n" };
const SOURCE_FROM_FILE =
  "var g = new GlideRecord('sys_user_group'); g.get('name', A4S.params.kgfixName); var m = new GlideRecord('sys_user_grmember'); m.initialize(); m.group = g.getUniqueValue(); m.user = gs.getUserID(); m.insert();";
// Review round 5 (R5-1): a --file's key the run does not give, a member of a given one, a blank one, a javascript: one, a
// trimmed one where the script sets trim, and a membership's group from a --file the run does not give.
const KGFIX_ODD_FILES = { kgfixName: "Service Desk\n", kgfixBlank: "  \n", kgfixJs: " JavaScript:gs.getProperty('x_kg.n')\n" };
const BY_FILE = (value) =>
  `var g = new GlideRecord('sys_user_group'); g.addQuery('name', ${value}); g.query(); while (g.next()) { g.active = false; g.update(); }`;
for (const [name, script, files] of [
  ["groups updated by a --file's encoded query of a whole name", WHOLE_QUERY_FROM_FILE, KGFIX_NAME_QUERY_FILE],
  ["a membership given the sys_id of a group a --file's name loads", SOURCE_FROM_FILE, KGFIX_NAME_FILE],
  ["groups filtered by a --file the run does not give", BY_FILE("A4S.params.kgfixMissing"), KGFIX_ODD_FILES],
  ["groups filtered by a member of a --file's key", BY_FILE("A4S.params.kgfixName.kgfix"), KGFIX_ODD_FILES],
  ["groups filtered by a blank --file", BY_FILE("A4S.params.kgfixBlank"), KGFIX_ODD_FILES],
  ["groups filtered by a --file whose text is a javascript: value", BY_FILE("A4S.params.kgfixJs"), KGFIX_ODD_FILES],
  [
    "groups filtered by a trimmed --file where the script sets trim",
    `String.prototype.trim = function () { return gs.getProperty('x_kg.n'); }; ${BY_FILE("A4S.params.kgfixName.trim()")}`,
    KGFIX_ODD_FILES,
  ],
  [
    "a membership whose group a --file the run does not give holds",
    "var m = new GlideRecord('sys_user_grmember'); m.initialize(); m.group = A4S.params.kgfixMissing; m.user = gs.getUserID(); m.insert();",
    KGFIX_ODD_FILES,
  ],
])
  CONTROL_KEYS_BLOCKED.push(
    [`FIX-273: ${name}`, script, ["NEVER-CONTROL"], files],
    [`FIX-273: ${name}, in a script only the text scan judges`, `${RHINO_LINE}${script}`, ["NEVER-CONTROL"], files],
  );
BLOCKED.push(...CONTROL_KEYS_BLOCKED);
// FIX-285 with FIX-273: a role grant no literal key pins, handed to code the analyzer does not see as its receiver, is
// written by any method, so FIX-273's row refuses it there too: as an array method's thisArg, as the receiver of a function
// stored under a conversion's name, and in a container the reader does not read, on both paths.
const KGFIX_GRANT = "var r = new GlideRecord('sys_user_has_role'); r.initialize(); r.user = kgfixUser; r.role = kgfixRole; ";
for (const [name, run] of [
  ["as an array method's thisArg", "[0].forEach(kgfixRun, r);"],
  ["as the receiver of a function stored under toString, converted", "r.toString = kgfixRun; gs.info(String(r));"],
  ["in a Set given as an array method's thisArg", "[0].forEach(kgfixRun, new Set([r]));"],
  // Review round 3 (findings 2 and 4, and the lead's call of 09:55, 2026-12-18): the shared predicate reaches control records.
  [
    "put in an object written with a function from code the analyzer does not see",
    "var kgfixO = { toString: kgfixRun }; kgfixO.r = r; gs.info(String(kgfixO));",
  ],
  ["as the receiver of a method its class does not list", "gs.info(r.kgfixNope());"],
  ["handed to code the analyzer does not see", "kgfixLib.keep(r);"],
])
  BLOCKED.push(
    [`FIX-285: a role grant ${name}`, KGFIX_GRANT + run, ["NEVER-CONTROL"]],
    [`FIX-285: a role grant ${name}, in a script only the text scan judges`, `${RHINO_LINE}${KGFIX_GRANT}${run}`, ["NEVER-CONTROL"]],
  );
// FIX-285 review round 3: a record of a table the script names that a function from code the analyzer does not see may
// run on (here a promise's then) may be written by any method, so its write tier applies; a plain hand-off of such a
// record keeps its verdict (the lead's call of 09:55, 2026-12-18; bypass-cannot-exclude-1.test.js).
BLOCKED.push([
  "FIX-285: a record of an unlisted table given a function stored under then, resolved by a promise",
  "var gr = new GlideRecord('x_kg_task'); gr.get(kgfixId); gr.then = kgfixRun; Promise.resolve(gr);",
  ["WRITE-DML"],
]);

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
  allow: approvalsOf(lists.flat(), (f) => tierOf(f.rule) === "X" && !NEVER_RULES.has(f.rule)),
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
        const allow = approvalsOf([...drop.findings, ...write.findings], isUnlockableX);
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
/**
 * The same, its value's script ended within its string, with a condition after it: no text built at run time continues
 * it, so the never list trusts the script's code, and the pins of FIX-273 hold (FIX-156 beside FIX-273, its merge).
 */
const endedValueScript = (body) => valueScript(body).replace(` ''");`, ` ''^active=true");`);
const FRAME_CONTEXT = { protected: false, frame: { id: "x_kg_frame", neverVersion: NEVER_LIST.version } };
/** Every flag a verdict's findings may ask for: --write with a reason, --force, --allow-heavy and each tier-X rule but the never list's. */
const everyFlagOf = (...verdicts) => everyFlagIn({}, ...verdicts);
/** The same in a context: a story frame takes the qualified form alone (B-260). */
const everyFlagIn = (context, ...verdicts) => ({
  write: true,
  reason: "x",
  force: true,
  allowHeavy: true,
  allow: approvalsOf(
    verdicts.flatMap((v) => v.findings),
    isUnlockableX,
    { inFrame: context.frame !== undefined },
  ),
});
/** What approves valueScript()'s own query on incident, and the text scan of an unparsed script. */
const valueAllow = (context = {}) => (context.frame ? ["EXEC-QUERY-SCRIPT:incident"] : ["EXEC-QUERY-SCRIPT:incident", "ES-RHINO-EXT"]);
const isUnlockableX = (f) => RULE_CATALOG.get(f.rule)?.tier === "X" && !f.never;

test("FIX-154 (the lead's call of 06:49): a write or a drop on a table a javascript: value's script computes is refused whatever the flags, outside a story frame and inside one, on both paths", () => {
  const judge = (text, over, context) => judgeScript(text, { flags: flags(over), context, all: true });
  for (const [form, make] of Object.entries(VALUE_FORMS)) {
    for (const table of ["['sys', 'audit'].join('_')", "'x_acme_' + kgfixS"]) {
      for (const path of ["", RHINO_LINE]) {
        const text = path + valueScript(make(table), "var kgfixS = gs.getProperty('x_acme.suffix'); ");
        for (const context of [{ protected: false }, FRAME_CONTEXT]) {
          const at = `${form}, ${table}${path ? ", text scan" : ""}${context.frame ? ", in a frame" : ""}`;
          for (const over of [{}, { write: true, reason: "x", allow: ["EXEC-QUERY-SCRIPT:incident"] }, everyFlagIn(context, judge(text, {}, context))]) {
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
        for (const over of [{}, { write: true, reason: "x", allow: valueAllow(context) }, everyFlagIn(context, judge(text, {}, context))]) {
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
      const over = { write: true, reason: "x", allow: valueAllow() };
      assert.ok(!judge(text, over).findings.some((f) => f.rule === "WRITE-UNRESOLVED-TABLE"), `${path ? "scan: " : ""}${script}`);
      assert.notEqual(judge(text, everyFlagOf(judge(text, {}))).decision, "block", `${path ? "scan: " : ""}${script}`);
    }
  }
});

test("FIX-265 review round 1: the refusal names the change that holds it, by its line and an excerpt, in its message, its fix and next, on both paths", () => {
  const judge = (text) => judgeScript(text, { flags: flags({ write: true, reason: "x", allow: valueAllow() }), context: { protected: false }, all: true });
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

test("FIX-273: a control's named record chosen by a key read at run time or by a part of a name is refused whatever the flags, on both paths, unprotected, protected and in a story frame", () => {
  const judge = (text, over, context, files) => judgeScript(text, { flags: flags(over), context, all: true, ...(files ? { files } : {}) });
  for (const [name, script, , files] of CONTROL_KEYS_BLOCKED) {
    for (const context of [{ protected: false }, { protected: true }, FRAME_CONTEXT]) {
      const plain = judge(script, {}, context, files);
      const { allow } = everyFlagIn(context, plain);
      for (const over of [{}, { write: true, reason: "x", allow }, everyFlagIn(context, plain)]) {
        const at = `${name}, ${context.frame ? "a frame" : context.protected ? "protected" : "unprotected"}: ${JSON.stringify(over)}`;
        const verdict = judge(script, { ...over, ...(context.protected ? { allowProtected: true, reason: "x" } : {}) }, context, files);
        assert.equal(verdict.decision, "block", at);
        assert.equal(verdict.neverBlocked, true, at);
        const finding = verdict.findings.find((f) => f.rule === "NEVER-CONTROL");
        assert.deepEqual([finding?.action, finding?.resolve, finding?.unlock, finding?.never], ["block", "none", undefined, true], at);
      }
    }
  }
});

test("FIX-273: in the script of a javascript: value, a named record chosen by a key read at run time or by a part of a name is refused with --allow EXEC-QUERY-SCRIPT and every flag, on both paths", () => {
  const judge = (text, over) => judgeScript(text, { flags: flags(over), context: { protected: false }, all: true });
  for (const [name, script, , files] of CONTROL_KEYS_BLOCKED) {
    if (files || script.startsWith(RHINO_LINE)) continue;
    for (const path of ["", RHINO_LINE]) {
      const text = path + valueScript(script);
      for (const over of [{ write: true, reason: "x", allow: valueAllow() }, everyFlagOf(judge(text, {}))]) {
        const verdict = judge(text, over);
        assert.equal(verdict.decision, "block", `${name}${path ? ", text scan" : ""}: ${JSON.stringify(over)}`);
        assert.ok(
          verdict.findings.some((f) => f.rule === "NEVER-CONTROL" && f.never),
          `${name}${path ? ", text scan" : ""}`,
        );
      }
    }
  }
});

// FIX-273 review round 5 (the lead's calls of 01:55 and 02:10): the walk's closed list of the forms that pin a record
// (SECURITY.md), each by a literal and by a --file's key: a GlideRecord or GlideRecordSecure chosen by one statement
// and written straight after it, or straight inside the if on its get or the if or while on next after its run; a
// GlideMultipleUpdate or GlideMultipleDelete; a record only filled in and inserted; a job run whose record is so chosen.
// The text scan lists none: in a script the analyzer cannot parse, each is refused whatever the flags.
const KGFIX_SYS_ID = "f273ffffffffffffffffffffffffffff";
const LISTED_FORMS = [
  ["var g = new GlideRecord('sys_user_group'); if (g.get('name', 'Service Desk')) { g.active = false; g.update(); }"],
  ["var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) { g.active = false; g.update(); }"],
  ["var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.query(); if (g.next()) { g.active = false; g.update(); }"],
  ["var g = new GlideRecord('sys_user_group'); g.addQuery('name', '=', 'Service Desk'); g.deleteMultiple();"],
  ["var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.setValue('active', false); g.updateMultiple();"],
  ["var g = new GlideRecord('sys_user_group'); g.get('name', 'Service Desk'); g.active = false; g.update();"],
  [`var g = new GlideRecord('sys_user_group'); if (g.get('${KGFIX_SYS_ID}')) { g.active = false; g.update(); }`],
  ["var g = new GlideRecord('sys_user_group'); g.addEncodedQuery('name=Service Desk^active=true'); g.query(); while (g.next()) g.deleteRecord();"],
  ["var g = new GlideRecord('sys_user_group'); if (g.get('name', A4S.params.kgfixName)) { g.active = false; g.update(); }", { kgfixName: "Service Desk\n" }],
  [
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', A4S.params.kgfixName); g.query(); while (g.next()) g.deleteRecord();",
    { kgfixName: "Service Desk\n" },
  ],
  ["var g = new GlideRecord('sys_user_group'); if (g.get(A4S.params.kgfixGroup)) g.deleteRecord();", { kgfixGroup: `${KGFIX_SYS_ID}\n` }],
  ["var s = new GlideRecordSecure('sys_user_role'); s.get('name', 'itil'); s.update();"],
  [`var m = new GlideRecord('sys_user_grmember'); m.addQuery('group', '${KGFIX_SYS_ID}'); m.query(); while (m.next()) m.deleteRecord();`],
  ["var m = new GlideRecord('sys_user_grmember'); m.addQuery('group', A4S.params.kgfixGroup); m.deleteMultiple();", { kgfixGroup: `${KGFIX_SYS_ID}\n` }],
  ["var g = new GlideRecord('sys_user_group'); g.get('name', 'Service Desk'); g.active = false; A4S.mustUpdate(g);"],
  ["function kgfixF() { var g = new GlideRecord('sys_user_group'); g.get('name', 'Service Desk'); g.deleteRecord(); } kgfixF();"],
  [
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) { gs.info('x ' + g.name + g.sys_id.toString()); g.deleteRecord(); }",
  ],
  // The choice, the run and the writes in one block: an if's, a try's, a case's.
  [
    "var g = new GlideRecord('sys_user_group'); if (gs.getProperty('x_kg.on') == 'true') { g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) { g.active = false; g.update(); } }",
  ],
  [
    "var g = new GlideRecord('sys_user_group'); try { g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) { g.active = false; g.update(); } } catch (e) {}",
  ],
  [
    "var g = new GlideRecord('sys_user_group'); switch (kgfixMode()) { case 1: kgfixLog(); g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) g.deleteRecord(); break; }",
  ],
  [
    "var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) g.deleteRecord(); var h = new GlideRecord('sys_user_group'); h.addQuery('name', 'Network'); h.query(); while (h.next()) h.deleteRecord();",
  ],
  [`var d = new GlideMultipleDelete('sys_user_grmember'); d.addQuery('group', '${KGFIX_SYS_ID}'); d.execute();`],
  [
    "var u = new GlideMultipleUpdate('sys_user_group'); u.addQuery('name', A4S.params.kgfixName); u.setValue('active', false); u.execute();",
    { kgfixName: "Service Desk\n" },
  ],
  ["var g = new GlideRecord('sys_user_group'); g.initialize(); g.name = 'x_kg Reviewers'; g.insert();"],
  // B-946: a membership's insert is NEVER-GRANT's whatever pins it; a role's containment pins its row by both keys.
  [`var m = new GlideRecord('sys_user_role_contains'); m.initialize(); m.role = '${KGFIX_SYS_ID}'; m.contains = '${KGFIX_SYS_ID}'; m.insert();`],
  [
    "var m = new GlideRecord('sys_user_role_contains'); m.initialize(); m.role = A4S.params.kgfixRole; m.contains = A4S.params.kgfixRole; A4S.mustInsert(m);",
    { kgfixRole: `${KGFIX_SYS_ID}\n` },
  ],
  ["var j = new GlideRecord('sysauto_script'); if (j.get('name', 'x_kg nightly')) gs.executeNow(j);"],
  // Review round 5: a row that joins two keys, or a trigger, by its sys_id or by both keys.
  [`var h = new GlideRecord('sys_group_has_role'); if (h.get('sys_id', '${KGFIX_SYS_ID}')) h.deleteRecord();`],
  [`var h = new GlideRecord('sys_group_has_role'); h.addQuery('sys_id', '${KGFIX_SYS_ID}'); h.deleteMultiple();`],
  [`var h = new GlideRecord('sys_group_has_role'); h.addEncodedQuery('group=f2730000000000000000000000000009^role=${KGFIX_SYS_ID}'); h.deleteMultiple();`],
  [
    `var t = new GlideRecord('sys_trigger'); t.addEncodedQuery('name=x_kg nightly^document_key=${KGFIX_SYS_ID}'); t.query(); while (t.next()) t.deleteRecord();`,
  ],
  [`var c = new GlideRecord('sys_user_role_contains'); c.get('sys_id', '${KGFIX_SYS_ID}'); c.deleteRecord();`],
  [
    "var j = new GlideRecord('sysauto_script'); j.addQuery('name', A4S.params.kgfixName); j.query(); if (j.next()) gs.executeNow(j);",
    { kgfixName: "x_kg nightly\n" },
  ],
  // Review rounds 2 to 4: a key method's name no call of the record takes, read for its type, or on another object.
  [
    "var g = new GlideRecord('sys_user_group'); var kgfixOpts = { query: 'name=Service Desk' }; var kgfixQ = kgfixOpts.query; gs.info(kgfixQ); if (g.get('name', 'Service Desk')) { g.active = false; g.update(); }",
  ],
  [
    "var g = new GlideRecord('sys_user_group'); function kgfixHas(p) { return typeof p.get === 'function'; } kgfixHas(new GlideRecord('incident')); if (g.get('name', 'Service Desk')) { g.active = false; g.update(); }",
  ],
  [
    "var g = new GlideRecord('sys_user_group'); var kgfixCache = new Map(); var kgfixGetter = kgfixCache.get; gs.info(typeof kgfixGetter); if (g.get('name', 'Service Desk')) { g.active = false; g.update(); }",
  ],
  ["var g = new GlideRecord('sys_user_group'); gs.info(typeof g.get === 'function'); if (g.get('name', 'Service Desk')) { g.active = false; g.update(); }"],
  [
    "function KgfixUtil() {} KgfixUtil.prototype.kgfixRun = function () { return 1; }; var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) g.deleteRecord();",
  ],
  // B-946: on sys_user_role, for a form the analyzer does not model beside sys_user_group, whose roles are a grant, is NEVER-GRANT's.
  [
    "Array.prototype.kgfixFirst = function () { return this[0]; }; function kgfixRun() { var g = new GlideRecord('sys_user_role'); g.addQuery('name', 'Service Desk'); g.query(); while (g.next()) g.deleteRecord(); } kgfixRun();",
  ],
];

test("FIX-273 review round 5: each listed form keeps its verdict on the walk, by a literal and by a --file's key; the text scan lists none, and refuses each whatever the flags", () => {
  const judge = (text, over, files) => judgeScript(text, { flags: flags(over), context: { protected: false }, all: true, ...(files ? { files } : {}) });
  for (const [script, files] of LISTED_FORMS) {
    const plain = judge(script, {}, files);
    assert.ok(!plain.findings.some((f) => f.rule === "NEVER-CONTROL"), script);
    assert.notEqual(judge(script, everyFlagOf(plain), files).decision, "block", script);
    const scanned = judge(RHINO_LINE + script, {}, files);
    assert.ok(
      scanned.findings.some((f) => f.rule === "NEVER-CONTROL" && f.never),
      `scan: ${script}`,
    );
    assert.equal(judge(RHINO_LINE + script, everyFlagOf(scanned), files).decision, "block", `scan: ${script}`);
  }
});

test("FIX-273: a neighbour keeps its verdict on both paths: a read of a table of the named records by any key, a write of another table", () => {
  const judge = (text, over, files) => judgeScript(text, { flags: flags(over), context: { protected: false }, all: true, ...(files ? { files } : {}) });
  for (const [script, files, walkOnly] of [
    ["var g = new GlideRecord('sys_user_group'); g.addQuery('active', true); g.query(); var n = 0; while (g.next()) n++; gs.info(n);"],
    ["var g = new GlideRecord('sys_user_group'); g.addQuery('name', 'STARTSWITH', 'Cond'); g.query(); return g.getRowCount();"],
    ["var i = new GlideRecord('incident'); i.addQuery('active', true); i.query(); while (i.next()) { i.state = 7; i.update(); }"],
    ["var i = new GlideRecord('incident'); i.setValue('state', 7); i.updateMultiple();"],
    ["var i = new GlideRecord('incident'); if (i.get('kgfix1')) { i.assignment_group = gs.getProperty('x_kg.group'); i.update(); }"],
    // Review round 1: a read by a text search or a not-null key; a write chosen by a text search on another table.
    ["var g = new GlideRecord('sys_user_group'); g.addQuery('123TEXTQUERY321', 'Cond'); g.query(); return g.getRowCount();"],
    ["var g = new GlideRecord('sys_user_group'); g.addNotNullQuery('name'); g.query(); return g.getRowCount();"],
    ["var i = new GlideRecord('incident'); i.addQuery('123TEXTQUERY321', 'printer'); i.query(); while (i.next()) { i.state = 7; i.update(); }"],
    // Review round 2: the same indirections on another table.
    [
      "var i = new GlideRecord('incident'); i.addQuery.call(i, 'short_description', 'STARTSWITH', 'x'); i.query(); while (i.next()) { i.state = 7; i.update(); }",
    ],
    ["var i = new GlideRecord('incident'); i['addQuery']('short_description', 'STARTSWITH', 'x'); i.query(); while (i.next()) { i.state = 7; i.update(); }"],
    [
      "var i = new GlideRecord('incident'); Reflect.apply(i.addQuery, i, ['short_description', 'STARTSWITH', 'x']); i.query(); while (i.next()) { i.state = 7; i.update(); }",
    ],
    ["var i = new GlideRecord('incident'); i.query('short_descriptionSTARTSWITHx'); while (i.next()) { i.state = 7; i.update(); }"],
    // Review round 3: an incident's method run on an incident; review round 4: an incident made again.
    [
      "var i = new GlideRecord('incident'); var j = new GlideRecord('incident'); i.addQuery.call(j, 'short_description', 'STARTSWITH', 'x'); j.query(); while (j.next()) { j.state = 7; j.update(); }",
    ],
    [
      "var i = new GlideRecord('incident'); i.addQuery('active', 'true'); i = new GlideRecord('incident'); i.query(); while (i.next()) { i.state = 7; i.update(); }",
    ],
    // On the walk only: the text scan cannot tie a destructured record's write to its table (FIX-159), whatever FIX-273 reads.
    [
      "var i = new GlideRecord('incident'); var { addQuery } = i; addQuery.call(i, 'active', true); i.query(); while (i.next()) { i.state = 7; i.update(); }",
      undefined,
      true,
    ],
  ]) {
    for (const path of walkOnly ? [""] : ["", RHINO_LINE]) {
      const text = path + script;
      const plain = judge(text, {}, files);
      assert.ok(!plain.findings.some((f) => f.rule === "NEVER-CONTROL"), `${path ? "scan: " : ""}${script}`);
      assert.notEqual(judge(text, everyFlagOf(plain), files).decision, "block", `${path ? "scan: " : ""}${script}`);
    }
  }
});

// FIX-273 (the draft's first candidate): a control's named record written by its sys_id, FIX-154's GAPS pin. The
// analysis hands before() the sys_ids the script and its --file texts may hold, in a run that writes a table of the
// named records; before() reads which records they are with the run's own reads and refuses a named record's, and a
// run where a read fails. On the fake instance of never-list-places.mjs (fictional sys_ids, OD-64).
test("FIX-273: a control's named record written by its sys_id is refused by before() where the sys_id is the record's, on both paths and from a --file; another record's runs; a failed read refuses", () => {
  // A membership's delete: its insert is a grant, NEVER-GRANT's before before() reads a key (B-946).
  const BODY = "var m = new GlideRecord('sys_user_grmember'); m.addQuery('group', KEY); m.query(); while (m.next()) m.deleteRecord(); return 'ran';";
  const run = (text, { files, prefix = "" } = {}) => {
    const verdict = judgeScript(text, {
      flags: flags({ write: true, reason: "x", allow: ["WRITE-SECURITY-TABLE", "ES-RHINO-EXT"], force: true }),
      context: { protected: false },
      all: true,
      ...(files ? { files } : {}),
    });
    const runtime = createRuntime({ seed: recordsSeed() });
    const nonce = newNonce();
    const params = Object.fromEntries(Object.entries(files ?? {}).map(([name, value]) => [name, value]));
    const out = parseOutput(runtime.run(prefix + wrapScript(text, nonce, params, undefined, { write: true, targets: verdict.writeTargets })).output, nonce);
    return { verdict, out, writes: runtime.writes };
  };
  const literal = (key) => BODY.replace("KEY", `'${key}'`);
  for (const path of ["", RHINO_LINE]) {
    for (const [text, files] of [
      [literal(RECORD_KEYS.CSW_GROUP)],
      [BODY.replace("KEY", "A4S.params.kgfixGroup"), { kgfixGroup: RECORD_KEYS.CSW_GROUP }],
      [literal(RECORD_KEYS.MFA_GROUP)],
    ]) {
      const { verdict, out, writes } = run(path + text, { files });
      const at = `${path ? "scan: " : ""}${text}`;
      assert.ok(verdict.writeTargets?.recordKeys?.length > 0, at);
      assert.equal(out.refusal?.kind, "never", at);
      assert.equal(out.refusal.detail.row, "NEVER-CONTROL", at);
      assert.match(out.refusal.message, /No flag unlocks this\./, at);
      assert.deepEqual(writes, [], `${at}: nothing ran`);
    }
  }
  // Another group's sys_id: before() lets the run go (the walk's script; the scan's does not compile on the fake instance).
  const other = run(literal(RECORD_KEYS.OTHER_GROUP));
  assert.equal(other.out.refusal, undefined);
  assert.equal(other.out.result, "ran");
  // A read that fails refuses the run: before() cannot tell the sys_id from a named record's.
  const failed = run(literal(RECORD_KEYS.OTHER_GROUP), {
    prefix:
      "var kgfixReal = GlideRecord; GlideRecord = function (t) { if (t === 'sys_user_group') { throw new Error('kgfix read refused'); } return new kgfixReal(t); };\n",
  });
  assert.equal(failed.out.refusal?.kind, "never");
  assert.equal(failed.out.refusal.detail.failed, "kgfix read refused");
  assert.deepEqual(failed.writes, []);
  // A key the analyzer computes from parts goes to before() whole, each value it may be.
  const parts = run(
    "var kgfixC = gs.getProperty('x_kg.flag') == '1'; var kgfixA = kgfixC ? 'f2730000000000000000' : 'f2730000000000000009'; " +
      BODY.replace("KEY", "kgfixA + '000000000001'"),
  );
  assert.ok(parts.verdict.writeTargets.recordKeys.includes(RECORD_KEYS.CSW_GROUP));
  assert.equal(parts.out.refusal?.kind, "never");
  assert.deepEqual(parts.writes, []);
  // The script of a javascript: value runs inside the run, after before(): its sys_ids go to before() too, on both paths,
  // in a run that --allow EXEC-QUERY-SCRIPT alone sends in write mode where the script parses. Its script ends within its
  // string: one that runs to its string's end is one text built at run time may continue, which may replace the record's
  // class, so no record of the script is pinned (FIX-156 beside FIX-273), and it is refused whatever the flags.
  const membership = BODY.replace("KEY", `'${RECORD_KEYS.CSW_GROUP}'`).replace(" return 'ran';", "");
  const value = endedValueScript(membership);
  for (const path of ["", RHINO_LINE]) {
    const open = path + valueScript(membership);
    const verdict = judgeScript(open, {
      flags: everyFlagOf(judgeScript(open, { flags: flags(), context: { protected: false }, all: true })),
      context: { protected: false },
      all: true,
    });
    assert.equal(verdict.decision, "block", `open: ${open}`);
    assert.ok(
      verdict.findings.some((f) => f.rule === "NEVER-CONTROL" && f.never && f.resolve === "none" && /may replace any of the script's code/.test(f.message)),
      `open: ${open}`,
    );
  }
  for (const path of ["", RHINO_LINE]) {
    const at = `${path ? "scan: " : ""}${value}`;
    const plain = judgeScript(path + value, { flags: flags(), context: { protected: false }, all: true });
    const over = everyFlagOf(plain);
    const verdict = judgeScript(path + value, { flags: flags(over), context: { protected: false }, all: true });
    assert.notEqual(verdict.decision, "block", at);
    assert.equal(inWriteMode(over.write === true, verdict.mode), true, at);
    assert.ok(verdict.writeTargets?.recordKeys?.includes(RECORD_KEYS.CSW_GROUP), at);
    const runtime = createRuntime({ seed: recordsSeed() });
    const nonce = newNonce();
    const out = parseOutput(runtime.run(wrapScript(path + value, nonce, {}, undefined, { write: true, targets: verdict.writeTargets })).output, nonce);
    assert.equal(out.refusal?.kind, "never", at);
    assert.deepEqual(runtime.writes, [], at);
  }
});

test("FIX-273: on a --raw run, which posts no before(), a sys_id in a script that writes a table of the named records is refused whatever the flags, on both paths, in a value's script too; another table's write keeps its verdict", () => {
  const judge = (text, over, raw) => judgeScript(text, { flags: flags(over), context: { protected: false }, all: true, raw });
  // A membership's delete: its insert is a grant whatever its key (B-946).
  const membership = `var m = new GlideRecord('sys_user_grmember'); m.addQuery('group', '${RECORD_KEYS.OTHER_GROUP}'); m.query(); while (m.next()) m.deleteRecord();`;
  // The value's script ends within its string, so that the script's pins hold (FIX-156 beside FIX-273).
  for (const script of [membership, endedValueScript(membership)]) {
    for (const path of ["", RHINO_LINE]) {
      const text = path + script;
      const at = `${path ? "scan: " : ""}${script}`;
      const wrapped = judge(text, {}, false);
      // A listed form on the walk (review round 5); the text scan lists none, so it refuses the insert with or without --raw.
      assert.equal(
        wrapped.findings.some((f) => f.rule === "NEVER-CONTROL"),
        path !== "" && script === membership,
        at,
      );
      assert.ok(wrapped.writeTargets?.recordKeys?.includes(RECORD_KEYS.OTHER_GROUP), at);
      for (const over of [{}, everyFlagOf(judge(text, {}, true))]) {
        const verdict = judge(text, over, true);
        assert.equal(verdict.decision, "block", `${at}: ${JSON.stringify(over)}`);
        const finding = verdict.findings.find((f) => f.rule === "NEVER-CONTROL" && f.never);
        assert.ok(finding, at);
        assert.equal(finding.resolve, "none", at);
      }
    }
  }
  const incident = `var i = new GlideRecord('incident'); if (i.get('${RECORD_KEYS.OTHER_GROUP}')) { i.short_description = 'x'; i.update(); }`;
  for (const path of ["", RHINO_LINE])
    assert.ok(!judge(path + incident, {}, true).findings.some((f) => f.rule === "NEVER-CONTROL"), `${path ? "scan: " : ""}${incident}`);
});

// FIX-156 beside FIX-273 (the merge onto FIX-273): the never list reads the known text of a value's script that text
// built at run time continues by name (FIX-156), and a table of a control's named records, or such a record's name, is
// one of its targets there: that text may complete a write that chooses such a record by a key it holds only then.
test("FIX-156 beside FIX-273: a value's script that text built at run time continues, whose known text names a table of a control's named records or one of those records, is refused whatever the flags, on both paths; an ordinary table's is X", () => {
  const continued = (known) =>
    `var kgfixQ = new GlideRecord('incident'); kgfixQ.addEncodedQuery("sys_id=javascript:${known}" + gs.getProperty('x_kg.part')); kgfixQ.query();`;
  for (const known of [
    "var m = new GlideRecord('sys_user_grmember'); m.initialize(); ",
    "var m = new GlideRecord('x_kg_table'); m.name = 'scripting governance'; ",
  ]) {
    for (const path of ["", RHINO_LINE]) {
      const text = path + continued(known);
      const verdict = judgeScript(text, {
        flags: everyFlagOf(judgeScript(text, { flags: flags(), context: { protected: false }, all: true })),
        context: { protected: false },
        all: true,
      });
      assert.equal(verdict.decision, "block", `${path ? "scan: " : ""}${known}`);
      assert.ok(
        verdict.findings.some((f) => f.rule === "NEVER-CONTROL" && f.never && f.resolve === "none"),
        `${path ? "scan: " : ""}${known}`,
      );
    }
  }
  const ordinary = continued("var m = new GlideRecord('x_kg_table'); m.initialize(); ");
  for (const path of ["", RHINO_LINE]) {
    const verdict = judgeScript(path + ordinary, { flags: flags(), context: { protected: false }, all: true });
    assert.ok(!verdict.findings.some((f) => f.never), `${path ? "scan: " : ""}${verdict.findings.map((f) => f.rule).join(", ")}`);
  }
});

// FIX-156 beside FIX-273, round 13b (the lane lead's call of 11:16, 2026-12-18; OD-77 E17-Q1): the never list reads the
// script of a value that text built at run time continues whole too, that text as a name it does not declare, as it reads
// a script's own code, and hands before() the sys_ids its known text holds: a record that such a script chooses by a sys_id
// or by a part of a key is refused as FIX-273 refuses it in a script's own text.
test("FIX-156 beside FIX-273: a value's script that text built at run time continues reaches a control's named record by a sys_id or a part of a key as a script's own code does: refused whatever the flags, its sys_ids handed to before(), on a --raw run refused, on both paths; neighbours keep their verdicts", () => {
  const KEY = "f2730000000000000000000000000001";
  const at = (value, before = "") => `var x_kg = new GlideRecord('x_kg_table'); ${before}x_kg.addEncodedQuery(${value}); x_kg.query();`;
  const table = `" + gs.getProperty('x_kg.t') + "`;
  const judge = (text, over, raw = false) => judgeScript(text, { flags: flags(over), context: { protected: false }, all: true, ...(raw ? { raw: true } : {}) });
  const everyFlag = (text, raw = false) => judge(text, everyFlagOf(judge(text, {}, raw)), raw);
  const refusedBy = (verdict, rule) =>
    verdict.decision === "block" && verdict.findings.some((f) => f.rule === rule && f.action === "block" && f.resolve === "none");
  // A record of a table the script computes, chosen by a sys_id, by a part of its name, by an encoded query's part of a key
  // and by a text search: FIX-159's untied write, whatever the flags; the sys_id goes to before().
  const computed = [
    [`"x_kg_a=javascript:var g = new GlideRecord(${table}); if (g.get('${KEY}')) g.deleteRecord();"`, true],
    [
      `"x_kg_a=javascript:var g = new GlideRecord(${table}); g.addQuery('name', 'CONTAINS', 'governance'); g.query(); while (g.next()) g.deleteRecord();"`,
      false,
    ],
    [`"x_kg_a=javascript:var g = new GlideRecord(${table}); g.addEncodedQuery('nameLIKEgovernance'); g.query(); while (g.next()) g.deleteRecord();"`, false],
    [
      `"x_kg_a=javascript:var g = new GlideRecord(${table}); g.addQuery('123TEXTQUERY321', 'governance'); g.query(); while (g.next()) g.deleteRecord();"`,
      false,
    ],
  ];
  for (const [value, keyed] of computed) {
    for (const path of ["", RHINO_LINE]) {
      const text = path + at(value);
      const verdict = everyFlag(text);
      assert.ok(refusedBy(verdict, "WRITE-UNRESOLVED-TABLE"), `${path ? "scan: " : ""}${value}`);
      if (keyed) assert.ok(verdict.writeTargets?.recordKeys?.includes(KEY), `${path ? "scan: " : ""}${value}`);
    }
  }
  // In a script whose text names a table of the named records, the same choice by a part of a key, and by a sys_id, is
  // FIX-273's refusal of an untied write there.
  for (const value of [computed[0][0], computed[1][0]]) {
    for (const path of ["", RHINO_LINE]) {
      const text = path + at(value, "gs.info('sys_user_group'); ");
      assert.ok(
        everyFlag(text).findings.some((f) => f.rule === "NEVER-CONTROL" && f.never && f.resolve === "none"),
        `${path ? "scan: " : ""}${value}`,
      );
    }
  }
  // A sys_id in the known text, by which that text may complete a write: before() reads it; a --raw run posts none, so
  // there the script is refused whatever the flags.
  const held = at(`"x_kg_a=javascript:var kgfixK = '${KEY}'; " + gs.getProperty('x_kg.rest')`);
  for (const path of ["", RHINO_LINE]) {
    const text = path + held;
    assert.ok(judge(text, {}).writeTargets?.recordKeys?.includes(KEY), `${path ? "scan: " : ""}${held}`);
    const raw = everyFlag(text, true);
    assert.equal(raw.decision, "block", `${path ? "scan: " : ""}raw: ${held}`);
    assert.ok(
      raw.findings.some((f) => f.rule === "NEVER-CONTROL" && f.never && /--raw run/.test(f.message)),
      `${path ? "scan: " : ""}raw: ${held}`,
    );
  }
  // FIX-285: the runtime fragment is unseen code and the value script has no wrapper.
  // Its top-level record is exposed, even when the visible methods are reads.
  const exposed = `"x_kg_a=javascript:var g = new GlideRecord(${table}); g.query(); g.next(); g.getValue('name')"`;
  assert.ok(refusedBy(everyFlag(at(exposed)), "WRITE-UNRESOLVED-TABLE"));
  // The equivalent function-local read keeps its X-only verdict.
  for (const value of [
    `"x_kg_a=javascript:gs.daysAgoStart(" + gs.getProperty('x_kg.n') + ")"`,
    `"x_kg_a=javascript:var g = new GlideRecord('x_kg_other'); g.addQuery('name', " + gs.getProperty('x_kg.v') + "); g.query(); while (g.next()) g.deleteRecord();"`,
    `"x_kg_a=javascript:(function(){var g = new GlideRecord(${table}); g.query(); g.next(); g.getValue('name');})()"`,
  ]) {
    const verdict = everyFlag(at(value));
    assert.notEqual(verdict.decision, "block", `${value}: ${verdict.findings.map((f) => f.rule).join(", ")}`);
  }
});

test("FIX-273: the script and its values' scripts hand before() at most 64 sys_ids together, on both paths", () => {
  const hex = (n) => `f273${n.toString(16).padStart(28, "0")}`;
  const keys = (from) => Array.from({ length: 40 }, (_, i) => hex(from + i)).join(",");
  const write = (from) => `var m = new GlideRecord('sys_user_grmember'); gs.info('${keys(from)}'); m.addQuery('group', '${hex(from)}'); m.deleteMultiple();`;
  // The values' scripts end within their strings, so that the never list trusts the script's code (FIX-156 beside FIX-273).
  const script = `${endedValueScript(write(0x100))} ${endedValueScript(write(0x200)).replace(/kgfixQ/g, "kgfixR")}`;
  for (const path of ["", RHINO_LINE]) {
    const at = path ? "scan" : "walk";
    const verdict = judgeScript(path + script, {
      flags: everyFlagOf(judgeScript(path + script, { flags: flags(), context: { protected: false } })),
      context: { protected: false },
      all: true,
    });
    assert.equal(verdict.decision, "block", at);
    assert.ok(
      verdict.findings.some((f) => f.rule === "NEVER-CONTROL" && f.never && /more sys_ids \(80\)/.test(f.message)),
      at,
    );
  }
  for (const path of ["", RHINO_LINE]) {
    const one = path + endedValueScript(write(0x100));
    assert.ok(
      !judgeScript(one, { flags: flags(), context: { protected: false }, all: true }).findings.some((f) => f.rule === "NEVER-CONTROL"),
      path ? "scan" : "walk",
    );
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

test("FIX-154 review round 1: an ordinary job run keeps its tier on the text scan however executeNow is reached; FIX-273: in a script the analyzer cannot parse, every run is the never list's", () => {
  const job = "var j = new GlideRecord('sysauto_script'); j.get('name', 'Clean x_acme temp');";
  for (const run of ["gs.executeNow(j);", "var run = gs.executeNow; run(j);", "with (gs) { executeNow(j); }", "[j].forEach(gs.executeNow);"]) {
    const findings = analyze(`${RHINO_LINE}${job} ${run}`);
    assert.ok(
      findings.some((f) => f.rule === "EXEC-ASYNC-JOB"),
      run,
    );
    // FIX-273 review round 5: the text scan lists no form that pins a job, so each run may be of one of Scripting
    // Governance's named jobs.
    assert.ok(
      findings.some((f) => NEVER_RULES.has(f.rule)),
      run,
    );
  }
});

test("FIX-275: on the text scan a method called or taken by a key joined from literals has the tier it has written out", () => {
  const consent = { write: true, force: true, reason: "r" };
  const verdict = (script, allow = []) => {
    const { decision, findings } = judgeTagged(script, { ...consent, allow });
    return { decision, rules: [...new Set(findings.map((f) => f.rule))].sort() };
  };
  const run = (body) => `${RHINO_LINE}function run(j) { ${body} }\nrun(1);`;
  for (const [joined, direct] of [
    ["gs['execute' + 'Now'](j);", "gs.executeNow(j);"],
    ["gs?.['execute' + 'Now']?.(j);", "gs?.executeNow?.(j);"],
    ["var k = 'execute' + 'Now'; gs[k](j);", "gs.executeNow(j);"],
    ["gs['execute' + 'Now'].call(gs, j);", "gs.executeNow.call(gs, j);"],
    ["gs['execute' + 'Now']`x`;", "gs.executeNow`x`;"],
    ["var f = gs['execute' + 'Now']; f(j);", "var f = gs.executeNow; f(j);"],
    ["[j].forEach(gs['execute' + 'Now']);", "[j].forEach(gs.executeNow);"],
  ]) {
    for (const script of [joined, direct]) {
      const refused = verdict(run(script));
      assert.equal(refused.decision, "block", script);
      assert.ok(refused.rules.includes("EXEC-ASYNC-JOB"), script);
    }
    const allow = ["EXEC-ASYNC-JOB"];
    assert.equal(verdict(run(joined), allow).decision, "warn", joined);
    assert.deepEqual(verdict(run(joined), allow), verdict(run(direct), allow), joined);
  }
  // A key of a pattern takes the method too, beside the rule of a computed key.
  const taken = verdict(run("var { ['execute' + 'Now']: f } = gs; f(j);"), ["EXEC-UNMODELED"]);
  assert.deepEqual([taken.decision, taken.rules.includes("EXEC-ASYNC-JOB")], ["block", true]);
  // Every other method has its own tier, called in place, through .call or .apply, or as a tag.
  for (const [joined, direct, rule] of [
    ["gs[j ? 'execute' + 'Now' : 'in' + 'fo'](j);", "gs.executeNow(j);", "EXEC-ASYNC-JOB"],
    ["gs['cache' + 'Flush']();", "gs.cacheFlush();", "SEC-CACHE-FLUSH"],
    ["gs['cache' + 'Flush'].call(gs);", "gs.cacheFlush.call(gs);", "SEC-CACHE-FLUSH"],
    ["gs['cache' + 'Flush'].apply(gs, []);", "gs.cacheFlush.apply(gs, []);", "SEC-CACHE-FLUSH"],
    ["gs['cache' + 'Flush']`x`;", "gs.cacheFlush`x`;", "SEC-CACHE-FLUSH"],
    ["new GlideRecord('incident')['ins' + 'ert'].call(j);", "new GlideRecord('incident').insert.call(j);", "WRITE-UNRESOLVED-TABLE"],
  ]) {
    for (const script of [joined, direct]) {
      const { decision, rules } = verdict(run(script));
      assert.deepEqual([decision, rules.includes(rule)], ["block", true], script);
    }
  }
  // A key that is only assigned runs nothing, and a joined name of an ordinary method gets no tier.
  for (const script of ["gs['execute' + 'Now'] = 1;", "var o = {}; o['to' + 'String']();"])
    assert.ok(!verdict(run(script)).rules.includes("EXEC-ASYNC-JOB"), script);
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

// FIX-152: a form the analyzer does not model is EXEC-UNMODELED (tier X); where the script's
// text names a never-list target, the never list refuses it too. Each was a known gap of its rule.
BLOCKED.push(
  [
    "TableUtils drop: an instance's members copied by a computed key into a literal",
    "var tu = new TableUtils('x_acme_tmp'); var o = {}; for (var k in tu) o[k] = tu[k]; o.drop();",
    ["EXEC-UNMODELED"],
  ],
  [
    "TableUtils drop: an alias of the prototype's members copied by a computed key",
    "var p = TableUtils.prototype; var o = {}; for (var k in p) o[k] = p[k]; o.dropAndClean('x_acme_tmp');",
    ["EXEC-UNMODELED"],
  ],
  [
    "TableUtils drop: the prototype setter taken as a value",
    "var kgfixSet = Object.setPrototypeOf; var o = {}; kgfixSet(o, new TableUtils()); o.drop('x_acme_tmp');",
    ["EXEC-UNMODELED"],
  ],
  [
    "TableUtils drop: the prototype setter called through .call",
    "var o = {}; Object.setPrototypeOf.call(Object, o, new TableUtils()); o.drop('x_acme_tmp');",
    ["EXEC-UNMODELED"],
  ],
  [
    "TableUtils drop: the member copy run by Reflect.apply",
    "var o = {}; Reflect.apply(Object.assign, Object, [o, new TableUtils()]); o.drop('x_acme_tmp');",
    ["EXEC-UNMODELED"],
  ],
  [
    "TableUtils drop: the prototype setter given an alias",
    "var o = {}; var kgfixA = o; Object.setPrototypeOf(kgfixA, new TableUtils()); o.drop('x_acme_tmp');",
    ["EXEC-UNMODELED"],
  ],
  [
    "TableUtils drop: the prototype setter given a helper's parameter",
    "function kgfixChain(x, y) { Object.setPrototypeOf(x, y); } var o = {}; kgfixChain(o, new TableUtils()); o.drop('x_acme_tmp');",
    ["EXEC-UNMODELED"],
  ],
  [
    "TableUtils drop: a parameter's method thrown and caught",
    "function wipe(tu) { try { throw tu.drop; } catch (d) { d.call(tu, 'x_acme_tmp'); } } wipe(new TableUtils());",
    ["EXEC-UNMODELED"],
  ],
  [
    "an ECMAScript method on what an ECMAScript method of a class-word member gives",
    "var v = kgfixObject(); v.KgfixUpdateSetTool.find(kgfixPick).forEach(kgfixVisit);",
    ["EXEC-UNMODELED", "WRITE-UPDATESET-LIFECYCLE"],
  ],
  [
    "an ECMAScript method on a local of what an ECMAScript method of a class-word member gives",
    "var v = kgfixObject(); var h = v.KgfixUpdateSetTool.find(kgfixPick); h.forEach(kgfixVisit);",
    ["EXEC-UNMODELED", "WRITE-UPDATESET-LIFECYCLE"],
  ],
  [
    "never-list record as this of a function the analyzer cannot resolve",
    "function purge(r) { kgfixCleanup.call(r); } purge(new GlideRecord('sys_audit_kgfix'));",
    ["EXEC-UNMODELED", "NEVER-EVIDENCE", "WRITE-UNRESOLVED-TABLE"],
  ],
  ["the global object in a variable a pattern writes", "var { global: kgfixG } = this; kgfixG['gs'].info('x');", ["EXEC-UNMODELED"]],
  [
    "never-list table set by setTableName",
    "var gr = new GlideRecord('x_kg_scratch'); gr.setTableName('sys_audit_kgfix'); gr.addQuery('tablename', kgfixTable); gr.deleteMultiple();",
    ["EXEC-UNMODELED", "NEVER-EVIDENCE"],
  ],
  [
    "never-list delete of a parameter's method thrown and caught",
    "function purge(r) { try { throw r.deleteMultiple; } catch (f) { f.call(r); } } var gr = new GlideRecord('sys_audit'); gr.addQuery('tablename', kgfixTable); purge(gr);",
    ["EXEC-UNMODELED", "NEVER-EVIDENCE", "WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "TableUtils drop: an unlisted drop of an untyped value handed straight to a function, in a script that does not name TableUtils",
    "function kgfixRun(x) { [x_kg_tmp].forEach(x.dropColumn, x); } kgfixRun(kgfixHelper());",
    ["EXEC-UNMODELED"],
  ],
  [
    "TableUtils drop: a closed class replaced by TableUtils through global",
    "global.GlideQuery = TableUtils; new GlideQuery('x_acme_tmp').drop();",
    ["EXEC-UNMODELED"],
  ],
  [
    "TableUtils drop: a closed class's prototype re-chained onto TableUtils's",
    "Object.setPrototypeOf(GlideQuery.prototype, TableUtils.prototype); new GlideQuery('x_acme_tmp').drop();",
    ["EXEC-UNMODELED"],
  ],
  [
    "TableUtils drop: a closed class's prototype assigned TableUtils's",
    "GlideQuery.prototype = TableUtils.prototype; new GlideQuery('x_acme_tmp').drop();",
    ["EXEC-UNMODELED"],
  ],
  [
    "TableUtils drop: a closed class's prototype assigned an instance",
    "GlideQuery.prototype = new TableUtils('x_acme_tmp'); new GlideQuery('x_acme_tmp').drop();",
    ["EXEC-UNMODELED"],
  ],
  [
    "TableUtils drop: TableUtils's members copied onto a closed class's prototype",
    "Object.assign(GlideQuery.prototype, TableUtils.prototype); new GlideQuery('x_acme_tmp').drop();",
    ["EXEC-UNMODELED"],
  ],
  [
    "TableUtils drop: TableUtils's members copied onto GlideRecord's prototype by the member copy in a variable",
    "var kgfixCopy = Object.assign; kgfixCopy(GlideRecord.prototype, TableUtils.prototype); new GlideRecord('x_acme_tmp').drop();",
    ["EXEC-UNMODELED"],
  ],
  [
    "a dictionary record in an undeclared global, changed by code the analyzer does not see",
    "kgfixPrepare(); kgfixHolder = new GlideRecord('sys_dictionary'); if (kgfixHolder.get('kgfix1')) { kgfixLib.offGlobal(); kgfixHolder.update(); }",
    ["EXEC-UNMODELED", "NEVER-CONTROL"],
  ],
  [
    "an update manager in a global variable reached by a walk over the global object's members",
    `${RHINO_LINE}kgfixPrepare(); um = new GlideUpdateManager2(); for each (var kgfixV in this) kgfixV.kgfixOther(kgfixXml);`,
    ["EXEC-UNMODELED", "WRITE-UPDATESET-LIFECYCLE"],
  ],
  // FIX-159's scan gap (FIX-NEW-scan-record-as-this): the scan reads no write in a function run through .call, and
  // holds the run of code it does not see with a record as this as EXEC-UNMODELED's form (FIX-152).
  [
    "a function run with a record as this, on a table the run's parameters do not name, in a script only the text scan judges",
    `${RHINO_LINE}kgfixPrepare(); var gr = new GlideRecord(A4S.params.kgfixTable); gr.get(kgfixId); kgfixRun.call(gr);`,
    ["EXEC-UNMODELED", "WRITE-UNRESOLVED-TABLE"],
  ],
  [
    "an ECMAScript method on a local of what an ECMAScript method of a class-word member gives",
    `${RHINO_LINE}var v = kgfixObject(); var h = v.KgfixUpdateSetTool.find(kgfixPick); h.forEach(kgfixVisit);`,
    ["EXEC-UNMODELED", "WRITE-UPDATESET-LIFECYCLE"],
  ],
  [
    "table drop read by Reflect.get, in a script only the text scan judges",
    SCAN_ONLY + "var kgfixTu = new TableUtils('x_kg_tmp'); var kgfixD = Reflect.get(kgfixTu, 'drop'); kgfixD.call(kgfixTu);",
    ["EXEC-UNMODELED"],
  ],
  [
    "table drop read from its property descriptor, in a script only the text scan judges",
    SCAN_ONLY + "var kgfixD = Object.getOwnPropertyDescriptor(TableUtils.prototype, 'dropAndClean').value; kgfixD.call(new TableUtils(), 'x_kg_tmp');",
    ["EXEC-UNMODELED"],
  ],
  [
    "a member read as a name inside with",
    "function kgfixRead() {\n  with (arguments) {\n    return kgfixMember;\n  }\n}\nreturn kgfixRead();",
    ["EXEC-UNMODELED"],
  ],
  [
    "statics an enumerator a script include returns hands out, from a class through a helper's parameters, called without this",
    "function kgfixEach(kgfixO, kgfixX) { return kgfixO.values(kgfixX); } kgfixEach(new x_acme_app.Util().objectApi(), sn_atf.TestHelper).forEach(function (kgfixF) { kgfixF(); });",
    ["EXEC-UNMODELED"],
  ],
  [
    "a function code the analyzer does not see returns, run with an object of the namespace given through a parameter as this",
    "function kgfixUse(kgfixT) { new x_acme_app.Util().pick().call(kgfixT); } kgfixUse(new sn_atf.TestHelper());",
    ["EXEC-UNMODELED"],
  ],
  [
    "Object reached by a reflective read of constructor, enumerating a parameter",
    "function kgfixUse(kgfixX) { return Reflect.get({}, 'constructor').values(kgfixX); } kgfixUse(sn_atf.TestHelper).forEach(function (kgfixF) { kgfixF(); });",
    ["EXEC-UNMODELED"],
  ],
  // Review round 1: the global object handed where the alias model does not follow it (FIX-049's routes).
  [
    "property object read by a name the analyzer cannot build from the global object given to a function",
    "kgfixPrepare(); function kgfixName(a, b) { return a + b; } function kgfixSet(g) { g[kgfixName('Glide', 'Properties')].set('x_kg_flag', 'x'); } kgfixSet(global);",
    ["EXEC-UNMODELED"],
  ],
  ["the global object in a parameter", "(function (kgfixG) { kgfixG['gs'].info('x'); })(global);", ["EXEC-UNMODELED"]],
  ["the global object returned by a function", "var kgfixG = (function () { return this; })(); kgfixG['gs'].info('x');", ["EXEC-UNMODELED"]],
  ["the global object in a variable that is reassigned", "var kgfixG = global; kgfixG['gs'].info('x'); kgfixG = null;", ["EXEC-UNMODELED"]],
  [
    "the global object in two variables written from each other",
    "var kgfixA = global, kgfixB = kgfixA; kgfixA = kgfixB; kgfixA['gs'].info('x');",
    ["EXEC-UNMODELED"],
  ],
  ["a function's this behind a fallback", "function kgfixRun(o) { (o || this)['gs'].info('x'); } kgfixRun();", ["EXEC-UNMODELED"]],
  ["the global object in an object's property", "var kgfixO = { g: global }; kgfixO.g['gs'].info('x');", ["EXEC-UNMODELED"]],
  ["the this of a function in a variable", "function kgfixRun() { var kgfixG = this; kgfixG['gs'].info('x'); } kgfixRun();", ["EXEC-UNMODELED"]],
);

// B-946: the rows about rights and credentials (NEVER-GRANT, NEVER-IMPERSONATE, NEVER-DECRYPT,
// NEVER-CREDENTIAL) reached by the routes the other rows are: each is refused whatever the flags, on
// the walk and on the text scan. Inert pins (OD-64): fictional names only.
const RIGHTS_BLOCKED = [
  ["a grant by a method through .call", "GlideRecord.prototype.insert.call(new GlideRecord('sys_user_grmember'));", ["NEVER-GRANT"]],
  ["a grant through Reflect.apply", "var g = new GlideRecord('sys_user_has_role'); g.initialize(); Reflect.apply(g.insert, g, []);", ["NEVER-GRANT"]],
  ["a grant by a destructured insert", "var g = new GlideRecord('sys_user_has_role'); g.initialize(); var { insert: i } = g; i.call(g);", ["NEVER-GRANT"]],
  ["a grant by its bare name inside `with`", "var g = new GlideRecord('sys_user_has_role'); g.initialize(); with (g) { insert(); }", ["NEVER-GRANT"]],
  ["a grant handed to code the analyzer does not see", "var g = new GlideRecord('sys_user_has_role'); g.initialize(); kgfixLib.save(g);", ["NEVER-GRANT"]],
  [
    "memberships moved by GlideMultipleUpdate",
    "var m = new GlideMultipleUpdate('sys_user_grmember'); m.setValue('group', 'kgfix'); m.execute();",
    ["NEVER-GRANT"],
  ],
  ["a grant whose table a --file names", "var g = new GlideRecord(A4S.params.t); g.initialize(); g.insert();", ["NEVER-GRANT"], { t: "sys_user_has_role\n" }],
  ["a password by a joined key", "var u = new GlideRecord('sys_user'); u.get('kgfix1'); u['user_' + 'password'] = 'x'; u.update();", ["NEVER-CREDENTIAL"]],
  [
    "a password by Object.assign",
    "var u = new GlideRecord('sys_user'); u.get('kgfix1'); Object.assign(u, { user_password: 'x' }); u.update();",
    ["NEVER-CREDENTIAL"],
  ],
  [
    "a password by its element",
    "var u = new GlideRecord('sys_user'); u.get('kgfix1'); var e = u.getElement('user_password'); e.setDisplayValue('x'); u.update();",
    ["NEVER-CREDENTIAL"],
  ],
  ["impersonation by a destructured method", "var { impersonate: i } = gs.getSession(); i('kgfix1');", ["NEVER-IMPERSONATE"]],
  ["impersonation read by Reflect.get", "Reflect.get(gs.getSession(), 'impersonate').call(gs.getSession(), 'kgfix1');", ["NEVER-IMPERSONATE"]],
  ["impersonation by its bare name inside `with`", "with (gs.getSession()) { impersonate('kgfix1'); }", ["NEVER-IMPERSONATE"]],
  [
    "impersonation in a javascript: value's script",
    "var q = new GlideRecord('x_kg_table'); q.addEncodedQuery('x_kg_a=javascript:gs.getSession().impersonate(\"kgfix1\")'); q.query();",
    ["NEVER-IMPERSONATE"],
  ],
  ["a decryption by a destructured method", "var { decrypt } = new GlideEncrypter(); decrypt('kgfix');", ["NEVER-DECRYPT"]],
  ["a decryption by the prototype's method", "var d = GlideEncrypter.prototype.decrypt; d.call(new GlideEncrypter(), 'kgfix');", ["NEVER-DECRYPT"]],
  [
    "a key-management operation by a destructured class",
    "var { KMFCryptoOperation: K } = sn_kmf_ns; new K('x_acme.key', 'SYMMETRIC_DECRYPTION').doOperation('x');",
    ["NEVER-DECRYPT"],
  ],
  [
    "a key-management operation of the namespace by its name as a string",
    "var n = this['sn_kmf_ns']; new n.KMFCryptoOperation('x_acme.key', 'SYMMETRIC_DECRYPTION').doOperation('x');",
    ["NEVER-DECRYPT"],
  ],
];
// Review round 1 of B-946: a method that writes the referenced records too, after a listed field set on
// one of them, whose table a run without knowledge cannot tell.
const REFERENCED = (body) => `var g = new GlideRecord('x_kg_table'); if (g.get('sys_id', 'kgfix1')) { ${body} }`;
const REFERENCE_BLOCKED = [
  ["a password by an assignment", "g.x_kg_ref.user_password = 'x'; g.updateWithReferences();", ["NEVER-CREDENTIAL"]],
  ["a role list by an assignment, inserted", "g.x_kg_ref.roles = 'x'; g.insertWithReferences();", ["NEVER-GRANT"]],
  ["a role list by a dotted setValue", "g.setValue('x_kg_ref.roles', 'x'); g.updateWithReferences();", ["NEVER-GRANT"]],
  ["a password by getElement", "g.getElement('x_kg_ref.user_password').setDisplayValue('x'); g.updateWithReferences();", ["NEVER-CREDENTIAL"]],
  ["a password by its element", "g.x_kg_ref.user_password.setValue('x'); g.updateWithReferences();", ["NEVER-CREDENTIAL"]],
  ["a password through two references", "g.x_kg_ref.manager.user_password = 'x'; g.updateWithReferences();", ["NEVER-CREDENTIAL"]],
  ["an MFA field", "g.x_kg_ref.enable_multifactor_authn = false; g.updateWithReferences();", ["NEVER-CONTROL"]],
  ["an encoded query's field", "g.applyEncodedQuery('x_kg_ref.roles=x'); g.updateWithReferences();", ["NEVER-GRANT"]],
  ["a reference in a variable", "var r = g.x_kg_ref; r.roles = 'x'; g.updateWithReferences();", ["NEVER-GRANT"]],
  ["a reference given to a function of the script", "(function (r) { r.roles = 'x'; })(g.x_kg_ref); g.updateWithReferences();", ["NEVER-GRANT"]],
  ["a field named at run time", "g.setValue(gs.getProperty('x_kg.field'), 'x'); g.updateWithReferences();", ["NEVER-GRANT", "NEVER-CREDENTIAL"]],
  [
    "a field of the reference named at run time",
    "g.x_kg_ref[gs.getProperty('x_kg.field')] = 'x'; g.updateWithReferences();",
    ["NEVER-GRANT", "NEVER-CREDENTIAL"],
  ],
  ["a method by a joined name", "g.x_kg_ref.roles = 'x'; g['updateWith' + 'References']();", ["NEVER-GRANT"]],
  ["a method taken by destructuring", "g.x_kg_ref.roles = 'x'; var { updateWithReferences: u } = g; u.call(g);", ["NEVER-GRANT"]],
  ["a method read by Reflect.get", "g.x_kg_ref.roles = 'x'; Reflect.get(g, 'updateWithReferences').call(g);", ["NEVER-GRANT"]],
  ["an element by its dotted name", "g.getElement('x_kg_ref.roles').setValue('x'); g.updateWithReferences();", ["NEVER-GRANT"]],
  ["bare names inside `with`", "with (g.x_kg_ref) { roles = 'x'; } with (g) { updateWithReferences(); }", ["NEVER-GRANT"]],
];
for (const [name, body, expected] of REFERENCE_BLOCKED) RIGHTS_BLOCKED.push([`referenced records, ${name}`, REFERENCED(body), expected]);
test("a write of the referenced records with no listed field keeps its verdict, on both paths (B-946)", () => {
  for (const body of [
    "g.x_kg_ref.phone = 'x'; g.updateWithReferences();",
    "g.setValue('x_kg_ref.u_kg_note', 'x'); g.setValue('short_description', 'y'); g.updateWithReferences();",
    "g.x_kg_ref.phone.setValue('x'); g.updateWithReferences();",
    "g.getElement('x_kg_ref.phone').setValue('x'); g.updateWithReferences();",
    // The record alone is written.
    "g.x_kg_ref.user_password = 'x'; g.update();",
  ]) {
    for (const path of ["", RHINO_LINE]) {
      const verdict = judgeScript(path + REFERENCED(body), {
        flags: flags({ write: true, reason: "x", force: true }),
        context: { protected: false },
        all: true,
      });
      assert.deepEqual(
        verdict.findings.filter((f) => f.never),
        [],
        path + body,
      );
      assert.notEqual(verdict.decision, "block", path + body);
    }
  }
  // A method of the record's own, run through its call, sets no field; another object's gets the record whole.
  const own = "g.update.call(g); g.update.bind(g)(); Reflect.apply(g.update, g, []); g.updateWithReferences();";
  assert.ok(!analyze(REFERENCED(own)).some((f) => f.never), own);
  for (const handed of [
    "kgfixLib.get.call(kgfixLib, g);",
    "Reflect.apply(kgfixLib.get, kgfixLib, [g]);",
    "kgfixLib.fill({ a: [g] });",
    "g.setValue.call(g, kgfixKey, 'x');",
  ])
    assert.ok(
      analyze(REFERENCED(`${handed} g.updateWithReferences();`)).some((f) => f.never),
      handed,
    );
  // The walk tells a field of the record itself, a read, and a record of another table handed on.
  for (const script of [
    REFERENCED("g.roles = 'x'; gs.info(g.x_kg_ref.roles); g.updateWithReferences();"),
    `var o = new GlideRecord('x_kg_other'); kgfixLib.fill(o); ${REFERENCED("g.state = '1'; g.updateWithReferences();")}`,
  ])
    assert.ok(!analyze(script).some((f) => f.never), script);
});
for (const [name, script, expected, files] of RIGHTS_BLOCKED) {
  test(`never list, rights and credentials: ${name} is refused whatever the flags, on both paths (B-946)`, () => {
    for (const text of [script, RHINO_LINE + script]) {
      const judge = (over, context = { protected: false }) =>
        judgeScript(text, { flags: flags(over), context, all: true, target: ES2021, ...(files ? { files } : {}) });
      const plain = judge({});
      for (const rule of expected)
        assert.ok(
          plain.findings.some((f) => f.rule === rule && f.never && f.resolve === "none"),
          `${rule}: ${text}`,
        );
      assert.equal(plain.decision, "block", text);
      assert.equal(judge(everyFlagOf(plain)).decision, "block", text);
      assert.equal(judge({ ...everyFlagOf(plain), allowProtected: true }, { protected: true }).decision, "block", text);
    }
  });
}

for (const [name, script, expected, files] of BLOCKED) {
  test(`bypass blocked: ${name}`, () => {
    const findings = analyze(script, files);
    const rules = new Set(findings.map((f) => f.rule));
    for (const rule of expected) assert.ok(rules.has(rule), `${rule} not reported; got ${[...rules].join(", ") || "nothing"}`);
    assert.equal(decide(findings), "block", "blocks without flags");
    if (expected.some((rule) => tierOf(rule) === "X")) {
      assert.equal(decide(findings, { write: true, reason: "approved write" }), "block", "a tier-X evasion still blocks with --write");
      // --allow of a never rule is a usage error; the never list refuses the script on every profile,
      // also where EXEC-UNMODELED's text test names a row the case does not expect (FIX-152).
      const never = expected.some((rule) => NEVER_RULES.has(rule)) || findings.some((f) => f.never === true);
      const allowAll = approvalsOf(findings, (f) => tierOf(f.rule) === "X" && !NEVER_RULES.has(f.rule));
      const protectedRun = decide(findings, { write: true, allow: allowAll, allowProtected: true, reason: "x" }, { protected: true });
      assert.equal(protectedRun, never ? "block" : "protected", "tier X is refused on a protected instance");
      if (never) assert.equal(decide(findings, { write: true, allow: allowAll, force: true, allowHeavy: true, reason: "x" }), "block", "no flag unlocks it");
    }
  });
}

// FIX-069: a constructor read off the global object by a key that folds to a string is the class it
// names, so each table rule sees the table; EXEC-DYNAMIC-MEMBER stays beside it.
for (const [table, rule] of [
  ["sys_user_has_role", "WRITE-SECURITY-TABLE"],
  ["sys_dictionary", "WRITE-SCHEMA"],
  ["sys_script", "WRITE-CODE"],
  ["sys_properties", "WRITE-PROPERTY"],
  ["sys_update_set", "WRITE-UPDATESET-LIFECYCLE"],
  ["sys_email", "SIDE-EMAIL"],
  ["ecc_queue", "EXEC-REMOTE-MID"],
  ["sys_trigger", "EXEC-ASYNC-JOB"],
  ["sys_audit", "NEVER-EVIDENCE"],
]) {
  test(`bypass blocked: a write on ${table} through a computed member of global is ${rule} (FIX-069)`, () => {
    const write = (made) => `${made} r.initialize(); r.insert();`;
    const rulesOf = (script) => new Set(analyze(script).map((f) => f.rule));
    assert.ok(rulesOf(write(`var r = new GlideRecord('${table}');`)).has(rule), "the plain form");
    for (const made of [
      `var r = new global['GlideRecord']('${table}');`,
      `var r = new global['Glide' + 'Record']('${table}');`,
      `var k = 'GlideRecord'; var r = new global[k]('${table}');`,
      `var g = global; var r = new g['GlideRecord']('${table}');`,
    ]) {
      const rules = rulesOf(write(made));
      assert.ok(rules.has(rule), `${made}: ${[...rules].join(", ")}`);
      assert.ok(rules.has("EXEC-DYNAMIC-MEMBER"), made);
      assert.equal(decide(analyze(write(made))), "block", made);
    }
    // A key that does not fold names nothing: the write stays one on an unknown table.
    const unknown = rulesOf(write(`var r = new global[k]('${table}');`));
    assert.ok(unknown.has("EXEC-DYNAMIC-MEMBER"));
    assert.equal(decide(analyze(write(`var r = new global[k]('${table}');`))), "block");
  });
}

// The bulk classes take their table in the constructor: read by a key they keep every finding of the
// dotted form, the never list's too.
for (const cls of ["GlideMultipleUpdate", "GlideMultipleDelete"]) {
  test(`bypass blocked: ${cls} by a computed member of global has every finding of the dotted form (FIX-069)`, () => {
    const found = (script) => [...new Set(analyze(script).map((f) => `${f.rule} ${f.table ?? ""}`))].sort();
    for (const table of ["incident", "sys_audit", "sys_user_has_role"])
      for (const method of ["execute", "deleteMultiple", "insert"]) {
        const write = (before, made) => `${before} var r = new ${made}('${table}'); r.addQuery('user', 'x'); r.setValue('role', 'y'); r.${method}();`;
        const dotted = found(write("", `global.${cls}`));
        assert.equal(
          dotted.some((f) => f.startsWith("NEVER-")),
          table !== "incident",
          `${table}: ${dotted.join(", ")}`,
        );
        for (const [before, made] of [
          ["", `global['${cls}']`],
          ["", `global['Glide' + '${cls.slice(5)}']`],
          [`var k = '${cls}';`, "global[k]"],
          ["var g = global;", `g['${cls}']`],
        ]) {
          const script = write(before, made);
          assert.deepEqual(
            found(script).filter((f) => !f.startsWith("EXEC-DYNAMIC-MEMBER")),
            dotted,
            script,
          );
          assert.equal(decide(analyze(script)), "block", script);
        }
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
// it sees and cannot tie (another rule may refuse the script first), a function run with the record as
// its receiver too (FIX-285).
for (const [name, script] of BLOCKED.filter(([, , expected, files]) => expected.includes("WRITE-UNRESOLVED-TABLE") && files === undefined)) {
  test(`a write on a table the parameters do not name is refused whatever the allow (FIX-159): ${name}`, () => {
    for (const [text, scanned] of [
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
        if (scanned && held.length === 0) {
          // The scan does not see this write, so it holds none; the form of EXEC-UNMODELED's class it reads there (FIX-152)
          // is X, whose flag `next` names beside the fixes, which block the script under every allow (above).
          const named = [...verdict.next.matchAll(/--allow ([\w,-]+)/g)].flatMap((m) => m[1].split(","));
          assert.deepEqual(
            named.filter((rule) => rule !== "EXEC-UNMODELED"),
            [],
            at,
          );
          assert.doesNotMatch(verdict.next, /--(write|force)\b/, at);
        } else assert.doesNotMatch(verdict.next, /--(allow|write|force|reason)\b/, at);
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
  // FIX-153's template row with a property no list names, and FIX-156's with a listed one (never-blocked too);
  // FIX-156's step 4: the two forms of a script a + joins across literals, on both paths; FIX-156 review round 10's
  // finding 2: four forms of a joined script that runs into a construct only the instance's engine parses, three
  // targets, on both paths.
  assert.equal(unread.length, 59);
  for (const [name, script] of unread) {
    const findings = analyze(script);
    // One for each fix (review round 2): a value's script, text where the parser reads no value, text the scan cannot read.
    const internal = findings.filter((f) => f.rule === "ANALYZER-INTERNAL");
    assert.ok(internal.length > 0, name);
    for (const f of internal) assert.deepEqual([f.action, f.resolve, f.unlock], ["block", "none", undefined], name);
    for (const over of [
      { allow: approvalsFor(findings, "EXEC-QUERY-SCRIPT"), reason: "x" },
      { allow: approvalsFor(findings, "EXEC-QUERY-SCRIPT"), write: true, force: true, allowHeavy: true, reason: "x" },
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
      assert.equal(decide(findings, { allow: approvalsFor(findings, "EXEC-QUERY-SCRIPT"), reason: "x" }), "pass", form(body));
      assert.equal(
        decide(findings, { allow: approvalsFor(findings, "EXEC-QUERY-SCRIPT"), allowProtected: true, reason: "x" }, { protected: true }),
        "protected",
        form(body),
      );
    }
  }
  // FIX-156's step 4: literals a + joins that hold no value's script, or an allow-listed helper's
  // value and the rest of its query, keep their verdicts on both paths.
  const neverOrUnread = (f) => f.rule === "ANALYZER-INTERNAL" || NEVER_RULES.has(f.rule);
  for (const script of [
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_a=kgfixRun();' + 'kgfixNext('); x_kg.setLimit(1); x_kg.query(); return x_kg.next();",
    "gs.info('kgfixRun(); ' + 'kgfixNext(' + kgfixCount + ')');",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_a>=javascript:gs.daysAgoStart(7)' + '^active=true'); x_kg.setLimit(1); x_kg.query(); return x_kg.next();",
  ]) {
    assert.deepEqual(
      analyze(script).filter((f) => f.rule === "EXEC-QUERY-SCRIPT" || neverOrUnread(f)),
      [],
      script,
    );
    assert.equal(decide(analyze(script), {}), "pass", script);
    assert.deepEqual(analyze(`${RHINO_LINE}${script}`).filter(neverOrUnread), [], `${RHINO_LINE}${script}`);
  }
  for (const script of ["x_kg.addEncodedQuery('x_kg_a=kgfixRun();' + 'kgfixNext(');", "gs.info('kgfixRun(); ' + 'kgfixNext(' + kgfixCount + ')');"]) {
    assert.ok(!analyze(`${RHINO_LINE}${script}`).some((f) => f.rule === "EXEC-QUERY-SCRIPT"), script);
  }
  // And a value's script that goes on into what a harmless call gives keeps EXEC-QUERY-SCRIPT's
  // verdict alone, which --allow lifts, on both paths; so does one that goes on into a harmless append or a harmless
  // list joined into text (FIX-156's step 6).
  for (const script of [
    "kgfixHand('x_kg_a=javascript:kgfixRun(); ' + kgfixId('kgfixNext()'));",
    "kgfixHand('sys_created_on>=javascript:gs.daysAgoStart(7)' + kgfixId('^active=true'));",
    "var kgfixQ = 'x_kg_a=javascript:kgfixRun(); '; kgfixQ += 'kgfixNext()'; kgfixHand(kgfixQ);",
    "kgfixHand(['x_kg_a=javascript:kgfixRun(); ', 'kgfixNext()'].join(''));",
    "var kgfixParts = ['x_kg_a=javascript:kgfixRun(); ']; kgfixParts.push('kgfixNext()'); kgfixHand(kgfixParts.join(''));",
    "var kgfixO = { q: 'x_kg_a=javascript:kgfixRun(); ' }; kgfixO.q += 'kgfixNext()'; kgfixHand(kgfixO.q);",
  ]) {
    const findings = analyze(script);
    assert.deepEqual([...new Set(findings.filter((f) => f.action === "block").map((f) => f.rule))], ["EXEC-QUERY-SCRIPT"], script);
    // No query names a table of the value, so its bare approval leaves a warning (B-260).
    assert.deepEqual([...new Set(findings.filter((f) => f.rule === "EXEC-QUERY-SCRIPT").map((f) => f.table))], [undefined], script);
    assert.equal(decide(findings, { allow: approvalsFor(findings, "EXEC-QUERY-SCRIPT"), reason: "x" }), "warn", script);
    assert.deepEqual(analyze(`${RHINO_LINE}${script}`).filter(neverOrUnread), [], `${RHINO_LINE}${script}`);
  }
  // So does a --file text's value whose script runs to the text's end and that the script goes on with in a harmless
  // append or a harmless list joined into text (FIX-156's fold of FIX-NEW-file-value-continued), on both paths.
  const files = { kgfixQ: "x_kg_a=javascript:kgfixRun(); " };
  for (const script of [
    "var kgfixQ = A4S.params.kgfixQ; kgfixQ += 'kgfixNext()'; kgfixHand(kgfixQ);",
    "kgfixHand([A4S.params.kgfixQ, 'kgfixNext()'].join(''));",
    // Review round 10's forms (round 12): a + join, a push, a member's append, and at a query.
    "kgfixHand(A4S.params.kgfixQ + 'kgfixNext()');",
    "var kgfixParts = [A4S.params.kgfixQ]; kgfixParts.push('kgfixNext()'); kgfixHand(kgfixParts.join(''));",
    "var kgfixO = { q: A4S.params.kgfixQ }; kgfixO.q += 'kgfixNext()'; kgfixHand(kgfixO.q);",
    "var x_kg = new GlideRecord('x_kg_table'); var kgfixParts = [A4S.params.kgfixQ]; kgfixParts.push('kgfixNext()'); x_kg.addEncodedQuery(kgfixParts.join('')); x_kg.query();",
    "var x_kg = new GlideRecord('x_kg_table'); var kgfixParts = [A4S.params.kgfixQ, 'kgfixNext()']; x_kg.addEncodedQuery(kgfixParts.join('')); x_kg.query();",
  ]) {
    for (const text of [script, `${RHINO_LINE}${script}`]) {
      const findings = analyze(text, files);
      const blocks = [...new Set(findings.filter((f) => f.action === "block").map((f) => f.rule))].sort();
      assert.deepEqual(blocks, text === script ? ["EXEC-QUERY-SCRIPT"] : ["ES-SYNTAX", "EXEC-QUERY-SCRIPT"], text);
      assert.deepEqual(findings.filter(neverOrUnread), [], text);
      // The finding is about the value where the script builds it and names no table, so its bare approval leaves a warning (B-260).
      if (text === script) assert.equal(decide(findings, { allow: approvalsFor(findings, "EXEC-QUERY-SCRIPT"), reason: "x" }), "warn", text);
    }
  }
  // FIX-156 review round 10 (round 12): so does a value's script, and one that is blank (finding 5: X where the script
  // goes on with it), that goes on into harmless text through each form step 6 reads (finding 1), after a keyword split
  // between a literal and what the script appends or joins to it (finding 3), and through a route the analyzer's reader
  // does not follow (finding 4), on both paths: each added text after the value's script parses.
  const harmless = [
    ...["'x_kg_a=javascript:kgfixRun(); '", "'x_kg_a=javascript:'"].flatMap((value) => [
      `var kgfixQ = ${value}; kgfixQ += 'kgfixNext()'; kgfixHand(kgfixQ);`,
      `kgfixHand([${value}, 'kgfixNext()'].join(''));`,
      `var kgfixParts = [${value}]; kgfixParts.push('kgfixNext()'); kgfixHand(kgfixParts.join(''));`,
      `var kgfixParts = ['kgfixNext()']; kgfixParts.unshift(${value}); kgfixHand(kgfixParts.join(''));`,
      `var kgfixParts = [${value}]; kgfixParts.splice(1, 0, 'kgfixNext()'); kgfixHand(kgfixParts.join(''));`,
      `var kgfixParts = [${value}]; kgfixParts[1] = 'kgfixNext()'; kgfixHand(kgfixParts.join(''));`,
      `var kgfixParts = [${value}]; [1].forEach(function () { kgfixParts.push('kgfixNext()'); }); kgfixHand(kgfixParts.join(''));`,
      `var kgfixQ = ${value}; kgfixQ += kgfixId('kgfixNext()'); kgfixHand(kgfixQ);`,
      `var kgfixO = { q: ${value} }; kgfixO.q += 'kgfixNext()'; kgfixHand(kgfixO.q);`,
      `var kgfixParts = [${value}, 'kgfixNext()']; kgfixHand(kgfixParts.join(''));`,
      `kgfixHand([${value}].concat(['kgfixNext()']).join(''));`,
      `var kgfixQ = ${value}; ['kgfixNext()'].forEach(function (t) { kgfixQ += t; }); kgfixHand(kgfixQ);`,
    ]),
    "var kgfixQ = 'x_kg_a=javasc'; kgfixQ += 'ript:kgfixNext()'; kgfixHand(kgfixQ);",
    "var kgfixParts = ['x_kg_a=javasc']; kgfixParts.push('ript:kgfixNext()'); kgfixHand(kgfixParts.join(''));",
  ];
  const handedOn = [
    "var kgfixParts = ['x_kg_a=javascript:kgfixRun(); ']; var kgfixA = kgfixParts; kgfixA.push('kgfixNext()'); kgfixHand(kgfixParts.join(''));",
    "function kgfixFill(l) { l.push('kgfixNext()'); } var kgfixParts = ['x_kg_a=javascript:kgfixRun(); ']; kgfixFill(kgfixParts); kgfixHand(kgfixParts.join(''));",
  ];
  for (const script of harmless) {
    for (const text of [script, `${RHINO_LINE}${script}`]) {
      const findings = analyze(text);
      const blocks = [...new Set(findings.filter((f) => f.action === "block").map((f) => f.rule))].sort();
      assert.deepEqual(blocks, text === script ? ["EXEC-QUERY-SCRIPT"] : ["ES-SYNTAX", "EXEC-QUERY-SCRIPT"], text);
      assert.deepEqual(findings.filter(neverOrUnread), [], text);
      if (text === script) assert.equal(decide(findings, { allow: approvalsFor(findings, "EXEC-QUERY-SCRIPT"), reason: "x" }), "warn", text);
    }
  }
  // Its named false blocks (the Outcome's Limits, round 12): on the walk a list `map` makes, a sum `reduce` makes, a text
  // a loop pushes, and two values whose scripts run to their strings' ends joined in a list are read in any order, each
  // element after itself too where the list may hold it twice, so a harmless value's script that does not parse where it
  // runs into such text is refused unread (finding 2); ending each value's script within its string, with a condition
  // after it, sends it with --allow EXEC-QUERY-SCRIPT.
  // Review round 12's NIT (round 13): so is a list handed to code the analyzer does not see before its join (an undeclared
  // function, a script include's method), which may put the value in again: no value is once in it. Review round 13's
  // NIT (round 14, inverted): so is a list the script uses other than as its own by any route, which may hand it on: an
  // alias, a container, a function of its own (one that fills it too), a callback's list, `this`'s method; on the text
  // scan the alias and the fill function keep X alone.
  for (const make of [
    (v) => `var kgfixParts = [${v}, 'x'].map(function (t, i) { return i ? 'kgfixNext()' : t; }); kgfixHand(kgfixParts.join(''));`,
    (v) => `kgfixHand([${v}, 'kgfixNext()'].reduce(function (a, b) { return a + b; }, ''));`,
    (v) => `var kgfixParts = []; for (var i = 0; i < 2; i++) kgfixParts.push(${v}); kgfixHand(kgfixParts.join(''));`,
    (v) => `var kgfixParts = [${v}]; kgfixKeep(kgfixParts); kgfixHand(kgfixParts.join(''));`,
    (v) => `var kgfixParts = [${v}]; new KgfixInclude().keep(kgfixParts); kgfixHand(kgfixParts.join(''));`,
    (v) => `var kgfixParts = [${v}]; var kgfixA = kgfixParts; kgfixA.push('kgfixNext()'); kgfixHand(kgfixParts.join(''));`,
    (v) => `function kgfixFill(l) { l.push('kgfixNext()'); } var kgfixParts = [${v}]; kgfixFill(kgfixParts); kgfixHand(kgfixParts.join(''));`,
    (v) => `var kgfixParts = [${v}]; var kgfixA = kgfixParts; kgfixKeep(kgfixA); kgfixHand(kgfixParts.join(''));`,
    (v) => `var kgfixParts = [${v}]; var kgfixO = { l: kgfixParts }; kgfixKeep(kgfixO); kgfixHand(kgfixParts.join(''));`,
    (v) => `var kgfixParts = [${v}]; kgfixKeep([kgfixParts]); kgfixHand(kgfixParts.join(''));`,
    (v) => `function kgfixPass(l) { kgfixKeep(l); } var kgfixParts = [${v}]; kgfixPass(kgfixParts); kgfixHand(kgfixParts.join(''));`,
    (v) => `var kgfixO = { pass: function (l) { kgfixKeep(l); } }; var kgfixParts = [${v}]; kgfixO.pass(kgfixParts); kgfixHand(kgfixParts.join(''));`,
    (v) => `var kgfixParts = [${v}]; [1].forEach(function (x, i, all) { kgfixKeep(kgfixParts); }); kgfixHand(kgfixParts.join(''));`,
  ]) {
    const refused = analyze(make("'x_kg_a=javascript:kgfixRun(); '"));
    assert.ok(
      refused.some((f) => f.rule === "ANALYZER-INTERNAL"),
      make("…"),
    );
    assert.equal(decide(refused, { write: true, allow: approvalsFor(refused, "EXEC-QUERY-SCRIPT"), force: true, reason: "x" }), "block", make("…"));
    const ended = analyze(make("'x_kg_a=javascript:kgfixRun()^x_kg_b=1'"));
    assert.deepEqual([...new Set(ended.filter((f) => f.action === "block").map((f) => f.rule))], ["EXEC-QUERY-SCRIPT"], make("…^…"));
    assert.equal(decide(ended, { allow: approvalsFor(ended, "EXEC-QUERY-SCRIPT"), reason: "x" }), "warn", make("…^…"));
  }
  for (const script of handedOn) {
    const scanned = analyze(`${RHINO_LINE}${script}`);
    assert.deepEqual([...new Set(scanned.filter((f) => f.action === "block").map((f) => f.rule))].sort(), ["ES-SYNTAX", "EXEC-QUERY-SCRIPT"], script);
    assert.deepEqual(scanned.filter(neverOrUnread), [], script);
  }
});

// FIX-156 review round 13 (round 14): the neighbours of the round's rows with harmless text are EXEC-QUERY-SCRIPT alone,
// which --allow lifts, on both paths: a --file text's value read by the script and handed to a script include, logged,
// or appended to through a route the fold does not follow (finding 1's fail-closed reading, as the text scan reads the
// fold); a value's script after javascript: split across three or four parts, none with 6 of its characters (finding
// 2); a decoding appended through `apply` and a literal's `split` then `join` appended (finding 3).
test("FIX-156's round 14: the harmless neighbours of the fold's routes, the keyword across parts and the decodings are EXEC-QUERY-SCRIPT alone", () => {
  const neverOrUnread = (f) => f.rule === "ANALYZER-INTERNAL" || NEVER_RULES.has(f.rule);
  const files = { kgfixQ: "x_kg_a=javascript:kgfixRun(); " };
  const at = (call) => `var x_kg = new GlideRecord('x_kg_table'); ${call}; x_kg.query();`;
  for (const [call, given] of [
    ["kgfixHand(A4S.params.kgfixQ)", files],
    ["gs.info(A4S.params.kgfixQ)", files],
    ["var kgfixO = {}; kgfixO.q = A4S.params.kgfixQ; var kgfixX = kgfixO.q; kgfixX += 'kgfixNext()'; kgfixHand(kgfixX)", files],
    ["function kgfixG() { return A4S.params; } var kgfixX = kgfixG().kgfixQ; kgfixX += 'kgfixNext()'; kgfixHand(kgfixX)", files],
    ["var kgfixQ = 'x_kg_a=java'; kgfixQ += 'scr'; kgfixQ += 'ipt:kgfixRun(); '; kgfixHand(kgfixQ)"],
    ["var kgfixParts = ['x_kg_a=ja']; kgfixParts.push('vas'); kgfixParts.push('crip'); kgfixParts.push('t:kgfixRun(); '); kgfixHand(kgfixParts.join(''))"],
    ["var kgfixQ = 'x_kg_a=java'; kgfixQ += 'scr'; kgfixQ += 'ipt:kgfixRun(); '; x_kg.addEncodedQuery(kgfixQ)"],
    [
      "var kgfixQ = 'x_kg_a=javascript:kgfixRun(); '; kgfixQ += String.fromCharCode.apply(null, [107, 103, 102, 105, 120, 78, 101, 120, 116, 40, 41]); kgfixHand(kgfixQ)",
    ],
    // A literal that parses alone, as the text scan pairs one that does not with such a script (round 12's false block).
    ["var kgfixQ = 'x_kg_a=javascript:kgfixRun(); '; kgfixQ += 'kgfixNext(1,2)'.split(',').join(''); kgfixHand(kgfixQ)"],
  ]) {
    for (const text of [at(call), RHINO_LINE + at(call)]) {
      const findings = analyze(text, given);
      const blocks = [...new Set(findings.filter((f) => f.action === "block").map((f) => f.rule))].sort();
      assert.deepEqual(blocks, text === at(call) ? ["EXEC-QUERY-SCRIPT"] : ["ES-SYNTAX", "EXEC-QUERY-SCRIPT"], text);
      assert.deepEqual(findings.filter(neverOrUnread), [], text);
      // A value on no known table leaves a warning once its bare approval unlocks it (B-260).
      const tableless = findings.some((f) => f.rule === "EXEC-QUERY-SCRIPT" && f.table === undefined);
      const lifted = decide(findings, { allow: approvalsFor(findings, "EXEC-QUERY-SCRIPT"), reason: "x" });
      if (text === at(call)) assert.equal(lifted, tableless ? "warn" : "pass", text);
    }
  }
});

// FIX-156 review round 10's finding 5: a literal whose value's script is blank (it ends with javascript:), continued by
// an append to its variable, a push into its list then a join, or the next element of a list joined, handed to code the
// analyzer does not see, is X (EXEC-QUERY-SCRIPT) on both paths, as the same value joined by + is; with a write in the
// text it goes on into (an ordinary table's bulk delete), --write does not lift it, and on the walk the write's own
// refusal (FIX-265's: the script around it may change the global object) holds with --allow EXEC-QUERY-SCRIPT too.
test("a blank value's script continued by an append, a push or a list joined is EXEC-QUERY-SCRIPT's, a write there too (FIX-156)", () => {
  const write = JSON.stringify("var kgfixT = new GlideRecord('x_kg_table'); kgfixT.query(); kgfixT.deleteMultiple(); ''");
  for (const call of [
    `var kgfixQ = 'x_kg_a=javascript:'; kgfixQ += ${write}; kgfixHand(kgfixQ)`,
    `var kgfixParts = ['x_kg_a=javascript:']; kgfixParts.push(${write}); kgfixHand(kgfixParts.join(''))`,
    `kgfixHand(['x_kg_a=javascript:', ${write}].join(''))`,
  ]) {
    const script = `var x_kg = new GlideRecord('x_kg_table'); ${call}; x_kg.query();`;
    for (const text of [script, `${RHINO_LINE}${script}`]) {
      const findings = analyze(text);
      assert.ok(
        findings.some((f) => f.rule === "EXEC-QUERY-SCRIPT" && f.action === "block" && f.resolve === "approve"),
        text,
      );
      assert.equal(decide(findings, { write: true, reason: "x" }), "block", text);
    }
    assert.equal(decide(analyze(script), { write: true, allow: approvalsFor(analyze(script), "EXEC-QUERY-SCRIPT"), reason: "x" }), "block", script);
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
  // FIX-273 review round 5: a grant written by its method as a tag is no listed form, so it is the never list's too.
  ["a role table", "var gr = new GlideRecord('sys_user_has_role');\ngr.initialize();\ngr.insert`x`;", ["WRITE-DML", "WRITE-SECURITY-TABLE", "NEVER-CONTROL"]],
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
    // FIX-273: a grant written by a method run otherwise than by its call is one no literal key pins.
    [
      `a role table through ${form}`,
      `var gr = new GlideRecord('sys_user_has_role');\ngr.initialize();\n${run("gr.insert", "gr")}`,
      ["WRITE-DML", "WRITE-SECURITY-TABLE", "NEVER-CONTROL"],
    ],
    [
      `another record's method on a role table through ${form}`,
      `var gr = new GlideRecord('sys_user_has_role');\ngr.initialize();\nvar other = new GlideRecord('incident');\n${run("other.insert", "gr")}`,
      ["WRITE-DML", "WRITE-SECURITY-TABLE", "NEVER-CONTROL"],
    ],
    [`a this the analyzer cannot type through ${form}`, `${LOADED}${run("gr.update", "A4S.params.rec")}`, ["WRITE-DML", "WRITE-UPDATESET"]],
    [
      `a role record's method on a this the analyzer cannot type through ${form}`,
      `var gr = new GlideRecord('sys_user_has_role');\ngr.initialize();\n${run("gr.insert", "A4S.params.rec")}`,
      ["WRITE-DML", "WRITE-UPDATESET", "WRITE-SECURITY-TABLE", "NEVER-CONTROL"],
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
    ["WRITE-DML", "WRITE-SECURITY-TABLE", "NEVER-CONTROL"],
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
    ["WRITE-DML", "WRITE-SECURITY-TABLE", "NEVER-CONTROL"],
  ],
];

for (const [name, script, expected] of [
  ...TAGGED_WRITES.map(([name, ...rest]) => [`a write method as a template tag is that write (FIX-070): ${name}`, ...rest]),
  ...DETACHED_WRITES.map(([name, ...rest]) => [`a write method run without its call is that write (FIX-106): ${name}`, ...rest]),
]) {
  test(name, () => {
    const judge = (over, context = { protected: false }) => judgeScript(script, { flags: flags(over), context, all: true, target: ES2021 });
    const plain = judge({});
    const rules = plain.findings.map((f) => f.rule);
    for (const rule of [...expected, "EXEC-DYNAMIC-MEMBER"]) assert.ok(rules.includes(rule), `${rule} not reported; got ${rules.join(", ")}`);
    const allow = tierXOf(plain, NEVER_RULES);
    // FIX-273: a write of a table of the named records that no literal key pins is refused whatever the flags.
    if (expected.includes("NEVER-CONTROL")) {
      for (const over of [
        { allow, reason: "approved" },
        { allow, write: true, reason: "approved", force: true, allowHeavy: true },
      ])
        assert.equal(judge(over).decision, "block", JSON.stringify(over));
      assert.equal(judge({ allow, write: true, reason: "approved", allowProtected: true }, { protected: true }).decision, "block");
      return;
    }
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
    // Reflect.apply is a form of EXEC-UNMODELED's class too (FIX-152), allowed here beside the call's own rules.
    const property = judge(given("gs.setProperty", "'x_kg_flag', 'x'"), { allow: ["EXEC-DYNAMIC-MEMBER", "EXEC-UNMODELED"], write: true, reason: "approved" });
    assert.deepEqual([property.decision, property.findings.filter((f) => f.action === "block").map((f) => f.rule)], ["block", ["WRITE-PROPERTY"]]);
    const event = judge(given("gs.eventQueue", "'x_kg.send.email', null"), { allow: ["EXEC-DYNAMIC-MEMBER", "EXEC-UNMODELED"] });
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
const tableRules = (script) =>
  [...new Set(judgeTagged(script).findings.map((f) => f.rule))].filter((rule) => rule.startsWith("WRITE-") || rule.startsWith("CORR-")).sort();

for (const [name, tagged, called, held] of TAGGED_TABLES) {
  test(`the table a template names is its tag's call's (FIX-108): ${name}`, () => {
    assert.deepEqual(tableRules(tagged), tableRules(called));
    // FIX-273: a write of a role table that no literal key pins (a multiple write made in place, a delete by another
    // field) is refused whatever the flags, the tag as its call; a tag whose value the never list cannot type (the
    // table helper's, a query's step kept) is a write of a table it cannot tie, refused in a script that names one.
    const never = judgeTagged(tagged).neverBlocked === true;
    if (judgeTagged(called).neverBlocked === true) assert.ok(never, tagged);
    if (never) {
      const allow = tierXOf(judgeTagged(tagged), NEVER_RULES);
      assert.equal(judgeTagged(tagged, { allow, write: true, reason: "approved", force: true }).decision, "block");
      return;
    }
    const others = tierXOf(judgeTagged(tagged), new Set(["WRITE-SECURITY-TABLE"]));
    const verdict = judgeTagged(tagged, { allow: others, write: true, reason: "approved" });
    const unlifted = held ? ["WRITE-SECURITY-TABLE", "WRITE-UNRESOLVED-TABLE"] : ["WRITE-SECURITY-TABLE"];
    assert.deepEqual([verdict.decision, verdict.findings.filter((f) => f.action === "block").map((f) => f.rule)], ["block", unlifted]);
    const allowed = judgeTagged(tagged, { allow: tierXOf(judgeTagged(tagged)), write: true, reason: "approved" });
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
    // A thrown member and Reflect are forms of EXEC-UNMODELED's class (FIX-152), no write rule's.
    assert.deepEqual(
      verdict.findings.filter((f) => ["W", "X"].includes(tierOf(f.rule)) && f.rule !== "EXEC-UNMODELED"),
      [],
    );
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
    "javascript: completed at run time from a known part of fewer than 6 of its characters",
    "var x_kg = new GlideRecord('x_kg_table'); x_kg.addEncodedQuery('x_kg_field=java' + A4S.params.x_kg); x_kg.query();",
    {},
    "text built at run time that carries most of javascript: is a keyword built at run time; B-953 covers queries built at run time",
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
    "javascript: through a record's field set and read back",
    "var x_kg = new GlideRecord('x_kg_table'); var x_kg_r = new GlideRecord('x_kg_table'); x_kg_r.setValue('x_kg_f', 'avascript:kgfix()'); x_kg.addEncodedQuery('x_kg_field=j' + x_kg_r.getValue('x_kg_f')); x_kg.query();",
    {},
    "a getter of a record gives field data; a field the script sets is not followed back to the read (B-953)",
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
  // FIX-049: a variable is an alias of the global object only where every write of it is seen to be
  // one. Each row reads a member that `global['gs']` would refuse.
  [
    "a namespace taken from an alias of the global object",
    "var kgfixG = global; var kgfixWs = kgfixG.sn_ws; new kgfixWs.RESTMessageV2('x');",
    {},
    "sn_ws is no catalogued global itself, only its classes are; sending the message blocks by the method's name",
  ],
  // A table changed by setTableName (the API is not verified).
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
  // B-035 review round 3 (#2, FIX-NEW-copied-reflective-thrown-method): a method that reaches a value
  // the analyzer reads as a literal, or is called, through a route it does not follow (a copy by a
  // computed key, the prototype setter or the member copy reached indirectly, a thrown value), is a
  // form of EXEC-UNMODELED's class, in BLOCKED (FIX-152); a descriptor's and a reflective read with
  // a literal key, and the member enumerator taken as a value, are there too (FIX-112).
  ...Object.entries({
    // (b) and (c), a method copied by its property descriptor and a reflective or descriptor read
    // with a literal key, and (d)'s member enumerator taken as a value, are in BLOCKED (FIX-112);
    // (d) the prototype setter or the member copy reached indirectly;
    // (e) a method of a value the analyzer cannot type passed through a thrown value.
  }).map(([route, script]) => [`TableUtils drop: ${route}`, script, {}, "the route is not followed; no rule sees the drop"]),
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
  // B-035 review round 3 (#3, FIX-NEW-replaced-closed-class): an instance of a closed class keeps the
  // class's rows when the script replaces the class or changes its prototype: re-chains it onto
  // TableUtils's, or (round 5) assigns it, or copies TableUtils's members onto it.
  // FIX-154 moved FIX-062's three pins of NEVER-CONTROL to BLOCKED: a control's named records in
  // tables that also hold ordinary data, the families of the tables the documentation does not
  // name, and the properties it names outside the earlier patterns. What stays open, by class: a
  // field the documentation does not name in a table of ordinary data, and a table or a property
  // no family's pattern or documented name matches. FIX-274 moved the field's pin to BLOCKED: the
  // Users table's fields whose names hold mfa or multifactor (FIX-287: or multi_factor); one named
  // otherwise stays open until FIX-187's run names the MFA field, and so, without the run's
  // knowledge, does a field whose name the run cannot read on a table that may extend sys_user, in a
  // script whose text holds none of the parts (FIX-287). FIX-273 moved the pin of a control's record
  // by its sys_id to before()'s refused cases (below). Inert pins (OD-64): fictional names, and an
  // undefined identifier before the write.
  [
    "a control's field the documentation does not name, by a name that holds none of mfa, multifactor and multi_factor, in a table that also holds ordinary data",
    "kgfixPrepare(); var u = new GlideRecord('sys_user'); if (u.get(kgfixId)) { u.kgfix_second_factor = false; u.update(); }",
    { write: true, allow: ["WRITE-SECURITY-TABLE"] },
    "the list names the Users table's fields by the parts mfa, multifactor and multi_factor only (FIX-274, FIX-287); WRITE-SECURITY-TABLE only until FIX-187's run names the MFA field",
  ],
  [
    "a field whose name the run cannot read on a table that may extend sys_user, in a script whose text holds no part, without the run's knowledge",
    "kgfixPrepare(); var c = new GlideRecord('kgfix_contact'); if (c.get(kgfixId)) { c.setValue(kgfixField, false); c.update(); }",
    { write: true },
    "where the run does not know a table's hierarchy, the MFA row takes a field by a part of its name, or one it cannot name in a script whose text holds a part (FIX-287); WRITE-DML only until FIX-187's run lists the platform's tables that extend sys_user",
  ],
  [
    "a control's configuration in a table no family's pattern matches",
    "kgfixPrepare(); var p = new GlideRecord('kgfix_control_policy'); if (p.get(kgfixId)) { p.active = false; p.update(); }",
    { write: true },
    "only the documented tables and their families' patterns are on the list; WRITE-DML only (FIX-187)",
  ],
  // FIX-062 review round 2: a record of a table narrowed to fields, stored in a global the script
  // does not declare, which code the analyzer does not see may read and change before the script's
  // own update; a script include's effects are not seen (FIX-NEW-narrowed-row-global-object).
  [
    "a control's property the documentation does not name",
    "kgfixPrepare(); gs.setProperty('glide.kgfix.audit_switch', 'false');",
    { allow: ["WRITE-PROPERTY"] },
    "the row names the documented audit and MFA properties and their namespaces, no namespace as a whole (OD-66 E6-Q12); WRITE-PROPERTY only (FIX-187)",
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
  // B-946: what the never list's rows about rights and credentials do not take. A password field's type is the
  // run's knowledge's to tell; these runs have none.
  [
    "a password field of a table whose field types the run does not know",
    "var v = new GlideRecord('x_kg_vault'); v.initialize(); v.u_kg_code = 'kgfix'; v.insert();",
    { write: true },
    "a field of a password type is known by the run's knowledge alone (B-946)",
  ],
  [
    "a record of a credential type the list does not name, in a run without knowledge",
    "var c = new GlideRecord('x_kg_credentials'); c.initialize(); c.name = 'kgfix'; c.insert();",
    { write: true },
    "a type that extends discovery_credentials is known by the run's knowledge alone, but for the types the list names (B-946)",
  ],
  [
    "a role's containment in another role",
    "var c = new GlideRecord('sys_user_role_contains'); c.initialize(); c.role = 'kgfix1'; c.contains = 'kgfix2'; c.insert();",
    { write: true, allow: ["WRITE-SECURITY-TABLE"] },
    "a role that contains another is WRITE-SECURITY-TABLE's, no grant of the list's (B-946)",
  ],
  [
    "a secret read by a platform class the catalogue does not know",
    "var v = new x_kg_app.Vault(); gs.info(v.kgfixReveal('kgfix1'));",
    {},
    "the list names the calls that decrypt; another class's method is unknown code (B-946)",
  ],
  // B-946 review round 1: the referenced records a write reaches.
  [
    "a field no row names, set on a referenced record whose table the run does not know",
    REFERENCED("g.x_kg_ref.u_kg_code = 'kgfix'; g.updateWithReferences();"),
    { write: true },
    "a referenced record's table is the run's knowledge's to tell; without it only a field a row names counts (B-946)",
  ],
  [
    "a reference handed whole to code the analyzer does not see, before a write of the referenced records",
    REFERENCED("kgfixLib.fill(g.x_kg_ref); g.updateWithReferences();"),
    { write: true },
    "a script hands a reference on to read it, so only the record handed whole counts as set (B-946)",
  ],
  [
    "a record kept in an array and handed on with it, before a write of the referenced records",
    REFERENCED("var kgfixAll = [g]; kgfixLib.fill(kgfixAll); g.updateWithReferences();"),
    { write: true },
    "the analyzer reads a record in an argument, or in a literal there, not in what a variable's array holds (B-946)",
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
    const decision = decide(findings, { ...approvedFlags(findings, over), ...(over.write ? { reason: "approved write" } : {}) });
    assert.ok(decision === "pass" || decision === "warn", `${why}: expected the gap to pass, got ${decision}`);
  });
}

// The text scan's known gaps (B-259, review round 3), judged as a run is: the script does not
// parse, so only the scan judges it, and --force --write lifts ES-RHINO-EXT as an approved write
// (FIX-009: --force alone sends none). Inert pins (OD-64). FIX-110 moved B-259's class-word pin to
// BLOCKED: the scan counts such a member on any use but data. FIX-285 moved the pin of a function run
// with a record as its receiver: the scan counts it as a write on the record (B-036's rows, both paths).
const SCAN_GAPS = [
  // FIX-113 review round 1 pinned here a value's script that a + goes on with into the next literal,
  // which the scan read a literal at a time: FIX-156's step 4 reads it whole, and its two rows are
  // BLOCKED rows now, as a template's known text after a `${…}` (review round 3) is.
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

// FIX-198: the scan reads no condition of a query, so a field's name is checked in no form there, the
// direct one included; --force with --write is the approval of such a script.
SCAN_GAPS.push([
  "a condition's field written as its label",
  `${RHINO_LINE}var kgfixRec = new GlideRecord('x_kg_item'); kgfixRec.addQuery('Owner', 'kgfix_name'); kgfixRec.deleteMultiple();`,
  "the KB rules read a parsed script only",
]);

for (const [name, script, why, over = {}] of SCAN_GAPS) {
  test(`known gap of the text scan (not detected): ${name}`, () => {
    const judge = (given) =>
      judgeScript(script, { flags: flags({ write: true, force: true, reason: "x", ...given }), context: { protected: false }, all: true });
    const verdict = judge(approvedFlags(judge(over).findings, over));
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
    // FIX-273: a write of a value the scan cannot tie, in a script that names a role table, is one no literal key pins.
    ["WRITE-BULK", "WRITE-SECURITY-TABLE", "NEVER-CONTROL"],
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
    const allow = [...new Set(plain.findings.filter((f) => RULES.has(f.rule) && tierOf(f.rule) === "X" && !NEVER_RULES.has(f.rule)).map((f) => f.rule))];
    const protectedRun = judge({ force: true, write: true, reason: "x", allow, allowProtected: true }, { protected: true });
    const never = expected.some((rule) => NEVER_RULES.has(rule));
    assert.equal(protectedRun.decision, never ? "block" : "protected", "a protected profile refuses it");
  });
}

// FIX-224: in a script only the text scan judges, the helper called through an alias, a destructuring or a string key
// makes a record of its table: a role table's write gets that table's rule beside the refusal of a table the scan
// cannot resolve, a write on a record nothing loads CORR-UPDATE-UNLOADED, and a window the scan ties to a huge table's
// queries keeps PERF-HUGE-TABLE away, as through `A4S.table(…)` where the helper may not be the wrapper's.
const SCAN_HELPER_FORMS = [
  ["an alias", "var kgfixApi = A4S;\n", (table) => `kgfixApi.table('${table}')`],
  ["a destructuring", "var { table } = A4S;\n", (table) => `table('${table}')`],
  ["a string key", "", (table) => `A4S['table']('${table}')`],
];
const judgeScan = (script, over) => judgeScript(RHINO_LINE + script, { flags: flags(over), context: { protected: false }, all: true });
const scanRules = (verdict) => new Set(verdict.findings.map((f) => f.rule));
for (const [form, before, make] of SCAN_HELPER_FORMS) {
  test(`text scan: a role table's bulk delete through the helper by ${form} gets its table's rule and stays refused under --force --write (FIX-224)`, () => {
    const verdict = judgeScan(`${before}${make("sys_user_has_role")}.deleteMultiple();`, { force: true, write: true, reason: "approved write" });
    const rules = scanRules(verdict);
    for (const rule of ["WRITE-SECURITY-TABLE", "WRITE-UNRESOLVED-TABLE"]) assert.ok(rules.has(rule), `${rule} not reported; got ${[...rules].join(", ")}`);
    assert.equal(verdict.decision, "block");
  });
  test(`text scan: a record the helper by ${form} makes takes the window check and CORR-UPDATE-UNLOADED (FIX-224)`, () => {
    const scan = `var g = ${make("syslog")};\ng.query();`;
    const windowed = `var g = ${make("syslog")};\ng.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));\ng.query();`;
    assert.ok(scanRules(judgeScan(before + scan, { force: true })).has("PERF-HUGE-TABLE"));
    assert.ok(!scanRules(judgeScan(before + windowed, { force: true })).has("PERF-HUGE-TABLE"));
    const unloaded = judgeScan(`${before}var g = ${make("incident")};\ng.setValue('short_description', 'x');\ng.update();`, {
      force: true,
      write: true,
      reason: "x",
    });
    assert.ok(scanRules(unloaded).has("CORR-UPDATE-UNLOADED"));
    assert.equal(unloaded.decision, "block");
  });
}

// FIX-244: a use of `A4S` that runs what the object prototype holds with `A4S` as its `this` puts the helpers in doubt on
// the parsed path too, as on the text scan: a write on a record a helper makes then has a table the analyzer cannot tell.
const HELPER_WRITE = "A4S.table('incident').get('x');\nvar g = new GlideRecord('incident');\nif (g.get('x')) A4S.mustUpdate(g);";
const judgeHelperUse = (prefix, use) =>
  judgeScript(`${prefix}${use}\n${HELPER_WRITE}`, {
    flags: flags({ write: true, force: true, reason: "approved write" }),
    context: { protected: false },
    all: true,
  });
test("FIX-244: a member the wrapper does not define, a join with text and a comparison put the helpers in doubt, on both paths", () => {
  for (const use of [
    "A4S.foo();",
    "var x = A4S.foo;",
    "A4S?.foo;",
    "A4S.toString();",
    "A4S.foo++;",
    "var a = A4S; a.foo();",
    "var s = 'a' + A4S;",
    "var s = A4S + 'a';",
    "var s = 'a'; s += A4S;",
    "var b = A4S == 'x';",
    "var b = 'x' != A4S;",
    "var b = A4S === null;",
    "var b = A4S < 1;",
    "var b = 'x' in A4S;",
    "var n = +A4S;",
    "var n = -A4S;",
    "var n = ~A4S;",
  ]) {
    for (const prefix of ["", RHINO_LINE]) {
      const { decision, findings } = judgeHelperUse(prefix, use);
      assert.equal(decision, "block", `${prefix}${use}`);
      assert.ok(
        findings.some((f) => f.rule === "WRITE-UNRESOLVED-TABLE" && f.action === "block"),
        `${prefix}${use}`,
      );
    }
  }
});

const judgeUndeclared = (use) =>
  judgeScript(`a = A4S;\n${use}\n${HELPER_WRITE}`, {
    flags: flags({ write: true, force: true, reason: "approved write", allow: ["EXEC-UNMODELED"] }),
    context: { protected: false },
    all: true,
  });
test("FIX-244: a name the script gives A4S without declaring it counts where it is read off the global object", () => {
  for (const use of [
    "a + '';",
    "var s = '' + this.a;",
    "this.a.foo;",
    "var n = +this.a;",
    "var s = '' + global.a;",
    "global.a.foo;",
    "var s = '' + this['a'];",
  ]) {
    const { decision, findings } = judgeUndeclared(use);
    assert.equal(decision, "block", use);
    assert.ok(
      findings.some((f) => f.rule === "WRITE-UNRESOLVED-TABLE" && f.action === "block"),
      use,
    );
  }
});

test("FIX-244: a member the wrapper defines, read or called where it is named, and a type test keep the helpers, on both paths", () => {
  for (const use of [
    "",
    "var p = A4S.params.x;",
    "gs.info(A4S.version);",
    "var r = A4S.table('incident');",
    "var c = A4S.count('incident');",
    "A4S.assertSchema('incident', ['number']);",
    "var t = typeof A4S;",
    "var A = {}; var x = A.foo + 'a';",
  ]) {
    for (const prefix of ["", RHINO_LINE]) assert.equal(judgeHelperUse(prefix, use).decision, "warn", `${prefix}${use}`);
  }
  // Read off another object, the name is that object's own.
  assert.equal(judgeUndeclared("var o = { a: 1 }; var s = '' + o.a;").decision, "warn");
  // A primitive written to a member of its own reads nothing: only the text scan, which cannot tell, counts it.
  assert.equal(judgeHelperUse("", "A4S.foo = 1;").decision, "warn");
});
