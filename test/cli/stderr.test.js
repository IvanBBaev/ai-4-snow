// B-106: console encoding (--ascii, UTF-8 without a BOM) and the agent-facing stderr
// (prefixed plain lines, progress on a TTY only, --quiet, no ANSI codes). B-023: the early line
// once a run's POST or the sign-in of probe or doctor --online is handed over, and discover's
// progress advice.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { createRuntime, scriptsPageAnswer } from "../../eval/fake-glide/index.mjs";
import { main } from "../../build/cli.js";
import { DATASETS } from "../../build/knowledge/extract.js";
import { writeKnowledge } from "../../build/knowledge/store.js";
import { indexNotice, sqliteStatus } from "../../build/knowledge/index-db.js";
import { HISTORY_PROPERTY, ROLLBACK_PROPERTY } from "../../build/rollback-handles.js";
import { dataDir, FIXED_NOW, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptError, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { assertSchema } from "../support/schema.mjs";
import { keysetPage, pageRequest, plausible } from "../support/knowledge.mjs";
import { tempDir } from "../support/tmp.mjs";

const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "build", "bin.js");
const ESC = "\u001b";
const UNICODE = { name: "Иван Петров", mark: "✓ naïve", emoji: "😀", del: "a\u007fb", nbsp: "a\u00a0b", quote: 'say "hi"\n' };

const KNOWLEDGE = plausible({
  info: { instanceName: "dev1", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "", discoveredBy: "admin" },
  warnings: [],
  datasets: {
    tables: [["t1", "incident", `Inci${ESC}[31mdent${ESC}[0m`, "", "global", "0"]],
    fields: [["incident", "number", "Number", "string", "", "40", "0", "0", "1", "1", "global"]],
  },
});

function devEnv(extra = {}) {
  const env = testEnv(extra);
  writeInstance(env, "dev");
  return env;
}

/** A fake instance that pages through KNOWLEDGE for discover. */
function discoverable() {
  return fakeFetch(
    scriptsBackground((call) => {
      const script = call.body.get("script");
      if (script.includes("glide.sys.default.tz")) return scriptResult(KNOWLEDGE.info)(call);
      const spec = DATASETS.find((d) => d.table === pageRequest(script).table);
      return scriptResult(keysetPage(KNOWLEDGE.datasets[spec.file] ?? [], script))(call);
    }),
  );
}

