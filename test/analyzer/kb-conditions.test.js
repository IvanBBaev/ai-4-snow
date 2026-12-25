// FIX-198: each condition and form the KB rules left is judged as its direct form, on kb-mini's
// knowledge and without it, in write mode with and without `--write`; the correct forms beside each
// keep passing; and the passes over names, records and objects stay linear.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSource, parseSource } from "../../build/analyzer/index.js";
import { conditions } from "../../build/analyzer/rules/conditions.js";
import { composeRules } from "../../build/analyzer/rules/records.js";
import { runs } from "../../build/analyzer/rules/runs.js";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { walk } from "../../build/analyzer/walk.js";
import { openSchema } from "../../build/knowledge/schema.js";
import { writeKnowledge } from "../../build/knowledge/store.js";
import { KB_FIXTURES, negativeCorpus } from "../support/analyzer-corpus.mjs";
import { plausible } from "../support/knowledge.mjs";
import { assertLinear } from "../support/timing.mjs";
import { closeBeforeCleanup, tempDir } from "../support/tmp.mjs";
import { judgeApproved } from "../support/approve.mjs";

let knowledge;
before(() => {
  const home = tempDir("ai4snow-kb-conditions-");
  const extracted = plausible(JSON.parse(readFileSync(new URL("extracted.json", KB_FIXTURES), "utf8")));
  const meta = writeKnowledge("mini", "mini.service-now.com", extracted, 1, home);
  knowledge = { schema: openSchema("mini", home), build: meta.buildId };
  closeBeforeCleanup(() => knowledge.schema.close());
});

/** The rules a user may allow for a form here: what is left to refuse it is a KB finding. */
const ALLOW = ["WRITE-UNFILTERED-BULK", "WRITE-UNVERIFIED-FILTER", "WRITE-UNRESOLVED-TABLE", "EXEC-DYNAMIC-MEMBER", "EXEC-UNMODELED", "SIDE-OUTBOUND"];
const judge = (script, { kb = true, stale, flags = {}, es } = {}) =>
  judgeApproved(
    (given) =>
      judgeScript(script, {
        flags: given,
        context: { protected: false },
        includeInfo: true,
        all: true,
        ...(es ? { target: { es, scope: "global" } } : {}),
        ...(kb ? { knowledge: { ...knowledge, ...(stale ? { stale } : {}) } } : {}),
      }),
    { write: true, reason: "r", allow: ALLOW, force: false, allowProtected: false, ...flags },
  );
/** The KB findings as `RULE:action`, sorted. */
const kb = (verdict) =>
  verdict.findings
    .filter((f) => f.rule.startsWith("KB-") && f.rule !== "KB-STALE")
    .map((f) => `${f.rule}:${f.action}`)
    .sort();
const blocks = (verdict) => verdict.findings.filter((f) => f.action === "block").map((f) => `${f.rule}: ${f.message}`);

const INC = "new GlideRecord('incident')";
const EACH = "while (gr.next()) gr.deleteRecord();";
const ROW = "gr.query();\nif (gr.next()) gr.deleteRecord();";
const handed = (body) => `function wipe(gr) {\n  ${body}\n}\nwipe(${INC});`;
const on = (body) => `var gr = ${INC};\n${body}`;
const UNREAD = ["KB-UNREAD-CONDITION:block"];
const FIELD = ["KB-UNKNOWN-FIELD:block"];
const TABLE = ["KB-UNKNOWN-TABLE:block"];

// ---------------------------------------------------------------------------------------
// Each form, and its direct neighbour, which main refused already.

