import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { createRuntime, hashId, scriptsPageAnswer } from "../../eval/fake-glide/index.mjs";
import { readHistory } from "../../build/history.js";
import { writeFailureNext, writeUnknownNext } from "../../build/rollback-text.js";
import { dataDir, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, platformLine, scriptError, scriptOutput, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

function setup() {
  const env = testEnv();
  writeInstance(env, "dev");
  const script = path.join(tempDir("ai4snow-outcome-"), "q.js");
  writeFileSync(script, "return 1;");
  return { env, script };
}

/** A run; a write goes as the user approved its dry run (B-931). */
async function run(answers, extra = []) {
  const { env, script } = setup();
  const instance = fakeFetch(answers);
  // A write keeps its journal: --no-history is refused with --write (B-024).
  const history = extra.includes("--write") ? [] : ["--no-history"];
  const out = await runCli(["run", script, "-i", "dev", ...history, ...extra], { env, fetchImpl: instance.fetchImpl, approve: true });
  return { ...out, instance };
}

test("a POST rejected with an undici header timeout exits 4 with failure timeout", async () => {
  const { exit, json } = await run(
    scriptsBackground(() => {
      throw new TypeError("fetch failed", { cause: { code: "UND_ERR_HEADERS_TIMEOUT" } });
    }),
  );
  assert.equal(exit, 4);
  assert.equal(json.failure, "timeout");
  assert.equal(json.ran, "unknown");
});

test("a lost POST answer exits 4 with failure unknown; a failed login exits 2 with ran no", async () => {
  const lost = await run(scriptsBackground({ status: 504, body: "<html>Gateway Timeout</html>" }));
  assert.equal(lost.exit, 4);
  assert.deepEqual([lost.json.failure, lost.json.ran], ["unknown", "unknown"]);
  assert.match(lost.json.message, /may have run \(partially\)/);
  const login = await run(scriptsBackground(scriptResult(1), { "POST login.do": { status: 401, body: "" } }));
  assert.equal(login.exit, 2);
  assert.deepEqual([login.json.failure, login.json.ran], ["auth", "no"]);
});

// B-233 (OD-23 Q6): a load balancer cuts a request at 5 minutes, so a run waits 290 s at most.
test("--timeout accepts 1-290 seconds and defaults to 110; 291, 0 and 3600 exit 64 with zero requests (B-233)", async () => {
  for (const bad of ["291", "3600", "3601", "3000000", "0", "0.5", "-1", "abc"]) {
    for (const mode of [[], ["--dry-run"]]) {
      const { exit, json, instance } = await run({}, ["--timeout", bad, ...mode]);
      assert.deepEqual([exit, json.failure], [64, "usage"], bad);
      // "-1" reads as an option, which the argument parser refuses first.
      if (!bad.startsWith("-")) assert.equal(json.message, "--timeout must be between 1 and 290 seconds", bad);
      assert.deepEqual(instance.calls, [], `${bad}: zero requests`);
    }
  }
  for (const good of ["290", "1"]) assert.equal((await run(scriptsBackground(scriptResult(1)), ["--timeout", good])).exit, 0, good);
  for (const argv of [["--help"], ["run", "--help"]]) {
    const help = await runCli(argv);
    assert.match(help.stdout, /--timeout <seconds> +Give up waiting after this long \(default 110, 1-290\)\n/, argv.join(" "));
  }
});

test("a TLS failure exits 2 with a schema-valid cause; a plain network error has none", async () => {
  const tls = await run({
    "POST login.do": () => {
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("self-signed certificate in certificate chain"), { code: "SELF_SIGNED_CERT_IN_CHAIN" }),
      });
    },
  });
  assert.equal(tls.exit, 2);
  assert.deepEqual([tls.json.failure, tls.json.ran, tls.json.cause.code], ["transport", "no", "SELF_SIGNED_CERT_IN_CHAIN"]);
  assert.match(tls.json.cause.hint, /NODE_EXTRA_CA_CERTS/);
  const plain = await run({
    "POST login.do": () => {
      throw new Error("socket hang up");
    },
  });
  assert.equal(plain.exit, 2);
  assert.ok(!("cause" in plain.json));
});

