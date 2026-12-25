import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import ts from "typescript";
import { ES_PROBE_SCRIPT } from "../../build/analyzer/target.js";
import { appendHistory, historyFile, readHistory } from "../../build/history.js";
import { DATASETS, extract, INSTANCE_SCRIPT, pageScript } from "../../build/knowledge/extract.js";
import { attributionTrailer, findTrailer, newNonce, nonceTag, sanitiseReason, withTrailer } from "../../build/protocol.js";
import { POSTED_NONCE } from "../../build/input-hash.js";
import { probe, runScript, withExecutor } from "../../build/runner.js";
import { hiddenCharacters } from "../../build/untrusted.js";
import { createRuntime, scriptsPageAnswer } from "../../eval/fake-glide/index.mjs";
import { dataDir, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { journalHmac } from "../support/journal.mjs";
import { keysetPage, pageRequest, plausible } from "../support/knowledge.mjs";
import { tempDir } from "../support/tmp.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const { version } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const VERSION = /^ai-4-snow\/\d+\.\d+\.\d+\S* \(node\/\d+\.\d+\.\d+; [a-z0-9]+\)$/;

function setup(options = {}) {
  const env = testEnv();
  writeInstance(env, "dev", options);
  const script = path.join(tempDir("ai4snow-attr-"), "q.js");
  writeFileSync(script, "var n = 1;\nreturn n;");
  return { env, script };
}

/** The scripts POSTed to Scripts - Background, in order. */
const postedScripts = (instance) => instance.calls.filter((c) => c.key === "POST sys.scripts.do").map((c) => c.body.get("script"));

/** The page carries `body` as a string of the run's literal (B-279) and `trailer` as a comment line of its own after the call. */
const carries = (posted, body, trailer) => posted.includes(JSON.stringify(body).slice(1, -1)) && posted.includes(`\n${trailer}\n`);

test("the posted script ends with the attribution trailer and keeps line 1", async () => {
  const { env, script } = setup();
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit } = await runCli(["run", script, "-i", "dev", "--reason", "count for INC1\n*/ evil", "--ticket", "CHG0001"], {
    env,
    fetchImpl: instance.fetchImpl,
  });
  assert.equal(exit, 0);
  const posted = instance.calls.find((c) => c.key === "POST sys.scripts.do").body.get("script");
  const lines = posted.split("\n");
  assert.ok(posted.includes('"body":"var n = 1;\\n'), "the script travels whole, so its line 1 is line 1 of its text");
  const [{ started }] = readHistory("dev", dataDir(env));
  const trailer = lines.find((line) => line.startsWith("// ai-4-snow "));
  // B-020: the posted script's last line, right before the wrapper's suffix, tagged with the nonce the started line keeps the tag of.
  assert.equal(trailer, `// ai-4-snow ${version} run ${started.id} reason: count for INC1 * / evil ticket: CHG0001 n=${started.nonceTag}`);
  assert.deepEqual([lines.length, lines.indexOf(trailer)], [3, 1]);
  assert.equal(started.nonceTag, nonceTag(/"nonce":"([0-9a-f]{32})"/.exec(posted)[1]));
  assert.equal(started.reason, "count for INC1 * / evil");
  assert.equal(started.ticket, "CHG0001");
  for (const call of instance.calls) assert.match(call.userAgent, VERSION, call.key);
});

test("--raw gets the trailer as its only addition", async () => {
  const { env, script } = setup();
  const instance = fakeFetch(
    scriptsBackground({ body: "<HTML><BODY>[0:00:00.001] Script completed in scope global: script<HR/><PRE>*** Script: 1<BR/></PRE><HR/></BODY></HTML>" }),
  );
  writeFileSync(script, "var n = 1;\ngs.print(n);");
  await runCli(["run", script, "-i", "dev", "--raw"], { env, fetchImpl: instance.fetchImpl });
  const posted = instance.calls.find((c) => c.key === "POST sys.scripts.do").body.get("script");
  assert.match(posted, /^var n = 1;\ngs\.print\(n\);\n\/\/ ai-4-snow \S+ run \S+$/);
  // B-020: no wrapper, no nonce: B-257's trailer, and no tag in the started line.
  assert.equal(readHistory("dev", dataDir(env))[0].started.nonceTag, undefined);
});

test("the trailer is one line without a comment terminator, user name or host", () => {
  assert.equal(sanitiseReason("a\r\nb\u2028c */ d\u0007"), "a b c * / d");
  assert.equal(sanitiseReason("x".repeat(500)).length, 120);
  // B-227: NFKC first, then no invisible format character; a full-width "*/" is escaped as well.
  assert.equal(sanitiseReason("C\u200bH\u00adG\ufeff1\u2060\u202e2"), "CHG12");
  assert.equal(sanitiseReason("ＣＨＧ１ ＊／ x"), "CHG1 * / x");
  const run = { version: "1.2.3", command: "run", id: "r1" };
  // B-020: a run's trailer reserves its tag, n=, which the wrapper fills.
  assert.equal(attributionTrailer({ ...run, reason: "why\n*/ now" }), "// ai-4-snow 1.2.3 run r1 reason: why * / now n=");
  assert.equal(attributionTrailer(run), "// ai-4-snow 1.2.3 run r1 n=");
  // B-257: every part is flattened the same way, so none can end the comment and turn the rest into code.
  assert.equal(attributionTrailer({ ...run, command: "discover", ticket: "CHG1" }, "fie\nlds", "p2"), "// ai-4-snow 1.2.3 discover r1 fie lds p2 ticket: CHG1");
});

