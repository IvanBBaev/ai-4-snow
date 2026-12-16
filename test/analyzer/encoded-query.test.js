import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ENCODED_QUERY_OPERATORS,
  MAX_QUERY_SCRIPTS,
  MAX_QUERY_SCRIPT_LENGTH,
  MIN_KEYWORD_PART,
  QUERY_SCRIPT_DATA,
  endsWithKeywordStart,
  isKeywordPiece,
  keywordMatches,
  parseEncodedQuery,
  parseQueryScriptData,
  queryScriptProblem,
  queryScriptVerdict,
  queryScripts,
  sequenceProblem,
  startsWithKeywordEnd,
  stringScriptProblem,
  valueScripts,
} from "../../build/analyzer/encoded-query.js";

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

test("javascript: values are marked for the judge below (B-018)", () => {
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
  assert.deepEqual(parseEncodedQuery(""), { groups: [], orderBy: [], groupBy: [], fields: [], labels: [], errors: [] });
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
  // A name with capitals and an operator is a label (FIX-034, below); with no operator, a missing field.
  assert.deepEqual(codes(parseEncodedQuery("Active")), ["missing-field"]);
  assert.deepEqual(codes(parseEncodedQuery("caller_id..name=x")), ["invalid-field"]);
  assert.deepEqual(codes(parseEncodedQuery("active=true^ORDERBY")), ["invalid-field"]);
  assert.deepEqual(codes(parseEncodedQuery("active=true^NQ")), ["empty-query"]);
  assert.deepEqual(codes(parseEncodedQuery("active=true^NQ^NQstate=1")), ["empty-query"]);
  assert.deepEqual(codes(parseEncodedQuery("RLQUERYsys_user_grmember.user,>=1^group=abc")), ["unclosed-related"]);
});

test("a field written as a label, or with capitals, is a label and no parse error: before its operator, in an ORDERBY or a GROUPBY (FIX-034)", () => {
  const labels = (q) => parseEncodedQuery(q).labels.map((l) => [l.name, l.role, at(q, l)]);
  const q = "active=true^Assignment group=network^ORPriority<=2^caller_id.First name=Abel^Short descriptionLIKEprinter^Number STARTSWITHINC";
  assert.deepEqual(labels(q), [
    ["Assignment group", "condition", "Assignment group"],
    ["Priority", "condition", "Priority"],
    ["caller_id.First name", "condition", "caller_id.First name"],
    ["Short description", "condition", "Short description"],
    ["Number", "condition", "Number"],
  ]);
  assert.deepEqual(codes(parseEncodedQuery(q)), []);
  const ordering = "active=true^ORDERBYDESCOpened at^GROUPBYCategory";
  assert.deepEqual(labels(ordering), [
    ["Opened at", "orderBy", "Opened at"],
    ["Category", "groupBy", "Category"],
  ]);
  assert.deepEqual(codes(parseEncodedQuery(ordering)), []);
  // Lower-case names, a misspelt operator, a term with no operator: no label.
  for (const query of ["active=true^ORDERBYopened_at", "priorityGREATER2", "Active", "=true"]) assert.deepEqual(labels(query), [], query);
  // An operator the parser does not know stays one, though an operator's letters are inside it (FIX-120's unread condition).
  assert.deepEqual([labels("assigned_toDOES NOT CONTAINadmin"), codes(parseEncodedQuery("assigned_toDOES NOT CONTAINadmin"))], [[], ["unknown-operator"]]);
  // Review round 2: that holds after a field name only; a term that starts with a character no field has is a label
  // whatever operator follows it, also one right after a capital.
  for (const [query, name] of [
    ["Sys IDINabc,def", "Sys ID"],
    ["Caller IDISEMPTY", "Caller ID"],
    ["PRIORITYIN1,2", "PRIORITY"],
  ])
    assert.deepEqual([labels(query).map(([label]) => label), codes(parseEncodedQuery(query))], [[name], []], query);
  // Review round 1: a label that starts in lower case is no field, nor is its lower-case start.
  for (const [query, name] of [
    ["assignment group=network", "assignment group"],
    ["u_Priority=1", "u_Priority"],
  ]) {
    const parsed = parseEncodedQuery(query);
    assert.deepEqual([labels(query).map(([label]) => label), parsed.fields, codes(parsed)], [[name], [], []], query);
  }
});

