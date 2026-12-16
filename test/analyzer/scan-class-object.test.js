// Where a class and its objects go in a script that does not parse (FIX-114, src/analyzer/scan-class-object.ts),
// judged by the text scan, whose typing of a receiver the module asks.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createSource, fallbackFindings } from "../../build/analyzer/index.js";

/** Whether the scan refuses the script as the update set's lifecycle. */
const refused = (script) => fallbackFindings(createSource(script), {}).some((f) => f.rule === "WRITE-UPDATESET-LIFECYCLE");

const FOLLOWED = [
  "new GlideUpdateManager2().saveRecord(gr);",
  "new global.GlideUpdateManager2()\n  .saveRecord(gr);",
  "var um = new GlideUpdateManager2();\num.saveRecord(gr);",
  "var um = new GlideUpdateManager2()\nvar gr = 1\num.saveRecord(gr)",
  "var gr, um;\num = new GlideUpdateManager2();\nif (um) um.saveRecord(gr);",
  "var gr = new GlideRecord('incident'), um;\nvar f = function () { return 1; }, um = new GlideUpdateManager2(), n = 1;\num.saveRecord(gr);",
  "function save(gr) {\n  var rows, um;\n  um = new GlideUpdateManager2();\n  um /* the set */ .saveRecord(gr);\n}",
  "var um = null;\nif (!um) um = new GlideUpdateManager2();\nif (um !== null && null != um) um?.saveRecord(gr);",
  "if (typeof GlideUpdateManager2 === 'undefined') gs.info('none');\nvar um = new GlideUpdateManager2(), gr = 1;\num.saveRecord(gr);",
  "kgfixLog()\nvar um = new GlideUpdateManager2()\num.saveRecord(gr)",
  "switch (kgfixX) {\n  case 1: var um = new GlideUpdateManager2(); um.saveRecord(gr); break;\n  default: kgfixLog(); um = new GlideUpdateManager2(); um.saveRecord(gr);\n}",
  "rows.forEach(function each(gr) { var n, um; um = new GlideUpdateManager2(); um.saveRecord(gr); });",
  "for (var i = 0, um; i < 1; i++) {\n  um = new GlideUpdateManager2();\n  um.saveRecord(gr);\n}",
  "var ok = kgfixX instanceof GlideUpdateManager2;",
  "gs.info('GlideUpdateManager2 saved it'); // GlideUpdateManager2",
  "var glideUpdateManager2 = new GlideUpdateManager2();\nglideUpdateManager2.saveRecord(gr);",
  // The same with the variable declared: a write to a name the script does not declare, and `with`, are
  // EXEC-UNMODELED's forms (FIX-152), refused below as the text names the class.
  "var um;\nkgfixLog();\num = new GlideUpdateManager2()\num.saveRecord(gr)",
  "var um;\nvar o = { save: function (gr) { um = new GlideUpdateManager2(); um.saveRecord(gr); }, add(gr) { um = new GlideUpdateManager2(); um.saveRecord(gr); } };",
  "var um;\ngo(gr => { um = new GlideUpdateManager2(); um.saveRecord(gr); });",
  "var um;\nfor each (var r in rows) um = new GlideUpdateManager2();\num.saveRecord(gr);",
  "var um;\ntry { um = new GlideUpdateManager2(); } finally { um = null; }",
];

/**
 * A script of EXEC-UNMODELED's class (a write to a name it does not declare, `with`), whose text names
 * the class: refused as the lifecycle on every profile, however the scan follows the object (FIX-152).
 */
const CLASS_FORMS = [
  "kgfixLog();\num = new GlideUpdateManager2()\num.saveRecord(gr)",
  "var o = { save: function (gr) { um = new GlideUpdateManager2(); um.saveRecord(gr); }, add(gr) { um = new GlideUpdateManager2(); um.saveRecord(gr); } };",
  "go(gr => { um = new GlideUpdateManager2(); um.saveRecord(gr); });",
  "for each (var r in rows) um = new GlideUpdateManager2();\num.saveRecord(gr);",
  "with (kgfixO) { um = new GlideUpdateManager2(); }\num.saveRecord(gr);",
  "try { um = new GlideUpdateManager2(); } finally { um = null; }",
];

