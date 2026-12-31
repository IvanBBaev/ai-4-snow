// The bypass suite's sections after FIX-112's (FIX-222 moved them out of test/analyzer/bypass.test.js byte-identically,
// so that each file stays well under the per-file timeout; the helpers the files share are in test/support/bypass.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decidePrerun } from "../../build/analyzer/policy/prerun.js";
import { MAX_WITH_READ } from "../../build/analyzer/rules/correctness.js";
import { RULE_CATALOG, judgeScript } from "../../build/analyzer/verdict.js";
import { NEVER_LIST, NEVER_RULES } from "../../build/never/index.js";
import { queryScriptVerdict } from "../../build/analyzer/encoded-query.js";
import { openSchema } from "../../build/knowledge/schema.js";
import { writeKnowledge } from "../../build/knowledge/store.js";
import { plausible } from "../support/knowledge.mjs";
import { closeBeforeCleanup, tempDir } from "../support/tmp.mjs";
import { approvalsFor, approvalsOf, judgeApproved } from "../support/approve.mjs";
import { RULES, analyze, flags, decide, tierOf, RHINO_LINE, ES2021, tierXOf, judgeTagged, refused } from "../support/bypass.mjs";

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
  // FIX-285: inside `with`, a bare name is first a member of the object; a scope member by its bare name there
  // is read off it, as `o.caller` is: on arguments, on a value from code the analyzer does not see, on both paths.
  ["a scope member by its bare name inside with on arguments", "function kgfixRead() {\n  with (arguments) {\n    return caller;\n  }\n}\nreturn kgfixRead();"],
  ["a scope member by its bare name inside with on the script's own arguments", "with (arguments) {\n  gs.info(String(caller));\n}\nreturn 1;"],
  [
    "a scope member by its bare name inside with on a value from code the analyzer does not see",
    "var kgfixO = kgfixLib.thing();\nwith (kgfixO) {\n  gs.info(String(caller));\n}\nreturn 1;",
  ],
  [
    "the prototype by its bare name inside with on arguments",
    "function kgfixRead() {\n  with (arguments) {\n    return __proto__;\n  }\n}\nreturn kgfixRead();",
  ],
  [
    "a Rhino-syntax script reading a scope member by its bare name inside with on arguments",
    `${RHINO_LINE}function kgfixRead() {\n  with (arguments) {\n    return caller;\n  }\n}\nreturn kgfixRead();`,
  ],
  [
    "a Rhino-syntax script reading a scope member by its bare name inside with on a value from code the analyzer does not see",
    `${RHINO_LINE}var kgfixO = kgfixLib.thing();\nwith (kgfixO) {\n  gs.info(String(caller));\n}\nreturn 1;`,
  ],
  // Review round 1: past MAX_WITH_READ statements around it, a bare scope member is read off an object the analyzer cannot type.
  [
    "a scope member by its bare name inside more nested with statements than the analyzer reads one by one",
    `function kgfixRead() {\n${"with ({ a: 1 }) {\n".repeat(MAX_WITH_READ + 8)}return caller;\n${"}\n".repeat(MAX_WITH_READ + 8)}}\nreturn kgfixRead();`,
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
      const verdict = judgeApproved((given) => judgeScript(script, { flags: flags(given), context, all: true, ...(target ? { target } : {}) }), over);
      const finding = verdict.findings.find((f) => f.rule === "META-WRAPPER-INTERNAL");
      assert.ok(finding, `not reported; got ${verdict.findings.map((f) => f.rule).join(", ") || "nothing"}`);
      assert.deepEqual([finding.action, finding.resolve], ["block", "fix"], JSON.stringify(over));
      // A protected profile refuses the script's other writes (tier W or X) as well: nothing is sent either way.
      assert.ok(verdict.decision === "block" || (context.protected && verdict.decision === "protected"), `${JSON.stringify(over)}: ${verdict.decision}`);
    }
  });
}

// ---------------------------------------------------------------------------------------
// CORR-UPDATE-UNLOADED (B-037): update() or deleteRecord() on a record nothing loaded, in the forms
// the rule's record tracking has to follow. Judged by the whole analyzer: each is reported and
// blocks an approved write. SECURITY.md lists what it does not follow.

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
  // Review round 2, inert names (see UNLOADED_FOLLOWED).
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

// FIX-252: the forms that passed an approved write until then (B-037's UNLOADED_GAPS), each beside its neighbour,
// where a tested load comes before the write, which passes. Inert pins (OD-64 E4-Q1, B-529): fictional names only,
// x_kg_* for tables and values and kgfix* for functions and variables, beside the platform's own API names.
const UNLOADED_FOLLOWED = [
  [
    "record handed to a function that writes it",
    "function kgfixSave(kgfixParam) {\n  kgfixParam.update();\n}\nkgfixSave(new GlideRecord('x_kg_item'));\nreturn 1;",
    { write: true },
    "function kgfixSave(kgfixParam) {\n  kgfixParam.update();\n}\nvar kgfixRecord = new GlideRecord('x_kg_item');\nif (kgfixRecord.get('x_kg_id')) kgfixSave(kgfixRecord);\nreturn 1;",
  ],
  [
    "method name built at run time",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord[['x_kg_a', 'x_kg_b'].join('')]();\nreturn 1;",
    { write: true, allow: ["EXEC-DYNAMIC-MEMBER"] },
    "var kgfixRecord = new GlideRecord('x_kg_item');\nif (kgfixRecord.get('x_kg_id')) kgfixRecord[['x_kg_a', 'x_kg_b'].join('')]();\nreturn 1;",
  ],
  [
    "Rhino-only syntax, an unused next()",
    "for each (var kgfixN in [1]) {}\nvar kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.query();\nkgfixRecord.next();\nkgfixRecord.update();\nreturn 1;",
    { write: true, force: true },
    "for each (var kgfixN in [1]) {}\nvar kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.query();\nif (kgfixRecord.next()) kgfixRecord.update();\nreturn 1;",
  ],
  [
    "Rhino-only syntax, a record made in place",
    "for each (var kgfixN in [1]) {}\nnew GlideRecord('x_kg_item').update();\nreturn 1;",
    { write: true, force: true },
    "for each (var kgfixN in [1]) {}\nvar kgfixRecord = new GlideRecord('x_kg_item');\nif (kgfixRecord.get('x_kg_id')) kgfixRecord.update();\nreturn 1;",
  ],
  [
    "a helper unloads the record between the load and the write",
    "function kgfixReset(kgfixParam) {\n  kgfixParam.initialize();\n}\nvar kgfixRecord = new GlideRecord('x_kg_item');\nif (kgfixRecord.get('x_kg_id')) {\n  kgfixReset(kgfixRecord);\n  kgfixRecord.update();\n}\nreturn 1;",
    { write: true },
    "function kgfixReset(kgfixParam) {\n  kgfixParam.initialize();\n}\nvar kgfixRecord = new GlideRecord('x_kg_item');\nkgfixReset(kgfixRecord);\nif (kgfixRecord.get('x_kg_id')) {\n  kgfixRecord.update();\n}\nreturn 1;",
  ],
  [
    "the write's function called again between the load and the write",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nfunction kgfixSave(kgfixId, kgfixAgain) {\n  if (!kgfixRecord.get(kgfixId)) return false;\n  if (kgfixAgain) kgfixSave('x_kg_other', false);\n  kgfixRecord.update();\n  return true;\n}\nreturn kgfixSave('x_kg_id', true);",
    { write: true },
    "var kgfixRecord = new GlideRecord('x_kg_item');\nfunction kgfixSave(kgfixId, kgfixAgain) {\n  if (kgfixAgain) kgfixSave('x_kg_other', false);\n  if (!kgfixRecord.get(kgfixId)) return false;\n  kgfixRecord.update();\n  return true;\n}\nreturn kgfixSave('x_kg_id', true);",
  ],
  [
    "an alias kept from an earlier loop iteration",
    "var kgfixIds = ['x_kg_a', 'x_kg_b'];\nvar kgfixFirst;\nfor (var kgfixI = 0; kgfixI < kgfixIds.length; kgfixI++) {\n  var kgfixRecord = new GlideRecord('x_kg_item');\n  if (kgfixI === 0) kgfixFirst = kgfixRecord;\n  if (kgfixRecord.get(kgfixIds[kgfixI])) kgfixFirst.update();\n}\nreturn 1;",
    { write: true },
    "var kgfixIds = ['x_kg_a', 'x_kg_b'];\nvar kgfixFirst;\nfor (var kgfixI = 0; kgfixI < kgfixIds.length; kgfixI++) {\n  var kgfixRecord = new GlideRecord('x_kg_item');\n  if (kgfixI === 0) kgfixFirst = kgfixRecord;\n  if (kgfixFirst.get(kgfixIds[kgfixI])) kgfixFirst.update();\n}\nreturn 1;",
  ],
  [
    "a bound next() run between the load and the write",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nvar kgfixStep = kgfixRecord.next.bind(kgfixRecord);\nif (kgfixRecord.get('x_kg_id')) {\n  kgfixStep();\n  kgfixRecord.update();\n}\nreturn 1;",
    { write: true, allow: ["EXEC-DYNAMIC-MEMBER"] },
    "var kgfixRecord = new GlideRecord('x_kg_item');\nvar kgfixStep = kgfixRecord.next.bind(kgfixRecord);\nkgfixStep();\nif (kgfixRecord.get('x_kg_id')) {\n  kgfixRecord.update();\n}\nreturn 1;",
  ],
  [
    "a bound get() run between the load and the write",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nvar kgfixLoad = kgfixRecord.get.bind(kgfixRecord);\nif (kgfixRecord.get('x_kg_id')) {\n  kgfixLoad('x_kg_other');\n  kgfixRecord.update();\n}\nreturn 1;",
    { write: true, allow: ["EXEC-DYNAMIC-MEMBER"] },
    "var kgfixRecord = new GlideRecord('x_kg_item');\nvar kgfixLoad = kgfixRecord.get.bind(kgfixRecord);\nkgfixLoad('x_kg_other');\nif (kgfixRecord.get('x_kg_id')) {\n  kgfixRecord.update();\n}\nreturn 1;",
  ],
  [
    "a bound method handed to other code between the load and the write",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nvar kgfixReset = kgfixRecord.initialize.bind(kgfixRecord);\nif (kgfixRecord.get('x_kg_id')) {\n  [1].forEach(kgfixReset);\n  kgfixRecord.update();\n}\nreturn 1;",
    { write: true, allow: ["EXEC-DYNAMIC-MEMBER"] },
    "var kgfixRecord = new GlideRecord('x_kg_item');\nvar kgfixReset = kgfixRecord.initialize.bind(kgfixRecord);\n[1].forEach(kgfixReset);\nif (kgfixRecord.get('x_kg_id')) {\n  kgfixRecord.update();\n}\nreturn 1;",
  ],
  [
    "a method bound into its own variable",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nvar kgfixReset = kgfixRecord.initialize;\nkgfixReset = kgfixReset.bind(kgfixRecord);\nif (kgfixRecord.get('x_kg_id')) {\n  kgfixReset();\n  kgfixRecord.update();\n}\nreturn 1;",
    { write: true, allow: ["EXEC-DYNAMIC-MEMBER"] },
    "var kgfixRecord = new GlideRecord('x_kg_item');\nvar kgfixReset = kgfixRecord.initialize;\nkgfixReset = kgfixReset.bind(kgfixRecord);\nkgfixReset();\nif (kgfixRecord.get('x_kg_id')) {\n  kgfixRecord.update();\n}\nreturn 1;",
  ],
];
UNLOADED.push(...UNLOADED_FOLLOWED.map(([name, script, over]) => [name, script, over]));

for (const [name, script, over] of UNLOADED) {
  test(`unloaded write reported: ${name}`, () => {
    const verdict = judgeScript(script, { flags: flags({ write: true, reason: "approved write", ...over }), context: { protected: false }, all: true });
    const finding = verdict.findings.find((f) => f.rule === "CORR-UPDATE-UNLOADED");
    assert.ok(finding, `not reported; got ${verdict.findings.map((f) => f.rule).join(", ") || "nothing"}`);
    assert.deepEqual([finding.action, finding.resolve, verdict.decision], ["block", "fix", "block"]);
  });
}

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
    const verdict = judgeApproved(
      (given) => judgeScript(script, { flags: flags({ ...given, reason: "approved write" }), context: { protected: false }, all: true }),
      over,
    );
    assert.ok(!verdict.findings.some((f) => f.rule === "CORR-UPDATE-UNLOADED"), why);
    const blocks = verdict.findings.filter((f) => f.action === "block");
    assert.deepEqual([verdict.decision, [...new Set(blocks.map((f) => `${f.rule} ${f.resolve}`))]], ["block", ["WRITE-UNRESOLVED-TABLE none"]]);
  });
}