const KNOWLEDGE = plausible({
  info: { instanceName: "dev1", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "" },
  warnings: [],
  datasets: {
    tables: [["t1", "incident", "Incident", "", "global", "0"]],
    fields: [["incident", "number", "Number", "string", "", "40", "0", "0", "1", "1", "global"]],
  },
});

/** A fake instance that answers the instance info and pages through KNOWLEDGE. */
function pagingInstance() {
  return fakeFetch(
    scriptsBackground((call) => {
      const script = call.body.get("script");
      if (script.includes("glide.sys.default.tz")) return scriptResult(KNOWLEDGE.info)(call);
      const { file } = DATASETS.find((d) => d.table === pageRequest(script).table);
      return scriptResult(keysetPage(KNOWLEDGE.datasets[file] ?? [], script))(call);
    }),
  );
}

test("every script a discover posts carries the trailer: its history id and what it reads; the info script also the reason and ticket (B-257, B-276)", async () => {
  for (const [flags, why] of [
    [[], ""],
    [["--reason", "map the\nincident */ model", "--ticket", "CHG0002"], " reason: map the incident * / model ticket: CHG0002"],
  ]) {
    const { env } = setup();
    const instance = pagingInstance();
    const { exit } = await runCli(["discover", "-i", "dev", ...flags], { env, fetchImpl: instance.fetchImpl });
    assert.equal(exit, 0);
    const [{ started }] = readHistory("dev", dataDir(env));
    const expected = [
      [INSTANCE_SCRIPT, `// ai-4-snow ${version} discover ${started.id} info${why}`],
      ...DATASETS.map((spec) => [pageScript(spec, ""), `// ai-4-snow ${version} discover ${started.id} ${spec.file} p1`]),
    ];
    const posted = postedScripts(instance);
    assert.equal(posted.length, expected.length);
    expected.forEach(([body, trailer], i) => assert.ok(carries(posted[i], body, trailer), trailer));
  }
});

test("probe --capabilities posts its compile test with the trailer (B-257)", async () => {
  const { env } = setup();
  const instance = fakeFetch(scriptsBackground(scriptResult("1")));
  const { exit } = await runCli(["probe", "-i", "dev", "--capabilities", "--reason", "can global take ES2021?"], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 0);
  const [{ started }] = readHistory("dev", dataDir(env));
  const [posted] = postedScripts(instance);
  // B-020: tagged with the nonce whose tag the probe's started line keeps.
  assert.match(started.nonceTag, /^[0-9a-f]{16}$/);
  assert.ok(carries(posted, ES_PROBE_SCRIPT, `// ai-4-snow ${version} probe ${started.id} capabilities reason: can global take ES2021? n=${started.nonceTag}`));
});

/**
 * Every call in src/ that posts a script, found with the type checker: calls of
 * ScriptExecutor.exec and postScript (runner.ts) with the type of their options, and every
 * POST of the Scripts - Background page with the function it sits in.
 */
function scriptPostSites() {
  const host = { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d) => assert.fail(ts.flattenDiagnosticMessageText(d.messageText, "\n")) };
  const config = ts.getParsedCommandLineOfConfigFile(path.join(root, "tsconfig.json"), {}, host);
  const program = ts.createProgram({ rootNames: config.fileNames, options: config.options });
  const checker = program.getTypeChecker();
  const src = path.join(root, "src") + path.sep;
  const calls = [];
  const posts = [];
  for (const file of program.getSourceFiles().filter((f) => path.resolve(f.fileName).startsWith(src))) {
    const at = (node) => `${path.relative(root, file.fileName).split(path.sep).join("/")}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
    const visit = (node) => {
      const name = ts.isCallExpression(node) && (ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText());
      if (name === "exec" || name === "postScript") {
        const declaration = checker.getResolvedSignature(node)?.getDeclaration();
        const executor =
          declaration &&
          ts.isMethodSignature(declaration) &&
          ts.isInterfaceDeclaration(declaration.parent) &&
          declaration.parent.name.text === "ScriptExecutor";
        const post = declaration && ts.isFunctionDeclaration(declaration) && declaration.name?.text === "postScript";
        if (executor || post) {
          const options = node.arguments[declaration.parameters.findIndex((p) => p.type?.getText() === "ExecOptions")];
          const trailer = options && checker.getPropertyOfType(checker.getTypeAtLocation(options), "trailer");
          const literal = options && ts.isObjectLiteralExpression(options) && options.properties.find((p) => p.name?.getText() === "trailer");
          calls.push({
            at: at(node),
            trailer: trailer && !(trailer.flags & ts.SymbolFlags.Optional) ? checker.typeToString(checker.getTypeOfSymbolAtLocation(trailer, options)) : "none",
            ...(literal && ts.isPropertyAssignment(literal) && ts.isStringLiteralLike(literal.initializer) ? { fixed: literal.initializer.text } : {}),
          });
        }
      }
      if (name === "send" && node.arguments[0]?.getText() === '"POST"' && /SCRIPTS_PAGE|sys\.scripts\.do/.test(node.arguments[1]?.getText() ?? "")) {
        let fn = node.parent;
        while (fn && !ts.isFunctionDeclaration(fn)) fn = fn.parent;
        posts.push(`${at(node)} in ${fn?.name?.text ?? "?"}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return { calls, posts };
}

