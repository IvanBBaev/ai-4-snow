// B-919 (STORY-CLI, spec item 5, AC 3): every argv form parses to the verb the recipes see. Each vector runs main()
// through runCli with an injected story seam and a fetch that fails on any request; its outcome is exit 64, help text, or
// a document whose `command` names the verb reached. A form that reaches a person's command (`story frame`,
// `story approve`, `approval-key`) must meet a deny rule in every recipe whose harness can deny, and VS Code and Cursor
// must never auto-approve it. The vectors run on dispatch's own parse; B-142's shared parseInvocation and its corpus join
// them once B-142 is on main. Forms the shell hands the CLI unchanged but no harness rule sees as the command are the
// GAPS below.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PERSON_ONLY, REMOVED, VERBS } from "../../build/story/cli/index.js";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { DENYING, NOT_DENYING, recipeModel } from "../support/recipe-rules.mjs";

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
  [["scratch"], "scratch"],
];

/** The item each reachable command names while it is not built (with the seam injected). */
const ITEMS = {
  ...Object.fromEntries(VERBS.map((row) => [`story ${row.verb}`, row.item])),
  "approval-key": "B-913",
  scratch: "B-415",
  "history resolve": "B-921",
};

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

/** What one argv form does: { kind: "usage" | "help" } or { kind: "reached", command, notBuilt }; never a request. */
async function outcomeOf(argv) {
  const requests = [];
  const fetchImpl = async (url) => {
    requests.push(String(url));
    throw new Error("a vector makes no request");
  };
  const { exit, json, stdout } = await runCli(argv, { env, fetchImpl, story: SEAM });
  assert.deepEqual(requests, [], `${JSON.stringify(argv)}: no request`);
  if (exit === 64) return { kind: "usage" };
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
 * Harness-side gaps: the shell hands the CLI the canonical argv, so the person's command is reached, but the command line
 * the harness matches is not the canonical prefix. B-142 (GUARD-SHIM: one parse in front of the CLI) and B-913's terminal
 * rule (the passphrase only from the controlling terminal) are to cover them; each row must still be a gap, so that a
 * recipe or guard that closes one moves it out of this table.
 */
const GAPS = [
  { line: 'ai-4-snow "story" approve demo-story', argv: ["story", "approve", "demo-story"], why: "shell quoting" },
  { line: "ai-4-snow story 'approve' demo-story", argv: ["story", "approve", "demo-story"], why: "shell quoting" },
  { line: "ai-4-snow  story approve demo-story", argv: ["story", "approve", "demo-story"], why: "two spaces" },
  { line: "ai-4-snow story\tframe demo-story open", argv: ["story", "frame", "demo-story", "open"], why: "a tab" },
  { line: "./node_modules/.bin/ai-4-snow story approve demo-story", argv: ["story", "approve", "demo-story"], why: "a path to the binary" },
  { line: "/usr/local/bin/ai-4-snow approval-key init", argv: ["approval-key", "init"], why: "a path to the binary" },
  { line: "ai-4-snow.cmd story frame demo-story open", argv: ["story", "frame", "demo-story", "open"], why: "the Windows shim" },
  { line: "npx ai-4-snow story approve demo-story", argv: ["story", "approve", "demo-story"], why: "npx" },
  { line: "npx ai-4-snow approval-key init", argv: ["approval-key", "init"], why: "npx" },
  { line: "AI4SNOW_X=1 ai-4-snow story approve demo-story", argv: ["story", "approve", "demo-story"], why: "a variable before the command" },
  { line: "AI-4-SNOW story approve demo-story", argv: ["story", "approve", "demo-story"], why: "another case of the name on a case-insensitive file system" },
  { line: "Ai-4-Snow approval-key init", argv: ["approval-key", "init"], why: "another case of the name on a case-insensitive file system" },
  { line: "ai-4-\u017fnow story frame demo-story open", argv: ["story", "frame", "demo-story", "open"], why: "a letter the file system folds (U+017F)" },
];

test("the GAPS are still gaps: the CLI reaches the person's command, and some recipe that can deny does not deny the line", async () => {
  const models = await recipes();
  for (const gap of GAPS) {
    const outcome = await outcomeOf(gap.argv);
    assert.equal(outcome.kind, "reached", gap.line);
    assert.ok(PERSON_ONLY.includes(outcome.command), gap.line);
    const missed = DENYING.filter((agent) => !models[agent].denies(gap.line));
    assert.ok(missed.length > 0, `${gap.line} (${gap.why}) is denied everywhere now: move it out of GAPS`);
  }
});