/** The class or an object of it in a place the scan does not follow; no method is named, so nothing else can refuse it. */
const LOST = [
  ["an alias of the class", "var G = GlideUpdateManager2;"],
  ["the prototype as a value", "var p = GlideUpdateManager2.prototype;"],
  ["the prototype by a string", "var p = GlideUpdateManager2['prototype'];"],
  ["the prototype by ?.", "var p = GlideUpdateManager2?.prototype;"],
  ["an object handed to a helper", "go(new GlideUpdateManager2());"],
  ["an object in parentheses", "(new GlideUpdateManager2()).saveRecord(gr);"],
  ["created without a call's parentheses", "var um = new GlideUpdateManager2;"],
  ["an object chosen by ?:", "var um = kgfixPick ? new GlideUpdateManager2() : null;"],
  ["an object assigned in a branch of ?:", "kgfixPick ? 0 : um = new GlideUpdateManager2();"],
  ["an object chosen by ||", "var um = new GlideUpdateManager2() || null;"],
  ["an object returned", "function make() {\n  return new GlideUpdateManager2();\n}"],
  ["an object in a member", "this.um = new GlideUpdateManager2();"],
  ["an object in an array", "var a = [new GlideUpdateManager2()];"],
  ["an object in an object", "var o = { u: new GlideUpdateManager2() };"],
  ["two variables at once", "var a = b = new GlideUpdateManager2();"],
  ["an assignment as an argument", "go(um = new GlideUpdateManager2(), 1);"],
  ["an assignment returned", "return um = new GlideUpdateManager2();"],
  ["an assignment returned after a comma", "var a = 1;\nreturn 1, um = new GlideUpdateManager2();"],
  ["an assignment a function's body is", "function make() um = new GlideUpdateManager2();"],
  ["an assignment a generator's body is, on its own line", "function* make()\num = new GlideUpdateManager2();"],
  ["an assignment an arrow function's body is", "var make = () =>\n  um = new GlideUpdateManager2();"],
  ["an assignment a let expression is", "var y = let (a = 1) um = new GlideUpdateManager2();"],
  ["an assignment a let expression is, on its own line", "var y = let (a = 1)\num = new GlideUpdateManager2();"],
  ["an assignment the body of a function named by a member is", "function kg.make()\num = new GlideUpdateManager2();"],
  ["an assignment the body of a function named each is", "function each() um = new GlideUpdateManager2();"],
  ["an assignment the body of a method named by a head is", "var o = { if() um = new GlideUpdateManager2() };"],
  ["that method in the object a let expression is", "var o = let (a = 1) { if() um = new GlideUpdateManager2() };"],
  ["that method in an object a comprehension gives", "var o = [for (a of [1]) { if() um = new GlideUpdateManager2() }];"],
  ["that method in an object in a for head", "for (; { if() um = new GlideUpdateManager2() }; ) {}"],
  ["that method in an object in a template", "var s = `${ { if() um = new GlideUpdateManager2() } }`;"],
  ["that method in a class", "class A extends kgfixMake() {\n  if() um = new GlideUpdateManager2();\n}"],
  ["a key named default in the object a let expression is", "var o = let (a = 1) { default: um = new GlideUpdateManager2() };"],
  ["a key named default in an object a comprehension gives", "var o = [for (a of [1]) { default: um = new GlideUpdateManager2() }];"],
  ["a method's body on its own line, in an object a key named default holds", "var o = { default: { make()\num = new GlideUpdateManager2() } };"],
  ["an assignment right after a label", "switch (kgfixX) {\n  default: um = new GlideUpdateManager2();\n}"],
  ["an assignment on the line after a call", "kgfixLog()\num = new GlideUpdateManager2();"],
  ["a field of a class whose parent is a call's result", "class A extends kgfixMake() {\n  um = new GlideUpdateManager2();\n}"],
  ["a field of a class whose parent is in parentheses", "class A extends (kgfixB) {\n  um = new GlideUpdateManager2();\n}"],
  ["an assignment after a member named default", "var y = kgfixPick ? o. default : um = new GlideUpdateManager2();"],
  ["an assignment after a name that ends in default", `var y = kgfixPick ? mydefault${" ".repeat(90)}: um = new GlideUpdateManager2();`],
  ["an assignment after an argument named let", "go(let, um = new GlideUpdateManager2(), 1);"],
  ["an assignment inside with", "with (kgfixO) um = new GlideUpdateManager2();"],
  ["a class field", "class A {\n  um = new GlideUpdateManager2();\n}"],
  ["a pattern", "var { saveRecord: s } = new GlideUpdateManager2();"],
  ["the class taken by a pattern's key", "var { GlideUpdateManager2: G } = global;"],
  ["the class taken by a parameter's pattern", "function go({ GlideUpdateManager2: G }) {}"],
  ["with", "with (new GlideUpdateManager2()) {}"],
  ["a call never closed", "var um = new GlideUpdateManager2(;"],
  ["the class by a computed name", "var um = new global['GlideUpdateManager2']();"],
  ["the class by literals joined by +", "var um = new global['GlideUpdate' + 'Manager2']();"],
  ["the class by a template", "var um = new global[`GlideUpdateManager2`]();"],
  ["the class through this", "new this.GlideUpdateManager2().saveRecord(gr);"],
  ["the class through globalThis", "var um = new globalThis.GlideUpdateManager2();"],
  ["the class through an alias of the global object", "var g = global;\nnew g.GlideUpdateManager2().saveRecord(gr);"],
  ["the class through a namespace", "new x_kg.lib.GlideUpdateManager2().saveRecord(gr);"],
  ["the class spelled with an escape, in a variable", "var um = new Glide\\u0055pdateManager2();"],
  ["more arguments than the scan's look back", `new GlideUpdateManager2('${"k".repeat(2000)}').saveRecord(gr);`],
  [
    "a variable with more values than the scan keeps",
    `${Array.from({ length: 8 }, (_, i) => `var um = new GlideRecord('x_kg_${i}');\n`).join("")}um = new GlideUpdateManager2();`,
  ],
  ["a member by a string", "new GlideUpdateManager2()['saveRecord'](gr);"],
  ["a variable handed on", "var um = new GlideUpdateManager2();\ngo(um);"],
  ["a variable as a later argument", "var um = new GlideUpdateManager2();\ngo(1, um, 2);"],
  ["a variable returned", "var um = new GlideUpdateManager2();\nreturn um;"],
  ["a variable returned after a comma", "function f() {\n  var um = new GlideUpdateManager2();\n  return 1, um;\n}"],
  ["a variable thrown after a comma", "var um = new GlideUpdateManager2();\nthrow 1, um"],
  ["a variable given to another", "var um = new GlideUpdateManager2();\nvar b = um;"],
  ["a variable in an object", "var um = new GlideUpdateManager2();\nvar o = { a: 1, um };"],
  ["a variable between an object's keys", "var um = new GlideUpdateManager2();\nthrow { a, um, b };"],
  ["a variable in a spread object", "var um = new GlideUpdateManager2();\nvar o = { ...{ a, um } };"],
  ["a variable spread", "var um = new GlideUpdateManager2();\ngo(...um);"],
  ["a variable in an array", "var um = new GlideUpdateManager2();\nvar a = [0, um];"],
  ["a variable inside with", "var um = new GlideUpdateManager2();\nwith (um) {}"],
  ["a variable in parentheses", "var um = new GlideUpdateManager2();\n(um).saveRecord(gr);"],
  ["a variable by a pattern's key", "um = new GlideUpdateManager2();\nvar { um: x } = this;"],
  ["a variable read through the global object", "um = new GlideUpdateManager2();\nthis.um.saveRecord(gr);"],
  ["a variable read through an alias of the global object", "um = new GlideUpdateManager2();\nvar g = this;\ng.um.saveRecord(gr);"],
  ["a variable read by a string", "um = new GlideUpdateManager2();\nthis['um'].saveRecord(gr);"],
  ["a variable read by a template", "um = new GlideUpdateManager2();\nthis[`um`].saveRecord(gr);"],
  ["a variable by a pattern's quoted key", "um = new GlideUpdateManager2();\nvar { 'um': x } = this;"],
  ["a variable's name in another variable", "um = new GlideUpdateManager2();\nvar k = 'um';\nthis[k].saveRecord(gr);"],
  ["a variable's name as an argument", "um = new GlideUpdateManager2();\nkgfixLib.read(this, 'um');"],
  ["a variable after a key named let", "var um = new GlideUpdateManager2();\ngo({ let: 1, um });"],
  ["a variable after an argument named let", "var um = new GlideUpdateManager2();\ngo(let, um, 1);"],
  ["a variable returned after a name let", "var um = new GlideUpdateManager2();\nreturn let, um;"],
  ["a variable handed to a method named if", "var um = new GlideUpdateManager2();\no. if(um);"],
  ["a variable handed to a function whose name ends in if", `var um = new GlideUpdateManager2();\ngo_if${" ".repeat(20)}(um);`],
  ["a variable a function takes by its name", "var um = new GlideUpdateManager2();\nfunction go(um) {}"],
];