/** Every stderr line (progress segments included) is prefixed plain text, never JSON. */
function assertAgentStderr(stderr) {
  assert.ok(!stderr.includes(ESC), `no ANSI codes on stderr: ${JSON.stringify(stderr)}`);
  for (const line of stderr.split(/[\r\n]/).filter((l) => l.trim())) {
    assert.ok(line.startsWith("ai-4-snow: "), `prefixed: ${JSON.stringify(line)}`);
    assert.doesNotMatch(line.slice("ai-4-snow: ".length).trim(), /^[[{]/, `no JSON on stderr: ${line}`);
  }
}

const isAscii = (text) => [...text].every((char) => char.charCodeAt(0) < 0x7f);

test("--ascii prints pure ASCII that parses to the same document", async () => {
  const run = (flags) =>
    runCli(["run", "-i", "dev", "--no-history", ...flags], {
      env: devEnv(),
      stdin: "return 1;",
      fetchImpl: fakeFetch(scriptsBackground(scriptResult(UNICODE))).fetchImpl,
    });
  const plain = await run([]);
  assert.equal(plain.exit, 0, plain.stderr);
  assert.deepEqual(plain.json.result, UNICODE);
  assert.ok(!isAscii(plain.stdout), "UTF-8 by default");
  for (const flags of [["--ascii"], ["--ascii", "--pretty"]]) {
    const ascii = await run(flags);
    assert.equal(ascii.exit, 0, ascii.stderr);
    assert.ok(isAscii(ascii.stdout), ascii.stdout);
    assert.deepEqual({ ...ascii.json, durationMs: 0 }, { ...plain.json, durationMs: 0 });
  }
  assert.match((await run(["--ascii"])).stdout, /\\u0418\\u0432\\u0430\\u043d .*\\ud83d\\ude00.*a\\u007fb/);
});

test("--ascii also covers error envelopes, as a global flag too", async () => {
  for (const argv of [
    ["run", "-i", "dév", "--ascii"],
    ["--ascii", "nöpe"],
    ["nöpe", "--ascii"],
  ]) {
    const { exit, stdout, json } = await runCli(argv, { env: devEnv() });
    assert.equal(exit, 64);
    assert.ok(isAscii(stdout), stdout);
    assert.match(json.message, /dév|nöpe/);
  }
});

test("the bin writes UTF-8 without a BOM, pure ASCII with --ascii, and one prefixed stderr line", () => {
  const env = { PATH: process.env.PATH, ...testEnv() };
  const utf8 = spawnSync(process.execPath, [bin, "nöpe"], { env });
  assert.equal(utf8.status, 64);
  assert.notDeepEqual([...utf8.stdout.subarray(0, 3)], [0xef, 0xbb, 0xbf], "no BOM");
  assert.equal(utf8.stdout[0], "{".charCodeAt(0));
  assert.match(JSON.parse(utf8.stdout.toString("utf8")).message, /nöpe/);
  assert.match(utf8.stderr.toString("utf8"), /^ai-4-snow: [^\n]*\n$/);
  const ascii = spawnSync(process.execPath, [bin, "nöpe", "--ascii"], { env });
  assert.ok([...ascii.stdout].every((byte) => byte < 0x80));
  assert.deepEqual(JSON.parse(ascii.stdout.toString("ascii")), JSON.parse(utf8.stdout.toString("utf8")));
});

test("discover: no progress on a captured stderr; on a TTY one overwritten line, unless --quiet", async () => {
  const piped = await runCli(["discover", "-i", "dev"], { env: devEnv(), fetchImpl: discoverable().fetchImpl });
  assert.equal(piped.exit, 0, piped.stderr);
  // Besides progress, only the index.db notice where node:sqlite is missing (B-602).
  const notice = sqliteStatus().sqlite ? "" : `ai-4-snow: warning: ${indexNotice(sqliteStatus().reason)}\n`;
  const progress = (stderr) => stderr.replace(notice, "");
  assert.equal(piped.stderr, notice, "non-TTY stderr holds no progress lines");

  const tty = await runCli(["discover", "-i", "dev"], { env: devEnv(), fetchImpl: discoverable().fetchImpl, stderrIsTTY: true });
  assert.equal(tty.exit, 0, tty.stderr);
  assert.match(progress(tty.stderr), /^\rai-4-snow: building knowledge for "dev"…/);
  assert.match(progress(tty.stderr), /\rai-4-snow: tables: \d+/);
  assert.equal(progress(tty.stderr).split("\n").length, 2, "one line, ended once");
  assert.ok(progress(tty.stderr).endsWith("\n"));
  assertAgentStderr(tty.stderr);

  const quiet = await runCli(["discover", "-i", "dev", "--quiet"], { env: devEnv(), fetchImpl: discoverable().fetchImpl, stderrIsTTY: true });
  assert.equal(quiet.exit, 0, quiet.stderr);
  assert.equal(quiet.stderr, notice);
  assert.deepEqual(quiet.json.counts, tty.json.counts);
});

test("a failure after TTY progress ends the progress line before its own line", async () => {
  const instance = discoverable();
  let posts = 0;
  const fetchImpl = async (url, init = {}) => {
    if (init.method === "POST" && String(url).includes("sys.scripts.do") && ++posts > 3) {
      throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) });
    }
    return instance.fetchImpl(url, init);
  };
  const { exit, stderr } = await runCli(["discover", "-i", "dev"], { env: devEnv(), fetchImpl, stderrIsTTY: true });
  assert.notEqual(exit, 0);
  assert.match(stderr, /^\r[^\n]*\n(ai-4-snow: [^\r\n]+\n)+$/, JSON.stringify(stderr));
  assertAgentStderr(stderr);
});

