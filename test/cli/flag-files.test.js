// B-919 (Variant B): the flag files. Each hook its package has not filled refuses `not-built`;
// `--approve` is refused on every path until B-931; run's and probe's POSTs go through
// src/flags/timeout.ts; the code moved out of src/cli.ts stays out of it, and no flag file
// reaches src/cli.ts or a story module.
import { test } from "node:test";
import assert from "node:assert/strict";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { toEnvelope } from "../../build/errors.js";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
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

test("each flag file's hook refuses not-built with its item, writing nothing (B-919, AC 5)", async () => {
  const { writeModeStarted } = await import("../../build/flags/write-ahead.js");
  const { outTarget } = await import("../../build/flags/out.js");
  const { cancelUnknown, inFlight } = await import("../../build/flags/timeout.js");
  const { dataClass } = await import("../../build/flags/add.js");
  const { resolveOnce } = await import("../../build/flags/build.js");
  const { refuseApprove } = await import("../../build/flags/approve.js");
  const home = tempDir("ai4snow-flags-");
  const ctx = {
    args: ["dev"],
    values: { out: "result.json", host: "example.service-now.com", user: "admin" },
    io: { stderr: { write: () => assert.fail("a hook wrote to stderr") } },
    deps: { env: testEnv(), platform: process.platform, now: () => 0, cwd: () => home },
    home,
  };
  const profile = { name: "dev", baseUrl: "https://example.service-now.com", user: "admin", password: "pw", protected: false };
  const unknown = { ok: false, failure: "timeout", ran: "unknown", logs: [], instance: "dev", durationMs: 1 };
  let lineBuilt = false;
  const line = () => ((lineBuilt = true), { v: 2, kind: "started", id: "r1" });
  for (const [item, call, subject] of [
    ["B-024", () => writeModeStarted(ctx, profile, line, [])],
    ["B-238", () => outTarget(ctx)],
    ["B-233", () => cancelUnknown(profile, unknown, { fetchImpl: () => assert.fail("a hook sent a request") })],
    ["B-023", () => inFlight(ctx, profile, "0".repeat(64), 110_000)],
    ["B-271", () => dataClass(ctx, "dev")],
    ["FIX-033", () => resolveOnce(ctx, "dev", undefined)],
    ["B-931", () => refuseApprove({ approve: "x" }, "run"), "run --approve"],
    ["B-931", () => refuseApprove({ approve: "" }, "check"), "check --approve"],
  ]) {
    assertNotBuilt(call, item, subject);
  }
  assert.equal(lineBuilt, false, "writeModeStarted built no started line");
  assert.deepEqual(snapshot(home), {}, "no hook wrote a file");
  assert.equal(refuseApprove({}, "run"), undefined, "without --approve, run and check go on");
});

test("--approve is refused not-built (B-931) by run and check with any value: zero requests, nothing read or written", async () => {
  const cases = [];
  for (const approve of [["--approve", "x"], ["--approve="], ["--approve", ""]]) {
    for (const mode of [[], ["--dry-run"], ["--write", "--reason", "fix INC0000001"]]) cases.push(["run", ...approve, ...mode, "--out", "result.json"]);
    for (const mode of [[], ["--write"]]) cases.push(["check", ...approve, ...mode]);
  }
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
      assert.equal(exit, 3, label);
      assert.deepEqual(
        { command: json.command, ok: json.ok, failure: json.failure, reason: json.reason, notBuilt: json.notBuilt, ran: json.ran },
        { command: argv[0], ok: false, failure: "precondition", reason: "not-built", notBuilt: "B-931", ran: "no" },
        label,
      );
      assert.match(stderr, new RegExp(`not built yet: B-931 fills ${argv[0]} --approve`), label);
      assert.match(json.next, new RegExp(`^${argv[0]} --approve is not built yet \\(B-931\\)`), label);
      assert.equal(json.subject, undefined, `${label}: the subject words next and is not printed`);
      assert.deepEqual(instance.calls, [], `${label}: zero requests`);
      assert.equal(stdinRead, false, `${label}: the script was not read`);
      assert.deepEqual({ home: snapshot(env.AI4SNOW_HOME), cwd: snapshot(cwd) }, before, `${label}: nothing written`);
    }
  }
  // A script file is not read either: a missing one would be an input error (exit 64).
  for (const command of ["run", "check"]) {
    const { exit, json } = await runCli([command, path.join(tempDir("ai4snow-approve-"), "missing.js"), "--approve", "x"]);
    assert.equal(exit, 3, command);
    assert.equal(json.notBuilt, "B-931", command);
  }
});

