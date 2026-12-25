// B-919 (Variant B): the flag files. Each hook its package has not filled refuses `not-built`;
// B-931 filled `--approve` (its refusals: test/cli/approve-hash.test.js); run's and probe's POSTs go through
// src/flags/timeout.ts; the code moved out of src/cli.ts stays out of it and of the files it was split into
// (src/cli/, src/commands/: B-123), and no flag file reaches one of those or a story module.
import { test } from "node:test";
import assert from "node:assert/strict";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { toEnvelope } from "../../build/errors.js";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { cliFiles, cliText, commandText } from "../support/cli-source.mjs";
import { fakeFetch } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const source = (file) => readFileSync(path.join(root, file), "utf8");
const FLAG_FILES = ["add", "approve", "build", "not-built", "out", "timeout", "write-ahead"].map((name) => `src/flags/${name}.ts`);

/** Every entry below `dir` with its bytes (a folder as "<dir>"): what a refused command must leave as it was. */
function snapshot(dir) {
  const entries = {};
  for (const name of readdirSync(dir, { recursive: true }).map(String).sort()) {
    const file = path.join(dir, name);
    entries[name] = lstatSync(file).isDirectory() ? "<dir>" : readFileSync(file, "utf8");
  }
  return entries;
}

/** The refusal of a hook nobody filled: exit 3, precondition, not-built and its item, as main() prints it. */
function assertNotBuilt(call, item, subject) {
  assert.match(item, /^(B|FIX)-[0-9]{3}$/);
  assert.throws(call, (error) => {
    assert.equal(error.exit, 3, item);
    assert.equal(error.failure, "precondition", item);
    assert.deepEqual(error.details, { reason: "not-built", notBuilt: item, ran: "no", ...(subject ? { subject } : {}) }, item);
    assert.deepEqual(toEnvelope("run", error), {
      exit: 3,
      envelope: {
        v: 1,
        command: "run",
        ok: false,
        failure: "precondition",
        message: `not built yet: ${item} fills ${subject ?? "this module"}`,
        reason: "not-built",
        notBuilt: item,
        ran: "no",
        ...(subject ? { subject } : {}),
      },
    });
    return true;
  });
}

test("each flag its package has not built refuses not-built with its item, writing nothing (B-919, AC 5; B-271, AC 5)", async () => {
  // B-024 filled write-ahead.ts's writeModeStarted, and B-271 add.ts's dataClass: their own tests cover them.
  const { addCommand } = await import("../../build/flags/add.js");
  const home = tempDir("ai4snow-flags-");
  const env = testEnv();
  const ctx = {
    args: ["dev"],
    values: { host: "example.service-now.com", user: "admin", writes: "story-only" },
    io: { stdin: [], stdinIsTTY: false, stderr: { write: () => assert.fail("a hook wrote to stderr") } },
    deps: { env, now: () => 0 },
    home,
  };
  const before = snapshot(env.AI4SNOW_HOME);
  const refused = await addCommand(ctx).then(
    () => assert.fail("not refused"),
    (error) => error,
  );
  assertNotBuilt(
    () => {
      throw refused;
    },
    "B-948",
    "add --writes",
  );
  assert.deepEqual([snapshot(home), snapshot(env.AI4SNOW_HOME)], [{}, before], "nothing was written");
});

test("B-931: an --approve that is no hash, one with --dry-run, and check's exit 64 before anything is read: zero requests, nothing written", async () => {
  const cases = [];
  for (const approve of [["--approve", "x"], ["--approve="], ["--approve", ""], ["--approve", `${"0".repeat(64)} `]]) {
    for (const mode of [[], ["--write", "--reason", "fix INC0000001"]]) cases.push(["run", ...approve, ...mode, "--out", "result.json"]);
    for (const mode of [[], ["--write"]]) cases.push(["check", ...approve, ...mode]);
  }
  cases.push(["run", "--approve", "0".repeat(64), "--dry-run", "--write", "--reason", "fix INC0000001"]);
  for (const argv of cases) {
    for (const profile of ["protected", "unprotected", "missing"]) {
      const label = `${argv.join(" ")} on a ${profile} profile`;
      const env = testEnv();
      if (profile !== "missing") writeInstance(env, "dev", { protected: profile === "protected" });
      const cwd = tempDir("ai4snow-approve-");
      const before = { home: snapshot(env.AI4SNOW_HOME), cwd: snapshot(cwd) };
      let stdinRead = false;
      const stdin = {
        async *[Symbol.asyncIterator]() {
          stdinRead = true;
          yield "return 1;";
        },
      };
      const instance = fakeFetch({});
      const { exit, json, stderr } = await runCli([...argv, "-i", "dev"], { env, fetchImpl: instance.fetchImpl, stdin, cwd: () => cwd });
      assert.deepEqual([exit, json.command, json.ok, json.failure], [64, argv[0], false, "usage"], label);
      const said =
        argv[0] === "check" ? /^check takes no --approve/ : argv.includes("--dry-run") ? /^--approve and --dry-run exclude/ : /^--approve takes the 64 hex/;
      assert.match(json.message, said, label);
      assert.ok(stderr.includes(`ai-4-snow: ${json.message}`), label);
      assert.deepEqual(instance.calls, [], `${label}: zero requests`);
      assert.equal(stdinRead, false, `${label}: the script was not read`);
      assert.deepEqual({ home: snapshot(env.AI4SNOW_HOME), cwd: snapshot(cwd) }, before, `${label}: nothing written`);
    }
  }
  // A script file is not read either: a missing one would be an input error ("input", not "usage").
  for (const command of ["run", "check"]) {
    const { exit, json } = await runCli([command, path.join(tempDir("ai4snow-approve-"), "missing.js"), "--approve", "x"]);
    assert.deepEqual([exit, json.failure], [64, "usage"], command);
  }
});