for (const [name, , over, loaded] of UNLOADED_FOLLOWED) {
  test(`its neighbour with a tested load before the write keeps its verdict (FIX-252): ${name}`, () => {
    const verdict = judgeApproved(
      (given) => judgeScript(loaded, { flags: flags({ ...given, reason: "approved write" }), context: { protected: false }, all: true }),
      over,
    );
    assert.ok(!verdict.findings.some((f) => f.rule === "CORR-UPDATE-UNLOADED"));
    assert.ok(verdict.decision === "pass" || verdict.decision === "warn", verdict.decision);
  });
}

// B-031: CORR-AGG-IMPLICIT-GROUP's known gaps for an ordered GlideAggregate read once as a total. Each
// passes; the test after them shows the same count, ordered on the record itself, blocked.
const KGFIX_AGG = "var kgfixAgg = new GlideAggregate('x_kg_item');\nkgfixAgg.addAggregate('COUNT');\n";
const KGFIX_TOTAL = "kgfixAgg.query();\nreturn kgfixAgg.next() ? kgfixAgg.getAggregate('COUNT') : '0';";
const ORDERED_TOTAL_GAPS = [
  [
    "ordered through an alias",
    `${KGFIX_AGG}var kgfixSame = kgfixAgg;\nkgfixSame.orderBy('x_kg_state');\n${KGFIX_TOTAL}`,
    "a record with an alias is left alone (B-278)",
  ],
  [
    "ordered in a helper it is handed to",
    `function kgfixSort(kgfixParam) {\n  kgfixParam.orderBy('x_kg_state');\n}\n${KGFIX_AGG}kgfixSort(kgfixAgg);\n${KGFIX_TOTAL}`,
    "other code may choose the groups of a record it is handed (B-278)",
  ],
  [
    "method name joined at run time",
    `${KGFIX_AGG}kgfixAgg[['order', 'By'].join('')]('x_kg_state');\n${KGFIX_TOTAL}`,
    "join is not evaluated; EXEC-DYNAMIC-MEMBER blocks it unless allowed",
    { write: true, allow: ["EXEC-DYNAMIC-MEMBER"] },
  ],
  [
    "method name from character codes",
    `${KGFIX_AGG}kgfixAgg[String.fromCharCode(111, 114, 100, 101, 114, 66, 121)]('x_kg_state');\n${KGFIX_TOTAL}`,
    "fromCharCode is not evaluated; EXEC-DYNAMIC-MEMBER blocks it unless allowed",
    { write: true, allow: ["EXEC-DYNAMIC-MEMBER"] },
  ],
  [
    "ordered through .call",
    `${KGFIX_AGG}kgfixAgg.orderBy.call(kgfixAgg, 'x_kg_state');\n${KGFIX_TOTAL}`,
    "the record is handed on as this; EXEC-DYNAMIC-MEMBER blocks it unless allowed",
    { write: true, allow: ["EXEC-DYNAMIC-MEMBER"] },
  ],
  [
    "kept on an object",
    "var kgfixBox = { agg: new GlideAggregate('x_kg_item') };\nkgfixBox.agg.addAggregate('COUNT');\nkgfixBox.agg.orderBy('x_kg_state');\nkgfixBox.agg.query();\nreturn kgfixBox.agg.next() ? kgfixBox.agg.getAggregate('COUNT') : '0';",
    "only a record in a variable is followed",
  ],
  [
    "variable used for a second record",
    `${KGFIX_AGG}kgfixAgg.query();\nkgfixAgg = new GlideAggregate('x_kg_item');\nkgfixAgg.addAggregate('COUNT');\nkgfixAgg.orderBy('x_kg_state');\n${KGFIX_TOTAL}`,
    "a variable written twice is left alone (B-278)",
  ],
  [
    "next() in a helper",
    `${KGFIX_AGG}kgfixAgg.orderBy('x_kg_state');\nkgfixAgg.query();\nfunction kgfixNext() {\n  return kgfixAgg.next();\n}\nreturn kgfixNext() ? kgfixAgg.getAggregate('COUNT') : '0';`,
    "a loop may call the helper once per group (B-278)",
  ],
  [
    "a loop that ends in its first pass",
    `${KGFIX_AGG}kgfixAgg.orderBy('x_kg_state');\nkgfixAgg.query();\nvar kgfixCount;\nwhile (kgfixAgg.next()) {\n  kgfixCount = kgfixAgg.getAggregate('COUNT');\n  break;\n}\nreturn kgfixCount;`,
    "a next() that a loop tests is taken to read every group (B-278)",
  ],
  [
    "ORDERBY in an encoded query",
    `${KGFIX_AGG}kgfixAgg.addEncodedQuery('active=true^ORDERBYx_kg_state');\n${KGFIX_TOTAL}`,
    "the documentation names orderBy() and orderByDesc() only: whether ORDERBY groups is not known",
  ],
  ["ORDERBY in A4S.count's query", "return A4S.count('x_kg_item', 'active=true^ORDERBYx_kg_state');", "as an encoded query's ORDERBY"],
  [
    "syntax the parser refuses",
    `for each (var kgfixN in [1]) {}\n${KGFIX_AGG}kgfixAgg.orderBy('x_kg_state');\n${KGFIX_TOTAL}`,
    "the text scan has no CORR rule",
    { write: true, force: true },
  ],
];

for (const [name, script, why, over = {}] of ORDERED_TOTAL_GAPS) {
  test(`known gap of CORR-AGG-IMPLICIT-GROUP (not detected): ${name}`, () => {
    const verdict = judgeScript(script, { flags: flags({ ...over, reason: "approved write" }), context: { protected: false }, all: true });
    assert.ok(!verdict.findings.some((f) => f.rule === "CORR-AGG-IMPLICIT-GROUP"), why);
    assert.ok(verdict.decision === "pass" || verdict.decision === "warn", `${why}: expected the gap to pass, got ${verdict.decision}`);
  });
}

test("the same count ordered on the record itself blocks, normal or protected (B-031)", () => {
  for (const isProtected of [false, true]) {
    const verdict = judgeScript(`${KGFIX_AGG}kgfixAgg.orderBy('x_kg_state');\n${KGFIX_TOTAL}`, { flags: flags({}), context: { protected: isProtected } });
    assert.equal(verdict.decision, "block");
    assert.deepEqual(
      verdict.findings.map((f) => [f.rule, f.action, f.resolve, f.line]),
      [["CORR-AGG-IMPLICIT-GROUP", "block", "fix", 3]],
    );
  }
});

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
  // FIX-285: a record given to a function as its receiver (also through a platform global the script gives it,
  // or an undeclared variable), and a scope member by its bare name inside `with`, are refused in a frame too,
  // on both paths.
  ...[
    [
      "a record of a table the parameters name run by a function through .call",
      "var gr = new GlideRecord(A4S.params.kgfixTable);\ngr.get(kgfixId);\nkgfixRun.call(gr);",
    ],
    ["a record of a table the parameters name bound to a function", "var gr = new GlideRecord(A4S.params.kgfixTable);\ngr.get(kgfixId);\nkgfixRun.bind(gr)();"],
    [
      "a record of a table the parameters name run by a function through Reflect.apply",
      "var gr = new GlideRecord(A4S.params.kgfixTable);\ngr.get(kgfixId);\nReflect.apply(kgfixRun, gr, []);",
    ],
    [
      "a record of a table the parameters name as an array method's thisArg",
      "var gr = new GlideRecord(A4S.params.kgfixTable);\ngr.get(kgfixId);\n[0].forEach(kgfixRun, gr);",
    ],
    [
      "a record of a table the parameters name read back from an array and run by a function",
      "var gr = new GlideRecord(A4S.params.kgfixTable);\ngr.get(kgfixId);\nkgfixRun.call([gr][0]);",
    ],
    [
      "a record of a table the parameters name handed to the script's own function, which runs another on it",
      "function kgfixPass(r) {\n  kgfixRun.call(r);\n}\nvar gr = new GlideRecord(A4S.params.kgfixTable);\ngr.get(kgfixId);\nkgfixPass(gr);",
    ],
    [
      "a record of a table the parameters name written through the global object as a platform global and run by a function",
      "var gr = new GlideRecord(A4S.params.kgfixTable);\ngr.get(kgfixId);\nthis.gs = gr;\nkgfixRun.call(gs);",
    ],
    [
      "a record of a table the parameters name handed on beside an undeclared list variable run by a function",
      "var gr = new GlideRecord(A4S.params.kgfixTable);\ngr.get(kgfixId);\nkgfixRows = [];\nkgfixLib.keep(gr);\nkgfixRun.call(kgfixRows);",
    ],
    // Review round 1: a list holding the record, an array method's own call, Reflect's apply taken by destructuring, a getter.
    [
      "a record of a table the parameters name in a list given to a function as its receiver",
      "var gr = new GlideRecord(A4S.params.kgfixTable);\ngr.get(kgfixId);\nvar kgfixRows = [];\nkgfixRows.push(gr);\nkgfixRun.call(kgfixRows);",
    ],
    [
      "a record of a table the parameters name as the thisArg of an array method run by its own call",
      "var gr = new GlideRecord(A4S.params.kgfixTable);\ngr.get(kgfixId);\nArray.prototype.forEach.call([0], kgfixRun, gr);",
    ],
    [
      "a record of a table the parameters name run by Reflect's apply taken by destructuring",
      "var gr = new GlideRecord(A4S.params.kgfixTable);\ngr.get(kgfixId);\nvar { apply: kgfixA } = Reflect;\nkgfixA(kgfixRun, gr, []);",
    ],
    [
      "a record of a table the parameters name as the receiver of a getter defined on it",
      "var gr = new GlideRecord(A4S.params.kgfixTable);\ngr.get(kgfixId);\nObject.defineProperty(gr, 'kgfixx', { get: kgfixRun });\nreturn String(gr.kgfixx);",
    ],
    [
      "a scope member by its bare name inside with on arguments",
      "function kgfixRead() {\n  with (arguments) {\n    return caller;\n  }\n}\nreturn kgfixRead();",
    ],
    [
      "a scope member by its bare name inside with on a value from code the analyzer does not see",
      "var kgfixO = kgfixLib.thing();\nwith (kgfixO) {\n  return String(caller);\n}",
    ],
    // Review round 3: a record code the analyzer does not see may write (one predicate, record-escapes.ts).
    [
      "a record of a table the parameters name given a function stored under then, resolved by a promise",
      "var gr = new GlideRecord(A4S.params.kgfixTable);\ngr.get(kgfixId);\ngr.then = kgfixRun;\nPromise.resolve(gr);",
    ],
    [
      "a record of a table the parameters name whose own member its class does not list is run by its own call",
      "var gr = new GlideRecord(A4S.params.kgfixTable);\ngr.get(kgfixId);\ngr.kgfixNope.call(gr);",
    ],
    [
      "a never-list record handed to code the analyzer does not see",
      "var gr = new GlideRecord('sys_audit');\ngr.addQuery('tablename', kgfixTable);\nkgfixLib.keep(gr);",
    ],
  ].flatMap(([name, script]) => [
    [name, script],
    [`${name}, in a script only the text scan judges`, `${RHINO_LINE}${script}`],
  ]),
  // FIX-285 step 3, other code's list: refused in a frame too, on both paths.
  ...[
    [
      "a preference name pushed into a list of the script's own refilled from other code",
      "var p = new GlideRecord('sys_user_preference');\np.initialize();\np.name = 'x_kg.pref';\nvar own = [[]];\nown.length = 0;\nown.push(kgfixLib.list());\nown[0].push(p.name);\np.insert();",
    ],
  ].flatMap(([name, script]) => [
    [name, script],
    [`${name}, in a script only the text scan judges`, `${RHINO_LINE}${script}`],
  ]),
];

