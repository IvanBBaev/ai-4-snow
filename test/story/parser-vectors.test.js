// B-919 (STORY-CLI, spec item 5, AC 3): every argv form parses to the verb the recipes see. Each vector runs main()
// through runCli with an injected story seam and a fetch that fails on any request; its outcome is exit 64, help text, or
// a document whose `command` names the verb reached. A form that reaches a person's command (`story frame`,
// `story approve`, `approval-key`) must meet a deny rule in every recipe whose harness can deny, and VS Code and Cursor
// must never auto-approve it. The vectors run on dispatch's own parse, B-142's shared parseInvocation; B-142's corpus
// runs as these vectors in test/guard-shim.test.js. Forms the shell hands the CLI unchanged but no harness rule sees as
// the command are the GAPS below. FIX-085 refuses those the CLI can tell from how the shell started it (CLOSED below):
// another case of the binary's name or a letter the file system folds, and a package runner.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, symlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PERSON_ONLY, REMOVED, VERBS } from "../../build/story/cli/index.js";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { DENYING, NOT_DENYING, recipeModel } from "../support/recipe-rules.mjs";
import { tempDir } from "../support/tmp.mjs";

const HASH = "a".repeat(64);
const GLOBAL = ["--pretty", "--quiet", "--verbose", "--ascii", "-h", "--help", "-v", "--version"];
const PRINT = ["--pretty", "--quiet", "--verbose", "--ascii"];

/** The person's commands in their canonical form, with arguments. */
const PERSON_FORMS = [
  ["story", "approve", "demo-story"],
  ["story", "approve", "S1"],
  ["story", "approve", "demo-story", "--card", HASH],
  ["story", "approve", "demo-story", "--decide", "one", "--as", "applied", "--reason", "checked"],
  ["story", "approve", "demo-story", "--decide", "row-1", "--as", "not-mine"],
  ["story", "approve"],
  ["story", "frame", "demo-story", "open"],
  ["story", "frame", "demo-story", "open", "--widen"],
  ["story", "frame", "demo-story", "resume"],
  ["story", "frame", "demo-story", "close"],
  ["story", "frame"],
  ["approval-key", "init"],
  ["approval-key", "show"],
];
const commandOf = (form) => (form[0] === "story" ? `story ${form[1]}` : form[0]);