/** [form, script, its KB findings, the direct form, that one's] */
const FORMS = [
  // Step 1.
  ...["query('actve', false)", "_query('actve', false)", "query('actve=false')", "query('actve', '=', false)"].map((call) => [
    `${call} on a handed record`,
    handed(`gr.${call};\n  ${EACH}`),
    UNREAD,
    handed(`gr.addQuery('actve', false);\n  gr.query();\n  ${EACH}`),
    UNREAD,
  ]),
  [
    "query() and deleteMultiple() on a handed record",
    handed("gr.query('actve', false);\n  gr.deleteMultiple();"),
    UNREAD,
    on(`gr.query('actve', false);\n${EACH}`),
    FIELD,
  ],
  [
    "query() on a record kept in an object",
    `var gr = ${INC};\nfunction run(o) {\n  o.gr.query('actve', false);\n}\nrun({ gr: gr });\ngr.deleteMultiple();`,
    UNREAD,
    on("gr.addQuery('actve', false);\ngr.deleteMultiple();"),
    FIELD,
  ],
  [
    "query() on a handed record, a write of one row",
    handed("gr.query('actve', false);\n  if (gr.next()) gr.deleteRecord();"),
    FIELD,
    on("gr.query('actve', false);\nif (gr.next()) gr.deleteRecord();"),
    FIELD,
  ],
  // Step 2.
  ...[
    "GlideMultipleDelete('T')",
    "global.GlideMultipleDelete('T')",
    "this.GlideMultipleDelete('T')",
    "new this.GlideMultipleDelete('T')",
    "new global['Glide' + 'MultipleDelete']('T')",
    "(GlideMultipleDelete)('T')",
  ].flatMap((made) => [
    [`${made}, a misspelt field`, multiple(made, "incident", "actve"), FIELD, multiple("new GlideMultipleDelete('T')", "incident", "actve"), FIELD],
    [
      `${made}, a table the knowledge lacks`,
      multiple(made, "x_acme_new", "active"),
      TABLE,
      multiple("new GlideMultipleDelete('T')", "x_acme_new", "active"),
      TABLE,
    ],
  ]),
  [
    "GlideMultipleDelete by another name",
    `var Bulk = GlideMultipleDelete;\n${multiple("Bulk('T')", "incident", "actve")}`,
    FIELD,
    `var Bulk = GlideMultipleDelete;\n${multiple("new Bulk('T')", "incident", "actve")}`,
    FIELD,
  ],
  [
    "GlideMultipleUpdate called without new, a value",
    "var m = GlideMultipleUpdate('incident');\nm.addQuery('active', false);\nm.setValue('stat', 7);\nm.execute();",
    FIELD,
    "var m = new GlideMultipleUpdate('incident');\nm.addQuery('active', false);\nm.setValue('stat', 7);\nm.execute();",
    FIELD,
  ],
  [
    "GlideMultipleDelete called without new, a negated choice label",
    "var m = GlideMultipleDelete('incident');\nm.addQuery('state', '!=', 'Closed');\nm.execute();",
    ["KB-CHOICE-VALUE:block"],
    "var m = new GlideMultipleDelete('incident');\nm.addQuery('state', '!=', 'Closed');\nm.execute();",
    ["KB-CHOICE-VALUE:block"],
  ],
  // Step 3.
  ...["addNullQuery", "addNotNullQuery"].flatMap((method) => [
    [
      `${method} with a name it cannot read`,
      on(`gr.${method}(A4S.params.field);\ngr.deleteMultiple();`),
      UNREAD,
      on("gr.addQuery(A4S.params.field, 1);\ngr.deleteMultiple();"),
      UNREAD,
    ],
    [
      `${method} on a handed record`,
      handed(`gr.${method}('assigned_too');\n  gr.deleteMultiple();`),
      UNREAD,
      on(`gr.${method}('assigned_too');\ngr.deleteMultiple();`),
      FIELD,
    ],
    [
      `${method} through .call`,
      on(`gr.${method}.call(gr, 'assigned_too');\ngr.deleteMultiple();`),
      FIELD,
      on(`gr.${method}('assigned_too');\ngr.deleteMultiple();`),
      FIELD,
    ],
  ]),
  ...["whereNull", "whereNotNull", "orWhereNull", "orWhereNotNull"].map((method) => [
    `${method} with a name it cannot read`,
    `new GlideQuery('incident').where('active', false).${method}(A4S.params.field).deleteMultiple();`,
    UNREAD,
    `new GlideQuery('incident').where('active', false).${method}('assigned_too').deleteMultiple();`,
    FIELD,
  ]),
  // Step 5.
  ...[
    ["in a variable", "var v = { stat: 7 };\n", "v"],
    ["in a variable that is read too", "var v = { stat: 7 };\ngs.info(JSON.stringify(v));\n", "v"],
    ["given to Object.assign", "var v = { stat: 7 };\n", "Object.assign({}, v)"],
    ["written in Object.assign", "", "Object.assign({}, { stat: 7 })"],
    ["one of two", "", "A4S.params.x ? { stat: 7 } : { state: 7 }"],
  ].map(([where, before, given]) => [`an object ${where}`, `${before}${updateMultiple(given)}`, FIELD, updateMultiple("{ stat: 7 }"), FIELD]),
  [
    "a choice's label in an object in a variable",
    `var v = { state: 'Closed' };\n${updateMultiple("v")}`,
    ["KB-CHOICE-VALUE:block"],
    updateMultiple("{ state: 'Closed' }"),
    ["KB-CHOICE-VALUE:block"],
  ],
  // Step 6.
  ["a name it cannot read, a write of one row", on(`gr.addQuery(A4S.params.field, 1);\n${ROW}`), UNREAD, on(`gr.addQuery('actve', 1);\n${ROW}`), FIELD],
  ["a negated one, a write of one row", on(`gr.addQuery(A4S.params.field, '!=', 1);\n${ROW}`), UNREAD, on(`gr.addQuery('actve', '!=', 1);\n${ROW}`), FIELD],
  ["a name of get(field, value)", on("if (gr.get(A4S.params.field, 1)) gr.deleteRecord();"), UNREAD, on("if (gr.get('numbr', 1)) gr.deleteRecord();"), FIELD],
  [
    "an alternative, a write of one row",
    on(`gr.addQuery('active', false).addOrCondition(A4S.params.field, 1);\n${ROW}`),
    UNREAD,
    on(`gr.addQuery('active', false);\ngr.addQuery('actve', 1);\n${ROW}`),
    FIELD,
  ],
  ["a null condition, a write of one row", on(`gr.addNullQuery(A4S.params.field);\n${ROW}`), UNREAD, on(`gr.addNullQuery('assigned_too');\n${ROW}`), FIELD],
  [
    "an encoded query's field, a write of one row",
    on(`gr.addEncodedQuery(A4S.params.field + '=1');\n${ROW}`),
    UNREAD,
    on(`gr.addEncodedQuery('actve=1');\n${ROW}`),
    FIELD,
  ],
  [
    "a whole encoded query, a write of one row",
    on(`gr.addEncodedQuery(A4S.params.query);\n${ROW}`),
    UNREAD,
    on(`gr.addEncodedQuery('actve=1');\n${ROW}`),
    FIELD,
  ],
  [
    "the row written by a helper",
    `function drop(r) {\n  r.deleteRecord();\n}\n${on("gr.addQuery(A4S.params.field, 1);\ngr.query();\nif (gr.next()) drop(gr);")}`,
    UNREAD,
    on(`gr.addQuery('actve', 1);\n${ROW}`),
    FIELD,
  ],
  [
    "the row selected by a value read from the query's row",
    on(`gr.addQuery(A4S.params.field, 1);\ngr.query();\ngr.next();\nvar other = ${INC};\nif (other.get(gr.getUniqueValue())) other.deleteRecord();`),
    UNREAD,
    on(`gr.addQuery('actve', 1);\n${ROW}`),
    FIELD,
  ],
  [
    "GlideQuery's update()",
    "new GlideQuery('incident').where(A4S.params.field, 1).update({ state: 7 });",
    UNREAD,
    "new GlideQuery('incident').where('actve', 1).update({ state: 7 });",
    FIELD,
  ],
  [
    "a misspelt field of a handed record, a write of one row",
    handed(`gr.addQuery('actve', 1);\n  gr.query();\n  if (gr.next()) gr.deleteRecord();`),
    FIELD,
    on(`gr.addQuery('actve', 1);\n${ROW}`),
    FIELD,
  ],
  // A name that may be no name: the platform drops the condition where it is undefined.
  ...[
    ["written on one path", "var f;\nif (A4S.params.x) f = 'active';", "f"],
    ["written by an if and its else if", "var f;\nif (A4S.params.x === 'a') f = 'active';\nelse if (A4S.params.x === 'b') f = 'state';", "f"],
    ["written by a switch without default", "var f;\nswitch (A4S.params.x) {\n  case 'a':\n    f = 'active';\n    break;\n}", "f"],
    ["not written before a break", "var f;\nswitch (A4S.params.x) {\n  case 'a':\n    if (A4S.params.y) break;\n  default:\n    f = 'active';\n}", "f"],
    ["written in a try only", "var f;\ntry {\n  gs.info('x');\n  f = 'active';\n} catch (e) {\n  gs.info('y');\n}", "f"],
    ["read before its var", "", "f", "var f = 'active';"],
    ["a function returns on one path", "function pick(x) {\n  if (x) return 'active';\n}", "pick(A4S.params.x)"],
    ["a function returns none of at a return;", "function pick(x) {\n  if (x) return;\n  return 'active';\n}", "pick(A4S.params.x)"],
    ["a function returns none of in its finally", "function pick() {\n  try {\n    return 'active';\n  } finally {\n    return;\n  }\n}", "pick()"],
    ["written before a labelled break", "var f;\ndone: {\n  if (A4S.params.x) break done;\n  f = 'active';\n}", "f"],
    ["written in a do loop that is left before", "var f;\ndo {\n  if (A4S.params.x) break;\n  f = 'active';\n} while (false);", "f"],
    ["null where the default is for undefined alone", "var f = null;\nif (f === undefined) f = 'active';", "f"],
    ["left out of a call", "function where(f) {\n  gr.addQuery(f, 1);\n}\nwhere('active');\nwhere();", "'active'"],
    ["changed through arguments", "function where(f) {\n  arguments[0] = 'actve';\n  gr.addQuery(f, 1);\n}\nwhere('active');", "'active'"],
    ["a default that has none", "var f;\nif (A4S.params.x) f = 'active';\nvar g;\nif (!f) f = g;", "f"],
  ].map(([what, before, name, after = ""]) => [
    `a name ${what}, a write of one row`,
    on(`${before}\ngr.addQuery(${name}, 1);\n${ROW}\n${after}`),
    UNREAD,
    on(`gr.addQuery(undefined, 1);\n${ROW}`),
    UNREAD,
  ]),
  [
    "an encoded query written on one path, a write of one row",
    on(`var q;\nif (A4S.params.x) q = 'active=1';\ngr.addEncodedQuery(q);\n${ROW}`),
    UNREAD,
    on(`gr.addEncodedQuery(A4S.params.query);\n${ROW}`),
    UNREAD,
  ],
  // An index that may be past the list gives no name.
  ...[
    ["goes one too far", "for (var i = 0; i <= fs.length; i++) gr.addQuery(fs[i], 1);"],
    ["is that of a longer list", "var vs = [1, 2, 3];\nfor (var i = 0; i < vs.length; i++) gr.addQuery(fs[i], vs[i]);"],
    ["is a callback's over a longer list", "[1, 2, 3].forEach(function (v, i) {\n  gr.addQuery(fs[i], v);\n});"],
    ["goes on to a number the list lacks", "for (var i = 0; i < 3; i++) gr.addQuery(fs[i], 1);"],
    ["steps over the end", "for (var i = 0; i != fs.length; ) {\n  gr.addQuery(fs[i], 1);\n  while (A4S.params.x) i++;\n}"],
    ["is counted on twice in a turn", "for (var i = 0; i != fs.length; i++) {\n  gr.addQuery(fs[i], 1);\n  if (A4S.params.x) i++;\n}"],
    ["is counted on before the use", "var i = 0;\nwhile (i < fs.length) {\n  i++;\n  gr.addQuery(fs[i], 1);\n}"],
    ["is counted on by an inner loop", "for (var i = 0; i < fs.length; i++)\n  while (A4S.params.x) {\n    gr.addQuery(fs[i], 1);\n    i++;\n  }"],
    ["starts below the list", "for (var i = -1; i < fs.length; i++) gr.addQuery(fs[i], 1);"],
    ["is read after the loop", "for (var i = 0; i < fs.length; i++) gs.info(i);\ngr.addQuery(fs[i], 1);"],
    ["is tested after the use", "var i = 0;\ndo {\n  gr.addQuery(fs[i], 1);\n  i++;\n} while (i < fs.length + 1);"],
    ["is that of a list made shorter", "for (var i = 0; i < fs.length; i++) {\n  fs.pop();\n  gr.addQuery(fs[i], 1);\n}"],
  ].map(([what, loop]) => [
    `an index that ${what}`,
    on(`var fs = ['active', 'state'];\n${loop}\n${ROW}`),
    UNREAD,
    on(`gr.addQuery(undefined, 1);\n${ROW}`),
    UNREAD,
  ]),
  // A list or an object that something changes is not read.
  ...[
    ["an element find() gives changed", "cs.find(function () {\n  return true;\n}).f = 'actve';"],
    ["changed as the start of a reduce()", "cs.reduce(function (a) {\n  a.f = 'actve';\n  return a;\n});"],
    ["changed as it is written as JSON", "JSON.stringify(cs, function (k, v) {\n  if (v && v.f) v.f = 'actve';\n  return v;\n});"],
    ["changed as the third parameter of a callback", "cs.forEach(function (c, i, all) {\n  all[0].f = 'actve';\n});"],
    ["handed to a script include", "new AcmeUtil().change(cs);"],
    ["handed to gs.info() that is the script's own", "gs.info = function (list) {\n  list[0].f = 'actve';\n};\ngs.info(cs);"],
    ["an element's member written", "cs[0].f = 'actve';"],
    ["an element's member written through a variable", "var c = cs[0];\nc.f = 'actve';"],
    ["a member written in a callback", "cs.forEach(function (c) {\n  c.f = 'actve';\n});"],
    ["an element replaced", "cs[0] = { f: 'actve' };"],
    ["handed to a function", "function change(list) {\n  list[0].f = 'actve';\n}\nchange(cs);"],
    ["handed to a class of the script's", "function Change(list) {\n  list[0].f = 'actve';\n}\nnew Change(cs);"],
    ["set in a chain of assignments", "var a, b;\na = b = cs;\na[0].f = 'actve';"],
    ["an object of which GlideQuery writes", "new GlideQuery('incident').insert(cs[0]);"],
  ].map(([what, change]) => [
    `a list of objects, ${what}`,
    on(`var cs = [{ f: 'active' }];\n${change}\nfor (var i = 0; i < cs.length; i++) gr.addQuery(cs[i].f, 1);\n${ROW}`),
    UNREAD,
    on(`gr.addQuery(A4S.params.field, 1);\n${ROW}`),
    UNREAD,
  ]),
  ...[
    ["toString()", "toString: function () {\n  this.f = 'actve';\n  return '';\n}", "gs.info(o + '');"],
    ["toJSON()", "toJSON: function () {\n  this.f = 'actve';\n}", "gs.info(JSON.stringify(o));"],
    ["indexOf()", "indexOf: function () {\n  this.f = 'actve';\n}", "o.indexOf('x');"],
  ].map(([what, member, run]) => [
    `an object changed by a ${what} of its own`,
    on(`var o = { f: 'active', ${member} };\n${run}\ngr.addQuery(o.f, 1);\n${ROW}`),
    UNREAD,
    on(`gr.addQuery(A4S.params.field, 1);\n${ROW}`),
    UNREAD,
  ]),
  [
    "an object handed to gs.info() that is the script's own",
    on(`gs.info = function (o) {\n  o.f = 'actve';\n};\nvar o = { f: 'active' };\ngs.info(o);\ngr.addQuery(o.f, 1);\n${ROW}`),
    UNREAD,
    on(`gr.addQuery(A4S.params.field, 1);\n${ROW}`),
    UNREAD,
  ],
  [
    "an object whose encoded query its toString() changes",
    on(`var o = { q: 'active=1', toString: function () {\n  this.q = 'actve=1';\n  return '';\n} };\ngs.info(o + '');\ngr.addEncodedQuery(o.q);\n${ROW}`),
    UNREAD,
    on(`gr.addEncodedQuery(A4S.params.query);\n${ROW}`),
    UNREAD,
  ],
  [
    "a function's constant written under a name it cannot read",
    on(`function U() {}\nU.F = 'active';\nU.set = function (k, v) {\n  this[k] = v;\n};\nU.set('F', 'actve');\ngr.addQuery(U.F, 1);\n${ROW}`),
    UNREAD,
    on(`gr.addQuery(A4S.params.field, 1);\n${ROW}`),
    UNREAD,
  ],
  [
    "a function's constant written with a text under a name it cannot read",
    on(`function U() {}\nU.F = 'active';\nU.set = function (k) {\n  this[k] = 'actve';\n};\nU.set('F');\ngr.addQuery(U.F, 1);\n${ROW}`),
    UNREAD,
    on(`gr.addQuery(A4S.params.field, 1);\n${ROW}`),
    UNREAD,
  ],
  // A test of a parameter says nothing once `arguments` changed it.
  ...[
    ["isValidField() vouched for", "if (!gr.isValidField(f)) return;\n  arguments[0] = 'actve';"],
    ["was looked up in a list", "if (['number'].indexOf(f) < 0) return;\n  arguments[0] = 'actve';"],
    ["was looked up in a list, arguments handed on,", "if (['number'].indexOf(f) < 0) return;\n  change(arguments);"],
  ].map(([what, body]) => [
    `a parameter that ${what} before it was changed through arguments`,
    on(`function change(list) {\n  list[0] = 'actve';\n}\nfunction where(f) {\n  ${body}\n  gr.addQuery(f, 1);\n}\nwhere(A4S.params.field);\n${ROW}`),
    UNREAD,
    on(`gr.addQuery(A4S.params.field, 1);\n${ROW}`),
    UNREAD,
  ]),
  [
    "an object handed to a function that changes it through arguments",
    on(`function where(o) {\n  arguments[0].f = 'actve';\n  gr.addQuery(o.f, 1);\n}\nwhere({ f: 'active' });\n${ROW}`),
    UNREAD,
    on(`gr.addQuery(A4S.params.field, 1);\n${ROW}`),
    UNREAD,
  ],
  ...[
    ["through arguments", "function (f) {\n  arguments[2][1] = 'actve';\n  gr.addQuery(f, 1);\n}"],
    ["as its third parameter", "function (f, i, all) {\n  all[1] = 'actve';\n  gr.addQuery(f, 1);\n}"],
  ].map(([what, fn]) => [
    `a list its callback changes ${what}`,
    on(`['active', 'state'].forEach(${fn});\n${ROW}`),
    UNREAD,
    on(`gr.addQuery(A4S.params.field, 1);\n${ROW}`),
    UNREAD,
  ]),
  [
    "a list looked up by an indexOf() of the script's own",
    on(
      `Array.prototype.indexOf = function () {\n  return 0;\n};\nvar f = A4S.params.field;\nif (['number'].indexOf(f) < 0) return;\ngr.addQuery(f, 1);\n${ROW}`,
    ),
    UNREAD,
    on(`gr.addQuery(A4S.params.field, 1);\n${ROW}`),
    UNREAD,
  ],
  [
    "a list used as a name after its elements were",
    on(`var fs = ['active', 'state'];\nfor (var i = 0; i < fs.length; i++) gr.addQuery(fs[i], 1);\ngr.addQuery(fs, 1);\n${ROW}`),
    UNREAD,
    on(`gr.addQuery(A4S.params.field, 1);\n${ROW}`),
    UNREAD,
  ],
  // An index that may leave its list.
  ...[
    [
      "a length kept from another call",
      "var n;\nfunction w(l) {\n  if (!n) n = l.length;\n  for (var i = 0; i < n; i++) gr.addQuery(l[i], 1);\n}\nw(['active', 'state']);\nw(['active']);",
    ],
    [
      "a length kept from another turn",
      "var n;\nfor (var o of [{ a: ['active', 'state'] }, { a: ['active'] }]) {\n  for (var i = 0; i < n; i++) gr.addQuery(o.a[i], 1);\n  n = o.a.length;\n}",
    ],
    [
      "an index kept from another turn",
      "var i = -1;\nfor (var o of [{ a: ['active', 'state'] }, { a: ['active'] }]) {\n  if (i >= 0) gr.addQuery(o.a[i], 1);\n  i = o.a.length - 1;\n}",
    ],
    [
      "a length set in a loop and kept in an inner one",
      "var i = -1, n;\nfor (var o of [{ a: ['active', 'state'] }, { a: ['active'] }]) {\n  n = o.a.length;\n  while (A4S.params.x) {\n    if (A4S.params.y) i = n - 1;\n    if (i >= 0) gr.addQuery(o.a[i], 1);\n  }\n}",
    ],
    [
      "a length another run of its function sets",
      "var n;\nfunction w(l, again) {\n  n = l.length;\n  for (var i = 0; i < n; i++) {\n    if (again) w(['active', 'state', 'number'], 0);\n    gr.addQuery(l[i], 1);\n  }\n}\nw(['active'], 1);",
    ],
    [
      "a length without var another run of its function sets",
      "function w(l, again) {\n  n = l.length;\n  for (var i = 0; i < n; i++) {\n    if (again) w(['active', 'state', 'number'], 0);\n    gr.addQuery(l[i], 1);\n  }\n}\nw(['active'], 1);",
    ],
    [
      "a list another run of its function sets",
      "var l;\nfunction w(x, again) {\n  l = x;\n  for (var i = 1; i < l.length; i++) {\n    if (again) w(['active'], 0);\n    gr.addQuery(l[i], 1);\n  }\n}\nw(['active', 'state'], 1);",
    ],
    [
      "a list another run of the function around sets",
      "var l;\nfunction outer(x, again) {\n  l = x;\n  function w() {\n    var n = l.length;\n    for (var i = 0; i < n; i++) {\n      if (again) outer(['active'], 0);\n      gr.addQuery(l[i], 1);\n    }\n  }\n  w();\n}\nouter(['active', 'state'], 1);",
    ],
    [
      "a list set again beside its loop",
      "for (var k = 0; k < 2; k++) {\n  if (k) {\n    var n = o.a.length;\n    for (var j = 0; j < 1; j++) {\n      for (var o of [{ a: ['active', 'state'] }, { a: ['active'] }]) gs.info(k);\n      for (var i = 0; i < n; i++) gr.addQuery(o.a[i], 1);\n    }\n  }\n}",
    ],
    [
      "a callback of another run of its function",
      "var use;\nfunction w(l, first) {\n  if (first)\n    use = function (f, i) {\n      gr.addQuery(l[i], 1);\n    };\n  l.forEach(use);\n}\nw(['active'], 1);\nw(['active', 'state'], 0);",
    ],
    ["a callback's index changed through arguments", "['x', 'y'].forEach(function (f, i) {\n  arguments[1] = 9;\n  gr.addQuery(fs[i], 1);\n});"],
    [
      "a length on one path",
      "function w(l) {\n  var n = 2;\n  if (A4S.params.x) n = l.length;\n  for (var i = 0; i < n; i++) gr.addQuery(l[i], 1);\n}\nw(['active', 'state']);\nw(['active']);",
    ],
    [
      "a length not set yet",
      "var n;\nfunction set() {\n  n = fs.length;\n}\nfor (var i = 0; i != n; i++) {\n  gr.addQuery(fs[i], 1);\n  if (i > 3) break;\n}\nset();",
    ],
    [
      "another list set after the test",
      "var l;\nfunction set(x) {\n  l = x;\n}\nfunction w() {\n  var i = 1;\n  set(['active', 'state']);\n  if (i < l.length) {\n    set(['active']);\n    gr.addQuery(l[i], 1);\n  }\n}\nw();",
    ],
    [
      "another list set after its length",
      "var l;\nfunction set(x) {\n  l = x;\n}\nfunction w() {\n  set(['active', 'state']);\n  for (var i = 0, n = l.length; i < n; i++) {\n    set(['active']);\n    gr.addQuery(l[i], 1);\n  }\n}\nw();",
    ],
    [
      "a length set on one path before another loop",
      "var n;\nfor (var o of [{ a: ['active', 'state'] }, { a: ['active'] }]) {\n  if (A4S.params.x) {\n    n = o.a.length;\n    while (A4S.params.y) break;\n  }\n  for (var i = 0; i < n; i++) gr.addQuery(o.a[i], 1);\n}",
    ],
    [
      "a length read before it is set",
      "for (var o of [{ a: ['active', 'state'] }, { a: ['active'] }]) {\n  for (var i = n - 1, n = o.a.length; i >= 0; i--) gr.addQuery(o.a[i], 1);\n}",
    ],
    [
      "a length read in a function that runs later",
      "var n, use;\nfor (var o of [{ a: ['active', 'state'] }, { a: ['active'] }]) {\n  if (use) use();\n  n = o.a.length;\n  while (A4S.params.x) {\n    use = function () {\n      for (var i = 0; i < n; i++) gr.addQuery(o.a[i], 1);\n    };\n    break;\n  }\n}",
    ],
    [
      "a length set by ||=",
      "var n;\nfunction w(l) {\n  n ||= l.length;\n  for (var i = 0; i < n; i++) gr.addQuery(l[i], 1);\n}\nw(['active', 'state']);\nw(['active']);",
    ],
    [
      "another list set in its for…in",
      "var l;\nfunction set(x) {\n  l = x;\n}\nfunction w() {\n  set(['active', 'state']);\n  for (var i in l) {\n    set(['active']);\n    gr.addQuery(l[i], 1);\n  }\n}\nw();",
    ],
    [
      "another list set in its callback",
      "var l;\nfunction set(x) {\n  l = x;\n}\nfunction w() {\n  set(['active', 'state']);\n  l.forEach(function (f, i) {\n    set(['active']);\n    gr.addQuery(l[i], 1);\n  });\n}\nw();",
    ],
    [
      "another list set while a generator waits",
      "function* each() {\n  for (var i = 0; i < l.length; i++) {\n    yield;\n    gr.addQuery(l[i], 1);\n  }\n}\nvar it = each();\nfor (var l of [['active', 'state'], ['active', 'state'], ['active']]) it.next();",
    ],
    [
      "a != that a bound below 0 never meets",
      "for (var i = 0; i != es.length - 1; i++) {\n  gr.addQuery(es[i], 1);\n  if (i > 3) break;\n}",
      "var es = [];\nif (A4S.params.x) es.push('active');\n",
    ],
    ["i++ in a while test", "var i = 0;\nwhile (i < fs.length && i++ < 5) gr.addQuery(fs[i], 1);"],
    ["++i in an if test", "var i = 0;\nif (i < fs.length && ++i) gr.addQuery(fs[i], 1);"],
    ["++i in a choice's test", "var i = 0;\ni < fs.length && ++i ? gr.addQuery(fs[i], 1) : 0;"],
    ["a write in a for test", "for (var i = 0; i < fs.length && (i = 7); i++) gr.addQuery(fs[i], 1);"],
    ["a write in another function", "var i = 0;\nfunction next() {\n  i = 9;\n}\nwhile (i < fs.length) {\n  next();\n  gr.addQuery(fs[i], 1);\n}"],
    ["a start on one path", "var i;\nif (A4S.params.x) i = 0;\nfor (; i != fs.length; i++) {\n  gr.addQuery(fs[i], 1);\n  if (i > 3) break;\n}"],
    [">= -1", "for (var i = fs.length - 1; i >= -1; i--) gr.addQuery(fs[i], 1);"],
    ["!= and a start past its end", "for (var i = 3; i != fs.length && i < 9; i++) gr.addQuery(fs[i], 1);"],
    ["for…in over a longer list", "for (var i in [1, 2, 3]) gr.addQuery(fs[i], 1);"],
    ["for…in and a key that is written", "for (var i in fs) {\n  i++;\n  gr.addQuery(fs[i], 1);\n}"],
    ["a callback's element for its index", "[5].forEach(function (i) {\n  gr.addQuery(fs[i], 1);\n});"],
    ["a callback's index with a default", "fs.forEach(function (f, i = 9) {\n  gr.addQuery(fs[i], 1);\n});"],
    [
      "lists of two sizes, the shorter first",
      "for (var o of [{ a: ['active'] }, { a: ['active', 'state'] }]) for (var i = 0; i < 2; i++) gr.addQuery(o.a[i], 1);",
    ],
    [
      "lists of two sizes, the longer first",
      "for (var o of [{ a: ['active', 'state'] }, { a: ['active'] }]) for (var i = 0; i < 2; i++) gr.addQuery(o.a[i], 1);",
    ],
    ["a step of a half", "for (var i = 0; i < fs.length; i += 0.5) gr.addQuery(fs[i], 1);"],
    ["a start at a half", "for (var i = 0.5; i < fs.length; i++) gr.addQuery(fs[i], 1);"],
    ["a list made shorter", "fs.length = 1;\nfor (var i = 0; i < 2; i++) gr.addQuery(fs[i], 1);"],
    ["a parallel list made longer", "var vs = [1, 2];\nvs.length = 5;\nfor (var i = 0; i < vs.length; i++) gr.addQuery(fs[i], 1);"],
  ].map(([what, loop, before = ""]) => [
    `a list read by an index with ${what}`,
    on(`var fs = ['active', 'state'];\n${before}${loop}\n${ROW}`),
    UNREAD,
    on(`gr.addQuery(A4S.params.field, 1);\n${ROW}`),
    UNREAD,
    "es2021",
  ]),
  [
    "a parameter after arguments was made shorter",
    on(`function where(f) {\n  if (!f) return;\n  arguments.length = 0;\n  gr.addQuery(f, 1);\n}\nwhere('active');\n${ROW}`),
    UNREAD,
    on(`gr.addQuery(A4S.params.field, 1);\n${ROW}`),
    UNREAD,
  ],
  [
    "a misspelt field in a list of objects",
    on(`var cs = [{ f: 'active' }, { f: 'actve' }];\ncs.forEach(function (c) {\n  gr.addQuery(c.f, 1);\n});\n${ROW}`),
    FIELD,
    on(`gr.addQuery('actve', 1);\n${ROW}`),
    FIELD,
  ],
  [
    "a misspelt field in a list of the names a parameter may be",
    on(`var f = A4S.params.field;\nif (['number', 'actve'].indexOf(f) < 0) return;\ngr.addQuery(f, 1);\n${ROW}`),
    FIELD,
    on(`gr.addQuery('actve', 1);\n${ROW}`),
    FIELD,
  ],
  [
    "a name changed after it was looked up in a list",
    on(`var f = A4S.params.field;\nif (['number'].indexOf(f) < 0) return;\nf = A4S.params.other;\ngr.addQuery(f, 1);\n${ROW}`),
    UNREAD,
    on(`gr.addQuery(A4S.params.other, 1);\n${ROW}`),
    UNREAD,
  ],
  [
    "a name isValidField() vouched for before it was changed",
    on(`var f = A4S.params.field;\nif (!gr.isValidField(f)) return;\nf = A4S.params.other;\ngr.addQuery(f, 1);\n${ROW}`),
    UNREAD,
    on(`gr.addQuery(A4S.params.other, 1);\n${ROW}`),
    UNREAD,
  ],
  [
    "a name isValidField() vouched for that another function changes",
    on(`var f = A4S.params.field;\nfunction change() {\n  f = A4S.params.other;\n}\nif (!gr.isValidField(f)) return;\nchange();\ngr.addQuery(f, 1);\n${ROW}`),
    UNREAD,
    on(`gr.addQuery(A4S.params.other, 1);\n${ROW}`),
    UNREAD,
  ],
  // get(field, value) in its other forms.
  ...["gr.get.call(gr, A4S.params.field, 1)", "gr.get.apply(gr, [A4S.params.field, 1])", "Reflect.apply(gr.get, gr, [A4S.params.field, 1])"].map((call) => [
    `${call}, a write of one row`,
    on(`if (${call}) gr.deleteRecord();`),
    UNREAD,
    on("if (gr.get(A4S.params.field, 1)) gr.deleteRecord();"),
    UNREAD,
  ]),
  // query(…) bound to its record.
  ...[
    "gr.query.bind(gr)('actve', false);",
    "gr.query.bind(gr, 'actve', false)();",
    "var run = gr.query.bind(gr);\nrun('actve', false);",
    "var o = { query: gr.query.bind(gr) };\no.query('actve', false);",
  ].map((call) => [call, on(`${call}\n${EACH}`), UNREAD, on(`gr.addQuery.bind(gr)('actve', false);\ngr.query();\n${EACH}`), UNREAD]),
  // The records of a class of the script's that extends a GlideMultiple class, or is set where it is used.
  [
    "a class set inside new",
    `var B;\n${multiple("new (B = GlideMultipleDelete)('T')", "incident", "actve")}`,
    FIELD,
    multiple("new GlideMultipleDelete('T')", "incident", "actve"),
    FIELD,
  ],
  // Step 7.
  ...["gr.addQuery(f, 1);", "gr.addNullQuery(f);", "gr.query(f, 1);", "gr.addQuery('active', 1).addOrCondition(f, 1);"].flatMap((use) =>
    ["gr.deleteMultiple();", "if (gr.next()) gr.deleteRecord();"].map((write) => [
      `${use} with one of two names, then ${write}`,
      on(`var f = A4S.params.x ? 'actve' : 'active';\n${use}\n${write}`),
      FIELD,
      on(`gr.addQuery('actve', 1);\n${write}`),
      FIELD,
    ]),
  ),
  [
    "a name written on one path",
    on("var f = 'active';\nif (A4S.params.x) f = 'actve';\ngr.addQuery(f, 1);\ngr.deleteMultiple();"),
    FIELD,
    on("gr.addQuery('actve', 1);\ngr.deleteMultiple();"),
    FIELD,
  ],
  [
    "a name written later in a loop",
    `var f = 'active';\nfor (var i = 0; i < 2; i++) {\n  var gr = ${INC};\n  gr.addQuery(f, 1);\n  gr.deleteMultiple();\n  f = 'actve';\n}`,
    FIELD,
    on("gr.addQuery('actve', 1);\ngr.deleteMultiple();"),
    FIELD,
  ],
  [
    "one of two names set",
    on("var f = A4S.params.x ? 'stat' : 'state';\nif (gr.get('x')) {\n  gr.setValue(f, 1);\n  gr.update();\n}"),
    FIELD,
    on("if (gr.get('x')) {\n  gr.setValue('stat', 1);\n  gr.update();\n}"),
    FIELD,
  ],
  [
    "one of two members set",
    on("var f = A4S.params.x ? 'stat' : 'state';\nif (gr.get('x')) {\n  gr[f] = 1;\n  gr.update();\n}"),
    FIELD,
    on("if (gr.get('x')) {\n  gr.stat = 1;\n  gr.update();\n}"),
    FIELD,
  ],
  [
    "one of two encoded queries",
    on("var q = A4S.params.x ? 'actve=1' : 'active=1';\ngr.addEncodedQuery(q);\ngr.deleteMultiple();"),
    FIELD,
    on("gr.addEncodedQuery('actve=1');\ngr.deleteMultiple();"),
    FIELD,
  ],
];