test("with NO_COLOR=1 no output carries ANSI codes, even when the instance sends them", async () => {
  const env = devEnv({ NO_COLOR: "1" });
  writeKnowledge("dev", "dev1.service-now.com", KNOWLEDGE, 1, dataDir(env));
  const script = path.join(tempDir("ai4snow-stderr-"), "q.js");
  writeFileSync(script, "return 1;");
  const answers = scriptsBackground(scriptError({ message: `${ESC}[31mbad${ESC}[0m\nsecond line`, line: 2 }));
  const runs = [
    await runCli(["run", script, "-i", "dev", "--no-history"], { env, fetchImpl: fakeFetch(answers).fetchImpl }),
    await runCli(["run", script, "-i", "dev", "--no-history"], { env, fetchImpl: fakeFetch(answers).fetchImpl, stderrIsTTY: true }),
    await runCli(["run", script, "-i", "dev", "--no-history"], { env, fetchImpl: fakeFetch(scriptsBackground(scriptResult(`${ESC}[2J`))).fetchImpl }),
    await runCli(["kb", "table", "incident", "-i", "dev"], { env }),
    await runCli(["discover", "-i", "dev"], { env, fetchImpl: discoverable().fetchImpl, stderrIsTTY: true }),
    await runCli(["--help"], { env }),
    await runCli([`n${ESC}[31mope\r\nsecond line`], { env }),
  ];
  assert.equal(runs[0].exit, 1);
  // B-023: the early line once its POST is sent, then the one failure line.
  assert.equal(runs[0].stderr.split("\n").length, 3, "the early line and one failure line");
  assert.match(runs[0].stderr, /^ai-4-snow: run \S+ sent at 03:04:05Z; waiting up to 110 s\. [^\n]*\nai-4-snow: script:/);
  assert.match(runs[3].stdout, /# incident — Inci\\u001b\[31mdent\\u001b\[0m\n/, "made visible on the card (B-214)");
  assert.match(runs[6].stderr, /^ai-4-snow: unknown command "nope second line" \(ai-4-snow --help\)\n$/);
  for (const { stdout, stderr } of runs) {
    assert.ok(!stdout.includes(ESC), `no ANSI codes on stdout: ${stdout}`);
    assertAgentStderr(stderr);
  }
});

// --- B-023: the early line ---

const ADVICE = "If your tool returns before this ends, do not start it again: keep reading this command's output.";
/** The early line at the test clock's 03:04:05Z. */
const early = (command, id, seconds) => `ai-4-snow: ${command} ${id} sent at 03:04:05Z; waiting up to ${seconds} s. ${ADVICE}\n`;
const EARLY = /sent at \d\d:\d\d:\d\dZ; waiting up to \d+ s\./;
const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const WRITE =
  "var gr = new GlideRecord('incident');\nif (gr.get('number', 'INC0000001')) {\n  gr.setValue('short_description', 'X');\n  gr.update();\n}\nreturn 1;";
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** An answer that holds its request open: `reached` resolves with the call once it is at fetch, `release(answer)` answers it. */
function heldAnswer() {
  let arrive;
  let answer;
  const reached = new Promise((resolve) => (arrive = resolve));
  const handler = (call) =>
    new Promise((resolve, reject) => {
      answer = (build) => resolve(typeof build === "function" ? build(call) : build);
      call.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      arrive(call);
    });
  return { handler, reached, release: (build) => answer(build) };
}

/** The history id in the trailer of a posted script. */
const trailerId = (call, command) => call.body.get("script").match(new RegExp(`// ai-4-snow \\S+ ${command} (${ID})`))?.[1];

/** main() with stdout and stderr readable while the command runs (runCli shows them only at its end). */
function started(argv, { env, fetchImpl }) {
  const out = [];
  const err = [];
  const io = {
    stdout: { write: (chunk) => (out.push(chunk), true) },
    stderr: { write: (chunk) => (err.push(chunk), true) },
    stdin: Readable.from([]),
    stdinIsTTY: false,
    stdoutIsTTY: false,
    stderrIsTTY: false,
  };
  const exit = main(argv, io, { fetchImpl, now: () => FIXED_NOW, env, platform: process.platform });
  return { exit, stdout: () => out.join(""), stderr: () => err.join("") };
}

function scriptFile(text = "return 1;") {
  const file = path.join(tempDir("ai4snow-early-"), "q.js");
  writeFileSync(file, text);
  return file;
}

test("run prints the early line once its POST is handed over, before the answer, with and without --quiet; stdout stays one JSON document (B-023, AC 1)", async () => {
  for (const [label, flags, seconds] of [
    ["plain", [], 110],
    ["--quiet", ["--quiet"], 110],
    ["--timeout 30 --quiet", ["--timeout", "30", "--quiet"], 30],
  ]) {
    const post = heldAnswer();
    const run = started(["run", scriptFile(), "-i", "dev", ...flags], { env: devEnv(), fetchImpl: fakeFetch(scriptsBackground(post.handler)).fetchImpl });
    const id = trailerId(await post.reached, "run");
    await settle();
    assert.equal(run.stderr(), early("run", id, seconds), `${label}: the line, while the POST waits for its answer`);
    assert.equal(run.stdout(), "", `${label}: nothing on stdout before the answer`);
    post.release(scriptResult(1));
    const exit = await run.exit;
    assert.equal(exit, 0, run.stderr());
    assert.equal(run.stderr(), early("run", id, seconds), `${label}: once, and nothing else`);
    assert.equal(run.stdout().split("\n").length, 2, `${label}: one JSON line`);
    const doc = JSON.parse(run.stdout());
    assertSchema(doc, exit);
    assert.deepEqual([doc.ok, doc.result], [true, 1]);
  }
});

test("the early line comes once for every run whose POST went out, and never for a run that sent none (B-023)", async () => {
  const reset = () => {
    throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
  };
  const NO_MARKER = { body: "Script completed in scope global: script<PRE></PRE>" };
  const posted = [
    ["a CSRF rejection", [], scriptsBackground({ body: "not authorized" }), 2],
    ["a script error", [], scriptsBackground(scriptError({ message: "bad", line: 1 })), 1],
    ["a connection reset after the POST", [], scriptsBackground(reset, { "GET cancel_my_transaction.do": { body: "" } }), 4],
  ];
  for (const [label, flags, answers, exit] of posted) {
    const out = await runCli(["run", scriptFile(), "-i", "dev", ...flags], { env: devEnv(), fetchImpl: fakeFetch(answers).fetchImpl });
    assert.equal(out.exit, exit, `${label}: ${out.stderr}`);
    assert.equal(out.stderr.split("\n").filter((line) => EARLY.test(line)).length, 1, `${label}: once`);
    assert.match(out.stderr, new RegExp(`^ai-4-snow: run ${ID} sent at 03:04:05Z; waiting up to 110 s\\. `), label);
  }
  const LOGIN_PAGE = { body: '<form action="login.do"><input name="user_password"></form>' };
  const none = [
    ["a dry run", ["--dry-run"], {}, 0],
    ["a blocked script", [], {}, 3, WRITE],
    ["a refused sign-in", [], { "POST login.do": LOGIN_PAGE, "GET sys.scripts.do": LOGIN_PAGE, "GET logout.do": { body: "" } }, 2],
    ["a transport error before the POST", [], { "POST login.do": reset }, 2],
  ];
  for (const [label, flags, answers, exit, text] of none) {
    const instance = fakeFetch(answers);
    const out = await runCli(["run", scriptFile(text), "-i", "dev", ...flags], { env: devEnv(), fetchImpl: instance.fetchImpl });
    assert.equal(out.exit, exit, `${label}: ${out.stderr}`);
    assert.ok(!instance.calls.some((call) => call.key === "POST sys.scripts.do"), `${label}: no POST`);
    assert.doesNotMatch(out.stderr, EARLY, label);
  }
  // Refused before the sign-in: the same script in flight (busy), and a write of it whose outcome is unknown (unresolved).
  const env = devEnv();
  const file = scriptFile(WRITE);
  const write = ["run", file, "-i", "dev", "--write", "--reason", "fix"];
  // B-931: the write goes as the user approved its dry run.
  const unknown = await runCli(write, { env, fetchImpl: fakeFetch(scriptsBackground(NO_MARKER)).fetchImpl, approve: true });
  assert.equal(unknown.exit, 4, unknown.stderr);
  assert.match(unknown.stderr, EARLY);
  const refusedFetch = fakeFetch({});
  const refused = await runCli(write, { env, fetchImpl: refusedFetch.fetchImpl, approve: true });
  assert.deepEqual([refused.exit, refused.json.failure, refusedFetch.calls], [3, "unresolved", []]);
  assert.doesNotMatch(refused.stderr, EARLY, "unresolved");
  const post = heldAnswer();
  const read = scriptFile();
  const holder = runCli(["run", read, "-i", "dev"], { env, fetchImpl: fakeFetch(scriptsBackground(post.handler)).fetchImpl });
  await post.reached;
  const busyFetch = fakeFetch({});
  const busy = await runCli(["run", read, "-i", "dev"], { env, fetchImpl: busyFetch.fetchImpl });
  assert.deepEqual([busy.exit, busy.json.failure, busyFetch.calls], [2, "busy", []]);
  assert.doesNotMatch(busy.stderr, EARLY, "busy");
  post.release(scriptResult(1));
  assert.equal((await holder).exit, 0);
});

test("a write that comes back with a history id prints the early line once, though B-028's follow-up is a second POST of its session (B-023, B-028)", async () => {
  const runtime = createRuntime();
  runtime.setProperty(ROLLBACK_PROPERTY, "14");
  runtime.setProperty(HISTORY_PROPERTY, "30");
  const insert = "var gr = new GlideRecord('x_test_order');\ngr.initialize();\ngr.setValue('item', 'Mouse');\ngr.insert();\nreturn 1;";
  const instance = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime)));
  const out = await runCli(["run", scriptFile(insert), "-i", "dev", "--write", "--reason", "add the order"], {
    env: devEnv(),
    fetchImpl: instance.fetchImpl,
    approve: true,
  });
  assert.equal(out.exit, 0, out.stderr);
  assert.equal(out.json.reversible, "run", "the follow-up read the run's history row");
  assert.equal(instance.calls.filter((call) => call.key === "POST sys.scripts.do").length, 2, "the run's POST and its follow-up");
  assert.equal(out.stderr.split("\n").filter((line) => EARLY.test(line)).length, 1, "one early line");
  assert.match(out.stderr, new RegExp(`^ai-4-snow: run ${ID} sent at 03:04:05Z; waiting up to 110 s\\. `));
});

