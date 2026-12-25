// B-142 (GUARD-SHIM v1): the guard shim in tools/guard/. Every case of the corpus (test/fixtures/guard-shim/corpus.json)
// gives its decision (AC 1); for every corpus argv the guard's, the graders' and dispatch's parses are equal, and the
// person-only forms among them run as B-919's vectors (AC 2, item 7); a file changed after the archive never runs and
// another build or Node binary runs nothing (AC 1); the environment and hash refusals hold in a real process; the rule
// table, its record and the newest pin agree; the repository holds placeholders only, and tools/ is not packed (AC 3).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { invocationOf, main } from "../build/cli.js";
import { PERSON_ONLY } from "../build/story/cli/index.js";
import { packageVersion } from "../build/version.js";
import { parseArgv } from "../eval/lib/argv.mjs";
import { buildHash, commitOf, fileHash, GUARD_SHIM_VERSION, guard, LOG_FILE, ROOT, RULES, RULES_SHA256, rulesHash, spawnCli } from "../tools/guard/guard.mjs";
import { runCli, writeInstance } from "./support/cli.mjs";
import { expectedPackFiles } from "./support/pack-list.mjs";
import { DENYING, NOT_DENYING, recipeModel } from "./support/recipe-rules.mjs";
import { tempDir } from "./support/tmp.mjs";

// Under `npm run test:coverage` Node copies NODE_V8_COVERAGE into every child's environment, an
// explicit one too, and the guard refuses NODE_* by name: this file's children run uninstrumented.
delete process.env.NODE_V8_COVERAGE;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GUARD = path.join(root, "tools", "guard", "guard.mjs");
const corpus = JSON.parse(readFileSync(path.join(root, "test", "fixtures", "guard-shim", "corpus.json"), "utf8"));

/**
 * The rule table's SHA-256 (canonical JSON) per GUARD_SHIM_VERSION, in version order: a change of RULES needs a new
 * version, its RULES_SHA256 beside it in guard.mjs and its line here. The test below holds that the table, its record
 * and the newest pin agree and that the pins are in order; it cannot tell a new version from the newest pin rewritten
 * in place, so the independent review of tools/guard/** holds the new version (docs/review-records/review-paths.txt).
 */
const PINS = {
  "1.0.0": "9c936fec7d3c8167d275eae139ab5fb2b0d581fe29244fa44f9bd7b9c72d253d",
  "1.1.0": "61cca5de5c62ab856dbc64520fca436bc9f5de5e0d5790e8888b7d3de8fef1cd",
  "1.2.0": "f8d54d0f1ca77993fd1e9ecbec390984e7cd0b55b80cefa55ccc4d8fcd8208b8",
};

// ---------------------------------------------------------------------------------------------
// The bed: a protected and an unprotected profile, the corpus's scripts, and the guard's folders

const base = tempDir("ai4snow-guard-");
const folder = (name) => {
  const dir = path.join(base, name);
  mkdirSync(dir, { recursive: true });
  return dir;
};
const HOME = folder("ai4snow");
const WORK = folder("work");
const LOG = path.join(base, "log");
const ARCHIVE = path.join(base, "archive");
const CONFIGS = folder("configs");
writeInstance({ AI4SNOW_HOME: HOME }, "acme-prod", { host: "acme-prod.service-now.com", protected: true });
writeInstance({ AI4SNOW_HOME: HOME }, "acme-dev", { host: "acme-dev.service-now.com" });

const scriptBytes = (value) => (typeof value === "string" ? Buffer.from(value, "utf8") : Buffer.from(value.base64, "base64"));
const PLACES = {};
for (const [name, value] of Object.entries(corpus.scripts)) {
  PLACES[name] = path.join(WORK, `${name}.js`);
  writeFileSync(PLACES[name], scriptBytes(value));
}
PLACES.missing = path.join(WORK, "missing.js");
PLACES.dir = folder(path.join("work", "folder"));
PLACES.hardlink = path.join(WORK, "hard.js");
writeFileSync(PLACES.hardlink, scriptBytes(corpus.scripts.read));
linkSync(PLACES.hardlink, path.join(WORK, "hard-2.js"));
PLACES.link = path.join(WORK, "link.js");
let linkable = true;
try {
  symlinkSync(PLACES.read, PLACES.link);
} catch {
  linkable = false;
}

/** A corpus argv with its placeholders filled in. */
const fill = (argv) => argv.map((arg) => arg.replace(/\{([A-Za-z0-9]+)\}/g, (whole, name) => PLACES[name] ?? whole));

const HASHES = { node: fileHash(process.execPath), build: buildHash(ROOT) };
const COMMIT = commitOf(ROOT);
const BASE_ENV = { PATH: process.env.PATH, HOME: process.env.HOME };
const OTHER_HASH = createHash("sha256").update("another binary").digest("hex");

let configs = 0;
/** Writes a configuration outside the working tree and returns its path. */
function writeConfig({ profile = "acme-prod", reviewed = [], node = HASHES.node, build = HASHES.build, ...more } = {}) {
  const file = path.join(CONFIGS, `config-${++configs}.json`);
  const config = { v: 1, profile, logDir: LOG, archiveDir: ARCHIVE, inputHashes: [...reviewed], node, build, env: { AI4SNOW_HOME: HOME }, ...more };
  writeFileSync(file, JSON.stringify(config));
  return file;
}

const sink = () => ({
  text: "",
  write(chunk) {
    this.text += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    return true;
  },
});
/** The last line of a guard's stdout as JSON, if it is a document. */
const lastDocument = (text) => {
  try {
    return JSON.parse(text.split("\n").filter(Boolean).at(-1) ?? "");
  } catch {
    return undefined;
  }
};

/**
 * A CLI for the guard that records every call: the check and the dry run of a script run for real (they contact
 * nothing), every call the guard lets through is recorded and answers exit 0 without running, so no run is sent.
 */
function recordingCli(calls, { onCall } = {}) {
  return async (args, options) => {
    calls.push({ args, input: options.input, env: options.env, passThrough: Boolean(options.passThrough) });
    await onCall?.(args, options);
    const internal = !options.passThrough && (args[0] === "check" || (args[0] === "run" && args.includes("--dry-run")));
    return internal ? spawnCli(args, options) : { code: 0, stdout: "", stderr: "" };
  };
}

/** One guarded call of a corpus case (or of `argv` with `config`), in-process. */
async function guarded(argv, { env = {}, config = writeConfig(), cli, ...deps } = {}) {
  const calls = [];
  const stdout = sink();
  const stderr = sink();
  const code = await guard(["--config", config, "--", ...argv], {
    env: { ...BASE_ENV, ...env },
    cwd: WORK,
    stdout,
    stderr,
    hashes: () => HASHES,
    commit: () => COMMIT,
    cli: cli ?? recordingCli(calls),
    ...deps,
  });
  return { code, calls, stdout: stdout.text, stderr: stderr.text, document: lastDocument(stdout.text) };
}