// ---------------------------------------------------------------------------------------
// `javascript:` values (B-018): one call of an allow-listed read-only helper with literal
// arguments passes; anything else does not.

const problems = (list) => list.map((s) => s.problem ?? "ok");

// [query, the verdict of each `javascript:` in it, in order]
const QUERIES = [
  ["sys_created_on>=javascript:gs.daysAgoStart(7)", ["ok"]],
  ["sys_created_on<javascript:gs.daysAgoEnd(0)", ["ok"]],
  ["sys_created_on>=JavaScript:gs.daysAgoStart(7)", ["ok"]],
  ["sys_created_on>=JAVASCRIPT:gs.daysAgoStart(7)", ["ok"]],
  ["sys_created_on>= javascript: gs.daysAgoStart(-7) ", ["ok"]],
  ["active=true^ORsys_created_on>=javascript:gs.hoursAgoStart(1)", ["ok"]],
  ["active=true^NQassigned_to=javascript:gs.getUserID()^ORassignment_groupINjavascript:getMyGroups()", ["ok", "ok"]],
  ["sys_created_onBETWEENjavascript:gs.daysAgoStart(7)@javascript:gs.daysAgoEnd(0)", ["ok", "ok"]],
  ["sys_created_onBETWEENjavascript:gs.dateGenerate('2026-01-01','00:00:00')@javascript:gs.dateGenerate('2026-01-31','end')", ["ok", "ok"]],
  ["sys_created_onONToday@javascript:gs.beginningOfToday()@javascript:gs.endOfToday()", ["ok", "ok"]],
  ["sys_idINabc,javascript:gs.getUserID()", ["ok"]],
  ["short_description=a^^b^assigned_to=javascript:gs.getUserID()", ["ok"]],
  ["123TEXTQUERY321=javascript:gs.getUserID()", ["ok"]],
  // A script runs to the end of its value (a list the platform may run whole), or to the next `@`
  // only for an `@` operator; nothing may follow the call, not even `;`.
  ["sys_idINjavascript:gs.getUserID(),abc", ["the script is a sequence of expressions, not one call"]],
  ["sys_idINjavascript:gs.getUserID(),javascript:gs.getUserID()", ["the script does not parse as ES5", "ok"]],
  ["sys_created_onBETWEENjavascript:gs.daysAgoStart(7)@javascript:purge()", ["ok", "purge is not an allow-listed helper"]],
  ["assigned_to=javascript:gs.getUserID()^^purge()", ["the script is not one call"]],
  ["sys_id=javascript:gs.getUserID()^sys_id=javascript:purge()", ["ok", "purge is not an allow-listed helper"]],
  ["active=true^NQsys_id=javascript:purge()", ["purge is not an allow-listed helper"]],
  ["x_kg_a=javascript:gs.getUserID()@javascript:gs.getUserID()", ["the script does not parse as ES5", "javascript: does not start the value"]],
  ["x_kg_dateBETWEENjavascript:gs.getUserID();@[kgfix()]", ["the script has more than the call (a ; or text after it)"]],
  ["x_kg_a=javascript:gs.getUserID();@[kgfix()]", ["the script does not parse as ES5"]],
  ["x_kg_dateBETWEENjavascript:gs.dateGenerate('a@b','c')@javascript:gs.endOfToday()", ["the script does not parse as ES5", "ok"]],
  ["sys_id=javascript:gs.dateGenerate('a@b','c')", ["ok"]],
  ["x_kg_a=abc,javascript:gs.getUserID()", ["javascript: does not start the value"]],
  // The keyword as Java's case-insensitive comparison may read it, with gaps inside it or before its colon.
  ["x_kg_a=java\u017fcript:kgfix()", ["kgfix is not an allow-listed helper"]],
  ["x_kg_a=javascr\u0131pt:gs.getUserID()", ["ok"]],
  ["x_kg_a=JAVASCR\u0130PT:kgfix()", ["kgfix is not an allow-listed helper"]],
  ["x_kg_a=java script:kgfix()", ["kgfix is not an allow-listed helper"]],
  ["x_kg_a=javascript\t:kgfix()", ["kgfix is not an allow-listed helper"]],
  ["x_kg_a=java\u0000\u200bscript:kgfix()", ["kgfix is not an allow-listed helper"]],
  // `javascript:` that does not start a value or a part of it, or that is not in a value at all.
  ["short_description=see javascript:gs.getUserID()", ["javascript: does not start the value"]],
  ["short_description==javascript:gs.getUserID()", ["javascript: does not start the value"]],
  ["sys_id=javascript:javascript:gs.getUserID()", ["the script is not one call", "javascript: does not start the value"]],
  [
    "javascript:gs.getUserID()=1",
    ["javascript: is not in the value of a condition (it is in a field, an ORDERBY, a related query or a term that does not parse)"],
  ],
  [
    "ORDERBYjavascript:gs.getUserID()",
    ["javascript: is not in the value of a condition (it is in a field, an ORDERBY, a related query or a term that does not parse)"],
  ],
  [
    "active=true^RLQUERYtask_sla.task,>=1^sys_id=javascript:gs.getUserID()^ENDRLQUERY",
    ["javascript: is not in the value of a condition (it is in a field, an ORDERBY, a related query or a term that does not parse)"],
  ],
  ["sys_id=javascript:", ["the script is empty"]],
  ["sys_id=javascript:gs.daysAgoStart(7)\nx", ["the value has a line break"]],
];

