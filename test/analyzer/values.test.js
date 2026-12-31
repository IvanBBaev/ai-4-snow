import { test } from "node:test";
import assert from "node:assert/strict";
import { createSource, parseSource } from "../../build/analyzer/index.js";
import { analyzeScopes } from "../../build/analyzer/scope.js";
import { aliasedGlobalName, createValues, describeValue, globalName, MAX_UNION, mayBeOther, UNKNOWN } from "../../build/analyzer/values.js";

// The abstract value of the last statement's expression, rendered with describeValue.
const valueOfLast = (script, options) => {
  const parsed = parseSource(createSource(script));
  assert.ok(parsed.ok, "the script must parse");
  const scopes = analyzeScopes(parsed.program);
  const values = createValues(scopes, options);
  const last = parsed.program.body[parsed.program.body.length - 1];
  return values.valueOf(last.expression).map(describeValue);
};

test("GR: GlideRecord, GlideRecordSecure and GlideAggregate with a literal table", () => {
  assert.deepEqual(valueOfLast("new GlideRecord('incident')"), ["GR{GlideRecord,incident}"]);
  assert.deepEqual(valueOfLast("new GlideRecordSecure('task')"), ["GR{GlideRecordSecure,task}"]);
  assert.deepEqual(valueOfLast("new GlideAggregate('incident')"), ["GR{GlideAggregate,incident}"]);
  assert.deepEqual(valueOfLast("new global.GlideRecord('incident')"), ["GR{GlideRecord,incident}"]);
});

test("GR: the table comes from a const-propagated string variable, else ?", () => {
  assert.deepEqual(valueOfLast("var t = 'inc' + 'ident'; var gr = new GlideRecord(t); gr"), ["GR{GlideRecord,incident}"]);
  assert.deepEqual(valueOfLast("var t = input(); new GlideRecord(t)"), ["GR{GlideRecord,?}"]);
  assert.deepEqual(valueOfLast("new GlideRecord()"), ["GR{GlideRecord,?}"]);
  assert.deepEqual(valueOfLast("var t = 'a'; t += 'b'; new GlideRecord(t)"), ["GR{GlideRecord,a}", "GR{GlideRecord,?}"]);
});

test("GR: a shadowed class name is not the platform class", () => {
  assert.deepEqual(valueOfLast("function GlideRecord() {} new GlideRecord('incident')"), ["?"]);
});

test("a variable named arguments holds what its definitions write (META-WRAPPER-INTERNAL voids the script's types instead)", () => {
  assert.deepEqual(valueOfLast("var arguments = new GlideRecord('incident'); arguments"), ["GR{GlideRecord,incident}"]);
});

test("union types: a binding written several times holds every value", () => {
  assert.deepEqual(valueOfLast("var gr = new GlideRecord('incident'); if (x) gr = new GlideAggregate('task'); gr"), [
    "GR{GlideRecord,incident}",
    "GR{GlideAggregate,task}",
  ]);
  assert.deepEqual(valueOfLast("var t = c ? 'a' : 'b'; new GlideRecord(t)"), ["GR{GlideRecord,a}", "GR{GlideRecord,b}"]);
  assert.deepEqual(valueOfLast("var o = x || []; o"), ["?", "Plain"]);
  assert.deepEqual(valueOfLast("var never; never"), ["?"]);
});

test("union types: unions above MAX_UNION collapse to ?", () => {
  const branches = Array.from({ length: MAX_UNION + 1 }, (_, i) => `if (c) t = 't${i}';`).join(" ");
  assert.deepEqual(valueOfLast(`var t; ${branches} t`), ["?"]);
});

test("union types: beside the helper's records in doubt or taken the unknown value takes no place, and past the bound a taken form's go first (FIX-142, FIX-197)", () => {
  const choice = (n) => Array.from({ length: n }, (_, i) => `'t${i}'`).reduceRight((rest, table, i) => `c${i} ? ${table} : ${rest}`);
  const records = (mark, n) => [...Array.from({ length: n }, (_, i) => `GR{\`\`${mark}:GlideRecord,t${i}}`), "?"];
  assert.deepEqual(valueOfLast(`var t = A4S.table; t(${choice(MAX_UNION)})`), records("taken", MAX_UNION));
  assert.deepEqual(valueOfLast(`var api = A4S; var self = this; api.table(${choice(MAX_UNION)})`), records("doubted", MAX_UNION));
  const tags = Array.from({ length: MAX_UNION }, (_, i) => `A4S.table\`t${i}\``).reduceRight((rest, tag, i) => `c${i} ? ${tag} : ${rest}`);
  assert.deepEqual(valueOfLast(`h[k] = function () {}; ${tags}`).sort(), records("doubted", MAX_UNION).sort());
  const calls = (n, last = "") =>
    [...Array.from({ length: n }, (_, i) => `t('t${i}')`), ...(last ? [last] : [])].reduceRight((rest, call, i) => `c${i} ? ${call} : ${rest}`);
  assert.deepEqual(valueOfLast(`var t = A4S.table; ${calls(MAX_UNION + 1)}`).sort(), records("taken", MAX_UNION).sort());
  const kept = valueOfLast(`var api = A4S; var self = this; var t = A4S.table; ${calls(MAX_UNION, "api.table('syslog')")}`);
  assert.deepEqual(kept.sort(), [...records("taken", MAX_UNION - 1), "GR{``doubted:GlideRecord,syslog}"].sort());
  // Without such a record the unknown value takes its place, as before.
  assert.deepEqual(valueOfLast(`c ? A4S.table(${choice(MAX_UNION)}) : f()`), ["?"]);
  // A choice of more records of any other form than a union holds is the unknown value, no record; that value
  // keeps the records for the rules that ask for them (FIX-242, record-crowd.test.js).
  const made = Array.from({ length: MAX_UNION + 1 }, (_, i) => `new GlideRecord('x_kg_t${i}')`);
  assert.deepEqual(valueOfLast(made.reduceRight((rest, record, i) => `c${i} ? ${record} : ${rest}`)), ["?"]);
  // A doubted record beside the same record marked only as one that may be another value is that record (review round 2).
  assert.deepEqual(valueOfLast("var hooks = {}; hooks[k] = function () {}; var api = A4S; c ? api.table('t0') : A4S.table`t0`"), ["GR{``GlideRecord,t0}", "?"]);
  // Where the other values fill the bound, a taken helper's records go and the unknown value takes a place again:
  // the union collapses where it did before the marks, and the first records come back beside it (review round 2).
  const long = Array.from({ length: 18 }, (_, i) => (i === 2 ? `t('t${i}')` : `api.table('t${i}')`)).reduceRight(
    (rest, call, i) => `c${i} ? ${call} : ${rest}`,
  );
  assert.deepEqual(valueOfLast(`var api = A4S; var t = A4S.table; ${long}`), ["GR{``GlideRecord,t0}", "?"]);
});

