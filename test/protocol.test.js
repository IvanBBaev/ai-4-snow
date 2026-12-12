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

test("a malformed result marker is an error, not a crash", () => {
  const parsed = parseOutput(`*** Script: ${RESULT_MARKER}{not json`);
  assert.match(parsed.error?.message ?? "", /invalid JSON/);
});

test("an error marker without JSON keeps the raw text", () => {
  assert.equal(parseOutput(`${ERROR_MARKER}oops`).error?.message, "oops");
});
