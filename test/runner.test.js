import { test } from "node:test";
import assert from "node:assert/strict";
import { probe, runScript } from "../build/runner.js";
import { RESULT_MARKER } from "../build/protocol.js";

const profile = { name: "dev", baseUrl: "https://dev1.service-now.com", user: "admin", password: "pw", protected: false, file: "" };
const FORM = '<form><textarea name="script"></textarea><input type="hidden" name="sysparm_ck" value="tok123"><input type="checkbox" name="record_for_rollback"></form>';

/** A fake instance: records requests and answers by method + page. */
function fakeInstance(answers) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const page = new URL(url).pathname.slice(1);
    calls.push({ method: init.method, page, cookie: init.headers.Cookie, body: init.body ? new URLSearchParams(init.body) : undefined });
    const answer = answers[`${init.method} ${page}`] ?? { body: "" };
    const headers = new Headers(answer.headers ?? {});
    return new Response(answer.body, { status: answer.status ?? 200, headers });
  };
  return { calls, fetchImpl };
}

const LOGIN_OK = { status: 302, body: "", headers: { "set-cookie": "JSESSIONID=abc; Path=/; HttpOnly", location: "welcome.do" } };

test("runs a script: login, form, post, parse, logout", async () => {
  const { calls, fetchImpl } = fakeInstance({
    "POST login.do": LOGIN_OK,
    "GET sys.scripts.do": { body: FORM },
    "POST sys.scripts.do": { body: `Script completed in scope global: script<PRE>*** Script: hi<BR/>*** Script: ${RESULT_MARKER}{&quot;n&quot;:3}<BR/></PRE>` },
  });
  const result = await runScript(profile, "return {n: 3};", { rollback: true, fetchImpl });
  assert.equal(result.ok, true);
  assert.deepEqual(result.result, { n: 3 });
  assert.deepEqual(result.logs, ["hi"]);
  assert.deepEqual(calls.map((c) => `${c.method} ${c.page}`), ["POST login.do", "GET sys.scripts.do", "POST sys.scripts.do", "GET logout.do"]);
  assert.equal(calls[0].body.get("user_name"), "admin");
  assert.equal(calls[1].cookie, "JSESSIONID=abc");
  const post = calls[2].body;
  assert.equal(post.get("sysparm_ck"), "tok123");
  assert.equal(post.get("sys_scope"), "global");
  assert.equal(post.get("record_for_rollback"), "on");
  assert.match(post.get("script"), /return \{n: 3\};/);
});

test("a thrown script error is a script failure", async () => {
  const { fetchImpl } = fakeInstance({
    "POST login.do": LOGIN_OK,
    "GET sys.scripts.do": { body: FORM },
    "POST sys.scripts.do": { body: 'Script completed in scope global: script<PRE>*** Script: @@AI4SNOW_ERROR@@{"message":"bad","line":2}</PRE>' },
  });
  const result = await runScript(profile, "throw 1", { fetchImpl });
  assert.equal(result.ok, false);
  assert.equal(result.failure, "script");
  assert.deepEqual(result.error, { message: "bad", line: 2 });
});

test("a rejected login is an auth failure and nothing is posted", async () => {
  const { calls, fetchImpl } = fakeInstance({
    "POST login.do": { body: '<form action="login.do"><input name="user_password"></form>' },
    "GET sys.scripts.do": { body: '<form action="login.do"><input name="user_password"></form>' },
  });
  const result = await runScript(profile, "return 1;", { fetchImpl });
  assert.equal(result.failure, "auth");
  assert.match(result.message, /login was not accepted/);
  assert.ok(!calls.some((c) => c.method === "POST" && c.page === "sys.scripts.do"));
});

test("a CSRF rejection says the script did not run", async () => {
  const { fetchImpl } = fakeInstance({
    "POST login.do": LOGIN_OK,
    "GET sys.scripts.do": { body: FORM },
    "POST sys.scripts.do": { body: "not authorized" },
  });
  const result = await runScript(profile, "return 1;", { fetchImpl });
  assert.equal(result.failure, "csrf");
});

test("a network error is a transport failure", async () => {
  const result = await runScript(profile, "return 1;", { fetchImpl: async () => { throw new Error("ECONNRESET"); } });
  assert.equal(result.failure, "transport");
  assert.equal(result.message, "ECONNRESET");
});

test("a hung instance is a timeout failure", async () => {
  const fetchImpl = (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
  const result = await runScript(profile, "return 1;", { fetchImpl, timeoutMs: 20 });
  assert.equal(result.failure, "timeout");
});

test("probe lists the form fields and posts no script", async () => {
  const { calls, fetchImpl } = fakeInstance({ "POST login.do": LOGIN_OK, "GET sys.scripts.do": { body: FORM } });
  const result = await probe(profile, { fetchImpl });
  assert.equal(result.ok, true);
  assert.deepEqual(result.formFields, ["script", "record_for_rollback"]);
  assert.ok(!calls.some((c) => c.method === "POST" && c.page === "sys.scripts.do"));
});
