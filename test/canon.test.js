import { test } from "node:test";
import assert from "node:assert/strict";
import { H, canon, domain, signedText } from "../build/canon.js";
import { InputError } from "../build/errors.js";

// Known answers computed with an independent implementation (Python: sorted UTF-16 keys, sha256 over the domain line and the canonical text).
const vectors = [
  ["card", {}, "42171cad4c79fd8d3801ac9ee3c9169ebda18af5ab3b877a5ca966e6d0b66b0c"],
  ["approval", {}, "3f9bf2ebc86a25fa3c97f08b90a60c785574c42fc1060a035c42c05ea7314f4a"],
  ["frame", { b: [1, { z: null, a: true }], a: 'x"y\n' }, "8d16bf0506849fcdd5a46e25cfa6bb9309fcedbc16781c96df55aa6ad7e58443"],
  ["card", { "\u{1F600}": 2, "\uE000": 1 }, "5c02b3d3be7122b108f4df47082db72af7568a7f1294506b3574f8f5cf84b62b"],
  ["insert-id", ["s", "incident", "r1"], "2716acf962f5119cd14b31ff94a20f11084d045ee8ad54cbc15a1aeaaf0aa96e"],
  ["card", [9007199254740991, -9007199254740991, 0], "4ca6fbd143d8e45db1f5807a649c74b258be1b637dbf18267e30e5c770ae2b77"],
];

test("H matches the known-answer vectors", () => {
  for (const [type, x, expected] of vectors) assert.equal(H(type, x), expected, type);
});

test("canon sorts keys by UTF-16 code unit and writes no whitespace", () => {
  assert.equal(canon({ b: [1, { z: null, a: true }], a: 'x"y\n' }), '{"a":"x\\"y\\n","b":[1,{"a":true,"z":null}]}');
  assert.equal(canon({ "\uE000": 1, "\u{1F600}": 2 }), '{"\u{1F600}":2,"\uE000":1}');
});

test("the type is a domain: the same value under another type hashes differently", () => {
  assert.notEqual(H("card", {}), H("approval", {}));
  assert.equal(domain("card"), "ai4snow/card/v1");
  assert.equal(H("ai4snow/card/v1", {}), H("card", {}));
  assert.equal(signedText("card", {}), "ai4snow/card/v1\n{}");
});

test("numbers are safe integers only; the rest refuses", () => {
  assert.equal(canon(9007199254740991), "9007199254740991");
  for (const bad of [12.5, -0, 2 ** 53, NaN, Infinity, 10n, undefined, () => 1, Symbol("x")]) {
    assert.throws(() => canon(bad), InputError, String(typeof bad));
  }
  assert.throws(() => canon({ a: { b: 1.5 } }), InputError);
});

test("the type name and the structure are validated", () => {
  for (const bad of ["", "Card", "a b", "ai4snow/x/v2", "../x"]) assert.throws(() => H(bad, {}), InputError, bad);
  assert.throws(() => canon(new Date(0)), InputError);
  let deep = [];
  for (let i = 0; i < 70; i++) deep = [deep];
  assert.throws(() => canon(deep), InputError);
});

test("a truncated insert id (first 32 hex) matches independent known answers", () => {
  assert.equal(H("insert-id", ["s", "incident", "r1"]).slice(0, 32), "2716acf962f5119cd14b31ff94a20f11");
  assert.equal(H("insert-id", ["story-uid-0123456789", "sys_choice", "row/\u00fc 7"]).slice(0, 32), "cc978255c1ae09dbc16178c7efa7e861");
});
