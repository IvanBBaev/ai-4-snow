import { test } from "node:test";
import assert from "node:assert/strict";
import { ERROR_MARKER, parseOutput, RESULT_MARKER, wrapScript } from "../build/protocol.js";

/** Evaluates a wrapped script with a fake gs, the way the instance would. */
function evaluate(script) {
  const printed = [];
  const gs = { print: (text) => printed.push(`*** Script: ${text}`) };
  new Function("gs", wrapScript(script))(gs);
  return printed.join("\n");
}

test("a returned value comes back as result", () => {
  const parsed = parseOutput(evaluate("gs.print('working'); return { n: 1, s: '<x>' };"));
  assert.deepEqual(parsed, { logs: ["working"], result: { n: 1, s: "<x>" } });
});

test("no return means no result", () => {
  assert.deepEqual(parseOutput(evaluate("gs.print('only logs');")), { logs: ["only logs"] });
});

test("a thrown error comes back as error", () => {
  const parsed = parseOutput(evaluate("throw new Error('boom');"));
  assert.equal(parsed.error?.message, "boom");
  assert.equal(parsed.result, undefined);
});

test("the script keeps its first line on line 1", () => {
  assert.ok(wrapScript("var a = 1;").split("\n")[0].endsWith("var a = 1;"));
});

test("a script ending in a line comment still closes the wrapper", () => {
  assert.deepEqual(parseOutput(evaluate("return 5; // trailing comment")).result, 5);
});

test("the source echoed on a compilation error is not read as a marker", () => {
  const output = [
    "Script compilation error: syntax error (null.null.script; line 1)",
    `(function () { try { var __ai4snowResult = (function () {var a = ;`,
    "return a;",
    `})(); if (typeof __ai4snowResult !== 'undefined') { gs.print('${RESULT_MARKER}' + JSON.stringify(__ai4snowResult)); } } catch (e) { gs.print('${ERROR_MARKER}' + 1); } })();`,
  ].join("\n");
  const parsed = parseOutput(output);
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.result, undefined);
  assert.deepEqual(parsed.logs.slice(1), ["var a = ;", "return a;"]);
});

test("a truncated wrapper echo is hidden from logs", () => {
  assert.deepEqual(parseOutput("var a = ;\n})(); if (typeof __ai4snowResult ...").logs, ["var a = ;"]);
});

test("Rhino's zero lineNumber falls back to the stack frame", () => {
  const parsed = parseOutput(`*** Script: ${ERROR_MARKER}{"message":"x","line":0,"stack":"\\tat null.null.script:3\\n\\tat null.null.script:1"}`);
  assert.deepEqual(parsed.error, { message: "x", line: 3, stack: "\tat null.null.script:3\n\tat null.null.script:1" });
});

test("a malformed result marker is an error, not a crash", () => {
  const parsed = parseOutput(`*** Script: ${RESULT_MARKER}{not json`);
  assert.match(parsed.error?.message ?? "", /invalid JSON/);
});

test("an error marker without JSON keeps the raw text", () => {
  assert.equal(parseOutput(`*** Script: ${ERROR_MARKER}oops`).error?.message, "oops");
});