test("--approve is accepted by run and check only, and no help text lists it", async () => {
  for (const command of ["run", "check"]) {
    const refused = await runCli([command, "--approve", "x"]);
    assert.deepEqual([refused.exit, refused.json.failure, refused.json.notBuilt], [3, "precondition", "B-931"], command);
    const { exit, stdout } = await runCli([command, "--help"]);
    assert.equal(exit, 0);
    assert.doesNotMatch(stdout, /--approve/, `${command} --help`);
  }
  const { stdout } = await runCli(["--help"]);
  assert.doesNotMatch(stdout, /--approve/);
  for (const command of ["probe", "discover", "kb"]) {
    const { exit, json } = await runCli([command, "--approve", "x"]);
    assert.equal(exit, 64, command);
    assert.equal(json.failure, "usage", command);
  }
});

test("run's and probe's POSTs go through src/flags/timeout.ts: src/cli.ts calls neither runScript nor probe (B-919, AC 5)", () => {
  const cli = source("src/cli.ts");
  const timeout = source("src/flags/timeout.ts");
  assert.doesNotMatch(cli, /\brunScript\b/);
  assert.doesNotMatch(cli, /\bprobe\(/);
  assert.doesNotMatch(cli.match(/^import \{[^}]*\} from "\.\/runner\.js";$/m)?.[0] ?? "", /\bprobe\b/);
  assert.match(timeout, /^ {2}return runScript\(profile, script, options\);$/m);
  assert.match(timeout, /^ {2}return probe\(profile, options\);$/m);
  const row = (name) => cli.match(new RegExp(`\\n  \\{\\n    name: "${name}",[\\s\\S]*?\\n  \\},\\n`))?.[0] ?? "";
  const fn = (name) => cli.match(new RegExp(`\\n(async )?function ${name}\\([\\s\\S]*?\\n\\}\\n`))?.[0] ?? "";
  assert.match(row("run"), /await sendRun\(\s*profile,\s*script,\s*\{/);
  assert.match(row("probe"), /await sendProbe\(\s*profile,\s*\{/);
  assert.match(fn("probeCapabilities"), /await sendProbe\(\s*profile,\s*\{/);
});

test("the moved code lives in its flag file, no longer in src/cli.ts, and no hook is called there (B-919, item 7)", () => {
  const cli = source("src/cli.ts");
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
    "src/flags/build.ts": ["findBuild(", "readMeta(", "currentBuild("],
  };
  for (const [file, texts] of Object.entries(moved)) {
    for (const text of texts) {
      assert.ok(source(file).includes(text), `${file} holds ${text}`);
      assert.ok(!cli.includes(text), `src/cli.ts no longer holds ${text}`);
    }
  }
  // The kb row keeps its own resolution (FIX-033 is about run and check).
  const kbRow = cli.match(/\n {2}\{\n {4}name: "kb",[\s\S]*?\n {2}\},\n/)?.[0];
  assert.ok(kbRow?.includes("readCurrent("));
  assert.ok(!cli.replace(kbRow, "").includes("readCurrent("), "run's and check's readCurrent is in src/flags/build.ts");
  for (const hook of ["writeModeStarted", "outTarget", "cancelUnknown", "inFlight", "dataClass", "resolveOnce"]) {
    assert.ok(!new RegExp(`\\b${hook}\\b`).test(cli), `src/cli.ts does not call ${hook}`);
    for (const file of FLAG_FILES) {
      assert.ok(!new RegExp(`\\b${hook}\\(`).test(source(file).replace(new RegExp(`export function ${hook}\\(`), "")), `${file} does not call ${hook}`);
    }
  }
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

test("no flag file reaches src/cli.ts or a story module, so kb's import closure gains nothing else (B-919)", () => {
  const BANNED = /^src\/(cli\.ts|story\/|approval\/|kinds\/|scratch\.ts|history-resolve\.ts|workdir\.ts)/;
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
  const { approveFields, approveGate } = await import("../../build/flags/approve.js");
  const input = { command: "run", values: { write: true }, script: "return 1;", verdict: { decision: "pass", mode: "write" } };
  assert.equal(approveGate(input), undefined, "approveGate refuses nothing until B-931");
  assert.deepEqual(approveFields(input), {}, "approveFields adds nothing until B-931");
  const cli = readFileSync(path.join(root, "src", "cli.ts"), "utf8");
  for (const [call, count] of [
    [/sendRun\([\s\S]*?\{ command: "run", id: runId, writeMode, stderr: ctx\.io\.stderr \}/g, 1],
    [/sendProbe\([\s\S]*?\{ command: "(probe|doctor)", id, writeMode: false, stderr: ctx\.io\.stderr \}/g, 3],
    [/journalAhead\(ctx, profile, \(\) => startedLine\([^)]*\), (writeMode|false)/g, 2],
    [/approveGate\(approval\);/g, 2],
    [/\.\.\.approveFields\(approval\)/g, 2],
  ]) {
    assert.equal(cli.match(call)?.length ?? 0, count, String(call));
  }
  // approveGate comes after the verdict and before anything is printed or sent.
  for (const command of ["check", "run"]) {
    const at = cli.indexOf(`const approval: ApproveInput = { command: "${command}"`);
    assert.ok(at > 0 && cli.lastIndexOf("const verdict = judgeWith(", at) > 0, command);
  }
});
