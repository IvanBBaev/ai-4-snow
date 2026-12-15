import { test } from "node:test";
import assert from "node:assert/strict";
import { causeCodes, probe, runScript, withExecutor } from "../build/runner.js";
import { UiSession } from "../build/session.js";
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
    "POST sys.scripts.do": scriptOutput((markers) => [`${markers.result}1`, `${markers.result}2`, `${markers.meta}{"capture":{}}`]),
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
  ["a result", (m) => [platformLine(NOISE), `${m.result}{"inserted":"abc"}`, `${m.meta}{"capture":{}}`], true, [NOISE], undefined, undefined],
  ["only the meta marker (no return value)", (m) => [platformLine(NOISE), `${m.meta}{"capture":{}}`], true, [NOISE], undefined, undefined],
  [
    "a capped result",
    (m) => [`${m.capped}{"truncated":true,"chars":9,"shape":"string"}`, platformLine(NOISE), `${m.meta}{"capture":{}}`],
    true,
    [NOISE],
    undefined,
    undefined,
  ],
  ["a compile-error line after a result", (m) => [`${m.result}1`, platformLine(COMPILE), `${m.meta}{"capture":{}}`], true, [COMPILE], undefined, undefined],
  [
    "a thrown error",
    (m) => [platformLine(NOISE), `${m.error}{"message":"boom","line":3}`, `${m.meta}{"capture":{}}`],
    false,
    [NOISE],
    undefined,
    { message: "boom", line: 3 },
  ],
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
  const post = scriptOutput((m) => [`${m.result}1`, `${m.meta}{"capture":{}}`], { header: `<hr/><a href="sys_rollback_context.do?sys_id=${id}">rollback</a>` });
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

// FIX-035 (OD-32, amends B-232): the meta marker is printed after the outcome's marker, so a completed
// page with an R, E or T marker of the run and no complete M marker after it may have been cut short:
// exit 4 in read and write mode alike; what the marker carried is a log line, never the result.
const UNCONFIRMED = /^The page came back with the wrapper's outcome marker but without its closing marker after it, .*the outcome is unknown/;
const MODES = [
  ["read", undefined],
  ["write", { write: true, targets: { tables: [{ table: "incident", ops: ["update"] }], properties: [] } }],
];

test("an R, E or T marker without the M marker after it is an unknown outcome in read and write mode (FIX-035)", async () => {
  const [history, context] = ["1".repeat(32), "2".repeat(32)];
  const header = `<a href="sys_script_execution_history.do?sys_id=${history}">h</a><a href="sys_rollback_context.do?sys_id=${context}">r</a>`;
  const markers = [
    ["R", (m) => [`${m.result}{"n":1}`], 'unconfirmed result marker: {"n":1}'],
    ["E", (m) => [`${m.error}{"message":"boom","line":2}`], "unconfirmed error marker: boom"],
    ["T", (m) => [`${m.capped}{"truncated":true,"chars":9,"shape":"string"}`], "unconfirmed capped marker: a result of 9 characters stayed on the instance"],
  ];
  for (const [mode, hooks] of MODES) {
    for (const [marker, lines, carried] of markers) {
      const label = `${marker} × ${mode}`;
      const instance = fakeFetch(
        scriptsBackground(
          scriptOutput((m) => ["row 1", ...lines(m)], { header }),
          { "GET cancel_my_transaction.do": { body: "" } },
        ),
      );
      const result = await runScript(profile, "return 1;", { rollback: true, ...(hooks ? { hooks } : {}), fetchImpl: instance.fetchImpl });
      assert.deepEqual([result.ok, result.failure, result.ran, result.unconfirmed], [false, "unknown", "unknown", true], label);
      assert.deepEqual(
        [result.result, result.error, result.capped, result.warnings, result.platformLog],
        [undefined, undefined, undefined, undefined, undefined],
        label,
      );
      assert.match(result.message, UNCONFIRMED, label);
      assert.deepEqual(result.logs, ["row 1", carried], label);
      assert.deepEqual([result.historyId, result.rollbackContext], [history, context], label);
      assert.deepEqual(instance.log(), ["POST login.do", "GET sys.scripts.do", "POST sys.scripts.do", "GET logout.do"], `${label}: no cancel`);
      // A complete M marker after it keeps today's outcome.
      const closed = await runScript(profile, "return 1;", {
        ...(hooks ? { hooks } : {}),
        fetchImpl: fakeFetch(scriptsBackground(scriptOutput((m) => [...lines(m), `${m.meta}{"capture":{}}`]))).fetchImpl,
      });
      assert.deepEqual(
        [closed.ran, closed.failure, closed.unconfirmed, closed.warnings],
        ["yes", marker === "E" ? "script" : undefined, undefined, undefined],
        label,
      );
    }
  }
});

test("an unconfirmed marker keeps the platform's lines in platformLog, with the warning (FIX-035)", async () => {
  const result = await runScript(profile, "return 1;", {
    fetchImpl: fakeFetch(scriptsBackground(scriptOutput((m) => [platformLine(NOISE), `${m.result}1`]))).fetchImpl,
  });
  assert.deepEqual([result.failure, result.ran, result.platformLog, result.logs], ["unknown", "unknown", [NOISE], ["unconfirmed result marker: 1"]]);
  assert.ok(
    result.warnings?.some((warning) => /^platformLog: 1 platform error line\(s\) came back/.test(warning)),
    JSON.stringify(result.warnings),
  );
});

