// B-919 (STORY-CLI), the CLI's seams and rows besides the story ones: CliDeps' test seams (no
// variable or option reaches them; bin.ts wires, of them, only the terminal reader and the invoked
// name, read from process.argv[1] alone (FIX-085)), `guide <topic>` over the topic files of
// skills/ai-4-snow/, `help <command>`, the kb row's flags and usage lines from their page module,
// and the run guard's call (B-948's seam).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { main } from "../../build/cli.js";
import { writeKnowledge } from "../../build/knowledge/store.js";
import { packageVersion } from "../../build/version.js";
import { cliFiles } from "../support/cli-source.mjs";
import { dataDir, FIXED_NOW, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { knowledgeFixture } from "../support/knowledge.mjs";
import { assertSchema } from "../support/schema.mjs";
import { tempDir } from "../support/tmp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (file) => readFileSync(path.join(root, file), "utf8");
const VERSION_LINE = `<!-- ai-4-snow v${packageVersion()} -->\n`;
const DAY = 86_400_000;

// ---------------------------------------------------------------------------------------------
// The sources, read as TypeScript

const parse = (file) => ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);

function visit(node, fn) {
  fn(node);
  ts.forEachChild(node, (child) => visit(child, fn));
}

/** An expression without its `as const`, `satisfies` or parentheses. */
function unwrap(node) {
  while (node && (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node))) node = node.expression;
  return node;
}

/** The initializer of a top-level `const <name>`, if the source has one. */
function findConstant(source, name) {
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const found = statement.declarationList.declarations.find((d) => ts.isIdentifier(d.name) && d.name.text === name);
    if (found) return unwrap(found.initializer);
  }
  return undefined;
}

function constant(source, name) {
  return findConstant(source, name) ?? assert.fail(`${source.fileName} has no const ${name}`);
}

/** The property names of an object literal. */
const keys = (literal) => literal.properties.map((p) => p.name?.text ?? p.name?.getText());

const SEAMS = [
  "story",
  "readSecret",
  "now",
  "sleep",
  "fs",
  "processAlive",
  "approvalKeyDir",
  "observeApproval",
  "observeInvocation",
  "historyLock",
  "invokedAs",
];
/** A name as an option or variable might spell a seam's: case, dashes and underscores aside. */
const squash = (name) => name.replace(/[-_]/g, "").toLowerCase();

/** The rows of COMMANDS in src/commands/index.ts, by name. */
function commandRows() {
  const rows = constant(parse("src/commands/index.ts"), "COMMANDS");
  assert.ok(ts.isArrayLiteralExpression(rows));
  return rows.elements.map((row) => {
    const name = row.properties.find((p) => p.name?.getText() === "name");
    assert.ok(name && ts.isStringLiteral(name.initializer), row.getText().slice(0, 80));
    return name.initializer.text;
  });
}

// ---------------------------------------------------------------------------------------------
// main() called directly: own io and deps, a fetch that fails on any request

/** A story seam whose every member fails when it is used. */
const STORY = {
  transport: { post: async () => assert.fail("the story transport was used") },
  signer: { fingerprint: async () => assert.fail("the signer was used"), sign: async () => assert.fail("the signer was used") },
  person: { readSecret: async () => assert.fail("the person was asked"), readLine: async () => assert.fail("the person was asked") },
  clock: { now: () => assert.fail("the story clock was read"), sleep: async () => assert.fail("the story clock slept") },
};

async function call(argv, { env, deps = {} }) {
  let stdout = "";
  let stderr = "";
  const requests = [];
  const io = {
    stdout: { write: (chunk) => ((stdout += chunk), true) },
    stderr: { write: (chunk) => ((stderr += chunk), true) },
    stdin: Readable.from([]),
    stdinIsTTY: false,
    stdoutIsTTY: false,
    stderrIsTTY: false,
  };
  const fetchImpl = async (url) => {
    requests.push(String(url));
    throw new Error("no request may be made");
  };
  const exit = await main(argv, io, { fetchImpl, env, platform: process.platform, ...deps });
  let json;
  try {
    json = JSON.parse(stdout);
  } catch {
    json = undefined;
  }
  return { exit, stdout, stderr, json, requests };
}

/** An env with the acme-dev profile and a build of its knowledge fixture taken at `taken`. */
function acmeDev(taken = FIXED_NOW) {
  const env = testEnv();
  writeInstance(env, "acme-dev", { host: "acme-dev.service-now.com" });
  writeKnowledge("acme-dev", "acme-dev.service-now.com", knowledgeFixture("acme-dev"), 1, dataDir(env), { now: () => new Date(taken) });
  return env;
}

// ---------------------------------------------------------------------------------------------
// guide <topic>