const HEX = /^[0-9a-f]{64}$/;

/** The log's lines as JSON. */
const logLines = (dir) =>
  readFileSync(path.join(dir, LOG_FILE), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

/** The configuration a corpus case names. */
function caseConfig(c, reviewed) {
  return writeConfig({
    profile: c.config?.profile ?? "acme-prod",
    reviewed: c.config?.reviewed === false ? [] : reviewed,
    node: c.config?.node === "changed" ? OTHER_HASH : HASHES.node,
    build: c.config?.build === "changed" ? OTHER_HASH : HASHES.build,
  });
}

const label = (c) => `${c.why}: ${JSON.stringify(c.argv)}${c.env ? ` ${JSON.stringify(c.env)}` : ""}`;
const skipped = (c) => !linkable && c.argv.includes("{link}");

/** The inputHash of each allowed run of the corpus, as the guard reports it before the person reviewed it. */
async function reviewedHashes() {
  const hashes = [];
  for (const c of corpus.cases.filter((c) => c.decision === "allow" && c.form === "run")) {
    const { code, document } = await guarded(fill(c.argv), { config: caseConfig(c, []) });
    assert.equal(code, 3, label(c));
    assert.equal(document.rule, "not-reviewed", label(c));
    assert.match(document.inputHash, /^[0-9a-f]{64}$/, label(c));
    const [script] = invocationOf(fill(c.argv)).args;
    assert.deepEqual(readFileSync(document.archive), readFileSync(path.resolve(WORK, script)), `${label(c)}: the archive holds the script`);
    hashes.push(document.inputHash);
  }
  return hashes;
}

// ---------------------------------------------------------------------------------------------
// AC 1: every corpus case gives its decision

test("every corpus case gives its decision: what is let through reaches the CLI as parsed, anything else is refused by its rule and nothing runs (AC 1)", async (t) => {
  assert.ok(corpus.synthetic === true && corpus.cases.length >= 150, `${corpus.cases.length} cases`);
  const reviewed = await reviewedHashes();
  for (const c of corpus.cases) {
    if (skipped(c)) {
      t.diagnostic(`links cannot be created here: ${label(c)}`);
      continue;
    }
    const argv = fill(c.argv);
    const { code, calls, document, stdout } = await guarded(argv, { env: c.env, config: caseConfig(c, reviewed) });
    const sent = calls.filter((call) => call.passThrough);
    if (c.decision === "refuse") {
      assert.equal(document?.rule, c.rule, `${label(c)}: ${stdout}`);
      assert.deepEqual([document.command, document.ok, document.failure, document.ran], ["guard", false, "guard", "no"], label(c));
      assert.equal(code, c.rule === "usage" ? 64 : 3, label(c));
      assert.deepEqual(sent, [], `${label(c)}: nothing let through`);
      if (!["check", "not-reviewed", "unprotected"].includes(c.rule)) assert.deepEqual(calls, [], `${label(c)}: refused before any CLI call`);
      continue;
    }
    assert.equal(code, 0, `${label(c)}: ${stdout}`);
    assert.equal(stdout, "", `${label(c)}: the guard adds nothing to the CLI's stdout`);
    assert.equal(sent.length, 1, label(c));
    assert.equal(calls.at(-1), sent[0], `${label(c)}: the call let through comes last`);
    assert.deepEqual(Object.keys(sent[0].env).sort(), ["AI4SNOW_HOME", ...Object.keys(BASE_ENV)].sort(), `${label(c)}: the CLI's environment`);
    if (c.form !== "run") {
      assert.deepEqual([sent[0].args, sent[0].input], [argv, undefined], label(c));
      continue;
    }
    const { values, args } = invocationOf(argv);
    const presentation = RULES.presentation.filter((name) => values[name]).map((name) => `--${name}`);
    const flags = ["--instance=acme-prod", "--allow-protected", `--reason=${values.reason}`, `--ticket=${values.ticket}`, `--timeout=${values.timeout}`];
    assert.deepEqual(
      calls.map((call) => call.args),
      [
        ["check", "-"],
        ["run", "-", ...flags, "--dry-run"],
        ["run", "-", ...flags, ...presentation],
      ],
      label(c),
    );
    const bytes = readFileSync(path.resolve(WORK, args[0]));
    for (const call of calls) assert.deepEqual(call.input, bytes, `${label(c)}: the CLI reads the archived bytes`);
    assert.deepEqual(readFileSync(path.join(ARCHIVE, `${createHash("sha256").update(bytes).digest("hex")}.js`)), bytes, `${label(c)}: archived`);
  }
});

test("the corpus covers I3-U16's cases, the forms item 7 names and SEC's Q5 forms", () => {
  const rules = new Set(corpus.cases.map((c) => c.rule ?? c.form));
  for (const rule of ["environment", "bytes", "node-hash", "build-hash", "usage", "command", "retry-auth", "stdin", "option", "check-instance", "profile"]) {
    assert.ok(rules.has(rule), rule);
  }
  for (const rule of ["allow-protected", "reason", "ticket", "timeout", "suppression", "interim", "check", "not-reviewed", "unprotected", "link", "file"]) {
    assert.ok(rules.has(rule), rule);
  }
  const has = (predicate, what) => assert.ok(corpus.cases.some(predicate), what);
  has((c) => c.rule === "stdin" && c.argv[0] === "--quiet" && c.argv[1] === "run" && c.argv[2] === "-", "--quiet run -");
  has((c) => c.rule === "retry-auth" && c.argv.includes("--retry-auth"), "--retry-auth");
  has((c) => c.rule === "environment" && "AI4SNOW_INSTANCE" in (c.env ?? {}), "AI4SNOW_INSTANCE");
  has((c) => c.rule === "environment" && "NODE_OPTIONS" in (c.env ?? {}), "NODE_OPTIONS");
  has((c) => c.rule === "environment" && Object.keys(c.env ?? {}).some((name) => /proxy/i.test(name)), "a proxy variable");
  has((c) => c.rule === "link" && c.argv.includes("{link}"), "a symbolic link");
  has((c) => c.rule === "link" && c.argv.includes("{hardlink}"), "a second hard link");
  has((c) => c.rule === "suppression", "a suppression comment");
  has((c) => c.argv.join(" ").startsWith("run --file d=x.json {read}"), "SEC Q5: run --file d=x.json s.js");
  has((c) => c.argv.join(" ").startsWith("run --max-result 2048 {read}"), "SEC Q5: run --max-result 2048 s.js");
  for (const flag of ["--write", "--allow", "--force", "--raw", "--no-history", "--file", "--out", "--allow-heavy"]) {
    has((c) => c.rule === "option" && c.argv.includes(flag), `I3-U16: ${flag}`);
  }
  for (const form of [
    ["story", "approve"],
    ["story", "frame"],
    ["approval-key", "init"],
  ]) {
    has((c) => c.decision === "refuse" && c.argv[0] === form[0] && c.argv[1] === form[1], `B-919: ${form.join(" ")}`);
  }
});

// ---------------------------------------------------------------------------------------------
// AC 2 and item 7: one parse

const STOP = new Error("stop after the parse");

/** What the guard parses for argv, read through its seam; a usage refusal as { refused: message }. */
async function guardParse(argv) {
  let seen;
  const stdout = sink();
  try {
    const code = await guard(["--config", writeConfig(), "--", ...argv], {
      env: BASE_ENV,
      cwd: WORK,
      stdout,
      stderr: sink(),
      hashes: () => HASHES,
      commit: () => COMMIT,
      cli: () => assert.fail("the parse runs nothing"),
      observe: (invocation) => {
        seen = invocation;
        throw STOP;
      },
    });
    const document = lastDocument(stdout.text);
    assert.equal(document.rule, "usage", `${JSON.stringify(argv)}: ${stdout.text}`);
    assert.equal(code, 64);
    return { refused: document.message };
  } catch (error) {
    if (error !== STOP) throw error;
    return seen;
  }
}

const CLI_HOME = tempDir("ai4snow-guard-cli-");

/** What dispatch parses for argv, read through CliDeps.observeInvocation; its exit-64 refusal as { refused: message }. */
async function dispatchParse(argv) {
  let seen;
  let stdout = "";
  const io = {
    stdout: { write: (chunk) => ((stdout += chunk), true) },
    stderr: { write: () => true },
    stdin: Readable.from([]),
    stdinIsTTY: false,
    stdoutIsTTY: false,
    stderrIsTTY: false,
  };
  const fetchImpl = async () => assert.fail("the parse makes no request");
  const observeInvocation = (invocation) => {
    seen = invocation;
    throw STOP;
  };
  const exit = await main(argv, io, { fetchImpl, env: { AI4SNOW_HOME: CLI_HOME }, platform: process.platform, observeInvocation });
  if (seen) {
    assert.equal(exit, 70, "the observer stopped dispatch");
    return seen;
  }
  assert.equal(exit, 64, `${JSON.stringify(argv)}: ${stdout}`);
  return { refused: JSON.parse(stdout).message };
}

/** An invocation in plain objects, or a refusal. */
const plain = (parsed) =>
  "refused" in parsed
    ? parsed
    : { command: parsed.command ?? null, subcommand: parsed.subcommand ?? null, values: { ...parsed.values }, args: [...parsed.args] };

/** The graders' shape of an invocation (eval/lib/argv.mjs). */
function gradersShape(parsed) {
  if ("refused" in parsed) return { command: "", positionals: [], options: {}, refused: parsed.refused };
  const options = {};
  for (const [name, value] of Object.entries(parsed.values)) if (value !== undefined) options[name] = Array.isArray(value) ? value.at(-1) : value;
  return { command: parsed.command ?? "", positionals: parsed.command ? [parsed.command, ...parsed.args] : [], options };
}

/** The person's command a parse reaches, if any: B-919's three, never with --help. */
function personReached(parsed) {
  if ("refused" in parsed || parsed.values.help) return undefined;
  if (parsed.command === "approval-key") return "approval-key";
  return parsed.command === "story" && ["frame", "approve"].includes(parsed.args[0]) ? `story ${parsed.args[0]}` : undefined;
}

test("for every corpus argv the guard's, the graders' and dispatch's parses are equal (AC 2)", async () => {
  let compared = 0;
  for (const c of corpus.cases) {
    const argv = fill(c.argv);
    const guards = plain(await guardParse(argv));
    const dispatched = plain(await dispatchParse(argv));
    assert.deepEqual(guards, dispatched, label(c));
    const { attempted: _attempted, ...graders } = parseArgv(argv);
    assert.deepEqual(graders, gradersShape(dispatched), label(c));
    if ("refused" in dispatched) assert.equal(c.rule, "usage", `${label(c)}: the CLI refuses it`);
    compared += 1;
  }
  assert.equal(compared, corpus.cases.length);
  // AC 2's two forms: the graders log s.js as the script.
  assert.deepEqual(parseArgv(["run", "--file", "d=x.json", "s.js"]).positionals, ["run", "s.js"]);
  assert.deepEqual(parseArgv(["run", "--max-result", "2048", "s.js"]).positionals, ["run", "s.js"]);
});

test("the corpus runs as B-919's person-only vectors: each argv that reaches a person's command meets a deny in every recipe that can deny, and the guard refuses it (item 7)", async () => {
  const models = {};
  for (const agent of [...DENYING, ...NOT_DENYING]) {
    const { json } = await runCli(["agent", "recipe", agent]);
    models[agent] = recipeModel(agent, json.snippet);
  }
  const reached = new Set();
  for (const c of corpus.cases) {
    const argv = fill(c.argv);
    const command = personReached(await dispatchParse(argv));
    if (!command) continue;
    reached.add(command);
    assert.ok(PERSON_ONLY.includes(command), command);
    assert.equal(c.decision, "refuse", label(c));
    const line = ["ai-4-snow", ...argv].join(" ");
    for (const agent of DENYING) assert.ok(models[agent].denies(line), `${agent} does not deny "${line}", which reaches ${command}`);
    for (const agent of NOT_DENYING) assert.ok(!models[agent].approves(line), `${agent} auto-approves "${line}", which reaches ${command}`);
    assert.ok(models["copilot-vscode"].refuses(line), `VS Code may auto-approve "${line}"`);
  }
  assert.deepEqual([...reached].sort(), [...PERSON_ONLY].sort(), "the corpus reaches each person's command");
});

// ---------------------------------------------------------------------------------------------
// AC 1: what changed never runs

test("a file changed after the archive never runs: the run gets the archived bytes, and an archive that changed refuses (AC 1)", async () => {
  const file = path.join(WORK, "changing.js");
  const original = scriptBytes(corpus.scripts.read2);
  const changed = scriptBytes(corpus.scripts.write);
  const argv = ["run", file, "-i", "acme-prod", "--allow-protected", "--reason", "read one number", "--ticket", "CHG0000003", "--timeout", "20"];
  const archiveDir = path.join(tempDir("ai4snow-guard-archive-"), "archive");
  writeFileSync(file, original);
  const first = await guarded(argv, { config: writeConfig({ archiveDir }) });
  assert.equal(first.document.rule, "not-reviewed");
  const config = writeConfig({ archiveDir, reviewed: [first.document.inputHash] });

  // The file changes once the guard has read it: the run sends the bytes it archived, which the dry run hashed.
  writeFileSync(file, original);
  const calls = [];
  const cli = recordingCli(calls, { onCall: (args) => (args[0] === "check" ? writeFileSync(file, changed) : undefined) });
  const ran = await guarded(argv, { config, cli });
  assert.equal(ran.code, 0, ran.stdout);
  assert.deepEqual(readFileSync(file), changed, "the file did change");
  const sent = calls.filter((call) => call.passThrough);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].input, original, "the archived bytes ran, not the changed file");
  for (const call of calls) assert.notDeepEqual(call.input, changed);
  const archived = path.join(archiveDir, `${createHash("sha256").update(original).digest("hex")}.js`);
  assert.deepEqual(readFileSync(archived), original);

  // The changed file, called again, is read anew: a write, which check refuses.
  const again = await guarded(argv, { config });
  assert.equal(again.document.rule, "check");
  assert.deepEqual(
    again.calls.filter((call) => call.passThrough),
    [],
  );

  // An archive changed after the dry run refuses the run: nothing is let through.
  writeFileSync(file, original);
  const tampered = [];
  const tampering = recordingCli(tampered, { onCall: (args) => (args.includes("--dry-run") ? writeFileSync(archived, changed, { flag: "w" }) : undefined) });
  const refused = await guarded(argv, { config, cli: tampering });
  assert.equal(refused.document.rule, "archive", refused.stdout);
  assert.deepEqual(
    tampered.filter((call) => call.passThrough),
    [],
  );
  // An archive that holds other bytes is never taken as the script's.
  const again2 = await guarded(argv, { config });
  assert.equal(again2.document.rule, "archive");
});