test("a plain probe and doctor --online print the early line once their sign-in is handed over; probe --capabilities once its script's POST is (B-023, Am1)", async () => {
  const login = heldAnswer();
  const plain = started(["probe", "-i", "dev"], {
    env: devEnv(),
    fetchImpl: fakeFetch(scriptsBackground(undefined, { "POST login.do": login.handler })).fetchImpl,
  });
  await login.reached;
  await settle();
  const line = new RegExp(`^ai-4-snow: probe ${ID} sent at 03:04:05Z; waiting up to 60 s\\. ${ADVICE.replace(/[.:]/g, "\\$&")}\n$`);
  assert.match(plain.stderr(), line, "before the sign-in's answer");
  login.release({ status: 302, body: "", headers: { "set-cookie": "JSESSIONID=abc; Path=/; HttpOnly", location: "welcome.do" } });
  assert.equal(await plain.exit, 0, plain.stderr());
  assert.match(plain.stderr(), line, "once");

  // A posted script (--capabilities) gets the line from its POST, as run's does (Am1): none at the sign-in.
  const capsSignIn = heldAnswer();
  const capsPost = heldAnswer();
  const capabilities = started(["probe", "-i", "dev", "--capabilities"], {
    env: devEnv(),
    fetchImpl: fakeFetch(scriptsBackground(capsPost.handler, { "POST login.do": capsSignIn.handler })).fetchImpl,
  });
  await capsSignIn.reached;
  await settle();
  assert.equal(capabilities.stderr(), "", "nothing at the sign-in");
  capsSignIn.release({ status: 302, body: "", headers: { "set-cookie": "JSESSIONID=abc; Path=/; HttpOnly", location: "welcome.do" } });
  const id = trailerId(await capsPost.reached, "probe");
  await settle();
  assert.equal(capabilities.stderr(), early("probe", id, 60), "the line, with the probe's history id, while its script waits for the answer");
  capsPost.release(scriptResult("1"));
  assert.equal(await capabilities.exit, 0, capabilities.stderr());
  assert.equal(capabilities.stderr(), early("probe", id, 60), "once");

  // Am1 (the planner's triage, approved): doctor --online's sign-in gets the line too, with doctor's own id, and only online.
  const signIn = heldAnswer();
  const doctor = started(["doctor", "-i", "dev", "--online"], {
    env: devEnv(),
    fetchImpl: fakeFetch(scriptsBackground(undefined, { "POST login.do": signIn.handler })).fetchImpl,
  });
  await signIn.reached;
  await settle();
  const doctorLine = new RegExp(`^ai-4-snow: doctor ${ID} sent at 03:04:05Z; waiting up to 60 s\\. ${ADVICE.replace(/[.:]/g, "\\$&")}\n$`);
  assert.match(doctor.stderr(), doctorLine, "before the sign-in's answer");
  signIn.release({ status: 302, body: "", headers: { "set-cookie": "JSESSIONID=abc; Path=/; HttpOnly", location: "welcome.do" } });
  await doctor.exit;
  assert.ok(JSON.parse(doctor.stdout()).online, doctor.stdout());
  assert.equal(
    doctor
      .stderr()
      .split("\n")
      .filter((text) => EARLY.test(text)).length,
    1,
    "once",
  );
  assert.match(doctor.stderr(), new RegExp(`^ai-4-snow: doctor ${ID} sent at `), "first");
  const offline = await runCli(["doctor", "-i", "dev"], { env: devEnv(), fetchImpl: fakeFetch({}).fetchImpl });
  assert.doesNotMatch(offline.stderr, EARLY, "doctor without --online signs in nowhere");
});