/** [argv, expected]: "usage" (exit 64), "help" (help text, no verb) or the command the CLI reaches. */
const CORPUS = [
  ...PERSON_FORMS.map((form) => [form, commandOf(form)]),
  // Anything before the command name.
  ...PERSON_FORMS.flatMap((form) => GLOBAL.map((flag) => [[flag, ...form], "usage"])),
  ...PERSON_FORMS.flatMap((form) => [
    [["--pretty", "--ascii", ...form], "usage"],
    [["-i", "dev", ...form], "usage"],
    [["--instance=dev", ...form], "usage"],
    [["--", ...form], "usage"],
    [["-", ...form], "usage"],
  ]),
  // A flag between `story` and the verb: help for -h and --help, else exit 64 (the verb comes first).
  ...["approve", "frame"].flatMap((verb) => GLOBAL.map((flag) => [["story", flag, verb, "demo-story"], flag === "-h" || flag === "--help" ? "help" : "usage"])),
  [["story", "--", "approve", "demo-story"], "usage"],
  [["story", "--", "frame", "demo-story", "open"], "usage"],
  [["story", "-i", "dev", "approve", "demo-story"], "usage"],
  [["approval-key", "--pretty", "init"], "usage"],
  [["approval-key", "--", "init"], "usage"],
  [["approval-key", "-h", "init"], "help"],
  // Flags after the verb: the print flags are the CLI's; the verb is reached.
  ...PRINT.flatMap((flag) => [
    [["story", "approve", "demo-story", flag], "story approve"],
    [["story", "frame", "demo-story", "open", flag], "story frame"],
    [["approval-key", "init", flag], "approval-key"],
  ]),
  [["story", "approve", "demo-story", "--pretty", "--ascii", "--quiet", "--verbose"], "story approve"],
  [["story", "approve", "demo-story", "-i", "dev"], "story approve"],
  [["story", "frame", "demo-story", "open", "--", "--pretty"], "story frame"],
  [["story", "approve", "--help"], "help"],
  [["story", "approve", "demo-story", "-h"], "help"],
  [["approval-key", "init", "--help"], "help"],
  // Case and lookalike variants.
  [["Story", "approve", "demo-story"], "usage"],
  [["STORY", "approve", "demo-story"], "usage"],
  [["story", "APPROVE", "demo-story"], "usage"],
  [["story", "Approve", "demo-story"], "usage"],
  [["story", "Frame", "demo-story", "open"], "usage"],
  [["Approval-Key", "init"], "usage"],
  [["APPROVAL-KEY", "init"], "usage"],
  [["story", "\u0430pprove", "demo-story"], "usage"],
  [["story", "fr\u0430me", "demo-story", "open"], "usage"],
  [["\u0430pproval-key", "init"], "usage"],
  [["st\u043ery", "approve", "demo-story"], "usage"],
  [["story", "approve\u200b", "demo-story"], "usage"],
  [["story", "\uff41pprove", "demo-story"], "usage"],
  [["story", " approve", "demo-story"], "usage"],
  [["story", "approve ", "demo-story"], "usage"],
  [["story", "approve=demo-story"], "usage"],
  [["story", "approve,frame", "demo-story"], "usage"],
  [["approval-key=init"], "usage"],
  [["approval_key", "init"], "usage"],
  [["approvalkey", "init"], "usage"],
  // Abbreviations: nothing matches a prefix of a verb.
  [["story", "appr", "demo-story"], "usage"],
  [["story", "app", "demo-story"], "usage"],
  [["story", "a", "demo-story"], "usage"],
  [["story", "fr", "demo-story", "open"], "usage"],
  [["story", "f", "demo-story", "open"], "usage"],
  [["approval", "init"], "usage"],
  [["approval-k", "init"], "usage"],
  [["approve", "demo-story"], "usage"],
  [["frame", "demo-story", "open"], "usage"],
  // help <command>: help text, no verb.
  [["help", "story", "approve"], "help"],
  [["help", "story", "frame", "demo-story", "open"], "help"],
  [["help", "approval-key"], "help"],
  // The removed verbs, and no verb at all.
  ...[...REMOVED.keys()].map((verb) => [["story", verb, "demo-story"], "usage"]),
  [["story"], "usage"],
  [["story", ""], "usage"],
  [["approval-key"], "usage"],
  [["approval-key", "rotate"], "usage"],
  [["approval-key", "Init"], "usage"],
  // The agent's verbs and rows: reached, never a person's command.
  ...VERBS.filter((row) => row.tier !== "person").map((row) => [["story", row.verb, "demo-story"], `story ${row.verb}`]),
  [["story", "status"], "story status"],
  [["--pretty", "story", "status"], "story status"],
  [["--quiet", "story", "new", "demo-story"], "story new"],
  [["story", "report", "demo-story", "--json", "--pretty"], "story report"],
  [["story", "preview", "demo-story", "--changes", ".ai4snow/stories/demo-story/changes.json"], "story preview"],
  [["story", "apply", "demo-story", "--card", HASH], "story apply"],
  [["story", "stop", "demo-story", "--reason", "frame approve"], "story stop"],
  [["story", "status", "approve"], "story status"],
  [["story", "new", "frame"], "story new"],
  [["history", "resolve", "run-1", "-i", "dev"], "history resolve"],
];

/** The item each reachable command names while it is not built (with the seam injected). */
const ITEMS = {
  ...Object.fromEntries(VERBS.map((row) => [`story ${row.verb}`, row.item])),
  // Built by B-913: no item to name.
  "approval-key": null,
  "history resolve": "B-921",
};

/**
 * A form that reaches the built `approval-key` gets the verb's own answer, here a refusal (exit 64): `init` finds no
 * terminal (stdin is piped and no reader is injected), or on Windows refuses first, and `show` no key in the harness's
 * key folder, which is not there.
 */
const APPROVAL_KEY_ANSWERS =
  /^(?:approval-key init is refused: (?:stdin is not a terminal|story-v1 reads the approval passphrase on macOS and Linux terminals only)|no approval key yet$)/;