// B-255 (I1-PLAT-01): the wrapper's marker decides the outcome; a business rule's error line never flips it.
test("a finished run with business-rule noise exits 0; the line comes back in platformLog, redacted, with a warning", async () => {
  const noise = "Evaluator: com.glide.script.RhinoEcmaError: login failed, password=hunter2";
  const { exit, json, stderr } = await run(
    scriptsBackground(scriptOutput((m) => [platformLine(noise), `${m.result}{"inserted":"abc"}`, `${m.meta}{"capture":{}}`])),
  );
  assert.equal(exit, 0, stderr);
  assert.deepEqual([json.ok, json.failure, json.ran, json.result], [true, undefined, "yes", { inserted: "abc" }]);
  assert.deepEqual(json.platformLog, ["Evaluator: com.glide.script.RhinoEcmaError: login failed, password=[REDACTED:secret]"]);
  assert.deepEqual([json.redactions, json.logs, json.platformError], [1, [], undefined]);
  assert.ok(json.untrusted.includes("platformLog"));
  assert.match(json.warnings.at(-1), /^platformLog: 1 platform error line\(s\) came back .*Check what the script read or wrote/);
  assert.doesNotMatch(JSON.stringify(json), /hunter2/);
});

// B-250: with no marker the platform's error line is the outcome (B-255); it is redacted like the log line it also is.
test("with no marker the platform's error line is redacted in platformError, and a compile error's message too", async () => {
  const line = "Evaluator: com.glide.script.RhinoEcmaError: login failed, password=hunter2";
  const escaped = await run(scriptsBackground(scriptOutput(() => [platformLine(line)])));
  assert.equal(escaped.exit, 1, escaped.stderr);
  const masked = "Evaluator: com.glide.script.RhinoEcmaError: login failed, password=[REDACTED:secret]";
  assert.deepEqual([escaped.json.failure, escaped.json.platformError, escaped.json.logs, escaped.json.redactions], ["script", masked, [masked], 2]);
  const compileLine = "Script compilation error: token = 'hunter2' (null.null.script; line 1)";
  const compile = await run(scriptsBackground(scriptOutput(() => [platformLine(compileLine), platformLine("return 1;")])));
  // B-279: the platform's compile error of the wrapped page proves nothing about the script (exit 4).
  assert.equal(compile.exit, 4, compile.stderr);
  assert.deepEqual(
    [compile.json.failure, compile.json.ran, compile.json.platformError, compile.json.redactions],
    ["unknown", "unknown", "Script compilation error: token = '[REDACTED:secret]' (null.null.script; line 1)", 1],
  );
  for (const { json } of [escaped, compile]) assert.doesNotMatch(JSON.stringify(json), /hunter2/);
});

test("a script error's message and stack, the session messages and a bad result marker's excerpt are redacted like logs", async () => {
  const secret = "Zq7SecretAbc123";
  const thrown = await run(
    scriptsBackground(scriptError({ message: `auth failed token=${secret}`, line: 3, stack: `Error: auth failed token=${secret}\n    at line 3` })),
  );
  assert.equal(thrown.exit, 1, thrown.stderr);
  assert.deepEqual(
    [thrown.json.error.message, thrown.json.error.stack, thrown.json.error.line, thrown.json.redactions],
    ["auth failed token=[REDACTED:secret]", "Error: auth failed token=[REDACTED:secret]\n    at line 3", 3, 2],
  );
  const messages = await run(
    scriptsBackground(scriptOutput((m) => [`${m.result}1`, `${m.meta}{"messages":{"error":["login failed, password=hunter2"],"info":["token: ${secret}"]}}`])),
  );
  assert.equal(messages.exit, 0, messages.stderr);
  assert.deepEqual(messages.json.platformMessages, { error: ["login failed, password=[REDACTED:secret]"], info: ["token: [REDACTED:secret]"] });
  // An unreadable result's excerpt is the result's text: the key-based redaction of a result cannot reach it.
  const bad = await run(scriptsBackground(scriptOutput((m) => [`${m.result}{"password":"hunter2","rows":[`, `${m.meta}{"capture":{}}`])));
  assert.equal(bad.json.error.message, 'Result marker carried invalid JSON: {"password":"[REDACTED:secret]","rows":[');
  for (const { json } of [thrown, messages, bad]) assert.doesNotMatch(JSON.stringify(json), new RegExp(`hunter2|${secret}`));
});