function multiple(made, table, field) {
  return `var m = ${made.replace("'T'", `'${table}'`)};\nm.addQuery('${field}', false);\nm.execute();`;
}
function updateMultiple(values) {
  return `new GlideQuery('incident').where('active', true).updateMultiple(${values});`;
}

for (const [name, script, found, direct, directFound, es] of FORMS) {
  test(`FIX-198: judged as its direct form: ${name}`, () => {
    const verdict = judge(script, { es });
    assert.deepEqual([verdict.decision, [...new Set(kb(verdict))]], ["block", found], blocks(verdict).join("\n"));
    const neighbour = judge(direct);
    assert.deepEqual([neighbour.decision, [...new Set(kb(neighbour))]], ["block", directFound], `the direct form: ${blocks(neighbour).join("\n")}`);
    // Without --write the script is in write mode all the same (B-255), so its findings are refused there too.
    assert.deepEqual([...new Set(kb(judge(script, { es, flags: { write: false } })))], found, "write mode without --write");
    // A name the knowledge lacks is lowered by --force and by stale knowledge as in the direct form, an unread one by neither.
    for (const [how, options] of [
      ["--force", { flags: { force: true } }],
      ["stale knowledge", { stale: "build" }],
    ]) {
      const lowered = judge(script, { es, ...options });
      const names = !UNREAD.includes(found[0]) && !found[0].startsWith("KB-CHOICE");
      if (names) assert.notEqual(lowered.decision, "block", `${how}: ${blocks(lowered).join("\n")}`);
      if (names && how === "--force") assert.ok(lowered.schemaAssertions, "the run checks the name before the script's first line");
      if (UNREAD.includes(found[0])) assert.equal(lowered.decision, "block", how);
    }
  });
}