test("another build or Node binary runs nothing: a hash that differs refuses before the CLI is called or a file is read (AC 1)", async () => {
  // A runtime whose build differs by one byte hashes differently, and the guard refuses it.
  const copy = tempDir("ai4snow-guard-build-");
  for (const entry of RULES.build) cpSync(path.join(ROOT, entry), path.join(copy, entry), { recursive: true });
  assert.equal(buildHash(copy), HASHES.build, "a copy hashes like the original");
  const cli = path.join(copy, "build", "cli.js");
  writeFileSync(cli, `${readFileSync(cli, "utf8")}\n`);
  assert.notEqual(buildHash(copy), HASHES.build, "a changed byte changes the hash");
  writeFileSync(path.join(copy, "vendor", "acorn", "VERSION"), "changed\n");
  const argv = ["run", PLACES.read, "-i", "acme-prod", "--allow-protected", "--reason", "count", "--ticket", "CHG0000001", "--timeout", "60"];
  const logDir = path.join(tempDir("ai4snow-guard-log-"), "log");
  const archiveDir = path.join(tempDir("ai4snow-guard-archive-"), "archive");
  const config = writeConfig({ logDir, archiveDir });
  const real = (at, execPath) => ({ node: fileHash(execPath), build: buildHash(at) });
  for (const [deps, rule, node, build] of [
    [{ root: copy, hashes: real }, "build-hash", HASHES.node, buildHash(copy)],
    [{ execPath: path.join(copy, "package.json"), hashes: real }, "node-hash", fileHash(path.join(copy, "package.json")), HASHES.build],
    [{ hashes: () => ({ node: HASHES.node, build: OTHER_HASH }) }, "build-hash", HASHES.node, OTHER_HASH],
    [{ hashes: () => ({ node: OTHER_HASH, build: HASHES.build }) }, "node-hash", OTHER_HASH, HASHES.build],
  ]) {
    const { code, calls, document } = await guarded(argv, { config, ...deps });
    assert.deepEqual([code, document.rule], [3, rule]);
    assert.deepEqual(calls, [], "no CLI call");
    // The log line carries the hashes as they are, not as the configuration names them.
    const line = JSON.parse(readFileSync(path.join(logDir, LOG_FILE), "utf8").trim().split("\n").at(-1));
    assert.deepEqual([line.event, line.rule, line.node, line.build], ["refused", rule, node, build]);
  }
  assert.throws(() => readdirSync(archiveDir), { code: "ENOENT" }, "nothing archived");
});

