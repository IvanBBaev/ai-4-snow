import { test } from "node:test";
import assert from "node:assert/strict";
import { createSource, parseSource } from "../../build/analyzer/index.js";
import { analyzeScopes } from "../../build/analyzer/scope.js";
import { createValues, describeValue, globalName, MAX_UNION } from "../../build/analyzer/values.js";

// The abstract value of the last statement's expression, rendered with describeValue.
const valueOfLast = (script) => {
  const parsed = parseSource(createSource(script));
  assert.ok(parsed.ok, "the script must parse");
  const scopes = analyzeScopes(parsed.program);
  const values = createValues(scopes);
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

test("GQ: the chain of calls on a GlideQuery", () => {
  assert.deepEqual(valueOfLast("new GlideQuery('incident')"), ["GQ{incident}"]);
  assert.deepEqual(valueOfLast("new GlideQuery('incident').where('active', true).deleteMultiple()"), ["GQ{incident.where.deleteMultiple}"]);
  assert.deepEqual(valueOfLast("var q = new GlideQuery('task'); q.where('x', 1).select()"), ["GQ{task.where.select}"]);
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