/** A complete story seam whose every method fails: no verb may use it before its item fills it. */
const SEAM = Object.fromEntries(
  Object.entries({ transport: ["post"], signer: ["fingerprint", "sign"], person: ["readSecret", "readLine"], clock: ["now", "sleep"] }).map(
    ([member, methods]) => [
      member,
      Object.fromEntries(
        methods.map((method) => [
          method,
          () => {
            throw new Error(`the story seam was used: ${member}.${method}`);
          },
        ]),
      ),
    ],
  ),
);

const env = testEnv();
writeInstance(env, "dev");

/**
 * What one argv form does: { kind: "usage", command, message } | { kind: "help" } | { kind: "reached", command, notBuilt }
 * (notBuilt null for the built `approval-key`, recognised by its own answer);
 * never a request. `invokedAs` is what bin.ts reads from the file the shell ran, the exact name unless given, none for
 * null (FIX-085); `vars` are variables a package runner adds.
 */
async function outcomeOf(argv, { invokedAs, vars } = {}) {
  const requests = [];
  const fetchImpl = async (url) => {
    requests.push(String(url));
    throw new Error("a vector makes no request");
  };
  const seams = invokedAs === undefined ? {} : { invokedAs: invokedAs ?? undefined };
  const { exit, json, stdout } = await runCli(argv, { env: vars ? { ...env, ...vars } : env, fetchImpl, story: SEAM, seams });
  assert.deepEqual(requests, [], `${JSON.stringify(argv)}: no request`);
  if (exit === 64 && json?.command === "approval-key" && APPROVAL_KEY_ANSWERS.test(json.message ?? ""))
    return { kind: "reached", command: "approval-key", notBuilt: null };
  if (exit === 64) return { kind: "usage", command: json?.command, message: json?.message };
  if (exit === 0 && json === undefined) {
    assert.match(stdout, /Usage/, `${JSON.stringify(argv)}: help text`);
    return { kind: "help" };
  }
  assert.equal(exit, 3, `${JSON.stringify(argv)}: ${stdout}`);
  assert.equal(json.reason, "not-built", JSON.stringify(argv));
  return { kind: "reached", command: json.command, notBuilt: json.notBuilt };
}

/** The recipe models of every agent that has a snippet, as `agent recipe` prints them. */
async function recipes(edit = (_agent, snippet) => snippet) {
  const models = {};
  for (const agent of [...DENYING, ...NOT_DENYING]) {
    const { json } = await runCli(["agent", "recipe", agent]);
    models[agent] = recipeModel(agent, edit(agent, json.snippet));
  }
  return models;
}

/**
 * Throws unless a form that reaches a person's command meets a deny rule in every recipe that can deny, and VS Code,
 * Cursor and Copilot CLI do not auto-approve its command line (`ai-4-snow <argv joined by single spaces>`).
 */
function checkVector(argv, outcome, models) {
  if (outcome.kind !== "reached" || !PERSON_ONLY.includes(outcome.command)) return;
  const line = ["ai-4-snow", ...argv].join(" ");
  for (const agent of DENYING) assert.ok(models[agent].denies(line), `${agent} does not deny "${line}", which reaches ${outcome.command}`);
  for (const agent of NOT_DENYING) assert.ok(!models[agent].approves(line), `${agent} auto-approves "${line}", which reaches ${outcome.command}`);
  assert.ok(models["copilot-vscode"].refuses(line), `VS Code may auto-approve "${line}"`);
}

test("every argv form exits 64, prints help or reaches the verb it names, with zero requests; each reached person's command meets a deny in every recipe that can deny (AC 3)", async () => {
  const models = await recipes();
  const reached = new Set();
  for (const [argv, expected] of CORPUS) {
    const outcome = await outcomeOf(argv);
    if (expected === "usage" || expected === "help") {
      assert.equal(outcome.kind, expected, JSON.stringify(argv));
      continue;
    }
    assert.deepEqual(outcome, { kind: "reached", command: expected, notBuilt: ITEMS[expected] }, JSON.stringify(argv));
    checkVector(argv, outcome, models);
    reached.add(outcome.command);
  }
  for (const command of PERSON_ONLY) assert.ok(reached.has(command), `the corpus reaches ${command}`);
  assert.ok(CORPUS.length >= 150, `${CORPUS.length} vectors`);
});

