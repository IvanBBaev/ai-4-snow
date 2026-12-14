// A4S.mustUpdate (B-037; OD-54 I4-U5): the wrapper's update helper refuses, naming the table, unless
// the record's isValidRecord() is true and its isNewRecord() false, before it calls update(), which
// on a record nothing loaded inserts a new one. Run against the fake Glide runtime as posted.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRuntime } from "../../eval/fake-glide/index.mjs";
import { newNonce, parseOutput, wrapScript } from "../../build/protocol.js";

const REFUSED = /^update of incident refused: the record was not loaded \(call get\(\) and test its result first; A4S\.mustInsert inserts a new record\)$/;

function runIn(runtime, body) {
  const nonce = newNonce();
  return parseOutput(runtime.run(wrapScript(body, nonce)).output, nonce);
}

test("a record nothing loaded is refused before update(): nothing is written, no record inserted", () => {
  const runtime = createRuntime();
  const rows = runtime.rows("incident").length;
  for (const body of [
    "var gr = new GlideRecord('incident');\ngr.get('number', 'INC9999999');\ngr.short_description = 'x';\nreturn A4S.mustUpdate(gr);",
    "var gr = new GlideRecord('incident');\ngr.short_description = 'x';\nreturn A4S.mustUpdate(gr);",
    "var gr = A4S.table('incident');\ngr.addQuery('active', true);\ngr.query();\nreturn A4S.mustUpdate(gr);",
    "var gr = new GlideRecord('incident');\ngr.query();\nwhile (gr.next()) {}\nreturn A4S.mustUpdate(gr);",
  ]) {
    const out = runIn(runtime, body);
    assert.equal(out.result, undefined, body);
    assert.match(out.error.message, REFUSED, body);
  }
  assert.deepEqual(runtime.writes, []);
  assert.equal(runtime.rows("incident").length, rows);
});

test("a new record is refused: insert it with A4S.mustInsert", () => {
  const runtime = createRuntime();
  const out = runIn(runtime, "var gr = new GlideRecord('incident');\ngr.initialize();\ngr.short_description = 'x';\nreturn A4S.mustUpdate(gr);");
  assert.match(out.error.message, REFUSED);
  assert.deepEqual(runtime.writes, []);
});

test("a loaded record is updated: after a tested get(), in a next() loop, after an insert", () => {
  const runtime = createRuntime();
  const loaded = runIn(
    runtime,
    "var gr = new GlideRecord('incident');\nif (!gr.get('number', 'INC0010001')) { return 'not found'; }\ngr.short_description = 'X';\nreturn [A4S.mustUpdate(gr), gr.getUniqueValue()];",
  );
  assert.equal(loaded.error, undefined, JSON.stringify(loaded.error));
  assert.equal(loaded.result[0], loaded.result[1]);
  const looped = runIn(
    runtime,
    "var gr = new GlideRecord('incident');\ngr.addQuery('number', 'INC0010001');\ngr.query();\nvar n = 0;\nwhile (gr.next()) { gr.short_description = 'Y'; A4S.mustUpdate(gr); n++; }\nreturn n;",
  );
  assert.equal(looped.result, 1);
  const inserted = runIn(
    runtime,
    "var gr = A4S.table('incident');\ngr.initialize();\ngr.short_description = 'new';\nvar id = A4S.mustInsert(gr);\ngr.short_description = 'changed';\nreturn A4S.mustUpdate(gr) === id;",
  );
  assert.equal(inserted.result, true);
  assert.deepEqual(
    runtime.writes.map((w) => w.op),
    ["update", "update", "insert", "update"],
  );
});

test("a value without the record methods, or whose test throws, is refused (fail closed); the test reads them as text", () => {
  const runtime = createRuntime();
  const refused = (record) => runIn(runtime, `var gr = ${record};\nA4S.mustUpdate(gr);\nreturn 'updated';`).error?.message;
  const update = "update: function () { gs.print('update ran'); return 'abc'; }, getTableName: function () { return 'incident'; }";
  assert.match(refused(`{ ${update} }`), REFUSED);
  assert.match(refused(`{ isValidRecord: function () { throw new Error('x'); }, isNewRecord: function () { return false; }, ${update} }`), REFUSED);
  assert.match(refused(`{ isValidRecord: function () { return 'yes'; }, isNewRecord: function () { return false; }, ${update} }`), REFUSED);
  assert.match(refused(`{ isValidRecord: function () { return true; }, ${update} }`), REFUSED);
  assert.match(refused("null"), /^update of the record refused: the record was not loaded/);
  // A Java boolean reads as 'true' or 'false' too.
  const text = (value) => `function () { return { toString: function () { return '${value}'; } }; }`;
  const ok = runIn(runtime, `var gr = { isValidRecord: ${text("true")}, isNewRecord: ${text("false")}, ${update} };\nreturn A4S.mustUpdate(gr);`);
  assert.deepEqual([ok.error, ok.result, ok.logs], [undefined, "abc", ["update ran"]]);
  assert.deepEqual(runtime.writes, []);
});