for (const [query, expected] of QUERIES) {
  test(`javascript: in ${JSON.stringify(query)}`, () => {
    assert.deepEqual(problems(queryScripts(query)), expected);
  });
}

test("a query without javascript: has nothing to judge, also when it does not parse", () => {
  for (const query of ["", "active=true^priority<=2", "javascript", "Active==x^ORDERBY", "short_description=java^script:x"])
    assert.deepEqual(queryScripts(query), []);
});

test("the value of every operator of the condition builder is judged", () => {
  for (const op of ENCODED_QUERY_OPERATORS) {
    assert.deepEqual(problems(queryScripts(`short_description${op}javascript:gs.getUserID()`)), ["ok"], op);
    assert.deepEqual(problems(queryScripts(`short_description${op}javascript:purge()`)), ["purge is not an allow-listed helper"], op);
  }
});

// [script after `javascript:`, the reason it does not pass, or "ok"]
const SCRIPTS = [
  ["gs.daysAgoStart(7)", "ok"],
  ["gs.daysAgoStart(-7)", "ok"],
  ["gs.daysAgoStart(7);", "the script has more than the call (a ; or text after it)"],
  ["gs.getUserID() ;", "the script has more than the call (a ; or text after it)"],
  ["(gs.getUserID())", "the script has more than the call (a ; or text after it)"],
  ["gs.getUserID();@[kgfix()]", "the script does not parse as ES5"],
  ["  gs.getUserID()  ", "ok"],
  ["getMyGroups()", "ok"],
  ["gs.beginningOfLast30Days()", "ok"],
  ["gs.dateGenerate('2026-01-01', '23:59:59')", "ok"],
  ["(gs.daysAgoStart)(7)", "ok"],
  ["", "the script is empty"],
  ["   ", "the script is empty"],
  [";", "the script is not one call"],
  ["gs.daysAgoStartX(7)", "gs.daysAgoStartX is not an allow-listed helper"],
  ["GS.daysAgoStart(7)", "GS.daysAgoStart is not an allow-listed helper"],
  ["gs.DaysAgoStart(7)", "gs.DaysAgoStart is not an allow-listed helper"],
  ["daysAgoStart(7)", "daysAgoStart is not an allow-listed helper"],
  ["global.gs.daysAgoStart(7)", "global.gs.daysAgoStart is not an allow-listed helper"],
  ["gs.daysAgoStart.call(gs, 7)", "gs.daysAgoStart.call is not an allow-listed helper"],
  ["gs['daysAgoStart'](7)", "the script does not call a function by a plain dotted name"],
  ["gs.days\\u0041goStart(7)", "the script does not call a function by a plain dotted name"],
  ["gs.getUser().getID()", "the script does not call a function by a plain dotted name"],
  ["(function () { return gs.getUserID(); })()", "the script does not call a function by a plain dotted name"],
  ["new gs.daysAgoStart(7)", "the script is not one call"],
  ["gs.daysAgoStart", "the script is not one call"],
  ["gs.daysAgoStart(7) + 1", "the script is not one call"],
  ["gs.daysAgoStart(7), purge()", "the script is a sequence of expressions, not one call"],
  ["gs.daysAgoStart(7); purge()", "the script has more than one statement"],
  ["gs.daysAgoStart(7) /* note */", "the script has a comment"],
  ["gs.daysAgoStart(7) <!-- purge()", "the script has a comment"],
  ["gs.daysAgoStart(7)\npurge()", "the script has a line break"],
  ["gs.daysAgoStart(7)\u2028", "the script has a line break"],
  ["gs?.daysAgoStart(7)", "the script does not parse as ES5"],
  ["gs.daysAgoStart(`7`)", "the script does not parse as ES5"],
  ["gs.daysAgoStart(", "the script does not parse as ES5"],
  ["gs.daysAgoStart()", "gs.daysAgoStart takes 1 argument"],
  ["gs.daysAgoStart(7, 8)", "gs.daysAgoStart takes 1 argument"],
  ["gs.getUserID(1)", "gs.getUserID takes 0 arguments"],
  ["gs.dateGenerate('2026-01-01')", "gs.dateGenerate takes 2 arguments"],
  ["gs.daysAgoStart(days)", "argument 1 of gs.daysAgoStart is not a number literal"],
  ["gs.daysAgoStart('7')", "argument 1 of gs.daysAgoStart is not a number literal"],
  ["gs.daysAgoStart(- -7)", "argument 1 of gs.daysAgoStart is not a number literal"],
  ["gs.daysAgoStart(+7)", "argument 1 of gs.daysAgoStart is not a number literal"],
  ["gs.daysAgoStart(purge())", "argument 1 of gs.daysAgoStart is not a number literal"],
  ["gs.daysAgoStart(7 + 1)", "argument 1 of gs.daysAgoStart is not a number literal"],
  ["gs.dateGenerate(2026, '00:00:00')", "argument 1 of gs.dateGenerate is not a string literal"],
  ["gs.dateGenerate('2026-01-01', '0' + '0')", "argument 2 of gs.dateGenerate is not a string literal"],
];