test("a forged marker counts as none: no M of the run closes a genuine R, and a forged R is no outcome (FIX-035)", async () => {
  const forged = "0".repeat(32);
  const send = (lines) => runScript(profile, "return 1;", { fetchImpl: fakeFetch(scriptsBackground(scriptOutput(lines))).fetchImpl });
  const unclosed = await send((m) => [`${m.result}1`, `@@A4S:${forged}:M@@{"capture":{}}`]);
  assert.deepEqual([unclosed.failure, unclosed.ran, unclosed.result], ["unknown", "unknown", undefined]);
  assert.match(unclosed.message, UNCONFIRMED);
  // A forged R with no marker of the run is B-232's page without markers, not an unconfirmed outcome.
  const none = await send(() => [`@@A4S:${forged}:R@@1`]);
  assert.deepEqual([none.failure, none.ran, none.result, none.unconfirmed], ["unknown", "unknown", undefined, undefined]);
  assert.match(none.message, UNFINISHED);
  // The meta marker alone is a run that returned nothing.
  const nothing = await send((m) => ["x", `${m.meta}{"capture":{}}`]);
  assert.deepEqual([nothing.ok, nothing.ran, nothing.result, nothing.warnings, nothing.logs], [true, "yes", undefined, undefined, ["x"]]);
  // A meta marker that holds no JSON object is a run that returned nothing, with the warning.
  const bare = await send((m) => [`${m.meta}null`]);
  assert.deepEqual([bare.ok, bare.ran], [true, "yes"]);
  assert.ok(
    bare.warnings?.some((warning) => CLOSING.test(warning)),
    JSON.stringify(bare.warnings),
  );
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

// B-033 (OD-55 I4-U17): an abort of the session (the interrupt bin.ts raises, or B-919's pollStop
// answering true) by phase × source. While the POST's page is out: one cancel request at once (3 s at
// most), then the logout (2 s at most), nothing else; ran unknown with `cancel`, never "cancelled".
// Before the POST: the logout only (2 s), ran no. Between two POSTs, once the last page came back: the same, but
// ran unknown, since an earlier one was sent (FIX-080).
// After a completed page: no cancel (B-232), and the page's outcome. This matrix replaces B-007's
// "an external interrupt: ... logout, no cancel".
const SESSION = ["POST login.do", "GET sys.scripts.do"];
const POST = "POST sys.scripts.do";
const CANCEL = "GET cancel_my_transaction.do";
const LOGOUT = "GET logout.do";

/** The end of the message of a session that ended after one of its POSTs, before the next (FIX-080). */
const EARLIER = /; the next script was not sent, but an earlier one of the session was: the script may have run \(partially\); check its effects/;

/** Lets pending promise callbacks run (setImmediate is never mocked here). */
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** Moves the mocked clock on by `ms`, then lets what it released run. */
async function advance(t, ms) {
  t.mock.timers.tick(ms);
  await settle();
}

/** A request that ignores its signal and never answers: a dead instance. */
const never = () => new Promise(() => {});

/** The cancel and the logout go with a fresh signal: one sent with the session's aborted signal fails here, as on real fetch. */
const fresh =
  (answer = { body: "" }) =>
  (call) => {
    if (call.signal?.aborted) throw new Error("sent with the session's aborted signal");
    return answer;
  };

/** Wraps an answer; `reached` resolves once its request is at fetch. */
function arrival(answer = hangUntilAbort) {
  let arrive;
  const reached = new Promise((resolve) => (arrive = resolve));
  return { reached, handler: (call) => (arrive(call), answer(call)) };
}

/** fakeFetch that also notes the clock (mocked or not) of each request in `at`. */
function clocked(answers) {
  const instance = fakeFetch(answers);
  const at = [];
  const fetchImpl = (url, init) => {
    at.push(Date.now());
    return instance.fetchImpl(url, init);
  };
  return { ...instance, at, fetchImpl };
}

/** The two ways to abort a session while its POST is out; `abort()` returns the clock's time of the abort. */
const SOURCES = {
  "an interrupt": () => {
    const interrupt = new AbortController();
    return {
      during: "Interrupted during post; ",
      options: { signal: interrupt.signal },
      abort: () => {
        interrupt.abort();
        return Date.now();
      },
    };
  },
  "a stop (pollStop true)": (t) => {
    let stop = false;
    return {
      // FIX-080: the message names the poll.
      during: "Interrupted during post (the stop poll found a stop); ",
      options: { postHooks: { pollStop: () => stop } },
      abort: () => {
        stop = true;
        t.mock.timers.tick(500);
        return Date.now();
      },
    };
  },
};

test("an abort while the POST's page is out: one cancel at once, then the logout, nothing else; ran unknown, cancel requested (B-033)", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
  for (const [source, made] of Object.entries(SOURCES)) {
    const { options, abort, during } = made(t);
    const post = arrival();
    const instance = clocked(scriptsBackground(post.handler, { [CANCEL]: fresh(), [LOGOUT]: fresh() }));
    const run = runScript(profile, "return 1;", { fetchImpl: instance.fetchImpl, ...options });
    await post.reached;
    const at = abort();
    const result = await run;
    assert.deepEqual(instance.log(), [...SESSION, POST, CANCEL, LOGOUT], source);
    assert.deepEqual(instance.at.slice(3), [at, at], `${source}: the cancel at once, the logout as soon as it answered`);
    assert.equal(instance.calls[3].cookie, "JSESSIONID=abc", `${source}: the cancel acts on the session's own transaction`);
    assert.deepEqual([result.ok, result.failure, result.ran, result.cancel], [false, "interrupted", "unknown", "requested"], source);
    assert.ok(result.message.startsWith(`${during}the script may have run (partially); check its effects`), `${source}: ${result.message}`);
    assert.doesNotMatch(result.message, /cancel/i, `${source}: nothing says that the transaction was cancelled`);
  }
});

test("a hanging cancel and logout: the cancel is given up at 3 s, the logout 2 s later; the run ends 5 s after the abort, cancel failed (B-033)", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
  for (const [source, made] of Object.entries(SOURCES)) {
    const { options, abort } = made(t);
    const post = arrival();
    const instance = clocked(scriptsBackground(post.handler, { [CANCEL]: never, [LOGOUT]: never }));
    let settled = false;
    const run = runScript(profile, "return 1;", { fetchImpl: instance.fetchImpl, ...options });
    void run.then(() => (settled = true));
    await post.reached;
    const at = abort();
    await settle();
    assert.deepEqual(instance.log(), [...SESSION, POST, CANCEL], `${source}: the cancel at once`);
    await advance(t, 2_999);
    assert.deepEqual(instance.log().at(-1), CANCEL, `${source}: the cancel still has its 3 s`);
    await advance(t, 1);
    assert.deepEqual(instance.log(), [...SESSION, POST, CANCEL, LOGOUT], `${source}: the logout once the cancel is given up`);
    await advance(t, 1_999);
    assert.equal(settled, false, `${source}: the logout still has its 2 s`);
    await advance(t, 1);
    assert.equal(settled, true, `${source}: over 5 s after the abort`);
    const result = await run;
    assert.deepEqual(instance.at.slice(3), [at, at + 3_000], source);
    assert.equal(Date.now() - at, 5_000, source);
    assert.deepEqual([result.failure, result.ran, result.cancel], ["interrupted", "unknown", "failed"], source);
  }
});