test("GQ: the chain of calls on a GlideQuery", () => {
  assert.deepEqual(valueOfLast("new GlideQuery('incident')"), ["GQ{incident}"]);
  assert.deepEqual(valueOfLast("new GlideQuery('incident').where('active', true).deleteMultiple()"), ["GQ{incident.where.deleteMultiple}"]);
  assert.deepEqual(valueOfLast("var q = new GlideQuery('task'); q.where('x', 1).select()"), ["GQ{task.where.select}"]);
});

test("a tagged template's value is its tag's call's, with the template's text as the first argument (FIX-108)", () => {
  assert.deepEqual(valueOfLast("A4S.table`incident`"), ["GR{``GlideRecord,incident}"]);
  assert.deepEqual(valueOfLast("(A4S?.table)`incident`"), ["GR{``GlideRecord,incident}"]);
  assert.deepEqual(valueOfLast("var gr = A4S.table`incident`; gr"), ["GR{``GlideRecord,incident}"]);
  assert.deepEqual(valueOfLast("A4S.table`inci\\x64ent`"), ["GR{``GlideRecord,incident}"]);
  assert.deepEqual(valueOfLast("GlideQuery.parse`incident`"), ["GQ{``incident}"]);
  assert.deepEqual(valueOfLast("gs.getUser``"), ["User{``}"]);
  assert.deepEqual(valueOfLast("gs.getSession``"), ["Session{``}"]);
  assert.deepEqual(valueOfLast("new GlideRecord('incident').getElement`caller_id`"), ["Element{``incident,caller_id}"]);
});

test("what a tag returns is marked, and so is what is read from it; a call's value is not (FIX-108)", () => {
  assert.deepEqual(valueOfLast("var gr = A4S.table`incident`; gr.caller_id.manager"), ["Element{``incident,caller_id.manager}"]);
  assert.deepEqual(valueOfLast("A4S.table`incident`.getElement('caller_id.manager')"), ["Element{``incident,caller_id.manager}"]);
  assert.deepEqual(valueOfLast("A4S.table`incident`.caller_id.getRefRecord()"), ["GR{``GlideRecord,?}"]);
  assert.deepEqual(valueOfLast("A4S.table('incident').caller_id.getRefRecord``"), ["GR{``GlideRecord,?}"]);
  // A tag's record and a call's are two values, and so are their fields, also in a variable that depends on itself.
  assert.deepEqual(valueOfLast("var a = new GlideRecord('incident').x, b; while (f()) { a = b; b = f() ? a : A4S.table`incident`.x.y; } a"), [
    "Element{incident,x}",
    "?",
    "Element{``incident,x.y}",
  ]);
  assert.deepEqual(valueOfLast("var gr = f() ? A4S.table`incident` : A4S.table('incident'); gr"), ["GR{``GlideRecord,incident}", "GR{GlideRecord,incident}"]);
  assert.equal(mayBeOther({ kind: "GR", class: "GlideRecord", table: "incident", tagged: true }), true);
  assert.equal(mayBeOther({ kind: "GR", class: "GlideRecord", table: "incident" }), false);
  assert.equal(mayBeOther(UNKNOWN), false);
});

test("a template with ${…} or an invalid escape gives its tag a value the analyzer cannot read (FIX-108)", () => {
  assert.deepEqual(valueOfLast("A4S.table`inci${x}dent`"), ["GR{``GlideRecord,?}"]);
  assert.deepEqual(valueOfLast("A4S.table`${'incident'}`"), ["GR{``GlideRecord,?}"]);
  assert.deepEqual(valueOfLast("A4S.table`\\u`"), ["GR{``GlideRecord,?}"]);
  assert.deepEqual(valueOfLast("GlideQuery.parse`${x}`"), ["GQ{``?}"]);
  assert.deepEqual(valueOfLast("new GlideRecord('incident').getElement`${x}`"), ["?"]);
  assert.deepEqual(valueOfLast("tag`incident`"), ["?"]);
});

test("GQ: a step run by a tag keeps the table and is marked, as its filter is not read (FIX-108)", () => {
  assert.deepEqual(valueOfLast("new GlideQuery('incident').where`active=1`.select()"), ["GQ{``incident.where``.select}"]);
});

