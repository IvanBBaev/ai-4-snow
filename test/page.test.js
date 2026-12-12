import { test } from "node:test";
import assert from "node:assert/strict";
import {
  decodeHtmlEntities,
  extractCsrfToken,
  isLoginPage,
  listFormFields,
  parseScriptResponse,
} from "../build/page.js";

test("decodes named and numeric entities", () => {
  assert.equal(decodeHtmlEntities("a &lt;b&gt; &amp; &quot;c&quot; &#39;d&#39; &#x41;"), "a <b> & \"c\" 'd' A");
  assert.equal(decodeHtmlEntities("&bogus;"), "&bogus;");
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

test("returns null when the script did not run", () => {
  assert.equal(parseScriptResponse("not authorized"), null);
  assert.equal(parseScriptResponse('<form action="login.do"></form>'), null);
});