test("saveRecord on an update manager the scan follows is no lifecycle finding", () => {
  for (const script of FOLLOWED) assert.equal(refused(script), false, script);
});

test("a script of the class FIX-152 refuses that names the update manager is refused as the lifecycle, however the scan follows it", () => {
  for (const script of CLASS_FORMS) assert.equal(refused(script), true, script);
});

test("the class or an object of it that goes where the scan does not follow it is refused as the lifecycle", () => {
  for (const [name, script] of LOST) assert.equal(refused(script), true, `${name}: ${script.slice(0, 120)}`);
});

test("no malformed text makes the reader throw", () => {
  const parts = [
    "GlideUpdateManager2",
    "new ",
    "um",
    "=",
    "(",
    ")",
    "{",
    "}",
    "[",
    "]",
    ".",
    "?.",
    ",",
    ";",
    ":",
    "\n",
    "return ",
    "function",
    "'um'",
    "`",
    "var ",
    "*",
  ];
  // A fixed sequence, so a failure repeats.
  let seed = 114;
  const next = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let i = 0; i < 3000; i++) {
    const script = `var um = new GlideUpdateManager2();${Array.from({ length: 1 + next(25) }, () => parts[next(parts.length)]).join("")}`;
    assert.doesNotThrow(() => fallbackFindings(createSource(script), {}), script);
  }
});