test("a tag's value stays partly unknown where the script may have changed what the tag returns (FIX-108)", () => {
  const typed = ["GR{``GlideRecord,incident}"];
  const helper = "A4S.table`incident`";
  // The script puts a value of its own in a member, or reaches a function that can: the record is in
  // doubt beside the unknown value (FIX-197).
  for (const before of [
    "A4S.table = f;",
    "A4S['table'] = f;",
    "(0, A4S).table = f;",
    "A4S.table ||= f;",
    "var a = A4S, b = a; b.table = f;",
    "(function (o) { o.table = f; })(A4S);",
    "[A4S.table] = [f];",
    "[A4S.table = f] = [];",
    "({ x: A4S.table } = { x: f });",
    "({ ...A4S.table } = f);",
    "[...A4S.table] = f;",
    "for (A4S.table of [f]);",
    "for (A4S.table in f);",
    "Object.assign(A4S, { table: f });",
    "Object['defineProperty'](A4S, 'table', { value: f });",
    "Object['define' + 'Property'](A4S, 'table', { value: f });",
    "Object[A4S.params.m](A4S, 'table', { value: f });",
    "var O = Object; O[A4S.params.m](A4S, 'table', { value: f });",
    "var { assign: put } = Object; put(A4S, { table: f });",
    "var { [A4S.params.m]: put } = {}; put(A4S, { table: f });",
    "Reflect.set(A4S, 'table', f);",
    "A4S.__defineGetter__('table', f);",
    "this[A4S.params.m].set(A4S, 'table', f);",
    "global['Object'].assign(A4S, { table: f });",
    "class K extends f { table = f; }",
    "JSON.parse('[]', f);",
    "JSON.parse(...f);",
    "var read = JSON.parse; read('[]', f);",
    "f(JSON);",
    "f(Object);",
    "f(global);",
    "f(this);",
    "f('assign');",
    "f('Ob' + 'ject'); f(f['Ob' + 'ject']);",
    "f(f[A4S.params.m]);",
    "var { ['as' + 'sign']: put } = f;",
    "Object.extend(A4S, {});",
    "var o = {}; for (o of [A4S]) o.n = f;",
    "(function (o) { o = {}; o.n = f; })(A4S);",
    "var i = 0; i = A4S.params.m; f(f[i]);",
    "var gr = new GlideRecord('incident'); gr.state = f();",
    "var gr = new GlideRecord('incident'); gr.state = A4S.params;",
    // Not a named run parameter, or a text of `gs` that may give back what it is given.
    "var gr = new GlideRecord('incident'); gr.state = A4S.params.states[0];",
    "var gr = new GlideRecord('incident'); gr.state = A4S.params['state'];",
    "var gr = new GlideRecord('incident'); gr.state = A4S.params.states.pop;",
    "var gr = new GlideRecord('incident'); gr.state = A4S.params.states.pop.bind;",
    "var gr = new GlideRecord('incident'); var i = 0; gr.state = A4S.params.states[i];",
    "var gr = new GlideRecord('incident'); gr.state = A4S.params.toSource;",
    "var gr = new GlideRecord('incident'); gr.state = A4S.other.state;",
    "var gr = new GlideRecord('incident'); gr.state = my.params.state;",
    "var gr = new GlideRecord('incident'); gr.state = gs.getProperty('x_acme.state', f);",
    "var gr = new GlideRecord('incident'); gr.state = gs.getProperty(...f);",
    "var gr = new GlideRecord('incident'); gr.state = gs.getSession();",
    "var my = { getUserID: f }; var gr = new GlideRecord('incident'); gr.state = my.getUserID();",
    "with (f) {}",
    // A global of the platform, which the helper and the classes look up when they run.
    "GlideRecord = f;",
    "[GlideRecord] = [f];",
    "for (GlideRecord of [f]);",
    "(function () { GlideRecord = f; })();",
    "MyScriptInclude = f;",
    "sn_ws = f;",
    "gs = f;",
    "var GlideRecord = f;",
    "function GlideQuery() {}",
    "var gs = f;",
  ])
    assert.deepEqual(valueOfLast(`${before} ${helper}`), ["GR{``doubted:GlideRecord,incident}", "?"], before);
  // An ordinary script changes nothing a tag returns.
  for (const before of [
    "var out = {}; out.n = f(); out['m'] = f();",
    "var gr = new GlideRecord('incident'); gr.state = 2; gr.short_description = 'a' + f(); gr.setValue('state', f());",
    "var ids = ['a']; for (var i = 0; i < ids.length; i++) f(ids[i], ids[0]);",
    "Object.keys({}).forEach(function (k) { f(k); });",
    "this.n = 1; global.n = 1;",
    "i = 0; row = f(); var MyUtil = f(); var current = f();",
    "var list = []; list[0] = f(); for (var i = 0; i < 3; i++) list[i] = f();",
    "var gr = new GlideRecord('incident'); gr.caller_id = A4S.params.u; gr.short_description = A4S.params.name; gr.state = A4S.params.row.state; gr.opened_by = gs.getUserID();",
    "var gr = new GlideRecord('incident'); gr.state = gs.getProperty('x_acme.state', A4S.params.state); gr.urgency = gs.getProperty('x_acme.urgency', '2');",
    "f(JSON.stringify(JSON.parse('{}')));",
  ])
    assert.deepEqual(valueOfLast(`${before} ${helper}`), typed, before);
  assert.deepEqual(valueOfLast("A4S.table = f; GlideQuery.parse`incident`"), ["GQ{``incident}", "?"]);
});

test("GQ: the result of a step that the script's own function or value makes is partly unknown once a tag takes part (FIX-108)", () => {
  assert.deepEqual(valueOfLast("GlideQuery.parse`incident`.where('a', 1).selectOne('a').isPresent()"), ["GQ{``incident.where.selectOne.isPresent}"]);
  assert.deepEqual(valueOfLast("GlideQuery.parse`incident`.selectOne('a').map(f).get()"), ["GQ{``incident.selectOne.map.get}", "?"]);
  assert.deepEqual(valueOfLast("new GlideQuery('incident').selectOne('a').orElse`a`"), ["GQ{``incident.selectOne.orElse``}", "?"]);
  assert.deepEqual(valueOfLast("new GlideQuery('incident').selectOne('a').map(f).isPresent``"), ["GQ{``incident.selectOne.map.isPresent``}", "?"]);
  assert.deepEqual(valueOfLast("GlideQuery.parse`incident`.select('a').toArray(5)"), ["GQ{``incident.select.toArray}", "?"]);
  assert.deepEqual(valueOfLast("GlideQuery.parse`incident`.select('a').filter(f).forEach(f)"), ["GQ{``incident.select.filter.forEach}"]);
  assert.deepEqual(valueOfLast("new GlideQuery('incident').select`a`.find(f)"), ["GQ{``incident.select``.find}", "?"]);
  // A query of a tag and one of a call are two values, also in a variable that depends on itself.
  assert.deepEqual(valueOfLast("var q = new GlideQuery('incident'), p; while (f()) { q = p; p = f() ? q : GlideQuery.parse`incident`.where('a', 1); } q"), [
    "GQ{incident}",
    "?",
    "GQ{``incident.where}",
  ]);
  assert.deepEqual(valueOfLast("new GlideQuery('incident').where``.select('a').reduce(f, 0)"), ["GQ{``incident.where``.select.reduce}", "?"]);
});

test("the value of each step of a chain is computed once, for calls and tags, so a long chain stays linear (FIX-108)", () => {
  for (const step of [".where('active', true)", ".where`active`"]) {
    const parsed = parseSource(createSource(`new GlideQuery('incident')${step.repeat(3)}`));
    const values = createValues(analyzeScopes(parsed.program));
    const outer = parsed.program.body[0].expression;
    const inner = (outer.callee ?? outer.tag).object;
    const value = values.valueOf(outer);
    assert.equal(value[0].chain.length, 3);
    assert.equal(values.valueOf(outer), value);
    assert.equal(values.valueOf(inner), values.valueOf(inner));
  }
});