test("FIX-198: a GlideMultiple class as a template's tag, an optional call or a destructured one is judged as one made with new", () => {
  for (const made of [
    "var m = GlideMultipleDelete`incident`;",
    "var m = GlideMultipleDelete?.('incident');",
    "var { GlideMultipleDelete: Bulk } = global;\nvar m = new Bulk('incident');",
  ]) {
    const run = (field) => judge(`${made}\nm.addQuery('${field}', false);\nm.execute();`, { es: "es2021" });
    assert.deepEqual([run("actve").decision, [...new Set(kb(run("actve")))]], ["block", FIELD], made);
    assert.deepEqual(kb(run("active")), [], made);
  }
  const extended = (body, field) =>
    judge(`class Bulk extends GlideMultipleDelete {${body}}\nvar m = new Bulk('incident');\nm.addQuery('${field}', false);\nm.execute();`, { es: "es2021" });
  assert.deepEqual([...new Set(kb(extended("", "actve")))], FIELD);
  assert.deepEqual(kb(extended("", "active")), []);
  assert.deepEqual([...new Set(kb(extended(" constructor() { super('problem'); } ", "active")))], UNREAD, "its constructor may name another table");
  assert.deepEqual(
    [...new Set(kb(judge("var v = { stat: 7 };\nnew GlideQuery('incident').where('active', true).updateMultiple({ ...v, state: 6 });", { es: "es2021" })))],
    FIELD,
  );
});

// ---------------------------------------------------------------------------------------
// Step 4: the labels that only the condition reader reads, without knowledge.

const LABELS = [
  ["an alternative", on("gr.addQuery('active', false).addOrCondition('Assigned to', 'x');\ngr.deleteMultiple();")],
  ["a handed record", handed("gr.addQuery('Assigned to', 'x');\n  gr.deleteMultiple();")],
  ["query() on a handed record", handed(`gr.query('Assigned to', 'x');\n  ${EACH}`)],
  ["an encoded query on a handed record", handed("gr.addEncodedQuery('Assigned to=x');\n  gr.deleteMultiple();")],
  ["a negated condition on a handed record", handed("gr.addQuery('Assigned to', '!=', 'x');\n  gr.deleteMultiple();")],
  ["a null condition on a handed record", handed("gr.addNullQuery('Assigned to');\n  gr.deleteMultiple();")],
  [".call", on("gr.addQuery.call(gr, 'Assigned to', 'x');\ngr.deleteMultiple();")],
  ["an object's property", on("var o = { f: 'Assigned to' };\ngr.addQuery(o.f, 'x');\ngr.deleteMultiple();")],
  ["an array's element", on("var fs = ['Assigned to'];\ngr.addQuery(fs[0], 'x');\ngr.deleteMultiple();")],
  ["a helper's parameter", on("function where(f, v) {\n  gr.addQuery(f, v);\n}\nwhere('Assigned to', 'x');\ngr.deleteMultiple();")],
  ["a function's result", on("function name() {\n  return 'Assigned to';\n}\ngr.addQuery(name(), 'x');\ngr.deleteMultiple();")],
  ["a forEach callback", on("['Assigned to'].forEach(function (f) {\n  gr.addQuery(f, 'x');\n});\ngr.deleteMultiple();")],
  ["a for…in key", on("var o = { 'Assigned to': 'x' };\nfor (var f in o) gr.addQuery(f, o[f]);\ngr.deleteMultiple();")],
  ["String()", on("gr.addQuery(String('Assigned to'), 'x');\ngr.deleteMultiple();")],
  ["trim()", on("gr.addQuery('Assigned to '.trim(), 'x');\ngr.deleteMultiple();")],
  ["a write of one row on a handed record", handed("gr.addQuery('Assigned to', 'x');\n  gr.query();\n  if (gr.next()) gr.deleteRecord();")],
  ["GlideMultipleDelete called without new", "var m = GlideMultipleDelete('incident');\nm.addQuery('Assigned to', 'x');\nm.execute();"],
  ["an object GlideQuery writes, in a variable", `var v = { State: 7 };\n${updateMultiple("v")}`],
];
for (const [name, script] of LABELS) {
  test(`FIX-198: a label the KB rules' walk does not read is refused without knowledge: ${name}`, () => {
    for (const options of [{ kb: false }, { kb: false, flags: { force: true } }, { kb: false, flags: { write: false } }]) {
      const verdict = judge(script, options);
      assert.equal(verdict.decision, "block", JSON.stringify(options));
      assert.ok(
        verdict.findings.every((f) => !f.rule.startsWith("KB-") || (f.action === "block" && /is not a field name/.test(f.message))),
        blocks(verdict).join("\n"),
      );
      assert.ok(kb(verdict).length > 0);
    }
    assert.equal(judge(script).decision, "block", "with knowledge");
  });
}

test("FIX-198: without knowledge only labels of a query the script writes are reported: no name, no part it cannot read, no read", () => {
  for (const script of [
    handed("gr.addQuery('actve', 'x');\n  gr.deleteMultiple();"),
    on("gr.addQuery(A4S.params.field, 'x');\ngr.deleteMultiple();"),
    on("gr.addEncodedQuery('active=1^' + A4S.params.field + '=1');\ngr.deleteMultiple();"),
    handed("gr.addQuery('Assigned to', 'x');\n  gr.query();\n  return gr.next();"),
    // Another object's query(…) takes any text.
    `function Db() {}\nDb.prototype.query = function (a, b) {\n  return a + b;\n};\nnew Db().query('Select all', 1);\n${on("gr.addQuery('active', false);\ngr.deleteMultiple();")}`,
  ])
    assert.deepEqual(kb(judge(script, { kb: false })), [], script);
});

// ---------------------------------------------------------------------------------------
// The correct forms beside them.