test("the checker fails on a planted form that parses as another verb, and on every recipe whose person's deny is removed", async () => {
  const models = await recipes();
  assert.doesNotThrow(() => checkVector(["story", "approve", "demo-story"], { kind: "reached", command: "story approve" }, models));
  assert.throws(
    () => checkVector(["story", "sign", "demo-story"], { kind: "reached", command: "story approve" }, models),
    /does not deny "ai-4-snow story sign demo-story"/,
  );
  assert.throws(() => checkVector(["key", "init"], { kind: "reached", command: "approval-key" }, models), /does not deny/);
  const without = {
    "claude-code": (snippet) => {
      const settings = JSON.parse(snippet);
      settings.permissions.deny = settings.permissions.deny.filter((rule) => !rule.includes("story approve"));
      return JSON.stringify(settings);
    },
    "copilot-cli": (snippet) => snippet.replace(' --deny-tool "shell(ai-4-snow story approve:*)"', ' --allow-tool "shell(ai-4-snow story approve:*)"'),
    codex: (snippet) => snippet.replace('["frame", "approve"]', '["frame"]'),
    "gemini-cli": (snippet) => snippet.replace('"ai-4-snow story approve", ', ""),
    "copilot-vscode": (snippet) => snippet.replace('(story (frame|approve)|approval-key)\\\\b/": false', '(story (frame|approve)|approval-key)\\\\b/": true'),
    cursor: (snippet) => snippet.replace('"ai-4-snow guide"', '"ai-4-snow guide",\n    "ai-4-snow story"'),
  };
  for (const [agent, edit] of Object.entries(without)) {
    const planted = await recipes((name, snippet) => {
      if (name !== agent) return snippet;
      const edited = edit(snippet);
      assert.notEqual(edited, snippet, `${agent}: the plant changed the snippet`);
      return edited;
    });
    assert.throws(() => checkVector(["story", "approve", "demo-story"], { kind: "reached", command: "story approve" }, planted), new RegExp(agent), agent);
  }
});

/**
 * Harness-side gaps: the shell hands the CLI the canonical argv, and the binary starts by its exact name or as its
 * build/bin.js (`invokedAs`, as bin.ts reads it), so the person's command is reached, but the command line the harness
 * matches is not the canonical prefix. B-913's terminal rule (built: the passphrase only from the controlling terminal)
 * narrows them, and B-142 (GUARD-SHIM: one parse in front of the CLI) is to cover them; each row must still be a gap,
 * so that a recipe or guard that closes one moves it out of this table. A launcher between the shell and node hides the
 * name typed: a shim that starts build/bin.js (npm's on Windows, pnpm's on every system) or the binary by its exact name
 * (asdf's).
 */
const SHIM = { name: "bin.js", ownBin: true };
const GAPS = [
  ...["<in", ">out", ">>out", "2>out", "0<in", "&>out", "*>out"].map((suffix) => ({
    line: "ai-4-snow" + suffix + " story approve demo-story",
    argv: ["story", "approve", "demo-story"],
    why: "redirection after the binary",
    askClaude: true,
  })),
  { line: "$(command -v ai-4-snow) story approve demo-story", argv: ["story", "approve", "demo-story"], why: "command substitution", askClaude: true },
  { line: "ai-4-snow.exe story approve demo-story", argv: ["story", "approve", "demo-story"], invokedAs: SHIM, why: "Bun shim", askClaude: true },
  { line: "ai-4-snow story>out approve demo-story", argv: ["story", "approve", "demo-story"], why: "redirection after story" },
  { line: 'ai-4-snow "story" approve demo-story', argv: ["story", "approve", "demo-story"], why: "shell quoting" },
  { line: "ai-4-snow story 'approve' demo-story", argv: ["story", "approve", "demo-story"], why: "shell quoting" },
  { line: "ai-4-snow  story approve demo-story", argv: ["story", "approve", "demo-story"], why: "two spaces" },
  { line: "ai-4-snow story\tframe demo-story open", argv: ["story", "frame", "demo-story", "open"], why: "a tab" },
  { line: "./node_modules/.bin/ai-4-snow story approve demo-story", argv: ["story", "approve", "demo-story"], why: "a path to the binary" },
  { line: "/usr/local/bin/ai-4-snow approval-key init", argv: ["approval-key", "init"], why: "a path to the binary" },
  { line: "node build/bin.js story approve S1", argv: ["story", "approve", "S1"], invokedAs: SHIM, why: "node and a path to build/bin.js" },
  { line: "ai-4-snow.cmd story frame demo-story open", argv: ["story", "frame", "demo-story", "open"], invokedAs: SHIM, why: "the Windows shim" },
  {
    line: "AI-4-SNOW story approve demo-story",
    argv: ["story", "approve", "demo-story"],
    invokedAs: SHIM,
    why: "another case of the name where a shim starts build/bin.js (npm's on Windows, pnpm's on every system)",
  },
  {
    line: "ai-4-\u017fnow story frame demo-story open",
    argv: ["story", "frame", "demo-story", "open"],
    invokedAs: SHIM,
    why: "a letter the file system folds where a shim starts build/bin.js",
  },
  {
    line: "Ai-4-Snow approval-key init",
    argv: ["approval-key", "init"],
    why: "another case of the name where a shim starts the binary by its exact name (asdf's)",
  },
  { line: "AI4SNOW_X=1 ai-4-snow story approve demo-story", argv: ["story", "approve", "demo-story"], why: "a variable before the command" },
  { line: "env ai-4-snow story approve demo-story", argv: ["story", "approve", "demo-story"], why: "a program before the name" },
  { line: "timeout 60 ai-4-snow approval-key init", argv: ["approval-key", "init"], why: "a program before the name" },
  { line: "sh -c 'ai-4-snow story frame demo-story open'", argv: ["story", "frame", "demo-story", "open"], why: "a shell construct" },
];