test("Element: a field of a GR, followed through dot-walks", () => {
  assert.deepEqual(valueOfLast("var gr = new GlideRecord('incident'); gr.short_description"), ["Element{incident,short_description}"]);
  assert.deepEqual(valueOfLast("var gr = new GlideRecord('incident'); gr.caller_id.manager.email"), ["Element{incident,caller_id.manager.email}"]);
  assert.deepEqual(valueOfLast("var gr = new GlideRecord('incident'); var f = 'state'; gr[f]"), ["Element{incident,state}"]);
  assert.deepEqual(valueOfLast("var gr = new GlideRecord('incident'); gr.getElement('caller_id.name')"), ["Element{incident,caller_id.name}"]);
  assert.deepEqual(valueOfLast("var gr = new GlideRecord('incident'); gr.caller_id.getRefRecord()"), ["GR{GlideRecord,?}"]);
  const el = valueOfLast("var gr = new GlideRecord('incident'); gr.caller_id.name");
  assert.deepEqual(el, ["Element{incident,caller_id.name}"]);
});

test("Element: the structured value keeps the table, the field and the path", () => {
  const parsed = parseSource(createSource("var gr = new GlideRecord('incident'); gr.caller_id.name"));
  const values = createValues(analyzeScopes(parsed.program));
  assert.deepEqual(values.valueOf(parsed.program.body[1].expression), [
    { kind: "Element", table: "incident", field: "caller_id.name", path: ["caller_id", "name"] },
  ]);
});

test("User and Session from gs, only when gs is the platform global", () => {
  assert.deepEqual(valueOfLast("gs.getUser()"), ["User"]);
  assert.deepEqual(valueOfLast("var u = gs.getUser(); u"), ["User"]);
  assert.deepEqual(valueOfLast("gs.getSession()"), ["Session"]);
  assert.deepEqual(valueOfLast("var gs = {}; gs.getUser()"), ["?"]);
});

test("Class: other platform classes by qualified name", () => {
  assert.deepEqual(valueOfLast("new sn_ws.RESTMessageV2('x', 'post')"), ["Class{sn_ws.RESTMessageV2}"]);
  assert.deepEqual(valueOfLast("var a = new GlideSysAttachment(); a"), ["Class{GlideSysAttachment}"]);
});

test("table(table) on an alias of A4S is a GlideRecord on that table, marked as a value that may be another one (FIX-089)", () => {
  assert.deepEqual(valueOfLast("A4S.table('incident')"), ["GR{GlideRecord,incident}"]);
  const record = ["GR{``GlideRecord,incident}"];
  for (const script of [
    "var api = A4S; api.table('incident')",
    "var api = A4S; api['table']('incident')",
    "var api; api = A4S; var t = 'incident'; api.table(t)",
    "var a = A4S; var b = a; var c = b; c.table('incident')",
    // The order of the definitions does not matter.
    "var c = b; var b = a; var a = A4S; c.table('incident')",
    "var api = A4S; if (x) api = A4S; api.table('incident')",
  ])
    assert.deepEqual(valueOfLast(script), record, script);
  const chain = Array.from({ length: 2000 }, (_, i) => `var a${i + 1} = a${i};`).join(" ");
  assert.deepEqual(valueOfLast(`var a0 = A4S; ${chain} a2000.table('incident')`), record);
  assert.deepEqual(valueOfLast("var api = A4S; api.table(t)"), ["GR{``GlideRecord,?}"]);
  assert.deepEqual(valueOfLast("var api = A4S; var gr = api.table('incident'); gr.caller_id"), ["Element{``incident,caller_id}"]);
  for (const script of [
    "var api = { table: f }; api.table('incident')",
    "var api = A4S; if (x) api = other(); api.table('incident')",
    "var a = b; var b = a; a.table('incident')",
    "var a = b; var b = a; b = A4S; a.table('incident')",
    "function f(api) { api = A4S; } var A4S = {}; var api = A4S; api.table('incident')",
    "var api = A4S; api.tables('incident')",
  ])
    assert.deepEqual(valueOfLast(script), ["?"], script);
});

test("A4S.table itself gives its record beside the helper's doubt where the helper may not be the wrapper's, and with --raw (FIX-141)", () => {
  const either = ["GR{GlideRecord,incident}", "?helper"];
  for (const script of [
    "A4S.table = f; A4S.table('incident')",
    "A4S[k] = f; A4S.table('incident')",
    "Object.assign(A4S, x); A4S.table('incident')",
    "f(A4S); A4S.table('incident')",
    "f(A4S.valueOf()); A4S.table('incident')",
    "GlideRecord = f; A4S.table('incident')",
    "global.GlideRecord = f; A4S.table('incident')",
    "with (x) f(); A4S.table('incident')",
    "arguments[0] = x; A4S.table('incident')",
    "f(A4S); A4S['table']('incident')",
  ])
    assert.deepEqual(valueOfLast(script), either, script);
  assert.deepEqual(valueOfLast("A4S.table('incident')", { raw: true }), either);
  // What is read from it stays in doubt; `new A4S.table` gives the helper's record or anything (FIX-142).
  assert.deepEqual(valueOfLast("f(A4S); var gr = A4S.table('incident'); gr.caller_id"), ["Element{incident,caller_id}", "?helper"]);
  assert.deepEqual(valueOfLast("f(A4S); var gr = A4S.table('incident'); gr.getElement('caller_id')"), ["Element{incident,caller_id}", "?helper"]);
  assert.deepEqual(valueOfLast("f(A4S); new A4S.table('incident')"), ["GR{``taken:GlideRecord,incident}", "?"]);
  // With no such channel the record alone (a primitive written to another member is none), and an alias keeps FIX-089's own doubt.
  assert.deepEqual(valueOfLast("A4S.table('incident')"), ["GR{GlideRecord,incident}"]);
  assert.deepEqual(valueOfLast("A4S.kg = 1; A4S.table('incident')"), ["GR{GlideRecord,incident}"]);
  assert.deepEqual(valueOfLast("A4S.kg = f; A4S.table('incident')"), either);
  assert.deepEqual(valueOfLast("var api = A4S; api.kg = 1; api.table('incident')"), ["GR{``doubted:GlideRecord,incident}", "?"]);
  assert.deepEqual(valueOfLast("new A4S.table('incident')"), ["GR{``taken:GlideRecord,incident}", "?"]);
  assert.deepEqual(valueOfLast("var api = A4S; f(api); api.table('incident')"), ["GR{``doubted:GlideRecord,incident}", "?"]);
  assert.deepEqual(valueOfLast("var api = A4S; api.table('incident')", { raw: true }), ["GR{``GlideRecord,incident}", "?helper"]);
  // The doubt takes no record's place in a union.
  const tables = Array.from({ length: MAX_UNION }, (_, i) => `'t${i}'`).reduceRight((rest, table) => `x ? ${table} : ${rest}`);
  assert.equal(valueOfLast(`f(A4S); A4S.table(${tables})`).length, MAX_UNION + 1);
});