// B-255 (I2-DEV-04): a failed write is never "fix and retry": its earlier writes stay committed.
const CONTEXT = "c".repeat(32);
const [FORGED_HISTORY, FORGED_CONTEXT] = ["e".repeat(32), "f".repeat(32)];
// The script prints links as record text could: printed output must never name the run's history or rollback.
const INSERT_THEN_THROW = [
  "var gr = new GlideRecord('x_test_order');",
  "gr.initialize();",
  "gr.setValue('item', 'Mouse');",
  "gr.insert();",
  `gs.print('see sys_script_execution_history.do?sys_id=${FORGED_HISTORY} and sys_rollback_context.do?sys_id=${FORGED_CONTEXT}');`,
  "throw new Error('stopped after the first row');",
].join("\n");

/**
 * The fake instance's page. Its status header gets a rollback link whether or not the run asked
 * for rollback recording (`rollback: false` leaves it out), and `history: false` drops its
 * execution history link: the CLI may trust a link only from that header (the links: B-219).
 */
const platformPage =
  (answer, { rollback = true, history = true } = {}) =>
  (call) => {
    const page = answer(call);
    let body = history ? page.body : page.body.replace(/<a href="sys_script_execution_history[^>]*>[^<]*<\/a>/, "");
    if (rollback) body = body.replace("<PRE>", `<a href="sys_rollback_context.do?sys_id=${CONTEXT}">Rollback</a><PRE>`);
    return { ...page, body };
  };

test("a write that throws after its first insert exits 1 with writesMayHaveCommitted and a do-not-re-run next", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const write = async (runtime, extra = [], links = {}) => {
    const fetchImpl = fakeFetch(scriptsBackground(platformPage(scriptsPageAnswer(runtime), links))).fetchImpl;
    const argv = ["run", "-", "-i", "dev", "--verbose", "--write", "--reason", "add the order", ...extra];
    return runCli(argv, { env, stdin: INSERT_THEN_THROW, fetchImpl, approve: true });
  };
  const printedIds = (json) => [json.rollbackContext, json.historyId, json.next].filter((field) => /e{32}|f{32}/.test(field ?? ""));
  const runtime = createRuntime();
  const { exit, json } = await write(runtime);
  assert.equal(exit, 1);
  assert.deepEqual([json.ok, json.failure, json.ran, json.error.message], [false, "script", "yes", "stopped after the first row"]);
  assert.deepEqual(
    runtime.writes.map((w) => `${w.op} ${w.table}`),
    ["insert x_test_order"],
    "the insert before the throw is committed",
  );
  const handles = { historyId: hashId("history", 1), reversible: "run", rollbackUntil: "unknown" };
  // The row's context is the run's; the planted header link differs from it, so the run warns and the row wins.
  assert.deepEqual([json.writesMayHaveCommitted, json.rollbackContext, json.historyId], [true, hashId("rollback", 1), handles.historyId]);
  assert.deepEqual([json.reversible, json.rollbackUntil], ["run", "unknown"]);
  assert.ok(
    json.warnings.some((w) => /header/.test(w)),
    JSON.stringify(json.warnings),
  );
  assert.equal(json.next, writeFailureNext(handles));
  assert.deepEqual(printedIds(json), [], "the links the script printed name nothing");
  // A spilled document keeps the instruction on stdout.
  const spilled = await write(createRuntime(), ["--out", path.join(tempDir("ai4snow-outcome-"), "full.json")]);
  assert.equal(spilled.exit, 1);
  assert.deepEqual(
    [spilled.json.truncated, spilled.json.writesMayHaveCommitted, spilled.json.rollbackContext, spilled.json.next],
    [true, true, hashId("rollback", 1), json.next],
  );
  // Not recorded for rollback: the header's link is not this run's, and the printed one never was. --write always records
  // rollback (--no-rollback is refused with it, B-024), so this is a write the analyzer found, run without --write.
  const unrecorded = await runCli(["run", "-", "-i", "dev", "--verbose", "--allow", "WRITE-PROPERTY", "--reason", "add the order"], {
    env,
    stdin: ["gs.setProperty('x_acme.flag', 'on');", ...INSERT_THEN_THROW.split("\n").slice(4)].join("\n"),
    fetchImpl: fakeFetch(scriptsBackground(platformPage(scriptsPageAnswer(createRuntime())))).fetchImpl,
    approve: true,
  });
  assert.deepEqual([unrecorded.exit, unrecorded.json.writesMayHaveCommitted, unrecorded.json.rollbackContext], [1, true, undefined]);
  assert.deepEqual([unrecorded.json.reversible, unrecorded.json.historyId], ["none", handles.historyId]);
  assert.equal(unrecorded.json.next, writeFailureNext({ ...handles, reversible: "none" }));
  assert.deepEqual(printedIds(unrecorded.json), []);
  // Recorded, but the header links nothing: the printed links stay printed text.
  const unlinked = await write(createRuntime(), [], { rollback: false, history: false });
  assert.deepEqual([unlinked.exit, unlinked.json.rollbackContext, unlinked.json.historyId], [1, undefined, undefined]);
  assert.equal(unlinked.json.next, writeFailureNext({ reversible: "unknown", rollbackUntil: "unknown" }));
  assert.deepEqual(printedIds(unlinked.json), []);
  assert.ok(
    unlinked.json.logs.some((line) => line.includes(FORGED_CONTEXT)),
    "the printed link is only a log line",
  );
});