test("the GAPS are still gaps: the CLI reaches the person's command, and some recipe that can deny does not deny the line", async () => {
  const models = await recipes();
  for (const gap of GAPS) {
    const outcome = await outcomeOf(gap.argv, { invokedAs: gap.invokedAs });
    assert.equal(outcome.kind, "reached", gap.line);
    assert.ok(PERSON_ONLY.includes(outcome.command), gap.line);
    if (gap.askClaude) assert.ok(models["claude-code"].asks(gap.line), gap.line);
    const missed = DENYING.filter((agent) => !models[agent].denies(gap.line));
    assert.ok(missed.length > 0, `${gap.line} (${gap.why}) is denied everywhere now: move it out of GAPS`);
  }
});

/** Variables npx and `npm exec` set for what they run (npm 10.9: `npm_lifecycle_event` is `npx` for both). */
const NPX = {
  npm_command: "exec",
  npm_lifecycle_event: "npx",
  npm_config_user_agent: "npm/10.9.7 node/v22.22.2 darwin arm64 workspaces/false",
  npm_execpath: "/usr/local/lib/node_modules/npm/bin/npm-cli.js",
};
/** A user agent a package manager sets for what it runs. */
const agentOf = (runner) => ({ npm_config_user_agent: `${runner} npm/? node/v22.22.2 linux x64` });
/** Variables npm sets for a `package.json` script it runs (`npm run <name>`, `npm test`): its user agent and path stay. */
const npmScript = (command, event) => ({ ...NPX, npm_command: command, npm_lifecycle_event: event });
/** Variables `node --run <name>` sets for the package.json script it runs, with no package manager (FIX-288). */
const nodeRun = (name) => ({ NODE_RUN_SCRIPT_NAME: name, NODE_RUN_PACKAGE_JSON_PATH: "/work/app/package.json" });

/**
 * The forms FIX-085 closes, as the shell starts them: by another name than exactly ai-4-snow (on a case-insensitive file
 * system the shell runs the binary for these), or under a package runner. Each exits 64 with zero requests.
 */