/** A point the work or a hook reaches (`arrive`), and holds until the test lets it go on (`go`). */
function checkpoint() {
  let arrive;
  let go;
  const reached = new Promise((resolve) => (arrive = resolve));
  const resumed = new Promise((resolve) => (go = resolve));
  return { reached, arrive, resumed, go };
}

const T = { trailer: "// t" };

/** Two scripts in one session, as discover's pages go. */
const twoScripts = async (executor) => {
  await executor.exec("return 1;", T);
  return executor.exec("return 2;", T);
};

test("an abort before a POST (during the sign-in, the form, or between two POSTs) sends no cancel and no POST, only the logout, given up 2 s after the abort; ran no, or unknown after an earlier POST (B-033, FIX-080)", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const rows = {
    "during the sign-in": () => {
      const held = arrival();
      return { answers: { "POST login.do": held.handler }, reached: held.reached, sent: ["POST login.do"] };
    },
    "during the form": () => {
      const held = arrival();
      return { answers: { "GET sys.scripts.do": held.handler }, reached: held.reached, sent: SESSION };
    },
    // The first page came back complete, so the phase it left no longer counts.
    "between two POSTs, while the work waits": () => {
      const pause = checkpoint();
      const work = async (executor) => {
        await executor.exec("return 1;", T);
        pause.arrive();
        await pause.resumed;
        return executor.exec("return 2;", T);
      };
      return { work, reached: pause.reached, afterAbort: pause.go, sent: [...SESSION, POST] };
    },
    "between two POSTs, while the next one's beforePost runs": () => {
      const pause = checkpoint();
      let asked = 0;
      const beforePost = () => (asked++ === 0 ? undefined : (pause.arrive(), new Promise(() => {})));
      return { options: { postHooks: { beforePost } }, reached: pause.reached, sent: [...SESSION, POST] };
    },
  };
  for (const [label, row] of Object.entries(rows)) {
    const { answers = {}, options = {}, work = twoScripts, reached, afterAbort = () => undefined, sent } = row();
    const interrupt = new AbortController();
    const instance = fakeFetch(scriptsBackground([scriptResult(1), scriptResult(2)], { ...answers, [CANCEL]: fresh(), [LOGOUT]: never }));
    let settled = false;
    const run = withExecutor(profile, { fetchImpl: instance.fetchImpl, signal: interrupt.signal, ...options }, work);
    void run.then(() => (settled = true));
    await reached;
    const at = Date.now();
    interrupt.abort();
    afterAbort();
    await settle();
    await advance(t, 1_999);
    assert.equal(settled, false, label);
    await advance(t, 1);
    assert.equal(settled, true, `${label}: the logout has 2 s after an abort`);
    const outcome = await run;
    assert.deepEqual(instance.log(), [...sent, LOGOUT], `${label}: no further POST, no cancel`);
    const earlier = sent.includes(POST);
    assert.deepEqual(
      [outcome.ok, outcome.failure, outcome.ran, outcome.cancel, Date.now() - at],
      [false, "interrupted", earlier ? "unknown" : "no", undefined, 2_000],
      label,
    );
    assert.match(outcome.message, earlier ? EARLIER : /the script did not run$/, label);
  }
});