test("B-931: --approve is run's, and run --help lists it with --show-wrapped; check's parser refuses it and names run; no other command takes it", async () => {
  const runHelp = await runCli(["run", "--help"]);
  assert.match(runHelp.stdout, /^ {2}--approve <hash> {8}Send a write only if <hash> is the approveHash of what it sends/m);
  assert.match(runHelp.stdout, /^ {2}--show-wrapped {10}With --dry-run: also print/m);
  const checkHelp = await runCli(["check", "--help"]);
  assert.doesNotMatch(checkHelp.stdout, /--approve|--show-wrapped/);
  const refused = await runCli(["check", "--approve", "0".repeat(64)]);
  assert.deepEqual([refused.exit, refused.json.failure], [64, "usage"]);
  assert.match(refused.json.message, /^check takes no --approve: it prints the approveHash that run --write --approve <hash> checks/);
  const { stdout } = await runCli(["--help"]);
  assert.doesNotMatch(stdout, /--approve/);
  for (const command of ["probe", "discover", "kb"]) {
    const { exit, json } = await runCli([command, "--approve", "x"]);
    assert.equal(exit, 64, command);
    assert.equal(json.failure, "usage", command);
  }
});

test("run's and probe's POSTs go through src/flags/timeout.ts: the CLI's own files call neither runScript nor probe (B-919, AC 5)", () => {
  const cli = cliText();
  const timeout = source("src/flags/timeout.ts");
  assert.doesNotMatch(cli, /\brunScript\b/);
  assert.doesNotMatch(cli, /\bprobe\(/);
  // probe as a value: src/runner.ts's other exports and its types may be imported.
  const fromRunner = [...cli.matchAll(/^import (?!type )\{[^}]*\} from "\.{1,2}\/runner\.js";$/gm)].map(([line]) => line);
  assert.ok(fromRunner.length > 0, "the imports are read");
  for (const line of fromRunner) assert.doesNotMatch(line, /\bprobe\b/);
  // B-023: run's POST goes within its flight (the in-flight lock, the marker, the early line), probe's with its early line.
  assert.match(timeout, /^ {4}result = await runScript\(profile, script, \{ \.\.\.options, now, postHooks: flight\.hooks \}\);$/m);
  assert.match(timeout, /^ {2}return probe\(profile, \{ \.\.\.options, fetchImpl \}\);$/m);
  const handler = (name) => commandText(name).split("\nexport const handler: Handler = ")[1] ?? "";
  const fn = (name) => commandText("probe").match(new RegExp(`\\n(async )?function ${name}\\([\\s\\S]*?\\n\\}\\n`))?.[0] ?? "";
  assert.match(commandText("run"), /await sendRun\(\s*profile,\s*script,\s*\{/);
  assert.match(handler("probe"), /await sendProbe\(\s*profile,\s*\{/);
  assert.match(fn("probeCapabilities"), /await sendProbe\(\s*profile,\s*\{/);
});

test("the moved code lives in its flag file, not in the CLI's own files, and no hook is called there (B-919, item 7)", () => {
  const cli = cliText();
  const moved = {
    "src/flags/write-ahead.ts": [
      "function historyOptions(",
      "function historyWrite(",
      "interface WriteAheadFailure",
      "function writeAhead(",
      '["no-history"] ? {} : writeAhead(',
    ],
    "src/flags/out.ts": ["DEFAULT_MAX_STDOUT", "MIN_MAX_STDOUT", "function maxStdout(", "function writeSpill(", "--out not written: ", "spilled to "],
    "src/flags/timeout.ts": ["MIN_TIMEOUT_SEC", "MAX_TIMEOUT_SEC", "--timeout must be between"],
    "src/flags/add.ts": ["addInstance(", "--protected and --unprotected exclude each other"],
    "src/flags/build.ts": ["readMeta(", "readCurrent(name, ctx.home, options)"],
  };
  for (const [file, texts] of Object.entries(moved)) {
    for (const text of texts) {
      assert.ok(source(file).includes(text), `${file} holds ${text}`);
      assert.ok(!cli.includes(text), `the CLI's own files hold no ${text}`);
    }
  }
  // kb keeps its own resolution (FIX-033 is about run and check).
  assert.deepEqual(
    cliFiles().filter((file) => source(file).includes("readCurrent(")),
    ["src/commands/kb.ts"],
    "run's and check's readCurrent is in src/flags/build.ts",
  );
  // B-024 filled writeModeStarted: journalAhead calls it in write mode; the CLI's own files still name only journalAhead.
  assert.ok(!/\bwriteModeStarted\b/.test(cli), "the CLI does not call writeModeStarted");
  assert.match(source("src/flags/write-ahead.ts"), /^ {2}if \(writeMode\) return writeModeStarted\(ctx, profile, line, warnings\);$/m);
  // B-271 filled dataClass: add's own command asks through it, and the CLI's own files name only addCommand.
  assert.ok(!/\bdataClass\(/.test(cli), "the CLI does not call dataClass");
  assert.match(source("src/flags/add.ts"), /await dataClass\(ctx, /);
  // FIX-033 filled resolveOnce: run and check call it once each, and only markLive asks for the current build again, for STALE.md.
  for (const name of ["run", "check"]) assert.equal(commandText(name).split("resolveOnce(").length, 2, `${name} resolves its build once`);
  assert.equal(cli.split("resolveOnce(").length, 3);
  assert.equal(cli.split("liveKnowledge(").length, 2);
  // B-023 filled inFlight: its flag file's sendRun calls it, and nothing else does.
  assert.ok(!/\binFlight\b/.test(cli), "the CLI does not call inFlight");
  for (const file of FLAG_FILES.filter((name) => name !== "src/flags/timeout.ts"))
    assert.ok(!/\binFlight\(/.test(source(file)), `${file} does not call inFlight`);
});

/** The relative modules `file` imports (as src/… paths): at run time (`import type` is erased) and at all. */
function importsOf(file) {
  const tree = ts.createSourceFile(file, source(file), ts.ScriptTarget.Latest, true);
  const runtime = [];
  const named = [];
  const visit = (node) => {
    let spec;
    let erased = false;
    const call = ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined;
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      spec = node.moduleSpecifier.text;
      erased = ts.isImportDeclaration(node) ? Boolean(node.importClause?.isTypeOnly) : node.isTypeOnly;
    } else if (call && ts.isStringLiteral(call)) {
      spec = call.text;
    }
    if (spec?.startsWith(".")) {
      const module = path.posix.join(path.posix.dirname(file), spec).replace(/\.js$/, ".ts");
      named.push(module);
      if (!erased) runtime.push(module);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return { runtime, named };
}

test("no flag file reaches the CLI's own files or a story module, so kb's import closure gains nothing else (B-919)", () => {
  const BANNED = /^src\/(cli\.ts|cli\/|commands\/|story\/|approval\/|kinds\/|scratch\.ts|history-resolve\.ts|workdir\.ts)/;
  const banned = (modules) => modules.filter((module) => BANNED.test(module));
  for (const file of FLAG_FILES) assert.deepEqual(banned(importsOf(file).named), [], file);
  const closure = new Set();
  const queue = [...FLAG_FILES];
  while (queue.length) {
    const file = queue.pop();
    if (closure.has(file) || !file.endsWith(".ts")) continue;
    closure.add(file);
    queue.push(...importsOf(file).runtime);
  }
  assert.ok(closure.has("src/errors.ts") && closure.has("src/runner.ts"), "the closure is followed");
  assert.deepEqual(banned([...closure]), []);
});

test("the flag files' calls carry what their packages need: the POST's context (B-023), the write mode (B-024), the input and verdict (B-931) (B-919)", async () => {
  const cli = cliText();
  for (const [call, count] of [
    // B-024 on B-023: run's context also carries its write-ahead, which sendRun calls once the flight is held.
    [
      /sendRun\([\s\S]*?\{\s+command: "run",\s+id: runId,\s+writeMode,\s+stderr: ctx\.io\.stderr,\s+ahead: \(\) => \{\s+ahead = journalAhead\(ctx, profile, /g,
      1,
    ],
    [/sendProbe\([\s\S]*?\{ command: "(probe|doctor)", id, writeMode: false, stderr: ctx\.io\.stderr \}/g, 3],
    [/journalAhead\(ctx, profile, \(\) => startedLine\([^)]*\), (writeMode|false)/g, 3],
    [/approveGate\(approval\);/g, 2],
    [/\.\.\.approveFields\(approval\)/g, 2],
  ]) {
    assert.equal(cli.match(call)?.length ?? 0, count, String(call));
  }
  // approveGate comes after the verdict and before anything is printed or sent.
  for (const command of ["check", "run"]) {
    const text = commandText(command);
    const at = text.indexOf(`const approval: ApproveInput = { command: "${command}"`);
    assert.ok(at > 0 && text.lastIndexOf("const verdict = judgeWith(", at) > 0, command);
  }
});