test("guide <topic> prints a topic file of skills/ai-4-snow with the version line (story, app, glide); guide alone prints SKILL.md", async () => {
  for (const [topic, file] of [
    ["story", "story.md"],
    ["app", "app.md"],
    ["glide", "glide-reference.md"],
  ]) {
    const { exit, stdout } = await runCli(["guide", topic]);
    assert.equal(exit, 0, topic);
    assert.equal(stdout, `${VERSION_LINE}${read(`skills/ai-4-snow/${file}`)}`, topic);
  }
  const plain = await runCli(["guide"]);
  assert.equal(plain.exit, 0);
  assert.equal(plain.stdout, `${VERSION_LINE}${read("skills/ai-4-snow/SKILL.md")}`);
});

test("a guide topic that is not one of the files next to SKILL.md exits 64, its hint listing the topics; no path is taken as typed", async () => {
  const topics = readdirSync(path.join(root, "skills", "ai-4-snow"))
    .filter((file) => file.endsWith(".md") && file !== "SKILL.md")
    .map((file) => (file === "glide-reference.md" ? "glide" : file.slice(0, -".md".length)))
    .sort();
  for (const topic of ["app", "glide", "story"]) assert.ok(topics.includes(topic), topic);
  const absolute = path.join(root, "skills", "ai-4-snow", "story.md");
  for (const topic of [
    "nope",
    "../SKILL",
    "SKILL",
    "SKILL.md",
    "glide-reference.md",
    "glide-reference",
    "story.md",
    "./story",
    "..",
    absolute,
    "",
    "constructor",
  ]) {
    const { exit, json, stdout } = await runCli(["guide", topic]);
    assert.equal(exit, 64, topic);
    assert.equal(json.failure, "usage", topic);
    assert.equal(json.message, `unknown guide topic "${topic}"`, topic);
    assert.equal(json.hint, `ai-4-snow guide [${topics.join("|")}]`, topic);
    assert.doesNotMatch(stdout, /ai-4-snow-story|^#/m, topic);
  }
});

// ---------------------------------------------------------------------------------------------
// help <command>

test("help <command> prints exactly <command> --help for every row of COMMANDS, with no request; help alone is --help; an unknown command exits 64", async () => {
  const rows = commandRows();
  for (const name of ["run", "kb", "guide", "history", "agent", "doctor"]) assert.ok(rows.includes(name), name);
  // One env: the main help names its folders.
  const env = testEnv();
  const usage = await runCli(["--help"], { env });
  for (const name of rows) {
    const instance = fakeFetch({});
    const direct = await runCli([name, "--help"], { env, fetchImpl: instance.fetchImpl });
    const routed = await runCli(["help", name], { env, fetchImpl: instance.fetchImpl });
    assert.equal(routed.exit, 0, name);
    assert.equal(routed.exit, direct.exit, name);
    assert.equal(routed.stdout, direct.stdout, name);
    assert.notEqual(routed.stdout, usage.stdout, name);
    assert.deepEqual(instance.calls, [], name);
  }
  assert.match((await runCli(["help", "run"], { env })).stdout, /^Usage: ai-4-snow run \[file\|-\] \[options\]\n/);
  assert.equal((await runCli(["help", "history", "list"], { env })).stdout, (await runCli(["history", "--help"], { env })).stdout, "later words are ignored");
  for (const argv of [["help"], ["help", "--pretty"], ["--pretty", "help"]]) {
    const { exit, stdout } = await runCli(argv, { env });
    assert.equal(exit, 0, argv.join(" "));
    assert.equal(stdout, usage.stdout, argv.join(" "));
  }
  assert.match(usage.stdout, /"ai-4-snow help <command>" lists them/);
  const unknown = await runCli(["help", "nope"], { env });
  assert.equal(unknown.exit, 64);
  assert.equal(unknown.json.failure, "usage");
  assert.equal(unknown.json.message, 'unknown command "nope"');
});

// ---------------------------------------------------------------------------------------------
// The kb row: its views' flags and usage lines come from their page module

test("kb takes its views' flags and usage lines from their page module: --diagrams is declared in diagram-views.ts, not in the CLI's own table", async () => {
  const cli = parse("src/cli/options.ts");
  const options = keys(constant(cli, "OPTIONS"));
  assert.ok(options.includes("part"), "part stays: kb table and kb page use it too");
  assert.ok(!options.includes("diagrams"), "OPTIONS declares no --diagrams");
  assert.ok(!keys(constant(cli, "OPTION_HELP")).includes("diagrams"), "OPTION_HELP has no --diagrams line");
  assert.deepEqual(keys(constant(parse("src/knowledge/pages/diagram-views.ts"), "DIAGRAM_FLAGS")), ["diagrams"]);
  const views = await import("../../build/knowledge/pages/diagram-views.js");
  assert.deepEqual(views.DIAGRAM_FLAGS?.diagrams, { type: "boolean", help: ["--diagrams", "kb logic: add a flowchart per operation (for people)"] });

  const env = acmeDev();
  const argv = ["kb", "logic", "x_acme_wo_order", "-i", "acme-dev"];
  const plain = await runCli(argv, { env });
  const drawn = await runCli([...argv, "--diagrams"], { env });
  assert.equal(plain.exit, 0, plain.stderr);
  assert.equal(drawn.exit, 0, drawn.stderr);
  assert.ok(drawn.stdout.includes("```mermaid") && !plain.stdout.includes("```mermaid"), "--diagrams adds the flowcharts");

  // `kb --help` lists the flag where it always stood; the usage and its message carry the module's lines.
  const help = await runCli(["kb", "--help"]);
  assert.match(help.stdout, /\n {2}--part <part>\[-<n>\] {5}[^\n]*\n {2}--diagrams {14}kb logic: add a flowchart per operation \(for people\)\n {2}--pretty /);
  const usage = help.stdout.split("\n")[0].replace(/^Usage: ai-4-snow /, "");
  assert.ok(usage.endsWith(` | ${views.DIAGRAM_COMMANDS.map((c) => views.DIAGRAM_USAGE[c]).join(" | ")}  [-i name]`), usage);
  const refused = await runCli(["kb", "nope", "-i", "acme-dev"], { env });
  assert.equal(refused.exit, 64);
  assert.equal(refused.json.message, `usage: ${usage}`);

  // A test page's flag, added to the module alone, is parsed, listed and handed on.
  views.DIAGRAM_FLAGS["x-test"] = { type: "string", help: ["--x-test <value>", "a test page's flag"] };
  try {
    assert.match((await runCli(["kb", "--help"])).stdout, /\n {2}--x-test <value> {8}a test page's flag\n/);
    const taken = await runCli([...argv, "--x-test", "v"], { env });
    assert.equal(taken.exit, 0, taken.stderr);
    assert.equal(taken.stdout, plain.stdout);
    assert.deepEqual(views.diagramFlags({ "x-test": "v", diagrams: true, part: "1", instance: "acme-dev" }), { diagrams: true, "x-test": "v" });
  } finally {
    delete views.DIAGRAM_FLAGS["x-test"];
  }
  assert.equal((await runCli([...argv, "--x-test", "v"], { env })).exit, 64);
});

// ---------------------------------------------------------------------------------------------
// CliDeps' seams

test("no environment variable or option reaches CliDeps' seams, and bin.ts wires, of them, only the terminal reader and the invoked name", () => {
  const cli = cliFiles().map(parse);
  const visitCli = (fn) => cli.forEach((source) => visit(source, fn));
  const deps = new Map();
  visitCli((node) => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === "CliDeps") for (const member of node.members) deps.set(member.name.getText(), member);
  });
  for (const seam of SEAMS) assert.ok(deps.get(seam)?.questionToken, `CliDeps.${seam} is an optional member`);
  assert.equal(deps.get("story").type.getText(), "StoryDeps");

  // No option is named like a seam: OPTIONS, every row's own options and the page modules' flags.
  const modules = [...cli, parse("src/knowledge/pages/diagram-views.ts")];
  const flags = keys(constant(parse("src/cli/options.ts"), "OPTIONS"));
  const before = flags.length;
  visitCli((node) => {
    if (ts.isPropertyAssignment(node) && node.name.getText() === "ownOptions") {
      const own = unwrap(node.initializer);
      const literal = ts.isIdentifier(own) ? modules.map((source) => findConstant(source, own.text)).find(Boolean) : own;
      assert.ok(literal && ts.isObjectLiteralExpression(literal), `ownOptions ${own.getText()}: read its flags in this test`);
      flags.push(...keys(literal));
    }
  });
  assert.ok(before > 20 && flags.length > before, "OPTIONS and the rows' own options are read");
  for (const flag of flags) assert.ok(!SEAMS.some((seam) => squash(seam) === squash(flag)), `--${flag} would reach a seam`);

  // The CLI never writes into the deps it is given, and no seam-named value comes from env, parsed values, OPTIONS or process.
  const writes = [];
  const tainted = [];
  visitCli((node) => {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      if (/\bdeps\b/.test(node.left.getText())) writes.push(node.getText());
    }
    if (ts.isCallExpression(node) && node.expression.getText() === "Object.assign" && /\bdeps\b/.test(node.arguments[0]?.getText() ?? "")) {
      writes.push(node.getText());
    }
    if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && SEAMS.includes(node.name.getText())) {
      const value = ts.isShorthandPropertyAssignment(node) ? node.name : node.initializer;
      if (/\b(env|values|OPTIONS|process)\b/.test(value.getText())) tainted.push(node.getText());
    }
  });
  assert.deepEqual(writes, []);
  assert.deepEqual(tainted, []);

  // bin.ts: the deps it hands main() are exactly these; the seams among them are the terminal reader and the invoked name.
  let given;
  let invoked;
  visit(parse("src/bin.ts"), (node) => {
    if (ts.isCallExpression(node) && node.expression.getText() === "main") given = node.arguments[2];
    if (ts.isFunctionDeclaration(node) && node.name?.text === "invokedAs") invoked = node;
  });
  assert.ok(given && ts.isObjectLiteralExpression(given), "bin.ts calls main() with an object literal");
  const wired = new Map(given.properties.map((p) => [p.name.getText(), p.initializer.getText()]));
  assert.deepEqual([...wired.keys()].sort(), ["env", "execArgv", "fetchImpl", "invokedAs", "platform", "readSecret", "signal"]);
  assert.match(wired.get("fetchImpl"), /^process\.env\.AI4SNOW_TRANSPORT === "fetch" \?/);
  assert.deepEqual(
    ["env", "platform", "signal", "execArgv"].map((key) => wired.get(key)),
    ["process.env", "process.platform", "interrupt.signal", "process.execArgv"],
  );
  assert.equal(
    wired.get("readSecret"),
    '(prompt, options) => import("./approval/passphrase.js").then(({ readPassphrase }) => readPassphrase(prompt, options))',
  );
  // FIX-085: the invoked name comes from the file the shell ran, never from a variable.
  assert.equal(wired.get("invokedAs"), "invokedAs(process.argv[1])");
  assert.ok(invoked, "bin.ts declares invokedAs");
  assert.doesNotMatch(invoked.getText(), /\benv\b|process\.(argv|env|execArgv)/, "invokedAs reads only its argument and its own file");
  // Loaded on first use only: neither bin.js nor any file of the CLI imports the story or approval modules at start-up.
  for (const file of ["build/bin.js", ...cliFiles().map((name) => name.replace(/^src\/(.*)\.ts$/, "build/$1.js"))])
    assert.doesNotMatch(read(file), /^import [^;]*from "\.{1,2}\/(story|approval)\//m, file);
});