test("an abort after a completed page sends no cancel and keeps the page's outcome; a logout it lands in is given up 2 s later (B-033, B-232)", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  // The interrupt comes while the final logout hangs: the page's outcome stands, without the logout's own 10 s.
  const interrupt = new AbortController();
  const logout = arrival(never);
  const instance = clocked(scriptsBackground(scriptResult(1), { [CANCEL]: fresh(), [LOGOUT]: logout.handler }));
  let settled = false;
  const run = runScript(profile, "return 1;", { fetchImpl: instance.fetchImpl, signal: interrupt.signal });
  void run.then(() => (settled = true));
  await logout.reached;
  await advance(t, 1_000);
  interrupt.abort();
  await settle();
  await advance(t, 1_999);
  assert.equal(settled, false);
  await advance(t, 1);
  assert.equal(settled, true, "2 s after the abort, not at the logout's own 10 s");
  const result = await run;
  assert.deepEqual([result.ok, result.ran, result.result, result.failure, result.cancel], [true, "yes", 1, undefined, undefined]);
  assert.deepEqual(instance.log(), [...SESSION, POST, LOGOUT], "no cancel after a completed page");

  // The abort comes while the POST is out, but its page still comes back complete (the transport did not stop it).
  const late = new AbortController();
  const complete = (call) => {
    late.abort();
    return scriptResult(2)(call);
  };
  const answered = fakeFetch(scriptsBackground(complete, { [CANCEL]: fresh(), [LOGOUT]: fresh() }));
  const kept = await runScript(profile, "return 2;", { fetchImpl: answered.fetchImpl, signal: late.signal });
  assert.deepEqual([kept.ok, kept.ran, kept.result, kept.cancel], [true, "yes", 2, undefined]);
  assert.deepEqual(answered.log(), [...SESSION, POST, LOGOUT], "no cancel after a completed page");
});

test("a send that throws before the transport has the POST: ran no, no cancel, the logout; unknown only for an earlier POST (FIX-077)", async (t) => {
  const { send } = UiSession.prototype;
  let left = 0;
  t.mock.method(UiSession.prototype, "send", function (method, page, fields) {
    if (method === "POST" && page === "sys.scripts.do" && left-- === 0) throw new Error("no socket");
    return send.call(this, method, page, fields);
  });
  const reported = [];
  const postHooks = { onPostSent: () => void reported.push("sent") };
  const instance = () => fakeFetch(scriptsBackground([scriptResult(1), scriptResult(2)], { [CANCEL]: fresh(), [LOGOUT]: fresh() }));

  const first = instance();
  const single = await runScript(profile, "return 1;", { fetchImpl: first.fetchImpl, postHooks });
  assert.deepEqual([single.ok, single.failure, single.ran, single.cancel], [false, "transport", "no", undefined]);
  assert.match(single.message, /^no socket during form; the script did not run$/);
  assert.deepEqual(first.log(), [...SESSION, LOGOUT]);
  assert.deepEqual(reported, [], "nothing was handed over");

  // The second script of a session: it was not sent, but the first one was.
  left = 1;
  const next = instance();
  const second = await withExecutor(profile, { fetchImpl: next.fetchImpl, postHooks }, twoScripts);
  assert.deepEqual([second.ok, second.failure, second.ran, second.phase, second.cancel], [false, "transport", "unknown", "form", undefined]);
  assert.match(second.message, EARLIER);
  assert.deepEqual(next.log(), [...SESSION, POST, LOGOUT]);
  assert.deepEqual(reported, ["sent"]);
});

test("a transport that throws at once after it took the POST may have sent it: ran unknown and one cancel (FIX-077)", async () => {
  const instance = fakeFetch(scriptsBackground(scriptResult(1), { [CANCEL]: fresh(), [LOGOUT]: fresh() }));
  const fetchImpl = (url, init) => {
    const answer = instance.fetchImpl(url, init);
    if (init.method === "POST" && new URL(url).pathname === "/sys.scripts.do") throw new Error("torn down");
    return answer;
  };
  const result = await runScript(profile, "return 1;", { fetchImpl });
  assert.deepEqual([result.ok, result.ran, result.cancel], [false, "unknown", "requested"]);
  assert.deepEqual(instance.log(), [...SESSION, POST, CANCEL, LOGOUT]);
});

