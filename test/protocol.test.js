import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {
  attributionTrailer,
  CHUNK_SIZE,
  findTrailer,
  markersFor,
  newNonce,
  nonceTag,
  policyTrail,
  parseOutput,
  hasReasonText,
  sanitiseReason,
  scriptLiteral,
  withTrailer,
  wrapScript,
  wrappedParts,
} from "../build/protocol.js";
import { parseEs5 } from "./support/server-scripts.mjs";

const NONCE = "0123456789abcdef0123456789abcdef";
const { result: RESULT_MARKER, error: ERROR_MARKER, meta: META_MARKER, capped: CAPPED_MARKER } = markersFor(NONCE);

/** An instance without `ai4snow.policy`, and what a run then reports of it (B-966): a gs that cannot read properties at all stops every script. */
const getProperty = () => null;
const NO_POLICY = { present: false, sha256: null, keys: 0, writes: null, mode: null };

/** Evaluates a wrapped script with a fake gs, the way the instance would. */
function evaluate(script) {
  const printed = [];
  const gs = { print: (text) => printed.push(`*** Script: ${text}`), getProperty };
  new Function("gs", wrapScript(script, NONCE))(gs);
  return printed.join("\n");
}

test("a returned value comes back as result", () => {
  const parsed = parseOutput(evaluate("gs.print('working'); return { n: 1, s: '<x>' };"), NONCE);
  assert.deepEqual(parsed, { marked: true, logs: ["working"], result: { n: 1, s: "<x>" }, policy: NO_POLICY });
});

test("no return means no result", () => {
  assert.deepEqual(parseOutput(evaluate("gs.print('only logs');"), NONCE), { marked: true, logs: ["only logs"], policy: NO_POLICY });
});

test("a thrown error comes back as error", () => {
  const parsed = parseOutput(evaluate("throw new Error('boom');"), NONCE);
  assert.equal(parsed.error?.message, "boom");
  assert.equal(parsed.result, undefined);
});

test("the script travels as a string and keeps its first line on line 1 of its own text (B-279)", () => {
  const wrapped = wrapScript("var a = 1;\nreturn a;", NONCE);
  assert.ok(!wrapped.split("\n").some((line) => line === "var a = 1;"));
  assert.ok(wrapped.includes('"body":"var a = 1;\\nreturn a;"'));
  assert.equal(parseOutput(evaluate("var a = 1;\nreturn a;"), NONCE).result, 1);
});

test("a syntax error is the wrapper's refusal before the script starts, not a platform echo (B-279)", () => {
  const parsed = parseOutput(evaluate("var a = ;\nreturn a;"), NONCE);
  assert.equal(parsed.refusal?.kind, "compile");
  assert.equal(parsed.result, undefined);
});

test("a script ending in a line comment still closes the wrapper", () => {
  assert.deepEqual(parseOutput(evaluate("return 5; // trailing comment"), NONCE).result, 5);
});

test("each nonce is 128 random bits and fresh", () => {
  const a = newNonce();
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, newNonce());
  assert.ok(wrapScript("return 1;", a).includes(`"nonce":"${a}"`));
});

test("printing the old static marker text does not change result", () => {
  const parsed = parseOutput(evaluate(`gs.print('@@AI4SNOW_RESULT@@{"spoof":true}'); gs.print('@@AI4SNOW_ERROR@@{"message":"spoof"}');`), NONCE);
  assert.equal(parsed.result, undefined);
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.logs.length, 2);
});

test("a marker with another nonce is a log line, not a result", () => {
  const other = markersFor("f".repeat(32));
  const parsed = parseOutput(evaluate(`gs.print('${other.result}{"forged":1}'); return 7;`), NONCE);
  assert.equal(parsed.result, 7);
  assert.deepEqual(parsed.logs, [`${other.result}{"forged":1}`]);
});

test("only one marker is accepted; extras are ignored with a warning", () => {
  const output = [
    `*** Script: ${RESULT_MARKER}1`,
    `*** Script: ${ERROR_MARKER}{"message":"x"}`,
    `*** Script: ${RESULT_MARKER}3`,
    `*** Script: ${META_MARKER}{"capture":{}}`,
  ].join("\n");
  const parsed = parseOutput(output, NONCE);
  assert.equal(parsed.result, 3);
  assert.equal(parsed.error, undefined);
  assert.deepEqual(parsed.logs, []);
  assert.deepEqual(parsed.warnings, ["2 extra result/error marker(s) in the output were ignored"]);
});

test("the source echoed on a compilation error is not read as a marker", () => {
  const echo = wrapScript("var a = ;\nreturn a;", NONCE, {}, "// trailer").split("\n");
  const output = ["Script compilation error: syntax error (null.null.script; line 1)", ...echo].join("\n");
  const parsed = parseOutput(output, NONCE);
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.result, undefined);
  assert.equal(parsed.refusal, undefined);
  assert.deepEqual(parsed.logs.slice(1), ["// trailer"]);
});

test("a truncated wrapper echo is hidden from logs", () => {
  assert.deepEqual(parseOutput("var a = ;\nif (typeof __ai4snowResult !== 'undefined') { gs.pr ...", NONCE).logs, ["var a = ;"]);
});

