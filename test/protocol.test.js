import { test } from "node:test";
import assert from "node:assert/strict";
import { markersFor, newNonce, parseOutput, wrapScript } from "../build/protocol.js";

const NONCE = "0123456789abcdef0123456789abcdef";
const { result: RESULT_MARKER, error: ERROR_MARKER } = markersFor(NONCE);

/** Evaluates a wrapped script with a fake gs, the way the instance would. */
function evaluate(script) {
  const printed = [];
  const gs = { print: (text) => printed.push(`*** Script: ${text}`) };
  new Function("gs", wrapScript(script, NONCE))(gs);
  return printed.join("\n");
}

test("a returned value comes back as result", () => {
  const parsed = parseOutput(evaluate("gs.print('working'); return { n: 1, s: '<x>' };"), NONCE);
  assert.deepEqual(parsed, { logs: ["working"], result: { n: 1, s: "<x>" } });
});

test("no return means no result", () => {
  assert.deepEqual(parseOutput(evaluate("gs.print('only logs');"), NONCE), { logs: ["only logs"] });
});

test("a thrown error comes back as error", () => {
  const parsed = parseOutput(evaluate("throw new Error('boom');"), NONCE);
  assert.equal(parsed.error?.message, "boom");
  assert.equal(parsed.result, undefined);
});

test("the script keeps its first line on line 1", () => {
  assert.ok(wrapScript("var a = 1;", NONCE).split("\n")[0].endsWith("var a = 1;"));
});

test("a script ending in a line comment still closes the wrapper", () => {
  assert.deepEqual(parseOutput(evaluate("return 5; // trailing comment"), NONCE).result, 5);
});

test("each nonce is 128 random bits and fresh", () => {
  const a = newNonce();
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, newNonce());
  assert.ok(wrapScript("return 1;", a).includes(`@@A4S:${a}:R@@`));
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
  const output = [`*** Script: ${RESULT_MARKER}1`, `*** Script: ${ERROR_MARKER}{"message":"x"}`, `*** Script: ${RESULT_MARKER}3`].join("\n");
  const parsed = parseOutput(output, NONCE);
  assert.equal(parsed.result, 3);
  assert.equal(parsed.error, undefined);
  assert.deepEqual(parsed.logs, []);
  assert.deepEqual(parsed.warnings, ["2 extra result/error marker(s) in the output were ignored"]);
});

test("the source echoed on a compilation error is not read as a marker", () => {
  const output = [
    "Script compilation error: syntax error (null.null.script; line 1)",
    `(function () { try { var __ai4snowResult = (function () {var a = ;`,
    "return a;",
    `})(); if (typeof __ai4snowResult !== 'undefined') { gs.print('${RESULT_MARKER}' + JSON.stringify(__ai4snowResult)); } } catch (e) { gs.print('${ERROR_MARKER}' + 1); } })();`,
  ].join("\n");
  const parsed = parseOutput(output, NONCE);
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.result, undefined);
  assert.deepEqual(parsed.logs.slice(1), ["var a = ;", "return a;"]);
});

test("a truncated wrapper echo is hidden from logs", () => {
  assert.deepEqual(parseOutput("var a = ;\n})(); if (typeof __ai4snowResult ...", NONCE).logs, ["var a = ;"]);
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