test("after an abort no exec posts: a multi-script work and probe --capabilities send nothing more (B-033)", async () => {
  // The first page comes back complete although the session was aborted while it was out: its outcome
  // stands and no cancel follows it, but the work's next exec throws before anything is sent.
  const interrupt = new AbortController();
  const first = (call) => {
    interrupt.abort();
    return scriptResult(1)(call);
  };
  const instance = fakeFetch(scriptsBackground([first, scriptResult(2), scriptResult(3)], { [CANCEL]: fresh(), [LOGOUT]: fresh() }));
  const tried = [];
  const outcome = await withExecutor(profile, { fetchImpl: instance.fetchImpl, signal: interrupt.signal }, async (executor) => {
    for (const script of ["return 1;", "return 2;", "return 3;"]) {
      try {
        tried.push((await executor.exec(script, T)).result);
      } catch (error) {
        tried.push(error.name);
      }
    }
    return tried;
  });
  assert.deepEqual(outcome, { ok: true, value: [1, "AbortError", "AbortError"] }, "even a work that goes on after the throw");
  assert.deepEqual(instance.log(), [...SESSION, POST, LOGOUT]);
  const again = new AbortController();
  const uncaught = fakeFetch(scriptsBackground([(call) => (again.abort(), scriptResult(1)(call)), scriptResult(2)], { [CANCEL]: fresh(), [LOGOUT]: fresh() }));
  const stopped = await withExecutor(profile, { fetchImpl: uncaught.fetchImpl, signal: again.signal }, twoScripts);
  assert.deepEqual(
    [stopped.ok, stopped.failure, stopped.ran, stopped.cancel],
    [false, "interrupted", "unknown", undefined],
    "the page before the abort was complete: no cancel, but its script was sent",
  );
  assert.deepEqual(uncaught.log(), [...SESSION, POST, LOGOUT]);

  // --timeout between two POSTs is no POST's timeout either: the second is not sent and no cancel follows, but the first was sent.
  const slow = fakeFetch(scriptsBackground([scriptResult(1), scriptResult(2)], { [CANCEL]: fresh(), [LOGOUT]: fresh() }));
  const timedOut = await withExecutor(profile, { fetchImpl: slow.fetchImpl, timeoutMs: 30 }, async (executor) => {
    await executor.exec("return 1;", T);
    await new Promise((resolve) => setTimeout(resolve, 60));
    return executor.exec("return 2;", T);
  });
  assert.deepEqual([timedOut.ok, timedOut.failure, timedOut.ran, timedOut.cancel], [false, "timeout", "unknown", undefined]);
  assert.match(timedOut.message, EARLIER);
  assert.deepEqual(slow.log(), [...SESSION, POST, LOGOUT]);

  // probe --capabilities: an abort during the form sends no POST; one during its POST cancels, then the logout.
  for (const [key, ran, expected] of [
    ["GET sys.scripts.do", "no", [...SESSION, LOGOUT]],
    [POST, "unknown", [...SESSION, POST, CANCEL, LOGOUT]],
  ]) {
    const probeInterrupt = new AbortController();
    const held = arrival();
    const probed = fakeFetch(scriptsBackground(scriptResult("1"), { [key]: held.handler, [CANCEL]: fresh(), [LOGOUT]: fresh() }));
    const pending = probe(profile, { script: "return '1';", ...T, fetchImpl: probed.fetchImpl, signal: probeInterrupt.signal });
    await held.reached;
    probeInterrupt.abort();
    const result = await pending;
    assert.deepEqual([result.ok, result.failure, result.ran], [false, "interrupted", ran], key);
    assert.deepEqual(probed.log(), expected, key);
  }
});

// B-233 (OD-23 Q6): B-033's abort path has a third source, a POST's own deadline (`postTimeoutMs`, discover's 120 s
// pages), and a cancel follows every unknown outcome whose page is out or is not a script page, once per POST. A test
// on the fake clock fails within seconds when a change leaves it hanging.
const HELD = { timeout: 10_000 };

/** Lets the session run until `done()` holds, for 100 turns of the event loop at most. */
async function until(done) {
  for (let turn = 0; turn < 100 && !done(); turn++) await settle();
}

test(
  "each POST has its own deadline from its handover: one past it aborts the session as --timeout does, with one cancel, then the logout (B-233)",
  HELD,
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    /** An answer that comes `ms` after its request, unless the session aborts it first. */
    const slow = (ms, build) => (call) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(build(call)), ms);
        call.signal.addEventListener("abort", () => (clearTimeout(timer), reject(new Error("aborted"))));
      });
    const posts = [arrival(slow(100_000, scriptResult(1))), arrival(slow(100_000, scriptResult(2))), arrival()];
    const instance = clocked(
      scriptsBackground(
        posts.map((post) => post.handler),
        { [CANCEL]: fresh(), [LOGOUT]: fresh() },
      ),
    );
    const done = [];
    const run = withExecutor(profile, { fetchImpl: instance.fetchImpl, timeoutMs: 30 * 60_000, postTimeoutMs: 120_000 }, async (executor) => {
      for (const script of ["return 1;", "return 2;", "return 3;"]) done.push((await executor.exec(script, T)).result);
      return done;
    });
    // Two POSTs of 100 s each: each within its own 120 s, so the session goes on although they took 200 s together.
    for (const post of posts.slice(0, 2)) {
      await post.reached;
      await advance(t, 100_000);
    }
    await posts[2].reached;
    const sent = Date.now();
    await advance(t, 119_999);
    assert.deepEqual(instance.log(), [...SESSION, POST, POST, POST], "the third POST still has its 120 s");
    await advance(t, 1);
    await until(() => instance.log().includes(LOGOUT));
    assert.deepEqual(instance.log(), [...SESSION, POST, POST, POST, CANCEL, LOGOUT]);
    const outcome = await run;
    assert.deepEqual(done, [1, 2]);
    assert.deepEqual(instance.at.slice(-2), [sent + 120_000, sent + 120_000], "the cancel at the deadline, the logout once it answered");
    assert.deepEqual([outcome.ok, outcome.failure, outcome.ran, outcome.cancel], [false, "timeout", "unknown", "requested"]);
    assert.match(outcome.message, /^No answer within 120s during post; the script may have run \(partially\)/);
  },
);