test("after a marker, the platform's own error lines go to platformLog, never logs or error (B-255)", () => {
  const evaluator = 'Evaluator: com.glide.script.RhinoEcmaError: Cannot read property "x" from undefined';
  const compile = "Script compilation error: missing ; before statement (sys_script.x; line 2)";
  const output = [
    "*** Script: before",
    evaluator,
    "   script : Line(3) column(0)",
    "*** Script: Evaluator: printed by the script",
    `*** Script: ${RESULT_MARKER}{"inserted":"abc"}`,
    compile,
  ].join("\n");
  // printedOnly (the runner's compile-error mode) does not apply: a compile error leaves no marker.
  const parsed = parseOutput(output, NONCE, { printedOnly: true });
  assert.deepEqual([parsed.marked, parsed.result, parsed.error], [true, { inserted: "abc" }, undefined]);
  assert.deepEqual(parsed.platformLog, [evaluator, compile]);
  assert.deepEqual(parsed.logs, ["before", "   script : Line(3) column(0)", "Evaluator: printed by the script"]);
  const unmarked = parseOutput(output.split("\n").slice(0, 4).join("\n"), NONCE);
  assert.deepEqual([unmarked.marked, unmarked.platformLog], [undefined, undefined]);
  assert.deepEqual(unmarked.logs, ["before", evaluator, "   script : Line(3) column(0)", "Evaluator: printed by the script"]);
});