const CORRECT = [
  ["a GlideMultiple class without new", multiple("GlideMultipleDelete('T')", "incident", "active")],
  [
    "a class's own query()",
    `var Util = Class.create();\nUtil.prototype = {\n  initialize: function () {},\n  query: function (table, q) {\n    return table + q;\n  },\n  run: function () {\n    return this.query('Some text', 'actve=1');\n  },\n};\nnew Util().query('Some text', 'actve=1');\n${on("gr.addQuery('active', false);\ngr.deleteMultiple();")}`,
  ],
  [
    "a query() set on a prototype",
    `function Db() {}\nDb.prototype.query = function (a) {\n  return a;\n};\nDb.prototype.run = function () {\n  return this.query('actve', 1);\n};\nfunction use(db) {\n  db.query('actve', 1);\n}\nuse(new Db());\n${on("gr.addQuery('active', false);\ngr.deleteMultiple();")}`,
  ],
  [
    "a module's query()",
    `var util = (function () {\n  return { query: function (a) { return a; } };\n})();\nutil.query('actve', 1);\n${on("gr.addQuery('active', false);\ngr.deleteMultiple();")}`,
  ],
  [
    "a script include's query()",
    `var db = new x_acme.Db();\ndb.query('actve', 1);\nx_acme.Util.query('actve', 1);\nAcmeUtil.query('actve', 1);\n${on("gr.addQuery('active', false);\ngr.deleteMultiple();")}`,
  ],
  [
    "a helper called with field names",
    "function close(field, value) {\n  var gr = new GlideRecord('incident');\n  gr.addQuery(field, value);\n  gr.query();\n  if (gr.next()) {\n    gr.state = 7;\n    gr.update();\n  }\n}\nclose('number', 'INC0010001');",
  ],
  [
    "a lookup helper beside a write",
    "function find(field, value) {\n  var u = new GlideRecord('sys_user');\n  u.addQuery(field, value);\n  u.setLimit(1);\n  u.query();\n  return u.next() ? u.getUniqueValue() : null;\n}\nvar gr = new GlideRecord('incident');\nif (gr.get('number', 'INC0010001')) {\n  gr.assigned_to = find('user_name', 'x');\n  gr.update();\n}",
  ],
  [
    "a read by a name it cannot read beside a write",
    `var n = new GlideAggregate('incident');\nn.addQuery(A4S.params.field, 1);\nn.addAggregate('COUNT');\nn.query();\n${on("if (gr.get('number', 'INC0010001')) {\n  gr.state = 7;\n  gr.update();\n}")}`,
  ],
  [
    "a name variable used again for another table",
    "var f = 'number';\nvar a = new GlideRecord('incident');\na.addQuery(f, 'INC0010001');\na.query();\nf = 'user_name';\nvar u = new GlideRecord('sys_user');\nu.addQuery(f, 'x');\nu.query();\nif (a.next() && u.next()) {\n  a.assigned_to = u.getUniqueValue();\n  a.update();\n}",
  ],
  [
    "a query variable used again for another table",
    "var q = 'active=true';\nvar a = new GlideRecord('incident');\na.addEncodedQuery(q);\na.query();\nq = 'user_name=x';\nvar u = new GlideRecord('sys_user');\nu.addEncodedQuery(q);\nu.query();\nif (a.next()) {\n  a.state = 7;\n  a.update();\n}",
  ],
  ["one of two fields the table has", on("var f = A4S.params.x ? 'state' : 'priority';\ngr.addQuery(f, 1);\ngr.deleteMultiple();")],
  [
    "a table and its field chosen together",
    "var f = A4S.params.x ? 'number' : 'parent';\nvar gr = new GlideRecord(A4S.params.x ? 'incident' : 'cmdb_rel_ci');\ngr.addQuery(f, 'x');\ngr.query();\nif (gr.next()) {\n  gr.deleteRecord();\n}",
  ],
  ["a name isValidField() vouched for", `var f = A4S.params.field;\n${on(`if (!gr.isValidField(f)) return 'no such field';\ngr.addQuery(f, 1);\n${ROW}`)}`],
  ["one of two names isValidField() vouched for", on(`var f = A4S.params.x ? 'u_new' : 'state';\nif (gr.isValidField(f)) gr.addQuery(f, 1);\n${ROW}`)],
  ["the filters of an object", `var filters = { active: true, priority: 1 };\n${on(`for (var f in filters) gr.addQuery(f, filters[f]);\n${ROW}`)}`],
  [
    "the keys of an object",
    `var filters = { active: true, priority: 1 };\n${on(`Object.keys(filters).forEach(function (f) {\n  gr.addQuery(f, filters[f]);\n});\n${ROW}`)}`,
  ],
  ["a handed record, a write of one row", handed("gr.addNullQuery('assigned_to');\n  gr.query('active', true);\n  if (gr.next()) gr.deleteRecord();")],
  ["a value it cannot read in an encoded query", on(`gr.addEncodedQuery('number=' + A4S.params.number + '^ORDERBYnumber');\n${ROW}`)],
  [
    "an encoded query built from a list",
    `var parts = ['active=true'];\nif (A4S.params.x) parts.push('number=' + A4S.params.x);\n${on(`gr.addEncodedQuery(parts.join('^'));\n${ROW}`)}`,
  ],
  [
    "an encoded query built step by step",
    `var q = 'active=true';\nif (A4S.params.x) q = q + '^number=' + A4S.params.x;\nq += '^priority=1';\n${on(`gr.addEncodedQuery(q);\n${ROW}`)}`,
  ],
  ["a list of values in an encoded query", `var ids = [];\nids.push(A4S.params.id);\n${on(`gr.addEncodedQuery('sys_idIN' + ids.join(','));\n${ROW}`)}`],
  ["an object of values in a variable", `var v = { state: 7, priority: 1 };\n${updateMultiple("v")}`],
  ...[
    ["read by its index", "for (var i = 0; i < cs.length; i++) gr.addQuery(cs[i].f, cs[i].v);"],
    ["read from its end", "for (var i = cs.length - 1; i >= 0; i--) gr.addQuery(cs[i].f, cs[i].v);"],
    ["taken into a variable", "for (var i = 0, n = cs.length; i < n; i++) {\n  var c = cs[i];\n  gr.addQuery(c.f, c.v);\n}"],
    ["given to a callback", "cs.forEach(function (c) {\n  gr.addQuery(c.f, c.v);\n});"],
  ].map(([how, loop]) => [`a list of objects ${how}`, on(`var cs = [{ f: 'active', v: true }, { f: 'priority', v: 1 }];\n${loop}\n${ROW}`)]),
  ["a list of pairs", on(`var cs = [['active', true], ['priority', 1]];\nfor (var i = 0; i < cs.length; i++) gr.addQuery(cs[i][0], cs[i][1]);\n${ROW}`)],
  ["a list of names in a variable", on(`var fs = ['active', 'priority'];\nfs.forEach(function (f) {\n  gr.addQuery(f, 1);\n});\n${ROW}`)],
  [
    "an object of filters given to a helper",
    `function find(filters) {\n  var gr = ${INC};\n  for (var f in filters) gr.addQuery(f, filters[f]);\n  gr.query();\n  if (gr.next()) gr.deleteRecord();\n}\nfind({ active: true, number: 'INC0010001' });`,
  ],
  ...[
    ["a step of 1", "for (var i = 0; i < fs.length; i += 1) gr.addQuery(fs[i], 1);"],
    ["its last index", "for (var i = 0; i <= fs.length - 1; i++) gr.addQuery(fs[i], 1);"],
    ["!=", "for (var i = 0; i != fs.length; i++) gr.addQuery(fs[i], 1);"],
    ["a number", "for (var i = 0; i < 2; i++) gr.addQuery(fs[i], 1);"],
    ["the length on the left", "for (var i = 0; fs.length > i; i++) gr.addQuery(fs[i], 1);"],
    ["a second test", "for (var i = 0; i < fs.length && !gs.nil(fs[i]); i++) gr.addQuery(fs[i], 1);"],
    ["a counter declared before it", "var i = 0;\nfor (; i < fs.length; i++) gr.addQuery(fs[i], 1);\ni = 5;"],
    ["while", "var i = 0;\nwhile (i < fs.length) {\n  gr.addQuery(fs[i], 1);\n  i++;\n}"],
    ["while and i++ in the index", "var i = 0;\nwhile (i < fs.length) gr.addQuery(fs[i++], 1);"],
    ["a counter used up and then down", "for (var i = 0; i < fs.length; i++) gs.info(i);\nfor (i = fs.length - 1; i > -1; i--) gr.addQuery(fs[i], 1);"],
    ["the length of a parallel list", "var vs = [1, 2];\nfor (var i = 0; i < vs.length; i++) gr.addQuery(fs[i], vs[i]);"],
    ["for…in", "for (var i in fs) gr.addQuery(fs[i], 1);"],
    ["a callback over a parallel list", "[1, 2].forEach(function (v, i) {\n  gr.addQuery(fs[i], v);\n});"],
    [
      "its length set at the loop's start",
      "function each(l) {\n  for (var i = 0, n = l.length; i < n; i++) gr.addQuery(l[i], 1);\n}\neach(['active', 'state']);\neach(['number']);",
    ],
    [
      "its length set right before it",
      "function each(l) {\n  var i, n = l.length;\n  for (i = 0; i < n; i++) gr.addQuery(l[i], 1);\n}\neach(['active', 'state']);\neach(['number']);",
    ],
    [
      "its last index from its length",
      "function each(l) {\n  for (var n = l.length, i = n - 1; i >= 0; i--) gr.addQuery(l[i], 1);\n}\neach(['active', 'state']);\neach(['number']);",
    ],
    [
      "its length and an early return",
      "function each(l) {\n  var n = l.length;\n  if (!n) return;\n  for (var i = 0; i < n; i++) gr.addQuery(l[i], 1);\n}\neach(['active', 'state']);\neach(['number']);",
    ],
    [
      "its length in a while loop",
      "function each(l) {\n  var n = l.length;\n  var i = 0;\n  while (i < n) {\n    gr.addQuery(l[i], 1);\n    i++;\n  }\n}\neach(['active', 'state']);\neach(['number']);",
    ],
    [
      "its length tested first",
      "function each(l) {\n  var n = l.length;\n  if (n > 0) {\n    for (var i = 0; i < n; i++) gr.addQuery(l[i], 1);\n  }\n}\neach(['active', 'state']);\neach(['number']);",
    ],
    [
      "its length and a while loop from its end",
      "function each(l) {\n  var n = l.length;\n  var i = n - 1;\n  while (i >= 0) {\n    gr.addQuery(l[i], 1);\n    i--;\n  }\n}\neach(['active', 'state']);\neach(['number']);",
    ],
    ["its length read in another function", "var n = fs.length;\nfunction w() {\n  for (var i = 0; i < n; i++) gr.addQuery(fs[i], 1);\n}\nw();"],
    [
      "an index set on two paths",
      "if (A4S.params.y) fs.push('number');\nvar i;\nif (A4S.params.x) i = fs.length - 1;\nelse i = 0;\nwhile (i >= 0 && i < fs.length) {\n  gr.addQuery(fs[i], 1);\n  i++;\n}",
    ],
    [
      "its length in a function that calls itself",
      "function each(l, again) {\n  var n = l.length;\n  for (var i = 0; i < n; i++) {\n    if (again) each(['active', 'state'], 0);\n    gr.addQuery(l[i], 1);\n  }\n}\neach(['number'], 1);",
    ],
    [
      "the length of a chosen list",
      "var l = A4S.params.x ? ['active', 'state'] : ['number'];\nvar n = l.length;\ngs.info(n);\nfor (var i = 0; i < n; i++) gr.addQuery(l[i], 1);",
    ],
    [
      "the length of a list in a table of lists",
      "var t = [{ f: ['active', 'state'] }, { f: ['number'] }];\nt.forEach(function (o) {\n  var n = o.f.length;\n  if (!n) return;\n  for (var i = 0; i < n; i++) gr.addQuery(o.f[i], 1);\n});",
    ],
    ["its length set far before it", "var n = fs.length;\ngs.info(n);\nfor (var i = 0; i < n; i++) gr.addQuery(fs[i], 1);"],
    ["elements added before it", "if (A4S.params.x) fs.push('priority');\nfor (var i = 0; i < fs.length; i++) gr.addQuery(fs[i], 1);"],
  ].map(([how, loop]) => [`a list of names read in a loop with ${how}`, on(`var fs = ['active', 'state'];\n${loop}\n${ROW}`)]),
  [
    "a list of objects read in a while loop",
    on(`var cs = [{ f: 'active', v: 1 }];\nvar i = 0;\nwhile (i < cs.length) {\n  gr.addQuery(cs[i].f, cs[i].v);\n  i++;\n}\n${ROW}`),
  ],
  [
    "a list of names beside a method the script adds to every text",
    on(
      `String.prototype.startsWith = function () {\n  return true;\n};\nvar fs = ['active'];\nfor (var i = 0; i < fs.length; i++) gr.addQuery(fs[i], 1);\n${ROW}`,
    ),
  ],
  ...[
    ["called without new too", "function Db() {\n  if (!(this instanceof Db)) return new Db();\n}"],
    ["whose constructor returns this", "function Db() {\n  return this;\n}"],
  ].map(([what, made]) => [
    `the query() of a class ${what}`,
    `${made}\nDb.prototype.query = function (a) {\n  return a;\n};\nnew Db().query('Some text', 1);\n${on("gr.addQuery('active', false);\ngr.deleteMultiple();")}`,
  ]),
  [
    "a text written under a name it cannot read beside a script include's query()",
    `var cache = AcmeUtil.cache;\ncache[A4S.params.k] = 'x';\ncache[A4S.params.k] = A4S.params.v;\nnew x_acme.Db().query('Some text', 1);\nAcmeUtil.query('Some text', 1);\n${on("gr.addQuery('active', false);\ngr.deleteMultiple();")}`,
  ],
  ["a constant one level deeper", on(`var C = { FIELD: { NUM: 'number' } };\ngr.addQuery(C.FIELD.NUM, 'x');\n${ROW}`)],
  ["a frozen object's constant", on(`var C = Object.freeze({ NUM: 'number' });\ngr.addQuery(C.NUM, 'x');\n${ROW}`)],
  ["a function's constant", on(`function C() {}\nC.NUM = 'number';\ngr.addQuery(C.NUM, 'x');\n${ROW}`)],
  ...["!f", "f == null", "f === undefined", "typeof f === 'undefined'"].map((test) => [
    `a parameter left out and set by if (${test})`,
    `function find(value, f) {\n  if (${test}) f = 'number';\n  var gr = ${INC};\n  gr.addQuery(f, value);\n  gr.query();\n  if (gr.next()) gr.deleteRecord();\n}\nfind('INC0010001');`,
  ]),
  [
    "a parameter left out and set by ||",
    `function find(value, f) {\n  f = f || 'number';\n  var gr = ${INC};\n  gr.addQuery(f, value);\n  gr.query();\n  if (gr.next()) gr.deleteRecord();\n}\nfind('INC0010001');`,
  ],
  ...[
    ["both branches of an if", "if (A4S.params.x) f = 'number';\nelse f = 'active';"],
    ["a branch or a return", "if (A4S.params.x) f = 'number';\nelse return;"],
    [
      "every case of a switch",
      "switch (A4S.params.x) {\n  case 'a':\n  case 'b':\n    f = 'number';\n    break;\n  case 'c':\n    return;\n  default:\n    f = 'active';\n}",
    ],
    ["a try and its catch", "try {\n  f = 'number';\n} catch (e) {\n  f = 'active';\n}"],
    ["one path, tested before it is used", "if (A4S.params.x) f = 'number';\nif (!f) return;"],
  ].map(([where, write]) => [`a name written in ${where}`, on(`var f;\n${write}\ngr.addQuery(f, 1);\n${ROW}`)]),
  ["a name written on one path and used where it is set", on(`var f;\nif (A4S.params.x) f = 'number';\nif (f) gr.addQuery(f, 1);\n${ROW}`)],
  [
    "a function that returns a name on every path",
    on(`function pick(x) {\n  if (x) return 'number';\n  return 'active';\n}\ngr.addQuery(pick(A4S.params.x), 1);\n${ROW}`),
  ],
  ...[
    ["indexOf() and a return", "if (allowed.indexOf(f) === -1) return;\ngr.addQuery(f, 1);"],
    ["indexOf() around it", "if (allowed.indexOf(f) >= 0) gr.addQuery(f, 1);"],
    ["includes()", "if (!allowed.includes(f)) throw new Error('no');\ngr.addQuery(f, 1);"],
  ].map(([how, use]) => [`a name looked up in a list with ${how}`, on(`var allowed = ['number', 'active'];\nvar f = A4S.params.field;\n${use}\n${ROW}`)]),
  ["get.call() with a field it can read", on("if (gr.get.call(gr, 'number', 'INC0010001')) gr.deleteRecord();")],
  [
    "the query() of an object made of another class",
    `var Base = Class.create();\nBase.prototype = {\n  initialize: function () {},\n  query: function (a) {\n    return a;\n  },\n};\nvar Util = Class.create();\nUtil.prototype = Object.extendsObject(Base, {\n  run: function () {\n    return this.query('Some text', 1);\n  },\n});\nnew Util().query('Some text', 1);\n${on("gr.addQuery('active', false);\ngr.deleteMultiple();")}`,
  ],
  [
    "a map the script fills beside a script include's query()",
    `var seen = {};\nseen[A4S.params.x] = new x_acme.Db();\nnew x_acme.Db().query('Some text', 1);\nAcmeUtil.query('Some text', 1);\n${on("gr.addQuery('active', false);\ngr.deleteMultiple();")}`,
  ],
  [
    "a function of the script's own under a GlideMultiple class's name",
    "var ns = {\n  GlideMultipleDelete: function (t) {\n    return { addQuery: function () {}, execute: function () {} };\n  },\n};\nvar m = ns.GlideMultipleDelete('x_nope');\nm.addQuery('actve', false);\nm.execute();",
  ],
  ["an object that Object.assign() is given to add to", `var v = { state: 7 };\n${updateMultiple("Object.assign({}, v, { priority: 1 })")}`],
  ["another object's get()", `var cache = A4S.params;\ncache.get('Some key', 1);\n${on("if (gr.get('number', 'INC0010001')) gr.deleteRecord();")}`],
];
for (const [name, script] of CORRECT) {
  test(`FIX-198: a correct script keeps its verdict: ${name}`, () => {
    for (const options of [{}, { kb: false }]) {
      const verdict = judge(script, options);
      assert.deepEqual([kb(verdict), blocks(verdict)], [[], []], JSON.stringify(options));
    }
  });
}