test(
  "an interrupt during another outcome's cancel gives it up 3 s later, then the logout 2 s later: the run ends 5 s after the interrupt (B-233, B-033)",
  HELD,
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    for (const [label, answer, failure, timeoutMs] of [
      ["a POST past --timeout", hangUntilAbort, "timeout", 1_000],
      ["an answer that is not a script page", () => ({ status: 502, body: "<html>Bad gateway</html>" }), "unknown", undefined],
    ]) {
      const interrupt = new AbortController();
      const post = arrival(answer);
      const cancel = arrival(never);
      const instance = clocked(scriptsBackground(post.handler, { [CANCEL]: cancel.handler, [LOGOUT]: never }));
      let settled = false;
      const run = runScript(profile, "return 1;", { fetchImpl: instance.fetchImpl, signal: interrupt.signal, ...(timeoutMs ? { timeoutMs } : {}) });
      void run.then(() => (settled = true));
      await post.reached;
      if (timeoutMs) await advance(t, timeoutMs);
      await cancel.reached;
      // The cancel has 15 s of its own; the interrupt comes 1 s into it.
      await advance(t, 1_000);
      const at = Date.now();
      interrupt.abort();
      await settle();
      await advance(t, 2_999);
      assert.deepEqual(instance.log(), [...SESSION, POST, CANCEL], `${label}: the cancel still has 3 s from the interrupt`);
      await advance(t, 1);
      assert.deepEqual(instance.log(), [...SESSION, POST, CANCEL, LOGOUT], `${label}: the logout once the cancel is given up`);
      await advance(t, 1_999);
      assert.equal(settled, false, `${label}: the logout still has its 2 s`);
      await advance(t, 1);
      assert.equal(settled, true, `${label}: within bin.ts's 6 s grace`);
      const result = await run;
      assert.equal(Date.now() - at, 5_000, label);
      assert.deepEqual([result.failure, result.ran, result.cancel], [failure, "unknown", "failed"], `${label}: the outcome stands`);
    }
  },
);

test("in a session of several POSTs an answer that is not a script page gets its one cancel before the next POST; a completed page gets none (B-233)", async () => {
  const instance = fakeFetch(
    scriptsBackground([{ status: 504, body: "<html>Gateway timeout</html>" }, scriptResult(2)], { [CANCEL]: fresh(), [LOGOUT]: fresh() }),
  );
  const outcome = await withExecutor(profile, { fetchImpl: instance.fetchImpl }, async (executor) => {
    const first = await executor.exec("return 1;", T);
    const second = await executor.exec("return 2;", T);
    return [first.failure, first.ran, first.cancel, second.result, second.cancel];
  });
  assert.deepEqual(outcome, { ok: true, value: ["unknown", "unknown", "requested", 2, undefined] });
  assert.deepEqual(instance.log(), [...SESSION, POST, CANCEL, POST, LOGOUT]);
});

// B-233 (FIX-NEW-overlapping-exec, B-033's review): the session judges by one flag whether a POST's page is out, so a
// second exec while one is pending is refused before anything of it is sent. B-023 (FIX-NEW-overlap-pending-exec, B-233's
// review): the refusal ends the session, so the pending call sends nothing more and its POST, once out, is unknown.
test(
  "one exec at a time: a call while another of the session is pending is refused, sends nothing and ends the session; the refusal leaves the POST that is out unknown, with its cancel (B-233, B-023)",
  HELD,
  async () => {
    let answer;
    const first = arrival((call) => new Promise((resolve) => (answer = () => resolve(scriptResult(1)(call)))));
    const instance = fakeFetch(scriptsBackground([first.handler, scriptResult(2)], { [CANCEL]: fresh(), [LOGOUT]: fresh() }));
    const tried = [];
    const outcome = await withExecutor(profile, { fetchImpl: instance.fetchImpl }, async (executor) => {
      const one = executor.exec("return 1;", T);
      await first.reached;
      tried.push(
        await executor.exec("return 2;", T).then(
          () => "sent",
          (error) => error.message,
        ),
      );
      // A work that catches the refusal and goes on: its pending call's late answer still comes back to it, and nothing more is sent.
      answer();
      tried.push((await one).result);
      tried.push(
        await executor.exec("return 2;", T).then(
          () => "sent",
          (error) => error.message,
        ),
      );
      return "went on";
    });
    assert.match(tried[0], /^one script at a time: another script of this session was still pending/);
    assert.equal(tried[1], 1, "the pending one's answer still reaches it");
    assert.match(tried[2], /^one script at a time/, "and no later exec of the session goes");
    assert.deepEqual(
      [outcome.ok, outcome.failure, outcome.ran, outcome.cancel],
      [false, "unknown", "unknown", undefined],
      "the session ends as the refusal left it: its POST was sent, and its page came back complete (no cancel)",
    );
    assert.deepEqual(instance.log(), [...SESSION, POST, LOGOUT]);

    // A work that lets the refusal end the session: the POST that is out is no proof of anything, so ran unknown and its cancel.
    const out = arrival();
    const ended = fakeFetch(scriptsBackground(out.handler, { [CANCEL]: fresh(), [LOGOUT]: fresh() }));
    const together = await withExecutor(profile, { fetchImpl: ended.fetchImpl }, (executor) =>
      Promise.all([executor.exec("return 1;", T), executor.exec("return 2;", T)]),
    );
    assert.deepEqual([together.ok, together.failure, together.ran, together.cancel], [false, "unknown", "unknown", "requested"]);
    assert.deepEqual(ended.log(), [...SESSION, POST, CANCEL, LOGOUT], "one POST, its cancel, then the logout");
  },
);