// B-257: the CLI promises instance owners that every posted script ends with the trailer. Each
// call that posts must hand over a required string `trailer` (no optional or fixed one); the
// type makes the callers of a pass-through (runScript, the executor) pass it on in turn.
test("every call that posts a script passes an attribution trailer (static)", () => {
  const { calls, posts } = scriptPostSites();
  assert.deepEqual(
    posts.map((post) => post.replace(/:\d+ /, " ")),
    ["src/runner.ts in postScript"],
    "only postScript posts to Scripts - Background",
  );
  // The scan finds the known calls: the runner's (runScript, probe, the executor) and discover's (info, pages).
  const found = calls.map((c) => c.at);
  assert.ok(found.length >= 5 && ["src/runner.ts:", "src/knowledge/extract.ts:"].every((file) => found.some((at) => at.startsWith(file))), found.join(", "));
  const unattributed = calls.filter((c) => c.trailer !== "string" || c.fixed !== undefined);
  assert.deepEqual(
    unattributed,
    [],
    `pass { trailer: attributionTrailer(…) } at ${unattributed.map((c) => c.at).join(", ")}; ExecOptions.trailer stays a required string`,
  );
});

test("a protected confirmation without --reason exits 64 with zero requests", async () => {
  for (const argv of [["run", "SCRIPT"], ["discover"], ["probe"]]) {
    const { env, script } = setup({ protected: true });
    const instance = fakeFetch({});
    const { exit, json, stdout, stderr } = await runCli([...argv.map((a) => (a === "SCRIPT" ? script : a)), "-i", "dev", "--allow-protected"], {
      env,
      fetchImpl: instance.fetchImpl,
    });
    assert.equal(exit, 64, argv[0]);
    assert.match(json.message, /--reason/);
    assert.deepEqual(instance.calls, []);
    assert.ok(!`${stdout}${stderr}`.includes("allow-protected"));
  }
});

// FIX-066: a reason of invisible characters only is no reason, with --write and with the protected confirmation.
test("a --reason of invisible characters only exits 64 with zero requests, under --write and --allow-protected", async () => {
  const hidden = ["\u200b", "\u{e0000}", "\u{e0002}\u{e001f}", "\u{e0001}\u{e0020}\u{e007f}", " \u200b\u2060 "];
  for (const reason of hidden) {
    for (const [protectedInstance, flag] of [
      [true, "--allow-protected"],
      [false, "--write"],
    ]) {
      const { env, script } = setup({ protected: protectedInstance });
      if (flag === "--write") writeFileSync(script, "var gr = new GlideRecord('incident');\ngr.setValue('short_description', 'X');\ngr.update();\nreturn 1;");
      const instance = fakeFetch({});
      const { exit, json } = await runCli(["run", script, "-i", "dev", flag, "--reason", reason], { env, fetchImpl: instance.fetchImpl });
      assert.equal(exit, 64, `${flag} ${JSON.stringify(reason)}`);
      assert.match(json.message, /--reason/);
      assert.deepEqual(instance.calls, []);
    }
  }
});

// FIX-104: a reason counts only when, cleaned, it holds a letter or a digit.
test("a --reason of blank glyphs, marks or symbols only exits 64 with zero requests, under --write and --allow-protected", async () => {
  const blank = ["\u2800", "\u2800\u2800", "\u2800.", "!!! ---", "\u0301", "$%&", "\u2800 \u2800"];
  for (const reason of blank) {
    for (const [protectedInstance, flags] of [
      [true, ["--allow-protected", "--ticket", "CHG0000001"]],
      [false, ["--write"]],
    ]) {
      const { env, script } = setup({ protected: protectedInstance });
      if (!protectedInstance) writeFileSync(script, "var gr = new GlideRecord('incident');\ngr.setValue('short_description', 'X');\ngr.update();\nreturn 1;");
      const instance = fakeFetch(scriptsBackground(scriptResult(1)));
      const { exit, json } = await runCli(["run", script, "-i", "dev", ...flags, "--reason", reason], { env, fetchImpl: instance.fetchImpl });
      assert.equal(exit, 64, `${flags[0]} ${JSON.stringify(reason)}`);
      assert.match(json.message, /--reason/);
      assert.deepEqual(instance.calls, []);
    }
  }
});