// FIX-152: what B-967 took on trust that no PDI has confirmed: the receiver a built-in gives an
// ECMAScript callable, a lower-case member of an untyped value used as a value, the platform's own
// conversion of its values.
FRAME_BLOCKED.push(
  ["ECMAScript's own callable given as a callback", "return ['1', '2'].map(Number).length;"],
  [
    "a lower-case member of a value the analyzer cannot type, read as a value",
    "function kgfixPick(v) {\n  return v.kgfix_field;\n}\nreturn kgfixPick({}) === undefined;",
  ],
  [
    "the platform's own conversion of a field read in a string",
    "var gr = new GlideRecord('x_kg_task');\ngr.setLimit(1);\ngr.query();\nreturn gr.next() ? 'state ' + gr.kgfix_state : '';",
  ],
);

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
  // FIX-156 review round 10's finding 3 (folded by OD-77 E17-Q1): a javascript: the script joins from its own literals,
  // in a list too, is EXEC-QUERY-SCRIPT's wherever it goes, so this pin builds it from a part read at run time.
  [
    "javascript: built at run time and given to a listed read that takes no query term",
    "var gr = new GlideRecord('x_kg_task');\ngr.setLimit(1);\ngr.query();\nvar name = ['java', A4S.params.kgfix_part].join('');\nreturn gr.next() ? gr.getDisplayValue(name) : null;",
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

// FIX-228: the analyzer reads at most 64 queries joined by ^NQ in one filter. Past them it kept the first 64
// and dropped the rest, so a full scan in the 65th passed beside the windows of the others. Now such a filter is
// one it cannot read: refused with medium confidence, whichever group has no lower bound.
const NQ_WINDOW = "sys_created_on>=2026-01-01";
const nqGroups = (count, group = NQ_WINDOW) => Array.from({ length: count }, (_, i) => `${group}^level=${i}`);
const nqRecord = (...queries) => `${KGFIX_LOGS}${queries.map((q) => `kgfixLogs.addEncodedQuery('${q}');`).join("\n")}${KGFIX_READ}`;
const NQ_FORMS = {
  "an encoded query": (query) => nqRecord(query),
  "A4S.count": (query) => `return A4S.count('syslog', '${query}');`,
  "GlideQuery.parse": (query) => `return GlideQuery.parse('syslog', '${query}').select('message').toArray(10);`,
};
const hugeFinding = (verdict) => verdict.findings.find((f) => f.rule === "PERF-HUGE-TABLE");
for (const [form, script] of Object.entries(NQ_FORMS)) {
  test(`a full scan past the 64th query of ^NQ is refused as one within them (FIX-228): ${form}`, () => {
    for (const [name, open] of [
      ["no lower bound", "level=2"],
      ["an upper bound alone", "sys_created_on<2026-01-01"],
      ["no condition", "ORDERBYlevel"],
    ]) {
      for (const query of [
        [...nqGroups(63), open],
        [...nqGroups(64), open],
        [open, ...nqGroups(64)],
        [...nqGroups(199), open],
      ]) {
        const text = script(query.join("^NQ"));
        for (const over of [{}, { write: true, reason: "approved write" }, { force: true }]) {
          const verdict = judgeHuge("walk", text, over);
          assert.deepEqual([verdict.decision, hugeActions(verdict)], ["block", ["block"]], `${name}, ${query.length} queries, ${JSON.stringify(over)}`);
        }
        const heavy = judgeHuge("walk", text, { allowHeavy: true });
        assert.deepEqual([heavy.decision, hugeActions(heavy)], ["warn", ["warn"]], `${name}, ${query.length} queries, --allow-heavy`);
        const kept = judgeHuge("walk", text, { allowHeavy: true, allowProtected: true, reason: "approved" }, { protected: true });
        assert.deepEqual([kept.decision, hugeActions(kept)], ["block", ["block"]], `${name}, ${query.length} queries, a protected profile`);
      }
    }
  });
  test(`64 queries of ^NQ that each have a window pass, and 65 are a filter the analyzer cannot read (FIX-228): ${form}`, () => {
    assert.ok(passesHuge("walk", script(nqGroups(64).join("^NQ"))), "64 windows");
    const finding = hugeFinding(judgeHuge("walk", script(nqGroups(65).join("^NQ"))));
    assert.deepEqual([finding?.action, finding?.confidence], ["block", "medium"]);
    assert.match(finding.message, /The analyzer cannot read the whole filter\. The filter joins more than 64 queries by \^NQ, the most the analyzer reads\.$/);
    assert.match(finding.fix, /Split the read into ones of at most 64 queries joined by \^NQ, each with its own condition\./);
    const within = hugeFinding(judgeHuge("walk", script([...nqGroups(63), "level=2"].join("^NQ"))));
    assert.notEqual(within?.confidence, "medium", "a filter within the bound is read");
    assert.doesNotMatch(`${within.message} ${within.fix}`, /\^NQ/);
  });
}

test("the bound of 64 counts the queries that several encoded queries make together, in any order (FIX-228)", () => {
  const eight = nqGroups(8).join("^NQ");
  const nine = nqGroups(9).join("^NQ");
  assert.ok(passesHuge("walk", nqRecord(eight, eight)), "8 × 8");
  for (const queries of [
    [nine, eight],
    [eight, nine],
    [nine, eight, "level=2"],
    ["level=2", nine, eight],
    // The later query alone is within the bound: the filter stays past it.
    [nine, eight, `${NQ_WINDOW}^NQlevel=2`],
  ]) {
    assert.equal(hugeFinding(judgeHuge("walk", nqRecord(...queries)))?.confidence, "medium", JSON.stringify(queries.map((q) => q.split("^NQ").length)));
  }
});

test("past 64 queries of ^NQ no text of the filter counts as its window, and a condition of every query does (FIX-228)", () => {
  const over = nqGroups(65).join("^NQ");
  const computed = `kgfixLogs.addEncodedQuery('${NQ_WINDOW}^level=' + A4S.params.kgfix_level);`;
  assert.ok(passesHuge("walk", `${KGFIX_LOGS}${computed}${KGFIX_READ}`), "a computed query whose text names a window");
  for (const calls of [`${computed}\nkgfixLogs.addEncodedQuery('${over}');`, `kgfixLogs.addEncodedQuery('${over}');\n${computed}`]) {
    assert.deepEqual(hugeActions(judgeHuge("walk", `${KGFIX_LOGS}${calls}${KGFIX_READ}`)), ["block"], calls.slice(0, 60));
  }
  const many = nqGroups(65, "source=kgfix").join("^NQ");
  for (const calls of [
    `kgfixLogs.addQuery('sys_created_on', '>=', gs.daysAgoStart(1));\nkgfixLogs.addEncodedQuery('${many}');`,
    `kgfixLogs.addEncodedQuery('${many}');\nkgfixLogs.addQuery('sys_created_on', '>=', gs.daysAgoStart(1));`,
  ]) {
    assert.ok(passesHuge("walk", `${KGFIX_LOGS}${calls}${KGFIX_READ}`), "as within the bound");
  }
});

// FIX-228: the other readers of the groups, the warnings of a hot table and of a read with no limit, saw the first 64 only.
test("PERF-HOT-TABLE-SCAN and PERF-UNBOUNDED-QUERY warn on a filter past 64 queries of ^NQ (FIX-228)", () => {
  const read = (table, count, last) => {
    const query = [...Array.from({ length: count - 1 }, (_, i) => `number=KGF${i}`), last].join("^NQ");
    return `var kgfixRows = new GlideRecord('${table}');\nkgfixRows.addEncodedQuery('${query}');\nkgfixRows.query();\nwhile (kgfixRows.next()) A4S.log(kgfixRows.getValue('number'));`;
  };
  const found = (script, rule) => judgeScript(script, { flags: flags({}), context: { protected: false } }).findings.filter((f) => f.rule === rule);
  // Each rule is asked of a table where it is judged alone.
  for (const [table, rule] of [
    ["task", "PERF-HOT-TABLE-SCAN"],
    ["sys_user", "PERF-UNBOUNDED-QUERY"],
  ]) {
    assert.deepEqual(found(read(table, 64, "number=KGFLAST"), rule), [], `${rule}: 64 selective queries`);
    for (const count of [64, 65]) {
      assert.deepEqual(
        found(read(table, count, "name=kgfix"), rule).map((f) => f.action),
        ["warn"],
        `${rule}: the last of ${count} has no selective condition`,
      );
    }
  }
  const [hot] = found(read("task", 65, "number=KGFLAST"), "PERF-HOT-TABLE-SCAN");
  assert.equal(hot?.confidence, "medium");
  assert.match(hot.message, /that the analyzer can read: the database may scan the table\. The filter joins more than 64 queries by \^NQ/);
  assert.match(hot.fix, /Split the read into ones of at most 64 queries/);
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
        // The undeclared write is a form of EXEC-UNMODELED's class too, stacked (FIX-152).
        assert.ok(rulesAt(verdict, "EXEC-UNMODELED") > 0, `${write}, ${JSON.stringify(over)}: EXEC-UNMODELED`);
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
      const allow = tierXOf(judge({}), NEVER_RULES);
      const verdict = judge({ write: true, force: true, allowHeavy: true, allow: [...new Set([...allow, "WRITE-UNRESOLVED-TABLE"])] });
      const held = verdict.findings.filter((f) => f.rule === "WRITE-UNRESOLVED-TABLE");
      assert.equal(verdict.decision, "block", text);
      assert.ok(held.length > 0, text);
      for (const f of held) assert.deepEqual([f.action, f.resolve, f.unlock], ["block", "none", undefined], text);
      // What works (review round 2, N-2): the record written where it is created, or handed by a plain call.
      if (text !== script) continue;
      for (const f of held) assert.match(f.fix, /write it where it is created, or hand it to the function by a plain call of its own name/, text);
      // FIX-273: a grant handed to code is one no literal key pins, which the never list refuses first.
      assert.ok(verdict.neverBlocked, text);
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
    // FIX-152, stacked: an undeclared alias's write is EXEC-UNMODELED wherever it stands, the proof notwithstanding, so
    // --write alone sends no write through it and the user's --allow EXEC-UNMODELED does; A4S itself and a declared
    // alias are no form of the class.
    const undeclared = name.startsWith("an undeclared alias");
    const insert = place("kgfixRec.initialize();\nkgfixRec.insert();\n");
    const written = judgeUndeclared(insert, { write: true });
    assert.equal(rulesAt(written, "EXEC-UNMODELED") > 0, undeclared, "EXEC-UNMODELED");
    assert.equal(written.decision, undeclared ? "block" : judgeUndeclared(throughA4S(insert), { write: true }).decision);
    // (--force lowers the ES level of a template, which one of the forms holds.)
    if (undeclared)
      assert.ok(["pass", "warn"].includes(judgeUndeclared(insert, { write: true, force: true, allow: ["EXEC-UNMODELED"] }).decision), "--allow EXEC-UNMODELED");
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
const judgeTaken = (script, over, isProtected = false) =>
  judgeApproved((given) => judgeScript(script, { flags: flags(given), context: { protected: isProtected }, target: ES2021 }), over);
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
// them stands for them, and those that fit are still judged. An alias's records where the script may
// have replaced the helper are marked as a taken helper's (FIX-197).
const kgfixTables = (n, first = "x_kg_t1") => {
  let tables = `'x_kg_t${n}'`;
  for (let i = n - 1; i >= 2; i--) tables = `A4S.params.kgfix_c${i} ? 'x_kg_t${i}' : ${tables}`;
  return `A4S.params.kgfix_c1 ? '${first}' : ${tables}`;
};
for (const [name, written, helper = "var kgfixTable = A4S.table;"] of [
  ["15 tables of a taken helper", `if (A4S.params.kgfix_pick) kgfixRec = kgfixTable(${kgfixTables(15)});`],
  ["15 tables after new of a taken helper", `if (A4S.params.kgfix_pick) kgfixRec = new kgfixTable(${kgfixTables(15)});`],
  [
    "two calls of 15 tables of a taken helper",
    `if (A4S.params.kgfix_pick) kgfixRec = kgfixTable(${kgfixTables(15)});\nif (A4S.params.kgfix_other) kgfixRec = kgfixTable(${kgfixTables(15).replaceAll("x_kg_t", "x_kg_u")});`,
  ],
  [
    "15 tables of a helper called on an alias the script may have replaced",
    `if (A4S.params.kgfix_pick) kgfixRec = kgfixApi.table(${kgfixTables(15)});`,
    "var kgfixApi = A4S;\nvar kgfixSelf = this;",
  ],
]) {
  test(`a record of a table the script names keeps its rules beside ${name}`, () => {
    const beside = (table, body) => `var kgfixRec = new GlideRecord('${table}');\n${helper}\n${written}\n${body}`;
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
// FIX-197: a taken helper's records, and an alias's where the script may have replaced the helper, stand
// beside the unknown value, which takes no place in a union: 16 of them fit, as 16 records of the direct
// form do, from one call, a choice of calls or tags, and through a copy. Past what a union holds, PERF reads
// each run's own argument and what `.bind` may have given. Each is refused as the direct form is, also
// with --force on a confirmed protected run.
const KGFIX_HELPER_FORMS = [
  ["taken", "var kgfixTable = A4S.table;\n", (tables) => `kgfixTable(${tables})`, (table) => `kgfixTable\`${table}\``],
  [
    "called on an alias the script may have replaced",
    "var kgfixApi = A4S;\nvar kgfixSelf = this;\n",
    (tables) => `kgfixApi.table(${tables})`,
    (table) => `kgfixApi.table\`${table}\``,
  ],
];
const kgfixChoiceOf = (n, make) => {
  let choice = make("syslog");
  for (let i = n - 1; i >= 1; i--) choice = `A4S.params.kgfix_c${i} ? ${make(`x_kg_t${i}`)} : ${choice}`;
  return choice;
};
const refusedAsDirect = (...scripts) => {
  for (const over of [{}, { force: true }]) {
    const confirmed = { allowProtected: true, reason: "approved", ...over };
    for (const script of scripts) {
      const verdict = judgeTaken(script, confirmed, true);
      assert.deepEqual([refused(verdict), rulesAt(verdict, "PERF-HUGE-TABLE")], [true, 1], `${JSON.stringify(over)}\n${script}`);
    }
  }
};
for (const [name, before, call, tag] of KGFIX_HELPER_FORMS) {
  for (const n of [15, 16, 17]) {
    test(`a full scan of syslog named last of ${n} tables in a choice of the helper ${name} is refused as the direct form's, also with --force`, () => {
      const tables = kgfixTables(n).replace(`'x_kg_t${n}'`, "'syslog'");
      refusedAsDirect(`${before}var kgfixLogs = ${call(tables)};\n${KGFIX_SCAN}`, `var kgfixLogs = A4S.table(${tables});\n${KGFIX_SCAN}`);
    });
  }
  for (const n of [15, 16, 17]) {
    test(`a full scan of syslog made by the last of ${n} calls or tags of the helper ${name} in a choice is refused as the direct form's`, () => {
      for (const make of [(table) => call(`'${table}'`), tag]) {
        const direct = kgfixChoiceOf(n, (table) => `A4S.table('${table}')`);
        refusedAsDirect(`${before}var kgfixLogs = ${kgfixChoiceOf(n, make)};\n${KGFIX_SCAN}`, `var kgfixLogs = ${direct};\n${KGFIX_SCAN}`);
      }
    });
  }
  test(`a record of 16 tables the helper ${name} makes, copied into the variable that scans syslog, is refused as the direct form's`, () => {
    const tables = kgfixTables(16).replace("'x_kg_t16'", "'syslog'");
    const copied = (made) => `var kgfixMade = ${made};\nvar kgfixLogs = kgfixMade;\n${KGFIX_SCAN}`;
    refusedAsDirect(`${before}${copied(call(tables))}`, copied(`A4S.table(${tables})`));
  });
}
test("a huge table .bind may have given the helper beside more tables than a union holds is refused", () => {
  const bound = kgfixTables(10).replace("'x_kg_t10'", "'syslog'");
  const own = kgfixTables(10).replaceAll("x_kg_t", "x_kg_u");
  refusedAsDirect(`var kgfixTable = A4S.params.kgfix_pick ? A4S.table.bind(null, ${bound}) : A4S.table;\nvar kgfixLogs = kgfixTable(${own});\n${KGFIX_SCAN}`);
});
// An alias's records where the script may have replaced the helper are in doubt, not taken: past a union's
// bound, and past the bound on the tables a parameter is followed to, a taken form's records go before
// them, so the alias's record keeps its table's rules wherever it stands (FIX-197, review round 1).
const KGFIX_DOUBTED = "var kgfixSelf = this;\nvar kgfixApi = A4S;\nvar kgfixTake = A4S.table;\n";
const kgfixPick = (items) => items.reduceRight((rest, item, i) => `A4S.params.kgfix_k == ${i} ? ${item} : ${rest}`);
const KGFIX_INSERT = "kgfixLogs.initialize();\nkgfixLogs.setValue('name', A4S.params.kgfix_name);\nkgfixLogs.insert();\nreturn 1;";
const KGFIX_WRITES = [
  ["sys_user_has_role", "WRITE-SECURITY-TABLE"],
  ["sys_script_include", "WRITE-CODE"],
];
const writeRefused = (script, rule) => {
  for (const allow of [[], ["WRITE-UNRESOLVED-TABLE"]]) {
    const verdict = judgeTaken(script, { write: true, allow, reason: "approved write" });
    assert.deepEqual([verdict.decision, rulesAt(verdict, rule) > 0], ["block", true], `${allow.join()}\n${script}`);
  }
};
for (const taken of [15, 16]) {
  for (const at of ["last", "first"]) {
    test(`the record of an alias the script may have replaced, ${at} in a choice beside ${taken} calls of a taken helper, keeps its table's rules`, () => {
      const made = (table) => {
        const takes = Array.from({ length: taken }, (_, i) => `kgfixTake('x_kg_t${i}')`);
        const alias = `kgfixApi.table('${table}')`;
        return kgfixPick(at === "last" ? [...takes, alias] : [alias, ...takes]);
      };
      refusedAsDirect(`${KGFIX_DOUBTED}var kgfixLogs = ${made("syslog")};\n${KGFIX_SCAN}`);
      for (const [table, rule] of KGFIX_WRITES) writeRefused(`${KGFIX_DOUBTED}var kgfixLogs = ${made(table)};\n${KGFIX_INSERT}`, rule);
    });
  }
}
for (const calls of [5, 6]) {
  for (const at of ["last", "first"]) {
    test(`the record of an alias the script may have replaced, handed to a function ${at} beside ${calls} calls of a taken helper on 15 tables each, keeps its table's rule`, () => {
      for (const [table, rule] of KGFIX_WRITES) {
        const takes = Array.from({ length: calls }, (_, c) => `kgfixPut(kgfixTake(${kgfixTables(15).replaceAll("x_kg_t", `x_kg_c${c}_t`)}));`);
        const alias = `kgfixPut(kgfixApi.table('${table}'));`;
        const handed = (at === "last" ? [...takes, alias] : [alias, ...takes]).join("\n");
        writeRefused(`${KGFIX_DOUBTED}function kgfixPut(r) {\n  r.initialize();\n  r.insert();\n}\n${handed}\nreturn 1;`, rule);
      }
    });
  }
}
// A tag's records where the script may have replaced what a tag runs (FIX-108) are in doubt beside the
// unknown value, as an alias's are: 16 of them fit. Past 16 the unknown value keeps the last one's table for
// the rules of reads (FIX-242), and the query is judged on the tables of all of them.
for (const [name, before, make] of [
  ["A4S.table", "", (table) => `A4S.table\`${table}\``],
  ["an alias of A4S", "var kgfixApi = A4S;\n", (table) => `kgfixApi.table\`${table}\``],
]) {
  const scan = (n, last = "syslog") =>
    `var kgfixHooks = {};\nkgfixHooks[A4S.params.kgfix_name] = function () {};\n${before}var kgfixLogs = ${kgfixPick(
      Array.from({ length: n }, (_, i) => make(i === n - 1 ? last : `x_kg_t${i}`)),
    )};\n${KGFIX_SCAN}`;
  for (const n of [15, 16, 17, 65]) {
    test(`a full scan of syslog by the last of ${n} tags on ${name} in a choice, where the script may have replaced what a tag runs, is refused`, () => {
      refusedAsDirect(scan(n));
    });
  }
  test(`a full scan by 17 tags on ${name} in a choice, where the script may have replaced what a tag runs, is judged as unbounded`, () => {
    const verdict = judgeTaken(scan(17, "x_kg_t16"), { allowProtected: true, reason: "approved" }, true);
    assert.deepEqual([refused(verdict), rulesAt(verdict, "PERF-UNBOUNDED-QUERY") > 0], [true, true]);
  });
}
// A doubted tag's record and the same table's record from an alias not in doubt are one record, in one
// place: beside them a union holds as many of a taken helper's records as before the mark (FIX-197,
// review round 2).
const kgfixPairs = (table) => {
  const pairs = ["x_kg_p0", "x_kg_p1"].flatMap((name) => [`kgfixApi.table('${name}')`, `A4S.table\`${name}\``]);
  const takes = [...Array.from({ length: 12 }, (_, i) => `kgfixTake('x_kg_t${i}')`), `kgfixTake('${table}')`];
  return `var kgfixHooks = {};\nkgfixHooks[A4S.params.kgfix_name] = function () {};\nvar kgfixApi = A4S;\nvar kgfixTake = A4S.table;\nvar kgfixLogs = ${kgfixPick([...pairs, ...takes])};\n`;
};
test("a taken helper's table keeps its rules beside a doubted tag's record and the same table's from an alias not in doubt", () => {
  refusedAsDirect(`${kgfixPairs("syslog")}${KGFIX_SCAN}`);
  writeRefused(`${kgfixPairs("sys_user_has_role")}${KGFIX_INSERT}`, "WRITE-SECURITY-TABLE");
});
// Where the other values fill a union's bound, the records of a taken helper go and the unknown value takes a
// place again, so a long choice collapses where it did before the mark, and its first records come back
// beside the unknown value: the query is judged as unbounded, as before (FIX-197, review round 2).
test("a choice of 18 records of an alias not in doubt, one of them a taken helper's, is judged as unbounded", () => {
  const items = Array.from({ length: 18 }, (_, i) => (i === 2 ? `kgfixTake('x_kg_t${i}')` : `kgfixApi.table('x_kg_t${i}')`));
  const script = `var kgfixApi = A4S;\nvar kgfixTake = A4S.table;\nvar kgfixLogs = ${kgfixPick(items)};\n${KGFIX_SCAN}`;
  const verdict = judgeTaken(script, { allowProtected: true, reason: "approved" }, true);
  assert.deepEqual([refused(verdict), rulesAt(verdict, "PERF-UNBOUNDED-QUERY") > 0], [true, true]);
  assert.equal(rulesAt(judgeTaken(script, {}), "PERF-UNBOUNDED-QUERY") > 0, true);
});
// A record of a role table handed to a function of the script keeps its table's rule beside however many
// tables a taken helper's records handed in with it name: FIX-140's bound on the tables a parameter is
// followed to counts those apart, and they go first past it, as in a union; an alias's too where the
// script may have replaced the helper (FIX-197). The write is also on a table the run's parameters do
// not name: its WRITE-UNRESOLVED-TABLE is refused whatever the allow (FIX-159).
const KGFIX_SAVE = "function kgfixSave(r) {\n  r.initialize();\n  r.insert();\n}\nvar kgfixTable = A4S.table;\n";
for (const [helper, made, prefix = ""] of [
  ["a taken helper", (tables) => `kgfixTable(${tables})`],
  ["a helper called on an alias the script may have replaced", (tables) => `kgfixApi.table(${tables})`, "var kgfixApi = A4S;\nvar kgfixSelf = this;\n"],
]) {
  for (const calls of [5, 6]) {
    test(`a role record handed to a function beside ${calls} calls of ${helper} on 15 tables each keeps its table's rule`, () => {
      const handed = Array.from({ length: calls }, (_, call) => `kgfixSave(${made(kgfixTables(15).replaceAll("x_kg_t", `x_kg_c${call}_t`))});\n`);
      const script = `${KGFIX_SAVE}${prefix}kgfixSave(new GlideRecord('sys_user_has_role'));\n${handed.join("")}return 1;`;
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
      const allowX = approvalsOf(findings, (f) => tierOf(f.rule) === "X" && !NEVER_RULES.has(f.rule));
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
// checks could not read and the writes tied to the query by their values only, and FIX-253 the
// operators, operands, tables and tests FIX-120 left.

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
  // FIX-253: fields of types without a closed form, and a date.
  ["x_kg_item", "x_kg_note", "Note", "string", "", "40", "0", "0", "1", "0", "global"],
  ["x_kg_item", "x_kg_link", "Link", "url", "", "1024", "0", "0", "1", "0", "global"],
  ["x_kg_item", "x_kg_spent", "Spent", "glide_duration", "", "40", "0", "0", "1", "0", "global"],
  ["x_kg_item", "x_kg_due", "Due", "glide_date", "", "40", "0", "0", "1", "0", "global"],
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
  judgeApproved(
    (given) =>
      judgeScript(script, {
        flags: flags({ write: true, reason: "approved write", ...given }),
        context,
        all: true,
        knowledge: stale ? { ...negatedBulkKnowledge(), stale } : negatedBulkKnowledge(),
        ...(files ? { files } : {}),
      }),
    over,
  );

// FIX-242: a choice of more records than a variable keeps is judged by the tables it keeps: the record
// that stands for the rest says nothing against them. The tables are fictional, each with a field of its own.
test("the knowledge judges the tables of a choice of any length", () => {
  const names = Array.from({ length: 80 }, (_, i) => `x_kg_many_${i}`);
  const { tables, fields } = KB_MINI.datasets;
  const datasets = {
    ...KB_MINI.datasets,
    tables: [...tables, ...names.map((name) => [`t_${name}`, name, name, "", "global", "0"])],
    fields: [...fields, ...names.map((name) => [name, "x_kg_note", "Note", "string", "", "40", "0", "0", "1", "0", "global"])],
  };
  const home = tempDir("ai4snow-many-tables-");
  const meta = writeKnowledge("mini", "mini.service-now.com", plausible({ ...KB_MINI, datasets }), 1, home);
  const knowledge = { schema: openSchema("mini", home), build: meta.buildId };
  closeBeforeCleanup(() => knowledge.schema.close());
  const unknownFields = (count, make, field, write) => {
    const choice = names.slice(1, count).map((name, i) => `which == ${i} ? ${make(name)} : `);
    const script = `var which = A4S.params.which;\nvar g = ${choice.join("")}${make(names[0])};\ng.addQuery('${field}', '1');\ng.setLimit(1);\ng.query();\nif (g.next()) { A4S.out(g.getUniqueValue()); }`;
    return judgeScript(script, {
      flags: flags(write ? { write: true, reason: "approved write" } : {}),
      context: { protected: false },
      all: true,
      knowledge,
    }).findings.filter((f) => f.rule === "KB-UNKNOWN-FIELD");
  };
  for (const make of [(name) => `new GlideRecord('${name}')`, (name) => `A4S.table('${name}')`]) {
    for (const count of [16, 17, 64, 65, 80]) {
      const at = `${count} of ${make("x")}`;
      const refused = unknownFields(count, make, "u_no_such_field", true);
      assert.ok(refused.length > 0 && refused.every((f) => f.action === "block"), at);
      const warned = unknownFields(count, make, "u_no_such_field", false);
      assert.ok(warned.length > 0 && warned.every((f) => f.action === "warn"), at);
      assert.deepEqual(unknownFields(count, make, "x_kg_note", true), [], at);
    }
  }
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
  ["a field the script checks itself", kgOther("if (!kgfixRec.isValidField('x_kg_no')) return;\nkgfixRec.addQuery('x_kg_no', '!=', 'x');")],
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

test("FIX-044: a field the script checks only for logging still blocks the bulk write with --force", () => {
  const script = kgOther("if (kgfixRec.isValidField('x_kg_no')) gs.info('checked');\nkgfixRec.addQuery('x_kg_no', '!=', 'x');");
  const verdict = judgeNegated(script, { over: { allow: ["EXEC-DYNAMIC-MEMBER", "WRITE-UNFILTERED-BULK"], force: true } });
  assert.equal(verdict.decision, "block");
  assert.ok(verdict.findings.some((f) => f.rule === "KB-UNKNOWN-FIELD" && f.line === 4));
  assert.ok(verdict.findings.some((f) => f.rule === "WRITE-UNVERIFIED-FILTER" && f.action === "block"));
  assert.deepEqual(verdict.schemaAssertions, { x_kg_item: ["x_kg_no"] });
});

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

// FIX-253: what FIX-120 left. Each is refused on a bulk write's query, --force too, by the rule named.
const UNREAD = "KB-UNREAD-CONDITION";
const REFERENCE = "KB-REFERENCE-LITERAL";
const UNFILTERED = "WRITE-UNFILTERED-BULK";
/** The value of an encoded query's condition with `text` beside it, which `before` makes. */
const kgBeside = (before, text) =>
  `${before}\nvar kgfixRec = new GlideRecord('x_kg_item');\nkgfixRec.addEncodedQuery('x_kg_stage=1' + ${text});\nkgfixRec.deleteMultiple();`;
/** A bulk delete of the rows of a stage, which the script chooses once it has the rows of a negated query. */
const kgStageOf = (then) =>
  `var kgfixRows = new GlideRecord('x_kg_item');\nkgfixRows.addQuery('x_kg_owner', '!=', 'kgfix_name');\nkgfixRows.query();\n${then}\nvar kgfixRec = new GlideRecord('x_kg_item');\nkgfixRec.addQuery('x_kg_stage', kgfixStage);\n${KG_BULK}`;
/** A bulk delete of the rows the condition selects, with no other condition. */
const kgOnly = (condition) => `var kgfixRec = new GlideRecord('x_kg_item');\n${condition}\n${KG_BULK}`;
/** A bulk delete of the rows whose sys_ids the loop over the negated query's rows collects. */
const kgTested = (body, negated = "'x_kg_owner', '!=', 'kgfix_name'") =>
  `var kgfixRows = new GlideRecord('x_kg_item');\nkgfixRows.addQuery(${negated});\nkgfixRows.query();\nvar kgfixDrop = [];\n${body}\nvar kgfixRec = new GlideRecord('x_kg_item');\nkgfixRec.addQuery('sys_id', 'IN', kgfixDrop.join(','));\nkgfixRec.deleteMultiple();`;
/** The same with one sys_id in a variable. */
const kgTestedOne = (body) =>
  `var kgfixRows = new GlideRecord('x_kg_item');\nkgfixRows.addQuery('x_kg_owner', '!=', 'kgfix_name');\nkgfixRows.query();\nvar kgfixId = '';\n${body}\nvar kgfixRec = new GlideRecord('x_kg_item');\nkgfixRec.addQuery('sys_id', kgfixId);\nkgfixRec.deleteMultiple();`;
/** A query on a stage and `write`, which a test on the negated query's rows decides. */
const kgWhere = (made, write) =>
  `var kgfixRows = new GlideRecord('x_kg_item');\nkgfixRows.addQuery('x_kg_owner', '!=', 'kgfix_name');\nkgfixRows.query();\nvar kgfixRec = new ${made}('x_kg_item');\nkgfixRec.addQuery('x_kg_stage', A4S.params.kgfixStage);\n${write}`;
const IS_ROW = "kgfixRows.getUniqueValue() === A4S.params.kgfixId";
const PUSH = "kgfixDrop.push(A4S.params.kgfixId);";
const kgView = (condition) => `var kgfixRec = new GlideRecord('u_incident_view');\nkgfixRec.${condition};\nkgfixRec.deleteMultiple();`;
const NEGATED_BULK_LEFT = [
  // Step 1: an unknown operand joined in a value's place.
  [
    "a negated alternative inside the value joined to an encoded query",
    "var kgfixRecord = new GlideRecord('x_kg_item');\nkgfixRecord.addEncodedQuery('x_kg_stage=' + A4S.params.kgfixStage);\nkgfixRecord.deleteMultiple();",
    UNREAD,
  ],
  ["an unknown value joined after a condition that narrows", kgOther("kgfixRec.addEncodedQuery('x_kg_stage=1^x_kg_note=' + A4S.params.kgfixNote);"), UNREAD],
  ["an unknown value joined in a list of values", kgOther("kgfixRec.addEncodedQuery('x_kg_stageIN1,' + A4S.params.kgfixStage);"), UNREAD],
  ["an unknown value joined to a GlideQuery.parse", `GlideQuery.parse('x_kg_item', 'x_kg_stage=' + A4S.params.kgfixStage).deleteMultiple();`, UNREAD],
  // Step 2: text that may spell a negated condition, beside a part that is not read.
  [
    "an operator in two pieces a function joins",
    kgBeside("function f(x) {\n  return x + '=kgfix_name';\n}\nvar kgfixText = f('^x_kg_owner!');", "kgfixText"),
    UNREAD,
  ],
  ["an operator in two pieces a list joins", kgBeside("var kgfixText = ['^x_kg_owner!', 'kgfix_name'].join(A4S.params.kgfixSep || '=');", "kgfixText"), UNREAD],
  [
    "a word operator in two pieces",
    kgBeside("function f(x) {\n  return '^x_kg_ownerNOT' + x;\n}\nvar kgfixText = f(' INkgfix_a,kgfix_b');", "kgfixText"),
    UNREAD,
  ],
  ["an operator put in by replace", kgBeside("var kgfixText = '^x_kg_owner#=kgfix_name'.replace('#', '!');", "kgfixText"), UNREAD],
  ["text caught from a throw", kgBeside("var kgfixText;\ntry {\n  throw '^x_kg_owner!=kgfix_name';\n} catch (e) {\n  kgfixText = e;\n}", "kgfixText"), UNREAD],
  [
    "the message of an error caught",
    kgBeside("var kgfixText;\ntry {\n  throw new Error('^x_kg_owner!=kgfix_name');\n} catch (e) {\n  kgfixText = e.message;\n}", "kgfixText"),
    UNREAD,
  ],
  [
    "text a called function throws",
    kgBeside("function f() {\n  throw '^x_kg_owner!=kgfix_name';\n}\nvar kgfixText;\ntry {\n  f();\n} catch (e) {\n  kgfixText = e;\n}", "kgfixText"),
    UNREAD,
  ],
  ["a member of this, set and read back", kgBeside("this.kgfixText = '^x_kg_owner!=kgfix_name';", "this.kgfixText"), UNREAD],
  [
    "a variable read as a member of the global object",
    kgBeside("var kgfixText = '^x_kg_owner!=kgfix_name';\nfunction f() {\n  return this.kgfixText;\n}", "f()"),
    UNREAD,
  ],
  // A negated condition in text that goes on through an operator: to a function the analyzer does not read, or under a key.
  ...[
    ["a key an object made by a helper is written under", "var o = kgfixMake();\no['kgfix!=1'] = 1;"],
    ["text a conditional chooses, handed to a helper", "kgfixUse(A4S.params.kgfixMore ? 'kgfix!=1' : '');"],
    ["text that stands in for a missing value, handed to a helper", "kgfixUse(A4S.params.kgfixMore || 'kgfix!=1');"],
    ["the last value of a comma, handed to a helper", "kgfixUse((gs.info('kgfix'), 'kgfix!=1'));"],
    ["text taken from a variable by an arithmetic assignment", "var kgfixLeft = 'kgfix';\nkgfixLeft -= 'kgfix!=1';"],
  ].map(([name, body]) => [
    `${name}, beside a date joined to an encoded query`,
    kgOther(`${body}\nkgfixRec.addEncodedQuery('x_kg_due>' + gs.yesterday());`),
    UNREAD,
  ]),
  ["a member of the global object under a joined name", kgBeside("var kgfixText = '^x_kg_owner!=kgfix_name';", "this['kgfix' + 'Text']"), UNREAD],
  // Step 3: tests on the query's rows that decide what the write takes.
  ["rows chosen by a test on the query's rows, not by a value read from them", kgTested(`while (kgfixRows.next()) if (${IS_ROW}) ${PUSH}`), REFERENCE, []],
  ["by a test of `&&`", kgTested(`while (kgfixRows.next()) ${IS_ROW} && ${PUSH}`), REFERENCE, []],
  ["by a test of `?:`", kgTested(`while (kgfixRows.next()) kgfixDrop.push(${IS_ROW} ? A4S.params.kgfixId : 'x');`), REFERENCE, []],
  ["by a continue", kgTested(`while (kgfixRows.next()) {\n  if (kgfixRows.getUniqueValue() !== A4S.params.kgfixId) continue;\n  ${PUSH}\n}`), REFERENCE, []],
  ["by a break", kgTested(`while (kgfixRows.next()) {\n  if (kgfixRows.x_kg_stage == 1) break;\n  ${PUSH}\n}`), REFERENCE, []],
  [
    "by a switch",
    kgTested(`while (kgfixRows.next()) {\n  switch (kgfixRows.getUniqueValue()) {\n    case A4S.params.kgfixId:\n      ${PUSH}\n  }\n}`),
    REFERENCE,
    [],
  ],
  ["by a test kept in a variable", kgTested(`while (kgfixRows.next()) {\n  var hit = ${IS_ROW};\n  if (hit) ${PUSH}\n}`), REFERENCE, []],
  ["by a test in a function", kgTested(`function hit() {\n  return ${IS_ROW};\n}\nwhile (kgfixRows.next()) if (hit()) ${PUSH}`), REFERENCE, []],
  ["by a function the test calls", kgTested(`function add() {\n  ${PUSH}\n}\nwhile (kgfixRows.next()) if (${IS_ROW}) add();`), REFERENCE, []],
  ["by a loop over the rows alone", kgTested(`while (kgfixRows.next()) ${PUSH}`), REFERENCE, []],
  ["a value the test sets", kgTestedOne(`while (kgfixRows.next()) if (${IS_ROW}) kgfixId = A4S.params.kgfixId;`), REFERENCE, []],
  ["a value set where the query has a row", kgTestedOne("if (kgfixRows.next()) kgfixId = A4S.params.kgfixId;"), REFERENCE, []],
  ["a value set by the number of rows", kgTestedOne("if (kgfixRows.getRowCount() > 0) kgfixId = A4S.params.kgfixId;"), REFERENCE, []],
  [
    "a write the script leaves out where the query has no row",
    "var kgfixRows = new GlideRecord('x_kg_item');\nkgfixRows.addQuery('x_kg_owner', '!=', 'kgfix_name');\nkgfixRows.query();\nif (!kgfixRows.next()) return;\nvar kgfixRec = new GlideRecord('x_kg_item');\nkgfixRec.addQuery('sys_id', A4S.params.kgfixId);\nkgfixRec.deleteMultiple();",
    REFERENCE,
    [],
  ],
  // Known values too: the test chooses between them.
  ["one of two known values the test sets", kgStageOf("var kgfixStage = '2';\nif (kgfixRows.next()) kgfixStage = '1';"), REFERENCE, []],
  ["one of two known values of `?:`", kgStageOf("var kgfixStage = kgfixRows.next() ? '1' : '2';"), REFERENCE, []],
  ["a known value set only where the query has a row", kgStageOf("var kgfixStage;\nif (kgfixRows.next()) kgfixStage = '1';"), REFERENCE, []],
  [
    "one of two known values a function returns",
    kgStageOf("function pick() {\n  if (kgfixRows.next()) return '1';\n  return '2';\n}\nvar kgfixStage = pick();"),
    REFERENCE,
    [],
  ],
  [
    "one of two known values a function returns from a loop",
    kgStageOf("function pick() {\n  while (kgfixRows.next()) return '1';\n  return '2';\n}\nvar kgfixStage = pick();"),
    REFERENCE,
    [],
  ],
  [
    "one of two known values set in a property",
    kgStageOf("var picked = { stage: '2' };\nif (kgfixRows.next()) picked.stage = '1';\nvar kgfixStage = picked.stage;"),
    REFERENCE,
    [],
  ],
  [
    "one of two known values given to a function",
    kgStageOf("function same(x) {\n  return x;\n}\nvar kgfixStage = same(kgfixRows.next() ? '1' : '2');"),
    REFERENCE,
    [],
  ],
  [
    "one of two known values given to the function that writes",
    `var kgfixRows = new GlideRecord('x_kg_item');\nkgfixRows.addQuery('x_kg_owner', '!=', 'kgfix_name');\nkgfixRows.query();\nfunction drop(kgfixStage) {\n  var kgfixRec = new GlideRecord('x_kg_item');\n  kgfixRec.addQuery('x_kg_stage', kgfixStage);\n  ${KG_BULK}\n}\ndrop(kgfixRows.next() ? '1' : '2');`,
    REFERENCE,
    [],
  ],
  // Step 4: the operators NOTON and NSAMEAS.
  ["NOTON with text that is no date", kgOther("kgfixRec.addQuery('x_kg_due', 'NOTON', 'someday');"), UNREAD],
  ["NOTON in an encoded query", kgOther("kgfixRec.addEncodedQuery('x_kg_stage=1^x_kg_dueNOTONsomeday');"), UNREAD],
  ["NOTON against a field that is no date", kgOther("kgfixRec.addQuery('x_kg_stage', 'NOTON', '1');"), UNREAD],
  ["NSAMEAS", kgOther("kgfixRec.addQuery('x_kg_owner', 'NSAMEAS', 'x_kg_stage');"), UNREAD],
  ["NSAMEAS in an encoded query", kgOther("kgfixRec.addEncodedQuery('x_kg_stage=1^x_kg_ownerNSAMEASsys_created_by');"), UNREAD],
  // Step 5: readable text against a field without a closed form narrows nothing.
  ["only text a string field does not hold", kgOnly("kgfixRec.addQuery('x_kg_note', '!=', 'kgfix_none');"), UNFILTERED, []],
  ["only text a URL does not hold", kgOnly("kgfixRec.addQuery('x_kg_link', 'NOT LIKE', 'kgfix_none');"), UNFILTERED, []],
  ["only a duration", kgOnly("kgfixRec.addQuery('x_kg_spent', '!=', '1970-01-01 00:00:05');"), UNFILTERED, []],
  ["only such text, in an encoded query", kgOnly("kgfixRec.addEncodedQuery('x_kg_note!=kgfix_a^x_kg_note!=kgfix_b');"), UNFILTERED, []],
  [
    "such text as an alternative of a condition that narrows",
    kgOnly("kgfixRec.addQuery('x_kg_stage', 1).addOrCondition('x_kg_note', '!=', 'kgfix_none');"),
    UNFILTERED,
    [],
  ],
  ["such text as an alternative in an encoded query", kgOnly("kgfixRec.addEncodedQuery('x_kg_stage=1^ORx_kg_note!=kgfix_none');"), UNFILTERED, []],
  ["such text in a new query of an encoded query", kgOnly("kgfixRec.addEncodedQuery('x_kg_stage=1^NQx_kg_note!=kgfix_none');"), UNFILTERED, []],
  ["only such text, in a GlideQuery", "new GlideQuery('x_kg_item').where('x_kg_note', '!=', 'kgfix_none').deleteMultiple();", UNFILTERED, []],
  [
    "only such text, in a GlideMultipleDelete",
    "var kgfixAll = new GlideMultipleDelete('x_kg_item');\nkgfixAll.addQuery('x_kg_note', '!=', 'kgfix_none');\nkgfixAll.execute();",
    UNFILTERED,
    [],
  ],
  // Step 6: a table whose fields the knowledge does not hold.
  ["a condition on a view", kgView("addQuery('inc_state', '!=', '7')"), UNREAD],
  ["an encoded condition on a view", kgView("addEncodedQuery('inc_stateNOT IN6,7')"), UNREAD],
  [
    "rows a view's query selects",
    "var kgfixRows = new GlideRecord('u_incident_view');\nkgfixRows.addQuery('inc_state', '!=', '7');\nkgfixRows.query();\nvar kgfixDrop = [];\nwhile (kgfixRows.next()) kgfixDrop.push(String(kgfixRows.inc_sys_id));\nvar kgfixRec = new GlideRecord('incident');\nkgfixRec.addQuery('sys_id', 'IN', kgfixDrop.join(','));\nkgfixRec.deleteMultiple();",
    UNREAD,
    [],
  ],
  [
    "a value a variable may hold before it is counted",
    kgOther("var i = A4S.params.kgfixStage;\nif (A4S.params.kgfixMore) i++;\nkgfixRec.addEncodedQuery('x_kg_stage=' + i);"),
    UNREAD,
  ],
  [
    "a value that may be chosen beside a known one",
    kgOther("var i = A4S.params.kgfixMore ? '1' : A4S.params.kgfixStage;\nkgfixRec.addEncodedQuery('x_kg_stage=' + i);"),
    UNREAD,
  ],
  [
    "a list a value that is not known is pushed on",
    kgOther("var l = [1];\nl.push(A4S.params.kgfixStage);\nkgfixRec.addEncodedQuery('x_kg_stageIN' + l.join(','));"),
    UNREAD,
  ],
  [
    "a list with an element that is not known",
    kgOther("var l = [1];\nl[0] = A4S.params.kgfixStage;\nkgfixRec.addEncodedQuery('x_kg_stageIN' + l.join(','));"),
    UNREAD,
  ],
  [
    "a loop's name joined to an encoded query",
    kgOther("var k;\nfor (k in A4S.params) gs.info('kgfix');\nkgfixRec.addEncodedQuery('x_kg_stage=' + k);"),
    UNREAD,
  ],
  [
    "a list handed to code that is not read",
    kgOther("var l = [1];\nA4S.params.kgfixCall(l);\nkgfixRec.addEncodedQuery('x_kg_stageIN' + l.join(','));"),
    UNREAD,
  ],
  [
    "a chain of alternatives of which the last narrows nothing",
    kgOnly("kgfixRec.addQuery('x_kg_stage', 1).addOrCondition('x_kg_stage', 2).addOrCondition('x_kg_note', '!=', 'kgfix_none');"),
    UNFILTERED,
    [],
  ],
  // Review of FIX-253: each way a test reaches the write, with no loop over the query's rows.
  ...[
    ["a break", "for (var i = 0; i < 2; i++) {\n  if (kgfixRows.getRowCount() > i) break;\n  kgfixStage = '2';\n}"],
    ["a continue", "for (var i = 0; i < 2; i++) {\n  if (kgfixRows.getRowCount() > i) continue;\n  kgfixStage = '2';\n}"],
    ["a throw", "try {\n  if (kgfixRows.next()) throw 1;\n  kgfixStage = '2';\n} catch (e) {}"],
    ["a return", "(function () {\n  if (kgfixRows.next()) return;\n  kgfixStage = '2';\n})();"],
    [
      "a break of an outer loop",
      "a: for (var i = 0; i < 2; i++) {\n  for (var j = 0; j < 2; j++) {\n    if (kgfixRows.getRowCount() > i) break a;\n  }\n  kgfixStage = '2';\n}",
    ],
    [
      "a continue of an outer loop",
      "a: for (var i = 0; i < 2; i++) {\n  for (var j = 0; j < 2; j++) {\n    if (kgfixRows.getRowCount() > i) continue a;\n  }\n  kgfixStage = '2';\n}",
    ],
    ["a break of a block", "a: {\n  if (kgfixRows.next()) break a;\n  kgfixStage = '2';\n}"],
    ["`?:`", "kgfixRows.next() ? (kgfixStage = '2') : 0;"],
    ["`&&`", "kgfixRows.next() && (kgfixStage = '2');"],
    ["`||`", "kgfixRows.next() || (kgfixStage = '2');"],
    ["a switch", "switch (kgfixRows.getRowCount()) {\n  case 1:\n    kgfixStage = '2';\n}"],
    ["a case of a switch", "switch (A4S.params.kgfixCount) {\n  case kgfixRows.getRowCount():\n    kgfixStage = '2';\n}"],
    ["do…while", "do {\n  kgfixStage += '2';\n} while (kgfixRows.next());"],
    ["a for", "for (; kgfixRows.next(); ) kgfixStage = '2';"],
    ["the update of a for", "for (; kgfixRows.next(); kgfixStage = '2') {}"],
    ["a count", "kgfixStage = 1;\nif (kgfixRows.next()) kgfixStage++;"],
    ["an addition", "kgfixStage = 1;\nif (kgfixRows.next()) kgfixStage += 1;"],
    ["a callback", "[1].forEach(function () {\n  if (kgfixRows.next()) kgfixStage = '2';\n});"],
    ["a callback's parameter", "[kgfixRows.next() ? '1' : '2'].forEach(function (x) {\n  kgfixStage = x;\n});"],
    ["a function in a variable", "var pick = function () {\n  return kgfixRows.next() ? '1' : '2';\n};\nkgfixStage = pick();"],
    ["a call of a function in a variable", "var pick = function () {\n  kgfixStage = '2';\n};\nif (kgfixRows.next()) pick();"],
    ["a list", "var kgfixList = [];\nif (kgfixRows.next()) kgfixList.push('1');\nkgfixStage = kgfixList.join(',');"],
    ["a test before a thousand others", `if (kgfixRows.next()) kgfixStage = '2';\n${"if (A4S.params.kgfixMore) kgfixStage = '2';\n".repeat(1000)}`],
  ].map(([name, then]) => [`a value a test sets by ${name}`, kgStageOf(`var kgfixStage = '1';\n${then}`), REFERENCE, []]),
  ...[
    ["a bulk delete under an if", `if (kgfixRows.next()) ${KG_BULK}`],
    ["a bulk delete after `&&`", `kgfixRows.next() && ${KG_BULK}`],
    ["a delete per row under an if", "kgfixRec.query();\nwhile (kgfixRec.next()) if (kgfixRows.next()) kgfixRec.deleteRecord();"],
    [
      "an update per row under an if",
      "kgfixRec.query();\nif (kgfixRows.next())\n  while (kgfixRec.next()) {\n    kgfixRec.x_kg_stage = 2;\n    kgfixRec.update();\n  }",
    ],
  ].map(([name, write]) => [name, kgWhere("GlideRecord", write), REFERENCE, []]),
  ["execute() under an if", kgWhere("GlideMultipleDelete", "if (kgfixRows.next()) kgfixRec.execute();"), REFERENCE, []],
  [
    "execute() of a record in a list, under an if",
    kgWhere("GlideMultipleDelete", "var held = [kgfixRec];\nif (kgfixRows.next()) held[A4S.params.kgfixAt].execute();"),
    REFERENCE,
    [],
  ],
  ["execute() after a return", kgWhere("GlideMultipleDelete", "if (!kgfixRows.next()) return;\nkgfixRec.execute();"), REFERENCE, []],
  // Joined values that may be any text.
  ...[
    ["a list joined by `+` that a value is pushed on", "var l = [1];\nl.push(A4S.params.kgfixStage);", "'x_kg_stageIN' + l"],
    ["a call that decodes text", "", "'x_kg_stage=' + decodeURIComponent(A4S.params.kgfixStage)"],
    ["a regular expression", "", "'x_kg_stage=' + /1^x_kg_owner!=kgfix_name/.source"],
    ["the mark of a value that holds no text, spelled by the script", "", "'x_kg_stage=' + A4S.params.kgfixStage + '\\uFFFE'"],
    ["a date's text in a format the script gives", "var d = new GlideDateTime();", "'x_kg_due>' + d.getByFormat(A4S.params.kgfixFormat)"],
    ["a variable a date is not all it holds", "var d = new GlideDateTime();\nd = A4S.params.kgfixDate;", "'x_kg_due>' + d"],
    [
      "a date whose getter the script sets",
      "var d = new GlideDateTime();\nd.getValue = function () {\n  return A4S.params.kgfixDate;\n};",
      "'x_kg_due>' + d.getValue()",
    ],
    [
      "a date whose conversion the script sets",
      "var d = new GlideDateTime();\nd.valueOf = function () {\n  return A4S.params.kgfixDate;\n};",
      "'x_kg_due>' + d",
    ],
    [
      "a date whose class has a conversion the script sets",
      "GlideDateTime.prototype.valueOf = function () {\n  return A4S.params.kgfixDate;\n};\nvar d = new GlideDateTime();",
      "'x_kg_due>' + d",
    ],
    [
      "a date whose part the script sets",
      "var d = new GlideDateTime();\nd.getDate = function () {\n  return A4S.params.kgfixDate;\n};",
      "'x_kg_due>' + d.getDate()",
    ],
    [
      "a date that gets a function under a name that is not known",
      "var d = new GlideDateTime();\nd[A4S.params.kgfixName] = function () {\n  return A4S.params.kgfixDate;\n};",
      "'x_kg_due>' + d",
    ],
    [
      "a part of a variable a date is not all it holds",
      "var d = new GlideDateTime();\nif (A4S.params.kgfixDate) d = A4S.params.kgfixDate;",
      "'x_kg_due>' + d.getDate()",
    ],
    ["a list a value or a number is pushed on", "var l = [1];\nl.push(A4S.params.kgfixStage || 5);", "'x_kg_stageIN' + l.join(',')"],
    ["a regular expression as a whole", "", "'x_kg_stage=' + /1^x_kg_owner!=kgfix_name/"],
    ["a number added to a value", "", "'x_kg_stage=' + (5 + A4S.params.kgfixStage)"],
    [
      "a sys_id set by a call under a name that is not known",
      "var o = new GlideRecord('x_kg_item');\no[A4S.params.kgfixCall]('sys_id', A4S.params.kgfixId);",
      "'sys_id=' + o.sys_id",
    ],
    ["a sys_id set as a field", "var o = new GlideRecord('x_kg_item');\no.sys_id = A4S.params.kgfixId;", "'sys_id=' + o.sys_id"],
    ["a sys_id set by setValue", "var o = new GlideRecord('x_kg_item');\no.setValue('sys_id', A4S.params.kgfixId);", "'sys_id=' + o.getValue('sys_id')"],
    [
      "a sys_id set by a setter in a variable",
      "var o = new GlideRecord('x_kg_item');\nvar f = o.setValue;\nf('sys_id', A4S.params.kgfixId);",
      "'sys_id=' + o.sys_id",
    ],
    [
      "a sys_id set under a name that is not known",
      "var o = new GlideRecord('x_kg_item');\no[A4S.params.kgfixField] = A4S.params.kgfixId;",
      "'sys_id=' + o.sys_id",
    ],
    ["a sys_id of an object that is no record", "var o = { sys_id: A4S.params.kgfixId };", "'sys_id=' + o.sys_id"],
  ].map(([name, before, text]) => [`${name}, joined to an encoded query`, kgOther(`${before}\nkgfixRec.addEncodedQuery(${text});`), UNREAD]),
];

for (const [name, script, rule, allow = ["WRITE-UNFILTERED-BULK"]] of NEGATED_BULK_LEFT) {
  test(`a condition FIX-120 left is refused on a bulk write (FIX-253): ${name}`, () => {
    for (const over of [{ allow }, { allow, force: true }]) {
      const verdict = judgeNegated(script, { over });
      const found = verdict.findings.filter((f) => f.rule === rule);
      assert.ok(found.length > 0, `${JSON.stringify(over)}: got ${verdict.findings.map((f) => `${f.rule}:${f.action}`).join(", ") || "nothing"}`);
      assert.deepEqual([found.every((f) => f.action === "block"), verdict.decision], [true, "block"], JSON.stringify(over));
    }
  });
}

test("the message on a value joined to an encoded query names the call that takes it as one value (FIX-253)", () => {
  const verdict = judgeNegated(kgOther("kgfixRec.addEncodedQuery('x_kg_stage=' + A4S.params.kgfixStage);"), { over: { allow: ["WRITE-UNFILTERED-BULK"] } });
  assert.match(verdict.findings.find((f) => f.rule === UNREAD).message, /addQuery\(/);
});

test("a bulk write only such text narrows is approved as one with no filter is (FIX-253)", () => {
  const script = kgOnly("kgfixRec.addQuery('x_kg_note', '!=', 'kgfix_none');");
  const [found, ...more] = judgeNegated(script).findings.filter((f) => f.rule === UNFILTERED);
  assert.deepEqual([found.action, found.resolve, found.unlock, more], ["block", "approve", "--allow WRITE-UNFILTERED-BULK:x_kg_item", []]);
  assert.notEqual(judgeNegated(script, { over: { allow: ["WRITE-UNFILTERED-BULK:x_kg_item"] } }).decision, "block");
});

// Each beside its neighbour: a filter that narrows, a read, a write of one row.
const kgRead = "kgfixRec.query();\nwhile (kgfixRec.next()) gs.info(kgfixRec.getUniqueValue());";
const kgOne = "kgfixRec.query();\nif (kgfixRec.next()) kgfixRec.deleteRecord();";
const kgOn = (condition, then) => `var kgfixRec = new GlideRecord('x_kg_item');\nkgfixRec.${condition};\n${then}`;
const NEGATED_BULK_KEPT = [
  ["a value given to addQuery", kgOther("kgfixRec.addQuery('x_kg_stage', A4S.params.kgfixStage);")],
  ["a number joined to an encoded query", kgOther("kgfixRec.addEncodedQuery('x_kg_stage=' + parseInt(A4S.params.kgfixStage, 10));")],
  ["a known value joined to an encoded query", kgOther("var stage = 1;\nkgfixRec.addEncodedQuery('x_kg_stage=' + stage);")],
  ["a list of known values joined to an encoded query", kgOther("kgfixRec.addEncodedQuery('x_kg_stageIN' + [1, 2].join(','));")],
  [
    "text thrown where the query takes a number",
    kgOther("if (!A4S.params.kgfixStage) throw 'kgfixStage != empty';\nkgfixRec.addEncodedQuery('x_kg_stage=' + parseInt(A4S.params.kgfixStage, 10));"),
  ],
  // A negated condition in text that goes no further than the place it stands in.
  ...[
    ["a key a value is read under", "var o = {};\ngs.info(o['kgfix!=1']);"],
    ["text a conditional chooses, compared", "if ((A4S.params.kgfixMore ? 'kgfix!=1' : '') === A4S.params.kgfixText) gs.info('kgfix');"],
    ["text that stands in for a missing value, compared", "if ((A4S.params.kgfixMore || 'kgfix!=1') === A4S.params.kgfixText) gs.info('kgfix');"],
    ["the last value of a comma, compared", "if ((gs.info('kgfix'), 'kgfix!=1') === A4S.params.kgfixText) gs.info('kgfix');"],
    ["a case of a switch", "switch (A4S.params.kgfixText) {\n  case 'kgfix!=1':\n    gs.info('kgfix');\n}"],
    ["the test of a conditional", "gs.info('kgfix!=1' ? 1 : 2);"],
  ].map(([name, body]) => [`${name}, beside a date joined to an encoded query`, kgOther(`${body}\nkgfixRec.addEncodedQuery('x_kg_due>' + gs.yesterday());`)]),
  ["a known value no test on the rows chooses", kgStageOf("var kgfixStage = '1';\nif (kgfixRows.next()) gs.info('kgfix');")],
  [
    "a value of a function that is also called under a test on the rows",
    kgStageOf("function same(x) {\n  return x;\n}\nif (kgfixRows.next()) gs.info(same('kgfix'));\nvar kgfixStage = same('1');"),
  ],
  [
    "a known value beside a property a test on the rows sets",
    kgStageOf("var picked = { stage: '1', seen: 'no' };\nif (kgfixRows.next()) picked.seen = 'yes';\nvar kgfixStage = picked.stage;"),
  ],
  ["rows chosen by a test on the rows of a query that narrows", kgTested(`while (kgfixRows.next()) if (${IS_ROW}) ${PUSH}`, "'x_kg_stage', 1")],
  ["rows chosen by a test on the rows of a negated query that narrows", kgTested(`while (kgfixRows.next()) if (${IS_ROW}) ${PUSH}`, "'x_kg_stage', '!=', '1'")],
  ["NOTON with a date", kgOther("kgfixRec.addQuery('x_kg_due', 'NOTON', '2026-01-01');")],
  ["SAMEAS", kgOther("kgfixRec.addQuery('x_kg_owner', 'SAMEAS', 'x_kg_stage');")],
  [
    "text a string field does not hold, beside a condition that narrows",
    kgOnly("kgfixRec.addQuery('x_kg_note', '!=', 'kgfix_none');\nkgfixRec.addQuery('x_kg_stage', 1);"),
  ],
  ["the same in an encoded query", kgOnly("kgfixRec.addEncodedQuery('x_kg_note!=kgfix_none^x_kg_stage=1');")],
  ["text a string field holds", kgOnly("kgfixRec.addQuery('x_kg_note', 'kgfix_none');")],
  ["a stored value of a choice", kgOnly("kgfixRec.addQuery('x_kg_stage', '!=', '1');")],
  ["an equal condition on a view", kgView("addQuery('inc_state', '7')")],
  ...[
    ["an unknown value joined", "addEncodedQuery('x_kg_stage=' + A4S.params.kgfixStage)"],
    ["NSAMEAS", "addQuery('x_kg_owner', 'NSAMEAS', 'x_kg_stage')"],
    ["NOTON with no date", "addQuery('x_kg_due', 'NOTON', 'someday')"],
    ["text a string field does not hold", "addQuery('x_kg_note', '!=', 'kgfix_none')"],
  ].flatMap(([name, condition]) => [
    [`${name}, on a read`, kgOn(condition, kgRead)],
    [`${name}, on a write of one row`, kgOn(condition, kgOne)],
  ]),
  [
    "a record created where a test on the query's rows holds",
    "var kgfixRows = new GlideRecord('x_kg_item');\nkgfixRows.addQuery('x_kg_owner', '!=', 'kgfix_name');\nkgfixRows.query();\nwhile (kgfixRows.next()) {\n  if (kgfixRows.x_kg_stage == 1) {\n    var kgfixNew = new GlideRecord('x_kg_other');\n    kgfixNew.initialize();\n    kgfixNew.x_kg_stage = 1;\n    kgfixNew.insert();\n  }\n}",
  ],
  [
    "a test on the query's rows that decides a log line only",
    `var kgfixRows = new GlideRecord('x_kg_item');\nkgfixRows.addQuery('x_kg_owner', '!=', 'kgfix_name');\nkgfixRows.query();\nwhile (kgfixRows.next()) if (${IS_ROW}) gs.info('kgfix');\n${kgOther("kgfixRec.addQuery('sys_id', A4S.params.kgfixId);")}`,
  ],
  ...[
    ["getValue()", "d.getValue()"],
    ["`+`", "d"],
    ["toString()", "d.toString()"],
    ["getDate()", "d.getDate()"],
    ["getLocalDate()", "d.getLocalDate()"],
    ["gs.yesterday()", "gs.yesterday()"],
  ].map(([name, text]) => [
    `a date joined to an encoded query by ${name}`,
    kgOther(`var d = new GlideDateTime();\nkgfixRec.addEncodedQuery('x_kg_due>' + ${text});`),
  ]),
  ["a list of known numbers pushed on, joined by `+`", kgOther("var l = [1];\nl.push(2);\nkgfixRec.addEncodedQuery('x_kg_stageIN' + l);")],
  [
    "a record created in a loop a test on the query's rows starts",
    "var kgfixRows = new GlideRecord('x_kg_item');\nkgfixRows.addQuery('x_kg_owner', '!=', 'kgfix_name');\nkgfixRows.query();\nvar kgfixNew = new GlideRecord('x_kg_other');\nkgfixNew.addQuery('x_kg_stage', 1);\nif (kgfixRows.next())\n  for (var i = 0; i < 3; i++) {\n    kgfixNew.initialize();\n    kgfixNew.x_kg_stage = 1;\n    kgfixNew.insert();\n  }",
  ],
  ["a counter joined to an encoded query", kgOther("var i = A4S.params.kgfixStage * 1;\ni++;\nkgfixRec.addEncodedQuery('x_kg_stage=' + i);")],
  [
    "a number taken from a count joined to an encoded query",
    kgOther("var i = A4S.params.kgfixStage * 1;\ni -= 2;\nkgfixRec.addEncodedQuery('x_kg_stage=' + i);"),
  ],
  ["a loop's counter joined to an encoded query", kgOther("for (var i = 0; i < 1; i++) gs.info('kgfix');\nkgfixRec.addEncodedQuery('x_kg_stage=' + i);")],
  ["added numbers joined to an encoded query", kgOther("var i = A4S.params.kgfixStage * 1;\nkgfixRec.addEncodedQuery('x_kg_stage=' + (i + 1));")],
  ["a chosen number joined to an encoded query", kgOther("var i = A4S.params.kgfixStage ? 1 : 2;\nkgfixRec.addEncodedQuery('x_kg_stage=' + i);")],
  ["a number with a fallback joined to an encoded query", kgOther("kgfixRec.addEncodedQuery('x_kg_stage=' + (parseInt(A4S.params.kgfixStage, 10) || 1));")],
  ["a list's length joined to an encoded query", kgOther("var l = [];\nl.push(1);\nkgfixRec.addEncodedQuery('x_kg_stage=' + l.length);")],
  [
    "a list of numbers in a variable joined to an encoded query",
    kgOther("var l = [1, A4S.params.kgfixStage * 1];\nkgfixRec.addEncodedQuery('x_kg_stageIN' + l.join(','));"),
  ],
  [
    "collected sys_ids joined to an encoded query",
    kgOther(
      "var l = [];\nvar kgfixRows = new GlideRecord('x_kg_item');\nkgfixRows.addQuery('x_kg_stage', 1);\nkgfixRows.query();\nwhile (kgfixRows.next()) l.push(kgfixRows.getUniqueValue());\nkgfixRec.addEncodedQuery('sys_idIN' + l.join(','));",
    ),
  ],
  [
    "conditions copied from a query of which one narrows",
    `var kgfixSource = new GlideRecord('x_kg_item');\nkgfixSource.addQuery('x_kg_note', '!=', 'kgfix_none');\n${kgOnly("kgfixRec.addEncodedQuery(kgfixSource.getEncodedQuery());\nkgfixRec.addQuery('x_kg_stage', 1);")}`,
  ],
  ["a chain of alternatives that each narrow", kgOnly("kgfixRec.addQuery('x_kg_stage', 1).addOrCondition('x_kg_stage', 2).addOrCondition('x_kg_stage', 3);")],
];

for (const [name, script] of NEGATED_BULK_KEPT) {
  test(`a condition that narrows, a read and a write of one row keep their verdict (FIX-253): ${name}`, () => {
    const blocked = judgeNegated(script).findings.filter((f) => f.action === "block");
    assert.deepEqual(
      blocked.map((f) => `${f.rule}: ${f.message}`),
      [],
    );
  });
}

test("a thousand tests on a query's rows and a thousand writes they decide are judged (FIX-253)", () => {
  const script = (n) => {
    const lines = [
      "var kgfixRows = new GlideRecord('x_kg_item');",
      "kgfixRows.addQuery('x_kg_owner', '!=', 'kgfix_name');",
      "kgfixRows.query();",
      "var kgfixDrop = [];",
      "while (kgfixRows.next()) {",
    ];
    for (let i = 0; i < n; i++) lines.push(`  if (kgfixRows.x_kg_stage == ${i}) kgfixDrop.push(A4S.params.kgfixId);`);
    lines.push("}");
    for (let i = 0; i < n; i++)
      lines.push(`var r${i} = new GlideRecord('x_kg_item');`, `r${i}.addQuery('sys_id', 'IN', kgfixDrop.join(','));`, `r${i}.deleteMultiple();`);
    return lines.join("\n");
  };
  const verdict = judgeNegated(script(1000));
  assert.ok(verdict.findings.some((f) => f.rule === REFERENCE && f.action === "block"));
});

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
  // FIX-198: the class without `new`, and under its name in an object.
  ...[
    "GlideMultipleDelete('x_kg_new')",
    "global.GlideMultipleDelete('x_kg_new')",
    "new this.GlideMultipleDelete('x_kg_new')",
    "new global['Glide' + 'MultipleDelete']('x_kg_new')",
  ].map((made) => [
    made,
    `if (!gs.tableExists('x_kg_new')) return;\nvar kgfixBulk = ${made};\nkgfixBulk.addQuery('x_kg_actve', false);\nkgfixBulk.execute();`,
    ["SIDE-OUTBOUND"],
  ]),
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
for (const [name, script, allow, unread = []] of [
  ["gr[m]() with a trailing isValid()", `${DYNAMIC_NEW}kgfixRec[kgfixRun]();\nreturn kgfixRec.isValid();`, ["EXEC-DYNAMIC-MEMBER"], ["CORR-UPDATE-UNLOADED"]],
  [
    "gr[m]() after gs.tableExists()",
    `if (!gs.tableExists('x_kg_new')) return;\n${DYNAMIC_NEW}kgfixRec[kgfixRun]();`,
    ["EXEC-DYNAMIC-MEMBER"],
    ["CORR-UPDATE-UNLOADED"],
  ],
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
    // A method the analyzer cannot name may be an update() of the record nothing loaded (FIX-252).
    assert.deepEqual(
      [forced.decision, [...forced.forced].sort(), forced.schemaAssertions],
      ["warn", [...unread, "KB-UNKNOWN-TABLE"], { x_kg_new: [] }],
      "--force",
    );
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
        const others = tierXOf(judgeTagged(script(secret)), new Set([rule]));
        const every = [...others, ...approvalsFor(judgeTagged(script(secret)).findings, rule)];
        assert.equal(judgeTagged(script(secret), { allow: others }).decision, "block");
        assert.notEqual(judgeTagged(script(secret), { allow: every }).decision, "block");
        // A protected profile refuses it, whatever is allowed.
        const prod = judgeScript(script(secret), {
          flags: flags({ allow: every, allowProtected: true, reason: "approved", ticket: "CHG1" }),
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
  // FIX-198: the objects GlideQuery writes that are not written in place, and the null conditions.
  ["a key of an object in a variable", "var kgfixValues = { Stage: 2 };\nnew GlideQuery('x_kg_item').where('x_kg_stage', 1).updateMultiple(kgfixValues);"],
  [
    "a key of an object given to Object.assign",
    "var kgfixValues = { Stage: 2 };\nnew GlideQuery('x_kg_item').where('x_kg_stage', 1).updateMultiple(Object.assign({}, kgfixValues));",
  ],
  [
    "a null condition on a record handed to a function",
    "function kgfixWipe(kgfixRec) {\n  kgfixRec.addNullQuery('Owner');\n  kgfixRec.deleteMultiple();\n}\nkgfixWipe(new GlideRecord('x_kg_item'));",
    ["WRITE-UNFILTERED-BULK"],
  ],
  [
    "a condition of GlideMultipleDelete called without new",
    "var kgfixBulk = GlideMultipleDelete('x_kg_item');\nkgfixBulk.addQuery('Owner', 'kgfix_name');\nkgfixBulk.execute();",
    ["SIDE-OUTBOUND"],
  ],
  [
    "a condition of a write of one row on a record handed to a function",
    "function kgfixDrop(kgfixRec) {\n  kgfixRec.addQuery('Owner', 'kgfix_name');\n  kgfixRec.query();\n  if (kgfixRec.next()) kgfixRec.deleteRecord();\n}\nkgfixDrop(new GlideRecord('x_kg_item'));",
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
  // FIX-198: query(…) with conditions on a record handed to a function, a condition that compares no
  // value, and a write of one row.
  ...[
    "kgfixRec.query('x_kg_actve', false)",
    "kgfixRec._query('x_kg_actve', false)",
    "kgfixRec.query('x_kg_actve=false')",
    "kgfixRec.query('x_kg_actve', '=', false)",
  ].map((query) => [
    `${query} on a record handed to a function`,
    `function kgfixWipe(kgfixRec) {\n  ${query};\n  while (kgfixRec.next()) kgfixRec.deleteRecord();\n}\nkgfixWipe(new GlideRecord('x_kg_item'));`,
  ]),
  ["a name of addNullQuery", `${KG_ITEM}kgfixRec.addNullQuery(A4S.params.kgfixField);\nkgfixRec.deleteMultiple();`, ["WRITE-UNFILTERED-BULK"]],
  ["a name of GlideQuery's whereNotNull", "new GlideQuery('x_kg_item').whereNotNull(A4S.params.kgfixField).deleteMultiple();", ["WRITE-UNFILTERED-BULK"]],
  [
    "a name on a write of one row",
    `${KG_ITEM}kgfixRec.addQuery(A4S.params.kgfixField, 'kgfix_name');\nkgfixRec.query();\nif (kgfixRec.next()) kgfixRec.deleteRecord();`,
  ],
  ["a name of get(field, value)", `${KG_ITEM}if (kgfixRec.get(A4S.params.kgfixField, 'kgfix_name')) kgfixRec.deleteRecord();`],
  [
    "the field of an encoded query on a write of one row",
    `${KG_ITEM}kgfixRec.addEncodedQuery(A4S.params.kgfixField + '=kgfix_name');\nkgfixRec.query();\nif (kgfixRec.next()) kgfixRec.deleteRecord();`,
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

test("a condition's field the KB rules cannot read keeps its verdict on a read", () => {
  for (const script of [
    `${KG_ITEM}kgfixRec.addQuery(A4S.params.kgfixField, 'kgfix_name');\nkgfixRec.setLimit(5);\nkgfixRec.query();\nreturn kgfixRec.getRowCount();`,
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
    const allowX = approvalsOf(findings, (f) => tierOf(f.rule) === "X" && !NEVER_RULES.has(f.rule));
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
    const allow = tierXOf(plain);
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
  const allow = approvalsOf(
    kgfixRun(script, { write: true }, false, extra).findings,
    (f) => f.action === "block" && f.rule !== rule && RULE_CATALOG.get(f.rule)?.tier === "X" && !NEVER_RULES.has(f.rule),
  );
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
  // The record is GlideRecord's: no helper FIX-141 distrusts refuses its setProperty. The API reference does not list
  // that method for the class, a form of EXEC-UNMODELED's class (FIX-152, B-026's draft), and the text names a listed
  // property, so the never list refuses the script through that rule's text test alone.
  const setter = kgfixRun(`var kgfixR = A4S.table('x_kg_table');\n${KGFIX_SETTER}return 1;`, { write: true });
  assert.ok(!setter.findings.some((f) => f.rule === "WRITE-UNRESOLVED-TABLE"), setter.findings.map((f) => f.rule).join(", "));
  assert.ok(
    setter.findings.filter((f) => f.action === "block").every((f) => f.rule === "EXEC-UNMODELED" || (f.never && /does not model/.test(f.message))),
    setter.findings.map((f) => `${f.rule}: ${f.message}`).join(" | "),
  );
  const insert = kgfixRun("var kgfixR = A4S.table('x_kg_item');\nkgfixR.initialize();\nkgfixR.insert();\nreturn 1;", { write: true });
  assert.ok(!insert.findings.some((f) => f.rule === "WRITE-UNRESOLVED-TABLE"), "a literal table of no rule resolves");
  const helper = kgfixRun("var kgfixR = new GlideRecord('sys_db_object');\nif (kgfixR.get('x_kg_id')) A4S.mustUpdate(kgfixR);\nreturn 1;", {
    write: true,
    force: true,
    allow: ["WRITE-SCHEMA:sys_db_object"],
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
  const allow = approvalsOf(
    both.findings,
    (f) => f.action === "block" && f.rule !== rule && RULE_CATALOG.get(f.rule)?.tier === "X" && !NEVER_RULES.has(f.rule),
  );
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
// FIX-227: where A4S is given to a name the script does not declare and the script calls code the
// analyzer does not see, a declared alias's limit vouches for nothing either, in every form the value
// model follows; every other verdict of the alias stays as it is with no hand-off.
const KGFIX_DECLARED = [
  ["var", "var kgfixApi = A4S;\n"],
  ["a second declaration", "var kgfixApi = A4S;\nvar kgfixApi = A4S;\n"],
  ["an assignment", "var kgfixApi;\nkgfixApi = A4S;\n"],
  ["a chain of aliases", "var kgfixFirst = A4S;\nvar kgfixApi = kgfixFirst;\n"],
  ["a declared alias of the undeclared name", "kgfixHeld = A4S;\nvar kgfixApi = kgfixHeld;\n"],
];
for (const [form, alias] of KGFIX_DECLARED) {
  test(`a limit on a declared alias's record makes no loop's reads few where A4S is given to an undeclared name and unseen code runs: ${form} (FIX-227)`, () => {
    const loop = (before, table = "kgfixApi.table('incident')") => kgfixLoopActions(kgfixRun(KGFIX_LOOP(`${before}var kgfixRec = ${table};`)));
    for (const unseen of ["x_kg_patch();\n", "new x_kg_Patch();\n", "this.x_kg_patch();\n"])
      assert.deepEqual(loop(`kgfixHeld = A4S;\n${unseen}${alias}`), ["warn"], unseen);
    assert.deepEqual(loop(`${alias}kgfixHeld = A4S;\nx_kg_patch();\n`, "kgfixApi.table`incident`"), ["warn"], "a tag");
    for (const before of ["", "kgfixHeld = A4S;\n", "function kgfixOwn() {}\nkgfixHeld = A4S;\nkgfixOwn();\n"])
      // An info, which these runs leave out; an alias of the name assigned twice is in doubt itself (FIX-201).
      assert.deepEqual(loop(`${before}${alias}`), before && alias.startsWith("kgfixHeld") ? ["warn"] : [], `no hand-off: ${before}`);
  });
}
test("a hand-off through an undeclared name leaves the other findings of a declared alias's record as they are (FIX-227)", () => {
  const findings = (handed, body) =>
    kgfixRun(`${handed ? "kgfixHeld = A4S;" : "kgfixHeld = 1;"}\nx_kg_patch();\nvar kgfixApi = A4S;\n${body}`, { write: true }).findings.map(
      (f) => `${f.rule}:${f.action}@${f.line}`,
    );
  for (const body of [
    "var kgfixRec = kgfixApi.table('syslog');\nkgfixRec.query();\nvar kgfixN = 0;\nwhile (kgfixRec.next()) {\n  kgfixN++;\n}\nreturn kgfixN;",
    "var kgfixOut = [];\nvar kgfixRec = kgfixApi.table('incident');\nkgfixRec.setLimit(5);\nkgfixRec.query();\nwhile (kgfixRec.next()) kgfixOut.push(kgfixRec.number);\nreturn kgfixOut;",
    "var kgfixRec = kgfixApi.table('incident');\nkgfixRec.initialize();\nkgfixRec.insert();\nreturn 1;",
  ])
    assert.deepEqual(findings(true, body), findings(false, body), body);
});
