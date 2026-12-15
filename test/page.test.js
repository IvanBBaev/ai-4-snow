import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classifyFormAnswer,
  classifyLoginAnswer,
  decodeHtmlEntities,
  EXCERPT_LENGTH,
  extractCsrfToken,
  isLoginPage,
  listFormFields,
  pageExcerpt,
  parseScriptResponse,
  compileError,
  sourceAround,
} from "../build/page.js";
import { FIXTURES_ROOT, loadScenario } from "./support/replay.mjs";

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
  const html =
    '<form><textarea name="script"></textarea><input name="sysparm_ck" value="s"><select name="sys_scope"></select><input type="checkbox" name="record_for_rollback"></form>';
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

test("the history and rollback links come only from the platform's status header, never from printed output (B-255)", () => {
  const [history, rollback, forgedHistory, forgedRollback] = ["1", "2", "e", "f"].map((c) => c.repeat(32));
  const header = `<a href="sys_script_execution_history.do?sys_id=${history}">here</a><a href="sys_rollback_context.do?sys_id=${rollback}">rollback</a>`;
  // Printed text reaches the page HTML-escaped, but "?", "=", "_" and "." stay as they are.
  const printed = `*** Script: see sys_script_execution_history.do?sys_id=${forgedHistory} and sys_rollback_context.do?sys_id=${forgedRollback}<BR/>`;
  const page = (before, after = "") =>
    `<html><body>[0:00:00.012] Script completed in scope global: script<hr/>${before}<PRE>${printed}</PRE>${after}</body></html>`;
  const linksOf = (html) => {
    const parsed = parseScriptResponse(html);
    return [parsed?.historyId, parsed?.rollbackContext];
  };
  assert.deepEqual(linksOf(page(header)), [history, rollback], "the header's links, not the printed ones");
  assert.deepEqual(linksOf(page("")), ["", undefined], "printed links alone are not links");
  assert.deepEqual(linksOf(page("", header)), ["", undefined], "links after the output are not the header's");
  // A printed completion line opens no header.
  assert.deepEqual(linksOf(`<html><body><PRE>*** Script: Script completed in scope global: x<BR/>${printed}</PRE></body></html>`), ["", undefined]);
  // Without a <pre>, nothing bounds the header: text after the completion line is not read.
  const unbounded = `<html><body>Script completed in scope global: script<hr/><div>*** Script: sys_rollback_context.do?sys_id=${forgedRollback}</div></body></html>`;
  assert.deepEqual(linksOf(unbounded), ["", undefined]);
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

test("the platform's other compile wording is a compile error too; a cancelled transaction's line is no platform error (B-232)", () => {
  const line = "Javascript compiler exception: missing ; before statement (null.null.script; line 2) in:";
  const parsed = parseScriptResponse(`Script completed in scope global: script<PRE>${line}<BR/>var a = ;</PRE>`);
  assert.equal(parsed?.platformError, line);
  assert.deepEqual(compileError(line), { line: 2 });
  const printed = parseScriptResponse(`Script completed in scope global: script<PRE>*** Script: ${line}</PRE>`);
  assert.equal(printed?.platformError, undefined, "a printed line is output");
  const cancelled = parseScriptResponse("Script completed in scope global: script<PRE>Transaction cancelled: maximum execution time exceeded<BR/></PRE>");
  assert.deepEqual([cancelled?.output, cancelled?.platformError], ["Transaction cancelled: maximum execution time exceeded", undefined]);
});

// B-108: every reason against a synthetic page (test/fixtures/synthetic; B-114 adds recorded ones).
const HOST = "example.service-now.com";
const answerOf = (exchange) =>
  exchange && { status: exchange.response.status, location: exchange.response.headers.location ?? "", text: exchange.response.body };

const CLASSIFICATION = [
  // [scenario, failure, reason, decided by]
  ["login-rejected", "auth", "credentials", "form"],
  ["login-mfa", "auth", "mfa", "login"],
  ["login-sso", "auth", "sso", "login"],
  ["login-locked", "auth", "locked", "login"],
  ["login-password-change", "auth", "password_change", "login"],
  ["instance-hibernating", "instance", "hibernating", "form"],
  ["instance-maintenance", "instance", "maintenance", "login"],
  ["form-no-access", "instance", "no_access", "form"],
  ["form-elevation", "instance", "elevation", "form"],
  ["form-unknown", "auth", "unknown", "form"],
];

for (const [name, failure, reason, decidedBy] of CLASSIFICATION) {
  test(`classifies synthetic/${name} as ${failure}/${reason} at the ${decidedBy} answer`, () => {
    const { exchanges } = loadScenario(`${FIXTURES_ROOT}/synthetic/${name}`);
    const login = answerOf(exchanges.find((e) => e.request.path === "/login.do"));
    const form = answerOf(exchanges.find((e) => e.request.path === "/sys.scripts.do"));
    const early = classifyLoginAnswer(login, HOST);
    if (decidedBy === "login") {
      assert.deepEqual(early, { failure, reason });
      assert.equal(form, undefined, "nothing is requested after a decisive login answer");
    } else {
      assert.equal(early, null);
      assert.equal(extractCsrfToken(form.text), null);
      assert.deepEqual(classifyFormAnswer(form, HOST, login), { failure, reason });
    }
  });
}

test("the classification table covers every reason", () => {
  const reasons = new Set(CLASSIFICATION.map(([, , reason]) => reason));
  for (const reason of ["credentials", "mfa", "sso", "locked", "password_change", "hibernating", "maintenance", "no_access", "elevation", "unknown"]) {
    assert.ok(reasons.has(reason), reason);
  }
});

const LOGIN_FORM = '<form action="login.do"><input name="user_name"><input name="user_password" type="password"></form>';
const page = (status, text = "", location = "") => ({ status, text, location });

test("login answers: redirects and statuses", () => {
  assert.equal(classifyLoginAnswer(page(302, "", "/welcome.do"), HOST), null, "a redirect into the UI is a success");
  assert.equal(classifyLoginAnswer(page(302, "", `https://${HOST}/navpage.do`), HOST), null);
  assert.equal(classifyLoginAnswer(page(200, LOGIN_FORM), HOST), null, "the login page again is decided by the form request");
  assert.equal(classifyLoginAnswer(page(302, "", "login.do"), HOST), null);
  assert.deepEqual(classifyLoginAnswer(page(401), HOST), { failure: "auth", reason: "credentials" });
  assert.deepEqual(classifyLoginAnswer(page(418, "<p>teapot</p>"), HOST), { failure: "auth", reason: "unknown" });
  assert.deepEqual(classifyLoginAnswer(page(502, "<p>Bad gateway</p>"), HOST), { failure: "instance", reason: "unknown" });
  assert.deepEqual(classifyLoginAnswer(page(503), HOST), { failure: "instance", reason: "maintenance" });
  assert.deepEqual(classifyLoginAnswer(page(503, "<h1>Your instance is hibernating</h1>"), HOST), { failure: "instance", reason: "hibernating" });
  assert.deepEqual(classifyLoginAnswer(page(302, "", "https://developer.servicenow.com/dev.do#!/wake"), HOST), { failure: "instance", reason: "hibernating" });
  assert.deepEqual(classifyLoginAnswer(page(302, "", "/validate_multifactor_auth_code.do"), HOST), { failure: "auth", reason: "mfa" });
  assert.deepEqual(classifyLoginAnswer(page(302, "", "/login_with_sso.do?glide_sso_id=x"), HOST), { failure: "auth", reason: "sso" });
  assert.deepEqual(
    classifyLoginAnswer(page(200, '<form method="post" action="https://idp.example.com/sso"><input type="hidden" name="SAMLRequest" value="x"></form>'), HOST),
    { failure: "auth", reason: "sso" },
  );
});

test("a signed-in UI page that mentions MFA, locks or maintenance is not a failed login", () => {
  const ui = "<html><body><nav>Multi-Factor Authentication · Account locked out report · Scheduled maintenance · Hibernating jobs</nav></body></html>";
  assert.equal(classifyLoginAnswer(page(200, ui), HOST), null);
});

test("form answers: the login page, redirects and refusals", () => {
  assert.deepEqual(classifyFormAnswer(page(302, "", "/login.do?sysparm_goto=x"), HOST), { failure: "auth", reason: "credentials" });
  assert.deepEqual(
    classifyFormAnswer(page(200, LOGIN_FORM), HOST, page(200, `${LOGIN_FORM}<p>Your password has expired</p>`)),
    { failure: "auth", reason: "password_change" },
    "the login answer names the reason",
  );
  assert.deepEqual(classifyFormAnswer(page(302, "", "https://idp.example.com/adfs/ls"), HOST), { failure: "auth", reason: "sso" });
  assert.deepEqual(classifyFormAnswer(page(403), HOST), { failure: "instance", reason: "no_access" });
  assert.deepEqual(classifyFormAnswer(page(302, "", "/home.do"), HOST), { failure: "instance", reason: "no_access" });
  assert.deepEqual(classifyFormAnswer(page(401), HOST), { failure: "auth", reason: "credentials" });
  assert.deepEqual(
    classifyFormAnswer(page(200, '<textarea name="script"></textarea>'), HOST),
    { failure: "auth", reason: "unknown" },
    "a form without a token",
  );
});

test("an unknown page's excerpt is short plain text without cookies or tokens (canary)", () => {
  const canaries = {
    cookie: "c4n4ryC00kieValue",
    csrf: "c4n4ryCsrfT0kenValue1234567890abcdef",
    gck: "c4n4ryGck",
    bearer: "eyJhbGciOiJIUzI1NiJ9.c4n4ryJwtPayload.signature",
    session: "c4n4rySess",
  };
  const html =
    `<html><head><script>var g_ck = '${canaries.gck}'; document.cookie = "JSESSIONID=${canaries.cookie}";</script></head><body>` +
    `<input type="hidden" name="sysparm_ck" value="${canaries.csrf}">` +
    `<p>Unexpected answer. glide_session_store=${canaries.session}; Authorization: Bearer ${canaries.bearer}</p>` +
    `<p>JSESSIONID=${canaries.cookie} sysparm_ck=${canaries.csrf} g_ck: ${canaries.gck}</p>` +
    `${"<p>filler text that pushes the page past the excerpt limit</p>".repeat(20)}</body></html>`;
  const excerpt = pageExcerpt(html);
  assert.ok(excerpt.length <= EXCERPT_LENGTH, `${excerpt.length} characters`);
  assert.equal(EXCERPT_LENGTH, 200);
  assert.match(excerpt, /^Unexpected answer\./);
  for (const [name, value] of Object.entries(canaries)) assert.ok(!excerpt.includes(value), `${name} leaked: ${excerpt}`);
  assert.doesNotMatch(excerpt, /c4n4ry/);
  assert.doesNotMatch(excerpt, /[<>]/);
});

test("an excerpt keeps nothing of the run a masked value stood in (B-241)", () => {
  const key = ["AK", "IA"].join("") + "ABCDEFGHJKLMNP23";
  for (const text of [`seen c4n4ry-1-${key} here`, `seen ${key}-c4n4ry-2 here`]) {
    assert.match(pageExcerpt(`<p>${text}</p>`), /^seen \[(?:REDACTED:secret|redacted)\] here$/, text);
  }
});