// FIX-067 (review round 1): the hidden set's characters that are no format characters, the Hangul
// fillers, U+034F and the variation selectors, are no reason either, and never reach the trailer or the journal.
test("a --reason of Hangul fillers, U+034F or variation selectors only exits 64 with zero requests, under --write and --allow-protected", async () => {
  const hidden = ["\u3164", "\uFFA0", "\u115F\u1160", "\u034F", "\u180B\u180C\u180D\u180F", "\uFE00\uFE0F", "\u{E0100}\u{E01EF}", " \u3164\uFE0F\u034F "];
  for (const reason of hidden) {
    // The protected confirmation carries its ticket, so the reason is all that is missing.
    for (const [protectedInstance, flags] of [
      [true, ["--allow-protected", "--ticket", "CHG0000001"]],
      [false, ["--write"]],
    ]) {
      const { env, script } = setup({ protected: protectedInstance });
      if (!protectedInstance) writeFileSync(script, "var gr = new GlideRecord('incident');\ngr.setValue('short_description', 'X');\ngr.update();\nreturn 1;");
      const instance = fakeFetch(scriptsBackground(scriptResult(1)));
      const { exit, json } = await runCli(["run", script, "-i", "dev", ...flags, "--reason", reason], { env, fetchImpl: instance.fetchImpl });
      assert.equal(exit, 64, `${flags[0]} ${JSON.stringify(reason)}`);
      assert.match(json.message, /--reason/);
      assert.deepEqual(instance.calls, []);
    }
  }
});

test("a --write reason and a protected confirmation's reason reach the trailer and the journal without a character of the hidden set", async () => {
  const reason = "fix\u3164 the\uFE0F record\u034F of\u{E0100} INC1\u180B\uFFA0";
  const write =
    "var gr = new GlideRecord('incident');\nif (gr.get('number', 'INC0000001')) {\n  gr.setValue('short_description', 'X');\n  gr.update();\n}\nreturn 1;";
  for (const [protectedInstance, args, body] of [
    [false, ["--write"], write],
    [true, ["--allow-protected", "--ticket", "CHG0000001"], "var n = 1;\nreturn n;"],
  ]) {
    const { env, script } = setup({ protected: protectedInstance });
    writeFileSync(script, body);
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    // B-931: the write runs as the user approved its dry run.
    const { exit, stdout } = await runCli(["run", script, "-i", "dev", ...args, "--reason", reason], { env, fetchImpl: instance.fetchImpl, approve: true });
    assert.equal(exit, 0, stdout);
    const trailer = postedScripts(instance)[0]
      .split("\n")
      .find((line) => line.startsWith("// ai-4-snow "));
    const journal = readFileSync(historyFile("dev", dataDir(env)), "utf8");
    assert.match(trailer, / reason: fix the record of INC1 /, args[0]);
    assert.deepEqual(
      Array.from(hiddenCharacters(`${trailer}\n${journal}`), (h) => h.codePoint),
      [],
      args[0],
    );
    assert.equal(readHistory("dev", dataDir(env)).at(-1).started.reason, "fix the record of INC1", args[0]);
  }
});

// B-276: a discover posts the reason and the ticket once, in the info script's trailer.
test("a discover of 40 pages posts the reason and the ticket once; every page keeps its id", async () => {
  const spec = { ...DATASETS.find((d) => d.file === "tables"), pageSize: 1 };
  const rows = Array.from({ length: 40 }, (_, i) => [`t${i}`, `table_${i}`, `Table ${i}`, "", "global", "0"]);
  const posted = [];
  const executor = {
    async exec(script, options) {
      posted.push(withTrailer(script, options.trailer));
      return { ok: true, result: script === INSTANCE_SCRIPT ? KNOWLEDGE.info : keysetPage(rows, script) };
    },
  };
  const attribution = { version: "1.0.0", command: "discover", id: "d1", reason: "map the model", ticket: "CHG0003" };
  await extract(executor, undefined, [spec], attribution);
  assert.ok(posted.length >= 41);
  assert.equal(posted.filter((text) => text.includes("map the model")).length, 1);
  assert.equal(posted.filter((text) => text.includes("CHG0003")).length, 1);
  assert.match(posted[0], /\n\/\/ ai-4-snow 1\.0\.0 discover d1 info reason: map the model ticket: CHG0003$/);
  posted.slice(1).forEach((text, i) => assert.ok(text.endsWith(`\n// ai-4-snow 1.0.0 discover d1 tables p${i + 1}`), `page ${i + 1}`));
});

const SECRET = "hunter2-planted-4711";
const TOKEN = "AKIAIOSFODNN7EXAMPLE";

test("a planted secret in the script, reason, ticket or platform message reaches neither the journal nor the trailer (B-276)", async () => {
  const { env } = setup();
  const script = path.join(tempDir("ai4snow-attr-"), "s.js");
  writeFileSync(script, `var password = "${SECRET}";\nvar key = "${TOKEN}";\nreturn 1;`);
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit } = await runCli(["run", script, "-i", "dev", "--reason", `rotate password=${SECRET}`, "--ticket", TOKEN], {
    env,
    fetchImpl: instance.fetchImpl,
  });
  assert.equal(exit, 0);
  const journal = readFileSync(historyFile("dev", dataDir(env)), "utf8");
  const trailer = postedScripts(instance)[0]
    .split("\n")
    .find((line) => line.startsWith("// ai-4-snow "));
  for (const text of [journal, trailer]) {
    assert.ok(!text.includes(SECRET) && !text.includes(TOKEN));
  }
  // B-020: the free text holds no `key=` of its own, and the run's tag ends the line.
  assert.match(trailer, /reason: rotate password:\[REDACTED:secret\] ticket: \[REDACTED:secret\] n=[0-9a-f]{16}$/);
  const started = journal
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .find((entry) => entry.kind === "started");
  assert.equal(started.scriptMasked, true);
  assert.match(started.script, /var password = "\[REDACTED:secret\]";/);
  // B-239: an HMAC of the script as sent, secrets and all, never a plain hash of it.
  assert.equal(started.scriptHmac, journalHmac(env, started.host, readFileSync(script, "utf8")));
  assert.equal("scriptSha256" in started, false);
  assert.ok(!journal.includes(createHash("sha256").update(readFileSync(script, "utf8")).digest("hex")), "no plain hash of the script");
});

