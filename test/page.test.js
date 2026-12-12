import { test } from "node:test";
import assert from "node:assert/strict";
import {
  decodeHtmlEntities,
  extractCsrfToken,
  isLoginPage,
  listFormFields,
  parseScriptResponse,
  compileError,
  sourceAround,
} from "../build/page.js";

test("decodes named and numeric entities", () => {
  assert.equal(decodeHtmlEntities("a &lt;b&gt; &amp; &quot;c&quot; &#39;d&#39; &#x41;"), "a <b> & \"c\" 'd' A");
  assert.equal(decodeHtmlEntities("&bogus;"), "&bogus;");
});

test("decodes &nbsp; to U+00A0, not a plain space", () => {
  assert.equal(decodeHtmlEntities("a&nbsp;b&#160;c"), "a\u00a0b\u00a0c");
});

/** Mulberry32: a small seeded generator, so a failure reproduces. */
function seeded(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** HTML escaping the way the platform renders printed text. */
function escapeHtml(text) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/\u00a0/g, "&nbsp;");
}

test("property: decode(escape(x)) === x, including U+00A0", () => {
  const random = seeded(0x5eed);
  const alphabet = ["&", ";", "#", "x", "n", "b", "s", "p", "a", "m", "<", ">", '"', "'", " ", "\u00a0", "\t", "é", "€", "😀", "1", "A"];
  for (let i = 0; i < 5000; i++) {
    const length = Math.floor(random() * 24);
    let x = "";
    for (let j = 0; j < length; j++) x += alphabet[Math.floor(random() * alphabet.length)];
    assert.equal(decodeHtmlEntities(escapeHtml(x)), x, JSON.stringify(x));
  }
});

test("reads the CSRF token whatever the attribute order", () => {
  assert.equal(extractCsrfToken('<input value="abc123" type="hidden" name="sysparm_ck">'), "abc123");
  assert.equal(extractCsrfToken("<script>var g_ck = 'fromvar';</script>"), "fromvar");
  assert.equal(extractCsrfToken("<html>nothing</html>"), null);
});

test("lists form field names, not values", () => {
  const html = '<form><textarea name="script"></textarea><input name="sysparm_ck" value="s"><select name="sys_scope"></select><input type="checkbox" name="record_for_rollback"></form>';
  assert.deepEqual(listFormFields(html), ["script", "sysparm_ck", "sys_scope", "record_for_rollback"]);
});

test("recognises the login form", () => {
  assert.equal(isLoginPage('<form action="login.do"><input name="user_password"></form>'), true);
  assert.equal(isLoginPage("<pre>*** Script: see login.do</pre>"), false);
});

test("parses a completed run", () => {
  const html =
    "<html><body>[0:00:00.012] Script completed in scope global: script<br/>" +
    '<a href="sys_script_execution_history.do?sys_id=0123456789abcdef0123456789abcdef">history</a>' +
    "<hr/><PRE>*** Script: hello &lt;world&gt;<BR/>*** Script: second<BR/></PRE></body></html>";
  const parsed = parseScriptResponse(html);
  assert.deepEqual(parsed, {
    output: "*** Script: hello <world>\n*** Script: second",
    scope: "global",
    historyId: "0123456789abcdef0123456789abcdef",
  });
});

test("reports the platform's compilation error", () => {
  const html = "Script completed in scope global: script<PRE>Script compilation error: Syntax error (line 2)<BR/>more</PRE>";
  assert.equal(parseScriptResponse(html)?.platformError, "Script compilation error: Syntax error (line 2)");
});

test("a printed Evaluator: line is output, not a platform error", () => {
  const html = "Script completed in scope global: script<PRE>*** Script: Evaluator: forged<BR/>*** Script: ok</PRE>";
  assert.equal(parseScriptResponse(html)?.platformError, undefined);
});

test("an unprefixed Evaluator: line is a platform error", () => {
  const html = "Script completed in scope global: script<PRE>*** Script: before<BR/>Evaluator: org.mozilla.javascript.EcmaError: boom<BR/></PRE>";
  assert.equal(parseScriptResponse(html)?.platformError, "Evaluator: org.mozilla.javascript.EcmaError: boom");
});

test("a trailing U+00A0 in the output is kept", () => {
  const html = "Script completed in scope global: script<PRE>*** Script: name&nbsp;<BR/></PRE>";
  assert.equal(parseScriptResponse(html)?.output, "*** Script: name\u00a0");
});

test("returns null when the script did not run", () => {
  assert.equal(parseScriptResponse("not authorized"), null);
  assert.equal(parseScriptResponse('<form action="login.do"></form>'), null);
});

test("a compilation error gives its line and the source around it", () => {
  assert.deepEqual(compileError("Script compilation error: syntax error (null.null.script; line 3)"), { line: 3 });
  assert.deepEqual(compileError("Script compilation error: missing ; before statement"), {});
  assert.equal(compileError("Script execution error: boom"), undefined);
  const script = ["a", "b", "c", "d", "e", "f", "g"].join("\n");
  assert.deepEqual(sourceAround(script, 3), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(sourceAround(script, 1), ["a", "b", "c"]);
  assert.deepEqual(sourceAround(script, 7), ["e", "f", "g"]);
});