test("write mode is --write or a write the analyzer found; a failed read keeps the plain exit 1", async () => {
  const failing = (script, extra) => {
    const { env } = setup();
    const fetchImpl = fakeFetch(scriptsBackground(scriptError({ message: "boom", line: 2 }))).fetchImpl;
    return runCli(["run", "-", "-i", "dev", ...extra], { env, stdin: script, fetchImpl, approve: true });
  };
  const flagged = await failing("var n = A4S.count('incident', 'active=true');\nreturn n;", ["--write", "--reason", "user asked"]);
  const allowed = await failing("gs.setProperty('x_acme.flag', 'on');\nreturn 1;", ["--allow", "WRITE-PROPERTY", "--reason", "user asked"]);
  const read = await failing("var n = A4S.count('incident', 'active=true');\nreturn n;", []);
  for (const out of [flagged, allowed, read]) assert.deepEqual([out.exit, out.json.failure], [1, "script"], out.stdout);
  assert.deepEqual([flagged.json.writesMayHaveCommitted, allowed.json.writesMayHaveCommitted], [true, true]);
  assert.match(allowed.json.next, /^Do not re-run this script/);
  assert.deepEqual([read.json.writesMayHaveCommitted, read.json.next], [undefined, undefined]);
});

// B-232 (OD-32, I2-PLAT-01): a completed page without the wrapper's markers is an unknown outcome
// (exit 4), never ok; no cancel follows a completed page. In write mode an exit 4 is never re-run.
const CANCELLED = "Transaction cancelled: maximum execution time exceeded";
const CANCEL_ANSWER = { "GET cancel_my_transaction.do": { body: "" } };
const WRITE = ["--write", "--reason", "fix the rows"];

