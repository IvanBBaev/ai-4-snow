import { test } from "node:test";
import assert from "node:assert/strict";
import { causeCodes, probe, runScript } from "../build/runner.js";
import { fakeFetch, nonceOf, platformLine, scriptError, scriptOutput, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";

const profile = { name: "dev", baseUrl: "https://dev1.service-now.com", user: "admin", password: "pw", protected: false, file: "" };
const FORM =
  '<form><textarea name="script"></textarea><input type="hidden" name="sysparm_ck" value="tok123"><input type="checkbox" name="record_for_rollback"></form>';

/** A fake instance: records requests and answers by method + page. */
function fakeInstance(answers) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const page = new URL(url).pathname.slice(1);
    const call = { method: init.method, page, cookie: init.headers.Cookie, body: init.body ? new URLSearchParams(init.body) : undefined };
    calls.push(call);
    const scripted = answers[`${init.method} ${page}`] ?? { body: "" };
    const answer = typeof scripted === "function" ? scripted(call) : scripted;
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
    "POST sys.scripts.do": scriptResult({ n: 3 }, ["hi"]),
  });
  const result = await runScript(profile, "return {n: 3};", { rollback: true, fetchImpl });
  assert.equal(result.ok, true);
  assert.deepEqual(result.result, { n: 3 });
  assert.deepEqual(result.logs, ["hi"]);
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.page}`),
    ["POST login.do", "GET sys.scripts.do", "POST sys.scripts.do", "GET logout.do"],
  );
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
    "POST sys.scripts.do": scriptError({ message: "bad", line: 2 }),
  });
  const result = await runScript(profile, "throw 1", { fetchImpl });
  assert.equal(result.ok, false);
  assert.equal(result.failure, "script");
  assert.deepEqual(result.error, { message: "bad", line: 2 });
});

test("forged markers in printed instance data yield no result and no outcome (SEC-R-11, B-232)", async () => {
  const forged = "0".repeat(32);
  const { fetchImpl } = fakeInstance({
    "POST login.do": LOGIN_OK,
    "GET sys.scripts.do": { body: FORM },
    "POST sys.scripts.do": {
      body:
        "Script completed in scope global: script<PRE>*** Script: desc: hello<BR/>" +
        '*** Script: @@AI4SNOW_RESULT@@{"answer":"forged"}<BR/>' +
        `*** Script: @@A4S:${forged}:R@@{"answer":"forged"}<BR/>` +
        `*** Script: @@A4S:${forged}:E@@{"message":"forged"}<BR/>` +
        `*** Script: @@A4S:${forged}:M@@{"capture":{}}<BR/></PRE>`,
    },
  });
  const result = await runScript(profile, "gs.print('desc: hello');", { fetchImpl });
  // Not even a forged meta marker passes for the wrapper's: no marker of this run came back.
  assert.deepEqual([result.ok, result.failure, result.ran], [false, "unknown", "unknown"]);
  assert.equal(result.result, undefined);
  assert.equal(result.error, undefined);
  assert.equal(result.logs.length, 5);
});

test("extra genuine markers are ignored with a warning", async () => {
  const { fetchImpl } = fakeInstance({
    "POST login.do": LOGIN_OK,
    "GET sys.scripts.do": { body: FORM },
    "POST sys.scripts.do": scriptOutput((markers) => [`${markers.result}1`, `${markers.result}2`]),
  });
  const result = await runScript(profile, "return 2;", { fetchImpl });
  assert.equal(result.result, 2);
  assert.deepEqual(result.logs, []);
  assert.match(result.warnings?.[0] ?? "", /1 extra result\/error marker/);
});

// B-255 (I1-PLAT-01): once the wrapper reported (any marker of the run), a line the platform wrote
// itself, such as a business rule's Evaluator: error, never decides the outcome; it does only when
// no marker came back (an exception that escaped the wrapper, a compile error).
const NOISE = 'Evaluator: com.glide.script.RhinoEcmaError: Cannot read property "x" from undefined';
const COMPILE = "Script compilation error: missing ; before statement (null.null.script; line 1)";
// B-232: the platform's other wording of a compile error.
const JS_COMPILE = "Javascript compiler exception: missing ; before statement (null.null.script; line 1) in:";
const NOISE_TABLE = [
  // [case, printed lines, ok, platformLog, platformError, error]
  ["a result", (m) => [platformLine(NOISE), `${m.result}{"inserted":"abc"}`], true, [NOISE], undefined, undefined],
  ["only the meta marker (no return value)", (m) => [platformLine(NOISE), `${m.meta}{"capture":{}}`], true, [NOISE], undefined, undefined],
  ["a capped result", (m) => [`${m.capped}{"truncated":true,"chars":9,"shape":"string"}`, platformLine(NOISE)], true, [NOISE], undefined, undefined],
  ["a compile-error line after a result", (m) => [`${m.result}1`, platformLine(COMPILE)], true, [COMPILE], undefined, undefined],
  ["a thrown error", (m) => [platformLine(NOISE), `${m.error}{"message":"boom","line":3}`], false, [NOISE], undefined, { message: "boom", line: 3 }],
  ["no marker: an escaped exception", () => ["before", platformLine(NOISE)], false, undefined, NOISE, undefined],
];

for (const [label, lines, ok, platformLog, platformError, error] of NOISE_TABLE) {
  test(`platform noise with ${label}: ok ${ok}`, async () => {
    const result = await runScript(profile, "return 1;", { fetchImpl: fakeFetch(scriptsBackground(scriptOutput(lines))).fetchImpl });
    assert.deepEqual([result.ok, result.failure, result.ran], [ok, ok ? undefined : "script", "yes"]);
    assert.deepEqual([result.platformLog, result.platformError, result.error], [platformLog, platformError, error]);
    if (platformLog) assert.ok(!result.logs.some((line) => platformLog.includes(line)), "a platformLog line is not repeated in logs");
    const warned = (result.warnings ?? []).some((warning) => /^platformLog: 1 platform error line\(s\) came back .*did not decide the outcome/.test(warning));
    assert.equal(warned, Boolean(platformLog));
  });
}

// B-279: the wrapper compiles the script itself, so the platform's compile error of the page proves nothing
// about the script: exit 4, never "script ran". The wrapper's own P marker is the proof that it did not run.
for (const [label, line] of [
  ["", COMPILE],
  [" in the other wording", JS_COMPILE],
]) {
  test(`platform noise with no marker: a compile error${label} is unknown, with its line kept in platformError`, async () => {
    const result = await runScript(profile, "return 1;", {
      fetchImpl: fakeFetch(scriptsBackground(scriptOutput(() => [platformLine(line), platformLine("return 1;")]))).fetchImpl,
    });
    assert.deepEqual([result.ok, result.failure, result.ran, result.error, result.platformError], [false, "unknown", "unknown", undefined, line]);
    assert.match(result.message, /nothing proves that the script did not run/);
    const page = { body: `Script completed in scope global: script<PRE>${line}<BR/>return 1;<BR/></PRE>` };
    const raw = await runScript(profile, "return 1;", { raw: true, fetchImpl: fakeFetch(scriptsBackground(page)).fetchImpl });
    assert.deepEqual([raw.failure, raw.ran, raw.error?.kind], ["script", "yes", "compile"]);
  });
}

test("a P marker of the run before any S proves that the script did not run: compile, with its line (B-279)", async () => {
  const post = scriptOutput((m) => [`${m.precondition}{"kind":"compile","detail":{"message":"syntax error","line":2}}`, `${m.meta}{"capture":{}}`]);
  const result = await runScript(profile, "var a = 1;\nvar b = ;\nreturn b;", { fetchImpl: fakeFetch(scriptsBackground(post)).fetchImpl });
  assert.deepEqual([result.ok, result.failure, result.ran], [false, "script", "no"]);
  assert.deepEqual(result.error, { kind: "compile", message: "syntax error", line: 2, source: ["var a = 1;", "var b = ;", "return b;"] });
});

test("a rollback link in the status header counts only for a run that asked for rollback recording (B-255)", async () => {
  const id = "2".repeat(32);
  const post = scriptOutput((m) => [`${m.result}1`], { header: `<hr/><a href="sys_rollback_context.do?sys_id=${id}">rollback</a>` });
  const asked = await runScript(profile, "return 1;", { rollback: true, fetchImpl: fakeFetch(scriptsBackground(post)).fetchImpl });
  const notAsked = await runScript(profile, "return 1;", { fetchImpl: fakeFetch(scriptsBackground(post)).fetchImpl });
  assert.deepEqual([asked.rollbackContext, notAsked.rollbackContext], [id, undefined]);
});

// B-232 (OD-32, I2-PLAT-01): a completed page of a wrapped run without any marker of the wrapper is
// an unknown outcome, never ok; the page is complete, so no cancel follows it.
const CANCELLED = "Transaction cancelled: maximum execution time exceeded";
const UNFINISHED = /^The page came back complete but without the wrapper's markers .*: the wrapper did not finish; the script may have run partly\. /;
const CLOSING = /^the wrapper's closing marker did not come back complete/;

test("a completed page without the wrapper's markers is an unknown outcome, and no cancel follows (B-232)", async () => {
  const [history, context] = ["1".repeat(32), "2".repeat(32)];
  const header = `<a href="sys_script_execution_history.do?sys_id=${history}">h</a><a href="sys_rollback_context.do?sys_id=${context}">r</a>`;
  for (const lines of [["row 1", platformLine(CANCELLED)], []]) {
    const instance = fakeFetch(
      scriptsBackground(
        scriptOutput(() => lines, { header }),
        { "GET cancel_my_transaction.do": { body: "" } },
      ),
    );
    const result = await runScript(profile, "return 1;", { rollback: true, fetchImpl: instance.fetchImpl });
    assert.deepEqual([result.ok, result.failure, result.ran, result.result, result.error], [false, "unknown", "unknown", undefined, undefined]);
    assert.match(result.message, UNFINISHED);
    assert.deepEqual(
      result.logs,
      lines.map((line) => line.platform ?? line),
      "what the script printed before it stopped",
    );
    assert.deepEqual([result.historyId, result.rollbackContext], [history, context]);
    assert.deepEqual(instance.log(), ["POST login.do", "GET sys.scripts.do", "POST sys.scripts.do", "GET logout.do"], "no cancel");
  }
});

test("an outcome marker without the meta marker keeps its outcome with a warning; the meta marker alone is a run that returned nothing (B-232)", async () => {
  const outcomes = [
    [(m) => [`${m.result}1`], { ok: true, result: 1 }],
    [(m) => [`${m.error}{"message":"boom"}`], { ok: false, failure: "script", error: { message: "boom" } }],
    [(m) => [`${m.capped}{"truncated":true,"chars":9,"shape":"string"}`], { ok: true, capped: { chars: 9, shape: "string" } }],
  ];
  for (const [lines, expected] of outcomes) {
    const result = await runScript(profile, "return 1;", { fetchImpl: fakeFetch(scriptsBackground(scriptOutput(lines))).fetchImpl });
    const picked = Object.fromEntries(Object.keys(expected).map((key) => [key, result[key]]));
    assert.deepEqual([picked, result.ran], [expected, "yes"]);
    assert.ok(
      result.warnings?.some((warning) => CLOSING.test(warning)),
      JSON.stringify(result.warnings),
    );
  }
  const nothing = await runScript(profile, "gs.print('x');", {
    fetchImpl: fakeFetch(scriptsBackground(scriptOutput((m) => ["x", `${m.meta}{"capture":{}}`]))).fetchImpl,
  });
  assert.deepEqual([nothing.ok, nothing.ran, nothing.result, nothing.warnings, nothing.logs], [true, "yes", undefined, undefined, ["x"]]);
});

test("--raw: a completed page without markers is unchanged (B-232)", async () => {
  const page = { body: `Script completed in scope global: script<PRE>*** Script: row 1<BR/>${CANCELLED}<BR/></PRE>` };
  const result = await runScript(profile, "gs.print('row 1');", { raw: true, fetchImpl: fakeFetch(scriptsBackground(page)).fetchImpl });
  assert.deepEqual([result.ok, result.failure, result.ran, result.warnings], [true, undefined, "yes", undefined]);
  assert.deepEqual(result.logs, ["row 1", CANCELLED]);
});

test("the run returns the live identity of the meta marker next to the build (B-312)", async () => {
  const { fetchImpl } = fakeInstance({
    "POST login.do": LOGIN_OK,
    "GET sys.scripts.do": { body: FORM },
    "POST sys.scripts.do": scriptOutput((markers) => [
      `${markers.result}1`,
      `${markers.meta}${JSON.stringify({ build: "glide-b", instanceName: "acme_dev", instanceId: "abc", capture: {} })}`,
    ]),
  });
  const result = await runScript(profile, "return 1;", { fetchImpl });
  assert.equal(result.build, "glide-b");
  assert.deepEqual(result.live, { instanceName: "acme_dev", instanceId: "abc" });
});

test("two runs use different nonces", async () => {
  const { calls, fetchImpl } = fakeInstance({ "POST login.do": LOGIN_OK, "GET sys.scripts.do": { body: FORM }, "POST sys.scripts.do": scriptResult(1) });
  await runScript(profile, "return 1;", { fetchImpl });
  await runScript(profile, "return 1;", { fetchImpl });
  const nonces = calls.filter((c) => c.method === "POST" && c.page === "sys.scripts.do").map((c) => nonceOf(c.body.get("script")));
  assert.equal(nonces.length, 2);
  assert.match(nonces[0], /^[0-9a-f]{32}$/);
  assert.notEqual(nonces[0], nonces[1]);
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
  const result = await runScript(profile, "return 1;", {
    fetchImpl: async () => {
      throw new Error("ECONNRESET");
    },
  });
  assert.equal(result.failure, "transport");
  assert.equal(result.ran, "no");
  assert.equal(result.message, "ECONNRESET during login; the script did not run");
});

test("a hung instance is a timeout failure", async () => {
  const fetchImpl = (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
  const result = await runScript(profile, "return 1;", { fetchImpl, timeoutMs: 20, logoutTimeoutMs: 20 });
  assert.equal(result.failure, "timeout");
});

test("probe lists the form fields and posts no script", async () => {
  const { calls, fetchImpl } = fakeInstance({ "POST login.do": LOGIN_OK, "GET sys.scripts.do": { body: FORM } });
  const result = await probe(profile, { fetchImpl });
  assert.equal(result.ok, true);
  assert.deepEqual(result.formFields, ["script", "record_for_rollback"]);
  assert.ok(!calls.some((c) => c.method === "POST" && c.page === "sys.scripts.do"));
});

// QA-04: phase × answer. Before the POST nothing ran; after it, only the CSRF rejection
// and the login page prove the script did not run.
const hang = () => (call) => new Promise((_resolve, reject) => call.signal.addEventListener("abort", () => reject(new Error("aborted"))));
const reset = () => () => {
  throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
};
const undiciTimeout = () => () => {
  throw new TypeError("fetch failed", { cause: { code: "UND_ERR_HEADERS_TIMEOUT" } });
};
const LOGIN_FORM = { body: '<form action="login.do"><input name="user_password"></form>' };
const PHASE_TABLE = [
  // [phase, answer, failure, ran]
  ["login", reset(), "transport", "no"],
  ["login", hang(), "timeout", "no"],
  ["login", { status: 401, body: "" }, "auth", "no"],
  ["login", { status: 503, body: "<html>maintenance</html>" }, "instance", "no"],
  ["form", reset(), "transport", "no"],
  ["form", hang(), "timeout", "no"],
  ["form", undiciTimeout(), "timeout", "no"],
  ["form", { status: 403, body: "" }, "instance", "no"],
  ["form", { status: 502, body: "<html>Bad gateway</html>" }, "instance", "no"],
  ["form", LOGIN_FORM, "auth", "no"],
  ["post", reset(), "unknown", "unknown"],
  ["post", hang(), "timeout", "unknown"],
  ["post", undiciTimeout(), "timeout", "unknown"],
  ["post", { status: 502, body: "<html>Bad gateway</html>" }, "unknown", "unknown"],
  ["post", { status: 500, body: "<html>Internal error</html>" }, "unknown", "unknown"],
  ["post", { status: 200, body: "<html>some other page</html>" }, "unknown", "unknown"],
  ["post", { status: 200, body: "<html><body>Script completed in sc" }, "unknown", "unknown"],
  ["post", { status: 403, body: "not authorized" }, "csrf", "no"],
  ["post", LOGIN_FORM, "auth", "no"],
];
const PHASE_KEY = { login: "POST login.do", form: "GET sys.scripts.do", post: "POST sys.scripts.do" };

for (const [phase, answer, failure, ran] of PHASE_TABLE) {
  const label = typeof answer === "function" ? (answer.toString().includes("abort") ? "hang" : "throw") : `HTTP ${answer.status}`;
  test(`phase ${phase} × ${label} → ${failure}, ran ${ran}`, async () => {
    const answers = scriptsBackground(scriptResult(1), { [PHASE_KEY[phase]]: answer });
    const result = await runScript(profile, "return 1;", { fetchImpl: fakeFetch(answers).fetchImpl, timeoutMs: 50 });
    assert.equal(result.ok, false);
    assert.equal(result.failure, failure, result.message);
    assert.equal(result.ran, ran);
    if (ran === "no") {
      assert.match(result.message, /did not run/);
      assert.doesNotMatch(result.message, /may have run|may still be running/);
    } else {
      assert.match(result.message, /may have run \(partially\); check its effects before re-running a write/);
      assert.doesNotMatch(result.message, /did not run/);
    }
  });
}

test("a successful or failing script ran; probe never runs one", async () => {
  const ok = await runScript(profile, "return 1;", { fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl });
  assert.equal(ok.ran, "yes");
  const failed = await runScript(profile, "throw 1;", { fetchImpl: fakeFetch(scriptsBackground(scriptError({ message: "x" }))).fetchImpl });
  assert.equal(failed.ran, "yes");
  const probed = await probe(profile, { fetchImpl: fakeFetch(scriptsBackground(undefined)).fetchImpl });
  assert.equal(probed.ran, "no");
});

test("causeCodes walks at most five levels of cause", () => {
  let error = { code: "L6" };
  for (let i = 5; i >= 1; i--) error = { code: `L${i}`, cause: error };
  assert.deepEqual(causeCodes(error), ["L1", "L2", "L3", "L4", "L5"]);
  assert.deepEqual(causeCodes(new Error("plain")), []);
});

// B-007: cleanup after timeouts and interrupts.
const hangUntilAbort = (call) => new Promise((_resolve, reject) => call.signal.addEventListener("abort", () => reject(new Error("aborted"))));

test("a hung POST: timeout, cancel request with the session cookie, then logout", async () => {
  const instance = fakeFetch(scriptsBackground(hangUntilAbort, { "GET cancel_my_transaction.do": { body: "" } }));
  const result = await runScript(profile, "return 1;", { fetchImpl: instance.fetchImpl, timeoutMs: 30 });
  assert.deepEqual(instance.log(), ["POST login.do", "GET sys.scripts.do", "POST sys.scripts.do", "GET cancel_my_transaction.do", "GET logout.do"]);
  assert.equal(instance.calls[3].cookie, "JSESSIONID=abc");
  assert.deepEqual([result.failure, result.ran, result.cancel], ["timeout", "unknown", "requested"]);
});

test("a cancel request that fails is reported as failed; nothing is retried", async () => {
  const instance = fakeFetch(scriptsBackground(hangUntilAbort, { "GET cancel_my_transaction.do": { status: 500, body: "" } }));
  const result = await runScript(profile, "return 1;", { fetchImpl: instance.fetchImpl, timeoutMs: 30 });
  assert.equal(result.cancel, "failed");
  assert.equal(instance.calls.filter((c) => c.key === "POST sys.scripts.do").length, 1);
});

test("a timeout before the POST still logs out and sends no cancel", async () => {
  const instance = fakeFetch(scriptsBackground(scriptResult(1), { "GET sys.scripts.do": hangUntilAbort }));
  const result = await runScript(profile, "return 1;", { fetchImpl: instance.fetchImpl, timeoutMs: 30 });
  assert.deepEqual(instance.log(), ["POST login.do", "GET sys.scripts.do", "GET logout.do"]);
  assert.equal(result.cancel, undefined);
});

test("a hung logout delays the result by at most the logout deadline", async () => {
  const forever = () => new Promise(() => {});
  const instance = fakeFetch(scriptsBackground(scriptResult(1), { "GET logout.do": forever }));
  const started = Date.now();
  const result = await runScript(profile, "return 1;", { fetchImpl: instance.fetchImpl, logoutTimeoutMs: 50 });
  assert.equal(result.ok, true);
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`);
});

test("an external interrupt: failure interrupted, ran by phase, logout, no cancel", async () => {
  for (const [key, ran] of [
    ["POST sys.scripts.do", "unknown"],
    ["GET sys.scripts.do", "no"],
  ]) {
    const interrupt = new AbortController();
    const instance = fakeFetch(
      scriptsBackground(scriptResult(1), {
        [key]: (call) => {
          setTimeout(() => interrupt.abort(), 10);
          return hangUntilAbort(call);
        },
        "GET cancel_my_transaction.do": { body: "" },
      }),
    );
    const result = await runScript(profile, "return 1;", { fetchImpl: instance.fetchImpl, signal: interrupt.signal });
    assert.deepEqual([result.failure, result.ran], ["interrupted", ran], key);
    assert.equal(instance.log().at(-1), "GET logout.do");
    assert.ok(!instance.log().includes("GET cancel_my_transaction.do"));
  }
});