for (const [script, expected] of SCRIPTS) {
  test(`javascript:${JSON.stringify(script)} → ${expected}`, () => {
    const verdict = queryScriptVerdict(script);
    assert.equal(verdict.ok ? "ok" : verdict.reason, expected);
  });
}

// FIX-208: META-HIDDEN-CHAR reads a script that does not pass, with the never list (query-body.ts); not in SCRIPTS, whose titles would show the raw characters.
test("a script that holds a hidden character, or a code point above U+FFFF the engine may read as one, does not pass; an emoji is no such code point", () => {
  const hidden = "the script holds a hidden character, or one above U+FFFF that the instance's engine may read as one";
  for (const script of ["gs.dateGenerate('2026-01-01\u202E', '23:59:59')", "\uFEFFgs.getUserID()", "gs.dateGenerate('2026-01-01\u{2200B}', '23:59:59')"]) {
    assert.deepEqual(
      queryScriptVerdict(script),
      { ok: false, reason: hidden },
      JSON.stringify(script).replace(/[^\x20-\x7e]/gu, (c) => `U+${c.codePointAt(0).toString(16)}`),
    );
  }
  assert.equal(queryScriptVerdict("gs.dateGenerate('2026-01-01 \u{1F680}', '23:59:59')").ok, true);
});

test("a script is judged up to MAX_QUERY_SCRIPT_LENGTH characters, and one longer does not pass", () => {
  const call = "gs.daysAgoStart(7)";
  const atBound = call + " ".repeat(MAX_QUERY_SCRIPT_LENGTH - call.length);
  assert.equal(queryScriptVerdict(atBound).ok, true);
  assert.deepEqual(queryScriptVerdict(`${atBound} `), { ok: false, reason: `the script is longer than ${MAX_QUERY_SCRIPT_LENGTH} characters` });
  assert.deepEqual(problems(queryScripts(`sys_created_on>=javascript:${atBound}`)), ["ok"]);
  assert.deepEqual(problems(queryScripts(`sys_created_on>=javascript:${atBound} `)), [`the script is longer than ${MAX_QUERY_SCRIPT_LENGTH} characters`]);
});