test("a completed page without the wrapper's markers exits 4 and sends no cancel; --raw is unchanged (B-232)", async () => {
  const page = (header = "") =>
    scriptsBackground(
      scriptOutput(() => ["row 1", platformLine(CANCELLED)], { header }),
      CANCEL_ANSWER,
    );
  const read = await run(page());
  assert.equal(read.exit, 4, read.stdout);
  assert.deepEqual([read.json.ok, read.json.failure, read.json.ran, read.json.returned], [false, "unknown", "unknown", false]);
  assert.match(read.json.message, /the wrapper did not finish; the script may have run partly/);
  assert.match(read.stderr, /^ai-4-snow: unknown: The page came back complete but without the wrapper's markers/m);
  assert.deepEqual(read.json.logs, ["row 1", CANCELLED]);
  assert.deepEqual([read.json.next, read.json.writesMayHaveCommitted], [undefined, undefined], "a read may be run again");
  assert.deepEqual(read.instance.log(), ["POST login.do", "GET sys.scripts.do", "POST sys.scripts.do", "GET logout.do"], "no cancel");
  // In write mode the run may have committed part of its writes: the next says not to re-run it.
  const write = await run(page(`<a href="sys_rollback_context.do?sys_id=${CONTEXT}">Rollback</a>`), WRITE);
  assert.deepEqual([write.exit, write.json.failure, write.json.ran, write.json.writesMayHaveCommitted], [4, "unknown", "unknown", undefined]);
  assert.equal(write.json.rollbackContext, CONTEXT);
  assert.equal(write.json.historyId, undefined, "with no history id the next names no path");
  assert.equal(write.json.next, writeUnknownNext({ reversible: "unknown", rollbackUntil: "unknown" }));
  assert.ok(!write.instance.log().includes("GET cancel_my_transaction.do"), "no cancel");
  // --raw posts no wrapper, so a page without markers stays what it was.
  const rawPage = scriptsBackground({ body: `Script completed in scope global: script<PRE>*** Script: row 1<BR/>${CANCELLED}<BR/></PRE>` });
  const raw = await runCli(["run", "-", "-i", "dev", "--no-history", "--raw"], {
    env: setup().env,
    stdin: "gs.print('row 1');",
    fetchImpl: fakeFetch(rawPage).fetchImpl,
  });
  assert.deepEqual([raw.exit, raw.json.ok, raw.json.ran, raw.json.logs], [0, true, "yes", ["row 1", CANCELLED]]);
});

// FIX-035 (OD-32): an R, E or T marker of the run without the M marker after it is exit 4 in read and write mode;
// what it carried is a log line (untrusted, redacted), never the result; read mode may repeat, write mode may not.
test("an R, E or T marker without the M marker exits 4 unknown/unknown; read mode may repeat it, write mode may not (FIX-035)", async () => {
  const canary = "hunter2";
  const markers = [
    ["R", (m) => [`${m.result}{"password":"${canary}","n":1}`], /^unconfirmed result marker: \{"password":"\[REDACTED:secret\]","n":1\}$/],
    // A log line gets only line masking: the value is redacted by its keys first, nested values included.
    [
      "R",
      (m) => [`${m.result}{"password":{"v":"${canary}"},"token":["${canary}"],"n":1}`],
      /^unconfirmed result marker: \{"password":"\[REDACTED:secret\]","token":"\[REDACTED:secret\]","n":1\}$/,
    ],
    ["E", (m) => [`${m.error}{"message":"auth failed token=${canary}","line":2}`], /^unconfirmed error marker: auth failed token=\[REDACTED:secret\]$/],
    ["T", (m) => [`${m.capped}{"truncated":true,"chars":9,"shape":"string"}`], /^unconfirmed capped marker: a result of 9 characters stayed on the instance$/],
  ];
  for (const [mode, extra] of [
    ["read", []],
    ["write", WRITE],
  ]) {
    for (const [marker, lines, carried] of markers) {
      const label = `${marker} × ${mode}`;
      const { exit, json, stderr, instance } = await run(
        scriptsBackground(
          scriptOutput((m) => ["row 1", ...lines(m)]),
          CANCEL_ANSWER,
        ),
        extra,
      );
      assert.equal(exit, 4, `${label}: ${stderr}`);
      assert.deepEqual([json.ok, json.failure, json.ran, json.returned], [false, "unknown", "unknown", false], label);
      assert.deepEqual([json.result, json.error, json.resultCapped, json.unconfirmed], [undefined, undefined, undefined, undefined], label);
      assert.equal(json.logs[0], "row 1", label);
      assert.match(json.logs[1], carried, label);
      assert.ok(json.untrusted.includes("logs"), label);
      assert.doesNotMatch(JSON.stringify(json), new RegExp(canary), label);
      assert.match(stderr, /^ai-4-snow: unknown: The page came back with the wrapper's outcome marker but without its closing marker/m, label);
      assert.ok(!instance.log().includes("GET cancel_my_transaction.do"), `${label}: no cancel`);
      if (mode === "read") {
        assert.match(json.next, /^The script is read-only, so it may be run again as it is/, label);
      } else {
        assert.equal(json.next, writeUnknownNext({ reversible: "unknown", rollbackUntil: "unknown" }), label);
        assert.match(json.next, /^Do not re-run this script/, label);
      }
      assert.equal(json.writesMayHaveCommitted, undefined, label);
    }
  }
});

test("every exit 4 in write mode says not to re-run; writesMayHaveCommitted stays exit 1's (B-232)", async () => {
  const timeout = () => {
    throw new TypeError("fetch failed", { cause: { code: "UND_ERR_HEADERS_TIMEOUT" } });
  };
  const timedOut = await run(scriptsBackground(timeout, CANCEL_ANSWER), WRITE);
  assert.deepEqual([timedOut.exit, timedOut.json.failure, timedOut.json.writesMayHaveCommitted], [4, "timeout", undefined]);
  assert.equal(timedOut.json.next, writeUnknownNext({ reversible: "unknown", rollbackUntil: "unknown" }));
  // --write always records rollback (B-024): a write the analyzer found, run without --write, records none.
  const { env, script } = setup();
  writeFileSync(script, "gs.setProperty('x_acme.flag', 'on');\nreturn 1;");
  const unrecorded = await runCli(["run", script, "-i", "dev", "--allow", "WRITE-PROPERTY", "--reason", "fix the rows"], {
    env,
    fetchImpl: fakeFetch(scriptsBackground(timeout, CANCEL_ANSWER)).fetchImpl,
    approve: true,
  });
  assert.equal(unrecorded.exit, 4);
  assert.equal(unrecorded.json.next, writeUnknownNext({ reversible: "unknown", rollbackUntil: "unknown" }));
});

test("a compile error in the platform's other wording, with no marker of the wrapper, is unknown: exit 4 (B-232, B-279)", async () => {
  const line = "Javascript compiler exception: missing ; before statement (null.null.script; line 1) in:";
  const { exit, json } = await run(scriptsBackground(scriptOutput(() => [platformLine(line), platformLine("return 1;")])));
  assert.equal(exit, 4);
  assert.deepEqual([json.failure, json.ran, json.platformError, json.error], ["unknown", "unknown", line, undefined]);
});

// B-233 (OD-23 Q6, OD-32 C12): a phase × cause matrix. Every outcome with ran "unknown" after the POST that is not
// an interrupt gets exactly one cancel request, never retried: exit 4 with `cancel`, and nothing says the
// transaction was cancelled. A failure before the POST and a completed page (B-232's without the M marker
// included) send none. An interrupt keeps B-033's cancel.
const SESSION = ["POST login.do", "GET sys.scripts.do"];
const POST = "POST sys.scripts.do";
const CANCEL = "GET cancel_my_transaction.do";
const LOGOUT = "GET logout.do";
const LOGIN_PAGE = { body: '<form action="login.do"><input name="user_password"></form>' };
const thrown = (code) => () => {
  throw new TypeError("fetch failed", { cause: { code } });
};
const hung = (call) => new Promise((_resolve, reject) => call.signal.addEventListener("abort", () => reject(new Error("aborted"))));
const page = (status, body) => ({ status, body });

test("a phase × cause matrix: one cancel per unknown outcome after the POST, none before it or after a completed page (B-233)", async () => {
  // Before the POST nothing ran and nothing is cancelled: exit 2, ran no.
  const failed = [
    ["a transport error", thrown("ECONNRESET")],
    ["the transport's timeout", thrown("UND_ERR_HEADERS_TIMEOUT")],
    ["an HTTP 500 page", page(500, "<html>Internal Server Error</html>")],
    ["HTTP 502", page(502, "<html>Bad gateway</html>")],
    ["HTTP 503", page(503, "<html>Service unavailable</html>")],
    ["HTTP 504", page(504, "<html>Gateway timeout</html>")],
  ];
  for (const phase of ["POST login.do", "GET sys.scripts.do"]) {
    for (const [cause, answer] of failed) {
      const label = `${phase} × ${cause}`;
      const { exit, json, instance } = await run(scriptsBackground(scriptResult(1), { [phase]: answer, ...CANCEL_ANSWER }));
      assert.deepEqual([exit, json.ran, json.cancel], [2, "no", undefined], label);
      assert.deepEqual(instance.log(), [...SESSION.slice(0, SESSION.indexOf(phase) + 1), LOGOUT], `${label}: no POST, no cancel`);
    }
  }
  // After the POST without a complete page: exit 4, and one cancel request, never retried, whatever it answers.
  const unknown = [
    // [cause, answer, failure, extra argv]
    ["--timeout", hung, "timeout", ["--timeout", "1"]],
    ["the transport's header timeout", thrown("UND_ERR_HEADERS_TIMEOUT"), "timeout"],
    ["the transport's body timeout", thrown("UND_ERR_BODY_TIMEOUT"), "timeout"],
    ["a connection reset", thrown("ECONNRESET"), "unknown"],
    ["an HTTP 500 page", page(500, "<html>Internal Server Error</html>"), "unknown"],
    ["HTTP 502", page(502, "<html>Bad gateway</html>"), "unknown"],
    ["HTTP 503", page(503, "<html>Service unavailable</html>"), "unknown"],
    ["HTTP 504", page(504, "<html>Gateway timeout</html>"), "unknown"],
    ["the transport's synthetic 502", page(502, ""), "unknown"],
    ["a page that is not a script page", page(200, "<html>some other page</html>"), "unknown"],
    ["a script page cut short", page(200, "<html><body>Script completed in sc"), "unknown"],
  ];
  for (const [cause, answer, failure, extra = []] of unknown) {
    for (const [answered, cancel] of [
      [{ body: "" }, "requested"],
      [{ status: 500, body: "" }, "failed"],
    ]) {
      const label = `post × ${cause}, cancel ${cancel}`;
      const { exit, json, instance } = await run(scriptsBackground(answer, { [CANCEL]: answered }), extra);
      assert.deepEqual([exit, json.failure, json.ran, json.cancel], [4, failure, "unknown", cancel], label);
      assert.deepEqual(instance.log(), [...SESSION, POST, CANCEL, LOGOUT], `${label}: one cancel, then the logout`);
      assert.match(json.message, /the script may have run \(partially\)/, label);
      assert.doesNotMatch(json.message, /cancel/i, `${label}: nothing says that the transaction was cancelled`);
    }
  }
  // After the POST with a complete page: its outcome, and no cancel (B-232's page without the M marker included).
  const completed = [
    // [page, answer, exit, failure]
    ["a result", scriptResult(1), 0, undefined],
    ["a script error", scriptError({ message: "boom", line: 1 }), 1, "script"],
    ["a page without any marker of the wrapper", scriptOutput(() => ["row 1", platformLine(CANCELLED)]), 4, "unknown"],
    ["a result without the M marker (FIX-035)", scriptOutput((m) => [`${m.result}1`]), 4, "unknown"],
    ["a compile error without a marker of the wrapper", scriptOutput(() => [platformLine("Javascript compiler exception: x (script#1)")]), 4, "unknown"],
    ["the CSRF rejection", page(403, "not authorized"), 2, "csrf"],
    ["the login page", LOGIN_PAGE, 2, "auth"],
  ];
  for (const [label, answer, code, failure] of completed) {
    const { exit, json, instance } = await run(scriptsBackground(answer, CANCEL_ANSWER));
    assert.deepEqual([exit, json.failure, json.cancel], [code, failure, undefined], `post × ${label}`);
    assert.deepEqual(instance.log(), [...SESSION, POST, LOGOUT], `post × ${label}: no cancel`);
  }
  // An interrupt while the POST is out keeps B-033's cancel: once, then the logout.
  const { env, script } = setup();
  const interrupt = new AbortController();
  const instance = fakeFetch(
    scriptsBackground((call) => {
      const pending = hung(call);
      interrupt.abort();
      return pending;
    }, CANCEL_ANSWER),
  );
  const { exit, json } = await runCli(["run", script, "-i", "dev", "--no-history"], {
    env,
    fetchImpl: instance.fetchImpl,
    seams: { signal: interrupt.signal },
  });
  assert.deepEqual([exit, json.failure, json.ran, json.cancel], [4, "interrupted", "unknown", "requested"]);
  assert.deepEqual(instance.log(), [...SESSION, POST, CANCEL, LOGOUT]);
});

test("in write mode an exit 4 with cancel says not to re-run but to check the effects, and names history resolve only as not available yet; its history line keeps cancel (B-233)", async () => {
  const { env, script } = setup();
  const instance = fakeFetch(scriptsBackground(page(502, "<html>Bad gateway</html>"), CANCEL_ANSWER));
  const { exit, json } = await runCli(["run", script, "-i", "dev", ...WRITE], { env, fetchImpl: instance.fetchImpl, approve: true });
  assert.deepEqual([exit, json.failure, json.ran, json.cancel, json.writesMayHaveCommitted], [4, "unknown", "unknown", "requested", undefined]);
  assert.equal(json.next, writeUnknownNext({ reversible: "unknown", rollbackUntil: "unknown" }));
  // Until B-921 builds it, history resolve answers not-built with ran "no", which reads as "make the change with run".
  assert.doesNotMatch(json.next, /ai-4-snow history resolve|history resolve (?!<runId>)/, "no line to run");
  const [record] = readHistory("dev", dataDir(env));
  assert.deepEqual([record.finished.outcome.failure, record.finished.outcome.ran, record.finished.outcome.cancel], ["unknown", "unknown", "requested"]);
});