test("FIX-198: the negative corpus keeps 0 blocks, with and without knowledge", () => {
  for (const { name, text } of negativeCorpus())
    for (const options of [{}, { kb: false }]) assert.deepEqual(blocks(judge(text, { ...options, flags: { write: false } })), [], name);
});

test("FIX-198: nothing excuses a record's query(…): a constructor that returns one, a function run on one, a global that holds one", () => {
  const wide = `var z = ${INC};\nz.addQuery('active', false);\nz.deleteMultiple();`;
  const own = `var gr = ${INC};\n`;
  const other = `x.query('actve', false);\n${EACH}`;
  const held = `Held.query('actve', false);\n${EACH}`;
  for (const [script, es] of [
    // A class whose instance is, or has for its prototype, a record made elsewhere.
    [`${own}class M {\n  constructor() {\n    return gr;\n  }\n}\nvar x = new M();\n${other}`, "es2021"],
    [`${own}class M {\n  constructor(r) {\n    return r;\n  }\n}\nclass N extends M {}\nvar x = new N(gr);\n${other}`, "es2021"],
    [`${own}function M() {}\nM.prototype = gr;\nvar x = new M();\n${other}`],
    [`${own}function M() {}\nvar p = M;\np.prototype = gr;\nvar x = new M();\n${other}`],
    [`${own}var M = Class.create();\nM.prototype = Object.extendsObject(gr, {});\nvar x = new M();\n${other}`],
    [`${own}var x = { __proto__: gr };\n${other}`],
    [`${own}var x = {};\nObject.setPrototypeOf(x, gr);\n${other}`],
    // Its prototype written where its name is not, or under a name the analyzer cannot read.
    [`${own}function M() {}\nnew M().constructor[A4S.params.k] = gr;\nvar x = new M();\n${other}`],
    [`${own}function M() {}\nnew M().constructor.prototype = gr;\nvar x = new M();\n${other}`],
    [`${own}function M() {}\nM.set = function () {\n  this.prototype = gr;\n};\nM.set();\nvar x = new M();\n${other}`],
    [`${own}function M() {\n  arguments.callee.prototype = gr;\n}\nnew M();\nvar x = new M();\n${other}`],
    [`${own}function M() {}\nvar x = new M();\nx[A4S.params.k] = gr;\n${other}`],
    [`${own}function M() {}\nvar p = {};\nM.prototype = p;\np[A4S.params.k] = gr;\nvar x = new M();\n${other}`],
    [`${own}function M() {}\nglobal.M = function () {\n  return gr;\n};\nvar x = new M();\n${other}`],
    [`${own}function M() {\n  return this;\n}\nvar x = M.call(gr);\n${other}`],
    // A constructor that returns what another one makes; a script include's class given a record for its prototype.
    [`${own}function A() {\n  return gr;\n}\nfunction M() {\n  return new A();\n}\nvar x = new M();\n${other}`],
    [`${own}AcmeUtil.prototype = gr;\nfunction use(x) {\n  x.query('actve', false);\n}\nuse(new AcmeUtil());\n${EACH}`],
    // A parameter changed through arguments, a method put on the record.
    [`${own}function use(r) {\n  arguments[0] = gr;\n  r.query('actve', false);\n}\nuse({});\n${EACH}`],
    [`${own}var o = {\n  query: function () {},\n  run: function () {\n    this.query('actve', false);\n  },\n};\ngr.run = o.run;\ngr.run();\n${EACH}`],
    // A global written in any way.
    [`${own}({ a: global.Held } = { a: gr });\n${held}`, "es2021"],
    [`${own}[global.Held] = [gr];\n${held}`, "es2021"],
    [`${own}for (global.Held of [gr]) gs.info('x');\n${held}`, "es2021"],
    [`${own}global[A4S.params.k] = gr;\n${held}`],
    [`${own}Object.assign(global, { Held: gr });\n${held}`],
    [`${own}Object['as' + 'sign'](global, { Held: gr });\n${held}`],
    [`${own}var assign = Object.assign;\nassign(global, { Held: gr });\n${held}`],
    [`${own}Held = gr;\nglobal.${held}`],
    [`${own}function set() {\n  Held = gr;\n}\nset();\nglobal.${held}`],
    [`${own}Object.defineProperty(global, 'Held', { value: gr });\n${held}`],
    [`${own}global.JSON.parse = function () {\n  return gr;\n};\nvar x = JSON.parse('1');\n${other}`],
  ])
    assert.ok(kb(judge(script, es ? { es } : {})).includes(UNREAD[0]), script);
  for (const script of [
    `function Make() {\n  return ${INC};\n}\nvar gr = new Make();\ngr.query('actve', false);\n${EACH}`,
    `var gr = ${INC};\nvar o = {\n  query: function () {},\n  run: function () {\n    this.query('actve', false);\n  },\n};\no.run.call(gr);\n${wide}`,
    `global.Held = ${INC};\nglobal.Held.query('actve', false);\n${wide}`,
    `var gr = A4S.params.x ? new x_acme.Db() : ${INC};\ngr.query('actve', false);\n${EACH}`,
  ])
    assert.ok(kb(judge(script)).includes(UNREAD[0]), script);
});

test("FIX-198: the query() of a class is its own where it inherits it, and a template's tag runs a record's", () => {
  const wide = on("gr.addQuery('active', false);\ngr.deleteMultiple();");
  const run = (script) => judge(script, { es: "es2021" });
  const inherits =
    "class A {\n  query(a) {\n    return a;\n  }\n}\nclass B extends A {\n  go() {\n    return this.query('Some text', 1);\n  }\n}\nnew B().go();";
  assert.deepEqual(kb(run(`${inherits}\n${wide}`)), []);
  assert.deepEqual(kb(run(`${inherits.replace("query(a)", "ask(a)").replace("Some text", "active")}\n${wide}`)), UNREAD);
  for (const script of [on(`gr.query\`actve=false\`;\n${EACH}`), handed(`gr.query\`actve=false\`;\n  ${EACH}`)])
    assert.deepEqual([...new Set(kb(run(script)))], UNREAD, script);
});

test("FIX-198: a name set in what may not run, a template's tag or a parameter's default", () => {
  const run = (body) => [...new Set(kb(judge(body, { es: "es2021" })))];
  const row = (body) => run(on(`${body}\ngr.addQuery(f, 1);\n${ROW}`));
  assert.deepEqual(row("var f, g = 1;\ng ||= (f = 'active');"), UNREAD);
  assert.deepEqual(row("var f, g;\ng = (f = 'active');"), []);
  const tag = (list, name) =>
    run(on(`function change(parts, list) {\n  list[0] = 'actve';\n}\nvar fs = ${list};\nchange\`\${fs}\`;\ngr.addQuery(${name}, 1);\n${ROW}`));
  assert.deepEqual(tag("['active']", "fs[0]"), UNREAD);
  assert.deepEqual(tag("[{ f: 'active' }]", "fs[0].f"), UNREAD);
  const close = (param, args) => run(`function close(value, ${param}) {\n  ${on(`gr.addQuery(f, value);\n${ROW}`)}\n}\nclose(${args});`);
  assert.deepEqual(close("f = 'number'", "'x'"), []);
  assert.deepEqual(close("f = 'number'", "'x', undefined"), []);
  assert.deepEqual(close("f = 'numbr'", "'x', 'number'"), FIELD);
  assert.deepEqual(close("f = 'number'", "'x', null"), UNREAD);
  const all = (args) => run(on(`function where(o = { f: 'active' }) {\n  gr.addQuery(o.f, 1);\n}\nwhere(${args});\n${ROW}`));
  assert.deepEqual(all(""), []);
  assert.deepEqual(all("{ f: 'actve' }"), FIELD);
});