test("a declared alias's record is marked as one that vouches for nothing where A4S is given to an undeclared name and unseen code runs (FIX-227)", () => {
  const handed = ["GR{``handed:GlideRecord,incident}"];
  const plain = ["GR{``GlideRecord,incident}"];
  for (const alias of [
    "var api = A4S;",
    "let api = A4S;",
    "var api = A4S; var api = A4S;",
    "var api; api = A4S;",
    "var a = A4S; var b = a; var api = b;",
    "var api = h;",
  ]) {
    assert.deepEqual(valueOfLast(`h = A4S; f(); ${alias} api.table('incident')`), handed, alias);
    assert.deepEqual(valueOfLast(`${alias} h = A4S; global.f(); api.table\`incident\``), handed, alias);
    // No unseen call, and code the script or the catalogue shows, are no hand-off; a call before a read of
    // the undeclared name itself puts that name in doubt (FIX-201).
    assert.deepEqual(valueOfLast(`h = A4S; ${alias} api.table('incident')`), plain, alias);
    assert.deepEqual(
      valueOfLast(`function f() {} h = A4S; f(); gs.info('x'); ${alias} api.table('incident')`),
      alias === "var api = h;" ? handed : plain,
      alias,
    );
  }
  assert.deepEqual(valueOfLast("f(); var api = A4S; api.table('incident')"), plain);
  // An undeclared alias in doubt has the mark too (FIX-201), one assigned right before its only read has none,
  // and a helper the script may replace keeps its stronger doubt.
  assert.deepEqual(valueOfLast("h = A4S; f(); h.table('incident')"), handed);
  assert.deepEqual(valueOfLast("h = A4S; h.table('incident')"), plain);
  assert.deepEqual(valueOfLast("h = A4S; f(h); var api = A4S; api.table('incident')"), ["GR{``doubted:GlideRecord,incident}", "?"]);
  // What is read from the record keeps the mark.
  const before = "h = A4S; f(); var api = A4S; var gr = api.table('incident');";
  assert.deepEqual(valueOfLast(`${before} gr.caller_id.name`), ["Element{``handed:incident,caller_id.name}"]);
  assert.deepEqual(valueOfLast(`${before} gr.getElement('caller_id').getRefRecord()`), ["GR{``handed:GlideRecord,?}"]);
  // Beside the same record marked only as one that may be another value, in either order, it is one value, and it takes one place in a union.
  const mixed = "h = A4S; var one = h.table('incident'); f(); var api = A4S;";
  assert.deepEqual(valueOfLast(`${mixed} one`), plain);
  assert.deepEqual(valueOfLast(`${mixed} c ? one : api.table('incident')`), handed);
  assert.deepEqual(valueOfLast(`${mixed} c ? api.table('incident') : one`), handed);
  const tables = Array.from({ length: MAX_UNION }, (_, i) => `'t${i}'`).reduceRight((rest, table) => `c ? ${table} : ${rest}`);
  assert.equal(valueOfLast(`h = A4S; var one = h.table(${tables}); f(); var api = A4S; c ? one : api.table(${tables})`).length, MAX_UNION);
});

test("a tag on an alias of A4S gives what it gives on A4S (FIX-089, FIX-108)", () => {
  assert.deepEqual(valueOfLast("var a = A4S; var b = a; b.table`incident`"), ["GR{``GlideRecord,incident}"]);
  assert.deepEqual(valueOfLast("var a = A4S; a.table = f; a.table`incident`"), ["GR{``doubted:GlideRecord,incident}", "?"]);
});

test("a helper the script may have replaced gives a record or anything else through an alias (FIX-089), marked in doubt (FIX-197)", () => {
  const either = ["GR{``doubted:GlideRecord,incident}", "?"];
  for (const script of [
    "var api = A4S; api.table = f; api.table('incident')",
    "var api = A4S; x.table = f; api.table('incident')",
    "var api = A4S; delete x.table; api.table('incident')",
    "var api = A4S; x[k]++; api.table('incident')",
    "var api = A4S; this.api = f; api.table('incident')",
    "api = A4S; this.api = f; api.table('incident')",
    "var api = A4S; Object[k](api, f); api.table('incident')",
    "var api = A4S; with (x) f(); api.table('incident')",
    "var api = A4S; f(api); api.table('incident')",
    "var api = A4S; var o = [A4S]; api.table('incident')",
    "var api = A4S; var self = this; api.table('incident')",
    "var api = A4S; eval(s); api.table('incident')",
    "var api = A4S; x.A4S = f; api.table('incident')",
    "var api = A4S; function g(x) { f(x.A4S); } api.table('incident')",
    "var api = A4S; function g(x) { var b = x.A4S; f(b); } api.table('incident')",
    "var api = A4S; var { A4S: b } = x; f(b); api.table('incident')",
    "var api = A4S; var { global: b } = x; f(b); api.table('incident')",
    "var api = A4S; var b = A4S; if (x) b = y; f(b); api.table('incident')",
    "var api = A4S; var y; f((y = A4S)); api.table('incident')",
    "var api = A4S; var b; b = A4S; b = y; f(b); api.table('incident')",
    "var api = A4S; var o = { a: A4S }; api.table('incident')",
    "var api = A4S; var o = x ? A4S : y; api.table('incident')",
    "var api = A4S; var o = {}; o = y; o.table = f; api.table('incident')",
    "var api = A4S; f(arguments); api.table('incident')",
    "var api = A4S; var g = () => arguments[0]; api.table('incident')",
    "var api = A4S; f(global.global); api.table('incident')",
    "var api = A4S; function g(x) { f(x.globalThis); } api.table('incident')",
    "var api = A4S; api.add = f; api.add(x); api.table('incident')",
    "var api = A4S; f(A4S.valueOf()); api.table('incident')",
    "var api = A4S; f(api['valueOf']()); api.table('incident')",
    "var api = A4S; f(this.valueOf()); api.table('incident')",
    "var api = A4S; A4S.add = f; api.table('incident')",
    "var api = A4S; o = {}; x.o = y; o.table = f; api.table('incident')",
    "var api = A4S; var o; o.table = f; api.table('incident')",
    "var api = A4S; Reflect.set(x, y, f); api.table('incident')",
    "var api = A4S; Function(s)(); api.table('incident')",
    "var api = A4S; Object[k](x, y); api.table('incident')",
    // The class the helper makes its record with.
    "var api = A4S; GlideRecord = f; api.table('incident')",
    "var api = A4S; global.GlideRecord = f; api.table('incident')",
    "var api = A4S; f(GlideRecord.prototype); api.table('incident')",
    "var api = A4S; f(GlideRecord); api.table('incident')",
    "var api = A4S; f({}.constructor); api.table('incident')",
    "var api = A4S; f(Object.getPrototypeOf(x)); api.table('incident')",
    "var api = A4S; api instanceof x; api.table('incident')",
  ])
    assert.deepEqual(valueOfLast(script), either, script);
  for (const script of [
    "var api = A4S; function g() { f(arguments); } api.table('incident')",
    // A run parameter is a value, not the helper.
    "var api = A4S; var t = A4S.params.t; f(t); api.table('incident')",
    "var api = A4S; var b = api; var p = api.params; p.x = 1; f(p.x); b.table('incident')",
    "var api = A4S; this.x = 1; global.y = 2; f(gs); api.table('incident')",
    "var api = A4S; var o = {}; o.table = f; o[k] = 1; api.table('incident')",
    "var api = A4S; x.state = 1; x[0] = 1; api.table('incident')",
    "var api = A4S; Object.assign({}, x); api.table('incident')",
    "var api = A4S; x.y.parse = f; api.table('incident')",
    "var api = A4S; new GlideRecord('x'); x instanceof GlideRecord; api.table('incident')",
  ])
    assert.deepEqual(valueOfLast(script), ["GR{``GlideRecord,incident}"], script);
});

