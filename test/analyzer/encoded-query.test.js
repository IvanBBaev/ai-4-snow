import { test } from "node:test";
import assert from "node:assert/strict";
import { ENCODED_QUERY_OPERATORS, parseEncodedQuery } from "../../build/analyzer/encoded-query.js";

const at = (q, ref) => q.slice(ref.start, ref.end);
const codes = (r) => r.errors.map((e) => e.code);

test("splits on ^, ^OR and ^NQ into groups of terms", () => {
  const q = "active=true^priority<=2^ORstate=1^NQnumberSTARTSWITHINC";
  const r = parseEncodedQuery(q);
  assert.deepEqual(r.errors, []);
  assert.equal(r.groups.length, 2);
  const [g1, g2] = r.groups;
  assert.deepEqual(
    g1.terms.map((t) => [t.field.name, t.operator, t.value, t.or]),
    [
      ["active", "=", "true", false],
      ["priority", "<=", "2", false],
      ["state", "=", "1", true],
    ],
  );
  assert.deepEqual(
    g2.terms.map((t) => [t.field.name, t.operator, t.value]),
    [["number", "STARTSWITH", "INC"]],
  );
  assert.equal(q.slice(g1.start, g1.end), "active=true^priority<=2^ORstate=1");
  assert.equal(q.slice(g2.start, g2.end), "numberSTARTSWITHINC");
});

test("returns every field with its position inside the literal", () => {
  const q = "caller_id.name=Bob^ORDERBYDESCsys_created_on^opened_atSAMEASsys_updated_on^GROUPBYstate";
  const r = parseEncodedQuery(q);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(
    r.fields.map((f) => [f.name, f.role, at(q, f)]),
    [
      ["caller_id.name", "condition", "caller_id.name"],
      ["sys_created_on", "orderBy", "sys_created_on"],
      ["opened_at", "condition", "opened_at"],
      ["sys_updated_on", "value", "sys_updated_on"],
      ["state", "groupBy", "state"],
    ],
  );
  assert.deepEqual(r.fields[0].path, ["caller_id", "name"]);
  const term = r.groups[0].terms[0];
  assert.equal(q.slice(term.valueStart, term.valueEnd), "Bob");
});

test("ORDERBY and ORDERBYDESC are not mistaken for ^OR", () => {
  const r = parseEncodedQuery("active=true^ORDERBYnumber^ORDERBYDESCpriority");
  assert.deepEqual(r.errors, []);
  assert.equal(r.groups[0].terms.length, 1);
  assert.deepEqual(
    r.orderBy.map((o) => [o.field.name, o.descending]),
    [
      ["number", false],
      ["priority", true],
    ],
  );
});

test("recognises every operator of the condition-builder table", () => {
  for (const op of ENCODED_QUERY_OPERATORS) {
    const q = `short_description${op}x`;
    const r = parseEncodedQuery(q);
    assert.deepEqual(r.errors, [], op);
    const t = r.groups[0].terms[0];
    assert.equal(t.operator, op, q);
    assert.equal(t.field.name, "short_description");
    assert.equal(t.value, "x");
  }
});

test("longest operator wins and value-less operators parse", () => {
  const r = parseEncodedQuery("stateNOT IN6,7^short_descriptionNOT LIKEfoo^assigned_toISEMPTY^sys_class_nameINSTANCEOFtask^priority>=2^priority!=3");
  assert.deepEqual(r.errors, []);
  assert.deepEqual(
    r.groups[0].terms.map((t) => [t.operator, t.value]),
    [
      ["NOT IN", "6,7"],
      ["NOT LIKE", "foo"],
      ["ISEMPTY", ""],
      ["INSTANCEOF", "task"],
      [">=", "2"],
      ["!=", "3"],
    ],
  );
});

test("javascript: values are marked and not analyzed", () => {
  const q =
    "assigned_to=javascript:gs.getUserID()^sys_created_onBETWEENjavascript:gs.daysAgoStart(7)@javascript:gs.daysAgoEnd(0)^short_description=javascript:a==b&&c";
  const r = parseEncodedQuery(q);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(
    r.groups[0].terms.map((t) => t.script),
    [true, true, true],
  );
  assert.equal(r.groups[0].terms[0].value, "javascript:gs.getUserID()");
});