test("discover's progress line gives the early line's advice once, on a terminal only (B-023)", async () => {
  const tty = await runCli(["discover", "-i", "dev"], { env: devEnv(), fetchImpl: discoverable().fetchImpl, stderrIsTTY: true });
  assert.equal(tty.exit, 0, tty.stderr);
  assert.equal(tty.stderr.split(ADVICE).length, 2, "the advice once");
  assert.match(tty.stderr, new RegExp(`\\rai-4-snow: discover ${ID} sent at 03:04:05Z; waiting up to 1800 s\\. If your tool returns`));
  assertAgentStderr(tty.stderr);
  for (const [label, options, argv] of [
    ["a captured stderr", {}, []],
    ["--quiet", { stderrIsTTY: true }, ["--quiet"]],
  ]) {
    const out = await runCli(["discover", "-i", "dev", ...argv], { env: devEnv(), fetchImpl: discoverable().fetchImpl, ...options });
    assert.equal(out.exit, 0, out.stderr);
    assert.ok(!out.stderr.includes(ADVICE), label);
  }
});

test("stderr shows a hidden character escaped, also one that a trim takes for white space (FIX-072)", async () => {
  const { stderr, exit } = await runCli(["run", "a\u202eb.js\ufeff", "-i", "dev"], { env: devEnv() });
  assert.notEqual(exit, 0);
  assert.ok(stderr.includes("a\\u202eb.js\\ufeff"), stderr);
  assert.doesNotMatch(stderr, /[\u202e\ufeff]/);
  assertAgentStderr(stderr);
});