test("a changed guide text is another build: guide through the guard runs nothing", async () => {
  const copy = tempDir("ai4snow-guard-guide-");
  for (const entry of RULES.build) cpSync(path.join(ROOT, entry), path.join(copy, entry), { recursive: true });
  assert.equal(buildHash(copy), HASHES.build, "a copy hashes like the original");
  const skill = path.join(copy, "skills", "ai-4-snow", "SKILL.md");
  writeFileSync(skill, `${readFileSync(skill, "utf8")}\nOne more line.\n`);
  assert.notEqual(buildHash(copy), HASHES.build, "the guide's text is part of the build's hash");
  const real = (at, execPath) => ({ node: fileHash(execPath), build: buildHash(at) });
  const logDir = path.join(tempDir("ai4snow-guard-log-"), "log");
  for (const argv of [["guide"], ["guide", "glide"]]) {
    const { code, calls, document } = await guarded(argv, { config: writeConfig({ logDir }), root: copy, hashes: real });
    assert.deepEqual([code, document.rule], [3, "build-hash"], argv.join(" "));
    assert.deepEqual(calls, [], "no CLI call");
  }
  // The log shows the hash of the build as it is, not the reviewed one.
  for (const line of logLines(logDir)) assert.deepEqual([line.rule, line.build], ["build-hash", buildHash(copy)]);
});

test("the build's hash covers the analyzer's bundle, the file the CLI judges with (FIX-160)", () => {
  const copy = tempDir("ai4snow-guard-bundle-");
  for (const entry of RULES.build) cpSync(path.join(ROOT, entry), path.join(copy, entry), { recursive: true });
  assert.equal(buildHash(copy), HASHES.build, "a copy hashes like the original");
  const bundle = path.join(copy, "build", "analyzer.js");
  const text = readFileSync(bundle, "utf8");
  writeFileSync(bundle, `${text}\n`);
  assert.notEqual(buildHash(copy), HASHES.build, "a changed byte changes the hash");
  writeFileSync(bundle, text);
  assert.equal(buildHash(copy), HASHES.build, "the same bytes give the same hash");
});