test("123TEXTQUERY321 is a text search, not a field", () => {
  const r = parseEncodedQuery("123TEXTQUERY321=email^active=true");
  assert.deepEqual(r.errors, []);
  const [text, cond] = r.groups[0].terms;
  assert.equal(text.kind, "text");
  assert.equal(text.field, undefined);
  assert.equal(text.value, "email");
  assert.deepEqual(
    r.fields.map((f) => f.name),
    ["active"],
  );
  assert.equal(cond.kind, "condition");
});

test("^^ escapes a caret inside a value; positions stay raw", () => {
  const q = "short_description=a^^b^state=1";
  const r = parseEncodedQuery(q);
  assert.deepEqual(r.errors, []);
  const [t1, t2] = r.groups[0].terms;
  assert.equal(t1.value, "a^b");
  assert.equal(q.slice(t1.valueStart, t1.valueEnd), "a^^b");
  assert.equal(at(q, t2.field), "state");
});

test("^EQ terminator and RLQUERY blocks parse without field checks", () => {
  const r = parseEncodedQuery("active=true^RLQUERYsys_user_grmember.user,>=1^group=abc^ENDRLQUERY^state=2^EQ");
  assert.deepEqual(r.errors, []);
  assert.deepEqual(
    r.groups[0].terms.map((t) => t.kind),
    ["condition", "related", "condition"],
  );
  assert.deepEqual(
    r.fields.map((f) => f.name),
    ["active", "state"],
  );
});

test("empty query has no groups and no errors", () => {
  assert.deepEqual(parseEncodedQuery(""), { groups: [], orderBy: [], groupBy: [], fields: [], errors: [] });
});

test("flags == with its position", () => {
  const q = "active==true";
  const r = parseEncodedQuery(q);
  assert.deepEqual(codes(r), ["double-equals"]);
  assert.equal(at(q, r.errors[0]), "==");
});

test("flags && and || used as connectives", () => {
  const q = "active=true&&priority=1^state=1||state=2";
  const r = parseEncodedQuery(q);
  assert.deepEqual(codes(r), ["logical-operator", "logical-operator"]);
  assert.deepEqual(
    r.errors.map((e) => at(q, e)),
    ["&&", "||"],
  );
});

test("flags an unknown operator", () => {
  const q = "priorityGREATER2^state<>1";
  const r = parseEncodedQuery(q);
  assert.deepEqual(codes(r), ["unknown-operator"]);
  assert.match(r.errors[0].message, /GREATER/);
  assert.equal(r.errors[0].start, q.indexOf("GREATER"));
  const r2 = parseEncodedQuery("active");
  assert.deepEqual(codes(r2), ["unknown-operator"]);
});

test("flags a dangling ^OR at the end, at the start and after ^NQ", () => {
  assert.deepEqual(codes(parseEncodedQuery("active=true^OR")), ["dangling-or"]);
  assert.deepEqual(codes(parseEncodedQuery("^ORactive=true")), ["dangling-or"]);
  assert.deepEqual(codes(parseEncodedQuery("active=true^NQ^ORstate=1")), ["dangling-or"]);
  const q = "active=true^OR^state=1";
  const r = parseEncodedQuery(q);
  assert.deepEqual(codes(r), ["dangling-or"]);
  assert.equal(at(q, r.errors[0]), "^OR");
});

test("flags missing and malformed fields, empty ^NQ and unclosed RLQUERY", () => {
  assert.deepEqual(codes(parseEncodedQuery("=true")), ["missing-field"]);
  assert.deepEqual(codes(parseEncodedQuery("Active=true")), ["missing-field"]);
  assert.deepEqual(codes(parseEncodedQuery("caller_id..name=x")), ["invalid-field"]);
  assert.deepEqual(codes(parseEncodedQuery("active=true^ORDERBY")), ["invalid-field"]);
  assert.deepEqual(codes(parseEncodedQuery("active=true^NQ")), ["empty-query"]);
  assert.deepEqual(codes(parseEncodedQuery("active=true^NQ^NQstate=1")), ["empty-query"]);
  assert.deepEqual(codes(parseEncodedQuery("RLQUERYsys_user_grmember.user,>=1^group=abc")), ["unclosed-related"]);
});