test("one string is judged up to MAX_QUERY_SCRIPTS javascript: values; one more does not pass", () => {
  const value = (n) => Array.from({ length: n }, () => "javascript:gs.getUserID()").join("@");
  const query = (n) => Array.from({ length: n }, () => "assigned_to=javascript:gs.getUserID()").join("^");
  const tooMany = `the string holds more than ${MAX_QUERY_SCRIPTS} javascript: values`;
  assert.deepEqual(problems(valueScripts(value(MAX_QUERY_SCRIPTS), "BETWEEN")), Array(MAX_QUERY_SCRIPTS).fill("ok"));
  assert.equal(valueScripts(value(MAX_QUERY_SCRIPTS + 1), "BETWEEN").at(-1).problem, tooMany);
  assert.equal(queryScriptProblem(query(MAX_QUERY_SCRIPTS), "query"), undefined);
  assert.equal(queryScriptProblem(query(MAX_QUERY_SCRIPTS + 1), "query")?.problem, tooMany);
});

test("a value: javascript: starts it, or a part after @ for an @ operator or after , for IN; its script runs to the end of the value, or to the next @ of an @ operator", () => {
  assert.deepEqual(problems(valueScripts("javascript:gs.getUserID()")), ["ok"]);
  assert.deepEqual(problems(valueScripts(" javascript:gs.getUserID()", "=")), ["ok"]);
  assert.deepEqual(problems(valueScripts("abc, javascript:gs.getUserID()", "IN")), ["ok"]);
  assert.deepEqual(problems(valueScripts("abc, javascript:gs.getUserID()", " not in ")), ["ok"]);
  assert.deepEqual(problems(valueScripts("abc, javascript:gs.getUserID()")), ["javascript: does not start the value"]);
  assert.deepEqual(problems(valueScripts("Today@javascript:gs.beginningOfToday()@javascript:gs.endOfToday()", "ON")), ["ok", "ok"]);
  assert.deepEqual(problems(valueScripts("javascript:gs.daysAgoStart(7)@javascript:gs.daysAgoEnd(0)", "=")), [
    "the script does not parse as ES5",
    "javascript: does not start the value",
  ]);
  assert.deepEqual(problems(valueScripts("javascript:gs.getUserID();@[kgfix()]", "BETWEEN")), ["the script has more than the call (a ; or text after it)"]);
  assert.deepEqual(problems(valueScripts("abc@javascript:gs.getUserID()", "LIKE")), ["javascript: does not start the value"]);
  assert.deepEqual(problems(valueScripts("x=javascript:gs.getUserID()")), ["javascript: does not start the value"]);
  assert.deepEqual(problems(valueScripts("\u200bjavascript:gs.getUserID()")), ["javascript: does not start the value"]);
  // In a value `^` is no separator: the script runs on.
  assert.deepEqual(problems(valueScripts("javascript:gs.getUserID()^purge()")), ["the script is not one call"]);
});

test("javascript: is found as Java's case-insensitive comparison may read it, with gaps inside it or before its colon", () => {
  const found = (text) => keywordMatches(text).map((m) => text.slice(m.start, m.end));
  assert.deepEqual(found("a=javascript:x^b=JavaScript:y"), ["javascript:", "JavaScript:"]);
  for (const spelling of [
    "java\u017fcript:",
    "javascr\u0131pt:",
    "JAVASCR\u0130PT:",
    "java script :",
    "java\u0000\u200bscript\t:",
    "java\udb40\udc20script:",
  ]) {
    assert.deepEqual(found(`x=${spelling}y`), [spelling], JSON.stringify(spelling));
  }
  for (const text of ["javascript", "java-script:", "javascripts:", "javascript;", "jscript:"]) assert.deepEqual(found(text), [], text);
});

test("a role: as a query, as a value, or either when the analyzer cannot tell", () => {
  const value = "javascript:gs.getUserID()";
  const query = "assigned_to=javascript:gs.getUserID()";
  assert.equal(queryScriptProblem(value, "value"), undefined);
  assert.ok(queryScriptProblem(value, "query"));
  assert.equal(queryScriptProblem(query, "query"), undefined);
  assert.ok(queryScriptProblem(query, "value"));
  assert.equal(queryScriptProblem(value, "either"), undefined);
  assert.equal(queryScriptProblem(query, "either"), undefined);
  assert.equal(queryScriptProblem("sys_id=javascript:purge()", "either")?.problem, "purge is not an allow-listed helper");
  assert.equal(queryScriptProblem("no script here", "query"), undefined);
});