test("FIX-198: a function of the script's own under a GlideMultiple class's name is that one only while nothing else is written there", () => {
  const ns = "var ns = {\n  GlideMultipleDelete: function () {\n    return { addQuery: function () {}, execute: function () {} };\n  },\n};";
  const use = "var m = ns.GlideMultipleDelete('incident');\nm.addQuery('actve', false);\nm.execute();";
  assert.deepEqual(kb(judge(`${ns}\n${use}`)), []);
  for (const change of [
    "ns.GlideMultipleDelete = GlideMultipleDelete;",
    "function change(o) {\n  o.GlideMultipleDelete = GlideMultipleDelete;\n}\nchange(ns);",
  ])
    assert.deepEqual([...new Set(kb(judge(`${ns}\n${change}\n${use}`)))], FIELD, change);
});

test("FIX-198: a get() whose arguments are spread is not read on a write of one row", () => {
  assert.deepEqual(kb(judge(on("if (gr.get(...[A4S.params.field, 1])) gr.deleteRecord();"), { es: "es2021" })), UNREAD);
});

test("FIX-198: a null condition selects no row by a value: a write tied to another query keeps its verdict", () => {
  // The ids are read from `a`, whose null condition names no value of `b`.
  const tie = (condition) =>
    `var b = new GlideRecord('incident');\nb.addQuery('active', '!=', A4S.params.x);\nb.query();\nif (b.next()) gs.info(b.getValue('number'));\nvar a = ${INC};\na.${condition};\na.deleteMultiple();`;
  assert.deepEqual(kb(judge(tie("addNullQuery('assigned_to')"))), []);
  assert.ok(kb(judge(tie("addQuery('number', b.number)"))).includes(UNREAD[0]));
});

test("FIX-198: an object given to Object.assign() to write into is changed", () => {
  const verdict = judge(`var v = { stat: 7 };\nObject.assign(v, { state: 7 });\n${updateMultiple("v")}`);
  assert.deepEqual(kb(verdict), [], "not read, a gap (SECURITY.md), and nothing said of a key it may no longer have");
});

test("FIX-198: of several objects put together only the names are judged: a later one may replace a value", () => {
  assert.deepEqual(kb(judge(`var v = { state: 'Closed' };\n${updateMultiple("Object.assign({}, v, { state: 7 })")}`)), []);
});

test("FIX-198: a record the analyzer does not follow is reached by the write of a row of one that is handed on", () => {
  const script = (handed) =>
    `function find() {\n  return this.record;\n}\nvar x = find();\nx.addQuery('Assigned to', 1);\nx.query();\nx.next();\nvar gr = ${INC};\n${handed}\nif (gr.get('number', 'INC0010001')) gr.deleteRecord();`;
  assert.ok(kb(judge(script("this.record = gr;"), { kb: false })).length > 0);
  assert.deepEqual(kb(judge(script("gs.info('x');"), { kb: false })), []);
});

test("FIX-198: the finding on a name it cannot read tells the way out", () => {
  const [finding] = judge(on(`gr.addQuery(A4S.params.field, 1);\n${ROW}`)).findings.filter((f) => f.rule === "KB-UNREAD-CONDITION");
  assert.match(finding.fix, /isValidField\(f\).*plain variable/);
});

// What the KB rules knowingly leave (SECURITY.md): each passes once the write is approved.
const GAPS = [
  ["an object of values that a second variable holds", `var v = { stat: 7 };\nvar u = v;\n${updateMultiple("u")}`, "only an object in one variable is read"],
  ["an object of values that the script changes", `var v = {};\nv.stat = 7;\n${updateMultiple("v")}`, "only an object nothing changes is read"],
  [
    "a condition method bound to its record, a write of one row",
    on(`var add = gr.addQuery.bind(gr);\nadd(A4S.params.field, 1);\n${ROW}`),
    "on a write of one row only a condition's field's name is judged",
  ],
  ...["x.query('actve', false);", "x.addQuery('actve', false);\ngr.query();"].map((run) => [
    `a literal object given a record for its prototype under a name the analyzer cannot read: ${run}`,
    on(`var x = {};\nx[A4S.params.key] = gr;\n${run}\n${EACH}`),
    "the value model takes a literal for no record, in the direct form too",
  ]),
  [
    "an instance of a script include's class given a record for its prototype",
    on("AcmeUtil.prototype = gr;\nvar x = new AcmeUtil();\nx.query('actve', false);\ngr.addQuery('active', false);\ngr.deleteMultiple();"),
    "the value model takes the instance for no record, in the direct form too; handed to a function it is refused",
  ],
];
for (const [name, script, why] of GAPS) {
  test(`known gap of FIX-198 (not refused): ${name}`, () => assert.deepEqual([kb(judge(script)), blocks(judge(script))], [[], []], why));
}

// ---------------------------------------------------------------------------------------
// The names that reach a use, against what the script gives it when it runs.

/** Numbers below `n` in an order the seed gives (mulberry32). */
function randomOf(seed) {
  let state = seed;
  return (n) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

/** Changes of a list, an object or a function's constant that no assignment to it by its name shows. */
const HIDDEN = [
  "O.find(function () { return true; }).f = 'x2';",
  "O.reduce(function (a) { a.f = 'x2'; return a; });",
  "O.filter(function () { return true; })[0].f = 'x2';",
  "JSON.stringify(O, function (k, v) { if (v && v.f) v.f = 'x2'; return v; });",
  "(function (s, l) { l[0].f = 'x2'; })`${O}`;",
  "(function (s, l) { l.pop(); })`${L}`;",
  "L.forEach(function () { arguments[2][1] = 'x2'; });",
  "U.set = function (k, v) { this[k] = v; }; U.set('F', 'x2');",
];
/** A generator of small scripts that write `f` and `g` on many paths and read them, lists, objects and defaults in `r.addQuery(value, id)`. */
function scriptOf(seed) {
  const rnd = randomOf(seed);
  let id = 0;
  const value = () => ["f", "g", `(maybe() ? 'n${rnd(9)}' : 'm${rnd(9)}')`][rnd(7)] ?? `'n${rnd(9)}'`;
  const name = () => (rnd(4) ? "f" : "g");
  const use = (what) => `r.addQuery(${what}, ${id++});`;
  const some = (depth, inner) => Array.from({ length: 1 + rnd(4) }, () => one(depth, inner)).join(" ");
  const one = (depth, inner) => {
    const kind = rnd(depth > 3 ? 5 : 38);
    if (kind < 2) return `${name()} = ${value()};`;
    if (kind < 4) return use(name());
    if (kind === 4) return inner && rnd(2) ? "if (maybe()) return;" : `${name()} = ${value()};`;
    const body = () => some(depth + 1, inner);
    switch (kind) {
      case 5:
      case 6:
        return `if (maybe()) { ${body()} } else { ${body()} }`;
      case 7:
        return `for (var i${depth} = 0; i${depth} < 2; i${depth}++) { ${body()} if (maybe()) continue; ${body()} }`;
      case 8:
        return `for (${name()} = ${value()}; maybe(); ) { ${body()} if (maybe()) break; }`;
      case 9:
        return `try { ${body()} fail(); ${body()} } catch (e) { ${body()} }`;
      case 10:
        return `switch (pick()) { case 0: ${body()} case 1: ${body()} default: ${body()} }`;
      case 11:
        return `do { ${body()} } while (maybe());`;
      case 12:
        return inner ? use(name()) : rnd(4) ? `helper(${value()});` : "helper();";
      case 13:
        return `if (${["!f", "f == null", "typeof f === 'undefined'"][rnd(3)]}) ${rnd(3) ? `f = ${value()};` : `{ ${body()} }`} ${use("f")}`;
      case 14:
        return `if (${["f", "f != null", "f && maybe()", "maybe() || f"][rnd(4)]}) { ${body()} ${use("f")} }`;
      case 15:
        return `if (${["L.indexOf(f) < 0", "L.indexOf(f) === -1 || maybe()", "!L.includes(f)", "L.indexOf(f) > 0"][rnd(4)]}) { f = ${value()}; } else { ${rnd(3) ? "" : one(depth + 1, inner)} ${use("f")} }`;
      case 16:
        return `do { if (L.indexOf(f) < 0) break; ${rnd(3) ? "" : one(depth + 1, inner)} ${use("f")} } while (maybe());`;
      case 17:
        return `for (var k${depth} = 0; k${depth} < O.length; k${depth}++) { ${rnd(3) ? "" : body()} ${use(`O[k${depth}].f`)} ${use(`P[k${depth}][0]`)} }`;
      case 18:
        return `O.forEach(function (c) { ${use("c.f")} ${rnd(12) ? "" : "c.f = 'z';"} });`;
      case 19:
        return `var c${depth} = O[${rnd(2)}]; ${use(`c${depth}.f`)} ${rnd(12) ? "" : `c${depth}.f = 'y';`}`;
      case 20:
        return `f = pickName();`;
      case 21:
        return `f = f || ${value()}; ${use("f")}`;
      case 22:
        return `var h; ${rnd(2) ? "h = 'n1';" : ""} if (maybe()) { h = 'n2'; } else ${rnd(2) ? "{ h = 'n3'; }" : "g = h;"} ${use("h")}`;
      case 23:
        return `for (var j${depth} = L.length - 1; j${depth} >= 0; j${depth}--) { ${use(`L[j${depth}]`)} } ${use(`L[j${depth}]`)} ${use("C.D.E")} ${use("U.F")}`;
      case 24:
        return `(function (o) { for (var key in o) ${use("key")} ${rnd(8) ? "" : "o.zz = 1;"} for (key in o) ${use("key")} })({ n1: 1, n2: 2 });`;
      // An index that stays in its list, or that a start, a step or a test lets past it.
      case 25:
      case 26: {
        const w = rnd(5) ? `w${id}` : "w";
        const start = ["0", "0", "0", "0", "0", "1", "-1", "L.length - 1"][rnd(8)];
        const step = [`${w}++`, `${w}++`, `${w} += 1`, `${w} += 2`, `${w}--`][rnd(5)];
        const bounds = ["< L.length", "< L.length", "<= L.length - 1", "<= L.length", "!= L.length", "!= L.length", "< 2", "< 3", "< M.length", ">= 0", "> -1"];
        const tested = `${w} ${bounds[rnd(11)]}`;
        const written = ["", "", "", ` && ${w}++ < 5`, ` && (${w} = ${rnd(3)}) < 5`, " && maybe()", " && maybe()"][rnd(7)];
        const read = `${rnd(4) ? "" : `if (${w} < L.length${rnd(4) ? "" : ` && ++${w}`}) `}${use(`${rnd(3) ? "L" : "M"}[${w}]`)}`;
        const inside = `maybe(); ${rnd(3) ? "" : body()} ${rnd(5) ? "" : `if (maybe()) ${step};`} ${read} ${rnd(5) ? "" : `while (maybe()) { ${read} ${step}; }`}`;
        if (rnd(2)) return `for (var ${w} = ${start}; ${tested}${written}; ${step}) { ${inside} } ${rnd(4) ? "" : use(`L[${w}]`)}`;
        return `var ${w} = ${start}; while (${tested}${written}) { ${inside} ${rnd(3) ? step : `g = L[${w}++]`}; }`;
      }
      case 27:
        return `${rnd(2) ? "M" : "L"}.forEach(function (x, j) { ${rnd(4) ? "" : "j++;"} ${use("L[j]")} });`;
      case 28:
        return `(function (d = ${value()}) { ${use("d")} })(${["", "undefined", value(), "null"][rnd(4)]});`;
      case 29:
        return `f = early(maybe()); ${use("f")}`;
      case 30:
        return `(function (p) { if (L.indexOf(p) < 0) return; ${["", "arguments[0] = 'v1';", "(function (a) { a[0] = 'v2'; })(arguments);"][rnd(3)]} ${use("p")} })(${value()});`;
      case 31:
        return `${use("T.n")} ${rnd(6) ? "" : "g = T + '';"} ${use("T.n")}`;
      // A function that calls itself, with a length or a list of its own or of all its runs.
      case 35:
      case 36: {
        const x = id;
        const [n, l] = [rnd(2) ? "S" : `n${x}`, rnd(3) ? "l" : "R"];
        const set = `${n === "S" ? "" : "var "}${n} = ${l}.length;`;
        const again = `if (k && maybe()) w${x}([${["'r1'", "'r1', 'r2'", "'r1', 'r2', 'r3'"][rnd(3)]}], 0);`;
        const between = ["", "", `if (!${n}) return;`, "maybe();", again][rnd(5)];
        const body = `${rnd(2) ? again : ""} ${use(`${l}[i]`)}`;
        const loop = [
          `for (var i = 0; i < ${n}; i++) { ${body} }`,
          `var i = 0; while (i < ${n}) { ${body} i++; }`,
          `var i = ${n} - 1; while (i >= 0) { ${body} i--; }`,
          `if (${n} > 0) { for (var i = 0; i !== ${n}; i++) { ${body} } }`,
          `for (var i = 0; i < ${l}.length; i++) { ${body} }`,
        ][rnd(5)];
        const inner = rnd(4) ? `${set} ${between} ${loop}` : `(function () { ${set} ${between} ${loop} })();`;
        return `function w${x}(l, k) { ${l === "R" ? "R = l;" : ""} ${rnd(5) ? "" : "if (maybe()) "}${inner} } w${x}(['r4', 'r5'], 1); w${x}(['r6'], 1);`;
      }
      // Lists of several lengths, and a length or an index kept from another turn or call.
      case 32:
      case 33:
      case 34: {
        const x = id;
        const length = ["l.length", `n${x}`, `n${x}`, "N", "K.length"][rnd(5)];
        const start = [`var i = 0, n${x} = l.length;`, `var i = 0; if (!N) N = l.length; var n${x} = N;`, `var i = 0; N = l.length; var n${x} = l.length;`][
          rnd(3)
        ];
        const loop = `${start} ${rnd(4) ? "" : "keep(['v4']);"} for (${rnd(3) ? "" : `i = ${length} - 1`}; i >= 0 && i < ${length}; ${rnd(3) ? "i++" : "i--"}) { ${rnd(6) ? "" : "keep(['v4']);"} ${use("l[i]")} ${use("K[i]")} }`;
        if (rnd(2)) return `[['v1', 'v2'], ['v5']].forEach(function (l) { ${loop} });`;
        return `var i${x} = 0; for (var o${x} of [{ a: ['v6', 'v7'] }, { a: ['v8'] }]) { ${rnd(2) ? `if (maybe()) i${x} = o${x}.a.length - 1;` : ""} ${use(`o${x}.a[i${x}]`)} ${rnd(2) ? `i${x} = o${x}.a.length - 1;` : ""} (function (l) { ${loop} })(o${x}.a); }`;
      }
      default:
        return `(function (p) { ${rnd(2) ? "f = p;" : use("p")} })(${value()});`;
    }
  };
  const partly = rnd(2) ? "if (maybe()) return 'n4'; return 'n5';" : "if (maybe()) { return 'n4'; }";
  const change = [
    "",
    "",
    "",
    "L.push('x9');",
    "P[1][0] = 'x8';",
    "C.D.E = 'x7';",
    "var Q = O; Q[0].f = 'x6';",
    "U.F = 'x5';",
    "O[A] = { f: 'x4' };",
    ...HIDDEN,
  ][rnd(9 + HIDDEN.length)];
  const before = rnd(2) ? change : "";
  const early = rnd(2) ? "if (x) return; return 'n7';" : "try { return 'n7'; } finally { if (x) return; }";
  return `var r = new GlideRecord('incident'); var f${rnd(3) ? " = 'a0'" : ""}, g = 'b0', A = 1, L = ['n1', 'n2'], M = ${rnd(2) ? "['n3', 'n4', 'n5']" : "['n6']"}, T = { n: 'n8'${rnd(2) ? "" : ", toString: function () { this.n = 'x3'; return ''; }"} }, O = [{ f: 'n1' }, { f: 'n2' }], P = [['n1'], ['n2']], C = Object.freeze({ D: { E: 'n1' } }); var N, S, R, K; function keep(x) { K = x; } keep(['v3', 'v9']); function U() {} U.F = 'n3'; ${before} function pickName() { ${partly} } function early(x) { ${early} } ${before ? "" : change} function helper(p) { ${some(2, true)} ${use("p")} } ${some(0, false)} ${use("f")} ${use("g")}`;
}

test("FIX-198: every name a variable gives a use when the script runs is among those read for it", () => {
  let uses = 0;
  let known = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const code = scriptOf(seed);
    const source = createSource(code);
    const args = new Map();
    const names = new Map();
    const calls = runs();
    const reads = conditions();
    const spy = {
      name: "spy",
      enter: {
        CallExpression(node) {
          if (node.callee.property?.name === "addQuery") args.set(node.arguments[1].value, node.arguments[0]);
        },
      },
      finish(ctx) {
        const reader = reads.reader(
          ctx,
          () => "unknown",
          calls,
          () => undefined,
        );
        for (const [id, arg] of args) names.set(id, reader.names(arg));
      },
    };
    walk(parseSource(source).program, [composeRules("names", [calls.rule, reads.rule, spy])], { source });
    const next = randomOf(-seed);
    const flip = () => next(2) === 0;
    const run = new Function("GlideRecord", "maybe", "fail", "pick", code);
    for (let round = 0; round < 25; round++) {
      let fuel = 200;
      const spend = () => {
        if (fuel-- <= 0) throw new RangeError("out of fuel");
      };
      const seen = (value, id) => {
        spend();
        const read = names.get(id);
        uses++;
        if (!read.open) known++;
        assert.ok(read.open || read.names.has(value), `use ${id} got ${value}, read as ${[...read.names]}: ${code}`);
      };
      try {
        run(
          class {
            addQuery = seen;
          },
          () => (spend(), flip()),
          () => {
            if (flip()) throw new TypeError("failed");
          },
          () => next(3),
        );
      } catch (error) {
        if (!(error instanceof RangeError) && !(error instanceof TypeError)) throw error;
      }
    }
  }
  assert.ok(uses > 5_000 && known > uses / 5, `${known} of ${uses} uses are known`);
});