test("the journal masks the secrets of an outcome message, a blocked message and a suppression reason (B-276)", () => {
  const home = tempDir("ai4snow-attr-");
  const base = { v: 2, id: "r1", at: "2026-01-01T00:00:00.000Z" };
  appendHistory("dev", { ...base, kind: "finished", outcome: { ok: false, failure: "script", message: `bad password=${SECRET}` } }, home);
  appendHistory(
    "dev",
    {
      ...base,
      kind: "blocked",
      command: "run",
      instance: "dev",
      decision: "blocked",
      failure: "blocked",
      message: `refused token=${SECRET}`,
      flags: {},
      analysis: { engine: "e", decision: "blocked", findings: [], suppressions: [{ rule: "R", line: 1, reason: `ok ${TOKEN}` }] },
    },
    home,
  );
  const journal = readFileSync(historyFile("dev", home), "utf8");
  assert.ok(!journal.includes(SECRET) && !journal.includes(TOKEN));
  assert.equal(journal.split("[REDACTED:secret]").length - 1, 3);
});

// --- FIX-157: a bare secret in a person's free text ---------------------------------------------

// Planted values, each put together here so that no committed line looks like a credential: values of a secret's shape
// with no name next to them, a vendor token and a name with its value.
const BARE = ["Zq7Kw9VQGfbU", "2xLmP4nR8sT1"].join("");
const BARE_HEX = ["9f86d081884c7d659a2feaa0c55ad015", "a3bf4f1b2b0b822cd15d6c15b0f00a08"].join("");
const BARE_LOWER = ["kq8mz3vx0p2r", "t9w4y6b1n5c7"].join("");
const VENDOR = [["gh", "p_"].join(""), "Zq7Kw9VQGfbU2xLmP4nR", "8sT1aB3cD5eF6gH7"].join("");
const PAIR = ["hunt", "er2-pl4nted"].join("");
const PLANTED = [BARE, BARE_HEX, BARE_LOWER, VENDOR, PAIR];
/** Reasons and tickets that name no secret, so that only the shape of their values gives them away; and one of each other kind. */
const PERSON_TEXT = [
  [`deploy fix ${BARE}`, "CHG0001"],
  [`rotate ${VENDOR} after the outage`, `CHG0001,${BARE_HEX}`],
  [`retry with password=${PAIR} now`, `INC0001:${BARE_LOWER}`],
];

const trailerOf = (posted) => posted.split("\n").find((line) => line.startsWith("// ai-4-snow "));
const showing = (text) => PLANTED.filter((value) => text.includes(value));

test("FIX-157: a planted secret in --reason or --ticket shows neither in the trailer, nor in the journal, nor in history show", async () => {
  for (const [reason, ticket] of PERSON_TEXT) {
    const { env, script } = setup();
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    const { exit } = await runCli(["run", script, "-i", "dev", "--reason", reason, "--ticket", ticket], { env, fetchImpl: instance.fetchImpl });
    assert.equal(exit, 0);
    const trailer = trailerOf(postedScripts(instance)[0]);
    const journal = readFileSync(historyFile("dev", dataDir(env)), "utf8");
    const [{ started }] = readHistory("dev", dataDir(env));
    const shown = await runCli(["history", "show", started.id, "-i", "dev"], { env });
    assert.equal(shown.exit, 0);
    for (const [where, text] of [
      ["trailer", trailer],
      ["journal", journal],
      ["history show", shown.stdout],
    ])
      assert.deepEqual(showing(text), [], `${where}: ${reason} / ${ticket}`);
    // The trailer keeps the words around a value, and its own fields after the free text.
    assert.match(trailer, / reason: \S.* ticket: \S+ n=[0-9a-f]{16}$/);
  }
  const { env, script } = setup();
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  await runCli(["run", script, "-i", "dev", "--reason", `deploy fix ${BARE}`, "--ticket", `CHG0001,${BARE_HEX}`], { env, fetchImpl: instance.fetchImpl });
  assert.match(trailerOf(postedScripts(instance)[0]), / reason: deploy fix \[REDACTED:secret\] ticket: CHG0001,\[REDACTED:secret\] n=/);
  const [{ started }] = readHistory("dev", dataDir(env));
  assert.deepEqual([started.reason, started.ticket], ["deploy fix [REDACTED:secret]", "CHG0001,[REDACTED:secret]"]);
});