test("a string the analyzer cannot follow passes when it holds one javascript: with nothing after it to its end: it runs nothing as it is", () => {
  for (const text of ["javascript:", "JAVASCRIPT: ", "^javascript:"]) assert.equal(stringScriptProblem(text), undefined, text);
  for (const text of ["javascript: @x", "javascript:;", "javascript: javascript:", "a javascript: b@c"]) assert.ok(stringScriptProblem(text), text);
  assert.equal(stringScriptProblem("assigned_to=javascript:gs.getUserID()"), undefined);
  assert.equal(stringScriptProblem("sys_id=javascript:purge()")?.problem, "purge is not an allow-listed helper");
});

const ANY = { hole: "any" };
const TERM = { hole: "term" };
const part = (text) => ({ text });

test("a string built at run time: its known parts are joined in order and judged as one text", () => {
  assert.equal(sequenceProblem([part("x_kg_field=java"), part("script:kgfix()")], "query")?.problem, "kgfix is not an allow-listed helper");
  assert.equal(sequenceProblem([part("x_kg_field="), part(""), part("javascript:gs.getUserID()")], "query"), undefined);
  assert.equal(sequenceProblem([], "query"), undefined);
});

test("a known part next to text built at run time fails where it carries at least MIN_KEYWORD_PART characters of javascript: that the text could complete", () => {
  assert.equal(MIN_KEYWORD_PART, 6);
  const before = "text built at run time before it may complete javascript: with it";
  const after = "text built at run time after it may complete javascript: with it";
  const around = "text built at run time around it may complete javascript: with it";
  const judged = (pieces, role = "query") => sequenceProblem(pieces, role, { boundaries: true });
  assert.deepEqual([judged([part("x_kg_field=javasc"), ANY])?.problem, judged([part("x_kg_field=javasc"), ANY])?.kind], [after, "split"]);
  assert.equal(judged([ANY, part("cript:kgfix()")])?.problem, before);
  assert.equal(judged([ANY, part("script"), ANY])?.problem, around);
  assert.equal(judged([TERM, part("avascr"), ANY])?.problem, around);
  // Fewer: the text built at run time would carry most of the keyword itself (B-953's gap).
  for (const pieces of [
    [part("x_kg_field=javas"), ANY],
    [ANY, part("ript:kgfix()")],
    [ANY, part("ascri"), ANY],
    [ANY, part(":00"), ANY],
    [part("PRJ"), ANY],
    [ANY, part(" "), ANY, part(":00:00")],
  ]) {
    assert.equal(judged(pieces), undefined, JSON.stringify(pieces));
  }
  assert.equal(judged([ANY, part(":00")], "value"), undefined);
  // A `term` hole starts with `^`, which no `javascript:` holds.
  assert.equal(judged([part("x_kg_field=javascri"), TERM]), undefined);
  assert.equal(judged([ANY, part("script"), TERM]), undefined);
  // Without boundaries (a string the analyzer cannot follow to a query), only its scripts are judged.
  assert.equal(sequenceProblem([part("x_kg_field=javascri"), ANY], "either", { blank: true }), undefined);
  for (const tail of ["javasc", "JavaScr", "javas\tcrip", "JAVASCR\u0130P", "java scri", "javascript"]) assert.ok(endsWithKeywordStart(`x_kg_a=${tail}`), tail);
  for (const tail of ["j", "J", "ja", "jav", "java ", "javas", "javascript:", "x", "jx", "", "aj."]) assert.ok(!endsWithKeywordStart(`x_kg_a=${tail}`), tail);
  for (const head of ["cript:", "\u017fcript:", "s cript:", "avascript:"]) assert.ok(startsWithKeywordEnd(`${head}kgfix()`), head);
  for (const head of [":", " :", "t:", "p t:", "ript:", "javascript:", "x:", "scr", "a", ""]) assert.ok(!startsWithKeywordEnd(head), head);
  for (const piece of ["script", "avascr", "vascri", "ascript", "a v a s c r", "SCR\u0130PT"]) assert.ok(isKeywordPiece(piece), piece);
  for (const piece of ["scrip", "ascri", "scripts", "x_script", "", "  "]) assert.ok(!isKeywordPiece(piece), piece);
  // The bound is the caller's: one character is enough where nothing could be built at run time.
  assert.ok(endsWithKeywordStart("x_kg_a=j", 1) && startsWithKeywordEnd(":x", 1) && isKeywordPiece("a", 1));
});