test("A4S.count(table, query) is the wrapper's GlideAggregate with the query as its encoded query (B-253)", () => {
  const countOfLast = (script) => {
    const parsed = parseSource(createSource(script));
    const values = createValues(analyzeScopes(parsed.program));
    const count = values.implicitAggregate(parsed.program.body[parsed.program.body.length - 1].expression);
    return count && { record: count.record.map(describeValue), query: count.query === undefined ? null : (values.stringOf(count.query) ?? "?") };
  };
  assert.deepEqual(countOfLast("A4S.count('incident', 'active=true')"), { record: ["GR{GlideAggregate,incident}"], query: "active=true" });
  assert.deepEqual(countOfLast("var t = c ? 'sys_audit' : 'syslog'; A4S['count'](t)"), {
    record: ["GR{GlideAggregate,sys_audit}", "GR{GlideAggregate,syslog}"],
    query: null,
  });
  assert.deepEqual(countOfLast("var a = A4S; a.count(A4S.params.t, A4S.params.q)"), { record: ["GR{GlideAggregate,?}"], query: "?" });
  assert.deepEqual(countOfLast("var a = A4S; var b = a; b.count('incident')"), { record: ["GR{GlideAggregate,incident}"], query: null });
  assert.equal(countOfLast("var A4S = { count: function () { return 0; } }; A4S.count('incident')"), undefined);
  assert.equal(countOfLast("A4S.table('incident')"), undefined);
  // Its own value is the number it returns, not a record.
  assert.deepEqual(valueOfLast("A4S.count('incident')"), ["?"]);
});

test("Str: literals, concatenation of literals, templates and never-reassigned vars", () => {
  assert.deepEqual(valueOfLast("'active=true'"), ['Str{"active=true"}']);
  assert.deepEqual(valueOfLast("'priority<=' + 2 + '^active=' + true"), ['Str{"priority<=2^active=true"}']);
  assert.deepEqual(valueOfLast("var f = 'state'; `${f}=1`"), ['Str{"state=1"}']);
  assert.deepEqual(valueOfLast("var q = 'active=true'; var r = q + '^state=1'; r"), ['Str{"active=true^state=1"}']);
  assert.deepEqual(valueOfLast("var later; later = 'x'; later"), ['Str{"x"}']);
  assert.deepEqual(valueOfLast("1 + 2"), ["?"]);
  assert.deepEqual(valueOfLast("'a' + x"), ["?"]);
});

test("Str: a self-referencing write is unknown on that path", () => {
  assert.deepEqual(valueOfLast("var s = 'a'; s = s + 'b'; s"), ['Str{"a"}', "?"]);
});

test("Plain and ?: literals vs anything else", () => {
  assert.deepEqual(valueOfLast("[1, 2]"), ["Plain"]);
  assert.deepEqual(valueOfLast("var o = {}; o"), ["Plain"]);
  assert.deepEqual(valueOfLast("var o = {}; o.child"), ["?"]);
  assert.deepEqual(valueOfLast("foo()"), ["?"]);
  assert.deepEqual(valueOfLast("this"), ["?"]);
  assert.deepEqual(valueOfLast("function f(p) { return p; } f"), ["?"]);
  assert.deepEqual(valueOfLast("42"), ["?"]);
});

test("globalName: dotted names rooted in an unbound identifier", () => {
  const parsed = parseSource(createSource("var local = {}; sn_ws.RESTMessageV2; local.x; gs"));
  const scopes = analyzeScopes(parsed.program);
  const names = parsed.program.body.slice(1).map((s) => globalName(s.expression, scopes));
  assert.deepEqual(names, ["sn_ws.RESTMessageV2", undefined, "gs"]);
});

