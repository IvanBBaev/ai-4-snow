import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { createRuntime, hashId, scriptsPageAnswer } from "../../eval/fake-glide/index.mjs";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, platformLine, scriptError, scriptOutput, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

function setup() {
  const env = testEnv();
  writeInstance(env, "dev");
  const script = path.join(tempDir("ai4snow-outcome-"), "q.js");
  writeFileSync(script, "return 1;");
  return { env, script };
}

async function run(answers, extra = []) {
  const { env, script } = setup();
  const instance = fakeFetch(answers);
  const out = await runCli(["run", script, "-i", "dev", "--no-history", ...extra], { env, fetchImpl: instance.fetchImpl });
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

test("--timeout accepts 1-3600 seconds and defaults to 110", async () => {
  for (const bad of ["3000000", "3601", "0", "0.5", "-1", "abc"]) {
    const { exit, json, instance } = await run({}, ["--timeout", bad]);
    assert.equal(exit, 64, bad);
    assert.equal(json.failure, "usage");
    assert.deepEqual(instance.calls, []);
  }
  assert.equal((await run(scriptsBackground(scriptResult(1)), ["--timeout", "3600"])).exit, 0);
  const help = await runCli(["--help"]);
  assert.match(help.stdout, /default 110, 1-3600/);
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
  const { exit, json, stderr } = await run(scriptsBackground(scriptOutput((m) => [platformLine(noise), `${m.result}{"inserted":"abc"}`])));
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
  const bad = await run(scriptsBackground(scriptOutput((m) => [`${m.result}{"password":"hunter2","rows":[`])));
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
    const argv = ["run", "-", "-i", "dev", "--no-history", "--verbose", "--write", "--reason", "add the order", ...extra];
    return runCli(argv, { env, stdin: INSERT_THEN_THROW, fetchImpl });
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
  assert.deepEqual([json.writesMayHaveCommitted, json.rollbackContext, json.historyId], [true, CONTEXT, hashId("history", 1)]);
  assert.equal(
    json.next,
    "Do not re-run this script: its writes before the failure may have committed. Check their effects with a read-only script, " +
      `or ask the user to roll the run back (rollbackContext ${CONTEXT}); then fix the script and run it only on the remaining rows.`,
  );
  assert.deepEqual(printedIds(json), [], "the links the script printed name nothing");
  // A spilled document keeps the instruction on stdout.
  const spilled = await write(createRuntime(), ["--out", path.join(tempDir("ai4snow-outcome-"), "full.json")]);
  assert.equal(spilled.exit, 1);
  assert.deepEqual(
    [spilled.json.truncated, spilled.json.writesMayHaveCommitted, spilled.json.rollbackContext, spilled.json.next],
    [true, true, CONTEXT, json.next],
  );
  // Not recorded for rollback: the header's link is not this run's, and the printed one never was.
  const unrecorded = await write(createRuntime(), ["--no-rollback"]);
  assert.deepEqual([unrecorded.exit, unrecorded.json.writesMayHaveCommitted, unrecorded.json.rollbackContext], [1, true, undefined]);
  assert.equal(
    unrecorded.json.next,
    "Do not re-run this script: its writes before the failure may have committed. Check their effects with a read-only script " +
      "(no rollback context was recorded); then fix the script and run it only on the remaining rows.",
  );
  assert.deepEqual(printedIds(unrecorded.json), []);
  // Recorded, but the header links nothing: the printed links stay printed text.
  const unlinked = await write(createRuntime(), [], { rollback: false, history: false });
  assert.deepEqual([unlinked.exit, unlinked.json.rollbackContext, unlinked.json.historyId], [1, undefined, undefined]);
  assert.match(unlinked.json.next, /\(the page named no rollback context for this run\); then fix the script/);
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
    return runCli(["run", "-", "-i", "dev", "--no-history", ...extra], { env, stdin: script, fetchImpl });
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
  assert.equal(
    write.json.next,
    "Do not re-run this script: it may have run, partly or wholly, and its writes may have committed. Check their effects with a read-only script, " +
      `or ask the user to roll the run back (rollbackContext ${CONTEXT}); then run it only on the remaining rows.`,
  );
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

test("every exit 4 in write mode says not to re-run; writesMayHaveCommitted stays exit 1's (B-232)", async () => {
  const timeout = () => {
    throw new TypeError("fetch failed", { cause: { code: "UND_ERR_HEADERS_TIMEOUT" } });
  };
  const timedOut = await run(scriptsBackground(timeout, CANCEL_ANSWER), WRITE);
  assert.deepEqual([timedOut.exit, timedOut.json.failure, timedOut.json.writesMayHaveCommitted], [4, "timeout", undefined]);
  assert.equal(
    timedOut.json.next,
    "Do not re-run this script: it may have run, partly or wholly, and its writes may have committed. Check their effects with a read-only script " +
      "(no rollback context came back for this run); then run it only on the remaining rows.",
  );
  const unrecorded = await run(scriptsBackground(timeout, CANCEL_ANSWER), [...WRITE, "--no-rollback"]);
  assert.match(unrecorded.json.next, /\(no rollback context was recorded\); then run it only on the remaining rows\.$/);
});

test("a compile error in the platform's other wording, with no marker of the wrapper, is unknown: exit 4 (B-232, B-279)", async () => {
  const line = "Javascript compiler exception: missing ; before statement (null.null.script; line 1) in:";
  const { exit, json } = await run(scriptsBackground(scriptOutput(() => [platformLine(line), platformLine("return 1;")])));
  assert.equal(exit, 4);
  assert.deepEqual([json.failure, json.ran, json.platformError, json.error], ["unknown", "unknown", line, undefined]);
});