test("known parts read in order across holes, each empty, text built at run time or one of its known texts, fail where they supply 6 characters of one keyword", () => {
  const across = "text built at run time between these parts, even none, may complete javascript: with them";
  const judged = (pieces) => sequenceProblem(pieces, "query", { boundaries: true });
  const holding = (...texts) => ({ hole: "any", texts });
  assert.deepEqual(
    [judged([part("x_kg_field=javas"), ANY, part("c"), ANY, part("ript:kgfix()")])?.problem, judged([part("x_kg_field=javas"), ANY, part("c"), ANY])?.kind],
    [across, "split"],
  );
  assert.equal(judged([part("x_kg_field=jav"), ANY, part("as"), ANY, part("cr"), ANY, part("ipt:kgfix()")])?.problem, across);
  // A `term` hole may be empty too (its other alternative has no hole); 3 + 3 characters.
  assert.equal(judged([part("x_kg_field=jav"), TERM, part("asc"), ANY])?.problem, across);
  // The known texts a hole may hold count as known.
  const parts = [part("x_kg_field=j"), holding("ava"), part("sc"), holding("rip"), part("t:kgfix()")];
  assert.equal(judged(parts)?.problem, across);
  assert.equal(judged(parts.map((piece) => ("hole" in piece ? ANY : piece))), undefined);
  assert.equal(judged([part("x_kg_field=j"), holding("x", "avascript:kgfix()")])?.problem, across);
  assert.equal(judged([holding("javas", "cript:kgfix()")])?.problem, across);
  // Fewer than 6 characters, or a keyword inside one part (its script is judged), pass.
  for (const pieces of [
    [part("x_kg_field=ja"), ANY, part("v"), ANY, part("as"), ANY],
    [ANY, part(" "), ANY, part(":"), ANY, part(":00")],
    [part("x_kg_a=javascript:gs.getUserID()^x_kg_b="), ANY, part("^x_kg_c=1")],
    [holding("x_kg_a=javascript:gs.getUserID()^x_kg_b=1"), part("^x_kg_c=1")],
  ]) {
    assert.equal(judged(pieces), undefined, JSON.stringify(pieces));
  }
});

test("before text built at run time a part's last script must end inside it: at a `^` with a known character other than `^` after it, or at the `@` of an @ operator", () => {
  const open = "text built at run time follows it in the same value";
  assert.equal(sequenceProblem([part("sys_id=javascript:gs.getUserID()"), ANY], "query")?.problem, open);
  assert.equal(sequenceProblem([part("sys_id=javascript:gs.getUserID()^active="), ANY], "query"), undefined);
  assert.equal(sequenceProblem([part("sys_id=javascript:gs.getUserID()^NQactive="), ANY], "query"), undefined);
  assert.equal(sequenceProblem([part("sys_created_onBETWEENjavascript:gs.daysAgoStart(7)@"), ANY], "query"), undefined);
  assert.equal(sequenceProblem([part("x_kg_a=javascript:gs.getUserID()@"), ANY], "query")?.problem, "the script does not parse as ES5");
  assert.equal(sequenceProblem([part("javascript:gs.getUserID()@"), ANY], "value", { operator: "BETWEEN" }), undefined);
  assert.ok(sequenceProblem([part("javascript:gs.getUserID()@"), ANY], "value", { operator: "=" }));
  // A trailing `^`, or an odd run of carets, may meet a `^` after it: `^^` is an escaped caret.
  assert.equal(sequenceProblem([part("sys_id=javascript:gs.getUserID()^"), ANY], "query")?.problem, open);
  // `^^^` is an escaped caret inside the script, then a separator: the script does not parse.
  assert.equal(sequenceProblem([part("sys_id=javascript:gs.getUserID()^^^"), ANY], "query")?.problem, "the script does not parse as ES5");
  assert.equal(sequenceProblem([part("sys_id=javascript:gs.dateGenerate('a^^b','end')"), ANY], "query")?.problem, open);
  // A `term` hole (appends that each start a new term) ends the term, unless an odd run of carets is left open.
  assert.equal(sequenceProblem([part("sys_id=javascript:gs.getUserID()"), TERM], "query"), undefined);
  assert.equal(sequenceProblem([part("sys_id=javascript:gs.getUserID()^"), TERM], "query")?.problem, open);
  // In a value `^` ends nothing; a string whose role is not known passes in one of its roles.
  assert.ok(sequenceProblem([part("javascript:gs.getUserID()"), TERM], "value"));
  assert.ok(sequenceProblem([part("javascript:gs.getUserID()^"), ANY], "value"));
  assert.equal(sequenceProblem([part("sys_id=javascript:gs.getUserID()^active="), ANY], "either"), undefined);
  assert.equal(sequenceProblem([part("sys_id=javascript:"), ANY], "query")?.problem, "the script is empty");
  // A part after text built at run time is judged from its own start.
  assert.equal(sequenceProblem([ANY, part("^assigned_to=javascript:gs.getUserID()")], "query"), undefined);
  assert.equal(sequenceProblem([ANY, part("javascript:gs.getUserID()")], "value"), undefined);
});