test("globalName: a member of the global object by a key that folds to a string is its dotted form (FIX-069)", () => {
  const nameOf = (script) => {
    const parsed = parseSource(createSource(script));
    assert.ok(parsed.ok, "the script must parse");
    const scopes = analyzeScopes(parsed.program);
    const { expression } = parsed.program.body.at(-1);
    return globalName(expression, scopes) ?? aliasedGlobalName(expression, scopes);
  };
  for (const script of [
    "global['GlideRecord']",
    "global['Glide' + 'Record']",
    "global[`Glide${'Record'}`]",
    "var k = 'Glide' + 'Record'; global[k]",
    "var k = 'GlideRecord'; if (x) k = 'Glide' + 'Record'; global[k]",
    "var g = global; g['GlideRecord']",
    "var C = global['GlideRecord']; C",
  ])
    assert.equal(nameOf(script), "global.GlideRecord", script);
  assert.equal(nameOf("global['sn_ws'].RESTMessageV2"), "global.sn_ws.RESTMessageV2");
  for (const script of [
    "global[k]",
    "global[f()]",
    "global[1]",
    "global['Glide' + k]",
    "global[`Glide${k}`]",
    "global['sn_ws.RESTMessageV2']",
    "global['']",
    "k = 'GlideRecord'; global[k]",
    "var k = 'Glide'; k += 'Record'; global[k]",
    "var k = 'GlideRecord'; if (x) k = 'GlideAggregate'; global[k]",
    "var k = k; global[k]",
    "var k = q, q = k; global[k]",
    "var global = {}; global['GlideRecord']",
    "gs['getUser']",
    `global[${Array.from("GlideRecord".padEnd(100, "s"), (c) => `'${c}'`).join(" + ")}]`,
    `global['${"G".repeat(129)}']`,
    // Forty doublings: the text is given up at its bound, never built.
    `var k0 = 'GlideRecord'; ${Array.from({ length: 40 }, (_, i) => `var k${i + 1} = k${i} + k${i};`).join(" ")} global[k40]`,
  ])
    assert.equal(nameOf(script), undefined, script);
  assert.equal(nameOf(`global['${"G".repeat(128)}']`), `global.${"G".repeat(128)}`);
});

// --- Reading order (FIX-087) ---------------------------------------------------------------

/** The program's variables, and a reader that gives their values in the order they are asked for. */
const variablesOf = (script) => {
  const parsed = parseSource(createSource(script));
  assert.ok(parsed.ok, "the script must parse");
  const scopes = analyzeScopes(parsed.program);
  const bindings = [...scopes.program.bindings.values()];
  const reader = () => {
    const values = createValues(scopes);
    return (binding) => values.bindingValue(binding).map(describeValue).join(" | ");
  };
  return { bindings, reader };
};

test("a chain of variables resolves at any length, from either end", () => {
  for (const n of [255, 256, 20_000]) {
    const chain = ["var a0 = 'incident';", ...Array.from({ length: n }, (_, i) => `var a${i + 1} = a${i};`)].join("\n");
    const { bindings, reader } = variablesOf(chain);
    assert.equal(reader()(bindings[n]), 'Str{"incident"}', `${n} links, its end first`);
    const inOrder = reader();
    assert.equal(bindings.map(inOrder)[n], 'Str{"incident"}', `${n} links, in order`);
  }
});

/** The values in a fixed order: `?` last. */
const inOrderOf = (value) =>
  value
    .split(" | ")
    .sort((a, b) => Number(a === "?") - Number(b === "?") || (a < b ? -1 : 1))
    .join(" | ");

test("variables that depend on each other have the same values whichever is read first, and hold what each of them is given", () => {
  for (const [script, expected] of [
    ["var t = 'incident';\nvar u = t;\nt = u;", ['Str{"incident"} | ?', 'Str{"incident"} | ?']],
    // The name reaches d only through the other three.
    ["var a = b || c;\nvar c = a;\nvar d = c;\nvar b = 'incident';\nb = a;\nb = d;", Array(4).fill('Str{"incident"} | ?')],
    // Another turn of the loop adds no GlideQuery and no field of its own.
    ["var q = new GlideQuery('incident');\nvar r = q.where('active', true);\nq = r;", ["GQ{incident} | ?", "GQ{incident.where} | ?"]],
    ["var gr = new GlideRecord('incident');\nvar el = gr.parent;\nel = el.parent;", ["GR{GlideRecord,incident}", "Element{incident,parent} | ?"]],
    ["var s = 'a';\ns = s + 'b';", ['Str{"a"} | ?']],
    // Two names that follow each other round the cycle.
    ["var v1 = v0;\nvar v3 = v2;\nvar v2 = v1;\nv2 = 'task';\nvar v0 = v3;\nv1 = 'incident';", Array(4).fill('Str{"incident"} | Str{"task"} | ?')],
  ]) {
    const { bindings, reader } = variablesOf(script);
    const first = reader();
    assert.deepEqual(
      bindings.map((binding) => inOrderOf(first(binding))),
      expected,
      script,
    );
    const last = reader();
    assert.deepEqual(
      [...bindings]
        .reverse()
        .map((binding) => inOrderOf(last(binding)))
        .reverse(),
      expected,
      script,
    );
  }
});

test("a variable of a cycle whose values do not fit a union keeps all those it had, and the unknown one", () => {
  // `t` holds each name in turn until the union is full; the name it is given first stays.
  const many = Array.from({ length: MAX_UNION + 4 }, (_, i) => `t = u${i};\nvar u${i} = c ? 't${i}' : t;`).join("\n");
  const full = variablesOf(`var t = 'incident';\n${many}`);
  assert.match(full.reader()(full.bindings[0]), /Str\{"incident"\}/);
  // A conditional expression too large for a union gives nothing for a pass: no name is lost by it.
  for (const at of [0, MAX_UNION - 2]) {
    const names = Array.from({ length: MAX_UNION - 1 }, (_, i) => (i === at ? "wanted" : `x${i}`));
    const script = [
      `var v0 = v2; var v1 = '${names[0]}'; var v2 = v0; var v3 = v0; var v4 = v0; v0 = v2;`,
      ...names.slice(1).map((name) => `v1 = '${name}';`),
      "v2 = v1; v0 = v4; v2 = c ? v4 : v3; v3 = 'incident';",
    ].join("\n");
    const { bindings, reader } = variablesOf(script);
    assert.match(reader()(bindings[0]), /Str\{"wanted"\}/, `the name is number ${at + 1}`);
  }
});