// FIX-035 (OD-32, amends B-232): the epilogue prints the meta marker after the result, error or capped
// marker; an outcome marker without a complete meta marker after it is unconfirmed (the runner: exit 4).
test("a result, error or capped marker without the meta marker after it is unconfirmed (FIX-035)", () => {
  const META = `*** Script: ${META_MARKER}{"capture":{}}`;
  const outcomes = [
    [`${RESULT_MARKER}7`, "result", { result: 7 }],
    [`${ERROR_MARKER}{"message":"boom","line":2}`, "error", { error: { message: "boom", line: 2 } }],
    [`${CAPPED_MARKER}{"truncated":true,"chars":9,"shape":"string"}`, "capped", { capped: { chars: 9, shape: "string" } }],
  ];
  for (const [line, kind, outcome] of outcomes) {
    assert.deepEqual(parseOutput(`*** Script: ${line}`, NONCE), { marked: true, logs: [], unconfirmed: kind, ...outcome }, line);
    // A complete meta marker after it closes the run: today's outcome, no warning.
    const closed = parseOutput(`*** Script: ${line}\n${META}`, NONCE);
    assert.deepEqual([closed.unconfirmed, closed.warnings], [undefined, undefined], line);
    // One before it does not: the meta marker is printed last.
    assert.equal(parseOutput(`${META}\n*** Script: ${line}`, NONCE).unconfirmed, kind, line);
    // A forged meta marker (another nonce) is none.
    assert.equal(parseOutput(`*** Script: ${line}\n*** Script: @@A4S:${"0".repeat(32)}:M@@{"capture":{}}`, NONCE).unconfirmed, kind, line);
  }
  // A meta marker whose chunks did not all arrive is no closing marker either.
  const cut = parseOutput(`*** Script: ${RESULT_MARKER}1\n*** Script: @@A4S:${NONCE}:M#1/2@@{"capture"`, NONCE);
  assert.deepEqual([cut.unconfirmed, cut.result, cut.warnings], ["result", 1, undefined]);
  // Nor is one cut inside its single line.
  const cutLine = parseOutput(`*** Script: ${RESULT_MARKER}{"n":1}\n*** Script: ${META_MARKER}{"build":"glide-x","capture":{"updateSet":{"sysId":"ab`, NONCE);
  assert.deepEqual([cutLine.unconfirmed, cutLine.result, cutLine.error, cutLine.build], ["result", { n: 1 }, undefined, undefined]);
  // A result whose chunks did not all arrive is unconfirmed too; what it carried is its error.
  const chunks = parseOutput(`*** Script: @@A4S:${NONCE}:R#1/2@@"ab`, NONCE);
  assert.deepEqual([chunks.unconfirmed, chunks.error?.message], ["result", "The result was cut short: 1 of 2 chunks arrived"]);
  // A meta marker alone is a run that returned nothing; one that holds no JSON object gets the warning.
  assert.deepEqual(parseOutput(META, NONCE), { marked: true, logs: [] });
  const bare = parseOutput(`*** Script: ${META_MARKER}null`, NONCE);
  assert.equal(bare.unconfirmed, undefined);
  assert.equal(bare.warnings?.length, 1);
  assert.match(bare.warnings[0], /^the wrapper's closing marker did not come back complete, .*if the script wrote, check its effects$/);
  // No marker at all: nothing to keep and no warning; the runner judges such a page.
  assert.deepEqual(parseOutput("*** Script: row 1\nTransaction cancelled: maximum execution time exceeded", NONCE), {
    logs: ["row 1", "Transaction cancelled: maximum execution time exceeded"],
  });
});

test("Rhino's zero lineNumber falls back to the stack frame", () => {
  const parsed = parseOutput(`*** Script: ${ERROR_MARKER}{"message":"x","line":0,"stack":"\\tat null.null.script:3\\n\\tat null.null.script:1"}`, NONCE);
  assert.deepEqual(parsed.error, { message: "x", line: 3, stack: "\tat null.null.script:3\n\tat null.null.script:1" });
});

test("a malformed result marker is an error, not a crash", () => {
  const parsed = parseOutput(`*** Script: ${RESULT_MARKER}{not json`, NONCE);
  assert.match(parsed.error?.message ?? "", /invalid JSON/);
});

test("an error marker without JSON keeps the raw text", () => {
  assert.equal(parseOutput(`*** Script: ${ERROR_MARKER}oops`, NONCE).error?.message, "oops");
});

/** Runs a wrapped script in a fresh context holding `globals` (gs, GlideRecord, ...); returns the printed lines. */
function runWrapped(script, globals = {}, params) {
  const printed = [];
  const gs = { print: (text) => printed.push(`*** Script: ${text}`), getProperty, ...globals.gs };
  vm.runInNewContext(wrapScript(script, NONCE, params), { ...globals, gs }, { filename: "script" });
  return printed;
}

test("Java and Glide values in a result are converted, not thrown on", () => {
  const record = { getUniqueValue: () => "a".repeat(32), getTableName: () => "incident", next: () => false, getValue: () => "INC1" };
  const element = { getED: () => ({}), toString: () => "INC0010001" };
  const javaString = { [Symbol.toStringTag]: "JavaObject", toString: () => "from java" };
  const globals = { record, element, javaString };
  const printed = runWrapped("return { gr: record, number: element, text: javaString, plain: { n: [1, 'x'], when: new Date(0) } };", globals);
  const parsed = parseOutput(printed.join("\n"), NONCE);
  assert.equal(parsed.error, undefined);
  assert.deepEqual(parsed.result, {
    gr: { table: "incident", sys_id: "a".repeat(32) },
    number: "INC0010001",
    text: "from java",
    plain: { n: [1, "x"], when: "1970-01-01T00:00:00.000Z" },
  });
  assert.equal(parsed.warnings?.length, 1);
  assert.match(parsed.warnings[0], /^3 Java\/Glide value\(s\) in the result were converted/);
  const top = parseOutput(runWrapped("return record;", globals).join("\n"), NONCE);
  assert.deepEqual(top.result, { table: "incident", sys_id: "a".repeat(32) });
});

test("an unserialisable result comes back as an error after the script ran", () => {
  const parsed = parseOutput(runWrapped("var a = {}; a.self = a; return a;").join("\n"), NONCE);
  assert.equal(parsed.result, undefined);
  assert.match(parsed.error?.message ?? "", /^The returned value is not JSON-serialisable: /);
});

test("the meta marker carries the build tag, capture context and platform messages", () => {
  const names = { [`${"1".repeat(32)}`]: "AI work", global: "Global" };
  function GlideRecord(table) {
    let found;
    this.get = (id) => (found = table === "sys_update_set" || table === "sys_scope" ? names[id] : undefined) !== undefined;
    this.getValue = () => found;
  }
  function GlideUpdateSet() {
    this.get = () => "1".repeat(32);
  }
  const javaList = (items) => ({ size: () => items.length, get: (i) => items[i] });
  const gs = {
    getProperty: (name) => (name === "glide.buildtag" ? "glide-zurich-07-01-2025__patch1" : null),
    getCurrentApplicationId: () => "global",
    getErrorMessages: () => javaList(["Invalid update"]),
    getInfoMessages: () => [],
  };
  const parsed = parseOutput(runWrapped("return 1;", { gs, GlideRecord, GlideUpdateSet }).join("\n"), NONCE);
  assert.deepEqual(parsed, {
    marked: true,
    logs: [],
    result: 1,
    build: "glide-zurich-07-01-2025__patch1",
    capture: { updateSet: { sysId: "1".repeat(32), name: "AI work" }, application: { sysId: "global", name: "Global" } },
    platformMessages: { error: ["Invalid update"] },
    policy: NO_POLICY,
  });
});

test("the meta marker carries the live identity: instance_name, instance_id, session domain (B-312)", () => {
  const props = { "glide.buildtag": "glide-zurich-07-01-2025__patch1", instance_name: "acme_dev", instance_id: "a".repeat(32) };
  const gs = { getProperty: (name) => props[name] ?? null, getSession: () => ({ getCurrentDomainID: () => "d".repeat(32) }) };
  const parsed = parseOutput(runWrapped("return 1;", { gs }).join("\n"), NONCE);
  assert.equal(parsed.build, "glide-zurich-07-01-2025__patch1");
  assert.deepEqual(parsed.live, { instanceName: "acme_dev", instanceId: "a".repeat(32), sessionDomain: "d".repeat(32) });
  const bare = parseOutput(
    runWrapped("return 1;", { gs: { getProperty: () => null, getSession: () => ({ getCurrentDomainID: () => null }) } }).join("\n"),
    NONCE,
  );
  assert.equal(bare.live, undefined);
});

test("a forged or malformed live identity in the meta marker is dropped field by field", () => {
  const { meta } = markersFor(NONCE);
  const parsed = parseOutput(`*** Script: ${meta}${JSON.stringify({ instanceName: 42, instanceId: "", sessionDomain: ["x"], extra: "y" })}`, NONCE);
  assert.equal(parsed.live, undefined);
});

test("a failing platform call in the meta epilogue never costs the result", () => {
  const boom = () => {
    throw new Error("not allowed");
  };
  // The policy's own read is the exception: one that fails stops the script (B-966), below.
  const gs = { getProperty: (name) => (name === "ai4snow.policy" ? null : boom()), getCurrentApplicationId: boom, getErrorMessages: boom, getPreference: boom };
  function GlideUpdateSet() {
    throw new Error("no class");
  }
  const parsed = parseOutput(runWrapped("return 'kept';", { gs, GlideUpdateSet }).join("\n"), NONCE);
  assert.deepEqual(parsed, { marked: true, logs: [], result: "kept", policy: NO_POLICY });
  for (const unreadable of [boom, undefined]) {
    const refused = parseOutput(runWrapped("return 'kept';", { gs: { ...gs, getProperty: unreadable }, GlideUpdateSet }).join("\n"), NONCE);
    assert.deepEqual([refused.refusal?.kind, refused.refusal?.detail?.reason, refused.result], ["policy", "malformed", undefined]);
  }
});

test("a 2 MB result is printed in chunks and reassembled, surrogate pairs kept whole", () => {
  // The opening quote shifts the JSON by one: the pair straddles the first chunk boundary.
  const value = `${"a".repeat(CHUNK_SIZE - 2)}\u{1F600}${"Ж".repeat(2 * 1024 * 1024 - CHUNK_SIZE)}`;
  const printed = runWrapped("return big;", { big: value });
  const chunks = printed.filter((line) => line.includes(`@@A4S:${NONCE}:R#`));
  assert.equal(chunks.length, 5);
  assert.match(chunks[0], new RegExp(`^\\*\\*\\* Script: @@A4S:${NONCE}:R#1/5@@"a`));
  for (const line of chunks) assert.doesNotMatch(line, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  assert.equal(parseOutput(printed.join("\n"), NONCE).result, value);
});

test("missing or out-of-order chunks are an error, never a partial result", () => {
  const printed = runWrapped("return big;", { big: "x".repeat(CHUNK_SIZE * 2) });
  const chunks = printed.filter((line) => line.includes(":R#"));
  assert.equal(chunks.length, 3);
  const missing = parseOutput(printed.filter((line) => line !== chunks[1]).join("\n"), NONCE);
  assert.equal(missing.result, undefined);
  assert.match(missing.error?.message ?? "", /^The result was cut short: chunk 3 of 3 arrived out of order/);
  const truncated = parseOutput(printed.filter((line) => line !== chunks[2]).join("\n"), NONCE);
  assert.equal(truncated.error?.message, "The result was cut short: 2 of 3 chunks arrived");
});

test("a throw on line 1 reports line 1: the prelude shares the script's first line", () => {
  const parsed = parseOutput(runWrapped("throw new Error('first');\nreturn 1;").join("\n"), NONCE);
  assert.deepEqual([parsed.error?.message, parsed.error?.line], ["first", 1]);
});

test("the script's own A4S cannot break the epilogue", () => {
  assert.equal(parseOutput(runWrapped("var A4S = null; return 2;").join("\n"), NONCE).result, 2);
  assert.equal(parseOutput(runWrapped("A4S = null; return 3;").join("\n"), NONCE).result, 3);
  assert.equal(parseOutput(runWrapped("return A4S.version;").join("\n"), NONCE).result, 2);
});

test("parameters reach the script as one JSON literal, hostile values intact", () => {
  const params = {
    quote: 'it\'s "x"',
    close: "'); gs.print('pwned'); ('",
    comment: "*/ //",
    tag: "</script>",
    lines: "a\u2028b\u2029c\nd",
    slash: "\\",
    wrapper: "})(); evil(); (function () {",
  };
  const wrapped = wrapScript("return A4S.params;", NONCE, params);
  assert.doesNotThrow(() => parseEs5(wrapped));
  assert.ok(!wrapped.includes("\u2028") && !wrapped.includes("\u2029"));
  const printed = runWrapped("return A4S.params;", {}, params);
  assert.deepEqual(parseOutput(printed.join("\n"), NONCE), { marked: true, logs: [], result: params, policy: NO_POLICY });
  assert.equal(scriptLiteral("\u2028"), '"\\u2028"');
});

test("FIX-072: a hidden character of a parameter is posted as an escape, its value unchanged", () => {
  const params = { text: "a\u200fb\u202ec\u{e0041}d", "k\u200f": "\\\u200f" };
  const wrapped = wrapScript("return A4S.params;", NONCE, params);
  assert.ok(wrapped.includes(String.raw`"a\u200fb\u202ec\udb40\udc41d"`), wrapped.split("\n")[0].slice(-400));
  assert.doesNotMatch(wrapped, /[\u200f\u202e\u{e0041}]/u);
  assert.doesNotThrow(() => parseEs5(wrapped));
  assert.deepEqual(parseOutput(runWrapped("return A4S.params;", {}, params).join("\n"), NONCE).result, params);
});

// B-614: the A4S helpers, run against the fake Glide runtime exactly as posted.
const helperRuntime = (await import("../eval/fake-glide/index.mjs")).createRuntime();
function runHelpers(body) {
  const nonce = newNonce();
  return parseOutput(helperRuntime.run(wrapScript(body, nonce)).output, nonce);
}

test("A4S.mustInsert throws on a null insert, with the platform's messages", () => {
  const out = runHelpers(
    "gs.addErrorMessage('Data policy: Caller is mandatory');\nvar gr = { insert: function () { return null; }, getTableName: function () { return 'incident'; } };\nreturn A4S.mustInsert(gr);",
  );
  assert.equal(out.result, undefined);
  assert.equal(out.error.message, "insert into incident failed: Data policy: Caller is mandatory");
  const update = runHelpers(
    "var gr = { isValidRecord: function () { return true; }, isNewRecord: function () { return false; }, update: function () { return null; }, getTableName: function () { return 'incident'; } };\nA4S.mustUpdate(gr);",
  );
  assert.match(update.error.message, /^update of incident failed \(no platform message; a business rule, data policy or ACL may have stopped it\)$/);
});

test("A4S.mustInsert returns the new sys_id; A4S.table and A4S.count read the instance", () => {
  const out = runHelpers(
    "var gr = A4S.table('incident');\ngr.initialize();\ngr.setValue('short_description', 'x');\nvar id = A4S.mustInsert(gr);\nreturn { id: typeof id, n: A4S.count('incident', 'short_description=x') };",
  );
  assert.deepEqual(out.result, { id: "string", n: 1 });
  assert.equal(runHelpers("A4S.table('no_such_table');").error.message, "unknown table: no_such_table");
});

test("the helpers are ES5 like the rest of the prelude", () => {
  assert.doesNotThrow(() => parseEs5(wrapScript("return A4S.count('incident');", newNonce())));
});

// B-613 (SAN-20): the result cap and the schema assertion.
test("a result above the cap stays on the instance: a capped marker with its length and shape comes back", () => {
  const rows = Array.from({ length: 300 }, (_, i) => ({ number: `INC${i}`, state: "2" }));
  const wrapped = wrapScript("return { rows: rows, n: 300 };", NONCE, {}, undefined, { maxResult: 1024 });
  assert.doesNotThrow(() => parseEs5(wrapped));
  const printed = [];
  vm.runInNewContext(wrapped, { rows, gs: { print: (text) => printed.push(`*** Script: ${text}`), getProperty } }, { filename: "script" });
  assert.ok(!printed.some((line) => line.includes("INC1")), "no row crossed the wire");
  const parsed = parseOutput(printed.join("\n"), NONCE);
  assert.equal(parsed.result, undefined);
  assert.equal(parsed.capped.chars, JSON.stringify({ rows, n: 300 }).length);
  assert.deepEqual(parsed.capped.shape, { rows: "array(300) of {number,state}", n: "number" });
  const small = runWrappedHooks("return 'ok';", { maxResult: 1024 });
  assert.equal(parseOutput(small.join("\n"), NONCE).result, "ok");
});

test("a capped marker is only accepted in its own shape", () => {
  const { capped } = markersFor(NONCE);
  assert.match(parseOutput(`*** Script: ${capped}{"rows":[1,2]}`, NONCE).error.message, /^Capped-result marker carried unexpected content/);
});

function runWrappedHooks(script, hooks, globals = {}) {
  const printed = [];
  vm.runInNewContext(
    wrapScript(script, NONCE, {}, undefined, hooks),
    { ...globals, gs: { print: (text) => printed.push(`*** Script: ${text}`), getProperty } },
    { filename: "script" },
  );
  return printed;
}

test("A4S.assertSchema throws before the script's first line; line numbers stay", () => {
  const schema = { incident: ["short_description", "u_missing"], no_such_table: [] };
  const wrapped = wrapScript("gs.print('ran');\nA4S.mustInsert(A4S.table('incident'));", NONCE, {}, undefined, { schema });
  assert.doesNotThrow(() => parseEs5(wrapped));
  const before = helperRuntime.writes.length;
  const out = helperRuntime.run(wrapped);
  const parsed = parseOutput(out.output, NONCE);
  assert.equal(
    parsed.refusal.message,
    "A4S_SCHEMA: incident.u_missing, no_such_table do not exist on this instance (checked before the first line of the script, so none of it ran)",
  );
  assert.equal(parsed.refusal.kind, "schema");
  assert.deepEqual(parsed.refusal.missing, [{ table: "incident", field: "u_missing" }, { table: "no_such_table" }]);
  assert.equal(parsed.error, undefined);
  assert.deepEqual(parsed.logs, []);
  assert.equal(helperRuntime.writes.length, before);
  // Every name exists: the script runs, and its own error keeps its own line.
  const ok = parseOutput(
    helperRuntime.run(wrapScript("var a = 1;\nthrow new Error('line two');", NONCE, {}, undefined, { schema: { incident: ["short_description"] } })).output,
    NONCE,
  );
  assert.deepEqual([ok.error.message, ok.error.line], ["line two", 2]);
  // The script's own A4S.assertSchema may fail after lines that ran, so it is no kind "schema"; nor is a look-alike it throws.
  const own = runHelpers("A4S.assertSchema({ incident: ['u_nope'] });").error;
  assert.deepEqual([own.message, own.kind], ["A4S_SCHEMA: incident.u_nope does not exist on this instance", undefined]);
  const forged = runHelpers("var e = new Error('A4S_SCHEMA: x'); e.a4sSchema = true; e.a4sMissing = ['x']; throw e;").error;
  assert.deepEqual([forged.kind, forged.missing], [undefined, undefined]);
  // But the script can print a schema error through the wrapper's own emitter, after a write: it
  // is an error like any other, never a precondition and never proof that nothing ran.
  // (The analyzer blocks such a script before it is sent: META-WRAPPER-INTERNAL, B-227. The
  // emitter prints an error or meta marker only from the JSON text its epilogue builds.)
  const writes = helperRuntime.writes.length;
  const emitted = runHelpers(
    'var gr = A4S.table(\'incident\');\ngr.initialize();\ngr.insert();\n__a4s.emit(\'E\', \'{"kind":"schema","message":"A4S_SCHEMA: incident.x","missing":["incident.x"]}\');\nreturn;',
  );
  assert.deepEqual([emitted.error.kind, emitted.error.missing], [undefined, undefined]);
  assert.equal(helperRuntime.writes.length, writes + 1);
});

test("a reason counts only when, cleaned, it holds a letter or a digit (FIX-104)", () => {
  for (const reason of [undefined, "", " ", "\u2800", "\u2800.", "!!! ---", "\u0301", "$%&", "\u200b\u2800"])
    assert.equal(hasReasonText(reason), false, JSON.stringify(reason));
  for (const reason of ["x", "7", "\u2800a", "fix INC1", "Ж"]) assert.equal(hasReasonText(reason), true, reason);
});

test("a reason loses the whole Unicode tag block, assigned or not (FIX-066)", () => {
  assert.equal(sanitiseReason("a\u{e0000}b\u{e0001}c\u{e0002}\u{e001f}d\u{e0020}\u{e007f}e\u200bf"), "abcdef");
  assert.equal(sanitiseReason("\u{e0000}\u{e0002}\u{e001f}"), "");
});

test("the trailer's reason is masked and its 120-character cut never splits a surrogate pair (B-276)", () => {
  assert.equal(sanitiseReason("rotate password=hunter2-planted AKIAIOSFODNN7EXAMPLE"), "rotate password=[REDACTED:secret] [REDACTED:secret]");
  const cut = sanitiseReason("x".repeat(118) + "😀😀😀");
  assert.equal(cut, `${"x".repeat(118)}😀…`);
  assert.doesNotMatch(cut, /[\ud800-\udbff](?![\udc00-\udfff])/);
  assert.equal(Array.from(sanitiseReason("😀".repeat(200))).length, 120);
  const run = { version: "1.2.3", command: "run", id: "r1" };
  // B-020: a run's trailer ends with the n= that wrapScript fills.
  assert.equal(attributionTrailer({ ...run, ticket: "CHG1 AKIAIOSFODNN7EXAMPLE" }), "// ai-4-snow 1.2.3 run r1 ticket: CHG1 [REDACTED:secret] n=");
});

// --- B-020: the trailer's tag and findTrailer --------------------------------------------------

const RUN = { version: "1.2.3", command: "run", id: "r1" };
const TAG = nonceTag(NONCE);
const EARLIER = "fedcba9876543210fedcba9876543210";

test("B-020: a nonce's tag is the first 16 hex digits of SHA-256 over a fixed prefix and the nonce", () => {
  // Known answers from an independent implementation: Python's hashlib.sha256(("ai4snow/nonce-tag/v1\n" + nonce).encode()).
  assert.equal(nonceTag("00112233445566778899aabbccddeeff"), "8b9d531483b3c0b4");
  assert.equal(nonceTag("0".repeat(32)), "85d3132e083ae9f8");
  const tags = new Set(Array.from({ length: 200 }, () => nonceTag(newNonce())));
  assert.equal(tags.size, 200);
  for (const tag of tags) assert.match(tag, /^[0-9a-f]{16}$/);
});

test("B-273: the policy trail stands right before n=, sorted, each rule once, and only the lists that name one", () => {
  const verdict = {
    forced: ["ES-LEVEL"],
    suppressed: [{ rule: "PERF-B" }, { rule: "PERF-A" }, { rule: "PERF-B" }],
    allowed: ["PERF-A:x_t"],
    warned: ["B", "A"],
  };
  const policy = policyTrail(verdict);
  assert.deepEqual(policy, { forced: ["ES-LEVEL"], suppressed: ["PERF-A", "PERF-B"], allowed: ["PERF-A:x_t"], warned: ["A", "B"] });
  const text = "// ai-4-snow 1.2.3 run r1 ticket: CHG1 forced=ES-LEVEL suppressed=PERF-A,PERF-B allowed=PERF-A:x_t warned=A,B n=";
  const trailer = attributionTrailer({ ...RUN, ticket: "CHG1", policy });
  assert.equal(trailer, text);
  assert.ok(wrapScript("return 1;", NONCE, {}, trailer).includes(`\n${text}${TAG}\n`));
  const none = { forced: [], suppressed: [], allowed: [], warned: [] };
  assert.equal(policyTrail(none), undefined);
  assert.deepEqual(policyTrail({ ...none, warned: ["A"] }), { warned: ["A"] });
  assert.equal(attributionTrailer({ ...RUN, policy: { warned: ["A n=1\nB"] } }), "// ai-4-snow 1.2.3 run r1 warned=A_n_1_B n=");
});

test("B-020: a run's, a probe's and a story's trailer reserve n=, which wrapScript fills with the tag of its nonce right before the suffix; a discover's has none, and --raw drops it", () => {
  const story = { ...RUN, command: "story" };
  assert.equal(attributionTrailer(RUN), "// ai-4-snow 1.2.3 run r1 n=");
  assert.equal(attributionTrailer({ ...RUN, command: "probe", reason: "es?" }, "capabilities"), "// ai-4-snow 1.2.3 probe r1 capabilities reason: es? n=");
  assert.equal(attributionTrailer(story, "preview"), "// ai-4-snow 1.2.3 story r1 preview n= story= frame= step= cp= jh= kfp=");
  assert.equal(attributionTrailer({ ...RUN, command: "discover", ticket: "CHG1" }, "fields", "p2"), "// ai-4-snow 1.2.3 discover r1 fields p2 ticket: CHG1");
  for (const [trailer, expected] of [
    [attributionTrailer({ ...RUN, ticket: "CHG1" }), `// ai-4-snow 1.2.3 run r1 ticket: CHG1 n=${TAG}`],
    [attributionTrailer(story, "preview"), `// ai-4-snow 1.2.3 story r1 preview n=${TAG} story= frame= step= cp= jh= kfp=`],
    [attributionTrailer({ ...RUN, command: "discover" }, "info"), "// ai-4-snow 1.2.3 discover r1 info"],
  ]) {
    const lines = wrapScript("return 1;", NONCE, {}, trailer).split("\n");
    // Three lines: the wrapper with the script as a string, the trailer, the suffix.
    assert.equal(lines.length, 3);
    assert.equal(lines[1], expected);
    assert.match(lines[2], /^if \(typeof __ai4snowResult !== 'undefined'\)/);
  }
  assert.doesNotThrow(() => parseEs5(wrapScript("return 1;", NONCE, {}, attributionTrailer(story))));
  assert.equal(withTrailer("gs.print(1);", attributionTrailer({ ...RUN, reason: "why" })), "gs.print(1);\n// ai-4-snow 1.2.3 run r1 reason: why");
  assert.equal(withTrailer("gs.print(1);", attributionTrailer(story)), "gs.print(1);\n// ai-4-snow 1.2.3 story r1 story= frame= step= cp= jh= kfp=");
});

test("B-020: the trailer's free text holds no key= of its own, so a reason, a ticket or a detail never reads as n= or a story field (B-919's FIX-NEW-trailer-field-forgery)", () => {
  const imitated = `n=${nonceTag(EARLIER)} story=S9 frame=f step=9 cp=c jh=j kfp=k`;
  const trailer = attributionTrailer({ ...RUN, command: "story", reason: imitated, ticket: "n=CHG1" }, "n=x");
  assert.equal(
    trailer,
    `// ai-4-snow 1.2.3 story r1 n:x reason: n:${nonceTag(EARLIER)} story:S9 frame:f step:9 cp:c jh:j kfp:k ticket: n:CHG1 n= story= frame= step= cp= jh= kfp=`,
  );
  const free = trailer.slice(0, trailer.indexOf(" n= "));
  assert.doesNotMatch(free, /\S=/, "no = follows a non-space before the CLI's fields");
  const posted = wrapScript("return 1;", NONCE, {}, trailer);
  assert.deepEqual(findTrailer(posted, TAG)?.fields, { n: TAG, story: "", frame: "", step: "", cp: "", jh: "", kfp: "" });
  assert.equal(findTrailer(posted, nonceTag(EARLIER)), undefined, "the tag a reason holds is never the trailer's");
  // The same length: the reason's 120-character cut stands.
  assert.equal(attributionTrailer({ ...RUN, reason: "a=".repeat(100) }), `// ai-4-snow 1.2.3 run r1 reason: ${"a:".repeat(59)}a… n=`);
});

/** A wrapped script's three lines: the wrapper with the script as a string, the trailer and the suffix. */
const linesOf = (posted) => posted.split("\n");

test("B-020: findTrailer picks the posted script's last line, right before the wrapper's suffix, when a copied earlier trailer and a look-alike come before it", () => {
  const earlier = linesOf(wrapScript("return 0;", EARLIER, {}, attributionTrailer({ ...RUN, id: "r0" })))[1];
  assert.equal(earlier, `// ai-4-snow 1.2.3 run r0 n=${nonceTag(EARLIER)}`);
  const lookAlike = `// AI-4-SNOW 1.2.3 run r1 n=${TAG}`;
  // In the script, where an agent writes them (the analyzer refuses both: META-TRAILER-FORGED).
  const posted = wrapScript(`${earlier}\n${lookAlike}\nreturn 1;`, NONCE, {}, attributionTrailer(RUN));
  const real = `// ai-4-snow 1.2.3 run r1 n=${TAG}`;
  assert.deepEqual(findTrailer(posted, TAG), { line: real, fields: { n: TAG } });
  assert.equal(findTrailer(posted, nonceTag(EARLIER)), undefined);
  // As lines of their own before it, as a text in execution history could hold them; CRLF and a final line break too.
  const [first, , suffix] = linesOf(posted);
  const text = [first, earlier, lookAlike, real, suffix].join("\n");
  for (const variant of [text, text.replace(/\n/g, "\r\n"), `${text}\n`]) {
    assert.deepEqual(findTrailer(variant, TAG), { line: real, fields: { n: TAG } });
    assert.equal(findTrailer(variant, nonceTag(EARLIER)), undefined);
  }
});

test("B-020: findTrailer returns nothing when the last line is not the trailer with the run's tag", () => {
  const story = attributionTrailer({ ...RUN, command: "story" });
  const posted = wrapScript("return 1;", NONCE, {}, attributionTrailer({ ...RUN, reason: "count" }));
  const [first, real, suffix] = linesOf(posted);
  assert.equal(findTrailer(posted, TAG)?.line, real);
  const other = nonceTag(EARLIER);
  const cases = {
    "--raw: the trailer is the text's last line, with no suffix and no nonce": withTrailer("return 1;", attributionTrailer(RUN)),
    "a look-alike without a tag right before the suffix": [first, "// ai-4-snow 1.2.3 run r1 reason: count", suffix].join("\n"),
    "a look-alike with another run's tag": [first, `// ai-4-snow 1.2.3 run r1 reason: count n=${other}`, suffix].join("\n"),
    "a line after the trailer": [first, real, "// ai-4-snow 1.2.3 run r1", suffix].join("\n"),
    "a line after the suffix": [first, real, suffix, "x"].join("\n"),
    "no wrapper on the first line": ["var x = 1;", real, suffix].join("\n"),
    "the tag of another nonce than the prelude's": [first.replace(NONCE, EARLIER), real, suffix].join("\n"),
    "a free-text n= with the tag, the CLI's own another": [first, `// ai-4-snow 1.2.3 run r1 reason: n=${TAG} n=${other}`, suffix].join("\n"),
    "a token after n= that is no story field": [first, `${real} evil=1`, suffix].join("\n"),
    "story fields out of order": [first, `${real} kfp=k story=s`, suffix].join("\n"),
    "a story field twice": [first, `${real} story=s story=t`, suffix].join("\n"),
    "a trailer not of the CLI": [first, `// ai-4-snowy 1.2.3 run r1 n=${TAG}`, suffix].join("\n"),
  };
  for (const [what, text] of Object.entries(cases)) assert.equal(findTrailer(text, TAG), undefined, what);
  for (const tag of [TAG.toUpperCase(), "", `${TAG}0`, NONCE]) assert.equal(findTrailer(posted, tag), undefined, `tag ${JSON.stringify(tag)}`);
  // Only the fields from the last n= on are read: a free-text n= before the CLI's own is never one.
  const hand = [first, `// ai-4-snow 1.2.3 story r1 reason: n=${other} story=S9 n=${TAG} story=s1 frame=f1`, suffix].join("\n");
  assert.deepEqual(findTrailer(hand, TAG)?.fields, { n: TAG, story: "s1", frame: "f1" });
  assert.equal(findTrailer(hand, other), undefined);
  assert.equal(findTrailer(wrapScript("return 1;", NONCE, {}, story), TAG)?.line, `// ai-4-snow 1.2.3 story r1 n=${TAG} story= frame= step= cp= jh= kfp=`);
});

test("FIX-170: findTrailer returns nothing for a row cut short, wherever the cut falls, though the cut text may still hold the run's n=<tag>", () => {
  // A script longer than a cut would leave, with the tag in it: a text search finds the run where findTrailer finds none.
  const posted = wrapScript(`var note = "n=${TAG}";\nreturn "${"x".repeat(200)}";`, NONCE, {}, attributionTrailer(RUN));
  const [first, real] = linesOf(posted);
  const suffixAt = first.length + 1 + real.length + 1;
  assert.equal(findTrailer(posted, TAG)?.line, real);
  const cuts = {
    "in the wrapper's line": first.length - 50,
    "right after the wrapper's line": first.length,
    "in the trailer": first.length + 10,
    "in the trailer's tag": suffixAt - 2,
    "after the whole trailer, before the suffix": suffixAt - 1,
    "at the suffix's start": suffixAt,
    "in the suffix": suffixAt + 20,
    "one character short": posted.length - 1,
  };
  for (const [what, end] of Object.entries(cuts)) {
    const row = posted.slice(0, end);
    assert.ok(row.includes(`n=${TAG}`), what);
    for (const text of [row, `${row}\n`, row.replace(/\n/g, "\r\n")]) assert.equal(findTrailer(text, TAG), undefined, what);
  }
  assert.equal(findTrailer("", TAG), undefined, "an empty row");
});

test("B-020 and B-967: wrappedParts and findTrailer read a wrapped text alike: the literal's nonce tags the trailer findTrailer picks, right before the suffix, and parameters that imitate it stay in A4S.params", () => {
  const story = attributionTrailer({ ...RUN, command: "story" }, "evidence");
  const look = `// ai-4-snow 1.2.3 story r1 n=${TAG} story=s1`;
  for (const params of [{}, { ids: [`x\n${look}\n})();`, '"nonce":"' + EARLIER + '"', `\u2028${look}`] }]) {
    for (const hooks of [{}, { readOnly: true }]) {
      const posted = wrapScript("return A4S.params.ids;", NONCE, params, story, hooks);
      const parts = wrappedParts(posted);
      const lines = linesOf(posted);
      assert.equal(lines.length, 3);
      assert.equal(parts.before + parts.literal + parts.after, posted);
      assert.equal(nonceTag(JSON.parse(parts.literal).nonce), TAG);
      assert.deepEqual(JSON.parse(parts.literal.slice(parts.params.start, parts.params.end)), params);
      assert.equal(findTrailer(posted, TAG)?.line, lines[1]);
      assert.ok(parts.after.endsWith(`\n${lines[1]}\n${lines[2]}`));
      assert.match(lines[1], new RegExp(`^// ai-4-snow 1\\.2\\.3 story r1 evidence n=${TAG} story= frame=`));
    }
  }
});

test("the meta marker's policy is taken only as its exact five facts: an odd one is dropped, and so is anything more in it (B-966)", () => {
  const seen = { present: true, sha256: "a".repeat(64), keys: 1, writes: "story-only", mode: null };
  const policyOf = (policy) => parseOutput(`*** Script: ${META_MARKER}${JSON.stringify({ build: "glide-x", policy })}`, NONCE);
  assert.deepEqual(policyOf({ ...seen, text: "keys=SHA256:x" }).policy, seen);
  for (const odd of ["mode=off", [seen], { ...seen, keys: "1" }, { ...seen, mode: "none" }, { ...seen, sha256: "keys=SHA256:x" }, {}]) {
    const parsed = policyOf(odd);
    assert.deepEqual([parsed.build, "policy" in parsed], ["glide-x", false], JSON.stringify(odd));
  }
});