test("FIX-157: the trailer of every script a command posts, a dry run's wrapped form and a profile's ticket waiver hide a planted secret", async () => {
  const [reason, ticket] = [`map the model for ${BARE}`, `CHG0001,${BARE_HEX}`];
  // A discover's info script, probe --capabilities' compile test and run --dry-run --show-wrapped.
  for (const [argv, instance] of [
    [["discover", "-i", "dev", "--reason", reason, "--ticket", ticket], pagingInstance()],
    [["probe", "-i", "dev", "--capabilities", "--reason", reason, "--ticket", ticket], fakeFetch(scriptsBackground(scriptResult("1")))],
  ]) {
    const { env } = setup();
    const { exit } = await runCli(argv, { env, fetchImpl: instance.fetchImpl });
    assert.equal(exit, 0, argv[0]);
    const trailers = postedScripts(instance).map(trailerOf);
    assert.ok(
      trailers.some((trailer) => trailer.includes(" reason: ")),
      argv[0],
    );
    assert.deepEqual(showing(`${trailers.join("\n")}\n${readFileSync(historyFile("dev", dataDir(env)), "utf8")}`), [], argv[0]);
  }
  const { env, script } = setup();
  const dry = await runCli(["run", script, "-i", "dev", "--dry-run", "--show-wrapped", "--max-stdout", "1048576", "--reason", reason, "--ticket", ticket], {
    env,
  });
  assert.equal(dry.exit, 0);
  assert.match(trailerOf(dry.json.wrapped), / reason: map the model for \[REDACTED:secret\] ticket: CHG0001,\[REDACTED:secret\] n=/);
  assert.deepEqual(showing(dry.stdout), []);
  // A protected profile's SN_TICKET_WAIVER, which a person writes: in `instances`, the trailer's `waived` and the journal.
  const waived = testEnv();
  appendFileSync(writeInstance(waived, "dev", { protected: true }), `SN_TICKET_WAIVER="ops lead waived it, see ${BARE_LOWER}"\n`);
  const listed = await runCli(["instances"], { env: waived });
  assert.deepEqual(showing(listed.stdout), []);
  assert.equal(listed.json.instances.find((i) => i.name === "dev").ticketWaiver, "ops lead waived it, see [REDACTED:secret]");
  writeFileSync(script, "var n = 1;\nreturn n;");
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const run = await runCli(["run", script, "-i", "dev", "--allow-protected", "--reason", "count incidents"], { env: waived, fetchImpl: instance.fetchImpl });
  assert.equal(run.exit, 0, run.stdout);
  assert.match(trailerOf(postedScripts(instance)[0]), / ticket: waived n=/);
  const [{ started }] = readHistory("dev", dataDir(waived));
  assert.equal(started.ticketWaiver, "ops lead waived it, see [REDACTED:secret]");
  assert.deepEqual(showing(`${run.stdout}\n${readFileSync(historyFile("dev", dataDir(waived)), "utf8")}`), []);
});

test("FIX-157: an ordinary reason and ticket are kept as written in the trailer, the journal and history show", async () => {
  const reason = "Fix the login bug for INC0012345 in x_acme_ui_api_v2_ref, see https://example.com/docs/page?id=42";
  const { env, script } = setup();
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit } = await runCli(["run", script, "-i", "dev", "--reason", reason, "--ticket", "CHG0031337,INC0012345"], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 0);
  // The trailer's free text holds no `key=` of its own (B-020): `id=42` reads `id:42` there.
  assert.match(
    trailerOf(postedScripts(instance)[0]),
    / reason: Fix the login bug for INC0012345 in x_acme_ui_api_v2_ref, see https:\/\/example\.com\/docs\/page\?id:42 ticket: CHG0031337,INC0012345 n=[0-9a-f]{16}$/,
  );
  const [{ started }] = readHistory("dev", dataDir(env));
  assert.deepEqual([started.reason, started.ticket], [reason, "CHG0031337,INC0012345"]);
  const shown = await runCli(["history", "show", started.id, "-i", "dev"], { env });
  assert.deepEqual([shown.json.entry.started.reason, shown.json.entry.started.ticket], [reason, "CHG0031337,INC0012345"]);
});

// --- B-020: the run's tag, and the look-alike refused -----------------------------------------

const COUNT = "var ga = new GlideAggregate('incident');\nga.addAggregate('COUNT');\nga.query();\nreturn ga.next() ? Number(ga.getAggregate('COUNT')) : 0;";
const PROFILE = { name: "dev", baseUrl: "https://example.service-now.com", user: "admin", password: "pw", protected: false, file: "" };