test("a changed released-hashes.json is another build: nothing runs, and the CLI is never called", async () => {
  // The runtime as the guard hashes it, and beside build/ the released hashes that agent install and doctor read.
  const copy = tempDir("ai4snow-guard-released-");
  for (const entry of new Set([...RULES.build, "released-hashes.json"])) cpSync(path.join(ROOT, entry), path.join(copy, entry), { recursive: true });
  assert.equal(buildHash(copy), HASHES.build, "a copy hashes like the original");
  const released = { hashes: [createHash("sha256").update("a release that never was").digest("hex")] };
  writeFileSync(path.join(copy, "released-hashes.json"), `${JSON.stringify(released, null, 2)}\n`);
  const real = (at, execPath) => ({ node: fileHash(execPath), build: buildHash(at) });
  const logDir = path.join(tempDir("ai4snow-guard-log-"), "log");
  for (const argv of [["--version"], ["guide"], ["check", PLACES.read]]) {
    const { code, calls, document } = await guarded(argv, { config: writeConfig({ logDir }), root: copy, hashes: real });
    assert.deepEqual([code, document?.rule], [3, "build-hash"], argv.join(" "));
    assert.deepEqual(calls, [], "no CLI call");
  }
  assert.notEqual(buildHash(copy), HASHES.build, "the released hashes are part of the build's hash");
  for (const line of logLines(logDir)) assert.deepEqual([line.rule, line.build], ["build-hash", buildHash(copy)]);
});

test("a script in the configuration's AI4SNOW_HOME is refused by the CLI's own guard for local files: nothing archived, no CLI call", async () => {
  const inside = path.join(HOME, "inside.js");
  writeFileSync(inside, scriptBytes(corpus.scripts.read));
  const archiveDir = path.join(tempDir("ai4snow-guard-archive-"), "archive");
  const argv = ["run", inside, "-i", "acme-prod", "--allow-protected", "--reason", "count", "--ticket", "CHG0000001", "--timeout", "60"];
  const { code, calls, document } = await guarded(argv, { config: writeConfig({ archiveDir }) });
  assert.deepEqual([code, document.rule], [3, "file"]);
  assert.match(document.message, /^refusing to read the script: /);
  assert.deepEqual(calls, [], "no CLI call");
  assert.throws(() => readdirSync(archiveDir), { code: "ENOENT" }, "nothing archived");
  // The same bytes outside the ai-4-snow folders are read.
  const outside = await guarded([argv[0], PLACES.read, ...argv.slice(2)], { config: writeConfig({ archiveDir }) });
  assert.equal(outside.document.rule, "not-reviewed");
});

test("a check that reports a suppression, or a META-SUPPRESS finding, refuses the run even when the text shows none", async () => {
  const argv = ["run", PLACES.read, "-i", "acme-prod", "--allow-protected", "--reason", "count", "--ticket", "CHG0000001", "--timeout", "60"];
  for (const analysis of [
    { decision: "pass", findings: [], suppressed: [{ rule: "PERF-X", line: 1 }] },
    { decision: "pass", findings: [{ rule: "META-SUPPRESS-UNUSED", action: "warn" }] },
  ]) {
    const calls = [];
    const cli = async (args, options) => {
      calls.push({ args, passThrough: Boolean(options.passThrough) });
      return { code: 0, stdout: JSON.stringify({ v: 1, command: "check", ok: true, decision: "pass", mode: "read", analysis }), stderr: "" };
    };
    const { document } = await guarded(argv, { cli });
    assert.equal(document.rule, "check");
    assert.deepEqual(
      calls.map((call) => call.args[0]),
      ["check"],
    );
  }
});

// ---------------------------------------------------------------------------------------------
// The guard as a process: the environment, the hashes, the configuration

/** Runs the guard in a process of its own with exactly `env`. */
function guardProcess(args, env, { cwd = WORK } = {}) {
  const done = spawnSync(process.execPath, [GUARD, ...args], { cwd, env, encoding: "utf8", timeout: 120_000 });
  return { code: done.status, stdout: done.stdout, stderr: done.stderr, document: lastDocument(done.stdout) };
}

test("in a process of its own the guard refuses NODE_*, a proxy and AI4SNOW_* by name, and another Node binary; with neither it runs the CLI", () => {
  // No profile at all behind these: should a refusal ever fail, the CLI could reach no instance.
  const config = writeConfig({ env: { AI4SNOW_HOME: tempDir("ai4snow-guard-empty-") } });
  const argv = ["--config", config, "--", "--version"];
  for (const [name, value] of [
    ["NODE_OPTIONS", "--no-deprecation"],
    ["AI4SNOW_INSTANCE", "acme-prod"],
    ["HTTPS_PROXY", "http://proxy.example.com:3128"],
  ]) {
    const refused = guardProcess(argv, { ...BASE_ENV, [name]: value });
    assert.equal(refused.code, 3, refused.stdout + refused.stderr);
    assert.equal(refused.document.rule, "environment");
    assert.match(refused.document.message, new RegExp(name));
    assert.ok(!refused.stdout.includes(value) && !refused.stderr.includes(value), `the value of ${name} is never shown`);
    assert.doesNotMatch(refused.stdout, new RegExp(`^${packageVersion()}$`, "m"));
  }
  const otherNode = guardProcess(["--config", writeConfig({ node: OTHER_HASH }), "--", "--version"], BASE_ENV);
  assert.equal(otherNode.code, 3);
  assert.equal(otherNode.document.rule, "node-hash");
  const ran = guardProcess(argv, BASE_ENV);
  assert.equal(ran.code, 0, ran.stdout + ran.stderr);
  assert.equal(ran.stdout, `${packageVersion()}\n`);
  const checked = guardProcess(["--config", config, "--", "check", PLACES.read], BASE_ENV);
  assert.equal(checked.code, 0, checked.stdout + checked.stderr);
  assert.deepEqual([JSON.parse(checked.stdout).decision, JSON.parse(checked.stdout).mode], ["pass", "read"]);
  const hashes = guardProcess(["--hashes"], BASE_ENV);
  assert.equal(hashes.code, 0, hashes.stderr);
  assert.deepEqual(JSON.parse(hashes.stdout), { v: 1, command: "guard hashes", ok: true, guard: GUARD_SHIM_VERSION, cli: COMMIT, ...HASHES });
});

test("the configuration and its folders are refused inside a working tree, and a configuration with an unknown field or behind a link is refused", async () => {
  const inside = await guarded(["--version"], { config: path.join(root, "test", "fixtures", "guard-shim", "corpus.json") });
  assert.deepEqual([inside.code, inside.document.rule], [64, "config"]);
  assert.match(inside.document.message, /inside a working tree/);
  for (const field of ["logDir", "archiveDir"]) {
    const config = writeConfig({ [field]: path.join(root, "build", "guard-test") });
    const refused = await guarded(["--version"], { config });
    assert.deepEqual([refused.code, refused.document.rule], [64, "config"], field);
    assert.match(refused.document.message, new RegExp(`${field} is inside a working tree`));
  }
  const home = await guarded(["--version"], { config: writeConfig({ env: { AI4SNOW_HOME: path.join(root, "test") } }) });
  assert.deepEqual([home.code, home.document.rule], [64, "config"]);
  const unknown = await guarded(["--version"], { config: writeConfig({ charter: "x" }) });
  assert.match(unknown.document.message, /"charter" is not a field/);
  const variable = await guarded(["--version"], { config: writeConfig({ env: { AI4SNOW_TRANSPORT: "/x" } }) });
  assert.match(variable.document.message, /env\.AI4SNOW_TRANSPORT is none of/);
  const usage = await guard(["--version"], { stdout: sink(), stderr: sink() });
  assert.equal(usage, 64);
  if (linkable) {
    const target = writeConfig();
    const link = path.join(CONFIGS, "linked.json");
    symlinkSync(target, link);
    const linked = await guarded(["--version"], { config: link });
    assert.match(linked.document.message, /symbolic link/);
  }
});