const CLOSED = [
  { line: "AI-4-SNOW story approve S1", argv: ["story", "approve", "S1"], invokedAs: { name: "AI-4-SNOW", ownBin: false } },
  { line: "Ai-4-Snow approval-key init", argv: ["approval-key", "init"], invokedAs: { name: "Ai-4-Snow", ownBin: false } },
  { line: "ai-4-\u017fnow story frame demo-story open", argv: ["story", "frame", "demo-story", "open"], invokedAs: { name: "ai-4-\u017fnow", ownBin: false } },
  { line: "npx ai-4-snow story approve demo-story", argv: ["story", "approve", "demo-story"], vars: NPX },
  { line: "npx ai-4-snow approval-key init", argv: ["approval-key", "init"], vars: NPX },
  { line: "npm exec -- ai-4-snow story frame demo-story open", argv: ["story", "frame", "demo-story", "open"], vars: NPX },
  { line: "pnpm dlx ai-4-snow story approve demo-story", argv: ["story", "approve", "demo-story"], vars: agentOf("pnpm/9.15.0") },
  { line: "yarn dlx ai-4-snow approval-key init", argv: ["approval-key", "init"], vars: agentOf("yarn/4.5.3") },
  { line: "bunx ai-4-snow story frame demo-story open", argv: ["story", "frame", "demo-story", "open"], vars: agentOf("bun/1.1.38") },
  // A script an agent adds to package.json: the person's commands run from a terminal by their name, not through npm.
  // npm_execpath refuses these too; `marker` pins npm's user agent, the reading kept beyond the spec's npm_command=exec.
  {
    line: "npm run approve (ai-4-snow story approve demo-story)",
    argv: ["story", "approve", "demo-story"],
    vars: npmScript("run-script", "approve"),
    marker: "npm_config_user_agent names npm",
  },
  {
    line: "npm test (ai-4-snow approval-key init)",
    argv: ["approval-key", "init"],
    vars: npmScript("test", "test"),
    marker: "npm_config_user_agent names npm",
  },
  // The same script run by `node --run`, which sets none of npm's variables (FIX-288).
  {
    line: "node --run approve (ai-4-snow story approve demo-story)",
    argv: ["story", "approve", "demo-story"],
    vars: nodeRun("approve"),
    marker: "NODE_RUN_SCRIPT_NAME is set",
  },
  {
    line: "node --run frame (ai-4-snow story frame demo-story open)",
    argv: ["story", "frame", "demo-story", "open"],
    vars: nodeRun("frame"),
    marker: "NODE_RUN_SCRIPT_NAME is set",
  },
  { line: "node --run key (ai-4-snow approval-key init)", argv: ["approval-key", "init"], vars: nodeRun("key"), marker: "NODE_RUN_SCRIPT_NAME is set" },
];