test("main() without a clock takes Date.now, resolved once, so every handler still sees a function", async () => {
  const env = acmeDev(Date.now() - 3 * DAY - 60_000);
  const { exit, json, stderr } = await call(["kb", "status", "-i", "acme-dev"], { env });
  assert.equal(exit, 0, stderr);
  assert.equal(json.status, "ready");
  assert.equal(json.ageDays, 3);
});

// ---------------------------------------------------------------------------------------------
// The run guard's call (B-948's seam)

test("with a story seam, run refuses not-built B-948 before any request on every path; without one, the same run is sent", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  writeInstance(env, "prod", { protected: true });
  const script = path.join(tempDir("ai4snow-seams-"), "q.js");
  writeFileSync(script, "return 1;");
  for (const argv of [
    ["run", script, "-i", "dev"],
    ["run", script, "-i", "dev", "--dry-run"],
    ["run", script, "-i", "dev", "--write", "--reason", "the user asked for it"],
    ["run", "-i", "dev", "--raw", "--no-history", "--force"],
    ["run", script, "-i", "prod", "--allow-protected", "--reason", "the user confirmed in chat", "--ticket", "CHG0000001"],
  ]) {
    const label = argv.slice(2).join(" ");
    const { exit, json, requests, stderr } = await call(argv, { env, deps: { now: () => FIXED_NOW, story: STORY } });
    assert.equal(exit, 3, label);
    assert.deepEqual(requests, [], label);
    const { v, command, ok, failure, message, reason, notBuilt, ran } = json;
    assert.deepEqual(
      { v, command, ok, failure, message, reason, notBuilt, ran },
      {
        v: 1,
        command: "run",
        ok: false,
        failure: "precondition",
        message: "not built yet: B-948 fills the frame guard of run",
        reason: "not-built",
        notBuilt: "B-948",
        ran: "no",
      },
      label,
    );
    assert.match(stderr, /ai-4-snow: not built yet: B-948 fills the frame guard of run/, label);
    assert.match(json.next, /^the frame guard of run is not built yet \(B-948\)/, label);
    assertSchema(json, exit);
  }
  assert.equal(existsSync(path.join(dataDir(env), "history")), false, "nothing was journaled");

  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const sent = await runCli(["run", script, "-i", "dev"], { env, fetchImpl: instance.fetchImpl });
  assert.equal(sent.exit, 0, sent.stderr);
  assert.deepEqual(instance.log(), ["POST login.do", "GET sys.scripts.do", "POST sys.scripts.do", "GET logout.do"]);
});