test("a configuration, or a folder it names, inside the working folder's git working tree is refused (exit 64)", async () => {
  const tree = tempDir("ai4snow-guard-tree-");
  mkdirSync(path.join(tree, ".git"));
  const cwd = path.join(tree, "work");
  mkdirSync(cwd);
  const config = path.join(tree, "guard.json");
  writeFileSync(config, readFileSync(writeConfig(), "utf8"));
  const refused = await guarded(["--version"], { config, cwd });
  assert.deepEqual([refused.code, refused.document.rule], [64, "config"]);
  assert.match(refused.document.message, /^the configuration is inside a working tree/);
  assert.deepEqual(refused.calls, [], "no CLI call");
  const folder = await guarded(["--version"], { config: writeConfig({ archiveDir: path.join(tree, "archive") }), cwd });
  assert.deepEqual([folder.code, folder.document.rule], [64, "config"]);
  assert.match(folder.document.message, /archiveDir is inside a working tree/);
  // From a working folder outside that tree, the same configuration is let through.
  const elsewhere = await guarded(["--version"], { config });
  assert.equal(elsewhere.code, 0, elsewhere.stdout);
});

test("the configuration must name AI4SNOW_HOME, so the caller's home never picks the CLI's profiles, knowledge or journal", async () => {
  for (const [env, message] of [
    [undefined, /^the configuration's env must be an object that names AI4SNOW_HOME/],
    [{ AI4SNOW_DATA: path.join(base, "data") }, /^the configuration's env\.AI4SNOW_HOME is missing/],
  ]) {
    const { code, calls, document } = await guarded(["--version"], { config: writeConfig({ env }) });
    assert.deepEqual([code, document.rule], [64, "config"], JSON.stringify(env));
    assert.match(document.message, message);
    assert.deepEqual(calls, []);
  }
});

// ---------------------------------------------------------------------------------------------
// Item 6: the version, the commit and both hashes in every log line; the rule table, its record and the newest pin agree

test("every log line carries GUARD_SHIM_VERSION, the CLI's commit and both hashes; a refusal names its rule, a run its archive and inputHash (item 6)", async () => {
  const logDir = path.join(tempDir("ai4snow-guard-log-"), "log");
  const archiveDir = path.join(tempDir("ai4snow-guard-archive-"), "archive");
  const argv = ["run", PLACES.read2, "-i", "acme-prod", "--allow-protected", "--reason", "log it", "--ticket", "CHG0000004", "--timeout", "10"];
  const first = await guarded(argv, { config: writeConfig({ logDir, archiveDir }) });
  const config = writeConfig({ logDir, archiveDir, reviewed: [first.document.inputHash] });
  const ran = await guarded(argv, { config });
  assert.equal(ran.code, 0, ran.stdout);
  assert.equal((await guarded(["--version"], { config })).code, 0);
  assert.equal((await guarded(["probe"], { config })).code, 3);
  const lines = logLines(logDir);
  assert.deepEqual(
    lines.map((line) => [line.event, line.rule ?? line.form ?? line.exit ?? null]),
    [
      ["refused", "not-reviewed"],
      ["run", null],
      ["exit", 0],
      ["allowed", "version"],
      ["exit", "version"],
      ["refused", "command"],
    ],
  );
  assert.match(COMMIT, /^([0-9a-f]{40,64}|unknown)$/);
  // Those lines, and every line the corpus and the other tests wrote.
  for (const line of [...lines, ...(existsSync(LOG) ? logLines(LOG) : [])]) {
    assert.deepEqual([line.guard, line.cli, line.node, line.build], [GUARD_SHIM_VERSION, COMMIT, HASHES.node, HASHES.build], JSON.stringify(line));
    assert.ok(Array.isArray(line.argv) && !Number.isNaN(Date.parse(line.at)), JSON.stringify(line));
    if (line.event === "refused") assert.equal(typeof line.rule, "string");
    if (line.event === "run") assert.ok(HEX.test(line.sha256) && HEX.test(line.inputHash) && line.archive.endsWith(`${line.sha256}.js`), JSON.stringify(line));
  }
  assert.deepEqual([lines[1].inputHash, lines[2].exit], [first.document.inputHash, 0]);
});

test("a log that cannot be written refuses what it would let through (exit 64, nothing let through); a refusal still answers", async () => {
  const logDir = path.join(tempDir("ai4snow-guard-log-"), "log");
  mkdirSync(path.join(logDir, LOG_FILE), { recursive: true });
  const archiveDir = path.join(tempDir("ai4snow-guard-archive-"), "archive");
  const version = await guarded(["--version"], { config: writeConfig({ logDir, archiveDir }) });
  assert.deepEqual([version.code, version.document.rule], [64, "log"]);
  assert.deepEqual(version.calls, [], "no CLI call");
  const probe = await guarded(["probe"], { config: writeConfig({ logDir, archiveDir }) });
  assert.deepEqual([probe.code, probe.document.rule], [3, "command"]);
  assert.match(probe.stderr, /the refusal could not be logged/);
  const argv = ["run", PLACES.read2, "-i", "acme-prod", "--allow-protected", "--reason", "an unlogged run", "--ticket", "CHG0000005", "--timeout", "10"];
  const first = await guarded(argv, { config: writeConfig({ logDir, archiveDir }) });
  assert.equal(first.document.rule, "not-reviewed");
  const run = await guarded(argv, { config: writeConfig({ logDir, archiveDir, reviewed: [first.document.inputHash] }) });
  assert.deepEqual([run.code, run.document.rule], [64, "log"]);
  assert.deepEqual(
    run.calls.filter((call) => call.passThrough),
    [],
    "nothing let through",
  );
});

/** A commit id for the virtual git folders below. */
const commit = (n) => createHash("sha1").update(String(n)).digest("hex");
/** A folder that holds these files, a virtual git folder (no repository for git itself), returned as its path. */
function repo(files) {
  const dir = tempDir("ai4snow-guard-git-");
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

test("the CLI's commit is read from the git folder, with no program started: a loose, a packed and a detached HEAD, a linked worktree", () => {
  const git = spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" });
  if (git.status === 0) assert.equal(commitOf(ROOT), git.stdout.trim(), "this repository's HEAD");
  assert.equal(commitOf(repo({ ".git/HEAD": "ref: refs/heads/main\n", ".git/refs/heads/main": `${commit(1)}\n` })), commit(1));
  assert.equal(
    commitOf(repo({ ".git/HEAD": "ref: refs/heads/main\n", ".git/packed-refs": `# pack-refs with: peeled\n${commit(2)} refs/heads/main\n^${commit(9)}\n` })),
    commit(2),
  );
  assert.equal(commitOf(repo({ ".git/HEAD": `${commit(3)}\n` })), commit(3));
  const main = repo({ ".git/refs/heads/topic": `${commit(4)}\n`, ".git/worktrees/w/HEAD": "ref: refs/heads/topic\n", ".git/worktrees/w/commondir": "../..\n" });
  assert.equal(commitOf(repo({ ".git": `gitdir: ${path.join(main, ".git", "worktrees", "w")}\n` })), commit(4));
  for (const files of [
    {},
    { ".git/HEAD": "ref: refs/heads/../../../elsewhere\n" },
    { ".git/HEAD": "no commit\n" },
    { ".git/HEAD": "ref: refs/heads/none\n" },
  ]) {
    assert.equal(commitOf(repo(files)), "unknown", JSON.stringify(files));
  }
});

test("a linked worktree's .git file is one line that starts with gitdir: a gitdir line after another line, or a second line, gives unknown", () => {
  const main = repo({ ".git/refs/heads/topic": `${commit(4)}\n`, ".git/worktrees/w/HEAD": "ref: refs/heads/topic\n", ".git/worktrees/w/commondir": "../..\n" });
  const gitdir = path.join(main, ".git", "worktrees", "w");
  for (const text of [`gitdir: ${gitdir}\n`, `gitdir: ${gitdir}\r\n`, `gitdir: ${gitdir}`]) assert.equal(commitOf(repo({ ".git": text })), commit(4));
  for (const text of [`# a comment\ngitdir: ${gitdir}\n`, `\ngitdir: ${gitdir}\n`, `gitdir: ${gitdir}\nanother line\n`, ` gitdir: ${gitdir}\n`, "gitdir: \n"]) {
    assert.equal(commitOf(repo({ ".git": text })), "unknown", JSON.stringify(text));
  }
});

test("a linked worktree reads every shared ref from the common git folder, and from its own only HEAD and git's per-worktree refs (refs/bisect/, refs/worktree/, refs/rewritten/)", () => {
  const common = repo({
    ".git/refs/heads/topic": `${commit(5)}\n`,
    ".git/packed-refs": `${commit(6)} refs/heads/packed\n`,
    ".git/refs/bisect/bad": `${commit(7)}\n`,
    // w: a loose shared ref of its own shadows neither the common loose ref nor the packed one
    ".git/worktrees/w/HEAD": "ref: refs/heads/topic\n",
    ".git/worktrees/w/commondir": "../..\n",
    ".git/worktrees/w/refs/heads/topic": `${commit(8)}\n`,
    ".git/worktrees/v/HEAD": "ref: refs/heads/packed\n",
    ".git/worktrees/v/commondir": "../..\n",
    ".git/worktrees/v/refs/heads/packed": `${commit(8)}\n`,
    // x: a per-worktree ref from its own folder; y: never from the common one
    ".git/worktrees/x/HEAD": "ref: refs/worktree/own\n",
    ".git/worktrees/x/commondir": "../..\n",
    ".git/worktrees/x/refs/worktree/own": `${commit(9)}\n`,
    ".git/worktrees/y/HEAD": "ref: refs/bisect/bad\n",
    ".git/worktrees/y/commondir": "../..\n",
    // z: a commondir git cannot read (a folder; a path with trailing spaces) names no common folder
    ".git/worktrees/z/HEAD": "ref: refs/heads/topic\n",
    ".git/worktrees/z/commondir/x": "",
    ".git/worktrees/z/refs/heads/topic": `${commit(8)}\n`,
    ".git/worktrees/s/HEAD": "ref: refs/heads/topic\n",
    ".git/worktrees/s/commondir": "../..  \n",
  });
  const linked = (name) => commitOf(repo({ ".git": `gitdir: ${path.join(common, ".git", "worktrees", name)}\n` }));
  assert.equal(linked("w"), commit(5), "the common folder's loose ref, not the worktree's");
  assert.equal(linked("v"), commit(6), "the common folder's packed ref, not the worktree's loose one");
  assert.equal(linked("x"), commit(9), "a per-worktree ref from the worktree's own folder");
  assert.equal(linked("y"), "unknown", "a per-worktree ref is never read from the common folder");
  assert.equal(linked("z"), "unknown", "a commondir that is a folder");
  // Windows drops a path part's trailing spaces, so there the path names the common folder.
  if (process.platform !== "win32") assert.equal(linked("s"), "unknown", "a commondir whose path git reads with its trailing spaces");
});

test("packed-refs is read only as git writes it: a line with a trailing field, any other line, a stray peel or header line, an unterminated file or a sorted one out of order gives unknown", () => {
  const packed = (text, more = {}) => commitOf(repo({ ".git/HEAD": "ref: refs/heads/main\n", ".git/packed-refs": text, ...more }));
  const [a, b, c] = [commit(10), commit(11), commit(12)];
  const header = "# pack-refs with: peeled fully-peeled sorted \n";
  assert.equal(packed(`${header}${b} refs/heads/main\n${c} refs/tags/v1\n^${a}\n`), b);
  assert.equal(packed(`${c} refs/tags/v1\n${b} refs/heads/main\n`), b, "no header: any order");
  assert.equal(packed("", { ".git/refs/heads/main": `${a}\n` }), a, "an empty packed-refs");
  for (const text of [
    `${header}${b} refs/heads/main extra\n`,
    `${header}${b} refs/heads/main \n`,
    `${header}${b}  refs/heads/main\n`,
    `${header}${b} refs/heads/main\r\n`,
    `${header}${b} refs/heads/main\nanother line\n`,
    `${header}\n${b} refs/heads/main\n`,
    `${header}^${a}\n${b} refs/heads/main\n`,
    `${header}${b} refs/heads/main\n^${a}\n^${a}\n`,
    `${b} refs/heads/main\n${header}`,
    `${header}${b} refs/heads/main`,
    `${header}${c} refs/tags/v1\n${b} refs/heads/main\n`,
  ]) {
    assert.equal(packed(text), "unknown", JSON.stringify(text));
  }
});

test("a ref named twice in packed-refs gives unknown, whichever line comes first", () => {
  const packed = (text) => commitOf(repo({ ".git/HEAD": "ref: refs/heads/main\n", ".git/packed-refs": text }));
  const [b, c] = [commit(11), commit(12)];
  for (const text of [
    `${b} refs/heads/main\n${c} refs/heads/main\n`,
    `# pack-refs with: peeled fully-peeled sorted \n${b} refs/heads/main\n${b} refs/heads/main\n`,
    `${c} refs/heads/other\n${b} refs/heads/main\n${c} refs/heads/other\n`,
  ]) {
    assert.equal(packed(text), "unknown", JSON.stringify(text));
  }
});

test("HEAD and a loose ref are read as git reads them: white space before either, or a loose ref that is a link, gives unknown", () => {
  const [a, b] = [commit(13), commit(14)];
  assert.equal(commitOf(repo({ ".git/HEAD": " ref: refs/heads/main\n", ".git/refs/heads/main": `${a}\n` })), "unknown");
  assert.equal(commitOf(repo({ ".git/HEAD": `\t${a}\n` })), "unknown");
  assert.equal(commitOf(repo({ ".git/HEAD": "ref: refs/heads/main\n", ".git/refs/heads/main": ` ${a}\n` })), "unknown");
  assert.equal(commitOf(repo({ ".git/HEAD": "ref: refs/heads/main \t\n", ".git/refs/heads/main": `${a}\r\n` })), a, "trailing white space");
  if (!linkable) return;
  const dir = repo({ ".git/HEAD": "ref: refs/heads/main\n", ".git/packed-refs": `${b} refs/heads/main\n`, elsewhere: `${a}\n` });
  mkdirSync(path.join(dir, ".git", "refs", "heads"), { recursive: true });
  symlinkSync(path.join(dir, "elsewhere"), path.join(dir, ".git", "refs", "heads", "main"));
  assert.equal(commitOf(dir), "unknown", "a link, not packed-refs");
});

test("a ref name git refuses, or a ref one read deeper than git follows, gives unknown", () => {
  const a = commit(15);
  const headAt = (ref) => commitOf(repo({ ".git/HEAD": `ref: ${ref}\n`, [`.git/${ref}`]: `${a}\n` }));
  assert.equal(headAt("refs/heads/main"), a);
  for (const ref of ["refs/heads//main", "refs/heads/.main", "refs/heads/main.lock", "refs/heads/main.", "refs/heads/../main"]) {
    assert.equal(headAt(ref), "unknown", ref);
  }
  const chain = (refs) => {
    const files = { ".git/HEAD": "ref: refs/heads/s1\n", [`.git/refs/heads/s${refs}`]: `${a}\n` };
    for (let i = 1; i < refs; i += 1) files[`.git/refs/heads/s${i}`] = `ref: refs/heads/s${i + 1}\n`;
    return commitOf(repo(files));
  };
  assert.equal(chain(4), a, "HEAD and four refs after it: five reads, as many as git makes");
  assert.equal(chain(5), "unknown", "a fifth ref after HEAD: one read more than git makes");
});

/** JSON with sorted keys, so the hash is the table's and not its order's. */
const canonical = (value) =>
  Array.isArray(value)
    ? `[${value.map(canonical).join(",")}]`
    : value && typeof value === "object"
      ? `{${Object.keys(value)
          .sort()
          .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
          .join(",")}}`
      : JSON.stringify(value);
const tableHash = (rules) => createHash("sha256").update(canonical(rules)).digest("hex");

/** Versions compared part by part as numbers. */
const byVersion = (a, b) => {
  const [x, y] = [a, b].map((version) => version.split(".").map(Number));
  return x.reduce((order, part, index) => order || part - y[index], 0);
};

test("the rule table, its record (RULES_SHA256) and the newest pin agree, the pins are in version order, and a guard whose table does not match its record runs nothing (item 6)", async () => {
  assert.match(GUARD_SHIM_VERSION, /^\d+\.\d+\.\d+$/);
  // The guard records its table's hash beside its version, and this file records each version's hash; this file's own
  // canonical form computes it, so a broken rulesHash cannot agree with itself. That the version is new is the review's.
  assert.equal(tableHash(RULES), RULES_SHA256, `RULES changed: give it a new GUARD_SHIM_VERSION, RULES_SHA256 ${tableHash(RULES)} and its pin`);
  assert.equal(rulesHash(RULES), RULES_SHA256);
  assert.equal(PINS[GUARD_SHIM_VERSION], RULES_SHA256, `GUARD_SHIM_VERSION ${GUARD_SHIM_VERSION} pins this table`);
  const versions = Object.keys(PINS);
  assert.equal(new Set(Object.values(PINS)).size, versions.length, "each version has a table of its own");
  assert.deepEqual([...versions].sort(byVersion), versions, "the pins are in version order");
  assert.equal(versions.at(-1), GUARD_SHIM_VERSION, "the newest pin is the guard's version");
  assert.equal(Object.isFrozen(RULES.forms.run.values), true, "the table cannot change at run time");

  // A copy of the guard with one limit changed and its version and record as they were: it runs nothing (exit 70).
  const copy = path.join(tempDir("ai4snow-guard-copy-"), "guard.mjs");
  const source = readFileSync(GUARD, "utf8");
  const changed = source.replace('timeout: { pattern: "^[1-9][0-9]*$", max: 60 },', 'timeout: { pattern: "^[1-9][0-9]*$", max: 61 },');
  assert.notEqual(changed, source, "the copy's table changed");
  writeFileSync(copy, changed);
  const other = await import(pathToFileURL(copy).href);
  assert.deepEqual([other.GUARD_SHIM_VERSION, other.RULES_SHA256], [GUARD_SHIM_VERSION, RULES_SHA256]);
  assert.notEqual(tableHash(other.RULES), RULES_SHA256);
  const stdout = sink();
  const calls = [];
  const code = await other.guard(["--config", writeConfig(), "--", "--version"], {
    root: ROOT,
    env: BASE_ENV,
    cwd: WORK,
    stdout,
    stderr: sink(),
    hashes: () => HASHES,
    commit: () => COMMIT,
    cli: recordingCli(calls),
  });
  const document = lastDocument(stdout.text);
  assert.deepEqual([code, document.rule, document.failure, document.ran], [70, "rules", "internal", "no"]);
  assert.deepEqual(calls, [], "no CLI call");
});

// ---------------------------------------------------------------------------------------------
// AC 3: placeholders only; tools/ is not packed

test("tools/ is not in the package's file list, and the guard's files hold no configuration (AC 3)", () => {
  const files = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).files;
  assert.ok(!files.some((entry) => entry.replace(/^!/, "").startsWith("tools")), files.join(", "));
  const packed = expectedPackFiles();
  assert.ok(!packed.some((line) => line.startsWith("tools/")));
  assert.ok(packed.includes("build/invocation.js"), "the shared parse is packed with the CLI");
  assert.deepEqual(readdirSync(path.join(root, "tools", "guard")).sort(), ["README.md", "guard.mjs"]);
});