// B-023 (FIX-NEW-overlap-pending-exec): before B-023 the refusal left the session running, so a first call that waited on
// beforePost posted after the sign-out and the outcome said ran "no"; a late answer of a POST the session's end had
// cancelled got a second cancel after the sign-out.
test(
  "an overlapping exec while the first waits on beforePost: no POST after the sign-out, and ran no; once the first posted, ran unknown (B-023)",
  HELD,
  async () => {
    let open;
    const gate = new Promise((resolve) => (open = resolve));
    let asked;
    const waiting = new Promise((resolve) => (asked = resolve));
    const events = [];
    const instance = fakeFetch(scriptsBackground(scriptResult(1), { [CANCEL]: fresh(), [LOGOUT]: fresh() }));
    const fetchImpl = (url, init) => {
      events.push(`${init?.method ?? "GET"} ${new URL(url).pathname.slice(1)}`);
      return instance.fetchImpl(url, init);
    };
    const beforePost = () => {
      asked();
      return gate;
    };
    const outcome = await withExecutor(profile, { fetchImpl, postHooks: { beforePost } }, async (executor) => {
      const one = executor.exec("return 1;", T);
      await waiting;
      return Promise.all([one, executor.exec("return 2;", T)]);
    });
    open();
    await settle();
    await settle();
    assert.deepEqual([outcome.ok, outcome.failure, outcome.ran, outcome.cancel], [false, "transport", "no", undefined]);
    assert.match(outcome.message, /^one script at a time: .*the script did not run$/);
    assert.deepEqual(events, [...SESSION, LOGOUT], "the first call's POST never went, not even once its beforePost let it");

    // The first call had handed its POST over: the session's outcome is not ran "no".
    const out = arrival();
    const posted = fakeFetch(scriptsBackground(out.handler, { [CANCEL]: fresh(), [LOGOUT]: fresh() }));
    const sent = await withExecutor(profile, { fetchImpl: posted.fetchImpl, postHooks: { beforePost: () => undefined } }, async (executor) => {
      const one = executor.exec("return 1;", T);
      await out.reached;
      return Promise.all([one, executor.exec("return 2;", T)]);
    });
    assert.deepEqual([sent.ok, sent.failure, sent.ran, sent.cancel], [false, "unknown", "unknown", "requested"]);
    assert.deepEqual(posted.log(), [...SESSION, POST, CANCEL, LOGOUT]);
  },
);

test("a late answer of the POST that the overlap's end cancelled sends no second cancel after the sign-out (B-023)", HELD, async () => {
  let answer;
  const first = arrival(() => new Promise((resolve) => (answer = () => resolve({ status: 502, body: "<html>Bad gateway</html>" }))));
  const instance = fakeFetch(scriptsBackground(first.handler, { [CANCEL]: [fresh(), fresh()], [LOGOUT]: fresh() }));
  let late;
  const outcome = await withExecutor(profile, { fetchImpl: instance.fetchImpl }, async (executor) => {
    const one = executor.exec("return 1;", T);
    late = one;
    await first.reached;
    return Promise.all([one, executor.exec("return 2;", T)]);
  });
  assert.deepEqual([outcome.ok, outcome.failure, outcome.ran, outcome.cancel], [false, "unknown", "unknown", "requested"]);
  assert.deepEqual(instance.log(), [...SESSION, POST, CANCEL, LOGOUT]);
  // The transport answers the POST only now, with a page that is no script page: its cancel was sent already.
  answer();
  const result = await late;
  assert.deepEqual([result.failure, result.ran, result.cancel], ["unknown", "unknown", "requested"]);
  assert.deepEqual(instance.log(), [...SESSION, POST, CANCEL, LOGOUT], "nothing after the sign-out");
});