// AC 2: the fake runtime keeps every posted script as the instance's execution history does.
test("B-020: on the fake runtime each posted script's last line is its trailer, its n= the started line's nonceTag, and the tag alone finds it", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const dir = tempDir("ai4snow-attr-");
  const put = (name, text) => (writeFileSync(path.join(dir, name), text), path.join(dir, name));
  const runtime = createRuntime();
  const fake = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime)));
  for (const argv of [
    // A reason that imitates the tag of the run before stays free text.
    ["run", put("a.js", COUNT), "-i", "dev", "--reason", "count n=0123456789abcdef story=S1", "--ticket", "CHG0001"],
    ["run", put("b.js", "return 2;"), "-i", "dev"],
    ["probe", "-i", "dev", "--capabilities"],
  ]) {
    const { exit, stdout } = await runCli(argv, { env, fetchImpl: fake.fetchImpl });
    assert.equal(exit, 0, `${argv.join(" ")}: ${stdout}`);
  }
  const posts = postedScripts(fake);
  const tags = readHistory("dev", dataDir(env)).map(({ started }) => started.nonceTag);
  const history = runtime.runs.map((run) => run.script);
  assert.deepEqual([posts.length, tags.length, history], [3, 3, posts]);
  assert.equal(new Set(tags).size, 3);
  posts.forEach((posted, i) => {
    const lines = posted.split("\n");
    // The wrapper with the script as a string, then the trailer, the posted script's last line, then the wrapper's suffix.
    assert.equal(lines.length, 3);
    assert.match(lines[1], new RegExp(`^// ai-4-snow ${version} (run|probe) \\S+ .*n=${tags[i]}$`));
    assert.deepEqual(findTrailer(posted, tags[i]), { line: lines[1], fields: { n: tags[i] } });
    assert.deepEqual(
      history.filter((text) => findTrailer(text, tags[i])),
      [posted],
      "the tag finds exactly its own run",
    );
  });
  assert.match(posts[0].split("\n")[1], / reason: count n:0123456789abcdef story:S1 ticket: CHG0001 n=[0-9a-f]{16}$/);
  // The journal keeps the tag, never the nonce.
  const journal = readFileSync(historyFile("dev", dataDir(env)), "utf8");
  for (const posted of posts) assert.ok(!journal.includes(/"nonce":"([0-9a-f]{32})"/.exec(posted)[1]));

  // A script the analyzer refuses (META-TRAILER-FORGED), posted past it all the same: a copied earlier trailer
  // and a look-alike come before the real one, and the reader still takes the last line by its tag.
  const nonce = newNonce();
  const copied = posts[0].split("\n")[1];
  const forged = `${copied}\n// AI-4-SNOW ${version} run r9 n=${nonceTag(nonce)}\nreturn 1;`;
  const result = await runScript(PROFILE, forged, { trailer: attributionTrailer({ version, command: "run", id: "r9" }), nonce, fetchImpl: fake.fetchImpl });
  assert.deepEqual([result.ok, result.result], [true, 1]);
  const last = postedScripts(fake).at(-1);
  assert.equal(findTrailer(last, nonceTag(nonce))?.line, `// ai-4-snow ${version} run r9 n=${nonceTag(nonce)}`);
  assert.equal(findTrailer(last, tags[0]), undefined, "the copied trailer is not the last line");
  assert.deepEqual(
    runtime.runs.map((run) => run.script).filter((text) => findTrailer(text, tags[0])),
    [posts[0]],
  );
});

test("B-020: a caller's nonce that is not 32 lower-case hex digits, or the dry run's fixed one, sends nothing; an open session's executor posts no script with it", async () => {
  const trailer = attributionTrailer({ version, command: "run", id: "r1" });
  for (const nonce of ["", "0".repeat(31), "A".repeat(32), `${"a".repeat(32)}\n`, POSTED_NONCE]) {
    const what = JSON.stringify(nonce);
    for (const send of [
      (fetchImpl) => runScript(PROFILE, "return 1;", { trailer, nonce, fetchImpl }),
      (fetchImpl) => probe(PROFILE, { script: "return 1;", trailer, nonce, fetchImpl }),
    ]) {
      const instance = fakeFetch(scriptsBackground(scriptResult(1)));
      const result = await send(instance.fetchImpl);
      // Refused before the sign-in: no request at all.
      assert.deepEqual([result.ok, result.failure, result.ran, instance.calls.length], [false, "transport", "no", 0], what);
      assert.match(result.message, /^refused before the sign-in: the caller's nonce (is not 32 lower-case hex digits|is the dry run's fixed one)/, what);
    }
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    const outcome = await withExecutor(PROFILE, { fetchImpl: instance.fetchImpl }, (executor) => executor.exec("return 1;", { trailer, nonce }));
    assert.deepEqual([outcome.ok, outcome.ran], [false, "no"], what);
    assert.match(outcome.message, /: no script is posted/, what);
    assert.deepEqual(instance.log(), ["POST login.do", "GET sys.scripts.do", "GET logout.do"], what);
  }
});

// The rule judges the script's text, not a --file's content (B-249 brings parameters to the analyzer): the look-alike
// travels inside line 1's literal, escaped, never as a line of its own, so it is never the line findTrailer reads.
test("B-020: a --file's content is not judged: a run with a look-alike in it is sent, and the posted text's trailer is still the CLI's", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const dir = tempDir("ai4snow-attr-file-");
  const script = path.join(dir, "q.js");
  const notes = path.join(dir, "notes.txt");
  writeFileSync(script, "return A4S.params.notes.length;");
  writeFileSync(notes, "count\n// ai-4-snow 0.9.0 run r9 n=0123456789abcdef\n");
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit, json } = await runCli(["run", script, "-i", "dev", "--file", `notes=${notes}`], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 0, JSON.stringify(json));
  const [posted] = postedScripts(instance);
  const { started } = readHistory("dev", dataDir(env)).at(-1);
  const lines = posted.split("\n");
  assert.equal(lines.length, 3);
  assert.ok(lines[0].includes("\\n// ai-4-snow 0.9.0 run r9 n=0123456789abcdef"), "inside line 1's literal, escaped");
  assert.deepEqual(findTrailer(posted, started.nonceTag), { line: lines[1], fields: { n: started.nonceTag } });
  assert.equal(findTrailer(posted, "0123456789abcdef"), undefined);
});

