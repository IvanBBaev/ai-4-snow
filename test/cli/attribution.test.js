import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import ts from "typescript";
import { ES_PROBE_SCRIPT } from "../../build/analyzer/target.js";
import { appendHistory, historyFile, readHistory } from "../../build/history.js";
import { DATASETS, extract, INSTANCE_SCRIPT, pageScript } from "../../build/knowledge/extract.js";
import { attributionTrailer, sanitiseReason, withTrailer } from "../../build/protocol.js";
import { dataDir, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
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
  assert.equal(trailer, `// ai-4-snow ${version} run ${started.id} reason: count for INC1 * / evil ticket: CHG0001`);
  assert.equal(lines.indexOf(trailer), 1);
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
});

test("the trailer is one line without a comment terminator, user name or host", () => {
  assert.equal(sanitiseReason("a\r\nb\u2028c */ d\u0007"), "a b c * / d");
  assert.equal(sanitiseReason("x".repeat(500)).length, 120);
  // B-227: NFKC first, then no invisible format character; a full-width "*/" is escaped as well.
  assert.equal(sanitiseReason("C\u200bH\u00adG\ufeff1\u2060\u202e2"), "CHG12");
  assert.equal(sanitiseReason("ＣＨＧ１ ＊／ x"), "CHG1 * / x");
  const run = { version: "1.2.3", command: "run", id: "r1" };
  assert.equal(attributionTrailer({ ...run, reason: "why\n*/ now" }), "// ai-4-snow 1.2.3 run r1 reason: why * / now");
  assert.equal(attributionTrailer(run), "// ai-4-snow 1.2.3 run r1");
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
  assert.ok(carries(posted, ES_PROBE_SCRIPT, `// ai-4-snow ${version} probe ${started.id} capabilities reason: can global take ES2021?`));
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
  assert.match(trailer, /reason: rotate password=\[REDACTED:secret\] ticket: \[REDACTED:secret\]$/);
  const started = journal
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .find((entry) => entry.kind === "started");
  assert.equal(started.scriptMasked, true);
  assert.match(started.script, /var password = "\[REDACTED:secret\]";/);
  assert.equal(started.scriptSha256, createHash("sha256").update(readFileSync(script, "utf8")).digest("hex"));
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