// FIX-068: the work awaits neither call, so a rejection without a handler fails this test as it would end bin.ts in a
// second document. `open` then lets the first call go on after the sign-out: its beforePost, its page or its cancel.
test(
  "a second exec, wherever the first call is: no request follows the sign-out, one cancel at most, ran and cancel follow the first POST (FIX-068)",
  HELD,
  async (t) => {
    const badGateway = { status: 502, body: "<html>Bad gateway</html>" };
    const SENT = { failure: "unknown", ran: "unknown", cancel: "requested", sent: [...SESSION, POST, CANCEL, LOGOUT] };
    const rows = {
      "the first waits on beforePost": () => {
        const asked = arrival(() => new Promise((resolve) => (asked.open = resolve)));
        return {
          postHooks: { beforePost: () => asked.handler() },
          post: scriptResult(1),
          reached: asked.reached,
          open: () => asked.open(),
          expected: { failure: "transport", ran: "no", cancel: undefined, sent: [...SESSION, LOGOUT] },
        };
      },
      "the first has its POST out": () => {
        const out = arrival();
        return { post: out.handler, reached: out.reached, open: () => undefined, expected: SENT };
      },
      "the first gets its page late, after the sign-out": () => {
        const out = arrival(() => new Promise((resolve) => (out.open = resolve)));
        return { post: out.handler, reached: out.reached, open: () => out.open(badGateway), expected: SENT };
      },
      "the first runs its cancel": () => {
        const cancelling = arrival(() => new Promise((resolve) => (cancelling.open = resolve)));
        return {
          post: () => badGateway,
          cancel: cancelling.handler,
          reached: cancelling.reached,
          during: () => cancelling.open({ body: "" }),
          open: () => undefined,
          expected: SENT,
        };
      },
    };
    for (const [name, row] of Object.entries(rows)) {
      await t.test(name, HELD, async () => {
        const { postHooks, post, cancel = fresh(), reached, during, open, expected } = row();
        const instance = fakeFetch(scriptsBackground(post, { [CANCEL]: cancel, [LOGOUT]: fresh() }));
        const outcome = await withExecutor(profile, { fetchImpl: instance.fetchImpl, ...(postHooks ? { postHooks } : {}) }, async (executor) => {
          void executor.exec("return 1;", T);
          await reached;
          void executor.exec("return 2;", T);
          during?.();
        });
        const { message } = outcome;
        assert.deepEqual({ failure: outcome.failure, ran: outcome.ran, cancel: outcome.cancel, sent: instance.log() }, expected);
        assert.match(message, /^one script at a time: /, "the refusal is reported as itself, not as a timeout");
        open();
        await settle();
        await settle();
        assert.deepEqual(instance.log(), expected.sent, "nothing after the sign-out");
      });
    }
  },
);

test("the cancel an overlapping exec's session reports is the pending call's own: kept once it is over, never an earlier POST's (FIX-068)", HELD, async () => {
  const badGateway = { status: 502, body: "<html>Bad gateway</html>" };
  // The work catches the refusal and waits for the first call, whose page is no script page: its cancel ended before the session did.
  let answer;
  const first = arrival(() => new Promise((resolve) => (answer = () => resolve(badGateway))));
  const instance = fakeFetch(scriptsBackground(first.handler, { [CANCEL]: fresh({ status: 500, body: "" }), [LOGOUT]: fresh() }));
  const kept = await withExecutor(profile, { fetchImpl: instance.fetchImpl }, async (executor) => {
    const one = executor.exec("return 1;", T);
    await first.reached;
    await assert.rejects(executor.exec("return 2;", T), /^Error: one script at a time/);
    answer();
    return (await one).cancel;
  });
  assert.deepEqual([kept.ok, kept.ran, kept.cancel], [false, "unknown", "failed"]);
  assert.deepEqual(instance.log(), [...SESSION, POST, CANCEL, LOGOUT]);

  // The pending call never got past beforePost: the cancel of an earlier POST, sent in its call or at the session's end, is not its own.
  const failed = () => {
    throw new Error("socket hang up");
  };
  for (const [answer, own] of [
    [() => badGateway, "requested"],
    [failed, "threw"],
  ]) {
    let asked = 0;
    const waiting = arrival(() => new Promise(() => {}));
    const beforePost = () => (asked++ === 0 ? undefined : waiting.handler());
    const earlier = fakeFetch(scriptsBackground(answer, { [CANCEL]: fresh(), [LOGOUT]: fresh() }));
    const refused = await withExecutor(profile, { fetchImpl: earlier.fetchImpl, postHooks: { beforePost } }, async (executor) => {
      const one = await executor.exec("return 1;", T).then(
        (result) => result.cancel,
        () => "threw",
      );
      assert.equal(one, own);
      const two = executor.exec("return 2;", T);
      await waiting.reached;
      return Promise.all([two, executor.exec("return 3;", T)]);
    });
    assert.deepEqual([refused.failure, refused.ran, refused.cancel], ["transport", "unknown", undefined], own);
    assert.match(refused.message, EARLIER, own);
    assert.deepEqual(earlier.log(), [...SESSION, POST, CANCEL, LOGOUT], own);
  }
});

test("an exec after an overlap, once the pending call has settled, is refused as the overlap was and leaves nothing unhandled (FIX-068)", HELD, async () => {
  const out = arrival();
  const instance = fakeFetch(scriptsBackground(out.handler, { [CANCEL]: fresh(), [LOGOUT]: fresh() }));
  let third;
  const outcome = await withExecutor(profile, { fetchImpl: instance.fetchImpl }, async (executor) => {
    const one = executor.exec("return 1;", T);
    await out.reached;
    void executor.exec("return 2;", T);
    await assert.rejects(one);
    third = executor.exec("return 3;", T);
    await settle();
  });
  await assert.rejects(third, /^Error: one script at a time/);
  assert.deepEqual([outcome.failure, outcome.ran, outcome.cancel], ["unknown", "unknown", "requested"]);
  assert.deepEqual(instance.log(), [...SESSION, POST, CANCEL, LOGOUT]);
});