test("query-script.json: every entry is a known kind, unverified until B-137's register names its fact, and the helpers the CLI suggests are on it", () => {
  assert.equal(QUERY_SCRIPT_DATA.version, 1);
  assert.ok(QUERY_SCRIPT_DATA.helpers.length >= 40);
  for (const helper of QUERY_SCRIPT_DATA.helpers) {
    assert.equal(helper.verified, false, helper.name);
    assert.ok(["date", "user"].includes(helper.kind), helper.name);
    assert.ok(helper.source.length > 0, helper.name);
  }
  const names = QUERY_SCRIPT_DATA.helpers.map((h) => h.name);
  for (const name of ["gs.daysAgoStart", "gs.hoursAgoStart", "gs.beginningOfLast30Days", "gs.getUserID", "getMyGroups", "gs.dateGenerate"])
    assert.ok(names.includes(name), name);
});

test("query-script.json is validated when it loads: a key, kind or value it does not know throws", () => {
  const helper = { name: "gs.daysAgoStart", kind: "date", args: ["number"], source: "test", verified: false };
  const data = (over = {}, entry = {}) => ({ version: 1, helpers: [{ ...helper, ...entry }], ...over });
  assert.equal(parseQueryScriptData(data()).helpers[0].optionalArgs, 0);
  const bad = [
    [null, /not an object/],
    [[], /not an object/],
    [data({ extra: 1 }), /unknown key "extra"/],
    [data({ version: 2 }), /unknown version 2/],
    [{ version: 1, helpers: [] }, /helpers is not a non-empty list/],
    [data({}, { extra: true }), /unknown key "extra"/],
    [data({}, { name: "gs['x']" }), /not a dotted name/],
    [data({}, { kind: "write" }), /unknown kind "write"/],
    [data({}, { args: ["regex"] }), /unknown argument kind/],
    [data({}, { args: "number" }), /unknown argument kind/],
    [data({}, { optionalArgs: 2 }), /optionalArgs/],
    [data({}, { optionalArgs: -1 }), /optionalArgs/],
    [data({}, { optionalArgs: 0.5 }), /optionalArgs/],
    [data({}, { source: " " }), /no source/],
    [data({}, { verified: "no" }), /verified is not true or false/],
    [{ version: 1, helpers: [helper, helper] }, /listed twice/],
  ];
  for (const [raw, message] of bad) assert.throws(() => parseQueryScriptData(raw), message, JSON.stringify(raw));
});

test("optionalArgs: the last arguments of a helper may be left out", () => {
  const data = parseQueryScriptData({
    version: 1,
    helpers: [{ name: "x_acme.since", kind: "date", args: ["number", "string"], optionalArgs: 1, source: "test", verified: false }],
  });
  assert.equal(queryScriptVerdict("x_acme.since(7)", data).ok, true);
  assert.equal(queryScriptVerdict("x_acme.since(7, 'end')", data).ok, true);
  assert.deepEqual(queryScriptVerdict("x_acme.since()", data), { ok: false, reason: "x_acme.since takes 1 to 2 arguments" });
  assert.deepEqual(queryScriptVerdict("x_acme.since(7, 'end', 1)", data), { ok: false, reason: "x_acme.since takes 1 to 2 arguments" });
  assert.equal(queryScriptVerdict("gs.daysAgoStart(7)", data).ok, false);
});