test("no value depends on the order the variables are read in: generated scripts", () => {
  let seed = 87;
  const pick = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor(seed / 65536) % n;
  };
  for (let i = 0; i < 4000; i++) {
    const count = 2 + pick(5);
    const v = () => `v${pick(count)}`;
    const plain = [() => v(), () => v(), () => v(), () => `${v()} || ${v()}`, () => `c ? ${v()} : ${v()}`, () => "'incident'", () => "'where'"];
    const other = [
      () => `${v()} + 'x'`,
      () => `\`a\${${v()}}b\${${v()}}\``,
      () => `new GlideRecord(${v()})`,
      () => `new GlideQuery(${v()})`,
      () => `${v()}.getElement(${v()})`,
      () => `${v()}.where()`,
      () => `${v()}[${v()}]()`,
      () => `${v()}[${v()}]`,
    ];
    // Half of the scripts only pass names on; the others hide one variable behind another too.
    const forms = i % 2 === 0 ? plain : [...plain, ...other];
    const value = () => forms[pick(forms.length)]();
    const lines = Array.from({ length: count }, (_, k) => `var v${k} = ${value()};`);
    for (let k = pick(5); k > 0; k--) lines.push(`${v()} = ${value()};`);
    const { bindings, reader } = variablesOf(lines.join("\n"));
    const alone = new Map(bindings.map((binding) => [binding, reader()(binding)]));
    for (let round = 0; round < 3; round++) {
      const order = [...bindings];
      for (let k = order.length - 1; k > 0; k--) {
        const j = pick(k + 1);
        [order[k], order[j]] = [order[j], order[k]];
      }
      const read = reader();
      for (const binding of order) assert.equal(read(binding), alone.get(binding), `${binding.name} in\n${lines.join("\n")}`);
    }
  }
});

test("a cycle of thousands of variables is resolved, and one that needs a pass for each of them stays bounded", () => {
  const n = 20_000;
  const ring = ["var a0 = 'incident';", ...Array.from({ length: n }, (_, i) => `var a${i + 1} = a${i};`), `a0 = a${n};`].join("\n");
  const { bindings, reader } = variablesOf(ring);
  assert.ok(bindings.map(reader()).every((value) => inOrderOf(value) === 'Str{"incident"} | ?'));

  // The name moves one variable a pass, and `all` names every variable, so each pass reads them
  // all. Past MAX_CYCLE_WORK the passes stop, and each variable keeps what it has, `?` included.
  const slow = (m) => {
    const names = Array.from({ length: m }, (_, i) => `a${i}`);
    const chain = names.map((name, i) => `var ${name} = ${i === m - 1 ? "'incident'" : `a${i + 1}`};`);
    return variablesOf([...chain, `var all = \`${names.map((name) => `\${${name}}`).join("")}\`;`, `a${m - 1} = all;`].join("\n"));
  };
  const short = slow(50);
  assert.equal(inOrderOf(short.reader()(short.bindings[0])), 'Str{"incident"} | ?');
  const long = slow(4000);
  for (const order of [long.bindings, [...long.bindings].reverse()]) {
    const read = long.reader();
    const values = new Map(order.map((binding) => [binding, read(binding)]));
    assert.equal(values.get(long.bindings[0]), "?", "the bound was reached");
    assert.equal(inOrderOf(values.get(long.bindings[3999])), 'Str{"incident"} | ?');
  }
});

test("isNone: every value an expression can give is null, undefined or a blank string (FIX-126)", () => {
  const isNone = (script) => {
    const parsed = parseSource(createSource(script));
    assert.ok(parsed.ok, script);
    const last = parsed.program.body[parsed.program.body.length - 1];
    return createValues(analyzeScopes(parsed.program)).isNone(last.expression);
  };
  const none = [
    "null",
    "undefined",
    "void 0",
    "''",
    "' \\t'",
    "``",
    "(null)",
    "var a; a",
    "var a = null; a",
    "var a = null; a = ''; a",
    "var a = null, b = a, c = b; c",
    "var a = null; a = a; a",
    "var a = null, b = a; a = b || a; a",
    "var a = b, b = a; a",
    "var e = ''; e + e",
    "var e = ''; `${e} `",
    "x ? null : ''",
    "(x(), null)",
    "null && x()",
    "'' && x()",
    "null || ''",
    "null ?? undefined",
    "'' ?? x",
    "' ' || x",
    "' ' && null",
    "x && null ? undefined : null",
    "var a = null, o = {}; o.a = x(); a",
    "var a = null; this.a = null; a",
    "var a = ''; this.a = x(); a",
  ];
  for (const script of none) assert.equal(isNone(script), true, script);
  const some = [
    "0",
    "false",
    "/ /",
    "0n",
    "'a'",
    "x",
    "x()",
    "[]",
    "null + ''",
    "'' + 1",
    "typeof null",
    "var a = null; a = x(); a",
    "var a = null; a += 'b'; a",
    "var a; [a] = x(); a",
    "var a; for (a in x) {} a",
    "var a = null, b = a; a = b || x(); b",
    "(function (a) { a })",
    "x ? null : 1",
    "x || null",
    "x && null",
    "null || x",
    "null ?? x",
    "var a; a || x()",
    "var a; if (y) a = ''; a ?? x()",
    "var a; if (y) a = ' '; a || x()",
    "var b = a ?? x(); var a = ''; b",
    "var a = null; this.a = x(); a",
    "var a = null; this.a += ''; a",
    "var a = null; function f() { global['a'] = x(); } a",
    "var a; a = a || x(); a",
    "var a = b, b = a; a || x()",
    "'' || x",
    "' ' && x",
  ];
  for (const script of some) assert.equal(isNone(script), false, script);
});

test("isNone follows a chain of variables at any length, and a cut of a cycle's passes is never none (FIX-126)", () => {
  const isNone = (lines, name) => {
    const parsed = parseSource(createSource([...lines, name].join("\n")));
    const last = parsed.program.body[parsed.program.body.length - 1];
    return createValues(analyzeScopes(parsed.program)).isNone(last.expression);
  };
  const chain = (n, first) => [`var a0 = ${first};`, ...Array.from({ length: n }, (_, i) => `var a${i + 1} = a${i};`)];
  assert.equal(isNone(chain(20_000, "null"), "a20000"), true);
  assert.equal(isNone(chain(20_000, "x()"), "a20000"), false);
  assert.equal(isNone([...chain(20_000, "null"), "a0 = a20000;"], "a7"), true);

  // The value moves one variable a pass, and `all` names every variable, so each pass reads them all.
  const any = (names) => (names.length === 1 ? names[0] : `(${any(names.slice(0, names.length >> 1))} || ${any(names.slice(names.length >> 1))})`);
  const ring = (m, first) => {
    const names = Array.from({ length: m }, (_, i) => `a${i}`);
    return [...names.map((name, i) => `var ${name} = ${i === m - 1 ? first : `a${i + 1}`};`), `var all = ${any(names)};`, `a${m - 1} = all;`];
  };
  assert.equal(isNone(ring(50, "''"), "a0"), true);
  assert.equal(isNone(ring(50, "x()"), "a0"), false);
  assert.equal(isNone(ring(3000, "''"), "a0"), false, "the bound was reached");
  assert.equal(isNone(ring(3000, "x()"), "a0"), false);
});