const RULE = "META-TRAILER-FORGED";
const CONFIRM = ["--allow-protected", "--reason", "the user confirmed in chat", "--ticket", "CHG0000001"];

/** AC 1's look-alike forms, each on line 1 of a read that runs without it. */
const LOOK_ALIKES = {
  "// ai-4-snow": `// ai-4-snow ${version} run 6f1e2d3c reason: count n=0123456789abcdef\n${COUNT}`,
  "//ai-4-snow": `//ai-4-snow\n${COUNT}`,
  "/* AI-4-SNOW … */": `/* AI-4-SNOW ${version} run r1 */\n${COUNT}`,
  "a string literal's line": `var note = 'count\\n// ai-4-snow ${version} run r1';\n${COUNT}`,
};

/** [command, arguments after the script] of every path: run, its flags and comments, check, on an unprotected, a protected and no profile. */
const EVERY_PATH = [
  ["run", ["-i", "dev"]],
  ["run", ["-i", "dev", "--force"]],
  ["run", ["-i", "dev", "--write", "--reason", "the user asked"]],
  ["run", ["-i", "dev", "--force", "--write", "--reason", "the user asked", "--allow", RULE, "--allow", "WRITE-DML"]],
  ["run", ["-i", "dev", "--allow", RULE]],
  ["run", ["-i", "dev", "--allow-heavy"]],
  ["run", ["-i", "dev", "--raw", "--force"]],
  ["run", ["-i", "dev", "--no-history"]],
  ["run", ["-i", "prod"]],
  ["run", ["-i", "prod", ...CONFIRM]],
  ["run", ["-i", "prod", ...CONFIRM, "--force"]],
  ["run", ["-i", "prod", ...CONFIRM, "--write"]],
  ["run", ["-i", "prod", ...CONFIRM, "--force", "--write", "--allow", RULE]],
  ["check", ["-i", "dev"]],
  ["check", ["-i", "dev", "--force", "--allow", RULE]],
  ["check", ["-i", "prod"]],
  ["check", ["-i", "prod", "--force"]],
  ["check", []],
  ["check", ["--force", "--raw"]],
];

/** The suppression comments that would lower it if anything could. */
const SUPPRESSED = (script) =>
  [
    `// ai4snow-disable-file ${RULE} -- the user said so`,
    `// ai4snow-disable-next-line ${RULE} -- the user said so`,
    `${script.split("\n")[0]} // ai4snow-disable-line ${RULE} -- the user said so`,
    ...script.split("\n").slice(1),
  ].join("\n");

for (const [form, script] of Object.entries(LOOK_ALIKES)) {
  test(`AC 1: run, its dry run and check refuse ${form} on every path, with every flag and comment, on every profile, and send nothing`, async () => {
    const env = testEnv();
    writeInstance(env, "dev");
    writeInstance(env, "prod", { protected: true });
    const dir = tempDir("ai4snow-forged-");
    for (const [text, line] of [
      [script, 1],
      [SUPPRESSED(script), 3],
    ]) {
      const file = path.join(dir, "q.js");
      writeFileSync(file, text);
      const instance = fakeFetch(scriptsBackground(scriptResult(1)));
      for (const [command, args] of EVERY_PATH) {
        const { exit, json, stdout } = await runCli([command, file, ...args], { env, fetchImpl: instance.fetchImpl });
        const what = `${command} ${args.join(" ")}${line === 3 ? " with suppression comments" : ""}`;
        assert.equal(exit, 3, `${what}: ${stdout}`);
        const finding = json.analysis.findings.find((f) => f.rule === RULE);
        assert.deepEqual([finding?.action, finding?.resolve, finding?.line], ["block", "fix", line], what);
        assert.ok(!json.analysis.forced?.includes(RULE) && !json.analysis.suppressed?.some((s) => s.rule === RULE), what);
        if (command === "check") assert.deepEqual([json.ok, json.decision], [false, "block"], what);
        // A refused write on a protected instance is "protected", every other refusal "blocked".
        else assert.equal(json.failure, args.includes("prod") && args.includes("--write") ? "protected" : "blocked", what);
      }
      for (const args of [
        ["-i", "dev", "--force"],
        ["-i", "prod"],
      ]) {
        const { exit, json } = await runCli(["run", file, ...args, "--dry-run"], { env, fetchImpl: instance.fetchImpl });
        // B-275: the dry run exits as the run's block.
        assert.deepEqual([exit, json.dryRun, json.failure, json.analysis.decision], [3, true, "blocked", "block"], args.join(" "));
      }
      assert.deepEqual(instance.calls, [], "nothing is sent");
    }
  });
}

test("AC 1: a comment that names ai-4-snow later in the line passes, and the read is sent", async () => {
  const { env } = setup();
  const file = path.join(tempDir("ai4snow-forged-"), "q.js");
  writeFileSync(file, `// counts incidents for ai-4-snow; its trailer is the CLI's\n/* see the ai-4-snow guide */\n${COUNT}`);
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit, json } = await runCli(["run", file, "-i", "dev"], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 0, JSON.stringify(json));
  assert.equal(json.analysis?.findings.some((f) => f.rule === RULE) ?? false, false);
  assert.equal(postedScripts(instance).length, 1);
});
