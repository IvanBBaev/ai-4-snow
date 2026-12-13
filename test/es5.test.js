import { test } from "node:test";
import assert from "node:assert/strict";
import { wrapScript } from "../build/protocol.js";
import { DATASETS, pageScript } from "../build/knowledge/extract.js";
import { GOLDEN_NONCE, SAMPLE_BODY, parseEs5, postedScripts } from "./support/server-scripts.mjs";

test("every generated server-side script parses as ES5", () => {
  const posted = postedScripts();
  assert.ok(Object.keys(posted).length >= 4 + 1 + 2 * DATASETS.length);
  for (const [name, script] of Object.entries(posted)) {
    assert.doesNotThrow(() => parseEs5(script), `${name} is not ES5:\n${script}`);
  }
});

test("the ES5 check rejects ES2015+ syntax and reserved-word property names in the wrapper", () => {
  const wrapper = wrapScript(SAMPLE_BODY, GOLDEN_NONCE);
  assert.ok(wrapper.includes("var __ai4snowResult"));
  const mutations = {
    let: wrapper.replace("var __ai4snowResult", "let __ai4snowResult"),
    const: wrapper.replace("var __ai4snowResult", "const __ai4snowResult"),
    arrow: wrapper.replace("(function () {", "(() => {"),
    template: wrapper.replace("str((e && e.message) || e)", "`${e}`"),
    // The record a result converts is the wrapper's last object literal (B-227 writes its
    // error, capped and meta markers as JSON text).
    shorthand: wrapper.replace("table: str(x.getTableName())", "x"),
    "reserved key": wrapper.replace("table: str(x.getTableName())", "class: str(x.getTableName())"),
  };
  for (const [name, script] of Object.entries(mutations)) {
    assert.notEqual(script, wrapper, `${name}: the mutation applies`);
    assert.throws(() => parseEs5(script), SyntaxError, name);
  }
});

test("the ES5 check rejects ES2015+ syntax in a discovery page script", () => {
  const page = wrapScript(pageScript(DATASETS[0], ""), GOLDEN_NONCE);
  assert.doesNotThrow(() => parseEs5(page));
  assert.throws(() => parseEs5(page.replace("var rows = [], ", "let rows = [], ")), SyntaxError);
  assert.throws(() => parseEs5(page.replace("for (var j = 0; j < F.length; j++)", "for (var f of F)")), SyntaxError);
});