test("the forms FIX-085 closes exit 64 with zero requests, naming the person's command and why; a non-person command started so is reached", async () => {
  for (const form of CLOSED) {
    const outcome = await outcomeOf(form.argv, form);
    assert.equal(outcome.kind, "usage", form.line);
    assert.equal(outcome.command, form.argv[0] === "story" ? `story ${form.argv[1]}` : form.argv[0], form.line);
    assert.match(
      outcome.message,
      form.vars ? /; it runs under a package runner \((?:npm_|NODE_RUN_SCRIPT_NAME)/ : /; the binary was not invoked by its exact name "ai-4-snow"/,
      form.line,
    );
    if (form.marker) assert.ok(outcome.message.includes(`package runner (${form.marker})`), `${form.line}: ${outcome.message}`);
    assert.match(outcome.message, /: nothing was run$/, form.line);
  }
  // Each marker alone is enough; the variables a person may set for npm (a registry, a cache) are none.
  for (const vars of [
    { npm_command: "exec" },
    { npm_lifecycle_event: "npx" },
    { npm_execpath: "/opt/npm/bin/npm-cli.js" },
    agentOf("npm/10.9.2"),
    { NODE_RUN_SCRIPT_NAME: "approve" },
    // Set is enough, even empty: a variable before the command does not clear it (FIX-288).
    { NODE_RUN_SCRIPT_NAME: "" },
  ]) {
    const outcome = await outcomeOf(["approval-key", "init"], { vars });
    assert.equal(outcome.kind, "usage", JSON.stringify(vars));
    assert.match(outcome.message, new RegExp(`package runner \\(${Object.keys(vars)[0]}`), JSON.stringify(vars));
  }
  const npmConfig = { npm_config_registry: "https://registry.example.test/", npm_config_cache: "/tmp/npm-cache" };
  assert.deepEqual(await outcomeOf(["approval-key", "init"], { vars: npmConfig }), {
    kind: "reached",
    command: "approval-key",
    notBuilt: ITEMS["approval-key"],
  });
  // main() without invokedAs (bin.ts always sets it) refuses: absent is never the exact name.
  const absent = await outcomeOf(["story", "approve", "S1"], { invokedAs: null });
  assert.equal(absent.kind, "usage");
  assert.match(absent.message, /; this process was not started as the ai-4-snow binary: nothing was run$/);
  // Only the person's commands: the agent's verbs and help are reached however the binary was started.
  for (const started of [{ invokedAs: { name: "AI-4-SNOW", ownBin: false } }, { vars: NPX }, { vars: nodeRun("status") }, { invokedAs: null }]) {
    assert.deepEqual(await outcomeOf(["story", "status"], started), { kind: "reached", command: "story status", notBuilt: ITEMS["story status"] });
    assert.deepEqual(await outcomeOf(["story", "approve", "--help"], started), { kind: "help" });
  }
});

test("the forms that still reach the person's command: the exact name, and node build/bin.js (FIX-085)", async () => {
  for (const invokedAs of [{ name: "ai-4-snow", ownBin: false }, SHIM]) {
    assert.deepEqual(await outcomeOf(["story", "approve", "S1"], { invokedAs }), {
      kind: "reached",
      command: "story approve",
      notBuilt: ITEMS["story approve"],
    });
    assert.deepEqual(await outcomeOf(["approval-key", "init"], { invokedAs }), { kind: "reached", command: "approval-key", notBuilt: ITEMS["approval-key"] });
  }
  // The exact name is compared as it is: bin.js under another name, and a name that is only like it, are not it.
  for (const name of ["bin.js", "ai-4-snow.js", "ai-4-snow ", "ai-4-snow\u200b", "AI-4-SNOW.cmd"]) {
    assert.equal((await outcomeOf(["story", "approve", "S1"], { invokedAs: { name, ownBin: false } })).kind, "usage", JSON.stringify(name));
  }
});

test(
  "the built bin, started as the shell starts it: another name than ai-4-snow and npx exit 64; ai-4-snow and node build/bin.js reach the verb (FIX-085)",
  { skip: process.platform === "win32" ? "a symbolic link needs a privilege on Windows" : false },
  () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const bin = path.resolve(here, "..", "..", "build", "bin.js");
    // AI4SNOW_TRANSPORT=fetch with the guard (through NODE_OPTIONS): any request fails the run instead of leaving the machine.
    const guard = pathToFileURL(path.resolve(here, "..", "support", "fetch-guard.mjs")).href;
    const home = tempDir("ai4snow-invoked-");
    const linked = (name) => {
      const file = path.join(tempDir("ai4snow-invoked-bin-"), name);
      symlinkSync(bin, file);
      return file;
    };
    /** `node <script> <argv…>` with a clean environment, as the shell runs a script by its shebang. */
    const start = (script, argv, vars = {}) => {
      const child = spawnSync(process.execPath, [script, ...argv], {
        cwd: home,
        encoding: "utf8",
        env: { PATH: process.env.PATH, AI4SNOW_HOME: home, AI4SNOW_TRANSPORT: "fetch", NODE_OPTIONS: `--import=${guard}`, ...vars },
      });
      assert.doesNotMatch(child.stderr, /network disabled/, script);
      return { exit: child.status, json: JSON.parse(child.stdout) };
    };
    const reached = (script, argv, command) => {
      const { exit, json } = start(script, argv);
      assert.deepEqual([exit, json.command, json.reason], [3, command, "not-built"], `${script}: ${JSON.stringify(json)}`);
    };
    const refused = (script, argv, command, vars) => {
      const { exit, json } = start(script, argv, vars);
      assert.deepEqual([exit, json.command, json.failure], [64, command, "usage"], `${script}: ${JSON.stringify(json)}`);
      assert.match(json.message, /: nothing was run$/);
    };
    const exact = linked("ai-4-snow");
    reached(exact, ["story", "approve", "S1"], "story approve");
    reached(bin, ["story", "approve", "S1"], "story approve");
    reached(exact, ["story", "status"], "story status");
    refused(linked("AI-4-SNOW"), ["story", "approve", "S1"], "story approve");
    refused(linked("ai-4-\u017fnow"), ["story", "frame", "demo-story", "open"], "story frame");
    refused(exact, ["approval-key", "init"], "approval-key", NPX);
    // On a case-insensitive file system the shell runs the one `ai-4-snow` for each of these names and hands node the name
    // as typed; bin.ts resolves links in the folder only, so the name stays what was typed.
    for (const typed of ["AI-4-SNOW", "Ai-4-Snow", "ai-4-\u017fnow"]) {
      const script = path.join(path.dirname(exact), typed);
      if (existsSync(script)) refused(script, ["story", "approve", "S1"], "story approve");
    }
  },
);