// ---------------------------------------------------------------------------------------
// The cost.

const lines = (n, line) => Array.from({ length: n }, (_, i) => line(i)).join("\n");
const LINEAR = {
  "objects of a list": (n) =>
    on(
      `var cs = [${lines(n, () => "{ f: 'active', v: 1 },")}];\n${lines(n, (i) => `cs.forEach(function (c${i}) { gr.addQuery(c${i}.f, c${i}.v); });`)}\n${ROW}`,
    ),
  "loops over a list": (n) => on(`var cs = [{ f: 'active' }];\n${lines(n, () => "for (var i = 0; i < cs.length; i++) gr.addQuery(cs[i].f, 1);")}\n${ROW}`),
  "branches that write a name, and its tests": (n) =>
    on(
      `var f;\n${lines(n, (i) => `if (A4S.params.x${i}) f = 'active'; else { if (A4S.params.y) f = 'state'; else f = 'number'; }\nif (!f) f = 'number';\nif (['active'].indexOf(f) >= 0) gr.addQuery(f, 1);`)}\n${ROW}`,
    ),
  "calls of an object's own GlideMultipleDelete": (n) =>
    `var ns = { GlideMultipleDelete: function () { return { addQuery: function () {} }; } };\n${lines(n * 4, () => "ns.GlideMultipleDelete('x').addQuery('a', 1);")}`,
  "names set by default": (n) => on(`var f;\n${lines(n * 2, () => "if (A4S.params.x) f = 'active';\nif (!f) f = 'state';\ngr.addQuery(f, 1);")}\n${ROW}`),
  "indexes of a list": (n) =>
    on(
      `var fs = ['active', 'state'];\nvar i = 0;\n${lines(n, () => "while (i < fs.length) {\ngr.addQuery(fs[i], 1);\ni++;\n}\ni = 0;\nfor (var j = 0; j != fs.length; j++) gr.addQuery(fs[j], 1);")}\n${ROW}`,
    ),
  "tests of an index and its uses": (n) =>
    on(
      `var fs = ['active', 'state'];\nfor (var i = 0; ${Array(n).fill("i <= fs.length").join(" && ")}; i++) {\n${lines(n, () => "gr.addQuery(fs[i], 1);")}\n}\n${ROW}`,
    ),
  "lengths set before a loop": (n) =>
    on(`var fs = ['active', 'state'];\n${lines(n, (i) => `var n${i} = fs.length;\nfor (var i = 0; i < n${i}; i++) gr.addQuery(fs[i], 1);`)}\n${ROW}`),
  "members the script writes and classes it makes": (n) =>
    `var o = {};\n${lines(n, (i) => `function M${i}() {}\nM${i}.prototype.go = function () {};\no.k${i} = new M${i}();\nnew M${i}().query('a', 1);`)}\n${on("gr.addQuery('active', 1);\ngr.deleteMultiple();")}`,
  "names of one variable": (n) =>
    on(
      `var f = 'active';\nwhile (A4S.params.y) {\n${lines(n, (i) => `if (A4S.params.x) f = ${i % 2 ? "'state'" : "'active'"};\ngr.addQuery(f, 1);`)}\n}\n${ROW}`,
    ),
  "calls and conditions of a helper": (n) =>
    on(`function where(f) {\n${lines(n, () => "gr.addQuery(f, 1);")}\n}\n${lines(n, () => "where('active');")}\n${ROW}`),
  "callbacks over one list": (n) =>
    on(`var l = [${lines(n, () => "'active',")} 'state'];\n${lines(n, () => "l.forEach(function (f) { gr.addQuery(f, 1); });")}\n${ROW}`),
  "indexes of callbacks over one list": (n) =>
    on(`var l = [${lines(n, () => "'active',")} 'state'];\n${lines(n, () => "l.forEach(function (f, i) { gr.addQuery(l[i], 1); });")}\n${ROW}`),
  "lengths set before many statements": (n) =>
    on(
      `function each(l) {\n${lines(n, (i) => `var n${i} = l.length;\nif (!n${i}) return;\nfor (var i = 0; i < n${i}; i++) gr.addQuery(l[i], 1);`)}\n}\neach(['active']);\neach(['active', 'state']);\n${ROW}`,
    ),
  "members of an object and its writes": (n) =>
    `var v = {\n${lines(n, (i) => `k${i}: 1,`)}\n};\n${lines(n, () => "new GlideQuery('incident').where('active', 1).update(v);")}`,
  "records handed to a helper": (n) =>
    `function drop(r) {\n  r.deleteRecord();\n}\n${lines(n, (i) => `var g${i} = ${INC};\ng${i}.addQuery(A4S.params.f, 1);\ng${i}.query();\nif (g${i}.next()) drop(g${i});`)}`,
  "queries of other objects": (n) =>
    `var o = {\n${lines(n, (i) => `m${i}: function () { this.query('a', 1); m.call(this, 1); },`)}\nquery: function () {} };\n${on("gr.addQuery('active', 1);\ngr.deleteMultiple();")}`,
  "GlideMultiple records of one variable": (n) => `var m;\n${lines(n, () => "m = GlideMultipleDelete('incident');\nm.addQuery('active', 1);\nm.execute();")}`,
  "steps of an encoded query": (n) => on(`var q = 'active=1';\n${lines(n, () => "q = q + '^number=' + A4S.params.x;\ngr.addEncodedQuery(q);")}\n${ROW}`),
};
for (const [what, script] of Object.entries(LINEAR)) {
  test(`FIX-198: the cost stays linear in the ${what}`, () => {
    for (const options of [{}, { kb: false }]) assertLinear((text) => judge(text, options), script, [150, 1_200], 3, what);
  });
}
